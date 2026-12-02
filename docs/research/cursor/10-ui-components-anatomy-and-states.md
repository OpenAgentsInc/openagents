# 10 — UI Components: Anatomy, DOM Contracts & State Machines

Implementation-grade component anatomy and interaction state machines extracted from Cursor `3.31.15` (`workbench.glass.main.js` + `workbench.desktop.main.js` + `workbench.glass.main.css`), spanning `@anysphere/ui` React 19 Compiler + StyleX components, Base UI headless primitives (`.mjs`), and Classic IDE Composer surfaces.

---

## 1. Component Slot & `data-*` Attribute Catalog

Cursor's `@anysphere/ui` and Glass surfaces expose explicit `data-component` and state attributes for CSS targeting, accessibility, and E2E testing:

| Attribute / Selector | Source Module | Meaning |
|---|---|---|
| `[data-component="root"]` | Glass Root | Top-level Glass window root (initializes `--glass-chat-backdrop` & subpixel smoothing) |
| `[data-cursor-glass-mode="true"]` | `body` | Switches global token binding from legacy `--vscode-*` mixing to Glass vibrancy + `15px/24px` transcript scale |
| `[data-component="agent-panel"]` | Glass Agent Panel | Multi-agent pane container |
| `[data-component="agent-conversation-composer"]` | Glass Conversation | Active agent transcript + bottom composer stack |
| `[data-component="transcript-card-root"]` | `TranscriptCardRoot` | Polymorphic wrapper (`data-layout="row\|stack"`, `data-width="hug\|fill"`, `data-surface="bubble\|card"`) |
| `[data-agent-transcript-human-bubble]` | `AgentTranscriptHumanBubble.tsx` | User message bubble (`data-connected-above`, `data-connected-below`, `data-hug`, `data-filled`) |
| `[data-agent-transcript-typing-bubble]` | `AgentTranscriptTypingBubble.tsx` | `role="status"` 3-dot streaming / held indicator (`data-agent-transcript-typing-held-dots`) |
| `[data-type="mention"]` / `.ui-pill` | `MentionChipNodeView.tsx` | Atomic inline context chip (`data-read-only-mention="true"`, `data-mention-badges`) |
| `.ui-prompt-input__container[data-dragging="true"]` | `PromptInput.tsx` | Active file/folder drag target (`2px` accent ring) |
| `.ui-prompt-input-header-tray__tray[data-visible]` | `PromptInputHeaderTray.tsx` | Collapsible header tray above editor (queued messages, context usage, todos) |
| `[data-plan-execution-card]` | Plan Card | Interactive Plan execution progress card with step checkboxes and `restore-button` |

---

## 2. Core Component Specifications & State Machines

### 2.1 `PromptInput` Shell (`PromptInput.tsx`, `PromptInputHeaderTray.tsx`, `PromptInputToolbar.tsx`)

- **Structural Slot Hierarchy:**
  ```html
  <div class="ui-prompt-input">
    <!-- Optional single PromptInput.Header (enforced: throws if >1 passed) -->
    <div class="ui-prompt-input-header-tray">
      <button class="ui-prompt-input-header-tray__trigger" data-visible="false|true">...</button>
      <div class="ui-prompt-input-header-tray__tray" data-visible="true|false">
        <!-- ContextUsageTray | QueuedMessagesTray | TodoTray -->
      </div>
    </div>
    <div class="ui-prompt-input__container" data-dragging="false|true">
      <div class="ui-prompt-input-media-grid">
        <div class="ui-prompt-input-image-grid"><!-- PromptInputImageAnnotation / VideoPreview --></div>
      </div>
      <div class="ui-prompt-input-editor"><!-- TipTap ProseMirror + SelectionOverlay --></div>
      <div class="ui-prompt-input-toolbar">
        <div class="ui-prompt-input-toolbar__left"><!-- ModePicker + ModelPicker + @ / Image triggers --></div>
        <div class="ui-prompt-input-toolbar__right"><!-- ContextUsageIndicator + Dictation + SubmitButton --></div>
      </div>
    </div>
  </div>
  ```
