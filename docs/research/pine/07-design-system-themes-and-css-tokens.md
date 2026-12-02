# 07 — Design System, Theme Engine, Verbatim CSS Tokens & Motion Physics

Whereas Cursor `3.31` maintains a `729`-file StyleX `@anysphere/ui` package and Claude Desktop `18.19841` ships `2.4 MB` of custom `@ant/cds` + `--df-*` CSS, Pine takes a radically disciplined opposite stance documented in `desktop/DESIGN.md` (`204` lines): **"Stock is the design."** Every surface is composed from untouched **shadcn (`base-nova`) on `@base-ui/react` + Tailwind CSS v4** (zero Radix), driven by a **311-line stylesheet (`desktop/src/index.css`)** and a **75-role VS Code color-theme compiler (`src/theme-colors.ts`)** with automatic OKLCH chroma accent selection and WCAG contrast repair.

---

## 1. Design Philosophy (`desktop/DESIGN.md`)

1. **Zero custom component library drift:** `desktop/src/components/ui/` (`50` files) is owned exclusively by the `shadcn` CLI (`desktop/components.json`: `"style": "base-nova"`, `"iconLibrary": "lucide"`, `"baseColor": "neutral"`). Stock files are **never hand-edited**; domain compositions live in `desktop/src/components/` (`29` files) and are added only when stock primitives cannot express a pattern in place.
2. **Strict Base UI commitment:** AI Elements chat patterns (`MessageScroller`, `Message`, `Bubble`, `Trace`, `CodeBlock`, `Attachment`, `Marker`, `Questionnaire`) are adopted from shadcn's Base UI registry—never `@ai-elements`, which depends on Radix.
3. **One typographic base + one reading step:** Root stays at browser `16px`; every top-level chrome region sets `text-sm` (`14px`) once; long-form prose (`Conversation`, `Manual`, desktop `Composer`) sets `text-read` (`0.9375rem` / `15px`, `line-height: 1.625`) via slot selectors (`[&_[data-slot=message]]:text-read`). On narrow/mobile screens (`< md`), inputs stay `16px` (`md:[&_[data-slot=input-group-control]]:text-read`) so iOS Safari/WKWebView never auto-zooms on focus!
4. **Semantic button hierarchy (`docs/dev/desktop.md:280-290`):**
   - **Filled (`primary`):** The single finishing CTA in view (at most one per dialog/pane).
   - **Outline:** Opens, adds, edits, or reveals (`New agent`, `Add server`, `Sign in`).
   - **Ghost:** Dismisses, backs out, or removes a row (with confirmation).
   - **Destructive:** Irreversible final confirmation only.
   - `<Kbd>` hints inside buttons inherit button color on a `16%` `oklab` wash (`[data-slot="button"] [data-slot="kbd"]`) instead of cutting a muted-gray hole into filled buttons.
5. **Quiet over busy (measured performance law):** Never use infinite CSS gradient shimmers while agents run (`desktop/test/view-perf.test.ts` measured a text shimmer burning ~20% of a CPU core continuously). Running indicators use stepped discrete opacity pulses (`pulse 2s steps(4, jump-none) infinite`) and app tests explicitly forbid unbounded animations except `[data-slot=skeleton]`.
6. **Three breakpoints only:** `768px` (`useIsMobile` for sidebar drawer), `1024px` (`ROOM` in `model.ts` for split groups & side panels), and CSS container queries (`@container/settings`) for Settings forms.

---

## 2. Verbatim CSS Tokens & Rules (`desktop/src/index.css`)

