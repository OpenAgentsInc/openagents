import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { promisify } from "node:util"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import {
  resolveRsiConfidentialityModelPolicy,
  summarizeRsiUsageSteps
} from "@openagentsinc/shared/rsi-service.ts"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import { ActionInvokeService } from "../ActionInvokeService.ts"
import { Auth, signNativeAccessToken } from "../Auth.ts"
import { BehavioralSurgeryMarketplaceService } from "../BehavioralSurgeryMarketplaceService.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { DesktopHostHub } from "../DesktopHostHub.ts"
import { MeshService } from "../MeshService.ts"
import { StatusTelemetryService, StatusTelemetryServiceLive } from "../StatusTelemetryService.ts"
import { SwarmXpRewardsService } from "../SwarmXpRewardsService.ts"
import { makeInferenceRoutes } from "../routes/inferenceRoutes.ts"
import {
  admitModeS2SplitTopology,
  admitRsiIdleEval,
  admitSignedCacheAffinity,
  buildFleetBackendsFromEnv,
  computePrefixAffinityKey,
  deriveTenantCacheSalt,
  fleetNodeAdmitsRequest,
  fleetPlaneAdmitsV2,
  nextAsiaSupervisorMode,
  OaFleetRouter,
  parseFleetModelSelector,
  parsePsionicHealthPayload,
  planModeS2SplitRoute,
  PYLON_PROD_DENSE_SPLIT,
  PYLON_PROD_MASK_DENSE_SPLIT,
  PYLON_PROD_MASK_REMOTE_WHOLE,
  PYLON_PROD_MASK_SPARSE_EXPERT,
  PYLON_PROD_SPARSE_EXPERT,
  shouldAsiaSpillover,
  shouldTpuOverflowToSwarm,
  swarmPeerAdmitsTurn,
  type FleetBackendTier,
  type FleetRequestPriority
} from "./oaFleetRouter.ts"
import { createPooledUpstreamClient, resetSharedUpstreamClientForTests } from "./upstreamPool.ts"

const execFileAsync = promisify(execFile)
const SECRET = "test-fleet-router-v2-session-secret-0123456789"
const CANONICAL_MERKLE_ROOT =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"

const makeWorkOsBearer = (accountId = "wos_user_FLEET") =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      kind: "person",
      label: "Fleet Tester",
      email: `${accountId}@openagents.com`
    },
    SECRET
  )}`

interface MockNodeController {
  readonly id: string
  readonly port: number
  readonly url: string
  statusCode: number
  activeSlots: number
  maxSlots: number
  queueDepth: number
  wakingFromBackfill: boolean
  asiaServeReady: boolean
  requestsHandled: number
  pathCounts: Map<string, number>
  lastCacheSalt: string
  readonly close: () => Promise<void>
}

const activeTestServers: Array<http.Server> = []

const startMockPsionicNode = async (opts: {
  readonly id: string
  readonly port: number
  readonly maxSlots: number
}): Promise<MockNodeController> => {
  const pathCounts = new Map<string, number>()
  const ctrl: MockNodeController = {
    id: opts.id,
    port: opts.port,
    url: `http://127.0.0.1:${opts.port}`,
    statusCode: 200,
    activeSlots: 0,
    maxSlots: opts.maxSlots,
    queueDepth: 0,
    wakingFromBackfill: false,
    asiaServeReady: true,
    requestsHandled: 0,
    pathCounts,
    lastCacheSalt: "",
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }

  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/"
    if (reqUrl === "/health") {
      res.writeHead(ctrl.statusCode === 200 ? 200 : ctrl.statusCode, {
        "content-type": "application/json"
      })
      res.end(
        JSON.stringify({
          status: ctrl.statusCode === 200 ? "ok" : "error",
          backend: ctrl.id,
          active_slots: ctrl.activeSlots,
          max_slots: ctrl.maxSlots,
          queue_depth: ctrl.queueDepth,
          waking_from_backfill: ctrl.wakingFromBackfill,
          supervisor_mode: ctrl.asiaServeReady ? "SERVE_SPILLOVER" : "WAKING_SPILLOVER"
        })
      )
      return
    }

    ctrl.requestsHandled += 1
    pathCounts.set(reqUrl, (pathCounts.get(reqUrl) ?? 0) + 1)
    ctrl.lastCacheSalt = String(req.headers["x-psionic-cache-salt"] ?? "")

    let rawBody = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      rawBody += chunk
    })
    req.on("end", () => {
      if (ctrl.statusCode !== 200) {
        res.writeHead(ctrl.statusCode, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "engine_busy", backend: ctrl.id }))
        return
      }
      let stream = false
      try {
        stream = (JSON.parse(rawBody) as Record<string, unknown>)["stream"] === true
      } catch {
        stream = false
      }
      if (stream) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          `data: ${JSON.stringify({
            id: `cmpl-sse-${ctrl.id}-${ctrl.requestsHandled}`,
            choices: [{ index: 0, delta: { content: `served-by:${ctrl.id}` }, finish_reason: null }]
          })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({
            id: `cmpl-sse-${ctrl.id}-${ctrl.requestsHandled}`,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 512,
              completion_tokens: 8,
              prompt_tokens_details: { cached_tokens: 384 }
            }
          })}\n\n`
        )
        res.end("data: [DONE]\n\n")
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: `cmpl-${ctrl.id}-${ctrl.requestsHandled}`,
          model: "qwen4-35b-a3b",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `served-by:${ctrl.id}` },
              finish_reason: "stop"
            }
          ],
          usage: {
            prompt_tokens: 512,
            completion_tokens: 8,
            prompt_tokens_details: { cached_tokens: 384 }
          }
        })
      )
    })
  })

  activeTestServers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(opts.port, "127.0.0.1", () => resolve())
  })
  return ctrl
}

