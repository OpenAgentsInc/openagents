# 03 — Design System, Window Chrome, Canvas & Atomic UI Inventory

Claude Desktop's visual calm is engineered down to individual HSL hue angles, variable-font optical axes, double-ring panel shadows, and a strict 6-template Atomic Design hierarchy. This document records the complete design specification extracted from `ion-dist.asar` (`assets/v1/c6a992d55-zG31He7P.css` `2.24 MB`, `shared-styles-OWUhHWzr.css` `159 KB`) and `~/work/cc/book-desktop/` (`Chapters 04–07, 13` + Retina Atlas).

> [!CAUTION]
> **Clean-room IP & brand boundary:** Reproduce *layout structure, spatial hierarchy, interaction ergonomics, and motion feel*—**never** redistribute Anthropic's proprietary fonts (`AnthropicSans`, `AnthropicSerif`), trademarks, logos, or brand-cloned color palettes inside OpenAgents UI. OpenAgents preserves its own visual identity (Geist / Inter / Newsreader or user-selectable themes).

---

## 1. Verbatim `@ant/cds` Light & Dark Color System

Claude Design System (`@ant/cds`, Tailwind v4 with explicit `@layer cds-card;`) stores every color as a space-separated HSL triplet (`H S% L%`) so arbitrary alpha modifiers compose cleanly (`hsl(var(--border-100) / 0.15)`). Crucially, even its dark charcoal carries a subtle **`48°–60°` yellow-warm hue** rather than cold neutral gray:

### 1.1 Surface & Background Ramp (`--bg-*`)

| Token | Light HSL | Light Hex | Dark HSL | Dark Hex | UI Role |
| --- | --- | --- | --- | --- | --- |
| `--bg-000` | `0 0% 100%` | `#FFFFFF` | `60 2.1% 18.4%` | `#30302E` | Elevated cards, composer pill, popovers, modals |
| `--bg-100` | `48 33.3% 97.1%` | `#FAF9F5` | `60 2.7% 14.5%` | `#262624` | Primary conversation canvas |
| `--bg-200` | `53 28.6% 94.5%` | `#F5F4ED` | `30 3.3% 11.8%` | `#1F1E1D` | Left navigation sidebar & secondary chrome |
| `--bg-300` | `48 25% 92.2%` | `#F0EEE6` | `60 2.6% 7.6%` | `#141413` | User message bubbles, hover wells, code blocks |
| `--bg-400` / `--bg-500` | `50 20.7% 88.6%` | `#E8E6DC` | `0 0% 0%` | `#000000` | Pressed controls, recessed tracks, deepest backdrop |
| `--claude-background-color` | — | `#FCFCFB` | — | `#151515` | Pre-hydration `BrowserWindow` backdrop (zero white flash) |

### 1.2 Ink, Border & Semantic Accents

| Token | Light HSL | Light Hex | Dark HSL | Dark Hex | UI Role |
| --- | --- | --- | --- | --- | --- |
| `--text-000` / `--text-100` | `60 2.6% 7.6%` | `#141413` | `48 33.3% 97.1%` | `#FAF9F5` | Primary headings & body prose |
| `--text-200` / `--text-300` | `60 2.5% 23.3%` | `#3D3D3A` | `50 9% 73.7%` | `#C2C0B6` | Secondary labels & sidebar items |
| `--text-400` / `--text-500` | `51 3.1% 43.7%` | `#73726C` | `48 4.8% 59.2%` | `#9C9A92` | Timestamps, placeholders, muted metadata |
| `--border-100..400` | `30 3.3% 11.8%` | `#1F1E1D` *(alpha)* | `51 16.5% 84.5%` | `#DEDCD1` *(alpha)* | Hairline dividers (`8%–15%` alpha) |
| `--accent-brand` / `--brand-200` | `15 63.1% 59.6%` | `#D97757` | `15 63.1% 59.6%` | `#D97757` | Signature terracotta CTA / Send button / spark |
| `--brand-000` / `--brand-100` | `15 54.2% 51.2%` | `#C6613F` | `15 54.2% 51.2%` | `#C6613F` | Terracotta hover / pressed |
| `--accent-100` | `210 70.9% 51.6%` | `#2C84DB` | `210 70.9% 51.6%` | `#2C84DB` | Links, focus accents, Code unread dots |
| `--accent-pro-100` | `251 40% 45.1%` | `#5E45A1` | `251 40.2% 54.1%` | `#6F53C1` | Pro / Max / Ultra plan badges |
| `--danger-100` | `0 56.2% 45.4%` | `#B53333` | `0 67% 59.6%` | `#DD5555` | Destructive actions & denials |
| `--success-100` | `103 72.3% 26.9%` | `#337613` | — | — | Diff additions & connected status |

