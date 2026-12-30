# BikkieGolf

MMORPG Golf Game prototype and proof of concept - inspired by Winning Putt: Golf Online

![Choosing a golfer at Blossom Bay](docs/golfers.jpg)

This is a playable one-hole prototype that runs in a browser. It was built to answer one question first: does the swing feel good?

## Play

1. Download this repository (Code > Download ZIP) and unzip it.
2. Double-click `prototype/index.html`. Microsoft Edge or Chrome on a PC with a graphics card works best.

You need to be online, because the 3D library and fonts load from the web. Nothing is installed.

To watch the computer play, add `#watch` to the end of the address.

Hover over a card to meet each golfer, and drag to turn them round.

## The swing

![Hana on the first tee](docs/tee.jpg)

Three clicks, or three presses of Space:

1. **Start** the meter.
2. **Set the power** as it rises.
3. **Stop on the gold line** as it comes back. Early hooks left, late slices right.

A PERFECT full shot earns a slow-motion cutscene. Click to skip it, or turn it off in the tuning panel.

![The finish of a perfect drive](docs/perfect-shot.jpg)

| Key | Does |
|---|---|
| Space or click | Swing |
| A / D, arrows or right-drag | Aim (hold Shift for fine aim) |
| W / S or mouse wheel | Change club, or putt range |
| Q | Class skill |
| 1, 2, 3 | Snack and drinks |
| V (hold) | Look at the pin |
| R | Hit it again (turns the round into practice) |
| T | Tuning: meter speed, sweet spot, wind, jiggle, volume, cutscene |
| M | Sound on or off |
| Esc | Cancel the swing. Twice while aiming: leave the round |

## Golfers

| Golfer | Class | Skill |
|---|---|---|
| Kaito | Power: huge distance, small sweet spot | Overdrive: +12% distance |
| Hana | Balanced: good at everything | Shaper: more curve and spin |
| Mika | Accuracy: shorter, very forgiving | Laser: low, straight, cuts through wind |

## For developers

Plain JavaScript and Three.js with no build step. Every model, texture and sound is made in code.

- `prototype/CONTRACT.md`: how the parts fit together
- `prototype/ART.md`: the style guide
- `prototype/js/config.js`: every rule and number worth tuning
- `tools/serve.ps1`: small local server, needed for the pages below
- `prototype/tests/index.html`: automatic checks
- `prototype/tests/perf.html`: frame rate at 1920x1080
