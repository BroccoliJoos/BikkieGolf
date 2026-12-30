// Ties everything together: rules, input, camera and the feel of the hit.
window.WP = window.WP || {};

WP.game = (function () {
  const C = WP.config, course = WP.course, S = C.swing, tune = C.tune;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const headingTo = (a, b) => Math.atan2(b.x - a.x, -(b.z - a.z));
  const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

  let world, scene, camera, golfer = null, cls = null;
  let phase = 'title', phaseT = 0, clock = 0, manual = false;
  let hole = null;      // everything about the current round
  let shot = null;      // the shot in the air
  let undo = null;      // snapshot for the re-hit key
  let meter = null, launchAt = 0, readyAt = 0;
  let aimDirty = true, landing = null, target = null, fullCarry = 0;
  let wind = { heading: 0, speed: 0 };
  let hitstop = 0, shake = 0, viewPin = false, eating = null;
  const keys = {};
  const now = () => (manual ? clock * 1000 : performance.now());

  // ---------- Round ----------

  const items = () => {
    const o = {};
    for (const k in C.items) o[k] = C.items[k].count;
    return o;
  };
  const club = () => C.clubs[hole.clubIdx];
  const putting = () => !!club().putter;
  const skill = () => C.skills[cls.skill];
  const windVec = () => ({ x: Math.sin(wind.heading) * wind.speed * tune.wind, z: -Math.cos(wind.heading) * wind.speed * tune.wind });
  const lie = () => course.surfaceAt(hole.ball.x, hole.ball.z);

  // Golfers take about a second to make, so each one is made once and kept.
  const cast = {};
  function callUp(classId) {
    const g = cast[classId] || (cast[classId] = WP.golfer.create(classId, { onBite }));
    if (!g.group.parent) { g.setJiggle(tune.jiggle); scene.add(g.group); }
    for (const id in cast) cast[id].group.visible = cast[id] === g;
    return g;
  }

  function start(classId) {
    cls = C.classes[classId];
    golfer = callUp(classId);
    WP.audio.init(); WP.audio.setVolume(tune.volume); WP.audio.ambience(true);
    WP.ui.showHud();
    newRound();
  }

  function newRound() {
    wind = { heading: Math.random() * Math.PI * 2, speed: lerp(C.wind.min, C.wind.max, Math.random()) };
    applyWind();
    hole = {
      ball: { x: course.tee.x, z: course.tee.z }, heading: 0, clubIdx: 0, rangeIdx: 1, strokes: 0,
      stamina: cls.stamina, mentality: cls.mentality, items: items(), drank: false, snack: null, skillOn: false,
      contact: { x: 0, y: 0 }, longest: 0, perfects: 0, putts: 0, practice: false
    };
    undo = null;
    world.trail('none');
    setupShot(true);
    readyAt = now() + 350;
    WP.ui.flash('Par ' + course.par, 'info');
  }

  function applyWind() {
    const w = windVec();
    world.setWind(w);
    WP.audio.wind(Math.hypot(w.x, w.z));
  }

  // Get ready to hit from wherever the ball is.
  function setupShot(snap) {
    const surface = lie(), toPin = dist(hole.ball, course.pin);
    hole.contact = { x: 0, y: 0 };
    hole.skillOn = false;
    // Near the tee the straight line to the pin crosses the lake, so point down the fairway.
    hole.heading = headingTo(hole.ball, hole.ball.z > -110 ? course.path[2] : course.pin);
    hole.clubIdx = pickClub(surface, toPin);
    pickRange();
    shot = null; meter = null;
    setPhase('aim');
    refreshClub();
    placeGolfer();
    aimDirty = true;
    if (snap) snapCamera();
  }

  function pickClub(surface, toPin) {
    if (surface === 'green' || (surface === 'fringe' && toPin < 25)) return C.clubs.length - 1;
    const last = C.clubs.length - 2;
    for (let i = last; i > 0; i--) if (clubCarry(C.clubs[i], surface) >= toPin * 0.97) return i;
    return surface === 'tee' ? 0 : 1;
  }
  // Longer grass and climbing slow a putt, so count both as the length of flat green they are worth.
  function puttLength() {
    const b = hole.ball, p = course.pin, steps = 40, d = dist(b, p), green = C.surfaces.green.roll;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
      const k = (i + 0.5) / steps, s = course.surfaceAt(lerp(b.x, p.x, k), lerp(b.z, p.z, k));
      sum += d / steps * Math.max(1, C.surfaces[s].roll / green);
    }
    const rise = course.heightAt(p.x, p.z) - course.heightAt(b.x, b.z);
    return Math.max(0.5, sum + rise * (5 / 7 * 9.81 / green));
  }
  function pickRange() {
    const need = puttLength(), i = C.puttRanges.findIndex(r => r >= need * 1.15);
    hole.rangeIdx = i < 0 ? C.puttRanges.length - 1 : i;
  }

  // Full-power carry in metres with everything currently switched on.
  function clubCarry(c, surface) {
    let k = cls.carryMul * C.surfaces[surface].powerMul;
    if (c.offTeeMul && surface !== 'tee') k *= c.offTeeMul;
    if (hole.snack) k *= C.items[hole.snack].carryMul;
    if (hole.skillOn) k *= skill().carryMul || 1;
    return c.carry * k;
  }

  function refreshClub() {
    golfer.setPutting(putting());
    golfer.setClub(club().id);
    world.setFlag(putting());
  }

  function placeGolfer() {
    const b = hole.ball, y = course.heightAt(b.x, b.z);
    golfer.group.position.set(b.x, y, b.z);
    golfer.group.rotation.y = -hole.heading;
    golfer.setPose('address', 0);
    world.setBall(b.x, y + course.ballRadius, b.z, true);
  }

  // ---------- Aiming ----------

  function shotParams(power, impact) {
    const sk = hole.skillOn ? skill() : {}, snack = hole.snack ? C.items[hole.snack] : {};
    return {
      start: { x: hole.ball.x, z: hole.ball.z }, heading: hole.heading, clubId: club().id, power, impact,
      contact: { x: hole.contact.x, y: hole.contact.y },
      carryMul: cls.carryMul * (sk.carryMul || 1) * (snack.carryMul || 1),
      curveMul: cls.curveMul * (sk.curveMul || 1), spinMul: sk.spinMul || 1,
      spreadMul: cls.spreadMul * (sk.spreadMul == null ? 1 : sk.spreadMul),
      launchMul: sk.launchMul || 1, windMul: sk.windMul == null ? 1 : sk.windMul,
      surface: lie(), puttRange: C.puttRanges[hole.rangeIdx], seed: (Math.random() * 1e9) | 0
    };
  }

  function refreshAim() {
    aimDirty = false;
    const toPin = dist(hole.ball, course.pin);
    if (putting()) {
      const range = C.puttRanges[hole.rangeIdx], sx = Math.sin(hole.heading), sz = -Math.cos(hole.heading), pts = [];
      for (let d = 0.2; d <= Math.min(range, toPin * 1.1); d += 0.25) {
        const x = hole.ball.x + sx * d, z = hole.ball.z + sz * d;
        pts.push({ x, y: course.heightAt(x, z) + 0.02, z });
      }
      target = clamp((puttLength() + 0.35) / range, 0, 1); // firm enough to reach the hole
      landing = null;
      world.setAim(pts, null);
      world.setPuttGrid(true, hole.ball, course.pin);
      return;
    }
    world.setPuttGrid(false);
    const full = WP.physics.preview(shotParams(1, 0));
    fullCarry = full.carry;
    target = suggestPower(toPin);
    const p = target ? WP.physics.preview(shotParams(target, 0)) : full;
    const hit = p.events.find(e => e.type === 'land' || e.type === 'splash' || e.type === 'sand') || p.end;
    const spread = cls.spreadMul * C.surfaces[lie()].spreadMul * (hole.skillOn && skill().spreadMul != null ? skill().spreadMul : 1);
    landing = { x: hit.x, y: course.heightAt(hit.x, hit.z), z: hit.z, r: Math.max(1, p.carry * 0.018 * spread) };
    const cut = p.points.findIndex(q => q.t >= (hit.t || p.duration));
    world.setAim(p.points.slice(0, cut < 0 ? undefined : cut + 1), landing);
  }

  // The power that would finish level with the pin, or null when even full power falls short.
  // Previewed without a pin, or hitting the flagstick would look like running out of distance.
  const noPin = Object.assign({}, course, { pin: { x: 9999, z: 9999 } });
  function suggestPower(want) {
    const reach = p => { const r = WP.physics.preview(shotParams(p, 0), { course: noPin }); return r.end.water || r.end.oob ? r.carry : r.total; };
    let lo = 0, hi = 1, atLo = 0, atHi = reach(1);
    if (want >= atHi) return null;
    let p = want / atHi;
    for (let i = 0; i < 3; i++) {
      const got = reach(p);
      if (Math.abs(got - want) < 1) break;
      if (got < want) { lo = p; atLo = got; } else { hi = p; atHi = got; }
      p = lo + (hi - lo) * clamp((want - atLo) / (atHi - atLo || 1), 0.1, 0.9);
    }
    return p;
  }

  function turn(amount) {
    if (phase !== 'aim' || !amount) return;
    hole.heading = wrap(hole.heading + amount);
    golfer.group.rotation.y = -hole.heading;
    aimDirty = true;
  }

  const canPutt = surface => ['green', 'fringe', 'fairway'].includes(surface);

  // dir +1 = longer club (or longer putt range).
  function changeClub(dir) {
    if (phase !== 'aim') return;
    const wasPutting = putting(), surface = lie();
    if (wasPutting && dir > 0 && hole.rangeIdx < C.puttRanges.length - 1) hole.rangeIdx++;
    else if (wasPutting && dir < 0 && hole.rangeIdx > 0) hole.rangeIdx--;
    else if (wasPutting && dir < 0) return;
    else {
      const next = clamp(hole.clubIdx - dir, 0, C.clubs.length - 1);
      if (C.clubs[next].putter && !canPutt(surface)) return;
      if (next === hole.clubIdx) return;
      hole.clubIdx = next;
      if (putting()) hole.skillOn = false;
      refreshClub();
      golfer.setPose('address', 0);
    }
    WP.audio.play('ui');
    aimDirty = true;
  }

  function toggleSkill() {
    if (phase !== 'aim' || now() < readyAt) return;
    if (putting()) return WP.ui.flash('Not while putting', 'info');
    if (!hole.skillOn && !canAffordSkill()) return WP.ui.flash('Too worn out!', 'info');
    hole.skillOn = !hole.skillOn;
    WP.audio.play(hole.skillOn ? 'skill' : 'ui');
    if (hole.skillOn) WP.ui.flash(skill().name + '!', 'info');
    aimDirty = true;
  }
  const canAffordSkill = () => hole.stamina >= skill().stamina && hole.mentality >= skill().mentality;

  const barFull = it => it.stamina ? hole.stamina >= cls.stamina : hole.mentality >= cls.mentality;

  function itemOk(id) {
    const it = C.items[id];
    if (hole.items[id] <= 0) return false;
    return it.kind === 'snack' ? !hole.snack && !putting() : !hole.drank && !barFull(it);
  }

  function useItem(id) {
    if (phase !== 'aim' || now() < readyAt) return;
    const it = C.items[id];
    if (!itemOk(id)) {
      const why = hole.items[id] <= 0 ? 'None left' : it.kind === 'drink' ? (hole.drank ? 'One drink per hole' : 'Already topped up')
        : putting() ? 'Save it for a big hit' : 'One snack per shot';
      return WP.ui.flash(why, 'info');
    }
    hole.items[id]--;
    setPhase('busy');
    eating = id;
    golfer.play(it.kind === 'snack' ? 'eat' : 'drink', () => finishItem(it));
    if (it.kind === 'drink') WP.audio.play('gulp');
  }

  function onBite(pos) {
    WP.audio.play('crunch');
    world.burst('crumbs', pos);
    shake = Math.max(shake, 0.12);
  }

  function finishItem(it) {
    if (!eating) return;
    eating = null;
    if (it.kind === 'snack') { hole.snack = it.id; WP.ui.flash('Bikkie! +15% distance', 'snack'); WP.audio.play('skill'); }
    else {
      hole.drank = true;
      if (it.stamina) hole.stamina = Math.min(cls.stamina, hole.stamina + it.stamina);
      if (it.mentality) hole.mentality = Math.min(cls.mentality, hole.mentality + it.mentality);
      WP.ui.flash(it.name + '! ' + it.desc.split(' ').slice(0, 1) + (it.stamina ? ' stamina' : ' mentality'), 'info');
    }
    setPhase('aim');
    aimDirty = true;
  }

  // ---------- Swinging ----------

  function swingClick(t) {
    if (phase === 'flight') {
      if (!shot || phaseT < 0.6) return; // a late impact click
      if (shot.cine) endCine(); else shot.fast = true;
      return;
    }
    if (phase === 'aim') {
      if (t < readyAt) return; // the second half of a double-click on Play
      if (aimDirty) refreshAim();
      const sk = hole.skillOn ? skill() : {}, tiredMind = hole.mentality < cls.mentality * 0.1;
      meter = WP.swing.create({
        meterSpeed: cls.meterSpeed * (sk.meterSpeed || 1) * tune.meterSpeed * (putting() && tiredMind ? S.lowMentalityPutt : 1),
        sweet: S.sweet * cls.sweetMul * tune.sweet, nice: S.nice * cls.sweetMul * tune.sweet,
        cap: !putting() && hole.stamina < cls.stamina * 0.1 ? S.lowStaminaCap : 1,
        guard: putting() ? 120 : 170
      });
      launchAt = 0;
      viewPin = false;
      setPhase('meter');
    }
    if (phase !== 'meter') return;
    const what = meter.click(t);
    if (what === 'start') WP.audio.play('meterStart');
    if (what === 'power') { WP.audio.play('powerSet', { power: meter.power }); golfer.setPose('backswing', meter.power); }
  }

  // Back out of a swing, any time before the club comes down.
  function cancelSwing() {
    if (phase !== 'meter' || launchAt || meter.stage === 'done') return;
    meter = null;
    golfer.setPose('address', 0);
    setPhase('aim');
    WP.audio.play('ui');
  }

  function updateMeter(t) {
    const what = meter.update(t);
    if (what === 'cancel' || meter.stage === 'idle') { meter = null; golfer.setPose('address', 0); setPhase('aim'); return; }
    // The body keeps swinging to the ball after the impact click, so read the cursor straight from the clock.
    const pos = meter.posAt(t), top = meter.power == null ? pos : meter.power;
    if (meter.power == null || meter.stage === 'power' || pos > 0.3) golfer.setPose('backswing', top);
    else {
      if (!launchAt) { launchAt = 1; if (!putting()) WP.audio.play('whoosh', { power: top }); }
      golfer.setPose('downswing', clamp(1 - pos / 0.3, 0, 1));
    }
    if (meter.stage === 'done' && pos <= 0) launch(meter.result);
  }

  function launch(r) {
    const isPutt = putting(), surface = lie(), missed = r.grade === 'miss';
    undo = JSON.parse(JSON.stringify(hole));
    const params = shotParams(r.power * (missed ? 0.55 : 1), r.impact);
    const res = WP.physics.shoot(params, { wind: windVec() });

    hole.strokes++;
    if (isPutt) { hole.putts++; hole.mentality -= S.mentalityPerPutt; }
    else { hole.stamina -= S.staminaPerShot * r.power; hole.mentality -= S.mentalityPerShot; }
    if (hole.skillOn) { hole.stamina -= skill().stamina; hole.mentality -= skill().mentality; }
    hole.stamina = Math.max(0, hole.stamina); hole.mentality = Math.max(0, hole.mentality);
    if (r.grade === 'perfect') hole.perfects++;

    const b = hole.ball, at = { x: b.x, y: course.heightAt(b.x, b.z) + 0.05, z: b.z }, big = !isPutt && r.power > 0.5;
    const perfect = r.grade === 'perfect', trail = isPutt ? 'none' : perfect ? 'perfect' : hole.snack || hole.skillOn ? 'boost' : 'normal';
    world.setAim(null, null);
    world.setPuttGrid(false);

    const side = r.offset > 0 ? 'Early' : 'Late';
    const call = { perfect: ['PERFECT!', 'perfect'], nice: ['Nice shot', 'nice'], ok: [side, 'ok'],
      bad: [isPutt ? (side === 'Early' ? 'Pulled it' : 'Pushed it') : side === 'Early' ? 'Hook!' : 'Slice!', 'bad'], miss: ['Mistimed!', 'bad'] }[r.grade];
    // Everything you see and hear at contact. A perfect shot saves it for the cutscene.
    const strike = () => {
      if (isPutt) WP.audio.play('putt', { power: r.power });
      else {
        WP.audio.play(perfect ? 'perfect' : 'hit', { power: r.power });
        const scale = shot.cine ? 0.35 : 1; // the cutscene camera is very close
        world.burst(surface === 'bunker' ? 'sand' : 'grass', at, { power: r.power, scale });
        world.burst(perfect ? 'perfect' : 'impact', at, { power: r.power, scale });
      }
      world.trail(trail);
      WP.ui.flash(call[0], call[1], isPutt);
      if (big) shake = Math.max(shake, (perfect ? 0.5 : 0.28) * r.power);
    };

    shot = { res, t: 0, i: 0, ev: 0, fast: false, isPutt, power: r.power, from: { x: b.x, z: b.z }, follow: 0,
      pos: v3(at.x, at.y, at.z), dir: hole.heading, grade: r.grade, strike };
    if (!isPutt) hole.snack = null;
    setPhase('flight');
    if (big && perfect && tune.cinema) return startCine(surface);
    strike();
    // A tiny freeze, longer when it was struck well.
    hitstop = isPutt || missed ? 0 : perfect ? 0.05 + 0.05 * r.power : 0.03;
  }

  // ---------- Perfect shot cutscene ----------
  // The last part of the swing again, slowly, from four angles. Each cut poses the golfer and places the camera for
  // k = 0..1. `ball` and `body` are how fast the ball's flight and the golfer's follow-through run.

  const ease = k => k * k * (3 - 2 * k);
  const CONTACT = 0.5; // where in the second cut the club meets the ball
  const CUTS = [
    { len: 0.8, ball: 0, body: 0, // chest height, from in front: the club starts down
      play(k) {
        golfer.setPose('downswing', 0.55 * Math.pow(k, 1.6));
        shootFrom(2.5 - 0.5 * ease(k), 1.15, 1.5, -0.7, 1.25, -0.05, 38);
      } },
    { len: 1.15, ball: 0.013, body: 0.015, // in the grass beside the ball: contact. The ball leaves faster than the club
      play(k) {
        const c = k / CONTACT, up = shot.cine.low;
        if (c < 1) golfer.setPose('downswing', 0.55 + 0.45 * c * c);
        shootFrom(0.6 - 0.08 * k, up + 0.05, 0.16 + 0.1 * k, -0.1, 0.02 + up * 0.3, 0.02 + 0.12 * Math.max(0, k - CONTACT), 30);
      } },
    { len: 0.95, ball: 0.1, body: 0.5, // from behind and to the side: the finish, ball climbing away
      play(k) {
        shootFrom(1.7 - 0.3 * k, 0.75 + 0.2 * k, -3.1, -0.15, 1.25 + 0.5 * k, 3, 48);
        cam.look.lerp(shot.pos, 0.25 * k);
      } },
    { len: 1.0, ball: 0.45, body: 1, // riding with the ball
      play(k) {
        const s = Math.sin(shot.dir), c = Math.cos(shot.dir), p = shot.pos, back = 1.5 + 3.5 * ease(k), side = 0.8 * (1 - ease(k));
        cam.pos.set(p.x - s * back + c * side, p.y + 0.25 + 0.9 * k, p.z + c * back + s * side);
        cam.look.set(p.x + s * 6, p.y + 0.4, p.z - c * 6);
        cam.fov = 62 - 6 * k;
      } }
  ];

  function shootFrom(right, up, fwd, lookRight, lookUp, lookFwd, fov) {
    local(cam.pos, shot.from, hole.heading, right, up, fwd);
    local(cam.look, shot.from, hole.heading, lookRight, lookUp, lookFwd);
    cam.fov = fov;
  }

  const cinema = on => { if (WP.ui.cinema) WP.ui.cinema(on); };

  function startCine(surface) {
    // Long grass would hide a camera at ball height.
    shot.cine = { cut: -1, t: 0, low: surface === 'tee' || surface === 'fairway' || surface === 'fringe' ? 0.1 : 0.26, freeze: 0 };
    cinema(true);
    nextCut();
  }

  function nextCut() {
    const c = shot.cine;
    c.cut++; c.t = 0;
    if (c.cut >= CUTS.length) return endCine();
    if (c.cut === 0) WP.audio.play('whoosh', { power: 0.5, pitch: 0.6 });
    if (c.cut >= 1 && c.cut <= 2) WP.audio.play('whoosh', { power: 0.35, pitch: 0.8 });
  }

  function hitInCine() {
    const c = shot.cine;
    if (c.hit) return;
    c.hit = true; c.freeze = 0.14;
    golfer.setPose('downswing', 1);
    shot.strike();
  }

  // Also used to skip: carries on from wherever the ball has got to.
  function endCine() {
    const riding = shot.cine.cut >= CUTS.length - 1;
    hitInCine();
    shot.cine = null;
    cinema(false);
    if (riding) shot.chase = 1; // the last cut already flies with the ball
    else { aimCamera(); snapTo(); }
  }

  // Returns the speed the world should run at while the cutscene plays.
  function updateCine(dt) {
    const c = shot.cine;
    if (c.freeze > 0) { c.freeze -= dt; return 0.02; }
    const cut = CUTS[c.cut];
    c.t += dt;
    const k = Math.min(1, c.t / cut.len);
    if (c.cut === 1 && k >= CONTACT) hitInCine();
    if (c.hit) {
      // The ride speeds up to normal so play carries on without a jump.
      const ball = c.cut === 3 ? lerp(cut.ball, 1, ease(k)) : cut.ball;
      updateFlight(dt * ball, dt * cut.body);
      if (phase !== 'flight') { shot.cine = null; cinema(false); return 1; }
    }
    cut.play(k);
    const speed = c.cut === 3 ? lerp(0.45, 1, k) : c.cut === 2 ? 0.35 : 0.15;
    if (k >= 1) nextCut();
    return speed;
  }

  function updateFlight(dt, bodyDt) {
    const p = shot.res.points, speed = shot.fast ? 3.5 : 1;
    shot.follow = Math.min(1, shot.follow + (bodyDt == null ? dt : bodyDt) / (shot.isPutt ? 0.45 : 0.6));
    golfer.setPose('follow', shot.follow * (shot.isPutt ? shot.power : 1));
    shot.t = Math.min(shot.t + dt * speed, shot.res.duration);
    while (shot.i < p.length - 2 && p[shot.i + 1].t <= shot.t) shot.i++;
    const a = p[shot.i], b = p[Math.min(shot.i + 1, p.length - 1)], k = b.t > a.t ? clamp((shot.t - a.t) / (b.t - a.t), 0, 1) : 1;
    shot.pos.set(lerp(a.x, b.x, k), lerp(a.y, b.y, k), lerp(a.z, b.z, k));
    world.setBall(shot.pos.x, shot.pos.y, shot.pos.z, !shot.sunk);
    if (b.x !== a.x || b.z !== a.z) shot.dir += wrap(headingTo(a, b) - shot.dir) * damp(3, dt);
    const ev = shot.res.events;
    while (shot.ev < ev.length && ev[shot.ev].t <= shot.t) onEvent(ev[shot.ev++]);
    if (shot.t >= shot.res.duration) settle();
  }

  function onEvent(e) {
    const power = clamp(e.speed / 25, 0.1, 1);
    if (e.type === 'land' || e.type === 'bounce') {
      WP.audio.play('bounce', { power });
      if (e.speed > 4 && e.surface !== 'bunker') world.burst('grass', e, { power: power * 0.6 });
    } else if (e.type === 'sand') { WP.audio.play('sand', { power }); world.burst('sand', e, { power }); }
    else if (e.type === 'splash') { WP.audio.play('splash', { power }); world.burst('splash', e, { power }); }
    else if (e.type === 'tree') { WP.audio.play('tree', { power }); world.burst('leaves', e, { power }); }
    else if (e.type === 'lip') { WP.audio.play('lip'); WP.ui.flash('Lipped out!', 'ok'); }
    else if (e.type === 'pin') { WP.audio.play('pin'); WP.ui.flash('Off the stick!', 'nice'); }
    else if (e.type === 'cup') { WP.audio.play('cup'); shot.sunk = true; }
  }

  function settle() {
    const end = shot.res.end;
    world.trail('none');
    if (!shot.isPutt && !end.water && !end.oob) hole.longest = Math.max(hole.longest, shot.res.total);
    if (end.holed) return holeOut();
    if (end.water || end.oob) {
      hole.strokes++;
      WP.audio.play('aww');
      WP.ui.flash(end.water ? 'Splash! +1' : 'Out of bounds! +1', 'bad');
      shot.sulk = true;
      hole.ball = end.water ? dropSpot(end.lastDry) : { x: shot.from.x, z: shot.from.z };
    } else {
      hole.ball = { x: end.x, z: end.z };
      const left = dist(hole.ball, course.pin);
      if (shot.isPutt && left < 0.45) { shot.tapIn = true; hole.strokes++; hole.putts++; WP.ui.flash('Tap-in', 'info'); }
      else if (shot.isPutt) { if (left < 1) WP.audio.play('aww'); }
      else if (end.surface === 'green') { WP.ui.flash('On the green!', 'nice'); WP.audio.play('cheer'); }
      else if (end.surface === 'bunker') WP.ui.flash('In the sand', 'ok');
      else WP.ui.flash(Math.round(shot.res.total) + ' m', 'info');
    }
    setPhase('settled');
  }

  // Step back from the edge until the ball is on proper ground.
  function dropSpot(p) {
    const dx = shot.from.x - p.x, dz = shot.from.z - p.z, d = Math.hypot(dx, dz) || 1;
    for (let s = 1.5; s < d; s += 1) {
      const x = p.x + dx / d * s, z = p.z + dz / d * s, surface = course.surfaceAt(x, z);
      if (surface !== 'water' && surface !== 'oob' && surface !== 'bunker') return { x, z };
    }
    return { x: shot.from.x, z: shot.from.z };
  }

  function holeOut() {
    const n = hole.strokes, d = n - course.par;
    const term = n === 1 ? 'Hole in one!' : { '-3': 'Albatross!', '-2': 'Eagle!', '-1': 'Birdie!', 0: 'Par', 1: 'Bogey', 2: 'Double bogey' }[d] || '+' + d;
    hole.ball = { x: course.pin.x, z: course.pin.z };
    setPhase('holed');
    world.setFlag(true); // out of the way of the celebration
    WP.ui.flash(term, d < 0 ? 'perfect' : d === 0 ? 'nice' : 'info');
    WP.audio.play(d <= 0 ? 'cheer' : 'aww');
    const pin = { x: course.pin.x, y: course.heightAt(course.pin.x, course.pin.z) + 0.3, z: course.pin.z };
    if (d <= 0) world.burst('confetti', pin);
    // Bring the golfer over to enjoy it.
    golfer.group.position.set(pin.x, course.heightAt(pin.x, pin.z), pin.z);
    golfer.group.rotation.y = -shot.dir;
    golfer.play(d <= 0 ? 'celebrate' : 'sad');
    portraitCamera(0.95); snapTo(); // a cut, because the golfer has just jumped to the hole
    const best = loadBest(), isBest = !hole.practice && scoresCount() && (best[cls.id] == null || n < best[cls.id]);
    if (isBest) { best[cls.id] = n; saveBest(best); }
    hole.result = { strokes: n, par: course.par, term, isBest, practice: hole.practice, classId: cls.id,
      stats: { longest: Math.round(hole.longest), perfects: hole.perfects, putts: hole.putts } };
  }

  function rehit() {
    if (!undo || !['aim', 'flight', 'settled'].includes(phase)) return;
    const first = !hole.practice, saved = undo;
    cinema(false);
    hole = JSON.parse(JSON.stringify(saved));
    hole.practice = true;
    world.trail('none');
    shot = null; meter = null;
    setPhase('aim');
    refreshClub(); placeGolfer(); aimDirty = true; snapCamera();
    WP.ui.flash(first ? "Practice: score won't count" : 'Again!', 'info');
  }

  // ---------- Golfer select ----------
  // The golfer under the pointer stands on the tee, facing the camera. Dragging turns them round.

  const stage = { id: null, shown: null, turn: 0, spin: 0, held: 0 };
  const STAGE = { x: 0.3, z: -2.3 };

  function present(id) {
    stage.id = id;
    if (phase === 'title' && cast[id]) step(id);
  }
  function step(id) {
    golfer = callUp(id);
    stage.shown = id;
    stage.turn = 0; stage.spin = 0.75; // turns in to face you
    golfer.setPutting(false); golfer.setClub('DR');
    placeOnStage();
    golfer.play('show');
  }
  // Golfers stand a club's length from the ball, so shift them back to turn on the spot.
  function placeOnStage() {
    const a = golfer.group.rotation.y = facing(), o = golfer.footing, s = Math.sin(a), c = Math.cos(a);
    golfer.group.position.set(STAGE.x - o.x * c - o.z * s, course.heightAt(STAGE.x, STAGE.z), STAGE.z + o.x * s - o.z * c);
  }
  const facing = () => -Math.PI / 2 + 0.22 + stage.turn + stage.spin;

  function updateStage(dt) {
    // Make the one that is wanted first, then the others while nobody is waiting for them.
    if (stage.shown !== stage.id && phaseT > 0.05) step(stage.id);
    else if (phaseT > 1.5 + 0.9 * Object.keys(cast).length) {
      const next = Object.keys(C.classes).find(id => !cast[id]);
      if (next) { callUp(next); callUp(stage.shown); }
    }
    if (!golfer) return;
    stage.spin *= Math.exp(-6 * dt);
    placeOnStage();
    golfer.watch(camera.position);
  }

  function backToTitle() {
    cinema(false);
    setPhase('title');
    stage.shown = null;
    world.setAim(null, null); world.setPuttGrid(false); world.trail('none');
    world.setBall(0, 0, 0, false);
    if (golfer) golfer.group.visible = false;
    world.setFlag(false);
    WP.ui.showTitle(loadBest()); // calls present() for the picked golfer
    titleCamera(); snapTo();
  }

  const loadBest = () => {
    let b = null;
    try { b = JSON.parse(localStorage.getItem('bikkie-best')); } catch (e) { /* storage may be blocked */ }
    return Object.assign({ power: null, balanced: null, accuracy: null }, b);
  };
  // Bots, watch mode and testers (?test) must not set the player's best score.
  const scoresCount = () => !manual && location.hash !== '#watch' && !/[?&]test\b/.test(location.search);
  const saveBest = b => { try { localStorage.setItem('bikkie-best', JSON.stringify(b)); } catch (e) { /* not important */ } };

  // ---------- Camera ----------

  const cam = { pos: v3(0, 30, 40), look: v3(0, 0, -100), fov: 50, wantPos: v3(0, 0, 0), wantLook: v3(0, 0, 0), wantFov: 50, rate: 5, ease: 1 };
  const tmp = { x: 0, z: 0 }, head = { v: null };

  // A point relative to the ball: right, up, forward along the heading.
  function local(out, base, heading, right, up, fwd) {
    const s = Math.sin(heading), c = Math.cos(heading);
    return out.set(base.x + c * right + s * fwd, course.heightAt(base.x, base.z) + up, base.z + s * right - c * fwd);
  }

  function aimCamera() {
    const b = hole.ball, h = hole.heading;
    if (viewPin) {
      const back = Math.min(26, dist(b, course.pin) * 0.6 + 4), a = headingTo(b, course.pin);
      local(cam.wantPos, course.pin, a, 0, back * 0.45 + 1, -back);
      local(cam.wantLook, course.pin, a, 0, 0.3, 0);
      cam.wantFov = 46; cam.rate = 6;
    } else if (phase === 'busy' && eating) {
      golfer.headPos(head.v);
      local(cam.wantPos, b, h, 1.15, 0, 0.55);
      cam.wantPos.y = head.v.y + 0.02;
      cam.wantLook.copy(head.v); cam.wantLook.y -= 0.12;
      cam.wantFov = 42; cam.rate = 9;
    } else if (putting()) {
      const d = dist(b, course.pin);
      local(cam.wantPos, b, h, 0.35, 1.45 + d * 0.05, -(3.6 + d * 0.13));
      local(cam.wantLook, b, h, 0, 0, d * 0.2);
      cam.wantFov = 46; cam.rate = 6;
    } else {
      // Pull in a touch as the power builds.
      const k = meter && meter.stage !== 'idle' ? clamp(meter.power == null ? meter.pos : meter.power, 0, 1) : 0;
      const near = clamp(1 - dist(b, course.pin) / 45, 0, 1); // look over the bunker lip on short shots
      local(cam.wantPos, b, h, 0.35, 1.7 - k * 0.1 + near * 1.1, -(5.2 - k * 0.45 + near * 0.6));
      local(cam.wantLook, b, h, 0.3, -0.15, 9);
      cam.wantFov = 50 - k * 3; cam.rate = 6;
    }
  }

  function flightCamera(dt) {
    const p = shot.pos, res = shot.res, t = shot.t;
    const ground = course.heightAt(p.x, p.z), high = p.y - ground;
    if (shot.isPutt) {
      const b = shot.from, d = dist(b, course.pin);
      tmp.x = lerp(b.x, p.x, 0.55); tmp.z = lerp(b.z, p.z, 0.55);
      local(cam.wantPos, tmp, hole.heading, 0.3, 1.2 + d * 0.04, -(2.2 + d * 0.06));
      cam.wantLook.set(lerp(p.x, course.pin.x, 0.35), p.y, lerp(p.z, course.pin.z, 0.35)); // keeps the hole in view
      cam.wantFov = 42; cam.rate = 4;
    } else if (t < Math.min(0.75, res.duration * 0.3)) {
      // Stay with the golfer and watch it go.
      cam.wantLook.copy(p); cam.wantFov = 48; cam.rate = 7;
    } else {
      shot.chase = Math.min(1, (shot.chase || 0) + dt / 0.45);
      cam.ease = shot.chase * shot.chase; // ease away from the golfer, no jolt
      const landed = shot.ev > 0 && high < 0.5;
      const back = landed ? 7 : 13 + high * 0.25, up = landed ? 2.4 : 3.2 + high * 0.1;
      cam.wantPos.set(p.x - Math.sin(shot.dir) * back, p.y + up, p.z + Math.cos(shot.dir) * back);
      cam.wantLook.set(p.x + Math.sin(shot.dir) * 3, p.y, p.z - Math.cos(shot.dir) * 3);
      cam.wantFov = landed ? 46 : 56; cam.rate = landed ? 3 : 3.6;
    }
  }

  // Face the golfer. push > 0 leaves room for the result card on the right.
  function portraitCamera(push) {
    const r = golfer.group.rotation.y, g = golfer.group.position, a = r + 0.9 + Math.sin(clock * 0.4) * 0.25;
    const x = g.x - 0.75 * Math.cos(r) + Math.sin(a) * -push, z = g.z + 0.75 * Math.sin(r) + Math.cos(a) * -push;
    cam.wantPos.set(x + Math.cos(a) * 4.2, g.y + 1.5, z - Math.sin(a) * 4.2);
    cam.wantLook.set(x, g.y + 1.05, z); cam.wantFov = 46; cam.rate = 4;
  }

  // Golfer on the right, above the cards, with the hole behind.
  function titleCamera() {
    const y = course.heightAt(STAGE.x, STAGE.z), side = 0.38 * camera.aspect, sway = Math.sin(clock * 0.23) * 0.08;
    const face = golfer && golfer.group.visible ? golfer.headPos(head.v).y : y + 1.6; // tall or short, the head sits at the same height on screen
    cam.wantPos.set(STAGE.x - side + sway, face - 0.18 + Math.sin(clock * 0.31) * 0.02, STAGE.z + 4.4);
    cam.wantLook.set(STAGE.x - side, face - 0.57, STAGE.z); cam.wantFov = 28; cam.rate = 5;
  }

  function updateCamera(dt) {
    cam.ease = 1;
    if (phase === 'title') titleCamera();
    else if (phase === 'flight') flightCamera(dt);
    else if (phase === 'settled') { if (shot && shot.sulk === 'on') portraitCamera(0); }
    else if (phase === 'holed') portraitCamera(0.95);
    else aimCamera();

    const floor = course.heightAt(cam.wantPos.x, cam.wantPos.z) + 0.5;
    if (cam.wantPos.y < floor) cam.wantPos.y = floor;
    const k = damp(cam.rate, dt);
    cam.pos.lerp(cam.wantPos, k * cam.ease);
    cam.look.lerp(cam.wantLook, Math.min(1, k * 1.5));
    cam.fov = lerp(cam.fov, cam.wantFov, k);
    applyCamera(dt);
  }

  function applyCamera(dt) {
    const floor = course.heightAt(cam.pos.x, cam.pos.z) + (shot && shot.cine ? 0.07 : 0.35);
    camera.position.copy(cam.pos);
    if (camera.position.y < floor) camera.position.y = floor;
    if (shake > 0.001) {
      const s = shake * 0.12;
      camera.position.x += (Math.random() - 0.5) * s; camera.position.y += (Math.random() - 0.5) * s;
      shake *= Math.exp(-9 * dt);
    }
    camera.lookAt(cam.look);
    if (Math.abs(camera.fov - cam.fov) > 0.01) { camera.fov = cam.fov; camera.updateProjectionMatrix(); }
  }

  function snapCamera() { aimCamera(); snapTo(); }
  function snapTo() {
    cam.pos.copy(cam.wantPos); cam.look.copy(cam.wantLook); cam.fov = cam.wantFov;
  }

  // ---------- Loop ----------

  function setPhase(p) { phase = p; phaseT = 0; }

  function update(dt) {
    clock += dt; phaseT += dt;
    if (hitstop > 0) { hitstop -= dt; applyCamera(dt); world.update(dt * 0.15, clock); world.render(); return; }

    let speed = 1; // cutscenes slow the world down, never the camera or the controls
    if (phase === 'title') updateStage(dt);
    else if (phase === 'aim') {
      const dir = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
      if (dir) {
        keys.held = (keys.held || 0) + dt;
        const fine = keys.ShiftLeft || keys.ShiftRight;
        turn(dir * dt * (fine ? 0.04 : putting() ? 0.22 : 0.35) * Math.min(1, 0.25 + keys.held));
      } else keys.held = 0;
      if (aimDirty) refreshAim();
    } else if (phase === 'meter') updateMeter(now());
    else if (phase === 'flight') { if (shot.cine) speed = updateCine(dt); else updateFlight(dt); }
    else if (phase === 'settled' && shot && shot.tapIn) {
      if (phaseT > 0.9) { WP.audio.play('cup'); world.setBall(0, 0, 0, false); holeOut(); }
    } else if (phase === 'settled' && shot && shot.sulk) {
      if (shot.sulk === true && phaseT > 0.9) { shot.sulk = 'on'; golfer.play('sad'); portraitCamera(0); snapTo(); }
      if (phaseT > 2.9) setupShot(true);
    } else if (phase === 'settled' && phaseT > (shot && shot.isPutt ? 0.8 : 1.5)) setupShot(true);
    else if (phase === 'holed' && hole.result && phaseT > 2.6) { WP.ui.showResult(hole.result); hole.result = null; }

    if (golfer && golfer.group.visible) golfer.update(dt * speed, windVec());
    if (shot && shot.cine) applyCamera(dt); else updateCamera(dt);
    world.update(dt * speed, clock);
    world.render();
    if (phase !== 'title' && hole) WP.ui.update(hudState());
  }

  let last = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    if (manual) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    update(dt);
  }

  // One object, refilled every frame.
  const hud = { lie: {}, wind: {}, club: {}, skill: {}, contact: null, meter: {}, ball: {}, flight: null, tune };
  const flightInfo = { dist: 0, height: 0 };
  function hudState() {
    const surface = lie(), s = C.surfaces[surface], c = club(), flying = phase === 'flight' && shot;
    hud.phase = phase; hud.classId = cls.id; hud.strokes = hole.strokes; hud.practice = hole.practice; hud.par = course.par; hud.holeName = course.name;
    hud.toPin = dist(flying ? shot.pos : hole.ball, course.pin);
    hud.pinRise = course.heightAt(course.pin.x, course.pin.z) - course.heightAt(hole.ball.x, hole.ball.z);
    hud.lie.name = surface; hud.lie.label = s.label; hud.lie.powerMul = s.powerMul;
    hud.wind.speed = wind.speed * tune.wind; hud.wind.rel = wrap(wind.heading - hole.heading);
    hud.club.id = c.id; hud.club.name = c.name; hud.club.dist = c.putter ? C.puttRanges[hole.rangeIdx] : Math.round(clubCarry(c, surface));
    hud.clubs = C.clubs.filter(k => !k.putter || canPutt(surface)).map(k => ({ id: k.id, name: k.name, dist: k.putter ? C.puttRanges[hole.rangeIdx] : Math.round(clubCarry(k, surface)) }));
    hud.putting = putting(); hud.puttRange = C.puttRanges[hole.rangeIdx];
    hud.stamina = hole.stamina; hud.staminaMax = cls.stamina; hud.mentality = hole.mentality; hud.mentalityMax = cls.mentality;
    const sk = skill();
    hud.skill.name = sk.name; hud.skill.desc = sk.desc; hud.skill.armed = hole.skillOn; hud.skill.ok = canAffordSkill() && !putting();
    hud.items = Object.keys(C.items).map((id, i) => ({ id, name: C.items[id].name, desc: C.items[id].desc, count: hole.items[id],
      armed: hole.snack === id, ok: itemOk(id), key: String(i + 1) }));
    hud.contact = hole.contact;
    const m = hud.meter;
    m.stage = meter ? meter.stage : 'idle'; m.pos = meter ? meter.pos : 0; m.power = meter ? meter.power : null;
    m.sweet = meter ? meter.sweet : S.sweet * cls.sweetMul * tune.sweet; m.nice = meter ? meter.nice : S.nice * cls.sweetMul * tune.sweet;
    m.cap = !putting() && hole.stamina < cls.stamina * 0.1 ? S.lowStaminaCap : 1; m.target = target && Math.min(target, m.cap);
    hud.ball.x = flying ? shot.pos.x : hole.ball.x; hud.ball.z = flying ? shot.pos.z : hole.ball.z;
    hud.heading = hole.heading; hud.landing = phase === 'aim' || phase === 'meter' ? landing : null;
    if (flying) {
      flightInfo.dist = dist(shot.from, shot.pos);
      flightInfo.height = Math.max(0, shot.pos.y - course.heightAt(shot.pos.x, shot.pos.z));
      hud.flight = flightInfo;
    } else hud.flight = null;
    return hud;
  }

  // ---------- Input ----------

  function bindInput() {
    const stamp = e => (manual ? now() : e.timeStamp || performance.now());
    let drag = null;
    window.addEventListener('pointerdown', e => {
      WP.audio.init();
      if (e.button === 2) { if (phase === 'meter') cancelSwing(); else drag = e.clientX; return; }
      if (e.button === 0 && phase !== 'title' && phase !== 'holed') swingClick(stamp(e));
    });
    window.addEventListener('pointermove', e => {
      if (drag === null) return;
      turn((e.clientX - drag) * (putting() ? 0.0009 : 0.0016));
      drag = e.clientX;
    });
    window.addEventListener('pointerup', () => { drag = null; });
    window.addEventListener('contextmenu', e => e.preventDefault());
    // A mouse wheel notch is about 100. Trackpads send many small steps, so add them up.
    let rolled = 0;
    window.addEventListener('wheel', e => {
      const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      if (phase !== 'aim' || !step || (e.target.closest && e.target.closest('.tuning'))) return;
      if (step * rolled < 0) rolled = 0;
      rolled += step;
      if (Math.abs(rolled) < 60) return;
      changeClub(rolled < 0 ? 1 : -1);
      rolled = 0;
    }, { passive: true });
    window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; viewPin = false; });
    window.addEventListener('keyup', e => { keys[e.code] = false; if (e.code === 'KeyV') viewPin = false; });
    window.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (phase === 'title') return;
      if (phase === 'holed') {
        if (hole.result || e.repeat) return; // the card isn't up yet
        if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); playAgain(); }
        if (e.code === 'Escape') backToTitle();
        return;
      }
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      keys[e.code] = true;
      if (e.repeat) return;
      switch (e.code) {
        case 'Space': swingClick(stamp(e)); break;
        case 'KeyW': case 'ArrowUp': changeClub(1); break;
        case 'KeyS': case 'ArrowDown': changeClub(-1); break;
        case 'KeyQ': toggleSkill(); break;
        case 'Digit1': case 'Digit2': case 'Digit3': useItem(Object.keys(C.items)[+e.code.slice(5) - 1]); break;
        case 'KeyV': if (phase === 'aim') viewPin = true; break;
        case 'KeyR': rehit(); break;
        case 'KeyT': WP.ui.toggleTuning(); break;
        case 'KeyM': mute(); break;
        case 'Escape': if (phase === 'meter') cancelSwing(); else quit(); break;
      }
    });
  }

  let volumeWas = 0.7;
  function mute() {
    if (tune.volume > 0) { volumeWas = tune.volume; setTune('volume', 0); WP.ui.flash('Sound off', 'info'); }
    else { setTune('volume', volumeWas); WP.ui.flash('Sound on', 'info'); }
  }

  // Esc twice leaves the round.
  let quitAt = -1e9;
  function quit() {
    if (phase !== 'aim') return;
    if (now() - quitAt < 2000) { quitAt = -1e9; return backToTitle(); }
    quitAt = now();
    WP.ui.flash('Press Esc again to quit', 'info');
  }

  function playAgain() { WP.ui.showHud(); newRound(); }

  function setTune(key, value) {
    tune[key] = value;
    if (key === 'volume') WP.audio.setVolume(value);
    if (key === 'jiggle') for (const id in cast) cast[id].setJiggle(value);
    if (key === 'wind') applyWind();
    aimDirty = true;
  }

  function boot() {
    const canvas = document.getElementById('view');
    head.v = v3(0, 0, 0);
    world = WP.world;
    ({ scene, camera } = world.init(canvas));
    const resize = () => world.resize(window.innerWidth, window.innerHeight);
    window.addEventListener('resize', resize); resize();
    WP.ui.init(document.getElementById('ui'), {
      onStart: start, onPick: present, onSpin: d => { stage.turn = wrap(stage.turn + d * 0.009); }, onSwing: () => swingClick(now()), onAim: d => turn(d * (putting() ? 0.006 : 0.02)), onClub: changeClub,
      onItem: useItem, onSkill: toggleSkill,
      onContact: (x, y) => { if (phase === 'aim') { hole.contact = { x: clamp(x, -1, 1), y: clamp(y, -1, 1) }; aimDirty = true; } },
      onViewPin: on => { viewPin = on && phase === 'aim'; }, onRehit: rehit, onRestart: playAgain,
      onChangeClass: backToTitle, onTune: setTune, onHover: () => WP.audio.play('ui')
    });
    bindInput();
    applyWind();
    backToTitle();
    requestAnimationFrame(frame);
  }
  boot();

  // For automated tests: drive the game with a fake clock.
  return {
    debug: {
      manual(on) { manual = on; },
      step(dt, n) { for (let i = 0; i < (n || 1); i++) update(dt); },
      click: () => swingClick(now()), start, useItem, toggleSkill, changeClub, turn, rehit, setTune,
      get phase() { return phase; }, get hole() { return hole; }, get shot() { return shot; }, get meter() { return meter; },
      get target() { return target; }, get golfer() { return golfer; }, get clock() { return clock; }, cam, wind: w => { if (w) { wind = w; applyWind(); } return wind; }
    }
  };
})();