- **Four Layout Variants (`fxt` StyleX map):**
  1. **`base`:** `border-radius: 20px` (`--prompt-input-border-radius`), `background: var(--cursor-bg-input-surface)`, `border: 1px solid var(--cursor-stroke-tertiary)` (`hover` & `:focus-within` -> `--cursor-stroke-secondary`), editor `min-height: 36px` (`--cursor-spacing-9`), `max-height: 200px`, section gap `6px`.
  2. **`embedded`:** Borderless inline variant used inside `AgentTranscriptHumanBubble` edit mode (`prompt-edit-input`) and review follow-ups.
  3. **`dynamicIsland`:** Floating collapsed pill at the bottom of Glass/preview panes—rest width `8rem`, hover/label-visible pill width `14rem` (`--prompt-input-dynamic-island-pill-width`), rest height `6px` (`--cursor-spacing-1-5`) with `24px` hit target (`--cursor-height-md`), expanding smoothly to `--cursor-height-xl` (`32px`) / full composer on focus (`--cursor-radius-3xl` = `16px`).
  4. **`transparentChrome`:** Removes container fill/border when nested inside an already-carded parent.
- **Voice Recording Toolbar Reflow (`.prompt-edit-input-voice-recording`):** Sets `.ui-prompt-input-toolbar__left { container-type: normal !important; flex: none !important; }` and `.ui-prompt-input-toolbar__right { flex: 1 !important; min-width: 0; }` so the live waveform/dictation controls claim the full toolbar width.

---

### 2.2 Submit / Stop / Steer / Queue Button (`PromptInputSubmitButton.tsx`)

- **Dimensions:** `sizeMd` (`28px` circle/rounded button) and `sizeSm` (`20px`/`24px` compact), `border-radius: var(--cursor-radius-full)`.
- **Color & Action State Machine (`Wge` StyleX variants):**
  - **Idle / Empty (`disabled`):** Muted quaternary icon/fill, `pointer-events: none`.
  - **Ready to Submit (`active`):** Primary high-contrast fill (`--cursor-bg-accent-primary` / `--cursor-base`), upward arrow icon (`Enter`).
  - **Streaming & Input Empty (`stop` / `activeRed`):** Morphs to stop square; danger red accent (`activeRed`) on hover/destructive abort.
  - **Streaming & Non-Empty Draft (`queue` / `steer` / `activeYellow`):** When `use-queued-messages.react.js` detects an active turn (`canSteer` / queue available), `Enter` enqueues or steers the draft while `Mod+Enter` / `Mod+Alt+Enter` forces immediate submission (`{ forceSubmit: true }`); `activeYellow` highlights warning/attention states (e.g., pending approval or rate/usage gates).

---

### 2.3 Mode Picker & Mode Switch Card (`--composer-mode-*` & `AgentTranscriptSwitchModeCard.tsx`)

- **Six Color-Coded Modes:**
  | Mode | Background Token | Foreground / Icon Token | Border Token | Primary Behavior |
  |---|---|---|---|---|
  | **Agent** *(Default)* | Neutral tertiary pill | `--cursor-text-primary` | `--cursor-stroke-tertiary` | Full read/edit/shell/dynamic-tool execution |
  | **Ask / Chat** | `--cursor-bg-green-secondary` | `--cursor-text-green-primary` | — | Read-only Q&A and codebase exploration |
  | **Plan** | `--cursor-bg-yellow-secondary` | `--cursor-text-yellow-primary` | `--cursor-stroke-yellow-primary` | Authors structured plan + `[data-plan-execution-card]` |
  | **Spec** | `--cursor-bg-cyan-secondary` | `--cursor-text-cyan-primary` | `--cursor-stroke-cyan-primary` | Specification-first authoring |
  | **Debug** | `--cursor-bg-red-secondary` | `--cursor-text-red-primary` | `--cursor-stroke-red-primary` | Hypothesis + instrumentation + `ReportBugfixResults` |
  | **Background / Cloud** | `--cursor-bg-magenta-secondary` | `--cursor-text-magenta-primary` | — | Remote VM / worktree async agent |
  | **Multitask** | `--cursor-bg-purple-secondary` | `--cursor-text-purple-primary` | — | Parallel fan-out across worktrees/models |
- **In-Transcript Mode Transition (`AgentTranscriptSwitchModeCard.tsx`):** When the agent invokes the `SwitchMode` dynamic tool (for example transitioning from `Agent` -> `Plan` or `Plan` -> `Agent`), Cursor renders a dedicated inline card in the transcript (`AgentTranscriptLabeledDivider.tsx` `28px` height with left/right hairlines and mode badge) rather than hiding the state change.

