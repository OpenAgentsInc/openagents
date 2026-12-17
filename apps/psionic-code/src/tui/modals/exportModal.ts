/**
 * Layer 7 — Interactive `/export` Conversation Export Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Lets the user choose destination (`clipboard` vs `file` with editable path),
 * format (`markdown` | `jsonl` | `text`), redaction & tool-call inclusion toggles,
 * and inspect a live scrollable preview before exporting.
 */
import os from "node:os"
import path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import type { ChatMessage } from "../../chat/provider.ts"
import {
  formatConversationMarkdown,
  formatMarkdownToolArguments,
  resolveMarkdownExportsDir,
  type MarkdownSubagentSummary
} from "../../chat/transcript.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type ExportModalTabId = "options" | "preview"

export type ExportDestination = "clipboard" | "file"

export type ExportFormat = "markdown" | "jsonl" | "text"

export const EXPORT_FORMATS: ReadonlyArray<ExportFormat> = ["markdown", "jsonl", "text"] as const

export const EXPORT_DESTINATIONS: ReadonlyArray<ExportDestination> = [
  "clipboard",
  "file"
] as const

export type ExportFieldId = "destination" | "format" | "filePath" | "redact" | "includeTools"

export interface ExportConversationInput {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly format: ExportFormat
  readonly redactSecrets: boolean
  readonly includeToolCalls: boolean
  readonly exportedAt?: string | undefined
  readonly startedAt?: string | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly subagents?: ReadonlyArray<MarkdownSubagentSummary> | undefined
}

export interface ExportModalState {
  readonly activeTabId: ExportModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<ExportModalTabId>>
  readonly sessionId: string
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly startedAt?: string | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly subagents?: ReadonlyArray<MarkdownSubagentSummary> | undefined
  readonly destination: ExportDestination
  readonly format: ExportFormat
  readonly filePath: string
  readonly customPathEdited: boolean
  readonly editingFilePath: boolean
  readonly redactSecrets: boolean
  readonly includeToolCalls: boolean
  readonly selectedFieldIndex: number
  readonly previewContent: string
  readonly previewScrollOffset: number
  readonly previewViewportLines: number
  readonly notice?: string | undefined
}

export interface ExportModalResult {
  readonly action: "cancel" | "export"
  readonly destination?: ExportDestination | undefined
  readonly format?: ExportFormat | undefined
  readonly filePath?: string | undefined
  readonly redactSecrets?: boolean | undefined
  readonly includeToolCalls?: boolean | undefined
  readonly content?: string | undefined
}

export interface CreateExportModalOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly model: string
  readonly provider?: string | undefined
  readonly history: ReadonlyArray<ChatMessage>
  readonly startedAt?: string | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly subagents?: ReadonlyArray<MarkdownSubagentSummary> | undefined
  readonly initialDestination?: ExportDestination | undefined
  readonly initialFormat?: ExportFormat | undefined
  readonly initialFilePath?: string | undefined
  readonly redactSecrets?: boolean | undefined
  readonly includeToolCalls?: boolean | undefined
  readonly previewViewportLines?: number | undefined
  readonly onExport?: ((result: ExportModalResult) => void) | undefined
  readonly onClose?: ((result: ExportModalResult | undefined) => void) | undefined
}

export function getExtensionForExportFormat(format: ExportFormat): string {
  switch (format) {
    case "markdown":
      return ".md"
    case "jsonl":
      return ".jsonl"
    case "text":
      return ".txt"
  }
}

export function defaultExportFilePath(
  _cwd: string,
  sessionId: string,
  format: ExportFormat,
  homeDir: string = os.homedir()
): string {
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "session"
  return path.join(
    resolveMarkdownExportsDir(homeDir),
    `psionic-session-${safeId}${getExtensionForExportFormat(format)}`
  )
}

