# Psionic Sans & Psionic Mono — Typeface Research & Design Specification

**Date:** 2026-12-16
**Status:** `v2.0` ("Orbital Photonic") Variable Font Build Shipped (`PsionicSans-Variable` & `PsionicMono-Variable`)
**Generator:** [`scripts/fonts/build-psionic-fonts.py`](../../scripts/fonts/build-psionic-fonts.py)
**Compiled Fonts (`TTF` + `WOFF2` + `OFL.txt`):** [`psionic-typeface/fonts/`](psionic-typeface/fonts/), [`packages/ui/fonts/`](../../packages/ui/fonts/), [`apps/web/public/fonts/`](../../apps/web/public/fonts/)
**Interactive Banner & Specimen Studio:** [`psionic-typeface/index.html`](psionic-typeface/index.html) (`python3 -m http.server 4178 --directory docs/design/psionic-typeface`)
**Scope:** Workspace-wide `--font-sans` (`Psionic Sans`) and `--font-mono` (`Psionic Mono`) across OpenAgents Web, Desktop, Psionic Code, and `openagents.com`
**Related:** [`MARK.md`](MARK.md), [`DESIGN-BIBLE.md`](DESIGN-BIBLE.md), [`packages/ui/src/icons/psionic-code-mark.ts`](../../packages/ui/src/icons/psionic-code-mark.ts), [`apps/psionic-code/`](../../apps/psionic-code/README.md)

---

## 1. Executive Summary

OpenAgents and Psionic Code establish a dark-void photonic visual language: pure `#000000` ground, the Psionic Blue plasma spectrum (`#1d4ed8` → `#38bdf8` → `#7dd3fc` → `#e0f2fe`), and the circular `OpenAgents` / `PsionicCodeMark` emblem (an unbroken circular arc with an intentional negative-space light gap at the crown, pierced by symmetric semicircular `Ψ` prongs).

In **Version 2 ("Orbital Photonic")**, `Psionic Sans` and `Psionic Mono` move decisively beyond the cliché 1980s "sci-fi" tropes of 45° octagonal corner-chopping and flat-walled squircles (`v0.1`). Instead, `v2` envisions **future typography as continuous-curvature orbital optics**:

- **`Psionic Sans` (`wght` `200–800`, default `400`):** Sculpted from **Plus Jakarta Sans** (`.designspace` + `.ufo` vector masters, SIL OFL 1.1) — pure circular/elliptical bowls (`O`, `C`, `D`, `G`, `Q`, `S`), `+6.5%` semi-expanded cinematic uppercase horizon, pointed modernist diagonal vertices (`A`, `V`, `W`, `M`, `N`), signature **Orbital Air-Gap** negative-space joins (`P`, `E`, `F`, `K`), liquid S-inflection leg `R`, spurless circular `G`, pure cubic-Bezier circular punctuation dots (`.` `:`, `;`, `!`, `?`, `i`, `j` + `ss12` hollow ring dot `○`), orbital-nucleus `0`, and mark-matched semicircular `Ψ`/`ψ`.
- **`Psionic Mono` (`wght` `200–800`, default `400`):** Sculpted from **Monaspace Argon** (`MonaspaceArgonVar.glyphs`, SIL OFL 1.1) — humanistic-modernist continuous circular curves (never boxy or flat-sided), paired with matching **Orbital Air-Gap** cuts on `P`, `E`, and `F`, suspended orbital-nucleus `0`, calligraphic Bezier `{` `}` braces, Monaspace Texture Healing (`calt`), native Greek `Ψ`/`ψ`, and full `@opentui/core` Box Drawing, Block Elements, Geometric Shapes, Braille, and Powerline glyph coverage.

---

## 2. Base-Font Research & Evolution (`v0.1` → `v2.0`)

Eleven open-source SIL OFL 1.1 font families were audited against upstream vector sources for legal cleanliness, editable master formats, variable weight interpolation, dark-mode legibility, and geometric DNA:

| Family & Upstream Repo | License | Master Format | Role in `Psionic` Evolution |
|---|---|---|---|
| **Plus Jakarta Sans**<br>`tokotype/PlusJakartaSans` | **SIL OFL 1.1** | `.designspace` + 3 `.ufo` masters (`ExtraLight`, `Regular`, `ExtraBold`) | **Selected `v2` base for `Psionic Sans`.** Pure circular modernist geometry inspired by Neuzeit/Futura, razor-pointed `A`/`M`/`N`/`V`/`W` vertices, sculpted alternates (`R.ss03`, `G.ss03`, `K.ss01`), zero flat-walled squircle blockiness. |
| **Monaspace Argon**<br>`githubnext/monaspace` | **SIL OFL 1.1** | `MonaspaceArgonVar.glyphs` (`2000` UPM) | **Selected `v2` base for `Psionic Mono`.** Fluid continuous circular bowls, calligraphic Bezier braces, dotted nucleus `0`, Texture Healing (`calt`), native Greek `Ψ`/`ψ`, and full TUI Box/Block/Braille coverage. |
| **Geist + Geist Mono**<br>`vercel/geist-font` | **SIL OFL 1.1** | `.glyphspackage` | Used for initial `v0.1` prototype (`dc3373a445`). Retired in `v2` because neo-grotesque vertical-flanked bowls + 45° corner chamfers read as straight and blocky at display and UI scales. |
| **Monaspace Krypton / Neon**<br>`githubnext/monaspace` | **SIL OFL 1.1** | `.glyphs` | `Krypton` informed mechanical monospace research; `Argon`'s smoother circular humanist-geometric skeleton proved superior for `v2`'s non-blocky Orbital Photonic aesthetic. |
| **JetBrains Mono**, **Iosevka**, **IBM Plex**, **Lilex**, **Commit Mono**, **Recursive**, **Space Grotesk** | **SIL OFL 1.1** | `.glyphs` / `.ufo` / parametric | Audited for homoglyph disambiguation (`0/O`, `1/l/I/|`), x-height ratios, and terminal cell invariants. |

> [!IMPORTANT]
> **Proprietary Boundary:** Commercial fonts (`Berkeley Mono`, `PragmataPro`, `MonoLisa`, `Cartograph`, `Avenir Next`, `Futura`) are never decompiled, traced, or copied. Both `Psionic Sans` and `Psionic Mono` compile 100% deterministically from clean **SIL OFL 1.1** upstream vector masters via [`scripts/fonts/build-psionic-fonts.py`](../../scripts/fonts/build-psionic-fonts.py).

---

## 3. Aesthetic Direction: "Orbital Photonic" (`v2`)

Every custom vector operation in `v2` derives directly from the circular `OpenAgents` ring and `PsionicCodeMark` (`packages/ui/src/icons/psionic-code-mark.ts`) — an unbroken circular orbit punctuated by a deliberate light gap:

### 3.1 Five Signature Geometric Rules

1. **Pure Continuous-Curvature Bowls & `+6.5%` Cinematic Horizon (`Psionic Sans`):**
   - `O`, `C`, `D`, `G`, `Q`, and `S` preserve continuous cubic-Bezier circular/elliptical arcs with zero flat vertical "conduit" walls and zero chopped octagon corners.
   - Uppercase `A–Z` is horizontally expanded by `+6.5%` with opened sidebearings (`+20` UPM) and a `+28%` wider word space so headlines (`PSIONIC CODE.`) breathe with calm architectural poise.
2. **Signature "Orbital Air-Gap" Joins (`P`, `E`, `F`, `K`, `Ψ`):**
   - **`P` (`Psionic Sans` & `Psionic Mono`):** The lower circular return of `P`'s bowl releases cleanly before touching the vertical stem, creating a crisp negative-space photonic gap that mirrors the OpenAgents power-ring opening.
   - **`E` & `F` (`Psionic Sans` & `Psionic Mono`):** The central horizontal beam floats detached from the vertical spine with a subtle sheared light-cut terminal on the right tip.
   - **`K` (`Psionic Sans`):** Promoted detached chevron arm (`K.ss01`) that meets the stem across negative space without heavy acute ink-pooling.
3. **Fluid Sculpted Alternates (`R`, `G`):**
   - **`R` (`Psionic Sans`):** Promoted liquid S-inflection leg (`R.ss03`) flowing organically out of the circular bowl.
   - **`G` (`Psionic Sans`):** Promoted spurless continuous circular `G` (`G.ss03`) whose crossbar sweeps cleanly inward without a boxy bottom-right chin.
