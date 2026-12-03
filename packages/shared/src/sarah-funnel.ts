import { Schema } from "effect"
import { PQC_BREAKAGE_TRAPS, type PqcBreakageTrapId } from "./sarah-pqc.ts"

/**
 * Shared schemas, deterministic 5-surface Quantum Exposure Scorecard engine,
 * OpenAgents Quantum Hardening & Platform service catalog, and rule-bound USD
 * deal engine (`openagents.sarah.quantum_funnel.v1` / `sarah.deal_rules.v2`).
 *
 * UI Law (`AGENTS.md` 2026-11-27): All v1 pricing, quotes, and checkout links
 * are strictly USD (`currency: "USD"`).
 */

export const SARAH_SELF_CLOSE_CEILING_USD = 10_000

export const SarahSurfaceSeverity = Schema.Literals([
  "unknown",
  "safe",
  "watch",
  "action_needed",
  "urgent"
])
export type SarahSurfaceSeverity = typeof SarahSurfaceSeverity.Type

export const SarahOverallExposureTier = Schema.Literals([
  "insufficient_info",
  "low",
  "moderate",
  "elevated",
  "high_hndl"
])
export type SarahOverallExposureTier = typeof SarahOverallExposureTier.Type

export const SarahTlsPosture = Schema.Literals([
  "unknown",
  "pq_hybrid_verified",
  "classical_only",
  "mixed"
])
export type SarahTlsPosture = typeof SarahTlsPosture.Type

export const ExposureProfile = Schema.Struct({
  industry: Schema.NullOr(Schema.String),
  dataRetentionYears: Schema.NullOr(Schema.Number),
  cloudAndEdge: Schema.Array(Schema.String),
  tlsPosture: SarahTlsPosture,
  authAndTokens: Schema.Array(Schema.String),
  databasesAndSchemas: Schema.Array(Schema.String),
  languagesAndRuntimes: Schema.Array(Schema.String),
  signedArtifacts: Schema.Array(Schema.String),
  atRestAndCustody: Schema.Array(Schema.String),
  complianceRegimes: Schema.Array(Schema.String),
  notes: Schema.NullOr(Schema.String)
})
export type ExposureProfile = typeof ExposureProfile.Type

export const INITIAL_EXPOSURE_PROFILE: ExposureProfile = {
  industry: null,
  dataRetentionYears: null,
  cloudAndEdge: [],
  tlsPosture: "unknown",
  authAndTokens: [],
  databasesAndSchemas: [],
  languagesAndRuntimes: [],
  signedArtifacts: [],
  atRestAndCustody: [],
  complianceRegimes: [],
  notes: null
}

export const TlsProbeReceipt = Schema.Struct({
  domain: Schema.String,
  checkedAtIso: Schema.String,
  reachable: Schema.Boolean,
  tlsVersion: Schema.NullOr(Schema.String),
  cipherSuite: Schema.NullOr(Schema.String),
  negotiatedGroup: Schema.NullOr(Schema.String),
  pqReady: Schema.Boolean,
  latencyMs: Schema.Number,
  summary: Schema.String,
  error: Schema.NullOr(Schema.String)
})
export type TlsProbeReceipt = typeof TlsProbeReceipt.Type

export const ExposureSurfaceId = Schema.Literals([
  "transit_hndl",
  "auth_tokens",
  "signatures_supply_chain",
  "schema_agility",
  "at_rest_and_boundaries"
])
export type ExposureSurfaceId = typeof ExposureSurfaceId.Type

export const ExposureSurfaceAssessment = Schema.Struct({
  id: ExposureSurfaceId,
  title: Schema.String,
  severity: SarahSurfaceSeverity,
  summary: Schema.String,
  alreadySafe: Schema.NullOr(Schema.String),
  breakageTrapIds: Schema.Array(Schema.String),
  recommendedAction: Schema.String
})
export type ExposureSurfaceAssessment = typeof ExposureSurfaceAssessment.Type

export const SarahOfferId = Schema.Literals([
  "pqc-oss-self-serve",
  "pqc-readiness-cbom",
  "pqc-hybrid-quick-win",
  "pqc-hybrid-multi-service",
  "pqc-full-migration",
  "oa-platform-credits",
  "oa-agent-quick-win",
  "oa-fleet-sprint-starter",
  "oa-fleet-sprint-full",
  "oa-autopilot-retainer"
])
export type SarahOfferId = typeof SarahOfferId.Type

export const QuantumExposureScorecard = Schema.Struct({
  overallTier: SarahOverallExposureTier,
  completenessPct: Schema.Number,
  headline: Schema.String,
  calibratedTakeaway: Schema.String,
  surfaces: Schema.Array(ExposureSurfaceAssessment),
  triggeredBreakageTraps: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      number: Schema.Number,
      title: Schema.String,
      remediation: Schema.String
    })
  ),
  recommendedOfferId: SarahOfferId
})
export type QuantumExposureScorecard = typeof QuantumExposureScorecard.Type

export const SarahServiceOffer = Schema.Struct({
  id: SarahOfferId,
  category: Schema.Literals(["quantum_hardening", "openagents_platform"]),
  title: Schema.String,
  priceUsd: Schema.NullOr(Schema.Number),
  priceDisplayUsd: Schema.String,
  turnaround: Schema.String,
  selfCloseable: Schema.Boolean,
  summary: Schema.String,
  deliverables: Schema.Array(Schema.String),
  idealFor: Schema.String
})
export type SarahServiceOffer = typeof SarahServiceOffer.Type

