/**
 * Community & classroom access gating schemas, pure gate evaluation,
 * and HMAC-SHA256 signed short-lived seat ticket helpers.
 *
 * Pure TypeScript with zero Node-only imports so it runs identically in
 * browsers, Vitest, and Node World Host servers.
 */

import { Schema } from "effect"

export const ACCESS_GATE_MODES = [
  "open",
  "invite_only",
  "allowlist",
  "community_role",
  "classroom_roster"
] as const
export const AccessGateModeSchema = Schema.Literals(ACCESS_GATE_MODES)
export type AccessGateMode = typeof AccessGateModeSchema.Type

export const COMMUNITY_PROVIDERS = [
  "twitch",
  "youtube",
  "patreon",
  "google_classroom"
] as const
export const CommunityProviderSchema = Schema.Literals(COMMUNITY_PROVIDERS)
export type CommunityProvider = typeof CommunityProviderSchema.Type

export const AccessGatePolicySchema = Schema.Struct({
  mode: AccessGateModeSchema,
  provider: Schema.optional(CommunityProviderSchema),
  channelOrCourseId: Schema.optional(Schema.String),
  requiredTier: Schema.optional(Schema.String),
  allowedHandles: Schema.Array(Schema.String),
  classCode: Schema.optional(Schema.String),
  classCodeExpiresAtMs: Schema.optional(Schema.Number),
  allowGuestSeats: Schema.Boolean,
  revokedActorIds: Schema.Array(Schema.String)
})
export type AccessGatePolicy = typeof AccessGatePolicySchema.Type

export const DEFAULT_ACCESS_GATE_POLICY: AccessGatePolicy = {
  mode: "open",
  allowedHandles: [],
  allowGuestSeats: false,
  revokedActorIds: []
}

export const CommunitySeatTicketPayloadSchema = Schema.Struct({
  worldId: Schema.String,
  actorId: Schema.String,
  displayName: Schema.String,
  pubKey: Schema.String,
  gateMode: AccessGateModeSchema,
  seatKind: Schema.Literals(["owner", "member", "guest"]),
  provider: Schema.optional(CommunityProviderSchema),
  channelOrCourseId: Schema.optional(Schema.String),
  tier: Schema.optional(Schema.String),
  classCode: Schema.optional(Schema.String),
  issuedAtMs: Schema.Number,
  expMs: Schema.Number
})
export type CommunitySeatTicketPayload = typeof CommunitySeatTicketPayloadSchema.Type

export interface AccessGateCandidate {
  readonly actorId: string
  readonly role?: string | undefined
  readonly handle?: string | undefined
  readonly inviteCodeProvided?: boolean | undefined
  readonly classCodeProvided?: string | undefined
  readonly verifiedProvider?: CommunityProvider | undefined
  readonly verifiedChannelOrCourseId?: string | undefined
  readonly verifiedTier?: string | undefined
  readonly isVerifiedMember?: boolean | undefined
  readonly verifiedTicket?: CommunitySeatTicketPayload | undefined
  readonly nowMs?: number | undefined
}

export type AccessGateCode =
  | "OPEN"
  | "OWNER_BYPASS"
  | "SEAT_TICKET_VALID"
  | "ALLOWLIST_MATCH"
  | "COMMUNITY_VERIFIED"
  | "CLASSROOM_ROSTER_VERIFIED"
  | "CLASSROOM_CODE_GUEST"
  | "INVITE_VALID"
  | "REVOKED"
  | "INVITE_REQUIRED"
  | "NOT_ALLOWLISTED"
  | "COMMUNITY_REQUIRED"
  | "CLASSROOM_REQUIRED"
  | "CLASS_CODE_EXPIRED"
  | "GUEST_SEATS_DISABLED"

export interface AccessGateEvaluation {
  readonly allowed: boolean
  readonly code: AccessGateCode
  readonly seatKind: "owner" | "member" | "guest" | "none"
  readonly reason?: string | undefined
  readonly instructions?: string | undefined
}

