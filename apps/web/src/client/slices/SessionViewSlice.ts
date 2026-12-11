import { Command, Component, Mount, Subscription } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import { McpElicitationResolvedState } from "@openagentsinc/ui/ai"
import { type MenuActionItem } from "@openagentsinc/ui/primitives"
import { renderChatAppShellHeader } from "../shell/ChatAppShell.ts"
import {
  computeNextRaisedCapMicros,
  deriveConversationRsiLoopSnapshot,
  type RsiClientLoopOverride
} from "../components/rsiSidebarBridge.ts"
import { RsiCardActionClient } from "../services/RsiCardActionClient.ts"
import { CallMcpAppToolCommand, CreateConversationCommand, FocusComposerCommand, OpenExternalLinkCommand, PersistWorkspaceContextCommand, PrefillComposerCommand, RespondMcpElicitationCommand, StartTurnCommand, SteerCommand } from "../commands/SessionCommands.ts"
import { TeamDocsPage } from "../pages/TeamDocsPage.ts"
import { copyTextToClipboard } from "../services/WebIdeBridge.ts"
import type { AuthStatusResult } from "../queries/WorkspaceQueries.ts"
import { triggerMobileHaptic } from "../services/MobileBridge.ts"
import { getDefaultOfflineOutbox } from "../services/OfflineOutbox.ts"
import { AppMessage, type AppModel, type AppViewH, defineAppUpdateHandlers, type DesktopHostSelectSummary, invalidateQueryDomains } from "./AppTypes.ts"

export const offlineOutboxSubscription = Subscription.make(
  "openagents/AppOfflineOutbox",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const outbox = getDefaultOfflineOutbox()
        const emitSnap = () => {
          const snap = outbox.getSnapshot()
          Queue.offerUnsafe(
            queue,
            AppMessage.ReceivedOutboxSnapshot({
              online: snap.online,
              syncing: snap.syncing,
              items: [...snap.summaries]
            })
          )
        }
        emitSnap()
        return outbox.subscribe((snap) => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ReceivedOutboxSnapshot({
              online: snap.online,
              syncing: snap.syncing,
              items: [...snap.summaries]
            })
          )
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

export const FlushOfflineOutboxCommand = Command.make(
  "openagents/AppFlushOutbox",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().flush({ forceRetry: true })
      return Component.noop
    })
)

export const RetryOfflineOutboxItemCommand = Command.make(
  "openagents/AppRetryOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().retryEntry(id)
      return Component.noop
    })
)

export const DiscardOfflineOutboxItemCommand = Command.make(
  "openagents/AppDiscardOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().discardEntry(id)
      return Component.noop
    })
)

