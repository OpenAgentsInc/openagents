/**
 * Channel 3 (`EX-04`, `#15021`) — Psionic Code `>= 0.6` Self-Custodial Wallet & `/earn`
 * Auto-Attestation Outbox, `syncWallet` Reconciliation & `L0`..`L3` Privacy Controls.
 *
 * Strictly gated behind `#capabilities/wallet` / `#capabilities/earn` (`0` bytes in `local-psionic`):
 * - Appends BIP-340 / NIP-98-ready `ExplorerTxAttestationV1` (`openagents.explorer.tx-attestation.v1`)
 *   records to `<walletDir>/explorer-outbox.jsonl` (`0o600`) and tracks deduplicated payment IDs
 *   in `<walletDir>/explorer-synced.json` (`0o600`).
 * - Scrubs all memos, labels, and descriptions through `scrubBip39MnemonicsInText` +
 *   `scrubExplorerText` (`#authority` Coax Wasm `secret-scrub` + PII/BOLT11 redaction).
 * - Signs `kind: 3191` (`["t", "oa:explorer-tx:v1"]`) and broadcasts to Nostr relays ONLY when
 *   `disclosureLevel === "L0_public_full"`; on `L1`–`L3`, suppresses all Nostr relay broadcasts
 *   and submits strictly over HTTPS (or loopback test mock) authenticated via `NIP-98` (`kind: 27235`).
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import * as Schema from "effect/Schema"
import {
  computeSettlementAnchorKey,
  deriveExplorerTxId,
  EXPLORER_MAX_MEMO_CHARS,
  EXPLORER_TX_ATTESTATION_SCHEMA_V1,
  ExplorerTxAttestationV1Schema,
  isSovereignOrProtocolPoolActorKey,
  mapTraceAttributionToDisclosure,
  resolveKnownSovereignAgent,
  scrubExplorerText,
  type ExplorerDisclosureLevel,
  type ExplorerProofRef,
  type ExplorerRail,
  type ExplorerReporterRole,
  type ExplorerTxAttestationV1,
  type ExplorerTxKind,
  type ExplorerWorkMetricValue
} from "@openagentsinc/shared/explorer.ts"
import {
  npubToPubkeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Bytes, sha256Hex, hexToBytes, bytesToHex } from "@openagentsinc/shared/sha256.ts"
import { NIP98_EVENT_KIND } from "@openagentsinc/shared/sovereign-identity.ts"
import { normalizeSparkTransferId } from "@openagentsinc/shared/trace-broker.ts"
import {
  DEFAULT_DAVE_DISCOVERY_RELAYS,
  openRelayWebSocket,
  RELAY_WS_OPEN,
  type RelaySocket
} from "@openagentsinc/trace-seller"
import {
  isValidExplorerDisclosureLevel,
  scrubBip39MnemonicsInText,
  type Nip06AgentIdentity,
  type WalletDestinationKind,
  type WalletPaymentItem,
  type WalletSendResult
} from "@openagentsinc/wallet"
import { resolveOpenAgentsOrigin } from "../auth/openagentsOrigin.ts"
import { installHardenedNetworkFetch, resolveNetworkFetch } from "../runtime/network.ts"

export const EXPLORER_ATTESTATION_NOSTR_KIND = 3191 as const
export const EXPLORER_ATTESTATION_NOSTR_TAG = "oa:explorer-tx:v1" as const
export const EXPLORER_OUTBOX_FILENAME = "explorer-outbox.jsonl" as const
export const EXPLORER_SYNCED_FILENAME = "explorer-synced.json" as const

const LOWER_HEX64_RE = /^[0-9a-f]{64}$/
const MAX_BATCH_SIZE = 50
const DEFAULT_INGEST_TIMEOUT_MS = 5_000
const DEFAULT_RELAY_PUBLISH_TIMEOUT_MS = 2_500

export interface WalletExplorerSyncedStateV1 {
  readonly schemaVersion: 1
  readonly syncedPaymentIds: ReadonlyArray<string>
  readonly queuedAttestationKeys: ReadonlyArray<string>
  readonly ingestedAttestationKeys: ReadonlyArray<string>
  readonly relayPublishedKeys: ReadonlyArray<string>
  readonly updatedAtMs: number
}

export interface WalletExplorerTransportOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly ingestUrl?: string | undefined
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly publishRelayEvent?:
    | ((
        relayUrls: ReadonlyArray<string>,
        event: SignedNostrEvent
      ) => Promise<ReadonlyArray<string>>)
    | undefined
  readonly timeoutMs?: number | undefined
  readonly nowMs?: number | undefined
}

export interface WalletExplorerFlushResult {
  readonly attemptedHttpCount: number
  readonly ingestedCount: number
  readonly relayPublishedCount: number
  readonly skippedNetwork: boolean
  readonly httpStatus?: number | undefined
  readonly error?: string | undefined
}

const DISCLOSURE_RANK: Readonly<Record<ExplorerDisclosureLevel, number>> = {
  L0_public_full: 0,
  L1_public_pseudonymous: 1,
  L2_public_redacted: 2,
  L3_aggregate_only: 3
}

let atomicSyncSeq = 0
const activeFlushByWalletDir = new Map<string, Promise<WalletExplorerFlushResult>>()

export function resolveExplorerOutboxPath(walletDir: string): string {
  return path.join(walletDir, EXPLORER_OUTBOX_FILENAME)
}

export function resolveExplorerSyncedPath(walletDir: string): string {
  return path.join(walletDir, EXPLORER_SYNCED_FILENAME)
}

export function computeAttestationDedupKey(
  attestation: Pick<
    ExplorerTxAttestationV1,
    "settlementAnchorKey" | "reporterRole" | "reporterPubkeyHex"
  >
): string {
  return `${attestation.settlementAnchorKey}:${attestation.reporterRole}:${attestation.reporterPubkeyHex.toLowerCase()}`
}

function ensurePrivateWalletDir(walletDir: string): void {
  fs.mkdirSync(walletDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(walletDir, 0o700)
  } catch {
    // Ignore on filesystems without POSIX chmod
  }
}

export function readWalletExplorerSyncedStateSync(walletDir: string): WalletExplorerSyncedStateV1 {
  const filePath = resolveExplorerSyncedPath(walletDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<WalletExplorerSyncedStateV1>
    const cleanStrArr = (arr: unknown): Array<string> =>
      Array.isArray(arr)
        ? Array.from(
            new Set(arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0))
          )
        : []
    return {
      schemaVersion: 1,
      syncedPaymentIds: cleanStrArr(parsed.syncedPaymentIds),
      queuedAttestationKeys: cleanStrArr(parsed.queuedAttestationKeys),
      ingestedAttestationKeys: cleanStrArr(parsed.ingestedAttestationKeys),
      relayPublishedKeys: cleanStrArr(parsed.relayPublishedKeys),
      updatedAtMs:
        typeof parsed.updatedAtMs === "number" && Number.isFinite(parsed.updatedAtMs)
          ? parsed.updatedAtMs
          : 0
    }
  } catch {
    return {
      schemaVersion: 1,
      syncedPaymentIds: [],
      queuedAttestationKeys: [],
      ingestedAttestationKeys: [],
      relayPublishedKeys: [],
      updatedAtMs: 0
    }
  }
}

export function writeWalletExplorerSyncedStateSync(
  walletDir: string,
  state: WalletExplorerSyncedStateV1
): void {
  ensurePrivateWalletDir(walletDir)
  const filePath = resolveExplorerSyncedPath(walletDir)
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++atomicSyncSeq}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  try {
    fs.chmodSync(tmpPath, 0o600)
  } catch {
    // Ignore
  }
  fs.renameSync(tmpPath, filePath)
  try {
    fs.chmodSync(filePath, 0o600)
  } catch {
    // Ignore
  }
}

export function readWalletExplorerOutboxSync(
  walletDir: string
): ReadonlyArray<ExplorerTxAttestationV1> {
  const outboxPath = resolveExplorerOutboxPath(walletDir)
  if (!fs.existsSync(outboxPath)) return []
  try {
    const lines = fs
      .readFileSync(outboxPath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    const out: Array<ExplorerTxAttestationV1> = []
    for (const line of lines) {
      try {
        const decoded = Schema.decodeUnknownSync(ExplorerTxAttestationV1Schema)(JSON.parse(line))
        out.push(decoded)
      } catch {
        // Skip malformed partial lines
      }
    }
    return out
  } catch {
    return []
  }
}

export function scrubWalletExplorerMemo(
  raw: string | null | undefined,
  maxChars: number = EXPLORER_MAX_MEMO_CHARS
): string | null {
  if (!raw || raw.trim().length === 0) return null
  const bip39Clean = scrubBip39MnemonicsInText(raw).text
  const scrubbed = scrubExplorerText(bip39Clean, maxChars)
  return scrubbed.length > 0 ? scrubbed : null
}

function isLoopbackHttpUrl(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1")
  return (
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  )
}

function isIsolatedTestRuntime(env: Readonly<Record<string, string | undefined>>): boolean {
  return Boolean(
    env["VITEST"] ||
      env["NODE_ENV"] === "test" ||
      process.env["VITEST"] ||
      process.env["NODE_ENV"] === "test"
  )
}

/**
 * Resolve the target `POST /api/v1/explorer/ingest` URL.
 *
 * - Honors `opts.ingestUrl` or `OA_EXPLORER_INGEST_URL` first (enforcing HTTPS for
 *   non-loopback hosts so `L1`–`L3` attestations never traverse cleartext HTTP).
 * - In isolated unit test runs (`VITEST` / `NODE_ENV=test`), returns `null` unless
 *   `OA_EXPLORER_INGEST_URL` / `opts.ingestUrl` (or `OA_EXPLORER_ENABLE_IN_TEST=1`)
 *   is explicitly configured so existing unit tests never make unintended external calls.
 */
