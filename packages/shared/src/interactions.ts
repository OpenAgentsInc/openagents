// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 schemas, slash-command parser, digest renderers, and Symbolic State Ledger bridge for OpenAgents Protocol v1 Interactions).
/**
 * Shared OpenAgents Protocol (`openagents.session.v1.Interaction`) schemas,
 * `/ask` + `/email` + `/slack` command parser, `[ASK]` HTML/Slack digest renderers,
 * inbound reply correlation parser, fail-closed secret redaction, and
 * `QSymbolicStateLedger` synthesis/resolution bridge.
 *
 * 100% browser-safe (zero `node:*` imports). Server-side HMAC reply token
 * minting and verification live in `@openagentsinc/shared/node/interaction-tokens.ts`.
 */
import { Schema } from "effect"

export const InteractionTargetKind = Schema.Literals([
  "conversation",
  "managed_session",
  "workflow_run",
  "work_item",
  "capability_call",
  "acp_delegation"
])
export type InteractionTargetKind = typeof InteractionTargetKind.Type

export const InteractionKind = Schema.Literals([
  "question",
  "approval",
  "tool_approval",
  "action_approval",
  "disclosure_signoff",
  "custom_tool",
  "elicitation",
  "secret_request",
  "review"
])
export type InteractionKind = typeof InteractionKind.Type

export const InteractionState = Schema.Literals([
  "draft",
  "open",
  "viewed",
  "resolved",
  "declined",
  "expired",
  "withdrawn"
])
export type InteractionState = typeof InteractionState.Type

export const InteractionResumeMode = Schema.Literals([
  "auto",
  "confirm",
  "manual"
])
export type InteractionResumeMode = typeof InteractionResumeMode.Type

export const InteractionDeliveryChannel = Schema.Literals([
  "in_app",
  "email",
  "slack",
  "sms",
  "mcp_push"
])
export type InteractionDeliveryChannel = typeof InteractionDeliveryChannel.Type

export const InteractionDeliveryStatus = Schema.Literals([
  "queued",
  "sent",
  "replied",
  "bounced",
  "failed"
])
export type InteractionDeliveryStatus = typeof InteractionDeliveryStatus.Type

export const InteractionChoice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String),
  recommended: Schema.optional(Schema.Boolean),
  requireReason: Schema.optional(Schema.Boolean)
})
export type InteractionChoice = typeof InteractionChoice.Type

export const InteractionContextLink = Schema.Struct({
  label: Schema.String,
  url: Schema.String
})
export type InteractionContextLink = typeof InteractionContextLink.Type

export const InteractionExternalBinding = Schema.Struct({
  channel: InteractionDeliveryChannel,
  recipient: Schema.String,
  subject: Schema.optional(Schema.String),
  externalThreadId: Schema.optional(Schema.String),
  externalMessageId: Schema.optional(Schema.String),
  replyTokenDigest: Schema.optional(Schema.String),
  deliveredAtMs: Schema.optional(Schema.Number),
  deliveryStatus: InteractionDeliveryStatus,
  errorMessage: Schema.optional(Schema.String)
})
export type InteractionExternalBinding = typeof InteractionExternalBinding.Type

export const LocalSessionHarness = Schema.Literals([
  "claude",
  "codex",
  "openagents-desktop",
  "cli"
])
export type LocalSessionHarness = typeof LocalSessionHarness.Type

export const LocalSessionBinding = Schema.Struct({
  harness: LocalSessionHarness,
  localSessionId: Schema.String,
  cwd: Schema.optional(Schema.String),
  hostId: Schema.optional(Schema.String),
  resumeAckedAtMs: Schema.optional(Schema.Number)
})
export type LocalSessionBinding = typeof LocalSessionBinding.Type

export const InteractionDraftPayload = Schema.Struct({
  supportingContext: Schema.optional(Schema.String),
  requireReason: Schema.optional(Schema.Boolean),
  contextLinks: Schema.optional(Schema.Array(InteractionContextLink)),
  sessionTainted: Schema.optional(Schema.Boolean),
  taintSources: Schema.optional(Schema.Array(Schema.String)),
  localSessionBinding: Schema.optional(LocalSessionBinding),
  withdrawResumePending: Schema.optional(Schema.Boolean),
  withdrawResumeAckedAtMs: Schema.optional(Schema.Number),
  pendingExternalReply: Schema.optional(
    Schema.Struct({
      channel: InteractionDeliveryChannel,
      respondentLabel: Schema.String,
      choiceId: Schema.optional(Schema.String),
      choiceLabel: Schema.optional(Schema.String),
      freeformText: Schema.optional(Schema.String),
      rawText: Schema.String,
      receivedAtMs: Schema.Number,
      externalMessageId: Schema.optional(Schema.String)
    })
  )
})
export type InteractionDraftPayload = typeof InteractionDraftPayload.Type

export const InteractionResolution = Schema.Struct({
  channel: InteractionDeliveryChannel,
  outcome: Schema.optional(Schema.Literals(["resolved", "withdrawn"])),
  respondentAccountId: Schema.optional(Schema.String),
  respondentLabel: Schema.String,
  choiceId: Schema.optional(Schema.String),
  choiceLabel: Schema.optional(Schema.String),
  freeformText: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  resolvedAtMs: Schema.Number,
  resumedSession: Schema.Boolean,
  resumedConversationId: Schema.optional(Schema.String),
  appliedConstraintRule: Schema.optional(Schema.String)
})
export type InteractionResolution = typeof InteractionResolution.Type

