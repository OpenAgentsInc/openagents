// Firm reason: 6 (Short-lived 6-digit / QR pairing store backed by Effect Ref + Clock + Context.Service #14351 #14510).
import { Clock, Context, Effect, Layer, Ref } from "effect"
import crypto from "node:crypto"

export const PAIRING_TTL_MS = 5 * 60 * 1_000
const MAX_ACTIVE_PAIRINGS = 1_000

export interface DesktopPairingInitInput {
  readonly hostname?: string | undefined
  readonly platform?: string | undefined
  readonly arch?: string | undefined
  readonly workspaceRoots?: ReadonlyArray<string> | undefined
  readonly localOrigin?: string | undefined
  readonly p2pEndpointId?: string | undefined
}

export interface DesktopPairingApprovedCredentials {
  readonly accountId: string
  readonly token: string
  readonly origin: string
  readonly expiresAtMs: number
  readonly command: string
  readonly approvedAtMs: number
}

interface DesktopPairingRecord {
  readonly code: string
  readonly pollToken: string
  readonly createdAtMs: number
  readonly expiresAtMs: number
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly workspaceRoots: ReadonlyArray<string>
  readonly localOrigin: string | null
  readonly p2pEndpointId: string | null
  approved: DesktopPairingApprovedCredentials | null
  claimed: boolean
}

export interface DesktopPairingInitResult {
  readonly code: string
  readonly formattedCode: string
  readonly pollToken: string
  readonly qrPayload: string
  readonly expiresAtMs: number
}

export type DesktopPairingApproveResult =
  | { readonly ok: true; readonly hostname: string; readonly expiresAtMs: number }
  | { readonly ok: false; readonly status: number; readonly error: string }

export type DesktopPairingClaimResult =
  | { readonly status: "pending"; readonly expiresAtMs: number }
  | {
      readonly status: "approved"
      readonly token: string
      readonly origin: string
      readonly expiresAtMs: number
      readonly command: string
    }
  | { readonly status: "expired" | "not_found"; readonly error: string }

export const normalizePairingCode = (raw: string): string =>
  raw.replace(/[^0-9]/g, "").slice(0, 6)

export const formatPairingCode = (code: string): string =>
  code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code

export const buildPairingQrPayload = (opts: {
  readonly code: string
  readonly origin: string
  readonly localOrigin?: string | null | undefined
  readonly p2pEndpointId?: string | null | undefined
}): string => {
  const params = new URLSearchParams({
    code: opts.code,
    origin: opts.origin
  })
  if (opts.localOrigin && opts.localOrigin.trim().length > 0) {
    params.set("localOrigin", opts.localOrigin.trim())
  }
  if (opts.p2pEndpointId && opts.p2pEndpointId.trim().length > 0) {
    params.set("endpointId", opts.p2pEndpointId.trim())
  }
  return `openagents://pair?${params.toString()}`
}

interface PairingStoreState {
  readonly byCode: Map<string, DesktopPairingRecord>
  readonly byPollToken: Map<string, DesktopPairingRecord>
}

export class DesktopPairingStore {
  private readonly stateRef: Ref.Ref<PairingStoreState>

  constructor(stateRef?: Ref.Ref<PairingStoreState>) {
    this.stateRef =
      stateRef ??
      Ref.makeUnsafe<PairingStoreState>({
        byCode: new Map(),
        byPollToken: new Map()
      })
  }

  static readonly make: Effect.Effect<DesktopPairingStore> = Effect.map(
    Ref.make<PairingStoreState>({
      byCode: new Map(),
      byPollToken: new Map()
    }),
    (stateRef) => new DesktopPairingStore(stateRef)
  )

  private get byCode(): Map<string, DesktopPairingRecord> {
    return Ref.getUnsafe(this.stateRef).byCode
  }

  private get byPollToken(): Map<string, DesktopPairingRecord> {
    return Ref.getUnsafe(this.stateRef).byPollToken
  }

  private pruneExpired(nowMs: number): void {
    for (const [code, rec] of this.byCode) {
      if (rec.expiresAtMs <= nowMs || rec.claimed) {
        this.byCode.delete(code)
        this.byPollToken.delete(rec.pollToken)
      }
    }
  }

