# The OpenAgents Mark

**Date:** 2026-12-07
**Decision:** The mark is the power symbol, unchanged from the one that already ships. It isn't a circle or a torus.
**Generator:** `scripts/generate-mark.mjs`
**Generated set:** [`mark/`](mark/)

![The OpenAgents mark](mark/openagents-mark-128.svg)

The mark is a ring open at the top with a vertical bar through the gap. Both strokes have the same width and round caps. This document fixes every dimension, so the mark is generated and never redrawn.

## 1. Geometry

All values are in units of a **64-unit square**. The origin is the top left. `y` grows downward. To draw at size `S`, multiply every value by `S / 64`.

### 1.1 Defined values

| Name | Value | Meaning |
|---|---:|---|
| `box` | 64 | Side of the square the mark is drawn in |
| `cx` | 32 | Horizontal centre of the ring and the bar |
| `ringRadius` | 18 | Radius of the ring, measured to the centre of its stroke |
| `stroke` | 5 | Stroke width of the ring and the bar |
| caps | round | Both ends of the ring and both ends of the bar |
| `gapHalfWidth` | 10 | Half the straight-line distance between the ring's two ends |
| `gapY` | 18 | Height of the ring's two ends |
| `barTop` | 10 | Top of the bar, measured to the centre of its cap |
| `barBottom` | 32 | Bottom of the bar, measured to the centre of its cap |
| `tileRadius` | 14 | Corner radius of the tile |
| tile fill | `#000000` | |
| ink | `#FFFFFF` | |

### 1.2 Derived values

| Name | Formula | Value |
|---|---|---:|
| Ring centre `cy` | `gapY + √(ringRadius² − gapHalfWidth²)` = `18 + √224` | 32.96663 |
| Gap half-angle | `asin(gapHalfWidth / ringRadius)` | 33.749° |
| Gap angle | twice that | 67.498° |
| Ring sweep | `360° −` gap angle | 292.502° |
| Ring ends | `(cx ∓ gapHalfWidth, gapY)` | (22, 18) and (42, 18) |
| Bar length | `barBottom − barTop` | 22 |
| Bar bottom to ring centre | `cy − barBottom` | 0.96663 |
| Outer ring radius | `ringRadius + stroke / 2` | 20.5 |
| Inner ring radius | `ringRadius − stroke / 2` | 15.5 |
| Cap radius | `stroke / 2` | 2.5 |
| Ink bounds | left, top, right, bottom | 11.5, 7.5, 52.5, 53.46663 |
| Ink size | width × height | 41 × 45.96663 |
| Clear space inside the tile | left and right, top, bottom | 11.5, 7.5, 10.53337 |

### 1.3 Ratios

These hold at every size.

| Ratio | Value |
|---|---:|
| `stroke / ringRadius` | 5 / 18 = 0.2778 |
| `ringRadius / box` | 18 / 64 = 0.28125 |
| `stroke / box` | 5 / 64 = 0.078125 |
| `gapHalfWidth / ringRadius` | 10 / 18 = 0.5556 |
| `barLength / ringRadius` | 22 / 18 = 1.2222 |
| `tileRadius / box` | 14 / 64 = 0.21875 |

### 1.4 Construction

1. Draw a 64 by 64 square.
2. Mark the ring centre at (32, 32.96663).
3. Draw a circle of radius 18 around it.
4. Remove the arc at the top between (22, 18) and (42, 18). 292.502° of the circle remains.
5. Draw a vertical line from (32, 10) to (32, 32).
6. Stroke both at width 5 with round caps.

### 1.5 Canonical paths

Stroked form. This is the source drawing, and it is byte-for-byte what `apps/web/public/favicon.svg` and `OpenAgentsMark` already contain.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#000000"/>
  <path d="M22 18a18 18 0 1 0 20 0" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"/>
  <path d="M32 10v22" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"/>
</svg>
```

Outlined form: the same shapes as one filled path, for formats without strokes.

```
M20.611 15.921A20.5 20.5 0 1 0 43.389 15.921A2.5 2.5 0 0 0 40.611 20.079A15.5 15.5 0 1 1 23.389 20.079A2.5 2.5 0 0 0 20.611 15.921Z
M29.5 10A2.5 2.5 0 0 1 34.5 10V32A2.5 2.5 0 0 1 29.5 32Z
```

## 2. Variants

| Variant | What it is | Use |
|---|---|---|
| **Tile** | White symbol on the black rounded square | App icons, favicon, avatars, social images |
| **Glyph** | The symbol alone, in `currentColor` | In-product chrome, headers, email, print |
| **Glyph, outlined** | The glyph as filled paths | Icon fonts, native vector formats, cutting, embossing |
| **Full bleed** | The tile with corner radius 0 | Platforms that apply their own mask: iOS, Android adaptive, macOS |
| **Icon weight** | The glyph with a stroke that renders at 1.5 px | Inline at 14, 16 or 20 px beside the icon set |

**Platform masks.** For iOS and macOS, export full bleed and let the system round it. For Android adaptive icons, place the glyph in the centre of the 108 dp foreground scaled so the 64-unit box maps to the 72 dp safe zone, on a `#000000` background layer. The monochrome layer is the glyph alone.

