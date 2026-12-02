# 08 — Exact CSS Design Tokens, Verbatim Rules & Motion Physics

This reference records the **exact CSS custom properties, verbatim structural selectors, Retina hairline math, focus-halo shadows, scroll-driven masks, and `@keyframes` motion curves** extracted directly from `/Applications/Claude.app` **`18.19841.1`** (`ion-dist.asar/assets/v1/c6a992d55-zG31He7P.css` `2.24 MB` + `shared-styles-OWUhHWzr.css` `159 KB`), paired with the clean-room CSS architecture in `~/work/opendesktop/apps/desktop/src/styles/app.css`.

> [!NOTE]
> Use these exact structural rules, spacing formulas, focus rings, and motion curves to reproduce the *feel* of Claude Desktop cleanly. Substitute OpenAgents' own palette and open fonts (**Geist**, **Geist Mono**, **Inter**, **Newsreader**) for any proprietary Anthropic branding or font binaries.

---

## 1. `@ant/cds` Primitive Neutral, Alpha & Surface Scales

### 1.1 Complete 35-Step Gray Scale (`--cds-gray-*`)
Claude Design System uses **10-step micro-increments at both extremes** (`0..100` for light elevations and `800..900` for dark elevations) so dark-mode surfaces separate cleanly without harsh white borders:

```css
/* Extracted verbatim from ion-dist.asar/assets/v1/c6a992d55-zG31He7P.css */
:root {
  /* Light micro-steps (10-unit intervals) */
  --cds-gray-0: #fff;
  --cds-gray-10: #fcfcfc;
  --cds-gray-20: #f9f9f9;
  --cds-gray-30: #f6f6f6;
  --cds-gray-40: #f3f3f3;
  --cds-gray-50: #efefef;
  --cds-gray-60: #ececec;
  --cds-gray-70: #e9e9e9;
  --cds-gray-80: #e6e6e6;
  --cds-gray-90: #e3e3e3;
  --cds-gray-100: #e0e0e0;

  /* Mid-range (50-unit intervals) */
  --cds-gray-150: #d1d1d1;
  --cds-gray-200: #c2c2c2;
  --cds-gray-250: #b3b3b3;
  --cds-gray-300: #a4a4a4;
  --cds-gray-350: #959595;
  --cds-gray-400: #878787;
  --cds-gray-450: #797979;
  --cds-gray-500: #6b6b6b;
  --cds-gray-550: #5e5e5e;
  --cds-gray-600: #515151;
  --cds-gray-650: #444;
  --cds-gray-700: #383838;
  --cds-gray-750: #2c2c2c;

  /* Dark micro-steps (10-unit intervals) */
  --cds-gray-800: #202020;
  --cds-gray-810: #1e1e1e;
  --cds-gray-820: #1c1c1c;
  --cds-gray-830: #1a1a1a;
  --cds-gray-840: #181818;
  --cds-gray-850: #151515;
  --cds-gray-860: #131313;
  --cds-gray-870: #111;
  --cds-gray-880: #0f0f0f;
  --cds-gray-890: #0d0d0d;
  --cds-gray-900: #0b0b0b;
}
```

### 1.2 CSS Color 5 Relative Alpha Scale (`--cds-alpha-*`) & Elevation Tiers
Borders, inactive ink, and dividers derive from `--cds-neutral-900` via CSS relative color syntax, plus four semantic elevation surfaces:

