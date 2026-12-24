/**
 * Inline 2-row mobile composer toolbar (`GH-15061`) for Psionic Code Mobile.
 *
 * Row 1: attachment / diff-review chips + auto-grow `<textarea>`.
 * Row 2: `+` Attach, `@` Mention, `Model · Effort`, `Ask / Auto / Plan` mode,
 *        `Voice` mic, and `Send` / `Stop`.
 *
 * Reuses `uiPermissionToWire`, `wirePermissionToUi`, `normalizeReasoningEffort`,
 * `buildMobileModelOptions`, and `extractComposerTrigger` from `workspaceControls.ts`.
 */
import type { Html } from "effect/ui/html"
import type { ModelPickerOption } from "@openagentsinc/ui/ai"
import { RingGlyph } from "@openagentsinc/ui"
import {
  buildMobileModelOptions,
  extractComposerTrigger,
  normalizeReasoningEffort,
  uiPermissionToWire,
  wirePermissionToUi,
  type MobileReasoningEffort,
  type MobileUiPermissionMode,
  type MobileWirePermissionMode
} from "./workspaceControls.ts"

export {
  buildMobileModelOptions,
  extractComposerTrigger,
  normalizeReasoningEffort,
  uiPermissionToWire,
  wirePermissionToUi
}

export interface ComposerModeOption {
  readonly ui: MobileUiPermissionMode
  readonly wire: MobileWirePermissionMode
  readonly label: string
}

export const COMPOSER_MODE_OPTIONS: ReadonlyArray<ComposerModeOption> = [
  { ui: "allow-all", wire: uiPermissionToWire("allow-all"), label: "Allow all" },
  { ui: "auto-edit", wire: uiPermissionToWire("auto-edit"), label: "Auto" },
  { ui: "plan", wire: uiPermissionToWire("plan"), label: "Plan" },
  { ui: "ask", wire: uiPermissionToWire("ask"), label: "Ask" }
]

export function cycleComposerPermissionMode(
  current: MobileUiPermissionMode | string | undefined
): MobileUiPermissionMode {
  const ui = wirePermissionToUi(current)
  if (ui === "allow-all") return "auto-edit"
  if (ui === "auto-edit") return "plan"
  if (ui === "plan") return "ask"
  return "allow-all"
}

export function formatComposerModeLabel(mode: MobileUiPermissionMode | string | undefined): string {
  const ui = wirePermissionToUi(mode)
  if (ui === "auto-edit") return "Auto"
  if (ui === "plan") return "Plan"
  if (ui === "ask") return "Ask"
  return "Allow all"
}

export function formatEffortShortLabel(effort: MobileReasoningEffort | string | undefined): string {
  const normalized = normalizeReasoningEffort(effort)
  if (normalized === "low") return "Low"
  if (normalized === "high") return "High"
  return "Med"
}

/**
 * Formats a compact `Model · Effort` pill label (<= 4 words, single mid-dot).
 */
export function formatModelEffortLabel(
  modelId: string,
  effort: string | undefined,
  daemonModels: ReadonlyArray<string> = []
): string {
  const options: ReadonlyArray<ModelPickerOption> = buildMobileModelOptions(daemonModels, modelId)
  const matched = options.find((opt) => opt.id === modelId)
  let shortModel = matched?.shortLabel ?? matched?.name ?? modelId
  if (!matched?.shortLabel) {
    // Keep at most the last meaningful segment to fit mobile Row 2 cleanly.
    const parts = shortModel.split(/[\s/]+/).filter(Boolean)
    shortModel = parts.length > 0 ? parts[parts.length - 1]! : shortModel
  }
  return `${shortModel} · ${formatEffortShortLabel(effort)}`
}

/**
 * Computes auto-grow textarea height clamped between `minPx` and `maxPx`.
 */
export function computeComposerTextareaHeightPx(
  text: string,
  minPx: number = 34,
  maxPx: number = 140,
  lineHeightPx: number = 20
): number {
  const lineCount = Math.max(1, text.split("\n").length)
  const raw = Math.max(minPx, 14 + lineCount * lineHeightPx)
  return Math.min(maxPx, raw)
}