export const AttachSidebarResize = Mount.makeStream(
  "AttachSidebarResize",
  { args: {} },
  (node: HTMLElement) =>
    Stream.callback<"collapse">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const STORAGE_KEY = "oa.sidebar.width.v1"
          const DEFAULT_WIDTH = 244
          const MIN_WIDTH = 216
          const MAX_WIDTH = 340
          const COLLAPSE_THRESHOLD = 132

          const shell = node.closest('[data-slot="workspace-shell"]') as HTMLElement | null
          const applyWidth = (px: number) => {
            document.documentElement.style.setProperty("--oa-sidebar-width", `${px}px`)
          }
          try {
            const rawSaved = window.localStorage.getItem(STORAGE_KEY)
            if (rawSaved !== null) {
              const saved = Number(rawSaved)
              if (Number.isFinite(saved) && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
                applyWidth(Math.round(saved))
              } else {
                window.localStorage.removeItem(STORAGE_KEY)
                document.documentElement.style.removeProperty("--oa-sidebar-width")
              }
            }
          } catch {
            // ignore storage errors
          }

          let activePointer: number | null = null
          let lastValidWidth = DEFAULT_WIDTH

          const endDrag = () => {
            activePointer = null
            node.removeAttribute("data-dragging")
            document.body.style.cursor = ""
            document.body.style.userSelect = ""
          }

          const onPointerDown = (ev: PointerEvent) => {
            if (ev.button !== 0) return
            ev.preventDefault()
            activePointer = ev.pointerId
            const sidebar = shell?.querySelector('[data-slot="sidebar"]') as HTMLElement | null
            if (sidebar) {
              const rect = sidebar.getBoundingClientRect()
              if (rect.width >= MIN_WIDTH) lastValidWidth = Math.round(rect.width)
            }
            node.setAttribute("data-dragging", "true")
            document.body.style.cursor = "col-resize"
            document.body.style.userSelect = "none"
            node.setPointerCapture(ev.pointerId)
          }

          const onPointerMove = (ev: PointerEvent) => {
            if (activePointer !== ev.pointerId) return
            const shellLeft = shell ? shell.getBoundingClientRect().left : 0
            const rawWidth = ev.clientX - shellLeft
            if (rawWidth < COLLAPSE_THRESHOLD) {
              applyWidth(lastValidWidth)
              if (node.hasPointerCapture(ev.pointerId)) {
                node.releasePointerCapture(ev.pointerId)
              }
              endDrag()
              Queue.offerUnsafe(queue, "collapse")
              return
            }
            const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(rawWidth)))
            lastValidWidth = clamped
            applyWidth(clamped)
          }

          const onPointerUp = (ev: PointerEvent) => {
            if (activePointer !== ev.pointerId) return
            if (node.hasPointerCapture(ev.pointerId)) {
              node.releasePointerCapture(ev.pointerId)
            }
            endDrag()
            try {
              window.localStorage.setItem(STORAGE_KEY, String(lastValidWidth))
            } catch {
              // ignore storage errors
            }
          }

          const onDoubleClick = () => {
            lastValidWidth = DEFAULT_WIDTH
            applyWidth(DEFAULT_WIDTH)
            try {
              window.localStorage.removeItem(STORAGE_KEY)
            } catch {
              // ignore storage errors
            }
          }

          node.addEventListener("pointerdown", onPointerDown)
          node.addEventListener("pointermove", onPointerMove)
          node.addEventListener("pointerup", onPointerUp)
          node.addEventListener("pointercancel", onPointerUp)
          node.addEventListener("dblclick", onDoubleClick)
          return () => {
            endDrag()
            node.removeEventListener("pointerdown", onPointerDown)
            node.removeEventListener("pointermove", onPointerMove)
            node.removeEventListener("pointerup", onPointerUp)
            node.removeEventListener("pointercancel", onPointerUp)
            node.removeEventListener("dblclick", onDoubleClick)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const sessionViewUpdateHandlers = defineAppUpdateHandlers({
  ReceivedOutboxSnapshot: ($, { online, syncing, items }) =>
    $.evolve({
      outboxOnline: online,
      outboxSyncing: syncing,
      outboxItems: [...items]
    }),
  ClickedSyncOutbox: ($) => $.run(FlushOfflineOutboxCommand.make()),
  ClickedRetryOutboxItem: ($, { id }) =>
    $.run(RetryOfflineOutboxItemCommand.make({ id })),
  ClickedDiscardOutboxItem: ($, { id }) =>
    $.run(DiscardOfflineOutboxItemCommand.make({ id })),
  SubmittedComposerTask: ($, { task, attachments, fileAttachments, contextChips, messageCount }) => {
    triggerMobileHaptic("light")
    const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
    const acctKey = auth?.accountId ?? auth?.email ?? null
    const evolved = $.evolve({
      unsavedDraftSessionId: null,
      ...(messageCount === 0
        ? { invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]) }
        : {}),
      pendingPrompt: {
        sessionId: $.model.sessionId,
        text: task,
        ...(attachments !== undefined && attachments.length > 0
          ? { attachments: [...attachments] }
          : {}),
        ...(fileAttachments !== undefined && fileAttachments.length > 0
          ? { fileAttachments: [...fileAttachments] }
          : {}),
        ...(contextChips !== undefined && contextChips.length > 0
          ? { contextChips: [...contextChips] }
          : {}),
        minCount: messageCount
      },
      pendingSteers: [],
      dismissedWorkerError: null,
      dismissedStreamError: null
    })
    return $.model.activeEnvId
      ? evolved.run(
          PersistWorkspaceContextCommand.make({
            activeTeamId: $.model.activeTeamId,
            activeProjectId: $.model.activeProjectId,
            activeEnvId: $.model.activeEnvId,
            sessionId: $.model.sessionId,
            accountId: acctKey
          })
        )
      : evolved
  },
  SubmittedComposerSteer: ($, { steer, messageCount }) => {
    triggerMobileHaptic("light")
    return $.evolve({
      pendingSteers: [
        ...$.model.pendingSteers.filter((p) => p.sessionId === $.model.sessionId),
        {
          sessionId: $.model.sessionId,
          text: steer,
          minCount: messageCount
        }
      ]
    })
  },
  ChangedDispatchMode: ($, { mode }) => $.evolve({ dispatchMode: mode }),
  UpdatedStashEntries: ($, { entries }) => $.evolve({ stashEntries: [...entries] }),
  ExecutedSlashCommand: ($, { command, args, messageCount }) => {
    if (command === "plan") {
      return $.evolve({ executionMode: "plan" as const, gated: true })
    }
    if (command === "model") {
      if (args.trim().length > 0) {
        return $.evolve({ model: args.trim() })
      }
      return $.model
    }
    if (command === "clear") {
      return $.run(
        Command.map(
          CreateConversationCommand.make({
            ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
            ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
          }),
          (result) => AppMessage.SettledNewConversation({ result })
        )
      )
    }
    if (command === "docs") {
      const trimmed = args.trim()
      if (trimmed.length === 0) {
        if ($.model.activeTeamId !== null) {
          return $.run(
            Command.map(
              CreateConversationCommand.make({ teamId: $.model.activeTeamId }),
              () => Component.noop
            )
          )
        }
        return $.model
      }
      const docPrompt = [
        `Create or update a living team doc using the OpenAgents Docs tools (\`openagents.docs.create\` / \`openagents.docs.edit\` / \`openagents.docs.get\` via the \`openagents-gateway\` MCP server or \`oa-mcp call openagents.docs.<op> '<json>'\`).`,
        $.model.activeTeamId ? `Target teamId: ${$.model.activeTeamId}.` : "Ask which team to publish into if none is active.",
        `Request: ${trimmed}`,
        `Use concise clarifying questions only if essential, otherwise draft or edit immediately with Markdown and share the returned /teams/<teamId>/docs/<docId> link.`
      ]
        .filter((line) => line.length > 0)
        .join("\n")
      const startCmd = Command.map(
        StartTurnCommand.make({
          sessionId: $.model.sessionId,
          task: docPrompt,
          model: $.model.model,
          effort: $.model.effort,
          gated: $.model.gated,
          mode: $.model.executionMode,
          ...($.model.activeEnvId ? { environmentId: $.model.activeEnvId } : {}),
          ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
          ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
        }),
        () => Component.noop
      )
      return $.evolve({
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: `/docs ${trimmed}`,
          minCount: messageCount
        },
        pendingSteers: []
      }).run(startCmd)
    }
    if (command === "settings") {
      const trimmed = args.trim()
      const settingsTask = trimmed.length > 0 ? `/settings ${trimmed}` : "/settings"
      const startCmd = Command.map(
        StartTurnCommand.make({
          sessionId: $.model.sessionId,
          task: settingsTask,
          model: $.model.model,
          effort: $.model.effort,
          gated: $.model.gated,
          mode: $.model.executionMode,
          ...($.model.activeEnvId ? { environmentId: $.model.activeEnvId } : {}),
          ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
          ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
        }),
        () => Component.noop
      )
      return $.evolve({
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: settingsTask,
          minCount: messageCount
        },
        pendingSteers: []
      }).run(startCmd)
    }
    if (command === "rsi") {
      const trimmed = args.trim()
      const rsiTask = trimmed.length > 0 ? `/rsi ${trimmed}` : "/rsi"
      const startCmd = Command.map(
        StartTurnCommand.make({
          sessionId: $.model.sessionId,
          task: rsiTask,
          model: $.model.model,
          effort: $.model.effort,
          gated: $.model.gated,
          mode: $.model.executionMode,
          ...($.model.activeEnvId ? { environmentId: $.model.activeEnvId } : {}),
          ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
          ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
        }),
        () => Component.noop
      )
      return $.evolve({
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: rsiTask,
          minCount: messageCount
        },
        pendingSteers: []
      }).run(startCmd)
    }
    if (command === "compact") {
      const compactTask =
        args.trim().length > 0
          ? `Summarize and compact the key context, decisions, and current state from this conversation. Focus on: ${args.trim()}`
          : "Summarize and compact the key context, decisions, and current state from this conversation so we can continue cleanly."
      const startCmd = Command.map(
        StartTurnCommand.make({
          sessionId: $.model.sessionId,
          task: compactTask,
          model: $.model.model,
          effort: $.model.effort,
          gated: $.model.gated,
          mode: $.model.executionMode,
          ...($.model.activeEnvId ? { environmentId: $.model.activeEnvId } : {}),
          ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
          ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
        }),
        () => Component.noop
      )
      return $.evolve({
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: compactTask,
          minCount: messageCount
        },
        pendingSteers: []
      }).run(startCmd)
    }
    return $.model
  },
  EditedPrompt: ($, { text }) =>
    $.run(PrefillComposerCommand.make({ text })),
  DismissedWorkerError: ($, { error }) =>
    $.evolve({ dismissedWorkerError: error }),
  DismissedStreamError: ($, { error }) =>
    $.evolve({ dismissedStreamError: error }),
  DismissedEmptySuggestion: ($, { id }) =>
    $.model.dismissedSuggestionIds.includes(id)
      ? $.model
      : $.evolve({ dismissedSuggestionIds: [...$.model.dismissedSuggestionIds, id] }),
  ChangedComposerError: ($, { hasError }) =>
    $.evolve({ composerHasError: hasError }),
  PickedSuggestion: ($, { prompt, environmentId, repos, setupCommand, messageCount }) =>
    $.model.sessionId.length > 0
      ? $.evolve({
          unsavedDraftSessionId: null,
          invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
          dismissedWorkerError: null,
          dismissedStreamError: null,
          pendingPrompt: {
            sessionId: $.model.sessionId,
            text: prompt,
            minCount: messageCount
          }
        }).run(
          Command.map(
            StartTurnCommand.make({
              sessionId: $.model.sessionId,
              task: prompt,
              model: $.model.model,
              effort: $.model.effort,
              gated: $.model.gated,
              mode: $.model.executionMode,
              environmentId,
              teamId: $.model.activeTeamId ?? undefined,
              projectId: $.model.activeProjectId ?? undefined,
              repos: [...repos],
              setupCommand: setupCommand || undefined
            }),
            () => Component.noop
          ),
          ...($.model.isMobile ? [] : [FocusComposerCommand.make()])
        )
      : $.model,
  DecidedMcpElicitation: (
    $,
    {
      messageId,
      requestKey,
      mode,
      action,
      contentJson,
      connectorId,
      toolName,
      requestState,
      toolArgumentsJson,
      projectId,
      running,
      activeTurn
    }
  ) => {
    const stateKey = `${messageId}:${requestKey}`
    const nextErrors = { ...$.model.mcpElicitationErrors }
    delete nextErrors[stateKey]
    const targetProjectId = projectId ?? $.model.activeProjectId ?? undefined
    return $.evolve({
      submittingMcpElicitationKey: stateKey,
      mcpElicitationErrors: nextErrors
    }).run(
      Command.map(
        RespondMcpElicitationCommand.make({
          sessionId: $.model.sessionId,
          ...(targetProjectId !== undefined ? { projectId: targetProjectId } : {}),
          ...(connectorId !== undefined ? { connectorId } : {}),
          ...(toolName !== undefined ? { toolName } : {}),
          requestKey,
          mode,
          action,
          ...(contentJson !== undefined ? { contentJson } : {}),
          ...(requestState !== undefined ? { requestState } : {}),
          ...(toolArgumentsJson !== undefined ? { toolArgumentsJson } : {}),
          running,
          activeTurn
        }),
        (result) =>
          AppMessage.SettledMcpElicitation({
            stateKey,
            mode,
            action,
            result
          })
      )
    )
  },
  SettledMcpElicitation: ($, { stateKey, mode, action, result }) => {
    const clearSubmitting =
      $.model.submittingMcpElicitationKey === stateKey
        ? null
        : $.model.submittingMcpElicitationKey
    if (result._tag === "Ok") {
      const nextResolved: McpElicitationResolvedState =
        mode === "oauth" && action === "accept"
          ? "signed_in"
          : action === "accept"
            ? "accepted"
            : action === "decline"
              ? "declined"
              : "cancelled"
      const nextErrors = { ...$.model.mcpElicitationErrors }
      delete nextErrors[stateKey]
      return $.evolve({
        submittingMcpElicitationKey: clearSubmitting,
        resolvedMcpElicitations: {
          ...$.model.resolvedMcpElicitations,
          [stateKey]: nextResolved
        },
        mcpElicitationErrors: nextErrors
      })
    }
    return $.evolve({
      submittingMcpElicitationKey: clearSubmitting,
      mcpElicitationErrors: {
        ...$.model.mcpElicitationErrors,
        [stateKey]: result.message
      }
    })
  },
  RequestedMcpAppToolCall: (
    $,
    { connectorId, toolName, argumentsJson, projectId, running, activeTurn }
  ) => {
    const targetProjectId = projectId ?? $.model.activeProjectId ?? undefined
    return $.run(
      Command.map(
        CallMcpAppToolCommand.make({
          sessionId: $.model.sessionId,
          ...(targetProjectId !== undefined ? { projectId: targetProjectId } : {}),
          ...(connectorId !== undefined ? { connectorId } : {}),
          toolName,
          argumentsJson,
          running,
          activeTurn
        }),
        () => Component.noop
      )
    )
  },
  SentMcpAppMessage: (
    $,
    {
      text,
      environmentId,
      repos,
      setupCommand,
      projectId,
      running,
      activeTurn,
      messageCount
    }
  ) => {
    const cleaned = text.trim()
    if (cleaned.length === 0 || $.model.sessionId.length === 0) return $.model
    if (running) {
      return $.evolve({
        pendingSteers: [
          ...$.model.pendingSteers.filter((p) => p.sessionId === $.model.sessionId),
          {
            sessionId: $.model.sessionId,
            text: cleaned,
            minCount: messageCount
          }
        ]
      }).run(
        Command.map(
          SteerCommand.make({
            sessionId: $.model.sessionId,
            steer: cleaned,
            turn: activeTurn > 0 ? activeTurn : 1
          }),
          () => Component.noop
        )
      )
    }
    const targetProjectId = projectId ?? $.model.activeProjectId ?? undefined
    return $.evolve({
      unsavedDraftSessionId: null,
      invalidations: invalidateQueryDomains($.model.invalidations, ["sidebar"]),
      dismissedWorkerError: null,
      dismissedStreamError: null,
      pendingPrompt: {
        sessionId: $.model.sessionId,
        text: cleaned,
        minCount: messageCount
      }
    }).run(
      Command.map(
        StartTurnCommand.make({
          sessionId: $.model.sessionId,
          task: cleaned,
          model: $.model.model,
          effort: $.model.effort,
          gated: $.model.gated,
          mode: $.model.executionMode,
          environmentId,
          teamId: $.model.activeTeamId ?? undefined,
          projectId: targetProjectId,
          repos: [...repos],
          setupCommand: setupCommand || undefined
        }),
        () => Component.noop
      )
    )
  },
  RequestedMcpAppOpenLink: ($, { url }) =>
    $.run(OpenExternalLinkCommand.make({ url })),
  RequestedCopyChat: ($, { text }) => $.run(CopyChatTextCmd.make({ text })),
  RequestedOpenPath: ($, { url }) => $.run(AssignLocationCmd.make({ url })),
  ToggledThreadRightSidebar: ($) =>
    $.evolve({ threadRightSidebarOpen: !$.model.threadRightSidebarOpen }),
  ToggledApprovalsDrawer: ($) =>
    $.evolve({ approvalsDrawerOpen: !$.model.approvalsDrawerOpen }),
  SelectedRsiPresetCap: ($, { loopId, capMicros }) => {
    const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
    const nextOverrides: Record<string, RsiClientLoopOverride> = {
      ...($.model.rsiLoopOverrides ?? {}),
      [loopId]: {
        ...prev,
        loopId,
        monthlyCapUsdMicros: capMicros,
        busyAction: "select_cap",
        selectingCapMicros: capMicros
      }
    }
    const msgs = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value.messages : []
    const baseSnap = deriveConversationRsiLoopSnapshot({ messages: msgs })
    return $.evolve({ rsiLoopOverrides: nextOverrides }).run(
      ExecuteSessionRsiCardCmd.make({
        kind: "select_cap",
        loopId,
        capMicros,
        conversationId: $.model.sessionId,
        baseSnapshot: baseSnap
      })
    )
  },
  StartedRsiLoopFromCard: ($, { loopId, selectedCapMicros }) => {
    const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
    const nextOverrides: Record<string, RsiClientLoopOverride> = {
      ...($.model.rsiLoopOverrides ?? {}),
      [loopId]: {
        ...prev,
        loopId,
        monthlyCapUsdMicros: selectedCapMicros,
        busyAction: "start"
      }
    }
    const msgs = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value.messages : []
    const baseSnap = deriveConversationRsiLoopSnapshot({ messages: msgs })
    return $.evolve({ rsiLoopOverrides: nextOverrides }).run(
      ExecuteSessionRsiCardCmd.make({
        kind: "start",
        loopId,
        capMicros: selectedCapMicros,
        conversationId: $.model.sessionId,
        baseSnapshot: baseSnap
      })
    )
  },
  RaisedRsiCapFromCard: ($, { loopId, nextCapMicros }) => {
    const msgs = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value.messages : []
    const baseSnap = deriveConversationRsiLoopSnapshot({
      messages: msgs,
      overridesByLoopId: $.model.rsiLoopOverrides
    })
    const resolvedNext =
      nextCapMicros ?? computeNextRaisedCapMicros(baseSnap?.monthlyCapUsdMicros ?? 40_000_000)
    const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
    const nextOverrides: Record<string, RsiClientLoopOverride> = {
      ...($.model.rsiLoopOverrides ?? {}),
      [loopId]: {
        ...prev,
        loopId,
        monthlyCapUsdMicros: resolvedNext,
        busyAction: "raise_cap"
      }
    }
    return $.evolve({ rsiLoopOverrides: nextOverrides }).run(
      ExecuteSessionRsiCardCmd.make({
        kind: "raise_cap",
        loopId,
        capMicros: resolvedNext,
        conversationId: $.model.sessionId,
        baseSnapshot: baseSnap
      })
    )
  },
  ResumedRsiLoopFromCard: ($, { loopId }) => {
    const msgs = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value.messages : []
    const baseSnap = deriveConversationRsiLoopSnapshot({
      messages: msgs,
      overridesByLoopId: $.model.rsiLoopOverrides
    })
    const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
    const nextOverrides: Record<string, RsiClientLoopOverride> = {
      ...($.model.rsiLoopOverrides ?? {}),
      [loopId]: {
        ...prev,
        loopId,
        busyAction: "resume"
      }
    }
    return $.evolve({ rsiLoopOverrides: nextOverrides }).run(
      ExecuteSessionRsiCardCmd.make({
        kind: "resume",
        loopId,
        conversationId: $.model.sessionId,
        baseSnapshot: baseSnap
      })
    )
  },
  SettledRsiCardAction: ($, { loopId, ok, override }) => {
    const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
    const settled: RsiClientLoopOverride =
      ok && override !== null
        ? override
        : { ...prev, loopId, busyAction: null, selectingCapMicros: null }
    return $.evolve({
      rsiLoopOverrides: {
        ...($.model.rsiLoopOverrides ?? {}),
        [loopId]: settled
      }
    })
  }
})

