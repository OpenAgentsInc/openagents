# Psionic Sans & Psionic Mono — Typeface Research & Design Specification

**Date:** 2026-12-17
**Status:** Canonical Final Variable Font Build Shipped (`PsionicSans-Variable` & `PsionicMono-Variable`)
**Generator:** [`scripts/fonts/build-psionic-fonts.py`](../../scripts/fonts/build-psionic-fonts.py)
**Compiled Fonts (`TTF` + `WOFF2` + `OFL.txt`):** [`psionic-typeface/fonts/`](psionic-typeface/fonts/), [`packages/ui/fonts/`](../../packages/ui/fonts/), [`apps/web/public/fonts/`](../../apps/web/public/fonts/)
**Interactive Banner & Specimen Studio:** [`psionic-typeface/index.html`](psionic-typeface/index.html) (`python3 -m http.server 4178 --directory docs/design/psionic-typeface`)
**Scope:** Workspace-wide `--font-sans` (`Psionic Sans`) and `--font-mono` (`Psionic Mono`) across OpenAgents Web, Desktop, Psionic Code, `openagents.com`, and `next.openagents.com`
**Related:** [`MARK.md`](MARK.md), [`DESIGN-BIBLE.md`](DESIGN-BIBLE.md), [`packages/ui/src/icons/psionic-code-mark.ts`](../../packages/ui/src/icons/psionic-code-mark.ts), [`apps/psionic-code/`](../../apps/psionic-code/README.md)

---

## 1. Executive Summary

OpenAgents and Psionic Code pair pure `#000000` Darklit v2 surfaces and the Psionic Blue plasma spectrum (`#1d4ed8` → `#38bdf8` → `#7dd3fc` → `#e0f2fe`) with a disciplined Swiss neo-grotesque typographic system:

- **`Psionic Sans` (`opsz` `14–32` × `wght` `100–900`, default `400 Regular`):** Built from **Inter v4.1** (`InterVariable.ttf`, SIL OFL 1.1) with automatic `opsz` optical sizing from `14pt` dense UI chrome up to `32pt` tight display headlines, plus promoted precision technical numerals (`1` straight flag, `3` flat-top schematic, `4` open drafting, `6` & `9` straight-diagonal open — across both proportional and `.tf` tabular sets), spurred architectural `G` (`G.1`), and native Greek `Ψ`/`ψ`.
- **`Psionic Mono` (`wght` `100–900`, default `400 Regular`, `600/1000` UPM cell):** Built from **Geist Mono** (`GeistMono.glyphspackage`, SIL OFL 1.1) — preserving 100% of Geist Mono's ultra-crisp Swiss technical letterforms, numerals, punctuation, and box/block alignment while authoring native zero-overlap 3-master `Ψ` (`U+03A8`), `ψ` (`U+03C8`), `❯` (`U+276F`), and `◇` (`U+25C7`).

---

## 2. Base-Font Evolution & Selection

| Family & Upstream Repo | License | Master Format | Role in Final `Psionic` System |
|---|---|---|---|
| **Inter v4.1**<br>`rsms/inter` | **SIL OFL 1.1** | Variable `opsz` (`14–32`) × `wght` (`100–900`) | **Canonical base for `Psionic Sans`.** True optical Display/Text interpolation, crisp neo-grotesque legibility at `11–15 px` on `#000000` dark ground, rich technical numeral alternates (`ss01`/`cv*`), and native `Ψ`/`ψ`. |
| **Geist Mono**<br>`vercel/geist-font` | **SIL OFL 1.1** | `GeistMono.glyphspackage` (3 masters: `100`, `400`, `900`) | **Canonical base for `Psionic Mono`.** Clean `0.60em` (`600/1000` UPM) Swiss technical monospace proportions, unmistakable `0/O` & `1/l/I/|`, razor-sharp terminal punctuation (`$`, `@`, `{}`, `[]`, `->`), extended with native `Ψ`/`ψ`/`❯`/`◇`. |
| **Plus Jakarta Sans** & **Monaspace Argon / Krypton** | **SIL OFL 1.1** | `.ufo` / `.glyphs` | Explored in `v2` ("Orbital Photonic") and `v3` ("CAD Mono") iterations before converging on Inter v4.1 + Geist Mono as the cleanest long-session pairing. |