4. **Pure Circular Punctuation Dots & `ss12` Ring Period (`○`):**
   - Square/diamond dots on `.`, `:`, `;`, `!`, `?`, `i`, `j`, and `dotaccent` are replaced across all weight masters with pure cubic-Bezier circles (`κ = 0.55228`).
   - Enabling OpenType `ss12` (`font-feature-settings: "ss12" 1`) transforms `.` into a hollow orbital ring (`○`, `period.ss01`) echoing the OpenAgents mark.
5. **Orbital Nucleus Zero (`0`) & Mark-Matched Semicircular `Ψ` / `ψ`:**
   - Both proportional `zero` and tabular `zero.tf` in `Psionic Sans` carry a suspended circular nucleus dot inside an elliptical ring — matching `Psionic Mono`'s dotted orbital `0` while remaining unmistakable beside `O` at `11–14 px`.
   - `U+03A8` (`Ψ`) and `U+03C8` (`ψ`) feature semicircular sweeping wings with round photonic caps and symmetric orbital air-gaps flanking the central bar.

---

## 4. Family Metrics, OpenType Features & Unicode Coverage

### 4.1 Compiled Font Summary

| File | Family Name | Variable Axis & Default | Format / Size | Primary Surfaces |
|---|---|---|---|---|
| `PsionicSans-Variable.woff2` | `Psionic Sans` | `wght` `200–800` (default `400 Regular`) | `WOFF2` (`~70 KB`) | `--font-sans` across `packages/ui`, `apps/web`, Desktop, and `openagents.com` |
| `PsionicMono-Variable.woff2` | `Psionic Mono` | `wght` `200–800` (default `400 Regular`) | `WOFF2` (`~172 KB`) | `--font-mono` for code, diffs, terminals, TUI previews, and `/psionic-code` |
| `PsionicSans-Variable.ttf` / `PsionicMono-Variable.ttf` | `Psionic Sans` / `Psionic Mono` | `wght` `200–800` (default `400 Regular`) | `TTF` | Local macOS/Linux terminal install, Satori/Remotion video & OG pipelines |

### 4.2 OpenType Features & Terminal Glyph Contract

- **Shared & Sans OpenType features:** `kern`, `liga`, `tnum` (tabular numerals with orbital-nucleus `zero.tf`), `case`, `ss01`–`ss03`, and `ss12` (hollow orbital ring period `○`).
- **Mono OpenType features:** `calt` (Monaspace Texture Healing + cell-preserving coding sequences), `liga`, `zero`, `ss01`–`ss10`, `cv01`–`cv62`.
- **Zero-tofu Unicode coverage in `Psionic Mono`:** Full Basic + Extended Latin (`U+0020–U+024F`, `U+1E00–U+1EFF`), Greek & Coptic (`U+0370–U+03FF` including `Ψ`/`ψ`), Arrows, Mathematical Operators, Technical Symbols, Box Drawing (`U+2500–U+257F`), Block Elements (`U+2580–U+259F`), Geometric Shapes (`U+25A0–U+25FF`), Dingbats, Braille Patterns (`U+2800–U+28FF`), and Powerline (`U+E0A0–U+E0DF`).

---

## 5. Reproducible Build & SIL OFL 1.1 Compliance

Rebuild all `TTF`, `WOFF2`, and `OFL.txt` artifacts deterministically from upstream SIL OFL 1.1 masters:

```sh
python3 scripts/fonts/build-psionic-fonts.py \
  <path-to-PlusJakartaSans/sources/DesignSpace-UFO> \
  <path-to-monaspace/sources/MonaspaceArgonVar.glyphs> \
  docs/design/psionic-typeface/fonts \
  <path-to-PlusJakartaSans/OFL.txt>
```

Every distribution directory (`docs/design/psionic-typeface/fonts/`, `packages/ui/fonts/`, `apps/web/public/fonts/`, and `openagents.com` `site/fonts/` + `video/fonts/`) ships `OFL.txt` preserving upstream copyright notices for both **The Plus Jakarta Sans Project Authors** and **GitHub (Monaspace)** alongside **OpenAgents, Inc.** under the SIL Open Font License, Version 1.1.