```css
:root {
  --cds-alpha-0: hsl(from var(--cds-neutral-900) h s l / 0%);
  --cds-alpha-1: hsl(from var(--cds-neutral-900) h s l / 5%);
  --cds-alpha-2: hsl(from var(--cds-neutral-900) h s l / 10%);
  --cds-alpha-3: hsl(from var(--cds-neutral-900) h s l / 20%);
  --cds-alpha-4: hsl(from var(--cds-neutral-900) h s l / 35%);
  --cds-alpha-5: hsl(from var(--cds-neutral-900) h s l / 50%);
  --cds-alpha-6: hsl(from var(--cds-neutral-900) h s l / 60%);
  --cds-alpha-7: hsl(from var(--cds-neutral-900) h s l / 70%);
  --cds-alpha-8: hsl(from var(--cds-neutral-900) h s l / 85%);
  --cds-alpha-9: hsl(from var(--cds-neutral-900) h s l / 95%);

  /* Semantic elevation tiers (Light -> Dark) */
  --cds-surface-0: var(--cds-gray-20);      /* Dark: var(--cds-gray-900) #0b0b0b */
  --cds-surface-1: var(--cds-gray-10);      /* Dark: var(--cds-gray-850) #151515 */
  --cds-surface-2: var(--cds-gray-0);       /* Dark: var(--cds-gray-830) #1a1a1a */
  --cds-surface-3: var(--cds-gray-0);       /* Dark: var(--cds-gray-800) #202020 */
  --cds-surface-panel: var(--cds-surface-2);
  --cds-surface-popover: var(--cds-surface-3);

  /* Git status borders (40% sRGB mix for diff badges & file rows) */
  --cds-border-git-added: color-mix(in srgb, var(--cds-text-git-added) 40%, transparent);
  --cds-border-git-closed: color-mix(in srgb, var(--cds-text-git-closed) 40%, transparent);
  --cds-border-git-conflicting: color-mix(in srgb, var(--cds-text-git-conflicting) 40%, transparent);
  --cds-border-git-draft: color-mix(in srgb, var(--cds-text-git-draft) 40%, transparent);
}
```

---

## 2. Typography Scale, `rem` Scaling & Variable-Font `GRAD` Rules

Every text size multiplies by `--cds-rem-scale` (default `1`) so user density settings (`Compact` / `Default` / `Comfortable`) scale uniformly without breaking line-height grids:

```css
:root {
  --cds-font-size-display:    calc(1.75rem * var(--cds-rem-scale, 1));    /* 28px */
  --cds-leading-display:      calc(2.25rem * var(--cds-rem-scale, 1));    /* 36px */

  --cds-font-size-page-title: calc(1.5rem * var(--cds-rem-scale, 1));     /* 24px */
  --cds-leading-page-title:   calc(2rem * var(--cds-rem-scale, 1));       /* 32px */

  --cds-font-size-title:      calc(1.375rem * var(--cds-rem-scale, 1));   /* 22px */
  --cds-leading-title:        calc(1.75rem * var(--cds-rem-scale, 1));    /* 28px */

  --cds-font-size-heading:    calc(.9375rem * var(--cds-rem-scale, 1));   /* 15px */
  --cds-leading-heading:      calc(1.25rem * var(--cds-rem-scale, 1));    /* 20px */

  --cds-font-size-prose:      .9375rem;                                   /* 15px (compact: 13px) */
  --cds-leading-prose:        calc(var(--cds-font-size-prose) * 1.6);     /* 24px */

  --cds-font-size-body:       calc(.875rem * var(--cds-rem-scale, 1));    /* 14px */
  --cds-leading-body:         calc(1.25rem * var(--cds-rem-scale, 1));    /* 20px */

  --cds-font-size-code:       calc(.8125rem * var(--cds-rem-scale, 1));   /* 13px */
  --cds-leading-code:         calc(1.1875rem * var(--cds-rem-scale, 1));  /* 19px */

  --cds-font-size-footnote:   calc(.8125rem * var(--cds-rem-scale, 1));   /* 13px */
  --cds-leading-footnote:     calc(1.0625rem * var(--cds-rem-scale, 1));  /* 17px */

  --cds-font-size-caption:    calc(.75rem * var(--cds-rem-scale, 1));     /* 12px */
  --cds-leading-caption:      calc(1.0625rem * var(--cds-rem-scale, 1));  /* 17px */

  /* Prevents iOS/WebKit auto-zoom on focused inputs */
  --cds-font-size-text-entry-floor: 16px;

  /* Variable-font optical grade axis (dark-mode weight compensation without reflow) */
  --cds-font-grad-semibold: 180;
  --cds-font-grad-bold: 200;
}

.font-claude-response-body {
  font-family: var(--font-claude-response);
  font-size: var(--cds-font-size-prose);
  font-weight: var(--cds-font-weight-regular);
  line-height: var(--cds-leading-prose);
  --cds-font-axis-wght: var(--cds-font-axis-wght-body, var(--cds-font-axis-wght-regular));
  font-variation-settings: var(--font-opsz-axis,) var(--cds-font-axis-wght,) "GRAD" var(--cds-font-grad, 0);
}

.code-block__code code {
  overflow-wrap: anywhere;
  white-space: pre-wrap !important;
}
.code-block pre:not([data-cds-theme] *) {
  box-shadow: inset 0 0 0 1px var(--cds-edge-group, var(--cds-alpha-5));
}
```

