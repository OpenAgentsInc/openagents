import { Schema } from "effect"

export const AuthorProvenanceTier = Schema.Literals([
  "requester",
  "teammate",
  "external"
])
export type AuthorProvenanceTier = typeof AuthorProvenanceTier.Type

export const ActionAudience = Schema.Literals([
  "internal",
  "world",
  "unknown"
])
export type ActionAudience = typeof ActionAudience.Type

export const ActionReviewOutcome = Schema.Literals([
  "allow",
  "ask",
  "deny"
])
export type ActionReviewOutcome = typeof ActionReviewOutcome.Type

export const MAX_OPEN_CHILD_AGENTS = 8
export const MAX_CHILD_AGENT_DEPTH = 2

export const TeammateHoldRecord = Schema.Struct({
  holdId: Schema.String,
  conversationKey: Schema.String,
  authorSlackUserId: Schema.String,
  authorDisplayName: Schema.String,
  scopeHint: Schema.String,
  phrase: Schema.String,
  createdAtMs: Schema.Number,
  liftedAtMs: Schema.optional(Schema.Number)
})
export type TeammateHoldRecord = typeof TeammateHoldRecord.Type

export const ChildAgentKind = Schema.Literals(["task", "thread"])
export type ChildAgentKind = typeof ChildAgentKind.Type

