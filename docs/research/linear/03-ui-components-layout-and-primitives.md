# 03 — UI Components, Layout Shell & Orbiter Primitives

Linear's UI is built on **Orbiter** (its internal React + StyleX design system, evidenced by `"Orbiter ThemeProvider"` and `"Orbiter Storybook"` in `startup-entry.DvUyLPRT.js` / `startup-root.De7qLLlo.js`), paired with **MobX** fine-grained reactive stores (`observable.box`, `computed`) and **`150` CSS Module files** for complex multi-part structural layouts.

---

## 1. `data-*` State Attribute Contract (`style-jc1B44gP.css`)

Linear avoids proliferating transient CSS classes for interactive states. Instead, components stamp standardized `data-*` attributes onto DOM nodes so StyleX `:where()` / `:has()` rules and parent-child selectors stay declarative and inspectable:

| Attribute | CSS Selector Hits | Contract & Behavioral Role |
| --- | --- | --- |
| **`data-menu-open`** | `291` | Highest-frequency state contract in Linear. Stamped on menu triggers (`button[data-menu-open="true"]`) and parent containers (`:has([data-menu-open=true])`) to lock hover fills (`_menuOpenBg`, `_menuOpenColor`, `_menuOpenOverlay`), suppress sibling hover highlights, and keep split-button borders fused. |
| **`data-disabled`** | `134` | Unified disabled styling across buttons, inputs, menu rows, and checkboxes without relying solely on native `:disabled`. |
| **`data-document-print-active`** | `115` | Print-layout mode for Linear Documents (hides chrome, expands scrollable regions, switches to print-safe ink/borders). |
| **`data-active`** | `85` | Active navigation item, active tab, or active segmented control button. |
| **`data-selected`** / **`data-focused`** | `29` / `28` | Separates **selection** (multi-select checkmarks / current row) from **keyboard focus** (roving focus ring), allowing both states to coexist visually. |
| **`data-highlight`** / **`data-highlighted`** | `26` / `6` | Marks `<mark data-highlight="<color>">` in ProseMirror and highlighted rows in menus/command palettes. |
| **`data-full-window`** | `23` | Toggles full-window distraction-free mode (collapses sidebar margins and expands main canvas). |
| **`data-sticky-header`** / **`data-sticky-header-native`** | `17` / `5` | Controls pinned group headers in virtualized Issue/Project lists. |
| **`data-popover-open`** / **`data-context-menu-open`** | `16` / `4` | Locks trigger & outline state while popovers or right-click context menus are open. |
| **`data-agent-panel-hovered`** | `13` | Prevents sidebar/list hover masks and row highlights from firing while the pointer is interacting with an overlapping/docked Agent Panel (`:hover:not([data-agent-panel-hovered])`). |
| **`data-cramped`** | `12` | Responsive density switch triggered by container width so toolbars and headers automatically collapse labels to icon-only pills. |
| **`data-list-row`** | `12` | Contract marker for menu and list rows; queried directly by Linear's `ResizeObserver` width-measurement hook (`querySelectorAll("*[data-list-row]")`) to size popovers tightly to their widest item without layout thrashing. |
| **`data-workbench-disclosure`** | `6` | Expandable tool/step disclosure sections inside Linear's coding-agent Workbench sessions. |
| **`data-orbiter-media-player`** | `6` | Orbiter's unified audio/video/file media player container; uses `:focus-within` to coordinate ProseMirror `.selected-node` outlines cleanly. |
| **`data-drop-outline`** | `8` | Drag-and-drop target halo for file uploads and issue/row reordering. |
| **`data-fade-at-wrap`** | `8` | Applies edge-mask fade (`linear-gradient(to left, transparent 16px, black 32px)`) when a row label truncates near hover action icons. |

---

## 2. Orbiter Icon System (`startup-entry.DvUyLPRT.js` @ `43,000..46,000`)

Linear's `<Icon>` primitive (`Pr` wrapping `<svg>` `Mr`) uses three custom properties (`sx-fia12c`):

- `--icon-color`: Resolved final fill color.
- `--icon-default-color`: Theme-aware default (`labelMuted` unless overridden).
- `--icon-replacement-color`: Parent-injected override (e.g., when a hovered button or active tab wants all child icons to tint automatically without prop-drilling).

