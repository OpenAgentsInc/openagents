// Single unified 4-primitive ChatAppShell shared across Web, Desktop, and Mobile (#14577):
// 1. ShellHeader + Left Sidebar (threads, project folders, Account + USD credits)
// 2. Center Message Stream
// 3. 4-Control Input Bar (OAComposer: +, input, voice, send/stop)
// 4. Right ChatInfoSidebar (environment, repo/branch, diffs, connectors) + AccountRecoveryModal
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Clock, Effect, Layer, Schema, Stream } from "effect"
import type { UiSlot } from "@openagentsinc/ui"
import { extractMessageRsiCards } from "@openagentsinc/ui/ai"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { Icon } from "@openagentsinc/ui/icons"
import {
  RsiChatInfoLoopSnapshot,
  RsiChatInfoSection,
  RsiOnboardingCalibrationCard,
  RsiPromotionReceiptCard
} from "@openagentsinc/ui/rsi"
import {
  Input,
  LoadingIndicator,
  MarkdownView,
  MoreMenu,
  type MenuActionItem
} from "@openagentsinc/ui/primitives"
import { ThemeProvider, type UiTheme } from "@openagentsinc/ui/tokens"

export type UiThemePreference = UiTheme
import {
  ChatInfoSidebar,
  ShellHeader,
  Sidebar,
  SidebarAccountMenu,
  SidebarBackdrop,
  type ChatInfoConnectorItem,
  type ChatInfoFileItem,
  type SidebarProjectFolder,
  type SidebarThread
} from "@openagentsinc/ui/workbench"
import { AccountRecoveryModal } from "../components/AccountRecoveryModal.ts"
import {
  computeNextRaisedCapMicros,
  deriveConversationRsiLoopSnapshot,
  RsiClientLoopOverride
} from "../components/rsiSidebarBridge.ts"
import { RsiCardActionClient } from "../services/RsiCardActionClient.ts"
import {
  ChatConversationSnapshot,
  ChatConversationSummary,
  ChatMessageRecord,
  ChatProjectSummary,
  ChatRightRailInfo,
  type ChatSendMessageResult,
  ChatSidebarSnapshot,
  ChatTransport,
  ChatTransportPlatform,
  ChatVoiceStatus
} from "./ChatTransport.ts"

export type ChatRightPaneMode =
  | "closed"
  | "chat_info"
  | "approvals"
  | "qwen4_inference"
  | "surgery_studio"

export interface ChatAppShellHeaderOptions<Msg> {
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly sidebarOpen: boolean
  readonly onToggleSidebar: Msg
  readonly sidebarToggleTestId: string
  readonly title: string
  readonly titleHidden?: boolean | undefined
  readonly titleTestId: string
  readonly hideSidebarToggle?: boolean | undefined
  readonly ring?:
    | {
        readonly state: "active" | "working"
        readonly label: string
        readonly testId?: string | undefined
      }
    | undefined
  readonly focus: boolean
  readonly onExitFocus: Msg
  readonly exitFocusTestId: string
  readonly rightPanelOpen?: boolean | undefined
  readonly onToggleRightPanel?: Msg | undefined
  readonly rightPanelToggleTestId?: string | undefined
  readonly menuKey: string
  readonly menuTestId: string
  readonly menuItems: ReadonlyArray<MenuActionItem>
  readonly onPickMenu: (value: string) => Msg | undefined
}

/**
 * Single canonical ShellHeader for the 4-primitive workspace across Web, Desktop, and Mobile.
 */
export const renderChatAppShellHeader = <Msg>(
  h: Html.H<Msg>,
  opts: ChatAppShellHeaderOptions<Msg>
) =>
  ShellHeader(h, {
    ...(opts.className !== undefined ? { className: opts.className } : {}),
    ...(opts.testId !== undefined ? { testId: opts.testId } : {}),
    ...(opts.attrs !== undefined ? { attrs: opts.attrs } : {}),
    leading: "none" as const,
    ...(opts.hideSidebarToggle === true
      ? {}
      : {
          sidebarToggle: {
            open: opts.sidebarOpen,
            onToggle: opts.onToggleSidebar,
            testId: opts.sidebarToggleTestId
          }
        }),
    title: opts.title,
    ...(opts.titleHidden !== undefined ? { titleHidden: opts.titleHidden } : {}),
    titleTestId: opts.titleTestId,
    ...(opts.ring !== undefined ? { ring: opts.ring } : {}),
    focus: opts.focus,
    onExitFocus: opts.onExitFocus,
    exitFocusTestId: opts.exitFocusTestId,
    ...(opts.onToggleRightPanel !== undefined && opts.rightPanelToggleTestId !== undefined
      ? {
          panelToggle: {
            open: opts.rightPanelOpen ?? false,
            onToggle: opts.onToggleRightPanel,
            label: "chat info",
            icon: "info" as const,
            title: "Chat info (⌘I)",
            testId: opts.rightPanelToggleTestId
          }
        }
      : {}),
    menu: MoreMenu(h, {
      key: opts.menuKey,
      label: "More",
      size: "md",
      align: "end",
      testId: opts.menuTestId,
      items: opts.menuItems,
      onPick: opts.onPickMenu
    })
  })

export interface ChatAppShellRecoveryModalOptions<Msg> {
  readonly key: string
  readonly open: boolean
  readonly accountId: string | null
  readonly signedIn: boolean
  readonly isDesktop: boolean
  readonly onClose: Msg
}

export interface ChatAppShellFrameOptions<
  Msg,
  RHeader = never,
  RSidebar = never,
  RResize = never,
  RCenter = never,
  RRight = never,
  ROverlay = never
