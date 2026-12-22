import crypto from "node:crypto"
import fs from "node:fs"
import fsPromises from "node:fs/promises"
import path from "node:path"
import * as Schema from "effect/Schema"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  EXPLORER_MAX_MEMO_CHARS,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  ExplorerConservationError,
  ExplorerTxAttestationV1Schema,
  isSovereignOrProtocolPoolActorKey,
  scrubExplorerText,
  type ExplorerDisclosureLevel,
  type ExplorerProofRef,
  type ExplorerRail,
  type ExplorerReporterRole,
  type ExplorerTxAttestationV1,
  type ExplorerTxKind,
  type ExplorerWorkMetricValue
} from "@openagentsinc/shared/explorer.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { readAgentEnvString } from "../agentEnvConfig.ts"
import type { FetchLike } from "../client/psionicClient.ts"
import { createAsyncMutex, executeSovereignFetch } from "./asyncRuntime.ts"
import type { SignedNostrEvent, UnsignedNostrEvent } from "./credentials.ts"
import { MultiRelayPool } from "./multiRelayPool.ts"
import type { NostrRelayLike } from "./nostrRelayClient.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

export const EXPLORER_OUTBOX_FILENAME = "explorer-outbox.jsonl" as const
export const EXPLORER_OUTBOX_CURSOR_FILENAME = "explorer-outbox.cursor.json" as const
export const EXPLORER_ATTESTATION_NOSTR_KIND = 3191 as const
export const EXPLORER_ATTESTATION_WIRE_TAG = "oa:explorer-tx:v1" as const
export const EXPLORER_OUTBOX_MAX_BATCH_SIZE = 50 as const
export const EXPLORER_OUTBOX_DEFAULT_TIMEOUT_MS = 15_000 as const

const NIP98_AUTH_KIND = 27235
const MAX_CURSOR_RETAINED_KEYS = 10_000

const DISCLOSURE_SEVERITY: Readonly<Record<ExplorerDisclosureLevel, number>> = {
  L0_public_full: 0,
  L1_public_pseudonymous: 1,
  L2_public_redacted: 2,
  L3_aggregate_only: 3
}

export function coarsestExplorerDisclosure(
  ...levels: ReadonlyArray<ExplorerDisclosureLevel | undefined>
): ExplorerDisclosureLevel {
  let current: ExplorerDisclosureLevel = "L0_public_full"
  for (const level of levels) {
    if (level && DISCLOSURE_SEVERITY[level] > DISCLOSURE_SEVERITY[current]) {
      current = level
    }
  }
  return current
}

export interface ExplorerOutboxCursorV1 {
  readonly schema: "openagents.explorer.outbox-cursor.v1"
  readonly flushedCount: number
  readonly flushedAnchorKeys: ReadonlyArray<string>
  readonly updatedAtMs: number
}

export interface SovereignExplorerOutboxStats {
  readonly outboxPendingCount: number
  readonly outboxFlushedCount: number
  readonly consecutiveFlushFailures: number
  readonly lastFlushError: string | null
}

export interface SovereignExplorerFlushResult {
  readonly flushed: number
  readonly pending: number
  readonly lastStatus: number | null
  readonly error?: string | undefined
}

export interface ExplorerAttestationRecordInput {
  readonly settlementAnchorKey: string
  readonly parentTxId?: string | null | undefined
  readonly txKind: ExplorerTxKind
  readonly rail: ExplorerRail
  readonly disclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly reporterRole: ExplorerReporterRole
  readonly reporterPubkeyHex?: string | undefined
  readonly payerActorKey: string
  readonly payeeActorKey: string
  readonly payerDisclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly payeeDisclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly amountMsat: number
  readonly feeMsat: number
  readonly amountUsdMicros?: number | undefined
  readonly settledAtMs: number
  readonly workKind: string
  readonly artifactKey: string | null
  readonly artifactLabel?: string | null | undefined
  readonly memo: string | null
  readonly workMetrics?: Readonly<Record<string, ExplorerWorkMetricValue>> | undefined
  readonly proofs: ReadonlyArray<ExplorerProofRef>
  readonly nostrSigEvent?: unknown | null | undefined
  readonly extraSovereignActorKeys?: ReadonlySet<string> | undefined
}

