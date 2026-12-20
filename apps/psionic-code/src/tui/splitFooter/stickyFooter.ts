/**
 * Layer 7 — Dynamic sticky footer controller for OpenTUI `split-footer` (`classic`) mode.
 *
 * Adapted from `anomalyco/opencode` (`packages/tui/src/mini/footer.ts` & `footer.view.tsx`
 * @ `611984b651`, MIT) onto pure imperative `@opentui/core@0.9.18`.
 *
 * Enforces two strict invariants when `screenMode === "split-footer"`:
 * 1. `scrollBox` (`transcriptViewportBox`) is NEVER mounted inside the sticky footer region.
 * 2. `renderer.footerHeight` dynamically resizes to fit the active footer state
 *    (`composer`, `autocomplete`, `approval`, `picker`, `question`, `subagent`).
 */
import {
  CliRenderEvents,
  TextRenderable,
  fg,
  t,
  type BoxRenderable,
  type CliRenderer,
  type Renderable,
  type TextareaRenderable
} from "@opentui/core"
import {
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  defaultTuiVoiceRegistry,
  formatTuiVoiceIndicator,
  type TuiVoiceSessionState
} from "../../modes/voiceCommands.ts"
import {
  MAX_COMPOSER_LINES,
  MIN_COMPOSER_LINES,
  PSIONIC_GLYPHS,
  computeSplitFooterDesiredHeight,
  type SplitFooterActiveView,
  type SplitFooterGeometryResult
} from "../layout.ts"
import type { OpenTuiScreenMode } from "../terminalProtocol.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export interface StickyFooterRefs {
  readonly shell: BoxRenderable
  readonly viewportBox: BoxRenderable
  readonly transcriptViewportBox: BoxRenderable
  readonly subagentScrollBox: Renderable
  readonly resumePickerBox: BoxRenderable
  readonly overlayPickerBox: BoxRenderable
  readonly modalOverlayBox: BoxRenderable
  readonly input: TextareaRenderable
  readonly footerBar: BoxRenderable
  readonly toastSlotBox: BoxRenderable
  readonly statusLineBox: BoxRenderable
  readonly agentPanelBox: BoxRenderable
  readonly autocompleteBox: BoxRenderable
  readonly queueBarBox: BoxRenderable
  readonly approvalPanelBox: BoxRenderable
  readonly todoStripBox?: BoxRenderable | undefined
  readonly liveToolBox?: BoxRenderable | undefined
  readonly provenanceSlotBox?: BoxRenderable | undefined
  readonly pluginSlotsBox?: BoxRenderable | undefined
}

/**
 * Renders deterministic turn-level `CapabilityProvenanceItem[]` attribution pills
 * into a sticky-footer slot (`weights-only` | `skill:<id>@<digest>` | `tool:<id>@<digest> · $0.00`).
 */
export function renderSplitFooterVoiceIndicator(
  renderer: CliRenderer,
  slotBox: BoxRenderable,
  theme: PsionicThemeTokens,
  voiceState?: Pick<TuiVoiceSessionState, "active" | "muted" | "speaking" | "mode"> | undefined
): string {
  for (const child of [...slotBox.getChildren()]) {
    slotBox.remove(child)
  }
  const badge = formatTuiVoiceIndicator(voiceState ?? defaultTuiVoiceRegistry.getActiveState())
  if (!badge) {
    slotBox.visible = false
    slotBox.height = 0
    return ""
  }
  slotBox.visible = true
  slotBox.height = 1
  slotBox.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.accent)(badge)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  return badge
}

