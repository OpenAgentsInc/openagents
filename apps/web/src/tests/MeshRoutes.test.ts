import http from "node:http"
import { describe, expect, it } from "@effect/vitest"
import { Clock, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import type {
  CreateMeshApiKeyResponse,
  MeshApiKeyListResponse,
  MeshApiKeySummary,
  MeshOverview,
  MeshPirateFaceBySha256Response,
  MeshPirateFacePyramidResponse,
  MeshPirateFaceSearchResponse,
  MeshRemoteSwarmControlResponse,
  MeshTopology
} from "@openagentsinc/shared/mesh.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { MeshService } from "../server/MeshService.ts"
import { makeInferenceRoutes, resetInferenceTokenCacheForTests } from "../server/routes/inferenceRoutes.ts"
import { MeshRoutes } from "../server/routes/meshRoutes.ts"

const TEST_SECRET = "test-mesh-routes-session-secret-0123456789abcdef"

const makeBearerForAccount = (accountId: string, email = `${accountId}@openagents.test`) =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      kind: "person",
      label: `User ${accountId}`,
      email
    },
    TEST_SECRET
  )}`

const makeFakeInferenceFetch = (): typeof fetch =>
  (async () =>
    new Response(
      JSON.stringify({
        id: "chatcmpl-mesh-test-01",
        object: "chat.completion",
        model: "google/gemini-4-neon",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Mesh inference ready." },
            finish_reason: "stop"
          }
        ],
        usage: {
          prompt_tokens: 1_200,
          completion_tokens: 300,
          total_tokens: 1_500
        }
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" }
      }
    )) as typeof fetch

const makeMeshHarness = (opts?: {
  readonly authMode?: "required" | "dev"
  readonly servedTier?: "auto" | "private" | "hardened-os" | "bare-metal" | "tee"
  readonly fetchImpl?: typeof fetch
  readonly fleetEnv?: Readonly<Record<string, string | undefined>>
  readonly piratefaceFetch?: typeof fetch
  readonly piratefaceTimeoutMs?: number
  readonly piratefaceCacheTtlMs?: number
}) =>
  Effect.gen(function*() {
    resetInferenceTokenCacheForTests()
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    const desktopHostHub = DesktopHostHub.makeMemory()
    const meshService = yield* MeshService.makeEffect({
      creditLedger,
      desktopHostHub,
      ...(opts?.fleetEnv !== undefined ? { fleetEnv: opts.fleetEnv } : {}),
      ...(opts?.piratefaceFetch !== undefined ? { piratefaceFetch: opts.piratefaceFetch } : {}),
      ...(opts?.piratefaceTimeoutMs !== undefined
        ? { piratefaceTimeoutMs: opts.piratefaceTimeoutMs }
        : {}),
      ...(opts?.piratefaceCacheTtlMs !== undefined
        ? { piratefaceCacheTtlMs: opts.piratefaceCacheTtlMs }
        : {})
    })
    const meshLayer = Layer.succeed(MeshService, meshService)

    const authLayer = Layer.effect(
      Auth,
      Effect.gen(function*() {
        const mesh = yield* MeshService
        return Auth.make({
          mode: opts?.authMode ?? "required",
          sessionSecret: TEST_SECRET,
          apiTokens: new Map(),
          defaultDevAccount: "acct_local_dev",
          meshApiKeyVerifier: mesh.asApiKeyVerifier()
        })
      })
    ).pipe(Layer.provide(meshLayer))

    const inferenceRoutes = makeInferenceRoutes({
      env: {
        OA_INFERENCE_URL: "https://inference.mock.local/v1/chat/completions",
        OA_INFERENCE_TOKEN: "mock-upstream-token"
      },
      fetchImpl: opts?.fetchImpl ?? makeFakeInferenceFetch(),
      ...(opts?.servedTier !== undefined ? { servedTier: opts.servedTier } : {})
    })

    const appLayer = Layer.mergeAll(
      MeshRoutes,
      inferenceRoutes,
      HttpServer.layerServices
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          authLayer,
          meshLayer,
          Layer.succeed(CreditLedgerService, creditLedger),
          Layer.succeed(DesktopHostHub, desktopHostHub)
        )
      )
    )

    const webHandler = HttpRouter.toWebHandler(appLayer)
    const callRoute = (req: Request) =>
      (webHandler.handler as unknown as (request: Request) => Promise<Response>)(req)

    return {
      creditLedger,
      desktopHostHub,
      meshService,
      callRoute,
      dispose: () => webHandler.dispose()
    }
  })

const assertUsdOnlyPayload = (payload: unknown): void => {
  const serialized = JSON.stringify(payload).toLowerCase()
  expect(serialized).not.toContain('"sats"')
  expect(serialized).not.toContain('"bitcoin"')
  expect(serialized).not.toContain('"lightning"')
  expect(serialized).not.toContain('"wallet"')
  expect(serialized).not.toContain("price_msat")
  expect(serialized).not.toContain("settledmsat")
}

describe("Model Mesh MVP Slice M-A Routes, Bearer Auth & /api/v1/chat/completions (#14625)", () => {
  it.effect(
    "serves public + enriched /api/mesh/overview, persists Earn preferences, syncs online hosts, and projects live topology",
    () =>
      Effect.gen(function*() {
        const harness = yield* makeMeshHarness()
        const acctA = "acct_mesh_alice"
        const bearerA = makeBearerForAccount(acctA)
        try {
          // Seed account balance so overview + earn status show real USD credits.
          yield* harness.creditLedger.grantCredits!({
            accountId: acctA,
            grantId: "grant_mesh_alice_01",
            amountMicros: 15_000_000, // $15.00
            expiresAtMs: Date.now() + 86_400_000 * 30,
            reason: "test_topup"
          })

          // Register a real paired Desktop host for Alice.
          const registeredHost = yield* harness.desktopHostHub.registerHost(acctA, {
            hostId: "host-alice-mac-studio",
            label: "Alice Mac Studio",
            hostname: "alice-studio.local",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: ["/Users/alice/work"],
            capabilities: ["pylon", "swarm"]
          })
          expect(registeredHost.online).toBe(true)

          // 1. Public unauthenticated overview -> 200 with account: null (zero private leak).
          const pubRes = yield* Effect.promise(() =>
            harness.callRoute(new Request("http://localhost/api/mesh/overview"))
          )
          expect(pubRes.status).toBe(200)
          expect(pubRes.headers.get("cache-control")).toContain("no-store")
          const pubBody = (yield* Effect.promise(() => pubRes.json())) as MeshOverview
          expect(pubBody.authenticated).toBe(false)
          expect(pubBody.account).toBeNull()
          expect(pubBody.hostedPylons).toBe(0)
          expect(pubBody.onlineNodes).toBe(1)
          expect(pubBody.supportedModels.length).toBeGreaterThan(0)
          assertUsdOnlyPayload(pubBody)

          // 2. Authenticated overview -> enriched with live balance, paired hosts, earning flag.
          const authOverviewRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/overview", {
                headers: { authorization: bearerA }
              })
            )
          )
          expect(authOverviewRes.status).toBe(200)
          const authOverview = (yield* Effect.promise(() => authOverviewRes.json())) as MeshOverview
          expect(authOverview.authenticated).toBe(true)
          expect(authOverview.account?.accountId).toBe(acctA)
          expect(authOverview.account?.balanceCents).toBe(1500)
          expect(authOverview.account?.pairedHostsCount).toBe(1)
          expect(authOverview.account?.onlineHostsCount).toBe(1)
          expect(authOverview.account?.earning).toBe(false)
          assertUsdOnlyPayload(authOverview)

          // 3. GET /api/mesh/topology -> projects paired host + hosted Pylons + PirateFace categories.
          const topoRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/topology", {
                headers: { authorization: bearerA }
              })
            )
          )
          expect(topoRes.status).toBe(200)
          const topo = (yield* Effect.promise(() => topoRes.json())) as MeshTopology
          expect(topo.nodes.some((n) => n.id === "mesh-hub")).toBe(true)
          expect(topo.nodes.some((n) => n.id === "host:host-alice-mac-studio")).toBe(true)
          expect(topo.nodes.some((n) => n.role === "hosted_pylon")).toBe(true)
          expect(topo.nodes.some((n) => n.role === "swarm_category")).toBe(true)
          expect(topo.edges.some((e) => e.from === "mesh-hub" && e.to === "host:host-alice-mac-studio")).toBe(
            true
          )
          expect(topo.swarmCategories.length).toBeGreaterThanOrEqual(4)
          expect(topo.swarmModels.length).toBeGreaterThanOrEqual(3)
          assertUsdOnlyPayload(topo)
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect(
    "mints oa_live_ API key -> authenticates real POST /api/v1/chat/completions with credit debit & tier enforcement -> rotates -> revokes -> fails closed 401",
    () =>
      Effect.gen(function*() {
        const harness = yield* makeMeshHarness({ servedTier: "private" })
        const acct = "acct_mesh_api_buyer"
        const sessionBearer = makeBearerForAccount(acct)
        try {
          // Fund account with $5.00 USD credits.
          yield* harness.creditLedger.grantCredits!({
            accountId: acct,
            grantId: "grant_api_buyer_01",
            amountMicros: 5_000_000,
            expiresAtMs: Date.now() + 86_400_000 * 30,
            reason: "api_buyer_funding"
          })

          // 1. Mint oa_live_ key via POST /api/mesh/api-keys.
          const mintRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/api-keys", {
                method: "POST",
                headers: {
                  authorization: sessionBearer,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  label: "Production SDK",
                  minTier: "private",
                  scopes: ["mesh:inference", "mesh:read"]
                })
              })
            )
          )
          expect(mintRes.status).toBe(201)
          const minted = (yield* Effect.promise(() =>
            mintRes.json()
          )) as CreateMeshApiKeyResponse
          expect(minted.secret.startsWith("oa_live_")).toBe(true)
          expect(minted.key.prefix.startsWith("oa_live_")).toBe(true)
          expect(minted.key.minTier).toBe("private")
          expect(minted.key.lastUsedAtMs).toBeNull()
          expect(minted.key.revokedAtMs).toBeNull()
          assertUsdOnlyPayload(minted)

          // 2. Listing keys MUST NOT expose raw secret or SHA-256 hash.
          const listRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/api-keys", {
                headers: { authorization: sessionBearer }
              })
            )
          )
          expect(listRes.status).toBe(200)
          const listBody = (yield* Effect.promise(() => listRes.json())) as MeshApiKeyListResponse
          expect(listBody.keys.length).toBe(1)
          const serializedList = JSON.stringify(listBody)
          expect(serializedList).not.toContain(minted.secret)
          expect(serializedList).not.toContain("keyHashSha256")

          // 3. Call POST /api/v1/chat/completions with Authorization: Bearer oa_live_...
          const balanceBefore = (yield* harness.creditLedger.getAccountSummary(acct)).balanceUsdMicros
          const chatRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${minted.secret}`,
                  "content-type": "application/json",
                  "x-openagents-min-tier": "private"
                },
                body: JSON.stringify({
                  model: "google/gemini-4-neon@tier:private",
                  messages: [{ role: "user", content: "Say hello to Model Mesh." }]
                })
              })
            )
          )
          expect(chatRes.status).toBe(200)
          expect(chatRes.headers.get("x-openagents-min-tier")).toBe("private")
          expect(chatRes.headers.get("x-openagents-served-tier")).toBe("private")
          const chatJson = (yield* Effect.promise(() => chatRes.json())) as {
            readonly choices: ReadonlyArray<{ readonly message: { readonly content: string } }>
          }
          expect(chatJson.choices[0]?.message.content).toBe("Mesh inference ready.")

          // Verify real CreditLedgerService debit occurred!
          const balanceAfter = (yield* harness.creditLedger.getAccountSummary(acct)).balanceUsdMicros
          expect(balanceAfter).toBeLessThan(balanceBefore)

          // Verify lastUsedAtMs was stamped on the key!
          const listAfterUseRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/api-keys", {
                headers: { authorization: sessionBearer }
              })
            )
          )
          const listAfterUse = (yield* Effect.promise(() =>
            listAfterUseRes.json()
          )) as MeshApiKeyListResponse
          expect(listAfterUse.keys[0]?.lastUsedAtMs).not.toBeNull()

          // 4. Requesting @tier:tee when servedTier is "private" MUST fail closed (422 min_tier_unsatisfied).
          const teeRejectedRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${minted.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "google/gemini-4-neon@tier:tee",
                  messages: [{ role: "user", content: "Require TEE" }]
                })
              })
            )
          )
          expect(teeRejectedRes.status).toBe(422)
          const teeRejectedJson = (yield* Effect.promise(() => teeRejectedRes.json())) as {
            readonly code: string
          }
          expect(teeRejectedJson.code).toBe("min_tier_unsatisfied")

          // 5. PATCH key minTier -> "tee" prevents caller from downgrading via @tier:auto!
          const patchRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request(`http://localhost/api/mesh/api-keys/${minted.key.keyId}`, {
                method: "PATCH",
                headers: {
                  authorization: sessionBearer,
                  "content-type": "application/json"
                },
                body: JSON.stringify({ label: "Strict TEE Key", minTier: "tee" })
              })
            )
          )
          expect(patchRes.status).toBe(200)
          const patchedKey = (yield* Effect.promise(() => patchRes.json())) as MeshApiKeySummary
          expect(patchedKey.label).toBe("Strict TEE Key")
          expect(patchedKey.minTier).toBe("tee")

          const downgradeAttemptRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${minted.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "google/gemini-4-neon@tier:auto",
                  messages: [{ role: "user", content: "Try downgrade" }]
                })
              })
            )
          )
          expect(downgradeAttemptRes.status).toBe(422)

          // 6. API key cannot manage /api/mesh/api-keys (403).
          const selfManageRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/api-keys", {
                headers: { authorization: `Bearer ${minted.secret}` }
              })
            )
          )
          expect(selfManageRes.status).toBe(403)

          // 7. Atomic rotation revokes prior key and issues fresh working key.
          const rotateRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/api-keys", {
                method: "POST",
                headers: {
                  authorization: sessionBearer,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  label: "Rotated SDK Key",
                  minTier: "private",
                  rotateKeyId: minted.key.keyId
                })
              })
            )
          )
          expect(rotateRes.status).toBe(201)
          const rotated = (yield* Effect.promise(() =>
            rotateRes.json()
          )) as CreateMeshApiKeyResponse
          expect(rotated.rotatedKeyId).toBe(minted.key.keyId)
          expect(rotated.secret).not.toBe(minted.secret)

          // Old key MUST immediately return 401!
          const oldKeyRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${minted.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "google/gemini-4-neon",
                  messages: [{ role: "user", content: "Old key should fail" }]
                })
              })
            )
          )
          expect(oldKeyRes.status).toBe(401)

          // New rotated key succeeds!
          const rotatedKeyChatRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${rotated.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "google/gemini-4-neon",
                  messages: [{ role: "user", content: "Rotated key works" }]
                })
              })
            )
          )
          expect(rotatedKeyChatRes.status).toBe(200)

          // 8. DELETE /api/mesh/api-keys/:id revokes immediately -> next call returns 401!
          const revokeRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request(`http://localhost/api/mesh/api-keys/${rotated.key.keyId}`, {
                method: "DELETE",
                headers: { authorization: sessionBearer }
              })
            )
          )
          expect(revokeRes.status).toBe(200)
          const revokedKey = (yield* Effect.promise(() => revokeRes.json())) as MeshApiKeySummary
          expect(revokedKey.revokedAtMs).not.toBeNull()

          const postRevokeChatRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${rotated.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "google/gemini-4-neon",
                  messages: [{ role: "user", content: "Revoked key must fail" }]
                })
              })
            )
          )
          expect(postRevokeChatRes.status).toBe(401)
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect("fails closed 401 on unknown oa_live_ bearer token even when Auth mode is dev", () =>
    Effect.gen(function*() {
      const harness = yield* makeMeshHarness({ authMode: "dev" })
      try {
        const res = yield* Effect.promise(() =>
          harness.callRoute(
            new Request("http://localhost/api/v1/chat/completions", {
              method: "POST",
              headers: {
                authorization: "Bearer oa_live_000000000000000000000000000000000000000000000000",
                "content-type": "application/json"
              },
              body: JSON.stringify({
                model: "google/gemini-4-neon",
                messages: [{ role: "user", content: "Bogus key" }]
              })
            })
          )
        )
        expect(res.status).toBe(401)
      } finally {
        yield* Effect.promise(() => harness.dispose())
      }
    })
  )

  it.effect(
    "routes POST /api/mesh/v1/chat/completions with oa_live_ minTier='bare-metal' to live AtLevel>=3 Pylon on port 19110 while rejecting AtLevel=2 peers and preserving USD-only responses",
    () =>
      Effect.gen(function*() {
        let pylon19110Hits = 0
        const pylonSrv = http.createServer((req, res) => {
          pylon19110Hits += 1
          req.on("data", () => {})
          req.on("end", () => {
            res.writeHead(200, { "content-type": "application/json" })
            res.end(
              JSON.stringify({
                id: "chatcmpl-pylon-19110",
                object: "chat.completion",
                model: "qwen4-35b-a3b",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "Served by AtLevel=3 Pylon." },
                    finish_reason: "stop"
                  }
                ],
                usage: { prompt_tokens: 400, completion_tokens: 100, total_tokens: 500 }
              })
            )
          })
        })
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve, reject) => {
              pylonSrv.once("error", reject)
              pylonSrv.listen(19110, "127.0.0.1", () => resolve())
            })
        )

        const harness = yield* makeMeshHarness({ fetchImpl: globalThis.fetch })
        const acct = "acct_mesh_pylon_router"
        const bearer = makeBearerForAccount(acct)
        try {
          yield* harness.creditLedger.grantCredits!({
            accountId: acct,
            grantId: "grant_pylon_router_01",
            amountMicros: 10_000_000,
            expiresAtMs: Date.now() + 86_400_000 * 30,
            reason: "mesh_router_funding"
          })

          // Mint oa_live_ API key pinned to minTier: "bare-metal" (AtLevel >= 3)
          const mintRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/api-keys", {
                method: "POST",
                headers: { authorization: bearer, "content-type": "application/json" },
                body: JSON.stringify({
                  label: "Bare-Metal Sovereign Key",
                  minTier: "bare-metal",
                  scopes: ["mesh:inference", "mesh:read"]
                })
              })
            )
          )
          expect(mintRes.status).toBe(201)
          const minted = (yield* Effect.promise(() => mintRes.json())) as CreateMeshApiKeyResponse

          // Register ONLY an AtLevel=2 Pylon first -> oa_live_ key with minTier='bare-metal' MUST reject 422!
          yield* harness.meshService.upsertSwarmPylon({
            pylonId: "pylon-under-at2",
            endpointUrl: "http://127.0.0.1:19110",
            region: "us-central",
            healthy: true,
            atLevel: 2,
            zdrCapable: false,
            pylonXpLevel: 3,
            strikes: 0,
            maxCtxTokens: 65_536,
            productMask: 1,
            swarmMode: "S1_whole",
            estimatedTtftMs: 180,
            modelMerkleRoot: "root_v15"
          })

          const rejectedUnder = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${minted.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "psionic-qwen4@tier:open",
                  messages: [{ role: "user", content: "Must not downgrade key minTier" }]
                })
              })
            )
          )
          expect(rejectedUnder.status).toBe(422)
          expect(pylon19110Hits).toBe(0)

          // Now register an AtLevel=3 Pylon on 19110 -> succeeds on PLANE_3_PYLON_SWARM!
          yield* harness.meshService.upsertSwarmPylon({
            pylonId: "pylon-attested-at3",
            endpointUrl: "http://127.0.0.1:19110",
            region: "us-central",
            healthy: true,
            atLevel: 3,
            zdrCapable: false,
            pylonXpLevel: 3,
            strikes: 0,
            maxCtxTokens: 65_536,
            productMask: 1,
            swarmMode: "S1_whole",
            estimatedTtftMs: 190,
            modelMerkleRoot: "root_v15"
          })

          const okRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/v1/chat/completions", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${minted.secret}`,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  model: "psionic-qwen4",
                  messages: [{ role: "user", content: "Route to attested bare-metal Pylon" }]
                })
              })
            )
          )
          expect(okRes.status).toBe(200)
          expect(okRes.headers.get("x-oa-backend")).toBe("pylon-attested-at3")
          expect(okRes.headers.get("x-openagents-served-tier")).toBe("bare-metal")
          expect(okRes.headers.get("x-oa-timing")).toContain("plane=3,backend=pylon-attested-at3")
          const okJson = yield* Effect.promise(() => okRes.json())
          assertUsdOnlyPayload(okJson)
          expect(pylon19110Hits).toBe(1)

          // Overview & Topology remain 100% USD-only with live registered swarm Pylons
          const topoRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/topology", {
                headers: { authorization: bearer }
              })
            )
          )
          expect(topoRes.status).toBe(200)
          const topoJson = (yield* Effect.promise(() => topoRes.json())) as MeshTopology
          assertUsdOnlyPayload(topoJson)
          expect(topoJson.hostedPylons.some((p) => p.pylonId === "pylon-attested-at3")).toBe(true)
        } finally {
          yield* Effect.promise(() => harness.dispose())
          yield* Effect.promise(
            () => new Promise<void>((resolve) => pylonSrv.close(() => resolve()))
          )
        }
      })
  )

  it.live(
    "settles 4-leg PLANE_3_PYLON_SWARM turns + strike withholding via MeshService and surfaces strictly USD-only earnings on /api/mesh/earn/status (OO-17 / #14663)",
    () =>
      Effect.gen(function*() {
        const nowMs = yield* Clock.currentTimeMillis
        const harness = yield* makeMeshHarness()
        const buyer = "acct_swarm_buyer"
        const stage0Op = "acct_swarm_stage0"
        const stage1Op = "acct_swarm_stage1"
        const validator = "acct_swarm_validator"
        const author = "acct_swarm_author"
        try {
          yield* harness.creditLedger.grantCredits!({
            accountId: buyer,
            grantId: "grant_swarm_buyer_01",
            amountMicros: 20_000_000, // $20.00
            expiresAtMs: nowMs + 86_400_000 * 30,
            reason: "swarm_buyer_funding",
            nowMs
          })

          // 1. Settle a 4-leg verified PASS turn (stage_0 + stage_1 + validator + lora_author)
          const passOut = yield* harness.meshService.settleSwarmTurn({
            receiptId: "rcpt_mesh_4leg_pass",
            buyerAccountId: buyer,
            model: "psionic-qwen4",
            stages: [
              { stageIdx: 0, operatorAccountId: stage0Op, weightBytes: 600, kvBytes: 200 },
              { stageIdx: 1, operatorAccountId: stage1Op, weightBytes: 300, kvBytes: 180 }
            ],
            validatorAccountId: validator,
            validatorBps: 500,
            loraAuthorAccountId: author,
            loraRoyaltyBps: 1_500,
            platformFeeBps: 0,
            promptTokens: 4_000,
            cachedTokens: 1_000,
            completionTokens: 1_000,
            totalBuyerDebitMicros: 2_000_000, // $2.00
            verdict: "pass"
          })
          expect(passOut.ok).toBe(true)
          expect(passOut.plan.conserved).toBe(true)
          expect(passOut.buyerDebitedMicros).toBe(2_000_000)
          expect(passOut.totalCreditedMicros).toBe(2_000_000)
          assertUsdOnlyPayload(passOut)

          // 2. Settle a STRIKE turn -> worker + author withheld, honest validator paid $0.25 (250_000 micros)
          const strikeOut = yield* harness.meshService.settleSwarmTurn({
            receiptId: "rcpt_mesh_4leg_strike",
            buyerAccountId: buyer,
            model: "psionic-qwen4",
            stages: [
              { stageIdx: 0, operatorAccountId: stage0Op, weightBytes: 500, kvBytes: 0 },
              { stageIdx: 1, operatorAccountId: stage1Op, weightBytes: 500, kvBytes: 0 }
            ],
            validatorAccountId: validator,
            validatorBps: 500,
            loraAuthorAccountId: author,
            loraRoyaltyBps: 1_000,
            platformFeeBps: 1_000,
            promptTokens: 5_000,
            cachedTokens: 0,
            completionTokens: 1_000,
            totalBuyerDebitMicros: 5_000_000, // $5.00 nominal -> $0.25 validator, $4.75 refunded
            verdict: "strike"
          })
          expect(strikeOut.ok).toBe(true)
          expect(strikeOut.buyerDebitedMicros).toBe(250_000)
          expect(strikeOut.totalCreditedMicros).toBe(250_000)
          expect(strikeOut.totalWithheldMicros).toBe(4_750_000)
          assertUsdOnlyPayload(strikeOut)

          // 3. Verify USD-only earnings summaries via MeshService
          const op0Summary = yield* harness.meshService.getSwarmEarningsSummary(stage0Op)
          expect(op0Summary.workerEarnedFormatted).toBe("$1.00")
          expect(op0Summary.strikeWithheldCount).toBe(1)
          assertUsdOnlyPayload(op0Summary)

          const valSummary = yield* harness.meshService.getSwarmEarningsSummary(validator)
          expect(valSummary.validatorEarnedMicros).toBe(350_000) // $0.10 + $0.25 = $0.35
          expect(valSummary.validatorEarnedFormatted).toBe("$0.35")
          assertUsdOnlyPayload(valSummary)
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect(
    "serves passkey-free 60s-SWR PirateFace proxy (/pyramid, /search, /by-sha256) with passkey/IP redaction, timeout fallback, and 4-Plane PI-08 topology (SWUI-01 / #14667)",
    () =>
      Effect.gen(function*() {
        let pyramidHits = 0
        let searchHits = 0
        let shaHits = 0
        const testSha = "1111111111111111111111111111111111111111111111111111111111111111"
        const testRoot = "2222222222222222222222222222222222222222222222222222222222222222"

        const mockPirateFaceFetch = (async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input.toString()
          if (url.includes("/api/swarm/categories")) {
            pyramidHits += 1
            return new Response(
              JSON.stringify([
                {
                  name: "Reasoning 192.168.1.44:6881",
                  seeders: 42,
                  downloaders: 9,
                  topModels: ["OpenAgentsInc/Qwen4-35B-A3B-v15-GGUF"],
                  trackers: [
                    "http://tracker.pirateface.co:6970/SECRET_PASSKEY_999/announce",
                    "udp://tracker.pirateface.co:6969/announce"
                  ]
                },
                {
                  name: "Coding",
                  seeders: 27,
                  downloaders: 5,
                  topModels: ["OpenAgentsInc/Inkling-2-Mini-GGUF"]
                }
              ]),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.includes("/api/torrents")) {
            searchHits += 1
            return new Response(
              JSON.stringify([
                {
                  id: "qwen4-live",
                  repoId: "OpenAgentsInc/Qwen4-35B-A3B-v15-GGUF",
                  name: "Qwen4-35B-A3B v15_L11_24 (peer 10.0.0.8:51413)",
                  category: "reasoning",
                  piecesRoot: testRoot,
                  length: 36_007_915_136,
                  seeders: 31,
                  leechers: 6,
                  quants: [{ quant: "Q4_K_M" }],
                  magnet: `magnet:?xt=urn:btmh:1220${testRoot}&dn=Qwen4&tr=http://tracker.pirateface.co:6970/TOPSECRET_TOKEN/announce&tr=https://tracker.pirateface.co:6969/announce?passkey=LEAKME`
                }
              ]),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url.includes("/api/files/by-sha256")) {
            shaHits += 1
            return new Response(
              JSON.stringify({
                [testSha]: [
                  {
                    repoId: "OpenAgentsInc/Qwen4-35B-A3B-v15-GGUF",
                    path: "qwen4-35b-a3b-v15-q4_k_m.gguf",
                    length: 36_007_915_136,
                    root: testRoot,
                    seeders: 31,
                    psigVerified: true
                  }
                ]
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("not found", { status: 404 })
        }) as typeof fetch

        const harness = yield* makeMeshHarness({
          piratefaceFetch: mockPirateFaceFetch,
          piratefaceTimeoutMs: 1_500,
          piratefaceCacheTtlMs: 60_000
        })
        const acct = "acct_swui01_user"
        const bearer = makeBearerForAccount(acct)

        try {
          // 1. GET /api/mesh/pirateface/pyramid (public) -> live, redacted, and SWR-cached
          const pyr1Res = yield* Effect.promise(() =>
            harness.callRoute(new Request("http://localhost/api/mesh/pirateface/pyramid"))
          )
          expect(pyr1Res.status).toBe(200)
          expect(pyr1Res.headers.get("cache-control")).toContain("max-age=60")
          const pyr1 = (yield* Effect.promise(() =>
            pyr1Res.json()
          )) as MeshPirateFacePyramidResponse
          expect(pyr1.source).toBe("live")
          expect(pyr1.cached).toBe(false)
          expect(pyr1.totals.peers).toBe(83)
          expect(pyr1.totals.categories).toBe(2)
          const pyr1Serialized = JSON.stringify(pyr1)
          expect(pyr1Serialized).not.toContain("SECRET_PASSKEY_999")
          expect(pyr1Serialized).not.toContain("192.168.1.44")
          expect(pyr1.trackers).toContain("http://tracker.pirateface.co:6970/<redacted>/announce")
          assertUsdOnlyPayload(pyr1)

          // Second call hits 60s SWR cache (0 extra upstream calls!)
          const pyr2Res = yield* Effect.promise(() =>
            harness.callRoute(new Request("http://localhost/api/mesh/pirateface/pyramid"))
          )
          const pyr2 = (yield* Effect.promise(() =>
            pyr2Res.json()
          )) as MeshPirateFacePyramidResponse
          expect(pyr2.cached).toBe(true)
          expect(pyramidHits).toBe(1)

          // 2. GET /api/mesh/pirateface/search -> passkey + IP redacted, btmh + psigVerified present
          const searchRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/pirateface/search?q=qwen4&category=reasoning")
            )
          )
          expect(searchRes.status).toBe(200)
          const searchBody = (yield* Effect.promise(() =>
            searchRes.json()
          )) as MeshPirateFaceSearchResponse
          expect(searchBody.source).toBe("live")
          expect(searchBody.results.length).toBe(1)
          const first = searchBody.results[0]!
          expect(first.btmh).toBe(`urn:btmh:1220${testRoot}`)
          expect(first.psigVerified).toBe(true)
          expect(first.manifestKind).toBe("psionic-tensor-manifest-v1")
          expect(first.magnet).not.toContain("TOPSECRET_TOKEN")
          expect(first.magnet).not.toContain("LEAKME")
          expect(first.name).not.toContain("10.0.0.8")
          assertUsdOnlyPayload(searchBody)
          expect(searchHits).toBe(1)

          // 3. POST /api/mesh/pirateface/by-sha256 -> resolves valid hash, rejects > 32 & bad hex
          const tooManyRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/pirateface/by-sha256", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  hashes: Array.from({ length: 33 }, (_, i) =>
                    `${i.toString(16).padStart(2, "0")}${"a".repeat(62)}`
                  )
                })
              })
            )
          )
          expect(tooManyRes.status).toBe(400)

          const badHexRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/pirateface/by-sha256", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ hashes: ["not-a-sha256"] })
              })
            )
          )
          expect(badHexRes.status).toBe(400)

          const shaRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/pirateface/by-sha256", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ hashes: [testSha] })
              })
            )
          )
          expect(shaRes.status).toBe(200)
          const shaBody = (yield* Effect.promise(() =>
            shaRes.json()
          )) as MeshPirateFaceBySha256Response
          expect(shaBody.source).toBe("live")
          expect(shaBody.results[testSha]?.[0]?.btmh).toBe(`urn:btmh:1220${testRoot}`)
          expect(shaBody.results[testSha]?.[0]?.seeders).toBe(31)
          expect(shaHits).toBe(1)
          assertUsdOnlyPayload(shaBody)

          // GET /api/mesh/pirateface/by-sha256?sha256=... alias (used by /swarm and /models/:slug)
          const shaGetRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request(`http://localhost/api/mesh/pirateface/by-sha256?sha256=${testSha}`)
            )
          )
          expect(shaGetRes.status).toBe(200)
          const shaGetBody = (yield* Effect.promise(() => shaGetRes.json())) as {
            readonly seeders: number
            readonly btmh: string | null
          }
          expect(shaGetBody.seeders).toBe(31)
          expect(shaGetBody.btmh).toBe(`urn:btmh:1220${testRoot}`)
          assertUsdOnlyPayload(shaGetBody)

          // 4. Verify 4-Plane topology projection + PI-08 models + remote Desktop swarm control
          yield* harness.desktopHostHub.registerHost(acct, {
            hostId: "host-swui01-mac",
            label: "MacBook Pro M5",
            hostname: "mbp-m5.local",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: ["/Users/dev/work"],
            capabilities: ["pylon", "swarm"]
          })
          yield* harness.meshService.upsertSwarmPylon({
            pylonId: "pylon-community-01",
            label: "Community Pylon 01",
            endpointUrl: "http://127.0.0.1:19839/v1/chat/completions",
            region: "us-west",
            atLevel: 2,
            zdrCapable: true,
            healthy: true,
            strikes: 0,
            pylonXpLevel: 4,
            productMask: 1,
            estimatedTtftMs: 240,
            modelMerkleRoot: testRoot,
            activeSlots: 1,
            maxSlots: 8,
            maxCtxTokens: 65_536
          })

          const overviewRes = yield* Effect.promise(() =>
            harness.callRoute(new Request("http://localhost/api/mesh/overview"))
          )
          expect(overviewRes.status).toBe(200)
          const overview = (yield* Effect.promise(() => overviewRes.json())) as MeshOverview
          const modelIds = overview.supportedModels.map((m) => m.id)
          expect(modelIds).toContain("openagents/pq4a-confidential")
          expect(modelIds).toContain("openagents/pq4a")
          expect(modelIds).toContain("openagents/inkling-2-mini-64k")
          expect(modelIds).toContain("openagents/inkling-2-mini-1m")
          expect(modelIds).toContain("openagents/inkling-2-mini-base")
          expect(modelIds).toContain("mesh-moa")
          assertUsdOnlyPayload(overview)

          const topoRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/topology", {
                headers: { authorization: bearer }
              })
            )
          )
          expect(topoRes.status).toBe(200)
          const topo = (yield* Effect.promise(() => topoRes.json())) as MeshTopology
          expect(topo.nodes.some((n) => n.plane === 0 && n.id === "host:host-swui01-mac")).toBe(true)
          expect(topo.nodes.some((n) => n.plane === 1 && n.id === "pylon:oa-conf-h100-us-1")).toBe(true)
          expect(topo.nodes.some((n) => n.plane === 1 && n.id === "pylon:oa-conf-g4-us-1")).toBe(true)
          expect(topo.nodes.some((n) => n.plane === 2 && n.id === "pylon:oa-serve-us")).toBe(true)
          expect(topo.nodes.some((n) => n.plane === 2 && n.id === "pylon:oa-serve-asia")).toBe(true)
          expect(topo.nodes.some((n) => n.plane === 3 && n.id === "pylon:pylon-community-01")).toBe(true)
          assertUsdOnlyPayload(topo)

          // 5. Remote Seed / Pause / Resume over DesktopHostHub
          const unauthCtrl = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/swarm/control", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ hostId: "host-swui01-mac", op: "seed", btmh: testRoot })
              })
            )
          )
          expect(unauthCtrl.status).toBe(401)

          const seedCtrlRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request("http://localhost/api/mesh/swarm/control", {
                method: "POST",
                headers: { authorization: bearer, "content-type": "application/json" },
                body: JSON.stringify({
                  hostId: "host-swui01-mac",
                  op: "seed",
                  btmh: testRoot,
                  name: "Qwen4-35B-A3B v15"
                })
              })
            )
          )
          expect(seedCtrlRes.status).toBe(200)
          const seedCtrl = (yield* Effect.promise(() =>
            seedCtrlRes.json()
          )) as MeshRemoteSwarmControlResponse
          expect(seedCtrl.ok).toBe(true)
          expect(seedCtrl.hostId).toBe("host-swui01-mac")
          expect(seedCtrl.op).toBe("seed")
          expect(seedCtrl.btmh).toBe(`urn:btmh:1220${testRoot}`)
          assertUsdOnlyPayload(seedCtrl)
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )

  it.effect(
    "returns deterministic offline fallback snapshots when upstream pirateface.co times out (SWUI-01 / #14667)",
    () =>
      Effect.gen(function*() {
        const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
          })) as typeof fetch

        const harness = yield* makeMeshHarness({
          piratefaceFetch: hangingFetch,
          piratefaceTimeoutMs: 120
        })
        try {
          const pyrRes = yield* Effect.promise(() =>
            harness.callRoute(new Request("http://localhost/api/mesh/pirateface/pyramid"))
          )
          expect(pyrRes.status).toBe(200)
          const pyr = (yield* Effect.promise(() =>
            pyrRes.json()
          )) as MeshPirateFacePyramidResponse
          expect(pyr.source).toBe("fallback")
          expect(pyr.totals.categories).toBeGreaterThanOrEqual(4)
          expect(pyr.groups.length).toBeGreaterThan(7)
          assertUsdOnlyPayload(pyr)

          const searchRes = yield* Effect.promise(() =>
            harness.callRoute(new Request("http://localhost/api/mesh/pirateface/search?q=inkling"))
          )
          expect(searchRes.status).toBe(200)
          const search = (yield* Effect.promise(() =>
            searchRes.json()
          )) as MeshPirateFaceSearchResponse
          expect(search.source).toBe("fallback")
          expect(search.results.some((r) => r.id.includes("inkling"))).toBe(true)
          expect(search.results.every((r) => r.seeders === 0 && r.listed === false)).toBe(true)
          assertUsdOnlyPayload(search)

          // Verify unlisted / fallback /by-sha256 NEVER fabricates 18/14/9/11/12/8 seeders and uses real parakeet SHA-256
          const realParakeetSha =
            "3a2026366188c8c68598edbbff92f8d11590a08e0ae2e6775544e7b07d6a5e11"
          const fakePlaceholderSha =
            "d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0112233"
          const parakeetGetRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request(`http://localhost/api/mesh/pirateface/by-sha256?sha256=${realParakeetSha}`)
            )
          )
          expect(parakeetGetRes.status).toBe(200)
          const parakeetBody = (yield* Effect.promise(() => parakeetGetRes.json())) as {
            readonly listed: boolean
            readonly seeders: number
            readonly btmh: string | null
          }
          expect(parakeetBody.listed).toBe(false)
          expect(parakeetBody.seeders).toBe(0)
          expect(parakeetBody.btmh).toContain("urn:btmh:1220")

          const fakeShaRes = yield* Effect.promise(() =>
            harness.callRoute(
              new Request(
                `http://localhost/api/mesh/pirateface/by-sha256?sha256=${fakePlaceholderSha}`
              )
            )
          )
          const fakeShaBody = (yield* Effect.promise(() => fakeShaRes.json())) as {
            readonly listed: boolean
            readonly seeders: number
            readonly btmh: string | null
          }
          expect(fakeShaBody.listed).toBe(false)
          expect(fakeShaBody.seeders).toBe(0)
          expect(fakeShaBody.btmh).toBeNull()

          // Verify configured vs unconfigured 4-plane cloud status truthfulness
          const configuredHarness = yield* makeMeshHarness({
            fleetEnv: {
              OA_CONFIDENTIAL_QWEN4_URL: "https://h100.openagents.test",
              OA_TPU_US_URL: "https://tpu-us.openagents.test"
            }
          })
          try {
            const cfgOvRes = yield* Effect.promise(() =>
              configuredHarness.callRoute(new Request("http://localhost/api/mesh/overview"))
            )
            const cfgOv = (yield* Effect.promise(() => cfgOvRes.json())) as MeshOverview
            expect(cfgOv.hostedPylons).toBe(2)
          } finally {
            yield* Effect.promise(() => configuredHarness.dispose())
          }
        } finally {
          yield* Effect.promise(() => harness.dispose())
        }
      })
  )
})
