// The three golfers. Everything is built in code: one skinned mesh per golfer, posed by a small solver
// (body from animation channels, arms and legs by two-bone IK) and finished with springs for the wobble.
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
  const v3 = (x, y, z) => new V3(x, y, z);

  // ---------------------------------------------------------------------------------------------
  // Characters. Lengths in metres. sd = shoulder joint below the shoulder line. Joints stack up: hip, waist (s1), chest (s2), shoulders (s3), neck (s4), head (s5).
  // ---------------------------------------------------------------------------------------------
  const CHARS = {
    power: {
      key: 'bazza',
      hip: 0.86, s1: 0.14, s2: 0.17, s3: 0.20, s4: 0.035, s5: 0.072, hc: 0.105, sw: 0.206, sd: 0.050, hipW: 0.108,
      ua: 0.29, fa: 0.255, hd: 0.066, thigh: 0.405, shin: 0.375, ank: 0.085, hand: 1.22, foot: 1.16,
      head: { x: 0.118, u: 0.125, d: 0.138, f: 0.120, b: 0.126, jaw: 0.16, chin: 0.010 },
      mouthY: -0.082,
      skin: '#f3b58c', skinDark: '#e8906e', hair: '#d2662a',
      eyes: { ex: 0.041, ey: -0.004, w: 0.019, h: 0.024, iris: ['#1d5f8f', '#58c7f2'], lash: '#3a2030', brow: '#b9531f', browW: 0.0095, browY: 0.043, female: false, blush: '#ff7a5c' },
      style: { turn: 0.94, hip: 0.9, over: 14, handsUp: 1.0, stance: 1.12, bend: -3, lean: 1 }
    },
    balanced: {
      key: 'sunny',
      hip: 0.87, s1: 0.13, s2: 0.14, s3: 0.18, s4: 0.032, s5: 0.066, hc: 0.105, sw: 0.150, sd: 0.036, hipW: 0.082,
      ua: 0.262, fa: 0.235, hd: 0.056, thigh: 0.412, shin: 0.388, ank: 0.075, hand: 0.98, foot: 0.95,
      head: { x: 0.107, u: 0.120, d: 0.132, f: 0.112, b: 0.118, jaw: 0.34, chin: 0.012 },
      mouthY: -0.078,
      skin: '#ffcfa6', skinDark: '#f09a7c', hair: '#7d4631',
      eyes: { ex: 0.0415, ey: -0.012, w: 0.0225, h: 0.0285, iris: ['#0c6b4f', '#5fe09a'], lash: '#4a2320', brow: '#6e3a28', browW: 0.0048, browY: 0.043, female: true, blush: '#ff8a7a', freckles: true },
      style: { turn: 1.0, hip: 1.0, over: 0, handsUp: 1.0, stance: 1.0, bend: 0, lean: 1 }
    },
    accuracy: {
      key: 'mika',
      hip: 0.945, s1: 0.135, s2: 0.15, s3: 0.19, s4: 0.035, s5: 0.076, hc: 0.105, sw: 0.156, sd: 0.036, hipW: 0.084,
      ua: 0.285, fa: 0.255, hd: 0.058, thigh: 0.447, shin: 0.428, ank: 0.075, hand: 1.0, foot: 1.0,
      head: { x: 0.103, u: 0.119, d: 0.137, f: 0.110, b: 0.117, jaw: 0.38, chin: 0.012 },
      mouthY: -0.082,
      skin: '#ffdcc2', skinDark: '#ee9f90', hair: '#2f2a5c',
      eyes: { ex: 0.0405, ey: -0.010, w: 0.0225, h: 0.0245, iris: ['#3b2a86', '#9d8bff'], lash: '#1f1a38', brow: '#2f2a5c', browW: 0.0042, browY: 0.040, female: true, blush: '#ff9d9d', calm: true },
      style: { turn: 0.97, hip: 0.95, over: -14, handsUp: 0.94, stance: 0.96, bend: 2, lean: 0.8 }
    }
  };

  // len = grip centre to sweet spot. ballX = ball ahead of the middle of the stance.
  const CLUBS = {
    driver: { len: 1.00, stance: 0.46, ballX: 0.13, bend: 31, hang: 0.31 },
    wood:   { len: 0.95, stance: 0.42, ballX: 0.10, bend: 33, hang: 0.29 },
    iron:   { len: 0.88, stance: 0.37, ballX: 0.05, bend: 36, hang: 0.25 },
    wedge:  { len: 0.83, stance: 0.31, ballX: 0.02, bend: 38, hang: 0.22 },
    putter: { len: 0.80, stance: 0.27, ballX: 0.03, bend: 47, hang: 0.10 }
  };
  const clubKind = id => id === 'DR' ? 'driver' : id === '3W' ? 'wood' : id === 'PT' ? 'putter' : (id === 'PW' || id === 'SW') ? 'wedge' : 'iron';
  const BALL_Y = 0.03, FACE_BACK = 0.018; // the face sits just behind the ball's centre

  // ---------------------------------------------------------------------------------------------
  // Shape helpers. A part is {p: positions, uv, i: indices, w: weights per vertex or null}.
  // ---------------------------------------------------------------------------------------------
  // Catmull-Rom through a list of numbers, t runs 0..n-1.
  function cr(arr, t) {
    const n = arr.length;
    if (n === 1) return arr[0];
    const i = clamp(Math.floor(t), 0, n - 2), f = t - i, p1 = arr[i], p2 = arr[i + 1];
    const p0 = i > 0 ? arr[i - 1] : 2 * p1 - p2, p3 = i < n - 2 ? arr[i + 2] : 2 * p2 - p1;
    return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f * f * f);
  }
  function mixW(a, b, f) {
    if (typeof a === 'string') a = { [a]: 1 };
    if (typeof b === 'string') b = { [b]: 1 };
    const o = {};
    for (const k in a) o[k] = (o[k] || 0) + a[k] * (1 - f);
    for (const k in b) o[k] = (o[k] || 0) + b[k] * f;
    return o;
  }
  function wAt(w, t01) {
    if (!w) return null;
    if (typeof w === 'function') return w(t01);
    if (!Array.isArray(w)) return w;
    const t = t01 * (w.length - 1), i = clamp(Math.floor(t), 0, w.length - 2);
    return mixW(w[i], w[i + 1], t - i);
  }

  // Generic surface. f(u, v, out) for u, v in 0..1.
  function surf(nu, nv, f, open) {
    const p = [], uv = [], i = [], o = v3();
    for (let b = 0; b <= nv; b++) for (let a = 0; a <= nu; a++) { f(a / nu, b / nv, o); p.push(o.x, o.y, o.z); uv.push(a / nu, b / nv); }
    for (let b = 0; b < nv; b++) for (let a = 0; a < nu; a++) {
      const q = b * (nu + 1) + a, r = q + nu + 1;
      i.push(q, q + 1, r, q + 1, r + 1, r);
    }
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
      const ax = p[a] - cx, ay = p[a + 1] - cy, az = p[a + 2] - cz, bx = p[b] - cx, by = p[b + 1] - cy, bz = p[b + 2] - cz;
      const dx = p[c] - cx, dy = p[c + 1] - cy, dz = p[c + 2] - cz;
      vol += ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx);
    }
    if (vol < 0) for (let k = 0; k < g.i.length; k += 3) { const t = g.i[k + 1]; g.i[k + 1] = g.i[k + 2]; g.i[k + 2] = t; }
  }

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
    const at = (t, q) => q.set(cr(px, t * last), cr(py, t * last), cr(pz, t * last));
    const p = [], uv = [], i = [], w = o.w ? [] : null;
    rows.forEach((row, ri) => {
      const t = row[0];
      at(Math.min(1, t + e), T); T.sub(at(Math.max(0, t - e), c2)).normalize();
      at(t, c);
      if (typeof o.ref === 'function') o.ref(c, ref); else if (o.ref) ref.set(o.ref[0], o.ref[1], o.ref[2]); else ref.set(0, 0, 1);
      B.crossVectors(T, ref).normalize(); N.crossVectors(B, T);
      const a = Math.max(0.0004, cr(ra, t * rl)), b = Math.max(0.0004, cr(rb, t * rl));
      const push = row[3] * row[1] * (o.capL === undefined ? Math.min(a, b) : o.capL);
      const ww = w && wAt(o.w, t);
      for (let k = 0; k <= n; k++) {
        const h = (k / n) * TAU, x = Math.cos(h) * a * row[2], y = Math.sin(h) * b * row[2];
        p.push(c.x + B.x * x + N.x * y + T.x * push, c.y + B.y * x + N.y * y + T.y * push, c.z + B.z * x + N.z * y + T.z * push);
        uv.push(k / n, t);
        if (w) w.push(ww);
      }
      if (ri) for (let k = 0; k < n; k++) { const q = ri * (n + 1) + k, r = q - n - 1; i.push(r, r + 1, q, r + 1, q + 1, q); }
    });
    const g = { p, uv, i, w }; orient(g); return g;
  }

  // Stack of horizontal oval rings: [y, half width, front depth, back depth, centre z]. mod(angle, t) scales a ring point.
  function rings(o) {
    const R = o.r, col = k => R.map(q => q[k] || 0), Y = col(0), X = col(1), F = col(2), K = col(3), Z = col(4);
    const n = o.n || 28, m = o.m || (R.length - 1) * 3, ex = 2 / (o.e || 2.2), L = R.length - 1;
    const caps = o.cap === false ? 0 : 1, total = m + caps * 2;
    const g = surf(n, total, (u, v, q) => {
      const row = Math.round(v * total) - caps, t = clamp(row / m, 0, 1), k = row < 0 || row > m ? 0.001 : 1;
      const a = u * TAU + Math.PI / 2, c = Math.cos(a), s = Math.sin(a), md = o.mod ? o.mod(a, t) : 1;
      q.set((o.x || 0) + Math.sign(c) * Math.pow(Math.abs(c), ex) * cr(X, t * L) * k * md, cr(Y, t * L),
        cr(Z, t * L) + Math.sign(s) * Math.pow(Math.abs(s), ex) * cr(s > 0 ? F : K, t * L) * k * md);
    });
    if (o.w) {
      g.w = [];
      for (let b = 0; b <= total; b++) { const ww = wAt(o.w, clamp((b - caps) / m, 0, 1)); for (let a = 0; a <= n; a++) g.w.push(ww); }
    }
    return g;
  }
  const torus = (R, r, sz, flat) => surf(28, 10, (u, v, o) => {
    const a = u * TAU, b = v * TAU, q = R + Math.cos(b) * r;
    o.set(Math.cos(a) * q, Math.sin(b) * r * (flat || 1), Math.sin(a) * q * (sz || 1));
  });

  // Collects parts into one geometry. Group 0 = plain vertex colours, group 1 = the patterned cloth.
  // add options: color, w (bones), soft (extra pull towards wobbly bones), ink (outline width), uv, group, m (transform).
  function makeBuilder(boneIds) {
    const P = [], N = [], K = [], U = [], INK = [], SI = [], SW = [], G = [[], []], cols = new Map(), mv = v3();
    const color = h => { let c = cols.get(h); if (!c) { c = new THREE.Color(h); cols.set(h, c); } return c; };
    function add(part, o) {
      const base = P.length / 3, n = part.p.length / 3, p = part.p;
      if (o.m) for (let k = 0; k < p.length; k += 3) { mv.set(p[k], p[k + 1], p[k + 2]).applyMatrix4(o.m); p[k] = mv.x; p[k + 1] = mv.y; p[k + 2] = mv.z; }
      // Smooth normals across seams and poles: gather face normals by position.
      const map = new Map(), key = new Array(n);
      for (let k = 0; k < n; k++) {
        const s = Math.round(p[k * 3] * 2e4) + '_' + Math.round(p[k * 3 + 1] * 2e4) + '_' + Math.round(p[k * 3 + 2] * 2e4);
        let e = map.get(s); if (!e) { e = [0, 0, 0]; map.set(s, e); } key[k] = e;
      }
      for (let k = 0; k < part.i.length; k += 3) {
        const a = part.i[k] * 3, b = part.i[k + 1] * 3, c = part.i[k + 2] * 3;
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        for (const q of [a, b, c]) { const e = key[q / 3]; e[0] += nx; e[1] += ny; e[2] += nz; }
      }
      for (let k = 0; k < n; k++) {
        const x = p[k * 3], y = p[k * 3 + 1], z = p[k * 3 + 2], u = part.uv[k * 2], v = part.uv[k * 2 + 1], e = key[k], l = Math.hypot(e[0], e[1], e[2]) || 1;
        P.push(x, y, z); N.push(e[0] / l, e[1] / l, e[2] / l);
        const c = color(typeof o.color === 'function' ? o.color(x, y, z, u, v) : o.color);
        K.push(c.r, c.g, c.b);
        if (o.uv) { const q = o.uv(u, v, x, y, z); U.push(q[0], q[1]); } else U.push(u, v);
        INK.push(o.ink === undefined ? 1 : typeof o.ink === 'function' ? o.ink(x, y, z) : o.ink);
        if (boneIds) {
          let w = part.w ? part.w[k] : typeof o.w === 'function' ? o.w(x, y, z, u, v) : o.w;
          if (typeof w === 'string') w = { [w]: 1 };
          if (o.soft) for (const s of o.soft) {
            const d = Math.hypot(x - s.c.x, y - s.c.y, z - s.c.z) / s.r;
            if (d < 1) w = mixW(w, s.b, (1 - d * d) * (1 - d * d) * s.k);
          }
          const list = Object.keys(w).filter(q => w[q] > 0.002).sort((a, b) => w[b] - w[a]).slice(0, 4);
          let sum = 0; for (const q of list) sum += w[q];
          for (let j = 0; j < 4; j++) {
            if (j < list.length) {
              if (boneIds[list[j]] === undefined) throw new Error('golfer: no bone ' + list[j]);
              SI.push(boneIds[list[j]]); SW.push(w[list[j]] / sum);
            } else { SI.push(0); SW.push(0); }
          }
        }
      }
      const g = G[o.group || 0];
      for (const q of part.i) g.push(q + base);
    }
    function build() {
      const g = new THREE.BufferGeometry(), f = (a, s) => new THREE.Float32BufferAttribute(a, s);
      g.setAttribute('position', f(P, 3)); g.setAttribute('normal', f(N, 3)); g.setAttribute('color', f(K, 3));
      g.setAttribute('uv', f(U, 2)); g.setAttribute('ink', f(INK, 1));
      if (boneIds) { g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(SI, 4)); g.setAttribute('skinWeight', f(SW, 4)); }
      g.setIndex(G[0].concat(G[1]));
      g.addGroup(0, G[0].length, 0); if (G[1].length) g.addGroup(G[0].length, G[1].length, 1);
      return g;
    }
    return { add, build };
  }

  // ---------------------------------------------------------------------------------------------
  // Materials and painted textures
  // ---------------------------------------------------------------------------------------------
  let ramp = null;
  function toonRamp() {
    if (ramp) return ramp;
    ramp = new THREE.DataTexture(new Uint8Array([88, 88, 88, 96, 160, 205, 205, 205]), 8, 1, THREE.RedFormat);
    ramp.minFilter = ramp.magFilter = THREE.NearestFilter; ramp.needsUpdate = true;
    return ramp;
  }
  // Ink outline: the mesh again, inside out and pushed along its normals by a roughly constant screen width.
  function inkMaterial() {
    const m = new THREE.MeshBasicMaterial({ color: WP.config.colors.ink, side: THREE.BackSide, vertexColors: true });
    m.onBeforeCompile = s => {
      s.vertexShader = 'attribute float ink;\n' + s.vertexShader.replace('#include <project_vertex>', `
        #ifdef USE_SKINNING
          vec3 inkN = objectNormal;
        #else
          vec3 inkN = normal;
        #endif
        float inkD = -( modelViewMatrix * vec4( transformed, 1.0 ) ).z;
        transformed += normalize( inkN + vec3( 1e-6 ) ) * ink * clamp( inkD * 0.0036 / projectionMatrix[ 1 ][ 1 ], 0.0012, 0.03 );
        #include <project_vertex>`);
      s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', 'diffuseColor.rgb = mix( diffuse, vColor.rgb * 0.22, 0.4 );');
    };
    return m;
  }
  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    return t;
  }

  const PATTERNS = {
    // Hibiscus and palm leaves on coral.
    bazza(g, w) {
      g.fillStyle = '#ff5468'; g.fillRect(0, 0, w, w);
      const wrap = (x, y, f) => { for (const dx of [-w, 0, w]) for (const dy of [-w, 0, w]) { g.save(); g.translate(x + dx, y + dy); f(); g.restore(); } };
      const leaf = (x, y, r, s, col) => wrap(x, y, () => {
        g.rotate(r); g.scale(s, s); g.fillStyle = col;
        for (let k = -4; k <= 4; k++) { g.save(); g.rotate(k * 0.3); g.beginPath(); g.ellipse(0, -44 + Math.abs(k) * 3, 7, 40, 0, 0, TAU); g.fill(); g.restore(); }
      });
      const flower = (x, y, r, s, col, mid) => wrap(x, y, () => {
        g.rotate(r); g.scale(s, s);
        for (let k = 0; k < 5; k++) {
          g.save(); g.rotate(k * TAU / 5); g.beginPath(); g.moveTo(0, 0);
          g.bezierCurveTo(-36, -18, -34, -64, -8, -62); g.quadraticCurveTo(0, -54, 8, -62); g.bezierCurveTo(34, -64, 36, -18, 0, 0);
          g.fillStyle = col; g.fill(); g.lineWidth = 4; g.strokeStyle = 'rgba(120,20,50,.35)'; g.stroke(); g.restore();
        }
        g.fillStyle = mid; g.beginPath(); g.arc(0, 0, 15, 0, TAU); g.fill();
        g.strokeStyle = '#fff3a0'; g.lineWidth = 7; g.lineCap = 'round'; g.beginPath(); g.moveTo(0, 0); g.lineTo(18, -24); g.stroke();
      });
      leaf(120, 150, 0.6, 1.5, '#12a89b'); leaf(385, 80, -0.9, 1.3, '#0e8f95'); leaf(420, 380, 2.4, 1.5, '#12a89b'); leaf(150, 420, 3.6, 1.35, '#0e8f95');
      flower(110, 110, 0.2, 1.15, '#ffd84a', '#ff7a2f'); flower(380, 170, 1.0, 1.2, '#ffffff', '#ff4d7a');
      flower(250, 330, 0.5, 1.1, '#ffd84a', '#ff7a2f'); flower(470, 430, 2.1, 1.05, '#ffffff', '#ff4d7a'); flower(70, 420, 1.4, 0.95, '#ffb3d1', '#ff4d7a');
    },
    // Yellow polo with a chest stripe. v runs up the shirt.
    sunny(g, w, h) {
      g.fillStyle = '#ffc62e'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffffff'; g.fillRect(0, h * 0.34, w, h * 0.13);
      g.fillStyle = '#ff6f61'; g.fillRect(0, h * 0.475, w, h * 0.03); g.fillRect(0, h * 0.305, w, h * 0.03);
    },
    // Argyle vest.
    mika(g, w) {
      g.fillStyle = '#1c7fd6'; g.fillRect(0, 0, w, w);
      const dia = (x, y, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(x, y - w * 0.5); g.lineTo(x + w * 0.25, y); g.lineTo(x, y + w * 0.5); g.lineTo(x - w * 0.25, y); g.fill(); };
      dia(w * 0.25, w * 0.5, '#173f8f'); dia(w * 0.75, w * 0.5, '#4cc3ff');
      g.strokeStyle = '#f4fbff'; g.lineWidth = w * 0.012; g.setLineDash([w * 0.03, w * 0.022]);
      for (let k = -2; k < 4; k++) {
        g.beginPath(); g.moveTo(k * w * 0.5, 0); g.lineTo((k + 1) * w * 0.5, w); g.moveTo((k + 1) * w * 0.5, 0); g.lineTo(k * w * 0.5, w); g.stroke();
      }
    }
  };

  // ---- Faces: two sheets of expressions, eyes with brows, and mouths ---------------------------
  const EYE = { open: 0, half: 1, shut: 2, happy: 3, sad: 4, focus: 5, wide: 6, cool: 7 };
  const MOUTH = { smile: 0, grin: 1, bite: 2, chew: 3, frown: 4, grit: 5, oh: 6, smirk: 7 };
  const EW = 0.176, EH = 0.132, EY = 0.082; // metres covered by the eye sheet, and its top edge
  const MW = 0.092, MH = 0.069;             // metres covered by the mouth sheet, centred on the mouth

  function eyeSheet(E) {
    return canvasTex(1024, 1536, g => {
      for (let f = 0; f < 8; f++) {
        g.save(); g.translate((f % 2) * 512, (f >> 1) * 384);
        g.beginPath(); g.rect(2, 2, 508, 380); g.clip();
        drawEyes(g, f, E);
        g.restore();
      }
    });
  }
  function drawEyes(g, f, E) {
    const S = 512 / EW, W = E.w * S, H = E.h * S;
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const side of [-1, 1]) {
      g.save(); g.translate((side * E.ex / EW + 0.5) * 512, (EY - E.ey) * S); g.scale(side, 1); // +x = towards the ear
      // blush
      const by = H * 1.45, bx = W * 0.55, gr = g.createRadialGradient(bx, by, 2, bx, by, W * 0.95), strong = f === EYE.happy || f === EYE.sad;
      const rgb = [1, 3, 5].map(q => parseInt(E.blush.slice(q, q + 2), 16)).join(',');
      gr.addColorStop(0, 'rgba(' + rgb + ',' + (strong ? 0.75 : 0.5) + ')'); gr.addColorStop(1, 'rgba(' + rgb + ',0)');
      g.save(); g.translate(0, by); g.scale(1, 0.62); g.translate(0, -by); g.fillStyle = gr; g.beginPath(); g.arc(bx, by, W, 0, TAU); g.fill(); g.restore();
      if (E.freckles) { g.fillStyle = 'rgba(200,95,50,.55)'; for (const q of [[-0.25, 1.3], [0.1, 1.42], [0.45, 1.3], [0.2, 1.62], [-0.1, 1.6]]) { g.beginPath(); g.arc(q[0] * W, q[1] * H, 3.4, 0, TAU); g.fill(); } }

      const lashW = E.female ? H * 0.17 : H * 0.15;
      g.strokeStyle = E.lash; g.fillStyle = E.lash;
      if (f === EYE.shut || f === EYE.happy) {
        const up = f === EYE.happy, y0 = up ? H * 0.42 : H * 0.12, c = up ? -H * 1.15 : H * 0.95;
        g.lineWidth = lashW * 1.05;
        g.beginPath(); g.moveTo(-W * 0.92, y0); g.quadraticCurveTo(0, y0 + c, W * 0.98, y0 - (up ? 0 : H * 0.08)); g.stroke();
        if (E.female) { g.lineWidth = lashW * 0.55; g.beginPath(); g.moveTo(W * 0.9, y0); g.lineTo(W * 1.28, y0 + (up ? H * 0.12 : H * 0.2)); if (!up) { g.moveTo(W * 0.62, y0 + H * 0.3); g.lineTo(W * 0.86, y0 + H * 0.56); } g.stroke(); }
      } else {
        const o = f === EYE.half ? 0.35 : f === EYE.cool ? 0.5 : f === EYE.focus ? 0.76 : f === EYE.wide ? 1.12 : f === EYE.sad ? 0.8 : E.calm ? 0.86 : 1;
        const inY = f === EYE.sad ? -H * 0.05 : H * 0.18, outY = f === EYE.sad ? H * 0.16 : f === EYE.focus ? -H * 0.22 : -H * 0.06;
        const lid = () => { g.moveTo(-W * 0.94, inY); g.bezierCurveTo(-W * 0.72, -H * 1.18 * o, W * 0.5, -H * 1.36 * o, W, outY); };
        const eye = () => { g.beginPath(); lid(); g.bezierCurveTo(W * 0.95, H * 0.7, W * 0.45, H * 1.0, -W * 0.05, H * 1.0); g.bezierCurveTo(-W * 0.55, H * 1.0, -W * 0.86, H * 0.65, -W * 0.94, inY); };
        g.save(); eye(); g.fillStyle = '#ffffff'; g.fill(); g.clip();
        // iris
        const ix = -W * 0.06, iy = H * (f === EYE.cool ? 0.02 : 0.06), k = f === EYE.wide ? 0.86 : 1, rx = W * (E.female ? 0.66 : 0.62) * k, ry = H * 0.88 * k;
        const ig = g.createLinearGradient(0, iy - ry, 0, iy + ry);
        ig.addColorStop(0, E.iris[0]); ig.addColorStop(0.45, E.iris[0]); ig.addColorStop(1, E.iris[1]);
        g.fillStyle = E.lash; g.beginPath(); g.ellipse(ix, iy, rx * 1.09, ry * 1.07, 0, 0, TAU); g.fill();
        g.fillStyle = ig; g.beginPath(); g.ellipse(ix, iy, rx, ry, 0, 0, TAU); g.fill();
        g.fillStyle = E.iris[1]; g.globalAlpha = 0.9; g.beginPath(); g.ellipse(ix, iy + ry * 0.52, rx * 0.62, ry * 0.3, 0, 0, TAU); g.fill(); g.globalAlpha = 1;
        g.fillStyle = '#130f24'; g.beginPath(); g.ellipse(ix, iy - ry * 0.02, rx * 0.46, ry * 0.46, 0, 0, TAU); g.fill();
        // lid shadow, then highlights on the same side of both eyes
        g.fillStyle = 'rgba(40,40,90,.22)'; g.beginPath(); lid(); g.lineTo(W, -H * 0.02 + outY); g.bezierCurveTo(W * 0.5, -H * 0.92 * o, -W * 0.72, -H * 0.76 * o, -W * 0.94, inY + H * 0.12); g.fill();
        g.fillStyle = '#ffffff';
        g.beginPath(); g.ellipse(ix - side * rx * 0.36, iy - ry * 0.4 * (o < 0.7 ? 0.2 : 1), rx * 0.33, ry * 0.27, 0, 0, TAU); g.fill();
        g.beginPath(); g.ellipse(ix + side * rx * 0.4, iy + ry * 0.42, rx * 0.16, ry * 0.13, 0, 0, TAU); g.fill();
        if (f === EYE.sad) { g.globalAlpha = 0.85; g.beginPath(); g.ellipse(ix, iy + ry * 0.75, rx * 0.8, ry * 0.2, 0, 0, TAU); g.fill(); g.globalAlpha = 1; }
        g.restore();
        // lashes
        g.strokeStyle = E.lash; g.lineWidth = lashW; g.beginPath(); lid(); g.stroke();
        if (E.female) {
          g.lineWidth = lashW * 0.62; g.beginPath(); g.moveTo(W * 0.96, outY); g.quadraticCurveTo(W * 1.16, outY - H * 0.06, W * 1.32, outY - H * 0.26);
          g.moveTo(W * 0.72, outY - H * 0.4 * o); g.quadraticCurveTo(W * 0.96, outY - H * 0.5 * o, W * 1.1, outY - H * 0.66 * o); g.stroke();
        }
        g.lineWidth = lashW * 0.34; g.beginPath(); g.moveTo(W * 0.9, H * 0.45); g.quadraticCurveTo(W * 0.7, H * 0.98, W * 0.05, H * 1.02); g.stroke();
        g.globalAlpha = 0.45; g.lineWidth = lashW * 0.26; g.beginPath(); g.moveTo(-W * 0.45, -H * 1.12 * o); g.quadraticCurveTo(W * 0.2, -H * 1.36 * o, W * 0.8, -H * 0.86 * o); g.stroke(); g.globalAlpha = 1;
      }
      // brow
      const tilt = f === EYE.sad ? 0.42 : f === EYE.focus ? -0.36 : f === EYE.cool ? (side > 0 ? 0.16 : -0.14) : f === EYE.wide ? 0.12 : 0.02;
      const lift = f === EYE.wide || f === EYE.happy ? -H * 0.28 : f === EYE.focus ? H * 0.2 : f === EYE.cool && side > 0 ? -H * 0.2 : 0;
      g.save(); g.translate(W * 0.08, -(E.browY - E.ey) * S * 0.92 + lift); g.rotate(tilt);
      g.strokeStyle = E.brow; g.lineWidth = E.browW * S;
      g.beginPath(); g.moveTo(-W * 0.72, H * 0.06); g.quadraticCurveTo(W * 0.05, -H * 0.24, W * 0.86, H * 0.08); g.stroke(); g.restore();
      g.restore();
    }
  }
  function mouthSheet() {
    return canvasTex(512, 768, g => {
      for (let f = 0; f < 8; f++) {
        g.save(); g.translate((f % 2) * 256 + 128, (f >> 1) * 192 + 96);
        g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#6b2230'; g.lineWidth = 7;
        const open = (w, h, top) => {
          g.beginPath(); g.moveTo(-w, -top); g.quadraticCurveTo(0, -top + top * 0.7, w, -top); g.bezierCurveTo(w * 0.95, h * 0.9, w * 0.45, h, 0, h); g.bezierCurveTo(-w * 0.45, h, -w * 0.95, h * 0.9, -w, -top); g.closePath();
          g.fillStyle = '#8c1f36'; g.fill(); g.save(); g.clip();
          g.fillStyle = '#ff7d8a'; g.beginPath(); g.ellipse(0, h * 0.95, w * 0.62, h * 0.5, 0, 0, TAU); g.fill();
          g.fillStyle = '#fff'; g.fillRect(-w, -top - 10, w * 2, 10 + top * 0.35 + h * 0.24); g.restore(); g.stroke();
        };
        if (f === MOUTH.smile) { g.beginPath(); g.moveTo(-30, -7); g.quadraticCurveTo(0, 19, 30, -7); g.stroke(); }
        if (f === MOUTH.grin) open(44, 44, 14);
        if (f === MOUTH.bite) open(42, 62, 34);
        if (f === MOUTH.chew) {
          g.beginPath(); g.moveTo(-20, 2); g.quadraticCurveTo(-10, 12, 0, 2); g.quadraticCurveTo(10, 12, 20, 2); g.stroke();
          g.fillStyle = '#b5713a'; for (const q of [[-34, 16, 5], [33, 8, 4], [26, 22, 5], [-22, 27, 3.5]]) { g.beginPath(); g.arc(q[0], q[1], q[2], 0, TAU); g.fill(); }
        }
        if (f === MOUTH.frown) { g.beginPath(); g.moveTo(-26, 14); g.quadraticCurveTo(-8, -12, 6, 0); g.quadraticCurveTo(17, 8, 27, 13); g.stroke(); }
        if (f === MOUTH.grit) {
          g.beginPath(); g.moveTo(-32, -12); g.quadraticCurveTo(0, -5, 32, -12); g.quadraticCurveTo(38, 4, 28, 17); g.quadraticCurveTo(0, 22, -28, 17); g.quadraticCurveTo(-38, 4, -32, -12); g.closePath(); g.fillStyle = '#fff'; g.fill(); g.stroke();
          g.lineWidth = 3; g.beginPath(); g.moveTo(-30, 4); g.quadraticCurveTo(0, 9, 30, 4); g.moveTo(-11, -8); g.lineTo(-11, 18); g.moveTo(11, -8); g.lineTo(11, 18); g.stroke();
        }
        if (f === MOUTH.oh) { g.beginPath(); g.ellipse(0, 4, 13, 17, 0, 0, TAU); g.fillStyle = '#8c1f36'; g.fill(); g.stroke(); }
        if (f === MOUTH.smirk) { g.beginPath(); g.moveTo(-22, 5); g.quadraticCurveTo(8, 14, 28, -10); g.stroke(); }
        g.restore();
      }
    });
  }
  function starTex() {
    return canvasTex(64, 64, g => {
      g.translate(32, 32); g.fillStyle = '#fff'; g.strokeStyle = '#ffb11f'; g.lineWidth = 5; g.lineJoin = 'round'; g.beginPath();
      for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, r = k % 2 ? 9 : 27; g.lineTo(Math.sin(a) * r, -Math.cos(a) * r); }
      g.closePath(); g.stroke(); g.fill();
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Head shape, shared by skin, face sheets and hair
  // ---------------------------------------------------------------------------------------------
  // Point on the head for a direction (yaw 0 = nose, + = golfer's left; el = up), lifted off the skin.
  function headPoint(D, yaw, el, lift, out) {
    const H = D.head, ce = Math.max(0, Math.cos(el)), y = Math.sin(el), sx = Math.sin(yaw), cz = Math.cos(yaw), t = y < 0 ? -y : 0;
    const zc = cz > 0 && y < 0 ? Math.pow(ce, 0.6) : ce; // a flatter face with a forward chin
    out.set(sx * ce * (H.x + lift) * (1 - H.jaw * Math.pow(t, 1.7)), y * ((y > 0 ? H.u : H.d) + lift),
      cz * zc * ((cz > 0 ? H.f : H.b) + lift) * (1 - (cz > 0 ? 0.10 : 0.34) * t * t) + H.chin * t * t);
    return out;
  }
  // The same surface, found from a straight-on (x, y) position, so the painted face is not distorted.
  function facePoint(D, x, y, lift, out) {
    const H = D.head, sy = clamp(y / (y > 0 ? H.u : H.d), -0.985, 0.985), el = Math.asin(sy), t = sy < 0 ? -sy : 0;
    const yaw = Math.asin(clamp(x / (H.x * (1 - H.jaw * Math.pow(t, 1.7)) * Math.cos(el)), -0.985, 0.985));
    return headPoint(D, yaw, el, lift, out);
  }

  // ---------------------------------------------------------------------------------------------
  // Building a golfer
  // ---------------------------------------------------------------------------------------------
  function buildModel(D) {
    const yW = D.hip + D.s1, yC = yW + D.s2, yS = yC + D.s3, yN = yS + D.s4, yH = yN + D.s5, yK = yH + D.hc; // yK = middle of the skull
    const bones = [], ids = {}, bind = {};
    const addBone = (name, p, q) => { ids[name] = bones.length; bones.push(name); bind[name] = { p: p.clone(), q: q ? q.clone() : new Quat() }; };
    addBone('pelvis', v3(0, D.hip, 0)); addBone('spine', v3(0, yW, 0)); addBone('chest', v3(0, yC, 0)); addBone('head', v3(0, yH, 0));
    const armDir = {}, limbQ = new Quat();
    for (const s of ['L', 'R']) {
      const k = s === 'L' ? 1 : -1, sh = v3(k * D.sw, yS - D.sd, 0), dir = v3(k * 0.62, -0.785, 0).normalize();
      armDir[s] = dir; limbBasis(dir, v3(0, 0, -1), limbQ);
      addBone('ua' + s, sh, limbQ); addBone('fa' + s, sh.clone().addScaledVector(dir, D.ua), limbQ);
      addBone('ha' + s, v3(0, 0, 0)); // the fist is modelled around its own origin
      addBone('th' + s, v3(k * D.hipW, D.hip, 0)); addBone('sh' + s, v3(k * D.hipW, D.hip - D.thigh, 0)); addBone('ft' + s, v3(k * D.hipW, D.ank, 0));
    }

    const softs = [], chains = [], soft = {};
    // A soft bone: follows joint j with a springy delay. f = Hz, z = damping, g = how much shows, max = metres.
    function addSoft(b, j, p, o) {
      addBone(b, p); soft[b] = p;
      softs.push(Object.assign({ b, j, p: p.clone().sub(bind[j].p), f: 3, z: 0.2, g: 1, max: 0.03, wind: 0, ax: [1, 1, 1], sq: 0 }, o));
    }
    // A chain of springy bones through the given points. behind = never comes further forward than this on the chest.
    // bend = how far (degrees) the first and last links may turn from rest, so a fast move cannot fling the strand up like a spike.
    function addChain(name, j, pts, o) {
      for (let k = 0; k < pts.length - 1; k++) addBone(name + k, pts[k]);
      chains.push(Object.assign({ name, j, pts: pts.map(q => q.clone().sub(bind[j].p)), k0: 60, k1: 20, drag: 2.4, grav: 7, wind: 1.6, r: 0.02, bend: [40, 70] }, o));
    }
    // Weights along a strand: `base` until t0, then along the chain.
    const chainW = (name, n, t0, base) => t => {
      const s = (t - t0) / (1 - t0) * n;
      if (s <= 0) return mixW(base, name + 0, clamp(1 + s * 2, 0, 1) * 0.5);
      if (s < 0.5) return mixW(base, name + 0, 0.5 + s);
      const i = Math.floor(s - 0.5);
      return i >= n - 1 ? { [name + (n - 1)]: 1 } : mixW(name + i, name + (i + 1), s - 0.5 - i);
    };
    // Four bones around a hem or brim, shared out by angle.
    function addFlap(name, j, c, rx, rf, rb, o) {
      addSoft(name + 'F', j, v3(c.x, c.y, c.z + rf), o); addSoft(name + 'B', j, v3(c.x, c.y, c.z - rb), o);
      addSoft(name + 'L', j, v3(c.x + rx, c.y, c.z), o); addSoft(name + 'R', j, v3(c.x - rx, c.y, c.z), o);
    }
    const flapW = (name, x, z) => { const l = Math.hypot(x, z) || 1, c = x / l, s = z / l; return { [name + (s > 0 ? 'F' : 'B')]: s * s, [name + (c > 0 ? 'L' : 'R')]: c * c }; };

    const K = v3(0, yK, 0), headM = new THREE.Matrix4().makeTranslation(0, yK, 0);
    const fem = D.key !== 'bazza';
    const chest = { f: fem ? 3.4 : 3.0, z: 0.26, g: 0.6, max: fem ? 0.012 : 0.018, ax: [0.4, 1, 0.5] };
    const cheek = { f: 4.5, z: 0.22, g: 0.55, max: fem ? 0.007 : 0.012 };
    const ck = headPoint(D, 38 * RAD, -36 * RAD, 0, v3());
    for (const k of [1, -1]) {
      const s = k > 0 ? 'L' : 'R';
      addSoft('ch' + s, 'chest', v3(k * (fem ? 0.056 : 0.085), yS - (fem ? 0.125 : 0.13), fem ? 0.085 : 0.13), chest);
      addSoft('ck' + s, 'head', v3(k * ck.x, yK + ck.y, ck.z), cheek);
    }
    const cheekSoft = ['ckL', 'ckR'].map(b => ({ b, c: soft[b], r: 0.062, k: 0.95 }));
    const chestSoft = ['chL', 'chR'].map(b => ({ b, c: soft[b], r: fem ? 0.085 : 0.12, k: 0.85 }));

    // Bones that characters add must exist before the mesh is built.
    const dress = DRESS[D.key];
    const ctx = { D, yS, yH, yK, K, addSoft, addChain, addFlap, chainW, flapW, soft, chestSoft, armDir, bind };
    dress.bones(ctx);
    const B = ctx.B = makeBuilder(ids);
    ctx.headAdd = (part, o) => { o.m = o.m ? headM.clone().multiply(o.m) : headM; if (!o.w && !part.w) o.w = 'head'; B.add(part, o); };

    // ---- skin ----
    ctx.headAdd(surf(36, 26, (u, v, o) => headPoint(D, u * TAU, Math.PI / 2 - v * Math.PI, 0, o)), { color: D.skin, soft: cheekSoft });
    for (const k of [-1, 1]) {
      ctx.headAdd(ball(k * D.head.x * 0.985, -0.012, -0.008, 0.013, 0.027, 0.019, 10), { color: D.skin });
      ctx.headAdd(ball(k * D.head.x * 1.06, -0.012, -0.002, 0.006, 0.016, 0.010, 8), { color: D.skinDark, ink: 0 });
    }
    const nr = fem ? 0.042 : 0.062;
    B.add(tube({ pts: [[0, yS - 0.03, -0.012], [0, yS + 0.03, -0.006], [0, yH + 0.02, 0.0], [0, yH + 0.06, 0.004]], r: [nr * 1.25, nr, nr * 0.98, nr], n: 16, w: ['chest', { chest: 0.75, head: 0.25 }, { chest: 0.3, head: 0.7 }, 'head'] }), { color: D.skin });

    for (const s of ['L', 'R']) {
      const k = s === 'L' ? 1 : -1;
      addFist(B, 'ha' + s, k, D.hand, dress.glove && s === 'L' ? dress.glove : D.skin);
      const sh = bind['ua' + s].p, d = armDir[s], at = q => v3().copy(sh).addScaledVector(d, q);
      ctx['arm' + s] = at;
      const u = 'ua' + s, f = 'fa' + s, A = D.ua, F = D.fa;
      B.add(tube({
        pts: [at(0), at(A * 0.4), at(A * 0.82), at(A), at(A + F * 0.18), at(A + F * 0.5), at(A + F * 0.8), at(A + F)], r: dress.armR, n: 12, m: 21,
        w: [{ chest: 0.4, [u]: 0.6 }, u, { [u]: 0.88, [f]: 0.12 }, { [u]: 0.5, [f]: 0.5 }, { [u]: 0.12, [f]: 0.88 }, f, f, f]
      }), { color: dress.armColor || D.skin });
      const t = 'th' + s, c = 'sh' + s, x = k * D.hipW, y = q => D.hip - q, TT = D.thigh, SS = D.shin;
      B.add(tube({
        pts: [[x, y(0), 0], [x, y(TT * 0.35), 0.004], [x, y(TT * 0.8), 0.004], [x, y(TT), 0.004], [x, y(TT + SS * 0.2), -0.004], [x, y(TT + SS * 0.42), -0.012], [x, y(TT + SS * 0.75), -0.006], [x, D.ank + 0.005, 0]],
        r: dress.legR, n: 14, m: 24,
        w: [{ pelvis: 0.4, [t]: 0.6 }, t, { [t]: 0.9, [c]: 0.1 }, { [t]: 0.5, [c]: 0.5 }, { [t]: 0.1, [c]: 0.9 }, c, c, c]
      }), { color: dress.legColor || D.skin, ink: dress.legInk });
      addShoe(B, 'ft' + s, x, D.ank, D.foot, dress.shoe, k);
    }
    dress.body(ctx);
    dress.head(ctx);
    return { D, bones, ids, bind, softs, chains, cheekSoft, geometry: B.build(), yK };
  }

  // -Y of a limb bone runs along the limb, Z leans towards the pole (where the elbow or knee points).
  const _lx = new V3(), _ly = new V3(), _lz = new V3(), _lm = new THREE.Matrix4();
  function limbBasis(dir, pole, out) {
    _ly.copy(dir).negate(); _lz.copy(pole).addScaledVector(_ly, -pole.dot(_ly));
    if (_lz.lengthSq() < 1e-6) _lz.set(0, 0, 1).addScaledVector(_ly, -_ly.z);
    _lz.normalize(); _lx.crossVectors(_ly, _lz);
    return out.setFromRotationMatrix(_lm.makeBasis(_lx, _ly, _lz));
  }

  // Fist around the club: grip axis = local y (butt end up), wrist towards +z, back of the hand on k * x.
  function addFist(B, bone, k, s, col) {
    B.add(ball(k * 0.011 * s, 0, 0.010 * s, 0.021 * s, 0.040 * s, 0.032 * s, 12), { color: col, w: bone });
    for (let f = 0; f < 4; f++) {
      const y = (-0.031 + f * 0.0205) * s, R = (0.0235 - (f === 3 ? 0.002 : 0)) * s, pts = [];
      for (let a = 0; a <= 5; a++) { const h = lerp(0.35, -3.9, a / 5); pts.push([k * Math.cos(h) * R, y, Math.sin(h) * R]); }
      B.add(tube({ pts, r: [0.0115 * s, 0.012 * s, 0.0118 * s, 0.011 * s, 0.010 * s, 0.009 * s], n: 7, m: 9, ref: [0, 1, 0] }), { color: col, w: bone, ink: 0.7 });
    }
    B.add(tube({ pts: [[k * 0.004 * s, 0.018 * s, 0.026 * s], [-k * 0.008 * s, -0.004 * s, 0.027 * s], [-k * 0.010 * s, -0.030 * s, 0.021 * s], [-k * 0.008 * s, -0.046 * s, 0.016 * s]], r: [0.014 * s, 0.0135 * s, 0.012 * s, 0.0095 * s], n: 8, m: 8 }), { color: col, w: bone, ink: 0.8 });
  }

  function addShoe(B, bone, x, ank, s, c, k) {
    const g = 0.012;
    B.add(tube({ // sole
      pts: [[x, g, -0.070 * s], [x, g, -0.02 * s], [x + k * 0.002, g, 0.05 * s], [x + k * 0.004, g, 0.11 * s], [x, g + 0.004, 0.165 * s]],
      r: [[0.030 * s, 0.012], [0.036 * s, 0.012], [0.042 * s, 0.012], [0.046 * s, 0.012], [0.026 * s, 0.009]], n: 12, m: 14, ref: [0, 1, 0], capL: 0.016 * s
    }), { color: c.sole, w: bone });
    B.add(tube({ // upper
      pts: [[x, 0.045 * s, -0.062 * s], [x, 0.050 * s, -0.02 * s], [x, 0.046 * s, 0.03 * s], [x + k * 0.003, 0.036 * s, 0.09 * s], [x + k * 0.002, 0.029 * s, 0.150 * s]],
      r: [[0.027 * s, 0.034 * s], [0.036 * s, 0.044 * s], [0.038 * s, 0.038 * s], [0.042 * s, 0.026 * s], [0.026 * s, 0.015 * s]], n: 14, m: 16, ref: [0, 1, 0], capL: 0.018 * s
    }), { color: (px, py, pz) => pz > 0.098 * s || pz < -0.055 * s ? c.toe : c.main, w: bone });
    B.add(tube({ pts: [[x, 0.060 * s, -0.004], [x, ank + 0.012, -0.004]], r: [c.cuff + 0.006, c.cuff + 0.004], n: 14, m: 3 }), { color: c.main, w: bone });
    for (let q = 0; q < 3; q++) { const z = (0.028 + q * 0.021) * s; B.add(tube({ pts: [[x - 0.02 * s, (0.073 - q * 0.009) * s, z], [x, (0.083 - q * 0.010) * s, z + 0.003], [x + 0.02 * s, (0.073 - q * 0.009) * s, z]], r: [0.004, 0.0045, 0.004], n: 6, m: 6, ref: [0, 0, 1] }), { color: c.lace, w: bone, ink: 0.3 }); }
  }

  // A lock of hair lying on the head. path: [yaw deg, el deg, lift], widths: [half width, half thickness].
  function lock(D, path, r, w, m) {
    const pts = path.map(q => headPoint(D, q[0] * RAD, q[1] * RAD, q[2], v3()));
    return tube({ pts, r, n: 9, m: m || (path.length - 1) * 5, w, ref: (p, o) => o.copy(p).normalize(), cap: 2 });
  }
  // Hair hugging the skull, tucked under the skin inside the face area. line(yaw) = hairline in degrees.
  function hairCap(D, lift, line, nape) {
    return surf(56, 34, (u, v, o) => {
      const yaw = u * TAU, el = Math.PI / 2 - v * Math.PI, y = Math.abs(((u * 360 + 180) % 360) - 180), e = el / RAD;
      const edge = Math.max(line(y), nape), m = smooth(edge - 5, edge + 5, e);
      headPoint(D, yaw, el, lerp(-0.022, typeof lift === 'function' ? lift(y, e) : lift, m), o);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Clothes and hair per character
  // ---------------------------------------------------------------------------------------------
  const DRESS = {
    bazza: {
      armR: [0.060, 0.058, 0.052, 0.048, 0.052, 0.047, 0.038, 0.033],
      legR: [0.098, 0.096, 0.072, 0.066, 0.068, 0.071, 0.054, 0.046],
      shoe: { main: '#ffffff', toe: '#8a5a3b', sole: '#5d3c2a', lace: '#ffd23f', cuff: 0.050 },
      bones(c) {
        const { yK, D } = c, b = D.hip;
        c.addSoft('belly', 'spine', v3(0, b + 0.11, 0.15), { f: 2.4, z: 0.12, g: 1.25, max: 0.095, ax: [0.9, 1.15, 0.7], sq: 2.2 });
        c.addFlap('hem', 'pelvis', v3(0, b - 0.05, 0.01), 0.22, 0.20, 0.16, { f: 2.3, z: 0.2, g: 0.8, max: 0.035, wind: 1.2 });
        c.addFlap('brim', 'head', v3(0, yK + 0.035, -0.005), 0.175, 0.175, 0.175, { f: 3.3, z: 0.16, g: 0.9, max: 0.03, wind: 1.5, ax: [0.25, 1, 0.25] });
        for (const k of [1, -1]) c.addChain(k > 0 ? 'moL' : 'moR', 'head', [v3(k * 0.012, yK - 0.048, 0.128), v3(k * 0.045, yK - 0.060, 0.122), v3(k * 0.080, yK - 0.088, 0.098)], { k0: 420, k1: 260, bend: [22, 40], drag: 5, grav: 1.5, wind: 3, r: 0 });
      },
      body(c) {
        const { B, D, yS, soft, chestSoft } = c, b = D.hip, shorts = '#2f5fb3';
        const jelly = [{ b: 'belly', c: soft.belly, r: 0.27, k: 1 }].concat(chestSoft);
        B.add(rings({ r: [[b - 0.115, 0.05, 0.06, 0.06], [b - 0.08, 0.165, 0.115, 0.13], [b, 0.192, 0.14, 0.145], [b + 0.08, 0.190, 0.15, 0.13], [b + 0.13, 0.18, 0.14, 0.12]], w: ['pelvis', 'pelvis', 'pelvis', 'pelvis', { pelvis: 0.6, spine: 0.4 }], e: 2.3 }), { color: shorts });
        // Shirt, with the bottom edge turned in so it reads as cloth.
        const g = rings({
          r: [[b + 0.0, 0.205, 0.17, 0.14], [b - 0.055, 0.214, 0.186, 0.156], [b - 0.062, 0.222, 0.196, 0.164], [b - 0.02, 0.236, 0.234, 0.168], [b + 0.05, 0.254, 0.276, 0.164], [b + 0.12, 0.259, 0.298, 0.156], [b + 0.19, 0.250, 0.282, 0.148], [b + 0.27, 0.230, 0.228, 0.142], [b + 0.35, 0.214, 0.174, 0.140], [b + 0.43, 0.203, 0.142, 0.134], [b + 0.485, 0.172, 0.114, 0.120], [b + 0.525, 0.125, 0.088, 0.098], [b + 0.55, 0.078, 0.070, 0.075]],
          w: ['pelvis', 'pelvis', 'pelvis', { pelvis: 0.8, spine: 0.2 }, { pelvis: 0.45, spine: 0.55 }, { pelvis: 0.15, spine: 0.85 }, { spine: 0.85, chest: 0.15 }, { spine: 0.45, chest: 0.55 }, { spine: 0.12, chest: 0.88 }, 'chest', 'chest', 'chest', 'chest'], n: 40, m: 44, e: 2.15
        });
        for (let q = 0; q < g.w.length; q++) { const k = smooth(b + 0.10, b - 0.06, g.p[q * 3 + 1]) * 0.75; if (k > 0) g.w[q] = mixW(g.w[q], c.flapW('hem', g.p[q * 3], g.p[q * 3 + 2]), k); }
        B.add(g, { color: '#ffffff', group: 1, soft: jelly, uv: (u, v, x, y) => [u * 4, y / 0.34] });
        for (let q = 0; q < 4; q++) {
          const y = b + q * 0.105, z = [0.255, 0.299, 0.262, 0.178][q];
          B.add(ball(0, y, z, 0.0105, 0.0105, 0.006, 8), { color: '#fff6d8', w: q < 1 ? { pelvis: 0.6, spine: 0.4 } : q < 3 ? { spine: 0.9, chest: 0.1 } : { spine: 0.25, chest: 0.75 }, soft: jelly, ink: 0.5 });
        }
        for (const k of [1, -1]) {
          const s = k > 0 ? 'L' : 'R', at = c['arm' + s], u = 'ua' + s;
          B.add(tube({ pts: [at(-0.02), at(0.05), at(0.12), at(0.185), at(0.19), at(0.13)], r: [0.062, 0.072, 0.074, 0.080, 0.074, 0.062], n: 16, m: 18, w: [{ chest: 0.7, [u]: 0.3 }, { chest: 0.2, [u]: 0.8 }, u, u, u, u] }), { color: '#ffffff', group: 1, uv: (p, v) => [p * 2 + 0.3, v * 0.75 + 0.2] });
          // open collar
          B.add(tube({ pts: [[k * 0.012, yS + 0.040, -0.088], [k * 0.070, yS + 0.036, -0.045], [k * 0.082, yS + 0.018, 0.025], [k * 0.052, yS - 0.022, 0.092], [k * 0.022, yS - 0.075, 0.128]], r: [[0.022, 0.007], [0.026, 0.008], [0.030, 0.008], [0.032, 0.008], [0.006, 0.005]], n: 10, m: 18, ref: (p, o) => o.set(p.x * 0.8, 0.055, p.z * 0.9 + 0.02) }), { color: '#ffe9a8', w: 'chest' });
          // shorts leg
          const x = k * D.hipW, t = 'th' + s;
          B.add(tube({ pts: [[x * 0.96, b + 0.015, 0], [x, b - 0.08, 0.002], [x * 1.04, b - 0.19, 0.004], [x * 1.06, b - 0.285, 0.004], [x * 1.06, b - 0.287, 0.004], [x * 1.04, b - 0.22, 0.004]], r: [0.100, 0.108, 0.110, 0.114, 0.104, 0.092], n: 18, m: 22, w: [{ pelvis: 0.75, [t]: 0.25 }, { pelvis: 0.3, [t]: 0.7 }, t, t, t, t] }), { color: shorts });
          // long socks
          const T = D.hip - D.thigh, cs = 'sh' + s;
          B.add(tube({ pts: [[x, D.ank, 0], [x, D.ank + 0.09, -0.006], [x, T - D.shin * 0.42, -0.012], [x, T - 0.062, -0.004], [x, T - 0.060, -0.004]], r: [0.052, 0.060, 0.077, 0.075, 0.066], n: 16, m: 18 }), { color: '#fffdf4', w: cs });
          for (let q = 0; q < 2; q++) B.add(torus(0.074, 0.0085, 1), { color: q ? '#ffc62e' : '#ff5d73', w: cs, m: new THREE.Matrix4().makeTranslation(x, T - 0.082 - q * 0.026, -0.006), ink: 0.2 });
        }
        // skin showing in the open collar
        B.add(ball(0, yS - 0.045, 0.098, 0.030, 0.035, 0.016, 10), { color: D.skin, w: 'chest', ink: 0 });
      },
      head(c) {
        const { D, headAdd } = c, hc = D.hair;
        // short hair at the sides and back
        headAdd(hairCap(D, 0.010, y => y < 62 ? 40 : lerp(20, -18, smooth(62, 80, y)), -32), { color: hc });
        for (const k of [1, -1]) headAdd(lock(D, [[k * 74, 14, 0.010], [k * 72, -8, 0.010], [k * 68, -26, 0.006]], [[0.018, 0.010], [0.016, 0.010], [0.006, 0.005]]), { color: hc });
        headAdd(ball(0, -0.028, 0.128, 0.021, 0.018, 0.021, 14), { color: '#f58f6d' }); // nose
        for (const k of [1, -1]) headAdd(tube({ // moustache
          pts: [[0, -0.050, 0.129], [k * 0.026, -0.050, 0.130], [k * 0.054, -0.062, 0.117], [k * 0.078, -0.084, 0.100], [k * 0.094, -0.080, 0.084]],
          r: [[0.013, 0.012], [0.019, 0.016], [0.018, 0.014], [0.011, 0.009], [0.002, 0.002]], n: 10, m: 16, ref: [0, 0.2, 1], w: c.chainW(k > 0 ? 'moL' : 'moR', 2, 0.12, 'head')
        }), { color: hc });
        // bucket hat: outside, over the brim edge and back underneath
        const prof = [[0.158, 0.004], [0.157, 0.045], [0.150, 0.080], [0.128, 0.102], [0.085, 0.118], [0.050, 0.128], [0.032, 0.160], [0.018, 0.200], [0.012, 0.202], [0.026, 0.158], [0.040, 0.125], [0.060, 0.110]];
        headAdd(rings({ r: prof.map(q => [q[0], q[1], q[1] * 1.02, q[1] * 1.02]), n: 40, m: 44, e: 2, cap: false }), {
          color: (x, y, z, u, v) => (v > 0.36 && v < 0.455 ? '#ff5d73' : v > 0.74 ? '#e0cf9c' : '#fff0c2'),
          m: new THREE.Matrix4().makeRotationX(-0.10).setPosition(0, 0.004, -0.004),
          w: (x, y, z) => mixW('head', c.flapW('brim', x, z), smooth(0.128, 0.205, Math.hypot(x, z)))
        });
      }
    },

    sunny: {
      armR: [0.041, 0.038, 0.034, 0.032, 0.033, 0.030, 0.024, 0.021],
      legR: [0.064, 0.068, 0.055, 0.050, 0.049, 0.050, 0.036, 0.032],
      // The skort's built-in shorts: white like the skirt, so nothing dark can show through it.
      legColor: (x, y) => (y > 0.87 - 0.125 ? '#fdfbff' : '#27407a'), legInk: (x, y) => (y > 0.87 - 0.14 ? 0 : 1),
      shoe: { main: '#ffffff', toe: '#ff6f61', sole: '#ffd23f', lace: '#ff6f61', cuff: 0.034 },
      bones(c) {
        const { D, yS, yK } = c, b = D.hip;
        c.addFlap('hem', 'pelvis', v3(0, b - 0.14, 0), 0.19, 0.16, 0.17, { f: 2.4, z: 0.17, g: 1.0, max: 0.045, wind: 1.6 });
        c.addSoft('visor', 'head', v3(0, yK + 0.055, 0.17), { f: 4.2, z: 0.16, g: 0.8, max: 0.016, wind: 1, ax: [0.2, 1, 0.2] });
        const at = (y, e, l) => headPoint(D, y * RAD, e * RAD, l, v3()).add(c.K);
        for (const q of [['bobL', 82], ['bobR', -82], ['bobA', 136], ['bobB', -136], ['bobC', 180]]) {
          c.addChain(q[0], 'head', [at(q[1], 12, 0.028), at(q[1], -24, 0.040), at(q[1], -58, 0.062)], { k0: 170, k1: 110, bend: [26, 46], drag: 3.2, grav: 4, wind: 2.6, r: 0 });
        }
        c.addChain('scA', 'chest', [v3(-0.030, yS + 0.030, -0.078), v3(-0.045, yS - 0.045, -0.118), v3(-0.055, yS - 0.135, -0.135), v3(-0.060, yS - 0.235, -0.145)], { k0: 34, k1: 12, drag: 2.6, grav: 6, wind: 3.4, r: 0.012, behind: -0.04 });
        c.addChain('scB', 'chest', [v3(-0.010, yS + 0.030, -0.080), v3(-0.004, yS - 0.040, -0.124), v3(0.004, yS - 0.115, -0.142), v3(0.010, yS - 0.190, -0.150)], { k0: 38, k1: 14, drag: 2.8, grav: 6, wind: 3.4, r: 0.012, behind: -0.04 });
      },
      body(c) {
        const { B, D, yS, chestSoft } = c, b = D.hip, W = 'chest';
        B.add(rings({ r: [[b - 0.095, 0.03, 0.05, 0.05], [b - 0.065, 0.125, 0.085, 0.10], [b, 0.138, 0.084, 0.104], [b + 0.06, 0.122, 0.076, 0.086], [b + 0.09, 0.104, 0.070, 0.072]], w: ['pelvis', 'pelvis', 'pelvis', 'pelvis', { pelvis: 0.6, spine: 0.4 }] }), { color: '#fdfbff', ink: 0 });
        // polo
        B.add(rings({
          r: [[b + 0.09, 0.118, 0.084, 0.084], [b + 0.135, 0.114, 0.082, 0.080], [b + 0.19, 0.117, 0.086, 0.080], [b + 0.25, 0.126, 0.099, 0.084], [b + 0.305, 0.135, 0.112, 0.088], [b + 0.355, 0.140, 0.104, 0.089], [b + 0.40, 0.141, 0.086, 0.086], [b + 0.435, 0.124, 0.070, 0.076], [b + 0.462, 0.086, 0.056, 0.064], [b + 0.482, 0.050, 0.046, 0.050]],
          n: 36, m: 32, w: [{ pelvis: 0.7, spine: 0.3 }, { pelvis: 0.3, spine: 0.7 }, { spine: 0.95, chest: 0.05 }, { spine: 0.6, chest: 0.4 }, { spine: 0.2, chest: 0.8 }, W, W, W, W, W]
        }), { color: '#ffffff', group: 1, soft: chestSoft, uv: (u, v, x, y) => [u, clamp((y - b - 0.09) / 0.39, 0.02, 0.98)] });
        // skort: waistband, then pleats that swing
        B.add(rings({ r: [[b + 0.085, 0.120, 0.086, 0.088], [b + 0.09, 0.126, 0.092, 0.094], [b + 0.125, 0.121, 0.090, 0.088], [b + 0.13, 0.112, 0.080, 0.078]], n: 30, m: 8, w: [{ pelvis: 0.75, spine: 0.25 }, { pelvis: 0.75, spine: 0.25 }, { pelvis: 0.45, spine: 0.55 }, { pelvis: 0.4, spine: 0.6 }] }), { color: '#ff6f61' });
        const sk = rings({ r: [[b + 0.10, 0.118, 0.086, 0.086], [b + 0.05, 0.142, 0.100, 0.110], [b - 0.01, 0.168, 0.124, 0.134], [b - 0.08, 0.190, 0.146, 0.152], [b - 0.155, 0.210, 0.164, 0.170], [b - 0.157, 0.202, 0.156, 0.162], [b - 0.08, 0.180, 0.134, 0.142]], n: 72, m: 26, e: 2.05, w: 'pelvis', mod: (a, t) => 1 + 0.035 * smooth(0.1, 0.7, t) * Math.cos(a * 18) });
        for (let q = 0; q < sk.w.length; q++) {
          const x = sk.p[q * 3], y = sk.p[q * 3 + 1], z = sk.p[q * 3 + 2], k = smooth(b + 0.05, b - 0.155, y), t = smooth(b + 0.03, b - 0.09, y);
          if (t > 0) sk.w[q] = mixW(mixW('pelvis', mixW('thR', 'thL', smooth(-0.07, 0.07, x)), t * lerp(0.42, 0.95, smooth(-0.08, 0.06, z))), c.flapW('hem', x, z), k * 0.30);
        }
        B.add(sk, { color: '#fdfbff' });
        for (const k of [1, -1]) {
          const s = k > 0 ? 'L' : 'R', at = c['arm' + s], u = 'ua' + s;
          B.add(tube({ pts: [at(-0.02), at(0.04), at(0.09), at(0.128), at(0.130), at(0.09)], r: [0.042, 0.047, 0.048, 0.051, 0.046, 0.038], n: 14, m: 16, w: [{ chest: 0.7, [u]: 0.3 }, { chest: 0.2, [u]: 0.8 }, u, u, u, u] }), { color: '#ffffff', group: 1, uv: () => [0.5, 0.1] });
          B.add(torus(0.0490, 0.0055, 1), { color: '#ffffff', w: u, ink: 0.4, m: new THREE.Matrix4().compose(at(0.122), new Quat().setFromUnitVectors(v3(0, 1, 0), c.armDir[s]), v3(1, 1, 1)) });
          B.add(tube({ pts: [[k * 0.006, yS + 0.040, -0.060], [k * 0.046, yS + 0.036, -0.030], [k * 0.052, yS + 0.022, 0.018], [k * 0.030, yS + 0.002, 0.056], [k * 0.012, yS - 0.022, 0.074]], r: [[0.015, 0.005], [0.018, 0.006], [0.019, 0.006], [0.018, 0.006], [0.005, 0.004]], n: 9, m: 16, ref: (p, o) => o.set(p.x, 0.035, p.z) }), { color: '#ffffff', w: 'chest', ink: 0.7 });
        }
        // scarf: loop, knot, two loose ends
        B.add(torus(0.056, 0.017, 0.96, 1.05), { color: '#37d0c0', w: { chest: 0.8, head: 0.2 }, m: new THREE.Matrix4().makeRotationX(0.16).setPosition(0, yS + 0.038, -0.006) });
        B.add(ball(-0.020, yS + 0.030, -0.080, 0.022, 0.019, 0.016, 10), { color: '#2dbcae', w: 'chest' });
        for (const n of ['scA', 'scB']) {
          const pts = [0, 1, 2].map(i => c.bind[n + i].p); pts.push(pts[2].clone().multiplyScalar(2).sub(pts[1]));
          B.add(tube({ pts, r: [[0.012, 0.006], [0.026, 0.0055], [0.031, 0.0055], [0.034, 0.005]], n: 10, m: 18, ref: [0, 0.2, -1], w: c.chainW(n, 3, 0, 'chest') }), { color: (x, y, z, u, v) => (v > 0.80 && v < 0.93 ? '#ffffff' : '#37d0c0') });
        }
      },
      head(c) {
        const { D, headAdd } = c, hc = D.hair, hl = '#985a3e';
        headAdd(hairCap(D, (y, e) => 0.020 + 0.012 * smooth(20, -40, e), y => y < 48 ? 34 : lerp(28, -30, smooth(48, 72, y)), -46), { color: hc });
        // the fluffy bob: overlapping locks that flick out at the ends
        const bob = [[66, 'bobL', 0], [88, 'bobL', 1], [112, 'bobL', 0], [134, 'bobA', 1], [156, 'bobA', 0], [180, 'bobC', 1], [-156, 'bobB', 0], [-134, 'bobB', 1], [-112, 'bobR', 0], [-88, 'bobR', 1], [-66, 'bobR', 0]];
        for (const [y, n, alt] of bob) {
          const f = Math.abs(y) < 80, o = alt ? 0.006 : 0, sw = Math.sign(y) * (alt ? 5 : -4);
          headAdd(lock(D, [[y * 0.98, 46, 0.006], [y, 26, 0.022 + o], [y, 0, 0.034 + o], [y + sw * 0.5, -30, 0.038 + o], [y + sw, f ? -48 : -52, 0.044 + o], [y + sw * 2.4, f ? -54 : -60, 0.078 + o]],
            [[0.018, 0.010], [0.034, 0.017], [0.037, 0.021], [0.035, 0.022], [0.026, 0.017], [0.004, 0.004]], c.chainW(n, 2, 0.42, 'head')), { color: alt ? hl : hc });
        }
        // fringe, parted a little off centre: [yaw, tip height, width, light]
        const fr = [[-52, 0, 0.026, 0], [-34, 8, 0.026, 1], [-15, 11, 0.024, 0], [4, 9, 0.026, 1], [25, 12, 0.026, 0], [44, 5, 0.026, 1]];
        for (const [y, e, wd, alt] of fr) headAdd(lock(D, [[y * 0.7 + 4, 72, 0.014], [y * 0.92, 46, 0.026], [y, 24, 0.026], [y + 5, e, 0.012]], [[0.014, 0.008], [wd, 0.013], [wd * 0.86, 0.012], [0.003, 0.003]]), { color: alt ? hl : hc });
        // flyaway wisps at the crown
        for (const k of [1, -1]) headAdd(tube({ pts: [[k * 0.010, 0.128, -0.045], [k * 0.026, 0.150, -0.062], [k * 0.050, 0.156, -0.084]], r: [[0.013, 0.006], [0.010, 0.005], [0.0015, 0.001]], n: 7, m: 10 }), { color: hc });
        headAdd(ball(0, -0.034, 0.1135, 0.0085, 0.006, 0.008, 8), { color: '#ffb68e', ink: 0 }); // nose
        // visor: band and curved brim
        const M = new THREE.Matrix4().makeRotationX(-0.16).setPosition(0, 0.052, 0.0);
        headAdd(surf(40, 10, (u, v, o) => { const a = u * TAU, h = v * TAU, r = 0.1385 + Math.cos(h) * 0.007; o.set(Math.cos(a) * r * 0.97, Math.sin(h) * 0.018, Math.sin(a) * r); }), { color: '#ffffff', m: M });
        const br = []; for (let q = 0; q <= 8; q++) { const a = lerp(-70, 70, q / 8) * RAD; br.push([Math.sin(a) * 0.150, -0.012 - 0.020 * Math.pow(Math.sin(a), 2), 0.004 + Math.cos(a) * 0.178]); }
        headAdd(tube({ pts: br, r: [[0.006, 0.004], [0.026, 0.005], [0.042, 0.0055], [0.050, 0.006], [0.053, 0.006], [0.050, 0.006], [0.042, 0.0055], [0.026, 0.005], [0.006, 0.004]], n: 12, m: 30, ref: [0, 1, -0.15], w: t => mixW('head', 'visor', 0.75 * Math.sin(Math.PI * t)) }), { color: '#ff6f61', m: M });
      }
    },

    mika: {
      armR: [0.043, 0.041, 0.037, 0.036, 0.037, 0.035, 0.031, 0.029],
      armColor: '#f7f9ff',
      legR: [0.080, 0.078, 0.064, 0.059, 0.058, 0.058, 0.054, 0.053],
      legColor: '#dfe4ef',
      shoe: { main: '#23407f', toe: '#ffffff', sole: '#ffffff', lace: '#ffffff', cuff: 0.034 },
      glove: '#ffffff',
      bones(c) {
        const { D, yK } = c, b = D.hip;
        c.addFlap('hem', 'pelvis', v3(0, b + 0.02, 0), 0.155, 0.12, 0.13, { f: 2.7, z: 0.22, g: 0.8, max: 0.022, wind: 1.0 });
        const p = [[0, 0.070, -0.128], [0, 0.082, -0.205], [0, 0.020, -0.262], [0, -0.085, -0.280], [0, -0.200, -0.278], [0, -0.320, -0.268], [0, -0.440, -0.256], [0, -0.555, -0.250]];
        c.addChain('pony', 'head', p.map(q => v3(q[0], q[1] + yK, q[2])), { k0: 190, k1: 9, bend: [32, 74], drag: 1.9, grav: 8.5, wind: 2.2, r: 0.030, behind: -0.02 });
        for (const k of [1, -1]) {
          const at = (y, e, l) => headPoint(D, k * y * RAD, e * RAD, l, v3()).add(c.K);
          c.addChain(k > 0 ? 'sdL' : 'sdR', 'head', [at(66, 6, 0.014), at(64, -34, 0.020), at(62, -78, 0.045)], { k0: 120, k1: 60, bend: [30, 52], drag: 3, grav: 5, wind: 2.6, r: 0 });
        }
      },
      body(c) {
        const { B, D, yS, chestSoft } = c, b = D.hip, W = 'chest';
        B.add(rings({ r: [[b - 0.10, 0.03, 0.05, 0.05], [b - 0.07, 0.125, 0.085, 0.10], [b, 0.147, 0.094, 0.112], [b + 0.07, 0.134, 0.088, 0.092], [b + 0.13, 0.112, 0.080, 0.078]], w: ['pelvis', 'pelvis', 'pelvis', 'pelvis', { pelvis: 0.6, spine: 0.4 }] }), { color: '#dfe4ef' });
        const g = rings({
          r: [[b + 0.06, 0.140, 0.096, 0.100], [b + 0.018, 0.150, 0.102, 0.116], [b + 0.014, 0.156, 0.108, 0.122], [b + 0.06, 0.146, 0.102, 0.110], [b + 0.13, 0.124, 0.092, 0.090], [b + 0.20, 0.122, 0.092, 0.086], [b + 0.27, 0.130, 0.103, 0.090], [b + 0.325, 0.139, 0.113, 0.093], [b + 0.375, 0.145, 0.106, 0.093], [b + 0.42, 0.145, 0.088, 0.090], [b + 0.455, 0.122, 0.070, 0.078], [b + 0.485, 0.074, 0.056, 0.064]],
          n: 36, m: 40, w: ['pelvis', 'pelvis', 'pelvis', { pelvis: 0.85, spine: 0.15 }, { pelvis: 0.35, spine: 0.65 }, { spine: 0.92, chest: 0.08 }, { spine: 0.55, chest: 0.45 }, { spine: 0.18, chest: 0.82 }, W, W, W, W]
        });
        for (let q = 0; q < g.w.length; q++) { const k = smooth(b + 0.10, b + 0.014, g.p[q * 3 + 1]) * 0.7; if (k > 0) g.w[q] = mixW(g.w[q], c.flapW('hem', g.p[q * 3], g.p[q * 3 + 2]), k); }
        B.add(g, { color: '#ffffff', group: 1, soft: chestSoft, uv: (u, v, x, y) => [u * 5, (y - b) / 0.21] });
        // high collar of the top, and the vest's V trim
        B.add(rings({ r: [[yS + 0.010, 0.066, 0.054, 0.060], [yS + 0.035, 0.052, 0.050, 0.054], [yS + 0.070, 0.047, 0.050, 0.050, 0.002], [yS + 0.071, 0.042, 0.044, 0.044, 0.002]], n: 24, m: 12, w: ['chest', 'chest', { chest: 0.75, head: 0.25 }, { chest: 0.75, head: 0.25 }] }), { color: '#f7f9ff' });
        for (const k of [1, -1]) {
          const s = k > 0 ? 'L' : 'R', at = c['arm' + s], u = 'ua' + s, f = 'fa' + s;
          B.add(tube({ pts: [[k * 0.020, yS + 0.034, -0.062], [k * 0.066, yS + 0.026, -0.026], [k * 0.070, yS + 0.010, 0.026], [k * 0.040, yS - 0.034, 0.080], [0, yS - 0.092, 0.110]], r: [0.007, 0.008, 0.008, 0.008, 0.007], n: 8, m: 20 }), { color: '#ffffff', w: 'chest', soft: chestSoft, ink: 0.6 });
          B.add(tube({ pts: [at(-0.024), at(0.010), at(0.034), at(0.036), at(0.0)], r: [0.044, 0.048, 0.0485, 0.043, 0.036], n: 14, m: 12, w: [{ chest: 0.75, [u]: 0.25 }, { chest: 0.45, [u]: 0.55 }, { chest: 0.25, [u]: 0.75 }, { chest: 0.25, [u]: 0.75 }, { chest: 0.5, [u]: 0.5 }] }), { color: '#173f8f' });
          B.add(tube({ pts: [at(D.ua + D.fa - 0.045), at(D.ua + D.fa - 0.004)], r: [0.0345, 0.0335], n: 12, m: 3 }), { color: '#4cc3ff', w: f, ink: 0.7 });
          B.add(tube({ pts: [[k * D.hipW, D.ank + 0.040, -0.002], [k * D.hipW, D.ank + 0.002, 0]], r: [0.056, 0.058], n: 14, m: 3 }), { color: '#cfd6e6', w: 'sh' + s }); // trouser cuff
        }
        B.add(ball(0, b + 0.03, 0.108, 0.012, 0.009, 0.005, 8), { color: '#ffd23f', w: 'pelvis', ink: 0.5 }); // belt buckle
      },
      head(c) {
        const { D, headAdd, bind, yK } = c, hc = D.hair, hl = '#4a4391';
        headAdd(hairCap(D, 0.013, y => y < 40 ? 42 : lerp(38, -26, smooth(40, 78, y)), -40), { color: hc });
        // swept fringe from a side parting on her left
        const fr = [[[24, 74, 0.012], [6, 54, 0.024], [-22, 36, 0.024], [-50, 12, 0.012], [-60, -6, 0.010]], [[22, 72, 0.012], [0, 48, 0.022], [-20, 28, 0.020], [-36, 8, 0.010]], [[26, 72, 0.012], [38, 48, 0.022], [52, 24, 0.020], [62, 0, 0.012]], [[25, 70, 0.012], [16, 46, 0.020], [4, 28, 0.016], [-6, 14, 0.008]]];
        fr.forEach((p, i) => headAdd(lock(D, p, p.length > 4 ? [[0.014, 0.008], [0.028, 0.012], [0.028, 0.012], [0.020, 0.010], [0.003, 0.003]] : [[0.014, 0.008], [0.026, 0.012], [0.022, 0.011], [0.003, 0.003]]), { color: i % 2 ? hl : hc }));
        for (const k of [1, -1]) headAdd(lock(D, [[k * 70, 40, 0.012], [k * 68, 8, 0.015], [k * 65, -28, 0.018], [k * 62, -60, 0.030], [k * 56, -80, 0.052]], [[0.012, 0.008], [0.017, 0.010], [0.016, 0.010], [0.011, 0.008], [0.002, 0.002]], c.chainW(k > 0 ? 'sdL' : 'sdR', 2, 0.28, 'head')), { color: hl });
        // combed-back highlights
        for (const y of [100, 135, 180, -135, -100]) headAdd(lock(D, [[y * 0.8, 74, 0.010], [y, 40, 0.0155], [y * 1.02, 6, 0.0145], [y * 1.05, -26, 0.008]], [[0.006, 0.004], [0.013, 0.005], [0.012, 0.005], [0.003, 0.002]]), { color: hl, ink: 0.35 });
        // ponytail: one thick strand with two lighter ones wrapped around it
        const P = []; for (let q = 0; bind['pony' + q]; q++) P.push(bind['pony' + q].p);
        P.push(P[P.length - 1].clone().multiplyScalar(2).sub(P[P.length - 2]));
        const n = P.length - 1, pw = c.chainW('pony', n, 0, 'head');
        const strand = (dx, dz, r, len) => tube({ pts: P.slice(0, len).map((q, i) => v3(q.x + dx * Math.sin(i * 0.5), q.y - yK, q.z + dz * Math.sin(i * 0.5))), r, n: 12, m: 40, ref: [0, 0.3, -1], w: t => pw(t * (len - 1) / n) });
        headAdd(strand(0, 0, [[0.020, 0.020], [0.046, 0.042], [0.056, 0.046], [0.058, 0.044], [0.054, 0.040], [0.046, 0.034], [0.032, 0.024], [0.004, 0.004]], n + 1), { color: hc });
        headAdd(strand(0.040, -0.022, [[0.010, 0.010], [0.024, 0.022], [0.030, 0.024], [0.028, 0.022], [0.022, 0.018], [0.014, 0.012], [0.002, 0.002]], n), { color: hl });
        headAdd(strand(-0.042, -0.018, [[0.010, 0.010], [0.022, 0.020], [0.026, 0.022], [0.026, 0.020], [0.018, 0.015], [0.002, 0.002]], n - 1), { color: hl });
        headAdd(torus(0.024, 0.012, 1, 1), { color: '#ff5d73', m: new THREE.Matrix4().makeRotationX(Math.PI / 2 - 0.1).setPosition(0, 0.072, -0.140) });
        headAdd(ball(0, -0.034, 0.1115, 0.0075, 0.006, 0.0075, 8), { color: '#ffc4ab', ink: 0 }); // nose
        // glasses
        const E = D.eyes, gr = 0.0028, gc = '#e8425a';
        for (const k of [1, -1]) {
          const pts = [], cx = k * E.ex * 1.04, cy = E.ey - 0.002;
          for (let q = 0; q <= 20; q++) {
            const a = q / 20 * TAU, co = Math.cos(a), si = Math.sin(a), x = cx + Math.sign(co) * Math.pow(Math.abs(co), 0.72) * 0.0325, y = cy + Math.sign(si) * Math.pow(Math.abs(si), 0.72) * 0.0285;
            pts.push(v3(x, y, 0.128 - 1.6 * x * x));
          }
          headAdd(tube({ pts, r: pts.map(() => gr), n: 7, m: 60, cap: 0, ref: [0, 0, 1] }), { color: gc, ink: 0.35 });
          headAdd(tube({ pts: [[cx + k * 0.032, cy + 0.008, 0.119], [k * 0.098, cy + 0.008, 0.075], [k * 0.110, cy + 0.006, 0.010], [k * 0.108, cy - 0.006, -0.012]], r: [gr, gr, gr, gr], n: 6, m: 12, ref: [0, 1, 0] }), { color: gc, ink: 0.35 });
        }
        headAdd(tube({ pts: [[-0.011, E.ey + 0.004, 0.128], [0, E.ey + 0.008, 0.130], [0.011, E.ey + 0.004, 0.128]], r: [gr, gr, gr], n: 6, m: 6 }), { color: gc, ink: 0.35 });
      }
    }
  };

  // ---------------------------------------------------------------------------------------------
  // Clubs and snacks
  // ---------------------------------------------------------------------------------------------
  // Head in ground space (x = target, y = up, z = toe), origin on the face. `toClub` turns that into club space.
  function buildClub(kind, accent, toClub) {
    const L = CLUBS[kind].len, B = makeBuilder(null), ink = '#26304f', silver = '#dfe6f2';
    const M = new THREE.Matrix4().compose(v3(0, -L, 0), toClub, v3(1, 1, 1));
    const add = (part, color, i) => B.add(part, { color, ink: i, m: M });
    let hosel;
    if (kind === 'driver' || kind === 'wood') {
      const s = kind === 'driver' ? 1 : 0.82, d = -0.030 + 0.033 * s;
      add(surf(22, 14, (u, v, o) => {
        const a = u * TAU, b = v * Math.PI, sb = Math.pow(Math.sin(b), 0.8), x = Math.cos(a) * sb, z = Math.sin(a) * sb;
        o.set((-0.060 + (x > 0 ? 0.055 : 0.066) * x) * s, d + Math.cos(b) * 0.033 * s * (1 - 0.09 * (1 - x)), (0.006 + z * 0.064 * (1 - 0.12 * x)) * s);
      }), accent);
      add(ball(-0.0125 * s, d, 0.004 * s, 0.0125 * s, 0.024 * s, 0.050 * s, 12), silver, 0.5);
      add(ball(-0.050 * s, d + 0.0275 * s, 0.006, 0.030 * s, 0.006, 0.006, 8), '#ffffff', 0);
      hosel = v3(-0.030 * s, d + 0.026 * s, -0.046 * s);
      add(tube({ pts: [[-0.030 * s, d, -0.044 * s], hosel], r: [0.013, 0.011], n: 8, m: 3 }), ink);
    } else if (kind === 'putter') {
      add(rings({ r: [[-0.028, 0.030, 0.046, 0.046], [-0.026, 0.034, 0.052, 0.052], [-0.004, 0.034, 0.052, 0.052], [0.0, 0.029, 0.046, 0.046]], n: 28, m: 8, e: 3.4, x: -0.034 }), accent);
      add(tube({ pts: [[-0.055, 0.0015, 0], [-0.010, 0.0015, 0]], r: [0.0035, 0.0035], n: 6, m: 2 }), '#ffffff', 0);
      hosel = v3(-0.026, 0.020, -0.018);
      add(tube({ pts: [[-0.024, -0.008, -0.010], hosel], r: [0.0085, 0.0085], n: 8, m: 3 }), silver);
    } else {
      const w = kind === 'wedge', t = w ? 0.55 : 0.30, h = w ? 0.034 : 0.029; // t = how far the face leans back
      add(tube({
        pts: [[-0.014, -0.014, -0.040], [-0.012, -0.010, -0.018], [-0.014, -0.030 + h * 0.86, 0.014], [-0.016, -0.030 + h, 0.040], [-0.016, -0.030 + h, 0.052]],
        r: [[0.013, 0.009], [0.017, 0.009], [h * 0.84, 0.0085], [h, 0.0085], [h * 0.8, 0.007]], n: 14, m: 16, ref: [1, t, 0], capL: 0.008
      }), silver);
      add(tube({ pts: [[-0.004, -0.030 + h * 0.8, -0.006], [-0.007, -0.030 + h * 0.96, 0.036]], r: [[h * 0.52, 0.004], [h * 0.62, 0.004]], n: 10, m: 4, ref: [1, t, 0] }), '#aeb9cf', 0);
      add(tube({ pts: [[-0.024, -0.030 + h * 0.8, 0.002], [-0.025, -0.030 + h * 0.9, 0.036]], r: [[h * 0.4, 0.004], [h * 0.48, 0.004]], n: 10, m: 4, ref: [1, t, 0] }), accent, 0.4);
      hosel = v3(-0.014, 0.028, -0.052);
      add(tube({ pts: [[-0.014, -0.014, -0.040], [-0.014, 0.006, -0.046], hosel], r: [0.010, 0.010, 0.009], n: 8, m: 6 }), silver);
    }
    const end = hosel.clone().applyMatrix4(M), dir = end.clone().normalize(), at = q => dir.clone().multiplyScalar(q);
    B.add(tube({ pts: [at(0.10), end], r: [0.0068, 0.0060], n: 8, m: 2, cap: 1 }), { color: '#c9d2e4', ink: 0.8 });
    B.add(tube({ pts: [at(-0.125), at(-0.09), at(0.02), at(0.115)], r: [0.0155, 0.0145, 0.0135, 0.0105], n: 10, m: 12 }), { color: ink }); // rubber grip
    B.add(tube({ pts: [at(-0.137), at(-0.122)], r: [0.0155, 0.0160], n: 10, m: 1 }), { color: accent, ink: 0.5 });                           // butt cap
    return B.build();
  }

  // Bikkie lying in the xy plane, bitten from +x. bites = 0..2.
  const BIK = 0.056;
  function buildBikkie(bites) {
    const B = makeBuilder(null), R = BIK, ox = -0.55 * R, cuts = [];
    if (bites === 1) for (const y of [-0.42, 0, 0.42]) cuts.push([0.98 * R, y * R, 0.36 * R]);
    if (bites === 2) for (const y of [-0.95, -0.5, 0, 0.5, 0.95]) cuts.push([0.30 * R, y * R, 0.36 * R]);
    const edge = a => { // distance from (ox, 0) to the rim, or to a bite
      const dx = Math.cos(a), dy = Math.sin(a);
      let t = -ox * dx + Math.sqrt(Math.max(0, ox * ox * dx * dx - ox * ox + R * R));
      for (const c of cuts) { const cx = c[0] - ox, b = cx * dx + c[1] * dy, q = b * b - cx * cx - c[1] * c[1] + c[2] * c[2]; if (q > 0 && b - Math.sqrt(q) > 0) t = Math.min(t, b - Math.sqrt(q)); }
      return t;
    };
    const pr = [0.001, 0.55, 0.88, 1, 1, 0.9, 0.5, 0.001], pz = [0.0095, 0.0095, 0.0075, 0.0025, -0.0025, -0.007, -0.008, -0.008];
    B.add(surf(64, 14, (u, v, o) => { const a = u * TAU, r = clamp(cr(pr, v * 7), 0.001, 1.01) * edge(a); o.set(ox + Math.cos(a) * r, Math.sin(a) * r, cr(pz, v * 7)); }), { color: (x, y, z) => (z < -0.004 ? '#c98a45' : Math.hypot(x, y) > R * 0.86 ? '#d99a50' : '#efb96f') });
    const chips = [[-0.55, 0.35], [-0.2, -0.55], [-0.62, -0.28], [-0.08, 0.12], [0.02, 0.66], [0.42, 0.30], [0.36, -0.42], [0.70, -0.04], [-0.3, 0.72], [-0.32, -0.12]];
    chips.forEach((c, i) => {
      const x = c[0] * R, y = c[1] * R;
      if (Math.hypot(x - ox, y) + 0.004 < edge(Math.atan2(y, x - ox))) for (const s of [1, -1]) B.add(ball(x, y, s * 0.0085, 0.0085 - (i % 3) * 0.001, 0.0075, 0.0048, 8), { color: '#4a2415', ink: 0.3 });
    });
    return B.build();
  }
  function buildMug(accent) { // opening up +y, handle on +x, origin in the middle
    const B = makeBuilder(null);
    B.add(rings({ r: [[-0.045, 0.030, 0.030, 0.030], [-0.040, 0.037, 0.037, 0.037], [0.040, 0.040, 0.040, 0.040], [0.045, 0.039, 0.039, 0.039], [0.040, 0.034, 0.034, 0.034], [0.022, 0.033, 0.033, 0.033]], n: 24, m: 20, e: 2 }), { color: (x, y, z, u, v) => (y < 0.024 && v > 0.8 ? '#a4683a' : y > -0.012 && y < 0.012 && v < 0.6 ? accent : '#ffffff') });
    B.add(tube({ pts: [[0.036, 0.024, 0], [0.062, 0.022, 0], [0.066, -0.006, 0], [0.036, -0.022, 0]], r: [0.006, 0.0065, 0.0065, 0.006], n: 8, m: 14 }), { color: '#ffffff' });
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
    'turn', 'lift'];             // whole body turn, and jump height
  const C = {}; NAMES.forEach((n, i) => { C[n] = i; });
  const NC = NAMES.length;
  const ANG = new Set(['hyaw', 'hpit', 'hrol', 'cpit', 'crol', 'cyaw', 'nyaw', 'npit', 'nrol', 'phi', 'psi', 'lyaw', 'lheel', 'ryaw', 'rheel', 'turn']);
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
  function create(classId, opts) {
    opts = opts || {};
    const cls = WP.config.classes[classId] || WP.config.classes.balanced;
    const D = CHARS[cls.id], style = D.style, model = buildModel(D), trash = [];
    const keep = q => { trash.push(q); return q; };

    const group = new THREE.Group(), root = new THREE.Group();
    group.name = 'golfer-' + D.key; group.add(root);

    // ---- meshes ----
    const toon = o => {
      const m = keep(new THREE.MeshToonMaterial(Object.assign({ vertexColors: true, gradientMap: toonRamp() }, o)));
      // A touch of their own colour in the shade, so faces never go muddy with the sun behind them.
      m.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vec3( 0.16, 0.11, 0.12 );'); };
      return m;
    };
    const pattern = keep(D.key === 'sunny' ? canvasTex(64, 512, PATTERNS.sunny) : canvasTex(512, 512, PATTERNS[D.key]));
    pattern.wrapS = pattern.wrapT = THREE.RepeatWrapping;
    const B = {}; // bones by name
    const bones = model.bones.map(n => { const b = B[n] = new THREE.Bone(); b.name = n; b.position.copy(model.bind[n].p); b.quaternion.copy(model.bind[n].q); root.add(b); return b; });
    const skeleton = keep(new THREE.Skeleton(bones, bones.map(b => { b.updateMatrix(); return b.matrix.clone().invert(); }))), noMove = new THREE.Matrix4();
    const skin = (geo, mat) => { const m = new THREE.SkinnedMesh(geo, mat); m.bind(skeleton, noMove); m.frustumCulled = false; root.add(m); return m; };
    keep(model.geometry);
    skin(model.geometry, [toon({}), toon({ map: pattern })]).castShadow = true;
    skin(model.geometry, keep(inkMaterial()));

    // Painted face sheets. Each returns a function that picks the expression.
    const sheet = (tex, w, h, x0, y0, nx, ny, lift) => {
      tex.repeat.set(1 / 2, 1 / 4); keep(tex);
      const build = makeBuilder(model.ids);
      build.add(surf(nx, ny, (u, v, o) => { facePoint(D, x0 + u * w, y0 + v * h, lift, o); o.y += model.yK; }, true), { color: '#ffffff', w: 'head', soft: model.cheekSoft });
      skin(keep(build.build()), toon({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })).renderOrder = 1;
      return i => { tex.offset.set((i % 2) / 2, 1 - ((i >> 1) + 1) / 4); };
    };
    const setEyes = sheet(eyeSheet(D.eyes), EW, EH, -EW / 2, EY - EH, 30, 18, 0.0012);
    const setMouth = sheet(mouthSheet(), MW, MH, -MW / 2, D.mouthY - MH / 2, 14, 10, 0.0014);

    // Lenses: a faint tint, and a flash that shows when she pushes them up.
    let glint = null;
    if (D.key === 'mika') {
      const lens = draw => keep(new THREE.MeshBasicMaterial({ map: keep(canvasTex(128, 128, g => { g.beginPath(); g.roundRect(4, 4, 120, 120, 44); g.clip(); draw(g); })), transparent: true, depthWrite: false }));
      const tint = lens(g => {
        g.fillStyle = 'rgba(190,225,255,.16)'; g.fillRect(0, 0, 128, 128);
        g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.moveTo(34, 0); g.lineTo(54, 0); g.lineTo(14, 128); g.lineTo(-6, 128); g.fill();
      });
      const flash = lens(g => { g.fillStyle = 'rgba(255,255,255,.92)'; g.fillRect(0, 0, 128, 128); });
      const geo = keep(new THREE.PlaneGeometry(0.063, 0.055)), lit = [];
      for (const mat of [tint, flash]) for (const k of [1, -1]) {
        const m = new THREE.Mesh(geo, mat); m.position.set(k * D.eyes.ex * 1.04, D.eyes.ey - 0.002 + D.hc, 0.1255); m.rotation.y = k * 0.13; m.renderOrder = 2; B.head.add(m); if (mat === flash) lit.push(m);
      }
      glint = v => { flash.opacity = v; lit[0].visible = lit[1].visible = v > 0.01; };
      glint(0);
    }

    // ---- club, snacks, sparkles ----
    const rigid = toon({}), rigidInk = keep(inkMaterial()), clubGroup = new THREE.Group(), clubMesh = new THREE.Mesh(undefined, rigid), clubInk = new THREE.Mesh(undefined, rigidInk);
    clubMesh.castShadow = true; clubMesh.frustumCulled = clubInk.frustumCulled = false; clubGroup.add(clubMesh, clubInk); root.add(clubGroup);
    const prop = geos => {
      const g = new THREE.Group(), a = new THREE.Mesh(geos[0], rigid), b = new THREE.Mesh(geos[0], rigidInk);
      a.castShadow = true; g.add(a, b); g.visible = false; root.add(g); for (const q of geos) keep(q);
      return { g, show(i) { a.geometry = b.geometry = geos[i]; g.visible = true; } };
    };
    const bikkie = prop([buildBikkie(0), buildBikkie(1), buildBikkie(2)]), mug = prop([buildMug(cls.color)]);
    bikkie.g.scale.setScalar(1.3); // comically large
    const starMat = keep(new THREE.SpriteMaterial({ map: keep(starTex()), transparent: true, depthWrite: false })), stars = [];
    for (let k = 0; k < 4; k++) { const s = new THREE.Sprite(starMat); s.visible = false; s.renderOrder = 3; root.add(s); stars.push(s); }

    // ---- solver state (body space) ----
    const joint = () => ({ p: new V3(), q: new Quat() });
    const J = { pelvis: joint(), spine: joint(), chest: joint(), head: joint() };
    const S = new V3(), shL = new V3(), shR = new V3(), grip = new V3(), shaft = new V3(), clubQ = new Quat(), ballP = new V3(), mouth = new V3(), face = new V3();
    const t1 = new V3(), t2 = new V3(), t3 = new V3(), t4 = new V3(), t5 = new V3(), q1 = new Quat(), q2 = new Quat(), q3 = new Quat(), m1 = new THREE.Matrix4();
    const AX = new V3(1, 0, 0), AY = new V3(0, 1, 0), AZ = new V3(0, 0, 1);
    const ARM = D.ua + D.fa + D.hd, SPLIT = 0.043 * D.hand;
    const p0 = new V3(), p1 = new V3(), pn = new V3(), clubQ0 = new Quat(); // swing plane: address direction, backswing direction, normal
    let L = 1, kind = 'driver', putting = false, clubId = 'DR', stance = 0.4, stanceTo = 0.4;

    const euler = (pit, rol, yaw, out) => out.setFromAxisAngle(AX, pit).multiply(q3.setFromAxisAngle(AZ, rol)).multiply(q3.setFromAxisAngle(AY, yaw));

    // Feet first, then hips (lowered if a leg would not reach), then up the spine.
    const foot = [0, 1].map(() => ({ p: new V3(), q: new Quat(), hip: new V3(), yaw: 0 }));
    function solveBody(ch) {
      const legs = (D.thigh + D.shin) * 0.998, toe = 0.115 * D.foot;
      for (let s = 0; s < 2; s++) {
        const o = s ? C.rx : C.lx, k = s ? -1 : 1, f = foot[s], yaw0 = k * (s ? 9 : 17) * RAD;
        q1.setFromAxisAngle(AY, yaw0); t1.set(0, 0.018, toe).applyQuaternion(q1);
        t1.x += k * stance / 2 + ch[o]; t1.y += ch[o + 1] + ch[C.lift]; t1.z += ch[o + 2]; // toe pivot
        f.yaw = yaw0 + ch[o + 3];
        f.q.setFromAxisAngle(AY, f.yaw).multiply(q3.setFromAxisAngle(AX, ch[o + 4]));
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
      shL.set(D.sw, -D.sd + ch[C.shl], 0).applyQuaternion(J.chest.q).add(S);
      shR.set(-D.sw, -D.sd + ch[C.shr], 0).applyQuaternion(J.chest.q).add(S);
      // head angles are absolute, so it stays still while the body turns under it
      J.head.q.setFromAxisAngle(AY, ch[C.nyaw]).multiply(q3.setFromAxisAngle(AX, ch[C.npit])).multiply(q3.setFromAxisAngle(AZ, ch[C.nrol]));
      q1.copy(J.chest.q).slerp(J.head.q, 0.45);
      J.head.p.set(0, D.s3 + D.s4, 0).applyQuaternion(J.chest.q).add(J.chest.p).add(t1.set(0, D.s5, 0).applyQuaternion(q1));
      mouth.set(0, D.hc + D.mouthY, D.head.f * 0.95).applyQuaternion(J.head.q).add(J.head.p);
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
    }

    function twoBone(a, b, l1, l2, pole, el) {
      t1.copy(b).sub(a); const d = clamp(t1.length(), Math.abs(l1 - l2) + 0.01, (l1 + l2) * 0.9995); t1.normalize();
      const x = (d * d + l1 * l1 - l2 * l2) / (2 * d), y = Math.sqrt(Math.max(0, l1 * l1 - x * x));
      t2.copy(pole).addScaledVector(t1, -pole.dot(t1)).normalize();
      el.copy(a).addScaledVector(t1, x).addScaledVector(t2, y);
    }
    const setBone = (b, p, q) => { b.position.copy(p); b.quaternion.copy(q); };
    const elbowPole = new V3(), kneePole = new V3(), dirV = new V3(), freeP = new V3(), wristV = new V3(), hq = new Quat();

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
      clubGroup.position.copy(grip); clubGroup.quaternion.copy(clubQ);

      for (let s = 0; s < 2; s++) {
        const h = hands[s], w = ch[s ? C.wr : C.wl], o = s ? C.frx : C.flx, k = h.k, n = h.bone;
        // elbows: out and back when the arm hangs, down when it is raised
        if (w < 0.5) dirV.set(ch[o], ch[o + 1], ch[o + 2]).add(S).sub(h.sh); else dirV.copy(grip).sub(h.sh);
        const raised = smooth(-0.95, -0.1, dirV.normalize().y);
        elbowPole.set(k * 0.55, -0.1, -0.7).applyQuaternion(J.chest.q); elbowPole.y -= raised * 1.6;
        if (w > 0.001) gripHand(s, grip, shaft, h);
        if (w < 0.999) {
          freeP.set(ch[o], ch[o + 1], ch[o + 2]).add(S);
          t5.copy(h.sh).sub(freeP); const reach = t5.length(), max = (D.ua + D.fa) * 0.995 + D.hd; t5.normalize();
          if (reach > max) freeP.addScaledVector(t5, reach - max);
          wristV.copy(freeP).addScaledVector(t5, D.hd);
          twoBone(h.sh, wristV, D.ua, D.fa, elbowPole, h.el);
          t3.copy(h.el).sub(wristV).normalize(); // the hand carries on from the forearm, thumb up
          t4.set(0, 0, 1).applyQuaternion(J.chest.q).multiplyScalar(t3.y); t4.y += 1 - Math.abs(t3.y);
          t2.copy(t4).addScaledVector(t3, -t4.dot(t3)).normalize().negate();
          t4.crossVectors(t2, t3); hq.setFromRotationMatrix(m1.makeBasis(t4, t2, t3));
          freeP.copy(wristV).addScaledVector(t3, -D.hd);
          if (w > 0.001) { h.c.lerp(freeP, 1 - w); h.w.lerp(wristV, 1 - w); h.q.slerp(hq, 1 - w); } else { h.c.copy(freeP); h.w.copy(wristV); h.q.copy(hq); }
        }
        twoBone(h.sh, h.w, D.ua, D.fa, elbowPole, h.el);
        setBone(B['ha' + n], h.c, h.q);
        dirV.copy(h.el).sub(h.sh).normalize(); limbBasis(dirV, elbowPole, q1); setBone(B['ua' + n], h.sh, q1);
        dirV.copy(h.w).sub(h.el).normalize(); limbBasis(dirV, elbowPole, q1); setBone(B['fa' + n], h.el, q1);

        const f = foot[s], ky = lerp(f.yaw + k * 6 * RAD, ch[C.hyaw], 0.35); kneePole.set(Math.sin(ky), 0.05, Math.cos(ky));
        twoBone(f.hip, f.p, D.thigh, D.shin, kneePole, t5);
        dirV.copy(t5).sub(f.hip).normalize(); limbBasis(dirV, kneePole, q1); setBone(B['th' + n], f.hip, q1);
        dirV.copy(f.p).sub(t5).normalize(); limbBasis(dirV, kneePole, q1); setBone(B['sh' + n], t5, q1);
        setBone(B['ft' + n], f.p, f.q);
      }
      setBone(B.pelvis, J.pelvis.p, J.pelvis.q); setBone(B.spine, J.spine.p, J.spine.q); setBone(B.chest, J.chest.p, J.chest.q); setBone(B.head, J.head.p, J.head.q);
    }

    // ---- key poses, rebuilt when the club changes ----
    const ch = new Float64Array(NC), work = new Float64Array(NC), from = new Float64Array(NC), top = new Float64Array(NC), tmp = new Float64Array(NC);
    let ADDR, STAND, IMPACT, back, down, follow, standX = -0.85, standZ = 0;
    const clubGeo = {}, TIP = v3(0.40, 0.035, 0.36); // where the club stands when it is used as a cane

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
      const im = IMPACT = key(a, { lock: 0, hx: 0.085, hy: hy - 0.004, hz: hz + 0.012, hyaw: 38 * H, hrol: 5, cyaw: 17, crol: 13 * st.lean, cpit: bend - 1, npit: 50, nyaw: -8, nrol: 3, rheel: 20, ryaw: 9 });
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
      const d3 = key(a, { lock: 0, hyaw: 24 * H, hx: 0.064, hy: hy - 0.016, cyaw: -16, gx: -0.36, gy: -0.80, gz: 0.27, phi: 92, crol: 9 * st.lean, rheel: 12, ryaw: 4, nyaw: -9 });
      down = makeTrack([[0, b3], [0.34, d1], [0.62, d2], [0.84, d3], [1, im]]);

      // Follow-through: arms fling out to the target, fold, and finish tall over the left leg with the right heel up.
      const f1 = key(im, { hyaw: 54 * H, hx: 0.10, cyaw: 42, gx: 0.42, gy: -0.76, gz: 0.36, phi: -72, psi: 0, crol: 13 * st.lean, rheel: 32, ryaw: 18, nyaw: 0, npit: 48 });
      const f2 = key(im, { hyaw: 72 * H, hx: 0.125, hy: hy + 0.02, hz: hz + 0.04, hpit: bend * 0.35, cyaw: 76, cpit: bend * 0.68, gx: 0.80, gy: -0.10, gz: 0.26, phi: -152, psi: 0, crol: 12 * st.lean, rheel: 50, ryaw: 34, nyaw: 34, npit: 34, nrol: 8 });
      const f3 = key(im, { hyaw: 86 * H, hx: 0.15, hy: hy + 0.040, hz: hz + 0.07, hpit: 6, cyaw: 104 * T, cpit: bend * 0.30, gx: 0.50, gy: 0.44 * up, gz: -0.12, phi: -236, psi: 6, crol: 9 * st.lean, rheel: 64, ryaw: 50, nyaw: 66, npit: 12, nrol: 4 });
      const f4 = key(im, { hyaw: 92 * H, hx: 0.165, hy: hy + 0.050, hz: hz + 0.085, hpit: 2, cyaw: 118 * T, cpit: 3, gx: 0.24, gy: 0.40 * up, gz: -0.30, phi: -284 - ov * 0.5, psi: 22, crol: 6 * st.lean, rheel: 70, ryaw: 58, rx: 0.03, nyaw: 82, npit: -2, nrol: 0 });
      follow = makeTrack([[0, im], [0.09, f1], [0.24, f2], [0.52, f3], [1, f4]]);
    }

    // ---- pose state ----
    // amp = the last backswing amount. The downswing starts there and the follow-through is sized by it.
    let pose = 'address', poseV = 0, amp = 1, blendT = 1, blendDur = 0.3, act = null, clock = 0, jig = WP.config.tune.jiggle;
    let idle = 1, blinkAt = 1.5, blinkT = -1, waggleAt = 4, waggleT = -1, glanceT = -1, puff = 0, puffWant = 0, spark = 0, sincePose = 0, dead = false;

    function startBlend(d) { from.set(ch); blendT = 0; blendDur = d; }

    function setPose(name, v) {
      v = clamp(+v || 0, 0, 1);
      if (act) { if (name === 'address' || name === 'follow') return; endAct(false); } // a one-shot plays on until a swing starts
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

    // ---- one-shots. body() poses the figure, reach() then places free hands and props ----
    const mixTo = (out, k, w) => { for (let i = 0; i < NC; i++) out[i] = lerp(out[i], k[i], w); };
    const setFree = (out, p) => { out[C.frx] = p.x - S.x; out[C.fry] = p.y - S.y; out[C.frz] = p.z - S.z; };
    const handAt = new V3(), biteP = new V3(), propX = new V3(), propY = new V3(), propZ = new V3();
    let eyes = 0, lips = 0, glintV = 0;
    const BITES = [0.42, 0.72, 1.02], cue = { beat: 0, h: 0, pump: 0, crouch: 0 };

    const side = (out, x, y, z) => out.set(S.x + x, S.y + y, S.z + z);   // point relative to the shoulders
    const inHead = (out, x, y, z) => out.set(x, y + D.hc, z).applyQuaternion(J.head.q).add(J.head.p);
    const atRest = out => side(out, STAND[C.frx], STAND[C.fry], STAND[C.frz]);
    const pocket = out => out.set(-0.19 - D.sw * 0.2, 0.02, 0.05).applyQuaternion(J.pelvis.q).add(J.pelvis.p);
    // Keep the club standing on the grass while the body moves above it.
    function plant(o, w) {
      grip.set(o[C.gx], o[C.gy], o[C.gz]).multiplyScalar(ARM).add(S); t2.copy(TIP).sub(grip).normalize(); grip.copy(TIP).addScaledVector(t2, -L).sub(S).divideScalar(ARM);
      o[C.gx] = lerp(o[C.gx], grip.x, w); o[C.gy] = lerp(o[C.gy], grip.y, w); o[C.gz] = lerp(o[C.gz], grip.z, w);
      o[C.phi] = lerp(o[C.phi], Math.atan2(t2.dot(p1), t2.dot(p0)), w); o[C.psi] = lerp(o[C.psi], Math.asin(clamp(t2.dot(pn), -1, 1)), w);
    }
    const sparkle = () => { if (spark === 0) spark = 0.001; };

    const ACTS = {
      eat: {
        dur: 1.34,
        body(t, o) {
          mixTo(o, STAND, smooth(0, 0.2, t));
          let nod = 0; for (let i = 0; i < 3; i++) nod += bump(BITES[i] - 0.10, BITES[i] + 0.16, t);
          const joy = smooth(1.06, 1.2, t), turn = smooth(0.05, 0.3, t);
          o[C.nyaw] = 13 * RAD * turn; o[C.cyaw] = 9 * RAD * turn; // towards the game's snack camera
          o[C.npit] += (nod * 9 - joy * 12) * RAD; o[C.nrol] += joy * 8 * RAD * Math.sin(t * 18);
          o[C.hy] += -0.012 * nod + 0.012 * joy * Math.abs(Math.sin(t * 16)); o[C.shl] = o[C.shr] = 0.018 * joy;
        },
        reach(t, o) {
          plant(o, smooth(0, 0.2, t));
          let n = 0, near = 0, opening = false;
          for (let i = 0; i < 3; i++) {
            const b = BITES[i]; if (t >= b) n++;
            near = Math.max(near, smooth(b - 0.14, b - 0.02, t) * (1 - smooth(b + 0.03, b + 0.13, t)));
            if (t > b - 0.15 && t < b - 0.01) opening = true;
          }
          for (const a = act; act === a && a.bites < n;) { a.bites++; if (opts.onBite) opts.onBite(root.localToWorld(biteP.copy(mouth).addScaledVector(face, 0.012))); }
          // pocket to mouth, backing off a little between bites
          // the bikkie stands up in front of the mouth, flat side to the camera, and is eaten from the top
          propY.set(1, 0, 0).applyQuaternion(J.head.q); propX.set(0, 0.97, -0.26).applyQuaternion(J.head.q); propZ.crossVectors(propX, propY);
          t2.copy(mouth).addScaledVector(face, 0.034 + 0.040 * (1 - near)).addScaledVector(propX, -0.050 - 0.078 * (1 - near) + 0.022 * Math.min(n, 2)).addScaledVector(propX, -0.078).addScaledVector(propY, -0.030);
          pocket(handAt).lerp(t2, smooth(0.16, 0.36, t)); handAt.z += 0.14 * bump(0.16, 0.36, t);
          if (n === 3) { side(t2, -D.sw - 0.06, -0.20, 0.24); handAt.lerp(t2, smooth(1.04, 1.24, t)); }
          setFree(o, handAt);
          if (t > 0.13 && n < 3) { bikkie.show(n); bikkie.g.quaternion.setFromRotationMatrix(m1.makeBasis(propX, propY, propZ)); bikkie.g.position.copy(handAt).addScaledVector(propX, 0.078).addScaledVector(propY, 0.030); } else bikkie.g.visible = false;
          lips = opening ? MOUTH.bite : n ? (t > 1.12 ? MOUTH.smile : MOUTH.chew) : MOUTH.grin;
          eyes = n && !opening ? EYE.happy : n ? EYE.open : EYE.wide;
          puffWant = n ? lerp(0.62, 1, Math.abs(Math.sin(t * 15))) * (1 - smooth(1.2, 1.34, t)) : 0;
          if (t > 1.05) sparkle();
        }
      },
      drink: {
        dur: 1.02,
        body(t, o) {
          mixTo(o, STAND, smooth(0, 0.18, t));
          const tip = smooth(0.28, 0.42, t) * (1 - smooth(0.74, 0.84, t)), ahh = smooth(0.8, 0.9, t), turn = smooth(0.04, 0.26, t);
          o[C.nyaw] = 9 * RAD * turn; o[C.cyaw] = 7 * RAD * turn;
          o[C.npit] += (-24 * tip + 3 * Math.sin(t * 34) * tip - 6 * ahh) * RAD; o[C.cpit] -= 5 * tip * RAD;
          o[C.hy] += 0.008 * ahh; o[C.shl] = o[C.shr] = 0.02 * ahh;
        },
        reach(t, o) {
          plant(o, smooth(0, 0.2, t));
          const tip = smooth(0.28, 0.42, t) * (1 - smooth(0.74, 0.84, t)), a = 1.15 * tip;
          // rim to the lips, then tilt the base up
          propZ.set(1, 0, 0).applyQuaternion(J.head.q); propX.copy(face); propX.y = 0; propX.normalize();
          propY.set(0, Math.cos(a), 0).addScaledVector(propX, -Math.sin(a)).normalize(); propX.crossVectors(propY, propZ).normalize();
          t2.copy(mouth).addScaledVector(face, 0.012).addScaledVector(propY, -0.047).addScaledVector(propX, 0.106);
          pocket(handAt).lerp(t2, smooth(0.12, 0.32, t));
          side(t2, -D.sw - 0.05, -0.17, 0.27); handAt.lerp(t2, smooth(0.78, 0.92, t)); setFree(o, handAt);
          if (t > 0.10) { mug.show(0); mug.g.quaternion.setFromRotationMatrix(m1.makeBasis(propX, propY, propZ)); mug.g.position.copy(handAt).addScaledVector(propX, -0.070); }
          eyes = tip > 0.3 ? EYE.shut : t > 0.78 ? EYE.happy : EYE.open; lips = tip > 0.3 ? MOUTH.oh : t > 0.78 ? MOUTH.grin : MOUTH.smile;
          puffWant = tip * (0.5 + 0.5 * Math.sin(t * 34)); if (t > 0.8) sparkle();
        }
      },
      sad: {
        dur: 1.6,
        body(t, o) {
          const s = smooth(0.12, 0.5, t), sigh = bump(0.55, 1.15, t), shake = Math.sin((t - 0.7) * 9) * smooth(0.7, 0.85, t) * (1 - smooth(1.25, 1.45, t));
          mixTo(o, STAND, smooth(0, 0.3, t));
          o[C.cpit] += (22 * s - 7 * sigh) * RAD; o[C.hpit] += 6 * s * RAD; o[C.hy] -= 0.05 * s; o[C.hz] -= 0.03 * s;
          o[C.npit] += (34 * s - 6 * sigh) * RAD; o[C.nyaw] = (18 * s + 11 * shake) * RAD;
          o[C.cyaw] = 12 * s * RAD; o[C.shl] = o[C.shr] = -0.022 * s + 0.045 * sigh; o[C.nrol] = 5 * s * RAD;
        },
        reach(t, o) {
          plant(o, smooth(0, 0.2, t));
          // Bazza: hand to forehead. Mika: pinches her nose. Sunny: arm hangs limp.
          atRest(handAt);
          if (D.key === 'bazza') inHead(t2, -0.045, 0.050, 0.150); else if (D.key === 'mika') inHead(t2, -0.028, -0.030, 0.165); else side(t2, -D.sw + 0.02, -ARM * 0.97, 0.10);
          handAt.lerp(t2, smooth(0.15, 0.45, t) * (1 - smooth(1.2, 1.5, t))); setFree(o, handAt);
          eyes = D.key === 'mika' && t > 0.4 && t < 1.3 ? EYE.shut : EYE.sad; lips = t > 0.55 && t < 0.95 ? MOUTH.oh : MOUTH.frown;
        }
      },
      celebrate: {
        bazza: { // belly-bump dance: hips fire the belly forward on the beat, arms pumping overhead
          dur: 2.0,
          body(t, o) {
            const w = smooth(0.05, 0.3, t), p = (t - 0.28) / 0.42, beat = cue.beat = p > 0 && p < 4 ? Math.sin((p % 1) * Math.PI) * (p % 2 < 1 ? 1 : -1) : 0, b = Math.abs(beat);
            mixTo(o, STAND, smooth(0, 0.22, t));
            o[C.turn] = 46 * RAD * w; // towards the game's hole-out camera
            o[C.hz] += 0.10 * b - 0.03 * w; o[C.hx] += 0.055 * beat; o[C.hpit] += (-17 * b + 5 * w) * RAD; o[C.hrol] += 8 * beat * RAD;
            o[C.cpit] += (-9 * b + 2) * RAD; o[C.crol] += -7 * beat * RAD; o[C.hy] += (-0.035 - 0.02 * Math.cos(p * TAU)) * w; o[C.cyaw] = 12 * beat * RAD;
            o[C.nrol] += 9 * beat * RAD; o[C.npit] += (-8 * w + 7 * b) * RAD; o[C.nyaw] = -8 * RAD * w;
            const l = Math.max(0, -beat), r = Math.max(0, beat); o[C.ly] += 0.05 * l; o[C.ry] += 0.05 * r; o[C.lheel] += 14 * l * RAD; o[C.rheel] += 14 * r * RAD;
            o[C.shl] = o[C.shr] = 0.02 * w;
          },
          reach(t, o) {
          plant(o, smooth(0, 0.2, t));
            const w = smooth(0.08, 0.34, t), b = cue.beat;
            side(t2, -D.sw - 0.20, 0.30 + 0.10 * b, 0.14); atRest(handAt).lerp(t2, w); setFree(o, handAt);
            // club held high, head to the sky
            o[C.gx] = lerp(o[C.gx], (D.sw + 0.21) / ARM, w); o[C.gy] = lerp(o[C.gy], (0.24 - 0.10 * b) / ARM, w); o[C.gz] = lerp(o[C.gz], 0.14 / ARM, w);
            o[C.phi] = lerp(o[C.phi], (178 + 14 * b) * RAD, w); o[C.psi] = lerp(o[C.psi], 0.25, w);
            eyes = EYE.happy; lips = MOUTH.grin; if (t > 0.3) sparkle();
          }
        },
        sunny: { // wind-up, big jump with a fist in the air, soft landing, two quick pumps
          dur: 2.0,
          body(t, o) {
            const w = smooth(0.0, 0.25, t), crouch = cue.crouch = bump(0.10, 0.52, t), air = clamp((t - 0.42) / 0.50, 0, 1), h = cue.h = 4 * air * (1 - air), land = bump(0.90, 1.22, t), pump = cue.pump = bump(1.24, 1.46, t) + bump(1.50, 1.74, t);
            mixTo(o, STAND, smooth(0, 0.22, t));
            o[C.turn] = 46 * RAD * smooth(0.05, 0.8, t);
            o[C.hy] += -0.13 * crouch - 0.10 * land - 0.03 * pump; o[C.hz] -= 0.05 * crouch + 0.04 * land; o[C.cpit] += (22 * crouch - 12 * h + 12 * land + 6 * pump) * RAD; o[C.hpit] += (12 * crouch - 4 * h + 6 * land) * RAD;
            o[C.lift] = 0.30 * h; o[C.ly] += 0.10 * h; o[C.ry] += 0.17 * h; o[C.lz] -= 0.05 * h; o[C.rz] -= 0.18 * h; o[C.lheel] += 34 * h * RAD; o[C.rheel] += 60 * h * RAD;
            o[C.npit] += (-14 * h + 6 * crouch - 2 * w) * RAD; o[C.nyaw] = -6 * RAD * w; o[C.nrol] = (7 * h + 5 * pump) * RAD; o[C.cyaw] = (14 * h - 6 * pump) * RAD; o[C.shr] = 0.03 * h;
          },
          reach(t, o) {
          plant(o, smooth(0, 0.2, t));
            const h = cue.h, k = smooth(0.06, 0.4, t);
            side(t2, -D.sw - 0.06, -0.28, -0.10); atRest(handAt).lerp(t2, smooth(0.05, 0.3, t));
            side(t2, -D.sw - 0.02, ARM * 0.96, 0.10); handAt.lerp(t2, smooth(0.38, 0.56, t) * (1 - smooth(0.96, 1.2, t)));
            side(t2, -D.sw - 0.02, -0.10 - 0.13 * cue.pump, 0.27 - 0.07 * cue.pump); handAt.lerp(t2, smooth(0.96, 1.22, t)); setFree(o, handAt);
            o[C.gx] = lerp(o[C.gx], (D.sw + 0.27) / ARM, k); o[C.gy] = lerp(o[C.gy], (-0.24 + 0.30 * h) / ARM, k); o[C.gz] = lerp(o[C.gz], 0.10 / ARM, k);
            o[C.phi] = lerp(o[C.phi], (-74 - 46 * h) * RAD, k); o[C.psi] = lerp(o[C.psi], 0.3, k);
            eyes = h > 0.05 || t > 1.2 ? EYE.happy : EYE.wide; lips = cue.crouch > 0.2 && t < 0.42 ? MOUTH.grit : MOUTH.grin; if (t > 0.45) sparkle();
          }
        },
        mika: { // pushes her glasses up, they flash, then the smallest possible fist pump. Twice.
          dur: 2.0,
          body(t, o) {
            const w = smooth(0, 0.3, t), push = smooth(0.34, 0.52, t) * (1 - smooth(0.92, 1.1, t)), pump = cue.pump = bump(1.22, 1.42, t) + bump(1.50, 1.70, t);
            mixTo(o, STAND, smooth(0, 0.22, t));
            o[C.turn] = 44 * RAD * smooth(0, 0.4, t); o[C.npit] += (9 * bump(0.3, 0.62, t) - 5 * smooth(0.62, 0.8, t) + 5 * pump) * RAD; o[C.nyaw] = 4 * RAD * w; o[C.nrol] = -4 * RAD * push;
            o[C.hx] += 0.035 * w; o[C.hrol] += -4 * RAD * w; o[C.crol] += 3 * RAD * w; o[C.cyaw] = 8 * RAD * w; o[C.hy] -= 0.012 * pump; o[C.shr] = 0.012 * push;
          },
          reach(t, o) {
          plant(o, smooth(0, 0.2, t));
            inHead(t2, -0.022, -0.040 + 0.016 * smooth(0.52, 0.64, t), 0.172); atRest(handAt).lerp(t2, smooth(0.08, 0.46, t));
            side(t2, -D.sw - 0.02, -0.17 - 0.055 * cue.pump, 0.25 - 0.03 * cue.pump); handAt.lerp(t2, smooth(0.92, 1.18, t)); setFree(o, handAt);
            glintV = bump(0.56, 0.98, t); eyes = t > 0.4 && t < 0.62 ? EYE.shut : t > 1.2 ? EYE.happy : EYE.cool; lips = t > 1.2 ? MOUTH.smile : MOUTH.smirk;
            if (t > 0.62) sparkle();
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
      const a = act; act = null; bikkie.g.visible = mug.g.visible = false; glintV = 0; puffWant = 0;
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
    const hit = (j, y, z, r) => ({ j, p: v3(0, y, z), r, c: new V3() });
    const hits = [hit(J.head, D.hc, -0.004, D.head.x + 0.012), hit(J.chest, D.s3 - 0.02, -0.02, D.sw * 0.62), hit(J.chest, D.s3 - 0.13, -0.005, D.sw * 0.66), hit(J.spine, 0.03, -0.005, D.sw * 0.62), hit(J.pelvis, 0, -0.01, D.sw * 0.80)];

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
    let eyeNow = -1, mouthNow = -1;
    function update(dt, wind) {
      if (dead) return;
      dt = dt > 0 ? Math.min(dt, 0.1) : 0; // a long pause (hidden tab) becomes one short step
      clock += dt; sincePose += dt;
      eyes = EYE.open; lips = MOUTH.smile;

      let ended = null;
      if (act) {
        act.t = Math.min(act.def.dur, act.t + dt); const a = act; if (a.t >= a.def.dur) ended = a;
        ch.set(ADDR); a.def.body(a.t, ch); solveBody(ch); a.def.reach(a.t, ch);
      } else {
        readPose(ch);
        const cool = D.key === 'mika', put = kind === 'putter';
        if (pose === 'backswing') { eyes = EYE.focus; lips = cool ? MOUTH.smirk : MOUTH.smile; }
        else if (pose === 'downswing') { eyes = EYE.focus; lips = put || amp < 0.45 ? MOUTH.smile : MOUTH.grit; }
        else if (pose === 'follow') { const early = poseV < 0.3; eyes = early ? EYE.focus : EYE.open; lips = early && !put && amp >= 0.45 ? MOUTH.grit : cool ? MOUTH.smirk : MOUTH.smile; }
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

      puff += (puffWant - puff) * (1 - Math.exp(-dt * 22)); // full cheeks, on top of the wobble
      for (const s of softs) if (s.b === 'ckL' || s.b === 'ckR') s.scale = 1 + 0.42 * puff;
      springs(dt, wind);
      B.chest.scale.set(1, 1, 1 + 0.012 * Math.sin(clock * 1.9)); // breathing

      if (blinkT < 0 && clock > blinkAt) blinkT = 0;
      if (blinkT >= 0) {
        blinkT += dt;
        if (blinkT > 0.15) { blinkT = -1; blinkAt = clock + (Math.random() < 0.18 ? 0.18 : 1.8 + Math.random() * 3); }
        else if (eyes === EYE.open || eyes === EYE.focus || eyes === EYE.cool || eyes === EYE.sad) eyes = blinkT < 0.035 || blinkT > 0.11 ? EYE.half : EYE.shut;
      }
      if (eyes !== eyeNow) { eyeNow = eyes; setEyes(eyes); }
      if (lips !== mouthNow) { mouthNow = lips; setMouth(lips); }
      if (glint) glint(glintV);

      if (spark > 0) { spark += dt; if (spark > 0.75) spark = 0; } // sparkles of happiness
      for (let k = 0; k < 4; k++) {
        const s = stars[k], p = clamp((spark - k * 0.07) / 0.5, 0, 1), z = spark > 0 ? Math.sin(p * Math.PI) * 0.075 * (1 - k * 0.12) : 0; s.visible = z > 0.002;
        if (s.visible) { inHead(s.position, (k % 2 ? -1 : 1) * (0.15 + 0.03 * k), 0.02 + (k > 1 ? 0.12 : 0) + 0.05 * p, 0.06); s.scale.set(z, z, 1); }
      }
      if (ended && act === ended) endAct(true);
    }

    // ---- the rest of the contract ----
    function applyClub(first) {
      const next = putting ? 'putter' : clubKind(clubId);
      if (!first && next === kind) return;
      kind = next; const wasStance = stance;
      buildKeys();
      if (!clubGeo[kind]) clubGeo[kind] = keep(buildClub(kind, cls.color, clubQ0.clone().invert()));
      clubMesh.geometry = clubInk.geometry = clubGeo[kind];
      if (first) root.position.set(standX, 0, standZ);
      else { stance = wasStance; if (!act && pose === 'address') startBlend(0.25); }
    }
    function setClub(id) { clubId = id; putting = id === 'PT'; applyClub(false); }
    function setPutting(on) { on = !!on; if (on === putting) return; putting = on; if (!on && clubId === 'PT') clubId = 'PW'; applyClub(false); }
    function headPos(target) { return root.localToWorld(inHead(target, 0, 0, 0)); }
    function clubHeadPos(target) { return root.localToWorld(target.set(0, -L, 0).applyQuaternion(clubQ).add(grip)); }
    function dispose() { dead = true; act = null; if (group.parent) group.parent.remove(group); for (const q of trash) if (q.dispose) q.dispose(); }

    applyClub(true); ch.set(ADDR); update(0, null);

    return {
      group, headPos, setPose, play, setClub, setPutting, update, dispose, clubHeadPos,
      setJiggle(v) { jig = clamp(+v || 0, 0, 1); },
      get busy() { return !!act; }, // a one-shot is playing
      debug: { C, D, J, S, bones: B, hands, grip, root, softs, chains, channels: work }
    };
  }

  return { create };
})();