## 3. Generate it

```sh
# The standard set, into docs/design/mark
node scripts/generate-mark.mjs --all docs/design/mark

# One file
node scripts/generate-mark.mjs --variant tile --size 512 --out mark-512.svg
node scripts/generate-mark.mjs --variant glyph --color "#F5F5F7" --size 20
node scripts/generate-mark.mjs --variant glyph --outline
node scripts/generate-mark.mjs --variant tile --tile-radius 0 --size 1024   # full bleed

# The numbers in this document, as JSON
node scripts/generate-mark.mjs --spec
```

| Flag | Default | Meaning |
|---|---|---|
| `--variant` | `glyph` | `glyph` or `tile` |
| `--size` | 64 | Rendered width and height in px |
| `--color` | `currentColor` (glyph), `#FFFFFF` (tile) | Ink colour |
| `--background` | `#000000` | Tile fill |
| `--outline` | off | Filled paths instead of strokes |
| `--stroke` | 5 | Stroke width in 64-unit space. Only for the icon weight. |
| `--tile-radius` | 14 | Corner radius in 64-unit space |
| `--title` | none | Accessible name. Without it the SVG is decorative. |
| `--out` | stdout | Output file |

From code:

```js
import { MARK, DERIVED, markSvg, strokePaths, outlinePaths, strokeForPx } from "./scripts/generate-mark.mjs"

markSvg({ variant: "tile", size: 180 })
markSvg({ size: 16, stroke: strokeForPx(1.5, 16) })   // icon weight at 16 px
```

The script has no dependencies and writes SVG. For PNG, `.icns` or `.ico`, rasterise the SVG at the target size with the build's existing image tool. Rasterise from the SVG at each size. Don't scale a PNG.

## 4. Sizes

| Use | Size | Variant |
|---|---|---|
| Favicon | 16, 32, 48 | Tile |
| Apple touch icon | 180 | Full bleed |
| Web manifest | 192, 512 | Tile |
| macOS and iOS app icon | 1024 | Full bleed |
| Windows `.ico` | 16, 32, 48, 256 | Tile |
| In-product, beside text | 14, 16, 20 | Icon weight |
| In-product, standalone | 22 to 32 | Glyph |
| Website hero | 64 to 128 | Glyph or tile |

- **Minimum size:** 14 px for the glyph, 16 px for the tile.
- **Icon weight.** At 14 to 20 px the standard stroke renders at 1.1 to 1.6 px. Use `strokeForPx(1.5, size)` so the mark matches the 1.5 px icon set. Above 24 px, always use the standard stroke of 5.

## 5. Usage rules

- **Colour.** White (`#FFFFFF`) or `--oa-ink-primary` on black. The glyph may take any ink token. It never takes a semantic colour, a gradient or a texture.
- **Clear space.** Keep at least one stroke width (5 units, 7.8% of the box) clear on every side of the tile, and one ring radius (18 units) clear around a standalone glyph.
- **Don't** close the ring, rotate the mark, move the gap, change the stroke ratio, add a glow or a shadow, or put the glyph in a circle.
- **Don't** use the mark as a status. Status is the Ring glyph (`RingGlyph`). The mark doesn't spin, pulse or change colour to show state.
- **Don't** use the Ring glyph, a plain circle, a torus, a diamond or a grid of squares as the logo.
- **Motion.** The mark is still. On a splash or first run it may fade in over 220 ms.

## 6. Where it lives in code

| Place | Status |
|---|---|
| `apps/web/public/favicon.svg` | Matches |
| `packages/ui/src/icons/brand-marks.ts` (`OpenAgentsMark`) | Matches. Should read `MARK` from one shared module. |
| Desktop and iOS icons | Same drawing |
| Android launcher icon | **Wrong:** a ring with a centre dot. Replace. |
| `packages/ui/src/Icon.ts:609-612` (`openagents`) | **Wrong:** a diamond with a dot. Replace with the icon weight glyph. |

The roadmap tracks the two replacements as item 8.6.