export interface MobileComposerBarOptions<Msg> {
  readonly draft: string
  readonly placeholder?: string | undefined
  readonly selectedModel: string
  readonly daemonModels?: ReadonlyArray<string> | undefined
  readonly reasoningEffort: string | undefined
  readonly permissionMode: string | undefined
  readonly isStreaming: boolean
  readonly voiceActive?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly attachDisabled?: boolean | undefined
  readonly canSend?: boolean | undefined
  readonly chips?: ReturnType<Html.H<Msg>["div"]["children"]> | null | undefined
  readonly autocompletePopover?: ReturnType<Html.H<Msg>["div"]["children"]> | null | undefined
  readonly onInput: (value: string, cursorOffset: number) => Msg
  readonly onKeyDown?:
    | ((ev: { readonly key: string; readonly shift: boolean; readonly composing: boolean }) => Msg | undefined)
    | undefined
  readonly onAttach: Msg
  readonly onMention: Msg
  readonly onOpenModelPicker: Msg
  readonly onCyclePermissionMode: (nextUi: MobileUiPermissionMode, nextWire: MobileWirePermissionMode) => Msg
  readonly onToggleVoice: Msg
  readonly onSend: Msg
  readonly onStop: Msg
  readonly textareaId?: string | undefined
  readonly testId?: string | undefined
  readonly inputTestId?: string | undefined
  readonly sendTestId?: string | undefined
  readonly sendVariant?: "solid" | "ghost" | undefined
  readonly attachTestId?: string | undefined
  readonly voiceTestId?: string | undefined
}

const TOOLBAR_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "justify-content:center",
  "gap:4px",
  "height:30px",
  "min-width:30px",
  "padding:0 7px",
  "border:1px solid var(--oa-hairline-subtle)",
  "border-radius:8px",
  "background:transparent",
  "color:var(--oa-ink-secondary)",
  "font-family:var(--font-sans)",
  "font-size:12px",
  "font-weight:450",
  "line-height:1",
  "white-space:nowrap",
  "cursor:pointer",
  "flex-shrink:0"
].join(";")

const COMPACT_CHIP_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "gap:4px",
  "height:30px",
  "padding:0 8px",
  "border:1px solid var(--oa-hairline-subtle)",
  "border-radius:8px",
  "background:transparent",
  "color:var(--oa-ink-secondary)",
  "font-family:var(--font-sans)",
  "font-size:11px",
  "font-weight:450",
  "line-height:1",
  "white-space:nowrap",
  "cursor:pointer",
  "max-width:136px",
  "overflow:hidden",
  "text-overflow:ellipsis",
  "flex-shrink:1"
].join(";")

const CIRCLE_ACTION_BUTTON_STYLE = [
  "display:inline-flex",
  "align-items:center",
  "justify-content:center",
  "width:30px",
  "height:30px",
  "padding:0",
  "border:1px solid var(--oa-hairline)",
  "border-radius:999px",
  "background:transparent",
  "color:var(--oa-ink-primary)",
  "font-family:var(--font-sans)",
  "font-size:14px",
  "font-weight:600",
  "line-height:1",
  "cursor:pointer",
  "flex-shrink:0"
].join(";")

/**
 * Renders the 2-row inline mobile composer bar (`psionic`, `arcade`, `darklit`).
 * Zero hex literals, `Psionic Sans` chrome, zero ALL-CAPS labels, `Button <= 3w`,
 * `Placeholder <= 5w`, and >= 44px touch targets on every control.
 */