**Notable capabilities:**
1. **Color-acceptance opt-out:** Passing `color="brand"` or `className="color-override"` switches the SVG from `colorAcceptingReplacement` to `colorRejectingReplacement`, preserving multi-color brand/status icons inside tinted buttons.
2. **Dual-layer SVG glow (`blurGradient: true`):** When `color="gradient-x"` or `"gradient-y"` is set, Orbiter renders two blurred `<g>` duplicates (`feGaussianBlur stdDeviation="4"` at `opacity: 0.15` + `stdDeviation="2"` at `opacity: 0.30`) behind the crisp foreground paths, driven by a `<linearGradient>` from `labelTitle` → `labelMuted`.
3. **16×16 canonical grid:** Default `size = 16`, `viewBox = "0 0 16 16"`, `role="img"`, `focusable="false"`, `aria-hidden` auto-managed based on `aria-label` presence.

---

## 3. Agent Conversation Panel & Composer Geometry (`style-jc1B44gP.css`)

Linear's built-in Agent / Workbench conversation view (`--agent-*` tokens) demonstrates extreme geometric discipline:

```css
:root, .sx-37lxw5 {
  --agent-session-background: initial;
  --agent-item-min-width: unset;
  --agent-panel-chat-max-width: none;       /* Set to 80ch in .sx-1keyqi7 */
  --agent-page-details-width: 0px;          /* Right-hand details drawer width */
  --agent-panel-content-inset-inline: 24px; /* Message text column inset */
  --agent-composer-outset-inline: 0px;      /* Computed as calc(inset - 16px) = 8px */
  --agent-composer-contains-question-frame: 0;
}
```

1. **`80ch` Reading Measure:** Conversation content caps at `--agent-panel-chat-max-width: 80ch` (subtracting `--scrollbar-width` when `body.layoutScrollbarObtrusive` is active so text never shifts horizontally when scrollbars appear).
2. **Optical Composer Outset Alignment:** The composer container applies `margin-inline: calc(-1 * var(--agent-composer-outset-inline))` where `--agent-composer-outset-inline: calc(var(--agent-panel-content-inset-inline) - 16px)`. Result: the composer's outer rounded card protrudes `8px` wider than the transcript text column, while its `16px` inner padding aligns the user's typing caret **pixel-for-pixel** with the transcript text above!
3. **Smooth Question-Frame Morphing:** When an agent asks a structured clarifying question above the composer, `--agent-composer-contains-question-frame: 1` and `--agent-composer-question-frame-progress` (`0` → `1`) smoothly animate `margin-inline` (`6px`), `margin-bottom` (`6px`), and `margin-top` (`-4px` / `-8px`) in pure CSS `calc()`.
4. **Top & Bottom Gradient Scroll Masks:** Uses `linear-gradient(to bottom, var(--agent-session-background), transparent)` tied to `scroll-timeline-name: --agent-conversation-scroll` so messages softly dissolve under the floating header and composer.
5. **Agent Panel Hover Isolation:** While hovering the Agent Panel, `data-agent-panel-hovered` suppresses underlying sidebar/list row hover highlights and edge-fade masks (`-webkit-mask-image: linear-gradient(to left, #0000 16px, #000 32px)`).

---

## 4. Layout, Virtualization & Popover Sizing Mechanics

### 4.1 Dynamic Popover / Menu Width Measurement (`startup-root.De7qLLlo.js` @ `1,259,231`)

Linear's dropdown menus and action pickers never guess a fixed pixel width or clip long labels:
- Every menu row carries `data-list-row="true"`.
- A `useLayoutEffect` + `ResizeObserver` measures `Math.ceil(Math.max(el.getBoundingClientRect().width, el.scrollWidth))` across all `*[data-list-row]` elements, monotonically growing up to `ITEM_MAX_WIDTH` (preventing jitter as virtualized rows scroll in and out!).
- Hovering a menu input row (`data-action-menu-input`) calls `requestFocus()` on `onMouseEnter` and `yieldFocus()` on `onMouseLeave` (only when `e.buttons === 0`, avoiding focus loss during drag-selection).

### 4.2 Virtualized List Architecture

- `48` `overscan` call sites in `startup-root.De7qLLlo.js` power Issue lists, Inbox, Cycles, Projects, and Command Menu results.
- Scroll containers stamp `[data-vertical-scroll-container]`, `[data-horizontal-scroll-container]`, and `[data-restore-scroll-view]` with `touch-action: pan-x pan-y` (`@layer base`) to preserve native trackpad momentum and restore exact scroll offsets across back/forward navigation.
- Sticky group headers (`data-sticky-header`, `data-sticky-header-native`) stay pinned above virtualized slices without breaking `position: sticky` inside overflow containers.

