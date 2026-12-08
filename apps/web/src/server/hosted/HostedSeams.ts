import { Context, Effect, Layer } from "effect"
import { lookupPqcKnowledge } from "@openagentsinc/shared/sarah-pqc.ts"
import { SARAH_QUANTUM_ADVISOR_SYSTEM_INSTRUCTION } from "@openagentsinc/voice"
import {
  mintGeminiEphemeralToken,
  mintVercelAiGatewayRealtimeSecret
} from "@openagentsinc/voice/tokens"
import type {
  DealEvaluationResult,
  ExposureProfile,
  QuantumExposureScorecard,
  SarahOfferId,
  TlsProbeReceipt
} from "@openagentsinc/shared/sarah-funnel.ts"
import type { PublicPageEntry } from "../AgentReadyData.ts"
import { WorkOSService, type WorkOSServiceApi } from "../WorkOSContract.ts"

/**
 * Pluggable Effect service seams separating open-source self-hostable OpenAgents
 * control-plane logic from hosted SaaS deployment layers (`openagents.com`).
 *
 * Every seam ships with a clean, dependency-free open default (`layerOpenSelfHost`
 * / `layerSelfHost`) requiring zero WorkOS or GCP configuration. Hosted deployments
 * override any subset of these layers at the server composition root.
 */

// ---- 1. AuthProviderService ----

export type AuthProviderKind = "self_host" | "hosted_workos" | "oidc"

export interface AuthProviderServiceApi {
  readonly kind: AuthProviderKind
  readonly supportsWorkOS: boolean
  readonly supportsNip98: boolean
  readonly supportsDevLocal: boolean
  readonly oidcIssuerUrl: string | null
  readonly workos: WorkOSServiceApi
}

export class AuthProviderService extends Context.Service<
  AuthProviderService,
  AuthProviderServiceApi
>()("openagents/AuthProviderService") {
  static readonly makeOpenSelfHost = (opts?: {
    readonly oidcIssuerUrl?: string | undefined
    readonly supportsDevLocal?: boolean | undefined
  }): AuthProviderServiceApi => {
    const issuer = (opts?.oidcIssuerUrl ?? process.env["OA_OIDC_ISSUER_URL"] ?? "").trim()
    return AuthProviderService.of({
      kind: issuer.length > 0 ? "oidc" : "self_host",
      supportsWorkOS: false,
      supportsNip98: true,
      supportsDevLocal: opts?.supportsDevLocal ?? process.env["OA_AUTH_MODE"] !== "required",
      oidcIssuerUrl: issuer.length > 0 ? issuer : null,
      workos: WorkOSService.makeDisabled()
    })
  }

  static readonly layerOpenSelfHost = Layer.sync(AuthProviderService, () =>
    AuthProviderService.makeOpenSelfHost()
  )

  static readonly layerFromWorkOS = Layer.effect(
    AuthProviderService,
    Effect.gen(function*() {
      const workosOpt = yield* Effect.serviceOption(WorkOSService)
      const workos =
        workosOpt._tag === "Some" ? workosOpt.value : WorkOSService.makeDisabled()
      const issuer = (process.env["OA_OIDC_ISSUER_URL"] ?? "").trim()
      return AuthProviderService.of({
        kind: workos.enabled ? "hosted_workos" : issuer.length > 0 ? "oidc" : "self_host",
        supportsWorkOS: workos.enabled,
        supportsNip98: true,
        supportsDevLocal: process.env["OA_AUTH_MODE"] !== "required",
        oidcIssuerUrl: issuer.length > 0 ? issuer : null,
        workos
      })
    })
  )
}

// ---- 2. SandboxProvisionerService ----

export type SandboxProvisionerKind = "local" | "docker" | "http_bridge" | "gcp_cloud_run"

export interface SandboxProvisionerServiceApi {
  readonly kind: SandboxProvisionerKind
  readonly bridgeUrl: string | null
  readonly defaultRepos: ReadonlyArray<string>
  readonly canaryEnabled: boolean
  readonly requiresBridgeToken: boolean
}

