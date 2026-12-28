import { memorySha256Hex } from "@openagentsinc/shared/memory-ledger.ts"
import { TURN_STATE_COMPLETED } from "@openagentsinc/shared/turn-recovery.ts"
import { builtInEnvironments } from "@openagentsinc/shared/environments.ts"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import {
  accountsTable,
  revokedSessionsTable,
  streamDeltasTable,
  syncOperationsTable
} from "../server/db/index.ts"
import {
  makeD1AccountsRepository,
  makeD1CreditsRepository
} from "../server/domains/d1-accounts-billing/index.ts"
import { buildEffuseSessionEventStoreApi } from "../server/domains/d2-d3-e2ee-conversations/index.ts"
import {
  makeEnvironmentsRepo,
  makeGitHubVaultRepo,
  makeWebMaintenanceProcedures,
  upsertCatalogRow,
  type EnvironmentSeedPreset
} from "../server/domains/d7-d8-agents-vaults-ops/index.ts"
import {
  createEffuseWebSyncRuntime,
  EffuseWebSyncRuntimeService,
  type SyncAuthenticatedActor
} from "../server/effuseRealtimeRuntime.ts"
import {
  dispatchEffuseSyncRpc,
  SyncRpcHttpError
} from "../server/routes/effuseSyncRpcDispatch.ts"
import { EffuseSyncRpcRoutes } from "../server/routes/effuseSyncRpcRoutes.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"

const INTERNAL_SECRET = "oa-domain-internal-secret-test-32bytes"

const BUILTIN_ENV_PRESETS: ReadonlyArray<EnvironmentSeedPreset> = builtInEnvironments().map((env) => ({
  id: env.id,
  name: env.name,
  description: env.description,
  image: env.image,
  repos: env.repos,
  setupCommand: env.setupCommand,
  isDefault: env.isDefault,
  updatedMs: env.updatedAtMs
}))

const makeActor = (accountId: string, isInternalAdmin = false): SyncAuthenticatedActor => ({
  id: accountId,
  accountId,
  sessionId: `sid_${accountId}`,
  email: `${accountId}@openagents.test`,
  label: accountId,
  isInternalAdmin,
  authMethod: isInternalAdmin ? "internal_secret" : "sync_jwt"
})

async function makeDomainHarness() {
  const runtime = createEffuseWebSyncRuntime({
    env: {
      APP_ENV: "development",
      DATABASE_URL: "sqlite://:memory:",
      OA_INTERNAL_SECRET: INTERNAL_SECRET
    }
  })
  const booted = await Effect.runPromise(runtime.ensureBooted)
  const syncTokens = await Effect.runPromise(
    SyncTokenService.pipe(Effect.provide(SyncTokenService.layerFromEnv))
  )
  runtime.bindAuthServices({ syncTokens })
  const webHandler = HttpRouter.toWebHandler(
    Layer.mergeAll(EffuseSyncRpcRoutes, HttpServer.layerServices).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(EffuseWebSyncRuntimeService, runtime),
          HttpServer.layerServices
        )
      )
    )
  )

  const rpc = async <T = unknown>(
    kind: "query" | "mutate",
    path: string,
    args: Record<string, unknown>,
    actor: SyncAuthenticatedActor
  ): Promise<T> =>
    (await runtime.runEffect(
      dispatchEffuseSyncRpc({
        kind,
        path,
        args,
        actor,
        booted,
        requestOrigin: "https://openagents.test"
      })
    )) as T

  return {
    runtime,
    booted,
    syncTokens,
    rpc,
    fetchRpc: webHandler.handler,
    close: async () => {
      await webHandler.dispose()
      await runtime.close()
    }
  }
}

