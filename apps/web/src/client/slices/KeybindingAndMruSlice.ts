import { focusCommandInput } from "@openagentsinc/ui"
import { Command, Component, Router } from "effect/ui"
import { isBrowserReservedTabShortcut } from "./browserTabShortcuts.ts"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  detectDomFocusContext,
  focusWorkspaceLandmarkInDom,
  matchKeybindingCommand,
  nextWorkspaceLandmark,
  recordMruThread,
  resolveKeybindings,
  threadJumpIndexFromCommand,
  writeLocalKeybindingOverrides,
  type KeybindingContext,
  type WorkspaceLandmark
} from "@openagentsinc/shared/keybindings.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import {
  type ActivityLogDisplayMode,
  nextActivityLogMode,
  ThreadUndoToastState,
  UNDO_TOAST_DURATION_MS,
  writeLocalActivityLogMode,
  writeLocalAdvancedProjectView,
  writeLocalAnnouncerLevel
} from "@openagentsinc/shared/thread-hygiene.ts"
import { CreateConversationCommand, FocusComposerCommand, PrefillComposerCommand } from "../commands/SessionCommands.ts"
import { PlatformCapabilities } from "../services/PlatformCapabilities.ts"
import {
  compactWebConversation,
  copyTextToClipboard,
  downloadJsonFile,
  formatWebTranscriptMarkdown,
  type WebTranscriptMessage
} from "../services/WebIdeBridge.ts"
import {
  AppMessage,
  type AppModel,
  defineAppUpdateHandlers,
  invalidateQueryDomains,
  isChatWorkspaceRoute,
  type KeybindingOverrideEntry,
  mintFreshSessionId
} from "./AppTypes.ts"
import { ToggleDictationCommand, ToggleLiveVoiceCommand } from "./VoiceSlice.ts"

export const overridesArrayToRecord = (
  entries: ReadonlyArray<KeybindingOverrideEntry>
): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const e of entries) out[e.command] = e.key
  return out
}

export const overridesRecordToArray = (
  record: Readonly<Record<string, string>>
): Array<KeybindingOverrideEntry> =>
  Object.entries(record).map(([command, key]) => ({ command, key }))

export interface ThreadJumpCandidate {
  readonly id: string
  readonly title: string
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly parentConversationId?: string | null | undefined
  readonly workspace?: string | undefined
}

export const orderThreadsForDirectJump = (
  conversations: ReadonlyArray<ThreadJumpCandidate>
): Array<ThreadJumpCandidate> => {
  const visible = conversations.filter(
    (c) => !c.archived && !c.parentConversationId
  )
  const pinned = visible.filter((c) => Boolean(c.pinned))
  const unpinned = visible.filter((c) => !c.pinned)
  return [...pinned, ...unpinned]
}

export const matchAppDocumentKeydown = (
  model: AppModel,
  ev: {
    readonly key: string
    readonly meta: boolean
    readonly ctrl: boolean
    readonly alt: boolean
    readonly shift: boolean
    readonly composing: boolean
  }
): AppMessage | undefined => {
  const { key, meta, ctrl, alt, shift, composing } = ev
  if (composing) return undefined
  if (isBrowserReservedTabShortcut(ev)) return undefined
  const resolvedBindings = resolveKeybindings(
    overridesArrayToRecord(model.keybindingOverrides)
  )
  if (
    (meta || ctrl) &&
    !shift &&
    !alt &&
    key.toLowerCase() === "i" &&
    isChatWorkspaceRoute(model.route)
  ) {
    return AppMessage.ToggledThreadRightSidebar()
  }
  const domCtx = detectDomFocusContext()
  const ctx: KeybindingContext = {
    ...domCtx,
    threadOpen: isChatWorkspaceRoute(model.route),
    rightPanelOpen: model.threadRightSidebarOpen,
    paletteOpen: model.paletteOpen,
    modalOpen: false,
    findBarOpen: model.findOpen,
    zenMode: model.activityLogMode === "zen",
    undoAvailable: model.undoToast !== null
  }
  const matched = matchKeybindingCommand(
    { key, metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift },
    resolvedBindings,
    ctx
  )
  if (matched !== null) {
    return AppMessage.DispatchedKeybindingCommand({ command: matched })
  }
  return undefined
}

