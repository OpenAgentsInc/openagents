// Firm reason: 1 (Wave T4 unit/integration tests for consent-gated Local -> Pro sync promotion and OfflineOutbox offlineForced guard #14462).
import { describe, expect, it } from "vitest"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { OA_SCHEMA_SYNC_PROMOTE } from "@openagentsinc/shared/mode.ts"
import { Auth } from "./Auth.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { createOfflineOutbox } from "../client/services/OfflineOutbox.ts"
import {
  createSyncPromoteMemoryStore,
  makeSyncPromoteRoutes
} from "./routes/syncPromoteRoutes.ts"

function makeTestHandler() {
  const store = createSyncPromoteMemoryStore()
  const routes = makeSyncPromoteRoutes(store)
  const appLayer = routes.pipe(Layer.provide(Auth.layerDev("acct_sync_pro")))
  return {
    store,
    built: HttpRouter.toWebHandler(appLayer.pipe(Layer.provideMerge(HttpServer.layerServices)))
  }
}

describe("Wave T4: Consent-Gated Local -> Pro Selective Sync & OfflineOutbox Guard (#14462)", () => {
  it("rejects promotion without explicitUserConsent or when offlineForced is true", async () => {
    const { built } = makeTestHandler()
    try {
      const noConsentRes = await built.handler(
        new Request("http://localhost/api/sync/promote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schema: OA_SCHEMA_SYNC_PROMOTE,
            scopeKind: "project",
            itemIds: ["lproj_1"],
            explicitUserConsent: false,
            idempotencyKey: "idem_no_consent"
          })
        })
      )
      expect(noConsentRes.status).toBe(400)
      const noConsentBody = (await noConsentRes.json()) as { verdict: string }
      expect(noConsentBody.verdict).toBe("deny_consent")

      const offlineRes = await built.handler(
        new Request("http://localhost/api/sync/promote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schema: OA_SCHEMA_SYNC_PROMOTE,
            scopeKind: "project",
            itemIds: ["lproj_1"],
            explicitUserConsent: true,
            offlineForced: true,
            idempotencyKey: "idem_offline"
          })
        })
      )
      expect(offlineRes.status).toBe(403)
      const offlineBody = (await offlineRes.json()) as { verdict: string }
      expect(offlineBody.verdict).toBe("deny_mode")
    } finally {
      await built.dispose()
    }
  })

  it("promotes clean consented items idempotently while blocking secrets and local_only items", async () => {
    const { built } = makeTestHandler()
    try {
      const payload = {
        schema: OA_SCHEMA_SYNC_PROMOTE,
        scopeKind: "memory",
        itemIds: ["clean_fact", "secret_fact", "local_only_fact"],
        explicitUserConsent: true,
        idempotencyKey: "idem_mixed_1",
        items: [
          { id: "clean_fact", title: "theme", content: "Darklit #000000" },
          { id: "secret_fact", title: "key", content: "sk_live_1234567890abcdef123456" },
          { id: "local_only_fact", title: "private", content: "stay on mac", markedLocalOnly: true }
        ]
      }

      const res1 = await built.handler(
        new Request("http://localhost/api/sync/promote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        })
      )
      expect(res1.status).toBe(200)
      const body1 = (await res1.json()) as {
        ok: boolean
        promotionId: string
        promotedCount: number
        skippedCount: number
        results: Array<{ itemId: string; verdict: string; promoted: boolean }>
      }
      expect(body1.ok).toBe(true)
      expect(body1.promotedCount).toBe(1)
      expect(body1.skippedCount).toBe(2)
      expect(body1.results.find((r) => r.itemId === "clean_fact")?.promoted).toBe(true)
      expect(body1.results.find((r) => r.itemId === "secret_fact")?.verdict).toBe("deny_secret")
      expect(body1.results.find((r) => r.itemId === "local_only_fact")?.verdict).toBe("deny_local_only")

      // Replay with same idempotencyKey returns cached receipt without duplicating.
      const res2 = await built.handler(
        new Request("http://localhost/api/sync/promote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        })
      )
      const body2 = (await res2.json()) as { promotionId: string; replayed: boolean }
      expect(body2.promotionId).toBe(body1.promotionId)
      expect(body2.replayed).toBe(true)

      const listRes = await built.handler(
        new Request("http://localhost/api/sync/promoted?scope=memory")
      )
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as { count: number; items: Array<{ itemId: string }> }
      expect(listBody.count).toBe(1)
      expect(listBody.items[0]?.itemId).toBe("clean_fact")
    } finally {
      await built.dispose()
    }
  })

  it("blocks OfflineOutbox cloud flushes while offlineForced is true and flushes once cleared", async () => {
    let fetchCalls = 0
    const outbox = createOfflineOutbox({
      cache: LocalCache.makeMemory(),
      isOnline: () => true,
      fetchImpl: async () => {
        fetchCalls += 1
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
    })

    await outbox.setOfflineForced(true)
    await outbox.enqueueMessage({
      sessionId: "sess_local_1",
      task: "Wait until Pro online",
      model: "agent-q/agent-q",
      effort: "medium",
      gated: false
    })

    const blocked = await outbox.flush({ forceRetry: true })
    expect(blocked.skippedOffline).toBe(true)
    expect(blocked.flushed).toBe(0)
    expect(blocked.remaining).toBe(1)
    expect(fetchCalls).toBe(0)
    expect(outbox.getSnapshot().offlineForced).toBe(true)

    await outbox.setOfflineForced(false)
    expect(fetchCalls).toBe(1)
    expect(outbox.getSnapshot().pendingCount).toBe(0)
  })
})