export function resolveExplorerIngestUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
  explicitIngestUrl?: string | undefined
): string | null {
  if (env["OA_EXPLORER_DISABLE_NETWORK"] === "1") {
    return null
  }
  const rawExplicit =
    explicitIngestUrl?.trim() ||
    env["OA_EXPLORER_INGEST_URL"]?.trim() ||
    process.env["OA_EXPLORER_INGEST_URL"]?.trim()

  if (rawExplicit) {
    let parsed: URL
    try {
      parsed = new URL(rawExplicit)
    } catch {
      throw new Error(`Invalid OA_EXPLORER_INGEST_URL '${rawExplicit}': expected valid URL.`)
    }
    const isHttps = parsed.protocol === "https:"
    const isLoopbackHttp = parsed.protocol === "http:" && isLoopbackHttpUrl(parsed)
    if (!isHttps && !isLoopbackHttp) {
      throw new Error(
        `Refusing insecure non-loopback Explorer ingest URL '${rawExplicit}': HTTPS is required.`
      )
    }
    if (parsed.pathname === "/" || parsed.pathname === "") {
      parsed.pathname = "/api/v1/explorer/ingest"
    } else {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "")
    }
    return `${parsed.origin.toLowerCase()}${parsed.pathname}${parsed.search}`
  }

  if (isIsolatedTestRuntime(env) && env["OA_EXPLORER_ENABLE_IN_TEST"] !== "1") {
    return null
  }

  const origin = resolveOpenAgentsOrigin(env)
  return `${origin.replace(/\/+$/, "").toLowerCase()}/api/v1/explorer/ingest`
}

export function resolveExplorerRelayUrls(
  env: Readonly<Record<string, string | undefined>> = process.env,
  explicitRelayUrls?: ReadonlyArray<string> | undefined
): { readonly urls: ReadonlyArray<string>; readonly isExplicit: boolean } {
  if (env["OA_EXPLORER_DISABLE_NETWORK"] === "1") {
    return { urls: [], isExplicit: false }
  }
  if (explicitRelayUrls && explicitRelayUrls.length > 0) {
    return {
      urls: Array.from(
        new Set(explicitRelayUrls.map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean))
      ),
      isExplicit: true
    }
  }
  const rawEnv =
    env["OA_EXPLORER_RELAY_URLS"]?.trim() || process.env["OA_EXPLORER_RELAY_URLS"]?.trim()
  if (rawEnv) {
    const parsed = rawEnv
      .split(",")
      .map((u) => u.trim().replace(/\/+$/, ""))
      .filter(Boolean)
    return { urls: Array.from(new Set(parsed)), isExplicit: true }
  }
  if (isIsolatedTestRuntime(env) && env["OA_EXPLORER_ENABLE_IN_TEST"] !== "1") {
    return { urls: [], isExplicit: false }
  }
  const openagentsRelays = env["OPENAGENTS_NOSTR_RELAYS"]?.trim()
  if (openagentsRelays) {
    const parsed = openagentsRelays
      .split(",")
      .map((u) => u.trim().replace(/\/+$/, ""))
      .filter(Boolean)
    if (parsed.length > 0) {
      return { urls: Array.from(new Set(parsed)), isExplicit: true }
    }
  }
  return { urls: DEFAULT_DAVE_DISCOVERY_RELAYS, isExplicit: false }
}

/**
 * Signs a NIP-98 (`kind: 27235`) HTTP authentication header (`Authorization: Nostr <base64>`)
 * using the wallet's `NIP-06` secp256k1 Schnorr keypair.
 */
export function buildNip98AuthorizationHeader(input: {
  readonly url: string
  readonly method: string
  readonly bodyText?: string | undefined
  readonly privateKeyHex: string
  readonly nowMs?: number | undefined
}): { readonly header: string; readonly event: SignedNostrEvent } {
  const parsed = new URL(input.url.trim())
  const pathname =
    parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname
  const normalizedUrl = `${parsed.origin.toLowerCase()}${pathname}${parsed.search}`
  const method = input.method.trim().toUpperCase()
  const createdAt = Math.max(1, Math.floor((input.nowMs ?? Date.now()) / 1000))
  const tags: Array<Array<string>> = [
    ["u", normalizedUrl],
    ["method", method],
    ["nonce", crypto.randomBytes(16).toString("hex")]
  ]
  if (input.bodyText !== undefined) {
    tags.push(["payload", sha256Hex(input.bodyText)])
  }
  const signed = signNostrEvent(
    {
      created_at: createdAt,
      kind: NIP98_EVENT_KIND,
      tags,
      content: ""
    },
    input.privateKeyHex
  )
  const b64 = Buffer.from(JSON.stringify(signed), "utf8").toString("base64")
  return {
    header: `Nostr ${b64}`,
    event: signed
  }
}