const ExecuteSessionRsiCardCmd = Command.make(
  "openagents/SessionRsiCardAction",
  {
    args: {
      kind: Schema.Literals(["select_cap", "start", "raise_cap", "resume"]),
      loopId: Schema.String,
      capMicros: Schema.optional(Schema.Number),
      conversationId: Schema.String,
      baseSnapshot: Schema.NullOr(Schema.Any)
    },
    mode: "switch"
  },
  ({ kind, loopId, capMicros, conversationId, baseSnapshot }) => {
    const reqOpts = {
      conversationId,
      baseSnapshot: baseSnapshot as ReturnType<typeof deriveConversationRsiLoopSnapshot>
    }
    const effect =
      kind === "select_cap"
        ? RsiCardActionClient.selectPresetCap(loopId, capMicros ?? 50_000_000, reqOpts)
        : kind === "start"
          ? RsiCardActionClient.startLoop(loopId, capMicros, reqOpts)
          : kind === "raise_cap"
            ? RsiCardActionClient.raiseCap(loopId, capMicros ?? 50_000_000, reqOpts)
            : RsiCardActionClient.resumeLoop(loopId, reqOpts)
    return effect.pipe(
      Effect.map((res) =>
        AppMessage.SettledRsiCardAction({
          loopId: res.loopId,
          ok: true,
          override: {
            loopId: res.loopId,
            status: res.status,
            monthlyCapUsdMicros: res.monthlyCapUsdMicros,
            spentUsdMicros: res.spentUsdMicros,
            snapshot: res.snapshot,
            busyAction: null,
            selectingCapMicros: null,
            lastRpcLatencyMs: res.latencyMs
          }
        })
      ),
      Effect.catch(() =>
        Effect.succeed(
          AppMessage.SettledRsiCardAction({
            loopId,
            ok: false,
            override: null
          })
        )
      )
    )
  }
)

