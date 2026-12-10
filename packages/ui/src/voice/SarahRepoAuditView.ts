// Firm reason: 2 (Reusable Darklit v2 @effect/ui component for in-page OpenAgents login, GitHub repo attachment, codebase findings, WAV archive playback, and synced workspace chat on /sarah and /quantum).
import type { Html } from "effect/ui/html"
import { Icon } from "../icons/index.ts"
import { InlinePair } from "../InlinePair.ts"
import { Alert, Button, ButtonLink, Input, Select } from "../primitives/index.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import { Row, RowList } from "../Row.ts"

export interface SarahUiAudioRecording {
  readonly audioId: string
  readonly role: "user" | "assistant"
  readonly sampleRateHz: number
  readonly durationMs: number
  readonly byteLength: number
  readonly transcriptText: string
  readonly atIso: string
  readonly audioUrl: string
}

export interface SarahUiGitHubRepoItem {
  readonly fullName: string
  readonly defaultBranch: string
  readonly private: boolean
  readonly language: string | null
}

export interface SarahUiRepoFinding {
  readonly severity: "urgent" | "action_needed" | "watch" | "safe"
  readonly surface: string
  readonly file: string
  readonly detail: string
  readonly remediation: string
}

export interface SarahUiRepoAudit {
  readonly repoSlug: string
  readonly branch: string
  readonly privateRepo: boolean
  readonly focusNotes: string | null
  readonly scannedAtIso: string
  readonly totalTreeFiles: number
  readonly filesInspected: ReadonlyArray<string>
  readonly detectedLanguages: ReadonlyArray<string>
  readonly pqcReadySignals: ReadonlyArray<string>
  readonly findings: ReadonlyArray<SarahRepoFindingLike>
}

type SarahRepoFindingLike = SarahUiRepoFinding

export interface SarahUiWorkspaceMessage {
  readonly id: string
  readonly role: "user" | "assistant" | "tool"
  readonly text: string
  readonly toolName?: string | undefined
  readonly atIso: string
}

export interface SarahRepoAuditViewProps<Msg> {
  readonly accountChecked: boolean
  readonly accountSignedIn: boolean
  readonly accountLabel: string
  readonly accountEmail: string | null
  readonly workosEnabled: boolean
  readonly githubConnected: boolean
  readonly githubLogin: string | null
  readonly authEmailDraft: string
  readonly authCodeSent: boolean
  readonly authCodeDraft: string
  readonly authDevCodeHint: string | null
  readonly authBusy: boolean
  readonly authError: string | null
  readonly repos: ReadonlyArray<SarahUiGitHubRepoItem>
  readonly repoSlugDraft: string
  readonly repoBranchDraft: string
  readonly repoNotesDraft: string
  readonly repoScanBusy: boolean
  readonly repoError: string | null
  readonly repoAudit: SarahUiRepoAudit | null
  readonly linkedConversationId: string | null
  readonly workspaceMessages: ReadonlyArray<SarahUiWorkspaceMessage>
  readonly workspaceChatDraft: string
  readonly workspaceChatBusy: boolean
  readonly audioRecordings: ReadonlyArray<SarahUiAudioRecording>
  readonly textTurnCount: number
  readonly onChangeAuthEmail: (val: string) => Msg
  readonly onChangeAuthCode: (val: string) => Msg
  readonly onStartMagicAuth: () => Msg
  readonly onVerifyMagicAuth: () => Msg
  readonly onResetMagicAuth: () => Msg
  readonly onOpenOAuthPopup: (provider: "GitHubOAuth" | "GoogleOAuth") => Msg
  readonly onConnectGitHub: () => Msg
  readonly onPickConnectedRepo: (fullName: string) => Msg
  readonly onChangeRepoSlug: (val: string) => Msg
  readonly onChangeRepoBranch: (val: string) => Msg
  readonly onChangeRepoNotes: (val: string) => Msg
  readonly onRunRepoAudit: () => Msg
  readonly onChangeWorkspaceChatDraft: (val: string) => Msg
  readonly onSendWorkspaceChat: () => Msg
}

