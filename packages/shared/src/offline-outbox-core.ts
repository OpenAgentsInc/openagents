/**
 * Platform-agnostic durable encrypted `OfflineOutbox` core state machine
 * (`docs/encryption/03-at-rest-encryption-and-synced-devices.md` §5 Scenarios 1–3).
 *
 * Guarantees:
 *   1. Seals every queued mutation ONCE into an `OA3E` ciphertext envelope and caches
 *      the exact ciphertext bytes + `sync-digest.v2` so flaky-network retries are
 *      byte-identical and idempotent.
 *   2. Assigns strictly monotonic `deviceOpSeq` (`1, 2, 3...`) per device so Convex
 *      `devices.lastCommittedDeviceOpSeq` deduplicates replays even after >30 days offline.
 *   3. Handles `409 EPOCH_STALE` by atomically re-sealing every pending outbox entry
 *      from old epoch -> `newEpoch` (`reSealPendingForEpoch`) while preserving `opId`
 *      and `deviceOpSeq`.
 *   4. Halts cleanly on `401 DEVICE_REVOKED`.
 *
 * Strictly isomorphic (zero `node:*` imports) — wire to IndexedDB on Web,
 * encrypted SQLite on Desktop/iOS/Android, or `InMemoryOutboxStorage` in tests.
 */

import {
  bytesToBase64,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  sealOa3e,
  type Oa3eSuiteId
} from "./e2ee-v3.ts"
import { sha256Hex, utf8Encode } from "./sha256.ts"
import { canonicalEncryptedSyncDigest } from "./sync-digest.ts"

export type EncryptedOutboxEntryStatus = "pending" | "syncing" | "failed"

export interface EncryptedOutboxEntry {
  readonly opId: string
  readonly deviceId: string
  readonly deviceOpSeq: number
  readonly conversationId: string
  readonly turnId?: string | undefined
  readonly compute: "local" | "cloud" | "sandbox"
  readonly keyEpoch: number
  readonly suiteId: Oa3eSuiteId
  readonly aad: string
  /** Exact cached OA3E ciphertext bytes encoded as base64 for deterministic retry */
  readonly ciphertextEnvelopeB64: string
  readonly ciphertextSha256: string
  readonly aadSha256: string
  /** `sync-digest.v2` hash over immutable envelope + routing headers */
  readonly digest: string
  readonly status: EncryptedOutboxEntryStatus
  readonly attempts: number
  readonly lastError: string | null
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface EncryptedOutboxMetadata {
  readonly deviceId: string
  readonly nextDeviceOpSeq: number
  readonly lastAckedDeviceOpSeq: number
  readonly currentKeyEpoch: number
  readonly revoked: boolean
}

export interface EncryptedOutboxStorage {
  loadMetadata(deviceId: string): Promise<EncryptedOutboxMetadata | null>
  saveMetadata(meta: EncryptedOutboxMetadata): Promise<void>
  listEntries(deviceId: string): Promise<ReadonlyArray<EncryptedOutboxEntry>>
  putEntry(entry: EncryptedOutboxEntry): Promise<void>
  replaceAllEntries(
    deviceId: string,
    entries: ReadonlyArray<EncryptedOutboxEntry>
  ): Promise<void>
  deleteEntry(deviceId: string, opId: string): Promise<void>
}

export type OutboxDeliveryOutcome =
  | { readonly kind: "ok"; readonly replayed?: boolean | undefined }
  | {
      readonly kind: "epoch_stale"
      readonly minWriteEpoch: number
      readonly currentEpoch: number
    }
  | { readonly kind: "device_revoked"; readonly reason?: string | undefined }
  | { readonly kind: "retryable_error"; readonly message: string }

export type OutboxTransport = (entry: EncryptedOutboxEntry) => Promise<OutboxDeliveryOutcome>

export type ReSealEntryFn = (
  entry: EncryptedOutboxEntry,
  newEpoch: number
) => Promise<{
  readonly ciphertextEnvelopeB64: string
  readonly aad?: string | undefined
  readonly suiteId?: Oa3eSuiteId | undefined
}>

export interface EncryptedOutboxFlushResult {
  readonly flushed: number
  readonly replayed: number
  readonly remaining: number
  readonly epochStale: {
    readonly minWriteEpoch: number
    readonly currentEpoch: number
  } | null
  readonly deviceRevoked: boolean
  readonly lastError: string | null
}

/**
 * In-memory reference storage adapter (also useful for tests and ephemeral workers).
 */
export class InMemoryEncryptedOutboxStorage implements EncryptedOutboxStorage {
  private readonly metaByDevice = new Map<string, EncryptedOutboxMetadata>()
  private readonly entriesByDevice = new Map<string, Map<string, EncryptedOutboxEntry>>()

