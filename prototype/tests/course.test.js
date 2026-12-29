(function () {
  const c = WP.course;

  test('course: key spots are the right surface', () => {
    check(c.surfaceAt(0, 0) === 'tee', 'tee is ' + c.surfaceAt(0, 0));
    check(c.surfaceAt(c.pin.x, c.pin.z) === 'green', 'pin is ' + c.surfaceAt(c.pin.x, c.pin.z));
    check(c.surfaceAt(0, -110) === 'fairway', 'mid fairway is ' + c.surfaceAt(0, -110));
    check(c.surfaceAt(c.lake.x, c.lake.z) === 'water', 'lake is ' + c.surfaceAt(c.lake.x, c.lake.z));
    for (const b of c.bunkers) check(c.surfaceAt(b.x, b.z) === 'bunker', 'bunker is ' + c.surfaceAt(b.x, b.z));
    check(c.surfaceAt(500, 0) === 'oob', 'far away is ' + c.surfaceAt(500, 0));
  });

  test('course: no dry land sits below the lake surface', () => {
    let worst = Infinity;
    for (let x = c.bounds.minX; x < c.bounds.maxX; x += 1.5) for (let z = c.bounds.minZ; z < c.bounds.maxZ; z += 1.5) {
      if (c.surfaceAt(x, z) !== 'water') worst = Math.min(worst, c.heightAt(x, z) - c.waterLevel);
    }
    check(worst >= 0, 'lowest dry land is ' + worst.toFixed(2) + ' m above water');
  });

  test('course: terrain is smooth', () => {
    let worst = 0, at = '';
    for (let x = c.bounds.minX; x < c.bounds.maxX; x += 1.5) for (let z = c.bounds.minZ; z < c.bounds.maxZ; z += 1.5) {
      const s = Math.max(Math.abs(c.heightAt(x + 0.2, z) - c.heightAt(x, z)), Math.abs(c.heightAt(x, z + 0.2) - c.heightAt(x, z))) / 0.2;
      if (s > worst) { worst = s; at = x.toFixed(0) + ',' + z.toFixed(0); }
    }
    check(worst < 0.8, 'steepest slope ' + (worst * 100).toFixed(0) + '% at ' + at);
  });

  test('course: green is puttable', () => {
    let worst = 0;
    for (let a = 0; a < 6.28; a += 0.2) for (let r = 0; r < 10; r += 0.5) {
      const x = c.green.x + Math.cos(a) * r, z = c.green.z + Math.sin(a) * r;
      if (c.surfaceAt(x, z) !== 'green') continue;
      const n = c.normalAt(x, z);
      worst = Math.max(worst, Math.hypot(n.x, n.z) / n.y);
    }
    check(worst > 0.01 && worst < 0.055, 'steepest green slope ' + (worst * 100).toFixed(1) + '%');
  });

  test('course: trees are placed and stay out of play', () => {
    check(c.trees.length > 100, c.trees.length + ' trees');
    const bad = c.trees.filter(t => ['fairway', 'green', 'tee', 'water', 'bunker'].includes(c.surfaceAt(t.x, t.z)));
    check(bad.length === 0, bad.length + ' in the way');
  });

  test('course: hole length suits a par 4', () => {
    const direct = Math.hypot(c.pin.x, c.pin.z);
    check(direct > 300 && direct < 350, 'straight line ' + direct.toFixed(0) + ' m');
  });
})();