function findingRing(severity: string): RingGlyphOptions {
  switch (severity) {
    case "urgent":
      return { state: "semantic", tone: "alert" }
    case "action_needed":
      return { state: "semantic", tone: "warn" }
    case "safe":
      return { state: "semantic", tone: "ok" }
    default:
      return { state: "idle" }
  }
}

function trimWords(value: string, maxWords: number): string {
  const parts = value.trim().split(/\s+/).filter(Boolean)
  return parts.slice(0, maxWords).join(" ")
}

export const SarahRepoAuditView = <Msg>(
  h: Html.H<Msg>,
  props: SarahRepoAuditViewProps<Msg>
) => {
  const canSendMagic = props.authEmailDraft.trim().includes("@") && !props.authBusy
  const canVerifyCode = props.authCodeDraft.trim().length >= 6 && !props.authBusy
  const canRunScan =
    props.accountSignedIn && props.repoSlugDraft.trim().includes("/") && !props.repoScanBusy

  return h.div
    .class("oa-sarah-repo-pane")
    .attrs({ "data-testid": "sarah-repo-audit-pane" })
    .children(
      !props.accountSignedIn
        ? h.div
            .class("oa-sarah-card")
            .attrs({ "data-testid": "sarah-inline-auth-gate" })
            .children(
              h.div.class("oa-sarah-bar-row").children(
                h.span.class("oa-sarah-status-pair").children(
                  RingGlyph(h, { state: "idle", decorative: true }),
                  InlinePair(h, { primary: "Log in", muted: "Scan repository", separator: "·" })
                )
              ),
              props.authError
                ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    description: props.authError
                  })
                : null,
              h.div.class("oa-sarah-actions-row").children(
                Button(h, {
                  size: "sm",
                  color: "primary",
                  variant: "solid",
                  disabled: props.authBusy,
                  attrs: { "data-testid": "sarah-auth-github-popup-btn" },
                  onClick: () => props.onOpenOAuthPopup("GitHubOAuth"),
                  children: [Icon(h, { name: "git-branch", size: 14 }), h.span("GitHub")]
                }),
                Button(h, {
                  size: "sm",
                  color: "secondary",
                  variant: "outline",
                  disabled: props.authBusy,
                  attrs: { "data-testid": "sarah-auth-google-popup-btn" },
                  onClick: () => props.onOpenOAuthPopup("GoogleOAuth"),
                  children: [Icon(h, { name: "globe", size: 14 }), h.span("Google")]
                })
              ),
              !props.authCodeSent
                ? h.div.class("oa-sarah-probe-input-row").children(
                    h.div.class("min-w-0 flex-1").children(
                      Input(h, {
                        size: "sm",
                        type: "email",
                        value: props.authEmailDraft,
                        placeholder: "you@company.com",
                        ariaLabel: "Email address to log into OpenAgents",
                        testId: "sarah-auth-email-input",
                        disabled: props.authBusy,
                        onInput: props.onChangeAuthEmail,
                        onKeyDown: (ev) =>
                          ev.key === "Enter" && !ev.composing && canSendMagic
                            ? props.onStartMagicAuth()
                            : undefined
                      })
                    ),
                    Button(h, {
                      size: "sm",
                      color: "secondary",
                      variant: "outline",
                      loading: props.authBusy,
                      disabled: !canSendMagic,
                      attrs: { "data-testid": "sarah-auth-send-code-btn" },
                      onClick: props.onStartMagicAuth,
                      children: "Email code"
                    })
                  )
                : h.div.class("oa-sarah-probe-input-row").children(
                    h.div.class("min-w-0 flex-1").children(
                      Input(h, {
                        size: "sm",
                        value: props.authCodeDraft,
                        placeholder: props.authDevCodeHint
                          ? `Code (${props.authDevCodeHint})`
                          : "6-digit code",
                        ariaLabel: "6-digit verification code",
                        testId: "sarah-auth-code-input",
                        disabled: props.authBusy,
                        onInput: props.onChangeAuthCode,
                        onKeyDown: (ev) =>
                          ev.key === "Enter" && !ev.composing && canVerifyCode
                            ? props.onVerifyMagicAuth()
                            : undefined
                      })
                    ),
                    Button(h, {
                      size: "sm",
                      color: "primary",
                      variant: "solid",
                      loading: props.authBusy,
                      disabled: !canVerifyCode,
                      attrs: { "data-testid": "sarah-auth-verify-code-btn" },
                      onClick: props.onVerifyMagicAuth,
                      children: "Verify"
                    }),
                    Button(h, {
                      size: "sm",
                      color: "secondary",
                      variant: "ghost",
                      disabled: props.authBusy,
                      onClick: props.onResetMagicAuth,
                      children: "Back"
                    })
                  )
            )
        : h.div
            .class("oa-sarah-card")
            .attrs({ "data-testid": "sarah-repo-connect-card" })
            .children(
              h.div.class("oa-sarah-bar-row").children(
                h.span.class("oa-sarah-status-pair").children(
                  RingGlyph(h, { state: "semantic", tone: "ok", decorative: true }),
                  InlinePair(h, {
                    primary: trimWords(props.accountEmail ?? props.accountLabel ?? "Logged in", 2),
                    muted: props.githubConnected
                      ? props.githubLogin
                        ? `@${props.githubLogin}`
                        : "GitHub"
                      : "Connected",
                    separator: "·"
                  })
                ),
                !props.githubConnected
                  ? Button(h, {
                      size: "xs",
                      color: "secondary",
                      variant: "outline",
                      attrs: { "data-testid": "sarah-connect-github-btn" },
                      onClick: props.onConnectGitHub,
                      children: "Connect GitHub"
                    })
                  : null
              ),
              props.repoError
                ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    description: props.repoError
                  })
                : null,
              props.repos.length > 0
                ? Select(h, {
                    key: "sarah-connected-repo-select",
                    props: {
                      value: props.repoSlugDraft,
                      size: "sm",
                      variant: "outline",
                      placeholder: "Pick repository",
                      ariaLabel: "Connected GitHub repositories",
                      testId: "sarah-connected-repo-select",
                      items: props.repos.map((r) => ({
                        value: r.fullName,
                        label: r.fullName
                      }))
                    },
                    onEmit: {
                      Picked: ({ value }) => props.onPickConnectedRepo(value)
                    }
                  })
                : null,
              h.div.class("oa-sarah-repo-inputs-grid").children(
                Input(h, {
                  size: "sm",
                  value: props.repoSlugDraft,
                  placeholder: "owner/repo",
                  ariaLabel: "GitHub repository owner/repo",
                  testId: "sarah-repo-slug-input",
                  disabled: props.repoScanBusy,
                  onInput: props.onChangeRepoSlug
                }),
                Input(h, {
                  size: "sm",
                  value: props.repoBranchDraft,
                  placeholder: "main",
                  ariaLabel: "Repository branch",
                  testId: "sarah-repo-branch-input",
                  disabled: props.repoScanBusy,
                  onInput: props.onChangeRepoBranch
                })
              ),
              Input(h, {
                size: "sm",
                value: props.repoNotesDraft,
                placeholder: "Focus paths",
                ariaLabel: "Focus notes for repository analysis",
                testId: "sarah-repo-notes-input",
                disabled: props.repoScanBusy,
                onInput: props.onChangeRepoNotes,
                onKeyDown: (ev) =>
                  ev.key === "Enter" && !ev.composing && canRunScan
                    ? props.onRunRepoAudit()
                    : undefined
              }),
              h.div.class("oa-sarah-actions-row").children(
                Button(h, {
                  size: "sm",
                  color: "primary",
                  variant: "solid",
                  loading: props.repoScanBusy,
                  disabled: !canRunScan,
                  attrs: { "data-testid": "sarah-run-repo-audit-btn" },
                  onClick: props.onRunRepoAudit,
                  children: props.repoAudit ? "Rescan" : "Scan repo"
                }),
                props.linkedConversationId
                  ? ButtonLink(h, {
                      size: "sm",
                      color: "secondary",
                      variant: "outline",
                      href: `/chat/${encodeURIComponent(props.linkedConversationId)}`,
                      attrs: {
                        "data-native-nav": "true",
                        "data-testid": "sarah-open-webui-chat-link"
                      },
                      children: [h.span("Open chat"), Icon(h, { name: "arrow-up-right", size: 14 })]
                    })
                  : null
              )
            ),

      props.repoAudit
        ? h.div
            .class("oa-sarah-card-flush")
            .attrs({ "data-testid": "sarah-repo-findings-card" })
            .children(
              RowList(h, {
                label: "Findings",
                children: props.repoAudit.findings.map((finding, idx) =>
                  Row(h, {
                    key: `finding-${idx}`,
                    testId: `sarah-repo-finding-${idx}`,
                    ring: findingRing(finding.severity),
                    pair: {
                      primary: trimWords(finding.surface, 2),
                      muted: finding.file,
                      separator: "·"
                    }
                  })
                )
              })
            )
        : null,

      props.accountSignedIn
        ? h.div
            .class("oa-sarah-card")
            .attrs({ "data-testid": "sarah-synced-chat-card" })
            .children(
              props.workspaceMessages.length > 0
                ? h.div
                    .class("oa-sarah-workspace-thread")
                    .attrs({ "data-testid": "sarah-workspace-chat-thread" })
                    .children(
                      ...props.workspaceMessages.map((msg) =>
                        h.div
                          .key(msg.id)
                          .class(`oa-sarah-ws-msg oa-sarah-ws-msg-${msg.role}`)
                          .children(
                            h.div.class("oa-sarah-ws-msg-role").children(
                              msg.role === "user"
                                ? "You"
                                : msg.role === "tool"
                                  ? (msg.toolName ?? "Tool")
                                  : "Sarah"
                            ),
                            h.div.class("oa-sarah-ws-msg-text").children(msg.text)
                          )
                      )
                    )
                : h.div.attrs({ "data-testid": "sarah-workspace-chat-thread" }),
              h.div.class("oa-sarah-probe-input-row").children(
                h.div.class("min-w-0 flex-1").children(
                  Input(h, {
                    size: "sm",
                    value: props.workspaceChatDraft,
                    placeholder: "Ask anything",
                    ariaLabel: "Message synced OpenAgents workspace chat",
                    testId: "sarah-workspace-chat-input",
                    disabled: props.workspaceChatBusy,
                    onInput: props.onChangeWorkspaceChatDraft,
                    onKeyDown: (ev) =>
                      ev.key === "Enter" &&
                      !ev.composing &&
                      props.workspaceChatDraft.trim().length > 0 &&
                      !props.workspaceChatBusy
                        ? props.onSendWorkspaceChat()
                        : undefined
                  })
                ),
                Button(h, {
                  size: "sm",
                  color: "primary",
                  variant: "solid",
                  loading: props.workspaceChatBusy,
                  disabled: props.workspaceChatDraft.trim().length === 0,
                  attrs: { "data-testid": "sarah-workspace-chat-send-btn" },
                  onClick: props.onSendWorkspaceChat,
                  children: "Send"
                })
              )
            )
        : null,

      props.audioRecordings.length > 0
        ? h.div
            .class("oa-sarah-card")
            .attrs({ "data-testid": "sarah-archive-ledger-card" })
            .children(
              ...props.audioRecordings.map((rec) =>
                h.div
                  .key(rec.audioId)
                  .class("oa-sarah-audio-row")
                  .attrs({ "data-testid": `sarah-audio-recording-${rec.audioId}` })
                  .children(
                    InlinePair(h, {
                      primary: rec.role === "user" ? "You" : "Sarah",
                      muted: `${Math.max(1, Math.round(rec.byteLength / 1024))} KB`,
                      separator: "·"
                    }),
                    h.audio
                      .class("oa-sarah-audio-player")
                      .attrs({
                        controls: "",
                        preload: "metadata",
                        src: rec.audioUrl
                      })
                  )
              )
            )
        : null
    )
}
