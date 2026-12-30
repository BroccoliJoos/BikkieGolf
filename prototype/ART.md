# Art direction

**Target: a grown-up, semi-realistic anime golf MMO.** Think of a late-2010s Korean online game: natural landscape,
tall adult characters with refined, slightly idealised faces, real fabric and hair, and flashy energy effects only at the
moment of the shot. If it looks like a mobile party game or a children's cartoon, it is wrong.

Winning Putt is the reference for mood and finish. Do not copy its characters, logo, courses, layouts or icons.

## No longer wanted

- Ink outlines, flat cel bands, bubble lettering, thick white borders, starbursts, comic "pow" shapes.
- Big heads, dot or saucer eyes, tube limbs, mitten hands.
- Cookie-shaped anything, crumb trails, rubber duck, beach shack, novelty balloons, Hawaiian shirts, Australian slang.
  The **Bikkie** stays as one snack in the item bar with a short eating animation, and that is all.

## Light and materials (shared, so characters and course match)

- Physically based materials (`MeshStandardMaterial` / `MeshPhysicalMaterial`), or custom shaders that match them.
- `renderer.toneMapping = ACESFilmicToneMapping`, exposure 1.0, sRGB output. `scene.environment` = PMREM of our own sky.
- Sun: directional, warm `#fff1dc`, intensity about 3.0, low enough for long soft shadows. Sky fill: hemisphere, about 0.6.
- Clear, sunny late morning: blue sky, bright turf, light haze that turns distant hills blue-grey. The world module owns all of this.
- Skin: soft warm falloff at the shadow edge (wrap or a gentle ramp), faint sheen. A subtle anime ramp is good, hard bands are not.

## Golfers: adults, about 7.5 heads tall

| Class | Golfer | Look |
|---|---|---|
| Power | **Kaito**, man, about 30 | Tall, broad shoulders, athletic. Short dark swept hair, light stubble. Fitted charcoal polo with a red shoulder panel, black tailored trousers, white glove, black and white golf shoes |
| Balanced | **Hana**, woman, about 25 | Athletic, natural figure. Shoulder-length chestnut hair with layers and a light fringe. Fitted white and navy polo, navy pleated golf skort with shorts underneath, white glove, white shoes |
| Accuracy | **Mika**, woman, about 28 | Tall and slim, composed. Long deep-blue hair in a low ponytail, slim glasses. Sleeveless light-blue zip golf top with collar, white slim trousers, white glove, blue and white shoes |

- Faces: anime-influenced but believable. Eyes a little larger than life with iris, lashes and highlights; defined nose, lips, brows and jaw.
- Hair: big smooth sheets of strands that follow the style, a few loose hairs on top. Never rows of separate strips.
- Skin and white cloth stay neutral: the grass must not tint them green.
- Arms never pass through the body or each other. `DEV.clip()` in `dev/golfer.html` measures it for every club.
- Clothes: collars, plackets, buttons, seams, cuffs, belts, hems and folds. Things a real golf brand would sell.
- **Motion physics** on hair, cloth, ponytails, skirts, and soft tissue on every body, men included. Weighty, natural and damped:
  it follows the swing and settles. Noticeable, never the point of the shot. The slider still goes to 0 = rigid.
- Clearly adults, sporty clothes, neutral camera framing. Never sexualised.

## Course: Blossom Bay

- Natural greens with colour variation, mowing stripes that are subtle, real grass texture close up, soft bunker sand with raked lines and lips.
- Trees with trunks, branches and leafy clumps: tall pines, broadleaf trees and a few cherry trees in blossom. Shrubs, rocks, wild grass at the edges.
- Realistic water with sky reflection, sun glints and depth colour. Layered hazy mountains, soft volumetric-looking clouds.
- Believable golf furniture: white tee markers, simple stone or timber hole sign, cart path, yardage stakes, a distant clubhouse.

## Shot effects

- Ball streak: thin bright core with soft wisps, like light through mist. Normal = white, snack or skill = blue-white and stronger,
  perfect = brilliant cyan-white with curling energy filaments and small sparks.
- Impact: quick flash, a thin ground ring, realistic turf and grass or sand spray. No cartoon shapes.

## Interface

- Slim dark navy glass panels (`#0e1f2e` at about 80%), 1px lighter edges, square-ish 4px corners, small neat type, thin accent lines.
- Accent cyan for information, green for good, gold for perfect and prices, red for bad.
- Font: Barlow / Barlow Condensed from Google Fonts. Shot calls: clean condensed italics with a soft glow, smaller than before.
- Keep every control, shortcut, size rule and fix that exists now. This is a restyle, not a redesign of how it plays.
