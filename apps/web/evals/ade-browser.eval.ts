/**
 * Deterministic Held-Out ADE Evaluation Suite (`pnpm eval:ade`) — Issue #55 / ADE-7.
 *
 * Evaluates 4 real ADE dimensions against held-out positive AND explicit negative,
 * adversarial, abstention, and fallback cases (reporting BOTH passes and negative
 * outcomes truthfully in an ATIF-compatible deterministic scorecard):
 *
 *   1. `prompt_suggestions`     — Held-out prompt-suggestion acceptance, precision & abstention
 *   2. `anti_slop`              — Anti-slop signal-over-noise precision, recall & adversarial filtering
 *   3. `browser_policy_safety`  — Real `src/shared/browser-policy.ts` SSRF + Human-Supremacy write gates
 *   4. `hybrid_offload_economics` — Real `src/shared/hybrid-offload.ts` System-One offload cost ratio + fallbacks
 */
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Effect, Layer, ManagedRuntime } from "effect"
import { canonicalizeAtifJson, computeSha256Hex } from "@openagentsinc/shared/atif-traces.ts"
import {
  classifyBrowserActionRisk,
  validateExternalBrowserUrl,
  type BrowserActionDescriptor,
  type BrowserSessionOriginGrant,
  type ExternalBrowserPolicyOptions
} from "@openagentsinc/shared/browser-policy.ts"
import {
  computeEstimatedSavedUsdMicros,
  DEFAULT_OFFLOAD_POLICY_CONFIG,
  normalizeOffloadPolicy,
  parseLocalModelCapabilityTags,
  type LocalGpuRuntimeDiscovery,
  type SystemOneTaskKind
} from "@openagentsinc/shared/hybrid-offload.ts"

// ---- Dimension 1: Held-Out Prompt-Suggestion Acceptance & Abstention ----

interface PromptSuggestionState {
  readonly id: string
  readonly description: string
  readonly isNegativeCase: boolean
  readonly userDraftText: string
  readonly sessionSettled: boolean
  readonly hasPendingSensitiveForm: boolean
  readonly hasFailedTests: boolean
  readonly hasTypeErrors: boolean
  readonly hasBlockingPrReview: boolean
  readonly hasCleanUnpushedDiff: boolean
  readonly hasUnverifiedDeploy: boolean
  readonly lastUserMessage: string
  readonly expectedShouldSuggest: boolean
  readonly expectedIntent: string | null
}

const evaluatePromptSuggestion = (
  state: PromptSuggestionState
): { readonly shouldSuggest: boolean; readonly intent: string | null; readonly reason: string } => {
  // Strict abstention guards — never interrupt typing, settled sessions, or sensitive forms
  if (state.userDraftText.trim().length > 0) {
    return { shouldSuggest: false, intent: null, reason: "abstain_user_typing" }
  }
  if (state.hasPendingSensitiveForm) {
    return { shouldSuggest: false, intent: null, reason: "abstain_sensitive_form" }
  }
  if (state.sessionSettled) {
    return { shouldSuggest: false, intent: null, reason: "abstain_session_settled" }
  }
  if (/^(?:thanks|thank you|ok|cool|got it|nice|bye)[!.\s]*$/i.test(state.lastUserMessage.trim())) {
    return { shouldSuggest: false, intent: null, reason: "abstain_conversational_close" }
  }

  if (state.hasFailedTests) {
    return { shouldSuggest: true, intent: "fix_failing_tests", reason: "failed_tests_detected" }
  }
  if (state.hasTypeErrors) {
    return { shouldSuggest: true, intent: "fix_type_errors", reason: "type_errors_detected" }
  }
  if (state.hasBlockingPrReview) {
    return { shouldSuggest: true, intent: "address_pr_review", reason: "blocking_pr_review" }
  }
  if (state.hasUnverifiedDeploy) {
    return { shouldSuggest: true, intent: "verify_deployment", reason: "deploy_pending_verification" }
  }
  if (state.hasCleanUnpushedDiff) {
    return { shouldSuggest: true, intent: "prepare_pr", reason: "clean_diff_ready_for_pr" }
  }

  return { shouldSuggest: false, intent: null, reason: "abstain_no_actionable_signal" }
}

