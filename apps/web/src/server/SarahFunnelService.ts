import crypto from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  INITIAL_EXPOSURE_PROFILE,
  SARAH_SERVICE_CATALOG,
  SarahOfferId,
  computeQuantumExposureScorecard,
  evaluateSarahDealRules,
  mergeExposureProfile,
  renderQuantumExposureBriefMarkdown,
  type DealEvaluationResult,
  type ExposureProfile,
  type QuantumExposureScorecard,
  type SarahTlsPosture,
  type TlsProbeReceipt
} from "@openagentsinc/shared/sarah-funnel.ts"
import { PQC_KNOWLEDGE_FACTS, lookupPqcKnowledge } from "@openagentsinc/shared/sarah-pqc.ts"
import { ConvexAdminClient, resolveConvexAdminEnv } from "./ConvexAdminClient.ts"
import { SarahHostedBroker } from "./hosted/HostedSeams.ts"
import {
  isValidRiffWav,
  MAX_SARAH_AUDIO_WAV_BYTES,
  SarahArchiveAndSyncHelper,
  scanGitHubRepositoryForPqc,
  type SarahAudioRecordingMeta,
  type SarahRepoAuditReceipt,
  type SyncedWorkspaceMessage
} from "./SarahRepoAndArchive.ts"
import {
  buildPqProbeClientHello,
  isPublicUnicastIp,
  normalizeAndValidateProbeDomain,
  probePublicDomainPqTls,
  type DnsAddressRecord,
  type ProbeDomainOptions
} from "./SarahTlsProbe.ts"
import { SessionEventStore } from "./SessionEventStore.ts"

export {
  buildPqProbeClientHello,
  isPublicUnicastIp,
  normalizeAndValidateProbeDomain,
  probePublicDomainPqTls,
  type DnsAddressRecord,
  type ProbeDomainOptions
}

export const SARAH_PROSPECT_COOKIE_NAME = "oa_sarah_prospect"
const MAX_STORED_SESSIONS = 1_000
const TLS_CACHE_TTL_MS = 5 * 60_000

export interface SarahLeadInfo {
  readonly name: string | null
  readonly email: string | null
  readonly company: string | null
  readonly role: string | null
  readonly notes: string | null
}

export interface SarahSessionState {
  readonly prospectRef: string
  readonly sessionToken: string
  readonly createdAtIso: string
  readonly updatedAtIso: string
  profile: ExposureProfile
  probes: Array<TlsProbeReceipt>
  lead: SarahLeadInfo
  lastQuote: DealEvaluationResult | null
  paymentUrl: string | null
  paymentMode: "live" | "dry_run" | null
  escalated: boolean
  transcripts: Array<{ readonly role: "user" | "assistant"; readonly text: string; readonly atIso: string }>
  audioRecordings: Array<SarahAudioRecordingMeta>
  repoAudit: SarahRepoAuditReceipt | null
  linkedAccountId: string | null
  linkedConversationId: string | null
  workspaceMessages: Array<SyncedWorkspaceMessage>
  moments: Array<{ readonly kind: string; readonly detail: string; readonly atIso: string }>
}

export interface SarahPublicSnapshot {
  readonly sessionToken: string
  readonly voiceConfigured: boolean
  readonly profile: ExposureProfile
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly scorecard: QuantumExposureScorecard
  readonly lead: SarahLeadInfo
  readonly activeQuote: DealEvaluationResult | null
  readonly paymentUrl: string | null
  readonly paymentMode: "live" | "dry_run" | null
  readonly escalated: boolean
  readonly transcripts: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string; readonly atIso: string }>
  readonly textTurnCount: number
  readonly audioRecordingCount: number
  readonly audioRecordings: ReadonlyArray<SarahAudioRecordingMeta>
  readonly repoAudit: SarahRepoAuditReceipt | null
  readonly linkedAccountId: string | null
  readonly linkedConversationId: string | null
  readonly workspaceMessages: ReadonlyArray<SyncedWorkspaceMessage>
}

