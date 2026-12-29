// Every sound in the game, synthesised with WebAudio. No files.
//
// Signal path:  sound -> (limiter, or straight through for swing sounds) -> soft clip -> volume -> speakers
//                     -> reverb ----------------------------------------------^
// The browser's compressor delays its input by 6 ms, so sounds the player times against skip it.
window.WP = window.WP || {};

WP.audio = (function () {
  'use strict';

  const TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const randInt = (a, b) => Math.floor(rand(a, b + 1));
  const pick = (list) => list[randInt(0, list.length - 1)];
  const num = (x, fallback) => (Number.isFinite(x) ? x : fallback);
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  // ---------------------------------------------------------------- shared buffers and curves

  const bufferCache = {}; // by sample rate, so test renders don't rebuild them

  function makeBuffer(rate, seconds, channels, fill) {
    const n = Math.floor(rate * seconds);
    const buf = new AudioBuffer({ length: n, numberOfChannels: channels, sampleRate: rate });
    for (let c = 0; c < channels; c++) fill(buf.getChannelData(c), rate);
    return buf;
  }

  function fillWhite(d) {
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  // Paul Kellet's pink filter, with the ends crossfaded so it loops without a click.
  function fillPinkLoop(d, rate) {
    const fade = Math.floor(rate * 0.25), n = d.length, raw = new Float32Array(n + fade);
    let a = 0, b = 0, c = 0;
    for (let i = 0; i < raw.length; i++) {
      const w = Math.random() * 2 - 1;
      a = 0.99765 * a + w * 0.099046;
      b = 0.963 * b + w * 0.2965164;
      c = 0.57 * c + w * 1.0526913;
      raw[i] = (a + b + c + w * 0.1848) * 0.2;
    }
    for (let i = 0; i < n; i++) {
      const k = i < fade ? i / fade : 1;
      d[i] = raw[i] * Math.sqrt(k) + (k < 1 ? raw[n + i] * Math.sqrt(1 - k) : 0);
    }
  }

  // Sparse random ticks: crumbs, sand grains.
  function fillDust(d, rate) {
    let level = 0;
    const decay = Math.exp(-1 / (rate * 0.0004));
    for (let i = 0; i < d.length; i++) {
      if (Math.random() < 420 / rate) level = Math.pow(Math.random(), 2) * 0.9 + 0.1;
      d[i] = level * (Math.random() * 2 - 1);
      level *= decay;
    }
  }

  // Open-air reverb: a few early slaps, then a short tail that gets duller as it fades.
  function fillImpulse(d, rate) {
    let low = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / rate, k = t / 0.9;
      const cut = 0.55 * Math.exp(-3 * k) + 0.05;
      low += cut * (Math.random() * 2 - 1 - low);
      d[i] = t < 0.012 ? 0 : low * Math.exp(-6.9 * k) * (1 - k);
    }
    for (let e = 0; e < 5; e++) d[Math.floor(rate * rand(0.012, 0.07))] += rand(-0.6, 0.6);
  }

  function buffersFor(rate) {
    return bufferCache[rate] || (bufferCache[rate] = {
      white: makeBuffer(rate, 2, 1, fillWhite),
      pink: makeBuffer(rate, 7, 1, fillPinkLoop),
      dust: makeBuffer(rate, 2, 1, fillDust),
      impulse: makeBuffer(rate, 0.9, 2, fillImpulse)
    });
  }

  function shapeCurve(fn) {
    const c = new Float32Array(4097);
    for (let i = 0; i < c.length; i++) c[i] = fn((i - 2048) / 2048);
    return c;
  }

  // Leaves anything under 0.6 alone and bends the rest so it can never pass 0.96.
  const CLIP_RANGE = 4;
  const clipCurve = shapeCurve((x) => {
    const a = Math.abs(x * CLIP_RANGE);
    return Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.36 * Math.tanh((a - 0.6) / 0.36));
  });

  const driveCurves = {};
  const driveCurve = (k) => driveCurves[k] || (driveCurves[k] = shapeCurve((x) => Math.tanh(k * x) / Math.tanh(k)));

  // ---------------------------------------------------------------- rig: the fixed part of the graph

  const LIMITER_MAKEUP = 1.546; // gain the compressor adds by itself at the settings below, measured

  function createRig(ctx, volume) {
    const gain = (v, to) => {
      const g = ctx.createGain();
      g.gain.value = v;
      if (to) g.connect(to);
      return g;
    };
    const master = gain(volume, ctx.destination);
    const clip = ctx.createWaveShaper();
    clip.curve = clipCurve;
    clip.connect(master);
    const direct = gain(1 / CLIP_RANGE, clip);

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.14;
    limiter.connect(gain(1 / LIMITER_MAKEUP, direct));

    const buffers = buffersFor(ctx.sampleRate);
    const reverb = ctx.createConvolver();
    reverb.buffer = buffers.impulse;
    reverb.connect(direct);

    return { ctx, master, direct, limiter, reverb, buffers, voices: 0 };
  }

  // ---------------------------------------------------------------- voice: one playing sound

  // `f` anywhere below is a frequency in Hz, or [[seconds, Hz], ...] to glide through.
  function sweep(param, f, at, mul, max) {
    const hz = (x) => clamp(x * mul, 10, max);
    if (!Array.isArray(f)) { param.setValueAtTime(hz(f), at); return; }
    param.setValueAtTime(hz(f[0][1]), at + f[0][0]);
    for (let i = 1; i < f.length; i++) param.exponentialRampToValueAtTime(hz(f[i][1]), at + f[i][0]);
  }

  function createVoice(rig, dest, o) {
    const ctx = rig.ctx, nodes = [], maxHz = ctx.sampleRate * 0.45;
    let playing = 0;
    const keep = (node) => { nodes.push(node); return node; };

    const out = keep(ctx.createGain());
    out.gain.value = o.level;
    out.connect(dest);
    if (o.send) {
      const send = keep(ctx.createGain());
      send.gain.value = o.send;
      out.connect(send);
      send.connect(rig.reverb);
    }
    rig.voices++;

    const v = { t: o.t, p: o.power, pitch: o.pitch, out, buffers: rig.buffers };

    // Once the last source stops, unhook everything so the browser can free it.
    function run(src, start, stop, offset) {
      playing++;
      src.onended = () => {
        if (--playing > 0) return;
        for (const n of nodes) n.disconnect();
        nodes.length = 0;
        rig.voices--;
      };
      if (offset === undefined) src.start(start); else src.start(start, offset);
      src.stop(stop);
    }

    // Attack `a`, optional `hold`, then a decay that reaches -80 dB after `d` seconds.
    // `swell` makes the attack curve upwards instead of rising in a straight line.
    function envelope(at, e) {
      const g = keep(ctx.createGain()), p = g.gain;
      const a = e.a || 0.002, peakEnd = at + a + (e.hold || 0);
      const top = Math.max(e.g, 1e-5); // exponential ramps can't touch zero
      if (e.swell) {
        p.setValueAtTime(top * 0.004, at);
        p.exponentialRampToValueAtTime(top, at + a);
      } else {
        p.setValueAtTime(0, at);
        p.linearRampToValueAtTime(top, at + a);
      }
      if (e.hold) p.setValueAtTime(top, peakEnd);
      p.exponentialRampToValueAtTime(top * 0.0001, peakEnd + e.d);
      p.linearRampToValueAtTime(0, peakEnd + e.d + 0.004);
      g.connect(e.out || out);
      return { node: g, end: peakEnd + e.d + 0.005 };
    }

    v.tone = function (e) {
      const at = v.t + (e.at || 0), osc = keep(ctx.createOscillator()), env = envelope(at, e);
      osc.type = e.type || 'sine';
      sweep(osc.frequency, e.f, at, v.pitch, maxHz);
      osc.connect(env.node);
      run(osc, at, env.end);
    };

    // Filtered noise.
    v.hiss = function (e) {
      const at = v.t + (e.at || 0), src = keep(ctx.createBufferSource()), env = envelope(at, e);
      const filter = keep(ctx.createBiquadFilter());
      src.buffer = v.buffers[e.buf || 'white'];
      src.loop = true;
      filter.type = e.type || 'bandpass';
      filter.Q.value = e.q === undefined ? 0.7 : e.q;
      sweep(filter.frequency, e.f, at, v.pitch, maxHz);
      src.connect(filter);
      filter.connect(env.node);
      run(src, at, env.end, Math.random() * src.buffer.duration);
    };

    // Saturation. level is applied after it, so quiet sounds keep the same bite.
    v.drive = function (amount, level) {
      const n = keep(ctx.createWaveShaper()), g = keep(ctx.createGain());
      n.curve = driveCurve(amount);
      g.gain.value = level;
      n.connect(g);
      g.connect(out);
      return n;
    };

    v.pan = function (x, to) {
      if (!ctx.createStereoPanner) return to || out;
      const n = keep(ctx.createStereoPanner());
      n.pan.value = x;
      n.connect(to || out);
      return n;
    };

    // A mouth shape: parallel band-passes. formants: [[f, q, gain], ...], f as in sweep().
    v.mouth = function (formants, scale, to) {
      const input = keep(ctx.createGain());
      for (const [f, q, g] of formants) {
        const band = keep(ctx.createBiquadFilter()), level = keep(ctx.createGain());
        band.type = 'bandpass';
        band.Q.value = q;
        sweep(band.frequency, f, v.t, scale, maxHz);
        level.gain.value = g;
        input.connect(band);
        band.connect(level);
        level.connect(to || out);
      }
      return input;
    };

    return v;
  }

  // ---------------------------------------------------------------- sounds

  // E major runs through the musical ones, so a perfect hit, the cup and a skill all agree.
  const E6 = 1318.5, B6 = 1975.5, E7 = 2637, GS7 = 3322.4, B7 = 3951;

  function strike(v, big) {
    const hard = 0.25 + 0.75 * v.p, body = v.drive(big ? 2.6 : 1.7, hard), size = big ? 1.25 : 1;
    // Click and crack: the first few milliseconds carry the timing.
    v.hiss({ type: 'highpass', f: 2000 + 2200 * v.p, a: 0.0004, d: 0.022 + 0.014 * v.p, g: 0.8 * size, out: body });
    v.hiss({ f: 1350 + 800 * v.p, q: 1.1, a: 0.0005, d: (0.1 + 0.09 * v.p) * size, g: 1.5 * size, out: body });
    // Wood.
    v.tone({ type: 'triangle', f: [[0, 620], [0.04, 390]], a: 0.0005, d: 0.14 * size, g: 0.5, out: body });
    // Metal club head.
    const metal = [[1480, 0.34, 0.16], [2290, 0.42, 0.14], [3710, 0.3, 0.09], [5230, 0.18, 0.05]];
    for (const [f, d, g] of metal) v.tone({ f: f * rand(0.985, 1.015), a: 0.0005, d: d * size, g: g * hard });
    // Thump.
    v.tone({ f: [[0, 185], [0.07, 60]], a: 0.0015, d: (0.22 + 0.1 * v.p) * size, g: 0.5 * hard * size });
  }

  function bell(v, at, f, g, d, out) {
    v.tone({ at, f, g, d, a: 0.002, out });
    v.tone({ at, f: f * 1.0016, g: g * 0.6, d: d * 0.9, a: 0.002, out });
    v.tone({ at, f: f * 2.76, g: g * 0.22, d: d * 0.3, a: 0.001, out });
  }

  function crack(v, at, g, size, crisp, out) {
    v.hiss({ at, f: rand(1100, 2300) * crisp, q: rand(2.5, 5), a: 0.0004, d: rand(0.022, 0.045) * size, g: g * 1.5, out });
    v.hiss({ at, f: rand(3200, 6600) * crisp, q: rand(1.5, 3.5), a: 0.0003, d: rand(0.014, 0.03), g: g * 0.8, out });
    if (size > 1) v.hiss({ at, f: rand(420, 680), q: 3, a: 0.0005, d: 0.06, g: g * 1.3, out });
  }

  // send = reverb amount, level = overall trim, direct = skip the limiter, for timing or to keep sharp cracks sharp, power = default power.
  const sounds = {
    click: { level: 0.5, direct: true, make(v) {
      v.hiss({ type: 'highpass', f: 3000, a: 0.0005, d: 0.02, g: 0.4 });
      v.tone({ type: 'triangle', f: [[0, 1500], [0.03, 1050]], a: 0.001, d: 0.06, g: 0.55 });
    } },

    ui: { level: 0.3, direct: true, make(v) {
      v.tone({ f: 988, a: 0.003, d: 0.07, g: 0.45 });
      v.tone({ at: 0.035, f: E6, a: 0.003, d: 0.12, g: 0.5 });
    } },

    meterStart: { level: 0.36, direct: true, make(v) {
      v.hiss({ f: 2600, q: 1.2, a: 0.0008, d: 0.035, g: 0.5 });
      v.tone({ type: 'triangle', f: [[0, 440], [0.11, 880]], a: 0.004, hold: 0.04, d: 0.16, g: 0.4 });
      v.tone({ f: [[0, 880], [0.11, 1760]], a: 0.01, hold: 0.04, d: 0.13, g: 0.14 });
    } },

    powerSet: { level: 0.62, direct: true, jitter: 0.008, make(v) {
      const f = 560 * Math.pow(2, 1.25 * v.p);
      v.hiss({ type: 'highpass', f: 3600, a: 0.0004, d: 0.02, g: 0.6 });
      v.tone({ type: 'square', f, a: 0.0006, d: 0.05, g: 0.22 });
      v.tone({ type: 'triangle', f, a: 0.0006, d: 0.12, g: 0.6 });
      v.tone({ f: f * 2, a: 0.0006, d: 0.09, g: 0.22 });
    } },

    // Loudest 0.2 s (full power) to 0.25 s (soft) after the call, so start it that long before contact.
    whoosh: { level: 0.62, send: 0.05, make(v) {
      const up = 0.25 - 0.05 * v.p, down = 0.28 - 0.06 * v.p, loud = 0.22 + 0.78 * v.p, top = 750 + 2300 * v.p;
      const air = [[0, 260], [up, top], [up + down, 280]];
      v.hiss({ buf: 'pink', f: air, q: 1.5, a: up, swell: true, d: down, g: 2.4 * loud });
      v.hiss({ buf: 'pink', f: air.map(([t, f]) => [t, f * 1.7]), q: 6, a: up, swell: true, d: down * 0.8, g: 2.6 * loud * v.p });
      v.hiss({ type: 'lowpass', f: 320, a: up, swell: true, d: down, g: 0.5 * loud });
    } },

    hit: { level: 0.7, send: 0.1, direct: true, make(v) { strike(v, false); } },

    perfect: { level: 0.74, send: 0.22, direct: true, jitter: 0.008, power: 0.9, make(v) {
      strike(v, true);
      // The ring blooms just behind the crack. Slightly detuned pairs make it shimmer.
      const ring = 0.3 + 0.7 * v.p;
      bell(v, 0.012, E6, 0.2 * ring, 2.1);
      bell(v, 0.012, B6, 0.18 * ring, 2.4);
      bell(v, 0.022, E7, 0.17 * ring, 2.1);
      bell(v, 0.04, GS7, 0.09 * ring, 1.6);
      bell(v, 0.06, B7, 0.07 * ring, 1.3);
      v.hiss({ type: 'highpass', f: 7000, at: 0.004, a: 0.004, d: 0.45, g: 0.1 * ring });
      // Sub drop.
      v.tone({ at: 0.012, f: [[0, 105], [0.34, 33]], a: 0.012, hold: 0.05, d: 0.5, g: 0.2 + 0.32 * v.p });
    } },

    putt: { level: 0.8, send: 0.05, direct: true, power: 0.5, make(v) {
      const g = 0.55 + 0.45 * v.p;
      v.hiss({ f: 2600, q: 1.5, a: 0.0005, d: 0.014, g: 0.45 * g });
      v.tone({ f: [[0, 980], [0.03, 860]], a: 0.0008, d: 0.085, g: 0.55 * g });
      v.tone({ type: 'triangle', f: [[0, 470], [0.03, 430]], a: 0.0008, d: 0.1, g: 0.4 * g });
      v.tone({ f: [[0, 190], [0.05, 120]], a: 0.002, d: 0.1, g: 0.25 * g });
    } },

    bounce: { level: 2, send: 0.04, power: 0.5, make(v) {
      const g = 0.25 + 0.75 * v.p;
      v.tone({ f: [[0, 215], [0.06, 92]], a: 0.002, d: 0.14 + 0.06 * v.p, g: 0.8 * g });
      v.hiss({ type: 'lowpass', f: 420 + 800 * v.p, a: 0.001, d: 0.1, g: 1.0 * g });
      v.hiss({ f: 3200, q: 0.8, at: 0.004, a: 0.004, d: 0.09, g: 0.1 * g });
    } },

    sand: { level: 1.2, send: 0.04, make(v) {
      const g = 0.5 + 0.5 * v.p;
      v.tone({ f: [[0, 120], [0.06, 58]], a: 0.002, d: 0.13, g: 0.45 * g });
      v.hiss({ buf: 'pink', f: [[0, 2300], [0.25, 1400]], q: 0.7, a: 0.004, d: 0.3, g: 2.2 * g });
      v.hiss({ type: 'highpass', f: 4200, a: 0.006, d: 0.2, g: 0.28 * g });
      v.hiss({ buf: 'dust', f: 3400, q: 0.6, at: 0.03, a: 0.02, hold: 0.12, d: 0.4, g: 0.9 * g });
    } },

    splash: { level: 1.3, send: 0.18, make(v) {
      const g = 0.6 + 0.4 * v.p;
      v.hiss({ type: 'lowpass', f: 1500, a: 0.002, d: 0.14, g: 0.8 * g });
      v.tone({ f: [[0, 300], [0.05, 95], [0.16, 240]], a: 0.003, d: 0.26, g: 0.6 * g });
      v.hiss({ f: [[0, 700], [0.09, 2600], [0.8, 900]], q: 0.6, at: 0.015, a: 0.05, d: 0.85, g: 0.6 * g });
      v.hiss({ type: 'highpass', f: 5000, at: 0.05, a: 0.05, d: 0.6, g: 0.14 * g });
      for (let i = randInt(7, 10); i > 0; i--) {
        const f = rand(380, 1250), d = rand(0.05, 0.11);
        v.tone({ at: rand(0.1, 0.75), f: [[0, f], [d, f * rand(1.4, 1.9)]], a: 0.004, d, g: rand(0.06, 0.2) * g });
      }
    } },

    tree: { level: 1.3, send: 0.1, make(v) {
      const g = 0.5 + 0.5 * v.p, wood = rand(0.88, 1.12);
      for (const [at, k] of [[0, 1], [rand(0.07, 0.12), rand(0.25, 0.5)]]) {
        v.hiss({ at, f: 900 * wood, q: 2.5, a: 0.0006, d: 0.05, g: 1.6 * g * k });
        v.tone({ at, type: 'triangle', f: [[0, 360 * wood], [0.03, 300 * wood]], a: 0.001, d: 0.13, g: 0.8 * g * k });
        v.tone({ at, f: 640 * wood, a: 0.001, d: 0.08, g: 0.3 * g * k });
        v.tone({ at, f: 1090 * wood, a: 0.001, d: 0.05, g: 0.18 * g * k });
      }
      let at = 0.01;
      for (let i = randInt(6, 9); i > 0; i--) {
        v.hiss({ buf: 'pink', at, f: rand(2400, 5200), q: 0.8, a: rand(0.012, 0.04), d: rand(0.1, 0.22), g: rand(0.3, 0.8) * g });
        at += rand(0.035, 0.09);
      }
    } },

    cup: { level: 0.85, send: 0.14, make(v) {
      let at = 0, gap = 0.09, g = 1;
      for (let i = randInt(5, 6); i > 0; i--) {
        const k = rand(0.94, 1.06);
        v.hiss({ at, f: 1700 * k, q: 1.5, a: 0.0006, d: 0.02, g: 0.55 * g });
        v.tone({ at, f: [[0, 520 * k], [0.05, 470 * k]], a: 0.001, d: 0.12, g: 0.55 * g });
        v.tone({ at, f: 1140 * k, a: 0.001, d: 0.08, g: 0.3 * g });
        v.tone({ at, f: 1890 * k, a: 0.001, d: 0.05, g: 0.16 * g });
        at += gap * rand(0.88, 1.12);
        gap *= 0.76;
        g *= 0.7;
      }
      at += 0.07;
      [B6, E7, GS7, B7].forEach((f, i) => bell(v, at + i * 0.065, f, 0.15 - i * 0.02, 0.7));
    } },

    lip: { level: 0.85, send: 0.12, make(v) {
      for (const [at, k] of [[0, 1], [rand(0.04, 0.065), 0.4]]) {
        v.hiss({ at, type: 'highpass', f: 4000, a: 0.0004, d: 0.012, g: 0.3 * k });
        v.tone({ at, f: 2870, a: 0.0008, d: 0.5, g: 0.38 * k });
        v.tone({ at, f: 2884, a: 0.0008, d: 0.42, g: 0.2 * k });
        v.tone({ at, f: 4730, a: 0.0006, d: 0.3, g: 0.2 * k });
        v.tone({ at, f: 7150, a: 0.0005, d: 0.16, g: 0.1 * k });
      }
    } },

    pin: { level: 0.95, send: 0.14, make(v) {
      const modes = [[418, 0.5, 0.35], [1093, 0.6, 0.3], [1741, 0.5, 0.26], [2885, 0.36, 0.18], [4120, 0.22, 0.12]];
      for (const [at, k] of [[0, 1], [rand(0.06, 0.08), 0.42], [rand(0.13, 0.17), 0.2]]) {
        const bend = rand(0.985, 1.015);
        v.hiss({ at, f: 2400, q: 0.8, a: 0.0005, d: 0.025, g: 0.6 * k });
        for (const [f, d, g] of modes) v.tone({ at, f: f * bend, a: 0.0008, d, g: g * k });
      }
    } },

    // One bite. A big first snap, a run of smaller cracks, the teeth meeting, then crumbs.
    crunch: { level: 0.9, send: 0.03, direct: true, make(v) {
      const grit = v.drive(2.6, 1), crisp = rand(0.85, 1.18);
      crack(v, 0, 1.3, 1.6, crisp, grit);
      let at = 0;
      const run = randInt(5, 8);
      for (let i = 0; i < run; i++) {
        at += rand(0.016, 0.036) * (1 + i * 0.1);
        crack(v, at, rand(0.3, 0.8) * (1 - i / (run + 3)), rand(0.7, 1.15), crisp, grit);
      }
      const shut = at + rand(0.028, 0.055);
      crack(v, shut, rand(0.55, 0.8), 1.45, crisp, grit);
      at = shut;
      for (let i = randInt(3, 5); i > 0; i--) {
        at += rand(0.02, 0.05);
        crack(v, at, rand(0.1, 0.25), 0.6, crisp, grit);
      }
      // Crumble between the cracks.
      v.hiss({ buf: 'dust', f: 2700 * crisp, q: 0.6, at: 0.006, a: 0.01, hold: shut, d: 0.18, g: 0.6, out: grit });
      // A softer, lower snap: the choc chip.
      v.tone({ at: rand(0.05, shut), type: 'triangle', f: [[0, rand(520, 700)], [0.02, 330]], a: 0.0008, d: 0.05, g: 0.3 });
      // Jaw.
      for (const [t, g] of [[0, 0.4], [shut, 0.26]]) {
        v.tone({ at: t, f: [[0, rand(140, 165)], [0.06, 70]], a: 0.003, d: 0.15, g });
        v.hiss({ at: t, type: 'lowpass', f: 260, a: 0.002, d: 0.1, g: g * 1.2 });
      }
    } },

    gulp: { level: 0.75, send: 0.03, make(v) {
      const k = rand(0.92, 1.1);
      v.tone({ f: [[0, 430 * k], [0.09, 150 * k]], a: 0.012, hold: 0.04, d: 0.12, g: 0.75 });
      v.hiss({ type: 'lowpass', f: 700, q: 4, a: 0.01, d: 0.09, g: 0.25 });
      v.tone({ at: 0.13, f: [[0, 165 * k], [0.09, 390 * k]], a: 0.012, hold: 0.03, d: 0.13, g: 0.6 });
      v.hiss({ at: 0.13, f: [[0, 500], [0.08, 1300]], q: 5, a: 0.01, d: 0.1, g: 0.3 });
    } },

    skill: { level: 0.8, send: 0.35, jitter: 0.004, make(v) {
      // Charge-up: two buzzy rising tones behind an opening filter.
      const glow = v.mouth([[[[0, 350], [0.5, 4200], [1.1, 2600]], 1.1, 1]], 1);
      for (const d of [0.996, 1.005]) {
        v.tone({ type: 'sawtooth', f: [[0, 165 * d], [0.48, 659 * d]], a: 0.35, swell: true, hold: 0.12, d: 0.5, g: 0.4, out: glow });
      }
      v.hiss({ f: [[0, 900], [0.5, 7500]], q: 1.4, a: 0.46, swell: true, d: 0.4, g: 0.3 });
      // Sparkles climbing E major pentatonic, bouncing side to side.
      const climb = [659, 830, 988, E6, 1661, B6, E7, GS7];
      const left = v.pan(-0.45), right = v.pan(0.45);
      climb.forEach((f, i) => bell(v, 0.05 + i * 0.055, f, 0.07 + i * 0.008, 0.45, i % 2 ? left : right));
      // Burst.
      [E6, 1661, B6, E7].forEach((f) => bell(v, 0.5, f, 0.13, 1.2));
      v.hiss({ type: 'highpass', f: 6500, at: 0.49, a: 0.006, d: 0.7, g: 0.16 });
    } },

    cheer: { level: 1.4, send: 0.2, make(v) {
      // "Yeaaah": the mouths open from "ye" to "ah".
      const yeah = [
        [[[0, 420], [0.28, 780], [2, 700]], 5, 1],
        [[[0, 2100], [0.3, 1350], [2, 1200]], 7, 0.7],
        [[[0, 2900], [2, 2600]], 8, 0.3]
      ];
      const mouths = [0.9, 1, 1.17].map((s, i) => v.mouth(yeah, s, v.pan([-0.5, 0.1, 0.55][i])));
      for (let i = 0; i < 9; i++) {
        const low = i % 3 === 0, f = low ? rand(135, 185) : rand(230, 360), at = rand(0, 0.16);
        v.tone({ at, type: 'sawtooth', f: [[0, f * 0.85], [0.25, f * rand(1.2, 1.35)], [0.9, f * 1.1], [1.7, f * 0.8]],
          a: 0.09, hold: rand(0.35, 0.75), d: rand(0.9, 1.15), g: 0.2, out: mouths[i % 3] });
      }
      for (const m of mouths) v.hiss({ buf: 'pink', type: 'lowpass', f: 5000, a: 0.16, hold: 0.6, d: 1.2, g: 0.5, out: m });
      // One "woo!".
      const woo = rand(520, 640);
      v.tone({ at: rand(0.2, 0.4), type: 'triangle', f: [[0, woo], [0.18, woo * 1.7], [0.6, woo * 1.25]], a: 0.05, hold: 0.25, d: 0.5, g: 0.07 });
      // Claps, thinning out.
      const sides = [v.pan(-0.6), v.pan(0), v.pan(0.6)];
      for (let i = 0; i < 22; i++) {
        const at = 0.1 + 1.75 * Math.pow(Math.random(), 1.25);
        v.hiss({ at, f: rand(950, 2100), q: 1.6, a: 0.0008, d: rand(0.035, 0.07), g: rand(0.25, 0.55) * (1.1 - at * 0.42), out: pick(sides) });
      }
    } },

    aww: { level: 1.7, send: 0.18, make(v) {
      const aw = [[[[0, 740], [0.9, 560]], 6, 1], [[[0, 1150], [0.9, 830]], 8, 0.6], [2450, 8, 0.12]];
      const mouths = [0.9, 1, 1.16].map((s, i) => v.mouth(aw, s, v.pan([-0.5, 0.1, 0.55][i])));
      for (let i = 0; i < 9; i++) {
        const low = i % 3 === 0, f = low ? rand(130, 165) : rand(215, 300), at = rand(0, 0.12);
        v.tone({ at, type: 'sawtooth', f: [[0, f], [0.22, f * 1.1], [1.0, f * 0.7], [1.5, f * 0.62]],
          a: 0.13, hold: rand(0.4, 0.6), d: rand(0.9, 1.1), g: 0.2, out: mouths[i % 3] });
      }
      for (const m of mouths) v.hiss({ buf: 'pink', type: 'lowpass', f: 3500, a: 0.15, hold: 0.3, d: 1.0, g: 0.45, out: m });
    } }
  };

  function trigger(rig, name, opts) {
    const s = sounds[name], jitter = num(s.jitter, 0.03);
    const v = createVoice(rig, s.direct ? rig.direct : rig.limiter, {
      // A small lead keeps the attack from starting inside an audio block that has already been mixed.
      t: rig.ctx.currentTime + 0.005,
      level: s.level * clamp(num(opts.volume, 1), 0, 1),
      send: s.send,
      power: clamp(num(opts.power, num(s.power, 0.7)), 0, 1),
      pitch: clamp(num(opts.pitch, 1), 0.25, 4) * rand(1 - jitter, 1 + jitter)
    });
    s.make(v);
  }

  // ---------------------------------------------------------------- ambience

  const birds = [
    function tweet(v, out) {
      const f = rand(2900, 4100);
      let at = 0;
      for (let i = randInt(2, 4); i > 0; i--) {
        const d = rand(0.06, 0.1), up = rand(1.15, 1.4);
        v.tone({ at, f: [[0, f], [d * 0.5, f * up], [d, f * 0.95]], a: 0.012, hold: d * 0.4, d: 0.06, g: 1, out });
        at += d + rand(0.05, 0.12);
      }
    },
    function trill(v, out) {
      const f = rand(3300, 4500), step = rand(0.045, 0.065), n = randInt(7, 13);
      for (let i = 0; i < n; i++) {
        v.tone({ at: i * step, f: [[0, f * (i % 2 ? 1.12 : 1)], [0.035, f * 0.98]], a: 0.006, d: 0.06, g: 0.75 * (1 - 0.5 * i / n), out });
      }
    },
    function whistle(v, out) {
      const f = rand(2200, 2900);
      v.tone({ f: [[0, f * 1.02], [0.24, f]], a: 0.03, hold: 0.14, d: 0.14, g: 0.8, out });
      v.tone({ at: 0.32, f: [[0, f * 0.84], [0.3, f * 0.81]], a: 0.03, hold: 0.2, d: 0.2, g: 0.7, out });
    },
    function gull(v, out) {
      const f = rand(820, 1050), beak = v.mouth([[1900, 1.6, 1], [3300, 3, 0.4]], 1, out);
      let at = 0;
      for (let i = randInt(2, 3); i > 0; i--) {
        v.tone({ at, type: 'sawtooth', f: [[0, f * 0.9], [0.08, f * 1.35], [0.34, f * 0.95]], a: 0.04, hold: 0.12, d: 0.24, g: 0.55, out: beak });
        at += rand(0.38, 0.5);
      }
    }
  ];

  // delay is only used by test renders.
  function playBird(rig, delay) {
    const bird = pick(birds);
    const v = createVoice(rig, rig.direct, {
      t: rig.ctx.currentTime + 0.02 + (delay || 0),
      level: rand(0.02, 0.05), send: 0.5, power: 1, pitch: rand(0.95, 1.05)
    });
    bird(v, v.pan(rand(-0.8, 0.8)));
  }

  const breezeLevel = (speed) => 0.05 + 0.02 * speed;

  function createBreeze(rig, speed) {
    const ctx = rig.ctx, nodes = [], sources = [];
    const keep = (n) => { nodes.push(n); return n; };
    const gain = (v, to) => { const g = keep(ctx.createGain()); g.gain.value = v; g.connect(to); return g; };
    const source = (n, offset) => { keep(n); sources.push(n); if (offset === undefined) n.start(); else n.start(0, offset); return n; };
    const lfo = (hz, depth, param) => {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      o.connect(gain(depth, param));
      source(o);
    };

    const fade = gain(0, rig.direct);
    const rumbleCut = keep(ctx.createBiquadFilter()); // all air, no traffic rumble
    rumbleCut.type = 'highpass';
    rumbleCut.frequency.value = 170;
    rumbleCut.connect(fade);
    const windGain = gain(breezeLevel(speed), rumbleCut);
    const filters = [];
    // Air: one noise loop per ear, gusting independently.
    [[-0.7, 0.071, 0.113], [0.7, 0.059, 0.137]].forEach(([side, slow, quick], i) => {
      const noise = ctx.createBufferSource(), low = keep(ctx.createBiquadFilter()), gust = gain(0.7, windGain);
      let to = gust;
      if (ctx.createStereoPanner) {
        const pan = keep(ctx.createStereoPanner());
        pan.pan.value = side;
        pan.connect(gust);
        to = pan;
      }
      noise.buffer = rig.buffers.pink;
      noise.loop = true;
      low.type = 'lowpass';
      low.Q.value = 0.4;
      noise.connect(low);
      low.connect(to);
      source(noise, i * 3.1);
      lfo(slow, 0.2, gust.gain);
      lfo(quick, 0.12, gust.gain);
      filters.push(low);
    });
    // Sea: a slow wash, the same whatever the wind does.
    const sea = ctx.createBufferSource(), band = keep(ctx.createBiquadFilter()), wash = gain(0.03, fade);
    sea.buffer = rig.buffers.pink;
    sea.loop = true;
    band.type = 'bandpass';
    band.frequency.value = 620;
    band.Q.value = 0.5;
    sea.connect(band);
    band.connect(wash);
    source(sea, 5.3);
    lfo(0.105, 0.024, wash.gain);

    const breeze = {
      fade: fade.gain,
      setWind(s, tc) {
        const now = ctx.currentTime;
        windGain.gain.setTargetAtTime(breezeLevel(s), now, tc);
        for (const f of filters) f.frequency.setTargetAtTime(420 + 110 * s, now, tc);
      },
      stop() {
        for (const s of sources) s.stop();
        for (const n of nodes) n.disconnect();
      }
    };
    for (const f of filters) f.frequency.value = 420 + 110 * speed;
    return breeze;
  }

  // ---------------------------------------------------------------- live state and public API

  const MAX_VOICES = 32;
  let rig = null;
  let volume = null;       // null until setVolume, so the config default can change before init
  let windSpeed = 2;
  let ambienceOn = false;
  let breeze = null, breezeStop = 0, birdTimer = 0;
  let waiting = [];        // sounds asked for while the context is still waking up
  const lastPlayed = {};

  const running = () => !!rig && rig.ctx.state === 'running';
  const getVolume = () => {
    const tune = WP.config && WP.config.tune;
    return volume !== null ? volume : clamp(num(tune && tune.volume, 0.7), 0, 1);
  };

  // Audio must never be able to break the game.
  const safe = (fn) => function (a, b) {
    try { fn(a, b); } catch (e) { console.warn('audio:', e); }
  };

  function init() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!rig || rig.ctx.state === 'closed') {
      const ctx = new AC({ latencyHint: 'interactive' });
      rig = createRig(ctx, getVolume());
      breeze = null;
      ctx.onstatechange = safe(() => {
        if (!running()) return;
        const now = performance.now(), queue = waiting;
        waiting = [];
        for (const w of queue) if (now - w.asked < 400) play(w.name, w.opts);
        applyAmbience();
      });
    }
    if (rig.ctx.state !== 'running') {
      const p = rig.ctx.resume();
      if (p && p.catch) p.catch(() => {});
    }
    applyAmbience();
  }

  function play(name, opts) {
    if (!rig || !Object.prototype.hasOwnProperty.call(sounds, name)) return;
    const now = performance.now();
    if (!running()) {
      // init() and the first click usually share one gesture; don't lose that click.
      if (waiting.length < 4) waiting.push({ name, opts, asked: now });
      else waiting = waiting.filter((w) => now - w.asked < 400);
      return;
    }
    if (now - (lastPlayed[name] || -1e9) < 20 || rig.voices >= MAX_VOICES) return;
    lastPlayed[name] = now;
    trigger(rig, name, opts || {});
  }

  function applyAmbience() {
    if (!rig) return;
    const audible = ambienceOn && !document.hidden;
    if (audible && running()) {
      clearTimeout(breezeStop);
      breezeStop = 0;
      if (!breeze) breeze = createBreeze(rig, windSpeed);
      breeze.fade.setTargetAtTime(1, rig.ctx.currentTime, 0.8);
      if (!birdTimer) birdTimer = setTimeout(nextBird, rand(1200, 3000));
    } else if (!audible) {
      clearTimeout(birdTimer);
      birdTimer = 0;
      if (breeze && !breezeStop) {
        breeze.fade.setTargetAtTime(0, rig.ctx.currentTime, 0.35);
        breezeStop = setTimeout(() => { breeze.stop(); breeze = null; breezeStop = 0; }, 2500);
      }
    }
  }

  function nextBird() {
    if (running() && rig.voices < MAX_VOICES) playBird(rig);
    // Mostly spaced out, now and then a quick answer.
    birdTimer = setTimeout(nextBird, Math.random() < 0.25 ? rand(700, 1500) : rand(2800, 8000));
  }

  function ambience(on) {
    if (!!on === ambienceOn) return;
    ambienceOn = !!on;
    applyAmbience();
  }

  function wind(speed) {
    const s = clamp(Math.abs(num(speed, windSpeed)), 0, 14);
    if (Math.abs(s - windSpeed) < 0.05) return; // may be called every frame
    windSpeed = s;
    if (breeze) breeze.setWind(s, 0.6);
  }

  function setVolume(x) {
    const next = clamp(num(x, getVolume()), 0, 1);
    if (next === volume) return;
    volume = next;
    if (rig) rig.master.gain.setTargetAtTime(next, rig.ctx.currentTime, 0.04);
  }

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', safe(applyAmbience));

  // ---------------------------------------------------------------- for dev/audio.html

  // Renders a sound through the full chain. opts: play()'s, plus master (default 1), seconds, rate.
  // 'ambience' renders breeze and birds; it also takes wind and birds (count).
  function render(name, opts) {
    const o = opts || {}, rate = o.rate || 48000;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) return Promise.reject(new Error('no OfflineAudioContext'));
    if (name !== 'ambience' && !sounds[name]) return Promise.reject(new Error('unknown sound: ' + name));
    const seconds = o.seconds || (name === 'ambience' ? 10 : 4);
    const ctx = new OAC(2, Math.ceil(rate * seconds), rate);
    const r = createRig(ctx, num(o.master, 1));
    if (name === 'ambience') {
      createBreeze(r, num(o.wind, windSpeed)).fade.value = 1;
      const count = num(o.birds, 3);
      for (let i = 0; i < count; i++) playBird(r, (i + 0.5) * seconds / count);
    } else {
      trigger(r, name, o);
    }
    return ctx.startRendering();
  }

  const stats = () => ({
    state: rig ? rig.ctx.state : 'none',
    voices: rig ? rig.voices : 0,
    gain: rig ? rig.master.gain.value : getVolume(),
    ambience: ambienceOn, breeze: !!breeze, wind: windSpeed,
    latency: rig ? (rig.ctx.baseLatency || 0) + (rig.ctx.outputLatency || 0) : 0
  });

  return {
    init: safe(init), play: safe(play), ambience: safe(ambience), wind: safe(wind), setVolume: safe(setVolume),
    _render: render, _names: Object.keys(sounds), _stats: stats
  };
})();
