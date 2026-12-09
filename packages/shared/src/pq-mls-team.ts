/**
 * Wave E5 · PQ-MLS Team Group Ratcheting (`RFC 9420` Left-Balanced Binary TreeKEM
 * with hybrid `X25519 + ML-KEM-768` path secrets and `Ed25519 + ML-DSA-65` signed Commits).
 *
 * Designed for shared Team workspaces (`conversations.teamId`) requiring:
 *   - `O(log N)` member removal & Post-Compromise Security (PCS)
 *   - Forward secrecy via per-epoch key schedule ratcheting
 *   - Dual classical + PQ commit signatures preventing quantum forgery
 *   - `OA3E` (`openagents.e2ee.v3`) application message framing
 *
 * Strictly isomorphic (zero `node:*` imports); accepts any `Oa3eCryptoProvider`.
 */

import { Schema } from "effect"
import { recordNonFatalError } from "./error-format.ts"

const decodeWelcomePayloadJsonSync = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)
import {
  CRYPTO_FAMILY_CLASSICAL_ECC,
  CRYPTO_FAMILY_CODE_BASED,
  CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_KNOWN_MASK,
  CRYPTO_FAMILY_PQ_MASK,
  CRYPTO_FAMILY_STRUCTURED_LATTICE,
  CRYPTO_FAMILY_UNSTRUCTURED_LATTICE,
  CXS_CRYPTO_ALLOW,
  CXS_CRYPTO_DENY_BANNED_FAMILY,
  CXS_CRYPTO_DENY_NOT_ORTHOGONAL,
  CXS_CRYPTO_DENY_NO_HASH_ROOT,
  admitCryptoFamily,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  constantTimeEqual,
  getDefaultOa3eCryptoProvider,
  hkdfSha256,
  hmacSha256,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  openOa3e,
  randomBytes,
  sealOa3e,
  xchacha20Poly1305Open,
  xchacha20Poly1305Seal,
  zeroizeBytes,
  type HybridKemKeyPair,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eCryptoProvider
} from "./e2ee-v3.ts"
import { base64ToBytes, bytesToBase64, writeU32Be, writeU64Be } from "./e2ee-v3-primitives.ts"
import { concatBytes, utf8Encode } from "./sha256.ts"

export const PQ_MLS_CIPHERSUITE =
  "MLS_256_X25519MLKEM768_CHACHA20POLY1305_SHA512_MLDSA65" as const

// RFC-003 PQ-MLS numeric ciphersuite IDs & #authority admission verdicts (`runtime/crypto/pq_mls_tree.coax`).
export const PQ_MLS_SUITE_HYBRID_768 = 0xf001 as const
export const PQ_MLS_SUITE_HYBRID_1024 = 0xf002 as const
export const PQ_MLS_SUITE_ORTHOGONAL_V3 = 0xf003 as const

export const PQ_MLS_HASH_ROOT_SLH_DSA = 0x01 as const
export const PQ_MLS_HASH_ROOT_SHRINCS = 0x02 as const
export type PqMlsHashRootAlg =
  | typeof PQ_MLS_HASH_ROOT_SLH_DSA
  | typeof PQ_MLS_HASH_ROOT_SHRINCS

export const PQ_MLS_MAX_LEAVES = 65_536 as const
export const PQ_MLS_OOB_PSK_MIN_BYTES = 16 as const
export const PQ_MLS_OOB_PSK_MAX_BYTES = 256 as const

export const PQ_MLS_ALLOW = 0 as const
export const PQ_MLS_DENY_CIPHERSUITE = 1 as const
export const PQ_MLS_DENY_EPOCH_NON_MONOTONIC = 2 as const
export const PQ_MLS_DENY_INVALID_LEAF = 3 as const
export const PQ_MLS_DENY_SENDER_REMOVED = 4 as const
export const PQ_MLS_DENY_MISSING_PQ_PATH = 5 as const
export const PQ_MLS_DENY_MISSING_HYBRID_SIG = 6 as const
export const PQ_MLS_DENY_BANNED_FAMILY = 7 as const
export const PQ_MLS_DENY_PSK_MISMATCH = 8 as const
export const PQ_MLS_DENY_MISSING_HASH_ROOT = 9 as const

export {
  CRYPTO_FAMILY_CLASSICAL_ECC,
  CRYPTO_FAMILY_CODE_BASED,
  CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_KNOWN_MASK,
  CRYPTO_FAMILY_PQ_MASK,
  CRYPTO_FAMILY_STRUCTURED_LATTICE,
  CRYPTO_FAMILY_UNSTRUCTURED_LATTICE,
  CXS_CRYPTO_ALLOW,
  CXS_CRYPTO_DENY_BANNED_FAMILY,
  CXS_CRYPTO_DENY_NOT_ORTHOGONAL,
  CXS_CRYPTO_DENY_NO_HASH_ROOT,
  admitCryptoFamily
}

// ---------------------------------------------------------------------------
// Left-Balanced Binary Tree (RFC 9420 Appendix C) Math
// ---------------------------------------------------------------------------

export const lbbtNodeWidth = (leafCount: number): number =>
  leafCount <= 0 ? 0 : 2 * (leafCount - 1) + 1

export const lbbtLeafToNode = (leafIndex: number): number => 2 * leafIndex

export const lbbtIsLeaf = (nodeIndex: number): boolean => (nodeIndex & 1) === 0

export const lbbtLevel = (nodeIndex: number): number => {
  if ((nodeIndex & 1) === 0) return 0
  let k = 0
  while (((nodeIndex >>> k) & 1) === 1) k += 1
  return k
}

const floorLog2 = (x: number): number => {
  if (x <= 0) return 0
  let k = 0
  while (x >> k > 1) k += 1
  return k
}

export const lbbtRoot = (leafCount: number): number => {
  const w = lbbtNodeWidth(leafCount)
  if (w === 0) return 0
  return (1 << floorLog2(w)) - 1
}

export const lbbtLeft = (nodeIndex: number): number => {
  const k = lbbtLevel(nodeIndex)
  if (k === 0) throw new RangeError(`Leaf node ${nodeIndex} has no left child`)
  return nodeIndex ^ (1 << (k - 1))
}

export const lbbtRight = (nodeIndex: number, leafCount: number): number => {
  const k = lbbtLevel(nodeIndex)
  if (k === 0) throw new RangeError(`Leaf node ${nodeIndex} has no right child`)
  const w = lbbtNodeWidth(leafCount)
  let r = nodeIndex ^ (3 << (k - 1))
  while (r >= w) {
    r = lbbtLeft(r)
  }
  return r
}

const lbbtParentStep = (nodeIndex: number): number => {
  const k = lbbtLevel(nodeIndex)
  const b = (nodeIndex >>> (k + 1)) & 1
  return (nodeIndex | (1 << k)) ^ (b << (k + 1))
}

export const lbbtParent = (nodeIndex: number, leafCount: number): number | null => {
  if (leafCount <= 1) return null
  const r = lbbtRoot(leafCount)
  if (nodeIndex === r) return null
  const w = lbbtNodeWidth(leafCount)
  let p = lbbtParentStep(nodeIndex)
  while (p >= w) {
    p = lbbtParentStep(p)
  }
  return p
}

export const lbbtDirectPath = (nodeIndex: number, leafCount: number): ReadonlyArray<number> => {
  const path: Array<number> = []
  let cur: number | null = nodeIndex
  while (cur !== null) {
    const p = lbbtParent(cur, leafCount)
    if (p === null) break
    path.push(p)
    cur = p
  }
  return path
}

export const lbbtCopath = (nodeIndex: number, leafCount: number): ReadonlyArray<number> => {
  const dp = lbbtDirectPath(nodeIndex, leafCount)
  if (dp.length === 0) return []
  const full = [nodeIndex, ...dp]
  const copath: Array<number> = []
  for (let i = 0; i < dp.length; i++) {
    const child = full[i]!
    const p = dp[i]!
    const left = lbbtLeft(p)
    const right = lbbtRight(p, leafCount)
    copath.push(child === left ? right : left)
  }
  return copath
}

