# 08 — Color Schemes, Design System, Window Chrome & Atomic UI

Ground-truth visual engineering audit of **Cursor `3.31.15`** (`/Applications/Cursor.app/Contents/Resources/app/`), covering its seven shipped VS Code theme JSON files (`extensions/theme-cursor/themes/*.json`), its programmatic **OKLCH `@anysphere/tokens` color engine** (`dark.ts`, `light.ts`, `high-contrast.ts`, `semantic-ladders.ts`, `cursor-surfaces.ts` inside `workbench.glass.main.js`), Electron macOS vibrancy and **Glass Multi-Agent** window chrome (`out/main.js`), typography scales, off-thread UI workers, and the dual **React 19 Compiler + StyleX (`@anysphere/ui`) / SolidJS** UI architecture.

> [!IMPORTANT]
> **Clean-Room Engineering & IP Note:** All hex, RGBA, and OKLCH color coordinates, CSS token formulas, layout geometry, and interaction contracts in `08`–`11` are documented strictly as clean-room architectural reference. OpenAgents never copies Cursor's proprietary brand assets, `#F54E00` brand mark, `.webm` splash animations, or product iconography; adapt the **perceptual OKLCH surface hierarchy, `color-mix()` token derivation ladders, macOS vibrancy washes, and editor ergonomics** under OpenAgents' own visual identity.

---

## 1. Dual Theme Architecture: Static VS Code JSONs vs. `@anysphere/tokens` OKLCH Engine

Cursor `3.31.15` operates **two coordinated theme pipelines** depending on whether a window runs in **Classic IDE Mode** (`workbench.desktop.main.js`, `body:not([data-cursor-glass-mode=true])`) or **Glass Multi-Agent Mode** (`workbench.glass.main.js`, `body[data-cursor-glass-mode=true]`):

```mermaid
flowchart LR
    subgraph Classic["Classic IDE Mode (body:not([data-cursor-glass-mode=true]))"]
        JSON["extensions/theme-cursor/themes/*.json\n(or any 3rd-party VS Code theme)"]
        VSC["--vscode-* CSS Variables\n(288-335 workbench color slots)"]
        BRIDGE["legacy-workbench-core-css.ts\ncolor-mix(in srgb, var(--vscode-*) N%, transparent)"]
        JSON --> VSC --> BRIDGE
    end

    subgraph Glass["Glass Multi-Agent Mode (body[data-cursor-glass-mode=true])"]
        OKLCH["@anysphere/tokens Core Palettes\ndark.ts | light.ts | high-contrast.ts\nlight-high-contrast.ts | *-colorblind.ts"]
        LADDERS["semantic-ladders.ts + semantic-gray.ts\n+ semantic-evaluate.ts"]
        SURF["cursor-surfaces.ts + themeMainService.js\nmacOS Vibrancy ('sidebar') + Translucent Washes"]
        OKLCH --> LADDERS --> SURF
    end

    BRIDGE --> TOK["Unified --cursor-* (185) + --glass-* (55)\n+ --composer-* (31) + --conversation-* (30)"]
    SURF --> TOK
```

1. **Classic Workbench Compatibility (`legacy-workbench-core-css.ts`):** Because IDE users install arbitrary third-party VS Code themes (`Monokai`, `Solarized`, `Default Dark Modern`, etc.), Cursor's classic workbench cannot hardcode light/dark hex values in agent components. Instead, `body:not([data-cursor-glass-mode=true]) .monaco-workbench` dynamically synthesizes **166 `--cursor-*` tokens** from `--vscode-editor-foreground`, `--vscode-dropdown-background`, `--vscode-widget-shadow`, and `--vscode-charts-*` via `color-mix(in srgb, ...)`.
2. **Modern `@anysphere/tokens` OKLCH Compiler (`cursor-core-themes.ts`):** For Cursor's native **Glass** multi-agent environment and `@anysphere/ui` React components, Anysphere authors six core palettes directly in **perceptually uniform `oklch(L C H)`** (`dark.ts`, `light.ts`, `high-contrast.ts`, `light-high-contrast.ts`, `dark-colorblind.ts`, `light-colorblind.ts`). `core-cursor-css.ts` emits sRGB hex fallbacks first and wraps exact `oklch(...)` declarations inside `@supports (color: oklch(0 0 0))`.

---