export interface SovereignExplorerOutboxOptions {
  readonly stateDir?: string | undefined
  readonly ingestUrl?: string | undefined
  readonly explorerOrigin?: string | undefined
  readonly enableRemoteFlush?: boolean | undefined
  readonly signingSecretHex?: string | undefined
  readonly signNostrEvent?:
    | ((
        template: Omit<UnsignedNostrEvent, "pubkey">
      ) => Promise<SignedNostrEvent> | SignedNostrEvent)
    | undefined
  readonly bearerToken?:
    | string
    | (() => Promise<string | undefined> | string | undefined)
    | undefined
  readonly relay?: NostrRelayLike | undefined
  readonly core?: SovereignCoreEngine | undefined
  readonly fetch?: FetchLike | undefined
  readonly batchSize?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly baseBackoffMs?: number | undefined
  readonly maxBackoffMs?: number | undefined
  readonly autoFlush?: boolean | undefined
  readonly now?: (() => number) | undefined
}

export function resolveExplorerIngestUrl(opts?: {
  readonly ingestUrl?: string | undefined
  readonly explorerOrigin?: string | undefined
  readonly enableRemoteFlush?: boolean | undefined
}): string | null {
  if (opts?.enableRemoteFlush === false) {
    return null
  }
  const normalizeTarget = (raw: string): string => {
    const trimmed = raw.trim().replace(/\/+$/, "")
    if (!trimmed) return ""
    try {
      const parsed = new URL(trimmed)
      if (parsed.pathname === "" || parsed.pathname === "/") {
        return `${parsed.origin}/api/v1/explorer/ingest`
      }
      return trimmed
    } catch {
      return `${trimmed}/api/v1/explorer/ingest`
    }
  }
  if (opts?.ingestUrl?.trim()) {
    return normalizeTarget(opts.ingestUrl)
  }
  if (opts?.explorerOrigin?.trim()) {
    return `${opts.explorerOrigin.trim().replace(/\/+$/, "")}/api/v1/explorer/ingest`
  }
  if (opts?.enableRemoteFlush !== true) {
    return null
  }
  const envIngestUrl = readAgentEnvString("OA_EXPLORER_INGEST_URL")
  if (envIngestUrl) {
    return normalizeTarget(envIngestUrl)
  }
  const envOrigin =
    readAgentEnvString("OPENAGENTS_API_ORIGIN") ??
    readAgentEnvString("OPENAGENTS_ORIGIN") ??
    "https://openagents.com"
  return `${envOrigin.trim().replace(/\/+$/, "")}/api/v1/explorer/ingest`
}

async function appendLineFsync0600(filePath: string, line: string): Promise<void> {
  const dir = path.dirname(filePath)
  await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 })
  const fh = await fsPromises.open(filePath, "a", 0o600)
  try {
    await fh.write(`${line}\n`, undefined, "utf8")
    await fh.sync()
  } finally {
    await fh.close()
  }
}

async function writeAtomicFsync0600(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath)
  await fsPromises.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`
  const fh = await fsPromises.open(tmpPath, "w", 0o600)
  try {
    await fh.write(content, undefined, "utf8")
    await fh.sync()
  } finally {
    await fh.close()
  }
  await fsPromises.rename(tmpPath, filePath)
}

const decodeAttestationSync = Schema.decodeUnknownSync(ExplorerTxAttestationV1Schema)

/**
 * Crash-Safe Channel 2 Explorer Attestation Outbox (`#15020`, `INV-EXP-06`, `INV-EXP-07`):
 * - Appends signed `openagents.explorer.tx-attestation.v1` JSONL lines to `<stateDir>/explorer-outbox.jsonl`
 *   (`0o600`, `fsync` before returning) with an automatic in-memory fallback when `stateDir` is omitted.
 * - Deduplicates queued and already-flushed `settlementAnchorKey`s against `<stateDir>/explorer-outbox.cursor.json`.
 * - Flushes batches (`<= 50` attestations/POST, `15s` timeout, exponential backoff without blocking settlement)
 *   authenticated via `NIP-98` (`kind: 27235`, `Authorization: Nostr <base64>`) or configured Bearer token.
 * - Broadcasts `kind: 3191` (`["t", "oa:explorer-tx:v1"]`) to `MultiRelayPool` / `NostrRelayLike` **strictly**
 *   when effective `disclosureLevel === "L0_public_full"` (never leaking `L1`–`L3` legs onto public relays).
 */
