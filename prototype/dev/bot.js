// Test helper, not part of the game. Load it into index.html to play shots on a fake clock:
//   BOT.start('power'); BOT.shot({power: 1, offset: 0}); BOT.round('balanced', {error: 0.03})
window.BOT = (function () {
  const D = () => WP.game.debug, dt = 1 / 120;
  const until = (fn, max) => { let n = 0; while (!fn() && n++ < (max || 6000)) D().step(dt); return n * dt; };

  const real = { render: WP.world.render, update: WP.world.update };

  return {
    // Skip drawing so whole rounds take a moment. draw(true) turns it back on for screenshots.
    draw(on) { WP.world.render = on ? real.render : () => {}; WP.world.update = on ? real.update : () => {}; if (on) D().step(dt, 1); },
    start(id, wind) {
      WP.config.tune.volume = 0; WP.audio.setVolume(0);
      WP.config.tune.cinema = this.cinema ? 1 : 0; // BOT.cinema = true to include perfect shot cutscenes
      D().manual(true); D().start(id);
      if (wind) D().wind(wind);
      D().step(dt, 50); // past the pause that ignores double-clicks on Play
    },
    until,
    // power 0..1, offset = meter position of the impact click (0 perfect, null = never click). stop: 'impact' to pause just after the hit.
    shot(o) {
      const d = D(), S = WP.config.swing;
      if (d.phase !== 'aim') until(() => d.phase === 'aim' || d.phase === 'holed');
      if (d.phase === 'holed') return { phase: 'holed' };
      D().step(dt, 2); // let the game work out the new suggested power
      const power = o.power == null ? (d.target || 1) : o.power;
      const before = { x: d.hole.ball.x, z: d.hole.ball.z, club: WP.config.clubs[d.hole.clubIdx].id };
      d.click();
      until(() => !d.meter || d.meter.pos >= power - 0.004 || d.meter.stage === 'return');
      d.click();
      if (o.offset !== null) { until(() => !d.meter || (d.meter.stage === 'return' && d.meter.pos <= (o.offset || 0) + 0.004)); d.click(); }
      until(() => d.phase !== 'meter');
      const grade = d.shot && d.shot.grade, res = d.shot && d.shot.res;
      if (o.stop !== 'impact') until(() => d.phase !== 'flight');
      return { club: before.club, power: +power.toFixed(2), grade, carry: res && +res.carry.toFixed(1), total: res && +res.total.toFixed(1),
        end: res && res.end.surface, holed: res && res.end.holed, water: res && res.end.water, oob: res && res.end.oob,
        left: +Math.hypot(d.hole.ball.x - WP.course.pin.x, d.hole.ball.z - WP.course.pin.z).toFixed(2), strokes: d.hole.strokes, phase: d.phase };
    },
    // Plays a whole hole. error = typical timing error in meter units.
    round(id, o) {
      o = o || {};
      this.draw(false);
      this.start(id, o.wind);
      const log = [];
      for (let i = 0; i < 15; i++) {
        const e = (Math.random() + Math.random() - 1) * (o.error || 0);
        const r = this.shot({ offset: e });
        if (r.phase === 'holed' && !r.club) break;
        log.push(r);
        if (r.holed) break;
      }
      this.draw(true);
      return log;
    }
  };
})();
