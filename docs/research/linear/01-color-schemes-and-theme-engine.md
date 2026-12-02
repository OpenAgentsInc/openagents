# 01 — Color Schemes, LCH Theme Engine & Desktop Chrome

Linear's visual polish starts from a single architectural decision: **there are no static per-theme hex tables**. Instead, Linear's internal design system—**Orbiter**—generates every surface, hairline border, text hierarchy, control fill, status hue, conversation card, and elevation shadow algorithmically in **CIE LCH** (`L* C* h°`) from a compact 3-part seed (`base`, `accent`, `contrast`), then emits native `lch()`, `color(display-p3 ...)`, or `#rrggbb` CSS values directly into Constructable Stylesheets (`document.adoptedStyleSheets`).

---

## 1. Perceptual CIE LCH Color Engine (`startup-entry.DvUyLPRT.js` @ `20,400..24,000`)

### 1.1 Runtime Gamut & Format Detection (`getColorFormat`)

Linear probes browser color-space support once and caches the winning format (`LCH` → `P3` → `RGB`):

```ts
function getColorFormat(): "LCH" | "P3" | "RGB" {
  if (typeof window === "undefined" || typeof window.CSS?.supports !== "function") return "RGB";
  if (window.CSS.supports("color", "lch(0% 0 0)")) return "LCH";
  if (window.CSS.supports("color", "color(display-p3 0 0 0)")) return "P3";
  return "RGB";
}

function toCss(format: "LCH" | "P3" | "RGB", [l, c, h, a]: LchTuple): string {
  if (format === "LCH") {
    return `lch(${round(l)}% ${round(c)} ${round(h)}${a === undefined ? "" : " / " + round(a)})`;
  }
  return format === "P3" ? lchToDisplayP3([l, c, h, a]) : lchToRgbHex([l, c, h, a]);
}
```

### 1.2 Built-in Perceptual Contrast & Gamut Solvers

Rather than hand-tuning accent/status text contrast for each theme, Orbiter ships four perceptual math primitives directly in the client bundle:

| Primitive | Implementation Details | Where Used |
| --- | --- | --- |
| **`getTextColor([L, C, H])`** | Returns `[L - C * 0.075 > 65 ? 0 : 100, Math.min(C / 2, C), H]` — chroma-compensated luminance threshold so saturated yellows/cyans flip to dark ink earlier than neutral grays. | Base ink polarity for `labelTitle`, `labelBase`, `blueForeground`..`yellowForeground`. |
| **`apcaContrast(fg, bg)`** | Full APCA (Accessible Perceptual Contrast Algorithm) luminance curve (`^0.56`/`^0.57` light-on-dark, `^0.65`/`^0.62` dark-on-light, `* 1.14`, offset `0.027`). | `sufficientContrastForText(a, b, threshold = 38)`. |
| **`lr(hue, labelTitle)`** | Binary search over `L ∈ [0, 100]` to hit APCA `> 38` against `labelTitle`; if unachievable at full chroma, steps chroma down through `[0.75C, 0.50C, 0.25C, 0]` and retries. | Derives `purpleBg`, `blueBg`, `tealBg`, `greenBg`, `yellowBg`, `orangeBg`, `redBg` for every custom theme. |
| **`fr(bg, fg)` + `clampChroma`** | Binary search over `L` with in-gamut sRGB chroma clamping (`clampChroma`) to guarantee WCAG 2.1 contrast ratio `>= 4.5` (`Bne = 4.5`). | `findMatchBg` and `findMatchActiveBg` in-page search highlights. |
| **`deltaE(a, b)`** | CIE CMC(l:c) perceptual color distance with hue-angle weighting (`164°..345°` sector). | Color similarity / deduplication checks. |
| **`mix(a, b, t)`** | Interpolates in linear CIE Lab/XYZ space (`Me(Pe(a))`) and clamps `L ∈ [0, 100]`, `C ∈ [0, 132]`, `H ∈ [0, 360]`. | `bgSelected`, `*Tint`, `textHighlight`, `findMatchBg`. |

---

## 2. All 11 Built-In Theme Presets & High-Contrast Twins (`startup-root.De7qLLlo.js` @ `1,598,400` & `2,593,150..2,596,500`)

Every Linear theme—including user-created custom themes—conforms to a single Zod schema (`K6` in `startup-entry.DvUyLPRT.js` @ `2,943,800`):

```ts
type LchTuple = [L: number, C: number, H: number, A?: number];
type ThemeSeed = { base: LchTuple; accent: LchTuple; contrast: number /* 0..100 */ };
type ThemeInput = ThemeSeed & { sidebarInput?: ThemeSeed };
```

