import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  DEV_SEED_ACCOUNT_ID,
  DEV_SEED_APPROVAL_THREAD_ID,
  DEV_SEED_DONE_THREAD_1_ID,
  DEV_SEED_DONE_THREAD_2_ID,
  DEV_SEED_LONG_THREAD_ID,
  DEV_SEED_NPUB,
  DEV_SEED_PROJECT_ID,
  DEV_SEED_TEAM_MEMBER_ACCOUNT_ID,
  DEV_SEED_WORKING_THREAD_ID,
  isSeededTestAccountId,
  signDevSeedNip98Event
} from "@openagentsinc/shared/dev-seed-fixture.ts"
import { verifyNip98AuthHeader } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  assertDevSeedFixtureAllowed,
  DevSeedFixtureForbiddenError,
  seedLocalDevFixture
} from "../server/devSeedFixtureHelpers.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { NostrIdentityService } from "../server/NostrIdentityService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamDocStore } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { UrlReaderService } from "../server/UrlReaderService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { McpGatewayServicesLive } from "../mcp/GatewayRoutes.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"

describe("DevSeedFixture production guard, NIP-98 auth & visitor exclusion", () => {
  it("stays disabled by default and refuses production, Vercel, Cloud Run, Convex, and WorkOS envs", () => {
    assert.isFalse(assertDevSeedFixtureAllowed({}))
    assert.isFalse(assertDevSeedFixtureAllowed({ OA_DEV_SEED_FIXTURE: "0" }))
    assert.isTrue(assertDevSeedFixtureAllowed({ NODE_ENV: "development", OA_DEV_SEED_FIXTURE: "1" }))

    const forbiddenEnvs: ReadonlyArray<Record<string, string>> = [
      { NODE_ENV: "production", OA_DEV_SEED_FIXTURE: "1" },
      { VERCEL_ENV: "production", OA_DEV_SEED_FIXTURE: "1" },
      { VERCEL: "1", OA_DEV_SEED_FIXTURE: "1" },
      { K_SERVICE: "oa-web-prod", OA_DEV_SEED_FIXTURE: "1" },
      { NODE_ENV: "development", CONVEX_URL: "https://prod.convex.cloud", OA_DEV_SEED_FIXTURE: "1" },
      { NODE_ENV: "development", OA_CONVEX_URL: "https://prod.convex.cloud", OA_DEV_SEED_FIXTURE: "1" },
      { NODE_ENV: "development", VITE_CONVEX_URL: "https://prod.convex.cloud", OA_DEV_SEED_FIXTURE: "1" },
      { NODE_ENV: "development", WORKOS_API_KEY: "sk_live_forbidden", OA_DEV_SEED_FIXTURE: "1" },
      { NODE_ENV: "development", OA_WORKOS_API_KEY: "sk_live_forbidden", OA_DEV_SEED_FIXTURE: "1" }
    ]

    for (const env of forbiddenEnvs) {
      assert.throws(() => assertDevSeedFixtureAllowed(env), DevSeedFixtureForbiddenError)
    }
  })

  it("authenticates the deterministic test user via real BIP-340 Schnorr NIP-98 with zero bypass", () => {
    const url = "http://127.0.0.1:4321/api/auth/nostr/nip98"
    const nowMs = 1_796_680_000_000
    const event = signDevSeedNip98Event({ method: "POST", url, nowMs })
    const header = `Nostr ${Buffer.from(JSON.stringify(event), "utf8").toString("base64")}`

    const verified = verifyNip98AuthHeader(header, {
      expectedMethod: "POST",
      expectedUrl: url,
      nowMs
    })
    assert.isNotNull(verified)
    assert.strictEqual(`npub_${verified!.pubkey.slice(0, 16)}`, DEV_SEED_ACCOUNT_ID)
    assert.strictEqual(verified!.npub, DEV_SEED_NPUB)
  })

  it("excludes seeded test accounts from visitor and usage logs", () => {
    assert.isTrue(isSeededTestAccountId(DEV_SEED_ACCOUNT_ID))
    assert.isTrue(isSeededTestAccountId(DEV_SEED_TEAM_MEMBER_ACCOUNT_ID))
    assert.isTrue(isSeededTestAccountId("acct_ui_shots_ephemeral"))
    assert.isFalse(isSeededTestAccountId("acct_real_customer_01"))
    assert.isFalse(isSeededTestAccountId(""))
    assert.isFalse(isSeededTestAccountId(null))

    const reader = UrlReaderService.make({})
    const summary = reader.getUsageSummary(DEV_SEED_ACCOUNT_ID)
    assert.strictEqual(summary.calls, 0)
  })

  it.effect("seeds realistic team, 5 mixed-state project threads, long transcript, doc, $48.72 credits, and connector in memory", () => {
    const BaseStores = Layer.mergeAll(
      EnvironmentStore.layerMemory,
      GitHubConnectionStore.layerMemory,
      CreditLedgerService.layerMemory(),
      WorkOSService.layerDisabled,
      WorkerBackend.layerUnattached(),
      WorkspaceService.layerAt("/tmp"),
      SessionEventStore.layerMemory,
      Layer.mergeAll(ProjectWorkspaceStore.layerMemory, TeamDocStore.layerMemory).pipe(
        Layer.provideMerge(TeamProjectStore.layerMemory)
      )
    )

    const WithGitHub = GitHubPrService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(BaseStores, McpGatewayServicesLive))
    )

    const RuntimeLayer = AgentRuntimeStore.layerMemory().pipe(Layer.provideMerge(WithGitHub))
    const IdentityLayer = NostrIdentityService.layerLive.pipe(Layer.provideMerge(RuntimeLayer))
    const HubLayer = SessionHub.layer.pipe(Layer.provideMerge(IdentityLayer))
    const FullLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(HubLayer))

    return Effect.gen(function*() {
      const seeded = yield* seedLocalDevFixture
      assert.strictEqual(seeded.accountId, DEV_SEED_ACCOUNT_ID)
      assert.strictEqual(seeded.projectId, DEV_SEED_PROJECT_ID)

      const workspaceStore = yield* ProjectWorkspaceStore
      const bundle = yield* workspaceStore.getWorkspace(DEV_SEED_ACCOUNT_ID, DEV_SEED_PROJECT_ID)
      assert.isNotNull(bundle)
      assert.strictEqual(bundle!.threads.length, 5)

      const ids = bundle!.threads.map((t) => t.conversationId)
      assert.includeMembers(ids, [
        DEV_SEED_WORKING_THREAD_ID,
        DEV_SEED_LONG_THREAD_ID,
        DEV_SEED_APPROVAL_THREAD_ID,
        DEV_SEED_DONE_THREAD_1_ID,
        DEV_SEED_DONE_THREAD_2_ID
      ])

      const states = new Set(bundle!.threads.map((t) => t.triageState))
      assert.isTrue(states.has("working"))
      assert.isTrue(states.has("waiting_on_user"))
      assert.isTrue(states.has("ready_for_review"))
      assert.isTrue(states.has("resolved"))

      const enabledConnectors = bundle!.connectors.filter((c) => c.enabled)
      assert.strictEqual(enabledConnectors.length, 1)

      const creditLedger = yield* CreditLedgerService
      const credits = yield* creditLedger.getAccountSummary(DEV_SEED_ACCOUNT_ID)
      assert.strictEqual(credits.balanceUsdMicros, 48_720_000)

      const docStore = yield* TeamDocStore
      const doc = yield* docStore.get(DEV_SEED_ACCOUNT_ID, seeded.docId)
      assert.isNotNull(doc)
      assert.strictEqual(doc!.title, "Harbor Release Checklist")

      const hub = yield* SessionHub
      const snap = yield* hub.getSnapshot(DEV_SEED_LONG_THREAD_ID, {
        accountId: DEV_SEED_ACCOUNT_ID
      })
      assert.isAbove(snap.messages.length, 8)
      assert.isNotNull(snap.pendingPermit)
      assert.isTrue(snap.pendingPermit!.question)
    }).pipe(Effect.provide(FullLayer))
  })
})