---

## 3. Subpixel Hairlines, Double-Ring Elevation, Focus Halos & Drop Glows

One of the subtlest polish details in Claude Desktop `18.19841.1` is how it renders crisp hairline borders on 2x/3x Retina displays and feathered multi-ring focus halos:

```css
/* 1. Device-pixel hairline scaling (@1x = 1px, @2x = 0.5px, @3x = 0.333px) */
:root {
  --cds-ring-hairline: 1px;
  --cds-ring-inner: var(--cds-ring-hairline);
  --cds-ring-outer: 1px;
  --cds-ring-focus-width: 2px;
  --cds-ring-color: var(--cds-border);
  --cds-radius-composer: calc(.875rem * var(--cds-rem-scale, 1)); /* 14px base */
}
@media (min-resolution: 2dppx) { :root { --cds-ring-hairline: .5px; } }
@media (min-resolution: 3dppx) { :root { --cds-ring-hairline: calc(1px / 3); } }

/* 2. Double-ring panel shadow (no 1px border layout shift on focus/hover) */
:root {
  --cds-shadow-color: hsl(from var(--cds-gray-900) h s l / 8%); /* Dark: #0000003d */
  --cds-shadow-sm: 0 1px 2px 0 hsl(from var(--cds-gray-900) h s l / 6%), 0 2px 8px 0 var(--cds-shadow-color);
  --cds-shadow-md: 0 2px 4px 0 hsl(from var(--cds-gray-900) h s l / 7%), 0 6px 16px 0 var(--cds-shadow-color);
  --cds-shadow-lg: 0 4px 8px 0 hsl(from var(--cds-gray-900) h s l / 8%), 0 12px 28px -2px var(--cds-shadow-color);
  --cds-shadow-popover: 0 8px 24px #0000001f, 0 2px 6px #00000014; /* Dark: 0 8px 24px #00000052, 0 2px 6px #0003 */

  --shadow-panel:
    inset 0 0 0 var(--cds-ring-inner) var(--cds-ring-color),
    0 0 0 var(--cds-ring-outer) var(--cds-ring-color),
    var(--cds-shadow-popover);
}

/* 3. Multi-step feathered focus shadow (inner page-bg cutout + 2px accent ring + soft 5-ring halo) */
:root {
  --cds-focus-halo-steps:
    0 0 0 7px #257de001,
    0 0 0 5.6px #257de001,
    0 0 0 4.5px #257de002,
    0 0 0 3.6px #257de003;
  --cds-focus-shadow--ring:
    0 0 0 var(--cds-ring-focus-width) var(--cds-fill-accent),
    var(--cds-focus-halo, 0 0 6px 1px var(--cds-bg-accent));
  --cds-focus-shadow:
    inset 0 0 0 1px var(--cds-ground-line, var(--cds-page-bg)),
    var(--cds-focus-shadow--ring);
}

/* 4. Drag-and-drop target glow (attachments / file drops onto composer) */
:root {
  --cds-shadow-drop-ring: inset 0 0 0 2px var(--cds-fill-accent);
  --cds-shadow-drop-glow: inset 0 0 24px -2px hsl(from var(--cds-fill-accent) h s l / 20%);
  --cds-shadow-drop-ring-danger: inset 0 0 0 2px var(--cds-fill-danger);
  --cds-shadow-drop-glow-danger: inset 0 0 24px -2px hsl(from var(--cds-fill-danger) h s l / 20%);
}
```