describe("Effuse SQL domain schema, auth, turns, vaults, fleet, and maintenance", () => {
  it("computes deterministic RFC 6234 SHA-256 hex digests", () => {
    expect(memorySha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    )
    expect(memorySha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    )
  })

  it("rejects unauthenticated sync RPC calls and immediately enforces session sid revocation", async () => {
    const h = await makeDomainHarness()
    try {
      const unauth = await h.fetchRpc(
        new Request("http://localhost/api/sync/query", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: "conversations:list", args: {} })
        })
      )
      expect(unauth.status).toBe(401)

      const minted1 = await Effect.runPromise(
        h.syncTokens.mintSyncToken({
          accountId: "acct_alice",
          authMethod: "session_cookie",
          sessionId: "sid_1",
          email: "alice@example.com",
          label: "Alice"
        })
      )
      const okUpsert = await h.fetchRpc(
        new Request("http://localhost/api/sync/mutate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${minted1.token}`
          },
          body: JSON.stringify({
            path: "accounts:upsertProfile",
            args: { email: "alice@example.com", displayName: "Alice" }
          })
        })
      )
      expect(okUpsert.status).toBe(200)

      await h.rpc(
        "mutate",
        "accounts:revokeSessionInternal",
        { sid: "sid_1", accountId: "acct_alice" },
        makeActor("internal_system", true)
      )

      const revokedRes = await h.fetchRpc(
        new Request("http://localhost/api/sync/query", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${minted1.token}`
          },
          body: JSON.stringify({ path: "conversations:list", args: {} })
        })
      )
      expect(revokedRes.status).toBe(401)

      const minted2 = await Effect.runPromise(
        h.syncTokens.mintSyncToken({
          accountId: "acct_alice",
          authMethod: "session_cookie",
          sessionId: "sid_2",
          email: "alice@example.com",
          label: "Alice"
        })
      )
      const freshRes = await h.fetchRpc(
        new Request("http://localhost/api/sync/query", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${minted2.token}`
          },
          body: JSON.stringify({ path: "conversations:list", args: {} })
        })
      )
      expect(freshRes.status).toBe(200)
    } finally {
      await h.close()
    }
  })

  it("manages conversations CRUD, pinned-first ordering, archive filtering, and ON DELETE CASCADE", async () => {
    const h = await makeDomainHarness()
    try {
      const alice = makeActor("acct_alice")
      await h.rpc("mutate", "conversations:ensure", { externalId: "conv_a", title: "Alpha" }, alice)
      await h.rpc("mutate", "conversations:ensure", { externalId: "conv_b", title: "Beta" }, alice)
      await h.rpc("mutate", "conversations:updateMeta", { externalId: "conv_a", pinned: true }, alice)

      const active = await h.rpc<Array<{ externalId: string }>>("query", "conversations:list", {}, alice)
      expect(active.map((c) => c.externalId)).toEqual(["conv_a", "conv_b"])

      await h.rpc("mutate", "conversations:updateMeta", { externalId: "conv_b", archived: true }, alice)
      const unarchived = await h.rpc<Array<{ externalId: string }>>(
        "query",
        "conversations:list",
        { archived: false },
        alice
      )
      expect(unarchived.map((c) => c.externalId)).toEqual(["conv_a"])

      await h.rpc(
        "mutate",
        "turns:recordStart",
        { conversationId: "conv_a", turnId: "turn_1", request: { task: "hi" } },
        alice
      )
      await h.rpc(
        "mutate",
        "events:appendEvent",
        { conversationId: "conv_a", turnId: "turn_1", kind: "user_message", text: "hello" },
        alice
      )
      await h.rpc(
        "mutate",
        "events:appendStreamDelta",
        { conversationId: "conv_a", turnId: "turn_1", deltaSeq: 1, kind: "text_delta", text: "stream" },
        alice
      )

      const q = h.booted.db.quoteIdent
      await h.runtime.runEffect(
        h.booted.db.exec(
          `DELETE FROM ${q("conversations")} WHERE ${q("account_id")} = ? AND ${q("external_id")} = ?`,
          ["acct_alice", "conv_a"],
          { role: "write" }
        )
      )
      const [remTurns, remEvents, remDeltas] = await h.runtime.runEffect(
        Effect.all([
          h.booted.db.query(`SELECT 1 FROM ${q("turns")} WHERE ${q("conversation_id")} = ?`, ["conv_a"]),
          h.booted.db.query(`SELECT 1 FROM ${q("turn_events")} WHERE ${q("conversation_id")} = ?`, ["conv_a"]),
          h.booted.db.query(`SELECT 1 FROM ${q("stream_deltas")} WHERE ${q("conversation_id")} = ?`, ["conv_a"])
        ])
      )
      expect(remTurns).toHaveLength(0)
      expect(remEvents).toHaveLength(0)
      expect(remDeltas).toHaveLength(0)
    } finally {
      await h.close()
    }
  })

  it("enforces durable turn start, checkpoint blob offload, OCC claim, and local compute exclusion", async () => {
    const h = await makeDomainHarness()
    try {
      const alice = makeActor("acct_alice")
      const admin = makeActor("internal_system", true)
      await expect(
        h.rpc("mutate", "turns:recordStart", { conversationId: "missing", turnId: "t0", request: { task: "x" } }, alice)
      ).rejects.toMatchObject({ status: 404 })

      await h.rpc("mutate", "conversations:ensure", { externalId: "conv_1" }, alice)
      await h.rpc(
        "mutate",
        "turns:recordStart",
        { conversationId: "conv_1", turnId: "turn_cloud", compute: "sandbox", request: { task: "deploy" } },
        alice
      )
      await h.rpc(
        "mutate",
        "turns:recordStart",
        { conversationId: "conv_1", turnId: "turn_local", compute: "local", request: { task: "local" } },
        alice
      )

      const blobMeta = await h.runtime.runEffect(
        h.booted.blobRegistry.putBlob({
          bytes: new TextEncoder().encode("checkpoint-tar-bytes"),
          contentType: "application/octet-stream",
          accountId: "acct_alice"
        })
      )
      const updated = await h.rpc<{ checkpointStorageId?: string }>(
        "mutate",
        "turns:updateCheckpoint",
        { turnId: "turn_cloud", checkpointStorageId: blobMeta.blobId },
        alice
      )
      expect(updated.checkpointStorageId).toBe(blobMeta.blobId)

      const recoverable = await h.rpc<Array<{ turnId: string }>>("query", "turns:listRecoverableInternal", {}, admin)
      expect(recoverable.map((t) => t.turnId)).toContain("turn_cloud")
      expect(recoverable.map((t) => t.turnId)).not.toContain("turn_local")

      const claim1 = await h.rpc<{ claimed: boolean }>(
        "mutate",
        "turns:claimTurnForResumeInternal",
        { accountId: "acct_alice", turnId: "turn_cloud", maxAttempts: 2, cooldownMs: 60_000 },
        admin
      )
      expect(claim1.claimed).toBe(true)

      const cooldownClaim = await h.rpc<{ claimed: boolean; reason: string }>(
        "mutate",
        "turns:claimTurnForResumeInternal",
        { accountId: "acct_alice", turnId: "turn_cloud", maxAttempts: 2, cooldownMs: 60_000 },
        admin
      )
      expect(cooldownClaim).toMatchObject({ claimed: false, reason: "cooldown" })

      const localClaim = await h.rpc<{ claimed: boolean; reason: string }>(
        "mutate",
        "turns:claimTurnForResumeInternal",
        { accountId: "acct_alice", turnId: "turn_local", maxAttempts: 2, cooldownMs: 0 },
        admin
      )
      expect(localClaim).toMatchObject({ claimed: false, reason: "local_compute" })
    } finally {
      await h.close()
    }
  })

  it("compacts streamDeltas into turn_events, serves blob URLs, and tracks sync_operations idempotency", async () => {
    const h = await makeDomainHarness()
    try {
      const alice = makeActor("acct_alice")
      await h.rpc("mutate", "conversations:ensure", { externalId: "conv_s" }, alice)
      await h.rpc("mutate", "turns:recordStart", { conversationId: "conv_s", turnId: "turn_s", request: { task: "go" } }, alice)

      await h.rpc("mutate", "events:appendStreamDelta", { conversationId: "conv_s", turnId: "turn_s", deltaSeq: 1, kind: "thinking_delta", text: "Let me " }, alice)
      await h.rpc("mutate", "events:appendStreamDelta", { conversationId: "conv_s", turnId: "turn_s", deltaSeq: 2, kind: "thinking_delta", text: "think." }, alice)
      await h.rpc("mutate", "events:appendStreamDelta", { conversationId: "conv_s", turnId: "turn_s", deltaSeq: 3, kind: "text_delta", text: "Hello world!" }, alice)

      const compacted = await h.rpc<{ compactedDeltas: number; createdEvents: number }>(
        "mutate",
        "events:compactStreamDeltas",
        { conversationId: "conv_s", turnId: "turn_s" },
        alice
      )
      expect(compacted).toMatchObject({ compactedDeltas: 3, createdEvents: 2 })

      const storedBlob = await h.runtime.runEffect(
        h.booted.blobRegistry.putBlob({
          bytes: new TextEncoder().encode("x".repeat(4_096)),
          contentType: "text/plain",
          accountId: "acct_alice"
        })
      )
      const signedUrl = await h.rpc<string>("query", "events:getBlobUrl", { storageId: storedBlob.blobId }, alice)
      expect(signedUrl).toContain(`/api/sync/blobs/${encodeURIComponent(storedBlob.blobId)}`)

      const syncPayload = {
        operation: "op_1",
        conversation: "conv_s",
        turn: "turn_s",
        events: [{ kind: "completed", text: "done", stopReason: "finished", createdAtMs: 1_710_000_000_000 }]
      }
      const firstSync = await h.rpc<{ replayed: boolean; lastEventSeq: number }>("mutate", "sync:applySync", syncPayload, alice)
      expect(firstSync.replayed).toBe(false)
      expect(firstSync.lastEventSeq).toBeGreaterThanOrEqual(3)

      const replaySync = await h.rpc<{ replayed: boolean; lastEventSeq: number }>("mutate", "sync:applySync", syncPayload, alice)
      expect(replaySync.replayed).toBe(true)
      expect(replaySync.lastEventSeq).toBe(firstSync.lastEventSeq)

      await expect(
        h.rpc("mutate", "sync:applySync", { ...syncPayload, events: [{ kind: "completed", text: "mutated", stopReason: "finished" }] }, alice)
      ).rejects.toBeInstanceOf(SyncRpcHttpError)

      const snap = await h.rpc<{ latestTurn: { state: number } }>(
        "query",
        "snapshots:getSessionSnapshot",
        { conversationId: "conv_s" },
        alice
      )
      expect(snap.latestTurn.state).toBe(TURN_STATE_COMPLETED)
    } finally {
      await h.close()
    }
  })

  it("enforces single-default environments, GitHub token secrecy, desktop host exec lifecycle, and maintenance crons", async () => {
    const h = await makeDomainHarness()
    try {
      const alice = makeActor("acct_alice")
      const bob = makeActor("acct_bob")
      const deps = {
        db: h.booted.db,
        blobRegistry: h.booted.blobRegistry,
        liveQueryInvalidator: h.booted.liveQueryInvalidator
      }

      // 1. Environments single-default invariant
      const envRepo = makeEnvironmentsRepo(deps, BUILTIN_ENV_PRESETS)
      await h.runtime.runEffect(
        envRepo.upsert("acct_alice", {
          envId: "env_rust",
          name: "Rust",
          description: "Rust image",
          image: "ghcr.io/openagents/rust:latest",
          repos: [],
          setupCommand: "cargo check",
          isDefault: true,
          updatedMs: 1_710_000_010_000
        })
      )
      const envs = await h.rpc<Array<{ envId: string; isDefault: boolean }>>("query", "environments:list", {}, alice)
      expect(envs.filter((e) => e.isDefault).map((e) => e.envId)).toEqual(["env_rust"])

      // 2. GitHub public status vs internal encrypted token vault
      const ghRepo = makeGitHubVaultRepo(deps)
      await h.runtime.runEffect(
        ghRepo.setConnection({
          accountId: "acct_alice",
          connected: true,
          login: "alice-gh",
          scopes: ["repo"],
          needsReauth: false,
          tokenEnc: "kms:v1:ciphertext_secret_token",
          keyVersion: "v1",
          nowMs: 1_710_000_020_000
        })
      )
      const pubGh = await h.rpc<Record<string, unknown>>("query", "github:getStatus", {}, alice)
      expect(pubGh).toMatchObject({ connected: true, login: "alice-gh" })
      expect(pubGh["tokenEnc"]).toBeUndefined()
      await h.runtime.runEffect(ghRepo.disconnect("acct_alice"))
      const clearedGh = await h.runtime.runEffect(ghRepo.getTokenAndStatus("acct_alice"))
      expect(clearedGh.tokenDoc).toBeNull()

      // 3. Desktop host register -> grant -> enqueue -> claim -> double-claim 409 -> complete -> revoke epoch bump
      await h.rpc(
        "mutate",
        "desktop:registerHost",
        {
          hostId: "host_mac1",
          label: "Studio Mac",
          hostname: "studio.local",
          platform: "darwin",
          arch: "arm64",
          generation: 1,
          workspaceRoots: ["/Users/alice/work/openagents"],
          capabilities: ["terminal"]
        },
        alice
      )
      const grant = await h.rpc<{ grantId: string; epoch: number }>(
        "mutate",
        "desktop:issueGrant",
        { hostId: "host_mac1", rights: ["terminal"], workspaceRoots: ["/Users/alice/work/openagents"], ttlSeconds: 600 },
        alice
      )
      const queued = await h.rpc<{ execId: string }>(
        "mutate",
        "desktop:enqueueExec",
        { hostId: "host_mac1", grantId: grant.grantId, epoch: grant.epoch, command: "pnpm test", cwd: "/Users/alice/work/openagents" },
        alice
      )
      await h.rpc("mutate", "desktop:claimExec", { execId: queued.execId, claimedBy: "host_mac1" }, alice)
      await expect(
        h.rpc("mutate", "desktop:claimExec", { execId: queued.execId, claimedBy: "host_mac2" }, alice)
      ).rejects.toMatchObject({ status: 409 })
      await h.rpc(
        "mutate",
        "desktop:completeExec",
        { execId: queued.execId, status: "completed", exitCode: 0, stdout: "PASS", durationMs: 42 },
        alice
      )
      const watched = await h.rpc<{ status: string; stdout: string }>("query", "desktop:watchExec", { execId: queued.execId }, alice)
      expect(watched).toMatchObject({ status: "completed", stdout: "PASS" })
      const revokedHost = await h.rpc<{ epoch: number; revokedCount: number }>("mutate", "desktop:revokeHost", { hostId: "host_mac1", reason: "rotated" }, alice)
      expect(revokedHost.epoch).toBe(grant.epoch + 1)
      expect(revokedHost.revokedCount).toBe(1)

      // 4. Tenant-isolated credit summary & daily maintenance cleanup
      const creditsRepo = makeD1CreditsRepository({ db: h.booted.db })
      const accountsRepo = makeD1AccountsRepository({ db: h.booted.db })
      await h.runtime.runEffect(accountsRepo.upsertProfile({ accountId: "acct_alice", updatedMs: 1_710_000_000_000 }))
      await h.runtime.runEffect(
        creditsRepo.grantCredits({
          accountId: "acct_alice",
          grantId: "ref_topup_1",
          amountMicros: 5_000_000,
          expiresAtMs: 1_900_000_000_000,
          reason: "topup",
          nowMs: 1_710_000_000_000
        })
      )
      await expect(
        h.rpc("query", "accounts:getUsageSummary", { accountId: "acct_alice" }, bob)
      ).rejects.toMatchObject({ status: 403 })
      await expect(
        h.rpc("mutate", "accounts:revokeSessionInternal", { sid: "sid_x", accountId: "acct_alice" }, alice)
      ).rejects.toMatchObject({ status: 403 })

      const maint = makeWebMaintenanceProcedures(deps)
      const nowMs = 2_000_000_000_000
      await h.runtime.runEffect(
        Effect.all([
          upsertCatalogRow(h.booted.db, accountsTable, { accountId: "acct_maint", updatedMs: 1_000 }, 1_000),
          upsertCatalogRow(h.booted.db, syncOperationsTable, {
            accountId: "acct_maint",
            operation: "old_op",
            digest: "h",
            responseJson: "{}",
            createdMs: 1_000
          }, 1_000),
          upsertCatalogRow(h.booted.db, revokedSessionsTable, {
            sid: "old_sid",
            accountId: "acct_maint",
            revokedAtMs: 1_000
          }, 1_000)
        ])
      )
      const syncClean = await h.runtime.runEffect(maint.cleanupExpiredSyncOperations({ nowMs }))
      const revClean = await h.runtime.runEffect(maint.cleanupStaleRevokedSessions({ nowMs }))
      expect(syncClean.deletedCount).toBeGreaterThanOrEqual(1)
      expect(revClean.deletedCount).toBeGreaterThanOrEqual(1)
      void buildEffuseSessionEventStoreApi
      void streamDeltasTable
    } finally {
      await h.close()
    }
  })
})