> {
  readonly platform: ChatTransportPlatform
  readonly theme?: UiThemePreference | undefined
  readonly sidebarOpen: boolean
  readonly focusMode?: boolean | undefined
  readonly hydrated?: boolean | undefined
  readonly rightPaneMode: ChatRightPaneMode
  readonly qwen4VizOpen?: boolean | undefined
  readonly header: UiSlot<Msg, RHeader>
  readonly sidebar: UiSlot<Msg, RSidebar>
  readonly onCloseSidebar: Msg
  readonly sidebarBackdropTestId?: string | undefined
  readonly sidebarResizeHandle?: UiSlot<Msg, RResize> | undefined
  readonly center: UiSlot<Msg, RCenter>
  readonly rightPanel: UiSlot<Msg, RRight>
  readonly recoveryModal: ChatAppShellRecoveryModalOptions<Msg>
  readonly overlays?: ReadonlyArray<UiSlot<Msg, ROverlay>> | undefined
}

export const renderSharedRecoveryModal = <Msg>(
  h: Html.H<Msg>,
  opts: ChatAppShellRecoveryModalOptions<Msg>
) =>
  opts.open
    ? AccountRecoveryModal(h, {
        key: opts.key,
        props: {
          open: true,
          accountId: opts.accountId,
          signedIn: opts.signedIn,
          isDesktop: opts.isDesktop
        },
        onEmit: {
          RequestedClose: () => opts.onClose
        }
      })
    : null

/**
 * Single unified 4-primitive workspace frame shared across Web (`App.ts`),
 * Desktop (`entry.app.ts` / `OpenAgentsApp.ts`), and Mobile (`entry.mobile.ts` / `OpenAgentsApp.ts`).
 */
export const renderChatAppShellFrame = <
  Msg,
  RHeader = never,
  RSidebar = never,
  RResize = never,
  RCenter = never,
  RRight = never,
  ROverlay = never
>(
  h: Html.H<Msg>,
  opts: ChatAppShellFrameOptions<Msg, RHeader, RSidebar, RResize, RCenter, RRight, ROverlay>
) => {
  const backdrop = opts.sidebarOpen
    ? SidebarBackdrop(h, {
        ...(opts.sidebarBackdropTestId !== undefined
          ? { testId: opts.sidebarBackdropTestId }
          : {}),
        onClose: opts.onCloseSidebar
      })
    : null

  const recoveryModalNode = renderSharedRecoveryModal(h, opts.recoveryModal)
  const extraOverlays = opts.overlays ?? []

  if (opts.platform === "web") {
    return ThemeProvider(h, {
      theme: opts.theme ?? "dark",
      className: "fixed inset-x-0 flex w-full flex-col overflow-hidden overscroll-none"
    })
      .attr("data-slot", "app-viewport")
      .children(
        h.div
          .attrs({
            "data-slot": "workspace-shell",
            "data-chat-shell": "unified",
            "data-platform": "web",
            "data-sidebar-open": opts.sidebarOpen ? "true" : "false",
            "data-right-pane-mode": opts.rightPaneMode,
            "data-hydrated": opts.hydrated ? "true" : undefined
          })
          .children(
            backdrop,
            opts.sidebar,
            opts.sidebarResizeHandle ?? null,
            h.div.attrs({ "data-slot": "workspace-frame" }).children(
              opts.header,
              h.div
                .class("flex flex-1 min-w-0 min-h-0 overflow-hidden")
                .children(opts.center, opts.rightPanel)
            )
          ),
        recoveryModalNode,
        ...extraOverlays
      )
  }

  return h.div
    .class("oa-app-workspace")
    .attrs({
      "data-chat-shell": "unified",
      "data-platform": opts.platform,
      "data-sidebar-open": opts.sidebarOpen ? "true" : "false",
      "data-focus-mode": opts.focusMode ? "true" : undefined
    })
    .children(
      opts.header,
      h.div.class("oa-app-body").children(
        backdrop,
        opts.sidebar,
        h.div.class("oa-app-main").children(
          h.div
            .class("oa-app-content-split")
            .attrs({
              "data-right-pane-mode": opts.rightPaneMode,
              "data-qwen4-viz-open": opts.qwen4VizOpen ? "true" : "false"
            })
            .children(opts.center, opts.rightPanel)
        )
      ),
      recoveryModalNode,
      ...extraOverlays
    )
}

// ---------------------------------------------------------------------------
// Transport-driven unified ChatAppShell component (powered by Effect ChatTransport)
// ---------------------------------------------------------------------------

export const ChatAppShellProps = Schema.Struct({
  initialConversationId: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  userLabel: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.NullOr(Schema.String)),
  creditsBadge: Schema.optional(Schema.NullOr(Schema.String)),
  signedIn: Schema.optional(Schema.Boolean)
})
export type ChatAppShellProps = typeof ChatAppShellProps.Type

export const ChatAppShellModel = Schema.Struct({
  booted: Schema.Boolean,
  platform: ChatTransportPlatform,
  sidebarOpen: Schema.Boolean,
  sidebarSearchOpen: Schema.Boolean,
  sidebarSearchQuery: Schema.String,
  chatInfoOpen: Schema.Boolean,
  chatInfoConnectorsOpen: Schema.Boolean,
  chatInfoFilesExpanded: Schema.Boolean,
  focusMode: Schema.Boolean,
  recoveryModalOpen: Schema.Boolean,
  loadingSidebar: Schema.Boolean,
  loadingConversation: Schema.Boolean,
  conversationId: Schema.String,
  title: Schema.String,
  conversations: Schema.Array(ChatConversationSummary),
  projects: Schema.Array(ChatProjectSummary),
  expandedProjectIds: Schema.Array(Schema.String),
  messages: Schema.Array(ChatMessageRecord),
  rightRail: ChatRightRailInfo,
  rsiLoopOverrides: Schema.optional(Schema.Record(Schema.String, RsiClientLoopOverride)),
  draft: Schema.String,
  streaming: Schema.Boolean,
  voiceStatus: ChatVoiceStatus
})
export type ChatAppShellModel = typeof ChatAppShellModel.Type

