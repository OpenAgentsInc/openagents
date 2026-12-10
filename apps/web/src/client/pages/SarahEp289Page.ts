import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  SarahRsiLoopItem,
  SarahSynthesizedPluginItem,
  lookupSarahEp289Knowledge
} from "@openagentsinc/shared/sarah-ep289.ts"
import { renderHighlightedCodeLine } from "@openagentsinc/ui"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Button, ButtonLink, Input } from "@openagentsinc/ui/primitives"
import { LiveVoiceTranscript, VoiceControlDock } from "@openagentsinc/ui/voice"
import {
  GEMINI_LIVE_DEFAULT_VOICE,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceTranscriptEntry
} from "@openagentsinc/voice"
import {
  sarahEp289Controller,
  setSarahEp289VoiceTestOverrides,
  type SarahEp289VoiceTestOverrides
} from "./sarahEp289ClientController.ts"

export {
  sarahEp289Controller,
  setSarahEp289VoiceTestOverrides,
  type SarahEp289VoiceTestOverrides
}

/**
 * Minimal voice + text chat surface at `https://openagents.com/sarah`.
 * At rest: single chat transcript + voice controls and nothing else.
 * On tool call: Sarah opens a single streamlined right drawer for the active artifact
 * (code/workspace, plugin, RSI loop, reference, or /quantum handoff).
 */

export const SarahEp289PageProps = Schema.Struct({
  sessionToken: Schema.optional(Schema.String)
})
export type SarahEp289PageProps = typeof SarahEp289PageProps.Type

const SarahDrawerKind = Schema.Literals([
  "workspace",
  "plugin",
  "rsi",
  "knowledge",
  "quantum"
])
type SarahDrawerKind = typeof SarahDrawerKind.Type

const RepoCodeViewSchema = Schema.Struct({
  repoSlug: Schema.String,
  branch: Schema.String,
  query: Schema.NullOr(Schema.String),
  matchedPaths: Schema.Array(Schema.String),
  activeFilePath: Schema.NullOr(Schema.String),
  activeFileContent: Schema.NullOr(Schema.String),
  activeFileTruncated: Schema.Boolean,
  fetchedAtIso: Schema.String,
  lastCommitSha: Schema.optional(Schema.NullOr(Schema.String)),
  lastCommitUrl: Schema.optional(Schema.NullOr(Schema.String)),
  lastCommitMessage: Schema.optional(Schema.NullOr(Schema.String)),
  lastPrNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  lastPrUrl: Schema.optional(Schema.NullOr(Schema.String)),
  lastPrState: Schema.optional(Schema.NullOr(Schema.Literals(["open", "merged"])))
})

const SarahEp289PageModel = Schema.Struct({
  sessionToken: Schema.NullOr(Schema.String),
  voiceStatus: VoiceConnectionStatus,
  voiceActivity: VoiceActivityState,
  voiceName: Schema.String,
  muted: Schema.Boolean,
  micNotice: Schema.NullOr(Schema.String),
  voiceError: Schema.NullOr(Schema.String),
  actionError: Schema.NullOr(Schema.String),
  transcripts: Schema.Array(VoiceTranscriptEntry),
  promptDraft: Schema.String,
  textBusy: Schema.Boolean,
  drawerOpen: Schema.Boolean,
  drawerKind: Schema.NullOr(SarahDrawerKind),
  repoCodeView: Schema.NullOr(RepoCodeViewSchema),
  accountSignedIn: Schema.Boolean,
  githubConnected: Schema.Boolean,
  repoSlugDraft: Schema.String,
  repoScanBusy: Schema.Boolean,
  repoError: Schema.NullOr(Schema.String),
  linkedConversationId: Schema.NullOr(Schema.String),
  plugins: Schema.Array(SarahSynthesizedPluginItem),
  pluginBusy: Schema.Boolean,
  pluginError: Schema.NullOr(Schema.String),
  rsiLoops: Schema.Array(SarahRsiLoopItem),
  kbQuery: Schema.String
})
type SarahEp289PageModel = typeof SarahEp289PageModel.Type