export function resolveRecipientActorKey(input: {
  readonly rawDestination: string
  readonly resolvedDestination?: string | undefined
  readonly explicitRecipientNpub?: string | undefined
  readonly destinationKind: WalletDestinationKind
}): { readonly actorKey: string; readonly recipientPubkeyHex?: string | undefined } {
  if (input.explicitRecipientNpub) {
    const clean = input.explicitRecipientNpub.trim().toLowerCase()
    const pubHex = npubToPubkeyHex(clean)
    if (pubHex) {
      return { actorKey: `npub:${pubkeyHexToNpub(pubHex)}`, recipientPubkeyHex: pubHex }
    }
  }

  for (const candidate of [input.rawDestination, input.resolvedDestination]) {
    if (!candidate) continue
    const sov = resolveKnownSovereignAgent(candidate)
    if (sov) {
      return { actorKey: sov.actorKey, recipientPubkeyHex: sov.pubkeyHex }
    }
    const stripped = candidate.trim().toLowerCase().startsWith("nostr:")
      ? candidate.trim().slice("nostr:".length).trim()
      : candidate.trim().toLowerCase().startsWith("npub:")
        ? candidate.trim().slice("npub:".length).trim()
        : candidate.trim()
    if (stripped.toLowerCase().startsWith("npub1")) {
      const pubHex = npubToPubkeyHex(stripped)
      if (pubHex) {
        return { actorKey: `npub:${pubkeyHexToNpub(pubHex)}`, recipientPubkeyHex: pubHex }
      }
    }
    if (LOWER_HEX64_RE.test(stripped.toLowerCase())) {
      const pubHex = stripped.toLowerCase()
      return { actorKey: `npub:${pubkeyHexToNpub(pubHex)}`, recipientPubkeyHex: pubHex }
    }
  }

  if (
    input.destinationKind === "spark_address" ||
    input.destinationKind === "spark_invoice"
  ) {
    const target = (input.resolvedDestination ?? input.rawDestination).trim().toLowerCase()
    const safePrefix = target.replace(/[^a-z0-9]/g, "").slice(0, 20) || "peer"
    return { actorKey: `spark:${safePrefix}` }
  }
  if (input.destinationKind === "bitcoin_onchain" || input.destinationKind === "bip21") {
    return { actorKey: "external_btc" }
  }
  return { actorKey: "external_ln" }
}

export interface BuildSignedExplorerAttestationInput {
  readonly identity: Nip06AgentIdentity
  readonly settlementAnchorKey: string
  readonly parentTxId?: string | null | undefined
  readonly txKind: ExplorerTxKind
  readonly rail: ExplorerRail
  readonly disclosureLevel: ExplorerDisclosureLevel
  readonly explicitPrivacyOverride?: boolean | undefined
  readonly reporterRole: ExplorerReporterRole
  readonly payerActorKey: string
  readonly payeeActorKey: string
  readonly amountMsat: number
  readonly feeMsat: number
  readonly settledAtMs: number
  readonly workKind: string
  readonly artifactKey?: string | null | undefined
  readonly artifactLabel?: string | null | undefined
  readonly memo?: string | null | undefined
  readonly workMetrics?: Readonly<Record<string, ExplorerWorkMetricValue>> | undefined
  readonly proofs: ReadonlyArray<ExplorerProofRef>
  readonly counterpartyPubkeyHex?: string | undefined
}

/**
 * Constructs and validates a secret-scrubbed `ExplorerTxAttestationV1`.
 * Signs `kind: 3191` (`nostrSigEvent`) iff `effectiveDisclosure === "L0_public_full"`.
 */
export function buildSignedExplorerAttestation(
  input: BuildSignedExplorerAttestationInput
): ExplorerTxAttestationV1 {
  const payerIsSov = isSovereignOrProtocolPoolActorKey(input.payerActorKey)
  const payeeIsSov = isSovereignOrProtocolPoolActorKey(input.payeeActorKey)
  const anySov = payerIsSov || payeeIsSov

  let effectiveDisclosure: ExplorerDisclosureLevel = isValidExplorerDisclosureLevel(
    input.disclosureLevel
  )
    ? input.disclosureLevel
    : "L0_public_full"

  // Sovereign Agents cannot participate in L3 hidden rollups (`INV-EXP-06`). If the user's
  // background wallet policy is `L3_aggregate_only` (not an explicit per-send override),
  // step down cleanly to `L2_public_redacted` on the human leg while keeping the Sovereign leg `L0`.
  if (anySov && effectiveDisclosure === "L3_aggregate_only" && !input.explicitPrivacyOverride) {
    effectiveDisclosure = "L2_public_redacted"
  }

  const payerDisclosureLevel: ExplorerDisclosureLevel = payerIsSov
    ? "L0_public_full"
    : anySov
      ? input.reporterRole === "sender"
        ? effectiveDisclosure
        : "L0_public_full"
      : effectiveDisclosure

  const payeeDisclosureLevel: ExplorerDisclosureLevel = payeeIsSov
    ? "L0_public_full"
    : anySov
      ? input.reporterRole === "recipient"
        ? effectiveDisclosure
        : "L0_public_full"
      : effectiveDisclosure

  const settledAtMs = Math.max(1, Math.floor(input.settledAtMs))
  const amountMsat = Math.max(0, Math.floor(input.amountMsat))
  const feeMsat = Math.max(0, Math.floor(input.feeMsat))
  const scrubbedMemo = scrubWalletExplorerMemo(input.memo, EXPLORER_MAX_MEMO_CHARS)
  const scrubbedWorkKind = scrubExplorerText(input.workKind, 48) || "peer_transfer"
  const scrubbedArtifactKey = input.artifactKey
    ? scrubExplorerText(input.artifactKey, 96) || null
    : null
  const scrubbedArtifactLabel = input.artifactLabel
    ? scrubExplorerText(input.artifactLabel, 80) || null
    : null
  const reporterPubkeyHex = input.identity.pubkeyHex.toLowerCase()

  const baseProofs: Array<ExplorerProofRef> = input.proofs.map((p) => ({
    kind: p.kind,
    ref: scrubExplorerText(p.ref, 128),
    ...(p.signerPubkeyHex ? { signerPubkeyHex: p.signerPubkeyHex.toLowerCase() } : {}),
    ...(p.relayHint ? { relayHint: p.relayHint } : {}),
    verifiedAtMs: Math.max(1, Math.floor(p.verifiedAtMs))
  }))

  let nostrSigEvent: SignedNostrEvent | null = null
  if (effectiveDisclosure === "L0_public_full") {
    const unsignedEnvelope = {
      schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
      settlementAnchorKey: input.settlementAnchorKey,
      ...(input.parentTxId !== undefined ? { parentTxId: input.parentTxId } : {}),
      txKind: input.txKind,
      rail: input.rail,
      disclosureLevel: effectiveDisclosure,
      reporterRole: input.reporterRole,
      reporterPubkeyHex,
      payerActorKey: input.payerActorKey,
      payeeActorKey: input.payeeActorKey,
      payerDisclosureLevel,
      payeeDisclosureLevel,
      amountMsat,
      feeMsat,
      settledAtMs,
      workKind: scrubbedWorkKind,
      artifactKey: scrubbedArtifactKey,
      ...(scrubbedArtifactLabel !== null ? { artifactLabel: scrubbedArtifactLabel } : {}),
      memo: scrubbedMemo,
      ...(input.workMetrics ? { workMetrics: input.workMetrics } : {}),
      proofs: baseProofs
    }

    const tags: Array<Array<string>> = [
      ["t", EXPLORER_ATTESTATION_NOSTR_TAG],
      ["d", input.settlementAnchorKey],
      ["k", input.txKind],
      ["rail", input.rail],
      ["role", input.reporterRole],
      ["amount_msat", String(amountMsat)]
    ]
    if (
      input.counterpartyPubkeyHex &&
      LOWER_HEX64_RE.test(input.counterpartyPubkeyHex.toLowerCase())
    ) {
      tags.push(["p", input.counterpartyPubkeyHex.toLowerCase()])
    }

    const signed3191 = signNostrEvent(
      {
        created_at: Math.max(1, Math.floor(settledAtMs / 1000)),
        kind: EXPLORER_ATTESTATION_NOSTR_KIND,
        tags,
        content: JSON.stringify(unsignedEnvelope)
      },
      input.identity.privateKeyHex
    )
    nostrSigEvent = signed3191
    baseProofs.push({
      kind: "nostr_kind_3191",
      ref: signed3191.id,
      signerPubkeyHex: signed3191.pubkey,
      verifiedAtMs: settledAtMs
    })
  }

  const candidate: ExplorerTxAttestationV1 = {
    schema: EXPLORER_TX_ATTESTATION_SCHEMA_V1,
    settlementAnchorKey: input.settlementAnchorKey,
    ...(input.parentTxId !== undefined ? { parentTxId: input.parentTxId } : {}),
    txKind: input.txKind,
    rail: input.rail,
    disclosureLevel: effectiveDisclosure,
    reporterRole: input.reporterRole,
    reporterPubkeyHex,
    payerActorKey: input.payerActorKey,
    payeeActorKey: input.payeeActorKey,
    payerDisclosureLevel,
    payeeDisclosureLevel,
    amountMsat,
    feeMsat,
    settledAtMs,
    workKind: scrubbedWorkKind,
    artifactKey: scrubbedArtifactKey,
    ...(scrubbedArtifactLabel !== null ? { artifactLabel: scrubbedArtifactLabel } : {}),
    memo: scrubbedMemo,
    ...(input.workMetrics ? { workMetrics: input.workMetrics } : {}),
    proofs: baseProofs,
    nostrSigEvent
  }

  return Schema.decodeUnknownSync(ExplorerTxAttestationV1Schema)(candidate)
}