export const normalizeGateHandle = (value: string): string =>
  value.trim().replace(/^@+/, "").toLowerCase()

export const normalizeClassCode = (value: string): string =>
  value.trim().replace(/[\s-]+/g, "").toUpperCase()

const PROVIDER_LABELS: Readonly<Record<CommunityProvider, string>> = {
  twitch: "Twitch",
  youtube: "YouTube",
  patreon: "Patreon",
  google_classroom: "Google Classroom"
}

const parseTierRank = (tier: string | undefined): number | null => {
  if (!tier) return null
  const clean = tier.trim().toLowerCase()
  if (!clean) return null
  if (clean === "1000" || clean === "tier1" || clean === "tier 1" || clean === "1") return 1
  if (clean === "2000" || clean === "tier2" || clean === "tier 2" || clean === "2") return 2
  if (clean === "3000" || clean === "tier3" || clean === "tier 3" || clean === "3") return 3
  const num = Number(clean.replace(/[^0-9.]/g, ""))
  return Number.isFinite(num) && num > 0 ? num : null
}

export const tierSatisfiesRequirement = (
  candidateTier: string | undefined,
  requiredTier: string | undefined
): boolean => {
  if (!requiredTier || !requiredTier.trim()) return true
  if (!candidateTier || !candidateTier.trim()) return false
  if (candidateTier.trim().toLowerCase() === requiredTier.trim().toLowerCase()) return true
  const candRank = parseTierRank(candidateTier)
  const reqRank = parseTierRank(requiredTier)
  if (candRank !== null && reqRank !== null) return candRank >= reqRank
  return false
}

const handleMatchesList = (
  allowedHandles: ReadonlyArray<string>,
  handle: string | undefined,
  actorId: string
): boolean => {
  if (allowedHandles.length === 0) return false
  const allowedSet = new Set(allowedHandles.map(normalizeGateHandle).filter(Boolean))
  if (handle && allowedSet.has(normalizeGateHandle(handle))) return true
  if (actorId && allowedSet.has(normalizeGateHandle(actorId))) return true
  return false
}

const isOwnerOrCoOwner = (role: string | undefined): boolean =>
  role === "owner" || role === "co_owner"

const buildCommunityDenyMessage = (policy: AccessGatePolicy): { reason: string; instructions: string } => {
  const providerLabel = policy.provider ? PROVIDER_LABELS[policy.provider] : "community"
  const target = policy.channelOrCourseId ? ` for ${policy.channelOrCourseId}` : ""
  const tierPart = policy.requiredTier ? ` (tier ${policy.requiredTier})` : ""
  return {
    reason: `Active ${providerLabel} membership${target}${tierPart} is required to join this world.`,
    instructions: `Verify an active ${providerLabel} membership${target}${tierPart} to receive a seat ticket.`
  }
}