const parseRepoList = (raw: string | undefined): ReadonlyArray<string> =>
  (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)

export class SandboxProvisionerService extends Context.Service<
  SandboxProvisionerService,
  SandboxProvisionerServiceApi
>()("openagents/SandboxProvisionerService") {
  static readonly makeOpenSelfHost = (
    env: Record<string, string | undefined> = process.env
  ): SandboxProvisionerServiceApi => {
    const bridgeUrl = (env["OA_SANDBOX_BRIDGE_URL"] ?? "").trim().replace(/\/+$/, "")
    const dockerMode = (env["OA_SANDBOX_MODE"] ?? "").trim().toLowerCase() === "docker"
    const kind: SandboxProvisionerKind =
      bridgeUrl.length > 0 ? "http_bridge" : dockerMode ? "docker" : "local"
    return SandboxProvisionerService.of({
      kind,
      bridgeUrl: bridgeUrl.length > 0 ? bridgeUrl : null,
      defaultRepos: parseRepoList(env["OA_DEFAULT_REPOS"]),
      canaryEnabled: false,
      requiresBridgeToken: bridgeUrl.length > 0
    })
  }

  static readonly layerOpenSelfHost = Layer.sync(SandboxProvisionerService, () =>
    SandboxProvisionerService.makeOpenSelfHost()
  )

  static readonly layerHostedCloudRun = (opts: {
    readonly bridgeUrl: string | null
    readonly defaultRepos?: ReadonlyArray<string> | undefined
    readonly canaryEnabled?: boolean | undefined
  }) =>
    Layer.succeed(
      SandboxProvisionerService,
      SandboxProvisionerService.of({
        kind: opts.bridgeUrl ? "gcp_cloud_run" : "local",
        bridgeUrl: opts.bridgeUrl,
        defaultRepos: opts.defaultRepos ?? [],
        canaryEnabled: opts.canaryEnabled ?? true,
        requiresBridgeToken: Boolean(opts.bridgeUrl)
      })
    )
}

// ---- 3. HostedQuotaAndAbusePolicy ----

export interface TurnAdmissionCheck {
  readonly accountId: string
  readonly activeSessions: number
  readonly requestsInLastMinute?: number | undefined
}

export interface TurnAdmissionDecision {
  readonly allowed: boolean
  readonly reason?: string | undefined
  readonly retryAfterSeconds?: number | undefined
}

export interface HostedQuotaAndAbusePolicyApi {
  readonly tier: "self_host" | "hosted"
  readonly maxConcurrentSessionsPerAccount: number
  readonly maxRequestsPerMinute: number
  readonly maxSandboxTurnTimeoutMs: number
  readonly checkTurnAdmission: (
    input: TurnAdmissionCheck
  ) => Effect.Effect<TurnAdmissionDecision>
}

const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

export class HostedQuotaAndAbusePolicy extends Context.Service<
  HostedQuotaAndAbusePolicy,
  HostedQuotaAndAbusePolicyApi