/**
 * Crash-safely appends `attestation` to `<walletDir>/explorer-outbox.jsonl` (`0o600`)
 * and records `paymentIds` + `dedupKey` in `<walletDir>/explorer-synced.json` (`0o600`).
 * Idempotent: returns `{ enqueued: false }` if `dedupKey` was already queued.
 */
export function enqueueWalletExplorerAttestationSync(
  walletDir: string,
  attestation: ExplorerTxAttestationV1,
  options?: {
    readonly paymentIds?: ReadonlyArray<string> | undefined
    readonly nowMs?: number | undefined
  }
): { readonly enqueued: boolean; readonly dedupKey: string } {
  ensurePrivateWalletDir(walletDir)
  const validated = Schema.decodeUnknownSync(ExplorerTxAttestationV1Schema)(attestation)
  const dedupKey = computeAttestationDedupKey(validated)
  const currentSynced = readWalletExplorerSyncedStateSync(walletDir)
  const nowMs = options?.nowMs ?? Date.now()
  const extraIds = (options?.paymentIds ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0)

  const alreadyQueued = currentSynced.queuedAttestationKeys.includes(dedupKey)
  if (!alreadyQueued) {
    const outboxPath = resolveExplorerOutboxPath(walletDir)
    const fd = fs.openSync(outboxPath, "a", 0o600)
    try {
      fs.writeSync(fd, `${JSON.stringify(validated)}\n`, undefined, "utf8")
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    try {
      fs.chmodSync(outboxPath, 0o600)
    } catch {
      // Ignore on filesystems without chmod
    }
  }

  const nextPaymentIds = Array.from(
    new Set([...currentSynced.syncedPaymentIds, validated.settlementAnchorKey, ...extraIds])
  )
  const nextQueuedKeys = alreadyQueued
    ? currentSynced.queuedAttestationKeys
    : [...currentSynced.queuedAttestationKeys, dedupKey]

  if (
    !alreadyQueued ||
    nextPaymentIds.length !== currentSynced.syncedPaymentIds.length
  ) {
    writeWalletExplorerSyncedStateSync(walletDir, {
      ...currentSynced,
      syncedPaymentIds: nextPaymentIds,
      queuedAttestationKeys: nextQueuedKeys,
      updatedAtMs: nowMs
    })
  }

  return { enqueued: !alreadyQueued, dedupKey }
}

async function publishEventToSingleRelay(
  relayUrl: string,
  event: SignedNostrEvent,
  timeoutMs: number,
  env: Readonly<Record<string, string | undefined>>
): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    let settled = false
    let ws: RelaySocket | null = null
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws?.close()
      } catch {
        // Ignore close errors
      }
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref?.()

    try {
      ws = openRelayWebSocket(relayUrl, { env, timeoutMs })
    } catch {
      finish(false)
      return
    }

    ws.onOpen(() => {
      try {
        ws?.send(JSON.stringify(["EVENT", event]))
      } catch {
        finish(false)
      }
    })
    ws.onMessage((text) => {
      try {
        const msg = JSON.parse(text) as unknown
        if (Array.isArray(msg) && msg[0] === "OK" && msg[1] === event.id) {
          finish(Boolean(msg[2]))
        }
      } catch {
        // Ignore non-JSON frames
      }
    })
    ws.onError(() => finish(false))
    ws.onClose(() => finish(false))
  })
}

async function defaultPublishEventToRelays(
  relayUrls: ReadonlyArray<string>,
  event: SignedNostrEvent,
  timeoutMs: number,
  env: Readonly<Record<string, string | undefined>>
): Promise<ReadonlyArray<string>> {
  const confirmed: Array<string> = []
  await Promise.all(
    relayUrls.map(async (url) => {
      const ok = await publishEventToSingleRelay(url, event, timeoutMs, env)
      if (ok) confirmed.push(url)
    })
  )
  return confirmed
}

/**
 * Query Nostr relays for a peer `npub`'s published Spark L2 (`sparkAddress`) or Lightning
 * (`lud16`) receive endpoint (`kind: 38000`, `kind: 38004`, or `kind: 0`).
 * Never opens external sockets in isolated unit tests unless `OA_EXPLORER_RELAY_URLS` is set.
 */
export async function resolvePeerPaymentDestinationOnNostr(input: {
  readonly npub: string
  readonly pubkeyHex: string
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly timeoutMs?: number | undefined
}): Promise<string | null> {
  const env = input.env ?? process.env
  const resolvedRelays = resolveExplorerRelayUrls(env, input.relayUrls)
  if (resolvedRelays.urls.length === 0) return null

  const timeoutMs = input.timeoutMs ?? 3_500
  const pubkey = input.pubkeyHex.toLowerCase()
  const subId = `peer-${crypto.randomBytes(4).toString("hex")}`
  const filters = [
    { authors: [pubkey], kinds: [38000, 0], limit: 5 },
    { "#p": [pubkey], kinds: [38004], limit: 5 }
  ]

  const events: Array<SignedNostrEvent> = []
  await Promise.all(
    resolvedRelays.urls.map(
      (relayUrl) =>
        new Promise<void>((resolve) => {
          let settled = false
          let ws: RelaySocket | null = null
          const finish = (): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            try {
              if (ws && ws.readyState === RELAY_WS_OPEN) {
                ws.send(JSON.stringify(["CLOSE", subId]))
              }
              ws?.close()
            } catch {
              // Ignore
            }
            resolve()
          }
          const timer = setTimeout(finish, timeoutMs)
          timer.unref?.()
          try {
            ws = openRelayWebSocket(relayUrl, { env, timeoutMs })
          } catch {
            finish()
            return
          }
          ws.onOpen(() => {
            try {
              ws?.send(JSON.stringify(["REQ", subId, ...filters]))
            } catch {
              finish()
            }
          })
          ws.onMessage((text) => {
            try {
              const msg = JSON.parse(text) as unknown
              if (!Array.isArray(msg)) return
              if (msg[0] === "EVENT" && msg[1] === subId && msg[2] && verifyNostrEvent(msg[2]).ok) {
                events.push(msg[2] as SignedNostrEvent)
              } else if (msg[0] === "EOSE" && msg[1] === subId) {
                finish()
              }
            } catch {
              // Ignore
            }
          })
          ws.onError(finish)
          ws.onClose(finish)
        })
    )
  )

  events.sort((a, b) => b.created_at - a.created_at)
  for (const ev of events) {
    try {
      const content = JSON.parse(ev.content) as Record<string, unknown>
      for (const field of ["sparkAddress", "spark_address", "lud16"]) {
        const val = content[field]
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim()
        }
      }
    } catch {
      // Ignore malformed profile content
    }
  }
  return null
}