export const evaluateAccessGate = (
  policy: AccessGatePolicy | undefined,
  candidate: AccessGateCandidate
): AccessGateEvaluation => {
  const nowMs = candidate.nowMs ?? Date.now()

  if (isOwnerOrCoOwner(candidate.role)) {
    return { allowed: true, code: "OWNER_BYPASS", seatKind: "owner" }
  }

  if (!policy) {
    return { allowed: true, code: "OPEN", seatKind: "member" }
  }

  if (policy.revokedActorIds.includes(candidate.actorId)) {
    return {
      allowed: false,
      code: "REVOKED",
      seatKind: "none",
      reason: "Access to this world has been revoked.",
      instructions: "Ask the world host or teacher to restore your access."
    }
  }

  if (policy.mode === "open") {
    return { allowed: true, code: "OPEN", seatKind: "member" }
  }

  // Validate cached/presented seat ticket against current policy
  const ticket = candidate.verifiedTicket
  if (ticket && ticket.actorId === candidate.actorId && nowMs <= ticket.expMs) {
    const modeMatches = ticket.gateMode === policy.mode
    if (modeMatches) {
      if (ticket.seatKind === "guest" && policy.mode === "classroom_roster") {
        const classActive =
          policy.allowGuestSeats &&
          Boolean(policy.classCode) &&
          ticket.classCode !== undefined &&
          normalizeClassCode(ticket.classCode) === normalizeClassCode(policy.classCode!) &&
          (policy.classCodeExpiresAtMs === undefined || nowMs <= policy.classCodeExpiresAtMs)
        if (classActive) {
          return { allowed: true, code: "SEAT_TICKET_VALID", seatKind: "guest" }
        }
      } else {
        const providerOk = !policy.provider || ticket.provider === policy.provider || ticket.seatKind === "owner"
        const channelOk =
          !policy.channelOrCourseId ||
          normalizeGateHandle(ticket.channelOrCourseId ?? "") ===
            normalizeGateHandle(policy.channelOrCourseId)
        const tierOk = tierSatisfiesRequirement(ticket.tier, policy.requiredTier)
        if (providerOk && channelOk && tierOk) {
          return { allowed: true, code: "SEAT_TICKET_VALID", seatKind: ticket.seatKind }
        }
      }
    }
  }

  switch (policy.mode) {
    case "invite_only": {
      if (candidate.inviteCodeProvided) {
        return { allowed: true, code: "INVITE_VALID", seatKind: "member" }
      }
      return {
        allowed: false,
        code: "INVITE_REQUIRED",
        seatKind: "none",
        reason: "An invite code is required to join this world.",
        instructions: "Open the invite link or enter the world invite code from the host."
      }
    }

    case "allowlist": {
      if (handleMatchesList(policy.allowedHandles, candidate.handle, candidate.actorId)) {
        return { allowed: true, code: "ALLOWLIST_MATCH", seatKind: "member" }
      }
      return {
        allowed: false,
        code: "NOT_ALLOWLISTED",
        seatKind: "none",
        reason: "Your handle is not on this world's allowlist.",
        instructions: "Ask the host to add your handle to the allowlist."
      }
    }

    case "community_role": {
      if (handleMatchesList(policy.allowedHandles, candidate.handle, candidate.actorId)) {
        return { allowed: true, code: "ALLOWLIST_MATCH", seatKind: "member" }
      }
      const providerOk = !policy.provider || candidate.verifiedProvider === policy.provider
      const channelOk =
        !policy.channelOrCourseId ||
        normalizeGateHandle(candidate.verifiedChannelOrCourseId ?? "") ===
          normalizeGateHandle(policy.channelOrCourseId)
      const tierOk = tierSatisfiesRequirement(candidate.verifiedTier, policy.requiredTier)
      if (candidate.isVerifiedMember && providerOk && channelOk && tierOk) {
        return { allowed: true, code: "COMMUNITY_VERIFIED", seatKind: "member" }
      }
      const msg = buildCommunityDenyMessage(policy)
      return {
        allowed: false,
        code: "COMMUNITY_REQUIRED",
        seatKind: "none",
        reason: msg.reason,
        instructions: msg.instructions
      }
    }

    case "classroom_roster": {
      const rosterMatch =
        handleMatchesList(policy.allowedHandles, candidate.handle, candidate.actorId) ||
        (candidate.isVerifiedMember === true &&
          (!policy.provider || candidate.verifiedProvider === policy.provider) &&
          (!policy.channelOrCourseId ||
            normalizeGateHandle(candidate.verifiedChannelOrCourseId ?? "") ===
              normalizeGateHandle(policy.channelOrCourseId)))
      if (rosterMatch) {
        return { allowed: true, code: "CLASSROOM_ROSTER_VERIFIED", seatKind: "member" }
      }

      if (candidate.classCodeProvided && candidate.classCodeProvided.trim().length > 0) {
        if (!policy.allowGuestSeats) {
          return {
            allowed: false,
            code: "GUEST_SEATS_DISABLED",
            seatKind: "none",
            reason: "Drop-in guest seats are disabled for this classroom.",
            instructions: "Join with a student account on the Google Classroom roster."
          }
        }
        if (!policy.classCode) {
          return {
            allowed: false,
            code: "CLASS_CODE_EXPIRED",
            seatKind: "none",
            reason: "This classroom session has ended.",
            instructions: "Ask your teacher to generate a new class join code."
          }
        }
        if (policy.classCodeExpiresAtMs !== undefined && nowMs > policy.classCodeExpiresAtMs) {
          return {
            allowed: false,
            code: "CLASS_CODE_EXPIRED",
            seatKind: "none",
            reason: "Class join code has expired.",
            instructions: "Ask your teacher for the latest rotating class join code."
          }
        }
        if (normalizeClassCode(candidate.classCodeProvided) === normalizeClassCode(policy.classCode)) {
          return { allowed: true, code: "CLASSROOM_CODE_GUEST", seatKind: "guest" }
        }
      }

      return {
        allowed: false,
        code: "CLASSROOM_REQUIRED",
        seatKind: "none",
        reason: "Classroom roster membership or an active class code is required to join.",
        instructions:
          "Sign in with your Google Classroom student account or enter your teacher's current class code."
      }
    }
  }
}