// ---------------------------------------------------------------------------
// Data Structures
// ---------------------------------------------------------------------------

export interface PqMlsMemberIdentity {
  readonly memberId: string
  readonly kemKeyPair: HybridKemKeyPair // x25519-ml-kem-768
  readonly sigKeyPair: HybridSigKeyPair // ed25519-ml-dsa-65
}

export interface PqMlsPublicMember {
  readonly memberId: string
  readonly kemPublicKey: Uint8Array
  readonly sigPublicKey: Uint8Array
}

export interface PqMlsTreeNode {
  /** Null for blank nodes */
  readonly kemPublicKey: Uint8Array
  /** Populated only on leaf nodes */
  readonly memberId?: string | undefined
  readonly sigPublicKey?: Uint8Array | undefined
}

export interface PqMlsEncryptedPathSecret {
  readonly targetNodeIndex: number
  readonly kemCapsule: Uint8Array // X25519_eph[32] || ML-KEM-768_ct[1088]
  readonly ciphertext: Uint8Array // XChaCha20-Poly1305(kek, pathSecret[32]) -> 48 B
}

export interface PqMlsUpdatePathNode {
  readonly nodeIndex: number
  readonly newKemPublicKey: Uint8Array
  /** Fresh node private key encrypted under KDF(pathSecret_i, "node_sk") */
  readonly encryptedNodeSecretKey: Uint8Array
  /** Encrypted 32-byte path_secret_i for each node in resolution(copath_i) */
  readonly encryptedPathSecrets: ReadonlyArray<PqMlsEncryptedPathSecret>
}

export type PqMlsProposal =
  | {
      readonly kind: "add"
      readonly member: PqMlsPublicMember
      readonly leafIndex: number
    }
  | {
      readonly kind: "remove"
      readonly targetMemberId: string
      readonly targetLeafIndex: number
    }
  | {
      readonly kind: "update"
    }

export interface PqMlsCommit {
  readonly ciphersuite: typeof PQ_MLS_CIPHERSUITE
  readonly groupId: string
  readonly epoch: number // New epoch after applying this commit
  readonly senderMemberId: string
  readonly senderLeafIndex: number
  readonly senderNewLeafKemPublicKey: Uint8Array
  readonly proposal: PqMlsProposal
  readonly leafCount: number
  readonly pathNodes: ReadonlyArray<PqMlsUpdatePathNode>
  readonly treeHash: Uint8Array
  readonly confirmationTag: Uint8Array
  readonly signature: HybridSignature
}

export interface PqMlsWelcome {
  readonly ciphersuite: typeof PQ_MLS_CIPHERSUITE
  readonly groupId: string
  readonly epoch: number
  readonly targetMemberId: string
  readonly targetLeafIndex: number
  /** OA3E multi-recipient envelope addressed to target member containing joinerSecret + tree snapshot */
  readonly encryptedWelcomeEnvelope: Uint8Array
}