export function formatExportContent(input: ExportConversationInput): string {
  const sanitize = (raw: string): string =>
    input.redactSecrets ? redactAtifContent(raw) : raw
  const exportedAt = input.exportedAt ?? new Date().toISOString()

  if (input.format === "jsonl") {
    const records: Array<string> = [
      JSON.stringify({
        type: "session_meta",
        sessionId: input.sessionId,
        cwd: input.cwd,
        model: input.model,
        provider: input.provider,
        exportedAt
      })
    ]
    for (const msg of input.history) {
      if (!input.includeToolCalls && msg.role === "tool") continue
      records.push(
        JSON.stringify({
          type: "message",
          role: msg.role,
          content: sanitize(msg.content),
          ...(input.includeToolCalls && msg.toolCalls && msg.toolCalls.length > 0
            ? {
                toolCalls: msg.toolCalls.map((call) => ({
                  id: call.id,
                  name: call.name,
                  arguments: sanitize(call.arguments)
                }))
              }
            : {})
        })
      )
    }
    return `${records.join("\n")}\n`
  }

  if (input.format === "text") {
    const lines: Array<string> = [
      `Psionic Code Session: ${input.sessionId}`,
      `Workspace: ${input.cwd}`,
      `Model: ${input.model} (${input.provider})`,
      `Exported: ${exportedAt}`,
      "============================================================",
      ""
    ]
    let turn = 0
    for (const msg of input.history) {
      if (msg.role === "user") {
        turn += 1
        lines.push(`[Turn ${turn} - User]`, sanitize(msg.content), "")
      } else if (msg.role === "assistant") {
        lines.push("[Assistant]")
        if (msg.content.trim().length > 0) {
          lines.push(sanitize(msg.content))
        }
        if (input.includeToolCalls && msg.toolCalls && msg.toolCalls.length > 0) {
          for (const call of msg.toolCalls) {
            lines.push(`  Tool: ${call.name}(${formatMarkdownToolArguments(sanitize(call.arguments))})`)
          }
        }
        lines.push("")
      }
    }
    return `${lines.join("\n")}\n`
  }

  // Markdown
  const mdHistory = input.redactSecrets
    ? input.history.map((msg) => ({
        ...msg,
        content: sanitize(msg.content),
        ...(msg.reasoningContent !== undefined
          ? { reasoningContent: sanitize(msg.reasoningContent) }
          : {}),
        ...(msg.toolCalls !== undefined
          ? {
              toolCalls: msg.toolCalls.map((call) => ({
                ...call,
                arguments: sanitize(call.arguments)
              }))
            }
          : {})
      }))
    : input.history
  const mdSubagents =
    input.subagents && input.redactSecrets
      ? input.subagents.map((sub) => ({
          ...sub,
          description: sanitize(sub.description)
        }))
      : input.subagents

  return formatConversationMarkdown({
    sessionId: input.sessionId,
    cwd: input.cwd,
    model: input.model,
    provider: input.provider,
    history: mdHistory,
    exportedAt,
    startedAt: input.startedAt,
    totalInputTokens: input.totalInputTokens,
    totalOutputTokens: input.totalOutputTokens,
    includeToolCalls: input.includeToolCalls,
    subagents: mdSubagents
  })
}

const EXPORT_FIELDS_ALL: ReadonlyArray<ExportFieldId> = [
  "destination",
  "format",
  "filePath",
  "redact",
  "includeTools"
] as const

export function getVisibleExportFields(destination: ExportDestination): ReadonlyArray<ExportFieldId> {
  return destination === "file"
    ? EXPORT_FIELDS_ALL
    : EXPORT_FIELDS_ALL.filter((f) => f !== "filePath")
}

export function buildExportModalTabs(
  format: ExportFormat,
  previewLines: number
): ReadonlyArray<ModalTabSpec<ExportModalTabId>> {
  return [
    { id: "options", label: "Export Options", badge: format },
    { id: "preview", label: "Preview", badge: `${previewLines}L` }
  ]
}

export function getExportModalHints(state: ExportModalState): ReadonlyArray<ModalActionHint> {
  if (state.editingFilePath) {
    return [
      { key: "Enter", label: "confirm path", emphasized: true },
      { key: "Esc", label: "cancel edit" }
    ]
  }
  if (state.activeTabId === "preview") {
    return [
      { key: "PgUp/PgDn", label: "scroll" },
      { key: "Tab", label: "options" },
      {
        key: "Enter",
        label: state.destination === "clipboard" ? "copy to clipboard" : "save file",
        emphasized: true
      },
      { key: "Esc", label: "cancel" }
    ]
  }
  return [
    { key: "↑↓", label: "field" },
    { key: "←→/Space", label: "change" },
    { key: "Tab", label: "preview" },
    {
      key: "Enter",
      label: state.destination === "clipboard" ? "copy" : "save",
      emphasized: true
    },
    { key: "Esc", label: "cancel" }
  ]
}

export class ExportModalController {
  private state: ExportModalState
  private readonly callbacks: CreateExportModalOptions