export const SARAH_SERVICE_CATALOG: ReadonlyArray<SarahServiceOffer> = [
  {
    id: "pqc-oss-self-serve",
    category: "quantum_hardening",
    title: "OpenAgents PQC Open-Source Kit",
    priceUsd: 0,
    priceDisplayUsd: "$0",
    turnaround: "Immediate",
    selfCloseable: true,
    summary:
      "Free self-serve PQC 101 playbook, live tls-check.sh & repo-audit.sh scripts, CycloneDX 1.6 CBOM template, and Go/OpenSSL hybrid examples.",
    deliverables: [
      "Live voice Quantum Exposure Scorecard & downloadable Markdown brief",
      "Runnable tls-check.sh & repo-audit.sh CLI scanners (OpenAgentsInc/pqc)",
      "Starter CycloneDX 1.6 CBOM template & 6-trap breakage cheatsheet"
    ],
    idealFor: "Small engineering teams comfortable running a DIY TLS & CBOM sweep."
  },
  {
    id: "pqc-readiness-cbom",
    category: "quantum_hardening",
    title: "Tier 1: PQC Readiness Audit & CycloneDX 1.6 CBOM Sprint",
    priceUsd: 2_500,
    priceDisplayUsd: "$2,500",
    turnaround: "48–72 hours",
    selfCloseable: true,
    summary:
      "Agentic codebase + infrastructure cryptographic discovery paired with human cryptographic engineer review and an EO 14412-ready CycloneDX 1.6 CBOM.",
    deliverables: [
      "Full CycloneDX 1.6 Cryptographic Bill of Materials (CBOM) across repos & infra configs",
      "Live hybrid PQ TLS 1.3 sweep across every public/staging endpoint",
      "Pinpointed report of all 6 production breakage traps (4 KB JWT cookies, DB columns, middleboxes, wire structs)",
      "Sequenced PR-by-PR migration plan + 100% fee credit toward Tier 2/3 within 14 days"
    ],
    idealFor: "Teams needing board/compliance clarity, an EO 14412 CBOM, and an exact blast-radius map in 2–3 days."
  },
  {
    id: "pqc-hybrid-quick-win",
    category: "quantum_hardening",
    title: "Tier 2A: Hybrid PQ TLS & Edge Quick Win (Single Stack)",
    priceUsd: 5_000,
    priceDisplayUsd: "$5,000",
    turnaround: "3–4 business days",
    selfCloseable: true,
    summary:
      "End-to-end PRs enabling hybrid X25519MLKEM768 TLS 1.3 across your primary edge/API stack using vetted mainstream libraries, with live verification receipts.",
    deliverables: [
      "Hybrid X25519MLKEM768 TLS 1.3 rollout on primary ingress & service-to-service clients (OpenSSL 3.5+, AWS-LC, BoringSSL, Go 1.24+, Cloud LB/nginx)",
      "Automated tls-check --strict CI/pre-deploy regression gate",
      "Cookie/header & DB column sizing patches for immediate blockers",
      "Human-verified handshake & test receipts"
    ],
    idealFor: "SaaS and fintech teams wanting Harvest-Now-Decrypt-Later confidentiality closed this week."
  },
  {
    id: "pqc-hybrid-multi-service",
    category: "quantum_hardening",
    title: "Tier 2B: Multi-Service Hybrid PQ & Crypto-Agility Sprint",
    priceUsd: 10_000,
    priceDisplayUsd: "$10,000",
    turnaround: "5 business days",
    selfCloseable: true,
    summary:
      "Multi-repo hybrid X25519MLKEM768 transport lockdown plus versioned algorithm-tagged envelope refactoring and CycloneDX CBOM automation.",
    deliverables: [
      "Everything in Tier 1 CBOM Sprint + Tier 2A Hybrid TLS across multiple services",
      "Versioned, algorithm-tagged envelope refactor (Read Both -> Write Hybrid -> Enforce Policy)",
      "Cookie/JWT session & database schema widening PRs with zero-downtime migration scripts",
      "Differential ACVP/OpenSSL verification harness & signed delivery receipt"
    ],
    idealFor: "Multi-service production platforms locking down both HNDL transport and schema crypto-agility."
  },
  {
    id: "pqc-full-migration",
    category: "quantum_hardening",
    title: "Tier 3: Full-Stack PQC Signature, PKI & Fleet Migration",
    priceUsd: null,
    priceDisplayUsd: "$15,000–$50,000+",
    turnaround: "1–3 weeks",
    selfCloseable: false,
    summary:
      "Organization-wide dual/hybrid signing rollout (ML-DSA-65 + SLH-DSA root trust), release/container/updater signing, and FIPS 140-3 / FedRAMP / CNSA 2.0 alignment.",
    deliverables: [
      "Dual/hybrid Ed25519/ECDSA + ML-DSA-65 signing across auth, webhooks, containers, and auto-updaters",
      "Stateless hash-based SLH-DSA (FIPS 205) offline root & firmware trust anchoring",
      "KMS/HSM integration & FIPS 140-3 / EO 14412 / CNSA 2.0 compliance package",
      "Dedicated OpenAgents fleet + founder/principal cryptographic engineering supervision"
    ],
    idealFor: "Regulated enterprises, healthcare/defense vendors, custody platforms, and multi-team orgs."
  },
  {
    id: "oa-platform-credits",
    category: "openagents_platform",
    title: "OpenAgents Workspace & Cloud Sandboxes",
    priceUsd: 0,
    priceDisplayUsd: "Free + USD Compute Credits",
    turnaround: "Instant download / web sign-in",
    selfCloseable: true,
    summary:
      "Download OpenAgents Desktop (macOS, Windows, Linux), iOS, Android, or use Web with parallel cloud sandboxes, live Gemini 4 voice, and local Inkling 2 Mini.",
    deliverables: [
      "Free local & BYOK coding agent workspace across Desktop, Web, iOS, and Android",
      "Parallel Projects v2 cloud sandboxes & multi-repo coordinator",
      "Pay-as-you-go USD compute credits that never expire"
    ],
    idealFor: "Developers and teams wanting 10x agentic shipping velocity in their own workflow."
  },
  {
    id: "oa-agent-quick-win",
    category: "openagents_platform",
    title: "OpenAgents Scoped Quick Win",
    priceUsd: 3_500,
    priceDisplayUsd: "$3,500",
    turnaround: "2–4 business days",
    selfCloseable: true,
    summary:
      "One scoped software feature, security remediation, QA suite, or internal automation built by an OpenAgents fleet with human verification receipts.",
    deliverables: [
      "Production-ready PRs in your stack with full end-to-end test suite",
      "Human engineer code review & live verification receipt"
    ],
    idealFor: "Teams wanting to test OpenAgents' agent-fleet + human-verification delivery on a concrete bottleneck."
  },
  {
    id: "oa-fleet-sprint-starter",
    category: "openagents_platform",
    title: "Agentic Fleet Sprint (1-Week Starter)",
    priceUsd: 7_500,
    priceDisplayUsd: "$7,500",
    turnaround: "1 week",
    selfCloseable: true,
    summary:
      "A coordinated OpenAgents coding fleet plus human verification attacking a high-priority roadmap slice or migration in one week.",
    deliverables: [
      "Parallel multi-agent execution across your repositories",
      "Daily receipted PR drops & end-of-week verified release"
    ],
    idealFor: "Engineering orgs clearing a critical backlog or shipping a major product milestone fast."
  },
  {
    id: "oa-fleet-sprint-full",
    category: "openagents_platform",
    title: "Enterprise Agentic Fleet Program",
    priceUsd: null,
    priceDisplayUsd: "$15,000+/week",
    turnaround: "Multi-week program",
    selfCloseable: false,
    summary:
      "Dedicated high-concurrency OpenAgents fleet + founder/principal supervision for large-scale rewrites, security programs, or custom AI employees.",
    deliverables: [
      "Custom concurrency, private cloud/VPC sandbox isolation, and SLA terms",
      "Direct founder escalation & architecture partnership"
    ],
    idealFor: "Organizations scaling agentic software delivery across multiple teams."
  },
  {
    id: "oa-autopilot-retainer",
    category: "openagents_platform",
    title: "On Autopilot — Security & Engineering Retainer",
    priceUsd: 5_000,
    priceDisplayUsd: "$5,000/month",
    turnaround: "Ongoing monthly",
    selfCloseable: true,
    summary:
      "Standing AI employee + fleet capacity for continuous CBOM/TLS drift gating, security hardening, and rapid feature delivery.",
    deliverables: [
      "Continuous CycloneDX CBOM & hybrid PQ TLS drift monitoring",
      "Monthly scoped engineering & automation PR velocity with human verification"
    ],
    idealFor: "Teams wanting ongoing PQC posture assurance and agentic engineering throughput."
  }
]

