# Psionic Sans & Psionic Mono — Typeface Research & Design Specification

**Date:** 2026-12-16
**Status:** `v0.1` Initial Variable Font Build Shipped (`PsionicSans-Variable` & `PsionicMono-Variable`)
**Generator:** [`scripts/fonts/build-psionic-fonts.py`](../../scripts/fonts/build-psionic-fonts.py)
**Compiled Fonts (`TTF` + `WOFF2` + `OFL.txt`):** [`psionic-typeface/fonts/`](psionic-typeface/fonts/)
**Interactive Banner & Specimen Studio:** [`psionic-typeface/index.html`](psionic-typeface/index.html) (`python3 -m http.server 4178 --directory docs/design/psionic-typeface`)
**Scope:** `Psionic Mono` (code, terminal, TUI, `/psionic-code`) and `Psionic Sans` (Psionic Code brand, display, and app surfaces)
**Related:** [`MARK.md`](MARK.md), [`DESIGN-BIBLE.md`](DESIGN-BIBLE.md), [`packages/ui/src/icons/psionic-code-mark.ts`](../../packages/ui/src/icons/psionic-code-mark.ts), [`apps/psionic-code/`](../../apps/psionic-code/README.md)

---

## 1. Executive Summary

Psionic Code (`apps/psionic-code/`, `/psionic-code`, `/psionic-code/minimal`, and future native workbench surfaces) has established a crisp **Psionic Dark** visual language: pure `#000000` void ground, the Psionic Blue plasma spectrum (`#1d4ed8` → `#38bdf8` → `#7dd3fc` → `#e0f2fe`), the 64-unit `PsionicCodeMark` (OpenAgents' open power ring pierced by symmetric `Ψ` prongs), Arwes-derived 45° chamfered octagon frames, and faceted Pylon terminal animations.

Today, OpenAgents self-hosts `Inter Variable` for `--font-sans` while leaving `--font-mono` unbundled (`"JetBrains Mono", "Commit Mono", ui-monospace` in `packages/ui/styles/fonts.css`). That creates three concrete gaps for Psionic Code:

1. **No owned typographic identity:** `/psionic-code` and code views fall back to whatever system monospace happens to be installed (`SF Mono` on macOS, `DejaVu Sans Mono` or `Liberation Mono` on Linux, `Consolas`/`Cascadia` on Windows).
2. **Cross-platform TUI tofu & metric drift:** Relying on uncoordinated host terminal fonts recently forced `apps/psionic-code` (`c7aebe12d9`) to strip 24 TUI status glyphs (`⏺ ⎿ ⏸ ⏵ ⎇ ⚙ ∴ …`) that rendered as `.notdef` tofu boxes on Linux, and even modern open-source families like upstream `Geist` omit Greek `Ψ` (`U+03A8`)—Psionic's primary brand symbol (`‹ ‹─Ψ─› ›`).
3. **The "sci-fi font" legibility trap:** Off-the-shelf futuristic display fonts (`Orbitron`, `Oxanium`, `Chakra Petch`, `Rajdhani`, `Eurostile`) fatigue the eye within minutes at 12–14 px in an 8-hour coding session, whereas standard neo-grotesque coding fonts lack Psionic's crystalline, architectural edge.

### Primary Recommendation

Fork **`Geist` + `Geist Mono` (`vercel/geist-font`, SIL OFL 1.1, zero Reserved Font Name)** from its upstream Glyphs 3 `.glyphspackage` vector masters as our unified superfamily foundation, and apply a disciplined **Psionic Geometric Cut** informed by **`Monaspace Krypton`** (`githubnext/monaspace`) and `PSIONIC_MARK`:

- **Base pair:** `sources/Geist.glyphspackage` → **`Psionic Sans`** (`wght` `100–900` + Italic) and `sources/GeistMono.glyphspackage` → **`Psionic Mono`** (`wght` `100–900` + Italic, `600` UPM cell on `1000` UPM em-square, shared `710` cap height and `530` x-height).
- **The "20% Futuristic, 100% All-Day Legible" rule:** Preserve clean neo-grotesque interior counters for effortless 12–14 px code reading, while introducing **selective 45° exterior micro-chamfers**, **vertical-sided superellipse ("conduit") bowls**, **angular ink traps**, **Kranox-faceted `{ }` braces and `0`**, **Monaspace-style cell-preserving Texture Healing (`calt`)**, and **native 1-column `Ψ`/`ψ` + full `@opentui/core` Box/Block/Geometric/Braille glyph coverage**.

---

## 2. Base-Font Research & Upstream Audit

Ten open-source font families were audited directly against their upstream Git repositories across eight engineering criteria:

1. **SIL OFL 1.1 & Reserved Font Name (RFN) cleanliness** (freedom to modify, rename to `Psionic Sans` / `Psionic Mono`, bundle in Electron/CLI/iOS, and self-host `.woff2`).
2. **Published editable vector masters** (per-glyph `.glyphspackage` vs. monolithic `.glyphs` vs. `.ufo`/`.designspace` vs. compiled binaries only).
3. **Native Sans + Mono superfamily pairing** (shared UPM, cap height, x-height, vertical metrics, and weight interpolation).
4. **Inherent geometric/futuristic skeleton** (flat horizontal terminals, straight-flanked bowls, ink traps, clean numerals).
5. **Variable axes** (`wght`, `wdth`, `slnt`/`ital`, `opsz`).
6. **Monospace cell proportion** (`0.60em` = `600 / 1000` UPM is the sweet spot for 80–120 col split terminals; `0.50em` feels cramped, `> 0.62em` wastes horizontal columns).
7. **Psionic Greek (`Ψ`/`ψ`) & TUI block/box coverage** (`U+03A8`, `U+2500–U+259F`, `U+25A0–U+25FF`, `U+2800–U+28FF`).
8. **Headless open-source build reproducibility** (`gftools builder` / `fontmake` / `glyphsLib` / `fonttools` without requiring proprietary GUI steps in CI).

### 2.1 Candidate Comparison Matrix

| Family & Upstream Repo | License / RFN | Published Master Sources | Native Sans + Mono? | UPM / Cell / Cap / x | Variable Axes | Aesthetic & Structural Assessment | Score |
|---|---|---|---|---|---|---|---:|
| **Geist + Geist Mono**<br>`vercel/geist-font` | **SIL OFL 1.1**<br>No RFN | **Glyphs 3 `.glyphspackage`** (`Geist`, `GeistMono`, `-Italic`, `GeistPixel`) + `gftools` YAML | **Yes** (co-designed Swiss neo-grotesque + technical mono) | `1000` / `600` / `710` / `530` | `wght` `100–900` | Crisp flat `0°` horizontal terminals, subtle ink traps, industrial precision, per-glyph `.glyph` text files ideal for scripted vector surgery. Has full `box*` set (`1,167` mono glyphs) **but lacks `Ψ`/`ψ`** (only `Lambda`/`Omega`)—must add monotonic Greek + TUI symbols. | **9.5** |
| **Monaspace (`Krypton` + `Neon`)**<br>`githubnext/monaspace` | **SIL OFL 1.1**<br>RFN `"Monaspace"`, `"Krypton"`, `"Neon"`, etc. | Monolithic `.glyphs` (`Monaspace Krypton Var.glyphs`, `Neon Var.glyphs`, `Frozen`, `NF`) | **Mono only** (5 mono styles, **no proportional Sans**) | `1000` / `620` / `700` / `520` | `wght` `200–800`, `wdth` `100–125`, `slnt` `-11..0` | `Krypton` is the gold-standard modern open-source mechanical/sci-fi mono (chamfered shoulders, architectural `a`/`g`/`0`, Texture Healing `calt`). Slightly heavy at 100% intensity for 8h reading and lacks a Sans sibling. **Best secondary reference DNA.** | **8.6** |
| **JetBrains Mono + Inter**<br>`JetBrains/JetBrainsMono` + `rsms/inter` | **SIL OFL 1.1**<br>No RFN on either | `JetBrainsMono.glyphs` + `Inter-Roman.glyphspackage` | **Hybrid** (two separate foundries) | JB: `1000` / `600`<br>Inter: `2048` / var | JB: `wght` `100–800`<br>Inter: `wght` `100–900`, `opsz` `14–32` | `JetBrains Mono` already has futuristic vertical-sided superellipses and full Greek (`Ψ`) + box-drawing; `Inter` already powers Darklit v2. However, mismatched UPM (`1000` vs `2048`), x-height (`0.73` vs `0.545`), and terminal geometry require heavy cross-family harmonization. | **8.4** |
| **Iosevka (+ Aile)**<br>`be5invis/Iosevka` | **SIL OFL 1.1**<br>RFN `"Iosevka"` (build code BSD-3) | Parametric JS / Patel code (`private-build-plans.toml`) | **Partial** (`Iosevka` mono + `Aile` quasi-proportional) | `1000` / `500` default (`600` expanded) | Arbitrary build weights/widths/slants | Unmatched glyph breadth (`> 10,000` glyphs: full Greek, Box, Block, Legacy Computing, Braille, Nerd Fonts) and instant chamfered/cornered glyph selectors in TOML. Default `500` width is narrow; `Aile` lacks true optical UI grotesk refinement compared to `Geist`/`Inter`. | **8.2** |
| **IBM Plex Sans + Mono**<br>`IBM/plex` | **SIL OFL 1.1**<br>RFN `"IBM Plex"` | `.glyphs` / `.ufo` masters | **Yes** | `1000` / `600` / `698` / `516` | Sans VF (`wght`, `wdth`); Mono static upstream | Engineered around "man + machine" (squared exteriors, curved interiors) with full Greek (`Ψ`). However, serifed `i`/`l`/`1`, two-story humanist italic `a`/`g`, and 1970s corporate-mainframe warmth pull away from sleek dark-void plasma UI. | **7.9** |
| **Lilex**<br>`mishamyrt/Lilex` | **SIL OFL 1.1**<br>RFN `"Lilex"` | `Lilex.glyphs` + `LilexDuo.glyphs` + `config.yaml` | **Partial** (`Lilex` + `LilexDuo`) | `1000` / `600` | `wght` `100–700` | Modernized variable derivative of `IBM Plex Mono` adding ligatures and Powerline glyphs. Clean build pipeline, but inherits IBM Plex's warmer humanist skeleton. | **7.8** |
| **Commit Mono**<br>`eigilnikolajsen/commit-mono` | **SIL OFL 1.1** | Web customizer + compiled font assets (`src/fonts/`); no `.glyphspackage` | **Mono only** | `1000` / `600` | `wght` `200–700` | Excellent neutral neo-grotesque proportions and "Smart Kerning" inspiration, already listed in `DESIGN-BIBLE.md`. Lack of published `.glyphspackage`/`.ufo` master sources and lack of a Sans sibling rule it out as a primary fork base. | **7.5** |
| **Recursive**<br>`arrowtype/recursive` | **SIL OFL 1.1**<br>RFN `"Recursive"` | `.designspace` + `.ufo` masters | **Yes** (single 5-axis VF: `MONO` `0..1`) | `1000` / `600` | `MONO`, `CASL`, `wght` `300–1000`, `slnt`, `CRSV` | Extraordinary variable-font engineering (`MONO=0` Sans to `MONO=1` Mono in one file), but rooted in casual sign-painting; even at `CASL=0` ("Linear"), stroke terminals feel friendly and rounded rather than sharp/architectural. | **7.4** |
| **Martian Mono & 0xProto**<br>`evilmartians/mono`, `0xType/0xProto` | **SIL OFL 1.1** | `MartianMono.glyphs`; `0xProto.glyphspackage` | **Mono only** (`Martian Grotesk` sans is commercial) | `1000` / `600–620` | Martian: `wght`, `wdth`; 0xProto: static/VF | `Martian Mono` has strong brutalist dark-mode presence; `0xProto` has distinctive cyber-legibility forms. Neither offers an open-source Sans sibling, and `0xProto`'s unconventional lowercase shapes polarize long-form reading. | **7.3** |
| **Space Grotesk + Space Mono**<br>`floriankarsten/space-grotesk` | **SIL OFL 1.1** | `SpaceGrotesk-v2.glyphs` + `.designspace`; Space Mono static | **Asymmetric** (Sans VF `300–700`; Mono 4 static cuts only) | `1000` / `600` | Sans: `wght` `300–700`<br>Mono: none | Iconic retro-futuristic squared shoulders and deep ink traps in `Space Grotesk`, **but** `Space Mono` has quirky 1960s typewriter proportions at 12–13 px, no variable axis, and incomplete TUI box/block coverage. Good aesthetic reference only. | **7.0** |

> [!IMPORTANT]
> **Proprietary & Reference Boundary:** Commercial programming fonts such as **Berkeley Mono (`TX-02`)**, **PragmataPro**, **MonoLisa**, **Cartograph**, and **Martian Grotesk** are proprietary software. Never decompile, trace, extract outlines, or copy kerning/feature tables from any proprietary font. We study only high-level typographic principles (e.g., 45° diagonal drafting chamfers and strict cell-locked schematic box-drawing) and build 100% of `Psionic Sans` and `Psionic Mono` from clean **SIL OFL 1.1** vector masters (`vercel/geist-font`).

### 2.2 Why `Geist` + `Geist Mono` Wins as the Primary Fork Base

1. **True co-designed Sans + Mono architecture:** Both `Geist` and `Geist Mono` share an identical `1000` UPM coordinate grid, `710` cap height (`16`-unit overshoot), `530` x-height (`12`-unit overshoot), `wght` `100–900` master structure, and neo-grotesque horizontal terminal grammar—eliminating cross-foundry Frankenstein mismatches when `Psionic Sans` chrome sits beside `Psionic Mono` code/terminals.
2. **Diffable per-glyph `.glyphspackage` sources:** Unlike monolithic multi-megabyte `.glyphs` files, `Geist.glyphspackage/glyphs/*.glyph` stores every glyph as an isolated, human-readable text file (`A_.glyph`, `zero.glyph`, `braceleft.glyph`, `boxLightHorizontal.glyph`). Deterministic Python (`glyphsLib`) transforms and manual refinements produce surgical, reviewable git diffs.
3. **Already compatible with Darklit v2 metrics:** `Geist Sans` has nearly identical optical proportions to `Inter Variable` at `12–15 px` (`xHeight / capHeight = 530 / 710 = 0.746` vs. `Inter` `1118 / 1490 = 0.750`), and its `tabular-nums` width (`600` UPM) matches `Geist Mono`'s `600` UPM cell advance unit-for-unit.
4. **Clean SIL OFL 1.1 with zero RFN friction:** Upstream `OFL.txt` declares no Reserved Font Names, and our derivative ships under a distinct family name (`Psionic Sans` / `Psionic Mono`) while preserving upstream copyright attribution.

---

## 3. Aesthetic Direction: "The Psionic Cut"

Psionic's typography must sit at the intersection of **aerospace flight-deck instrumentation** and **crystalline plasma geometry**—futuristic upon inspection, invisible during deep flow.

### 3.1 Geometric Anchors Already in OpenAgents

Every modification in `Psionic Sans` and `Psionic Mono` derives from two shipped visual primitives in the codebase rather than arbitrary decoration:

1. **`PSIONIC_MARK` (`packages/ui/src/icons/psionic-code-mark.ts`):** Symmetric vertical prongs curving into a semicircular `Ψ` cup pierced by a central vertical bar (`stroke = 5`, `prongStroke = 4.5` on a `64`-unit grid, `3.75`-unit equal negative-space clearance).
2. **Arwes Octagon & Kranox Chamfers (`apps/web/src/client/pages/PsionicCodePage.ts`):** Asymmetric **45° diagonal corner chamfers** (`leftTop: true, rightBottom: true`) paired with crisp `1px–1.5px` hairlines on `#000000` void ground.

```text
   Standard Grotesque         Overdone Sci-Fi Stencil         The Psionic Cut (Target)
      .--------.                  /----------\                   /---------.
     /          \                |            |                 /   .---.   \
    |    .--.    |               |   /----\   |                |   |     |   |
    |   |    |   |               |   |    |   |                |   |  /  |   |
    |    '--'    |               |   \----/   |                |   | /   |   |
     \          /                |            |                 \   '---'   /
      '--------'                  \----------/                   '---------/
   Neutral, anonymous        Fatiguing at 12-13px;         45° asymmetric outer chamfer +
   at both 13px & 36px       counters turn boxy/muddy      smooth superellipse inner counter
```

### 3.2 Five Structural Modification Rules

#### Rule 1 — Asymmetric 45° Exterior Micro-Chamfers ("Octagon Shoulders")

- **Mechanism:** Replace selected exterior corner joins and flag terminals with a crisp **45° straight bevel** (`28–34` UPM at `wght=400`, interpolated across `100–900`), while **leaving interior counter curves smooth**.
- **Optical payoff:** At `12–14 px` code sizes, grayscale/subpixel rasterization resolves the micro-chamfer into an extra-crisp, glare-free corner without blocky pixel stair-stepping. At `20–48 px` (`Psionic Sans` headings, `/psionic-code` hero, splash banners), the 45° facet becomes immediately legible as precision-machined hardware.
- **Target glyphs:**
  - `Psionic Mono` (always on): `1` flag nose, `7` top-right vertex, `4` apex & crossbar tip, `r` stem-to-shoulder exterior join, `f`/`t` top/hook exterior bend (`cv03`), `[` `]` exterior corners, `{` `}` Kranox center cusp.
  - `Psionic Sans` (subtle on `1`/`7`/`4`/`t` by default; full architectural chamfers on `P`, `S`, `C`, `R`, `A`, `G`, `M`, `N`, `K`, `Z` unlocked via `ss01` *"Psionic Display"* for `>= 20 px` titles).

#### Rule 2 — Vertical-Sided Superellipse Bowls ("Conduit Counters")

- **Mechanism:** Increase vertical straight-flank height on oval/round glyphs (`O`, `0`, `o`, `c`, `e`, `b`, `d`, `p`, `q`, `g`, `6`, `8`, `9`, `C`, `G`, `D`, `U`) so the vertical straight segment spans ~`34%` of x-height / cap-height (`+16%` straighter than upstream `Geist`, slightly softer than `Eurostile`).
- **Optical payoff:** Creates a disciplined vertical "conduit" cadence across dense code blocks and terminal logs while keeping `o`, `0`, `c`, `e`, and `D` instantly distinguishable at `11–13 px`.

#### Rule 3 — Faceted-Core Zero (`0`) & High-Acuity `1 / l / I / |` Quartet

 Coding errors and terminal copy/paste bugs cluster around ambiguous homoglyphs (`0`/`O`, `1`/`l`/`I`/`|`, `` ` ``/`'`, `,`/`.`, `;`/`:`). `Psionic Mono` enforces unambiguous silhouettes:

| Quartet / Pair | `Psionic Mono` Default Form | Stylistic Alternate | Why |
|---|---|---|---|
| `0` vs `O` | Vertical-flanked superellipse `0` with **detached internal 45° slash** (`42` UPM clearance inside the bowl so it never touches/clogs at `11 px`) | `cv01`: Hollow **45° diamond (`◇`) core** echoing `PSIONIC_GLYPHS`<br>`cv02`: Clean dotted zero | Detached slash/diamond never turns `0` into `8` or `Ø` under dark-mode halation. |
| `1` | Angled **45° chamfered flag** + crisp horizontal base bar (`340` UPM) | `cv03`: No base bar (display tabular) | Unmistakable numeral silhouette beside `l` and `I`. |
| `l` (lowercase L) | Top-left flag + **chamfered flat bottom-right foot** (`y = 0`, `45°` inner-outer elbow, no round curl) | `cv04`: Straight tailed `l` | Avoids typewriter slab curl while remaining 100% distinct from `1` and `I`. |
| `I` (uppercase i) | Symmetric top & bottom horizontal serifs (`300` UPM wide within `600` cell) | — (Mandatory in Mono; `cv05` in `Psionic Sans`) | Eliminates `Il1` confusion in Base58/Base64 keys, hashes, and identifiers. |
| `\|` vs `¦` | Full-cell vertical span (`y = -130..840`), `10%` lighter stroke than letter stems | — | Separates `\|`, `\|\|`, and `\|>` visually from surrounding `I`/`l`/`1` identifiers. |

#### Rule 4 — Dark-Void Ink Trap & Halation Calibration ("Psionic Dark Grade")

Light text (`#FFFFFF`, `#e0f2fe`, `#7dd3fc`) on pure `#000000` OLED/Mini-LED surfaces blooms optically by `6–8%`, making print-calibrated Regular (`400`) weights look slightly heavy and closing tight apertures on `e`, `a`, `s`, `8`, and `&`.

- **Opened apertures:** Widen `c`, `e`, `s`, `a`, `2`, `3`, `5`, `6`, `9` terminal apertures by `+18` UPM while preserving crisp `0°` horizontal terminal cuts.
- **Deepened angular ink traps:** Cut sharp `14–20` UPM geometric wedge ink traps into acute interior diagonal vertices (`A`, `V`, `W`, `M`, `N`, `K`, `X`, `v`, `w`, `x`, `k`, `4`, `&`), scaling up in `SemiBold`/`Bold` (`600–800`) so glowing cyan/white bold tokens never blob at intersections.
- **Dark-ground stem calibration (`wght` + `GRAD`):** Calibrate `Psionic Mono` Regular (`wght=400`) vertical stem width to **`80` UPM** (vs. `86–90` UPM in light-mode-first monos) so `#FFFFFF` on `#000000` renders with razor clarity, and expose an optional **`GRAD` (`-50..+50`)** axis (or `450` Book instance for light themes like `--theme light`) that adjusts stroke weight **without altering glyph widths or line metrics**.

#### Rule 5 — Kranox Braces, Chevrons & Non-Deforming Code Ligatures

- **Kranox `{` `}` braces:** Replace sinuous S-curve curly braces with **sharp 45°-beveled architectural braces** (`x` cusp sharpens to a crisp `45°` chevron, outer shoulders chamfered at `45°`). Instantly recognizable in TypeScript, Effect, JSON, and Coax files.
- **Matched 45° chevrons (`<`, `>`, `‹`, `›`, `«`, `»`, `❯`):** Vertically centered on math/operator axis (`y = 265` math center) with unified `45°` arm angles so `<Tag>`, `Effect<A, E, R>`, `=>`, `|>`, and `PSIONIC_GLYPHS.pointer` (`❯`) share one geometric family.
- **Cell-locked coding ligatures (`calt` — optional, plus `Psionic Mono NL`):**
  - Supported sequences: `->`, `<-`, `<->`, `=>`, `<=`, `>=`, `|>`, `<|`, `::`, `===`, `!==`, `==`, `!=`, `&&`, `||`, `??`, `?.`, `..`, `...`, `//`, `/*`, `*/`.
  - **Hard terminal invariant:** Every `N`-character ligature spans **strictly `N × 600` UPM** implemented as `1`-to-`1` contextual glyph substitutions (`sub hyphen' greater by hyphen_greater.liga; sub hyphen_greater.liga greater' by greater.liga_tail;`), never collapsing multi-character sequences into a single narrow glyph. This guarantees cursor positions, column selections, and `@opentui/core` cell hitboxes never shift by even `1 px`.
- **Subtle Texture Healing (`calt` / `ss02`, adapted from Monaspace's SIL OFL concept):** Contextual alternates for wide glyphs (`m`, `w`, `M`, `W`) adjacent to narrow glyphs (`i`, `l`, `1`, `:`, `;`, `.`, `,`, `|`) gently extend outer shoulders into neighboring whitespace while **keeping every glyph's `hmtx` advance width locked at `600` UPM**.

---

## 4. Flagship `Ψ` / `ψ` & Zero-Tofu `@opentui/core` Glyph Contract

Auditing `apps/psionic-code/src/tui/` (`psionicLoader.ts`, `layout.ts`, `welcomeCard.ts`, and commit `c7aebe12d9`) gives us an exact manifest of every non-ASCII codepoint Psionic Code uses or wants to use. Bundling `Psionic Mono` eliminates host-OS font roulette permanently.

### 4.1 Brand-Locked `Ψ` (`U+03A8`) and `ψ` (`U+03C8`)

Upstream `Geist` omits `Psi`/`psi`. In both `Psionic Mono` and `Psionic Sans`, `U+03A8` (`Ψ`) and `U+03C8` (`ψ`) are authored directly from `PSIONIC_MARK` (`packages/ui/src/icons/psionic-code-mark.ts`):

- **Proportions (`Psionic Mono`, `600 × 1000` UPM):**
  - Central vertical bar centered at `x = 300`, spanning `y = 0..710` (matching cap height).
  - Symmetric flanking prongs at `x = 105` and `x = 495` (`390` UPM outer span), descending vertically from `y = 665` to `y = 410` before sweeping through a semicircular/superelliptical bowl (`y = 225`) into the central stem—preserving clean inner negative space (`>= 115` UPM between prong and stem at `wght=400`) so `‹ ‹─Ψ─› ›` in `PSIONIC_PYLON_FRAMES` never merges into a trident blob at `12 px`.
- **Full Monotonic Greek (`U+0370–U+03FF`):** Author the complete uppercase (`Α–Ω`) and lowercase (`α–ω`) Greek alphabet so math/ML telemetry (`Δ`, `λ`, `μ`, `π`, `ρ`, `σ`, `τ`, `φ`, `χ`, `ψ`, `ω`, `Ω`, `Σ`, `Π`) in Psionic benchmarks, AgenticPPL docs, and terminal tables never triggers fallback fonts.

### 4.2 Mandatory Terminal & TUI Unicode Blocks (`Psionic Mono`)

Every glyph in the blocks below must satisfy **`advanceWidth == 600` UPM** and **`East_Asian_Width` single-column behavior** so `29`-column Pylon animations and `2`-column TUI gutters never jitter:

| Unicode Block / Set | Range | Count | Psionic Code Surface & Engineering Requirement |
|---|---|---:|---|
| **Latin Core + Extended** | `U+0020–U+024F`, `U+1E00–U+1EFF` | ~650 | Full multilingual Latin, guillemets (`« » ‹ ›`), middle dot (`·` centered at math axis `y = 265`), currency (`$`, `€`, `£`, `¥`). |
| **Greek & Coptic** | `U+0370–U+03FF` | ~110 | Flagship `Ψ`/`ψ` + full monotonic Greek for ML/kernel notation. |
| **Box Drawing** | `U+2500–U+257F` | 128 | **Overshoot-locked to `vhea`/`OS/2` line bounds** (`x = 0..600`, vertical lines spanning full line box `-200..950`) so `─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ ═ ║ ╬ ╭ ╮ ╯ ╰` and Pylon diagonals (`╱` `U+2571`, `╲` `U+2572`, `╳` `U+2573`) connect seamlessly with zero `1px` row gaps. |
| **Block Elements** | `U+2580–U+259F` | 32 | Exact mathematical cell subdivisions (`▐ ▌ █ ▝ ▜ ▛ ▘ ░ ▒ ▓`) so `PSIONIC_EMBLEM_LINES` (`▐▌ █ ▐▌ / ▝▜███▛▘ /    █   `) and `renderPsionicConduitBar` render as gap-free solid geometry. |
| **Geometric Shapes** | `U+25A0–U+25FF` | 96 | Crisp 45°-faceted `◇` (`U+25C7`), `◈` (`U+25C8`), `▲` (`U+25B2`), `▼` (`U+25BC`), `▶` (`U+25B6`), and ring grammar primitives `○` (`U+25CB`), `◐` (`U+25D0`), `◓` (`U+25D3`), `●` (`U+25CF`). |
| **TUI Rich Status Set** | Selected `U+2190–U+27BF` | ~90 | Native 1-column vector drawings for **both** the universal set (`❯ ← ↑ → ↓ ×`) **and** all 24 rich TUI symbols removed in `c7aebe12d9` (`⏺ ⎿ ⏸ ⏵ ⎇ ⚙ ∴ ✢ ✳ ✶ ✻ ✽ ⌕ ⚠ ✕ ☑ ☐ ↵ ⊘ ℹ ✦ ✧ ⟨ ⟩`). |
| **Braille Patterns** | `U+2800–U+28FF` | 256 | Precision `2×4` dot grid for terminal sparklines, GPU/VRAM roofline graphs, and spinners. |
| **Powerline (+ Nerd Font target)** | `U+E0A0–U+E0D4` | ~40 (+ NF) | Built-in core Powerline/branch glyphs (`     `) in standard `Psionic Mono`, plus an automated `Psionic Mono NF` build target via `nerd-fonts/font-patcher --mono`. |

---

## 5. Family Architecture, Metrics & Surface Roles

### 5.1 Shared Superfamily Metrics (`1000` UPM)

| Metric / Parameter | `Psionic Sans` | `Psionic Mono` | Notes |
|---|---|---|---|
| **Units Per Em (`UPM`)** | `1000` | `1000` | Matches `Geist` masters; clean integer coordinates. |
| **Advance Width** | Proportional (`tabular-nums = 600`) | **Fixed `600` (`0.60em`)** (`0` for `Mn` marks) | `Psionic Sans` tabular numerals align column-for-column with `Psionic Mono`! |
| **Cap Height / Overshoot** | `710` / `+16` | `710` / `+16` | Shared optical horizon when mixing UI badges and inline `code`. |
| **x-Height / Overshoot** | `530` / `+12` | `530` / `+12` | `0.746` cap-relative x-height for high `12–14 px` legibility. |
| **Typo Ascender / Descender / LineGap** | `950` / `-250` / `0` (`1.20` default line box) | `950` / `-250` / `0` (`1.20` default line box) | `Use Typo Metrics = 1` (`OS/2.fsSelection` bit 7) for identical macOS/Linux/Windows vertical centering. |
| **Variable Axes** | `wght` (`100–900`), `GRAD` (`-50..50`) | `wght` (`100–900`), `GRAD` (`-50..50`) | Upright Roman VF + matching `10°` True Italic VF. |
| **Named Static Instances** | `Light (300)`, `Regular (400)`, `Book (450)`, `Medium (500)`, `SemiBold (600)`, `Bold (700)` | `Light (300)`, `Regular (400)`, `Retina (450)`, `Medium (500)`, `SemiBold (600)`, `Bold (700)` | Static `.ttf`/`.otf` for legacy terminals + single `.woff2` VF for Web/Electron. |

### 5.2 OpenType Feature Map

| Feature Tag | `Psionic Mono` Behavior | `Psionic Sans` Behavior |
|---|---|---|
| `calt` | Cell-locked (`N × 600`) coding ligatures + subtle `m`/`w` Texture Healing (disabled in `Psionic Mono NL`) | Contextual case-sensitive punctuation (`-`, `–`, `—`, `(`, `[`, `{`, `«`, `›` raised between capitals) |
| `tnum` | Always `600` UPM fixed | Forces `600` UPM tabular numerals + math operators (`+`, `-`, `=`, `$`, `%`) |
| `zero` / `cv01` | `cv01`: Hollow 45° diamond-core zero (`0`); `cv02`: Dotted zero (default is detached 45° inner-slash `0`) | Enables detached 45° inner-slash `0` (`cv01`: diamond-core `0`) |
| `ss01` | *"Krypton Mechanical Mode"*: enables stronger 45° exterior chamfers on `m`, `n`, `h`, `u`, `a`, `g` for splash/hero code | *"Psionic Display Mode"*: enables 45° exterior chamfers on `P`, `S`, `C`, `R`, `A`, `G`, `M`, `N`, `K`, `Z` for `>= 20 px` titles |
| `ss02` | Standalone Texture Healing toggle (independent of operator ligatures) | Disambiguated `I` (with crossbars) + chamfered-foot `l` for technical IDs/tokens |
| `case` | Vertically centers brackets, dashes, colons, and chevrons to cap height | Vertically centers brackets, dashes, and guillemets to cap height |

### 5.3 Alignment with `DESIGN-BIBLE.md`

- **`Psionic Mono` as workspace-wide `--font-mono`:** Because `packages/ui/styles/fonts.css` currently bundles zero monospace font, self-hosting subsetted `Psionic Mono Variable` (`.woff2`) immediately upgrades every code block, diff, terminal pane, log stream, and `/psionic-code` route across OpenAgents Web, Desktop, and iOS while strictly honoring `DESIGN-BIBLE.md` §3.1 (*monospace appears only inside code blocks, diffs, terminals, raw values, and intentional Psionic Code lander surfaces*).
- **`Psionic Sans` scoping:** `Inter Variable` remains the canonical default `--font-sans` for Darklit v2 web/desktop chrome per `DESIGN-BIBLE.md` §3.1 unless an explicit owner governance update (`DESIGN-BIBLE.md` §11) promotes `Psionic Sans` globally. Initially, `Psionic Sans` targets **Psionic Code brand/marketing surfaces, standalone Psionic Code app/workbench themes, documentation headers, and downloadable font packs**.

---

## 6. Open-Source Build Pipeline & Licensing Compliance

### 6.1 SIL OFL 1.1 Compliance Checklist

1. **Rename every font-name record (`name` IDs `1, 3, 4, 6, 16, 17, 21, 22` and `STAT`):** Zero occurrences of `"Geist"` or `"Monaspace"` in compiled font metadata (`Psionic Sans`, `Psionic Mono`, PostScript names `PsionicSans-*`, `PsionicMono-*`).
2. **Preserve upstream copyright + append OpenAgents copyright (`name` ID `0` & `OFL.txt`):**
   ```text
   Copyright 2026 OpenAgents, Inc. (https://openagents.com), with portions Copyright 2026 The Geist Project Authors (https://github.com/vercel/geist-font).
   ```
3. **Bundle `OFL.txt` alongside all font distributions:** Ship `OFL.txt` inside `@openagentsinc/fonts` (or `packages/ui/fonts/`), downloadable `.zip` releases, and Homebrew formula (`brew install --cask font-psionic-mono`). Never sell the font files standalone (bundling inside commercial/open-source apps and SaaS web pages is explicitly permitted by SIL OFL 1.1).

### 6.2 Reproducible Headless Toolchain

All source editing and compilation runs reproducibly in CI/local macOS/Linux without requiring a paid GUI font editor (while remaining 100% compatible with **Glyphs 3** and open-source browser-based **Fontra**):

```text
sources/
  PsionicSans.glyphspackage/          # Forked from Geist.glyphspackage
  PsionicSans-Italic.glyphspackage/
  PsionicMono.glyphspackage/          # Forked from GeistMono.glyphspackage
  PsionicMono-Italic.glyphspackage/
  config-PsionicSans.yaml             # gftools builder config
  config-PsionicMono.yaml
scripts/
  01-rename-and-metadata.py           # Updates fontinfo.plist, STAT, OS/2 vendor 'OAGN', OFL headers
  02-apply-psionic-cuts.py            # Deterministic glyphsLib chamfer, conduit superellipse & ink-trap pass
  03-generate-psi-and-tui-glyphs.py   # Procedural Ψ/ψ (from PSIONIC_MARK) + Box/Block/Geometric/Braille
  04-build-and-subset.sh              # gftools builder -> VF/statics -> pyftsubset woff2 -> NL & NF variants
  05-verify-font-gates.py             # fontbakery + hmtx==600 invariant + zero-tofu TUI string shaper
```

### 6.3 Web WOFF2 Subset Budget (`packages/ui/styles/fonts.css`)

Using `pyftsubset --flavor=woff2 --layout-features='calt,tnum,zero,ss01,ss02,cv01,cv02,cv03,cv04,case'`, split `Psionic Mono Variable` by `unicode-range` so standard pages download only what they render:

- `psionic-mono-latin-wght-normal.woff2` (`U+0020–U+00FF`, `U+2000–U+206F`): **target `<= 26 KB`**
- `psionic-mono-symbols-tui-wght-normal.woff2` (`U+0370–U+03FF` Greek `Ψ`, `U+2190–U+28FF` Arrows/Box/Block/Geometric/Braille): **target `<= 18 KB`** (loaded on demand only when terminal/TUI glyphs appear on page!)
- `psionic-sans-latin-wght-normal.woff2`: **target `<= 28 KB`**

---

## 7. Phased Implementation Plan

| Phase | Deliverable | Concrete Acceptance Gate |
|---|---|---|
| **Phase 1 — Clean Fork & Zero-Tofu `Psionic Mono v0.1`** | Initialize `sources/PsionicMono.glyphspackage` + `PsionicSans.glyphspackage` from `vercel/geist-font`; run metadata/OFL rename; author programmatic `Ψ`/`ψ` (`U+03A8`/`U+03C8`), full monotonic Greek, Box Drawing overshoot lock, Block Elements (`PSIONIC_EMBLEM_LINES`), Geometric Shapes, and the 24 rich TUI glyphs. | `hmtx` check confirms `100%` of spacing glyphs equal `600` UPM; HarfBuzz shaping of every string in `apps/psionic-code/src/tui/` yields `0` `.notdef` glyphs; `fontbakery` OFL/OpenType gates pass. |
| **Phase 2 — "The Psionic Cut" Vector Pass (`v0.2`)** | Apply the 5 structural rules: 45° exterior micro-chamfers (`1`, `7`, `4`, `r`, `[ ]`), vertical-sided conduit superellipses (`0`, `O`, `o`, `c`, `e`, `b`, `d`, `p`, `q`), detached-slash + `cv01` diamond-core `0`, Kranox `{ }` braces, angular ink traps, cell-locked `calt` ligatures + `Psionic Mono NL`, and `Psionic Sans` `ss01` display chamfers. | Side-by-side waterfall specimen rendered on `#000000` Psionic Dark at `11, 12, 13, 14, 16, 24, 36, 48 px` (`1x` FreeType + `2x` CoreText) inspected visually for stem evenness, halation resistance, and `0/O` + `1/l/I/\|` acuity. |
| **Phase 3 — Web, Desktop & CLI Packaging (`v1.0`)** | Bundle subsetted `.woff2` into `@openagentsinc/ui` (`packages/ui/styles/fonts.css` `--font-mono`); wire `Psionic Sans` (`ss01`) + `Psionic Mono` onto `/psionic-code` and `/psionic-code/minimal`; publish downloadable `PsionicMono.zip` / `PsionicMonoNF.zip` on `/psionic-code` + `psi /terminal-setup` one-command font installer for Ghostty, Kitty, WezTerm, Alacritty, iTerm2, and VS Code/Cursor. | `pnpm --dir apps/web verify`, `pnpm design:lint:check`, `pnpm --dir apps/web shots` visual verification on `/psionic-code`, and real live Ghostty + `@opentui/core` PTY session verified with `Psionic Mono` active. |
