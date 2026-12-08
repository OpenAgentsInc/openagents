import { Duration, Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_CONTENT_PACK,
  createWorldState,
  encodeE3dWorldZip,
  toWorldSnapshot,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import {
  LanDiscoveryService,
  type LanWorldBeaconPayload
} from "../src/server/lan-host.ts"
import {
  OfflineDeltaQueueStore,
  downloadWorldZipResumableEffect,
  sha256HexBytes,
  uploadWorldZipResumableEffect
} from "../src/web/resumable-client.ts"
import {
  deleteWorldLocal,
  listLocalWorlds,
  loadWorldLocal,
  saveWorldLocal
} from "../src/web/storage.ts"

const makeFakeIndexedDb = () => {
  const stores = new Map<string, Map<string, unknown>>()
  let openCount = 0
  let closeCount = 0

  const getStore = (name: string) => {
    let map = stores.get(name)
    if (!map) {
      map = new Map()
      stores.set(name, map)
    }
    return map
  }

  const fakeIdb = {
    open: (_name: string, _version?: number) => {
      openCount += 1
      const req: Record<string, unknown> = {
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        error: null,
        result: null
      }
      const db = {
        objectStoreNames: {
          contains: (storeName: string) => stores.has(storeName)
        },
        createObjectStore: (storeName: string) => {
          getStore(storeName)
        },
        close: () => {
          closeCount += 1
        },
        transaction: (storeName: string, _mode: "readonly" | "readwrite") => {
          const map = getStore(storeName)
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            abort: () => undefined,
            objectStore: () => ({
              get: (key: string) => {
                const getReq: Record<string, unknown> = {
                  onsuccess: null,
                  onerror: null,
                  error: null,
                  result: undefined
                }
                queueMicrotask(() => {
                  getReq.result = map.get(key)
                  ;(getReq.onsuccess as (() => void) | null)?.()
                })
                return getReq
              },
              getAll: () => {
                const allReq: Record<string, unknown> = {
                  onsuccess: null,
                  onerror: null,
                  error: null,
                  result: undefined
                }
                queueMicrotask(() => {
                  allReq.result = Array.from(map.values())
                  ;(allReq.onsuccess as (() => void) | null)?.()
                })
                return allReq
              },
              put: (val: Record<string, unknown>) => {
                const key = String(val["worldId"] ?? val["key"] ?? "")
                map.set(key, structuredClone(val))
                queueMicrotask(() => {
                  ;(tx.oncomplete as (() => void) | null)?.()
                })
              },
              delete: (key: string) => {
                map.delete(key)
                queueMicrotask(() => {
                  ;(tx.oncomplete as (() => void) | null)?.()
                })
              }
            })
          }
          return tx
        }
      }
      queueMicrotask(() => {
        req.result = db
        ;(req.onupgradeneeded as (() => void) | null)?.()
        ;(req.onsuccess as (() => void) | null)?.()
      })
      return req
    }
  }

  return {
    fakeIdb,
    getCounts: () => ({ openCount, closeCount })
  }
}

const makeTestSnapshot = (worldId: string, name: string): WorldSnapshot => {
  const state = createWorldState({
    worldId,
    name,
    inviteCode: "TST123",
    seed: "seed-test-1",
    ownerActorId: "actor_owner",
    ownerName: "Owner",
    ownerPubKey: "ed25519:owner",
    contentPack: DEFAULT_CONTENT_PACK
  })
  return toWorldSnapshot(state)
}