export const SarahEp289PageMessage = UiSchema.TaggedEnum({
  RuntimePatched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  ConnectVoice: {},
  DisconnectVoice: {},
  ToggleMute: {},
  InterruptVoice: {},
  ChangePromptDraft: { value: Schema.String },
  SendPrompt: {},
  CloseDrawer: {},
  SelectCodeFile: { repoSlug: Schema.String, filePath: Schema.String },
  OpenOAuthPopup: { provider: Schema.Literals(["GitHubOAuth", "GoogleOAuth"]) },
  ConnectGitHub: {},
  ChangeRepoSlug: { value: Schema.String },
  RunRepoAudit: {},
  RunPluginEvals: { pluginId: Schema.String },
  PromotePlugin: { pluginId: Schema.String }
})
export type SarahEp289PageMessage = typeof SarahEp289PageMessage.Type

const MODEL_KEYS = new Set<string>([
  "sessionToken",
  "voiceStatus",
  "voiceActivity",
  "voiceName",
  "muted",
  "micNotice",
  "voiceError",
  "actionError",
  "transcripts",
  "promptDraft",
  "textBusy",
  "drawerOpen",
  "drawerKind",
  "repoCodeView",
  "accountSignedIn",
  "githubConnected",
  "repoSlugDraft",
  "repoScanBusy",
  "repoError",
  "linkedConversationId",
  "plugins",
  "pluginBusy",
  "pluginError",
  "rsiLoops",
  "kbQuery"
])

function filterModelPatch(patch: Record<string, unknown>): Partial<SarahEp289PageModel> {
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (MODEL_KEYS.has(k) && v !== undefined) {
      next[k] = v
    }
  }
  return next as Partial<SarahEp289PageModel>
}

const makeSarahEp289RuntimeSubscription = (routeSessionToken: string | undefined) =>
  Subscription.make(
    "openagents/SarahEp289Runtime",
    routeSessionToken ?? "default",
    () =>
      Stream.callback<SarahEp289PageMessage>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (typeof window === "undefined") {
              return () => undefined
            }
            const unsub = sarahEp289Controller.subscribe((patch) => {
              Queue.offerUnsafe(queue, SarahEp289PageMessage.RuntimePatched({ patch }))
            })
            void sarahEp289Controller.initialize(routeSessionToken)
            return () => {
              unsub()
              void sarahEp289Controller.disconnectVoice()
            }
          }),
          (cleanup) => Effect.sync(cleanup)
        )
      )
  )

const initialSarahEp289Model = (props: SarahEp289PageProps): SarahEp289PageModel => ({
  sessionToken: props.sessionToken ?? null,
  voiceStatus: "idle",
  voiceActivity: "idle",
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  muted: false,
  micNotice: null,
  voiceError: null,
  actionError: null,
  transcripts: [],
  promptDraft: "",
  textBusy: false,
  drawerOpen: false,
  drawerKind: null,
  repoCodeView: null,
  accountSignedIn: false,
  githubConnected: false,
  repoSlugDraft: "",
  repoScanBusy: false,
  repoError: null,
  linkedConversationId: null,
  plugins: [],
  pluginBusy: false,
  pluginError: null,
  rsiLoops: [],
  kbQuery: ""
})

function drawerTitleFor(kind: SarahDrawerKind, model: SarahEp289PageModel): string {
  switch (kind) {
    case "workspace":
      return model.repoCodeView?.repoSlug ?? "Workspace"
    case "plugin":
      return "Plugin"
    case "rsi":
      return "RSI"
    case "knowledge":
      return "Reference"
    case "quantum":
      return "Quantum"
  }
}