const CopyChatTextCmd = Command.make(
  "openagents/CopyChatText",
  { args: { text: Schema.String }, mode: "switch" },
  ({ text }) =>
    Effect.promise(async () => {
      const copied = await copyTextToClipboard(text)
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied ? "Copied the chat." : "Clipboard permission unavailable."
      })
    })
)

/** Opens a same-origin page in this tab, such as the GitHub connect flow. */
const AssignLocationCmd = Command.make(
  "openagents/AssignLocation",
  { args: { url: Schema.String }, mode: "switch" },
  ({ url }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && url.startsWith("/")) window.location.assign(url)
      return Component.noop
    })
)


export interface WorkspaceHeaderViewContext {
  readonly teamContextReady: boolean
  readonly teamDocs?: { readonly teamId: string; readonly docId: string | null } | null | undefined
  readonly teamDocTitle?: string | undefined
  readonly headerProject: ProjectRecord | null
  readonly sessionTitle: string
  readonly isEmptyChat: boolean
  readonly isLoadingConversation: boolean
  readonly isDesktop: boolean
  readonly authStatus: AuthStatusResult | null
  readonly fullChatCopyText: string
}

/** The place named in the header. A thread shows its own title. */
const workspaceHeaderTitle = (ctx: WorkspaceHeaderViewContext): string =>
  ctx.teamDocs != null
    ? ctx.teamDocs.docId === null
      ? "Docs"
      : ctx.teamDocTitle && ctx.teamDocTitle.length > 0
        ? ctx.teamDocTitle
        : "Untitled"
    : ctx.isEmptyChat && ctx.headerProject !== null
      ? ctx.headerProject.name
      : ctx.sessionTitle.length > 0
        ? ctx.sessionTitle
        : (ctx.headerProject?.name ?? "OpenAgents")