export class SovereignExplorerOutbox {
  readonly stateDir: string | null
  readonly outboxPath: string | null
  readonly cursorPath: string | null
  readonly ingestUrl: string | null
  readonly batchSize: number
  readonly timeoutMs: number
  readonly baseBackoffMs: number
  readonly maxBackoffMs: number

  private readonly core: SovereignCoreEngine
  private readonly signingSecretHex: string | undefined
  private readonly derivedSignerPubkeyHex: string | undefined
  private readonly signNostrEventFn:
    | ((
        template: Omit<UnsignedNostrEvent, "pubkey">
      ) => Promise<SignedNostrEvent> | SignedNostrEvent)
    | undefined
  private readonly bearerToken:
    | string
    | (() => Promise<string | undefined> | string | undefined)
    | undefined
  private relay: NostrRelayLike | undefined
  private readonly customFetch: FetchLike | undefined
  private readonly autoFlush: boolean
  private readonly now: () => number

  private readonly writeMutex = createAsyncMutex("sovereign/explorerOutbox:write")
  private readonly flushMutex = createAsyncMutex("sovereign/explorerOutbox:flush")

  private readonly pendingQueue: Array<ExplorerTxAttestationV1> = []
  private readonly pendingKeys = new Set<string>()
  private readonly flushedKeys = new Set<string>()
  private readonly flushedKeyOrder: Array<string> = []
  private flushedCount = 0
  private consecutiveFailures = 0
  private lastFlushError: string | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  constructor(opts?: SovereignExplorerOutboxOptions) {
    this.core = opts?.core ?? SovereignCoreEngine.loadSync()
    this.stateDir = opts?.stateDir?.trim() ? opts.stateDir.trim() : null
    this.outboxPath = this.stateDir ? path.join(this.stateDir, EXPLORER_OUTBOX_FILENAME) : null
    this.cursorPath = this.stateDir
      ? path.join(this.stateDir, EXPLORER_OUTBOX_CURSOR_FILENAME)
      : null
    this.ingestUrl = resolveExplorerIngestUrl({
      ingestUrl: opts?.ingestUrl,
      explorerOrigin: opts?.explorerOrigin,
      enableRemoteFlush: opts?.enableRemoteFlush
    })
    this.batchSize = Math.min(
      EXPLORER_OUTBOX_MAX_BATCH_SIZE,
      Math.max(1, Math.floor(opts?.batchSize ?? EXPLORER_OUTBOX_MAX_BATCH_SIZE))
    )
    this.timeoutMs = Math.max(500, Math.floor(opts?.timeoutMs ?? EXPLORER_OUTBOX_DEFAULT_TIMEOUT_MS))
    this.baseBackoffMs = Math.max(25, Math.floor(opts?.baseBackoffMs ?? 500))
    this.maxBackoffMs = Math.max(
      this.baseBackoffMs,
      Math.floor(opts?.maxBackoffMs ?? 30_000)
    )
    this.signingSecretHex = opts?.signingSecretHex?.trim()
      ? opts.signingSecretHex.trim().toLowerCase()
      : undefined
    this.derivedSignerPubkeyHex = this.signingSecretHex
      ? this.core.deriveKeypairFromSecret(this.signingSecretHex).pubkeyHex
      : undefined
    this.signNostrEventFn = opts?.signNostrEvent
    this.bearerToken = opts?.bearerToken
    this.relay = opts?.relay
    this.customFetch = opts?.fetch
    this.autoFlush = opts?.autoFlush ?? true
    this.now = opts?.now ?? Date.now

    if (this.stateDir) {
      this.hydrateFromDiskSync()
      if (this.autoFlush && this.ingestUrl && this.pendingQueue.length > 0) {
        this.scheduleFlush(0)
      }
    }
  }

  hasRelay(): boolean {
    return this.relay !== undefined
  }

  setRelay(relay: NostrRelayLike | undefined): void {
    this.relay = relay
  }

  getStats(): SovereignExplorerOutboxStats {
    return {
      outboxPendingCount: this.pendingQueue.length,
      outboxFlushedCount: this.flushedCount,
      consecutiveFlushFailures: this.consecutiveFailures,
      lastFlushError: this.lastFlushError
    }
  }

  getPendingAttestations(): ReadonlyArray<ExplorerTxAttestationV1> {
    return [...this.pendingQueue]
  }