---

## 4. Motion Timing Tokens & Keyframe Physics (`136` Shipped Keyframes)

### 4.1 Duration & Easing Tokens
```css
:root {
  --cds-dur-fast:  60ms;   /* exit fades, micro hover releases */
  --cds-dur-snap:  .12s;   /* action-bar reveal, quick toggles (--df-dur-fast) */
  --cds-dur-base:  .2s;    /* standard control transitions */
  --cds-dur-sheet: .3s;    /* sidebar / modal / drawer slides (--df-dur-slow) */
  --cds-dur-slow:  .45s;   /* bubble enter & expressive motion */

  --cds-ease-snap:      cubic-bezier(.32, .72, 0, 1);     /* macOS/iOS spring-like decel (--df-ease-out) */
  --cds-ease-out:       cubic-bezier(.165, .84, .44, 1);  /* Quart out */
  --cds-ease-fade:      cubic-bezier(.1, 1.18, 0, 1);     /* Snappy opacity curve */
  --cds-ease-overshoot: cubic-bezier(.34, 1.3, .64, 1);   /* Subtle spring bounce (user bubble / chips) */
}
```

### 4.2 Verbatim Signature `@keyframes`
```css
/* Smooth 0fr -> 1fr CSS Grid disclosure expansion (Thinking & Tool panels — zero JS height measuring) */
@keyframes cds-grid-rows-in { 0% { grid-template-rows: 0fr; } }

/* Attachment & chip entrance/exit */
@keyframes cds-chip-in { 0% { opacity: 0; filter: blur(2px); transform: scale(.8); } }
@keyframes cds-attachment-out { to { opacity: 0; transform: scale(.5); } }

/* Subtle element reveal */
@keyframes cds-reveal-in  { 0% { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
@keyframes cds-reveal-out { 0% { opacity: 1; transform: none; } to { opacity: 0; transform: translateY(4px); } }

/* Thinking / status shimmer band across text */
@keyframes cds-shimmer-text-shine {
  0%, 15%  { background-position: 83.333% 0; animation-timing-function: cubic-bezier(.714, .121, .211, .888); }
  85%, to  { background-position: 16.667% 0; }
}

/* 3-dot activity indicator (staggered 0s, 0.2s, 0.4s) */
.dframe-dot {
  background: var(--cds-solid-muted);
  border-radius: 9999px;
  width: 2px; height: 2px;
  animation: 1.8s linear infinite dframe-dot-pulse;
}
.dframe-dot:nth-child(2) { animation-delay: .2s; }
.dframe-dot:nth-child(3) { animation-delay: .4s; }
.df-dots-md .dframe-dot { background: var(--cds-text-secondary); width: 3px; height: 3px; }
.df-tab-dot-running { animation: 1.2s ease-in-out infinite dframe-dot-blink; }
[data-motion-rest] .dframe-dot { animation: none; }

/* Zero-JS CSS scroll-driven edge fade masks (28px top/bottom feather) */
:root { --cds-scroll-fade-size: 28px; }
@keyframes cds-scroll-fade-top    { 0% { --cds-scroll-fade-top-raw: 0px; } to { --cds-scroll-fade-top-raw: var(--cds-scroll-fade-size); } }
@keyframes cds-scroll-fade-bottom { 0% { --cds-scroll-fade-bottom-raw: var(--cds-scroll-fade-size); } to { --cds-scroll-fade-bottom-raw: 0px; } }

/* Pill counter micro-pops */
@keyframes cds-pill-pop-up   { to { transform: scale(1.32); } }
@keyframes cds-pill-pop-down { 0% { transform: scale(1.32); } }
@keyframes cds-pill-roll-in-up { 0% { opacity: 0; transform: translateY(70%); } }
```

---

## 5. Desktop Frame (`.dframe-*`, `.df-*`, `.epitaxy-*`) Structural CSS

Extracted verbatim from `ion-dist.asar/assets/v1/shared-styles-OWUhHWzr.css` (`660` frame rules):