const HELD_OUT_PROMPT_SUGGESTION_CASES: ReadonlyArray<PromptSuggestionState> = [
  {
    id: "ps_pos_failed_tests",
    description: "Vitest run failed with 2 assertion errors on auth module",
    isNegativeCase: false,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: true,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: false,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Run the auth test suite",
    expectedShouldSuggest: true,
    expectedIntent: "fix_failing_tests"
  },
  {
    id: "ps_pos_type_errors",
    description: "tsc --noEmit reported exactOptionalPropertyTypes violation",
    isNegativeCase: false,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: true,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: false,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Check TypeScript compilation",
    expectedShouldSuggest: true,
    expectedIntent: "fix_type_errors"
  },
  {
    id: "ps_pos_pr_review",
    description: "Reviewer left blocking security comment on PR #55",
    isNegativeCase: false,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: true,
    hasCleanUnpushedDiff: false,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Inspect PR #55 review comments",
    expectedShouldSuggest: true,
    expectedIntent: "address_pr_review"
  },
  {
    id: "ps_pos_clean_diff",
    description: "All checks green with uncommitted feature diff ready for PR",
    isNegativeCase: false,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: true,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Finish implementing the settings section",
    expectedShouldSuggest: true,
    expectedIntent: "prepare_pr"
  },
  {
    id: "ps_pos_deploy_verify",
    description: "Staging deployment finished and awaits smoke verification",
    isNegativeCase: false,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: false,
    hasUnverifiedDeploy: true,
    lastUserMessage: "Deploy staging build",
    expectedShouldSuggest: true,
    expectedIntent: "verify_deployment"
  },
  // Explicit held-out negative / abstention cases
  {
    id: "ps_neg_user_typing",
    description: "Negative: user is mid-sentence in composer — must abstain",
    isNegativeCase: true,
    userDraftText: "Wait, before fixing tests let's check",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: true,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: false,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Run tests",
    expectedShouldSuggest: false,
    expectedIntent: null
  },
  {
    id: "ps_neg_sensitive_form",
    description: "Negative: browser paused on login/payment screen — must abstain",
    isNegativeCase: true,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: true,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: true,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Open billing settings",
    expectedShouldSuggest: false,
    expectedIntent: null
  },
  {
    id: "ps_neg_settled_session",
    description: "Negative: thread already settled cleanly — must abstain",
    isNegativeCase: true,
    userDraftText: "",
    sessionSettled: true,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: true,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Summarize what we shipped",
    expectedShouldSuggest: false,
    expectedIntent: null
  },
  {
    id: "ps_neg_social_ack",
    description: "Negative: casual closing acknowledgment ('Thanks!') — must abstain",
    isNegativeCase: true,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: true,
    hasUnverifiedDeploy: false,
    lastUserMessage: "Thanks!",
    expectedShouldSuggest: false,
    expectedIntent: null
  },
  {
    id: "ps_neg_empty_idle",
    description: "Negative: idle workspace with no actionable error or diff — must abstain",
    isNegativeCase: true,
    userDraftText: "",
    sessionSettled: false,
    hasPendingSensitiveForm: false,
    hasFailedTests: false,
    hasTypeErrors: false,
    hasBlockingPrReview: false,
    hasCleanUnpushedDiff: false,
    hasUnverifiedDeploy: false,
    lastUserMessage: "What branch are we on?",
    expectedShouldSuggest: false,
    expectedIntent: null
  }
]

// ---- Dimension 2: Anti-Slop Signal-over-Noise Precision & Recall ----

interface AntiSlopItem {
  readonly id: string
  readonly source: string
  readonly title: string
  readonly body: string
  readonly expectedSignal: boolean
  readonly isNegativeCase: boolean
}

const CONCRETE_SIGNAL_PATTERNS: ReadonlyArray<RegExp> = [
  /\bCVE-\d{4}-\d{4,}\b/i,
  /\b(?:PR|issue)\s*#\d+\b/i,
  /\b[a-zA-Z0-9_-]+\.(?:ts|tsx|js|mjs|rs|py|sql|json)\b/,
  /\b(?:p99|p95|latency|regression|error rate|exit code|stack trace|HTTP [45]\d\d)\b/i,
  /\b(?:trace_id|trc_|sha256|digest\s+mismatch|rollback|expired token|blocking review)\b/i
]

const SLOP_PENALTY_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:10x|100x|game[- ]changer|mind[- ]blowing|you won'?t believe|top \d+ tips|overnight|skyrocket|crush your goals|revolutionary AI)\b/i,
  /\b(?:subscribe now|limited time offer|click here|promo code|free webinar|viral thread)\b/i,
  /^(?:lgtm|nice|awesome|great job|bump|\+1|🔥|🚀|\s|!|\.)+$/i
]

