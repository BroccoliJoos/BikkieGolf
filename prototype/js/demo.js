// Watch mode: open index.html#watch and the game plays itself, one golfer after another.
window.WP = window.WP || {};

WP.demo = (function () {
  const C = WP.config, course = WP.course, d = WP.game.debug;
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const headingTo = (a, b) => Math.atan2(b.x - a.x, -(b.z - a.z));
  const frame = () => new Promise(r => requestAnimationFrame(r));
  const wobble = s => (Math.random() + Math.random() + Math.random() - 1.5) * s; // small misses common, big ones rare
  let banner;

  async function wait(ms) { const t = performance.now(); while (performance.now() - t < ms) await frame(); }
  async function until(fn) { while (!fn()) await frame(); }

  async function turnTo(heading) {
    for (let i = 0; i < 400; i++) {
      const left = wrap(heading - d.hole.heading);
      if (Math.abs(left) < 0.0005) return;
      d.turn(Math.sign(left) * Math.min(Math.abs(left), 0.004));
      await frame();
    }
  }

  async function use(id) {
    d.useItem(id);
    await until(() => d.phase === 'aim');
    await wait(500);
  }

  // Try a fan of lines and speeds and keep the one that drops, or finishes closest.
  function readPutt() {
    const b = d.hole.ball, straight = headingTo(b, course.pin), range = C.puttRanges[d.hole.rangeIdx];
    let best = { miss: Infinity, heading: straight, power: d.target || 0.5 };
    for (let a = -0.16; a <= 0.16; a += 0.01) for (const k of [1, 1.08, 1.18]) {
      const power = Math.min(1, (d.target || 1) * k);
      const end = WP.physics.shoot({ start: { x: b.x, z: b.z }, heading: straight + a, clubId: 'PT', power, impact: 0,
        contact: { x: 0, y: 0 }, surface: course.surfaceAt(b.x, b.z), puttRange: range, seed: 1 }, { wind: { x: 0, z: 0 } }).end;
      const miss = end.holed ? Math.abs(a) * 0.1 - 1 : Math.hypot(end.x - course.pin.x, end.z - course.pin.z);
      if (miss < best.miss) best = { miss, heading: straight + a, power };
    }
    return best;
  }

  async function playShot(classId) {
    const h = d.hole, cls = C.classes[classId], putting = !!C.clubs[h.clubIdx].putter;
    let power = null, error = wobble(putting ? 0.035 : 0.05) / cls.sweetMul * 0.8;
    await wait(1000);
    if (h.stamina < cls.stamina * 0.45 && !h.drank && h.items.cordial) await use('cordial');

    if (putting) {
      const p = readPutt();
      await turnTo(p.heading + wobble(0.008));
      power = p.power + wobble(0.02);
    } else {
      const wind = d.wind(), tee = h.strokes === 0, brave = tee && classId === 'power';
      if (h.items.bikkie && (tee || Math.random() < 0.25)) await use('bikkie');
      if (brave) { d.toggleSkill(); await wait(500); await turnTo(headingTo(h.ball, course.pin)); }
      else if (classId === 'accuracy' && wind.speed > 3 && h.mentality > 50) { d.toggleSkill(); await wait(500); }
      // Aim off for the crosswind.
      const cross = Math.sin(wind.heading - d.hole.heading) * wind.speed * C.tune.wind;
      const far = Math.min(1, Math.hypot(h.ball.x - course.pin.x, h.ball.z - course.pin.z) / 215);
      await turnTo(d.hole.heading - cross * 0.012 * far * (d.hole.skillOn && classId === 'accuracy' ? 0.35 : 1));
    }
    await wait(700);
    if (power == null) power = Math.min(1, (d.target || 1) + wobble(0.025));
    power = Math.max(power, 0.17); // any sooner counts as a double-click

    // Three clicks, timed off the same clock the player uses.
    d.click();
    const pos = () => d.meter.posAt(performance.now());
    await until(() => !d.meter || pos() >= power - 0.008 || d.meter.stage === 'return');
    if (!d.meter) return;
    d.click();
    await until(() => !d.meter || d.phase !== 'meter' || (d.meter.stage === 'return' && pos() <= error + 0.012));
    if (d.phase === 'meter') d.click();
    await until(() => d.phase !== 'meter');
  }

  async function run() {
    const order = ['power', 'balanced', 'accuracy'];
    for (let i = 0; ; i++) {
      const id = order[i % 3];
      d.start(id);
      banner.firstChild.textContent = 'Watching ' + C.classes[id].golfer + ' (' + C.classes[id].name + ')';
      while (d.phase !== 'holed') {
        await until(() => d.phase === 'aim' || d.phase === 'holed');
        if (d.phase === 'aim') await playShot(id);
        await until(() => d.phase !== 'meter');
      }
      await wait(8500);
    }
  }

  function begin() {
    const ink = C.colors.ink;
    banner = document.createElement('div');
    banner.style.cssText = 'position:fixed;left:1.8rem;top:18rem;z-index:50;display:flex;gap:12px;align-items:center;' +
      'padding:6px 8px 6px 16px;border-radius:99px;background:' + C.colors.yellow + ';color:' + ink + ';border:3px solid ' + ink +
      ';font:600 16px Fredoka,system-ui,sans-serif;white-space:nowrap';
    const btn = document.createElement('button');
    btn.textContent = 'Let me play';
    btn.style.cssText = 'font:inherit;color:#fff;background:' + ink + ';border:0;border-radius:99px;padding:6px 14px;cursor:pointer';
    btn.onclick = () => { location.href = location.pathname; };
    banner.append(document.createElement('span'), btn);
    document.body.append(banner);
    // Spectators can't bump the club, but a click still unlocks the sound.
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'wheel']) {
      window.addEventListener(type, e => {
        WP.audio.init();
        if (!banner.contains(e.target)) e.stopImmediatePropagation();
      }, true);
    }
    run();
  }

  if (location.hash === '#watch') begin();
  window.addEventListener('hashchange', () => location.reload());
  return { readPutt };
})();