```css
/* Root frame variables & floating-card sidebar geometry */
.dframe-root {
  --df-chrome-bar-height: 44px;          /* 0px when chrome bar hidden */
  --df-sidebar-width: 288px;
  --df-sidebar-left: 8px;                /* 8px inset floating sidebar card */
  --df-sidebar-clearance: calc(var(--df-sidebar-width) + var(--df-sidebar-left));
  --df-sidebar-bg: var(--cds-gray-10);
  --df-radius-card: 8px;
  --df-radius-pill: 8px;
  --df-traffic-light-spacer: 74px;
  --df-traffic-light-spacer-start: var(--df-traffic-light-spacer, 74px);
  --df-traffic-light-spacer-end: 0px;

  /* Row layout math (32px desktop, automatically >=44px on coarse/touch pointers) */
  --df-row-h: calc(2rem * var(--cds-rem-scale, 1));
  --df-row-ctl: calc(1.5rem * var(--cds-rem-scale, 1));
  --df-row-ctl-inset: calc((var(--df-row-h) - var(--df-row-ctl)) / 2);
  --df-row-font: calc(.875rem * var(--cds-rem-scale, 1));
  --df-row-gap: 4px;
  --df-row-pad-end: 8px;
  --df-row-px: 2px;
  --df-row-stack-gap: 2px;
  --df-leading-slot: calc(1.75rem * var(--cds-rem-scale, 1)); /* 28px */
  --df-icon-size: calc(1.25rem * var(--cds-rem-scale, 1));    /* 20px */
  --df-family-step: 20px;                                     /* Nested tree indent */

  /* 5-stop subtle focus glow */
  --df-focus-glow-step: color-mix(in srgb, var(--cds-fill-accent) 1.57%, transparent);
  --df-focus-glow:
    0 0 0 5.1px var(--df-focus-glow-step),
    0 0 0 3.4px var(--df-focus-glow-step),
    0 0 0 2.4px var(--df-focus-glow-step),
    0 0 0 1.6px var(--df-focus-glow-step),
    0 0 0 1px var(--df-focus-glow-step);
}

/* Floating macOS sidebar card with native Electron 45 squircle smoothing */
.dframe-sidebar {
  container-name: df-sidebar;
  top: calc(8px + var(--df-chrome-bar-height));
  inset-inline-start: var(--df-sidebar-left);
  width: var(--df-sidebar-width);
  z-index: 20;
  border-radius: var(--df-radius-card);
  -electron-corner-smoothing: system-ui;
  box-shadow: var(--df-shadow-card);
  -webkit-user-select: none;
  user-select: none;
}

/* Collapsed sidebar becomes an inline top-left control cluster next to traffic lights */
.dframe-sidebar[data-collapsed] {
  width: auto;
  bottom: auto;
  top: calc(10px + var(--df-chrome-bar-height));
  inset-inline-start: calc(var(--df-traffic-light-spacer-start) + 10px);
  box-shadow: none;
  z-index: 50;
  background: transparent;
  border-color: transparent;
  border-radius: 0;
  flex-direction: row;
  align-items: center;
  padding: 0;
  overflow: visible;
}

/* Leading icon slot inside every sidebar row */
.df-leading-slot {
  width: var(--df-leading-slot, var(--df-icon-size));
  height: var(--df-leading-slot, var(--df-icon-size));
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--df-sidebar-icon-rest);
}
.df-leading-slot svg { width: var(--df-icon-size); height: var(--df-icon-size); flex-shrink: 0; }

/* Window-inactive ink dimming (native macOS background-window polish) */
:root[data-window-active=false]:where(:not([data-cds-contrast=more])) .df-titlebar,
:root[data-window-active=false]:where(:not([data-cds-contrast=more])) .epitaxy-titlebar,
:root[data-window-active=false]:where(:not([data-cds-contrast=more])) [data-pane-corner-row] {
  --df-inactive-ink: var(--cds-alpha-4);
}

/* Delayed resize-handle visibility so brushing past doesn't flicker */
.dframe-resize-handle { z-index: 25; top: var(--df-chrome-bar-height); --cds-ring-outer: 1px; --cds-ring-inner: 0px; }
.dframe-root[data-view-at-sidebar] :is(.dframe-resize-handle, .df-sidebar-edge-strip):hover {
  opacity: 1;
  transition: opacity 0s .1s;
}

/* Ultra-thin floating scrollbars */
::-webkit-scrollbar { width: .25rem; height: .5rem; }
::-webkit-scrollbar-thumb {
  background-color: color-mix(in oklab, var(--cds-solid-muted) 80%, transparent);
  border-radius: 9999px;
  border: 2px solid transparent;
}
::-webkit-scrollbar-thumb:hover { background-color: var(--cds-solid-muted); }
```