export const ExpireUndoToastCmd = Command.make(
  "openagents/ExpireUndoToast",
  { args: { toastId: Schema.String }, mode: "switch" },
  ({ toastId }) =>
    Effect.sleep(`${UNDO_TOAST_DURATION_MS} millis`).pipe(
      Effect.as(AppMessage.ExpiredUndoToast({ toastId }))
    )
)

export const UndoThreadActionCmd = Command.make(
  "openagents/UndoThreadAction",
  { args: { toast: ThreadUndoToastState }, mode: "queue" },
  ({ toast }) =>
    Effect.promise(async () => {
      try {
        const id = encodeURIComponent(toast.conversationId)
        let url = `/api/v1/conversations/${id}/meta`
        let method: "PATCH" | "POST" = "PATCH"
        let payload: Record<string, unknown> = {}
        switch (toast.action) {
          case "settle":
            url = `/api/sessions/${id}/settle`
            method = "POST"
            payload = { settled: false }
            break
          case "unsettle":
            url = `/api/sessions/${id}/settle`
            method = "POST"
            payload = { settled: true }
            break
          case "snooze":
            url = `/api/sessions/${id}/snooze`
            method = "POST"
            payload =
              toast.previousSnoozedUntilMs !== undefined && toast.previousSnoozedUntilMs !== null
                ? { untilMs: toast.previousSnoozedUntilMs }
                : { wake: true }
            break
          case "wake":
            url = `/api/sessions/${id}/snooze`
            method = "POST"
            payload =
              toast.previousSnoozedUntilMs !== undefined && toast.previousSnoozedUntilMs !== null
                ? { untilMs: toast.previousSnoozedUntilMs }
                : { preset: "1h" }
            break
          case "archive":
            url = `/api/sessions/${id}/archive`
            method = "POST"
            payload = { archived: false }
            break
          case "unarchive":
            url = `/api/sessions/${id}/archive`
            method = "POST"
            payload = { archived: true }
            break
          case "pin":
            payload = { pinned: false }
            break
          case "unpin":
            payload = { pinned: true }
            break
          case "delete":
            url = `/api/sessions/${id}/archive`
            method = "POST"
            payload = { archived: false }
            break
        }
        const res = await defaultApiHttpBoundary.fetch(url, {
          method,
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload)
        })
        if (!res.ok) {
          return AppMessage.CompletedUndoToast({
            ok: false,
            message: `Undo failed (${res.status})`
          })
        }
        return AppMessage.CompletedUndoToast({
          ok: true,
          message: `Undid action on "${toast.title}".`
        })
      } catch (err) {
        return AppMessage.CompletedUndoToast({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const ForkConversationCmd = Command.make(
  "openagents/ForkConversation",
  {
    args: {
      sessionId: Schema.String,
      messageId: Schema.optional(Schema.String),
      turnId: Schema.optional(Schema.String)
    },
    mode: "queue"
  },
  ({ sessionId, messageId, turnId }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...(messageId ? { messageId } : {}),
            ...(turnId ? { turnId } : {})
          })
        })
        const body = (await res.json().catch(() => ({}))) as {
          readonly conversation?: { readonly id?: string; readonly title?: string }
          readonly error?: string
        }
        if (!res.ok || !body.conversation?.id) {
          return AppMessage.SettledForkConversation({
            ok: false,
            conversationId: null,
            message: body.error || `Fork failed (${res.status})`
          })
        }
        return AppMessage.SettledForkConversation({
          ok: true,
          conversationId: body.conversation.id,
          message: `Forked conversation "${body.conversation.title ?? body.conversation.id}".`
        })
      } catch (err) {
        return AppMessage.SettledForkConversation({
          ok: false,
          conversationId: null,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const PostThreadHygieneCmd = Command.make(
  "openagents/PostThreadHygiene",
  {
    args: {
      url: Schema.String,
      bodyJson: Schema.String,
      successMessage: Schema.String
    },
    mode: "queue"
  },
  ({ url, bodyJson, successMessage }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: bodyJson
        })
        if (!res.ok) {
          return AppMessage.CompletedThreadHygieneRequest({
            ok: false,
            message: `Action failed (${res.status})`
          })
        }
        return AppMessage.CompletedThreadHygieneRequest({
          ok: true,
          message: successMessage
        })
      } catch (err) {
        return AppMessage.CompletedThreadHygieneRequest({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const FocusLandmarkCmd = Command.make(
  "openagents/FocusLandmark",
  { args: { landmark: Schema.String }, mode: "switch" },
  ({ landmark }) =>
    Effect.sync(() => {
      focusWorkspaceLandmarkInDom(landmark as WorkspaceLandmark)
      return Component.noop
    })
)

export const FocusSidebarSearchCmd = Command.make(
  "openagents/FocusSidebarSearch",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const apply = () => {
          const el = document.querySelector<HTMLInputElement>('[data-testid="sidebar-search"]')
          el?.focus()
          el?.select()
        }
        apply()
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply)
      }
      return Component.noop
    })
)

export const FocusFindInputCmd = Command.make(
  "openagents/FocusFindInput",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const apply = () => {
          const el = document.querySelector<HTMLInputElement>("[data-testid=\"thread-find-input\"]")
          el?.focus()
          el?.select()
        }
        apply()
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply)
      }
      return Component.noop
    })
)

