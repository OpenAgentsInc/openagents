import { Command, Component, Mount, Subscription } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ProjectRecord } from "@openagentsinc/shared/teams-projects.ts"
import type { UsageSummary } from "@openagentsinc/shared/usage.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { McpElicitationResolvedState } from "@openagentsinc/ui/ai"
import { dispatchComposerContextChip } from "@openagentsinc/ui/composer/prosemirror"
import { type MenuActionItem, MoreMenu } from "@openagentsinc/ui/primitives"
import { ConnectorTree, type ConnectorTreeNode, NavTree, ShellHeader } from "@openagentsinc/ui/workbench"
import { CallMcpAppToolCommand, CreateConversationCommand, FocusComposerCommand, OpenExternalLinkCommand, PersistWorkspaceContextCommand, PrefillComposerCommand, RespondMcpElicitationCommand, StartTurnCommand, SteerCommand } from "../commands/SessionCommands.ts"
import type { SettingsSection } from "../pages/SettingsPage.ts"
import { copyTextToClipboard } from "../services/WebIdeBridge.ts"
import type { AuthStatusResult } from "../queries/WorkspaceQueries.ts"
import { triggerMobileHaptic } from "../services/MobileBridge.ts"
import { getDefaultOfflineOutbox } from "../services/OfflineOutbox.ts"
import { AppMessage, type AppModel, type AppViewH, defineAppUpdateHandlers, type DesktopHostSelectSummary, invalidateQueryDomains } from "./AppTypes.ts"
import { renderThreadViewDock } from "./ThreadViewsSlice.ts"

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
    if (command === "docs") {
      const trimmed = args.trim()
      const split = $.model.isWide && !$.model.isMobile
      if (trimmed.length === 0) {
        return $.evolve({
          threadView: "doc" as const,
          threadViewSplit: split
        })
      }
      const docPrompt = [
        `Create or update a living team doc using the OpenAgents Docs tools (\`openagents.docs.create\` / \`openagents.docs.edit\` / \`openagents.docs.get\` via the \`openagents-gateway\` MCP server or \`oa-mcp call openagents.docs.<op> '<json>'\`).`,
        $.model.activeTeamId ? `Target teamId: ${$.model.activeTeamId}.` : "Ask which team to publish into if none is active.",
        $.model.threadDocId ? `Currently open docId: ${$.model.threadDocId}.` : "",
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
        threadView: "doc" as const,
        threadViewSplit: split,
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: `/docs ${trimmed}`,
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
  ToggledNavTree: ($) => $.evolve({ navTreeOpen: !$.model.navTreeOpen }),
  ClosedNavTree: ($) => ($.model.navTreeOpen ? $.evolve({ navTreeOpen: false }) : $.model),
  PickedNavTree: ($, { id }) => {
    if (id === "threads:more") return $.evolve({ navTreeOpen: false, sidebarOpen: true })
    if (workspaceNavTreeTarget(id) === null) return $.evolve({ navTreeOpen: false })
    return $.evolve({ navTreeOpen: false }).run(ForwardNavTargetCmd.make({ id }))
  }
})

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

/** Sends the message a navigation tree destination stands for. */
const ForwardNavTargetCmd = Command.make(
  "openagents/ForwardWorkspaceNavTarget",
  { args: { id: Schema.String } },
  ({ id }) => Effect.sync((): AppMessage => workspaceNavTreeTarget(id) ?? AppMessage.ClosedNavTree())
)


