import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { OpenAgentsStoredAuth } from "../src/auth/openagentsAuth.ts"
import {
  createPsionicCloudHarnessAdapter,
  resolvePsionicCloudModelId
} from "../src/chat/harnesses/psionicCloudHarness.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  OPENAGENTS_NEON_MODEL_ID,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { computeUsageCostUsd, resolveModelPricing } from "../src/telemetry/costLedger.ts"
import { formatSubagentModelBadge } from "../src/tui/layout.ts"
import type { SessionDelegationDispatchRequest } from "../src/capabilities/delegates.types.ts"
import { makeAgentId } from "../src/contracts/ids.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const TEST_AUTH: OpenAgentsStoredAuth = {
  origin: "https://openagents.com",
  accountId: "acct_test_1",
  email: "chris@openagents.com",
  label: "Chris",
  accessToken: "oa_at_test_token",
  authKind: "workos"
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Phase 2 (#14821): Psionic Cloud Neon Subagent Harness & USD Credits", () => {
  it("prices google/gemini-4-neon, google/gemini-4-carbon, and google/gemini-helium at Google GA Standard rates in costLedger", () => {
    const neonRates = resolveModelPricing("google/gemini-4-neon", "openagents")
    expect(neonRates.inputPerMillionUsd).toBe(3.0)
    expect(neonRates.cachedInputPerMillionUsd).toBe(0.15)
    expect(neonRates.outputPerMillionUsd).toBe(15.0)

    const carbonRates = resolveModelPricing("google/gemini-4-carbon", "openagents")
    expect(carbonRates.inputPerMillionUsd).toBe(4.0)
    expect(carbonRates.cachedInputPerMillionUsd).toBe(0.2)
    expect(carbonRates.outputPerMillionUsd).toBe(20.0)

    const heliumRates = resolveModelPricing("google/gemini-helium", "openagents")
    expect(heliumRates.inputPerMillionUsd).toBe(1.5)
    expect(heliumRates.cachedInputPerMillionUsd).toBe(0.075)
    expect(heliumRates.outputPerMillionUsd).toBe(7.5)

    const usd = computeUsageCostUsd({
      inputTokens: 100_000,
      cachedInputTokens: 40_000,
      outputTokens: 10_000,
      rates: neonRates
    })
    // 60k * 3.00/1M + 40k * 0.15/1M + 10k * 15.00/1M = 0.18 + 0.006 + 0.15 = 0.336
    expect(usd).toBeCloseTo(0.336, 6)
  })

  it("resolves neon/carbon aliases and probes OpenAgents USD balance with 60s caching & $0/401 gating", async () => {
    expect(resolvePsionicCloudModelId("neon")).toBe(OPENAGENTS_NEON_MODEL_ID)
    expect(resolvePsionicCloudModelId("carbon")).toBe(OPENAGENTS_CARBON_MODEL_ID)
    expect(resolvePsionicCloudModelId(undefined)).toBe(OPENAGENTS_NEON_MODEL_ID)

    let currentAuth: OpenAgentsStoredAuth | undefined = undefined
    let balanceMicros = 12_500_000 // $12.50
    let meStatus = 200
    let meCalls = 0
    let clock = 1_000

    const adapter = createPsionicCloudHarnessAdapter({
      getCloudAuth: () => currentAuth,
      getMode: () => "auto",
      getParentReasoningEffort: () => "medium",
      getDefaultSubagentEffort: () => undefined,
      getActiveDispatchRequest: () => undefined,
      nowMs: () => clock,
      fetchImpl: (async () => {
        meCalls += 1
        return new Response(
          JSON.stringify({ authenticated: meStatus === 200, usd_credits_micros: balanceMicros }),
          { status: meStatus, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch
    })

    // Unauthenticated -> not ready
    const noAuth = await Effect.runPromise(adapter.probeAvailability())
    expect(noAuth.ready).toBe(false)
    expect(noAuth.unavailableReason).toMatch(/\/login/i)

    // Authenticated with $12.50 credits -> ready & cached for 60s
    currentAuth = TEST_AUTH
    const okAvail = await Effect.runPromise(adapter.probeAvailability())
    expect(okAvail.ready).toBe(true)
    expect(okAvail.creditsRemainingUsd).toBeCloseTo(12.5, 4)
    expect(okAvail.statusSummary).toContain("$12.50")
    expect(meCalls).toBe(1)

    clock += 10_000
    await Effect.runPromise(adapter.probeAvailability())
    expect(meCalls).toBe(1)

    // Expired cache + $0.00 balance -> not ready with USD billing link (never sats/Bitcoin)
    clock += 70_000
    balanceMicros = 0
    const zeroAvail = await Effect.runPromise(adapter.probeAvailability())
    expect(zeroAvail.ready).toBe(false)
    expect(zeroAvail.creditsRemainingUsd).toBe(0)
    expect(zeroAvail.unavailableReason).toContain("$0.00")
    expect(zeroAvail.unavailableReason).not.toMatch(/sats|bitcoin|lightning/i)

    // 401 -> auth expired
    clock += 70_000
    meStatus = 401
    const expiredAvail = await Effect.runPromise(adapter.probeAvailability())
    expect(expiredAvail.ready).toBe(false)
    expect(expiredAvail.unavailableReason).toMatch(/expired/i)
  })

  it("meters live USD spend, bypasses localEndpoint slot serialization, enforces per-subagent spend cap, and rewrites HTTP 402", async () => {
    let activeReq: SessionDelegationDispatchRequest | undefined
    let capturedEndpoint: ChatEndpoint | undefined
    let nextStreamMode: "normal" | "cap" | "402" = "normal"

    const adapter = createPsionicCloudHarnessAdapter({
      getCloudAuth: () => TEST_AUTH,
      getMode: () => "auto",
      getParentReasoningEffort: () => "high",
      getDefaultSubagentEffort: () => undefined,
      getActiveDispatchRequest: () => activeReq
    })

    const makeReq = (): SessionDelegationDispatchRequest => ({
      subagentId: makeAgentId("subagent-cloud-1"),
      subagentType: "general",
      description: "Implement module",
      prompt: "Build the feature",
      cwd: process.cwd(),
      permissionMode: "bypassPermissions",
      maxTurns: 10,
      createLocalChildSession: () => {
        throw new Error("should use cloud factory")
      },
      createCloudChildSession: ({ endpoint }) => {
        capturedEndpoint = endpoint
        return {
          streamTurn: (_prompt, opts) => {
            if (nextStreamMode === "402") {
              return Stream.fail({ message: "Provider HTTP 402: insufficient_credits" })
            }
            if (nextStreamMode === "cap") {
              return Stream.fromIterable([
                {
                  _tag: "Done",
                  text: "round 1",
                  reasoning: "",
                  usage: { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 100_000 }
                } as never
              ]).pipe(
                Stream.concat(
                  Stream.suspend(() =>
                    opts?.signal?.aborted
                      ? Stream.fail({ message: "Aborted" })
                      : Stream.empty
                  )
                )
              )
            }
            return Stream.fromIterable([
              { _tag: "Delta", text: "Solved on Psionic Neon." } as never,
              {
                _tag: "Done",
                text: "Solved on Psionic Neon.",
                reasoning: "",
                usage: { inputTokens: 50_000, cachedInputTokens: 10_000, outputTokens: 5_000 }
              } as never
            ])
          }
        }
      }
    })

    // Normal metered run
    activeReq = makeReq()
    const handle = await Effect.runPromise(
      adapter.createSession({
        subagentId: activeReq.subagentId,
        subagentType: "general",
        description: activeReq.description,
        prompt: activeReq.prompt,
        target: { harness: "psionic-cloud", model: "neon", effort: "high" },
        cwd: activeReq.cwd,
        permissionMode: "bypassPermissions",
        maxTurns: 10,
        maxSpendUsd: 1.5
      })
    )
    expect(handle.resolvedHarness).toBe("psionic-cloud")
    expect(handle.resolvedModel).toBe(OPENAGENTS_NEON_MODEL_ID)
    expect(handle.billingSource).toBe("openagents-credits")
    // Crucial: localEndpoint MUST be undefined so LocalEndpointSlotGate does not serialize cloud Neon!
    expect(handle.localEndpoint).toBeUndefined()
    expect(capturedEndpoint?.baseUrl).toBe("https://openagents.com/api/v1")

    await Effect.runPromise(Stream.runDrain(handle.session.streamTurn("go")))
    // 40k * 3.0/1M + 10k * 0.15/1M + 5k * 15.0/1M = 0.12 + 0.0015 + 0.075 = 0.1965
    expect(handle.getEstimatedUsd?.()).toBeCloseTo(0.1965, 5)

    // Spend cap exceeded -> aborts cleanly with clear cap message
    nextStreamMode = "cap"
    activeReq = makeReq()
    const capHandle = await Effect.runPromise(
      adapter.createSession({
        subagentId: makeAgentId("subagent-cloud-cap"),
        subagentType: "general",
        description: "Expensive task",
        prompt: "Do heavy work",
        target: { harness: "psionic-cloud", model: "neon" },
        cwd: process.cwd(),
        permissionMode: "bypassPermissions",
        maxTurns: 10,
        maxSpendUsd: 0.5
      })
    )
    const capExit = await Effect.runPromise(
      Effect.result(Stream.runDrain(capHandle.session.streamTurn("go")))
    )
    expect(capExit._tag).toBe("Failure")
    if (capExit._tag === "Failure") {
      expect(capExit.failure.message).toMatch(/USD credit cap/i)
    }

    // HTTP 402 -> actionable OpenAgents USD credits error
    nextStreamMode = "402"
    activeReq = makeReq()
    const errHandle = await Effect.runPromise(
      adapter.createSession({
        subagentId: makeAgentId("subagent-cloud-402"),
        subagentType: "general",
        description: "Out of credits",
        prompt: "Run",
        target: { harness: "psionic-cloud", model: "neon" },
        cwd: process.cwd(),
        permissionMode: "bypassPermissions",
        maxTurns: 10
      })
    )
    const errExit = await Effect.runPromise(
      Effect.result(Stream.runDrain(errHandle.session.streamTurn("go")))
    )
    expect(errExit._tag).toBe("Failure")
    if (errExit._tag === "Failure") {
      expect(errExit.failure.message).toContain("HTTP 402")
      expect(errExit.failure.message).toContain("https://openagents.com/settings/billing")
    }
  })

  it("formats TUI harness + USD spend badges cleanly and registers psionic-cloud on ChatSession in v0.3", async () => {
    expect(
      formatSubagentModelBadge("google/gemini-4-neon", "high", {
        harness: "psionic-cloud",
        estimatedUsd: 0.042
      })
    ).toBe("Ψ Gemini 4 Neon (high) · $0.04")

    expect(
      formatSubagentModelBadge("gemini-4-neon", "high", {
        harness: "antigravity-acp"
      })
    ).toBe("Antigravity · Gemini 4 Neon (high)")

    const cwd = makeTempDir("psionic-p2-cwd-")
    const homeDir = makeTempDir("psionic-p2-home-")
    const session = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "auto",
      TEST_AUTH,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true }
    )
    const host = session.getDelegationHost()!
    const avail = await Effect.runPromise(host.refreshAvailabilities())
    expect(avail.some((a) => a.harness === "psionic-cloud")).toBe(true)
  })
})
