/**
 * Interactive `/analysis` Live Analysis Mode & Golden Trace Contract Modal (`#15171`).
 *
 * Displays `ZeratulTrajectoryContractV1` (`gatesPassed/6`, Physics-Ceiling `J` score,
 * failed gate pills, 4-bucket badge, Deep Critique summary/rootCause/suspectedFiles)
 * with 1-key actions wired directly to daemon `/api/sessions/:id/analysis*` routes.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { TuiAnalysisReport } from "../daemonZeratulClient.ts"
import {
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"
import { formatPublishedGaUsd } from "../zeratulHud.ts"

export interface AnalysisModalResult {
  readonly action: "close" | "open-fix-session"
  readonly fixSessionId?: string | undefined
}

export interface AnalysisModalState {
  readonly sessionId: string
  readonly report?: TuiAnalysisReport | undefined
  readonly busyAction?: string | undefined
  readonly notice?: string | undefined
  readonly error?: string | undefined
}

export interface AnalysisModalActions {
  readonly refresh: () => Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly runCritique: (model?: string | undefined) => Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly toggleEnabled: (enabled: boolean) => Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly setModel: (model: "google/gemini-4-neon" | "google/gemini-4-carbon") => Promise<{ readonly ok: boolean; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly pinGolden: () => Promise<{ readonly ok: boolean; readonly id?: string | undefined; readonly corpusPath?: string | undefined; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly markFucked: () => Promise<{ readonly ok: boolean; readonly id?: string | undefined; readonly bucket?: string | undefined; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly createFixSession: () => Promise<{ readonly ok: boolean; readonly newSessionId?: string | undefined; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
  readonly fileIssue: () => Promise<{ readonly ok: boolean; readonly issueNumber?: number | undefined; readonly issueUrl?: string | undefined; readonly report?: TuiAnalysisReport | undefined; readonly error?: string | undefined }>
}

export interface CreateAnalysisModalOptions {
  readonly sessionId: string
  readonly initialReport?: TuiAnalysisReport | undefined
  readonly actions: AnalysisModalActions
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: AnalysisModalResult) => void) | undefined
}

const ANALYSIS_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "r", label: "run critique", emphasized: true },
  { key: "m", label: "neon/carbon" },
  { key: "t", label: "on/off" },
  { key: "p", label: "pin golden" },
  { key: "b", label: "mark fucked" },
  { key: "f", label: "fix session" },
  { key: "i", label: "file issue" },
  { key: "Esc/q", label: "close" }
]

export class AnalysisModalController {
  private state: AnalysisModalState
  private readonly actions: AnalysisModalActions
  private readonly onChange?: (() => void) | undefined
  private readonly onClose?: ((result: AnalysisModalResult) => void) | undefined

  constructor(options: CreateAnalysisModalOptions) {
    this.state = {
      sessionId: options.sessionId,
      report: options.initialReport
    }
    this.actions = options.actions
    this.onChange = options.onChange
    this.onClose = options.onClose
  }

  getState(): AnalysisModalState {
    return this.state
  }

  applyExternalReport(report: TuiAnalysisReport): void {
    this.state = {
      ...this.state,
      report,
      ...(report.critiqueStatus !== "running" && this.state.busyAction === "Running deep critique…"
        ? { busyAction: undefined }
        : {})
    }
    this.onChange?.()
  }

  private async runAction(
    label: string,
    fn: () => Promise<void>
  ): Promise<void> {
    if (this.state.busyAction) return
    this.state = {
      ...this.state,
      busyAction: label,
      error: undefined,
      notice: label
    }
    this.onChange?.()
    try {
      await fn()
    } catch (err) {
      this.state = {
        ...this.state,
        busyAction: undefined,
        error: err instanceof Error ? err.message : String(err),
        notice: undefined
      }
      this.onChange?.()
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<AnalysisModalResult> {
    const seq = (key.sequence ?? "").toLowerCase()
    if (key.name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
      const result: AnalysisModalResult = { action: "close" }
      this.onClose?.(result)
      return { handled: true, close: true, result }
    }

    if (key.ctrl || key.meta) return { handled: true, redraw: false }

    if (seq === "r") {
      void this.runAction("Running deep critique…", async () => {
        const res = await this.actions.runCritique(this.state.report?.critiqueModel)
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? { notice: "Deep critique updated.", error: undefined }
            : { error: res.error ?? "Deep critique failed.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    if (seq === "m") {
      const nextModel =
        this.state.report?.critiqueModel.includes("carbon")
          ? "google/gemini-4-neon"
          : "google/gemini-4-carbon"
      const shortLabel = nextModel.includes("carbon") ? "Carbon" : "Neon"
      void this.runAction(`Switching critique model to ${shortLabel}…`, async () => {
        const res = await this.actions.setModel(nextModel)
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? { notice: `Critique model set to Gemini 4 ${shortLabel}.`, error: undefined }
            : { error: res.error ?? "Failed to switch critique model.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    if (seq === "t") {
      const nextEnabled = !(this.state.report?.config.enabled ?? false)
      void this.runAction(`${nextEnabled ? "Enabling" : "Disabling"} Analysis Mode…`, async () => {
        const res = await this.actions.toggleEnabled(nextEnabled)
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? { notice: `Analysis Mode ${nextEnabled ? "enabled" : "disabled"}.`, error: undefined }
            : { error: res.error ?? "Failed to toggle Analysis Mode.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    if (seq === "p") {
      void this.runAction("Pinning Golden Trace…", async () => {
        const res = await this.actions.pinGolden()
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? {
                notice: `★ Pinned Golden Trace${res.id ? ` (${res.id})` : ""}${res.corpusPath ? ` → ${res.corpusPath}` : ""}`,
                error: undefined
              }
            : { error: res.error ?? "Pin Golden failed.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    if (seq === "b") {
      void this.runAction("Marking Fucked Run & classifying bucket…", async () => {
        const res = await this.actions.markFucked()
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? {
                notice: `👎 Recorded Fucked Run${res.id ? ` (${res.id})` : ""}${res.bucket ? ` · bucket=${res.bucket}` : ""}`,
                error: undefined
              }
            : { error: res.error ?? "Mark Fucked failed.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    if (seq === "f") {
      void this.runAction("Spawning isolated fix session…", async () => {
        const res = await this.actions.createFixSession()
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? {
                notice: `Created fix session: ${res.newSessionId ?? "ready"}`,
                error: undefined
              }
            : { error: res.error ?? "Failed to create fix session.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    if (seq === "i") {
      void this.runAction("Filing redacted GitHub issue…", async () => {
        const res = await this.actions.fileIssue()
        this.state = {
          ...this.state,
          busyAction: undefined,
          ...(res.report ? { report: res.report } : {}),
          ...(res.ok
            ? {
                notice: `Filed issue ${res.issueNumber ? `#${res.issueNumber}` : ""}${res.issueUrl ? ` · ${res.issueUrl}` : ""}`.trim(),
                error: undefined
              }
            : { error: res.error ?? "Failed to file GitHub issue.", notice: undefined })
        }
        this.onChange?.()
      })
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createAnalysisModalDescriptor(
  options: CreateAnalysisModalOptions
): {
  readonly controller: AnalysisModalController
  readonly descriptor: ModalOverlayDescriptor<AnalysisModalState, AnalysisModalResult>
} {
  const controller = new AnalysisModalController(options)
  const descriptor: ModalOverlayDescriptor<AnalysisModalState, AnalysisModalResult> = {
    id: "analysis-modal",
    kind: "analysis",
    title: "Zeratul Analysis & Golden Trace Contract",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key)
  }
  return { controller, descriptor }
}

export function renderAnalysisModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: AnalysisModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const report = state.report
  const severity = report?.severity ?? "ok"
  const borderColor =
    severity === "critical"
      ? theme.feedback.error
      : severity === "warn"
        ? theme.feedback.warning
        : theme.text.accent

  container.border = true
  container.borderStyle = "single"
  container.borderColor = borderColor
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const modelBadge = report?.critiqueModel.includes("carbon") ? "Carbon" : "Neon"
  const onOffBadge = report?.config.enabled ? "ON" : "OFF"
  const scoreJ = report?.contract?.scoreJ ?? report?.score ?? 100
  const gatesText = report?.contract
    ? ` · Gates ${report.contract.gatesPassed}/${report.contract.gatesTotal}`
    : ""
  const bucketText = report?.bucket ? ` · Bucket [${report.bucket}]` : ""

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("Analysis"))} ${fg(theme.text.muted)(`· ${onOffBadge} · ${modelBadge} · Turn ${report?.turnNumber ?? 0}`)}  ${bold(fg(borderColor)(`J=${Math.round(scoreJ)}/100${gatesText}`))}${fg(theme.feedback.warning)(bucketText)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (!report) {
    container.add(
      new TextRenderable(renderer, {
        content: "No analysis report yet for this session. Run a turn or press [r] to run deep critique.",
        fg: theme.text.muted,
        width: "100%",
        marginTop: 1,
        wrapMode: "word"
      })
    )
  } else {
    // 6-gate strip when ZeratulTrajectoryContractV1 is present
    if (report.contract && report.contract.gates.length > 0) {
      const pills = report.contract.gates
        .map((g) => `${g.passed ? "✓" : "×"} ${g.id}`)
        .join("  ")
      container.add(
        new TextRenderable(renderer, {
          content: pills,
          fg: report.contract.failedGates.length > 0 ? theme.feedback.warning : theme.feedback.success,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (report.contract && report.contract.failedGates.length > 0) {
      container.add(
        new TextRenderable(renderer, {
          content: `Failed gates: ${report.contract.failedGates.join(", ")}`,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    }

    const m = report.metrics
    container.add(
      new TextRenderable(renderer, {
        content: `Model: ${m.model || "n/a"} · TTFT ${Math.round(m.ttftMs)}ms · Total ${Math.round(m.totalMs)}ms · Cache ${Math.round(m.cacheHitPct)}% · Rounds ${m.rounds} · Tools ${m.toolCalls} (${m.toolErrors} err, ${m.duplicateToolCalls} dup) · Zone ${m.actionZone} · GA ${formatPublishedGaUsd(m.gaCostUsd)}`,
        fg: theme.text.secondary,
        width: "100%",
        wrapMode: "word"
      })
    )

    if (report.findings.length > 0) {
      container.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)("Findings:"))}`,
          width: "100%",
          height: 1,
          marginTop: 1
        })
      )
      for (const f of report.findings.slice(0, 4)) {
        const fColor = f.severity === "critical" ? theme.feedback.error : theme.feedback.warning
        container.add(
          new TextRenderable(renderer, {
            content: t`  ${fg(fColor)(`[${f.severity}]`)} ${fg(theme.text.primary)(f.title)} ${fg(theme.text.muted)(`— ${f.detail}`)}`,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    }

    container.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.primary)(`Deep Critique (${modelBadge}):`))} ${fg(
          report.critiqueStatus === "ready"
            ? theme.feedback.success
            : report.critiqueStatus === "error"
              ? theme.feedback.error
              : theme.text.accent
        )(report.critiqueStatus)}${report.critique ? fg(theme.text.muted)(` · ${formatPublishedGaUsd(report.critique.gaCostUsd)} GA`) : ""}`,
        width: "100%",
        height: 1,
        marginTop: 1,
        truncate: true
      })
    )

    if (report.critiqueError) {
      container.add(
        new TextRenderable(renderer, {
          content: `  Error: ${report.critiqueError}`,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    }

    if (report.critique) {
      if (report.critique.summary) {
        container.add(
          new TextRenderable(renderer, {
            content: `  Summary: ${report.critique.summary}`,
            fg: theme.text.primary,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
      if (report.critique.rootCause) {
        container.add(
          new TextRenderable(renderer, {
            content: `  Root cause: ${report.critique.rootCause}`,
            fg: theme.text.secondary,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
      if (report.critique.suspectedFiles.length > 0) {
        container.add(
          new TextRenderable(renderer, {
            content: `  Suspected files: ${report.critique.suspectedFiles.join(", ")}`,
            fg: theme.text.muted,
            width: "100%",
            wrapMode: "word"
          })
        )
      }
    }

    if (report.pinnedGoldenId || report.fuckedRunId || report.lastFixSessionId || report.lastIssueUrl) {
      const receipts: Array<string> = []
      if (report.pinnedGoldenId) receipts.push(`★ Golden=${report.pinnedGoldenId}`)
      if (report.fuckedRunId) receipts.push(`👎 Fucked=${report.fuckedRunId}`)
      if (report.lastFixSessionId) receipts.push(`Fix=${report.lastFixSessionId}`)
      if (report.lastIssueUrl) receipts.push(`Issue=${report.lastIssueUrl}`)
      container.add(
        new TextRenderable(renderer, {
          content: receipts.join(" · "),
          fg: theme.text.accent,
          width: "100%",
          marginTop: 1,
          wrapMode: "word"
        })
      )
    }
  }

  const footerText = state.error ?? state.notice ?? formatModalActionHints(ANALYSIS_MODAL_HINTS)
  const footerColor = state.error
    ? theme.feedback.error
    : state.notice
      ? theme.text.accent
      : theme.text.muted

  container.add(
    new TextRenderable(renderer, {
      content: footerText,
      fg: footerColor,
      width: "100%",
      height: 1,
      marginTop: 1,
      truncate: true
    })
  )
}