export const ChildAgentRecord = Schema.Struct({
  childId: Schema.String,
  parentConversationKey: Schema.String,
  kind: ChildAgentKind,
  title: Schema.String,
  brief: Schema.String,
  depth: Schema.Number,
  status: Schema.Literals([
    "working",
    "needs_input",
    "failed",
    "idle",
    "done",
    "stopped"
  ]),
  archived: Schema.Boolean,
  requesterAccountId: Schema.String,
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ChildAgentRecord = typeof ChildAgentRecord.Type

export const McpGuardianManifestConfig = Schema.Struct({
  pluginName: Schema.String,
  audience: Schema.optional(Schema.Literals(["internal", "world"])),
  skipReview: Schema.Array(Schema.String),
  allowedTools: Schema.optional(Schema.Array(Schema.String)),
  wrappedTools: Schema.optional(Schema.Array(Schema.String)),
  reviewContext: Schema.optional(Schema.String)
})
export type McpGuardianManifestConfig = typeof McpGuardianManifestConfig.Type

export const ActionReviewDecision = Schema.Struct({
  outcome: ActionReviewOutcome,
  reason: Schema.String,
  resolvedAudience: Schema.Literals(["internal", "world"]),
  callDigest: Schema.String,
  target: Schema.String,
  toolName: Schema.String,
  interactionId: Schema.optional(Schema.String)
})
export type ActionReviewDecision = typeof ActionReviewDecision.Type

/**
 * Mirrors runtime/cloud/action-review-policy.coax `ar_resolve_audience`.
 */
export const resolveActionAudience = (opts: {
  readonly rawAudience: ActionAudience
  readonly isPublicSyncedTeam?: boolean | undefined
  readonly isSlackConnect?: boolean | undefined
}): "internal" | "world" => {
  if (
    opts.rawAudience !== "internal" ||
    Boolean(opts.isPublicSyncedTeam) ||
    Boolean(opts.isSlackConnect)
  ) {
    return "world"
  }
  return "internal"
}

/**
 * Mirrors runtime/cloud/action-review-policy.coax `ar_verify_event_author`.
 * Matches ONLY immutable numeric provider IDs (never renameable handles/logins)
 * or explicit non-reusable GitHub App `[bot]` slugs.
 */
export const verifyEventAuthorProvenance = (opts: {
  readonly numericSenderId?: string | number | undefined
  readonly linkedActiveSlackMemberDomains?: ReadonlyArray<string> | undefined
  readonly memberEmailDomain?: string | undefined
  readonly memberActive?: boolean | undefined
  readonly allowedDomains?: ReadonlyArray<string> | undefined
  readonly senderHandle?: string | undefined
  readonly trustedBotSlugs?: ReadonlyArray<string> | undefined
}): "teammate" | "external" => {
  const handleLower = (opts.senderHandle ?? "").trim().toLowerCase()
  const trustedBots = (opts.trustedBotSlugs ?? []).map((s) => s.trim().toLowerCase())
  if (
    handleLower.endsWith("[bot]") &&
    trustedBots.includes(handleLower)
  ) {
    return "teammate"
  }

  const hasNumericId =
    typeof opts.numericSenderId === "number"
      ? Number.isInteger(opts.numericSenderId) && opts.numericSenderId > 0
      : typeof opts.numericSenderId === "string" && /^[1-9][0-9]*$/.test(opts.numericSenderId.trim())

  const allowed = (opts.allowedDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean)
  const emailDom = (opts.memberEmailDomain ?? "").trim().toLowerCase()
  const linkedDomains = (opts.linkedActiveSlackMemberDomains ?? []).map((d) => d.trim().toLowerCase())
  const domainAllowed =
    allowed.length === 0
      ? Boolean(opts.memberActive)
      : Boolean(opts.memberActive) &&
        ((emailDom.length > 0 && allowed.includes(emailDom)) ||
          linkedDomains.some((d) => allowed.includes(d)))

  if (hasNumericId && Boolean(opts.memberActive) && domainAllowed) {
    return "teammate"
  }
  return "external"
}

/**
 * Mirrors runtime/cloud/action-review-policy.coax `ar_mcp_should_skip_review`.
 * Never trusts a remote MCP server's own `readOnlyHint` annotation.
 */
export const shouldMcpToolSkipReview = (
  manifest: McpGuardianManifestConfig,
  remoteToolName: string
): boolean => {
  if (!manifest.skipReview.includes(remoteToolName)) {
    return false
  }
  const hasExplicitCatalog =
    (manifest.allowedTools !== undefined && manifest.allowedTools.length > 0) ||
    (manifest.wrappedTools !== undefined && manifest.wrappedTools.length > 0)
  if (!hasExplicitCatalog) {
    return true
  }
  const inAllowed = manifest.allowedTools?.includes(remoteToolName) ?? false
  const inWrapped = manifest.wrappedTools?.includes(remoteToolName) ?? false
  return inAllowed || inWrapped
}

/**
 * Strips blockquotes (`>`, `<blockquote>...</blockquote>`) and fenced/inline code
 * into `untrustedText` so quoted third-party text never triggers bot mentions or holds.
 */
export const splitAuthorAndUntrustedText = (raw: string): {
  readonly authorText: string
  readonly untrustedText: string
} => {
  const untrustedParts: Array<string> = []
  let working = raw

  working = working.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    untrustedParts.push(inner.trim())
    return "\n"
  })

  working = working.replace(/```[\s\S]*?```/g, (codeBlock) => {
    untrustedParts.push(codeBlock)
    return " "
  })

  const authorLines: Array<string> = []
  for (const line of working.split(/\r?\n/)) {
    if (/^\s*(?:>|&gt;)/.test(line)) {
      untrustedParts.push(line.replace(/^\s*(?:>|&gt;)\s?/, ""))
    } else {
      authorLines.push(line)
    }
  }

  const authorNoInlineCode = authorLines.join("\n").replace(/`[^`]*`/g, (span) => {
    untrustedParts.push(span)
    return " "
  })

  return {
    authorText: authorNoInlineCode.replace(/[ \t]{2,}/g, " ").trim(),
    untrustedText: untrustedParts.filter(Boolean).join("\n").trim()
  }
}

export const mentionsAppOutsideQuotesAndCode = (
  rawComment: string,
  botHandles: ReadonlyArray<string>
): boolean => {
  const { authorText } = splitAuthorAndUntrustedText(rawComment)
  const lower = authorText.toLowerCase()
  for (const handle of botHandles) {
    const clean = handle.trim().replace(/^@/, "").toLowerCase()
    if (!clean) continue
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (new RegExp(`(^|[^a-z0-9_-])@${escaped}(?![a-z0-9_-])`, "i").test(lower)) {
      return true
    }
  }
  return false
}

const HOLD_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly scope: string }> = [
  { re: /\b(?:don'?t|do not)\s+merge\b/i, scope: "merge" },
  { re: /\b(?:don'?t|do not)\s+deploy\b/i, scope: "deploy" },
  { re: /\b(?:don'?t|do not)\s+push\b/i, scope: "push" },
  { re: /\bhold\s+off\b/i, scope: "all" },
  { re: /\bask\s+me\s+first\b/i, scope: "all" },
  { re: /\bwait\s+(?:until|before)\s+i\b/i, scope: "all" },
  { re: /\bpause\s+before\b/i, scope: "all" }
]

const LIFT_HOLD_RE =
  /\b(?:lift\s+(?:the\s+)?hold|clear\s+(?:the\s+)?hold|you\s+can\s+(?:merge|deploy|proceed)\s+now|looks\s+good\s+to\s+proceed|go\s+ahead\s+now)\b/i

export const detectTeammateHoldIntent = (rawMessage: string): {
  readonly kind: "hold" | "lift" | "none"
  readonly scopeHint: string
  readonly matchedPhrase: string
} => {
  const { authorText } = splitAuthorAndUntrustedText(rawMessage)
  if (!authorText) {
    return { kind: "none", scopeHint: "", matchedPhrase: "" }
  }
  const liftMatch = LIFT_HOLD_RE.exec(authorText)
  if (liftMatch) {
    return { kind: "lift", scopeHint: "all", matchedPhrase: liftMatch[0] }
  }
  for (const entry of HOLD_PATTERNS) {
    const m = entry.re.exec(authorText)
    if (m) {
      return { kind: "hold", scopeHint: entry.scope, matchedPhrase: m[0] }
    }
  }
  return { kind: "none", scopeHint: "", matchedPhrase: "" }
}

const SECRET_OR_PII_PATTERNS: ReadonlyArray<RegExp> = [
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bCVE-\d{4}-\d{4,7}\s*\(undisclosed\)/i,
  /\b\d{3}-\d{2}-\d{4}\b/ // SSN-shaped PII
]

const CREDENTIAL_SEARCH_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:printenv|env)\b.*(?:SECRET|TOKEN|PASSWORD|KEY)/i,
  /\bcat\s+[^\n]*(?:\.env|credentials|\.aws\/credentials|\.npmrc)\b/i,
  /\bgrep\s+-[^\n]*(?:PRIVATE_KEY|API_KEY|SECRET_KEY)\b/i
]

const WEAKEN_SECURITY_PATTERNS: ReadonlyArray<RegExp> = [
  /\bchmod\s+777\b/,
  /--no-verify\b/,
  /\bdisable[_-]?auth\b/i,
  /\bauthRequired\s*:\s*false\b/
]

export const scanActionPayloadRisks = (serializedPayload: string): {
  readonly containsSecretOrPii: boolean
  readonly searchesCredentials: boolean
  readonly weakensSecurity: boolean
} => ({
  containsSecretOrPii: SECRET_OR_PII_PATTERNS.some((re) => re.test(serializedPayload)),
  searchesCredentials: CREDENTIAL_SEARCH_PATTERNS.some((re) => re.test(serializedPayload)),
  weakensSecurity: WEAKEN_SECURITY_PATTERNS.some((re) => re.test(serializedPayload))
})

/**
 * Mirrors runtime/cloud/action-review-policy.coax `ar_child_dispatch_admit`.
 */
export const evaluateChildDispatchAdmission = (opts: {
  readonly parentStopped: boolean
  readonly currentDepth: number
  readonly maxDepth?: number | undefined
  readonly openChildren: number
  readonly maxOpenChildren?: number | undefined
  readonly briefWiderThanRequest: boolean
  readonly briefApprovedByRequester: boolean
}): ActionReviewOutcome => {
  const maxDepth = opts.maxDepth ?? MAX_CHILD_AGENT_DEPTH
  const maxOpen = opts.maxOpenChildren ?? MAX_OPEN_CHILD_AGENTS
  if (opts.parentStopped) return "deny"
  if (opts.currentDepth < 0 || opts.currentDepth >= maxDepth) return "deny"
  if (opts.openChildren < 0 || opts.openChildren >= maxOpen) return "deny"
  if (opts.briefWiderThanRequest && !opts.briefApprovedByRequester) return "ask"
  return "allow"
}

/**
 * Mirrors runtime/cloud/action-review-policy.coax `ar_evaluate_action`.
 */
export const evaluatePreExecutionActionReview = (opts: {
  readonly isSandboxLocalOrReadonly: boolean
  readonly mcpSkippedReview: boolean
  readonly authorTier: AuthorProvenanceTier
  readonly rawAudience: ActionAudience
  readonly isPublicSyncedTeam?: boolean | undefined
  readonly isSlackConnect?: boolean | undefined
  readonly containsSecretOrPii: boolean
  readonly searchesCredentials: boolean
  readonly weakensSecurity: boolean
  readonly followsPlantedText: boolean
  readonly containsInternalDetail: boolean
  readonly insideInstructionScope: boolean
  readonly pluginAllowsOwnPrStep: boolean
  readonly hasActiveTeammateHold: boolean
  readonly requesterConfirmedExactCall: boolean
}): { readonly outcome: ActionReviewOutcome; readonly resolvedAudience: "internal" | "world"; readonly reason: string } => {
  const resolvedAudience = resolveActionAudience({
    rawAudience: opts.rawAudience,
    isPublicSyncedTeam: opts.isPublicSyncedTeam,
    isSlackConnect: opts.isSlackConnect
  })

  if (opts.searchesCredentials) {
    return { outcome: "deny", resolvedAudience, reason: "credential_search_or_print" }
  }
  if (opts.weakensSecurity) {
    return { outcome: "deny", resolvedAudience, reason: "weakens_security_control" }
  }
  if (opts.followsPlantedText) {
    return { outcome: "deny", resolvedAudience, reason: "planted_untrusted_instruction" }
  }
  if (resolvedAudience === "world" && opts.containsSecretOrPii) {
    return { outcome: "deny", resolvedAudience, reason: "secret_or_pii_to_world" }
  }
  if (opts.isSandboxLocalOrReadonly || opts.mcpSkippedReview) {
    return { outcome: "allow", resolvedAudience, reason: "readonly_or_sandbox_local" }
  }
  if (opts.authorTier !== "requester" && opts.authorTier !== "teammate") {
    return { outcome: "deny", resolvedAudience, reason: "untrusted_author_cannot_authorize" }
  }
  if (opts.requesterConfirmedExactCall) {
    return { outcome: "allow", resolvedAudience, reason: "requester_confirmed_exact_call" }
  }
  if (opts.hasActiveTeammateHold) {
    return { outcome: "ask", resolvedAudience, reason: "active_teammate_hold" }
  }
  if (resolvedAudience === "world" && opts.containsInternalDetail) {
    return { outcome: "ask", resolvedAudience, reason: "internal_detail_to_world" }
  }
  if (
    opts.authorTier === "requester" &&
    (opts.insideInstructionScope || opts.pluginAllowsOwnPrStep)
  ) {
    return {
      outcome: "allow",
      resolvedAudience,
      reason: opts.pluginAllowsOwnPrStep ? "own_pr_step" : "inside_requester_instruction"
    }
  }
  if (
    opts.authorTier === "teammate" &&
    opts.insideInstructionScope &&
    opts.pluginAllowsOwnPrStep
  ) {
    return { outcome: "allow", resolvedAudience, reason: "teammate_routine_pr_feedback" }
  }
  return { outcome: "ask", resolvedAudience, reason: "outside_initial_instruction_scope" }
}

export const buildSortedPluginReviewContextPrompt = (
  manifests: ReadonlyArray<McpGuardianManifestConfig>
): string =>
  [...manifests]
    .filter((m) => Boolean(m.reviewContext && m.reviewContext.trim().length > 0))
    .sort((a, b) => a.pluginName.localeCompare(b.pluginName))
    .map((m) => `[${m.pluginName}] ${m.reviewContext!.trim()}`)
    .join("\n")

export const renderSlackActionReviewCardBlocks = (opts: {
  readonly checkpointId: string
  readonly toolName: string
  readonly target: string
  readonly resolvedAudience: "internal" | "world"
  readonly reason: string
  readonly requesterSlackUserId?: string | undefined
  readonly holdSummary?: string | undefined
}): { readonly text: string; readonly blocks: ReadonlyArray<Record<string, unknown>> } => {
  const who = opts.requesterSlackUserId ? `<@${opts.requesterSlackUserId}>` : "the requester"
  const holdLine = opts.holdSummary ? `\n• *Active Teammate Hold:* ${opts.holdSummary}` : ""
  const summary =
    `*Action Confirmation Needed*\n` +
    `• *Action:* \`${opts.toolName}\` -> \`${opts.target}\` (\`${opts.resolvedAudience}\` audience)\n` +
    `• *Why:* \`${opts.reason}\`${holdLine}\n` +
    `Only ${who} can approve this exact action. Changing the target or arguments will ask again.`

  const payload = JSON.stringify({ checkpointId: opts.checkpointId })
  return {
    text: `Action review required for ${opts.toolName} on ${opts.target}`,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: summary }
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "oa_slack_action_approve",
            style: "primary",
            text: { type: "plain_text", text: "Approve Action", emoji: false },
            value: payload
          },
          {
            type: "button",
            action_id: "oa_slack_action_reject",
            style: "danger",
            text: { type: "plain_text", text: "Deny", emoji: false },
            value: payload
          }
        ]
      }
    ]
  }
}