  async loadMetadata(deviceId: string): Promise<EncryptedOutboxMetadata | null> {
    return this.metaByDevice.get(deviceId) ?? null
  }

  async saveMetadata(meta: EncryptedOutboxMetadata): Promise<void> {
    this.metaByDevice.set(meta.deviceId, { ...meta })
  }

  async listEntries(deviceId: string): Promise<ReadonlyArray<EncryptedOutboxEntry>> {
    const map = this.entriesByDevice.get(deviceId)
    if (!map) return []
    return [...map.values()].sort((a, b) => a.deviceOpSeq - b.deviceOpSeq)
  }

  async putEntry(entry: EncryptedOutboxEntry): Promise<void> {
    let map = this.entriesByDevice.get(entry.deviceId)
    if (!map) {
      map = new Map()
      this.entriesByDevice.set(entry.deviceId, map)
    }
    map.set(entry.opId, entry)
  }

  async replaceAllEntries(
    deviceId: string,
    entries: ReadonlyArray<EncryptedOutboxEntry>
  ): Promise<void> {
    const next = new Map<string, EncryptedOutboxEntry>()
    for (const e of entries) {
      next.set(e.opId, e)
    }
    this.entriesByDevice.set(deviceId, next)
  }

  async deleteEntry(deviceId: string, opId: string): Promise<void> {
    this.entriesByDevice.get(deviceId)?.delete(opId)
  }
}

export interface EnqueueEncryptedOpInput {
  readonly opId: string
  readonly conversationId: string
  readonly turnId?: string | undefined
  readonly compute?: "local" | "cloud" | "sandbox" | undefined
  readonly plaintext: Uint8Array | string
  readonly epochBaseKey32: Uint8Array
  readonly keyEpoch?: number | undefined
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly aad?: string | undefined
}

export class EncryptedOfflineOutboxCore {
  readonly deviceId: string
  private readonly storage: EncryptedOutboxStorage
  private readonly now: () => number

  constructor(options: {
    readonly deviceId: string
    readonly storage?: EncryptedOutboxStorage | undefined
    readonly now?: (() => number) | undefined
  }) {
    this.deviceId = options.deviceId
    this.storage = options.storage ?? new InMemoryEncryptedOutboxStorage()
    this.now = options.now ?? (() => Date.now())
  }

  async getMetadata(): Promise<EncryptedOutboxMetadata> {
    const existing = await this.storage.loadMetadata(this.deviceId)
    if (existing) return existing
    const initial: EncryptedOutboxMetadata = {
      deviceId: this.deviceId,
      nextDeviceOpSeq: 1,
      lastAckedDeviceOpSeq: 0,
      currentKeyEpoch: 1,
      revoked: false
    }
    await this.storage.saveMetadata(initial)
    return initial
  }

  async listPending(): Promise<ReadonlyArray<EncryptedOutboxEntry>> {
    return this.storage.listEntries(this.deviceId)
  }