export const SARAH_EMPLOYEE_CARD = {
  name: "Sarah",
  role: "AI Security & Sales Advisor · OpenAgents",
  selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
  canDo: [
    "Clearly disclosed AI advisor — never pretends to be human.",
    "Assesses your quantum exposure from casual stack descriptions (zero upfront forms).",
    "Probes any public https:// domain live for hybrid X25519MLKEM768 TLS 1.3 support.",
    "Quotes published USD pricing only and can self-close packages up to $10,000 USD.",
    "Escalates >$10,000 or custom enterprise engagements directly to our human founder."
  ],
  cannotDo: [
    "Never asks for private keys, credentials, or proprietary source code.",
    "Never improvises discounts, invents case studies, or uses fearmongering FUD.",
    "Never pitches unvalidated custom crypto for regulated customer production stacks."
  ]
} as const

function uniqueTrimmed(items: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of items) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

export function mergeExposureProfile(
  prev: ExposureProfile,
  patch: Partial<{
    readonly industry: string | null
    readonly dataRetentionYears: number | null
    readonly cloudAndEdge: ReadonlyArray<string>
    readonly tlsPosture: SarahTlsPosture
    readonly authAndTokens: ReadonlyArray<string>
    readonly databasesAndSchemas: ReadonlyArray<string>
    readonly languagesAndRuntimes: ReadonlyArray<string>
    readonly signedArtifacts: ReadonlyArray<string>
    readonly atRestAndCustody: ReadonlyArray<string>
    readonly complianceRegimes: ReadonlyArray<string>
    readonly notes: string | null
  }>
): ExposureProfile {
  return {
    industry:
      patch.industry !== undefined
        ? patch.industry && patch.industry.trim().length > 0
          ? patch.industry.trim()
          : null
        : prev.industry,
    dataRetentionYears:
      patch.dataRetentionYears !== undefined && patch.dataRetentionYears !== null
        ? Math.max(0, Math.min(100, Math.round(patch.dataRetentionYears)))
        : prev.dataRetentionYears,
    cloudAndEdge:
      patch.cloudAndEdge !== undefined
        ? uniqueTrimmed([...prev.cloudAndEdge, ...patch.cloudAndEdge])
        : prev.cloudAndEdge,
    tlsPosture: patch.tlsPosture ?? prev.tlsPosture,
    authAndTokens:
      patch.authAndTokens !== undefined
        ? uniqueTrimmed([...prev.authAndTokens, ...patch.authAndTokens])
        : prev.authAndTokens,
    databasesAndSchemas:
      patch.databasesAndSchemas !== undefined
        ? uniqueTrimmed([...prev.databasesAndSchemas, ...patch.databasesAndSchemas])
        : prev.databasesAndSchemas,
    languagesAndRuntimes:
      patch.languagesAndRuntimes !== undefined
        ? uniqueTrimmed([...prev.languagesAndRuntimes, ...patch.languagesAndRuntimes])
        : prev.languagesAndRuntimes,
    signedArtifacts:
      patch.signedArtifacts !== undefined
        ? uniqueTrimmed([...prev.signedArtifacts, ...patch.signedArtifacts])
        : prev.signedArtifacts,
    atRestAndCustody:
      patch.atRestAndCustody !== undefined
        ? uniqueTrimmed([...prev.atRestAndCustody, ...patch.atRestAndCustody])
        : prev.atRestAndCustody,
    complianceRegimes:
      patch.complianceRegimes !== undefined
        ? uniqueTrimmed([...prev.complianceRegimes, ...patch.complianceRegimes])
        : prev.complianceRegimes,
    notes:
      patch.notes !== undefined
        ? patch.notes && patch.notes.trim().length > 0
          ? patch.notes.trim()
          : null
        : prev.notes
  }
}

