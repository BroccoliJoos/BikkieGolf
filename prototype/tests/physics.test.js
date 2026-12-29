(function () {
  const P = WP.physics, C = WP.config, real = WP.course;
  const near = (v, a, b) => v >= a && v <= b;
  const f1 = v => v.toFixed(1);

  // An endless flat field of one surface. Pass a function for a mix, or overrides for slopes and pins.
  const flat = (surface = 'fairway', extra = {}) => Object.assign({
    heightAt: () => 0, normalAt: () => ({ x: 0, y: 1, z: 0 }),
    surfaceAt: typeof surface === 'function' ? surface : () => surface,
    trees: [], pin: { x: 0, z: 9999 }, cupRadius: real.cupRadius, ballRadius: real.ballRadius, waterLevel: -50, bounds: real.bounds
  }, extra);
  const plane = (sx, sz, extra) => {
    const m = Math.hypot(sx, 1, sz);
    return flat('green', Object.assign({ heightAt: (x, z) => sx * x + sz * z, normalAt: () => ({ x: -sx / m, y: 1 / m, z: -sz / m }) }, extra));
  };

  // A Balanced shot with no scatter unless asked for.
  const shot = o => Object.assign({ start: { x: 0, z: 0 }, heading: 0, clubId: 'DR', power: 1, impact: 0, contact: { x: 0, y: 0 },
    curveMul: C.classes.balanced.curveMul, spreadMul: 0, surface: o && o.clubId && o.clubId !== 'DR' ? 'fairway' : 'tee', seed: 1 }, o);
  const hit = (o, course = flat(), wind) => P.shoot(shot(o), { course, wind });
  const landing = r => r.events.find(e => e.type === 'land');
  const has = (r, type) => r.events.some(e => e.type === type);
  const headingTo = (a, b) => Math.atan2(b.x - a.x, -(b.z - a.z));
  const rng = seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;

  const drive = hit();

  test('physics: full driver', () => {
    check(near(drive.carry, 213, 217), 'carry ' + f1(drive.carry));
    check(near(drive.total, 226, 242), 'total ' + f1(drive.total));
    check(near(drive.apex, 22, 38), 'apex ' + f1(drive.apex));
  });

  test('physics: pitch wedge holds the green', () => {
    const r = hit({ clubId: 'PW' }, flat('green'));
    check(near(r.carry, 94, 98), 'carry ' + f1(r.carry));
    check(Math.abs(r.total - r.carry) < 6, 'stops ' + f1(r.total - r.carry) + ' m past landing');
    const back = hit({ clubId: 'PW', contact: { x: 0, y: -1 } }, flat('green')), top = hit({ clubId: 'PW', contact: { x: 0, y: 1 } }, flat('green'));
    check(back.total < r.total && r.total < top.total, 'backspin ' + f1(back.total - back.carry) + ', topspin ' + f1(top.total - top.carry));
  });

  test('physics: half power is half the carry', () => {
    for (const c of C.clubs) {
      if (c.putter) continue;
      const k = hit({ clubId: c.id, power: 0.5 }).carry / hit({ clubId: c.id }).carry;
      check(near(k, 0.47, 0.53), c.id + ' ' + (k * 100).toFixed(1) + '%');
    }
  });

  test('physics: every club and power-up solves to its carry', () => {
    let worst = 0, at = '';
    for (const c of C.clubs) for (const m of [0.92, 1, 1.12, 1.12 * 1.15, 1.12 * 1.12 * 1.15]) for (const l of [0.75, 1]) for (const y of [-1, 0, 1]) for (const s of [1, 1.6]) {
      if (c.putter) continue;
      const got = hit({ clubId: c.id, carryMul: m, launchMul: l, spinMul: s, contact: { x: 0, y } }).carry, e = Math.abs(got / (c.carry * m) - 1);
      if (e > worst) { worst = e; at = [c.id, m.toFixed(2), l, y, s].join('/'); }
    }
    check(worst < 0.01, 'worst error ' + (worst * 100).toFixed(2) + '% (' + at + ')');
    const op = hit({ carryMul: 1.12 * 1.12 * 1.15 });
    check(op.apex < 75, 'biggest drive: carry ' + f1(op.carry) + ', apex ' + f1(op.apex));
  });

  test('physics: lies cost distance as configured', () => {
    for (const s of ['fairway', 'rough', 'deep', 'bunker']) {
      const a = hit({ clubId: '8I', surface: s }).carry / 122, b = C.surfaces[s].powerMul;
      check(Math.abs(a - b) < 0.01, '8I from ' + s + ' ' + (a * 100).toFixed(0) + '%');
    }
    const k = hit({ surface: 'fairway' }).carry / drive.carry;
    check(Math.abs(k - C.clubs[0].offTeeMul) < 0.01, 'driver off the deck ' + (k * 100).toFixed(0) + '%');
  });

  test('physics: wind', () => {
    const head = drive.carry - hit({}, flat(), { x: 0, z: 5 }).carry, tail = hit({}, flat(), { x: 0, z: -5 }).carry - drive.carry;
    check(near(head, 12, 24), 'headwind loses ' + f1(head));
    check(near(tail, 7, 18), 'tailwind gains ' + f1(tail));
    const c = hit({}, flat(), { x: 5, z: 0 }), l = hit({}, flat(), { x: -5, z: 0 });
    check(near(landing(c).x, 9, 20) && near(c.end.x, 9, 20), 'crosswind lands ' + f1(landing(c).x) + ', ends ' + f1(c.end.x));
    check(Math.abs(l.end.x + c.end.x) < 0.01, 'same the other way');
    const laser = hit({ windMul: C.skills.laser.windMul }, flat(), { x: 5, z: 0 });
    check(laser.end.x < c.end.x * 0.5, 'windMul 0.35 drifts ' + f1(laser.end.x));
  });

  test('physics: mistimed driver', () => {
    for (const i of [-1, 1]) {
      const r = hit({ impact: i }), off = r.end.x * i;
      check(near(off, 35, 60), 'impact ' + i + ' ends ' + f1(off) + ' offline');
      check(near(1 - r.total / drive.total, 0.15, 0.25), (100 - r.total / drive.total * 100).toFixed(0) + '% shorter overall');
      check(near(1 - r.carry / drive.carry, 0.15, 0.25), (100 - r.carry / drive.carry * 100).toFixed(0) + '% shorter in the air');
    }
    const small = hit({ impact: 0.25 });
    check(near(small.end.x, 5, 20), 'impact 0.25 ends ' + f1(small.end.x) + ' offline');
  });

  test('physics: chosen curve', () => {
    for (const x of [-1, 1]) for (const m of [1, 1.25]) {
      const r = hit({ contact: { x, y: 0 }, curveMul: m });
      check(near(landing(r).x * x, 12, 25) && near(r.end.x * x, 12, 25), 'contact ' + x + ' curve x' + m + ' lands ' + f1(landing(r).x) + ', ends ' + f1(r.end.x));
    }
  });

  test('physics: spread is small, fair and grows with the shot', () => {
    const run = o => {
      let far = 0, sum = 0;
      for (let seed = 1; seed <= 150; seed++) {
        const x = landing(hit(Object.assign({ seed, spreadMul: 1 }, o))).x;
        far = Math.max(far, Math.abs(x)); sum += x;
      }
      return { far, mean: sum / 150 };
    };
    const dr = run({}), pw = run({ clubId: 'PW' }), sw = run({ clubId: 'SW' }), wild = run({ spreadMul: 1.5 });
    check(near(dr.far, 3, 4.6), 'driver within ' + f1(dr.far) + ' m');
    check(Math.abs(dr.mean) < 0.5, 'driver average ' + dr.mean.toFixed(2));
    check(pw.far <= 1 && sw.far <= 1, 'PW within ' + pw.far.toFixed(2) + ', SW ' + sw.far.toFixed(2));
    check(wild.far > dr.far * 1.3, 'spread x1.5 within ' + f1(wild.far));
  });

  test('physics: putts roll the chosen range', () => {
    for (const R of C.puttRanges) {
      const r = hit({ clubId: 'PT', surface: 'green', puttRange: R }, flat('green'));
      check(near(r.total / R, 0.96, 1.04), R + ' m rolls ' + r.total.toFixed(2));
    }
    const half = hit({ clubId: 'PT', surface: 'green', puttRange: 8, power: 0.5 }, flat('green'));
    check(near(half.total, 3.84, 4.16), 'half of 8 m rolls ' + half.total.toFixed(2));
    const push = hit({ clubId: 'PT', surface: 'green', puttRange: 8, impact: 1 }, flat('green')), a = Math.atan2(push.end.x, -push.end.z) * 57.3;
    check(near(a, 3, 5), 'impact 1 pushes ' + f1(a) + ' degrees');
  });

  // Crossing speed v at a cup d metres away needs this range.
  const past = (d, v) => d + v * v / (2 * C.surfaces.green.roll);

  test('physics: holing and lipping out', () => {
    const cup = off => flat('green', { pin: { x: off, z: -5 } });
    const putt = (v, off = 0) => hit({ clubId: 'PT', surface: 'green', puttRange: past(5, v) }, cup(off));
    for (const v of [0.3, 1, 1.6]) {
      const r = putt(v);
      check(r.end.holed && has(r, 'cup') && Math.hypot(r.end.x, r.end.z + 5) < 0.01, v + ' m/s drops');
    }
    for (const v of [1.85, 2.5, 4]) {
      const r = putt(v);
      check(!r.end.holed && has(r, 'lip'), v + ' m/s lips out, ends ' + f1(Math.hypot(r.end.x, r.end.z + 5)) + ' m away');
    }
    check(putt(0.6, 0.09).end.holed, 'a slow putt drops on the edge');
    const lip = putt(1.5, 0.09);
    check(!lip.end.holed && has(lip, 'lip') && lip.end.x > 0.2, 'a firm one on the edge horseshoes round it, ' + f1(lip.end.x) + ' m sideways');
    check(!has(putt(0.5, 0.15), 'lip') && !putt(0.5, 0.15).end.holed, 'missing by 4 cm is a miss');
  });

  test('physics: putts follow the slope', () => {
    const roll = course => hit({ clubId: 'PT', surface: 'green', puttRange: 8 }, course);
    const side = roll(plane(-0.02, 0)); // falls away to +x
    check(near(side.end.x, 0.4, 2.5), '8 m putt on a 2% side slope breaks ' + side.end.x.toFixed(2) + ' m');
    const up = roll(plane(0, -0.02)).total, down = roll(plane(0, 0.02)).total;
    check(up < 7.2 && down > 8.8 && down < 13, 'uphill ' + f1(up) + ', downhill ' + f1(down));
    const steep = roll(plane(0, 0.12));
    check(steep.duration < 40, 'even a 12% slope lets go after ' + f1(steep.duration) + ' s');
  });

  test('physics: same input, same result', () => {
    const o = { start: { x: 0, z: 0 }, heading: -0.05, impact: 0.3, spreadMul: 1.5, power: 0.93, seed: 77 }, env = { wind: { x: 3, z: 2 } };
    const a = JSON.stringify(P.shoot(shot(o), env)), launch = P.buildLaunch(shot(o));
    check(a === JSON.stringify(P.shoot(shot(o), env)), 'shoot twice');
    check(a === JSON.stringify(P.simulate(launch, env)) && a === JSON.stringify(P.simulate(launch, env)), 'simulate twice from one launch');
    check(a !== JSON.stringify(P.shoot(shot(Object.assign({}, o, { seed: 78 })), env)), 'another seed differs');
    const p = P.preview(shot(o)), q = P.preview(shot(Object.assign({}, o, { impact: -1, spreadMul: 9 })));
    check(p.end.x === q.end.x && p.end.z === q.end.z, 'preview ignores timing and scatter');
  });

  test('physics: result shape', () => {
    const r = drive, last = r.points[r.points.length - 1];
    check(r.points.every((p, i) => Math.abs(p.t - i / 60) < 1e-9), r.points.length + ' points, 1/60 s apart');
    check(r.points[0].x === 0 && Math.abs(r.points[0].y - real.ballRadius) < 1e-9, 'starts at the ball');
    check(last.x === r.end.x && last.y === r.end.y && last.z === r.end.z && last.t === r.duration, 'finishes at end, ' + f1(r.duration) + ' s');
    check(r.events.every((e, i) => (!i || e.t >= r.events[i - 1].t) && e.t <= r.duration), r.events.map(e => e.type).join(' '));
    check(r.end.surface === 'fairway' && r.end.lastDry.z === r.end.z, 'lastDry is the ball when nothing went wrong');
  });

  test('physics: water', () => {
    const pond = flat((x, z) => (z < -100 && z > -500 ? 'water' : 'fairway'), { heightAt: (x, z) => (z < -100 && z > -500 ? -3 : 0), waterLevel: -0.3 });
    const air = hit({}, pond), roll = hit({ clubId: 'PW', power: 0.99, contact: { x: 0, y: 1 } }, pond);
    for (const [r, how] of [[air, 'flying'], [roll, 'rolling']]) {
      check(r.end.water && !r.end.oob && r.events[r.events.length - 1].type === 'splash', how + ' in: ' + r.events.map(e => e.type).join(' '));
      check(near(r.end.lastDry.z, -100, -99.4), how + ' last dry point z ' + f1(r.end.lastDry.z));
    }
    const lake = P.shoot(shot({ heading: headingTo(real.tee, real.lake) }), {});
    check(lake.end.water && lake.end.surface === 'water' && lake.end.y > real.waterLevel, 'real lake: splash after ' + f1(lake.carry) + ' m');
    check(near(real.surfaceAt(lake.end.lastDry.x, lake.end.lastDry.z) === 'water' ? 1 : 0, 0, 0), 'drop is on ' + real.surfaceAt(lake.end.lastDry.x, lake.end.lastDry.z));
  });

  test('physics: out of bounds', () => {
    const r = P.shoot(shot({ start: { x: -60, z: -150 }, heading: -Math.PI / 2, clubId: '6I', surface: 'fairway' }), { course: Object.assign({}, real, { trees: [] }) });
    check(r.end.oob && !r.end.water && has(r, 'oob'), 'ends ' + f1(r.end.x) + ', ' + r.events.map(e => e.type).join(' '));
    check(near(r.end.lastDry.x, real.bounds.minX, real.bounds.minX + 0.6), 'last in-bounds x ' + f1(r.end.lastDry.x));
  });

  test('physics: flagstick', () => {
    let hits = 0, drops = 0, far = 0;
    const stick = flat('green', { pin: { x: 0, z: landing(hit({ clubId: 'PW' }, flat('green'))).z + 0.4 } });
    for (let seed = 1; seed <= 120; seed++) {
      const r = hit({ clubId: 'PW', seed }, stick);
      if (!has(r, 'pin')) continue;
      hits++;
      if (r.end.holed) drops++; else far = Math.max(far, Math.hypot(r.end.x, r.end.z - stick.pin.z));
    }
    check(hits > 100, hits + ' of 120 perfect shots hit the stick');
    check(near(drops / hits, 0.2, 0.6), (drops / hits * 100).toFixed(0) + '% drop');
    check(far < 8, 'the rest stay within ' + f1(far) + ' m');
  });

  test('physics: trees', () => {
    const tree = (z, k = 1) => ({ x: 0, z, y: 0, trunkR: 0.3 * k, trunkH: 3.2 * k, canopyR: 3.1 * k, canopyRy: 2.6 * k, canopyY: 5 * k });
    const trunk = hit({}, flat('rough', { trees: [tree(-8)] })), leaves = hit({ clubId: '8I' }, flat('rough', { trees: [tree(-14)] }));
    check(has(trunk, 'tree') && near(trunk.end.z, -8, 6), 'driver into a trunk comes back, ends ' + f1(trunk.end.z));
    const clear = hit({ clubId: '8I' }, flat('rough')).total;
    check(has(leaves, 'tree') && leaves.total < clear * 0.6, 'leaves cut ' + f1(clear) + ' m to ' + f1(leaves.total));
    const over = hit({ clubId: 'PW' }, flat('rough', { trees: [tree(-40)] }));
    check(!has(over, 'tree'), 'a wedge clears one 40 m out');
    const putt = hit({ clubId: 'PT', surface: 'green', puttRange: 8 }, flat('green', { trees: [tree(-4)] }));
    check(!has(putt, 'tree'), 'putts ignore trees');
  });

  test('physics: sand wedge gets out of every bunker', () => {
    const open = Object.assign({}, real, { trees: [] });
    let stuck = 0, n = 0, short = Infinity;
    for (const b of real.bunkers) for (let a = 0; a < 6.28; a += 0.52) for (const k of [0, 0.75]) {
      const start = { x: b.x + Math.cos(a) * b.rx * k * 0.7, z: b.z + Math.sin(a) * b.rx * k * 0.7 };
      if (real.surfaceAt(start.x, start.z) !== 'bunker') continue;
      const r = P.shoot(shot({ start, heading: a * 3, clubId: 'SW', power: 0.8, surface: 'bunker' }), { course: open });
      n++; short = Math.min(short, r.carry);
      if (Math.hypot(r.end.x - b.x, r.end.z - b.z) < b.rx) stuck++;
    }
    check(n > 40 && stuck === 0, stuck + ' of ' + n + ' stayed in, shortest carry ' + f1(short));
  });

  test('physics: 400 random shots all behave', () => {
    const rnd = rng(42), B = real.bounds, tally = {};
    let longest = 0, low = 0, jump = 0, bad = 0, wet = 0, greenTime = 0;
    for (let i = 0; i < 400; i++) {
      let x, z, s;
      do { x = B.minX + rnd() * (B.maxX - B.minX); z = B.minZ + rnd() * (B.maxZ - B.minZ); s = real.surfaceAt(x, z); } while (s === 'water' || s === 'oob');
      // Every other shot goes roughly at the pin, so greens and flagsticks get tested too.
      const heading = i % 2 ? rnd() * 6.28 : headingTo({ x, z }, real.pin) + (rnd() - 0.5) * 0.2;
      const r = P.shoot(shot({ start: { x, z }, heading, clubId: C.clubs[Math.floor(rnd() * 8)].id, power: rnd(), impact: rnd() * 2 - 1,
        contact: { x: rnd() * 2 - 1, y: rnd() * 2 - 1 }, carryMul: 0.9 + rnd() * 0.5, spinMul: rnd() < 0.3 ? 1.6 : 1, spreadMul: 1.5, surface: s,
        puttRange: C.puttRanges[Math.floor(rnd() * 4)], seed: i }), { wind: { x: rnd() * 14 - 7, z: rnd() * 14 - 7 } });
      const p = r.points, e = r.end;
      if (![e.x, e.y, e.z, r.carry, r.total, r.apex, e.lastDry.x, e.lastDry.z].every(Number.isFinite) || !p.every(q => Number.isFinite(q.x + q.y + q.z))) bad++;
      longest = Math.max(longest, r.duration);
      for (const q of p) low = Math.min(low, q.y - real.heightAt(q.x, q.z) - real.ballRadius);
      // Nothing but gravity and slopes speeds a ball up, so each step may only be a hair longer than the last.
      for (let k = 2; k < p.length; k++) {
        const d = Math.hypot(p[k].x - p[k - 1].x, p[k].y - p[k - 1].y, p[k].z - p[k - 1].z);
        const d0 = Math.hypot(p[k - 1].x - p[k - 2].x, p[k - 1].y - p[k - 2].y, p[k - 1].z - p[k - 2].z);
        jump = Math.max(jump, d - d0);
      }
      const dry = real.surfaceAt(e.lastDry.x, e.lastDry.z);
      if (dry === 'water' || dry === 'oob') wet++;
      if (e.surface === 'green') greenTime = Math.max(greenTime, r.duration);
      const how = e.holed ? 'holed' : e.water ? 'water' : e.oob ? 'oob' : e.surface;
      tally[how] = (tally[how] || 0) + 1;
    }
    check(bad === 0, bad + ' with broken numbers');
    check(longest < 40, 'longest ' + f1(longest) + ' s, on the green ' + f1(greenTime) + ' s');
    check(low > -0.005, 'deepest into the ground ' + (low * 1000).toFixed(1) + ' mm');
    check(jump < 0.1, 'biggest jump between points ' + (jump * 100).toFixed(1) + ' cm');
    check(wet === 0, wet + ' drops in hazards');
    check(true, JSON.stringify(tally));
  });

  test('physics: nothing trickles on the real green', () => {
    let slow = 0, n = 0;
    for (let a = 0; a < 6.28; a += 0.4) for (const R of [4, 8, 15]) {
      const start = { x: real.green.x + Math.cos(a) * 7, z: real.green.z + Math.sin(a) * 7 };
      const r = P.shoot(shot({ start, heading: a * 2, clubId: 'PT', puttRange: R, surface: 'green' }), {});
      slow = Math.max(slow, r.duration); n++;
    }
    check(slow < 14, 'slowest of ' + n + ' putts takes ' + f1(slow) + ' s');
  });

  test('physics: quick enough', () => {
    const go = (n, fn) => { const t = performance.now(); for (let i = 0; i < n; i++) fn(i); return (performance.now() - t) / n; };
    const one = go(60, i => P.shoot(shot({ heading: -0.05, power: 0.8 + i / 400, seed: i }), {})), aim = go(60, i => P.preview(shot({ heading: -0.1 + i / 600 })));
    check(one < 12, 'new shot ' + f1(one) + ' ms');
    check(aim < 8, 'aim preview ' + f1(aim) + ' ms');
  });

  // Not pass or fail: numbers for balancing the hole.
  test('physics: readout from the real tee', () => {
    const drives = (name, k, heading) => {
      const r = P.shoot(shot({ heading, carryMul: k }), {}), e = r.end, left = Math.hypot(e.x - real.pin.x, e.z - real.pin.z);
      check(true, name + ': carry ' + r.carry.toFixed(0) + ', ' + (e.water ? 'WATER' : e.surface) + ', ' + left.toFixed(0) + ' m to pin');
      return r;
    };
    const safe = headingTo(real.tee, real.path[2]), pin = headingTo(real.tee, real.pin), K = C.classes, big = K.power.carryMul * C.skills.overdrive.carryMul;
    for (const id in K) drives(K[id].name + ' safe line', K[id].carryMul, safe);
    for (const id in K) drives(K[id].name + ' at pin', K[id].carryMul, pin);
    for (const id in K) drives(K[id].name + ' + Bikkie at pin', K[id].carryMul * C.items.bikkie.carryMul, pin);
    drives('Power + Overdrive at pin', big, pin);
    const all = drives('Power + Bikkie + Overdrive at pin', big * C.items.bikkie.carryMul, pin);
    check(true, all.end.water ? 'the full combo CANNOT carry the lake' : 'the full combo carries the lake');
  });
})();
