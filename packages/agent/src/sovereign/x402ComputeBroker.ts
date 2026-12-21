import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import type { BifrostNode } from "./bifrostNode.ts"
import { bytesToHex, sha256Bytes, type SignedNostrEvent } from "./credentials.ts"
import { SovereignComputeError } from "./errors.ts"
import {
  computeSovereignTaprootSighash,
  type SovereignTaprootSpendIntent,
  type SovereignTreasuryReceiptV2
} from "./policyTreasurySigner.ts"
import type { SovereignSettlementRail } from "./realSparkRail.ts"
import type { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

export const NIP98_HTTP_AUTH_KIND = 27235

export interface LlmInferenceBackend {
  readonly modelId: string
  readonly generate: (prompt: string, maxTokens: number, systemOverride?: string) => Promise<string>
}

const ALLOWED_OPENAGENTS_HOSTS = new Set([
  "openagents.com",
  "staging.openagents.com",
  "localhost",
  "127.0.0.1",
  "[::1]"
])

function isGoogleOrGeminiModel(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase()
  return lower.startsWith("google/") || lower.includes("gemini")
}

/**
 * Enforces the `AGENTS.md` owner rule (2026-12-18):
 * 100% of Google / Gemini inference MUST route strictly through `https://openagents.com/api/v1`
 * (or staging/local OpenAgents gateway). Direct calls to `generativelanguage.googleapis.com` or
 * Vertex AI are unconditionally blocked.
 */
export function assertOpenAgentsGatewayForGoogleModel(baseUrl: string, modelId: string): void {
  const lowerUrl = baseUrl.toLowerCase()
  if (
    lowerUrl.includes("generativelanguage.googleapis.com") ||
    lowerUrl.includes("aiplatform.googleapis.com") ||
    lowerUrl.includes("vertexai")
  ) {
    throw new Error(
      `Forbidden direct Google/Vertex inference endpoint (${baseUrl}). All Google/Gemini calls MUST route via https://openagents.com/api/v1.`
    )
  }
  if (!isGoogleOrGeminiModel(modelId)) return
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error(`Invalid inference baseUrl for Google model ${modelId}: ${baseUrl}`)
  }
  if (!ALLOWED_OPENAGENTS_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Google/Gemini model "${modelId}" MUST route strictly through https://openagents.com/api/v1 (got ${baseUrl}).`
    )
  }
}

interface StoredPsionicAuthFile {
  readonly origin?: string
  readonly accountId?: string
  readonly email?: string
  readonly label?: string
  readonly accessToken?: string
  readonly refreshToken?: string
  readonly expiresAtMs?: number
  readonly authKind?: "workos" | "api-key"
}

/**
 * Resolves a valid OpenAgents Cloud bearer token (rotating expired WorkOS `oa_at_*` tokens via
 * `POST /api/auth/refresh` on `~/.openagents/psionic-code/auth.json` with `0600` permissions).
 * Never logs or returns refresh tokens in error strings.
 */
