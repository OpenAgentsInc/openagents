# OpenAgents Design System — Obsidian & Inter (`v2`)

Canonical cross-platform design system for **OpenAgents Desktop (`apps/desktop`)**, **Web (`apps/web`)**, **iOS (`apps/ios`)**, **Android (`apps/android`)**, **Shared UI (`packages/ui`)**, and **openagents.com**.

Grounded in [DESIGN-THEORY.md](DESIGN-THEORY.md), `OA-Device.png`, and `OpenAgents-Deck.pdf`. Reference CSS tokens live in [tokens.limit.css](tokens.limit.css). Copy/icon rules live in [COPY-AND-ICON-PLAYBOOK.md](COPY-AND-ICON-PLAYBOOK.md).

---

## 1. Typography — `Inter` Base

`Inter` Variable is the **single UI typeface** for all headings, labels, navigation, prose, buttons, and website pages.

```css
--font-sans: "Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
--font-mono: "JetBrains Mono", "Commit Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
```

### OpenType & Rendering Rules
- Enable clean geometric alternates globally on `body`:
  `font-feature-settings: "cv02" 1, "cv03" 1, "cv04" 1, "cv11" 1;`
- Enable `font-variant-numeric: tabular-nums;` on every USD balance (`$48.72`), counter (`12/50`), timer, token readout, and table number.
- Smooth dark-mode rendering: `-webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;`
- **Monospace boundary:** Use `--font-mono` *only* inside code blocks, inline code spans, diffs, terminal views, and raw IDs/keys. Never in headings, sidebar rows, marketing copy, or card subtitles.

### Type Scale (7 Strict Steps)

| Token | Size / Line-Height | Weight | Tracking | Role |
|---|---:|---:|---:|---|
| `--text-display` | `32px / 38px` (`2rem`) | `500` | `-0.03em` | Website hero headlines (`One agent. Every device.`) |
| `--text-title` | `20px / 26px` (`1.25rem`) | `500` | `-0.02em` | Slide/page titles (`Let's talk`, `Settings`) |
| `--text-heading` | `15px / 21px` | `500` | `-0.015em` | Panel titles, active thread header (`General Assistant`) |
| `--text-body` | `14px / 22px` | `400` | `-0.006em` | Assistant stream prose, two-tone inline statements |
| `--text-ui` | `13px / 18px` | `400 / 500` | `-0.004em` | Sidebar rows, buttons, inputs, composer (`Ask anything`) |
| `--text-micro` | `12px / 16px` | `400 / 500` | `0em` | Quiet metadata, footnotes, inspector bullets |
| `--text-code` | `12.5px / 20px` | `400` | `0em` | `--font-mono` code blocks, diffs, terminal |

### The Two-Tone Inline Pattern (Deck Slides 5–6)
Replace stacked `Title + Description Paragraph` with a single `Inter` line using brightness contrast:

```html
<p class="oa-inline-pair">
  <span class="oa-ink-primary">Local models</span>
  <span class="oa-ink-muted">run on your GPU at $0</span>
</p>
```

---

## 2. Color & Surface Architecture

### 2.1 Obsidian Surface Ladder (Default Dark)

| Token | Value | Role |
|---|---|---|
| `--oa-void` | `#000000` | Primary OLED ground (page, idle canvas, marketing, window frame) |
| `--oa-surface-0` | `#09090B` | Sidebar plane, primary device/panel body |
| `--oa-surface-1` | `#0E0E11` | Composer pill, subtle elevated cards, inspector background |
| `--oa-surface-2` | `#141418` | Hover fill, active row wash, pressed control |
| `--oa-surface-3` | `#1C1C21` | Active segment, selected chip, input focus fill |

### 2.2 Specular Hairline Borders
No heavy borders or drop shadows. Separation comes from `1px` translucent rims:

| Token | Value | Role |
|---|---|---|
| `--oa-hairline` | `rgba(255, 255, 255, 0.08)` | Default card/panel/composer border, rail & spline strokes |
| `--oa-hairline-subtle` | `rgba(255, 255, 255, 0.05)` | Internal row dividers (e.g., Deck Slide 4 inspector divider) |
| `--oa-hairline-strong` | `rgba(255, 255, 255, 0.16)` | Hovered control border, focus ring boundary |
| `--oa-specular-top` | `linear-gradient(180deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.03) 100%)` | Machined obsidian rim on primary containers & device frames |