describe("@openagentsinc/gamebuilder — Fiber/Effect LAN, Storage & Resumable Client (#14545)", () => {
  const prevIndexedDb = (globalThis as Record<string, unknown>)["indexedDB"]

  afterEach(() => {
    if (prevIndexedDb === undefined) {
      delete (globalThis as Record<string, unknown>)["indexedDB"]
    } else {
      ;(globalThis as Record<string, unknown>)["indexedDB"] = prevIndexedDb
    }
  })

  it("LanDiscoveryService prunes stale peers and stops beacon/prune fibers cleanly under TestClock", async () => {
    const port = 45000 + Math.floor(Math.random() * 10000)
    // Use invalid bindAddress to deterministically exercise memory-fallback bus & TestClock fibers
    const hostDiscovery = new LanDiscoveryService({
      port,
      bindAddress: "256.256.256.256",
      beaconIntervalMs: 500,
      peerTtlMs: 1_500,
      pruneIntervalMs: 300
    })
    const clientDiscovery = new LanDiscoveryService({
      port,
      bindAddress: "256.256.256.256",
      beaconIntervalMs: 500,
      peerTtlMs: 1_500,
      pruneIntervalMs: 300
    })

    const beacon: LanWorldBeaconPayload = {
      worldId: "w_lan_clock_1",
      worldName: "Clock World",
      hostName: "Host",
      inviteCode: "CLK123",
      lanUrl: "http://192.168.1.50:9000/j/CLK123",
      wsUrl: "ws://192.168.1.50:9000/ws/w_lan_clock_1",
      playerCount: 1,
      seed: "clock-seed",
      protocolVersion: 1
    }

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(10_000)
        yield* hostDiscovery.startEffect()
        yield* clientDiscovery.startEffect()
        expect(hostDiscovery.getTransportMode()).toBe("memory-fallback")
        expect(clientDiscovery.getTransportMode()).toBe("memory-fallback")

        // Advertise at t=10_000 -> client immediately receives peer
        hostDiscovery.advertise(beacon, 10_000)
        expect(clientDiscovery.listPeers(10_000)).toHaveLength(1)

        // Advance 500ms -> host's beacon fiber re-announces at t=10_500
        yield* TestClock.adjust(Duration.millis(500))
        yield* Effect.yieldNow
        expect(clientDiscovery.listPeers(10_500)[0]?.lastSeenMs).toBe(10_500)

        // Stop host WITHOUT sending bye -> peer must expire after peerTtlMs via client's prune fiber
        yield* hostDiscovery.stopEffect({ sendBye: false })
        expect(hostDiscovery.getTransportMode()).toBe("stopped")

        // Advance past peerTtlMs (1_500ms) + pruneIntervalMs (300ms) -> client prunes peer deterministically
        yield* TestClock.adjust(Duration.millis(1_800))
        yield* Effect.yieldNow
        expect(clientDiscovery.listPeers(12_300)).toHaveLength(0)

        yield* clientDiscovery.stopEffect({ sendBye: true })
        expect(clientDiscovery.getTransportMode()).toBe("stopped")
      }).pipe(Effect.provide(TestClock.layer()))
    )
  })

  it("uploadWorldZipResumableEffect and downloadWorldZipResumableEffect retry with deterministic TestClock backoff", async () => {
    const snap = makeTestSnapshot("w_resumable_1", "Resumable World")
    const zipBytes = encodeE3dWorldZip(snap)
    const zipSha = await sha256HexBytes(zipBytes)

    let putAttempts = 0
    const uploadFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? "GET"
      if (method === "POST" && url.endsWith("/api/transfers/uploads")) {
        return new Response(
          JSON.stringify({
            uploadId: "up_1",
            chunkSize: zipBytes.byteLength,
            totalChunks: 1,
            receivedChunks: []
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (method === "PUT" && url.includes("/chunks/0")) {
        putAttempts += 1
        if (putAttempts <= 2) {
          return new Response(JSON.stringify({ error: "temporary outage" }), {
            status: 503,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (method === "POST" && url.endsWith("/complete")) {
        return new Response(
          JSON.stringify({ ok: true, worldId: snap.manifest.worldId, snapshot: snap, sha256: zipSha }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const uploadResult = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          uploadWorldZipResumableEffect({
            origin: "http://127.0.0.1:9999",
            bytes: zipBytes,
            chunkSize: zipBytes.byteLength,
            maxRetries: 3,
            retryDelayMs: 500,
            fetchImpl: uploadFetch
          })
        )
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow
        expect(putAttempts).toBe(1)

        // First retry delay: 500 * 1 = 500ms
        yield* TestClock.adjust(Duration.millis(500))
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow
        expect(putAttempts).toBe(2)

        // Second retry delay: 500 * 2 = 1_000ms -> succeeds on 3rd attempt
        yield* TestClock.adjust(Duration.millis(1_000))
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow
        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer()))
    )

    expect(uploadResult.ok).toBe(true)
    expect(uploadResult.sha256).toBe(zipSha)
    expect(putAttempts).toBe(3)

    let headAttempts = 0
    const downloadFetch: typeof fetch = async (_input, init) => {
      if (init?.method === "HEAD") {
        headAttempts += 1
        if (headAttempts === 1) {
          return new Response("busy", { status: 503 })
        }
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(zipBytes.byteLength),
            "accept-ranges": "bytes",
            etag: `"sha256:${zipSha}"`
          }
        })
      }
      return new Response(zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength) as ArrayBuffer, {
        status: 206,
        headers: { etag: `"sha256:${zipSha}"` }
      })
    }

    const downloadResult = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          downloadWorldZipResumableEffect({
            origin: "http://127.0.0.1:9999",
            worldId: snap.manifest.worldId,
            chunkSize: zipBytes.byteLength,
            maxRetries: 2,
            retryDelayMs: 400,
            fetchImpl: downloadFetch
          })
        )
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow
        expect(headAttempts).toBe(1)

        yield* TestClock.adjust(Duration.millis(400))
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow
        return yield* Fiber.join(fiber)
      }).pipe(Effect.provide(TestClock.layer()))
    )

    expect(downloadResult.sha256).toBe(zipSha)
    expect(downloadResult.totalBytes).toBe(zipBytes.byteLength)
    expect(headAttempts).toBe(2)
  })

  it("storage.ts and OfflineDeltaQueueStore use scoped IndexedDB callbacks and close every handle", async () => {
    const { fakeIdb, getCounts } = makeFakeIndexedDb()
    ;(globalThis as Record<string, unknown>)["indexedDB"] = fakeIdb

    const snap = makeTestSnapshot("w_idb_1", "IDB Scoped World")
    await saveWorldLocal(snap)

    const loaded = await loadWorldLocal("w_idb_1")
    expect(loaded?.manifest.name).toBe("IDB Scoped World")

    const listed = await listLocalWorlds()
    expect(listed.map((r) => r.worldId)).toContain("w_idb_1")

    const deleted = await deleteWorldLocal("w_idb_1")
    expect(deleted).toBe(true)
    expect(await loadWorldLocal("w_idb_1")).toBeNull()

    const queue = new OfflineDeltaQueueStore()
    await queue.enqueue("w_idb_1", 1, {
      commandId: "cmd_1",
      actorId: "actor_owner",
      actorName: "Owner",
      wallTimeMs: 1_000,
      kind: "BreakPiece",
      pieceId: "p_1"
    })
    expect(await queue.count("w_idb_1")).toBe(1)
    await queue.clear("w_idb_1")
    expect(await queue.count("w_idb_1")).toBe(0)

    const counts = getCounts()
    expect(counts.openCount).toBeGreaterThan(0)
    expect(counts.closeCount).toBe(counts.openCount)
  })
})