/** Every header action except the leading control lives in this one menu. */
export const buildWorkspaceHeaderMenu = (
  model: AppModel,
  ctx: WorkspaceHeaderViewContext
): ReadonlyArray<MenuActionItem> => {
  const onTeamDoc = ctx.teamDocs != null && ctx.teamDocs.docId !== null
  // Thread tools that need room. A phone doesn't show them.
  const hasThread =
    ctx.teamDocs == null && !model.isMobile && !ctx.isEmptyChat && !ctx.isLoadingConversation
  const sidebarVisible = model.sidebarOpen && !model.isMobile
  return [
    ...(!sidebarVisible
      ? [{ value: "new", label: "New chat", icon: "square-pen" as const, testId: "header-new-chat-btn" }]
      : []),
    ...(onTeamDoc
      ? [
          { value: "docs", label: "Docs", icon: "file-text" as const, testId: "header-team-docs" },
          { value: "doc-share", label: "Share", icon: "users" as const, testId: "header-doc-share" },
          { value: "doc-copy-link", label: "Copy link", icon: "copy" as const, testId: "header-doc-copy-link" },
          {
            value: "doc-archive",
            label: "Archive",
            icon: "archive" as const,
            danger: true,
            separatorBefore: true,
            testId: "header-doc-archive"
          }
        ]
      : []),
    ...(!ctx.isDesktop &&
    !model.isMobile &&
    ctx.authStatus?.workosEnabled &&
    ctx.authStatus.checked &&
    ctx.authStatus.signedIn &&
    !ctx.authStatus.githubConnected
      ? [{ value: "github", label: "Connect GitHub", icon: "git-branch" as const, testId: "header-connect-github" }]
      : []),
    ...(hasThread
      ? [
          { value: "copy", label: "Copy chat", icon: "copy" as const, testId: "header-copy-chat" }
        ]
      : []),
    {
      value: "focus",
      label: "Focus",
      icon: "maximize-2",
      detail: "⌘⇧Z",
      separatorBefore: true,
      testId: "header-focus-btn"
    }
  ]
}

