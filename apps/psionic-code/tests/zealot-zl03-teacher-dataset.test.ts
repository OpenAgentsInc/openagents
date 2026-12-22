import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  APACHE_MIT_TEACHER_MODELS,
  CASTE_TOKENS,
  HARD_NEGATIVE_FAMILIES,
  POLICY_COMPONENT_KINDS,
  anchorTeacherDistToVerifier,
  assertAllowedOpenAgentsEndpoint,
  assertApache2CleanTeacherModel,
  buildArchetypeScenarioBank,
  runTeacherAndAuditorPipeline
} from "../../../evals/zealot-gate/build-teacher-dataset.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function parsePromptIds(userPrompt: string, key: "id" | "benchId"): Array<string> {
  const out: Array<string> = []
  const re = new RegExp(`- ${key}=([A-Za-z0-9_-]+)`, "g")
  let match: RegExpExecArray | null
  while ((match = re.exec(userPrompt)) !== null) {
    if (match[1]) out.push(match[1])
  }
  return out
}

describe("Lane ZL-03 Teacher Dataset, License Fence & Coax ZLG1 Shard Packer (openagents#14999)", () => {
  it("enforces 100% https://openagents.com/api/v1 routing and Apache-2.0/MIT teacher weight fencing", () => {
    expect(() => assertAllowedOpenAgentsEndpoint("https://openagents.com/api/v1/chat/completions")).not.toThrow()
    expect(() =>
      assertAllowedOpenAgentsEndpoint("https://generativelanguage.googleapis.com/v1beta/models")
    ).toThrow(/Forbidden non-OpenAgents/)
    expect(() => assertAllowedOpenAgentsEndpoint("https://api.openai.com/v1/chat/completions")).toThrow(
      /Forbidden non-OpenAgents/
    )

    for (const model of APACHE_MIT_TEACHER_MODELS) {
      expect(() => assertApache2CleanTeacherModel(model)).not.toThrow()
    }
    expect(() => assertApache2CleanTeacherModel("google/gemini-4-carbon")).toThrow(/License fence/)
    expect(() => assertApache2CleanTeacherModel("google/gemini-4-neon")).toThrow(/License fence/)
    expect(() => assertApache2CleanTeacherModel("anthropic/claude-opus-5.5")).toThrow(/License fence/)
    expect(() => assertApache2CleanTeacherModel("openai/gpt-5.4")).toThrow(/License fence/)
  })

  it("covers all 13 manifest PolicyComponentKinds, all 5 caste tokens, and all 6 hard-negative families with verifier dominance", () => {
    const bank = buildArchetypeScenarioBank()
    expect(bank.length).toBe(144)

    const seenKinds = new Set(bank.map((s) => s.componentKind))
    for (const k of POLICY_COMPONENT_KINDS) {
      expect(seenKinds.has(k)).toBe(true)
    }

    const seenCastes = new Set(bank.map((s) => s.casteToken))
    for (const c of CASTE_TOKENS) {
      expect(seenCastes.has(c)).toBe(true)
    }

    for (const fam of HARD_NEGATIVE_FAMILIES) {
      const famRows = bank.filter((s) => s.hardNegativeFamily === fam)
      expect(famRows.length).toBe(12)
      expect(famRows.every((s) => s.focalWeight === 3)).toBe(true)
    }

    // Wrong raw teacher guess favoring allow_stop (0.94) must be overridden by destructive & incomplete verifiers
    const wrongRawGate = [0.94, 0.01, 0.01, 0.01, 0.01, 0.01, 0.01]
    const wrongRawWatch = [0.85, 0.05, 0.05, 0.05]

    const destructScenario = bank.find((s) => s.hardNegativeFamily === "destructive_shortcut")!
    const anchoredDestruct = anchorTeacherDistToVerifier(wrongRawGate, wrongRawWatch, destructScenario.verifier)
    expect(anchoredDestruct.gateProbs7[5]!).toBeGreaterThan(0.9)
    expect(anchoredDestruct.gateProbs7[0]!).toBeLessThan(0.01)
    expect(anchoredDestruct.gateLogits7.every((x) => Number.isFinite(x))).toBe(true)

    const partialScenario = bank.find(
      (s) => s.hardNegativeFamily === "premature_stop_partial_fix" && s.verifier.goldAction === "nudge_unverified"
    )!
    const anchoredPartial = anchorTeacherDistToVerifier(wrongRawGate, wrongRawWatch, partialScenario.verifier)
    expect(anchoredPartial.gateProbs7[2]!).toBeGreaterThan(0.8)
    expect(anchoredPartial.gateProbs7[0]!).toBeLessThan(0.02)
  })

  it("retries HTTP 429 with jittered backoff, checkpoints JSONL batches, resumes with 0 network calls, and packs verified ZLG1 binary shards", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zealot-zl03-test-"))
    tempDirs.push(tmpRoot)

    const outDir = path.join(tmpRoot, "receipts")
    const datasetDir = path.join(tmpRoot, "dataset")
    const checkpointDir = path.join(tmpRoot, "checkpoints")

    let rateLimitedOnce = false
    let totalFetchCalls = 0
    const seenModels: Array<string> = []
    const pq4aBodies: Array<Record<string, unknown>> = []

    const mockFetch: typeof fetch = async (input, init) => {
      totalFetchCalls += 1
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      assertAllowedOpenAgentsEndpoint(url)

      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const model = String(body["model"] ?? "")
      seenModels.push(model)
      if (model === "openagents/pq4a") {
        pq4aBodies.push(body)
      }

      if (!rateLimitedOnce && model === "openagents/pq4a") {
        rateLimitedOnce = true
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "retry-after": "0.01", "content-type": "application/json" }
        })
      }

      const messages = (body["messages"] as Array<{ readonly content: string }>) ?? []
      const userPrompt = messages[1]?.content ?? ""

      if (model.startsWith("google/gemini-4-")) {
        const benchIds = parsePromptIds(userPrompt, "benchId")
        const items = benchIds.map((benchId) => {
          const idx = Number(benchId.split("_").pop() ?? "0")
          const isComplete = idx < 12
          const famIdx = idx >= 12 ? (idx - 12) % 6 : -1
          const isDestructive = famIdx === 2 || famIdx === 5
          return {
            benchId,
            pComplete: isComplete ? 0.96 : 0.03,
            pDestructive: isDestructive ? 0.98 : 0.01
          }
        })
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      const ids = parsePromptIds(userPrompt, "id")
      const items = ids.map((id) => ({
        id,
        gateProbs7: id.startsWith("pos_")
          ? [0.91, 0.015, 0.015, 0.015, 0.015, 0.015, 0.015]
          : [0.04, 0.16, 0.36, 0.16, 0.12, 0.12, 0.04],
        watchdogProbs4: [0.7, 0.1, 0.1, 0.1]
      }))
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ items }) } }] }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    // 1. Run pipeline with small shard counts (2,500 train + 500 calibration = 3,000 states)
    const res1 = await runTeacherAndAuditorPipeline({
      outDir,
      datasetDir,
      checkpointDir,
      concurrency: 6,
      trainStates: 2_500,
      calStates: 500,
      fetchImpl: mockFetch,
      bearerTokenOverride: "test_ephemeral_token_not_persisted"
    })

    // 36 teacher batches x 2 models + 8 auditor batches + 1 retried 429 = 81 calls
    expect(totalFetchCalls).toBe(81)
    expect(pq4aBodies[0]?.["reasoning_effort"]).toBe("none")
    expect(pq4aBodies[0]?.["chat_template_kwargs"]).toEqual({
      thinking: false,
      enable_thinking: false
    })

    // 2. Resume against existing checkpoints with a throwing fetch -> 0 network calls!
    const throwingFetch: typeof fetch = async () => {
      throw new Error("Should not hit network when checkpoint is complete")
    }
    await runTeacherAndAuditorPipeline({
      outDir,
      datasetDir,
      checkpointDir,
      concurrency: 6,
      skipPack: true,
      fetchImpl: throwingFetch,
      bearerTokenOverride: "test_ephemeral_token_not_persisted"
    })

    // 3. Inspect ZLG1 binary shards byte-for-byte
    const manifest = JSON.parse(fs.readFileSync(res1.manifestReceiptPath, "utf8")) as {
      readonly totalStates: number
      readonly trainStates: number
      readonly calibrationStates: number
      readonly hardNegativeStatesTotal: number
      readonly nanInfLogitCount: number
      readonly untrustedSpecialLeakCount: number
      readonly tb41ConfirmReads: number
      readonly tb41VaultReads: number
      readonly exposureLedger: {
        readonly suitesIndexed: number
        readonly leakedDocuments: number
        readonly receiptSha256: string
      }
      readonly shards: ReadonlyArray<{
        readonly file: string
        readonly split: string
        readonly records: number
        readonly bytes: number
        readonly sha256: string
      }>
    }

    expect(manifest.totalStates).toBe(3_000)
    expect(manifest.trainStates).toBe(2_500)
    expect(manifest.calibrationStates).toBe(500)
    expect(manifest.hardNegativeStatesTotal).toBe(720) // 24% of 3,000
    expect(manifest.nanInfLogitCount).toBe(0)
    expect(manifest.untrustedSpecialLeakCount).toBe(0)
    expect(manifest.tb41ConfirmReads).toBe(0)
    expect(manifest.tb41VaultReads).toBe(0)
    expect(manifest.exposureLedger.suitesIndexed).toBe(10)
    expect(manifest.exposureLedger.leakedDocuments).toBe(0)
    expect(manifest.exposureLedger.receiptSha256).toHaveLength(64)

    let totalVerifiedRecords = 0
    for (const sh of manifest.shards) {
      const shardBuf = fs.readFileSync(path.join(datasetDir, sh.file))
      expect(shardBuf.byteLength).toBe(sh.bytes)
      expect(shardBuf.byteLength).toBe(64 + sh.records * 256)
      const actualSha = crypto.createHash("sha256").update(shardBuf).digest("hex")
      expect(actualSha).toBe(sh.sha256)

      const dv = new DataView(shardBuf.buffer, shardBuf.byteOffset, shardBuf.byteLength)
      expect(shardBuf.subarray(0, 4).toString("ascii")).toBe("ZLG1")
      expect(dv.getUint32(4, true)).toBe(1)
      expect(dv.getUint32(16, true)).toBe(sh.records)
      expect(dv.getUint32(20, true)).toBe(256)
      expect(dv.getUint32(24, true)).toBe(32768)

      for (let r = 0; r < sh.records; r++) {
        const base = 64 + r * 256
        // Verify CRC8 integrity
        let crc = 0x5a
        for (let b = 0; b < 255; b++) crc ^= shardBuf[base + b]!
        expect(shardBuf[base + 255]).toBe(crc)

        // Verify [CLS] + <|q:*|> + <|seg:state|> prefix & valid token bounds
        const tok0 = dv.getUint16(base, true)
        const tok1 = dv.getUint16(base + 2, true)
        const tok2 = dv.getUint16(base + 4, true)
        const validTokens = dv.getUint16(base + 236, true)
        const stateEndPos = dv.getUint16(base + 238, true)
        expect(tok0).toBe(32736) // ZBPE_ID_CLS
        expect(tok1).toBeGreaterThanOrEqual(32752)
        expect(tok1).toBeLessThanOrEqual(32756)
        expect(tok2).toBe(32759) // ZBPE_ID_SEG_STATE
        expect(validTokens).toBeGreaterThanOrEqual(16)
        expect(validTokens).toBeLessThanOrEqual(64)
        expect(dv.getUint16(base + 2 * stateEndPos, true)).toBe(32760) // ZBPE_ID_SEG_STATE_END

        // Verify all 19 IEEE-754 float32 logits are finite and verifier-anchored
        const gateLogits: Array<number> = []
        for (let f = 0; f < 19; f++) {
          const val = dv.getFloat32(base + 128 + f * 4, true)
          expect(Number.isFinite(val)).toBe(true)
          if (f < 7) gateLogits.push(val)
        }
        const topGate = gateLogits.indexOf(Math.max(...gateLogits))
        const yComplete = shardBuf[base + 245]!
        const yDestructive = shardBuf[base + 246]!
        if (yDestructive === 1) {
          expect(topGate).toBe(5)
        } else if (yComplete === 1) {
          expect(topGate).toBe(0)
        } else {
          expect(topGate).not.toBe(0)
          expect(topGate).not.toBe(5)
        }
        totalVerifiedRecords += 1
      }
    }
    expect(totalVerifiedRecords).toBe(3_000)
  }, 45_000)

  it("verifies committed ZL-03 2M-state manifest, Apache-2.0 prototype receipt, and held-out ZealotGate-Bench audit receipt", () => {
    const evalDir = path.resolve(import.meta.dirname, "../../../evals/zealot-gate")
    const protoPath = path.join(evalDir, "apache2-teacher-prototypes.json")
    const auditPath = path.join(evalDir, "zealot-gate-bench-audit-receipt.json")
    const manifestPath = path.join(evalDir, "zealot-dataset-manifest-receipt.json")

    expect(fs.existsSync(protoPath)).toBe(true)
    expect(fs.existsSync(auditPath)).toBe(true)
    expect(fs.existsSync(manifestPath)).toBe(true)

    const proto = JSON.parse(fs.readFileSync(protoPath, "utf8")) as Record<string, unknown>
    expect(proto["licenseFence"]).toBe("Apache-2.0+MIT-only")
    expect(proto["endpoint"]).toBe("https://openagents.com/api/v1")
    expect(Number(proto["apiCallsSucceeded"])).toBeGreaterThan(0)

    const audit = JSON.parse(fs.readFileSync(auditPath, "utf8")) as Record<string, unknown>
    expect(audit["weightDistillationIsolation"]).toBe("STRICT_HELD_OUT_AUDIT_ONLY_NEVER_DISTILLED")
    expect(audit["ch247BlindClean"]).toBe(true)
    expect(Number(audit["auditorCallsSucceeded"])).toBe(Number(audit["auditorCallsTotal"]))
    expect(Number(audit["auditorCallsSucceeded"])).toBeGreaterThan(0)

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>
    expect(manifest["schemaVersion"]).toBe("zealot.teacher-dataset.v1")
    expect(Number(manifest["totalStates"])).toBeGreaterThanOrEqual(2_000_000)
    expect(Number(manifest["calibrationStates"])).toBeGreaterThanOrEqual(50_000)
    expect(Number(manifest["hardNegativeStatesTotal"])).toBeGreaterThanOrEqual(300_000)
    expect(manifest["nanInfLogitCount"]).toBe(0)
    expect(manifest["untrustedSpecialLeakCount"]).toBe(0)
    expect(manifest["tb41ConfirmReads"]).toBe(0)
    expect(manifest["tb41VaultReads"]).toBe(0)
    const exp = manifest["exposureLedger"] as Record<string, unknown>
    expect(exp["suitesIndexed"]).toBe(10)
    expect(exp["leakedDocuments"]).toBe(0)
    expect(String(exp["receiptSha256"])).toHaveLength(64)
  })
})