export const computeSetAccessGateKicks = (
  ownerActorId: string,
  members: Readonly<Record<string, { readonly role: string }>>,
  players: Readonly<Record<string, { readonly actorId: string; readonly displayName: string; readonly connected: boolean; readonly inReconnectHold: boolean }>>,
  policy: AccessGatePolicy,
  kickIneligible = true
): ReadonlyArray<string> => {
  const kicked: Array<string> = []
  const revoked = new Set(policy.revokedActorIds)
  for (const [pid, player] of Object.entries(players)) {
    const role = pid === ownerActorId ? "owner" : (members[pid]?.role ?? "builder")
    if (isOwnerOrCoOwner(role)) continue
    const active = player.connected || player.inReconnectHold
    if (!active) continue
    if (revoked.has(pid)) {
      kicked.push(pid)
      continue
    }
    if (!kickIneligible) continue
    if (policy.mode === "classroom_roster" && !policy.allowGuestSeats) {
      if (!handleMatchesList(policy.allowedHandles, player.displayName, pid)) {
        kicked.push(pid)
      }
    } else if (policy.mode === "allowlist") {
      if (!handleMatchesList(policy.allowedHandles, player.displayName, pid)) {
        kicked.push(pid)
      }
    }
  }
  return kicked
}

export const applySetAccessGateTransition = <
  TPlayer extends { readonly actorId: string; readonly displayName: string; readonly connected: boolean; readonly inReconnectHold: boolean }
>(
  state: {
    readonly manifest: { readonly ownerActorId: string }
    readonly members: Readonly<Record<string, { readonly role: string }>>
    readonly players: Readonly<Record<string, TPlayer>>
  },
  policy: AccessGatePolicy,
  kickIneligible = true
): {
  readonly kicked: ReadonlyArray<string>
  readonly nextPlayers: Record<string, TPlayer>
} => {
  const kicked = computeSetAccessGateKicks(
    state.manifest.ownerActorId,
    state.members,
    state.players,
    policy,
    kickIneligible
  )
  const nextPlayers: Record<string, TPlayer> = { ...state.players }
  for (const pid of kicked) {
    const p = nextPlayers[pid]
    if (p) nextPlayers[pid] = { ...p, connected: false, inReconnectHold: false }
  }
  return { kicked, nextPlayers }
}

// ---- Pure-TS FIPS 180-4 SHA-256 & RFC 2104 HMAC-SHA256 (Browser + Node isomorphic) ----