const workspaceHeaderMenuTarget = (
  model: AppModel,
  ctx: WorkspaceHeaderViewContext,
  value: string
): AppMessage | undefined => {
  switch (value) {
    case "new":
      return AppMessage.StartedNewConversation({})
    case "docs":
      return ctx.teamDocs != null
        ? AppMessage.OpenedTeamDocs({ teamId: ctx.teamDocs.teamId, docId: null })
        : undefined
    case "doc-share":
      return AppMessage.SetTeamDocShare({ open: true })
    case "doc-copy-link":
      return ctx.teamDocs != null && ctx.teamDocs.docId !== null
        ? AppMessage.RequestedCopyTeamDocLink({
            teamId: ctx.teamDocs.teamId,
            docId: ctx.teamDocs.docId
          })
        : undefined
    case "doc-archive":
      return ctx.teamDocs != null && ctx.teamDocs.docId !== null
        ? AppMessage.RequestedArchiveTeamDoc({
            teamId: ctx.teamDocs.teamId,
            docId: ctx.teamDocs.docId
          })
        : undefined
    case "github":
      return AppMessage.RequestedOpenPath({
        url:
          model.sessionId && model.sessionId !== "demo"
            ? `/api/auth/github/connect?return_to=${encodeURIComponent(`/chat/${model.sessionId}`)}`
            : `/api/auth/github/connect?return_to=${encodeURIComponent("/chat")}`
      })
    case "copy":
      return AppMessage.RequestedCopyChat({ text: ctx.fullChatCopyText })
    case "focus":
      return AppMessage.ToggledZenMode()
    default:
      return undefined
  }
}