  hasAnchorKey(settlementAnchorKey: string): boolean {
    const key = settlementAnchorKey.trim()
    return this.pendingKeys.has(key) || this.flushedKeys.has(key)
  }

  private hydrateFromDiskSync(): void {
    if (!this.cursorPath || !this.outboxPath) return
    if (fs.existsSync(this.cursorPath)) {
      try {
        const rawCursor = JSON.parse(
          fs.readFileSync(this.cursorPath, "utf8")
        ) as Partial<ExplorerOutboxCursorV1>
        if (Array.isArray(rawCursor.flushedAnchorKeys)) {
          for (const k of rawCursor.flushedAnchorKeys) {
            if (typeof k === "string" && k.trim().length > 0 && !this.flushedKeys.has(k)) {
              this.flushedKeys.add(k)
              this.flushedKeyOrder.push(k)
            }
          }
        }
        if (typeof rawCursor.flushedCount === "number" && Number.isInteger(rawCursor.flushedCount)) {
          this.flushedCount = Math.max(this.flushedKeys.size, rawCursor.flushedCount)
        } else {
          this.flushedCount = this.flushedKeys.size
        }
      } catch (err) {
        recordNonFatalError("sovereign/explorerOutbox", err, "hydrate-cursor")
      }
    }

    if (fs.existsSync(this.outboxPath)) {
      try {
        const rawLines = fs.readFileSync(this.outboxPath, "utf8").split("\n")
        for (const rawLine of rawLines) {
          const trimmed = rawLine.trim()
          if (!trimmed) continue
          try {
            const parsed = decodeAttestationSync(JSON.parse(trimmed))
            const anchor = parsed.settlementAnchorKey.trim()
            if (this.flushedKeys.has(anchor) || this.pendingKeys.has(anchor)) {
              continue
            }
            this.pendingKeys.add(anchor)
            this.pendingQueue.push(parsed)
          } catch (lineErr) {
            recordNonFatalError("sovereign/explorerOutbox", lineErr, "hydrate-jsonl-line")
          }
        }
      } catch (err) {
        recordNonFatalError("sovereign/explorerOutbox", err, "hydrate-outbox")
      }
    }
  }

  private async signTemplate(
    template: Omit<UnsignedNostrEvent, "pubkey">
  ): Promise<SignedNostrEvent | null> {
    if (this.signNostrEventFn) {
      return await this.signNostrEventFn(template)
    }
    if (this.signingSecretHex) {
      return this.core.signNostrEventSingleKey(this.signingSecretHex, template)
    }
    return null
  }