---

### 2.4 Model Picker & Effort Controls (`ModelPicker.tsx`, `ModelPickerTrigger.tsx`, `ModelParameterControls.tsx`)

- **Trigger Anatomy (`.vscode-model-picker__trigger`):**
  - Displays selected model name (`ModelNameDisplay.js`, e.g. `gemini-4-neon`), optional **`MAX` badge** (`.vscode-model-picker__trigger-max-badge`: `height: 16px`, `padding: 0 4px`, `border-radius: 4px`, `background: var(--cursor-bg-tertiary)`), and **new-models dot** (`.vscode-model-picker__trigger-new-models-dot`: `6px x 6px` circle in `--cursor-bg-accent`).
  - Hover intent (`[data-pointer-hover-intent]:hover`) promotes `--cursor-text-secondary` and `--cursor-text-tertiary` directly to `--cursor-text-primary`.
- **Flyout Subcomponents:**
  - `SearchModelPickerMenu.tsx` + `ModelList.tsx` + `CompactRoutedModelFlyout.tsx` (`Auto` router toggle + pinned models).
  - `ModelParameterControls.tsx` + `ModelToggles.tsx` + `ModelCountControls.tsx`: Per-model inline toggles for `reasoning_effort` (`low` / `medium` / `high` / `max`), `context` (`300k` / `1M` `maxMode`), and parallel multi-model count (`1x`–`4x` side-by-side).

---

### 2.5 Context Usage Indicator & Inspector Tray (`ContextUsageTray.tsx`)

- **Compact Trigger (`.composer-context-usage-indicator`):**
  - `padding: 0 4px`, `border-radius: 4px`, resting `opacity: 0.65`, `transition: opacity 100ms ease-out`; `:hover` promotes `--cursor-text-tertiary` -> `--cursor-text-primary` and `opacity: 1`.
  - Renders radial SVG ring / tabular percentage (`contextUsagePercent`, e.g. `33.3%` for `99,995 / 300,000` tokens).
- **Interactive Breakdown (`ContextUsageTray.tsx`):**
  - Reads `composerData.promptTokenBreakdown` (the 8 canonical buckets: `system_prompt`, `tools`, `rules`, `skills`, `mcp`, `subagents`, `summarized_conversation`, `conversation`) and `promptContextUsageTree` (`schemaVersion: 2`) to display per-category bars and drill-down token counts per static tool, rule file, skill, and MCP server.

---

### 2.6 Atomic Context Chip (`MentionChip.tsx`, `MentionChipNodeView.tsx`, `Pill.tsx`)

- **DOM Structure (`wBe.Root` inside ProseMirror `NodeView`):**
  ```html
  <span class="ui-pill ui-prompt-input-mention-chip"
        data-type="mention"
        data-read-only-mention="true|undefined"
        title="apps/desktop/src/main.ts">
    <span class="mention-leading-icon"><!-- Seti file icon | Codicon | Image thumb --></span>
    <span class="mention-label">main.ts</span>
    <span class="mention-detail">:42-88</span>
    <span class="mention-status" data-status="..."></span>
  </span>
  ```
- **Color & Focus States:**
  - File / code / folder / symbol mentions use `--cursor-bg-blue-secondary` (or neutral `--cursor-bg-tertiary` pill surface in Glass) with `--cursor-text-link` / `--cursor-text-primary`.
  - Warning / missing-file / diff mentions use `--cursor-bg-yellow-secondary` + `--cursor-text-yellow-primary`.
  - **Close Icon Swap (`.aislash-editor-input` & `MentionChip`):** When the editor is focused and hovered, the leading file/codicon icon swaps to `.codicon-close` (`x`) for single-click removal; when blurred (`:not(:focus-within)`) or read-only inside a sent human bubble (`data-read-only-mention="true"`), `.codicon-close` is `display: none !important` and clicking opens/navigates to the referenced file/line range (`S.action`).
  - Hovering renders `MentionChipTooltip.tsx` (Base UI `PreviewCard`) showing full workspace-relative path, code snippet preview, or git PR/commit metadata.

---

### 2.7 Human Message Bubble & Checkpoint Dimming (`AgentTranscriptHumanBubble.tsx`)

