# 02 — CSS Design Tokens, Cascade Layers & Verbatim Rules

Linear's production stylesheet (`style-jc1B44gP.css`, **`773,356` bytes** decompressed / `166,133` bytes Brotli) is a hybrid of **StyleX** atomic classes (`priority1`–`priority12` layers, `--sx-*` hashed tokens, `--x-*` dynamic inline vars) and **`150` CSS Module files** (`._name_hash_line`).

---

## 1. CSS Cascade `@layer` Contract

Declared at the top of `style-jc1B44gP.css`:

```css
@layer reset, base, app.base, priority1;
/* Followed sequentially by @layer priority2 { ... } through @layer priority12 { ... } */
```

| Layer | Purpose | Size / Contents |
| --- | --- | --- |
| **`reset`** | Minimal Meyer-style box-sizing & zero-margin reset (`854 B`). | `*, :before, :after { box-sizing: border-box }`, inherit fonts/weights, `body { line-height: 1 }`. |
| **`base`** | Global `@font-face` declarations, `:root` typography/motion/speed scales, focus-visible ring, selection colors, inline `code` chip rules (`5,170 B`). | Static scale tokens shared by both Orbiter and app chrome. |
| **`app.base`** | Obtrusive scrollbar styling (`body.layoutScrollbarObtrusive`), desktop cursor discipline (`--pointer`), and asymmetric link hover transitions (`2,649 B`). | App-level defaults that never override StyleX utilities. |
| **`priority1`..`priority12`** | StyleX compiled atomic utility rules (ordered by property specificity — shorthands in lower priorities, longhands and pseudo-states in higher priorities). | Bulk of the `773 KiB` stylesheet. |
| *(Unlayered)* | CSS Modules (`150` modules, `1,075` selectors) and ProseMirror `.editor` / `.nodeview-*` rules. | Overrides layered utilities cleanly without `!important` wars. |

### Custom Property Namespace Breakdown (`1,137` Unique `--*` Variables)

