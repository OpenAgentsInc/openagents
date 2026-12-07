import { uiFetch } from "./dom/httpTransport.ts"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import type { PtyTerminalInfo, PtyTerminalListResponse } from "@openagentsinc/shared/pty-protocol.ts"
import { Alert } from "./Alert.ts"
import { Button } from "./Button.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Icon } from "./Icon.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { TerminalMount } from "./TerminalMount.ts"

const TerminalSummarySchema = Schema.Struct({
  terminalId: Schema.String,
  label: Schema.String,
  cwd: Schema.String,
  status: Schema.Literals(["running", "exited"]),
  exitCode: Schema.NullOr(Schema.Number),
  splitParentId: Schema.optional(Schema.String)
})
type TerminalSummary = typeof TerminalSummarySchema.Type

export const TerminalSplitDirection = Schema.Literals(["none", "horizontal", "vertical"])
export type TerminalSplitDirection = typeof TerminalSplitDirection.Type

export const TerminalWorkspaceProps = Schema.Struct({
  sessionId: Schema.String,
  dockMode: Schema.optional(Schema.Literals(["inspector", "drawer"])),
  /** False where the host has no bottom drawer to move the terminal to. Default true. */
  dockToggle: Schema.optional(Schema.Boolean),
  apiBaseUrl: Schema.optional(Schema.String)
})
export type TerminalWorkspaceProps = typeof TerminalWorkspaceProps.Type

export const TerminalSelectionSchema = Schema.Struct({
  terminalId: Schema.String,
  terminalLabel: Schema.String,
  text: Schema.String,
  lineStart: Schema.Number,
  lineEnd: Schema.Number
})

export const TerminalWorkspaceModel = Schema.Struct({
  loading: Schema.Boolean,
  creating: Schema.Boolean,
  terminals: Schema.Array(TerminalSummarySchema),
  activeTerminalId: Schema.NullOr(Schema.String),
  splitTerminalId: Schema.NullOr(Schema.String),
  splitDirection: TerminalSplitDirection,
  error: Schema.NullOr(Schema.String),
  errorCode: Schema.NullOr(Schema.String),
  selection: Schema.NullOr(TerminalSelectionSchema)
})
export type TerminalWorkspaceModel = typeof TerminalWorkspaceModel.Type

export const TerminalWorkspaceMessage = UiSchema.TaggedEnum({
  LoadedTerminals: {
    terminals: Schema.Array(TerminalSummarySchema),
    error: Schema.NullOr(Schema.String),
    errorCode: Schema.NullOr(Schema.String)
  },
  CreatedTerminal: {
    terminal: Schema.NullOr(TerminalSummarySchema),
    asSplit: TerminalSplitDirection,
    error: Schema.NullOr(Schema.String),
    errorCode: Schema.NullOr(Schema.String)
  },
  ClosedTerminal: { terminalId: Schema.String },
  ClickedNewTerminal: {},
  ClickedSplitHorizontal: {},
  ClickedSplitVertical: {},
  ClickedClearTerminal: {},
  ClickedCloseTerminal: { terminalId: Schema.String },
  SelectedTerminal: { terminalId: Schema.String },
  ClickedRetry: {},
  ClickedToggleDock: {},
  ClickedSendSelection: {},
  UpdatedSelection: {
    terminalId: Schema.String,
    terminalLabel: Schema.String,
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  OpenedFileLink: { path: Schema.String },
  NotifiedExited: { terminalId: Schema.String, exitCode: Schema.NullOr(Schema.Number) },
  NotifiedError: { terminalId: Schema.String, message: Schema.String }
})
export type TerminalWorkspaceMessage = typeof TerminalWorkspaceMessage.Type

export const TerminalWorkspaceEvents = UiSchema.TaggedEnum({
  SentSelectionToComposer: {
    terminalId: Schema.String,
    terminalLabel: Schema.String,
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  RequestedOpenFile: { path: Schema.String },
  RequestedToggleDock: {}
})
export type TerminalWorkspaceEvents = typeof TerminalWorkspaceEvents.Type

const toSummary = (info: PtyTerminalInfo): TerminalSummary => ({
  terminalId: info.terminalId,
  label: info.label,
  cwd: info.cwd,
  status: info.status,
  exitCode: info.exitCode,
  ...(info.splitParentId ? { splitParentId: info.splitParentId } : {})
})

const parseApiError = async (res: Response, fallback: string): Promise<{ message: string; code: string }> => {
  const text = await res.text().catch(() => "")
  if (text.trim().length > 0) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown; code?: unknown }
      return {
        message: typeof parsed.error === "string" && parsed.error.length > 0 ? parsed.error : fallback,
        code: typeof parsed.code === "string" ? parsed.code : "upstream_error"
      }
    } catch {
      return { message: text.slice(0, 200), code: "upstream_error" }
    }
  }
  return { message: `${fallback} (${res.status})`, code: "upstream_error" }
}

