import { Command, Component, Router, Subscription } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  detectDomFocusContext,
  focusWorkspaceLandmarkInDom,
  matchKeybindingCommand,
  nextWorkspaceLandmark,
  recordMruThread,
  resolveKeybindings,
  stepMruIndex,
  threadJumpIndexFromCommand,
  writeLocalKeybindingOverrides,
  type KeybindingContext,
  type WorkspaceLandmark
} from "@openagentsinc/shared/keybindings.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID } from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  type ActivityLogDisplayMode,
  nextActivityLogMode,
  ThreadUndoToastState,
  UNDO_TOAST_DURATION_MS,
  writeLocalActivityLogMode,
  writeLocalAnnouncerLevel,
  writeLocalAutoSettleDays,
  writeLocalMinimapEnabled
} from "@openagentsinc/shared/thread-hygiene.ts"
import { ApplyThemeCommand, resolveTheme } from "@openagentsinc/ui/tokens"
import type {
  KeybindingOverrideEntry,
  MruThreadSwitcherItem
} from "@openagentsinc/ui/workbench"
import {
  CreateConversationCommand,
  FocusComposerCommand
} from "../commands/SessionCommands.ts"
import type { SettingsSection } from "../pages/SettingsPage.ts"
import { PickLocalFolderCommand } from "../queries/DesktopQueries.ts"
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
  mintFreshSessionId,
  routeForSettingsSection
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

export const buildMruSwitcherItems = (
  mruThreadIds: ReadonlyArray<string>,
  currentSessionId: string,
  conversations: ReadonlyArray<ThreadJumpCandidate>
): Array<MruThreadSwitcherItem> => {
  const ordered = orderThreadsForDirectJump(conversations)
  const byId = new Map<string, ThreadJumpCandidate>()
  const slotById = new Map<string, number>()
  ordered.forEach((conv, idx) => {
    byId.set(conv.id, conv)
    if (idx < 9) slotById.set(conv.id, idx + 1)
  })
  for (const conv of conversations) {
    if (!byId.has(conv.id)) byId.set(conv.id, conv)
  }

  const normalizedMru =
    currentSessionId.trim().length > 0 && currentSessionId !== "demo"
      ? recordMruThread(mruThreadIds, currentSessionId)
      : [...mruThreadIds]

  const seen = new Set<string>()
  const items: Array<MruThreadSwitcherItem> = []
  const pushId = (id: string) => {
    if (id.length === 0 || id === "demo" || seen.has(id)) return
    seen.add(id)
    const conv = byId.get(id)
    const slot = slotById.get(id)
    items.push({
      id,
      title:
        conv?.title && conv.title.trim().length > 0
          ? conv.title.trim()
          : `Thread ${id.slice(0, 8)}`,
      ...(conv?.workspace ? { detail: conv.workspace } : {}),
      ...(id === currentSessionId ? { active: true } : {}),
      ...(conv?.pinned ? { pinned: true } : {}),
      ...(slot !== undefined ? { shortcutSlot: slot } : {})
    })
  }

  for (const id of normalizedMru) pushId(id)
  for (const conv of ordered) pushId(conv.id)
  return items
}

export const pickDefaultSplitThreadId = (
  currentSessionId: string,
  mruThreadIds: ReadonlyArray<string>,
  conversations: ReadonlyArray<ThreadJumpCandidate>
): string | null => {
  for (const id of mruThreadIds) {
    if (id.length > 0 && id !== "demo" && id !== currentSessionId) return id
  }
  const ordered = orderThreadsForDirectJump(conversations)
  for (const conv of ordered) {
    if (conv.id !== currentSessionId) return conv.id
  }
  return null
}

