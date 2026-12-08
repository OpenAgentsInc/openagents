import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  ButtonLink,
  Checkbox,
  CodeBlock,
  Input,
  SegmentedControl,
  Select,
  Textarea
} from "@openagentsinc/ui/primitives"
import { previewConversationImport } from "@openagentsinc/shared/atif-conversation-import.ts"
import {
  ConversationAccessSchema,
  type ConversationAccess
} from "@openagentsinc/shared/conversation-access.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { Effect, Queue, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { buildAgentPastePrompt } from "../services/agentImportPrompt.ts"

export { buildAgentPastePrompt }

const TeamMemberItemSchema = Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  email: Schema.NullOr(Schema.String)
})

const ProjectItemSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})

const AgentTokenItemSchema = Schema.Struct({
  tokenSessionId: Schema.String,
  clientName: Schema.String,
  scopes: Schema.Array(Schema.String),
  approvedTeamId: Schema.optional(Schema.String),
  approvedDefaultAccess: Schema.optional(ConversationAccessSchema),
  status: Schema.String,
  createdMs: Schema.Number,
  tokenExpiresAtMs: Schema.optional(Schema.Number),
  revokedAtMs: Schema.optional(Schema.Number)
})

export const TeamChatImportHostProps = Schema.Struct({
  teamId: Schema.NullOr(Schema.String),
  teamName: Schema.NullOr(Schema.String),
  members: Schema.optional(Schema.Array(TeamMemberItemSchema)),
  projects: Schema.optional(Schema.Array(ProjectItemSchema))
})
export type TeamChatImportHostProps = typeof TeamChatImportHostProps.Type