const FetchSessionTerminals = Command.make(
  "terminal/FetchSessionTerminals",
  { args: { sessionId: Schema.String, apiBaseUrl: Schema.String }, mode: "switch" },
  ({ sessionId, apiBaseUrl }) =>
    Effect.promise(async () => {
      if (typeof fetch !== "function" || sessionId.trim().length === 0) {
        return TerminalWorkspaceMessage.LoadedTerminals({
          terminals: [],
          error: null,
          errorCode: null
        })
      }
      const base = apiBaseUrl.replace(/\/+$/, "")
      try {
        const res = await uiFetch(
          `${base}/api/terminal/sessions?sessionId=${encodeURIComponent(sessionId)}`,
          { credentials: "same-origin", headers: { accept: "application/json" } }
        )
        if (!res.ok) {
          const err = await parseApiError(res, "Unable to list terminal sessions")
          return TerminalWorkspaceMessage.LoadedTerminals({
            terminals: [],
            error: err.message,
            errorCode: err.code
          })
        }
        const data = (await res.json()) as PtyTerminalListResponse
        const list = (data.terminals ?? []).map(toSummary)
        if (list.length > 0) {
          return TerminalWorkspaceMessage.LoadedTerminals({
            terminals: list,
            error: null,
            errorCode: null
          })
        }
        // Auto-spawn the first interactive shell when opening the terminal tab/drawer
        const createRes = await uiFetch(`${base}/api/terminal/sessions`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ sessionId, cols: 80, rows: 24 })
        })
        if (!createRes.ok) {
          const err = await parseApiError(createRes, "Unable to start interactive shell")
          return TerminalWorkspaceMessage.LoadedTerminals({
            terminals: [],
            error: err.message,
            errorCode: err.code
          })
        }
        const created = (await createRes.json()) as { terminal: PtyTerminalInfo }
        return TerminalWorkspaceMessage.LoadedTerminals({
          terminals: [toSummary(created.terminal)],
          error: null,
          errorCode: null
        })
      } catch (err) {
        return TerminalWorkspaceMessage.LoadedTerminals({
          terminals: [],
          error: err instanceof Error ? err.message : "Failed to connect to terminal host",
          errorCode: "upstream_error"
        })
      }
    })
)

const CreateSessionTerminal = Command.make(
  "terminal/CreateSessionTerminal",
  {
    args: {
      sessionId: Schema.String,
      apiBaseUrl: Schema.String,
      asSplit: TerminalSplitDirection,
      splitParentId: Schema.optional(Schema.String)
    },
    mode: "queue"
  },
  ({ sessionId, apiBaseUrl, asSplit, splitParentId }) =>
    Effect.promise(async () => {
      const base = apiBaseUrl.replace(/\/+$/, "")
      try {
        const res = await uiFetch(`${base}/api/terminal/sessions`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            sessionId,
            cols: 80,
            rows: 24,
            ...(splitParentId ? { splitParentId } : {})
          })
        })
        if (!res.ok) {
          const err = await parseApiError(res, "Unable to open terminal")
          return TerminalWorkspaceMessage.CreatedTerminal({
            terminal: null,
            asSplit,
            error: err.message,
            errorCode: err.code
          })
        }
        const created = (await res.json()) as { terminal: PtyTerminalInfo }
        return TerminalWorkspaceMessage.CreatedTerminal({
          terminal: toSummary(created.terminal),
          asSplit,
          error: null,
          errorCode: null
        })
      } catch (err) {
        return TerminalWorkspaceMessage.CreatedTerminal({
          terminal: null,
          asSplit,
          error: err instanceof Error ? err.message : "Failed to open terminal",
          errorCode: "upstream_error"
        })
      }
    })
)