### 2.3 Ink Ladder (Perceptual Contrast on `#000000` / `#09090B`)

| Token | Value | Contrast on `#000` | Role |
|---|---|---:|---|
| `--oa-ink-primary` | `#F5F5F7` | `19.4:1` (AAA) | Active titles, primary inline leads, active icons, solid button bg |
| `--oa-ink-body` | `#A1A1A6` | `8.1:1` (AAA) | Assistant prose, readable body text |
| `--oa-ink-muted` | `#6E6E73` | `4.2:1` | Inline qualifiers, inactive sidebar items, muted icons |
| `--oa-ink-faint` | `#48484D` | — | Placeholders (`Ask anything`), disabled controls, rail lines |
| `--oa-ink-inverse` | `#09090B` | `19.4:1` | Text/icons on primary `#F5F5F7` solid buttons |

### 2.4 Ring-Only Semantic Accents (Strict Restraint)
Color is **never** used for decorative buttons, link underlines, or loud filled pill backgrounds. Semantic color appears **exclusively** as a `1.25px` stroke on a `10–12px` Ring glyph (`○`), a `6px` status dot, or a `12px` inline icon (Deck Slides 4–6):

| Semantic | Hex | Usage |
|---|---|---|
| `--oa-sem-ok` | `#4ADE80` | Completed / active / connected (`✓`, emerald ring — Slide 4 & 5) |
| `--oa-sem-alert` | `#F06458` | Error / destructive / urgent attention (coral ring — Slide 4 & 6) |
| `--oa-sem-info` | `#7AA2C4` | Subagent / secondary graph node / info (ice-blue ring — Slide 4) |
| `--oa-sem-warn` | `#F59E0B` | Pending approval / low credits / paused |

### 2.5 Clean Light Mode Parity
Light mode preserves identical geometry, `Inter` hierarchy, and icon-centric restraint:
- `--oa-void: #FFFFFF`, `--oa-surface-0: #FAFAFB`, `--oa-surface-1: #F4F4F6`, `--oa-hairline: rgba(0,0,0,0.08)`, `--oa-ink-primary: #09090B`, `--oa-ink-body: #3F3F46`, `--oa-ink-muted: #71717A`.

---

## 3. Iconography & The Ring Grammar

### 3.1 Stroke & Sizing Spec
Every UI icon in `packages/ui/src/Icon.ts` follows one strict geometric standard (matching `OA-Device.png`):
- **Style:** Minimal monochrome outline (`fill: none`, `stroke: currentColor`).
- **Stroke width:** `1.25px` (at `16px` viewBox `0 0 24 24` use `stroke-width="1.5"` so rendered visual weight is `~1.25px`). Rounded caps & joins (`stroke-linecap="round"`, `stroke-linejoin="round"`).
- **Sizes:** `14px` (inline/compact), `16px` (standard nav/controls), `20px` (mobile touch / primary triggers).
- **Touch targets:** Minimum `36×36px` desktop, `44×44px` mobile (even when the visible glyph is `16px`).

### 3.2 The Universal Ring Component (`<RingGlyph />`)
A first-class `@openagentsinc/ui` primitive replacing avatars, status pills, and spinners across sidebar rows, timeline rails, and graph nodes:

| State | Visual | Animation | Where Used |
|---|---|---|---|
| `idle` | `10px` hollow circle, `1.25px` `--oa-ink-faint` | None | Resting sidebar thread, pending timeline step |
| `working` | `10px` 270° open arc, `1.25px` `--oa-ink-primary` | `1.1s` smooth rotation | Active `Coding..` / `Running..` step |
| `active` | `10px` solid dot or crisp white ring | None | Selected thread / current node |
| `semantic` | `10px` hollow circle, `1.25px` semantic stroke | None | Connected (`#4ADE80`), alert (`#F06458`), branch (`#7AA2C4`) |
| `mark` | Brushed monochrome torus (`OpenAgentsMark`) | Subtle sheen | App icon, top-left brand, idle orb trigger |

### 3.3 Canonical Chrome Icon Vocabulary
Use **these icons instead of words** across all surfaces:

| Action / Concept | Icon | Label Policy |
|---|---|---|
| New thread / agent | `+` (`plus`) | `+ New` in sidebar; icon-only in compact header |
| Toggle sidebar | `<` / `>` (`chevron-left` / `chevron-right`) | **Icon-only** (`aria-label` only) |
| Overflow / secondary controls | `···` (`more-horizontal`) | **Icon-only** — hides secondary actions & technical details |
| Voice input / mode | `waveform` (`audio-lines`) | **Icon-only** inside composer left slot |
| Send / submit | `↑` (`arrow-up`) | **Icon-only** inside composer right slot |
| Stop streaming | `■` (`square`, `10px`) | **Icon-only** replacing `↑` during active turn |
| Profile / Account | `○` (`circle` / avatar) | `Profile` (1 word) in sidebar footer |
| Settings | `sliders` (`sliders`) | `Settings` (1 word) in sidebar footer |
| Usage & USD Credits *(v1.0)* | `gauge` / `layers` | `Credits` (1 word; `$48.72` tabular readout on right) — *no Bitcoin/sats/Wallet in v1.0 UI* |
| Attachments / context | `+` or `paperclip` | **Icon-only** behind composer left trigger |

---

## 4. Layout, Geometry & Motion

### 4.1 Spacing & Radii
- **Grid:** `4px` base unit (`8, 12, 16, 20, 24, 32, 48, 64`). Generous outer margins (`24px` mobile, `32–48px` desktop) protect the obsidian void.
- **Corner Radii:**
  - `0px` — Hairline dividers, full-bleed rails.
  - `8px` — Compact controls, row hover washes, inputs.
  - `12px` — Inspector cards (Deck Slide 4), modals, menus.
  - `18–20px` — Floating composer pill (`OA-Device.png` bottom bar).
  - `9999px` — Ring glyphs, orb trigger, circular avatars.

### 4.2 Motion Principles
- **Critically damped only (`bounce: 0`):** `cubic-bezier(0.22, 1, 0.36, 1)` (swift exit, silent landing).
- **Durations:** `140ms` hover/opacity shift · `220ms` sidebar slide / inspector reveal · `1100ms` active ring sweep.
- **Presence Orb:** Smooth organic liquid-chrome deformation in pure black space; degrades to a calm breathing brushed torus ring under `prefers-reduced-motion: reduce`.

---

## 5. Canonical Screen Blueprints

### 5.1 Sidebar / Navigation (`OA-Device.png` Left)
- **Top row:** `+ New` (left) + `<` collapse chevron (right).
- **Body:** Flat list of `○` + concise thread/agent titles (`13px Inter`, `#A1A1A6`, hover `#F5F5F7`). No timestamps, no model badges, no subtitles, no horizontal dividers between rows.
- **Footer (3 items max):** `○ Profile`, `sliders Settings`, `Credits` (with quiet tabular `$48.72` on hover or right edge).

### 5.2 Idle / Voice Presence Screen (`OA-Device.png` Center)
- **Top-left:** `>` expand sidebar chevron.
- **Center:** Liquid obsidian/chrome **Orb** in pure `#000000`.
- **Bottom:** Centered machined Ring voice button + bottom-right `···` overflow (to switch to text or pick an agent).
- **Visible words:** **0** (or optional whisper-quiet `New conversation` / `Ask anything` on text-first desktop).

### 5.3 Active Thread & Execution Rail (`OA-Device.png` Right)
- **Header:** `>` chevron + thread title (`15px Inter`, `#F5F5F7`). Zero toolbar icon soup; secondary actions live behind a single right `···`.
- **Messages:** Bubble-free `Inter` `14px/22px` in `#A1A1A6` (assistant) and `#F5F5F7` (user). No avatars, no role labels, no boxes.
- **Execution Rail:** `1px` vertical hairline (`--oa-hairline`) on the left connecting `◠` (active) and `○` (complete/next) steps with **2-word titles** (`Coding agent..`, `Running tests..`, `Opening PR..`). Clicking a step expands tool output inline (Layer 1).
- **Composer Pill:** Single `48px` dark bar (`--oa-surface-1`, `1px` `--oa-hairline`, `radius: 18px`): left `waveform` icon, placeholder `Ask anything`, right `↑` arrow. Model/folder selectors sit as whisper-quiet ghost icons or inside `···` — never colorful pill clusters.

