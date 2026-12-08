import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { indexLocalFileBep52Merkle } from "@openagentsinc/agent"
import {
  base64ToBytes,
  BEP52_BLOCK_BYTES,
  SWARM_XP_KINDS,
  verifyBep52BlockProof,
  verifyNostrEvent
} from "@openagentsinc/shared/swarm-xp.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../storage.ts"
import { createLocalModelController } from "./localModelController.ts"
import { PsionicLocalModelManager } from "./index.ts"

describe("Desktop Swarm XP IPC (safeStorage Seeder Key & O_RDONLY BEP 52 Proof Responder #14534, #14537)", () => {
  it("persists Seeder Key in safeStorage without exposing private key, signs 13195 link, and answers BEP 52 Merkle challenges", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-swarm-xp-"))
    const modelsRoot = path.join(tmp, "models")
    fs.mkdirSync(modelsRoot, { recursive: true })
    const modelPath = path.join(modelsRoot, "test-seeded-model.gguf")
    const raw = Buffer.alloc(10 * BEP52_BLOCK_BYTES + 512)
    for (let i = 0; i < raw.length; i++) {
      raw[i] = (i * 29 + 11) & 0xff
    }
    fs.writeFileSync(modelPath, raw)
    const idx = await indexLocalFileBep52Merkle(modelPath)

    let storedNsec: string | null = null
    const swarmXpSecrets = {
      load: async () => storedNsec,
      save: async (secret: string) => {
        storedNsec = secret
      },
      clear: async () => {
        storedNsec = null
      }
    }

    let prefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
    const manager = new PsionicLocalModelManager({
      store: {
        homeDir: tmp,
        rootDir: modelsRoot
      }
    })
    try {
      const controller = createLocalModelController({
        psionic: manager,
        swarmXpSecretStorage: swarmXpSecrets,
        getPrefs: () => prefs,
        savePrefs: (patch) => {
          prefs = { ...prefs, ...patch }
          return prefs
        },
        broadcastLocalModel: () => undefined,
        isTurnActive: () => false,
        pickGgufFile: async () => null,
        openLog: async () => true,
        revealDir: () => true
      })

      // 1. Get or create Seeder Identity (private key saved in safeStorage, never returned over IPC!)
      const idRes = (await controller.handleInvoke("localModelGetSwarmXpIdentity", {})) as {
        ok: boolean
        pubkeyHex: string
        npub: string
        privateKeyHex?: string
      }
      expect(idRes.ok).toBe(true)
      expect(idRes.pubkeyHex).toMatch(/^[0-9a-f]{64}$/)
      expect(idRes.npub.startsWith("npub1")).toBe(true)
      expect(idRes.privateKeyHex).toBeUndefined()
      expect(storedNsec).toMatch(/^[0-9a-f]{64}$/)

      // Calling again returns the exact same persisted pubkey.
      const idRes2 = (await controller.handleInvoke("localModelGetSwarmXpIdentity", {})) as {
        ok: boolean
        pubkeyHex: string
      }
      expect(idRes2.pubkeyHex).toBe(idRes.pubkeyHex)

      // 2. Sign kind 13195 key link for an isolated test account.
      const linkRes = (await controller.handleInvoke("localModelSignSwarmXpLink", {
        accountId: "test_desktop_seeder_01"
      })) as {
        ok: boolean
        pubkeyHex: string
        linkEvent: {
          id: string
          pubkey: string
          created_at: number
          kind: number
          tags: string[][]
          content: string
          sig: string
        }
      }
      expect(linkRes.ok).toBe(true)
      expect(linkRes.linkEvent.kind).toBe(SWARM_XP_KINDS.keyLink)
      expect(linkRes.linkEvent.pubkey).toBe(idRes.pubkeyHex)
      expect(verifyNostrEvent(linkRes.linkEvent).ok).toBe(true)

      // 3. Answer a live randomized BEP 52 Merkle block challenge from disk (O_RDONLY).
      const blockIndices = [0, 1, 3, 5, 7, 8, 9, 10]
      const ansRes = (await controller.handleInvoke("localModelAnswerSwarmXpChallenge", {
        challengeId: "chg_desktop_unit_01",
        challengeNonce: "0123456789abcdef0123456789abcdef",
        btmh: idx.piecesRoot,
        piecesRoot: idx.piecesRoot,
        totalBlocks: idx.totalBlocks,
        blockIndices
      })) as {
        ok: boolean
        answer: {
          seederPubkey: string
          proofs: Array<{ blockIndex: number; blockBase64: string; siblings: string[] }>
          responseEvent: {
            id: string
            pubkey: string
            created_at: number
            kind: number
            tags: string[][]
            content: string
            sig: string
          }
        }
      }
      expect(ansRes.ok).toBe(true)
      expect(ansRes.answer.seederPubkey).toBe(idRes.pubkeyHex)
      expect(ansRes.answer.proofs).toHaveLength(blockIndices.length)
      expect(verifyNostrEvent(ansRes.answer.responseEvent).ok).toBe(true)

      for (const p of ansRes.answer.proofs) {
        expect(
          verifyBep52BlockProof({
            piecesRoot: idx.piecesRoot,
            totalBlocks: idx.totalBlocks,
            blockIndex: p.blockIndex,
            blockBytes: base64ToBytes(p.blockBase64),
            siblings: p.siblings
          })
        ).toBe(true)
      }
    } finally {
      await manager.dispose()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
