# 09 — CSS Design Tokens, Cascade Layers & Verbatim Rules

Extracted verbatim from Cursor `3.31.15`'s production stylesheets (`out/vs/workbench/workbench.desktop.main.css` at `1,269,972` bytes with `373` custom properties, and `out/vs/workbench/workbench.glass.main.css` at `1,290,072` bytes with `648` custom properties and `117` `@keyframes`) plus the injected `:root` token sheet in `workbench.glass.main.js`.

---

## 1. CSS Cascade `@layer` Order

Cursor `3.31.15` enforces deterministic specificity across VS Code legacy CSS, Anysphere SCSS, StyleX atomic classes (`ui-*` and `glass-*`), and Tailwind v4 utilities via top-level cascade layers at byte `0` of `workbench.glass.main.css`:

```css
@layer properties;
@layer reset, anysphere.tokens, anysphere.scss, anysphere.stylex, glass.scss, glass.stylex, overrides;
@layer theme, base, components, utilities;
```

- **`anysphere.tokens`:** Primitive and semantic `--cursor-*` custom properties.
- **`anysphere.scss` / `anysphere.stylex`:** Shared `@anysphere/ui` component rules and compiled StyleX `ui-*` atomic declarations.
- **`glass.scss` / `glass.stylex`:** Glass multi-agent chrome, translucent surfaces, and `glass-*` StyleX overrides (notice `.glass-1cmf0ip:not(#\#)` specificity bump when overriding Base UI / ProseMirror rules).
- **`overrides`:** High-priority state overrides (`[data-cursor-glass-mode=true]`, `[data-dragging=true]`, High Contrast).

### Custom Property Namespace Breakdown (`workbench.glass.main.css`)

| Prefix | Count | Responsibility |
|---|---|---|
| `--cursor-*` | `185` | Canonical Anysphere tokens: surfaces, inks, strokes, icons, semantic hues, radii, spacing, durations, shadows |
| `--tw-*` | `56` | Tailwind v4 `@layer properties` ring, transform, filter, and backdrop-filter composition slots |
| `--glass-*` | `55` | Glass window translucency washes, chrome bar heights, floating drawer rings, panel gutters |
| `--vscode-*` | `45` | Referenced VS Code theme variables bridged into Cursor UI |
| `--ui-*` | `45` | `@anysphere/ui` component-local slots (sidebar icon sizes, surface hairline width, toast transforms) |
| `--x-*` | `41` | StyleX dynamic runtime CSS variable bindings (`--x-backgroundColor`, `--x---glass-pr-chat-column-width`) |
| `--composer-*` | `31` | Agent mode colors (`chat`, `plan`, `spec`, `debug`, `background`, `multitask`), max-width, human bubble padding |
| `--conversation-*` | `30` | Transcript font/leading, block/list gaps, tool card padding, opposed human bubble insets, Glass corner rules |
| `--agent-*` | `17` | Multi-agent tab masks, fade widths, todo tray corner geometry |
| `--prompt-*` | `8` | `PromptInput` container surface, border, radius (`20px`), Dynamic Island pill dimensions, min/max editor height |
| `--sidebar-*` / `--queue-*` / `--markdown-*` | `18` | Sidebar selection mixing, queued message stack tokens, Markdown inline code & bleed gutters |

---

## 2. Verbatim `:root` Static Scale Tokens (`core-cursor-css.ts` & StyleX Root)