const WebTranscriptMsgArg = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  text: Schema.String
})

export const CompactWebSessionCmd = Command.make(
  "openagents/CompactWebSession",
  {
    args: {
      model: Schema.String,
      messages: Schema.Array(WebTranscriptMsgArg)
    },
    mode: "switch"
  },
  ({ model, messages }) =>
    Effect.promise(async () => {
      const res = await compactWebConversation(messages as ReadonlyArray<WebTranscriptMessage>, model)
      if (!res.ok) {
        return AppMessage.SettledSessionUtility({ ok: false, message: res.error })
      }
      const copied = await copyTextToClipboard(res.summary)
      return AppMessage.SettledSessionUtility({
        ok: true,
        message: copied
          ? "Compacted session context — handoff summary copied to clipboard."
          : "Compacted session context."
      })
    })
)

export const ExportWebTranscriptCmd = Command.make(
  "openagents/ExportWebTranscript",
  {
    args: {
      sessionId: Schema.String,
      model: Schema.String,
      messages: Schema.Array(WebTranscriptMsgArg)
    },
    mode: "switch"
  },
  ({ sessionId, model, messages }) =>
    Effect.promise(async () => {
      if (messages.length === 0) {
        return AppMessage.SettledSessionUtility({
          ok: false,
          message: "No messages in this conversation to copy yet."
        })
      }
      const md = formatWebTranscriptMarkdown(
        sessionId,
        model,
        messages as ReadonlyArray<WebTranscriptMessage>
      )
      const copied = await copyTextToClipboard(md)
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied
          ? "Copied conversation transcript Markdown to clipboard."
          : "Clipboard permission unavailable."
      })
    })
)

export const ExportWebDiagnosticsCmd = Command.make(
  "openagents/ExportWebDiagnostics",
  {
    args: {
      sessionId: Schema.String,
      model: Schema.String,
      executionMode: Schema.String,
      messageCount: Schema.Number
    },
    mode: "switch"
  },
  ({ sessionId, model, executionMode, messageCount }) =>
    Effect.promise(async () => {
      const payload = JSON.stringify(
        {
          app: "OpenAgents Web",
          origin: typeof window !== "undefined" ? window.location.origin : "",
          sessionId,
          model,
          executionMode,
          messageCount,
          exportedAt: new Date().toISOString()
        },
        null,
        2
      )
      if (downloadJsonFile("openagents-web-diagnostics.json", payload)) {
        return AppMessage.SettledSessionUtility({
          ok: true,
          message: "Downloaded openagents-web-diagnostics.json."
        })
      }
      const copied = await copyTextToClipboard(payload)
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied ? "Copied diagnostics JSON to clipboard." : "Could not export diagnostics."
      })
    })
)