### 5.4 Spatial Graph & Inspector (`OpenAgents-Deck.pdf` Slide 4)
- **Left rail:** Minimal mode list (`12px Inter`, active item highlighted `#F5F5F7` with `1px` horizontal tick).
- **Center canvas:** Radial `#000000` graph with subtle concentric halo (`#0D0D0F`), central machined Ring, and `1px` Bezier splines branching to `○` nodes.
- **Right inspector (Layer 1, on-demand only):** `260px` obsidian card (`--oa-surface-1`, `1px` `--oa-hairline`, `12px` radius):
  - `○ Node Name` + `1px` divider
  - ≤ 4 concise bullets (`≤ 5` words each)
  - 1 single-line summary (`≤ 12` words)
  - 1 full-width state button (`✓ Added`, `Connect`, `Run`)

### 5.5 Settings & Configuration (Anti-Bloat Contract)
- **Flat hairline rows**, not stacked boxes-inside-boxes.
- **No mandatory section subtitles.** `SettingsSectionHeader.description` becomes optional and defaults to omitted.
- **Two-tone inline pattern:** `GitHub` `#F5F5F7` · `@atlantispleb` `#6E6E73` on left; single ghost button `Disconnect` on right.
- **Advanced / technical fields** (manifest YAML, OTLP endpoints, swarm upload limits, cipher specs) stay collapsed behind a single `Advanced` disclosure or `···`.

### 5.6 Public Website (`openagents.com` — Deck Slides 1, 2, 5, 6, 8)
- **Hero (`/`):** Pure `#000000`, machined Ring mark, 4–6 word `Inter` display headline (`One agent. Every device.`), 1-line subtitle (`≤ 14` words), single OS-detected download row, quiet secondary links.
- **Feature & Pricing Sections (`/`, `/pricing`, `/about`):** Adopt the **Deck Slide 5–6 Radial Spline Layout** — central OpenAgents Ring branching via `1px` Bezier curves into 4–6 **two-tone single-line statements** (`Local` `free forever, bring your own keys` · `Cloud` `pay-as-you-go USD credits`). Zero 4-column enterprise prose tables.

---

## 6. `@openagentsinc/ui` Implementation Contracts

To enforce this system structurally in code (not just taste):

1. **Typography base (`packages/ui/styles/variables-semantic.css` & `tokens-standalone.css`):**
   - Bundle/load `Inter Variable` and put `"Inter Variable", "Inter"` first in `--font-sans`.
   - Remove unnecessary `--font-mono` overrides on non-code chrome in `ai-elements.css` and `app-shell.css`.
2. **Obsidian default theme (`packages/ui/styles/color-themes.css` & `packages/ui/src/Theme.ts`):**
   - Set default ground to `#000000` (`--oa-void`) with `#09090B` / `#0E0E11` obsidian planes and `rgba(255,255,255,0.08)` hairlines.
3. **New core primitives (`packages/ui/src/`):**
   - `RingGlyph.ts` (`idle | working | active | semantic`, `10–14px`, `1.25px` stroke).
   - `ExecutionRail.ts` (`1px` vertical rail + `RingGlyph` + 2-word phase label + collapsible Layer-1 details).
   - `PresenceOrb.ts` (GPU/CSS liquid obsidian orb + reduced-motion torus fallback).
   - `InlinePair.ts` (`primary` + `muted` two-tone single-line typography helper).
4. **Anti-wordiness API guards:**
   - Make `SettingsSectionHeader.description` optional (delete redundant subtitles).
   - Cap `Badge` count to **≤ 1** per card header (prefer `RingGlyph` semantic stroke instead of badges).
   - Gate all UI PRs with `pnpm audit:wordiness --baseline docs/audits/2026-12-07-ui-wordiness-baseline.json --max-words <ratchet>`.

---

## 7. Cross-Platform Parity

| Surface | Shell | How Obsidian & Inter Applies |
|---|---|---|
| **Web (`apps/web`)** | `@effect/ui` + Tailwind | Directly consumes `packages/ui/styles/` + `Inter Variable` |
| **Desktop (`apps/desktop`)** | Electron + `apps/web` renderer | Identical renderer; frameless `#000000` macOS/Windows titlebar (`windowBackgroundHex: "#000000"`) |
| **iOS (`apps/ios`)** | SwiftUI + `apps/web` WKWebView | Directly matches `OA-Device.png` 3-screen mobile ergonomics (390px, `44px` touch targets, `0`-word voice orb screen) |
| **Android (`apps/android`)** | WebView + `apps/web` mobile bundle | Identical mobile bundle, pure OLED `#000000` navigation/status bars |