export const TeamChatImportHostModel = Schema.Struct({
  fetchedKey: Schema.NullOr(Schema.String),
  tab: Schema.Literals(["agent", "file"]),
  topicDraft: Schema.String,
  agentAccess: ConversationAccessSchema,
  promptCopied: Schema.Boolean,
  tokens: Schema.Array(AgentTokenItemSchema),
  mintedToken: Schema.NullOr(Schema.String),
  loadingTokens: Schema.Boolean,
  busyAction: Schema.NullOr(Schema.String),
  rawContent: Schema.String,
  titleDraft: Schema.String,
  selectedProjectId: Schema.String,
  fileAccess: ConversationAccessSchema,
  selectedMemberIds: Schema.Array(Schema.String),
  redactSecrets: Schema.Boolean,
  importedConversationId: Schema.NullOr(Schema.String),
  importedTitle: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type TeamChatImportHostModel = typeof TeamChatImportHostModel.Type

export const TeamChatImportHostMessage = UiSchema.TaggedEnum({
  AutoLoadTokens: { teamId: Schema.NullOr(Schema.String) },
  SelectedTab: { tab: Schema.Literals(["agent", "file"]) },
  ChangedTopic: { value: Schema.String },
  ChangedAgentAccess: { access: ConversationAccessSchema },
  ClickedCopyPrompt: { promptText: Schema.String },
  SettledCopyPrompt: { copied: Schema.Boolean },
  ClickedMintToken: {},
  ClickedRevokeToken: { sessionId: Schema.String },
  SettledTokens: {
    tokens: Schema.Array(AgentTokenItemSchema),
    mintedToken: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  ChangedRawContent: { value: Schema.String },
  ChangedTitleDraft: { value: Schema.String },
  PickedProject: { projectId: Schema.String },
  ChangedFileAccess: { access: ConversationAccessSchema },
  ToggledMember: { accountId: Schema.String, checked: Schema.Boolean },
  ToggledRedact: { checked: Schema.Boolean },
  ClickedImportTranscript: {},
  SettledImportTranscript: {
    ok: Schema.Boolean,
    conversationId: Schema.NullOr(Schema.String),
    title: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  }
})
export type TeamChatImportHostMessage = typeof TeamChatImportHostMessage.Type

const fetchTokensHelper = async (
  teamId: string | null
): Promise<ReadonlyArray<typeof AgentTokenItemSchema.Type>> => {
  const qs = teamId ? `?teamId=${encodeURIComponent(teamId)}` : ""
  const res = await defaultApiHttpBoundary.fetch(`/api/auth/agent/tokens${qs}`, {
    method: "GET",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    timeoutMs: 15_000
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    throw new Error(typeof json["error"] === "string" ? json["error"] : `HTTP ${res.status}`)
  }
  const raw = Array.isArray(json["tokens"]) ? json["tokens"] : []
  return raw
    .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
    .map((r): typeof AgentTokenItemSchema.Type => {
      const acc = r["approvedDefaultAccess"]
      const narrowedAcc: ConversationAccess | undefined =
        acc === "private" || acc === "people" || acc === "team" ? acc : undefined
      return {
        tokenSessionId: String(r["tokenSessionId"] ?? ""),
        clientName: String(r["clientName"] ?? "Local Agent"),
        scopes: Array.isArray(r["scopes"])
          ? r["scopes"].filter((s): s is string => typeof s === "string")
          : [],
        ...(typeof r["approvedTeamId"] === "string" ? { approvedTeamId: r["approvedTeamId"] } : {}),
        ...(narrowedAcc !== undefined ? { approvedDefaultAccess: narrowedAcc } : {}),
        status: String(r["status"] ?? "approved"),
        createdMs: typeof r["createdMs"] === "number" ? r["createdMs"] : 0,
        ...(typeof r["tokenExpiresAtMs"] === "number"
          ? { tokenExpiresAtMs: r["tokenExpiresAtMs"] }
          : {}),
        ...(typeof r["revokedAtMs"] === "number" ? { revokedAtMs: r["revokedAtMs"] } : {})
      }
    })
    .filter((r) => r.tokenSessionId.length > 0)
}

const LoadAgentTokensCommand = Command.make(
  "openagents/TeamImportLoadTokens",
  { args: { teamId: Schema.NullOr(Schema.String) }, mode: "switch" },
  ({ teamId }) =>
    Effect.promise(async () => {
      try {
        const tokens = await fetchTokensHelper(teamId)
        return TeamChatImportHostMessage.SettledTokens({
          tokens,
          mintedToken: null,
          notice: null,
          error: null
        })
      } catch (err) {
        return TeamChatImportHostMessage.SettledTokens({
          tokens: [],
          mintedToken: null,
          notice: null,
          error: String(err)
        })
      }
    })
)

const MintAgentTokenCommand = Command.make(
  "openagents/TeamImportMintToken",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      defaultAccess: ConversationAccessSchema
    },
    mode: "switch"
  },
  ({ teamId, defaultAccess }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/auth/agent/tokens", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            clientName: "Direct Team Import Token",
            teamId,
            defaultAccess,
            scopes: ["mcp:read", "mcp:write"]
          }),
          timeoutMs: 15_000
        })
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok) {
          return TeamChatImportHostMessage.SettledTokens({
            tokens: [],
            mintedToken: null,
            notice: null,
            error: typeof json["error"] === "string" ? json["error"] : `HTTP ${res.status}`
          })
        }
        const tokens = await fetchTokensHelper(teamId).catch(
          (): ReadonlyArray<typeof AgentTokenItemSchema.Type> => []
        )
        return TeamChatImportHostMessage.SettledTokens({
          tokens,
          mintedToken: typeof json["access_token"] === "string" ? json["access_token"] : null,
          notice: "Token minted.",
          error: null
        })
      } catch (err) {
        return TeamChatImportHostMessage.SettledTokens({
          tokens: [],
          mintedToken: null,
          notice: null,
          error: String(err)
        })
      }
    })
)

const RevokeAgentTokenCommand = Command.make(
  "openagents/TeamImportRevokeToken",
  {
    args: {
      sessionId: Schema.String,
      teamId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ sessionId, teamId }) =>
    Effect.promise(async () => {
      try {
        await defaultApiHttpBoundary.fetch(`/api/auth/agent/tokens/${encodeURIComponent(sessionId)}`, {
          method: "DELETE",
          credentials: "same-origin",
          timeoutMs: 15_000
        })
        const tokens = await fetchTokensHelper(teamId)
        return TeamChatImportHostMessage.SettledTokens({
          tokens,
          mintedToken: null,
          notice: "Token revoked.",
          error: null
        })
      } catch (err) {
        return TeamChatImportHostMessage.SettledTokens({
          tokens: [],
          mintedToken: null,
          notice: null,
          error: String(err)
        })
      }
    })
)

const CopyAgentPromptCommand = Command.make(
  "openagents/TeamImportCopyPrompt",
  { args: { text: Schema.String }, mode: "switch" },
  ({ text }) =>
    Effect.promise(async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
          return TeamChatImportHostMessage.SettledCopyPrompt({ copied: true })
        }
      } catch {
        // fallback ignored
      }
      return TeamChatImportHostMessage.SettledCopyPrompt({ copied: false })
    })
)

