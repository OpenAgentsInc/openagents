/**
 * FIFO approval queue controller with composer typing guard, Yes/No `Tab` feedback,
 * editable persistent prefix rules, `Shift+Tab` auto-accept edits, and `Ctrl+E`/`Ctrl+D` inspectors.
 */
import {
  parsePermissionRuleSpec,
  persistPermissionRuleToSettings,
  type AgentPermissionMode,
  type PermissionRule,
  type PermissionUpdate,
  type PermissionUpdateScope,
  type StructuredToolApprovalDecision,
  type ToolApprovalDecision,
  type ToolApprovalRequest
} from "../../chat/permissions.ts"
import {
  buildApprovalDebugLines,
  buildApprovalExplainerLines,
  formatApprovalPreview,
  PERSISTENT_RULE_SCOPES,
  suggestPatternRuleSpec,
  TYPING_GUARD_HINT_TEXT,
  type ApprovalChoiceAction,
  type ApprovalDecisionResolution,
  type ApprovalKeyInput,
  type ApprovalKeyOptions,
  type ApprovalKeyResult,
  type ApprovalPreview,
  type ApprovalQueueControllerOptions,
  type FormatApprovalPreviewOptions,
  type QueuedApprovalEntry
} from "./previewAndAnalysis.ts"

export class ApprovalQueueController {
  private readonly queue: Array<QueuedApprovalEntry> = []
  private passthroughComposerOnTypingGuard: boolean
  private isComposerFocusedFn?: (() => boolean) | undefined
  private readonly persistRulesInternally: boolean
  private readonly now: () => number
  private readonly cwd?: string | undefined
  private readonly homeDir?: string | undefined
  private readonly activeRulesSource?:
    | (() => ReadonlyArray<PermissionRule>)
    | ReadonlyArray<PermissionRule>
    | undefined
  private readonly explainRequest?:
    | ((request: ToolApprovalRequest, preview: ApprovalPreview) => ReadonlyArray<string>)
    | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onAllowPatternRule?:
    | ((rule: PermissionRule, spec: string, request: ToolApprovalRequest) => void)
    | undefined
  private readonly onPersistRule?:
    | ((
        rule: PermissionRule,
        scope: PermissionUpdateScope,
        spec: string,
        request: ToolApprovalRequest
      ) => void)
    | undefined
  private readonly onSwitchPermissionMode?:
    | ((mode: AgentPermissionMode, request: ToolApprovalRequest) => void)
    | undefined
  private readonly onDecision?: ((resolution: ApprovalDecisionResolution) => void) | undefined

  private nextSeq = 0
  private lastComposerKeystrokeMs = 0
  private composerFocused = false
  private composerHasUnsentText = false
  private panelFocusedOverride = false
  private selectedChoiceIndex = 0
  private feedbackMode = false
  private feedbackTarget: ApprovalChoiceAction = "deny"
  private feedbackBuffer = ""
  private ruleEditMode = false
  private ruleEditBuffer = ""
  private ruleScope: PermissionUpdateScope = "session"
  private explainerOpen = false
  private debugOpen = false
  private lastNotice: string | undefined
  private lastResolution: ApprovalDecisionResolution | undefined

  constructor(options?: ApprovalQueueControllerOptions) {
    this.isComposerFocusedFn = options?.isComposerFocused
    this.passthroughComposerOnTypingGuard = options?.passthroughComposerOnTypingGuard ?? true
    this.persistRulesInternally = options?.persistRulesInternally ?? true
    this.now = options?.now ?? Date.now
    this.cwd = options?.cwd
    this.homeDir = options?.homeDir
    this.activeRulesSource = options?.activeRules
    this.explainRequest = options?.explainRequest
    this.onChange = options?.onChange
    this.onAllowPatternRule = options?.onAllowPatternRule
    this.onPersistRule = options?.onPersistRule
    this.onSwitchPermissionMode = options?.onSwitchPermissionMode
    this.onDecision = options?.onDecision
  }

  get size(): number {
    return this.queue.length
  }