High Contrast mode is activated automatically when macOS `nativeTheme.shouldUseHighContrastColors` is true, when `(prefers-contrast: more)` matches, or via the `developerHighContrastOverride` flag (`contrast` jumps to `90`):

| Theme Key | Display Name | Visibility | Normal `base` `[L, C, H]` | Normal `accent` `[L, C, H]` | `contrast` | High-Contrast Twin (`contrast: 90`) |
| --- | --- | --- | --- | --- | --- | --- |
| **`dark`** *(default dark)* | **Dark** | Public | `[5.52, 0.40, 272.0]` *(~`#09090B`)* | `[47.92, 59.30, 288.42]` *(Indigo)* | `27` | `base: [8.0, 0.75, 272.0]`, `contrast: 90` |
| **`classicDark`** | **Classic Dark** | Public | `fromCss("#1F2023")` | `fromCss("#5E6AD2")` | `30` | Same `base`/`accent`, `contrast: 90` |
| **`light`** *(default light)* | **Light** | Public | `[97.94, 0.50, 282.0]` *(~`#F9F9FB`)* | `[53.00, 52.26, 286.91]` | `30` | `base: [98.7, 0.5, 282.86]`, `contrast: 90` |
| **`pureLight`** | **Pure Light** | Public | `[100.0, 0.0, 142.92]` *(Pure `#FFF`)* | `[47.0, 59.0, 288.0]` | `20` | `contrast: 90`; `sidebarInput: { base: [100, 0, 139.09], contrast: 25 → 90 }` |
| **`magicBlue`** | **Magic Blue** | Public | `[9.47, 6.57, 282.86]` | `[42.89, 62.45, 291.57]` | `30` | Same `base`/`accent`, `contrast: 90` |
| **`ash`** | **Ash** | Hidden (legacy) | Aliases `light` (`uR`) | Aliases `light` | `30` | Aliases `light` HC (`nDt`) |
| **`dawn`** | **Dawn** | Hidden | `[14.55, 8.89, 312.94]` | `[43.99, 46.71, 350.94]` | `30` | — |
| **`midnight`** | **Midnight** | Hidden | `[4.34, 0.53, 285.25]` | `[55.23, 51.15, 22.76]` | `30` | — |
| **`pale`** | **Pale** | Hidden | `[18.66, 11.61, 279.05]` | `[45.12, 60.97, 303.57]` | `30` | — |
| **`harlequin`** | **Dev: Harlequin** | Hidden (dev) | `[97.30, 6.53, 323.20]` | `[55.57, 83.82, 305.54]` | `15` | Has dark vibrant `sidebarInput: { base: [28.56, 36.04, 305.89], contrast: 100 }` |
| **`custom`** | **Custom** | Public | User-saved `K6` JSON | User-saved `K6` JSON | `0..100` | Per-device & per-mode slots (`desktopLightId`, `desktopDarkId`, `mobileWebLightId`, `mobileWebDarkId`) |