export const ChatAppShellMsg = UiSchema.TaggedEnum({
  AutoBoot: {},
  SidebarLoaded: {
    platform: ChatTransportPlatform,
    snapshot: ChatSidebarSnapshot
  },
  SelectedConversation: { conversationId: Schema.String },
  ConversationLoaded: {
    snapshot: ChatConversationSnapshot,
    rightRail: ChatRightRailInfo
  },
  RightRailLoaded: { rightRail: ChatRightRailInfo },
  StartedNewConversation: { projectId: Schema.NullOr(Schema.String) },
  ConversationCreated: {
    conversationId: Schema.String,
    projectId: Schema.NullOr(Schema.String),
    updatedMs: Schema.Number
  },
  ChangedDraft: { prompt: Schema.String },
  SubmittedPrompt: { prompt: Schema.String },
  MessageSent: {
    accepted: Schema.Boolean,
    conversationId: Schema.String,
    snapshot: Schema.optional(ChatConversationSnapshot)
  },
  RequestedStopTurn: {},
  TurnStopped: {},
  ToggledSidebar: {},
  ClosedSidebar: {},
  ToggledSidebarSearch: {},
  UpdatedSidebarSearch: { query: Schema.String },
  ToggledProjectFolder: { projectId: Schema.String },
  ToggledChatInfo: {},
  ToggledChatInfoConnectors: {},
  ToggledChatInfoFiles: {},
  ToggledFocusMode: {},
  ToggledVoice: { mode: Schema.Literals(["live", "dictation"]) },
  StoppedVoice: {},
  VoiceStatusChanged: { status: ChatVoiceStatus },
  OpenedRecoveryModal: {},
  ClosedRecoveryModal: {},
  SelectedRsiPresetCap: { loopId: Schema.String, capMicros: Schema.Number },
  StartedRsiLoop: { loopId: Schema.String, selectedCapMicros: Schema.Number },
  ToggledRsiPause: { action: Schema.Literals(["pause", "resume"]), loopId: Schema.String },
  RaisedRsiCap: { loopId: Schema.String, nextCapMicros: Schema.optional(Schema.Number) },
  SettledRsiAction: { loopId: Schema.String, ok: Schema.Boolean, override: Schema.NullOr(RsiClientLoopOverride) }
})
export type ChatAppShellMsg = typeof ChatAppShellMsg.Type

export class LoadSidebarCmd extends Command.Service<LoadSidebarCmd>()(
  "openagents/ChatShellLoadSidebar",
  {
    args: {},
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return () =>
        Effect.gen(function* () {
          const snapshot = yield* transport.listSidebar().pipe(
            Effect.catch(() =>
              Effect.succeed<ChatSidebarSnapshot>({
                conversations: [],
                projects: [],
                activeTeamId: null
              })
            )
          )
          return ChatAppShellMsg.SidebarLoaded({
            platform: transport.platform,
            snapshot
          })
        })
    })
  )
}

export class LoadConversationCmd extends Command.Service<LoadConversationCmd>()(
  "openagents/ChatShellLoadConversation",
  {
    args: { conversationId: Schema.String },
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return ({ conversationId }) =>
        Effect.gen(function* () {
          const snapshot = yield* transport.loadConversation(conversationId).pipe(
            Effect.catch(() =>
              Effect.succeed<ChatConversationSnapshot>({
                conversationId,
                title: "New chat",
                messages: [],
                running: false
              })
            )
          )
          const rightRail = yield* transport.loadRightRailInfo(conversationId).pipe(
            Effect.catch(() =>
              Effect.succeed<ChatRightRailInfo>({
                executionTarget: transport.platform === "desktop" ? "desktop" : "cloud",
                environmentName: transport.platform === "desktop" ? "This Mac" : "Cloud Sandbox",
                repoSlug: null,
                branchName: null,
                diffFiles: [],
                connectors: []
              })
            )
          )
          return ChatAppShellMsg.ConversationLoaded({ snapshot, rightRail })
        })
    })
  )
}

export class LoadRightRailCmd extends Command.Service<LoadRightRailCmd>()(
  "openagents/ChatShellLoadRightRail",
  {
    args: { conversationId: Schema.String },
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return ({ conversationId }) =>
        Effect.gen(function* () {
          const rightRail = yield* transport.loadRightRailInfo(conversationId).pipe(
            Effect.catch(() =>
              Effect.succeed<ChatRightRailInfo>({
                executionTarget: transport.platform === "desktop" ? "desktop" : "cloud",
                environmentName: transport.platform === "desktop" ? "This Mac" : "Cloud Sandbox",
                repoSlug: null,
                branchName: null,
                diffFiles: [],
                connectors: []
              })
            )
          )
          return ChatAppShellMsg.RightRailLoaded({ rightRail })
        })
    })
  )
}

export class CreateConversationCmd extends Command.Service<CreateConversationCmd>()(
  "openagents/ChatShellCreateConversation",
  {
    args: { projectId: Schema.NullOr(Schema.String) },
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return ({ projectId }) =>
        Effect.gen(function* () {
          const created = yield* transport
            .createConversation({ ...(projectId ? { projectId } : {}) })
            .pipe(Effect.catch(() => Effect.succeed({ conversationId: "" })))
          const updatedMs = yield* Clock.currentTimeMillis
          return ChatAppShellMsg.ConversationCreated({
            conversationId: created.conversationId,
            projectId,
            updatedMs
          })
        })
    })
  )
}

export class SendMessageCmd extends Command.Service<SendMessageCmd>()(
  "openagents/ChatShellSendMessage",
  {
    args: {
      conversationId: Schema.String,
      prompt: Schema.String
    },
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return ({ conversationId, prompt }) =>
        Effect.gen(function* () {
          const res = yield* transport
            .sendMessage({ conversationId, prompt })
            .pipe(
              Effect.catch(
                (): Effect.Effect<ChatSendMessageResult> =>
                  Effect.succeed({ accepted: false, conversationId })
              )
            )
          return ChatAppShellMsg.MessageSent({
            accepted: res.accepted,
            conversationId: res.conversationId,
            ...(res.snapshot !== undefined ? { snapshot: res.snapshot } : {})
          })
        })
    })
  )
}