  hasPending(): boolean {
    return this.queue.length > 0
  }

  getCurrent(): QueuedApprovalEntry | undefined {
    return this.queue[0]
  }

  listPending(): ReadonlyArray<Omit<QueuedApprovalEntry, "resolve" | "resolveStructured">> {
    return this.queue.map(({ id, request, enqueuedAt }) => ({ id, request, enqueuedAt }))
  }

  getSelectedChoiceIndex(): number {
    return this.selectedChoiceIndex
  }

  isFeedbackMode(): boolean {
    return this.feedbackMode
  }

  getFeedbackTarget(): ApprovalChoiceAction {
    return this.feedbackTarget
  }

  getFeedbackBuffer(): string {
    return this.feedbackBuffer
  }

  isRuleEditMode(): boolean {
    return this.ruleEditMode
  }

  getRuleEditBuffer(): string {
    return this.ruleEditBuffer
  }

  getRuleScope(): PermissionUpdateScope {
    return this.ruleScope
  }

  isExplainerOpen(): boolean {
    return this.explainerOpen
  }

  isDebugOpen(): boolean {
    return this.debugOpen
  }

  getLastNotice(): string | undefined {
    return this.lastNotice
  }

  getLastResolution(): ApprovalDecisionResolution | undefined {
    return this.lastResolution
  }

  getLastComposerKeystrokeMs(): number {
    return this.lastComposerKeystrokeMs
  }

  setComposerFocusProbe(probe: (() => boolean) | undefined): void {
    this.isComposerFocusedFn = probe
  }

  setComposerFocused(focused: boolean): void {
    this.composerFocused = focused
    if (focused) {
      this.panelFocusedOverride = false
    }
  }

  isPanelFocused(): boolean {
    return this.panelFocusedOverride || (this.hasPending() && !this.isComposerFocusActive())
  }

  recordComposerKeystroke(nowMs?: number): void {
    this.lastComposerKeystrokeMs = nowMs ?? this.now()
    this.composerFocused = true
    this.panelFocusedOverride = false
  }

  setComposerText(text: string): void {
    const nextHasUnsent = text.trim().length > 0
    if (nextHasUnsent && !this.composerHasUnsentText) {
      this.panelFocusedOverride = false
    }
    if (!nextHasUnsent && this.composerHasUnsentText && !this.isComposerFocusedFn) {
      this.composerFocused = false
    }
    this.composerHasUnsentText = nextHasUnsent
  }

  isPassthroughComposerOnTypingGuard(): boolean {
    return this.passthroughComposerOnTypingGuard
  }

  setPassthroughComposerOnTypingGuard(enabled: boolean): void {
    this.passthroughComposerOnTypingGuard = enabled
  }

  /**
   * Explicitly hands focus from the composer to the approval panel until the user
   * focuses/edits the composer again or all pending approvals resolve.
   */
  focusApprovalPanel(): void {
    this.lastComposerKeystrokeMs = 0
    this.composerFocused = false
    this.panelFocusedOverride = true
    this.lastNotice = undefined
    this.onChange?.()
  }

  /**
   * Explicitly returns focus from the approval panel back to the composer.
   */
  blurApprovalPanel(): void {
    this.panelFocusedOverride = false
    this.composerFocused = true
    this.lastNotice = undefined
    this.onChange?.()
  }

  getTypingGuardRemainingMs(_nowMs?: number): number {
    return 0
  }

  /**
   * Deterministic focus check (zero wall-clock timers): returns `true` when the composer
   * editor holds active focus or contains an unsent draft and the user has not explicitly
   * handed focus to the approval panel.
   */
  isComposerFocusActive(options?: {
    readonly composerFocused?: boolean | undefined
    readonly composerText?: string | undefined
  }): boolean {
    if (this.panelFocusedOverride) return false
    const liveFocused =
      options?.composerFocused !== undefined
        ? options.composerFocused
        : this.isComposerFocusedFn
          ? this.isComposerFocusedFn()
          : this.composerFocused
    if (liveFocused) return true
    const hasUnsent =
      options?.composerText !== undefined
        ? options.composerText.trim().length > 0
        : this.composerHasUnsentText
    return hasUnsent
  }

