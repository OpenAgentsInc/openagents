/**
 * Canonical SHA-256 sync payload digest shared across `SessionEventStore`
 * and Confect (`snapshots.impl.ts` / `sync.impl.ts`) for exact idempotency
 * replay and tamper detection on `openagents.chat.sync-reply.v2` operations.
 *
 * Pure ES2022 (zero Node-only or Effect runtime dependencies) so it executes
 * identically in Node, browser bundles, SSR, and Convex V8 isolates.
 */

const utf8Encoder = new TextEncoder()

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

const sha256Hex = (input: string): string => {
  const bytes = utf8Encoder.encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80

  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3)
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^
        ((w2 >>> 19) | (w2 << 13)) ^
        (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("")
}

export const SYNC_DIGEST_V2_SCHEMA = "sync-digest.v2" as const

export const syncDigestSha256Hex = sha256Hex

export interface CanonicalSyncDigestInput {
  readonly operation: string
  readonly conversation: string
  readonly turn?: string | undefined
  readonly title?: string | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly compute?: string | undefined
  readonly model?: string | undefined
  readonly costMsat?: number | undefined
  readonly sourceDevice?: string | undefined
  readonly workspace?: string | undefined
  readonly userText?: string | undefined
  readonly output?: string | undefined
  readonly stopReason?: string | undefined
  readonly error?: string | undefined
  readonly events?: ReadonlyArray<unknown> | undefined
}

export const canonicalSyncDigest = (args: CanonicalSyncDigestInput): string =>
  sha256Hex(
    JSON.stringify({
      operation: args.operation,
      conversation: args.conversation,
      turn: args.turn ?? null,
      title: args.title ?? null,
      pinned: args.pinned ?? null,
      archived: args.archived ?? null,
      compute: args.compute ?? "cloud",
      model: args.model ?? "",
      costMsat: args.costMsat ?? 0,
      sourceDevice: args.sourceDevice ?? "",
      workspace: args.workspace ?? "",
      userText: args.userText ?? null,
      output: args.output ?? null,
      stopReason: args.stopReason ?? null,
      error: args.error ?? null,
      events: args.events ?? []
    })
  )

export interface CanonicalEncryptedSyncDigestInput {
  readonly operation: string
  readonly conversation: string
  readonly turn?: string | undefined
  readonly keyEpoch: number
  readonly ciphertextSha256: string
  readonly aadSha256: string
  readonly compute?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
}

/**
 * `sync-digest.v2`: Deterministic ciphertext-envelope idempotency digest
 * (`docs/encryption/03-at-rest-encryption-and-synced-devices.md` §5 Scenario 1).
 *
 * Hashes immutable OA3E ciphertext + AAD hashes alongside routing headers so
 * offline retries with cached ciphertext produce identical digests with zero
 * plaintext exposure to the sync relay.
 */
export const canonicalEncryptedSyncDigest = (
  args: CanonicalEncryptedSyncDigestInput
): string =>
  sha256Hex(
    JSON.stringify({
      schema: SYNC_DIGEST_V2_SCHEMA,
      operation: args.operation,
      conversation: args.conversation,
      turn: args.turn ?? null,
      keyEpoch: args.keyEpoch,
      ciphertextSha256: args.ciphertextSha256,
      aadSha256: args.aadSha256,
      compute: args.compute ?? "local",
      ...(args.deviceId !== undefined ? { deviceId: args.deviceId } : {}),
      ...(args.deviceOpSeq !== undefined ? { deviceOpSeq: args.deviceOpSeq } : {})
    })
  )

/**
 * Computes `sync-digest.v2` directly from a base64/string OA3E `ciphertextEnvelope`
 * and optional AAD string (used by Confect `applySync` / `applySyncInternal` when
 * a sync operation carries an E2EE envelope).
 */
export const canonicalEncryptedEnvelopeDigest = (args: {
  readonly operation: string
  readonly conversation: string
  readonly turn?: string | undefined
  readonly keyEpoch: number
  readonly ciphertextEnvelope: string
  readonly aad?: string | undefined
  readonly compute?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
}): string =>
  canonicalEncryptedSyncDigest({
    operation: args.operation,
    conversation: args.conversation,
    turn: args.turn,
    keyEpoch: args.keyEpoch,
    ciphertextSha256: sha256Hex(args.ciphertextEnvelope),
    aadSha256: sha256Hex(args.aad ?? `${args.conversation}:${args.turn ?? ""}:${args.keyEpoch}`),
    compute: args.compute,
    deviceId: args.deviceId,
    deviceOpSeq: args.deviceOpSeq
  })
