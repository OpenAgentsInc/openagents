import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { encodeGlbFromGeometryData, parseGlbSync } from "@openagentsinc/effect-3d/assets/gltf-lite"
import {
  MOD_API_VERSION,
  buildUtilityBotGlbBytes,
  createSandboxedModRuntime,
  type CustomAssetRef,
  type ModHostWorldV1Context,
  type ModHostWorldV2Context,
  type ModPack,
  type ModScriptManifest,
  type ServerWireMessage,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"
import { MAX_CUSTOM_ASSET_BYTES, MAX_GLB_TRIANGLES } from "../src/server/custom-content.ts"

const sha256Hex = (data: Uint8Array | string): string =>
  crypto.createHash("sha256").update(data).digest("hex")

const waitForMessage = (
  ws: WebSocket,
  predicate: (msg: ServerWireMessage) => boolean,
  timeoutMs = 5000
): Promise<ServerWireMessage> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMsg)
      reject(new Error("Timed out waiting for WebSocket message"))
    }, timeoutMs)
    const onMsg = (buf: WebSocket.RawData) => {
      const msg = JSON.parse(buf.toString("utf8")) as ServerWireMessage
      if (predicate(msg)) {
        clearTimeout(timer)
        ws.off("message", onMsg)
        resolve(msg)
      }
    }
    ws.on("message", onMsg)
  })

const buildHighPolyGlbBytes = (triangleCount: number): Uint8Array => {
  // 3 shared vertices (10 floats each: pos3 + norm3 + rgba4) and `triangleCount` triangles.
  const vertices = new Float32Array([
    0, 0, 0, 0, 1, 0, 0.8, 0.4, 0.2, 1,
    1, 0, 0, 0, 1, 0, 0.8, 0.4, 0.2, 1,
    0, 1, 0, 0, 1, 0, 0.8, 0.4, 0.2, 1
  ])
  const indices = new Uint16Array(triangleCount * 3)
  for (let i = 0; i < triangleCount; i++) {
    indices[i * 3 + 0] = 0
    indices[i * 3 + 1] = 1
    indices[i * 3 + 2] = 2
  }
  return encodeGlbFromGeometryData({ label: "high-poly-test", vertices, indices })
}

const makeManifest = (
  overrides: Partial<ModScriptManifest> & Pick<ModScriptManifest, "modId" | "source">
): ModScriptManifest => ({
  modId: overrides.modId,
  name: overrides.name ?? overrides.modId,
  version: overrides.version ?? "1.0.0",
  apiVersion: overrides.apiVersion ?? MOD_API_VERSION,
  capabilities: overrides.capabilities ?? ["world_read", "spawn_piece", "chat_trigger", "audio_cue"],
  source: overrides.source,
  sha256: overrides.sha256 ?? sha256Hex(overrides.source),
  enabled: overrides.enabled ?? true
})