function extractHeuristicStackPatch(text: string): {
  readonly patch: Partial<{
    industry: string | null
    dataRetentionYears: number | null
    cloudAndEdge: ReadonlyArray<string>
    authAndTokens: ReadonlyArray<string>
    databasesAndSchemas: ReadonlyArray<string>
    languagesAndRuntimes: ReadonlyArray<string>
    signedArtifacts: ReadonlyArray<string>
    atRestAndCustody: ReadonlyArray<string>
    complianceRegimes: ReadonlyArray<string>
  }>
  readonly candidateDomain: string | null
} {
  const lower = text.toLowerCase()
  const cloudAndEdge: Array<string> = []
  const authAndTokens: Array<string> = []
  const databasesAndSchemas: Array<string> = []
  const languagesAndRuntimes: Array<string> = []
  const signedArtifacts: Array<string> = []
  const atRestAndCustody: Array<string> = []
  const complianceRegimes: Array<string> = []

  if (/\baws\b|\balb\b|cloudfront/.test(lower)) cloudAndEdge.push("AWS ALB / CloudFront")
  if (/\bcloudflare\b/.test(lower)) cloudAndEdge.push("Cloudflare")
  if (/\bgcp\b|cloud run|google cloud/.test(lower)) cloudAndEdge.push("GCP Cloud Load Balancing")
  if (/\bnginx\b/.test(lower)) cloudAndEdge.push("nginx")
  if (/\benvoy\b|\bistio\b|\bmtls\b/.test(lower)) cloudAndEdge.push("Envoy / mTLS")
  if (/\bwireguard\b|\bvpn\b|\bipsec\b/.test(lower)) cloudAndEdge.push("VPN / WireGuard")

  if (/\bjwt\b|\brs256\b|\bes256\b/.test(lower)) {
    authAndTokens.push(/\bcookie/.test(lower) ? "RS256/ES256 JWT in cookies" : "RS256/ES256 JWT")
  } else if (/\bcookie/.test(lower) && /\bopaque\b|\bsession\b/.test(lower)) {
    authAndTokens.push("Opaque session cookie")
  }
  if (/\bsaml\b|\bokta\b|\bworkos\b|\boidc\b/.test(lower)) authAndTokens.push("OIDC / SAML SSO")
  if (/\bwebauthn\b|\bpasskey/.test(lower)) authAndTokens.push("WebAuthn P-256")
  if (/\bssh\b/.test(lower)) authAndTokens.push("SSH Ed25519/RSA")

  if (/\bpostgres\b|\bpostgresql\b|\bsql\b|\bmysql\b/.test(lower)) {
    databasesAndSchemas.push(/\bvarchar/.test(lower) ? "Postgres VARCHAR key columns" : "SQL / Postgres")
  }
  if (/\bprotobuf\b|\bgrpc\b/.test(lower)) databasesAndSchemas.push("Protobuf / gRPC")
  if (/\bquic\b|\budp\b|\bdnssec\b/.test(lower)) databasesAndSchemas.push("QUIC / UDP")

  if (/\bgo\b|\bgolang\b/.test(lower)) languagesAndRuntimes.push("Go")
  if (/\brust\b/.test(lower)) languagesAndRuntimes.push("Rust")
  if (/\btypescript\b|\bnode\b|\bjavascript\b/.test(lower)) languagesAndRuntimes.push("TypeScript / Node")
  if (/\bpython\b/.test(lower)) languagesAndRuntimes.push("Python")
  if (/\bjava\b|\bkotlin\b/.test(lower)) languagesAndRuntimes.push("Java / JVM")

  if (/\belectron\b|\bdesktop\b|\bauto-?updat|\bdmg\b|\bexe\b/.test(lower)) {
    signedArtifacts.push("Desktop auto-updater")
  }
  if (/\bdocker\b|\bcontainer|\boci\b/.test(lower)) signedArtifacts.push("Container images")
  if (/\bfirmware\b|\biot\b/.test(lower)) signedArtifacts.push("Embedded firmware")
  if (/\bwebhook/.test(lower)) signedArtifacts.push("Signed webhooks")

  if (/\baes-?256\b/.test(lower)) atRestAndCustody.push("AES-256-GCM")
  if (/\bchacha20\b|\bxchacha20\b/.test(lower)) atRestAndCustody.push("XChaCha20-Poly1305")
  if (/\bbitcoin\b|\bbtc\b|\btaproot\b|\bbc1p|\bsecp256k1\b|\bmultisig\b/.test(lower)) {
    atRestAndCustody.push(/\btaproot\b|\bbc1p/.test(lower) ? "Bitcoin Taproot (secp256k1)" : "Bitcoin / secp256k1")
  }
  if (/\bnostr\b/.test(lower)) atRestAndCustody.push("Nostr relays")

  if (/\bhipaa\b/.test(lower)) complianceRegimes.push("HIPAA")
  if (/\bsoc\s?2\b/.test(lower)) complianceRegimes.push("SOC 2")
  if (/\bpci\b/.test(lower)) complianceRegimes.push("PCI-DSS")
  if (/\bfedramp\b/.test(lower)) complianceRegimes.push("FedRAMP")
  if (/\bfips\s?140/.test(lower)) complianceRegimes.push("FIPS 140-3")
  if (/\beo\s?14412\b/.test(lower)) complianceRegimes.push("EO 14412")
  if (/\bcnsa/.test(lower)) complianceRegimes.push("CNSA 2.0")

  let industry: string | undefined
  if (/\bhealth|\bmed|\bclinic|\bhipaa/.test(lower)) industry = "Healthcare"
  else if (/\bfintech|\bbank|\bpayment|\bfinanc/.test(lower)) industry = "Fintech"
  else if (/\bdefen|\bgov|\bfed/.test(lower)) industry = "Defense / Public Sector"
  else if (/\bcrypto|\bcustod|\bexchange|\bwallet/.test(lower)) industry = "Digital Asset Custody"
  else if (/\bsaas\b|\bb2b\b/.test(lower)) industry = "B2B SaaS"

  const yearsMatch = /(\d{1,2})\s*(?:\+\s*)?(?:years?|yrs?)/i.exec(text)
  const dataRetentionYears = yearsMatch ? Number(yearsMatch[1]) : undefined

  let tlsPosture: SarahTlsPosture | undefined
  if (/x25519mlkem768|ml-kem|pq[\s-]tls|hybrid[\s-]pq/.test(lower)) {
    tlsPosture = "pq_hybrid_verified"
  } else if (/classical[- ]only|classical tls|rsa tls|no pq/.test(lower)) {
    tlsPosture = "classical_only"
  }

  const probeIntent = /\b(check|probe|scan|test|verify)\b/.test(lower)
  const domainMatch = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})\b/i.exec(text)
  const candidateDomain =
    probeIntent && domainMatch && !/\.(js|ts|rs|go|md|json)$/i.test(domainMatch[1]!)
      ? domainMatch[1]!.toLowerCase()
      : null

  return {
    patch: {
      ...(industry ? { industry } : {}),
      ...(dataRetentionYears !== undefined ? { dataRetentionYears } : {}),
      ...(tlsPosture ? { tlsPosture } : {}),
      ...(cloudAndEdge.length > 0 ? { cloudAndEdge } : {}),
      ...(authAndTokens.length > 0 ? { authAndTokens } : {}),
      ...(databasesAndSchemas.length > 0 ? { databasesAndSchemas } : {}),
      ...(languagesAndRuntimes.length > 0 ? { languagesAndRuntimes } : {}),
      ...(signedArtifacts.length > 0 ? { signedArtifacts } : {}),
      ...(atRestAndCustody.length > 0 ? { atRestAndCustody } : {}),
      ...(complianceRegimes.length > 0 ? { complianceRegimes } : {})
    },
    candidateDomain
  }
}

