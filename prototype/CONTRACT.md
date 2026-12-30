# Module contract

One-hole browser prototype. It exists to answer one question: **does the swing feel good?**

## Ground rules

- Runs by double-clicking `index.html` in Edge. So: classic scripts only, no ES modules, no `fetch`, no build step, no npm.
- Three.js r160 is a global `THREE`, loaded from the CDN in `index.html`. No other libraries, no image or sound files.
- Everything hangs off `window.WP`. Each file is an IIFE that sets one property.
- Read numbers from `WP.config` and geometry from `WP.course`. Do not copy them.
- Edit only the files you own. If you need a change elsewhere, say so in your report.
- Plain, readable code. Comments only where the reason isn't obvious.
- Must hold 60 fps at 1080p on an RTX 2070. Avoid allocating objects every frame.

## Conventions

- Metres, seconds, y up. Heading in radians: `0` faces -z, positive turns right (+x).
  Direction = `(sin h, 0, -cos h)`.
- The look is defined in `ART.md`. Shared colours come from `WP.config.colors`.
- Every character is clearly an adult, in sporty golf clothes, never sexualised.

## Files and owners

| File | Owner | Property |
|---|---|---|
| `js/config.js`, `js/course.js`, `js/swing.js`, `js/game.js`, `index.html` | lead | `WP.config`, `WP.course`, `WP.swing`, `WP.game` |
| `js/physics.js`, `tests/physics.test.js` | physics | `WP.physics` |
| `js/world.js`, `dev/world.html` | world | `WP.world` |
| `js/golfer.js`, `dev/golfer.html` | golfer | `WP.golfer` |
| `js/ui.js`, `css/style.css`, `dev/ui.html` | ui | `WP.ui` |
| `js/audio.js`, `dev/audio.html` | audio | `WP.audio` |

---

## WP.physics (no THREE, no DOM)

```js
// Turns a player's shot into launch conditions.
buildLaunch({
  start: {x, z}, heading, clubId,
  power,          // 0..1
  impact,         // -1..1 timing error. Negative = hook left, positive = slice right, 0 = perfect
  contact: {x, y},// -1..1 chosen strike point. x>0 curves right, x<0 left. y>0 topspin, y<0 extra backspin
  carryMul, curveMul, spinMul, spreadMul, launchMul, windMul, // all default 1, already combined
  surface,        // lie name, looked up in config.surfaces
  puttRange,      // metres, putter only
  seed            // integer. Same inputs + same seed = same result, always
}) -> launch      // opaque; pass to simulate

simulate(launch, {wind: {x, z}}) -> {
  points,         // [{t,x,y,z}] every 1/60 s from launch to rest. y is the ball's centre
  events,         // [{t,type,x,y,z,surface,speed}] in time order
                  // type: 'bounce' | 'land' (first bounce) | 'roll' | 'tree' | 'sand' | 'splash' | 'lip' | 'cup' | 'oob' | 'pin'
  end: {x, y, z, surface, holed, water, oob, lastDry: {x, z}}, // lastDry = last in-bounds dry point
  carry, total, apex, duration
}

shoot(shot, env) -> simulate(buildLaunch(shot), env)

// Perfect strike, no wind, no spread. Used for the aim guide.
preview(shot) -> same shape as simulate
```