  constructor(options: CreateExportModalOptions) {
    this.callbacks = options
    const format = options.initialFormat ?? "markdown"
    const destination = options.initialDestination ?? "file"
    const provider = options.provider ?? "psionic-local"
    const redactSecrets = options.redactSecrets ?? true
    const includeToolCalls = options.includeToolCalls ?? true
    const filePath =
      options.initialFilePath ??
      defaultExportFilePath(options.cwd, options.sessionId, format, options.homeDir)
    const previewContent = formatExportContent({
      sessionId: options.sessionId,
      cwd: options.cwd,
      model: options.model,
      provider,
      history: options.history,
      format,
      redactSecrets,
      includeToolCalls,
      startedAt: options.startedAt,
      totalInputTokens: options.totalInputTokens,
      totalOutputTokens: options.totalOutputTokens,
      subagents: options.subagents
    })
    const previewLines = previewContent.split("\n").length

    this.state = {
      activeTabId: "options",
      tabs: buildExportModalTabs(format, previewLines),
      sessionId: options.sessionId,
      cwd: options.cwd,
      homeDir: options.homeDir,
      model: options.model,
      provider,
      history: options.history,
      startedAt: options.startedAt,
      totalInputTokens: options.totalInputTokens,
      totalOutputTokens: options.totalOutputTokens,
      subagents: options.subagents,
      destination,
      format,
      filePath,
      customPathEdited: options.initialFilePath !== undefined,
      editingFilePath: false,
      redactSecrets,
      includeToolCalls,
      selectedFieldIndex: 0,
      previewContent,
      previewScrollOffset: 0,
      previewViewportLines: Math.max(5, options.previewViewportLines ?? 12)
    }
  }

  getState(): ExportModalState {
    return this.state
  }