>()("openagents/HostedQuotaAndAbusePolicy") {
  static readonly makeSelfHost = (
    env: Record<string, string | undefined> = process.env
  ): HostedQuotaAndAbusePolicyApi => {
    const maxConcurrentSessionsPerAccount = parsePositiveInt(
      env["OA_SELF_HOST_MAX_CONCURRENT_SESSIONS"],
      64
    )
    const maxRequestsPerMinute = parsePositiveInt(env["OA_SELF_HOST_MAX_RPM"], 600)
    const maxSandboxTurnTimeoutMs = parsePositiveInt(
      env["OA_SELF_HOST_MAX_TURN_TIMEOUT_MS"],
      30 * 60_000
    )
    return HostedQuotaAndAbusePolicy.of({
      tier: "self_host",
      maxConcurrentSessionsPerAccount,
      maxRequestsPerMinute,
      maxSandboxTurnTimeoutMs,
      checkTurnAdmission: (input) => {
        if (input.activeSessions >= maxConcurrentSessionsPerAccount) {
          return Effect.succeed({
            allowed: false,
            reason: `Concurrent session limit reached (${maxConcurrentSessionsPerAccount}).`,
            retryAfterSeconds: 5
          })
        }
        if (
          input.requestsInLastMinute !== undefined &&
          input.requestsInLastMinute >= maxRequestsPerMinute
        ) {
          return Effect.succeed({
            allowed: false,
            reason: `Request rate limit reached (${maxRequestsPerMinute}/min).`,
            retryAfterSeconds: 10
          })
        }
        return Effect.succeed({ allowed: true })
      }
    })
  }

  static readonly layerSelfHost = Layer.sync(HostedQuotaAndAbusePolicy, () =>
    HostedQuotaAndAbusePolicy.makeSelfHost()
  )
}

// ---- 4. HostedCatalogOverlay ----

export interface HostedCatalogOverlayApi {
  readonly mode: "self_host" | "hosted"
  readonly brandName: string
  readonly canonicalOrigin: string
  readonly docsOrigin: string
  readonly hostedMarketingEnabled: boolean
  readonly extraPublicPages: ReadonlyArray<PublicPageEntry>
}

export class HostedCatalogOverlay extends Context.Service<
  HostedCatalogOverlay,
  HostedCatalogOverlayApi
>()("openagents/HostedCatalogOverlay") {
  static readonly makeSelfHost = (
    env: Record<string, string | undefined> = process.env
  ): HostedCatalogOverlayApi => {
    const origin =
      (env["OA_PUBLIC_ORIGIN"] ?? "http://127.0.0.1:5173").trim().replace(/\/+$/, "") ||
      "http://127.0.0.1:5173"
    const docsOrigin = (env["OA_DOCS_ORIGIN"] ?? `${origin}/docs`).trim().replace(/\/+$/, "")
    const brandName = (env["OA_BRAND_NAME"] ?? "OpenAgents").trim() || "OpenAgents"
    return HostedCatalogOverlay.of({
      mode: "self_host",
      brandName,
      canonicalOrigin: origin,
      docsOrigin,
      hostedMarketingEnabled: false,
      extraPublicPages: []
    })
  }

  static readonly layerSelfHost = Layer.sync(HostedCatalogOverlay, () =>
    HostedCatalogOverlay.makeSelfHost()
  )

  static readonly layerHosted = (opts?: {
    readonly canonicalOrigin?: string | undefined
    readonly docsOrigin?: string | undefined
    readonly brandName?: string | undefined
    readonly extraPublicPages?: ReadonlyArray<PublicPageEntry> | undefined
  }) =>
    Layer.succeed(
      HostedCatalogOverlay,
      HostedCatalogOverlay.of({
        mode: "hosted",
        brandName: opts?.brandName ?? "OpenAgents",
        canonicalOrigin: opts?.canonicalOrigin ?? "https://openagents.com",
        docsOrigin: opts?.docsOrigin ?? "https://docs.openagents.com",
        hostedMarketingEnabled: true,
        extraPublicPages: opts?.extraPublicPages ?? []
      })
    )
}

// ---- 5. SarahHostedBroker (/sarah public Quantum Risk & Sales Funnel) ----

export interface SarahVoiceTokenGrant {
  readonly ok: true
  readonly transport?: "ai_gateway" | "gemini_direct" | undefined
  readonly authToken: string
  readonly wsUrl?: string | undefined
  readonly wsProtocols?: ReadonlyArray<string> | undefined
  readonly expiresAt: string
  readonly model: string
  readonly voiceName: string
  readonly mode: "live" | "dry_run"
}

export interface SarahVoiceTokenRefusal {
  readonly ok: false
  readonly error: string
  readonly retryAfterSeconds?: number | undefined
}