- **Asymmetric Chat Alignment:**
  - Classic IDE: `.composer-human-message:not(.standalone-glass)` right-aligns (`align-self: flex-end`) with `background-color: var(--vscode-input-background)` and `1px` border; `:hover` mixes `96%` `--vscode-input-background` with `--vscode-editor-background` and upgrades border to `--cursor-stroke-primary`.
  - Glass Mode: Uses `--conversation-opposed-inset-human: max(32px, clamp(0px, (100% - 480px) * 0.4, 20%))` with `data-hug` / `data-filled` and `backdrop-filter: blur(10px)` over `var(--glass-chat-bubble-background)`.
  - Consecutive user messages merge inner corners via `data-connected-above` and `data-connected-below`.
- **Click-to-Edit & Pre-Turn Checkpoint Restore:**
  - Clicking a sent human bubble swaps `PromptInputTipTapStaticReadOnly.tsx` for an live embedded `PromptInput` (`.prompt-edit-input`) hydrated with that bubble's `richText` JSON (`composerData` `checkpointId:<cid>:<uuid>`).
  - Hovering `.restore-button` ("Restore checkpoint") adds `.human-dimmed` to all subsequent turns (`opacity: 0.5`, `transition: opacity 100ms`), visually previewing the exact conversation suffix and file edits that will be rolled back before the user confirms.

---

### 2.8 Streaming Thinking & Typing Indicators (`AgentTranscriptTypingBubble.tsx` & `capabilityType: 30`)

- **Thinking Summary Row (`bubbleId:<cid>:<turnUuid>/s:<n>`, `capabilityType: 30`):**
  - Displays a single-line collapsible header (`Thought for Ns` once complete; `Thinking...` with `@keyframes text-shimmer` `background-position: 200% 0 -> -200% 0` while streaming).
  - Hovering shows `.composer-thinking-hover-tooltip .hover-contents` (`border-radius: 8px`, `padding: 6px 8px`, `background: var(--cursor-bg-elevated)`, `border: 1px solid var(--cursor-stroke-secondary)`), and clicking expands the full streamed reasoning trace (`thinkingStyle: 2` / `CODEX`).
- **Typing & Held-Turn Bubble (`AgentTranscriptTypingBubble.tsx`):**
  - Renders `<div role="status" data-agent-transcript-typing-bubble>` containing three staggered pulsing dots (`wbf = 140ms` phase offset).
  - When the loop is briefly holding between tool execution and next inference (`holding: true`), `GTk` overlays `[data-agent-transcript-typing-held-dots]` without collapsing layout height so the transcript never jitters between multi-step Neon tool calls.

---

### 2.9 Tool Call Cards & Inline Lines (`AgentTranscriptToolCallView.tsx` & `AgentToolCallLine.tsx`)

Cursor renders `capabilityType: 15` tool bubbles (`AgentTranscriptToolViews.ts`) in **two density tiers** instead of wrapping every tool call in a heavy box:

1. **Compact Single-Line Action (`AgentToolCallLine.tsx` / `ReadMcpResourceToolCallLine.tsx`):**
   - Used for fast read/search/navigation tools (`ReadToolCallView`, `GrepToolCallView`, `GlobToolCallView`, `LsToolCallView`, `ReadLintsToolCallView`, `ReadTodosToolCallView`).
   - Single `22px`-line-height row: `[Codicon/Seti Icon] [Verb ("Read" | "Searched" | "Listed")] [Clickable Path / Query Pill] [Subtle Result Count / Line Range]`. Zero card border until expanded.
2. **Structured Block Card (`.composer-tool-call-block-card`):**
   - Used for `EditToolCallView` (`StrReplace` / `Write`), `Shell` terminal sessions, `McpToolCallCodeSurface.tsx`, `ComputerUseToolCallView.tsx`, `GenerateImageToolCallView.tsx`, and `AskQuestion`.
   - Uses `--conversation-tool-card-padding-x: 10px`, `--conversation-tool-card-padding-y: 8px`, `--conversation-tool-card-gap: 6px`, `--card-header-h: 30px`, and `border-radius: var(--cursor-radius-xl)` (`12px`).
   - **Smart Mode Approval State:** When a shell command or unapproved MCP tool requires confirmation, the card border highlights with `--composer-pending-action-color` (`--composer-pending-action-review-mode-color`) and renders inline `Run` / `Skip` / `Allowlist` actions.

---

### 2.10 Queued & Steered Messages Tray (`use-queued-messages.react.js`)