const ImportRawTranscriptCommand = Command.make(
  "openagents/TeamImportTranscript",
  {
    args: {
      content: Schema.String,
      title: Schema.String,
      teamId: Schema.NullOr(Schema.String),
      projectId: Schema.NullOr(Schema.String),
      access: ConversationAccessSchema,
      memberAccountIds: Schema.Array(Schema.String),
      redact: Schema.Boolean
    },
    mode: "switch"
  },
  ({ content, title, teamId, projectId, access, memberAccountIds, redact }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/v1/conversations/import", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            content,
            ...(title.trim().length > 0 ? { title: title.trim() } : {}),
            ...(teamId ? { teamId } : {}),
            ...(projectId ? { projectId } : {}),
            access,
            ...(access === "people" ? { memberAccountIds } : {}),
            redact
          }),
          timeoutMs: 30_000
        })
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok) {
          return TeamChatImportHostMessage.SettledImportTranscript({
            ok: false,
            conversationId: null,
            title: null,
            notice: null,
            error:
              typeof json["error"] === "string"
                ? json["error"]
                : `Import failed (${res.status}).`
          })
        }
        const conv = (json["conversation"] ?? {}) as Record<string, unknown>
        const convId = typeof conv["id"] === "string" ? conv["id"] : null
        const convTitle = typeof conv["title"] === "string" ? conv["title"] : "Imported conversation"
        return TeamChatImportHostMessage.SettledImportTranscript({
          ok: true,
          conversationId: convId,
          title: convTitle,
          notice: `Encrypted and imported "${convTitle}".`,
          error: null
        })
      } catch (err) {
        return TeamChatImportHostMessage.SettledImportTranscript({
          ok: false,
          conversationId: null,
          title: null,
          notice: null,
          error: `Network error: ${String(err)}`
        })
      }
    })
)

const TAB_SEGMENTS = [
  { value: "agent", label: "Agent Prompt" },
  { value: "file", label: "Transcript File" }
] as const

const ACCESS_SEGMENTS = [
  { value: "team", label: "Team" },
  { value: "private", label: "Only me" },
  { value: "people", label: "People" }
] as const

