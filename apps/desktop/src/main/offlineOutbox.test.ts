import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  base64ToBytes,
  bytesToBase64,
  deriveConversationDek,
  openOa3e,
  randomBytes,
  sealOa3e
} from "@openagentsinc/shared/e2ee-v3.ts"
import { DesktopLocalKeyManager } from "./localEncryptionKeyManager.ts"
import {
  createDesktopOfflineOutbox,
  defaultDesktopOfflineOutboxDbPath
} from "./offlineOutbox.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

function readSqliteAndSidecars(dbPath: string): Buffer {
  const chunks: Array<Buffer> = []
  for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (fs.existsSync(p)) {
      chunks.push(fs.readFileSync(p))
    }
  }
  return Buffer.concat(chunks)
}

describe("Wave E4: Desktop Durable Encrypted SQLite OfflineOutbox", () => {
  it("persists encrypted outbox across crash/restart, retries byte-identical ciphertext, re-seals on EPOCH_STALE, and leaks zero plaintext on disk", async () => {
    const tmpHome = makeTempDir("oa-desktop-outbox-")
    const testMasterKey = crypto.randomBytes(32)
    const keyManager = new DesktopLocalKeyManager({
      homeDir: tmpHome,
      testKey: testMasterKey
    })

    const expectedPath = defaultDesktopOfflineOutboxDbPath(tmpHome)
    expect(expectedPath).toBe(path.join(tmpHome, ".openagents", "desktop", "offline-outbox.sqlite"))

    const ask1 = randomBytes(32)
    const ask2 = randomBytes(32)
    const convId = "conv_sentinel_994422"
    const turn1 = "turn_sentinel_alpha"
    const turn2 = "turn_sentinel_beta"
    const secretMsg1 = "SECRET_PROMPT_SENTINEL_OMEGA_7711"
    const secretMsg2 = "SECRET_SECOND_TURN_SENTINEL_8822"
    const op1Id = "op_desktop_sentinel_1"
    const op2Id = "op_desktop_sentinel_2"

    // 1. Session 1: enqueue two ops at Epoch 1, verify 0700/0600 permissions, then simulate crash/close
    const h1 = createDesktopOfflineOutbox({
      deviceId: "dev_mac_primary",
      keyManager,
      homeDir: tmpHome
    })
    expect(h1.dbPath).toBe(expectedPath)

    const cdek1 = deriveConversationDek(ask1, convId, 1)
    const entry1 = await h1.outbox.enqueue({
      opId: op1Id,
      conversationId: convId,
      turnId: turn1,
      plaintext: secretMsg1,
      epochBaseKey32: cdek1,
      keyEpoch: 1
    })
    const entry2 = await h1.outbox.enqueue({
      opId: op2Id,
      conversationId: convId,
      turnId: turn2,
      plaintext: secretMsg2,
      epochBaseKey32: cdek1,
      keyEpoch: 1
    })
    expect(entry1.deviceOpSeq).toBe(1)
    expect(entry2.deviceOpSeq).toBe(2)

    // Duplicate enqueue returns exact cached ciphertext & digest
    const dup1 = await h1.outbox.enqueue({
      opId: op1Id,
      conversationId: convId,
      turnId: turn1,
      plaintext: secretMsg1,
      epochBaseKey32: cdek1,
      keyEpoch: 1
    })
    expect(dup1.ciphertextEnvelopeB64).toBe(entry1.ciphertextEnvelopeB64)
    expect(dup1.digest).toBe(entry1.digest)

    if (process.platform !== "win32") {
      expect(fs.statSync(path.dirname(h1.dbPath)).mode & 0o777).toBe(0o700)
      expect(fs.statSync(h1.dbPath).mode & 0o777).toBe(0o600)
    }

    h1.close()

    // 2. Raw disk inspection: ZERO plaintext sentinels in SQLite / WAL / SHM bytes!
    const rawBytes = readSqliteAndSidecars(expectedPath)
    expect(rawBytes.byteLength).toBeGreaterThan(0)
    for (const sentinel of [
      secretMsg1,
      secretMsg2,
      convId,
      turn1,
      turn2,
      op1Id,
      op2Id,
      "dev_mac_primary"
    ]) {
      expect(rawBytes.includes(Buffer.from(sentinel, "utf8"))).toBe(false)
    }

    // 3. Session 2 (restart with fresh keyManager derived from same DLMK): state survives intact
    const keyManager2 = new DesktopLocalKeyManager({
      homeDir: tmpHome,
      testKey: testMasterKey
    })
    const h2 = createDesktopOfflineOutbox({
      deviceId: "dev_mac_primary",
      keyManager: keyManager2,
      homeDir: tmpHome
    })

    const metaAfterRestart = await h2.outbox.getMetadata()
    expect(metaAfterRestart.nextDeviceOpSeq).toBe(3)
    expect(metaAfterRestart.currentKeyEpoch).toBe(1)

    const pendingAfterRestart = await h2.outbox.listPending()
    expect(pendingAfterRestart).toHaveLength(2)
    expect(pendingAfterRestart[0]!.ciphertextEnvelopeB64).toBe(entry1.ciphertextEnvelopeB64)
    expect(pendingAfterRestart[0]!.digest).toBe(entry1.digest)

    // 4. Flaky network retry sends BYTE-IDENTICAL ciphertext bytes & digest
    const seenAttempts: Array<{ readonly ct: string; readonly digest: string; readonly epoch: number }> = []
    const retryRes = await h2.outbox.flush(async (e) => {
      seenAttempts.push({ ct: e.ciphertextEnvelopeB64, digest: e.digest, epoch: e.keyEpoch })
      return { kind: "retryable_error", message: "network offline" }
    })
    expect(retryRes.flushed).toBe(0)
    expect(retryRes.remaining).toBe(2)

    await h2.outbox.flush(async (e) => {
      seenAttempts.push({ ct: e.ciphertextEnvelopeB64, digest: e.digest, epoch: e.keyEpoch })
      return { kind: "retryable_error", message: "still offline" }
    })
    expect(seenAttempts).toHaveLength(2)
    expect(seenAttempts[0]!.ct).toBe(seenAttempts[1]!.ct)
    expect(seenAttempts[0]!.digest).toBe(seenAttempts[1]!.digest)

    // 5. EPOCH_STALE -> automatic reSealPendingForEpoch(2) preserving opId + deviceOpSeq + flushing cleanly
    const cdek2 = deriveConversationDek(ask2, convId, 2)
    const delivered: Array<{
      readonly opId: string
      readonly seq: number
      readonly epoch: number
      readonly ct: string
      readonly aad: string
    }> = []

    const flushRes = await h2.outbox.flush(
      async (e) => {
        if (e.keyEpoch < 2) {
          return { kind: "epoch_stale", minWriteEpoch: 2, currentEpoch: 2 }
        }
        delivered.push({
          opId: e.opId,
          seq: e.deviceOpSeq,
          epoch: e.keyEpoch,
          ct: e.ciphertextEnvelopeB64,
          aad: e.aad
        })
        return { kind: "ok", replayed: false }
      },
      {
        onEpochStale: async () => async (e, newEpoch) => {
          const opened = openOa3e(base64ToBytes(e.ciphertextEnvelopeB64), {
            epochBaseKey: cdek1,
            aad: e.aad
          })
          const nextAad = `${e.conversationId}:${e.turnId ?? ""}:${newEpoch}:${e.deviceId}:${e.deviceOpSeq}`
          const sealed = sealOa3e(opened.plaintext, {
            suiteId: e.suiteId,
            epochId: newEpoch,
            epochBaseKey: cdek2,
            aad: nextAad
          })
          return {
            ciphertextEnvelopeB64: bytesToBase64(sealed),
            aad: nextAad,
            suiteId: e.suiteId
          }
        }
      }
    )

    expect(flushRes.flushed).toBe(2)
    expect(flushRes.remaining).toBe(0)
    expect(delivered.map((d) => [d.opId, d.seq, d.epoch])).toEqual([
      [op1Id, 1, 2],
      [op2Id, 2, 2]
    ])

    // Verify delivered Epoch-2 envelopes decrypt to original sentinels under CDEK_2
    expect(
      new TextDecoder().decode(
        openOa3e(base64ToBytes(delivered[0]!.ct), {
          epochBaseKey: cdek2,
          aad: delivered[0]!.aad
        }).plaintext
      )
    ).toBe(secretMsg1)
    expect(
      new TextDecoder().decode(
        openOa3e(base64ToBytes(delivered[1]!.ct), {
          epochBaseKey: cdek2,
          aad: delivered[1]!.aad
        }).plaintext
      )
    ).toBe(secretMsg2)

    const finalMeta = await h2.outbox.getMetadata()
    expect(finalMeta.lastAckedDeviceOpSeq).toBe(2)
    expect(finalMeta.currentKeyEpoch).toBe(2)

    h2.close()
    keyManager.dispose()
    keyManager2.dispose()
  })
})