export interface PqMlsMemberState {
  readonly ciphersuite: typeof PQ_MLS_CIPHERSUITE
  readonly groupId: string
  readonly epoch: number
  readonly memberId: string
  readonly myLeafIndex: number
  readonly leafCount: number
  readonly nodes: ReadonlyArray<PqMlsTreeNode | null>
  /** Private KEM keys held by this member along their leaf -> root path (nodeIndex -> secretKey) */
  readonly nodePrivateKeys: ReadonlyMap<number, Uint8Array>
  readonly sigKeyPair: HybridSigKeyPair
  readonly initSecret: Uint8Array // 32 B
  readonly epochSecret: Uint8Array // 32 B
  readonly applicationSecret: Uint8Array // 32 B
  readonly confirmationTag: Uint8Array // 32 B
  readonly treeHash: Uint8Array // 32 B
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

const resolveProvider = (provider?: Oa3eCryptoProvider): Oa3eCryptoProvider => {
  const p = provider ?? getDefaultOa3eCryptoProvider()
  if (!p) {
    throw new Error(
      "PQ-MLS requires an Oa3eCryptoProvider (pass `provider` or call `installNodeOa3eCryptoProvider()`)"
    )
  }
  return p
}

export const generatePqMlsMemberIdentity = (
  memberId: string,
  provider?: Oa3eCryptoProvider
): PqMlsMemberIdentity => {
  const p = resolveProvider(provider)
  return {
    memberId,
    kemKeyPair: p.generateKemKeyPair("x25519-ml-kem-768"),
    sigKeyPair: p.generateSigKeyPair("ed25519-ml-dsa-65")
  }
}

export const toPublicMember = (id: PqMlsMemberIdentity): PqMlsPublicMember => ({
  memberId: id.memberId,
  kemPublicKey: id.kemKeyPair.publicKey,
  sigPublicKey: id.sigKeyPair.publicKey
})

const resolution = (
  nodeIndex: number,
  nodes: ReadonlyArray<PqMlsTreeNode | null>,
  leafCount: number,
  excludeNodeIndices?: ReadonlySet<number>
): Array<number> => {
  if (excludeNodeIndices?.has(nodeIndex)) return []
  const node = nodes[nodeIndex]
  if (node !== null && node !== undefined) {
    return [nodeIndex]
  }
  if (lbbtIsLeaf(nodeIndex)) {
    return []
  }
  return [
    ...resolution(lbbtLeft(nodeIndex), nodes, leafCount, excludeNodeIndices),
    ...resolution(lbbtRight(nodeIndex, leafCount), nodes, leafCount, excludeNodeIndices)
  ]
}

const computeTreeHash = (
  nodes: ReadonlyArray<PqMlsTreeNode | null>,
  leafCount: number
): Uint8Array => {
  const w = lbbtNodeWidth(leafCount)
  const parts: Array<Uint8Array> = [utf8Encode("oa.pqmls.tree.v1"), writeU32Be(leafCount)]
  for (let i = 0; i < w; i++) {
    const n = nodes[i]
    if (!n) {
      parts.push(new Uint8Array([0x00]))
    } else {
      parts.push(
        new Uint8Array([0x01]),
        writeU32Be(i),
        writeU32Be(n.kemPublicKey.length),
        n.kemPublicKey,
        utf8Encode(n.memberId ?? ""),
        n.sigPublicKey ?? new Uint8Array(0)
      )
    }
  }
  return blake3Hash(concatBytes(...parts), 32)
}

const computeGroupContextHash = (
  groupId: string,
  epoch: number,
  treeHash: Uint8Array
): Uint8Array =>
  blake3Hash(
    concatBytes(utf8Encode(`oa.pqmls.ctx.v1:${groupId}`), writeU64Be(epoch), treeHash),
    32
  )

const deriveEpochSchedule = (
  initSecretPrev: Uint8Array,
  commitSecret: Uint8Array,
  groupContextHash: Uint8Array,
  epoch: number
): {
  readonly joinerSecret: Uint8Array
  readonly epochSecret: Uint8Array
  readonly applicationSecret: Uint8Array
  readonly initSecretNext: Uint8Array
  readonly confirmationTag: Uint8Array
} => {
  const joinerSecret = hkdfSha256(commitSecret, initSecretPrev, utf8Encode("oa.pqmls.joiner"), 32)
  const epochSecret = blake3Keyed(
    joinerSecret,
    concatBytes(utf8Encode("oa.pqmls.epoch"), writeU64Be(epoch), groupContextHash),
    32
  )
  const applicationSecret = blake3Keyed(
    epochSecret,
    concatBytes(utf8Encode("oa.pqmls.app"), writeU64Be(epoch)),
    32
  )
  const initSecretNext = blake3Keyed(
    epochSecret,
    concatBytes(utf8Encode("oa.pqmls.init"), writeU64Be(epoch)),
    32
  )
  const confirmationKey = blake3Keyed(
    epochSecret,
    concatBytes(utf8Encode("oa.pqmls.confirm"), writeU64Be(epoch)),
    32
  )
  const confirmationTag = blake3Keyed(confirmationKey, groupContextHash, 32)
  zeroizeBytes(confirmationKey)
  return {
    joinerSecret,
    epochSecret,
    applicationSecret,
    initSecretNext,
    confirmationTag
  }
}

const ratchetPathSecret = (pathSecret: Uint8Array, nextNodeIndex: number): Uint8Array =>
  blake3Keyed(pathSecret, concatBytes(utf8Encode("oa.pqmls.path"), writeU32Be(nextNodeIndex)), 32)

const deriveNodeSecretWrapKey = (pathSecret: Uint8Array, nodeIndex: number): Uint8Array =>
  blake3Keyed(pathSecret, concatBytes(utf8Encode("oa.pqmls.nodesk"), writeU32Be(nodeIndex)), 32)

const wrapPathSecretToNode = (
  provider: Oa3eCryptoProvider,
  targetNodeIndex: number,
  targetKemPublicKey: Uint8Array,
  pathSecret: Uint8Array,
  groupId: string,
  epoch: number
): PqMlsEncryptedPathSecret => {
  const { capsule, sharedSecret } = provider.encapsulate("x25519-ml-kem-768", targetKemPublicKey)
  const kek = blake3Keyed(
    sharedSecret,
    concatBytes(utf8Encode(`oa.pqmls.pathwrap:${groupId}`), writeU64Be(epoch), writeU32Be(targetNodeIndex)),
    32
  )
  const nonce = new Uint8Array(24)
  const aad = concatBytes(utf8Encode(groupId), writeU64Be(epoch), writeU32Be(targetNodeIndex), capsule)
  const ciphertext = xchacha20Poly1305Seal(kek, nonce, aad, pathSecret)
  zeroizeBytes(sharedSecret)
  zeroizeBytes(kek)
  return { targetNodeIndex, kemCapsule: capsule, ciphertext }
}

const unwrapPathSecretFromNode = (
  provider: Oa3eCryptoProvider,
  encrypted: PqMlsEncryptedPathSecret,
  nodeSecretKey: Uint8Array,
  nodePublicKey: Uint8Array,
  groupId: string,
  epoch: number
): Uint8Array => {
  const sharedSecret = provider.decapsulate(
    "x25519-ml-kem-768",
    nodeSecretKey,
    nodePublicKey,
    encrypted.kemCapsule
  )
  const kek = blake3Keyed(
    sharedSecret,
    concatBytes(
      utf8Encode(`oa.pqmls.pathwrap:${groupId}`),
      writeU64Be(epoch),
      writeU32Be(encrypted.targetNodeIndex)
    ),
    32
  )
  const nonce = new Uint8Array(24)
  const aad = concatBytes(
    utf8Encode(groupId),
    writeU64Be(epoch),
    writeU32Be(encrypted.targetNodeIndex),
    encrypted.kemCapsule
  )
  try {
    return xchacha20Poly1305Open(kek, nonce, aad, encrypted.ciphertext)
  } finally {
    zeroizeBytes(sharedSecret)
    zeroizeBytes(kek)
  }
}

const buildCommitTranscript = (
  commit: Omit<PqMlsCommit, "signature">
): Uint8Array => {
  const parts: Array<Uint8Array> = [
    utf8Encode("oa.pqmls.commit.sig.v1"),
    utf8Encode(commit.ciphersuite),
    utf8Encode(commit.groupId),
    writeU64Be(commit.epoch),
    utf8Encode(commit.senderMemberId),
    writeU32Be(commit.senderLeafIndex),
    commit.senderNewLeafKemPublicKey,
    utf8Encode(commit.proposal.kind),
    writeU32Be(commit.leafCount),
    commit.treeHash,
    commit.confirmationTag
  ]
  if (commit.proposal.kind === "remove") {
    parts.push(
      utf8Encode(commit.proposal.targetMemberId),
      writeU32Be(commit.proposal.targetLeafIndex)
    )
  } else if (commit.proposal.kind === "add") {
    parts.push(
      utf8Encode(commit.proposal.member.memberId),
      writeU32Be(commit.proposal.leafIndex),
      commit.proposal.member.kemPublicKey,
      commit.proposal.member.sigPublicKey
    )
  }
  for (const pn of commit.pathNodes) {
    parts.push(
      writeU32Be(pn.nodeIndex),
      pn.newKemPublicKey,
      blake3Hash(pn.encryptedNodeSecretKey, 32),
      writeU32Be(pn.encryptedPathSecrets.length)
    )
    for (const eps of pn.encryptedPathSecrets) {
      parts.push(writeU32Be(eps.targetNodeIndex), blake3Hash(eps.kemCapsule, 32), eps.ciphertext)
    }
  }
  return blake3Hash(concatBytes(...parts), 32)
}

interface SerializedWelcomePayload {
  readonly groupId: string
  readonly epoch: number
  readonly leafCount: number
  readonly targetLeafIndex: number
  readonly joinerSecretB64: string
  readonly nodes: ReadonlyArray<{
    readonly kemPublicKeyB64: string
    readonly memberId?: string | undefined
    readonly sigPublicKeyB64?: string | undefined
  } | null>
  /** Optional ancestor node secret keys shared with the newly added leaf */
  readonly ancestorSecretKeys?: ReadonlyArray<{ readonly nodeIndex: number; readonly secretKeyB64: string }> | undefined
}

const serializeNodes = (
  nodes: ReadonlyArray<PqMlsTreeNode | null>
): SerializedWelcomePayload["nodes"] =>
  nodes.map((n) =>
    n === null
      ? null
      : {
          kemPublicKeyB64: bytesToBase64(n.kemPublicKey),
          ...(n.memberId !== undefined ? { memberId: n.memberId } : {}),
          ...(n.sigPublicKey !== undefined ? { sigPublicKeyB64: bytesToBase64(n.sigPublicKey) } : {})
        }
  )

const deserializeNodes = (
  raw: SerializedWelcomePayload["nodes"]
): Array<PqMlsTreeNode | null> =>
  raw.map((n) =>
    n === null
      ? null
      : {
          kemPublicKey: base64ToBytes(n.kemPublicKeyB64),
          ...(n.memberId !== undefined ? { memberId: n.memberId } : {}),
          ...(n.sigPublicKeyB64 !== undefined
            ? { sigPublicKey: base64ToBytes(n.sigPublicKeyB64) }
            : {})
        }
  )

const buildWelcome = (input: {
  readonly groupId: string
  readonly epoch: number
  readonly leafCount: number
  readonly targetMember: PqMlsPublicMember
  readonly targetLeafIndex: number
  readonly joinerSecret: Uint8Array
  readonly nodes: ReadonlyArray<PqMlsTreeNode | null>
  readonly senderSigKeyPair: HybridSigKeyPair
  readonly provider: Oa3eCryptoProvider
  readonly ancestorSecretKeys?: ReadonlyArray<{ readonly nodeIndex: number; readonly secretKeyB64: string }> | undefined
}): PqMlsWelcome => {
  const payload: SerializedWelcomePayload = {
    groupId: input.groupId,
    epoch: input.epoch,
    leafCount: input.leafCount,
    targetLeafIndex: input.targetLeafIndex,
    joinerSecretB64: bytesToBase64(input.joinerSecret),
    nodes: serializeNodes(input.nodes),
    ...(input.ancestorSecretKeys ? { ancestorSecretKeys: input.ancestorSecretKeys } : {})
  }
  const encryptedWelcomeEnvelope = sealOa3e(utf8Encode(JSON.stringify(payload)), {
    suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
    epochId: input.epoch,
    aad: `oa.pqmls.welcome:${input.groupId}:${input.epoch}:${input.targetMember.memberId}`,
    recipientPublicKeys: [input.targetMember.kemPublicKey],
    senderSigKeyPair: input.senderSigKeyPair,
    provider: input.provider
  })
  return {
    ciphersuite: PQ_MLS_CIPHERSUITE,
    groupId: input.groupId,
    epoch: input.epoch,
    targetMemberId: input.targetMember.memberId,
    targetLeafIndex: input.targetLeafIndex,
    encryptedWelcomeEnvelope
  }
}

// ---------------------------------------------------------------------------
// Public PQ-MLS Group Operations
// ---------------------------------------------------------------------------

/**
 * Create a new PQ-MLS team group at Epoch 1.
 *
 * When `initialMembers` contains multiple members (e.g. 50 team members), builds
 * a fully populated left-balanced binary TreeKEM where every internal node has
 * its own fresh hybrid `X25519 + ML-KEM-768` keypair known exclusively to leaves
 * in its subtree, and returns `{ creatorState, welcomes }` so every member can
 * join via `joinGroupFromWelcome` and subsequent removals run in strict `O(log N)`.
 */
export const createGroup = (
  groupId: string,
  creator: PqMlsMemberIdentity,
  initialOtherMembers: ReadonlyArray<PqMlsPublicMember> = [],
  provider?: Oa3eCryptoProvider
): {
  readonly creatorState: PqMlsMemberState
  readonly welcomes: ReadonlyArray<PqMlsWelcome>
} => {
  const p = resolveProvider(provider)
  const allPublic: Array<PqMlsPublicMember> = [
    toPublicMember(creator),
    ...initialOtherMembers
  ]
  const leafCount = allPublic.length
  const width = lbbtNodeWidth(leafCount)
  const nodes: Array<PqMlsTreeNode | null> = new Array(width).fill(null)
  const internalKeyPairs = new Map<number, HybridKemKeyPair>()

  for (let leaf = 0; leaf < leafCount; leaf++) {
    const m = allPublic[leaf]!
    nodes[lbbtLeafToNode(leaf)] = {
      kemPublicKey: m.kemPublicKey,
      memberId: m.memberId,
      sigPublicKey: m.sigPublicKey
    }
  }

  // Populate every internal node in the LBBT with a fresh hybrid X25519 + ML-KEM-768 keypair
  for (let nodeIdx = 1; nodeIdx < width; nodeIdx += 2) {
    const kp = p.generateKemKeyPair("x25519-ml-kem-768")
    internalKeyPairs.set(nodeIdx, kp)
    nodes[nodeIdx] = { kemPublicKey: kp.publicKey }
  }

  const epoch = 1
  const treeHash = computeTreeHash(nodes, leafCount)
  const groupContextHash = computeGroupContextHash(groupId, epoch, treeHash)
  const foundingInitSecret = new Uint8Array(32)
  const foundingCommitSecret = randomBytes(32)
  const schedule = deriveEpochSchedule(foundingInitSecret, foundingCommitSecret, groupContextHash, epoch)

  const creatorPrivKeys = new Map<number, Uint8Array>()
  creatorPrivKeys.set(lbbtLeafToNode(0), creator.kemKeyPair.secretKey)
  for (const anc of lbbtDirectPath(lbbtLeafToNode(0), leafCount)) {
    const kp = internalKeyPairs.get(anc)
    if (kp) creatorPrivKeys.set(anc, kp.secretKey)
  }

  const welcomes: Array<PqMlsWelcome> = []
  for (let leaf = 1; leaf < leafCount; leaf++) {
    const member = allPublic[leaf]!
    const ancSecrets: Array<{ readonly nodeIndex: number; readonly secretKeyB64: string }> = []
    for (const anc of lbbtDirectPath(lbbtLeafToNode(leaf), leafCount)) {
      const kp = internalKeyPairs.get(anc)
      if (kp) {
        ancSecrets.push({ nodeIndex: anc, secretKeyB64: bytesToBase64(kp.secretKey) })
      }
    }
    welcomes.push(
      buildWelcome({
        groupId,
        epoch,
        leafCount,
        targetMember: member,
        targetLeafIndex: leaf,
        joinerSecret: schedule.joinerSecret,
        nodes,
        senderSigKeyPair: creator.sigKeyPair,
        provider: p,
        ancestorSecretKeys: ancSecrets
      })
    )
  }

  zeroizeBytes(foundingCommitSecret)
  zeroizeBytes(schedule.joinerSecret)

  const creatorState: PqMlsMemberState = {
    ciphersuite: PQ_MLS_CIPHERSUITE,
    groupId,
    epoch,
    memberId: creator.memberId,
    myLeafIndex: 0,
    leafCount,
    nodes,
    nodePrivateKeys: creatorPrivKeys,
    sigKeyPair: creator.sigKeyPair,
    initSecret: schedule.initSecretNext,
    epochSecret: schedule.epochSecret,
    applicationSecret: schedule.applicationSecret,
    confirmationTag: schedule.confirmationTag,
    treeHash
  }

  return { creatorState, welcomes }
}

export const joinGroupFromWelcome = (
  identity: PqMlsMemberIdentity,
  welcome: PqMlsWelcome,
  senderSigPublicKey?: Uint8Array,
  provider?: Oa3eCryptoProvider
): PqMlsMemberState => {
  const p = resolveProvider(provider)
  const opened = openOa3e(welcome.encryptedWelcomeEnvelope, {
    aad: `oa.pqmls.welcome:${welcome.groupId}:${welcome.epoch}:${identity.memberId}`,
    recipientKeyPair: identity.kemKeyPair,
    ...(senderSigPublicKey !== undefined
      ? { senderSigPublicKey, requireSenderSignature: true }
      : {}),
    provider: p
  })
  const payload = decodeWelcomePayloadJsonSync(
    new TextDecoder().decode(opened.plaintext)
  ) as unknown as SerializedWelcomePayload
  if (payload.groupId !== welcome.groupId || payload.epoch !== welcome.epoch) {
    throw new Error("PQ-MLS Welcome payload groupId/epoch mismatch")
  }
  const nodes = deserializeNodes(payload.nodes)
  const treeHash = computeTreeHash(nodes, payload.leafCount)
  const groupContextHash = computeGroupContextHash(payload.groupId, payload.epoch, treeHash)
  const joinerSecret = base64ToBytes(payload.joinerSecretB64)
  const epochSecret = blake3Keyed(
    joinerSecret,
    concatBytes(utf8Encode("oa.pqmls.epoch"), writeU64Be(payload.epoch), groupContextHash),
    32
  )
  const applicationSecret = blake3Keyed(
    epochSecret,
    concatBytes(utf8Encode("oa.pqmls.app"), writeU64Be(payload.epoch)),
    32
  )
  const initSecretNext = blake3Keyed(
    epochSecret,
    concatBytes(utf8Encode("oa.pqmls.init"), writeU64Be(payload.epoch)),
    32
  )
  const confirmationKey = blake3Keyed(
    epochSecret,
    concatBytes(utf8Encode("oa.pqmls.confirm"), writeU64Be(payload.epoch)),
    32
  )
  const confirmationTag = blake3Keyed(confirmationKey, groupContextHash, 32)
  zeroizeBytes(joinerSecret)
  zeroizeBytes(confirmationKey)

  const nodePrivateKeys = new Map<number, Uint8Array>()
  nodePrivateKeys.set(lbbtLeafToNode(payload.targetLeafIndex), identity.kemKeyPair.secretKey)
  for (const anc of payload.ancestorSecretKeys ?? []) {
    nodePrivateKeys.set(anc.nodeIndex, base64ToBytes(anc.secretKeyB64))
  }

  return {
    ciphersuite: PQ_MLS_CIPHERSUITE,
    groupId: payload.groupId,
    epoch: payload.epoch,
    memberId: identity.memberId,
    myLeafIndex: payload.targetLeafIndex,
    leafCount: payload.leafCount,
    nodes,
    nodePrivateKeys,
    sigKeyPair: identity.sigKeyPair,
    initSecret: initSecretNext,
    epochSecret,
    applicationSecret,
    confirmationTag,
    treeHash
  }
}

const createCommitInternal = (input: {
  readonly state: PqMlsMemberState
  readonly proposal: PqMlsProposal
  readonly provider: Oa3eCryptoProvider
  readonly excludedLeafNodeIndex?: number | undefined
}): {
  readonly nextState: PqMlsMemberState
  readonly commit: PqMlsCommit
  readonly joinerSecret: Uint8Array
} => {
  const { state, proposal, provider } = input
  const nextEpoch = state.epoch + 1
  let nextLeafCount = state.leafCount
  const nextNodes: Array<PqMlsTreeNode | null> = [...state.nodes]

  if (proposal.kind === "add") {
    if (proposal.leafIndex >= nextLeafCount) {
      nextLeafCount = proposal.leafIndex + 1
      const targetWidth = lbbtNodeWidth(nextLeafCount)
      while (nextNodes.length < targetWidth) nextNodes.push(null)
    }
    const leafNodeIdx = lbbtLeafToNode(proposal.leafIndex)
    nextNodes[leafNodeIdx] = {
      kemPublicKey: proposal.member.kemPublicKey,
      memberId: proposal.member.memberId,
      sigPublicKey: proposal.member.sigPublicKey
    }
    // Blank ancestors of the newly added leaf so existing members don't share pre-join keys
    for (const anc of lbbtDirectPath(leafNodeIdx, nextLeafCount)) {
      nextNodes[anc] = null
    }
  } else if (proposal.kind === "remove") {
    const targetLeafNode = lbbtLeafToNode(proposal.targetLeafIndex)
    nextNodes[targetLeafNode] = null
    for (const anc of lbbtDirectPath(targetLeafNode, nextLeafCount)) {
      nextNodes[anc] = null
    }
  }

  // Generate fresh leaf KEM keypair for the committer (PCS for sender as well)
  const senderLeafNode = lbbtLeafToNode(state.myLeafIndex)
  const freshLeafKp = provider.generateKemKeyPair("x25519-ml-kem-768")
  nextNodes[senderLeafNode] = {
    kemPublicKey: freshLeafKp.publicKey,
    memberId: state.memberId,
    sigPublicKey: state.sigKeyPair.publicKey
  }

  const dp = lbbtDirectPath(senderLeafNode, nextLeafCount)
  const cp = lbbtCopath(senderLeafNode, nextLeafCount)
  const excludeSet =
    input.excludedLeafNodeIndex !== undefined
      ? new Set<number>([input.excludedLeafNodeIndex])
      : undefined

  const nextPrivKeys = new Map<number, Uint8Array>()
  nextPrivKeys.set(senderLeafNode, freshLeafKp.secretKey)

  const pathNodes: Array<PqMlsUpdatePathNode> = []
  let currentSecret = randomBytes(32)

  for (let i = 0; i < dp.length; i++) {
    const nodeIdx = dp[i]!
    const copathIdx = cp[i]!
    const pathSecret = i === 0 ? currentSecret : ratchetPathSecret(currentSecret, nodeIdx)
    currentSecret = pathSecret

    const nodeKp = provider.generateKemKeyPair("x25519-ml-kem-768")
    nextNodes[nodeIdx] = { kemPublicKey: nodeKp.publicKey }
    nextPrivKeys.set(nodeIdx, nodeKp.secretKey)

    // Encrypt the fresh node's private key once under KDF(pathSecret, "nodesk")
    const nodeSkKey = deriveNodeSecretWrapKey(pathSecret, nodeIdx)
    const encryptedNodeSecretKey = xchacha20Poly1305Seal(
      nodeSkKey,
      new Uint8Array(24),
      concatBytes(utf8Encode(state.groupId), writeU64Be(nextEpoch), writeU32Be(nodeIdx)),
      nodeKp.secretKey
    )
    zeroizeBytes(nodeSkKey)

    // Encrypt pathSecret to every node in resolution(copath[i])
    const targets = resolution(copathIdx, nextNodes, nextLeafCount, excludeSet)
    const encryptedPathSecrets: Array<PqMlsEncryptedPathSecret> = []
    for (const targetIdx of targets) {
      const targetNode = nextNodes[targetIdx]!
      encryptedPathSecrets.push(
        wrapPathSecretToNode(
          provider,
          targetIdx,
          targetNode.kemPublicKey,
          pathSecret,
          state.groupId,
          nextEpoch
        )
      )
    }

    pathNodes.push({
      nodeIndex: nodeIdx,
      newKemPublicKey: nodeKp.publicKey,
      encryptedNodeSecretKey,
      encryptedPathSecrets
    })
  }

  const commitSecret =
    dp.length > 0 ? ratchetPathSecret(currentSecret, 0xffff_ffff) : currentSecret

  const treeHash = computeTreeHash(nextNodes, nextLeafCount)
  const groupContextHash = computeGroupContextHash(state.groupId, nextEpoch, treeHash)
  const schedule = deriveEpochSchedule(state.initSecret, commitSecret, groupContextHash, nextEpoch)

  const unsignedCommit: Omit<PqMlsCommit, "signature"> = {
    ciphersuite: PQ_MLS_CIPHERSUITE,
    groupId: state.groupId,
    epoch: nextEpoch,
    senderMemberId: state.memberId,
    senderLeafIndex: state.myLeafIndex,
    senderNewLeafKemPublicKey: freshLeafKp.publicKey,
    proposal,
    leafCount: nextLeafCount,
    pathNodes,
    treeHash,
    confirmationTag: schedule.confirmationTag
  }
  const transcript = buildCommitTranscript(unsignedCommit)
  const signature = provider.signHybrid("ed25519-ml-dsa-65", state.sigKeyPair.secretKey, transcript)

  const commit: PqMlsCommit = {
    ...unsignedCommit,
    signature
  }

  const nextState: PqMlsMemberState = {
    ciphersuite: PQ_MLS_CIPHERSUITE,
    groupId: state.groupId,
    epoch: nextEpoch,
    memberId: state.memberId,
    myLeafIndex: state.myLeafIndex,
    leafCount: nextLeafCount,
    nodes: nextNodes,
    nodePrivateKeys: nextPrivKeys,
    sigKeyPair: state.sigKeyPair,
    initSecret: schedule.initSecretNext,
    epochSecret: schedule.epochSecret,
    applicationSecret: schedule.applicationSecret,
    confirmationTag: schedule.confirmationTag,
    treeHash
  }

  return { nextState, commit, joinerSecret: schedule.joinerSecret }
}

/** Add a new member to the PQ-MLS group, emitting a Commit (for existing members) and Welcome (for the new member). */
export const addMember = (
  state: PqMlsMemberState,
  newMember: PqMlsPublicMember,
  provider?: Oa3eCryptoProvider
): {
  readonly nextState: PqMlsMemberState
  readonly commit: PqMlsCommit
  readonly welcome: PqMlsWelcome
} => {
  const p = resolveProvider(provider)
  // Find first blank leaf slot or append a new leaf
  let leafIndex = -1
  for (let i = 0; i < state.leafCount; i++) {
    if (state.nodes[lbbtLeafToNode(i)] === null) {
      leafIndex = i
      break
    }
  }
  if (leafIndex < 0) leafIndex = state.leafCount

  const proposal: PqMlsProposal = {
    kind: "add",
    member: newMember,
    leafIndex
  }
  const { nextState, commit, joinerSecret } = createCommitInternal({
    state,
    proposal,
    provider: p,
    excludedLeafNodeIndex: lbbtLeafToNode(leafIndex)
  })

  const welcome = buildWelcome({
    groupId: nextState.groupId,
    epoch: nextState.epoch,
    leafCount: nextState.leafCount,
    targetMember: newMember,
    targetLeafIndex: leafIndex,
    joinerSecret,
    nodes: nextState.nodes,
    senderSigKeyPair: state.sigKeyPair,
    provider: p
  })
  zeroizeBytes(joinerSecret)

  return { nextState, commit, welcome }
}

/**
 * Remove a member from the PQ-MLS group, blanking their leaf + direct path and
 * rekeying strictly `<= ceil(log2(N))` path nodes along the committer's direct path.
 */
export const removeMember = (
  state: PqMlsMemberState,
  targetMemberId: string,
  provider?: Oa3eCryptoProvider
): {
  readonly nextState: PqMlsMemberState
  readonly commit: PqMlsCommit
} => {
  const p = resolveProvider(provider)
  if (targetMemberId === state.memberId) {
    throw new Error("A member cannot self-remove via removeMember")
  }
  let targetLeafIndex = -1
  for (let i = 0; i < state.leafCount; i++) {
    const leaf = state.nodes[lbbtLeafToNode(i)]
    if (leaf && leaf.memberId === targetMemberId) {
      targetLeafIndex = i
      break
    }
  }
  if (targetLeafIndex < 0) {
    throw new Error(`Member ${targetMemberId} not found in group ${state.groupId}`)
  }

  const { nextState, commit, joinerSecret } = createCommitInternal({
    state,
    proposal: {
      kind: "remove",
      targetMemberId,
      targetLeafIndex
    },
    provider: p
  })
  zeroizeBytes(joinerSecret)
  return { nextState, commit }
}

/**
 * Process a received PQ-MLS Commit:
 *   1. Verify the committer's hybrid `Ed25519 + ML-DSA-65` signature.
 *   2. Apply proposal mutations (add/remove/blanking) and sender's UpdatePath public keys.
 *   3. Decapsulate the encrypted `path_secret` at the intersection with the sender's direct path.
 *   4. Ratchet `path_secret` up to `root`, recover shared ancestor private keys, derive the new
 *      epoch secret, and verify `confirmationTag`.
 *
 * A removed member (or any non-member) fails closed because zero `encryptedPathSecrets`
 * target any key they hold.
 */
export const processCommit = (
  state: PqMlsMemberState,
  commit: PqMlsCommit,
  provider?: Oa3eCryptoProvider
): PqMlsMemberState => {
  const p = resolveProvider(provider)
  if (commit.groupId !== state.groupId) {
    throw new Error(`PQ-MLS Commit groupId mismatch (${commit.groupId} != ${state.groupId})`)
  }
  if (commit.epoch !== state.epoch + 1) {
    throw new Error(`PQ-MLS Commit epoch mismatch (got ${commit.epoch}, expected ${state.epoch + 1})`)
  }
  if (commit.senderLeafIndex === state.myLeafIndex) {
    throw new Error("Committer already holds the updated state returned by addMember/removeMember")
  }

  // 1. Verify sender hybrid Ed25519 + ML-DSA-65 signature
  const senderLeaf = state.nodes[lbbtLeafToNode(commit.senderLeafIndex)]
  if (!senderLeaf || !senderLeaf.sigPublicKey || senderLeaf.memberId !== commit.senderMemberId) {
    throw new Error("PQ-MLS Commit sender is not an active member of this epoch")
  }
  const transcript = buildCommitTranscript(commit)
  const sigValid = p.verifyHybrid(
    "ed25519-ml-dsa-65",
    senderLeaf.sigPublicKey,
    transcript,
    commit.signature
  )
  if (!sigValid) {
    throw new Error("PQ-MLS Commit failed hybrid Ed25519 + ML-DSA-65 signature verification")
  }

  // 2. Reject if this member is the one being removed
  if (
    commit.proposal.kind === "remove" &&
    (commit.proposal.targetLeafIndex === state.myLeafIndex ||
      commit.proposal.targetMemberId === state.memberId)
  ) {
    throw new Error("PQ-MLS Commit revoked this member; cannot advance to new epoch")
  }

  // 3. Apply proposal & public tree updates
  const nextLeafCount = commit.leafCount
  const nextNodes: Array<PqMlsTreeNode | null> = [...state.nodes]
  const targetWidth = lbbtNodeWidth(nextLeafCount)
  while (nextNodes.length < targetWidth) nextNodes.push(null)

  const nextPrivKeys = new Map<number, Uint8Array>(state.nodePrivateKeys)

  if (commit.proposal.kind === "add") {
    const leafNodeIdx = lbbtLeafToNode(commit.proposal.leafIndex)
    nextNodes[leafNodeIdx] = {
      kemPublicKey: commit.proposal.member.kemPublicKey,
      memberId: commit.proposal.member.memberId,
      sigPublicKey: commit.proposal.member.sigPublicKey
    }
    for (const anc of lbbtDirectPath(leafNodeIdx, nextLeafCount)) {
      nextNodes[anc] = null
      nextPrivKeys.delete(anc)
    }
  } else if (commit.proposal.kind === "remove") {
    const targetLeafNode = lbbtLeafToNode(commit.proposal.targetLeafIndex)
    nextNodes[targetLeafNode] = null
    nextPrivKeys.delete(targetLeafNode)
    for (const anc of lbbtDirectPath(targetLeafNode, nextLeafCount)) {
      nextNodes[anc] = null
      nextPrivKeys.delete(anc)
    }
  }

  // Snapshot pre-path-update public keys so we can decapsulate against our existing copath node
  const prePathNodes = [...nextNodes]

  const senderLeafNode = lbbtLeafToNode(commit.senderLeafIndex)
  nextNodes[senderLeafNode] = {
    kemPublicKey: commit.senderNewLeafKemPublicKey,
    memberId: senderLeaf.memberId,
    sigPublicKey: senderLeaf.sigPublicKey
  }
  for (const pn of commit.pathNodes) {
    nextNodes[pn.nodeIndex] = { kemPublicKey: pn.newKemPublicKey }
  }

  const computedTreeHash = computeTreeHash(nextNodes, nextLeafCount)
  if (!constantTimeEqual(computedTreeHash, commit.treeHash)) {
    throw new Error("PQ-MLS Commit treeHash verification failed")
  }

  // 4. Find the UpdatePathNode whose copath resolution contains a node for which we hold the private key
  let startIdx = -1
  let recoveredPathSecret: Uint8Array | null = null

  for (let i = 0; i < commit.pathNodes.length; i++) {
    const pn = commit.pathNodes[i]!
    for (const eps of pn.encryptedPathSecrets) {
      const mySk = nextPrivKeys.get(eps.targetNodeIndex)
      const targetNode = prePathNodes[eps.targetNodeIndex]
      if (!mySk || !targetNode) continue
      try {
        recoveredPathSecret = unwrapPathSecretFromNode(
          p,
          eps,
          mySk,
          targetNode.kemPublicKey,
          state.groupId,
          commit.epoch
        )
        startIdx = i
        break
      } catch (err) {
        recordNonFatalError("pq-mls-team.tryDecryptCommit", err)
      }
    }
    if (recoveredPathSecret !== null) break
  }

  if (recoveredPathSecret === null || startIdx < 0) {
    throw new Error("PQ-MLS Commit decryption failed: no accessible copath secret for this member")
  }

  // 5. Ratchet path_secret from startIdx to root, recovering shared ancestor private keys
  let currentSecret = recoveredPathSecret
  for (let i = startIdx; i < commit.pathNodes.length; i++) {
    const pn = commit.pathNodes[i]!
    if (i > startIdx) {
      currentSecret = ratchetPathSecret(currentSecret, pn.nodeIndex)
    }
    const nodeSkKey = deriveNodeSecretWrapKey(currentSecret, pn.nodeIndex)
    const nodeSk = xchacha20Poly1305Open(
      nodeSkKey,
      new Uint8Array(24),
      concatBytes(utf8Encode(state.groupId), writeU64Be(commit.epoch), writeU32Be(pn.nodeIndex)),
      pn.encryptedNodeSecretKey
    )
    zeroizeBytes(nodeSkKey)
    nextPrivKeys.set(pn.nodeIndex, nodeSk)
  }

  const commitSecret =
    commit.pathNodes.length > 0 ? ratchetPathSecret(currentSecret, 0xffff_ffff) : currentSecret

  const groupContextHash = computeGroupContextHash(state.groupId, commit.epoch, computedTreeHash)
  const schedule = deriveEpochSchedule(
    state.initSecret,
    commitSecret,
    groupContextHash,
    commit.epoch
  )
  zeroizeBytes(schedule.joinerSecret)

  if (!constantTimeEqual(schedule.confirmationTag, commit.confirmationTag)) {
    throw new Error("PQ-MLS Commit confirmationTag mismatch (key schedule divergence)")
  }

  return {
    ciphersuite: PQ_MLS_CIPHERSUITE,
    groupId: state.groupId,
    epoch: commit.epoch,
    memberId: state.memberId,
    myLeafIndex: state.myLeafIndex,
    leafCount: nextLeafCount,
    nodes: nextNodes,
    nodePrivateKeys: nextPrivKeys,
    sigKeyPair: state.sigKeyPair,
    initSecret: schedule.initSecretNext,
    epochSecret: schedule.epochSecret,
    applicationSecret: schedule.applicationSecret,
    confirmationTag: schedule.confirmationTag,
    treeHash: computedTreeHash
  }
}

export interface PqMlsEncryptedMessage {
  readonly groupId: string
  readonly epoch: number
  readonly senderMemberId: string
  readonly envelope: Uint8Array
}

export const encryptGroupMessage = (
  state: PqMlsMemberState,
  plaintext: Uint8Array,
  options?: { readonly signSender?: boolean | undefined; readonly provider?: Oa3eCryptoProvider | undefined }
): PqMlsEncryptedMessage => {
  const aad = `oa.pqmls.msg:${state.groupId}:${state.epoch}:${state.memberId}`
  const envelope = sealOa3e(plaintext, {
    suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
    epochId: state.epoch,
    epochBaseKey: state.applicationSecret,
    aad,
    ...(options?.signSender ? { senderSigKeyPair: state.sigKeyPair } : {}),
    ...(options?.provider ? { provider: options.provider } : {})
  })
  return {
    groupId: state.groupId,
    epoch: state.epoch,
    senderMemberId: state.memberId,
    envelope
  }
}

export const decryptGroupMessage = (
  state: PqMlsMemberState,
  message: PqMlsEncryptedMessage,
  options?: { readonly provider?: Oa3eCryptoProvider | undefined }
): Uint8Array => {
  if (message.groupId !== state.groupId) {
    throw new Error(`PQ-MLS message groupId mismatch (${message.groupId} != ${state.groupId})`)
  }
  if (message.epoch !== state.epoch) {
    throw new Error(`PQ-MLS message epoch mismatch (msg=${message.epoch}, state=${state.epoch})`)
  }
  const aad = `oa.pqmls.msg:${message.groupId}:${message.epoch}:${message.senderMemberId}`
  let senderSigPublicKey: Uint8Array | undefined
  for (let i = 0; i < state.leafCount; i++) {
    const leaf = state.nodes[lbbtLeafToNode(i)]
    if (leaf && leaf.memberId === message.senderMemberId) {
      senderSigPublicKey = leaf.sigPublicKey
      break
    }
  }
  const opened = openOa3e(message.envelope, {
    epochBaseKey: state.applicationSecret,
    aad,
    ...(senderSigPublicKey ? { senderSigPublicKey } : {}),
    ...(options?.provider ? { provider: options.provider } : {})
  })
  return opened.plaintext
}

// ---------------------------------------------------------------------------
// RFC-003 Hash-Based Room Roots, OOB PSK Mixing & #authority V3 Admission
// (Byte-for-byte isomorphic parity with `runtime/crypto/pq_mls_tree.coax`)
// ---------------------------------------------------------------------------

/**
 * Canonical self-certifying room ID derivation (RFC-003 §5.2):
 *   `room_id32 = BLAKE3("oa.room.id.v1" || u8(hashSigAlg) || hashRootPk)`
 */
export const deriveRoomId = (hashSigAlg: number, hashRootPk: Uint8Array): Uint8Array => {
  if (hashSigAlg === PQ_MLS_HASH_ROOT_SHRINCS) {
    if (hashRootPk.length !== 32) {
      throw new RangeError(`SHRINCS hash_root_pk must be 32 bytes (got ${hashRootPk.length})`)
    }
  } else if (hashSigAlg === PQ_MLS_HASH_ROOT_SLH_DSA) {
    if (hashRootPk.length !== 32 && hashRootPk.length !== 48 && hashRootPk.length !== 64) {
      throw new RangeError(
        `SLH-DSA hash_root_pk must be 32, 48, or 64 bytes (got ${hashRootPk.length})`
      )
    }
  } else {
    throw new RangeError(`Unsupported hash_sig_alg: 0x${hashSigAlg.toString(16)}`)
  }
  return blake3Hash(
    concatBytes(utf8Encode("oa.room.id.v1"), new Uint8Array([hashSigAlg]), hashRootPk),
    32
  )
}

/**
 * RFC-003 §5.3 OOB PSK normalization:
 *   `oob_psk32 = BLAKE3-DeriveKey("oa.pq_mls.oob_psk.v1", roomId32 || pskId32 || rawOobPsk)`
 */
export const deriveOobPsk = (
  roomId32: Uint8Array,
  pskId32: Uint8Array,
  rawOobPsk: Uint8Array
): Uint8Array => {
  if (roomId32.length !== 32) {
    throw new RangeError(`roomId32 must be 32 bytes (got ${roomId32.length})`)
  }
  if (pskId32.length !== 32) {
    throw new RangeError(`pskId32 must be 32 bytes (got ${pskId32.length})`)
  }
  if (rawOobPsk.length < PQ_MLS_OOB_PSK_MIN_BYTES || rawOobPsk.length > PQ_MLS_OOB_PSK_MAX_BYTES) {
    throw new RangeError(
      `rawOobPsk must be ${PQ_MLS_OOB_PSK_MIN_BYTES}..${PQ_MLS_OOB_PSK_MAX_BYTES} bytes (got ${rawOobPsk.length})`
    )
  }
  return blake3DeriveKey("oa.pq_mls.oob_psk.v1", concatBytes(roomId32, pskId32, rawOobPsk), 32)
}

/**
 * Byte-for-byte parity with `#authority pq_mls_mix_oob_psk` (`runtime/crypto/pq_mls_tree.coax`):
 *   `oob_psk32 = BLAKE3-DeriveKey("oa.pq_mls.oob_psk.v1", roomId32 || pskId32 || rawOobPsk)`
 *   `effective_init32 = BLAKE3-Keyed(initSecret32, "oa.pq_mls.v1:psk_mix" || oob_psk32)`
 */
export const mixOobPsk = (
  initSecret32: Uint8Array,
  roomId32: Uint8Array,
  pskId32: Uint8Array,
  rawOobPsk: Uint8Array
): Uint8Array => {
  if (initSecret32.length !== 32) {
    throw new RangeError(`initSecret32 must be 32 bytes (got ${initSecret32.length})`)
  }
  const oobPsk32 = deriveOobPsk(roomId32, pskId32, rawOobPsk)
  try {
    return blake3Keyed(initSecret32, concatBytes(utf8Encode("oa.pq_mls.v1:psk_mix"), oobPsk32), 32)
  } finally {
    zeroizeBytes(oobPsk32)
  }
}

/** RFC-003 §5.3 8-byte SAS confirmation digest: `BLAKE3-DeriveKey("oa.pq_mls.psk_sas.v1", oobPsk32)[0..8]`. */
export const deriveOobPskSasDigest = (oobPsk32: Uint8Array): Uint8Array => {
  if (oobPsk32.length !== 32) {
    throw new RangeError(`oobPsk32 must be 32 bytes (got ${oobPsk32.length})`)
  }
  return blake3DeriveKey("oa.pq_mls.psk_sas.v1", oobPsk32, 8)
}

const hkdfExpand32 = (prk32: Uint8Array, info: Uint8Array): Uint8Array =>
  hmacSha256(prk32, concatBytes(info, new Uint8Array([1])))

const derivePqMlsSecretCoax = (
  secret32: Uint8Array,
  label: string,
  contextHash32: Uint8Array
): Uint8Array =>
  hkdfExpand32(secret32, concatBytes(utf8Encode(`oa.pq_mls.v1:${label}:`), contextHash32))

/**
 * Exact byte-for-byte parity with `#authority pq_mls_derive_epoch_secrets`
 * (`runtime/crypto/pq_mls_tree.coax`), with optional RFC-003 §5.3 OOB PSK mixing.
 */
export const derivePqMlsEpochSecretsCoax = (input: {
  readonly initSecret32: Uint8Array
  readonly commitSecret32: Uint8Array
  readonly groupContextHash32: Uint8Array
  readonly oobPsk?:
    | {
        readonly roomId32: Uint8Array
        readonly pskId32: Uint8Array
        readonly rawOobPsk: Uint8Array
      }
    | undefined
}): {
  readonly effectiveInitSecret: Uint8Array
  readonly joinerSecret: Uint8Array
  readonly epochSecret: Uint8Array
  readonly applicationSecret: Uint8Array
  readonly exporterSecret: Uint8Array
  readonly nextInitSecret: Uint8Array
} => {
  if (
    input.initSecret32.length !== 32 ||
    input.commitSecret32.length !== 32 ||
    input.groupContextHash32.length !== 32
  ) {
    throw new RangeError("PQ-MLS epoch secret inputs must each be 32 bytes")
  }
  const effectiveInitSecret = input.oobPsk
    ? mixOobPsk(
        input.initSecret32,
        input.oobPsk.roomId32,
        input.oobPsk.pskId32,
        input.oobPsk.rawOobPsk
      )
    : new Uint8Array(input.initSecret32)
  const joinerSecret = hmacSha256(effectiveInitSecret, input.commitSecret32)
  const epochSecret = derivePqMlsSecretCoax(joinerSecret, "epoch", input.groupContextHash32)
  const applicationSecret = derivePqMlsSecretCoax(
    epochSecret,
    "application",
    input.groupContextHash32
  )
  const exporterSecret = derivePqMlsSecretCoax(epochSecret, "exporter", input.groupContextHash32)
  const nextInitSecret = derivePqMlsSecretCoax(epochSecret, "init", input.groupContextHash32)
  return {
    effectiveInitSecret,
    joinerSecret,
    epochSecret,
    applicationSecret,
    exporterSecret,
    nextInitSecret
  }
}

/**
 * Byte-for-byte parity with `#authority pq_mls_admit_commit_v3`
 * (`runtime/crypto/pq_mls_tree.coax`, RFC-003 §5.4).
 */
export const admitPqMlsCommitV3 = (input: {
  readonly ciphersuite: number
  readonly currentEpoch: bigint | number
  readonly commitEpoch: bigint | number
  readonly senderLeaf: number
  readonly nLeaves: number
  readonly senderRemoved: boolean
  readonly hasHybridKemPath: boolean
  readonly hasHybridSig: boolean
  readonly kemFamilyMask: number
  readonly sigFamilyMask: number
  readonly prevBannedFamilyMask: number
  readonly commitBannedFamilyMask: number
  readonly requireOrthogonalPq: boolean
  readonly requireOobPsk: boolean
  readonly hasOobPsk: boolean
  readonly pskMacValid: boolean
  readonly hasHashRootSig: boolean
}): number => {
  const {
    ciphersuite,
    senderLeaf,
    nLeaves,
    senderRemoved,
    hasHybridKemPath,
    hasHybridSig,
    kemFamilyMask,
    sigFamilyMask,
    prevBannedFamilyMask,
    commitBannedFamilyMask,
    requireOrthogonalPq,
    requireOobPsk,
    hasOobPsk,
    pskMacValid,
    hasHashRootSig
  } = input
  const currentEpoch = BigInt(input.currentEpoch)
  const commitEpoch = BigInt(input.commitEpoch)
  const U64_MAX = 0xffff_ffff_ffff_ffffn

  if (
    ciphersuite !== PQ_MLS_SUITE_HYBRID_768 &&
    ciphersuite !== PQ_MLS_SUITE_HYBRID_1024 &&
    ciphersuite !== PQ_MLS_SUITE_ORTHOGONAL_V3
  ) {
    return PQ_MLS_DENY_CIPHERSUITE
  }
  if (currentEpoch === U64_MAX || commitEpoch !== currentEpoch + 1n) {
    return PQ_MLS_DENY_EPOCH_NON_MONOTONIC
  }
  if (
    !Number.isInteger(nLeaves) ||
    !Number.isInteger(senderLeaf) ||
    nLeaves < 1 ||
    nLeaves > PQ_MLS_MAX_LEAVES ||
    senderLeaf < 0 ||
    senderLeaf >= nLeaves
  ) {
    return PQ_MLS_DENY_INVALID_LEAF
  }
  if (senderRemoved) {
    return PQ_MLS_DENY_SENDER_REMOVED
  }
  if (!hasHybridKemPath) {
    return PQ_MLS_DENY_MISSING_PQ_PATH
  }
  if (ciphersuite === PQ_MLS_SUITE_ORTHOGONAL_V3) {
    if (!hasHashRootSig || (sigFamilyMask & CRYPTO_FAMILY_HASH_SYMMETRIC) === 0) {
      return PQ_MLS_DENY_MISSING_HASH_ROOT
    }
  } else {
    if (!hasHybridSig) {
      return PQ_MLS_DENY_MISSING_HYBRID_SIG
    }
  }
  const unknownMask = ~CRYPTO_FAMILY_KNOWN_MASK
  if (
    ((prevBannedFamilyMask >>> 0) & unknownMask) !== 0 ||
    ((commitBannedFamilyMask >>> 0) & unknownMask) !== 0 ||
    ((kemFamilyMask >>> 0) & unknownMask) !== 0 ||
    ((sigFamilyMask >>> 0) & unknownMask) !== 0
  ) {
    return PQ_MLS_DENY_BANNED_FAMILY
  }
  if ((commitBannedFamilyMask & prevBannedFamilyMask) !== prevBannedFamilyMask) {
    return PQ_MLS_DENY_BANNED_FAMILY
  }
  const pqOrSym = CRYPTO_FAMILY_PQ_MASK | CRYPTO_FAMILY_HASH_SYMMETRIC
  const invBan = (~commitBannedFamilyMask) >>> 0
  const survivingKem = (kemFamilyMask & pqOrSym) & invBan
  const survivingSig = (sigFamilyMask & pqOrSym) & invBan
  if (survivingKem === 0 || survivingSig === 0) {
    return PQ_MLS_DENY_BANNED_FAMILY
  }
  if (
    ciphersuite === PQ_MLS_SUITE_ORTHOGONAL_V3 &&
    (commitBannedFamilyMask & CRYPTO_FAMILY_HASH_SYMMETRIC) !== 0
  ) {
    return PQ_MLS_DENY_BANNED_FAMILY
  }
  if (requireOrthogonalPq) {
    if (ciphersuite !== PQ_MLS_SUITE_ORTHOGONAL_V3) {
      return PQ_MLS_DENY_BANNED_FAMILY
    }
    const famCount =
      ((survivingKem >>> 1) & 1) +
      ((survivingKem >>> 2) & 1) +
      ((survivingKem >>> 3) & 1) +
      ((survivingKem >>> 4) & 1)
    if (famCount < 2) {
      return PQ_MLS_DENY_BANNED_FAMILY
    }
  }
  if ((requireOobPsk && !hasOobPsk) || ((requireOobPsk || hasOobPsk) && !pskMacValid)) {
    return PQ_MLS_DENY_PSK_MISMATCH
  }
  return PQ_MLS_ALLOW
}