export class StopTurnCmd extends Command.Service<StopTurnCmd>()(
  "openagents/ChatShellStopTurn",
  {
    args: { conversationId: Schema.String },
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return ({ conversationId }) =>
        Effect.gen(function* () {
          yield* transport.stopTurn(conversationId).pipe(Effect.catch(() => Effect.void))
          return ChatAppShellMsg.TurnStopped()
        })
    })
  )
}

export class ToggleVoiceCmd extends Command.Service<ToggleVoiceCmd>()(
  "openagents/ChatShellToggleVoice",
  {
    args: { mode: Schema.Literals(["live", "dictation"]) },
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return ({ mode }) =>
        Effect.gen(function* () {
          const res = yield* transport
            .toggleVoice(mode)
            .pipe(Effect.catch(() => Effect.succeed({ status: "error" as const })))
          return ChatAppShellMsg.VoiceStatusChanged({ status: res.status })
        })
    })
  )
}

export class StopVoiceCmd extends Command.Service<StopVoiceCmd>()(
  "openagents/ChatShellStopVoice",
  {
    args: {},
    success: ChatAppShellMsg
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const transport = yield* ChatTransport
      return () =>
        Effect.gen(function* () {
          yield* transport.stopVoice().pipe(Effect.catch(() => Effect.void))
          return ChatAppShellMsg.VoiceStatusChanged({ status: "idle" as const })
        })
    })
  )
}

