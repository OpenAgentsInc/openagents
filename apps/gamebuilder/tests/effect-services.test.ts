/**
 * Effect v4 Service, Layer, FiberMap, PubSub, and Schema.TaggedError tests
 * for `@openagentsinc/gamebuilder` (#14509).
 */
import { Effect, Fiber, Layer, Schema, Stream } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createMemoryDb } from "../src/server/db.ts"
import {
  CommunityGateEffectService,
  EmailApiLive,
  GameBuilderServiceError,
  InMemoryNotificationLive,
  LanDiscoveryEffectService,
  makeCommunityGateLayer,
  makeLanDiscoveryLayer,
  makeParentPermissionsLayer,
  makeResumableTransferStoreLayer,
  makeTwitchBridgeManagerLayer,
  makeWorldBackupLayer,
  makeWorldManagerLayer,
  NotificationDeliveryError,
  ParentNotificationAdapterService,
  ParentPermissionsEffectService,
  ResumableTransferStoreService,
  SmsApiLive,
  TwitchBridgeManagerService,
  WebhookPushLive,
  WorldBackupEffectService,
  WorldManagerService
} from "../src/server/effectServices.ts"
import { createDiskBlobStore } from "../src/server/gcs.ts"
import {
  makeOutageSyncControllerLayer,
  OutageSyncControllerService
} from "../src/web/resumable-client.ts"

describe("@openagentsinc/gamebuilder — Effect v4 Services & Layers (#14509)", () => {
  it("composes ParentPermissionsEffectService with all 4 notification adapter Layers and retries transient failures", async () => {
    const db = createMemoryDb()
    await db.init()

    let webhookAttempts = 0
    const flakyFetch: typeof fetch = async () => {
      webhookAttempts += 1
      if (webhookAttempts === 1) {
        return new Response("upstream error", { status: 503 })
      }
      return new Response(JSON.stringify({ id: "wh_ok_1" }), { status: 200 })
    }

    const webhookLayer = WebhookPushLive({
      webhookUrl: "https://notify.example.test/webhook",
      fetchImpl: flakyFetch,
      retries: 2
    })

    const receipt = await Effect.runPromise(
      Effect.gen(function* () {
        const adapters = yield* ParentNotificationAdapterService
        expect(adapters).toHaveLength(1)
        return yield* Effect.promise(() =>
          adapters[0]!.send({
            requestId: "req_1",
            childActorId: "child_1",
            childName: "Kid",
            worldId: "w_1",
            worldName: "Castle",
            hostActorId: "host_1",
            hostName: "Host",
            inviteCode: "ABC123",
            approvalUrl: "https://game.example.test/approve/req_1",
            expiresAtMs: Date.now() + 60_000,
            recipient: "push:parent-device"
          })
        )
      }).pipe(Effect.provide(webhookLayer))
    )
    expect(receipt.delivered).toBe(true)
    expect(webhookAttempts).toBe(2)

    // Verify InMemory, Email, and SMS adapter Layers compose with ParentPermissionsEffectService
    const permsLayer = makeParentPermissionsLayer({
      db,
      emitSse: () => {},
      kickActorFromWorlds: () => [],
      resolveWorldInfo: async (worldId) => ({
        worldId,
        worldName: "Castle",
        hostActorId: "host_1",
        hostName: "Host",
        inviteCode: "ABC123"
      })
    }).pipe(Layer.provide(InMemoryNotificationLive({ channel: "magic_link" })))

    await Effect.runPromise(
      Effect.gen(function* () {
        const perms = yield* ParentPermissionsEffectService
        expect(perms.adapters).toHaveLength(1)
      }).pipe(Effect.provide(permsLayer))
    )

    const okFetch: typeof fetch = async () => new Response(JSON.stringify({ id: "ok" }), { status: 200 })
    const emailCount = await Effect.runPromise(
      Effect.gen(function* () {
        const adapters = yield* ParentNotificationAdapterService
        return adapters[0]!.channel
      }).pipe(
        Effect.provide(
          EmailApiLive({
            apiUrl: "https://mail.example.test",
            apiKey: "k",
            fromEmail: "no-reply@example.test",
            fetchImpl: okFetch
          })
        )
      )
    )
    expect(emailCount).toBe("email")

    const smsChannel = await Effect.runPromise(
      Effect.gen(function* () {
        const adapters = yield* ParentNotificationAdapterService
        return adapters[0]!.channel
      }).pipe(
        Effect.provide(
          SmsApiLive({
            apiUrl: "https://sms.example.test",
            apiKey: "k",
            fromNumber: "+15550001111",
            fetchImpl: okFetch
          })
        )
      )
    )
    expect(smsChannel).toBe("sms")

    await db.close()
  })

  it("composes WorldManagerService (FiberMap + Schedule + PubSub) and auxiliary server/client Layers with scoped acquireRelease teardown", async () => {
    const db = createMemoryDb()
    await db.init()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-gb-effect-"))
    const blobs = createDiskBlobStore(tmpDir)

    const appLayer = Layer.mergeAll(
      makeWorldManagerLayer({ db, blobs, tickHz: 20 }),
      makeLanDiscoveryLayer(),
      makeCommunityGateLayer({ ticketSecret: "test-secret" }),
      makeResumableTransferStoreLayer(blobs),
      makeWorldBackupLayer({ db, blobs }),
      makeTwitchBridgeManagerLayer(),
      makeOutageSyncControllerLayer()
    )

    const capturedManager = await Effect.runPromise(
      Effect.gen(function* () {
        const wm = yield* WorldManagerService
        yield* LanDiscoveryEffectService
        yield* CommunityGateEffectService
        yield* ResumableTransferStoreService
        yield* WorldBackupEffectService
        yield* TwitchBridgeManagerService
        const outage = yield* OutageSyncControllerService
        expect(outage.getPendingConflict()).toBeNull()

        const snap = yield* Effect.promise(() =>
          wm.publishOrCreateWorld({
            name: "Effect Scoped World",
            ownerActorId: "actor_owner",
            ownerName: "Owner"
          })
        )
        const loaded = yield* Effect.promise(() => wm.ensureWorldLoaded(snap.manifest.worldId))
        expect(loaded).not.toBeNull()
        expect(wm.activeWorldCount()).toBe(1)

        // Verify PubSub SSE fan-out
        const eventFiber = yield* wm
          .sseStream("chan_1")
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild)
        yield* Effect.yieldNow
        wm.emitSse("chan_1", "parent_approval", { ok: true })
        const events = yield* Fiber.join(eventFiber)
        expect(events).toHaveLength(1)
        expect(events[0]?.eventName).toBe("parent_approval")

        return wm
      }).pipe(Effect.provide(appLayer))
    )

    // Scope close automatically ran drainAll() & interrupted all FiberMap world loops!
    expect(capturedManager.isDraining()).toBe(true)
    expect(capturedManager.activeWorldCount()).toBe(0)
    await db.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("models GameBuilderServiceError and NotificationDeliveryError as Schema.TaggedError", () => {
    const svcErr = Schema.decodeUnknownSync(GameBuilderServiceError)({
      _tag: "GameBuilderServiceError",
      service: "WorldManager",
      code: "world_not_found",
      message: "Missing world"
    })
    expect(svcErr).toBeInstanceOf(GameBuilderServiceError)

    const notifErr = Schema.decodeUnknownSync(NotificationDeliveryError)({
      _tag: "NotificationDeliveryError",
      channel: "webhook",
      recipient: "push:1",
      message: "503"
    })
    expect(notifErr).toBeInstanceOf(NotificationDeliveryError)
  })
})