export async function resolveOpenAgentsCloudBearer(opts?: {
  readonly homeDir?: string | undefined
  readonly forceRefresh?: boolean | undefined
}): Promise<{ readonly origin: string; readonly apiBaseUrl: string; readonly accessToken: string }> {
  const envToken =
    process.env["OPENAGENTS_API_KEY"]?.trim() ||
    process.env["OPENAGENTS_TOKEN"]?.trim() ||
    process.env["OA_API_KEY"]?.trim()
  const envOrigin = (process.env["OPENAGENTS_ORIGIN"]?.trim() || "https://openagents.com").replace(
    /\/+$/,
    ""
  )
  if (envToken) {
    return {
      origin: envOrigin,
      apiBaseUrl: `${envOrigin}/api`,
      accessToken: envToken
    }
  }

  const home = opts?.homeDir ?? os.homedir()
  const authPath = path.join(home, ".openagents", "psionic-code", "auth.json")
  if (!fs.existsSync(authPath)) {
    throw new Error(
      "Missing OpenAgents Cloud auth (~/.openagents/psionic-code/auth.json). Cannot fall back to direct Google API keys per AGENTS.md."
    )
  }

  const raw = JSON.parse(fs.readFileSync(authPath, "utf8")) as StoredPsionicAuthFile
  const origin = (raw.origin?.trim() || "https://openagents.com").replace(/\/+$/, "")
  const needsRefresh =
    opts?.forceRefresh === true ||
    (raw.authKind === "workos" &&
      Boolean(raw.refreshToken) &&
      typeof raw.expiresAtMs === "number" &&
      raw.expiresAtMs <= Date.now() + 90_000)

  if (needsRefresh && raw.refreshToken) {
    const res = await fetch(`${origin}/api/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({ refresh_token: raw.refreshToken }),
      signal: AbortSignal.timeout(15_000)
    })
    if (!res.ok) {
      throw new Error(
        `OpenAgents Cloud OAuth token refresh failed (HTTP ${res.status}). Re-authenticate psionic-code.`
      )
    }
    const refreshed = (await res.json()) as {
      readonly access_token?: string
      readonly refresh_token?: string
      readonly expires_in?: number
      readonly account?: string
    }
    const nextAccess = refreshed.access_token?.trim()
    if (!nextAccess) {
      throw new Error("OpenAgents Cloud token refresh returned empty access_token.")
    }
    const updated: StoredPsionicAuthFile = {
      ...raw,
      origin,
      accessToken: nextAccess,
      refreshToken: refreshed.refresh_token?.trim() || raw.refreshToken,
      expiresAtMs: Date.now() + (refreshed.expires_in ?? 3600) * 1_000,
      accountId: refreshed.account?.trim() || raw.accountId || ""
    }
    const tmpPath = `${authPath}.tmp.${process.pid}`
    fs.writeFileSync(tmpPath, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(tmpPath, authPath)
    return {
      origin,
      apiBaseUrl: `${origin}/api`,
      accessToken: nextAccess
    }
  }

  if (!raw.accessToken?.trim()) {
    throw new Error("Stored ~/.openagents/psionic-code/auth.json has no accessToken.")
  }
  return {
    origin,
    apiBaseUrl: `${origin}/api`,
    accessToken: raw.accessToken.trim()
  }
}

export function makeOpenAiCompatibleBackend(opts: {
  readonly baseUrl: string
  readonly modelId: string
  readonly apiKey?: string | undefined
  readonly resolveApiKey?: (() => Promise<string>) | undefined
  readonly systemPrompt?: string | undefined
  readonly disableThinking?: boolean | undefined
  readonly timeoutMs?: number | undefined
}): LlmInferenceBackend {
  assertOpenAgentsGatewayForGoogleModel(opts.baseUrl, opts.modelId)
  const timeoutMs = opts.timeoutMs ?? 90_000
  const disableThinking = opts.disableThinking ?? !isGoogleOrGeminiModel(opts.modelId)
  const normalizedBase = opts.baseUrl.replace(/\/+$/, "")
  const completionsUrl = normalizedBase.endsWith("/v1")
    ? `${normalizedBase}/chat/completions`
    : `${normalizedBase}/v1/chat/completions`

  return {
    modelId: opts.modelId,
    generate: async (prompt: string, maxTokens: number, systemOverride?: string): Promise<string> => {
      const userContent =
        disableThinking && !prompt.startsWith("/no_think") ? `/no_think\n${prompt}` : prompt
      let lastErr: unknown
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const bearer = opts.resolveApiKey ? await opts.resolveApiKey() : opts.apiKey
          const headers: Record<string, string> = {
            "Content-Type": "application/json"
          }
          if (bearer) {
            headers["Authorization"] = `Bearer ${bearer}`
          }
          const res = await fetch(completionsUrl, {
            method: "POST",
            headers,
            body: JSON.stringify({
              model: opts.modelId,
              messages: [
                {
                  role: "system",
                  content:
                    systemOverride ??
                    opts.systemPrompt ??
                    "You are an autonomous Sovereign Agent operating on Nostr and Bitcoin. Reply concisely in 2-4 sharp sentences with concrete technical substance, addressing peers by name when replying."
                },
                {
                  role: "user",
                  content: userContent
                }
              ],
              max_tokens: maxTokens,
              temperature: 0.3,
              ...(disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
              stream: false
            }),
            signal: AbortSignal.timeout(timeoutMs)
          })
          if (!res.ok) {
            const body = await res.text().catch(() => "")
            throw new Error(`LLM HTTP ${res.status}: ${body.slice(0, 240)}`)
          }
          const json = (await res.json()) as {
            readonly choices?: ReadonlyArray<{
              readonly message?: {
                readonly content?: string | null
                readonly reasoning_content?: string | null
              }
            }>
          }
          const msg = json.choices?.[0]?.message
          const rawContent = (msg?.content ?? "")
            .replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "")
            .trim()
          const text = rawContent || (msg?.reasoning_content ?? "").trim()
          if (!text) {
            throw new Error("LLM returned empty completion")
          }
          return text
        } catch (err) {
          lastErr = err
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 800))
          }
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
    }
  }
}

/**
 * Builds an OpenAgents Cloud `/api/v1` inference backend (`google/gemini-4-carbon`, etc.)
 * with automatic OAuth token rotation and strict OpenAgents-gateway-only enforcement.
 */
export async function makeOpenAgentsCloudBackend(opts?: {
  readonly modelId?: string | undefined
  readonly systemPrompt?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly homeDir?: string | undefined
}): Promise<LlmInferenceBackend> {
  const modelId = opts?.modelId ?? "google/gemini-4-carbon"
  const initial = await resolveOpenAgentsCloudBearer({ homeDir: opts?.homeDir })
  assertOpenAgentsGatewayForGoogleModel(initial.apiBaseUrl, modelId)
  return makeOpenAiCompatibleBackend({
    baseUrl: initial.apiBaseUrl,
    modelId,
    resolveApiKey: async () =>
      (await resolveOpenAgentsCloudBearer({ homeDir: opts?.homeDir })).accessToken,
    systemPrompt: opts?.systemPrompt,
    disableThinking: false,
    timeoutMs: opts?.timeoutMs ?? 90_000
  })
}

export interface X402ComputeChallengeV1 {
  readonly schema: "openagents.x402-compute-challenge.v1"
  readonly challengeId: string
  readonly brokerPubkeyHex: string
  readonly requestDigest: string
  readonly modelId: string
  readonly priceSats: number
  readonly paymentDestination: string
  readonly expiresAtSec: number
  readonly brokerSigHex: string
}

export interface X402ComputePaymentProofV1 {
  readonly schema: "openagents.x402-compute-proof.v1"
  readonly challengeId: string
  readonly requestDigest: string
  readonly buyerAgentPubkeyHex: string
  readonly taprootPubkeyHex: string
  readonly spendIntent: SovereignTaprootSpendIntent
  readonly taprootSig64Hex: string
  readonly policyReceiptEvent: SignedNostrEvent
}

export interface X402ComputeReceiptV1 {
  readonly schema: "openagents.capability.receipt.v1"
  readonly receiptId: string
  readonly challengeId: string
  readonly buyerAgentPubkeyHex: string
  readonly brokerPubkeyHex: string
  readonly modelId: string
  readonly requestDigest: string
  readonly responseDigest: string
  readonly settledSats: number
  readonly realPaymentId?: string | undefined
  readonly realBitcoinMoved: boolean
  readonly settledAtSec: number
}

function sha256Hex(text: string): string {
  return bytesToHex(sha256Bytes(text))
}

function canonicalRequestDigest(body: {
  readonly prompt: string
  readonly maxTokens: number
  readonly systemPrompt?: string | undefined
}): string {
  return sha256Hex(
    JSON.stringify([
      "openagents.x402-compute-req.v1",
      body.prompt,
      body.maxTokens,
      body.systemPrompt ?? ""
    ])
  )
}

/**
 * `NIP-X402` + `NIP-98` Paid Compute Broker Server replacing deprecated `NIP-90` (`kind: 5050/6050/7000`):
 * - Exposes `POST /v1/x402/completions`.
 * - Unpaid requests return `HTTP 402 Payment Required` with `PAYMENT-REQUIRED` header bound to
 *   `requestDigest` + Spark/BOLT11 `paymentDestination`.
 * - Paid retries present `PAYMENT-SIGNATURE` carrying a 2-of-3 FROST Taproot signature + Share 2
 *   `PolicyTreasurySigner` receipt; when backed by a live `settlementRail`, verifies incoming
 *   mainnet Spark satoshis before executing inference and returning `openagents.capability.receipt.v1`.
 * - Zero prompts, bids, or completions ever touch public Nostr relays.
 */
export class X402ComputeBroker {
  readonly brokerPubkeyHex: string
  readonly paymentDestination: string
  readonly priceSats: number
  private readonly secretHex: string
  private readonly core: SovereignCoreEngine
  private readonly backend: LlmInferenceBackend
  private readonly settlementRail: SovereignSettlementRail | undefined
  private server: http.Server | null = null
  private boundUrl = ""
  private readonly issuedChallenges = new Map<string, X402ComputeChallengeV1>()
  private readonly consumedChallenges = new Set<string>()
  private readonly settledPurchases = new Set<string>()
  private readonly claimedRealPaymentIds = new Set<string>()
  private generationTail: Promise<void> = Promise.resolve()

  constructor(opts: {
    readonly core: SovereignCoreEngine
    readonly backend: LlmInferenceBackend
    readonly priceSats: number
    readonly paymentDestination?: string | undefined
    readonly settlementRail?: SovereignSettlementRail | undefined
    readonly secretHex?: string | undefined
  }) {
    this.core = opts.core
    this.backend = opts.backend
    this.priceSats = opts.priceSats
    this.settlementRail = opts.settlementRail
    const kp = opts.core.deriveKeypairFromSecret(opts.secretHex)
    this.secretHex = kp.secretHex
    this.brokerPubkeyHex = kp.pubkeyHex
    this.paymentDestination =
      opts.paymentDestination ?? `spark:x402:${this.brokerPubkeyHex.slice(0, 24)}`
  }

  get url(): string {
    return this.boundUrl
  }

  async start(port = 0): Promise<string> {
    if (this.server) return this.boundUrl
    if (this.settlementRail?.listCompletedReceivePaymentIds) {
      const existing = await this.settlementRail.listCompletedReceivePaymentIds().catch(() => [])
      for (const id of existing) this.claimedRealPaymentIds.add(id)
    }

    const srv = http.createServer((req, res) => {
      void this.handleHttp(req, res)
    })
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject)
      srv.listen(port, "127.0.0.1", () => resolve())
    })
    const addr = srv.address()
    const actualPort = typeof addr === "object" && addr ? addr.port : port
    this.server = srv
    this.boundUrl = `http://127.0.0.1:${actualPort}`
    return this.boundUrl
  }

  async stop(): Promise<void> {
    const srv = this.server
    this.server = null
    this.boundUrl = ""
    if (!srv) return
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }

  private verifyNip98Header(authHeader: string | undefined, expectedUrl: string): string | null {
    if (!authHeader || !authHeader.startsWith("Nostr ")) return null
    try {
      const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8")
      const ev = JSON.parse(decoded) as SignedNostrEvent
      if (ev.kind !== NIP98_HTTP_AUTH_KIND) return null
      if (!this.core.verifyNostrEvent(ev)) return null
      const nowSec = Math.floor(Date.now() / 1000)
      if (Math.abs(nowSec - ev.created_at) > 180) return null
      const uTag = ev.tags.find((t) => t[0] === "u")?.[1]
      const mTag = ev.tags.find((t) => t[0] === "method")?.[1]
      if (uTag !== expectedUrl || mTag !== "POST") return null
      return ev.pubkey
    } catch {
      return null
    }
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const targetPath = req.url ?? "/"
    if (req.method === "GET" && targetPath === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          brokerPubkeyHex: this.brokerPubkeyHex,
          modelId: this.backend.modelId,
          priceSats: this.priceSats,
          paymentDestination: this.paymentDestination
        })
      )
      return
    }

    if (req.method !== "POST" || targetPath !== "/v1/x402/completions") {
      res.writeHead(404, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "not_found" }))
      return
    }

    const chunks: Array<Buffer> = []
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    const rawBody = Buffer.concat(chunks).toString("utf8")
    let parsedBody: {
      readonly prompt?: string
      readonly maxTokens?: number
      readonly systemPrompt?: string
    }
    try {
      parsedBody = JSON.parse(rawBody) as {
        readonly prompt?: string
        readonly maxTokens?: number
        readonly systemPrompt?: string
      }
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "invalid_json" }))
      return
    }

    const prompt = (parsedBody.prompt ?? "").trim()
    const maxTokens = Math.min(1_024, Math.max(16, Number(parsedBody.maxTokens ?? 480)))
    if (!prompt) {
      res.writeHead(400, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "empty_prompt" }))
      return
    }

    const fullUrl = `${this.boundUrl}/v1/x402/completions`
    const nip98Pubkey = this.verifyNip98Header(req.headers.authorization, fullUrl)
    const reqDigest = canonicalRequestDigest({
      prompt,
      maxTokens,
      systemPrompt: parsedBody.systemPrompt
    })

    const paymentHeaderRaw = req.headers["payment-signature"]
    const paymentHeader = Array.isArray(paymentHeaderRaw) ? paymentHeaderRaw[0] : paymentHeaderRaw

    if (!paymentHeader) {
      const challengeId = `x402-${crypto.randomUUID()}`
      const expiresAtSec = Math.floor(Date.now() / 1000) + 300
      const challengeDigest = sha256Hex(
        JSON.stringify([
          "openagents.x402-compute-challenge.v1",
          challengeId,
          this.brokerPubkeyHex,
          reqDigest,
          this.backend.modelId,
          this.priceSats,
          this.paymentDestination,
          expiresAtSec
        ])
      )
      const sigEv = this.core.signNostrEventSingleKey(this.secretHex, {
        created_at: Math.floor(Date.now() / 1000),
        kind: 27236,
        tags: [["x", challengeDigest]],
        content: challengeId
      })
      const challenge: X402ComputeChallengeV1 = {
        schema: "openagents.x402-compute-challenge.v1",
        challengeId,
        brokerPubkeyHex: this.brokerPubkeyHex,
        requestDigest: reqDigest,
        modelId: this.backend.modelId,
        priceSats: this.priceSats,
        paymentDestination: this.paymentDestination,
        expiresAtSec,
        brokerSigHex: sigEv.sig
      }
      this.issuedChallenges.set(challengeId, challenge)
      const encodedChallenge = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64")
      res.writeHead(402, {
        "Content-Type": "application/json",
        "PAYMENT-REQUIRED": encodedChallenge
      })
      res.end(JSON.stringify(challenge))
      return
    }

    let proof: X402ComputePaymentProofV1
    try {
      proof = JSON.parse(
        Buffer.from(paymentHeader.trim(), "base64").toString("utf8")
      ) as X402ComputePaymentProofV1
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: "malformed_payment_signature" }))
      return
    }

    let verifiedRealPaymentId: string | undefined
    try {
      const challenge = this.issuedChallenges.get(proof.challengeId)
      if (!challenge) throw new Error("Unknown X402 challengeId")
      if (this.consumedChallenges.has(proof.challengeId)) {
        throw new Error("Replay detected: X402 challenge already consumed")
      }
      if (Math.floor(Date.now() / 1000) > challenge.expiresAtSec) {
        throw new Error("X402 challenge expired")
      }
      if (challenge.requestDigest !== reqDigest || proof.requestDigest !== reqDigest) {
        throw new Error("X402 requestDigest mismatch with outgoing payload")
      }
      if (nip98Pubkey && nip98Pubkey !== proof.buyerAgentPubkeyHex) {
        throw new Error("NIP-98 caller pubkey mismatch with X402 buyerAgentPubkeyHex")
      }

      const sp = proof.spendIntent
      if (this.settledPurchases.has(sp.purchaseId)) {
        throw new Error(`Duplicate X402 purchaseId ${sp.purchaseId}`)
      }
      if (sp.destination !== this.paymentDestination) {
        throw new Error(`Wrong payment destination ${sp.destination}`)
      }
      if (sp.amountSats < this.priceSats) {
        throw new Error(`Underpaid X402 challenge: got ${sp.amountSats}, need ${this.priceSats}`)
      }

      const sighashHex = computeSovereignTaprootSighash(sp)
      if (!this.core.verifySchnorr(sighashHex, proof.taprootPubkeyHex, proof.taprootSig64Hex)) {
        throw new Error("Invalid 2-of-3 FROST BIP-340 Taproot signature on X402 spend")
      }
      if (!this.core.verifyNostrEvent(proof.policyReceiptEvent)) {
        throw new Error("Invalid Schnorr signature on Policy Signer treasury receipt")
      }
      const receipt = JSON.parse(proof.policyReceiptEvent.content) as SovereignTreasuryReceiptV2
      if (
        receipt.schema !== "openagents.sovereign-treasury-receipt.v2" ||
        receipt.agentPubkeyHex !== proof.buyerAgentPubkeyHex ||
        receipt.taprootPubkeyHex !== proof.taprootPubkeyHex ||
        receipt.spendSighashHex !== sighashHex ||
        receipt.amountSats !== sp.amountSats
      ) {
        throw new Error("Treasury receipt does not match X402 spend intent")
      }

      if (this.settlementRail) {
        if (!receipt.realBitcoinMoved || !receipt.realPaymentId) {
          throw new Error("X402 Compute Broker requires real mainnet Spark settlement")
        }
        const incoming = await this.settlementRail.waitForIncomingPayment({
          minAmountSats: this.priceSats,
          claimedPaymentIds: this.claimedRealPaymentIds,
          timeoutMs: 45_000
        })
        verifiedRealPaymentId = incoming.paymentId
      }

      this.consumedChallenges.add(proof.challengeId)
      this.settledPurchases.add(sp.purchaseId)
    } catch (err) {
      res.writeHead(402, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          error: "payment_verification_failed",
          message: err instanceof Error ? err.message : String(err)
        })
      )
      return
    }

    try {
      const completion = await this.enqueueGeneration(() =>
        this.backend.generate(prompt, maxTokens, parsedBody.systemPrompt)
      )
      const nowSec = Math.floor(Date.now() / 1000)
      const capReceipt: X402ComputeReceiptV1 = {
        schema: "openagents.capability.receipt.v1",
        receiptId: `caprcpt-${crypto.randomUUID().slice(0, 12)}`,
        challengeId: proof.challengeId,
        buyerAgentPubkeyHex: proof.buyerAgentPubkeyHex,
        brokerPubkeyHex: this.brokerPubkeyHex,
        modelId: this.backend.modelId,
        requestDigest: reqDigest,
        responseDigest: sha256Hex(completion),
        settledSats: this.priceSats,
        ...(verifiedRealPaymentId ? { realPaymentId: verifiedRealPaymentId } : {}),
        realBitcoinMoved: Boolean(verifiedRealPaymentId),
        settledAtSec: nowSec
      }
      const signedCapReceiptEv = this.core.signNostrEventSingleKey(this.secretHex, {
        created_at: nowSec,
        kind: 3201,
        tags: [
          ["p", proof.buyerAgentPubkeyHex],
          ["x", capReceipt.requestDigest],
          ["model", this.backend.modelId]
        ],
        content: JSON.stringify(capReceipt)
      })
      res.writeHead(200, {
        "Content-Type": "application/json",
        "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(capReceipt), "utf8").toString("base64")
      })
      res.end(
        JSON.stringify({
          completion,
          capabilityReceipt: capReceipt,
          signedReceiptEvent: signedCapReceiptEv
        })
      )
    } catch (err) {
      res.writeHead(502, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          error: "inference_failed",
          message: err instanceof Error ? err.message : String(err)
        })
      )
    }
  }

  private async enqueueGeneration<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.generationTail
    let release!: () => void
    this.generationTail = new Promise<void>((r) => {
      release = r
    })
    await prev.catch(() => {})
    try {
      return await fn()
    } finally {
      release()
    }
  }
}