When an agent turn is actively streaming, messages submitted from `PromptInput` enter a live queue managed by `use-queued-messages.react.js`:

```mermaid
stateDiagram-v2
    [*] --> Queued: Enter while agent streaming
    Queued --> Editing: onEditItem(id)
    Editing --> Queued: waitForQueueItemEditSave(id)
    Queued --> Steered: onSteerItem(id) -> promoteQueueItemToSteer(id)
    Steered --> SubmittedNow: Refused steer fallback -> submitQueueItemNow(id)
    Queued --> SubmittedNow: onSubmitItem(id) / Agent turn finishes
    Queued --> SideChat: onMoveItemToNewChat(id) -> createSideChat()
    Queued --> MultitaskWorktree: onStartMultitasking() (parallel agent)
    Queued --> Removed: onRemove(id) / onClearAll()
```

- Every queued row supports **drag/up-down reordering** (`reorderQueue`), **inline editing**, **Steer now** (`promoteQueueItemToSteer`, injecting the user's course-correction at the next tool boundary without killing in-flight work), **Branch to Side Chat** (`createSideChat`, available when `header.source === "local"`), and **Start Multitasking** (spawning a parallel background/worktree agent from queued items).

---

### 2.11 Hunk-Backed Diff Card & Review Bar (`hunk-backed-diff.ts`, `DefaultDiff.tsx`)

- **Diff Reconstruction (`yHt` in `hunk-backed-diff.ts`):**
  - Parses unified patch `@@ -oldStart +newStart @@` hunks into `{ type: "added" | "removed" | "unchanged", content, originalLineNumber, modifiedLineNumber, inlineChanges }`.
  - Pairs consecutive `pendingRemovedRows` and `pendingAddedRows` (`attachInlineChangesToPendingRows`) to compute character-level `inlineChanges` (`diffAddedTextBackground` / `diffRemovedTextBackground`), and folds untouched line gaps (`foldGaps: true` -> `isSyntheticUnchanged: true, syntheticLineCount`).
- **Review Changes Bar (`.review-changes-selectable-cell`):**
  - Compact `12px/16px` file list above the composer showing modified files with `+additions` (`--cursor-text-git-added-primary`) / `-deletions` (`--cursor-text-git-removed-primary`) and bulk `Keep All` / `Undo All` checkpoint controls.

---

### 2.12 Slash / Mention Virtualized Menu (`ComposerSlashMenu.tsx`)

- Built on Base UI Combobox/Menu positioning (`Kbe.Root` + `Kbe.VirtualizedItems`, row estimate `$Hl = 24px`, `size: "sm"`).
- Supports collapsible grouped sections (`expandedSections`), live search filtering (`isSearching`), skill installation actions (`onAddSkill`), keyboard wrap-around, and a synchronized side preview tooltip (`ComposerSlashMenuTooltipContent.tsx`, `tooltipFollowsActive: true`).

---

### 2.13 Glass Multi-Agent Sidebar & Synchronized Floating Panels

- **Agent Sidebar Row (`.agent-tab`):** `border-radius: 6px`, `padding: 4px 8px` (`3px 8px` in `.compact`), `font-size: 12px`, `gap: 4px`, right-edge CSS mask `linear-gradient(90deg, #000 calc(100% - 80px), transparent)` so status spinners, unread dots, diff `+N/-M` counters, and archive buttons never collide with truncated titles.
- **Web Animations `startTime` Synchronization (`floating-panel-motion.js`):** When opening/closing Glass floating panels (`glass_floating_panels`), `yyT` awaits `Promise.all([leadAnim.ready, ...followerAnims.map(a => a.ready)])` and assigns `follower.startTime = leadAnim.startTime` so multi-pane drawers animate in sub-millisecond lockstep.

---

### 2.14 Toast Stack (`Toast.tsx` & `ToastContent.tsx`)

- Bottom-right stack (`position: "bottom-right"`, `visibleToasts: 4`, `expand: true`, `gap: 12px`, `offset: 16px`, default `duration: 5000ms`).
- Supports pointer swipe-to-dismiss via CSS custom properties `transform: var(--ui-toast-y) translateY(var(--swipe-amount-y, 0px)) translateX(var(--swipe-amount-x, 0px))` and five semantic variants (`base`, `success`, `error`, `warning`, `info`) with primary (`secondary` button) and secondary (`text` button) inline actions.