export interface SarahTextReplyInput {
  readonly prospectRef: string
  readonly message: string
  readonly history: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string }>
  readonly profile: ExposureProfile
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly scorecard: QuantumExposureScorecard
  readonly oidcToken?: string | null | undefined
  readonly repoContext?: string | null | undefined
}

export interface SarahTextReplyOutput {
  readonly reply: string
  readonly mode: "live" | "deterministic"
  readonly suggestedOfferId?: SarahOfferId | null | undefined
}

export interface SarahPaymentLinkResult {
  readonly ok: true
  readonly url: string
  readonly mode: "live" | "dry_run"
}

export interface SarahPaymentLinkError {
  readonly ok: false
  readonly error: string
}

export interface SarahNotificationInput {
  readonly kind: "lead_saved" | "brief_requested" | "founder_escalation" | "payment_link"
  readonly prospectRef: string
  readonly name: string | null
  readonly email: string | null
  readonly company: string | null
  readonly summary: string
  readonly briefMarkdown: string
}

export interface SarahNotificationResult {
  readonly emailedVisitor: boolean
  readonly notifiedFounder: boolean
  readonly mode: "live" | "dry_run"
}

export interface SarahHostedBrokerApi {
  readonly mode: "self_host" | "hosted"
  readonly isVoiceConfigured: () => boolean
  readonly mintVoiceToken: (input: {
    readonly prospectRef: string
    readonly clientIp: string
    readonly origin: string | null
    readonly voiceName: string
    readonly oidcToken?: string | null | undefined
  }) => Effect.Effect<SarahVoiceTokenGrant | SarahVoiceTokenRefusal>
  readonly generateTextReply?:
    | ((input: SarahTextReplyInput) => Effect.Effect<SarahTextReplyOutput | null>)
    | undefined
  readonly createPaymentLink: (input: {
    readonly prospectRef: string
    readonly sessionToken: string
    readonly origin: string
    readonly quote: DealEvaluationResult
    readonly name: string
    readonly email: string
    readonly company: string | null
  }) => Effect.Effect<SarahPaymentLinkResult | SarahPaymentLinkError>
  readonly sendLeadOrBriefNotification: (
    input: SarahNotificationInput
  ) => Effect.Effect<SarahNotificationResult>
}

export class SarahHostedBroker extends Context.Service<
  SarahHostedBroker,
  SarahHostedBrokerApi