> [!TIP]
> Notice how **`dark`** sits at `L = 5.52, C = 0.4, H = 272°` (a whisper-cool near-black, NOT pure `#000000`, and significantly deeper than `classicDark`'s `#1F2023`) while **`light`** sits at `L = 97.94, C = 0.5, H = 282°` (off-white cool tint) vs. **`pureLight`** at `L = 100, C = 0` with an independent `sidebarInput` (`contrast: 25`).

---

## 3. Algorithmic Token Generation (`generateTheme` @ `startup-entry.DvUyLPRT.js:29,660..37,000`)

### 3.1 Contrast Scaling Curves

Given `isLight = base[0] > 50` and `isPureWhite = isLight && base[0] > 97 && base[1] < 8`, `generateTheme` defines four non-linear contrast multipliers so high-contrast themes (`contrast: 90`) sharpen borders and controls faster than they shift background surfaces:

- **Surface step scale (`s`):** `o = min(contrast, 30) + max(contrast - 30, 0) * 0.25`; `s = (isLight ? -1 : 1) * o / 30`
- **Control step scale (`u`):** `u = (isLight ? -0.8 : 1) * o / 70`
- **Border step scale (`f`):** `f = (isLight ? -0.9 : 0.8) * (contrast + max(contrast - 30, 0) * 0.4) / 10`
- **Text contrast scale (`m`):** `m = (isLight ? -1 : 1) * (3 + (100 - contrast) / 70) / 4`

### 3.2 Generated Semantic Token Families (`87+` Color Tokens)

| Category | Generated Tokens | Key Algorithmic Details |
| --- | --- | --- |
| **Surfaces (9)** | `bgSub`, `bgSubHover`, `bgBase`, `bgBaseHover`, `bgShade`, `bgShadeHover`, `bgSelected`, `bgSelectedHover`, `bgFocus` | `bgSub` shifts dark `-3.25 L` (darker recess for sidebar/wells); `bgBaseHover` shifts `+4.25 L, +0.5 C` (dark) or `-3.5 L` (light); `bgSelected` mixes `base` with `accent` at `(1 + C/30) * (isLight ? 0.18 : 0.05)`. |
| **Opaque Borders (12)** | `bgBorder`, `bgBorderFaint`, `bgBorderSolid`, `bgBorderStrong` × `{base, Hover, Thin}` | **Retina `*Thin` compensation:** On `>= 2dppx` displays (`or === true`), `thinPixel` is `0.5px`, so `bgBorderThin` bumps LCH step from `L+4` → `L+6` (`bgBorderSolidThin`: `L+5` → `L+10`, `bgBorderStrongThin`: `L+20` → `L+26`) so half-pixel hairlines retain equal visual weight! |
| **Alpha Borders (12)** | `bgBorderAlpha*`, `bgBorderFaintAlpha*`, `bgBorderSolidAlpha*`, `bgBorderStrongAlpha*` | Converts opaque border LCH into pure black (`L=0`) or pure white (`L=100`) with exact alpha `t = (borderL - baseL) / (100 - baseL)` so translucent borders composite cleanly over arbitrary surfaces. |
| **Typography Inks (8)** | `labelTitle`, `labelTitleHover`, `labelBase`, `labelBaseHover`, `labelMuted`, `labelMutedHover`, `labelFaint`, `labelLink` | `labelTitle` strips chroma (`c: 0`) for maximum crispness; `labelBase`, `labelMuted`, `labelFaint` step down `-10 / -40 / -66 L` scaled by `te = (1 + |baseL - 50|/50)/2`; `labelLink` injects `accent`'s hue with `c: 70`. |
| **Controls (10)** | `controlPrimary*` (3), `controlSecondary*` (4), `controlTertiary*` (4) | `controlPrimary` = `accent`; `controlPrimaryLabel` clamps chroma to `min(5, accent.C)` for clean white/black button text; secondary/tertiary buttons step from `base` via `u`. |
| **Chrome & Search (5)** | `chromeTabBg{,Hover,Active}`, `findMatchBg`, `findMatchActiveBg` | `findMatchBg` mixes `yellow` (`[80, 90, 85]`) and `findMatchActiveBg` mixes `orange` (`[66, 80, 48]`), then binary-searches `L` via `fr()` to guarantee `>= 4.5:1` WCAG contrast with `labelTitle`. |
| **Conversation & Agent UI (10)** | `conversationBubbleBg`, `conversationCardBg{,Hover}`, `conversationRowBgHover`, `conversationCardBorder`, `conversationComposerBg`, `conversationComposerBorder{,Bottom}`, `conversationComposerRowBg{Hover,Active}`, `conversationComposerControlBg{Hover,Active}` | Dedicated surface ladder for Linear's AI agent / workbench conversation cards and composer, with asymmetric bottom border (`conversationComposerBorderBottom`) for subtle depth. |
| **7 Semantic Hue Families (49)** | `purple` (`[48, 59.31, 288.43]`), `blue` (`[80, 70, 267]`), `teal` (`[67.5, 45, 210]`), `green` (`[68/60, 64.37, 141.95]`), `yellow` (`[80, 90, 85]`), `orange` (`[66, 80, 48]`), `red` (`[58, 73, 29]`) × `{Base, BaseHover, Bg, Mid, Text, Foreground, Tint}` | Every `*Bg` is APCA-solved against `labelTitle`; `*Tint` mixes `base` with the hue at `3%` (dark) or `20%` (light). |
| **Multi-Layer Shadows (7)** | `shadowLow`, `shadowMedium`, `shadowHigh`, `shadowInset`, `shadowBorder`, `shadowColor`, `focusShadow` | Multi-stop ambient + key shadows scaled by contrast multiplier `_ = max(1, 1 + max(contrast - 30, 0) / (isLight ? 50 : 10))`. Dark `shadowHigh` uses **5 stacked shadow layers** (`0 4px 40px`, `0 3px 20px`, `0 3px 12px`, `0 2px 8px`, `0 1px 1px`). |

---

## 4. Recursive Sub-Themes & Constructable Stylesheets (`Hne` & `Cr`)

Every generated `Theme` object lazily memoizes **6 derived sub-themes** (memoized globally by deterministic structural hash `ur(input)`):

| Sub-Theme Method | Surface Shift | Typical UI Usage |
| --- | --- | --- |
| `theme.elevatedTheme()` | `base = adjust(bgBase, isLight ? {l: -8} : {l: +4.125, c: +0.5})` | Popovers, cards, dialogs, floating drawers |
| `theme.subTheme()` | `base = bgSub` (or returns `baseTheme` when descending from `elevation === 1`) | Recessed wells, secondary panes |
| `theme.sidebarTheme()` | Uses `sidebarInput` if provided, else `subTheme()`, plus overrides `controlSecondary`/`controlTertiaryHover` so sidebar buttons contrast cleanly | Left navigation rail |
| `theme.menuTheme()` | `base = adjust(bgBase, isLight ? {l: -8} : {l: +8, c: +0.5})` | Context menus, dropdowns, `Cmd+K` command menu |
| `theme.selectedTheme()` | `base = bgSelected` | Selected list rows & active containers |
| `theme.focusTheme()` | `base = bgFocus` | Keyboard-focused cards / inputs |

**Zero-Layout-Impact Injection (`Hne` `<ThemeProvider>`):**
- Rather than writing inline `style={{ "--color-...": ... }}` onto wrapper `<div>`s, `ThemeProvider` runs `Cr(theme)` inside `React.useInsertionEffect` and appends `.theme-provider-<hash> { --sx-...: ...; }` (or `:root { ... }` at root) into a single shared **`CSSStyleSheet` in `document.adoptedStyleSheets`** (`gr.replaceSync(...)`).
- Nested `<ThemeProvider>` elements render `<div className="theme-provider-<hash>" style={{ display: "contents" }}>`, contributing **zero CSS box-model nodes** to flex/grid layouts!

---

## 5. Electron Desktop Chrome & Native macOS Addons (`/Applications/Linear.app`)

Unlike Cursor (which layers macOS `vibrancy: "sidebar"` + translucent RGBA glass washes), Linear Desktop (`1.32.8`, `out/main/index.js` @ `840,983`) prioritizes **opaque, flicker-free native precision**:

### 5.1 `BrowserWindow` Configuration

```js
new BrowserWindow({
  width: 1280,
  height: 800,
  minWidth: 500,
  minHeight: 520,
  show: false,
  titleBarStyle: process.platform === "darwin" ? "hidden" : "default",
  trafficLightPosition: process.platform === "darwin" ? { x: 17, y: 12 } : undefined,
  backgroundColor: persistedThemeBg ?? (isDark ? "#090909" : "#ffffff"),
  autoHideMenuBar: true,
  // NOTE: vibrancy is intentionally NOT used (0 hits in out/main/index.js)
})
```

- **Dynamic traffic lights:** Renderer can reposition macOS window buttons at runtime (e.g., when toggling the desktop tab bar) via `ElectronBridge` IPC `updateTrafficLightPosition` → `win.setWindowButtonPosition({ x, y })`.
- **Zero-flash state bootstrap (`--linear-desktop-state=`):** Main process serializes initial `nativeTheme` (`shouldUseHighContrastColors`, `shouldDifferentiateWithoutColor`), `navigation` (`canGoBack`, `canGoForward`), `systemLocale`, and origin `host` into Chromium `additionalArguments`. `out/preload/index.js` parses `process.argv` synchronously (only when `process.isMainFrame && window.origin === e.host`), eliminating any async IPC flash on startup.
- **Drag-region reset (`@layer base`):** `:where(.electron) * { -webkit-app-region: initial }` with opt-in `._draggableRegion_1hiv5_2 { -webkit-app-region: drag }` (disabled globally when `html.electron-disable-drag` is set during resize/drag operations) and `._interactiveRegion_1hiv5_9` for buttons inside the titlebar.

### 5.2 Native macOS C++/ObjC Addons (`package.json` `optionalDependencies`)

| Native Addon | IPC Channels | Behavior & Guardrails |
| --- | --- | --- |
| **`@linear/desktop-haptics`** | `performHapticFeedback` | Triggers macOS `NSHapticFeedbackManager` (`generic`, `alignment`, `levelChange`). Guarded by a strict **`50ms` cooldown** rate-limiter in both preload and main so rapid list scrubbing never buzzes continuously. |
| **`@linear/desktop-force-press`** | `forcePress`, `forcePressEnabledChange`, `forcePressCaptureChange` | Attaches a native Force Touch observer to `win.getNativeWindowHandle()`, allowing deep trackpad presses on issues/items to trigger shortcuts (e.g., assign to self). |
| **`@linear/desktop-swipe-navigation`** | `swipeGesture`, `swipeNavigationEnabledChange` | Native macOS two-finger horizontal trackpad swipe observer for back/forward history navigation. |
| **Global Command Menu & Flare** | `openCommandMenu`, `commandMenuReady`, `flareStart`/`flareStop`/`flareUpload`, `runTerminalCommand`, `getInstalledTerminalApps` | Supports a system-wide floating Command Menu window, built-in bug video recording ("Flare"), and direct terminal launching from coding sessions. |