export const InteractionRecord = Schema.Struct({
  interactionId: Schema.String,
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  accountId: Schema.String,
  recipientAccountId: Schema.optional(Schema.String),
  recipientRef: Schema.optional(Schema.String),
  targetKind: InteractionTargetKind,
  targetId: Schema.String,
  targetSubId: Schema.optional(Schema.String),
  kind: InteractionKind,
  state: InteractionState,
  title: Schema.String,
  prompt: Schema.String,
  supportingContext: Schema.optional(Schema.String),
  choices: Schema.Array(InteractionChoice),
  allowFreeform: Schema.Boolean,
  requireReason: Schema.optional(Schema.Boolean),
  contextLinks: Schema.optional(Schema.Array(InteractionContextLink)),
  draftPayloadJson: Schema.optional(Schema.String),
  contextArtifactId: Schema.optional(Schema.String),
  resumeMode: InteractionResumeMode,
  localSessionBinding: Schema.optional(LocalSessionBinding),
  externalBindings: Schema.Array(InteractionExternalBinding),
  hasPendingExternalReply: Schema.Boolean,
  pendingExternalReply: Schema.optional(
    Schema.Struct({
      channel: InteractionDeliveryChannel,
      respondentLabel: Schema.String,
      choiceId: Schema.optional(Schema.String),
      choiceLabel: Schema.optional(Schema.String),
      freeformText: Schema.optional(Schema.String),
      rawText: Schema.String,
      receivedAtMs: Schema.Number,
      externalMessageId: Schema.optional(Schema.String)
    })
  ),
  resolution: Schema.optional(InteractionResolution),
  resolvedByAccountId: Schema.optional(Schema.String),
  resolvedByLabel: Schema.optional(Schema.String),
  deadlineMs: Schema.optional(Schema.Number),
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
  resolvedMs: Schema.optional(Schema.Number)
})
export type InteractionRecord = typeof InteractionRecord.Type

export const SymbolicLedgerSnapshotInput = Schema.Struct({
  goalContract: Schema.Struct({
    verbatimPrompt: Schema.String,
    acceptanceChecks: Schema.Array(Schema.String)
  }),
  compactionImmuneConstraints: Schema.Array(
    Schema.Struct({
      scopePath: Schema.String,
      rule: Schema.String
    })
  ),
  confirmedInvariants: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      fact: Schema.String,
      witnessSeq: Schema.Number
    })
  ),
  activeHypotheses: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      claim: Schema.String,
      distinguishingProbe: Schema.optional(Schema.String)
    })
  ),
  falsifiedDeadEnds: Schema.Array(
    Schema.Struct({
      approachSignature: Schema.String,
      counterexampleSummary: Schema.String,
      witnessSeq: Schema.Number
    })
  ),
  subgoals: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      verifyCommand: Schema.String,
      status: Schema.Literals(["pending", "in_progress", "verified_locked"]),
      lockedAtSeq: Schema.optional(Schema.Number)
    })
  )
})
export type SymbolicLedgerSnapshotInput = typeof SymbolicLedgerSnapshotInput.Type

export const CreateInteractionRequest = Schema.Struct({
  targetKind: Schema.optional(InteractionTargetKind),
  targetId: Schema.optional(Schema.String),
  targetSubId: Schema.optional(Schema.String),
  kind: Schema.optional(InteractionKind),
  title: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  supportingContext: Schema.optional(Schema.String),
  choices: Schema.optional(Schema.Array(InteractionChoice)),
  allowFreeform: Schema.optional(Schema.Boolean),
  requireReason: Schema.optional(Schema.Boolean),
  contextLinks: Schema.optional(Schema.Array(InteractionContextLink)),
  resumeMode: Schema.optional(InteractionResumeMode),
  channel: Schema.optional(InteractionDeliveryChannel),
  recipientRef: Schema.optional(Schema.String),
  recipientAccountId: Schema.optional(Schema.String),
  subject: Schema.optional(Schema.String),
  contextArtifactId: Schema.optional(Schema.String),
  deadlineMs: Schema.optional(Schema.Number),
  sessionTainted: Schema.optional(Schema.Boolean),
  taintSources: Schema.optional(Schema.Array(Schema.String)),
  confirmTaintedSend: Schema.optional(Schema.Boolean),
  localSessionBinding: Schema.optional(LocalSessionBinding),
  ledgerSnapshot: Schema.optional(SymbolicLedgerSnapshotInput)
})
export type CreateInteractionRequest = typeof CreateInteractionRequest.Type

export const InteractionDeliveryReceipt = Schema.Struct({
  channel: InteractionDeliveryChannel,
  delivered: Schema.Boolean,
  mode: Schema.Literals(["live", "dry_run", "in_app", "held_tainted"]),
  recipient: Schema.String,
  subject: Schema.optional(Schema.String),
  externalMessageId: Schema.optional(Schema.String),
  oneClickBaseUrl: Schema.optional(Schema.String),
  replyTokenPreview: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String)
})
export type InteractionDeliveryReceipt = typeof InteractionDeliveryReceipt.Type

export const CreateInteractionResponse = Schema.Struct({
  interaction: InteractionRecord,
  delivery: InteractionDeliveryReceipt
})
export type CreateInteractionResponse = typeof CreateInteractionResponse.Type

export const ResolveInteractionRequest = Schema.Struct({
  choiceId: Schema.optional(Schema.String),
  freeformText: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  respondentLabel: Schema.optional(Schema.String),
  injectIntoSession: Schema.optional(Schema.Boolean)
})
export type ResolveInteractionRequest = typeof ResolveInteractionRequest.Type

export const ResolveInteractionResponse = Schema.Struct({
  interaction: InteractionRecord,
  resumedSession: Schema.Boolean,
  resumedConversationId: Schema.optional(Schema.String),
  appliedConstraintRule: Schema.String
})
export type ResolveInteractionResponse = typeof ResolveInteractionResponse.Type

export const WithdrawInteractionRequest = Schema.Struct({
  reason: Schema.optional(Schema.String),
  resumeOnWithdraw: Schema.optional(Schema.Boolean)
})
export type WithdrawInteractionRequest = typeof WithdrawInteractionRequest.Type