  /**
   * Seals an operation ONCE into an `OA3E` envelope, assigns the next monotonic
   * `deviceOpSeq`, computes its `sync-digest.v2`, and durably stores the exact
   * ciphertext bytes for deterministic retry.
   */
  async enqueue(input: EnqueueEncryptedOpInput): Promise<EncryptedOutboxEntry> {
    const meta = await this.getMetadata()
    if (meta.revoked) {
      throw new Error(`Device ${this.deviceId} is revoked; cannot enqueue offline ops`)
    }

    // Deduplicate if the same opId was already enqueued (return cached exact ciphertext!)
    const existingEntries = await this.storage.listEntries(this.deviceId)
    const duplicate = existingEntries.find((e) => e.opId === input.opId)
    if (duplicate) {
      return duplicate
    }

    const keyEpoch = input.keyEpoch ?? meta.currentKeyEpoch
    const suiteId = input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
    const compute = input.compute ?? "local"
    const deviceOpSeq = meta.nextDeviceOpSeq
    const aad =
      input.aad ??
      `${input.conversationId}:${input.turnId ?? ""}:${keyEpoch}:${this.deviceId}:${deviceOpSeq}`

    const plaintextBytes =
      typeof input.plaintext === "string" ? utf8Encode(input.plaintext) : input.plaintext
    const sealed = sealOa3e(plaintextBytes, {
      suiteId,
      epochId: keyEpoch,
      epochBaseKey: input.epochBaseKey32,
      aad
    })

    const ciphertextEnvelopeB64 = bytesToBase64(sealed)
    const ciphertextSha256 = sha256Hex(ciphertextEnvelopeB64)
    const aadSha256 = sha256Hex(aad)
    const digest = canonicalEncryptedSyncDigest({
      operation: input.opId,
      conversation: input.conversationId,
      turn: input.turnId,
      keyEpoch,
      ciphertextSha256,
      aadSha256,
      compute,
      deviceId: this.deviceId,
      deviceOpSeq
    })

    const ts = this.now()
    const entry: EncryptedOutboxEntry = {
      opId: input.opId,
      deviceId: this.deviceId,
      deviceOpSeq,
      conversationId: input.conversationId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      compute,
      keyEpoch,
      suiteId,
      aad,
      ciphertextEnvelopeB64,
      ciphertextSha256,
      aadSha256,
      digest,
      status: "pending",
      attempts: 0,
      lastError: null,
      createdAtMs: ts,
      updatedAtMs: ts
    }

    await this.storage.putEntry(entry)
    await this.storage.saveMetadata({
      ...meta,
      nextDeviceOpSeq: deviceOpSeq + 1,
      currentKeyEpoch: Math.max(meta.currentKeyEpoch, keyEpoch)
    })

    return entry
  }

  /**
   * Atomically re-seals all pending outbox entries to `newEpoch` after receiving
   * `409 EPOCH_STALE`, preserving `opId` and monotonic `deviceOpSeq`.
   */
  async reSealPendingForEpoch(
    newEpoch: number,
    reSealFn: ReSealEntryFn
  ): Promise<ReadonlyArray<EncryptedOutboxEntry>> {
    if (!Number.isInteger(newEpoch) || newEpoch < 1) {
      throw new RangeError(`Invalid target epoch for re-seal: ${newEpoch}`)
    }
    const meta = await this.getMetadata()
    const pending = await this.storage.listEntries(this.deviceId)
    const ts = this.now()
    const updated: Array<EncryptedOutboxEntry> = []

    for (const entry of pending) {
      if (entry.keyEpoch >= newEpoch) {
        updated.push(entry)
        continue
      }
      const resealed = await reSealFn(entry, newEpoch)
      const nextAad =
        resealed.aad ??
        `${entry.conversationId}:${entry.turnId ?? ""}:${newEpoch}:${entry.deviceId}:${entry.deviceOpSeq}`
      const nextSuiteId = resealed.suiteId ?? entry.suiteId
      const ciphertextSha256 = sha256Hex(resealed.ciphertextEnvelopeB64)
      const aadSha256 = sha256Hex(nextAad)
      const digest = canonicalEncryptedSyncDigest({
        operation: entry.opId,
        conversation: entry.conversationId,
        turn: entry.turnId,
        keyEpoch: newEpoch,
        ciphertextSha256,
        aadSha256,
        compute: entry.compute,
        deviceId: entry.deviceId,
        deviceOpSeq: entry.deviceOpSeq
      })
      updated.push({
        ...entry,
        keyEpoch: newEpoch,
        suiteId: nextSuiteId,
        aad: nextAad,
        ciphertextEnvelopeB64: resealed.ciphertextEnvelopeB64,
        ciphertextSha256,
        aadSha256,
        digest,
        status: "pending",
        lastError: null,
        updatedAtMs: ts
      })
    }

    await this.storage.replaceAllEntries(this.deviceId, updated)
    await this.storage.saveMetadata({
      ...meta,
      currentKeyEpoch: Math.max(meta.currentKeyEpoch, newEpoch)
    })
    return updated
  }

