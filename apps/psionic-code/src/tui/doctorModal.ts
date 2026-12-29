/**
 * Layer 7 — Interactive `/doctor` Pass / Warn / Fail Diagnostics Screen (`R2-11`).
 *
 * Consumes `DoctorReport` from `src/modes/doctorCli.ts` and provides:
 * - Scrollable check list with pass (`✓`), warn (`!`), and fail (`✕`) indicators
 * - Live status filtering (`all` / `warn` / `fail`) via `f`, `Tab`, or `1`/`2`/`3`
 * - Interactive detail & remediation (`Fix:`) expansion (`Enter`/`Space`, `e` expand-all)
 * - In-modal async re-run (`r`) with concurrency guard and live running status
 * - One-key plain-text report copy (`c`) via unified clipboard
 *
 * Built on `modalPrimitives.ts` (`ModalOverlayDescriptor`) and `theme.ts`.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  SIDECAR_CONFINEMENT_CONTRACT,
  type SidecarConfinementAuditResult
} from "../chat/sidecarConfinement.ts"
import {
  formatDoctorReport,
  runDoctorChecks,
  type DoctorCheckResult,
  type DoctorCheckStatus,
  type DoctorReport,
  type RunDoctorChecksOptions
} from "../modes/doctorCli.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import { copyToClipboardUnified } from "./terminalProtocol.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const DOCTOR_FILTER_MODES = ["all", "warn", "fail"] as const
export type DoctorFilterMode = (typeof DOCTOR_FILTER_MODES)[number]

export interface DoctorModalResult {
  readonly action: "close"
  readonly report: DoctorReport
  readonly rerunCount: number
}

export interface DoctorModalState {
  readonly report: DoctorReport
  readonly filter: DoctorFilterMode
  readonly visibleChecks: ReadonlyArray<DoctorCheckResult>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleChecks: number
  readonly expandedIds: ReadonlyArray<string>
  readonly isRunning: boolean
  readonly runCount: number
  readonly lastError?: string | undefined
  readonly notice?: string | undefined
}

export interface CreateDoctorModalOptions {
  readonly initialReport: DoctorReport
  readonly initialFilter?: DoctorFilterMode | undefined
  readonly maxVisibleChecks?: number | undefined
  readonly expandFailedByDefault?: boolean | undefined
  readonly doctorOptions?: RunDoctorChecksOptions | undefined
  readonly runChecks?: (() => Promise<DoctorReport>) | undefined
  readonly copyText?: ((text: string) => boolean) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: DoctorModalResult) => void) | undefined
}

const DOCTOR_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/jk", label: "navigate" },
  { key: "Enter/Space", label: "details", emphasized: true },
  { key: "f/Tab", label: "filter" },
  { key: "e", label: "expand all" },
  { key: "r", label: "re-run" },
  { key: "c", label: "copy" },
  { key: "Esc/q", label: "close" }
]

/**
 * Filter `checks` according to the active `DoctorFilterMode`.
 */
export function filterDoctorChecks(
  checks: ReadonlyArray<DoctorCheckResult>,
  filter: DoctorFilterMode
): ReadonlyArray<DoctorCheckResult> {
  if (filter === "all") return checks
  return checks.filter((check) => check.status === filter)
}

export function cycleDoctorFilter(
  current: DoctorFilterMode,
  direction: 1 | -1 = 1
): DoctorFilterMode {
  const idx = DOCTOR_FILTER_MODES.indexOf(current)
  const next = (idx + direction + DOCTOR_FILTER_MODES.length) % DOCTOR_FILTER_MODES.length
  return DOCTOR_FILTER_MODES[next]!
}

export function getDoctorStatusGlyph(status: DoctorCheckStatus): string {
  switch (status) {
    case "pass":
      return "✓"
    case "warn":
      return "!"
    case "fail":
      return "×"
  }
}