>()("openagents/SarahHostedBroker") {
  static readonly makeSelfHost = (
    env: Record<string, string | undefined> = process.env
  ): SarahHostedBrokerApi => {
    const ipMintTimestamps = new Map<string, Array<number>>()
    const maxMintsPerHourPerIp = parsePositiveInt(env["OA_SARAH_MAX_VOICE_TOKENS_PER_HOUR"], 10)

    const resolveGatewayKey = (): string => (env["AI_GATEWAY_API_KEY"] ?? "").trim()
    const resolveDirectGeminiKey = (): string =>
      (env["SARAH_GEMINI_API_KEY"] ?? env["GEMINI_API_KEY"] ?? env["GOOGLE_API_KEY"] ?? "").trim()
    const realtimeModel = (env["OA_SARAH_REALTIME_MODEL"] ?? "google/gemini-3.8-live").trim()
    const textModel = (env["OA_SARAH_TEXT_MODEL"] ?? "google/gemini-4-neon-fast").trim()
    const directTextModel = (env["OA_SARAH_DIRECT_TEXT_MODEL"] ?? "gemini-2.5-flash").trim()

    return SarahHostedBroker.of({
      mode: "self_host",
      isVoiceConfigured: () => resolveDirectGeminiKey().length > 0 || resolveGatewayKey().length > 0,
      mintVoiceToken: (input) =>
        Effect.promise(async () => {
          const now = Date.now()
          const oneHourAgo = now - 3_600_000
          const recent = (ipMintTimestamps.get(input.clientIp) ?? []).filter((t) => t > oneHourAgo)
          if (recent.length >= maxMintsPerHourPerIp) {
            return {
              ok: false as const,
              error: `Voice session rate limit reached (${maxMintsPerHourPerIp}/hour). Please continue by text below or retry shortly.`,
              retryAfterSeconds: 60
            }
          }

          let lastErr: string | null = null
          const apiKey = resolveDirectGeminiKey()
          if (apiKey) {
            try {
              const minted = await mintGeminiEphemeralToken({
                apiKey,
                uses: 1,
                expireMinutes: 15,
                newSessionExpireMinutes: 2,
                timeoutMs: 8_000
              })
              recent.push(now)
              ipMintTimestamps.set(input.clientIp, recent)
              return {
                ok: true as const,
                transport: "gemini_direct" as const,
                authToken: minted.name,
                expiresAt: minted.expireTime,
                model: "gemini-4-live",
                voiceName: input.voiceName,
                mode: "live" as const
              }
            } catch (err) {
              lastErr = err instanceof Error ? err.message : "Failed to mint Gemini 4 Live ephemeral token."
            }
          }

          const gatewayKey = resolveGatewayKey()
          if (gatewayKey) {
            try {
              const minted = await mintVercelAiGatewayRealtimeSecret({
                apiKey: gatewayKey,
                model: realtimeModel,
                expiresAfterSeconds: 300,
                timeoutMs: 8_000
              })
              recent.push(now)
              ipMintTimestamps.set(input.clientIp, recent)
              return {
                ok: true as const,
                transport: "ai_gateway" as const,
                authToken: minted.token,
                wsUrl: minted.wsUrl,
                wsProtocols: minted.wsProtocols,
                expiresAt: minted.expiresAt,
                model: minted.model,
                voiceName: input.voiceName,
                mode: "live" as const
              }
            } catch (err) {
              lastErr =
                lastErr ??
                (err instanceof Error
                  ? err.message
                  : "Failed to mint Vercel AI Gateway realtime client secret.")
            }
          }

          return {
            ok: false as const,
            error:
              lastErr ??
              "Live voice requires GEMINI_API_KEY (or AI_GATEWAY_API_KEY) on the server. You can chat with Sarah immediately via the text bar below."
          }
        }),
      generateTextReply: (input) =>
        Effect.promise(async () => {
          const directKey = resolveDirectGeminiKey()
          const bearer =
            resolveGatewayKey() ||
            (input.oidcToken ?? "").trim() ||
            (env["VERCEL_OIDC_TOKEN"] ?? "").trim()
          if (!directKey && !bearer) return null

          const kbFacts = lookupPqcKnowledge(input.message)
            .map((f) => `- ${f.title}: ${f.summary}`)
            .join("\n")
          const probesSummary =
            input.probes.length > 0
              ? input.probes
                  .map(
                    (p) =>
                      `${p.domain}: pqReady=${String(p.pqReady)}, group=${p.negotiatedGroup ?? "none"}, tls=${p.tlsVersion ?? "none"}`
                  )
                  .join("; ")
              : "none"
          const repoBlock = input.repoContext ? `\n\n## Attached Repository Scan\n${input.repoContext}` : ""
          const systemPrompt = `${SARAH_QUANTUM_ADVISOR_SYSTEM_INSTRUCTION}\n\n## Live Prospect Scorecard\n- Overall Tier: ${input.scorecard.overallTier} (${input.scorecard.completenessPct}% profile captured)\n- Recommended Offer ID: ${input.scorecard.recommendedOfferId}\n- Live TLS Probes: ${probesSummary}\n- Relevant PQC Facts:\n${kbFacts}${repoBlock}\n\nKeep replies concise, technically grounded, USD-only on pricing, and never mention internal voice IDs.`

          if (directKey) {
            const directCtrl = new AbortController()
            const directTimer = setTimeout(() => directCtrl.abort(), 12_000)
            try {
              const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(directTextModel)}:generateContent`,
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": directKey
                  },
                  body: JSON.stringify({
                    systemInstruction: { parts: [{ text: systemPrompt }] },
                    contents: [
                      ...input.history.slice(-8).map((turn) => ({
                        role: turn.role === "assistant" ? "model" : "user",
                        parts: [{ text: turn.text }]
                      })),
                      { role: "user", parts: [{ text: input.message }] }
                    ],
                    generationConfig: {
                      temperature: 0.35,
                      maxOutputTokens: 1024,
                      ...(directTextModel.includes("gemini-2.5")
                        ? { thinkingConfig: { thinkingBudget: 0 } }
                        : {})
                    }
                  }),
                  signal: directCtrl.signal
                }
              )
              if (res.ok) {
                const body = (await res.json()) as {
                  readonly candidates?: ReadonlyArray<{
                    readonly content?: {
                      readonly parts?: ReadonlyArray<{
                        readonly text?: string
                        readonly thought?: boolean
                      }>
                    }
                  }>
                }
                const text =
                  body.candidates?.[0]?.content?.parts
                    ?.filter((p) => !p.thought)
                    .map((p) => p.text ?? "")
                    .join("")
                    .trim() ?? ""
                if (text) {
                  return {
                    reply: text,
                    mode: "live" as const,
                    suggestedOfferId: input.scorecard.recommendedOfferId
                  }
                }
              }
            } catch {
              // Fall through to AI Gateway if configured
            } finally {
              clearTimeout(directTimer)
            }
          }

          if (!bearer) return null
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 8_000)
          try {
            const res = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${bearer}`,
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                model: textModel,
                providerOptions: {
                  gateway: {
                    order: ["vertex", "google"]
                  }
                },
                messages: [
                  {
                    role: "system",
                    content: systemPrompt
                  },
                  ...input.history.slice(-8).map((turn) => ({
                    role: turn.role,
                    content: turn.text
                  })),
                  {
                    role: "user",
                    content: input.message
                  }
                ],
                temperature: 0.35,
                max_tokens: 450
              }),
              signal: controller.signal
            })
            if (!res.ok) return null
            const data = (await res.json()) as {
              readonly choices?: ReadonlyArray<{
                readonly message?: { readonly content?: string | null }
              }>
            }
            const content = data.choices?.[0]?.message?.content?.trim() ?? ""
            if (!content) return null
            return {
              reply: content,
              mode: "live" as const,
              suggestedOfferId: input.scorecard.recommendedOfferId
            }
          } catch {
            return null
          } finally {
            clearTimeout(timer)
          }
        }),
      createPaymentLink: (input) =>
        Effect.promise(async () => {
          if (input.quote.status !== "approved" || input.quote.amountUsd === null || input.quote.amountUsd <= 0) {
            return {
              ok: false as const,
              error: "Quote is not approved for self-serve USD checkout."
            }
          }
          const stripeKey = (env["SARAH_STRIPE_SECRET_KEY"] ?? env["STRIPE_SECRET_KEY"] ?? "").trim()
          if (!stripeKey) {
            return {
              ok: true as const,
              url: `${input.origin}/sarah/${encodeURIComponent(input.sessionToken)}?quote=${encodeURIComponent(input.quote.quoteRef)}`,
              mode: "dry_run" as const
            }
          }
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 8_000)
          try {
            const params = new URLSearchParams()
            params.set("mode", "payment")
            params.set("success_url", `${input.origin}/sarah/${encodeURIComponent(input.sessionToken)}?paid=1`)
            params.set("cancel_url", `${input.origin}/sarah/${encodeURIComponent(input.sessionToken)}?canceled=1`)
            params.set("customer_email", input.email)
            params.set("line_items[0][price_data][currency]", "usd")
            params.set("line_items[0][price_data][unit_amount]", String(Math.round(input.quote.amountUsd * 100)))
            params.set("line_items[0][price_data][product_data][name]", input.quote.offerTitle)
            params.set("line_items[0][price_data][product_data][description]", input.quote.summary)
            params.set("line_items[0][quantity]", "1")
            params.set("metadata[quote_ref]", input.quote.quoteRef)
            params.set("metadata[offer_id]", input.quote.offerId)
            params.set("metadata[prospect_ref]", input.prospectRef)
            if (input.company) params.set("metadata[company]", input.company)

            const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${stripeKey}`,
                "Content-Type": "application/x-www-form-urlencoded"
              },
              body: params.toString(),
              signal: controller.signal
            })
            if (!res.ok) {
              return {
                ok: false as const,
                error: `Stripe checkout session creation failed (HTTP ${res.status}).`
              }
            }
            const data = (await res.json()) as { readonly url?: unknown }
            if (typeof data.url !== "string" || !data.url.startsWith("https://")) {
              return {
                ok: false as const,
                error: "Stripe response did not include a valid checkout URL."
              }
            }
            return {
              ok: true as const,
              url: data.url,
              mode: "live" as const
            }
          } catch (err) {
            return {
              ok: false as const,
              error: err instanceof Error ? err.message : "Stripe checkout request failed."
            }
          } finally {
            clearTimeout(timer)
          }
        }),
      sendLeadOrBriefNotification: (input) =>
        Effect.promise(async () => {
          const resendKey = (env["SARAH_RESEND_API_KEY"] ?? env["RESEND_API_KEY"] ?? "").trim()
          const founderEmail = (env["SARAH_FOUNDER_EMAIL"] ?? "chris@openagents.com").trim()
          const fromEmail = (env["SARAH_FROM_EMAIL"] ?? "Sarah at OpenAgents <sarah@openagents.com>").trim()
          if (!resendKey) {
            return {
              emailedVisitor: false,
              notifiedFounder: false,
              mode: "dry_run" as const
            }
          }
          const sendOne = async (to: string, subject: string, text: string): Promise<boolean> => {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), 8_000)
            try {
              const res = await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${resendKey}`,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({ from: fromEmail, to: [to], subject, text }),
                signal: controller.signal
              })
              return res.ok
            } catch {
              return false
            } finally {
              clearTimeout(timer)
            }
          }

          const notifiedFounder = await sendOne(
            founderEmail,
            `[Sarah/${input.kind}] ${input.company ?? input.name ?? input.prospectRef}`,
            `${input.summary}\n\nContact: ${input.name ?? "unknown"} <${input.email ?? "none"}> (${input.company ?? "no company"})\nProspect Ref: ${input.prospectRef}\n\n---\n\n${input.briefMarkdown}`
          )
          const emailedVisitor =
            input.kind === "brief_requested" && input.email && input.email.includes("@")
              ? await sendOne(
                  input.email,
                  `Your OpenAgents Quantum Exposure & Hardening Brief${input.company ? ` (${input.company})` : ""}`,
                  input.briefMarkdown
                )
              : false
          return {
            emailedVisitor,
            notifiedFounder,
            mode: "live" as const
          }
        })
    })
  }

  static readonly layerSelfHost = Layer.sync(SarahHostedBroker, () =>
    SarahHostedBroker.makeSelfHost()
  )
}

