// Firm reason: 2 (Reusable @effect/ui component for in-page OpenAgents account creation, GitHub repo attachment, PQC codebase findings, WAV archive playback, and synced Web UI workspace chat on /sarah).
import type { Html } from "effect/ui/html"
import { Icon } from "../icons/index.ts"
import { Alert, Button, ButtonLink, Input, Select } from "../primitives/index.ts"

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

function sqSeverityClass(severity: string): string {
  switch (severity) {
    case "urgent":
      return "oa-sarah-sq oa-sarah-sq-danger"
    case "action_needed":
      return "oa-sarah-sq oa-sarah-sq-warn"
    case "safe":
      return "oa-sarah-sq oa-sarah-sq-ok"
    default:
      return "oa-sarah-sq oa-sarah-sq-ivory"
  }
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
      // Stepper strip
      h.div.class("oa-sarah-stepper").children(
        h.div
          .class(
            `oa-sarah-step-cell${!props.accountSignedIn ? " oa-sarah-step-active" : " oa-sarah-step-done"}`
          )
          .children(
            h.span.class(props.accountSignedIn ? "oa-sarah-sq oa-sarah-sq-ok" : "oa-sarah-sq oa-sarah-sq-ivory"),
            h.span("Account")
          ),
        h.div
          .class(
            `oa-sarah-step-cell${props.accountSignedIn && !props.repoAudit ? " oa-sarah-step-active" : props.repoAudit ? " oa-sarah-step-done" : ""}`
          )
          .children(
            h.span.class(
              props.repoAudit
                ? "oa-sarah-sq oa-sarah-sq-ok"
                : props.accountSignedIn
                  ? "oa-sarah-sq oa-sarah-sq-ivory"
                  : "oa-sarah-sq"
            ),
            h.span("Repo")
          ),
        h.div
          .class(`oa-sarah-step-cell${props.linkedConversationId ? " oa-sarah-step-active" : ""}`)
          .children(
            h.span.class(
              props.linkedConversationId ? "oa-sarah-sq oa-sarah-sq-ok" : "oa-sarah-sq"
            ),
            h.span("Chat")
          )
      ),

      // Account gate
      !props.accountSignedIn
        ? h.div
            .class("oa-sarah-arch-card")
            .attrs({ "data-testid": "sarah-inline-auth-gate" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
                  h.span("Account")
                )
              ),
              h.div.class("oa-sarah-arch-body").children(
                h.h3
                  .class("oa-sarah-arch-title")
                  .children("Log in to scan a repo"),
                props.authError
                  ? Alert(h, {
                      color: "danger",
                      variant: "soft",
                      title: "Verification failed",
                      description: props.authError
                    })
                  : null,
                h.div.class("oa-sarah-oauth-row").children(
                  Button(h, {
                    size: "sm",
                    color: "primary",
                    variant: "solid",
                    disabled: props.authBusy,
                    attrs: { "data-testid": "sarah-auth-github-popup-btn" },
                    onClick: () => props.onOpenOAuthPopup("GitHubOAuth"),
                    children: [
                      Icon(h, { name: "git-branch", size: 14 }),
                      h.span("GitHub")
                    ]
                  }),
                  Button(h, {
                    size: "sm",
                    color: "secondary",
                    variant: "outline",
                    disabled: props.authBusy,
                    attrs: { "data-testid": "sarah-auth-google-popup-btn" },
                    onClick: () => props.onOpenOAuthPopup("GoogleOAuth"),
                    children: [
                      Icon(h, { name: "globe", size: 14 }),
                      h.span("Google")
                    ]
                  })
                ),
                h.div.class("oa-sarah-divider-label").children("Or email code"),
                !props.authCodeSent
                  ? h.div.class("oa-sarah-probe-input-row").children(
                      h.div.class("min-w-0 flex-1").children(
                        Input(h, {
                          size: "sm",
                          type: "email",
                          value: props.authEmailDraft,
                          placeholder: "Email",
                          ariaLabel: "Email address to create or log into OpenAgents",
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
                        children: [h.span("Send code")]
                      })
                    )
                  : h.div.class("oa-sarah-magic-verify").children(
                      h.p
                        .class("oa-sarah-arch-copy")
                        .children(
                          `Code sent to ${props.authEmailDraft.trim()}${props.authDevCodeHint ? ` (${props.authDevCodeHint})` : ""}`
                        ),
                      h.div.class("oa-sarah-probe-input-row").children(
                        h.div.class("min-w-0 flex-1").children(
                          Input(h, {
                            size: "sm",
                            value: props.authCodeDraft,
                            placeholder: "6-digit code",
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
                          children: [h.span("Verify")]
                        }),
                        Button(h, {
                          size: "sm",
                          color: "secondary",
                          variant: "ghost",
                          disabled: props.authBusy,
                          onClick: props.onResetMagicAuth,
                          children: "Change"
                        })
                      )
                    )
              )
            )
        : h.div
            .class("oa-sarah-arch-card")
            .attrs({ "data-testid": "sarah-repo-connect-card" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                  h.span(props.accountEmail ?? props.accountLabel ?? "Logged in")
                ),
                props.githubConnected
                  ? h.span
                      .class("oa-sarah-arch-meta")
                      .children(props.githubLogin ? `@${props.githubLogin}` : "GitHub")
                  : Button(h, {
                      size: "xs",
                      color: "secondary",
                      variant: "outline",
                      attrs: { "data-testid": "sarah-connect-github-btn" },
                      onClick: props.onConnectGitHub,
                      children: [
                        Icon(h, { name: "git-branch", size: 14 }),
                        h.span("Connect GitHub")
                      ]
                    })
              ),
              h.div.class("oa-sarah-arch-body").children(
                props.repoError
                  ? Alert(h, {
                      color: "danger",
                      variant: "soft",
                      title: "Scan error",
                      description: props.repoError
                    })
                  : null,
                props.repos.length > 0
                  ? h.div.class("oa-sarah-repo-picker-row").children(
                      h.span.class("oa-sarah-field-label").children("Repositories"),
                      Select(h, {
                        key: "sarah-connected-repo-select",
                        props: {
                          value: props.repoSlugDraft,
                          size: "sm",
                          variant: "outline",
                          placeholder: "Pick a repository",
                          ariaLabel: "Connected GitHub repositories",
                          testId: "sarah-connected-repo-select",
                          items: props.repos.map((r) => ({
                            value: r.fullName,
                            label: `${r.fullName} · ${r.defaultBranch}`
                          }))
                        },
                        onEmit: {
                          Picked: ({ value }) => props.onPickConnectedRepo(value)
                        }
                      })
                    )
                  : null,
                h.div.class("oa-sarah-repo-inputs-grid").children(
                  h.div.class("oa-sarah-field-col").children(
                    h.span.class("oa-sarah-field-label").children("Repository"),
                    Input(h, {
                      size: "sm",
                      value: props.repoSlugDraft,
                      placeholder: "owner/repo",
                      ariaLabel: "GitHub repository owner/repo",
                      testId: "sarah-repo-slug-input",
                      disabled: props.repoScanBusy,
                      onInput: props.onChangeRepoSlug
                    })
                  ),
                  h.div.class("oa-sarah-field-col oa-sarah-field-branch").children(
                    h.span.class("oa-sarah-field-label").children("Branch"),
                    Input(h, {
                      size: "sm",
                      value: props.repoBranchDraft,
                      placeholder: "main",
                      ariaLabel: "Repository branch",
                      testId: "sarah-repo-branch-input",
                      disabled: props.repoScanBusy,
                      onInput: props.onChangeRepoBranch
                    })
                  )
                ),
                h.div.class("oa-sarah-field-col").children(
                  h.span
                    .class("oa-sarah-field-label")
                    .children("Notes"),
                  Input(h, {
                    size: "sm",
                    value: props.repoNotesDraft,
                    placeholder: "Focus area",
                    ariaLabel: "Focus notes for Sarah repository analysis",
                    testId: "sarah-repo-notes-input",
                    disabled: props.repoScanBusy,
                    onInput: props.onChangeRepoNotes,
                    onKeyDown: (ev) =>
                      ev.key === "Enter" && !ev.composing && canRunScan
                        ? props.onRunRepoAudit()
                        : undefined
                  })
                ),
                h.div.class("oa-sarah-repo-cta-row").children(
                  Button(h, {
                    size: "sm",
                    color: "primary",
                    variant: "solid",
                    loading: props.repoScanBusy,
                    disabled: !canRunScan,
                    attrs: { "data-testid": "sarah-run-repo-audit-btn" },
                    onClick: props.onRunRepoAudit,
                    children: [
                      Icon(h, { name: "search", size: 14 }),
                      h.span(props.repoAudit ? "Re-scan repo" : "Scan repo")
                    ]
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
                        children: [
                          h.span("Open chat"),
                          Icon(h, { name: "arrow-up-right", size: 14 })
                        ]
                      })
                    : null
                )
              )
            ),

      // Repo findings + synced chat
      props.repoAudit
        ? h.div
            .class("oa-sarah-arch-card")
            .attrs({ "data-testid": "sarah-repo-findings-card" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                  h.span(props.repoAudit.repoSlug)
                ),
                h.span
                  .class("oa-sarah-arch-meta")
                  .children(`${props.repoAudit.filesInspected.length} / ${props.repoAudit.totalTreeFiles} files`)
              ),
              h.div.class("oa-sarah-arch-body").children(
                ...props.repoAudit.findings.map((finding, idx) =>
                  h.div
                    .key(`finding-${idx}`)
                    .class("oa-sarah-finding-row")
                    .attrs({ "data-testid": `sarah-repo-finding-${idx}` })
                    .children(
                      h.div.class("oa-sarah-finding-top").children(
                        h.span.class("oa-sarah-arch-head-left").children(
                          h.span.class(sqSeverityClass(finding.severity)),
                          h.span.class("oa-sarah-finding-surface").children(finding.surface)
                        ),
                        h.code.class("oa-sarah-finding-file").children(finding.file)
                      ),
                      h.p.class("oa-sarah-finding-detail").children(finding.detail),
                      h.p.class("oa-sarah-finding-fix").children(finding.remediation)
                    )
                )
              )
            )
        : null,

      props.accountSignedIn
        ? h.div
            .class("oa-sarah-arch-card")
            .attrs({ "data-testid": "sarah-synced-chat-card" })
            .children(
              h.div.class("oa-sarah-arch-head").children(
                h.span.class("oa-sarah-arch-head-left").children(
                  h.span.class("oa-sarah-sq oa-sarah-sq-ok"),
                  h.span("Workspace chat")
                ),
                props.linkedConversationId
                  ? h.a
                      .class("oa-sarah-arch-link")
                      .attrs({
                        href: `/chat/${encodeURIComponent(props.linkedConversationId)}`,
                        "data-native-nav": "true",
                        "data-testid": "sarah-synced-chat-header-link"
                      })
                      .children(
                        "Open ",
                        Icon(h, { name: "arrow-up-right", size: 14, className: "inline-block align-[-0.125em]" })
                      )
                  : null
              ),
              h.div.class("oa-sarah-arch-body").children(
                h.div
                  .class("oa-sarah-workspace-thread")
                  .attrs({ "data-testid": "sarah-workspace-chat-thread" })
                  .children(
                    ...(props.workspaceMessages.length === 0
                      ? []
                      : props.workspaceMessages.map((msg) =>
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
                        ))
                  ),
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
                    children: [h.span("Send"), Icon(h, { name: "arrow-up", size: 14 })]
                  })
                )
              )
            )
        : null,

      // Saved archive
      h.div
        .class("oa-sarah-arch-card")
        .attrs({ "data-testid": "sarah-archive-ledger-card" })
        .children(
          h.div.class("oa-sarah-arch-head").children(
            h.span.class("oa-sarah-arch-head-left").children(
              h.span.class("oa-sarah-sq oa-sarah-sq-ivory"),
              h.span("Archive")
            ),
            h.span
              .class("oa-sarah-arch-meta")
              .children(`${props.textTurnCount} text · ${props.audioRecordings.length} audio`)
          ),
          props.audioRecordings.length > 0
            ? h.div.class("oa-sarah-arch-body").children(
                h.div.class("oa-sarah-audio-list").children(
                  ...props.audioRecordings.map((rec) =>
                    h.div
                      .key(rec.audioId)
                      .class("oa-sarah-audio-row")
                      .attrs({ "data-testid": `sarah-audio-recording-${rec.audioId}` })
                      .children(
                        h.div.class("oa-sarah-audio-meta").children(
                          h.span
                            .class("oa-sarah-ws-msg-role")
                            .children(
                              `${rec.role === "user" ? "You" : "Sarah"} · ${Math.max(1, Math.round(rec.byteLength / 1024))} KB`
                            ),
                          rec.transcriptText
                            ? h.span.class("oa-sarah-audio-caption").children(rec.transcriptText)
                            : null
                        ),
                        h.audio
                          .class("oa-sarah-audio-player")
                          .attrs({
                            controls: "",
                            preload: "none",
                            src: rec.audioUrl
                          })
                      )
                  )
                )
              )
            : null
        )
    )
}