## 2. The Seven Bundled `theme-cursor` Palettes (Exact Hex & Alpha)

`extensions/theme-cursor/package.json` registers **7 official themes** (`116` TextMate `tokenColors` rules each, `semanticHighlighting: true`):

| Theme Label | File | `uiTheme` | `colors` Keys | Visual Character |
|---|---|---|---|---|
| **Cursor Dark** *(Default)* | `cursor-dark-color-theme.json` | `vs-dark` | `288` | Neutral charcoal (`#141414` chrome / `#191919` editor), `#F5F5F5` warm-white ink, `#1372DA` blue CTA |
| **Cursor Dark Midnight** | `cursor-dark-midnight-color-theme.json` | `vs-dark` | `258` | Nord-inspired cool slate (`#191c22` chrome / `#1e2127` editor), `#d8dee9` / `#7b88a1` ink, `#88c0d0` frost cyan |
| **Cursor Dark High Contrast** | `cursor-dark-hc-color-theme.json` | `hc-black` | `268` | Near-black `#0A0A0A` surfaces, `#F0F0F0` high-contrast ink, `#88C0D0` badges |
| **Cursor Dark v2 Colorblind (Beta)** | `cursor-dark-colorblind-color-theme.json` | `vs-dark` | `288` | `#141414` / `#191919` neutral dark base with blue (`#1E86FC`) vs. orange (`#FD690F`) diff polarity |
| **Cursor Light** | `cursor-light-color-theme.json` | `vs` | `292` | Crisp `#FCFCFC` chrome / `#FFFFFF` editor, `#1C1C1C` charcoal ink, `#1680F3` blue CTA |
| **Cursor Light High Contrast** | `cursor-light-hc-color-theme.json` | `hc-light` | `335` | `#FCFCFC` unified surface, `#0F0F0F` ink, solid `#747474` `1px` borders, `#0C56A8` navy focus/CTA |
| **Cursor Light Colorblind** | `cursor-light-colorblind-color-theme.json` | `vs` | `292` | `#FCFCFC` / `#FFFFFF` light base with `#1E86FC38` inserted / `#FD690F57` removed diff ramps |

### 2.1 Master Workbench Surface, Ink, Border & Control Matrix

Notice Cursor's signature **single-ink alpha ramp** in `Cursor Dark` and `Cursor Light`: rather than inventing dozens of slightly mismatched gray hex codes, nearly every secondary text, line number, border, selection, and hover slot is an **8-digit hex alpha step** over `#F5F5F5` (Dark) or `#1C1C1C` (Light):

- `BD` = `74.1%` alpha (secondary foreground / inactive tab / sidebar ink)
- `A8` = `65.9%` alpha (titlebar active foreground / badge ink)
- `99` = `60.0%` alpha (status bar / breadcrumbs / comments)
- `80` = `50.2%` alpha (icons / inactive titlebar)
- `5C` = `36.1%` alpha (placeholders / gutter line numbers)
- `33` = `20.0%` alpha (input border / focus border / hover widget border / indent guides)
- `24` = `14.1%` alpha (secondary button / active status item / widget shadow)
- `1F` = `12.2%` alpha (widget border / tab border / sash hover)
- `14` = `7.8%` alpha (hairline dividers: sidebar, titlebar, panel, statusbar, command center, selection)