  /**
   * Flushes pending entries in strict `deviceOpSeq` order using cached ciphertext bytes.
   * Stops immediately on `EPOCH_STALE`, `DEVICE_REVOKED`, or transient transport failure
   * to preserve FIFO causality per device.
   */
  async flush(
    transport: OutboxTransport,
    options?: {
      readonly onEpochStale?: (
        minWriteEpoch: number,
        currentEpoch: number
      ) => Promise<ReSealEntryFn | null>
      readonly maxEpochRetries?: number | undefined
    }
  ): Promise<EncryptedOutboxFlushResult> {
    let meta = await this.getMetadata()
    if (meta.revoked) {
      const remaining = (await this.storage.listEntries(this.deviceId)).length
      return {
        flushed: 0,
        replayed: 0,
        remaining,
        epochStale: null,
        deviceRevoked: true,
        lastError: "DEVICE_REVOKED"
      }
    }

    let flushed = 0
    let replayed = 0
    let epochRetries = 0
    const maxEpochRetries = options?.maxEpochRetries ?? 2

    while (true) {
      const entries = await this.storage.listEntries(this.deviceId)
      if (entries.length === 0) {
        return {
          flushed,
          replayed,
          remaining: 0,
          epochStale: null,
          deviceRevoked: false,
          lastError: null
        }
      }

      const next = entries[0]!
      const syncingEntry: EncryptedOutboxEntry = {
        ...next,
        status: "syncing",
        attempts: next.attempts + 1,
        updatedAtMs: this.now()
      }
      await this.storage.putEntry(syncingEntry)

      const outcome = await transport(syncingEntry)

      if (outcome.kind === "ok") {
        await this.storage.deleteEntry(this.deviceId, next.opId)
        flushed += 1
        if (outcome.replayed) replayed += 1
        meta = {
          ...meta,
          lastAckedDeviceOpSeq: Math.max(meta.lastAckedDeviceOpSeq, next.deviceOpSeq)
        }
        await this.storage.saveMetadata(meta)
        continue
      }

      if (outcome.kind === "device_revoked") {
        await this.storage.putEntry({
          ...syncingEntry,
          status: "failed",
          lastError: outcome.reason ?? "DEVICE_REVOKED",
          updatedAtMs: this.now()
        })
        meta = { ...meta, revoked: true }
        await this.storage.saveMetadata(meta)
        const remaining = (await this.storage.listEntries(this.deviceId)).length
        return {
          flushed,
          replayed,
          remaining,
          epochStale: null,
          deviceRevoked: true,
          lastError: outcome.reason ?? "DEVICE_REVOKED"
        }
      }

      if (outcome.kind === "epoch_stale") {
        await this.storage.putEntry({
          ...syncingEntry,
          status: "pending",
          lastError: `EPOCH_STALE:${outcome.minWriteEpoch}`,
          updatedAtMs: this.now()
        })
        if (options?.onEpochStale && epochRetries < maxEpochRetries) {
          const reSealFn = await options.onEpochStale(
            outcome.minWriteEpoch,
            outcome.currentEpoch
          )
          if (reSealFn) {
            epochRetries += 1
            await this.reSealPendingForEpoch(outcome.currentEpoch, reSealFn)
            meta = await this.getMetadata()
            continue
          }
        }
        const remaining = (await this.storage.listEntries(this.deviceId)).length
        return {
          flushed,
          replayed,
          remaining,
          epochStale: {
            minWriteEpoch: outcome.minWriteEpoch,
            currentEpoch: outcome.currentEpoch
          },
          deviceRevoked: false,
          lastError: `EPOCH_STALE:${outcome.minWriteEpoch}`
        }
      }

      // retryable_error — keep exact cached ciphertext for deterministic retry
      await this.storage.putEntry({
        ...syncingEntry,
        status: "failed",
        lastError: outcome.message,
        updatedAtMs: this.now()
      })
      const remaining = (await this.storage.listEntries(this.deviceId)).length
      return {
        flushed,
        replayed,
        remaining,
        epochStale: null,
        deviceRevoked: false,
        lastError: outcome.message
      }
    }
  }
}