export const InboundInteractionWebhookRequest = Schema.Struct({
  replyToken: Schema.String,
  channel: Schema.optional(InteractionDeliveryChannel),
  sender: Schema.optional(Schema.String),
  subject: Schema.optional(Schema.String),
  choiceId: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  externalMessageId: Schema.optional(Schema.String)
})
export type InboundInteractionWebhookRequest = typeof InboundInteractionWebhookRequest.Type

export const InboundInteractionWebhookResponse = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.Literals(["auto_resumed", "queued_for_confirmation", "resolved_manual"]),
  interaction: InteractionRecord,
  resumedSession: Schema.Boolean
})
export type InboundInteractionWebhookResponse = typeof InboundInteractionWebhookResponse.Type

export const ProjectInteractionsListResponse = Schema.Struct({
  projectId: Schema.String,
  interactions: Schema.Array(InteractionRecord),
  openCount: Schema.Number,
  replyReadyCount: Schema.Number
})
export type ProjectInteractionsListResponse = typeof ProjectInteractionsListResponse.Type

export const AttentionInboxResponse = Schema.Struct({
  interactions: Schema.Array(InteractionRecord),
  openCount: Schema.Number,
  replyReadyCount: Schema.Number
})
export type AttentionInboxResponse = typeof AttentionInboxResponse.Type

export const InteractionResumeDeliveryMode = Schema.Literals([
  "auto_inject",
  "confirm_ready"
])
export type InteractionResumeDeliveryMode = typeof InteractionResumeDeliveryMode.Type

export const InteractionResumeQueueItem = Schema.Struct({
  interaction: InteractionRecord,
  deliveryMode: InteractionResumeDeliveryMode,
  outcome: Schema.optional(Schema.Literals(["resolved", "withdrawn"])),
  withdrawReason: Schema.optional(Schema.String),
  resumePrompt: Schema.String,
  appliedConstraintRule: Schema.String,
  respondentLabel: Schema.String
})
export type InteractionResumeQueueItem = typeof InteractionResumeQueueItem.Type

export const InteractionResumeQueueResponse = Schema.Struct({
  items: Schema.Array(InteractionResumeQueueItem),
  autoInjectCount: Schema.Number,
  confirmReadyCount: Schema.Number
})
export type InteractionResumeQueueResponse = typeof InteractionResumeQueueResponse.Type

export const AckInteractionResumeRequest = Schema.Struct({
  confirmPending: Schema.optional(Schema.Boolean),
  choiceId: Schema.optional(Schema.String),
  freeformText: Schema.optional(Schema.String),
  respondentLabel: Schema.optional(Schema.String)
})
export type AckInteractionResumeRequest = typeof AckInteractionResumeRequest.Type

export const AckInteractionResumeResponse = Schema.Struct({
  interaction: InteractionRecord,
  ackedAtMs: Schema.Number,
  resumePrompt: Schema.String,
  appliedConstraintRule: Schema.String
})
export type AckInteractionResumeResponse = typeof AckInteractionResumeResponse.Type

export const AttentionRoutingRule = Schema.Struct({
  ruleId: Schema.String,
  accountId: Schema.String,
  senderPattern: Schema.String,
  subjectContains: Schema.optional(Schema.String),
  targetProjectId: Schema.String,
  targetConversationId: Schema.optional(Schema.String),
  autoInject: Schema.Boolean,
  enabled: Schema.Boolean,
  hitCount: Schema.Number,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type AttentionRoutingRule = typeof AttentionRoutingRule.Type

export const CreateAttentionRoutingRuleRequest = Schema.Struct({
  senderPattern: Schema.String,
  subjectContains: Schema.optional(Schema.String),
  targetProjectId: Schema.String,
  targetConversationId: Schema.optional(Schema.String),
  autoInject: Schema.optional(Schema.Boolean)
})
export type CreateAttentionRoutingRuleRequest = typeof CreateAttentionRoutingRuleRequest.Type

export const AttentionRoutingRulesResponse = Schema.Struct({
  rules: Schema.Array(AttentionRoutingRule)
})
export type AttentionRoutingRulesResponse = typeof AttentionRoutingRulesResponse.Type

export const RouteInteractionRequest = Schema.Struct({
  sourceProjectId: Schema.optional(Schema.String),
  targetProjectId: Schema.String,
  targetConversationId: Schema.optional(Schema.String),
  saveAsRule: Schema.optional(Schema.Boolean),
  senderPattern: Schema.optional(Schema.String)
})
export type RouteInteractionRequest = typeof RouteInteractionRequest.Type

export const RouteInteractionResponse = Schema.Struct({
  interaction: InteractionRecord,
  routedProjectId: Schema.String,
  routedConversationId: Schema.String,
  createdRule: Schema.optional(AttentionRoutingRule)
})
export type RouteInteractionResponse = typeof RouteInteractionResponse.Type

export const EMPTY_PROJECT_INTERACTIONS_RESPONSE = (
  projectId: string
): ProjectInteractionsListResponse => ({
  projectId,
  interactions: [],
  openCount: 0,
  replyReadyCount: 0
})

export const EMPTY_ATTENTION_INBOX_RESPONSE: AttentionInboxResponse = {
  interactions: [],
  openCount: 0,
  replyReadyCount: 0
}

// ---- Secret Redaction (Fail-Closed Outbound Hygiene) ----

const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{18,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{24,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /\bwhsec_[A-Za-z0-9+/=_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/gi,
  /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:[^@\s]+@/gi
]

export const redactInteractionSecrets = (raw: string): string => {
  if (raw.length === 0) return ""
  let out = raw
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (matched) => {
      if (/^[a-z0-9+.-]+:\/\//i.test(matched)) {
        const schemeEnd = matched.indexOf("://")
        const scheme = schemeEnd > 0 ? matched.slice(0, schemeEnd + 3) : ""
        return `${scheme}[REDACTED_SECRET]@`
      }
      if (/^bearer\s+/i.test(matched)) {
        return "Bearer [REDACTED_SECRET]"
      }
      return "[REDACTED_SECRET]"
    })
  }
  return out
}

export const containsRedactedOrRawSecret = (raw: string): boolean => {
  if (raw.length === 0) return false
  return redactInteractionSecrets(raw) !== raw
}

// ---- Slash Command Parser (`/ask`, `/email`, `/slack`) ----

export interface ParsedInteractionSlashCommand {
  readonly command: "ask" | "email" | "slack"
  readonly channel: InteractionDeliveryChannel
  readonly recipientRef?: string | undefined
  readonly guidance: string
  readonly subject?: string | undefined
  readonly resumeMode: InteractionResumeMode
  readonly confirmTaintedSend: boolean
}

const INTERACTION_SLASH_RE = /^\/(ask|email|slack)(?:\s+([\s\S]*))?$/i

const tokenizeFirstLine = (line: string): ReadonlyArray<string> => {
  const out: Array<string> = []
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(line)) !== null) {
    const tok = match[1] ?? match[2] ?? match[3] ?? ""
    if (tok.length > 0) out.push(tok)
  }
  return out
}