const ClearSessionTerminal = Command.make(
  "terminal/ClearSessionTerminal",
  { args: { sessionId: Schema.String, terminalId: Schema.String, apiBaseUrl: Schema.String }, mode: "queue" },
  ({ sessionId, terminalId, apiBaseUrl }) =>
    Effect.promise(async () => {
      const base = apiBaseUrl.replace(/\/+$/, "")
      await uiFetch(`${base}/api/terminal/sessions/${encodeURIComponent(terminalId)}/clear`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId })
      }).catch(() => undefined)
      return Component.noop
    })
)

const CloseSessionTerminal = Command.make(
  "terminal/CloseSessionTerminal",
  { args: { sessionId: Schema.String, terminalId: Schema.String, apiBaseUrl: Schema.String }, mode: "queue" },
  ({ sessionId, terminalId, apiBaseUrl }) =>
    Effect.promise(async () => {
      const base = apiBaseUrl.replace(/\/+$/, "")
      await uiFetch(
        `${base}/api/terminal/sessions/${encodeURIComponent(terminalId)}?sessionId=${encodeURIComponent(sessionId)}`,
        { method: "DELETE", credentials: "same-origin" }
      ).catch(() => undefined)
      return TerminalWorkspaceMessage.ClosedTerminal({ terminalId })
    })
)

/**
 * Multi-pane interactive terminal workspace (`libghostty-vt` WASM via `TerminalMount`).
 * Supports multiple shell tabs, horizontal & vertical splits, clickable file/URL links,
 * and "Send selection to composer" creating a ContextChip.
 */