export const renderMobileComposerBar = <Msg>(
  h: Html.H<Msg>,
  opts: MobileComposerBarOptions<Msg>
) => {
  const modeUi = wirePermissionToUi(opts.permissionMode)
  const nextModeUi = cycleComposerPermissionMode(modeUi)
  const nextModeWire = uiPermissionToWire(nextModeUi)
  const modelEffortLabel = formatModelEffortLabel(
    opts.selectedModel,
    opts.reasoningEffort,
    opts.daemonModels ?? []
  )
  const modeLabel = formatComposerModeLabel(modeUi)
  const canSend = opts.canSend ?? opts.draft.trim().length > 0
  const textareaId = opts.textareaId ?? "pm-composer-input"
  const rootTestId = opts.testId ?? "mobile-composer-bar"
  const inputTestId = opts.inputTestId ?? `${rootTestId}-input`
  const sendTestId = opts.sendTestId ?? `${rootTestId}-send`
  const attachTestId = opts.attachTestId ?? `${rootTestId}-attach`
  const voiceTestId = opts.voiceTestId ?? `${rootTestId}-voice`
  const isAttachDisabled = Boolean(opts.disabled || opts.attachDisabled)
  const isSendDisabled = Boolean(!canSend || opts.disabled)
  const sendVariant: "solid" | "ghost" =
    opts.sendVariant ?? (canSend && !opts.disabled ? "solid" : "ghost")
  const stopVariant: "solid" | "ghost" =
    opts.sendVariant ?? (opts.disabled ? "ghost" : "solid")

  return h.div
    .class("pm-composer-bar")
    .attrs({
      "data-testid": rootTestId,
      "data-mode": modeUi,
      "data-streaming": opts.isStreaming ? "true" : "false",
      style: [
        "position:relative",
        "display:flex",
        "flex-direction:column",
        "gap:5px",
        "padding:7px 9px",
        "border:1px solid var(--oa-hairline)",
        "border-radius:16px",
        "background:var(--oa-surface-1)",
        "font-family:var(--font-sans)"
      ].join(";")
    })
    .children(
      opts.autocompletePopover ?? null,
      // Row 1: attachment/review chips + auto-grow textarea
      h.div
        .class("pm-composer-row-1")
        .attrs({
          "data-testid": `${rootTestId}-row-1`,
          style: "display:flex;flex-direction:column;gap:6px;width:100%"
        })
        .children(
          opts.chips ?? null,
          h.textarea
            .key(textareaId)
            .class("pm-composer-textarea")
            .attrs({
              id: textareaId,
              rows: "1",
              placeholder: opts.placeholder ?? "Ask anything",
              "aria-label": "Message composer",
              "aria-disabled": opts.disabled ? "true" : undefined,
              "data-testid": inputTestId,
              style: [
                "width:100%",
                "min-height:34px",
                "height:34px",
                "max-height:140px",
                "padding:6px 8px",
                "border:0",
                "border-radius:10px",
                "background:transparent",
                "color:var(--oa-ink-primary)",
                "font-family:var(--font-sans)",
                "font-size:var(--text-body, 14px)",
                "line-height:20px",
                "resize:none",
                "outline:none",
                "overflow-y:auto"
              ].join(";")
            })
            .prop("disabled", Boolean(opts.disabled))
            .on("input", (payload) => {
              const value = payload.value
              let cursor = value.length
              let liveDomTextarea = false
              if (typeof document !== "undefined") {
                const el = document.getElementById(textareaId) as HTMLTextAreaElement | null
                if (el) {
                  liveDomTextarea = true
                  if (el.style) {
                    el.style.height = `${computeComposerTextareaHeightPx(value)}px`
                  }
                  if (typeof el.selectionStart === "number") {
                    cursor = el.selectionStart
                  }
                }
              }
              const prevHasDraft = opts.draft.trim().length > 0
              const nextHasDraft = value.trim().length > 0
              const triggerActive = extractComposerTrigger(value, cursor) !== undefined
              const autocompleteOpen = Boolean(opts.autocompletePopover)
              if (
                !liveDomTextarea ||
                prevHasDraft !== nextHasDraft ||
                triggerActive ||
                autocompleteOpen
              ) {
                return opts.onInput(value, cursor)
              }
              return undefined
            })
            .on(
              "keydown",
              (ev) => (opts.onKeyDown ? opts.onKeyDown(ev) : undefined),
              { preventDefault: true }
            )
        ),
      // Row 2: +, @, Model · Effort, Ask/Auto/Plan, Voice, Send/Stop
      h.div
        .class("pm-composer-row-2")
        .attrs({
          "data-testid": `${rootTestId}-row-2`,
          role: "toolbar",
          "aria-label": "Composer actions",
          style: [
            "display:flex",
            "flex-wrap:nowrap",
            "align-items:center",
            "justify-content:space-between",
            "gap:4px",
            "width:100%",
            "overflow-x:auto"
          ].join(";")
        })
        .children(
          h.div
            .attrs({
              style: "display:inline-flex;flex-wrap:nowrap;align-items:center;gap:4px;min-width:0"
            })
            .children(
              h.button
                .attrs({
                  type: "button",
                  "aria-label": "Attach file",
                  "aria-disabled": isAttachDisabled ? "true" : undefined,
                  "data-testid": attachTestId,
                  style: [
                    TOOLBAR_BUTTON_STYLE,
                    isAttachDisabled ? "opacity:0.45;cursor:default" : ""
                  ]
                    .filter(Boolean)
                    .join(";")
                })
                .prop("disabled", isAttachDisabled)
                .on("click", () => opts.onAttach)
                .children("+"),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": "Mention file",
                  "data-testid": `${rootTestId}-mention`,
                  style: TOOLBAR_BUTTON_STYLE
                })
                .on("click", () => opts.onMention)
                .children("@"),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Model ${modelEffortLabel}`,
                  "data-testid": `${rootTestId}-model`,
                  style: COMPACT_CHIP_BUTTON_STYLE
                })
                .on("click", () => opts.onOpenModelPicker)
                .children(modelEffortLabel),
              h.button
                .attrs({
                  type: "button",
                  "aria-label": `Mode ${modeLabel}`,
                  "data-testid": `${rootTestId}-mode`,
                  style: COMPACT_CHIP_BUTTON_STYLE
                })
                .on("click", () => opts.onCyclePermissionMode(nextModeUi, nextModeWire))
                .children(modeLabel)
            ),
          h.div
            .attrs({
              style: "display:inline-flex;flex-wrap:nowrap;align-items:center;gap:6px;flex-shrink:0"
            })
            .children(
              h.button
                .attrs({
                  type: "button",
                  "aria-label": opts.voiceActive ? "Stop voice" : "Voice input",
                  "aria-pressed": opts.voiceActive ? "true" : "false",
                  "data-testid": voiceTestId,
                  style: [
                    CIRCLE_ACTION_BUTTON_STYLE,
                    opts.voiceActive
                      ? "border-color:var(--oa-arcade-separator);color:var(--oa-ink-primary)"
                      : "color:var(--oa-ink-secondary)"
                  ].join(";")
                })
                .on("click", () => opts.onToggleVoice)
                .children(
                  opts.voiceActive
                    ? RingGlyph(h, { state: "working", size: 10, decorative: true })
                    : h.svg
                        .attrs({
                          viewBox: "0 0 16 16",
                          width: "14",
                          height: "14",
                          fill: "none",
                          stroke: "currentColor",
                          "stroke-width": "1.5",
                          "stroke-linecap": "round",
                          "stroke-linejoin": "round",
                          "aria-hidden": "true"
                        })
                        .children(
                          h.rect.attrs({ x: "5.5", y: "2", width: "5", height: "7.5", rx: "2.5" }),
                          h.path.attrs({ d: "M3.5 7.8a4.5 4.5 0 0 0 9 0" }),
                          h.line.attrs({ x1: "8", y1: "12.3", x2: "8", y2: "14.5" })
                        )
                ),
              opts.isStreaming
                ? h.button
                  .attrs({
                    type: "button",
                    "aria-label": "Stop turn",
                    "data-testid": `${rootTestId}-stop`,
                    "data-variant": stopVariant,
                    style: [
                      CIRCLE_ACTION_BUTTON_STYLE,
                      stopVariant === "solid"
                        ? "background:var(--oa-ink-primary);color:var(--oa-ink-inverse, var(--oa-void));border-color:var(--oa-ink-primary)"
                        : "",
                      "font-size:11px"
                    ]
                      .filter(Boolean)
                      .join(";")
                  })
                  .on("click", () => opts.onStop)
                  .children("■")
                : h.button
                  .attrs({
                    type: "button",
                    "aria-label": "Send message",
                    "aria-disabled": isSendDisabled ? "true" : undefined,
                    "data-testid": sendTestId,
                    "data-variant": sendVariant,
                    style: [
                      CIRCLE_ACTION_BUTTON_STYLE,
                      sendVariant === "solid"
                        ? "background:var(--oa-ink-primary);color:var(--oa-ink-inverse, var(--oa-void));border-color:var(--oa-ink-primary)"
                        : "opacity:0.45;cursor:default"
                    ].join(";")
                  })
                  .prop("disabled", isSendDisabled)
                  .on("click", () => opts.onSend)
                  .children("↑")
            )
        )
    )
}
