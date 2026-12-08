/**
 * Zero-mock Effect `HttpClient.make` unit tests for `lan-discovery.ts` and `gcs.ts` (#14543).
 */
import { describe, expect, it } from "vitest"
import { createWorldState, toWorldSnapshot } from "@openagentsinc/worlds"
import { createGcsBlobStore } from "../src/server/gcs.ts"
import {
  createGameBuilderServerHttpBoundary,
  makeTestGameBuilderServerHttpClientLayer
} from "../src/server/http-client.ts"
import {
  createGameBuilderHttpBoundary,
  makeTestGameBuilderHttpClientLayer
} from "../src/web/http-client.ts"
import {
  discoverLanWorlds,
  promoteLanWorldToCloud,
  resolveLanJoinTarget,
  startLocalLanHost,
  stopLocalLanHost
} from "../src/web/lan-discovery.ts"

describe("lan-discovery — Effect HttpClient.make layer (#14543)", () => {
  it("discovers LAN worlds with /api/lan/peers fallback and Schema filtering", async () => {
    const seen: Array<string> = []
    const boundary = createGameBuilderHttpBoundary(
      makeTestGameBuilderHttpClientLayer((req) => {
        seen.push(`${req.method} ${req.url.pathname}`)
        if (req.url.pathname === "/api/lan/worlds") {
          return { status: 404, body: { error: "not found" } }
        }
        return {
          status: 200,
          body: {
            peers: [
              {
                worldId: "w_lan_1",
                worldName: "Backyard Fort",
                hostName: "Ada",
                inviteCode: "FORT42",
                lanUrl: "http://192.168.1.20:5179/j/FORT42",
                wsUrl: "ws://192.168.1.20:5179/ws/w_lan_1",
                playerCount: 2,
                seed: "seed-fort",
                protocolVersion: 1
              },
              { malformed: true }
            ]
          }
        }
      })
    )

    try {
      const worlds = await discoverLanWorlds("http://127.0.0.1:5179", { httpBoundary: boundary })
      expect(worlds).toHaveLength(1)
      expect(worlds[0]?.worldId).toBe("w_lan_1")
      expect(seen).toEqual(["GET /api/lan/worlds", "GET /api/lan/peers"])
    } finally {
      await boundary.dispose()
    }
  })

  it("starts and stops a local LAN host and resolves invite fallback via Effect HttpClient", async () => {
    const requests: Array<{ readonly method: string; readonly path: string; readonly body: unknown }> = []
    const boundary = createGameBuilderHttpBoundary(
      makeTestGameBuilderHttpClientLayer((req) => {
        requests.push({
          method: req.method,
          path: req.url.pathname,
          body: req.bodyText ? JSON.parse(req.bodyText) : null
        })
        if (req.url.pathname === "/api/lan/host") {
          return {
            status: 200,
            body: {
              ok: true,
              worldId: "w_host_1",
              inviteCode: "HOST99",
              lanUrl: "http://192.168.1.44:5179/j/HOST99",
              wsUrl: "ws://192.168.1.44:5179/ws/w_host_1",
              qrSvg: "<svg></svg>",
              host: {
                worldId: "w_host_1",
                worldName: "Moon Base",
                hostName: "Ada",
                inviteCode: "HOST99",
                lanUrl: "http://192.168.1.44:5179/j/HOST99",
                wsUrl: "ws://192.168.1.44:5179/ws/w_host_1",
                playerCount: 1,
                seed: "moon-1",
                protocolVersion: 1,
                lanIp: "192.168.1.44",
                port: 5179
              }
            }
          }
        }
        if (req.url.pathname === "/api/lan/info") {
          return { status: 404, body: { error: "not available" } }
        }
        if (req.url.pathname === "/api/invites/HOST99") {
          return {
            status: 200,
            body: {
              world: {
                worldId: "w_host_1",
                name: "Moon Base",
                ownerName: "Ada",
                seed: "moon-1",
                inviteCode: "HOST99"
              }
            }
          }
        }
        return { status: 404, body: { error: "not found" } }
      })
    )

    try {
      const started = await startLocalLanHost(
        { ownerActorId: "actor_1", ownerName: "Ada", name: "Moon Base" },
        "http://127.0.0.1:5179",
        { httpBoundary: boundary }
      )
      expect(started.worldId).toBe("w_host_1")

      await stopLocalLanHost("w_host_1", "http://127.0.0.1:5179", { httpBoundary: boundary })

      const resolved = await resolveLanJoinTarget("http://192.168.1.44:5179/j/HOST99", {
        httpBoundary: boundary
      })
      expect(resolved?.worldId).toBe("w_host_1")
      expect(resolved?.wsUrl).toBe("ws://192.168.1.44:5179/ws/w_host_1")
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        "POST /api/lan/host",
        "POST /api/lan/host",
        "GET /api/lan/info",
        "GET /api/invites/HOST99"
      ])
    } finally {
      await boundary.dispose()
    }
  })

  it("promotes a LAN world snapshot to cloud via Effect HttpClient", async () => {
    const snapshot = toWorldSnapshot(
      createWorldState({
        worldId: "w_local_9",
        name: "Orbital Dock",
        ownerActorId: "actor_1",
        ownerName: "Ada",
        seed: "orbit-9",
        inviteCode: "ORBIT9"
      })
    )
    const seen: Array<string> = []
    const boundary = createGameBuilderHttpBoundary(
      makeTestGameBuilderHttpClientLayer((req) => {
        seen.push(`${req.method} ${req.url.origin}${req.url.pathname}`)
        if (req.method === "GET" && req.url.pathname === "/api/worlds/w_local_9") {
          return { status: 200, body: { snapshot } }
        }
        if (req.method === "POST" && req.url.pathname === "/api/worlds") {
          return {
            status: 200,
            body: {
              worldId: "w_cloud_9",
              inviteCode: "CLD99",
              inviteUrl: "https://cloud.example.test/j/CLD99",
              snapshot
            }
          }
        }
        return { status: 404 }
      })
    )

    try {
      const promoted = await promoteLanWorldToCloud({
        lanOrigin: "http://192.168.1.50:5179",
        worldId: "w_local_9",
        cloudOrigin: "https://cloud.example.test",
        ownerActorId: "actor_1",
        ownerName: "Ada",
        httpBoundary: boundary
      })
      expect(promoted.worldId).toBe("w_cloud_9")
      expect(promoted.inviteCode).toBe("CLD99")
      expect(promoted.qrSvg).toContain("<svg")
      expect(seen).toEqual([
        "GET http://192.168.1.50:5179/api/worlds/w_local_9",
        "POST https://cloud.example.test/api/worlds"
      ])
    } finally {
      await boundary.dispose()
    }
  })
})