const looksLikeRecipientToken = (
  command: "ask" | "email" | "slack",
  token: string
): boolean => {
  const clean = token.trim()
  if (clean.length === 0) return false
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return true
  if (command === "slack") {
    if (
      clean.startsWith("#") ||
      clean.startsWith("@") ||
      /^https:\/\/hooks\.slack\.com\//i.test(clean) ||
      /^[CGDUW][A-Z0-9]{7,}$/.test(clean)
    ) {
      return true
    }
  }
  if (command === "ask" && clean.startsWith("@") && !clean.includes("/")) {
    return true
  }
  return false
}

export const parseInteractionSlashCommand = (
  rawPrompt: string
): ParsedInteractionSlashCommand | null => {
  const trimmed = rawPrompt.trim()
  const match = INTERACTION_SLASH_RE.exec(trimmed)
  if (!match) return null

  const command = match[1]!.toLowerCase() as "ask" | "email" | "slack"
  const rawBody = (match[2] ?? "").trim()

  const newlineIdx = rawBody.indexOf("\n")
  const firstLine = (newlineIdx >= 0 ? rawBody.slice(0, newlineIdx) : rawBody).trim()
  const restLines = newlineIdx >= 0 ? rawBody.slice(newlineIdx + 1).trim() : ""

  const tokens = tokenizeFirstLine(firstLine)
  let resumeMode: InteractionResumeMode = command === "ask" ? "auto" : "confirm"
  let confirmTaintedSend = false
  let subject: string | undefined
  let recipientRef: string | undefined
  const guidanceTokens: Array<string> = []

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    const lower = tok.toLowerCase()
    if (lower === "--auto" || lower === "--auto-resume") {
      resumeMode = "auto"
      continue
    }
    if (lower === "--confirm" || lower === "--review") {
      resumeMode = "confirm"
      continue
    }
    if (lower === "--manual") {
      resumeMode = "manual"
      continue
    }
    if (lower === "--confirm-taint") {
      confirmTaintedSend = true
      continue
    }
    if (lower === "--to" && i + 1 < tokens.length) {
      recipientRef = tokens[i + 1]!.trim()
      i += 1
      continue
    }
    if (lower.startsWith("--to=")) {
      recipientRef = tok.slice("--to=".length).trim()
      continue
    }
    if (lower === "--subject" && i + 1 < tokens.length) {
      subject = tokens[i + 1]!.trim()
      i += 1
      continue
    }
    if (lower.startsWith("--subject=")) {
      subject = tok.slice("--subject=".length).trim()
      continue
    }
    if (recipientRef === undefined && guidanceTokens.length === 0 && looksLikeRecipientToken(command, tok)) {
      recipientRef = tok.trim()
      continue
    }
    guidanceTokens.push(tok)
  }

  const firstLineGuidance = guidanceTokens.join(" ").trim()
  const guidance =
    firstLineGuidance.length > 0 && restLines.length > 0
      ? `${firstLineGuidance}\n${restLines}`
      : firstLineGuidance || restLines

  const channel: InteractionDeliveryChannel =
    command === "email"
      ? "email"
      : command === "slack"
        ? "slack"
        : recipientRef && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientRef)
          ? "email"
          : recipientRef && (recipientRef.startsWith("#") || /^https:\/\/hooks\.slack\.com\//i.test(recipientRef))
            ? "slack"
            : "in_app"

  return {
    command,
    channel,
    ...(recipientRef ? { recipientRef } : {}),
    guidance,
    ...(subject ? { subject } : {}),
    resumeMode,
    confirmTaintedSend
  }
}

// ---- Inline Choice Extraction + Symbolic Ledger <-> Interaction Synthesis ----

const sanitizeTitle = (raw: string, fallback = "Decision needed"): string => {
  const oneLine = raw.replace(/\s+/g, " ").trim()
  if (oneLine.length === 0) return fallback
  if (oneLine.length <= 84) return oneLine
  const cut = oneLine.slice(0, 81)
  const sp = cut.lastIndexOf(" ")
  return `${(sp > 32 ? cut.slice(0, sp) : cut).trimEnd()}…`
}