### 1.3 Desktop Frame (`--df-*`) Motion & Elevation Tokens
`ion-dist.asar/assets/v1/shared-styles-OWUhHWzr.css` defines **`185` `--df-*` custom properties** governing chrome geometry, row fades, and native-feeling physics:
- `--df-chrome-bar-height: 44px`
- `--df-dur-fast: .12s`, `--df-dur-slow: .3s`
- `--df-ease-out: cubic-bezier(.32, .72, 0, 1)` (iOS/macOS spring-like deceleration curve)
- `--df-ease-out-cubic: cubic-bezier(.215, .61, .355, 1)`
- `--cds-scroll-fade-size: 28px` (top/bottom alpha feather on scrolled sidebar & canvas lists)
- **Double-ring panel elevation (`--shadow-panel`):** avoids 1px focus layout shift by layering inner ring + outer ring + ambient shadow:
  ```css
  --shadow-panel:
    inset 0 0 0 var(--cds-ring-inner) var(--cds-ring-color),
    0 0 0 var(--cds-ring-outer) var(--cds-ring-color),
    var(--cds-shadow-popover);
  ```

---

## 2. Typography Stack & Clean-Room Alternatives

`Contents/Resources/fonts/` ships four proprietary variable TrueType fonts (`1.7 MB` total):
- `AnthropicSans-Romans-Variable-25x258.ttf` (`511 KB`) & `AnthropicSans-Italics-Variable-25x258.ttf` (`311 KB`)
- `AnthropicSerif-Romans-Variable-25x258.ttf` (`824 KB`) & `AnthropicSerif-Italics-Variable-25x258.ttf` (`93 KB`)

`ion-dist.asar` also wires complete accessibility and CJK fallback stacks:
- `--font-anthropic-mono`: `"SF Mono", ui-monospace, Menlo, Consolas, monospace`
- `--font-atkinson-hyperlegible`: `"Atkinson Hyperlegible Next"` (low-vision readability mode)
- `--font-dyslexia` / `--font-open-dyslexic`: `"OpenDyslexic"`
- CJK stacks: `Hiragino Sans`, `PingFang SC/TC`, `Apple SD Gothic Neo`, `Songti SC/TC`, `Noto Serif CJK`

| Role | CSS Class / Token | Size | Line Height | Weight / Optical Axis | Clean-Room Equivalent |
| --- | --- | ---: | ---: | --- | --- |
| Response Title | `.font-claude-response-title` | `28 px` (`1.75rem`) | `1.3` (`36.4 px`) | `600`, `"opsz" 28` | Geist / Newsreader / Inter (`600`) |
| Response Body | `.font-claude-response-body` | `16 px` (`1rem`) | `1.5` (`24 px`) | `400` | Geist / Newsreader / Iowan Old Style |
| Response Small | `.font-claude-response-small` | `14 px` (`0.875rem`) | `1.5` (`21 px`) | `400` | Geist / Inter |
| Code Block | `--msg-code-block-size` | `14 px` (`0.875rem`) | `1.45` (`20.3 px`) | Mono | Geist Mono / SF Mono / JetBrains Mono |
| KaTeX Math | `.katex`, `.katex-display` | `16 px` | flow `--_prose-flow` | `direction: ltr; unicode-bidi: isolate` | KaTeX |

---

## 3. Window Chrome, Sidebar, Composer & Canvas Geometry

### 3.1 Anti-Flash Frameless `BrowserWindow` + `sidebarGlass`
- Constructed with `titleBarStyle: "hidden"`, `titleBarOverlay: false`, custom `trafficLightPosition`, `vibrancy: "sidebar"`, `backgroundColor` matched to theme (`#FAF9F5` / `#151515`), and **`opacity: 0`** when first-paint reporting is enabled—revealing atomically only after first frame commit.
- `.nc-drag` (`-webkit-app-region: drag`) covers the `44px` top strip; `.nc-no-drag` wraps every interactive button (`<`, `>`, sidebar toggle, mode tabs, pane toggles).
- `@ant/claude-swift`'s `sidebarGlass` attaches `NSVisualEffectView` (`.sidebar`) lazily *after* launch.
- Pre-warms auxiliary windows (`800×600`, `500×500`) and a `layer=1000` full-screen transparent overlay for `sessionHalo` / `tearOffHalo`.

