# 07 — Design System, Theme Engine, Composer & Virtualized Diff UI

Conductor's frontend (`app.asar/frontend/`, Vite + React + Tailwind CSS v4 + TanStack Virtual) pairs a warm-neutral dark/light palette with user-shareable custom themes (`internal_theme_sharing`), keyboard-first sidebar/group navigation, animated hover cards, and crash-proof virtualized diff rendering.

---

## 1. Color System & Verbatim CSS Tokens (`index-Dlvn1X6B.css` & `renderApp-Dq5Gv9QB.css`)

Unlike standard Tailwind apps that use cool blue-tinted grays, Conductor overrides `--color-gray-100..900` with a **bespoke warm stone-espresso hex ramp** while using **perceptual OKLCH** for semantic status hues (PR states, CI checks, diff additions/deletions):

### 1.1 Warm Gray Surface Ramp & Typography Defaults

```css
:root {
  --font-sans: ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;

  /* Bespoke warm stone/espresso neutral scale */
  --color-gray-100: #eae8e6;
  --color-gray-200: #d2cecb;
  --color-gray-300: #bcb6b3;
  --color-gray-400: #a5a09c;
  --color-gray-500: #8e8885;
  --color-gray-600: #766f6b;
  --color-gray-700: #5f5854;
  --color-gray-800: #47423e;
  --color-gray-900: #2c2826;
}
```

*(Settings also expose `low_contrast_dark_mode`, `mono_font`, `file_ligatures_enabled`, `markdown_style`, and `zoom_level_v2`.)*

### 1.2 OKLCH Semantic Palette & Theme-Synced PR Status Colors (`0.103.0`)

In `0.103.0`, pull request links in chat messages render as rich status pills whose colors match the sidebar and command palette and **adapt to custom themes**:

| Semantic Role / PR State | Light / Dark OKLCH Ramp Tokens (`index-Dlvn1X6B.css`) |
| --- | --- |
| **Open / Passing (`green` / `emerald`)** | `oklch(79.2% .209 151.711)` (`green-400`), `oklch(72.3% .219 149.579)` (`green-500`), `oklch(62.7% .194 149.214)` (`green-600`) |
| **Merged (`purple` / `violet`)** | `oklch(71.4% .203 305.504)` (`purple-400`), `oklch(62.7% .265 303.9)` (`purple-500`), `oklch(60.6% .25 292.717)` (`violet-500`) |
| **Closed / Failing CI (`red` / `rose`)** | `oklch(70.4% .191 22.216)` (`red-400`), `oklch(63.7% .237 25.331)` (`red-500`), `oklch(57.7% .245 27.325)` (`red-600`) |
| **In-Progress / Pending Checks (`amber` / `yellow`)** | `oklch(82.8% .189 84.429)` (`amber-400`), `oklch(76.9% .188 70.08)` (`amber-500`), `oklch(85.2% .199 91.936)` (`yellow-400`) |
| **Review / Info (`blue` / `sky`)** | `oklch(70.7% .165 254.624)` (`blue-400`), `oklch(62.3% .214 259.815)` (`blue-500`), `oklch(74.6% .16 232.661)` (`sky-400`) |

### 1.3 Stacked Toast Notification Tokens (`renderApp-Dq5Gv9QB.css`)

```css
/* Light mode */
--conductor-toast-width: 356px;
--conductor-toast-bg: #fff;
--conductor-toast-border: hsl(0deg 0% 93%);
--conductor-toast-text: hsl(0deg 0% 9%);
--conductor-toast-description: hsl(0deg 0% 25%);
--conductor-toast-success-bg: hsl(143deg 85% 96%);
--conductor-toast-success-text: hsl(140deg 100% 27%);

/* Dark mode */
--conductor-toast-bg: #000;
--conductor-toast-border: hsl(0deg 0% 20%);
--conductor-toast-text: hsl(0deg 0% 99%);
--conductor-toast-description: hsl(0deg 0% 91%);
--conductor-toast-success-bg: hsl(150deg 100% 6%);
--conductor-toast-success-text: hsl(150deg 86% 65%);

/* Depth scale math */
--toast-scale: max(0, 1 - (var(--toast-index) * .05));
--toast-expanded-offset: calc((var(--toast-offset-y) + (var(--toast-index) * var(--conductor-toast-gap))) * var(--conductor-toast-direction));
```

---

## 2. Shell Chrome, Keyboard Accessibility & Composer UX (`0.103.0` Refinements)

1. **Three-Pane Configurable Shell (`left_panel_width`, `experimental_configurable_center_panel`, `right_panel_visible`):**
   - **Left Sidebar:** Groupable (`sidebar_group_by`) and filterable (`sidebar_repo_filter`, `sidebar_sort_by`) workspace tree with custom emoji sections, live PR status badges, optional live CPU/RAM `sidebar_resource_usage` meter (`CONDUCTOR_DESKTOP_PID` tree), and animated popover hover cards (*"Sidebar workspace hover cards animate and look like other popovers"*).
   - **Full Keyboard Navigation (`0.103.0`):** Sidebar workspace items, collapsible group headers, and footer action buttons participate in roving/tab keyboard focus with explicit focus-visible rings and hover states, paired with customizable `keybinding_overrides_v1`.
2. **Composer Pill Baseline, Queueing & Mid-Turn Steering:**
   - **Inline Pills (`@file`, `@session`, `/skill`, PR chips):** `0.103.0` aligned inline pill vertical metrics with surrounding line-box baselines (*"Fixed pills in the message box sitting slightly lower than the text around them"*).
   - **Send Modes (`default_message_send_mode`, `message_send_key`, `queue_messages_disabled`):** While an agent turn is active, users can either **steer immediately** (dispatching a live mid-turn steer to `claude`, `codex`, or `agy acp`) or **queue** messages in `session_messages` inbox/queue—with automatic queue hold when a provider hits a rate/quota limit (`holdsQueueForUsageLimit`).
   - **Scroll-to-Bottom on Send (`0.103.0` Fix):** Sending a message while scrolled up in a long transcript deterministically anchors scroll back to the new user turn.
3. **Crash-Proof Large Diffs (`tanstack_virtual_lists_enabled` + `SetTargetBranch`):**
   - Opening a workspace accidentally compared against an unrelated target branch can produce 100,000+ line diffs. `0.103.0` fixed renderer OOMs/freezes (*"Fixed Conductor freezing or crashing when opening a workspace with a very large diff"*) by capping per-file diff hydration, virtualizing file/hunk lists via TanStack Virtual, and letting agents repair wrong merge bases via `mcp__conductor__SetTargetBranch`.