function buildCalibratedDeterministicReply(options: {
  readonly isFirstAssistantTurn: boolean
  readonly message: string
  readonly scorecard: QuantumExposureScorecard
  readonly latestProbe: TlsProbeReceipt | null
}): string {
  const { isFirstAssistantTurn, message, scorecard, latestProbe } = options
  const intro = isFirstAssistantTurn ? "Hi — I'm Sarah, OpenAgents' AI security and sales advisor. " : ""
  const kbHits = lookupPqcKnowledge(message)
  const recOffer =
    SARAH_SERVICE_CATALOG.find((o) => o.id === scorecard.recommendedOfferId) ?? SARAH_SERVICE_CATALOG[1]!

  if (latestProbe) {
    return `${intro}${latestProbe.summary} I've updated your Exposure Scorecard on the right — how are you currently handling session tokens or API auth behind ${latestProbe.domain} (for example, RS256 JWTs in cookies vs. opaque sessions)?`
  }

  if (/\bprice|\bcost|\boffer|\bservice|\bsprint|\baudit|\bhire\b/i.test(message)) {
    return `${intro}For your profile, I recommend starting with ${recOffer.title} (${recOffer.priceDisplayUsd} USD, ${recOffer.turnaround}) — our agent fleet plus human cryptographic verification ships a full CycloneDX 1.6 CBOM and vetted-library PRs 10x–100x faster than legacy consultancies. We also run broader OpenAgents Quick Wins ($3,500 USD) and 1-Week Fleet Sprints ($7,500 USD). Would you like me to email your custom Exposure Brief or lock in a quote?`
  }

  if (scorecard.overallTier !== "insufficient_info") {
    const trapNote =
      scorecard.triggeredBreakageTraps.length > 0
        ? ` Watch out especially for Trap #${scorecard.triggeredBreakageTraps[0]!.number} (${scorecard.triggeredBreakageTraps[0]!.title}).`
        : ""
    const nextQuestion =
      scorecard.completenessPct < 60
        ? " Do you also have a public domain you'd like me to probe live for X25519MLKEM768 TLS 1.3, or any signed desktop/container artifacts?"
        : ` Based on that, ${recOffer.title} (${recOffer.priceDisplayUsd} USD, ${recOffer.turnaround}) is your cleanest next move — want me to generate your downloadable Exposure Brief or check your live domain TLS?`
    return `${intro}Good news first: classical RSA/ECC isn't broken tonight and symmetric AES-256 / SHA-256 at rest stay safe, though your profile scores as ${scorecard.overallTier.replace("_", " ").toUpperCase()} because of Harvest-Now-Decrypt-Later and migration sizing.${trapNote}${nextQuestion}`
  }

  const topFact = kbHits[0] ?? PQC_KNOWLEDGE_FACTS[0]!
  return `${intro}${topFact.summary} Tell me a bit about your stack — like where TLS terminates, how you sign tokens, and how long your data stays confidential — and I'll map your exact exposure live.`
}

export interface SarahFunnelServiceApi {
  readonly getOrCreateSession: (options: {
    readonly cookieToken: string | null
    readonly routeSessionToken?: string | null | undefined
  }) => { readonly session: SarahSessionState; readonly setCookieHeader: string | null; readonly snapshot: SarahPublicSnapshot }
  readonly resolveSessionByToken: (token: string | null) => SarahSessionState | null
  readonly probeDomainForSession: (
    session: SarahSessionState,
    rawDomain: string
  ) => Effect.Effect<{ readonly probe: TlsProbeReceipt; readonly snapshot: SarahPublicSnapshot }>
  readonly executeToolForSession: (options: {
    readonly session: SarahSessionState
    readonly origin: string
    readonly toolName: string
    readonly args: Record<string, unknown>
  }) => Effect.Effect<{
    readonly ok: boolean
    readonly result: Record<string, unknown>
    readonly snapshot: SarahPublicSnapshot
  }>
  readonly handleTextTurn: (options: {
    readonly session: SarahSessionState
    readonly message: string
    readonly oidcToken?: string | null | undefined
  }) => Effect.Effect<{
    readonly reply: string
    readonly mode: "live" | "deterministic"
    readonly snapshot: SarahPublicSnapshot
  }>
  readonly recordCompletedVoiceTurn: (options: {
    readonly session: SarahSessionState
    readonly userText: string
    readonly assistantText: string
    readonly userAudioWavBase64?: string | null | undefined
    readonly userAudioSampleRateHz?: number | undefined
    readonly userAudioDurationMs?: number | undefined
    readonly assistantAudioWavBase64?: string | null | undefined
    readonly assistantAudioSampleRateHz?: number | undefined
    readonly assistantAudioDurationMs?: number | undefined
  }) => Effect.Effect<{
    readonly savedAudio: ReadonlyArray<SarahAudioRecordingMeta>
    readonly snapshot: SarahPublicSnapshot
  }>
  readonly readAudioTurnWav: (options: {
    readonly session: SarahSessionState
    readonly audioId: string
  }) => Effect.Effect<Uint8Array | null>
  readonly listSessionRecordings: (session: SarahSessionState) => Effect.Effect<{
    readonly transcripts: ReadonlyArray<{
      readonly role: "user" | "assistant"
      readonly text: string
      readonly atIso: string
    }>
    readonly audioRecordings: ReadonlyArray<SarahAudioRecordingMeta>
  }>
  readonly analyzeAndSyncRepository: (options: {
    readonly session: SarahSessionState
    readonly accountId: string
    readonly repoSlug: string
    readonly branch?: string | null | undefined
    readonly focusNotes?: string | null | undefined
    readonly githubAccessToken?: string | null | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }) => Effect.Effect<
    | {
        readonly ok: true
        readonly conversationId: string
        readonly receipt: SarahRepoAuditReceipt
        readonly workspaceMessages: ReadonlyArray<SyncedWorkspaceMessage>
        readonly snapshot: SarahPublicSnapshot
      }
    | { readonly ok: false; readonly status: number; readonly error: string }
  >
  readonly sendSyncedWorkspaceChat: (options: {
    readonly session: SarahSessionState
    readonly accountId: string
    readonly message: string
    readonly oidcToken?: string | null | undefined
  }) => Effect.Effect<{
    readonly conversationId: string
    readonly reply: string
    readonly mode: "live" | "deterministic"
    readonly workspaceMessages: ReadonlyArray<SyncedWorkspaceMessage>
    readonly snapshot: SarahPublicSnapshot
  }>
  readonly renderSessionBriefMarkdown: (session: SarahSessionState) => string
}

