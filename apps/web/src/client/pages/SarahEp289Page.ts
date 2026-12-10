import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { parseUnifiedDiffLines, renderHighlightedCodeLine } from "@openagentsinc/ui"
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
 * On tool call: opens a single right drawer showing ONLY real artifacts:
 * - `workspace`: live syntax-highlighted repo code viewer + commit/PR bar
 * - `session`: live OpenAgents SessionHub coding session, git diff, and machines
 * Optimized for quick banter and zero fluff.
 */

export const SarahEp289PageProps = Schema.Struct({
  sessionToken: Schema.optional(Schema.String)
})
export type SarahEp289PageProps = typeof SarahEp289PageProps.Type

const SarahDrawerKind = Schema.Literals(["workspace", "session", "memory"])
type SarahDrawerKind = typeof SarahDrawerKind.Type

const MemoryViewSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      category: Schema.Literals(["soul", "user", "lore", "project"]),
      text: Schema.String,
      version: Schema.Number,
      updatedAtIso: Schema.String
    })
  ),
  morningPickup: Schema.NullOr(Schema.String),
  lastAction: Schema.NullOr(Schema.String),
  lastDiffPatch: Schema.NullOr(Schema.String),
  updatedAtIso: Schema.String
})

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
  lastCommitPatch: Schema.optional(Schema.NullOr(Schema.String)),
  lastCommitAdditions: Schema.optional(Schema.NullOr(Schema.Number)),
  lastCommitDeletions: Schema.optional(Schema.NullOr(Schema.Number)),
  lastPrNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  lastPrUrl: Schema.optional(Schema.NullOr(Schema.String)),
  lastPrState: Schema.optional(Schema.NullOr(Schema.Literals(["open", "merged"])))
})

const LiveSessionViewSchema = Schema.Struct({
  sessionId: Schema.NullOr(Schema.String),
  chatUrl: Schema.NullOr(Schema.String),
  title: Schema.String,
  repoSlug: Schema.NullOr(Schema.String),
  status: Schema.String,
  executionTarget: Schema.Literals(["cloud", "desktop"]),
  messages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      toolSummary: Schema.NullOr(Schema.String)
    })
  ),
  diffFiles: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      additions: Schema.Number,
      deletions: Schema.Number,
      patch: Schema.optional(Schema.String)
    })
  ),
  machines: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      hostname: Schema.String,
      platform: Schema.String,
      online: Schema.Boolean
    })
  ),
  recentSessions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      workspace: Schema.String,
      chatUrl: Schema.String,
      executionTarget: Schema.Literals(["cloud", "desktop"])
    })
  ),
  updatedAtIso: Schema.String
})

const SarahEp289PageModel = Schema.Struct({
  sessionToken: Schema.NullOr(Schema.String),
  voiceStatus: VoiceConnectionStatus,
  voiceActivity: VoiceActivityState,
  voiceName: Schema.String,
  muted: Schema.Boolean,
  micNotice: Schema.NullOr(Schema.String),
  voiceError: Schema.NullOr(Schema.String),
  actionBusy: Schema.Boolean,
  actionError: Schema.NullOr(Schema.String),
  transcripts: Schema.Array(VoiceTranscriptEntry),
  promptDraft: Schema.String,
  textBusy: Schema.Boolean,
  drawerOpen: Schema.Boolean,
  drawerKind: Schema.NullOr(SarahDrawerKind),
  drawerCodeMode: Schema.Literals(["diff", "file"]),
  screenSharing: Schema.Boolean,
  repoCodeView: Schema.NullOr(RepoCodeViewSchema),
  liveSessionView: Schema.NullOr(LiveSessionViewSchema),
  memoryView: Schema.NullOr(MemoryViewSchema),
  accountSignedIn: Schema.Boolean,
  githubConnected: Schema.Boolean,
  repoSlugDraft: Schema.String,
  repoScanBusy: Schema.Boolean,
  repoError: Schema.NullOr(Schema.String),
  linkedConversationId: Schema.NullOr(Schema.String)
})
type SarahEp289PageModel = typeof SarahEp289PageModel.Type