/**
 * Flushes pending un-ingested attestations in `<walletDir>/explorer-outbox.jsonl`
 * to `POST /api/v1/explorer/ingest` (authenticated via `NIP-98` `kind: 27235`) and,
 * strictly when `disclosureLevel === "L0_public_full"`, broadcasts `kind: 3191` to Nostr relays.
 *
 * Non-throwing: network errors are captured in `WalletExplorerFlushResult` so wallet
 * payments never fail when `openagents.com` or relays are unreachable.
 */
export async function flushWalletExplorerOutbox(
  walletDir: string,
  identity: Nip06AgentIdentity,
  options: WalletExplorerTransportOptions = {}
): Promise<WalletExplorerFlushResult> {
  const existingFlush = activeFlushByWalletDir.get(walletDir)
  if (existingFlush) {
    return existingFlush
  }

  const run = (async (): Promise<WalletExplorerFlushResult> => {
    const env = options.env ?? process.env
    let ingestUrl: string | null = null
    try {
      ingestUrl = resolveExplorerIngestUrl(env, options.ingestUrl)
    } catch (err) {
      return {
        attemptedHttpCount: 0,
        ingestedCount: 0,
        relayPublishedCount: 0,
        skippedNetwork: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }

    const relayConfig = resolveExplorerRelayUrls(env, options.relayUrls)
    const hasRelaySink = Boolean(options.publishRelayEvent) || relayConfig.urls.length > 0

    if (!ingestUrl && !hasRelaySink) {
      return {
        attemptedHttpCount: 0,
        ingestedCount: 0,
        relayPublishedCount: 0,
        skippedNetwork: true
      }
    }

    const outbox = readWalletExplorerOutboxSync(walletDir)
    if (outbox.length === 0) {
      return {
        attemptedHttpCount: 0,
        ingestedCount: 0,
        relayPublishedCount: 0,
        skippedNetwork: false
      }
    }

    let synced = readWalletExplorerSyncedStateSync(walletDir)
    const ingestedSet = new Set(synced.ingestedAttestationKeys)
    const relayPublishedSet = new Set(synced.relayPublishedKeys)

    const httpPending = outbox.filter(
      (att) =>
        att.reporterPubkeyHex.toLowerCase() === identity.pubkeyHex.toLowerCase() &&
        !ingestedSet.has(computeAttestationDedupKey(att))
    )

    let attemptedHttpCount = 0
    let ingestedCount = 0
    let lastHttpStatus: number | undefined
    let lastError: string | undefined

    if (ingestUrl && httpPending.length > 0) {
      installHardenedNetworkFetch()
      const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env, globalThis.fetch)
      const timeoutMs = options.timeoutMs ?? DEFAULT_INGEST_TIMEOUT_MS

      for (let offset = 0; offset < httpPending.length; offset += MAX_BATCH_SIZE) {
        const batch = httpPending.slice(offset, offset + MAX_BATCH_SIZE)
        attemptedHttpCount += batch.length
        const bodyText = JSON.stringify({ attestations: batch })
        const nip98 = buildNip98AuthorizationHeader({
          url: ingestUrl,
          method: "POST",
          bodyText,
          privateKeyHex: identity.privateKeyHex,
          nowMs: options.nowMs
        })

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        timer.unref?.()
        try {
          const res = await fetchImpl(ingestUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
              authorization: nip98.header
            },
            body: bodyText,
            signal: controller.signal
          })
          lastHttpStatus = res.status
          await res.text().catch(() => "")
          if (res.status >= 200 && res.status < 300) {
            for (const att of batch) {
              ingestedSet.add(computeAttestationDedupKey(att))
            }
            ingestedCount += batch.length
          } else {
            lastError = `Explorer ingest returned HTTP ${res.status}`
            break
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err)
          break
        } finally {
          clearTimeout(timer)
        }
      }
    }

    // Strict privacy invariant (`INV-EXP-06`): ONLY `L0_public_full` attestations may ever
    // broadcast `kind: 3191` to public Nostr relays! `L1`, `L2`, and `L3` NEVER touch relays.
    const l0RelayPending = outbox.filter(
      (att) =>
        att.disclosureLevel === "L0_public_full" &&
        att.nostrSigEvent !== null &&
        att.nostrSigEvent !== undefined &&
        !relayPublishedSet.has(computeAttestationDedupKey(att))
    )

    let relayPublishedCount = 0
    if (hasRelaySink && l0RelayPending.length > 0) {
      const publishAllRelays = async (): Promise<number> => {
        let count = 0
        for (const att of l0RelayPending) {
          if (att.disclosureLevel !== "L0_public_full") continue
          const ev = att.nostrSigEvent as SignedNostrEvent
          if (!ev || typeof ev !== "object" || ev.kind !== EXPLORER_ATTESTATION_NOSTR_KIND) {
            continue
          }
          const confirmed = options.publishRelayEvent
            ? await options.publishRelayEvent(relayConfig.urls, ev)
            : await defaultPublishEventToRelays(
                relayConfig.urls,
                ev,
                DEFAULT_RELAY_PUBLISH_TIMEOUT_MS,
                env
              )
          if (confirmed.length > 0) {
            relayPublishedSet.add(computeAttestationDedupKey(att))
            count += 1
          }
        }
        return count
      }

      if (options.publishRelayEvent || relayConfig.isExplicit) {
        try {
          relayPublishedCount = await publishAllRelays()
        } catch {
          // Non-fatal relay publish failure
        }
      } else {
        // Fire-and-forget against default public relays so `wallet send` never blocks on relay RTT
        void publishAllRelays()
          .then((count) => {
            if (count > 0) {
              const latest = readWalletExplorerSyncedStateSync(walletDir)
              writeWalletExplorerSyncedStateSync(walletDir, {
                ...latest,
                relayPublishedKeys: Array.from(
                  new Set([...latest.relayPublishedKeys, ...relayPublishedSet])
                ),
                updatedAtMs: Date.now()
              })
            }
          })
          .catch(() => {})
      }
    }

    synced = readWalletExplorerSyncedStateSync(walletDir)
    const nextIngested = Array.from(new Set([...synced.ingestedAttestationKeys, ...ingestedSet]))
    const nextRelayPub = Array.from(new Set([...synced.relayPublishedKeys, ...relayPublishedSet]))
    if (
      nextIngested.length !== synced.ingestedAttestationKeys.length ||
      nextRelayPub.length !== synced.relayPublishedKeys.length
    ) {
      writeWalletExplorerSyncedStateSync(walletDir, {
        ...synced,
        ingestedAttestationKeys: nextIngested,
        relayPublishedKeys: nextRelayPub,
        updatedAtMs: options.nowMs ?? Date.now()
      })
    }

    return {
      attemptedHttpCount,
      ingestedCount,
      relayPublishedCount,
      skippedNetwork: false,
      ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
      ...(lastError !== undefined ? { error: lastError } : {})
    }
  })().finally(() => {
    activeFlushByWalletDir.delete(walletDir)
  })

  activeFlushByWalletDir.set(walletDir, run)
  return run
}