```css
:root {
  /* Motion Durations */
  --cursor-duration-instant: 50ms;
  --cursor-duration-fast: 100ms;
  --cursor-duration-normal: 150ms;
  --cursor-duration-slow: 200ms;
  --cursor-duration-slower: 300ms;
  --cursor-duration-drawer: 500ms;
  --cursor-duration-1s: 1000ms;
  --cursor-duration-2s: 2000ms;

  /* Easing Curves (Tailwind theme + motion-values.ts) */
  --ease-out: cubic-bezier(0, 0, 0.2, 1);
  --ease-in-out: cubic-bezier(0.4, 0, 0.2, 1);
  --default-transition-duration: 150ms;
  --default-transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);

  /* Typography Families & Smoothing */
  --cursor-font-family-sans: var(
    --cursor-font-family,
    var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif)
  );
  --cursor-font-family-mono: var(
    --monaco-monospace-font,
    ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace
  );
  --cursor-font-smoothing-webkit: antialiased;
  --cursor-font-smoothing-moz: grayscale;

  /* Font Sizes, Line Heights & Optical Letter Spacing */
  --cursor-font-size-2xs: 10px;
  --cursor-font-size-xs: 11px;
  --cursor-font-size-sm: 12px;
  --cursor-font-size-base: 13px;
  --cursor-font-size-lg: 14px;
  --cursor-font-size-transcript: 15px;
  --cursor-font-size-xl: 17px;
  --cursor-font-size-2xl: 20px;
  --cursor-font-size-3xl: 22px;

  --cursor-line-height-2xs: 12px;
  --cursor-line-height-xs: 14px;
  --cursor-line-height-sm: 16px;
  --cursor-line-height-base: 18px;
  --cursor-line-height-lg: 22px;
  --cursor-line-height-transcript: 24px;
  --cursor-line-height-xl: 21px;
  --cursor-line-height-2xl: 22px;
  --cursor-line-height-3xl: 26px;

  --cursor-letter-spacing-xs: 0.07px;
  --cursor-letter-spacing-sm: 0px;
  --cursor-letter-spacing-base: -0.08px;
  --cursor-letter-spacing-lg: -0.15px;
  --cursor-letter-spacing-xl: 0.08px;
  --cursor-letter-spacing-2xl: -0.46px;
  --cursor-letter-spacing-3xl: -0.26px;

  /* Font Weights (note 590 optical semibold fallback on SF Pro in StyleX) */
  --cursor-font-weight-normal: 400;
  --cursor-font-weight-medium: 500;
  --cursor-font-weight-semibold: 600;
  --cursor-font-weight-bold: 700;

  /* Control Heights & Corner Radii */
  --cursor-height-sm: 20px;
  --cursor-height-md: 24px;
  --cursor-height-lg: 28px;
  --cursor-height-xl: 32px;

  --cursor-radius-none: 0px;
  --cursor-radius-xs: 2px;
  --cursor-radius-sm: 4px;
  --cursor-radius-base: 6px;
  --cursor-radius-lg: 8px;
  --cursor-radius-xl: 12px;
  --cursor-radius-2xl: 14px;
  --cursor-radius-3xl: 16px;
  --cursor-radius-4xl: 18px;
  --cursor-radius-full: 9999px;

  /* Focus Ring & Scrollbars */
  --cursor-focus-ring-color: var(--cursor-stroke-focus-ring);
  --cursor-focus-ring-width: 2px;
  --cursor-focus-ring-offset: 2px;
  --cursor-scrollbar-vertical-size: var(--vscode-scrollbar-vertical-size, 14px);
  --cursor-scrollbar-horizontal-size: var(--vscode-scrollbar-horizontal-size, 12px);
  --cursor-scrollbar-thumb-background: color-mix(in srgb, var(--cursor-base) 14%, transparent);
  --cursor-scrollbar-thumb-hover-background: color-mix(in srgb, var(--cursor-base) 22%, transparent);
  --cursor-scrollbar-thumb-active-background: color-mix(in srgb, var(--cursor-base) 26%, transparent);

  /* Elevation & Layered Box Shadows */
  --cursor-box-shadow-sm: 0px 2px 8px 0px var(--cursor-shadow-secondary);
  --cursor-box-shadow-base: 0px 0px 8px 2px var(--cursor-shadow-primary);
  --cursor-box-shadow-soft: 0px 0px 8px 2px var(--cursor-shadow-tertiary);
  --cursor-box-shadow-popup:
    0px 3px 8px 0px var(--cursor-shadow-secondary),
    0px 2px 5px 0px var(--cursor-shadow-secondary),
    0px 1px 1px 0px var(--cursor-shadow-secondary);
  --cursor-box-shadow-lg:
    inset 0px 0px 4px 0px #FFFFFF0D,
    0px 0px 3px 0px var(--cursor-shadow-secondary),
    0px 16px 24px 0px var(--cursor-shadow-tertiary);
  --cursor-box-shadow-xl:
    inset 0px 0px 4px 0px #FFFFFF0D,
    0px 0px 6px 8px var(--cursor-shadow-secondary),
    0px 24px 16px 6px var(--cursor-shadow-tertiary);
}
```

