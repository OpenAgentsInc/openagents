import http from "node:http"
import type { AddressInfo } from "node:net"
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { afterEach, describe, expect, it } from "vitest"
import { DEFAULT_DECISION_GATE_SETTINGS } from "../src/chat/decisionGate.ts"
import {
  auditDiffLinesWithFlagSec,
  compressOutputWithMetaAttn,
  queryMountedZealotCartridges,
  rankEvidenceWithZealotCartridge,
  routeWithZealotCartridge
} from "../src/systemone/cartridges.ts"
import { profileTaskDecision } from "../src/systemone/router.ts"

const servers: Array<http.Server> = []

async function startMockDaemon(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<DecisionEndpoint> {
  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      handler(req, Buffer.concat(chunks).toString("utf8"), res)
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    model: "openagents/zealot-gate-96m-q8-v1",
    source: "local"
  }
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!
    await new Promise<void>((resolve) => s.close(() => resolve()))
  }
})

describe("System One ZCT1 v2 Zealot cartridges", () => {
  it("lists mounted cartridges and routes complexity with oa.zealot.route.v2", async () => {
    const ep = await startMockDaemon((req, body, res) => {
      res.setHeader("Content-Type", "application/json")
      if (req.method === "GET" && req.url === "/v1/cartridges") {
        res.end(
          JSON.stringify({
            ok: true,
            base_trunk_loaded: true,
            base_trunk_path: "/Users/test/.openagents/models/zealot-base-96m-v1/zealot-base-96m-q8-v1.zq8",
            cartridge_count: 5,
            cartridges: [
              {
                id: "oa.zealot.route.v2",
                head_topo: "cls_3class",
                head_rows: 3,
                n_lora_slices: 22,
                lora_rank: 16,
                t_cal: 1.0,
                bytes: 1750264,
                sha256: "3e711b3e347a4b7961cc7f693c799477d2571dcff2f4f41a658e4a776d05a5e1"
              }
            ]
          })
        )
        return
      }
      if (req.method === "POST" && req.url === "/v1/zealot/cartridge") {
        const parsed = JSON.parse(body) as { cartridge: string; text?: string; superpose?: boolean }
        expect(parsed.cartridge).toBe("route")
        const isDeep = (parsed.text ?? "").includes("Raft")
        res.end(
          JSON.stringify({
            ok: true,
            cartridge: "oa.zealot.route.v2",
            head_topo: "cls_3class",
            trunk: "zealot-base-96m-q8-v1",
            superposed_count: parsed.superpose ? 4 : 1,
            tokens: 24,
            latency_ms: 8.4,
            label: isDeep ? "DEEP_FRONTIER" : "FAST_LOCAL",
            class_index: isDeep ? 2 : 0,
            confidence: 0.9994,
            probabilities: isDeep
              ? { FAST_LOCAL: 0.0002, MEDIUM_EDIT: 0.0004, DEEP_FRONTIER: 0.9994 }
              : { FAST_LOCAL: 0.9994, MEDIUM_EDIT: 0.0004, DEEP_FRONTIER: 0.0002 },
            logits: isDeep ? [-15.2, -14.8, -5.3] : [-6.9, -15.4, -16.0]
          })
        )
        return
      }
      if (req.method === "POST" && req.url === "/v1/systemone") {
        res.end(
          JSON.stringify({
            model: "openagents/zealot-gate-96m-q8-v1",
            latency_ms: 5.1,
            answers: {
              complexity: { type: "choice", choice: "routine", confidence: 0.6, probabilities: { routine: 0.6 } },
              domain: { type: "choice", choice: "coding", confidence: 0.9, probabilities: { coding: 0.9 } },
              sensitivity: { type: "choice", choice: "internal", confidence: 0.9, probabilities: { internal: 0.9 } },
              contains_secrets: { type: "noul", noul: 0.02 }
            }
          })
        )
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ ok: false }))
    })

    const mounted = await Effect.runPromise(queryMountedZealotCartridges(ep))
    expect(Option.isSome(mounted)).toBe(true)
    expect(Option.getOrThrow(mounted).cartridge_count).toBe(5)

    const routed = await Effect.runPromise(
      routeWithZealotCartridge(ep, "Design distributed Raft log compaction", { superpose: true })
    )
    expect(Option.isSome(routed)).toBe(true)
    expect(Option.getOrThrow(routed).label).toBe("DEEP_FRONTIER")
    expect(Option.getOrThrow(routed).superposedCount).toBe(4)

    const profile = await Effect.runPromise(
      profileTaskDecision(
        ep,
        { userPrompt: "Design distributed Raft log compaction across 12 services" },
        DEFAULT_DECISION_GATE_SETTINGS
      )
    )
    expect(profile.complexity).toBe("architecture_or_debug")
    expect(profile.fallback).toBe(false)
  })

  it("compresses noisy test logs with oa.zealot.meta-attn.v2 while keeping failures verbatim", async () => {
    const ep = await startMockDaemon((req, _body, res) => {
      res.setHeader("Content-Type", "application/json")
      if (req.method === "POST" && req.url === "/v1/zealot/cartridge") {
        res.end(
          JSON.stringify({
            ok: true,
            cartridge: "oa.zealot.meta-attn.v2",
            head_topo: "line_4class",
            trunk: "zealot-base-96m-q8-v1",
            superposed_count: 1,
            tokens: 96,
            latency_ms: 19.2,
            lines: [
              { index: 0, label: "OMIT", class_index: 0, confidence: 0.99, probabilities: { OMIT: 0.99 } },
              { index: 1, label: "OMIT", class_index: 0, confidence: 0.99, probabilities: { OMIT: 0.99 } },
              { index: 2, label: "KEEP_HEADER", class_index: 2, confidence: 0.92, probabilities: { KEEP_HEADER: 0.92 } },
              { index: 3, label: "VERBATIM", class_index: 3, confidence: 0.97, probabilities: { VERBATIM: 0.97 } },
              { index: 4, label: "VERBATIM", class_index: 3, confidence: 0.99, probabilities: { VERBATIM: 0.99 } }
            ],
            flagged_count: 3
          })
        )
        return
      }
      res.statusCode = 404
      res.end("{}")
    })

    const logText = [
      "✓ src/a.test.ts (12 tests) 14ms",
      "✓ src/b.test.ts (8 tests) 9ms",
      "× DecisionGate > preserves parity",
      "→ AssertionError: expected allow to equal block",
      "    at src/systemone/decisionGate.test.ts:148:24"
    ].join("\n")

    const compressed = await Effect.runPromise(
      compressOutputWithMetaAttn(ep, {
        query: "Find why decisionGate tests failed",
        text: logText
      })
    )
    expect(compressed.usedCartridge).toBe(true)
    expect(compressed.omittedLines).toBe(2)
    expect(compressed.keptLines).toBe(3)
    expect(compressed.compressedText).toContain("× DecisionGate > preserves parity")
    expect(compressed.compressedText).toContain("AssertionError: expected allow to equal block")
    expect(compressed.compressedText).not.toContain("src/a.test.ts")
  })

  it("ranks candidate evidence files and filters flag-sec findings cleanly", async () => {
    const ep = await startMockDaemon((_req, body, res) => {
      res.setHeader("Content-Type", "application/json")
      const parsed = JSON.parse(body) as { cartridge: string }
      if (parsed.cartridge === "evidence") {
        res.end(
          JSON.stringify({
            ok: true,
            cartridge: "oa.zealot.evidence.v2",
            head_topo: "cand_binary",
            trunk: "zealot-base-96m-q8-v1",
            superposed_count: 1,
            tokens: 80,
            latency_ms: 14.5,
            scores: [
              { index: 0, score: 0.12, logit: -2.0 },
              { index: 1, score: 0.89, logit: 2.1 }
            ],
            ranked_indices: [1, 0]
          })
        )
        return
      }
      res.end(
        JSON.stringify({
          ok: true,
          cartridge: "oa.zealot.flag-sec.v2",
          head_topo: "line_7class",
          trunk: "zealot-base-96m-q8-v1",
          superposed_count: 1,
          tokens: 40,
          latency_ms: 11.1,
          lines: [
            { index: 0, label: "CLEAN", class_index: 0, confidence: 0.99, probabilities: { CLEAN: 0.99 } },
            { index: 1, label: "SQLI", class_index: 1, confidence: 0.88, probabilities: { SQLI: 0.88 } }
          ],
          flagged_count: 1
        })
      )
    })

    const rankedOpt = await Effect.runPromise(
      rankEvidenceWithZealotCartridge(
        ep,
        "Fix TPU hunter hold on exit",
        [
          { path: "README.md", summary: "Project overview" },
          { path: "hunter.ts", summary: "export function buildStartupScript shutdown -h now" }
        ],
        (f) => `${f.path}: ${f.summary}`
      )
    )
    expect(Option.isSome(rankedOpt)).toBe(true)
    const ranked = Option.getOrThrow(rankedOpt)
    expect(ranked[0]?.item.path).toBe("hunter.ts")
    expect(ranked[0]?.score).toBeCloseTo(0.89, 2)

    const findingsOpt = await Effect.runPromise(
      auditDiffLinesWithFlagSec(ep, [
        "import { db } from './db'",
        "return db.query('SELECT * FROM users WHERE id = ' + id)"
      ])
    )
    expect(Option.isSome(findingsOpt)).toBe(true)
    expect(Option.getOrThrow(findingsOpt)).toHaveLength(1)
    expect(Option.getOrThrow(findingsOpt)[0]?.label).toBe("SQLI")
  })
})