/**
 * The one header of the web shell (docs/design/DESIGN-SYSTEM.md §5.3): `>`
 * while the sidebar is hidden, the mark on phone and in focus mode, the
 * title, and one `···`.
 */
export const renderWorkspaceHeader = (
  h: AppViewH,
  model: AppModel,
  ctx: WorkspaceHeaderViewContext
) => {
  const focus = model.activityLogMode === "zen"
  const title = workspaceHeaderTitle(ctx)
  // An empty chat with no project has nothing to name, so the header shows no words.
  const titleHidden =
    ctx.teamDocs == null &&
    (!ctx.teamContextReady || (ctx.sessionTitle.length === 0 && ctx.headerProject === null))
  return renderChatAppShellHeader(h, {
    attrs: {
      "data-slot": "workspace-header",
      "data-mobile": model.isMobile ? "true" : undefined,
      "data-quiet": ctx.teamDocs == null && ctx.isEmptyChat ? "true" : undefined,
      "aria-busy": !ctx.teamContextReady ? "true" : undefined
    },
    sidebarOpen: model.sidebarOpen,
    onToggleSidebar: AppMessage.ToggledSidebar(),
    sidebarToggleTestId: "toggle-sidebar-btn",
    title,
    titleHidden,
    titleTestId: "workspace-header-title",
    focus,
    onExitFocus: AppMessage.ToggledZenMode(),
    exitFocusTestId: "workspace-exit-focus-btn",
    rightPanelOpen: model.threadRightSidebarOpen,
    onToggleRightPanel: AppMessage.ToggledThreadRightSidebar(),
    rightPanelToggleTestId: "toggle-thread-right-sidebar-btn",
    menuKey: "workspace-header-menu",
    menuTestId: "workspace-header-menu",
    menuItems: buildWorkspaceHeaderMenu(model, ctx),
    onPickMenu: (value) => workspaceHeaderMenuTarget(model, ctx, value)
  })
}

