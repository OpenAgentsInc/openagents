import {
  CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_KNOWN_MASK,
  CRYPTO_FAMILY_PQ_MASK
} from "./e2ee-v3.ts"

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