export function getDoctorStatusColor(
  status: DoctorCheckStatus,
  theme: PsionicThemeTokens
): string {
  switch (status) {
    case "pass":
      return theme.feedback.success
    case "warn":
      return theme.feedback.warning
    case "fail":
      return theme.feedback.error
  }
}

export function extractDoctorSidecarConfinementBadge(
  check: DoctorCheckResult
): string | undefined {
  if (check.id === "zeratul-stack" && check.metadata) {
    const liveTiers = check.metadata["liveTiers"]
    const profile = check.metadata["profile"]
    if (typeof liveTiers === "number") {
      return `${liveTiers}/3 Zeratul${typeof profile === "string" ? ` · ${profile}` : ""}`
    }
  }
  if (check.id !== "psionic-ports" || !check.metadata) return undefined
  const livePorts = check.metadata["livePorts"]
  if (!Array.isArray(livePorts) || livePorts.length === 0) return undefined
  const badges: Array<string> = []
  for (const item of livePorts) {
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const conf = rec["confinement"] as Partial<SidecarConfinementAuditResult> | undefined
    if (conf && conf.badge && conf.badge !== "unreported") {
      badges.push(`${SIDECAR_CONFINEMENT_CONTRACT} ${conf.badge}`)
    }
  }
  return badges.length > 0 ? badges.join(", ") : undefined
}

export function createDoctorModalState(
  options: CreateDoctorModalOptions
): DoctorModalState {
  const filter = options.initialFilter ?? "all"
  const visibleChecks = filterDoctorChecks(options.initialReport.checks, filter)
  const autoExpandedIds = new Set<string>(
    options.expandFailedByDefault
      ? options.initialReport.checks.filter((c) => c.status === "fail").map((c) => c.id)
      : []
  )
  for (const check of options.initialReport.checks) {
    if (
      (check.id === "psionic-ports" || check.id === "zeratul-stack") &&
      check.status === "warn" &&
      check.fix
    ) {
      autoExpandedIds.add(check.id)
    }
  }
  const expandedIds = [...autoExpandedIds]

  return {
    report: options.initialReport,
    filter,
    visibleChecks,
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleChecks: Math.max(1, options.maxVisibleChecks ?? 10),
    expandedIds,
    isRunning: false,
    runCount: 0,
    lastError: undefined,
    notice: undefined
  }
}