// ---- 6. WorkspaceDatabaseProvisionerService (#14471) ----

export type WorkspaceDatabaseBackendKind = "sqlite_wal_local" | "neon_postgres" | "turso_libsql"

export interface WorkspaceDatabaseProvisionerServiceApi {
  readonly kind: WorkspaceDatabaseBackendKind
  readonly maxDatabasesPerScope: number
}

export class WorkspaceDatabaseProvisionerService extends Context.Service<
  WorkspaceDatabaseProvisionerService,
  WorkspaceDatabaseProvisionerServiceApi
>()("openagents/WorkspaceDatabaseProvisionerService") {
  static readonly makeSelfHost = (): WorkspaceDatabaseProvisionerServiceApi =>
    WorkspaceDatabaseProvisionerService.of({
      kind: "sqlite_wal_local",
      maxDatabasesPerScope: 64
    })

  static readonly layerSelfHost = Layer.sync(WorkspaceDatabaseProvisionerService, () =>
    WorkspaceDatabaseProvisionerService.makeSelfHost()
  )
}

// ---- 7. WorkspaceFunctionProvisionerService (#14472) ----

export type WorkspaceFunctionBackendKind = "local_isolated_process" | "gcp_cloud_run_private"

export interface WorkspaceFunctionProvisionerServiceApi {
  readonly kind: WorkspaceFunctionBackendKind
  readonly maxFunctionsPerScope: number
}