export const extractChoicesFromGuidance = (
  guidance: string
): ReadonlyArray<InteractionChoice> => {
  const text = guidance.trim()
  if (text.length === 0) return []

  const bulletLines = text
    .split(/\r?\n/)
    .map((line) => /^\s*(?:[-*•]|\d+[.)]|[A-D][.)])\s+(.+)$/.exec(line)?.[1]?.trim() ?? null)
    .filter((v): v is string => Boolean(v && v.length > 0 && v.length <= 140))

  if (bulletLines.length >= 2) {
    return bulletLines.slice(0, 5).map((item, idx) => {
      const rec = /\(recommended\)/i.test(item)
      const cleaned = item.replace(/\s*\(recommended\)\s*/gi, " ").replace(/\s+/g, " ").trim()
      return {
        id: `opt_${idx + 1}`,
        label: cleaned.slice(0, 96),
        ...(idx === 0 || rec ? { recommended: true } : {})
      }
    })
  }

  const orMatch =
    /\b(?:between|use|choose|pick|prefer)\s+([^?,.;\n]{2,56}?)\s+(?:or|and|vs\.?)\s+([^?,.;\n]{2,56}?)(?:\?|$)/i.exec(
      text
    )
  if (orMatch?.[1] && orMatch[2]) {
    const a = orMatch[1].trim()
    const b = orMatch[2].trim()
    if (a.toLowerCase() !== b.toLowerCase()) {
      return [
        { id: "opt_1", label: a, recommended: true },
        { id: "opt_2", label: b }
      ]
    }
  }

  if (/^(?:should|do\s+you\s+want|can\s+we|confirm|approve)\b/i.test(text)) {
    return [
      { id: "approve", label: "Approve & proceed", recommended: true },
      { id: "revise", label: "Hold — needs adjustment", requireReason: true }
    ]
  }

  return []
}

export interface SynthesizedInteractionDraft {
  readonly title: string
  readonly prompt: string
  readonly supportingContext: string
  readonly choices: ReadonlyArray<InteractionChoice>
  readonly allowFreeform: boolean
}

export const synthesizeInteractionFromSymbolicLedger = (input: {
  readonly ledger?: SymbolicLedgerSnapshotInput | null | undefined
  readonly guidance?: string | undefined
  readonly sessionTitle?: string | undefined
  readonly recentQuestionText?: string | undefined
}): SynthesizedInteractionDraft => {
  const rawGuidance = redactInteractionSecrets((input.guidance ?? "").trim())
  const recentQuestion = redactInteractionSecrets((input.recentQuestionText ?? "").trim())
  const ledger = input.ledger ?? null

  const activeHypotheses = ledger?.activeHypotheses ?? []
  const confirmedInvariants = ledger?.confirmedInvariants ?? []
  const falsifiedDeadEnds = ledger?.falsifiedDeadEnds ?? []
  const subgoals = ledger?.subgoals ?? []
  const goalPrompt = ledger
    ? redactInteractionSecrets(ledger.goalContract.verbatimPrompt.trim())
    : ""

  let choices: ReadonlyArray<InteractionChoice> = []
  if (rawGuidance.length > 0) {
    choices = extractChoicesFromGuidance(rawGuidance)
  }

  if (choices.length === 0 && activeHypotheses.length >= 2) {
    const recommendedIndex = Math.max(
      0,
      activeHypotheses.findIndex((h) => Boolean(h.distinguishingProbe))
    )
    choices = activeHypotheses.slice(0, 4).map((hyp, idx) => ({
      id: `hyp_${hyp.id.replace(/[^A-Za-z0-9_-]/g, "_") || String(idx + 1)}`,
      label: redactInteractionSecrets(hyp.claim).slice(0, 96),
      ...(hyp.distinguishingProbe
        ? { description: `Probe: ${redactInteractionSecrets(hyp.distinguishingProbe).slice(0, 140)}` }
        : {}),
      ...(idx === recommendedIndex ? { recommended: true } : {})
    }))
  }

  if (choices.length === 0 && recentQuestion.length > 0) {
    choices = extractChoicesFromGuidance(recentQuestion)
  }

  if (choices.length === 0) {
    choices = [
      { id: "proceed_recommended", label: "Proceed with recommended path", recommended: true },
      { id: "defer_scope", label: "Defer / narrow scope for now" },
      { id: "custom_direction", label: "Provide alternate direction", requireReason: true }
    ]
  }

  const promptSource =
    rawGuidance ||
    recentQuestion ||
    (activeHypotheses.length >= 2
      ? `Please confirm which direction this session should lock in:\n${activeHypotheses
          .slice(0, 4)
          .map((h, idx) => `${idx + 1}. ${redactInteractionSecrets(h.claim)}`)
          .join("\n")}`
      : goalPrompt
        ? `Blocked on a decision to complete: ${goalPrompt}`
        : "Decision needed to unblock this agent session.")

  const firstPromptLine = promptSource.split(/\r?\n/)[0]?.trim() ?? ""
  const title = sanitizeTitle(
    firstPromptLine || input.sessionTitle || goalPrompt || "Decision needed"
  )

  const contextSections: Array<string> = []
  if (goalPrompt.length > 0 && goalPrompt !== promptSource) {
    contextSections.push(`### Session Goal\n${goalPrompt}`)
  }
  if (confirmedInvariants.length > 0) {
    contextSections.push(
      `### Confirmed Facts\n${confirmedInvariants
        .slice(0, 5)
        .map((inv) => `- ${redactInteractionSecrets(inv.fact)}`)
        .join("\n")}`
    )
  }
  if (falsifiedDeadEnds.length > 0) {
    contextSections.push(
      `### Ruled-Out Approaches\n${falsifiedDeadEnds
        .slice(0, 4)
        .map(
          (de) =>
            `- **${redactInteractionSecrets(de.approachSignature)}**: ${redactInteractionSecrets(de.counterexampleSummary)}`
        )
        .join("\n")}`
    )
  }
  if (subgoals.length > 0) {
    const done = subgoals.filter((s) => s.status === "verified_locked").length
    contextSections.push(
      `### Progress (${done}/${subgoals.length} verified)\n${subgoals
        .slice(0, 5)
        .map((s) => `- [${s.status === "verified_locked" ? "x" : " "}] ${redactInteractionSecrets(s.title)}`)
        .join("\n")}`
    )
  }

  return {
    title,
    prompt: promptSource,
    supportingContext: contextSections.join("\n\n"),
    choices,
    allowFreeform: true
  }
}