export const TerminalWorkspace = Html.component({
  name: "TerminalWorkspace",
  props: TerminalWorkspaceProps,
  model: TerminalWorkspaceModel,
  message: TerminalWorkspaceMessage,
  events: TerminalWorkspaceEvents,
  restore: false
}).make({
  init: ($) => {
    const sid = $.props.sessionId.trim()
    const base = $.props.apiBaseUrl ?? ""
    const baseModel = {
      loading: sid.length > 0,
      creating: false,
      terminals: [] as Array<TerminalSummary>,
      activeTerminalId: null as string | null,
      splitTerminalId: null as string | null,
      splitDirection: "none" as TerminalSplitDirection,
      error: null as string | null,
      errorCode: null as string | null,
      selection: null
    }
    return sid.length > 0
      ? $.set(baseModel).run(FetchSessionTerminals.make({ sessionId: sid, apiBaseUrl: base }))
      : baseModel
  },
  update: {
    LoadedTerminals: ($, { terminals, error, errorCode }) => {
      const currentActive = $.model.activeTerminalId
      const hasCurrent = currentActive !== null && terminals.some((t) => t.terminalId === currentActive)
      return $.evolve({
        loading: false,
        terminals: [...terminals],
        activeTerminalId: hasCurrent ? currentActive : terminals[0]?.terminalId ?? null,
        error,
        errorCode
      })
    },
    CreatedTerminal: ($, { terminal, asSplit, error, errorCode }) => {
      if (!terminal) {
        return $.evolve({ creating: false, error, errorCode })
      }
      const exists = $.model.terminals.some((t) => t.terminalId === terminal.terminalId)
      const nextTerminals = exists ? [...$.model.terminals] : [...$.model.terminals, terminal]
      if (asSplit !== "none" && $.model.activeTerminalId !== null) {
        return $.evolve({
          creating: false,
          terminals: nextTerminals,
          splitTerminalId: terminal.terminalId,
          splitDirection: asSplit,
          error: null,
          errorCode: null
        })
      }
      return $.evolve({
        creating: false,
        terminals: nextTerminals,
        activeTerminalId: terminal.terminalId,
        error: null,
        errorCode: null
      })
    },
    ClosedTerminal: ($, { terminalId }) => {
      const remaining = $.model.terminals.filter((t) => t.terminalId !== terminalId)
      const nextSplitId = $.model.splitTerminalId === terminalId ? null : $.model.splitTerminalId
      const nextSplitDir: TerminalSplitDirection = nextSplitId ? $.model.splitDirection : "none"
      const nextActive =
        $.model.activeTerminalId === terminalId
          ? (nextSplitId ?? remaining[0]?.terminalId ?? null)
          : $.model.activeTerminalId
      return $.evolve({
        terminals: remaining,
        activeTerminalId: nextActive,
        splitTerminalId: nextSplitId === nextActive ? null : nextSplitId,
        splitDirection: nextSplitId === nextActive ? "none" : nextSplitDir,
        selection: $.model.selection?.terminalId === terminalId ? null : $.model.selection
      })
    },
    ClickedNewTerminal: ($) => {
      const sid = $.props.sessionId.trim()
      if (sid.length === 0 || $.model.creating) return $.model
      return $.evolve({ creating: true, error: null, errorCode: null }).run(
        CreateSessionTerminal.make({
          sessionId: sid,
          apiBaseUrl: $.props.apiBaseUrl ?? "",
          asSplit: "none"
        })
      )
    },
    ClickedSplitHorizontal: ($) => {
      const sid = $.props.sessionId.trim()
      if (sid.length === 0 || $.model.creating) return $.model
      return $.evolve({ creating: true, error: null, errorCode: null }).run(
        CreateSessionTerminal.make({
          sessionId: sid,
          apiBaseUrl: $.props.apiBaseUrl ?? "",
          asSplit: "horizontal",
          ...( $.model.activeTerminalId ? { splitParentId: $.model.activeTerminalId } : {} )
        })
      )
    },
    ClickedSplitVertical: ($) => {
      const sid = $.props.sessionId.trim()
      if (sid.length === 0 || $.model.creating) return $.model
      return $.evolve({ creating: true, error: null, errorCode: null }).run(
        CreateSessionTerminal.make({
          sessionId: sid,
          apiBaseUrl: $.props.apiBaseUrl ?? "",
          asSplit: "vertical",
          ...( $.model.activeTerminalId ? { splitParentId: $.model.activeTerminalId } : {} )
        })
      )
    },
    ClickedClearTerminal: ($) => {
      const tid = $.model.activeTerminalId
      if (!tid) return $.model
      return $.run(
        ClearSessionTerminal.make({
          sessionId: $.props.sessionId.trim(),
          terminalId: tid,
          apiBaseUrl: $.props.apiBaseUrl ?? ""
        })
      )
    },
    ClickedCloseTerminal: ($, { terminalId }) =>
      $.run(
        CloseSessionTerminal.make({
          sessionId: $.props.sessionId.trim(),
          terminalId,
          apiBaseUrl: $.props.apiBaseUrl ?? ""
        })
      ),
    SelectedTerminal: ($, { terminalId }) =>
      $.evolve({
        activeTerminalId: terminalId,
        ...(terminalId === $.model.splitTerminalId
          ? { splitTerminalId: null, splitDirection: "none" as const }
          : {})
      }),
    ClickedRetry: ($) => {
      const sid = $.props.sessionId.trim()
      if (sid.length === 0) return $.model
      return $.evolve({ loading: true, error: null, errorCode: null }).run(
        FetchSessionTerminals.make({
          sessionId: sid,
          apiBaseUrl: $.props.apiBaseUrl ?? ""
        })
      )
    },
    ClickedToggleDock: ($) => $.emit(TerminalWorkspaceEvents.RequestedToggleDock()),
    ClickedSendSelection: ($) => {
      const sel = $.model.selection
      if (!sel || sel.text.trim().length === 0) return $.model
      return $.evolve({ selection: null }).emit(
        TerminalWorkspaceEvents.SentSelectionToComposer({
          terminalId: sel.terminalId,
          terminalLabel: sel.terminalLabel,
          text: sel.text,
          lineStart: sel.lineStart,
          lineEnd: sel.lineEnd
        })
      )
    },
    UpdatedSelection: ($, payload) =>
      $.evolve({
        selection: payload.text.trim().length > 0 ? payload : null
      }),
    OpenedFileLink: ($, { path }) => $.emit(TerminalWorkspaceEvents.RequestedOpenFile({ path })),
    NotifiedExited: ($, { terminalId, exitCode }) =>
      $.evolve({
        terminals: $.model.terminals.map((t) =>
          t.terminalId === terminalId ? { ...t, status: "exited" as const, exitCode } : t
        )
      }),
    NotifiedError: ($, { message }) => $.evolve({ error: message })
  },
  view: (h, model) => {
    const sid = h.props.sessionId.trim()
    const dockMode = h.props.dockMode ?? "inspector"
    const activeTerminal =
      model.terminals.find((t) => t.terminalId === model.activeTerminalId) ?? model.terminals[0] ?? null
    const splitTerminal =
      model.splitTerminalId !== null
        ? model.terminals.find((t) => t.terminalId === model.splitTerminalId) ?? null
        : null
    const hasSelection = model.selection !== null && model.selection.text.trim().length > 0

    if (sid.length === 0) {
      return h.div.class("flex flex-1 items-center justify-center p-4").children(
        EmptyMessage(h, {
          icon: "terminal",
          title: "No session active",
          description: "Open a thread to launch an interactive shell inside its workspace."
        })
      )
    }

    const renderPane = (term: TerminalSummary, autoFocus: boolean) =>
      h.div
        .key(`pty-pane-${term.terminalId}`)
        .class("oa-terminal-split-pane")
        .attrs({ "data-terminal-pane": term.terminalId })
        .children(
          TerminalMount(h, {
            key: `mount-${term.terminalId}`,
            props: {
              sessionId: sid,
              terminalId: term.terminalId,
              label: term.label,
              cwd: term.cwd,
              autoFocus,
              ...(h.props.apiBaseUrl ? { apiBaseUrl: h.props.apiBaseUrl } : {})
            },
            onEmit: {
              SelectionChanged: (sel) => TerminalWorkspaceMessage.UpdatedSelection(sel),
              ActivatedFileLink: ({ path }) => TerminalWorkspaceMessage.OpenedFileLink({ path }),
              ProcessExited: ({ terminalId, exitCode }) =>
                TerminalWorkspaceMessage.NotifiedExited({ terminalId, exitCode }),
              ConnectionFailed: ({ terminalId, message }) =>
                TerminalWorkspaceMessage.NotifiedError({ terminalId, message })
            }
          })
        )

    return h.div
      .class("oa-terminal-workspace")
      .attrs({
        "data-slot": "terminal-workspace",
        "data-dock": dockMode,
        "data-testid": "interactive-terminal-workspace"
      })
      .children(
        // Compact monochrome terminal tab & action toolbar
        h.div.class("oa-terminal-toolbar").children(
          h.div.class("oa-terminal-tabs").children(
            ...model.terminals.map((term) => {
              const isSelected = activeTerminal?.terminalId === term.terminalId
              return h.div
                .key(term.terminalId)
                .class("oa-terminal-tab")
                .attrs({
                  "data-active": isSelected ? "true" : undefined,
                  "data-testid": `terminal-tab-${term.terminalId}`
                })
                .children(
                  Button(h, {
                    color: "secondary",
                    variant: isSelected ? "soft" : "ghost",
                    size: "2xs",
                    onClick: TerminalWorkspaceMessage.SelectedTerminal({ terminalId: term.terminalId }),
                    children: [
                      Icon(h, { name: "terminal", size: 11 }),
                      h.span(term.label)
                    ]
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    uniform: true,
                    attrs: {
                      "aria-label": `Close ${term.label}`,
                      "data-testid": `terminal-close-${term.terminalId}`
                    },
                    onClick: TerminalWorkspaceMessage.ClickedCloseTerminal({ terminalId: term.terminalId }),
                    children: Icon(h, { name: "x", size: 11 })
                  })
                )
            })
          ),
          h.div.class("oa-terminal-actions").children(
            hasSelection
              ? Button(h, {
                color: "primary",
                variant: "solid",
                size: "2xs",
                attrs: {
                  title: "Attach selected terminal output to composer",
                  "data-testid": "terminal-send-to-composer-btn"
                },
                onClick: TerminalWorkspaceMessage.ClickedSendSelection(),
                children: [
                  Icon(h, { name: "arrow-up-right", size: 11 }),
                  h.span("Send to composer")
                ]
              })
              : null,
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: model.creating,
              attrs: {
                "aria-label": "New shell",
                title: "New shell",
                "data-testid": "terminal-new-btn"
              },
              onClick: TerminalWorkspaceMessage.ClickedNewTerminal(),
              children: Icon(h, { name: "plus", size: 12 })
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: model.creating || activeTerminal === null,
              attrs: {
                "aria-label": "Split terminal horizontally",
                title: "Split right",
                "data-testid": "terminal-split-horizontal-btn"
              },
              onClick: TerminalWorkspaceMessage.ClickedSplitHorizontal(),
              children: Icon(h, { name: "panel-right", size: 12 })
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: model.creating || activeTerminal === null,
              attrs: {
                "aria-label": "Split terminal vertically",
                title: "Split down",
                "data-testid": "terminal-split-vertical-btn"
              },
              onClick: TerminalWorkspaceMessage.ClickedSplitVertical(),
              children: Icon(h, { name: "layers", size: 12 })
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              disabled: activeTerminal === null,
              attrs: {
                "aria-label": "Clear terminal",
                title: "Clear terminal",
                "data-testid": "terminal-clear-btn"
              },
              onClick: TerminalWorkspaceMessage.ClickedClearTerminal(),
              children: Icon(h, { name: "trash", size: 12 })
            }),
            h.props.dockToggle === false ? null : Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              attrs: {
                "aria-label": dockMode === "drawer" ? "Move to inspector" : "Open bottom terminal drawer",
                title: dockMode === "drawer" ? "Move to inspector" : "Dock bottom drawer",
                "data-testid": "terminal-dock-toggle-btn"
              },
              onClick: TerminalWorkspaceMessage.ClickedToggleDock(),
              children: Icon(h, { name: dockMode === "drawer" ? "panel-right" : "panel-left", size: 12 })
            })
          )
        ),

        // Main interactive PTY viewport (single or horizontal/vertical split)
        model.loading
          ? h.div
            .class("oa-thread-view-note")
            .attrs({ role: "status", "data-testid": "terminal-loading" })
            .children(RingGlyph(h, { state: "working", decorative: true }), h.span("Starting"))
          : model.error !== null && activeTerminal === null
            ? h.div.class("p-3").children(
              Alert(h, {
                color: model.errorCode === "desktop_host_offline" || model.errorCode === "desktop_host_upgrade_required"
                  ? "warning"
                  : "danger",
                variant: "soft",
                title:
                  model.errorCode === "desktop_host_upgrade_required"
                    ? "Desktop bridge update required"
                    : model.errorCode === "desktop_host_offline"
                      ? "Desktop host offline"
                      : "Interactive terminal unavailable",
                description: model.error,
                actions: Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "2xs",
                  attrs: { "data-testid": "terminal-retry-btn" },
                  onClick: TerminalWorkspaceMessage.ClickedRetry(),
                  children: "Retry"
                }),
                actionsPlacement: "bottom"
              })
            )
            : activeTerminal === null
              ? h.div.class("flex flex-1 items-center justify-center p-4").children(
                EmptyMessage(h, {
                  icon: "terminal",
                  title: "No active shells",
                  description: "Start an interactive shell inside this session's workspace.",
                  actions: Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "terminal-launch-btn" },
                    onClick: TerminalWorkspaceMessage.ClickedNewTerminal(),
                    children: [Icon(h, { name: "terminal", size: 12 }), h.span("New shell")]
                  })
                })
              )
              : h.div
                .class(
                  splitTerminal !== null && model.splitDirection === "vertical"
                    ? "oa-terminal-panes oa-terminal-panes-vertical"
                    : splitTerminal !== null && model.splitDirection === "horizontal"
                      ? "oa-terminal-panes oa-terminal-panes-horizontal"
                      : "oa-terminal-panes"
                )
                .attrs({
                  "data-testid": "terminal-panes",
                  "data-split": splitTerminal !== null ? model.splitDirection : "none"
                })
                .children(
                  renderPane(activeTerminal, true),
                  splitTerminal !== null ? renderPane(splitTerminal, false) : null
                )
      )
  }
})