| Workbench Slot | Cursor Dark | Dark Midnight | Dark HC | Cursor Light | Light HC |
|---|---|---|---|---|---|
| `editor.background` | `#191919` | `#1e2127` | `#0A0A0A` | `#FFFFFF` | `#FCFCFC` |
| `sideBar.background` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `activityBar.background` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `titleBar.activeBackground` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `panel.background` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `statusBar.background` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `editorWidget.background` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `editorHoverWidget.background` | `#141414` | `#20242c` | `#1A1A1A` | `#FCFCFC` | `#FCFCFC` |
| `dropdown.background` | `#191919` | `#191c22` | `#0A0A0A` | `#FFFFFF` | `#FCFCFC` |
| `input.background` | `#191919` | `#272c3655` | `#2A2A2A55` | `#FFFFFF` | `#FCFCFC` |
| `editor.lineHighlightBackground` | `#2A2A2A` | `#434c5e33` | `#434C5E44` | `#EDEDED` | `#E9E9E9` |
| `tab.activeBackground` | `#191919` | `#1e2127` | `#0A0A0A` | `#FFFFFF` | `#FCFCFC` |
| `tab.inactiveBackground` | `#141414` | `#191c22` | `#0A0A0A` | `#FCFCFC` | `#FCFCFC` |
| `foreground` / `editor.foreground` | `#F5F5F5` | `#7b88a1` | `#F0F0F0` | `#1C1C1C` | `#0F0F0F` |
| `descriptionForeground` | `#F5F5F5BD` | — | — | `#1C1C1CBD` | `#0F0F0FBD` |
| `sideBar.foreground` | `#F5F5F5BD` | `#7c818e` | `#F0F0F0BD` | `#1C1C1CBD` | `#0F0F0F` |
| `titleBar.activeForeground` | `#F5F5F5A8` | `#4b5163` | `#F0F0F0` | `#1C1C1CA8` | `#0F0F0F` |
| `statusBar.foreground` | `#F5F5F599` | `#4b5163` | `#F0F0F0` | `#1C1C1C99` | `#0F0F0F` |
| `icon.foreground` | `#F5F5F580` | — | — | `#1C1C1C80` | `#0F0F0F` |
| `input.placeholderForeground` | `#F5F5F55C` | `#d8dee999` | `#F0F0F099` | `#1C1C1C5C` | `#0F0F0FBD` |
| `editorLineNumber.foreground` | `#F5F5F55C` | `#4c566a` | `#F0F0F099` | `#1C1C1C5C` | `#0F0F0FBD` |
| `sideBar.border` / `panel.border` | `#F5F5F514` | `#ffffff0d` | `#F0F0F01a` | `#1C1C1C14` | `#747474` |
| `widget.border` / `tab.border` | `#F5F5F51F` | `#ffffff0d` | `#F0F0F01a` | `#1C1C1C1F` | `#747474` |
| `input.border` / `focusBorder` | `#F5F5F533` | `#272c36` / `#0000` | `#2A2A2A` / `#0000` | `#1C1C1C33` | `#747474` / `#0C56A8` |
| `selection.background` | `#F5F5F514` | `#88c0d033` | `#F0F0F033` | `#1C1C1C14` | `#0F0F0F24` |
| `button.background` | `#1372DA` | `#434c5e` | `#88C0D0` | `#1680F3` | `#0C56A8` |
| `button.foreground` | `#191919` | `#d8dee9` | `#000000` | `#FFFFFF` | `#FCFCFC` |
| `button.hoverBackground` | `#288AFC` | `#4c566a` | `#88C0D0CC` | `#0B6DD3` | `#084487` |
| `button.secondaryBackground` | `#F5F5F524` | `#3b4252` | `#2A2A2A` | `#1C1C1C14` | `#E9E9E9` |
| `activityBarBadge.background` | `#ACCFFF` | `#88c0d0` | `#88C0D0` | `#054991` | `#044285` |
| `activityBarBadge.foreground` | `#141414` | `#1d2128` | `#000000` | `#FCFCFC` | `#FCFCFC` |

### 2.2 Diff, Diagnostic, Chart & Terminal ANSI Colors (`Cursor Dark` vs. `Cursor Light`)