> **Spacing Grid Convention:** `--cursor-spacing-<n>` uses a **`4px` base unit** (`0-25 = 1px`, `0-5 = 2px`, `1 = 4px`, `1-5 = 6px`, `2 = 8px`, `3 = 12px`, `3-25 = 13px`, `3-5 = 14px`, `4 = 16px`, `8 = 32px`, `9 = 36px`, `18 = 72px`).

---

## 3. Verbatim Semantic Color Mixing Rules (`legacy-workbench-core-css.ts`)

In Classic Workbench mode (`body:not([data-cursor-glass-mode=true]) .monaco-workbench`), Cursor derives its entire semantic palette from VS Code's theme variables using `color-mix(in srgb, ...)`:

```css
body:not([data-cursor-glass-mode=true]) .monaco-workbench {
  /* Semantic Hue Anchors */
  --cursor-red: var(--vscode-charts-red);
  --cursor-orange: var(--vscode-charts-orange);
  --cursor-yellow: var(--vscode-charts-yellow);
  --cursor-green: var(--vscode-charts-green);
  --cursor-cyan: var(--vscode-terminal-ansiCyan);
  --cursor-blue: var(--vscode-terminal-ansiBlue);
  --cursor-magenta: var(--vscode-terminal-ansiMagenta);
  --cursor-purple: var(--vscode-charts-purple);
  --cursor-added: var(--vscode-gitDecoration-addedResourceForeground);
  --cursor-modified: var(--vscode-gitDecoration-modifiedResourceForeground);
  --cursor-removed: var(--vscode-gitDecoration-deletedResourceForeground);
  --cursor-untracked: var(--vscode-gitDecoration-untrackedResourceForeground);

  /* 4-Tier Neutral Text Ramp */
  --cursor-text-primary: var(--vscode-editor-foreground);
  --cursor-text-secondary: color-mix(in srgb, var(--vscode-editor-foreground) 74%, transparent);
  --cursor-text-tertiary: color-mix(in srgb, var(--vscode-editor-foreground) 60%, transparent);
  --cursor-text-quaternary: color-mix(in srgb, var(--vscode-editor-foreground) 36%, transparent);
  --cursor-text-active: var(--vscode-list-activeSelectionForeground);
  --cursor-text-focused: var(--vscode-list-focusForeground);

  /* 4-Tier Neutral Icon Ramp */
  --cursor-icon-primary: var(--vscode-editor-foreground);
  --cursor-icon-secondary: color-mix(in srgb, var(--vscode-editor-foreground) 66%, transparent);
  --cursor-icon-tertiary: color-mix(in srgb, var(--vscode-editor-foreground) 52%, transparent);
  --cursor-icon-quaternary: color-mix(in srgb, var(--vscode-editor-foreground) 28%, transparent);
  --cursor-icon-accent-primary: var(--vscode-button-background);
  --cursor-icon-accent-secondary: color-mix(in srgb, var(--vscode-button-background) 70%, transparent);

  /* 5-Tier Translucent Surface Overlays + Elevated Surface */
  --cursor-bg-primary: color-mix(in srgb, var(--vscode-editor-foreground) 20%, transparent);
  --cursor-bg-secondary: color-mix(in srgb, var(--vscode-editor-foreground) 14%, transparent);
  --cursor-bg-tertiary: color-mix(in srgb, var(--vscode-editor-foreground) 8%, transparent);
  --cursor-bg-quaternary: color-mix(in srgb, var(--vscode-editor-foreground) 6%, transparent);
  --cursor-bg-quinary: color-mix(in srgb, var(--vscode-editor-foreground) 4%, transparent);
  --cursor-bg-elevated: var(--vscode-dropdown-background, --vscode-quickInput-background);

  /* 4-Tier Neutral Hairline Strokes */
  --cursor-stroke-primary: color-mix(in srgb, var(--vscode-editor-foreground) 20%, transparent);
  --cursor-stroke-secondary: color-mix(in srgb, var(--vscode-editor-foreground) 12%, transparent);
  --cursor-stroke-tertiary: color-mix(in srgb, var(--vscode-editor-foreground) 8%, transparent);
  --cursor-stroke-quaternary: color-mix(in srgb, var(--vscode-editor-foreground) 4%, transparent);
  --cursor-stroke-focused: var(--vscode-focusBorder);

  /* 1px Border-Ring + Drop-Shadow Elevation Stack */
  --cursor-shadow-primary: var(--vscode-widget-shadow);
  --cursor-shadow-secondary: color-mix(in srgb, var(--vscode-widget-shadow) 60%, transparent);
  --cursor-shadow-tertiary: color-mix(in srgb, var(--vscode-widget-shadow) 30%, transparent);
  --cursor-box-shadow-sm:
    0 0 0 1px var(--vscode-widget-border, var(--cursor-stroke-tertiary)),
    0 2px 8px 0px var(--cursor-shadow-secondary);
  --cursor-box-shadow-base:
    0 0 0 1px var(--vscode-widget-border, var(--cursor-stroke-tertiary)),
    0 0 4px 0px var(--cursor-shadow-secondary),
    0 8px 24px -2px var(--cursor-shadow-secondary);
}
```