export function renderSplitFooterProvenancePills(
  renderer: CliRenderer,
  slotBox: BoxRenderable,
  theme: PsionicThemeTokens,
  items: ReadonlyArray<CapabilityProvenanceItem>
): string {
  for (const child of [...slotBox.getChildren()]) {
    slotBox.remove(child)
  }
  if (items.length === 0) {
    slotBox.visible = false
    slotBox.height = 0
    return ""
  }
  const pills = items.map((item) => formatCapabilityProvenancePill(item)).join(" · ")
  const hasPluginOrSkill = items.some((i) => i.kind !== "weights-only")
  const pillColor = hasPluginOrSkill ? theme.text.accent : theme.text.muted
  slotBox.visible = true
  slotBox.height = 1
  slotBox.add(
    new TextRenderable(renderer, {
      content: t`${fg(theme.text.subtle)(`${PSIONIC_GLYPHS.bullet} `)}${fg(pillColor)(pills)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  return pills
}

export interface StickyFooterStateProbes {
  readonly isClosing: () => boolean
  readonly hasModalOpen: () => boolean
  readonly hasPickerOpen: () => boolean
  readonly isViewingSubagent: () => boolean
  readonly hasPendingApproval: () => boolean
  readonly getApprovalPendingCount?: (() => number) | undefined
  readonly getQueuedPromptCount?: (() => number) | undefined
  readonly getVisibleSubagentCount?: (() => number) | undefined
}

function estimateSubtreeRows(box: BoxRenderable, fallbackPerChild = 1): number {
  if (box.visible === false) return 0
  const children = box.getChildren()
  if (children.length === 0) return 0
  if (typeof box.height === "number" && Number.isFinite(box.height) && box.height > 0) {
    return Math.ceil(box.height)
  }
  let sum = 0
  for (const child of children) {
    if (child.visible === false) continue
    if (typeof child.height === "number" && Number.isFinite(child.height) && child.height > 0) {
      sum += Math.ceil(child.height)
    } else if ("getChildren" in child && typeof child.getChildren === "function") {
      const grand = child.getChildren()
      sum += grand.length > 0 ? grand.length : fallbackPerChild
    } else {
      sum += fallbackPerChild
    }
  }
  return Math.max(1, sum)
}

export class StickyFooterController {
  private readonly renderer: CliRenderer
  private readonly refs: StickyFooterRefs
  private readonly probes: StickyFooterStateProbes
  private mode: OpenTuiScreenMode
  private lastGeometry: SplitFooterGeometryResult | undefined
  private disposed = false
  private readonly onInputChanged: () => void
  private readonly onResize: () => void
  private readonly onFrame: () => void

  constructor(options: {
    readonly renderer: CliRenderer
    readonly refs: StickyFooterRefs
    readonly probes: StickyFooterStateProbes
    readonly initialMode: OpenTuiScreenMode
  }) {
    this.renderer = options.renderer
    this.refs = options.refs
    this.probes = options.probes
    this.mode = options.initialMode

    this.onInputChanged = () => {
      if (!this.disposed && !this.probes.isClosing() && this.mode === "split-footer") {
        this.sync()
      }
    }
    this.onResize = () => {
      if (!this.disposed && !this.probes.isClosing() && this.mode === "split-footer") {
        this.sync()
      }
    }
    this.onFrame = () => {
      if (!this.disposed && !this.probes.isClosing() && this.mode === "split-footer") {
        this.sync()
      }
    }

    this.refs.input.editBuffer.on("content-changed", this.onInputChanged)
    this.renderer.on(CliRenderEvents.RESIZE, this.onResize)
    this.renderer.on(CliRenderEvents.FRAME, this.onFrame)
    this.sync()
  }

  public getMode(): OpenTuiScreenMode {
    return this.mode
  }

  public getActiveView(): SplitFooterActiveView {
    return this.computeGeometry().activeView
  }

  public getLastGeometry(): SplitFooterGeometryResult | undefined {
    return this.lastGeometry
  }

  public setMode(nextMode: OpenTuiScreenMode): SplitFooterGeometryResult {
    this.mode = nextMode
    return this.sync()
  }

  public computeGeometry(): SplitFooterGeometryResult {
    const termHeight =
      (typeof this.renderer.terminalHeight === "number" && this.renderer.terminalHeight > 0
        ? this.renderer.terminalHeight
        : undefined) ??
      (typeof this.renderer.height === "number" && this.renderer.height > 0
        ? this.renderer.height
        : 30)
    const termWidth =
      (typeof this.renderer.terminalWidth === "number" && this.renderer.terminalWidth > 0
        ? this.renderer.terminalWidth
        : undefined) ??
      (typeof this.renderer.width === "number" && this.renderer.width > 0
        ? this.renderer.width
        : 100)

    const logicalTextLines = this.refs.input.plainText.split("\n").length
    const rawLines = Math.max(
      1,
      this.refs.input.virtualLineCount || 0,
      this.refs.input.lineCount || 0,
      logicalTextLines
    )
    const composerLines = Math.max(
      MIN_COMPOSER_LINES,
      Math.min(MAX_COMPOSER_LINES, rawLines)
    )

    const acRows = estimateSubtreeRows(this.refs.autocompleteBox, 1)
    const hasAutocomplete = acRows > 0
    const hasApproval = this.probes.hasPendingApproval()
    const approvalMeasured = estimateSubtreeRows(this.refs.approvalPanelBox, 2)
    const approvalRows = hasApproval ? Math.max(8, approvalMeasured + 2) : 0

    const queuedCount = this.probes.getQueuedPromptCount?.() ?? 0
    const queuedRows =
      queuedCount > 0
        ? Math.max(1, estimateSubtreeRows(this.refs.queueBarBox, 1))
        : estimateSubtreeRows(this.refs.queueBarBox, 1)

    const visibleSubagents = this.probes.getVisibleSubagentCount?.() ?? 0
    const liveToolRows = this.refs.liveToolBox
      ? estimateSubtreeRows(this.refs.liveToolBox, 1)
      : 0
    const subagentPanelRows =
      (visibleSubagents > 0
        ? Math.max(visibleSubagents + 1, estimateSubtreeRows(this.refs.agentPanelBox, 1))
        : estimateSubtreeRows(this.refs.agentPanelBox, 1)) + liveToolRows

    const footerBarRows: 1 | 2 =
      this.refs.footerBar.height === 2 ? 2 : 1

    const baseTodoRows = this.refs.todoStripBox
      ? estimateSubtreeRows(this.refs.todoStripBox, 1)
      : 0
    const provRows = this.refs.provenanceSlotBox
      ? estimateSubtreeRows(this.refs.provenanceSlotBox, 1)
      : 0
    const pluginSlotRows = this.refs.pluginSlotsBox
      ? estimateSubtreeRows(this.refs.pluginSlotsBox, 1)
      : 0
    const todoStripRows = baseTodoRows + provRows + pluginSlotRows

    return computeSplitFooterDesiredHeight({
      terminalHeight: termHeight,
      terminalWidth: termWidth,
      hasQuestionOrModal: this.probes.hasModalOpen(),
      hasPicker: this.probes.hasPickerOpen(),
      isViewingSubagent: this.probes.isViewingSubagent(),
      hasPendingApproval: hasApproval,
      hasAutocomplete,
      composerLines,
      footerBarRows,
      hasSpinnerRow: true,
      hasToast: this.refs.toastSlotBox.visible && this.refs.toastSlotBox.getChildren().length > 0,
      queuedPromptRows: queuedRows,
      todoStripRows,
      hasStatusLine:
        this.refs.statusLineBox.visible && this.refs.statusLineBox.getChildren().length > 0,
      subagentPanelRows,
      autocompleteRows: acRows > 0 ? acRows : undefined,
      approvalRows: approvalRows > 0 ? approvalRows : undefined
    })
  }

  /**
   * Synchronizes mounted footer tree and `renderer.footerHeight` for the current screen mode.
   * Guarantees `transcriptViewportBox` (`scrollBox`) is never mounted when in `split-footer`.
   */
  public sync(): SplitFooterGeometryResult {
    const geometry = this.computeGeometry()
    this.lastGeometry = geometry

    if (this.disposed) return geometry

    const shellChildren = this.refs.shell.getChildren()
    const hasViewportInShell = shellChildren.includes(this.refs.viewportBox)

    if (this.mode === "split-footer") {
      // Strict invariant: NEVER leave `transcriptViewportBox` (`scrollBox`) inside `viewportBox` in split-footer mode.
      if (this.refs.viewportBox.getChildren().includes(this.refs.transcriptViewportBox)) {
        this.refs.viewportBox.remove(this.refs.transcriptViewportBox)
      }

      if (geometry.mountViewportInFooter) {
        if (!hasViewportInShell) {
          this.refs.shell.add(this.refs.viewportBox, 0)
        }
      } else if (hasViewportInShell) {
        this.refs.shell.remove(this.refs.viewportBox)
      }

      if (
        !this.renderer.isDestroyed &&
        this.renderer.screenMode === "split-footer" &&
        this.renderer.footerHeight !== geometry.footerHeight
      ) {
        this.renderer.footerHeight = geometry.footerHeight
      }
      return geometry
    }

    // Fullscreen (`alternate-screen`) mode: ensure `viewportBox` is mounted at index 0 of `shell`
    // and `transcriptViewportBox` (`scrollBox`) is restored when no overlay/modal/subagent is active.
    if (!hasViewportInShell) {
      this.refs.shell.add(this.refs.viewportBox, 0)
    }
    if (
      !geometry.mountViewportInFooter &&
      this.refs.viewportBox.getChildren().length === 0
    ) {
      this.refs.viewportBox.add(this.refs.transcriptViewportBox)
    }

    return geometry
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.refs.input.editBuffer.off("content-changed", this.onInputChanged)
    this.renderer.off(CliRenderEvents.RESIZE, this.onResize)
    this.renderer.off(CliRenderEvents.FRAME, this.onFrame)
  }
}
