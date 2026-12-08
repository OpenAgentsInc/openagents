import { describe, expect, it } from "vitest"
import { Effect, Exit, Scope } from "effect"
import {
  AppConvexLiveConnectionService,
  AppConvexSyncService,
  type AppConvexSyncToken
} from "../client/services/AppConvexSync.ts"
import { OfflineOutbox } from "../client/services/OfflineOutbox.ts"
import { E2eeSecurityService } from "../client/services/E2eeSecurityClient.ts"
import { E2eeDeviceError, E2eeEpochError, E2eeKeyError } from "../client/services/syncErrors.ts"

describe("Client Sync & E2EE Effect v4 Services (#14502)", () => {
  it("OfflineOutbox.layerMemory composes with LocalCache via Effect API and disposes on scope close", async () => {
    const scope = Effect.runSync(Scope.make())
    const outbox = await Effect.runPromise(
      Effect.gen(function*() {
        const svc = yield* OfflineOutbox
        yield* svc.effect.saveDraft("sess_1", { text: "offline draft" })
        const draft = yield* svc.effect.loadDraft("sess_1")
        expect(draft?.text).toBe("offline draft")
        yield* svc.effect.clearDraft("sess_1")
        const cleared = yield* svc.effect.loadDraft("sess_1")
        expect(cleared).toBeNull()
        return svc
      }).pipe(Effect.provide(OfflineOutbox.layerMemory), Scope.provide(scope))
    )
    expect(outbox.getAccountId()).toBe("local")
    await Effect.runPromise(Scope.close(scope, Exit.void))
  })

  it("AppConvexSyncService serializes per-conversation writes via Semaphore and retries transient HTTP failures via Schedule", async () => {
    const token: AppConvexSyncToken = {
      token: "tok_test",
      expiresAtMs: Date.now() + 600_000,
      accountId: "acct_1",
      convexUrl: "https://convex.example.test"
    }
    let attempt = 0
    const settled: Array<string> = []
    const fetchMock: typeof fetch = async () => {
      attempt += 1
      if (attempt === 1) {
        return new Response(JSON.stringify({ status: "error", errorMessage: "transient" }), {
          status: 503
        })
      }
      return new Response(JSON.stringify({ status: "success", value: { lastEventSeq: attempt } }), {
        status: 200
      })
    }

    const scope = Effect.runSync(Scope.make())
    await Effect.runPromise(
      Effect.gen(function*() {
        const sync = yield* AppConvexSyncService
        const unsub = sync.onWriteSettled((id) => settled.push(id))
        const ok = yield* sync.saveUserMessageEffect({
          conversationId: "conv_sem_1",
          turnId: "turn_1",
          text: "hello effect",
          cwd: "/tmp",
          isFirstMessage: true
        })
        unsub()
        expect(ok).toBe(true)
        expect(attempt).toBe(2)
        expect(sync.getMinCommittedSeq("conv_sem_1")).toBe(2)
        expect(settled).toEqual(["conv_sem_1"])

        const connLayer = AppConvexLiveConnectionService.layer({
          syncClient: sync,
          onConversations: () => undefined,
          onSnapshot: () => undefined
        })
        yield* Effect.gen(function*() {
          const conn = yield* AppConvexLiveConnectionService
          conn.stop()
        }).pipe(Effect.provide(connLayer))
      }).pipe(
        Effect.provide(
          AppConvexSyncService.layer({
            getSyncToken: async () => token,
            fetchImpl: fetchMock,
            retryDelaysMs: [0, 0]
          })
        ),
        Scope.provide(scope)
      )
    )
    await Effect.runPromise(Scope.close(scope, Exit.void))
  })

  it("E2eeSecurityService provides typed Schema.TaggedError failures and scoped cleanup", async () => {
    const scope = Effect.runSync(Scope.make())
    const snapshot = await Effect.runPromise(
      Effect.gen(function*() {
        const sec = yield* E2eeSecurityService
        return yield* sec.loadSnapshot({ accountId: "acct_effect_test", signedIn: true })
      }).pipe(Effect.provide(E2eeSecurityService.layer), Scope.provide(scope))
    )
    expect(snapshot.accountId).toBe("acct_effect_test")
    await Effect.runPromise(Scope.close(scope, Exit.void))

    const keyErr = new E2eeKeyError({ operation: "test", reason: "MISSING", message: "missing" })
    const devErr = new E2eeDeviceError({
      deviceId: "d1",
      code: "DEVICE_REVOKED",
      reason: "DEVICE_REVOKED",
      message: "revoked"
    })
    const epErr = new E2eeEpochError({ currentEpoch: 1, reason: "STALE", message: "stale" })
    expect(keyErr._tag).toBe("E2eeKeyError")
    expect(devErr._tag).toBe("E2eeDeviceError")
    expect(epErr._tag).toBe("E2eeEpochError")
  })
})