**High-Contrast Overrides (`.hc-black`, `.hc-light`):** Raising legibility without changing component selectors—text ramps shift from `74/60/36%` up to `84/72/60%`, icon ramps shift from `66/52/28%` up to `76/64/52%`, secondary hue washes drop from `24%` to `6%` so text never muddies, and all four stroke tiers collapse to solid `var(--vscode-input-border)`.

---

## 4. Agent Mode Color Tokens & Transcript Layout Rules

### 4.1 Agent Mode Semantic Color Mapping (`.monaco-workbench`)

Every Composer / Glass execution mode has a dedicated hue identity across mode pills, borders, and icons:

```css
.monaco-workbench {
  /* Ask / Chat Mode -> Green */
  --composer-mode-chat-background: var(--cursor-bg-green-secondary);
  --composer-mode-chat-text: var(--cursor-text-green-primary);

  /* Plan Mode -> Yellow */
  --composer-mode-plan-background: var(--cursor-bg-yellow-secondary);
  --composer-mode-plan-text: var(--cursor-text-yellow-primary);
  --composer-mode-plan-border: var(--cursor-stroke-yellow-primary);
  --composer-mode-plan-icon: var(--cursor-icon-yellow-primary);

  /* Spec Mode -> Cyan */
  --composer-mode-spec-background: var(--cursor-bg-cyan-secondary);
  --composer-mode-spec-text: var(--cursor-text-cyan-primary);
  --composer-mode-spec-border: var(--cursor-stroke-cyan-primary);
  --composer-mode-spec-icon: var(--cursor-icon-cyan-primary);

  /* Debug Mode -> Red */
  --composer-mode-debug-background: var(--cursor-bg-red-secondary);
  --composer-mode-debug-text: var(--cursor-text-red-primary);
  --composer-mode-debug-border: var(--cursor-stroke-red-primary);
  --composer-mode-debug-icon: var(--cursor-icon-red-primary);

  /* Cloud / Background Agent -> Magenta */
  --composer-mode-background-background: var(--cursor-bg-magenta-secondary);
  --composer-mode-background-text: var(--cursor-text-magenta-primary);

  /* Multitask / Parallel Agents -> Purple */
  --composer-mode-multitask-background: var(--cursor-bg-purple-secondary);
  --composer-mode-multitask-text: var(--cursor-text-purple-primary);
}
```

### 4.2 Conversation & Tool Card Rhythm (`.composer-bar, .composer-messages-container`)

```css
.composer-bar,
.composer-messages-container {
  --conversation-text-font-size: var(--cursor-font-size-lg, 14px);
  --conversation-tool-font-size: var(--cursor-font-size-lg);
  --conversation-tray-font-size: var(--cursor-font-size-base);
  --conversation-font-size: var(--conversation-tool-font-size);
  --conversation-line-height: var(--cursor-line-height-lg, 22px);
  --conversation-block-gap: 16px;
  --conversation-list-before-gap: 8px;
  --conversation-list-after-gap: 18px;
  --conversation-heading-after-gap: 4px;
  --conversation-embedded-block-before-gap: 12px;
  --conversation-list-item-gap: 8px;
  --conversation-tool-card-padding-x: 10px;
  --conversation-tool-card-padding-y: 8px;
  --conversation-tool-card-gap: 6px;
  --conversation-tool-card-padding-tight-x: calc(var(--conversation-tool-card-padding-x) - 2px);
  --conversation-surface-border-radius: var(--cursor-radius-xl); /* 12px */
}

.composer-messages-container {
  --conversation-classic-text-inset: 11px;
  --conversation-classic-block-inset: 11px;
  --conversation-glass-corner-rule: calc(var(--conversation-surface-border-radius) + 1px); /* 13px */
  --conversation-glass-text-inset: var(--conversation-glass-text-inset-override, 0px);
  --conversation-glass-block-inset: var(--conversation-glass-block-inset-override, -10px);
  --conversation-opposed-inset: clamp(0px, (100% - 480px) * 0.4, 20%);
  --conversation-opposed-inset-human: max(32px, var(--conversation-opposed-inset));
}

body[data-cursor-glass-mode=true] .composer-messages-container {
  --conversation-text-font-size: var(--cursor-font-size-transcript); /* 15px */
  --conversation-text-line-height: var(--cursor-line-height-transcript); /* 24px */
}
```