  async record(input: ExplorerAttestationRecordInput): Promise<{
    readonly attestation: ExplorerTxAttestationV1
    readonly deduplicated: boolean
    readonly relayPublished: boolean
  }> {
    const payerDisc = input.payerDisclosureLevel ?? "L0_public_full"
    const payeeDisc = input.payeeDisclosureLevel ?? input.disclosureLevel ?? "L0_public_full"
    const effectiveDisclosure = coarsestExplorerDisclosure(
      input.disclosureLevel,
      payerDisc,
      payeeDisc
    )

    if (
      isSovereignOrProtocolPoolActorKey(input.payerActorKey, input.extraSovereignActorKeys) &&
      payerDisc !== "L0_public_full"
    ) {
      throw new ExplorerConservationError({
        code: "sovereign_disclosure_downgrade_forbidden",
        kernelCode: 7,
        message: `Sovereign or protocol pool payer leg (${input.payerActorKey}) cannot downgrade below L0_public_full.`
      })
    }
    if (
      isSovereignOrProtocolPoolActorKey(input.payeeActorKey, input.extraSovereignActorKeys) &&
      payeeDisc !== "L0_public_full"
    ) {
      throw new ExplorerConservationError({
        code: "sovereign_disclosure_downgrade_forbidden",
        kernelCode: 7,
        message: `Sovereign or protocol pool payee leg (${input.payeeActorKey}) cannot downgrade below L0_public_full.`
      })
    }

    const cleanAnchor = input.settlementAnchorKey.trim()
    if (!cleanAnchor) {
      throw new Error("Explorer attestation requires a non-empty settlementAnchorKey.")
    }

    const scrubbedMemo = input.memo ? scrubExplorerText(input.memo, EXPLORER_MAX_MEMO_CHARS) : null
    const scrubbedLabel =
      input.artifactLabel !== undefined
        ? input.artifactLabel
          ? scrubExplorerText(input.artifactLabel, 80)
          : null
        : undefined
    const scrubbedArtifactKey = input.artifactKey
      ? scrubExplorerText(input.artifactKey, 96)
      : null

    const writeResult = await this.writeMutex.runExclusive(async () => {
      if (this.flushedKeys.has(cleanAnchor)) {
        const stub = this.buildUnsignedAttestation(input, {
          cleanAnchor,
          effectiveDisclosure,
          payerDisc,
          payeeDisc,
          reporterPubkeyHex:
            input.reporterPubkeyHex?.trim().toLowerCase() ??
            this.derivedSignerPubkeyHex ??
            "0".repeat(64),
          scrubbedMemo,
          scrubbedLabel,
          scrubbedArtifactKey
        })
        return {
          attestation: decodeAttestationSync(stub),
          deduplicated: true,
          signedRelayEvent: null as SignedNostrEvent | null
        }
      }
      const existingPending = this.pendingQueue.find((a) => a.settlementAnchorKey === cleanAnchor)
      if (existingPending) {
        return {
          attestation: existingPending,
          deduplicated: true,
          signedRelayEvent: null as SignedNostrEvent | null
        }
      }

      let reporterPubkeyHex =
        input.reporterPubkeyHex?.trim().toLowerCase() ?? this.derivedSignerPubkeyHex ?? ""

      const baseUnsigned = this.buildUnsignedAttestation(input, {
        cleanAnchor,
        effectiveDisclosure,
        payerDisc,
        payeeDisc,
        reporterPubkeyHex: reporterPubkeyHex || "0".repeat(64),
        scrubbedMemo,
        scrubbedLabel,
        scrubbedArtifactKey
      })

      let signedEvent: SignedNostrEvent | null = null
      if (input.nostrSigEvent === undefined) {
        const nowSec = Math.max(1, Math.floor(input.settledAtMs / 1000))
        signedEvent = await this.signTemplate({
          created_at: nowSec,
          kind: EXPLORER_ATTESTATION_NOSTR_KIND,
          tags: [
            ["d", `oa-explorer:${cleanAnchor}:${input.reporterRole}`],
            ["t", EXPLORER_ATTESTATION_WIRE_TAG],
            ["anchor", cleanAnchor],
            ["tx_kind", input.txKind],
            ["rail", input.rail]
          ],
          content: JSON.stringify(baseUnsigned)
        })
        if (signedEvent && !reporterPubkeyHex) {
          reporterPubkeyHex = signedEvent.pubkey.toLowerCase()
        }
      }

      if (!/^[0-9a-f]{64}$/.test(reporterPubkeyHex)) {
        throw new Error(
          `Explorer attestation reporterPubkeyHex must be 64 lowercase hex chars (got "${reporterPubkeyHex}").`
        )
      }

      const finalCandidate: ExplorerTxAttestationV1 = {
        ...this.buildUnsignedAttestation(input, {
          cleanAnchor,
          effectiveDisclosure,
          payerDisc,
          payeeDisc,
          reporterPubkeyHex,
          scrubbedMemo,
          scrubbedLabel,
          scrubbedArtifactKey
        }),
        ...(input.nostrSigEvent !== undefined
          ? { nostrSigEvent: input.nostrSigEvent }
          : signedEvent
            ? { nostrSigEvent: signedEvent }
            : {})
      }

      const validated = decodeAttestationSync(finalCandidate)

      if (this.outboxPath) {
        await appendLineFsync0600(this.outboxPath, JSON.stringify(validated))
      }

      this.pendingKeys.add(cleanAnchor)
      this.pendingQueue.push(validated)

      return {
        attestation: validated,
        deduplicated: false,
        signedRelayEvent: signedEvent
      }
    })

    if (writeResult.deduplicated) {
      return {
        attestation: writeResult.attestation,
        deduplicated: true,
        relayPublished: false
      }
    }

    // INV-EXP-06: Broadcast kind:3191 to public Nostr relays STRICTLY when L0_public_full!
    let relayPublished = false
    if (
      effectiveDisclosure === "L0_public_full" &&
      payerDisc === "L0_public_full" &&
      payeeDisc === "L0_public_full" &&
      this.relay &&
      writeResult.signedRelayEvent
    ) {
      try {
        if (this.relay instanceof MultiRelayPool) {
          const pubRes = await this.relay.publishFastAny(writeResult.signedRelayEvent, 1, 5_000)
          relayPublished = pubRes.accepted
        } else {
          const pubRes = await this.relay.publishEvent(writeResult.signedRelayEvent, 5_000)
          relayPublished = pubRes.accepted
        }
      } catch (err) {
        recordNonFatalError("sovereign/explorerOutbox", err, "publish-kind-3191")
      }
    }

    if (this.autoFlush && this.ingestUrl && !this.stopped) {
      this.scheduleFlush(0)
    }

    return {
      attestation: writeResult.attestation,
      deduplicated: false,
      relayPublished
    }
  }