  isTypingGuardActive(_nowMs?: number, composerText?: string): boolean {
    return this.isComposerFocusActive({ composerText })
  }

  private resolveActiveRules(): ReadonlyArray<PermissionRule> {
    if (!this.activeRulesSource) return []
    return typeof this.activeRulesSource === "function"
      ? this.activeRulesSource()
      : this.activeRulesSource
  }

  private resetSubModesForNextHead(): void {
    this.selectedChoiceIndex = 0
    this.panelFocusedOverride = false
    this.feedbackMode = false
    this.feedbackTarget = "deny"
    this.feedbackBuffer = ""
    this.ruleEditMode = false
    this.ruleEditBuffer = ""
    this.ruleScope = "session"
    this.explainerOpen = false
    this.debugOpen = false
    this.lastNotice = undefined
  }

  private removeAbortedEntry(
    entry: QueuedApprovalEntry,
    reason?: string
  ): void {
    const idx = this.queue.indexOf(entry)
    if (idx === -1) return
    const wasHead = idx === 0
    this.queue.splice(idx, 1)
    if (wasHead) {
      this.resetSubModesForNextHead()
    }
    entry.resolve("deny")
    entry.resolveStructured?.({
      kind: "deny",
      ...(reason ? { feedback: reason } : {})
    })
    this.onChange?.()
  }

  /**
   * Enqueue a tool approval request in FIFO order and return a Promise that resolves
   * with the legacy string `ToolApprovalDecision` for THIS specific request.
   */
  enqueue(request: ToolApprovalRequest, nowMs?: number): Promise<ToolApprovalDecision> {
    if (request.signal?.aborted) {
      return Promise.resolve("deny")
    }
    return new Promise<ToolApprovalDecision>((resolve) => {
      this.nextSeq += 1
      const entry: QueuedApprovalEntry = {
        id: `appr_${this.nextSeq}`,
        request,
        enqueuedAt: nowMs ?? this.now(),
        resolve
      }
      const wasEmpty = this.queue.length === 0
      this.queue.push(entry)
      if (wasEmpty) {
        this.resetSubModesForNextHead()
      }
      if (request.signal) {
        request.signal.addEventListener(
          "abort",
          () => {
            const rawReason = request.signal?.reason
            const reasonText =
              rawReason instanceof Error
                ? rawReason.message
                : typeof rawReason === "string"
                  ? rawReason
                  : undefined
            this.removeAbortedEntry(entry, reasonText)
          },
          { once: true }
        )
      }
      this.onChange?.()
    })
  }

  /**
   * Enqueue a tool approval request in FIFO order and return a Promise that resolves
   * with the full `StructuredToolApprovalDecision` (including feedback on Yes/No,
   * permission updates, mode transitions, and optional updated input).
   */
  enqueueStructured(
    request: ToolApprovalRequest,
    nowMs?: number
  ): Promise<StructuredToolApprovalDecision> {
    if (request.signal?.aborted) {
      return Promise.resolve({ kind: "deny" })
    }
    return new Promise<StructuredToolApprovalDecision>((resolveStructured) => {
      this.nextSeq += 1
      const entry: QueuedApprovalEntry = {
        id: `appr_${this.nextSeq}`,
        request,
        enqueuedAt: nowMs ?? this.now(),
        resolve: () => {
          // Structured resolver receives full payload directly
        },
        resolveStructured
      }
      const wasEmpty = this.queue.length === 0
      this.queue.push(entry)
      if (wasEmpty) {
        this.resetSubModesForNextHead()
      }
      if (request.signal) {
        request.signal.addEventListener(
          "abort",
          () => {
            const rawReason = request.signal?.reason
            const reasonText =
              rawReason instanceof Error
                ? rawReason.message
                : typeof rawReason === "string"
                  ? rawReason
                  : undefined
            this.removeAbortedEntry(entry, reasonText)
          },
          { once: true }
        )
      }
      this.onChange?.()
    })
  }

