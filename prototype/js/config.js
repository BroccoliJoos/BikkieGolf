// Shared rules and tuning numbers. Every other module reads from here.
window.WP = window.WP || {};

WP.config = {
  title: 'Bikkie Golf',

  // Multipliers are relative to Balanced.
  classes: {
    power: {
      id: 'power', name: 'Power', golfer: 'Kaito',
      blurb: 'Huge distance. Fast meter, small sweet spot.',
      carryMul: 1.12, meterSpeed: 1.18, sweetMul: 0.78, spreadMul: 1.5, curveMul: 1.0,
      stamina: 120, mentality: 80, skill: 'overdrive', color: '#e0604c',
      bars: { power: 5, accuracy: 2, control: 3 }
    },
    balanced: {
      id: 'balanced', name: 'Balanced', golfer: 'Hana',
      blurb: 'Good at everything. Shapes shots best.',
      carryMul: 1.0, meterSpeed: 1.0, sweetMul: 1.0, spreadMul: 1.0, curveMul: 1.25,
      stamina: 100, mentality: 100, skill: 'shaper', color: '#e9b44c',
      bars: { power: 3, accuracy: 3, control: 5 }
    },
    accuracy: {
      id: 'accuracy', name: 'Accuracy', golfer: 'Mika',
      blurb: 'Shorter, but lands it where it is aimed.',
      carryMul: 0.92, meterSpeed: 0.86, sweetMul: 1.35, spreadMul: 0.55, curveMul: 0.9,
      stamina: 80, mentality: 120, skill: 'laser', color: '#4aa8d8',
      bars: { power: 2, accuracy: 5, control: 4 }
    }
  },

  skills: {
    overdrive: { id: 'overdrive', name: 'Overdrive', desc: '+12% distance, faster meter', stamina: 38, mentality: 0,
      carryMul: 1.12, meterSpeed: 1.15 },
    shaper: { id: 'shaper', name: 'Shaper', desc: 'Doubles curve, adds spin', stamina: 18, mentality: 18,
      curveMul: 2.0, spinMul: 1.6 },
    laser: { id: 'laser', name: 'Laser', desc: 'Low, straight, cuts through wind', stamina: 0, mentality: 38,
      windMul: 0.35, spreadMul: 0.2, launchMul: 0.75 }
  },

  // carry = metres in the air for Balanced, full power, flat ground, no wind.
  // launch = degrees above horizontal. spin = backspin in rpm.
  clubs: [
    { id: 'DR', name: 'Driver',      carry: 215, launch: 12.5, spin: 2700, offTeeMul: 0.92 },
    { id: '3W', name: '3 Wood',      carry: 192, launch: 14,   spin: 3500 },
    { id: '4I', name: '4 Iron',      carry: 168, launch: 16,   spin: 4600 },
    { id: '6I', name: '6 Iron',      carry: 146, launch: 18.5, spin: 5900 },
    { id: '8I', name: '8 Iron',      carry: 122, launch: 22,   spin: 7400 },
    { id: 'PW', name: 'Pitch Wedge', carry: 96,  launch: 28,   spin: 8800 },
    { id: 'SW', name: 'Sand Wedge',  carry: 62,  launch: 38,   spin: 9500 },
    { id: 'PT', name: 'Putter',      carry: 0,   launch: 0,    spin: 0, putter: true }
  ],
  puttRanges: [4, 8, 15, 30], // metres at full power on flat green

  // One snack per shot, one drink per hole.
  items: {
    bikkie:  { id: 'bikkie',  name: 'Bikkie',  kind: 'snack', count: 2, desc: '+15% distance next shot', carryMul: 1.15 },
    coffee:  { id: 'coffee',  name: 'Coffee',  kind: 'drink', count: 1, desc: '+60 mentality', mentality: 60 },
    sports:  { id: 'sports',  name: 'Sports Drink', kind: 'drink', count: 1, desc: '+60 stamina', stamina: 60 }
  },

  // Meter position: 0 = impact line, 1 = full power. It runs 0 -> 1 -> back down to `end`.
  swing: {
    riseTime: 1.05,      // seconds from 0 to 1 at meterSpeed 1
    returnTime: 0.85,    // seconds from 1 back to 0 at meterSpeed 1
    end: -0.14,          // past this without a click = missed
    sweet: 0.028,        // half-width of the PERFECT zone
    nice: 0.065,         // half-width of the NICE zone
    lowStaminaCap: 0.9,  // max power when stamina is under 10%
    lowMentalityPutt: 1.6, // putting meter speed when mentality is under 10%
    staminaPerShot: 14, mentalityPerShot: 9, mentalityPerPutt: 5
  },

  // powerMul / spreadMul / spinMul apply to a shot played FROM the surface.
  // bounce = vertical restitution, keep = horizontal speed kept per bounce,
  // roll = rolling deceleration in m/s^2.
  surfaces: {
    tee:     { label: 'Tee',       powerMul: 1.0,  spreadMul: 1.0, spinMul: 1.0,  bounce: 0.36, keep: 0.68, roll: 2.6 },
    fairway: { label: 'Fairway',   powerMul: 1.0,  spreadMul: 1.0, spinMul: 1.0,  bounce: 0.36, keep: 0.68, roll: 2.6 },
    fringe:  { label: 'Fringe',    powerMul: 1.0,  spreadMul: 1.0, spinMul: 1.0,  bounce: 0.30, keep: 0.62, roll: 1.5 },
    green:   { label: 'Green',     powerMul: 1.0,  spreadMul: 1.0, spinMul: 1.0,  bounce: 0.26, keep: 0.58, roll: 0.65 },
    rough:   { label: 'Rough',     powerMul: 0.88, spreadMul: 1.5, spinMul: 0.6,  bounce: 0.26, keep: 0.5,  roll: 5.5 },
    deep:    { label: 'Deep rough', powerMul: 0.72, spreadMul: 2.1, spinMul: 0.4, bounce: 0.18, keep: 0.38, roll: 9 },
    bunker:  { label: 'Bunker',    powerMul: 0.62, spreadMul: 1.8, spinMul: 0.7,  bounce: 0.04, keep: 0.22, roll: 14 },
    water:   { label: 'Water',     powerMul: 0,    spreadMul: 1,   spinMul: 0,    bounce: 0,    keep: 0,    roll: 99 },
    oob:     { label: 'Out of bounds', powerMul: 0, spreadMul: 1,  spinMul: 0,    bounce: 0.2,  keep: 0.4,  roll: 9 }
  },

  wind: { min: 1, max: 7 }, // m/s

  // Live tuning, changed by the tuning panel.
  tune: { meterSpeed: 1, sweet: 1, wind: 1, jiggle: 0.6, volume: 0.7, cinema: 1 },

  colors: {
    skyTop: '#4f8fcb', skyBottom: '#d5e4ea', fairway: '#769c4a', green: '#86ad58', fringe: '#6c9445',
    rough: '#4f7534', deep: '#3d5b2b', tee: '#7ba350', bunker: '#e2d2ae', water: '#2c6a86',
    coral: '#e0604c', yellow: '#f2c14e', lime: '#8fce52', cyan: '#5cc8ee', ink: '#0e1f2e', white: '#ffffff', pink: '#eab6c6'
  }
};