function joinedLower(items: ReadonlyArray<string>, extra?: string | null): string {
  return `${items.join(" ")} ${extra ?? ""}`.toLowerCase()
}

export function computeQuantumExposureScorecard(
  profile: ExposureProfile,
  probes: ReadonlyArray<TlsProbeReceipt> = []
): QuantumExposureScorecard {
  const populatedDimensions = [
    profile.industry !== null,
    profile.dataRetentionYears !== null,
    profile.cloudAndEdge.length > 0 || probes.length > 0,
    profile.authAndTokens.length > 0,
    profile.databasesAndSchemas.length > 0 || profile.languagesAndRuntimes.length > 0,
    profile.signedArtifacts.length > 0 || profile.complianceRegimes.length > 0 || profile.atRestAndCustody.length > 0
  ].filter(Boolean).length

  const completenessPct = Math.round((populatedDimensions / 6) * 100)
  const trapSet = new Set<PqcBreakageTrapId>()

  const industryText = (profile.industry ?? "").toLowerCase()
  const complianceText = joinedLower(profile.complianceRegimes)
  const highSensitivitySector =
    /health|hipaa|med|fin|bank|pay|insur|defen|gov|fedramp|cnsa|legal|custod|crypto|exchange/.test(
      `${industryText} ${complianceText}`
    )
  const longRetention =
    (profile.dataRetentionYears !== null && profile.dataRetentionYears >= 5) || highSensitivitySector

  // 1. Transit & HNDL Confidentiality
  const reachableProbes = probes.filter((p) => p.reachable)
  const anyClassicalProbe = reachableProbes.some((p) => !p.pqReady)
  const allProbesPqReady = reachableProbes.length > 0 && reachableProbes.every((p) => p.pqReady)
  const edgeText = joinedLower(profile.cloudAndEdge, profile.notes)

  let transitSeverity: SarahSurfaceSeverity = "unknown"
  let transitSummary =
    "Tell Sarah where your HTTPS/TLS traffic terminates (or ask her to probe your domain live) and how long captured data stays sensitive."
  if (allProbesPqReady && profile.tlsPosture !== "classical_only" && profile.tlsPosture !== "mixed") {
    transitSeverity = "safe"
    transitSummary = `Live probe confirmed hybrid PQ TLS (${reachableProbes.map((p) => `${p.domain}: ${p.negotiatedGroup}`).join(", ")}). Verify internal service-to-service and VPN hops match.`
  } else if (anyClassicalProbe || profile.tlsPosture === "classical_only") {
    transitSeverity = longRetention ? "urgent" : "action_needed"
    trapSet.add("tls_clienthello_middleboxes")
    const classicalDomains = reachableProbes.filter((p) => !p.pqReady).map((p) => p.domain)
    transitSummary =
      classicalDomains.length > 0
        ? `Live TLS check found classical-only key exchange on ${classicalDomains.join(", ")}. ${longRetention ? "Long-lived sensitive traffic is exposed to Harvest-Now-Decrypt-Later today." : "Enable hybrid X25519MLKEM768 to close HNDL exposure."}`
        : `Classical-only TLS/VPN key exchange reported${longRetention ? " on multi-year sensitive data — #1 Harvest-Now-Decrypt-Later priority" : ""}.`
  } else if (profile.cloudAndEdge.length > 0 || profile.tlsPosture === "mixed" || longRetention) {
    transitSeverity = longRetention ? "action_needed" : "watch"
    if (/alb|nginx|haproxy|envoy|vm|self-host|vpn|wireguard|ipsec|mtls/.test(edgeText)) {
      trapSet.add("tls_clienthello_middleboxes")
    }
    transitSummary = `Ingress stack (${profile.cloudAndEdge.join(", ") || "reported"}) needs strict X25519MLKEM768 verification across both public edge and internal east-west TLS hops.`
  }

  // 2. Auth, JWTs & Session State
  const authText = joinedLower(profile.authAndTokens, profile.notes)
  let authSeverity: SarahSurfaceSeverity = "unknown"
  let authSummary =
    "Share how sessions, API tokens, or SSO assertions are signed (e.g., RS256/ES256 JWT cookies, opaque cookies, SAML, WebAuthn, SSH)."
  if (profile.authAndTokens.length > 0) {
    const usesJwtCookie = /jwt|rs256|es256|eddsa|cookie|header|bearer|oidc|saml/.test(authText)
    const usesOpaqueOrHmacOnly =
      /opaque|hmac|hs256/.test(authText) && !/rs256|es256|eddsa|saml|webauthn|ssh|p-256|ecdsa|rsa/.test(authText)
    if (usesOpaqueOrHmacOnly) {
      authSeverity = "safe"
      authSummary =
        "Symmetric HMAC / server-side opaque session tokens are not vulnerable to Shor's algorithm and avoid 4 KB cookie bloat."
    } else if (usesJwtCookie) {
      authSeverity = "action_needed"
      trapSet.add("cookie_and_header_overflow")
      authSummary =
        "Classical RSA/ECDSA JWTs or SAML assertions detected. Swapping directly to ML-DSA-65 (~4.4 KB Base64URL) overflows 4,096 B browser cookies and 8 KB proxy headers."
    } else {
      authSeverity = "watch"
      authSummary = `Public-key auth (${profile.authAndTokens.join(", ")}) should transition to dual/hybrid P-256/Ed25519 + ML-DSA-65 envelopes.`
    }
  }

  // 3. Software Supply Chain, PKI & Long-Lived Signatures
  const sigText = joinedLower(profile.signedArtifacts, complianceText)
  let sigSeverity: SarahSurfaceSeverity = "unknown"
  let sigSummary =
    "Mention if you ship auto-updating desktop/mobile apps, signed containers, firmware, webhooks, or long-lived PKI roots."
  if (profile.signedArtifacts.length > 0 || /fedramp|cnsa|eo 14412|fips/.test(complianceText)) {
    const longLivedRootOrUpdater = /updater|desktop|electron|firmware|iot|root|ca|container|oci|binary|dmg|exe|apk|ios/.test(
      sigText
    )
    sigSeverity = longLivedRootOrUpdater ? "action_needed" : "watch"
    if (/tls cert|x\.509|m-tls|mtls/.test(sigText)) {
      trapSet.add("tls_cert_chain_bloat")
    }
    sigSummary = longLivedRootOrUpdater
      ? `Long-lived trust anchors (${profile.signedArtifacts.join(", ") || "regulated artifacts"}) need 3-stage hybrid Ed25519 + ML-DSA-65 verification and SLH-DSA root anchoring before classical keys age out.`
      : `Signed artifacts (${profile.signedArtifacts.join(", ") || "compliance scope"}) should be inventoried in your CycloneDX CBOM for staged ML-DSA-65 rollout.`
  }

  // 4. Schema, Buffers & Crypto Agility
  const schemaText = joinedLower(
    [...profile.databasesAndSchemas, ...profile.languagesAndRuntimes],
    profile.notes
  )
  let schemaSeverity: SarahSurfaceSeverity = "unknown"
  let schemaSummary =
    "Mention your primary languages, databases, or wire formats (Go, TS, Rust, Postgres, Protobuf, QUIC/UDP) to spot fixed-size buffer traps."
  if (profile.databasesAndSchemas.length > 0 || profile.languagesAndRuntimes.length > 0) {
    const hasDbColumnTrap = /varchar|char\(|postgres|mysql|sqlite|sql|bytea|column/.test(schemaText)
    const hasFixedStructTrap = /rust|c\b|c\+\+|go\b|protobuf|grpc|flatbuffers|fixed|\[32\]|\[64\]|binary/.test(
      schemaText
    )
    const hasUdpTrap = /quic|udp|dnssec|webrtc|wireguard/.test(schemaText)
    if (hasDbColumnTrap) trapSet.add("db_column_truncation")
    if (hasFixedStructTrap) trapSet.add("fixed_length_wire_structs")
    if (hasUdpTrap) trapSet.add("udp_quic_dnssec_mtu")
    schemaSeverity = hasDbColumnTrap || hasFixedStructTrap || hasUdpTrap ? "action_needed" : "watch"
    schemaSummary =
      "Audit database key/signature column widths and replace unversioned key/signature fields with algorithm-tagged envelopes using vetted libraries (OpenSSL 3.5+, AWS-LC, BoringSSL, Go 1.24+ crypto/mlkem)."
  }

  // 5. At-Rest Encryption & Protocol-Pinned Boundaries
  const restText = joinedLower(profile.atRestAndCustody, profile.notes)
  let restSeverity: SarahSurfaceSeverity = "unknown"
  let restSummary =
    "Symmetric disk/DB encryption (AES-256, XChaCha20) is already quantum-safe; mention KMS key-wrapping or any Bitcoin/Nostr/blockchain custody."
  let restSafeNote: string | null =
    "AES-256-GCM, XChaCha20-Poly1305, SHA-256/SHA-3, and Argon2/scrypt are already quantum-safe."
  if (profile.atRestAndCustody.length > 0) {
    if (/taproot|bc1p|p2pk\b|reuse|secp256k1|bitcoin|btc|nostr|nip-44|wallet|custod|mpc/.test(restText)) {
      restSeverity = /taproot|bc1p|p2pk\b|reuse/.test(restText) ? "action_needed" : "watch"
      restSummary =
        "Protocol-pinned secp256k1 detected: avoid address reuse and exposed-pubkey outputs (Taproot bc1p / P2PK), wrap off-chain custody/NIP-17/API channels in hybrid X25519+ML-KEM-768 envelopes, and tag L1 boundaries in your CBOM."
    } else {
      restSeverity = "safe"
      restSummary =
        "Reported symmetric at-rest encryption and hashing meet post-quantum bit-security thresholds; only verify KMS asymmetric key-wrapping envelopes."
    }
  }

  const surfaces: ReadonlyArray<ExposureSurfaceAssessment> = [
    {
      id: "transit_hndl",
      title: "1. Data-in-Transit & HNDL Confidentiality",
      severity: transitSeverity,
      summary: transitSummary,
      alreadySafe: allProbesPqReady ? "Negotiates hybrid TLS 1.3 key exchange." : null,
      breakageTrapIds: transitSeverity === "urgent" || transitSeverity === "action_needed" ? ["tls_clienthello_middleboxes"] : [],
      recommendedAction:
        "Enable hybrid X25519MLKEM768 across all public and internal TLS 1.3 endpoints and gate deploys with tls-check.sh --strict."
    },
    {
      id: "auth_tokens",
      title: "2. Auth, JWT Cookies & Session State",
      severity: authSeverity,
      summary: authSummary,
      alreadySafe: authSeverity === "safe" ? "Symmetric/opaque session tokens avoid Shor's algorithm & 4 KB bloat." : null,
      breakageTrapIds: trapSet.has("cookie_and_header_overflow") ? ["cookie_and_header_overflow"] : [],
      recommendedAction:
        "Keep browser cookies opaque/HMAC and move federated/device public-key proofs to header-budgeted hybrid P-256/Ed25519 + ML-DSA-65."
    },
    {
      id: "signatures_supply_chain",
      title: "3. Code Signing, PKI & Supply Chain",
      severity: sigSeverity,
      summary: sigSummary,
      alreadySafe: null,
      breakageTrapIds: trapSet.has("tls_cert_chain_bloat") ? ["tls_cert_chain_bloat"] : [],
      recommendedAction:
        "Inventory all signing keys in a CycloneDX 1.6 CBOM; stage dual ML-DSA-65 signing for artifacts and SLH-DSA for long-lived root anchors."
    },
    {
      id: "schema_agility",
      title: "4. Database Schemas & Wire Crypto Agility",
      severity: schemaSeverity,
      summary: schemaSummary,
      alreadySafe: null,
      breakageTrapIds: (["db_column_truncation", "fixed_length_wire_structs", "udp_quic_dnssec_mtu"] as const).filter((id) =>
        trapSet.has(id)
      ),
      recommendedAction:
        "Widen DB columns (>=8 KB), remove fixed [32]u8/[64]u8 assumptions, and adopt versioned algorithm-tagged envelopes on vetted FIPS-track libraries."
    },
    {
      id: "at_rest_and_boundaries",
      title: "5. At-Rest Encryption & Protocol Boundaries",
      severity: restSeverity,
      summary: restSummary,
      alreadySafe: restSafeNote,
      breakageTrapIds: [],
      recommendedAction:
        "Keep AES-256 / XChaCha20-Poly1305 at rest, wrap asymmetric envelope KEKs with ML-KEM-768, and tag external L1 secp256k1 boundaries in your CBOM."
    }
  ]

  const urgentCount = surfaces.filter((s) => s.severity === "urgent").length
  const actionCount = surfaces.filter((s) => s.severity === "action_needed").length
  const watchCount = surfaces.filter((s) => s.severity === "watch").length

  let overallTier: SarahOverallExposureTier = "insufficient_info"
  if (populatedDimensions === 0 && probes.length === 0) {
    overallTier = "insufficient_info"
  } else if (urgentCount > 0) {
    overallTier = "high_hndl"
  } else if (actionCount >= 2) {
    overallTier = "elevated"
  } else if (actionCount === 1 || watchCount >= 1) {
    overallTier = "moderate"
  } else {
    overallTier = "low"
  }

  const triggeredBreakageTraps = PQC_BREAKAGE_TRAPS.filter((t) => trapSet.has(t.id)).map((t) => ({
    id: t.id,
    number: t.number,
    title: t.title,
    remediation: t.remediation
  }))

  let recommendedOfferId: SarahOfferId = "pqc-readiness-cbom"
  if (overallTier === "insufficient_info") {
    recommendedOfferId = "pqc-readiness-cbom"
  } else if (
    /fedramp|cnsa|fips 140|defense|gov/.test(complianceText) ||
    (urgentCount > 0 && profile.signedArtifacts.length >= 2)
  ) {
    recommendedOfferId = "pqc-full-migration"
  } else if (overallTier === "high_hndl" || actionCount >= 2) {
    recommendedOfferId =
      profile.cloudAndEdge.length > 1 || trapSet.has("fixed_length_wire_structs")
        ? "pqc-hybrid-multi-service"
        : "pqc-hybrid-quick-win"
  } else if (overallTier === "moderate") {
    recommendedOfferId = "pqc-readiness-cbom"
  } else {
    recommendedOfferId = "pqc-oss-self-serve"
  }

  const headlineByTier: Record<SarahOverallExposureTier, string> = {
    insufficient_info: "Share a few stack details (or probe a domain) to score your PQC exposure",
    low: "Low Immediate Exposure — Verify Internal Hops & Lock Your CBOM",
    moderate: "Moderate Exposure — Classical Public-Key Footprints Need Inventory & Hybrid TLS",
    elevated: "Elevated Migration Risk — Classical TLS/Auth + Schema Size Traps Detected",
    high_hndl: "High HNDL Priority — Long-Lived Sensitive Data Over Unverified/Classical Key Exchange"
  }

  return {
    overallTier,
    completenessPct,
    headline: headlineByTier[overallTier],
    calibratedTakeaway:
      "Classical RSA/ECC is not broken tonight — don't panic or overpay for multi-year FUD audits. Prioritize hybrid X25519MLKEM768 for confidentiality first, generate an EO 14412 CycloneDX CBOM, and clear 4 KB cookie / DB column traps before rotating signatures.",
    surfaces,
    triggeredBreakageTraps,
    recommendedOfferId
  }
}

export const DealEvaluationInput = Schema.Struct({
  offerId: SarahOfferId,
  bundleOfferIds: Schema.optional(Schema.Array(SarahOfferId)),
  applyAuditCredit14d: Schema.optional(Schema.Boolean),
  customScopeRequested: Schema.optional(Schema.Boolean),
  notes: Schema.optional(Schema.String)
})
export type DealEvaluationInput = typeof DealEvaluationInput.Type

export const DealEvaluationResult = Schema.Struct({
  status: Schema.Literals(["approved", "free_self_serve", "escalate"]),
  currency: Schema.Literal("USD"),
  offerId: SarahOfferId,
  offerTitle: Schema.String,
  listAmountUsd: Schema.NullOr(Schema.Number),
  discountUsd: Schema.Number,
  amountUsd: Schema.NullOr(Schema.Number),
  selfCloseCeilingUsd: Schema.Number,
  quoteRef: Schema.String,
  ruleRefs: Schema.Array(Schema.String),
  summary: Schema.String,
  escalationReason: Schema.NullOr(Schema.String)
})
export type DealEvaluationResult = typeof DealEvaluationResult.Type

function deterministicQuoteHash(seed: string): string {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, "0")
}