`club.carry` in config is the truth: solve launch speed so a full, perfect, windless shot on flat ground carries that far
(`carry * power * carryMul * surface.powerMul`, times `offTeeMul` if the club has one and the lie isn't `tee`).

Targets, Balanced, flat ground unless stated:

| Case | Expected |
|---|---|
| Driver, full | carry 215 ±2 m, total 226–242 m on fairway, apex 22–38 m |
| Pitch wedge onto green | carry 96 ±2 m, stops within 6 m of landing |
| Any club, half power | carry 50% ±3% |
| Driver, 5 m/s headwind / tailwind | loses 12–24 m / gains 7–18 m carry |
| Driver, 5 m/s crosswind | drifts 9–20 m downwind |
| `impact` ±1 with driver | ends 35–60 m offline, and 15–25% shorter |
| `contact.x` ±1 with driver | curves 12–25 m |
| Putt, full power at range R on flat green | rolls R ±4% |
| Holing | drops when the ball's path crosses the cup below about 1.7 m/s, lips out above that |

Trees: trunk = cylinder, canopy = soft ellipsoid that slows and deflects. A ball must always come to rest (hard cap 40 s).

## WP.swing (no THREE, no DOM)

`WP.swing.create(opts)` returns a meter with `.pos`, `.stage` (`'idle'|'power'|'return'|'done'`), `.power`, `.click()`, `.update(dt)`.

## WP.world

```js
init(canvas) -> {scene, camera, renderer}  // builds the whole hole from WP.course. The camera is driven by game.js
update(dt, time)                           // water, flag, trees, particles, clouds
render()
resize(w, h)
setWind({x, z})                            // flag and foliage follow it
setBall(x, y, z, visible)                  // ball centre. Draw it bigger with distance so it is always visible
setAim(points|null, landing|null)          // points: [{x,y,z}] dotted arc. landing: {x,y,z,r} ring laid on the terrain
setPuttGrid(on, {x, z}, {x, z})            // slope grid between ball and pin, with dots drifting downhill
trail(kind)                                // 'none' | 'normal' | 'boost' | 'perfect'. Streak behind the ball; setting restarts it
burst(type, {x,y,z}, opts)                 // 'grass' 'sand' 'splash' 'leaves' 'crumbs' 'confetti' 'impact' 'perfect'
setFlag(raised)                            // true lifts the flag out for putting
```

## WP.golfer

```js
create(classId) -> {
  group,                 // THREE.Group. Origin = the ball's spot on the ground, local -z = target line.
                         // Right-handed: stands at local x of about -0.85, facing +x
  headPos(target),       // writes the head's world position into a THREE.Vector3
  clubHeadPos(target),   // same for the club head
  setPose(name, v),      // 'address' v ignored | 'backswing' 0..1 | 'downswing' 0..1 (1 = contact) | 'follow' 0..1
  play(name, onDone),    // one-shots: 'eat' (bikkie), 'drink', 'celebrate', 'sad'. Then back to address
                         // 'show' = standing at ease for the golfer select. Lasts until the next setPose or play
  watch(point),          // world position the golfer looks at during 'show'
  footing,               // where the golfer stands, in the group's own space
  setClub(clubId),       // driver/wood, iron, wedge, putter shapes. Putter uses a small pendulum stroke
  setPutting(on),
  setJiggle(v),          // 0..1. 0 = completely rigid
  update(dt, wind),      // springs, blinking, breathing
  dispose()
}
```

`'eat'` lasts about 1.1 s with two bites. It calls `opts.onBite(worldPos)` if `create(classId, {onBite})` was given.

## WP.audio

```js
init()               // call from a user gesture. Everything is synthesised with WebAudio
play(name, opts)     // 'click' 'meterStart' 'powerSet' 'hit' 'perfect' 'putt' 'whoosh' 'bounce' 'sand' 'splash' 'tree' 'cup'
                     // 'lip' 'crunch' 'gulp' 'cheer' 'aww' 'skill' 'ui'. opts: {volume 0..1, power 0..1, pitch}
ambience(on)         // birds, light breeze
wind(speed)          // breeze loudness follows wind speed
setVolume(0..1)
```

Every call must be safe before `init()` and if WebAudio is missing.

## WP.ui (DOM only, no THREE)

```js
init(rootEl, handlers)
  // handlers: onStart(classId), onSwing(), onAim(dir), onClub(dir), onItem(id), onSkill(), onContact(x, y),
  //           onViewPin(on), onRehit(), onRestart(), onChangeClass(), onTune(key, value), onHover(),
  //           onPick(classId) when a golfer is highlighted on the title, onSpin(pixels) when the title is dragged sideways
showTitle(best)       // class picker. best = {power, balanced, accuracy} lowest strokes, or null for each
showHud()
update(state)         // every frame; touch the DOM only when something changed
flash(text, kind)     // big shot call-out. kind: 'perfect' 'nice' 'ok' 'bad' 'info' 'snack'
cinema(on)            // cutscene mode: hide the HUD, slide in letterbox bars, show a small "Click to skip"
showResult({strokes, par, term, isBest, stats: {longest, perfects, putts}, classId})
```

`state` passed to `update`:

```js
{
  phase,                              // 'aim' | 'meter' | 'flight' | 'settled' | 'holed' | 'busy'
  classId, strokes, par, holeName,
  toPin, pinRise,                     // metres. pinRise > 0 = pin is uphill
  lie: {name, label, powerMul},
  wind: {speed, rel},                 // rel: 0 = helping, PI/2 = blowing left-to-right, PI = into your face
  club: {id, name, dist}, clubs: [{id, name, dist}],
  putting, puttRange,
  stamina, staminaMax, mentality, mentalityMax,
  skill: {name, desc, armed, ok},     // ok = can afford it
  items: [{id, name, desc, count, armed, ok, key}],
  contact: {x, y},
  meter: {stage, pos, power, sweet, nice, cap, target}, // target = suggested power 0..1 or null. cap = max power
  ball: {x, z}, heading, landing,     // landing: {x, z} or null
  flight: {dist, height} | null,
  tune                                // WP.config.tune
}
```

Keys are handled by game.js, not the UI. Labels to show: Space/Click swing · A/D aim · W/S club · Q skill · 1 2 3 items ·
V look at pin · R re-hit · T tuning. The UI must not swallow Space or let buttons keep focus.
