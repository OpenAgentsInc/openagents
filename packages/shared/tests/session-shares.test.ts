import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  decodeBase64Url,
  decryptSharedSessionSnapshot,
  encodeBase64Url,
  encryptSharedSessionSnapshot,
  extractShareIdFromSelector,
  generateShareFragmentKey,
  isValidShareId,
  parseShareTtlSeconds,
  prepareScrubbedSessionShareFromAtif,
  type SharedSessionSnapshotV1
} from "../src/session-shares.ts"

const makeCleanAtifJsonl = (userText: string, agentText: string): string =>
  [
    JSON.stringify({
      type: "meta",
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories" }
    }),
    JSON.stringify({
      type: "trajectory",
      session_id: "ses_clean_1",
      trajectory_id: "ses_clean_1",
      trajectory: {
        title: "Verify session share",
        status: "completed",
        agent: { name: "psionic-code", version: "0.2.0" }
      }
    }),
    JSON.stringify({
      type: "step",
      trajectory_id: "ses_clean_1",
      step: {
        step_id: 1,
        source: "user",
        content: [{ type: "text", text: userText }]
      }
    }),
    JSON.stringify({
      type: "step",
      trajectory_id: "ses_clean_1",
      step: {
        step_id: 2,
        source: "agent",
        model: { name: "pq4a" },
        content: [{ type: "text", text: agentText }],
        actions: [
          {
            action_id: "call_1",
            name: "Edit",
            arguments: {
              file_path: "src/index.ts",
              old_string: "const x = 1",
              new_string: "const x = 2"
            },
            output: [{ type: "text", text: "Updated src/index.ts" }]
          }
        ]
      }
    })
  ].join("\n") + "\n"

describe("session-shares (#15050)", () => {
  propTest(
    "round-trips arbitrary Uint8Array payloads through encodeBase64Url / decodeBase64Url",
    property(gen.array(gen.int({ min: 0, max: 255 }), { minLength: 0, maxLength: 96 }), (nums) => {
      const bytes = Uint8Array.from(nums)
      const encoded = encodeBase64Url(bytes)
      expect(encoded).not.toContain("=")
      expect(encoded).not.toContain("+")
      expect(encoded).not.toContain("/")
      const decoded = decodeBase64Url(encoded)
      expect(Array.from(decoded)).toEqual(Array.from(bytes))
      if (bytes.length === 18) {
        const candidateShareId = `shr_${encoded}`
        expect(isValidShareId(candidateShareId)).toBe(true)
        expect(extractShareIdFromSelector(`https://openagents.com/s/${candidateShareId}#k`)).toBe(
          candidateShareId
        )
      }
    })
  )

  it("encrypts and decrypts SharedSessionSnapshotV1 with AES-256-GCM and rejects wrong keys or tampered ciphertext", async () => {
    const prepared = prepareScrubbedSessionShareFromAtif({
      rawAtifJsonl: makeCleanAtifJsonl("Fix the counter", "Updated `src/index.ts`.")
    })
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return

    const encrypted = await encryptSharedSessionSnapshot(prepared.snapshot)
    expect(encrypted.fragmentKey.length).toBeGreaterThanOrEqual(42)
    expect(encrypted.ciphertextBase64Url).not.toContain("Verify session share")

    const decrypted: SharedSessionSnapshotV1 = await decryptSharedSessionSnapshot({
      ciphertextBase64Url: encrypted.ciphertextBase64Url,
      ivBase64Url: encrypted.ivBase64Url,
      fragmentKey: encrypted.fragmentKey
    })
    expect(decrypted.title).toBe("Verify session share")
    expect(decrypted.steps).toHaveLength(2)
    expect(decrypted.steps[1]?.toolBlocks[0]?.diff?.filePath).toBe("src/index.ts")
    expect(decrypted.steps[1]?.toolBlocks[0]?.diff?.additions).toBe(1)

    const wrongKey = generateShareFragmentKey().fragmentKey
    await expect(
      decryptSharedSessionSnapshot({
        ciphertextBase64Url: encrypted.ciphertextBase64Url,
        ivBase64Url: encrypted.ivBase64Url,
        fragmentKey: wrongKey
      })
    ).rejects.toThrow()

    const cipherBytes = decodeBase64Url(encrypted.ciphertextBase64Url)
    cipherBytes[0] = (cipherBytes[0]! ^ 0xff) & 0xff
    await expect(
      decryptSharedSessionSnapshot({
        ciphertextBase64Url: encodeBase64Url(cipherBytes),
        ivBase64Url: encrypted.ivBase64Url,
        fragmentKey: encrypted.fragmentKey
      })
    ).rejects.toThrow()
  })

  it("fails closed when secrets are present without --allow-redacted and scrubs cleanly with --allow-redacted", () => {
    const fakeToken = `oa_pat_${"a1B2c3D4e5F6g7H8i9J0"}`
    const fakeGh = `ghp_${"Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4"}`
    const dirtyAtif = makeCleanAtifJsonl(
      `Deploy using ${fakeToken}`,
      `Checked token ${fakeGh} and env SECRET_KEY=supersecretvalue1234`
    )

    const refused = prepareScrubbedSessionShareFromAtif({
      rawAtifJsonl: dirtyAtif,
      allowRedacted: false
    })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.code).toBe("secrets_detected")
      expect(refused.redactionCount).toBeGreaterThanOrEqual(1)
    }

    const scrubbed = prepareScrubbedSessionShareFromAtif({
      rawAtifJsonl: dirtyAtif,
      allowRedacted: true
    })
    expect(scrubbed.ok).toBe(true)
    if (scrubbed.ok) {
      expect(scrubbed.redactionCount).toBeGreaterThanOrEqual(2)
      const serialized = JSON.stringify(scrubbed.snapshot)
      expect(serialized).not.toContain(fakeToken)
      expect(serialized).not.toContain(fakeGh)
      expect(serialized).not.toContain("supersecretvalue1234")
    }
  })

  it("extracts bare share IDs and strips URL fragments before revocation", () => {
    const id = "shr_AbCdEfGhIjKlMnOpQrStUvWx"
    expect(extractShareIdFromSelector(id)).toBe(id)
    expect(
      extractShareIdFromSelector(`https://openagents.com/s/${id}#secretFragmentKeyNeverSent`)
    ).toBe(id)
    expect(extractShareIdFromSelector("not-a-share-id")).toBeNull()
  })

  it("parses valid --ttl durations and rejects out-of-range values", () => {
    expect(parseShareTtlSeconds("30m")).toEqual({ ok: true, ttlSeconds: 1800 })
    expect(parseShareTtlSeconds("7d")).toEqual({ ok: true, ttlSeconds: 604800 })
    expect(parseShareTtlSeconds("5s").ok).toBe(false)
    expect(parseShareTtlSeconds("999d").ok).toBe(false)
  })
})
