// Everything you can see except the golfer and the HUD. Built from WP.course, coloured from WP.config.
window.WP = window.WP || {};

WP.world = (function () {
  const C = WP.course, COL = WP.config.colors;

  const SUN = { x: -0.49, y: 0.75, z: 0.44 };   // direction towards the sun (unit length): over the left shoulder on the tee
  const SEA = -3.2;                             // sea level. The lake sits a little higher
  const FOG = '#cfeeff';
  const MARGIN = 40;                            // metres of ground baked beyond the bounds
  const MAP = {                                 // area covered by the baked ground textures
    x: C.bounds.minX - MARGIN, z: C.bounds.minZ - MARGIN,
    w: C.bounds.maxX - C.bounds.minX + MARGIN * 2, d: C.bounds.maxZ - C.bounds.minZ + MARGIN * 2
  };

  const SHADE = { x: C.bounds.minX - 170, z: C.bounds.minZ - 80, w: C.bounds.maxX - C.bounds.minX + 250, d: C.bounds.maxZ - C.bounds.minZ + 170 }; // same, for tree shade

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const TAU = Math.PI * 2;

  // Small seeded generator, so the world looks the same every time.
  function seeded(s) {
    return () => {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  let scene, camera, renderer, sun, sky, terrainMesh, buildMs = 0;
  let clock = 0;
  const wind = { x: 0, z: 0, tx: 0, tz: 0 };    // tx, tz = where the smoothed wind is heading
  const ball = { x: 0, y: 0, z: 0, visible: false };
  let U;                                        // uniforms shared by every custom shader
  let tmpA, tmpB, tmpC, tmpM, tmpQ;             // scratch objects, so frames never allocate

  // ---------------------------------------------------------------- shared shader code

  const NOISE = `
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }`;

  // uField: r = metres outside the fairway edge, g = green, b = nearest bunker, a = lake (last three: 1 on the edge).
  // uDecal: r = tree shade, g = fallen petals.
  const GROUND = `
    uniform sampler2D uField, uHeight, uDecal;
    uniform vec4 uMap, uShadeMap, uTee;
    uniform vec3 uRough, uDeep;
    uniform float uStartZ;
    vec2 mapUv(vec2 p) { return (p - uMap.xy) * uMap.zw; }
    vec2 shadeUv(vec2 p) { return (p - uShadeMap.xy) * uShadeMap.zw; }
    float teeEdge(vec2 p) { vec2 q = abs(p - uTee.xy) - uTee.zw; return max(q.x, q.y); }
    vec3 roughTone(vec2 p, float f) {
      float n = vnoise(p * .09) * .62 + vnoise(p * .37) * .38;
      vec3 c = mix(uRough, uDeep, smoothstep(13.6, 14.4, f + (vnoise(p * .5) - .5) * 1.2));
      return c * (.94 + .07 * smoothstep(.44, .48, n) + .08 * smoothstep(.62, .66, n));
    }`;

  // Canvas art is filtered premultiplied to avoid dark halos, then undone here.
  const UNPREMULTIPLY = `
    vec4 art(sampler2D t, vec2 uv) { vec4 c = texture2D(t, uv); return vec4(pow(c.rgb / max(c.a, .004), vec3(2.2)), c.a); }`;

  const lin = hex => new THREE.Color(hex);

  function shader(o) {
    const uniforms = Object.assign({}, U, o.uniforms || {});
    if (o.fog !== false) Object.assign(uniforms, { fogColor: { value: lin(FOG) }, fogNear: { value: 1 }, fogFar: { value: 1000 } });
    return new THREE.ShaderMaterial({
      uniforms, vertexShader: o.vertex, fragmentShader: o.fragment, fog: o.fog !== false,
      side: o.side === undefined ? THREE.FrontSide : o.side,
      transparent: !!o.transparent, depthWrite: o.depthWrite === undefined ? !o.transparent : o.depthWrite,
      depthTest: o.depthTest !== false, alphaToCoverage: !!o.a2c
    });
  }

  function canvas(w, h, draw, opts) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    Object.assign(t, { anisotropy: 8 }, opts || {});
    return t;
  }

  // ---------------------------------------------------------------- merged, vertex-coloured props with ink hulls

  let toonRamp, propMaterial, inkMaterial, thinInkMaterial;

  function kit() {
    const parts = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const api = {
      // pos, rot, scale are arrays. tint(x, y, z, color) can recolour each vertex after placement.
      add(geo, color, pos, rot, scale, tint) {
        const g = geo.clone();
        p.fromArray(pos || [0, 0, 0]); e.fromArray(rot || [0, 0, 0]); q.setFromEuler(e);
        if (typeof scale === 'number') s.setScalar(scale); else s.fromArray(scale || [1, 1, 1]);
        g.applyMatrix4(m.compose(p, q, s));
        parts.push({ g, c: lin(color), tint });
        return api;
      },
      build(withHull) {
        let nv = 0, ni = 0;
        for (const a of parts) { nv += a.g.attributes.position.count; ni += a.g.index ? a.g.index.count : a.g.attributes.position.count; }
        const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), hull = new Float32Array(nv * 3);
        const idx = new Uint32Array(ni), c = new THREE.Color();
        let v = 0, k = 0;
        for (const a of parts) {
          const P = a.g.attributes.position.array, N = a.g.attributes.normal.array, n = P.length / 3;
          pos.set(P, v * 3); nor.set(N, v * 3);
          // Shared corners need one common direction or the ink hull splits open there.
          const seen = new Map();
          const key = i => Math.round(P[i * 3] * 500) + ',' + Math.round(P[i * 3 + 1] * 500) + ',' + Math.round(P[i * 3 + 2] * 500);
          for (let i = 0; withHull && i < n; i++) {
            const t = key(i), h = seen.get(t) || [0, 0, 0];
            h[0] += N[i * 3]; h[1] += N[i * 3 + 1]; h[2] += N[i * 3 + 2]; seen.set(t, h);
          }
          for (let i = 0; i < n; i++) {
            const o = (v + i) * 3;
            if (withHull) { const h = seen.get(key(i)), l = Math.hypot(h[0], h[1], h[2]) || 1; hull[o] = h[0] / l; hull[o + 1] = h[1] / l; hull[o + 2] = h[2] / l; }
            c.copy(a.c); if (a.tint) a.tint(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], c);
            col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
          }
          if (a.g.index) for (let i = 0; i < a.g.index.count; i++) idx[k++] = a.g.index.array[i] + v;
          else for (let i = 0; i < n; i++) idx[k++] = i + v;
          v += n; a.g.dispose();
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        g.setAttribute('aHull', new THREE.BufferAttribute(hull, 3));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        return g;
      }
    };
    return api;
  }

  // A prop plus its ink outline, as one group.
  function prop(k, opts) {
    const o = opts || {}, g = k.build(o.ink !== false), group = new THREE.Group();
    const mesh = new THREE.Mesh(g, propMaterial);
    mesh.castShadow = o.cast !== false; mesh.receiveShadow = o.receive !== false;
    group.add(mesh);
    if (o.ink !== false) group.add(new THREE.Mesh(g, o.ink === 'thin' ? thinInkMaterial : inkMaterial));
    scene.add(group);
    return group;
  }

  function setupMaterials() {
    toonRamp = new THREE.DataTexture(new Uint8Array([110, 110, 120, 135, 215, 255, 255, 255]), 8, 1, THREE.RedFormat);
    toonRamp.minFilter = toonRamp.magFilter = THREE.LinearFilter; toonRamp.needsUpdate = true;
    propMaterial = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonRamp });
    const ink = (perMetre, max) => shader({
      side: THREE.BackSide, uniforms: { uInk: { value: lin(COL.ink) }, uWide: { value: new THREE.Vector2(perMetre, max) } },
      vertex: `attribute vec3 aHull; uniform vec2 uWide;
        #include <fog_pars_vertex>
        void main() {
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.);
          vec3 n = normalize(normalMatrix * aHull);
          mvPosition.xyz += n * clamp(-mvPosition.z * uWide.x, .006, uWide.y);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragment: `uniform vec3 uInk;
        #include <fog_pars_fragment>
        void main() { gl_FragColor = vec4(uInk, 1.);
          #include <fog_fragment>
          #include <colorspace_fragment>
        }`
    });
    inkMaterial = ink(0.0022, 0.5);
    thinInkMaterial = ink(0.0011, 0.03);       // poles and stakes: a full outline would swallow them from afar
  }

  // ---------------------------------------------------------------- land

  // Inside the bounds (and a bit past them) this is exactly WP.course.heightAt. Further out it becomes hills, beach, then sea.
  function land(x, z) {
    const b = C.bounds;
    const d = Math.hypot(Math.max(b.minX - x, x - b.maxX, 0), Math.max(b.minZ - z, z - b.maxZ, 0));
    const h = C.heightAt(x, z);
    if (d < 14) return h;
    const left = smooth(b.minX + 40, b.minX - 50, x);
    const wob = Math.sin(x * 0.021 + 1.3) * Math.cos(z * 0.017) + 0.5 * Math.sin(x * 0.05 - z * 0.043);
    const reach = 66 + 16 * wob + 100 * left;
    const hill = left * smooth(14, 85, d) * (17 + 8 * wob);
    return lerp(h + hill, SEA - 5, smooth(reach * 0.36, reach, d));
  }

  // Grid lines that crowd together around the green and bunkers and spread out past the bounds.
  function gridLines(min, max, lo, hi, fine) {
    const out = [min];
    let p = min;
    while (p < max) {
      let step = 1.5 + Math.max(lo - p, p - hi, 0) * 0.1;
      for (const f of fine) step = Math.min(step, 0.35 + Math.max(f[0] - p, p - f[1], 0) * 0.16);
      p = Math.min(max, p + step);
      out.push(p);
    }
    return out;
  }

  function teeHalfSize() {
    const edge = (dx, dz) => {                 // walk in from both sides until they meet at the border
      let a = 0, b = 25;
      for (let i = 0; i < 16; i++) { const m = (a + b) / 2; if (C.surfaceAt(C.tee.x + dx * m, C.tee.z + dz * m) === 'tee') a = m; else b = m; }
      return a;
    };
    return { w: edge(1, 0), d: edge(0, 1) };
  }

  function bakeGround() {
    const half = THREE.DataUtils.toHalfFloat;
    const data = (arr, w, h, format) => {
      const t = new THREE.DataTexture(arr, w, h, format, THREE.HalfFloatType);
      t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
      return t;
    };
    // Distances rather than colours: the shader finds the borders itself, so they stay crisp at any zoom, even from 1 m samples.
    const fw = Math.round(MAP.w), fd = Math.round(MAP.d), field = new Uint16Array(fw * fd * 4);
    for (let j = 0, o = 0; j < fd; j++) {
      const z = MAP.z + (j + 0.5) * MAP.d / fd;
      for (let i = 0; i < fw; i++, o += 4) {
        const x = MAP.x + (i + 0.5) * MAP.w / fw, f = C.nearest(x, z);
        let bunker = 9;
        for (const b of C.bunkers) bunker = Math.min(bunker, C.ell(b, x, z));
        field[o] = half(f.d - f.w); field[o + 1] = half(Math.min(20, C.ell(C.green, x, z)));
        field[o + 2] = half(bunker); field[o + 3] = half(Math.min(20, C.ell(C.lake, x, z)));
      }
    }
    const hw = Math.round(MAP.w / 2), hd = Math.round(MAP.d / 2), heights = new Uint16Array(hw * hd);
    for (let j = 0, o = 0; j < hd; j++) for (let i = 0; i < hw; i++) {
      heights[o++] = half(land(MAP.x + (i + 0.5) * MAP.w / hw, MAP.z + (j + 0.5) * MAP.d / hd));
    }
    const half2 = teeHalfSize();
    Object.assign(U, {
      uField: { value: data(field, fw, fd, THREE.RGBAFormat) }, uHeight: { value: data(heights, hw, hd, THREE.RedFormat) },
      uDecal: { value: null },
      uMap: { value: new THREE.Vector4(MAP.x, MAP.z, 1 / MAP.w, 1 / MAP.d) },
      uShadeMap: { value: new THREE.Vector4(SHADE.x, SHADE.z, 1 / SHADE.w, 1 / SHADE.d) },
      uTee: { value: new THREE.Vector4(C.tee.x, C.tee.z, half2.w, half2.d) },
      uRough: { value: lin(COL.rough) }, uDeep: { value: lin(COL.deep) }, uStartZ: { value: C.fairwayStartZ }
    });
  }

  // Tree shade and petal carpets. Drawn soft, then thresholded in the shader for a clean toon edge.
  function bakeDecals(trees, extra) {
    const S = 3.2;
    U.uDecal.value = canvas(Math.round(SHADE.w * S), Math.round(SHADE.d * S), (g, w, h) => {
      const rnd = seeded(5);
      g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
      g.globalCompositeOperation = 'lighter';
      const X = x => (x - SHADE.x) * S, Z = z => (z - SHADE.z) * S;
      const sx = -SUN.x / SUN.y, sz = -SUN.z / SUN.y;
      const blob = (x, z, r, rgb, core) => {
        const gr = g.createRadialGradient(X(x), Z(z), r * S * core, X(x), Z(z), r * S);
        gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr; g.beginPath(); g.arc(X(x), Z(z), r * S, 0, TAU); g.fill();
      };
      for (const t of trees) {
        const cx = t.x + sx * t.canopyY, cz = t.z + sz * t.canopyY;
        if (t.kind === 'pine') {
          for (let i = 0; i < 7; i++) {
            const u = i / 6, y = lerp(t.canopyY - t.canopyRy * 0.75, t.canopyY + t.canopyRy * 0.95, u);
            blob(t.x + sx * y, t.z + sz * y, t.canopyR * lerp(1.12, 0.3, u), '255,0,0', 0.62);
          }
        } else {
          blob(cx, cz, t.canopyR * 0.95, '255,0,0', 0.7);
          for (let i = 0; i < 7; i++) {
            const a = i / 7 * TAU + rnd(), r = t.canopyR * 0.62;
            blob(cx + Math.cos(a) * r, cz + Math.sin(a) * r, t.canopyR * (0.45 + rnd() * 0.15), '255,0,0', 0.6);
          }
        }
        g.strokeStyle = 'rgb(255,0,0)'; g.lineWidth = t.trunkR * 2.4 * S; g.lineCap = 'round';
        g.beginPath(); g.moveTo(X(t.x), Z(t.z)); g.lineTo(X(cx), Z(cz)); g.stroke();
        if (t.kind === 'sakura') blob(t.x + rnd() * 2 - 1, t.z + rnd() * 2 - 1, t.canopyR * 1.7, '0,210,0', 0.2);
      }
      for (const e of extra) {
        g.save(); g.translate(X(e.x + sx * e.h * 0.5), Z(e.z + sz * e.h * 0.5)); g.rotate(-e.rot);
        g.fillStyle = 'rgb(255,0,0)'; g.fillRect(-e.w / 2 * S, -e.d / 2 * S, e.w * S, e.d * S); g.restore();
      }
    }, { flipY: false, generateMipmaps: true });
  }

  function buildTerrain() {
    const b = C.bounds, OUT = 215;
    const around = (c, r) => [c - r, c + r];
    const spots = [C.green].concat(C.bunkers).map(e => ({ x: e.x, z: e.z, r: Math.max(e.rx, e.rz) * 1.12 }));
    const xs = gridLines(b.minX - OUT, b.maxX + OUT, b.minX, b.maxX, spots.map(s => around(s.x, s.r)));
    const zs = gridLines(b.minZ - OUT, b.maxZ + OUT, b.minZ, b.maxZ, spots.map(s => around(s.z, s.r)));
    const nx = xs.length, nz = zs.length, n = nx * nz;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    for (let j = 0, o = 0; j < nz; j++) for (let i = 0; i < nx; i++, o += 3) {
      pos[o] = xs[i]; pos[o + 1] = land(xs[i], zs[j]); pos[o + 2] = zs[j];
    }
    const H = (i, j) => pos[(j * nx + i) * 3 + 1];
    for (let j = 0, o = 0; j < nz; j++) for (let i = 0; i < nx; i++, o += 3) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(nx - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(nz - 1, j + 1);
      const gx = -(H(i1, j) - H(i0, j)) / (xs[i1] - xs[i0]), gz = -(H(i, j1) - H(i, j0)) / (zs[j1] - zs[j0]);
      const l = Math.hypot(gx, 1, gz);
      nor[o] = gx / l; nor[o + 1] = 1 / l; nor[o + 2] = gz / l;
    }
    for (let j = 0, k = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, c = a + nx;
      idx[k++] = a; idx[k++] = c; idx[k++] = a + 1; idx[k++] = a + 1; idx[k++] = c; idx[k++] = c + 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));

    const mat = new THREE.MeshLambertMaterial();
    mat.onBeforeCompile = s => {
      Object.assign(s.uniforms, U, {
        uPin: { value: new THREE.Vector3(C.pin.x, C.pin.z, C.cupRadius) }, uSeaY: { value: SEA }, uLakeY: { value: C.waterLevel },
        uFairway: { value: lin(COL.fairway) }, uGreen: { value: lin(COL.green) }, uFringe: { value: lin(COL.fringe) },
        uTeeCol: { value: lin(COL.tee) }, uSand: { value: lin(COL.bunker) }, uPetal: { value: lin(COL.pink) }
      });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vW;
        uniform vec3 uPin, uFairway, uGreen, uFringe, uTeeCol, uSand, uPetal;
        uniform vec2 uDrift;
        uniform float uSeaY, uLakeY;
        ${NOISE} ${GROUND}
        float inside(float d) { float w = fwidth(d) * .75 + 1e-5; return 1. - smoothstep(-w, w, d); }
        float stripes(float x, float w) { float s = sin(x * PI / w), e = fwidth(s) * .8 + .03; return smoothstep(-e, e, s); }
        // A soft dark tuck just outside a border, like longer grass leaning over it.
        float tuck(float d, float w) { return step(0., d) * (1. - smoothstep(0., w, d)); }`)
        .replace('#include <color_fragment>', `
        vec2 p = vW.xz;
        if (distance(p, uPin.xy) < uPin.z) discard;
        vec4 f = texture2D(uField, mapUv(p));
        vec4 decal = texture2D(uDecal, shadeUv(p));
        float px = length(fwidth(p));                       // metres per pixel
        float near = 1. - smoothstep(.02, .14, px);

        vec3 c = roughTone(p, f.r);
        c *= 1. + (vnoise(p * vec2(11., 7.)) - .5) * .2 * near;

        float fair = max(f.r, p.y - uStartZ);
        vec2 q = mat2(.88, .47, -.47, .88) * p;
        float mow = stripes(q.y, 7.) + stripes(q.x, 7.);
        vec3 lawn = uFairway * (.90 + .085 * mow) * (1. + (vnoise(p * 14.) - .5) * .1 * near);
        c *= 1. - .3 * tuck(fair, .5);
        c = mix(c, lawn, inside(fair));

        float td = teeEdge(p);
        c *= 1. - .3 * tuck(td, .4);
        c = mix(c, uTeeCol * (.93 + .12 * stripes(p.x, 1.25)) * (1. + (vnoise(p * 16.) - .5) * .1 * near), inside(td));

        c *= 1. - .22 * tuck((f.g - 1.22) * 12., .5);
        c = mix(c, uFringe * (1. + (vnoise(p * 14.) - .5) * .12 * near), inside(f.g - 1.22));
        c *= 1. - .16 * tuck((f.g - 1.) * 12., .25);
        vec2 r = mat2(.82, -.57, .57, .82) * p;
        float cut = stripes(r.x, 1.7) + stripes(r.y, 1.7);
        c = mix(c, uGreen * (.93 + .06 * cut) * (1. + (vnoise(p * 30.) - .5) * .05 * near), inside(f.g - 1.));

        c *= 1. - .42 * tuck((f.b - 1.) * 6., .55);
        float dune = vnoise(p * .8) * .6 + vnoise(p * 2.3) * .4;
        vec3 sand = uSand * (.95 + .07 * smoothstep(.45, .5, dune));
        sand *= 1. - .10 * (1. - stripes(f.b * 9. + dune * .5, .5)) * (1. - smoothstep(.01, .06, px));
        sand *= mix(vec3(1.), vec3(.86, .76, .62), smoothstep(.86, .98, f.b));
        c = mix(c, sand, inside(f.b - 1.));

        // Petals under the cherry trees: single petals up close, a pink wash from far away.
        vec2 cell = p * 5.5, id = floor(cell), at = fract(cell) - .5;
        float a = hash(id) * 6.28, on = step(hash(id + 7.), decal.g * .95);
        at += (vec2(hash(id + 3.), hash(id + 11.)) - .5) * .5;
        at = mat2(cos(a), -sin(a), sin(a), cos(a)) * at;
        float petal = on * (1. - smoothstep(.16, .2, length(at * vec2(1., 1.7))));
        float outOfPlay = step(1., f.b) * step(1.22, f.g);
        float drift = smoothstep(.40, .46, decal.g * (.55 + .6 * vnoise(p * 1.3)) + (vnoise(p * 5.) - .5) * .12);
        c = mix(c, uPetal * (1. + .14 * vnoise(p * 7.)), outOfPlay * max(drift * mix(.92, .5, near), petal * near));

        // Beaches: a thin one round the lake, a broad one by the sea.
        float wob = (vnoise(p * .25) - .5);
        float shore = inside(vW.y - uLakeY - .16 - wob * .12) * step(f.a, 1.05);
        float beach = inside(vW.y - uSeaY - 2.1 - wob * 1.6) * step(1.5, f.a);
        c = mix(c, uSand * (.92 + .08 * smoothstep(.45, .5, dune)), max(shore, beach));
        float wet = smoothstep(.7, .2, vW.y - uSeaY) * beach;
        c *= mix(vec3(1.), vec3(.8, .74, .66), wet);

        diffuseColor.rgb = c;
        vec2 sway = vec2(vnoise(p * .4 + uDrift * .5), vnoise(p * .4 - uDrift * .5 + 9.)) - .5;
        float shade = smoothstep(.34, .52, texture2D(uDecal, shadeUv(p + sway * .5)).r);
        shade = max(shade, .55 * smoothstep(.56, .66, vnoise((p - uDrift * 3.) * .0085 + 4.)));`)
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= 1. - shade * .92;');
    };
    terrainMesh = new THREE.Mesh(g, mat);
    terrainMesh.receiveShadow = true;
    scene.add(terrainMesh);
  }

  // ---------------------------------------------------------------- water

  function waterMaterial(o) {
    return shader({
      transparent: true, depthWrite: true,
      uniforms: {
        uA: { value: lin(o.shallow) }, uB: { value: lin(o.mid) }, uC: { value: lin(o.deep) }, uSkyCol: { value: lin('#bfeaff') },
        uK: { value: o.depth }, uCell: { value: o.cell }
      },
      vertex: `attribute float aDepth; varying vec3 vW; varying float vD;
        #include <fog_pars_vertex>
        void main() { vW = (modelMatrix * vec4(position, 1.)).xyz; vD = aDepth;
          vec4 mvPosition = viewMatrix * vec4(vW, 1.); gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragment: `varying vec3 vW; varying float vD;
        uniform vec3 uA, uB, uC, uSkyCol, uSun; uniform float uTime, uK, uCell; uniform vec2 uWind;
        #include <fog_pars_fragment>
        ${NOISE}
        // Distance to the nearest cell wall: the bright net you see on shallow water.
        float net(vec2 p) {
          vec2 i = floor(p), f = fract(p); float a = 8., b = 8.;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 g = vec2(x, y); float h = hash(i + g) * 6.28;
            vec2 r = g + .5 + .38 * vec2(sin(h + uTime * .7), cos(h * 1.7 + uTime * .55)) - f; float d = dot(r, r);
            if (d < a) { b = a; a = d; } else if (d < b) b = d;
          }
          return sqrt(b) - sqrt(a);
        }
        void main() {
          vec2 p = vW.xz; float px = length(fwidth(p));
          vec3 V = normalize(cameraPosition - vW);
          float n = vnoise(p * .3 / uCell + uTime * .12) - .5, d = vD / uK;
          float e = d + n * .35;
          vec3 c = mix(uA, uB, smoothstep(.22, .30, e)); c = mix(c, uC, smoothstep(.62, .74, e));
          vec2 warp = vec2(vnoise(p * .5 / uCell + uTime * .2), vnoise(p * .5 / uCell - uTime * .2)) * .6;
          float fade = 1. - smoothstep(.05 * uCell, .5 * uCell, px);
          float web = 1. - smoothstep(.035, .085, net(p * .38 / uCell + warp));
          c = mix(c, vec3(1.), web * .42 * fade * (1. - .55 * smoothstep(.4, 1., d)));
          // Broad toon ripples catch the sky at low angles.
          float fres = pow(1. - max(V.y, 0.), 4.);
          float band = smoothstep(.52, .56, vnoise(vec2(dot(p, vec2(.10, .02)), dot(p, vec2(-.05, .55))) / uCell + uTime * vec2(.05, .35)));
          c = mix(c, uSkyCol, fres * (.30 + .30 * band));
          vec3 H = normalize(V + uSun);
          float glint = step(.86, vnoise(p * 2.2 / uCell + uTime * vec2(.9, -.6))) * smoothstep(.80, .98, H.y);
          c += vec3(1., .97, .85) * glint * fade * .8;
          // Foam: a solid lip at the shore and two thinner rings rolling in.
          float w = (vnoise(p * 1.1 / uCell + uTime * .3) - .5) * .06, s = d + w;
          float foam = 1. - smoothstep(.05, .062, s + .012 * sin(uTime * 1.6));
          float roll = fract(uTime * .11), roll2 = fract(uTime * .11 + .5);
          foam = max(foam, (1. - smoothstep(.007, .014, abs(s - mix(.30, .05, roll)))) * roll);
          foam = max(foam, (1. - smoothstep(.007, .014, abs(s - mix(.30, .05, roll2)))) * roll2);
          c = mix(c, vec3(1.), foam * .95);
          gl_FragColor = vec4(c, max(foam, smoothstep(-.02, .16, d) * .45 + .53));
          #include <fog_fragment>
          #include <colorspace_fragment>
        }`
    });
  }

  function buildWater() {
    // Lake: rings and spokes in the ellipse's own frame, so foam follows the shore smoothly.
    const L = C.lake, rings = 40, spokes = 140, pos = [], dep = [], idx = [];
    const c = Math.cos(L.rot), s = Math.sin(L.rot);
    for (let j = 0; j <= rings; j++) for (let i = 0; i <= spokes; i++) {
      const r = Math.sqrt(j / rings) * 1.02, a = i / spokes * TAU, u = Math.cos(a) * r * L.rx, v = Math.sin(a) * r * L.rz;
      const x = L.x + u * c - v * s, z = L.z + u * s + v * c;
      pos.push(x, C.waterLevel, z); dep.push(C.waterLevel - C.heightAt(x, z));
      if (j < rings && i < spokes) { const k = j * (spokes + 1) + i, m = k + spokes + 1; idx.push(k, k + 1, m, k + 1, m + 1, m); }
    }
    const make = (P, D, I, mat, order) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
      g.setAttribute('aDepth', new THREE.Float32BufferAttribute(D, 1));
      g.setIndex(I);
      const m = new THREE.Mesh(g, mat); m.frustumCulled = false; m.renderOrder = order; scene.add(m); return m;
    };
    const lakeMat = waterMaterial({ shallow: '#8df5e4', mid: '#3fd6e6', deep: COL.water, depth: 2.6, cell: 1 });
    lakeMat.side = THREE.DoubleSide;
    make(pos, dep, idx, lakeMat, 1);

    // Sea: a fine grid along the coast that stretches out to the horizon.
    const b = C.bounds, far = [230, 300, 420, 700, 1300, 2600, 5200];
    const axis = (lo, hi) => {
      const out = far.slice().reverse().map(d => lo - d);
      for (let v = lo - 222; v < hi + 222; v += 8) out.push(v);
      return out.concat(far.map(d => hi + d));
    };
    const xs = axis(b.minX, b.maxX), zs = axis(b.minZ, b.maxZ), P = [], D = [], I = [];
    zs.forEach((z, j) => xs.forEach((x, i) => {
      const out = Math.max(b.minX - x, x - b.maxX, b.minZ - z, z - b.maxZ);
      P.push(x, SEA, z); D.push(out > 222 ? 5 + Math.min(20, (out - 222) * 0.03) : SEA - land(x, z));
      if (i < xs.length - 1 && j < zs.length - 1) { const k = j * xs.length + i, m = k + xs.length; I.push(k, m, k + 1, k + 1, m, m + 1); }
    }));
    make(P, D, I, waterMaterial({ shallow: '#93f3e2', mid: '#38cfe6', deep: '#1f9fe0', depth: 9, cell: 2.6 }), 0);
  }

  // ---------------------------------------------------------------- sky, clouds, horizon

  function paintCloud(g, ox, oy, w, h, rnd) {
    const n = 40, puffs = [];
    const lean = 0.35 + rnd() * 0.3, base = oy + h * 0.80;
    const disc = (x, y, r, fill) => { g.fillStyle = fill; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
    g.save(); g.beginPath(); g.rect(ox, oy, w, h); g.clip();
    for (let i = 0; i < n; i++) {
      const u = (i + rnd() * 0.8) / n, side = u < lean ? u / lean : (1 - u) / (1 - lean);
      const top = Math.pow(Math.max(0, side), 0.75) * h * 0.58, y = base - rnd() * top;
      const r = h * (0.07 + 0.13 * side) * (0.75 + rnd() * 0.6);
      puffs.push({ x: ox + w * (0.09 + 0.82 * u), y: Math.max(oy + r + 4, y), r });
    }
    puffs.sort((a, b) => a.y - b.y);
    for (const p of puffs) {                   // bright tops, blue undersides: each lump glows against the shade of the one behind
      const s = g.createLinearGradient(p.x - p.r * 0.35, p.y - p.r, p.x + p.r * 0.35, p.y + p.r);
      s.addColorStop(0, '#ffffff'); s.addColorStop(0.36, '#ffffff'); s.addColorStop(0.42, '#eef6ff'); s.addColorStop(0.60, '#e2effd');
      s.addColorStop(0.66, '#d0e4f9'); s.addColorStop(1, '#b9d6f4');
      disc(p.x, p.y, p.r, s);
    }
    g.globalCompositeOperation = 'source-atop';
    const tone = g.createLinearGradient(0, base - h * 0.42, 0, base + h * 0.06);
    tone.addColorStop(0, 'rgba(160,204,244,0)'); tone.addColorStop(1, 'rgba(160,204,244,0.5)');
    g.fillStyle = tone; g.fillRect(ox, oy, w, h);
    // Flat, misty base.
    g.globalCompositeOperation = 'destination-out';
    const m = g.createLinearGradient(0, base - h * 0.10, 0, base + h * 0.10);
    m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = m; g.fillRect(ox, base - h * 0.10, w, oy + h - base + h * 0.10); g.restore();
  }

  function buildSky() {
    sky = new THREE.Mesh(new THREE.SphereGeometry(4600, 32, 20), shader({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { uTop: { value: lin(COL.skyTop) }, uBottom: { value: lin(COL.skyBottom) }, uHaze: { value: lin(FOG) } },
      vertex: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragment: `varying vec3 vD; uniform vec3 uTop, uBottom, uHaze, uSun;
        void main() {
          vec3 d = normalize(vD); float h = max(d.y, 0.);
          vec3 c = mix(uBottom, uTop, smoothstep(0., .34, h));
          c = mix(c, uTop * vec3(.42, .68, .95), smoothstep(.25, 1., h) * .75);
          c = mix(uHaze, c, smoothstep(-.01, .05, d.y));
          float s = max(dot(d, uSun), 0.);
          c += vec3(1., .88, .6) * (pow(s, 10.) * .16 + pow(s, 90.) * .35 + smoothstep(.9985, .9990, s));
          gl_FragColor = vec4(c, 1.);
          #include <colorspace_fragment>
        }`
    }));
    sky.frustumCulled = false; sky.renderOrder = -10; scene.add(sky);

    const atlas = canvas(2048, 1024, (g) => {
      const rnd = seeded(77);
      for (let i = 0; i < 4; i++) paintCloud(g, (i % 2) * 1024, (i >> 1) * 512, 1024, 512, rnd);
    }, { premultiplyAlpha: true });
    const rnd = seeded(31), a = [], b = [];
    const put = (ang, dist, y, size) => { a.push(ang, dist, y, size); b.push(Math.floor(rnd() * 4), rnd() < 0.5 ? -1 : 1); };
    for (let i = 0; i < 13; i++) put((i + rnd() * 0.5) / 13 * TAU, 3600, 330 + rnd() * 160, 1500 + rnd() * 700);  // bank on the horizon
    for (let i = 0; i < 12; i++) put((i + rnd() * 0.7) / 12 * TAU, 2500 + rnd() * 500, 800 + rnd() * 800, 750 + rnd() * 600); // loose ones above
    const g = quadInstances({ aSpot: [a, 4], aLook: [b, 2] });
    const m = new THREE.Mesh(g, shader({
      transparent: true, fog: false, uniforms: { uArt: { value: atlas }, uHaze: { value: lin(FOG) } },
      vertex: `attribute vec4 aSpot; attribute vec2 aLook; uniform float uTime; varying vec2 vUv; varying float vY;
        void main() {
          float a = aSpot.x + uTime * .0016 * (3600. / aSpot.y);
          vec3 out3 = vec3(sin(a), 0., -cos(a)), side = vec3(cos(a), 0., sin(a));
          vec3 w = vec3(cameraPosition.x, 0., cameraPosition.z) + out3 * aSpot.y + vec3(0., aSpot.z, 0.)
            + side * position.x * aSpot.w + vec3(0., position.y * aSpot.w * .5, 0.);
          vec2 q = vec2(position.x * aLook.y, position.y) + .5;
          vUv = (vec2(mod(aLook.x, 2.), floor(aLook.x / 2.)) + q * vec2(1., .996)) * .5; vY = w.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.);
        }`,
      fragment: `uniform sampler2D uArt; uniform vec3 uHaze; varying vec2 vUv; varying float vY; ${UNPREMULTIPLY}
        void main() { vec4 t = art(uArt, vUv);
          vec3 c = mix(uHaze, t.rgb, .35 + .65 * smoothstep(0., 700., vY));
          gl_FragColor = vec4(c, t.a);
          #include <colorspace_fragment>
        }`
    }));
    m.frustumCulled = false; m.renderOrder = -9; scene.add(m);
  }

  // One quad (-.5..+.5) drawn many times, with per-copy attributes given as {name: [array, itemSize]}.
  function quadInstances(attrs, dynamic) {
    const g = new THREE.InstancedBufferGeometry(), base = new THREE.PlaneGeometry(1, 1);
    g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('uv', base.attributes.uv);
    let n = 0;
    for (const k in attrs) {
      const arr = attrs[k][0] instanceof Float32Array ? attrs[k][0] : new Float32Array(attrs[k][0]);
      const at = new THREE.InstancedBufferAttribute(arr, attrs[k][1]);
      if (dynamic) at.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(k, at); n = arr.length / attrs[k][1];
    }
    g.instanceCount = n;
    return g;
  }

  function buildHorizon() {
    const rnd = seeded(9), k = kit();
    const lump = new THREE.IcosahedronGeometry(1, 9), white = lin('#fff6fb'), top = lin('#a5ea70'), sand = lin('#ffe9b5');
    const grassy = h => (x, y, z, c) => {
      const t = (y - SEA) / h;
      if (y < SEA + 9) c.copy(sand); else c.lerp(top, smooth(0.35, 0.95, t));
    };
    const island = (x, z, r, h, n) => {
      for (let i = 0; i < n; i++) {
        const a = rnd() * TAU, d = i ? r * (0.35 + rnd() * 0.6) : 0, f = i ? 0.35 + rnd() * 0.4 : 1;
        k.add(lump, '#4fbf6a', [x + Math.cos(a) * d, SEA - h * f * 0.1, z + Math.sin(a) * d], [0, rnd() * 6, 0], [r * (i ? 0.45 : 0.62), h * f, r * (i ? 0.45 : 0.62)], grassy(h * f));
      }
    };
    island(-420, -1250, 230, 120, 6); island(330, -1500, 190, 95, 5); island(760, -1050, 170, 130, 5);
    island(1150, -250, 260, 150, 6); island(-1100, -700, 260, 170, 6); island(-700, 900, 300, 140, 6);
    island(560, 950, 240, 120, 5); island(80, -1050, 60, 42, 3);
    // The big snow-capped cone every anime coast needs.
    const cone = new THREE.CylinderGeometry(0.09, 1, 1, 110, 44);
    const P = cone.attributes.position;
    for (let i = 0; i < P.count; i++) {
      const y = P.getY(i) + 0.5, f = 1 - 0.32 * Math.sin(y * Math.PI) * (y < 1 ? 1 : 0);
      P.setX(i, P.getX(i) * f); P.setZ(i, P.getZ(i) * f);
    }
    cone.computeVertexNormals();
    k.add(cone, '#6d9be0', [-260, SEA + 260, -2500], [0, 0, 0], [900, 520, 900], (x, y, z, c) => {
      const a = Math.atan2(z + 2500, x + 260), line = 0.62 + 0.05 * Math.sin(a * 9) + 0.03 * Math.sin(a * 23);
      const t = (y - SEA) / 520; if (t > line) c.copy(white); else c.lerp(lin('#86c6b0'), smooth(0.5, 0.05, t));
    });
    // Little boats.
    const hull = new THREE.CylinderGeometry(1, 0.6, 1, 12), sail = new THREE.ConeGeometry(1, 1, 3);
    [[230, -640, 1.2], [-250, -760, 1.6], [420, -420, 1.1], [120, -900, 2]].forEach(([x, z, s], i) => {
      const y = SEA, turn = i * 1.3 + 0.4;
      k.add(hull, '#ffffff', [x, y + 1.2 * s, z], [0, turn, 0], [7 * s, 3 * s, 2.4 * s]);
      k.add(sail, i % 2 ? COL.yellow : COL.coral, [x, y + 11 * s, z], [0, turn, 0], [5 * s, 16 * s, 0.7 * s]);
    });
    prop(k, { ink: false, cast: false, receive: false });

    // Hot-air balloons. One of them is, of course, a bikkie.
    const ballGeo = new THREE.SphereGeometry(1, 60, 40), box = new THREE.BoxGeometry(1, 1, 1);
    const balloon = (paint, x, y, z, s) => {
      const b = kit();
      b.add(ballGeo, '#ffffff', [0, 0, 0], [0, 0, 0], [1, 1.12, 1], paint);
      b.add(new THREE.CylinderGeometry(0.42, 0.16, 0.5, 14, 1, true), '#ff8a4c', [0, -1.16, 0]);
      b.add(box, '#b9783f', [0, -1.72, 0], [0, 0, 0], [0.34, 0.28, 0.34]);
      for (let i = 0; i < 4; i++) b.add(box, COL.ink, [i & 1 ? 0.14 : -0.14, -1.48, i & 2 ? 0.14 : -0.14], [0, 0, 0], [0.02, 0.3, 0.02]);
      const m = prop(b, { cast: false, receive: false }); m.position.set(x, y, z); m.scale.setScalar(s);
      floaters.push({ m, y, s });
    };
    const cols = [COL.coral, COL.white, COL.yellow, COL.white].map(lin);
    balloon((x, y, z, c) => c.copy(cols[Math.floor((Math.atan2(z, x) / TAU + 1) * 12 + 0.01) % 4]), 205, 92, -470, 13);
    const chip = lin('#7a4322'), dough = lin('#f0b45e'), crust = lin('#d98f3c');
    const chips = Array.from({ length: 26 }, () => { const u = rnd() * 2 - 1, a = rnd() * TAU, s = Math.sqrt(1 - u * u); return [Math.cos(a) * s, u, Math.sin(a) * s]; });
    balloon((x, y, z, c) => { c.copy(y < -0.7 ? crust : dough); for (const p of chips) if (Math.hypot(x - p[0], y / 1.12 - p[1], z - p[2]) < 0.17) c.copy(chip); }, -95, 78, -395, 11);
  }
  const floaters = [];

  // ---------------------------------------------------------------- trees

  const LEAF = {
    round: { shade: '#2f9e52', mid: '#5fcf52', light: '#b4f06a', ink: '#165a40', trunk: '#8a5a3c' },
    sakura: { shade: '#ee86b6', mid: '#ffb3d1', light: '#ffe6f0', ink: '#a8437c', trunk: '#6d4450' },
    pine: { shade: '#1d8061', mid: '#33ad72', light: '#7fdb86', ink: '#0f4a4a', trunk: '#7c4c36' }
  };

  function leafTexture(kind) {
    // Red = how light each leaf is (times coverage), green = coverage. Using alpha would leave a pale fringe.
    return canvas(256, 256, (g) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, 256, 256);
      const rnd = seeded(kind.length * 7), n = kind === 'pine' ? 34 : kind === 'sakura' ? 22 : 24;
      for (let i = 0; i < n; i++) {
        const u = 1 - i / n, a = i * 2.4 + rnd() * 0.5, r = Math.sqrt(u) * 82, v = Math.round(70 + rnd() * 185);
        g.save(); g.translate(128 + Math.cos(a) * r, 128 + Math.sin(a) * r); g.rotate(a + (rnd() - 0.5) * 0.8);
        g.fillStyle = `rgb(${v},255,0)`;
        if (kind === 'pine') { g.beginPath(); g.moveTo(-26, -9); g.quadraticCurveTo(14, -8, 42, 0); g.quadraticCurveTo(14, 8, -26, 9); g.fill(); }
        else if (kind === 'sakura') {
          for (let p = 0; p < 5; p++) { g.rotate(TAU / 5); g.beginPath(); g.ellipse(17, 0, 16, 12, 0, 0, TAU); g.fill(); }
        } else { g.beginPath(); g.ellipse(6, 0, 34, 22, 0, 0, TAU); g.fill(); }
        g.restore();
      }
    });
  }

  // Trunk, solid core and leaf cards in one geometry, sized for scale 1 so it fills the physics canopy.
  function treeGeometry(kind) {
    const t = C.trees.find(o => o.kind === kind), k = t.scale, rnd = seeded(kind.length * 101);
    const R = t.canopyR / k, Ry = t.canopyRy / k, Y = t.canopyY / k, tr = t.trunkR / k, pine = kind === 'pine';
    const pos = [], nor = [], uv = [], cor = [], inf = [], idx = [];
    const solid = (geo, part, place, tone, sway) => {
      const P = geo.attributes.position, N = geo.attributes.normal, at = pos.length / 3, v = new THREE.Vector3(), n = new THREE.Vector3();
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i); n.fromBufferAttribute(N, i); place(v, n); n.normalize();
        pos.push(v.x, v.y, v.z); nor.push(n.x, n.y, n.z); uv.push(0.5, 0.5); cor.push(0, 0); inf.push(sway(v), tone, part, 0);
      }
      for (let i = 0; i < geo.index.count; i++) idx.push(geo.index.getX(i) + at);
    };
    const bend = y => pine ? 0 : (kind === 'sakura' ? 0.42 : 0.2) * Math.sin(y * 0.9) * tr * 3;
    const swayAt = v => Math.pow(Math.max(0, v.y / (Y + Ry)), 1.6);
    const topY = pine ? Y : Y * 0.95;
    solid(new THREE.CylinderGeometry(tr * 0.62, tr * 1.25, topY, 9, 7), 0, v => { v.y += topY / 2; if (v.y < 0.4) { v.x *= 1.35; v.z *= 1.35; } v.x += bend(v.y); }, 0, swayAt);
    if (!pine) [[0.9, 0.7], [-0.8, 0.5], [0.15, -0.9]].forEach(([dx, dz], i) => {
      const from = Y * (0.42 + i * 0.05), len = Y * 0.42;
      solid(new THREE.CylinderGeometry(tr * 0.25, tr * 0.55, 1, 6, 1), 0, v => {
        const u = v.y + 0.5; v.x += dx * u * R * 0.55 + bend(from); v.z += dz * u * R * 0.55; v.y = from + u * len;
      }, 0, swayAt);
    });

    const card = (x, y, z, nx, ny, nz, size, tone) => {
      const at = pos.length / 3, spin = rnd() * TAU, l = Math.hypot(nx, ny, nz) || 1, sw = swayAt({ y });
      for (let i = 0; i < 4; i++) {
        const cx = i & 1 ? 1 : -1, cy = i & 2 ? 1 : -1;
        pos.push(x, y, z); nor.push(nx / l, ny / l, nz / l); uv.push(cx * 0.5 + 0.5, cy * 0.5 + 0.5); cor.push(cx * size, cy * size); inf.push(sw, tone, 2, spin);
      }
      idx.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
    };

    if (pine) {
      const tiers = 4, lo = Y - Ry * 0.86, hi = Y + Ry * 0.98;
      for (let i = 0; i < tiers; i++) {
        const u = i / tiers, y0 = lerp(lo, hi, u), y1 = lerp(lo, hi, u + 1.55 / tiers), r0 = R * lerp(1.0, 0.42, u);
        const geo = new THREE.ConeGeometry(r0 * 0.86, y1 - y0, 14, 1);
        solid(geo, 1, v => { v.y += (y0 + y1) / 2; }, -0.24, swayAt);
        for (let row = 0; row < 5; row++) {
          const f = row / 5, rr = r0 * (1 - f) * 0.9, n = Math.round(lerp(16, 6, f) * lerp(1, 0.65, u));
          for (let c = 0; c < n; c++) {
            const a = (c + rnd() * 0.6 + row * 0.5) / n * TAU, y = lerp(y0, y1, f) + rnd() * 0.15;
            card(Math.cos(a) * rr, y, Math.sin(a) * rr, Math.cos(a), 0.55, Math.sin(a), 0.66 * lerp(1.15, 0.8, u), lerp(-0.2, 0.2, f));
          }
        }
      }
      card(0, hi, 0, 0, 1, 0, 0.42, 0.1);
    } else {
      const lumps = [{ x: 0, y: Y + Ry * 0.1, z: 0, r: 0.66 }], n = kind === 'sakura' ? 6 : 5;
      for (let i = 0; i < n; i++) {
        const a = i / n * TAU + rnd() * 0.5;
        lumps.push({ x: Math.cos(a) * R * 0.56, y: Y + Ry * (-0.3 + rnd() * 0.35), z: Math.sin(a) * R * 0.56, r: 0.40 + rnd() * 0.08 });
      }
      lumps.push({ x: R * 0.16, y: Y + Ry * 0.52, z: -R * 0.1, r: 0.44 });
      const ball = new THREE.IcosahedronGeometry(1, 1);
      if (!ball.index) ball.setIndex(Array.from({ length: ball.attributes.position.count }, (_, i) => i));
      const flat = Ry / R;
      for (const l of lumps) {
        solid(ball, 1, v => { v.set(l.x + v.x * l.r * R * 0.86, l.y + v.y * l.r * R * flat * 0.86, l.z + v.z * l.r * R * 0.86); }, -0.22, swayAt);
        const count = Math.round(l.r * l.r * 78);
        for (let c = 0; c < count; c++) {
          const u = 1 - 2 * (c + 0.5) / count, a = c * 2.39996 + l.x, s = Math.sqrt(1 - u * u);
          const x = l.x + Math.cos(a) * s * l.r * R, y = l.y + u * l.r * R * flat, z = l.z + Math.sin(a) * s * l.r * R;
          if (lumps.some(o => o !== l && Math.hypot(x - o.x, (y - o.y) / flat, z - o.z) < o.r * R * 0.8)) continue;
          // Half lump, half whole-canopy normal: reads as chunky clumps, not as separate balls.
          card(x, y, z, Math.cos(a) * s * 0.6 + x / R * 0.6, u * 0.6 + (y - Y) / Ry * 0.6 + 0.1, Math.sin(a) * s * 0.6 + z / R * 0.6, 0.72 + rnd() * 0.2, 0);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setAttribute('aCorner', new THREE.Float32BufferAttribute(cor, 2));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(inf, 4)); g.setIndex(idx);
    return { g, R, Y };
  }

  const TREE_VERTEX = `
    attribute vec2 aCorner; attribute vec4 aInfo;   // aInfo: sway, tone, part (0 trunk, 1 core, 2 leaf card), spin
    uniform float uTime, uOutline, uBallOn; uniform vec2 uWind, uCanopy; uniform vec3 uBall;
    varying vec2 vUv; varying vec3 vN, vTint; varying float vTone, vPart, vFade;
    #include <fog_pars_vertex>
    void main() {
      vUv = uv; vTone = aInfo.y; vPart = aInfo.z; vTint = instanceColor;
      vec4 w = instanceMatrix * vec4(position, 1.);
      vec3 root = instanceMatrix[3].xyz; float k = length(instanceMatrix[1].xyz);
      vN = normalize(mat3(instanceMatrix) * normal);
      float ph = dot(root.xz, vec2(.13, .17)), gust = sin(uTime * 1.2 + ph) * .55 + sin(uTime * 2.3 + ph * 1.9 + position.y * .4) * .3;
      w.xz += uWind * aInfo.x * (.05 + .05 * gust) + vec2(gust, -gust) * .05 * aInfo.x;

      // Trees melt away when the camera is inside them or they hide the ball.
      vec3 mid = root + vec3(0., uCanopy.y * k, 0.) - cameraPosition, ray = uBall - cameraPosition;
      float R = uCanopy.x * k, len = max(length(ray), .01), along = dot(mid, ray) / len, off = length(mid - ray / len * along);
      float block = (1. - smoothstep(R * .9, R * 1.35, off)) * smoothstep(0., 1., along) * (1. - smoothstep(len - R, len + R * .2, along)) * uBallOn;
      vFade = max(block, 1. - smoothstep(R * .9, R + 2.5, length(mid)));
      // Trunks are thin and low, so test them against the line to the ball on the ground plan (wide enough to clear the golfer too).
      if (vPart < .5) {
        vec2 to = uBall.xz - cameraPosition.xz, at = root.xz - cameraPosition.xz; float L = max(length(to), .01), t = dot(at, to) / L;
        vFade = max(vFade, (1. - smoothstep(1.3, 1.9, length(at - to / L * t))) * step(0., t) * (1. - smoothstep(L - .4, L + .2, t)) * (1. - smoothstep(2., 5., uBall.y - root.y)) * uBallOn);
      }

      vec4 mvPosition = viewMatrix * w;
      float ink = uOutline * clamp(-mvPosition.z * .0021, .035, .42);
      float a = aInfo.w + sin(uTime * 1.9 + aInfo.w * 7.) * (.05 + .02 * length(uWind));
      vec2 c = aCorner * k; c *= 1. + ink * .9 / max(abs(c.x), .001) * step(.001, abs(c.x));
      mvPosition.xy += mat2(cos(a), sin(a), -sin(a), cos(a)) * c;
      if (vPart < .5) mvPosition.xyz += normalize((viewMatrix * vec4(vN, 0.)).xyz) * ink;
      mvPosition.xyz *= 1. + uOutline * .55 * k / length(mvPosition.xyz);
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`;
  const TREE_FRAGMENT = `
    uniform sampler2D uLeaf; uniform vec3 uShade, uMid, uLight, uInk, uTrunk, uSun; uniform float uOutline;
    varying vec2 vUv; varying vec3 vN, vTint; varying float vTone, vPart, vFade;
    #include <fog_pars_fragment>
    void main() {
      vec4 t = texture2D(uLeaf, vUv);
      float a = clamp((t.g - .42) / max(fwidth(t.g), .001) + .5, 0., 1.);
      if (vPart < 1.5) a = 1.;
      float dither = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711056, .00583715))));
      if (a < .05 || dither < vFade * .93) discard;
      float l = dot(normalize(vN), uSun) * .5 + .5 + vTone;
      vec3 c;
      if (vPart < .5) c = uTrunk * (l > .55 ? 1.15 : .7);
      else {
        if (vPart > 1.5) l += (t.r / max(t.g, .02) - .62) * .34;
        c = mix(uShade, uMid, smoothstep(.47, .52, l)); c = mix(c, uLight, smoothstep(.80, .85, l)); c *= vTint;
      }
      if (uOutline > .5) c = uInk;
      gl_FragColor = vec4(c, a);
      #include <fog_fragment>
      #include <colorspace_fragment>
    }`;

  // Extra trees outside the bounds, so the edge of the course never looks like an edge.
  function backdropTrees(keepOut) {
    const rnd = seeded(404), out = [], b = C.bounds, refs = {};
    for (const t of C.trees) refs[t.kind] = refs[t.kind] || t;
    for (let i = 0; i < 2600 && out.length < 190; i++) {
      const x = lerp(b.minX - 150, b.maxX + 60, rnd()), z = lerp(b.minZ - 60, b.maxZ + 75, rnd());
      if (x > b.minX - 2 && x < b.maxX + 2 && z > b.minZ - 2 && z < b.maxZ + 2) continue;
      const y = land(x, z);
      if (y < SEA + 4.5 || keepOut.some(k => Math.hypot(k.x - x, k.z - z) < k.r) || out.some(t => Math.hypot(t.x - x, t.z - z) < 5.5)) continue;
      const r = rnd(), kind = r < 0.3 ? 'sakura' : r < 0.62 ? 'pine' : 'round', f = refs[kind], k = 0.95 + rnd() * 0.65, u = k / f.scale;
      out.push({ x, y, z, kind, scale: k, trunkR: f.trunkR * u, canopyR: f.canopyR * u, canopyRy: f.canopyRy * u, canopyY: f.canopyY * u });
    }
    return out;
  }

  function buildTrees(all) {
    const rnd = seeded(12), col = new THREE.Color();
    for (const kind of ['round', 'sakura', 'pine']) {
      const list = all.filter(t => t.kind === kind), geo = treeGeometry(kind), look = LEAF[kind];
      const base = {
        uLeaf: { value: leafTexture(kind) }, uShade: { value: lin(look.shade) }, uMid: { value: lin(look.mid) }, uLight: { value: lin(look.light) },
        uInk: { value: lin(look.ink) }, uTrunk: { value: lin(look.trunk) }, uCanopy: { value: new THREE.Vector2(geo.R, geo.Y) }
      };
      let first = null;
      for (let outline = 0; outline < 2; outline++) {
        const m = new THREE.InstancedMesh(geo.g, shader({
          vertex: TREE_VERTEX, fragment: TREE_FRAGMENT, a2c: true, side: outline ? THREE.DoubleSide : THREE.FrontSide,
          uniforms: Object.assign({ uOutline: { value: outline } }, base)
        }), list.length);
        if (!first) {
          list.forEach((t, i) => {
            tmpQ.setFromAxisAngle(tmpA.set(0, 1, 0), rnd() * TAU);
            m.setMatrixAt(i, tmpM.compose(tmpB.set(t.x, t.y - 0.08, t.z), tmpQ, tmpC.setScalar(t.scale)));
            const v = 0.93 + rnd() * 0.12; m.setColorAt(i, col.setRGB(v * (0.97 + rnd() * 0.08), v, v * (0.95 + rnd() * 0.08)));
          });
          first = m;
        } else { m.instanceMatrix = first.instanceMatrix; m.instanceColor = first.instanceColor; }
        m.frustumCulled = false; scene.add(m);
      }
    }
  }

  // ---------------------------------------------------------------- grass, flowers, petals

  // Tufts live in a square that wraps round the camera, so density stays high for a fixed cost.
  function buildGrass() {
    const make = (size, count, geo, kindGlsl, fragment, uniforms) => {
      const rnd = seeded(count), g = new THREE.InstancedBufferGeometry();
      g.index = geo.index; for (const k in geo.attributes) g.setAttribute(k, geo.attributes[k]);
      const at = new Float32Array(count * 4);
      for (let i = 0; i < at.length; i++) at[i] = rnd();
      g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(at, 4)); g.instanceCount = count;
      const m = new THREE.Mesh(g, shader({
        side: THREE.DoubleSide, uniforms: Object.assign({ uSize: { value: size } }, uniforms),
        vertex: `attribute vec4 aSeed; attribute vec3 aBlade; varying vec3 vC; varying vec2 vQ;
          uniform float uTime, uSize, uBallOn; uniform vec2 uWind, uCenter; uniform vec3 uBall, uYellow, uPink, uCoral;
          #include <fog_pars_vertex>
          ${NOISE} ${GROUND}
          void main() {
            vec2 home = aSeed.xy * uSize, p = home + uSize * floor((uCenter - home) / uSize + .5);
            vec4 f = textureLod(uField, mapUv(p), 0.); float y = textureLod(uHeight, mapUv(p), 0.).r;
            float shade = smoothstep(.34, .52, textureLod(uDecal, shadeUv(p), 0.).r);
            float ok = step(.25, max(f.r, p.y - uStartZ)) * step(1.24, f.g) * step(1.08, f.b) * step(1.0, f.a) * step(.2, teeEdge(p));
            ok *= step(0., mapUv(p).x) * step(mapUv(p).x, 1.) * step(0., mapUv(p).y) * step(mapUv(p).y, 1.) * step(${(SEA + 2.5).toFixed(1)}, y);
            float deep = smoothstep(13., 15., f.r), s = ok * (.7 + .6 * aSeed.z);
            s *= 1. - smoothstep(.34, .49, distance(p, uCenter) / uSize);
            s *= smoothstep(.6, 1.6, distance(vec3(p.x, y, p.y), cameraPosition)) * (1. - smoothstep(12., 24., cameraPosition.y - y));
            s *= mix(1., smoothstep(.12, .8, distance(p, uBall.xz)), uBallOn);
            float a = aSeed.w * 6.283; mat2 R = mat2(cos(a), sin(a), -sin(a), cos(a));
            float gust = sin(uTime * 2.1 + p.x * .35 + p.y * .28) * .5 + .5;
            vec2 push = uWind * (.012 + .022 * gust) + vec2(.02 * sin(uTime * 1.7 + a), 0.);
            vec3 b; ${kindGlsl}
            vec3 w = vec3(p.x, y - .01, p.y) + b;
            vec4 mvPosition = viewMatrix * vec4(w, 1.);
            ${uniforms ? 'mvPosition.xy += vQ * .055 * s * (1. + .6 * aSeed.w);' : ''}
            gl_Position = projectionMatrix * mvPosition;
            #include <fog_vertex>
          }`,
        fragment
      }));
      m.frustumCulled = false; scene.add(m);
    };

    const pos = [], idx = [], rnd = seeded(3);
    for (let b = 0; b < 6; b++) {             // aBlade / position: x, z = root and lean, y = height 0..1
      const a = b / 6 * TAU + rnd() * 0.6, r = 0.05 + rnd() * 0.07, h = 0.65 + rnd() * 0.35, w = 0.022, at = pos.length / 3;
      const cx = Math.cos(a), cz = Math.sin(a), px = -cz * w, pz = cx * w;
      const row = (u, k) => { const o = r + u * u * 0.16; pos.push(cx * o - px * k, u * h, cz * o - pz * k, cx * o + px * k, u * h, cz * o + pz * k); };
      row(0, 1); row(0.55, 0.8); pos.push(cx * (r + 0.17), h, cz * (r + 0.17));
      idx.push(at, at + 1, at + 2, at + 2, at + 1, at + 3, at + 2, at + 3, at + 4);
    }
    const tuft = new THREE.BufferGeometry();
    tuft.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); tuft.setIndex(idx);
    make(66, 21000, tuft, `
      float tall = mix(.20, .36, deep) * s; b = position; b.xz = R * b.xz; b.xz *= (.7 + .5 * deep) * min(1., s * 1.5);
      b.xz += push * position.y * position.y * (.6 + .6 * deep); b.y = position.y * tall; vQ = vec2(0.);
      vec3 base = roughTone(p, f.r) * mix(1., .56, shade);
      vC = base * mix(.80, 1.28 + .2 * aSeed.z, position.y);`,
      `varying vec3 vC;
       #include <fog_pars_fragment>
       void main() { gl_FragColor = vec4(vC * 1.02, 1.);
         #include <fog_fragment>
         #include <colorspace_fragment>
       }`);

    make(80, 1500, new THREE.PlaneGeometry(2, 2), `
      s *= step(.52, vnoise(p * .11 + 40.)) * step(4., f.r); vQ = position.xy;
      b = vec3(push.x, mix(.22, .40, deep) * step(.001, s), push.y) * s;
      float pick = aSeed.z * 4.; vC = pick < 1. ? vec3(1.) : pick < 2. ? uYellow : pick < 3. ? uPink : uCoral;
      vC *= mix(1., .7, shade);`,
      `varying vec3 vC; varying vec2 vQ; uniform vec3 uYellow;
       #include <fog_pars_fragment>
       void main() {
         float r = length(vQ), a = atan(vQ.y, vQ.x), edge = .62 + .34 * abs(cos(a * 2.5));
         if (r > edge) discard;
         gl_FragColor = vec4(r < .3 ? mix(uYellow, vec3(1., .55, .1), .35) : vC, 1.);
         #include <fog_fragment>
         #include <colorspace_fragment>
       }`.replace('uniform vec3 uYellow;', 'uniform vec3 uYellow, uPink, uCoral;'),
      { uYellow: { value: lin(COL.yellow) }, uPink: { value: lin(COL.pink) }, uCoral: { value: lin('#ff8fa0') } });
  }

  function buildPetals(trees) {
    const rnd = seeded(8), org = [], sd = [];
    for (const t of trees) {
      if (t.kind !== 'sakura') continue;
      for (let i = 0; i < 16; i++) {
        const a = rnd() * TAU, r = Math.sqrt(rnd()) * t.canopyR;
        org.push(t.x + Math.cos(a) * r, t.y, t.z + Math.sin(a) * r, t.canopyY - t.canopyRy * 0.3); sd.push(rnd(), rnd(), rnd(), 0);
      }
    }
    for (let i = 0; i < 170; i++) { org.push(rnd(), rnd(), rnd(), 0); sd.push(rnd(), rnd(), rnd(), 1); } // a few always near the camera
    const m = new THREE.Mesh(quadInstances({ aFrom: [org, 4], aSeed: [sd, 4] }), shader({
      side: THREE.DoubleSide, uniforms: { uPink: { value: lin('#ffc4dc') } },
      vertex: `attribute vec4 aFrom, aSeed; uniform float uTime; uniform vec2 uWind, uDrift; varying vec2 vQ; varying float vL;
        #include <fog_pars_vertex>
        void main() {
          float life = 7. + aSeed.x * 6., t = fract(uTime / life + aSeed.y), size = .075 + .05 * aSeed.z; vec3 w;
          vec2 flut = vec2(sin(uTime * 1.6 + aSeed.x * 40.), cos(uTime * 1.3 + aSeed.y * 40.));
          if (aSeed.w < .5) {
            w = aFrom.xyz + vec3(0., aFrom.w * (1. - t) + .05, 0.);
            w.xz += uWind * t * life * .42 + flut * .5; size *= smoothstep(0., .06, t) * (1. - smoothstep(.94, 1., t)) * 1.25;
          } else {
            vec3 box = vec3(34., 9., 34.), c = cameraPosition + vec3(0., 1., 0.);
            vec3 q = aFrom.xyz * box + vec3(uDrift.x * .5 + flut.x * .4, -uTime * .55, uDrift.y * .5 + flut.y * .4);
            w = q + box * floor((c - q) / box + .5);
            size *= .8 * smoothstep(1.5, 4., distance(w, cameraPosition));
          }
          float a = uTime * (1. + aSeed.z * 2.) + aSeed.x * 6.28, b = uTime * 1.7 + aSeed.y * 6.28;
          vec3 X = vec3(cos(a), sin(b) * .5, sin(a)), Y = normalize(cross(X, vec3(sin(b), .6, cos(b))));
          w += (X * position.x + Y * position.y) * size * 2.; vQ = position.xy * 2.; vL = .9 + .12 * X.y;
          vec4 mvPosition = viewMatrix * vec4(w, 1.); gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragment: `varying vec2 vQ; varying float vL; uniform vec3 uPink;
        #include <fog_pars_fragment>
        void main() {
          float r = length(vQ * vec2(1.5, 1.)); if (r > 1. || (vQ.y > .72 && abs(vQ.x) < (vQ.y - .72) * .9)) discard;
          gl_FragColor = vec4(uPink * vL * mix(1.08, .9, smoothstep(.2, -1., vQ.y)), 1.);
          #include <fog_fragment>
          #include <colorspace_fragment>
        }`
    }));
    m.frustumCulled = false; scene.add(m);
  }

  // ---------------------------------------------------------------- things on the course

  const SHACK = { x: 9, z: 25, rot: Math.PI + 0.25, w: 9, d: 6, h: 5 };
  const SIGN = { x: -6.1, z: -8.6, rot: 0.38 };
  const LIGHTHOUSE = { x: 158, z: -372 };
  const FONT = "Fredoka, 'Arial Rounded MT Bold', 'Trebuchet MS', sans-serif";
  let duck, duckAt;

  function bikkie(k, x, y, z, r, rot) {        // a standing biscuit with chocolate chips
    const g = new THREE.CylinderGeometry(1, 1, 0.26, 26), rnd = seeded(6);
    const c = Math.cos(rot), s = Math.sin(rot);
    k.add(g, '#eeb05a', [x, y, z], [Math.PI / 2, 0, -rot, 'YXZ'], r, (a, b, d, col) => { if (Math.hypot((a - x) * c - (d - z) * s, b - y) > r * 0.93) col.set('#d48a3a'); });
    for (let i = 0; i < 9; i++) {
      const a = i * 2.4, q = Math.sqrt((i + 0.4) / 9) * r * 0.8, f = i % 2 ? 1 : -1;
      for (const side of [1, -1]) {
        const lx = Math.cos(a) * q * f, lz = side * r * 0.13;
        k.add(new THREE.IcosahedronGeometry(1, 1), '#6b3a1e', [x + lx * c + lz * s, y + Math.sin(a) * q, z - lx * s + lz * c], [0, rot, 0], [r * (0.1 + rnd() * 0.05), r * 0.12, r * 0.06]);
      }
    }
  }

  function buildProps() {
    const box = new THREE.BoxGeometry(1, 1, 1), cyl = new THREE.CylinderGeometry(1, 1, 1, 14), ico = new THREE.IcosahedronGeometry(1, 2);
    const ty = C.heightAt(C.tee.x, C.tee.z);

    // Tee markers and sign.
    const t = kit();
    for (const sx of [-1, 1]) {
      const x = C.tee.x + sx * 2.7, z = C.tee.z - 0.5;
      t.add(cyl, COL.white, [x, ty + 0.05, z], [0, 0, 0], [0.07, 0.12, 0.07]);
      bikkie(t, x, ty + 0.24, z, 0.17, 0);
    }
    const sy = C.heightAt(SIGN.x, SIGN.z), cr = Math.cos(SIGN.rot), sr = Math.sin(SIGN.rot);
    const at = (lx, ly, lz) => [SIGN.x + lx * cr + lz * sr, sy + ly, SIGN.z - lx * sr + lz * cr], turn = [0, SIGN.rot, 0];
    for (const s of [-1, 1]) t.add(cyl, '#b9783f', at(s * 0.95, 0.75, -0.06), turn, [0.07, 1.9, 0.07]);
    t.add(box, '#d9954e', at(0, 1.35, 0), turn, [2.5, 1.5, 0.1]);
    t.add(box, '#a8683a', at(0, 2.14, 0), turn, [2.7, 0.12, 0.2]); t.add(box, '#a8683a', at(0, 0.58, 0), turn, [2.7, 0.12, 0.2]);
    const top = at(1.02, 2.42, 0); bikkie(t, top[0], top[1], top[2], 0.36, SIGN.rot);
    prop(t);

    const face = canvas(1024, 600, () => {}, { colorSpace: THREE.SRGBColorSpace });
    const paint = () => {
      const g = face.image.getContext('2d'), far = Math.round(Math.hypot(C.pin.x - C.tee.x, C.pin.z - C.tee.z));
      g.fillStyle = '#fff6dc'; g.fillRect(0, 0, 1024, 600);
      g.fillStyle = COL.coral; g.fillRect(0, 0, 1024, 150);
      g.fillStyle = COL.yellow; g.fillRect(0, 150, 1024, 16);
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fff'; g.font = `700 96px ${FONT}`;
      g.fillText(`HOLE ${C.number}`, 512, 82);
      g.fillStyle = COL.ink; g.font = `700 150px ${FONT}`; g.fillText(C.name, 512, 300, 940);
      g.font = `700 92px ${FONT}`; g.fillStyle = COL.coral; g.fillText(`PAR ${C.par}`, 300, 480);
      g.fillStyle = '#1f9fe0'; g.fillText(`${far} m`, 720, 480);
      face.needsUpdate = true;
    };
    paint();
    if (document.fonts && document.fonts.load) document.fonts.load(`700 96px Fredoka`).then(paint, () => {});
    const board = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.35), new THREE.MeshToonMaterial({ map: face, gradientMap: toonRamp }));
    board.position.fromArray(at(0, 1.36, 0.06)); board.rotation.y = SIGN.rot; board.receiveShadow = true; scene.add(board);

    // Beach shack.
    const h = kit(), wood = '#d9a066', stilts = '#9c6a44';
    h.add(box, wood, [0, 0.35, 0.8], [0, 0, 0], [9, 0.3, 6.6]);
    for (const x of [-4.2, 0, 4.2]) for (const z of [-2, 3.8]) h.add(cyl, stilts, [x, -0.6, z], [0, 0, 0], [0.16, 2.2, 0.16]);
    h.add(box, '#fff3d6', [0, 1.9, -0.7], [0, 0, 0], [7.6, 2.9, 3.4]);
    h.add(box, '#4fd0d8', [0, 0.95, -0.7], [0, 0, 0], [7.7, 0.9, 3.5]);
    h.add(box, COL.ink, [0.9, 2.15, 1.02], [0, 0, 0], [4.2, 1.1, 0.06]);              // serving hatch
    h.add(box, '#b9783f', [0.9, 1.55, 1.25], [0, 0, 0], [4.6, 0.12, 0.6]);            // counter
    h.add(box, COL.coral, [-2.7, 1.6, 1.03], [0, 0, 0], [1.15, 2.2, 0.08]);           // door
    h.add(ico, COL.yellow, [-2.3, 1.6, 1.12], [0, 0, 0], 0.08);
    for (let i = 0; i < 9; i++) h.add(box, i % 2 ? COL.white : COL.coral, [-1.45 + i * 0.58, 2.86, 1.72], [0.42, 0, 0], [0.58, 0.07, 1.5]);
    for (const s of [-1, 1]) h.add(box, '#ffb54d', [0, 4.0, -0.7 + s * 1.12], [s * 0.62, 0, 0], [8.8, 0.24, 2.9]);
    h.add(cyl, '#e8913a', [0, 4.86, -0.7], [0, 0, Math.PI / 2], [0.2, 9, 0.2]);
    for (const [x, c] of [[-4.1, '#ff8fb8'], [4.25, '#59d3ff']]) h.add(ico, c, [x, 1.75, 1.35], [0.12, 0, 0.08], [0.34, 1.45, 0.09]); // surfboards
    for (const x of [1.2, 2.6]) { h.add(cyl, COL.coral, [x, 0.95, 2.6], [0, 0, 0], [0.24, 0.1, 0.24]); h.add(cyl, '#ffffff', [x, 0.7, 2.6], [0, 0, 0], [0.05, 0.5, 0.05]); }
    bikkie(h, -2.4, 5.75, -0.7, 0.95, 0);
    for (let i = 0; i < 15; i++) {                                                     // bunting
      const u = i / 14 * 2 - 1;
      h.add(new THREE.ConeGeometry(0.17, 0.34, 3), [COL.coral, COL.yellow, '#59d3ff', '#7fdc5c'][i % 4], [u * 4.3, 3.25 - (1 - u * u) * 0.45, 3.9], [Math.PI, 0, 0], [1, 1, 0.25]);
    }
    for (const s of [-1, 1]) h.add(cyl, stilts, [s * 4.35, 1.9, 3.9], [0, 0, 0], [0.08, 3, 0.08]);
    const shack = prop(h, { cast: false });
    shack.position.set(SHACK.x, C.heightAt(SHACK.x, SHACK.z) + 0.5, SHACK.z); shack.rotation.y = SHACK.rot;

    // Lighthouse on the headland behind the green.
    const l = kit(), ly = land(LIGHTHOUSE.x, LIGHTHOUSE.z) - 1;
    for (let i = 0; i < 6; i++) { const r0 = lerp(3.1, 1.9, i / 6), r1 = lerp(3.1, 1.9, (i + 1) / 6); l.add(new THREE.CylinderGeometry(r1, r0, 3.4, 20), i % 2 ? COL.white : COL.coral, [0, 1.7 + i * 3.4, 0]); }
    l.add(cyl, COL.ink, [0, 20.7, 0], [0, 0, 0], [2.7, 0.5, 2.7]); l.add(cyl, '#fff2a8', [0, 22, 0], [0, 0, 0], [1.4, 2.4, 1.4]);
    l.add(new THREE.ConeGeometry(2.1, 1.9, 20), COL.coral, [0, 24.1, 0]); l.add(ico, COL.yellow, [0, 25.2, 0], [0, 0, 0], 0.35);
    prop(l, { cast: false }).position.set(LIGHTHOUSE.x, ly, LIGHTHOUSE.z);

    // White out-of-bounds stakes.
    const s = kit(), b = C.bounds, stake = (x, z) => {
      const y = C.heightAt(x, z);
      s.add(cyl, COL.white, [x, y + 0.45, z], [0, 0, 0], [0.07, 1, 0.07]); s.add(cyl, COL.coral, [x, y + 0.9, z], [0, 0, 0], [0.075, 0.18, 0.075]);
    };
    for (let z = b.minZ; z <= b.maxZ; z += 20.6) { stake(b.minX, z); stake(b.maxX, z); }
    for (let x = b.minX + 20; x < b.maxX - 5; x += 20) { stake(x, b.minZ); if (Math.abs(x) > 25) stake(x, b.maxZ); }
    prop(s, { cast: false, ink: 'thin' });

    // A very large rubber duck, because it's a holiday course.
    const d = kit(), Y = '#ffd632';
    d.add(ico, Y, [0, 0.75, 0], [0, 0, 0], [1.75, 1.15, 1.35]); d.add(ico, Y, [-1.55, 1.3, 0], [0, 0, 0.7], [0.8, 0.42, 0.7]);
    d.add(new THREE.IcosahedronGeometry(1, 3), Y, [1.0, 2.25, 0], [0, 0, 0], 0.98);
    d.add(ico, '#ff8a2b', [1.98, 2.1, 0], [0, 0, 0], [0.5, 0.17, 0.42]);
    for (const z of [-1, 1]) {
      d.add(ico, Y, [-0.25, 0.95, z * 1.2], [0, z * 0.2, 0.15], [0.95, 0.55, 0.28]);
      d.add(ico, COL.ink, [1.65, 2.55, z * 0.6], [0, 0, 0], [0.16, 0.22, 0.13]); d.add(ico, COL.white, [1.76, 2.64, z * 0.66], [0, 0, 0], 0.06);
      d.add(ico, '#ff9d7a', [1.55, 2.1, z * 0.78], [0, 0, 0], [0.18, 0.12, 0.08]);
    }
    duckAt = { x: C.lake.x + C.lake.rx * 0.45, z: C.lake.z + C.lake.rz * 0.2 }; // right of the line to the pin
    duck = prop(d, { cast: false, receive: false });
  }

  // ---------------------------------------------------------------- flag and cup

  let pinY, flag, flagCloth, flagUp = 0, flagRaised = false, cupDisc, cupPulse, cupMarker, flagYaw = 0;

  function buildPin() {
    pinY = C.heightAt(C.pin.x, C.pin.z);
    const n = C.normalAt(C.pin.x, C.pin.z), r = C.cupRadius;
    const lay = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(n.x, n.y, n.z));

    // The cup is a real hole: the ground shader leaves a gap and this lines it.
    const wall = new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.17, 32, 1, true), c = new Float32Array(wall.attributes.position.count * 3);
    for (let i = 0; i < c.length / 3; i++) { const t = lin(wall.attributes.position.getY(i) > 0 ? '#5b6b8c' : '#0d1730'); c.set([t.r, t.g, t.b], i * 3); }
    wall.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const inner = new THREE.Mesh(wall, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    inner.position.set(C.pin.x, pinY - 0.085, C.pin.z);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(r * 1.02, 24), new THREE.MeshBasicMaterial({ color: '#0d1730' }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(C.pin.x, pinY - 0.168, C.pin.z);
    scene.add(inner, floor);

    // White rim. Far away the whole cup is drawn bigger as a flat disc, so you can still find it.
    const disc = (order, frag, uniforms) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader({
        transparent: true, uniforms,
        vertex: `varying vec2 vQ;
          #include <fog_pars_vertex>
          void main() { vQ = position.xy; vec4 mvPosition = modelViewMatrix * vec4(position, 1.); mvPosition.xyz *= 1. - .004 - .02 / length(mvPosition.xyz);
            gl_Position = projectionMatrix * mvPosition;
            #include <fog_vertex>
          }`,
        fragment: `varying vec2 vQ; uniform float uTime, uGrow, uOn; uniform vec3 uInk;
          #include <fog_pars_fragment>
          void main() { float d = length(vQ), e = fwidth(d) + .001; ${frag}
            #include <fog_fragment>
            #include <colorspace_fragment>
          }`
      }));
      m.quaternion.copy(lay); m.position.set(C.pin.x + n.x * 0.004, pinY + 0.004, C.pin.z + n.z * 0.004); m.renderOrder = order; scene.add(m);
      return m;
    };
    const marker = kit();
    marker.add(new THREE.ConeGeometry(0.085, 0.17, 4), COL.coral, [0, 0, 0], [Math.PI, 0, 0]);
    marker.add(new THREE.IcosahedronGeometry(0.05, 2), COL.white, [0, 0.15, 0]);
    cupMarker = prop(marker, { cast: false, receive: false });
    const ink = { value: lin('#0d1730') };
    cupDisc = disc(4, `float hole = 1. - smoothstep(.72 - e, .72 + e, d);
      float a = (1. - smoothstep(1. - e * 1.5, 1., d)) * mix(1., step(1.02, uGrow), step(d, .69));
      if (a < .01) discard; gl_FragColor = vec4(mix(vec3(1.), uInk, hole), a);`, { uInk: ink, uGrow: { value: 1 }, uOn: { value: 1 } });
    cupPulse = disc(4, `float t = fract(uTime * .7), r = mix(.35, .95, t);
      float a = (1. - smoothstep(.05, .05 + e, abs(d - r))) * (1. - t) * uOn; if (a < .01) discard; gl_FragColor = vec4(1., 1., 1., a);`,
      { uInk: ink, uGrow: { value: 1 }, uOn: { value: 0 } });

    // Stick and cloth. Local +x is downwind.
    const k = kit(), cyl = new THREE.CylinderGeometry(1, 1, 1, 10);
    k.add(cyl, COL.white, [0, 1.5, 0], [0, 0, 0], [0.036, 3.2, 0.036], (x, y, z, col) => { if (y < 0.1) col.set('#d8e6f2'); });
    k.add(new THREE.IcosahedronGeometry(1, 2), COL.yellow, [0, 3.14, 0], [0, 0, 0], 0.075);
    flag = prop(k, { ink: 'thin' });
    const art = canvas(512, 320, (g, w, h) => {
      g.fillStyle = COL.coral; g.fillRect(0, 0, w, h);
      const dot = (x, y, r, c) => { g.fillStyle = c; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
      dot(236, 160, 122, '#fff'); dot(236, 160, 106, '#d98f3c'); dot(236, 156, 97, '#f4bd66');   // a bikkie: reads the same from both sides
      for (const [x, y] of [[0, -50], [48, -14], [28, 46], [-34, 40], [-52, -12], [-2, 2]]) dot(236 + x, 158 + y, 16, '#6b3a1e');
      g.strokeStyle = COL.ink; g.lineWidth = 16; g.strokeRect(0, 0, w, h);
    }, { colorSpace: THREE.SRGBColorSpace });
    const cloth = new THREE.PlaneGeometry(1, 1, 22, 6); cloth.translate(0.5, -0.5, 0);
    flagCloth = new THREE.Mesh(cloth, shader({
      side: THREE.DoubleSide, uniforms: { uArt: { value: art }, uBlow: { value: 0.5 }, uPhase: { value: 0 } },
      vertex: `varying vec2 vUv; varying float vL; uniform float uBlow, uPhase;
        #include <fog_pars_vertex>
        void main() {
          vUv = uv; float u = position.x, droop = mix(1.15, .04, uBlow), L = 1.7;
          float ph = u * 6.5 - uPhase + position.y * .8, amp = mix(.05, .13, uBlow) * smoothstep(0., .35, u);
          vec3 p = vec3(cos(droop) * u * L, 3.0 - sin(droop) * u * L + position.y * 1.08, sin(ph) * amp);
          p.y += sin(ph * .7) * .03 * u; vL = cos(ph);
          vec4 mvPosition = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragment: `uniform sampler2D uArt; varying vec2 vUv; varying float vL;
        #include <fog_pars_fragment>
        void main() { gl_FragColor = vec4(texture2D(uArt, vUv).rgb * mix(.8, 1.05, smoothstep(-.35, -.15, vL)), 1.);
          #include <fog_fragment>
          #include <colorspace_fragment>
        }`
    }));
    flag.add(flagCloth);
  }

  function updateFlag(dt) {
    const speed = Math.hypot(wind.x, wind.z);
    if (speed > 0.05) {
      const want = Math.atan2(-wind.z, wind.x); let d = want - flagYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d)); flagYaw += d * Math.min(1, dt * 3);
    }
    flag.rotation.y = flagYaw + Math.sin(clock * 1.3) * 0.06;
    flagCloth.material.uniforms.uBlow.value = smooth(-0.5, 4.5, speed) * 0.92 + 0.05 + Math.sin(clock * 2.1) * 0.03;
    flagCloth.material.uniforms.uPhase.value += dt * (3 + speed * 1.5);
    flagUp = clamp(flagUp + (flagRaised ? dt : -dt) / 0.55, 0, 1);
    cupPulse.material.uniforms.uOn.value = flagUp;
  }

  function placeFlag() {                       // depends on the camera, so runs just before drawing
    const dist = camera.position.distanceTo(tmpA.set(C.pin.x, pinY, C.pin.z));
    const u = flagUp * flagUp * (3 - 2 * flagUp), s = clamp(dist / 48, 1, 4.2);
    flag.visible = u < 0.999;
    flag.position.set(C.pin.x, pinY + u * 3.2, C.pin.z); flag.scale.setScalar(s * Math.max(0.001, 1 - u * u));
    const grow = clamp(dist / 6, 1, 7);
    cupDisc.scale.setScalar(C.cupRadius * 1.42 * grow); cupDisc.material.uniforms.uGrow.value = grow;
    cupPulse.scale.setScalar(0.42 * clamp(dist / 6, 1, 6));
    // With the flag out, a small bobbing arrow shows where the hole is.
    const m = clamp(dist / 8, 0.8, 4) * u;
    cupMarker.visible = u > 0.01; cupMarker.scale.setScalar(Math.max(0.001, m)); cupMarker.rotation.y = clock * 1.6;
    cupMarker.position.set(C.pin.x, pinY + (0.32 + Math.abs(Math.sin(clock * 2.6)) * 0.12) * m, C.pin.z);
  }

  // ---------------------------------------------------------------- ball

  let ballGroup, ballMesh, ballShadow, ballR = 0;

  function buildBall() {
    const skin = canvas(256, 128, (g, w, h) => {
      g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#e3ebf6'; for (let y = 0; y < 9; y++) for (let x = 0; x < 18; x++) { g.beginPath(); g.arc((x + (y % 2) / 2 + 0.25) * w / 18, (y + 0.5) * h / 9, 3.6, 0, TAU); g.fill(); }
      g.fillStyle = COL.coral; g.fillRect(0, h * 0.47, w * 0.32, h * 0.06);
    }, { colorSpace: THREE.SRGBColorSpace });
    const geo = new THREE.SphereGeometry(1, 28, 18);
    ballMesh = new THREE.Mesh(geo, new THREE.MeshToonMaterial({ map: skin, gradientMap: toonRamp, emissive: '#ffffff', emissiveMap: skin, emissiveIntensity: 0.5 }));
    const rim = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: COL.ink, side: THREE.BackSide })); rim.scale.setScalar(1.17);
    ballGroup = new THREE.Group(); ballGroup.add(ballMesh, rim); ballGroup.visible = false; scene.add(ballGroup);
    ballShadow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader({
      transparent: true, uniforms: { uAlpha: { value: 0.5 }, uInk: { value: lin(COL.ink) } },
      vertex: `varying vec2 vQ;
        void main() { vQ = position.xy; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= 1. - .004 - .03 / length(v.xyz); gl_Position = projectionMatrix * v; }`,
      fragment: `varying vec2 vQ; uniform float uAlpha; uniform vec3 uInk;
        void main() { float a = (1. - smoothstep(.72, 1., length(vQ))) * uAlpha; if (a < .01) discard; gl_FragColor = vec4(uInk, a);
          #include <colorspace_fragment>
        }`, fog: false
    }));
    ballShadow.visible = false; ballShadow.renderOrder = 3; scene.add(ballShadow);
  }

  function setBall(x, y, z, visible) {
    const dx = x - ball.x, dz = z - ball.z, d = Math.hypot(dx, dz);
    if (d > 1e-5 && d < 5 && ballR > 0) {      // roll it about the axis across its path
      tmpQ.setFromAxisAngle(tmpA.set(dz / d, 0, -dx / d), Math.min(0.7, d / ballR)); ballMesh.quaternion.premultiply(tmpQ);
    }
    ball.x = x; ball.y = y; ball.z = z; ball.visible = visible !== false;
    U.uBall.value.set(x, y, z); U.uBallOn.value = ball.visible ? 1 : 0;
  }

  function placeBall() {
    ballGroup.visible = ballShadow.visible = ball.visible;
    if (!ball.visible) return;
    const r0 = C.ballRadius, ground = C.heightAt(ball.x, ball.z), base = Math.max(ground, ground < C.waterLevel ? C.waterLevel : ground);
    const dist = camera.position.distanceTo(tmpA.set(ball.x, ball.y, ball.z));
    ballR = Math.max(r0, dist * 0.0046);
    const up = ball.y - ground, lift = (ballR - r0) * clamp(up / r0, 0, 1);     // stays on the grass when enlarged, drops into the cup
    ballGroup.position.set(ball.x, ball.y + lift, ball.z); ballGroup.scale.setScalar(ballR);
    const air = Math.max(0, ball.y - r0 - base);
    ballShadow.visible = up > -r0 * 0.5;
    const n = C.normalAt(ball.x, ball.z);
    if (base > ground) tmpB.set(0, 1, 0); else tmpB.set(n.x, n.y, n.z);
    ballShadow.quaternion.setFromUnitVectors(tmpC.set(0, 0, 1), tmpB);
    ballShadow.position.set(ball.x, base + 0.006, ball.z);
    ballShadow.scale.setScalar(ballR * (1.35 + Math.min(1.6, air * 0.05)));
    ballShadow.material.uniforms.uAlpha.value = 0.55 - 0.3 * smooth(0, 25, air);
  }

  // ---------------------------------------------------------------- aim arc and landing ring

  const ARC_MAX = 4000, DOTS = 54, RING = 72, RINGS = 5;
  const arc = { n: 0, len: 0, p: new Float32Array(ARC_MAX * 3), s: new Float32Array(ARC_MAX) };
  let arcMesh, arcAt, ringMeshes = [], ringPos, beam;

  function buildAim() {
    arcAt = new Float32Array(DOTS * 4);
    const g = quadInstances({ aDot: [arcAt, 4] }, true);
    arcMesh = new THREE.Mesh(g, shader({
      transparent: true, fog: false, uniforms: { uInk: { value: lin(COL.ink) }, uHot: { value: lin(COL.yellow) } },
      vertex: `attribute vec4 aDot; varying vec2 vQ; varying float vU;
        void main() { vQ = position.xy * 2.; vU = aDot.w; vec4 v = viewMatrix * vec4(aDot.xyz, 1.); float d = length(v.xyz);
          float r = clamp(d * .0062, .02, 2.4) * smoothstep(0., .04, vU) * (1.1 - .3 * vU);
          v.xy += vQ * r; v.xyz *= 1. - min(.02, .12 / d); gl_Position = projectionMatrix * v; }`,
      fragment: `varying vec2 vQ; varying float vU; uniform vec3 uInk, uHot;
        void main() { float d = length(vQ), e = fwidth(d); float a = 1. - smoothstep(1. - e * 1.5, 1., d); if (a < .01) discard;
          vec3 c = mix(vec3(1.), uHot, smoothstep(.55, 1., vU)); gl_FragColor = vec4(mix(c, uInk, smoothstep(.70 - e, .70 + e, d)), a * .95);
          #include <colorspace_fragment>
        }`
    }));
    arcMesh.frustumCulled = false; arcMesh.visible = false; arcMesh.renderOrder = 6; scene.add(arcMesh);

    // Landing ring: a disc of draped rings. Drawn twice, faintly where hills or trees hide it.
    const n = (RING + 1) * RINGS, uv = new Float32Array(n * 2), idx = [];
    ringPos = new Float32Array(n * 3);
    for (let j = 0; j < RINGS; j++) for (let i = 0; i <= RING; i++) {
      const k = j * (RING + 1) + i; uv[k * 2] = i / RING; uv[k * 2 + 1] = j / (RINGS - 1);
      if (j < RINGS - 1 && i < RING) idx.push(k, k + 1, k + RING + 1, k + 1, k + RING + 2, k + RING + 1);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(ringPos, 3).setUsage(THREE.DynamicDrawUsage));
    rg.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); rg.setIndex(idx);
    for (const hidden of [0, 1]) {
      const m = new THREE.Mesh(rg, shader({
        transparent: true, fog: false, side: THREE.DoubleSide, uniforms: { uHot: { value: lin(COL.yellow) }, uSoft: { value: hidden ? 0.3 : 1 } },
        vertex: 'varying vec2 vUv; void main() { vUv = uv; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= .996; gl_Position = projectionMatrix * v; }',
        fragment: `varying vec2 vUv; uniform float uTime, uSoft; uniform vec3 uHot;
          void main() {
            float r = vUv.y, e = fwidth(r) + .002;
            float lip = 1. - clamp(e * 2.2, .14, .5), rim = smoothstep(lip - e, lip + e, r), dash = step(.32, fract(vUv.x * 14. + uTime * .35));
            float ping = fract(uTime * .8), wave = (1. - smoothstep(.02, .07 + e, abs(r - ping * .84))) * (1. - ping);
            float dot3 = 1. - smoothstep(.09 - e, .09 + e, r);
            float a = max(max(rim * mix(.45, 1., dash), .16 + .2 * r * r), max(wave * .7, dot3)) * uSoft;
            gl_FragColor = vec4(mix(vec3(1.), uHot, rim * dash + .35), a);
            #include <colorspace_fragment>
          }`
      }));
      if (hidden) m.material.depthFunc = THREE.GreaterDepth;
      m.frustumCulled = false; m.visible = false; m.renderOrder = 4 + hidden; scene.add(m); ringMeshes.push(m);
    }
    const bg = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true); bg.translate(0, 0.5, 0);
    beam = new THREE.Mesh(bg, shader({
      transparent: true, fog: false, side: THREE.DoubleSide, uniforms: { uHot: { value: lin(COL.yellow) } },
      vertex: 'varying float vH; void main() { vH = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragment: `varying float vH; uniform vec3 uHot; uniform float uTime;
        void main() { float a = pow(1. - vH, 1.5) * (.62 + .10 * sin(uTime * 3.)); gl_FragColor = vec4(mix(vec3(1.), uHot, .75), a);
          #include <colorspace_fragment>
        }`
    }));
    beam.visible = false; beam.renderOrder = 5; scene.add(beam);
  }

  // Playing surface including the lake, for draping things.
  function topAt(x, z) { const h = C.heightAt(x, z); return h < C.waterLevel ? C.waterLevel : h; }

  function setAim(points, landing) {
    arc.n = 0;
    if (points && points.length > 1) {
      const step = Math.max(1, Math.ceil(points.length / ARC_MAX));
      let len = 0, n = 0;
      for (let i = 0; i < points.length; i += step, n++) {
        const p = points[i], o = n * 3;
        arc.p[o] = p.x; arc.p[o + 1] = p.y; arc.p[o + 2] = p.z;
        if (n) len += Math.hypot(arc.p[o] - arc.p[o - 3], arc.p[o + 1] - arc.p[o - 2], arc.p[o + 2] - arc.p[o - 1]);
        arc.s[n] = len;
      }
      arc.n = n; arc.len = len;
    }
    arcMesh.visible = arc.n > 1 && arc.len > 0.05;

    const on = !!landing;
    ringMeshes[0].visible = ringMeshes[1].visible = beam.visible = on;
    if (!on) return;
    const R = landing.r || 4;
    for (let j = 0, o = 0; j < RINGS; j++) for (let i = 0; i <= RING; i++, o += 3) {
      const a = i / RING * TAU, r = R * j / (RINGS - 1), x = landing.x + Math.cos(a) * r, z = landing.z + Math.sin(a) * r;
      ringPos[o] = x; ringPos[o + 1] = topAt(x, z) + 0.05; ringPos[o + 2] = z;
    }
    ringMeshes[0].geometry.attributes.position.needsUpdate = true;
    beam.position.set(landing.x, topAt(landing.x, landing.z), landing.z);
    beam.userData.r = R;
  }

  function placeAim() {
    if (arcMesh.visible) {
      // Dots march along the arc; spacing opens up with distance so far dots don't merge into a line.
      const flow = (clock * 0.9) % 1;
      let seg = 0;
      for (let i = 0; i < DOTS; i++) {
        const u = (i + flow) / DOTS, s = Math.pow(u, 1.35) * arc.len, o = i * 4;
        while (seg < arc.n - 2 && arc.s[seg + 1] < s) seg++;
        const t = clamp((s - arc.s[seg]) / Math.max(1e-6, arc.s[seg + 1] - arc.s[seg]), 0, 1), a = seg * 3;
        arcAt[o] = lerp(arc.p[a], arc.p[a + 3], t); arcAt[o + 1] = lerp(arc.p[a + 1], arc.p[a + 4], t); arcAt[o + 2] = lerp(arc.p[a + 2], arc.p[a + 5], t); arcAt[o + 3] = u;
      }
      arcMesh.geometry.attributes.aDot.needsUpdate = true;
    }
    if (beam.visible) {
      const d = camera.position.distanceTo(beam.position);
      beam.scale.set(beam.userData.r * 0.09 + d * 0.0022, clamp(d * 0.075, 1.2, 18), beam.userData.r * 0.09 + d * 0.0022);
    }
  }

  // ---------------------------------------------------------------- putting grid

  const GX = 33, GZ = 97, BEADS = 460;
  const grid = { on: false, key: '', w: 1, l: 1, back: 0, ox: 0, oz: 0, ux: 0, uz: 0, h: new Float32Array(GX * GZ), sx: new Float32Array(GX * GZ), sz: new Float32Array(GX * GZ) };
  const bead = { u: new Float32Array(BEADS), v: new Float32Array(BEADS), age: new Float32Array(BEADS), life: new Float32Array(BEADS) };
  let gridMesh, beadMesh, beadPos, beadDir;
  const RAMP = `vec3 ramp(float s) { // calm blue, through gold, to hot coral
      vec3 c = mix(uCalm, uMid2, smoothstep(.006, .026, s)); return mix(c, uHot, smoothstep(.026, .046, s)); }`;

  function buildPuttGrid() {
    const n = GX * GZ, idx = [];
    for (let j = 0; j < GZ - 1; j++) for (let i = 0; i < GX - 1; i++) { const a = j * GX + i, b = a + GX; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    const g = new THREE.BufferGeometry(), dyn = (k, s) => g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(n * s), s).setUsage(THREE.DynamicDrawUsage));
    dyn('position', 3); dyn('aAt', 2); dyn('aSlope', 1); g.setIndex(idx);
    const ramp = { uCalm: { value: lin('#38b8ff') }, uMid2: { value: lin(COL.yellow) }, uHot: { value: lin('#ff3d5e') } };
    gridMesh = new THREE.Mesh(g, shader({
      transparent: true, fog: false, side: THREE.DoubleSide,
      uniforms: Object.assign({ uCell2: { value: 1 }, uHalf: { value: new THREE.Vector3() }, uInk: { value: lin('#137a3c') }, uPin: { value: new THREE.Vector2(C.pin.x, C.pin.z) } }, ramp),
      vertex: `attribute vec2 aAt; attribute float aSlope; varying vec2 vAt, vW; varying float vS;
        void main() { vAt = aAt; vS = aSlope; vW = position.xz; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= 1. - .003 - .004 / length(v.xyz); gl_Position = projectionMatrix * v; }`,
      fragment: `varying vec2 vAt, vW; varying float vS; uniform float uCell2, uTime; uniform vec3 uHalf; uniform vec2 uPin;
        uniform vec3 uCalm, uMid2, uHot, uInk; ${RAMP}
        void main() {
          vec2 q = vAt / uCell2, f = abs(fract(q + .5) - .5) * uCell2, e = fwidth(vAt);
          vec2 l = 1. - smoothstep(vec2(.014) + e * .5, vec2(.014) + e * 1.5, f);
          vec2 edge = min(vec2(uHalf.x) - abs(vAt.x), vec2(vAt.y + uHalf.y, uHalf.z - vAt.y));
          float fade = smoothstep(0., uHalf.x * .35, edge.x) * smoothstep(0., .9, min(edge.x, edge.y));
          float line = max(l.x, l.y), a = mix(.34, .95, line) * fade * step(.158, distance(vW, uPin));
          gl_FragColor = vec4(mix(uInk, ramp(vS), line), a);
          #include <colorspace_fragment>
        }`
    }));
    gridMesh.frustumCulled = false; gridMesh.visible = false; gridMesh.renderOrder = 2; scene.add(gridMesh);

    beadPos = new Float32Array(BEADS * 4); beadDir = new Float32Array(BEADS * 4);
    beadMesh = new THREE.Mesh(quadInstances({ aPos: [beadPos, 4], aDir: [beadDir, 4] }, true), shader({
      transparent: true, fog: false, side: THREE.DoubleSide, uniforms: ramp,
      vertex: `attribute vec4 aPos, aDir; varying vec2 vQ; varying float vS, vA;   // aPos.w = slope, aDir = downhill xyz, opacity
        void main() {
          vQ = position.xy * 2.; vS = aPos.w; vA = aDir.w; vec3 side = normalize(cross(aDir.xyz, vec3(0., 1., 0.)));
          float d = distance(aPos.xyz, cameraPosition), r = clamp(d * .0068, .03, .2), l = r * (1.6 + min(3.2, vS * 75.));
          vec4 v = viewMatrix * vec4(aPos.xyz + aDir.xyz * vQ.x * l + side * vQ.y * r, 1.); v.xyz *= 1. - .005 - .02 / length(v.xyz); gl_Position = projectionMatrix * v;
        }`,
      fragment: `varying vec2 vQ; varying float vS, vA; uniform vec3 uCalm, uMid2, uHot; ${RAMP}
        void main() {
          // Comet: round white head at the downhill end, tapering tail behind it.
          float w = smoothstep(-1., .6, vQ.x) * sqrt(max(0., 1. - pow(max(0., (vQ.x - .55) / .45), 2.)));
          float d = abs(vQ.y) - w * .85, e = fwidth(vQ.y); float a = (1. - smoothstep(-e, e, d)) * smoothstep(-1., .4, vQ.x) * vA;
          if (a < .01) discard;
          gl_FragColor = vec4(mix(ramp(vS), vec3(1.), .8 * smoothstep(.1, .5, vQ.x) * (1. - smoothstep(.3, .75, abs(vQ.y)))), a);
          #include <colorspace_fragment>
        }`
    }));
    beadMesh.frustumCulled = false; beadMesh.visible = false; beadMesh.renderOrder = 3; scene.add(beadMesh);
  }

  function setPuttGrid(on, from, to) {
    grid.on = !!on; gridMesh.visible = beadMesh.visible = grid.on;
    if (!on || !from || !to) return;
    const key = from.x.toFixed(2) + from.z.toFixed(2) + to.x.toFixed(2) + to.z.toFixed(2);
    if (key === grid.key) return;
    grid.key = key;
    const dx = to.x - from.x, dz = to.z - from.z, d = Math.hypot(dx, dz) || 1;
    grid.ux = dx / d; grid.uz = dz / d; grid.ox = from.x; grid.oz = from.z;
    grid.back = 1.5; grid.l = d + 4; grid.w = clamp(d * 0.55, 6, 12);
    const P = gridMesh.geometry.attributes.position.array, A = gridMesh.geometry.attributes.aAt.array, S = gridMesh.geometry.attributes.aSlope.array;
    const du = grid.w / (GX - 1), dv = grid.l / (GZ - 1);
    for (let j = 0, k = 0; j < GZ; j++) for (let i = 0; i < GX; i++, k++) {
      const u = i * du - grid.w / 2, v = j * dv - grid.back, x = grid.ox - grid.uz * u + grid.ux * v, z = grid.oz + grid.ux * u + grid.uz * v;
      grid.h[k] = C.heightAt(x, z);
      P[k * 3] = x; P[k * 3 + 1] = grid.h[k] + 0.012; P[k * 3 + 2] = z; A[k * 2] = u; A[k * 2 + 1] = v;
    }
    for (let j = 0, k = 0; j < GZ; j++) for (let i = 0; i < GX; i++, k++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(GX - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(GZ - 1, j + 1);
      grid.sx[k] = (grid.h[j * GX + i1] - grid.h[j * GX + i0]) / ((i1 - i0) * du); grid.sz[k] = (grid.h[j1 * GX + i] - grid.h[j0 * GX + i]) / ((j1 - j0) * dv);
      S[k] = Math.hypot(grid.sx[k], grid.sz[k]);
    }
    for (const n of ['position', 'aAt', 'aSlope']) gridMesh.geometry.attributes[n].needsUpdate = true;
    const u = gridMesh.material.uniforms; u.uCell2.value = d < 7 ? 0.5 : 1; u.uHalf.value.set(grid.w / 2, grid.back, grid.l - grid.back);
    for (let i = 0; i < BEADS; i++) { spawnBead(i); bead.age[i] = Math.random() * bead.life[i]; }
  }

  function spawnBead(i) {
    bead.u[i] = (Math.random() - 0.5) * grid.w * 0.94; bead.v[i] = Math.random() * (grid.l - 0.4) - grid.back + 0.2;
    bead.age[i] = 0; bead.life[i] = 1.4 + Math.random() * 1.4;
  }

  // Bilinear lookup in one of the grid arrays.
  function gridAt(m, k, fu, fv) { return lerp(lerp(m[k], m[k + 1], fu), lerp(m[k + GX], m[k + GX + 1], fu), fv); }

  function updateBeads(dt) {
    if (!grid.on) return;
    const du = grid.w / (GX - 1), dv = grid.l / (GZ - 1);
    for (let i = 0; i < BEADS; i++) {
      bead.age[i] += dt; if (bead.age[i] >= bead.life[i]) spawnBead(i);
      const gi = clamp((bead.u[i] + grid.w / 2) / du, 0, GX - 1.001), gj = clamp((bead.v[i] + grid.back) / dv, 0, GZ - 1.001);
      const a = Math.floor(gi), b = Math.floor(gj), fu = gi - a, fv = gj - b, k = b * GX + a;
      const sx = gridAt(grid.sx, k, fu, fv), sz = gridAt(grid.sz, k, fu, fv), s = Math.hypot(sx, sz) || 1e-6;
      bead.u[i] -= sx * 17 * dt; bead.v[i] -= sz * 17 * dt;
      const lx = -sx / s, lz = -sz / s, o = i * 4, u = bead.u[i], v = bead.v[i];
      beadPos[o] = grid.ox - grid.uz * u + grid.ux * v; beadPos[o + 1] = gridAt(grid.h, k, fu, fv) + 0.02; beadPos[o + 2] = grid.oz + grid.ux * u + grid.uz * v; beadPos[o + 3] = s;
      beadDir[o] = -grid.uz * lx + grid.ux * lz; beadDir[o + 1] = -s; beadDir[o + 2] = grid.ux * lx + grid.uz * lz;
      const t = bead.age[i] / bead.life[i], edge = Math.min(grid.w / 2 - Math.abs(u), v + grid.back, grid.l - grid.back - v);
      beadDir[o + 3] = Math.min(1, t * 6, (1 - t) * 4) * smooth(0, 0.8, edge);
    }
    beadMesh.geometry.attributes.aPos.needsUpdate = beadMesh.geometry.attributes.aDir.needsUpdate = true;
  }

  // ---------------------------------------------------------------- ball trail

  const TRAIL = 150, TRAILS = {
    normal: { id: 0, life: 1.0, width: 0.0055 }, perfect: { id: 1, life: 1.7, width: 0.0115 }, bikkie: { id: 2, life: 1.4, width: 0.0100 }
  };
  const ribbon = { kind: null, n: 0, p: new Float32Array(TRAIL * 3), t: new Float32Array(TRAIL), emit: 0 };
  let trailMesh, trailPos, trailUv;

  function buildTrail() {
    trailPos = new Float32Array(TRAIL * 6); trailUv = new Float32Array(TRAIL * 6);
    const g = new THREE.BufferGeometry(), idx = [];
    g.setAttribute('position', new THREE.BufferAttribute(trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aUv', new THREE.BufferAttribute(trailUv, 3).setUsage(THREE.DynamicDrawUsage)); // side, age 0..1, metres
    for (let i = 0; i < TRAIL - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    g.setIndex(idx);
    trailMesh = new THREE.Mesh(g, shader({
      transparent: true, fog: false, side: THREE.DoubleSide, uniforms: { uKind: { value: 0 } },
      vertex: 'attribute vec3 aUv; varying vec3 vU; void main() { vU = aUv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragment: `varying vec3 vU; uniform float uKind, uTime;
        void main() {
          float s = abs(vU.x), t = vU.y, e = fwidth(vU.x) + .001; vec3 c; float a;
          if (uKind < .5) { c = mix(vec3(1.), vec3(.35, .78, 1.), smoothstep(.35, .5, s)); a = .85 * (1. - t); }
          else if (uKind < 1.5) {
            float h = fract(t * 1.4 - uTime * 1.2);           // rainbow bands racing down the ribbon
            vec3 r = clamp(abs(fract(h + vec3(0., .667, .333)) * 6. - 3.) - 1., 0., 1.);
            c = mix(vec3(1.), mix(vec3(1., .75, .12), mix(vec3(1., .5, .6), r, .75), smoothstep(.55, .62, s)), smoothstep(.28, .34, s)); a = 1. - t * t;
          } else {
            float bite = step(.22, fract(vU.z * .16));          // broken into golden chunks
            c = mix(vec3(1., .82, .42), vec3(.72, .34, .10), smoothstep(.5, .58, s)); a = (1. - t) * mix(.35, 1., bite);
          }
          a *= 1. - smoothstep(1. - e * 1.6, 1., s); if (a < .01) discard;
          gl_FragColor = vec4(c, a);
          #include <colorspace_fragment>
        }`
    }));
    trailMesh.frustumCulled = false; trailMesh.visible = false; trailMesh.renderOrder = 7; scene.add(trailMesh);
  }

  function trail(kind) {
    ribbon.kind = TRAILS[kind] || null; ribbon.n = 0; ribbon.emit = 0; trailMesh.visible = false;
    if (ribbon.kind) trailMesh.material.uniforms.uKind.value = ribbon.kind.id;
  }

  function updateTrail(dt) {
    const T = ribbon, k = T.kind;
    if (!k) return;
    for (let i = 0; i < T.n; i++) T.t[i] += dt;
    while (T.n && T.t[T.n - 1] > k.life) T.n--;
    if (!ball.visible) return;
    const moved = T.n ? Math.hypot(ball.x - T.p[0], ball.y - T.p[1], ball.z - T.p[2]) : 1;
    if (moved < 0.03) return;
    if (T.n && moved > 25) T.n = 0;           // teleported to a new shot
    if (T.n === TRAIL) T.n--;
    T.p.copyWithin(3, 0, T.n * 3); T.t.copyWithin(1, 0, T.n);
    T.p[0] = ball.x; T.p[1] = ball.y; T.p[2] = ball.z; T.t[0] = 0; T.n++;
    T.emit += dt;
    if (k.id && T.n > 1 && T.emit > 0.045) {
      T.emit = 0;
      const s = clamp(camera.position.distanceTo(tmpA.set(ball.x, ball.y, ball.z)) * 0.02, 0.05, 1.6), r = () => Math.random() - 0.5;
      const i = spawn(ball.x + r() * s, ball.y + r() * s, ball.z + r() * s, r() * s * 2, r() * s * 2, r() * s * 2, 0.7, s * (k.id === 1 ? 0.7 : 0.42), k.id === 1 ? 0 : s * 0.3, k.id === 1 ? 8 : 6 + (Math.random() < 0.4 ? 1 : 0));
      if (i >= 0) { P.vrot[i] = r() * 6; if (k.id === 1) paintP(i, PAL.party[Math.floor(Math.random() * 6)]); else P.grav[i] = 5; }
    }
  }

  function placeTrail() {
    const T = ribbon;
    trailMesh.visible = !!T.kind && T.n > 1;
    if (!trailMesh.visible) return;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z, lift = Math.max(0, ballR - C.ballRadius);
    let run = 0;
    for (let i = 0; i < T.n; i++) {
      const o = i * 3, a = Math.max(0, i - 1) * 3, b = Math.min(T.n - 1, i + 1) * 3, x = T.p[o], y = T.p[o + 1] + lift, z = T.p[o + 2];
      const dx = T.p[a] - T.p[b], dy = T.p[a + 1] - T.p[b + 1], dz = T.p[a + 2] - T.p[b + 2], vx = cx - x, vy = cy - y, vz = cz - z;
      let sx = dy * vz - dz * vy, sy = dz * vx - dx * vz, sz = dx * vy - dy * vx;
      const l = Math.hypot(sx, sy, sz) || 1, age = T.t[i] / T.kind.life, w = Math.hypot(vx, vy, vz) * T.kind.width * (1 - age * 0.7) / l;
      sx *= w; sy *= w; sz *= w;
      if (i) run += Math.hypot(T.p[o] - T.p[o - 3], T.p[o + 1] - T.p[o - 2], T.p[o + 2] - T.p[o - 1]);
      const q = i * 6;
      trailPos[q] = x + sx; trailPos[q + 1] = y + sy; trailPos[q + 2] = z + sz; trailPos[q + 3] = x - sx; trailPos[q + 4] = y - sy; trailPos[q + 5] = z - sz;
      trailUv[q] = 1; trailUv[q + 3] = -1; trailUv[q + 1] = trailUv[q + 4] = age; trailUv[q + 2] = trailUv[q + 5] = run;
    }
    trailMesh.geometry.setDrawRange(0, (T.n - 1) * 6);
    trailMesh.geometry.attributes.position.needsUpdate = trailMesh.geometry.attributes.aUv.needsUpdate = true;
  }

  // ---------------------------------------------------------------- particles

  const PMAX = 1500, P = { n: 0 };
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 's0', 's1', 'rot', 'vrot', 'shape', 'mode', 'r', 'g', 'b', 'grav', 'drag', 'floor', 'tumble', 'flutter', 'bias', 'aspect']) P[k] = new Float32Array(PMAX);
  const PKEYS = Object.keys(P).filter(k => k !== 'n');
  // mode: 0 faces the camera, 1 lies flat on the ground, 2 speed line shooting out from a point on screen, 3 stretched along its motion
  const PATTRS = ['aA', 'aB', 'aC', 'aD'];
  let partMesh, pA, pB, pC, pD, PAL;

  // 4 x 4 sheet: 0 puff, 1 blade, 2 clod, 3 drop, 4 leaf, 5 petal, 6-7 crumbs, 8 sparkle, 9 paper, 10 ring, 11 speed line,
  // 12 impact star, 13 streamer, 14 splash crown, 15 disc
  function paintSheet(g) {
    const ink = COL.ink, S = 256, rnd = seeded(21);
    const cell = (i, draw) => { g.save(); g.beginPath(); g.rect((i % 4) * S, (i >> 2) * S, S, S); g.clip(); g.translate((i % 4) * S + 128, (i >> 2) * S + 128); g.lineJoin = g.lineCap = 'round'; draw(); g.restore(); };
    const blob = (pts, fill, line) => {
      g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath();
      if (line) { g.strokeStyle = ink; g.lineWidth = line * 2; g.stroke(); } g.fillStyle = fill; g.fill();
    };
    const star = (n, out, inn, jitter) => Array.from({ length: n * 2 }, (_, i) => { const a = i / n * Math.PI - Math.PI / 2, r = i % 2 ? inn : out * (1 - jitter * rnd()); return [Math.cos(a) * r, Math.sin(a) * r]; });
    cell(0, () => { for (const [c, k, dx, dy] of [['#c9d6e6', 1, 0, 0], ['#ffffff', 0.86, -8, -10]]) { g.fillStyle = c; for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; g.beginPath(); g.arc(Math.cos(a) * 58 + dx, Math.sin(a) * 52 + dy, 48 * k, 0, TAU); g.fill(); } g.beginPath(); g.arc(dx, dy, 62, 0, TAU); g.fill(); } });
    cell(1, () => { g.beginPath(); g.moveTo(-14, 108); g.quadraticCurveTo(-40, -20, 26, -112); g.quadraticCurveTo(18, 0, 22, 108); g.closePath(); g.strokeStyle = ink; g.lineWidth = 14; g.stroke(); g.fillStyle = '#fff'; g.fill(); });
    cell(2, () => { blob([[-70, 20], [-48, -52], [18, -72], [74, -20], [56, 52], [-20, 68]], '#fff', 9); blob([[-40, 40], [56, 30], [40, 52], [-18, 62]], '#c7c7c7'); });
    cell(3, () => { g.beginPath(); g.moveTo(0, -112); g.bezierCurveTo(20, -50, 66, -6, 66, 42); g.arc(0, 42, 66, 0, Math.PI); g.bezierCurveTo(-66, -6, -20, -50, 0, -112); g.fillStyle = '#fff'; g.fill(); g.fillStyle = '#a8dcf5'; g.beginPath(); g.arc(12, 52, 40, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(-6, 38, 40, 0, TAU); g.fill(); });
    cell(4, () => { g.beginPath(); g.moveTo(-108, 0); g.quadraticCurveTo(0, -92, 108, 0); g.quadraticCurveTo(0, 92, -108, 0); g.strokeStyle = ink; g.lineWidth = 14; g.stroke(); g.fillStyle = '#fff'; g.fill(); g.fillStyle = '#cfcfcf'; g.beginPath(); g.moveTo(-108, 0); g.quadraticCurveTo(0, 92, 108, 0); g.fill(); });
    cell(5, () => { g.beginPath(); g.moveTo(0, 96); g.bezierCurveTo(-96, 30, -76, -80, -22, -96); g.lineTo(0, -66); g.lineTo(22, -96); g.bezierCurveTo(76, -80, 96, 30, 0, 96); g.fillStyle = '#fff'; g.fill(); });
    const crumb = (pts, chips) => () => {
      blob(pts, '#f2b75c', 12); g.save(); g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.clip();
      g.fillStyle = '#cf8232'; g.beginPath(); g.ellipse(14, 92, 130, 58, -0.12, 0, TAU); g.fill();
      g.fillStyle = '#ffdc96'; g.beginPath(); g.ellipse(-22, -52, 52, 26, -0.3, 0, TAU); g.fill();
      g.fillStyle = '#e09a44'; for (let i = 0; i < 9; i++) { g.beginPath(); g.arc((rnd() - 0.5) * 150, (rnd() - 0.6) * 120, 5 + rnd() * 6, 0, TAU); g.fill(); }
      for (const c of chips) { g.fillStyle = '#5c2f18'; g.beginPath(); g.ellipse(c[0], c[1], 27, 21, c[2], 0, TAU); g.fill(); g.fillStyle = '#8d5230'; g.beginPath(); g.ellipse(c[0] - 7, c[1] - 7, 9, 6, 0, 0, TAU); g.fill(); }
      g.restore();
    };
    cell(6, crumb([[-92, 6], [-74, -52], [-30, -48], [-8, -86], [46, -72], [58, -30], [96, -8], [78, 46], [30, 52], [6, 88], [-44, 66], [-60, 30]], []));
    cell(7, crumb([[-86, -30], [-40, -84], [8, -62], [54, -82], [90, -22], [66, 14], [82, 60], [18, 86], [-24, 62], [-72, 70], [-66, 20]], [[-28, -10, 0.4], [36, 22, -0.5]]));
    cell(8, () => { g.beginPath(); g.moveTo(0, -122); for (const [x, y, qx, qy] of [[122, 0, 16, -16], [0, 122, 16, 16], [-122, 0, -16, 16], [0, -122, -16, -16]]) g.quadraticCurveTo(qx, qy, x, y); g.fillStyle = '#fff'; g.fill(); });
    cell(9, () => { g.fillStyle = '#fff'; g.fillRect(-92, -56, 184, 112); g.fillStyle = '#d6d6d6'; g.fillRect(-92, 20, 184, 36); });
    cell(10, () => { g.strokeStyle = '#fff'; g.lineWidth = 9; g.beginPath(); g.arc(0, 0, 118, 0, TAU); g.stroke(); });
    cell(11, () => { blob([[-126, 0], [30, -40], [124, 0], [30, 40]], '#fff', 0); });
    cell(12, () => { blob(star(11, 116, 62, 0.3), '#fff', 7); });
    cell(13, () => { g.strokeStyle = '#fff'; g.lineWidth = 30; g.beginPath(); for (let i = 0; i <= 40; i++) { const u = i / 40 * 2 - 1; g[i ? 'lineTo' : 'moveTo'](u * 104, Math.sin(u * 9) * 40); } g.stroke(); });
    cell(14, () => { const p = [[-112, 116]]; for (let i = 0; i <= 12; i++) { const u = i / 12 * 2 - 1; p.push([u * 112, i % 2 ? -104 + Math.abs(u) * 70 : 18 + Math.abs(u) * 20]); } p.push([112, 116]); blob(p, '#fff', 0); blob(p.map(q => [q[0] * 0.66, q[1] * 0.62 + 46]), '#a5e4f7', 0); });
    cell(15, () => { g.fillStyle = '#fff'; g.beginPath(); g.arc(0, 0, 110, 0, TAU); g.fill(); });
  }

  function buildParticles() {
    const set = l => l.map(lin);
    PAL = {
      grass: set(['#8be05a', '#55b848', '#3a9a45', '#c4f27a']), soil: set(['#a8713f', '#7d5230']), sand: set(['#ffe6a8', '#ffd47a', '#fff4cf']),
      water: set(['#ffffff', '#c9f6ff', '#7fe3f5']), leaf: set(['#5fcf52', '#3aa84f', '#b4f06a']), petal: set(['#ffb3d1', '#ffd6e6', '#ff8fbe']), needle: set(['#33ad72', '#1d8061']),
      party: set([COL.coral, COL.yellow, '#38b8ff', '#6fdc5c', '#ff8fd0', '#a88bff']), white: set(['#ffffff']), hot: set([COL.yellow, '#ffffff', '#ff9a3d']), coral: set([COL.coral]), gold: set([COL.yellow])
    };
    pA = new Float32Array(PMAX * 4); pB = new Float32Array(PMAX * 4); pC = new Float32Array(PMAX * 4); pD = new Float32Array(PMAX * 4);
    const sheet = canvas(1024, 1024, paintSheet, { premultiplyAlpha: true, flipY: false });
    partMesh = new THREE.Mesh(quadInstances({ aA: [pA, 4], aB: [pB, 4], aC: [pC, 4], aD: [pD, 4] }, true), shader({
      transparent: true, fog: false, side: THREE.DoubleSide, uniforms: { uArt: { value: sheet } },
      vertex: `attribute vec4 aA, aB, aC, aD;    // A: position, size. B: rotation, picture, opacity, mode. C: colour, pull towards camera. D: motion or stretch
        varying vec2 vUv; varying vec4 vC;
        void main() {
          vec2 q = position.xy * 2.; vC = vec4(aC.rgb, aB.z);
          vUv = (vec2(mod(aB.y, 4.), floor(aB.y / 4.)) + vec2(q.x, -q.y) * .49 + .5) * .25;
          float a = aB.x, s = aA.w; mat2 R = mat2(cos(a), sin(a), -sin(a), cos(a)); vec4 v;
          if (aB.w > .5 && aB.w < 1.5) { vec2 g = R * q * s; v = viewMatrix * vec4(aA.xyz + vec3(g.x, 0., g.y), 1.); }
          else {
            v = viewMatrix * vec4(aA.xyz, 1.);
            if (aB.w > 2.5) { vec3 m = (viewMatrix * vec4(aD.xyz, 0.)).xyz; float l = length(m.xy); vec2 u = l > .001 ? m.xy / l : vec2(0., 1.); v.xy += (vec2(u.y, -u.x) * q.x + u * q.y * (1. + min(l * .09, 1.6))) * s; }
            else if (aB.w > 1.5) v.xy += R * vec2(aD.x + q.x * s, q.y * s * aD.y);
            else v.xy += R * (q * vec2(aD.x, aD.y) * s);
          }
          float len = length(v.xyz); v.xyz *= 1. - min(.7, aC.w / len);
          gl_Position = projectionMatrix * v;
        }`,
      fragment: `uniform sampler2D uArt; varying vec2 vUv; varying vec4 vC; ${UNPREMULTIPLY}
        void main() { vec4 t = art(uArt, vUv); if (t.a * vC.a < .01) discard; gl_FragColor = vec4(t.rgb * vC.rgb, t.a * vC.a);
          #include <colorspace_fragment>
        }`
    }));
    partMesh.frustumCulled = false; partMesh.renderOrder = 8; partMesh.geometry.instanceCount = 0; scene.add(partMesh);
  }

  // Returns the new particle's index, or -1 when the pool is full. s0 -> s1 is its size over its life.
  function spawn(x, y, z, vx, vy, vz, life, s0, s1, shape) {
    if (P.n >= PMAX) return -1;
    const i = P.n++;
    P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz; P.age[i] = 0; P.life[i] = life; P.s0[i] = s0; P.s1[i] = s1; P.shape[i] = shape;
    P.rot[i] = 0; P.vrot[i] = 0; P.mode[i] = 0; P.r[i] = P.g[i] = P.b[i] = 1; P.grav[i] = 0; P.drag[i] = 0; P.floor[i] = -1e3; P.tumble[i] = 0; P.flutter[i] = 0; P.bias[i] = 0; P.aspect[i] = 1;
    return i;
  }
  function paintP(i, c) { P.r[i] = c.r; P.g[i] = c.g; P.b[i] = c.b; }

  function updateParticles(dt) {
    let i = 0;
    while (i < P.n) {
      P.age[i] += dt;
      if (P.age[i] >= P.life[i]) {               // move the last one into this slot
        const l = --P.n; if (l !== i) for (const k of PKEYS) P[k][i] = P[k][l];
        continue;
      }
      const o = i * 4, age = P.age[i];
      if (age < 0) { pB[o + 2] = 0; pA[o + 3] = 0; i++; continue; } // still waiting for its cue
      const slow = Math.exp(-P.drag[i] * dt), mode = P.mode[i];
      P.vx[i] *= slow; P.vy[i] = P.vy[i] * slow - P.grav[i] * dt; P.vz[i] *= slow; P.rot[i] += P.vrot[i] * dt;
      if (mode !== 2) {                          // speed lines move on screen, not in the world
        P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
        if (P.flutter[i]) { const f = P.flutter[i] * dt, a = age * 5 + i; P.x[i] += (Math.sin(a) + wind.x * 0.35) * f; P.z[i] += (Math.cos(a * 0.8) + wind.z * 0.35) * f; }
        if (P.y[i] < P.floor[i]) { P.y[i] = P.floor[i]; P.vy[i] *= -0.38; P.vx[i] *= 0.55; P.vz[i] *= 0.55; P.vrot[i] *= 0.4; if (Math.abs(P.vy[i]) < 0.4) { P.vy[i] = 0; P.tumble[i] *= 0.2; } }
      }
      const t = age / P.life[i], ease = 1 - (1 - t) * (1 - t) * (1 - t);
      pA[o] = P.x[i]; pA[o + 1] = P.y[i]; pA[o + 2] = P.z[i]; pA[o + 3] = lerp(P.s0[i], P.s1[i], ease);
      pB[o] = P.rot[i]; pB[o + 1] = P.shape[i]; pB[o + 2] = Math.min(1, (1 - t) * 3.2); pB[o + 3] = mode;
      pC[o] = P.r[i]; pC[o + 1] = P.g[i]; pC[o + 2] = P.b[i]; pC[o + 3] = P.bias[i];
      if (mode === 2) { pD[o] = lerp(P.vx[i], P.tumble[i], slowOut(t)); pD[o + 1] = P.aspect[i]; }
      else if (mode === 3) { pD[o] = P.vx[i]; pD[o + 1] = P.vy[i]; pD[o + 2] = P.vz[i]; }
      else { pD[o] = P.tumble[i] ? Math.cos(age * P.tumble[i] + i) : 1; pD[o + 1] = P.aspect[i]; }
      i++;
    }
    partMesh.geometry.instanceCount = P.n; partMesh.visible = P.n > 0;
    if (P.n) for (const k of PATTRS) partMesh.geometry.attributes[k].needsUpdate = true;
  }
  const slowOut = t => 1 - Math.pow(1 - t, 4);

  // opts, all optional: {power 0..1 (how hard the hit was), scale, count (multiplies the amount), dir: {x, z} (which way debris flies)}
  function burst(type, at, opts) {
    const o = opts || {}, R = Math.random, half = () => R() - 0.5, pick = a => a[Math.floor(R() * a.length)];
    const x = at.x, y = at.y, z = at.z, power = o.power === undefined ? 1 : clamp(o.power, 0, 1);
    const S = (o.scale || clamp(camera.position.distanceTo(tmpA.set(x, y, z)) / 8, 1, 7)) * lerp(0.6, 1.05, power);
    const n = k => Math.round(k * (o.count || 1) * lerp(0.5, 1, power)), ground = topAt(x, z) + 0.02, dir = o.dir || { x: 0, z: 0 };
    let i;
    // Debris thrown up in a cone.
    const spray = (count, shape, colors, size, out, up, life, grav, set) => {
      for (let k = 0; k < n(count); k++) {
        const a = R() * TAU, r = Math.sqrt(R()) * out * S, s = size * S * (0.6 + R() * 0.8);
        i = spawn(x + half() * 0.12 * S, y, z + half() * 0.12 * S, Math.cos(a) * r + dir.x * out * S * 0.9, up * S * (0.45 + R() * 0.75), Math.sin(a) * r + dir.z * out * S * 0.9, life * (0.7 + R() * 0.6), s, s * 0.7, shape);
        if (i < 0) return;
        paintP(i, pick(colors)); P.grav[i] = grav * S; P.rot[i] = R() * TAU; P.vrot[i] = half() * 14; P.floor[i] = ground; if (set) set(i, k);
      }
    };
    const flat = (size, life, wait, colors, shape) => {
      i = spawn(x, ground + 0.03, z, 0, 0, 0, life, size * 0.12, size, shape || 10); if (i < 0) return;
      P.mode[i] = 1; P.age[i] = -wait; P.bias[i] = 0.05 * S; paintP(i, pick(colors));
    };
    const pop = (shape, s0, s1, life, colors, rot, wait, bias) => {
      i = spawn(x, y, z, 0, 0, 0, life, s0 * S, s1 * S, shape); if (i < 0) return;
      P.rot[i] = rot || 0; P.age[i] = -(wait || 0); P.bias[i] = (bias === undefined ? 0.5 : bias) * S; paintP(i, pick(colors));
    };
    const lines = (count, from, to, len, thick, life, colors, bias) => {
      for (let k = 0; k < count; k++) {
        const l = len * S * (0.5 + R() * 0.8); i = spawn(x, y, z, 0, 0, 0, life * (0.7 + R() * 0.5), l, l * 0.25, 11); if (i < 0) return;
        P.mode[i] = 2; P.rot[i] = (k + half() * 0.7) / count * TAU; P.vx[i] = from * S; P.tumble[i] = to * S * (0.75 + R() * 0.45); P.aspect[i] = thick; P.bias[i] = (bias || 0.8) * S; paintP(i, pick(colors));
      }
    };

    if (type === 'grass') {
      spray(24, 1, PAL.grass, 0.055, 1.3, 2.6, 0.9, 7);
      spray(6, 2, PAL.soil, 0.035, 1.0, 2.2, 0.8, 8);
      spray(3, 0, PAL.grass, 0.045, 0.5, 0.4, 0.35, 0, k => { P.s1[k] = P.s0[k] * 1.8; P.vrot[k] *= 0.1; });
    } else if (type === 'sand') {
      spray(64, 15, PAL.sand, 0.021, 1.7, 3.3, 0.95, 8);
      spray(16, 2, PAL.sand, 0.036, 1.2, 2.6, 0.9, 8);
      spray(8, 0, PAL.sand, 0.075, 1.5, 1.1, 0.6, 1, k => { P.s1[k] = P.s0[k] * 2.2; P.drag[k] = 2; P.vrot[k] *= 0.08; });
    } else if (type === 'splash') {
      pop(14, 0.12, 0.66, 0.55, PAL.white, 0, 0, 0.6); if (i >= 0) { P.y[i] += 0.36 * S; P.vy[i] = 0.4 * S; }
      spray(44, 3, PAL.water, 0.058, 1.6, 4.4, 1.1, 9, k => { P.mode[k] = 3; P.rot[k] = 0; });
      spray(7, 0, PAL.white, 0.065, 1.3, 1.2, 0.55, 3, k => { P.s1[k] = P.s0[k] * 1.8; P.vrot[k] *= 0.1; });
      flat(0.9 * S, 0.9, 0, PAL.white); flat(1.5 * S, 1.3, 0.18, PAL.white); flat(2.1 * S, 1.6, 0.42, PAL.water);
    } else if (type === 'leaves') {
      let kind = 'round', best = 1e9;
      for (const t of C.trees) { const d = Math.hypot(t.x - x, t.z - z); if (d < best) { best = d; kind = t.kind; } }
      const cols = kind === 'sakura' ? PAL.petal : kind === 'pine' ? PAL.needle : PAL.leaf;
      spray(34, kind === 'sakura' ? 5 : 4, cols, kind === 'sakura' ? 0.05 : 0.06, 1.9, 1.5, 2.4, 1.1, k => { P.drag[k] = 1.7; P.tumble[k] = 3 + R() * 5; P.flutter[k] = 0.35 * S; P.vrot[k] *= 0.3; });
      pop(0, 0.15, 0.5, 0.3, cols, 0, 0, 0.3);
    } else if (type === 'crumbs') {
      spray(20, 6, PAL.white, 0.050, 0.95, 1.7, 1.25, 6.5, (k, j) => { if (j % 3 === 0) P.shape[k] = 7; P.s1[k] = P.s0[k]; });
      spray(24, 6, PAL.white, 0.019, 1.3, 1.5, 0.95, 6.5);
      spray(3, 0, PAL.sand, 0.035, 0.3, 0.3, 0.28, 0, k => { P.s1[k] = P.s0[k] * 1.8; P.vrot[k] *= 0.1; });
    } else if (type === 'confetti') {
      for (let c = 0; c < 5; c++) {
        const a = c / 4 * TAU, bx = c < 4 ? Math.cos(a) * 1.5 * S : 0, bz = c < 4 ? Math.sin(a) * 1.5 * S : 0, wait = c < 4 ? 0.12 + c * 0.16 : 0;
        spray(c < 4 ? 46 : 80, 9, PAL.party, 0.05, 2.2, 6.6, 3.6, 2.6, (k, j) => {
          P.x[k] += bx; P.z[k] += bz; P.age[k] = -wait - R() * 0.08; P.drag[k] = 1.25; P.tumble[k] = 5 + R() * 9; P.flutter[k] = 0.4 * S; P.vrot[k] *= 0.4; P.aspect[k] = 1; P.s1[k] = P.s0[k];
          if (j % 7 === 0) { P.shape[k] = 13; P.s0[k] *= 2; P.s1[k] = P.s0[k]; } else if (j % 7 === 1) { P.shape[k] = 8; P.s0[k] *= 1.8; P.s1[k] = P.s0[k]; P.tumble[k] = 0; } else if (j % 7 === 2) P.shape[k] = 15, P.s0[k] *= 0.6, P.s1[k] = P.s0[k];
        });
      }
      pop(12, 0.1, 0.9, 0.35, PAL.hot, 0.3); lines(18, 0.3, 2.1, 0.45, 0.06, 0.45, PAL.party); flat(1.8 * S, 0.7, 0, PAL.gold);
    } else if (type === 'impact') {
      pop(12, 0.10, 0.34, 0.20, PAL.white, R() * TAU, 0, 1.4); pop(10, 0.05, 0.50, 0.26, PAL.white, 0, 0, 1.4);
      lines(10, 0.26, 0.72, 0.20, 0.11, 0.26, PAL.white, 1.4);
      spray(4, 0, PAL.white, 0.06, 0.9, 0.5, 0.35, 0, k => { P.s1[k] = P.s0[k] * 2; P.drag[k] = 3; P.vrot[k] *= 0.1; });
    } else if (type === 'perfect') {
      const a = R() * TAU;
      pop(12, 0.35, 1.00, 0.34, PAL.coral, a, 0, 2.20); pop(12, 0.25, 0.78, 0.32, PAL.gold, a + 0.28, 0, 2.25); pop(12, 0.18, 0.50, 0.28, PAL.white, a + 0.5, 0, 2.30);
      pop(10, 0.2, 1.55, 0.42, PAL.white, 0, 0.03, 2); pop(10, 0.1, 1.15, 0.40, PAL.gold, 0, 0.10, 2);
      lines(26, 0.75, 2.3, 0.60, 0.075, 0.42, PAL.white, 2); lines(14, 0.55, 1.8, 0.36, 0.13, 0.36, PAL.hot, 2);
      spray(16, 8, PAL.hot, 0.10, 2.6, 2.6, 0.75, 4, k => { P.drag[k] = 1.5; P.s1[k] = 0; P.vrot[k] *= 0.5; P.bias[k] = S; });
    }
  }

  // ---------------------------------------------------------------- public API

  function init(canvasEl) {
    const t0 = performance.now();
    tmpA = new THREE.Vector3(); tmpB = new THREE.Vector3(); tmpC = new THREE.Vector3(); tmpM = new THREE.Matrix4(); tmpQ = new THREE.Quaternion();
    renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    scene = new THREE.Scene(); scene.fog = new THREE.Fog(FOG, 130, 3600);
    camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.15, 7000);
    camera.position.set(0.9, 6.2, 4.4); camera.lookAt(6, 3, -60);

    scene.add(new THREE.HemisphereLight('#e6f4ff', '#d6ecbf', 1.9));
    sun = new THREE.DirectionalLight('#fff3da', 2.1);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 2.5;
    const sc = sun.shadow.camera; sc.left = sc.bottom = -SHADOW; sc.right = sc.top = SHADOW; sc.near = 1; sc.far = 120;
    scene.add(sun, sun.target);

    U = {
      uTime: { value: 0 }, uWind: { value: new THREE.Vector2() }, uDrift: { value: new THREE.Vector2() }, uSun: { value: new THREE.Vector3(SUN.x, SUN.y, SUN.z).normalize() },
      uBall: { value: new THREE.Vector3() }, uBallOn: { value: 0 }, uCenter: { value: new THREE.Vector2() }
    };
    setupMaterials();
    bakeGround();
    const trees = C.trees.concat(backdropTrees([{ x: LIGHTHOUSE.x, z: LIGHTHOUSE.z, r: 12 }, { x: SHACK.x, z: SHACK.z, r: 9 }]));
    bakeDecals(trees, [SHACK]);
    buildTerrain(); buildWater(); buildSky(); buildHorizon(); buildTrees(trees); buildGrass(); buildPetals(trees);
    buildProps(); buildPin(); buildBall(); buildAim(); buildPuttGrid(); buildTrail(); buildParticles();
    resize(canvasEl.clientWidth || window.innerWidth, canvasEl.clientHeight || window.innerHeight);
    renderer.compile(scene, camera);
    buildMs = performance.now() - t0;
    return { scene, camera, renderer };
  }
  const SHADOW = 20;                             // half-size of the area with crisp shadows, metres

  function update(dt, time) {
    dt = Math.min(dt || 0, 0.1);
    clock = time === undefined ? clock + dt : time;
    const k = Math.min(1, dt * 1.5);
    wind.x += (wind.tx - wind.x) * k; wind.z += (wind.tz - wind.z) * k;
    U.uTime.value = clock % 3600; U.uWind.value.set(wind.x, wind.z); U.uDrift.value.x += wind.x * dt; U.uDrift.value.y += wind.z * dt;
    updateFlag(dt); updateBeads(dt); updateTrail(dt); updateParticles(dt);
    for (const f of floaters) { f.m.position.y = f.y + Math.sin(clock * 0.4 + f.s) * 2.5; f.m.rotation.y = clock * 0.05 + f.s; }
    duck.position.set(duckAt.x + Math.sin(clock * 0.13) * 2.5, C.waterLevel - 0.15 + Math.sin(clock * 1.3) * 0.08, duckAt.z + Math.cos(clock * 0.1) * 2);
    duck.rotation.set(Math.sin(clock * 1.1) * 0.05, 2.3 + Math.sin(clock * 0.17) * 0.8, Math.sin(clock * 0.9) * 0.05);
  }

  function render() {
    // Everything here follows the camera, so it waits until game.js has moved it.
    camera.updateMatrixWorld();
    sky.position.copy(camera.position);
    camera.getWorldDirection(tmpB);
    U.uCenter.value.set(camera.position.x + tmpB.x * 25, camera.position.z + tmpB.z * 25);
    // Aim the crisp shadow area at the ground in front of the camera, in whole-texel steps so edges don't crawl.
    const drop = Math.max(0.5, camera.position.y - topAt(camera.position.x, camera.position.z));
    const reach = clamp(tmpB.y < -0.02 ? drop / -tmpB.y : 12, 4, 60) * 0.8;
    tmpA.copy(camera.position).addScaledVector(tmpB, reach);
    const s = U.uSun.value, texel = SHADOW * 2 / 2048;
    tmpB.set(s.z, 0, -s.x).normalize(); tmpC.crossVectors(s, tmpB);
    const u = Math.round(tmpA.dot(tmpB) / texel) * texel, v = Math.round(tmpA.dot(tmpC) / texel) * texel, w = tmpA.dot(s);
    sun.target.position.set(0, 0, 0).addScaledVector(tmpB, u).addScaledVector(tmpC, v).addScaledVector(s, w);
    sun.position.copy(sun.target.position).addScaledVector(s, 60);
    placeFlag(); placeBall(); placeAim(); placeTrail();
    renderer.render(scene, camera);
  }

  function resize(w, h) {
    renderer.setSize(w, h); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
  }

  return {
    init, update, render, resize, setBall, setAim, setPuttGrid, trail, burst,
    setWind(v) { wind.tx = v ? v.x : 0; wind.tz = v ? v.z : 0; },
    setFlag(raised) { flagRaised = !!raised; },
    // For dev/world.html only.
    debug: () => ({ buildMs, particles: P.n, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, terrain: terrainMesh, land })
  };
})();