  getFrame(): TabbedModalFrame<ExportModalTabId> {
    return {
      title: "Export Conversation",
      subtitle: `${this.state.format} → ${this.state.destination}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getExportModalHints(this.state),
      scrollOffset: this.state.previewScrollOffset
    }
  }

  private recomputePreview(): void {
    const previewContent = formatExportContent({
      sessionId: this.state.sessionId,
      cwd: this.state.cwd,
      model: this.state.model,
      provider: this.state.provider,
      history: this.state.history,
      format: this.state.format,
      redactSecrets: this.state.redactSecrets,
      includeToolCalls: this.state.includeToolCalls,
      startedAt: this.state.startedAt,
      totalInputTokens: this.state.totalInputTokens,
      totalOutputTokens: this.state.totalOutputTokens,
      subagents: this.state.subagents
    })
    const previewLines = previewContent.split("\n").length
    this.state = {
      ...this.state,
      previewContent,
      previewScrollOffset: 0,
      tabs: buildExportModalTabs(this.state.format, previewLines)
    }
  }

  private commitExport(): ModalKeyResult<ExportModalResult> {
    if (this.state.destination === "file" && this.state.filePath.trim().length === 0) {
      this.state = { ...this.state, notice: "Output file path cannot be empty." }
      return { handled: true, redraw: true }
    }
    const result: ExportModalResult = {
      action: "export",
      destination: this.state.destination,
      format: this.state.format,
      ...(this.state.destination === "file" ? { filePath: this.state.filePath.trim() } : {}),
      redactSecrets: this.state.redactSecrets,
      includeToolCalls: this.state.includeToolCalls,
      content: this.state.previewContent
    }
    this.callbacks.onExport?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ExportModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return { handled: true, close: true, result: { action: "cancel" } }
    }

    if (this.state.editingFilePath) {
      if (name === "escape" || name === "return" || name === "kpenter") {
        this.state = { ...this.state, editingFilePath: false }
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          filePath: this.state.filePath.slice(0, -1),
          customPathEdited: true
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          filePath: this.state.filePath + seq,
          customPathEdited: true
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "escape") {
      return { handled: true, close: true, result: { action: "cancel" } }
    }

    if (name === "tab") {
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, key.shift ? -1 : 1)
      this.state = { ...this.state, activeTabId: nextTab }
      return { handled: true, redraw: true }
    }

    if (this.state.activeTabId === "preview") {
      const lines = this.state.previewContent.split("\n")
      const maxScroll = Math.max(0, lines.length - this.state.previewViewportLines)
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        this.state = {
          ...this.state,
          previewScrollOffset: Math.max(0, this.state.previewScrollOffset - 1)
        }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        this.state = {
          ...this.state,
          previewScrollOffset: Math.min(maxScroll, this.state.previewScrollOffset + 1)
        }
        return { handled: true, redraw: true }
      }
      if (name === "pageup") {
        this.state = {
          ...this.state,
          previewScrollOffset: Math.max(
            0,
            this.state.previewScrollOffset - this.state.previewViewportLines
          )
        }
        return { handled: true, redraw: true }
      }
      if (name === "pagedown") {
        this.state = {
          ...this.state,
          previewScrollOffset: Math.min(
            maxScroll,
            this.state.previewScrollOffset + this.state.previewViewportLines
          )
        }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        return this.commitExport()
      }
      return { handled: true, redraw: false }
    }

    // Options tab
    const fields = getVisibleExportFields(this.state.destination)
    const field = fields[this.state.selectedFieldIndex] ?? fields[0]!

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      this.state = {
        ...this.state,
        selectedFieldIndex: (this.state.selectedFieldIndex - 1 + fields.length) % fields.length
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      this.state = {
        ...this.state,
        selectedFieldIndex: (this.state.selectedFieldIndex + 1) % fields.length
      }
      return { handled: true, redraw: true }
    }

    if (name === "left" || name === "right" || name === "space" || seq === " ") {
      const dir = name === "left" ? -1 : 1
      if (field === "destination") {
        const nextDest: ExportDestination =
          this.state.destination === "clipboard" ? "file" : "clipboard"
        const nextFields = getVisibleExportFields(nextDest)
        this.state = {
          ...this.state,
          destination: nextDest,
          selectedFieldIndex: Math.min(this.state.selectedFieldIndex, nextFields.length - 1),
          notice: undefined
        }
        return { handled: true, redraw: true }
      }
      if (field === "format") {
        const idx = EXPORT_FORMATS.indexOf(this.state.format)
        const nextFmt =
          EXPORT_FORMATS[(idx + dir + EXPORT_FORMATS.length) % EXPORT_FORMATS.length]!
        const nextPath = this.state.customPathEdited
          ? this.state.filePath
          : defaultExportFilePath(
              this.state.cwd,
              this.state.sessionId,
              nextFmt,
              this.state.homeDir
            )
        this.state = { ...this.state, format: nextFmt, filePath: nextPath }
        this.recomputePreview()
        return { handled: true, redraw: true }
      }
      if (field === "filePath") {
        this.state = { ...this.state, editingFilePath: true }
        return { handled: true, redraw: true }
      }
      if (field === "redact") {
        this.state = { ...this.state, redactSecrets: !this.state.redactSecrets }
        this.recomputePreview()
        return { handled: true, redraw: true }
      }
      if (field === "includeTools") {
        this.state = { ...this.state, includeToolCalls: !this.state.includeToolCalls }
        this.recomputePreview()
        return { handled: true, redraw: true }
      }
    }

    if (!key.ctrl && !key.meta && seq === "e" && field === "filePath") {
      this.state = { ...this.state, editingFilePath: true }
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "kpenter") {
      return this.commitExport()
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "export-modal"
  ): ModalOverlayDescriptor<ExportModalState, ExportModalResult> {
    return {
      id,
      kind: "export-modal",
      title: "Export Conversation",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createExportModalDescriptor(
  options: CreateExportModalOptions & { readonly id?: string | undefined }
): {
  readonly controller: ExportModalController
  readonly descriptor: ModalOverlayDescriptor<ExportModalState, ExportModalResult>
} {
  const controller = new ExportModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderExportModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: ExportModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.border.promptActive
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const bytes = Buffer.byteLength(state.previewContent, "utf8")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Export Conversation"))}  ${fg(theme.text.muted)(`${state.format} · ${bytes} bytes`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const tabBar = state.tabs
    .map((tab) => {
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return tab.id === state.activeTabId ? `[${label}]` : ` ${label} `
    })
    .join("  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(tabBar))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const body = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTabId === "options") {
    const fields = getVisibleExportFields(state.destination)
    for (let i = 0; i < fields.length; i += 1) {
      const f = fields[i]!
      const selected = i === state.selectedFieldIndex
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      let label = ""
      let value = ""
      switch (f) {
        case "destination":
          label = "Destination"
          value = state.destination === "clipboard" ? "Copy to clipboard" : "Save to file"
          break
        case "format":
          label = "Format"
          value =
            state.format === "markdown"
              ? "Markdown (.md)"
              : state.format === "jsonl"
                ? "JSONL (.jsonl)"
                : "Plain text (.txt)"
          break
        case "filePath":
          label = "File path"
          value = state.editingFilePath ? `${state.filePath}▌` : state.filePath
          break
        case "redact":
          label = "Redact secrets"
          value = state.redactSecrets ? "Yes (recommended)" : "No (raw)"
          break
        case "includeTools":
          label = "Include tool calls"
          value = state.includeToolCalls ? "Yes" : "No"
          break
      }
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(theme.text.secondary)(`${label}: `))}${fg(selected ? theme.text.primary : theme.text.muted)(value)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    // Compact inline preview snippet
    const snippetLines = state.previewContent.split("\n").slice(0, 4)
    body.add(
      new TextRenderable(renderer, {
        content: "── Preview snippet ──",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
    for (const line of snippetLines) {
      body.add(
        new TextRenderable(renderer, {
          content: line.length > 0 ? line : " ",
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else {
    const lines = state.previewContent.split("\n")
    const visible = lines.slice(
      state.previewScrollOffset,
      state.previewScrollOffset + state.previewViewportLines
    )
    for (const line of visible) {
      body.add(
        new TextRenderable(renderer, {
          content: line.length > 0 ? line : " ",
          fg: theme.text.secondary,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }

  container.add(body)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: theme.feedback.warning,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getExportModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