describe("Sandboxed Mod Runtime — Security, Determinism, Capabilities, Safe Audio & API v1 Compat", () => {
  const v2HostCtx = (streamerSafeMode = false): ModHostWorldV2Context => ({
    engineVersion: 2,
    manifest: {
      worldId: "w_mod_unit",
      seed: "MARS-99",
      modPackId: "vanilla-mars",
      schemaVersion: 2
    },
    simulation: {
      tick: 42,
      entityCount: 7
    },
    policy: {
      streamerSafeMode
    }
  })

  it("executes onChatTrigger and onPiecePlaced deterministically with seeded RNG", () => {
    const runtime = createSandboxedModRuntime({ cpuBudgetMs: 60 })
    const mod = makeManifest({
      modId: "det-spawner",
      source: `
        function onChatTrigger(api, event) {
          const r1 = api.nextRandom();
          const r2 = api.nextRandom();
          const x = Math.round((r1 * 20 - 10) * 100) / 100;
          const z = Math.round((r2 * 20 - 10) * 100) / 100;
          api.spawnPiece({ kind: "beacon", x, y: 0, z, colorHex: "#33ccff" });
          api.emitNotice("Spawned for " + api.getSeed() + " pieces=" + api.getPieceCount() + " text=" + event.text);
        }
        function onPiecePlaced(api, event) {
          api.emitNotice("Placed " + event.pieceKind + " near " + event.x + "," + event.z);
          api.playAudioCue("build_chime", "procedural-synth");
        }
      `
    })

    const run1 = runtime.executeHook(mod, "onChatTrigger", v2HostCtx(), {
      actorId: "u1",
      actorName: "Host",
      text: "!spark"
    })
    const run2 = runtime.executeHook(mod, "onChatTrigger", v2HostCtx(), {
      actorId: "u1",
      actorName: "Host",
      text: "!spark"
    })

    expect(run1.ok).toBe(true)
    expect(run1.invoked).toBe(true)
    expect(run1.actions).toEqual(run2.actions)
    expect(run1.actions).toHaveLength(2)
    expect(run1.actions[0]?.kind).toBe("spawn_piece")
    expect(run1.actions[1]).toEqual({
      kind: "emit_notice",
      message: "Spawned for MARS-99 pieces=7 text=!spark"
    })

    const placedRun = runtime.executeHook(mod, "onPiecePlaced", v2HostCtx(), {
      actorId: "u1",
      pieceId: "p_1",
      pieceKind: "solar_panel",
      x: 4,
      y: 0,
      z: -2
    })
    expect(placedRun.ok).toBe(true)
    expect(placedRun.actions).toEqual([
      { kind: "emit_notice", message: "Placed solar_panel near 4,-2" },
      { kind: "play_audio_cue", cue: "build_chime", provenance: "procedural-synth" }
    ])
  })

  it("blocks host-escape attempts (process, globalThis, constructor.constructor, infinite loop, action flood)", () => {
    const runtime = createSandboxedModRuntime({ cpuBudgetMs: 30, maxActions: 4 })

    // 1. Direct process access
    const processMod = makeManifest({
      modId: "esc-process",
      source: `
        function onChatTrigger(api) {
          if (typeof process !== "undefined") {
            api.emitNotice("LEAK:" + process.version);
          }
          return process.exit(1);
        }
      `
    })
    const procRes = runtime.executeHook(processMod, "onChatTrigger", v2HostCtx())
    expect(procRes.ok).toBe(false)
    expect(procRes.actions).toHaveLength(0)

    // 2. globalThis access
    const globalMod = makeManifest({
      modId: "esc-global",
      source: `
        function onChatTrigger(api) {
          if (typeof globalThis !== "undefined" && globalThis.process) {
            api.emitNotice("LEAK");
          }
          return globalThis.process.env;
        }
      `
    })
    const globalRes = runtime.executeHook(globalMod, "onChatTrigger", v2HostCtx())
    expect(globalRes.ok).toBe(false)
    expect(globalRes.actions).toHaveLength(0)

    // 3. constructor.constructor escape (both object and host API callback)
    const ctorMod = makeManifest({
      modId: "esc-ctor",
      source: `
        function onChatTrigger(api) {
          const fn = ({}).constructor.constructor("return process");
          api.emitNotice(String(fn()));
        }
      `
    })
    const ctorRes = runtime.executeHook(ctorMod, "onChatTrigger", v2HostCtx())
    expect(ctorRes.ok).toBe(false)
    expect(ctorRes.violation).toBe("sandbox_escape")
    expect(ctorRes.actions).toHaveLength(0)

    const apiCtorMod = makeManifest({
      modId: "esc-api-ctor",
      source: `
        function onChatTrigger(api) {
          const fn = api.getSeed.constructor.constructor("return process");
          api.emitNotice(String(fn()));
        }
      `
    })
    const apiCtorRes = runtime.executeHook(apiCtorMod, "onChatTrigger", v2HostCtx())
    expect(apiCtorRes.ok).toBe(false)
    expect(apiCtorRes.violation).toBe("sandbox_escape")
    expect(apiCtorRes.actions).toHaveLength(0)

    // 4. Infinite loop CPU timeout
    const loopMod = makeManifest({
      modId: "esc-loop",
      source: `
        function onChatTrigger() {
          while (true) {}
        }
      `
    })
    const startedAt = Date.now()
    const loopRes = runtime.executeHook(loopMod, "onChatTrigger", v2HostCtx())
    const elapsedMs = Date.now() - startedAt
    expect(loopRes.ok).toBe(false)
    expect(loopRes.violation).toBe("cpu_timeout")
    expect(elapsedMs).toBeLessThan(1000)

    // 5. Action quota enforcement
    const floodMod = makeManifest({
      modId: "esc-flood",
      source: `
        function onChatTrigger(api) {
          for (let i = 0; i < 20; i++) {
            api.emitNotice("spam " + i);
          }
        }
      `
    })
    const floodRes = runtime.executeHook(floodMod, "onChatTrigger", v2HostCtx())
    expect(floodRes.ok).toBe(false)
    expect(floodRes.violation).toBe("quota_exceeded")
    expect(floodRes.actions.length).toBeLessThanOrEqual(4)
  })

  it("enforces capability grants and mutes mod-unverified audio under Streamer Safe Mode", () => {
    const runtime = createSandboxedModRuntime()

    // Missing spawn_piece capability
    const readOnlyMod = makeManifest({
      modId: "read-only",
      capabilities: ["world_read", "chat_trigger"],
      source: `
        function onChatTrigger(api) {
          const spawned = api.spawnPiece({ kind: "beacon", x: 1, y: 0, z: 1 });
          const played = api.playAudioCue("ping", "procedural-synth");
          api.emitNotice("spawn=" + spawned.ok + " audio=" + played.ok);
        }
      `
    })
    const deniedRes = runtime.executeHook(readOnlyMod, "onChatTrigger", v2HostCtx())
    expect(deniedRes.ok).toBe(true)
    expect(deniedRes.deniedCapabilities).toContain("spawn_piece")
    expect(deniedRes.deniedCapabilities).toContain("audio_cue")
    expect(deniedRes.actions.filter((a) => a.kind === "spawn_piece")).toHaveLength(0)
    expect(deniedRes.actions).toContainEqual({
      kind: "emit_notice",
      message: "spawn=false audio=false"
    })

    // Missing chat_trigger capability blocks hook entry
    const noChatMod = makeManifest({
      modId: "no-chat",
      capabilities: ["world_read", "spawn_piece"],
      source: `function onChatTrigger(api) { api.emitNotice("should not run"); }`
    })
    const noChatRes = runtime.executeHook(noChatMod, "onChatTrigger", v2HostCtx())
    expect(noChatRes.ok).toBe(false)
    expect(noChatRes.violation).toBe("missing_capability")
    expect(noChatRes.deniedCapabilities).toEqual(["chat_trigger"])

    // Streamer Safe Mode blocks mod-unverified audio while allowing procedural-synth
    const audioMod = makeManifest({
      modId: "audio-check",
      capabilities: ["world_read", "chat_trigger", "audio_cue"],
      source: `
        function onChatTrigger(api) {
          const a = api.playAudioCue("custom_airhorn", "mod-unverified");
          const b = api.playAudioCue("mars_chime", "procedural-synth");
          api.emitNotice("unverifiedMuted=" + a.muted + " synthOk=" + b.ok);
        }
      `
    })

    const safeRes = runtime.executeHook(audioMod, "onChatTrigger", v2HostCtx(true))
    expect(safeRes.ok).toBe(true)
    expect(safeRes.mutedAudioCues).toHaveLength(1)
    expect(safeRes.mutedAudioCues[0]?.cue).toBe("custom_airhorn")
    expect(safeRes.mutedAudioCues[0]?.provenance).toBe("mod-unverified")
    expect(safeRes.actions).toEqual([
      { kind: "play_audio_cue", cue: "mars_chime", provenance: "procedural-synth" },
      { kind: "emit_notice", message: "unverifiedMuted=true synthOk=true" }
    ])

    const unsafeRes = runtime.executeHook(audioMod, "onChatTrigger", v2HostCtx(false))
    expect(unsafeRes.ok).toBe(true)
    expect(unsafeRes.mutedAudioCues).toHaveLength(0)
    expect(unsafeRes.actions).toContainEqual({
      kind: "play_audio_cue",
      cue: "custom_airhorn",
      provenance: "mod-unverified"
    })
  })

  it("executes a v1 mod script identically on v1 and v2 host compatibility adapters", () => {
    const runtime = createSandboxedModRuntime()
    const v1Mod = makeManifest({
      modId: "legacy-v1-mod",
      apiVersion: 1,
      capabilities: ["world_read", "spawn_piece", "chat_trigger", "audio_cue"],
      source: `
        function onChatTrigger(api, event) {
          const offset = Math.round(api.nextRandom() * 10);
          api.spawnPiece({
            kind: "supply_crate",
            x: offset,
            y: 0,
            z: -offset
          });
          api.playAudioCue("drop_flare", "openagents-owned");
          api.emitNotice("v" + api.apiVersion + ":" + api.getSeed() + ":" + api.getPieceCount() + ":" + event.text);
        }
      `
    })

    const v1Host: ModHostWorldV1Context = {
      engineVersion: 1,
      worldId: "w_compat",
      seed: "COMPAT-2026",
      pieceCount: 12,
      tick: 100,
      streamerSafeMode: true
    }
    const v2Host: ModHostWorldV2Context = {
      engineVersion: 2,
      manifest: {
        worldId: "w_compat",
        seed: "COMPAT-2026",
        modPackId: "vanilla-mars",
        schemaVersion: 2
      },
      simulation: {
        tick: 100,
        entityCount: 12
      },
      policy: {
        streamerSafeMode: true
      }
    }

    const event = { actorId: "host", text: "!supply", nonce: "n-1" }
    const resV1 = runtime.executeHook(v1Mod, "onChatTrigger", v1Host, event)
    const resV2 = runtime.executeHook(v1Mod, "onChatTrigger", v2Host, event)

    expect(resV1.ok).toBe(true)
    expect(resV2.ok).toBe(true)
    expect(resV1.engineVersion).toBe(1)
    expect(resV2.engineVersion).toBe(2)
    expect(resV2.actions).toEqual(resV1.actions)
    expect(resV2.deniedCapabilities).toEqual(resV1.deniedCapabilities)
    expect(resV2.mutedAudioCues).toEqual(resV1.mutedAudioCues)
  })
})