> [!IMPORTANT]
> **Proprietary Boundary:** Commercial fonts (`Berkeley Mono`, `PragmataPro`, `MonoLisa`, `Cartograph`) are never decompiled, traced, or copied. Both `Psionic Sans` and `Psionic Mono` compile 100% deterministically from clean **SIL OFL 1.1** upstream vector sources via [`scripts/fonts/build-psionic-fonts.py`](../../scripts/fonts/build-psionic-fonts.py).

---

## 3. Canonical Customization Details

### 3.1 `Psionic Sans` — Precision Neo-Grotesque

1. **True `opsz` (`14–32`) + `wght` (`100–900`) Variable Axes:**
   - Automatic CSS `font-optical-sizing: auto` shifts seamlessly from open apertures and generous tracking in `12–15 px` UI controls to tighter, architectural proportions on `44–64 px` hero headlines (`Open frontier intelligence`).
2. **Default Technical Numerals & Spurred `G`:**
   - Swaps `one` ↔ `one.ss01`, `three` ↔ `three.1`, `four` ↔ `four.ss01`, `six` ↔ `six.ss01`, `nine` ↔ `nine.ss01` (plus all `.tf` tabular counterparts) and `G` ↔ `G.1` directly in `glyf`, `hmtx`, and `gvar`, preserving full kerning and `tnum` tables without requiring `font-feature-settings` overrides.

### 3.2 `Psionic Mono` — Swiss Technical Mono

1. **Unmodified Geist Mono Core (`600 / 1000` UPM Fixed Cell):**
   - Retains Geist Mono's clean, un-gimmicked neo-grotesque letterforms, slashed `0`, crisp `@` and `$` (`$ npx psionic-code@latest`), and pixel-locked `isFixedPitch = 1` cell metrics across `wght` `100–900`.
2. **Native 3-Master Psionic Terminal Glyphs (`Ψ`, `ψ`, `❯`, `◇`):**
   - Authors unified single-contour, zero-overlap cubic-Bezier outlines across `Thin` (`100`), `Regular` (`400`), and `Black` (`900`) masters for `U+03A8` (`Ψ`), `U+03C8` (`ψ`), `U+276F` (`❯` prompt chevron), and `U+25C7` (`◇` status diamond) so TUI headers and code blocks never fall back to mismatched system fonts.

---

## 4. Compiled Font Summary

| File | Family Name | Variable Axes & Default | Format / Size | Primary Surfaces |
|---|---|---|---|---|
| `PsionicSans-Variable.woff2` | `Psionic Sans` | `opsz` `14–32`, `wght` `100–900` (default `400`) | `WOFF2` (`~183 KB`) | `--font-sans` across `packages/ui`, `apps/web`, Desktop, `openagents.com`, and `next.openagents.com` |
| `PsionicMono-Variable.woff2` | `Psionic Mono` | `wght` `100–900` (default `400`, `600/1000` UPM) | `WOFF2` (`~66 KB`) | `--font-mono` for code, diffs, terminals, command snippets, and Psionic Code |
| `PsionicSans-Variable.ttf` / `PsionicMono-Variable.ttf` | `Psionic Sans` / `Psionic Mono` | Variable `TTF` | `TTF` (`455 KB` / `158 KB`) | Local macOS/Linux terminal install, Satori/Remotion video & OG pipelines |

---

## 5. Reproducible Build & SIL OFL 1.1 Compliance

Rebuild all `TTF` and `WOFF2` artifacts deterministically from upstream SIL OFL 1.1 sources:

```sh
python3 scripts/fonts/build-psionic-fonts.py \
  <path-to-InterVariable.ttf> \
  <path-to-GeistMono.glyphspackage> \
  docs/design/psionic-typeface/fonts
```

Every distribution directory (`docs/design/psionic-typeface/fonts/`, `packages/ui/fonts/`, `apps/web/public/fonts/`, and `openagents.com` `site/fonts/`, `site-next/public/fonts/`, and `video/fonts/`) ships `OFL.txt` preserving upstream copyright notices for **The Inter Project Authors** and **Vercel, Inc.** alongside **OpenAgents, Inc.** under the SIL Open Font License, Version 1.1.