export const SarahEp289Page = Html.component({
  name: "SarahEp289Page",
  props: SarahEp289PageProps,
  model: SarahEp289PageModel,
  message: SarahEp289PageMessage
}).make({
  init: ({ props }) => initialSarahEp289Model(props),
  subscriptions: ({ props }) => [makeSarahEp289RuntimeSubscription(props.sessionToken)],

  update: {
    RuntimePatched: ($, { patch }) => $.evolve(filterModelPatch(patch)),
    ConnectVoice: ($) => {
      void sarahEp289Controller.connectVoice($.model.voiceName)
      return $.evolve({ voiceStatus: "connecting", voiceError: null })
    },
    DisconnectVoice: ($) => {
      void sarahEp289Controller.disconnectVoice()
      return $.evolve({ voiceStatus: "idle", voiceActivity: "idle" })
    },
    ToggleMute: ($) => {
      const nextMuted = !$.model.muted
      sarahEp289Controller.toggleMute(nextMuted)
      return $.evolve({ muted: nextMuted })
    },
    InterruptVoice: ($) => {
      sarahEp289Controller.interruptVoice()
      return $.model
    },
    ChangePromptDraft: ($, { value }) => $.evolve({ promptDraft: value }),
    SendPrompt: ($) => {
      const text = $.model.promptDraft.trim()
      if (!text) return $.model
      void sarahEp289Controller.sendPromptText(text)
      return $.evolve({ promptDraft: "" })
    },
    CloseDrawer: ($) => $.evolve({ drawerOpen: false }),
    SelectCodeFile: ($, { repoSlug, filePath }) => {
      void sarahEp289Controller.openCodeFile(repoSlug, filePath, $.model.repoCodeView?.query ?? null)
      return $.model
    },
    OpenOAuthPopup: ($, { provider }) => {
      sarahEp289Controller.openOAuthPopup(provider)
      return $.model
    },
    ConnectGitHub: ($) => {
      void sarahEp289Controller.connectGitHub()
      return $.model
    },
    ChangeRepoSlug: ($, { value }) => $.evolve({ repoSlugDraft: value }),
    RunRepoAudit: ($) => {
      void sarahEp289Controller.openRepository($.model.repoSlugDraft)
      return $.model
    },
    RunPluginEvals: ($, { pluginId }) => {
      void sarahEp289Controller.runPluginEvals(pluginId)
      return $.model
    },
    PromotePlugin: ($, { pluginId }) => {
      void sarahEp289Controller.promotePlugin(pluginId)
      return $.model
    }
  },

  view: (h, model) => {
    const isConnected = model.voiceStatus === "connected"
    const isConnecting = model.voiceStatus === "connecting"
    const isSpeaking = model.voiceActivity === "speaking"
    const errMsg = model.voiceError ?? model.micNotice ?? model.actionError
    const showDrawer = model.drawerOpen && model.drawerKind !== null

    const renderDrawerBody = () => {
      if (!model.drawerKind) return null
      switch (model.drawerKind) {
        case "workspace": {
          const code = model.repoCodeView
          const hasGitReceipt = Boolean(code && (code.lastCommitSha || code.lastPrNumber))
          return h.div.class("oa-sarah-drawer-stack").children(
            hasGitReceipt && code
              ? h.div
                  .class("oa-sarah-drawer-gitbar")
                  .attrs({ "data-testid": "sarah-drawer-gitbar" })
                  .children(
                    h.span.children(code.branch),
                    code.lastCommitSha && code.lastCommitUrl
                      ? h.a
                          .attrs({
                            href: code.lastCommitUrl,
                            target: "_blank",
                            rel: "noreferrer"
                          })
                          .children(code.lastCommitSha.slice(0, 7))
                      : null,
                    code.lastPrNumber && code.lastPrUrl
                      ? h.a
                          .attrs({
                            href: code.lastPrUrl,
                            target: "_blank",
                            rel: "noreferrer"
                          })
                          .children(
                            `PR #${code.lastPrNumber}${code.lastPrState ? ` · ${code.lastPrState}` : ""}`
                          )
                      : null
                  )
              : null,
            code && code.matchedPaths.length > 0
              ? h.div
                  .class("oa-sarah-drawer-files")
                  .attrs({ "data-testid": "sarah-drawer-file-list" })
                  .children(
                    ...code.matchedPaths.slice(0, 8).map((filePath) => {
                      const active = filePath === code.activeFilePath
                      return Button(h, {
                        key: filePath,
                        size: "xs",
                        variant: active ? "solid" : "ghost",
                        color: active ? "primary" : "secondary",
                        attrs: { "data-testid": `sarah-code-file-${filePath}` },
                        onClick: () =>
                          SarahEp289PageMessage.SelectCodeFile({
                            repoSlug: code.repoSlug,
                            filePath
                          }),
                        children: filePath
                      })
                    })
                  )
              : null,
            code && code.activeFileContent
              ? h.pre
                  .class("oa-sarah-drawer-code")
                  .attrs({ "data-testid": "sarah-drawer-code-view" })
                  .children(
                    ...code.activeFileContent.split(/\r?\n/).map((line, idx) =>
                      h.div
                        .key(`code-line-${idx}`)
                        .class("oa-sarah-drawer-code-line")
                        .children(
                          h.span.class("oa-sarah-drawer-line-no").children(String(idx + 1)),
                          h.span.class("oa-sarah-drawer-line-src").children(
                            ...(line.length > 0
                              ? renderHighlightedCodeLine(
                                  h,
                                  line,
                                  code.activeFilePath ?? undefined
                                )
                              : [" "])
                          )
                        )
                    )
                  )
              : null,
            model.repoError
              ? Alert(h, { color: "danger", variant: "soft", description: model.repoError })
              : null,
            h.div.class("oa-sarah-drawer-footer").children(
              !model.accountSignedIn
                ? h.div.class("oa-sarah-drawer-row").children(
                    Button(h, {
                      size: "xs",
                      variant: "outline",
                      color: "secondary",
                      attrs: { "data-testid": "sarah-drawer-github-login" },
                      onClick: () =>
                        SarahEp289PageMessage.OpenOAuthPopup({ provider: "GitHubOAuth" }),
                      children: "GitHub"
                    }),
                    Button(h, {
                      size: "xs",
                      variant: "outline",
                      color: "secondary",
                      attrs: { "data-testid": "sarah-drawer-google-login" },
                      onClick: () =>
                        SarahEp289PageMessage.OpenOAuthPopup({ provider: "GoogleOAuth" }),
                      children: "Google"
                    })
                  )
                : h.div.class("oa-sarah-drawer-row").children(
                    h.div.class("min-w-0 flex-1").children(
                      Input(h, {
                        size: "sm",
                        value: model.repoSlugDraft,
                        placeholder: "owner/repo",
                        ariaLabel: "GitHub repository",
                        testId: "sarah-drawer-repo-input",
                        disabled: model.repoScanBusy,
                        onInput: (value) => SarahEp289PageMessage.ChangeRepoSlug({ value })
                      })
                    ),
                    Button(h, {
                      size: "sm",
                      color: "primary",
                      variant: "solid",
                      loading: model.repoScanBusy,
                      disabled: !model.repoSlugDraft.includes("/"),
                      attrs: { "data-testid": "sarah-drawer-scan-btn" },
                      onClick: () => SarahEp289PageMessage.RunRepoAudit(),
                      children: "Open"
                    }),
                    !model.githubConnected
                      ? Button(h, {
                          size: "sm",
                          variant: "outline",
                          color: "secondary",
                          attrs: { "data-testid": "sarah-drawer-connect-github" },
                          onClick: () => SarahEp289PageMessage.ConnectGitHub(),
                          children: "Connect GitHub"
                        })
                      : null,
                    model.linkedConversationId
                      ? ButtonLink(h, {
                          size: "sm",
                          variant: "outline",
                          color: "secondary",
                          href: `/chat/${encodeURIComponent(model.linkedConversationId)}`,
                          attrs: { "data-native-nav": "true" },
                          children: "Open chat"
                        })
                      : null
                  )
            )
          )
        }

        case "plugin": {
          const latest = model.plugins[model.plugins.length - 1] ?? null
          if (!latest) return null
          return h.div.class("oa-sarah-drawer-stack").children(
            h.div.class("oa-sarah-drawer-item-title").children(latest.title),
            h.div.class("oa-sarah-drawer-item-meta").children(latest.status.replaceAll("_", " ")),
            h.p.class("oa-sarah-drawer-item-copy").children(latest.positiveRule),
            h.p.class("oa-sarah-drawer-item-meta").children(latest.negativeRule),
            model.pluginError
              ? Alert(h, { color: "danger", variant: "soft", description: model.pluginError })
              : null,
            latest.status === "drafted" || latest.status === "evals_failed"
              ? Button(h, {
                  size: "sm",
                  color: "primary",
                  variant: "solid",
                  loading: model.pluginBusy,
                  onClick: () =>
                    SarahEp289PageMessage.RunPluginEvals({ pluginId: latest.pluginId }),
                  children: "Run evals"
                })
              : latest.status === "evals_passed"
                ? Button(h, {
                    size: "sm",
                    color: "primary",
                    variant: "solid",
                    loading: model.pluginBusy,
                    onClick: () =>
                      SarahEp289PageMessage.PromotePlugin({ pluginId: latest.pluginId }),
                    children: "Promote"
                  })
                : null
          )
        }

        case "rsi": {
          const latest = model.rsiLoops[0] ?? null
          if (!latest) return null
          return h.div.class("oa-sarah-drawer-stack").children(
            h.div.class("oa-sarah-drawer-item-title").children(latest.goal),
            h.div
              .class("oa-sarah-drawer-item-meta")
              .children(`${latest.baselineDisplay} -> ${latest.championDisplay}`),
            h.div
              .class("oa-sarah-drawer-item-meta")
              .children(`$${latest.monthlyCapUsd}/mo cap`)
          )
        }

        case "knowledge": {
          const facts = lookupSarahEp289Knowledge(model.kbQuery).slice(0, 3)
          return h.div.class("oa-sarah-drawer-stack").children(
            ...facts.map((f) =>
              h.div.key(f.id).class("oa-sarah-drawer-fact").children(
                h.div.class("oa-sarah-drawer-item-title").children(f.title),
                h.p.class("oa-sarah-drawer-item-copy").children(f.summary)
              )
            )
          )
        }

        case "quantum":
          return h.div.class("oa-sarah-drawer-stack").children(
            ButtonLink(h, {
              size: "sm",
              color: "primary",
              variant: "solid",
              href: "/quantum",
              attrs: { "data-native-nav": "true" },
              children: "Open Quantum"
            })
          )
      }
    }

    return h.main
      .class(showDrawer ? "oa-sarah-chat-only oa-sarah-has-drawer" : "oa-sarah-chat-only")
      .attrs({ "data-testid": "sarah-ep289-page" })
      .children(
        h.div.class("oa-sarah-chat-column").children(
          errMsg
            ? Alert(h, {
                color: model.voiceError ? "danger" : "warning",
                variant: "soft",
                description: errMsg
              })
            : null,
          LiveVoiceTranscript(h, {
            transcripts: model.transcripts,
            assistantSpeakerName: "Sarah",
            emptyLabel: "",
            testIdPrefix: "sarah"
          }),
          VoiceControlDock(h, {
            isConnected,
            isConnecting,
            isSpeaking,
            muted: model.muted,
            connectLabel: isConnecting ? "Connecting" : "Talk",
            disconnectLabel: "End",
            promptDraft: model.promptDraft,
            promptPlaceholder: "Ask anything",
            allowTextWhenDisconnected: true,
            textBusy: model.textBusy,
            testIdPrefix: "sarah",
            onConnect: () => SarahEp289PageMessage.ConnectVoice(),
            onDisconnect: () => SarahEp289PageMessage.DisconnectVoice(),
            onToggleMute: () => SarahEp289PageMessage.ToggleMute(),
            onInterrupt: () => SarahEp289PageMessage.InterruptVoice(),
            onChangePromptDraft: (value) => SarahEp289PageMessage.ChangePromptDraft({ value }),
            onSendPrompt: () => SarahEp289PageMessage.SendPrompt()
          })
        ),
        showDrawer && model.drawerKind
          ? h.aside
              .class("oa-sarah-drawer")
              .attrs({ "data-testid": "sarah-drawer", "aria-label": "Sarah panel" })
              .children(
                h.div.class("oa-sarah-drawer-header").children(
                  h.span.class("oa-sarah-drawer-title").children(drawerTitleFor(model.drawerKind, model)),
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    attrs: {
                      "aria-label": "Close panel",
                      "data-testid": "sarah-drawer-close-btn"
                    },
                    onClick: () => SarahEp289PageMessage.CloseDrawer(),
                    children: Icon(h, { name: "x", size: 14 })
                  })
                ),
                h.div.class("oa-sarah-drawer-body").children(renderDrawerBody())
              )
          : null
      )
  }
})