---

## 5. Signature Surface, Hairline & Glass Blur Techniques

### 5.1 Double-Inset Hairline Ring (`.glass-1o7vem3:after`)

To keep `1px` card borders crisp over translucent `backdrop-filter` surfaces without subpixel bleed, Glass layers a stroke ring and an elevated background ring via `inset` `box-shadow` on an `:after` pseudo-element:

```css
.glass-1o7vem3:after {
  box-shadow:
    inset 0 0 0 var(--ui-surface-hairline-width, 1px) var(--cursor-stroke-secondary),
    inset 0 0 0 var(--ui-surface-hairline-width, 1px) var(--cursor-bg-elevated);
}
```

### 5.2 Glass Prompt Input & Drag-Target Halo

```css
/* PromptInput Base Slots */
.ui-prompt-input {
  --prompt-input-border-radius: 20px;
  --prompt-input-border-radius-dynamic-island: var(--cursor-radius-3xl); /* 16px */
  --prompt-input-container-bg: var(--cursor-bg-input-surface);
  --prompt-input-container-bg-hover: var(--prompt-input-container-bg);
  --prompt-input-container-border: var(--cursor-stroke-tertiary);
  --prompt-input-container-border-hover: var(--cursor-stroke-secondary);
  --prompt-input-editor-min-height: var(--cursor-spacing-9); /* 36px */
  --prompt-input-editor-max-height: 200px;
  --prompt-input-section-gap: var(--cursor-spacing-1-5); /* 6px */
}

/* Glass Human Message / Inline Edit Frosted Container */
body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input__container {
  backdrop-filter: blur(10px);
  background-color: var(--glass-chat-bubble-background) !important;
  border: 1px solid var(--prompt-input-container-border);
  border-radius: var(--composer-human-edit-radius, var(--conversation-surface-border-radius));
  box-shadow: 0 1px 2px 0 rgba(0, 0, 0, .05);
  transition: none !important;
}

body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input__container:focus-within {
  border-color: var(--cursor-stroke-secondary);
}

body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input__container[data-dragging=true] {
  box-shadow: 0 0 0 2px rgba(var(--cursor-action-icon-primary-rgb, 129, 161, 193), .2);
}
```

### 5.3 Multi-Layer Glass Backdrop Stack & Sidebar Tab Mask

```css
[data-component=root] {
  --cursor-font-smoothing-webkit: subpixel-antialiased;
  --cursor-font-smoothing-moz: auto;
  --glass-chat-backdrop:
    linear-gradient(var(--glass-chat-surface-background), var(--glass-chat-surface-background)),
    linear-gradient(var(--glass-surface-background), var(--glass-surface-background)),
    linear-gradient(var(--vscode-editor-background, transparent), var(--vscode-editor-background, transparent)),
    linear-gradient(#000, #000);
}

/* Smooth right-edge fade mask on agent sidebar tab titles before hover action icons */
.agent-tab-row-main {
  --agent-tab-row-main-mask: linear-gradient(90deg, #000 calc(100% - 80px), transparent);
}
```

---

## 6. Motion System & Verbatim `@keyframes`

### 6.1 Programmatic Motion Tokens (`motion-values.ts` & `floating-panel-motion.js`)

In JS-driven spring/CSS choreography (`Toast`, popovers, accordions, floating panels), `motion-values.ts` pairs duration tokens (`fq`) with named cubic-bezier curves:

| Motion Preset | Duration | Curve / Parameters | Usage |
|---|---|---|---|
| **Popover / Toast Enter (`Bbw.enter`)** | `slow` (`200ms`) | `sharp`, `risePx: 8` | Toast & menu entrance (`translateY(8px -> 0)`) |
| **Popover / Toast Exit (`Bbw.exit`)** | `normal` (`150ms`) | `sharp` | Toast & menu dismissal |
| **Disclosure Chevron (`Ubw`)** | `slow` (`200ms`) | `sharp`, `chevronTurnDeg: 90` | Collapsible tool call & thinking chevrons |
| **Button Press (`Hbw`)** | `instant` (`50ms`) | `sharp`, `scale: 0.98` | Tactile micro-scale on primary/icon buttons |
| **Hover Fade (`$bw`)** | `fast` (`100ms`) | `ease` `[0.25, 0.1, 0.25, 1]` | Context-usage pill, action bar opacity |
| **Bookmark / Pill Slide** | `slow` (`200ms`) | `cubic-bezier(0.2, 0, 0, 1)` | Material-3-style snappy deceleration |
| **Floating Glass Drawer** | `drawer` (`500ms`) | `--glass-panel-ease` | Synchronized Web Animations API `startTime` across panels |

### 6.2 Verbatim `@keyframes` (`workbench.glass.main.css`)

```css
/* Thinking / Tool Label Sweeping Shimmer ("Thinking...", "Reading...", "Searching...") */
@keyframes text-shimmer {
  0% { background-position: 200% 0; }
  to { background-position: -200% 0; }
}

/* Message & Tray Entrance */
@keyframes fadeInSlideUp {
  0% { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

/* Modal Dialog Micro-Scale Entrance */
@keyframes pretty-dialog-fade-in-modal {
  0% { opacity: .92; transform: translateY(1px) scale(.998); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

/* Indeterminate Progress Bar */
@keyframes loading-bar-animation {
  0% { transform: translateX(-100%); width: 30%; }
  50% { transform: translateX(0); width: 60%; }
  to { transform: translateX(100%); width: 30%; }
}

/* Review Changes / Focus Callout Pulse Ring */
@keyframes review-changes-border-pulse {
  0% { box-shadow: 0 0 0 2px var(--vscode-textLink-foreground); }
  75%, to { box-shadow: 0 0 0 4px hsla(0, 0%, 100%, 0); }
}

/* Status Ripple & Cloud Handoff Pulse */
@keyframes ripple {
  0% { opacity: .5; transform: scale(1); }
  to { opacity: 0; transform: scale(1.7); }
}

@keyframes composer-sync-pulse {
  0%, to { opacity: 1; }
  50% { opacity: .5; }
}

/* 4-Layer Organic Voice / Realtime Agent Orb */
@keyframes blob-core {
  0% { opacity: .35; transform: scale(.85); }
  15% { opacity: .8; transform: scale(1.15); }
  25% { opacity: .9; transform: scale(1.25); }
  40% { opacity: .6; transform: scale(1.05); }
  55% { opacity: 1; transform: scale(1.35); }
  70% { opacity: .75; transform: scale(1.1); }
  85% { opacity: .9; transform: scale(1.2); }
  92% { opacity: .6; transform: scale(.95); }
  96% { opacity: .4; transform: scale(.9); }
  to { opacity: .35; transform: scale(.85); }
}

@keyframes blob-support {
  0% { opacity: .12; transform: scale(.65); }
  25% { opacity: .4; transform: scale(.85); }
  45% { opacity: .7; transform: scale(1.1); }
  65% { opacity: .85; transform: scale(1.25); }
  80% { opacity: .5; transform: scale(.95); }
  90% { opacity: .35; transform: scale(.8); }
  95% { opacity: .2; transform: scale(.7); }
  to { opacity: .12; transform: scale(.65); }
}

@keyframes blob-subtle {
  0% { opacity: .08; transform: scale(.55); }
  50% { opacity: .35; transform: scale(.85); }
  65% { opacity: .45; transform: scale(.95); }
  to { opacity: .08; transform: scale(.55); }
}

@keyframes blob-outline {
  0% { opacity: .08; transform: scale(.45); }
  70% { opacity: .25; transform: scale(.85); }
  to { opacity: .08; transform: scale(.45); }
}
```