  getCurrentPreview(
    options?: Omit<FormatApprovalPreviewOptions, "position" | "total">
  ): ApprovalPreview | undefined {
    const current = this.queue[0]
    if (!current) return undefined
    return formatApprovalPreview(current.request, {
      ...options,
      position: 1,
      total: this.queue.length
    })
  }

  getCurrentExplainerLines(): ReadonlyArray<string> {
    const current = this.queue[0]
    const preview = this.getCurrentPreview()
    if (!current || !preview) return []
    if (this.explainRequest) {
      return this.explainRequest(current.request, preview)
    }
    return buildApprovalExplainerLines(current.request, preview)
  }

  getCurrentDebugLines(options?: {
    readonly nowMs?: number | undefined
    readonly composerText?: string | undefined
  }): ReadonlyArray<string> {
    const current = this.queue[0]
    const preview = this.getCurrentPreview()
    if (!current || !preview) return []
    return buildApprovalDebugLines(current.request, preview, {
      queueSize: this.queue.length,
      activeRules: this.resolveActiveRules(),
      typingGuardActive: this.isTypingGuardActive(options?.nowMs, options?.composerText),
      ruleScope: this.ruleScope
    })
  }

  /**
   * Enter inline editable prefix-rule mode for the head approval request.
   */
  startRuleEditMode(initialScope?: PermissionUpdateScope): boolean {
    const current = this.queue[0]
    if (!current) return false
    this.ruleEditMode = true
    this.feedbackMode = false
    this.ruleEditBuffer =
      suggestPatternRuleSpec(current.request) ?? `${current.request.toolName}:*`
    this.ruleScope = initialScope ?? "localSettings"
    this.lastNotice = undefined
    this.onChange?.()
    return true
  }

  /**
   * Resolve the head-of-queue approval entry with the given structured action.
   */
  decideCurrent(
    action: ApprovalChoiceAction,
    options?: {
      readonly feedback?: string | undefined
      readonly patternSpec?: string | undefined
      readonly ruleScope?: PermissionUpdateScope | undefined
      readonly switchToMode?: AgentPermissionMode | undefined
      readonly updatedInput?: Readonly<Record<string, unknown>> | undefined
    }
  ): ApprovalDecisionResolution | undefined {
    const current = this.queue[0]
    if (!current) return undefined

    let effectiveAction: ApprovalChoiceAction = action
    let decision: ToolApprovalDecision = "deny"
    let patternSpec: string | undefined
    let patternRule: PermissionRule | undefined
    let effectiveRuleScope: PermissionUpdateScope | undefined
    const permissionUpdates: Array<PermissionUpdate> = []

    if (action === "allow-once") {
      decision = "allow"
    } else if (action === "allow-session") {
      decision = "allow-session"
      permissionUpdates.push({
        action: "addRule",
        scope: "session",
        rule: {
          toolName: current.request.toolName,
          behavior: "allow",
          source: "session"
        }
      })
    } else if (action === "allow-pattern") {
      const candidateSpec = options?.patternSpec ?? suggestPatternRuleSpec(current.request)
      const targetScope: PermissionUpdateScope = options?.ruleScope ?? "session"
      const parsed = candidateSpec
        ? parsePermissionRuleSpec(candidateSpec, "allow", targetScope)
        : undefined
      if (parsed && candidateSpec) {
        patternSpec = candidateSpec
        patternRule = parsed
        effectiveRuleScope = targetScope
        permissionUpdates.push({
          action: "addRule",
          scope: targetScope,
          rule: parsed
        })
        if (targetScope === "session") {
          this.onAllowPatternRule?.(parsed, candidateSpec, current.request)
        } else {
          this.onPersistRule?.(parsed, targetScope, candidateSpec, current.request)
          if (this.persistRulesInternally && this.cwd) {
            try {
              persistPermissionRuleToSettings({
                cwd: this.cwd,
                homeDir: this.homeDir,
                scope: targetScope,
                rule: parsed
              })
            } catch {
              // Non-fatal: still apply rule in memory and report via permissionUpdates
            }
          }
        }
        decision = "allow"
      } else {
        // Fallback safely to one-time allow if no pattern can be derived
        effectiveAction = "allow-once"
        decision = "allow"
      }
    } else {
      decision = "deny"
    }

    if (options?.switchToMode && decision !== "deny") {
      permissionUpdates.push({
        action: "setMode",
        mode: options.switchToMode
      })
      this.onSwitchPermissionMode?.(options.switchToMode, current.request)
    }

    const trimmedFeedback = options?.feedback?.trim()
    const feedback = trimmedFeedback && trimmedFeedback.length > 0 ? trimmedFeedback : undefined

    const structuredDecision: StructuredToolApprovalDecision = {
      kind: decision,
      ...(feedback !== undefined ? { feedback } : {}),
      ...(permissionUpdates.length > 0 ? { permissionUpdates } : {}),
      ...(options?.updatedInput !== undefined ? { updatedInput: options.updatedInput } : {}),
      ...(options?.switchToMode !== undefined ? { switchToMode: options.switchToMode } : {})
    }

    // Pop head entry BEFORE resolving so re-entrant listeners observe updated queue
    this.queue.shift()
    this.resetSubModesForNextHead()

    const resolution: ApprovalDecisionResolution = {
      entryId: current.id,
      request: current.request,
      action: effectiveAction,
      decision,
      structuredDecision,
      ...(patternSpec !== undefined ? { patternSpec } : {}),
      ...(patternRule !== undefined ? { patternRule } : {}),
      ...(effectiveRuleScope !== undefined ? { ruleScope: effectiveRuleScope } : {}),
      ...(permissionUpdates.length > 0 ? { permissionUpdates } : {}),
      ...(options?.switchToMode !== undefined ? { switchToMode: options.switchToMode } : {}),
      ...(feedback !== undefined ? { feedback } : {})
    }
    this.lastResolution = resolution

    current.resolve(decision)
    current.resolveStructured?.(structuredDecision)
    this.onDecision?.(resolution)
    this.onChange?.()
    return resolution
  }

