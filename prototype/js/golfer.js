// The three golfers: Kaito (power), Hana (balanced) and Mika (accuracy). Everything is built in code.
//
// How a golfer is made:
//   head    a parametric surface whose rows follow the eyelids and lips, so expressions are clean morph targets
//   body    volumes blended together and meshed (`sculpt`): arms, legs, hands and clothes have no visible joints
//   hair    a few hundred tapered strand cards grown over the skull, hanging on springy chains
//   motion  poses are lists of channels; a small solver turns them into a body, arms and legs by two-bone IK
//
// Body space (inside `root`): x = the golfer's left = towards the target, y = up, z = forward, towards the ball.
window.WP = window.WP || {};

WP.golfer = (function () {
  const V3 = THREE.Vector3, Quat = THREE.Quaternion;
  const TAU = Math.PI * 2, RAD = Math.PI / 180;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  // 0 -> 1 -> 0 between a and b
  const bump = (a, b, x) => (x <= a || x >= b ? 0 : Math.sin(Math.PI * (x - a) / (b - a)));
  const gauss = (x, s) => Math.exp(-(x * x) / (s * s));
  const v3 = (x, y, z) => new V3(x, y, z);
  // Repeatable random numbers, so a golfer looks the same every time.
  function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  // ---------------------------------------------------------------------------------------------
  // Characters. Metres. Joints stack up: hip, waist (s1), chest (s2), shoulder line (s3), neck (s4), head (s5).
  // sd = shoulder joint below the shoulder line. hc = middle of the skull above the head joint. headH = chin to crown.
  // ---------------------------------------------------------------------------------------------
  const CHARS = {
    power: {
      key: 'kaito', female: false,
      hip: 0.965, s1: 0.125, s2: 0.165, s3: 0.265, s4: 0.016, s5: 0.092, hc: 0.069, hz: 0.014, headH: 0.243, sw: 0.172, sd: 0.066, hipW: 0.090,
      ua: 0.318, fa: 0.268, hd: 0.080, thigh: 0.445, shin: 0.440, ank: 0.080, hand: 1.10, foot: 1.10,
      style: { turn: 0.96, hip: 0.95, over: 6, handsUp: 1.0, stance: 1.12, bend: -1, lean: 1 }
    },
    balanced: {
      key: 'hana', female: true,
      hip: 0.895, s1: 0.120, s2: 0.150, s3: 0.238, s4: 0.014, s5: 0.084, hc: 0.050, hz: 0.012, headH: 0.223, sw: 0.137, sd: 0.058, hipW: 0.082,
      ua: 0.285, fa: 0.238, hd: 0.071, thigh: 0.415, shin: 0.410, ank: 0.070, hand: 0.92, foot: 0.93,
      style: { turn: 1.0, hip: 1.0, over: 4, handsUp: 1.0, stance: 1.0, bend: 0, lean: 1 }
    },
    accuracy: {
      key: 'mika', female: true,
      hip: 0.935, s1: 0.122, s2: 0.155, s3: 0.242, s4: 0.014, s5: 0.088, hc: 0.050, hz: 0.012, headH: 0.226, sw: 0.142, sd: 0.050, hipW: 0.082,
      ua: 0.298, fa: 0.250, hd: 0.073, thigh: 0.435, shin: 0.430, ank: 0.070, hand: 0.94, foot: 0.96,
      style: { turn: 0.98, hip: 0.95, over: -6, handsUp: 0.97, stance: 0.97, bend: 1, lean: 0.9 }
    }
  };

  // len = grip centre to sweet spot. ballX = ball ahead of the middle of the stance.
  const CLUBS = {
    driver: { len: 1.03, stance: 0.46, ballX: 0.13, bend: 30, hang: 0.31 },
    wood:   { len: 0.98, stance: 0.42, ballX: 0.10, bend: 32, hang: 0.29 },
    iron:   { len: 0.90, stance: 0.37, ballX: 0.05, bend: 35, hang: 0.25 },
    wedge:  { len: 0.85, stance: 0.31, ballX: 0.02, bend: 37, hang: 0.22 },
    putter: { len: 0.82, stance: 0.27, ballX: 0.03, bend: 44, hang: 0.10 }
  };
  const clubKind = id => id === 'DR' ? 'driver' : id === '3W' ? 'wood' : id === 'PT' ? 'putter' : (id === 'PW' || id === 'SW') ? 'wedge' : 'iron';
  const BALL_Y = 0.03, FACE_BACK = 0.018; // the face sits just behind the ball's centre

  // ---------------------------------------------------------------------------------------------
  // Curves
  // ---------------------------------------------------------------------------------------------
  // Catmull-Rom through a list of numbers, t runs 0..n-1.
  function cr(arr, t) {
    const n = arr.length;
    if (n === 1) return arr[0];
    const i = clamp(Math.floor(t), 0, n - 2), f = t - i, p1 = arr[i], p2 = arr[i + 1];
    const p0 = i > 0 ? arr[i - 1] : 2 * p1 - p2, p3 = i < n - 2 ? arr[i + 2] : 2 * p2 - p1;
    return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f * f * f);
  }
  // Smooth curves through a table [[key, a, b, ...], ...] (keys rising). Never overshoots. fill(x, out) reads all columns.
  function table(rows) {
    const n = rows.length, m = rows[0].length - 1, X = rows.map(r => r[0]), S = rows.map(() => new Float64Array(m));
    for (let c = 0; c < m; c++) {
      const d = []; for (let i = 0; i < n - 1; i++) d.push((rows[i + 1][c + 1] - rows[i][c + 1]) / (X[i + 1] - X[i]));
      S[0][c] = d[0]; S[n - 1][c] = d[n - 2];
      for (let i = 1; i < n - 1; i++) { const a = d[i - 1], b = d[i], h0 = X[i] - X[i - 1], h1 = X[i + 1] - X[i]; S[i][c] = a * b <= 0 ? 0 : 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b); }
    }
    return (x, out) => {
      x = clamp(x, X[0], X[n - 1]); let i = 0; while (i < n - 2 && x > X[i + 1]) i++;
      const h = X[i + 1] - X[i], s = (x - X[i]) / h, s2 = s * s, s3 = s2 * s, a = 2 * s3 - 3 * s2 + 1, b = (s3 - 2 * s2 + s) * h, c = 3 * s2 - 2 * s3, e = (s3 - s2) * h;
      for (let q = 0; q < m; q++) out[q] = a * rows[i][q + 1] + b * S[i][q] + c * rows[i + 1][q + 1] + e * S[i + 1][q];
      return out;
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Sculpting: shapes are functions giving the distance to their surface (negative = inside).
  // ---------------------------------------------------------------------------------------------
  const smin = (a, b, k) => { const h = k - Math.abs(a - b); return h <= 0 ? Math.min(a, b) : Math.min(a, b) - h * h / (4 * k); };
  const smax = (a, b, k) => -smin(-a, -b, k);
  // Line between two points with a different radius at each end.
  function cone(a, b, r0, r1) {
    const ax = a[0], ay = a[1], az = a[2], dx = b[0] - ax, dy = b[1] - ay, dz = b[2] - az, l2 = 1 / (dx * dx + dy * dy + dz * dz + 1e-12), dr = r1 - r0;
    return (x, y, z) => { const px = x - ax, py = y - ay, pz = z - az; let t = (px * dx + py * dy + pz * dz) * l2; t = t < 0 ? 0 : t > 1 ? 1 : t; const qx = px - dx * t, qy = py - dy * t, qz = pz - dz * t; return Math.sqrt(qx * qx + qy * qy + qz * qz) - r0 - dr * t; };
  }
  function egg(cx, cy, cz, rx, ry, rz) {
    const m = Math.min(rx, ry, rz), ix = 1 / rx, iy = 1 / ry, iz = 1 / rz;
    return (x, y, z) => { const a = (x - cx) * ix, b = (y - cy) * iy, c = (z - cz) * iz, k = Math.sqrt(a * a + b * b + c * c), g = Math.sqrt(a * a * ix * ix + b * b * iy * iy + c * c * iz * iz); return g < 1e-6 ? -m : k * (k - 1) / g; };
  }
  // A limb or trunk: cross-sections along a straight axis. rows: [distance along, outer, inner, front, back, shift out, shift front].
  // out/front are unit axes. e = squareness of the section (2 = ellipse).
  function loft(o) {
    const n = 96, m = 6, s0 = o.rows[0][0], s1 = o.rows[o.rows.length - 1][0], T = new Float64Array((n + 2) * m), get = table(o.rows), row = [];
    for (let i = 0; i <= n + 1; i++) { get(lerp(s0, s1, Math.min(i, n) / n), row); for (let q = 0; q < m; q++) T[i * m + q] = row[q] === undefined || isNaN(row[q]) ? 0 : row[q]; }
    const [ox, oy, oz] = o.at, [ax, ay, az] = o.axis, [ux, uy, uz] = o.out, [fx, fy, fz] = o.front, e = o.e || 2, ie = 1 / e, k = n / (s1 - s0), round = o.round || 0.01;
    return (x, y, z) => {
      const px = x - ox, py = y - oy, pz = z - oz, s = px * ax + py * ay + pz * az, t = clamp((s - s0) * k, 0, n), i = t | 0, f = t - i, a = i * m, b = a + m;
      const u = px * ux + py * uy + pz * uz - (T[a + 4] + (T[b + 4] - T[a + 4]) * f), v = px * fx + py * fy + pz * fz - (T[a + 5] + (T[b + 5] - T[a + 5]) * f);
      const q = u > 0 ? 0 : 1, w = v > 0 ? 2 : 3, ru = T[a + q] + (T[b + q] - T[a + q]) * f, rv = T[a + w] + (T[b + w] - T[a + w]) * f;
      const du = Math.abs(u) / ru, dv = Math.abs(v) / rv, rr = e === 2 ? Math.sqrt(du * du + dv * dv) : Math.pow(Math.pow(du, e) + Math.pow(dv, e), ie), l = Math.sqrt(u * u + v * v);
      const d = rr < 1e-5 ? -Math.min(ru, rv) : Math.max(l * (1 - 1 / rr), -Math.min(ru, rv)), cap = Math.max(s0 - s, s - s1);
      return cap > -round ? smax(d, cap, round) : d;
    };
  }

  // Meshes f = 0 inside box [x0,y0,z0,x1,y1,z1] with cells of size h (surface nets, then each point is pulled onto the surface).
  // detail(x,y,z) adds fine relief that only moves the finished points: positive = outwards.
  // clip(x,y,z) > 0 removes triangles, leaving an open edge whose shading still matches the full shape.
  // quick = one round of fitting instead of two, for shapes that are expensive to evaluate.
  function sculpt(f, box, h, detail, clip, quick) {
    const [x0, y0, z0] = box, nx = Math.ceil((box[3] - x0) / h) + 1, ny = Math.ceil((box[4] - y0) / h) + 1, nz = Math.ceil((box[5] - z0) / h) + 1;
    const F = new Float32Array(nx * ny * nz).fill(NaN), at = (i, j, k) => i + nx * (j + ny * k), BL = 5, reach = BL * h * 0.87 * 1.35;
    // Work in blocks; skip the ones the surface cannot reach.
    for (let bz = 0; bz < nz - 1; bz += BL) for (let by = 0; by < ny - 1; by += BL) for (let bx = 0; bx < nx - 1; bx += BL) {
      const c = f(x0 + (bx + BL / 2) * h, y0 + (by + BL / 2) * h, z0 + (bz + BL / 2) * h), ex = Math.min(bx + BL, nx - 1), ey = Math.min(by + BL, ny - 1), ez = Math.min(bz + BL, nz - 1), near = Math.abs(c) < reach;
      for (let k = bz; k <= ez; k++) for (let j = by; j <= ey; j++) for (let i = bx; i <= ex; i++) { const q = at(i, j, k); if (near) { if (F[q] !== F[q] || Math.abs(F[q]) > 9) F[q] = f(x0 + i * h, y0 + j * h, z0 + k * h); } else if (F[q] !== F[q]) F[q] = c > 0 ? 10 : -10; }
    }
    const id = new Int32Array(nx * ny * nz).fill(-1), p = [], i = [], sy = nx, sz = nx * ny;
    const E = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7], O = [0, 1, sy, sy + 1, sz, sz + 1, sz + sy, sz + sy + 1];
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let a = 0; a < nx - 1; a++) {
      const q = at(a, j, k); let mask = 0;
      for (let c = 0; c < 8; c++) if (F[q + O[c]] < 0) mask |= 1 << c;
      if (mask === 0 || mask === 255) continue;
      let sx = 0, sY = 0, sZ = 0, n = 0;
      for (let c = 0; c < 24; c += 2) {
        const a0 = E[c], b0 = E[c + 1], fa = F[q + O[a0]], fb = F[q + O[b0]];
        if ((fa < 0) === (fb < 0)) continue;
        const t = fa / (fa - fb);
        sx += (a0 & 1) + ((b0 & 1) - (a0 & 1)) * t; sY += (a0 >> 1 & 1) + ((b0 >> 1 & 1) - (a0 >> 1 & 1)) * t; sZ += (a0 >> 2) + ((b0 >> 2) - (a0 >> 2)) * t; n++;
      }
      id[q] = p.length / 3; p.push(x0 + (a + sx / n) * h, y0 + (j + sY / n) * h, z0 + (k + sZ / n) * h);
      const quad = (A, B, C, D, flip) => { if (A < 0 || B < 0 || C < 0 || D < 0) return; if (flip) i.push(A, C, B, B, C, D); else i.push(A, B, C, B, D, C); };
      if (j && k && (F[q] < 0) !== (F[q + 1] < 0)) quad(id[q - sy - sz], id[q - sz], id[q - sy], id[q], F[q] >= 0);
      if (a && k && (F[q] < 0) !== (F[q + sy] < 0)) quad(id[q - 1 - sz], id[q - sz], id[q - 1], id[q], F[q] < 0);
      if (a && j && (F[q] < 0) !== (F[q + sz] < 0)) quad(id[q - 1 - sy], id[q - sy], id[q - 1], id[q], F[q] >= 0);
    }
    const n = new Array(p.length), g = detail ? (x, y, z) => f(x, y, z) - detail(x, y, z) : f, e = h * 0.35;
    for (let q = 0; q < p.length; q += 3) {
      let x = p[q], y = p[q + 1], z = p[q + 2], nx0 = 0, ny0 = 0, nz0 = 0;
      for (let pass = quick ? 1 : 0; pass < 3; pass++) {
        const a = g(x + e, y - e, z - e), b = g(x - e, y - e, z + e), c = g(x - e, y + e, z - e), d = g(x + e, y + e, z + e);
        nx0 = a - b - c + d; ny0 = -a - b + c + d; nz0 = -a + b - c + d; const l = Math.hypot(nx0, ny0, nz0) || 1; nx0 /= l; ny0 /= l; nz0 /= l;
        if (pass < 2) { const s = clamp((a + b + c + d) / 4 / Math.max(0.4, l / (4 * e)), -h * 0.7, h * 0.7); x -= nx0 * s; y -= ny0 * s; z -= nz0 * s; }
      }
      p[q] = x; p[q + 1] = y; p[q + 2] = z; n[q] = nx0; n[q + 1] = ny0; n[q + 2] = nz0;
    }
    if (clip) { const keep = []; for (let q = 0; q < i.length; q += 3) { const a = i[q] * 3, b = i[q + 1] * 3, c = i[q + 2] * 3; if (clip((p[a] + p[b] + p[c]) / 3, (p[a + 1] + p[b + 1] + p[c + 1]) / 3, (p[a + 2] + p[b + 2] + p[c + 2]) / 3) <= 0) keep.push(i[q], i[q + 1], i[q + 2]); } i.length = 0; for (const q of keep) i.push(q); }
    return { p, n, i, w: null };
  }

  // ---------------------------------------------------------------------------------------------
  // Swept shapes. A part is {p, uv, i} with optional n (normals) and w (bone weights per point).
  // ---------------------------------------------------------------------------------------------
  function mixW(a, b, f) {
    if (typeof a === 'string') a = { [a]: 1 };
    if (typeof b === 'string') b = { [b]: 1 };
    const o = {};
    for (const k in a) o[k] = (o[k] || 0) + a[k] * (1 - f);
    for (const k in b) o[k] = (o[k] || 0) + b[k] * f;
    return o;
  }
  // Generic surface. f(u, v, out) for u, v in 0..1.
  function surf(nu, nv, f, open) {
    const p = [], uv = [], i = [], o = v3();
    for (let b = 0; b <= nv; b++) for (let a = 0; a <= nu; a++) { f(a / nu, b / nv, o); p.push(o.x, o.y, o.z); uv.push(a / nu, b / nv); }
    for (let b = 0; b < nv; b++) for (let a = 0; a < nu; a++) { const q = b * (nu + 1) + a, r = q + nu + 1; i.push(q, q + 1, r, q + 1, r + 1, r); }
    const part = { p, uv, i, w: null };
    if (!open) orient(part);
    return part;
  }
  // Flip the winding if the surface is inside out.
  function orient(g) {
    const p = g.p, n = p.length / 3;
    let cx = 0, cy = 0, cz = 0, vol = 0;
    for (let k = 0; k < p.length; k += 3) { cx += p[k] / n; cy += p[k + 1] / n; cz += p[k + 2] / n; }
    for (let k = 0; k < g.i.length; k += 3) {
      const a = g.i[k] * 3, b = g.i[k + 1] * 3, c = g.i[k + 2] * 3;
      const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz, bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz, dx = p[c] - cx, dy = p[c + 1] - cy, dz = p[c + 2] - cz;
      vol += ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx);
    }
    if (vol < 0) flip(g);
    return g;
  }
  function flip(g) { for (let k = 0; k < g.i.length; k += 3) { const t = g.i[k + 1]; g.i[k + 1] = g.i[k + 2]; g.i[k + 2] = t; } return g; }
  const ball = (cx, cy, cz, rx, ry, rz, n) => surf(n || 14, Math.round((n || 14) * 0.7), (u, v, o) => {
    const a = u * TAU, b = v * Math.PI;
    o.set(cx + Math.sin(b) * Math.cos(a) * rx, cy + Math.cos(b) * ry, cz + Math.sin(b) * Math.sin(a) * rz);
  });
  // Tube along points. r: list of radius or [sideways, thick]. ref: vector or fn(point) that the thick axis leans to.
  function tube(o) {
    const pts = o.pts.map(q => Array.isArray(q) ? q : [q.x, q.y, q.z]);
    const px = pts.map(q => q[0]), py = pts.map(q => q[1]), pz = pts.map(q => q[2]);
    const ra = o.r.map(q => Array.isArray(q) ? q[0] : q), rb = o.r.map(q => Array.isArray(q) ? q[1] : q);
    const n = o.n || 10, m = o.m || (pts.length - 1) * 4, cap = o.cap === undefined ? 3 : o.cap;
    const rows = []; // [t, push along the tube, radius scale, end]
    for (let k = 0; k < cap; k++) rows.push([0, Math.cos((k / cap) * Math.PI / 2), Math.sin((k / cap) * Math.PI / 2), -1]);
    for (let k = 0; k <= m; k++) rows.push([k / m, 0, 1, 0]);
    for (let k = cap - 1; k >= 0; k--) rows.push([1, Math.cos((k / cap) * Math.PI / 2), Math.sin((k / cap) * Math.PI / 2), 1]);
    const c = v3(), c2 = v3(), T = v3(), B = v3(), N = v3(), ref = v3(), e = 0.01, last = pts.length - 1, rl = ra.length - 1;
    const at = (t, q) => q.set(cr(px, t * last), cr(py, t * last), cr(pz, t * last)), p = [], uv = [], i = [];
    rows.forEach((row, ri) => {
      const t = row[0];
      at(Math.min(1, t + e), T); T.sub(at(Math.max(0, t - e), c2)).normalize(); at(t, c);
      if (typeof o.ref === 'function') o.ref(c, ref); else if (o.ref) ref.set(o.ref[0], o.ref[1], o.ref[2]); else ref.set(0, 0, 1);
      B.crossVectors(T, ref).normalize(); N.crossVectors(B, T);
      const a = Math.max(0.0002, cr(ra, t * rl)), b = Math.max(0.0002, cr(rb, t * rl)), push = row[3] * row[1] * (o.capL === undefined ? Math.min(a, b) : o.capL);
      for (let k = 0; k <= n; k++) {
        const h = (k / n) * TAU, x = Math.cos(h) * a * row[2], y = Math.sin(h) * b * row[2];
        p.push(c.x + B.x * x + N.x * y + T.x * push, c.y + B.y * x + N.y * y + T.y * push, c.z + B.z * x + N.z * y + T.z * push);
        uv.push(k / n, t);
      }
      if (ri) for (let k = 0; k < n; k++) { const q = ri * (n + 1) + k, r = q - n - 1; i.push(r, r + 1, q, r + 1, q + 1, q); }
    });
    return orient({ p, uv, i, w: null });
  }
  // Turned shape: profile [[radius, height], ...] spun about y.
  const lathe = (prof, n, smoothIt) => surf(n || 24, smoothIt ? (prof.length - 1) * 4 : prof.length - 1, (u, v, o) => {
    const t = v * (prof.length - 1), i = Math.min(prof.length - 2, Math.floor(t)), f = t - i, a = u * TAU;
    const r = smoothIt ? cr(prof.map(q => q[0]), t) : lerp(prof[i][0], prof[i + 1][0], f), y = smoothIt ? cr(prof.map(q => q[1]), t) : lerp(prof[i][1], prof[i + 1][1], f);
    o.set(Math.cos(a) * Math.max(0.0001, r), y, Math.sin(a) * Math.max(0.0001, r));
  });

  // Collects parts into one geometry. add options: color (hex or fn(x,y,z,u,v)), w (bones: name, {name: weight} or fn(x,y,z,u,v)),
  // soft (extra pull towards springy bones), uv (fn), m (transform), flat (keep creases between faces that do not share points).
  function makeBuilder(boneIds) {
    const P = [], N = [], K = [], U = [], SI = [], SW = [], ST = [], I = [], cols = new Map(), mv = v3(), nm = new THREE.Matrix3();
    const color = h => { let c = cols.get(h); if (!c) { c = new THREE.Color(h); cols.set(h, c); } return c; };
    function normals(part, flat) {
      const p = part.p, n = p.length / 3, map = new Map(), key = new Array(n);
      for (let k = 0; k < n; k++) {
        const s = flat ? k : Math.round(p[k * 3] * 2e4) + '_' + Math.round(p[k * 3 + 1] * 2e4) + '_' + Math.round(p[k * 3 + 2] * 2e4);
        let e = map.get(s); if (!e) { e = [0, 0, 0]; map.set(s, e); } key[k] = e;
      }
      for (let k = 0; k < part.i.length; k += 3) {
        const ia = part.i[k], ib = part.i[k + 1], ic = part.i[k + 2], a = ia * 3, b = ib * 3, c = ic * 3;
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        for (const e of [key[ia], key[ib], key[ic]]) { e[0] += nx; e[1] += ny; e[2] += nz; }
      }
      const out = new Array(n * 3);
      for (let k = 0; k < n; k++) { const e = key[k], l = Math.hypot(e[0], e[1], e[2]) || 1; out[k * 3] = e[0] / l; out[k * 3 + 1] = e[1] / l; out[k * 3 + 2] = e[2] / l; }
      return out;
    }
    function add(part, o) {
      const base = P.length / 3, n = part.p.length / 3, p = part.p;
      if (o.m) {
        for (let k = 0; k < p.length; k += 3) { mv.set(p[k], p[k + 1], p[k + 2]).applyMatrix4(o.m); p[k] = mv.x; p[k + 1] = mv.y; p[k + 2] = mv.z; }
        if (part.n) { nm.getNormalMatrix(o.m); for (let k = 0; k < p.length; k += 3) { mv.set(part.n[k], part.n[k + 1], part.n[k + 2]).applyMatrix3(nm).normalize(); part.n[k] = mv.x; part.n[k + 1] = mv.y; part.n[k + 2] = mv.z; } }
        if (o.m.determinant() < 0) flip(part);
      }
      const nn = part.n || normals(part, o.flat);
      for (let k = 0; k < n; k++) {
        const x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2], u = part.uv ? part.uv[k * 2] : 0, v = part.uv ? part.uv[k * 2 + 1] : 0;
        P.push(x, y, z); N.push(nn[k * 3], nn[k * 3 + 1], nn[k * 3 + 2]);
        if (part.t) ST.push(part.t[k * 3], part.t[k * 3 + 1], part.t[k * 3 + 2]);
        const c = part.c ? part.c[k] : color(typeof o.color === 'function' ? o.color(x, y, z, u, v) : o.color || '#ffffff');
        K.push(c.r, c.g, c.b);
        if (o.uv) { const q = o.uv(u, v, x, y, z); U.push(q[0], q[1]); } else U.push(u, v);
        if (boneIds) {
          let w = part.w ? part.w[k] : typeof o.w === 'function' ? o.w(x, y, z, u, v) : o.w;
          if (typeof w === 'string') w = { [w]: 1 };
          if (o.soft) for (const s of o.soft) { const d = Math.hypot(x - s.c.x, y - s.c.y, z - s.c.z) / s.r; if (d < 1) w = mixW(w, s.b, (1 - d * d) * (1 - d * d) * s.k); }
          const list = Object.keys(w).filter(q => w[q] > 0.002).sort((a, b) => w[b] - w[a]).slice(0, 4);
          let sum = 0; for (const q of list) sum += w[q];
          for (let j = 0; j < 4; j++) {
            if (j < list.length) { if (boneIds[list[j]] === undefined) throw new Error('golfer: no bone ' + list[j]); SI.push(boneIds[list[j]]); SW.push(w[list[j]] / sum); } else { SI.push(0); SW.push(0); }
          }
        }
      }
      for (const q of part.i) I.push(q + base);
      return base; // where this part's points start
    }
    function build() {
      const g = new THREE.BufferGeometry(), f = (a, s) => new THREE.Float32BufferAttribute(a, s);
      g.setAttribute('position', f(P, 3)); g.setAttribute('normal', f(N, 3)); g.setAttribute('color', f(K, 3)); g.setAttribute('uv', f(U, 2));
      if (ST.length) g.setAttribute('strand', f(ST, 3));
      if (boneIds) { g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4)); g.setAttribute('skinWeight', f(SW, 4)); }
      g.setIndex(I);
      return g;
    }
    return { add, build, get size() { return P.length / 3; } };
  }

  // ---------------------------------------------------------------------------------------------
  // Painting helpers and materials
  // ---------------------------------------------------------------------------------------------
  function canvas(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d', { willReadFrequently: false }), w, h); return c; }
  function texture(c, linear, wrap) {
    const t = new THREE.CanvasTexture(c);
    if (!linear) t.colorSpace = THREE.SRGBColorSpace;
    if (wrap) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    return t;
  }

  // Turns a grey picture into a smooth height map. Plain 8-bit steps would show up as terraces in the shading.
  function heightTex(c) {
    const w = c.width, h = c.height, src = c.getContext('2d').getImageData(0, 0, w, h).data, half = w >> 1; let a = new Float32Array(w * h), b = new Float32Array(w * h);
    for (let q = 0; q < a.length; q++) a[q] = src[q * 4] / 255;
    for (let pass = 0; pass < 2; pass++) { // small blur that does not mix the front half with the back half
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const lo = x < half ? 0 : half, hi = x < half ? half - 1 : w - 1, r = y * w; b[r + x] = (a[r + Math.max(lo, x - 1)] + 2 * a[r + x] + a[r + Math.min(hi, x + 1)]) / 4; }
      for (let y = 0; y < h; y++) { const u = Math.max(0, y - 1) * w, d = Math.min(h - 1, y + 1) * w, r = y * w; for (let x = 0; x < w; x++) a[r + x] = (b[u + x] + 2 * b[r + x] + b[d + x]) / 4; }
    }
    const H = new Uint16Array(w * h), toHalf = THREE.DataUtils.toHalfFloat; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) H[(h - 1 - y) * w + x] = toHalf(a[y * w + x]);
    const t = new THREE.DataTexture(H, w, h, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
    return t;
  }

  // Tiny tileable relief for knitted and woven cloth, shared by all golfers.
  let weaves = null;
  function weaveTex() {
    if (weaves) return weaves;
    // red = pique knit (little diamonds), green = twill (fine diagonal ribs)
    const n = 64, d = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const a = x / n * TAU, b = y / n * TAU, q = (y * n + x) * 4;
      d[q] = 128 + 110 * Math.sin(a * 4) * Math.sin(b * 4) + 14 * Math.sin(a * 16);
      d[q + 1] = 128 + 95 * Math.sin((a + b) * 6) + 25 * Math.sin((a - b) * 12); d[q + 2] = 128; d[q + 3] = 255;
    }
    weaves = new THREE.DataTexture(d, n, n); weaves.wrapS = weaves.wrapT = THREE.RepeatWrapping; weaves.minFilter = THREE.LinearMipmapLinearFilter; weaves.magFilter = THREE.LinearFilter; weaves.generateMipmaps = true; weaves.anisotropy = 8; weaves.needsUpdate = true;
    return weaves;
  }

  // Swaps pieces of three's own shader text. Throws if the text is not there, so a typo cannot pass silently.
  function patch(src, pairs) { for (const [a, b] of pairs) { if (!src.includes(a)) throw new Error('golfer shader: missing ' + a.slice(0, 40)); src = src.replace(a, b); } return src; }
  const BIND_VERTEX = [['#include <common>', '#include <common>\nvarying vec3 vBind; varying vec3 vBindN;'], ['#include <begin_vertex>', '#include <begin_vertex>\nvBind = position; vBindN = normal;']];
  // Relief from a height function, using screen derivatives (the same method as three's bump maps).
  const RELIEF = `
    vec3 relief( vec3 n, vec2 dH ) {
      vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition ), r1 = cross( sy, n ), r2 = cross( n, sx );
      float det = dot( sx, r1 ) * ( gl_FrontFacing ? 1.0 : - 1.0 );
      return normalize( abs( det ) * n - sign( det ) * ( dH.x * r1 + dH.y * r2 ) );
    }`;

  // Cloth. A painted sheet is projected onto the garment in its rest pose: left half of the sheet = seen from the front,
  // right half = seen from behind. sheet.box = [x0, y0, width, height] in metres. rgb = colour, height in its own sheet.
  // knit: 0 = pique, 1 = twill. size = metres per weave tile.
  function cloth(o) {
    const m = new THREE.MeshPhysicalMaterial(Object.assign({ vertexColors: true, roughness: 0.82, sheen: 0.35, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffffff') }, o.base));
    m.onBeforeCompile = s => {
      s.uniforms.tWeave = { value: weaveTex() };
      if (o.sheet) { s.uniforms.tSheet = { value: o.sheet }; s.uniforms.tFold = { value: o.fold }; s.uniforms.uBox = { value: new THREE.Vector4(...o.box) }; }
      s.vertexShader = patch(s.vertexShader, BIND_VERTEX);
      s.fragmentShader = patch(s.fragmentShader, [
        ['#include <common>', `#include <common>
          varying vec3 vBind; varying vec3 vBindN; uniform sampler2D tWeave;
          ${o.sheet ? 'uniform sampler2D tSheet; uniform sampler2D tFold; uniform vec4 uBox;' : ''}
          ${RELIEF}`],
        ['#include <map_fragment>', o.sheet ? `
          vec2 fuv = ( vBind.xy - uBox.xy ) / uBox.zw; bool rear = vBindN.z < 0.0;
          vec2 fdx = dFdx( fuv ), fdy = dFdy( fuv ), flipS = vec2( rear ? - 0.5 : 0.5, 1.0 );
          vec2 suv = vec2( rear ? 1.0 - fuv.x * 0.5 : fuv.x * 0.5, fuv.y );
          diffuseColor.rgb *= textureGrad( tSheet, suv, fdx * flipS, fdy * flipS ).rgb;` : ''],
        ['#include <normal_fragment_maps>', `
          float wSide = smoothstep( 0.55, 0.8, abs( normalize( vBindN ).x ) );
          vec2 wuv = mix( vBind.xy, vBind.zy, step( 0.5, wSide ) ) * ${(1 / (o.size || 0.012)).toFixed(1)};
          vec2 wdx = dFdx( wuv ), wdy = dFdy( wuv );
          float wFade = 1.0 - smoothstep( 0.12, 0.5, max( length( wdx ), length( wdy ) ) );
          float w0 = texture2D( tWeave, wuv ).${o.knit ? 'g' : 'r'};
          vec2 dH = vec2( texture2D( tWeave, wuv + wdx ).${o.knit ? 'g' : 'r'} - w0, texture2D( tWeave, wuv + wdy ).${o.knit ? 'g' : 'r'} - w0 ) * ${(o.weave === undefined ? 0.0006 : o.weave).toFixed(6)} * wFade;
          ${o.sheet ? `
          float h0 = textureGrad( tFold, suv, fdx * flipS, fdy * flipS ).r;
          dH += vec2( textureGrad( tFold, suv + fdx * flipS, fdx * flipS, fdy * flipS ).r - h0, textureGrad( tFold, suv + fdy * flipS, fdx * flipS, fdy * flipS ).r - h0 ) * ${(o.depth || 0.012).toFixed(5)};
          diffuseColor.rgb *= mix( 1.0, smoothstep( 0.18, 0.55, h0 ), 0.35 );` : ''}
          normal = relief( normal, dH );`]
      ]);
    };
    // Different source text must not share a cached program.
    m.userData = o;
    const id = 'cloth' + [!!o.sheet, o.knit, o.size, o.weave, o.depth].join(); m.customProgramCacheKey = () => id;
    return m;
  }

  // Skin: light wraps a little past the shadow edge and turns warm there, like real skin seen from a few metres.
  function skinMaterial(o) {
    const m = new THREE.MeshPhysicalMaterial(Object.assign({ vertexColors: true, roughness: 0.60, specularIntensity: 0.42, sheen: 0.25, sheenRoughness: 0.4, sheenColor: new THREE.Color('#ffd2bd') }, o.base));
    m.onBeforeCompile = s => {
      if (o.face) { s.uniforms.tFace = { value: o.face }; s.uniforms.tFaceMix = { value: o.faceMix }; s.uniforms.uFace = { value: new THREE.Vector4(...o.box) }; }
      s.vertexShader = patch(s.vertexShader, BIND_VERTEX);
      s.fragmentShader = patch(s.fragmentShader, [
        ['#include <common>', `#include <common>
          varying vec3 vBind; varying vec3 vBindN; ${o.face ? 'uniform sampler2D tFace; uniform sampler2D tFaceMix; uniform vec4 uFace; float faceGloss = 0.0;' : ''}
          ${RELIEF}`],
        ['#include <color_fragment>', `#include <color_fragment>
          ` + (o.face ? `vec2 puv = ( vBind.xy - uFace.xy ) / uFace.zw;
          float onFace = smoothstep( - 0.05, 0.30, normalize( vBindN ).z ) * step( 0.0, puv.x ) * step( puv.x, 1.0 ) * step( 0.0, puv.y ) * step( puv.y, 1.0 );
          vec4 paint = texture2D( tFace, puv ), extra = texture2D( tFaceMix, puv );
          diffuseColor.rgb = mix( diffuseColor.rgb, paint.rgb, paint.a * onFace ); faceGloss = extra.g * onFace;` : '') + `
          // faint uneven colour, as in real skin
          vec3 mq = vBind * 150.0; float mo = sin( mq.x + sin( mq.y * 0.8 ) * 1.7 ) * sin( mq.y * 1.1 + sin( mq.z * 0.9 ) * 1.9 ) * sin( mq.z + sin( mq.x * 0.7 ) * 1.5 ); diffuseColor.rgb *= 1.0 + vec3( 0.030, - 0.035, - 0.040 ) * mo;`],
        ['#include <normal_fragment_maps>', o.face ? `
          vec2 pdx = dFdx( puv ), pdy = dFdy( puv );
          normal = relief( normal, vec2( texture2D( tFaceMix, puv + pdx ).r - extra.r, texture2D( tFaceMix, puv + pdy ).r - extra.r ) * 0.0007 * onFace * onFace );` : ''],
        ['#include <lights_physical_fragment>', `#include <lights_physical_fragment>
          ${o.face ? 'material.roughness = mix( material.roughness, 0.24, faceGloss );' : ''}`],
        ['#include <lights_physical_pars_fragment>', THREE.ShaderChunk.lights_physical_pars_fragment.replace(
          'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
          `float sDot = dot( geometryNormal, directLight.direction );
           vec3 wrapS = vec3( 0.34, 0.15, 0.10 ), soft = clamp( ( vec3( sDot ) + wrapS ) / ( 1.0 + wrapS ), 0.0, 1.0 );
           reflectedLight.directDiffuse += soft * soft * ( 1.0 + wrapS ) * directLight.color * BRDF_Lambert( material.diffuseColor ) * 0.96;`)],
        // light scattered inside the skin keeps shaded faces from going flat and grey
        // and grass must not turn it green
        ['#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse = mix( vec3( dot( reflectedLight.indirectDiffuse / max( material.diffuseColor, vec3( 0.02 ) ), vec3( 0.30, 0.45, 0.25 ) ) ) * material.diffuseColor, reflectedLight.indirectDiffuse, 0.30 ) * vec3( 1.42, 1.24, 1.24 );']
      ]);
    };
    const id = 'skin' + !!o.face; m.customProgramCacheKey = () => id;
    return m;
  }

  // ---------------------------------------------------------------------------------------------
  // Heads. Sculpted in centimetres around the middle of the skull (x = left, y = up, z = forward), then scaled to headH.
  // The surface is a stack of rings. A ring is named by Y, its height at the front; below the chin Y simply keeps counting.
  // ---------------------------------------------------------------------------------------------
  // rings: [-Y, height, half width, front depth, back depth, centre z, side lift, back lift]
  const SKULL_F = [
    [-11.15, 11.15, 0.1, 0.1, 0.1, -1.2, 0, 0], [-11.0, 11.0, 1.35, 1.45, 1.5, -1.2, 0, 0], [-10.6, 10.6, 2.6, 2.8, 2.9, -1.2, 0, 0], [-9.8, 9.8, 4.1, 4.6, 4.7, -1.2, 0, 0], [-8.5, 8.5, 5.9, 6.9, 7.0, -1.2, 0, 0],
    [-6.5, 6.5, 6.75, 8.6, 8.3, -1.2, 0, 0], [-4.5, 4.5, 7.15, 9.65, 9.0, -1.2, 0, 0], [-2.5, 2.5, 7.2, 10.1, 9.2, -1.2, 0, 0], [-1, 1, 7.05, 9.95, 9.0, -1.2, 0, 0],
    [0.5, -0.5, 6.85, 9.75, 8.6, -1.2, 0, 0], [2, -2, 6.6, 9.7, 8.0, -1.2, 0, 0], [4, -4, 6.10, 9.70, 7.2, -1.2, 0, 0], [6, -6, 5.26, 9.70, 6.5, -1.2, 0.5, 0.5],
    [8, -7.92, 4.32, 9.35, 5.9, -1.3, 1.9, 1.6], [9.4, -9.15, 3.80, 8.95, 5.6, -1.4, 3.0, 3.0], [10.4, -9.92, 3.52, 8.20, 5.4, -1.5, 3.6, 3.6], [11.1, -10.25, 3.45, 7.0, 5.2, -1.7, 3.8, 3.9],
    [12, -10.45, 3.68, 5.4, 5.0, -1.9, 3.4, 4.0], [12.8, -11.0, 3.92, 4.4, 4.8, -2.1, 2.9, 3.9], [14, -12.5, 3.98, 4.0, 4.7, -2.4, 2.6, 4.0], [16, -15, 4.10, 3.9, 4.7, -2.9, 2.4, 4.0],
    [18, -17.2, 5.0, 4.2, 5.3, -3.4, 2.6, 4.0], [19.5, -18.7, 6.3, 4.9, 5.7, -3.4, 1.6, 2.2], [21, -20.2, 8.2, 6.2, 5.6, -2.8, 0.2, 0.2], [24, -24, 8.6, 7.8, 5.4, -2.2, -1, -1]];
  const SKULL_M = [
    [-11.15, 11.15, 0.1, 0.1, 0.1, -1.2, 0, 0], [-11.0, 11.0, 1.35, 1.45, 1.5, -1.2, 0, 0], [-10.6, 10.6, 2.6, 2.8, 2.9, -1.2, 0, 0], [-9.8, 9.8, 4.1, 4.6, 4.7, -1.2, 0, 0], [-8.5, 8.5, 5.9, 6.9, 7.0, -1.2, 0, 0],
    [-6.5, 6.5, 6.75, 8.5, 8.3, -1.2, 0, 0], [-4.5, 4.5, 7.1, 9.5, 9.0, -1.2, 0, 0], [-2.5, 2.5, 7.15, 10.05, 9.2, -1.2, 0, 0], [-1, 1, 7.05, 9.95, 9.0, -1.2, 0, 0],
    [0.5, -0.5, 6.95, 9.7, 8.6, -1.2, 0, 0], [2, -2, 6.8, 9.65, 8.0, -1.2, 0, 0], [4, -4, 6.45, 9.75, 7.2, -1.2, 0, 0], [6, -6, 6.05, 9.9, 6.6, -1.2, 0.2, 0.2],
    [8, -8, 5.75, 9.75, 6.3, -1.3, 1.1, 1.1], [9.6, -9.6, 5.5, 9.5, 6.2, -1.4, 2.4, 2.6], [10.9, -10.75, 5.25, 8.8, 6.1, -1.5, 3.5, 3.8], [11.5, -11.1, 5.05, 7.6, 6.0, -1.7, 3.7, 4.1],
    [12.2, -11.1, 5.05, 6.0, 5.9, -1.9, 3.3, 4.1], [13, -11.5, 5.25, 5.1, 5.8, -2.1, 2.7, 4.0], [14, -12.7, 5.40, 4.8, 5.8, -2.4, 2.4, 4.0], [16, -15, 5.65, 4.7, 5.8, -2.9, 2.4, 4.0],
    [18, -17.0, 6.5, 5.0, 6.2, -3.4, 2.4, 3.4], [19.5, -18.8, 7.2, 5.6, 6.2, -3.4, 0.8, 1.4], [21, -20.4, 8.8, 6.8, 6.2, -2.9, 0, 0], [24, -24, 9.2, 8.6, 6.0, -2.4, -1, -1]];

  // Eyes: ex, ey = middle. hw = half width. up, lo = how far the lids open. tilt = outer corner higher. Mouth: my = height, mw = half width,
  // uh, lh = lip heights, curl = corners up. Nose: tip = how far it stands out. All in centimetres.
  const FACES = {
    hana: {
      skull: SKULL_F, skin: '#e8b698', blush: '232,120,104', lip: ['#c8736f', '#dc908a'], brow: '#6b4030', lash: '#1c1210', shadow: '150,78,58',
      eye: { ex: 3.26, ey: -0.30, hw: 2.16, up: 1.04, lo: 0.66, tilt: 0.12, iris: ['#2c180c', '#7d4a24', '#cc8c4a'], r: 1.06, crease: 0.24 },
      brows: { y: 1.92, arch: 0.30, w: 0.44, x0: 1.45, x1: 5.05, lift: -0.02 },
      nose: { tip: 1.50, wide: 0.86, bridge: 0.40, len: -0.10 }, mouth: { my: -6.02, mw: 2.02, uh: 0.43, lh: 0.60, curl: 0.10 }, cheek: 0.30, chin: 0.40, jaw: 0.985, fold: 0.0, brow3d: 0.06, freckle: 0.12
    },
    mika: {
      skull: SKULL_F, skin: '#eec4ab', blush: '226,122,120', lip: ['#bd6672', '#d2848a'], brow: '#2c3350', lash: '#10121e', shadow: '132,72,72',
      eye: { ex: 3.26, ey: -0.28, hw: 2.14, up: 0.92, lo: 0.58, tilt: 0.26, iris: ['#0f1a38', '#30528f', '#7fa4da'], r: 1.00, crease: 0.22 },
      brows: { y: 1.78, arch: 0.32, w: 0.38, x0: 1.45, x1: 5.2, lift: 0.10 },
      nose: { tip: 1.60, wide: 0.84, bridge: 0.50, len: 0.02 }, mouth: { my: -6.10, mw: 1.96, uh: 0.41, lh: 0.57, curl: 0.08 }, cheek: 0.36, chin: 0.46, jaw: 0.965, fold: 0.0, brow3d: 0.08, freckle: 0
    },
    kaito: {
      skull: SKULL_M, skin: '#d8a482', blush: '204,98,76', lip: ['#a3624f', '#b87763'], brow: '#1c1613', lash: '#120d0b', shadow: '122,64,42',
      eye: { ex: 3.16, ey: -0.12, hw: 1.92, up: 0.70, lo: 0.47, tilt: 0.16, iris: ['#1b0f08', '#553218', '#8c5c30'], r: 0.83, crease: 0.17 },
      brows: { y: 1.38, arch: 0.30, w: 0.60, x0: 1.35, x1: 5.15, lift: 0.10 },
      nose: { tip: 1.98, wide: 1.16, bridge: 0.86, len: 0.18 }, mouth: { my: -6.45, mw: 2.40, uh: 0.32, lh: 0.50, curl: 0.06 }, cheek: 0.34, chin: 0.62, jaw: 0.97, fold: 0.02, brow3d: 0.36, freckle: 0, stubble: 1
    }
  };
  // Expression sliders. Each becomes one morph target.
  const MORPHS = ['blink', 'smile', 'open', 'browUp', 'frown', 'pucker'];

  function makeFace(F) {
    const get = table(F.skull), R = new Float64Array(7), E = F.eye, M = F.mouth, N = F.nose, none = {};
    const H0 = 0.62, UP = 2.1, DN = 1.8, LU = 0.62, LD = 0.85; // resting rows of lids and lips
    const upper = s => { const q = Math.abs(s + 0.10) / (s > -0.10 ? 1.10 : 0.90); return q >= 1 ? 0 : Math.pow(1 - Math.pow(q, 2.3), 0.80); };
    const lower = s => { const q = Math.abs(s - 0.12) / (s > 0.12 ? 0.88 : 1.12); return q >= 1 ? 0 : Math.pow(1 - Math.pow(q, 2.3), 0.85); };
    const lidUp = (s, blink) => { const u = E.up * upper(s), l = E.lo * lower(s); return lerp(u, -l * 0.88, blink || 0); };
    const lidLo = (s, blink) => E.lo * lower(s) * (1 - 0.10 * (blink || 0));
    const line = s => M.my + M.curl * s * s - 0.07 * Math.cos(s * 5.2) * (1 - s * s); // where the lips meet
    const lipUp = s => M.uh * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(s), 1.75)), 0.9) * (1 + 0.16 * gauss(Math.abs(s) - 0.24, 0.16) - 0.16 * gauss(s, 0.12));
    const lipLo = s => M.lh * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(s), 2.4)), 0.72);
    // Bend the rows so that they run along the lids...
    function rowEye(Y, ax, b) {
      const s = (ax - E.ex) / E.hw, dy = Y - E.ey, q = Math.abs(s); if (q > 1.6 || dy > UP || dy < -DN) return Y;
      const c = E.ey + E.tilt * clamp(s, -1.1, 1.2), in1 = Math.min(1, q) * Math.sign(s); let y;
      if (dy >= H0) y = lerp(c + lidUp(in1, b), E.ey + UP, (dy - H0) / (UP - H0)); else if (dy > 0) y = lerp(c, c + lidUp(in1, b), dy / H0);
      else if (dy > -H0) y = lerp(c, c - lidLo(in1, b), -dy / H0); else y = lerp(c - lidLo(in1, b), E.ey - DN, (-dy - H0) / (DN - H0));
      return lerp(y, Y, smooth(1.0, 1.6, q));
    }
    // ...and along the lips.
    function rowLip(Y, x) {
      const s = x / M.mw, q = Math.abs(s), dy = Y - M.my; if (q > 1.7 || dy > 1.75 || dy < -2.4) return Y;
      const r = clamp(s, -1, 1), l = line(r); let y;
      if (dy >= LU) y = lerp(l + lipUp(r), M.my + 1.75, (dy - LU) / (1.75 - LU)); else if (dy >= 0) y = lerp(l, l + lipUp(r), dy / LU);
      else if (dy > -LD) y = lerp(l, l - lipLo(r), -dy / LD); else y = lerp(l - lipLo(r), M.my - 2.4, (-dy - LD) / (2.4 - LD));
      return lerp(y, Y, smooth(1.0, 1.7, q));
    }
    const lidZ = (dx, dy) => E.zf - 0.27 * dx * dx - 0.34 * dy * dy - 0.05 * dx; // the bulge the lids and the eye share
    function base(a, Y, out) { // the head without a face
      get(-Y, R); const c = Math.cos(a), s = Math.sin(a), W = R[1];
      return out.set(W * s, R[0] + (c > 0 ? R[5] * (1 - c) : lerp(R[5], R[6], -c)), R[4] + (c > 0 ? R[2] : R[3]) * c);
    }
    // Relief of the face, added along z. y = finished height.
    function relief(ax, y) {
      let z = F.brow3d * gauss(y - 1.75, 0.85) * smooth(0.2, 1.4, ax) * (1 - smooth(4.2, 5.8, ax)) + 0.10 * gauss(y - 1.9, 0.8) * gauss(ax, 1.3);
      z -= 0.95 * gauss(ax - 2.85, 1.75) * gauss(y - 0.25, 1.25);                                                    // eye socket
      z += F.cheek * gauss(ax - 4.5, 1.7) * gauss(y + 2.5, 1.35) - (F.stubble ? 0.24 : 0.10) * gauss(ax - 4.7, 1.5) * gauss(y + 5.9, 1.7); // cheekbone, hollow below it
      z -= 0.22 * gauss(ax - 6.3, 1.2) * gauss(y - 3.0, 2.2);                                                        // temple
      z += 0.30 * gauss(ax, 2.7) * gauss(y - M.my, 1.6);                                                             // the teeth push the mouth out
      z -= 0.15 * gauss(ax, 1.7) * gauss(y - (M.my - M.lh - 0.95), 0.52);                                            // dip under the lower lip
      z += F.chin * gauss(ax, 1.65) * gauss(y - (M.my - 3.35), 1.0);
      z -= F.fold * gauss(ax - (2.0 + (-4.0 - y) * 0.42), 0.28) * smooth(-6.4, -5.4, y) * (1 - smooth(-4.4, -3.8, y));   // nose-to-mouth fold
      return z;
    }
    const tipY = -3.35 - N.len;
    const ridge = table([[-1.9, 0], [-0.6, 0.10 + N.bridge * 0.25], [0.3, N.bridge * 0.55], [1.2, N.bridge * 0.75 + 0.35], [2.3, N.tip * 0.74], [-tipY - 0.35, N.tip * 0.95], [-tipY, N.tip], [-tipY + 0.32, N.tip * 0.90], [-tipY + 0.66, N.tip * 0.48], [-tipY + 0.95, 0.16], [-tipY + 1.35, 0]]), q1 = [0];
    function nose(ax, y) {
      if (ax > 3 || y > 1.9 || y < -5.2) return 0;
      const h = ridge(-y, q1)[0], w = lerp(0.78, N.wide * 0.92, smooth(0.2, tipY + 0.2, y)), t = ax / w;
      let z = h * Math.exp(-Math.pow(t, 1.9) * 0.95);
      const wx = (ax - N.wide * 0.98) / 0.42, wy = (y - tipY + 0.24) / 0.46, d = wx * wx + wy * wy;
      z = smax(z, N.tip * 0.42 * Math.exp(-d * 0.85), 0.25);                                                                 // wings
      z -= 0.16 * gauss(ax - N.wide * 1.42, 0.17) * gauss(y - tipY + 0.15, 0.55);                                     // crease behind them
      const nx = (ax - N.wide * 0.54) / 0.30, ny = (y - tipY + 0.70) / 0.17; z -= 0.42 * Math.exp(-(nx * nx + ny * ny)); // nostril
      return z;
    }
    function lips(x, y) {
      const s = x / M.mw, q = Math.abs(s); if (q > 1.25 || y > M.my + 1.6 || y < M.my - 1.8) return 0;
      const r = clamp(s, -1, 1), l = line(r), u = lipUp(r), d = lipLo(r), side = 1 - smooth(0.25, 1.08, q), k = y - l; let z = 0;
      if (k >= 0) z = 0.27 * side * Math.pow(Math.sin(clamp((k + 0.05) / (u * 1.35 + 0.12), 0, 1) * Math.PI), 0.8); else z = 0.34 * side * Math.pow(Math.sin(clamp((-k + 0.04) / (d * 1.32 + 0.14), 0, 1) * Math.PI), 0.75);
      z -= 0.20 * gauss(k, 0.085) * (1 - smooth(0.9, 1.15, q));                                                       // the parting line
      z -= 0.16 * gauss(q - 1.03, 0.10) * gauss(k, 0.22);                                                            // corners tuck in
      z += (-0.07 * gauss(x, 0.20) + 0.045 * gauss(Math.abs(x) - 0.42, 0.18)) * smooth(u, u + 0.25, k) * (1 - smooth(1.0, 1.5, k)); // philtrum
      return z;
    }
    E.zf = 0; { const p = v3(); base(Math.asin(E.ex / 6.95), E.ey, p); E.zf = p.z + (F.stubble ? -0.24 : -0.10); }

    // The finished surface. X = expression {blink, smile, ...}.
    function point(a, Y, X, out) {
      X = X || none; const front = Math.cos(a) > 0; let Yw = Y;
      if (front) for (let k = 0; k < 2; k++) { get(-Yw, R); const x = R[1] * Math.sin(a); Yw = rowEye(rowLip(Y, x), Math.abs(x), X.blink); }
      base(a, Yw, out); if (F.jaw !== 1 && Y < -2) out.x *= lerp(1, F.jaw, smooth(-2, -8, Y) * (1 - smooth(-12, -15, Y)));
      const x = out.x, ax = Math.abs(x), y = out.y, w = smooth(0.02, 0.32, Math.cos(a));
      if (w <= 0) return neck(a, Y, out);
      let z = out.z;
      if (Y > -11.6) {
        z += w * (relief(ax, y) * (1 - smooth(-10.6, -11.6, Y)) + nose(ax, y) + lips(x, y));
        const dx = ax - E.ex, dy = y - E.ey, s = dx / E.hw, near = 1 - smooth(1.05, 1.7, Math.hypot(s, dy / 1.35));
        if (near > 0) {
          const c = E.ey + E.tilt * clamp(s, -1.1, 1.2), lz = lidZ(dx, dy) + 0.10 * gauss(s - 1.0, 0.35); z = lerp(z, smax(z, lz, 0.30), near);
          const above = y - (c + lidUp(clamp(s, -1, 1), X.blink)); // distance above the lid edge
          if (Y >= E.ey + H0 - 1e-6) z += (-0.13 * gauss(above - E.crease - 0.03, 0.055) + 0.05 * gauss(above - E.crease - 0.18, 0.10) + 0.035 * gauss(above, 0.08)) * (1 - smooth(0.85, 1.2, Math.abs(s))) * (1 - 0.8 * (X.blink || 0));
          if (Y <= E.ey - H0 + 1e-6) z += 0.05 * gauss(c - lidLo(clamp(s, -1, 1)) - y - 0.10, 0.10) * (1 - smooth(0.8, 1.1, Math.abs(s)));
          const q = Math.abs(Y - E.ey) / H0; if (q < 1 - 1e-6) z -= 0.85 * smooth(0, 0.35, 1 - q) * smooth(0, 0.12, lidUp(clamp(s, -1, 1), 0) + lidLo(clamp(s, -1, 1))) * smooth(1.02, 0.9, Math.abs(s));
        }
      }
      out.z = z;
      if (X !== none) express(out, Y, X, w);
      return neck(a, Y, out);
    }
    function neck(a, Y, out) { // the strap muscles from behind the ear to the notch between the collarbones, and the collarbones
      if (Y > -11.8 || Y < -23.5) return out;
      const t = clamp((-out.y - 7) / 11.5, 0, 1), mx = lerp(5.0, 0.9, t), k = smooth(-11.8, -13.5, Y) * (1 - smooth(-18.3, -19.8, Y)) * smooth(-0.2, 0.3, Math.cos(a));
      out.z += k * ((F.stubble ? 0.42 : 0.24) * gauss(Math.abs(out.x) - mx, 0.85) - 0.22 * gauss(out.x, 0.7) * smooth(0.55, 0.95, t)); out.x *= 1 + 0.02 * k;
      if (F.stubble) out.z += 0.38 * gauss(out.x, 0.75) * gauss(out.y + 13.6, 0.9) * (Math.cos(a) > 0 ? 1 : 0);
      if (Math.cos(a) > 0) out.z += 0.32 * gauss(out.y + 18.9 - Math.abs(out.x) * 0.10, 0.55) * smooth(1.2, 3, Math.abs(out.x));
      return out;
    }
    function express(o, Y, X, w) {
      const x = o.x, ax = Math.abs(x), y = o.y, sx = Math.sign(x);
      const corner = gauss(ax - M.mw, 1.25) * gauss(y - M.my, 1.25), lipBand = gauss(ax, M.mw * 1.1) * gauss(y - M.my, 1.0);
      if (X.smile) { const k = X.smile * w; o.x += sx * 0.62 * corner * k; o.y += (0.50 * corner - 0.04 * lipBand) * k; o.z -= (0.28 * corner + 0.14 * lipBand) * k; const c = gauss(ax - 3.7, 1.6) * gauss(y + 2.4, 1.5); o.z += 0.30 * c * k; o.y += 0.28 * c * k; const lid = Y < E.ey - H0 + 0.01 ? gauss(ax - E.ex, 1.6) * gauss(y - E.ey + 0.5, 0.55) : 0; o.y += 0.15 * lid * k; }
      if (X.open) { const k = X.open * w, below = Y < M.my ? 1 : 0, f = below * (1 - smooth(3.6, 6.2, ax)) * (1 - smooth(-11.4, -13.4, Y)); o.y -= 1.35 * f * k * lerp(gauss(ax / M.mw, 1.0), 1, smooth(M.my - 0.6, M.my - 2.6, Y)); o.z -= 0.45 * f * k; if (!below) o.y += 0.16 * lipBand * k; o.x -= sx * 0.12 * corner * k; }
      if (X.browUp) { const k = X.browUp * w * gauss(y - 1.9, 1.3) * smooth(0.5, 1.5, ax) * (1 - smooth(4.8, 6.2, ax)); o.y += 0.42 * k; }
      if (X.frown) { const k = X.frown * w, f = gauss(y - 1.6, 1.0) * gauss(ax - 1.5, 1.4); o.y -= 0.34 * f * k; o.x -= sx * 0.16 * f * k; o.z += 0.12 * f * k; o.y -= 0.24 * corner * k; }
      if (X.pucker) { const k = X.pucker * w; o.x -= x * 0.22 * gauss(y - M.my, 1.1) * gauss(ax, 2.8) * k; o.z += 0.34 * lipBand * k; const c = gauss(ax - 3.4, 1.5) * gauss(y + 5.4, 1.6); o.z += 0.30 * c * k; o.x += sx * 0.16 * c * k; }
    }
    return { F, E, M, H0, point, base, upper, lower, lidUp, lidLo, line, lipUp, lipLo, lidZ, tipY, relief, nose };
  }

  // Rows and columns, close together where the detail is.
  function faceGrid(f) {
    const E = f.E, M = f.M, Y = [], add = (a, b, n) => { for (let k = 0; k < n; k++) Y.push(lerp(a, b, k / n)); };
    add(11.15, 10.0, 4); add(10.0, 4.0, 5); add(4.0, E.ey + 1.9, 4); add(E.ey + 1.9, E.ey + f.H0 + 0.42, 6); add(E.ey + f.H0 + 0.42, E.ey + f.H0, 7);
    for (const q of [1, 0.90, 0.45, 0, -0.45, -0.90]) Y.push(E.ey + f.H0 * q);
    add(E.ey - f.H0, E.ey - f.H0 - 0.5, 4); add(E.ey - f.H0 - 0.5, -2.7, 6); add(-2.7, f.tipY - 1.1, 13); add(f.tipY - 1.1, M.my + 0.62, 4);
    add(M.my + 0.62, M.my + 0.03, 6); Y.push(M.my + 1e-4, M.my - 1e-4); add(M.my - 0.04, M.my - 0.85, 6); add(M.my - 0.85, -8.4, 5); add(-8.4, -10.7, 6); add(-10.7, -13.2, 8); add(-13.2, -18, 4); add(-18, -24, 4); Y.push(-24);
    const A = []; // half circle, front to back
    for (const [a, b, n] of [[0, 14, 11], [14, 44, 22], [44, 70, 9], [70, 110, 6], [110, 180, 5]]) for (let k = 0; k < n; k++) A.push(lerp(a, b, k / n) * RAD);
    const cols = A.slice(1).reverse().map(a => -a).concat(A); cols.unshift(-Math.PI); cols.push(Math.PI);
    return { Y, A: cols, slit: Y.findIndex(y => Math.abs(y - M.my - 1e-4) < 1e-6) };
  }

  // Head, neck, ears, eyes, lashes, teeth. Returns parts and morphs in body space.
  function buildHead(D, yK) {
    const f = D.face = D.face || makeFace(FACES[D.key]), g = faceGrid(f), S = D.headH / 22.3, E = f.E, M = f.M, nA = g.A.length, q = v3(), out = {};
    const put = (p, arr) => arr.push(p.x * S, yK + p.y * S, D.hz + p.z * S);
    const grid = (X, rest) => { // rest = the resting grid, reused where an expression cannot reach
      const p = [], still = (Y, a) => rest && (Y > 4.2 || Y < -13.6 || Math.cos(a) < 0.12);
      g.Y.forEach((Y, r) => {
        for (const a of g.A) if (still(Y, a)) p.push(rest[p.length], rest[p.length + 1], rest[p.length + 2]); else put(f.point(a, Y, X, q), p);
        if (r === g.slit) for (let k = 1; k <= 3; k++) for (const a of g.A) { // inside of the mouth: a pocket between the lips
          const u = f.point(a, Y, X, v3()), l = f.point(a, g.Y[r + 1], X, q), t = k / 4, dep = Math.sin(t * Math.PI) * 1.9 * smooth(1.02, 0.8, Math.abs(l.x) / M.mw) * (Math.cos(a) > 0 ? 1 : 0);
          l.lerp(u, 1 - t); l.z -= dep; put(l, p);
        }
      });
      return p;
    };
    const p = grid(null), rows = p.length / 3 / nA, i = [], uv = [], w = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < nA; c++) {
      uv.push(c / (nA - 1), r / (rows - 1)); const Y = r <= g.slit ? g.Y[r] : r <= g.slit + 3 ? M.my : g.Y[r - 3];
      const back = Math.cos(g.A[c]) < 0 ? 1 : 0, n = smooth(-11.6 + back, -15.5, Y), t = smooth(-16.5, -20.5, Y); w.push({ head: 1 - n, neck: n * (1 - t), chest: n * t });
      if (r && c) { const b = r * nA + c, d = b - nA; i.push(d - 1, b - 1, d, d, b - 1, b); }
    }
    out.skin = { p, uv, i, w }; out.rows = rows; out.cols = nA;
    out.skinMorphs = MORPHS.map(m => { const t = grid({ [m]: 1 }, p); for (let k = 0; k < t.length; k++) t[k] -= p[k]; return t; });

    // ---- eyes: a curved window; the iris, its depth and the highlights are drawn by the shader ----
    const eye = { p: [], uv: [], i: [], c: [] }, nx = 14, ny = 10;
    for (const side of [1, -1]) {
      const b0 = eye.p.length / 3, col = new THREE.Color(side > 0 ? 1 : 0, 0, 0);
      for (let r = 0; r <= ny; r++) for (let c = 0; c <= nx; c++) {
        const dx = lerp(-1.12, 1.12, c / nx) * E.hw, dy = lerp(-1.0, 1.05, r / ny); q.set(side * (E.ex + dx), E.ey + dy, f.lidZ(dx, dy) - 0.13); put(q, eye.p);
        eye.uv.push(side * dx, dy); eye.c.push(col);
        if (r && c) { const b = b0 + r * (nx + 1) + c, d = b - nx - 1; if (side > 0) eye.i.push(d - 1, d, b - 1, d, b, b - 1); else eye.i.push(d - 1, b - 1, d, d, b - 1, b); }
      }
    }
    out.eye = eye;

    // ---- lashes: curved strips rooted on the lid edge ----
    const fringe = X => {
      const p = [], uv = [], i = [];
      for (const side of [1, -1]) for (const top of [1, 0]) {
        const n = 22, m = 3, b0 = p.length / 3;
        for (let c = 0; c <= n; c++) {
          const t = c / n, s = lerp(top ? -0.93 : -0.62, top ? 1.07 : 1.0, t), k = clamp(s, -1, 1), dx = s * E.hw, blink = X && X.blink || 0;
          const y0 = E.ey + E.tilt * clamp(s, -1.1, 1.2) + (top ? f.lidUp(k, blink) : -f.lidLo(k, blink)) - (top ? 0.03 : 0.0), z0 = f.lidZ(dx, y0 - E.ey) + 0.045 + 0.10 * gauss(s - 1, 0.35);
          const len = (top ? lerp(0.30, F_LASH(f), smooth(0.05, 0.85, t)) : 0.17) * smooth(-0.04, 0.12, t) * (top ? 1 : smooth(1.04, 0.8, t)), fan = (s - 0.05) * 0.62, rise = top ? lerp(0.62, -0.55, blink) : -0.55;
          for (let r = 0; r <= m; r++) { const h = r / m, l = len * h; q.set(side * (E.ex + dx + fan * l), y0 + rise * l * (0.45 + 0.9 * h), z0 + 0.92 * l * (1 - 0.34 * h)); put(q, p); uv.push(t * (top ? 1 : 1), (top ? 0.5 : 0) + h * 0.5); }
          if (c) for (let r = 1; r <= m; r++) { const b = b0 + c * (m + 1) + r, d = b - m - 1; i.push(d - 1, b - 1, d, d, b - 1, b); }
        }
      }
      return { p, uv, i };
    };
    out.lash = fringe(null); out.lashMorphs = MORPHS.map(m => { const t = fringe({ [m]: 1 }).p; for (let k = 0; k < t.length; k++) t[k] -= out.lash.p[k]; if (m === 'smile') return t; return t; });

    // ---- teeth and ears ----
    out.teeth = surf(18, 4, (u, v, o) => { const a = lerp(-1, 1, u), x = a * M.mw * 0.80, z = f.base(0, M.my, q).z + 0.12 - 0.42 * x * x * 0.62; o.set(x * S * 0.92, yK + (M.my + 0.42 - v * 0.56) * S, D.hz + (z - 0.55 + 0.10 * Math.sin(v * Math.PI)) * S); }, true);
    out.ears = [1, -1].map(side => {
      const p = [], uv = [], i = [], nr = 9, na = 30, o = v3();
      const rim = a => { const c = Math.cos(a), s = Math.sin(a); return [c * (s > 0 ? 1.72 : 1.72 - 0.62 * -s) + 0.12 * s, s * (s > 0 ? 3.0 : 3.15)]; }; // x = towards the back of the head
      for (let r = 0; r <= nr + 2; r++) for (let c = 0; c <= na; c++) {
        const a = c / na * TAU, t = Math.min(1, r / nr), [ex, ey] = rim(a), backed = r > nr ? r - nr : 0, x = ex * t, y = ey * t, top = smooth(-1.4, 0.2, y), rear = smooth(-1.1, -0.2, x);
        let z = 0.15 * t + 0.50 * gauss(t - 0.91, 0.085) * lerp(0.35, 1, top) * lerp(0.35, 1, rear) + 0.42 * gauss(t - 0.60, 0.12) * top * smooth(-0.6, 0.5, x) - 0.62 * (1 - smooth(0.18, 0.50, t)) + 0.42 * gauss(x + 0.95, 0.30) * gauss(y + 0.35, 0.45) + 0.24 * gauss(y + 2.25, 0.7) * (1 - t * 0.4);
        if (backed) z = backed === 1 ? -0.10 : -0.42; const sh = backed ? (backed === 1 ? 1.0 : 0.80) : 1;
        o.set(side * z, y * sh, -x * sh); // stands on the side of the head, tilted back and flared out
        const fl = 0.40, ti = -0.16, z1 = o.z * Math.cos(fl), x1 = o.x + side * -o.z * Math.sin(fl), y2 = o.y * Math.cos(ti) + z1 * Math.sin(ti), z2 = z1 * Math.cos(ti) - o.y * Math.sin(ti);
        p.push((x1 * 0.95 + side * (F_EARX(f))) * S, yK + (y2 * 0.98 - 1.15) * S, D.hz + (z2 - 1.75) * S); uv.push(c / na, t);
        if (r && c) { const b = r * (na + 1) + c, d = b - na - 1; if (side > 0) i.push(d - 1, b - 1, d, d, b - 1, b); else i.push(d - 1, d, b - 1, d, b, b - 1); }
      }
      return { p, uv, i, w: null };
    });
    return out;
  }
  const F_LASH = f => f.F.stubble ? 0.38 : 0.78, F_EARX = f => f.F.stubble ? 7.05 : 6.95;

  // ---- painted skin -----------------------------------------------------------------------------
  const FBOX = [-8.6, -13.4, 17.2, 21.4]; // centimetres covered by the paint: x, y, width, height
  function paintFace(D) {
    const f = D.face = D.face || makeFace(FACES[D.key]), F = f.F, E = f.E, M = f.M, W = 1024, H = 1280, sx = W / FBOX[2], sy = H / FBOX[3], X = x => (x - FBOX[0]) * sx, Y = y => H - (y - FBOX[1]) * sy, R = rng(7);
    const male = !!F.stubble, base = new THREE.Color(F.skin), rgb = [base.clone().convertLinearToSRGB()].map(c => [c.r, c.g, c.b].map(v => Math.round(v * 255)).join())[0];
    const blob = (g, x, y, rx, ry, col, a) => { g.save(); g.translate(X(x), Y(y)); g.scale(rx * sx, ry * sy); const r = g.createRadialGradient(0, 0, 0, 0, 0, 1); r.addColorStop(0, 'rgba(' + col + ',' + a + ')'); r.addColorStop(0.45, 'rgba(' + col + ',' + a * 0.55 + ')'); r.addColorStop(1, 'rgba(' + col + ',0)'); g.fillStyle = r; g.fillRect(-1, -1, 2, 2); g.restore(); };
    const path = (g, n, fn) => { g.beginPath(); for (let k = 0; k <= n; k++) { const q = fn(k / n); g.lineTo(X(q[0]), Y(q[1])); } };
    const lid = (side, up, d) => t => { const s = lerp(-0.97, 1, t); return [side * (E.ex + s * E.hw), E.ey + E.tilt * s + (up ? f.lidUp(s) : -f.lidLo(s)) + (d || 0)]; };
    const lipShape = g => { g.beginPath(); for (let k = 0; k <= 48; k++) { const s = lerp(-1, 1, k / 48); g.lineTo(X(s * M.mw), Y(f.line(s) + f.lipUp(s))); } for (let k = 48; k >= 0; k--) { const s = lerp(-1, 1, k / 48); g.lineTo(X(s * M.mw), Y(f.line(s) - f.lipLo(s))); } g.closePath(); };

    const skin = canvas(W, H, g => {
      g.fillStyle = 'rgb(' + rgb + ')'; g.fillRect(0, 0, W, H);
      const sh = F.shadow;
      blob(g, 0, 4.5, 6, 4, '255,236,214', 0.16); blob(g, 0, -2, 1.4, 3.2, '255,240,222', 0.16); blob(g, 0, -9.6, 2.2, 1.6, '255,236,216', 0.12);
      for (const k of [1, -1]) {
        blob(g, k * 4.3, -2.9, 2.6, 1.9, F.blush, male ? 0.17 : 0.31); blob(g, k * 6.4, -6.0, 2.6, 5.0, sh, 0.20); blob(g, k * 6.9, 3.6, 2.0, 3.2, sh, 0.16);
        blob(g, k * 1.55, 0.35, 0.95, 1.15, sh, male ? 0.30 : 0.13); blob(g, k * E.ex, E.ey + 1.0, 2.2, 0.8, sh, male ? 0.26 : 0.24); blob(g, k * (E.ex + 1.4), E.ey + 0.5, 1.1, 0.8, sh, 0.24); // sockets and lids
        blob(g, k * (E.ex - 0.1), E.ey - 0.95, 1.7, 0.40, sh, 0.10); blob(g, k * 1.45, -3.65 - F.nose.len, 0.5, 0.75, F.blush, 0.20); blob(g, k * F.nose.wide * 1.35, f.tipY - 0.2, 0.24, 0.55, sh, 0.34);
        blob(g, k * F.nose.wide * 0.55, f.tipY - 0.72, 0.36, 0.20, '52,18,14', 0.95); blob(g, k * F.nose.wide * 0.55, f.tipY - 0.74, 0.28, 0.14, '40,12,10', 0.9);
      }
      blob(g, 0, f.tipY + 0.15, 0.95, 0.8, F.blush, 0.28); blob(g, 0, -10.2, 1.6, 0.9, F.blush, 0.16); for (let q = 0; q < 160; q++) blob(g, (R() - 0.5) * 14, -11 + R() * 17, 0.25 + R() * 0.5, 0.25 + R() * 0.5, R() < 0.55 ? F.blush : '255,232,206', 0.05 + R() * 0.05); blob(g, 0, f.tipY - 1.0, 0.9, 0.35, sh, 0.32); blob(g, 0, M.my - M.lh - 0.50, 1.5, 0.36, sh, 0.20); blob(g, 0, -11.6, 6, 1.6, sh, 0.30);
      if (F.freckle) for (let k = 0; k < 70; k++) { const x = (R() - 0.5) * 9, y = -1.6 - R() * 1.9 + Math.abs(x) * 0.12; g.fillStyle = 'rgba(168,92,58,' + (0.05 + R() * F.freckle * 0.6) + ')'; g.beginPath(); g.arc(X(x), Y(y), 1 + R() * 1.8, 0, TAU); g.fill(); }
      if (male) { // stubble: a cool tint, then short hairs
        g.save(); path(g, 40, t => { const a = lerp(-1, 1, t), x = a * 6.3; return [x, -5.0 - 0.3 * Math.cos(a * 3) + 3.2 * Math.pow(Math.abs(a), 3)]; }); g.lineTo(X(6.6), Y(-13.4)); g.lineTo(X(-6.6), Y(-13.4)); g.closePath(); g.filter = 'blur(14px)'; g.fillStyle = 'rgba(58,48,48,.20)'; g.fill(); g.restore();
        for (let k = 0; k < 5200; k++) { const x = (R() - 0.5) * 12.4, top = -4.7 + 3.2 * Math.pow(Math.abs(x) / 6.3, 3), y = top - R() * 7.4, l = 1.5 + R() * 2.6, fade = smooth(0, 0.9, top - y) * (1 - smooth(-11.4, -12.8, y)); g.strokeStyle = 'rgba(34,24,20,' + 0.34 * fade * (0.4 + R()) + ')'; g.lineWidth = 0.9; g.beginPath(); g.moveTo(X(x), Y(y)); g.lineTo(X(x) + (R() - 0.5) * 2, Y(y) + l); g.stroke(); }
      }
      // lips
      g.save(); g.shadowColor = F.lip[0]; g.shadowBlur = male ? 5 : 3; lipShape(g); const lg = g.createLinearGradient(0, Y(M.my + M.uh), 0, Y(M.my - M.lh)); lg.addColorStop(0, F.lip[0]); lg.addColorStop(0.42, F.lip[0]); lg.addColorStop(0.75, F.lip[1]); lg.addColorStop(1, F.lip[0]); g.globalAlpha = male ? 0.6 : 0.80; g.fillStyle = lg; g.fill(); g.restore();
      g.save(); lipShape(g); g.clip(); for (let k = 0; k < 90; k++) { const x = (R() - 0.5) * M.mw * 2, up = R() < 0.4; g.strokeStyle = R() < 0.5 ? 'rgba(110,30,40,.06)' : 'rgba(255,190,180,.05)'; g.lineWidth = 1 + R(); g.beginPath(); g.moveTo(X(x), Y(M.my)); g.quadraticCurveTo(X(x * 1.02), Y(M.my + (up ? 0.3 : -0.4)), X(x * 1.08), Y(M.my + (up ? 0.6 : -0.85))); g.stroke(); } g.restore();
      g.lineCap = 'round'; g.strokeStyle = 'rgba(74,20,24,.85)'; g.lineWidth = 4.2; path(g, 40, t => { const s = lerp(-1.0, 1.0, t); return [s * M.mw, f.line(s)]; }); g.stroke(); blob(g, M.mw * 1.02, f.line(1), 0.26, 0.22, '92,34,30', 0.36); blob(g, -M.mw * 1.02, f.line(1), 0.26, 0.22, '92,34,30', 0.36);
      // lids, liner, brows
      for (const k of [1, -1]) {
        g.strokeStyle = 'rgba(' + (male ? '92,46,32' : '112,52,42') + ',.62)'; g.lineWidth = 3.4; path(g, 30, t => { const q = lid(k, 1, E.crease)(lerp(0.05, 1, t)); return q; }); g.stroke();
        if (!male) { g.save(); g.filter = 'blur(6px)'; g.strokeStyle = 'rgba(' + sh + ',.55)'; g.lineWidth = 15; path(g, 30, t => lid(k, 1, 0.13)(lerp(0.25, 1, t))); g.stroke(); g.restore(); }
        g.strokeStyle = F.lash; g.globalAlpha = male ? 0.75 : 0.95; for (let q = 0; q < 24; q++) { const t = q / 24; g.lineWidth = lerp(male ? 4 : 6, male ? 7 : 13, smooth(0, 0.8, t)); path(g, 2, u => lid(k, 1, 0.03)(lerp(t, t + 1 / 24, u))); g.stroke(); } g.globalAlpha = 1;
        g.strokeStyle = 'rgba(' + (male ? '96,46,34' : '104,44,38') + ',.72)'; g.lineWidth = male ? 3 : 3.4; path(g, 30, lid(k, 0, -0.03)); g.stroke();
        g.strokeStyle = 'rgba(255,205,190,.45)'; g.lineWidth = 2.2; path(g, 30, t => lid(k, 0, -0.10)(lerp(0.08, 0.92, t))); g.stroke();
        const b = F.brows, at = t => [k * lerp(b.x0, b.x1, t), b.y + b.lift * t + b.arch * Math.sin(Math.pow(t, 1.35) * Math.PI) * 0.8 - 0.10 * t], wd = t => b.w * smooth(-0.12, 0.16, t) * (1 - 0.86 * smooth(0.5, 1, t));
        g.save(); g.filter = 'blur(5px)'; g.globalAlpha = male ? 0.55 : 0.38; g.fillStyle = F.brow; g.beginPath(); for (let q = 0; q <= 20; q++) { const c = at(q / 20); g.lineTo(X(c[0]), Y(c[1] + wd(q / 20) * 0.45)); } for (let q = 20; q >= 0; q--) { const c = at(q / 20); g.lineTo(X(c[0]), Y(c[1] - wd(q / 20) * 0.45)); } g.fill(); g.restore();
        g.strokeStyle = F.brow; for (let q = 0; q < (male ? 420 : 300); q++) { const t = Math.pow(R(), 0.9), c = at(t), h = wd(t), v = R() - 0.5, l = (0.22 + R() * 0.24) * (1 - 0.35 * t), ang = lerp(1.25, 0.12, smooth(0, 0.45, t)) + v * -0.7; g.globalAlpha = 0.35 + R() * 0.5; g.lineWidth = 1.1 + R() * 1.2; g.beginPath(); g.moveTo(X(c[0]), Y(c[1] + v * h)); g.quadraticCurveTo(X(c[0] + k * l * 0.5 * Math.cos(ang)), Y(c[1] + v * h + l * 0.62 * Math.sin(ang)), X(c[0] + k * l * Math.cos(ang * 0.7)), Y(c[1] + v * h + l * 0.8 * Math.sin(ang * 0.7))); g.stroke(); } g.globalAlpha = 1;
      }
      // fade to the plain skin colour towards the edges of the sheet
      g.globalCompositeOperation = 'destination-in'; const e = g.createRadialGradient(0, 0, 0.72, 0, 0, 1); e.addColorStop(0, '#000'); e.addColorStop(1, 'rgba(0,0,0,0)'); g.save(); g.translate(W / 2, H * 0.52); g.scale(W * 0.5, H * 0.5); g.fillStyle = e; g.fillRect(-1.2, -1.2, 2.4, 2.4); g.restore();
    });
    // red = fine relief, green = shine
    const mix = canvas(512, 640, g => {
      g.fillStyle = 'rgb(128,18,0)'; g.fillRect(0, 0, 512, 640); g.scale(0.5, 0.5);
      for (let k = 0; k < 5200; k++) { const v = R() < 0.5 ? 104 : 150; g.fillStyle = 'rgba(' + v + ',18,0,.35)'; g.beginPath(); g.arc(R() * W, R() * H, 1.4 + R() * 2.2, 0, TAU); g.fill(); }
      const shine = (x, y, rx, ry, a) => { g.globalCompositeOperation = 'lighter'; blob(g, x, y, rx, ry, '0,255,0', a); g.globalCompositeOperation = 'source-over'; };
      shine(0, f.tipY + 0.2, 0.6, 0.6, 0.30); shine(0, -1.2, 0.4, 1.8, 0.14); shine(0, 4.0, 3.5, 2.0, 0.10); for (const k of [1, -1]) { shine(k * 4.4, -1.9, 1.5, 0.8, 0.16); shine(k * E.ex, E.ey + 0.9, 1.3, 0.3, 0.16); }
      g.save(); lipShape(g); g.clip(); g.fillStyle = 'rgba(128,' + (male ? 60 : 165) + ',0,1)'; g.fillRect(0, 0, W, H); for (let k = 0; k < 70; k++) { const x = (R() - 0.5) * M.mw * 2; g.strokeStyle = 'rgba(118,' + (male ? 60 : 150) + ',0,.5)'; g.lineWidth = 2; g.beginPath(); g.moveTo(X(x), Y(M.my + 0.7)); g.lineTo(X(x * 1.06), Y(M.my - 0.9)); g.stroke(); } g.restore();
    });
    return { skin, mix };
  }

  function lashCanvas(col) {
    return canvas(512, 128, (g, w, h) => {
      const R = rng(3); g.strokeStyle = col; g.lineCap = 'round';
      // top half of the picture = upper lashes, bottom half = lower
      for (let k = 0; k < 74; k++) { const x = (k + R()) / 74 * w, l = (0.62 + R() * 0.36) * 62, d = (R() - 0.5) * 12 + (x / w - 0.35) * 14; for (let s = 0; s < 6; s++) { g.lineWidth = lerp(4.6, 0.8, s / 5); g.beginPath(); g.moveTo(x + d * (s / 6) * (s / 6), 63 - l * s / 6); g.lineTo(x + d * ((s + 1) / 6) * ((s + 1) / 6), 63 - l * (s + 1) / 6); g.stroke(); } }
      g.fillStyle = col; g.fillRect(0, 56, w, 8);
      g.globalAlpha = 0.7; for (let k = 0; k < 40; k++) { const x = (k + R()) / 40 * w, l = (0.4 + R() * 0.5) * 60; g.lineWidth = 2.2; g.beginPath(); g.moveTo(x, 127); g.lineTo(x + (R() - 0.5) * 8, 127 - l); g.stroke(); }
    });
  }

  // Eyes: white, iris with depth, pupil, lid shadow and catch lights, all from the position on the eye in centimetres.
  function eyeMaterial(f, gaze) {
    const E = f.E, c = h => { const q = new THREE.Color(h); return 'vec3(' + [q.r, q.g, q.b].map(v => v.toFixed(4)).join() + ')'; }, n = v => v.toFixed(4);
    const m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.10, specularIntensity: 0.9, clearcoat: 0.6, clearcoatRoughness: 0.03, envMapIntensity: 0.8 });
    m.onBeforeCompile = s => {
      s.uniforms.uGaze = { value: gaze };
      s.vertexShader = patch(s.vertexShader, [['#include <common>', '#include <common>\nvarying vec2 vE;'], ['#include <begin_vertex>', '#include <begin_vertex>\nvE = uv;']]);
      s.fragmentShader = patch(s.fragmentShader, [['#include <common>', '#include <common>\nvarying vec2 vE; uniform vec2 uGaze; float glow = 0.0; float inIris = 0.0;'], ['#include <color_fragment>', `
        float side = vColor.r > 0.5 ? 1.0 : - 1.0; vec3 pos = - vViewPosition;
        // how far the view slants, in eye coordinates: the iris sits a little behind the surface
        vec3 px = dFdx( pos ), py = dFdy( pos ); vec2 ex = dFdx( vE ), ey = dFdy( vE ); float dt = ex.x * ey.y - ex.y * ey.x;
        vec3 T = normalize( ( px * ey.y - py * ex.y ) / dt ), B = normalize( ( py * ex.x - px * ey.x ) / dt ), V = normalize( vViewPosition );
        vec2 slant = vec2( dot( V, T ), dot( V, B ) ) / max( 0.35, dot( V, normalize( cross( T, B ) ) ) );
        vec2 e = vE - uGaze - vec2( 0.0, 0.0 ); float R0 = ${n(E.r)}; vec2 i = ( e + slant * 0.13 ) / R0; float r = length( i ), r1 = length( e ) / R0, an = atan( i.y, i.x );
        float fib = 0.5 + 0.5 * sin( an * 34.0 + sin( an * 11.0 ) * 2.0 ), fib2 = 0.5 + 0.5 * sin( an * 61.0 + r * 6.0 );
        vec3 iris = mix( ${c(E.iris[1])}, ${c(E.iris[2])}, smoothstep( 0.35, 0.8, r ) * ( 0.35 + 0.45 * fib ) );
        iris = mix( iris, ${c(E.iris[0])}, smoothstep( 0.62, 0.98, r ) * 0.9 ) * ( 0.80 + 0.28 * fib2 );
        iris *= mix( 0.45, 1.55, smoothstep( 0.55, - 0.75, i.y ) ); iris *= smoothstep( 0.30, 0.42, r );
        vec3 white = mix( vec3( 0.80, 0.785, 0.78 ), vec3( 0.66, 0.47, 0.43 ), smoothstep( 0.55, 1.05, abs( vE.x ) / ${n(E.hw)} ) * 0.75 );
        float disc = 1.0 - smoothstep( 0.93, 1.03, r1 ); inIris = disc; vec3 col = mix( white, iris, disc );
        float ss = vE.x * side / ${n(E.hw)}, top = ${n(E.tilt)} * ss + ${n(E.up)} * pow( max( 0.0, 1.0 - pow( abs( ss ), 2.4 ) ), 0.8 ); // the lid's shadow
        col *= mix( 0.42, 1.0, smoothstep( - 0.04, 0.36, top - vE.y ) );
        diffuseColor.rgb = col;
        vec2 k1 = ( e / R0 - vec2( - 0.28, 0.30 ) ) / vec2( 0.21, 0.25 ), k2 = ( e / R0 - vec2( 0.28, - 0.34 ) ) / vec2( 0.11, 0.09 );
        glow = ( 1.0 - smoothstep( 0.7, 1.0, length( k1 ) ) ) * 1.35 + ( 1.0 - smoothstep( 0.5, 1.0, length( k2 ) ) ) * 0.35;`],
      ['#include <emissivemap_fragment>', 'totalEmissiveRadiance += vec3( glow ) + diffuseColor.rgb * 0.10;']]);
    };
    const id = 'eye' + f.F.lash + E.iris[1]; m.customProgramCacheKey = () => id;
    return m;
  }

  // ---------------------------------------------------------------------------------------------
  // Hair. Strands grow from the scalp step by step: they keep their own direction for a while, give in to gravity,
  // and slide over the skull. Each one becomes a narrow curved card with a strand picture. Centimetres, head space.
  // ---------------------------------------------------------------------------------------------
  const SLOTS = 4; // different strand pictures side by side
  let strandPics = null;
  function strandTex() {
    if (strandPics) return strandPics;
    const W = 1024, H = 1024, sw = W / SLOTS;
    const strokes = (g, shade) => {
      const R = rng(11);
      for (let s = 0; s < SLOTS; s++) {
        g.save(); g.beginPath(); g.rect(s * sw + 1, 0, sw - 2, H); g.clip();
        const tufts = [0.5, 0.24, 0.76, 0.38, 0.64];
        for (let k = 0; k < 190; k++) {
          const x0 = lerp(0.07, 0.93, R()), tf = tufts[Math.floor(R() * (s === 3 ? 5 : 3 + s % 2))], pull = 0.35 + R() * 0.5, end = lerp(0.72, 1.0, Math.pow(R(), 0.5)) * (1 - 0.18 * Math.abs(x0 - 0.5) * 2), x1 = lerp(x0, tf, pull) + (R() - 0.5) * 0.05, bow = (R() - 0.5) * 0.07;
          const v = Math.round(lerp(96, 255, R())), n = 14; g.strokeStyle = shade ? 'rgb(' + v + ',' + v + ',' + v + ')' : '#fff'; g.lineCap = 'round';
          for (let q = 0; q < n; q++) { const a = q / n * end, b = (q + 1) / n * end, at = t => (s + lerp(x0, x1, t * t) + bow * Math.sin(t / end * Math.PI)) * sw; g.lineWidth = (shade ? 3.4 : 4.6) * (1 - 0.72 * Math.pow(b / end, 2.5)); g.beginPath(); g.moveTo(at(a), a * H); g.lineTo(at(b), b * H + 1); g.stroke(); }
        }
        g.restore();
      }
    };
    const map = texture(canvas(W, H, g => { g.fillStyle = '#9a9a9a'; g.fillRect(0, 0, W, H); strokes(g, true); }), false, true);
    const alpha = texture(canvas(W, H, g => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); for (let s = 0; s < SLOTS; s++) { const l = g.createLinearGradient(0, 0, 0, H * 0.62); l.addColorStop(0, '#fff'); l.addColorStop(0.55, '#fff'); l.addColorStop(1, '#000'); g.fillStyle = l; g.fillRect((s + 0.10) * sw, 0, sw * 0.80, H * 0.62); } strokes(g, false); }), true, true);
    map.flipY = alpha.flipY = false;
    return strandPics = { map, alpha };
  }

  // Hair for the big smooth sheets: fine strands that repeat sideways, solid at the root, coming apart into points at the tip.
  let manePics = null;
  function maneTex() {
    if (manePics) return manePics;
    const W = 1024, H = 1024, strokes = (g, n, shade, seed) => {
      const R = rng(seed); g.lineCap = 'butt';
      for (let k = 0; k < n; k++) {
        const x0 = R() * W, lean = (R() - 0.5) * 26, bow = (R() - 0.5) * 22, end = shade ? 1 : lerp(0.55, 1, Math.pow(R(), 0.8)), v = Math.round(lerp(118, 244, R())), wide = shade ? 1.4 + R() * 3.4 : 5 + R() * 9;
        g.strokeStyle = shade ? 'rgba(' + v + ',' + v + ',' + v + ',.55)' : '#fff';
        for (const off of [-W, 0, W]) { if (x0 + off < -60 || x0 + off > W + 60) continue; for (let q = 0; q < 12; q++) { const a = q / 12 * end, b = (q + 1) / 12 * end, at = t => x0 + off + lean * t * t + bow * Math.sin(t / end * Math.PI); g.lineWidth = wide * (shade ? 1 : 1 - 0.90 * Math.pow(b / end, 3)); g.beginPath(); g.moveTo(at(a), a * H); g.lineTo(at(b), b * H + 1); g.stroke(); } }
      }
    };
    const map = texture(canvas(W, H, g => { g.fillStyle = '#b4b4b4'; g.fillRect(0, 0, W, H); strokes(g, 620, true, 21); }), false, true);
    const alpha = texture(canvas(W, H, g => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); const l = g.createLinearGradient(0, 0, 0, H * 0.70); l.addColorStop(0, '#fff'); l.addColorStop(0.72, '#fff'); l.addColorStop(1, '#000'); g.fillStyle = l; g.fillRect(0, 0, W, H * 0.70); strokes(g, 250, false, 22); }), true, true);
    map.flipY = alpha.flipY = false; map.anisotropy = 16;
    for (const t of [map, alpha]) t.wrapT = THREE.ClampToEdgeWrapping;
    return manePics = { map, alpha };
  }

  // Strand shine: two bands across the hair, one white and one tinted, shifted a little per strand.
  function hairMaterial(tint, pics) {
    const m = new THREE.MeshPhysicalMaterial({ map: pics.map, alphaMap: pics.alpha, alphaTest: 0.30, alphaToCoverage: true, vertexColors: true, side: THREE.DoubleSide, roughness: 0.62, specularIntensity: 0.35, envMapIntensity: 0.75 });
    m.shadowSide = THREE.DoubleSide;
    m.onBeforeCompile = s => {
      s.vertexShader = patch(s.vertexShader, [['#include <common>', '#include <common>\nattribute vec3 strand; varying vec3 vStrand;'], ['#include <skinnormal_vertex>', `#include <skinnormal_vertex>
        vec3 along = strand;
        #ifdef USE_SKINNING
          along = ( skinMatrix * vec4( along, 0.0 ) ).xyz;
        #endif
        vStrand = normalMatrix * along;`]]);
      s.uniforms.uTint = { value: new THREE.Color(tint) };
      s.fragmentShader = patch(s.fragmentShader, [
        ['#include <common>', '#include <common>\nuniform vec3 uTint; varying vec3 vStrand; vec3 strandDir = vec3( 0.0, 1.0, 0.0 ); float strandShift = 0.0;'],
        // edges fade over about a pixel instead of being cut off
        ['#include <alphatest_fragment>', 'float aw = max( fwidth( diffuseColor.a ), 0.04 ); diffuseColor.a = clamp( ( diffuseColor.a - 0.34 ) / aw + 0.5, 0.0, 1.0 ); if ( diffuseColor.a < 0.03 ) discard;'],
        ['#include <opaque_fragment>', 'gl_FragColor = vec4( outgoingLight, diffuseColor.a );'],
        ['#include <normal_fragment_maps>', `
          strandDir = normalize( vStrand + vec3( 1e-5 ) ); strandShift = texture2D( map, vMapUv * vec2( 1.0, 0.35 ) ).r - 0.5;
          if ( ! gl_FrontFacing ) normal = - normal; // cards are lit by the head's shape, whichever side is seen
        `],
        // hair lets some light through, so its shaded side is never black and its own shadows stay soft
        ['#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse *= 1.7;'],
        ['#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace('? getShadow( directionalShadowMap[ i ]', '? 0.45 + 0.55 * getShadow( directionalShadowMap[ i ]')],
        ['#include <lights_physical_pars_fragment>', THREE.ShaderChunk.lights_physical_pars_fragment
          .replace('reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );', `
            vec3 hv = normalize( directLight.direction + geometryViewDir ); float lit = smoothstep( - 0.15, 0.55, dot( geometryNormal, directLight.direction ) );
            float t1 = dot( normalize( strandDir + geometryNormal * ( 0.05 + strandShift * 0.22 ) ), hv ), t2 = dot( normalize( strandDir - geometryNormal * ( 0.16 - strandShift * 0.30 ) ), hv );
            reflectedLight.directSpecular += directLight.color * lit * ( vec3( 0.045 ) * pow( max( 0.0, 1.0 - t1 * t1 ), 90.0 ) + uTint * 0.050 * pow( max( 0.0, 1.0 - t2 * t2 ), 22.0 ) );`)
          .replace('reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );', `
            float hl = clamp( ( dot( geometryNormal, directLight.direction ) + 0.35 ) / 1.35, 0.0, 1.0 ); reflectedLight.directDiffuse += hl * directLight.color * BRDF_Lambert( material.diffuseColor );`)]
      ]);
    };
    m.customProgramCacheKey = () => 'hair';
    return m;
  }

  // Tools for growing one head of hair.
  function hairKit(f, seed) {
    const R = rng(seed), T = new Float64Array(7), get = table(f.F.skull), locks = [], tmp = v3();
    const jit = a => (R() - 0.5) * 2 * a;
    // How far outside the skull a point is (1 = on it), measured on the ring at its height. Below the ears the hair keeps the width it had.
    function push(p, lift, low) {
      const y = Math.max(p.y, low === undefined ? -1.5 : low); get(-Math.min(y, 11.05), T);
      if (p.y > 11.05 + lift) return;
      const top = p.y > 8 ? Math.sqrt(Math.max(0, 1 - Math.pow(clamp((p.y - lift * 0.5) / (11.15 + lift), 0, 1), 6))) : 1;
      const W = T[1] * 1.0 + lift * top, D = (p.z > T[4] ? T[2] : T[3]) + lift * top, dx = p.x / W, dz = (p.z - T[4]) / D, r = Math.hypot(dx, dz);
      if (r < 1 && r > 1e-4) { if (p.y > 9.4 && r < 0.75) p.y += (1 - r) * 0.8; else { p.x /= r; p.z = T[4] + (p.z - T[4]) / r; } }
    }
    const root = (deg, Y, lift) => { const p = f.base(deg * RAD, Y, v3()), n = v3(p.x, Y > 5 ? (Y - 1) * 0.75 : 0, p.z + 1.2).normalize(); return p.addScaledVector(n, lift || 0.3); };
    // o: at (V3), dir (V3), len, stiff (0..1 keeps its direction), grav, lift, side (steady sideways push), curl (pull inwards near the tip), n
    function grow(o) {
      const n = o.n || 9, p = o.at.clone(), d = o.dir.clone().normalize(), pts = [p.clone()], ds = o.len / n;
      for (let k = 1; k <= n; k++) {
        const t = k / n; d.multiplyScalar(o.stiff === undefined ? 1.4 : o.stiff); d.y -= o.grav === undefined ? 1 : o.grav; if (o.side) d.addScaledVector(o.side, 1 - t * 0.6);
        if (o.curl) { const c = o.curl * smooth(0.45, 1, t); d.x -= Math.sign(p.x) * c; d.z -= (p.z + 1.5) / 8 * c; }
        d.normalize(); p.addScaledVector(d, ds); let up = lerp(0.35, o.lift === undefined ? 0.9 : o.lift, Math.min(1, t * 3)); if (kit.band) up = Math.min(up, lerp(1.40, 0.60 + up * 0.10 + 0.35 * smooth(7.6, 9.2, p.y), smooth(0.8, 4.6, p.y))); push(p, up, o.low);
        d.copy(p).sub(pts[k - 1]).normalize(); p.copy(pts[k - 1]).addScaledVector(d, ds); pts.push(p.clone());
      }
      return pts;
    }
    const add = (pts, o) => { locks.push(Object.assign({ pts, w: 1.5, tip: 0.35, tone: 0.85 + R() * 0.3, slot: Math.floor(R() * SLOTS), bulge: 0.16 }, o)); };
    // The point where a ray from the middle of the head leaves the skull, moved out by lift.
    const mid = v3(0, 0.5, -1.2);
    function skull(dir, lift) {
      const d = v3().copy(dir).normalize(); let lo = 2, hi = 14;
      for (let k = 0; k < 22; k++) { const r = (lo + hi) / 2, x = d.x * r, y = mid.y + d.y * r, z = mid.z + d.z * r; let inside = y < 11.1; if (inside) { get(-Math.max(y, -9), T); inside = Math.hypot(x / T[1], (z - T[4]) / (z > T[4] ? T[2] : T[3])) < 1; } if (inside) lo = r; else hi = r; }
      return d.multiplyScalar(lo + (lift || 0)).add(mid);
    }
    // A strand through waypoints [angle from the nose, height, distance from the skull]. Below the cheekbones it hangs straight down.
    function trace(way, n) {
      const A = way.map(q => q[0]), Y = way.map(q => q[1]), L = way.map(q => q[2]), last = way.length - 1, pts = [], p = v3();
      for (let k = 0; k <= n; k++) { const t = k / n * last, y = cr(Y, t), l = cr(L, t); f.base(cr(A, t) * RAD, clamp(y, -1.5, 10.8), p); const m = v3(p.x, y > 5 ? (y - 1) * 0.75 : 0, p.z + 1.2).normalize(); p.addScaledVector(m, l); if (y < -1.5) p.y = y; pts.push(p.clone()); }
      return pts;
    }
    // strands: neighbouring lists of points, all the same length. u = where to start in the strand picture. tone = brightness.
    // fade = how much of the strand's picture is the frayed tip (1 = no fraying). roots = how dark the first part is. gather = strands draw together at the tip.
    const sheets = [], sheet = (strands, o) => { sheets.push(Object.assign({ strands, tone: 1, u: 0, fade: 0.5, roots: 0.30, gather: 0, seed: R() * 9 }, o)); };
    const kit = { R, jit, root, grow, add, locks, push, tmp, band: 0, skull, trace, sheet, sheets }; return kit;
  }

  // Turns locks into cards. toBody maps centimetres to body space. weight(p, lock, t) gives bones.
  function buildLocks(B, locks, toBody, weight, colour) {
    const T = v3(), N = v3(), S = v3(), q = v3(), c = new THREE.Color();
    for (const l of locks) {
      const n = l.pts.length - 1, p = [], nn = [], uv = [], i = [], w = [], cc = [], st = [];
      for (let k = 0; k <= n; k++) {
        const a = l.pts[Math.max(0, k - 1)], b = l.pts[Math.min(n, k + 1)], o = l.pts[k], t = k / n;
        T.copy(b).sub(a).normalize(); if (l.out) N.copy(l.out); else N.set(o.x - (l.cx || 0), Math.max(-2, (o.y - 2) * 0.55), o.z + 1.2 - (l.cz || 0));
        S.crossVectors(T, N).normalize(); N.crossVectors(S, T).normalize(); if (l.roll) { q.copy(S); S.multiplyScalar(Math.cos(l.roll)).addScaledVector(N, Math.sin(l.roll)); N.crossVectors(S, T).normalize(); }
        const wd = l.w * lerp(l.base === undefined ? 0.75 : l.base, 1, smooth(0, 0.25, t)) * lerp(1, l.tip, smooth(0.5, 1, t)), ww = weight(o, l, t), v = lerp(l.v0 || 0.02, l.w < 1.1 ? 0.88 : 0.97, t);
        colour(l, t, o, c);
        for (const s of [-1, 0, 1]) {
          q.copy(o).addScaledVector(S, s * wd / 2).addScaledVector(N, (1 - s * s) * wd * l.bulge); toBody(q); p.push(q.x, q.y, q.z);
          q.copy(N).addScaledVector(S, s * 0.55).normalize(); nn.push(q.x, q.y, q.z);
          uv.push((l.slot + lerp(0.04, 0.96, (s + 1) / 2)) / SLOTS, v); w.push(ww); cc.push(c.clone()); st.push(T.x, T.y, T.z);
        }
        if (k) for (let s = 0; s < 2; s++) { const b1 = k * 3 + s, b0 = b1 - 3; i.push(b0, b0 + 1, b1, b0 + 1, b1 + 1, b1); }
      }
      B.add({ p, n: nn, uv, i, w, c: cc, t: st }, {});
    }
  }
  // Turns a sheet into one smooth surface. Same callbacks as buildLocks.
  function buildSheet(B, s, toBody, weight, colour) {
    const nS = s.strands.length, n = s.strands[0].length - 1, G = s.strands.map(l => l.map(p => p.clone())), p = [], nn = [], uv = [], i = [], w = [], cc = [], st = [], a = v3(), b = v3(), N = v3(), q = v3(), mid = v3(0, 1, -1.2), c = new THREE.Color(), U = [0], TILE = 11;
    if (s.gather) for (let k = 0; k <= n; k++) { a.set(0, 0, 0); for (const l of G) a.add(l[k]); a.divideScalar(nS); for (const l of G) l[k].lerp(a, s.gather * smooth(0.45, 1, k / n)); }
    for (let r = 1; r < nS; r++) { let m = 0; for (let k = 0; k <= n; k += 2) m = Math.max(m, s.strands[r][k].distanceTo(s.strands[r - 1][k])); U.push(U[r - 1] + m / TILE); }
    for (let r = 0; r < nS; r++) for (let k = 0; k <= n; k++) {
      const o = G[r][k], t = k / n; a.copy(G[r][Math.min(n, k + 1)]).sub(G[r][Math.max(0, k - 1)]); b.copy(G[Math.min(nS - 1, r + 1)][k]).sub(G[Math.max(0, r - 1)][k]);
      N.crossVectors(a, b); if (N.lengthSq() < 1e-8) N.copy(o).sub(mid); N.normalize(); q.copy(o).sub(mid); q.y *= 0.4; if (N.dot(q) < 0) N.negate(); q.normalize(); N.lerp(q, 0.35).normalize(); // steadied by the round shape of the head
      nn.push(N.x, N.y, N.z); w.push(weight(o, s, t)); colour(s, t, o, c, r / (nS - 1)); cc.push(c.clone()); a.normalize(); st.push(a.x, a.y, a.z);
      uv.push(s.u * 0.37 + U[r], lerp(0.02, s.fade >= 1 ? 0.48 : 0.99, Math.pow(t, s.fade >= 1 ? 1 : lerp(0.85, 1.5, 1 - s.fade)))); q.copy(o); toBody(q); p.push(q.x, q.y, q.z);
      if (r && k) { const y = r * (n + 1) + k, x = y - n - 1; i.push(x - 1, x, y - 1, x, y, y - 1); }
    }
    B.add({ p, n: nn, uv, i, w, c: cc, t: st }, {});
  }
  // Close-fitting layer under the locks, so no skin shows through. line(deg) = hairline height for an angle from the nose.
  function buildCap(B, f, toBody, o) {
    const p = [], nn = [], uv = [], i = [], cc = [], st = [], nA = 72, nR = 22, q = v3(), c = new THREE.Color(), col = new THREE.Color(o.color);
    for (let r = 0; r <= nR; r++) for (let k = 0; k <= nA; k++) {
      const a = k / nA * TAU - Math.PI, low = o.line(Math.abs(a) / RAD, a), t = r / nR, Y = lerp(11.12, low, Math.pow(t, 0.85)); f.base(a, Y, q);
      const n = v3(q.x, Y > 5 ? (Y - 1) * 0.75 : 0, q.z + 1.2).normalize(), l = o.lift(Math.abs(a) / RAD, Y) * smooth(1.02, 0.80, t) + 0.02; q.addScaledVector(n, l); toBody(q); p.push(q.x, q.y, q.z); nn.push(n.x, n.y, n.z);
      uv.push(k / nA * 5, lerp(0.05, o.edge || 0.97, Math.pow(t, o.edgeAt || 7))); c.copy(col).multiplyScalar(lerp(1, 0.8, t)); cc.push(c.clone()); st.push(Math.sin(a) * n.y, -Math.hypot(n.x, n.z), Math.cos(a) * n.y);
      if (r && k) { const b = r * (nA + 1) + k, d = b - nA - 1; i.push(d - 1, b - 1, d, d, b - 1, b); }
    }
    B.add({ p, n: nn, uv, i, c: cc, t: st }, { w: 'head' });
  }

  // ---- the three styles. grow() adds sheets and a few loose locks, and lists where the springy chains hang ----
  // A sheet is a row of neighbouring strands joined into one smooth surface, laid over a dark close-fitting cap.
  const wob = (k, s) => 0.5 * Math.sin(k * 7.3 + s) + 0.3 * Math.sin(k * 17.1 + s * 2.3) + 0.2 * Math.sin(k * 41.7 + s * 4.1); // smooth variation from strand to strand, -1..1
  const HAIR = {
    // Collarbone length, layered, parted a little to one side, with a long fringe swept to the sides.
    hana: {
      color: '#744a34', dark: '#482a1c', tint: '#b07c58',
      chains: [[52, 0], [-52, 0], [84, 0], [-84, 0], [122, 0], [-122, 0], [160, 0], [-160, 0]].map(c => ({ deg: c[0], y: [0.5, -5.5, -11, -16.5], r: 8.0 })),
      line: d => d < 34 ? lerp(6.5, 6.0, d / 34) : d < 64 ? lerp(6.0, 2.4, smooth(34, 64, d)) : d < 84 ? lerp(2.4, -1.8, smooth(64, 80, d)) : lerp(-1.8, -9.5, smooth(84, 130, d)),
      lift: () => 0.30,
      grow(k) {
        const { R, jit, grow, add, sheet, skull, trace } = k, part = 1.3;
        // from the parting line, over the side of the head and down. t = 0 at the forehead, 1 at the crown
        const fall = (s, t, o) => {
          const z = lerp(o.z0, -7.6, t), at = skull(v3((part * (1 - t * 0.8) + s * 0.10) , 9.5, z + 1.2), 0.30), back = smooth(0.42, 1, t), front = 1 - smooth(0, 0.35, t);
          return grow({ at, dir: v3(s * lerp(1.25, 0.24, back), 0.30 * (1 - back) + 0.10, lerp(0.05, -1.05, back) - 0.30 * front), len: o.len + o.vary * wob(t, o.seed + s) - 3.0 * back, stiff: 2.1, grav: 0.78, lift: o.lift + 0.10 * wob(t * 1.7, o.seed), side: v3(s * 0.16 * front, 0, -0.34 * front), curl: o.curl, low: -2.5, n: 16 });
        };
        const row = (n, fn) => { const l = []; for (let q = 0; q < n; q++) l.push(fn(q / (n - 1))); return l; };
        // under layer round the back and sides, so the ends look thick
        sheet(row(44, t => { const a = lerp(62, 298, t); return grow({ at: skull(v3(Math.sin(a * RAD) * 8, 3.5, Math.cos(a * RAD) * 8), 0.25), dir: v3(Math.sin(a * RAD) * 0.4, -1, Math.cos(a * RAD) * 0.4), len: 19.0 + 1.2 * wob(t, 3), stiff: 1.4, grav: 0.9, lift: 0.55, curl: 0.30, low: -2.5, n: 14 }); }), { tone: 0.66, u: 1 });
        for (const s of [1, -1]) {
          sheet(row(30, t => fall(s, t, { z0: 6.2, len: 26.5, vary: 0.9, lift: 0.85, curl: 0.42, seed: 1 })), { tone: 0.86, u: 3 + s });
          sheet(row(26, t => fall(s, lerp(0.06, 1, t), { z0: 6.4, len: 22.0, vary: 1.3, lift: 1.18, curl: 0.55, seed: 5 })), { tone: 1.0, u: 7 + s });
          sheet(row(20, t => fall(s, lerp(0.12, 0.95, t), { z0: 6.4, len: 17.0, vary: 1.7, lift: 1.42, curl: 0.60, seed: 8 })), { tone: 1.08, u: 11 + s, fade: 0.36 });
        }
        // fringe: lifts off the parting, sweeps across the brow and falls past the cheekbone
        const blend = (a, b, t) => a.map((q, i) => q.map((v, j) => lerp(v, b[i][j], t))), flip = (way, s) => way.map(q => [q[0] * s, q[1], q[2]]);
        const sweep = (s, a, b, n, o) => sheet(row(n, t => trace(blend(a, b, t).map((q, i, l) => [q[0] + 1.6 * wob(t, 3 + s) * i / l.length, q[1] + 0.35 * wob(t * 1.4, 6 + s) * i / l.length, q[2] + 0.07 * wob(t * 2, s)]), 20)), Object.assign({ tone: 1.06, u: 15 + s * 3, fade: 0.46 }, o));
        sweep(-1, [[9, 7.2, 0.4], [-8, 6.9, 1.35], [-24, 5.0, 1.6], [-41, 2.4, 1.5], [-57, -1.0, 1.25], [-66, -5.0, 1.0], [-68, -8.6, 0.7]], [[9, 9.0, 0.5], [-22, 8.6, 1.4], [-50, 6.2, 1.6], [-68, 2.4, 1.5], [-77, -2.5, 1.3], [-80, -8, 1.1], [-80, -13.0, 0.8]], 26);
        sweep(1, [[10, 7.2, 0.4], [19, 6.7, 1.3], [32, 4.9, 1.5], [46, 2.3, 1.45], [59, -1.0, 1.2], [67, -4.8, 1.0], [69, -8.2, 0.7]], [[10, 9.0, 0.5], [32, 8.5, 1.4], [54, 6.0, 1.6], [70, 2.2, 1.5], [78, -2.5, 1.3], [81, -8, 1.1], [81, -13.0, 0.8]], 22);
        // light fringe over the brow
        sheet(row(24, t => { const d = lerp(-34, 33, t), e = Math.abs(t - 0.5) * 2; return trace([[9 + d * 0.12, 8.0, 0.4], [6 + d * 0.45, 7.3, 1.15], [3 + d * 0.8, 5.6, 1.45], [d, 3.9, 1.40], [d * 1.10, lerp(2.3, 1.2, e * e) + 0.45 * wob(t * 2, 4), 1.15]], 14); }), { tone: 1.02, u: 2.4, fade: 0.80 });
        for (let q = 0; q < 22; q++) { const s = q % 2 ? 1 : -1, t = R(), p = fall(s, lerp(0.02, 0.98, t), { z0: 6.4, len: lerp(15, 27, R()), vary: 0, lift: 1.45 + R() * 0.3, curl: 0.3 + jit(0.3), seed: q }); add(p, { w: 0.55, tip: 0.10, tone: 1.0 + R() * 0.2, v0: 0.1 }); } // loose hairs
      }
    },
    // Long, drawn back smoothly to a low ponytail, with two long strands and a light fringe at the front.
    mika: {
      color: '#263a66', dark: '#1a2747', tint: '#7b97cc', tie: [0, -4.4, -10.2],
      chains: [[50, 0], [-50, 0]].map(c => ({ deg: c[0], y: [1.0, -4, -8.5, -13], r: 7.6 })),
      line: d => d < 34 ? lerp(6.5, 5.9, d / 34) : d < 62 ? lerp(5.9, 2.2, smooth(34, 62, d)) : d < 82 ? lerp(2.2, -1.2, smooth(62, 78, d)) : lerp(-1.2, -9.2, smooth(82, 126, d)),
      lift: () => 0.22,
      grow(k) {
        const { R, jit, root, add, sheet, skull, trace } = k, tie = v3(...this.tie), C = v3(0, 0.5, -1.2), T = tie.clone().sub(C).normalize(), row = (n, fn) => { const l = []; for (let q = 0; q < n; q++) l.push(fn(q / (n - 1), q)); return l; };
        // from the hairline back to the tie, sliding over the skull. deg = where on the hairline it starts
        const comb = (deg, lift, seed, from) => {
          const d = Math.abs(deg), a = root(deg, this.line(d) + 0.15 + (from || 0), 0.1), A = a.clone().sub(C).normalize(), up = 1 - smooth(20, 105, d), M = v3(Math.sin(deg * RAD) * lerp(0.75, 0.15, smooth(90, 170, d)), lerp(0.02, 1.55, up), -0.12).normalize(), pts = [], n = 18;
          for (let q = 0; q <= n; q++) {
            const t = q / n, e = 1 - t, v = A.clone().multiplyScalar(e * e).addScaledVector(M, 2 * e * t * lerp(0.75, 1.35, up)).addScaledVector(T, t * t), p = skull(v, lerp(0.10, lift, smooth(0, 0.22, t)) * lerp(1, 0.55, smooth(0.6, 1, t)) + 0.022 * wob(deg / 40, seed) * bump(0, 1, t));
            pts.push(p.lerp(v3(tie.x + p.x * 0.10, tie.y + (p.y - tie.y) * 0.12, tie.z + 0.6), smooth(0.78, 1, t)));
          }
          return pts;
        };
        sheet(row(84, t => comb(lerp(-179, 179, t), 0.72, 1)), { tone: 0.94, u: 1, fade: 1, roots: 0.10 });
        sheet(row(34, t => comb(lerp(-74, 74, t), 1.02, 4, 0.5)), { tone: 1.06, u: 6, fade: 1, roots: 0.10 });
        // fringe parted in the middle, then the two long strands
        const blend = (a, b, t) => a.map((q, i) => q.map((v, j) => lerp(v, b[i][j], t)));
        for (const s of [1, -1]) {
          const lock = (a, b, n, o) => sheet(row(n, t => trace(blend(a, b, t).map((q, i, l) => [s * q[0] + 1.5 * wob(t, o.u) * i / l.length, q[1] + 0.35 * wob(t * 1.4, o.u + 2) * i / l.length, q[2] + 0.06 * wob(t * 2, o.u)]), 20)), Object.assign({ tone: 1.06, fade: 0.44 }, o));
          lock([[1, 7.6, 0.5], [22, 7.6, 1.15], [46, 5.4, 1.4], [62, 1.6, 1.35], [69, -3.0, 1.2], [71, -8.0, 1.0], [70, -13.0, 0.7]], [[1, 8.6, 0.6], [30, 8.4, 1.2], [58, 5.8, 1.45], [71, 1.4, 1.4], [76, -3.4, 1.25], [77, -8.6, 1.0], [75, -14.0, 0.6]], 10, { u: 9 + s, gather: 0.50 });
          lock([[1, 7.0, 0.4], [9, 6.7, 1.0], [20, 5.0, 1.25], [32, 2.9, 1.2], [44, 0.6, 1.0], [52, -1.8, 0.75]], [[1, 8.2, 0.5], [19, 7.7, 1.15], [38, 5.8, 1.4], [51, 3.0, 1.35], [60, -0.2, 1.1], [65, -3.6, 0.85]], 14, { u: 13 + s, gather: 0.12, fade: 0.52 });
        }
        for (let q = 0; q < 14; q++) add(comb(jit(80), 1.15 + R() * 0.12, q, 0.6), { w: 0.5, tip: 0.5, tone: 1.0 + R() * 0.2, base: 0.4 });
      },
      // The tail itself: cards wrapped round a springy chain.
      tail(k, len) {
        const { R, jit, add } = k, [tx, ty, tz] = this.tie, path = t => v3(tx, ty - 0.6 - len * t, tz - 1.3 * Math.sin(Math.min(1, t * 6) * Math.PI / 2) - 0.6 * Math.sin(t * Math.PI));
        for (let q = 0; q < 64; q++) {
          const a = q / 64 * TAU * 5 + jit(0.3), layer = q < 26 ? 0.45 : 1, end = lerp(0.80, 1, R()) * (q < 26 ? 0.95 : 1), n = 13, pts = [], tw = jit(0.5);
          for (let s = 0; s <= n; s++) { const t = s / n * end, r = layer * (lerp(0.7, 2.35, smooth(0, 0.22, t)) * (1 - 0.72 * smooth(0.45, 1, t))), b = a + tw * t, p = path(t); p.x += Math.cos(b) * r * 1.12; p.z += Math.sin(b) * r * 0.82; pts.push(p); }
          add(pts, { w: 1.7, tip: 0.3, tone: (q < 26 ? 0.68 : 0.92) + R() * 0.24, out: v3(Math.cos(a), 0.05, Math.sin(a)), tail: true });
        }
        return path;
      }
    },
    // Short tapered sides, longer on top, swept up and back to one side.
    kaito: {
      color: '#3d2c23', dark: '#33251d', tint: '#5e4130', chains: [],
      line: d => d < 30 ? lerp(6.3, 6.4, d / 30) : d < 56 ? lerp(6.4, 4.0, smooth(30, 56, d)) : d < 80 ? lerp(4.0, -1.6, smooth(60, 78, d)) : lerp(-1.6, -9.8, smooth(84, 122, d)),
      lift: (d, y) => lerp(0.05, 0.40, smooth(2, 7.5, y)),
      grow(k) {
        const { R, jit, grow, add, sheet, skull, root } = k, row = (n, fn) => { const l = []; for (let q = 0; q < n; q++) l.push(fn(q / (n - 1))); return l; };
        // sides and back: close to the skull, thinning out towards the hairline
        for (const [top, lift, seed] of [[3.2, 0.16, 1], [6.8, 0.42, 4]]) sheet(row(64, t => {
          const a = top > 5 ? lerp(40, 320, t) : lerp(70, 290, t), d = a > 180 ? 360 - a : a, y0 = top, y1 = Math.min(y0 - 1.5, this.line(d) - 0.7 + 0.35 * wob(t * 3, seed)), pts = [], drift = (a > 180 ? 1 : -1) * -9;
          for (let q = 0; q <= 8; q++) { const u = q / 8; pts.push(root(a + drift * u, lerp(y0, lerp(y0, y1, top > 5 ? 0.62 : 1), u), lerp(lift, top > 5 ? 0.20 : 0.05, u))); } return pts;
        }), { tone: 0.92, u: seed, fade: top > 5 ? 0.55 : 0.42, roots: 0.05 });
        // the top, in overlapping rows from the crown forwards
        const N = 11;
        for (let r = 0; r < N; r++) {
          const f = r / (N - 1), z = lerp(-7.4, 7.9, Math.pow(f, 0.9)), wide = lerp(5.4, 6.0, Math.sin(f * Math.PI)) - 1.0 * smooth(0.7, 1, f), up = smooth(0.35, 1, f);
          sheet(row(20, t => {
            const x = lerp(-1, 1, t) * wide, at = skull(v3(x, lerp(8.8, 6.9, smooth(0.78, 1, f)) - Math.abs(x) * 0.10, z + 1.2 - 0.05 * x * x), 0.20), edge = Math.abs(lerp(-1, 1, t));
            return grow({ at, dir: v3(-0.55 + x * 0.13, lerp(0.55, 1.9, up), lerp(-1.0, 0.25, up)), len: lerp(5.0, 7.2, up) * (1 - 0.28 * edge * edge) + 0.55 * wob(t + r * 0.37, r * 1.7), stiff: 1.75, grav: 0.24, lift: lerp(0.75, 1.75, up) * (1 - 0.35 * edge) + 0.18 * wob(t * 1.6, r), side: v3(-0.24, 0, lerp(-0.35, -0.98, up)), n: 9 });
          }), { tone: 0.84 + 0.06 * (r % 3) + 0.10 * f, u: r * 2.3, fade: 0.40, roots: 0.42 });
        }
        for (let q = 0; q < 40; q++) { const x = jit(4.4), z = lerp(-3, 7, R()), at = skull(v3(x, 8.8, z + 1.2), 0.3), up = smooth(-2, 6, z); add(grow({ at, dir: v3(-0.5 + x * 0.12 + jit(0.3), lerp(0.7, 1.9, up), lerp(-0.9, 0.2, up)), len: lerp(4.5, 7.4, up) + jit(0.6), stiff: 1.7, grav: 0.2, lift: lerp(0.9, 1.9, up), side: v3(-0.24, 0, lerp(-0.4, -0.95, up)), n: 7 }), { w: 0.65, tip: 0.08, tone: 0.95 + R() * 0.35, base: 0.3, v0: 0.3 }); }
      }
    }
  };

  // ---------------------------------------------------------------------------------------------
  // Skeleton. Every bone sits directly under `root`; the solver writes it in body space. Besides the main bones there are
  // half-way helpers at the shoulders (cl), elbows (el), hips (hp) and knees (kn), and one that shares out forearm twist (tw).
  // ---------------------------------------------------------------------------------------------
  // -Y of a limb bone runs along the limb, Z leans towards the pole (where the elbow or knee points).
  const _lx = new V3(), _ly = new V3(), _lz = new V3(), _lm = new THREE.Matrix4();
  function limbBasis(dir, pole, out) {
    _ly.copy(dir).negate(); _lz.copy(pole).addScaledVector(_ly, -pole.dot(_ly));
    if (_lz.lengthSq() < 1e-6) _lz.set(0, 0, 1).addScaledVector(_ly, -_ly.z);
    _lz.normalize(); _lx.crossVectors(_ly, _lz);
    return out.setFromRotationMatrix(_lm.makeBasis(_lx, _ly, _lz));
  }

  // Hands. Space: grip axis = y (butt end up), wrist towards +z, back of the hand on k * x. Metres at hand size 1.
  function handShape(k, open, left) {
    const F = [], P = [], nails = [], joints = [], Y = [-0.0300, -0.0102, 0.0094, 0.0280], X = open ? 0.022 : 0.0305, thin = [1, 1.03, 0.98, 0.86].map(v => v * (open ? 1.07 : 1)), reach = open ? 0.90 : 1;
    for (let j = 0; j < 4; j++) {
      const y = Y[j], q = thin[j], z0 = [-0.001, -0.006, -0.003, 0.004][j], f = open ? 1.10 : 1;
      const a = [k * X, y, z0], b = open ? [k * 0.0125, y * 1.12, z0 - 0.039 * q * reach] : [k * 0.0060, y + 0.001, -0.0352 * lerp(1, q, 0.5)], c = open ? [k * -0.0055, y * 1.14, z0 - 0.057 * q * reach] : [k * -0.0210, y + 0.002, -0.0180], d = open ? [k * -0.0215, y * 1.10, z0 - 0.067 * q * reach] : [k * -0.0212, y + 0.0025, 0.0030];
      const s1 = cone(a, b, 0.0100 * q, 0.0089 * q), s2 = cone(b, c, 0.0088 * q, 0.0080 * q), s3 = cone(c, d, 0.0080 * q, 0.0070 * q), kn = egg(a[0] + k * 0.002, a[1], a[2] - 0.001, 0.0118 * q, 0.0104 * q, 0.0118 * q), pip = egg(b[0], b[1], b[2], 0.0098 * q, 0.0096 * q, 0.0098 * q);
      joints.push(a, b, c);
      F.push((x, yy, z) => smin(smin(smin(s1(x, yy, z), kn(x, yy, z), 0.006), smin(s2(x, yy, z), pip(x, yy, z), 0.003), 0.003), s3(x, yy, z), 0.0025));
      P.push(cone([k * lerp(0.0125, X, 0.12), y * 0.62, 0.064], [k * (X - 0.002), y, z0 + 0.004], 0.0125, 0.0112));
      const nx = open ? k * 0.45 : -k * 0.98, nz = open ? -0.35 : -0.15; nails.push([d, [d[0] - c[0], d[1] - c[1], d[2] - c[2]], [nx, 0, nz], 0.0070 * q]);
    }
    const T = open ? [[k * 0.007, -0.018, 0.052], [k * -0.010, -0.037, 0.031], [k * -0.0210, -0.044, 0.004], [k * -0.0290, -0.040, -0.022]]
      : left ? [[k * 0.010, -0.014, 0.052], [k * 0.002, -0.034, 0.035], [k * -0.003, -0.056, 0.0245], [k * -0.002, -0.078, 0.0222]]
        : [[k * 0.010, -0.014, 0.052], [k * -0.002, -0.032, 0.035], [k * -0.0130, -0.051, 0.0220], [k * -0.0195, -0.068, 0.0115]];
    const t1 = cone(T[0], T[1], 0.0150, 0.0128), t2 = cone(T[1], T[2], 0.0122, 0.0102), t3 = cone(T[2], T[3], 0.0104, 0.0088);
    nails.push([T[3], [T[3][0] - T[2][0], T[3][1] - T[2][1], T[3][2] - T[2][2]], open ? [k * -0.55, -0.75, 0.1] : left ? [0, 0, 1] : [-k * 0.75, 0, 0.7], 0.0086]);
    const heel = egg(k * 0.010, 0.020, 0.044, 0.0150, 0.0165, 0.0250), ball0 = egg(k * 0.007, -0.016, 0.040, 0.0150, 0.0180, 0.0230), wrist = cone([k * 0.012, 0, 0.066], [k * 0.012, 0, 0.095], 0.0190, 0.0190);
    const f = (x, y, z) => {
      let p = smin(smin(P[0](x, y, z), P[1](x, y, z), 0.010), smin(P[2](x, y, z), P[3](x, y, z), 0.010), 0.010);
      p = smin(smin(p, heel(x, y, z), 0.012), ball0(x, y, z), 0.012); p = smin(p, wrist(x, y, z), 0.016);
      let g = Math.min(F[0](x, y, z), F[3](x, y, z)); g = smin(g, F[1](x, y, z), 0.0010); g = smin(g, F[2](x, y, z), 0.0010);
      const th = smin(t1(x, y, z), smin(t2(x, y, z), t3(x, y, z), 0.004), 0.008);
      return smin(smin(p, g, 0.0055), th, 0.006);
    };
    return { f, nails, joints };
  }

  // ---------------------------------------------------------------------------------------------
  function buildModel(D) {
    const yW = D.hip + D.s1, yC = yW + D.s2, yS = yC + D.s3, yN = yS + D.s4, yH = yN + D.s5, yK = yH + D.hc, yJ = yS - D.sd; // yK = middle of the skull, yJ = shoulder joint
    const bones = [], ids = {}, bind = {};
    const addBone = (name, p, q) => { ids[name] = bones.length; bones.push(name); bind[name] = { p: p.clone(), q: q ? q.clone() : new Quat() }; };
    addBone('pelvis', v3(0, D.hip, 0)); addBone('spine', v3(0, yW, 0)); addBone('chest', v3(0, yC, 0)); addBone('neck', v3(0, yN, 0)); addBone('head', v3(0, yH, 0));
    const arm = {}, leg = {}, limbQ = new Quat(), hq = new Quat(), m = new THREE.Matrix4();
    for (const s of ['L', 'R']) {
      const k = s === 'L' ? 1 : -1, sh = v3(k * D.sw, yJ, 0), dir = v3(k * 0.54, -0.842, 0).normalize(), el = sh.clone().addScaledVector(dir, D.ua), wr = el.clone().addScaledVector(dir, D.fa);
      limbBasis(dir, v3(0, 0, -1), limbQ);
      addBone('cl' + s, sh); addBone('ua' + s, sh, limbQ); addBone('el' + s, el, limbQ); addBone('fa' + s, el, limbQ); addBone('tw' + s, el, limbQ);
      // hand: wrist end towards the elbow, thumb forward, palm to the body
      const hz = dir.clone().negate(), hy = v3(0, 0, -1), hx = v3().crossVectors(hy, hz), c = wr.clone().addScaledVector(dir, D.hd).addScaledVector(hx, -k * 0.012 * D.hand);
      hq.setFromRotationMatrix(m.makeBasis(hx, hy, hz)); addBone('ha' + s, c, hq);
      arm[s] = { k, sh, dir, el, wr, hx, toHand: new THREE.Matrix4().compose(c, hq, v3(D.hand, D.hand, D.hand)).invert(), fromHand: new THREE.Matrix4().compose(c, hq, v3(D.hand, D.hand, D.hand)) };
      const hip = v3(k * D.hipW, D.hip, 0), ld = v3(k * 0.045, -1, 0).normalize(), kn = hip.clone().addScaledVector(ld, D.thigh), an = kn.clone().addScaledVector(ld, D.shin);
      limbBasis(ld, v3(0, 0, 1), limbQ); addBone('hp' + s, hip); addBone('th' + s, hip, limbQ); addBone('kn' + s, kn, limbQ); addBone('sh' + s, kn, limbQ); addBone('ft' + s, v3(an.x, D.ank, 0)); addBone('to' + s, v3(an.x, 0.018, 0.115 * D.foot));
      leg[s] = { k, hip, dir: ld, kn, an: v3(an.x, D.ank, 0) };
    }

    const softs = [], chains = [], soft = {};
    // A soft bone follows joint j with a springy delay. f = Hz, z = damping, g = how much shows, max = metres.
    function addSoft(b, j, p, o) { addBone(b, p); soft[b] = p; softs.push(Object.assign({ b, j, p: p.clone().sub(bind[j].p), f: 3, z: 0.2, g: 1, max: 0.03, wind: 0, ax: [1, 1, 1], sq: 0 }, o)); }
    // A chain of springy bones through the given points. behind = never comes further forward than this on the chest.
    // bend = how far (degrees) the first and last links may turn from rest, so a fast move cannot fling a strand up like a spike.
    function addChain(name, j, pts, o) {
      for (let k = 0; k < pts.length - 1; k++) addBone(name + k, pts[k]);
      chains.push(Object.assign({ name, j, pts: pts.map(q => q.clone().sub(bind[j].p)), k0: 60, k1: 20, drag: 2.4, grav: 7, wind: 1.6, r: 0.02, bend: [40, 70] }, o));
    }

    // ---- bone weights by position ----
    const along = (p, o, d) => (p.x - o.x) * d.x + (p.y - o.y) * d.y + (p.z - o.z) * d.z;
    const A = D.ua, F = D.fa, q = v3();
    function armW(x, y, z, s) {
      const a = arm[s], t = along(q.set(x, y, z), a.sh, a.dir), c = 1 - smooth(-0.070, 0.030, t), u = smooth(0.0, 0.105, t), e = smooth(A - 0.055, A + 0.004, t), f = smooth(A - 0.004, A + 0.055, t), w = smooth(A + F * 0.22, A + F * 0.85, t), h = smooth(A + F - 0.020, A + F + 0.018, t);
      return { chest: c, ['cl' + s]: Math.max(0, 1 - c - u), ['ua' + s]: u * (1 - e), ['el' + s]: Math.max(0, e - f), ['fa' + s]: f * (1 - w), ['tw' + s]: f * w * (1 - h), ['ha' + s]: h };
    }
    function torsoW(x, y, z) {
      const a = smooth(D.hip + 0.03, yW + 0.045, y), b = smooth(yW + 0.02, yC + 0.045, y), n = smooth(yS - 0.01, yN + 0.03, y) * (1 - smooth(0.05, 0.11, Math.abs(x))) * 0.6;
      let w = { pelvis: 1 - a, spine: a * (1 - b), chest: b * (1 - n), neck: b * n };
      const s = x > 0 ? 'L' : 'R', r = arm[s], t = along(q.set(x, y, z), r.sh, r.dir), px = x - r.sh.x - r.dir.x * t, py = y - r.sh.y - r.dir.y * t, pz = z - r.sh.z - r.dir.z * t, off = Math.hypot(px, py, pz * 0.8);
      const mm = (1 - smooth(0.055, 0.112, off)) * smooth(-0.075, 0.02, t); if (mm > 0) w = mixW(w, armW(x, y, z, s), mm);
      return w;
    }
    function legW(x, y, z, s) {
      const l = leg[s], t = along(q.set(x, y, z), l.hip, l.dir), T = D.thigh, a = smooth(-0.08, 0.02, t), b = smooth(-0.01, 0.12, t), e = smooth(T - 0.065, T + 0.004, t), f = smooth(T - 0.004, T + 0.065, t), g = smooth(T + D.shin - 0.05, T + D.shin + 0.02, t);
      return { pelvis: 1 - a, ['hp' + s]: Math.max(0, a - b), ['th' + s]: b * (1 - e), ['kn' + s]: Math.max(0, e - f), ['sh' + s]: f * (1 - g), ['ft' + s]: f * g };
    }
    // hips and trousers: pelvis on top, each side following its own leg, shared in the middle
    function hipW(x, y, z) {
      const lo = smooth(D.hip + 0.075, D.hip - 0.05, y); if (lo <= 0) { const a = smooth(D.hip + 0.05, yW + 0.05, y); return { pelvis: 1 - a * 0.8, spine: a * 0.8 }; }
      return mixW('pelvis', mixW(legW(x, y, z, 'R'), legW(x, y, z, 'L'), smooth(-0.035, 0.035, x)), lo);
    }

    const ctx = { D, yW, yC, yS, yN, yH, yK, yJ, arm, leg, bind, soft, addSoft, addChain, armW, torsoW, legW, hipW };
    // ---- springs everyone has: chest, seat, and small ones for the stomach ----
    const fem = D.female, B = {};
    for (const k of [1, -1]) {
      const s = k > 0 ? 'L' : 'R';
      addSoft('ch' + s, 'chest', v3(k * (fem ? 0.064 : 0.082), yC + (fem ? 0.078 : 0.115), fem ? 0.095 : 0.10), fem ? { f: 3.2, z: 0.24, g: 0.75, max: 0.015, ax: [0.6, 1, 0.5] } : { f: 4.4, z: 0.30, g: 0.45, max: 0.007, ax: [0.5, 1, 0.4] });
      addSoft('gl' + s, 'pelvis', v3(k * 0.070, D.hip - 0.02, -0.085), { f: 3.6, z: 0.26, g: 0.5, max: fem ? 0.010 : 0.007, ax: [0.6, 1, 0.4] });
    }
    addSoft('tum', 'spine', v3(0, yW - 0.01, 0.075), { f: 3.8, z: 0.28, g: 0.4, max: 0.006, ax: [0.6, 1, 0.5] });
    ctx.chestSoft = ['chL', 'chR'].map(b => ({ b, c: soft[b], r: fem ? 0.098 : 0.12, k: 0.85 })).concat([{ b: 'tum', c: soft.tum, r: 0.12, k: 0.7 }]);
    ctx.seatSoft = ['glL', 'glR'].map(b => ({ b, c: soft[b], r: 0.105, k: 0.8 }));

    // ---- hair chains ----
    const st = HAIR[D.key], S = D.headH / 22.3, body = p => p.set(p.x * S, yK + p.y * S, D.hz + p.z * S), kit = hairKit(D.face = D.face || makeFace(FACES[D.key]), 21);
    st.chains.forEach((c, i) => {
      const a = c.deg * RAD; addChain('hr' + i + '_', 'head', c.y.map((y, n) => body(v3(Math.sin(a) * c.r * (1 - 0.04 * n), y, -1.2 + Math.cos(a) * c.r * 1.12 * (1 - 0.06 * n)))), { k0: 120, k1: 34, drag: 3.4, grav: 6.5, wind: 2.0, r: 0.010, bend: [18, 34] });
    });
    let tailLinks = 0; st.grow(kit);
    if (st.tail) { const path = st.tail(kit, 40), n = 8, pts = []; for (let k = 0; k <= n; k++) pts.push(body(path(k / n))); addChain('pony', 'head', pts, { k0: 190, k1: 10, drag: 2.4, grav: 8.5, wind: 1.8, r: 0.026, behind: -0.045, bend: [26, 60] }); tailLinks = n; }
    // hair weights depend only on where a point is, so neighbouring locks move together
    const back = v3();
    function hairW(p, l, t) {
      if (l.tail) { const s = clamp(t * (tailLinks), 0, tailLinks - 0.001), i = Math.floor(s), f = s - i; if (s < 0.5) return mixW('head', 'pony0', 0.5 + s); return i >= tailLinks - 1 ? { ['pony' + (tailLinks - 1)]: 1 } : mixW('pony' + Math.max(0, f < 0.5 ? i - 1 : i), 'pony' + (f < 0.5 ? i : i + 1), f < 0.5 ? f + 0.5 : f - 0.5); }
      const y0 = st.chains.length ? st.chains[0].y : null; if (!y0) return 'head';
      const deg = Math.atan2(p.x, p.z + 1.2) / RAD, n = y0.length - 1, h = clamp((y0[0] + 1.5 - p.y) / (y0[0] - y0[n]) * n, 0, n - 0.001); if (h <= 0) return 'head';
      let w = 0; const near = {};
      st.chains.forEach((c, i) => { let d = Math.abs(deg - c.deg); if (d > 180) d = 360 - d; const g = Math.exp(-d * d / 420); if (g > 0.03) { near[i] = g; w += g; } });
      if (w < 0.06) return 'head';
      const out = {}, i = Math.floor(h), f = h - i; let on = Math.min(1, w * 1.6); if (h < 1) on *= h;
      for (const c in near) { const g = near[c] / w * on; out['hr' + c + '_' + i] = (out['hr' + c + '_' + i] || 0) + g * (i ? 1 - f * 0.5 : 1); if (i) { out['hr' + c + '_' + (i - 1)] = g * 0.5 * (1 - f); out['hr' + c + '_' + i] = g * (1 - 0.5 * (1 - f)); } }
      if (on < 1) out.head = 1 - on;
      return out;
    }

    // ---- layers: one mesh per material ----
    const dress = DRESS[D.key]; if (dress.bones) dress.bones(ctx);
    const layer = n => B[n] || (B[n] = makeBuilder(ids)); ctx.layer = layer;
    const tone = FACES[D.key].skin, head = buildHead(D, yK);
    layer('face').add(head.skin, { color: tone }); layer('eye').add(head.eye, { w: 'head' }); // c is already in the part
    layer('lash').add(head.lash, { w: 'head' });
    layer('trim').add(head.teeth, { color: '#cfc8bd', w: 'head' });
    for (const e of head.ears) layer('skin').add(e, { color: tone, w: 'head' });
    buildCap(layer('mane'), D.face, body, { color: st.dark, line: st.line, lift: st.lift, edgeAt: st.edgeAt });
    const c0 = new THREE.Color(st.color), c1 = new THREE.Color(st.dark);
    buildLocks(layer('hair'), kit.locks, body, hairW, (l, t, p, c) => c.copy(c1).lerp(c0, smooth(0.0, 0.35, t)).multiplyScalar(l.tone));
    for (const s of kit.sheets) buildSheet(layer('mane'), s, body, hairW, (l, t, p, c, across) => c.copy(c1).lerp(c0, smooth(-l.roots * 0.6, l.roots, t)).multiplyScalar(l.tone * (1 + 0.07 * wob(across * 1.3, l.seed))));

    // ---- arms and hands ----
    ctx.limb = (o, dir, front, rows, more) => loft(Object.assign({ at: [o.x, o.y, o.z], axis: [dir.x, dir.y, dir.z], out: [front.y * dir.z - front.z * dir.y, front.z * dir.x - front.x * dir.z, front.x * dir.y - front.y * dir.x].map(v => v * Math.sign(dir.x || 1) * -1), front: [front.x, front.y, front.z], rows }, more));
    for (const s of ['L', 'R']) {
      const a = arm[s], k = a.k, fz = v3(0, 0, 1), R = dress.arm, L = A + F;
      const cap = dress.cap || 1, rows = [[-0.035, 0.62 * cap, 0.9, 0.90, 0.92], [0.0, 0.92 * cap, 0.95, 1.0, 1.0], [0.05, 1.05 * lerp(cap, 1, 0.5), 0.98, 1.08, 1.02], [0.12, 0.98, 0.92, 1.0, 0.98], [A * 0.62, 0.86, 0.86, 0.94, 0.92], [A * 0.86, 0.76, 0.76, 0.82, 0.80], [A, 0.75, 0.78, 0.80, 0.80], [A + F * 0.14, 0.80, 0.80, 0.90, 0.82], [A + F * 0.30, 0.76, 0.76, 0.88, 0.80], [A + F * 0.6, 0.60, 0.60, 0.72, 0.68], [A + F * 0.88, 0.47, 0.47, 0.60, 0.58], [L, 0.45, 0.45, 0.59, 0.59], [L + 0.03, 0.45, 0.45, 0.61, 0.61]].map(r => [r[0], r[1] * R, r[2] * R, r[3] * R, r[4] * R]);
      const armF = ctx.limb(a.sh, a.dir, fz, rows), elbow = egg(a.el.x, a.el.y, a.el.z - R * 0.42, R * 0.5, R * 0.6, R * 0.42), bare = dress.under && dress.under(ctx, armF, s), shoulder = bare ? bare.skin : armF, skinArm = (x, y, z) => smin(shoulder(x, y, z), elbow(x, y, z), 0.02);
      const from = dress.sleeve === undefined ? -0.02 : dress.sleeve, e = a.wr, o = a.sh, cut = bare ? bare.cut : (x, y, z) => from - ((x - o.x) * a.dir.x + (y - o.y) * a.dir.y + (z - o.z) * a.dir.z);
      const end = s === 'L' ? 0.012 : -0.045, b0 = o.clone().addScaledVector(a.dir, from), b1 = e.clone().addScaledVector(a.dir, end), pad = R * (bare ? 2.6 : 1.35);
      const far = (x, y, z) => (x - b1.x) * a.dir.x + (y - b1.y) * a.dir.y + (z - b1.z) * a.dir.z;
      const w = (x, y, z) => bare && along(q.set(x, y, z), a.sh, a.dir) < 0.12 ? torsoW(x, y, z) : armW(x, y, z, s); // under a sleeveless top the skin moves exactly like the cloth
      layer('skin').add(sculpt(skinArm, [Math.min(b0.x, b1.x) - pad, Math.min(b0.y, b1.y) - pad, -pad, Math.max(b0.x, b1.x) + pad, Math.max(b0.y, b1.y) + pad, pad], 0.0092, null, (x, y, z) => Math.max(cut(x, y, z), far(x, y, z))), { color: (x, y, z) => skinShade(tone, 0.6 * gauss(Math.hypot(x - a.el.x, y - a.el.y), 0.035) * smooth(0, -0.03, z)), w, soft: bare ? ctx.chestSoft : null });
      // the hand with the last bit of forearm, so the wrist is one surface
      const M = a.toHand.elements, hs = D.hand, variant = open => { const h = handShape(k, open, s === 'L'), g = (x, y, z) => h.f(M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14]) * hs; return { g, nails: h.nails, joints: h.joints }; };
      const c = bind['ha' + s].p, up = v3().copy(e).addScaledVector(a.dir, -0.066), hb = [Math.min(c.x - 0.080, up.x - 0.035), c.y - 0.095, c.z - 0.055, Math.max(c.x + 0.080, up.x + 0.035), up.y + 0.02, c.z + 0.090], handW = (x, y, z) => { const t = along(q.set(x, y, z), a.sh, a.dir); return t > L + 0.012 ? 'ha' + s : armW(x, y, z, s); };
      if (s === 'L') {
        const v = variant(false), cuff = e.clone().addScaledVector(a.dir, -0.014), gl = (x, y, z) => { const d = smin(v.g(x, y, z), armF(x, y, z), 0.010 * hs) - 0.0012; return smax(d, (cuff.x - x) * a.dir.x + (cuff.y - y) * a.dir.y + (cuff.z - z) * a.dir.z, 0.002); };
        layer('glove').add(sculpt(gl, hb, 0.0045 * D.hand, null, null, true), { color: '#f4f5f6', w: handW });
        // cuff edge and closing tab
        const ring = [], tab = []; for (let j = 0; j <= 24; j++) { const h = j / 24 * TAU; ring.push(v3().copy(cuff).addScaledVector(a.hx, Math.cos(h) * R * 0.435).addScaledVector(fz, Math.sin(h) * R * 0.575)); }
        layer('glove').add(tube({ pts: ring, r: ring.map(() => 0.0017), n: 6, m: 48, cap: 0 }), { color: dress.accent, w: handW });
        for (let j = 0; j <= 6; j++) { const h = lerp(-0.75, 0.75, j / 6); tab.push(v3().copy(cuff).addScaledVector(a.dir, 0.016).addScaledVector(a.hx, Math.cos(h) * (R * 0.435 + 0.0028)).addScaledVector(fz, Math.sin(h) * (R * 0.56 + 0.002))); }
        layer('glove').add(tube({ pts: tab, r: tab.map(() => [0.0095, 0.0013]), n: 10, m: 14, cap: 2, ref: (p, out) => out.copy(p).sub(cuff).addScaledVector(a.dir, -along(p, cuff, a.dir)).normalize() }), { color: dress.accent, w: handW });
      } else for (const open of [false, true]) {
        const v = variant(open), n = open ? 'handOpen' : 'handGrip', wristCut = e.clone().addScaledVector(a.dir, -0.055);
        layer(n).add(sculpt((x, y, z) => smin(v.g(x, y, z), armF(x, y, z), 0.010 * hs), hb, 0.0045 * D.hand, null, (x, y, z) => (wristCut.x - x) * a.dir.x + (wristCut.y - y) * a.dir.y + (wristCut.z - z) * a.dir.z, true), { color: (x, y, z) => { const hx = M[0] * x + M[4] * y + M[8] * z + M[12], hy = M[1] * x + M[5] * y + M[9] * z + M[13], hz = M[2] * x + M[6] * y + M[10] * z + M[14]; let r = 0; for (const j of v.joints) r = Math.max(r, gauss(Math.hypot(hx - j[0], hy - j[1], hz - j[2]) - 0.007, 0.006)); return skinShade(tone, 0.75 * r + 0.15); }, w: handW });
        const nail = new THREE.Color(tone).lerp(new THREE.Color('#f7c9bd'), 0.6);
        for (const [tip, d, up, r] of v.nails) { // small curved plates on the finger ends
          const f = v3(...d).normalize(), u = v3(...up).addScaledVector(f, -v3(...up).dot(f)).normalize(), side = v3().crossVectors(u, f), at = v3(...tip).addScaledVector(u, r * 0.62).addScaledVector(f, r * 0.10);
          layer(n).add(ball(0, 0, 0, r * 0.68, r * 0.36, r * 0.95, 10), { color: '#' + nail.getHexString(), w: 'ha' + s, m: a.fromHand.clone().multiply(new THREE.Matrix4().makeBasis(side, u, f).setPosition(at)) });
        }
      }
    }
    dress.wear(ctx); // also leaves the shape of the trunk in ctx.trunk
    const geo = {}; for (const n in B) geo[n] = B[n].build();
    const morph = (g, list) => { g.morphAttributes.position = list.map(t => { const a = new Float32Array(g.attributes.position.count * 3); a.set(t); return new THREE.BufferAttribute(a, 3); }); g.morphTargetsRelative = true; };
    morph(geo.face, head.skinMorphs); morph(geo.lash, head.lashMorphs);
    return { D, bones, ids, bind, softs, chains, geo, yK, yW, yC, yS, arm, leg, trunk: ctx.trunk };
  }

  // ---------------------------------------------------------------------------------------------
  // Clothes
  // ---------------------------------------------------------------------------------------------
  // First point of shape f met when coming in along z from the front (dir 1) or the back (dir -1).
  function face(f, x, y, dir) { let z = 0.3 * dir; for (let k = 0; k < 60; k++) { const d = f(x, y, z); if (d < 0.0004) break; z -= d * 0.8 * dir; } return z; }
  const box = (cx, cy, cz, hx, hy, hz, r) => (x, y, z) => { const a = Math.abs(x - cx) - hx + r, b = Math.abs(y - cy) - hy + r, c = Math.abs(z - cz) - hz + r; return Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) + Math.min(0, Math.max(a, b, c)) - r; };

  // A garment's painted sheet: colour and folds. area = [x0, y0, width, height] in metres. paint(tools, back) runs for each side.
  function garment(area, base, paint) {
    const W = 2048, H = Math.round(W / 2 * area[3] / area[2]), fw = W * 0.375, fh = Math.round(H * 0.375), run = (g, w, h, kind) => {
      for (const back of [false, true]) {
        const half = w / 2, px = half / area[2]; g.save(); g.beginPath(); g.rect(back ? half : 0, 0, half, h); g.clip();
        const X = x => back ? w - (x - area[0]) * px : (x - area[0]) * px, Y = y => h - (y - area[1]) * px;
        const line = (pts, width, col) => { if (kind !== col[0]) return; g.strokeStyle = col[1]; g.lineWidth = Math.max(1, width * px); g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); pts.forEach((p, i) => { if (!i) g.moveTo(X(p[0]), Y(p[1])); else if (p.length > 2) g.quadraticCurveTo(X(p[2]), Y(p[3]), X(p[0]), Y(p[1])); else g.lineTo(X(p[0]), Y(p[1])); }); g.stroke(); };
        const both = fn => { fn(1); fn(-1); };
        const t = {
          g, X, Y, px, back, kind, both,
          fill(col, pts) { if (kind !== 'c') return; g.fillStyle = col; g.beginPath(); pts.forEach((p, i) => { if (!i) g.moveTo(X(p[0]), Y(p[1])); else if (p.length > 2) g.quadraticCurveTo(X(p[2]), Y(p[3]), X(p[0]), Y(p[1])); else g.lineTo(X(p[0]), Y(p[1])); }); g.closePath(); g.fill(); },
          shade(x, y, rx, ry, a, col) { if (kind !== 'c') return; g.save(); g.translate(X(x), Y(y)); g.scale(rx * px, ry * px); const r = g.createRadialGradient(0, 0, 0, 0, 0, 1); r.addColorStop(0, 'rgba(' + (col || '10,14,30') + ',' + a + ')'); r.addColorStop(1, 'rgba(' + (col || '10,14,30') + ',0)'); g.fillStyle = r; g.fillRect(-1, -1, 2, 2); g.restore(); },
          // a sewn seam: a groove with a row of stitches beside it
          seam(pts, stitch) { line(pts, 0.0016, ['h', 'rgb(66,66,66)']); line(pts, 0.0010, ['c', 'rgba(0,0,0,.30)']); if (stitch) { g.save(); g.setLineDash([0.0030 * px, 0.0018 * px]); const s = pts.map(p => p.map((v, i) => i % 2 ? v + (stitch[1] || 0) : v + (stitch[0] || 0))); line(s, 0.0007, ['c', 'rgba(255,255,255,.28)']); line(s, 0.0009, ['h', 'rgb(150,150,150)']); g.restore(); } },
          line: (pts, w, col) => line(pts, w, ['c', col]),
          // a soft fold: a ridge with a hollow beside it. bend bows it sideways, size is its width in metres
          fold(x0, y0, x1, y1, bend, size, amp) {
            if (kind !== 'h') return;
            const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, l = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / l, ny = (x1 - x0) / l;
            for (const [off, v] of [[0, 255], [size * 0.85, 0]]) {
              const at = u => { const q = 1 - u; return [q * q * x0 + 2 * q * u * (mx + nx * bend) + u * u * x1 + nx * off, q * q * y0 + 2 * q * u * (my + ny * bend) + u * u * y1 + ny * off]; };
              for (let k = 0; k < 14; k++) { const a = at(k / 14), b = at((k + 1) / 14), c = Math.sin((k + 0.5) / 14 * Math.PI); g.save(); const cx = X((a[0] + b[0]) / 2), cy = Y((a[1] + b[1]) / 2), r = size * px * (0.7 + 0.5 * c); g.translate(cx, cy); const gr = g.createRadialGradient(0, 0, 0, 0, 0, r); gr.addColorStop(0, 'rgba(' + v + ',' + v + ',' + v + ',' + amp * c * 0.5 + ')'); gr.addColorStop(1, 'rgba(' + v + ',' + v + ',' + v + ',0)'); g.fillStyle = gr; g.rotate(Math.atan2(Y(b[1]) - Y(a[1]), X(b[0]) - X(a[0]))); g.scale(Math.max(1, l * px / 14 / r * 1.7), 1); g.fillRect(-r, -r, 2 * r, 2 * r); g.restore(); }
            }
          }
        };
        paint(t, back); g.restore();
      }
    };
    const col = canvas(W, H, (g, w, h) => { g.fillStyle = base; g.fillRect(0, 0, w, h); run(g, w, h, 'c'); });
    const fold = canvas(fw, fh, (g, w, h) => { g.fillStyle = 'rgb(128,128,128)'; g.fillRect(0, 0, w, h); run(g, w, h, 'h'); });
    return { sheet: texture(col), fold: heightTex(fold), box: area };
  }

  // Shirt collar: a stand round the neck that folds over. gap = half the opening at the front (radians), point = length of the tips.
  // on = shape of the garment: the folded part lies on it.
  function collar(o) {
    const e = 0.002, lay = (p, q) => { const f = o.on, w = smooth(0.1, 0.6, q); for (let k = 0; k < 4; k++) { const d = f(p.x, p.y, p.z), gx = f(p.x + e, p.y, p.z) - f(p.x - e, p.y, p.z), gy = f(p.x, p.y + e, p.z) - f(p.x, p.y - e, p.z), gz = f(p.x, p.y, p.z + e) - f(p.x, p.y, p.z - e), l = Math.hypot(gx, gy, gz) || 1, s = (lerp(0.0065, 0.0032, q) - d) * w / l * 0.9; p.x += gx * s; p.y += gy * s; p.z += gz * s; } };
    const at = (u, v, p) => {
      const a = lerp(-(Math.PI - o.gap), Math.PI - o.gap, u), front = Math.pow(Math.abs(a) / (Math.PI - o.gap), 3.2), y0 = o.y + o.rise * (Math.cos(a) + 1) / 2, k = clamp(v / 0.34, 0, 1), q = clamp((v - 0.34) / 0.66, 0, 1);
      const r = lerp(0.002, 0, k) + 0.0035 * Math.sin(q * Math.PI * 0.5) + q * (o.flare + front * o.flare * 0.9), y = y0 + o.h * (1 - 0.35 * front) * Math.sin(k * Math.PI / 2) - q * (o.h + o.drop + front * o.point + 0.008 * (1 - front)), s = Math.sin(a), c = -Math.cos(a);
      p.set(s * (o.rx + r) + Math.sign(s) * front * q * (o.spread || 0), y, o.cz + c * (c > 0 ? o.rf : o.rb) + c * r * (c > 0 ? 1.25 : 1) + front * q * (o.out || 0));
      if (q > 0.1) lay(p, q);
    };
    const part = surf(56, 12, at, true), hem = []; for (let k = 0; k <= 60; k++) { const p = v3(); at(k / 60, 1, p); hem.push(p); }
    return { part, hem: tube({ pts: hem, r: hem.map(() => 0.0015), n: 6, m: 120, cap: 1 }) };
  }
  // A neck opening whose edge is a finger thick instead of thinning out to nothing. cut < 0 inside the hole, f = the garment.
  // Only at the front: behind the neck the collar covers the edge.
  const lip = z => 0.009 * smooth(-0.005, 0.035, z), neckHole = (cut, f, z) => Math.min(cut, Math.max(cut - lip(z), -f - 0.010));

  // Fitted top. rows are given between hip (0) and shoulder line (1) so the same cut fits different bodies.
  function torso(c, rows, extra) {
    const { D, yS } = c, y = t => lerp(D.hip, yS, t);
    const f = loft({ at: [0, 0, 0], axis: [0, 1, 0], out: [1, 0, 0], front: [0, 0, 1], e: 2.25, rows: rows.map(r => [y(r[0]), r[1], r[1], r[2], r[3], 0, r[4] || 0]), round: 0.008 });
    return extra ? (a, b, z) => extra(a, b, z, f(a, b, z)) : f;
  }
  const buttonAt = (B, f, x, y, r, col, w) => { const z = face(f, x, y, 1), e = 0.004, ny = (face(f, x, y + e, 1) - face(f, x, y - e, 1)) / (2 * e), m = new THREE.Matrix4().compose(v3(x, y, z + 0.0006), new Quat().setFromUnitVectors(v3(0, 1, 0), v3(0, -ny, 1).normalize()), v3(1, 1, 1)); B.add(lathe([[0, 0.0012], [r * 0.55, 0.0011], [r * 0.72, 0.0021], [r * 0.95, 0.0018], [r, 0.0004], [r, -0.001]], 16), { color: col, w, m }); };

  // Ribbed band closing a sleeve or hem: a = arm, s = distance along it, r = [across, front], wide = width of the band.
  // Thin rolled edge along the neckline: at every angle round the neck, the height where the opening begins on the cloth.
  function neckEdge(c, f, cut, col, r) {
    const open = (x, y, z) => cut(x, y, z) - lip(z);
    const { yS, torsoW, layer } = c, pts = [], n = 72;
    for (let k = 0; k <= n; k++) {
      const a = k / n * TAU, s = Math.sin(a), q = Math.cos(a), at = y => { let l = 0.02, h = 0.2; for (let i = 0; i < 18; i++) { const m = (l + h) / 2; if (f(s * m, y, -0.02 + q * m) < 0) l = m; else h = m; } return [s * l, y, -0.02 + q * l]; };
      let y = yS - 0.10; while (y < yS + 0.05 && open(...at(y)) > 0) y += 0.003; let l = y - 0.003, h = y; for (let i = 0; i < 12; i++) { const m = (l + h) / 2; if (open(...at(m)) > 0) l = m; else h = m; } pts.push(at(l));
    }
    layer('top').add(tube({ pts, r: pts.map(() => r || 0.0024), n: 7, m: n * 2, cap: 0 }), { color: col, w: torsoW });
  }
  const cuffBand = (a, s, r, wide) => surf(40, 5, (u, v, o) => { const h = u * TAU, p = [[-wide, 0.0006], [-wide + 0.002, 0.0022], [0, 0.0024], [0.0014, 0.0004], [0.0004, -0.005], [-0.014, -0.009]][Math.round(v * 5)]; o.copy(a.sh).addScaledVector(a.dir, s + p[0]).addScaledVector(a.hx, Math.cos(h) * (r[0] + p[1])); o.z += Math.sin(h) * (r[1] + p[1]); }, true);

  // Belt with loops and a plain buckle, following the waist of shape f at height y.
  function belt(c, f, y, h, col, metal, w) {
    const B = c.layer('leather'), n = 56, P = []; for (let k = 0; k <= n; k++) { const a = k / n * TAU; let r = 0.25; for (let q = 0; q < 40; q++) { const d = f(Math.sin(a) * r, y, Math.cos(a) * r); if (d < 0.0004) break; r -= d * 0.8; } P.push([Math.sin(a), Math.cos(a), r]); }
    const prof = [[-1, -0.001], [-1, 0.0030], [-0.8, 0.0042], [0.8, 0.0042], [1, 0.0030], [1, -0.001]];
    B.add(surf(n, 5, (u, v, o) => { const p = P[Math.round(u * n)], q = prof[Math.round(v * 5)]; o.set(p[0] * (p[2] + q[1]), y + q[0] * h, p[1] * (p[2] + q[1])); }), { color: col, w });
    const zf = P[0][2], M = c.layer('metal'), bw = h * 1.25;
    M.add(sculpt((x, a, z) => smax(box(0, y, zf + 0.0065, bw, h * 1.18, 0.0026, 0.0024)(x, a, z), -box(0, y, zf + 0.0065, bw - 0.0052, h * 1.18 - 0.0052, 0.01, 0.002)(x, a, z), 0.001), [-bw - 0.006, y - h * 1.5, zf, bw + 0.006, y + h * 1.5, zf + 0.014], 0.0026), { color: metal, w });
    M.add(tube({ pts: [[0, y, zf + 0.0075], [bw * 0.95, y, zf + 0.0085]], r: [0.0013, 0.0013], n: 6, m: 1 }), { color: metal, w });
    return P;
  }

  function shoes(c, o) {
    const { D, leg } = c, s = D.foot;
    for (const n of ['L', 'R']) {
      const k = leg[n].k, x0 = leg[n].an.x, w = (x, y, z) => { const t = smooth(0.085 * s, 0.130 * s, z); return y > D.ank + 0.012 ? c.legW(x, y, z, n) : { ['ft' + n]: 1 - t, ['to' + n]: t }; };
      const g = (cx, cy, cz, a, b, d) => egg(x0 + k * cx * s, cy * s, cz * s, a * s, b * s, d * s), heel = g(0, 0.040, -0.030, 0.0315, 0.044, 0.036), ballF = g(0.003, 0.028, 0.098, 0.0435, 0.030, 0.062), toe = g(-0.002, 0.024, 0.138, 0.0385, 0.024, 0.044);
      const mid = cone([x0, 0.058 * s, -0.004], [x0 + k * 0.002 * s, 0.034 * s, 0.090 * s], 0.0345 * s, 0.0325 * s), top = cone([x0, 0.060 * s, -0.006 * s], [x0, D.ank + 0.018, -0.010 * s], 0.0345 * s, 0.0335 * s);
      const last = (x, y, z) => smax(smin(smin(smin(heel(x, y, z), mid(x, y, z), 0.03 * s), smin(ballF(x, y, z), toe(x, y, z), 0.03 * s), 0.03 * s), top(x, y, z), 0.02 * s), 0.016 * s - y, 0.004);
      const slope = (x, y, z) => (y - (D.ank + 0.010)) - (z + 0.03) * 0.12, inside = cone([x0, 0.075 * s, -0.007 * s], [x0, 0.16 * s, -0.012 * s], 0.0295 * s, 0.031 * s);
      const upper = (x, y, z) => smax(smax(last(x, y, z), slope(x, y, z), 0.004), -inside(x, y, z), 0.003), bx = [x0 - 0.056 * s, 0, -0.078 * s, x0 + 0.056 * s, D.ank + 0.02, 0.190 * s], leatherB = c.layer('leather');
      leatherB.add(sculpt(upper, bx, 0.0092 * s), { color: o.main, w });
      // sole
      const plan = (x, z) => { const a = cone([x0, 0, -0.032 * s], [x0 + k * 0.004 * s, 0, 0.096 * s], 0.0335 * s, 0.0455 * s)(x, 0, z), b = cone([x0 + k * 0.004 * s, 0, 0.096 * s], [x0 - k * 0.002 * s, 0, 0.143 * s], 0.0455 * s, 0.0400 * s)(x, 0, z), waist = 0.004 * s * gauss(z - 0.035 * s, 0.03 * s); return smin(a, b, 0.01) + waist; };
      leatherB.add(sculpt((x, y, z) => { const d = plan(x, z), e = Math.abs(y - 0.0115 * s) - 0.0110 * s; return smax(d, e, 0.004); }, [bx[0], -0.004, bx[2], bx[3], 0.030, bx[5]], 0.0092 * s), { color: (x, y) => y > 0.017 * s ? o.rand || o.sole : o.sole, w });
      // coloured panel over the instep, raised a little from the upper, then heel tab and laces
      const panel = (x, y, z) => { const q = z - 0.030 * s - (y - 0.03 * s) * -0.55; return smax(last(x, y, z) - 0.0016, Math.abs(q) - 0.024 * s, 0.002); };
      leatherB.add(sculpt((x, y, z) => smax(panel(x, y, z), slope(x, y, z), 0.002), bx, 0.0092 * s), { color: o.panel, w });
      leatherB.add(sculpt((x, y, z) => smax(smax(last(x, y, z) - 0.0015, z + 0.040 * s + (y - 0.03) * 0.2, 0.002), slope(x, y, z), 0.002), [bx[0], 0, bx[2], bx[3], bx[4], -0.02 * s], 0.0092 * s), { color: o.tab || o.panel, w });
      for (let q = 0; q < 4; q++) { const z = (0.022 + q * 0.0165) * s, y = t => { let v = 0.13 * s; for (let i = 0; i < 40; i++) { const d = last(x0 + t, v, z) - 0.0016; if (d < 0.0003) break; v -= d * 0.8; } return v + 0.0016; }, hw = 0.0155 * s, pts = []; for (let i = 0; i <= 4; i++) { const t = lerp(-hw, hw, i / 4); pts.push([x0 + t, y(t), z + (i % 2 ? 0.0012 : 0)]); } leatherB.add(tube({ pts, r: pts.map(() => 0.0021), n: 6, m: 8, cap: 2 }), { color: o.lace, w }); }
      if (o.sock) { const l = leg[n], r = o.sock.r, B = c.layer('bottom'); B.add(sculpt(c.limb(l.hip, l.dir, v3(0, 0, 1), [[D.thigh + D.shin - o.sock.h, r, r, r, r * 1.05], [D.thigh + D.shin + 0.01, r * 0.97, r * 0.97, r, r]]), [l.an.x - 0.05, D.ank - 0.02, -0.05, l.an.x + 0.05, D.ank + o.sock.h + 0.01, 0.05], 0.007), { color: o.sock.color, w: (x, y, z) => c.legW(x, y, z, n) }); }
    }
  }

  // Slim tailored trousers. o.leg = radii along the leg, o.seat = rows round the hips.
  function trousers(c, o) {
    const { D, leg, hipW, legW, seatSoft } = c, T = D.thigh, H = D.shin, fz = v3(0, 0, 1);
    const seat = loft({ at: [0, 0, 0], axis: [0, 1, 0], out: [1, 0, 0], front: [0, 0, 1], e: 2.2, rows: o.seat.map(r => [D.hip + r[0], r[1], r[1], r[2], r[3], 0, r[4] || 0]), round: 0.012 });
    const legs = ['L', 'R'].map(s => c.limb(leg[s].hip, leg[s].dir, fz, o.leg.map(r => [r[0] * T + r[1] * H, r[2], r[2] * 0.97, r[3], r[4], 0, r[5] || 0]), { round: 0.004 })), glute = [1, -1].map(k => egg(k * 0.072, D.hip - 0.015, -0.062, 0.076, 0.080, 0.062));
    const f = (x, y, z) => { const a = legs[0](x, y, z), b = legs[1](x, y, z); return smin(smin(smin(a, b, 0.012), seat(x, y, z), 0.050), x > 0 ? glute[0](x, y, z) : glute[1](x, y, z), 0.030); };
    const inner = (x, y, z) => Math.min(legs[0](x, y, z), legs[1](x, y, z)) + 0.0045, low = D.hip - T - H + o.break;
    const rnd = rng(5), bunch = []; for (let q = 0; q < 26; q++) { const s = q % 2 ? 1 : -1, knee = q < 12, y = knee ? D.hip - T + lerp(-0.07, 0.06, rnd()) : low + lerp(0.005, 0.11, rnd()); bunch.push([s, y, lerp(-1, 1, rnd()) * 2.6, knee ? 0.0022 : 0.0042, lerp(0.012, 0.022, rnd()), (rnd() - 0.5) * 0.7]); }
    // pressed crease at the front, soft gathers behind the knee and above the shoe
    const detail = (x, y, z) => {
      const l = x > 0 ? leg.L : leg.R, t = (D.hip - y) / -l.dir.y, cx = l.hip.x + l.dir.x * t, a = Math.atan2(x - cx, z); let d = 0.0030 * gauss(a, 0.10) * smooth(D.hip - 0.16, D.hip - 0.26, y) * (z > 0 ? 1 : 0);
      for (const b of bunch) if ((x > 0) === (b[0] > 0) && Math.abs(y - b[1]) < 0.06) { let e = a - b[2]; e = Math.atan2(Math.sin(e), Math.cos(e)); d += b[3] * gauss(y - b[1] - e * b[5] * 0.03, b[4]) * gauss(e, 1.0); }
      return d;
    };
    const top = D.hip + o.seat[o.seat.length - 1][0], wide = 0.21;
    c.layer('bottom').add(sculpt((x, y, z) => smax(f(x, y, z), -Math.max(inner(x, y, z), y - low - 0.035), 0.002), [-wide, low - 0.005, -0.165, wide, top + 0.005, 0.15], o.h || 0.0124, detail), { color: '#ffffff', w: hipW, soft: seatSoft });
    return f;
  }

  // Painted details of trousers: side seams, fly, pockets and the gathers around hips and knees.
  function legSheet(c, base, ink) {
    const { D } = c, hip = D.hip, T = D.thigh, area = [-0.24, D.ank - 0.05, 0.48, hip + 0.16 - D.ank + 0.05];
    return garment(area, base, (t, back) => {
      const line = (p, w) => t.seam(p, w);
      t.both(k => {
        line([[k * 0.075, hip + 0.13], [k * 0.135, hip + 0.02]], [k * 0.003, 0]); // slant pockets
        if (back) { const y = hip + 0.062; line([[k * 0.035, y], [k * 0.105, y + 0.004]], [0, 0.003]); line([[k * 0.035, y - 0.007], [k * 0.105, y - 0.003]]); t.shade(k * 0.06, hip - 0.075, 0.06, 0.018, 0.30); t.fold(k * 0.020, hip - 0.050, k * 0.120, hip - 0.090, k * -0.014, 0.012, 0.42); t.fold(k * 0.050, hip - T - 0.02, k * 0.150, hip - T + 0.02, 0.006, 0.011, 0.55); t.fold(k * 0.050, hip - T + 0.04, k * 0.145, hip - T + 0.005, -0.006, 0.010, 0.48); }
        else { t.fold(k * 0.012, hip - 0.060, k * 0.110, hip - 0.015, k * 0.010, 0.012, 0.50); t.fold(k * 0.014, hip - 0.085, k * 0.120, hip - 0.060, k * 0.008, 0.011, 0.42); t.fold(k * 0.020, hip - 0.030, k * 0.095, hip + 0.030, k * 0.008, 0.010, 0.36); t.fold(k * 0.060, hip - T - 0.03, k * 0.140, hip - T - 0.055, 0.006, 0.013, 0.34); }
        for (let q = 0; q < 3; q++) t.fold(k * 0.070, D.ank + 0.02 + q * 0.030, k * 0.165, D.ank + 0.032 + q * 0.024, (q % 2 ? -1 : 1) * 0.008, 0.011, 0.50);
      });
      t.shade(0, hip - 0.09, 0.045, 0.07, 0.35); t.shade(0, hip + 0.10, 0.20, 0.02, 0.25);
      if (!back) { line([[0, hip + 0.13], [0, hip - 0.055]]); line([[0.024, hip + 0.13], [0.022, hip + 0.01], [0, hip - 0.045, 0.018, hip - 0.030]], [0, 0]); } else line([[0, hip + 0.13], [0, hip - 0.09]], [0.003, 0]);
    });
  }

  // Skin is a little redder over joints. k = 0..1. A few fixed steps, so that colours can be shared.
  const shades = {}; function skinShade(tone, k) { const q = Math.round(clamp(k, 0, 1) * 24), id = tone + q; return shades[id] || (shades[id] = '#' + new THREE.Color(tone).lerp(new THREE.Color('#cf7a5e'), q / 24 * 0.55).getHexString()); }

  const DRESS = {
    // White and navy polo, navy pleated skort with shorts underneath.
    hana: {
      arm: 0.0415, sleeve: 0.088, accent: '#1d2f55',
      bones(c) {
        const { D } = c, y = D.hip - 0.150; c.skirtR = 0.205;
        for (let k = 0; k < 8; k++) { const a = k / 8 * TAU; c.addSoft('sk' + k, 'pelvis', v3(Math.sin(a) * 0.205, y, Math.cos(a) * 0.165), { f: 2.3, z: 0.20, g: 1.0, max: 0.040, wind: 1.3, ax: [1, 0.55, 1] }); }
      },
      wear(c) {
        const { D, yS, yC, arm, chestSoft, torsoW, layer } = c, F = v3(0, 0, 1), navy = '#1c2c50', hip = D.hip;
        const bust = [1, -1].map(k => egg(k * 0.064, yC + 0.074, 0.070, 0.066, 0.062, 0.056)), mid = egg(0, yC + 0.070, 0.082, 0.066, 0.044, 0.026);
        const body = torso(c, [[0.150, 0.114, 0.083, 0.080], [0.235, 0.1165, 0.0855, 0.0825], [0.315, 0.1195, 0.0885, 0.0850], [0.405, 0.1235, 0.093, 0.088], [0.520, 0.132, 0.099, 0.096], [0.640, 0.141, 0.104, 0.104], [0.760, 0.1465, 0.100, 0.107], [0.860, 0.1390, 0.088, 0.105, -0.004], [0.930, 0.1260, 0.074, 0.096, -0.009], [0.980, 0.1030, 0.063, 0.083, -0.015], [1.015, 0.0820, 0.056, 0.069, -0.020], [1.055, 0.0590, 0.052, 0.058, -0.024]],
          (x, y, z, d) => smin(smin(d, x > 0 ? bust[0](x, y, z) : bust[1](x, y, z), 0.045), mid(x, y, z), 0.035)); c.trunk = body;
        const sl = ['L', 'R'].map(s => c.limb(arm[s].sh, arm[s].dir, F, [[-0.040, 0.024, 0.046, 0.039, 0.041], [0.0, 0.0370, 0.049, 0.0470, 0.0485], [0.05, 0.0465, 0.0505, 0.0515, 0.0525], [0.10, 0.0515, 0.0515, 0.053, 0.053], [0.138, 0.0525, 0.0535, 0.0555, 0.0555]], { round: 0.0025 }));
        const neckCut = cone([0, yS - 0.012, -0.018], [0, yS + 0.12, -0.028], 0.0535, 0.060), vee = cone([0, yS - 0.062, 0.095], [0, yS + 0.03, 0.055], 0.0015, 0.030);
        const whole = (x, y, z) => smin(body(x, y, z), sl[x > 0 ? 0 : 1](x, y, z), 0.055), open = (x, y, z) => Math.min(neckCut(x, y, z), vee(x, y, z)), top = (x, y, z) => { const d = whole(x, y, z); return smax(d, -neckHole(open(x, y, z), d, z), 0.002); };
        layer('top').add(sculpt(top, [-0.33, hip + 0.105, -0.16, 0.33, yS + 0.045, 0.17], 0.0106), { color: '#ffffff', w: torsoW, soft: chestSoft });
        neckEdge(c, body, open, x => Math.abs(x) > 0.024 ? navy : '#e3e7ec'); const neckband = collar({ on: whole, gap: 0.52, y: yS - 0.004, rise: 0.028, h: 0.026, drop: 0.006, point: 0.020, flare: 0.011, rx: 0.0565, rf: 0.066, rb: 0.052, cz: -0.022, spread: 0.010, out: 0.010 });
        layer('top').add(neckband.part, { color: navy, w: torsoW }); layer('top').add(neckband.hem, { color: navy, w: torsoW });
        for (const s of ['L', 'R']) layer('trim').add(cuffBand(arm[s], 0.1385, [0.0530, 0.0555], 0.0150), { color: '#eef1f5', w: torsoW });
        for (let q = 0; q < 3; q++) buttonAt(layer('trim'), body, 0, yS - 0.040 - q * 0.030, 0.0056, '#e9ecf2', torsoW);

        // ---- skort: knife pleats, a plain yoke at the top ----
        const N = 22, cols = [0, 0.10, 0.30, 0.52, 0.72, 0.86, 0.93], nu = N * cols.length, y0 = hip + 0.150, y1 = hip - 0.178, get = table([[-0.150, 0.1235, 0.0935, 0.0895], [-0.110, 0.1330, 0.099, 0.100], [-0.050, 0.1530, 0.110, 0.122], [0.0, 0.1690, 0.121, 0.138], [0.060, 0.1840, 0.137, 0.150], [0.120, 0.1970, 0.152, 0.160], [0.178, 0.2080, 0.165, 0.169]]), r = [];
        const rowsV = [0, 0.07, 0.14, 0.24, 0.34, 0.45, 0.56, 0.67, 0.78, 0.88, 0.930, 0.9305, 0.960, 0.9605, 1.0], nv = rowsV.length - 1;
        const at = (u, v, o) => { const i = Math.round(u * nu), p = cols[i % cols.length], a = (Math.floor(i / cols.length) + p) / N * TAU, y = lerp(y0, y1, v); get(hip - y, r); const open = smooth(0.26, 0.60, v), saw = p < 0.86 ? p / 0.86 : (1 - p) / 0.14, d = open * lerp(0.0065, 0.0150, v) * (saw - 0.4), s = Math.sin(a), k = Math.cos(a); o.set(s * (r[0] + d), y - 0.004 * Math.cos(a) * v, k * ((k > 0 ? r[1] : r[2]) + d)); };
        const skirtW = (x, y, z) => {
          const a = Math.atan2(x / 0.205, z / 0.165) / TAU * 8, i = Math.floor(a), f = a - i, t = smooth(hip + 0.03, y1, y), up = smooth(hip + 0.06, hip + 0.17, y), lf = smooth(-0.07, 0.07, x);
          const legs = mixW({ hpR: 0.35, thR: 0.65 }, { hpL: 0.35, thL: 0.65 }, lf), base = mixW(mixW('pelvis', 'spine', up * 0.6), legs, smooth(hip + 0.03, hip - 0.10, y) * lerp(0.42, 0.86, smooth(-0.07, 0.09, z)));
          return mixW(base, { ['sk' + ((i + 8) % 8)]: 1 - f, ['sk' + ((i + 9) % 8)]: f }, 0.34 * t);
        };
        const sk = surf(nu, nv, (u, v, o) => at(u, rowsV[Math.round(v * nv)], o)); layer('skirt').add(sk, { color: (x, y, z, u, v) => { const t = rowsV[Math.round(v * nv)]; return t > 0.9302 && t < 0.9603 ? '#eef1f6' : navy; }, uv: (u, v, x, y, z) => [u * 9, y * 9], w: skirtW, soft: c.seatSoft });
        const waist = (x, y, z) => { get(hip - y, r); const q = Math.hypot(x / r[0], z / (z > 0 ? r[1] : r[2])); return Math.hypot(x, z) * (1 - 1 / Math.max(q, 1e-4)); };
        belt(c, waist, hip + 0.126, 0.0110, '#f1f2f4', '#c9ced6', skirtW);
        // shorts underneath
        for (const s of ['L', 'R']) { const l = c.leg[s], g = c.limb(l.hip, l.dir, F, [[-0.05, 0.084, 0.080, 0.080, 0.088], [0.05, 0.0865, 0.080, 0.084, 0.090], [0.12, 0.0850, 0.0815, 0.0835, 0.086], [0.163, 0.0830, 0.0800, 0.0830, 0.0820]], { round: 0.003 }); layer('bottom').add(sculpt(g, [Math.min(l.hip.x, l.kn.x) - 0.11, hip - 0.175, -0.12, Math.max(l.hip.x, l.kn.x) + 0.11, hip + 0.055, 0.12], 0.016), { color: navy, w: (x, y, z) => c.legW(x, y, z, s) }); }
        // legs
        const T = D.thigh, H = D.shin, rows = [[0.05, 0.0780, 0.0730, 0.0770, 0.0820], [0.12, 0.0775, 0.0745, 0.0775, 0.0800], [0.20, 0.0715, 0.0695, 0.0735, 0.0715], [0.30, 0.0605, 0.0600, 0.0640, 0.0595], [T * 0.90, 0.0510, 0.0515, 0.0535, 0.0500], [T, 0.0470, 0.0475, 0.0485, 0.0465], [T + 0.045, 0.0440, 0.0450, 0.0435, 0.0465], [T + 0.11, 0.0440, 0.0445, 0.0400, 0.0510], [T + 0.18, 0.0410, 0.0410, 0.0375, 0.0480], [T + 0.26, 0.0340, 0.0335, 0.0325, 0.0395], [T + 0.33, 0.0290, 0.0285, 0.0305, 0.0335], [T + 0.385, 0.0280, 0.0280, 0.0320, 0.0325], [H + T + 0.015, 0.0290, 0.0290, 0.0335, 0.0345]];
        for (const s of ['L', 'R']) {
          const l = c.leg[s], g = c.limb(l.hip, l.dir, F, rows), k = l.k, cap = egg(l.kn.x, l.kn.y + 0.010, 0.0275, 0.0225, 0.0280, 0.0230), under = egg(l.kn.x, l.kn.y - 0.042, 0.0245, 0.0140, 0.0200, 0.0165), vast = [egg(l.kn.x - k * 0.0210, l.kn.y + 0.058, 0.018, 0.0215, 0.0400, 0.0230), egg(l.kn.x + k * 0.0210, l.kn.y + 0.082, 0.016, 0.0200, 0.0480, 0.0230)],
            calf = [egg(l.kn.x + k * 0.004 - k * 0.0150, l.kn.y - 0.112, -0.0290, 0.0225, 0.0660, 0.0250), egg(l.kn.x + k * 0.004 + k * 0.0160, l.kn.y - 0.095, -0.0270, 0.0205, 0.0580, 0.0230)], ach = cone([l.an.x, D.ank + 0.12, -0.026], [l.an.x, D.ank, -0.029], 0.0130, 0.0085), an = [1, -1].map(q => egg(l.an.x + q * 0.026, D.ank + 0.012, -0.002, 0.010, 0.013, 0.012));
          layer('skin').add(sculpt((x, y, z) => { let d = smin(smin(g(x, y, z), cap(x, y, z), 0.010), under(x, y, z), 0.012); d = smin(smin(d, vast[0](x, y, z), 0.022), vast[1](x, y, z), 0.024); d = smin(smin(d, smin(calf[0](x, y, z), calf[1](x, y, z), 0.007), 0.020), ach(x, y, z), 0.012); return smin(d, Math.min(an[0](x, y, z), an[1](x, y, z)), 0.010); }, [Math.min(l.hip.x, l.an.x) - 0.10, D.ank - 0.02, -0.11, Math.max(l.hip.x, l.an.x) + 0.10, hip - 0.045, 0.11], 0.0112), { color: (x, y, z) => skinShade(FACES.hana.skin, 0.55 * gauss(y - l.kn.y - 0.005, 0.040) * smooth(-0.01, 0.03, z) + 0.30 * gauss(y - D.ank, 0.05) + 0.25 * gauss(y - l.kn.y, 0.05) * smooth(0, -0.03, z)), w: (x, y, z) => c.legW(x, y, z, s) });
        }
        shoes(c, { main: '#eceff3', panel: '#c3cedd', tab: '#1c2c50', sole: '#e4e8ed', rand: '#1c2c50', lace: '#ffffff', sock: { h: 0.050, r: 0.0355, color: '#f4f6f8' } });
      },
      materials(c) {
        const { D, yS, yC } = c, hip = D.hip, navy = '#1c2c50', area = [-0.36, hip + 0.06, 0.72, yS + 0.06 - hip - 0.06];
        const s = garment(area, '#d6dbe2', (t, back) => {
          const yA = yS - 0.115, w = hip + 0.06;
          t.both(k => { // navy shoulders and sleeves, with a slim side panel that narrows at the waist
            t.fill(navy, [[k * 0.052, yS + 0.05], [k * 0.40, yS + 0.05], [k * 0.40, yS - 0.30], [k * 0.128, yS - 0.125], [k * 0.050, back ? yS - 0.040 : yS - 0.020, k * 0.110, yS - 0.055]]);
            t.fill(navy, [[k * 0.120, yA + 0.02], [k * 0.40, yA], [k * 0.40, w], [k * 0.098, w], [k * 0.120, yA + 0.02, k * 0.080, yC - 0.02]]);
            t.line([[k * 0.128, yS - 0.125], [k * 0.050, back ? yS - 0.040 : yS - 0.020, k * 0.110, yS - 0.055]], 0.0026, '#c9a95c'); t.line([[k * 0.098, w], [k * 0.120, yA + 0.02, k * 0.080, yC - 0.02]], 0.0020, '#c9a95c');
            t.seam([[k * 0.133, yS - 0.128], [k * 0.050, back ? yS - 0.044 : yS - 0.024, k * 0.114, yS - 0.060]]); t.seam([[k * 0.101, w], [k * 0.123, yA + 0.02, k * 0.083, yC - 0.02]]);
            t.seam([[k * 0.142, yS - 0.02], [k * 0.150, yS - 0.13, k * 0.118, yS - 0.07]], [k * 0.004, 0]);
            // folds: from the armpit across the chest or shoulder blade, and gathering at the waist
            t.fold(k * 0.150, yS - 0.115, k * 0.080, yS - 0.075, k * 0.010, 0.012, 0.50); t.fold(k * 0.145, yS - 0.140, k * 0.090, yS - 0.125, k * 0.006, 0.010, 0.40);
            if (!back) { t.fold(k * 0.122, yC + 0.045, k * 0.085, yC - 0.090, k * -0.014, 0.014, 0.42); t.fold(k * 0.070, yC + 0.015, k * 0.055, yC - 0.110, k * 0.010, 0.013, 0.36); t.fold(k * 0.030, yC + 0.060, k * 0.034, yC - 0.060, 0.004, 0.012, 0.22); }
            else { t.fold(k * 0.110, yC + 0.080, k * 0.030, yC - 0.050, k * 0.020, 0.016, 0.44); t.fold(k * 0.120, yC + 0.020, k * 0.040, yC - 0.095, k * 0.016, 0.014, 0.40); t.fold(k * 0.060, yC + 0.120, k * 0.050, yC + 0.010, k * 0.012, 0.014, 0.28); }
            t.fold(k * 0.126, hip + 0.150, k * 0.040, hip + 0.172, k * 0.010, 0.010, 0.34); t.fold(k * 0.124, hip + 0.182, k * (back ? 0.020 : 0.052), hip + 0.176, k * -0.012, 0.012, 0.30); t.fold(k * 0.122, hip + 0.218, k * (back ? 0.045 : 0.070), hip + 0.190, k * 0.010, 0.010, 0.24);
            t.fold(k * 0.185, yS - 0.055, k * 0.225, yS - 0.135, k * 0.008, 0.011, 0.40); t.fold(k * 0.160, yS - 0.085, k * 0.210, yS - 0.150, k * -0.006, 0.010, 0.34);
            t.shade(k * 0.150, yS - 0.135, 0.050, 0.050, 0.34); if (!back) t.shade(k * 0.066, yC + 0.010, 0.060, 0.026, 0.16);
          });
          t.shade(0, hip + 0.095, 0.17, 0.045, 0.30); t.shade(0, yS - 0.004, 0.085, 0.030, 0.30);
          if (!back) { const w2 = 0.0125, b = yS - 0.128; t.fill('#f7f8fa', [[-w2, yS + 0.04], [w2, yS + 0.04], [w2, b], [-w2, b]]); t.seam([[w2, yS + 0.02], [w2, b], [-w2, b], [-w2, yS + 0.02]], [0, 0.0016]); }
          else { t.line([[0, yS - 0.02], [0, yS - 0.052]], 0.0012, 'rgba(201,169,92,.9)'); t.seam([[-0.12, yS - 0.062], [0.12, yS - 0.062, 0, yS - 0.074]], [0, 0.0025]); }
        });
        return { top: cloth(Object.assign({ knit: 0, size: 0.0085, depth: 0.034 }, s)), bottom: cloth({ knit: 1, size: 0.007, base: { roughness: 0.85 } }), skirt: cloth({ knit: 1, size: 0.007, base: { roughness: 0.72, side: THREE.DoubleSide, sheen: 0.5 } }) };
      }
    }    ,
    // Sleeveless light-blue zip top with a collar, white slim trousers, slim glasses.
    mika: {
      arm: 0.0368, sleeve: -0.035, accent: '#3f7fc0',
      // The body and arm as one blended shape. The top is its outer skin up to the armhole; the shoulder is the same shape,
      // three millimetres in, and carries on a little way under the cloth. Both bend with the same weights, so neither can poke out.
      shape(c) {
        if (c.shape) return c.shape;
        const { D, yS, yC } = c;
        const bust = [1, -1].map(k => egg(k * 0.062, yC + 0.076, 0.066, 0.062, 0.058, 0.052)), mid = egg(0, yC + 0.072, 0.078, 0.062, 0.042, 0.025);
        const body = torso(c, [[0.140, 0.120, 0.086, 0.084], [0.235, 0.1180, 0.0855, 0.0830], [0.320, 0.1165, 0.0860, 0.0825], [0.410, 0.1195, 0.0885, 0.0855], [0.520, 0.1285, 0.0950, 0.0935], [0.640, 0.1375, 0.0995, 0.1010], [0.760, 0.1420, 0.0955, 0.1040], [0.860, 0.1430, 0.0850, 0.1020, -0.004], [0.930, 0.1500, 0.0720, 0.0940, -0.009], [0.975, 0.1390, 0.0620, 0.0820, -0.015], [1.012, 0.1060, 0.0550, 0.0680, -0.020], [1.055, 0.0600, 0.0515, 0.0580, -0.024]],
          (x, y, z, d) => smin(smin(d, x > 0 ? bust[0](x, y, z) : bust[1](x, y, z), 0.042), mid(x, y, z), 0.034));
        return c.shape = { body, arm: {} };
      },
      under(c, armF, s) {
        const { yS, arm } = c, { body, arm: made } = this.shape(c), a = arm[s], k = a.k, G = (x, y, z) => smin(body(x, y, z), armF(x, y, z), 0.045);
        const edge = (x, y, z) => { // positive on the arm's side of the armhole
          const X = k * x, px = x - a.sh.x, py = y - a.sh.y, t = px * a.dir.x + py * a.dir.y, off = Math.hypot(px - a.dir.x * t, py - a.dir.y * t, z), h = y - yS;
          const hole = smin(X - (0.134 - 0.013 * gauss(h + 0.085, 0.045) * smooth(0, 0.05, Math.abs(z))), h + 0.142, 0.030);
          return smax(hole, Math.min(t - 0.050, 0.049 - off), 0.010);
        };
        made[s] = { G, edge };
        return { skin: (x, y, z) => G(x, y, z) + 0.0030, cut: (x, y, z) => -0.028 - edge(x, y, z) };
      },
      wear(c) {
        const { D, yS, yC, arm, chestSoft, torsoW, hipW, layer } = c, F = v3(0, 0, 1), hip = D.hip;
        const { body, arm: side } = this.shape(c); c.trunk = body;
        const neckCut = cone([0, yS - 0.010, -0.018], [0, yS + 0.12, -0.028], 0.0535, 0.060), vee = cone([0, yS - 0.050, 0.092], [0, yS + 0.03, 0.055], 0.0015, 0.028);
        const whole = (x, y, z) => side[x > 0 ? 'L' : 'R'].G(x, y, z), open = (x, y, z) => Math.min(neckCut(x, y, z), vee(x, y, z)), top = (x, y, z) => { const d = whole(x, y, z); return smax(smax(d, side[x > 0 ? 'L' : 'R'].edge(x, y, z), 0.003), -neckHole(open(x, y, z), d, z), 0.002); };
        layer('top').add(sculpt(top, [-0.20, hip + 0.095, -0.16, 0.20, yS + 0.045, 0.17], 0.0098), { color: '#ffffff', w: torsoW, soft: chestSoft });
        const neckband = collar({ on: whole, gap: 0.40, y: yS - 0.004, rise: 0.028, h: 0.030, drop: 0.004, point: 0.016, flare: 0.010, rx: 0.0560, rf: 0.065, rb: 0.052, cz: -0.022, spread: 0.008, out: 0.010 });
        layer('top').add(neckband.part, { color: '#e8edf3', w: torsoW }); layer('top').add(neckband.hem, { color: '#ffffff', w: torsoW });
        neckEdge(c, body, open, '#e8edf3');
        // rolled edge round each armhole
        for (const s of ['L', 'R']) {
          const o = side[s], k = arm[s].k, pts = [], y0 = yS - 0.075, n = 56, X = (y, z) => { let l = 0.09, h = 0.20; for (let i = 0; i < 18; i++) { const m = (l + h) / 2; if (o.edge(k * m, y, z) < 0) l = m; else h = m; } return l; };
          for (let q = 0; q <= n; q++) { const a = q / n * TAU, cy = Math.cos(a), cz = Math.sin(a); let l = 0, h = 0.13; for (let i = 0; i < 16; i++) { const m = (l + h) / 2, y = y0 + cy * m, z = cz * m; if (o.G(k * X(y, z), y, z) < 0) l = m; else h = m; } const y = y0 + cy * l, z = cz * l; pts.push([k * X(y, z), y, z]); }
          layer('top').add(tube({ pts, r: pts.map(() => 0.0026), n: 7, m: n * 2, cap: 0 }), { color: '#e8edf3', w: torsoW, soft: chestSoft });
        }
        // zip and its puller
        const zip = [], y0 = yS - 0.052, y1 = hip + 0.125; for (let q = 0; q <= 16; q++) { const y = lerp(y0, y1, q / 16); zip.push([0, y, face(body, 0, y, 1) + 0.0008]); }
        layer('metal').add(tube({ pts: zip, r: zip.map(() => [0.0028, 0.0012]), n: 6, m: 40 }), { color: '#d5dbe3', w: torsoW, soft: chestSoft }); layer('metal').add(tube({ pts: [[0, y0 + 0.002, zip[0][2] + 0.003], [0, y0 - 0.018, face(body, 0, y0 - 0.018, 1) + 0.0035]], r: [[0.0028, 0.0012], [0.0036, 0.0012]], n: 8, m: 3 }), { color: '#aeb7c2', w: torsoW });
        const pants = trousers(c, { break: -0.016, seat: [[-0.10, 0.148, 0.097, 0.110], [-0.04, 0.163, 0.105, 0.124], [0.02, 0.161, 0.103, 0.121], [0.07, 0.143, 0.097, 0.106], [0.115, 0.1265, 0.0910, 0.0910], [0.138, 0.1235, 0.0900, 0.0875]], leg: [[0, 0, 0.086, 0.088, 0.092], [0.25, 0, 0.0810, 0.0830, 0.0840], [0.55, 0, 0.0700, 0.0720, 0.0710], [0.85, 0, 0.0600, 0.0625, 0.0585], [1, 0, 0.0570, 0.0590, 0.0560], [1, 0.25, 0.0550, 0.0525, 0.0625], [1, 0.55, 0.0490, 0.0490, 0.0530], [1, 0.85, 0.0450, 0.0470, 0.0460], [1, 1, 0.0455, 0.0495, 0.0455]] });
        belt(c, pants, hip + 0.118, 0.0110, '#23406e', '#d5dbe3', hipW);
        shoes(c, { main: '#f1f4f7', panel: '#3f7fc0', sole: '#ffffff', rand: '#3f7fc0', lace: '#ffffff' });
        // glasses: thin rounded frames that follow the face
        const S = D.headH / 22.3, E = D.face.E, col = '#2b3448', put = (x, y, z) => [x * S, c.yK + y * S, D.hz + z * S], M = layer('metal'), zAt = x => 9.15 - 0.050 * x * x;
        for (const k of [1, -1]) {
          const pts = [], cx = 3.28; for (let q = 0; q <= 36; q++) { const a = q / 36 * TAU, co = Math.cos(a), si = Math.sin(a), x = cx + Math.sign(co) * Math.pow(Math.abs(co), 0.62) * 2.28, y = E.ey - 0.10 + Math.sign(si) * Math.pow(Math.abs(si), 0.62) * (si > 0 ? 1.30 : 1.48); pts.push(put(k * x, y, zAt(x))); }
          M.add(tube({ pts, r: pts.map((p, q) => Math.sin(q / 36 * TAU) > 0.1 ? 0.00125 : 0.00085), n: 6, m: 72, cap: 0 }), { color: col, w: 'head' });
          M.add(tube({ pts: [put(k * 5.55, E.ey + 0.55, zAt(5.55)), put(k * 6.95, E.ey + 0.62, 6.0), put(k * 7.35, E.ey + 0.40, 1.0), put(k * 7.15, E.ey - 0.2, -2.2), put(k * 7.05, E.ey - 1.5, -3.2)], r: [0.0012, 0.0012, 0.0011, 0.0012, 0.0012], n: 6, m: 20 }), { color: col, w: 'head' });
          layer('lens').add(surf(10, 8, (u, v, o) => { const a = lerp(-1, 1, u), b = lerp(-1, 1, v), x = cx + a * 2.2 * Math.pow(1 - 0.35 * Math.pow(Math.abs(b), 6), 0.5), y = E.ey - 0.14 + b * 1.34 * Math.pow(1 - 0.35 * Math.pow(Math.abs(a), 6), 0.5); o.set(...put(k * x, y, zAt(x) + 0.05)); }, true), { color: '#ffffff', w: 'head' });
        }
        M.add(tube({ pts: [put(-1.02, E.ey + 0.42, zAt(1)), put(0, E.ey + 0.66, zAt(0) + 0.15), put(1.02, E.ey + 0.42, zAt(1))], r: [0.0011, 0.0011, 0.0011], n: 6, m: 10 }), { color: col, w: 'head' });
        // hair tie
        const t = HAIR.mika.tie; M.add(surf(24, 8, (u, v, o) => { const a = u * TAU, b = v * TAU, r = 0.95 + 0.26 * Math.cos(b); o.set(...put(t[0] + Math.cos(a) * r * 1.1, t[1] - 0.55 + 0.30 * Math.sin(b), t[2] - 0.75 + Math.sin(a) * r)); }), { color: '#d5dbe3', w: 'head' });
      },
      materials(c) {
        const { D, yS, yC } = c, hip = D.hip, area = [-0.22, hip + 0.08, 0.44, yS + 0.06 - hip - 0.08], blue = '#8fbfe2', deep = '#3f7fc0';
        const s = garment(area, blue, (t, back) => {
          t.both(k => {
            t.fill('#e3e8ee', [[k * 0.103, yS - 0.17], [k * 0.22, yS - 0.13], [k * 0.22, hip], [k * 0.090, hip], [k * 0.103, yS - 0.17, k * 0.070, yC - 0.03]]); t.line([[k * 0.090, hip], [k * 0.103, yS - 0.17, k * 0.070, yC - 0.03]], 0.0034, deep); t.seam([[k * 0.094, hip], [k * 0.107, yS - 0.17, k * 0.074, yC - 0.03]]);
            t.seam([[k * 0.030, yS - 0.050], [k * 0.145, yS - 0.075, k * 0.09, yS - 0.072]], [0, 0.003]);
            t.fold(k * 0.135, yS - 0.135, k * 0.075, yS - 0.085, k * 0.008, 0.012, 0.50); t.fold(k * 0.132, yS - 0.160, k * 0.085, yS - 0.135, k * 0.006, 0.010, 0.40);
            if (!back) { t.fold(k * 0.115, yC + 0.045, k * 0.080, yC - 0.090, k * -0.014, 0.014, 0.44); t.fold(k * 0.066, yC + 0.015, k * 0.050, yC - 0.110, k * 0.010, 0.013, 0.38); } else { t.fold(k * 0.105, yC + 0.080, k * 0.030, yC - 0.050, k * 0.020, 0.016, 0.44); t.fold(k * 0.115, yC + 0.010, k * 0.040, yC - 0.095, k * 0.016, 0.014, 0.40); }
            t.fold(k * 0.120, hip + 0.142, k * 0.038, hip + 0.164, k * 0.010, 0.010, 0.34); t.fold(k * 0.118, hip + 0.174, k * (back ? 0.020 : 0.050), hip + 0.168, k * -0.012, 0.012, 0.30); t.fold(k * 0.116, hip + 0.210, k * (back ? 0.045 : 0.068), hip + 0.182, k * 0.010, 0.010, 0.24);
            t.shade(k * 0.140, yS - 0.145, 0.045, 0.050, 0.30); if (!back) t.shade(k * 0.064, yC + 0.010, 0.056, 0.024, 0.16);
          });
          t.shade(0, hip + 0.105, 0.16, 0.035, 0.28); t.shade(0, yS - 0.004, 0.085, 0.030, 0.26);
          if (!back) { t.line([[0, yS], [0, hip]], 0.013, 'rgba(255,255,255,.55)'); t.seam([[0.0075, yS], [0.0075, hip]]); t.seam([[-0.0075, yS], [-0.0075, hip]]); } else t.line([[-0.012, yS - 0.036], [0.012, yS - 0.036]], 0.0022, deep);
        });
        const legs = legSheet(c, '#dfe2e6', 'rgba(40,50,70,'); legs.knit = 1;
        return { top: cloth(Object.assign({ knit: 0, size: 0.0085, depth: 0.034 }, s)), bottom: cloth(Object.assign({ size: 0.0065, depth: 0.032, base: { roughness: 0.78 } }, legs)), lens: new THREE.MeshPhysicalMaterial({ color: '#dfeeff', transparent: true, opacity: 0.13, roughness: 0.04, specularIntensity: 1, clearcoat: 1, clearcoatRoughness: 0.02, depthWrite: false, side: THREE.DoubleSide }) };
      }
    },

    // Charcoal polo with a red shoulder panel, black tailored trousers.
    kaito: {
      arm: 0.0535, sleeve: 0.115, accent: '#b5312c',
      wear(c) {
        const { D, yS, yC, arm, chestSoft, torsoW, hipW, layer } = c, F = v3(0, 0, 1), hip = D.hip;
        const pec = [1, -1].map(k => egg(k * 0.080, yC + 0.112, 0.062, 0.086, 0.066, 0.052)), lat = [1, -1].map(k => egg(k * 0.118, yC + 0.055, -0.045, 0.062, 0.120, 0.055));
        const body = torso(c, [[0.150, 0.148, 0.103, 0.104], [0.230, 0.1480, 0.1030, 0.1030], [0.340, 0.1510, 0.1060, 0.1060], [0.480, 0.1630, 0.1130, 0.1150], [0.630, 0.1770, 0.1170, 0.1220], [0.760, 0.1850, 0.1130, 0.1250], [0.860, 0.1770, 0.1020, 0.1200, -0.005], [0.930, 0.1570, 0.0860, 0.1100, -0.010], [0.980, 0.1270, 0.0750, 0.0970, -0.016], [1.015, 0.1020, 0.0670, 0.0820, -0.022], [1.055, 0.0745, 0.0610, 0.0680, -0.028]],
          (x, y, z, d) => smin(smin(d, x > 0 ? pec[0](x, y, z) : pec[1](x, y, z), 0.050), x > 0 ? lat[0](x, y, z) : lat[1](x, y, z), 0.05)); c.trunk = body;
        const sl = ['L', 'R'].map(s => c.limb(arm[s].sh, arm[s].dir, F, [[-0.048, 0.030, 0.056, 0.050, 0.052], [0.0, 0.0480, 0.0600, 0.0600, 0.0620], [0.06, 0.0600, 0.0620, 0.0660, 0.0670], [0.12, 0.0620, 0.0620, 0.0660, 0.0660], [0.172, 0.0620, 0.0630, 0.0660, 0.0660]], { round: 0.0025 }));
        const neckCut = cone([0, yS - 0.012, -0.022], [0, yS + 0.13, -0.032], 0.0660, 0.073), vee = cone([0, yS - 0.066, 0.110], [0, yS + 0.03, 0.062], 0.0015, 0.034);
        const whole = (x, y, z) => smin(body(x, y, z), sl[x > 0 ? 0 : 1](x, y, z), 0.065), open = (x, y, z) => Math.min(neckCut(x, y, z), vee(x, y, z)), top = (x, y, z) => { const d = whole(x, y, z); return smax(d, -neckHole(open(x, y, z), d, z), 0.002); };
        layer('top').add(sculpt(top, [-0.40, hip + 0.092, -0.19, 0.40, yS + 0.050, 0.19], 0.0120), { color: '#ffffff', w: torsoW, soft: chestSoft });
        neckEdge(c, body, open, '#2b2e34'); const neckband = collar({ on: whole, gap: 0.50, y: yS - 0.004, rise: 0.030, h: 0.030, drop: 0.008, point: 0.024, flare: 0.013, rx: 0.0695, rf: 0.079, rb: 0.064, cz: -0.026, spread: 0.012, out: 0.012 });
        layer('top').add(neckband.part, { color: '#23262b', w: torsoW }); layer('top').add(neckband.hem, { color: '#b5312c', w: torsoW });
        for (const s of ['L', 'R']) layer('trim').add(cuffBand(arm[s], 0.1725, [0.0626, 0.0660], 0.0130), { color: '#b5312c', w: torsoW });
        for (let q = 0; q < 3; q++) buttonAt(layer('trim'), body, 0, yS - 0.046 - q * 0.036, 0.0062, '#6b7077', torsoW);
        const pants = trousers(c, { break: -0.018, h: 0.0140, seat: [[-0.10, 0.164, 0.110, 0.120], [-0.04, 0.176, 0.114, 0.130], [0.02, 0.174, 0.112, 0.127], [0.07, 0.163, 0.109, 0.117], [0.110, 0.1540, 0.1070, 0.1090], [0.134, 0.1515, 0.1065, 0.1070]], leg: [[0, 0, 0.097, 0.100, 0.105], [0.25, 0, 0.0920, 0.0940, 0.0960], [0.55, 0, 0.0815, 0.0840, 0.0820], [0.85, 0, 0.0715, 0.0740, 0.0700], [1, 0, 0.0685, 0.0715, 0.0680], [1, 0.25, 0.0665, 0.0640, 0.0730], [1, 0.55, 0.0610, 0.0600, 0.0650], [1, 0.85, 0.0570, 0.0580, 0.0580], [1, 1, 0.0575, 0.0615, 0.0570]] });
        belt(c, pants, hip + 0.112, 0.0130, '#17181b', '#b9c0c9', hipW);
        shoes(c, { main: '#17191d', panel: '#eceff2', sole: '#e9ecef', rand: '#b5312c', lace: '#eceff2' });
      },
      materials(c) {
        const { D, yS, yC } = c, hip = D.hip, area = [-0.42, hip + 0.07, 0.84, yS + 0.06 - hip - 0.07], red = '#a82a26';
        const s = garment(area, '#3a3e45', (t, back) => {
          t.both(k => {
            if (k > 0) { t.fill(red, [[k * 0.062, yS + 0.05], [k * 0.42, yS + 0.05], [k * 0.42, yS - 0.20], [k * 0.215, yS - 0.150], [k * 0.062, yS - 0.062, k * 0.140, yS - 0.085]]); t.line([[k * 0.215, yS - 0.150], [k * 0.062, yS - 0.062, k * 0.140, yS - 0.085]], 0.0030, '#e6e8eb'); }
            t.seam([[k * 0.219, yS - 0.154], [k * 0.062, yS - 0.067, k * 0.144, yS - 0.090]], [0, -0.003]); t.seam([[k * 0.172, yS - 0.02], [k * 0.180, yS - 0.16, k * 0.146, yS - 0.09]], [k * 0.004, 0]);
            t.fill('#2b2e34', [[k * 0.150, yS - 0.19], [k * 0.42, yS - 0.21], [k * 0.42, hip], [k * 0.128, hip], [k * 0.150, yS - 0.19, k * 0.112, yC - 0.02]]); t.seam([[k * 0.130, hip], [k * 0.152, yS - 0.19, k * 0.114, yC - 0.02]]);
            t.fold(k * 0.185, yS - 0.145, k * 0.100, yS - 0.095, k * 0.012, 0.015, 0.55); t.fold(k * 0.180, yS - 0.175, k * 0.110, yS - 0.155, k * 0.008, 0.013, 0.45);
            if (!back) { t.fold(k * 0.160, yC + 0.055, k * 0.090, yC - 0.090, k * -0.018, 0.018, 0.45); t.fold(k * 0.095, yC + 0.040, k * 0.065, yC - 0.110, k * 0.014, 0.017, 0.40); } else { t.fold(k * 0.150, yC + 0.090, k * 0.035, yC - 0.060, k * 0.026, 0.020, 0.48); t.fold(k * 0.155, yC + 0.010, k * 0.050, yC - 0.110, k * 0.020, 0.018, 0.42); t.fold(k * 0.080, yC + 0.140, k * 0.065, yC + 0.010, k * 0.014, 0.018, 0.30); }
            t.fold(k * 0.156, hip + 0.136, k * 0.045, hip + 0.164, k * 0.012, 0.012, 0.38); t.fold(k * 0.154, hip + 0.176, k * (back ? 0.025 : 0.062), hip + 0.170, k * -0.014, 0.014, 0.34); t.fold(k * 0.152, hip + 0.220, k * (back ? 0.055 : 0.086), hip + 0.186, k * 0.012, 0.012, 0.28);
            t.fold(k * 0.225, yS - 0.070, k * 0.275, yS - 0.165, k * 0.010, 0.013, 0.42); t.fold(k * 0.195, yS - 0.105, k * 0.255, yS - 0.190, k * -0.008, 0.012, 0.38); t.shade(k * 0.185, yS - 0.165, 0.06, 0.06, 0.30);
          });
          t.shade(0, hip + 0.10, 0.20, 0.05, 0.30); t.shade(0, yS - 0.004, 0.10, 0.035, 0.30);
          if (!back) { const w2 = 0.0150, b = yS - 0.148; t.fill('#2b2e34', [[-w2, yS + 0.04], [w2, yS + 0.04], [w2, b], [-w2, b]]); t.seam([[w2, yS + 0.02], [w2, b], [-w2, b], [-w2, yS + 0.02]], [0, 0.0016]); t.line([[-0.098, yS - 0.142], [-0.076, yS - 0.142]], 0.0030, '#d8dbdf'); }
          else { t.line([[-0.016, yS - 0.045], [0.016, yS - 0.045]], 0.0026, '#d8dbdf'); t.seam([[-0.15, yS - 0.075], [0.15, yS - 0.075, 0, yS - 0.090]], [0, 0.003]); }
        });
        const legs = legSheet(c, '#2a2c31', 'rgba(0,0,0,'); legs.knit = 1;
        return { top: cloth(Object.assign({ knit: 0, size: 0.0085, depth: 0.040, base: { sheen: 0.25 } }, s)), bottom: cloth(Object.assign({ size: 0.0065, depth: 0.034, base: { roughness: 0.80, sheen: 0.3 } }, legs)) };
      }
    }
  };

  // ---------------------------------------------------------------------------------------------
  // Clubs, biscuit, cup
  // ---------------------------------------------------------------------------------------------
  // Heads are made in ground space (x = target, y up, z towards the toe) with the origin on the face at ball height.
  // toClub turns that into club space, where the grip is the origin. Returns one geometry per material.
  function buildClub(kind, accent, toClub) {
    const L = CLUBS[kind].len, M = new THREE.Matrix4().compose(v3(0, -L, 0), toClub, v3(1, 1, 1)), G = v3(0, 0, 0).applyMatrix4(M.clone().invert()); // G = grip, seen from the head
    const paint = makeBuilder(null), steel = makeBuilder(null), rubber = makeBuilder(null), sole = -BALL_Y + 0.0015;
    let neck; // where the shaft leaves the head
    if (kind === 'driver' || kind === 'wood') {
      const s = kind === 'driver' ? 1 : 0.80, loft = kind === 'driver' ? 0.17 : 0.27, c = sole + 0.030 * s, back = egg(-0.050 * s, c + 0.001 * s, 0.006 * s, 0.056 * s, 0.0285 * s, 0.0600 * s), front = egg(-0.020 * s, c - 0.001, 0.004 * s, 0.040 * s, 0.0290 * s, 0.0560 * s);
      const f = (x, y, z) => { const d = smin(back(x, y, z), front(x, y, z), 0.02 * s), face = x + (y - c) * Math.tan(loft) + (z * z + (y - c) * (y - c)) * 1.6; return smax(smax(d, face * Math.cos(loft), 0.0035), sole - y, 0.005); };
      const part = sculpt(f, [-0.115 * s, sole - 0.004, -0.066 * s, 0.012, sole + 0.066 * s, 0.074 * s], 0.0050 * s), isFace = q => part.n[q * 3] > 0.80, split = keep => { const g = { p: part.p.slice(), n: part.n.slice(), i: [], w: null }; for (let k = 0; k < part.i.length; k += 3) { const a = part.i[k], b = part.i[k + 1], d = part.i[k + 2], on = isFace(a) + isFace(b) + isFace(d) > 1 || (part.p[a * 3 + 1] + part.p[b * 3 + 1] + part.p[d * 3 + 1]) / 3 < sole + 0.012 * s; if (on === keep) g.i.push(a, b, d); } return g; };
      paint.add(split(false), { color: (x, y, z) => Math.abs(y - (c - 0.004 * s)) < 0.0026 * s ? accent : '#14171d', m: M }); steel.add(split(true), { color: (x, y) => x > -0.012 ? '#9aa3ae' : '#787f8a', m: M });
      for (let q = -3; q <= 3; q++) { const y = c + q * 0.0062 * s; rubber.add(tube({ pts: [[0.0012 - (y - c) * Math.tan(loft) - 0.0011, y, -0.020 * s], [0.0014 - (y - c) * Math.tan(loft), y, 0], [0.0012 - (y - c) * Math.tan(loft) - 0.0011, y, 0.020 * s]], r: [0.0005, 0.0005, 0.0005], n: 4, m: 4, cap: 0 }), { color: '#22262c', m: M }); }
      paint.add(tube({ pts: [[-0.022 * s, c + 0.0282 * s, 0.004], [-0.034 * s, c + 0.0292 * s, 0.004]], r: [[0.0014, 0.0006], [0.0004, 0.0004]], n: 6, m: 2, ref: [0, 1, 0] }), { color: '#e8edf2', m: M });
      neck = v3(-0.018 * s, c + 0.014 * s, -0.046 * s);
    } else if (kind === 'putter') {
      const c = sole + 0.0125, body = (x, y, z) => { const blade = box(-0.0085, c, 0.002, 0.0085, 0.0125, 0.052, 0.0025)(x, y, z), wing = box(-0.034, c - 0.0045, 0.002, 0.026, 0.0080, 0.036 , 0.006)(x, y, z), slot = box(-0.045, c + 0.008, 0.002, 0.022, 0.010, 0.013, 0.004)(x, y, z); return smax(smin(blade, wing, 0.004), -slot, 0.002); };
      steel.add(sculpt(body, [-0.066, sole - 0.004, -0.056, 0.004, sole + 0.030, 0.060], 0.0038), { color: '#8d959f', m: M });
      paint.add(tube({ pts: [[-0.054, c - 0.0010, 0.002], [-0.022, c - 0.0010, 0.002]], r: [[0.0016, 0.0006], [0.0016, 0.0006]], n: 6, m: 1, ref: [0, 1, 0] }), { color: '#f2f5f8', m: M }); paint.add(tube({ pts: [[-0.015, c + 0.0126, 0.002], [-0.002, c + 0.0126, 0.002]], r: [[0.0011, 0.0005], [0.0011, 0.0005]], n: 6, m: 1, ref: [0, 1, 0] }), { color: accent, m: M });
      neck = v3(-0.012, c + 0.010, -0.036);
    } else {
      const wedge = kind === 'wedge', loft = wedge ? 0.82 : 0.50, cl = Math.cos(loft), sl = Math.sin(loft), h0 = -(BALL_Y - 0.002) / cl * 0.98; // height is measured up the face
      const f = (x, y, z) => {
        const a = x * cl + y * sl, h = -x * sl + y * cl, t = smooth(h0, 0.030, h), th = lerp(wedge ? 0.0105 : 0.0092, 0.0030, Math.pow(t, 0.55)), topL = lerp(-0.002, wedge ? 0.034 : 0.030, smooth(-0.046, 0.030, z)), toe = Math.hypot(Math.max(0, z - 0.012), Math.max(0, h - 0.002)) - 0.031;
        let d = smax(h - topL, smax(z - 0.041, -0.044 - z, 0.006), 0.010); d = smax(d, toe, 0.008); d = smax(d, h0 + (z * z) * 1.4 - h, 0.004); d = smax(d, Math.abs(a + th / 2) - th / 2, 0.0014);
        const hole = Math.max(Math.abs(z - 0.002) - 0.027 - (h - 0.004) * 0.25, Math.max(h0 + 0.0125 - h, h - topL + 0.0050)); return smax(d, -smax(hole, a + 0.0036, 0.002), 0.0015); // cavity back
      };
      steel.add(sculpt(f, [-0.045, sole - 0.006, -0.050, 0.030, 0.046, 0.048], 0.0036), { color: (x, y, z) => { const a = x * cl + y * sl; return a > -0.0012 && Math.abs(z) < 0.024 ? '#7f8791' : '#aeb6c0'; }, m: M });
      for (let q = 0; q < 8; q++) { const h = -0.018 + q * 0.0045, x = -h * sl + 0.0003 * cl, y = h * cl + 0.0003 * sl; rubber.add(tube({ pts: [[x, y, -0.022], [x, y, lerp(0.022, 0.026, q / 7)]], r: [0.00045, 0.00045], n: 4, m: 1, cap: 0 }), { color: '#3a4048', m: M }); }
      { const h = 0.001, x = -h * sl - 0.0042 * cl, y = h * cl - 0.0042 * sl; paint.add(tube({ pts: [[x, y, -0.012], [x, y, 0.016]], r: [[0.0040, 0.0006], [0.0040, 0.0006]], n: 8, m: 1, ref: [-cl, -sl, 0] }), { color: accent, m: M }); }
      neck = v3(-0.006, -0.012, -0.043);
    }
    // hosel, ferrule, shaft with steps, grip
    const up = G.clone().sub(neck).normalize(), at = q => neck.clone().addScaledVector(up, q), total = G.distanceTo(neck), iron = kind === 'iron' || kind === 'wedge', hl = iron ? 0.052 : kind === 'putter' ? 0.030 : 0.024;
    (iron || kind === 'putter' ? steel : paint).add(tube({ pts: [at(-0.004), at(hl * 0.4), at(hl)], r: [iron ? 0.0085 : 0.0082, 0.0070, 0.0068], n: 14, m: 6, cap: 2 }), { color: iron || kind === 'putter' ? '#aeb6c0' : '#14171d', m: M });
    rubber.add(tube({ pts: [at(hl), at(hl + 0.010), at(hl + 0.024)], r: [0.0071, 0.0068, 0.0050], n: 14, m: 4, cap: 1 }), { color: '#0f1114', m: M }); rubber.add(tube({ pts: [at(hl + 0.006), at(hl + 0.0085)], r: [0.0073, 0.0072], n: 14, m: 1, cap: 0 }), { color: '#c9ced6', m: M });
    const graphite = kind === 'driver' || kind === 'wood', S = [], R = [], n = 7; for (let q = 0; q <= n; q++) { const t = q / n; S.push(at(lerp(hl + 0.018, total - 0.10, t))); R.push(lerp(0.0046, 0.0070, t)); }
    (graphite ? paint : steel).add(tube({ pts: S, r: R, n: 12, m: n * 2, cap: 1 }), { color: graphite ? (x, y, z, u, v) => v > 0.80 && v < 0.9 ? accent : v < 0.10 ? '#d8dde4' : '#1b2028' : '#c3cad3', m: M });
    if (!graphite) for (let q = 1; q < 9; q++) { const t = q / 9; steel.add(tube({ pts: [at(lerp(hl + 0.10, total - 0.16, t)), at(lerp(hl + 0.10, total - 0.16, t) + 0.002)], r: [lerp(0.0052, 0.0072, t), lerp(0.0052, 0.0072, t)], n: 12, m: 1, cap: 1 }), { color: '#dde2e8', m: M }); }
    const g = q => at(total + q); // q = distance above the grip point
    rubber.add(tube({ pts: [g(-0.150), g(-0.146), g(-0.02), g(0.10), g(0.128)], r: [0.0086, 0.0098, 0.0122, 0.0140, 0.0146], n: 16, m: 24, cap: 2 }), { color: '#17191d', m: M });
    for (let q = 0; q < 12; q++) rubber.add(tube({ pts: [g(-0.135 + q * 0.021), g(-0.1335 + q * 0.021)], r: [lerp(0.0104, 0.0148, q / 11), lerp(0.0104, 0.0148, q / 11)], n: 16, m: 1, cap: 0 }), { color: q % 4 === 1 ? accent : '#2b2f36', m: M });
    rubber.add(tube({ pts: [g(0.126), g(0.131)], r: [0.0151, 0.0149], n: 16, m: 1, cap: 2 }), { color: '#2b2f36', m: M });
    return { paint: paint.build(), steel: steel.build(), rubber: rubber.build() };
  }

  // A normal-size chocolate chip biscuit in the xy plane, bitten from +x. bites = 0..2.
  function buildBiscuit(bites) {
    const B = makeBuilder(null), R = 0.031, ox = -0.45 * R, cuts = [], rnd = rng(9), bump3 = []; for (let q = 0; q < 26; q++) bump3.push([(rnd() - 0.5) * 2 * R, (rnd() - 0.5) * 2 * R, 0.004 + rnd() * 0.006, 0.0005 + rnd() * 0.0012]);
    if (bites >= 1) for (const y of [-0.40, 0.02, 0.44]) cuts.push([1.02 * R, y * R, 0.40 * R]);
    if (bites >= 2) for (const y of [-0.80, -0.32, 0.20, 0.72]) cuts.push([0.52 * R, y * R, 0.42 * R]);
    const edge = a => {
      const dx = Math.cos(a), dy = Math.sin(a), Ra = R * (1 + 0.018 * Math.sin(a * 5 + 1) + 0.012 * Math.sin(a * 9)); let t = -ox * dx + Math.sqrt(Math.max(0, ox * ox * dx * dx - ox * ox + Ra * Ra));
      for (const c of cuts) { const cx = c[0] - ox, b = cx * dx + c[1] * dy, q = b * b - cx * cx - c[1] * c[1] + c[2] * c[2]; if (q > 0 && b - Math.sqrt(q) > 0) t = Math.min(t, b - Math.sqrt(q)); }
      return t;
    };
    const pr = [0.001, 0.55, 0.88, 1, 1, 0.9, 0.5, 0.001], pz = [0.0058, 0.0056, 0.0045, 0.0014, -0.0022, -0.0044, -0.0048, -0.0048];
    B.add(surf(64, 16, (u, v, o) => { const a = u * TAU, r = clamp(cr(pr, v * 7), 0.001, 1.0) * edge(a); o.set(ox + Math.cos(a) * r, Math.sin(a) * r, cr(pz, v * 7)); if (o.z > 0) for (const b of bump3) o.z += b[3] * gauss(Math.hypot(o.x - b[0], o.y - b[1]), b[2]); }), { color: (x, y, z) => { const r = Math.hypot(x, y) / R, n = Math.sin(x * 900) * Math.sin(y * 800 + x * 300); return z < -0.002 ? '#9c6a38' : r > 0.90 ? '#a06c3a' : n > 0.35 ? '#c08a50' : '#b57f48'; } });
    [[-0.55, 0.35], [-0.2, -0.55], [-0.62, -0.28], [-0.08, 0.12], [0.02, 0.66], [0.42, 0.30], [0.36, -0.42], [0.70, -0.04], [-0.3, 0.72], [-0.32, -0.12]].forEach((c, i) => { const x = c[0] * R, y = c[1] * R; if (Math.hypot(x - ox, y) + 0.003 < edge(Math.atan2(y, x - ox))) B.add(ball(x, y, 0.0052, 0.0036 - (i % 3) * 0.0005, 0.0031, 0.0021, 8), { color: '#3a2013' }); });
    return B.build();
  }
  // Travel cup, opening up +y, origin in the middle.
  function buildCup(accent) {
    const B = makeBuilder(null), col = (x, y) => y > 0.050 ? '#22262c' : y > -0.022 && y < 0.026 ? accent : '#eef0f2';
    B.add(orient(lathe([[0.001, -0.060], [0.0265, -0.060], [0.0285, -0.057], [0.0310, -0.022], [0.0322, -0.022], [0.0345, 0.026], [0.0335, 0.026], [0.0350, 0.050], [0.0372, 0.0505], [0.0372, 0.0560], [0.0335, 0.0590], [0.0310, 0.0560], [0.001, 0.0555]], 28)), { color: col, flat: false });
    return B.build();
  }
  // ---------------------------------------------------------------------------------------------
  // Animation channels. One flat list of numbers describes a whole pose, so poses can be blended.
  // Angles in radians. Yaw + = turning towards the target, pitch + = leaning forward, roll + = leaning away from the target.
  // ---------------------------------------------------------------------------------------------
  const NAMES = ['hx', 'hy', 'hz', 'hyaw', 'hpit', 'hrol', 'cpit', 'crol', 'cyaw', 'nyaw', 'npit', 'nrol',
    'gx', 'gy', 'gz',            // grip centre from the middle of the shoulders, in arm lengths
    'phi', 'psi',                // shaft angle around the swing plane (0 = at the ball, + = backswing) and off the plane
    'lx', 'ly', 'lz', 'lyaw', 'lheel', 'rx', 'ry', 'rz', 'ryaw', 'rheel', // feet: offset, turn, heel lift about the toe
    'lock',                      // 1 = the club head is held exactly at the ball
    'wl', 'wr',                  // how much each hand is on the club
    'flx', 'fly', 'flz', 'frx', 'fry', 'frz', // free hands, metres from the middle of the shoulders
    'shl', 'shr',                // shoulder shrug, metres
    'shf',                       // lead shoulder slid forward round the ribs, metres
    'eal', 'ear',                // elbow swivel about the line from shoulder to hand, + = lifted out and away from the body
    'turn', 'lift'];             // whole body turn, and jump height
  const C = {}; NAMES.forEach((n, i) => { C[n] = i; });
  const NC = NAMES.length;
  const ANG = new Set(['hyaw', 'hpit', 'hrol', 'cpit', 'crol', 'cyaw', 'nyaw', 'npit', 'nrol', 'phi', 'psi', 'lyaw', 'lheel', 'ryaw', 'rheel', 'turn', 'eal', 'ear']);
  // Key pose = a copy of `base` with some channels replaced. Angles are written in degrees.
  function key(base, o) { const k = new Float64Array(base); for (const n in o) k[C[n]] = ANG.has(n) ? o[n] * RAD : o[n]; return k; }

  // Smooth track through key poses that never overshoots (monotone cubic). list: [[time, key], ...]
  function makeTrack(list) {
    const T = list.map(q => q[0]), K = list.map(q => q[1]), n = T.length, S = K.map(() => new Float64Array(NC));
    for (let c = 0; c < NC; c++) {
      const d = []; for (let i = 0; i < n - 1; i++) d.push((K[i + 1][c] - K[i][c]) / (T[i + 1] - T[i]));
      S[0][c] = d[0]; S[n - 1][c] = d[n - 2];
      for (let i = 1; i < n - 1; i++) {
        const a = d[i - 1], b = d[i], h0 = T[i] - T[i - 1], h1 = T[i + 1] - T[i];
        S[i][c] = a * b <= 0 ? 0 : 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
      }
    }
    return { T, K, S };
  }
  function readTrack(tr, t, out) {
    const T = tr.T, n = T.length; t = clamp(t, T[0], T[n - 1]);
    let i = 0; while (i < n - 2 && t > T[i + 1]) i++;
    const h = T[i + 1] - T[i], s = (t - T[i]) / h, s2 = s * s, s3 = s2 * s;
    const a = 2 * s3 - 3 * s2 + 1, b = (s3 - 2 * s2 + s) * h, c = 3 * s2 - 2 * s3, d = (s3 - s2) * h;
    const k0 = tr.K[i], k1 = tr.K[i + 1], m0 = tr.S[i], m1 = tr.S[i + 1];
    for (let q = 0; q < NC; q++) out[q] = a * k0[q] + b * m0[q] + c * k1[q] + d * m1[q];
  }


  // ---------------------------------------------------------------------------------------------
  const CACHE = {}; // shapes and pictures are made once per golfer and reused
  function create(classId, opts) {
    opts = opts || {};
    const cls = WP.config.classes[classId] || WP.config.classes.balanced;
    const D = CHARS[cls.id], style = D.style, trash = [], keep = q => { trash.push(q); return q; };
    const parts = CACHE[D.key] || (CACHE[D.key] = (() => { const model = buildModel(D), paint = paintFace(D); return { model, face: texture(paint.skin), faceMix: texture(paint.mix, true), lash: texture(lashCanvas(FACES[D.key].lash)), club: {} }; })());
    const model = parts.model, HS = D.headH / 22.3, F = D.face;

    const group = new THREE.Group(), root = new THREE.Group();
    group.name = 'golfer-' + D.key; group.add(root);

    // ---- meshes ----
    const B = {}; // bones by name
    const bones = model.bones.map(n => { const b = B[n] = new THREE.Bone(); b.name = n; b.position.copy(model.bind[n].p); b.quaternion.copy(model.bind[n].q); root.add(b); return b; });
    const skeleton = keep(new THREE.Skeleton(bones, bones.map(b => { b.updateMatrix(); return b.matrix.clone().invert(); }))), noMove = new THREE.Matrix4();
    const phys = o => new THREE.MeshPhysicalMaterial(Object.assign({ vertexColors: true }, o)), gaze = new THREE.Vector2(), skinM = skinMaterial({});
    const mats = Object.assign({
      face: skinMaterial({ face: parts.face, faceMix: parts.faceMix, box: [FBOX[0] * HS, model.yK + FBOX[1] * HS, FBOX[2] * HS, FBOX[3] * HS] }), skin: skinM, handGrip: skinM, handOpen: skinM, eye: eyeMaterial(F, gaze),
      lash: new THREE.MeshStandardMaterial({ map: parts.lash, transparent: true, side: THREE.DoubleSide, roughness: 0.7, depthWrite: false }), hair: hairMaterial(HAIR[D.key].tint, strandTex()), mane: hairMaterial(HAIR[D.key].tint, maneTex()),
      trim: phys({ roughness: 0.32, side: THREE.DoubleSide }), glove: phys({ roughness: 0.58, sheen: 0.2 }), leather: phys({ roughness: 0.42, clearcoat: 0.25, clearcoatRoughness: 0.35 }), metal: phys({ roughness: 0.28, metalness: 0.9 })
    }, DRESS[D.key].materials(model));
    const mesh = {}, noShadow = { eye: 1, lens: 1, lash: 1, trim: 1, metal: 1, glove: 1, handGrip: 1, handOpen: 1, leather: 1 };
    for (const n in model.geo) {
      const m = mesh[n] = new THREE.SkinnedMesh(keep(model.geo[n]), keep(mats[n])); m.bind(skeleton, noMove); m.frustumCulled = false; m.castShadow = !noShadow[n] && !(n === 'bottom' && model.geo.skirt); m.receiveShadow = n !== 'lash'; root.add(m);
    }
    for (const n in mats) keep(mats[n]); for (const n of ['face', 'faceMix', 'lash']) keep(parts[n]);
    mesh.lash.renderOrder = 2;
    if (mats.lens) mesh.lens.renderOrder = 3;

    // ---- club, biscuit, cup ----
    const clubGroup = new THREE.Group(), clubMats = { paint: keep(phys({ roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.06 })), steel: keep(phys({ roughness: 0.27, metalness: 0.95 })), rubber: keep(phys({ roughness: 0.85 })) }, clubMesh = {};
    for (const n in clubMats) { const m = clubMesh[n] = new THREE.Mesh(undefined, clubMats[n]); m.castShadow = n !== 'rubber'; m.receiveShadow = true; m.frustumCulled = false; clubGroup.add(m); } root.add(clubGroup);
    const prop = (geos, mat) => { const m = new THREE.Mesh(keep(geos[0]), keep(mat)); m.castShadow = m.receiveShadow = true; m.visible = false; m.frustumCulled = false; root.add(m); geos.forEach(keep); return { g: m, show(i) { m.geometry = geos[i]; m.visible = true; } }; };
    const biscuit = prop([buildBiscuit(0), buildBiscuit(1), buildBiscuit(2)], phys({ roughness: 0.9 })), cup = prop([buildCup(cls.color)], phys({ roughness: 0.45, clearcoat: 0.2 }));

    // ---- solver state (body space) ----
    const joint = () => ({ p: new V3(), q: new Quat() });
    const J = { pelvis: joint(), spine: joint(), chest: joint(), neck: joint(), head: joint() };
    const S = new V3(), shL = new V3(), shR = new V3(), grip = new V3(), shaft = new V3(), clubQ = new Quat(), ballP = new V3(), mouth = new V3(), face = new V3();
    const t1 = new V3(), t2 = new V3(), t3 = new V3(), t4 = new V3(), t5 = new V3(), q1 = new Quat(), q2 = new Quat(), q3 = new Quat(), m1 = new THREE.Matrix4();
    const AX = new V3(1, 0, 0), AY = new V3(0, 1, 0), AZ = new V3(0, 0, 1);
    const ARM = D.ua + D.fa + D.hd, SPLIT = 0.043 * D.hand;
    const p0 = new V3(), p1 = new V3(), pn = new V3(), clubQ0 = new Quat(); // swing plane: address direction, backswing direction, normal
    let L = 1, kind = 'driver', putting = false, clubId = 'DR', stance = 0.4, stanceTo = 0.4;

    const euler = (pit, rol, yaw, out) => out.setFromAxisAngle(AX, pit).multiply(q3.setFromAxisAngle(AZ, rol)).multiply(q3.setFromAxisAngle(AY, yaw));

    // Feet first, then hips (lowered if a leg would not reach), then up the spine.
    const foot = [0, 1].map(() => ({ p: new V3(), q: new Quat(), hip: new V3(), toe: new V3(), toeQ: new Quat(), yaw: 0 }));
    function solveBody(ch) {
      const legs = (D.thigh + D.shin) * 0.998, toe = 0.115 * D.foot;
      for (let s = 0; s < 2; s++) {
        const o = s ? C.rx : C.lx, k = s ? -1 : 1, f = foot[s], yaw0 = k * (s ? 9 : 17) * RAD;
        q1.setFromAxisAngle(AY, yaw0); t1.set(0, 0.018, toe).applyQuaternion(q1);
        t1.x += k * stance / 2 + ch[o]; t1.y += ch[o + 1] + ch[C.lift]; t1.z += ch[o + 2]; // toe pivot
        f.toe.copy(t1);
        f.yaw = yaw0 + ch[o + 3];
        f.q.setFromAxisAngle(AY, f.yaw).multiply(q3.setFromAxisAngle(AX, ch[o + 4]));
        f.toeQ.setFromAxisAngle(AY, f.yaw); if (ch[C.lift] > 0.01) f.toeQ.slerp(f.q, smooth(0, 0.08, ch[C.lift])); // toes stay flat while the heel comes up
        f.p.set(0, D.ank - 0.018, -toe).applyQuaternion(f.q).add(t1);
      }
      euler(ch[C.hpit], ch[C.hrol], ch[C.hyaw], J.pelvis.q);
      J.pelvis.p.set(ch[C.hx], D.hip + ch[C.hy] + ch[C.lift], ch[C.hz]);
      for (let pass = 0; pass < 3; pass++) {
        let drop = 0;
        for (let s = 0; s < 2; s++) {
          const f = foot[s]; f.hip.set((s ? -1 : 1) * D.hipW, 0, 0).applyQuaternion(J.pelvis.q).add(J.pelvis.p);
          drop = Math.max(drop, f.hip.distanceTo(f.p) - legs);
        }
        if (drop <= 0) break;
        J.pelvis.p.y -= drop * 1.05;
      }
      euler(ch[C.cpit], ch[C.crol], ch[C.cyaw], J.chest.q);
      J.spine.q.copy(J.pelvis.q).slerp(J.chest.q, 0.5);
      J.spine.p.set(0, D.s1, 0).applyQuaternion(J.pelvis.q).add(J.pelvis.p);
      J.chest.p.set(0, D.s2, 0).applyQuaternion(J.spine.q).add(J.spine.p);
      S.set(0, D.s3, 0).applyQuaternion(J.chest.q).add(J.chest.p);
      shL.set(D.sw - ch[C.shf] * 0.25, -D.sd + ch[C.shl], ch[C.shf]).applyQuaternion(J.chest.q).add(S);
      shR.set(-D.sw, -D.sd + ch[C.shr], 0).applyQuaternion(J.chest.q).add(S);
      // an arm that reaches across or up takes its shoulder along
      t1.set(ch[C.gx], ch[C.gy], ch[C.gz]).applyQuaternion(q2.copy(J.chest.q).invert());
      const cross = smooth(0.05, 0.80, -t1.x) * ch[C.wl], over = smooth(0.05, 0.80, t1.x) * ch[C.wr], high = smooth(-0.35, 0.55, t1.y), reachS = D.sw / 0.153;
      shL.add(t2.set(-0.026 * cross, 0.024 * high * ch[C.wl], 0.024 * cross).multiplyScalar(reachS).applyQuaternion(J.chest.q));
      shR.add(t2.set(0.026 * over, 0.024 * high * ch[C.wr], 0.024 * over).multiplyScalar(reachS).applyQuaternion(J.chest.q));
      // head angles are absolute, so it stays still while the body turns under it
      J.head.q.setFromAxisAngle(AY, ch[C.nyaw]).multiply(q3.setFromAxisAngle(AX, ch[C.npit])).multiply(q3.setFromAxisAngle(AZ, ch[C.nrol]));
      q1.copy(J.chest.q).slerp(J.head.q, 0.45);
      J.neck.q.copy(q1); J.neck.p.set(0, D.s3 + D.s4, 0).applyQuaternion(J.chest.q).add(J.chest.p);
      J.head.p.copy(J.neck.p).add(t1.set(0, D.s5, 0).applyQuaternion(q1));
      mouth.set(0, D.hc + F.M.my * HS, D.hz + 8.9 * HS).applyQuaternion(J.head.q).add(J.head.p);
      face.set(0, 0, 1).applyQuaternion(J.head.q);
    }

    // Shaft direction from its angle in the swing plane, and back again.
    function shaftDir(phi, psi, out) { const c = Math.cos(psi); return out.copy(p0).multiplyScalar(Math.cos(phi) * c).addScaledVector(p1, Math.sin(phi) * c).addScaledVector(pn, Math.sin(psi)); }
    function storeShaft(k, d) { k[C.psi] = Math.asin(clamp(d.dot(pn), -1, 1)); k[C.phi] = Math.atan2(d.dot(p1), d.dot(p0)); }

    // Where a hand sits when it holds the club: centre, wrist and rotation.
    const hands = [0, 1].map(s => ({ c: new V3(), w: new V3(), q: new Quat(), el: new V3(), sh: s ? shR : shL, bone: s ? 'R' : 'L', k: s ? -1 : 1 }));
    function gripHand(s, H, d, h) {
      h.c.copy(H).addScaledVector(d, s ? SPLIT : -SPLIT);
      t1.copy(h.sh).sub(h.c).normalize();           // towards the shoulder
      t2.copy(d).negate();                          // up the shaft
      t3.copy(t1).addScaledVector(t2, -t1.dot(t2)); // across the shaft
      if (t3.lengthSq() < 1e-4) t3.copy(face); t3.normalize();
      h.w.copy(t3).add(t1).normalize().multiplyScalar(D.hd).add(h.c);
      t4.crossVectors(t2, t3);
      h.q.setFromRotationMatrix(m1.makeBasis(t4, t2, t3));
      h.w.addScaledVector(t4, h.k * 0.012 * D.hand); // the wrist sits towards the back of the hand
    }

    function twoBone(a, b, l1, l2, pole, el) {
      t1.copy(b).sub(a); const d = clamp(t1.length(), Math.abs(l1 - l2) + 0.01, (l1 + l2) * 0.9995); t1.normalize();
      const x = (d * d + l1 * l1 - l2 * l2) / (2 * d), y = Math.sqrt(Math.max(0, l1 * l1 - x * x));
      t2.copy(pole).addScaledVector(t1, -pole.dot(t1)).normalize();
      el.copy(a).addScaledVector(t1, x).addScaledVector(t2, y);
    }
    const setBone = (b, p, q) => { b.position.copy(p); b.quaternion.copy(q); };
    const elbowPole = new V3(), kneePole = new V3(), dirV = new V3(), freeP = new V3(), wristV = new V3(), hq = new Quat();

    const bindInv = {}; for (const n of ['uaL', 'uaR', 'thL', 'thR']) bindInv[n] = model.bind[n].q.clone().invert();
    const rollInv = ['L', 'R'].map(n => model.bind['fa' + n].q.clone().invert().multiply(model.bind['ha' + n].q).invert()); // hand against forearm in the rest pose
    let twirl = 0; // extra spin of the club around the hand, for showing off
    let elbowOut = 0, thumbW = 0, openHand = true, lidded = 0; const thumb = new V3(), elbowTo = new V3(); // set by the one-shots, cleared every frame
    function solveLimbs(ch) {
      // club
      grip.set(ch[C.gx], ch[C.gy], ch[C.gz]).multiplyScalar(ARM).add(S);
      shaftDir(ch[C.phi], ch[C.psi], shaft);
      const lockW = ch[C.lock];
      for (let pass = 0; pass < 4; pass++) { // pull the grip in if an arm cannot reach
        let moved = false;
        for (let s = 0; s < 2; s++) if (ch[s ? C.wr : C.wl] > 0.5) {
          const h = hands[s]; gripHand(s, grip, shaft, h);
          t1.copy(h.w).sub(h.sh); const over = t1.length() - (D.ua + D.fa) * 0.998;
          if (over > 0) { grip.addScaledVector(t1.normalize(), -over); moved = true; }
        }
        if (!moved) break;
      }
      if (lockW > 0.001) { // hold the club head at the ball however the body sways
        t1.copy(ballP).sub(grip).normalize();
        t2.copy(ballP).addScaledVector(t1, -L);
        grip.lerp(t2, lockW); shaft.lerp(t1, lockW).normalize();
      }
      clubQ.copy(clubQ0).premultiply(q1.setFromAxisAngle(pn, ch[C.phi]));
      t1.set(0, -1, 0).applyQuaternion(clubQ); clubQ.premultiply(q1.setFromUnitVectors(t1, shaft)); // tilt off the plane
      if (twirl) clubQ.premultiply(q1.setFromAxisAngle(pn, twirl));
      clubGroup.position.copy(grip); clubGroup.quaternion.copy(clubQ);

      for (let s = 0; s < 2; s++) {
        const h = hands[s], w = ch[s ? C.wr : C.wl], o = s ? C.frx : C.flx, k = h.k, n = h.bone;
        // elbows: out and back when the arm hangs, down when it is raised
        if (w < 0.5) dirV.set(ch[o], ch[o + 1], ch[o + 2]).add(S).sub(h.sh); else dirV.copy(grip).sub(h.sh);
        const raised = smooth(-0.95, -0.1, dirV.normalize().y);
        elbowPole.set(k * 0.55, -0.1, -0.7).applyQuaternion(J.chest.q); elbowPole.y -= raised * 1.6;
        if (s && elbowOut) { elbowPole.normalize().lerp(t1.copy(elbowTo).applyQuaternion(J.chest.q), elbowOut); }
        if (w > 0.001) gripHand(s, grip, shaft, h);
        const swivel = ch[s ? C.ear : C.eal]; if (swivel) elbowPole.applyAxisAngle(dirV, k * swivel);
        if (w < 0.999) {
          freeP.set(ch[o], ch[o + 1], ch[o + 2]).add(S);
          t5.copy(h.sh).sub(freeP); const reach = t5.length(), max = (D.ua + D.fa) * 0.995 + D.hd; t5.normalize();
          if (reach > max) freeP.addScaledVector(t5, reach - max);
          wristV.copy(freeP).addScaledVector(t5, D.hd);
          // The hand carries on from the forearm, thumb up. Where the wrist goes depends on the elbow and the other way round, so settle it in a few rounds.
          for (let pass = 0; pass < 6; pass++) {
            twoBone(h.sh, wristV, D.ua, D.fa, elbowPole, h.el);
            t3.copy(h.el).sub(wristV).normalize();
            t4.set(0, 0, 1).applyQuaternion(J.chest.q).multiplyScalar(t3.y); t4.y += 1 - Math.abs(t3.y);
            if (s && thumbW) t4.lerp(thumb, thumbW);
            t2.copy(t4).addScaledVector(t3, -t4.dot(t3)).normalize().negate();
            t4.crossVectors(t2, t3); if (pass === 5) break;
            wristV.lerp(t2.copy(freeP).addScaledVector(t3, D.hd).addScaledVector(t4, k * 0.012 * D.hand), 0.7);
          }
          hq.setFromRotationMatrix(m1.makeBasis(t4, t2, t3));
          freeP.copy(wristV).addScaledVector(t3, -D.hd).addScaledVector(t4, -k * 0.012 * D.hand);
          if (w > 0.001) { h.c.lerp(freeP, 1 - w); h.w.lerp(wristV, 1 - w); h.q.slerp(hq, 1 - w); } else { h.c.copy(freeP); h.w.copy(wristV); h.q.copy(hq); }
        }
        twoBone(h.sh, h.w, D.ua, D.fa, elbowPole, h.el);
        setBone(B['ha' + n], h.c, h.q);
        t1.copy(h.w).sub(h.sh).normalize(); elbowPole.addScaledVector(t1, -elbowPole.dot(t1)); // the arm's roll follows the way the elbow really bends
        dirV.copy(h.el).sub(h.sh).normalize(); limbBasis(dirV, elbowPole, q1); setBone(B['ua' + n], h.sh, q1);
        setBone(B['cl' + n], h.sh, q2.copy(q1).multiply(bindInv['ua' + n]).slerp(J.chest.q, 0.5));
        dirV.copy(h.w).sub(h.el).normalize(); limbBasis(dirV, elbowPole, q1); setBone(B['fa' + n], h.el, q1);
        setBone(B['el' + n], h.el, q2.copy(B['ua' + n].quaternion).slerp(q1, 0.5));
        // share the hand's roll out along the forearm
        q2.copy(q1).invert().multiply(h.q).multiply(rollInv[s]); let roll = 2 * Math.atan2(q2.y, q2.w); if (roll > Math.PI) roll -= TAU; else if (roll < -Math.PI) roll += TAU;
        setBone(B['tw' + n], h.el, q1.multiply(q2.setFromAxisAngle(AY, roll * 0.62)));

        const f = foot[s], ky = lerp(f.yaw + k * 6 * RAD, ch[C.hyaw], 0.35); kneePole.set(Math.sin(ky), 0.05, Math.cos(ky));
        twoBone(f.hip, f.p, D.thigh, D.shin, kneePole, t5);
        dirV.copy(t5).sub(f.hip).normalize(); limbBasis(dirV, kneePole, q1); setBone(B['th' + n], f.hip, q1);
        setBone(B['hp' + n], f.hip, q2.copy(q1).multiply(bindInv['th' + n]).slerp(J.pelvis.q, 0.5));
        dirV.copy(f.p).sub(t5).normalize(); limbBasis(dirV, kneePole, q1); setBone(B['sh' + n], t5, q1); setBone(B['kn' + n], t5, q2.copy(B['th' + n].quaternion).slerp(q1, 0.5));
        setBone(B['ft' + n], f.p, f.q); setBone(B['to' + n], f.toe, f.toeQ);
      }
      setBone(B.pelvis, J.pelvis.p, J.pelvis.q); setBone(B.spine, J.spine.p, J.spine.q); setBone(B.chest, J.chest.p, J.chest.q); setBone(B.neck, J.neck.p, J.neck.q); setBone(B.head, J.head.p, J.head.q);
    }

    // ---- key poses, rebuilt when the club changes ----
    const ch = new Float64Array(NC), work = new Float64Array(NC), from = new Float64Array(NC), top = new Float64Array(NC), tmp = new Float64Array(NC);
    let ADDR, STAND, IMPACT, back, down, follow, standX = -0.85, standZ = 0;
    const clubGeo = parts.club, TIP = v3(0.40, 0.035, 0.36); // where the club stands when it is used as a cane

    function buildKeys() {
      const c = CLUBS[kind], st = style, put = kind === 'putter', bend = c.bend + st.bend;
      L = c.len; stance = stanceTo = c.stance * st.stance;
      const a = key(new Float64Array(NC), {
        hy: put ? -0.035 : -0.055, hz: put ? -0.12 : -0.09, hpit: bend * 0.55, cpit: bend, crol: put ? 0 : 5, hrol: put ? 0 : 1.5, hx: put ? 0.0 : -0.005,
        npit: put ? 70 : 50, nyaw: put ? 0 : -4, wl: 1, wr: 1, lock: 1
      });
      // Address: hands hang from the shoulders, and the golfer stands as far from the ball as the club is long.
      solveBody(a);
      const reach = D.ua + D.fa, h0 = hands[0], h1 = hands[1];
      for (let hang = ARM * (put ? 0.86 : 0.96); ; hang -= 0.004) {
        const out = hang * c.hang;
        grip.set(S.x * 0.4 + (put ? 0.01 : 0.02), S.y - Math.sqrt(hang * hang - out * out), S.z + out);
        ballP.set(c.ballX - FACE_BACK, BALL_Y, 0);
        const dy = grip.y - ballP.y, dx = ballP.x - grip.x;
        ballP.z = grip.z + Math.sqrt(Math.max(0.04, L * L - dy * dy - dx * dx));
        shaft.copy(ballP).sub(grip).normalize(); gripHand(0, grip, shaft, h0); gripHand(1, grip, shaft, h1);
        if (Math.max(h0.w.distanceTo(shL), h1.w.distanceTo(shR)) < reach * 0.985) break; // arms long but not locked
      }
      standX = -ballP.z; standZ = c.ballX;
      p0.copy(ballP).sub(grip).normalize();
      p1.set(-1, 0, 0).addScaledVector(p0, p0.x).normalize(); pn.crossVectors(p0, p1);
      t1.copy(p1).negate(); t2.copy(p0).negate(); t3.crossVectors(t1, t2); clubQ0.setFromRotationMatrix(m1.makeBasis(t1, t2, t3));
      const hold = k => { t1.copy(grip).sub(S).divideScalar(ARM); k[C.gx] = t1.x; k[C.gy] = t1.y; k[C.gz] = t1.z; };
      hold(a);
      ADDR = a;

      // Relaxed stand for snacks and cheers: club planted like a cane in the left hand.
      const s = key(a, { hy: -0.012, hz: -0.01, hx: 0, hpit: 2, hrol: 0, cpit: 3, crol: 0, npit: 4, nyaw: 0, lock: 0, wl: 1, wr: 0, frx: -D.sw - 0.10, fry: -ARM * 0.90, frz: 0.06, flx: D.sw + 0.10, fly: -ARM * 0.90, flz: 0.06 });
      solveBody(s);
      t2.set(0.10, -1, 0.20).normalize(); grip.copy(TIP).addScaledVector(t2, -L); storeShaft(s, t2); hold(s);
      STAND = s;

      if (put) {
        // Pendulum: shoulders, arms and putter swing as one piece about the middle of the shoulders.
        const g0 = v3(a[C.gx], a[C.gy], a[C.gz]), free = key(a, { lock: 0 });
        const rock = (deg, more) => { const k = key(free, Object.assign({ cyaw: -deg * 0.55, phi: deg }, more)); t1.copy(g0).applyAxisAngle(AZ, -deg * RAD); k[C.gx] = t1.x; k[C.gy] = t1.y; k[C.gz] = t1.z; return k; };
        IMPACT = free;
        back = makeTrack([[0, a], [0.05, rock(1)], [0.5, rock(10)], [1, rock(19)]]);
        down = makeTrack([[0, rock(19)], [0.5, rock(13)], [0.92, rock(1.8)], [1, free]]);
        follow = makeTrack([[0, free], [0.12, rock(-4)], [0.5, rock(-14)], [1, rock(-18, { nyaw: 30, npit: 58 })]]);
        return;
      }

      const T = st.turn, H = st.hip, up = st.handsUp, big = kind === 'driver' || kind === 'wood' ? 1 : kind === 'iron' ? 0.94 : 0.86, ov = st.over, hy = a[C.hy], hz = a[C.hz];
      // Backswing: club away low, arms lift, wrists hinge, body coils over the right leg.
      const b0 = key(a, { lock: 0, cyaw: -3, hyaw: -0.5, phi: 6 }); t1.set(a[C.gx], a[C.gy], a[C.gz]).applyAxisAngle(AZ, -4 * RAD); b0[C.gx] = t1.x; b0[C.gy] = t1.y; b0[C.gz] = t1.z;
      const b1 = key(a, { cyaw: -36 * T, hyaw: -13 * H, hx: -0.020, gx: -0.46, gy: -0.76, gz: 0.30, phi: 74, crol: 1, lheel: 2, lock: 0, nyaw: -6 });
      const b2 = key(a, { cyaw: -70 * T, hyaw: -30 * H, hx: -0.034, gx: -0.82, gy: -0.13, gz: 0.36, phi: 158, crol: -4, lheel: 7, lyaw: -4, lock: 0, nyaw: -10, hy: hy - 0.005 });
      const b3 = key(a, { cyaw: -96 * T * lerp(0.9, 1, big), hyaw: -46 * H * big, hx: -0.036, gx: -0.64, gy: 0.44 * up * big, gz: 0.24, phi: (258 + ov) * lerp(0.93, 1, big), psi: -4, crol: -7, lheel: 14, lyaw: -8, lock: 0, nyaw: -14, npit: 48, hy: hy + 0.005 });
      back = makeTrack([[0, a], [0.05, b0], [0.34, b1], [0.66, b2], [1, b3]]);

      // Contact: hips open and forward, hands ahead, left arm straight, head still behind the ball.
      // The hand height is solved so the club head meets the ball exactly.
      const im = IMPACT = key(a, { lock: 0, hx: 0.085, hy: hy - 0.004, hz: hz + 0.012, hyaw: 42 * H, hrol: 5, cyaw: 20, crol: 13 * st.lean, cpit: bend + 1, npit: 50, nyaw: -8, nrol: 3, rheel: 20, ryaw: 9, eal: 24, shf: 0.045 });
      const ahead = big === 1 ? 0.030 : 0.055;
      const gap = e => { const r = Math.sqrt(L * L - ahead * ahead); grip.set(ballP.x + ahead, ballP.y + Math.sin(e) * r, ballP.z - Math.cos(e) * r); shaft.copy(ballP).sub(grip).normalize(); gripHand(0, grip, shaft, h0); return h0.w.distanceTo(shL) - reach * 0.99; };
      for (let tries = 0; tries < 20; tries++) {
        solveBody(im);
        let lo = 12 * RAD, hi = Math.atan2(shL.y - ballP.y, ballP.z - shL.z);
        if (gap(hi) > 0) { im[C.hy] -= 0.008; continue; } // too tall to reach the ball: bend the knees
        for (let i = 0; i < 40; i++) { const e = (lo + hi) / 2; if (gap(e) > 0) lo = e; else hi = e; }
        gap(hi); gripHand(1, grip, shaft, h1);
        if (h1.w.distanceTo(shR) <= reach * 0.995) break;
        im[C.cyaw] += 1.5 * RAD; im[C.cpit] += 0.5 * RAD;  // right arm too short: bring that shoulder round towards the ball
      }
      hold(im); storeShaft(im, shaft);

      // Downswing: hips go first, wrists hold their angle, then everything releases into the ball.
      const d1 = key(b3, { hyaw: -24 * H * big, hx: 0.012, cyaw: -86 * T * big, gx: -0.70, gy: 0.24 * up * big, gz: 0.26, phi: (252 + ov) * lerp(0.93, 1, big), lheel: 5, crol: -3, npit: 50, psi: -3 });
      const d2 = key(a, { lock: 0, hyaw: 6 * H, hx: 0.045, hy: hy - 0.022, cyaw: -52 * T, gx: -0.78, gy: -0.24, gz: 0.30, phi: 196, crol: 4, rheel: 4, nyaw: -10 });
      const d3 = key(a, { lock: 0, hyaw: 24 * H, hx: 0.064, hy: hy - 0.016, cyaw: -12, gx: -0.36, gy: -0.80, gz: 0.27, phi: 92, crol: 9 * st.lean, rheel: 12, ryaw: 4, nyaw: -9, eal: 16, shf: 0.030 });
      down = makeTrack([[0, b3], [0.34, d1], [0.62, d2], [0.84, d3], [1, im]]);

      // Follow-through: arms fling out to the target, fold, and finish tall over the left leg with the right heel up.
      // Elbow angles (eal, ear) are the smallest that keep the arms out of each other and off the chest: see DEV.clip() in dev/golfer.html.
      const f1 = key(im, { hyaw: 56 * H, hx: 0.10, cyaw: 46, eal: 20, ear: 14, shf: 0.040, gx: 0.44, gy: -0.75, gz: 0.40, phi: -72, psi: 0, crol: 13 * st.lean, rheel: 32, ryaw: 18, nyaw: 0, npit: 48 });
      const f2 = key(im, { eal: 10, ear: 16, shf: 0.015, hyaw: 72 * H, hx: 0.125, hy: hy + 0.02, hz: hz + 0.04, hpit: bend * 0.35, cyaw: 76, cpit: bend * 0.68, gx: 0.80, gy: -0.10, gz: 0.26, phi: -152, psi: 0, crol: 12 * st.lean, rheel: 50, ryaw: 34, nyaw: 34, npit: 34, nrol: 8 });
      const f3 = key(im, { eal: 4, ear: 18, shf: 0, hyaw: 86 * H, hx: 0.15, hy: hy + 0.040, hz: hz + 0.07, hpit: 6, cyaw: 104 * T, cpit: bend * 0.30, gx: 0.50, gy: 0.44 * up, gz: -0.12, phi: -236, psi: 6, crol: 9 * st.lean, rheel: 64, ryaw: 50, nyaw: 66, npit: 12, nrol: 4 });
      const f4 = key(im, { eal: 8, ear: 26, shf: 0, hyaw: 92 * H, hx: 0.165, hy: hy + 0.050, hz: hz + 0.085, hpit: 2, cyaw: 118 * T, cpit: 3, gx: 0.24, gy: 0.40 * up, gz: -0.30, phi: -284 - ov * 0.5, psi: 22, crol: 6 * st.lean, rheel: 70, ryaw: 58, rx: 0.03, nyaw: 82, npit: -2, nrol: 0 });
      follow = makeTrack([[0, im], [0.09, f1], [0.24, f2], [0.52, f3], [1, f4]]);
    }

    // ---- pose state ----
    // amp = the last backswing amount. The downswing starts there and the follow-through is sized by it.
    let pose = 'address', poseV = 0, amp = 1, blendT = 1, blendDur = 0.3, act = null, clock = 0, jig = WP.config.tune.jiggle;
    let idle = 1, blinkAt = 1.5, blinkT = -1, waggleAt = 4, waggleT = -1, glanceT = -1, sincePose = 0, dead = false;

    function startBlend(d) { from.set(ch); blendT = 0; blendDur = d; }

    function setPose(name, v) {
      v = clamp(+v || 0, 0, 1);
      if (act) { if (act.def.dur < Infinity && (name === 'address' || name === 'follow')) return; endAct(false); } // a one-shot plays on until a swing starts
      if (name !== pose) {
        if (name === 'address') startBlend(0.32);
        else if (name === 'backswing') { if (pose !== 'address' || blendT < 1) startBlend(0.18); }
        else {
          blendT = 1;
          if (name === 'downswing') { amp = pose === 'backswing' ? poseV : 1; readTrack(back, amp, top); }
          else if (pose !== 'downswing') amp = 1;
        }
        pose = name; sincePose = 0;
      }
      poseV = v;
    }

    function readPose(out) {
      if (pose === 'backswing') readTrack(back, poseV, out);
      else if (pose === 'downswing') {
        // Big swings use the full downswing, scaled to start from `top`. Small ones just swing back the way
        // they came, with the hips leading. Both start exactly at `top` and end exactly at contact.
        const v = poseV, whole = smooth(0.5, 0.92, amp);
        readTrack(down, v, out);
        const a = down.K[0], e = IMPACT, w = clamp((out[C.phi] - e[C.phi]) / (a[C.phi] - e[C.phi]), 0, 1);
        const s = Math.pow(v, 1.7), lead = lerp(s, smooth(0, 1, v), 0.5);
        readTrack(back, amp * (1 - s), tmp);
        for (let i = 0; i < NC; i++) {
          const full = out[i] + (top[i] - a[i]) * w, short = tmp[i] + (e[i] - ADDR[i]) * (i <= C.cyaw ? lead : s);
          out[i] = lerp(short, full, whole);
        }
      } else if (pose === 'follow') {
        if (kind === 'putter') { readTrack(follow, poseV, out); const s = lerp(0.7, 1, amp); for (let i = 0; i < NC; i++) out[i] = IMPACT[i] + (out[i] - IMPACT[i]) * s; }
        else readTrack(follow, poseV * lerp(0.05, 1, smooth(0.15, 0.95, amp)), out);
      } else out.set(ADDR);
    }

    // ---- one-shots. body() poses the figure, reach() then places the free hand and props ----
    const mixTo = (out, k, w) => { for (let i = 0; i < NC; i++) out[i] = lerp(out[i], k[i], w); };
    const setFree = (out, p) => { out[C.frx] = p.x - S.x; out[C.fry] = p.y - S.y; out[C.frz] = p.z - S.z; };
    const handAt = new V3(), biteP = new V3(), propX = new V3(), propY = new V3(), propZ = new V3(), propQ = new Quat(), HR = hands[1];
    const look = new V3(), mood = { smile: 0, open: 0, browUp: 0, frown: 0, pucker: 0 }, cue = { h: 0, wave: 0 };
    const feel = (smile, open, browUp, frown, pucker) => { mood.smile = smile; mood.open = open || 0; mood.browUp = browUp || 0; mood.frown = frown || 0; mood.pucker = pucker || 0; };
    const watchAt = new V3(); let watching = false;
    const SNACK_CAM = v3(1.15, model.yK + 0.02, -0.55), HOLE_CAM = v3(2.21, 1.5, -3.29), SHOW_CAM = v3(2.6, 1.5, -0.4); // where the game films from, in the golfer's own space

    const side = (out, x, y, z) => out.set(S.x + x, S.y + y, S.z + z);   // point relative to the shoulders
    const inHead = (out, x, y, z) => out.set(x, y + D.hc, z + D.hz).applyQuaternion(J.head.q).add(J.head.p);
    const atRest = out => side(out, STAND[C.frx], STAND[C.fry], STAND[C.frz]);
    const onHip = out => out.set(-0.150 * D.sw / 0.153 - 0.020, 0.118, 0.012).applyQuaternion(J.pelvis.q).add(J.pelvis.p);
    // Keep the club standing on the grass while the body moves above it.
    function plant(o, w) {
      grip.set(o[C.gx], o[C.gy], o[C.gz]).multiplyScalar(ARM).add(S); t2.copy(TIP).sub(grip).normalize(); grip.copy(TIP).addScaledVector(t2, -L).sub(S).divideScalar(ARM);
      o[C.gx] = lerp(o[C.gx], grip.x, w); o[C.gy] = lerp(o[C.gy], grip.y, w); o[C.gz] = lerp(o[C.gz], grip.z, w);
      o[C.phi] = lerp(o[C.phi], Math.atan2(t2.dot(p1), t2.dot(p0)), w); o[C.psi] = lerp(o[C.psi], Math.asin(clamp(t2.dot(pn), -1, 1)), w);
    }
    const BITES = [0.38, 0.74], HOLD = v3(0.0300, -0.024, -0.089).multiplyScalar(D.hand), EDGE = v3(0, -0.20, -0.98), CUP = v3(0.050, -0.012, -0.030).multiplyScalar(D.hand);
    const inHandQ = new Quat().setFromRotationMatrix(new THREE.Matrix4().makeBasis(EDGE, v3(1, 0, 0).cross(EDGE), v3(1, 0, 0)));

    const ACTS = {
      eat: {
        dur: 1.12,
        body(t, o) {
          mixTo(o, STAND, smooth(0, 0.2, t)); const w = smooth(0.02, 0.28, t), nod = bump(0.28, 0.50, t) + bump(0.64, 0.86, t), done = smooth(0.88, 1.05, t);
          o[C.nyaw] = 12 * RAD * w; o[C.cyaw] = 7 * RAD * w; o[C.npit] += (6 * nod - 3 * done) * RAD; o[C.nrol] = -4 * done * RAD; o[C.hx] += 0.012 * w; o[C.crol] += 1.5 * w * RAD;
        },
        reach(t, o) {
          plant(o, smooth(0, 0.2, t)); let n = 0, near = 0;
          for (const b of BITES) { if (t >= b) n++; near = Math.max(near, smooth(b - 0.17, b - 0.02, t) * (1 - smooth(b + 0.05, b + 0.18, t))); }
          for (const a = act; act === a && a.bites < n;) { a.bites++; if (opts.onBite) opts.onBite(root.localToWorld(biteP.copy(mouth).addScaledVector(face, 0.012))); }
          // the edge of the biscuit goes to the lips; the hand follows from how it holds it
          t2.copy(EDGE).multiplyScalar(0.031 * (1 - 0.32 * n)).add(HOLD).applyQuaternion(HR.q);
          biteP.copy(mouth).addScaledVector(face, 0.002 + 0.055 * (1 - near)); biteP.y -= 0.075 * (1 - near); biteP.sub(t2);
          atRest(handAt).lerp(biteP, smooth(0.06, 0.30, t)); handAt.z += 0.10 * bump(0.02, 0.30, t);
          if (n === 2) { side(t2, -D.sw * 0.95, -0.255, 0.300); handAt.lerp(t2, smooth(0.86, 1.10, t)); }
          setFree(o, handAt); openHand = true; elbowOut = smooth(0.0, 0.2, t); elbowTo.set(-0.80, -0.75, 0.10); thumbW = smooth(0.05, 0.25, t); thumb.set(-0.35, 0.92, 0.05).applyQuaternion(J.head.q); // palm turned in, so the biscuit faces the camera
          if (t > 0.05) { biscuit.show(Math.min(n, 2)); biscuit.g.quaternion.copy(HR.q).multiply(inHandQ); biscuit.g.position.copy(HOLD).applyQuaternion(HR.q).add(HR.c); }
          const opening = Math.max(bump(0.20, 0.42, t), bump(0.58, 0.78, t)), chew = n && !opening ? 0.10 + 0.10 * Math.sin(t * 26) : 0, end = smooth(0.90, 1.02, t);
          feel(0.10 + 0.55 * end, Math.max(0.72 * opening, chew * (1 - end)), 0.15 * opening + 0.2 * end, 0, chew * 1.8 * (1 - end)); look.copy(near > 0.3 ? handAt : SNACK_CAM); if (near > 0.3) toGroup(look);
        }
      },
      drink: {
        dur: 1.02,
        body(t, o) {
          mixTo(o, STAND, smooth(0, 0.18, t)); const tip = smooth(0.30, 0.44, t) * (1 - smooth(0.70, 0.80, t)), w = smooth(0.02, 0.26, t);
          o[C.nyaw] = 9 * RAD * w; o[C.cyaw] = 6 * RAD * w; o[C.npit] += -15 * tip * RAD; o[C.cpit] -= 3 * tip * RAD; o[C.hx] += 0.012 * w;
        },
        reach(t, o) {
          plant(o, smooth(0, 0.2, t)); const tip = smooth(0.30, 0.44, t) * (1 - smooth(0.70, 0.80, t)), a = 0.16 + 0.72 * tip, near = smooth(0.12, 0.32, t) * (1 - smooth(0.74, 0.92, t));
          propX.copy(face); propX.y = 0; propX.normalize(); propY.set(0, Math.cos(a), 0).addScaledVector(propX, -Math.sin(a)); propZ.crossVectors(propX, propY).normalize(); propX.crossVectors(propY, propZ);
          biteP.copy(mouth).addScaledVector(face, 0.004).addScaledVector(propX, 0.036).addScaledVector(propY, -0.057); // rim on the lips
          side(t2, -D.sw * 0.55, -0.20, 0.27); biteP.lerp(t2, 1 - near); t2.copy(CUP).applyQuaternion(HR.q); handAt.copy(biteP).sub(t2); atRest(t2); handAt.lerp(t2, 1 - smooth(0.02, 0.24, t)); setFree(o, handAt); openHand = true; elbowOut = smooth(0.0, 0.2, t); elbowTo.set(-0.80, -0.75, 0.10);
          if (t > 0.04) { cup.show(0); cup.g.quaternion.setFromRotationMatrix(m1.makeBasis(propX, propY, propZ)); cup.g.position.copy(CUP).applyQuaternion(HR.q).add(HR.c); }
          const end = smooth(0.80, 0.94, t); feel(0.08 + 0.5 * end, 0.16 * tip, 0.25 * end, 0, 0.55 * tip); lidded = 0.75 * tip; look.copy(SNACK_CAM);
        }
      },
      // Standing at ease for the golfer select screen, looking at the camera. Carries on until something else is played.
      show: {
        dur: Infinity,
        body(t, o) {
          mixTo(o, STAND, 1); const k = D.female ? 1 : 0.55, s = Math.sin(t * 0.9), b = Math.sin(t * 1.7);
          o[C.hx] = -0.030 * k + 0.006 * s; o[C.hrol] = (4.5 * k + 0.5 * s) * RAD; o[C.crol] = (-3.2 * k - 0.4 * s) * RAD; o[C.hyaw] = 5 * k * RAD; o[C.cyaw] = (-4 * k + 0.8 * s) * RAD; o[C.cpit] = (1 - 0.6 * b) * RAD; o[C.shl] = o[C.shr] = -0.014 + 0.0025 * b;
          const close = (stance - (D.female ? 0.25 : 0.34)) / 2; o[C.lx] -= close; o[C.rx] += close; o[C.lz] += 0.04 * k; o[C.lyaw] = 8 * RAD; o[C.lheel] = 5 * k * RAD; o[C.npit] = (2 + 0.8 * Math.sin(t * 0.63)) * RAD; o[C.nyaw] = (-6 + 3 * Math.sin(t * 0.41)) * RAD; o[C.nrol] = (3 * k + 1.2 * Math.sin(t * 0.5)) * RAD;
        },
        reach(t, o) {
          plant(o, 1); if (D.female) { onHip(handAt); elbowOut = 1; elbowTo.set(-1, 0.05, -0.55); openHand = false; } else { side(handAt, -D.sw - 0.075, -ARM * 0.93, 0.055); }
          setFree(o, handAt); feel(0.55, 0, 0.12); if (watching) group.worldToLocal(look.copy(watchAt)); else look.copy(SHOW_CAM);
          // the head follows the camera part of the way when the golfer is turned
          const a = Math.atan2(look.x - root.position.x, look.z - root.position.z) - root.rotation.y, d = Math.atan2(Math.sin(a), Math.cos(a)); o[C.nyaw] += clamp(d, -1.1, 1.1) * 0.55 * (1 - smooth(1.6, 2.4, Math.abs(d)));
        }
      },
      // A hand on the hip, a look away and a long breath out.
      sad: {
        dur: 1.6,
        body(t, o) {
          const s = smooth(0.08, 0.45, t) * (1 - smooth(1.35, 1.6, t)), breathIn = bump(0.30, 0.75, t), out = smooth(0.62, 1.05, t) * (1 - smooth(1.3, 1.6, t)), shake = Math.sin((t - 0.8) * 8.5) * bump(0.80, 1.5, t);
          mixTo(o, STAND, smooth(0, 0.25, t)); o[C.hx] -= 0.040 * s; o[C.hrol] += 3.5 * s * RAD; o[C.crol] -= 3 * s * RAD; o[C.cpit] += (-3 * breathIn + 7 * out) * RAD; o[C.shl] = o[C.shr] = 0.016 * breathIn - 0.014 * out;
          o[C.nyaw] = (-24 * s + 7 * shake) * RAD; o[C.npit] += (6 * s + 9 * out) * RAD; o[C.nrol] = -4 * s * RAD; o[C.cyaw] = 8 * s * RAD; o[C.lheel] += 5 * s * RAD;
        },
        reach(t, o) {
          plant(o, smooth(0, 0.2, t)); const s = smooth(0.06, 0.42, t) * (1 - smooth(1.36, 1.58, t)); atRest(handAt).lerp(onHip(t2), s); handAt.x -= 0.07 * bump(0.06, 0.42, t); setFree(o, handAt); elbowOut = s; elbowTo.set(-1, 0.05, -0.55); openHand = s < 0.3;
          const out = bump(0.70, 1.20, t); feel(0, 0.10 * out, 0.10, 0.55 * smooth(0.1, 0.4, t), 0.75 * out); lidded = 0.25 + 0.35 * out; look.set(3.5, 0.2, 2.6);
        }
      },
      celebrate: {
        kaito: { // the putt drops: a short, hard fist pump, held, then a nod
          dur: 2.0,
          body(t, o) {
            const w = smooth(0.0, 0.35, t), hit = smooth(0.36, 0.47, t), hold = hit * (1 - smooth(1.15, 1.45, t)), nod = bump(1.12, 1.36, t) + 0.6 * bump(1.38, 1.60, t);
            mixTo(o, STAND, smooth(0, 0.22, t)); o[C.turn] = 40 * RAD * w; o[C.hy] -= 0.045 * hold + 0.012 * bump(0.1, 0.36, t); o[C.hz] -= 0.030 * hold; o[C.hpit] += 6 * hold * RAD; o[C.cpit] += (8 * hold - 3 * bump(0.12, 0.38, t)) * RAD; o[C.cyaw] = (12 * bump(0.1, 0.42, t) - 8 * hold) * RAD * -1; o[C.crol] -= 4 * hold * RAD;
            o[C.npit] += (3 * hold + 9 * nod) * RAD; o[C.nyaw] = 8 * w * RAD; o[C.shr] = 0.014 * bump(0.1, 0.42, t);
          },
          reach(t, o) {
            plant(o, smooth(0, 0.2, t)); side(t2, -D.sw - 0.045, 0.015, 0.300); atRest(handAt).lerp(t2, smooth(0.04, 0.34, t)); side(t2, -D.sw - 0.055, -0.185, 0.235); handAt.lerp(t2, smooth(0.36, 0.47, t)); if (t > 0.47) handAt.y += 0.008 * Math.sin(t * 60) * Math.exp(-(t - 0.47) * 7);
            atRest(t2); handAt.lerp(t2, smooth(1.45, 1.95, t)); setFree(o, handAt); openHand = t < 0.08 || t > 1.62; const hit = smooth(0.30, 0.42, t) * (1 - smooth(0.85, 1.1, t)); feel(0.25 + 0.55 * smooth(0.9, 1.2, t), 0.38 * hit, 0, 0.75 * hit, 0); look.copy(HOLE_CAM);
          }
        },
        hana: { // a light jump and a wave to the crowd
          dur: 2.0,
          body(t, o) {
            const w = smooth(0.0, 0.3, t), crouch = bump(0.06, 0.40, t), air = clamp((t - 0.32) / 0.40, 0, 1), h = cue.h = 4 * air * (1 - air), land = bump(0.70, 1.0, t), wave = cue.wave = smooth(0.78, 1.0, t) * (1 - smooth(1.72, 1.95, t));
            mixTo(o, STAND, smooth(0, 0.2, t)); o[C.turn] = 44 * RAD * smooth(0.02, 0.6, t); o[C.hy] -= 0.075 * crouch * (1 - air) + 0.055 * land; o[C.hz] -= 0.03 * crouch + 0.02 * land; o[C.cpit] += (11 * crouch - 5 * h + 6 * land) * RAD; o[C.hpit] += (7 * crouch + 3 * land) * RAD;
            o[C.lift] = 0.15 * h; o[C.ly] += 0.03 * h; o[C.ry] += 0.09 * h; o[C.rz] -= 0.10 * h; o[C.lheel] += 34 * h * RAD; o[C.rheel] += 46 * h * RAD;
            o[C.npit] += (-6 * h + 3 * crouch) * RAD; o[C.nyaw] = 5 * w * RAD; o[C.nrol] = (-6 * wave + 2 * Math.sin(t * 9) * wave) * RAD; o[C.crol] += 3 * wave * RAD; o[C.hx] += 0.022 * wave; o[C.rheel] += 7 * wave * RAD; o[C.shr] = 0.010 * wave;
          },
          reach(t, o) {
            plant(o, smooth(0, 0.2, t) * (1 - smooth(0.24, 0.34, t)) + smooth(0.74, 0.95, t)); const swing = Math.sin((t - 0.8) * 12.5);
            side(t2, -D.sw - 0.10, 0.36, 0.13); atRest(handAt).lerp(t2, smooth(0.24, 0.46, t)); side(t2, -D.sw - 0.135 - 0.050 * swing, 0.215 - 0.012 * Math.abs(swing), 0.165); handAt.lerp(t2, smooth(0.66, 0.92, t)); atRest(t2); handAt.lerp(t2, smooth(1.72, 1.98, t)); setFree(o, handAt); openHand = true;
            thumbW = smooth(0.2, 0.5, t) * (1 - smooth(1.72, 1.95, t)); thumb.set(1, 0.1, 0.1).applyQuaternion(J.chest.q); const joy = smooth(0.15, 0.45, t); feel(0.78 * joy, 0.16 * joy * (1 - smooth(1.2, 1.7, t)), 0.40 * joy, 0, 0); look.copy(HOLE_CAM);
          }
        },
        mika: { // spins the club once in her hand, sets it down and smiles
          dur: 2.0,
          body(t, o) {
            const w = smooth(0, 0.4, t), up = smooth(0.06, 0.30, t) * (1 - smooth(1.02, 1.26, t)), s = smooth(1.1, 1.45, t);
            mixTo(o, STAND, smooth(0, 0.22, t)); o[C.turn] = 40 * RAD * w; o[C.hx] += 0.030 * w; o[C.hrol] -= 3 * w * RAD; o[C.crol] += 2.5 * w * RAD; o[C.nyaw] = (8 * w + 14 * up) * RAD; o[C.npit] += (7 * up - 1 * s) * RAD; o[C.nrol] = -5 * s * RAD; o[C.cyaw] = 6 * up * RAD; o[C.rheel] += 6 * w * RAD;
          },
          reach(t, o) {
            const up = smooth(0.06, 0.30, t) * (1 - smooth(1.02, 1.26, t)); plant(o, smooth(0, 0.18, t));
            o[C.gx] += 0.05 * up; o[C.gy] += 0.36 * up; o[C.gz] += 0.26 * up; twirl = -TAU * smooth(0.26, 0.98, t);
            const s = smooth(0.15, 0.55, t) * (1 - smooth(1.7, 1.98, t)); atRest(handAt).lerp(onHip(t2), s); handAt.x -= 0.07 * bump(0.15, 0.55, t); setFree(o, handAt); elbowOut = s; elbowTo.set(-1, 0.05, -0.55); openHand = s < 0.3;
            feel(0.18 + 0.52 * smooth(1.05, 1.4, t), 0, 0.12, 0, 0); if (up > 0.5) { look.copy(grip.set(o[C.gx], o[C.gy], o[C.gz]).multiplyScalar(ARM).add(S)); toGroup(look); } else look.copy(HOLE_CAM);
          }
        }
      }
    };

    function play(name, onDone) {
      if (dead) return;
      const def = name === 'celebrate' ? ACTS.celebrate[D.key] : ACTS[name];
      if (!def) { if (onDone) onDone(); return; }
      // Swap first, then tell the old one it is over: its callback may itself start another one-shot.
      const old = act;
      if (old) endAct(true, true);
      startBlend(0.14);
      act = { def, t: 0, bites: 0, done: onDone };
      if (old && old.done) old.done();
    }
    // Finish a one-shot. onDone always fires, so the game can never hang waiting for it.
    function endAct(blend, quiet) {
      const a = act; act = null; biscuit.g.visible = cup.g.visible = false; twirl = 0; openHand = true;
      if (blend) startBlend(0.32);
      pose = 'address'; poseV = 0; sincePose = 0;
      if (a.done && !quiet) a.done();
    }

    // ---- springs ----
    const rootQ = new Quat(), rootQi = new Quat(), rootM = new THREE.Matrix4(), windV = new V3(), backN = new V3(), backP = new V3();
    const softs = model.softs.map(s => Object.assign({}, s, { bone: B[s.b], joint: J[s.j], x: new V3(), v: new V3(), a: new V3(), a0: new V3(), va: new V3(), live: false, seed: Math.random() * 9, scale: 1 }));
    const chains = model.chains.map(c => {
      const n = c.pts.length - 1, o = Object.assign({}, c, { joint: J[c.j], n, bones: [], len: [], dir: [], x: [], v: [], q: [], live: false, a: new V3(), a0: new V3(), jq: new Quat(), jq0: new Quat(), seed: Math.random() * 9 });
      for (let i = 0; i <= n; i++) { o.x.push(new V3()); o.v.push(new V3()); }
      for (let i = 0; i < n; i++) { const d = c.pts[i + 1].clone().sub(c.pts[i]); o.len.push(d.length()); o.dir.push(d.normalize()); o.bones.push(B[c.name + i]); o.q.push(new Quat()); }
      return o;
    });
    // Rough body volume that long hair and scarves slide over.
    const shLj = { p: shL, q: J.chest.q }, shRj = { p: shR, q: J.chest.q };
    const hit = (j, y, z, r) => ({ j, p: v3(0, y, z), r, c: new V3() });
    const hits = [hit(J.head, D.hc, D.hz - 0.010, 7.3 * HS), hit(J.neck, 0.02, -0.018, 0.050), hit(J.chest, D.s3 - 0.075, -0.022, 0.088), hit(J.chest, D.s3 - 0.17, -0.010, 0.100), hit(J.spine, 0.04, -0.004, 0.088), hit(J.pelvis, 0, -0.012, 0.125), hit(shLj, 0, 0, 0.056), hit(shRj, 0, 0, 0.056)];

    function springs(dt, wind) {
      root.updateWorldMatrix(true, false); rootM.copy(root.matrixWorld); rootM.decompose(t1, rootQ, t2); rootQi.copy(rootQ).invert();
      // Whole steps of at most 1/120 s, so a slow frame behaves like several quick ones.
      const n = Math.max(1, Math.ceil(dt * 120 - 1e-6)), h = dt / n, on = jig > 0.001, amt = jig / 0.6;
      windV.set(wind ? wind.x || 0 : 0, 0, wind ? wind.z || 0 : 0); const windS = Math.abs(windV.x) + Math.abs(windV.z);

      for (const s of softs) {
        t1.copy(s.p).applyQuaternion(s.joint.q).add(s.joint.p); // rest position, body space
        s.bone.quaternion.copy(s.joint.q); s.bone.position.copy(t1); s.bone.scale.setScalar(s.scale);
        if (!on) { s.live = false; continue; }
        s.a0.copy(s.a); s.a.copy(t1).applyMatrix4(rootM);
        if (!s.live || s.a.distanceToSquared(s.a0) > 1) { s.x.copy(s.a); s.v.set(0, 0, 0); s.a0.copy(s.a); s.live = true; } // first frame, or the golfer was moved
        if (dt > 0) {
          s.va.copy(s.a).sub(s.a0).divideScalar(dt);
          const w = TAU * s.f, w2 = w * w, dmp = 2 * s.z * w, g = s.wind * (0.55 + 0.45 * Math.sin(clock * 5.3 + s.seed) * Math.sin(clock * 2.1 + s.seed * 2));
          for (let i = 1; i <= n; i++) {
            t2.copy(s.a0).lerp(s.a, i / n);
            s.v.x += (w2 * (t2.x - s.x.x) - dmp * (s.v.x - s.va.x) + windV.x * g) * h;
            s.v.y += (w2 * (t2.y - s.x.y) - dmp * (s.v.y - s.va.y) + windS * g * 0.35) * h;
            s.v.z += (w2 * (t2.z - s.x.z) - dmp * (s.v.z - s.va.z) + windV.z * g) * h;
            s.x.addScaledVector(s.v, h);
          }
        }
        t2.copy(s.x).sub(s.a).applyQuaternion(rootQi);
        t2.x *= s.ax[0]; t2.y *= s.ax[1]; t2.z *= s.ax[2]; t2.multiplyScalar(s.g * amt);
        const max = s.max * amt, l = t2.length(); if (l > 1e-7) t2.multiplyScalar(max * Math.tanh(l / max) / l); // eases into its limit
        s.bone.position.add(t2);
        if (s.sq) { const e = clamp(t2.y * s.sq, -0.2, 0.2); s.bone.scale.set(s.scale * (1 - e * 0.5), s.scale * (1 + e), s.scale * (1 - e * 0.5)); }
      }

      for (const c of hits) c.c.copy(c.p).applyQuaternion(c.j.q).add(c.j.p).applyMatrix4(rootM);
      backN.set(0, 0, 1).applyQuaternion(q1.copy(rootQ).multiply(J.chest.q)); backP.copy(J.chest.p).applyMatrix4(rootM);
      const loose = smooth(0, 0.25, jig), stiff = lerp(2.0, 0.62, jig);
      for (const c of chains) {
        t1.copy(c.pts[0]).applyQuaternion(c.joint.q).add(c.joint.p);
        if (on) {
          c.a0.copy(c.a); c.a.copy(t1).applyMatrix4(rootM); c.jq0.copy(c.jq); c.jq.copy(rootQ).multiply(c.joint.q);
          if (!c.live || c.a.distanceToSquared(c.a0) > 1) { // start in the rest shape
            c.x[0].copy(c.a); for (let i = 0; i < c.n; i++) { c.x[i + 1].copy(c.dir[i]).multiplyScalar(c.len[i]).applyQuaternion(c.jq).add(c.x[i]); c.v[i + 1].set(0, 0, 0); c.q[i].copy(c.jq); }
            c.a0.copy(c.a); c.jq0.copy(c.jq); c.live = true;
          }
          const fade = Math.exp(-c.drag * h);
          if (dt > 0) for (let s = 1; s <= n; s++) {
            c.x[0].copy(c.a0).lerp(c.a, s / n); q1.copy(c.jq0).slerp(c.jq, s / n);
            for (let i = 0; i < c.n; i++) {
              const p = c.x[i + 1], v = c.v[i + 1], len = c.len[i], k = lerp(c.k0, c.k1, c.n > 1 ? i / (c.n - 1) : 0) * stiff;
              t2.copy(c.dir[i]).applyQuaternion(q1);                // where this link wants to point
              t3.copy(t2).multiplyScalar(len).add(c.x[i]).sub(p);   // pull towards it
              const f = c.wind * (0.6 + 0.4 * Math.sin(clock * 6.1 + c.seed + i * 0.9) * Math.sin(clock * 2.7 + c.seed));
              v.x += (t3.x * k + windV.x * f) * h; v.y += (t3.y * k - c.grav + Math.sin(clock * 7 + i + c.seed) * f * 0.25 * windS) * h; v.z += (t3.z * k + windV.z * f) * h;
              v.multiplyScalar(fade); t4.copy(p); p.addScaledVector(v, h);
              if (c.r) for (const b of hits) { t5.copy(p).sub(b.c); const d = t5.length(), r = b.r + c.r; if (d < r && d > 1e-5) p.addScaledVector(t5, (r - d) / d); }
              if (c.behind !== undefined) { const d = t5.copy(p).sub(backP).dot(backN) - c.behind; if (d > 0) p.addScaledVector(backN, -d); }
              t3.copy(p); t5.copy(p).sub(c.x[i]).normalize(); p.copy(c.x[i]).addScaledVector(t5, len);
              // Pulling this point back to length has to slow its parent, or the strand never settles.
              if (i) c.v[i].addScaledVector(t3.sub(p), 0.9 / h);
              const turn = t5.dot(t2), most = lerp(c.bend[0], c.bend[1], c.n > 1 ? i / (c.n - 1) : 0) * RAD;
              if (turn < Math.cos(most)) { t5.addScaledVector(t2, -turn).normalize().multiplyScalar(Math.sin(most)).addScaledVector(t2, Math.cos(most)).normalize(); p.copy(c.x[i]).addScaledVector(t5, len); }
              v.copy(p).sub(t4).divideScalar(h);
              const sp = v.length(); if (sp > 9) v.multiplyScalar(9 / sp);
              c.q[i].setFromUnitVectors(t2, t5).multiply(q1);
            }
          }
        } else c.live = false;
        // back to body space, fading to the stiff shape as the jiggle setting nears 0
        t1.copy(c.pts[0]).applyQuaternion(c.joint.q).add(c.joint.p);
        for (let i = 0; i < c.n; i++) {
          q1.copy(c.joint.q); if (on) q1.slerp(q2.copy(rootQi).multiply(c.q[i]), loose);
          setBone(c.bones[i], t1, q1); t1.add(t2.copy(c.dir[i]).multiplyScalar(c.len[i]).applyQuaternion(q1));
        }
      }
    }

    // ---- idle life on top of the address pose ----
    function addIdle(dt, o) {
      const still = !act && pose === 'address' && blendT >= 1, put = kind === 'putter';
      idle += ((still ? 1 : 0) - idle) * (1 - Math.exp(-dt * (still ? 3 : 16)));
      if (!still) { waggleT = glanceT = -1; waggleAt = 2.5; }
      else if (waggleT < 0 && glanceT < 0 && sincePose > waggleAt) { if (Math.random() < 0.6 && !put) waggleT = 0; else glanceT = 0; }
      if (waggleT >= 0) { waggleT += dt; if (waggleT > 0.95) { waggleT = -1; waggleAt = sincePose + 2.5 + Math.random() * 3; } }
      if (glanceT >= 0) { glanceT += dt; if (glanceT > 1.7) { glanceT = -1; waggleAt = sincePose + 1.5 + Math.random() * 3; } }
      if (idle < 0.002) return;
      const b = Math.sin(clock * 1.9), sway = Math.sin(clock * 0.83), e = idle * (put ? 0.45 : 1);
      o[C.hx] += 0.013 * sway * e; o[C.hrol] += 1.0 * RAD * sway * e; o[C.hy] += 0.004 * b * e; o[C.cpit] += -0.7 * RAD * b * e; o[C.shl] += 0.004 * b * e; o[C.shr] += 0.004 * b * e;
      o[C.crol] -= 0.8 * RAD * sway * e; o[C.npit] += 0.6 * RAD * b * e;
      o[C.lheel] += 2.2 * RAD * Math.max(0, -sway) * e; o[C.rheel] += 2.2 * RAD * Math.max(0, sway) * e;
      if (waggleT >= 0) { const w = Math.sin(waggleT / 0.95 * TAU * 2 - Math.PI / 2) * 0.5 + 0.5, k = w * bump(0, 0.95, waggleT) * idle; o[C.phi] += 11 * RAD * k; o[C.lock] *= 1 - Math.min(1, k * 6); o[C.gx] -= 0.03 * k; }
      if (glanceT >= 0) { const k = smooth(0, 0.3, glanceT) * (1 - smooth(1.3, 1.65, glanceT)) * idle; o[C.nyaw] = lerp(o[C.nyaw], 68 * RAD, k); o[C.npit] = lerp(o[C.npit], 14 * RAD, k); o[C.nrol] = lerp(o[C.nrol], 12 * RAD, k); }
    }

    // ---- frame ----
    const now = MORPHS.map(() => 0), eyeAt = v3(0, F.E.ey * HS, F.E.zf * HS);
    const toGroup = p => { p.applyQuaternion(q1.setFromAxisAngle(AY, root.rotation.y)).add(root.position); return p; };
    function update(dt, wind) {
      if (dead) return;
      dt = dt > 0 ? Math.min(dt, 0.1) : 0; // a long pause (hidden tab) becomes one short step
      clock += dt; sincePose += dt; elbowOut = 0; thumbW = 0; lidded = 0;

      let ended = null;
      if (act) {
        const a = act; a.t = Math.min(a.def.dur, a.t + dt); if (a.t >= a.def.dur) ended = a;
        ch.set(ADDR); a.def.body(a.t, ch); solveBody(ch); a.def.reach(a.t, ch);
      } else {
        readPose(ch); const big = kind !== 'putter' && amp >= 0.45; look.set(0, BALL_Y, 0);
        if (pose === 'address') feel(0.20, 0, 0.12); else if (pose === 'backswing') feel(0.04, 0, 0, 0.25); else if (pose === 'downswing') feel(0, big ? 0.06 * poseV : 0, 0, big ? 0.6 : 0.3, big ? 0.25 : 0);
        else { const late = smooth(0.25, 0.6, poseV); feel(0.22 * late, 0, 0.15 * late, 0.5 * (1 - late)); if (late > 0.05) look.set(0, kind === 'putter' ? 0 : 6 * late, -30 * late); }
      }
      if (blendT < 1) { blendT = Math.min(1, blendT + dt / blendDur); const k = smooth(0, 1, blendT); for (let i = 0; i < NC; i++) ch[i] = lerp(from[i], ch[i], k); }
      work.set(ch); addIdle(dt, work); // idle motion goes on a copy, so blends start from the clean pose
      // shuffle to the ball distance of a new club
      const step = 1 - Math.exp(-dt * 12), near = q => Math.abs(q) < 0.0004;
      root.position.x = near(standX - root.position.x) ? standX : lerp(root.position.x, standX, step);
      root.position.z = near(standZ - root.position.z) ? standZ : lerp(root.position.z, standZ, step);
      stance = near(stanceTo - stance) ? stanceTo : lerp(stance, stanceTo, step);
      root.rotation.y = Math.PI / 2 + work[C.turn];
      solveBody(work); solveLimbs(work);
      const open = work[C.wr] < 0.5 && openHand; mesh.handOpen.visible = open; mesh.handGrip.visible = !open;
      springs(dt, wind);
      B.chest.scale.set(1, 1, 1 + 0.010 * Math.sin(clock * 1.9)); // breathing

      // eyes: turn towards the target within their range; the lids follow, and blinks ride on top
      t1.copy(look).sub(root.position).applyQuaternion(q1.setFromAxisAngle(AY, -root.rotation.y)).sub(J.head.p).applyQuaternion(q2.copy(J.head.q).invert()); t1.y -= D.hc + eyeAt.y; t1.z -= D.hz + eyeAt.z;
      const yaw = Math.atan2(t1.x, t1.z), pit = Math.atan2(t1.y, Math.hypot(t1.x, t1.z)), ok = Math.abs(yaw) < 1.3 ? 1 : 0, fast = dt > 0 ? 1 - Math.exp(-dt * 20) : 1;
      gaze.x = lerp(gaze.x, clamp(yaw * 0.95, -0.40, 0.40) * ok, fast); gaze.y = lerp(gaze.y, clamp(pit * 0.85, -0.26, 0.20) * ok, fast);
      if (blinkT < 0 && clock > blinkAt) blinkT = 0;
      let shut = Math.max(lidded, clamp(-gaze.y * 1.0, 0, 0.28));
      if (blinkT >= 0) { blinkT += dt; if (blinkT > 0.17) { blinkT = -1; blinkAt = clock + (Math.random() < 0.15 ? 0.2 : 2 + Math.random() * 3.4); } else shut = Math.max(shut, blinkT < 0.06 ? smooth(0, 0.06, blinkT) : 1 - smooth(0.09, 0.17, blinkT)); }
      const ease = dt > 0 ? 1 - Math.exp(-dt * 13) : 1;
      for (let i = 0; i < MORPHS.length; i++) { now[i] = i ? lerp(now[i], mood[MORPHS[i]], ease) : shut; mesh.face.morphTargetInfluences[i] = mesh.lash.morphTargetInfluences[i] = now[i]; }
      if (ended && act === ended) endAct(true);
    }

    // ---- the rest of the contract ----
    function applyClub(first) {
      const next = putting ? 'putter' : clubKind(clubId);
      if (!first && next === kind) return;
      kind = next; const wasStance = stance;
      buildKeys();
      if (!clubGeo[kind]) clubGeo[kind] = buildClub(kind, cls.color, clubQ0.clone().invert());
      for (const n in clubMesh) clubMesh[n].geometry = clubGeo[kind][n];
      if (first) root.position.set(standX, 0, standZ);
      else { stance = wasStance; if (!act && pose === 'address') startBlend(0.25); }
    }
    function setClub(id) { clubId = id; putting = id === 'PT'; applyClub(false); }
    function setPutting(on) { on = !!on; if (on === putting) return; putting = on; if (!on && clubId === 'PT') clubId = 'PW'; applyClub(false); }
    function headPos(target) { return root.localToWorld(inHead(target, 0, 0, 0)); }
    function clubHeadPos(target) { return root.localToWorld(target.set(0, -L, 0).applyQuaternion(clubQ).add(grip)); }
    function dispose() { dead = true; act = null; if (group.parent) group.parent.remove(group); for (const k in clubGeo) for (const n in clubGeo[k]) clubGeo[k][n].dispose(); for (const q of trash) if (q && q.dispose) q.dispose(); }

    applyClub(true); ch.set(ADDR); update(0, null);

    return {
      group, headPos, setPose, play, setClub, setPutting, update, dispose, clubHeadPos,
      watch(point) { watching = !!point; if (point) watchAt.copy(point); }, // who the golfer looks at in the `show` pose (world space)
      setJiggle(v) { jig = clamp(+v || 0, 0, 1); },
      get footing() { return root.position; }, // where the golfer stands, seen from the ball
      get busy() { return !!act; }, // a one-shot is playing
      debug: { C, D, J, S, bones: B, hands, grip, root, softs, chains, mesh, mood, gaze, channels: work, model, get tracks() { return { back, down, follow }; } }
    };
  }

  return { create };
})();
