(function () {
  const cfg = WP.config.swing, rise = cfg.riseTime * 1000, fall = cfg.returnTime * 1000;
  const make = (o) => WP.swing.create(Object.assign({ meterSpeed: 1, sweet: cfg.sweet, nice: cfg.nice }, o));
  const atPos = p => 1000 + rise + (1 - p) * fall; // when the falling cursor reaches p, for a meter started at 1000

  function swing(powerPos, impactPos, o) {
    const m = make(o);
    m.click(1000);
    m.click(1000 + rise * powerPos);
    m.click(atPos(impactPos));
    return m;
  }

  test('swing: three good clicks give a perfect shot at the chosen power', () => {
    const m = swing(0.8, 0);
    check(m.result.grade === 'perfect' && m.result.impact === 0, m.result.grade);
    check(Math.abs(m.result.power - 0.8) < 0.002, 'power ' + m.result.power.toFixed(3));
  });

  test('swing: early hooks left, late slices right, worse with distance', () => {
    const early = swing(1, 0.1).result, late = swing(1, -0.1).result, nice = swing(1, 0.04).result;
    check(early.impact < 0, 'early ' + early.impact.toFixed(2));
    check(late.impact > 0, 'late ' + late.impact.toFixed(2));
    check(nice.grade === 'nice' && Math.abs(nice.impact) < Math.abs(early.impact), 'nice ' + nice.impact.toFixed(2));
    let prev = 0, ok = true;
    for (let a = 0; a <= 0.35; a += 0.002) { const i = Math.abs(WP.swing.judge(a, cfg.sweet, cfg.nice).impact); if (i < prev - 1e-9) ok = false; prev = i; }
    check(ok && prev === 1, 'error only grows, up to ' + prev);
  });

  test('swing: judged by click time even if no frame was drawn in between', () => {
    const m = swing(0.5, 0.01);
    check(m.result.grade === 'perfect', m.result.grade + ' with zero update() calls');
  });

  test('swing: never clicking power cancels, never clicking impact misses', () => {
    const a = make(); a.click(1000);
    check(a.update(atPos(-0.01)) === 'cancel' && a.stage === 'idle', 'cancel');
    const b = make(); b.click(1000); b.click(1000 + rise * 0.6);
    check(b.update(atPos(cfg.end - 0.05)) === 'miss' && b.result.grade === 'miss' && b.result.power > 0.59, 'miss');
  });

  test('swing: double-clicks do no harm', () => {
    const m = make(); m.click(1000);
    check(m.click(1010) === null, 'second click right after start ignored');
    m.click(1000 + rise * 0.7);
    check(m.click(1000 + rise * 0.72) === null, 'click right after power ignored');
    check(m.click(atPos(0.6)) === null, 'far too early impact ignored');
    check(m.click(atPos(0)) === 'impact' && m.result.grade === 'perfect', 'real click still counts');
  });

  test('swing: power can still be set on the way down, and the cap holds', () => {
    const m = make(); m.click(1000); m.click(atPos(0.6));
    check(Math.abs(m.power - 0.6) < 0.002, 'down power ' + m.power.toFixed(3));
    m.click(atPos(0));
    check(m.result.grade === 'perfect', m.result.grade);
    check(swing(1, 0, { cap: 0.9 }).result.power === 0.9, 'cap');
  });

  test('swing: a slow double-click to start does not set a tiny power', () => {
    for (const gap of [40, 110, 165]) { const m = make(); m.click(1000); check(m.click(1000 + gap) === null && m.power === null, gap + ' ms ignored'); }
    const m = make(); m.click(1000); check(m.click(1200) === 'power', 'a real quick click still sets power');
  });

  test('swing: a double-click on late, low power does not spoil the shot', () => {
    const m = make(); m.click(1000); m.click(atPos(0.25));
    check(m.click(atPos(0.25) + 50) === null, 'second half of the double-click ignored');
    check(m.click(atPos(0)) === 'impact' && m.result.grade === 'perfect', 'real click still counts');
  });

  test('swing: early stays left and late stays right at every sweet spot setting', () => {
    for (const c of Object.values(WP.config.classes)) for (const k of [0.5, 1, 1.65, 2]) for (const o of [0.02, 0.08, 0.13, 0.2, 0.35]) {
      const s = cfg.sweet * c.sweetMul * k, n = cfg.nice * c.sweetMul * k, e = WP.swing.judge(o, s, n).impact, l = WP.swing.judge(-o, s, n).impact;
      check(e <= 0 && e >= -1 && l >= 0 && l <= 1, c.id + ' x' + k + ' at ' + o + ': ' + e.toFixed(2) + ' / ' + l.toFixed(2));
    }
  });

  test('swing: perfect window is humanly possible for every class', () => {
    for (const c of Object.values(WP.config.classes)) {
      const ms = 2 * cfg.sweet * c.sweetMul * fall / c.meterSpeed;
      check(ms > 20 && ms < 80, c.id + ' perfect window ' + ms.toFixed(0) + ' ms');
    }
  });
})();