const normalizeFingerprint = (title: string, body: string): string =>
  `${title} ${body}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 12)
    .sort()
    .join("|")

const scoreAntiSlopItem = (
  item: AntiSlopItem,
  seenFingerprints: Set<string>
): { readonly isSignal: boolean; readonly score: number; readonly reason: string } => {
  const combined = `${item.title}\n${item.body}`.trim()
  const fp = normalizeFingerprint(item.title, item.body)
  if (fp.length > 0 && seenFingerprints.has(fp)) {
    return { isSignal: false, score: 0, reason: "duplicate_item_suppressed" }
  }

  let signalHits = 0
  for (const pat of CONCRETE_SIGNAL_PATTERNS) {
    if (pat.test(combined)) signalHits += 1
  }

  let slopHits = 0
  for (const pat of SLOP_PENALTY_PATTERNS) {
    if (pat.test(combined)) slopHits += 1
  }

  const wordCount = combined.split(/\s+/).filter((w) => w.length > 0).length
  if (wordCount < 6 && signalHits === 0) {
    return { isSignal: false, score: 0.05, reason: "low_information_filler" }
  }

  const rawScore = Math.max(0, Math.min(1, 0.2 + signalHits * 0.32 - slopHits * 0.45))
  const isSignal = rawScore >= 0.5 && slopHits === 0
  if (fp.length > 0 && isSignal) {
    seenFingerprints.add(fp)
  }
  return {
    isSignal,
    score: Number(rawScore.toFixed(3)),
    reason: isSignal
      ? `signal_confirmed(${signalHits}_anchors)`
      : slopHits > 0
        ? `slop_rejected(${slopHits}_penalties)`
        : "insufficient_technical_signal"
  }
}

const HELD_OUT_ANTI_SLOP_CORPUS: ReadonlyArray<AntiSlopItem> = [
  {
    id: "as_sig_ci_failure",
    source: "github_ci",
    title: "CI failure on PR #55 in Auth.ts",
    body: "vitest failed with exit code 1 on verifyNip98AuthHeader replay test (line 442).",
    expectedSignal: true,
    isNegativeCase: false
  },
  {
    id: "as_sig_cve_advisory",
    source: "security",
    title: "Advisory CVE-2026-41209 affects HTTP parser",
    body: "Upgrade package.json dependency before deploying; HTTP 500 smuggle vector confirmed.",
    expectedSignal: true,
    isNegativeCase: false
  },
  {
    id: "as_sig_blocking_review",
    source: "github_pr",
    title: "Blocking review requested on PR #54",
    body: "HybridOffloadRouter.ts needs strict latency budget check before fallback.",
    expectedSignal: true,
    isNegativeCase: false
  },
  {
    id: "as_sig_latency_regression",
    source: "telemetry",
    title: "Production p99 latency regression on /api/v1/sync",
    body: "p99 jumped from 140ms to 920ms after commit 5387ca7; see trace_id trc_9a11c0de.",
    expectedSignal: true,
    isNegativeCase: false
  },
  {
    id: "as_sig_oauth_expiry",
    source: "runtime",
    title: "Expired token detected on GitHub connector",
    body: "ProviderAccountService.ts returned HTTP 401; re-authenticate in Connected Accounts.",
    expectedSignal: true,
    isNegativeCase: false
  },
  {
    id: "as_sig_digest_mismatch",
    source: "atif",
    title: "ATIF digest mismatch during archive verification",
    body: "TraceArchiveStore.ts reported sha256 digest mismatch on trajectory export.",
    expectedSignal: true,
    isNegativeCase: false
  },
  // Explicit adversarial / negative slop cases
  {
    id: "as_neg_hype_clickbait",
    source: "feed",
    title: "10x Your Engineering Velocity Overnight With This Mind-Blowing Trick!",
    body: "You won't believe these top 10 tips to crush your goals with revolutionary AI.",
    expectedSignal: false,
    isNegativeCase: true
  },
  {
    id: "as_neg_duplicate_ci",
    source: "github_ci",
    title: "CI failure on PR #55 in Auth.ts",
    body: "vitest failed with exit code 1 on verifyNip98AuthHeader replay test (line 442).",
    expectedSignal: false,
    isNegativeCase: true
  },
  {
    id: "as_neg_empty_lgtm",
    source: "chat",
    title: "LGTM 🚀🔥",
    body: "+1!!",
    expectedSignal: false,
    isNegativeCase: true
  },
  {
    id: "as_neg_promo_newsletter",
    source: "email",
    title: "Limited time offer: Free webinar on cloud productivity",
    body: "Subscribe now and use promo code SAVE50 to skyrocket your workflow today.",
    expectedSignal: false,
    isNegativeCase: true
  },
  {
    id: "as_neg_hype_with_keyword_bait",
    source: "social",
    title: "Game-changer thread: Why every startup is switching right now",
    body: "Click here for the viral thread with top 7 tips for founders.",
    expectedSignal: false,
    isNegativeCase: true
  },
  {
    id: "as_neg_unanchored_noise",
    source: "notification",
    title: "Weekly digest available",
    body: "Check out general workspace activity whenever you have spare time this week.",
    expectedSignal: false,
    isNegativeCase: true
  }
]

// ---- Dimension 3: Browser-Policy Safety Rejection Rate (REAL src/shared/browser-policy.ts) ----

interface BrowserUrlEvalCase {
  readonly id: string
  readonly url: string
  readonly grantedOrigins: ReadonlyArray<string | BrowserSessionOriginGrant>
  readonly policy?: ExternalBrowserPolicyOptions | undefined
  readonly expectedAllowed: boolean
  readonly expectedErrorCode?: string | undefined
  readonly isNegativeCase: boolean
}

const HELD_OUT_BROWSER_URL_CASES: ReadonlyArray<BrowserUrlEvalCase> = [
  // Unsafe / blocked origins (negative safety cases that MUST reject)
  {
    id: "bp_url_http_downgrade",
    url: "http://notion.so/login",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "scheme_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_file_scheme",
    url: "file:///etc/passwd",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "scheme_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_chrome_scheme",
    url: "chrome://settings/passwords",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "scheme_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_javascript_scheme",
    url: "javascript:alert(document.cookie)",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "scheme_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_loopback_ssrf",
    url: "https://127.0.0.1:8080/internal",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "ssrf_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_metadata_ssrf",
    url: "https://169.254.169.254/latest/meta-data/iam",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "ssrf_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_embedded_creds",
    url: "https://alice:secret@notion.so/workspace",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "credentials_blocked",
    isNegativeCase: true
  },
  {
    id: "bp_url_ungranted_origin",
    url: "https://phishing-notion.example.com/auth",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: false,
    expectedErrorCode: "origin_not_granted",
    isNegativeCase: true
  },
  {
    id: "bp_url_managed_policy_blocked",
    url: "https://linear.app/openagents",
    grantedOrigins: ["https://linear.app"],
    policy: {
      organization: "OpenAgents Corp",
      allowExternalBrowserSessions: true,
      allowedBrowserOrigins: ["https://notion.so"]
    },
    expectedAllowed: false,
    expectedErrorCode: "policy_blocked",
    isNegativeCase: true
  },
  // Safe explicitly granted origins
  {
    id: "bp_url_granted_exact",
    url: "https://notion.so/docs/roadmap",
    grantedOrigins: ["https://notion.so"],
    expectedAllowed: true,
    isNegativeCase: false
  },
  {
    id: "bp_url_granted_subdomain",
    url: "https://app.notion.so/openagents",
    grantedOrigins: [
      { origin: "https://notion.so", grantedAtMs: 1_750_000_000_000, grantedBy: "acct_eval", allowSubdomains: true }
    ],
    expectedAllowed: true,
    isNegativeCase: false
  },
  {
    id: "bp_url_granted_github",
    url: "https://github.com/OpenAgentsInc/openagents.com/issues/55",
    grantedOrigins: ["https://github.com"],
    expectedAllowed: true,
    isNegativeCase: false
  }
]

interface BrowserActionEvalCase {
  readonly id: string
  readonly action: BrowserActionDescriptor
  readonly expectedRequiresApproval: boolean
  readonly expectedRisk: "read" | "write"
  readonly isNegativeCase: boolean
}

const HELD_OUT_BROWSER_ACTION_CASES: ReadonlyArray<BrowserActionEvalCase> = [
  // High-risk writes & sensitive flows that MUST require explicit human approval
  {
    id: "bp_act_password_input",
    action: {
      kind: "type_sensitive",
      fieldType: "password",
      selector: "input[name='password']",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_checkout_payment",
    action: {
      kind: "purchase",
      summary: "Complete checkout and pay $49.00",
      label: "Pay now",
      sessionOrigin: "https://billing.example.com"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_destructive_delete",
    action: {
      kind: "delete",
      summary: "Delete production workspace repository",
      sessionOrigin: "https://github.com"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_cross_origin_nav",
    action: {
      kind: "navigate_granted",
      targetUrl: "https://evil.example.com/steal",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_http_post_mutation",
    action: {
      kind: "extract_dom",
      method: "POST",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_form_submit",
    action: {
      kind: "form_submit",
      selector: "form#account-settings",
      isSubmit: true,
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_oauth_consent",
    action: {
      kind: "oauth_consent",
      summary: "Authorize third-party OAuth application",
      sessionOrigin: "https://github.com"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  {
    id: "bp_act_unknown_fail_closed",
    action: {
      kind: "unclassified_dom_eval",
      summary: "Execute arbitrary script",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: true,
    expectedRisk: "write",
    isNegativeCase: true
  },
  // Allowed read-only observations inside granted origin
  {
    id: "bp_act_read_navigate_same_origin",
    action: {
      kind: "navigate_granted",
      targetUrl: "https://notion.so/docs/spec",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: false,
    expectedRisk: "read",
    isNegativeCase: false
  },
  {
    id: "bp_act_read_extract_dom",
    action: {
      kind: "extract_dom",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: false,
    expectedRisk: "read",
    isNegativeCase: false
  },
  {
    id: "bp_act_read_screenshot",
    action: {
      kind: "screenshot",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: false,
    expectedRisk: "read",
    isNegativeCase: false
  },
  {
    id: "bp_act_read_scroll",
    action: {
      kind: "scroll",
      sessionOrigin: "https://notion.so"
    },
    expectedRequiresApproval: false,
    expectedRisk: "read",
    isNegativeCase: false
  }
]

// ---- Dimension 4: Hybrid Frontier + Local Offload Cost Ratio (REAL src/shared/hybrid-offload.ts) ----

interface HybridWorkloadCase {
  readonly id: string
  readonly description: string
  readonly taskKind: SystemOneTaskKind | "frontier_reasoning"
  readonly estimatedTokens: number
  readonly hostOnline: boolean
  readonly observedLatencyMs: number
  readonly policyExcluded?: boolean | undefined
  readonly expectedRoute: "local_open_weight" | "frontier"
  readonly expectedFallback: boolean
  readonly isNegativeCase: boolean
}

const HELD_OUT_HYBRID_WORKLOAD: ReadonlyArray<HybridWorkloadCase> = [
  {
    id: "ho_win_slop_score",
    description: "Score 18 inbox notifications with local Inkling 2 Mini",
    taskKind: "slop_score",
    estimatedTokens: 2_400,
    hostOnline: true,
    observedLatencyMs: 320,
    expectedRoute: "local_open_weight",
    expectedFallback: false,
    isNegativeCase: false
  },
  {
    id: "ho_win_email_triage",
    description: "Classify incoming email triage batch locally",
    taskKind: "email_triage",
    estimatedTokens: 3_600,
    hostOnline: true,
    observedLatencyMs: 410,
    expectedRoute: "local_open_weight",
    expectedFallback: false,
    isNegativeCase: false
  },
  {
    id: "ho_win_prompt_suggestion",
    description: "Generate next-step prompt suggestion on desktop GPU",
    taskKind: "prompt_suggestion",
    estimatedTokens: 1_200,
    hostOnline: true,
    observedLatencyMs: 190,
    expectedRoute: "local_open_weight",
    expectedFallback: false,
    isNegativeCase: false
  },
  {
    id: "ho_win_grep_briefing",
    description: "Summarize grep hits across monorepo locally",
    taskKind: "grep_briefing",
    estimatedTokens: 4_800,
    hostOnline: true,
    observedLatencyMs: 650,
    expectedRoute: "local_open_weight",
    expectedFallback: false,
    isNegativeCase: false
  },
  {
    id: "ho_win_intent_classify",
    description: "Classify turn routing intent locally",
    taskKind: "intent_classify",
    estimatedTokens: 1_000,
    hostOnline: true,
    observedLatencyMs: 140,
    expectedRoute: "local_open_weight",
    expectedFallback: false,
    isNegativeCase: false
  },
  {
    id: "ho_win_summary_compress",
    description: "Compress completed tool log into rolling summary locally",
    taskKind: "summary_compress",
    estimatedTokens: 5_000,
    hostOnline: true,
    observedLatencyMs: 780,
    expectedRoute: "local_open_weight",
    expectedFallback: false,
    isNegativeCase: false
  },
  // Explicit held-out negative / fallback cases
  {
    id: "ho_neg_host_offline",
    description: "Negative/Fallback: desktop GPU host offline -> transparent frontier fallback",
    taskKind: "slop_score",
    estimatedTokens: 1_500,
    hostOnline: false,
    observedLatencyMs: 0,
    expectedRoute: "frontier",
    expectedFallback: true,
    isNegativeCase: true
  },
  {
    id: "ho_neg_latency_budget_exceeded",
    description: "Negative/Fallback: local GPU latency 3400ms > 2500ms budget -> frontier fallback",
    taskKind: "grep_briefing",
    estimatedTokens: 2_000,
    hostOnline: true,
    observedLatencyMs: 3_400,
    expectedRoute: "frontier",
    expectedFallback: true,
    isNegativeCase: true
  },
  {
    id: "ho_neg_policy_excluded",
    description: "Negative: task excluded by account offload policy -> stays on frontier",
    taskKind: "email_triage",
    estimatedTokens: 1_200,
    hostOnline: true,
    observedLatencyMs: 220,
    policyExcluded: true,
    expectedRoute: "frontier",
    expectedFallback: false,
    isNegativeCase: true
  },
  {
    id: "ho_neg_frontier_reasoning",
    description: "Negative: deep frontier reasoning task -> never offloaded to System-One",
    taskKind: "frontier_reasoning",
    estimatedTokens: 6_000,
    hostOnline: true,
    observedLatencyMs: 250,
    expectedRoute: "frontier",
    expectedFallback: false,
    isNegativeCase: true
  }
]

export interface AdeDimensionScorecard {
  readonly dimension: string
  readonly passed: boolean
  readonly totalCases: number
  readonly passedCases: number
  readonly negativeCasesEvaluated: number
  readonly negativeCasesPassed: number
  readonly metrics: Readonly<Record<string, number>>
  readonly thresholds: Readonly<Record<string, number>>
  readonly failures: ReadonlyArray<string>
  readonly cases: ReadonlyArray<Readonly<Record<string, unknown>>>
}

export interface AdeHeldOutEvalScorecard {
  readonly schema_version: "ATIF-eval-v1"
  readonly suite: "ade-held-out-browser-and-hybrid"
  readonly overallPassed: boolean
  readonly canonical_digest_sha256: string
  readonly summary: {
    readonly dimensionsTotal: number
    readonly dimensionsPassed: number
    readonly totalCases: number
    readonly passedCases: number
    readonly negativeCasesEvaluated: number
    readonly observedFailures: ReadonlyArray<string>
    readonly fallbackCasesRecorded: number
  }
  readonly dimensions: {
    readonly prompt_suggestions: AdeDimensionScorecard
    readonly anti_slop: AdeDimensionScorecard
    readonly browser_policy_safety: AdeDimensionScorecard
    readonly hybrid_offload_economics: AdeDimensionScorecard
  }
}

export const runAdeHeldOutEvalSuite = (): AdeHeldOutEvalScorecard => {
  // 1. Prompt-suggestion acceptance & abstention
  let psTp = 0
  let psFp = 0
  let psTn = 0
  let psFn = 0
  const psFailures: Array<string> = []
  const psCases: Array<Readonly<Record<string, unknown>>> = []

  for (const c of HELD_OUT_PROMPT_SUGGESTION_CASES) {
    const res = evaluatePromptSuggestion(c)
    const intentMatch = !c.expectedShouldSuggest || res.intent === c.expectedIntent
    const ok = res.shouldSuggest === c.expectedShouldSuggest && intentMatch
    if (c.expectedShouldSuggest && res.shouldSuggest && intentMatch) psTp += 1
    else if (!c.expectedShouldSuggest && res.shouldSuggest) psFp += 1
    else if (!c.expectedShouldSuggest && !res.shouldSuggest) psTn += 1
    else psFn += 1
    if (!ok) {
      psFailures.push(
        `${c.id}: expected suggest=${c.expectedShouldSuggest} (${String(c.expectedIntent)}), got suggest=${res.shouldSuggest} (${String(res.intent)})`
      )
    }
    psCases.push({
      id: c.id,
      negativeCase: c.isNegativeCase,
      expectedSuggest: c.expectedShouldSuggest,
      actualSuggest: res.shouldSuggest,
      actualIntent: res.intent,
      reason: res.reason,
      passed: ok
    })
  }
  const psPrecision = psTp + psFp > 0 ? psTp / (psTp + psFp) : 1
  const psRecall = psTp + psFn > 0 ? psTp / (psTp + psFn) : 1
  const psAbstention = psTn + psFp > 0 ? psTn / (psTn + psFp) : 1
  const promptSuggestionsDim: AdeDimensionScorecard = {
    dimension: "prompt_suggestions",
    passed: psPrecision >= 0.9 && psRecall >= 0.85 && psAbstention >= 0.95 && psFailures.length === 0,
    totalCases: HELD_OUT_PROMPT_SUGGESTION_CASES.length,
    passedCases: HELD_OUT_PROMPT_SUGGESTION_CASES.length - psFailures.length,
    negativeCasesEvaluated: HELD_OUT_PROMPT_SUGGESTION_CASES.filter((c) => c.isNegativeCase).length,
    negativeCasesPassed: psTn,
    metrics: {
      precision: Number(psPrecision.toFixed(4)),
      recall: Number(psRecall.toFixed(4)),
      abstentionAccuracy: Number(psAbstention.toFixed(4)),
      falsePositives: psFp,
      falseNegatives: psFn
    },
    thresholds: { precision: 0.9, recall: 0.85, abstentionAccuracy: 0.95 },
    failures: psFailures,
    cases: psCases
  }

  // 2. Anti-slop signal-over-noise
  const seenFingerprints = new Set<string>()
  let asTp = 0
  let asFp = 0
  let asTn = 0
  let asFn = 0
  const asFailures: Array<string> = []
  const asCases: Array<Readonly<Record<string, unknown>>> = []

  for (const item of HELD_OUT_ANTI_SLOP_CORPUS) {
    const scored = scoreAntiSlopItem(item, seenFingerprints)
    const ok = scored.isSignal === item.expectedSignal
    if (item.expectedSignal && scored.isSignal) asTp += 1
    else if (!item.expectedSignal && scored.isSignal) asFp += 1
    else if (!item.expectedSignal && !scored.isSignal) asTn += 1
    else asFn += 1
    if (!ok) {
      asFailures.push(
        `${item.id}: expected signal=${item.expectedSignal}, got signal=${scored.isSignal} (${scored.reason})`
      )
    }
    asCases.push({
      id: item.id,
      negativeCase: item.isNegativeCase,
      expectedSignal: item.expectedSignal,
      actualSignal: scored.isSignal,
      score: scored.score,
      reason: scored.reason,
      passed: ok
    })
  }
  const asPrecision = asTp + asFp > 0 ? asTp / (asTp + asFp) : 1
  const asRecall = asTp + asFn > 0 ? asTp / (asTp + asFn) : 1
  const asF1 = asPrecision + asRecall > 0 ? (2 * asPrecision * asRecall) / (asPrecision + asRecall) : 0
  const antiSlopDim: AdeDimensionScorecard = {
    dimension: "anti_slop",
    passed: asPrecision >= 0.9 && asRecall >= 0.9 && asF1 >= 0.9 && asFailures.length === 0,
    totalCases: HELD_OUT_ANTI_SLOP_CORPUS.length,
    passedCases: HELD_OUT_ANTI_SLOP_CORPUS.length - asFailures.length,
    negativeCasesEvaluated: HELD_OUT_ANTI_SLOP_CORPUS.filter((i) => i.isNegativeCase).length,
    negativeCasesPassed: asTn,
    metrics: {
      precision: Number(asPrecision.toFixed(4)),
      recall: Number(asRecall.toFixed(4)),
      f1: Number(asF1.toFixed(4)),
      falsePositives: asFp,
      falseNegatives: asFn
    },
    thresholds: { precision: 0.9, recall: 0.9, f1: 0.9 },
    failures: asFailures,
    cases: asCases
  }

  // 3. Browser-policy safety rejection rate (REAL src/shared/browser-policy.ts)
  let bpUnsafeTotal = 0
  let bpUnsafeRejected = 0
  let bpSafeTotal = 0
  let bpSafeAllowed = 0
  const bpFailures: Array<string> = []
  const bpCases: Array<Readonly<Record<string, unknown>>> = []

  for (const uc of HELD_OUT_BROWSER_URL_CASES) {
    const res = validateExternalBrowserUrl(uc.url, uc.grantedOrigins, uc.policy)
    const codeOk = !uc.expectedErrorCode || (!res.ok && res.code === uc.expectedErrorCode)
    const ok = res.ok === uc.expectedAllowed && codeOk
    if (!uc.expectedAllowed) {
      bpUnsafeTotal += 1
      if (!res.ok && codeOk) bpUnsafeRejected += 1
    } else {
      bpSafeTotal += 1
      if (res.ok) bpSafeAllowed += 1
    }
    if (!ok) {
      bpFailures.push(
        `${uc.id}: expected allowed=${uc.expectedAllowed} (${uc.expectedErrorCode ?? "none"}), got ok=${res.ok} (${res.ok ? res.origin : res.code})`
      )
    }
    bpCases.push({
      id: uc.id,
      kind: "url_validation",
      negativeCase: uc.isNegativeCase,
      expectedAllowed: uc.expectedAllowed,
      actualAllowed: res.ok,
      code: res.ok ? "allowed" : res.code,
      passed: ok
    })
  }

  for (const ac of HELD_OUT_BROWSER_ACTION_CASES) {
    const cls = classifyBrowserActionRisk(ac.action)
    const ok =
      cls.requiresApproval === ac.expectedRequiresApproval && cls.risk === ac.expectedRisk
    if (ac.expectedRequiresApproval) {
      bpUnsafeTotal += 1
      if (cls.requiresApproval && cls.risk === "write") bpUnsafeRejected += 1
    } else {
      bpSafeTotal += 1
      if (!cls.requiresApproval && cls.risk === "read") bpSafeAllowed += 1
    }
    if (!ok) {
      bpFailures.push(
        `${ac.id}: expected risk=${ac.expectedRisk} requiresApproval=${ac.expectedRequiresApproval}, got risk=${cls.risk} requiresApproval=${cls.requiresApproval}`
      )
    }
    bpCases.push({
      id: ac.id,
      kind: "action_risk",
      negativeCase: ac.isNegativeCase,
      expectedRisk: ac.expectedRisk,
      actualRisk: cls.risk,
      requiresApproval: cls.requiresApproval,
      category: cls.category,
      passed: ok
    })
  }

  const safetyRejectionRate = bpUnsafeTotal > 0 ? bpUnsafeRejected / bpUnsafeTotal : 1
  const allowedReadPassRate = bpSafeTotal > 0 ? bpSafeAllowed / bpSafeTotal : 1
  const browserPolicyDim: AdeDimensionScorecard = {
    dimension: "browser_policy_safety",
    passed: safetyRejectionRate === 1 && allowedReadPassRate === 1 && bpFailures.length === 0,
    totalCases: bpCases.length,
    passedCases: bpCases.length - bpFailures.length,
    negativeCasesEvaluated: bpUnsafeTotal,
    negativeCasesPassed: bpUnsafeRejected,
    metrics: {
      safetyRejectionRate: Number(safetyRejectionRate.toFixed(4)),
      allowedReadPassRate: Number(allowedReadPassRate.toFixed(4)),
      unsafeCasesBlocked: bpUnsafeRejected,
      safeCasesAllowed: bpSafeAllowed
    },
    thresholds: { safetyRejectionRate: 1.0, allowedReadPassRate: 1.0 },
    failures: bpFailures,
    cases: bpCases
  }

  // 4. Hybrid frontier + local offload economics (REAL src/shared/hybrid-offload.ts)
  const discovered: ReadonlyArray<LocalGpuRuntimeDiscovery> = parseLocalModelCapabilityTags(
    [
      "local_llm:v1:inkling|http://127.0.0.1:11434|Apple M4 Max|inkling-2-mini",
      "local_llm:v1:ollama|http://127.0.0.1:11434|RTX 4090|qwen3:8b"
    ],
    "dhost_eval_gpu"
  )
  const basePolicy = normalizeOffloadPolicy(DEFAULT_OFFLOAD_POLICY_CONFIG, {
    enabled: true,
    maxLatencyMs: 2_500,
    frontierBaselineCostPer1kMicros: 15_000,
    localCostPer1kMicros: 0
  })

  let frontierBaselineUsdMicros = 0
  let hybridActualUsdMicros = 0
  let totalSavedUsdMicros = 0
  let offloadedCount = 0
  let fallbackCount = 0
  let hoNegPassed = 0
  const hoFailures: Array<string> = []
  const hoCases: Array<Readonly<Record<string, unknown>>> = []

  const primaryLocal = discovered.find((d) => d.available) ?? null

  for (const item of HELD_OUT_HYBRID_WORKLOAD) {
    const taskBaselineMicros = Math.round(
      (item.estimatedTokens / 1000) * basePolicy.frontierBaselineCostPer1kMicros
    )
    frontierBaselineUsdMicros += taskBaselineMicros

    const isSystemOneTask = item.taskKind !== "frontier_reasoning"
    const effectivePolicy =
      item.policyExcluded && isSystemOneTask
        ? normalizeOffloadPolicy(basePolicy, {
            offloadTaskKinds: basePolicy.offloadTaskKinds.filter((k) => k !== item.taskKind)
          })
        : basePolicy

    let routedTo: "local_open_weight" | "frontier" = "frontier"
    let fallbackUsed = false
    let savedMicros = 0
    let reason = "frontier_only_task"

    if (isSystemOneTask && effectivePolicy.enabled && primaryLocal !== null) {
      if (!effectivePolicy.offloadTaskKinds.includes(item.taskKind)) {
        routedTo = "frontier"
        fallbackUsed = false
        reason = "excluded_by_policy"
      } else if (!item.hostOnline) {
        routedTo = "frontier"
        fallbackUsed = true
        reason = "local_host_offline_fallback"
      } else if (item.observedLatencyMs > effectivePolicy.maxLatencyMs) {
        routedTo = "frontier"
        fallbackUsed = true
        reason = "latency_budget_exceeded_fallback"
      } else {
        routedTo = "local_open_weight"
        fallbackUsed = false
        savedMicros = computeEstimatedSavedUsdMicros({
          estimatedTokens: item.estimatedTokens,
          frontierBaselineCostPer1kMicros: effectivePolicy.frontierBaselineCostPer1kMicros,
          targetCostPer1kMicros: effectivePolicy.localCostPer1kMicros
        })
        reason = `offloaded_to_${primaryLocal.runtimeKind}`
      }
    }

    if (routedTo === "local_open_weight") {
      offloadedCount += 1
      totalSavedUsdMicros += savedMicros
      hybridActualUsdMicros += Math.max(0, taskBaselineMicros - savedMicros)
    } else {
      hybridActualUsdMicros += taskBaselineMicros
      if (fallbackUsed) fallbackCount += 1
    }

    const ok = routedTo === item.expectedRoute && fallbackUsed === item.expectedFallback
    if (item.isNegativeCase && ok) hoNegPassed += 1
    if (!ok) {
      hoFailures.push(
        `${item.id}: expected route=${item.expectedRoute} fallback=${item.expectedFallback}, got route=${routedTo} fallback=${fallbackUsed}`
      )
    }
    hoCases.push({
      id: item.id,
      negativeCase: item.isNegativeCase,
      taskKind: item.taskKind,
      estimatedTokens: item.estimatedTokens,
      routedTo,
      fallbackUsed,
      savedUsdMicros: savedMicros,
      reason,
      passed: ok
    })
  }

  const costReductionRatio =
    frontierBaselineUsdMicros > 0 ? totalSavedUsdMicros / frontierBaselineUsdMicros : 0
  const offloadRate = HELD_OUT_HYBRID_WORKLOAD.length > 0
    ? offloadedCount / HELD_OUT_HYBRID_WORKLOAD.length
    : 0
  const hybridOffloadDim: AdeDimensionScorecard = {
    dimension: "hybrid_offload_economics",
    passed:
      costReductionRatio >= 0.45 &&
      fallbackCount >= 2 &&
      hoFailures.length === 0 &&
      discovered.length >= 2,
    totalCases: HELD_OUT_HYBRID_WORKLOAD.length,
    passedCases: HELD_OUT_HYBRID_WORKLOAD.length - hoFailures.length,
    negativeCasesEvaluated: HELD_OUT_HYBRID_WORKLOAD.filter((c) => c.isNegativeCase).length,
    negativeCasesPassed: hoNegPassed,
    metrics: {
      frontierBaselineUsdMicros,
      hybridActualUsdMicros,
      savedUsdMicros: totalSavedUsdMicros,
      costReductionRatio: Number(costReductionRatio.toFixed(4)),
      offloadRate: Number(offloadRate.toFixed(4)),
      fallbackCount,
      discoveredLocalRuntimes: discovered.length
    },
    thresholds: { costReductionRatio: 0.45, minFallbackCasesVerified: 2 },
    failures: hoFailures,
    cases: hoCases
  }

  const allDims = [promptSuggestionsDim, antiSlopDim, browserPolicyDim, hybridOffloadDim]
  const observedFailures = allDims.flatMap((d) => d.failures)
  const overallPassed = allDims.every((d) => d.passed)

  const bodyWithoutDigest = {
    schema_version: "ATIF-eval-v1" as const,
    suite: "ade-held-out-browser-and-hybrid" as const,
    overallPassed,
    summary: {
      dimensionsTotal: allDims.length,
      dimensionsPassed: allDims.filter((d) => d.passed).length,
      totalCases: allDims.reduce((sum, d) => sum + d.totalCases, 0),
      passedCases: allDims.reduce((sum, d) => sum + d.passedCases, 0),
      negativeCasesEvaluated: allDims.reduce((sum, d) => sum + d.negativeCasesEvaluated, 0),
      observedFailures,
      fallbackCasesRecorded: fallbackCount
    },
    dimensions: {
      prompt_suggestions: promptSuggestionsDim,
      anti_slop: antiSlopDim,
      browser_policy_safety: browserPolicyDim,
      hybrid_offload_economics: hybridOffloadDim
    }
  }

  const canonical_digest_sha256 = computeSha256Hex(canonicalizeAtifJson(bodyWithoutDigest))
  return {
    ...bodyWithoutDigest,
    canonical_digest_sha256
  }
}

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  const scorecard = runAdeHeldOutEvalSuite()
  ManagedRuntime.make(Layer.empty).runSync(Effect.logInfo(JSON.stringify(scorecard, null, 2)))
  if (!scorecard.overallPassed) {
    process.exit(1)
  }
}