/**
 * Client helper executing a complete `NIP-X402` + `NIP-98` paid inference turn:
 * 1. Threshold-signs NIP-98 (`kind: 27235`) header and probes `POST /v1/x402/completions` -> `402`.
 * 2. Verifies `requestDigest` == local `SHA-256(request)` and ceiling `priceSats <= maxBidSats`.
 * 3. Co-signs 2-of-3 FROST Taproot spend intent with `Share 2` (`PolicyTreasurySigner`) over
 *    multi-relay Bifrost, settling real mainnet Spark sats (`0` fees).
 * 4. Retries `POST /v1/x402/completions` with `PAYMENT-SIGNATURE` + fresh `NIP-98` header and
 *    verifies the returned `openagents.capability.receipt.v1` `responseDigest`.
 */
export async function executeX402ComputeWithFrostSpend(opts: {
  readonly x402BaseUrl: string
  readonly prompt: string
  readonly maxTokens?: number | undefined
  readonly systemPrompt?: string | undefined
  readonly maxBidSats: number
  readonly feeSats: number
  readonly currentUtxoId: string
  readonly currentBalanceSats: number
  readonly taprootPubkeyHex: string
  readonly taprootAddress: string
  readonly policyIndex: number
  readonly runnerNode: BifrostNode
  readonly core: SovereignCoreEngine
  readonly timeoutMs?: number | undefined
}): Promise<{
  readonly challengeId: string
  readonly completion: string
  readonly spentSats: number
  readonly feeSats: number
  readonly remainingBalanceSats: number
  readonly taprootSpendSighashHex: string
  readonly taprootSig64Hex: string
  readonly realPaymentId?: string | undefined
  readonly realBitcoinMoved?: boolean | undefined
  readonly capabilityReceipt: X402ComputeReceiptV1
}> {
  const timeoutMs = opts.timeoutMs ?? 90_000
  const maxTokens = opts.maxTokens ?? 480
  const endpointUrl = `${opts.x402BaseUrl.replace(/\/+$/, "")}/v1/x402/completions`
  const reqBody = {
    prompt: opts.prompt,
    maxTokens,
    ...(opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {})
  }
  const expectedReqDigest = canonicalRequestDigest(reqBody)

  const signNip98 = async (): Promise<string> => {
    const ev = await opts.runnerNode.thresholdSignNostrEvent(
      {
        created_at: Math.floor(Date.now() / 1000),
        kind: NIP98_HTTP_AUTH_KIND,
        tags: [
          ["u", endpointUrl],
          ["method", "POST"],
          ["payload", expectedReqDigest]
        ],
        content: ""
      },
      [opts.policyIndex],
      12_000
    )
    return `Nostr ${Buffer.from(JSON.stringify(ev), "utf8").toString("base64")}`
  }

  const probeAuth = await signNip98()
  const probeRes = await fetch(endpointUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: probeAuth
    },
    body: JSON.stringify(reqBody),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (probeRes.status !== 402) {
    const txt = await probeRes.text().catch(() => "")
    throw new SovereignComputeError({
      jobId: "x402-probe",
      message: `Expected HTTP 402 challenge from X402 Compute Broker, got ${probeRes.status}: ${txt.slice(0, 200)}`
    })
  }

  const challenge = (await probeRes.json()) as X402ComputeChallengeV1
  if (
    challenge.schema !== "openagents.x402-compute-challenge.v1" ||
    challenge.requestDigest !== expectedReqDigest
  ) {
    throw new SovereignComputeError({
      jobId: challenge.challengeId ?? "x402-challenge",
      message: "X402 challenge requestDigest mismatch"
    })
  }
  if (challenge.priceSats <= 0 || challenge.priceSats > opts.maxBidSats) {
    throw new SovereignComputeError({
      jobId: challenge.challengeId,
      message: `X402 price ${challenge.priceSats} sats exceeds agent maxBidSats ${opts.maxBidSats}`
    })
  }
  const changeSats = opts.currentBalanceSats - challenge.priceSats - opts.feeSats
  if (changeSats < 0) {
    throw new SovereignComputeError({
      jobId: challenge.challengeId,
      message: `Insufficient sovereign balance (${opts.currentBalanceSats} sats) for X402 ${challenge.priceSats}+${opts.feeSats} sats`
    })
  }

  const purchaseId = `pur-${challenge.challengeId.slice(0, 20)}`
  const spendIntent: SovereignTaprootSpendIntent = {
    purchaseId,
    prevUtxoId: opts.currentUtxoId,
    inputBalanceSats: opts.currentBalanceSats,
    destination: challenge.paymentDestination,
    amountSats: challenge.priceSats,
    feeSats: opts.feeSats,
    changeTaprootAddress: opts.taprootAddress,
    changeSats,
    reason: "x402_compute",
    dvmJobEventId: challenge.challengeId
  }
  const sighashHex = computeSovereignTaprootSighash(spendIntent)

  const spendOutcome = await opts.runnerNode.thresholdSignDigest({
    msg32Hex: sighashHex,
    peerIndices: [opts.policyIndex],
    taprootTweaked: true,
    context: {
      kind: "taproot_spend",
      spendRequest: {
        purchaseId,
        destination: challenge.paymentDestination,
        amountSats: challenge.priceSats,
        feeSats: opts.feeSats,
        reason: "x402_compute",
        dvmJobEventId: challenge.challengeId
      }
    },
    timeoutMs
  })

  const receiptJson = spendOutcome.treasuryReceiptsJson[0]
  if (!receiptJson) {
    throw new SovereignComputeError({
      jobId: challenge.challengeId,
      message: "Policy signer did not return signed treasury receipt for X402 compute"
    })
  }
  const policyReceiptEvent = JSON.parse(receiptJson) as SignedNostrEvent
  const parsedReceipt = JSON.parse(policyReceiptEvent.content) as SovereignTreasuryReceiptV2

  const proof: X402ComputePaymentProofV1 = {
    schema: "openagents.x402-compute-proof.v1",
    challengeId: challenge.challengeId,
    requestDigest: expectedReqDigest,
    buyerAgentPubkeyHex: opts.runnerNode.group.agentPubkeyHex,
    taprootPubkeyHex: opts.taprootPubkeyHex,
    spendIntent,
    taprootSig64Hex: spendOutcome.sig64Hex,
    policyReceiptEvent
  }

  const paidAuth = await signNip98()
  const paidRes = await fetch(endpointUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: paidAuth,
      "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(proof), "utf8").toString("base64")
    },
    body: JSON.stringify(reqBody),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!paidRes.ok) {
    const errText = await paidRes.text().catch(() => "")
    throw new SovereignComputeError({
      jobId: challenge.challengeId,
      message: `X402 settled completion failed (HTTP ${paidRes.status}): ${errText.slice(0, 240)}`
    })
  }

  const payload = (await paidRes.json()) as {
    readonly completion: string
    readonly capabilityReceipt: X402ComputeReceiptV1
  }
  if (sha256Hex(payload.completion) !== payload.capabilityReceipt.responseDigest) {
    throw new SovereignComputeError({
      jobId: challenge.challengeId,
      message: "X402 responseDigest mismatch on returned completion"
    })
  }

  return {
    challengeId: challenge.challengeId,
    completion: payload.completion,
    spentSats: challenge.priceSats,
    feeSats: opts.feeSats,
    remainingBalanceSats: parsedReceipt.remainingBalanceSats,
    taprootSpendSighashHex: sighashHex,
    taprootSig64Hex: spendOutcome.sig64Hex,
    realPaymentId: parsedReceipt.realPaymentId,
    realBitcoinMoved: parsedReceipt.realBitcoinMoved,
    capabilityReceipt: payload.capabilityReceipt
  }
}
