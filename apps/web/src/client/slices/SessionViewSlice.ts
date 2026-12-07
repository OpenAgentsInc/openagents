import { Command, Component, Mount, Subscription } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import type { UsageSummary } from "@openagentsinc/shared/usage.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { McpElicitationResolvedState } from "@openagentsinc/ui/ai"
import { dispatchComposerContextChip } from "@openagentsinc/ui/composer/prosemirror"
import { Icon } from "@openagentsinc/ui/icons"
import { Badge, Button, ButtonLink, CopyButton } from "@openagentsinc/ui/primitives"
import { CallMcpAppToolCommand, CreateConversationCommand, FocusComposerCommand, OpenExternalLinkCommand, PersistWorkspaceContextCommand, PrefillComposerCommand, RespondMcpElicitationCommand, StartTurnCommand, SteerCommand } from "../commands/SessionCommands.ts"
import type { SettingsSection } from "../pages/SettingsPage.ts"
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

export const SendDrawerSelectionCommand = Command.make(
  "openagents/SendDrawerSelectionToComposer",
  {
    args: {
      terminalId: Schema.String,
      terminalLabel: Schema.String,
      text: Schema.String,
      lineStart: Schema.Number,
      lineEnd: Schema.Number
    },
    mode: "queue"
  },
  (payload) =>
    Effect.sync(() => {
      dispatchComposerContextChip({
        id: `term_${payload.terminalId}_${payload.lineStart}_${payload.lineEnd}_${Date.now()}`,
        terminalId: payload.terminalId,
        terminalLabel: payload.terminalLabel,
        lineStart: payload.lineStart,
        lineEnd: payload.lineEnd,
        text: payload.text
      })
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

export const AttachTerminalDrawerResize = Mount.makeStream(
  "AttachTerminalDrawerResize",
  { args: { currentHeight: Schema.Number } },
  (node: HTMLElement, initialArgs) =>
    Stream.callback<number>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let activePointer: number | null = null
          let startY = 0
          let startHeight = initialArgs.currentHeight

          const onPointerDown = (ev: PointerEvent) => {
            if (ev.button !== 0) return
            ev.preventDefault()
            activePointer = ev.pointerId
            startY = ev.clientY
            const drawer = node.parentElement
            startHeight = drawer ? drawer.getBoundingClientRect().height : startHeight
            node.setPointerCapture(ev.pointerId)
          }

          const onPointerMove = (ev: PointerEvent) => {
            if (activePointer !== ev.pointerId) return
            const deltaY = startY - ev.clientY
            const nextHeight = Math.max(160, Math.min(640, Math.round(startHeight + deltaY)))
            Queue.offerUnsafe(queue, nextHeight)
          }

          const onPointerUp = (ev: PointerEvent) => {
            if (activePointer !== ev.pointerId) return
            activePointer = null
            if (node.hasPointerCapture(ev.pointerId)) {
              node.releasePointerCapture(ev.pointerId)
            }
          }

          node.addEventListener("pointerdown", onPointerDown)
          node.addEventListener("pointermove", onPointerMove)
          node.addEventListener("pointerup", onPointerUp)
          node.addEventListener("pointercancel", onPointerUp)
          return () => {
            node.removeEventListener("pointerdown", onPointerDown)
            node.removeEventListener("pointermove", onPointerMove)
            node.removeEventListener("pointerup", onPointerUp)
            node.removeEventListener("pointercancel", onPointerUp)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const sessionViewUpdateHandlers = defineAppUpdateHandlers({
  ToggledTerminalDrawer: ($) =>
    $.evolve({
      terminalDrawerOpen: !$.model.terminalDrawerOpen
    }),
  ResizedTerminalDrawer: ($, { height }) =>
    $.evolve({
      terminalDrawerHeight: Math.max(160, Math.min(640, Math.round(height)))
    }),
  SentDrawerTerminalSelection: ($, payload) =>
    $.run(SendDrawerSelectionCommand.make(payload)),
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
    if (command === "side" || command === "btw") {
      const trimmed = args.trim()
      return $.evolve({
        btwOpen: true,
        btwQuestion: trimmed,
        btwError: ""
      })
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
    $.run(OpenExternalLinkCommand.make({ url }))
})


export interface WorkspaceHeaderViewContext {
  readonly extendedUi: boolean
  readonly teamsProjectsUi: boolean
  readonly teamContextReady: boolean
  readonly activeTeamId: string | null
  readonly teams: ReadonlyArray<{ readonly id: string; readonly name: string; readonly status?: string | undefined }>
  readonly onChatScreen: boolean
  readonly onProjectsScreen: boolean
  readonly onProjectWorkspaceScreen: boolean
  readonly onTeamsScreen: boolean
  readonly onEnvironmentsScreen: boolean
  readonly onSettingsScreen: boolean
  readonly settingsSection: SettingsSection | null
  readonly workspaceProject: ProjectRecord | null
  readonly headerProject: ProjectRecord | null
  readonly sessionTitle: string
  readonly status: SessionSnapshot["status"]
  readonly isEmptyChat: boolean
  readonly isLoadingConversation: boolean
  readonly isDesktop: boolean
  readonly authStatus: AuthStatusResult | null
  readonly fullChatCopyText: string
  readonly effectiveCreditsMicros: number
  readonly usageSummary: UsageSummary | null
  readonly sessionContextPct: number
}

export const renderWorkspaceHeader = (
  h: AppViewH,
  model: AppModel,
  ctx: WorkspaceHeaderViewContext
) => {
  const hasSecondaryBreadcrumb =
    ctx.onProjectsScreen ||
    ctx.onProjectWorkspaceScreen ||
    ctx.onTeamsScreen ||
    ctx.onEnvironmentsScreen ||
    ctx.onSettingsScreen ||
    ctx.headerProject !== null ||
    ctx.sessionTitle.length > 0

  const activeTeamName =
    ctx.activeTeamId !== null
      ? (ctx.teams.find((t) => t.id === ctx.activeTeamId)?.name ?? "Personal")
      : "Personal"

  return h.header
    .attrs({
      "data-slot": "workspace-header",
      "data-mobile": model.isMobile ? "true" : undefined,
      "data-quiet": ctx.onChatScreen && ctx.isEmptyChat ? "true" : undefined
    })
    .children(
      h.div.class("flex items-center gap-1.5 min-w-0 flex-1").children(
        !model.sidebarOpen
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              uniform: true,
              className: "hidden md:inline-flex shrink-0",
              attrs: {
                "aria-label": "Show sidebar",
                title: "Show sidebar (⌘B)",
                "data-testid": "toggle-sidebar-btn"
              },
              onClick: AppMessage.ToggledSidebar(),
              children: Icon(h, { name: "panel-left", size: 15 })
            })
          : null,
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: model.isMobile ? "sm" : "xs",
          uniform: true,
          className: "md:hidden shrink-0",
          attrs: {
            "aria-label": "Toggle sidebar",
            "data-testid": "mobile-toggle-sidebar-btn"
          },
          onClick: AppMessage.ToggledSidebar(),
          children: Icon(h, { name: "panel-left", size: model.isMobile ? 17 : 15 })
        }),
        ctx.teamsProjectsUi && !ctx.teamContextReady
          ? h.div.class("flex min-w-0 items-center").children(
              h.span
                .attrs({
                  "data-testid": "sidebar-team-switcher",
                  "aria-busy": "true",
                  "aria-label": "Loading workspace context"
                })
                .class("sr-only"),
              h.h1
                .attrs({ "data-testid": "workspace-header-title" })
                .class("sr-only")
                .children("OpenAgents")
            )
          : h.div.class("flex min-w-0 items-center gap-1.5").children(
              ctx.teamsProjectsUi
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    className: hasSecondaryBreadcrumb
                      ? "hidden sm:inline-flex min-w-0 max-w-[11rem] md:max-w-[14rem] shrink !px-1.5 font-medium text-primary"
                      : "min-w-0 max-w-[12rem] sm:max-w-[14rem] shrink !px-1.5 font-medium text-primary",
                    attrs: {
                      "data-testid": "sidebar-team-switcher",
                      title: `Open ${activeTeamName}`
                    },
                    onClick: AppMessage.OpenedTeams(),
                    children: h.span.class("truncate").children(activeTeamName)
                  })
                : null,
              ctx.teamsProjectsUi && hasSecondaryBreadcrumb
                ? Icon(h, {
                    name: "chevron-right",
                    size: 12,
                    className: "hidden sm:inline-block shrink-0 text-tertiary/70"
                  })
                : null,
              ctx.onTeamsScreen
                ? Icon(h, { name: "users", size: 15 })
                : ctx.onEnvironmentsScreen
                    ? Icon(h, { name: "git-branch", size: 15 })
                    : ctx.onSettingsScreen
                      ? Icon(h, {
                          name:
                            ctx.settingsSection === "accounts"
                              ? "layers"
                              : ctx.settingsSection === "notifications"
                                ? "bell"
                                : ctx.settingsSection === "voice"
                                  ? "mic"
                                  : ctx.settingsSection === "usage"
                                    ? "activity"
                                    : "settings",
                          size: 15
                        })
                      : null,
              ctx.onProjectsScreen
                ? h.h1
                    .attrs({ "data-testid": "workspace-header-title" })
                    .class("oa-text-13 truncate font-medium text-primary")
                    .children("Projects")
                : ctx.onProjectWorkspaceScreen
                  ? h.div.class("flex min-w-0 items-center gap-1.5").children(
                      h.h1
                        .attrs({ "data-testid": "workspace-header-title" })
                        .class("oa-text-13 truncate font-medium text-primary")
                        .children(
                          h.span
                            .attrs({ "data-testid": "workspace-header-project" })
                            .children(ctx.workspaceProject?.name ?? "Project")
                        ),
                      ctx.workspaceProject?.paused
                        ? Badge(h, {
                            color: "warning",
                            variant: "soft",
                            size: "sm",
                            children: "Paused"
                          })
                        : null
                    )
                  : ctx.onTeamsScreen
                    ? h.h1
                        .attrs({ "data-testid": "workspace-header-title" })
                        .class("oa-text-13 truncate font-medium text-primary")
                        .children("Teams")
                    : ctx.onEnvironmentsScreen
                      ? h.h1
                          .attrs({ "data-testid": "workspace-header-title" })
                          .class("oa-text-13 truncate font-medium text-primary")
                          .children("Environments")
                      : ctx.onSettingsScreen
                        ? h.h1
                            .attrs({ "data-testid": "workspace-header-title" })
                            .class("oa-text-13 truncate font-medium text-primary")
                            .children(
                              ctx.settingsSection === "accounts"
                                ? "Settings · Connected Accounts"
                                : ctx.settingsSection === "notifications"
                                  ? "Settings · Notifications"
                                  : ctx.settingsSection === "voice"
                                    ? "Settings · Voice"
                                    : ctx.settingsSection === "usage"
                                      ? "Settings · Usage & Credits"
                                      : "Settings"
                            )
                        : ctx.headerProject !== null && ctx.sessionTitle.length > 0
                          ? h.div.class("flex min-w-0 items-center gap-1.5").children(
                              Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "xs",
                                className:
                                  "oa-text-13 hidden sm:inline-flex min-w-0 max-w-[12rem] shrink truncate !px-1.5 font-medium text-secondary hover:text-primary",
                                attrs: {
                                  "data-testid": "workspace-header-project",
                                  title: `Open ${ctx.headerProject.name} project`
                                },
                                onClick: AppMessage.OpenedProjectWorkspace({
                                  projectId: ctx.headerProject.id
                                }),
                                children: ctx.headerProject.name
                              }),
                              Icon(h, {
                                name: "chevron-right",
                                size: 12,
                                className: "hidden sm:inline-block shrink-0 text-tertiary/70"
                              }),
                              h.h1
                                .attrs({ "data-testid": "workspace-header-title" })
                                .class("oa-text-13 truncate font-medium text-primary")
                                .children(ctx.sessionTitle)
                            )
                          : ctx.headerProject !== null
                            ? h.h1
                                .attrs({ "data-testid": "workspace-header-title" })
                                .class("flex min-w-0 items-center")
                                .children(
                                  Button(h, {
                                    color: "secondary",
                                    variant: "ghost",
                                    size: "xs",
                                    className:
                                      "oa-text-13 min-w-0 max-w-full sm:max-w-[14rem] shrink truncate !px-1.5 font-medium text-primary",
                                    attrs: {
                                      "data-testid": "workspace-header-project",
                                      title: `Open ${ctx.headerProject.name} project`
                                    },
                                    onClick: AppMessage.OpenedProjectWorkspace({
                                      projectId: ctx.headerProject.id
                                    }),
                                    children: ctx.headerProject.name
                                  })
                                )
                            : ctx.teamsProjectsUi && ctx.sessionTitle.length === 0
                              ? h.h1
                                  .attrs({ "data-testid": "workspace-header-title" })
                                  .class("sr-only")
                                  .children("OpenAgents")
                              : h.h1
                                  .attrs({ "data-testid": "workspace-header-title" })
                                  .class("oa-text-13 truncate font-medium text-primary")
                                  .children(ctx.sessionTitle || "OpenAgents")
            )
      ),
      h.div.class("flex shrink-0 items-center gap-1 sm:gap-1.5").children(
        ctx.onProjectWorkspaceScreen
          ? Button(h, {
              color: "secondary",
              variant: model.projectOverviewOpen ? "soft" : "ghost",
              size: model.isMobile ? "sm" : "xs",
              uniform: model.isMobile,
              attrs: {
                "data-testid": "toggle-project-overview-btn",
                "aria-label": model.projectOverviewOpen
                  ? "Hide Overview panel"
                  : "Show Overview panel",
                "aria-pressed": String(model.projectOverviewOpen),
                title: "Toggle Overview panel"
              },
              onClick: AppMessage.ToggledProjectOverview(),
              children: [
                Icon(h, { name: "panel-right", size: model.isMobile ? 16 : 13 }),
                h.span.class("hidden sm:inline").children("Overview")
              ]
            })
          : null,
        ctx.onProjectWorkspaceScreen
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: model.isMobile ? "sm" : "xs",
              uniform: model.isMobile,
              attrs: {
                "data-testid": "open-project-settings-btn",
                "aria-label": "Project settings",
                title: "Project settings"
              },
              onClick: AppMessage.OpenedProjectSettings(),
              children: [
                Icon(h, { name: "settings", size: model.isMobile ? 16 : 13 }),
                h.span.class("hidden sm:inline").children("Settings")
              ]
            })
          : null,
        !ctx.isDesktop &&
        !model.isMobile &&
        ctx.onChatScreen &&
        ctx.authStatus?.workosEnabled &&
        ctx.authStatus.checked &&
        ctx.authStatus.signedIn &&
        !ctx.authStatus.githubConnected
          ? ButtonLink(h, {
              href:
                model.sessionId && model.sessionId !== "demo"
                  ? `/api/auth/github/connect?return_to=${encodeURIComponent(`/chat/${model.sessionId}`)}`
                  : `/api/auth/github/connect?return_to=${encodeURIComponent("/settings/accounts")}`,
              color: "primary",
              variant: "soft",
              size: "xs",
              pill: true,
              className: "hidden md:inline-flex",
              attrs: { "data-testid": "header-connect-github" },
              children: [Icon(h, { name: "git-branch", size: 12 }), h.span("Connect GitHub")]
            })
          : null,
        ctx.onChatScreen && !model.isMobile && !ctx.isEmptyChat && !ctx.isLoadingConversation
          ? h.span.class("hidden md:inline-flex").children(
              CopyButton(h, {
                key: `copy-chat-${model.sessionId}`,
                props: {
                  copyValue: ctx.fullChatCopyText,
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  ariaLabel: "Copy chat"
                }
              })
            )
          : null,
        ctx.onChatScreen && (!model.sidebarOpen || model.isMobile)
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: model.isMobile ? "sm" : "xs",
              uniform: true,
              attrs: {
                "aria-label": "New chat",
                title: model.isMobile ? "New chat" : "New chat (⌃N)",
                "data-testid": "header-new-chat-btn"
              },
              onClick: AppMessage.ExecutedPaletteAction({ action: "new-chat" }),
              children: Icon(h, { name: "square-pen", size: model.isMobile ? 16 : 14 })
            })
          : null,
        ctx.onChatScreen &&
        !model.isMobile &&
        !ctx.isEmptyChat &&
        !ctx.isLoadingConversation &&
        model.activityLogMode !== "zen"
          ? Button(h, {
              color: "secondary",
              variant: model.threadDetailsOpen ? "soft" : "ghost",
              size: "xs",
              uniform: true,
              className: "hidden xl:inline-flex",
              attrs: {
                "aria-label": model.threadDetailsOpen
                  ? "Hide right sidebar"
                  : "Show right sidebar",
                "aria-pressed": String(model.threadDetailsOpen),
                title: model.threadDetailsOpen ? "Hide right sidebar" : "Show right sidebar",
                "data-testid": "toggle-thread-details-btn"
              },
              onClick: AppMessage.ToggledThreadDetails(),
              children: Icon(h, { name: "panel-right", size: 14 })
            })
          : null,
        ctx.extendedUi &&
        ctx.onChatScreen &&
        !model.isMobile &&
        (model.isUltrawide || model.splitThreadId !== null) &&
        !ctx.isEmptyChat &&
        !ctx.isLoadingConversation &&
        model.activityLogMode !== "zen"
          ? Button(h, {
              color: "secondary",
              variant: model.splitThreadId !== null ? "soft" : "ghost",
              size: "xs",
              uniform: true,
              className: "hidden xl:inline-flex",
              attrs: {
                "aria-label":
                  model.splitThreadId !== null
                    ? "Close split-thread compare"
                    : "Compare another thread side-by-side",
                "aria-pressed": String(model.splitThreadId !== null),
                title: "Split-thread compare (⌘⌥\\)",
                "data-testid": "toggle-split-thread-btn"
              },
              onClick: AppMessage.ToggledSplitThreadCompare(),
              children: Icon(h, { name: "columns", size: 14 })
            })
          : null,
        ctx.extendedUi && ctx.onChatScreen && !model.isMobile
          ? Button(h, {
              color: "secondary",
              variant: model.btwOpen ? "soft" : "ghost",
              size: "xs",
              uniform: true,
              className: "hidden md:inline-flex",
              attrs: {
                "aria-label": "Quick Side Question (/btw)",
                title: "Quick Side Question (/btw, ⌘⇧K)",
                "data-testid": "header-btw-btn"
              },
              onClick: AppMessage.OpenedBtw(),
              children: Icon(h, { name: "message-square", size: 14 })
            })
          : null
      )
    )
}

export { type DesktopHostSelectSummary }
