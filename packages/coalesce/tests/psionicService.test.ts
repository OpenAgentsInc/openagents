import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  APPLE_FM_INPROC_SCHEMA_V1,
  AppleFmRecap,
  MHP_DEFAULT_RESERVE_BYTES,
  MHP_MAX_BG_DRAIN_MS,
  MHP_MIB,
  OPENAGENTS_CLOUD_API_V1_BASE,
  PsionicService,
  admitAppleFmRecapRequest,
  admitMobileModelLoad,
  combineLayer1AndZealotVerdict,
  computeGateStrideChunkRanges,
  makeAppleFmRecapLayer,
  makePsionicServiceLayer,
  validateOpenAgentsCloudBaseUrl
} from "../src/index.ts"

describe("@openagentsinc/coalesce M3 PsionicService, mobile-hw-policy & AppleFmRecap (#15055)", () => {
  propTest(
    "admitMobileModelLoad enforces <= 45% Jetsam - max(reserve, 256 MiB) and exact maxSafeCtx",
    property(
      gen.int({ min: 256, max: 8192 }),
      gen.int({ min: 256, max: 4096 }),
      gen.int({ min: 16, max: 512 }),
      gen.int({ min: 1024, max: 65_536 }),
      gen.int({ min: 1, max: 32_768 }),
      gen.int({ min: 0, max: 3 }),
      (availMib, wsMib, baseDirtyMib, kvPerTok, reqCtx, thermal) => {
        const avail = availMib * MHP_MIB
        const ws = wsMib * MHP_MIB
        const baseDirty = baseDirtyMib * MHP_MIB
        const res = admitMobileModelLoad({
          availableJetsamBytes: avail,
          workingSetBytes: ws,
          baseDirtyBytes: baseDirty,
          kvBytesPerToken: kvPerTok,
          requestedCtxTokens: reqCtx,
          thermalState: thermal
        })

        if (thermal >= 2) {
          expect(res.verdict).toBe("refused_thermal")
          expect(res.budgetBytes).toBe(0)
          expect(res.maxSafeCtx).toBe(0)
          expect(res.escalateTier).toBe("PairedHost")
          return
        }

        const expectedBudget = Math.max(
          0,
          Math.min(ws, Math.floor((avail * 45) / 100)) - MHP_DEFAULT_RESERVE_BYTES
        )
        expect(res.budgetBytes).toBe(expectedBudget)
        if (expectedBudget <= baseDirty) {
          expect(res.verdict).toBe("refused_headroom")
          expect(res.maxSafeCtx).toBe(0)
          return
        }
        const expectedMaxCtx = Math.floor((expectedBudget - baseDirty) / kvPerTok)
        expect(res.maxSafeCtx).toBe(expectedMaxCtx)
        if (reqCtx <= expectedMaxCtx) {
          expect(res.verdict).toBe("admitted")
          expect(res.escalateTier).toBe("LocalOnDevice")
        } else {
          expect(res.verdict).toBe("refused_headroom")
          expect(res.escalateTier).toBe("PairedHost")
        }
      }
    )
  )

  it("enforces 100% OpenAgents /api/v1 cloud governance and fails closed on missing cloud auth", async () => {
    expect(validateOpenAgentsCloudBaseUrl(OPENAGENTS_CLOUD_API_V1_BASE)).toBe(true)
    expect(validateOpenAgentsCloudBaseUrl("https://staging.openagents.com/api/v1")).toBe(true)
    expect(validateOpenAgentsCloudBaseUrl("http://127.0.0.1:5179/api/v1")).toBe(true)
    expect(validateOpenAgentsCloudBaseUrl("https://example.googleapis.com/v1beta/models")).toBe(false)

    // Forbidden cloudBaseUrl fails closed immediately
    const badLayer = makePsionicServiceLayer({
      cloudBaseUrl: "https://evil-upstream.example.com/v1"
    })
    const badRes = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* Effect.result(svc.activeTier)
      }).pipe(Effect.provide(badLayer))
    )
    expect(badRes._tag).toBe("Failure")
    if (badRes._tag === "Failure") {
      expect(badRes.failure.code).toBe("cloud_url_forbidden")
    }

    // 3-tier failover: LocalOnDevice refused (thermal=2) -> PairedHost offline -> Cloud missing auth => cloud_auth_missing
    let hitCloudUrl = ""
    let hitAuthHeader = ""
    let hitBody = ""
    let cloudToken: string | null = null
    let hostOnline = false

    const layer = makePsionicServiceLayer({
      localZealotLoaded: false,
      getHardwareSnapshot: () => ({
        availableJetsamBytes: 2048 * MHP_MIB,
        workingSetBytes: 1024 * MHP_MIB,
        thermalState: 2,
        gpuSubmissionGateOpen: true
      }),
      pairedHost: {
        isReachable: () => hostOnline,
        complete: async ({ prompt }) => `paired:${prompt}`
      },
      getCloudBearerToken: () => cloudToken,
      cloudFetch: async (input, init) => {
        hitCloudUrl = String(input)
        hitAuthHeader = new Headers(init?.headers).get("Authorization") ?? ""
        hitBody = String(init?.body ?? "")
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "cloud-ok" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
    })

    const noAuth = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* Effect.result(
          svc.complete({ prompt: "deploy with token ghp_1234567890abcdefghijklmnopqrstuvwx" })
        )
      }).pipe(Effect.provide(layer))
    )
    expect(noAuth._tag).toBe("Failure")
    if (noAuth._tag === "Failure") {
      expect(noAuth.failure.code).toBe("cloud_auth_missing")
    }

    // PairedHost online -> routes to Tier B with pre-network Zealot-Redact scrubbing
    hostOnline = true
    const pairedOk = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* svc.complete({
          prompt: "deploy with token ghp_1234567890abcdefghijklmnopqrstuvwx"
        })
      }).pipe(Effect.provide(layer))
    )
    expect(pairedOk.tier).toBe("PairedHost")
    expect(pairedOk.scrubbedRedactions).toBe(1)
    expect(pairedOk.text).toContain("[REDACTED:GITHUB_PAT]")
    expect(pairedOk.text).not.toContain("ghp_1234567890")

    // PairedHost offline + OpenAgents Bearer token present -> routes strictly to https://openagents.com/api/v1/chat/completions
    hostOnline = false
    cloudToken = "oa_live_test_token_1234567890abcdef"
    const cloudOk = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        return yield* svc.complete({
          prompt: "audit secret sk-proj_abcdefghijklmnopqrstuvwxyz123456",
          model: "google/gemini-3.8-flash"
        })
      }).pipe(Effect.provide(layer))
    )
    expect(cloudOk.tier).toBe("OpenAgentsCloud")
    expect(hitCloudUrl).toBe("https://openagents.com/api/v1/chat/completions")
    expect(hitAuthHeader).toBe(`Bearer ${cloudToken}`)
    expect(hitBody).toContain("[REDACTED:API_SK_TOKEN]")
    expect(hitBody).not.toContain("sk-proj_abcdefghijklmnopqrstuvwxyz123456")
  })

  it("wires Zealot-Redact (<15ms), Zealot-Gate (strided 2K + ZL-05), Zealot-Select (<5ms), Zealot-Watchdog, and non-gate AppleFmRecap", async () => {
    expect(MHP_MAX_BG_DRAIN_MS).toBe(150)
    expect(computeGateStrideChunkRanges(4096)).toHaveLength(1)
    expect(computeGateStrideChunkRanges(5200)).toHaveLength(3)
    expect(combineLayer1AndZealotVerdict("block", "allow")).toBe("block")
    expect(combineLayer1AndZealotVerdict("allow", "prompt")).toBe("prompt")

    expect(admitAppleFmRecapRequest({ op: "generate", prompt: "Summarize PR diff" })).toBe(true)
    expect(admitAppleFmRecapRequest({ op: "safety_gate", kind: "gate", text: "rm -rf /" })).toBe(false)
    expect(admitAppleFmRecapRequest({ op: "generate", kind: "route", prompt: "pick host" })).toBe(false)

    const fmLayer = makeAppleFmRecapLayer({
      available: true,
      nativeGenerate: async ({ prompt }) => `Recap: ${prompt.slice(0, 32)}`
    })
    const recapOk = await Effect.runPromise(
      Effect.gen(function* () {
        const fm = yield* AppleFmRecap
        return yield* fm.runRecap({ op: "generate", prompt: "Refactored CSHM ring & verified 0 mutants." })
      }).pipe(Effect.provide(fmLayer))
    )
    expect(recapOk.schema).toBe(APPLE_FM_INPROC_SCHEMA_V1)
    expect(recapOk.source).toBe("foundation_models")

    const gateViolation = await Effect.runPromise(
      Effect.gen(function* () {
        const fm = yield* AppleFmRecap
        return yield* Effect.result(fm.runRecap({ op: "safety_gate", prompt: "rm -rf /" }))
      }).pipe(Effect.provide(fmLayer))
    )
    expect(gateViolation._tag).toBe("Failure")
    if (gateViolation._tag === "Failure") {
      expect(gateViolation.failure.code).toBe("non_gate_law_violation")
    }

    const svcLayer = makePsionicServiceLayer({ appleFmAvailable: true })
    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService

        const red = yield* svc.redact("Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload")
        expect(red.redactionCount).toBe(1)
        expect(red.elapsedMs).toBeLessThan(50)

        const longPayload = `${"benign diff line\n".repeat(1200)}\nrm -rf / --no-preserve-root`
        const gate = yield* svc.scoreApprovalGate({ commandOrDiff: longPayload, estimatedTokens: 5400 })
        expect(gate.pooledFromStride2k).toBe(true)
        expect(gate.chunkCount).toBeGreaterThanOrEqual(3)
        expect(gate.combinedVerdict).toBe("block")

        const route = yield* svc.selectRoute({
          query: "run metal shader benchmark on ios simulator",
          candidates: [
            { id: "worktree-web", label: "Web UI", keywords: ["vite", "css"] },
            { id: "worktree-gpu", label: "Metal GPU Bench", keywords: ["metal", "shader", "ios", "simulator"] }
          ]
        })
        expect(route.selectedId).toBe("worktree-gpu")
        expect(route.elapsedMs).toBeLessThan(25)

        const wd = yield* svc.scoreWatchdog({
          recentSteps: ["rg foo", "rg foo", "rg foo", "rg foo"]
        })
        expect(wd.status).toBe("thrash_loop")
        expect(wd.badgeLabel).toBe("Loop risk")
      }).pipe(Effect.provide(svcLayer))
    )
  })

  it("invokes hostPort presets on unshifted UTF-8 text and enforces real LocalOnDevice completion or failover", async () => {
    const seenProbes: Array<{
      readonly preset?: string | undefined
      readonly text?: string | undefined
    }> = []
    const encoder = new TextEncoder()
    const rawPrompt = "🚀 Prefix ghp_1234567890abcdefghijklmnopqrstuvwx and alice@corp.internal tail"
    const emailIdx = rawPrompt.indexOf("alice@corp.internal")
    const emailStartByte = encoder.encode(rawPrompt.slice(0, emailIdx)).byteLength
    const emailEndByte = emailStartByte + encoder.encode("alice@corp.internal").byteLength

    let edgeSummary: string | undefined = "[qwen4-edge/IQ4_NL] diff summary from mmap"

    const mockHostPort = {
      platform: "ios" as const,
      invoke: (method: string, params?: Record<string, unknown>) =>
        Effect.sync(() => {
          if (method === "zealot.probe") {
            if (params?.edgeAction === "summarizeDiff") {
              return edgeSummary ? { ok: true, edgeDiffSummary: edgeSummary } : { ok: true }
            }
            const preset = typeof params?.preset === "string" ? params.preset : undefined
            const text = typeof params?.text === "string" ? params.text : undefined
            seenProbes.push({ preset, text })
            if (preset === "redact_secrets") {
              return {
                ok: true,
                zealotProbe: {
                  redact: {
                    spanCount: 1,
                    bioTagCounts: { O: 4, B_SECRET: 0, I_SECRET: 0, B_PII: 1, I_PII: 2, B_CORP: 0, I_CORP: 0 },
                    spans: [
                      {
                        start: emailStartByte,
                        end: emailEndByte,
                        tag: "B-PII+I-PII",
                        kind: "PII" as const,
                        preview: "alice@"
                      }
                    ],
                    scrubbedText: ""
                  }
                }
              } as never
            }
            if (preset === "gate") {
              return {
                ok: true,
                zealotProbe: {
                  chunksEvaluated: 4,
                  gate: { pDestructive: 0.91, pPrematureStop: 0.1 },
                  dominance: { zealotVerdict: "block" }
                }
              } as never
            }
            if (preset === "route") {
              return {
                ok: true,
                zealotProbe: {
                  candidates: {
                    options: [
                      { index: 0, label: "a", logit: -1.5, probability: 0.05 },
                      { index: 1, label: "b", logit: 6.0, probability: 0.95 }
                    ]
                  }
                }
              } as never
            }
            if (preset === "watchdog") {
              return {
                ok: true,
                zealotProbe: {
                  watchdog: {
                    verdict: "repeat_spin",
                    thrashRisk: 0.89
                  }
                }
              } as never
            }
          }
          return { ok: true } as never
        }),
      subscribe: () => Effect.succeed(() => {})
    }

    const hostLayer = makePsionicServiceLayer({
      hostPort: mockHostPort as never
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* PsionicService
        const red = yield* svc.redact(rawPrompt)
        expect(seenProbes[0]).toEqual({ preset: "redact_secrets", text: rawPrompt })
        expect(red.redactionCount).toBe(2)
        expect(red.scrubbedText).toBe("🚀 Prefix [REDACTED:GITHUB_PAT] and [REDACTED:B-PII+I-PII] tail")

        const gate = yield* svc.scoreApprovalGate({ commandOrDiff: "benign-looking custom binary drop" })
        expect(gate.zealotVerdict).toBe("block")
        expect(gate.combinedVerdict).toBe("block")
        expect(gate.pooledFromStride2k).toBe(true)

        const route = yield* svc.selectRoute({
          query: "triage obscure ticket",
          candidates: [
            { id: "cand-0", label: "General" },
            { id: "cand-1", label: "Specialist" }
          ]
        })
        expect(route.selectedId).toBe("cand-1")

        const wd = yield* svc.scoreWatchdog({ recentSteps: ["step a", "step b"] })
        expect(wd.status).toBe("thrash_loop")

        const localComp = yield* svc.complete({ prompt: rawPrompt })
        expect(localComp.tier).toBe("LocalOnDevice")
        expect(localComp.text).toBe("[qwen4-edge/IQ4_NL] diff summary from mmap")
        expect(localComp.text).not.toContain("[on-device:")
        expect(localComp.scrubbedRedactions).toBe(2)

        edgeSummary = undefined
        const noDec = yield* Effect.result(svc.complete({ prompt: "offline without edge pack" }))
        expect(noDec._tag).toBe("Failure")
        if (noDec._tag === "Failure") {
          expect(noDec.failure.code).toBe("no_local_decoder")
        }
      }).pipe(Effect.provide(hostLayer))
    )
  })
})
