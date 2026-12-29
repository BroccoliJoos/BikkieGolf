// The hole: pure maths and data, no rendering. Metres, y up.
// Heading 0 points down -z. Positive heading turns right, towards +x.
window.WP = window.WP || {};

WP.course = (function () {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  const tee = { x: 0, z: 0, r: 6 };
  const pin = { x: 74, z: -323 };
  const green = { x: 70, z: -320, rx: 14, rz: 11, rot: 0.5 };
  const lake = { x: 52, z: -205, rx: 30, rz: 46, rot: -0.15 };
  const waterLevel = -1.2;
  const bounds = { minX: -80, maxX: 140, minZ: -380, maxZ: 32 };
  const fairwayStartZ = -45;

  // Fairway centre line. w = half-width.
  const path = [
    { x: 0, z: 0, w: 9 }, { x: 0, z: -110, w: 15 }, { x: -10, z: -200, w: 19 },
    { x: 22, z: -268, w: 16 }, { x: 70, z: -318, w: 13 }
  ];
  const bunkers = [
    { x: -27, z: -222, rx: 6, rz: 9, rot: 0.2 },   // catches the safe drive that goes long left
    { x: 53, z: -310, rx: 7, rz: 4.5, rot: -0.7 }, // short left of the green
    { x: 86, z: -308, rx: 6, rz: 4, rot: 0.6 }     // short right of the green
  ];

  // 0 at the centre, 1 on the edge.
  function ell(e, x, z) {
    const c = Math.cos(e.rot), s = Math.sin(e.rot), dx = x - e.x, dz = z - e.z;
    return Math.hypot((dx * c + dz * s) / e.rx, (-dx * s + dz * c) / e.rz);
  }

  // Distance to the fairway centre line and the half-width there.
  function nearest(x, z) {
    let d = Infinity, w = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const a = path[i], b = path[i + 1], vx = b.x - a.x, vz = b.z - a.z;
      const t = clamp(((x - a.x) * vx + (z - a.z) * vz) / (vx * vx + vz * vz), 0, 1);
      const q = Math.hypot(x - a.x - vx * t, z - a.z - vz * t);
      if (q < d) { d = q; w = lerp(a.w, b.w, t); }
    }
    return { d, w };
  }

  function heightAt(x, z) {
    const f = nearest(x, z);
    let h = 1.2 + 1.3 * Math.sin(x * 0.019 + 0.6) * Math.cos(z * 0.015) + 0.9 * Math.sin(z * 0.031 + x * 0.012);
    h += smooth(24, 70, f.d) * 4.5 * (0.7 + 0.3 * Math.sin(x * 0.05 + z * 0.04));
    h = lerp(4.2, h, smooth(7, 32, Math.hypot(x - tee.x, z - tee.z)));
    const l = ell(lake, x, z);
    if (l < 1.7) {
      h = l > 1 ? lerp(waterLevel + 0.45, h, smooth(1, 1.7, l))
                : lerp(waterLevel - 2.6, waterLevel + 0.45, smooth(0.55, 1, l));
    }
    const g = ell(green, x, z);
    if (g < 2.1) {
      const dx = x - green.x, dz = z - green.z;
      const gh = 2.6 + 0.02 * dx - 0.016 * dz + 0.06 * Math.sin(dx * 0.28) * Math.cos(dz * 0.25);
      h = lerp(gh, h, smooth(1.15, 2.1, g));
    }
    for (const b of bunkers) { const e = ell(b, x, z); if (e < 1) h -= 0.85 * (1 - e * e); }
    return h;
  }

  function normalAt(x, z) {
    const e = 0.15;
    const nx = heightAt(x - e, z) - heightAt(x + e, z), nz = heightAt(x, z - e) - heightAt(x, z + e), ny = 2 * e;
    const m = Math.hypot(nx, ny, nz);
    return { x: nx / m, y: ny / m, z: nz / m };
  }

  function surfaceAt(x, z) {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) return 'oob';
    if (ell(lake, x, z) < 1 && heightAt(x, z) < waterLevel) return 'water';
    for (const b of bunkers) if (ell(b, x, z) < 1) return 'bunker';
    const g = ell(green, x, z);
    if (g < 1) return 'green';
    if (g < 1.22) return 'fringe';
    if (Math.abs(x - tee.x) < 5 && Math.abs(z - tee.z) < 6) return 'tee';
    const f = nearest(x, z);
    if (z < fairwayStartZ && f.d < f.w) return 'fairway';
    return f.d < f.w + 14 ? 'rough' : 'deep';
  }

  // Trees: same list every time, from a small seeded generator.
  const trees = (function () {
    let s = 20261229;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const out = [];
    const add = (x, z, kind, k) => {
      const pine = kind === 'pine';
      out.push({ x, z, y: heightAt(x, z), kind, scale: k,
        trunkR: 0.3 * k, trunkH: (pine ? 2.2 : 3.2) * k,
        canopyR: (pine ? 2.3 : 3.1) * k, canopyRy: (pine ? 4.6 : 2.6) * k, canopyY: (pine ? 6 : 5) * k });
    };
    for (let i = 0; i < 1400 && out.length < 150; i++) {
      const x = lerp(bounds.minX + 6, bounds.maxX - 6, rnd()), z = lerp(bounds.minZ + 6, bounds.maxZ - 4, rnd());
      const f = nearest(x, z);
      if (f.d < f.w + 13 || ell(lake, x, z) < 1.25 || ell(green, x, z) < 2.3) continue;
      if (Math.hypot(x, z) < 20 || bunkers.some(b => ell(b, x, z) < 1.8)) continue;
      if (z > 4 && Math.abs(x) < 14) continue; // keep the tee camera clear
      if (out.some(t => Math.hypot(t.x - x, t.z - z) < 6)) continue;
      const r = rnd();
      add(x, z, r < 0.34 ? 'sakura' : r < 0.62 ? 'pine' : 'round', 0.85 + rnd() * 0.55);
    }
    add(-34, -205, 'sakura', 1.5); add(98, -335, 'sakura', 1.5); add(60, -345, 'sakura', 1.3);
    // Leave a gap so the flag can be seen from the tee.
    const len = Math.hypot(pin.x - tee.x, pin.z - tee.z), ux = (pin.x - tee.x) / len, uz = (pin.z - tee.z) / len;
    return out.filter(t => {
      const along = t.x * ux + t.z * uz;
      return along < 0 || along > len || Math.abs(t.x * uz - t.z * ux) > t.canopyR + 2.5;
    });
  })();

  return {
    name: 'Blossom Bay', number: 1, par: 4, tee, pin, green, lake, waterLevel, bounds, path, bunkers, trees,
    fairwayStartZ, cupRadius: 0.11, ballRadius: 0.0214, heightAt, normalAt, surfaceAt, nearest, ell
  };
})();