### 3.2 Shell & Sidebar Pixel Spec

| Element | Dimension | Notes |
| --- | --- | --- |
| Default Window Size | `1200 × 800 px` | `2400 × 1600` on 2x Retina |
| Top Titlebar / Mode Strip | `44 px` height | Quiet chrome—no harsh bottom border cutting across empty chat |
| macOS Traffic Lights | `x: 14 px, y: 15 px` | `78 px` horizontal clearance (`TRAFFIC_INSET_X`) |
| Sidebar (Expanded) | `260 px` (`242–400 px` range) | `1px` right border (`--border-100` @ 10%); repo-grouped trees in Code mode |
| Sidebar (Collapsed Rail) | **`64 px`** icon rail | Never vanishes to `0px`; keeps `+ New`, Search, Projects, Artifacts, Scheduled, Plugins, Avatar clickable |
| Sidebar Row | `34 px` height (`8 px` radius, `8 px` inset) | `28 px` top/bottom scroll alpha fade (`--cds-scroll-fade-size`) |
| Mode Switcher Pill | `32 px` height (`10 px` radius) | Segmented `[Chat | Cowork | Code]` reshaping both sidebar & canvas |
| Split-Pane Resize Handle | `1 px` hairline + **`8 px` invisible hit target** | Prevents frustrating 1px grab misses |

### 3.3 Composer Pixel Spec (`.tiptap.ProseMirror` + `.rounded-composer`)

| Element | Dimension | Behavior |
| --- | --- | --- |
| Editor Engine | Tiptap / ProseMirror | Inherits `@ant/cds` font features; `.ProseMirror:focus { outline: none }` delegates ring to outer card |
| Card Max Width & Anchor | `768 px` (`48rem`), pinned `16–20 px` above bottom | Grows upward up to `~240 px`, then scrolls internally |
| Corner Radius & Shadow | `20 px` (`--radius-2xl`) | `--shadow-panel` double-ring elevation |
| Editor Padding | `14 px` top, `16 px` horizontal | `15 px` placeholder (`22 px` line-height) |
| Bottom Toolbar Row | `40 px` height (`8 px` inset) | Left `32×32 px` (`8 px` radius) `+` / Tools / Thinking; right `28 px` Model/Effort chip + `32×32 px` Send/Stop morphing button |

### 3.4 Conversation Canvas Motion & 18 Off-Thread Web Workers (`ion-dist.asar`)
- **Motion:** `@keyframes message-fade-up` (`opacity: 0; translateY(10px)` → rest, bypassed under `prefers-reduced-motion`); thinking & tool disclosures animate via `--cds-disclosure-panel-height`; hover action bar (`Copy`, `Retry`, `Edit`, `Good`, `Bad`) fades via `--cds-message-actions-opacity` + `--cds-dur-fast`.
- **18 Web Workers inside `ion-dist.asar/assets/` (`18.19841.1`)** prevent streaming/highlighting/document jank on the main UI thread:
  - **Syntax & Diff Highlighting (6):** `highlightWorker` (`964 KB`), `highlightWorkerWithWasm` (`1.58 MB`), `pierreWorker` (`250 KB`), `pierreWorkerOniguruma` (`266 KB`, WASM TextMate grammars), `pierreWorkerWithBracketPairs` (`258 KB`), `workerOniguruma` (`119 KB`)
  - **Documents, Preview & Shaders (6):** `wordDocumentWorker` (`425 KB`), `previewRefusalWorker` (`206 KB`), `modelWorker` (`615 KB`), `shader-worker` (`92 KB`), `synth-worker` (`8.6 KB`), `engine.worker` (`168 KB`)
  - **Search, Catalog & Telemetry (6):** `fileFindRegExpWorker`, `catalogInstalledRows.worker`, `completionGzipWorker`, `rumEncoder.worker` (`119 KB`), `engineWorker`, `worker` (`168 KB`)

---

## 4. Complete Atomic Design Taxonomy & 23-Screen Inventory

Synthesized verbatim from `~/work/cc/book-desktop/chapters/13-atomic-design-taxonomy-and-screen-inventory.md` and `Appendix A` (17 live Retina screen captures + 6 auxiliary windows):