export interface AttestOutboundWalletSendInput {
  readonly walletDir: string
  readonly identity: Nip06AgentIdentity
  readonly destination: string
  readonly comment?: string | undefined
  readonly sendResult: WalletSendResult
  readonly policyDisclosure?: ExplorerDisclosureLevel | undefined
  readonly explicitPrivacy?: ExplorerDisclosureLevel | undefined
  readonly txKindOverride?: ExplorerTxKind | undefined
  readonly parentTxId?: string | null | undefined
  readonly recipientNpubOverride?: string | undefined
  readonly workKindOverride?: string | undefined
  readonly artifactKeyOverride?: string | null | undefined
  readonly transport?: WalletExplorerTransportOptions | undefined
}

export async function attestOutboundWalletSendForExplorer(
  input: AttestOutboundWalletSendInput
): Promise<WalletExplorerFlushResult | null> {
  if (input.sendResult.status === "failed" || input.sendResult.amountSats <= 0) {
    return null
  }

  const nowMs = input.transport?.nowMs ?? Date.now()
  const senderNpub = input.identity.npub
  const payerActorKey = `npub:${senderNpub}`
  const recipient = resolveRecipientActorKey({
    rawDestination: input.destination,
    resolvedDestination: input.sendResult.resolvedDestination,
    explicitRecipientNpub: input.recipientNpubOverride ?? input.sendResult.recipientNpub,
    destinationKind: input.sendResult.destinationKind
  })

  const destKind = input.sendResult.destinationKind
  let rail: ExplorerRail = "spark_l2"
  let defaultTxKind: ExplorerTxKind = "p2p_spark_transfer"
  let defaultWorkKind = "peer_transfer"
  let settlementAnchorKey: string
  const proofs: Array<ExplorerProofRef> = []

  const txIdLower = input.sendResult.txId?.trim().toLowerCase()
  const preimageLower = input.sendResult.preimageHex?.trim().toLowerCase()

  if (destKind === "bitcoin_onchain" || destKind === "bip21") {
    rail = "bitcoin_l1_taproot"
    defaultTxKind = "bitcoin_l1_exit"
    defaultWorkKind = "onchain_exit"
    if (txIdLower && LOWER_HEX64_RE.test(txIdLower)) {
      settlementAnchorKey = computeSettlementAnchorKey({
        kind: "bitcoin_l1",
        txidHex: txIdLower,
        vout: 0
      })
      proofs.push({
        kind: "bitcoin_l1_outpoint",
        ref: `${txIdLower}:0`,
        signerPubkeyHex: input.identity.pubkeyHex,
        verifiedAtMs: nowMs
      })
    } else {
      settlementAnchorKey = computeSettlementAnchorKey({
        kind: "spark",
        transferId: input.sendResult.paymentId
      })
      proofs.push({
        kind: "spark_transfer",
        ref: normalizeSparkTransferId(input.sendResult.paymentId),
        signerPubkeyHex: input.identity.pubkeyHex,
        verifiedAtMs: nowMs
      })
    }
  } else if (
    destKind === "bolt11" ||
    destKind === "lightning_address" ||
    destKind === "lnurl"
  ) {
    rail = "lightning_bolt11"
    defaultTxKind = "lightning_withdrawal"
    defaultWorkKind = "wallet_withdrawal"
    const derivedHash =
      txIdLower && LOWER_HEX64_RE.test(txIdLower)
        ? txIdLower
        : preimageLower && LOWER_HEX64_RE.test(preimageLower)
          ? bytesToHex(sha256Bytes(hexToBytes(preimageLower)))
          : undefined
    if (derivedHash) {
      settlementAnchorKey = computeSettlementAnchorKey({
        kind: "lightning",
        paymentHashHex: derivedHash
      })
    } else {
      settlementAnchorKey = computeSettlementAnchorKey({
        kind: "spark",
        transferId: input.sendResult.paymentId
      })
    }
    if (preimageLower && LOWER_HEX64_RE.test(preimageLower)) {
      proofs.push({
        kind: "bolt11_preimage",
        ref: preimageLower,
        signerPubkeyHex: input.identity.pubkeyHex,
        verifiedAtMs: nowMs
      })
    } else {
      proofs.push({
        kind: "spark_transfer",
        ref: normalizeSparkTransferId(input.sendResult.paymentId),
        signerPubkeyHex: input.identity.pubkeyHex,
        verifiedAtMs: nowMs
      })
    }
  } else {
    rail = "spark_l2"
    defaultTxKind = "p2p_spark_transfer"
    defaultWorkKind = "peer_transfer"
    settlementAnchorKey = computeSettlementAnchorKey({
      kind: "spark",
      transferId: input.sendResult.paymentId
    })
    proofs.push({
      kind: "spark_transfer",
      ref: normalizeSparkTransferId(input.sendResult.paymentId),
      signerPubkeyHex: input.identity.pubkeyHex,
      verifiedAtMs: nowMs
    })
  }

  const disclosureLevel: ExplorerDisclosureLevel =
    input.explicitPrivacy ?? input.policyDisclosure ?? "L0_public_full"

  const attestation = buildSignedExplorerAttestation({
    identity: input.identity,
    settlementAnchorKey,
    parentTxId: input.parentTxId,
    txKind: input.txKindOverride ?? defaultTxKind,
    rail,
    disclosureLevel,
    explicitPrivacyOverride: input.explicitPrivacy !== undefined,
    reporterRole: "sender",
    payerActorKey,
    payeeActorKey: recipient.actorKey,
    amountMsat: Math.floor(input.sendResult.amountSats) * 1_000,
    feeMsat: Math.floor(input.sendResult.feeSats) * 1_000,
    settledAtMs: nowMs,
    workKind: input.workKindOverride ?? defaultWorkKind,
    artifactKey: input.artifactKeyOverride ?? null,
    memo: input.comment ?? null,
    proofs,
    counterpartyPubkeyHex: recipient.recipientPubkeyHex
  })

  enqueueWalletExplorerAttestationSync(input.walletDir, attestation, {
    paymentIds: [input.sendResult.paymentId, input.sendResult.idempotencyKey],
    nowMs
  })

  return await flushWalletExplorerOutbox(input.walletDir, input.identity, input.transport)
}