export function evaluateSarahDealRules(input: DealEvaluationInput): DealEvaluationResult {
  const primary = SARAH_SERVICE_CATALOG.find((o) => o.id === input.offerId)
  if (!primary) {
    return {
      status: "escalate",
      currency: "USD",
      offerId: input.offerId,
      offerTitle: input.offerId,
      listAmountUsd: null,
      discountUsd: 0,
      amountUsd: null,
      selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
      quoteRef: `quote_esc_${deterministicQuoteHash(input.offerId)}`,
      ruleRefs: ["rule.unknown_offer_escalate.v2"],
      summary: "Unrecognized catalog offer — requires human founder quote.",
      escalationReason: "Offer is not in the published self-serve catalog."
    }
  }

  const allIds: ReadonlyArray<SarahOfferId> = Array.from(
    new Set<SarahOfferId>([primary.id, ...(input.bundleOfferIds ?? [])])
  )
  const selectedOffers = allIds
    .map((id) => SARAH_SERVICE_CATALOG.find((o) => o.id === id))
    .filter((o): o is SarahServiceOffer => o !== undefined)

  const ruleRefs: Array<string> = [`catalog.${primary.id}.v2`]

  if (input.customScopeRequested) {
    return {
      status: "escalate",
      currency: "USD",
      offerId: primary.id,
      offerTitle: primary.title,
      listAmountUsd: primary.priceUsd,
      discountUsd: 0,
      amountUsd: null,
      selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
      quoteRef: `quote_esc_${deterministicQuoteHash(`${primary.id}:custom`)}`,
      ruleRefs: [...ruleRefs, "rule.custom_terms_escalate.v2"],
      summary: `${primary.title} with custom terms or SLA Commitments requires founder approval.`,
      escalationReason: "Custom legal, SLA, or bespoke scope requested."
    }
  }

  if (selectedOffers.some((o) => !o.selfCloseable || o.priceUsd === null)) {
    return {
      status: "escalate",
      currency: "USD",
      offerId: primary.id,
      offerTitle: selectedOffers.map((o) => o.title).join(" + "),
      listAmountUsd: null,
      discountUsd: 0,
      amountUsd: null,
      selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
      quoteRef: `quote_esc_${deterministicQuoteHash(allIds.join("+"))}`,
      ruleRefs: [...ruleRefs, "rule.enterprise_above_ceiling.v2"],
      summary: `${primary.title} (${primary.priceDisplayUsd}) exceeds Sarah's $${SARAH_SELF_CLOSE_CEILING_USD.toLocaleString("en-US")} USD self-close ceiling — escalate to founder (Chris).`,
      escalationReason: `Package exceeds $${SARAH_SELF_CLOSE_CEILING_USD.toLocaleString("en-US")} USD self-close authority.`
    }
  }

  const listAmountUsd = selectedOffers.reduce((sum, o) => sum + (o.priceUsd ?? 0), 0)
  if (listAmountUsd === 0) {
    return {
      status: "free_self_serve",
      currency: "USD",
      offerId: primary.id,
      offerTitle: primary.title,
      listAmountUsd: 0,
      discountUsd: 0,
      amountUsd: 0,
      selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
      quoteRef: `quote_free_${deterministicQuoteHash(primary.id)}`,
      ruleRefs: [...ruleRefs, "rule.free_oss_tier.v2"],
      summary: `${primary.title} is free ($0 USD) and available immediately.`,
      escalationReason: null
    }
  }

  let discountUsd = 0
  if (
    input.applyAuditCredit14d &&
    (allIds.includes("pqc-hybrid-multi-service") || allIds.includes("oa-fleet-sprint-starter")) &&
    !allIds.includes("pqc-readiness-cbom")
  ) {
    discountUsd += 2_500
    ruleRefs.push("rule.audit_credit_14d.v2")
  }

  const paidBundleCount = selectedOffers.filter((o) => (o.priceUsd ?? 0) > 0).length
  if (paidBundleCount >= 3) {
    const bundleDiscount = Math.round((listAmountUsd - discountUsd) * 0.15)
    discountUsd += bundleDiscount
    ruleRefs.push("rule.three_module_bundle_15pct.v2")
  }

  const amountUsd = Math.max(0, listAmountUsd - discountUsd)
  if (amountUsd > SARAH_SELF_CLOSE_CEILING_USD) {
    return {
      status: "escalate",
      currency: "USD",
      offerId: primary.id,
      offerTitle: selectedOffers.map((o) => o.title).join(" + "),
      listAmountUsd,
      discountUsd,
      amountUsd,
      selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
      quoteRef: `quote_esc_${deterministicQuoteHash(`${allIds.join("+")}:${amountUsd}`)}`,
      ruleRefs: [...ruleRefs, "rule.ceiling_10k_usd.v2"],
      summary: `Total $${amountUsd.toLocaleString("en-US")} USD exceeds Sarah's $${SARAH_SELF_CLOSE_CEILING_USD.toLocaleString("en-US")} USD authority ceiling — bring in Chris.`,
      escalationReason: `Quote total ($${amountUsd.toLocaleString("en-US")} USD) is above $${SARAH_SELF_CLOSE_CEILING_USD.toLocaleString("en-US")} USD ceiling.`
    }
  }

  const offerTitle = selectedOffers.map((o) => o.title).join(" + ")
  const quoteRef = `quote_usd_${amountUsd}_${deterministicQuoteHash(`${allIds.join("+")}:${ruleRefs.join(",")}`)}`
  return {
    status: "approved",
    currency: "USD",
    offerId: primary.id,
    offerTitle,
    listAmountUsd,
    discountUsd,
    amountUsd,
    selfCloseCeilingUsd: SARAH_SELF_CLOSE_CEILING_USD,
    quoteRef,
    ruleRefs,
    summary:
      discountUsd > 0
        ? `Approved ${offerTitle}: $${amountUsd.toLocaleString("en-US")} USD (list $${listAmountUsd.toLocaleString("en-US")} USD, policy credit -$${discountUsd.toLocaleString("en-US")} USD via ${ruleRefs.join(", ")}).`
        : `Approved ${offerTitle}: $${amountUsd.toLocaleString("en-US")} USD fixed (${primary.turnaround}).`,
    escalationReason: null
  }
}