  /**
   * Deny and resolve every remaining queued approval entry cleanly (e.g. on
   * session exit, Ctrl+C abort, or teardown).
   */
  denyAllPending(feedback?: string): number {
    if (this.queue.length === 0) return 0
    const pending = this.queue.splice(0, this.queue.length)
    this.resetSubModesForNextHead()

    const trimmed = feedback?.trim()
    const effectiveFeedback = trimmed && trimmed.length > 0 ? trimmed : undefined

    for (const entry of pending) {
      const structuredDecision: StructuredToolApprovalDecision = {
        kind: "deny",
        ...(effectiveFeedback !== undefined ? { feedback: effectiveFeedback } : {})
      }
      const resolution: ApprovalDecisionResolution = {
        entryId: entry.id,
        request: entry.request,
        action: "deny",
        decision: "deny",
        structuredDecision,
        ...(effectiveFeedback !== undefined ? { feedback: effectiveFeedback } : {})
      }
      this.lastResolution = resolution
      entry.resolve("deny")
      entry.resolveStructured?.(structuredDecision)
      this.onDecision?.(resolution)
    }
    this.onChange?.()
    return pending.length
  }

  /**
   * Handle a TUI keypress while an approval request is active.
   */
  handleKey(
    key: ApprovalKeyInput,
    options?: ApprovalKeyOptions
  ): ApprovalKeyResult {
    const current = this.queue[0]
    if (!current) {
      return { handled: false, blockedByTypingGuard: false }
    }

    // Never trap Ctrl+C inside the approval modal
    if (key.ctrl && key.name === "c") {
      return { handled: false, blockedByTypingGuard: false }
    }

    const preview = this.getCurrentPreview()
    const choices = preview?.choices ?? []
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    // Global modal toggles (`Ctrl+E` explainer, `Ctrl+D` debug) work even from sub-modes
    if (key.ctrl && !key.meta && name.toLowerCase() === "e") {
      this.explainerOpen = !this.explainerOpen
      this.onChange?.()
      return {
        handled: true,
        blockedByTypingGuard: false,
        notice: this.explainerOpen ? "Risk explainer shown (Ctrl+E to hide)" : undefined
      }
    }
    if (key.ctrl && !key.meta && name.toLowerCase() === "d") {
      this.debugOpen = !this.debugOpen
      this.onChange?.()
      return {
        handled: true,
        blockedByTypingGuard: false,
        notice: this.debugOpen ? "Permission debug shown (Ctrl+D to hide)" : undefined
      }
    }

    // Editable persistent prefix-rule sub-mode
    if (this.ruleEditMode) {
      if (name === "escape") {
        this.ruleEditMode = false
        this.ruleEditBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (name === "tab" || name === "right" || name === "left") {
        const dir = name === "left" || (name === "tab" && key.shift) ? -1 : 1
        const idx = PERSISTENT_RULE_SCOPES.indexOf(this.ruleScope)
        const nextIdx =
          (idx + dir + PERSISTENT_RULE_SCOPES.length) % PERSISTENT_RULE_SCOPES.length
        this.ruleScope = PERSISTENT_RULE_SCOPES[nextIdx] ?? "session"
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (name === "return" || name === "kpenter") {
        const spec = this.ruleEditBuffer.trim()
        const parsed =
          spec.length > 0 ? parsePermissionRuleSpec(spec, "allow", this.ruleScope) : undefined
        if (!parsed) {
          this.lastNotice = "Enter a valid rule spec (e.g. bash:git status * or edit:src/*)."
          this.onChange?.()
          return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
        }
        const resolved = this.decideCurrent("allow-pattern", {
          patternSpec: spec,
          ruleScope: this.ruleScope
        })
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (name === "backspace") {
        this.ruleEditBuffer = this.ruleEditBuffer.slice(0, -1)
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.ruleEditBuffer += seq
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      return { handled: true, blockedByTypingGuard: false }
    }

    // Inline feedback sub-mode (works for BOTH Yes/allow and No/deny!)
    if (this.feedbackMode) {
      if (name === "escape" || (name === "tab" && !key.shift)) {
        this.feedbackMode = false
        this.feedbackBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (name === "return" || name === "kpenter") {
        const fb = this.feedbackBuffer.trim()
        const resolved = this.decideCurrent(
          this.feedbackTarget,
          fb.length > 0 ? { feedback: fb } : undefined
        )
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (name === "backspace") {
        this.feedbackBuffer = this.feedbackBuffer.slice(0, -1)
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.feedbackBuffer += seq
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      return { handled: true, blockedByTypingGuard: false }
    }

    // `Shift+Tab`: Auto-accept edits for edit/write/patch requests
    if (name === "tab" && key.shift && !key.ctrl && !key.meta) {
      if (!preview?.supportsAutoAcceptEdits) {
        this.lastNotice = "Shift+Tab auto-accept edits applies only to file edit/write requests."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent("allow-once", {
        switchToMode: "acceptEdits"
      })
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    const composerOwnsFocus = this.isComposerFocusActive({
      composerFocused: options?.composerFocused,
      composerText: options?.composerText
    })

    // `Alt+A`: Explicit focus toggle between composer and approval panel
    if (key.meta && !key.ctrl && name.toLowerCase() === "a") {
      if (composerOwnsFocus) {
        this.focusApprovalPanel()
      } else {
        this.blurApprovalPanel()
      }
      return { handled: true, blockedByTypingGuard: false }
    }

    // `Tab`: When composer holds focus, `Tab` hands focus deterministically to the approval panel;
    // once the approval panel holds focus, `Tab` amends inline feedback on Yes (`allow-*`) or No (`deny`).
    if (name === "tab" && !key.shift && !key.ctrl && !key.meta) {
      if (composerOwnsFocus) {
        this.focusApprovalPanel()
        return { handled: true, blockedByTypingGuard: false }
      }
      const highlighted = choices[this.selectedChoiceIndex] ?? choices[0]
      if (highlighted?.disabled) {
        this.lastNotice = "Selected option is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      this.panelFocusedOverride = true
      this.feedbackTarget = highlighted ? highlighted.action : "allow-once"
      this.feedbackMode = true
      this.feedbackBuffer = ""
      this.lastNotice = undefined
      this.onChange?.()
      return { handled: true, blockedByTypingGuard: false }
    }

    // Explicit `Esc` denies immediately
    if (name === "escape") {
      const resolved = this.decideCurrent("deny")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Deterministic focus arbitration (zero wall-clock timers)
    const passthrough =
      options?.passthroughComposerOnTypingGuard ?? this.passthroughComposerOnTypingGuard

    if (composerOwnsFocus) {
      this.lastNotice = TYPING_GUARD_HINT_TEXT
      this.onChange?.()
      return {
        handled: !passthrough,
        blockedByTypingGuard: true,
        notice: TYPING_GUARD_HINT_TEXT
      }
    }

    // Choice navigation (`Up` / `Down`)
    if (name === "up" && !key.ctrl && !key.meta) {
      this.selectedChoiceIndex = (this.selectedChoiceIndex - 1 + 4) % 4
      this.onChange?.()
      return { handled: true, blockedByTypingGuard: false }
    }
    if (name === "down" && !key.ctrl && !key.meta) {
      this.selectedChoiceIndex = (this.selectedChoiceIndex + 1) % 4
      this.onChange?.()
      return { handled: true, blockedByTypingGuard: false }
    }

    // Explicit number keys `1`-`4`
    const digit = !key.ctrl && !key.meta ? (seq || name) : ""
    if (digit === "1") {
      const resolved = this.decideCurrent("allow-once")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }
    if (digit === "2") {
      const opt = choices[1]
      if (opt?.disabled) {
        this.lastNotice = "Session-wide allow is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent("allow-session")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }
    if (digit === "3") {
      const opt = choices[2]
      if (opt?.disabled) {
        this.lastNotice = "Pattern rule is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent("allow-pattern")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }
    if (digit === "4") {
      const resolved = this.decideCurrent("deny")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Explicit `Enter` confirms highlighted choice (defaults to 1 = Allow once)
    if (name === "return" || name === "kpenter") {
      const opt = choices[this.selectedChoiceIndex] ?? choices[0]
      if (opt?.disabled) {
        this.lastNotice = "Selected option is unavailable for this request."
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
      const resolved = this.decideCurrent(opt ? opt.action : "allow-once")
      return { handled: true, blockedByTypingGuard: false, resolved }
    }

    // Single-letter shortcuts (`y`, `a`, `n`, `f`, `e`) when approval panel holds focus
    const lowerChar = !key.ctrl && !key.meta ? (name.length === 1 ? name : seq).toLowerCase() : ""
    if (
      lowerChar === "y" ||
      lowerChar === "a" ||
      lowerChar === "n" ||
      lowerChar === "f" ||
      lowerChar === "e"
    ) {
      if (lowerChar === "y") {
        const resolved = this.decideCurrent("allow-once")
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (lowerChar === "a") {
        const opt = choices[1]
        if (opt?.disabled) {
          this.lastNotice = "Session-wide allow is unavailable for this request."
          this.onChange?.()
          return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
        }
        const resolved = this.decideCurrent("allow-session")
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (lowerChar === "n") {
        const resolved = this.decideCurrent("deny")
        return { handled: true, blockedByTypingGuard: false, resolved }
      }
      if (lowerChar === "f") {
        this.feedbackTarget = "deny"
        this.feedbackMode = true
        this.feedbackBuffer = ""
        this.onChange?.()
        return { handled: true, blockedByTypingGuard: false }
      }
      if (lowerChar === "e") {
        this.startRuleEditMode()
        return { handled: true, blockedByTypingGuard: false, notice: this.lastNotice }
      }
    }

    // Swallow other keys while modal is active so stray typing doesn't leak into composer
    return { handled: true, blockedByTypingGuard: false }
  }
}