export const CopyTeamDocLinkCmd = Command.make(
  "openagents/CopyTeamDocLink",
  { args: { teamId: Schema.String, docId: Schema.String }, mode: "switch" },
  ({ teamId, docId }) =>
    Effect.promise(async () => {
      const origin = typeof window !== "undefined" ? window.location.origin : ""
      const copied = await copyTextToClipboard(
        `${origin}/teams/${encodeURIComponent(teamId)}/docs/${encodeURIComponent(docId)}`
      )
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied ? "Copied." : "Copy failed."
      })
    })
)

export const renderTeamDocsWorkspaceParts = (
  h: AppViewH,
  model: AppModel,
  teamDocs: { readonly teamId: string; readonly docId: string | null }
) => ({
  center: TeamDocsPage(h, {
    key: `team-docs-${teamDocs.teamId}`,
    props: {
      teamId: teamDocs.teamId,
      docId: teamDocs.docId,
      shareOpen: model.teamDocShareOpen
    },
    onEmit: {
      OpenedDoc: ({ docId }) => AppMessage.OpenedTeamDocs({ teamId: teamDocs.teamId, docId }),
      ChangedHeader: ({ title, sync }) => AppMessage.ChangedTeamDocHeader({ title, sync }),
      ClosedShare: () => AppMessage.SetTeamDocShare({ open: false })
    }
  }),
  rightPanel: null,
  rightPaneMode: "closed" as const
})

export { type DesktopHostSelectSummary }