| Semantic Slot | Cursor Dark | Cursor Light | Colorblind Variant (`DarkCB` / `LightCB`) |
|---|---|---|---|
| `diffEditor.insertedLineBackground` | `#14C16F24` | `#14C16F24` | `#1E86FC24` (blue line wash) |
| `diffEditor.insertedTextBackground` | `#00B06838` | `#00B06838` | `#1E86FC38` (blue char highlight) |
| `diffEditor.removedLineBackground` | `#FE324138` | `#FB2B3E24` | `#FD690F24` (orange line wash) |
| `diffEditor.removedTextBackground` | `#FE324157` | `#FB2B3E3D` | `#FD690F57` (orange char highlight) |
| `errorForeground` | `#FF7F7A` | `#AD1F2A` | `#FF7F7A` / `#AD1F2A` |
| `charts.red` | `#FF6161` | `#CD2834` | `#FF6161` / `#CD2834` |
| `charts.orange` | `#FF8750` | `#C14C00` | `#FF8750` / `#C14C00` |
| `charts.yellow` | `#F69F16` | `#AA6300` | `#F69F16` / `#AA6300` |
| `charts.green` | `#41CB7E` | `#00854A` | `#41CB7E` / `#00854A` |
| `charts.blue` | `#71AEFF` | `#0B6DD3` | `#71AEFF` / `#0B6DD3` |
| `charts.purple` | `#AD90FF` | `#7547D0` | `#AD90FF` / `#7547D0` |
| `terminal.ansiRed` / `BrightRed` | `#FF6161` / `#FF7F7A` | `#AD1F2A` / `#CD2834` | Same |
| `terminal.ansiGreen` / `BrightGreen` | `#14C16F` / `#41CB7E` | `#00723E` / `#00854A` | Same |
| `terminal.ansiYellow` / `BrightYellow` | `#F69F16` / `#FFB238` | `#905300` / `#AA6300` | Same |
| `terminal.ansiBlue` / `BrightBlue` | `#288AFC` / `#71AEFF` | `#085AB2` / `#0B6DD3` | Same |
| `terminal.ansiCyan` / `BrightCyan` | `#13B7A2` / `#3FD0BD` | `#007062` / `#008273` | Same |
| `terminal.ansiMagenta` / `BrightMagenta` | `#F25EA3` / `#FF82BC` | `#881551` / `#C62378` | Same |

### 2.3 Syntax Highlighting & Semantic Token Philosophy

Cursor's custom `Cursor Dark` and `Cursor Light` syntax themes use **intentional typographic styling** (`italic` structural keywords & parameters, `underline` nominal type definitions in semantic tokens) to distinguish language constructs without rainbow saturation:

| Construct | Cursor Dark (`cursor-dark`) | Cursor Light (`cursor-light`) | Dark Midnight (`Nord` family) |
|---|---|---|---|
| Comments | `#F5F5F599` *(italic)* | `#1C1C1C99` *(italic)* | `#4C566A` |
| Strings & String Punctuation | `#C699E3` / `#AD90FF` | `#7547D0` | `#A3BE8C` |
| Keywords & Storage Modifiers | `#FF7F7A` *(structural italic)* | `#8E1921` *(structural italic)* | `#81A1C1` |
| Functions, Methods & Decorators | `#FFB238` / `#FF8750` | `#C14C00` | `#88C0D0` |
| Classes, Types, Interfaces & Enums | `#ACCFFF` *(semantic `underline`)* | `#054991` *(semantic `underline`)* | `#8FBCBB` |
| Builtin Library Symbols | `#3FD0BD` | `#008273` | `#88C0D0` |
| Constants & Readonly Variables | `#ACCFFF` | `#054991` | `#D8DEE9` |
| Numbers / Integers | `#F25EA3` | `#881551` | `#B48EAD` |
| Parameters | `#F5F5F5` *(italic)* | `#1C1C1C` *(italic)* | `#D8DEE9` |
| HTML/JSX Tags | `#41CB7E` | `#00723E` | `#81A1C1` |

---

## 3. `@anysphere/tokens` OKLCH Core Palette (`dark.ts`, `light.ts`, `high-contrast.ts`)

Inside `workbench.glass.main.js` (`bytes 12,137,230–12,235,679`), Cursor defines its modern cross-surface color system in **OKLCH**. Because OKLCH lightness `L` is perceptually linear, Cursor spaces its four neutral elevation tiers (`sidebar` -> `chrome` -> `pane` -> `elevated`) at exact ~`0.02` `L` increments in Dark mode (`0.173` -> `0.1913` -> `0.2134` -> `0.2393` at `0` chroma):

### 3.1 Core Surface, Ink & Status OKLCH Primitives