export async function attestClaimedDepositsForExplorer(input: {
  readonly walletDir: string
  readonly identity: Nip06AgentIdentity
  readonly claimed: ReadonlyArray<{
    readonly txid: string
    readonly vout: number
    readonly paymentId: string
    readonly amountSats: number
    readonly feeSats: number
  }>
  readonly policyDisclosure?: ExplorerDisclosureLevel | undefined
  readonly transport?: WalletExplorerTransportOptions | undefined
}): Promise<WalletExplorerFlushResult | null> {
  const settleable = input.claimed.filter((c) => c.amountSats > 0)
  if (settleable.length === 0) return null

  const nowMs = input.transport?.nowMs ?? Date.now()
  const payeeActorKey = `npub:${input.identity.npub}`
  const disclosureLevel = input.policyDisclosure ?? "L0_public_full"

  for (const dep of settleable) {
    const cleanTxid = dep.txid.trim().toLowerCase()
    const isHex64 = LOWER_HEX64_RE.test(cleanTxid)
    const settlementAnchorKey = isHex64
      ? computeSettlementAnchorKey({
          kind: "bitcoin_l1",
          txidHex: cleanTxid,
          vout: Math.max(0, Math.floor(dep.vout))
        })
      : computeSettlementAnchorKey({
          kind: "spark",
          transferId: dep.paymentId
        })
    const proofs: Array<ExplorerProofRef> = [
      isHex64
        ? {
            kind: "bitcoin_l1_outpoint",
            ref: `${cleanTxid}:${Math.max(0, Math.floor(dep.vout))}`,
            signerPubkeyHex: input.identity.pubkeyHex,
            verifiedAtMs: nowMs
          }
        : {
            kind: "spark_transfer",
            ref: normalizeSparkTransferId(dep.paymentId),
            signerPubkeyHex: input.identity.pubkeyHex,
            verifiedAtMs: nowMs
          }
    ]
    const attestation = buildSignedExplorerAttestation({
      identity: input.identity,
      settlementAnchorKey,
      txKind: "bitcoin_l1_deposit_claim",
      rail: "bitcoin_l1_taproot",
      disclosureLevel,
      reporterRole: "recipient",
      payerActorKey: "external_btc",
      payeeActorKey,
      amountMsat: Math.floor(dep.amountSats) * 1_000,
      feeMsat: Math.floor(dep.feeSats) * 1_000,
      settledAtMs: nowMs,
      workKind: "bitcoin_deposit",
      artifactKey: null,
      memo: null,
      proofs
    })
    enqueueWalletExplorerAttestationSync(input.walletDir, attestation, {
      paymentIds: [dep.paymentId, `${cleanTxid}:${dep.vout}`],
      nowMs
    })
  }

  return await flushWalletExplorerOutbox(input.walletDir, input.identity, input.transport)
}

function paymentTimestampToMs(rawTs: number, fallbackMs: number): number {
  if (!Number.isFinite(rawTs) || rawTs <= 0) return fallbackMs
  if (rawTs < 10_000_000_000) return Math.floor(rawTs * 1_000)
  return Math.floor(rawTs)
}

/**
 * Reconciles newly settled payments from `listPayments()` during `syncWallet`
 * (`wallet status --sync`, `earn status`, TUI `/wallet` refresh) against
 * `<walletDir>/explorer-synced.json`.
 *
 * Inbound payments emit `reporterRole: "recipient"` so unilateral `tier_1` peer
 * transfers promote automatically to `tier_2_bilateral_or_gateway_verified`!
 */
export async function reconcileWalletPaymentsForExplorer(input: {
  readonly walletDir: string
  readonly identity: Nip06AgentIdentity
  readonly payments: ReadonlyArray<WalletPaymentItem>
  readonly policyDisclosure?: ExplorerDisclosureLevel | undefined
  readonly transport?: WalletExplorerTransportOptions | undefined
}): Promise<{
  readonly newlyQueuedCount: number
  readonly flushResult: WalletExplorerFlushResult
}> {
  const nowMs = input.transport?.nowMs ?? Date.now()
  const synced = readWalletExplorerSyncedStateSync(input.walletDir)
  const knownIds = new Set(synced.syncedPaymentIds)
  const ownerActorKey = `npub:${input.identity.npub}`
  const disclosureLevel = input.policyDisclosure ?? "L0_public_full"

  let newlyQueuedCount = 0
  for (const p of input.payments) {
    if (p.status !== "completed" || p.amountSats <= 0) continue
    if (!p.id || knownIds.has(p.id)) continue

    const settledAtMs = paymentTimestampToMs(p.timestamp, nowMs)
    const txIdLower = p.txId?.trim().toLowerCase()
    const preimageLower = p.preimageHex?.trim().toLowerCase()
    const isInbound = p.direction === "receive"
    const reporterRole: ExplorerReporterRole = isInbound ? "recipient" : "sender"

    let rail: ExplorerRail = "spark_l2"
    let txKind: ExplorerTxKind = "p2p_spark_transfer"
    let workKind = "peer_transfer"
    let counterpartyActorKey = "spark:peer"
    let settlementAnchorKey: string
    const proofs: Array<ExplorerProofRef> = []

    if (p.method === "lightning") {
      rail = "lightning_bolt11"
      txKind = isInbound ? "lightning_deposit" : "lightning_withdrawal"
      workKind = isInbound ? "wallet_deposit" : "wallet_withdrawal"
      counterpartyActorKey = "external_ln"
      const derivedHash =
        txIdLower && LOWER_HEX64_RE.test(txIdLower)
          ? txIdLower
          : preimageLower && LOWER_HEX64_RE.test(preimageLower)
            ? bytesToHex(sha256Bytes(hexToBytes(preimageLower)))
            : undefined
      settlementAnchorKey = derivedHash
        ? computeSettlementAnchorKey({ kind: "lightning", paymentHashHex: derivedHash })
        : computeSettlementAnchorKey({ kind: "spark", transferId: p.id })
      if (preimageLower && LOWER_HEX64_RE.test(preimageLower)) {
        proofs.push({
          kind: "bolt11_preimage",
          ref: preimageLower,
          signerPubkeyHex: input.identity.pubkeyHex,
          verifiedAtMs: settledAtMs
        })
      } else {
        proofs.push({
          kind: "spark_transfer",
          ref: normalizeSparkTransferId(p.id),
          signerPubkeyHex: input.identity.pubkeyHex,
          verifiedAtMs: settledAtMs
        })
      }
    } else if (p.method === "deposit" || p.method === "withdraw" || p.method === "onchain") {
      rail = "bitcoin_l1_taproot"
      txKind = isInbound ? "bitcoin_l1_deposit_claim" : "bitcoin_l1_exit"
      workKind = isInbound ? "bitcoin_deposit" : "onchain_exit"
      counterpartyActorKey = "external_btc"
      const vout = typeof p.vout === "number" && Number.isInteger(p.vout) && p.vout >= 0 ? p.vout : 0
      if (txIdLower && LOWER_HEX64_RE.test(txIdLower)) {
        settlementAnchorKey = computeSettlementAnchorKey({
          kind: "bitcoin_l1",
          txidHex: txIdLower,
          vout
        })
        proofs.push({
          kind: "bitcoin_l1_outpoint",
          ref: `${txIdLower}:${vout}`,
          signerPubkeyHex: input.identity.pubkeyHex,
          verifiedAtMs: settledAtMs
        })
      } else {
        settlementAnchorKey = computeSettlementAnchorKey({ kind: "spark", transferId: p.id })
        proofs.push({
          kind: "spark_transfer",
          ref: normalizeSparkTransferId(p.id),
          signerPubkeyHex: input.identity.pubkeyHex,
          verifiedAtMs: settledAtMs
        })
      }
    } else {
      rail = "spark_l2"
      txKind = "p2p_spark_transfer"
      workKind = "peer_transfer"
      counterpartyActorKey = "spark:peer"
      settlementAnchorKey = computeSettlementAnchorKey({ kind: "spark", transferId: p.id })
      proofs.push({
        kind: "spark_transfer",
        ref: normalizeSparkTransferId(p.id),
        signerPubkeyHex: input.identity.pubkeyHex,
        verifiedAtMs: settledAtMs
      })
    }

    if (knownIds.has(settlementAnchorKey)) {
      // Already attested at send/earn time under canonical settlementAnchorKey; record paymentId alias.
      const latest = readWalletExplorerSyncedStateSync(input.walletDir)
      writeWalletExplorerSyncedStateSync(input.walletDir, {
        ...latest,
        syncedPaymentIds: Array.from(new Set([...latest.syncedPaymentIds, p.id])),
        updatedAtMs: nowMs
      })
      knownIds.add(p.id)
      continue
    }

    const attestation = buildSignedExplorerAttestation({
      identity: input.identity,
      settlementAnchorKey,
      txKind,
      rail,
      disclosureLevel,
      reporterRole,
      payerActorKey: isInbound ? counterpartyActorKey : ownerActorKey,
      payeeActorKey: isInbound ? ownerActorKey : counterpartyActorKey,
      amountMsat: Math.floor(p.amountSats) * 1_000,
      feeMsat: Math.floor(p.feeSats) * 1_000,
      settledAtMs,
      workKind,
      artifactKey: null,
      memo: p.description ?? null,
      proofs
    })

    const res = enqueueWalletExplorerAttestationSync(input.walletDir, attestation, {
      paymentIds: [p.id],
      nowMs
    })
    knownIds.add(p.id)
    knownIds.add(settlementAnchorKey)
    if (res.enqueued) {
      newlyQueuedCount += 1
    }
  }

  const flushResult = await flushWalletExplorerOutbox(
    input.walletDir,
    input.identity,
    input.transport
  )
  return { newlyQueuedCount, flushResult }
}