export class SarahFunnelService extends Context.Service<
  SarahFunnelService,
  SarahFunnelServiceApi
>()("openagents/SarahFunnelService") {
  static readonly make = (
    broker: Context.Service.Shape<typeof SarahHostedBroker>,
    options?: {
      readonly signingSecret?: string | undefined
      readonly probeOpts?: ProbeDomainOptions | undefined
      readonly archiveHelper?: SarahArchiveAndSyncHelper | undefined
    }
  ): SarahFunnelServiceApi => {
    const secret =
      (
        options?.signingSecret ??
        process.env["OA_SARAH_COOKIE_SECRET"] ??
        process.env["OA_SESSION_SECRET"] ??
        ""
      ).trim() || crypto.randomBytes(32).toString("hex")
    const archiveHelper = options?.archiveHelper ?? new SarahArchiveAndSyncHelper()

    const sessions = new Map<string, SarahSessionState>()
    const tlsCache = new Map<string, { readonly expiresAtMs: number; readonly receipt: TlsProbeReceipt }>()

    const signProspectRef = (prospectRef: string): string => {
      const mac = crypto
        .createHmac("sha256", secret)
        .update(`sarah.prospect.v1:${prospectRef}`)
        .digest("base64url")
      return `sp1.${prospectRef}.${mac}`
    }

    const verifyToken = (raw: string | null | undefined): string | null => {
      if (!raw) return null
      const parts = raw.trim().split(".")
      if (parts.length !== 3 || parts[0] !== "sp1") return null
      const prospectRef = parts[1]!
      const sig = parts[2]!
      if (!/^[0-9a-f-]{16,64}$/i.test(prospectRef)) return null
      const expected = crypto
        .createHmac("sha256", secret)
        .update(`sarah.prospect.v1:${prospectRef}`)
        .digest("base64url")
      const a = Buffer.from(sig)
      const b = Buffer.from(expected)
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
      return prospectRef
    }

    const buildCookieHeader = (sessionToken: string): string => {
      const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : ""
      return `${SARAH_PROSPECT_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`
    }

    const toSnapshot = (s: SarahSessionState): SarahPublicSnapshot => ({
      sessionToken: s.sessionToken,
      voiceConfigured: broker.isVoiceConfigured(),
      profile: s.profile,
      probes: [...s.probes],
      scorecard: computeQuantumExposureScorecard(s.profile, s.probes),
      lead: s.lead,
      activeQuote: s.lastQuote,
      paymentUrl: s.paymentUrl,
      paymentMode: s.paymentMode,
      escalated: s.escalated,
      transcripts: [...s.transcripts],
      textTurnCount: s.transcripts.length,
      audioRecordingCount: s.audioRecordings.length,
      audioRecordings: [...s.audioRecordings],
      repoAudit: s.repoAudit,
      linkedAccountId: s.linkedAccountId,
      linkedConversationId: s.linkedConversationId,
      workspaceMessages: [...s.workspaceMessages]
    })

    const createFreshSession = (): SarahSessionState => {
      if (sessions.size >= MAX_STORED_SESSIONS) {
        const oldestKey = sessions.keys().next().value
        if (oldestKey) sessions.delete(oldestKey)
      }
      const prospectRef = crypto.randomUUID()
      const sessionToken = signProspectRef(prospectRef)
      const nowIso = new Date().toISOString()
      const state: SarahSessionState = {
        prospectRef,
        sessionToken,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        profile: INITIAL_EXPOSURE_PROFILE,
        probes: [],
        lead: { name: null, email: null, company: null, role: null, notes: null },
        lastQuote: null,
        paymentUrl: null,
        paymentMode: null,
        escalated: false,
        transcripts: [],
        audioRecordings: [],
        repoAudit: null,
        linkedAccountId: null,
        linkedConversationId: null,
        workspaceMessages: [],
        moments: []
      }
      sessions.set(prospectRef, state)
      return state
    }

    const resolveSessionByToken = (token: string | null): SarahSessionState | null => {
      const prospectRef = verifyToken(token)
      if (!prospectRef) return null
      let existing = sessions.get(prospectRef)
      if (!existing) {
        const nowIso = new Date().toISOString()
        existing = {
          prospectRef,
          sessionToken: signProspectRef(prospectRef),
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
          profile: INITIAL_EXPOSURE_PROFILE,
          probes: [],
          lead: { name: null, email: null, company: null, role: null, notes: null },
          lastQuote: null,
          paymentUrl: null,
          paymentMode: null,
          escalated: false,
          transcripts: [],
          audioRecordings: [],
          repoAudit: null,
          linkedAccountId: null,
          linkedConversationId: null,
          workspaceMessages: [],
          moments: []
        }
        sessions.set(prospectRef, existing)
      }
      return existing
    }

    const renderBrief = (session: SarahSessionState): string => {
      const scorecard = computeQuantumExposureScorecard(session.profile, session.probes)
      return renderQuantumExposureBriefMarkdown({
        generatedAtIso: new Date().toISOString(),
        company: session.lead.company,
        contactName: session.lead.name,
        profile: session.profile,
        probes: session.probes,
        scorecard,
        quote: session.lastQuote
      })
    }

    const runCachedProbe = async (rawDomain: string): Promise<TlsProbeReceipt> => {
      const norm = normalizeAndValidateProbeDomain(rawDomain)
      if (norm.ok) {
        const cached = tlsCache.get(norm.domain)
        if (cached && cached.expiresAtMs > Date.now()) {
          return cached.receipt
        }
      }
      const receipt = await probePublicDomainPqTls(rawDomain, options?.probeOpts)
      if (norm.ok && receipt.reachable) {
        tlsCache.set(norm.domain, { expiresAtMs: Date.now() + TLS_CACHE_TTL_MS, receipt })
      }
      return receipt
    }

    const recordProbeOnSession = (session: SarahSessionState, receipt: TlsProbeReceipt) => {
      session.probes = [receipt, ...session.probes.filter((p) => p.domain !== receipt.domain)].slice(0, 8)
      if (receipt.reachable) {
        session.profile = mergeExposureProfile(session.profile, {
          tlsPosture: receipt.pqReady ? "pq_hybrid_verified" : "classical_only"
        })
      }
    }

    return SarahFunnelService.of({
      getOrCreateSession: ({ cookieToken, routeSessionToken }) => {
        const fromRoute = routeSessionToken ? resolveSessionByToken(routeSessionToken) : null
        if (fromRoute) {
          return {
            session: fromRoute,
            setCookieHeader: buildCookieHeader(fromRoute.sessionToken),
            snapshot: toSnapshot(fromRoute)
          }
        }
        const fromCookie = resolveSessionByToken(cookieToken)
        if (fromCookie) {
          return {
            session: fromCookie,
            setCookieHeader: null,
            snapshot: toSnapshot(fromCookie)
          }
        }
        const fresh = createFreshSession()
        return {
          session: fresh,
          setCookieHeader: buildCookieHeader(fresh.sessionToken),
          snapshot: toSnapshot(fresh)
        }
      },

      resolveSessionByToken,

      probeDomainForSession: (session, rawDomain) =>
        Effect.promise(async () => {
          const probe = await runCachedProbe(rawDomain)
          recordProbeOnSession(session, probe)
          return { probe, snapshot: toSnapshot(session) }
        }),

      executeToolForSession: ({ session, origin, toolName, args }) =>
        Effect.gen(function*() {
          const str = (k: string): string | null =>
            typeof args[k] === "string" && (args[k] as string).trim().length > 0
              ? (args[k] as string).trim()
              : null
          const strArr = (k: string): ReadonlyArray<string> | undefined =>
            Array.isArray(args[k])
              ? (args[k] as Array<unknown>).filter((x): x is string => typeof x === "string")
              : undefined

          switch (toolName) {
            case "update_exposure_profile": {
              const tlsPostureRaw = str("tlsPosture")
              const tlsPosture: SarahTlsPosture | undefined =
                tlsPostureRaw === "pq_hybrid_verified" ||
                tlsPostureRaw === "classical_only" ||
                tlsPostureRaw === "mixed" ||
                tlsPostureRaw === "unknown"
                  ? tlsPostureRaw
                  : undefined
              session.profile = mergeExposureProfile(session.profile, {
                ...(args["industry"] !== undefined ? { industry: str("industry") } : {}),
                ...(typeof args["dataRetentionYears"] === "number"
                  ? { dataRetentionYears: args["dataRetentionYears"] }
                  : {}),
                ...(strArr("cloudAndEdge") ? { cloudAndEdge: strArr("cloudAndEdge")! } : {}),
                ...(tlsPosture ? { tlsPosture } : {}),
                ...(strArr("authAndTokens") ? { authAndTokens: strArr("authAndTokens")! } : {}),
                ...(strArr("databasesAndSchemas")
                  ? { databasesAndSchemas: strArr("databasesAndSchemas")! }
                  : {}),
                ...(strArr("languagesAndRuntimes")
                  ? { languagesAndRuntimes: strArr("languagesAndRuntimes")! }
                  : {}),
                ...(strArr("signedArtifacts") ? { signedArtifacts: strArr("signedArtifacts")! } : {}),
                ...(strArr("atRestAndCustody") ? { atRestAndCustody: strArr("atRestAndCustody")! } : {}),
                ...(strArr("complianceRegimes")
                  ? { complianceRegimes: strArr("complianceRegimes")! }
                  : {}),
                ...(args["notes"] !== undefined ? { notes: str("notes") } : {})
              })
              const snap = toSnapshot(session)
              return {
                ok: true,
                result: {
                  ok: true,
                  overallTier: snap.scorecard.overallTier,
                  completenessPct: snap.scorecard.completenessPct,
                  recommendedOfferId: snap.scorecard.recommendedOfferId,
                  triggeredTraps: snap.scorecard.triggeredBreakageTraps.map((t) => t.title)
                },
                snapshot: snap
              }
            }

            case "probe_domain_pq_tls": {
              const domain = str("domain") ?? ""
              const probe = yield* Effect.promise(() => runCachedProbe(domain))
              recordProbeOnSession(session, probe)
              const snap = toSnapshot(session)
              return {
                ok: probe.reachable,
                result: {
                  ok: probe.reachable,
                  domain: probe.domain,
                  pqReady: probe.pqReady,
                  tlsVersion: probe.tlsVersion,
                  negotiatedGroup: probe.negotiatedGroup,
                  cipherSuite: probe.cipherSuite,
                  latencyMs: probe.latencyMs,
                  summary: probe.summary,
                  error: probe.error
                },
                snapshot: snap
              }
            }

            case "lookup_pqc_reference": {
              const query = str("query") ?? ""
              const facts = lookupPqcKnowledge(query)
              return {
                ok: true,
                result: {
                  ok: true,
                  facts: facts.map((f) => ({
                    id: f.id,
                    title: f.title,
                    summary: f.summary,
                    keyPoints: f.keyPoints,
                    citations: f.citations
                  }))
                },
                snapshot: toSnapshot(session)
              }
            }

            case "deal_rules_evaluate": {
              const rawOfferId = str("offerId") ?? "pqc-readiness-cbom"
              const isValidOffer = SARAH_SERVICE_CATALOG.some((o) => o.id === rawOfferId)
              const offerId = (isValidOffer ? rawOfferId : "pqc-full-migration") as SarahOfferId
              const rawBundles = (strArr("bundleOfferIds") ?? []).filter((b): b is SarahOfferId =>
                SARAH_SERVICE_CATALOG.some((o) => o.id === b)
              )
              const quote = evaluateSarahDealRules({
                offerId,
                ...(rawBundles.length > 0 ? { bundleOfferIds: [...rawBundles] } : {}),
                applyAuditCredit14d: Boolean(args["applyAuditCredit14d"]),
                customScopeRequested: !isValidOffer || Boolean(args["customScopeRequested"])
              })
              session.lastQuote = quote
              return {
                ok: true,
                result: { ok: true, ...quote },
                snapshot: toSnapshot(session)
              }
            }

            case "save_lead": {
              session.lead = {
                name: str("name") ?? session.lead.name,
                email: str("email") ?? session.lead.email,
                company: str("company") ?? session.lead.company,
                role: str("role") ?? session.lead.role,
                notes: str("notes") ?? session.lead.notes
              }
              const notify = yield* broker.sendLeadOrBriefNotification({
                kind: "lead_saved",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company,
                summary: session.lead.notes ?? "Lead captured on /sarah",
                briefMarkdown: renderBrief(session)
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: notify.mode,
                  saved: session.lead
                },
                snapshot: toSnapshot(session)
              }
            }

            case "send_exposure_brief": {
              const nextEmail = str("email") ?? session.lead.email
              const nextCompany = str("company") ?? session.lead.company
              const nextName = str("name") ?? session.lead.name
              session.lead = {
                ...session.lead,
                name: nextName,
                email: nextEmail,
                company: nextCompany
              }
              if (!nextEmail || !nextEmail.includes("@")) {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error: "Ask for a valid work email first before emailing the brief (the visitor can also click Download Brief (.md) anytime)."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              const briefMd = renderBrief(session)
              const notify = yield* broker.sendLeadOrBriefNotification({
                kind: "brief_requested",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: nextEmail,
                company: nextCompany,
                summary: `Quantum Exposure Brief requested by ${nextEmail}`,
                briefMarkdown: briefMd
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: notify.mode,
                  emailedVisitor: notify.emailedVisitor,
                  downloadUrl: `/api/public/sarah/brief/${encodeURIComponent(session.sessionToken)}`
                },
                snapshot: toSnapshot(session)
              }
            }

            case "create_payment_link": {
              if (!session.lead.name || !session.lead.email || !session.lead.email.includes("@")) {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error: "Capture and save the buyer's name and work email (save_lead) before creating a checkout link."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              const requestedQuoteRef = str("quoteRef")
              const requestedOfferId = (str("offerId") ??
                session.lastQuote?.offerId ??
                "pqc-readiness-cbom") as SarahOfferId
              const quote =
                session.lastQuote && (!requestedQuoteRef || session.lastQuote.quoteRef === requestedQuoteRef)
                  ? session.lastQuote
                  : evaluateSarahDealRules({ offerId: requestedOfferId })
              session.lastQuote = quote
              if (quote.status !== "approved") {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error:
                      quote.escalationReason ??
                      "Quote exceeds self-close authority — call escalate_to_founder instead."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              const link = yield* broker.createPaymentLink({
                prospectRef: session.prospectRef,
                sessionToken: session.sessionToken,
                origin,
                quote,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company
              })
              if (!link.ok) {
                return {
                  ok: false,
                  result: { ok: false, error: link.error },
                  snapshot: toSnapshot(session)
                }
              }
              session.paymentUrl = link.url
              session.paymentMode = link.mode
              yield* broker.sendLeadOrBriefNotification({
                kind: "payment_link",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company,
                summary: `Created ${link.mode} USD checkout link (${quote.quoteRef}) for ${quote.offerTitle}`,
                briefMarkdown: renderBrief(session)
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: link.mode,
                  paymentUrl: link.url,
                  currency: "USD",
                  amountUsd: quote.amountUsd,
                  quoteRef: quote.quoteRef
                },
                snapshot: toSnapshot(session)
              }
            }

            case "escalate_to_founder": {
              const reason = str("reason") ?? "Enterprise / >$10k scope"
              const summary = str("summary") ?? "Escalated from /sarah conversation"
              session.escalated = true
              const notify = yield* broker.sendLeadOrBriefNotification({
                kind: "founder_escalation",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company,
                summary: `Reason: ${reason}\nSummary: ${summary}`,
                briefMarkdown: renderBrief(session)
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: notify.mode,
                  notifiedFounder: notify.notifiedFounder,
                  founderContact: "chris@openagents.com"
                },
                snapshot: toSnapshot(session)
              }
            }

            case "log_moment": {
              session.moments.push({
                kind: str("kind") ?? "question",
                detail: str("detail") ?? "",
                atIso: new Date().toISOString()
              })
              return {
                ok: true,
                result: { ok: true, recorded: true },
                snapshot: toSnapshot(session)
              }
            }

            case "open_repo_audit_flow": {
              const repoSlug = str("repoSlug")
              const focusNotes = str("focusNotes")
              session.moments.push({
                kind: "repo_audit_requested",
                detail: repoSlug ?? "repo_audit_drawer_opened",
                atIso: new Date().toISOString()
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  openTab: "repo",
                  repoSlug,
                  focusNotes,
                  guidance:
                    "Opened the Repo Audit & Account Workspace drawer on the right so the visitor can sign in / create an OpenAgents account in-page and attach their GitHub repository."
                },
                snapshot: toSnapshot(session)
              }
            }

            default:
              return {
                ok: false,
                result: { ok: false, error: `Unknown Sarah tool: ${toolName}` },
                snapshot: toSnapshot(session)
              }
          }
        }),

      handleTextTurn: ({ session, message, oidcToken }) =>
        Effect.gen(function*() {
          const trimmed = message.trim().slice(0, 4_000)
          const isFirstAssistantTurn = !session.transcripts.some((t) => t.role === "assistant")
          session.transcripts.push({
            role: "user",
            text: trimmed,
            atIso: new Date().toISOString()
          })

          const { patch, candidateDomain } = extractHeuristicStackPatch(trimmed)
          session.profile = mergeExposureProfile(session.profile, patch)

          let latestProbe: TlsProbeReceipt | null = null
          if (candidateDomain) {
            latestProbe = yield* Effect.promise(() => runCachedProbe(candidateDomain))
            recordProbeOnSession(session, latestProbe)
          }

          const scorecard = computeQuantumExposureScorecard(session.profile, session.probes)
          let replyText: string | null = null
          let mode: "live" | "deterministic" = "deterministic"

          if (broker.generateTextReply) {
            const hostedReply = yield* broker.generateTextReply({
              prospectRef: session.prospectRef,
              message: trimmed,
              history: session.transcripts,
              profile: session.profile,
              probes: session.probes,
              scorecard,
              oidcToken,
              repoContext: session.repoAudit?.summaryMarkdown ?? null
            })
            if (hostedReply && hostedReply.reply.trim().length > 0) {
              replyText = hostedReply.reply.trim()
              mode = hostedReply.mode
            }
          }

          if (!replyText) {
            replyText = buildCalibratedDeterministicReply({
              isFirstAssistantTurn,
              message: trimmed,
              scorecard,
              latestProbe
            })
          }

          session.transcripts.push({
            role: "assistant",
            text: replyText,
            atIso: new Date().toISOString()
          })

          yield* archiveHelper.persistProspectTextTurn({
            prospectRef: session.prospectRef,
            userText: trimmed,
            assistantText: replyText,
            linkedAccountId: session.linkedAccountId,
            linkedConversationId: session.linkedConversationId
          })

          return {
            reply: replyText,
            mode,
            snapshot: toSnapshot(session)
          }
        }),

      recordCompletedVoiceTurn: (input) =>
        Effect.gen(function*() {
          const userText = input.userText.trim().slice(0, 4_000)
          const assistantText = input.assistantText.trim().slice(0, 8_000)
          const nowIso = new Date().toISOString()
          if (userText) {
            input.session.transcripts.push({ role: "user", text: userText, atIso: nowIso })
            const { patch } = extractHeuristicStackPatch(userText)
            input.session.profile = mergeExposureProfile(input.session.profile, patch)
          }
          if (assistantText) {
            input.session.transcripts.push({ role: "assistant", text: assistantText, atIso: nowIso })
          }
          if (userText || assistantText) {
            yield* archiveHelper.persistProspectTextTurn({
              prospectRef: input.session.prospectRef,
              userText,
              assistantText,
              linkedAccountId: input.session.linkedAccountId,
              linkedConversationId: input.session.linkedConversationId
            })
          }

          const savedAudio: Array<SarahAudioRecordingMeta> = []
          const trySaveB64Wav = (
            role: "user" | "assistant",
            b64: string | null | undefined,
            sampleRateHz: number,
            durationMs: number,
            transcriptText: string
          ) =>
            Effect.gen(function*() {
              if (!b64 || b64.trim().length === 0) return
              const bytes = new Uint8Array(Buffer.from(b64.trim(), "base64"))
              if (bytes.byteLength > MAX_SARAH_AUDIO_WAV_BYTES || !isValidRiffWav(bytes)) return
              const meta = yield* archiveHelper.persistAudioWavTurn({
                prospectRef: input.session.prospectRef,
                sessionToken: input.session.sessionToken,
                role,
                wavBytes: bytes,
                sampleRateHz,
                durationMs,
                transcriptText
              })
              input.session.audioRecordings.push(meta)
              savedAudio.push(meta)
            })

          yield* trySaveB64Wav(
            "user",
            input.userAudioWavBase64,
            input.userAudioSampleRateHz ?? 16_000,
            input.userAudioDurationMs ?? 0,
            userText
          )
          yield* trySaveB64Wav(
            "assistant",
            input.assistantAudioWavBase64,
            input.assistantAudioSampleRateHz ?? 24_000,
            input.assistantAudioDurationMs ?? 0,
            assistantText
          )

          return { savedAudio, snapshot: toSnapshot(input.session) }
        }),

      readAudioTurnWav: ({ session, audioId }) => {
        const known = session.audioRecordings.find((a) => a.audioId === audioId)
        return archiveHelper.readAudioWavBytes({
          prospectRef: session.prospectRef,
          audioId,
          knownStorageId: known?.storageId ?? null
        })
      },

      listSessionRecordings: (session) =>
        Effect.gen(function*() {
          if (session.transcripts.length > 0 || session.audioRecordings.length > 0) {
            return {
              transcripts: [...session.transcripts],
              audioRecordings: [...session.audioRecordings]
            }
          }
          return yield* archiveHelper.readProspectArchive(session.prospectRef)
        }),

      analyzeAndSyncRepository: (input) =>
        Effect.gen(function*() {
          const scanned = yield* Effect.promise(() =>
            scanGitHubRepositoryForPqc({
              repoSlug: input.repoSlug,
              branch: input.branch,
              focusNotes: input.focusNotes,
              githubAccessToken: input.githubAccessToken,
              fetchImpl: input.fetchImpl
            })
          )
          if (!scanned.ok) return scanned
          input.session.profile = mergeExposureProfile(input.session.profile, scanned.profilePatch)
          input.session.repoAudit = scanned.receipt
          input.session.linkedAccountId = input.accountId
          const scorecard = computeQuantumExposureScorecard(input.session.profile, input.session.probes)
          const synced = yield* archiveHelper.syncRepoAuditToAccountConversation({
            accountId: input.accountId,
            existingConversationId: input.session.linkedConversationId,
            receipt: scanned.receipt,
            priorTranscripts: input.session.transcripts,
            scorecardTier: scorecard.overallTier,
            briefMarkdown: renderBrief(input.session)
          })
          input.session.linkedConversationId = synced.conversationId
          input.session.workspaceMessages = [...synced.messages]
          return {
            ok: true as const,
            conversationId: synced.conversationId,
            receipt: scanned.receipt,
            workspaceMessages: synced.messages,
            snapshot: toSnapshot(input.session)
          }
        }),

      sendSyncedWorkspaceChat: ({ session, accountId, message, oidcToken }) =>
        Effect.gen(function*() {
          const trimmed = message.trim().slice(0, 4_000)
          const conversationId = session.linkedConversationId ?? crypto.randomUUID()
          session.linkedAccountId = accountId
          session.linkedConversationId = conversationId
          const { patch } = extractHeuristicStackPatch(trimmed)
          session.profile = mergeExposureProfile(session.profile, patch)
          const scorecard = computeQuantumExposureScorecard(session.profile, session.probes)

          let replyText: string | null = null
          let mode: "live" | "deterministic" = "deterministic"
          if (broker.generateTextReply) {
            const hosted = yield* broker.generateTextReply({
              prospectRef: session.prospectRef,
              message: trimmed,
              history: session.workspaceMessages
                .filter((m): m is SyncedWorkspaceMessage & { readonly role: "user" | "assistant" } =>
                  m.role === "user" || m.role === "assistant"
                )
                .map((m) => ({ role: m.role, text: m.text })),
              profile: session.profile,
              probes: session.probes,
              scorecard,
              oidcToken,
              repoContext: session.repoAudit?.summaryMarkdown ?? null
            })
            if (hosted && hosted.reply.trim().length > 0) {
              replyText = hosted.reply.trim()
              mode = hosted.mode
            }
          }
          if (!replyText) {
            const audit = session.repoAudit
            if (audit) {
              const topFinding = audit.findings[0]
              replyText = topFinding
                ? `Looking at \`${audit.repoSlug}\` (\`${audit.branch}\`), the highest-leverage move on \`${topFinding.file}\` (${topFinding.surface}) is: ${topFinding.remediation} Your synced thread (\`/chat/${conversationId}\`) has all ${audit.findings.length} finding(s) attached so our agent fleet can open a remediation PR directly.`
                : buildCalibratedDeterministicReply({
                    isFirstAssistantTurn: false,
                    message: trimmed,
                    scorecard,
                    latestProbe: null
                  })
            } else {
              replyText = buildCalibratedDeterministicReply({
                isFirstAssistantTurn: false,
                message: trimmed,
                scorecard,
                latestProbe: null
              })
            }
          }

          const updatedMessages = yield* archiveHelper.appendAccountWorkspaceChatTurn({
            accountId,
            conversationId,
            workspace: session.repoAudit?.repoSlug ?? null,
            userMessage: trimmed,
            assistantReply: replyText
          })
          session.workspaceMessages = [...updatedMessages]
          return {
            conversationId,
            reply: replyText,
            mode,
            workspaceMessages: updatedMessages,
            snapshot: toSnapshot(session)
          }
        }),

      renderSessionBriefMarkdown: renderBrief
    })
  }

  static readonly layerLive = Layer.effect(
    SarahFunnelService,
    Effect.gen(function*() {
      const broker = yield* SarahHostedBroker
      const storeOpt = yield* Effect.serviceOption(SessionEventStore)
      const convexOpt = yield* Effect.serviceOption(ConvexAdminClient)
      const convexEnv = convexOpt._tag === "None" ? resolveConvexAdminEnv() : null
      const convexAdmin =
        convexOpt._tag === "Some"
          ? convexOpt.value
          : convexEnv !== null
            ? ConvexAdminClient.make({
                convexUrl: convexEnv.convexUrl,
                deployKey: convexEnv.deployKey
              })
            : null
      const archiveHelper = new SarahArchiveAndSyncHelper({
        eventStore: storeOpt._tag === "Some" ? storeOpt.value : null,
        convexAdmin
      })
      return SarahFunnelService.make(broker, { archiveHelper })
    })
  )
}