const computeVisibleLandmarks = (model: AppModel): Array<WorkspaceLandmark> => [
  ...(model.sidebarOpen ? (["sidebar"] as const) : []),
  "timeline",
  "composer"
]

const buildZenTransitionPatch = (
  model: AppModel,
  next: ActivityLogDisplayMode
): Partial<AppModel> => {
  const enteringZen = next === "zen" && model.activityLogMode !== "zen"
  const exitingZen = next !== "zen" && model.activityLogMode === "zen"
  return enteringZen
    ? {
        preZenSidebarOpen: model.sidebarOpen,
        sidebarOpen: false
      }
    : exitingZen
      ? {
          sidebarOpen: model.preZenSidebarOpen
        }
      : {}
}

export const keybindingAndMruUpdateHandlers = defineAppUpdateHandlers({
  ToggledSidebarSearch: ($, { open }) =>
    $.evolve({ sidebarSearchOpen: open }),
  FocusedSidebarSearch: ($) =>
    $.evolve({
      sidebarOpen: true,
      sidebarSearchOpen: true,
      paletteOpen: false,
      paletteQuery: "",
      paletteActiveValue: null
    }).run(FocusSidebarSearchCmd.make()),
  ClosedCommandPalette: ($) =>
    $.model.paletteOpen
      ? $.evolve({
          paletteOpen: false,
          paletteQuery: "",
          paletteActiveValue: null
        })
      : $.model,
  UpdatedCommandPaletteQuery: ($, { query }) =>
    $.evolve({
      paletteQuery: query,
      paletteActiveValue: null
    }),
  ChangedCommandPaletteActive: ($, { value }) =>
    $.evolve({ paletteActiveValue: value }),
  StartedNewConversation: ($, { projectId }) => {
    const nextProjectId = projectId !== undefined ? projectId : $.model.activeProjectId
    const platform = AsyncResult.isSuccess($.queries.platform)
      ? $.queries.platform.value
      : PlatformCapabilities.detect()
    if (platform.local.nativeDesktopBridge) {
      return $.evolve({
        paletteOpen: false,
        paletteQuery: "",
        paletteActiveValue: null,
        ...(projectId !== undefined ? { activeProjectId: nextProjectId } : {})
      }).run(
        Command.map(
          CreateConversationCommand.make({
            ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
            ...(nextProjectId ? { projectId: nextProjectId } : {})
          }),
          (result) => AppMessage.SettledNewConversation({ result })
        )
      )
    }
    if (!nextProjectId) {
      return $.evolve({
        route: AppRoute.Home(),
        dashboardResetNonce: ($.model.dashboardResetNonce ?? 0) + 1,
        paletteOpen: false,
        paletteQuery: "",
        paletteActiveValue: null,
        activeExternalSession: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {}),
        pendingPrompt: null,
        pendingSteers: [],
        dismissedWorkerError: null,
        dismissedStreamError: null,
        composerHasError: false
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.Home()), () => Component.noop)
      )
    }
    const nextId = mintFreshSessionId()
    return $.evolve({
      sessionId: nextId,
      unsavedDraftSessionId: nextId,
      paletteOpen: false,
      paletteQuery: "",
      paletteActiveValue: null,
      ...(projectId !== undefined ? { activeProjectId: nextProjectId } : {}),
      mruThreadIds: recordMruThread($.model.mruThreadIds, nextId),
      activeExternalSession: null,
      ...($.model.isMobile ? { sidebarOpen: false } : {}),
      pendingPrompt: null,
      pendingSteers: [],
      dismissedWorkerError: null,
      dismissedStreamError: null,
      composerHasError: false
    }).run(
      Command.map(
        Router.push(AppRoute, AppRoute.Conversation({ params: { id: nextId } })),
        () => Component.noop
      ),
      ...($.model.isMobile ? [] : [FocusComposerCommand.make()])
    )
  },
  ForkedFromMessage: ($, { messageId, turnId }) =>
    $.evolve({ announcerPolite: "Forking conversation from message…" }).run(
      ForkConversationCmd.make({
        sessionId: $.model.sessionId,
        ...(messageId ? { messageId } : {}),
        ...(turnId ? { turnId } : {})
      })
    ),
  SettledForkConversation: ($, { ok, conversationId, message }) => {
    if (!ok || !conversationId) {
      return $.evolve({ announcerAssertive: message })
    }
    return $.evolve({
      sessionId: conversationId,
      mruThreadIds: recordMruThread($.model.mruThreadIds, conversationId),
      activeConversationArchived: false,
      invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
      announcerPolite: message
    }).run(
      Command.map(
        Router.push(AppRoute, AppRoute.Conversation({ params: { id: conversationId } })),
        () => Component.noop
      )
    )
  },
  ShownUndoToast: ($, { toast }) =>
    $.evolve({
      undoToast: toast,
      undoBusy: false,
      announcerPolite: `${toast.label}. Press Command Z within 5 seconds to undo.`
    }).run(ExpireUndoToastCmd.make({ toastId: toast.id })),
  ExpiredUndoToast: ($, { toastId }) =>
    $.model.undoToast?.id === toastId ? $.evolve({ undoToast: null, undoBusy: false }) : $.model,
  DismissedUndoToast: ($, { toastId }) =>
    $.model.undoToast?.id === toastId ? $.evolve({ undoToast: null, undoBusy: false }) : $.model,
  TriggeredUndoToast: ($, { toastId }) => {
    const toast = $.model.undoToast
    if (!toast || $.model.undoBusy) return $.model
    if (toastId && toast.id !== toastId) return $.model
    return $.evolve({ undoBusy: true }).run(UndoThreadActionCmd.make({ toast }))
  },
  CompletedUndoToast: ($, { ok, message }) =>
    $.evolve({
      undoToast: null,
      undoBusy: false,
      activeConversationArchived: false,
      invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
      ...(ok ? { announcerPolite: message } : { announcerAssertive: message })
    }),
  RestoredActiveArchivedThread: ($) =>
    $.evolve({
      activeConversationArchived: false,
      announcerPolite: "Restored archived thread."
    }).run(
      PostThreadHygieneCmd.make({
        url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/archive`,
        bodyJson: JSON.stringify({ archived: false }),
        successMessage: "Restored archived thread."
      })
    ),
  CompletedThreadHygieneRequest: ($, { ok, message }) =>
    $.evolve({
      invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
      ...(ok ? { announcerPolite: message } : { announcerAssertive: message })
    }),
  OpenedFindInThread: ($) =>
    $.evolve({
      findOpen: true,
      announcerPolite: "Opened find in thread."
    }).run(FocusFindInputCmd.make()),
  ClosedFindInThread: ($) =>
    $.evolve({
      findOpen: false,
      findQuery: "",
      findActiveIndex: 0,
      scrollToMessageIndex: null,
      announcerPolite: "Closed find in thread."
    }),
  ChangedFindQuery: ($, { query }) =>
    $.evolve({
      findQuery: query,
      findActiveIndex: 0,
      scrollToMessageIndex: null
    }),
  ToggledFindCaseSensitive: ($) =>
    $.evolve({
      findCaseSensitive: !$.model.findCaseSensitive,
      findActiveIndex: 0
    }),
  MovedFindMatch: ($, { delta, totalMatches, targetMessageIndex }) => {
    if (totalMatches <= 0) return $.model
    const nextIdx = ($.model.findActiveIndex + delta + totalMatches) % totalMatches
    return $.evolve({
      findActiveIndex: nextIdx,
      scrollToMessageIndex: targetMessageIndex ?? null,
      announcerPolite: `Match ${nextIdx + 1} of ${totalMatches}.`
    })
  },
  ChangedActivityLogMode: ($, { mode }) => {
    writeLocalActivityLogMode(mode)
    return $.evolve({
      activityLogMode: mode,
      ...buildZenTransitionPatch($.model, mode),
      announcerPolite: `Activity log display mode set to ${mode}.`
    })
  },
  ToggledZenMode: ($) => {
    const isZen = $.model.activityLogMode === "zen"
    const next: ActivityLogDisplayMode = isZen ? "show_all" : "zen"
    writeLocalActivityLogMode(next)
    return $.evolve({
      activityLogMode: next,
      ...buildZenTransitionPatch($.model, next),
      announcerPolite: isZen ? "Exited Zen mode." : "Entered Zen mode."
    })
  },
  CycledActivityLogMode: ($) => {
    const next = nextActivityLogMode($.model.activityLogMode)
    writeLocalActivityLogMode(next)
    return $.evolve({
      activityLogMode: next,
      ...buildZenTransitionPatch($.model, next),
      announcerPolite: `Activity log display mode set to ${next}.`
    })
  },
  ChangedAdvancedProjectView: ($, { enabled }) => {
    writeLocalAdvancedProjectView(enabled)
    return $.evolve({
      advancedProjectView: enabled,
      announcerPolite: enabled ? "Advanced project view enabled." : "Advanced project view disabled."
    })
  },
  ChangedAnnouncerLevel: ($, { level }) => {
    writeLocalAnnouncerLevel(level)
    return $.evolve({ announcerLevel: level })
  },
  UpdatedKeybindingOverride: ($, { command, key }) => {
    const map = overridesArrayToRecord($.model.keybindingOverrides)
    map[command] = key
    writeLocalKeybindingOverrides(map)
    return $.evolve({
      keybindingOverrides: overridesRecordToArray(map),
      announcerPolite: `Updated keybinding for ${command}.`
    })
  },
  ResetKeybindingCommand: ($, { command }) => {
    const map = overridesArrayToRecord($.model.keybindingOverrides)
    delete map[command]
    writeLocalKeybindingOverrides(map)
    return $.evolve({
      keybindingOverrides: overridesRecordToArray(map),
      announcerPolite: `Reset keybinding for ${command}.`
    })
  },
  ResetAllKeybindings: ($) => {
    writeLocalKeybindingOverrides({})
    return $.evolve({
      keybindingOverrides: [],
      announcerPolite: "Reset all keyboard shortcuts to defaults."
    })
  },
  CycledFocusLandmark: ($, { direction }) => {
    const target = nextWorkspaceLandmark(
      ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
      direction === "next" ? "next" : "previous",
      computeVisibleLandmarks($.model)
    )
    if (!target) return $.model
    return $.evolve({
      focusedLandmark: target,
      announcerPolite: `Focused ${target.replace("-", " ")}.`
    }).run(FocusLandmarkCmd.make({ landmark: target }))
  },
  DispatchedKeybindingCommand: ($, { command }) => {
    switch (command) {
      case "commandPalette.toggle": {
        const nextOpen = !$.model.paletteOpen
        if (nextOpen) focusCommandInput("command-palette")
        return $.evolve({
          paletteOpen: nextOpen,
          paletteQuery: "",
          paletteActiveValue: null
        })
      }
      case "sidebar.toggle":
        return $.evolve({
          sidebarOpen: !$.model.sidebarOpen,
          paletteOpen: false,
          paletteQuery: "",
          paletteActiveValue: null
        })
      case "rightPanel.toggle":
        return $.model
      case "chat.new": {
        const chatNewPlatform = AsyncResult.isSuccess($.queries.platform)
          ? $.queries.platform.value
          : PlatformCapabilities.detect()
        if (!chatNewPlatform.local.nativeDesktopBridge && !$.model.activeProjectId) {
          return $.evolve({
            route: AppRoute.Home(),
            dashboardResetNonce: ($.model.dashboardResetNonce ?? 0) + 1,
            paletteOpen: false,
            paletteQuery: "",
            paletteActiveValue: null,
            activeExternalSession: null,
            ...($.model.isMobile ? { sidebarOpen: false } : {}),
            pendingPrompt: null,
            pendingSteers: [],
            dismissedWorkerError: null,
            dismissedStreamError: null,
            composerHasError: false
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Home()), () => Component.noop)
          )
        }
        const nextId = mintFreshSessionId()
        return $.evolve({
          sessionId: nextId,
          unsavedDraftSessionId: nextId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, nextId),
          activeConversationArchived: false,
          activeExternalSession: null,
          pendingPrompt: null,
          pendingSteers: []
        }).run(
          Command.map(
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: nextId } })),
            () => Component.noop
          ),
          ...($.model.isMobile ? [] : [FocusComposerCommand.make()])
        )
      }
      case "chat.find":
        return $.evolve({
          findOpen: true,
          paletteOpen: false,
          paletteQuery: "",
          paletteActiveValue: null,
          announcerPolite: "Opened find in thread."
        }).run(FocusFindInputCmd.make())
      case "thread.fork":
        return $.evolve({ announcerPolite: "Forking conversation…" }).run(
          ForkConversationCmd.make({ sessionId: $.model.sessionId })
        )
      case "thread.settle": {
        const now = Date.now()
        const toast: ThreadUndoToastState = {
          id: `undo-settle-${$.model.sessionId}-${now}`,
          conversationId: $.model.sessionId,
          title: $.model.sessionId,
          action: "settle",
          label: "Settled current thread",
          createdAtMs: now,
          expiresAtMs: now + UNDO_TOAST_DURATION_MS
        }
        return $.evolve({
          undoToast: toast,
          announcerPolite: "Thread settled. Press Command Z to undo."
        }).run(
          PostThreadHygieneCmd.make({
            url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/settle`,
            bodyJson: JSON.stringify({ settled: true }),
            successMessage: "Thread settled."
          }),
          ExpireUndoToastCmd.make({ toastId: toast.id })
        )
      }
      case "thread.snooze": {
        const now = Date.now()
        const toast: ThreadUndoToastState = {
          id: `undo-snooze-${$.model.sessionId}-${now}`,
          conversationId: $.model.sessionId,
          title: $.model.sessionId,
          action: "snooze",
          label: "Snoozed for 1h",
          createdAtMs: now,
          expiresAtMs: now + UNDO_TOAST_DURATION_MS
        }
        return $.evolve({
          undoToast: toast,
          announcerPolite: "Thread snoozed for 1 hour."
        }).run(
          PostThreadHygieneCmd.make({
            url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/snooze`,
            bodyJson: JSON.stringify({ preset: "1h" }),
            successMessage: "Thread snoozed."
          }),
          ExpireUndoToastCmd.make({ toastId: toast.id })
        )
      }
      case "thread.archive": {
        const now = Date.now()
        const toast: ThreadUndoToastState = {
          id: `undo-archive-${$.model.sessionId}-${now}`,
          conversationId: $.model.sessionId,
          title: $.model.sessionId,
          action: "archive",
          label: "Archived current thread",
          previousArchived: false,
          createdAtMs: now,
          expiresAtMs: now + UNDO_TOAST_DURATION_MS
        }
        return $.evolve({
          activeConversationArchived: true,
          undoToast: toast,
          announcerPolite: "Thread archived. Press Command Z to undo."
        }).run(
          PostThreadHygieneCmd.make({
            url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/archive`,
            bodyJson: JSON.stringify({ archived: true }),
            successMessage: "Thread archived."
          }),
          ExpireUndoToastCmd.make({ toastId: toast.id })
        )
      }
      case "thread.undo": {
        if (!$.model.undoToast || $.model.undoBusy) return $.model
        return $.evolve({ undoBusy: true }).run(
          UndoThreadActionCmd.make({ toast: $.model.undoToast })
        )
      }
      case "view.toggleZenMode": {
        const isZen = $.model.activityLogMode === "zen"
        const next: ActivityLogDisplayMode = isZen ? "show_all" : "zen"
        writeLocalActivityLogMode(next)
        return $.evolve({
          activityLogMode: next,
          ...buildZenTransitionPatch($.model, next),
          announcerPolite: isZen ? "Exited Zen mode." : "Entered Zen mode."
        })
      }
      case "view.cycleActivityMode": {
        const next = nextActivityLogMode($.model.activityLogMode)
        writeLocalActivityLogMode(next)
        return $.evolve({
          activityLogMode: next,
          announcerPolite: `Activity log mode: ${next}.`
        })
      }
      case "workspace.focusNext":
      case "workspace.focusPrevious": {
        const target = nextWorkspaceLandmark(
          ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
          command === "workspace.focusNext" ? "next" : "previous",
          computeVisibleLandmarks($.model)
        )
        if (!target) return $.model
        return $.evolve({
          focusedLandmark: target,
          announcerPolite: `Focused ${target.replace("-", " ")}.`
        }).run(FocusLandmarkCmd.make({ landmark: target }))
      }
      case "composer.focus":
        return $.evolve({ focusedLandmark: "composer" }).run(FocusComposerCommand.make())
      case "navigation.projects":
        return $.evolve({ sidebarOpen: true }).run(
          PrefillComposerCommand.make({ text: "List my projects" })
        )
      case "navigation.teams":
        return $.run(PrefillComposerCommand.make({ text: "Show my teams" }))
      case "navigation.environments":
        return $.run(PrefillComposerCommand.make({ text: "List my environments" }))
      case "navigation.settings":
      case "navigation.keybindings": {
        const minted = !($.model.sessionId && $.model.sessionId !== "demo")
        const targetSessionId = minted ? mintFreshSessionId() : $.model.sessionId
        return $.evolve({
          sessionId: targetSessionId,
          ...(minted ? { unsavedDraftSessionId: targetSessionId } : {}),
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: targetSessionId } })),
            () => Component.noop
          ),
          PrefillComposerCommand.make({ text: "/settings" })
        )
      }
      case "voice.toggleDictation":
        return $.run(ToggleDictationCommand.make())
      case "voice.toggleLive":
        return $.run(ToggleLiveVoiceCommand.make())
      default: {
        const jumpSlot = threadJumpIndexFromCommand(command)
        if (jumpSlot !== null) {
          const convs =
            AsyncResult.isSuccess($.queries.mentionConversations) &&
            Array.isArray($.queries.mentionConversations.value?.conversations)
              ? $.queries.mentionConversations.value.conversations
              : []
          const ordered = orderThreadsForDirectJump(convs)
          const target = ordered[jumpSlot]
          if (!target) return $.model
          if (target.id === $.model.sessionId) {
            return $.evolve({
              mruThreadIds: recordMruThread($.model.mruThreadIds, target.id)
            })
          }
          const nextRoute = AppRoute.Conversation({ params: { id: target.id } })
          return $.evolve({
            route: nextRoute,
            sessionId: target.id,
            mruThreadIds: recordMruThread($.model.mruThreadIds, target.id),
            activeExternalSession: null,
            activeConversationArchived: Boolean(target.archived),
            findOpen: false,
            findQuery: "",
            findActiveIndex: 0,
            scrollToMessageIndex: null,
            pendingPrompt: null,
            pendingSteers: [],
            announcerPolite: `Switched to thread ${jumpSlot + 1}: ${target.title || target.id}.`
          }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
        }
        return $.model
      }
    }
  }
})