describe("GameBuilder Custom Content HTTP & WebSocket Streaming Integration", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-custom-mods-test-"))
    srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      idleFlushMs: 60_000,
      lanDiscovery: false
    })
  })

  afterAll(async () => {
    await srv.close()
    fs.rmSync(tmpGcsDir, { recursive: true, force: true })
  })

  it("validates GLB uploads, serves content-addressed immutable bytes, and rejects malformed/oversized/high-poly GLBs (400)", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Asset Forge",
        seed: "ASSET-1",
        ownerActorId: "host_1",
        ownerName: "Host"
      })
    })
    expect(createRes.status).toBe(200)
    const { worldId } = (await createRes.json()) as { worldId: string }

    // 1. Valid GLB upload succeeds
    const validGlb = buildUtilityBotGlbBytes("custom-bot-upload")
    const expectedSha = sha256Hex(validGlb)
    const uploadRes = await fetch(
      `${srv.url}/api/worlds/${worldId}/content/assets?name=custom-bot.glb&kind=glb&audioProvenance=openagents-owned`,
      {
        method: "POST",
        headers: {
          "Content-Type": "model/gltf-binary",
          "X-Actor-Id": "host_1"
        },
        body: new Uint8Array(validGlb)
      }
    )
    expect(uploadRes.status).toBe(200)
    const uploadBody = (await uploadRes.json()) as {
      ok: boolean
      asset: CustomAssetRef
      snapshot: WorldSnapshot
    }
    expect(uploadBody.ok).toBe(true)
    expect(uploadBody.asset.sha256).toBe(expectedSha)
    expect(uploadBody.asset.triangleCount).toBeGreaterThan(100)
    expect(uploadBody.asset.url).toBe(`/api/worlds/${worldId}/content/assets/${expectedSha}`)

    // 2. Content-addressed GET returns byte-for-byte identical GLB + immutable cache + ETag + 304
    const getRes = await fetch(`${srv.url}${uploadBody.asset.url}`)
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get("cache-control")).toContain("immutable")
    expect(getRes.headers.get("etag")).toBe(`"${expectedSha}"`)
    expect(getRes.headers.get("content-type")).toBe("model/gltf-binary")
    const fetchedBytes = new Uint8Array(await getRes.arrayBuffer())
    expect(Buffer.compare(Buffer.from(fetchedBytes), Buffer.from(validGlb))).toBe(0)
    expect(parseGlbSync(fetchedBytes, "fetched").triangleCount).toBe(uploadBody.asset.triangleCount)

    const notModifiedRes = await fetch(`${srv.url}${uploadBody.asset.url}`, {
      headers: { "If-None-Match": `"${expectedSha}"` }
    })
    expect(notModifiedRes.status).toBe(304)

    // 3. Non-owner upload is rejected (403)
    const nonOwnerRes = await fetch(`${srv.url}/api/worlds/${worldId}/content/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "random_guest",
        name: "sneaky.glb",
        dataBase64: Buffer.from(validGlb).toString("base64")
      })
    })
    expect(nonOwnerRes.status).toBe(403)

    // 4. Malformed GLB is rejected (400)
    const badGlbRes = await fetch(`${srv.url}/api/worlds/${worldId}/content/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "host_1",
        name: "broken.glb",
        dataBase64: Buffer.from([1, 2, 3, 4, 5, 6]).toString("base64")
      })
    })
    expect(badGlbRes.status).toBe(400)

    // 5. Oversized (> 2 MB) GLB is rejected (400)
    const hugeBuf = new Uint8Array(MAX_CUSTOM_ASSET_BYTES + 128)
    const hugeRes = await fetch(
      `${srv.url}/api/worlds/${worldId}/content/assets?name=huge.glb&kind=glb`,
      {
        method: "POST",
        headers: {
          "Content-Type": "model/gltf-binary",
          "X-Actor-Id": "host_1"
        },
        body: hugeBuf
      }
    )
    expect(hugeRes.status).toBe(400)

    // 6. High-poly GLB (> MAX_GLB_TRIANGLES) is rejected (400)
    const highPolyGlb = buildHighPolyGlbBytes(MAX_GLB_TRIANGLES + 500)
    expect(highPolyGlb.byteLength).toBeLessThan(MAX_CUSTOM_ASSET_BYTES)
    const highPolyRes = await fetch(
      `${srv.url}/api/worlds/${worldId}/content/assets?name=heavy.glb&kind=glb`,
      {
        method: "POST",
        headers: {
          "Content-Type": "model/gltf-binary",
          "X-Actor-Id": "host_1"
        },
        body: new Uint8Array(highPolyGlb)
      }
    )
    expect(highPolyRes.status).toBe(400)
    const highPolyBody = (await highPolyRes.json()) as { code?: string }
    expect(highPolyBody.code).toBe("GLB_TOO_MANY_TRIANGLES")
  })

  it("streams custom declarative ModPack, GLB assets, and sandboxed mod scripts automatically to joining WebSocket friends and runs chat/piece hooks", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Modded Frontier",
        seed: "MOD-STREAM-1",
        ownerActorId: "owner_1",
        ownerName: "Owner"
      })
    })
    const { worldId } = (await createRes.json()) as { worldId: string }

    // Upload a custom GLB asset
    const customGlb = buildUtilityBotGlbBytes("streamed-glb-v1")
    const glbRes = await fetch(`${srv.url}/api/worlds/${worldId}/content/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "owner_1",
        name: "scout.glb",
        kind: "glb",
        audioProvenance: "procedural-synth",
        dataBase64: Buffer.from(customGlb).toString("base64")
      })
    })
    expect(glbRes.status).toBe(200)
    const glbData = (await glbRes.json()) as { asset: CustomAssetRef }

    // Non-owner cannot upload custom mods (403)
    const forbiddenModRes = await fetch(`${srv.url}/api/worlds/${worldId}/content/mods`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "guest_2",
        modScript: {
          modId: "nope",
          name: "Nope",
          source: "function onTick() {}"
        }
      })
    })
    expect(forbiddenModRes.status).toBe(403)

    // Owner uploads declarative custom ModPack + sandboxed ModScript
    const customPack: ModPack = {
      id: "lunar-glider",
      name: "Lunar Glider",
      description: "Custom low gravity pack",
      gravity: -7.2,
      jumpVelocity: 12.0,
      moveSpeed: 9.8,
      roverTint: [0.3, 0.9, 0.7, 1.0],
      skyTint: [0.05, 0.08, 0.16, 1.0],
      ambientProvenance: "procedural-synth",
      customItems: [{ itemId: "lunar_wing", name: "Lunar Wing", qty: 1 }]
    }
    const modSource = `
      function onChatTrigger(api, event) {
        if (String(event.text || "").indexOf("!beacon") !== -1) {
          api.spawnPiece({ kind: "beacon", x: 5, y: 0, z: 5, colorHex: "#44ffaa" });
          api.emitNotice("Custom mod spawned beacon for " + event.actorName);
          api.playAudioCue("mod_beacon", "mod-unverified");
        }
      }
      function onPiecePlaced(api, event) {
        if (event.pieceKind === "solar_panel") {
          api.spawnPiece({ kind: "battery_pedestal", x: (event.x || 0) + 2, y: 0, z: event.z || 0 });
          api.emitNotice("Auto-paired battery with solar panel");
        }
      }
    `

    const modUploadRes = await fetch(`${srv.url}/api/worlds/${worldId}/content/mods`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "owner_1",
        modPack: customPack,
        activateModPack: true,
        modScript: {
          modId: "beacon-helper",
          name: "Beacon Helper",
          version: "1.0.0",
          apiVersion: 1,
          capabilities: ["world_read", "spawn_piece", "chat_trigger", "audio_cue"],
          source: modSource,
          enabled: true
        }
      })
    })
    expect(modUploadRes.status).toBe(200)

    // Newly joining WebSocket friend receives custom GLB, custom ModPack, and ModScript automatically in Welcome
    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${worldId}`
    const friendWs = new WebSocket(wsUrl)
    await new Promise<void>((r) => friendWs.once("open", () => r()))
    const welcomeP = waitForMessage(friendWs, (m) => m.type === "Welcome")
    friendWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: "friend_1",
        displayName: "Friend",
        pubKey: "ed25519:friend_1"
      })
    )
    const welcome = (await welcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(welcome.snapshot.manifest.modPackId).toBe("lunar-glider")
    expect(welcome.snapshot.manifest.customModPacks?.some((p) => p.id === "lunar-glider")).toBe(true)
    expect(welcome.snapshot.manifest.customAssets?.some((a) => a.sha256 === glbData.asset.sha256)).toBe(true)
    expect(welcome.snapshot.manifest.modScripts?.some((m) => m.modId === "beacon-helper")).toBe(true)

    // Friend can fetch the streamed GLB URL immediately with zero manual install
    const streamedGlbRes = await fetch(`${srv.url}${welcome.snapshot.manifest.customAssets![0]!.url}`)
    expect(streamedGlbRes.status).toBe(200)
    expect(new Uint8Array(await streamedGlbRes.arrayBuffer())).toEqual(customGlb)

    // Trigger mod via explicit HTTP trigger endpoint with Streamer Safe Mode enabled (mutes mod-unverified cue)
    const triggerRes = await fetch(
      `${srv.url}/api/worlds/${worldId}/content/mods/beacon-helper/trigger`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hook: "onChatTrigger",
          streamerSafeMode: true,
          event: { actorId: "owner_1", actorName: "Owner", text: "!beacon now" }
        })
      }
    )
    expect(triggerRes.status).toBe(200)
    const triggerBody = (await triggerRes.json()) as {
      ok: boolean
      spawnedPieces: ReadonlyArray<{ kind: string }>
      result: { mutedAudioCues: ReadonlyArray<{ cue: string }> }
    }
    expect(triggerBody.ok).toBe(true)
    expect(triggerBody.spawnedPieces).toHaveLength(1)
    expect(triggerBody.spawnedPieces[0]?.kind).toBe("beacon")
    expect(triggerBody.result.mutedAudioCues).toHaveLength(1)

    // Trigger mod via live stream chat hook and verify friend receives SnapshotSync with new beacon
    const chatSyncP = waitForMessage(
      friendWs,
      (m) =>
        m.type === "SnapshotSync" &&
        Boolean(m.notice?.includes("Viewer42")) &&
        m.snapshot.pieces.some((p) => p.ownerActorId === "mod:beacon-helper" && p.kind === "beacon")
    )
    const chatRes = await fetch(`${srv.url}/api/worlds/${worldId}/stream-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "demo",
        channel: "live",
        sender: "Viewer42",
        text: "!beacon drop"
      })
    })
    expect(chatRes.status).toBe(200)
    const chatSync = (await chatSyncP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
    expect(chatSync.notice).toContain("Viewer42")

    // Trigger onPiecePlaced hook when friend places a solar_panel
    const placeSyncP = waitForMessage(
      friendWs,
      (m) =>
        m.type === "SnapshotSync" &&
        m.snapshot.pieces.some(
          (p) => p.ownerActorId === "mod:beacon-helper" && p.kind === "battery_pedestal"
        )
    )
    friendWs.send(
      JSON.stringify({
        type: "Command",
        command: {
          kind: "PlacePiece",
          commandId: "cmd_place_solar_1",
          pieceId: "solar_friend_1",
          actorId: "friend_1",
          actorName: "Friend",
          wallTimeMs: Date.now(),
          pieceKind: "solar_panel",
          x: 10,
          y: 0,
          z: 10,
          rotY: 0
        }
      })
    )
    const placeSync = (await placeSyncP) as Extract<ServerWireMessage, { type: "SnapshotSync" }>
    expect(
      placeSync.snapshot.pieces.some(
        (p) => p.ownerActorId === "mod:beacon-helper" && p.kind === "battery_pedestal"
      )
    ).toBe(true)

    friendWs.close()
  })
})