export const buildInteractionConstraintRule = (
  interaction: Pick<InteractionRecord, "interactionId" | "title" | "prompt">,
  resolution: Pick<
    InteractionResolution,
    "channel" | "respondentLabel" | "choiceLabel" | "freeformText"
  >
): string => {
  const answerParts: Array<string> = []
  if (resolution.choiceLabel && resolution.choiceLabel.trim().length > 0) {
    answerParts.push(resolution.choiceLabel.trim())
  }
  if (resolution.freeformText && resolution.freeformText.trim().length > 0) {
    answerParts.push(resolution.freeformText.trim())
  }
  const decisionSummary = answerParts.join(" — ") || "Confirmed"
  return redactInteractionSecrets(
    `[Decision ${interaction.interactionId} by ${resolution.respondentLabel} via ${resolution.channel}] ${interaction.title}: ${decisionSummary}`
  ).slice(0, 220)
}

export const applyInteractionResolutionToSymbolicLedger = (
  ledger: SymbolicLedgerSnapshotInput,
  interaction: Pick<InteractionRecord, "interactionId" | "title" | "prompt" | "choices">,
  resolution: Pick<
    InteractionResolution,
    "channel" | "respondentLabel" | "choiceId" | "choiceLabel" | "freeformText"
  >
): {
  readonly ledger: SymbolicLedgerSnapshotInput
  readonly appliedRule: string
  readonly resolvedHypothesisId: string | null
} => {
  const scopePath = `interaction:${interaction.interactionId}`
  const appliedRule = buildInteractionConstraintRule(interaction, resolution)

  const existingConstraints = ledger.compactionImmuneConstraints.filter(
    (c) => c.scopePath !== scopePath
  )
  const nextConstraints = [
    ...existingConstraints,
    { scopePath, rule: appliedRule }
  ]

  let resolvedHypothesisId: string | null = null
  if (resolution.choiceId && resolution.choiceId.startsWith("hyp_")) {
    const candidateSuffix = resolution.choiceId.slice("hyp_".length)
    const matched = ledger.activeHypotheses.find(
      (h) => h.id === candidateSuffix || h.id.replace(/[^A-Za-z0-9_-]/g, "_") === candidateSuffix
    )
    if (matched) {
      resolvedHypothesisId = matched.id
    }
  }

  const nextHypotheses = resolvedHypothesisId
    ? ledger.activeHypotheses.filter((h) => h.id !== resolvedHypothesisId)
    : [...ledger.activeHypotheses]

  return {
    ledger: {
      ...ledger,
      compactionImmuneConstraints: nextConstraints,
      activeHypotheses: nextHypotheses
    },
    appliedRule,
    resolvedHypothesisId
  }
}

export const formatInteractionResumePrompt = (
  interaction: Pick<InteractionRecord, "interactionId" | "title" | "prompt">,
  resolution: Pick<
    InteractionResolution,
    "channel" | "respondentLabel" | "choiceLabel" | "freeformText"
  >
): string => {
  const lines: Array<string> = [
    `[Resolved Ask ${interaction.interactionId} · ${resolution.respondentLabel} via ${resolution.channel}]`,
    `Question: ${interaction.prompt}`
  ]
  if (resolution.choiceLabel) {
    lines.push(`Selected Option: ${resolution.choiceLabel}`)
  }
  if (resolution.freeformText) {
    lines.push(`Details: ${resolution.freeformText}`)
  }
  lines.push("Apply this decision as a locked constraint and continue execution.")
  return lines.join("\n")
}

export const formatInteractionWithdrawnPrompt = (
  interaction: Pick<InteractionRecord, "interactionId" | "title" | "prompt">,
  info: {
    readonly respondentLabel: string
    readonly reason?: string | undefined
  }
): string => {
  const lines: Array<string> = [
    `[Withdrawn Ask ${interaction.interactionId} · outcome="withdrawn" · by ${info.respondentLabel}]`,
    `Question: ${interaction.prompt}`
  ]
  if (info.reason && info.reason.trim().length > 0) {
    lines.push(`Withdrawal Reason: ${redactInteractionSecrets(info.reason.trim())}`)
  }
  lines.push(
    "Interaction was withdrawn ({ outcome: \"withdrawn\" }) without cancelling the active run. Continue execution."
  )
  return lines.join("\n")
}

// ---- `[ASK]` Newsletter HTML Email & Slack Block Kit Digest Renderers ----

const escapeHtml = (raw: string): string =>
  raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

export const formatInteractionAskSubject = (
  projectName: string | undefined,
  title: string,
  explicitSubject?: string | undefined
): string => {
  const raw = (explicitSubject ?? "").trim()
  if (raw.length > 0) {
    return /^\[ask\]/i.test(raw) ? raw : `[ASK] ${raw}`
  }
  const cleanProject = (projectName ?? "").replace(/\s+/g, " ").trim()
  const cleanTitle = sanitizeTitle(title, "Decision needed")
  return cleanProject.length > 0
    ? `[ASK] ${cleanProject}: ${cleanTitle}`
    : `[ASK] ${cleanTitle}`
}

export interface RenderInteractionEmailInput {
  readonly interactionId: string
  readonly projectName?: string | undefined
  readonly senderLabel: string
  readonly title: string
  readonly prompt: string
  readonly supportingContext?: string | undefined
  readonly choices: ReadonlyArray<InteractionChoice>
  readonly subject?: string | undefined
  readonly workspaceUrl: string
  readonly oneClickBaseUrl?: string | undefined
  readonly replyToken?: string | undefined
}