export interface WorkspaceHeaderViewContext {
  readonly extendedUi: boolean
  readonly teamsProjectsUi: boolean
  readonly teamContextReady: boolean
  readonly activeTeamId: string | null
  readonly teams: ReadonlyArray<{ readonly id: string; readonly name: string; readonly status?: string | undefined }>
  readonly projects: ReadonlyArray<ProjectRecord>
  readonly onChatScreen: boolean
  readonly onProjectsScreen: boolean
  readonly onProjectWorkspaceScreen: boolean
  readonly onTeamsScreen: boolean
  /** The team whose docs are open, and the open doc, or null. */
  readonly teamDocs: { readonly teamId: string; readonly docId: string | null } | null
  readonly onEnvironmentsScreen: boolean
  readonly onSettingsScreen: boolean
  readonly settingsSection: SettingsSection | null
  readonly workspaceProject: ProjectRecord | null
  readonly headerProject: ProjectRecord | null
  readonly sessionTitle: string
  /** The open team doc's title, as its page reported it. */
  readonly teamDocTitle: string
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

/** The place named in the header. A thread shows its own title. */
const workspaceHeaderTitle = (ctx: WorkspaceHeaderViewContext): string =>
  ctx.onProjectsScreen
    ? "Projects"
    : ctx.onProjectWorkspaceScreen
      ? (ctx.workspaceProject?.name ?? "Project")
      : ctx.onTeamsScreen
        ? "Teams"
        : ctx.teamDocs !== null
        ? ctx.teamDocs.docId === null
          ? "Docs"
          : ctx.teamDocTitle.length > 0
          ? ctx.teamDocTitle
          : "Untitled"
        : ctx.onEnvironmentsScreen
          ? "Environments"
          : ctx.onSettingsScreen
            ? "Settings"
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
  const activeTeamName =
    ctx.activeTeamId !== null
      ? (ctx.teams.find((t) => t.id === ctx.activeTeamId)?.name ?? "Personal")
      : "Personal"
  // Thread tools that need room. A phone doesn't show them.
  const hasThread =
    ctx.onChatScreen && !model.isMobile && !ctx.isEmptyChat && !ctx.isLoadingConversation
  return [
    ...(ctx.onChatScreen
      ? [{ value: "new", label: "New chat", icon: "square-pen" as const, testId: "header-new-chat-btn" }]
      : []),
    ...(ctx.teamsProjectsUi
      ? [
          {
            value: "teams",
            label: "Teams",
            icon: "users" as const,
            ...(ctx.teamContextReady ? { detail: activeTeamName } : { disabled: true }),
            testId: "sidebar-team-switcher"
          }
        ]
      : []),
    ...(ctx.teamsProjectsUi && ctx.activeTeamId !== null && ctx.teamDocs?.docId !== null
      ? [{ value: "docs", label: "Docs", icon: "file-text" as const, testId: "header-team-docs" }]
      : []),
    ...(ctx.onChatScreen && ctx.headerProject !== null
      ? [
          {
            value: "project",
            label: "Open project",
            icon: "layers" as const,
            detail: ctx.headerProject.name,
            testId: "workspace-header-project"
          }
        ]
      : []),
    ...(ctx.teamDocs !== null && ctx.teamDocs.docId !== null
      ? [
          { value: "doc-share", label: "Share", icon: "users" as const, testId: "doc-menu-share" },
          { value: "doc-copy-link", label: "Copy link", icon: "copy" as const, testId: "doc-menu-copy-link" },
          { value: "doc-archive", label: "Archive", icon: "archive" as const, testId: "doc-menu-archive" }
        ]
      : []),
    ...(ctx.onProjectWorkspaceScreen
      ? [
          {
            value: "overview",
            label: "Overview",
            icon: "panel-right" as const,
            ...(model.projectOverviewOpen ? { checked: true } : {}),
            testId: "toggle-project-overview-btn"
          },
          {
            value: "project-settings",
            label: "Project settings",
            icon: "settings" as const,
            testId: "open-project-settings-btn"
          }
        ]
      : []),
    ...(!ctx.isDesktop &&
    !model.isMobile &&
    ctx.onChatScreen &&
    ctx.authStatus?.workosEnabled &&
    ctx.authStatus.checked &&
    ctx.authStatus.signedIn &&
    !ctx.authStatus.githubConnected
      ? [{ value: "github", label: "Connect GitHub", icon: "git-branch" as const, testId: "header-connect-github" }]
      : []),
    ...(hasThread
      ? [
          { value: "copy", label: "Copy chat", icon: "copy" as const, testId: "header-copy-chat" },
          {
            value: "preview",
            label: "Preview",
            icon: "play" as const,
            ...(model.threadView === "preview" ? { checked: true } : {}),
            testId: "thread-view-preview"
          },
          // A view sits beside the stream at 1440px and wider.
          ...(model.isWide
            ? [
                {
                  value: "view-split",
                  label: "Split",
                  icon: "panel-right" as const,
                  ...(model.threadViewSplit ? { checked: true } : {}),
                  testId: "thread-view-split"
                }
              ]
            : []),
          // The old details panel always offered this. The extended menu has its own.
          ...(ctx.extendedUi
            ? []
            : [
                {
                  value: "btw",
                  label: "Side question",
                  icon: "message-square" as const,
                  detail: "⌘⇧K",
                  testId: "thread-view-side-chat"
                }
              ])
        ]
      : []),
    ...(ctx.extendedUi && hasThread && (model.isUltrawide || model.splitThreadId !== null)
      ? [
          {
            value: "split",
            label: "Compare",
            icon: "columns" as const,
            ...(model.splitThreadId !== null ? { checked: true } : {}),
            testId: "toggle-split-thread-btn"
          }
        ]
      : []),
    ...(ctx.extendedUi && ctx.onChatScreen && !model.isMobile
      ? [
          {
            value: "btw",
            label: "Side question",
            icon: "message-square" as const,
            detail: "⌘⇧K",
            testId: "header-btw-btn"
          }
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
      return AppMessage.ExecutedPaletteAction({ action: "new-chat" })
    case "teams":
      return AppMessage.OpenedTeams()
    case "project":
      return ctx.headerProject !== null
        ? AppMessage.OpenedProjectWorkspace({ projectId: ctx.headerProject.id })
        : undefined
    case "docs":
      return ctx.activeTeamId !== null
        ? AppMessage.OpenedTeamDocs({ teamId: ctx.activeTeamId, docId: null })
        : undefined
    case "doc-share":
      return AppMessage.SetTeamDocShare({ open: true })
    case "doc-copy-link":
      return ctx.teamDocs !== null && ctx.teamDocs.docId !== null
        ? AppMessage.RequestedCopyTeamDocLink({ teamId: ctx.teamDocs.teamId, docId: ctx.teamDocs.docId })
        : undefined
    case "doc-archive":
      return ctx.teamDocs !== null && ctx.teamDocs.docId !== null
        ? AppMessage.RequestedArchiveTeamDoc({ teamId: ctx.teamDocs.teamId, docId: ctx.teamDocs.docId })
        : undefined
    case "overview":
      return AppMessage.ToggledProjectOverview()
    case "project-settings":
      return AppMessage.OpenedProjectSettings()
    case "github":
      return AppMessage.RequestedOpenPath({
        url:
          model.sessionId && model.sessionId !== "demo"
            ? `/api/auth/github/connect?return_to=${encodeURIComponent(`/chat/${model.sessionId}`)}`
            : `/api/auth/github/connect?return_to=${encodeURIComponent("/settings/accounts")}`
      })
    case "copy":
      return AppMessage.RequestedCopyChat({ text: ctx.fullChatCopyText })
    case "preview":
      return AppMessage.SelectedThreadView({
        view: model.threadView === "preview" ? "thread" : "preview"
      })
    case "view-split":
      return AppMessage.ToggledThreadViewSplit()
    case "split":
      return AppMessage.ToggledSplitThreadCompare()
    case "btw":
      return AppMessage.OpenedBtw()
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
  const useMark = focus || model.isMobile
  const title = workspaceHeaderTitle(ctx)
  // An empty chat with no project has nothing to name, so the header shows no words.
  // Team Docs pages name themselves ("Docs" or the open doc title) and must not be
  // hidden behind teamContextReady while the sidebar is open or projects load.
  const titleHidden =
    (ctx.teamsProjectsUi && !ctx.teamContextReady && ctx.teamDocs === null) ||
    (ctx.onChatScreen && ctx.sessionTitle.length === 0 && ctx.headerProject === null)
  return ShellHeader(h, {
    attrs: {
      "data-slot": "workspace-header",
      "data-mobile": model.isMobile ? "true" : undefined,
      "data-quiet": ctx.onChatScreen && ctx.isEmptyChat ? "true" : undefined,
      "aria-busy": ctx.teamsProjectsUi && !ctx.teamContextReady ? "true" : undefined
    },
    ...(useMark
      ? {
          leading: "mark" as const,
          onLeading: AppMessage.ToggledNavTree(),
          leadingLabel: "Open navigation",
          leadingTestId: "workspace-nav-mark"
        }
      : {
          leading: "none" as const,
          sidebarToggle: {
            open: model.sidebarOpen,
            onToggle: AppMessage.ToggledSidebar(),
            testId: "toggle-sidebar-btn"
          }
        }),
    title,
    titleHidden,
    titleTestId: "workspace-header-title",
    ...(ctx.onProjectWorkspaceScreen && ctx.workspaceProject?.paused
      ? { ring: { state: "semantic" as const, tone: "warn" as const, label: "Paused" } }
      : ctx.teamDocs !== null && ctx.teamDocs.docId !== null && model.teamDocSync === "saving"
      ? { ring: { state: "working" as const, label: "Saving", testId: "doc-sync-ring" } }
      : ctx.teamDocs !== null && ctx.teamDocs.docId !== null && model.teamDocSync !== "idle"
      ? {
        ring: {
          state: "semantic" as const,
          tone: "alert" as const,
          label: model.teamDocSync === "offline" ? "Offline" : "Not saved",
          testId: "doc-sync-ring"
        }
      }
      : {}),
    focus,
    onExitFocus: AppMessage.ToggledZenMode(),
    exitFocusTestId: "workspace-exit-focus-btn",
    // The view dock: the views of this one thread.
    ...(ctx.onChatScreen && !model.isMobile
      ? {
          dock: renderThreadViewDock(
            h,
            model,
            {
              available: !ctx.isEmptyChat && !ctx.isLoadingConversation && !focus,
              messages: [],
              canEdit: true,
              isDesktop: false
            },
            { menu: false }
          )
        }
      : {}),
    menu: MoreMenu(h, {
      key: "workspace-header-menu",
      label: "More",
      size: "md",
      align: "end",
      testId: "workspace-header-menu",
      items: buildWorkspaceHeaderMenu(model, ctx),
      onPick: (value) => workspaceHeaderMenuTarget(model, ctx, value)
    })
  })
}

/** The destination list of the web shell: Threads, Projects, Agents, Settings. */
export const buildWorkspaceNavTree = (
  model: AppModel,
  ctx: WorkspaceHeaderViewContext
): ReadonlyArray<ConnectorTreeNode> => {
  const signedIn = ctx.authStatus?.signedIn === true
  return [
    // The thread list is the sidebar: picking Threads opens it.
    { id: "threads:more", label: "Threads", icon: "message-square" },
    ...(ctx.teamsProjectsUi
      ? [
          {
            id: "projects",
            label: "Projects",
            icon: "layers" as const,
            children: [
              ...ctx.projects.slice(0, 5).map((project) => ({
                id: `project:${project.id}`,
                label: project.name,
                named: true
              })),
              { id: "projects:all", label: "All" }
            ]
          }
        ]
      : []),
    {
      id: "agents",
      label: "Agents",
      icon: "bot",
      children: [
        ...(ctx.teamsProjectsUi ? [{ id: "agents:teams", label: "Teams" }] : []),
        ...(ctx.teamsProjectsUi && ctx.activeTeamId !== null
          ? [{ id: `docs:${ctx.activeTeamId}`, label: "Docs" }]
          : []),
        { id: "agents:environments", label: "Environments" }
      ]
    },
    {
      id: "settings",
      label: "Settings",
      icon: "sliders",
      children: [
        { id: "settings:general", label: "General" },
        { id: "settings:credits", label: "Credits" },
        ...(signedIn ? [{ id: "settings:logout", label: "Log out" }] : [])
      ]
    },
    ...(model.activityLogMode === "zen"
      ? [{ id: "settings:focus", label: "Exit focus", icon: "minimize-2" as const }]
      : [])
  ]
}

const workspaceNavTreeCurrentId = (ctx: WorkspaceHeaderViewContext): string | undefined =>
  ctx.onProjectsScreen
    ? "projects:all"
    : ctx.onProjectWorkspaceScreen && ctx.workspaceProject !== null
      ? `project:${ctx.workspaceProject.id}`
      : ctx.onTeamsScreen
        ? "agents:teams"
        : ctx.teamDocs !== null
        ? `docs:${ctx.teamDocs.teamId}`
        : ctx.onEnvironmentsScreen
          ? "agents:environments"
          : ctx.onSettingsScreen
            ? ctx.settingsSection === "usage"
              ? "settings:credits"
              : "settings:general"
            : ctx.onChatScreen
              ? "threads:more"
              : undefined

/** What picking a destination does. `null` for an id that only changes the shell. */
export const workspaceNavTreeTarget = (id: string): AppMessage | null => {
  if (id.startsWith("project:")) {
    return AppMessage.OpenedProjectWorkspace({ projectId: id.slice("project:".length) })
  }
  if (id.startsWith("docs:")) {
    return AppMessage.OpenedTeamDocs({ teamId: id.slice("docs:".length), docId: null })
  }
  switch (id) {
    case "threads:new":
      return AppMessage.ExecutedPaletteAction({ action: "new-chat" })
    case "projects:all":
      return AppMessage.OpenedProjects()
    case "agents:teams":
      return AppMessage.OpenedTeams()
    case "agents:environments":
      return AppMessage.OpenedEnvironments()
    case "settings:general":
      return AppMessage.OpenedSettings({ section: "general" })
    case "settings:credits":
      return AppMessage.OpenedSettings({ section: "usage" })
    case "settings:logout":
      return AppMessage.RequestedSignOut()
    case "settings:focus":
      return AppMessage.ToggledZenMode()
    default:
      return null
  }
}

export const renderWorkspaceNavTree = (
  h: AppViewH,
  model: AppModel,
  ctx: WorkspaceHeaderViewContext
) => {
  const currentId = workspaceNavTreeCurrentId(ctx)
  return NavTree(h, {
    key: "workspace-nav-tree",
    open: model.navTreeOpen,
    onClose: AppMessage.ClosedNavTree(),
    testId: "workspace-nav-tree",
    tree: ConnectorTree(h, {
      key: `workspace-nav-tree-list-${currentId ?? "none"}`,
      props: {
        label: "Navigation",
        nodes: buildWorkspaceNavTree(model, ctx) as ReadonlyArray<never>,
        testId: "workspace-nav",
        ...(currentId !== undefined ? { currentId } : {})
      },
      onEmit: { Selected: ({ id }) => AppMessage.PickedNavTree({ id }) }
    })
  })
}

export { type DesktopHostSelectSummary }