`style-jc1B44gP.css` defines `756` unique custom properties and references `1,020` (`381` are injected dynamically at runtime by Orbiter's `ThemeProvider` or inline StyleX `--x-*` bindings):

| Namespace | Unique Vars | Role |
| --- | --- | --- |
| **`--sx-*`** | `331` | StyleX `defineVars` hashed theme tokens (Orbiter colors, shadows, inputs, fonts, layout). |
| **`--x-*`** | `237` | StyleX dynamic runtime style props (`--x-backgroundColor`, `--x-fill`, `--x---icon-color`, etc.). |
| **`--editor-*`** | `120` | ProseMirror editor typography, block spacing, callouts, diffs, comments, highlights, syntax tokens. |
| **`--diff-*`** | `48` | Code diff viewer gutter, inline highlight padding, addition/deletion surfaces. |
| **`--mdp-*`** | `22` | Media / document preview player tokens. |
| **`--font-*`** | `21` | Font families (`regular`, `monospace`, `emoji`), 13 sizes, 5 weights. |
| **`--mention-*`** | `21` | Inline `@mention`, `#issue`, and file chip colors & geometry. |
| **`--ease-*`** | `18` | Complete Penner easing curve library (quad, cubic, quart, quint, expo, circ × in/out/in-out). |
| **`--settings-*` / `--insight-*` / `--dp-*`** | `48` | Settings layout, Insights charts, DatePicker tokens. |
| **`--color-*`** | `13` | Legacy/bridge semantic surface, border & text tokens (`primary`..`quinary`). |
| **`--agent-*`** | `11` | Agent conversation panel width (`80ch`), composer outset, scroll timeline, diff highlight. |
| **`--speed-*` / `--focus-*` / `--scrollbar-*`** | `15` | Transition durations, focus ring, thin scrollbar metrics. |

---

## 2. Verbatim `@layer base` & Typography System

### 2.1 `@font-face` Declarations (Verbatim Highlights)

```css
/* Upright emoji hack: prevents italic text from slanting emoji glyphs */
@font-face {
  font-family: Linear Upright Emoji;
  font-style: italic;
  src: local(Apple Color Emoji), local(Segoe UI Emoji), local(Twemoji Mozilla), local(Noto Color Emoji);
  unicode-range: U+200D, U+2139, U+231A-231B, ...;
}

/* Inter Variable v4.1 — explicitly excludes U+2B1C (White Large Square) so emoji fallback works */
@font-face {
  font-family: Inter Variable;
  font-weight: 100 900;
  font-display: swap;
  font-style: normal;
  src: url(https://static.linear.app/fonts/InterVariable.woff2?v=4.1) format("woff2");
  unicode-range: U+0-2B1B, U+2B1D-10FFFF;
}
@font-face {
  font-family: Inter Variable;
  font-weight: 100 900;
  font-display: swap;
  font-style: italic;
  src: url(https://static.linear.app/fonts/InterVariable-Italic.woff2?v=4.1) format("woff2");
  unicode-range: U+0-2B1B, U+2B1D-10FFFF;
}

/* Berkeley Mono Variable v3.2 for code, diffs, issue IDs, and keyboard shortcuts */
@font-face {
  font-family: Berkeley Mono;
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: url(https://static.linear.app/fonts/Berkeley-Mono-Variable.woff2?v=3.2) format("woff2");
}

/* Dedicated Thai script fallback locked to weight 450 */
@font-face {
  font-family: Linear Thai;
  font-weight: 450;
  font-display: swap;
  font-style: normal;
  src: local(Thonburi), local(Thonburi-Regular), local(Sukhumvit Set), local(Tahoma), local(Garuda), local(Noto Sans Thai);
  unicode-range: U+E00-E7F;
}
/* + 22 KaTeX_* @font-face declarations for inline/block LaTeX math */
```

### 2.2 Verbatim `:root` Static Scale Tokens (`@layer base`)

```css
:root {
  --electron-control-region: none;
  --font-monospace: "Berkeley Mono", "SFMono Regular", Consolas, "Liberation Mono", Menlo, Courier, monospace;
  --font-regular: "Inter Variable", "SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, "Open Sans", "Helvetica Neue", "Linear Thai", sans-serif;
  --font-emoji: "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Segoe UI", "Twemoji Mozilla", "Noto Color Emoji", "Android Emoji";

  /* Asymmetric hover & transition speeds */
  --speed-highlightFadeIn: 0s;
  --speed-highlightFadeOut: .15s;
  --speed-quickTransition: .1s;
  --speed-regularTransition: .25s;
  --speed-slowTransition: .35s;

  /* Type scale (11px -> 36px) */
  --font-size-micro: .6875rem;      /* 11px (rounds up to 12px on 1x non-Retina!) */
  --font-size-microPlus: .6875rem;  /* 11px */
  --font-size-mini: .75rem;         /* 12px */
  --font-size-miniPlus: .75rem;     /* 12px */
  --font-size-small: .8125rem;      /* 13px — primary UI density size */
  --font-size-smallPlus: .8125rem;  /* 13px */
  --font-size-regular: .9375rem;    /* 15px — prose / editor body */
  --font-size-regularPlus: .9375rem;/* 15px */
  --font-size-large: 1.125rem;      /* 18px */
  --font-size-largePlus: 1.125rem;  /* 18px */
  --font-size-title3: 1.25rem;      /* 20px */
  --font-size-title2: 1.5rem;       /* 24px */
  --font-size-title1: 2.25rem;      /* 36px */

  /* Variable font weight scale — note 450 normal! */
  --font-weight-light: 300;
  --font-weight-normal: 450;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;

  --radius-rounded: 9999px;

  /* 18 Penner easing curves */
  --ease-in-quad: cubic-bezier(.55, .085, .68, .53);
  --ease-in-cubic: cubic-bezier(.55, .055, .675, .19);
  --ease-in-quart: cubic-bezier(.895, .03, .685, .22);
  --ease-in-quint: cubic-bezier(.755, .05, .855, .06);
  --ease-in-expo: cubic-bezier(.95, .05, .795, .035);
  --ease-in-circ: cubic-bezier(.6, .04, .98, .335);
  --ease-out-quad: cubic-bezier(.25, .46, .45, .94);
  --ease-out-cubic: cubic-bezier(.215, .61, .355, 1);
  --ease-out-quart: cubic-bezier(.165, .84, .44, 1);
  --ease-out-quint: cubic-bezier(.23, 1, .32, 1);
  --ease-out-expo: cubic-bezier(.19, 1, .22, 1);
  --ease-out-circ: cubic-bezier(.075, .82, .165, 1);
  --ease-in-out-quad: cubic-bezier(.455, .03, .515, .955);
  --ease-in-out-cubic: cubic-bezier(.645, .045, .355, 1);
  --ease-in-out-quart: cubic-bezier(.77, 0, .175, 1);
  --ease-in-out-quint: cubic-bezier(.86, 0, .07, 1);
  --ease-in-out-expo: cubic-bezier(1, 0, 0, 1);
  --ease-in-out-circ: cubic-bezier(.785, .135, .15, .86);
}

/* Non-Retina 1x display legibility guard: round 11px up to 12px */
@supports (font-size: round(up, 1rem, 1px)) {
  @media not all and (-webkit-min-device-pixel-ratio: 2),
         not all and (min-resolution: 192dpi) {
    :root {
      --font-size-micro: round(up, .6875rem, 2px);
      --font-size-microPlus: round(up, .6875rem, 2px);
    }
  }
}
```

---

## 3. All 12 StyleX `defineVars` Groups (`startup-entry.DvUyLPRT.js`)

Orbiter exposes its tokens to components via 12 strongly-typed StyleX variable groups, populated dynamically by `Cr(theme)`:

| Var Group Hash | Exported Variables |
| --- | --- |
| **`Gn` (Orbiter Colors)** | All `87+` semantic LCH tokens (`bgSub`..`bgFocus`, `bgBorder*`, `label*`, `control*`, `conversation*`, `teal*`..`purple*`). |
| **`sx-1g0ld38` (Shadows)** | `focus`, `color`, `border`, `low`, `medium`, `high`, `inset`. |
| **`sx-18yeszy` (Inputs)** | `inputPadding` (`6px 12px`), `inputPaddingBlock` (`6px`), `inputPaddingInline` (`12px`), `inputBackground` (`bgBase`), `inputBorder` (`1px solid bgBorder`), `inputBorderRadius` (`8px`), `inputFontSize` (`0.8125rem`). |
| **`sx-id5b6m` (Metrics)** | `thinPixel` (`0.5px` on `>= 2dppx`, else `1px`), `modalMargin`. |
| **`sx-10sn7k` (Focus Ring)** | `--focus-ring-color`, `--focus-ring-width`, `--focus-ring-outline` (`var(--focus-ring-width) solid var(--focus-ring-color)`). |
| **`sx-1jxicwi` (Selection)** | `--selection-bg` (`color-mix(in srgb, labelMuted 36%/20%, transparent)`), `--selection-bg-active` (`color-mix(in srgb, focusColor 40%, transparent)`). |
| **`sx-ysufoa` (Inline Chips)** | `--inline-chip-bg` (`rgba(255,255,255,0.075)` dark / `lch(20% 0 0 / 0.05)` light), `--inline-chip-border-color` (`bgBorderSolidThin`), `--inline-chip-border-width` (`thinPixel`), `--inline-chip-radius`. |
| **`sx-lkl6f9` (Cursors)** | `--pointer`, `--external`, `--zoom-in`, `--zoom-out`. |
| **`sx-1ljrytt` (Links)** | `--link-text-decoration`. |
| **`sx-1eduqi0` (Scrollbars)** | `--scrollbar-width`. |
| **`sx-v4vkl` (Fonts)** | `monospace`, `regular`, `emoji`. |
| **`sx-fia12c` (Icons)** | `--icon-color`, `--icon-default-color`, `--icon-replacement-color`. |
| **`sx-1of8n0` (Header)** | `contentHeaderHeight`, `--header-height`. |

---

## 4. Signature CSS Techniques (Verbatim)

### 4.1 Desktop Cursor Discipline & Asymmetric Link Hover (`@layer app.base`)

```css
/* Native desktop feel: default arrow cursor for in-app buttons & internal links */
a, button, input[type=checkbox], select, [onclick] {
  cursor: var(--pointer);
}
/* Hand pointer ONLY for external URLs and mailto */
a[href*="//"]:not([href*=linear\.app]):not([href*=linear\.dev]),
a[href^=mailto\:], a[target=external], a[target=_blank] {
  cursor: pointer;
}
/* Instant snap-on hover (0s), smooth 150ms fade-out */
a {
  color: var(--app-link-color);
  transition-property: color;
  transition-duration: var(--speed-highlightFadeOut);
}
@media (any-hover: hover) and (any-pointer: fine) {
  a:hover { transition-duration: var(--speed-highlightFadeIn); }
}
```

### 4.2 Multi-Line Inline Code & Mention Chips (`@layer base`)

```css
code:not(pre code) {
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
  background-color: var(--color-bg-quaternary);
  border: 1px solid var(--color-border-primary);
  border-radius: .2em;
  padding: .15em .25em;
  font-size: .875em;
  line-height: 1.3;
}
/* Rounded-mentions mode uses inset thinPixel box-shadow instead of layout-shifting 1px border */
:root[data-rounded-mentions] code:not(pre code) {
  border-radius: calc(var(--inline-chip-radius) / .875);
  background-color: var(--inline-chip-bg);
  box-shadow: 0 0 0 var(--inline-chip-border-width) var(--inline-chip-border-color) inset;
  border: none;
}
```

### 4.3 Callout Tinting & Agent Change Highlights

```css
/* Callout surface & border derived from a single --callout-color accent */
--callout-accent: var(--callout-color, #26b5ce);
--callout-tinted: color-mix(in srgb, var(--callout-accent) var(--editor-callout-bg-mix, 2%), transparent);
--callout-border: color-mix(in srgb, var(--callout-accent) var(--editor-callout-border-mix, 20%), transparent);

/* Live AI agent edit highlight in ProseMirror */
._sharedEditor_6d1pe_1 .agent-changes-highlight-change {
  background-color: var(--agent-highlight-active);
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
  border-radius: 3px;
  transition: background-color .15s ease-out;
}
._sharedEditor_6d1pe_1 [data-agent-changes-highlight-mode=previous] .agent-changes-highlight-change {
  background-color: var(--agent-highlight-previous);
}
```

### 4.4 CSS Scroll-Driven Timelines (Zero-JS Scroll Shadows)

Linear replaces `onScroll` React state with native CSS Scroll Timelines for both the Agent Conversation viewport and horizontally scrollable tables:

```css
.sx-aswsj3 { scroll-timeline-name: --agent-conversation-scroll; }
.sx-xicjvb { timeline-scope: --agent-conversation-scroll; }

@keyframes tableScrollFadeStartIn {
  0% { --table-scroll-fade-start: 0px; }
  to { --table-scroll-fade-start: 32px; }
}
@keyframes tableScrollFadeEndOut {
  0% { --table-scroll-fade-end: 32px; }
  to { --table-scroll-fade-end: 0px; }
}
```

---

## 5. Verbatim Named `@keyframes` (`style-jc1B44gP.css`)

Alongside `141` StyleX-generated `sx-*-B` keyframes, Linear defines `15` semantic keyframes for editor cursors, diff flashes, streaming Markdown, and smooth row insertion:

```css
@keyframes editor-diff-code-addition-color-change {
  0%   { background-color: #0000; }
  70%  { background-color: var(--editor-diff-code-addition-40); }
  to   { background-color: var(--editor-diff-code-addition-30); }
}
@keyframes editor-diff-code-removal-color-change {
  0%   { background-color: #0000; }
  70%  { background-color: var(--editor-diff-code-removal-40); }
  to   { background-color: var(--editor-diff-code-removal-30); }
}
@keyframes _ProseMirror-cursor-blink_1qkz4_1 { to { visibility: hidden; } }
@keyframes _blink_1qkz4_1 {
  0%, 49% { border-color: currentColor; }
  50%, to { border-color: #0000; }
}
@keyframes _mdStreamFadeIn_18nqr_1 { 0% { opacity: 0; } to { opacity: 1; } }
@keyframes tableDropIndicatorFadeIn { 0% { opacity: 0; } to { opacity: 1; } }
@keyframes columnResizeHandleFadeIn { 0%, 50% { opacity: 0; } to { opacity: 1; } }
@keyframes suspenseFadeIn { 0% { opacity: 0; } to { opacity: 1; } }
@keyframes bootstrapFadeIn { 0% { opacity: 0; } }
@keyframes new-line-caret-blink { to { visibility: hidden; } }
@keyframes editor-collab-cursor-fade-out { 0% { opacity: 1; } to { opacity: 0; scale: .75; } }
@keyframes _newLabelRowEnter_1t4db_1 {
  0% { opacity: 0; height: 0; overflow: clip; }
  to { overflow: clip; }
}
@keyframes _newLabelRowLeave_1t4db_1 {
  0% { overflow: clip; }
  to { opacity: 0; height: 0; overflow: clip; }
}
```