---

## 6. Clean-Room Reference CSS (`~/work/opendesktop/apps/desktop/src/styles/app.css`)

For comparison, the Dec 1 clean-room prototype (`1,750` LOC) implements a minimal, zero-Tailwind token & layout sheet using system/open fonts (`Inter`, `Iowan Old Style`, `SF Mono`):

```css
/* Core layout skeleton & composer rules from ~/work/opendesktop/apps/desktop/src/styles/app.css */
:root {
  --bg-app: #faf9f5;        --bg-sidebar: #f3f1ea;     --bg-surface: #ffffff;
  --bg-user-bubble: #efeae0; --bg-code: #f5f2ea;
  --border-subtle: rgba(29, 28, 26, 0.09);             --border-strong: rgba(29, 28, 26, 0.16);
  --text-primary: #1d1c1a;  --text-secondary: #5e5a53; --text-muted: #8a857c;
  --accent: #c45d3b;        --accent-soft: rgba(196, 93, 59, 0.12);
  --sidebar-width: 264px;   --radius-sm: 8px;          --radius-md: 12px;       --radius-lg: 18px;
  --shadow-composer: 0 2px 14px rgba(29, 28, 26, 0.06), 0 1px 2px rgba(29, 28, 26, 0.04);
}
[data-theme="dark"] {
  --bg-app: #1c1b19;        --bg-sidebar: #161513;     --bg-surface: #252421;
  --bg-user-bubble: #2d2b27; --bg-code: #141311;
  --border-subtle: rgba(255, 255, 255, 0.09);          --border-strong: rgba(255, 255, 255, 0.17);
  --text-primary: #f2efe9;  --text-secondary: #b3aea4; --text-muted: #7f7a71;
  --accent: #d97757;
}

.app-shell         { display: flex; width: 100%; height: 100%; background: var(--bg-app); }
.sidebar           { width: var(--sidebar-width); min-width: var(--sidebar-width); background: var(--bg-sidebar); border-right: 1px solid var(--border-subtle); display: flex; flex-direction: column; }
.sidebar-titlebar  { height: 46px; padding: 0 12px 0 80px; display: flex; align-items: center; justify-content: space-between; }
.workspace-header  { height: 46px; padding: 0 16px; border-bottom: 1px solid var(--border-subtle); display: flex; align-items: center; justify-content: space-between; }
.composer-wrap     { padding: 0 20px 18px; width: 100%; max-width: 780px; margin: 0 auto; }
.composer-card     { background: var(--bg-surface); border: 1px solid var(--border-strong); border-radius: var(--radius-lg); box-shadow: var(--shadow-composer); padding: 12px 14px 10px; display: flex; flex-direction: column; }
.composer-card:focus-within { border-color: var(--accent); }
.composer-textarea { width: 100%; min-height: 44px; max-height: 220px; border: none; outline: none; resize: none; background: transparent; font-size: 14.5px; line-height: 1.5; }
.artifact-pane     { width: 44%; max-width: 600px; min-width: 340px; border-left: 1px solid var(--border-subtle); background: var(--bg-surface); display: flex; flex-direction: column; }
```

*For the exact DOM contracts, `data-cds` slots, keyboard state machines, and React prop specs of every component built on these styles, continue to [`09-component-specs-anatomy-and-states.md`](09-component-specs-anatomy-and-states.md).*