| Token Slot (`--cursor-<kebab>`) | `dark.ts` (`QSl`) | `light.ts` (`ZSl`) | `high-contrast.ts` (`JSl`) | Hex Fallback (`:root`) |
|---|---|---|---|---|
| `sidebar` | `oklch(0.173 0 0)` | `oklch(0.9702 0 0)` | `oklch(0.145 0 0)` | `#101010` / `#F5F5F5` |
| `chrome` | `oklch(0.1913 0 0)` | `oklch(0.9911 0 0)` | `oklch(0.145 0 0)` | `#141414` / `#FCFCFC` |
| `pane` | `oklch(0.2134 0 0)` | `oklch(1 0 0)` | `oklch(0.145 0 0)` | `#191919` / `#FFFFFF` |
| `elevated` | `oklch(0.2393 0 0)` | `oklch(1 0 0)` | `oklch(0.145 0 0)` | `#1F1F1F` / `#FFFFFF` |
| `base` *(Primary Ink)* | `oklch(0.9702 0 0)` | `oklch(0.2264 0 0)` | `oklch(0.955 0 0)` | `#F5F5F5` / `#1C1C1C` |
| `onPrimary` | `oklch(0.9702 0 0)` | `oklch(1 0 0)` | `oklch(0.226 0.013 264.284)` | `#F5F5F5` / `#FFFFFF` |
| `brand` | `oklch(0.6522 0.2135 37.99)` | `oklch(0.6522 0.2135 37.99)` | `oklch(0.652 0.214 37.99)` | `#F54E00` |
| `accent` | `oklch(0.7433 0.134 255.93)` | `oklch(0.5435 0.1768 255.46)` | `oklch(0.758 0.129 249.583)` | `#71AEFF` / `#0B6DD3` |
| `accentFill` | `oklch(0.5603 0.179 255.59)` | `oklch(0.6085 0.1941 255.49)` | `oklch(0.758 0.129 249.583)` | `#1372DA` / `#1680F3` |
| `focus` | `oklch(0.6309 0.1961 255.51)` | `oklch(0.6085 0.1941 255.49)` | `oklch(0.865 0.177 90.382)` | `#288AFC` |
| `success` / `added` | `oklch(0.7496 0.1623 154.54)` | `oklch(0.5415 0.1347 154.68)` | `oklch(0.767 0.161 152.813)` | `#41CB7E` |
| `warn` / `modified` | `oklch(0.7718 0.1633 69.71)` | `oklch(0.5675 0.1287 63.66)` | `oklch(0.894 0.139 90.467)` | `#F69F16` |
| `danger` / `removed` | `oklch(0.6976 0.193 23.54)` | `oklch(0.5527 0.199 23.57)` | `oklch(0.712 0.181 22.839)` | `#FF6161` |
| `untracked` / `cyan` | `oklch(0.7582 0.103 180.07)` | `oklch(0.548 0.097 180.06)` | `oklch(0.797 0.112 186.504)` | `#13B7A2` |
| `diffAddedLineBackground` | `oklch(0.7135 0.1743 154.55 / 0.08)` | `oklch(0.7135 0.1743 154.55 / 0.14)` | `oklch(0.768 0.075 131.063 / 0.2)` | `#14C16F14` |
| `diffAddedTextBackground` | `oklch(0.7135 0.1743 154.55 / 0.2)` | `oklch(0.7135 0.1743 154.55 / 0.22)` | `oklch(0.768 0.075 131.063 / 0.133)` | `#14C16F33` |
| `diffRemovedLineBackground` | `oklch(0.648 0.2354 23.74 / 0.08)` | `oklch(0.6382 0.2372 23.53 / 0.22)` | `oklch(0.606 0.121 15.342 / 0.2)` | `#FE324114` |
| `diffRemovedTextBackground` | `oklch(0.648 0.2354 23.74 / 0.2)` | `oklch(0.6382 0.2372 23.53 / 0.34)` | `oklch(0.606 0.121 15.342 / 0.133)` | `#FE324133` |

### 3.2 Nine Named Hue Families & 8-State Slots

Every named hue (`red` `H≈23.5°`, `orange` `H≈44.1°`, `yellow` `H≈69.7°`, `green` `H≈154.5°`, `cyan` `H≈180.1°`, `blue` `H≈255.9°`, `magenta` `H≈355.7°`, `purple` `H≈294.1°`, `brown` `H≈62.9°`, `gray` `C=0`) defines **8 explicit state primitives** in `dark.ts` and `light.ts`:

- `<hue>` (base swatch)
- `<hue>Fill`, `<hue>FillHover`, `<hue>FillPressed`, `<hue>FillBright`
- `<hue>Foreground`, `<hue>ForegroundHover`, `<hue>ForegroundBright`

`semantic-ladders.ts` (`fkl`, `RQf`, `xQf`) then expands those primitives into quaternary/quinary transparency ladders via deterministic mixing percentages:

| Role Family | Primary | Secondary | Tertiary | Quaternary | Quinary |
|---|---|---|---|---|---|
| **Neutral Text (`RQf` / Classic)** | `100%` | `84%` (`74%` classic) | `72%` (`60%` classic) | `60%` (`36%` classic) | — |
| **Neutral Icon (`xQf` / Classic)** | `100%` | `76%` (`66%` classic) | `64%` (`52%` classic) | `52%` (`28%` classic) | — |
| **Hue / Git / Status Text** | `100%` | `78%` (`88%` HC) | `64%` (`76%` HC) | `40%` (`64%` HC) | — |
| **Hue / Git / Status Icon** | `100%` | `70%` (`80%` HC) | `56%` (`68%` HC) | `32%` (`56%` HC) | — |
| **Hue Fill Background (`hue.bg`)** | `100%` | `12%` (`24%` classic) | `8%` | `6%` | `4%` |
| **Git Fill Background (`git.bg`)** | `100%` | `24%` | `12%` | `8%` | — |
| **Status Fill Background (`status.bg`)** | `100%` | `20%` | `18%` | `10%` | `8%` |
| **Hue / Semantic Stroke (`border`)** | `56%` (`92%` added/removed) | `32%` (`42%` classic) | `20%` | `12%` | — |

---

## 4. Window Chrome, macOS Vibrancy & Glass Multi-Agent Geometry

Cursor `3.31.15` ships **two complete Electron renderer entrypoints** inside `out/vs/workbench/`:

1. **`workbench.desktop.main.js` (`40.0 MB`) + `workbench.desktop.main.css` (`1.27 MB`):** The classic multi-pane VS Code workbench (`ActivityBar` + `SideBar` + `EditorGroups` + `Panel` + `AuxiliaryBar` Composer).
2. **`workbench.glass.main.js` (`48.7 MB`) + `workbench.glass.main.css` (`1.29 MB`):** Cursor's agent-first **Glass** window mode (`isAgentsWindow`, `--glass`), which replaces traditional IDE chrome with translucent macOS vibrancy, multi-agent sidebar tabs, floating drawers, and card-based conversation surfaces.

### 4.1 Electron Native Vibrancy & Window Backing (`out/main.js` — `themeMainService.js`)

When creating or updating a Glass `BrowserWindow` (`setWindowGlassMode`), `themeMainService.js` configures OS-native translucency differently on macOS vs. Windows and disables translucency automatically in High Contrast:

| Glass Theme (`getGlassThemeForVibrancy`) | macOS `vibrancy` (`iw`) | macOS `visualEffectState` | macOS `backgroundColor` (`sw`) | Windows `backgroundMaterial` (`e0`) | Windows `backgroundColor` (`t0`) |
|---|---|---|---|---|---|
| `"cursor-dark"` | `"sidebar"` | `"active"` | `#40000000` *(25% alpha black)* | `"mica"` | `#00000000` |
| `"cursor-light"` | `"sidebar"` | `"active"` | `#00FFFFFF` *(0% alpha white)* | `"mica"` | `#00FFFFFF` |
| `"cursor-dark-high-contrast"` | `undefined` *(off)* | — | `#01000000` *(opaque fallback)* | `"none"` | `#01000000` |
| `"cursor-light-high-contrast"` | `undefined` *(off)* | — | `#01FFFFFF` *(opaque fallback)* | `"none"` | `#01FFFFFF` |

### 4.2 `cursor-surfaces.ts` Translucent Surface Wash Matrix

Above the OS vibrancy layer, `cursor-surfaces.ts` (`CQf`) blends `--cursor-bg-sidebar` and `--cursor-bg-chrome` with `transparent` so sidebar panes let more desktop wallpaper bleed through (`36%`–`42%` opacity) while reading/chat panes stay high-legibility (`72%`–`88%` opacity):