export class WorkspaceFunctionProvisionerService extends Context.Service<
  WorkspaceFunctionProvisionerService,
  WorkspaceFunctionProvisionerServiceApi
>()("openagents/WorkspaceFunctionProvisionerService") {
  static readonly makeSelfHost = (): WorkspaceFunctionProvisionerServiceApi =>
    WorkspaceFunctionProvisionerService.of({
      kind: "local_isolated_process",
      maxFunctionsPerScope: 128
    })

  static readonly layerSelfHost = Layer.sync(WorkspaceFunctionProvisionerService, () =>
    WorkspaceFunctionProvisionerService.makeSelfHost()
  )
}

// ---- 8. WorkspaceMachineProvisionerService (#14494) ----

export type WorkspaceMachineBackendProviderKind =
  | "local_confined_sandbox"
  | "gcp_cloud_run_jobs"
  | "pylon_gpu_mesh"

export interface WorkspaceMachineProvisionerServiceApi {
  readonly kind: WorkspaceMachineBackendProviderKind
  readonly maxMachinesPerScope: number
}

export class WorkspaceMachineProvisionerService extends Context.Service<
  WorkspaceMachineProvisionerService,
  WorkspaceMachineProvisionerServiceApi
>()("openagents/WorkspaceMachineProvisionerService") {
  static readonly makeSelfHost = (): WorkspaceMachineProvisionerServiceApi =>
    WorkspaceMachineProvisionerService.of({
      kind: "local_confined_sandbox",
      maxMachinesPerScope: 64
    })

  static readonly layerSelfHost = Layer.sync(WorkspaceMachineProvisionerService, () =>
    WorkspaceMachineProvisionerService.makeSelfHost()
  )
}