### 2.1 Default `pmndre` (Poimandres) Palette — All 75 Theme Custom Properties
```css
/* Verbatim from desktop/src/index.css:16-95 (default before daemon theme hydration & in Storybook) */
:root {
  /* 22 UI Roles (UI_ROLES) */
  --bg: #1b1e28;          --surface: #1e212c;     --raised: #232633;     --sunk: #171922;
  --side: #13151de0;      --hover: #a6accd12;     --press: #a6accd1f;
  --line: #2b2e3c;        --line-soft: #242734;
  --text: #e4f0fb;        --text-muted: #a6accd;  --faint: #767c9d;
  --brand: #5de4c7;       --on-accent: #171922;
  --warn: #fffac2;        --warn-soft: #fffac21a; --bad: #d0679d;
  --info: #add7ff;        --plan: #89ddff;
  --add: #5de4c7;         --del: #d0679d;         --select: #717cb44d;

  /* 31 Code Roles + 2 Font Styles (CODE_ROLES, CODE_STYLES) — shared by CodeMirror 6 AND Shiki */
  --code-text: #a6accd;           --code-gutter: #767c9d8c;     --code-gutter-active: #a6accd;
  --code-active-line: #717cb413;  --code-cursor: #a6accd;
  --code-match: #add7ff40;        --code-match-line: #add7ff80;
  --code-comment: #767c9db3;      --code-meta: #a6accd;         --code-meta-style: normal;
  --code-keyword: #a6accd;        --code-definition: #91b4d5;   --code-control: #5de4c7bf;
  --code-modifier: #5de4c7;       --code-string: #5de4c7;       --code-regexp: #5fb3a1;
  --code-literal: #5de4c7;        --code-null: #d0679d;         --code-name: #e4f0fb;
  --code-attribute: #91b4d5;      --code-attribute-style: italic;
  --code-call: #e4f0fbcc;         --code-function: #add7ff;     --code-type: #a6accdbf;
  --code-namespace: #91b4d5;      --code-tag: #5de4c7;          --code-heading: #5de4c7;
  --code-emphasis: #7390aa;       --code-link: #add7ff;
  --code-inserted: #add7ff;       --code-deleted: #d0679d;
  --code-punctuation: #a6accd;    --code-operator: #91b4d5;

  /* 20 Terminal Roles (TERM_ROLES) — consumed by @xterm/xterm */
  --term-0: #1b1e28;  --term-1: #d0679d;  --term-2: #5de4c7;  --term-3: #fffac2;
  --term-4: #89ddff;  --term-5: #f087bd;  --term-6: #89ddff;  --term-7: #ffffff;
  --term-8: #a6accd;  --term-9: #d0679d;  --term-10: #5de4c7; --term-11: #fffac2;
  --term-12: #add7ff; --term-13: #f087bd; --term-14: #add7ff; --term-15: #ffffff;
  --term-bg: #1b1e28; --term-fg: #a6accd; --term-cursor: #a6accd; --term-select: #717cb425;
}
```

### 2.2 Typography, Window-Control Env Math, Highlights, Vibrancy & Zero-Flicker Skeletons
```css
/* Verbatim from desktop/src/index.css:102-139, 251-311 */
@theme {
  --text-read: 0.9375rem;
  --text-read--line-height: 1.625;
  --animate-swirl: swirl 1.4s cubic-bezier(0.22, 1, 0.36, 1);
  @keyframes swirl { from { mask-position: var(--swirl-from) 50%; } }
}

@theme static {
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
}

/* Cross-OS frameless titleBarOverlay safe insets (macOS left traffic lights vs. Win/Linux right buttons) */
@theme inline {
  --spacing-window-buttons: max(env(titlebar-area-x, 0px), calc(var(--spacing) * 2));
  --spacing-window-controls: max(calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw)), calc(var(--spacing) * 2));
}

/* macOS native vibrancy passthrough + Base UI portal drag-region escape */
html[data-platform="darwin"] body { @apply bg-transparent; }
[data-base-ui-portal] * { -webkit-app-region: no-drag; }

/* Zero-DOM-mutation Find-in-Conversation & Bookmarks via CSS Custom Highlight API */
::highlight(pine-find)     { background-color: color-mix(in srgb, var(--warn) 32%, transparent); }
::highlight(pine-bookmark) { background-color: color-mix(in oklab, var(--primary) 30%, transparent); }
::highlight(pine-find-at)  { background-color: var(--warn); color: var(--background); }

/* Button-tinted Kbd badge */
@layer utilities {
  [data-slot="button"] [data-slot="kbd"] {
    color: inherit;
    background-color: color-mix(in oklab, currentColor 16%, transparent);
  }
}

/* 300ms delayed skeleton fade-in: instant loads NEVER flicker a skeleton! */
[data-slot$="-skeleton"] { animation: skeleton-wait 450ms ease-out both; }
[data-slot="skeleton"]   { animation: skeleton-wait 450ms ease-out both, pulse 2s cubic-bezier(0.4, 0, 0.6, 1) 450ms infinite; }
@keyframes skeleton-wait { 0%, 66% { opacity: 0; } 100% { opacity: 1; } }

/* macOS overlay scrollbar fix during streaming auto-scroll */
[data-slot="message-scroller-viewport"][data-autoscrolling] { scrollbar-color: auto; }
```