afterEach(async () => {
  resetSharedUpstreamClientForTests()
  while (activeTestServers.length > 0) {
    const srv = activeTestServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
})

describe("Unified 4-Plane oa-fleet-router v2 (OO-01 / IE-13 / DM-01 — openagents#14647)", () => {
  it("enforces pure #authority 4-plane Zero Downgrade Law, @private isolation, selector parsing, SignedCacheAffinity gossip, and P0 swarm guardrails across exhaustive matrix", () => {
    // 1. Model selector parsing parity with runtime/local/pylon-route-policy.coax
    const selPriv = parseFleetModelSelector({ rawModel: "psionic-qwen4@private" })
    expect(selPriv.ok).toBe(true)
    if (selPriv.ok) {
      expect(selPriv.value.baseModel).toBe("psionic-qwen4")
      expect(selPriv.value.isPrivate).toBe(true)
      expect(selPriv.value.minAtLevel).toBe(1)
    }

    const selInc = parseFleetModelSelector({ rawModel: "psionic-qwen4@incognito@tier:hardened-os" })
    expect(selInc.ok).toBe(true)
    if (selInc.ok) {
      expect(selInc.value.isPrivate).toBe(true)
      expect(selInc.value.minAtLevel).toBe(2)
      expect(selInc.value.effectiveMinTier).toBe("hardened-os")
    }

    const selBare = parseFleetModelSelector({
      rawModel: "psionic-qwen4@tier:measured-bare-metal"
    })
    expect(selBare.ok).toBe(true)
    if (selBare.ok) {
      expect(selBare.value.minAtLevel).toBe(3)
      expect(selBare.value.effectiveMinTier).toBe("bare-metal")
    }

    // API key minTier floor can NEVER be downgraded by @tier:open
    const selNoDowngrade = parseFleetModelSelector({
      rawModel: "psionic-qwen4@tier:open",
      keyMinTier: "tee"
    })
    expect(selNoDowngrade.ok).toBe(true)
    if (selNoDowngrade.ok) {
      expect(selNoDowngrade.value.minAtLevel).toBe(4)
      expect(selNoDowngrade.value.effectiveMinTier).toBe("tee")
    }

    expect(parseFleetModelSelector({ rawModel: "@private" }).ok).toBe(false)
    expect(parseFleetModelSelector({ rawModel: "psionic-qwen4@tier:bogus" }).ok).toBe(false)
    expect(parseFleetModelSelector({ rawModel: "psionic-qwen4@public" }).ok).toBe(false)

    // 2. Origin-signed SignedCacheAffinity gossip admission (rejects forged, regressed, expired)
    expect(
      admitSignedCacheAffinity({
        hint: {
          peerId: "pylon-1",
          prefixHashes: ["abc"],
          seq: 2,
          issuedAtMs: 100_000,
          ttlMs: 60_000,
          signatureValid: true
        },
        nowMs: 120_000,
        prevSeq: 1
      })
    ).toBe(true)
    expect(
      admitSignedCacheAffinity({
        hint: {
          peerId: "pylon-1",
          prefixHashes: ["abc"],
          seq: 2,
          issuedAtMs: 100_000,
          ttlMs: 60_000,
          signatureValid: false
        },
        nowMs: 120_000
      })
    ).toBe(false)
    expect(
      admitSignedCacheAffinity({
        hint: {
          peerId: "pylon-1",
          prefixHashes: ["abc"],
          seq: 2,
          issuedAtMs: 100_000,
          ttlMs: 60_000,
          signatureValid: true
        },
        nowMs: 120_000,
        prevSeq: 2
      })
    ).toBe(false)

    // 3. Exhaustive 4-plane Zero Downgrade & @private isolation matrix (0 leaks!)
    const tiers: ReadonlyArray<FleetBackendTier> = [
      "owned",
      "tee_gpu",
      "tpu_us",
      "tpu_asia",
      "pylon_swarm"
    ]
    const priorities: ReadonlyArray<FleetRequestPriority> = [
      "P0_interactive_paid",
      "P1_interactive_spillover",
      "P2_surgical_lora_train",
      "P3_offline_eval_rsi"
    ]
    for (const nodeTier of tiers) {
      for (const reqIsPrivate of [false, true]) {
        for (const reqRequireZdr of [false, true]) {
          for (const reqMinAtLevel of [1, 2, 3, 4]) {
            for (const peerAtLevel of [1, 2, 3, 4]) {
              for (const peerZdrCapable of [false, true]) {
                for (const peerStrikes of [0, 1]) {
                  for (const priority of priorities) {
                    const verdict = fleetPlaneAdmitsV2({
                      nodeTier,
                      healthy: true,
                      reqIsPrivate,
                      reqRequireZdr,
                      reqMinAtLevel,
                      estimatedCtx: 4_096,
                      nodeMaxCtx: 32_768,
                      priority,
                      ownerAllowlisted: true,
                      peerAtLevel,
                      peerZdrCapable,
                      peerStrikes
                    })
                    if (reqIsPrivate && nodeTier !== "owned") {
                      expect(verdict).not.toBe("ok")
                    }
                    if (
                      (nodeTier === "tpu_us" || nodeTier === "tpu_asia") &&
                      (reqRequireZdr || reqIsPrivate || reqMinAtLevel > 1)
                    ) {
                      expect(verdict).not.toBe("ok")
                    }
                    if (
                      nodeTier === "pylon_swarm" &&
                      (reqIsPrivate ||
                        peerStrikes !== 0 ||
                        peerAtLevel < reqMinAtLevel ||
                        (reqRequireZdr && (peerAtLevel < 4 || !peerZdrCapable)))
                    ) {
                      expect(verdict).not.toBe("ok")
                    }
                    if (priority === "P3_offline_eval_rsi") {
                      expect(verdict).not.toBe("ok")
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // 4. Interactive P0 TPU->Swarm overflow & Asia hysteresis checks
    expect(
      shouldTpuOverflowToSwarm({
        usHealthy: true,
        usLoadPct: 79,
        asiaServeReady: true,
        asiaHealthy: true,
        asiaLoadPct: 95
      })
    ).toBe(false)
    expect(
      shouldTpuOverflowToSwarm({
        usHealthy: true,
        usLoadPct: 80,
        asiaServeReady: true,
        asiaHealthy: true,
        asiaLoadPct: 80
      })
    ).toBe(true)
    expect(
      swarmPeerAdmitsTurn({
        swarmMode: "S1_whole",
        explicitModeRequested: false,
        isTpuOverflow: true,
        priority: "P0_interactive_paid",
        pylonXpLevel: 2,
        peerStrikes: 0,
        merkleMatches: true,
        estimatedTtftMs: 600
      })
    ).toBe("ok")
    expect(
      swarmPeerAdmitsTurn({
        swarmMode: "S1_whole",
        explicitModeRequested: false,
        isTpuOverflow: true,
        priority: "P0_interactive_paid",
        pylonXpLevel: 1,
        peerStrikes: 0,
        merkleMatches: true,
        estimatedTtftMs: 250
      })
    ).toBe("refuse_swarm_latency_or_mode")
    expect(
      swarmPeerAdmitsTurn({
        swarmMode: "S2_split",
        explicitModeRequested: false,
        isTpuOverflow: true,
        priority: "P0_interactive_paid",
        pylonXpLevel: 4,
        peerStrikes: 0,
        merkleMatches: true,
        estimatedTtftMs: 250
      })
    ).toBe("refuse_swarm_latency_or_mode")
    expect(
      fleetNodeAdmitsRequest({
        nodeTier: "tpu_us",
        healthy: true,
        requireTee: true,
        estimatedCtx: 512,
        priority: "P0_interactive_paid"
      })
    ).toBe(false)
    expect(
      shouldAsiaSpillover({
        usHealthy: true,
        usConsecFailures: 0,
        usWakingFromBackfill: false,
        usLoadPct: 85,
        usQueueDepth: 0,
        queueThreshold: 8,
        usSustainedHighSec: 0
      })
    ).toBe(true)
    expect(
      nextAsiaSupervisorMode({
        currentMode: "SERVE_SPILLOVER",
        spilloverNeeded: false,
        asiaServeReady: true,
        calmSec: 600,
        usLoadPct: 40,
        usP95TtftMs: 349
      })
    ).toBe("TRAIN_PRIMARY")
  }, 15_000)

  it(
    "routes all 4 planes end-to-end over loopback HTTP & SSE on ports 19101-19108: 0 ZDR/TEE leaks, fail-closed @private (404/403), @tier:measured-bare-metal -> PLANE_3 AtLevel>=3, US->Asia->Pylon S1 XP>=2 overflow, >=95% sticky affinity, and X-OA-Timing (plane=0..3,backend=...)",
    async () => {
      // Dedicated ports 19101-19108 across all 4 native OpenAgents compute planes
      const ownedAlice = await startMockPsionicNode({
        id: "owned-alice-m5",
        port: 19101,
        maxSlots: 8
      })
      const confH100 = await startMockPsionicNode({
        id: "oa-conf-h100-us-1",
        port: 19102,
        maxSlots: 32
      })
      const confG4 = await startMockPsionicNode({
        id: "oa-conf-g4-us-1",
        port: 19103,
        maxSlots: 32
      })
      const tpuUs = await startMockPsionicNode({
        id: "oa-serve-us",
        port: 19104,
        maxSlots: 128
      })
      const tpuAsia = await startMockPsionicNode({
        id: "oa-serve-asia",
        port: 19105,
        maxSlots: 64
      })
      const pylonUnder = await startMockPsionicNode({
        id: "pylon-at2-xp1-and-s2",
        port: 19106,
        maxSlots: 16
      })
      const pylonBareMetalS1 = await startMockPsionicNode({
        id: "pylon-at3-xp3-s1",
        port: 19107,
        maxSlots: 32
      })
      const pylonTeeAt4 = await startMockPsionicNode({
        id: "pylon-at4-tee-zdr",
        port: 19108,
        maxSlots: 32
      })

      const pooled = createPooledUpstreamClient({ keepAliveMsecs: 30_000 })
      const env = {
        OA_CONFIDENTIAL_QWEN4_URLS: [
          `oa-conf-h100-us-1=${confH100.url}@weight=100@zone=us-central1-a@profile=h100-tdx`,
          `oa-conf-g4-us-1=${confG4.url}@weight=100@zone=us-south1-a@profile=g4-sev`
        ].join(","),
        OA_CONFIDENTIAL_QWEN4_TOKEN: "conf_tok",
        OA_TPU_US_URL: tpuUs.url,
        OA_TPU_ASIA_URL: tpuAsia.url,
        OA_TPU_TOKEN: "tpu_tok",
        OA_PSIONIC_MODEL_MERKLE_ROOT: CANONICAL_MERKLE_ROOT
      }
      const fleetRouter = new OaFleetRouter({
        backends: buildFleetBackendsFromEnv(env),
        expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
      })

      const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const swarmXp = SwarmXpRewardsService.make(creditLedger)
      const desktopHostHub = DesktopHostHub.makeMemory()
      const surgeryLayer = BehavioralSurgeryMarketplaceService.layerFromEnv.pipe(
        Layer.provideMerge(ActionInvokeService.layerMemory)
      )
      const meshService = await Effect.runPromise(
        Effect.gen(function*() {
          const surgeryMarketplace = yield* BehavioralSurgeryMarketplaceService
          return yield* MeshService.makeEffect({
            creditLedger,
            swarmXp,
            desktopHostHub,
            surgeryMarketplace
          })
        }).pipe(Effect.provide(surgeryLayer))
      )

      const swarmHookDispatchedIds: Array<string> = []
      const authLayer = Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: SECRET,
          apiTokens: new Map(),
          defaultDevAccount: "dev_local",
          meshApiKeyVerifier: meshService.asApiKeyVerifier()
        })
      )
      const routerLayer = Layer.mergeAll(
        makeInferenceRoutes({
          env,
          pooledClient: pooled,
          fleetRouter,
          dispatchSwarmCandidate: async (candidate, reqInit) => {
            swarmHookDispatchedIds.push(candidate.backend.id)
            return reqInit.fetchImpl(reqInit.url, {
              method: reqInit.method,
              headers: reqInit.headers,
              body: reqInit.bodyText,
              signal: reqInit.signal
            })
          }
        }),
        HttpServer.layerServices
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            authLayer,
            Layer.succeed(MeshService, meshService),
            Layer.succeed(CreditLedgerService, creditLedger),
            Layer.succeed(DesktopHostHub, desktopHostHub)
          )
        )
      )
      const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

      try {
        // Fund accounts and register PLANE_0_OWNED host + PLANE_3_PYLON_SWARM topology
        await Effect.runPromise(
          Effect.gen(function*() {
            for (const acct of ["wos_alice", "wos_bob"]) {
              yield* creditLedger.grantCredits!({
                accountId: acct,
                grantId: `grant_${acct}`,
                amountMicros: 25_000_000,
                expiresAtMs: Date.now() + 86_400_000 * 30,
                reason: "test_seed"
              })
            }

            // Alice's paired PLANE_0_OWNED M5 Max workstation advertising HA_INFER on 19101
            yield* desktopHostHub.registerHost("wos_alice", {
              hostId: "host-alice-m5",
              label: "Alice M5 Max",
              hostname: "127.0.0.1",
              platform: "darwin",
              arch: "arm64",
              workspaceRoots: ["/Users/alice/work"],
              capabilities: [
                "terminal",
                "infer",
                "pylon",
                "tailnet:v1:inferPort=19101",
                "infer:v1:backend=metal,model=qwen4-35b-a3b,state=ready,ctx=131072,tps=185.0"
              ]
            })

            // Register 4 PLANE_3_PYLON_SWARM peers in MeshService:
            // 1) AtLevel 2, XP Level 1 (under-tiered for bare-metal, under-XP for P0 overflow)
            yield* meshService.upsertSwarmPylon({
              pylonId: "pylon-at2-lvl1",
              endpointUrl: `${pylonUnder.url}/at2/v1/chat/completions`,
              region: "us-east",
              healthy: true,
              atLevel: 2,
              zdrCapable: false,
              pylonXpLevel: 1,
              strikes: 0,
              maxCtxTokens: 65_536,
              productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
              swarmMode: "S1_whole",
              estimatedTtftMs: 280,
              modelMerkleRoot: CANONICAL_MERKLE_ROOT
            })
            // 2) AtLevel 3, XP Level 4, Mode S2 high-RTT split (must NEVER admit P0 overflow!)
            yield* meshService.upsertSwarmPylon({
              pylonId: "pylon-at3-s2-wan",
              endpointUrl: `${pylonUnder.url}/s2/v1/chat/completions`,
              region: "eu-west",
              healthy: true,
              atLevel: 3,
              zdrCapable: false,
              pylonXpLevel: 4,
              strikes: 0,
              maxCtxTokens: 65_536,
              productMask: PYLON_PROD_MASK_DENSE_SPLIT,
              swarmMode: "S2_split",
              rttMs: 140,
              estimatedTtftMs: 780,
              modelMerkleRoot: CANONICAL_MERKLE_ROOT
            })
            // 3) AtLevel 3 (measured-bare-metal), XP Level 3, Mode S1, TTFT 220ms
            yield* meshService.upsertSwarmPylon({
              pylonId: "pylon-at3-xp3-s1",
              endpointUrl: pylonBareMetalS1.url,
              region: "us-central",
              healthy: true,
              atLevel: 3,
              zdrCapable: false,
              pylonXpLevel: 3,
              strikes: 0,
              maxCtxTokens: 65_536,
              productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
              swarmMode: "S1_whole",
              estimatedTtftMs: 220,
              modelMerkleRoot: CANONICAL_MERKLE_ROOT
            })
            // 4) AtLevel 4 (TEE-GPU Pylon), zdrCapable=true, XP Level 3, Mode S1, TTFT 240ms
            yield* meshService.upsertSwarmPylon({
              pylonId: "pylon-at4-tee-zdr",
              endpointUrl: pylonTeeAt4.url,
              region: "us-west",
              healthy: true,
              atLevel: 4,
              zdrCapable: true,
              pylonXpLevel: 3,
              strikes: 0,
              maxCtxTokens: 131_072,
              productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
              swarmMode: "S1_whole",
              estimatedTtftMs: 240,
              modelMerkleRoot: CANONICAL_MERKLE_ROOT
            })
          })
        )

        // ---------------------------------------------------------------------
        // A. Zero Downgrade Law: --zdr, @tier:tee, and >32K NEVER touch TPU or AtLevel < 4 Pylons
        // ---------------------------------------------------------------------
        for (let i = 0; i < 16; i++) {
          // Force both PLANE_1_CLOUD_TEE nodes to 503 on i=12..13 so router fails over ONLY to AtLevel==4 Pylon!
          if (i === 12) {
            confH100.statusCode = 503
            confG4.statusCode = 503
          }
          if (i === 14) {
            confH100.statusCode = 200
            confG4.statusCode = 200
            await fleetRouter.pollHealthOnce(pooled.fetch)
          }
          const endpoint =
            i % 2 === 0
              ? "https://openagents.test/api/v1/inference"
              : "https://openagents.test/api/mesh/v1/chat/completions"
          const model =
            i % 3 === 0
              ? "confidential/psionic-qwen4"
              : i % 3 === 1
                ? "psionic-qwen4@tier:tee"
                : "openagents/psionic-qwen4"
          const res = await handler(
            new Request(endpoint, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: makeWorkOsBearer("wos_alice"),
                ...(i % 3 === 2 ? { "x-openagents-zdr": "1" } : {})
              },
              body: JSON.stringify({
                model,
                messages: [
                  { role: "system", content: "Strict enclave session." },
                  { role: "user", content: `Confidential probe #${i}` }
                ]
              })
            })
          )
          expect(res.status).toBe(200)
          expect(res.headers.get("x-openagents-served-tier")).toBe("tee")
          const backend = res.headers.get("x-oa-backend") ?? ""
          const timing = res.headers.get("x-oa-timing") ?? ""
          if (i === 12 || i === 13) {
            expect(backend).toBe("pylon-at4-tee-zdr")
            expect(timing).toContain("plane=3,backend=pylon-at4-tee-zdr")
          } else {
            expect(["oa-conf-h100-us-1", "oa-conf-g4-us-1"]).toContain(backend)
            expect(timing).toContain(`plane=1,backend=${backend}`)
          }
        }
        // Strictly ZERO leaks to Cloud TPU or AtLevel < 4 Pylons!
        expect(tpuUs.requestsHandled).toBe(0)
        expect(tpuAsia.requestsHandled).toBe(0)
        expect(pylonUnder.requestsHandled).toBe(0)
        expect(pylonBareMetalS1.requestsHandled).toBe(0)

        await fleetRouter.pollHealthOnce(pooled.fetch)

        // ---------------------------------------------------------------------
        // B. @private Isolation: routes strictly to PLANE_0_OWNED ($0.00), 403 cross-owner, 404 when offline
        // ---------------------------------------------------------------------
        const aliceBalBefore = (
          await Effect.runPromise(creditLedger.getAccountSummary("wos_alice"))
        ).balanceUsdMicros

        const privOkRes = await handler(
          new Request("https://openagents.test/api/mesh/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_alice")
            },
            body: JSON.stringify({
              model: "psionic-qwen4@private",
              stream: true,
              messages: [{ role: "user", content: "Local private workspace diff" }]
            })
          })
        )
        expect(privOkRes.status).toBe(200)
        expect(privOkRes.headers.get("x-oa-backend")).toBe("owned:host-alice-m5")
        expect(privOkRes.headers.get("x-oa-plane")).toBe("0")
        expect(privOkRes.headers.get("x-oa-timing")).toContain(
          "plane=0,backend=owned:host-alice-m5"
        )
        const privSseText = await privOkRes.text()
        expect(privSseText).toContain("served-by:owned-alice-m5")
        expect(privSseText).toContain("plane=0,backend=owned:host-alice-m5")

        // Verify $0.00 credit deduction on PLANE_0_OWNED!
        const aliceBalAfter = (
          await Effect.runPromise(creditLedger.getAccountSummary("wos_alice"))
        ).balanceUsdMicros
        expect(aliceBalAfter).toBe(aliceBalBefore)

        // Cross-account targeting Alice's private host ID by Bob -> fail-closed 403!
        const privCrossOwner = await handler(
          new Request("https://openagents.test/api/v1/inference", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_bob"),
              "x-openagents-private-host": "host-alice-m5"
            },
            body: JSON.stringify({
              model: "psionic-qwen4@private",
              messages: [{ role: "user", content: "Attempt unauthorized host access" }]
            })
          })
        )
        expect(privCrossOwner.status).toBe(403)
        const privCrossJson = (await privCrossOwner.json()) as { readonly code: string }
        expect(privCrossJson.code).toBe("private_scope_refused")

        // Drain Alice's PLANE_0_OWNED host -> @private MUST fail closed 404 (0 spillover to Cloud/Swarm!)
        await Effect.runPromise(
          desktopHostHub.heartbeatHost("wos_alice", "host-alice-m5", {
            drainState: "draining"
          })
        )
        const tpuUsBefore404 = tpuUs.requestsHandled
        const confBefore404 = confH100.requestsHandled + confG4.requestsHandled
        const privOfflineRes = await handler(
          new Request("https://openagents.test/api/v1/inference", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_alice")
            },
            body: JSON.stringify({
              model: "psionic-qwen4@private",
              messages: [{ role: "user", content: "Must fail closed when PLANE_0 offline" }]
            })
          })
        )
        expect(privOfflineRes.status).toBe(404)
        const privOfflineJson = (await privOfflineRes.json()) as { readonly code: string }
        expect(privOfflineJson.code).toBe("private_host_unavailable")
        expect(tpuUs.requestsHandled).toBe(tpuUsBefore404)
        expect(confH100.requestsHandled + confG4.requestsHandled).toBe(confBefore404)

        // ---------------------------------------------------------------------
        // C. @tier:measured-bare-metal -> PLANE_3 AtLevel >= 3 + SignedCacheAffinity + Swarm Hook
        // ---------------------------------------------------------------------
        const targetConvHint = "conv_bare_metal_sticky_01"
        const aliceSalt = deriveTenantCacheSalt("wos_alice")
        const pinnedAffinityKey = computePrefixAffinityKey({
          tenantSalt: aliceSalt,
          body: {
            messages: [{ role: "user", content: "Bare metal sovereign turn" }]
          },
          conversationHint: targetConvHint
        })
        const nowRealMs = Date.now()
        const acceptedGossip = await Effect.runPromise(
          meshService.recordSwarmCacheAffinity({
            peerId: "pylon-at3-xp3-s1",
            prefixHashes: [pinnedAffinityKey],
            seq: 1,
            issuedAtMs: nowRealMs,
            ttlMs: 120_000,
            signatureValid: true
          })
        )
        expect(acceptedGossip).toBe(true)

        const bareRes = await handler(
          new Request("https://openagents.test/api/mesh/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_alice"),
              "x-openagents-conversation-id": targetConvHint
            },
            body: JSON.stringify({
              model: "psionic-qwen4@tier:measured-bare-metal",
              messages: [{ role: "user", content: "Bare metal sovereign turn" }]
            })
          })
        )
        expect(bareRes.status).toBe(200)
        expect(bareRes.headers.get("x-oa-backend")).toBe("pylon-at3-xp3-s1")
        expect(bareRes.headers.get("x-openagents-served-tier")).toBe("bare-metal")
        expect(bareRes.headers.get("x-oa-timing")).toContain(
          "plane=3,backend=pylon-at3-xp3-s1"
        )
        expect(swarmHookDispatchedIds).toContain("pylon-at3-xp3-s1")
        // Under-tiered AtLevel=2 Pylon and Mode S2 WAN Pylon received 0 requests!
        expect(pylonUnder.requestsHandled).toBe(0)
        expect(tpuUs.requestsHandled).toBe(0)

        // ---------------------------------------------------------------------
        // D. Standard <= 32K P0 Progression: US TPU -> Asia Spillover -> Mode S1 XP>=2 Pylon Overflow
        //    + >= 95% (100%) Sticky Prefix-Hash Affinity across 50 4-turn Coding Chats
        // ---------------------------------------------------------------------
        const stdUsRes = await handler(
          new Request("https://openagents.test/api/v1/inference", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_bob")
            },
            body: JSON.stringify({
              model: "openagents/psionic-qwen4",
              messages: [{ role: "user", content: "Standard US TPU coding turn" }]
            })
          })
        )
        expect(stdUsRes.status).toBe(200)
        expect(stdUsRes.headers.get("x-oa-backend")).toBe("oa-serve-us")
        expect(stdUsRes.headers.get("x-oa-timing")).toContain("plane=2,backend=oa-serve-us")

        // Saturate US TPU (>= 85%: 112/128 = 87.5%) -> spills over to oa-serve-asia!
        tpuUs.activeSlots = 112
        await fleetRouter.pollHealthOnce(pooled.fetch)
        expect(fleetRouter.getAsiaSupervisorMode()).toBe("SERVE_SPILLOVER")

        const stdAsiaRes = await handler(
          new Request("https://openagents.test/api/v1/inference", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_bob")
            },
            body: JSON.stringify({
              model: "openagents/psionic-qwen4",
              messages: [{ role: "user", content: "Asia spillover coding turn" }]
            })
          })
        )
        expect(stdAsiaRes.status).toBe(200)
        expect(stdAsiaRes.headers.get("x-oa-backend")).toBe("oa-serve-asia")
        expect(stdAsiaRes.headers.get("x-oa-timing")).toContain("plane=2,backend=oa-serve-asia")

        // Saturate BOTH US (87.5%) and Asia (54/64 = 84.3% >= 80%) -> overflows to Mode S1 XP>=2 Pylons!
        tpuAsia.activeSlots = 54
        await fleetRouter.pollHealthOnce(pooled.fetch)

        let stickyMatches = 0
        let totalFollowUps = 0
        const sessionBackend = new Map<number, string>()
        for (let turn = 1; turn <= 4; turn++) {
          for (let s = 0; s < 50; s++) {
            const messages: Array<Record<string, unknown>> = [
              { role: "system", content: `Agent Q session ${s} invariant #${s * 31}` },
              { role: "user", content: `Refactor router_shard_${s}.ts` }
            ]
            for (let prev = 2; prev <= turn; prev++) {
              messages.push({ role: "assistant", content: `Completed step ${prev - 1}` })
              messages.push({ role: "user", content: `Continue step ${prev} on shard ${s}` })
            }
            const res = await handler(
              new Request("https://openagents.test/api/mesh/v1/chat/completions", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: makeWorkOsBearer("wos_bob")
                },
                body: JSON.stringify({
                  model: "psionic-qwen4",
                  messages
                })
              })
            )
            expect(res.status).toBe(200)
            const backend = res.headers.get("x-oa-backend") ?? ""
            expect(["pylon-at3-xp3-s1", "pylon-at4-tee-zdr"]).toContain(backend)
            expect(res.headers.get("x-oa-timing")).toContain(`plane=3,backend=${backend}`)
            if (turn === 1) {
              sessionBackend.set(s, backend)
            } else {
              totalFollowUps += 1
              if (backend === sessionBackend.get(s)) stickyMatches += 1
            }
          }
        }
        expect(totalFollowUps).toBe(150)
        expect(stickyMatches / totalFollowUps).toBeGreaterThanOrEqual(0.95)
        expect(stickyMatches / totalFollowUps).toBe(1.0)
        // XP Level 1 Pylon & Mode S2 WAN Pylon received ZERO P0 overflow turns!
        expect(pylonUnder.requestsHandled).toBe(0)
      } finally {
        await dispose()
        pooled.close()
        await Promise.all([
          ownedAlice.close(),
          confH100.close(),
          confG4.close(),
          tpuUs.close(),
          tpuAsia.close(),
          pylonUnder.close(),
          pylonBareMetalS1.close(),
          pylonTeeAt4.close()
        ])
        activeTestServers.length = 0
      }
    },
    30_000
  )

  it(
    "self-heals benched backends after unhealthyCooldownMs and executes live 4-step canary promotion + <60s SLO breach rollback on ports 19107-19108",
    async () => {
      let fakeClockMs = 1_000_000
      const cdRouter = new OaFleetRouter({
        backends: buildFleetBackendsFromEnv({
          OA_CONFIDENTIAL_QWEN4_URLS:
            "node-a=http://127.0.0.1:19107@weight=100,node-b=http://127.0.0.1:19108@weight=100"
        }),
        unhealthyCooldownMs: 5_000,
        nowMs: () => fakeClockMs
      })
      cdRouter.recordBackendOutcome("node-a", false, 503)
      cdRouter.recordBackendOutcome("node-a", false, 503)
      expect(cdRouter.getBackendState("node-a")?.healthy).toBe(false)
      fakeClockMs += 6_000
      const healedPlan = cdRouter.selectRoutePlan({
        requireTee: true,
        effectiveMinTier: "tee",
        estimatedPromptTokens: 128,
        affinityKey: "probe-cooldown"
      })
      expect(healedPlan.ok).toBe(true)
      expect(cdRouter.getBackendState("node-a")?.healthy).toBe(true)

      await fs.mkdir("/tmp/oa-s1a-lane1", { recursive: true })
      const stateFile = "/tmp/oa-s1a-lane1/canary-state-test.json"

      let canaryItlP99 = 18.4
      let canaryErr5xxPct = 0.0
      const stableSrv = http.createServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: "ok",
            itl_p99_ms: 19.0,
            ttft_p99_ms: 210.0,
            error_5xx_pct: 0.0
          })
        )
      })
      const canarySrv = http.createServer((req, res) => {
        if (req.url === "/metrics") {
          res.writeHead(200, { "content-type": "text/plain" })
          res.end(
            [
              `psionic_requests_total{status="200",backend="canary"} ${1000 - canaryErr5xxPct * 10}`,
              `psionic_requests_total{status="500",backend="canary"} ${canaryErr5xxPct * 10}`,
              `psionic_itl_p99_ms ${canaryItlP99}`,
              `psionic_ttft_p99_ms 205.0`
            ].join("\n")
          )
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: "ok",
            itl_p99_ms: canaryItlP99,
            ttft_p99_ms: 205.0,
            error_5xx_pct: canaryErr5xxPct
          })
        )
      })
      activeTestServers.push(stableSrv, canarySrv)

      await Promise.all([
        new Promise<void>((resolve, reject) => {
          stableSrv.once("error", reject)
          stableSrv.listen(19107, "127.0.0.1", () => resolve())
        }),
        new Promise<void>((resolve, reject) => {
          canarySrv.once("error", reject)
          canarySrv.listen(19108, "127.0.0.1", () => resolve())
        })
      ])

      const scriptPath = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        "../../../../../scripts/gcp-confidential-gpu/canary-deploy.sh"
      )

      try {
        const { stdout: okOut } = await execFileAsync(
          "bash",
          [
            scriptPath,
            "--stable-id",
            "oa-conf-h100-us-1",
            "--stable-url",
            "http://127.0.0.1:19107",
            "--canary-id",
            "oa-conf-h100-us-2",
            "--canary-url",
            "http://127.0.0.1:19108",
            "--step-duration-sec",
            "1",
            "--probe-interval-sec",
            "1",
            "--state-file",
            stateFile
          ],
          { timeout: 30_000 }
        )
        expect(okOut).toContain("PROMOTED 100% TO oa-conf-h100-us-2")

        canaryItlP99 = 88.5
        canaryErr5xxPct = 3.0
        let rollbackExitCode = 0
        try {
          await execFileAsync(
            "bash",
            [
              scriptPath,
              "--stable-id",
              "oa-conf-h100-us-1",
              "--stable-url",
              "http://127.0.0.1:19107",
              "--canary-id",
              "oa-conf-h100-us-2",
              "--canary-url",
              "http://127.0.0.1:19108",
              "--step-duration-sec",
              "1",
              "--probe-interval-sec",
              "1",
              "--state-file",
              stateFile
            ],
            { timeout: 30_000 }
          )
        } catch (err) {
          rollbackExitCode = (err as { code?: number }).code ?? 1
        }
        expect(rollbackExitCode).toBe(3)
        const rbState = JSON.parse(await fs.readFile(stateFile, "utf8")) as Record<string, unknown>
        expect(rbState["phase"]).toBe("rolled_back")
        expect(rbState["canaryWeight"]).toBe(0)
      } finally {
        await Promise.all([
          new Promise<void>((resolve) => stableSrv.close(() => resolve())),
          new Promise<void>((resolve) => canarySrv.close(() => resolve()))
        ])
        activeTestServers.length = 0
      }
    },
    30_000
  )

  it("generalizes buildFleetBackendsFromEnv, /health warm_loras parsing, modelFamily isolation, warm-LoRA sticky affinity, and requireCompletions filtering (PI-06 / PI-07)", () => {
    const backends = buildFleetBackendsFromEnv({
      OA_CONFIDENTIAL_QWEN4_URL: "http://127.0.0.1:8093",
      PSIONIC_INKLING_MINI_URL: "http://127.0.0.1:8094",
      PSIONIC_INKLING_BASE_URL: "http://127.0.0.1:8095",
      PSIONIC_INKLING_FLEET_REPLICAS:
        "inkling-mini-2=http://127.0.0.1:8096@family=inkling2_mini@zone=us-central1-a@completions=1@vision=1,inkling-no-comp=http://127.0.0.1:8097@family=inkling2_mini@completions=0"
    })
    expect(backends.map((b) => [b.id, b.modelFamily, b.supportsCompletions, b.supportsVision])).toEqual([
      ["oa-conf-h100-us-1", "qwen4", true, false],
      ["oa-inkling-mini-g4-1", "inkling2_mini", true, true],
      ["oa-inkling-base-g4-1", "inkling2_mini_base", true, false],
      ["inkling-mini-2", "inkling2_mini", true, true],
      ["inkling-no-comp", "inkling2_mini", false, true]
    ])

    const parsedHealth = parsePsionicHealthPayload(
      200,
      JSON.stringify({
        status: "ok",
        model_family: "inkling2_mini",
        supports_completions: true,
        supports_vision: true,
        supports_dynamic_lora: true,
        active_slots: 2,
        max_slots: 32,
        warm_loras: ["ckpt:inkling2-agent-q-preview", "ckpt:inkling2-sarah-soul"]
      })
    )
    expect(parsedHealth.healthy).toBe(true)
    expect(parsedHealth.modelFamily).toBe("inkling2_mini")
    expect(parsedHealth.supportsCompletions).toBe(true)
    expect(parsedHealth.supportsVision).toBe(true)
    expect(parsedHealth.supportsDynamicLora).toBe(true)
    expect(parsedHealth.warmLoras).toEqual([
      "ckpt:inkling2-agent-q-preview",
      "ckpt:inkling2-sarah-soul"
    ])

    const router = new OaFleetRouter({ backends })
    // Mark replica 2 as having the requested LoRA warm in VRAM while replica 1 is cold.
    router.applyHealthSnapshot("inkling-mini-2", {
      healthy: true,
      activeSlots: 3,
      maxSlots: 32,
      warmLoras: ["ckpt:inkling2-agent-q-preview"]
    })
    router.applyHealthSnapshot("oa-inkling-mini-g4-1", {
      healthy: true,
      activeSlots: 0,
      maxSlots: 32,
      warmLoras: []
    })

    // 1. Model-family isolation: inkling2_mini_base strictly selects base backend only
    const basePlan = router.selectRoutePlan({
      requireTee: true,
      requireZdr: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 2_048,
      affinityKey: "base-prompt-1",
      modelFamily: "inkling2_mini_base",
      requireCompletions: true
    })
    expect(basePlan.ok).toBe(true)
    expect(basePlan.candidates.map((c) => c.backend.id)).toEqual(["oa-inkling-base-g4-1"])

    // 2. Warm-LoRA sticky affinity: across 16 distinct affinity keys, ALWAYS picks warm replica first!
    for (let i = 0; i < 16; i++) {
      const loraPlan = router.selectRoutePlan({
        requireTee: true,
        requireZdr: true,
        effectiveMinTier: "tee",
        estimatedPromptTokens: 1_024,
        affinityKey: `conv-lora-${i}`,
        modelFamily: "inkling2_mini",
        requestedLoraId: "ckpt:inkling2-agent-q-preview"
      })
      expect(loraPlan.ok).toBe(true)
      expect(loraPlan.candidates[0]?.backend.id).toBe("inkling-mini-2")
      expect(loraPlan.candidates.every((c) => c.backend.modelFamily === "inkling2_mini")).toBe(true)
    }

    // 3. requireCompletions filters out backends with supportsCompletions === false
    const compPlan = router.selectRoutePlan({
      requireTee: true,
      requireZdr: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 512,
      affinityKey: "comp-filter-check",
      modelFamily: "inkling2_mini",
      requireCompletions: true
    })
    expect(compPlan.ok).toBe(true)
    expect(compPlan.candidates.map((c) => c.backend.id)).not.toContain("inkling-no-comp")
    expect(compPlan.candidates.map((c) => c.backend.id)).toContain("oa-inkling-mini-g4-1")
    expect(compPlan.candidates.map((c) => c.backend.id)).toContain("inkling-mini-2")

    // 4. Qwen4 remains strictly isolated from Inkling replicas
    const qwenPlan = router.selectRoutePlan({
      requireTee: true,
      requireZdr: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 512,
      affinityKey: "qwen-check",
      modelFamily: "qwen4"
    })
    expect(qwenPlan.ok).toBe(true)
    expect(qwenPlan.candidates.map((c) => c.backend.id)).toEqual(["oa-conf-h100-us-1"])
  })

  it("routes deepseek_v41 strictly to Plane 2 Cloud TPU and fails closed on --zdr, @tier:tee, and @private", () => {
    const backends = buildFleetBackendsFromEnv({
      OA_CONFIDENTIAL_QWEN4_URL: "http://127.0.0.1:8091",
      OA_CONFIDENTIAL_QWEN4_TOKEN: "tok-conf",
      OA_TPU_US_URL: "http://127.0.0.1:8093",
      OA_TPU_DEEPSEEK_URL: "http://127.0.0.1:8092",
      OA_TPU_DEEPSEEK_TOKEN: "tok-ds41f",
      OA_TPU_TOKEN: "tok-fallback"
    })
    const ds = backends.find((b) => b.modelFamily === "deepseek_v41")
    expect(ds).toBeDefined()
    expect(ds?.id).toBe("oa-serve-deepseek")
    expect(ds?.tier).toBe("tpu_us")
    expect(ds?.token).toBe("tok-ds41f")
    expect(ds?.supportsCompletions).toBe(false)
    expect(ds?.supportsVision).toBe(false)
    expect(ds?.supportsDynamicLora).toBe(false)

    // Fallback to OA_TPU_TOKEN when OA_TPU_DEEPSEEK_TOKEN is omitted
    const fallbackBackends = buildFleetBackendsFromEnv({
      OA_TPU_DEEPSEEK_URLS: "oa-serve-deepseek-v5p=http://127.0.0.1:8092@zone=us-east5-a@slots=8",
      OA_TPU_TOKEN: "tok-shared-tpu"
    })
    expect(fallbackBackends[0]?.id).toBe("oa-serve-deepseek-v5p")
    expect(fallbackBackends[0]?.token).toBe("tok-shared-tpu")
    expect(fallbackBackends[0]?.maxSlots).toBe(8)
    expect(fallbackBackends[0]?.modelFamily).toBe("deepseek_v41")

    const parsedHealth = parsePsionicHealthPayload(
      200,
      JSON.stringify({
        ok: true,
        ready: true,
        model_family: "deepseek_v41",
        supports_completions: false,
        supports_vision: false,
        supports_dynamic_lora: false,
        active_slots: 1,
        max_slots: 4,
        queue_depth: 0
      })
    )
    expect(parsedHealth.healthy).toBe(true)
    expect(parsedHealth.modelFamily).toBe("deepseek_v41")
    expect(parsedHealth.supportsCompletions).toBe(false)

    const router = new OaFleetRouter({ backends })
    for (const b of backends) {
      router.applyHealthSnapshot(b.id, { healthy: true, activeSlots: 0, maxSlots: b.maxSlots })
    }

    // Standard Plane 2 routing succeeds and isolates from Qwen4 TPU/TEE nodes
    const okPlan = router.selectRoutePlan({
      requireTee: false,
      requireZdr: false,
      effectiveMinTier: "private",
      estimatedPromptTokens: 2_048,
      affinityKey: "ds41f-turn-1",
      modelFamily: "deepseek_v41"
    })
    expect(okPlan.ok).toBe(true)
    expect(okPlan.candidates).toHaveLength(1)
    expect(okPlan.candidates[0]?.plane).toBe(2)
    expect(okPlan.candidates[0]?.backend.id).toBe("oa-serve-deepseek")

    // --zdr MUST fail closed (422 min_tier_unsatisfied), NEVER route to Plane 2
    const zdrPlan = router.selectRoutePlan({
      requireTee: false,
      requireZdr: true,
      effectiveMinTier: "private",
      estimatedPromptTokens: 1_024,
      affinityKey: "ds41f-zdr",
      modelFamily: "deepseek_v41"
    })
    expect(zdrPlan.ok).toBe(false)
    expect(zdrPlan.errorStatus).toBe(422)
    expect(zdrPlan.errorCode).toBe("min_tier_unsatisfied")

    // @tier:tee MUST fail closed (422 min_tier_unsatisfied), NEVER route to Plane 2
    const teePlan = router.selectRoutePlan({
      requireTee: true,
      requireZdr: false,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 1_024,
      affinityKey: "ds41f-tee",
      modelFamily: "deepseek_v41"
    })
    expect(teePlan.ok).toBe(false)
    expect(teePlan.errorStatus).toBe(422)
    expect(teePlan.errorCode).toBe("min_tier_unsatisfied")

    // @private MUST fail closed (404 private_host_unavailable), NEVER route to Plane 2
    const privPlan = router.selectRoutePlan({
      isPrivate: true,
      requireTee: false,
      requireZdr: false,
      effectiveMinTier: "private",
      estimatedPromptTokens: 1_024,
      affinityKey: "ds41f-priv",
      modelFamily: "deepseek_v41"
    })
    expect(privPlan.ok).toBe(false)
    expect(privPlan.errorStatus).toBe(404)
    expect(privPlan.errorCode).toBe("private_host_unavailable")
  })

  it("enforces Mode S2 physics-gated splits (<15ms P0, <80ms batch, >=70B, uniform AtLevel) and refuses 150ms WAN dense_split fail-closed (OO-11)", () => {
    const makeStagePeer = (
      id: string,
      opts: { readonly rttMs: number; readonly atLevel: 1 | 2 | 3 | 4; readonly mask?: number }
    ) => ({
      pylonId: id,
      endpointUrl: `http://127.0.0.1:19506/${id}/v1/chat/completions`,
      region: "lan-rack-1",
      healthy: true,
      atLevel: opts.atLevel,
      zdrCapable: opts.atLevel === 4,
      pylonXpLevel: 4,
      strikes: 0,
      maxCtxTokens: 65_536,
      productMask: opts.mask ?? PYLON_PROD_MASK_DENSE_SPLIT,
      swarmMode: "S2_split" as const,
      rttMs: opts.rttMs,
      estimatedTtftMs: opts.rttMs + 80,
      modelMerkleRoot: CANONICAL_MERKLE_ROOT
    })

    // 1. WAN 150ms dense_split MUST refuse fail-closed for P0 and P1/P2 (use Mode S3 mesh-moa!)
    const wanPlanP0 = planModeS2SplitRoute({
      candidates: [
        makeStagePeer("wan-s0", { rttMs: 150, atLevel: 3 }),
        makeStagePeer("wan-s1", { rttMs: 150, atLevel: 3 })
      ],
      priority: "P0_interactive_paid",
      reqIsPrivate: false,
      reqRequireZdr: false,
      reqMinAtLevel: 3,
      estimatedPromptTokens: 2_048,
      modelParamsB: 70,
      expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
    })
    expect(wanPlanP0.ok).toBe(false)
    expect(wanPlanP0.verdict).toBe("refuse_high_rtt_use_moa")

    // 2. Metro 25ms refuses P0 (<15ms required) but admits P1/P2 batch (<80ms)
    const metroPeers = [
      makeStagePeer("metro-s0", { rttMs: 25, atLevel: 3, mask: PYLON_PROD_MASK_SPARSE_EXPERT }),
      makeStagePeer("metro-s1", { rttMs: 25, atLevel: 3, mask: PYLON_PROD_MASK_SPARSE_EXPERT })
    ]
    const metroP0 = planModeS2SplitRoute({
      candidates: metroPeers,
      priority: "P0_interactive_paid",
      reqIsPrivate: false,
      reqRequireZdr: false,
      reqMinAtLevel: 3,
      estimatedPromptTokens: 2_048,
      modelParamsB: 70,
      expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
    })
    expect(metroP0.ok).toBe(false)
    expect(metroP0.verdict).toBe("refuse_p0_rtt_exceeded")

    const metroBatch = planModeS2SplitRoute({
      candidates: metroPeers,
      priority: "P2_surgical_lora_train",
      reqIsPrivate: false,
      reqRequireZdr: false,
      reqMinAtLevel: 3,
      estimatedPromptTokens: 2_048,
      modelParamsB: 70,
      expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
    })
    expect(metroBatch.ok).toBe(true)
    expect(metroBatch.productId).toBe(PYLON_PROD_SPARSE_EXPERT)
    expect(metroBatch.stages.map((s) => [s.layerStart, s.layerEnd])).toEqual([
      [0, 32],
      [32, 64]
    ])

    // 3. LAN 6ms 2-stage split admits ONLY when ALL stages satisfy minTier (0 mid-pipeline downgrade!)
    const lanUniform = planModeS2SplitRoute({
      candidates: [
        makeStagePeer("lan-s0", { rttMs: 6, atLevel: 3 }),
        makeStagePeer("lan-s1", { rttMs: 6, atLevel: 4 })
      ],
      priority: "P0_interactive_paid",
      reqIsPrivate: false,
      reqRequireZdr: false,
      reqMinAtLevel: 3,
      estimatedPromptTokens: 2_048,
      modelParamsB: 70,
      expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
    })
    expect(lanUniform.ok).toBe(true)
    expect(lanUniform.productId).toBe(PYLON_PROD_DENSE_SPLIT)
    expect(lanUniform.maxHopRttMs).toBe(6)

    const lanDowngrade = planModeS2SplitRoute({
      candidates: [
        makeStagePeer("lan-s0", { rttMs: 6, atLevel: 4 }),
        makeStagePeer("lan-s1-weak", { rttMs: 6, atLevel: 2 })
      ],
      priority: "P0_interactive_paid",
      reqIsPrivate: false,
      reqRequireZdr: false,
      reqMinAtLevel: 3,
      estimatedPromptTokens: 2_048,
      modelParamsB: 70,
      expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
    })
    expect(lanDowngrade.ok).toBe(false)
    expect(lanDowngrade.verdict).toBe("refuse_tier_downgrade")

    // 4. Direct topology physics check: <70B fitting in 1 node refuses split
    expect(
      admitModeS2SplitTopology({
        priority: "P0_interactive_paid",
        modelParamsB: 35,
        vramRequiredBytes: 20_000_000_000,
        singleNodeVramBytes: 24_000_000_000,
        totalLayers: 32,
        maxHopRttMs: 5,
        reqIsPrivate: false,
        reqRequireZdr: false,
        reqMinAtLevel: 1,
        stages: [
          {
            layerStart: 0,
            layerEnd: 16,
            verified: true,
            privateAllowlisted: true,
            atLevel: 3,
            zdrCapable: false,
            ready: true
          },
          {
            layerStart: 16,
            layerEnd: 32,
            verified: true,
            privateAllowlisted: true,
            atLevel: 3,
            zdrCapable: false,
            ready: true
          }
        ]
      })
    ).toBe("refuse_fits_single_node")
  })

  it(
    "routes live loopback HTTP/SSE Mode S2 @split refusal/admission and Mode S3 model:'mesh-moa' 3-Pylon WAN fan-out + consensus/reducer arbitration on ports 19506-19509",
    async () => {
      // Dedicated Lane R1-L2 ports 19506-19509
      const wanPylon1 = await startMockPsionicNode({ id: "moa-wan-p1", port: 19506, maxSlots: 16 })
      const wanPylon2 = await startMockPsionicNode({ id: "moa-wan-p2", port: 19507, maxSlots: 16 })
      const wanPylon3 = await startMockPsionicNode({ id: "moa-wan-p3", port: 19508, maxSlots: 16 })
      const tpuReducer = await startMockPsionicNode({ id: "oa-serve-us-moa", port: 19509, maxSlots: 64 })

      const pooled = createPooledUpstreamClient({ keepAliveMsecs: 30_000 })
      const env = {
        OA_TPU_US_URL: tpuReducer.url,
        OA_TPU_TOKEN: "tpu_tok",
        OA_PSIONIC_MODEL_MERKLE_ROOT: CANONICAL_MERKLE_ROOT
      }
      const fleetRouter = new OaFleetRouter({
        backends: buildFleetBackendsFromEnv(env),
        expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
      })

      const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const swarmXp = SwarmXpRewardsService.make(creditLedger)
      const desktopHostHub = DesktopHostHub.makeMemory()
      const surgeryLayer = BehavioralSurgeryMarketplaceService.layerFromEnv.pipe(
        Layer.provideMerge(ActionInvokeService.layerMemory)
      )
      const meshService = await Effect.runPromise(
        Effect.gen(function*() {
          const surgeryMarketplace = yield* BehavioralSurgeryMarketplaceService
          return yield* MeshService.makeEffect({
            creditLedger,
            swarmXp,
            desktopHostHub,
            surgeryMarketplace
          })
        }).pipe(Effect.provide(surgeryLayer))
      )

      const authLayer = Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: SECRET,
          apiTokens: new Map(),
          defaultDevAccount: "dev_local",
          meshApiKeyVerifier: meshService.asApiKeyVerifier()
        })
      )

      // Custom fetch wrapper to inject realistic 150ms WAN RTT & configurable candidate replies
      let forceConsensus = true
      const customFetch: typeof fetch = async (input, init) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (urlStr.includes(":19506") || urlStr.includes(":19507") || urlStr.includes(":19508")) {
          await new Promise<void>((resolve) => setTimeout(resolve, 150))
          const res = await pooled.fetch(input, init)
          const raw = (await res.json()) as Record<string, unknown>
          const choices = raw["choices"] as Array<Record<string, unknown>>
          const msg = choices[0]!["message"] as Record<string, unknown>
          if (forceConsensus) {
            msg["content"] = urlStr.includes(":19507") ? "minority answer 99" : "consensus answer 42"
          } else {
            msg["content"] = urlStr.includes(":19506")
              ? "branch alpha"
              : urlStr.includes(":19507")
                ? "branch beta"
                : "branch gamma"
          }
          return new Response(JSON.stringify(raw), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return pooled.fetch(input, init)
      }

      const routerLayer = Layer.mergeAll(
        makeInferenceRoutes({
          env,
          fetchImpl: customFetch,
          fleetRouter,
          moaHedgeDelayMs: 250
        }),
        HttpServer.layerServices
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            authLayer,
            Layer.succeed(MeshService, meshService),
            Layer.succeed(CreditLedgerService, creditLedger),
            Layer.succeed(DesktopHostHub, desktopHostHub)
          )
        )
      )
      const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

      try {
        await Effect.runPromise(
          Effect.gen(function*() {
            yield* creditLedger.grantCredits!({
              accountId: "wos_moa_user",
              grantId: "grant_moa",
              amountMicros: 25_000_000,
              expiresAtMs: Date.now() + 86_400_000 * 30,
              reason: "test_seed"
            })
            // 3 independent 150ms-RTT WAN Mode S1 Pylons for Mode S3 mesh-moa
            for (const [id, node, xp] of [
              ["moa-wan-p1", wanPylon1, 2],
              ["moa-wan-p2", wanPylon2, 6],
              ["moa-wan-p3", wanPylon3, 4]
            ] as const) {
              yield* meshService.upsertSwarmPylon({
                pylonId: id,
                endpointUrl: node.url,
                region: "wan-global",
                healthy: true,
                atLevel: 2,
                zdrCapable: false,
                pylonXpLevel: xp,
                strikes: 0,
                maxCtxTokens: 65_536,
                productMask: PYLON_PROD_MASK_REMOTE_WHOLE,
                swarmMode: "S1_whole",
                rttMs: 150,
                estimatedTtftMs: 250,
                modelMerkleRoot: CANONICAL_MERKLE_ROOT
              })
            }
            // 2 WAN 150ms-RTT Mode S2 split peers (MUST refuse P0 @split fail-closed!)
            for (const [id, node] of [
              ["split-wan-s0", wanPylon1],
              ["split-wan-s1", wanPylon2]
            ] as const) {
              yield* meshService.upsertSwarmPylon({
                pylonId: id,
                endpointUrl: `${node.url}/split-wan/v1/chat/completions`,
                region: "wan-global",
                healthy: true,
                atLevel: 3,
                zdrCapable: false,
                pylonXpLevel: 5,
                strikes: 0,
                maxCtxTokens: 65_536,
                productMask: PYLON_PROD_MASK_DENSE_SPLIT,
                swarmMode: "S2_split",
                rttMs: 150,
                estimatedTtftMs: 600,
                modelMerkleRoot: CANONICAL_MERKLE_ROOT
              })
            }
          })
        )

        // A. WAN 150ms @split refuses P0 interactive fail-closed with 422 split_rtt_refused
        const wanSplitRes = await handler(
          new Request("https://openagents.test/api/mesh/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_moa_user")
            },
            body: JSON.stringify({
              model: "psionic-qwen4@split",
              messages: [{ role: "user", content: "Attempt WAN dense_split on P0" }]
            })
          })
        )
        expect(wanSplitRes.status).toBe(422)
        const wanSplitJson = (await wanSplitRes.json()) as { readonly code: string }
        expect(wanSplitJson.code).toBe("split_rtt_refused")

        // B. Mode S3 model: "mesh-moa" fans out in parallel across 3x 150ms WAN Pylons and short-circuits 2-of-3 consensus (0 reducer calls!)
        forceConsensus = true
        const t0 = performance.now()
        const consensusRes = await handler(
          new Request("https://openagents.test/api/mesh/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_moa_user")
            },
            body: JSON.stringify({
              model: "mesh-moa",
              messages: [{ role: "user", content: "Compute 6*7 over WAN swarm" }]
            })
          })
        )
        const consensusWallMs = performance.now() - t0
        expect(consensusRes.status).toBe(200)
        expect(consensusRes.headers.get("x-oa-plane")).toBe("3")
        expect(consensusRes.headers.get("x-oa-moa-arbiter")).toBe("consensus")
        expect(consensusRes.headers.get("x-oa-timing")).toContain(
          "mode=mesh-moa,fanout=3,arbiter=consensus"
        )
        const consensusJson = (await consensusRes.json()) as {
          readonly choices: ReadonlyArray<{ readonly message: { readonly content: string } }>
          readonly mesh_moa: { readonly arbiter: string; readonly fanout: number }
        }
        expect(consensusJson.choices[0]?.message.content).toBe("consensus answer 42")
        expect(consensusJson.mesh_moa.arbiter).toBe("consensus")
        expect(consensusJson.mesh_moa.fanout).toBe(3)
        expect(tpuReducer.requestsHandled).toBe(0)
        expect(consensusWallMs).toBeLessThan(380)

        // C. 3-way conflict on SSE stream -> escalates to Cloud TPU reducer with X-OA-Timing (mode=mesh-moa,fanout=3,arbiter=reducer)
        forceConsensus = false
        const conflictSseRes = await handler(
          new Request("https://openagents.test/api/mesh/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_moa_user")
            },
            body: JSON.stringify({
              model: "psionic-qwen4@moa",
              stream: true,
              messages: [{ role: "user", content: "Debate and synthesize" }]
            })
          })
        )
        expect(conflictSseRes.status).toBe(200)
        expect(conflictSseRes.headers.get("x-oa-moa-arbiter")).toBe("reducer")
        expect(conflictSseRes.headers.get("x-oa-timing")).toContain(
          "mode=mesh-moa,fanout=3,arbiter=reducer"
        )
        const sseText = await conflictSseRes.text()
        expect(sseText).toContain("served-by:oa-serve-us-moa")
        expect(sseText).toContain("mode=mesh-moa,fanout=3,arbiter=reducer")
        expect(sseText).toContain("data: [DONE]")
        expect(tpuReducer.requestsHandled).toBe(1)

        // D. Register 2 LAN 6ms-RTT AtLevel>=3 split peers -> @split@tier:measured-bare-metal admits!
        await Effect.runPromise(
          Effect.gen(function*() {
            for (const [id, node] of [
              ["split-lan-s0", wanPylon1],
              ["split-lan-s1", wanPylon2]
            ] as const) {
              yield* meshService.upsertSwarmPylon({
                pylonId: id,
                endpointUrl: `${node.url}/split-lan/v1/chat/completions`,
                region: "lan-rack-1",
                healthy: true,
                atLevel: 3,
                zdrCapable: false,
                pylonXpLevel: 5,
                strikes: 0,
                maxCtxTokens: 65_536,
                productMask: PYLON_PROD_MASK_DENSE_SPLIT,
                swarmMode: "S2_split",
                rttMs: 6,
                estimatedTtftMs: 90,
                modelMerkleRoot: CANONICAL_MERKLE_ROOT
              })
            }
          })
        )
        const lanSplitRes = await handler(
          new Request("https://openagents.test/api/mesh/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer("wos_moa_user")
            },
            body: JSON.stringify({
              model: "psionic-qwen4@split@tier:measured-bare-metal",
              messages: [{ role: "user", content: "Run low-RTT LAN dense_split" }]
            })
          })
        )
        expect(lanSplitRes.status).toBe(200)
        expect(lanSplitRes.headers.get("x-oa-backend")).toBe("split-lan-s0")
        expect(lanSplitRes.headers.get("x-openagents-served-tier")).toBe("bare-metal")
      } finally {
        await dispose()
      }
    },
    20_000
  )

  it.runIf(Boolean(process.env["OA_LIVE_TPU_DEEPSEEK_URL"]))(
    "streams live openagents/psionic-deepseek-v41-1214 with OpenAI tools through oa-fleet-router Plane 2, refuses --zdr/@tier:tee/@private, and reports live /status telemetry",
    async () => {
      const liveUrl = (process.env["OA_LIVE_TPU_DEEPSEEK_URL"] ?? "").trim()
      const liveToken = (process.env["OA_LIVE_TPU_DEEPSEEK_TOKEN"] ?? "").trim()
      const prevUrl = process.env["OA_TPU_DEEPSEEK_URL"]
      const prevTok = process.env["OA_TPU_DEEPSEEK_TOKEN"]
      const prevUp = process.env["OA_STATUS_UPSTREAM_URL"]
      process.env["OA_TPU_DEEPSEEK_URL"] = liveUrl
      process.env["OA_TPU_DEEPSEEK_TOKEN"] = liveToken
      process.env["OA_STATUS_UPSTREAM_URL"] = "off"

      const env: Record<string, string | undefined> = {
        OA_TPU_DEEPSEEK_URL: liveUrl,
        OA_TPU_DEEPSEEK_TOKEN: liveToken,
        OA_STATUS_UPSTREAM_URL: "off",
        OA_PSIONIC_SALT_SECRET: "live-ds41f-e2e-salt-secret-2026"
      }
      const backends = buildFleetBackendsFromEnv(env)
      const fleetRouter = new OaFleetRouter({ backends })
      const pooled = createPooledUpstreamClient()
      const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const swarmXp = SwarmXpRewardsService.make(creditLedger)
      const desktopHostHub = DesktopHostHub.makeMemory()
      const surgeryLayer = BehavioralSurgeryMarketplaceService.layerFromEnv.pipe(
        Layer.provideMerge(ActionInvokeService.layerMemory)
      )
      const meshService = await Effect.runPromise(
        Effect.gen(function*() {
          const surgeryMarketplace = yield* BehavioralSurgeryMarketplaceService
          return yield* MeshService.makeEffect({
            creditLedger,
            swarmXp,
            desktopHostHub,
            surgeryMarketplace
          })
        }).pipe(Effect.provide(surgeryLayer))
      )
      const authLayer = Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: SECRET,
          apiTokens: new Map(),
          defaultDevAccount: "dev_local",
          meshApiKeyVerifier: meshService.asApiKeyVerifier()
        })
      )
      const sharedDeps = Layer.mergeAll(
        authLayer,
        Layer.succeed(MeshService, meshService),
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(DesktopHostHub, desktopHostHub)
      )
      const routerLayer = Layer.mergeAll(
        makeInferenceRoutes({ env, pooledClient: pooled, fleetRouter }),
        HttpServer.layerServices
      ).pipe(Layer.provide(sharedDeps))
      const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

      try {
        await Effect.runPromise(
          creditLedger.grantCredits!({
            accountId: "wos_ds41f_e2e",
            grantId: "grant_ds41f_e2e",
            amountMicros: 25_000_000,
            expiresAtMs: Date.now() + 86_400_000,
            reason: "live_tpu_e2e"
          })
        )
        const bearer = makeWorkOsBearer("wos_ds41f_e2e")

        // 1. Streaming POST /api/v1/chat/completions with OpenAI tools -> Plane 2 TPU
        const streamRes = await handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: bearer },
            body: JSON.stringify({
              model: "openagents/psionic-deepseek-v41-1214",
              stream: true,
              temperature: 0.0,
              max_tokens: 160,
              reasoning_effort: "none",
              tools: [
                {
                  type: "function",
                  function: {
                    name: "get_weather",
                    description: "Get weather for a city",
                    parameters: {
                      type: "object",
                      properties: { city: { type: "string" } },
                      required: ["city"]
                    }
                  }
                }
              ],
              messages: [{ role: "user", content: "Call get_weather for Austin, Texas right now." }]
            })
          })
        )
        const xBackend = streamRes.headers.get("x-oa-backend") ?? ""
        const xTiming = streamRes.headers.get("x-oa-timing") ?? ""
        const sseText = await streamRes.text()
        expect(streamRes.status).toBe(200)
        expect(xBackend).toContain("oa-serve-deepseek")
        expect(xTiming).toContain("plane=2")
        expect(sseText).toContain("data: [DONE]")
        expect(sseText).toContain("get_weather")
        expect(sseText).not.toContain("｜DSML｜")
        expect(sseText).not.toContain("<think>")
        // eslint-disable-next-line no-console
        console.info(`[live-gateway-e2e] PASS SSE: X-OA-Backend=${xBackend} X-OA-Timing=${xTiming}`)

        // 2. Plane 2 non-TEE isolation refusals (--zdr, @tier:tee, @private)
        const zdrRes = await handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: bearer },
            body: JSON.stringify({
              model: "openagents/psionic-deepseek-v41-1214",
              zdr: true,
              messages: [{ role: "user", content: "hi" }]
            })
          })
        )
        const zdrBody = await zdrRes.text()
        expect(zdrRes.status).toBe(503)
        expect(zdrBody).toContain("zdr_unavailable")

        const teeRes = await handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: bearer },
            body: JSON.stringify({
              model: "openagents/psionic-deepseek-v41-1214@tier:tee",
              messages: [{ role: "user", content: "hi" }]
            })
          })
        )
        expect(teeRes.status).toBe(422)

        const privRes = await handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json", authorization: bearer },
            body: JSON.stringify({
              model: "openagents/psionic-deepseek-v41-1214@private",
              messages: [{ role: "user", content: "hi" }]
            })
          })
        )
        expect(privRes.status).toBe(404)

        // 3. /status live telemetry snapshot
        const snap = await Effect.runPromise(
          Effect.gen(function*() {
            const svc = yield* StatusTelemetryService
            return yield* svc.getSnapshot({ window: "live", viewerAccountId: "wos_ds41f_e2e" })
          }).pipe(Effect.provide(StatusTelemetryServiceLive.pipe(Layer.provide(sharedDeps))))
        )
        const dsDev = snap.devices.find((d) => d.modelFamily === "deepseek_v41" && d.plane === 2)
        expect(dsDev).toBeDefined()
        expect(dsDev?.online).toBe(true)
        expect(dsDev?.hardwareClass).toContain("TPU")
        // eslint-disable-next-line no-console
        console.info(
          `[live-gateway-e2e] PASS /status: nodeId=${dsDev?.nodeId} plane=${dsDev?.plane} hw=${dsDev?.hardwareClass} family=${dsDev?.modelFamily} online=${dsDev?.online} slots=${dsDev?.activeSlots}/${dsDev?.maxSlots}`
        )
      } finally {
        if (prevUrl === undefined) delete process.env["OA_TPU_DEEPSEEK_URL"]
        else process.env["OA_TPU_DEEPSEEK_URL"] = prevUrl
        if (prevTok === undefined) delete process.env["OA_TPU_DEEPSEEK_TOKEN"]
        else process.env["OA_TPU_DEEPSEEK_TOKEN"] = prevTok
        if (prevUp === undefined) delete process.env["OA_STATUS_UPSTREAM_URL"]
        else process.env["OA_STATUS_UPSTREAM_URL"] = prevUp
        await dispose()
        await pooled.close()
      }
    },
    120_000
  )

  it("admits P3_offline_eval_rsi onto idle (<65% load, queueDepth=0) PQ4A, PQ4A-Confidential, and DeepSeek V4.1 1214 planes, backs off with 429 when busy, blocks confidential_silicon from Plane 2, and computes exact USD-micro token charges (#14716)", () => {
    const env = {
      OA_CONFIDENTIAL_QWEN4_URLS: "oa-conf-h100=http://127.0.0.1:19801/v1/chat/completions",
      OA_CONFIDENTIAL_QWEN4_TOKEN: "conf_tok",
      OA_TPU_US_URLS: "oa-serve-us=http://127.0.0.1:19802/v1/chat/completions",
      OA_TPU_DEEPSEEK_URLS: "oa-serve-deepseek=http://127.0.0.1:19803/v1/chat/completions",
      OA_TPU_TOKEN: "tpu_tok",
      OA_PSIONIC_MODEL_MERKLE_ROOT: CANONICAL_MERKLE_ROOT
    }
    const router = new OaFleetRouter({
      backends: buildFleetBackendsFromEnv(env),
      expectedModelMerkleRoot: CANONICAL_MERKLE_ROOT
    })

    // 1. Mark all three planes healthy & idle (load < 65%, queueDepth == 0)
    router.applyHealthSnapshot("oa-conf-h100", {
      healthy: true,
      activeSlots: 10,
      maxSlots: 100,
      queueDepth: 0,
      wakingFromBackfill: false
    })
    router.applyHealthSnapshot("oa-serve-us", {
      healthy: true,
      activeSlots: 64,
      maxSlots: 100,
      queueDepth: 0,
      wakingFromBackfill: false
    })
    router.applyHealthSnapshot("oa-serve-deepseek", {
      healthy: true,
      activeSlots: 30,
      maxSlots: 100,
      queueDepth: 0,
      wakingFromBackfill: false,
      modelFamily: "deepseek_v41"
    })

    // 1a. `openagents/pq4a` (`standard_zdr`) routes cleanly at 64% TPU load (`< 65%`)
    const idlePq4a = router.selectRoutePlan({
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 4_096,
      affinityKey: "rsi-p1-explorer",
      modelFamily: "qwen4",
      priority: "P3_offline_eval_rsi"
    })
    expect(idlePq4a.ok).toBe(true)
    expect(idlePq4a.candidates[0]?.backend.id).toBe("oa-serve-us")
    expect(idlePq4a.candidates[0]?.plane).toBe(2)

    // 1b. `openagents/pq4a-confidential` (`confidential_silicon`) routes cleanly to Plane 1 TEE GPU
    const confPolicy = resolveRsiConfidentialityModelPolicy("confidential_silicon")
    expect(confPolicy.allowPlane2NonTee).toBe(false)
    expect(confPolicy.explorerModel).toBe("openagents/pq4a-confidential")
    expect(confPolicy.proposerDeepModel).toBe("openagents/pq4a-confidential")

    const idlePq4aConf = router.selectRoutePlan({
      requireTee: confPolicy.requireTee,
      requireZdr: confPolicy.requireZdr,
      effectiveMinTier: "tee",
      minAtLevel: confPolicy.minAtLevel,
      estimatedPromptTokens: 8_192,
      affinityKey: "rsi-conf-proposer",
      modelFamily: "qwen4",
      priority: "P3_offline_eval_rsi"
    })
    expect(idlePq4aConf.ok).toBe(true)
    expect(idlePq4aConf.candidates.every((c) => c.plane === 1)).toBe(true)
    expect(idlePq4aConf.candidates[0]?.backend.id).toBe("oa-conf-h100")

    // 1c. `openagents/psionic-deepseek-v41-1214` (`standard_zdr`) routes cleanly to Plane 2 DeepSeek TPU
    const stdPolicy = resolveRsiConfidentialityModelPolicy("standard_zdr")
    expect(stdPolicy.allowPlane2NonTee).toBe(true)
    expect(stdPolicy.proposerDeepModel).toBe("openagents/psionic-deepseek-v41-1214")

    const idleDeepSeek = router.selectRoutePlan({
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 8_192,
      affinityKey: "rsi-p2-deepseek",
      modelFamily: "deepseek_v41",
      priority: "P3_offline_eval_rsi"
    })
    expect(idleDeepSeek.ok).toBe(true)
    expect(idleDeepSeek.candidates[0]?.backend.id).toBe("oa-serve-deepseek")
    expect(idleDeepSeek.candidates[0]?.plane).toBe(2)

    // 2. `confidential_silicon` (`requireTee` / `requireZdr`) NEVER routes onto Plane 2 `psionic-deepseek-v41-1214`
    const forbiddenDeepSeekOnConf = router.selectRoutePlan({
      requireTee: confPolicy.requireTee,
      requireZdr: confPolicy.requireZdr,
      effectiveMinTier: "tee",
      minAtLevel: confPolicy.minAtLevel,
      estimatedPromptTokens: 4_096,
      affinityKey: "rsi-conf-ds-attempt",
      modelFamily: "deepseek_v41",
      priority: "P3_offline_eval_rsi"
    })
    expect(forbiddenDeepSeekOnConf.ok).toBe(false)
    expect(forbiddenDeepSeekOnConf.errorStatus).toBe(422)
    expect(forbiddenDeepSeekOnConf.errorCode).toBe("min_tier_unsatisfied")

    // 3. High interactive load (>= 65%) or non-zero queueDepth triggers 429 priority_rejected backoff
    router.applyHealthSnapshot("oa-conf-h100", {
      healthy: true,
      activeSlots: 65,
      maxSlots: 100,
      queueDepth: 0,
      wakingFromBackfill: false
    })
    router.applyHealthSnapshot("oa-serve-us", {
      healthy: true,
      activeSlots: 70,
      maxSlots: 100,
      queueDepth: 0,
      wakingFromBackfill: false
    })
    router.applyHealthSnapshot("oa-serve-deepseek", {
      healthy: true,
      activeSlots: 20,
      maxSlots: 100,
      queueDepth: 2,
      wakingFromBackfill: false,
      modelFamily: "deepseek_v41"
    })

    const busyPq4a = router.selectRoutePlan({
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 4_096,
      affinityKey: "rsi-busy-pq4a",
      modelFamily: "qwen4",
      priority: "P3_offline_eval_rsi"
    })
    expect(busyPq4a.ok).toBe(false)
    expect(busyPq4a.errorStatus).toBe(429)
    expect(busyPq4a.errorCode).toBe("priority_rejected")

    const busyDeepSeek = router.selectRoutePlan({
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 4_096,
      affinityKey: "rsi-queued-ds",
      modelFamily: "deepseek_v41",
      priority: "P3_offline_eval_rsi"
    })
    expect(busyDeepSeek.ok).toBe(false)
    expect(busyDeepSeek.errorStatus).toBe(429)
    expect(busyDeepSeek.errorCode).toBe("priority_rejected")

    expect(
      admitRsiIdleEval({
        nodeTier: "tpu_us",
        healthy: true,
        reqIsPrivate: false,
        reqRequireZdr: false,
        reqMinAtLevel: 1,
        estimatedCtx: 4_096,
        nodeMaxCtx: 32_768,
        nodeLoadPct: 20,
        queueDepth: 0,
        wakingFromBackfill: true,
        ownerAllowlisted: false,
        peerAtLevel: 1,
        peerZdrCapable: false,
        peerStrikes: 0
      })
    ).toBe("refuse_rsi_busy")

    // 4. Exact `computeInferenceCostMicros` & `summarizeRsiUsageSteps` USD-micro shift billing
    const summary = summarizeRsiUsageSteps([
      {
        principal: "P1_explorer",
        model: "openagents/pq4a",
        inputTokens: 100_000,
        outputTokens: 10_000,
        cachedInputTokens: 50_000
      },
      {
        principal: "P2_proposer",
        model: "openagents/psionic-deepseek-v41-1214",
        inputTokens: 50_000,
        outputTokens: 5_000
      },
      {
        principal: "P3_judge",
        model: "openagents/pq4a-confidential",
        inputTokens: 100_000,
        outputTokens: 5_000
      }
    ])
    const expectedPq4a = computeInferenceCostMicros({
      model: "openagents/pq4a",
      inputTokens: 100_000,
      outputTokens: 10_000,
      cachedInputTokens: 50_000
    })
    const expectedDeepSeek = computeInferenceCostMicros({
      model: "openagents/psionic-deepseek-v41-1214",
      inputTokens: 50_000,
      outputTokens: 5_000
    })
    const expectedConf = computeInferenceCostMicros({
      model: "openagents/pq4a-confidential",
      inputTokens: 100_000,
      outputTokens: 5_000
    })
    expect(expectedPq4a).toBe(2_430) // 50k*$0.0216 + 50k*$0.00108 + 10k*$0.1296 = 1080 + 54 + 1296 = 2430 micros
    expect(expectedDeepSeek).toBe(6_300) // 50k*$0.09 + 5k*$0.36 = 4500 + 1800 = 6300 micros
    expect(expectedConf).toBe(3_510) // 100k*$0.027 + 5k*$0.162 = 2700 + 810 = 3510 micros
    expect(summary.totalInferenceCostUsdMicros).toBe(12_240)
    expect(summary.totalInputTokens).toBe(250_000)
    expect(summary.totalOutputTokens).toBe(20_000)
    expect(summary.totalCachedInputTokens).toBe(50_000)
  })

  it("routes Confidential DeepSeek-V4.1-Flash-1214 PP=4 Exact and Maya-S TEE tiers with strict Zero Downgrade (#14713, #14714)", () => {
    const backends = buildFleetBackendsFromEnv({
      OA_CONFIDENTIAL_DEEPSEEK_URL: "https://136-79-149-96.sslip.io",
      OA_CONFIDENTIAL_DEEPSEEK_TOKEN: "tok-pp4",
      OA_CONFIDENTIAL_DEEPSEEK_MAYA_URL: "https://136-79-162-42.sslip.io",
      OA_CONFIDENTIAL_DEEPSEEK_MAYA_TOKEN: "tok-maya",
      OA_TPU_DEEPSEEK_URL: "http://10.142.0.10:8080",
      OA_TPU_DEEPSEEK_TOKEN: "tok-tpu"
    })

    const pp4 = backends.find((b) => b.id === "oa-conf-ds41-h100-0")
    const maya = backends.find((b) => b.id === "oa-conf-ds41-maya-0")
    const tpu = backends.find((b) => b.modelFamily === "deepseek_v41" && b.tier === "tpu_us")
    expect(pp4?.tier).toBe("tee_gpu")
    expect(pp4?.modelFamily).toBe("deepseek_v41")
    expect(pp4?.token).toBe("tok-pp4")
    expect(maya?.tier).toBe("tee_gpu")
    expect(maya?.modelFamily).toBe("deepseek_v41_maya")
    expect(maya?.token).toBe("tok-maya")
    expect(tpu?.tier).toBe("tpu_us")

    const router = new OaFleetRouter({ backends })

    // 1. Default non-TEE DeepSeek-V4.1 routes to Plane 2 TPU
    const openPlan = router.selectRoutePlan({
      modelFamily: "deepseek_v41",
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 512,
      affinityKey: "ds-open"
    })
    expect(openPlan.ok).toBe(true)
    if (openPlan.ok) {
      expect(openPlan.candidates[0]?.backend.tier).toBe("tpu_us")
    }

    // 2. DeepSeek-V4.1 with zdr:true / @tier:tee routes strictly to Plane 1 PP=4 Exact TEE (never TPU or lossy Maya-S)
    const exactTeePlan = router.selectRoutePlan({
      modelFamily: "deepseek_v41",
      requireTee: true,
      requireZdr: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 2048,
      affinityKey: "ds-tee-exact"
    })
    expect(exactTeePlan.ok).toBe(true)
    if (exactTeePlan.ok) {
      expect(exactTeePlan.candidates.map((c) => c.backend.id)).toEqual(["oa-conf-ds41-h100-0"])
    }

    // 3. Explicit Maya-S Confidential model routes strictly to Plane 1 Maya-S TEE
    const mayaTeePlan = router.selectRoutePlan({
      modelFamily: "deepseek_v41_maya",
      requireTee: true,
      requireZdr: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 2048,
      affinityKey: "ds-tee-maya"
    })
    expect(mayaTeePlan.ok).toBe(true)
    if (mayaTeePlan.ok) {
      expect(mayaTeePlan.candidates.map((c) => c.backend.id)).toEqual(["oa-conf-ds41-maya-0"])
    }
  })

  it("isolates deepseek_v41_uncensored strictly onto oa-serve-deepseek-1 without cross-routing stock DeepSeek or TEE", () => {
    const backends = buildFleetBackendsFromEnv({
      OA_CONFIDENTIAL_DEEPSEEK_URL: "https://136-79-149-96.sslip.io",
      OA_CONFIDENTIAL_DEEPSEEK_TOKEN: "tok-pp4",
      OA_TPU_DEEPSEEK_URLS: "oa-serve-deepseek=https://34-75-98-211.sslip.io@zone=us-east1-b@slots=3@max_ctx=1048576",
      OA_TPU_DEEPSEEK_TOKEN: "tok-tpu",
      OA_TPU_DEEPSEEK_UNCENSORED_URLS:
        "oa-serve-deepseek-1=https://34-9-32-112.sslip.io@zone=us-central1-a@slots=3@max_ctx=1048576",
      OA_TPU_DEEPSEEK_UNCENSORED_TOKEN: "tok-tpu-unc"
    })

    const uncTpu = backends.find((b) => b.id === "oa-serve-deepseek-1")
    expect(uncTpu?.tier).toBe("tpu_us")
    expect(uncTpu?.modelFamily).toBe("deepseek_v41_uncensored")
    expect(uncTpu?.token).toBe("tok-tpu-unc")

    const router = new OaFleetRouter({ backends })

    const uncPlan = router.selectRoutePlan({
      modelFamily: "deepseek_v41_uncensored",
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 2048,
      affinityKey: "ds-unc"
    })
    expect(uncPlan.ok).toBe(true)
    if (uncPlan.ok) {
      expect(uncPlan.candidates.map((c) => c.backend.id)).toEqual(["oa-serve-deepseek-1"])
    }

    const stockPlan = router.selectRoutePlan({
      modelFamily: "deepseek_v41",
      requireTee: false,
      effectiveMinTier: "auto",
      estimatedPromptTokens: 2048,
      affinityKey: "ds-stock"
    })
    expect(stockPlan.ok).toBe(true)
    if (stockPlan.ok) {
      expect(stockPlan.candidates.map((c) => c.backend.id)).not.toContain("oa-serve-deepseek-1")
    }

    const uncTeePlan = router.selectRoutePlan({
      modelFamily: "deepseek_v41_uncensored",
      requireTee: true,
      requireZdr: true,
      effectiveMinTier: "tee",
      estimatedPromptTokens: 2048,
      affinityKey: "ds-unc-tee"
    })
    expect(uncTeePlan.ok).toBe(false)
    expect(uncTeePlan.errorStatus).toBe(422)
    expect(uncTeePlan.errorCode).toBe("min_tier_unsatisfied")
  })
})