const ExecuteShellRsiActionCmd = Command.make(
  "openagents/ChatShellRsiAction",
  {
    args: {
      kind: Schema.Literals(["select_cap", "start", "pause", "resume", "raise_cap"]),
      loopId: Schema.String,
      capMicros: Schema.optional(Schema.Number),
      conversationId: Schema.String,
      baseSnapshot: Schema.NullOr(RsiChatInfoLoopSnapshot)
    },
    mode: "switch"
  },
  ({ kind, loopId, capMicros, conversationId, baseSnapshot }) => {
    const reqOpts = { conversationId, baseSnapshot }
    const effect =
      kind === "select_cap"
        ? RsiCardActionClient.selectPresetCap(loopId, capMicros ?? 50_000_000, reqOpts)
        : kind === "start"
          ? RsiCardActionClient.startLoop(loopId, capMicros, reqOpts)
          : kind === "pause"
            ? RsiCardActionClient.pauseLoop(loopId, reqOpts)
            : kind === "resume"
              ? RsiCardActionClient.resumeLoop(loopId, reqOpts)
              : RsiCardActionClient.raiseCap(loopId, capMicros ?? 50_000_000, reqOpts)
    return effect.pipe(
      Effect.map((res) =>
        ChatAppShellMsg.SettledRsiAction({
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
          ChatAppShellMsg.SettledRsiAction({
            loopId,
            ok: false,
            override: null
          })
        )
      )
    )
  }
)

export const ChatAppShellCommandsLive = Layer.fresh(
  Layer.mergeAll(
    LoadSidebarCmd.layer,
    LoadConversationCmd.layer,
    LoadRightRailCmd.layer,
    CreateConversationCmd.layer,
    SendMessageCmd.layer,
    StopTurnCmd.layer,
    ToggleVoiceCmd.layer,
    StopVoiceCmd.layer
  )
)

const EMPTY_RIGHT_RAIL: ChatRightRailInfo = {
  executionTarget: "cloud",
  environmentName: "Cloud Sandbox",
  repoSlug: null,
  branchName: null,
  diffFiles: [],
  connectors: []
}

const inferFileKind = (path: string): "image" | "video" | "code" | "doc" | "file" => {
  const lower = path.toLowerCase()
  if (/\.(png|jpg|jpeg|gif|webp|svg)$/.test(lower)) return "image"
  if (/\.(mp4|mov|webm)$/.test(lower)) return "video"
  if (/\.(md|txt|pdf|docx)$/.test(lower)) return "doc"
  if (/\.(ts|tsx|js|jsx|py|rs|go|swift|kt|coax|css|json|html)$/.test(lower)) return "code"
  return "file"
}

export const ChatAppShell = Html.component({
  name: "ChatAppShell",
  props: ChatAppShellProps,
  model: ChatAppShellModel,
  message: ChatAppShellMsg,
  restore: false
}).make({
  init: ($) => {
    const initialId = $.props.initialConversationId?.trim() ?? ""
    return {
      booted: false,
      platform: "web" as const,
      sidebarOpen: true,
      sidebarSearchOpen: false,
      sidebarSearchQuery: "",
      chatInfoOpen: true,
      chatInfoConnectorsOpen: true,
      chatInfoFilesExpanded: false,
      focusMode: false,
      recoveryModalOpen: false,
      loadingSidebar: true,
      loadingConversation: initialId.length > 0,
      conversationId: initialId,
      title: "New chat",
      conversations: [],
      projects: [],
      expandedProjectIds: [],
      messages: [],
      rightRail: EMPTY_RIGHT_RAIL,
      draft: "",
      streaming: false,
      voiceStatus: "idle" as const
    }
  },

  subscriptions: ({ model }) => {
    if (model.booted) return []
    return [
      Subscription.make(
        "openagents/ChatAppShellBoot",
        Stream.make(ChatAppShellMsg.AutoBoot())
      )
    ]
  },

  update: {
    AutoBoot: ($) => {
      const initialId = $.model.conversationId.trim()
      return $.evolve({ booted: true }).run(
        LoadSidebarCmd.make({}),
        initialId.length > 0
          ? LoadConversationCmd.make({ conversationId: initialId })
          : LoadRightRailCmd.make({ conversationId: "" })
      )
    },

    SidebarLoaded: ($, { platform, snapshot }) =>
      $.evolve({
        platform,
        loadingSidebar: false,
        conversations: [...snapshot.conversations],
        projects: [...snapshot.projects]
      }),

    SelectedConversation: ($, { conversationId }) =>
      $.evolve({
        conversationId,
        loadingConversation: true
      }).run(LoadConversationCmd.make({ conversationId })),

    ConversationLoaded: ($, { snapshot, rightRail }) =>
      $.evolve({
        loadingConversation: false,
        conversationId: snapshot.conversationId,
        title: snapshot.title || "New chat",
        messages: [...snapshot.messages],
        streaming: snapshot.running,
        rightRail
      }),

    RightRailLoaded: ($, { rightRail }) => $.evolve({ rightRail }),

    StartedNewConversation: ($, { projectId }) =>
      $.evolve({
        messages: [],
        title: "New chat",
        streaming: false,
        draft: ""
      }).run(CreateConversationCmd.make({ projectId })),

    ConversationCreated: ($, { conversationId, projectId, updatedMs }) => {
      if (!conversationId) return $.model
      const nextConv: ChatConversationSummary = {
        id: conversationId,
        title: "New chat",
        projectId,
        updatedMs,
        pinned: false,
        running: false
      }
      return $.evolve({
        conversationId,
        title: "New chat",
        conversations: [
          nextConv,
          ...$.model.conversations.filter((c) => c.id !== conversationId)
        ]
      }).run(LoadRightRailCmd.make({ conversationId }))
    },

    ChangedDraft: ($, { prompt }) => $.evolve({ draft: prompt }),

    SubmittedPrompt: ($, { prompt }) => {
      const clean = prompt.trim()
      if (!clean) return $.model
      const lastCreatedMs = $.model.messages.at(-1)?.createdMs ?? 0
      const userMsg: ChatMessageRecord = {
        id: `user-${$.model.messages.length + 1}`,
        role: "user",
        text: clean,
        streaming: false,
        errorText: "",
        createdMs: lastCreatedMs + 1
      }
      return $.evolve({
        draft: "",
        streaming: true,
        messages: [...$.model.messages, userMsg]
      }).run(
        SendMessageCmd.make({
          conversationId: $.model.conversationId,
          prompt: clean
        })
      )
    },

    MessageSent: ($, { accepted, conversationId, snapshot }) =>
      snapshot
        ? $.evolve({
            conversationId: snapshot.conversationId || conversationId || $.model.conversationId,
            title: snapshot.title || $.model.title,
            messages: [...snapshot.messages],
            streaming: snapshot.running
          })
        : $.evolve({
            conversationId: conversationId || $.model.conversationId,
            streaming: accepted
          }),

    RequestedStopTurn: ($) =>
      $.evolve({ streaming: false }).run(
        StopTurnCmd.make({ conversationId: $.model.conversationId })
      ),

    TurnStopped: ($) => $.evolve({ streaming: false }),
    ToggledSidebar: ($) => $.evolve({ sidebarOpen: !$.model.sidebarOpen }),
    ClosedSidebar: ($) => $.evolve({ sidebarOpen: false }),
    ToggledSidebarSearch: ($) =>
      $.evolve({
        sidebarSearchOpen: !$.model.sidebarSearchOpen,
        sidebarSearchQuery: $.model.sidebarSearchOpen ? "" : $.model.sidebarSearchQuery
      }),
    UpdatedSidebarSearch: ($, { query }) => $.evolve({ sidebarSearchQuery: query }),
    ToggledProjectFolder: ($, { projectId }) => {
      const has = $.model.expandedProjectIds.includes(projectId)
      return $.evolve({
        expandedProjectIds: has
          ? $.model.expandedProjectIds.filter((id) => id !== projectId)
          : [...$.model.expandedProjectIds, projectId]
      })
    },
    ToggledChatInfo: ($) => $.evolve({ chatInfoOpen: !$.model.chatInfoOpen }),
    ToggledChatInfoConnectors: ($) =>
      $.evolve({ chatInfoConnectorsOpen: !$.model.chatInfoConnectorsOpen }),
    ToggledChatInfoFiles: ($) =>
      $.evolve({ chatInfoFilesExpanded: !$.model.chatInfoFilesExpanded }),
    ToggledFocusMode: ($) => $.evolve({ focusMode: !$.model.focusMode }),
    ToggledVoice: ($, { mode }) => $.run(ToggleVoiceCmd.make({ mode })),
    StoppedVoice: ($) => $.run(StopVoiceCmd.make({})),
    VoiceStatusChanged: ($, { status }) => $.evolve({ voiceStatus: status }),
    OpenedRecoveryModal: ($) => $.evolve({ recoveryModalOpen: true }),
    ClosedRecoveryModal: ($) => $.evolve({ recoveryModalOpen: false }),
    SelectedRsiPresetCap: ($, { loopId, capMicros }) => {
      const baseSnap = deriveConversationRsiLoopSnapshot({
        messages: $.model.messages,
        overridesByLoopId: $.model.rsiLoopOverrides
      })
      const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
      return $.evolve({
        rsiLoopOverrides: {
          ...($.model.rsiLoopOverrides ?? {}),
          [loopId]: {
            ...prev,
            loopId,
            monthlyCapUsdMicros: capMicros,
            busyAction: "select_cap",
            selectingCapMicros: capMicros
          }
        }
      }).run(
        ExecuteShellRsiActionCmd.make({
          kind: "select_cap",
          loopId,
          capMicros,
          conversationId: $.model.conversationId,
          baseSnapshot: baseSnap
        })
      )
    },
    StartedRsiLoop: ($, { loopId, selectedCapMicros }) => {
      const baseSnap = deriveConversationRsiLoopSnapshot({
        messages: $.model.messages,
        overridesByLoopId: $.model.rsiLoopOverrides
      })
      const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
      return $.evolve({
        rsiLoopOverrides: {
          ...($.model.rsiLoopOverrides ?? {}),
          [loopId]: {
            ...prev,
            loopId,
            status: "active",
            monthlyCapUsdMicros: selectedCapMicros,
            busyAction: "start"
          }
        }
      }).run(
        ExecuteShellRsiActionCmd.make({
          kind: "start",
          loopId,
          capMicros: selectedCapMicros,
          conversationId: $.model.conversationId,
          baseSnapshot: baseSnap
        })
      )
    },
    ToggledRsiPause: ($, { action, loopId }) => {
      const baseSnap = deriveConversationRsiLoopSnapshot({
        messages: $.model.messages,
        overridesByLoopId: $.model.rsiLoopOverrides
      })
      const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
      return $.evolve({
        rsiLoopOverrides: {
          ...($.model.rsiLoopOverrides ?? {}),
          [loopId]: {
            ...prev,
            loopId,
            status: action === "pause" ? "paused_user" : "active",
            busyAction: action
          }
        }
      }).run(
        ExecuteShellRsiActionCmd.make({
          kind: action,
          loopId,
          conversationId: $.model.conversationId,
          baseSnapshot: baseSnap
        })
      )
    },
    RaisedRsiCap: ($, { loopId, nextCapMicros }) => {
      const baseSnap = deriveConversationRsiLoopSnapshot({
        messages: $.model.messages,
        overridesByLoopId: $.model.rsiLoopOverrides
      })
      const resolvedCap =
        nextCapMicros ?? computeNextRaisedCapMicros(baseSnap?.monthlyCapUsdMicros ?? 40_000_000)
      const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
      return $.evolve({
        rsiLoopOverrides: {
          ...($.model.rsiLoopOverrides ?? {}),
          [loopId]: {
            ...prev,
            loopId,
            status: "active",
            monthlyCapUsdMicros: resolvedCap,
            busyAction: "raise_cap"
          }
        }
      }).run(
        ExecuteShellRsiActionCmd.make({
          kind: "raise_cap",
          loopId,
          capMicros: resolvedCap,
          conversationId: $.model.conversationId,
          baseSnapshot: baseSnap
        })
      )
    },
    SettledRsiAction: ($, { loopId, ok, override }) => {
      const prev = $.model.rsiLoopOverrides?.[loopId] ?? { loopId }
      return $.evolve({
        rsiLoopOverrides: {
          ...($.model.rsiLoopOverrides ?? {}),
          [loopId]:
            ok && override !== null
              ? override
              : { ...prev, loopId, busyAction: null, selectingCapMicros: null }
        }
      })
    }
  },

  view: (h, model) => {
    const props = h.props
    const needle = model.sidebarSearchQuery.trim().toLowerCase()
    const filteredConvs = needle
      ? model.conversations.filter((c) => c.title.toLowerCase().includes(needle))
      : model.conversations

    const renderThread = (conv: ChatConversationSummary): SidebarThread<ChatAppShellMsg> => ({
      key: conv.id,
      title: conv.title || "New chat",
      state: conv.running ? "working" : conv.id === model.conversationId ? "current" : "idle",
      current: conv.id === model.conversationId,
      testId: `chat-shell-thread-${conv.id}`,
      onSelect: ChatAppShellMsg.SelectedConversation({ conversationId: conv.id })
    })

    const activeProjects = model.projects.filter((p) => !p.archived)
    const projectIds = new Set(activeProjects.map((p) => p.id))
    const folders: Array<SidebarProjectFolder<ChatAppShellMsg>> = activeProjects.map((project) => {
      const threads = filteredConvs.filter((c) => c.projectId === project.id).map(renderThread)
      return {
        id: project.id,
        name: project.name,
        expanded:
          needle.length > 0 ||
          model.expandedProjectIds.includes(project.id) ||
          threads.some((t) => t.current),
        active: threads.some((t) => t.current),
        threads,
        onToggle: ChatAppShellMsg.ToggledProjectFolder({ projectId: project.id }),
        onNewChat: ChatAppShellMsg.StartedNewConversation({ projectId: project.id }),
        testId: `chat-shell-folder-${project.id}`,
        newChatTestId: `chat-shell-folder-new-${project.id}`
      }
    })

    const ungroupedConvs = filteredConvs.filter(
      (c) => !(c.projectId && projectIds.has(c.projectId))
    )

    const userLabel = props.userLabel ?? "Account"
    const initials = userLabel.trim().slice(0, 2).toUpperCase() || "OA"
    const voiceLive = model.voiceStatus === "connected" || model.voiceStatus === "connecting"

    const header = renderChatAppShellHeader(h, {
      className: model.platform === "web" ? undefined : "oa-app-header",
      testId: "chat-shell-header",
      attrs: {
        "data-slot": model.platform === "web" ? "workspace-header" : "app-header",
        "data-sidebar-open": model.sidebarOpen ? "true" : "false"
      },
      sidebarOpen: model.sidebarOpen,
      onToggleSidebar: ChatAppShellMsg.ToggledSidebar(),
      sidebarToggleTestId: "chat-shell-sidebar-toggle",
      title: model.title,
      titleTestId: "chat-shell-header-title",
      ...(voiceLive
        ? { ring: { state: "active" as const, label: "Voice live" } }
        : model.streaming
          ? { ring: { state: "working" as const, label: "Working" } }
          : {}),
      focus: model.focusMode,
      onExitFocus: ChatAppShellMsg.ToggledFocusMode(),
      exitFocusTestId: "chat-shell-exit-focus",
      rightPanelOpen: model.chatInfoOpen,
      onToggleRightPanel: ChatAppShellMsg.ToggledChatInfo(),
      rightPanelToggleTestId: "chat-shell-info-toggle",
      menuKey: "chat-shell-header-menu",
      menuTestId: "chat-shell-header-menu",
      menuItems: [
        {
          value: "voice",
          label: voiceLive ? "End voice" : "Voice",
          icon: "audio-lines",
          testId: "chat-shell-menu-voice"
        },
        {
          value: "focus",
          label: "Focus",
          icon: "maximize-2",
          separatorBefore: true,
          testId: "chat-shell-menu-focus"
        }
      ],
      onPickMenu: (value) => {
        if (value === "voice") {
          return voiceLive
            ? ChatAppShellMsg.StoppedVoice()
            : ChatAppShellMsg.ToggledVoice({ mode: "live" })
        }
        if (value === "focus") return ChatAppShellMsg.ToggledFocusMode()
        return undefined
      }
    })

    const sidebar = Sidebar(h, {
      key: "chat-shell-sidebar",
      label: "Threads",
      testId: "chat-shell-sidebar",
      footerTestId: "chat-shell-sidebar-account",
      onNew: ChatAppShellMsg.StartedNewConversation({ projectId: null }),
      newTestId: "chat-shell-new-chat",
      searchToggle: {
        open: model.sidebarSearchOpen,
        onToggle: ChatAppShellMsg.ToggledSidebarSearch(),
        label: "Search chats",
        testId: "chat-shell-search-toggle"
      },
      top: model.sidebarSearchOpen
        ? Input(h, {
            value: model.sidebarSearchQuery,
            placeholder: "Search chats",
            size: "xs",
            variant: "outline",
            clearable: true,
            startAdornment: Icon(h, { name: "search", size: 14 }),
            ariaLabel: "Search chats",
            testId: "chat-shell-search-input",
            onInput: (query) => ChatAppShellMsg.UpdatedSidebarSearch({ query }),
            onClear: ChatAppShellMsg.UpdatedSidebarSearch({ query: "" })
          })
        : undefined,
      loading: model.loadingSidebar && model.conversations.length === 0,
      emptyLabel: needle ? "No matches" : "No threads",
      pinnedThreads: filteredConvs.filter((c) => c.pinned).map(renderThread),
      folders,
      threads: ungroupedConvs.filter((c) => !c.pinned).map(renderThread),
      profile: SidebarAccountMenu(h, {
        key: "chat-shell-account-menu",
        props: {
          userLabel,
          userEmail: props.userEmail ?? null,
          initials,
          creditsBadge: props.creditsBadge ?? "$0.00",
          creditsTestId: "chat-shell-credits",
          authAction: props.signedIn === false ? "sign-in" : "sign-out",
          testId: "chat-shell-account-trigger"
        },
        onEmit: {
          Picked: ({ action }) =>
            action === "privacy" ? ChatAppShellMsg.OpenedRecoveryModal() : undefined,
          PickedWorkspace: () => undefined
        }
      })
    })

    const center = h.main
      .key("chat-shell-main")
      .class(model.platform === "web" ? "flex flex-1 flex-col min-w-0 min-h-0" : "oa-app-shell")
      .attrs({
        "data-testid": "chat-shell-stream-container",
        "data-has-messages": model.messages.length > 0 ? "true" : "false"
      })
      .children(
        model.loadingConversation && model.messages.length === 0
          ? h.div
              .attrs({ "data-testid": "chat-shell-loading" })
              .children(LoadingIndicator(h, { size: 16, label: "Loading chat" }))
          : h.div
              .class("oa-app-thread flex-1 overflow-y-auto")
              .attrs({ "data-testid": "chat-shell-stream" })
              .children(
                ...model.messages.map((msg) => {
                  const extractedRsi =
                    msg.role === "assistant"
                      ? extractMessageRsiCards(
                          {
                            id: msg.id,
                            role: "assistant",
                            turn: 1,
                            thinking: "",
                            text: msg.text,
                            tools: [],
                            streaming: msg.streaming,
                            ending: msg.streaming ? null : "finished"
                          },
                          msg.text
                        )
                      : null
                  const proseText = extractedRsi ? extractedRsi.textWithoutBlocks : msg.text
                  return h.div
                    .key(msg.id)
                    .class("oa-app-msg")
                    .attrs({
                      "data-role": msg.role,
                      "data-testid":
                        msg.role === "user" ? "chat-shell-user-msg" : "chat-shell-assistant-msg"
                    })
                    .children(
                      msg.role === "user"
                        ? h.div.class("oa-app-user-text").children(msg.text)
                        : h.div.class("flex flex-col gap-2.5").children(
                            proseText.length > 0
                              ? MarkdownView(h, {
                                  content: proseText,
                                  className: "oa-app-reply",
                                  copyKey: `shell-md-${msg.id}`,
                                  streaming: msg.streaming
                                })
                              : null,
                            ...(extractedRsi?.calibrations ?? []).map((item) => {
                              const ov = model.rsiLoopOverrides?.[item.loopId]
                              return RsiOnboardingCalibrationCard(h, {
                                ...item.card,
                                ...(ov?.monthlyCapUsdMicros !== undefined
                                  ? { selectedMonthlyCapUsdMicros: ov.monthlyCapUsdMicros }
                                  : {}),
                                ...(ov?.selectingCapMicros !== undefined
                                  ? { selectingCapMicros: ov.selectingCapMicros }
                                  : {}),
                                starting: ov?.busyAction === "start",
                                onSelectCapMicros: (capMicros) =>
                                  ChatAppShellMsg.SelectedRsiPresetCap({
                                    loopId: item.loopId,
                                    capMicros
                                  }),
                                onStartLoop: (selectedCapMicros) =>
                                  ChatAppShellMsg.StartedRsiLoop({
                                    loopId: item.loopId,
                                    selectedCapMicros
                                  }),
                                onAdjustInChat: () =>
                                  ChatAppShellMsg.ChangedDraft({
                                    prompt: `/rsi cap ${item.loopId} $50`
                                  })
                              })
                            }),
                            ...(extractedRsi?.promotions ?? []).map((item) =>
                              item.receipt.kind === "promoted"
                                ? RsiPromotionReceiptCard(h, item.receipt)
                                : RsiPromotionReceiptCard(h, {
                                    ...item.receipt,
                                    busy:
                                      model.rsiLoopOverrides?.[item.loopId]?.busyAction ===
                                        "raise_cap" ||
                                      model.rsiLoopOverrides?.[item.loopId]?.busyAction === "resume",
                                    onRaiseCap: (loopId) =>
                                      ChatAppShellMsg.RaisedRsiCap({ loopId }),
                                    onResume: (loopId) =>
                                      ChatAppShellMsg.ToggledRsiPause({
                                        action: "resume",
                                        loopId
                                      })
                                  })
                            )
                          )
                    )
                })
              ),
        h.div.class("oa-app-composer-wrap").children(
          h.div.class("oa-app-composer-col").children(
            OAComposer(h, {
              key: "chat-shell-composer",
              props: {
                sessionId: model.conversationId || "draft",
                draftKey: model.conversationId || "draft",
                editorEngine: model.platform === "mobile" ? "textarea" : "prosemirror",
                models: [
                  {
                    id: "agent-q/agent-q",
                    label: "Agent Q",
                    provider: "OpenAgents",
                    providerIcon: "sparkles" as const
                  }
                ],
                model: "agent-q/agent-q",
                placeholder: "Ask anything",
                controlSize: "sm",
                compactNotch: false,
                showContextStrip: false,
                showModelPicker: false,
                allowFolderAttach: model.platform === "desktop",
                running: model.streaming,
                submitting: false,
                autoFocus: false,
                ariaLabel: "Message",
                textareaTestId: "chat-shell-input",
                sendTestId: "chat-shell-send",
                stopTestId: "chat-shell-stop",
                testId: "chat-shell-composer-bar",
                allowMultiModel: false,
                voiceState:
                  model.voiceStatus === "dictating"
                    ? "dictating"
                    : model.voiceStatus === "error"
                      ? "error"
                      : "off",
                voiceDuplexActive: voiceLive
              },
              onEmit: {
                Submitted: ({ prompt }) => ChatAppShellMsg.SubmittedPrompt({ prompt }),
                SubmittedMultiModel: ({ prompt }) => ChatAppShellMsg.SubmittedPrompt({ prompt }),
                ChangedDraft: ({ prompt }) => ChatAppShellMsg.ChangedDraft({ prompt }),
                Stopped: () => ChatAppShellMsg.RequestedStopTurn(),
                ChangedModel: () => undefined,
                ChangedEffort: () => undefined,
                ChangedRuntimeMode: () => undefined,
                ChangedOpenAgentsMode: () => undefined,
                ChangedDispatchMode: () => undefined,
                RequestedSendQueuedNow: () => undefined,
                RequestedRemoveQueued: () => undefined,
                SavedQueuedEdit: () => undefined,
                ExecutedSlashCommand: ({ command, args }) =>
                  command === "rsi"
                    ? ChatAppShellMsg.SubmittedPrompt({
                        prompt: args.trim().length > 0 ? `/rsi ${args.trim()}` : "/rsi"
                      })
                    : undefined,
                UpdatedStashEntries: () => undefined,
                RequestedOpenEnvironments: () => undefined,
                RequestedIngestUrl: () => undefined,
                RequestedTargetHandoff: () => undefined,
                ToggledDictation: () => ChatAppShellMsg.ToggledVoice({ mode: "dictation" }),
                ToggledLiveVoice: () => ChatAppShellMsg.ToggledVoice({ mode: "live" }),
                StoppedVoice: () => ChatAppShellMsg.StoppedVoice()
              }
            })
          )
        )
      )

    const diffItems: ReadonlyArray<ChatInfoFileItem<ChatAppShellMsg>> =
      model.rightRail.diffFiles.map((f) => ({
        id: f.path,
        name: f.path.split("/").pop() || f.path,
        path: f.path,
        kind: inferFileKind(f.path),
        source: "diff" as const,
        additions: f.additions,
        deletions: f.deletions
      }))

    const connectorItems: ReadonlyArray<ChatInfoConnectorItem<ChatAppShellMsg>> =
      model.rightRail.connectors.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        connected: c.connected
      }))

    const rsiLoopSnapshot = deriveConversationRsiLoopSnapshot({
      messages: model.messages,
      overridesByLoopId: model.rsiLoopOverrides,
      includeClientStore: true
    })
    const activeRailOverride = rsiLoopSnapshot
      ? model.rsiLoopOverrides?.[rsiLoopSnapshot.loopId]
      : undefined
    const showChatInfo = !model.focusMode && model.chatInfoOpen
    const rightPanel = showChatInfo
      ? ChatInfoSidebar(h, {
          key: "chat-shell-info-sidebar",
          testId: "chat-shell-info-sidebar",
          ariaLabel: "Chat info",
          scope: {
            executionTarget: model.rightRail.executionTarget,
            environmentName: model.rightRail.environmentName,
            repoSlug: model.rightRail.repoSlug,
            branchName: model.rightRail.branchName,
            statusLabel: model.streaming ? "Working" : "Ready"
          },
          context: {
            isEmptyChat: model.messages.length === 0,
            contextPct: 0,
            outputTokens: null,
            modelLabel: "Agent Q"
          },
          files: diffItems,
          filesExpanded: model.chatInfoFilesExpanded,
          onToggleFilesExpanded: ChatAppShellMsg.ToggledChatInfoFiles(),
          connectors: connectorItems,
          connectorsOpen: model.chatInfoConnectorsOpen,
          onToggleConnectors: ChatAppShellMsg.ToggledChatInfoConnectors(),
          extraSections: [
            RsiChatInfoSection(h, {
              loop: rsiLoopSnapshot,
              togglingPause:
                activeRailOverride?.busyAction === "pause" ||
                activeRailOverride?.busyAction === "resume",
              raisingCap: activeRailOverride?.busyAction === "raise_cap",
              onTogglePause: (nextAction, loopId) =>
                ChatAppShellMsg.ToggledRsiPause({ action: nextAction, loopId }),
              onRaiseCap: (loopId) =>
                ChatAppShellMsg.RaisedRsiCap({ loopId })
            })
          ]
        })
      : null

    return renderChatAppShellFrame(h, {
      platform: model.platform,
      theme: "dark",
      sidebarOpen: model.sidebarOpen,
      focusMode: model.focusMode,
      hydrated: true,
      rightPaneMode: showChatInfo ? "chat_info" : "closed",
      header,
      sidebar,
      onCloseSidebar: ChatAppShellMsg.ClosedSidebar(),
      sidebarBackdropTestId: "chat-shell-sidebar-backdrop",
      center,
      rightPanel,
      recoveryModal: {
        key: "chat-shell-recovery-modal",
        open: model.recoveryModalOpen,
        accountId: props.accountId ?? null,
        signedIn: props.signedIn !== false,
        isDesktop: model.platform === "desktop",
        onClose: ChatAppShellMsg.ClosedRecoveryModal()
      }
    })
  }
})