describe("gcs — Effect HttpClient.make layer (#14543)", () => {
  it("authenticates via metadata server, retries transient 503s, and round-trips JSON + binary blobs", async () => {
    const prevEnvToken = process.env.GCS_ACCESS_TOKEN
    delete process.env.GCS_ACCESS_TOKEN

    const objects = new Map<string, { readonly bytes: Uint8Array; readonly contentType: string }>()
    let tokenFetches = 0
    let uploadAttempts = 0

    const boundary = createGameBuilderServerHttpBoundary(
      makeTestGameBuilderServerHttpClientLayer((req) => {
        if (req.url.hostname === "metadata.google.internal") {
          expect(req.headers["metadata-flavor"]).toBe("Google")
          tokenFetches += 1
          return {
            status: 200,
            body: { access_token: "ya29.test-token", expires_in: 3600 }
          }
        }

        expect(req.headers["authorization"]).toBe("Bearer ya29.test-token")

        if (req.method === "POST" && req.url.pathname.startsWith("/upload/storage/v1/b/test-bucket/o")) {
          const name = req.url.searchParams.get("name") ?? ""
          uploadAttempts += 1
          if (uploadAttempts === 1) {
            return { status: 503, body: "transient upstream" }
          }
          objects.set(name, {
            bytes: req.bodyBytes ? new Uint8Array(req.bodyBytes) : new Uint8Array(),
            contentType: req.headers["content-type"] ?? "application/octet-stream"
          })
          return { status: 200, body: { name } }
        }

        const prefix = "/storage/v1/b/test-bucket/o/"
        if (req.url.pathname.startsWith(prefix)) {
          const key = decodeURIComponent(req.url.pathname.slice(prefix.length))
          if (req.method === "GET") {
            const entry = objects.get(key)
            if (!entry) return { status: 404, body: { error: "not found" } }
            return {
              status: 200,
              headers: { "content-type": entry.contentType },
              body: entry.bytes
            }
          }
          if (req.method === "DELETE") {
            if (!objects.has(key)) return { status: 404 }
            objects.delete(key)
            return { status: 204 }
          }
        }

        return { status: 404 }
      })
    )

    try {
      const store = createGcsBlobStore("test-bucket", { httpBoundary: boundary, retries: 2 })

      // JSON save (hits transient 503 once, then retries and succeeds) + load
      const saved = await store.saveObjectJson("meta/hello.json", { hello: "world", n: 42 })
      expect(saved.key).toBe("meta/hello.json")
      expect(uploadAttempts).toBe(2)
      expect(tokenFetches).toBe(1)

      const loadedJson = await store.loadObjectJson<{ hello: string; n: number }>("meta/hello.json")
      expect(loadedJson).toEqual({ hello: "world", n: 42 })

      // Missing object returns null
      expect(await store.loadObjectJson("meta/does-not-exist.json")).toBeNull()

      // Binary blob with arbitrary non-UTF8 bytes round-trips losslessly
      const binaryPayload = new Uint8Array([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xfe])
      await store.saveBinaryBlob("assets/model.glb", binaryPayload, "model/gltf-binary")
      const loadedBinary = await store.loadBinaryBlob("assets/model.glb")
      expect(loadedBinary).not.toBeNull()
      expect(Array.from(loadedBinary!)).toEqual(Array.from(binaryPayload))

      // Snapshot save + loadLatestSnapshot
      const snap = toWorldSnapshot(
        createWorldState({
          worldId: "w_gcs_1",
          name: "Cloud World",
          ownerActorId: "actor_1",
          ownerName: "Ada",
          seed: "gcs-seed",
          inviteCode: "GCS001"
        })
      )
      await store.saveSnapshot(snap)
      const latest = await store.loadLatestSnapshot("w_gcs_1")
      expect(latest?.manifest.worldId).toBe("w_gcs_1")

      // Delete existing + idempotent delete on 404
      await store.deleteObject("meta/hello.json")
      expect(await store.loadObjectJson("meta/hello.json")).toBeNull()
      await store.deleteObject("meta/hello.json")

      // Metadata token remained cached across all requests
      expect(tokenFetches).toBe(1)
    } finally {
      if (prevEnvToken !== undefined) process.env.GCS_ACCESS_TOKEN = prevEnvToken
      await boundary.dispose()
    }
  })
})
