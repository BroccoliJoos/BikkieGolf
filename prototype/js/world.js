// Everything you can see except the golfer and the HUD. Built from WP.course, coloured from WP.config, styled by ART.md.
window.WP = window.WP || {};

WP.world = (function () {
  const C = WP.course, COL = WP.config.colors;

  const SUN = { x: -0.63, y: 0.60, z: 0.49 };   // towards the sun: late morning, over the left shoulder on the tee
  const SUN_COLOR = '#fff1dc', SUN_POWER = 3.1, FILL_POWER = 0.8;
  const SEA = -3.2;                             // sea level. The lake sits a little higher
  const HAZE = '#afcbe2', HAZE_RANGE = 2700;    // metres for the haze to hide about two thirds of something
  const MARGIN = 40;                            // metres of ground baked beyond the bounds
  const MAP = {                                 // area covered by the baked ground distances
    x: C.bounds.minX - MARGIN, z: C.bounds.minZ - MARGIN,
    w: C.bounds.maxX - C.bounds.minX + MARGIN * 2, d: C.bounds.maxZ - C.bounds.minZ + MARGIN * 2
  };
  const SHADE = { x: C.bounds.minX - 110, z: C.bounds.minZ - 80, w: C.bounds.maxX - C.bounds.minX + 190, d: C.bounds.maxZ - C.bounds.minZ + 150 }; // same, for tree shadows and paths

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
  let U;                                        // uniforms shared by every shader
  let tmpA, tmpB, tmpC, tmpQ;                   // scratch objects, so frames never allocate

  // ---------------------------------------------------------------- shared shader code

  const lin = hex => new THREE.Color(hex);
  const val = v => ({ value: v });

  // uNoise: four different tiling clouds of noise (r, g soft; b ridged; a fine grain).
  const NOISE = `
    uniform sampler2D uNoise;
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float hash1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }`;

  // uField: r = metres outside the fairway edge, g = green, b = nearest bunker, a = lake (last three: 1 on the edge).
  // uDecal: r = cart path, g = fallen petals, b = bare woodland floor. uShadow: tree shadows on the ground.
  const GROUND = `
    uniform sampler2D uField, uHeight, uDecal, uShadow;
    uniform vec4 uMap, uShadeMap, uTee;
    uniform vec3 uRough, uDeep, uFairway, uGreen, uFringe, uTeeCol;
    uniform float uStartZ;
    vec2 mapUv(vec2 p) { return (p - uMap.xy) * uMap.zw; }
    vec2 shadeUv(vec2 p) { return (p - uShadeMap.xy) * uShadeMap.zw; }
    float teeEdge(vec2 p) { vec2 q = abs(p - uTee.xy) - uTee.zw; return max(q.x, q.y); }
    float fairEdge(vec2 p, vec4 f) { return max(f.r, p.y - uStartZ); }
    float bands(float x, float w, float soft) { float s = sin(x * 3.14159 / w); return smoothstep(-soft, soft, s) * 2. - 1.; }
    // Average colour of the turf at p, without blades or grain. Shared by the ground and the grass standing on it.
    vec3 turf(vec2 p, vec4 f, float aa) {
      vec4 wide = textureLod(uNoise, p * .0041, 0.), mid = textureLod(uNoise, p * .037 + .37, 1.);
      float hue = wide.r - .5, tone = mid.g - .5;
      vec3 c = mix(uRough, uDeep, smoothstep(12.5, 15.5, f.r + tone * 4.));
      c = mix(c, vec3(.36, .33, .12), clamp(smoothstep(.50, .72, wide.g + tone * .35) * smoothstep(4., 18., f.r), 0., 1.) * .42);   // sun-dried patches
      c *= vec3(1. + hue * .5, 1. + hue * .16, 1. - hue * .3) * (1. + tone * .75);
      vec3 mown = vec3(1. + hue * .22, 1. + hue * .06, 1. - hue * .2) * (1. + tone * .26);
      vec2 q = mat2(.88, .47, -.47, .88) * p;
      vec3 fair = uFairway * mown * (1. + .055 * bands(q.y, 6.5, .25 + aa) + .03 * bands(q.x, 6.5, .25 + aa));
      c = mix(c, mix(fair, c, .45), 1. - smoothstep(0., 1.8, fairEdge(p, f)));                       // semi-rough next to the fairway
      c = mix(c, fair, step(fairEdge(p, f), 0.));
      c = mix(c, uTeeCol * mown * (1. + .05 * bands(p.x, 1.2, .3 + aa)), step(teeEdge(p), 0.));
      c = mix(c, uFringe * mown, step(f.g, 1.22));
      vec2 r = mat2(.82, -.57, .57, .82) * p;
      c = mix(c, uGreen * (1. + hue * .1 + tone * .12) * (1. + .035 * bands(r.x, 1.6, .3 + aa) + .025 * bands(r.y, 1.6, .3 + aa)), step(f.g, 1.));
      return c * vec3(.80, .78, .68);                                                                  // brings sunlit turf back to the palette's own green
    }`;

  // The sky is painted once into a wide picture. Rows bunch up near the horizon, where the detail is.
  const SKY = `
    uniform sampler2D uPano; uniform float uTurn;
    vec3 skyAt(vec3 d, float lod) {
      float e = asin(clamp(d.y, 0., 1.)) * .63662;
      return textureLod(uPano, vec2(atan(d.x, -d.z) * .159155 + .5 + uTurn, sqrt(e)), lod).rgb;
    }`;

  // Sunlight and sky light in the same units as three's own materials, for shaders that light themselves.
  const LIGHT = `
    uniform vec3 uSun;
    const vec3 SUNLIGHT = vec3(1., .879, .716) * .955;
    vec3 skylight(vec3 n) { return mix(vec3(.115, .125, .085), vec3(.40, .50, .62), n.y * .5 + .5); }`;

  // Straight ShaderMaterial for things that light themselves (sky, water, effects).
  function shader(o) {
    const uniforms = Object.assign({}, U, o.uniforms || {});
    if (o.fog) Object.assign(uniforms, { fogColor: val(lin(HAZE)), fogDensity: val(1) });
    const m = new THREE.ShaderMaterial({
      uniforms, vertexShader: o.vertex, fragmentShader: o.fragment.replace(/#include <out>/, '#include <tonemapping_fragment>\n#include <colorspace_fragment>'),
      fog: !!o.fog, side: o.side === undefined ? THREE.FrontSide : o.side,
      transparent: !!o.transparent, depthWrite: o.depthWrite === undefined ? !o.transparent : o.depthWrite, depthTest: o.depthTest !== false
    });
    if (o.glow) Object.assign(m, GLOW());
    return m;
  }
  // Output is premultiplied, so one draw can mix solid (alpha 1) and purely additive (alpha 0) light.
  const GLOW = () => ({ transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation });

  // Physically based material with our own code spliced in. Everything built this way is lit, shadowed and hazed by three.
  function standard(key, props, o) {
    const m = new THREE.MeshStandardMaterial(Object.assign({ roughness: 0.9, metalness: 0 }, props));
    m.onBeforeCompile = s => {
      Object.assign(s.uniforms, U, o.uniforms || {});
      const swap = (src, list) => { for (const [a, b] of list) { if (!src.includes(a)) console.warn('world: no ' + a + ' in ' + key); src = src.replace(a, b); } return src; };
      s.vertexShader = swap(s.vertexShader, [['#include <common>', '#include <common>\n' + (o.vHead || '')]].concat(o.vertex || []));
      s.fragmentShader = swap(s.fragmentShader, [['#include <common>', '#include <common>\n' + (o.fHead || '')]].concat(o.fragment || []));
    };
    m.customProgramCacheKey = () => "world-" + key; m.userData.u = o.uniforms;
    return m;
  }

  function canvas(w, h, draw, opts) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d', { willReadFrequently: false }), w, h);
    const t = new THREE.CanvasTexture(c);
    return Object.assign(t, { anisotropy: 8 }, opts || {});
  }

  // Runs a fragment shader over a texture once, at start-up.
  let bakeScene, bakeCam, bakeQuad;
  function bakeTexture(w, h, opts, fragment, uniforms, strips) {
    if (!bakeScene) {
      bakeScene = new THREE.Scene(); bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      bakeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); bakeQuad.frustumCulled = false; bakeScene.add(bakeQuad);
    }
    const rt = new THREE.WebGLRenderTarget(w, h, Object.assign({
      type: THREE.HalfFloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true
    }, opts));
    if (fragment) {
      const m = new THREE.ShaderMaterial({ uniforms: Object.assign({}, U, uniforms), depthTest: false, depthWrite: false,
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'varying vec2 vUv;\n' + fragment });
      bakeQuad.material = m;
      // Heavy pictures go in strips, so slow graphics cards never stall long enough to be reset.
      const n = strips || 1; rt.scissorTest = n > 1;
      const mips = rt.texture.generateMipmaps;
      for (let i = 0; i < n; i++) {
        rt.texture.generateMipmaps = mips && i === n - 1;
        rt.scissor.set(Math.floor(w * i / n), 0, Math.ceil(w / n), h);
        renderer.setRenderTarget(rt); renderer.render(bakeScene, bakeCam);
      }
      rt.scissorTest = false; rt.texture.generateMipmaps = mips;
      renderer.setRenderTarget(null); m.dispose();
    }
    return rt.texture;
  }

  function bakeNoise() {
    U.uNoise = val(null);
    U.uNoise.value = bakeTexture(1024, 1024, { anisotropy: 4 }, `
      float h2(vec2 p, float s) { vec3 q = fract(vec3(p.xyx) * .1031 + s * .137); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float n2(vec2 p, float w, float s) {
        vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6. - 15.) + 10.); vec2 j = mod(i + 1., w); i = mod(i, w);
        return mix(mix(h2(i, s), h2(vec2(j.x, i.y), s), f.x), mix(h2(vec2(i.x, j.y), s), h2(j, s), f.x), f.y);
      }
      float fbm(vec2 p, float w, float s, float ridge) {
        float a = .5, v = 0., t = 0.;
        for (int i = 0; i < 7; i++) { float n = n2(p * w, w, s + float(i)); v += a * mix(n, 1. - abs(n * 2. - 1.), ridge); t += a; a *= .52; w *= 2.; }
        return v / t;
      }
      void main() { gl_FragColor = vec4(fbm(vUv, 5., 1., 0.), fbm(vUv, 7., 9., 0.), fbm(vUv, 6., 21., 1.), fbm(vUv, 90., 31., 0.)); }`);
  }

  // A square of real blades seen from above. rg = which way each blade leans, b = light on it, a = its tint.
  function bakeGrass() {
    const blade = new THREE.InstancedBufferGeometry(), pos = [], idx = [];
    for (let i = 0; i <= 4; i++) { pos.push(-1, i / 4, 0, 1, i / 4, 0); if (i < 4) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3); }
    blade.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); blade.setIndex(idx); blade.instanceCount = 11000 * 9;
    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader: `varying vec4 vC; float h(float n) { return fract(sin(n * 12.9898 + 4.1) * 43758.5453); }
        void main() {
          int copy = gl_InstanceID % 9; float n = float(gl_InstanceID / 9);
          vec2 root = vec2(h(n), h(n + .31)); float a = h(n + .57) * 6.2832, len = mix(.035, .085, h(n + .73)), t = position.y, bend = (h(n + .11) - .5) * 1.6 * t;
          vec2 dir = vec2(cos(a + bend), sin(a + bend)), nrm = vec2(-dir.y, dir.x), at = root + dir * len * t + nrm * position.x * .0026 * (1.15 - t);
          float side = position.x, lift = .35 + .65 * h(n + .9);
          vC = vec4((dir * .30 + nrm * side * .45) * .5 + .5, mix(.18, .55 + .45 * h(n + .21), smoothstep(0., .8, t)) * (.9 + .1 * side), h(n + .43));
          gl_Position = vec4((at + vec2(copy % 3, copy / 3) - 1.) * 2. - 1., .9 - t * lift * .8 - h(n + .5) * .05, 1.);
        }`,
      fragmentShader: 'varying vec4 vC; void main() { gl_FragColor = vC; }'
    });
    const s = new THREE.Scene(), mesh = new THREE.Mesh(blade, mat); mesh.frustumCulled = false; s.add(mesh);
    const rt = new THREE.WebGLRenderTarget(1024, 1024, { samples: 4, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 16 });
    const was = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setClearColor(new THREE.Color().setRGB(0.5, 0.5, 0.13, THREE.LinearSRGBColorSpace), 0.5);
    renderer.setRenderTarget(rt); renderer.clear(); renderer.render(s, bakeCam); renderer.setRenderTarget(null);
    renderer.setClearColor(was, alpha); blade.dispose(); mat.dispose();
    U.uGrass = val(rt.texture);
  }

  // ---------------------------------------------------------------- merged, vertex-coloured props

  let propMaterial;
  function kit() {
    const parts = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const api = {
      // pos, rot, scale are arrays. finish: 0 plain, 1 timber, 2 stone, 3 roof slate. tint(x, y, z, color) recolours each vertex after placement.
      add(geo, color, pos, rot, scale, finish, tint) {
        const g = geo.clone();
        p.fromArray(pos || [0, 0, 0]); e.fromArray(rot || [0, 0, 0]); q.setFromEuler(e);
        if (typeof scale === 'number') s.setScalar(scale); else s.fromArray(scale || [1, 1, 1]);
        g.applyMatrix4(m.compose(p, q, s));
        parts.push({ g, c: lin(color), tint, finish: finish || 0 });
        return api;
      },
      build() {
        let nv = 0, ni = 0;
        for (const a of parts) { nv += a.g.attributes.position.count; ni += a.g.index ? a.g.index.count : a.g.attributes.position.count; }
        const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3), fin = new Float32Array(nv), idx = new Uint32Array(ni), c = new THREE.Color();
        let v = 0, k = 0;
        for (const a of parts) {
          const P = a.g.attributes.position.array, n = P.length / 3;
          pos.set(P, v * 3); nor.set(a.g.attributes.normal.array, v * 3); fin.fill(a.finish, v, v + n);
          for (let i = 0; i < n; i++) {
            c.copy(a.c); if (a.tint) a.tint(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], c);
            const o = (v + i) * 3; col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
          }
          if (a.g.index) for (let i = 0; i < a.g.index.count; i++) idx[k++] = a.g.index.array[i] + v;
          else for (let i = 0; i < n; i++) idx[k++] = i + v;
          v += n; a.g.dispose();
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('aFinish', new THREE.BufferAttribute(fin, 1));
        g.setIndex(new THREE.BufferAttribute(idx, 1));
        return g;
      }
    };
    return api;
  }

  function prop(k, cast) {
    const mesh = new THREE.Mesh(k.build(), propMaterial);
    mesh.castShadow = cast !== false; mesh.receiveShadow = true; scene.add(mesh);
    return mesh;
  }

  function setupMaterials() {
    // Haze: plain exponential falloff, so far hills turn blue-grey step by step. Applies to every fogged material on the page.
    THREE.ShaderChunk.fog_fragment = THREE.ShaderChunk.fog_fragment.replace(/float fogFactor = 1\.0 - exp\([^;]*;/, 'float fogFactor = 1.0 - exp( - fogDensity * vFogDepth );');
    propMaterial = standard('prop', { vertexColors: true, roughness: 0.75 }, {
      vHead: 'attribute float aFinish; varying float vFinish; varying vec3 vP, vPN;',
      vertex: [['#include <begin_vertex>', '#include <begin_vertex>\nvFinish = aFinish; vP = position; vPN = normal;']],
      fHead: 'varying float vFinish; varying vec3 vP, vPN;' + NOISE,
      fragment: [['#include <color_fragment>', `#include <color_fragment>
        vec3 an = abs(vPN); vec2 q = an.y > .6 ? vP.xz : an.x > .6 ? vP.zy : vP.xy;
        if (vFinish > 2.5) { float row = floor(q.y * 5.), t = texture2D(uNoise, vec2(floor(q.x * 3. + mod(row, 2.) * .5), row) * .137).a; diffuseColor.rgb *= .75 + .5 * t; diffuseColor.rgb *= 1. - .35 * smoothstep(.85, 1., fract(q.y * 5.)); }
        else if (vFinish > 1.5) {
          vec2 b = vec2(q.x * 2.2 + mod(floor(q.y * 4.5), 2.) * .5, q.y * 4.5), at = abs(fract(b) - .5);
          float n = texture2D(uNoise, floor(b) * .173 + .1).r, g = texture2D(uNoise, q * .9).a;
          diffuseColor.rgb *= (.62 + .75 * n) * (.75 + .5 * g) * mix(.45, 1., 1. - smoothstep(.40, .49, max(at.x, at.y)));
        } else if (vFinish > .5) { float g = texture2D(uNoise, vec2(q.x * .35, q.y * 3.1)).b; diffuseColor.rgb *= .62 + .7 * g; }`]]
    });
  }

  // ---------------------------------------------------------------- land

  // Inside the bounds (and a bit past them) this is exactly WP.course.heightAt. Further out it becomes hills, shore, then sea.
  function land(x, z) {
    const b = C.bounds;
    const d = Math.hypot(Math.max(b.minX - x, x - b.maxX, 0), Math.max(b.minZ - z, z - b.maxZ, 0));
    const h = C.heightAt(x, z);
    if (d < 14) return h;
    const inland = Math.max(smooth(b.minX + 40, b.minX - 50, x), smooth(b.minZ + 25, b.minZ - 45, z) * smooth(125, 45, x));
    const wob = Math.sin(x * 0.021 + 1.3) * Math.cos(z * 0.017) + 0.5 * Math.sin(x * 0.05 - z * 0.043);
    const reach = 66 + 16 * wob + 112 * inland;
    const hill = inland * smooth(14, 95, d) * (15 + 8 * wob);
    return lerp(h + hill, SEA - 5, smooth(reach * 0.36, reach, d));
  }
  // Playing surface including the lake, for draping things.
  function topAt(x, z) { const h = C.heightAt(x, z); return h < C.waterLevel ? C.waterLevel : h; }

  // Grid lines that crowd together around the green and bunkers and spread out past the bounds.
  function gridLines(min, max, lo, hi, fine) {
    const out = [min];
    let p = min;
    while (p < max) {
      let step = 1.4 + Math.max(lo - p, p - hi, 0) * 0.10;
      for (const f of fine) step = Math.min(step, 0.32 + Math.max(f[0] - p, p - f[1], 0) * 0.16);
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
    // Distances rather than colours: the shader finds the borders itself, so they stay sharp at any zoom, even from 1 m samples.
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
      uField: val(data(field, fw, fd, THREE.RGBAFormat)), uHeight: val(data(heights, hw, hd, THREE.RedFormat)),
      uDecal: val(null), uShadow: val(null),
      uMap: val(new THREE.Vector4(MAP.x, MAP.z, 1 / MAP.w, 1 / MAP.d)), uShadeMap: val(new THREE.Vector4(SHADE.x, SHADE.z, 1 / SHADE.w, 1 / SHADE.d)),
      uTee: val(new THREE.Vector4(C.tee.x, C.tee.z, half2.w, half2.d)), uStartZ: val(C.fairwayStartZ),
      uRough: val(lin(COL.rough)), uDeep: val(lin(COL.deep)), uFairway: val(lin(COL.fairway)), uGreen: val(lin(COL.green)), uFringe: val(lin(COL.fringe)), uTeeCol: val(lin(COL.tee))
    });
  }

  // The cart path runs down the left, just outside the rough, bending round the trees.
  function cartPath(trees) {
    const pts = [{ x: -34, z: 88 }, { x: -20, z: 52 }, { x: -14.5, z: 22 }];
    const P = C.path;
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(l / 9);
      for (let j = 0; j < n; j++) {
        const t = j / n, off = lerp(a.w, b.w, t) + 15;
        pts.push({ x: lerp(a.x, b.x, t) + (b.z - a.z) / l * off, z: lerp(a.z, b.z, t) - (b.x - a.x) / l * off });
      }
    }
    pts.push({ x: 48, z: -352 }, { x: 34, z: -382 }, { x: 2, z: -408 }, { x: -24, z: -424 });
    let line = pts;
    for (let pass = 0; pass < 2; pass++) {     // resample finer, then settle
      const out = [];
      for (let i = 0; i < line.length - 1; i++) out.push(line[i], { x: (line[i].x + line[i + 1].x) / 2, z: (line[i].z + line[i + 1].z) / 2 });
      out.push(line[line.length - 1]); line = out;
      for (let k = 0; k < 50; k++) for (let i = 1; i < line.length - 1; i++) {
        const p = line[i], a = line[i - 1], b = line[i + 1];
        p.x += ((a.x + b.x) / 2 - p.x) * 0.4; p.z += ((a.z + b.z) / 2 - p.z) * 0.4;
        for (const t of trees) { const dx = p.x - t.x, dz = p.z - t.z, d = Math.hypot(dx, dz) || 1, r = t.trunkR + 2.3; if (d < r) { p.x += dx / d * (r - d) * 0.8; p.z += dz / d * (r - d) * 0.8; } }
        const f = C.nearest(p.x, p.z), gap = f.d - f.w - 10; // never onto the fairway side of the rough
        if (gap < 0 && p.z < -10 && p.z > -330) p.x += gap * 0.3;
      }
    }
    return line;
  }

  // Cart path, fallen petals and bare woodland floor. Drawn soft, then given ragged natural edges in the shader.
  function bakeDecals(trees, path) {
    const S = 3;
    U.uDecal.value = canvas(Math.round(SHADE.w * S), Math.round(SHADE.d * S), (g, w, h) => {
      const rnd = seeded(5);
      g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.globalCompositeOperation = 'lighter';
      const X = x => (x - SHADE.x) * S, Z = z => (z - SHADE.z) * S;
      const blob = (x, z, r, rgb, core) => {
        const gr = g.createRadialGradient(X(x), Z(z), r * S * core, X(x), Z(z), r * S);
        gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(1, `rgba(${rgb},0)`);
        g.fillStyle = gr; g.beginPath(); g.arc(X(x), Z(z), r * S, 0, TAU); g.fill();
      };
      for (const t of trees) {
        blob(t.x + rnd() - 0.5, t.z + rnd() - 0.5, t.canopyR * (t.kind === 'pine' ? 1.5 : 1.15), t.kind === 'pine' ? '0,0,170' : '0,0,120', 0.1);
        if (t.kind === 'sakura') blob(t.x + rnd() * 2 - 1, t.z + rnd() * 2 - 1, t.canopyR * 1.6, '0,200,0', 0.2);
      }
      g.globalCompositeOperation = 'lighten'; g.lineJoin = g.lineCap = 'round';
      for (const [wide, tone] of [[4.6, 70], [3.8, 120], [3.0, 175], [2.3, 230], [1.6, 255]]) {
        g.strokeStyle = `rgb(${tone},0,0)`; g.lineWidth = wide * S; g.beginPath();
        path.forEach((p, i) => i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))); g.stroke();
      }
    }, { flipY: false });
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
      let x = xs[i], z = zs[j];
      // The ground has a sharp crease round each bunker. Pull the nearest points onto it, or the lip would be cut off.
      for (const k of C.bunkers) {
        const far = Math.hypot(x - k.x, z - k.z); if (far > 11) continue;
        const e = C.ell(k, x, z); if (e > 0.5 && far * Math.abs(1 / e - 1) < 0.17) { x = k.x + (x - k.x) / e; z = k.z + (z - k.z) / e; break; }
      }
      pos[o] = x; pos[o + 1] = land(x, z); pos[o + 2] = z;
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

    const mat = standard('ground', { roughness: 0.95 }, {
      uniforms: { uPin: val(new THREE.Vector3(C.pin.x, C.pin.z, C.cupRadius)), uSeaY: val(SEA), uLakeY: val(C.waterLevel), uSand: val(lin(COL.bunker)), uBounds: val(new THREE.Vector4(b.minX, b.minZ, b.maxX, b.maxZ)) },
      vHead: 'varying vec3 vW, vGN;',
      vertex: [['#include <begin_vertex>', '#include <begin_vertex>\nvW = position; vGN = normal;']],
      fHead: `varying vec3 vW, vGN;
        uniform sampler2D uGrass; uniform vec3 uPin, uSand; uniform vec4 uBounds; uniform vec2 uDrift; uniform float uSeaY, uLakeY;
        ${NOISE}
        float inside(float d) { float w = fwidth(d) * .75 + 1e-5; return 1. - smoothstep(-w, w, d); }
        ${GROUND.replace(/step\((teeEdge\(p\)|fairEdge\(p, f\)), 0\.\)/g, 'inside($1)').replace(/step\(f\.g, ([\d.]+)\)/g, 'inside(f.g - $1)')}`,
      fragment: [
        ['#include <color_fragment>', `
        vec2 p = vW.xz;
        if (distance(p, uPin.xy) < uPin.z) discard;
        vec2 dx = dFdx(p), dy = dFdy(p); float px = length(abs(dx) + abs(dy));   // metres per pixel
        vec4 f = texture2D(uField, mapUv(p)), decal = texture2D(uDecal, shadeUv(p)), grit = texture2D(uNoise, p * 1.7);
        float rag = grit.a - .5; f += rag * vec4(.28, .022, .03, 0.);             // turf never ends on a ruled line
        vec3 c = turf(p, f, smoothstep(.1, 2.5, px));
        float mown = max(max(inside(fairEdge(p, f)), inside(teeEdge(p))), inside(f.g - 1.22)), putt = inside(f.g - 1.);

        // Real blades up close, clumps from standing height, plain colour far away.
        float size = putt > .5 ? .19 : mown > .5 ? .33 : 1.05;
        float mean = textureLod(uGrass, vec2(.5), 10.).b;
        vec4 g1 = textureGrad(uGrass, p / size, dx / size, dy / size);
        vec2 p2 = mat2(.6, .8, -.8, .6) * p / (size * 4.3); vec4 g2 = texture2D(uGrass, p2);
        float tuft = texture2D(uNoise, p * (mown > .5 ? .55 : .23)).g - .5;
        float deepG = 1. - mown;
        c *= 1. + (g1.b / mean - 1.) * mix(.55, .75, deepG) + (g2.b / mean - 1.) * mix(.16 - .10 * putt, .42, deepG) * (1. - smoothstep(.04, .14, px)) + tuft * mix(.22, .75, deepG) + (texture2D(uNoise, p * .19).a - .5) * .22;
        c = mix(c, c * vec3(1.22, 1.08, .72), (g1.a - .5) * .7);
        vec2 tilt = (g1.rg * 2. - 1.) * mix(.55, .9, deepG) + (g2.rg * 2. - 1.) * .3;
        float rough_ = .93, ao = 1.;

        // Woodland floor and petals.
        float wild = step(1.22, f.g) * step(1.02, f.b) * step(4., f.r);
        float litter = smoothstep(.30, .62, decal.b * 1.25 + (grit.g - .5) * .5 + rag * .7) * wild;
        c = mix(c, mix(vec3(.15, .095, .05), vec3(.27, .17, .085), grit.b) * (.7 + .7 * grit.a), litter * .8);
        vec2 cell = p * 13., id = floor(cell), at = fract(cell) - .5; float a = hash(id) * 6.28;
        at = mat2(cos(a), -sin(a), sin(a), cos(a)) * (at + (vec2(hash(id + 3.), hash(id + 11.)) - .5) * .6);
        float petal = step(hash(id + 7.), decal.g * .5) * (1. - smoothstep(.17, .24, length(at * vec2(1., 1.7))));
        c = mix(c, vec3(.78, .56, .60), step(1.22, f.g) * step(1., f.b) * mix(decal.g * .12, petal * .85, 1. - smoothstep(.01, .05, px)));

        // Cart path: pale rolled gravel.
        float lane = smoothstep(.60, .66, decal.r + rag * .35) * wild;
        vec3 gravel = vec3(.44, .385, .30) * (.72 + .55 * texture2D(uNoise, p * 4.3).a) * (.85 + .3 * grit.r);
        c = mix(c * mix(1., .72, smoothstep(.25, .6, decal.r) * wild), gravel, lane); tilt *= 1. - lane * .85;

        // Bunkers: soil lip under the turf, then raked sand.
        if (f.b < 1.6) {
          vec2 u = mapUv(p); float e = .6;
          vec2 grad = vec2(textureLod(uField, u + vec2(e, 0.) * uMap.zw, 0.).b - textureLod(uField, u - vec2(e, 0.) * uMap.zw, 0.).b,
                           textureLod(uField, u + vec2(0., e) * uMap.zw, 0.).b - textureLod(uField, u - vec2(0., e) * uMap.zw, 0.).b) / (2. * e);
          float slope = max(length(grad), .02), m = (f.b - 1.) / slope;           // metres from the edge, negative in the sand
          float sandy = 1. - smoothstep(-px * .7 - .005, px * .7 + .005, m), soil = 1. - smoothstep(-.12, -.05, m + rag * .22);
          vec4 fine = texture2D(uNoise, p * 6.1);
          float dune = texture2D(uNoise, p * .11).r;
          vec3 s = uSand * vec3(.70, .65, .56) * (.80 + .20 * dune) * (.86 + .28 * fine.a) * (.95 + .1 * grit.a);
          vec2 way = normalize(grad + .001); float wave = f.b / slope * 52. + (texture2D(uNoise, p * .21).g - .5) * 26., keep = (1. - smoothstep(.02, .10, px));
          vec2 sandTilt = way * cos(wave) * .20 * keep * smoothstep(-.25, -.7, m) + (texture2D(uNoise, p * 2.6 + .5).rg - .5) * .55;
          s *= 1. + .06 * sin(wave) * keep;
          vec3 earth = vec3(.15, .10, .055) * (.6 + .9 * fine.a);
          c *= mix(1., .62, (1. - smoothstep(0., .35, m)) * step(0., m));
          c = mix(c, mix(earth, s, soil), sandy); tilt = mix(tilt, sandTilt, sandy); ao *= mix(1., mix(.55, 1., smoothstep(-.05, -.9, m)), sandy); rough_ = mix(rough_, .97, sandy);
        }

        // Water's edge: damp soil round the lake, sand and shingle by the sea.
        float wob = texture2D(uNoise, p * .09).g - .5;
        float bank = (1. - smoothstep(.0, .34 + wob * .5, vW.y - uLakeY)) * step(f.a, 1.12);
        c = mix(c, vec3(.13, .105, .06) * (.6 + .9 * grit.a), bank * .85); tilt *= 1. - bank * .6; rough_ = mix(rough_, .55, bank);
        float beach = (1. - smoothstep(-.2, .2, vW.y - uSeaY - 1.5 - wob * 5.)) * step(4., max(max(uBounds.x - p.x, p.x - uBounds.z), max(uBounds.y - p.y, p.y - uBounds.w)));
        vec3 shingle = mix(uSand * vec3(.72, .70, .68), vec3(.26, .25, .24), smoothstep(.45, .6, grit.b)) * (.7 + .6 * grit.a);
        c = mix(c, shingle * mix(1., .55, smoothstep(.9, .1, vW.y - uSeaY)), beach); tilt *= 1. - beach * .5;

        diffuseColor.rgb = max(c, 0.);
        vec2 su = shadeUv(p); float soft = .00035;
        float shade = (texture2D(uShadow, su).r * 2. + texture2D(uShadow, su + vec2(soft, 0.)).r + texture2D(uShadow, su - vec2(soft, 0.)).r + texture2D(uShadow, su + vec2(0., soft)).r + texture2D(uShadow, su - vec2(0., soft)).r) / 6.;
        ao *= 1. - .45 * smoothstep(.1, .9, textureLod(uShadow, su, 5.).r);
        float cloud = .42 * smoothstep(.50, .66, textureLod(uNoise, (p - uDrift * 2.) * .0023, 2.).g);`],
        ['#include <roughnessmap_fragment>', 'float roughnessFactor = rough_;'],
        ['#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(normalize(vGN + vec3(tilt.x, 0., tilt.y)), 0.)).xyz);'],
        ['#include <lights_fragment_end>', `#include <lights_fragment_end>
        float lit = (1. - shade) * (1. - cloud);
        reflectedLight.directDiffuse *= lit; reflectedLight.directSpecular *= lit * .35; reflectedLight.indirectSpecular *= .35;
        reflectedLight.indirectDiffuse *= ao;`]
      ]
    });
    terrainMesh = new THREE.Mesh(g, mat);
    terrainMesh.receiveShadow = true;
    scene.add(terrainMesh);
  }

  // ---------------------------------------------------------------- sky and distance

  function bakeSky() {
    // 256 x 256 random numbers laid out so one lookup reads two layers of 3D noise.
    const n = 256, rnd = seeded(77), base = new Uint8Array(n * n), px = new Uint8Array(n * n * 4);
    for (let i = 0; i < n * n; i++) base[i] = Math.floor(rnd() * 256);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const o = (y * n + x) * 4; px[o] = base[((y + 239) % n) * n + (x + 37) % n]; px[o + 1] = base[y * n + x]; px[o + 3] = 255; }
    const t = new THREE.DataTexture(px, n, n, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
    U.uTurn = val(0); U.uPano = val(null);
    U.uPano.value = bakeTexture(6144, 1024, { wrapT: THREE.ClampToEdgeWrapping }, `
      uniform sampler2D uRnd; uniform vec3 uSun, uTop, uLow;
      float n3(vec3 x) { vec3 p = floor(x), f = fract(x); f = f * f * (3. - 2. * f); vec2 uv = p.xy + vec2(37., 239.) * p.z + f.xy; vec2 rg = textureLod(uRnd, (uv + .5) / 256., 0.).yx; return mix(rg.x, rg.y, f.z); }
      float cloud(vec3 p, int oct) {                       // p in km
        float h = (p.y - 1.1) / 1.5; if (h < 0. || h > 1.) return 0.;
        float cover = n3(p * vec3(.32, 0., .32) + 11.) * .62 + n3(p * vec3(.85, 0., .85) + 5.) * .38;
        float d = 0., a = .5; vec3 q = p * 1.35;
        for (int i = 0; i < oct; i++) { d += a * n3(q); q = q * 2.17 + 7.3; a *= .5; }
        float shape = smoothstep(.50, .80, cover) * smoothstep(0., .12, h) * (1. - smoothstep(.25, 1., h));
        return clamp((d - .80 + shape * .62) * 3.2, 0., 1.);
      }
      void main() {
        float e = vUv.y * vUv.y * 1.5708, a = (vUv.x - .5) * 6.28318; vec3 d = vec3(sin(a) * cos(e), sin(e), -cos(a) * cos(e));
        float s = max(dot(d, uSun), 0.), up = d.y;
        vec3 sky = mix(uLow, uTop, 1. - exp(-up * 3.4)); sky = mix(sky, uTop * vec3(.62, .76, .92), smoothstep(.35, 1., up));
        sky = mix(sky, vec3(.70, .83, .95), exp(-up * 13.) * .65);                     // milky horizon
        sky += vec3(1., .82, .58) * (pow(s, 6.) * .10 + pow(s, 40.) * .22);
        // High thin streaks.
        vec2 c = d.xz / (up + .12); float ci = 0., w = .5; vec3 q = vec3(c.x * 1.1 + c.y * .4, c.y * 3.1, 3.);
        for (int i = 0; i < 5; i++) { ci += w * n3(q); q = q * 2.03 + vec3(1.7, 3.1, 0.); w *= .5; }
        sky = mix(sky, vec3(1.02, 1.03, 1.05), smoothstep(.50, .86, ci) * .55 * smoothstep(.03, .25, up));
        // Cumulus, marched through and lit from the sun.
        if (up > .012) {
          float t0 = 1.1 / up, t1 = min(2.6 / up, t0 + 14.), dt = (t1 - t0) / 56., t = t0 + dt * fract(sin(dot(gl_FragCoord.xy, vec2(12.98, 78.23))) * 43758.5);
          float T = 1.; vec3 sum = vec3(0.); float phase = .75 + .9 * pow(s, 8.), first = 0.;
          for (int i = 0; i < 56; i++) {
            vec3 p = d * t; float den = cloud(p, 6);
            if (den > .01) {
              if (first == 0.) first = t;
              float od = 0.; for (int j = 1; j <= 5; j++) od += cloud(p + uSun * float(j) * .13, 4) * .13;
              float h = clamp((p.y - 1.1) / 1.5, 0., 1.);
              vec3 light = vec3(1.75, 1.64, 1.48) * phase * (exp(-od * 4.2) * .75 + exp(-od * .9) * .30) + mix(vec3(.54, .61, .70), vec3(.72, .82, .94), h);
              float ab = exp(-den * dt * 9.); sum += T * (1. - ab) * light; T *= ab; if (T < .02) break;
            }
            t += dt;
          }
          float far = exp(-max(first - 3., 0.) * .055);
          sky = mix(sky, sum + sky * T, far);
        }
        gl_FragColor = vec4(sky, 1.);
      }`, { uRnd: val(t), uTop: val(new THREE.Color(0.060, 0.225, 0.62)), uLow: val(new THREE.Color(0.38, 0.60, 0.88)) }, 12);
    t.dispose();

    sky = new THREE.Mesh(new THREE.SphereGeometry(4600, 48, 24), shader({
      side: THREE.BackSide, depthWrite: false,
      vertex: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      uniforms: { uGain: val(1) },
      fragment: `varying vec3 vD; uniform vec3 uSun; uniform float uGain; ${SKY}
        void main() {
          vec3 d = normalize(vD), c = skyAt(d, 0.) * uGain; float s = max(dot(d, uSun), 0.);
          c += vec3(1., .90, .72) * (smoothstep(.99955, .9998, s) * 14. + pow(s, 900.) * 1.2);
          gl_FragColor = vec4(c, 1.);
          #include <out>
        }`
    }));
    sky.frustumCulled = false; sky.renderOrder = -10; scene.add(sky);

    // Reflections and fill light on every physical material come from this same sky.
    const pm = new THREE.PMREMGenerator(renderer), s = new THREE.Scene(), tone = renderer.toneMapping;
    s.add(sky); renderer.toneMapping = THREE.NoToneMapping; sky.material.uniforms.uGain.value = 0.62; // keeps shadows properly dark next to the sun
    const lower = new THREE.Mesh(new THREE.SphereGeometry(4000, 24, 8, 0, TAU, Math.PI / 2, Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.105, 0.110, 0.075), side: THREE.BackSide }));
    s.add(lower);
    scene.environment = pm.fromScene(s, 0, 1, 6000).texture;
    renderer.toneMapping = tone; scene.add(sky); sky.material.uniforms.uGain.value = 1; lower.geometry.dispose(); lower.material.dispose(); pm.dispose();
  }

  // Ranges of wooded mountains round the bay, one behind another.
  function buildMountains() {
    const N = 420, R = 26, pos = [], idx = [], rnd = seeded(9), seed = Array.from({ length: 12 }, () => rnd() * TAU);
    const noise = (a, r) => {                  // smooth in angle and wraps round
      let v = 0;
      const f = [3, 5, 8, 13, 21, 34, 55, 89], w = [1, 0.8, 0.62, 0.42, 0.28, 0.18, 0.11, 0.07];
      for (let i = 0; i < f.length; i++) v += w[i] * (1 - Math.abs(Math.sin(a * f[i] * 0.5 + seed[i] + r * (0.0011 + i * 0.0007) * (i % 2 ? 1 : -1)))) ;
      return v / 3.48;
    };
    const ranges = [[1050, 260, 95], [1750, 420, 235], [2900, 620, 430]]; // distance, width, height
    for (let j = 0; j <= R; j++) for (let i = 0; i <= N; i++) {
      const a = i / N * TAU, r = 700 + Math.pow(j / R, 1.35) * 3100, x = Math.sin(a) * r + 30, z = -Math.cos(a) * r - 170;
      // Open water to the right of the hole and behind the tee.
      const open = smooth(0.35, 1.0, Math.cos(a - 1.95)) * 0.93;
      let h = 0; const n = noise(a, r);
      for (const [d, w, top] of ranges) h = Math.max(h, top * (0.25 + 1.35 * n) * Math.exp(-Math.pow((r - d) / w, 2)) * (1 - open * (d < 2000 ? 1 : 0.72)));
      pos.push(x, SEA - 14 + h, z);
      if (i < N && j < R) { const k = j * (N + 1) + i, m = k + N + 1; idx.push(k, k + 1, m, k + 1, m + 1, m); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, standard('mountain', { roughness: 1 }, {
      vHead: 'varying vec3 vW;', vertex: [['#include <begin_vertex>', '#include <begin_vertex>\nvW = position;']],
      fHead: 'varying vec3 vW;' + NOISE,
      fragment: [['#include <color_fragment>', `
        vec4 a = texture2D(uNoise, vW.xz * .0016), b = texture2D(uNoise, vec2(vW.x + vW.z, vW.y * 1.5) * .009);
        diffuseColor.rgb = mix(vec3(.045, .072, .028), vec3(.095, .125, .045), a.g) * (.45 + 1.1 * b.a) * (.8 + .4 * b.g);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.26, .25, .22), smoothstep(.60, .74, a.b) * smoothstep(120., 420., vW.y) * .7);`],
      ['#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4((b.rgb - .5) * .9, 0.)).xyz);']]
    }));
    m.frustumCulled = false; scene.add(m);
  }

  // ---------------------------------------------------------------- water

  let lakeMesh, lakeCube;

  function waterMaterial(o) {
    return shader({
      transparent: true, depthWrite: true, fog: true, side: THREE.DoubleSide,
      uniforms: { uClear: val(new THREE.Color(...o.clear)), uDeepCol: val(new THREE.Color(...o.deep)), uSize: val(o.size), uRound: val(null), uLake: val(new THREE.Vector4(C.lake.x, C.lake.z, C.lake.rx * 1.45, C.lake.rz * 1.35)), uIsLake: val(o.lake ? 1 : 0) },
      vertex: `attribute float aDepth; varying vec3 vW; varying float vD;
        #include <fog_pars_vertex>
        void main() { vW = position; vD = aDepth; vec4 mvPosition = viewMatrix * vec4(vW, 1.); gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragment: `varying vec3 vW; varying float vD;
        uniform vec3 uClear, uDeepCol; uniform float uTime, uSize, uIsLake; uniform vec2 uWind; uniform vec4 uLake; uniform sampler2D uWave; uniform samplerCube uRound;
        #include <fog_pars_fragment>
        ${NOISE} ${LIGHT} ${SKY}
        void main() {
          vec2 p = vW.xz / uSize, w = uWind * .02 + vec2(.018, .012); vec3 V = cameraPosition - vW; float dist = length(V); V /= dist;
          vec2 s = (texture2D(uWave, p * .31 + uTime * w).rg + texture2D(uWave, vec2(p.y, -p.x) * .117 - uTime * w * .55).rg * 1.3 + texture2D(uWave, p * .93 - uTime * w.yx * 1.7).rg * .55);
          float calm = mix(.45, 1., texture2D(uNoise, vW.xz * .006 / uSize + uTime * .002).r * 1.6 - .3);      // wind lanes: smooth and ruffled patches
          s *= (.020 + .0065 * length(uWind)) * calm * mix(1., .45, smoothstep(25., 160., dist));
          vec3 N = normalize(vec3(s.x, 1., s.y)), Nr = normalize(vec3(s.x * .55, 1., s.y * .55));
          float nv = max(dot(N, V), .02), F = .02 + .98 * pow(1. - nv, 5.); F = mix(F, min(F, .72), smoothstep(60., 600., dist));
          vec3 R = reflect(-V, Nr); R.y = abs(R.y) + .004;
          vec3 mirror = skyAt(R, 1.5 + 2.5 * smoothstep(20., 200., dist));
          if (uIsLake > .5) {
            // Trees and banks, captured once from the middle of the lake and shifted to suit where we look from.
            vec3 o = vec3((vW.x - uLake.x) / uLake.z, 0., (vW.z - uLake.y) / uLake.w), d = vec3(R.x / uLake.z, 0., R.z / uLake.w);
            float a = dot(d, d) + 1e-6, b = dot(o, d), k = (-b + sqrt(max(b * b - a * (dot(o, o) - 1.), 0.))) / a;
            vec4 round = textureCube(uRound, vec3(vW.x + R.x * k - uLake.x, R.y * k, vW.z + R.z * k - uLake.y), 1.4);
            mirror = mix(mirror, round.rgb / max(round.a, .01), clamp(round.a, 0., 1.));
          }
          float shade = 1. - .5 * texture2D(uNoise, vW.xz * .0023).g;
          float depth = max(vD, 0.) / max(nv, .35);
          vec3 body = mix(uClear, uDeepCol, 1. - exp(-depth * 1.1)) * (SUNLIGHT * max(uSun.y, 0.) + .32) * (.85 + .3 * shade);
          vec3 c = mix(body, mirror, F);
          vec3 H = normalize(V + uSun); float nh = max(dot(normalize(vec3(s.x * 1.6, 1., s.y * 1.6)), H), 0.), wide = mix(900., 180., smoothstep(10., 400., dist));
          c += SUNLIGHT * (pow(nh, wide) * wide * .012) * (.25 + F);
          float lap = uIsLake > .5 ? 0. : (1. - smoothstep(.05, .55, vD + .25 * sin(uTime * .7 + texture2D(uNoise, vW.xz * .02).r * 9.))) * smoothstep(.42, .6, texture2D(uNoise, vW.xz * .16 + uTime * .01).a);
          c = mix(c, vec3(.78, .80, .80), lap * .8);
          gl_FragColor = vec4(c, max(smoothstep(-.02, uIsLake > .5 ? .22 : .5, vD), lap));
          #include <fog_fragment>
          #include <out>
        }`
    });
  }

  function buildWater() {
    U.uWave = val(bakeTexture(512, 512, { anisotropy: 8 }, `
      float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float n2(vec2 p, float w) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); vec2 j = mod(i + 1., w); i = mod(i, w); return mix(mix(h2(i), h2(vec2(j.x, i.y)), f.x), mix(h2(vec2(i.x, j.y)), h2(j), f.x), f.y); }
      float wave(vec2 u) { float v = 0., a = .5, w = 6.; for (int i = 0; i < 5; i++) { v += a * (1. - abs(n2(u * w + float(i) * 3.7, w) * 2. - 1.)); a *= .46; w *= 2.; } return v; }
      void main() { float e = 1. / 512.; vec2 u = vUv; gl_FragColor = vec4((wave(u - vec2(e, 0.)) - wave(u + vec2(e, 0.))) * 22., (wave(u - vec2(0., e)) - wave(u + vec2(0., e))) * 22., wave(u), 1.); }`));

    // Lake: rings and spokes in the ellipse's own frame, so the shoreline is smooth.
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
    lakeMesh = make(pos, dep, idx, waterMaterial({ clear: [0.085, 0.10, 0.048], deep: [0.012, 0.042, 0.042], size: 3.2, lake: true }), 1);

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
    make(P, D, I, waterMaterial({ clear: [0.09, 0.15, 0.12], deep: [0.016, 0.062, 0.088], size: 9 }), 0);
  }

  // One look round from the middle of the lake, reused for its reflections.
  function captureLake(hide) {
    const rt = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const cam = new THREE.CubeCamera(0.5, 5000, rt); cam.position.set(C.lake.x, C.waterLevel + 0.4, C.lake.z);
    const was = hide.map(m => m.visible), clear = renderer.getClearAlpha(); hide.forEach(m => { m.visible = false; });
    renderer.setClearAlpha(0); cam.update(renderer, scene); renderer.setClearAlpha(clear);
    hide.forEach((m, i) => { m.visible = was[i]; });
    lakeCube = rt.texture; lakeMesh.material.uniforms.uRound.value = lakeCube;
  }

  // ---------------------------------------------------------------- trees

  // Four pictures of foliage on one sheet: broadleaf, blossom, pine, shrub.
  const LEAF_CELL = { round: 0, sakura: 1, pine: 2, shrub: 3 };
  function leafSheet() {
    const S = 1024, H = S / 2, rnd = seeded(40), two = [0, 1].map(() => { const c = document.createElement('canvas'); c.width = c.height = S; return c.getContext('2d', { willReadFrequently: true }); });
    const [paint, mask] = two;
    mask.fillStyle = '#000'; mask.fillRect(0, 0, S, S);
    ['#3e5a24', '#e6b9c4', '#2c4527', '#40562a'].forEach((c, i) => { paint.fillStyle = c; paint.fillRect((i % 2) * H, (i >> 1) * H, H, H); });
    const both = f => { f(paint, c => c); f(mask, () => '#fff'); };
    const inCell = (i, f) => both((g, ink) => { g.save(); g.beginPath(); g.rect((i % 2) * H + 3, (i >> 1) * H + 3, H - 6, H - 6); g.clip(); g.translate((i % 2) * H + H / 2, (i >> 1) * H + H / 2); f(g, ink); g.restore(); });
    const hsl = (h, s, l) => `hsl(${h},${s}%,${l}%)`;
    const twigs = (cell, n, reach, color) => { for (let i = 0; i < n; i++) { const a = i / n * TAU + rnd(), r = reach * (0.7 + rnd() * 0.3), b = (rnd() - 0.5) * 60; inCell(cell, (g, ink) => { g.strokeStyle = ink(color); g.lineWidth = 4; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(Math.cos(a) * r * 0.5 + b, Math.sin(a) * r * 0.5 - b, Math.cos(a) * r, Math.sin(a) * r); g.stroke(); }); } };
    const leaves = (cell, n, hue, big, dull) => {
      twigs(cell, 7, 190, '#4a3a28');
      for (let i = 0; i < n; i++) {
        const u = 1 - i / n * 0.92, a = i * 2.39996 + rnd() * 0.6, r = Math.pow(u, 0.62) * 222, len = big * (0.7 + rnd() * 0.55), w = len * (0.24 + rnd() * 0.08), turn = a + (rnd() - 0.5) * 1.7;
        const h = hue + (rnd() - 0.5) * 22, l = 17 + (1 - u) * 9 + rnd() * 15, s = 34 + rnd() * 16 + (dull || 0);
        inCell(cell, (g, ink) => {
          g.translate(Math.cos(a) * r, Math.sin(a) * r); g.rotate(turn);
          g.fillStyle = ink(hsl(h, s, l)); g.beginPath(); g.moveTo(-len / 2, 0); g.quadraticCurveTo(-len * 0.1, -w * 1.5, len / 2, 0); g.quadraticCurveTo(-len * 0.1, w * 1.5, -len / 2, 0); g.fill();
          if (g === paint) { g.fillStyle = hsl(h, s, l * 0.8); g.beginPath(); g.moveTo(-len / 2, 0); g.quadraticCurveTo(-len * 0.1, w * 1.5, len / 2, 0); g.fill(); g.strokeStyle = hsl(h - 6, s, l + 12); g.lineWidth = 1.2; g.beginPath(); g.moveTo(-len / 2, 0); g.lineTo(len / 2, 0); g.stroke(); }
        });
      }
    };
    leaves(0, 175, 74, 40, -9); leaves(3, 150, 84, 46);
    twigs(1, 9, 215, '#4b3432');
    for (let i = 0; i < 150; i++) {            // blossom
      const u = 1 - i / 150 * 0.95, a = i * 2.39996 + rnd(), r = Math.pow(u, 0.66) * 226 * (0.72 + 0.28 * rnd()), q = 14 + rnd() * 9, l = 80 + rnd() * 13 - u * 7, turn = rnd() * 6, squash = 0.65 + rnd() * 0.35;
      inCell(1, (g, ink) => {
        g.translate(Math.cos(a) * r, Math.sin(a) * r); g.rotate(turn); g.scale(1, squash);
        for (let p = 0; p < 5; p++) { g.rotate(TAU / 5); g.fillStyle = ink(hsl(345, 48, l - (p % 2) * 3)); g.beginPath(); g.ellipse(q * 0.62, 0, q * 0.58, q * 0.44, 0, 0, TAU); g.fill(); }
        if (g === paint) { g.fillStyle = hsl(342, 45, 58); g.beginPath(); g.arc(0, 0, q * 0.24, 0, TAU); g.fill(); }
      });
      if (i % 11 === 5) inCell(1, (g, ink) => { g.translate(Math.cos(a) * r * 1.05, Math.sin(a) * r * 1.05); g.rotate(a); g.fillStyle = ink('#7d6a3c'); g.beginPath(); g.ellipse(10, 0, 17, 6, 0, 0, TAU); g.fill(); });
    }
    for (let i = 0; i < 30; i++) {             // pine: tufts of needles along a flat spray, drawn for a card twice as wide as it is high
      const u = i / 30, x = (rnd() * 2 - 1) * 390 * Math.sqrt(1 - u * 0.4), y = 70 - u * 130 + (rnd() - 0.5) * 60, n = 54, lift = -Math.PI / 2 + x / 390 * 0.85;
      for (let k = 0; k < n; k++) {
        const a = lift + (k / n - 0.5) * 3.0 + (rnd() - 0.5) * 0.25, len = 72 + rnd() * 52, l = 13 + u * 9 + rnd() * 13, h = 96 + rnd() * 26;
        inCell(2, (g, ink) => { g.scale(0.5, 1); g.strokeStyle = ink(hsl(h, 27 + u * 8, l)); g.lineWidth = 3.4; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); g.stroke(); });
      }
    }
    const rgb = paint.getImageData(0, 0, S, S), al = mask.getImageData(0, 0, S, S).data;
    for (let i = 0; i < al.length; i += 4) rgb.data[i + 3] = al[i];
    const t = new THREE.DataTexture(new Uint8Array(rgb.data.buffer), S, S, THREE.RGBAFormat);
    Object.assign(t, { colorSpace: THREE.SRGBColorSpace, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4, needsUpdate: true });
    return t;
  }

  // Trunk, boughs, twigs and leaf cards in one geometry, sized for scale 1 so it fills the physics canopy.
  function growTree(kind, seed) {
    const rnd = seeded(seed), pine = kind === 'pine', shrub = kind === 'shrub', cell = LEAF_CELL[kind];
    const t = C.trees.find(o => o.kind === kind), k = t ? t.scale : 1;
    const R = shrub ? 1 : t.canopyR / k, Ry = shrub ? 0.8 : t.canopyRy / k, Y = shrub ? 0.45 : t.canopyY / k, tr = shrub ? 0 : t.trunkR / k;
    const pos = [], nor = [], uv = [], cor = [], inf = [], idx = [];
    const swayAt = y => Math.pow(Math.max(0, y / (Y + Ry)), 1.6) * (Y + Ry) * 0.45;
    const tube = (pts, r0, r1, sides) => {
      const at = pos.length / 3; let run = 0;
      pts.forEach((p, i) => {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], T = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], tl = Math.hypot(...T) || 1;
        const side = Math.abs(T[1] / tl) > 0.9 ? [1, 0, 0] : [0, 1, 0];
        let X = [T[1] * side[2] - T[2] * side[1], T[2] * side[0] - T[0] * side[2], T[0] * side[1] - T[1] * side[0]]; const xl = Math.hypot(...X) || 1; X = X.map(v => v / xl);
        const Z = [(X[1] * T[2] - X[2] * T[1]) / tl, (X[2] * T[0] - X[0] * T[2]) / tl, (X[0] * T[1] - X[1] * T[0]) / tl], r = lerp(r0, r1, i / (pts.length - 1)) * (p[3] || 1);
        if (i) run += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], p[2] - pts[i - 1][2]);
        for (let s = 0; s <= sides; s++) {
          const q = s / sides * TAU, c = Math.cos(q), d = Math.sin(q), n = [X[0] * c + Z[0] * d, X[1] * c + Z[1] * d, X[2] * c + Z[2] * d];
          pos.push(p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r); nor.push(...n); uv.push(s / sides, run); cor.push(0, 0, 0); inf.push(swayAt(p[1]), 1, 0, 0);
          if (i && s) { const v = at + i * (sides + 1) + s, w = v - sides - 1; idx.push(w - 1, w, v - 1, v - 1, w, v); }
        }
      });
    };
    const card = (x, y, z, nx, ny, nz, w, h, roll, ao) => {
      const at = pos.length / 3, l = Math.hypot(nx, ny, nz) || 1, ph = rnd(), sw = swayAt(y), flip = rnd() < 0.5 ? -1 : 1;
      for (let i = 0; i < 4; i++) {
        const cx = i & 1 ? 1 : -1, cy = i & 2 ? 1 : -1;
        pos.push(x, y, z); nor.push(nx / l, ny / l, nz / l); cor.push(cx * w, cy * h, roll); inf.push(sw, ao, 1, ph);
        uv.push((cell % 2) * 0.5 + 0.25 + cx * flip * 0.247, (cell >> 1) * 0.5 + 0.25 - cy * 0.247);
      }
      idx.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
    };
    const curve = (a, b, bend, n) => Array.from({ length: n + 1 }, (_, i) => { const u = i / n, m = Math.sin(u * Math.PI); return [lerp(a[0], b[0], u) + bend[0] * m, lerp(a[1], b[1], u) + bend[1] * m, lerp(a[2], b[2], u) + bend[2] * m]; });

    if (pine) {
      const wx = (rnd() - 0.5) * 1.4, wz = (rnd() - 0.5) * 1.4, top = Y + Ry * 0.93;
      const spine = y => [wx * Math.sin(y * 0.42) * y / top * 0.8, y, wz * Math.sin(y * 0.36 + 1) * y / top * 0.8];
      tube(Array.from({ length: 11 }, (_, i) => { const p = spine(i ? lerp(0.35, top, (i - 1) / 9) : -0.25); return [...p, i === 0 ? 1.45 : 1]; }), tr * 0.92, tr * 0.18, 9);
      let a = rnd() * 6;
      for (let i = 0; i < 4; i++) { const y = 2.4 + rnd() * 2.2, s = spine(y), q = rnd() * TAU, l = 0.3 + rnd() * 0.5; tube(curve(s, [s[0] + Math.cos(q) * l, y + 0.08, s[2] + Math.sin(q) * l], [0, 0, 0], 2), tr * 0.12, 0.012, 4); } // dead stubs
      for (let y = 4.3 + rnd() * 0.7; y < top - 0.35; y += 0.55 + rnd() * 0.62) {
        const env = R * Math.sqrt(Math.max(0.03, 1 - Math.pow((y - Y) / Ry, 2))), low = y < 5.2, n = low ? 1 : 1 + Math.floor(rnd() * 2.4);
        for (let b = 0; b < n; b++) {
          a += 2.05 + rnd() * 0.8;
          const len = env * (0.42 + rnd() * 0.46), up = low ? -0.1 : 0.34 - (top - y) * 0.06 + (rnd() - 0.5) * 0.25, s = spine(y), e = [s[0] + Math.cos(a) * len, y + up * len + 0.1, s[2] + Math.sin(a) * len];
          const pts = curve(s, e, [0, 0.12 * len, 0], 4); tube(pts, tr * lerp(0.24, 0.13, y / top), 0.02, 5);
          for (const [u, m] of [[0.62, 5], [0.98, 7]]) {
            if (len < 0.9 && u < 0.7) continue;
            const i = Math.min(3, Math.floor(u * 4)), f = u * 4 - i, q = pts[i], w = pts[i + 1], c = [0, 1, 2].map(j => lerp(q[j], w[j], f));
            for (let j = 0; j < m; j++) {
              const ox = (rnd() - 0.5) * 1.15, oz = (rnd() - 0.5) * 1.15, oy = 0.12 + (rnd() - 0.45) * 0.20, wide = (0.40 + rnd() * 0.30) * (0.8 + 0.25 * env / R);
              card(c[0] + ox, c[1] + oy, c[2] + oz, Math.cos(a) * u * 0.7 + ox, 1.0, Math.sin(a) * u * 0.7 + oz, wide, wide * (0.40 + rnd() * 0.18), (rnd() - 0.5) * 0.5, lerp(0.5, 1, u) * (0.6 + 0.4 * smooth(0.02, 0.22, oy)));
            }
          }
        }
      }
      for (let i = 0; i < 9; i++) { const s = spine(top - rnd() * 0.7), q = rnd() * TAU; card(s[0] + Math.cos(q) * 0.3, s[1] + 0.1, s[2] + Math.sin(q) * 0.3, Math.cos(q) * 0.5, 1, Math.sin(q) * 0.5, 0.55, 0.30, (rnd() - 0.5) * 0.5, 1); }
    } else if (kind === 'round') {
      // The crown is carved out of 3D noise: lobed outline, hollows where sky shows, leaves thickest near the outside.
      const off = rnd() * 90, lop = rnd() * TAU, stretch = 0.86 + rnd() * 0.22, wx = (rnd() - 0.5) * 1.0, wz = (rnd() - 0.5) * 1.0, tip = Y + Ry * 0.45;
      const hash = (i, j, k) => { const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7 + off) * 43758.5453; return s - Math.floor(s); };
      const noise = (x, y, z) => {
        const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), e = v => v * v * (3 - 2 * v), u = e(x - i), v = e(y - j), w = e(z - k), row = (b, c) => lerp(hash(i, b, c), hash(i + 1, b, c), u);
        return lerp(lerp(row(j, k), row(j + 1, k), v), lerp(row(j, k + 1), row(j + 1, k + 1), v), w);
      };
      // How leafy a spot is: above 0 there are leaves. y is measured from the middle of the crown.
      const leafy = (x, y, z) => {
        const nx = x / R, ny = y / Ry, nz = z / R, d = Math.hypot(nx, ny, nz) + 1e-3, edge = (0.50 + 0.62 * noise(nx / d * 1.9 + 7, ny / d * 1.9 + 3, nz / d * 1.9) + 0.10 * noise(nx / d * 5 + 2, ny / d * 5, nz / d * 5)) * stretch * (1 + 0.14 * Math.cos(Math.atan2(nz, nx) - lop));
        return Math.min((edge - d) * 2.4, (noise(x * 0.82, y * 1.15 + 20, z * 0.82) - 0.455) * 2.6, ny + 0.62 + 0.3 * noise(nx * 2, 5, nz * 2));
      };
      const spine = y => [wx * Math.sin(Math.max(0, y) * 0.55) * y / tip * 0.7, y, wz * Math.sin(Math.max(0, y) * 0.47 + 0.6) * y / tip * 0.7];
      tube(Array.from({ length: 9 }, (_, i) => [...spine(i ? lerp(0.35, tip, (i - 1) / 7) : -0.25), i === 0 ? 1.55 : i === 1 ? 1.12 : 1]), tr * 0.95, tr * 0.16, 10);
      const limbs = []; let made = 0;
      for (let tries = 0; tries < 9000 && made < 440; tries++) {
        const v = rnd() * 2 - 1, a = rnd() * TAU, s = Math.sqrt(1 - v * v), t = 0.34 + 0.70 * Math.sqrt(rnd()), x = Math.cos(a) * s * R * t, y = v * Ry * t, z = Math.sin(a) * s * R * t, f = leafy(x, y, z);
        if (f < 0) continue;
        const g = 0.35, n = [leafy(x - g, y, z) - leafy(x + g, y, z), leafy(x, y - g, z) - leafy(x, y + g, z), leafy(x, y, z - g) - leafy(x, y, z + g)], over = Math.max(0, leafy(x, y + 0.55, z)) + 0.7 * Math.max(0, leafy(x, y + 1.15, z)), l = Math.hypot(...n) || 1;
        const rim = smooth(0.25, 0, f), size = lerp(0.42, 0.25, rim) * (0.75 + rnd() * 0.6);
        card(x, Y + y, z, n[0] / l + x / R * 0.6, n[1] / l + 0.45 + v * 0.4, n[2] / l + z / R * 0.6, size, size, rnd() * TAU, clamp(1.05 - over * 0.85, 0.22, 1) * lerp(0.6, 1, smooth(0.2, 0.75, t)) * (0.85 + 0.15 * rnd()));
        // Every so often a branch grows out to the new leaves: from the trunk at first, later from the nearest limb.
        if (made++ % 13 === 0) {
          const c = [x, Y + y, z]; let from = spine(clamp(c[1] - 0.8 - rnd() * 1.2, Y * 0.36, tip - 0.3)), thick = 0.36;
          if (limbs.length >= 14) { let bd = 1e9; for (const q of limbs) { const d = Math.hypot(q[0] - c[0], (q[1] + 0.4 - c[1]) * 1.3, q[2] - c[2]); if (d < bd) { bd = d; from = q; } } thick = 0.20; }
          const pts = curve(from, c, [(rnd() - 0.5) * 0.5, -0.05 - rnd() * 0.3, (rnd() - 0.5) * 0.5], 4); tube(pts, tr * thick, tr * 0.06, 5); limbs.push(pts[2], pts[3]);
        }
      }

    } else {
      const bloom = kind === 'sakura', clumps = shrub ? 9 : 34, ends = [];

      if (!shrub) {
        const fork = [(rnd() - 0.5) * 0.5, Y * (bloom ? 0.36 : 0.44), (rnd() - 0.5) * 0.5];
        const trunk = curve([0, -0.25, 0], fork, [(rnd() - 0.5) * 0.35, 0, (rnd() - 0.5) * 0.35], 6); trunk[0][3] = 1.55; trunk[1][3] = 1.12;
        tube(trunk, tr * 0.95, tr * 0.66, 10);
        const n = bloom ? 5 : 6;
        for (let i = 0; i <= n; i++) {
          const a = i / n * TAU + rnd() * 0.6, lead = i === n, r = lead ? 0.12 : 0.56 + rnd() * 0.1, e = [Math.cos(a) * R * r, Y + Ry * (lead ? 0.5 : -0.12 + rnd() * 0.42), Math.sin(a) * R * r];
          const pts = curve(fork, e, [(rnd() - 0.5) * 0.5, bloom ? 0.05 : -0.25, (rnd() - 0.5) * 0.5], 5);
          tube(pts, tr * (lead ? 0.52 : 0.44), tr * 0.13, 6); ends.push(...pts.slice(2));
        }
      }
      for (let c = 0; c < clumps; c++) {
        const v = 1 - 2 * (c + 0.5) / clumps, a = c * 2.39996 + rnd() * 0.3, s = Math.sqrt(1 - v * v);
        if (v < (shrub ? -0.2 : -0.70) || (!shrub && rnd() < 0.16)) continue;
        const f = shrub ? 0.48 + rnd() * 0.2 : 0.52 + rnd() * 0.36, x = Math.cos(a) * s * R * f, y = Y + v * Ry * f, z = Math.sin(a) * s * R * f, r = (shrub ? 0.5 : bloom ? 0.84 : 0.92) * (0.62 + rnd() * 0.72);
        if (!shrub) {
          let best = ends[0], bd = 1e9; for (const e of ends) { const d = Math.hypot(e[0] - x, e[1] - y, e[2] - z); if (d < bd) { bd = d; best = e; } }
          tube(curve(best, [x, y, z], [0, 0.12, 0], 2), tr * 0.12, 0.012, 4);
        }
        const n = shrub ? 6 : bloom ? 10 : 12;
        for (let i = 0; i < n; i++) {
          const q = 1 - 2 * (i + 0.5) / n, b = i * 2.39996 + c, w = Math.sqrt(1 - q * q), ox = Math.cos(b) * w * r * 0.72, oy = q * r * 0.52, oz = Math.sin(b) * w * r * 0.72;
          const px = x + ox, py = y + oy, pz = z + oz, rel = Math.hypot(px / R, (py - Y) / Ry, pz / R), size = (shrub ? 0.40 : bloom ? 0.62 : 0.70) * (0.7 + rnd() * 0.65);
          card(px, Math.max(py, shrub ? 0.12 : 0), pz, px / R * 0.6 + ox / r * 1.0, (py - Y) / Ry * 0.6 + oy / r * 1.3 + 0.25, pz / R * 0.6 + oz / r * 1.0, size, size, rnd() * TAU, lerp(0.30, 1, smooth(0.35, 0.98, rel)) * lerp(0.62, 1, smooth(-1, 0.4, (py - Y) / Ry + q * 0.3)));
        }
      }
    }
    return { R, Ry, Y, pos: new Float32Array(pos), nor: new Float32Array(nor), uv: new Float32Array(uv), cor: new Float32Array(cor), inf: new Float32Array(inf), idx: new Uint32Array(idx) };
  }

  // Per tree: aPos = foot and scale, aRnd = turn, tint, impostor picture, spare.
  const TREE = `
    attribute vec3 aCorner; attribute vec4 aInfo, aPos, aRnd;   // aInfo: sway, light reaching it, part (0 wood, 1 leaf), phase
    uniform float uTime; uniform vec2 uWind;
    vec3 spun(vec3 v) { float c = cos(aRnd.x), s = sin(aRnd.x); return vec3(c * v.x + s * v.z, v.y, c * v.z - s * v.x); }
    vec3 treePoint(vec3 right, vec3 up) {
      float k = aPos.w, ph = dot(aPos.xz, vec2(.13, .17)), gust = sin(uTime * 1.1 + ph) * .55 + sin(uTime * 2.3 + ph * 1.9 + position.y * .5) * .3;
      float own = fract(aRnd.x * 1.9), way = aRnd.x * 5.3;                      // every tree has its own height, spread and lean
      vec3 q = position * vec3(mix(1.07, .94, own), .90 + .22 * own, mix(1.07, .94, own)), w = aPos.xyz + (spun(q) + vec3(cos(way), 0., sin(way)) * q.y * .055 * fract(aRnd.x * 7.7)) * k;
      w.xz += (uWind * (.010 + .012 * gust) + vec2(gust, -gust) * .012) * aInfo.x;
      if (aInfo.z > .5) {
        float a = aCorner.z + sin(uTime * (1.6 + fract(aInfo.w * 7.)) + aInfo.w * 40.) * (.025 + .014 * length(uWind));
        vec2 c = mat2(cos(a), sin(a), -sin(a), cos(a)) * vec2(aCorner.x, mix(aCorner.y, sign(aCorner.y) * abs(aCorner.x), smoothstep(.1, .8, abs(cross(right, up).y)))) * k;   // flat sprays look round from above
        w += right * c.x + up * c.y;
      }
      return w;
    }`;
  const LOD = [105, 130];                        // metres: real trees hand over to flat pictures of trees between these

  function treeGeometry(shape, list) {
    const g = new THREE.InstancedBufferGeometry(), put = (n, a, s) => g.setAttribute(n, new THREE.BufferAttribute(a, s));
    put('position', shape.pos, 3); put('normal', shape.nor, 3); put('uv', shape.uv, 2); put('aCorner', shape.cor, 3); put('aInfo', shape.inf, 4); g.setIndex(new THREE.BufferAttribute(shape.idx, 1));
    const p = new Float32Array(list.length * 4), r = new Float32Array(list.length * 4);
    list.forEach((t, i) => { p.set([t.x, t.y - 0.04, t.z, t.scale], i * 4); r.set([t.turn, t.tint, t.look, t.low || 0], i * 4); });
    g.setAttribute('aPos', new THREE.InstancedBufferAttribute(p, 4)); g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(r, 4)); g.instanceCount = list.length;
    return g;
  }

  const DITHER = 'float dither = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(.06711056, .00583715))));';
  // Leaves thin out in smaller mip levels; this keeps distant crowns as full as near ones.
  const LEAF_ALPHA = `float leafAlpha(sampler2D t, vec2 uv, float a, float size, float fill) {
      vec2 dx = dFdx(uv * size), dy = dFdy(uv * size); float lod = max(0., .5 * log2(max(dot(dx, dx), dot(dy, dy))));
      a *= 1. + lod * fill; return clamp((a - .5) / max(fwidth(a), .0001) + .5, 0., 1.);
    }`;
  const LEAF_TINT = `vec3 leafTint(float t, float light, float vary) {
      vec3 c = mix(vec3(.80, .96, .90), vec3(1.22, 1.04, .72), fract(t * 7.3)) * (.80 + .36 * t) * mix(vec3(.58, .68, .72), vec3(1.38, 1.30, 1.02), light);
      return mix(vec3(.88 + .2 * t), c, vary);
    }`;
  const LEAF_LIGHT = `
        vec3 Nw = normalize(vTN), Vw = normalize(cameraPosition - vTW); float ndl = dot(Nw, uSun);
        reflectedLight.directDiffuse *= vLight.x; reflectedLight.directSpecular *= vLight.x * .25; reflectedLight.indirectSpecular *= vLight.y * .3; reflectedLight.indirectDiffuse *= vLight.y;
        // Sun shining through the leaves towards us.
        reflectedLight.directDiffuse += isLeaf * diffuseColor.rgb * glowTint * SUNLIGHT * vLight.x * (.30 * max(.35 - ndl, 0.) + .85 * pow(max(dot(-Vw, uSun), 0.), 5.));`;

  function treeMaterial(shape, kind) {
    const m = standard('tree', { roughness: 0.85 }, {
      uniforms: { uCanopy: val(new THREE.Vector3(shape.R, shape.Ry, shape.Y)), uThick: val({ pine: 0.20, sakura: 0.30, round: 0.24, shrub: 0.9 }[kind]), uFar: val(kind === 'shrub' ? 0.8 : 1), uVary: val(kind === 'sakura' ? 0.25 : 1), uFill: val(kind === 'round' ? 0.13 : 0.28), uGlow: val(new THREE.Vector3(...(kind === 'sakura' ? [1.0, 0.86, 0.9] : [1.25, 1.35, 0.45]))), uBark: val(new THREE.Vector3(...({ pine: [0.19, 0.115, 0.075], sakura: [0.085, 0.062, 0.055] }[kind] || [0.135, 0.105, 0.078]))) },
      vHead: `${TREE} uniform vec3 uCanopy, uSun, uBall; uniform float uThick, uFar, uBallOn;
        varying vec2 vTuv; varying vec3 vTN, vTW; varying vec4 vMisc; varying vec2 vLight;`,
      vertex: [
        ['#include <beginnormal_vertex>', `
        vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]), camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 root = aPos.xyz, treeP = treePoint(camR, camU), objectNormal = spun(normal); float k = aPos.w;
        vTuv = uv; vTN = objectNormal; vTW = treeP;
        // How much foliage the sunlight crosses before it gets here.
        vec3 size = uCanopy.xyx * k, mid = root + vec3(0., uCanopy.z * k, 0.), q = (treeP - mid) / size, sd = uSun / size;
        float qa = dot(sd, sd), qb = dot(q, sd), qc = dot(q, q) - 1., disc = qb * qb - qa * qc, path = disc > 0. ? max((-qb + sqrt(disc)) / qa - max((-qb - sqrt(disc)) / qa, 0.), 0.) : 0.;
        vLight = vec2(exp(-path * uThick), aInfo.y);
        // Trees fade when they hide the ball or the camera is inside them.
        vec3 toBall = uBall - cameraPosition, toMid = mid - cameraPosition; float rad = max(size.x, .1), len = max(length(toBall), .01), along = dot(toMid, toBall) / len, off = length(toMid - toBall / len * along);
        float fade = (1. - smoothstep(rad * .9, rad * 1.35, off)) * smoothstep(0., 1., along) * (1. - smoothstep(len - rad, len + rad * .2, along)) * uBallOn;
        vec2 flatBall = toBall.xz, flatRoot = root.xz - cameraPosition.xz; float fl = max(length(flatBall), .01), ft = dot(flatRoot, flatBall) / fl;
        fade = max(fade, (1. - smoothstep(1.3, 1.9, length(flatRoot - flatBall / fl * ft))) * step(0., ft) * (1. - smoothstep(fl - .4, fl + .2, ft)) * (1. - smoothstep(2., 5., uBall.y - root.y)) * uBallOn);
        fade = max(fade, 1. - smoothstep(rad * .9, rad + 2.5, length(toMid)));
        float swap = mix(${LOD[0].toFixed(1)}, ${LOD[1].toFixed(1)}, fract(aPos.x * 1.37 + aPos.z * 2.11)) * uFar, gone = smoothstep(swap, swap + 3., distance(root.xz, cameraPosition.xz));
        vMisc = vec4(fade * .93, gone, aInfo.z, aRnd.y);
        if (gone >= 1.) treeP = root;`],
        ['#include <begin_vertex>', 'vec3 transformed = treeP;']],
      fHead: `uniform sampler2D uLeaf; uniform vec3 uGlow, uBark; uniform float uVary, uFill; ${LEAF_TINT} varying vec2 vTuv; varying vec3 vTN, vTW; varying vec4 vMisc; varying vec2 vLight; ${NOISE} ${LIGHT} ${LEAF_ALPHA}`,
      fragment: [
        ['#include <color_fragment>', `
        ${DITHER} if (dither < vMisc.x || dither < vMisc.y) discard;
        vec4 t = texture2D(uLeaf, vTuv); float isLeaf = step(.5, vMisc.z), al = leafAlpha(uLeaf, vTuv, t.a, 1024., uFill);
        vec3 glowTint = uGlow, barkTilt = vec3(0.);
        if (isLeaf > .5) { if (al < .05) discard; diffuseColor = vec4(t.rgb * leafTint(vMisc.w, vLight.y, uVary), al); }
        else {
          vec4 b = texture2D(uNoise, vec2(vTuv.x * .5, vTuv.y * .11)); float crack = texture2D(uNoise, vec2(vTuv.x, vTuv.y * .16)).b;
          diffuseColor = vec4(uBark * (.45 + 1.1 * crack) * (.7 + .6 * b.a), 1.); barkTilt = vec3(b.r - .5, 0., b.g - .5) * 1.4;
        }`],
        ['#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4(barkTilt, 0.)).xyz);'],
        ['#include <lights_fragment_end>', '#include <lights_fragment_end>' + LEAF_LIGHT],
        ['#include <opaque_fragment>', 'gl_FragColor = vec4(outgoingLight, diffuseColor.a);']]
    });
    m.alphaToCoverage = true;
    return m;
  }

  // Flat pictures of each tree for the distance: colour and coverage in one sheet, facing and light in another.
  const TILE = { w: 8.6, h: 11.6, base: 0.5, cols: 6 };
  function bakeImpostors(shapes) {
    const sheets = [0, 1].map(() => new THREE.WebGLRenderTarget(512 * TILE.cols, 512, { samples: 4, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4 }));
    const s = new THREE.Scene(), was = renderer.autoClear, color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.autoClear = false;
    sheets.forEach((rt, mode) => {
      const keep = rt.texture.generateMipmaps; rt.texture.generateMipmaps = false;
      shapes.forEach((shape, i) => {
        const g = treeGeometry(shape, [{ x: 0, y: 0.04, z: 0, scale: 1, turn: 0.7, tint: 0.5, look: 0 }]);
        const mat = new THREE.ShaderMaterial({
          uniforms: Object.assign({}, U, { uBark: val(new THREE.Vector3(0.14, 0.10, 0.075)), uWind: val(new THREE.Vector2()), uMode: val(mode) }), side: THREE.DoubleSide,
          vertexShader: `${TREE} varying vec2 vTuv; varying vec3 vTN; varying vec2 vA;
            void main() { vec3 p = treePoint(vec3(1., 0., 0.), vec3(0., 1., 0.)); vTuv = uv; vTN = spun(normal); vA = aInfo.yz;
              gl_Position = vec4(p.x / ${(TILE.w / 2).toFixed(2)}, (p.y + ${TILE.base.toFixed(2)}) / ${(TILE.h / 2).toFixed(2)} - 1., -p.z / 8., 1.); }`,
          fragmentShader: `uniform sampler2D uLeaf; uniform vec3 uBark; uniform float uMode; varying vec2 vTuv; varying vec3 vTN; varying vec2 vA;
            void main() { vec4 t = texture2D(uLeaf, vTuv); if (vA.y > .5 && t.a < .42) discard; vec3 c = vA.y > .5 ? t.rgb : uBark;
              gl_FragColor = uMode < .5 ? vec4(sqrt(c), 1.) : vec4(normalize(vTN) * .5 + .5, vA.y > .5 ? vA.x : .6); }`
        });
        const m = new THREE.Mesh(g, mat); m.frustumCulled = false; s.add(m);
        rt.viewport.set(i * 512, 0, 512, 512); rt.scissor.set(i * 512, 0, 512, 512); rt.scissorTest = true;
        rt.texture.generateMipmaps = keep && i === shapes.length - 1;
        // Empty pixels carry the foliage colour, so shrinking the picture never darkens its edges.
        renderer.setClearColor(new THREE.Color().setRGB(...(mode ? [0.5, 0.75, 0.75] : shape.edge), THREE.LinearSRGBColorSpace), mode ? 0.7 : 0);
        renderer.setRenderTarget(rt); renderer.clear(); renderer.render(s, bakeCam);
        s.remove(m); g.dispose(); mat.dispose();
      });
      rt.viewport.set(0, 0, 512 * TILE.cols, 512); rt.scissorTest = false; rt.texture.generateMipmaps = keep;
    });
    renderer.setRenderTarget(null); renderer.autoClear = was; renderer.setClearColor(color, alpha);
    U.uFar1 = val(sheets[0].texture); U.uFar2 = val(sheets[1].texture);
  }

  function buildFarTrees(list) {
    const p = new Float32Array(list.length * 4), r = new Float32Array(list.length * 4);
    list.forEach((t, i) => { p.set([t.x, t.y - 0.04, t.z, t.scale], i * 4); r.set([t.only ? 1 : 0, t.tint, t.look, t.turn], i * 4); });
    const m = standard('fartree', { roughness: 1 }, {
      vHead: `attribute vec4 aPos, aRnd; uniform vec3 uSun; varying vec2 vTuv; varying vec3 vTN, vTW, vSide, vOut; varying vec2 vLight; varying vec3 vMisc;`,
      vertex: [['#include <beginnormal_vertex>', `
        vec2 to = cameraPosition.xz - aPos.xz; float far = length(to); vOut = vec3(to.x, 0., to.y) / max(far, .01); vSide = vec3(vOut.z, 0., -vOut.x);
        vec3 objectNormal = vOut; float flip = fract(aRnd.w * 3.7) < .5 ? -1. : 1., own = fract(aRnd.w * 1.9), tall = .90 + .22 * own;
        vec3 treeP = aPos.xyz + (vSide * position.x * mix(1.07, .94, own) * ${TILE.w.toFixed(2)} + vec3(0., ((position.y + .5) * ${TILE.h.toFixed(2)} - ${TILE.base.toFixed(2)}) * tall, 0.)) * aPos.w;
        vTuv = vec2((aRnd.z + .5 + position.x * flip * .985) / ${TILE.cols.toFixed(1)}, position.y + .5); vSide *= flip; vTN = vOut; vTW = treeP; vLight = vec2(1.);
        float swap = mix(${LOD[0].toFixed(1)}, ${LOD[1].toFixed(1)}, fract(aPos.x * 1.37 + aPos.z * 2.11)), here = max(aRnd.x, smoothstep(swap, swap + 3., far)); vMisc = vec3(here, aRnd.yz); if (here <= 0.) treeP = aPos.xyz;`],
        ['#include <begin_vertex>', 'vec3 transformed = treeP;']],
      fHead: `uniform sampler2D uFar1, uFar2; varying vec2 vTuv; varying vec3 vTN, vTW, vSide, vOut; varying vec2 vLight; varying vec3 vMisc; ${LIGHT} ${LEAF_ALPHA} ${LEAF_TINT}`,
      fragment: [['#include <color_fragment>', `
        ${DITHER} if (dither >= vMisc.x) discard;
        vec4 t = texture2D(uFar1, vTuv), u = texture2D(uFar2, vTuv); float isLeaf = 1., al = leafAlpha(uFar1, vTuv, t.a, 512., .24); if (al < .05) discard;
        vec3 glowTint = vMisc.z > .5 && vMisc.z < 1.5 ? vec3(1., .86, .9) : vec3(1.25, 1.35, .45), nm = u.xyz * 2. - 1.;
        diffuseColor = vec4(t.rgb * t.rgb * leafTint(vMisc.y, u.a, vMisc.z > .5 && vMisc.z < 1.5 ? .25 : 1.), al);
        vec3 worldN = normalize(vSide * nm.x + vec3(0., nm.y, 0.) + vOut * nm.z);`],
        ['#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(worldN, 0.)).xyz);'],
        ['#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + LEAF_LIGHT.replace('normalize(vTN)', 'worldN').replace(/vLight\.x/g, '(u.a * u.a * .8 + .1)').replace(/vLight\.y/g, 'u.a')],
        ['#include <opaque_fragment>', 'gl_FragColor = vec4(outgoingLight, diffuseColor.a);']]
    });
    m.alphaToCoverage = true;
    const g = quadInstances({ aPos: [p, 4], aRnd: [r, 4] }), mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; scene.add(mesh);
  }

  // Everything that throws a shadow on the ground, projected along the sunlight into one big map.
  function bakeShadows(meshes) {
    const rt = new THREE.WebGLRenderTarget(3072, 4096, { format: THREE.RedFormat, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8, depthBuffer: false });
    const s = new THREE.Scene(), color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    const drop = `vec4 fall(vec3 w, float foot) {
        vec2 to = uSun.xz / uSun.y, p = w.xz - to * (w.y - foot); vec2 u = (p - uMap.xy) * uMap.zw;
        if (u.x > 0. && u.x < 1. && u.y > 0. && u.y < 1.) p = w.xz - to * max(w.y - textureLod(uHeight, u, 0.).r, 0.);
        return vec4((p - uShadeMap.xy) * uShadeMap.zw * 2. - 1., 0., 1.); }`;
    const head = 'uniform vec4 uMap, uShadeMap; uniform vec3 uSun; uniform sampler2D uHeight; varying vec2 vTuv; varying float vPart;';
    const leaves = new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, uniforms: Object.assign({}, U, { uWind: val(new THREE.Vector2()) }),
      vertexShader: `${TREE} ${head} ${drop} void main() { vec3 r = normalize(cross(vec3(0., 1., 0.), uSun)), u = cross(uSun, r); vTuv = uv; vPart = aInfo.z; gl_Position = fall(treePoint(r, u), aPos.y); }`,
      fragmentShader: 'uniform sampler2D uLeaf; varying vec2 vTuv; varying float vPart; void main() { if (vPart > .5 && texture2D(uLeaf, vTuv).a < .45) discard; gl_FragColor = vec4(1.); }' });
    const solid = new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, uniforms: Object.assign({}, U),
      vertexShader: `${head} ${drop} void main() { vTuv = vec2(0.); vPart = 0.; vec4 w = modelMatrix * vec4(position, 1.); gl_Position = fall(w.xyz, modelMatrix[3].y); }`, fragmentShader: 'void main() { gl_FragColor = vec4(1.); }' });
    for (const m of meshes) { const c = new THREE.Mesh(m.geometry, m.geometry.attributes.aCorner ? leaves : solid); m.updateMatrixWorld(); c.matrixAutoUpdate = false; c.matrix.copy(m.matrixWorld); c.frustumCulled = false; s.add(c); }
    renderer.setClearColor('#000', 1); renderer.setRenderTarget(rt); renderer.render(s, bakeCam); renderer.setRenderTarget(null); renderer.setClearColor(color, alpha);
    leaves.dispose(); solid.dispose();
    U.uShadow.value = rt.texture;
  }

  // Woods outside the bounds, so the edge of the course never looks like an edge. Nothing here can touch a ball in play.
  function backdropTrees(keepOut, path) {
    const rnd = seeded(404), out = [], b = C.bounds, refs = {}, cells = new Map();
    for (const t of C.trees) refs[t.kind] = refs[t.kind] || t;
    const near = (x, z, r) => { const cx = Math.floor(x / 6), cz = Math.floor(z / 6); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const t of cells.get((cx + i) + ',' + (cz + j)) || []) if (Math.hypot(t.x - x, t.z - z) < r) return true; return false; };
    for (let i = 0; i < 9000 && out.length < 2300; i++) {
      const x = lerp(b.minX - 185, b.maxX + 85, rnd()), z = lerp(b.minZ - 185, b.maxZ + 85, rnd());
      const d = Math.hypot(Math.max(b.minX - x, x - b.maxX, 0), Math.max(b.minZ - z, z - b.maxZ, 0));
      if (d < 3 || near(x, z, d < 40 ? 4.6 : 3.8) || keepOut.some(k => Math.hypot(k.x - x, k.z - z) < k.r)) continue;
      if (d < 130 && path.some(p => Math.abs(p.x - x) < 3.4 && Math.abs(p.z - z) < 3.4)) continue;
      const grove = Math.sin(x * 0.043 + 1) * Math.cos(z * 0.051) + 0.5 * Math.sin(x * 0.11 + z * 0.09); if (grove < -0.55 + (d < 25 ? 0.25 : 0) + rnd() * 0.3) continue;
      const y = land(x, z); if (y < SEA + 3.2) continue;
      const r = rnd(), kind = r < 0.07 ? 'sakura' : r < 0.60 ? 'pine' : 'round', f = refs[kind], k = (0.95 + rnd() * 0.6) * (kind === 'pine' ? 1.12 : 1), u = k / f.scale;
      const t = { x, y, z, kind, scale: k, trunkR: f.trunkR * u, canopyR: f.canopyR * u, canopyRy: f.canopyRy * u, canopyY: f.canopyY * u, far: d > 48 };
      out.push(t); const c = Math.floor(x / 6) + ',' + Math.floor(z / 6); if (!cells.has(c)) cells.set(c, []); cells.get(c).push(t);
    }
    return out;
  }

  // Shrubs hug tree trunks and the woods. They have no collision, so none grow near where a ball is normally played from.
  function placeShrubs(trees) {
    const rnd = seeded(61), out = [], b = C.bounds;
    for (const t of trees) {
      if (t.far) continue;
      const inside = t.x > b.minX && t.x < b.maxX && t.z > b.minZ && t.z < b.maxZ, n = inside ? (rnd() < 0.42 ? 1 : 0) : rnd() < 0.6 ? 1 + Math.floor(rnd() * 2) : 0;
      for (let i = 0; i < n; i++) {
        const a = rnd() * TAU, r = t.trunkR + 0.5 + rnd() * (inside ? 0.7 : 2.6), x = t.x + Math.cos(a) * r, z = t.z + Math.sin(a) * r, f = C.nearest(x, z);
        if (f.d < f.w + 14) continue;
        const y = land(x, z); if (y > SEA + 2.6) out.push({ x, y, z, scale: 0.55 + rnd() * (inside ? 0.45 : 0.8) });
      }
    }
    return out;
  }

  function buildTrees(all, shrubs) {
    U.uLeaf = val(leafSheet()); U.uLeaf.value.needsUpdate = true;
    const plan = [['round', 11, [0.42, 0.56, 0.30]], ['sakura', 23, [0.93, 0.80, 0.84]], ['pine', 35, [0.33, 0.45, 0.30]], ['round', 47, [0.42, 0.56, 0.30]], ['pine', 59, [0.33, 0.45, 0.30]], ['round', 83, [0.42, 0.56, 0.30]]];
    const rnd = seeded(12), shapes = plan.map(([kind, seed, edge]) => Object.assign(growTree(kind, seed), { kind, edge }));
    for (const t of all) { const opts = plan.map((p, i) => i).filter(i => plan[i][0] === t.kind); t.look = opts[Math.floor(rnd() * opts.length)]; t.turn = rnd() * TAU; t.tint = rnd(); }
    bakeImpostors(shapes);
    const casters = [], add = (shape, kind, list) => { const m = new THREE.Mesh(treeGeometry(shape, list), treeMaterial(shape, kind)); m.frustumCulled = false; scene.add(m); casters.push(m); };
    shapes.forEach((s, i) => add(s, s.kind, all.filter(t => t.look === i && !t.far)));
    for (const s of shrubs) { s.turn = rnd() * TAU; s.tint = rnd(); s.look = 0; }
    add(growTree('shrub', 71), 'shrub', shrubs);
    buildFarTrees(all.map(t => Object.assign({}, t, { only: t.far })));
    return casters;
  }

  // One quad (-.5..+.5) drawn many times, with per-copy attributes given as {name: [array, itemSize]}.
  function quadInstances(attrs, dynamic) {
    const g = new THREE.InstancedBufferGeometry(), base = new THREE.PlaneGeometry(1, 1);
    g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('normal', base.attributes.normal); g.setAttribute('uv', base.attributes.uv);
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

  // ---------------------------------------------------------------- grass standing on the ground

  // All grass lives in squares that wrap round the camera, so it stays dense for a fixed cost. Blades take the ground's own colour.
  const WRAP = `
    uniform float uTime, uSize, uBallOn, uGrow; uniform vec2 uWind, uSpot; uniform vec3 uBall, uCup;
    float rnd(float n, float k) { uint h = uint(n) * 747796405u + uint(k) * 2891336453u + 1u; h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u; h = (h >> 22u) ^ h; return float(h & 0xffffffu) / 16777216.; }
    uniform sampler2D uLocal; uniform vec3 uLocalAt;
    float groundAt(vec2 p) { return uLocalAt.y + textureLod(uLocal, (p - uLocalAt.xz) / 11.05 + .5, 0.).r; }
    vec2 wrapped(vec2 home, float size) { return home + size * floor((uSpot - home) / size + .5); }
    vec2 breeze(vec2 p, float ph) { float g = textureLod(uNoise, p * .013 - uTime * .035 * (uWind * .3 + .2), 2.).r; return uWind * (.02 + .16 * smoothstep(.35, .7, g)) + vec2(sin(uTime * 2.1 + ph), cos(uTime * 1.7 + ph)) * .02 * (1. + length(uWind) * .4); }`;

  function grassMaterial(key, body, uniforms) {
    return standard(key, { roughness: 0.8, side: THREE.DoubleSide }, {
      uniforms: Object.assign({ uSpot: val(new THREE.Vector2()), uGrow: val(1) }, uniforms),
      vHead: `attribute vec4 aSeed; varying vec3 vGC, vGW; varying float vTip, vOut; ${NOISE} float inside(float d) { return step(d, 0.); } ${GROUND} ${WRAP}`,
      vertex: [['#include <beginnormal_vertex>', `vec3 objectNormal = vec3(0., 1., 0.), blade; vOut = 0.; { ${body} } vGW = blade;`], ['#include <begin_vertex>', 'vec3 transformed = blade;']],
      fHead: `varying vec3 vGC, vGW; varying float vTip, vOut; ${LIGHT}`,
      fragment: [['#include <color_fragment>', 'diffuseColor.rgb = vGC;'],
        ['#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal), nonPerturbedNormal = normal; float faceDirection = 1.;'],
        ['#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.directDiffuse *= 1. - vOut; reflectedLight.directSpecular *= (1. - vOut) * vTip * .5; reflectedLight.indirectSpecular *= vTip * .4;
        vec3 Vg = normalize(cameraPosition - vGW);
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.2, 1.25, .5) * SUNLIGHT * (1. - vOut) * vTip * .75 * pow(max(dot(-Vg, normalize(uSun + vec3(0., -.25, 0.))), 0.), 3.);
        reflectedLight.indirectDiffuse *= .45 + .55 * vTip;`]]
    });
  }
  const SUNNY = 'vOut = textureLod(uShadow, shadeUv(p), 1.).r;';

  function bladeGeometry(blades, steps) {        // position: x = side -1..1, y = height 0..1, z = which blade
    const pos = [], idx = [];
    for (let b = 0; b < blades; b++) {
      const at = pos.length / 3;
      for (let i = 0; i < steps; i++) { pos.push(-1, i / steps, b, 1, i / steps, b); const k = at + i * 2; if (i < steps - 1) idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); else idx.push(k, k + 1, k + 2); }
      pos.push(0, 1, b);
    }
    const g = new THREE.InstancedBufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((v, i) => i % 3 === 1 ? 1 : 0), 3)); g.setIndex(idx);
    return g;
  }

  let turfMesh, roughMesh;
  function buildGrass() {
    const add = (g, count, m) => { g.instanceCount = count; const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.receiveShadow = true; scene.add(mesh); return mesh; };

    // Mown turf, blade by blade, for when the camera is down at ball height. Hidden from standing height.
    turfMesh = add(bladeGeometry(1, 3), 170000, grassMaterial('turf', `
      float n = float(gl_InstanceID), a = rnd(n, 3.) * 6.2832, outer = step(.62, rnd(n, 9.)), size = mix(uSize, uSize * 3.4, outer); vec2 home = vec2(rnd(n, 1.), rnd(n, 2.)) * size, p = wrapped(home, size); vec4 f = textureLod(uField, mapUv(p), 0.);
      float mown = max(max(inside(fairEdge(p, f)), inside(teeEdge(p))), inside(f.g - 1.22)), putt = inside(f.g - 1.);
      float tall = (putt > .5 ? .0045 : mown > .5 ? .0135 : .034) * (.65 + .7 * rnd(n, 4.)) * step(1.0, f.b), away = distance(p, uSpot), edge = away / uSize;   // dense close in, sparser and broader further out
      tall *= uGrow * mix(1. - smoothstep(.33, .49, edge), smoothstep(.30, .44, edge) * (1. - smoothstep(.55, 1.6, edge)), outer) * step(uCup.z + .012, distance(p, uCup.xy));
      tall *= mix(1., .35 + .65 * smoothstep(.012, .030, distance(p, uBall.xz)), uBallOn * step(uBall.y, textureLod(uHeight, mapUv(p), 0.).r + .08));   // pressed flat under the ball
      vec2 dir = vec2(cos(a), sin(a)); float t = position.y, lean = (.25 + .5 * rnd(n, 5.)) * tall;
      vec2 off = dir * lean * t * t + breeze(p, a) * tall * t * t * 1.5 + vec2(-dir.y, dir.x) * position.x * (mown > .5 ? .0010 : .0019) * (1. - t * .75) * step(.0001, tall) * (1. + edge * 3.4);
      blade = vec3(p.x + off.x, groundAt(p) + tall * t - .001, p.y + off.y);
      vTip = t; ${SUNNY} float dry = rnd(n, 6.); vGC = turf(p, f, .05) * mix(.42, 1.45, t) * (.78 + .5 * rnd(n, 7.)) * mix(vec3(1.), vec3(1.35, 1.15, .7), step(.93, dry));
      objectNormal = normalize(vec3(dir.x * .55, 1., dir.y * .55));`, { uSize: val(3), uCup: val(new THREE.Vector3(C.pin.x, C.pin.z, C.cupRadius)) }));

    // Longer grass in the rough: clumps, taller further from the fairway.
    roughMesh = add(bladeGeometry(9, 2), 26000, grassMaterial('rough', `
      float n = float(gl_InstanceID), b = position.z, a = rnd(n, 3.) * 6.2832 + b * .7 + rnd(n + b * 31., 9.); vec2 home = vec2(rnd(n, 1.), rnd(n, 2.)) * uSize, p = wrapped(home, uSize); vec4 f = textureLod(uField, mapUv(p), 0.);
      vec4 d = textureLod(uDecal, shadeUv(p), 0.); float y = textureLod(uHeight, mapUv(p), 0.).r;
      float ok = step(.3, fairEdge(p, f)) * step(1.25, f.g) * step(1.03, f.b) * step(.97, f.a) * step(.25, teeEdge(p)) * step(d.r, .35) * step(${(SEA + 2.4).toFixed(1)}, y);
      vec2 mu = mapUv(p); ok *= step(0., min(mu.x, mu.y)) * step(max(mu.x, mu.y), 1.);
      float wild = smoothstep(11., 17., f.r), patchy = textureLod(uNoise, p * .06, 1.).g, tall = mix(.070, .22, wild) * (.5 + 1.1 * smoothstep(.35, .65, patchy)) * (.6 + .7 * rnd(n + b * 7., 4.));
      tall *= mix(1., .45, step(.55, d.b)) * mix(.55, 1., smoothstep(.3, 2.2, fairEdge(p, f))) * ok * uGrow;
      float away = distance(vec3(p.x, y, p.y), cameraPosition); tall *= (1. - smoothstep(.33, .49, distance(p, uSpot) / uSize)) * smoothstep(.25, .9, away);
      tall *= mix(1., .25 + .75 * smoothstep(.06, .45, distance(p, uBall.xz)), uBallOn);
      vec2 dir = vec2(cos(a), sin(a)); float t = position.y, r = .02 + .07 * rnd(n + b * 13., 5.);
      vec2 off = dir * (r + tall * (.3 + .45 * rnd(n + b, 6.)) * t * t) + breeze(p, a) * tall * t * t * 2.2 + vec2(-dir.y, dir.x) * position.x * (.0026 + away * .00035) * (1. - t * .6) * step(.001, tall);
      blade = vec3(p.x + off.x, y + tall * t - .012, p.y + off.y);
      vTip = t; ${SUNNY} vGC = turf(p, f, .05) * mix(.50, 1.42, t) * (.80 + .45 * rnd(n + b * 3., 7.)) * mix(vec3(1.), vec3(1.5, 1.2, .75), step(.9, rnd(n + b, 8.)) * wild);
      objectNormal = normalize(vec3(dir.x * .5, 1., dir.y * .5));`, { uSize: val(52) }));
  }

  // Tall plants that stay put: reeds round the lake, wild golden grass on the margins, tufts over the bunker lips.
  function buildPlants(trees, path) {
    const rnd = seeded(33), at = [], b = C.bounds;
    const put = (x, z, tall, kind) => at.push(x, z, tall, kind + rnd() * 0.99);
    for (const k of C.bunkers) {
      const c = Math.cos(k.rot), s = Math.sin(k.rot), n = Math.round((k.rx + k.rz) * 34);
      for (let i = 0; i < n; i++) { const a = (i + rnd()) / n * TAU, r = 1.004 + rnd() * 0.035, u = Math.cos(a) * r * k.rx, v = Math.sin(a) * r * k.rz; put(k.x + u * c - v * s, k.z + u * s + v * c, 0.06 + rnd() * 0.06, 0); }
    }
    const L = C.lake, c = Math.cos(L.rot), s = Math.sin(L.rot);
    for (let i = 0; i < 1500; i++) {
      const a = rnd() * TAU, bed = Math.sin(a * 3 + 1) + Math.sin(a * 7 + 2) * 0.6; if (bed < 0.15 && rnd() < 0.9) continue;
      const r = 0.885 + rnd() * 0.075, u = Math.cos(a) * r * L.rx, v = Math.sin(a) * r * L.rz; put(L.x + u * c - v * s, L.z + u * s + v * c, 0.55 + rnd() * 0.75, 1);
    }
    for (let i = 0; i < 9000 && at.length < 4 * 5200; i++) {
      const x = lerp(b.minX - 36, b.maxX + 36, rnd()), z = lerp(b.minZ - 36, b.maxZ + 36, rnd()), f = C.nearest(x, z);
      if (Math.sin(x * 0.083 + 2) + Math.sin(z * 0.071 + x * 0.03) + 0.6 * Math.sin(x * 0.21 - z * 0.17) < 0.95 || f.d < f.w + 17 || C.ell(C.lake, x, z) < 1.1 || C.ell(C.green, x, z) < 2.4 || path.some(p => Math.abs(p.x - x) < 2 && Math.abs(p.z - z) < 2)) continue;
      if (Math.hypot(x, z) < 16 || land(x, z) < SEA + 2.5) continue;
      put(x, z, 0.35 + rnd() * 0.4, 2);
    }
    const g = bladeGeometry(11, 3); g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(at), 4)); g.instanceCount = at.length / 4;
    const m = new THREE.Mesh(g, grassMaterial('plants', `
      float n = float(gl_InstanceID), b = position.z, a = rnd(n, 3.) * 6.2832 + b * .57 + rnd(n + b * 31., 9.), kind = floor(aSeed.w); vec2 p = aSeed.xy; vec4 f = textureLod(uField, mapUv(p), 0.);
      float y = textureLod(uHeight, mapUv(p), 0.).r, away = distance(vec3(p.x, y, p.y), cameraPosition), tall = aSeed.z * (.65 + .5 * rnd(n + b * 7., 4.)) * (1. - smoothstep(110., 150., away)) * smoothstep(.3, 1.2, away);
      tall *= mix(1., .3 + .7 * smoothstep(.2, 1., distance(p, uBall.xz)), uBallOn);
      vec2 dir = vec2(cos(a), sin(a)); float t = position.y, r = (kind < .5 ? .05 : .16) * rnd(n + b * 13., 5.);
      vec2 off = dir * (r + tall * (kind > 1.5 ? .42 : .20) * (.4 + rnd(n + b, 6.)) * t * t) + breeze(p, a) * tall * t * t * 1.6 + vec2(-dir.y, dir.x) * position.x * ((kind > .5 && kind < 1.5 ? .007 : .0034) + away * .0004) * (1. - t * .5) * step(.001, tall);
      blade = vec3(p.x + off.x, y + tall * t - .02, p.y + off.y); vTip = t; ${SUNNY}
      vec3 low = kind < .5 ? turf(p, f, .05) * .6 : kind < 1.5 ? vec3(.06, .085, .025) : vec3(.13, .115, .045), high = kind < .5 ? turf(p, f, .05) * 1.4 : kind < 1.5 ? vec3(.21, .25, .075) : vec3(.46, .37, .18);
      vGC = mix(low, high, t) * (.75 + .5 * rnd(n + b * 3., 7.)); objectNormal = normalize(vec3(dir.x * .6, 1., dir.y * .6));`, { uSize: val(1) }));
    m.frustumCulled = false; m.receiveShadow = true; scene.add(m);

    // Weathered boulders along the bank, in the woods and down by the sea.
    const rocks = [], ico = new THREE.IcosahedronGeometry(1, 5), q = ico.attributes.position, v = new THREE.Vector3();
    const wob = (x, y, z) => Math.sin(x * 2.1 + 1) * Math.cos(y * 2.7 + z) + 0.5 * Math.sin(z * 4.3 + x * 3.1) * Math.cos(y * 5.1) + 0.25 * Math.sin(x * 9 + y * 7) * Math.cos(z * 8);
    for (let i = 0; i < q.count; i++) { v.fromBufferAttribute(q, i); const k = 0.86 + 0.13 * wob(v.x, v.y, v.z); q.setXYZ(i, clamp(v.x * k, -0.82, 0.86), clamp(v.y * k, -0.7, 0.62), clamp(v.z * k, -0.8, 0.8)); }
    // Shared normals, although the ball of triangles has separate corners.
    const sum = new Map(), key = i => Math.round(q.getX(i) * 400) + ',' + Math.round(q.getY(i) * 400) + ',' + Math.round(q.getZ(i) * 400); ico.computeVertexNormals(); const nn = ico.attributes.normal;
    for (let i = 0; i < q.count; i++) { const k = key(i), h = sum.get(k) || [0, 0, 0]; h[0] += nn.getX(i); h[1] += nn.getY(i); h[2] += nn.getZ(i); sum.set(k, h); }
    for (let i = 0; i < q.count; i++) { const h = sum.get(key(i)), l = Math.hypot(...h) || 1; nn.setXYZ(i, h[0] / l, h[1] / l, h[2] / l); }
    for (let i = 0; i < 46; i++) { const a = rnd() * TAU, r = 0.90 + rnd() * 0.08, u = Math.cos(a) * r * L.rx, w = Math.sin(a) * r * L.rz, x = L.x + u * c - w * s, z = L.z + u * s + w * c; rocks.push([x, C.heightAt(x, z), z, 0.16 + Math.pow(rnd(), 2.5) * 0.42]); }
    for (const t of trees) if (!t.far && rnd() < 0.10) { const a = rnd() * TAU, x = t.x + Math.cos(a) * (t.trunkR + 0.7), z = t.z + Math.sin(a) * (t.trunkR + 0.7), f = C.nearest(x, z); if (f.d > f.w + 15) rocks.push([x, land(x, z), z, 0.3 + rnd() * 0.7]); }
    for (let i = 0; i < 500 && rocks.length < 240; i++) { const x = lerp(b.minX - 170, b.maxX + 90, rnd()), z = lerp(b.minZ - 170, b.maxZ + 90, rnd()), y = land(x, z); if (y > SEA - 0.8 && y < SEA + 1.6 && C.ell(L, x, z) > 2) rocks.push([x, y, z, 0.6 + rnd() * 2.2]); }
    const rm = new THREE.InstancedMesh(ico, standard('rock', { roughness: 0.9 }, {
      vHead: 'varying vec3 vR, vRN;', vertex: [['#include <begin_vertex>', '#include <begin_vertex>\nvR = (instanceMatrix * vec4(position, 1.)).xyz; vRN = normalize(mat3(instanceMatrix) * normal);']],
      fHead: 'varying vec3 vR, vRN;' + NOISE,
      fragment: [['#include <color_fragment>', `vec4 ra = texture2D(uNoise, vR.xz * .21 + vR.y * .13), rb = texture2D(uNoise, vec2(vR.x + vR.z, vR.y) * .8);
        diffuseColor.rgb = mix(vec3(.20, .19, .175), vec3(.40, .385, .355), rb.r) * (.55 + .8 * rb.a) * (.7 + .5 * ra.b); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.075, .095, .03), smoothstep(.45, .7, ra.g + vRN.y * .28 - .12) * .8);`],
        ['#include <normal_fragment_maps>', 'normal = normalize(normal + (viewMatrix * vec4((rb.rgb - .5) * 1.3, 0.)).xyz);']]
    }), rocks.length);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler();
    rocks.forEach(([x, y, z, k], i) => rm.setMatrixAt(i, M.compose(tmpA.set(x, y + k * 0.12, z), Q.setFromEuler(E.set((rnd() - 0.5) * 0.4, rnd() * TAU, (rnd() - 0.5) * 0.4)), tmpB.set(k * (0.8 + rnd() * 0.6), k * (0.6 + rnd() * 0.4), k))));
    rm.frustumCulled = false; rm.receiveShadow = true; scene.add(rm);
  }

  function buildPetals(trees) {
    const rnd = seeded(8), org = [], sd = [];
    for (const t of trees) {
      if (t.kind !== 'sakura' || t.far) continue;
      for (let i = 0; i < 9; i++) {
        const a = rnd() * TAU, r = Math.sqrt(rnd()) * t.canopyR;
        org.push(t.x + Math.cos(a) * r, t.y, t.z + Math.sin(a) * r, t.canopyY - t.canopyRy * 0.3); sd.push(rnd(), rnd(), rnd(), 0);
      }
    }
    for (let i = 0; i < 26; i++) { org.push(rnd(), rnd(), rnd(), 0); sd.push(rnd(), rnd(), rnd(), 1); } // a few carried on the breeze
    const m = new THREE.Mesh(quadInstances({ aFrom: [org, 4], aSeed: [sd, 4] }), shader({
      side: THREE.DoubleSide, fog: true,
      vertex: `attribute vec4 aFrom, aSeed; uniform float uTime; uniform vec2 uWind, uDrift; varying vec2 vQ; varying float vL;
        #include <fog_pars_vertex>
        void main() {
          float life = 7. + aSeed.x * 6., t = fract(uTime / life + aSeed.y), size = .011 + .006 * aSeed.z; vec3 w;
          vec2 flut = vec2(sin(uTime * 1.6 + aSeed.x * 40.), cos(uTime * 1.3 + aSeed.y * 40.));
          if (aSeed.w < .5) { w = aFrom.xyz + vec3(0., aFrom.w * (1. - t) + .03, 0.); w.xz += uWind * t * life * .42 + flut * .4; size *= smoothstep(0., .06, t) * (1. - smoothstep(.94, 1., t)); }
          else {
            vec3 box = vec3(22., 7., 22.), c = cameraPosition + vec3(0., 1., 0.), q = aFrom.xyz * box + vec3(uDrift.x * .5 + flut.x * .3, -uTime * .5, uDrift.y * .5 + flut.y * .3);
            w = q + box * floor((c - q) / box + .5); size *= smoothstep(1.5, 4., distance(w, cameraPosition));
          }
          size = max(size, distance(w, cameraPosition) * .0011 * step(.0001, size));
          float a = uTime * (1. + aSeed.z * 2.) + aSeed.x * 6.28, b = uTime * 1.7 + aSeed.y * 6.28;
          vec3 X = vec3(cos(a), sin(b) * .5, sin(a)), Y = normalize(cross(X, vec3(sin(b), .6, cos(b))));
          w += (X * position.x + Y * position.y) * size * 2.; vQ = position.xy * 2.; vL = .62 + .28 * Y.y;
          vec4 mvPosition = viewMatrix * vec4(w, 1.); gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragment: `varying vec2 vQ; varying float vL;
        #include <fog_pars_fragment>
        void main() {
          if (length(vQ * vec2(1.5, 1.)) > 1. || (vQ.y > .72 && abs(vQ.x) < (vQ.y - .72) * .9)) discard;
          gl_FragColor = vec4(vec3(.95, .70, .76) * vL, 1.);
          #include <fog_fragment>
          #include <out>
        }`
    }));
    m.frustumCulled = false; scene.add(m);
  }

  // ---------------------------------------------------------------- things on the course

  const SIGN = { x: -5.6, z: -7.6, rot: 0.42 };
  const CLUBHOUSE = { x: -34, z: -432, rot: 0.12, r: 30 };
  const FONT = "Barlow, 'Segoe UI', Arial, sans-serif";

  function buildProps(casters) {
    const box = new THREE.BoxGeometry(1, 1, 1), cyl = new THREE.CylinderGeometry(1, 1, 1, 18), ball = new THREE.SphereGeometry(1, 20, 14);
    const ty = C.heightAt(C.tee.x, C.tee.z), t = kit();
    for (const sx of [-1, 1]) {
      const x = C.tee.x + sx * 2.9, z = C.tee.z - 0.6;
      t.add(ball, '#f4f4f0', [x, ty + 0.055, z], [0, 0, 0], [0.062, 0.058, 0.062]); t.add(cyl, '#8f9498', [x, ty - 0.02, z], [0, 0, 0], [0.012, 0.06, 0.012]);
    }
    // Hole sign: a timber board between two low stone piers.
    const sy = C.heightAt(SIGN.x, SIGN.z), cr = Math.cos(SIGN.rot), sr = Math.sin(SIGN.rot), turn = [0, SIGN.rot, 0];
    const at = (lx, ly, lz) => [SIGN.x + lx * cr + lz * sr, sy + ly, SIGN.z - lx * sr + lz * cr];
    prop(t);
    const s = kit();
    for (const k of [-1, 1]) { s.add(box, '#a39a8a', [k * 0.86, 0.42, 0], [0, 0, 0], [0.30, 1.1, 0.30], 2); s.add(box, '#c2baaa', [k * 0.86, 1.0, 0], [0, 0, 0], [0.37, 0.07, 0.37], 0); }
    s.add(box, '#5b4130', [0, 0.60, 0], [0, 0, 0], [1.46, 0.66, 0.07], 1); s.add(box, '#4a3526', [0, 0.955, 0], [0, 0, 0], [1.46, 0.05, 0.12], 1); s.add(box, '#4a3526', [0, 0.25, 0], [0, 0, 0], [1.46, 0.05, 0.12], 1);
    const sign = prop(s); sign.position.set(SIGN.x, sy, SIGN.z); sign.rotation.y = SIGN.rot;
    const face = canvas(1024, 452, () => {}, { colorSpace: THREE.SRGBColorSpace });
    const paint = () => {
      const g = face.image.getContext('2d'), far = Math.round(Math.hypot(C.pin.x - C.tee.x, C.pin.z - C.tee.z)), rnd = seeded(2);
      g.fillStyle = '#4b3628'; g.fillRect(0, 0, 1024, 452);
      for (let i = 0; i < 260; i++) { g.strokeStyle = `rgba(${rnd() < 0.5 ? '20,12,6' : '150,112,80'},${0.05 + rnd() * 0.10})`; g.lineWidth = 1 + rnd() * 2.5; const y = rnd() * 452; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(300, y + rnd() * 16 - 8, 700, y + rnd() * 16 - 8, 1024, y); g.stroke(); }
      const text = (str, x, y, font, align) => { g.font = font; g.textAlign = align; g.fillStyle = 'rgba(0,0,0,.55)'; g.fillText(str, x + 1, y + 4, 760); g.fillStyle = '#e9dcc0'; g.fillText(str, x, y, 760); };
      g.textBaseline = 'middle'; text(String(C.number), 150, 236, `600 270px ${FONT}`, 'center');
      g.fillStyle = 'rgba(233,220,192,.55)'; g.fillRect(278, 96, 3, 260);
      text(C.name, 330, 176, `600 118px ${FONT}`, 'left'); text(`Par ${C.par}  \u00b7  ${far} m`, 330, 300, `500 74px ${FONT}`, 'left');
      face.needsUpdate = true;
    };
    paint();
    if (document.fonts && document.fonts.load) document.fonts.load('600 96px Barlow').then(paint, () => {});
    const board = new THREE.Mesh(new THREE.PlaneGeometry(1.40, 0.618), new THREE.MeshStandardMaterial({ map: face, roughness: 0.7 }));
    board.position.fromArray(at(0, 0.60, 0.037)); board.rotation.y = SIGN.rot; board.receiveShadow = true; scene.add(board);

    // Clubhouse on the rise beyond the green: stone, render and slate.
    const h = kit(), stone = '#b5a88f', render = '#e6dfcf', slate = '#4c5058', glass = '#23303a', trim = '#f3efe4';
    const block = (x, z, w, d, high, roof) => {
      h.add(box, stone, [x, 0.8, z], [0, 0, 0], [w + 0.3, 3.2, d + 0.3], 2); h.add(box, render, [x, high / 2 + 1.2, z], [0, 0, 0], [w, high - 1.4, d]);
      const g = new THREE.CylinderGeometry(0.001, 0.7071, 1, 4, 1); g.rotateY(Math.PI / 4); const hip = g.toNonIndexed(); hip.computeVertexNormals();
      h.add(hip, slate, [x, high + 0.5 + roof / 2, z], [0, 0, 0], [w + 1.8, roof, d + 1.8], 3); h.add(box, trim, [x, high + 0.42, z], [0, 0, 0], [w + 1.6, 0.22, d + 1.6]);
      for (let i = 0; i < Math.round(w / 2.7); i++) { const wx = x - w / 2 + (i + 0.5) * w / Math.round(w / 2.7); for (const [y, wh] of high > 6 ? [[3.1, 1.9], [6.1, 1.5]] : [[3.1, 2.0]]) { h.add(box, trim, [wx, y, z + d / 2 + 0.03], [0, 0, 0], [1.45, wh + 0.25, 0.1]); h.add(box, glass, [wx, y, z + d / 2 + 0.07], [0, 0, 0], [1.2, wh, 0.08]); } }
    };
    block(0, 0, 18, 11, 7.6, 4.2); block(-15.5, 1.5, 13, 9, 4.6, 3.2); block(15.5, 1.5, 13, 9, 4.6, 3.2);
    for (const k of [-6.4, 6.0]) h.add(box, stone, [k, 11.6, -1], [0, 0, 0], [1.1, 3.4, 1.1], 2);
    h.add(box, stone, [0, 0.4, 9.2], [0, 0, 0], [44, 1.2, 8], 2);                    // terrace
    for (let i = 0; i < 8; i++) h.add(cyl, trim, [-8.4 + i * 2.4, 2.9, 7.4], [0, 0, 0], [0.16, 4, 0.16]); h.add(box, trim, [0, 5.0, 6.8], [0, 0, 0], [18.4, 0.4, 3.2]);
    const house = prop(h, false); house.position.set(CLUBHOUSE.x, land(CLUBHOUSE.x, CLUBHOUSE.z) - 0.2, CLUBHOUSE.z); house.rotation.y = CLUBHOUSE.rot; house.scale.setScalar(1.15); casters.push(house);

    // Out-of-bounds stakes, and yardage posts beside the fairway.
    const k = kit(), b = C.bounds, stake = (x, z, c) => { const y = C.heightAt(x, z); k.add(box, '#f2f2ec', [x, y + 0.38, z], [0, 0, 0], [0.055, 0.9, 0.055]); if (c) k.add(box, c, [x, y + 0.76, z], [0, 0, 0], [0.058, 0.1, 0.058]); };
    for (let z = b.minZ; z <= b.maxZ; z += 20.6) { stake(b.minX, z); stake(b.maxX, z); }
    for (let x = b.minX + 20; x < b.maxX - 5; x += 20) { stake(x, b.minZ); if (Math.abs(x) > 25) stake(x, b.maxZ); }
    const P = C.path; let run = 0; const total = P.slice(1).reduce((v, p, i) => v + Math.hypot(p.x - P[i].x, p.z - P[i].z), 0);
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], c = P[i + 1], l = Math.hypot(c.x - a.x, c.z - a.z);
      [[200, '#2f5f9e'], [150, '#f2f2ec'], [100, '#b23a30']].forEach(([left, tone]) => { const t2 = (total - left - run) / l; if (t2 >= 0 && t2 < 1) { const off = lerp(a.w, c.w, t2) + 1.2; for (const q of [-1, 1]) stake(lerp(a.x, c.x, t2) - (c.z - a.z) / l * off * q, lerp(a.z, c.z, t2) + (c.x - a.x) / l * off * q, tone); } });
      run += l;
    }
    prop(k, false);
  }

  // ---------------------------------------------------------------- flag and cup

  let pinY, flag, flagCloth, flagUp = 0, flagRaised = false, cupDisc, cupPulse, cupBeam, flagYaw = 0;

  function buildPin() {
    pinY = C.heightAt(C.pin.x, C.pin.z);
    const n = C.normalAt(C.pin.x, C.pin.z), r = C.cupRadius;
    const lay = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(n.x, n.y, n.z));

    // The cup is a real hole: the ground shader leaves a gap and this lines it. White plastic liner, soil above it.
    const wall = new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.18, 40, 6, true), c = new Float32Array(wall.attributes.position.count * 3);
    for (let i = 0; i < c.length / 3; i++) { const y = wall.attributes.position.getY(i), k = y > 0.055 ? [0.07, 0.05, 0.03] : [0.62, 0.62, 0.60].map(v => v * lerp(0.12, 0.6, (y + 0.09) / 0.14)); c.set(k, i * 3); }
    wall.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const inner = new THREE.Mesh(wall, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    inner.position.set(C.pin.x, pinY - 0.09, C.pin.z);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(r * 1.02, 24), new THREE.MeshBasicMaterial({ color: '#15181b' }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(C.pin.x, pinY - 0.178, C.pin.z);
    scene.add(inner, floor);

    // Far away the cup is drawn a little bigger as a flat disc, so you can still find it.
    const disc = (frag, uniforms, glow) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader({
        transparent: true, glow, uniforms,
        vertex: 'varying vec2 vQ; void main() { vQ = position.xy; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= 1. - .003 - .006 / length(v.xyz); gl_Position = projectionMatrix * v; }',
        fragment: `varying vec2 vQ; uniform float uTime, uGrow, uOn; void main() { float d = length(vQ), e = fwidth(d) + .001; ${frag}
            #include <out>
          }`
      }));
      m.quaternion.copy(lay); m.position.set(C.pin.x + n.x * 0.003, pinY + 0.003, C.pin.z + n.z * 0.003); m.renderOrder = 4; scene.add(m);
      return m;
    };
    cupDisc = disc(`float hole = 1. - smoothstep(.86 - e, .86 + e, d), a = 1. - smoothstep(1. - e * 1.5, 1., d);
      a *= mix(.75, 1., hole) * mix(smoothstep(.84, .87, d), 1., step(1.02, uGrow)); if (a < .01) discard; gl_FragColor = vec4(mix(vec3(.80), vec3(.012, .014, .016), hole), a);`, { uGrow: val(1), uOn: val(1) });
    cupPulse = disc(`float t = fract(uTime * .5), r = mix(.30, .95, t), w = .012 + e;
      float a = (exp(-pow((d - r) / w, 2.)) * (1. - t) + exp(-pow((d - .30) / w, 2.)) * .8) * uOn; if (a < .004) discard; gl_FragColor = vec4(vec3(.55, 1.5, 1.8) * a, a * .5);`, { uGrow: val(1), uOn: val(0) }, true);
    // With the flag out, a hair-thin light stands over the hole.
    cupBeam = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), shader({
      glow: true, side: THREE.DoubleSide, uniforms: { uOn: val(0) },
      vertex: `varying vec2 vQ; void main() { vQ = vec2(position.x * 2., position.y); vec4 o = modelMatrix * vec4(0., 0., 0., 1.); vec3 s = normalize(cross(cameraPosition - o.xyz, vec3(0., 1., 0.))); float d = distance(cameraPosition, o.xyz);
        gl_Position = projectionMatrix * viewMatrix * vec4(o.xyz + s * position.x * d * .012 + vec3(0., position.y * (.45 + d * .05), 0.), 1.); }`,
      fragment: `varying vec2 vQ; uniform float uOn; void main() { float a = (exp(-vQ.x * vQ.x * 60.) + exp(-vQ.x * vQ.x * 7.) * .22) * pow(max(1. - vQ.y, 0.), 1.4) * uOn; gl_FragColor = vec4(vec3(.6, 1.5, 1.8) * a, a * .6);
          #include <out>
        }`
    }));
    cupBeam.position.set(C.pin.x, pinY, C.pin.z); cupBeam.frustumCulled = false; cupBeam.renderOrder = 4; scene.add(cupBeam);

    // Stick and cloth. Local +x is downwind.
    const k = kit(), cyl = new THREE.CylinderGeometry(1, 1, 1, 12);
    k.add(cyl, '#f1efe6', [0, 1.12, 0], [0, 0, 0], [0.0125, 2.5, 0.0125]);
    for (const y of [0.45, 1.05]) k.add(cyl, '#b8392e', [0, y, 0], [0, 0, 0], [0.0128, 0.28, 0.0128]);
    k.add(new THREE.SphereGeometry(1, 12, 8), '#d9d6cc', [0, 2.38, 0], [0, 0, 0], 0.021);
    flag = prop(k);
    const cloth = new THREE.PlaneGeometry(1, 1, 26, 10); cloth.translate(0.5, -0.5, 0);
    const mat = standard('flag', { roughness: 0.75, side: THREE.DoubleSide, color: '#c4322a' }, {
      vHead: `uniform float uBlow, uPhase; varying vec2 vFu; vec3 cloth(vec2 q) { float u = q.x, droop = mix(1.20, .05, uBlow), ph = u * 6.2 - uPhase + q.y * 1.1, amp = mix(.018, .062, uBlow) * smoothstep(0., .4, u);
          vec3 p = vec3(cos(droop) * u * .78, 2.34 - sin(droop) * u * .70 + q.y * .52, sin(ph) * amp + sin(ph * 2.3 + q.y * 4.) * amp * .22); p.y += sin(ph * .7) * .014 * u - (1. - uBlow) * u * -q.y * .1; return p; }`,
      vertex: [['#include <beginnormal_vertex>', 'vec3 fa = cloth(position.xy), objectNormal = normalize(cross(cloth(position.xy + vec2(.02, 0.)) - fa, cloth(position.xy + vec2(0., .02)) - fa)); vFu = uv;'], ['#include <begin_vertex>', 'vec3 transformed = fa;']],
      fHead: 'varying vec2 vFu;' + LIGHT,
      fragment: [['#include <color_fragment>', 'vec2 hem = min(vFu, 1. - vFu) * vec2(1.5, 1.); diffuseColor.rgb *= mix(.72, 1., smoothstep(.012, .03, min(hem.x, hem.y)));'],
        ['#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse += diffuseColor.rgb * SUNLIGHT * .28 * max(-dot(normal, normalize((viewMatrix * vec4(uSun, 0.)).xyz)), 0.);']]
    });
    flagCloth = new THREE.Mesh(cloth, mat); flagCloth.frustumCulled = false; flagCloth.castShadow = false;

    U.uBlow = val(0.5); U.uPhase = val(0); flag.add(flagCloth);
  }

  function updateFlag(dt) {
    const speed = Math.hypot(wind.x, wind.z);
    if (speed > 0.05) {
      const want = Math.atan2(-wind.z, wind.x); let d = want - flagYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d)); flagYaw += d * Math.min(1, dt * 3);
    }
    flag.rotation.y = flagYaw + Math.sin(clock * 1.3) * 0.06;
    U.uBlow.value = smooth(-0.5, 5, speed) * 0.92 + 0.05 + Math.sin(clock * 2.1) * 0.03;
    U.uPhase.value = (U.uPhase.value + dt * (3 + speed * 1.5)) % (TAU * 1000);
    flagUp = clamp(flagUp + (flagRaised ? dt : -dt) / 0.55, 0, 1);
    cupPulse.material.uniforms.uOn.value = cupBeam.material.uniforms.uOn.value = flagUp;
  }

  function placeFlag() {                       // depends on the camera, so runs just before drawing
    const dist = camera.position.distanceTo(tmpA.set(C.pin.x, pinY, C.pin.z));
    const u = flagUp * flagUp * (3 - 2 * flagUp), s = clamp(dist / 42, 1, 5);
    flag.visible = u < 0.999; cupPulse.visible = cupBeam.visible = flagUp > 0.01;
    flag.position.set(C.pin.x, pinY + u * 3.2, C.pin.z); flag.scale.setScalar(s * Math.max(0.001, 1 - u * u));
    const grow = clamp(dist / 7, 1, 6);
    cupDisc.scale.setScalar(C.cupRadius * 1.16 * grow); cupDisc.material.uniforms.uGrow.value = grow;
    cupPulse.scale.setScalar(0.40 * clamp(dist / 6, 1, 6));
  }

  // ---------------------------------------------------------------- ball

  let ballGroup, ballShadow, ballMat, ballR = 0;

  function buildBall() {
    ballMat = standard('ball', { roughness: 0.28, color: '#f4f4f1', emissive: '#ffffff', emissiveIntensity: 0 }, {
      vHead: 'varying vec3 vB;', vertex: [['#include <begin_vertex>', '#include <begin_vertex>\nvB = position;']],
      // 392 dimples on a golden spiral. The nearest one is found directly, after Keinert et al., "Spherical Fibonacci Mapping".
      fHead: `varying vec3 vB;
        vec4 dimple(vec3 p) {
          const float N = 392., PHI = 1.6180339887; float k = max(2., floor(log2(N * 3.14159265 * 2.2360679 * (1. - p.z * p.z)) / log2(PHI + 1.))), fk = pow(PHI, k) / 2.2360679;
          vec2 F = vec2(floor(fk + .5), floor(fk * PHI + .5)), ka = 2. * F / N, kb = 6.2831853 * (fract((F + 1.) * PHI) - (PHI - 1.));
          mat2 iB = mat2(ka.y, -ka.x, kb.y, -kb.x) / (ka.y * kb.x - ka.x * kb.y); vec2 c = floor(iB * vec2(atan(p.y, p.x), p.z - (1. - 1. / N)));
          float best = 8.; vec3 q = p;
          for (int s = 0; s < 4; s++) {
            float id = clamp(dot(F, c + vec2(s & 1, s >> 1)), 0., N - 1.), a = 6.2831853 * fract(id * PHI), z = 1. - (2. * id + 1.) / N, r = sqrt(1. - z * z);
            vec3 t = vec3(cos(a) * r, sin(a) * r, z); float d = dot(t - p, t - p); if (d < best) { best = d; q = t; }
          }
          return vec4(q, sqrt(best));
        }`,
      fragment: [['#include <color_fragment>', `
        vec3 bn = normalize(vB); vec4 dm = dimple(bn); float fine = 1. - smoothstep(.02, .09, length(fwidth(bn))), dip = 1. - smoothstep(.060, .084, dm.w);
        diffuseColor.rgb *= 1. - .10 * dip * fine;
        float line = smoothstep(.030, .022, abs(bn.y)) * step(abs(bn.z), .45) * step(0., bn.x); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.03, .06, .16), line * .85);`],
        ['#include <normal_fragment_maps>', 'vec3 way = (dm.xyz - bn) / .084; normal = normalize(normal + normalMatrix2 * way * smoothstep(.090, .070, dm.w) * dm.w / .084 * .42 * fine);']]
    });
    const keep = ballMat.onBeforeCompile;      // the dimples are fixed to the ball, so their tilt needs its rotation too
    ballMat.onBeforeCompile = s => { keep(s); s.vertexShader = s.vertexShader.replace('varying vec3 vB;', 'varying vec3 vB; varying mat3 normalMatrix2;').replace('vB = position;', 'vB = position; normalMatrix2 = normalMatrix;'); s.fragmentShader = s.fragmentShader.replace('varying vec3 vB;', 'varying vec3 vB; varying mat3 normalMatrix2;'); };
    ballGroup = new THREE.Mesh(new THREE.SphereGeometry(1, 56, 36), ballMat); ballGroup.visible = false; ballGroup.castShadow = true; scene.add(ballGroup);
    ballShadow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader({
      transparent: true, uniforms: { uAlpha: val(0.5) },
      vertex: 'varying vec2 vQ; void main() { vQ = position.xy; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= 1. - .003 - .010 / length(v.xyz); gl_Position = projectionMatrix * v; }',
      fragment: `varying vec2 vQ; uniform float uAlpha; void main() { float a = exp(-dot(vQ, vQ) * 3.2) * uAlpha * (1. - smoothstep(.8, 1., length(vQ))); if (a < .01) discard; gl_FragColor = vec4(.008, .014, .006, a);
          #include <out>
        }`
    }));
    ballShadow.visible = false; ballShadow.renderOrder = 3; scene.add(ballShadow);
  }

  function setBall(x, y, z, visible) {
    const dx = x - ball.x, dz = z - ball.z, d = Math.hypot(dx, dz);
    if (d > 1e-6 && d < 5 && ballR > 0) {      // roll it about the axis across its path
      tmpQ.setFromAxisAngle(tmpA.set(dz / d, 0, -dx / d), Math.min(0.7, d / ballR)); ballGroup.quaternion.premultiply(tmpQ);
    }
    ball.x = x; ball.y = y; ball.z = z; ball.visible = visible !== false;
    U.uBall.value.set(x, y, z); U.uBallOn.value = ball.visible ? 1 : 0;
  }

  function placeBall() {
    ballGroup.visible = ballShadow.visible = ball.visible;
    if (!ball.visible) return;
    const r0 = C.ballRadius, ground = C.heightAt(ball.x, ball.z), base = Math.max(ground, ground < C.waterLevel ? C.waterLevel : ground);
    const dist = camera.position.distanceTo(tmpA.set(ball.x, ball.y, ball.z)) * Math.tan(camera.fov * Math.PI / 360) / 0.4663;
    ballR = Math.max(r0, dist * 0.0050);
    const up = ball.y - ground, lift = (ballR - r0) * clamp(up / r0, 0, 1);     // stays on the grass when enlarged, drops into the cup
    ballGroup.position.set(ball.x, ball.y + lift, ball.z); ballGroup.scale.setScalar(ballR);
    ballGroup.castShadow = ballR < r0 * 1.6; ballMat.emissiveIntensity = 0.32 * smooth(1.2, 3, ballR / r0);
    const air = Math.max(0, ball.y - r0 - base);
    ballShadow.visible = up > -r0 * 0.5;
    if (base > ground) tmpB.set(0, 1, 0); else { const n = C.normalAt(ball.x, ball.z); tmpB.set(n.x, n.y, n.z); }
    ballShadow.quaternion.setFromUnitVectors(tmpC.set(0, 0, 1), tmpB);
    ballShadow.position.set(ball.x, base + 0.004, ball.z);
    ballShadow.scale.setScalar(ballR * (1.7 + Math.min(2, air * 0.06)));
    ballShadow.material.uniforms.uAlpha.value = 0.85 - 0.45 * smooth(0, 25, air);
  }

  // ---------------------------------------------------------------- aim arc and landing ring

  const ARC = 180, RING = 96, RINGS = 7;
  const arcRun = { n: 0, len: 0, p: new Float32Array(4000 * 3), s: new Float32Array(4000) };
  let arcMesh, arcPos, arcDir, ringMeshes = [], ringPos, hair;

  function buildAim() {
    arcPos = new Float32Array(ARC * 6); arcDir = new Float32Array(ARC * 6);
    const g = new THREE.BufferGeometry(), at = new Float32Array(ARC * 4), idx = [];
    for (let i = 0; i < ARC; i++) { at.set([1, i / (ARC - 1), -1, i / (ARC - 1)], i * 4); if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1); }
    g.setAttribute('position', new THREE.BufferAttribute(arcPos, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aDir', new THREE.BufferAttribute(arcDir, 3).setUsage(THREE.DynamicDrawUsage)); g.setAttribute('aAt', new THREE.BufferAttribute(at, 2)); g.setIndex(idx);
    arcMesh = new THREE.Mesh(g, shader({
      glow: true, side: THREE.DoubleSide, uniforms: { uLen: val(1) },
      vertex: `attribute vec3 aDir; attribute vec2 aAt; varying vec2 vQ; varying float vFade; void main() { vQ = aAt; vec3 V = cameraPosition - position; float d = length(V), w = d * .0065 + .006; vec3 s = cross(aDir, V); float l = length(s);
          vFade = smoothstep(.6, 2.5, d); vec4 v = viewMatrix * vec4(position + s / max(l, 1e-4) * aAt.x * w, 1.); v.xyz *= 1. - min(.02, .06 / d); gl_Position = projectionMatrix * v; }`,
      fragment: `varying vec2 vQ; varying float vFade; uniform float uTime, uLen; void main() {
          float x = abs(vQ.x), core = 1. - smoothstep(.16, .30, x), halo = exp(-x * x * 7.) * (1. - x), s = vQ.y * uLen, flow = pow(.5 + .5 * cos(s * .42 - uTime * 5.), 6.);
          float ends = smoothstep(0., .02, vQ.y) * vFade, a = (core * .92 + halo * .30) * ends * mix(.72, 1., flow);
          gl_FragColor = vec4(mix(vec3(.05, .52, .80), mix(vec3(.55, .93, 1.), vec3(1.3), flow), core) * a, a);
          #include <out>
        }`
    }));
    arcMesh.frustumCulled = false; arcMesh.visible = false; arcMesh.renderOrder = 6; scene.add(arcMesh);

    // Landing ring: slim circles laid on the ground. Drawn twice, faintly where hills or trees hide it.
    const n = (RING + 1) * RINGS, uv = new Float32Array(n * 2), ri = [];
    ringPos = new Float32Array(n * 3);
    for (let j = 0; j < RINGS; j++) for (let i = 0; i <= RING; i++) {
      const k = j * (RING + 1) + i; uv[k * 2] = i / RING; uv[k * 2 + 1] = j / (RINGS - 1);
      if (j < RINGS - 1 && i < RING) ri.push(k, k + 1, k + RING + 1, k + 1, k + RING + 2, k + RING + 1);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(ringPos, 3).setUsage(THREE.DynamicDrawUsage)); rg.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); rg.setIndex(ri);
    for (const hidden of [0, 1]) {
      const m = new THREE.Mesh(rg, shader({
        glow: true, side: THREE.DoubleSide, uniforms: { uSoft: val(hidden ? 0.35 : 1) },
        vertex: 'varying vec2 vUv; void main() { vUv = uv; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= .996; gl_Position = projectionMatrix * v; }',
        fragment: `varying vec2 vUv; uniform float uTime, uSoft;
          float line(float d, float w) { return 1. - smoothstep(w, w + fwidth(d) * 1.3, abs(d)); }
          void main() {
            float r = vUv.y, e = fwidth(r), a4 = abs(fract(vUv.x * 4. + .5) - .5), a72 = abs(fract(vUv.x * 48. + .5) - .5);
            float w = max(.008, e * .75), out1 = line(r - .93, w), in1 = line(r - .62, w * .6), tick = step(.70, r) * step(r, .84) * (1. - smoothstep(.10, .10 + fwidth(vUv.x * 48.), a72)) * step(e, .10);
            float mark = step(.12, r) * step(r, .40) * (1. - smoothstep(.012 / max(r, .1), .012 / max(r, .1) + fwidth(vUv.x * 4.), a4)), dot1 = 1. - smoothstep(.035, .035 + e, r);
            float sweep = pow(fract(vUv.x - uTime * .12), 8.) * smoothstep(.62, .93, r) * step(r, .93);
            float a = max(max(out1, in1 * .7), max(max(tick * .45, mark * .8), dot1)) * uSoft, glow = (exp(-pow((r - .93) / .06, 2.)) * .18 + sweep * .22 + .05) * uSoft * step(r, .995);
            gl_FragColor = vec4(vec3(.95, 1.1, 1.15) * a + vec3(.15, .75, 1.) * glow, a * .9 + glow * .35);
            #include <out>
          }`
      }));
      if (hidden) m.material.depthFunc = THREE.GreaterDepth;
      m.frustumCulled = false; m.visible = false; m.renderOrder = 4 + hidden; scene.add(m); ringMeshes.push(m);
    }
    // A hairline standing on the target, so a ring 200 m away seen edge-on is still easy to find.
    hair = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), shader({
      glow: true, side: THREE.DoubleSide, depthTest: false,
      vertex: `varying vec2 vQ; void main() { vQ = vec2(position.x * 2., position.y); vec3 o = modelMatrix[3].xyz, s = normalize(cross(cameraPosition - o, vec3(0., 1., 0.))); float d = distance(cameraPosition, o);
        gl_Position = projectionMatrix * viewMatrix * vec4(o + s * position.x * d * .010 + vec3(0., position.y * d * .055, 0.), 1.); }`,
      fragment: `varying vec2 vQ; void main() { float a = (exp(-vQ.x * vQ.x * 70.) * .9 + exp(-vQ.x * vQ.x * 8.) * .18) * pow(max(1. - vQ.y, 0.), 1.2); gl_FragColor = vec4(vec3(.65, 1.15, 1.35) * a, a * .8);
          #include <out>
        }`
    }));
    hair.visible = false; hair.frustumCulled = false; hair.renderOrder = 5; scene.add(hair);
  }

  function setAim(points, landing) {
    const A = arcRun; A.n = 0;
    if (points && points.length > 1) {
      const step = Math.max(1, Math.ceil(points.length / 4000)); let len = 0, n = 0;
      for (let i = 0; i < points.length; i += step, n++) {
        const p = points[i], o = n * 3; A.p[o] = p.x; A.p[o + 1] = p.y; A.p[o + 2] = p.z;
        if (n) len += Math.hypot(A.p[o] - A.p[o - 3], A.p[o + 1] - A.p[o - 2], A.p[o + 2] - A.p[o - 1]);
        A.s[n] = len;
      }
      A.n = n; A.len = len;
      for (let i = 0, seg = 0; i < ARC; i++) {
        const s = Math.pow(i / (ARC - 1), 1.25) * len, q = i * 6;
        while (seg < n - 2 && A.s[seg + 1] < s) seg++;
        const t = clamp((s - A.s[seg]) / Math.max(1e-6, A.s[seg + 1] - A.s[seg]), 0, 1), a = seg * 3;
        for (let c = 0; c < 3; c++) { arcPos[q + c] = arcPos[q + 3 + c] = lerp(A.p[a + c], A.p[a + 3 + c], t) + (c === 1 ? 0.02 : 0); arcDir[q + c] = arcDir[q + 3 + c] = A.p[a + 3 + c] - A.p[a + c]; }
      }
      arcMesh.geometry.attributes.position.needsUpdate = arcMesh.geometry.attributes.aDir.needsUpdate = true; arcMesh.material.uniforms.uLen.value = len;
    }
    arcMesh.visible = A.n > 1 && A.len > 0.05;

    const on = !!landing;
    ringMeshes[0].visible = ringMeshes[1].visible = hair.visible = on;
    if (!on) return;
    const R = (landing.r || 4) / 0.93;
    for (let j = 0, o = 0; j < RINGS; j++) for (let i = 0; i <= RING; i++, o += 3) {
      const a = i / RING * TAU, r = R * j / (RINGS - 1), x = landing.x + Math.cos(a) * r, z = landing.z + Math.sin(a) * r;
      ringPos[o] = x; ringPos[o + 1] = topAt(x, z) + 0.04; ringPos[o + 2] = z;
    }
    ringMeshes[0].geometry.attributes.position.needsUpdate = true;
    hair.position.set(landing.x, topAt(landing.x, landing.z), landing.z);
  }

  // ---------------------------------------------------------------- putting grid

  const GX = 33, GZ = 97, BEADS = 300;
  const grid = { on: false, key: '', w: 1, l: 1, cell: 1, back: 0, ox: 0, oz: 0, ux: 0, uz: 0, h: new Float32Array(GX * GZ), sx: new Float32Array(GX * GZ), sz: new Float32Array(GX * GZ) };
  const bead = { u: new Float32Array(BEADS), v: new Float32Array(BEADS), along: new Float32Array(BEADS), age: new Float32Array(BEADS), life: new Float32Array(BEADS) };
  let gridMesh, beadMesh, beadPos, beadDir;
  // Flat is a cool green; the steeper the ground, the hotter the line.
  const RAMP = `vec3 ramp(float s) { vec3 c = mix(vec3(.10, .95, .55), vec3(.45, 1., .12), smoothstep(.004, .018, s)); c = mix(c, vec3(1.25, .78, .08), smoothstep(.018, .034, s)); return mix(c, vec3(1.5, .20, .08), smoothstep(.034, .052, s)); }`;

  function buildPuttGrid() {
    const n = GX * GZ, idx = [];
    for (let j = 0; j < GZ - 1; j++) for (let i = 0; i < GX - 1; i++) { const a = j * GX + i, b = a + GX; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    const g = new THREE.BufferGeometry(), dyn = (k, s) => g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(n * s), s).setUsage(THREE.DynamicDrawUsage));
    dyn('position', 3); dyn('aAt', 2); dyn('aSlope', 1); g.setIndex(idx);
    gridMesh = new THREE.Mesh(g, shader({
      glow: true, side: THREE.DoubleSide, uniforms: { uCell: val(1), uHalf: val(new THREE.Vector3()), uPin2: val(new THREE.Vector2(C.pin.x, C.pin.z)) },
      vertex: `attribute vec2 aAt; attribute float aSlope; varying vec2 vAt, vW; varying float vS;
        void main() { vAt = aAt; vS = aSlope; vW = position.xz; vec4 v = modelViewMatrix * vec4(position, 1.); v.xyz *= 1. - .003 - .004 / length(v.xyz); gl_Position = projectionMatrix * v; }`,
      fragment: `varying vec2 vAt, vW; varying float vS; uniform float uCell; uniform vec3 uHalf; uniform vec2 uPin2; ${RAMP}
        void main() {
          vec2 q = vAt / uCell, f = abs(fract(q + .5) - .5) * uCell, e = fwidth(vAt), w = vec2(.004) + e * .55;
          vec2 l = 1. - smoothstep(w, w + e * .9, f), h = exp(-f * f / (.0011 + e * e * 5.));
          vec2 edge = min(vec2(uHalf.x) - abs(vAt.x), vec2(vAt.y + uHalf.y, uHalf.z - vAt.y));
          float fade = smoothstep(0., uHalf.x * .4, edge.x) * smoothstep(0., 1.2, min(edge.x, edge.y)) * step(.135, distance(vW, uPin2)) * smoothstep(.05, .30, length(vAt));   // clear round the hole and the ball
          float a = max(l.x, l.y) * .85 * fade, glow = max(h.x, h.y) * .20 * fade; vec3 c = ramp(vS);
          gl_FragColor = vec4(c * (a + glow), a * .9 + glow * .3);
          #include <out>
        }`
    }));
    gridMesh.frustumCulled = false; gridMesh.visible = false; gridMesh.renderOrder = 2; scene.add(gridMesh);

    beadPos = new Float32Array(BEADS * 4); beadDir = new Float32Array(BEADS * 4);
    beadMesh = new THREE.Mesh(quadInstances({ aPos: [beadPos, 4], aDir: [beadDir, 4] }, true), shader({
      glow: true, side: THREE.DoubleSide,
      vertex: `attribute vec4 aPos, aDir; varying vec2 vQ; varying float vS, vA;   // aPos.w = pull along the line, aDir = downhill xyz, opacity
        void main() {
          vQ = position.xy * 2.; vS = aPos.w; vA = aDir.w; vec3 side = normalize(cross(aDir.xyz, vec3(0., 1., 0.)));
          float d = distance(aPos.xyz, cameraPosition), r = clamp(d * .0042, .012, .12), l = r * (2.4 + min(7., vS * 170.));
          vec4 v = viewMatrix * vec4(aPos.xyz + aDir.xyz * vQ.x * l + side * vQ.y * r, 1.); v.xyz *= 1. - .005 - .012 / length(v.xyz); gl_Position = projectionMatrix * v;
        }`,
      fragment: `varying vec2 vQ; varying float vS, vA; ${RAMP}
        void main() {
          float x = vQ.x, tail = smoothstep(-1., .7, x) * (1. - smoothstep(.75, 1., x)), a = exp(-vQ.y * vQ.y * 9.) * tail * vA, head = exp(-(pow((x - .68) * 4.5, 2.) + vQ.y * vQ.y * 7.)) * vA;
          gl_FragColor = vec4((ramp(vS) * .5 + .6) * a + vec3(1.7) * head, max(a, head) * .75);
          #include <out>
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
    grid.back = 1.5; grid.l = d + 4; grid.w = clamp(d * 0.55, 6, 12); grid.cell = d < 7 ? 0.5 : 1;
    const P = gridMesh.geometry.attributes.position.array, A = gridMesh.geometry.attributes.aAt.array, S = gridMesh.geometry.attributes.aSlope.array;
    const du = grid.w / (GX - 1), dv = grid.l / (GZ - 1);
    for (let j = 0, k = 0; j < GZ; j++) for (let i = 0; i < GX; i++, k++) {
      const u = i * du - grid.w / 2, v = j * dv - grid.back, x = grid.ox - grid.uz * u + grid.ux * v, z = grid.oz + grid.ux * u + grid.uz * v;
      grid.h[k] = C.heightAt(x, z);
      P[k * 3] = x; P[k * 3 + 1] = grid.h[k] + 0.010; P[k * 3 + 2] = z; A[k * 2] = u; A[k * 2 + 1] = v;
    }
    for (let j = 0, k = 0; j < GZ; j++) for (let i = 0; i < GX; i++, k++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(GX - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(GZ - 1, j + 1);
      grid.sx[k] = (grid.h[j * GX + i1] - grid.h[j * GX + i0]) / ((i1 - i0) * du); grid.sz[k] = (grid.h[j1 * GX + i] - grid.h[j0 * GX + i]) / ((j1 - j0) * dv);
      S[k] = Math.hypot(grid.sx[k], grid.sz[k]);
    }
    for (const n of ['position', 'aAt', 'aSlope']) gridMesh.geometry.attributes[n].needsUpdate = true;
    const u = gridMesh.material.uniforms; u.uCell.value = grid.cell; u.uHalf.value.set(grid.w / 2, grid.back, grid.l - grid.back);
    for (let i = 0; i < BEADS; i++) { spawnBead(i); bead.age[i] = Math.random() * bead.life[i]; }
  }

  // Lights run along the grid lines, always downhill; the steeper the line, the faster.
  function spawnBead(i) {
    const c = grid.cell, u = (Math.random() - 0.5) * grid.w * 0.92, v = Math.random() * (grid.l - 0.4) - grid.back + 0.2, along = Math.random() < 0.5 ? 1 : 0;
    bead.along[i] = along; bead.u[i] = along ? Math.round(u / c) * c : u; bead.v[i] = along ? v : Math.round(v / c) * c;
    bead.age[i] = 0; bead.life[i] = 1.6 + Math.random() * 1.6;
  }

  // Bilinear lookup in one of the grid arrays.
  function gridAt(m, k, fu, fv) { return lerp(lerp(m[k], m[k + 1], fu), lerp(m[k + GX], m[k + GX + 1], fu), fv); }

  function updateBeads(dt) {
    if (!grid.on) return;
    const du = grid.w / (GX - 1), dv = grid.l / (GZ - 1);
    for (let i = 0; i < BEADS; i++) {
      bead.age[i] += dt; if (bead.age[i] >= bead.life[i]) spawnBead(i);
      const gi = clamp((bead.u[i] + grid.w / 2) / du, 0, GX - 1.001), gj = clamp((bead.v[i] + grid.back) / dv, 0, GZ - 1.001);
      const a = Math.floor(gi), b = Math.floor(gj), fu = gi - a, fv = gj - b, k = b * GX + a, along = bead.along[i];
      const pull = along ? gridAt(grid.sz, k, fu, fv) : gridAt(grid.sx, k, fu, fv), way = pull > 0 ? -1 : 1, s = Math.abs(pull);
      if (along) bead.v[i] -= pull * 22 * dt; else bead.u[i] -= pull * 22 * dt;
      const lx = along ? 0 : way, lz = along ? way : 0, o = i * 4, u = bead.u[i], v = bead.v[i];
      beadPos[o] = grid.ox - grid.uz * u + grid.ux * v; beadPos[o + 1] = gridAt(grid.h, k, fu, fv) + 0.016; beadPos[o + 2] = grid.oz + grid.ux * u + grid.uz * v; beadPos[o + 3] = s;
      beadDir[o] = -grid.uz * lx + grid.ux * lz; beadDir[o + 1] = -s; beadDir[o + 2] = grid.ux * lx + grid.uz * lz;
      const t = bead.age[i] / bead.life[i], edge = Math.min(grid.w / 2 - Math.abs(u), v + grid.back, grid.l - grid.back - v);
      beadDir[o + 3] = Math.min(1, t * 6, (1 - t) * 4) * smooth(0.2, 1.6, edge) * (0.35 + 0.65 * smooth(0.002, 0.012, s));
    }
    beadMesh.geometry.attributes.aPos.needsUpdate = beadMesh.geometry.attributes.aDir.needsUpdate = true;
  }

  // ---------------------------------------------------------------- ball streak

  // The ball's path is kept in a small texture. The graphics card builds everything from it: a hair-thin bright core,
  // soft mist, and filaments that peel away and curl as they age.
  const PATH = 1024, STRANDS = 17, STREAKS = {     // filaments, mist, how far they spread (m), core width; tint; seconds
    normal: { style: [0, 0.16, 0.22, 0.75], tint: [0.80, 0.92, 1.05], life: 1.0 },
    boost: { style: [0.45, 0.45, 0.42, 1.0], tint: [0.42, 0.70, 1.25], life: 1.35 },
    perfect: { style: [1, 0.8, 0.95, 1.3], tint: [0.30, 0.95, 1.30], life: 1.9 }
  };
  const streak = { kind: null, n: 0, head: 0, dist: 0, x: 0, y: 0, z: 0, now: 0, emit: 0, data: new Float32Array(PATH * 8) };
  let streakMesh, headGlow;

  function buildTrail() {
    const at = new Float32Array(PATH * 2 * STRANDS * 3), idx = new Uint32Array((PATH - 1) * 6 * STRANDS); let v = 0, k = 0;
    for (let s = 0; s < STRANDS; s++) for (let i = 0; i < PATH; i++) {
      if (i) { idx.set([v - 2, v - 1, v, v, v - 1, v + 1], k); k += 6; }
      at.set([i, 1, s, i, -1, s], v * 3); v += 2;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(at, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const t = new THREE.DataTexture(streak.data, PATH, 2, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true;
    U.uPath = val(t); U.uRun = val(new THREE.Vector4()); U.uStyle = val(new THREE.Vector4()); U.uTint = val(new THREE.Vector3()); // uRun: samples, newest slot, now, metres travelled
    streakMesh = new THREE.Mesh(g, shader({
      glow: true, side: THREE.DoubleSide, uniforms: { uLife: val(1) },
      vertex: `uniform sampler2D uPath; uniform vec4 uRun, uStyle; uniform float uLife; uniform vec2 uWind; varying vec4 vQ; varying vec3 vK;   // vQ: side, age 0..1, phase, strand. vK: openness, metres behind the ball, brightness
        float h(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
        ivec2 slot(float i, int row) { return ivec2(int(mod(uRun.y - clamp(i, 0., uRun.x - 1.) + ${PATH}., ${PATH}.)), row); }
        vec3 at(float i) { return texelFetch(uPath, slot(i, 0), 0).xyz; }
        vec3 swirl(float i, float n, out vec3 info) {
          vec4 a = texelFetch(uPath, slot(i, 0), 0); float s = texelFetch(uPath, slot(i, 1), 0).x, age = max(uRun.z - a.w, 0.), behind = max(uRun.w - s, 0.);
          float open = 1. - exp(-(age * 2.0 + behind * .085)); info = vec3(age / uLife, s, open);
          if (n < .5) return a.xyz;
          vec3 T = normalize(at(i - 1.) - at(i + 1.) + vec3(1e-5)), X = normalize(cross(T, vec3(0., 1., .02))), Y = cross(X, T);
          float r = uStyle.z * open * (.30 + .85 * h(n)), w = .8 + .7 * h(n + 3.), p = s * w + n * 2.399 + age * (1.0 + h(n + 7.));
          vec3 o = X * cos(p) + Y * sin(p);
          o += (X * sin(s * 2.7 * w + n * 9. + age * 2.1) + Y * cos(s * 2.3 * w + n * 4. - age * 1.7)) * .42 + T * sin(s * 1.9 + n * 5. + age * 1.3) * .8;
          o *= .65 + .35 * sin(s * .37 + n * 1.7);
          return a.xyz + o * r + vec3(uWind.x, .35, uWind.y) * age * age * .12;
        }
        void main() {
          float i = min(position.x, uRun.x - 1.), n = position.z;          // unused samples pile up on the oldest one and vanish
          vec3 info, q1, q2; vec3 p = swirl(i, n, info), T = swirl(i - 1., n, q1) - swirl(i + 1., n, q2), V = cameraPosition - p; float d = length(V);
          float mist = step(.5, n) * step(n, 4.5), wide = n < .5 ? .004 * uStyle.w + d * .0070 * uStyle.w : mist > .5 ? uStyle.z * (.015 + .75 * info.z) : .0015 + .030 * info.z * (.5 + h(n + 5.)) + d * .0011;
          if (n > .5) wide = min(wide, d * .10); vec3 S = cross(T, V); float l = length(S); p += S / max(l, 1e-5) * position.y * wide;
          float across = smoothstep(.18, .60, l / max(length(T) * d, 1e-5));   // ribbons seen end-on would fan out, so let them go
          vQ = vec4(position.y, info.x, info.y, n); vK = vec3(info.z, max(uRun.w - info.y, 0.), n < .5 ? smoothstep(.05, .3, d) : smoothstep(.35, 1.8, d) * smoothstep(.1, 1.5, info.y) * across);
          gl_Position = n > .5 && (mist > .5 ? uStyle.y : uStyle.x) <= 0. ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(p, 1.);
        }`,
      fragment: `varying vec4 vQ; varying vec3 vK; uniform vec4 uStyle; uniform vec3 uTint; uniform float uTime; ${NOISE}
        void main() {
          float x = vQ.x, t = vQ.y, s = vQ.z, n = vQ.w; if (t > 1.) discard; vec3 c; float a;
          if (n < .5) {
            float f = pow(1. - t, 1.6), core = exp(-x * x * 90.), halo = exp(-x * x * 9.) * (1. - x * x), near = exp(-vK.y * .22);
            c = vec3(3.2, 3.4, 3.6) * core * f + uTint * halo * f * (.45 + 1.3 * near) * (.35 + .65 * uStyle.w); a = core * f * .9 + halo * f * .12;
          } else if (n < 4.5) {
            vec4 m = texture2D(uNoise, vec2(s * .045 + n * .37, x * .13 + n * .21 + t * .10)); float smoke = smoothstep(.40, .74, m.r * .55 + m.b * .55) * (1. - x * x) * (1. - x * x);
            a = smoke * uStyle.y * pow(1. - t, 1.3) * smoothstep(.02, .25, vK.x) * (1. - .55 * vK.x); c = (uTint * .75 + .12) * a; a *= .22;
          } else {
            float streaky = texture2D(uNoise, vec2(s * .07 + n * .13, n * .31)).g, line = exp(-x * x * 5.) * (1. - x * x), on = smoothstep(.40, .62, streaky + .10 * sin(s * .6 + n));
            a = line * on * uStyle.x * pow(1. - t, 1.5) * smoothstep(.01, .10, vK.x) * mix(.95, .22, vK.x) * (.35 + .65 * smoothstep(.45, .7, texture2D(uNoise, vec2(s * .21, n * .17 + t)).r)); c = mix(uTint, vec3(1.1), .3) * a * 1.6; a *= .3;
          }
          gl_FragColor = vec4(c, a) * vK.z;
          #include <out>
        }`
    }));
    streakMesh.frustumCulled = false; streakMesh.visible = false; streakMesh.renderOrder = 7; scene.add(streakMesh);

    headGlow = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shader({
      glow: true,
      vertex: 'varying vec2 vQ; void main() { vQ = position.xy; vec4 v = viewMatrix * vec4(modelMatrix[3].xyz, 1.); float d = length(v.xyz); v.xy += position.xy * (.05 + d * .026) * length(modelMatrix[0].xyz); v.xyz *= 1. - min(.1, .03 / d); gl_Position = projectionMatrix * v; }',
      fragment: `varying vec2 vQ; uniform vec3 uTint; uniform vec4 uStyle; void main() { float d2 = dot(vQ, vQ), a = exp(-d2 * 9.) * .55 + exp(-d2 * 70.) * .9; a *= 1. - smoothstep(.6, 1., d2); gl_FragColor = vec4((uTint * .8 + .25) * a * uStyle.w, a * .12);
          #include <out>
        }`
    }));
    headGlow.frustumCulled = false; headGlow.visible = false; headGlow.renderOrder = 7; scene.add(headGlow);
  }

  function trail(kind) {
    streak.kind = STREAKS[kind] || null; streak.n = 0; streak.head = 0; streak.dist = 0; streak.now = 0; streak.emit = 0; streakMesh.visible = headGlow.visible = false;
    if (streak.kind) { U.uStyle.value.fromArray(streak.kind.style); U.uTint.value.fromArray(streak.kind.tint); streakMesh.material.uniforms.uLife.value = streak.kind.life; }
  }

  function dropSample(x, y, z, when) {
    const s = streak, o = s.head * 4;
    s.data[o] = x; s.data[o + 1] = y; s.data[o + 2] = z; s.data[o + 3] = when; s.data[PATH * 4 + o] = s.dist;
  }

  function updateTrail(dt) {
    const s = streak;
    if (!s.kind) return;
    s.now += dt;
    if (!ball.visible) return;
    if (!s.n) { s.x = ball.x; s.y = ball.y; s.z = ball.z; s.n = 2; dropSample(ball.x, ball.y, ball.z, s.now); s.head = 1; dropSample(ball.x, ball.y, ball.z, s.now); U.uPath.value.needsUpdate = true; return; }
    const dx = ball.x - s.x, dy = ball.y - s.y, dz = ball.z - s.z, d = Math.hypot(dx, dy, dz);
    if (d > 25) { s.n = 0; return; }             // moved to a new shot
    if (d < 1e-6) return;
    // Fixed samples behind, and one live sample that always sits on the ball.
    let done = 0; const from = s.dist, last = (s.head + PATH - 1) % PATH;
    let since = from - s.data[PATH * 4 + last * 4], gap = Math.min(0.12, 0.02 + from * 0.03);
    while (since + (d - done) >= gap) {
      const step = gap - since; done += step; const t = done / d; s.dist = from + done;
      dropSample(s.x + dx * t, s.y + dy * t, s.z + dz * t, s.now - dt * (1 - t));
      s.head = (s.head + 1) % PATH; if (s.n < PATH) s.n++;
      since = 0; gap = Math.min(0.12, 0.02 + s.dist * 0.03);
    }
    s.dist = from + d; dropSample(ball.x, ball.y, ball.z, s.now); U.uPath.value.needsUpdate = true;
    if (s.kind === STREAKS.perfect) for (s.emit += d; s.emit > 0.55; s.emit -= 0.55) {     // sparks shaken off along the way
      const t = 1 - Math.min(1, s.emit / Math.max(d, 1e-6) * Math.random()), v = 2.2, i = spawn(s.x + dx * t, s.y + dy * t, s.z + dz * t, half() * v, half() * v, half() * v, 0.35 + Math.random() * 0.5, 0.012, 0.003, 8);
      if (i >= 0) { P.mode[i] = 3; P.glow[i] = 1; P.grav[i] = 2.5; P.drag[i] = 1.2; P.minpx[i] = 1; paintP(i, PAL.spark[Math.random() * 3 | 0]); }
    }
    s.x = ball.x; s.y = ball.y; s.z = ball.z;
  }
  const half = () => Math.random() - 0.5;

  function placeTrail() {
    const s = streak; streakMesh.visible = !!s.kind && s.n > 2 && s.dist > 0.01; headGlow.visible = streakMesh.visible && ball.visible;
    if (!streakMesh.visible) return;
    U.uRun.value.set(s.n, s.head, s.now, s.dist); headGlow.position.copy(ballGroup.position); headGlow.scale.setScalar(smooth(0, 1.5, s.dist));
  }

  // ---------------------------------------------------------------- particles

  const PMAX = 1800, P = { n: 0 };
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'age', 'life', 's0', 's1', 'rot', 'vrot', 'shape', 'mode', 'r', 'g', 'b', 'grav', 'drag', 'floor', 'tumble', 'flutter', 'bias', 'glow', 'alpha', 'minpx', 'aspect']) P[k] = new Float32Array(PMAX);
  const PKEYS = Object.keys(P).filter(k => k !== 'n'), PATTRS = ['aA', 'aB', 'aC', 'aD'];
  // mode: 0 faces the camera, 1 lies flat on the ground, 3 stretched along its motion
  let partMesh, pA, pB, pC, pD, PAL;

  // 4 x 4 sheet: 0 dust, 1 blade, 2 soil, 3 drop, 4 leaf, 5 petal, 6 turf clod, 7 cloud of grains, 8 spark, 9 foil, 10 ring, 11 pine needles, 12 flash, 13 grain, 14 water sheet, 15 wisp
  function paintSheet(g) {
    const S = 256, rnd = seeded(21), cell = (i, draw) => { g.save(); g.beginPath(); g.rect((i % 4) * S, (i >> 2) * S, S, S); g.clip(); g.translate((i % 4) * S + 128, (i >> 2) * S + 128); g.lineCap = g.lineJoin = 'round'; draw(); g.restore(); };
    const soft = (x, y, r, c, a) => { const q = g.createRadialGradient(x, y, 0, x, y, r); q.addColorStop(0, `rgba(${c},${a})`); q.addColorStop(0.5, `rgba(${c},${a * 0.42})`); q.addColorStop(1, `rgba(${c},0)`); g.fillStyle = q; g.fillRect(-128, -128, 256, 256); };
    const blob = (n, r, j) => { g.beginPath(); for (let i = 0; i < n; i++) { const a = i / n * TAU, q = r * (1 - j * rnd()); g[i ? 'lineTo' : 'moveTo'](Math.cos(a) * q, Math.sin(a) * q); } g.closePath(); g.fill(); };
    cell(0, () => { for (let i = 0; i < 46; i++) { const a = rnd() * TAU, r = Math.sqrt(rnd()) * 64, v = 205 + rnd() * 50 | 0; soft(Math.cos(a) * r, Math.sin(a) * r, 26 + rnd() * 34, `${v},${v},${v}`, 0.16); } });
    cell(1, () => { const q = g.createLinearGradient(0, 116, 0, -116); q.addColorStop(0, '#9a9a80'); q.addColorStop(0.3, '#c8c8c8'); q.addColorStop(1, '#ffffff'); g.fillStyle = q; g.beginPath(); g.moveTo(-9, 116); g.quadraticCurveTo(-26, -10, 22, -118); g.quadraticCurveTo(8, 0, 9, 116); g.fill(); });
    cell(2, () => { g.fillStyle = '#b0b0b0'; blob(11, 96, 0.4); g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.ellipse(-22, -26, 34, 22, -0.5, 0, TAU); g.fill(); g.fillStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.ellipse(20, 34, 46, 26, -0.4, 0, TAU); g.fill(); });
    cell(3, () => { const q = g.createRadialGradient(0, 24, 4, 0, 24, 66); q.addColorStop(0, 'rgba(215,235,240,.35)'); q.addColorStop(0.75, 'rgba(225,240,245,.55)'); q.addColorStop(1, 'rgba(255,255,255,.95)'); g.fillStyle = q; g.beginPath(); g.moveTo(0, -112); g.bezierCurveTo(12, -44, 56, -8, 56, 34); g.arc(0, 34, 56, 0, Math.PI); g.bezierCurveTo(-56, -8, -12, -44, 0, -112); g.fill(); soft(-18, 16, 22, '255,255,255', 1); });
    cell(4, () => { g.fillStyle = '#e4e4e4'; g.beginPath(); g.moveTo(-112, 0); g.quadraticCurveTo(-10, -66, 112, 0); g.quadraticCurveTo(-10, 66, -112, 0); g.fill(); g.fillStyle = 'rgba(0,0,0,.22)'; g.beginPath(); g.moveTo(-112, 0); g.quadraticCurveTo(-10, 66, 112, 0); g.fill(); g.strokeStyle = 'rgba(255,255,255,.6)'; g.lineWidth = 4; g.beginPath(); g.moveTo(-108, 0); g.lineTo(104, 0); g.stroke(); });
    cell(5, () => { const q = g.createLinearGradient(0, 96, 0, -96); q.addColorStop(0, '#d9a0b0'); q.addColorStop(1, '#ffffff'); g.fillStyle = q; g.beginPath(); g.moveTo(0, 96); g.bezierCurveTo(-90, 30, -72, -80, -20, -94); g.lineTo(0, -70); g.lineTo(20, -94); g.bezierCurveTo(72, -80, 90, 30, 0, 96); g.fill(); });
    cell(6, () => { g.fillStyle = '#5b4028'; g.save(); g.translate(0, 34); g.scale(1.15, 0.55); blob(13, 84, 0.3); g.restore(); for (let i = 0; i < 46; i++) { const x = (rnd() - 0.5) * 150, l = 60 + rnd() * 60; g.strokeStyle = `hsl(${82 + rnd() * 20},42%,${22 + rnd() * 24}%)`; g.lineWidth = 5; g.beginPath(); g.moveTo(x, 24); g.quadraticCurveTo(x + (rnd() - 0.5) * 20, -10, x * 1.2 + (rnd() - 0.5) * 40, 20 - l); g.stroke(); } });
    cell(7, () => { for (let i = 0; i < 230; i++) { const a = rnd() * TAU, r = Math.pow(rnd(), 0.7) * 116, v = 150 + rnd() * 105 | 0; g.fillStyle = `rgba(${v},${v},${v},${0.95 - r / 190})`; g.beginPath(); g.arc(Math.cos(a) * r, Math.sin(a) * r, 1.5 + rnd() * 3, 0, TAU); g.fill(); } });
    cell(8, () => { soft(0, 0, 124, '255,255,255', 1); soft(0, 0, 60, '255,255,255', 1); });
    cell(9, () => { const q = g.createLinearGradient(-90, -50, 90, 50); q.addColorStop(0, '#ffffff'); q.addColorStop(0.5, '#a8a8a8'); q.addColorStop(1, '#f2f2f2'); g.fillStyle = q; g.fillRect(-84, -46, 168, 92); });
    cell(10, () => { for (let i = 0; i < 9; i++) { g.strokeStyle = `rgba(255,255,255,${0.10 + i * 0.012})`; g.lineWidth = 17 - i * 1.9; g.beginPath(); g.arc(0, 0, 114, 0, TAU); g.stroke(); } });
    cell(11, () => { for (let i = 0; i < 9; i++) { g.strokeStyle = `rgb(${170 + rnd() * 80 | 0},${190 + rnd() * 60 | 0},${160 + rnd() * 60 | 0})`; g.lineWidth = 5; const a = (i / 8 - 0.5) * 0.7; g.beginPath(); g.moveTo(-100, 0); g.lineTo(-100 + Math.cos(a) * 205, Math.sin(a) * 205); g.stroke(); } });
    cell(12, () => { soft(0, 0, 126, '255,255,255', 0.55); soft(0, 0, 70, '255,255,255', 0.8); soft(0, 0, 34, '255,255,255', 1); });
    cell(13, () => { g.fillStyle = '#e8e8e8'; blob(9, 104, 0.22); g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.ellipse(18, 30, 66, 44, 0, 0, TAU); g.fill(); });
    cell(14, () => { for (let i = 0; i < 70; i++) { const u = rnd() * 2 - 1, h = (0.35 + 0.65 * rnd()) * (1 - Math.abs(u) * 0.45) * 205; const q = g.createLinearGradient(0, 118, 0, 118 - h); q.addColorStop(0, 'rgba(235,245,248,.30)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.strokeStyle = q; g.lineWidth = 3 + rnd() * 9; g.beginPath(); g.moveTo(u * 66, 118); g.quadraticCurveTo(u * 84, 118 - h * 0.6, u * 114, 118 - h); g.stroke(); } });
    cell(15, () => { for (let i = 0; i < 26; i++) { g.strokeStyle = `rgba(255,255,255,${0.05 + rnd() * 0.07})`; g.lineWidth = 2 + rnd() * 9; const k = (rnd() - 0.5) * 44; g.beginPath(); g.moveTo(-104, 40 + k * 0.3); g.bezierCurveTo(-30, -70 + k, 10, 66 + k, 60, -10 + k); g.quadraticCurveTo(92, -62 + k * 0.5, 40, -66 + k * 0.4); g.stroke(); } });
  }

  function buildParticles() {
    const set = l => l.map(c => Array.isArray(c) ? new THREE.Color(...c) : lin(c));
    PAL = {
      grass: set(['#7d9f4a', '#5d8038', '#4b6b2c', '#93ad5c']), soil: set(['#6b4c30', '#4d3621', '#7d5c3c']), sand: set(['#e6d6b2', '#d8c49a', '#efe3c6']), plain: set(['#ffffff']), dust: set(['#cfc6b0', '#bdb49c']),
      water: set(['#eaf4f6', '#d5e8ec']), leaf: set(['#5f7d33', '#7c9440', '#4a6428']), petal: set(['#f3cbd6', '#f8dfe5', '#e6aebf']), needle: set(['#3f5a34', '#56703f']),
      foil: set(['#e9c766', '#f6e6b4', '#ffffff', '#cfe3ee', '#d9b04a']), crumb: set(['#c99a5e', '#a87742', '#dcb47c']),
      spark: set([[1.6, 2.6, 3.0], [0.7, 2.1, 3.0], [2.6, 2.8, 3.0]]), flash: set([[1.5, 2.3, 2.7]]), haze: set([[0.25, 0.8, 1.1]]), ring: set([[0.6, 1.25, 1.5]]), white: set([[0.9, 0.95, 1.0]])
    };
    pA = new Float32Array(PMAX * 4); pB = new Float32Array(PMAX * 4); pC = new Float32Array(PMAX * 4); pD = new Float32Array(PMAX * 4);
    const sheet = canvas(1024, 1024, paintSheet, { premultiplyAlpha: true, flipY: false });
    partMesh = new THREE.Mesh(quadInstances({ aA: [pA, 4], aB: [pB, 4], aC: [pC, 4], aD: [pD, 4] }, true), shader({
      glow: true, side: THREE.DoubleSide, uniforms: { uArt: val(sheet) },
      vertex: `attribute vec4 aA, aB, aC, aD;    // A: position, size. B: rotation, picture, opacity, mode (+10 when it glows). C: colour, pull towards camera. D: motion or squash, smallest size on screen
        varying vec2 vUv; varying vec4 vC; varying float vGlow; ${LIGHT}
        void main() {
          vec2 q = position.xy * 2.; vGlow = step(5., aB.w); float mode = aB.w - vGlow * 10.;
          vUv = (vec2(mod(aB.y, 4.), floor(aB.y / 4.)) + vec2(q.x, -q.y) * .49 + .5) * .25;
          vec4 v = viewMatrix * vec4(aA.xyz, 1.); float a = aB.x, s = max(aA.w, -v.z * .00085 * aD.w * step(1e-5, aA.w)); mat2 R = mat2(cos(a), sin(a), -sin(a), cos(a));
          vC = vec4(aC.rgb * mix(SUNLIGHT * 1.05 + skylight(vec3(0., .5, 0.)) * .9, vec3(1.), vGlow), aB.z);
          if (mode > .5 && mode < 1.5) { vec2 g = R * q * s; v = viewMatrix * vec4(aA.xyz + vec3(g.x, 0., g.y), 1.); }
          else if (mode > 2.5) { vec3 m = (viewMatrix * vec4(aD.xyz, 0.)).xyz; float l = length(m.xy); vec2 u = l > .001 ? m.xy / l : vec2(0., 1.); v.xy += (vec2(u.y, -u.x) * q.x * mix(1., .5, vGlow) + u * q.y * (1. + vGlow * 2. + min(l * .55, 5.))) * s; }
          else v.xy += R * (q * vec2(aD.x, aD.y) * s);
          float len = length(v.xyz); v.xyz *= 1. - min(.7, aC.w / len); gl_Position = projectionMatrix * v;
        }`,
      fragment: `uniform sampler2D uArt; varying vec2 vUv; varying vec4 vC; varying float vGlow;
        void main() { vec4 t = texture2D(uArt, vUv); float a = t.a * vC.a; if (a < .004) discard; vec3 c = pow(t.rgb / max(t.a, .004), vec3(2.2)) * vC.rgb;
          gl_FragColor = vec4(c, 1.);
          #include <out>
          gl_FragColor = vec4(gl_FragColor.rgb * a, a * mix(1., .15, vGlow));
        }`
    }));
    partMesh.frustumCulled = false; partMesh.renderOrder = 8; partMesh.geometry.instanceCount = 0; scene.add(partMesh);
  }

  // Returns the new particle's index, or -1 when the pool is full. s0 -> s1 is its size over its life.
  function spawn(x, y, z, vx, vy, vz, life, s0, s1, shape) {
    if (P.n >= PMAX) return -1;
    const i = P.n++;
    for (const k of PKEYS) P[k][i] = 0;
    P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz; P.life[i] = life; P.s0[i] = s0; P.s1[i] = s1; P.shape[i] = shape;
    P.r[i] = P.g[i] = P.b[i] = P.alpha[i] = P.aspect[i] = 1; P.floor[i] = -1e3;
    return i;
  }
  function paintP(i, c) { P.r[i] = c.r; P.g[i] = c.g; P.b[i] = c.b; }

  function updateParticles(dt) {
    let i = 0;
    while (i < P.n) {
      P.age[i] += dt;
      if (P.age[i] >= P.life[i]) {               // move the last one into this slot
        const l = --P.n; if (l !== i) for (const k of PKEYS) P[k][i] = P[k][l];
        P.age[i] -= dt; continue;
      }
      const o = i * 4, age = P.age[i];
      if (age < 0) { pB[o + 2] = 0; pA[o + 3] = 0; i++; continue; } // still waiting for its cue
      const slow = Math.exp(-P.drag[i] * dt), mode = P.mode[i];
      P.vx[i] *= slow; P.vy[i] = P.vy[i] * slow - P.grav[i] * dt; P.vz[i] *= slow; P.rot[i] += P.vrot[i] * dt;
      P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
      if (P.flutter[i]) { const f = P.flutter[i] * dt, a = age * 4 + i; P.x[i] += (Math.sin(a) + wind.x * 0.35) * f; P.z[i] += (Math.cos(a * 0.8) + wind.z * 0.35) * f; }
      if (P.y[i] < P.floor[i]) { P.y[i] = P.floor[i]; P.vy[i] *= -0.22; P.vx[i] *= 0.4; P.vz[i] *= 0.4; P.vrot[i] *= 0.3; if (Math.abs(P.vy[i]) < 0.4) { P.vy[i] = 0; P.tumble[i] *= 0.1; } }
      const t = age / P.life[i], ease = 1 - (1 - t) * (1 - t) * (1 - t);
      pA[o] = P.x[i]; pA[o + 1] = P.y[i]; pA[o + 2] = P.z[i]; pA[o + 3] = lerp(P.s0[i], P.s1[i], ease);
      pB[o] = P.rot[i]; pB[o + 1] = P.shape[i]; pB[o + 2] = P.alpha[i] * (P.glow[i] ? (1 - t) * (1 - t) : Math.min(1, (1 - t) * 2.5)); pB[o + 3] = mode + (P.glow[i] ? 10 : 0);
      pC[o] = P.r[i]; pC[o + 1] = P.g[i]; pC[o + 2] = P.b[i]; pC[o + 3] = P.bias[i]; pD[o + 3] = P.minpx[i];
      if (mode === 3) { pD[o] = P.vx[i]; pD[o + 1] = P.vy[i]; pD[o + 2] = P.vz[i]; }
      else { pD[o] = P.tumble[i] ? Math.cos(age * P.tumble[i] + i) : 1; pD[o + 1] = P.aspect[i]; }
      i++;
    }
    partMesh.geometry.instanceCount = P.n; partMesh.visible = P.n > 0;
    if (P.n) for (const k of PATTRS) partMesh.geometry.attributes[k].needsUpdate = true;
  }

  // opts, all optional: {power 0..1 (how hard the hit was), scale, count (multiplies the amount), dir: {x, z} (which way debris flies)}
  function burst(type, at, opts) {
    const o = opts || {}, R = Math.random, pick = a => a[Math.floor(R() * a.length)];
    const x = at.x, y = at.y, z = at.z, power = o.power === undefined ? 1 : clamp(o.power, 0, 1);
    const S = (o.scale || clamp(camera.position.distanceTo(tmpA.set(x, y, z)) / 7, 1, 5)) * lerp(0.6, 1.05, power), size = Math.pow(S, 0.6); // S = reach of the whole effect; single bits shrink less
    const n = k => Math.round(k * (o.count || 1) * lerp(0.5, 1, power)), ground = topAt(x, z) + 0.01, dir = o.dir || { x: 0, z: 0 };
    let i;
    // Debris thrown up in a cone.
    const spray = (count, shape, colors, big, out, up, life, grav, set) => {
      for (let k = 0; k < n(count); k++) {
        const a = R() * TAU, r = Math.sqrt(R()) * out * S, s = big * size * (0.6 + R() * 0.8);
        i = spawn(x + half() * 0.08 * S, y, z + half() * 0.08 * S, Math.cos(a) * r + dir.x * out * S * 0.9, up * S * (0.25 + R() * 0.95), Math.sin(a) * r + dir.z * out * S * 0.9, life * (0.65 + R() * 0.7), s, s, shape);
        if (i < 0) return;
        paintP(i, pick(colors)); P.grav[i] = grav * Math.max(0.5, S); P.rot[i] = R() * TAU; P.vrot[i] = half() * 12; P.floor[i] = ground; P.minpx[i] = 1; if (set) set(i, k);
      }
    };
    const puffs = (count, colors, from, to, rise, life, alpha) => spray(count, 0, colors, from, rise * 0.8, rise, life, 0, k => { P.s1[k] = P.s0[k] * to / from; P.drag[k] = 2.2; P.vrot[k] *= 0.08; P.alpha[k] = alpha; P.flutter[k] = 0.15; P.minpx[k] = 0; });
    const glow = (shape, from, to, life, colors, alpha, set) => { i = spawn(x, y, z, 0, 0, 0, life, from * S, to * S, shape); if (i < 0) return; P.glow[i] = 1; P.alpha[i] = alpha; P.bias[i] = 0.12 * S; P.rot[i] = R() * TAU; paintP(i, pick(colors)); if (set) set(i); };
    const ring = (to, life, wait, colors, alpha) => glow(10, to * 0.1, to, life, colors, alpha, k => { P.mode[k] = 1; P.y[k] = ground + 0.03 * S; P.age[k] = -wait; P.bias[k] = 0.02 * S; });

    if (type === 'grass') {
      spray(34, 1, PAL.grass, 0.021, 1.0, 2.7, 0.95, 7.5, k => { P.drag[k] = 1.1; P.tumble[k] = 3 + R() * 6; });
      spray(26, 2, PAL.soil, 0.0055, 1.1, 2.4, 0.85, 8.5); spray(5, 6, PAL.plain, 0.022, 0.7, 1.9, 0.9, 8.5);
      puffs(3, PAL.dust, 0.05, 0.20, 0.35, 0.6, 0.22);
    } else if (type === 'sand') {
      spray(150, 13, PAL.sand, 0.0055, 1.35, 3.6, 1.0, 8.5); spray(44, 7, PAL.sand, 0.095, 1.0, 3.1, 0.9, 8, k => { P.s1[k] = P.s0[k] * 2.3; });
      puffs(12, PAL.sand, 0.12, 0.55, 1.0, 1.2, 0.42);
    } else if (type === 'splash') {
      for (let k = 0; k < 3; k++) { const h = (0.95 - k * 0.22) * S; i = spawn(x + half() * 0.2 * S, ground + h * 0.86, z + half() * 0.2 * S, 0, 0.12 * S, 0, 0.55 + k * 0.12, h * 0.4, h, 14); if (i >= 0) { paintP(i, PAL.water[0]); P.age[i] = -k * 0.05; P.alpha[i] = 0.95; P.bias[i] = 0.2 * S; } }
      spray(90, 3, PAL.water, 0.024, 1.25, 4.8, 1.1, 9, k => { P.mode[k] = 3; P.rot[k] = 0; }); spray(24, 7, PAL.water, 0.10, 0.7, 3.0, 0.7, 7, k => { P.s1[k] = P.s0[k] * 2; P.alpha[k] = 0.7; });
      puffs(5, PAL.water, 0.12, 0.42, 0.7, 0.8, 0.22); for (let k = 0; k < 4; k++) ring(0.8 + k * 0.55, 1.2 + k * 0.3, k * 0.22, PAL.white, 0.5);
    } else if (type === 'leaves') {
      let kind = 'round', best = 1e9;
      for (const t of C.trees) { const d = Math.hypot(t.x - x, t.z - z); if (d < best) { best = d; kind = t.kind; } }
      const pine = kind === 'pine', bloom = kind === 'sakura';
      spray(34, bloom ? 5 : pine ? 11 : 4, bloom ? PAL.petal : pine ? PAL.needle : PAL.leaf, bloom ? 0.014 : pine ? 0.045 : 0.030, 1.5, 0.9, 2.6, 0.9, k => { P.drag[k] = 1.9; P.tumble[k] = 2 + R() * 4; P.flutter[k] = 0.3 * S; P.vrot[k] *= 0.3; });
    } else if (type === 'crumbs') {
      spray(16, 2, PAL.crumb, 0.0028, 0.32, 0.45, 0.6, 5); puffs(2, PAL.crumb, 0.018, 0.06, 0.08, 0.4, 0.18);
    } else if (type === 'confetti') {
      spray(190, 9, PAL.foil, 0.016, 1.9, 6.2, 3.4, 2.3, k => { P.drag[k] = 1.35; P.tumble[k] = 5 + R() * 9; P.flutter[k] = 0.4 * S; P.vrot[k] *= 0.4; P.age[k] = -R() * 0.35; });
      spray(70, 5, PAL.petal, 0.018, 2.0, 5.2, 4.0, 1.5, k => { P.drag[k] = 1.5; P.tumble[k] = 2 + R() * 4; P.flutter[k] = 0.6 * S; P.age[k] = -R() * 0.5; });
      spray(40, 8, PAL.spark, 0.010, 1.7, 5.0, 1.5, 3.5, k => { P.glow[k] = 1; P.mode[k] = 3; P.drag[k] = 1.2; }); ring(1.6, 0.9, 0, PAL.ring, 0.6); glow(12, 0.2, 0.7, 0.3, PAL.flash, 0.5);
    } else if (type === 'impact') {
      glow(12, 0.05, 0.17, 0.11, PAL.white, 0.8); ring(0.55, 0.34, 0, PAL.white, 0.45);
    } else if (type === 'perfect') {
      glow(12, 0.09, 0.30, 0.16, PAL.flash, 0.9); glow(12, 0.20, 0.62, 0.30, PAL.haze, 0.35);
      ring(0.85, 0.42, 0, PAL.ring, 0.95); ring(1.55, 0.70, 0.05, PAL.haze, 0.7);
      spray(46, 8, PAL.spark, 0.0060, 2.3, 3.0, 0.55, 5, k => { P.glow[k] = 1; P.mode[k] = 3; P.drag[k] = 2.4; P.s1[k] = P.s0[k] * 0.2; });
      for (let k = 0; k < 9; k++) { const a = k / 9 * TAU + R(), v = 0.75 * S; i = spawn(x, y + 0.03 * S, z, Math.cos(a) * v, (0.15 + R() * 0.7) * S, Math.sin(a) * v, 0.5 + R() * 0.4, 0.07 * S, (0.26 + R() * 0.2) * S, 15); if (i >= 0) { P.glow[i] = 1; P.alpha[i] = 0.55; P.drag[i] = 2.2; P.rot[i] = R() * TAU; P.vrot[i] = half() * 2.5; P.aspect[i] = R() < 0.5 ? -1 : 1; paintP(i, PAL.haze[0]); } }
    }
  }

  // ---------------------------------------------------------------- final picture

  // The scene is drawn in high range, very bright spots get a soft bloom, then it is tone mapped to the screen.
  let post = null;
  function buildPost() {
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), s = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1); quad.frustumCulled = false; s.add(quad);
    const pass = (frag, uniforms, props) => new THREE.ShaderMaterial(Object.assign({ depthTest: false, depthWrite: false, uniforms, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: 'varying vec2 vUv; uniform sampler2D uMap; uniform vec2 uPx;\n' + frag }, props));
    const four = 'vec4 four(vec2 d) { return .25 * (texture2D(uMap, vUv + d * uPx) + texture2D(uMap, vUv - d * uPx) + texture2D(uMap, vUv + vec2(d.x, -d.y) * uPx) + texture2D(uMap, vUv + vec2(-d.x, d.y) * uPx)); }';
    const make = () => ({ uMap: val(null), uPx: val(new THREE.Vector2()) });
    post = {
      quad, s, cam, levels: [], w: 0, h: 0,
      target: new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }),
      bright: pass(four + 'void main() { vec3 c = min(four(vec2(1.)).rgb, vec3(12.)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * smoothstep(1.0, 2.2, l), 1.); }', make()),
      down: pass(four + 'void main() { gl_FragColor = vec4((four(vec2(1.)) * .5 + four(vec2(.35)) * .5).rgb, 1.); }', make()),
      up: pass(four + 'void main() { gl_FragColor = vec4((four(vec2(1.2)) * .6 + four(vec2(.4)) * .4).rgb, 1.); }', make(), { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor }),
      last: pass(`uniform sampler2D uBloom; uniform float uTick;
        void main() {
          vec3 c = texture2D(uMap, vUv).rgb + texture2D(uBloom, vUv).rgb * .20; float l = dot(c, vec3(.2126, .7152, .0722));
          c = max(mix(vec3(l), c, 1.14), 0.) * 1.10; vec2 q = vUv - .5; c *= 1. - dot(q, q) * .20;
          gl_FragColor = vec4(c, 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy + uTick, vec2(.06711056, .00583715)))) - .5) / 255.;
        }`, Object.assign(make(), { uBloom: val(null), uTick: val(0) }))
    };
    for (let i = 0; i < 5; i++) post.levels.push(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }));
  }
  function sizePost() {
    renderer.getDrawingBufferSize(tmpV2); const w = tmpV2.x, h = tmpV2.y;
    if (w === post.w && h === post.h) return;
    post.w = w; post.h = h; post.target.setSize(w, h); post.levels.forEach((l, i) => l.setSize(Math.max(2, w >> i + 1), Math.max(2, h >> i + 1)));
  }
  function runPass(mat, from, to) {
    mat.uniforms.uMap.value = from.texture; mat.uniforms.uPx.value.set(1 / from.width, 1 / from.height); post.quad.material = mat; renderer.setRenderTarget(to); renderer.render(post.s, post.cam);
  }

  // ---------------------------------------------------------------- public API

  let tmpV2, local, localTex;

  function init(canvasEl) {
    const t0 = performance.now();
    tmpA = new THREE.Vector3(); tmpB = new THREE.Vector3(); tmpC = new THREE.Vector3(); tmpQ = new THREE.Quaternion(); tmpV2 = new THREE.Vector2();
    renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: false, powerPreference: 'high-performance' }); // edges are smoothed in the high-range picture instead
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.info.autoReset = false;
    scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(HAZE, 1 / HAZE_RANGE);
    camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.08, 7000);
    camera.position.set(0.9, 6.2, 4.4); camera.lookAt(6, 3, -60);

    scene.add(new THREE.HemisphereLight('#dbe8f4', '#96937c', FILL_POWER));
    sun = new THREE.DirectionalLight(SUN_COLOR, SUN_POWER);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.015; sun.shadow.camera.near = 1; sun.shadow.camera.far = 120;
    scene.add(sun, sun.target);

    localTex = new THREE.DataTexture(new Uint16Array(17 * 17), 17, 17, THREE.RedFormat, THREE.HalfFloatType); localTex.minFilter = localTex.magFilter = THREE.LinearFilter; localTex.needsUpdate = true;
    U = {
      uTime: val(0), uWind: val(new THREE.Vector2()), uDrift: val(new THREE.Vector2()), uSun: val(new THREE.Vector3(SUN.x, SUN.y, SUN.z).normalize()),
      uBall: val(new THREE.Vector3()), uBallOn: val(0), uLocal: val(localTex), uLocalAt: val(new THREE.Vector3(1e6, 0, 0))
    };
    bakeNoise(); setupMaterials(); bakeGrass(); bakeGround();
    const extra = [], path = cartPath(C.trees), woods = backdropTrees([CLUBHOUSE], path), trees = C.trees.map(t => Object.assign({}, t)).concat(woods);
    bakeDecals(trees, path); buildTerrain(); bakeSky(); buildMountains(); buildWater();
    const casters = buildTrees(trees, placeShrubs(trees));
    buildProps(extra); bakeShadows(casters.concat(extra));
    buildGrass(); buildPlants(trees, path); buildPetals(trees);
    buildPin(); buildBall(); buildAim(); buildPuttGrid(); buildTrail(); buildParticles(); buildPost();
    resize(canvasEl.clientWidth || window.innerWidth, canvasEl.clientHeight || window.innerHeight);
    captureLake([lakeMesh, sky, turfMesh, roughMesh]);
    renderer.setRenderTarget(post.target); renderer.compile(scene, camera); renderer.setRenderTarget(null);
    buildMs = performance.now() - t0;
    return { scene, camera, renderer };
  }

  function update(dt, time) {
    dt = Math.min(dt || 0, 0.1);
    clock = time === undefined ? clock + dt : time;
    const k = Math.min(1, dt * 1.5);
    wind.x += (wind.tx - wind.x) * k; wind.z += (wind.tz - wind.z) * k;
    U.uTime.value = clock % 3600; U.uWind.value.set(wind.x, wind.z); U.uDrift.value.x += wind.x * dt; U.uDrift.value.y += wind.z * dt;
    U.uTurn.value = clock * 0.00006 % 1;         // clouds creep along the horizon
    updateFlag(dt); updateBeads(dt); updateTrail(dt); updateParticles(dt);
  }

  // Exact ground heights for a few metres round the camera, so short turf neither floats nor sinks.
  function placeTurf(high) {
    const grow = 1 - smooth(0.55, 1.0, high), u = turfMesh.material.userData.u; turfMesh.visible = grow > 0;
    if (!turfMesh.visible || !u) return;
    const ahead = Math.min(1.0, 0.45 + high * 1.2), l = Math.hypot(tmpB.x, tmpB.z) || 1, x = camera.position.x + tmpB.x / l * ahead, z = camera.position.z + tmpB.z / l * ahead, at = U.uLocalAt.value;
    u.uSpot.value.set(x, z); u.uGrow.value = grow;
    if (Math.abs(x - at.x) > 0.6 || Math.abs(z - at.z) > 0.6) {
      const d = localTex.image.data, y0 = C.heightAt(x, z); at.set(x, y0, z);
      for (let j = 0, o = 0; j < 17; j++) for (let i = 0; i < 17; i++) d[o++] = THREE.DataUtils.toHalfFloat(C.heightAt(x + (i - 8) * 0.65, z + (j - 8) * 0.65) - y0);
      localTex.needsUpdate = true;
    }
  }

  let shadowHalf = 0;
  function placeSun(high) {
    // Aim the sharp shadow area at the ground in front of the camera, in whole-texel steps so edges don't crawl.
    const reach = clamp(tmpB.y < -0.02 ? Math.max(0.1, high) / -tmpB.y : 12, 0.4, 60) * 0.8, size = high < 0.9 && reach < 8 ? 6 : high < 3.5 ? 12 : 24;
    if (size !== shadowHalf) {
      const c = sun.shadow.camera; shadowHalf = size; c.left = c.bottom = -size; c.right = c.top = size; c.updateProjectionMatrix();
      sun.shadow.radius = size < 8 ? 3.4 : size < 20 ? 2.4 : 1.6; sun.shadow.normalBias = size * 0.0016;
    }
    tmpA.copy(camera.position).addScaledVector(tmpB, Math.min(reach, size * 0.8));
    const s = U.uSun.value, texel = size * 2 / 2048;
    tmpB.set(s.z, 0, -s.x).normalize(); tmpC.crossVectors(s, tmpB);
    const u = Math.round(tmpA.dot(tmpB) / texel) * texel, v = Math.round(tmpA.dot(tmpC) / texel) * texel, w = tmpA.dot(s);
    sun.target.position.set(0, 0, 0).addScaledVector(tmpB, u).addScaledVector(tmpC, v).addScaledVector(s, w);
    sun.position.copy(sun.target.position).addScaledVector(s, 60);
  }

  function render() {
    // Everything here follows the camera, so it waits until game.js has moved it.
    renderer.info.reset(); camera.updateMatrixWorld(); sky.position.copy(camera.position); camera.getWorldDirection(tmpB);
    const high = camera.position.y - topAt(camera.position.x, camera.position.z), rough = roughMesh.material.userData.u;
    placeTurf(high);
    roughMesh.visible = high < 16;
    if (rough) { rough.uSpot.value.set(camera.position.x + tmpB.x * 19, camera.position.z + tmpB.z * 19); rough.uGrow.value = 1 - smooth(8, 16, high); }
    placeSun(high); placeFlag(); placeBall(); placeTrail();

    sizePost(); const L = post.levels;
    renderer.setRenderTarget(post.target); renderer.render(scene, camera);
    runPass(post.bright, post.target, L[0]);
    for (let i = 1; i < L.length; i++) runPass(post.down, L[i - 1], L[i]);
    const clear = renderer.autoClear; renderer.autoClear = false;
    for (let i = L.length - 1; i > 0; i--) runPass(post.up, L[i], L[i - 1]);
    renderer.autoClear = clear;
    post.last.uniforms.uBloom.value = L[0].texture; post.last.uniforms.uTick.value = clock * 60 % 64;
    runPass(post.last, post.target, null);
  }

  function resize(w, h) {
    renderer.setSize(w, h); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
  }

  return {
    init, update, render, resize, setBall, setAim, setPuttGrid, trail, burst,
    setWind(v) { wind.tx = v ? v.x : 0; wind.tz = v ? v.z : 0; },
    setFlag(raised) { flagRaised = !!raised; },
    // For dev/world.html only.
    debug: () => ({ buildMs, particles: P.n, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, terrain: terrainMesh, land, uniforms: U })
  };
})();