### 2.3 shadcn Token Bridge (`desktop/src/index.css:192-226`)
Every shadcn variable points purely at Pine's 22 UI roles so switching themes updates every control in one shot (`--radius: 0.625rem`):
- `--background: var(--bg)`, `--foreground: var(--text)`, `--card`/`--popover: var(--surface)`, `--secondary: var(--raised)`, `--muted: var(--sunk)`, `--accent: var(--hover)`, `--primary: var(--brand)`, `--primary-foreground: var(--on-accent)`, `--destructive: var(--bad)`, `--border`/`--input: var(--line)`, `--ring: var(--faint)` (**deliberately gray**, reserving `--brand` exclusively for active/running state!), `--sidebar: var(--side)`, `--sidebar-accent: var(--press)`, `--chart-1..5: brand / info / plan / warn / bad`.

---

## 3. Daemon-Side VS Code Theme Compiler (`src/theme-colors.ts`)

Instead of trusting user-supplied CSS stylesheets (which could leak data via `url(...)` or break layout), Pine ingests standard **VS Code Color Theme JSON/JSONC** files (`~/.pine/themes/*.json`, rejecting `"include"` directives) and compiles them inside the daemon into **75 sanitized hex/style strings** (`isResolved()` validates every entry against `/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/` or `"italic"|"normal"`):

1. **OKLCH Chroma Accent Selection (`chroma()`, `src/theme-colors.ts:71-79, 198-202`):** Walks `["button.background", "activityBarBadge.background", "progressBar.background", "textLink.foreground", "focusBorder", "editorCursor.foreground", "terminal.ansiBlue"]` and picks the first color with **OKLCH chroma `>= 0.05`** (skipping gray buttons!) AND WCAG contrast against `bg` `>= 2.6` (dark) or `>= 2.0` (light), then computes `onAccent` with `>= 3:1` contrast.
2. **Iterative WCAG Contrast Repair (`readable()`, lines 207–216):** Because many third-party VS Code themes ship unreadable low-contrast `descriptionForeground` or `comment` colors, `readable()` steps `t = 0..1` by `0.05`, mixing toward `text` until **`muted` hits `>= 4.5:1`** and **`faint` hits `>= 3.0:1`** against `bg`!
3. **Deterministic surface ladder (lines 226–253):** Derives `surface` (`mix(text, bg, 0.025)` dark / `60% white` light), `raised` (`5%`/`4%` toward text), `sunk` (`sideBar.background` if contrast `> 1.04`, else `15%` black / `5%` text), translucent `side` (`alpha(sunk, 0.88/0.86)` for macOS vibrancy!), `hover` (`7%/5.5%` muted), `press` (`12%/9%` muted), `line` (`10%/12%`), and `line-soft` (`7%/8%`).
4. **Unified TextMate Scope Resolution (`SCOPES` + `kin` fallback graph, lines 89–137, 256–296):** Resolves 24 TextMate scopes by longest dot-depth match (ignoring descendant selectors) with semantic kinship fallbacks—driving **both CodeMirror 6 (`Editor.tsx`) and Shiki (`markdown.tsx`)** from the exact same `--code-*` variables!
5. **Zero-flash boot persistence:** Electron `main.ts` saves the last validated `Look` object into `prefs.json` (`cleanLook`) so the next launch sets the `BrowserWindow` background and `nativeTheme` immediately before the daemon even finishes starting.

### All 13 Bundled VS Code Themes (`examples/home/themes/`)
- **Dark (8):** `pmndre.json` *(default Poimandres with `pine` overrides)*, `catppuccin-mocha.json`, `dracula.json`, `github-dark.json`, `gruvbox-dark.json`, `nord.json`, `one-dark-pro.json`, `tokyo-night.json`.
- **Light (5):** `catppuccin-latte.json`, `github-light.json`, `one-light.json`, `rose-pine-dawn.json`, `solarized-light.json`.
- **Storybook visual matrix (`desktop/.storybook/`):** Toolbar switches across all 13 themes (using `src/theme-colors.ts` directly with zero `fs`) at two canonical viewports: **`360px` (phone)** and **`1280px` (desktop)**.