export const TeamChatImportHost = Html.component({
  name: "TeamChatImportHost",
  props: TeamChatImportHostProps,
  model: TeamChatImportHostModel,
  message: TeamChatImportHostMessage
}).make({
  init: ({ props }) => ({
    fetchedKey: null,
    tab: "agent",
    topicDraft: "",
    agentAccess: props.teamId ? "team" : "private",
    promptCopied: false,
    tokens: [],
    mintedToken: null,
    loadingTokens: false,
    busyAction: null,
    rawContent: "",
    titleDraft: "",
    selectedProjectId: "__none__",
    fileAccess: props.teamId ? "team" : "private",
    selectedMemberIds: [],
    redactSecrets: true,
    importedConversationId: null,
    importedTitle: null,
    error: null,
    notice: null
  }),
  subscriptions: ({ model, props }) => {
    const key = props.teamId ?? "__personal__"
    if (typeof window === "undefined" || model.fetchedKey === key) return []
    return [
      Subscription.make(
        `openagents/TeamChatImportAutoLoad:${key}`,
        Stream.callback<TeamChatImportHostMessage>((queue) =>
          Effect.sync(() => {
            Queue.offerUnsafe(
              queue,
              TeamChatImportHostMessage.AutoLoadTokens({ teamId: props.teamId })
            )
          })
        )
      )
    ]
  },
  update: {
    AutoLoadTokens: ($, { teamId }) => {
      const key = teamId ?? "__personal__"
      if ($.model.fetchedKey === key) return $.model
      return $.evolve({ fetchedKey: key, loadingTokens: true }).run(
        LoadAgentTokensCommand.make({ teamId })
      )
    },
    SelectedTab: ($, { tab }) => $.evolve({ tab, error: null, notice: null }),
    ChangedTopic: ($, { value }) => $.evolve({ topicDraft: value, promptCopied: false }),
    ChangedAgentAccess: ($, { access }) => $.evolve({ agentAccess: access, promptCopied: false }),
    ClickedCopyPrompt: ($, { promptText }) =>
      $.evolve({ promptCopied: true }).run(CopyAgentPromptCommand.make({ text: promptText })),
    SettledCopyPrompt: ($, { copied }) =>
      $.evolve({
        promptCopied: copied,
        notice: copied ? "Prompt copied." : null
      }),
    ClickedMintToken: ($) =>
      $.evolve({ busyAction: "mint", error: null, notice: null }).run(
        MintAgentTokenCommand.make({
          teamId: $.props.teamId,
          defaultAccess: $.model.agentAccess
        })
      ),
    ClickedRevokeToken: ($, { sessionId }) =>
      $.evolve({ busyAction: `revoke:${sessionId}`, error: null }).run(
        RevokeAgentTokenCommand.make({ sessionId, teamId: $.props.teamId })
      ),
    SettledTokens: ($, { tokens, mintedToken, notice, error }) =>
      $.evolve({
        loadingTokens: false,
        busyAction: null,
        tokens: tokens.length > 0 || error === null ? tokens : $.model.tokens,
        mintedToken: mintedToken ?? $.model.mintedToken,
        notice,
        error
      }),
    ChangedRawContent: ($, { value }) =>
      $.evolve({ rawContent: value, error: null, importedConversationId: null }),
    ChangedTitleDraft: ($, { value }) => $.evolve({ titleDraft: value }),
    PickedProject: ($, { projectId }) => $.evolve({ selectedProjectId: projectId }),
    ChangedFileAccess: ($, { access }) => $.evolve({ fileAccess: access }),
    ToggledMember: ($, { accountId, checked }) => {
      const existing = new Set($.model.selectedMemberIds)
      if (checked) existing.add(accountId)
      else existing.delete(accountId)
      return $.evolve({ selectedMemberIds: Array.from(existing) })
    },
    ToggledRedact: ($, { checked }) => $.evolve({ redactSecrets: checked }),
    ClickedImportTranscript: ($) => {
      if ($.model.rawContent.trim().length === 0) {
        return $.evolve({ error: "Paste a transcript first." })
      }
      return $.evolve({ busyAction: "import", error: null, notice: null }).run(
        ImportRawTranscriptCommand.make({
          content: $.model.rawContent,
          title: $.model.titleDraft,
          teamId: $.props.teamId,
          projectId: $.model.selectedProjectId === "__none__" ? null : $.model.selectedProjectId,
          access: $.props.teamId ? $.model.fileAccess : "private",
          memberAccountIds: $.model.selectedMemberIds,
          redact: $.model.redactSecrets
        })
      )
    },
    SettledImportTranscript: ($, { ok, conversationId, title, notice, error }) =>
      $.evolve({
        busyAction: null,
        importedConversationId: ok ? conversationId : null,
        importedTitle: ok ? title : null,
        ...(ok ? { rawContent: "", titleDraft: "" } : {}),
        notice,
        error
      })
  },
  view: (h, model) => {
    const props = h.props
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://openagents.com"
    const promptText = buildAgentPastePrompt({
      origin,
      teamId: props.teamId,
      teamName: props.teamName,
      access: props.teamId ? model.agentAccess : "private",
      topic: model.topicDraft
    })
    const preview =
      model.tab === "file" && model.rawContent.trim().length > 0
        ? previewConversationImport(model.rawContent, { redact: model.redactSecrets })
        : null
    const members = props.members ?? []
    const projects = props.projects ?? []
    const activeTokens = model.tokens.filter((t) => t.status !== "revoked")

    return h.div
      .class("flex flex-col gap-4 text-xs")
      .attrs({ "data-testid": "team-chat-import-host" })
      .children(
        SegmentedControl(h, {
          key: "team-import-tab-segment",
          value: model.tab,
          options: TAB_SEGMENTS,
          size: "sm",
          block: true,
          ariaLabel: "Import mode",
          testId: "team-import-tab-segment",
          onChange: (value) =>
            TeamChatImportHostMessage.SelectedTab({
              tab: value === "file" ? "file" : "agent"
            })
        }),

        model.error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "team-import-error" }
            })
          : null,

        model.notice
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "team-import-notice" }
            })
          : null,

        model.tab === "agent"
          ? h.div.class("flex flex-col gap-3.5").children(
              h.p.class("leading-relaxed text-secondary").children(
                "Paste into Claude Code, Codex, Cursor, or OpenCode to import encrypted chats."
              ),

              h.div.class("flex flex-col gap-1").children(
                h.span.class("font-medium text-primary").children("Topic"),
                Input(h, {
                  value: model.topicDraft,
                  placeholder: "POS or scheduling",
                  size: "sm",
                  ariaLabel: "Topic",
                  testId: "team-import-topic-input",
                  onInput: (value) => TeamChatImportHostMessage.ChangedTopic({ value })
                })
              ),

              props.teamId
                ? h.div.class("flex flex-col gap-1").children(
                    h.span
                      .class("font-medium text-primary")
                      .children("Visibility"),
                    SegmentedControl(h, {
                      key: "team-import-agent-access",
                      value: model.agentAccess,
                      options: ACCESS_SEGMENTS,
                      size: "sm",
                      block: true,
                      ariaLabel: "Visibility",
                      testId: "team-import-agent-access",
                      onChange: (value) =>
                        TeamChatImportHostMessage.ChangedAgentAccess({
                          access: value === "private" || value === "people" ? value : "team"
                        })
                    })
                  )
                : null,

              h.div.class("flex flex-col gap-1.5").children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("font-medium text-primary").children("Prompt"),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "team-import-copy-prompt-btn" },
                    onClick: TeamChatImportHostMessage.ClickedCopyPrompt({ promptText }),
                    children: [
                      Icon(h, { name: "copy", size: 14 }),
                      h.span(model.promptCopied ? "Copied" : "Copy")
                    ]
                  })
                ),
                CodeBlock(h, {
                  code: promptText,
                  language: "prompt",
                  showCopyButton: false,
                  keyPrefix: "team-import-prompt",
                  testId: "team-import-prompt-code"
                })
              ),

              h.div
                .class("flex flex-col gap-2.5 rounded-xl border border-subtle bg-surface-secondary p-3")
                .attrs({ "data-testid": "team-import-tokens-section" })
                .children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("font-medium text-primary").children(
                      `Tokens (${activeTokens.length})`
                    ),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: model.busyAction !== null,
                      loading: model.busyAction === "mint",
                      attrs: { "data-testid": "team-import-mint-token-btn" },
                      onClick: TeamChatImportHostMessage.ClickedMintToken(),
                      children: model.busyAction === "mint" ? "…" : "Mint Token"
                    })
                  ),
                  model.mintedToken
                    ? CodeBlock(h, {
                        code: model.mintedToken,
                        language: "token",
                        keyPrefix: "team-import-minted-token",
                        testId: "team-import-minted-token"
                      })
                    : null,
                  activeTokens.length === 0
                    ? h.span.class("text-tertiary").children(
                        model.loadingTokens ? "Loading…" : "None"
                      )
                    : h.div.class("flex flex-col gap-1.5").children(
                        ...activeTokens.slice(0, 8).map((tok) =>
                          h.div
                            .class(
                              "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface px-2.5 py-2"
                            )
                            .attrs({ "data-testid": `agent-token-row-${tok.tokenSessionId}` })
                            .children(
                              h.div.class("flex flex-col gap-0.5 min-w-0").children(
                                h.span.class("truncate font-medium text-primary").children(
                                  tok.clientName
                                ),
                                h.span.class("text-tertiary").children(
                                  `${tok.scopes.join(", ")}${
                                    tok.approvedDefaultAccess
                                      ? ` · ${tok.approvedDefaultAccess}`
                                      : ""
                                  }`
                                )
                              ),
                              Button(h, {
                                color: "danger",
                                variant: "ghost",
                                size: "xs",
                                disabled: model.busyAction !== null,
                                loading: model.busyAction === `revoke:${tok.tokenSessionId}`,
                                attrs: {
                                  "data-testid": `revoke-agent-token-${tok.tokenSessionId}`
                                },
                                onClick: TeamChatImportHostMessage.ClickedRevokeToken({
                                  sessionId: tok.tokenSessionId
                                }),
                                children: "Revoke"
                              })
                            )
                        )
                      )
                )
            )
          : h.div.class("flex flex-col gap-3.5").children(
              h.div.class("flex flex-col gap-1").children(
                h.span
                  .class("font-medium text-primary")
                  .children("Transcript"),
                Textarea(h, {
                  value: model.rawContent,
                  placeholder: "Paste JSONL or ATIF…",
                  rows: 6,
                  maxRows: 12,
                  autoResize: true,
                  disabled: model.busyAction === "import",
                  attrs: {
                    "aria-label": "Transcript",
                    "data-testid": "team-import-raw-textarea"
                  },
                  onInput: (value) => TeamChatImportHostMessage.ChangedRawContent({ value })
                })
              ),

              preview
                ? preview.ok
                  ? h.div
                      .class(
                        "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-subtle bg-surface-secondary px-3 py-2"
                      )
                      .attrs({ "data-testid": "team-import-preview-card" })
                      .children(
                        h.span.class("font-medium text-primary").children(
                          `${preview.detectedFormat} · ${preview.turnCount} turns`
                        ),
                        h.span.class("oa-inline-pair-muted").children(`${preview.stepCount} steps`)
                      )
                  : Alert(h, {
                      color: "warning",
                      variant: "soft",
                      description: preview.message || "Invalid format.",
                      attrs: { "data-testid": "team-import-preview-error" }
                    })
                : null,

              h.div.class("flex flex-col gap-1").children(
                h.span.class("font-medium text-primary").children("Title"),
                Input(h, {
                  value: model.titleDraft,
                  placeholder: preview?.ok ? preview.title : "Chat title",
                  size: "sm",
                  ariaLabel: "Title",
                  testId: "team-import-title-input",
                  onInput: (value) => TeamChatImportHostMessage.ChangedTitleDraft({ value })
                })
              ),

              projects.length > 0
                ? h.div.class("flex flex-col gap-1").children(
                    h.span.class("font-medium text-primary").children("Project"),
                    Select(h, {
                      key: "team-import-project-select",
                      props: {
                        value: model.selectedProjectId,
                        items: [
                          { value: "__none__", label: "None" },
                          ...projects.map((p) => ({ value: p.id, label: p.name }))
                        ],
                        size: "sm",
                        ariaLabel: "Project",
                        testId: "team-import-project-select"
                      },
                      onEmit: {
                        Picked: ({ value }) =>
                          TeamChatImportHostMessage.PickedProject({ projectId: value })
                      }
                    })
                  )
                : null,

              props.teamId
                ? h.div.class("flex flex-col gap-1").children(
                    h.span.class("font-medium text-primary").children("Visibility"),
                    SegmentedControl(h, {
                      key: "team-import-file-access",
                      value: model.fileAccess,
                      options: ACCESS_SEGMENTS,
                      size: "sm",
                      block: true,
                      ariaLabel: "Visibility",
                      testId: "team-import-file-access",
                      onChange: (value) =>
                        TeamChatImportHostMessage.ChangedFileAccess({
                          access: value === "private" || value === "people" ? value : "team"
                        })
                    })
                  )
                : null,

              props.teamId && model.fileAccess === "people" && members.length > 0
                ? h.div
                    .class(
                      "flex flex-col gap-1.5 rounded-xl border border-subtle bg-surface-secondary p-3"
                    )
                    .attrs({ "data-testid": "team-import-people-picker" })
                    .children(
                      h.span.class("font-medium text-primary").children("People"),
                      ...members.map((m) =>
                        Checkbox(h, {
                          key: `import-member-${m.accountId}`,
                          checked: model.selectedMemberIds.includes(m.accountId),
                          label: m.email ? `${m.name} (${m.email})` : m.name,
                          testId: `team-import-member-${m.accountId}`,
                          onCheckedChange: (checked) =>
                            TeamChatImportHostMessage.ToggledMember({
                              accountId: m.accountId,
                              checked
                            })
                        })
                      )
                    )
                : null,

              Checkbox(h, {
                key: "team-import-redact-checkbox",
                checked: model.redactSecrets,
                label: "Scrub secrets",
                testId: "team-import-redact-checkbox",
                onCheckedChange: (checked) => TeamChatImportHostMessage.ToggledRedact({ checked })
              }),

              h.div.class("flex items-center justify-between gap-2 pt-1").children(
                model.importedConversationId
                  ? ButtonLink(h, {
                      href: `/chat/${encodeURIComponent(model.importedConversationId)}`,
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      attrs: { "data-testid": "team-import-open-conv-link" },
                      children: "Open Chat"
                    })
                  : h.span.class("text-tertiary").children("KMS encrypted"),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  disabled:
                    model.busyAction === "import" ||
                    model.rawContent.trim().length === 0 ||
                    (preview !== null && !preview.ok),
                  loading: model.busyAction === "import",
                  attrs: { "data-testid": "team-import-submit-btn" },
                  onClick: TeamChatImportHostMessage.ClickedImportTranscript(),
                  children: model.busyAction === "import" ? "…" : "Import Chat"
                })
              )
            )
      )
  }
})