export class DoctorModalController {
  private state: DoctorModalState
  private readonly runChecksImpl: () => Promise<DoctorReport>
  private readonly copyTextImpl: (text: string) => boolean
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: DoctorModalResult) => void) | undefined
  private activeRerunPromise: Promise<DoctorReport> | undefined

  constructor(options: CreateDoctorModalOptions) {
    this.state = createDoctorModalState(options)
    this.runChecksImpl = options.runChecks ?? (() => runDoctorChecks(options.doctorOptions))
    this.copyTextImpl =
      options.copyText ?? ((text) => copyToClipboardUnified(text).ok)
    this.onChange = options.onChange
    this.onClose = options.onClose
  }

  getState(): DoctorModalState {
    return this.state
  }

  getSelectedCheck(): DoctorCheckResult | undefined {
    return this.state.visibleChecks[this.state.selectedIndex]
  }

  isExpanded(checkId: string): boolean {
    return this.state.expandedIds.includes(checkId)
  }

  private clampWindow(
    nextIndex: number,
    total: number
  ): { readonly selectedIndex: number; readonly scrollOffset: number } {
    if (total === 0) return { selectedIndex: 0, scrollOffset: 0 }
    const clamped = Math.max(0, Math.min(total - 1, nextIndex))
    const visible = this.state.maxVisibleChecks
    const maxOffset = Math.max(0, total - visible)
    let offset = Math.max(0, Math.min(maxOffset, this.state.scrollOffset))
    if (clamped < offset) {
      offset = clamped
    } else if (clamped >= offset + visible) {
      offset = clamped - visible + 1
    }
    return { selectedIndex: clamped, scrollOffset: offset }
  }

  setFilter(filter: DoctorFilterMode): void {
    const visibleChecks = filterDoctorChecks(this.state.report.checks, filter)
    this.state = {
      ...this.state,
      filter,
      visibleChecks,
      selectedIndex: 0,
      scrollOffset: 0,
      notice: undefined
    }
    this.onChange?.()
  }

  toggleExpandSelected(): boolean {
    const selected = this.getSelectedCheck()
    if (!selected) return false
    const alreadyExpanded = this.state.expandedIds.includes(selected.id)
    const expandedIds = alreadyExpanded
      ? this.state.expandedIds.filter((id) => id !== selected.id)
      : [...this.state.expandedIds, selected.id]
    this.state = {
      ...this.state,
      expandedIds,
      notice: undefined
    }
    this.onChange?.()
    return !alreadyExpanded
  }

  toggleExpandAll(): void {
    const visibleIds = this.state.visibleChecks.map((c) => c.id)
    const allExpanded =
      visibleIds.length > 0 && visibleIds.every((id) => this.state.expandedIds.includes(id))
    this.state = {
      ...this.state,
      expandedIds: allExpanded ? [] : visibleIds,
      notice: allExpanded ? "Collapsed all check details" : "Expanded all visible check details"
    }
    this.onChange?.()
  }

  /**
   * Re-run local diagnostics asynchronously. Deduplicates overlapping runs.
   */
  async rerun(): Promise<DoctorReport> {
    if (this.activeRerunPromise) {
      return this.activeRerunPromise
    }
    this.state = {
      ...this.state,
      isRunning: true,
      lastError: undefined,
      notice: "Running local diagnostics…"
    }
    this.onChange?.()

    const run = (async (): Promise<DoctorReport> => {
      try {
        const nextReport = await this.runChecksImpl()
        const visibleChecks = filterDoctorChecks(nextReport.checks, this.state.filter)
        const { selectedIndex, scrollOffset } = this.clampWindow(
          this.state.selectedIndex,
          visibleChecks.length
        )
        const validIds = new Set(nextReport.checks.map((c) => c.id))
        this.state = {
          ...this.state,
          report: nextReport,
          visibleChecks,
          selectedIndex,
          scrollOffset,
          expandedIds: this.state.expandedIds.filter((id) => validIds.has(id)),
          isRunning: false,
          runCount: this.state.runCount + 1,
          lastError: undefined,
          notice: `Re-ran diagnostics in ${nextReport.durationMs}ms (${nextReport.counts.pass} pass, ${nextReport.counts.warn} warn, ${nextReport.counts.fail} fail)`
        }
        this.onChange?.()
        return nextReport
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.state = {
          ...this.state,
          isRunning: false,
          lastError: msg,
          notice: `Diagnostics re-run failed: ${msg}`
        }
        this.onChange?.()
        return this.state.report
      } finally {
        this.activeRerunPromise = undefined
      }
    })()

    this.activeRerunPromise = run
    return run
  }

  resize(_cols: number, rows: number): void {
    const nextMax = Math.max(4, Math.min(20, Math.floor(rows) - 10))
    const { selectedIndex, scrollOffset } = this.clampWindow(
      this.state.selectedIndex,
      this.state.visibleChecks.length
    )
    this.state = {
      ...this.state,
      maxVisibleChecks: nextMax,
      selectedIndex,
      scrollOffset
    }
    this.onChange?.()
  }

  private resolveAndClose(): ModalKeyResult<DoctorModalResult> {
    const result: DoctorModalResult = {
      action: "close",
      report: this.state.report,
      rerunCount: this.state.runCount
    }
    this.onClose?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<DoctorModalResult> {
    const name = (key.name ?? "").toLowerCase()
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return this.resolveAndClose()
    }
    if (name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
      return this.resolveAndClose()
    }

    const total = this.state.visibleChecks.length

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (total > 0) {
        const next = this.clampWindow(this.state.selectedIndex - 1, total)
        this.state = { ...this.state, ...next, notice: undefined }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      if (total > 0) {
        const next = this.clampWindow(this.state.selectedIndex + 1, total)
        this.state = { ...this.state, ...next, notice: undefined }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "pageup") {
      if (total > 0) {
        const next = this.clampWindow(
          this.state.selectedIndex - this.state.maxVisibleChecks,
          total
        )
        this.state = { ...this.state, ...next, notice: undefined }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "pagedown") {
      if (total > 0) {
        const next = this.clampWindow(
          this.state.selectedIndex + this.state.maxVisibleChecks,
          total
        )
        this.state = { ...this.state, ...next, notice: undefined }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "home") {
      if (total > 0) {
        const next = this.clampWindow(0, total)
        this.state = { ...this.state, ...next, notice: undefined }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "end") {
      if (total > 0) {
        const next = this.clampWindow(total - 1, total)
        this.state = { ...this.state, ...next, notice: undefined }
        this.onChange?.()
      }
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter" || name === "space" || seq === " ") {
      this.toggleExpandSelected()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "e") {
      this.toggleExpandAll()
      return { handled: true, redraw: true }
    }

    if (name === "tab" || (!key.ctrl && !key.meta && seq === "f")) {
      const dir: 1 | -1 = name === "tab" && key.shift ? -1 : 1
      this.setFilter(cycleDoctorFilter(this.state.filter, dir))
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "1") {
      this.setFilter("all")
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && seq === "2") {
      this.setFilter("warn")
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && seq === "3") {
      this.setFilter("fail")
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "r") {
      void this.rerun()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "c") {
      const text = formatDoctorReport(this.state.report, { verbose: true })
      const ok = this.copyTextImpl(text)
      this.state = {
        ...this.state,
        notice: ok ? "Copied diagnostics report to clipboard" : "Clipboard copy unavailable"
      }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createDoctorModalDescriptor(
  options: CreateDoctorModalOptions
): {
  readonly controller: DoctorModalController
  readonly descriptor: ModalOverlayDescriptor<DoctorModalState, DoctorModalResult>
} {
  const controller = new DoctorModalController(options)
  const descriptor: ModalOverlayDescriptor<DoctorModalState, DoctorModalResult> = {
    id: "doctor-modal",
    kind: "doctor",
    title: "Doctor Diagnostics",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (cols, rows) => controller.resize(cols, rows)
  }
  return { controller, descriptor }
}

/**
 * Render the interactive `/doctor` diagnostics screen into `container`.
 */
export function renderDoctorModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: DoctorModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const { report } = state
  const borderColor =
    report.counts.fail > 0
      ? theme.feedback.error
      : report.counts.warn > 0
        ? theme.feedback.warning
        : theme.feedback.success

  container.border = true
  container.borderStyle = "single"
  container.borderColor = borderColor
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  // Header
  const runningBadge = state.isRunning ? "  (running…)" : ""
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Doctor"))} ${fg(theme.text.muted)(`· Psionic Code v${report.version}`)}  ${fg(theme.feedback.success)(`✓ ${report.counts.pass}`)}  ${fg(theme.feedback.warning)(`! ${report.counts.warn}`)}  ${fg(theme.feedback.error)(`× ${report.counts.fail}`)}${fg(theme.text.accent)(runningBadge)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Filter tabs
  const allLabel = `[1] All (${report.counts.total})`
  const warnLabel = `[2] Warn (${report.counts.warn})`
  const failLabel = `[3] Fail (${report.counts.fail})`
  container.add(
    new TextRenderable(renderer, {
      content: t`${state.filter === "all" ? bold(fg(theme.text.accent)(allLabel)) : fg(theme.text.muted)(allLabel)}   ${state.filter === "warn" ? bold(fg(theme.feedback.warning)(warnLabel)) : fg(theme.text.muted)(warnLabel)}   ${state.filter === "fail" ? bold(fg(theme.feedback.error)(failLabel)) : fg(theme.text.muted)(failLabel)}   ${fg(theme.text.subtle)(`(${report.durationMs}ms)`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  // Check list
  if (state.visibleChecks.length === 0) {
    const emptyText =
      state.filter === "all"
        ? "No diagnostic checks reported."
        : `No checks with status '${state.filter}'. Press 1 or f to view all checks.`
    container.add(
      new TextRenderable(renderer, {
        content: emptyText,
        fg: theme.text.muted,
        width: "100%",
        marginTop: 1,
        wrapMode: "word"
      })
    )
  } else {
    const slice = state.visibleChecks.slice(
      state.scrollOffset,
      state.scrollOffset + state.maxVisibleChecks
    )
    for (let i = 0; i < slice.length; i += 1) {
      const globalIdx = state.scrollOffset + i
      const check = slice[i]!
      const isSelected = globalIdx === state.selectedIndex
      const isExpanded = state.expandedIds.includes(check.id)
      const statusColor = getDoctorStatusColor(check.status, theme)
      const glyph = getDoctorStatusGlyph(check.status)
      const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const hasMore = Boolean(check.detail || check.fix)
      const caret = hasMore ? (isExpanded ? "▾ " : "▸ ") : "  "
      const confinementBadge = extractDoctorSidecarConfinementBadge(check)
      const badgeSuffix = confinementBadge ? ` [${confinementBadge}]` : ""

      container.add(
        new TextRenderable(renderer, {
          content: isSelected
            ? t`${fg(theme.text.accent)(pointer)}${bold(fg(statusColor)(glyph))} ${fg(theme.text.muted)(caret)}${bold(fg(theme.text.primary)(check.title))} ${fg(theme.text.subtle)(`[${check.category} · ${check.durationMs}ms]${badgeSuffix}`)} ${fg(theme.text.secondary)(`— ${check.summary}`)}`
            : t`${fg(theme.text.muted)(pointer)}${fg(statusColor)(glyph)} ${fg(theme.text.subtle)(caret)}${fg(theme.text.primary)(check.title)} ${fg(theme.text.subtle)(`[${check.category}]${badgeSuffix}`)} ${fg(theme.text.muted)(`— ${check.summary}`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )

      if (isExpanded) {
        if (check.detail) {
          for (const line of check.detail.split(/\r?\n/)) {
            container.add(
              new TextRenderable(renderer, {
                content: `      ${line}`,
                fg: theme.text.secondary,
                width: "100%",
                wrapMode: "word"
              })
            )
          }
        }
        if (check.fix) {
          container.add(
            new TextRenderable(renderer, {
              content: t`      ${bold(fg(theme.text.accent)("Fix: "))}${fg(theme.text.primary)(check.fix)}`,
              width: "100%",
              wrapMode: "word"
            })
          )
        }
        if (!check.detail && !check.fix) {
          container.add(
            new TextRenderable(renderer, {
              content: `      Status: ${check.status} (${check.durationMs}ms) — no additional details.`,
              fg: theme.text.subtle,
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        }
      }
    }

    if (state.visibleChecks.length > state.maxVisibleChecks) {
      const end = Math.min(state.visibleChecks.length, state.scrollOffset + state.maxVisibleChecks)
      container.add(
        new TextRenderable(renderer, {
          content: `  Showing ${state.scrollOffset + 1}–${end} of ${state.visibleChecks.length} checks`,
          fg: theme.text.subtle,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }

  // Footer
  container.add(
    new TextRenderable(renderer, {
      content: state.notice ?? formatModalActionHints(DOCTOR_MODAL_HINTS),
      fg: state.lastError
        ? theme.feedback.error
        : state.notice
          ? theme.text.accent
          : theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