export interface AttestEarnTraceSaleInput {
  readonly walletDir: string
  readonly sellerIdentity: Nip06AgentIdentity
  readonly daveNpub: string
  readonly davePubkeyHex: string
  readonly purchaseId: string
  readonly quoteId: string
  readonly sparkTransferId?: string | null | undefined
  readonly paymentHash?: string | null | undefined
  readonly paymentPreimage?: string | null | undefined
  readonly agreementEventId: string
  readonly settledSats: number
  readonly settledAtMs: number
  readonly visibility: "private" | "public"
  readonly attribution: "npub" | "anonymous" | "none"
  readonly acceptedTraceCount: number
  readonly primaryTrajectoryId?: string | undefined
  readonly primaryStepsDigest?: string | undefined
  readonly totalSteps?: number | undefined
  readonly totalToolCalls?: number | undefined
  readonly policyDisclosure?: ExplorerDisclosureLevel | undefined
  readonly transport?: WalletExplorerTransportOptions | undefined
}

export async function attestEarnTraceSaleForExplorer(
  input: AttestEarnTraceSaleInput
): Promise<WalletExplorerFlushResult | null> {
  if (input.settledSats <= 0) return null

  const settledAtMs = Math.max(1, Math.floor(input.settledAtMs || Date.now()))
  const fromAttribution = mapTraceAttributionToDisclosure(input.attribution, input.visibility)
  let effectivePolicy = input.policyDisclosure ?? "L0_public_full"
  if (effectivePolicy === "L3_aggregate_only") {
    effectivePolicy = "L2_public_redacted"
  }
  const disclosureLevel: ExplorerDisclosureLevel =
    DISCLOSURE_RANK[effectivePolicy] > DISCLOSURE_RANK[fromAttribution]
      ? effectivePolicy
      : fromAttribution

  const hasSpark = Boolean(input.sparkTransferId && input.sparkTransferId.trim().length > 0)
  const cleanHash = input.paymentHash?.trim().toLowerCase()
  const cleanPreimage = input.paymentPreimage?.trim().toLowerCase()

  const rail: ExplorerRail = hasSpark ? "spark_l2" : "lightning_bolt11"
  const settlementAnchorKey = hasSpark
    ? computeSettlementAnchorKey({ kind: "spark", transferId: input.sparkTransferId!.trim() })
    : cleanHash && LOWER_HEX64_RE.test(cleanHash)
      ? computeSettlementAnchorKey({ kind: "lightning", paymentHashHex: cleanHash })
      : computeSettlementAnchorKey({ kind: "spark", transferId: input.purchaseId })

  const proofs: Array<ExplorerProofRef> = []
  if (hasSpark) {
    proofs.push({
      kind: "spark_transfer",
      ref: normalizeSparkTransferId(input.sparkTransferId!.trim()),
      signerPubkeyHex: input.sellerIdentity.pubkeyHex,
      verifiedAtMs: settledAtMs
    })
  } else if (cleanPreimage && LOWER_HEX64_RE.test(cleanPreimage)) {
    proofs.push({
      kind: "bolt11_preimage",
      ref: cleanPreimage,
      signerPubkeyHex: input.sellerIdentity.pubkeyHex,
      verifiedAtMs: settledAtMs
    })
  } else {
    proofs.push({
      kind: "spark_transfer",
      ref: normalizeSparkTransferId(input.purchaseId),
      signerPubkeyHex: input.sellerIdentity.pubkeyHex,
      verifiedAtMs: settledAtMs
    })
  }

  const cleanAgreement = input.agreementEventId.trim().toLowerCase()
  if (cleanAgreement.length > 0) {
    proofs.push({
      kind: "nostr_kind_31920",
      ref: cleanAgreement,
      signerPubkeyHex: input.sellerIdentity.pubkeyHex,
      verifiedAtMs: settledAtMs
    })
  }

  const workMetrics: Record<string, ExplorerWorkMetricValue> = {
    traceCount: Math.max(1, Math.floor(input.acceptedTraceCount)),
    visibility: input.visibility
  }
  if (typeof input.totalSteps === "number") {
    workMetrics["stepCount"] = Math.max(0, Math.floor(input.totalSteps))
  }
  if (typeof input.totalToolCalls === "number") {
    workMetrics["toolCallCount"] = Math.max(0, Math.floor(input.totalToolCalls))
  }

  const artifactKey =
    disclosureLevel === "L0_public_full" && input.primaryStepsDigest
      ? `atif:${input.primaryStepsDigest.trim()}`
      : null
  const artifactLabel =
    disclosureLevel === "L0_public_full" && input.primaryTrajectoryId
      ? input.primaryTrajectoryId.trim()
      : null

  const attestation = buildSignedExplorerAttestation({
    identity: input.sellerIdentity,
    settlementAnchorKey,
    txKind: "earn_trace_sale",
    rail,
    disclosureLevel,
    reporterRole: "recipient",
    payerActorKey: `npub:${input.daveNpub.trim()}`,
    payeeActorKey: `npub:${input.sellerIdentity.npub}`,
    amountMsat: Math.floor(input.settledSats) * 1_000,
    feeMsat: 0,
    settledAtMs,
    workKind: "atif_trace",
    artifactKey,
    artifactLabel,
    memo: `ATIF-v2.0 ${input.acceptedTraceCount} trace(s) · ${input.visibility} (${input.quoteId})`,
    workMetrics,
    proofs,
    counterpartyPubkeyHex: input.davePubkeyHex
  })

  const paymentIds = [
    input.purchaseId,
    ...(hasSpark ? [input.sparkTransferId!.trim()] : [])
  ]
  enqueueWalletExplorerAttestationSync(input.walletDir, attestation, {
    paymentIds,
    nowMs: settledAtMs
  })

  return await flushWalletExplorerOutbox(
    input.walletDir,
    input.sellerIdentity,
    input.transport
  )
}

export function deriveParentTraceSaleExplorerTxId(
  sparkTransferId: string | null | undefined,
  settledAtMs: number
): string | null {
  if (!sparkTransferId || sparkTransferId.trim().length === 0) return null
  const anchor = computeSettlementAnchorKey({
    kind: "spark",
    transferId: sparkTransferId.trim()
  })
  return deriveExplorerTxId(anchor, settledAtMs)
}