| Surface Token | Opaque / HC Fallback | Glass Dark (`translucentRoot && vibrancy`) | Glass Light (`translucentRoot && vibrancy`) |
|---|---|---|---|
| `--glass-surface-background` | `var(--cursor-bg-editor)` | `rgb(0 0 0 / 42%)` | `rgb(255 255 255 / 16%)` |
| `--glass-onboard-surface-background` | `var(--glass-surface-background)` | `rgb(0 0 0 / 1%)` | `rgb(255 255 255 / 36%)` |
| `--glass-sidebar-surface-background` | `var(--cursor-bg-sidebar)` | `color-mix(in srgb, var(--cursor-bg-sidebar) 36%, transparent)` | `color-mix(in srgb, var(--cursor-bg-sidebar) 42%, transparent)` |
| `--glass-chat-surface-background` | `var(--cursor-bg-chrome)` | `color-mix(in srgb, var(--cursor-bg-chrome) 72%, transparent)` *(88% w/ `panelCards`)* | `color-mix(in srgb, var(--cursor-bg-chrome) 84%, transparent)` |
| `--glass-editor-surface-background` | `var(--cursor-bg-chrome)` | `color-mix(in srgb, var(--cursor-bg-chrome) 72%, transparent)` | `color-mix(in srgb, var(--cursor-bg-chrome) 84%, transparent)` |
| `--glass-chat-bubble-background` | `var(--cursor-bg-elevated)` | `var(--cursor-bg-elevated)` + `backdrop-filter: blur(10px)` | `white` *(non-vibrancy)* / `var(--cursor-bg-elevated)` |
| `--glass-agent-panel-inactive-tile-opacity` | `1` | `0.8` | `0.96` |

### 4.3 Window Chrome, Traffic Lights & Layout Dimensions

- **macOS Traffic Lights & Titlebar (`main.js`):**
  - Uses `titleBarStyle: "hidden"` with `insetButtonPlacement` (`updateWindowControls`), dynamically computing `n.setWindowButtonPosition(...)` using titlebar height and `zoomFactor` (or `{ x: -100, y: 7 }` when `hideTrafficLights === true`), and `t.setSheetOffset(32 | 28)` for native macOS sheets.
  - Windows uses `n.setTitleBarOverlay({ color, symbolColor, height: height - 1 })`.
- **Key Chrome & Transcript Pixel Geometry:**
  - **Glass top chrome bar:** `--glass-chrome-bar-height: 40px` (`44px` comfortable variant), horizontal padding `var(--cursor-spacing-3)` (`12px`), control button size `24px` (`28px` variant), hairline `1px`.
  - **Glass in-app menu bar:** `--glass-in-app-menu-bar-height: 36px`.
  - **Composer / Transcript max width:** `--composer-max-width: 840px`; human bubble max width `--conversation-bubble-max-width: min(640px, calc(100% - 0px))`; opposed human bubble start inset `--conversation-opposed-inset-human: max(32px, clamp(0px, (100% - 480px) * 0.4, 20%))`.
  - **Prompt Input editor bounds:** min-height `--cursor-spacing-9` (`36px`), max-height `200px`, outer border-radius `20px` (`--prompt-input-border-radius`), Dynamic Island collapsed pill `8rem` -> `14rem` (`--cursor-radius-3xl` = `16px`).
  - **Markdown / Plan document editor:** `--markdown-lexical-editor-max-width: 800px` with inline gutter `max(64px, calc((100% - 800px) / 2))`; Kanban bleed gutter `max((100cqw - 768px) / 2, 16px)`.

---

## 5. Typography, Font Detection & Optical Tracking

Cursor separates **compact IDE chrome typography** (`11px`–`13px`) from **long-form AI transcript reading typography** (`14px`–`15px` with `22px`–`24px` leading):

### 5.1 Font Stacks

- **UI Sans (`--cursor-font-family-sans`):**
  `var(--cursor-font-family, var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif))`
- **Code & Tool Monospace (`--cursor-font-family-mono`):**
  `var(--monaco-monospace-font, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace)`
- **Numeric tabular alignment:** `.glass-194cz7a { font-feature-settings: "lnum" 1, "tnum" 1; }` and `font-variant-numeric: tabular-nums` on token counters, diff stats, durations, and timestamps.
- **Canvas Monospace Classifier (`installed-font-families.js`):** For Glass typography settings (`use-glass-typography.react.js`), Cursor enumerates system fonts and classifies a font as monospace on a 2D `<canvas>` at `16px` by measuring `["i", "l", "W", "M", "1"]` and requiring every glyph width to match within `<= 0.01px`.

### 5.2 Type Scale, Line Heights & Optical Letter Spacing (`:root`)