export const mruControlReleaseSubscription = Subscription.make(
  "openagents/MruControlRelease",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof document === "undefined") return undefined
        const onKeyUp = (ev: KeyboardEvent) => {
          if (ev.key === "Control") {
            Queue.offerUnsafe(queue, AppMessage.CommittedMruSwitcher({}))
          }
        }
        document.addEventListener("keyup", onKeyUp)
        return () => {
          document.removeEventListener("keyup", onKeyUp)
        }
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const isBrowserReservedTabShortcut = (ev: {
  readonly key: string
  readonly meta: boolean
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
}): boolean => {
  if (
    typeof window !== "undefined" &&
    typeof (window as unknown as { readonly openagentsDesktop?: unknown }).openagentsDesktop !==
      "undefined"
  ) {
    return false
  }
  const { key, meta, ctrl, alt, shift } = ev
  const lower = key.toLowerCase()
  // Cmd+1..9 (switch browser tab)
  if (meta && !ctrl && !alt && !shift && /^[1-9]$/.test(key)) return true
  // Cmd+Option+Left/Right (prev/next browser tab on macOS)
  if (meta && alt && !ctrl && !shift && (key === "ArrowLeft" || key === "ArrowRight")) return true
  // Cmd+Shift+[ / ] (prev/next browser tab) and Cmd+Shift+T (reopen closed tab)
  if (
    meta &&
    shift &&
    !ctrl &&
    !alt &&
    (key === "[" || key === "]" || key === "{" || key === "}" || lower === "t")
  ) {
    return true
  }
  // Ctrl+Tab / Ctrl+Shift+Tab (next/prev browser tab)
  if (ctrl && !meta && !alt && key === "Tab") return true
  return false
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
  if ((meta || ctrl) && shift && !alt && key.toLowerCase() === "k") {
    return AppMessage.OpenedBtw()
  }
  if (model.btwOpen) {
    if (key === "Escape") {
      return AppMessage.ClosedBtw()
    }
    return undefined
  }
  if (model.mruSwitcherOpen) {
    if (key === "Escape") {
      return AppMessage.CancelledMruSwitcher()
    }
    if (key === "Enter") {
      return AppMessage.CommittedMruSwitcher({})
    }
    if (key === "ArrowDown" || (ctrl && key.toLowerCase() === "tab" && !shift)) {
      return AppMessage.CycledMruSwitcher({ delta: 1 })
    }
    if (key === "ArrowUp" || (ctrl && key.toLowerCase() === "tab" && shift)) {
      return AppMessage.CycledMruSwitcher({ delta: -1 })
    }
    return undefined
  }
  const resolvedBindings = resolveKeybindings(
    overridesArrayToRecord(model.keybindingOverrides)
  )
  const domCtx = detectDomFocusContext()
  const ctx: KeybindingContext = {
    ...domCtx,
    threadOpen: isChatWorkspaceRoute(model.route),
    rightPanelOpen: false,
    paletteOpen: model.paletteOpen,
    modalOpen: model.paletteOpen || model.mruSwitcherOpen || model.btwOpen,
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
        const res = await fetch(url, {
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
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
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
        const res = await fetch(url, {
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
  ExecutedPaletteAction: ($, { action }) => {
    switch (action) {
      case "import-conversation":
        return $.evolve({
          paletteOpen: false,
          importModalOpen: true
        })
      case "new-chat": {
        const platform = AsyncResult.isSuccess($.queries.platform)
          ? $.queries.platform.value
          : PlatformCapabilities.detect()
        if (platform.local.nativeDesktopBridge) {
          return $.evolve({ paletteOpen: false }).run(
            Command.map(
              CreateConversationCommand.make({
                ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
                ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
              }),
              (result) => AppMessage.SettledNewConversation({ result })
            )
          )
        }
        const nextId = mintFreshSessionId()
        return $.evolve({
          sessionId: nextId,
          unsavedDraftSessionId: nextId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, nextId),
          activeExternalSession: null,
          paletteOpen: false,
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
      }
      case "manage-teams":
        return $.evolve({
          paletteOpen: false,
          invalidations: invalidateQueryDomains($.model.invalidations, ["teams"])
        }).run(Command.map(Router.push(AppRoute, AppRoute.Teams()), () => Component.noop))
      case "manage-projects":
        return $.evolve({
          paletteOpen: false,
          invalidations: invalidateQueryDomains($.model.invalidations, ["projects"])
        }).run(Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop))
      case "manage-environments":
        return $.evolve({
          paletteOpen: false,
          invalidations: invalidateQueryDomains($.model.invalidations, ["environments"])
        }).run(Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop))
      case "pick-local-folder":
        return $.evolve({ paletteOpen: false }).run(
          Command.map(PickLocalFolderCommand.make({}), (result) =>
            AppMessage.SettledPickFolder({ result })
          )
        )
      case "open-settings":
        return $.evolve({
          paletteOpen: false,
          invalidations: invalidateQueryDomains($.model.invalidations, ["balance"])
        }).run(Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop))
      case "open-keybindings":
        return $.evolve({ paletteOpen: false }).run(
          Command.map(
            Router.push(AppRoute, AppRoute.SettingsKeybindings()),
            () => Component.noop
          )
        )
      case "open-credits":
        return $.evolve({
          paletteOpen: false,
          invalidations: invalidateQueryDomains($.model.invalidations, ["balance"])
        }).run(Command.map(Router.push(AppRoute, AppRoute.SettingsUsage()), () => Component.noop))
      case "toggle-sidebar":
        return $.evolve({ paletteOpen: false, sidebarOpen: !$.model.sidebarOpen })
      case "toggle-terminal-drawer":
        return $.evolve({
          paletteOpen: false,
          terminalDrawerOpen: !$.model.terminalDrawerOpen
        })
      case "open-btw":
        return $.evolve({
          paletteOpen: false,
          btwOpen: true,
          btwError: ""
        })
      case "compact-session": {
        const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
        const msgs = (snap?.messages ?? []).map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text
        }))
        return $.evolve({ paletteOpen: false, announcerPolite: "Compacting session context…" }).run(
          CompactWebSessionCmd.make({
            model: $.model.model || "google/gemini-4-neon",
            messages: msgs
          })
        )
      }
      case "export-transcript": {
        const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
        const msgs = (snap?.messages ?? []).map((m) => ({
          id: m.id,
          role: m.role,
          text: m.text
        }))
        return $.evolve({ paletteOpen: false }).run(
          ExportWebTranscriptCmd.make({
            sessionId: $.model.sessionId,
            model: $.model.model || "google/gemini-4-neon",
            messages: msgs
          })
        )
      }
      case "export-diagnostics": {
        const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
        return $.evolve({ paletteOpen: false }).run(
          ExportWebDiagnosticsCmd.make({
            sessionId: $.model.sessionId,
            model: $.model.model || "google/gemini-4-neon",
            executionMode: $.model.executionMode,
            messageCount: snap?.messages.length ?? 0
          })
        )
      }
      case "toggle-split-compare": {
        if ($.model.splitThreadId !== null) {
          return $.evolve({
            paletteOpen: false,
            splitThreadId: null,
            announcerPolite: "Closed split-thread compare."
          })
        }
        const convs =
          AsyncResult.isSuccess($.queries.mentionConversations) &&
          Array.isArray($.queries.mentionConversations.value?.conversations)
            ? $.queries.mentionConversations.value.conversations
            : []
        const candidate = pickDefaultSplitThreadId(
          $.model.sessionId,
          $.model.mruThreadIds,
          convs
        )
        if (!candidate) {
          return $.evolve({
            paletteOpen: false,
            announcerPolite: "Open at least two threads to compare side-by-side."
          })
        }
        return $.evolve({
          paletteOpen: false,
          splitThreadId: candidate,
          announcerPolite: "Opened split-thread compare."
        })
      }
      case "find-in-thread":
        return $.evolve({
          paletteOpen: false,
          findOpen: true,
          announcerPolite: "Opened find in thread."
        }).run(FocusFindInputCmd.make())
      case "toggle-minimap": {
        const next = !$.model.minimapEnabled
        writeLocalMinimapEnabled(next)
        return $.evolve({
          paletteOpen: false,
          minimapEnabled: next,
          announcerPolite: next ? "Timeline minimap shown." : "Timeline minimap hidden."
        })
      }
      case "cycle-activity-mode": {
        const next = nextActivityLogMode($.model.activityLogMode)
        writeLocalActivityLogMode(next)
        return $.evolve({
          paletteOpen: false,
          activityLogMode: next,
          ...buildZenTransitionPatch($.model, next),
          announcerPolite: `Activity log mode: ${next}.`
        })
      }
      case "toggle-zen-mode": {
        const isZen = $.model.activityLogMode === "zen"
        const next: ActivityLogDisplayMode = isZen ? "show_all" : "zen"
        writeLocalActivityLogMode(next)
        return $.evolve({
          paletteOpen: false,
          activityLogMode: next,
          ...buildZenTransitionPatch($.model, next),
          announcerPolite: isZen ? "Exited Zen mode." : "Entered Zen mode."
        })
      }
      case "fork-thread":
        return $.evolve({ paletteOpen: false, announcerPolite: "Forking conversation…" }).run(
          ForkConversationCmd.make({ sessionId: $.model.sessionId })
        )
      case "settle-thread": {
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
          paletteOpen: false,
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
      case "snooze-thread-1h": {
        const now = Date.now()
        const toast: ThreadUndoToastState = {
          id: `undo-snooze-${$.model.sessionId}-${now}`,
          conversationId: $.model.sessionId,
          title: $.model.sessionId,
          action: "snooze",
          label: "Snoozed current thread for 1 hour",
          createdAtMs: now,
          expiresAtMs: now + UNDO_TOAST_DURATION_MS
        }
        return $.evolve({
          paletteOpen: false,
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
      case "archive-thread": {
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
          paletteOpen: false,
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
      case "undo-thread-action": {
        if (!$.model.undoToast || $.model.undoBusy) return $.evolve({ paletteOpen: false })
        return $.evolve({ paletteOpen: false, undoBusy: true }).run(
          UndoThreadActionCmd.make({ toast: $.model.undoToast })
        )
      }
      case "focus-next-landmark":
      case "focus-prev-landmark": {
        const target = nextWorkspaceLandmark(
          ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
          action === "focus-next-landmark" ? "next" : "previous",
          computeVisibleLandmarks($.model)
        )
        if (!target) return $.evolve({ paletteOpen: false })
        return $.evolve({
          paletteOpen: false,
          focusedLandmark: target,
          announcerPolite: `Focused ${target.replace("-", " ")}.`
        }).run(FocusLandmarkCmd.make({ landmark: target }))
      }
      case "mode-ask":
        return $.evolve({ paletteOpen: false, executionMode: "ask", gated: true })
      case "mode-plan":
        return $.evolve({ paletteOpen: false, executionMode: "plan", gated: true })
      case "mode-auto":
        return $.evolve({ paletteOpen: false, executionMode: "auto", gated: false })
      case "model-neon":
        return $.evolve({
          paletteOpen: false,
          model: "google/gemini-4-neon",
          providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
          harness: "oa-worker",
          announcerPolite: "Switched model to Gemini 4 Neon."
        })
      case "model-carbon":
        return $.evolve({
          paletteOpen: false,
          model: "google/gemini-4-carbon",
          providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
          harness: "oa-worker",
          announcerPolite: "Switched model to Gemini 4 Carbon."
        })
      case "model-hydrogen":
        return $.evolve({
          paletteOpen: false,
          model: "google/gemini-4-hydrogen",
          providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
          harness: "oa-worker",
          announcerPolite: "Switched model to Gemini 4 Hydrogen."
        })
      case "toggle-dictation":
        return $.evolve({ paletteOpen: false }).run(ToggleDictationCommand.make())
      case "toggle-live-voice":
        return $.evolve({ paletteOpen: false }).run(ToggleLiveVoiceCommand.make())
      case "toggle-theme": {
        const next = resolveTheme($.model.theme) === "dark" ? ("light" as const) : ("dark" as const)
        return $.evolve({ paletteOpen: false, theme: next }).run(
          ApplyThemeCommand.make({ theme: next })
        )
      }
    }
  },
  SelectedPaletteSetting: ($, { section }) => {
    const sec: SettingsSection =
      section === "keybindings" ||
      section === "accounts" ||
      section === "notifications" ||
      section === "voice" ||
      section === "usage"
        ? section
        : "general"
    return $.evolve({ paletteOpen: false }).run(
      Command.map(Router.push(AppRoute, routeForSettingsSection(sec)), () => Component.noop)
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
  JumpedMinimapMessage: ($, { messageId, messageIndex }) =>
    $.evolve({
      activeMinimapMessageId: messageId,
      scrollToMessageIndex: messageIndex,
      announcerPolite: `Jumped to message ${messageIndex + 1}.`
    }),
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
  ChangedMinimapEnabled: ($, { enabled }) => {
    writeLocalMinimapEnabled(enabled)
    return $.evolve({
      minimapEnabled: enabled,
      announcerPolite: enabled ? "Timeline minimap enabled." : "Timeline minimap disabled."
    })
  },
  ChangedAutoSettleDays: ($, { days }) => {
    writeLocalAutoSettleDays(days)
    return $.evolve({ autoSettleInactiveDays: days })
  },
  RequestedRunAutoSettle: ($) =>
    $.run(
      PostThreadHygieneCmd.make({
        url: "/api/sessions/auto-settle",
        bodyJson: JSON.stringify({ inactiveDays: $.model.autoSettleInactiveDays }),
        successMessage: "Auto-settle sweep completed."
      })
    ),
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
      case "commandPalette.toggle":
        return $.evolve({ paletteOpen: !$.model.paletteOpen })
      case "sidebar.toggle":
        return $.evolve({ sidebarOpen: !$.model.sidebarOpen })
      case "sideChat.open":
        return $.evolve({ btwOpen: true, btwError: "" })
      case "terminal.toggle":
        return $.evolve({ terminalDrawerOpen: !$.model.terminalDrawerOpen })
      case "chat.new": {
        const nextId = mintFreshSessionId()
        return $.evolve({
          sessionId: nextId,
          unsavedDraftSessionId: nextId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, nextId),
          activeConversationArchived: false,
          activeExternalSession: null,
          paletteOpen: false,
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
          label: "Snoozed current thread for 1 hour",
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
      case "timeline.toggleMinimap": {
        const next = !$.model.minimapEnabled
        writeLocalMinimapEnabled(next)
        return $.evolve({
          minimapEnabled: next,
          announcerPolite: next ? "Timeline minimap shown." : "Timeline minimap hidden."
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
        return $.run(Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop))
      case "navigation.teams":
        return $.run(Command.map(Router.push(AppRoute, AppRoute.Teams()), () => Component.noop))
      case "navigation.environments":
        return $.run(
          Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop)
        )
      case "navigation.settings":
        return $.run(Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop))
      case "navigation.keybindings":
        return $.run(
          Command.map(Router.push(AppRoute, AppRoute.SettingsKeybindings()), () => Component.noop)
        )
      case "voice.toggleDictation":
        return $.run(ToggleDictationCommand.make())
      case "voice.toggleLive":
        return $.run(ToggleLiveVoiceCommand.make())
      case "theme.toggle": {
        const next = resolveTheme($.model.theme) === "dark" ? ("light" as const) : ("dark" as const)
        return $.evolve({ theme: next }).run(ApplyThemeCommand.make({ theme: next }))
      }
      case "thread.mruNext":
      case "thread.mruPrevious": {
        const convs =
          AsyncResult.isSuccess($.queries.mentionConversations) &&
          Array.isArray($.queries.mentionConversations.value?.conversations)
            ? $.queries.mentionConversations.value.conversations
            : []
        const items = buildMruSwitcherItems($.model.mruThreadIds, $.model.sessionId, convs)
        const delta: 1 | -1 = command === "thread.mruNext" ? 1 : -1
        const nextIdx = $.model.mruSwitcherOpen
          ? stepMruIndex($.model.mruSwitcherIndex, items.length, delta)
          : delta === 1
            ? items.length > 1
              ? 1
              : 0
            : Math.max(0, items.length - 1)
        return $.evolve({
          mruSwitcherOpen: true,
          mruSwitcherIndex: nextIdx,
          paletteOpen: false,
          announcerPolite: "Opened recent thread switcher."
        })
      }
      case "thread.toggleSplitCompare": {
        if ($.model.splitThreadId !== null) {
          return $.evolve({
            splitThreadId: null,
            announcerPolite: "Closed split-thread compare."
          })
        }
        const convs =
          AsyncResult.isSuccess($.queries.mentionConversations) &&
          Array.isArray($.queries.mentionConversations.value?.conversations)
            ? $.queries.mentionConversations.value.conversations
            : []
        const candidate = pickDefaultSplitThreadId(
          $.model.sessionId,
          $.model.mruThreadIds,
          convs
        )
        if (!candidate) {
          return $.evolve({
            announcerPolite: "Open at least two threads to compare side-by-side."
          })
        }
        return $.evolve({
          splitThreadId: candidate,
          announcerPolite: "Opened split-thread compare."
        })
      }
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
              mruThreadIds: recordMruThread($.model.mruThreadIds, target.id),
              mruSwitcherOpen: false
            })
          }
          const nextRoute = AppRoute.Conversation({ params: { id: target.id } })
          return $.evolve({
            route: nextRoute,
            sessionId: target.id,
            mruThreadIds: recordMruThread($.model.mruThreadIds, target.id),
            ...(target.id === $.model.splitThreadId ? { splitThreadId: null } : {}),
            mruSwitcherOpen: false,
            paletteOpen: false,
            activeExternalSession: null,
            activeConversationArchived: Boolean(target.archived),
            findOpen: false,
            findQuery: "",
            findActiveIndex: 0,
            scrollToMessageIndex: null,
            activeMinimapMessageId: null,
            pendingPrompt: null,
            pendingSteers: [],
            announcerPolite: `Switched to thread ${jumpSlot + 1}: ${target.title || target.id}.`
          }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
        }
        return $.model
      }
    }
  },
  CycledMruSwitcher: ($, { delta }) => {
    const convs =
      AsyncResult.isSuccess($.queries.mentionConversations) &&
      Array.isArray($.queries.mentionConversations.value?.conversations)
        ? $.queries.mentionConversations.value.conversations
        : []
    const items = buildMruSwitcherItems($.model.mruThreadIds, $.model.sessionId, convs)
    return $.evolve({
      mruSwitcherOpen: true,
      mruSwitcherIndex: stepMruIndex($.model.mruSwitcherIndex, items.length, delta)
    })
  },
  HighlightedMruIndex: ($, { index }) =>
    $.evolve({ mruSwitcherIndex: Math.max(0, index) }),
  CommittedMruSwitcher: ($, { id }) => {
    if (!$.model.mruSwitcherOpen) return $.model
    const convs =
      AsyncResult.isSuccess($.queries.mentionConversations) &&
      Array.isArray($.queries.mentionConversations.value?.conversations)
        ? $.queries.mentionConversations.value.conversations
        : []
    const items = buildMruSwitcherItems($.model.mruThreadIds, $.model.sessionId, convs)
    const safeIdx =
      items.length > 0
        ? Math.max(0, Math.min(items.length - 1, $.model.mruSwitcherIndex))
        : 0
    const targetId = id?.trim() || items[safeIdx]?.id || null
    if (!targetId || targetId === $.model.sessionId) {
      return $.evolve({
        mruSwitcherOpen: false,
        mruSwitcherIndex: 0,
        ...(targetId ? { mruThreadIds: recordMruThread($.model.mruThreadIds, targetId) } : {})
      })
    }
    const nextRoute = AppRoute.Conversation({ params: { id: targetId } })
    return $.evolve({
      route: nextRoute,
      sessionId: targetId,
      mruThreadIds: recordMruThread($.model.mruThreadIds, targetId),
      ...(targetId === $.model.splitThreadId ? { splitThreadId: null } : {}),
      mruSwitcherOpen: false,
      mruSwitcherIndex: 0,
      paletteOpen: false,
      activeExternalSession: null,
      findOpen: false,
      findQuery: "",
      findActiveIndex: 0,
      scrollToMessageIndex: null,
      activeMinimapMessageId: null,
      pendingPrompt: null,
      pendingSteers: [],
      announcerPolite: `Switched to recent thread ${items.find((i) => i.id === targetId)?.title ?? targetId}.`
    }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
  },
  CancelledMruSwitcher: ($) =>
    $.evolve({ mruSwitcherOpen: false, mruSwitcherIndex: 0 }),
  ToggledSplitThreadCompare: ($) => {
    if ($.model.splitThreadId !== null) {
      return $.evolve({
        splitThreadId: null,
        announcerPolite: "Closed split-thread compare."
      })
    }
    const convs =
      AsyncResult.isSuccess($.queries.mentionConversations) &&
      Array.isArray($.queries.mentionConversations.value?.conversations)
        ? $.queries.mentionConversations.value.conversations
        : []
    const candidate = pickDefaultSplitThreadId(
      $.model.sessionId,
      $.model.mruThreadIds,
      convs
    )
    if (!candidate) {
      return $.evolve({
        announcerPolite: "Open at least two threads to compare side-by-side."
      })
    }
    return $.evolve({
      splitThreadId: candidate,
      announcerPolite: "Opened split-thread compare."
    })
  },
  SelectedSplitThread: ($, { threadId }) => {
    const clean = threadId.trim()
    if (clean.length === 0 || clean === $.model.sessionId) return $.model
    return $.evolve({ splitThreadId: clean })
  },
  SwappedSplitThreads: ($) => {
    const secondary = $.model.splitThreadId
    const primary = $.model.sessionId
    if (!secondary || !primary || secondary === primary) return $.model
    const nextRoute = AppRoute.Conversation({ params: { id: secondary } })
    return $.evolve({
      route: nextRoute,
      sessionId: secondary,
      splitThreadId: primary,
      mruThreadIds: recordMruThread($.model.mruThreadIds, secondary),
      pendingPrompt: null,
      pendingSteers: [],
      announcerPolite: "Swapped split-compare threads."
    }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
  },
  ClosedSplitThread: ($) =>
    $.evolve({
      splitThreadId: null,
      announcerPolite: "Closed split-thread compare."
    })
})