export const SarahEp289PageMessage = UiSchema.TaggedEnum({
  RuntimePatched: { patch: Schema.Record(Schema.String, Schema.Unknown) },
  ConnectVoice: {},
  DisconnectVoice: {},
  ToggleMute: {},
  InterruptVoice: {},
  ToggleScreenShare: {},
  ChangePromptDraft: { value: Schema.String },
  SendPrompt: {},
  CloseDrawer: {},
  SetDrawerCodeMode: { mode: Schema.Literals(["diff", "file"]) },
  SelectCodeFile: { repoSlug: Schema.String, filePath: Schema.String },
  OpenOAuthPopup: { provider: Schema.Literals(["GitHubOAuth", "GoogleOAuth"]) },
  ConnectGitHub: {},
  ChangeRepoSlug: { value: Schema.String },
  RunRepoAudit: {},
  RefreshSession: { sessionId: Schema.NullOr(Schema.String) },
  StopSession: { sessionId: Schema.NullOr(Schema.String) },
  ForgetMemory: { key: Schema.String },
  RunDream: {}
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
  "actionBusy",
  "actionError",
  "transcripts",
  "promptDraft",
  "textBusy",
  "drawerOpen",
  "drawerKind",
  "drawerCodeMode",
  "screenSharing",
  "repoCodeView",
  "liveSessionView",
  "memoryView",
  "accountSignedIn",
  "githubConnected",
  "repoSlugDraft",
  "repoScanBusy",
  "repoError",
  "linkedConversationId"
])