const firstPrimes = (count: number): ReadonlyArray<number> => {
  const primes: Array<number> = []
  let candidate = 2
  while (primes.length < count) {
    let isPrime = true
    for (let d = 2; d * d <= candidate; d++) {
      if (candidate % d === 0) {
        isPrime = false
        break
      }
    }
    if (isPrime) primes.push(candidate)
    candidate += 1
  }
  return primes
}

const SHA256_PRIMES = firstPrimes(64)
const SHA256_INIT = SHA256_PRIMES.slice(0, 8).map((p) => Math.floor((Math.sqrt(p) % 1) * 4294967296) >>> 0)
const SHA256_K = SHA256_PRIMES.map((p) => Math.floor((Math.cbrt(p) % 1) * 4294967296) >>> 0)

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

const sha256Bytes = (data: Uint8Array): Uint8Array => {
  const bitLen = data.length * 8
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(data)
  buf[data.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let [h0, h1, h2, h3, h4, h5, h6, h7] = SHA256_INIT as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number
  ]
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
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
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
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

  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  const words = [h0, h1, h2, h3, h4, h5, h6, h7]
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, words[i]!, false)
  return out
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

const fromBase64Url = (encoded: string): Uint8Array => {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export const hmacSha256Base64Url = (secret: string, message: string): string => {
  const blockSize = 64
  let keyBytes: Uint8Array = textEncoder.encode(secret)
  if (keyBytes.length > blockSize) keyBytes = sha256Bytes(keyBytes)
  const oPad = new Uint8Array(blockSize)
  const iPad = new Uint8Array(blockSize)
  for (let i = 0; i < blockSize; i++) {
    const k = i < keyBytes.length ? keyBytes[i]! : 0
    oPad[i] = k ^ 0x5c
    iPad[i] = k ^ 0x36
  }
  const msgBytes = textEncoder.encode(message)
  const inner = new Uint8Array(blockSize + msgBytes.length)
  inner.set(iPad)
  inner.set(msgBytes, blockSize)
  const innerHash = sha256Bytes(inner)
  const outer = new Uint8Array(blockSize + innerHash.length)
  outer.set(oPad)
  outer.set(innerHash, blockSize)
  return toBase64Url(sha256Bytes(outer))
}

const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export const signCommunitySeatTicket = (
  secret: string,
  payload: CommunitySeatTicketPayload
): string => {
  const validated = Schema.decodeUnknownSync(CommunitySeatTicketPayloadSchema)(payload)
  const encoded = toBase64Url(textEncoder.encode(JSON.stringify(validated)))
  const sig = hmacSha256Base64Url(secret, encoded)
  return `${encoded}.${sig}`
}

export type SeatTicketVerificationResult =
  | { readonly ok: true; readonly payload: CommunitySeatTicketPayload }
  | { readonly ok: false; readonly reason: string }

export const verifyCommunitySeatTicket = (
  secret: string,
  token: string,
  expectedWorldId: string,
  expectedActorId?: string,
  nowMs = Date.now()
): SeatTicketVerificationResult => {
  const parts = token.split(".")
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "Malformed seat ticket." }
  }
  const [encoded, sig] = parts
  const expectedSig = hmacSha256Base64Url(secret, encoded)
  if (!constantTimeEqual(sig, expectedSig)) {
    return { ok: false, reason: "Invalid seat ticket signature." }
  }
  try {
    const rawJson = textDecoder.decode(fromBase64Url(encoded))
    const payload = Schema.decodeUnknownSync(CommunitySeatTicketPayloadSchema)(JSON.parse(rawJson))
    if (payload.worldId !== expectedWorldId) {
      return { ok: false, reason: "Seat ticket is for a different world." }
    }
    if (expectedActorId && payload.actorId !== expectedActorId) {
      return { ok: false, reason: "Seat ticket belongs to a different player." }
    }
    if (nowMs > payload.expMs) {
      return { ok: false, reason: "Seat ticket has expired." }
    }
    return { ok: true, payload }
  } catch {
    return { ok: false, reason: "Unable to decode seat ticket." }
  }
}