### 4.3 Scrollbar Hygiene (`@layer app.base`)

- On macOS with overlay scrollbars, Linear uses native unobtrusive scrollbars.
- On Windows/Linux or macOS "Always show scrollbars", Linear adds `body.layoutScrollbarObtrusive`, enabling `scrollbar-width: thin; scrollbar-color: var(--scrollbar-color) transparent` (with a `::-webkit-scrollbar` fallback using `border: 3px solid transparent; background-clip: content-box` to create a floating pill thumb, and `min-height: 32px`).

---

## 5. CSS Modules Subsystem Inventory (`150` Modules in `style-jc1B44gP.css`)

Grouped by functional area from the `150` unique CSS Module hashes:

| Subsystem | Representative CSS Modules & Classes |
| --- | --- |
| **Electron Window & Drag Chrome** | `[1hiv5]` (`draggableRegion`, `draggableRegionDisableChildren`, `interactiveRegion`, `unclippedRegion`), `[ny889]` (`resizeHandle`), `[lqj5v]` (`colResizeCursor`, `rowResizeCursor`, `disableTextSelection`) |
| **Cards, Drawers & DnD Lists** | `[4bcnq]` (`cardWrapper`, `cardNested`, `headerNested`, `drawer`, `drawerOpen`, `dndElementsPresent`, `listItemColumnOnMobile`), `[w7tdt]` (`elementTransition`, `row`), `[1t4db]` (`editing`, `list` + enter/leave row height animation) |
| **Buttons, Groups & Triggers** | `[ekx18]` (`menuOpenBg`, `menuOpenColor`, `menuOpenOverlay`, `menuOpenTextColor`, `iconNormal`, `iconSmall`), `[3z7np]` (`attached`, `borderless`, `group`, `miniDivider`), `[1uovr]` (`trigger`, `triggerLikeButton`), `[1koer]` (`selectButton`, `selectButtonTouch`, `selectWithToggleWrapper`, `smallToggleButton`) |
| **Headers, Tabs & Breadcrumbs** | `[uq1kj]` (`contentHeaderTabs`, `contentHeaderTabsAllowOverflow`, `title`), `[1f4g3]` (`breadcrumbItemsContainer`, `currentItemContainer`, `linkIcon`), `[mth0y]` (`iconWrapper`, `rightWrapper`, `tabLinks`), `[fbkvp]` (`headerContainer`, `metadata`) |
| **Badges, Chips & Mentions** | `[q6oq8]` (`badgeRoot`, `badgeContainer`, `badgeSeparator`, `iconContainer`, `rigidSingleBadge`), `[qlcn3]` (`mentionChip`, `mentionChipNoWrap`, `endCaps`, `lineDecoration`, `decorationClip`), `[1podx]` (`activeBadge`, `iconFill`, `iconScope`) |
| **Agent & Conversation UI** | `[1d7g9]` (`messageBubble`, `responseStart`, `richContent`), `[18nqr]` (`mdStream` + fade-in), `[zmvqp]` (`activityCommentSurfaces`, `emptyActivityCommentSurfaces`), `[kb8yb]` (`fastCreateEditorSmall/Regular/Large`) |
| **Rich Media & Node Toolbars** | `[1sn7m]` (`audioNodeContainer`, `audioPlayerOutline`, `playbackRateTrigger`), `[jxp80]` (`videoNodeContainer`, `videoPlayerOutline`), `[60ig3]` (`fileNodeContainer`, `fileContentWrapper`), `[1rl1l]` (`nodeToolbarContainer`, `nodeToolbarItem`), `[uijb6]` (`codeButton`, `languagePicker`) |
| **Tables, Grids & DatePickers** | `[13z3z]` (`grid`, `header`, `cell`), `[rzslo]` / `[1kxl8]` (`datePicker`, `disableOutsideDayHover`, `fullWidthSingleMonth`, `popover`), `[spg2h]` (`viewport`, `affordance`, `top`, `bottom`) |
| **Tooltips, Splits & Forms** | `[1et26]` / `[15tma]` (`tooltipTriggerContent`, `tooltipBody`), `[wnkte]` (`split`, `pane`, `column`, `preview`, `document`), `[32upn]` (`searchEditorInput`, `searchField`), `[801jb]` (`hideLastPass`) |