function filterModelPatch(patch: Record<string, unknown>): Partial<SarahEp289PageModel> {
  const next: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    if (MODEL_KEYS.has(k) && v !== undefined) {
      if (k === "drawerKind" && v !== "workspace" && v !== "session" && v !== "memory" && v !== null) continue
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

const INITIAL_MODEL: SarahEp289PageModel = {
  sessionToken: null,
  voiceStatus: "idle",
  voiceActivity: "idle",
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  muted: false,
  micNotice: null,
  voiceError: null,
  actionBusy: false,
  actionError: null,
  transcripts: [],
  promptDraft: "",
  textBusy: false,
  drawerOpen: false,
  drawerKind: null,
  drawerCodeMode: "diff",
  screenSharing: false,
  repoCodeView: null,
  liveSessionView: null,
  memoryView: null,
  accountSignedIn: false,
  githubConnected: false,
  repoSlugDraft: "",
  repoScanBusy: false,
  repoError: null,
  linkedConversationId: null
}

function drawerTitleFor(kind: SarahDrawerKind, model: SarahEp289PageModel): string {
  if (kind === "workspace") return model.repoCodeView?.repoSlug ?? "Code"
  if (kind === "memory") return "Memory"
  return model.liveSessionView?.title || "Coding session"
}

export const SarahEp289Page = Html.component({
  name: "SarahEp289Page",
  props: SarahEp289PageProps,
  model: SarahEp289PageModel,
  message: SarahEp289PageMessage
}).make({
  init: ({ props }) => ({
    ...INITIAL_MODEL,
    sessionToken: props.sessionToken ?? null
  }),

  subscriptions: ({ props }) => [makeSarahEp289RuntimeSubscription(props.sessionToken)],

  update: {
    RuntimePatched: ($, { patch }) => {
      const filtered = filterModelPatch(patch)
      return Object.keys(filtered).length > 0 ? $.evolve(filtered) : $.model
    },
    ConnectVoice: ($) => {
      void sarahEp289Controller.connectVoice($.model.voiceName)
      return $.evolve({ voiceError: null })
    },
    DisconnectVoice: ($) => {
      void sarahEp289Controller.disconnectVoice()
      return $.model
    },
    ToggleMute: ($) => {
      const next = !$.model.muted
      sarahEp289Controller.toggleMute(next)
      return $.evolve({ muted: next })
    },
    InterruptVoice: ($) => {
      sarahEp289Controller.interruptVoice()
      return $.model
    },
    ToggleScreenShare: ($) => {
      void sarahEp289Controller.toggleScreenShare()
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
    SetDrawerCodeMode: ($, { mode }) => $.evolve({ drawerCodeMode: mode }),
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
    RefreshSession: ($, { sessionId }) => {
      void sarahEp289Controller.refreshCodingSession(sessionId)
      return $.model
    },
    StopSession: ($, { sessionId }) => {
      void sarahEp289Controller.stopCodingSession(sessionId)
      return $.model
    },
    ForgetMemory: ($, { key }) => {
      void sarahEp289Controller.forgetMemoryKey(key)
      return $.model
    },
    RunDream: ($) => {
      void sarahEp289Controller.runDreamConsolidation()
      return $.model
    }
  },

  view: (h, model) => {
    const isConnected = model.voiceStatus === "connected"
    const isConnecting = model.voiceStatus === "connecting"
    const isSpeaking = model.voiceActivity === "speaking"
    const errMsg = model.voiceError ?? model.micNotice ?? model.actionError
    const showDrawer = model.drawerOpen && model.drawerKind !== null

    const renderSignInRow = () =>
      h.div.class("oa-sarah-drawer-row").children(
        Button(h, {
          size: "xs",
          variant: "outline",
          color: "secondary",
          attrs: { "data-testid": "sarah-drawer-github-login" },
          onClick: () => SarahEp289PageMessage.OpenOAuthPopup({ provider: "GitHubOAuth" }),
          children: "GitHub"
        }),
        Button(h, {
          size: "xs",
          variant: "outline",
          color: "secondary",
          attrs: { "data-testid": "sarah-drawer-google-login" },
          onClick: () => SarahEp289PageMessage.OpenOAuthPopup({ provider: "GoogleOAuth" }),
          children: "Google"
        })
      )

    const renderUnifiedDiffBlock = (
      patch: string,
      filePath: string | null | undefined,
      testId: string
    ) => {
      const parsedLines = parseUnifiedDiffLines(patch)
      if (parsedLines.length === 0) return null
      return h.pre
        .class("oa-sarah-drawer-code oa-sarah-drawer-diff")
        .attrs({ "data-testid": testId })
        .children(
          ...parsedLines.map((line, idx) => {
            if (line.kind === "hunk" || line.kind === "meta") {
              return h.div
                .key(`diff-hunk-${idx}`)
                .class("oa-sarah-diff-line")
                .attrs({ "data-kind": line.kind })
                .children(
                  h.span.class("oa-sarah-diff-ln").children(""),
                  h.span.class("oa-sarah-diff-ln").children(""),
                  h.span.class("oa-sarah-diff-sign").children(""),
                  h.span.class("oa-sarah-diff-src").children(line.text)
                )
            }
            const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
            const body = line.text.slice(1)
            return h.div
              .key(`diff-line-${idx}`)
              .class("oa-sarah-diff-line")
              .attrs({ "data-kind": line.kind })
              .children(
                h.span
                  .class("oa-sarah-diff-ln")
                  .children(line.oldNum !== null ? String(line.oldNum) : ""),
                h.span
                  .class("oa-sarah-diff-ln")
                  .children(line.newNum !== null ? String(line.newNum) : ""),
                h.span.class("oa-sarah-diff-sign").children(sign),
                h.span.class("oa-sarah-diff-src").children(
                  ...(body.length > 0
                    ? renderHighlightedCodeLine(h, body, filePath ?? undefined)
                    : [" "])
                )
              )
          })
        )
    }

    const renderDrawerBody = () => {
      if (!model.drawerKind) return null
      if (model.drawerKind === "workspace") {
        const code = model.repoCodeView
        const hasDiff = Boolean(code?.lastCommitPatch && code.lastCommitPatch.length > 0)
        const showDiff = hasDiff && model.drawerCodeMode === "diff"
        const hasGitReceipt = Boolean(code && (code.lastCommitSha || code.lastPrNumber || hasDiff))
        return h.div.class("oa-sarah-drawer-stack").children(
          hasGitReceipt && code
            ? h.div
                .class("oa-sarah-drawer-gitbar")
                .attrs({ "data-testid": "sarah-drawer-gitbar" })
                .children(
                  h.span.children(code.branch),
                  code.lastCommitSha && code.lastCommitUrl
                    ? h.a
                        .attrs({ href: code.lastCommitUrl, target: "_blank", rel: "noreferrer" })
                        .children(code.lastCommitSha.slice(0, 7))
                    : null,
                  typeof code.lastCommitAdditions === "number" ||
                  typeof code.lastCommitDeletions === "number"
                    ? h.span.class("oa-sarah-diff-stats").children(
                        h.span
                          .class("oa-sarah-diff-stat-add")
                          .children(`+${code.lastCommitAdditions ?? 0}`),
                        h.span
                          .class("oa-sarah-diff-stat-del")
                          .children(`-${code.lastCommitDeletions ?? 0}`)
                      )
                    : null,
                  code.lastPrNumber && code.lastPrUrl
                    ? h.a
                        .attrs({ href: code.lastPrUrl, target: "_blank", rel: "noreferrer" })
                        .children(
                          `PR #${code.lastPrNumber}${code.lastPrState ? ` · ${code.lastPrState}` : ""}`
                        )
                    : null,
                  hasDiff
                    ? h.span.class("oa-sarah-diff-toggle").children(
                        Button(h, {
                          size: "xs",
                          variant: showDiff ? "solid" : "ghost",
                          color: showDiff ? "primary" : "secondary",
                          attrs: { "data-testid": "sarah-mode-diff" },
                          onClick: () =>
                            SarahEp289PageMessage.SetDrawerCodeMode({ mode: "diff" }),
                          children: "Diff"
                        }),
                        Button(h, {
                          size: "xs",
                          variant: !showDiff ? "solid" : "ghost",
                          color: !showDiff ? "primary" : "secondary",
                          attrs: { "data-testid": "sarah-mode-file" },
                          onClick: () =>
                            SarahEp289PageMessage.SetDrawerCodeMode({ mode: "file" }),
                          children: "File"
                        })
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
          showDiff && code?.lastCommitPatch
            ? renderUnifiedDiffBlock(
                code.lastCommitPatch,
                code.activeFilePath,
                "sarah-drawer-diff-view"
              )
            : code && code.activeFileContent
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
              ? renderSignInRow()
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

      if (model.drawerKind === "memory") {
        const mem = model.memoryView
        return h.div
          .class("oa-sarah-drawer-stack")
          .attrs({ "data-testid": "sarah-drawer-memory-view" })
          .children(
            mem?.lastAction
              ? h.div.class("oa-sarah-drawer-item-meta").children(mem.lastAction)
              : null,
            mem?.lastDiffPatch
              ? renderUnifiedDiffBlock(mem.lastDiffPatch, "MEMORY.md", "sarah-memory-diff-view")
              : null,
            mem?.morningPickup
              ? h.div.class("oa-sarah-drawer-fact").children(
                  h.div.class("oa-sarah-drawer-item-title").children("Morning pickup"),
                  h.p.class("oa-sarah-drawer-item-copy").children(mem.morningPickup)
                )
              : null,
            mem && mem.items.length > 0
              ? h.div.class("oa-sarah-drawer-stack").children(
                  ...mem.items.map((item) =>
                    h.div.key(item.key).class("oa-sarah-drawer-fact").children(
                      h.div.class("oa-sarah-drawer-row").children(
                        h.span
                          .class("oa-sarah-drawer-item-meta")
                          .children(`${item.category} · ${item.key.replace(/^sarah\.[a-z]+\./, "")}`),
                        Button(h, {
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          attrs: { "data-testid": `sarah-forget-${item.key}` },
                          onClick: () => SarahEp289PageMessage.ForgetMemory({ key: item.key }),
                          children: "Forget"
                        })
                      ),
                      h.p.class("oa-sarah-drawer-item-copy").children(item.text)
                    )
                  )
                )
              : h.p.class("oa-sarah-drawer-item-meta").children("No saved memories yet."),
            h.div.class("oa-sarah-drawer-footer").children(
              !model.accountSignedIn
                ? renderSignInRow()
                : h.div.class("oa-sarah-drawer-row").children(
                    Button(h, {
                      size: "xs",
                      variant: "outline",
                      color: "secondary",
                      attrs: { "data-testid": "sarah-memory-dream-btn" },
                      onClick: () => SarahEp289PageMessage.RunDream(),
                      children: "Consolidate"
                    })
                  )
            )
          )
      }

      const sess = model.liveSessionView
      const isRunning = sess?.status === "running" || sess?.status === "waiting_approval"
      return h.div
        .class("oa-sarah-drawer-stack")
        .attrs({ "data-testid": "sarah-drawer-session-view" })
        .children(
          sess
            ? h.div.class("oa-sarah-drawer-gitbar").children(
                h.span.children(`${sess.executionTarget} · ${sess.status}`),
                sess.repoSlug ? h.span.children(sess.repoSlug) : null
              )
            : null,
          sess && sess.sessionId
            ? h.div.class("oa-sarah-drawer-row").children(
                Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "secondary",
                  loading: model.actionBusy,
                  attrs: { "data-testid": "sarah-session-refresh" },
                  onClick: () =>
                    SarahEp289PageMessage.RefreshSession({ sessionId: sess.sessionId }),
                  children: "Refresh"
                }),
                isRunning
                  ? Button(h, {
                      size: "xs",
                      variant: "outline",
                      color: "danger",
                      onClick: () =>
                        SarahEp289PageMessage.StopSession({ sessionId: sess.sessionId }),
                      children: "Stop"
                    })
                  : null,
                sess.chatUrl
                  ? ButtonLink(h, {
                      size: "xs",
                      variant: "solid",
                      color: "primary",
                      href: sess.chatUrl,
                      attrs: { "data-native-nav": "true" },
                      children: "Open chat"
                    })
                  : null
              )
            : null,
          sess && sess.diffFiles.length > 0
            ? h.div.class("oa-sarah-drawer-stack").children(
                ...sess.diffFiles.map((f) =>
                  h.div.key(f.path).class("oa-sarah-drawer-fact").children(
                    h.div.class("oa-sarah-drawer-gitbar").children(
                      h.span.class("oa-sarah-drawer-item-title").children(f.path),
                      h.span.class("oa-sarah-diff-stats").children(
                        h.span.class("oa-sarah-diff-stat-add").children(`+${f.additions}`),
                        h.span.class("oa-sarah-diff-stat-del").children(`-${f.deletions}`)
                      )
                    ),
                    f.patch
                      ? renderUnifiedDiffBlock(f.patch, f.path, `sarah-session-diff-${f.path}`)
                      : null
                  )
                )
              )
            : null,
          sess && sess.messages.length > 0
            ? h.div.class("oa-sarah-drawer-stack").children(
                ...sess.messages.slice(-6).map((m) =>
                  h.div.key(m.id).class("oa-sarah-drawer-fact").children(
                    h.div
                      .class("oa-sarah-drawer-item-meta")
                      .children(m.role === "assistant" ? "Agent" : "Task"),
                    m.toolSummary
                      ? h.div.class("oa-sarah-drawer-item-meta").children(m.toolSummary)
                      : null,
                    m.text ? h.p.class("oa-sarah-drawer-item-copy").children(m.text) : null
                  )
                )
              )
            : null,
          sess && sess.machines.length > 0
            ? h.div.class("oa-sarah-drawer-fact").children(
                h.div.class("oa-sarah-drawer-item-title").children("Machines"),
                ...sess.machines.map((m) =>
                  h.div
                    .key(m.id)
                    .class("oa-sarah-drawer-item-meta")
                    .children(`${m.label} (${m.platform}) · ${m.online ? "online" : "offline"}`)
                )
              )
            : null,
          sess && sess.recentSessions.length > 0
            ? h.div.class("oa-sarah-drawer-files").children(
                h.div.class("oa-sarah-drawer-item-title").children("Sessions"),
                ...sess.recentSessions.map((s) =>
                  Button(h, {
                    key: s.id,
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    onClick: () => SarahEp289PageMessage.RefreshSession({ sessionId: s.id }),
                    children: s.title
                  })
                )
              )
            : null,
          !model.accountSignedIn
            ? h.div.class("oa-sarah-drawer-footer").children(renderSignInRow())
            : null
        )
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
          isConnected
            ? h.div.class("oa-sarah-live-extras").children(
                Button(h, {
                  size: "xs",
                  variant: model.screenSharing ? "solid" : "outline",
                  color: model.screenSharing ? "danger" : "secondary",
                  attrs: { "data-testid": "sarah-screen-share-btn" },
                  onClick: () => SarahEp289PageMessage.ToggleScreenShare(),
                  children: model.screenSharing ? "Stop share" : "Share screen"
                })
              )
            : null,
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
                  h.span
                    .class("oa-sarah-drawer-title")
                    .children(drawerTitleFor(model.drawerKind, model)),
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
