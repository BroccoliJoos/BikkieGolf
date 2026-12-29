// Ball flight, bounce, roll and holing. Pure maths: no THREE, no DOM.
// Everything runs on a fixed 240 Hz step, so the same launch always gives the same result.
window.WP = window.WP || {};

WP.physics = (function () {
  const cfg = WP.config;
  const G = 9.81, DEG = Math.PI / 180, RPM = Math.PI / 30;
  const DT = 1 / 240, STEPS_PER_POINT = 4, MAX_STEPS = 40 * 240;
  const RADIUS = 0.0214; // for spin maths only. Contact uses course.ballRadius

  // Flight. AIR = half * air density * ball area / ball mass.
  const AIR = 0.0187, DRAG = 0.235, DRAG_SPIN = 0.2, LIFT_MAX = 0.3, LIFT = 0.42, LIFT_HALF = 0.13, SPIN_LIFE = 24;
  // Shot shape, in degrees at full deflection.
  const CURVE_TILT = 8.5, MISS_TILT = 22, MISS_PUSH = 4, MISS_LOSS = 0.16, PUTT_PUSH = 4;
  // Random scatter of a perfect Balanced shot: at most this far sideways at driver length, and this share of distance.
  const SPREAD_SIDE = 4.5, SPREAD_REF = 215, SPREAD_DIST = 0.012;
  // Ground.
  const SOFT = 24, HARD = 80;  // landing speeds (m/s) at which the turf has halved the bounce, and the forward speed kept
  const SPIN_BITE = 0.28;    // share of the spin's surface speed taken off the ball per bounce...
  const SPIN_GRIP = 0.35;    // ...but never more than this share of the landing speed
  const SPIN_LOST = 0.6;     // how far each bounce moves the spin towards plain rolling
  const SLIDE = 2.4;         // friction (m/s^2) while the ball is still skidding on its spin
  const MIN_HOP = 0.5;       // bounces slower than this (m/s) become a roll
  // Cup and flagstick.
  const DROP_SPEED = 1.7, DUNK_SPEED = 7, POLE_R = 0.05, POLE_H = 2.2, POLE_LUCK = 0.4;
  const LEAF_DRAG = 0.22;    // share of speed lost per metre of canopy

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const num = (v, d) => (Number.isFinite(v) ? v : d);

  function random(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // One step of flight. s holds position, velocity (v) and spin (w, rad/s).
  function fly(s, windX, windZ) {
    const rx = s.vx - windX, ry = s.vy, rz = s.vz - windZ;
    const v = Math.sqrt(rx * rx + ry * ry + rz * rz);
    const w = Math.sqrt(s.wx * s.wx + s.wy * s.wy + s.wz * s.wz);
    const ratio = v > 0.01 ? w * RADIUS / v : 0;
    const drag = AIR * (DRAG + DRAG_SPIN * Math.min(ratio, 0.5)) * v;
    const lift = w > 1 ? AIR * Math.min(LIFT_MAX, LIFT * ratio / (ratio + LIFT_HALF)) * v / w : 0;
    const vx = s.vx + DT * (lift * (s.wy * rz - s.wz * ry) - drag * rx);
    const vy = s.vy + DT * (lift * (s.wz * rx - s.wx * rz) - drag * ry - G);
    const vz = s.vz + DT * (lift * (s.wx * ry - s.wy * rx) - drag * rz);
    s.x += (s.vx + vx) * DT / 2; s.y += (s.vy + vy) * DT / 2; s.z += (s.vz + vz) * DT / 2;
    s.vx = vx; s.vy = vy; s.vz = vz;
    const k = 1 - DT / SPIN_LIFE;
    s.wx *= k; s.wy *= k; s.wz *= k;
  }

  // Sets velocity and spin. tilt leans the spin axis: positive curves right.
  function strike(s, speed, elev, heading, spin, tilt) {
    const sh = Math.sin(heading), ch = Math.cos(heading), se = Math.sin(elev), ce = Math.cos(elev);
    const st = Math.sin(tilt), ct = Math.cos(tilt);
    s.vx = speed * ce * sh; s.vy = speed * se; s.vz = -speed * ce * ch;
    s.wx = spin * (ct * ch + st * se * sh);
    s.wy = -spin * st * ce;
    s.wz = spin * (ct * sh - st * se * ch);
  }

  // Carry of a straight, windless shot on flat ground.
  const probe = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 };
  function flatCarry(speed, elev, spin) {
    const s = probe;
    s.x = s.y = s.z = 0;
    strike(s, speed, elev, 0, spin, 0);
    for (let i = 0; i < MAX_STEPS; i++) {
      const y = s.y, z = s.z;
      fly(s, 0, 0);
      if (s.y <= 0) return -(z + (s.z - z) * y / (y - s.y));
    }
    return -s.z;
  }

  const speeds = new Map();
  function solveSpeed(clubId, elev, spin, carry) {
    const key = clubId + '|' + elev.toFixed(5) + '|' + spin.toFixed(2) + '|' + carry.toFixed(3);
    let v = speeds.get(key);
    if (v !== undefined) return v;
    let lo = 0.5, hi = 200;
    v = 4.5 * Math.sqrt(carry);
    for (let i = 0; i < 40; i++) {
      const got = flatCarry(v, elev, spin);
      if (Math.abs(got - carry) < 0.01) break;
      if (got < carry) lo = v; else hi = v;
      const guess = v * Math.pow(carry / got, 0.7); // closes in far quicker than halving
      v = guess > lo && guess < hi ? guess : (lo + hi) / 2;
    }
    if (speeds.size > 400) speeds.clear();
    speeds.set(key, v);
    return v;
  }

  function buildLaunch(shot) {
    const club = cfg.clubs.find(c => c.id === shot.clubId) || cfg.clubs[0];
    const surface = cfg.surfaces[shot.surface] || cfg.surfaces.fairway;
    const power = clamp(num(shot.power, 1), 0, 1);
    const impact = clamp(num(shot.impact, 0), -1, 1);
    const cx = clamp(num(shot.contact && shot.contact.x, 0), -1, 1);
    const cy = clamp(num(shot.contact && shot.contact.y, 0), -1, 1);
    const spinMul = Math.max(0.1, num(shot.spinMul, 1));
    const seed = num(shot.seed, 1) | 0;
    const heading = num(shot.heading, 0);
    const launch = { x: shot.start.x, z: shot.start.z, clubId: club.id, putter: !!club.putter, surface: shot.surface, seed,
      windMul: num(shot.windMul, 1), heading, speed: 0, elev: 0, spin: 0, tilt: 0 };

    // Putts roll the chosen range on flat green. carryMul is ignored so puttRange stays honest for every class.
    if (club.putter) {
      launch.speed = Math.sqrt(2 * cfg.surfaces.green.roll * num(shot.puttRange, cfg.puttRanges[1]) * power);
      launch.heading += impact * PUTT_PUSH * DEG;
      return launch;
    }

    const offTee = club.offTeeMul && shot.surface !== 'tee' ? club.offTeeMul : 1;
    const full = club.carry * power * num(shot.carryMul, 1) * surface.powerMul * offTee;
    const carry = Math.max(1, full * (1 - MISS_LOSS * impact * impact));

    // A softer swing spins less. Low contact adds backspin, high contact takes it off; spinMul exaggerates both.
    let rpm = club.spin * surface.spinMul * (0.6 + 0.4 * power);
    if (cy <= 0) rpm *= spinMul * (1 - 0.5 * cy);
    else rpm *= spinMul + (0.45 / spinMul - spinMul) * cy;
    launch.spin = rpm * RPM;
    launch.elev = clamp(club.launch * num(shot.launchMul, 1) - 1.5 * cy, 4, 70) * DEG;
    launch.tilt = clamp(cx * CURVE_TILT * num(shot.curveMul, 1) + impact * MISS_TILT, -65, 65) * DEG;
    launch.speed = solveSpeed(club.id, launch.elev, launch.spin, carry);

    // Scatter: two rolls averaged, so most shots land near the middle.
    const rnd = random(seed), spread = num(shot.spreadMul, 1) * surface.spreadMul;
    const side = (rnd() + rnd() - 1) * spread, dist = (rnd() + rnd() - 1) * spread;
    launch.heading += impact * MISS_PUSH * DEG + side * SPREAD_SIDE * carry / (SPREAD_REF * SPREAD_REF);
    launch.speed *= 1 + dist * SPREAD_DIST;
    return launch;
  }

  const FLIGHT = 0, ROLL = 1, SINK = 2;

  function simulate(launch, env) {
    const course = (env && env.course) || WP.course, wind = (env && env.wind) || { x: 0, z: 0 };
    const windX = num(wind.x, 0) * launch.windMul, windZ = num(wind.z, 0) * launch.windMul;
    const r = course.ballRadius, cupR = course.cupRadius, pin = course.pin, trees = launch.putter ? [] : course.trees;
    const close = []; // trees the ball could reach before the next look
    const rnd = random(launch.seed ^ 0x5bd1e995);
    const points = [], events = [];
    const s = { x: launch.x, y: course.heightAt(launch.x, launch.z) + r, z: launch.z,
      vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0 };
    const startY = s.y;
    let mode = FLIGHT, step = 0, done = false, holed = false, water = false, oob = false;
    let landing = null, apex = 0, clearSteps = 0, rollSteps = 0;
    let inCup = false, inSand = false, leafTree = null, poleHit = -99;
    let ground = null, normal = null, skid = false; // under a rolling ball. skid = spin and speed don't agree yet

    const speedNow = () => Math.sqrt(s.vx * s.vx + s.vy * s.vy + s.vz * s.vz);
    const emit = (type, t, surface) => events.push({ t, type, x: s.x, y: s.y, z: s.z, surface, speed: speedNow() });
    const addPoint = n => points.push({ t: n / 60, x: s.x, y: s.y, z: s.z });

    // Height the ball can touch: turf, or the lake's surface.
    function floorAt(x, z) {
      const h = course.heightAt(x, z);
      return h < course.waterLevel && course.surfaceAt(x, z) === 'water' ? course.waterLevel : h;
    }

    function startRoll(t, name) {
      mode = ROLL; rollSteps = 0; normal = null; skid = !launch.putter;
      s.vy = 0;
      emit('roll', t, name);
    }

    function startSink(t) {
      mode = SINK; holed = true;
      emit('cup', t, 'green');
    }

    // Water and out of bounds end the shot on the spot.
    function deadBall(name, t) {
      if (name === 'water') {
        water = true;
        s.y = Math.max(course.heightAt(s.x, s.z), course.waterLevel) + r;
        emit('splash', t, name);
      } else if (name === 'oob') {
        oob = true;
        emit('oob', t, name);
      } else return false;
      done = true;
      return true;
    }

    function touchDown(t) {
      const name = course.surfaceAt(s.x, s.z);
      if (!landing) landing = { x: s.x, z: s.z };
      if (deadBall(name, t)) return;
      const n = course.normalAt(s.x, s.z);
      const vn = s.vx * n.x + s.vy * n.y + s.vz * n.z;
      if (vn >= 0) return; // leaving the ground already
      if (Math.hypot(s.x - pin.x, s.z - pin.z) < cupR) {
        if (Math.hypot(s.vx, s.vz) < DUNK_SPEED) return startSink(t);
        emit('lip', t, name);
      }
      emit(events.some(e => e.type === 'land') ? 'bounce' : 'land', t, name);
      if (name === 'bunker' && !inSand) emit('sand', t, name);
      inSand = name === 'bunker';

      const surf = cfg.surfaces[name];
      // Speed of the ball's underside from spin alone: n x w. Backspin points forwards.
      const ux = RADIUS * (n.y * s.wz - n.z * s.wy), uy = RADIUS * (n.z * s.wx - n.x * s.wz), uz = RADIUS * (n.x * s.wy - n.y * s.wx);
      const up = -vn * surf.bounce / (1 - vn / SOFT), keep = surf.keep / (1 - vn / HARD);
      const bite = surf.spinMul * Math.min(SPIN_BITE, SPIN_GRIP * (up - vn) / (Math.hypot(ux, uy, uz) || 1));
      const tx = keep * (s.vx - vn * n.x) - bite * ux;
      const ty = keep * (s.vy - vn * n.y) - bite * uy;
      const tz = keep * (s.vz - vn * n.z) - bite * uz;
      const k = 1 - SPIN_LOST, q = SPIN_LOST / RADIUS;
      s.wx = k * s.wx + q * (n.y * tz - n.z * ty);
      s.wy = k * s.wy + q * (n.z * tx - n.x * tz);
      s.wz = k * s.wz + q * (n.x * ty - n.y * tx);
      s.vx = tx + n.x * up; s.vy = ty + n.y * up; s.vz = tz + n.z * up;
      if (up < MIN_HOP) startRoll(t, name);
    }

    function hitTrees(t) {
      if (step % 24 === 0) {
        const reach = speedNow() * 24 * DT + 2;
        close.length = 0;
        for (const tr of trees) if (Math.abs(s.x - tr.x) < reach + tr.canopyR && Math.abs(s.z - tr.z) < reach + tr.canopyR) close.push(tr);
      }
      let leaves = null;
      for (let i = 0; i < close.length; i++) {
        const tr = close[i], dx = s.x - tr.x, dz = s.z - tr.z, d2 = dx * dx + dz * dz;
        if (d2 > tr.canopyR * tr.canopyR) continue;
        const up = s.y - tr.y, wall = tr.trunkR + r;
        if (up < tr.trunkH && d2 < wall * wall) {
          const d = Math.sqrt(d2) || 1e-6, nx = d2 ? dx / d : 1, nz = dz / d, into = s.vx * nx + s.vz * nz;
          s.x = tr.x + nx * wall; s.z = tr.z + nz * wall;
          if (into >= 0) continue;
          emit('tree', t, 'trunk');
          const kick = (rnd() - 0.5) * 0.3 * into, back = 1 + 0.45 / (1 - into / 15); // a hard hit rebounds less, share for share
          s.vx = 0.7 * (s.vx - back * into * nx) - kick * nz;
          s.vz = 0.7 * (s.vz - back * into * nz) + kick * nx;
          s.vy *= 0.7;
          s.wx *= 0.3; s.wy *= 0.3; s.wz *= 0.3;
          skid = true;
          continue;
        }
        if (mode !== FLIGHT) continue;
        const ey = (up - tr.canopyY) / tr.canopyRy;
        if (d2 / (tr.canopyR * tr.canopyR) + ey * ey > 1) continue;
        leaves = tr;
        const v = speedNow();
        if (leafTree !== tr) {
          emit('tree', t, 'canopy');
          s.vx += (rnd() - 0.5) * 0.35 * v; s.vy += (rnd() - 0.6) * 0.2 * v; s.vz += (rnd() - 0.5) * 0.35 * v;
          s.wx *= 0.4; s.wy *= 0.4; s.wz *= 0.4;
        }
        const k = Math.exp(-LEAF_DRAG * v * DT);
        s.vx *= k; s.vy *= k; s.vz *= k;
      }
      leafTree = leaves;
    }

    // The flagstick, checked along the whole step because a fast ball could skip past it.
    function hitPole(x0, z0, t) {
      const dx = s.x - x0, dz = s.z - z0, len = dx * dx + dz * dz, wall = POLE_R + r;
      const f = len ? clamp(((pin.x - x0) * dx + (pin.z - z0) * dz) / len, 0, 1) : 0;
      let nx = x0 + dx * f - pin.x, nz = z0 + dz * f - pin.z;
      if (nx * nx + nz * nz > wall * wall || step - poleHit < 60) return;
      if (s.y - r - course.heightAt(pin.x, pin.z) > POLE_H) return;
      poleHit = step;
      s.x = pin.x + nx; s.z = pin.z + nz;
      emit('pin', t, 'green');
      s.wx *= 0.2; s.wy *= 0.2; s.wz *= 0.2;
      if (rnd() < POLE_LUCK) { // slides down the stick and in
        s.vx = 0; s.vz = 0; s.vy = Math.min(0, s.vy * 0.3);
        return;
      }
      const m = Math.hypot(nx, nz), v = Math.hypot(s.vx, s.vz);
      if (m > 1e-4) { nx /= m; nz /= m; } else { nx = -s.vx / (v || 1); nz = -s.vz / (v || 1); }
      const out = Math.min(2.5, 0.8 + 0.1 * v), turn = (rnd() - 0.5) * out;
      s.vx = nx * out - nz * turn; s.vz = nz * out + nx * turn; s.vy *= 0.4;
    }

    function flightStep() {
      const x0 = s.x, y0 = s.y, z0 = s.z, t0 = step * DT;
      fly(s, windX, windZ);
      hitTrees(t0);
      if (!launch.putter && Math.abs(s.x - pin.x) < 1 && Math.abs(s.z - pin.z) < 1) hitPole(x0, z0, t0);
      apex = Math.max(apex, s.y - startY);
      if (--clearSteps > 0) return;
      const gap = s.y - r - floorAt(s.x, s.z);
      if (gap > 0) { // high up: no need to look at the ground again for a while
        clearSteps = Math.floor(gap / (2 * DT * (speedNow() + 5)));
        return;
      }
      const gap0 = Math.max(0, y0 - r - floorAt(x0, z0)), f = gap0 / (gap0 - gap || 1);
      s.x = x0 + (s.x - x0) * f; s.z = z0 + (s.z - z0) * f;
      s.y = floorAt(s.x, s.z) + r;
      touchDown((step + f) * DT);
    }

    function meetCup(t) {
      const cx = pin.x - s.x, cz = pin.z - s.z;
      if (cx * cx + cz * cz > cupR * cupR) { inCup = false; return; }
      if (inCup) return;
      inCup = true;
      let v = Math.hypot(s.vx, s.vz);
      const side = v ? (s.vx * cz - s.vz * cx) / (v * cupR) : 0; // -1..1: how far off-centre, signed
      const limit = DROP_SPEED * (1 - 0.4 * side * side);
      if (!launch.putter && v > limit && Math.abs(side) * cupR < POLE_R + r) {
        emit('pin', t, 'green');
        s.vx *= 0.4; s.vz *= 0.4; v *= 0.4;
      }
      if (v < limit) return startSink(t);
      emit('lip', t, 'green');
      const hold = limit / v, a = side * hold * 75 * DEG, keep = 1 - 0.45 * hold;
      const vx = s.vx, vz = s.vz;
      s.vx = keep * (vx * Math.cos(a) - vz * Math.sin(a));
      s.vz = keep * (vx * Math.sin(a) + vz * Math.cos(a));
      skid = false;
    }

    function rollStep() {
      const t = (step + 1) * DT;
      if (!normal || rollSteps % STEPS_PER_POINT === 0) { // looking at the turf is the slow part, so not every step
        const name = course.surfaceAt(s.x, s.z);
        if (deadBall(name, t)) return;
        if (name === 'bunker' && !inSand) emit('sand', t, name);
        inSand = name === 'bunker';
        ground = cfg.surfaces[name];
        if (!normal || rollSteps % (2 * STEPS_PER_POINT) === 0) normal = course.normalAt(s.x, s.z);
      }
      rollSteps++;
      const vx0 = s.vx, vz0 = s.vz;
      const pull = 5 / 7 * G * normal.y, ax = pull * normal.x, az = pull * normal.z; // a rolling ball feels 5/7 of the slope
      s.vx += ax * DT; s.vz += az * DT;

      // Leftover spin skids the ball until spin and speed agree. This is what checks a wedge or sucks it back.
      if (skid) {
        const sx = s.vx + RADIUS * s.wz, sz = s.vz - RADIUS * s.wx, slip = Math.hypot(sx, sz), grab = SLIDE * DT;
        if (slip > 3.5 * grab) {
          s.vx -= grab * sx / slip; s.vz -= grab * sz / slip;
          s.wz -= 2.5 * grab * sx / slip / RADIUS; s.wx += 2.5 * grab * sz / slip / RADIUS;
        } else {
          s.vx -= sx * 2 / 7; s.vz -= sz * 2 / 7;
          skid = false;
        }
      }

      // Grass gets grabbier the longer it rolls, so nothing trickles for ever.
      const roll = ground.roll * (1 + Math.max(0, rollSteps * DT - 8) * 0.4);
      const v = Math.hypot(s.vx, s.vz), k = v > roll * DT ? 1 - roll * DT / v : 0;
      s.vx *= k; s.vz *= k;
      s.x += (vx0 + s.vx) * DT / 2; s.z += (vz0 + s.vz) * DT / 2;
      if (trees.length) hitTrees(t);
      if ((step + 1) % STEPS_PER_POINT === 0) s.y = course.heightAt(s.x, s.z) + r;
      apex = Math.max(apex, s.y - startY);
      meetCup(t);
      if (mode === ROLL && k === 0 && !skid && Math.hypot(ax, az) <= roll) done = true;
    }

    function sinkStep() {
      const dx = pin.x - s.x, dz = pin.z - s.z, d = Math.hypot(dx, dz), v = Math.max(0.6, Math.hypot(s.vx, s.vz)) * DT;
      if (d <= v) { s.x = pin.x; s.z = pin.z; done = true; } else { s.x += dx / d * v; s.z += dz / d * v; }
      const h = course.heightAt(s.x, s.z) + r;
      s.y = Math.max(h, s.y - 1.5 * DT);
    }

    addPoint(0);
    if (launch.putter) {
      s.vx = launch.speed * Math.sin(launch.heading); s.vz = -launch.speed * Math.cos(launch.heading);
      startRoll(0, course.surfaceAt(s.x, s.z));
      inSand = launch.surface === 'bunker';
    } else {
      // Part of the lie's slope goes into the launch angle, and the ball always clears the turf in front of it.
      const n = course.normalAt(s.x, s.z);
      const rise = Math.atan(-(n.x * Math.sin(launch.heading) - n.z * Math.cos(launch.heading)) / n.y);
      strike(s, launch.speed, Math.max(launch.elev + 0.4 * rise, rise + 5 * DEG), launch.heading, launch.spin, launch.tilt);
    }

    while (!done && step < MAX_STEPS) {
      if (mode === FLIGHT) flightStep(); else if (mode === ROLL) rollStep(); else sinkStep();
      step++;
      if (step % STEPS_PER_POINT === 0) addPoint(step / STEPS_PER_POINT);
    }
    if (!done) deadBall(course.surfaceAt(s.x, s.z), MAX_STEPS * DT);
    if (!water) s.y = course.heightAt(s.x, s.z) + r;
    const last = Math.ceil(step / STEPS_PER_POINT);
    if (points.length <= last) addPoint(last);
    else { const p = points[last]; p.x = s.x; p.y = s.y; p.z = s.z; }

    const total = Math.hypot(s.x - launch.x, s.z - launch.z);
    return {
      points, events,
      end: { x: s.x, y: s.y, z: s.z, surface: course.surfaceAt(s.x, s.z), holed, water, oob, lastDry: findDry() },
      carry: launch.putter ? 0 : landing ? Math.hypot(landing.x - launch.x, landing.z - launch.z) : total,
      total, apex, duration: last / 60
    };

    // Walks back along the ball's path to where it last had playable ground under it.
    function findDry() {
      if (!water && !oob) return { x: s.x, z: s.z };
      const dry = (x, z) => { const n = course.surfaceAt(x, z); return n !== 'water' && n !== 'oob'; };
      for (let i = points.length - 1; i >= 0; i--) {
        const a = points[i];
        if (!dry(a.x, a.z)) continue;
        const b = points[Math.min(i + 1, points.length - 1)];
        let lo = 0, hi = 1;
        for (let k = 0; k < 8; k++) {
          const m = (lo + hi) / 2;
          if (dry(a.x + (b.x - a.x) * m, a.z + (b.z - a.z) * m)) lo = m; else hi = m;
        }
        return { x: a.x + (b.x - a.x) * lo, z: a.z + (b.z - a.z) * lo };
      }
      return { x: launch.x, z: launch.z };
    }
  }

  const shoot = (shot, env) => simulate(buildLaunch(shot), env);

  // env is optional and only its course is used.
  const preview = (shot, env) =>
    simulate(buildLaunch(Object.assign({}, shot, { impact: 0, spreadMul: 0 })), { course: env && env.course });

  return { buildLaunch, simulate, shoot, preview };
})();