export const renderInteractionEmailDigest = (
  input: RenderInteractionEmailInput
): {
  readonly subject: string
  readonly text: string
  readonly html: string
} => {
  const safeTitle = redactInteractionSecrets(input.title)
  const safePrompt = redactInteractionSecrets(input.prompt)
  const safeContext = redactInteractionSecrets(input.supportingContext ?? "")
  const safeProject = redactInteractionSecrets(input.projectName ?? "OpenAgents Project")
  const safeSender = redactInteractionSecrets(input.senderLabel || "Teammate")
  const subject = formatInteractionAskSubject(safeProject, safeTitle, input.subject)

  const buildChoiceHref = (choiceId: string): string => {
    if (input.oneClickBaseUrl && input.replyToken) {
      const url = new URL(input.oneClickBaseUrl)
      url.searchParams.set("token", input.replyToken)
      url.searchParams.set("choice", choiceId)
      return url.toString()
    }
    return input.workspaceUrl
  }

  const textLines: Array<string> = [
    subject,
    `From: ${safeSender} · Project: ${safeProject} · Ref: ${input.interactionId}`,
    "",
    "QUESTION (NEEDS DECISION):",
    safePrompt,
    ""
  ]

  if (input.choices.length > 0) {
    textLines.push("OPTIONS (reply with option number or click a link):")
    input.choices.forEach((choice, idx) => {
      const recTag = choice.recommended ? " (Recommended)" : ""
      textLines.push(`  ${idx + 1}. ${redactInteractionSecrets(choice.label)}${recTag}`)
      if (choice.description) {
        textLines.push(`     ${redactInteractionSecrets(choice.description)}`)
      }
      textLines.push(`     Select: ${buildChoiceHref(choice.id)}`)
    })
    textLines.push("")
  }

  if (safeContext.trim().length > 0) {
    textLines.push("SUPPORTING SESSION CONTEXT:")
    textLines.push(safeContext.trim())
    textLines.push("")
  }

  textLines.push(`Open in workspace: ${input.workspaceUrl}`)
  textLines.push(`Correlation ID: ${input.interactionId}`)

  const choicesHtml =
    input.choices.length > 0
      ? `<div style="margin:18px 0 8px;">
          ${input.choices
            .map((choice, idx) => {
              const href = buildChoiceHref(choice.id)
              const label = escapeHtml(redactInteractionSecrets(choice.label))
              const desc = choice.description
                ? `<div style="font-size:12px;color:#52525b;margin-top:3px;">${escapeHtml(
                    redactInteractionSecrets(choice.description)
                  )}</div>`
                : ""
              const recBadge = choice.recommended
                ? `<span style="display:inline-block;margin-left:8px;padding:1px 7px;border-radius:999px;background:#18181b;color:#ffffff;font-size:10px;font-weight:600;vertical-align:middle;">Recommended</span>`
                : ""
              const borderStyle = choice.recommended
                ? "border:1.5px solid #09090b;background:#fafafa;"
                : "border:1px solid #e4e4e7;background:#ffffff;"
              return `<div style="margin-bottom:10px;padding:12px 14px;border-radius:10px;${borderStyle}">
                <a href="${escapeHtml(href)}" style="text-decoration:none;color:#09090b;font-size:14px;font-weight:600;display:block;">
                  ${idx + 1}. ${label}${recBadge}
                </a>
                ${desc}
              </div>`
            })
            .join("")}
        </div>`
      : ""

  const contextHtml =
    safeContext.trim().length > 0
      ? `<div style="margin-top:22px;padding-top:18px;border-top:1px solid #e4e4e7;">
          <div style="font-size:11px;font-weight:600;letter-spacing:0.05em;text-transform:uppercase;color:#71717a;margin-bottom:8px;">
            Supporting Session Context
          </div>
          <pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;line-height:1.55;color:#3f3f46;background:#fafafa;border:1px solid #e4e4e7;border-radius:8px;padding:12px;">${escapeHtml(
            safeContext.trim()
          )}</pre>
        </div>`
      : ""

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#09090b;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:14px;padding:28px;">
      <tr>
        <td>
          <div style="margin-bottom:14px;">
            <span style="display:inline-block;padding:3px 8px;border-radius:6px;background:#09090b;color:#ffffff;font-size:11px;font-weight:700;letter-spacing:0.05em;">ASK</span>
            <span style="margin-left:8px;font-size:12px;color:#71717a;">${escapeHtml(safeProject)} · from ${escapeHtml(safeSender)}</span>
          </div>
          <h1 style="margin:0 0 12px;font-size:19px;line-height:1.35;font-weight:600;color:#09090b;">${escapeHtml(
            safeTitle
          )}</h1>
          <div style="padding:14px 16px;border-radius:10px;background:#fafafa;border:1px solid #d4d4d8;font-size:14px;line-height:1.6;color:#09090b;white-space:pre-wrap;">${escapeHtml(
            safePrompt
          )}</div>
          ${choicesHtml}
          <p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:#71717a;">
            Click an option above, reply with an option number (<code>1</code>, <code>2</code>, …) or notes, or <a href="${escapeHtml(
              input.workspaceUrl
            )}" style="color:#09090b;font-weight:500;">open in OpenAgents</a>. Ref: <code>${escapeHtml(
              input.interactionId
            )}</code>
          </p>
          ${contextHtml}
        </td>
      </tr>
    </table>
  </body>