  private buildUnsignedAttestation(
    input: ExplorerAttestationRecordInput,
    resolved: {
      readonly cleanAnchor: string
      readonly effectiveDisclosure: ExplorerDisclosureLevel
      readonly payerDisc: ExplorerDisclosureLevel
      readonly payeeDisc: ExplorerDisclosureLevel
      readonly reporterPubkeyHex: string
      readonly scrubbedMemo: string | null
      readonly scrubbedLabel: string | null | undefined
      readonly scrubbedArtifactKey: string | null
    }
  ): ExplorerTxAttestationV1 {
    return {
      schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
      settlementAnchorKey: resolved.cleanAnchor,
      ...(input.parentTxId !== undefined ? { parentTxId: input.parentTxId } : {}),
      txKind: input.txKind,
      rail: input.rail,
      disclosureLevel: resolved.effectiveDisclosure,
      reporterRole: input.reporterRole,
      reporterPubkeyHex: resolved.reporterPubkeyHex,
      payerActorKey: input.payerActorKey.trim(),
      payeeActorKey: input.payeeActorKey.trim(),
      payerDisclosureLevel: resolved.payerDisc,
      payeeDisclosureLevel: resolved.payeeDisc,
      amountMsat: Math.floor(input.amountMsat),
      feeMsat: Math.floor(input.feeMsat),
      ...(input.amountUsdMicros !== undefined
        ? { amountUsdMicros: Math.floor(input.amountUsdMicros) }
        : {}),
      settledAtMs: Math.floor(input.settledAtMs),
      workKind: scrubExplorerText(input.workKind, 48),
      artifactKey: resolved.scrubbedArtifactKey,
      ...(resolved.scrubbedLabel !== undefined ? { artifactLabel: resolved.scrubbedLabel } : {}),
      memo: resolved.scrubbedMemo,
      ...(input.workMetrics ? { workMetrics: input.workMetrics } : {}),
      proofs: input.proofs.map((p) => ({
        kind: p.kind,
        ref: scrubExplorerText(p.ref, 128),
        ...(p.signerPubkeyHex ? { signerPubkeyHex: p.signerPubkeyHex.toLowerCase() } : {}),
        ...(p.relayHint ? { relayHint: p.relayHint } : {}),
        verifiedAtMs: Math.floor(p.verifiedAtMs)
      }))
    }
  }

  private scheduleFlush(delayMs: number): void {
    if (this.stopped || !this.ingestUrl) return
    if (this.retryTimer !== null && delayMs > 0) return
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    const timer = setTimeout(() => {
      this.retryTimer = null
      if (this.stopped) return
      void this.flushNow().catch((err) => {
        recordNonFatalError("sovereign/explorerOutbox", err, "scheduled-flush")
      })
    }, Math.max(0, delayMs))
    timer.unref?.()
    this.retryTimer = timer
  }

  private async buildAuthHeader(targetUrl: string, rawBody: string): Promise<string | null> {
    const bodyHash = sha256Hex(rawBody)
    const nip98Ev = await this.signTemplate({
      created_at: Math.floor(this.now() / 1000),
      kind: NIP98_AUTH_KIND,
      tags: [
        ["u", targetUrl],
        ["method", "POST"],
        ["payload", bodyHash],
        ["nonce", crypto.randomBytes(16).toString("hex")]
      ],
      content: ""
    })
    if (nip98Ev) {
      return `Nostr ${Buffer.from(JSON.stringify(nip98Ev), "utf8").toString("base64")}`
    }
    if (this.bearerToken) {
      const token =
        typeof this.bearerToken === "function" ? await this.bearerToken() : this.bearerToken
      if (token?.trim()) {
        return `Bearer ${token.trim()}`
      }
    }
    return null
  }

