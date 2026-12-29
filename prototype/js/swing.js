// The three-click swing meter. Driven by timestamps (ms), not frames,
// so a click is judged by when it happened and not by when it was drawn.
window.WP = window.WP || {};

WP.swing = {
  // opts: {meterSpeed, sweet, nice, cap, guard}. guard = ms after the start in which a second click is taken as a double-click.
  create(opts) {
    const cfg = WP.config.swing;
    const rise = cfg.riseTime * 1000 / opts.meterSpeed, fall = cfg.returnTime * 1000 / opts.meterSpeed;
    const guard = opts.guard == null ? 170 : opts.guard;
    let t0 = 0, setAt = 0;

    const m = {
      stage: 'idle', pos: 0, power: null, result: null,
      sweet: opts.sweet, nice: opts.nice, cap: opts.cap == null ? 1 : opts.cap,

      posAt(now) {
        const e = Math.max(0, now - t0);
        return e <= rise ? e / rise : Math.max(cfg.end, 1 - (e - rise) / fall);
      },

      // Returns 'start', 'power', 'impact' or null when the click did nothing.
      click(now) {
        if (m.stage === 'idle') { t0 = now; m.stage = 'power'; m.pos = 0; return 'start'; }
        if (m.stage === 'done') return null;
        m.update(now);
        if (m.stage === 'idle' || m.stage === 'done') return null;
        if (m.power === null) {
          if (now - t0 < guard) return null; // a nervous double-click is not a shot
          m.power = Math.min(m.pos, m.cap);
          setAt = now;
          return 'power';
        }
        // Clicks far too early, or right on top of the power click, are ignored so a double-click can't ruin the shot.
        if (m.stage !== 'return' || m.pos > 0.35 || now - setAt < 80) return null;
        m.finish(m.pos);
        return 'impact';
      },

      // Returns 'cancel' if power was never set, 'miss' if the impact click never came.
      update(now) {
        if (m.stage === 'idle' || m.stage === 'done') return null;
        m.pos = m.posAt(now);
        if (now - t0 > rise) m.stage = 'return';
        if (m.stage === 'return') {
          if (m.power === null && m.pos <= 0) { m.stage = 'idle'; m.pos = 0; return 'cancel'; }
          if (m.pos <= cfg.end) { m.finish(null); return 'miss'; }
        }
        return null;
      },

      finish(offset) {
        m.stage = 'done';
        m.result = WP.swing.judge(offset, m.sweet, m.nice);
        m.result.power = m.power;
      }
    };
    return m;
  },

  // offset: meter position at the impact click. Early (> 0) hooks left, late (< 0) slices right.
  judge(offset, sweet, nice) {
    if (offset === null) return { grade: 'miss', impact: 1, offset: null };
    const a = Math.abs(offset), side = offset > 0 ? -1 : 1;
    if (a <= sweet) return { grade: 'perfect', impact: 0, offset };
    if (a <= nice) return { grade: 'nice', impact: side * 0.14 * (a - sweet) / (nice - sweet), offset };
    const t = Math.min(1, (a - nice) / Math.max(0.02, 0.14 - nice));
    return { grade: t < 0.5 ? 'ok' : 'bad', impact: side * (0.14 + 0.86 * t), offset };
  }
};