</html>`

  return { subject, text: textLines.join("\n"), html }
}

export const renderInteractionSlackPayload = (
  input: RenderInteractionEmailInput
): {
  readonly text: string
  readonly blocks: ReadonlyArray<Record<string, unknown>>
} => {
  const safeTitle = redactInteractionSecrets(input.title)
  const safePrompt = redactInteractionSecrets(input.prompt)
  const safeContext = redactInteractionSecrets(input.supportingContext ?? "")
  const safeProject = redactInteractionSecrets(input.projectName ?? "OpenAgents Project")
  const safeSender = redactInteractionSecrets(input.senderLabel || "Teammate")
  const headerText = formatInteractionAskSubject(safeProject, safeTitle, input.subject)

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: headerText.slice(0, 148)
      }
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*From:* ${safeSender} · *Project:* ${safeProject}\n\n${safePrompt.slice(0, 2600)}`
      }
    }
  ]

  if (input.choices.length > 0) {
    blocks.push({
      type: "actions",
      block_id: `oa_ask_${input.interactionId}`,
      elements: input.choices.slice(0, 5).map((choice, idx) => {
        const actionUrl =
          input.oneClickBaseUrl && input.replyToken
            ? (() => {
                const u = new URL(input.oneClickBaseUrl)
                u.searchParams.set("token", input.replyToken)
                u.searchParams.set("choice", choice.id)
                return u.toString()
              })()
            : input.workspaceUrl
        return {
          type: "button",
          text: {
            type: "plain_text",
            text: `${idx + 1}. ${redactInteractionSecrets(choice.label)}`.slice(0, 72)
          },
          value: JSON.stringify({
            interactionId: input.interactionId,
            choiceId: choice.id,
            ...(input.replyToken ? { replyToken: input.replyToken } : {})
          }),
          url: actionUrl,
          ...(choice.recommended ? { style: "primary" } : {})
        }
      })
    })
  }

  if (safeContext.trim().length > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Supporting Context*\n\`\`\`${safeContext.trim().slice(0, 1800)}\`\`\``
      }
    })
  }

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `Ref \`${input.interactionId}\` · <${input.workspaceUrl}|Open in OpenAgents>`
      }
    ]
  })

  return {
    text: `${headerText}\n${safePrompt}`,
    blocks
  }
}

// ---- Inbound Email / Slack Reply Parser ----

export const stripQuotedEmailReply = (raw: string): string => {
  const lines = raw.replace(/\r\n/g, "\n").split("\n")
  const kept: Array<string> = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^On .+ wrote:$/i.test(trimmed)) break
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed)) break
    if (/^From:\s+.+@/i.test(trimmed) && kept.length > 0) break
    if (/^Sent from my (?:iPhone|iPad|Mac|Android)/i.test(trimmed)) break
    if (trimmed.startsWith(">")) continue
    kept.push(line)
  }
  return kept.join("\n").trim()
}

export interface ParsedInboundInteractionReply {
  readonly choiceId?: string | undefined
  readonly choiceLabel?: string | undefined
  readonly freeformText?: string | undefined
  readonly cleanedText: string
}

export const parseInboundInteractionReply = (input: {
  readonly rawText?: string | undefined
  readonly explicitChoiceId?: string | undefined
  readonly choices: ReadonlyArray<InteractionChoice>
}): ParsedInboundInteractionReply => {
  const cleanedText = stripQuotedEmailReply(input.rawText ?? "")

  if (input.explicitChoiceId && input.explicitChoiceId.trim().length > 0) {
    const targetId = input.explicitChoiceId.trim()
    const matched = input.choices.find((c) => c.id === targetId)
    return {
      choiceId: matched?.id ?? targetId,
      ...(matched ? { choiceLabel: matched.label } : {}),
      ...(cleanedText.length > 0 ? { freeformText: cleanedText } : {}),
      cleanedText
    }
  }

  if (cleanedText.length === 0) {
    return { cleanedText: "" }
  }

  // Match leading numeric choice ("1", "Option 2", "2 - with note", "#1") or letter ("A", "B")
  const numMatch =
    /^(?:option\s+|choice\s+|#)?(\d{1,2})(?:[.):\-–—\s]+([\s\S]*))?$/i.exec(cleanedText)
  if (numMatch?.[1]) {
    const idx = Number(numMatch[1]) - 1
    if (idx >= 0 && idx < input.choices.length) {
      const choice = input.choices[idx]!
      const rest = (numMatch[2] ?? "").trim()
      return {
        choiceId: choice.id,
        choiceLabel: choice.label,
        ...(rest.length > 0 ? { freeformText: rest } : {}),
        cleanedText
      }
    }
  }

  const letterMatch = /^([A-D])(?:[.):\-–—]\s*([\s\S]*))?$/i.exec(cleanedText)
  if (letterMatch?.[1] && cleanedText.length <= 180) {
    const idx = letterMatch[1].toUpperCase().charCodeAt(0) - 65
    if (idx >= 0 && idx < input.choices.length) {
      const choice = input.choices[idx]!
      const rest = (letterMatch[2] ?? "").trim()
      return {
        choiceId: choice.id,
        choiceLabel: choice.label,
        ...(rest.length > 0 ? { freeformText: rest } : {}),
        cleanedText
      }
    }
  }

  const lower = cleanedText.toLowerCase()
  const exactChoice = input.choices.find(
    (c) => c.label.trim().toLowerCase() === lower || c.id.toLowerCase() === lower
  )
  if (exactChoice) {
    return {
      choiceId: exactChoice.id,
      choiceLabel: exactChoice.label,
      cleanedText
    }
  }

  return {
    freeformText: cleanedText,
    cleanedText
  }
}

export const parseInteractionDraftPayload = (
  draftPayloadJson: string | undefined
): InteractionDraftPayload | null => {
  if (!draftPayloadJson || draftPayloadJson.trim().length === 0) return null
  try {
    const raw = JSON.parse(draftPayloadJson) as unknown
    return Schema.decodeUnknownSync(InteractionDraftPayload)(raw)
  } catch {
    return null
  }
}

export const parseInteractionResolution = (
  resolutionJson: string | undefined
): InteractionResolution | null => {
  if (!resolutionJson || resolutionJson.trim().length === 0) return null
  try {
    const raw = JSON.parse(resolutionJson) as unknown
    return Schema.decodeUnknownSync(InteractionResolution)(raw)
  } catch {
    return null
  }
}