  async flushNow(): Promise<SovereignExplorerFlushResult> {
    return await this.flushMutex.runExclusive(async () => {
      if (!this.ingestUrl || this.pendingQueue.length === 0) {
        return {
          flushed: 0,
          pending: this.pendingQueue.length,
          lastStatus: null
        }
      }

      let totalFlushedThisCall = 0
      let lastStatus: number | null = null

      while (this.pendingQueue.length > 0 && !this.stopped) {
        const batch = this.pendingQueue.slice(0, this.batchSize)
        const rawBody = JSON.stringify({ attestations: batch })
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          Accept: "application/json"
        }

        try {
          const authHeader = await this.buildAuthHeader(this.ingestUrl, rawBody)
          if (authHeader) {
            headers["Authorization"] = authHeader
          }

          const res = await executeSovereignFetch(
            this.ingestUrl,
            {
              method: "POST",
              headers,
              body: rawBody,
              signal: AbortSignal.timeout(this.timeoutMs)
            },
            this.customFetch
          )
          lastStatus = res.status

          if (!res.ok) {
            const errBody = await res.text().catch(() => "")
            const msg = `Explorer ingest HTTP ${res.status}${errBody ? `: ${scrubExplorerText(errBody, 120)}` : ""}`
            this.consecutiveFailures += 1
            this.lastFlushError = msg
            const backoff = Math.min(
              this.maxBackoffMs,
              this.baseBackoffMs * 2 ** Math.min(10, this.consecutiveFailures - 1)
            )
            if (this.autoFlush && !this.stopped) {
              this.scheduleFlush(backoff)
            }
            return {
              flushed: totalFlushedThisCall,
              pending: this.pendingQueue.length,
              lastStatus,
              error: msg
            }
          }

          // Drain response body cleanly and advance cursor only after HTTP 2xx confirmation
          await res.text().catch(() => "")

          await this.writeMutex.runExclusive(async () => {
            const flushedKeysInBatch = new Set(batch.map((b) => b.settlementAnchorKey))
            for (const item of batch) {
              const key = item.settlementAnchorKey
              this.pendingKeys.delete(key)
              if (!this.flushedKeys.has(key)) {
                this.flushedKeys.add(key)
                this.flushedKeyOrder.push(key)
                this.flushedCount += 1
              }
            }
            while (this.flushedKeyOrder.length > MAX_CURSOR_RETAINED_KEYS) {
              const evicted = this.flushedKeyOrder.shift()
              if (evicted) {
                this.flushedKeys.delete(evicted)
              }
            }
            const remaining = this.pendingQueue.filter(
              (item) => !flushedKeysInBatch.has(item.settlementAnchorKey)
            )
            this.pendingQueue.length = 0
            this.pendingQueue.push(...remaining)

            if (this.cursorPath) {
              const cursorPayload: ExplorerOutboxCursorV1 = {
                schema: "openagents.explorer.outbox-cursor.v1",
                flushedCount: this.flushedCount,
                flushedAnchorKeys: [...this.flushedKeyOrder],
                updatedAtMs: this.now()
              }
              await writeAtomicFsync0600(
                this.cursorPath,
                `${JSON.stringify(cursorPayload, null, 2)}\n`
              )
            }
          })

          totalFlushedThisCall += batch.length
          this.consecutiveFailures = 0
          this.lastFlushError = null
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          this.consecutiveFailures += 1
          this.lastFlushError = scrubExplorerText(msg, 120)
          const backoff = Math.min(
            this.maxBackoffMs,
            this.baseBackoffMs * 2 ** Math.min(10, this.consecutiveFailures - 1)
          )
          if (this.autoFlush && !this.stopped) {
            this.scheduleFlush(backoff)
          }
          return {
            flushed: totalFlushedThisCall,
            pending: this.pendingQueue.length,
            lastStatus,
            error: this.lastFlushError
          }
        }
      }

      return {
        flushed: totalFlushedThisCall,
        pending: this.pendingQueue.length,
        lastStatus
      }
    })
  }

  cancelScheduledFlush(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.cancelScheduledFlush()
    await this.flushMutex.runExclusive(async () => {})
  }
}