export function renderQuantumExposureBriefMarkdown(options: {
  readonly generatedAtIso: string
  readonly company?: string | null | undefined
  readonly contactName?: string | null | undefined
  readonly profile: ExposureProfile
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly scorecard: QuantumExposureScorecard
  readonly quote?: DealEvaluationResult | null | undefined
}): string {
  const { generatedAtIso, company, contactName, profile, probes, scorecard, quote } = options
  const recommendedOffer =
    SARAH_SERVICE_CATALOG.find((o) => o.id === scorecard.recommendedOfferId) ?? SARAH_SERVICE_CATALOG[1]!

  const lines: Array<string> = [
    `# Quantum Cryptographic Exposure & Hardening Brief`,
    ``,
    `- **Prepared by:** Sarah (AI Security & Sales Advisor · OpenAgents)`,
    `- **Generated:** ${generatedAtIso}`,
    ...(company ? [`- **Organization:** ${company}`] : []),
    ...(contactName ? [`- **Prepared for:** ${contactName}`] : []),
    `- **Overall Exposure Tier:** \`${scorecard.overallTier.toUpperCase()}\` (${scorecard.completenessPct}% stack profile captured)`,
    ``,
    `> **Calibrated Assessment:** ${scorecard.calibratedTakeaway}`,
    ``,
    `## 1. Captured Stack Snapshot`,
    ``,
    `- **Sector / Industry:** ${profile.industry ?? "Not specified"}`,
    `- **Confidentiality Shelf-Life:** ${profile.dataRetentionYears !== null ? `${profile.dataRetentionYears} year(s)` : "Not specified"}`,
    `- **Cloud & Ingress:** ${profile.cloudAndEdge.length > 0 ? profile.cloudAndEdge.join(", ") : "Not specified"}`,
    `- **Auth & Session Tokens:** ${profile.authAndTokens.length > 0 ? profile.authAndTokens.join(", ") : "Not specified"}`,
    `- **Databases, Runtimes & Wire Formats:** ${[...profile.languagesAndRuntimes, ...profile.databasesAndSchemas].join(", ") || "Not specified"}`,
    `- **Signed Artifacts & Supply Chain:** ${profile.signedArtifacts.length > 0 ? profile.signedArtifacts.join(", ") : "Not specified"}`,
    `- **Compliance Regimes:** ${profile.complianceRegimes.length > 0 ? profile.complianceRegimes.join(", ") : "None specified"}`,
    ``
  ]

  if (probes.length > 0) {
    lines.push(`## 2. Live Hybrid Post-Quantum TLS 1.3 Probe Receipts`, ``)
    for (const p of probes) {
      lines.push(
        `- **\`${p.domain}\`** — ${p.pqReady ? "PQ-READY" : p.reachable ? "CLASSICAL-ONLY" : "UNREACHABLE"} (${p.negotiatedGroup ?? p.error ?? "unknown group"}, ${p.tlsVersion ?? "no TLS"}, ${p.latencyMs} ms)`
      )
    }
    lines.push(``)
  }

  lines.push(`## ${probes.length > 0 ? "3" : "2"}. Five-Surface Exposure Matrix`, ``)
  for (const s of scorecard.surfaces) {
    lines.push(
      `### ${s.title} — \`${s.severity.toUpperCase()}\``,
      `- **Finding:** ${s.summary}`,
      ...(s.alreadySafe ? [`- **Already Safe:** ${s.alreadySafe}`] : []),
      `- **Next Action:** ${s.recommendedAction}`,
      ``
    )
  }

  if (scorecard.triggeredBreakageTraps.length > 0) {
    lines.push(`## Production Breakage Traps to Clear Before Cutover`, ``)
    for (const t of scorecard.triggeredBreakageTraps) {
      lines.push(`- **Trap #${t.number} (${t.title}):** ${t.remediation}`)
    }
    lines.push(``)
  }

  lines.push(
    `## Recommended Next Step: ${recommendedOffer.title} (${recommendedOffer.priceDisplayUsd})`,
    ``,
    `${recommendedOffer.summary}`,
    ``,
    ...recommendedOffer.deliverables.map((d) => `- ${d}`),
    ``
  )

  if (quote) {
    lines.push(
      `### Deterministic Quote (\`${quote.quoteRef}\`)`,
      `- **Status:** \`${quote.status}\``,
      `- **Summary:** ${quote.summary}`,
      `- **Policy Rules:** ${quote.ruleRefs.join(", ")}`,
      ``
    )
  }

  lines.push(
    `---`,
    `*Open-source PQC tools, CycloneDX templates & NIST ACVP vectors: https://github.com/OpenAgentsInc/pqc — Interactive advisor: https://openagents.com/sarah*`
  )

  return lines.join("\n")
}