```mermaid
flowchart LR
    T["Sub-Atomic Tokens (@ant/cds + --df-*)"] --> A["24 Atoms (A01-A24)"]
    A --> M["32 Molecules (M01-M32)"]
    M --> O["26 Organisms (O01-O26)"]
    O --> P["6 Templates (T1-T6)"]
    P --> S["23 Screens (17 Main + 6 Auxiliary)"]
```

### 4.1 Atoms (`A01–A24`)
- **Iconography & Dividers:** `A01 GlyphIcon` (14/16/20px), `A02 BrandSpark`, `A03 HairlineDivider` (1px @ 9–10% alpha), `A04 SurfaceCard`
- **Typography & Status:** `A05 TextRun`, `A06 HeadingText` (`opsz 28`), `A07 MutedCaption`, `A08 StatusBadge` (`Beta`/`Pro`/`Local`), `A09 StatusDot` (6–8px), `A10 AvatarCircle` (28/48px)
- **Form Primitives:** `A11 ToggleSwitch` (`36×20px`), `A12 CheckboxBox` (`16×16px`), `A13 RadioDot` (`16×16px`), `A14 ProgressTrack` (`6px`), `A15 KbdCap` (`⌘K`, `⌘\`, `⌘F`), `A16 TextCaret`
- **Motion, Chrome & Feedback:** `A17 TypingPulse`, `A18 FocusRing`, `A19 ScrollFadeMask` (`28px`), `A20 TrafficLightSpacer` (`78×44px`), `A21 DragStrip` (`.nc-drag`), `A22 TooltipBubble`, `A23 SpinnerArc`, `A24 DiffWashBand`

### 4.2 Molecules (`M01–M32`)
- **Buttons & Mode Controls:** `M01 IconButton`, `M02 PrimaryButton`, `M03 SecondaryButton`, `M04 SendStopButton`, `M05 ModeSegmentButton`, `M09 BackForwardPair` (`<` `>`), `M23 FilterTabStrip`
- **Sidebar & Navigation:** `M06 SidebarNavRow`, `M07 ThreadHistoryRow` (elided + hover `...`), `M08 SidebarSectionHeader`, `M10 SearchInputField`
- **Composer Controls:** `M11 ModelPickerChip`, `M12 EnvironmentChip` (folder/branch/worktree), `M13 AttachmentPill`, `M14 ComposerToggleChip` (Thinking/Web/Research/Style)
- **Conversation & Panes:** `M15 GreetingHeader`, `M16 MessageActionBar`, `M17 ThinkingDisclosureRow`, `M18 CodeFenceHeader` (lang + wrap + copy), `M19 JumpToLatestPill`, `M20 SplitPaneHandle` (`8px` grab), `M31 DiffFileRow` (`+N/-M`), `M32 PermissionActionBar` (Deny / Allow once / Allow session)
- **Catalog & Settings Rows:** `M21 ProjectCard`, `M22 PluginConnectorCard`, `M24 SettingNavRow`, `M25 SettingToggleRow`, `M26 SettingSelectRow`, `M27 SettingInputRow`, `M28 SettingActionRow`, `M29 UsageMeterRow`, `M30 ThemePreviewTile` (Light/Dark/Auto mini-preview cards)

### 4.3 Organisms (`O01–O26`)
- **Shell:** `O01 TopWindowChrome`, `O02 ModeSwitcherPill`, `O03 NavigationSidebar`, `O04 CollapsedIconRail` (`64px`), `O05 AccountFooterButton`
- **Composer:** `O06 PromptComposerCard`, `O07 ComposerToolbar`, `O08 AttachmentTray`, `O09 ModelEffortPopover`
- **Transcript:** `O10 UserMessageBubble`, `O11 AssistantMessageTurn`, `O12 ThinkingTimeline`, `O13 CodeFenceBlock`, `O14 ConversationStream`
- **Side Panes & Agent Modes:** `O15 ArtifactSplitPane`, `O16 FileViewerSurface`, `O17 CodeSessionHeader`, `O18 CodeDiffWorkbench`, `O19 IntegratedTerminalPane`, `O20 CoworkStatusStrip`
- **Catalog, Settings & Overlays:** `O21 SettingsSubNav` (`~220px` + instant search), `O22 SettingsSectionCard`, `O23 CatalogGrid`, `O24 FindInPageOverlay` (`320×40px`), `O25 QuickEntryPanel`, `O26 PermissionConsentDialog`

### 4.4 Structural Templates (`T1–T6`)
1. **`T1 — TwoColumnWorkspaceTemplate`:** `O01` + (`O03` | `O04`) + centered canvas (greeting or `O14`) + docked `O06`.
2. **`T2 — ThreeColumnSplitTemplate`:** `T1` + resizable right pane (`O15` Artifact / `O16` File Viewer / `O18` Code Diff / `O19` Terminal / iOS Sim).
3. **`T3 — CatalogDirectoryTemplate`:** `O01` + `O03` + header (`HeadingText` + `PrimaryButton`) + `M23`/`M10` + `O23 CatalogGrid`.
4. **`T4 — SettingsMasterDetailTemplate`:** `O01` + `O03` + inner `O21 SettingsSubNav` (`~220px` w/ search) + scrollable `O22` stack (`max-w: 680px`).
5. **`T5 — FloatingOverlayTemplate`:** Frameless translucent panel or child `WebContentsView` (`O25 QuickEntryPanel`, `O24 FindInPageOverlay`, `⌘K` Command Palette, Hardware Buddy).
6. **`T6 — ModalDialogTemplate`:** Centered single-card window with `hiddenInset` chrome (`About`, `O26 PermissionConsentDialog`, `ConfigTemplateExport`).

### 4.5 Complete 23-Screen Matrix (`S01–S23`)

| # | Screen | Template | Key Organisms & Distinctive Controls |
| --: | --- | --- | --- |
| S01 | **Chat — New Thread** | `T1` | `O01`, `O02`, `O03`, `O05`, `O06` + `M15 GreetingHeader` |
| S02 | **Chat — Active Conversation** | `T1` | `O01`, `O03`, `O14` (`O10`, `O11`, `O12`, `O13`), `O06`, `M16`, `M19` |
| S03 | **Chat + Artifact / File Viewer** | `T2` | `S02` + `O15 ArtifactSplitPane` or `O16 FileViewerSurface` (`M20` handle) |
| S04 | **Cowork — Home & Active Task** | `T1`/`T2` | `O01`, `O02`, `O03`, `O20 CoworkStatusStrip` (VirtioFS mount + sandbox badge), `O06`, `O12`, `O15` |
| S05 | **Code Mode — New Session** | `T1` | `O01`, `O02`, `O03` (repo-grouped threads), `O17 CodeSessionHeader` (`M12` env/repo chip), `O06` |
| S06 | **Code Mode — Active Diff & Terminal** | `T2` | `O01`, `O03`, `O14`, `O18 CodeDiffWorkbench`, `O19 IntegratedTerminalPane`, `O06`, `M32` |
| S07 | **Projects Directory** | `T3` | `O01`, `O03`, `O23` (`M21 ProjectCard` grid, `M02 New project`, `M10 Search`) |
| S08 | **Plugins, Connectors & Skills Hub** | `T3` | `O01`, `O03`, `O23` (`M23 Connectors/Skills`, `M22 PluginConnectorCard`, `Add`) |
| S09 | **Scheduled Tasks** | `T3` | `O01`, `O03`, `O23` (`M23 Yours/Templates`, `M02 New task`, cadence badges) |
| S10–S20 | **Settings (11 Pages)** | `T4` | `General` (`M30` theme tiles), `Account`, `Privacy`, `Billing`, `Usage` (`M29` meters), `Capabilities`, `Connectors` (`T3`/`T4`), `Claude Code` (branch prefix/worktrees), `Desktop app` (Quick Entry hotkey, login, tray), `Desktop Extensions` (`.dxt`/`.mcpb`), `Developer` (local MCP servers + *Edit Config*) |
| S21 | **Quick Entry Panel** | `T5` | `O25 QuickEntryPanel` (compact `O06` + `O08`, display work-area clamping) |
| S22 | **Find-in-Page Overlay** | `T5` | `O24 FindInPageOverlay` (transparent child `WebContentsView`, `<1ms` toggle) |
| S23 | **Auxiliary Modals** | `T6` | `About`, `Hardware Buddy` (`buddyBle`), `O26 PermissionConsentDialog`, `ConfigTemplateExport`, `Watch/Record Chooser` |

---

*For copy-paste-ready verbatim CSS rules (35-step gray scale, Retina hairlines, focus halos, `@keyframes`, `.dframe-*` rules) and the full 84-component `[data-cds=...]` / 22-slot implementation specs, see [`08-css-design-tokens-and-exact-rules.md`](08-css-design-tokens-and-exact-rules.md) and [`09-component-specs-anatomy-and-states.md`](09-component-specs-anatomy-and-states.md).*
