// Firm reason: 6 (Local O_RDONLY BEP 52 16 KiB Merkle block-proof responder & Seeder Key signer for OpenAgents Desktop & CLI #14534 #14537)
import fs from "node:fs/promises"
import {
  BEP52_BLOCK_BYTES,
  buildBep52BlockProof,
  buildBep52MerkleLayers,
  buildSwarmChallengeResponseEvent,
  buildSwarmKeyLinkEvent,
  computeProofBatchDigest,
  generateNostrKeypair,
  getPublicKeyHex,
  pubkeyHexToNpub,
  type Bep52BlockProof
} from "@openagentsinc/shared/swarm-xp.ts"
import { sha256Bytes, bytesToHex } from "@openagentsinc/shared/sha256.ts"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"

export interface LocalFileMerkleIndex {
  readonly filePath: string
  readonly fileBytes: number
  readonly totalBlocks: number
  readonly piecesRoot: string
  readonly layers: ReadonlyArray<ReadonlyArray<Uint8Array>>
}

/**
 * Streams a local model file strictly `O_RDONLY` in 1 MiB chunks to compute its
 * canonical BEP 52 16 KiB SHA-256 Merkle tree layers (`piecesRoot`).
 */
export async function indexLocalFileBep52Merkle(filePath: string): Promise<LocalFileMerkleIndex> {
  const fh = await fs.open(filePath, "r")
  try {
    const st = await fh.stat()
    if (!st.isFile()) {
      throw new Error(`Swarm XP proof target is not a regular file: ${filePath}`)
    }
    const fileBytes = st.size
    const totalBlocks = Math.max(1, Math.ceil(fileBytes / BEP52_BLOCK_BYTES))
    const leafHashes: Array<Uint8Array> = new Array(totalBlocks)

    if (fileBytes === 0) {
      leafHashes[0] = sha256Bytes(new Uint8Array(0))
    } else {
      const chunkBlocks = 64 // 1 MiB read buffer
      const buf = new Uint8Array(chunkBlocks * BEP52_BLOCK_BYTES)
      let blockIdx = 0
      let offset = 0
      while (offset < fileBytes) {
        const toRead = Math.min(buf.length, fileBytes - offset)
        const { bytesRead } = await fh.read(buf, 0, toRead, offset)
        if (bytesRead <= 0) break
        let pos = 0
        while (pos < bytesRead && blockIdx < totalBlocks) {
          const sliceEnd = Math.min(bytesRead, pos + BEP52_BLOCK_BYTES)
          leafHashes[blockIdx] = sha256Bytes(buf.subarray(pos, sliceEnd))
          blockIdx += 1
          pos = sliceEnd
        }
        offset += bytesRead
      }
    }

    const layers = buildBep52MerkleLayers(leafHashes)
    const rootBytes = layers[layers.length - 1]![0]!
    return {
      filePath,
      fileBytes,
      totalBlocks,
      piecesRoot: bytesToHex(rootBytes),
      layers
    }
  } finally {
    await fh.close()
  }
}

export interface SwarmXpChallengeInput {
  readonly challengeId: string
  readonly challengeNonce: string
  readonly btmh: string
  readonly piecesRoot: string
  readonly totalBlocks: number
  readonly blockIndices: ReadonlyArray<number>
}

export interface SwarmXpChallengeAnswer {
  readonly challengeId: string
  readonly seederPubkey: string
  readonly proofs: ReadonlyArray<Bep52BlockProof>
  readonly responseEvent: SignedNostrEvent
  readonly elapsedMs: number
}

/**
 * Answers an active BEP 52 random-block challenge directly from disk (`O_RDONLY`),
 * verifying the file matches `challenge.piecesRoot` and signing the proof batch
 * with the dedicated Seeder Nostr private key.
 */
export async function answerSwarmXpChallengeFromFile(input: {
  readonly filePath: string
  readonly seederPrivateKeyHex: string
  readonly challenge: SwarmXpChallengeInput
  readonly precomputedIndex?: LocalFileMerkleIndex | undefined
  readonly nowSec?: number | undefined
}): Promise<SwarmXpChallengeAnswer> {
  const startedAt = Date.now()
  const index = input.precomputedIndex ?? (await indexLocalFileBep52Merkle(input.filePath))
  if (index.piecesRoot !== input.challenge.piecesRoot) {
    throw new Error(
      `Local file piecesRoot mismatch: expected ${input.challenge.piecesRoot}, got ${index.piecesRoot}`
    )
  }

  const fh = await fs.open(input.filePath, "r")
  const proofs: Array<Bep52BlockProof> = []
  try {
    for (const blockIndex of input.challenge.blockIndices) {
      if (blockIndex < 0 || blockIndex >= index.totalBlocks) {
        throw new Error(`Challenge block index ${blockIndex} out of bounds (total ${index.totalBlocks})`)
      }
      const offset = blockIndex * BEP52_BLOCK_BYTES
      const expectedLen = Math.min(BEP52_BLOCK_BYTES, Math.max(0, index.fileBytes - offset))
      const blockBuf = new Uint8Array(expectedLen)
      if (expectedLen > 0) {
        const { bytesRead } = await fh.read(blockBuf, 0, expectedLen, offset)
        if (bytesRead !== expectedLen) {
          throw new Error(`Short read at block ${blockIndex}: expected ${expectedLen}, got ${bytesRead}`)
        }
      }
      proofs.push(
        buildBep52BlockProof({
          layers: index.layers,
          blockIndex,
          blockBytes: blockBuf
        })
      )
    }
  } finally {
    await fh.close()
  }

  const seederPubkey = getPublicKeyHex(input.seederPrivateKeyHex)
  const proofRootDigest = computeProofBatchDigest(proofs)
  const responseEvent = buildSwarmChallengeResponseEvent(input.seederPrivateKeyHex, {
    challengeId: input.challenge.challengeId,
    challengeNonce: input.challenge.challengeNonce,
    btmh: input.challenge.btmh,
    piecesRoot: input.challenge.piecesRoot,
    proofRootDigest,
    createdAtSec: input.nowSec ?? Math.floor(Date.now() / 1000)
  })

  return {
    challengeId: input.challenge.challengeId,
    seederPubkey,
    proofs,
    responseEvent,
    elapsedMs: Math.max(1, Date.now() - startedAt)
  }
}

export interface SwarmSeederIdentitySummary {
  readonly pubkeyHex: string
  readonly npub: string
}

export function createNewSeederIdentity(): {
  readonly privateKeyHex: string
  readonly pubkeyHex: string
  readonly npub: string
} {
  const kp = generateNostrKeypair()
  return {
    privateKeyHex: kp.privateKeyHex,
    pubkeyHex: kp.pubkeyHex,
    npub: kp.npub
  }
}

export function deriveSeederIdentitySummary(privateKeyHex: string): SwarmSeederIdentitySummary {
  const pubkeyHex = getPublicKeyHex(privateKeyHex)
  return {
    pubkeyHex,
    npub: pubkeyHexToNpub(pubkeyHex)
  }
}

export function createSignedSeederLinkEvent(input: {
  readonly seederPrivateKeyHex: string
  readonly accountId: string
  readonly trainerPubkey?: string | undefined
  readonly nowSec?: number | undefined
}): SignedNostrEvent {
  const seederPubkey = getPublicKeyHex(input.seederPrivateKeyHex)
  return buildSwarmKeyLinkEvent(input.seederPrivateKeyHex, {
    trainerPubkey: input.trainerPubkey ?? seederPubkey,
    accountId: input.accountId,
    createdAtSec: input.nowSec ?? Math.floor(Date.now() / 1000)
  })
}