  initPairing(
    input: DesktopPairingInitInput,
    opts: { readonly origin: string; readonly nowMs?: number | undefined }
  ): DesktopPairingInitResult {
    const nowMs = opts.nowMs ?? Date.now()
    this.pruneExpired(nowMs)
    if (this.byCode.size >= MAX_ACTIVE_PAIRINGS) {
      // Evict oldest pending record so legitimate pairing cannot be starved
      let oldest: DesktopPairingRecord | null = null
      for (const rec of this.byCode.values()) {
        if (!oldest || rec.createdAtMs < oldest.createdAtMs) oldest = rec
      }
      if (oldest) {
        this.byCode.delete(oldest.code)
        this.byPollToken.delete(oldest.pollToken)
      }
    }

    let code = ""
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0")
      if (!this.byCode.has(candidate)) {
        code = candidate
        break
      }
    }
    if (!code) {
      code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0")
    }
    const pollToken = crypto.randomBytes(32).toString("hex")
    const expiresAtMs = nowMs + PAIRING_TTL_MS
    const localOrigin =
      typeof input.localOrigin === "string" &&
      (input.localOrigin.trim().startsWith("http://") || input.localOrigin.trim().startsWith("https://"))
        ? input.localOrigin.trim().replace(/\/+$/, "")
        : null
    const p2pEndpointId =
      typeof input.p2pEndpointId === "string" && input.p2pEndpointId.trim().length > 0
        ? input.p2pEndpointId.trim()
        : null
    const record: DesktopPairingRecord = {
      code,
      pollToken,
      createdAtMs: nowMs,
      expiresAtMs,
      hostname: (input.hostname ?? "").trim().slice(0, 128),
      platform: (input.platform ?? "").trim().slice(0, 32),
      arch: (input.arch ?? "").trim().slice(0, 32),
      workspaceRoots: (input.workspaceRoots ?? [])
        .filter((r): r is string => typeof r === "string" && r.trim().length > 0)
        .slice(0, 16),
      localOrigin,
      p2pEndpointId,
      approved: null,
      claimed: false
    }
    this.byCode.set(code, record)
    this.byPollToken.set(pollToken, record)
    return {
      code,
      formattedCode: formatPairingCode(code),
      pollToken,
      qrPayload: buildPairingQrPayload({
        code,
        origin: opts.origin,
        localOrigin,
        p2pEndpointId
      }),
      expiresAtMs
    }
  }

  approvePairing(
    rawCode: string,
    credentials: Omit<DesktopPairingApprovedCredentials, "approvedAtMs">,
    nowMs = Date.now()
  ): DesktopPairingApproveResult {
    this.pruneExpired(nowMs)
    const code = normalizePairingCode(rawCode)
    if (code.length !== 6) {
      return { ok: false, status: 400, error: "Enter a 6-digit pairing code." }
    }
    const rec = this.byCode.get(code)
    if (!rec) {
      return { ok: false, status: 404, error: "Pairing code expired or not found." }
    }
    if (rec.expiresAtMs <= nowMs) {
      this.byCode.delete(code)
      this.byPollToken.delete(rec.pollToken)
      return { ok: false, status: 410, error: "Pairing code expired." }
    }
    if (rec.approved !== null) {
      return { ok: false, status: 409, error: "Pairing code already approved." }
    }
    rec.approved = {
      ...credentials,
      approvedAtMs: nowMs
    }
    return {
      ok: true,
      hostname: rec.hostname || "Desktop",
      expiresAtMs: rec.expiresAtMs
    }
  }

  claimPairing(rawPollToken: string, nowMs = Date.now()): DesktopPairingClaimResult {
    this.pruneExpired(nowMs)
    const pollToken = rawPollToken.trim()
    if (!pollToken) {
      return { status: "not_found", error: "Missing pairing poll token." }
    }
    const rec = this.byPollToken.get(pollToken)
    if (!rec) {
      return { status: "not_found", error: "Pairing session expired or not found." }
    }
    if (rec.expiresAtMs <= nowMs) {
      this.byCode.delete(rec.code)
      this.byPollToken.delete(pollToken)
      return { status: "expired", error: "Pairing session expired." }
    }
    if (!rec.approved) {
      return { status: "pending", expiresAtMs: rec.expiresAtMs }
    }
    rec.claimed = true
    this.byCode.delete(rec.code)
    this.byPollToken.delete(pollToken)
    return {
      status: "approved",
      token: rec.approved.token,
      origin: rec.approved.origin,
      expiresAtMs: rec.approved.expiresAtMs,
      command: rec.approved.command
    }
  }

  readonly initPairingEffect = Effect.fn("DesktopPairingStore.initPairing")(
    function*(
      this: DesktopPairingStore,
      input: DesktopPairingInitInput,
      opts: { readonly origin: string }
    ) {
      const nowMs = yield* Clock.currentTimeMillis
      return this.initPairing(input, { origin: opts.origin, nowMs })
    }
  )

  readonly approvePairingEffect = Effect.fn("DesktopPairingStore.approvePairing")(
    function*(
      this: DesktopPairingStore,
      rawCode: string,
      credentials: Omit<DesktopPairingApprovedCredentials, "approvedAtMs">
    ) {
      const nowMs = yield* Clock.currentTimeMillis
      return this.approvePairing(rawCode, credentials, nowMs)
    }
  )

  readonly claimPairingEffect = Effect.fn("DesktopPairingStore.claimPairing")(
    function*(this: DesktopPairingStore, rawPollToken: string) {
      const nowMs = yield* Clock.currentTimeMillis
      return this.claimPairing(rawPollToken, nowMs)
    }
  )
}

export class DesktopPairingStoreService extends Context.Service<
  DesktopPairingStoreService,
  DesktopPairingStore
>()("@openagentsinc/web/DesktopPairingStoreService") {
  static readonly layer: Layer.Layer<DesktopPairingStoreService> = Layer.effect(
    DesktopPairingStoreService,
    DesktopPairingStore.make
  )
}

export const defaultDesktopPairingStore = new DesktopPairingStore()
