import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { getPublicKeyHex } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  nip44DecryptV2,
  nip44DeriveConversationKey,
  nip44EncryptV2
} from "./daveNostrClient.ts"
import { prepareTraceForSaleAsync } from "./preparer.ts"

describe("daveNostrClient pure-TS NIP-44 v2 (Node + Bun safe) & preparer token parity", () => {
  it("matches Node secp256k1 ECDH bit-for-bit and round-trips NIP-44 v2 ChaCha20 payloads", () => {
    const privA = "1111111111111111111111111111111111111111111111111111111111111111"
    const privB = "2222222222222222222222222222222222222222222222222222222222222222"
    const pubA = getPublicKeyHex(privA)
    const pubB = getPublicKeyHex(privB)

    const keyAB = nip44DeriveConversationKey(privA, pubB)
    const keyBA = nip44DeriveConversationKey(privB, pubA)
    expect(keyAB.equals(keyBA)).toBe(true)

    // Cross-check against OpenSSL secp256k1 ECDH when running under Node
    if (typeof process.versions.bun !== "string") {
      const ecdh = crypto.createECDH("secp256k1")
      ecdh.setPrivateKey(Buffer.from(privA, "hex"))
      const nodeKey = crypto
        .createHmac("sha256", Buffer.from("nip44-v2", "utf8"))
        .update(ecdh.computeSecret(Buffer.concat([Buffer.from([0x02]), Buffer.from(pubB, "hex")])))
        .digest()
      expect(keyAB.equals(nodeKey)).toBe(true)
    }

    const message = JSON.stringify({ kind: "dave.negotiate.req.v1", sats: 25, utf8: "₿⚡" })
    const encrypted = nip44EncryptV2(keyAB, message)
    expect(nip44DecryptV2(keyBA, encrypted)).toBe(message)
  })

  it("scrubs all OpenAgents token variants (oa_at_, oa_rt_, oa_agent_, oa_sk_, oak_, smct_) cleanly", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-prep-tok-"))
    try {
      const filePath = path.join(tmpDir, "session.atif.jsonl")
      const tokAt = ["oa", "at", "abcdefghijklmnop123456"].join("_")
      const tokRt = ["oa", "rt", "zyxwvutsrqponmlk654321"].join("_")
      const tokAgent = ["oa", "agent", "runner9876543210"].join("_")
      const tokSk = ["oa", "sk", "0123456789abcdef0123456789abcdef"].join("_")
      const tokOak = `${["oak", "123456"].join("_")}.abcdef123456`
      const tokSmct = ["smct", "sessiontoken987654"].join("_")
      const lines = [
        JSON.stringify({
          schema_version: "ATIF-v2.0",
          record_type: "header",
          trajectory_id: "traj-token-parity-1",
          agent: { name: "psionic-code", version: "0.6.0-rc.3" }
        }),
        JSON.stringify({
          schema_version: "ATIF-v2.0",
          record_type: "step",
          trajectory_id: "traj-token-parity-1",
          step_id: 1,
          source: "user",
          message: `Tokens: ${tokAt} ${tokRt} ${tokAgent} ${tokSk} ${tokOak} ${tokSmct}`
        }),
        JSON.stringify({
          schema_version: "ATIF-v2.0",
          record_type: "step",
          trajectory_id: "traj-token-parity-1",
          step_id: 2,
          source: "agent",
          message: "All scrubbed."
        })
      ]
      fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8")

      const bundle = await prepareTraceForSaleAsync({
        filePath,
        sessionId: "traj-token-parity-1",
        visibility: "private",
        traceSellerDir: tmpDir
      })
      for (const secret of [tokAt, tokRt, tokAgent, tokSk, tokOak, tokSmct]) {
        expect(bundle.canonicalAtifJsonl).not.toContain(secret)
      }
      expect(bundle.redactionSummary.tokensScrubbed).toBeGreaterThanOrEqual(6)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
