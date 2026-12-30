// Everything drawn over the 3D view: title, HUD, swing meter, call-outs, cutscene bars, result card, tuning panel.
window.WP = window.WP || {};

WP.ui = (function () {
  const C = WP.config, K = WP.course;
  const SW = C.swing, SPAN = 1 - SW.end;
  const HALF_PI = Math.PI / 2;
  const REACH = .72; // how far from the ball's middle the strike point can go, as a share of its radius

  let root, R = {}, H = {}; // R = named elements, H = handlers
  let titleOn = false, picked = 1;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const call = (name, a, b) => { if (H[name]) H[name](a, b); };
  const pct = pos => (pos - SW.end) / SPAN * 100; // meter position -> % along the track

  // ---------- DOM writes that skip unchanged values ----------

  function text(n, v) { if (n._t !== v) { n._t = v; n.textContent = v; } }
  function html(n, key, make) { if (n._h !== key) { n._h = key; n.innerHTML = make(); } }
  function cls(n, c, on) {
    on = !!on;
    const m = n._c || (n._c = {});
    if (m[c] !== on) { m[c] = on; n.classList.toggle(c, on); }
  }
  function style(n, p, v) {
    const m = n._s || (n._s = {});
    if (m[p] !== v) { m[p] = v; n.style.setProperty(p, v); }
  }
  // Rounds first, so a string is only built when the shown number changes.
  function num(n, v, dp) {
    const k = dp ? 10 : 1, q = Math.round(v * k);
    if (n._q !== q || n._k !== k) { n._q = q; n._k = k; n.textContent = dp ? (q / k).toFixed(1) : String(q); }
  }

  // ---------- Icons ----------

  // Plain glyphs in the current text colour. Items and clubs get a second quiet tone.
  const INK = C.colors.ink, RED = C.colors.coral, GOLD = C.colors.yellow, CYAN = C.colors.cyan;
  const svg = (box, body, w) => `<svg class="ico" viewBox="${box}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${w || 2}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const solid = d => `<path d="${d}" fill="currentColor" stroke="none"/>`;
  const shape = (d, fill) => `<path d="${d}" fill="${fill}" stroke="none"/>`;
  const shaft = '<path d="M57 3L46 28" stroke="#8fa9b8" stroke-width="2.8"/>';

  const ICON = {
    // items
    bikkie: () => svg('0 0 24 24', `<g transform="rotate(-16 12 12)" stroke="none"><rect x="2.5" y="6.6" width="19" height="11.6" rx="1.8" fill="#a87643"/><rect x="2.5" y="5.6" width="19" height="11.2" rx="1.8" fill="#ddb27c"/>
      <g fill="#94673a">${[7, 12, 17].map(x => `<circle cx="${x}" cy="9.2" r=".9"/><circle cx="${x}" cy="13.2" r=".9"/>`).join('')}</g></g>`),
    coffee: () => svg('0 0 24 24', shape('M6 8h12l-1.3 12.6a1 1 0 0 1-1 .9H8.3a1 1 0 0 1-1-.9Z', '#e6edf1') + shape('M6.4 11.6h11.2l-.55 5.4H6.95Z', '#8d6a49') + shape('M5 5.4h14V8H5Z', '#5f7b8b') + shape('M7.2 3h9.6l.7 2.4h-11Z', '#7f9bab')),
    sports: () => svg('0 0 24 24', shape('M8.6 8h6.8a2 2 0 0 1 2 2v10a1.6 1.6 0 0 1-1.6 1.6H8.2A1.6 1.6 0 0 1 6.6 20V10a2 2 0 0 1 2-2Z', '#4fb3d9') + shape('M6.6 11.8h10.8v5.6H6.6Z', '#e6edf1') + shape('M8.4 5h7.2v3H8.4Z', '#e6edf1') + shape('M10.4 2.2h3.2V5h-3.2Z', RED) + shape('M13 12.2l-3 2.9h1.8l-.8 1.9 3-2.9h-1.8Z', '#2b7ea3')),
    // signs
    flag: () => svg('0 0 24 24', '<path d="M7 21.5V2.5"/>' + shape('M8 3.2L19.5 7L8 10.8Z', RED)),
    arrow: () => svg('0 0 48 48', '<path class="arrow-fill" d="M24 2L36.5 19.5H28.2V46H19.8V19.5H11.5Z" stroke="none"/>'),
    up: () => svg('0 0 24 24', '<path d="M5 15.5L12 8.5l7 7"/>', 2.6),
    down: () => svg('0 0 24 24', '<path d="M5 8.5l7 7 7-7"/>', 2.6),
    left: () => svg('0 0 24 24', '<path d="M15 5l-7 7 7 7"/>', 2.6),
    right: () => svg('0 0 24 24', '<path d="M9 5l7 7-7 7"/>', 2.6),
    close: () => svg('0 0 24 24', '<path d="M5 5l14 14M19 5L5 19"/>', 2.4),
    bolt: () => svg('0 0 24 24', solid('M13.8 1.5L4.5 13.6h6L9.2 22.5 19.5 9.8h-6.7Z')),
    mind: () => svg('0 0 24 24', '<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="3.6" fill="currentColor" stroke="none"/>', 2.6),
    lock: () => svg('0 0 24 24', '<path d="M8 11V8a4 4 0 0 1 8 0v3"/>' + solid('M5.5 10.8h13v9h-13Z')),
    cup: () => svg('0 0 24 24', solid('M7 3h10v6.5a5 5 0 0 1-10 0Z') + '<path d="M7 5H3.8c0 3.2 1 5 3.7 5.4M17 5h3.2c0 3.2-1 5-3.7 5.4M12 14.5V19M8 20.5h8" stroke-width="1.8"/>'),
    warn: () => svg('0 0 24 24', '<path d="M12 3.5L22 20.5H2ZM12 10v4.5M12 17.4v.1"/>'),
    // skills
    overdrive: () => svg('0 0 48 48', [0, 13, 26].map((x, i) => `<path d="M${3 + x} 10h7l9 14-9 14h-7l9-14Z" fill="currentColor" stroke="none" opacity="${[.4, .7, 1][i]}"/>`).join('')),
    shaper: () => svg('0 0 48 48', '<path d="M9 40C4 21 17 10 34 12.5"/><path d="M12 36L36 30" stroke-dasharray="1 6" opacity=".7"/>' + solid('M32 4.5L45 13.5L31 20.5Z') + '<circle cx="9" cy="41" r="4" fill="currentColor" stroke="none"/>', 3.4),
    laser: () => svg('0 0 48 48', '<circle cx="24" cy="24" r="13.5"/><path d="M24 3v13M24 32v13M3 24h13M32 24h13"/><circle cx="24" cy="24" r="3.2" fill="currentColor" stroke="none"/>', 3),
    // clubs
    wood: () => svg('0 0 64 48', shaft + shape('M8 34C8 24 18 19 31 20c10 .8 17 5.5 18.4 12 .9 4.6-2 8.2-6.8 8.2H15c-5 0-7-2.4-7-6.2Z', '#d7e3ea') + shape('M8.2 35.6C16 38 34 38.2 49.5 34c-.2 3.7-2.9 6.2-6.9 6.2H15c-4 0-6.3-1.6-6.8-4.6Z', '#7d98a8') + `<path d="M22 24.5l7-.6" stroke="${RED}" stroke-width="2.2"/>`),
    iron: () => svg('0 0 64 48', shaft + shape('M44.5 25l6.5 10.5c-1 3-4 5-8 5.5L16.5 43.5c-6 .4-9-4-6-8.5Z', '#d7e3ea') + '<path d="M20 37.5l24-5M19 34l21-5.5M22 40.5l22-3.8" stroke="#7d98a8" stroke-width="1.5"/>'),
    wedge: () => svg('0 0 64 48', shaft + shape('M45 20l7.5 14c0 5-5 9-12 9.5L22 45C11 45 7 36.5 13 30Z', '#d7e3ea') + '<path d="M19 40l27-5M17 36l26-6M19 32l21-6" stroke="#7d98a8" stroke-width="1.5"/>'),
    putter: () => svg('0 0 64 48', '<path d="M46 3L40 30" stroke="#8fa9b8" stroke-width="2.8"/>' + shape('M12 29h38a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H15a6 6 0 0 1-6-6v-2a3 3 0 0 1 3-3Z', '#d7e3ea') + shape('M9 35h44v2a3 3 0 0 1-3 3H15c-3.6 0-6-2-6-5Z', '#7d98a8') + `<path d="M31 29v6" stroke="${RED}" stroke-width="2.2"/>`)
  };
  const clubIcon = id => id === 'PT' ? 'putter' : /W$/.test(id) && id !== '3W' ? 'wedge' : /I$/.test(id) ? 'iron' : 'wood';

  const key = k => `<kbd>${k}</kbd>`;
  // Two layers: a soft dark halo that keeps the word readable on cloud or grass, then the coloured face.
  const word = t => `<span class="word"><span class="w-back" aria-hidden="true">${t}</span><span class="w-face">${t}</span></span>`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function termFor(strokes, par) {
    const d = strokes - par;
    if (strokes === 1) return 'Hole in one';
    return d <= -3 ? 'Albatross' : d === -2 ? 'Eagle' : d === -1 ? 'Birdie' : d === 0 ? 'Par' : d === 1 ? 'Bogey' : d === 2 ? 'Double bogey' : '+' + d;
  }

  // ---------- Markup ----------

  function titleMarkup() {
    const names = C.title.split(' ');
    const cards = Object.keys(C.classes).map((id, i) => {
      const c = C.classes[id], s = C.skills[c.skill];
      const stat = (label, n) => `<span class="stat"><span>${label}</span><span class="pips">${[1, 2, 3, 4, 5].map(k => `<i class="${k <= n ? 'on' : ''}"></i>`).join('')}</span></span>`;
      return `<button class="card glass hit" tabindex="-1" type="button" data-class="${id}" style="--tone:${c.color}">
        <span class="card-who"><span class="card-role">${c.name}</span><span class="card-name">${c.golfer}</span><span class="card-blurb">${c.blurb}</span></span>
        <span class="card-stats">${stat('Power', c.bars.power)}${stat('Accuracy', c.bars.accuracy)}${stat('Control', c.bars.control)}</span>
        <span class="card-top"><span class="card-best" data-best="${id}" hidden></span>${key(i + 1)}</span>
        <span class="card-skill"><span class="card-skill-ico">${ICON[s.id] ? ICON[s.id]() : ''}</span><span><b>${s.name}</b>${s.desc}</span></span>
        <span class="card-play">Play</span>
      </button>`;
    }).join('');
    return `<div class="title hit" data-ref="title" hidden>
      <div class="brand"><h1 class="logo" aria-label="${C.title}"><b aria-hidden="true">${names[0]}</b><span aria-hidden="true">${names.slice(1).join(' ')}</span></h1>
        <svg class="logo-arc" viewBox="0 0 440 74" aria-hidden="true" fill="none"><defs><linearGradient id="wpArc"><stop offset="0" stop-color="${GOLD}" stop-opacity="0"/><stop offset=".45" stop-color="${GOLD}"/><stop offset="1" stop-color="#fff"/></linearGradient></defs>
          <path d="M2 66C150 72 318 58 424 13C322 52 152 62 2 66Z" fill="url(#wpArc)"/><circle cx="428" cy="11" r="6" fill="#fff"/></svg>
        <p class="tag">${K.name}<i></i>Prototype: one hole, three golfers</p></div>
      <div class="pick"><h2>Choose your golfer<small>Drag to turn</small></h2><div class="cards">${cards}</div></div>
      <div class="howto glass">
        <div class="how-steps">
          <span class="how-title">Three clicks</span>
          <span class="step"><b>1</b>Start</span><span class="step"><b>2</b>Set power</span><span class="step"><b>3</b>Stop on the <em>gold</em></span>
        </div>
        <div class="how-keys">
          <span>${key('Space')} or click: swing</span><span>${key('A')}${key('D')} aim</span><span>${key('W')}${key('S')} club</span><span>${key('Q')} skill</span>
          <span>${key('1')}${key('2')}${key('3')} items</span><span>${key('V')} look at pin</span><span>${key('R')} re-hit</span><span>${key('T')} tuning</span>
        </div>
      </div>
    </div>`;
  }

  function hudMarkup() {
    const bar = (id, label, ico) => `<div class="bar ${id}" data-ref="${id}Bar"><span class="bar-ico">${ico}</span><span class="bar-label">${label}</span>
      <span class="bar-track"><i class="bar-fill" data-ref="${id}Fill"></i><i class="bar-spend" data-ref="${id}Spend"></i></span><b data-ref="${id}Num">0</b></div>`;
    const items = Object.keys(C.items).map((id, i) => `<button class="item hit" tabindex="-1" type="button" data-item="${id}" data-ref="item_${id}">
        <span class="item-ico">${ICON[id] ? ICON[id]() : ''}</span><span class="item-name">${C.items[id].name}</span>
        <span class="count">&times;<b data-ref="count_${id}">0</b></span><kbd data-ref="key_${id}">${i + 1}</kbd><span class="tip" data-ref="tip_${id}">${C.items[id].desc}</span></button>`).join('');
    const ticks = [.25, .5, .75, 1].map((p, i) => `<i class="tick" style="left:${pct(p)}%"></i><span class="tick-label" data-ref="tickLabel${i}" style="left:${pct(p)}%"><b data-ref="tick${i}">0</b> m</span>`).join('');
    const hint = (keys, label, attr) => `<span class="hint ${attr ? 'hit' : ''}" ${attr || ''}>${keys.map(key).join('')}<span ${label === 'Club' ? 'data-ref="clubHint"' : ''}>${label}</span></span>`;

    return `<div class="hud" data-ref="hud" hidden>
      <div class="tl">
        <div class="hole glass"><div class="hole-num"><small>Hole</small><b>${K.number}</b></div>
          <div class="hole-info"><div class="hole-name" data-ref="holeName"></div>
            <div class="hole-sub"><span class="par">Par <b data-ref="par">4</b></span><span class="strokes"><span data-ref="strokesWord">Strokes</span> <b data-ref="strokes">0</b></span></div></div></div>
        <div class="who glass"><div class="who-badge" data-ref="whoBadge"></div>
          <div class="bars"><div class="who-name"><b data-ref="whoName"></b><span data-ref="whoRole"></span></div>${bar('stamina', 'Stamina', ICON.bolt())}${bar('mentality', 'Mentality', ICON.mind())}</div></div>
        <div class="low glass" data-ref="low" hidden>${ICON.warn()}<span data-ref="lowText"></span></div>
      </div>

      <div class="wind" data-ref="wind"><div class="wind-plate glass"><div class="wind-speed"><b data-ref="windSpeed">0</b> m/s</div><div class="wind-word" data-ref="windWord"></div></div>
        <div class="wind-disc"><svg viewBox="-50 -50 100 100" aria-hidden="true" stroke="currentColor" fill="none">${Array.from({ length: 24 }, (_, i) => `<path d="M0 -45V${i % 6 ? -41 : -37}" transform="rotate(${i * 15})" stroke-width="${i % 6 ? 1.2 : 2.4}"/>`).join('')}</svg>
          <div class="wind-arrow" data-ref="windArrow">${ICON.arrow()}</div></div></div>

      <div class="tr">
        <button class="pin glass hit" tabindex="-1" type="button" data-ref="pin">
          <span class="pin-flag">${ICON.flag()}</span><span class="pin-num"><b data-ref="toPin">0</b> m</span>
          <span class="pin-rise" data-ref="rise"><i class="tri"></i><b data-ref="riseNum">0</b> <span data-ref="riseWord"></span></span>${key('V')}</button>
        <div class="map glass" data-ref="map"><canvas data-ref="mapCanvas"></canvas>
          <div class="map-aim"><button class="nudge hit" tabindex="-1" type="button" data-aim="-1">${ICON.left()}${key('A')}</button><span>Aim</span><button class="nudge hit" tabindex="-1" type="button" data-aim="1">${key('D')}${ICON.right()}</button></div></div>
      </div>

      <div class="bl side">
        <div class="lie glass" data-ref="lie"><i class="lie-dot" data-ref="lieDot"></i><b data-ref="lieName"></b><span class="lie-cost" data-ref="lieCost"></span></div>
        <div class="clubs" data-ref="clubs">
          <button class="club-next up glass hit" tabindex="-1" type="button" data-club="1" data-ref="clubUp">${ICON.up()}<span data-ref="upName"></span><em data-ref="upDist"></em>${key('W')}</button>
          <div class="club-main glass"><span class="club-art" data-ref="clubArt"></span><span class="club-info"><span class="club-name" data-ref="clubName"></span><span class="club-dist"><b data-ref="clubDist">0</b> m</span></span></div>
          <div class="ranges" data-ref="ranges">${C.puttRanges.map(r => `<i data-range="${r}">${r}</i>`).join('')}</div>
          <button class="club-next down glass hit" tabindex="-1" type="button" data-club="-1" data-ref="clubDown">${ICON.down()}<span data-ref="downName"></span><em data-ref="downDist"></em>${key('S')}</button>
        </div>
      </div>

      <div class="br side glass">
        <div class="br-top">
          <button class="skill hit" tabindex="-1" type="button" data-ref="skill"><i class="skill-ring"></i><span class="skill-disc" data-ref="skillIco"></span>
            <span class="caption"><span data-ref="skillName"></span><span class="skill-cost" data-ref="skillCost"></span></span>${key('Q')}<span class="tip" data-ref="skillTip"></span></button>
          <div class="contact hit" data-ref="contact"><svg viewBox="-50 -50 100 100" aria-hidden="true">${contactBall()}</svg><i class="contact-dot" data-ref="contactDot"></i>
            <span class="caption" data-ref="contactWord">Centre</span><span class="tip">Where to strike the ball. Double-click for centre.</span></div>
        </div>
        <div class="items">${items}</div>
      </div>

      <div class="meter" data-ref="meter">
        <div class="prompt" data-ref="prompt">${key('Space')}<b data-ref="promptWord">Start</b></div>
        <div class="m-frame glass"><div class="m-rail">
          <div class="m-track"><i class="m-miss" data-ref="miss"></i>
            <div class="m-power" style="left:${pct(0)}%"><div class="m-clip" data-ref="fillClip"><i data-ref="fill"></i></div></div>
            <i class="m-cap" data-ref="cap" hidden>${ICON.lock()}</i>
            <i class="m-nice" data-ref="nice"></i><i class="m-sweet" data-ref="sweet"></i>
            <div class="m-smear" data-ref="smear"></div></div>
          ${ticks}
          <i class="m-gate" data-ref="gate"></i><i class="m-line" style="left:${pct(0)}%"></i><span class="m-line-label" style="left:${pct(0)}%">Perfect</span>
          <div class="m-target" data-ref="target" hidden>${ICON.flag()}<i></i></div>
          <div class="m-locked" data-ref="locked" hidden><i></i><span><b data-ref="lockedNum">0</b> m</span></div>
          <div class="m-carriage" data-ref="cursor"><i class="m-cursor"></i></div>
        </div></div>
      </div>

      <div class="flight glass away" data-ref="flight">
        <div class="fl"><small>Distance</small><span><b data-ref="flDist">0</b> m</span></div><i></i><div class="fl h"><small>Height</small><span><b data-ref="flHeight">0</b> m</span></div></div>

      <div class="hints glass" data-ref="hints">${hint(['Space'], 'Swing')}${hint(['A', 'D'], 'Aim')}${hint(['W', 'S'], 'Club')}${hint(['Q'], 'Skill')}${hint(['1', '2', '3'], 'Items')}${hint(['V'], 'Look at pin')}${hint(['R'], 'Re-hit', 'data-do="rehit"')}${hint(['T'], 'Tuning', 'data-do="tune"')}</div>
    </div>`;
  }

  function contactBall() {
    let d = '';
    for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) {
      const x = i * 8.6 + (j & 1 ? 4.3 : 0), y = j * 7.6, r = Math.hypot(x, y);
      if (r < 42) d += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(2.9 - r * .022).toFixed(2)}"/>`;
    }
    return `<defs><radialGradient id="wpBall" cx=".36" cy=".3" r=".82"><stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="#e3eaee"/><stop offset="1" stop-color="#8399a6"/></radialGradient></defs>
      <circle r="46" fill="url(#wpBall)"/><g fill="#5d7584" opacity=".2">${d}</g>
      <path d="M0 -40V40M-40 0H40" stroke="${INK}" stroke-width="1.2" opacity=".5"/><circle r="${46 * REACH}" fill="none" stroke="${INK}" stroke-width="1.2" stroke-dasharray="2 3" opacity=".45"/>`;
  }

  const TUNING = [
    { k: 'meterSpeed', label: 'Swing meter speed', min: .6, max: 1.5, step: .05 },
    { k: 'sweet', label: 'Sweet spot size', min: .5, max: 2, step: .05 },
    { k: 'wind', label: 'Wind', min: 0, max: 2, step: .1 },
    { k: 'jiggle', label: 'Jiggle', min: 0, max: 1, step: .05, percent: true },
    { k: 'volume', label: 'Volume', min: 0, max: 1, step: .05, percent: true },
    { k: 'cinema', label: 'Perfect cutscene', toggle: true }
  ];

  function tuningMarkup() {
    const row = t => t.toggle
      ? `<button class="tun switch hit" tabindex="-1" type="button" data-flip="${t.k}" data-ref="ti_${t.k}"><span>${t.label}</span><b data-ref="tv_${t.k}"></b><i></i></button>`
      : `<label class="tun"><span>${t.label}</span><b data-ref="tv_${t.k}"></b><input data-tune="${t.k}" data-ref="ti_${t.k}" type="range" tabindex="-1" min="${t.min}" max="${t.max}" step="${t.step}"></label>`;
    return `<div class="tuning glass hit" data-ref="tuning" hidden><div class="tun-head"><b>Tuning</b><button class="x hit" tabindex="-1" type="button" data-do="tune" aria-label="Close">${ICON.close()}</button></div>
      <p>For finding what feels good.</p>${TUNING.map(row).join('')}
      <div class="tun-foot"><button class="btn small hit" tabindex="-1" type="button" data-do="copy" data-ref="copy">Copy settings</button><button class="btn small plain hit" tabindex="-1" type="button" data-do="resetTune">Reset</button></div></div>`;
  }

  // ---------- Setup ----------

  function init(rootEl, handlers) {
    root = rootEl; H = handlers || {};
    const doc = document.documentElement.style, c = C.colors;
    Object.keys(c).forEach(k => doc.setProperty('--' + k, c[k]));

    root.innerHTML = hudMarkup() + '<div class="cine" aria-hidden="true"><i></i><i></i><span>Click to skip</span></div>' +
      '<div class="flashes" data-ref="flashes"></div>' + titleMarkup() +
      '<div class="result hit" data-ref="result" hidden></div>' + tuningMarkup();
    R = {};
    root.querySelectorAll('[data-ref]').forEach(n => { R[n.dataset.ref] = n; });

    // The root ignores the pointer, so anything arriving here came from an interactive part.
    // Stopping it keeps a button press from also counting as a swing click.
    ['pointerdown', 'mousedown', 'click', 'dblclick'].forEach(t => root.addEventListener(t, e => {
      e.stopPropagation();
      if (t === 'mousedown' && e.target.type !== 'range') e.preventDefault(); // no focus, no text selection
    }));

    root.addEventListener('click', onClick);
    root.addEventListener('pointerover', e => {
      const b = e.target.closest('button.hit, .hint.hit');
      if (!b || b.contains(e.relatedTarget)) return;
      call('onHover');
      if (b.dataset.class) pick(Object.keys(C.classes).indexOf(b.dataset.class));
    });

    // Drag anywhere off the cards to turn the golfer.
    let spinAt = null;
    R.title.addEventListener('pointerdown', e => { if (e.button === 0 && !e.target.closest('.card')) spinAt = e.clientX; });
    window.addEventListener('pointermove', e => { if (spinAt === null) return; if (titleOn) call('onSpin', e.clientX - spinAt); spinAt = e.clientX; }, true);
    ['pointerup', 'pointercancel', 'blur'].forEach(t => window.addEventListener(t, () => { spinAt = null; }, true));

    setupContact();
    setupHolds();
    setupTuning();
    window.addEventListener('keydown', onTitleKey, true);
    window.addEventListener('resize', () => { mapDirty = true; });

    bakeHole();
    setTimeout(bakeGreen, 300);
  }

  function onClick(e) {
    const b = e.target.closest('.hit');
    if (!b) return;
    if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();
    const d = b.dataset;
    if (d.class) start(d.class);
    else if (d.item) call('onItem', d.item);
    else if (d.club) call('onClub', +d.club);
    else if (b === R.skill) call('onSkill');
    else if (d.flip) { setTune(d.flip, tune[d.flip] ? 0 : 1); call('onTune', d.flip, tune[d.flip]); }
    else if (d.do === 'rehit') call('onRehit');
    else if (d.do === 'tune') toggleTuning();
    else if (d.do === 'copy') copyTune();
    else if (d.do === 'resetTune') resetTune();
    else if (d.do === 'again') call('onRestart');
    else if (d.do === 'change') call('onChangeClass');
  }

  // Title keys. Runs in the capture phase and stops there, so the same key press
  // cannot reach game.js and, say, eat a bikkie on the first frame.
  function onTitleKey(e) {
    if (!titleOn || e.ctrlKey || e.metaKey || e.altKey) return;
    const ids = Object.keys(C.classes), n = '123'.indexOf(e.key);
    let used = true;
    if (n >= 0 && e.key.length === 1) { if (!e.repeat) { pick(n); start(ids[n]); } }
    else if (e.key === 'Enter') { if (!e.repeat) start(ids[picked]); }
    else if (e.key === 'ArrowLeft' || e.code === 'KeyA') { pick((picked + ids.length - 1) % ids.length); call('onHover'); }
    else if (e.key === 'ArrowRight' || e.code === 'KeyD') { pick((picked + 1) % ids.length); call('onHover'); }
    else used = false;
    if (used) { e.preventDefault(); e.stopImmediatePropagation(); }
  }

  function start(id) { if (titleOn) call('onStart', id); }

  function pick(i) {
    if (i < 0) return;
    picked = i;
    root.querySelectorAll('.card').forEach((n, k) => cls(n, 'picked', k === i));
    call('onPick', Object.keys(C.classes)[i]);
  }

  function setupContact() {
    const el = R.contact;
    let box = null;
    const send = e => {
      const r = box.width / 2 * REACH;
      let x = (e.clientX - box.left - box.width / 2) / r, y = -(e.clientY - box.top - box.height / 2) / r;
      const m = Math.hypot(x, y);
      if (m > 1) { x /= m; y /= m; }
      if (m < .09) x = y = 0; // easy to find the middle again
      call('onContact', Math.round(x * 100) / 100, Math.round(y * 100) / 100);
    };
    el.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      box = el.getBoundingClientRect();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events have no pointer to capture */ }
      send(e);
    });
    el.addEventListener('pointermove', e => { if (box) send(e); });
    ['pointerup', 'pointercancel'].forEach(t => el.addEventListener(t, () => { box = null; }));
    el.addEventListener('dblclick', () => call('onContact', 0, 0));
  }

  // Buttons that act while held: look at pin, and the aim nudges.
  function setupHolds() {
    let looking = false, timer = 0;
    const look = on => { if (looking !== on) { looking = on; call('onViewPin', on); } };
    R.pin.addEventListener('pointerdown', () => look(true));
    const stopAim = () => { if (timer) { clearTimeout(timer); clearInterval(timer); timer = 0; } };
    root.querySelectorAll('[data-aim]').forEach(b => b.addEventListener('pointerdown', () => {
      const dir = +b.dataset.aim;
      stopAim();
      call('onAim', dir);
      timer = setTimeout(() => { timer = setInterval(() => call('onAim', dir), 50); }, 250); // tap = one nudge
    }));
    ['pointerup', 'pointercancel', 'blur'].forEach(t => window.addEventListener(t, () => { look(false); stopAim(); }));
  }

  // ---------- Screens ----------

  function showTitle(best) {
    titleOn = true;
    cinema(false);
    R.title.hidden = false; R.hud.hidden = true; R.result.hidden = true;
    clearFlashes();
    Object.keys(C.classes).forEach(id => {
      const n = root.querySelector(`[data-best="${id}"]`), b = best && best[id];
      n.hidden = !b;
      if (b) n.innerHTML = `${ICON.cup()}<span>Best <b>${b}</b></span>`;
    });
    pick(picked);
  }

  function showHud() {
    titleOn = false;
    cinema(false);
    R.title.hidden = true; R.result.hidden = true; R.hud.hidden = false;
    cls(R.hud, 'under-result', false);
    mapDirty = true;
  }

  // Cutscene mode. Shot call-outs still show on top of the bars.
  function cinema(on) { cls(root, 'cinema', on); }

  function showResult(r) {
    titleOn = false;
    cinema(false);
    R.title.hidden = true;
    const c = C.classes[r.classId] || C.classes.balanced, d = r.strokes - r.par, st = r.stats || {};
    const term = esc(r.term || termFor(r.strokes, r.par));
    const tone = d < 0 ? 'great' : d === 0 ? 'good' : 'over';
    // A few slow gold flecks for par or better.
    const bits = d <= 0 ? Array.from({ length: 16 }, (_, i) =>
      `<i style="left:${(i * 37) % 100}%;animation-delay:${-(i * .83) % 7}s;animation-duration:${6 + (i % 5) * .8}s"></i>`).join('') : '';
    R.result.innerHTML = `<div class="flecks">${bits}</div><div class="res glass ${tone}" style="--tone:${c.color}">
        <div class="res-head"><span class="res-where">Hole ${K.number}<i></i>${K.name}<i></i>${c.golfer}</span>${r.isBest ? `<span class="res-best">${ICON.cup()}New best!</span>` : r.practice ? '<span class="res-best plain">Practice, not saved</span>' : ''}</div>
        <div class="res-term" style="font-size:${clamp(68 / Math.max(term.length, 5), 3.6, 6.6)}rem">${word(term)}</div>
        <div class="res-card">
          <div class="res-score"><b>${r.strokes}</b><span>${r.strokes === 1 ? 'stroke' : 'strokes'}<small>Par ${r.par}${d ? `, ${Math.abs(d)} ${d < 0 ? 'under' : 'over'}` : ''}</small></span></div>
          <div class="res-stats">
            <div><b>${Math.round(st.longest || 0)}<small> m</small></b><span>Longest shot</span></div>
            <div><b>${st.perfects || 0}</b><span>Perfect strikes</span></div>
            <div><b>${st.putts || 0}</b><span>Putts</span></div></div>
          <div class="res-btns"><button class="btn hit" tabindex="-1" type="button" data-do="again">Play again</button><button class="btn plain hit" tabindex="-1" type="button" data-do="change">Change golfer</button></div>
        </div></div>`;
    R.result.hidden = false;
    cls(R.hud, 'under-result', true);
  }

  // ---------- Shot call-outs ----------

  // Three lanes, so calls that overlap stack instead of drawing over each other.
  const lanes = [null, null, null];
  const FLASH = { perfect: 7.4, nice: 5.4, ok: 4.4, bad: 4.9, info: 2.5, snack: 3.6 };

  // small: a quieter version for putts, where the big one would cover the hole.
  function flash(t, kind, small) {
    if (!FLASH[kind]) kind = 'info';
    let i = lanes.findIndex(l => !l || l.t === t);
    if (i < 0) i = lanes.reduce((old, l, k) => l.at < lanes[old].at ? k : old, 0);
    dropFlash(i);
    const n = document.createElement('div'), str = String(t);
    n.className = `flash k-${kind} lane${i}${small ? ' small' : ''}`;
    n.style.fontSize = Math.min(small ? Math.min(3.4, FLASH[kind]) : FLASH[kind], 88 / Math.max(str.length, 4)) + 'rem';
    n.innerHTML = word(esc(str)) + (kind === 'perfect' ? '<i class="flash-line"></i>' : '');
    R.flashes.appendChild(n);
    const slot = lanes[i] = { n, t, at: performance.now(), timer: 0 };
    slot.timer = setTimeout(() => { if (lanes[i] === slot) dropFlash(i); }, 1250);
  }

  function dropFlash(i) {
    const l = lanes[i];
    if (!l) return;
    clearTimeout(l.timer);
    l.n.remove();
    lanes[i] = null;
  }
  function clearFlashes() { for (let i = 0; i < lanes.length; i++) dropFlash(i); }

  // ---------- Per-frame update ----------

  let trail = 0, lastNow = 0, lastPhase = '', meterUntil = 0, lastScaleDist = -1;

  function update(s) {
    const now = performance.now(), dt = Math.min(.1, (now - lastNow) / 1000);
    lastNow = now;

    if (s.phase !== lastPhase) {
      // Leave the meter up briefly after the hit, so the player sees where it stopped.
      if (lastPhase === 'meter') meterUntil = now + 750;
      lastPhase = s.phase;
      root.dataset.phase = s.phase;
    }
    const setup = s.phase === 'aim' || s.phase === 'meter' || s.phase === 'busy';
    const meterOn = setup || (s.phase === 'flight' && now < meterUntil);
    cls(R.meter, 'away', !meterOn);
    cls(R.flight, 'away', meterOn || !(s.flight || s.phase === 'settled'));
    cls(R.hud, 'setup', setup);

    // After launch the meter may already be reset. Then keep showing where it stopped.
    if (setup || (s.meter && s.meter.stage === 'done')) updateMeter(s, dt);
    cls(R.prompt, 'gone', s.phase !== 'aim' && s.phase !== 'meter' || (s.meter && s.meter.stage === 'done'));
    updateTop(s);
    updateClubs(s);
    updateBars(s);
    updateKit(s);
    updateMap(s);

    if (s.flight) { num(R.flDist, s.flight.dist, s.putting || s.flight.dist < 10); num(R.flHeight, s.flight.height, s.flight.height < 10); }
    if (s.tune) syncTune(s.tune);
  }

  function updateMeter(s, dt) {
    const m = s.meter;
    if (!m) return;
    // Power can lock while the cursor is still climbing, so go by `power`, not only by stage.
    const locked = m.stage !== 'idle' && m.power > 0;
    const mode = m.stage === 'idle' || m.stage === 'done' ? m.stage : locked ? 'impact' : 'power';
    const live = mode === 'power' || mode === 'impact';

    // Cursor and its smear. Both elements are as wide as the track, so % moves them in track units.
    const x = pct(clamp(m.pos, SW.end, 1));
    if (!live) trail = m.pos;
    else trail += (m.pos - trail) * (1 - Math.exp(-dt * 20));
    const tx = pct(clamp(trail, SW.end, 1));
    style(R.cursor, 'transform', `translate3d(${x.toFixed(3)}%,0,0)`);
    style(R.smear, 'transform', `translate3d(${Math.min(x, tx).toFixed(3)}%,0,0) scaleX(${(Math.abs(x - tx) / 100).toFixed(4)})`);
    cls(R.smear, 'back', tx > x);

    const f = mode === 'power' ? clamp(m.pos, 0, 1) : locked ? clamp(m.power, 0, 1) : 0;
    style(R.fillClip, 'transform', `translate3d(${(-(1 - f) * 100).toFixed(3)}%,0,0)`);
    style(R.fill, 'transform', `translate3d(${((1 - f) * 100).toFixed(3)}%,0,0)`);

    if (R.meter._mode !== mode) { R.meter._mode = mode; R.meter.dataset.mode = mode; }
    text(R.promptWord, mode === 'power' ? 'Power' : mode === 'impact' ? 'Impact' : 'Start');
    const off = mode === 'done' ? Math.abs(m.pos) : -1; // colour the stopped cursor by how good it was
    cls(R.cursor, 'hit', off >= 0 && off <= m.sweet); cls(R.cursor, 'near', off > m.sweet && off <= m.nice); cls(R.cursor, 'far', off > m.nice);

    zone(R.nice, m.nice);
    zone(R.sweet, m.sweet);
    zone(R.gate, m.sweet);
    style(R.miss, 'width', pct(-Math.min(m.nice, -SW.end)).toFixed(2) + '%');

    const full = s.putting ? s.puttRange : s.club ? s.club.dist : 0;
    if (full !== lastScaleDist) {
      lastScaleDist = full;
      for (let i = 0; i < 4; i++) num(R['tick' + i], full * (i + 1) / 4, full < 20);
    }

    const capped = m.cap != null && m.cap < .999;
    if (R.cap.hidden === capped) R.cap.hidden = !capped;
    if (capped) style(R.cap, 'left', pct(m.cap).toFixed(2) + '%');

    const hasTarget = m.target != null;
    if (R.target.hidden === hasTarget) R.target.hidden = !hasTarget;
    if (hasTarget) style(R.target, 'left', pct(clamp(m.target, 0, 1)).toFixed(2) + '%');

    if (R.locked.hidden === locked) R.locked.hidden = !locked;
    if (locked) { style(R.locked, 'left', pct(m.power).toFixed(2) + '%'); num(R.lockedNum, full * m.power, full < 20); }
    for (let i = 0; i < 4; i++) cls(R['tickLabel' + i], 'covered', locked && Math.abs(m.power - (i + 1) / 4) < .13);
  }

  function zone(n, half) {
    if (n._half === half) return;
    n._half = half;
    const a = Math.max(-half, SW.end);
    n.style.left = pct(a) + '%';
    n.style.width = (half - a) / SPAN * 100 + '%';
  }

  function updateTop(s) {
    text(R.holeName, s.holeName || K.name);
    num(R.par, s.par); num(R.strokes, s.strokes);
    text(R.strokesWord, s.practice ? 'Practice' : 'Strokes');

    const close = s.putting || s.toPin < 10;
    num(R.toPin, s.toPin, close);
    const rise = s.pinRise || 0, up = rise >= 0;
    const flat = Math.abs(rise) < (s.putting ? .01 : .5);
    cls(R.rise, 'flat', flat); cls(R.rise, 'dn', !up);
    if (flat) { if (R.riseNum._q !== 'f') { R.riseNum._q = 'f'; R.riseNum.textContent = ''; } text(R.riseWord, 'Level'); }
    else { num(R.riseNum, Math.abs(rise) * (s.putting ? 100 : 1)); text(R.riseWord, (s.putting ? 'cm ' : 'm ') + (up ? 'uphill' : 'downhill')); }

    if (s.wind) {
      num(R.windSpeed, s.wind.speed, true);
      let rel = s.wind.rel % (Math.PI * 2);
      if (rel > Math.PI) rel -= Math.PI * 2; else if (rel < -Math.PI) rel += Math.PI * 2;
      style(R.windArrow, 'transform', `rotate(${rel.toFixed(2)}rad)`);
      const a = Math.abs(rel), calm = s.wind.speed < .05;
      const w = calm ? 'calm' : a < .5 ? 'help' : a > Math.PI - .5 ? 'hurt' : 'cross';
      cls(R.wind, 'calm', w === 'calm'); cls(R.wind, 'help', w === 'help'); cls(R.wind, 'hurt', w === 'hurt');
      text(R.windWord, w === 'calm' ? 'No wind' : w === 'help' ? 'Helping' : w === 'hurt' ? 'Against' : rel > 0
        ? (a < HALF_PI - .35 ? 'Helping, right' : a > HALF_PI + .35 ? 'Against, right' : 'To the right')
        : (a < HALF_PI - .35 ? 'Helping, left' : a > HALF_PI + .35 ? 'Against, left' : 'To the left'));
    }
  }

  function updateClubs(s) {
    if (s.lie) {
      const cost = s.lie.powerMul < .995;
      text(R.lieName, s.lie.label || s.lie.name);
      cls(R.lie, 'cost', cost); cls(R.lie, 'heavy', s.lie.powerMul < .8);
      text(R.lieCost, cost ? `${Math.round((s.lie.powerMul - 1) * 100)}% distance`.replace('-', '\u2212') : 'Clean');
      style(R.lieDot, 'background-color', C.colors[s.lie.name] || C.colors.fairway);
    }
    if (!s.club) return;
    cls(R.clubs, 'putting', s.putting);
    text(R.clubName, s.club.name);
    html(R.clubArt, clubIcon(s.club.id), () => ICON[clubIcon(s.club.id)]());
    num(R.clubDist, s.putting ? s.puttRange : s.club.dist);
    text(R.clubHint, s.putting ? 'Putt range' : 'Club');

    if (s.putting) {
      cls(R.lie, 'low-down', false);
      if (R.ranges._v !== s.puttRange) {
        R.ranges._v = s.puttRange;
        R.ranges.querySelectorAll('i').forEach(n => n.classList.toggle('on', +n.dataset.range === s.puttRange));
      }
      return;
    }
    let i = -1;
    for (let k = 0; k < s.clubs.length; k++) if (s.clubs[k].id === s.club.id) i = k;
    cls(R.lie, 'low-down', i === 0); // no longer club above it, so close the gap
    neighbour(R.clubUp, R.upName, R.upDist, s.clubs[i - 1]);
    neighbour(R.clubDown, R.downName, R.downDist, s.clubs[i + 1]);
  }

  function neighbour(btn, name, dist, club) {
    cls(btn, 'none', !club);
    if (!club) return;
    text(name, club.name);
    const d = club.id === 'PT' ? -1 : Math.round(club.dist);
    if (dist._d !== d) { dist._d = d; dist.textContent = d < 0 ? '' : d + ' m'; }
  }

  function updateBars(s) {
    const cl = C.classes[s.classId], sk = cl && C.skills[cl.skill], armed = s.skill && s.skill.armed && (s.phase === 'aim' || s.phase === 'meter');
    bar('stamina', s.stamina, s.staminaMax, armed && sk ? sk.stamina : 0);
    bar('mentality', s.mentality, s.mentalityMax, armed && sk ? sk.mentality : 0);
    if (cl) {
      html(R.whoBadge, cl.id, () => ICON[cl.skill] ? ICON[cl.skill]() : '');
      text(R.whoName, cl.golfer); text(R.whoRole, cl.name);
      style(root, '--tone', cl.color);
    }
    // Under 10% is where the rules start to bite (see config.swing).
    const tired = s.stamina < s.staminaMax * .1, shaky = s.mentality < s.mentalityMax * .1;
    const show = tired || shaky;
    if (R.low.hidden === show) R.low.hidden = !show;
    if (show) text(R.lowText, tired && shaky ? 'Tired and shaky' : tired ? `Tired: ${Math.round(SW.lowStaminaCap * 100)}% power at most` : 'Shaky: putting meter runs fast');
  }

  function bar(id, v, max, spend) {
    const f = clamp(v / max, 0, 1), b = R[id + 'Bar'];
    style(R[id + 'Fill'], 'transform', `scaleX(${f.toFixed(3)})`);
    const cost = Math.min(spend / max, f);
    style(R[id + 'Spend'], 'left', ((f - cost) * 100).toFixed(1) + '%');
    style(R[id + 'Spend'], 'width', (cost * 100).toFixed(1) + '%');
    num(R[id + 'Num'], v);
    cls(b, 'warn', f < .25); cls(b, 'crit', f < .1);
  }

  function updateKit(s) {
    if (s.skill) {
      const cl = C.classes[s.classId], sk = C.skills[cl ? cl.skill : 'shaper'];
      html(R.skillIco, sk.id, () => ICON[sk.id] ? ICON[sk.id]() : '');
      html(R.skillCost, sk.id, () => (sk.stamina ? `<i>${ICON.bolt()}${sk.stamina}</i>` : '') + (sk.mentality ? `<i class="men">${ICON.mind()}${sk.mentality}</i>` : ''));
      text(R.skillName, s.skill.name); text(R.skillTip, s.skill.desc);
      cls(R.skill, 'armed', s.skill.armed); cls(R.skill, 'off', !s.skill.ok && !s.skill.armed);
    }
    if (s.items) for (let i = 0; i < s.items.length; i++) {
      const it = s.items[i], n = R['item_' + it.id];
      if (!n) continue;
      num(R['count_' + it.id], it.count);
      if (it.key != null) text(R['key_' + it.id], String(it.key));
      text(R['tip_' + it.id], it.desc);
      cls(n, 'armed', it.armed); cls(n, 'off', !it.ok && !it.armed);
    }
    if (s.contact) {
      const x = s.contact.x, y = s.contact.y, n = R.contactDot;
      if (n._x !== x || n._y !== y) {
        n._x = x; n._y = y;
        n.style.transform = `translate(${x * REACH * 4.2}rem,${-y * REACH * 4.2}rem)`; // 4.2 = half of .contact
        const v = y > .12 ? 'Topspin' : y < -.12 ? 'Backspin' : '', h = x > .12 ? 'right' : x < -.12 ? 'left' : '';
        R.contactWord.textContent = v && h ? `${v === 'Topspin' ? 'Top' : 'Back'}, ${h}` : v || (h ? 'Curve ' + h : 'Centre');
        R.contact.classList.toggle('offset', !!(v || h));
      }
    }
  }

  // ---------- Minimap ----------

  // Course seen from above, turned so tee-to-pin runs straight up.
  const holeLen = Math.hypot(K.pin.x - K.tee.x, K.pin.z - K.tee.z);
  const ux = (K.pin.x - K.tee.x) / holeLen, uz = (K.pin.z - K.tee.z) / holeLen;
  const along = (x, z) => (x - K.tee.x) * ux + (z - K.tee.z) * uz;
  const across = (x, z) => -(x - K.tee.x) * uz + (z - K.tee.z) * ux;
  const MAP_W = 11.4, MAP_H = 21; // rem, must match .map in the stylesheet
  const views = { hole: null, green: null };
  const SHADE = 'rgba(9,20,30,.7)'; // soft dark edge under map markers
  let mapDirty = true, mapCtx = null;
  const drawn = { x: 0, z: 0, h: 0, lx: 0, lz: 0, d: 0, view: null, w: 0 };

  function bakeHole() {
    let lo = 0, hi = 0;
    const span = (x, z, r) => { const a = across(x, z); lo = Math.min(lo, a - r); hi = Math.max(hi, a + r); };
    K.path.forEach(p => span(p.x, p.z, p.w));
    K.bunkers.forEach(b => span(b.x, b.z, Math.max(b.rx, b.rz)));
    span(K.lake.x, K.lake.z, Math.min(K.lake.rx, K.lake.rz));
    views.hole = bake((lo + hi) / 2, -26, holeLen + 30, 1.6);
  }
  function bakeGreen() {
    if (!views.green) views.green = bake(across(K.green.x, K.green.z), holeLen - 46, holeLen + 38, 7.2);
  }

  // Colours every pixel from course.surfaceAt, then draws trees on top. Done once per view.
  function bake(mid, a0, a1, scale) {
    const h = Math.round((a1 - a0) * scale), w = Math.round(h * MAP_W / MAP_H);
    const cv = document.createElement('canvas'), g = cv.getContext('2d');
    cv.width = w; cv.height = h;
    const left = mid - w / scale / 2;
    const img = g.createImageData(w, h), px = img.data;
    const names = ['oob', 'deep', 'rough', 'fairway', 'fringe', 'tee', 'green', 'bunker', 'water'];
    const rgb = names.map(n => hex(n === 'oob' ? '#2b4122' : C.colors[n]));
    const ids = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const a = a1 - (j + .5) / scale, r = left + (i + .5) / scale;
      ids[j * w + i] = names.indexOf(K.surfaceAt(K.tee.x + a * ux - r * uz, K.tee.z + a * uz + r * ux));
    }
    const line = scale > 4 ? 2 : 1;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const o = j * w + i, id = ids[o];
      const e1 = ids[j * w + Math.min(w - 1, i + line)], e2 = ids[Math.min(h - 1, j + line) * w + i];
      const top = Math.max(id, e1, e2), edge = id !== e1 || id !== e2;
      const c = rgb[id];
      let m = 1;
      if (edge) m = top === 6 ? 1.22 : top >= 7 ? .7 : top === 5 ? 1.15 : top === 3 ? .88 : 1; // light rim on the green, shaded lip on sand and water
      else if ((id === 3 || id === 6) && Math.floor((a1 - j / scale) / (id === 3 ? 11 : 3)) & 1) m = 1.07; // mown stripes
      else if (id < 3) m = .96 + ((i * 7919 + j * 104729) % 97) / 97 * .08; // a little grain in the rough
      px[o * 4] = c[0] * m; px[o * 4 + 1] = c[1] * m; px[o * 4 + 2] = c[2] * m; px[o * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);

    const v = { cv, left, top: a1, wide: w / scale, tall: h / scale };
    const dot = (x, y, r, c) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = c; g.fill(); };
    K.trees.forEach(t => {
      const x = (across(t.x, t.z) - left) * scale, y = (a1 - along(t.x, t.z)) * scale, r = t.canopyR * scale;
      dot(x + r * .3, y + r * .4, r * 1.05, 'rgba(10,22,14,.45)');
      dot(x, y, r, t.kind === 'sakura' ? '#c9909f' : t.kind === 'pine' ? '#26402b' : '#35552a');
      dot(x - r * .22, y - r * .25, r * .58, t.kind === 'sakura' ? C.colors.pink : t.kind === 'pine' ? '#38593a' : '#4d7439');
    });
    return v;
  }

  const hex = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));

  function updateMap(s) {
    if (!s.ball) return;
    // Only swap views between shots, so the map never jumps mid-flight.
    if (s.phase === 'aim' || s.phase === 'meter' || !drawn.view) drawn.view = (s.putting || s.toPin < 34) ? 'green' : 'hole';
    if (drawn.view === 'green' && !views.green) bakeGreen();
    const L = s.landing, lx = L ? L.x : 0, lz = L ? L.z : 0, reach = s.putting ? Math.min(s.puttRange, s.toPin * 1.4) : s.club ? s.club.dist : 0;
    const aiming = s.phase === 'aim' || s.phase === 'meter' || s.phase === 'busy';
    const q = drawn, tiny = drawn.view === 'green' ? .02 : .15;
    if (!mapDirty && q.shown === q.view && q.aiming === aiming && Math.abs(q.x - s.ball.x) < tiny && Math.abs(q.z - s.ball.z) < tiny &&
        q.h === s.heading && q.d === reach && q.has === !!L && Math.abs(q.lx - lx) < tiny && Math.abs(q.lz - lz) < tiny) return;
    mapDirty = false;
    q.shown = q.view; q.aiming = aiming; q.x = s.ball.x; q.z = s.ball.z; q.h = s.heading; q.d = reach; q.has = !!L; q.lx = lx; q.lz = lz;

    const cv = R.mapCanvas, dpr = window.devicePixelRatio || 1, rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const w = Math.round(MAP_W * rem * dpr), h = Math.round(MAP_H * rem * dpr), u = rem * dpr;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; mapCtx = null; }
    const g = mapCtx || (mapCtx = cv.getContext('2d')), v = views[drawn.view], k = w / v.wide;
    const X = (x, z) => (across(x, z) - v.left) * k, Y = (x, z) => (v.top - along(x, z)) * k;

    g.imageSmoothingQuality = 'high';
    g.drawImage(v.cv, 0, 0, w, h);
    g.lineCap = g.lineJoin = 'round';

    const m = u * .75; // keeps the ball on the map when it is far offline
    const bx = clamp(X(s.ball.x, s.ball.z), m, w - m), by = clamp(Y(s.ball.x, s.ball.z), m, h - m);

    if (aiming) {
      const ex = L ? lx : s.ball.x + Math.sin(s.heading) * reach, ez = L ? lz : s.ball.z - Math.cos(s.heading) * reach;
      const tx = X(ex, ez), ty = Y(ex, ez);
      g.beginPath(); g.moveTo(bx, by); g.lineTo(tx, ty);
      g.strokeStyle = SHADE; g.lineWidth = u * .34; g.stroke();
      g.strokeStyle = '#fff'; g.lineWidth = u * .13; g.stroke();
      ring(g, tx, ty, u * .66, u * .4, SHADE); ring(g, tx, ty, u * .66, u * .18, CYAN);
      g.beginPath(); g.arc(tx, ty, u * .14, 0, 7); g.fillStyle = CYAN; g.fill();
    }

    // Pin
    const px = X(K.pin.x, K.pin.z), py = Y(K.pin.x, K.pin.z), f = u * .9;
    g.beginPath(); g.moveTo(px, py); g.lineTo(px, py - f * 1.9);
    g.strokeStyle = SHADE; g.lineWidth = u * .36; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = u * .14; g.stroke();
    g.beginPath(); g.moveTo(px, py - f * 1.95); g.lineTo(px + f * 1.25, py - f * 1.45); g.lineTo(px, py - f * .95); g.closePath();
    g.strokeStyle = SHADE; g.lineWidth = u * .22; g.stroke(); g.fillStyle = RED; g.fill();

    // Ball
    ring(g, bx, by, u * .42, u * .34, SHADE);
    g.beginPath(); g.arc(bx, by, u * .4, 0, 7); g.fillStyle = '#fff'; g.fill();
  }

  function ring(g, x, y, r, w, c) { g.beginPath(); g.arc(x, y, r, 0, 7); g.strokeStyle = c; g.lineWidth = w; g.stroke(); }

  // ---------- Tuning panel ----------

  let tuneDefaults = null, tune = {};
  const tidy = v => Math.round(v * 100) / 100;

  function setupTuning() {
    tuneDefaults = Object.assign({ cinema: 1 }, C.tune);
    TUNING.forEach(t => {
      const n = R['ti_' + t.k];
      if (t.toggle) return setTune(t.k, tuneDefaults[t.k]);
      n.addEventListener('input', () => { setTune(t.k, tidy(+n.value)); call('onTune', t.k, tune[t.k]); });
      ['pointerup', 'change'].forEach(e => n.addEventListener(e, () => n.blur())); // arrow keys belong to the game
      setTune(t.k, C.tune[t.k]);
    });
  }

  function setTune(k, v) {
    if (tune[k] === v) return;
    tune[k] = v;
    const t = TUNING.find(x => x.k === k), n = R['ti_' + k];
    if (t.toggle) { cls(n, 'on', v); R['tv_' + k].textContent = v ? 'On' : 'Off'; return; }
    if (+n.value !== v) n.value = v;
    n.style.setProperty('--p', (v - t.min) / (t.max - t.min));
    R['tv_' + k].textContent = t.percent ? Math.round(v * 100) + '%' : v.toFixed(2) + '\u00d7';
  }
  function syncTune(src) { for (let i = 0; i < TUNING.length; i++) { const k = TUNING[i].k; if (src[k] != null) setTune(k, src[k]); } }

  function resetTune() { TUNING.filter(t => t.k !== 'volume').forEach(t => { setTune(t.k, tuneDefaults[t.k]); call('onTune', t.k, tuneDefaults[t.k]); }); }

  function copyTune() {
    // Written so it can be pasted straight over the `tune` line in config.js.
    const str = 'tune: { ' + TUNING.map(t => `${t.k}: ${tune[t.k]}`).join(', ') + ' },';
    const say = ok => {
      R.copy.textContent = ok ? 'Copied!' : 'Copy failed';
      clearTimeout(copyTune.t);
      copyTune.t = setTimeout(() => { R.copy.textContent = 'Copy settings'; }, 1400);
    };
    const old = () => {
      const a = document.createElement('textarea');
      a.value = str; a.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(a); a.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { /* reported by say() */ }
      a.remove(); say(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(str).then(() => say(true), old);
    else old();
  }

  function toggleTuning(on) {
    const show = typeof on === 'boolean' ? on : R.tuning.hidden;
    R.tuning.hidden = !show;
    return show;
  }

  return { init, showTitle, showHud, update, flash, showResult, toggleTuning, cinema };
})();