| Scale Step | Size Token | `px` | Line-Height Token | `px` | Letter-Spacing Token | Tracking | Primary Surface Usage |
|---|---|---|---|---|---|---|---|
| `2xs` | `--cursor-font-size-2xs` | `10px` | `--cursor-line-height-2xs` | `12px` | — | `0px` | Micro badges (`MAX`, shortcut caps) |
| `xs` | `--cursor-font-size-xs` | `11px` | `--cursor-line-height-xs` | `14px` | `--cursor-letter-spacing-xs` | `+0.07px` | Bookmarks, timestamps, dense pills |
| `sm` | `--cursor-font-size-sm` | `12px` | `--cursor-line-height-sm` | `16px` | `--cursor-letter-spacing-sm` | `0px` | Agent sidebar tabs, mention chips, menus |
| `base` | `--cursor-font-size-base` | `13px` | `--cursor-line-height-base` | `18px` | `--cursor-letter-spacing-base` | `-0.08px` | Workbench UI controls, tray headers, buttons |
| `lg` | `--cursor-font-size-lg` | `14px` | `--cursor-line-height-lg` | `22px` | `--cursor-letter-spacing-lg` | `-0.15px` | Classic composer prose & tool call cards |
| `transcript` | `--cursor-font-size-transcript` | `15px` | `--cursor-line-height-transcript` | `24px` | `--cursor-letter-spacing-lg` | `-0.24px` *(Glass)* | Glass AI transcript prose & human edit input |
| `xl` | `--cursor-font-size-xl` | `17px` | `--cursor-line-height-xl` | `21px` | `--cursor-letter-spacing-xl` | `+0.08px` | Section headings, dialog titles |
| `2xl` | `--cursor-font-size-2xl` | `20px` | `--cursor-line-height-2xl` | `22px` | `--cursor-letter-spacing-2xl` | `-0.46px` | Onboarding & project headers |
| `3xl` | `--cursor-font-size-3xl` | `22px` | `--cursor-line-height-3xl` | `26px` | `--cursor-letter-spacing-3xl` | `-0.26px` | Empty-state hero titles |

---

## 6. Frontend Stack, Trusted Types & Off-Thread Workers

Inspecting `workbench.html` Content-Security-Policy `trusted-types` and the `9,236` preserved module headers in `workbench.glass.main.js` reveals how Cursor's UI is engineered for 120 Hz responsiveness:

1. **Coexisting UI Frameworks (`SolidJS` -> `React 19 Compiler`):**
   - Classic Cursor IDE contributions inside `workbench.desktop.main.js` (`5,185` modules) use **SolidJS** (`trusted-types: solidjs`, fine-grained reactive signals) + **Meta Lexical** (`aislash-editor`).
   - Modern `@anysphere/ui` and **Glass** (`9,236` modules in `workbench.glass.main.js`) use **React 19 with `react-compiler-runtime` (`c(N)` memo-cache slots)**, **Base UI** headless `.mjs` primitives (`Combobox`, `Menu`, `Popover`, `Dialog`, `PreviewCard`, `Tooltip`, `Collapsible`, `NumberField`), **Meta StyleX** atomic CSS (`ui-*` and `glass-*` hashes), and **TipTap / ProseMirror** (`PromptInput`).
2. **Strict `trusted-types` Policies (`workbench.html`):**
   - Enforces `require-trusted-types-for 'script'` with explicit policies for `anysphereUiPolicy`, `dompurify#anysphere-ui`, `ProseMirrorClipboard`, `aibubble`, `aibubble2`, `aibubbleSearch`, `solidjs`, `editorCppGhostText`, and `shikiWorkerFactory`.
3. **Off-Main-Thread Worker Offloading:**
   - **Syntax Highlighting:** `shikiWorkerFactory` + `workerLineTokenization.js` + `vscodeCodeTokenCache.js` tokenize streamed Markdown code blocks and `DefaultDiff` hunks off the UI thread.
   - **Virtualized Transcript Scroller:** `composerConvHeaders:<cid>:000000` pre-caches `contentHeightHint` and `grouping` metadata per bubble so `.virtualized-composer-messages-row-body` never parses off-screen bubble JSON, while `.markdown-editor-react__richtext-content` applies `content-visibility: auto; contain-intrinsic-block-size: auto 1.5em` (`12em` on `pre/ul/ol/blockquote/table`).
   - **Animation Suppression on Route/Agent Switch (`use-animation-suppression-on-change.react.js`):** Suppresses CSS transitions (`--glass-panel-ms: 0ms`) for exactly one commit frame when switching active agent tabs so layout transitions never rubber-band between conversations.