// ---- 9. WorkspaceWebsiteProvisionerService (#14495) ----

export type WorkspaceWebsiteBackendKind = "control_plane_embedded" | "edge_custom_domain"

export interface WorkspaceWebsiteProvisionerServiceApi {
  readonly kind: WorkspaceWebsiteBackendKind
  readonly maxWebsitesPerScope: number
}

export class WorkspaceWebsiteProvisionerService extends Context.Service<
  WorkspaceWebsiteProvisionerService,
  WorkspaceWebsiteProvisionerServiceApi
>()("openagents/WorkspaceWebsiteProvisionerService") {
  static readonly makeSelfHost = (): WorkspaceWebsiteProvisionerServiceApi =>
    WorkspaceWebsiteProvisionerService.of({
      kind: "control_plane_embedded",
      maxWebsitesPerScope: 64
    })

  static readonly layerSelfHost = Layer.sync(WorkspaceWebsiteProvisionerService, () =>
    WorkspaceWebsiteProvisionerService.makeSelfHost()
  )
}

export const SelfHostControlPlaneSeamsLive = Layer.mergeAll(
  WorkOSService.layerDisabled,
  AuthProviderService.layerOpenSelfHost,
  SandboxProvisionerService.layerOpenSelfHost,
  HostedQuotaAndAbusePolicy.layerSelfHost,
  HostedCatalogOverlay.layerSelfHost,
  SarahHostedBroker.layerSelfHost,
  WorkspaceDatabaseProvisionerService.layerSelfHost,
  WorkspaceFunctionProvisionerService.layerSelfHost,
  WorkspaceMachineProvisionerService.layerSelfHost,
  WorkspaceWebsiteProvisionerService.layerSelfHost
)
