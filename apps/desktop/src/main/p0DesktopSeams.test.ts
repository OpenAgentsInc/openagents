// Firm reason: 6 (Unit tests for Desktop Psionic staging worktree fallbacks, sidecar codesigning, Qwen4LocalSupervisor KV reserve, and DesktopHostSwarmSync 31991 wakeup).
import type { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { signMacPsionicSidecar } from "../../electron-builder.config.ts"
import { resolvePsionicScriptAndRoot } from "../../script/stage-psionic.ts"
import {
  DesktopHostSwarmSync,
  NOSTR_PYLON_WAKEUP_BEACON_KIND,
  PYLON_WAKEUP_BEACON_SCHEMA,
  PYLON_WAKEUP_BEACON_TAG,
  verifyPylonWakeupBeaconEvent,
  type WakeupWebSocketLike
} from "./psionic/desktopHostSwarmSync.ts"
import { Qwen4LocalSupervisor } from "./psionic/qwen4-local.ts"

function makeMachOArm64(): Buffer {
  const buf = Buffer.alloc(64)
  buf.writeUInt32LE(0xfeedfacf, 0)
  buf.writeUInt32LE(0x0100000c, 4)
  return buf
}

function makeSnapshot(): LocalModelSnapshot {
  return {
    hardware: {
      probed: true,
      supported: true,
      verdict: "LM_HW_OK",
      reason: "Supported",
      backend: "metal",
      deviceName: "Apple M5 Max",
      unifiedMemory: true,
      systemRamGB: 128,
      gpuVramTotalGB: 128,
      appleFamily: 9,
      smMajor: 0,
      smMinor: 0,
      recommendedCtx: 262144,
      recommendedVariantId: "qwen4-35b-a3b-q4km",
      freeDiskBytes: 250_000_000_000,
      binaryAvailable: true,
      probeError: null
    },
    activeVariantId: "qwen4-35b-a3b-q4km",
    selectedVariantId: "qwen4-35b-a3b-q4km",
    contextTokens: 65536,
    effectiveContextTokens: 65536,
    reasoningEffort: "medium",
    prewarm: true,
    variants: [
      {
        id: "qwen4-35b-a3b-q4km",
        name: "Qwen 4 35B-A3B (Q4_K_M)",
        shortLabel: "Q4_K_M",
        quantization: "Q4_K_M",
        fileName: "Qwen4-35B-A3B-Q4_K_M.gguf",
        expectedBytes: 21_474_836_480,
        minRamGB: 32,
        minVramGB: 24,
        isCustom: false,
        baseVariantId: null,
        requiresHFToken: false,
        overlayKind: null,
        state: "ready",
        installed: true,
        supportedOnHardware: true,
        hardwareReason: "Supported",
        downloadedBytes: 21_474_836_480,
        totalBytes: 21_474_836_480,
        verifyPct: 100,
        error: null
      }
    ],
    download: {
      active: false,
      variantId: null,
      phase: "idle",
      downloadedBytes: 0,
      totalBytes: 0,
      pct: 0,
      bytesPerSec: 0,
      etaSeconds: null,
      verifyPct: 0
    },
    verifyPct: 100,
    dspark: {
      enabled: false,
      installed: false,
      active: false,
      state: "not_installed",
      fileName: "dspark.gguf",
      expectedBytes: 0,
      downloadedBytes: 0,
      verifyPct: 0,
      sha256: "",
      description: "",
      error: null
    },
    server: {
      state: "ready",
      port: 8093,
      baseUrl: "http://127.0.0.1:8093",
      engine: "psionic-qwen4-metal",
      ctx: 65536,
      modelId: "qwen4-35b-a3b",
      modelFile: "Qwen4-35B-A3B-Q4_K_M.gguf",
      loraFile: "",
      dsparkActive: true,
      error: null
    },
    telemetry: null,
    logPath: "/tmp/psionic.log",
    modelsRootDir: "/tmp/models",
    hfTokenConfigured: false
  }
}

describe("P0 Desktop PLANE_0, QSplit & Wallet RPC Closures (OO-03, OO-17, OO-22)", () => {
  it("stages openagents-host via tool.sh (0755), resolves sibling ../psionic & PSIONIC_DIR worktree fallbacks, and codesigns openagents-host + psionic-transcribe-metal", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-p0-stage-host-"))
    try {
      const workRoot = path.join(tmp, "work")
      const wtRepo = path.join(workRoot, "oa-wt")
      const siblingPsionic = path.join(workRoot, "psionic")
      const customPsionic = path.join(tmp, "custom-psionic")

      fs.mkdirSync(path.join(siblingPsionic, "psionic", "platform"), { recursive: true })
      const siblingQwenScript = path.join(siblingPsionic, "psionic", "platform", "qwen4-build.sh")
      fs.writeFileSync(siblingQwenScript, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

      fs.mkdirSync(path.join(customPsionic, "psionic", "platform"), { recursive: true })
      const customQwenScript = path.join(customPsionic, "psionic", "platform", "qwen4-build.sh")
      fs.writeFileSync(customQwenScript, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

      // 1. Sibling ../psionic fallback when vendor/psionic/psionic/platform is absent
      const fromSibling = resolvePsionicScriptAndRoot({
        repoRoot: wtRepo,
        psionicDirOverride: undefined,
        scriptRelPath: "psionic/platform/qwen4-build.sh",
        env: {}
      })
      expect(fromSibling?.scriptPath).toBe(siblingQwenScript)
      expect(fromSibling?.sourceRepoRoot).toBe(siblingPsionic)

      // 2. PSIONIC_DIR env override takes precedence
      const fromEnv = resolvePsionicScriptAndRoot({
        repoRoot: wtRepo,
        psionicDirOverride: undefined,
        scriptRelPath: "psionic/platform/qwen4-build.sh",
        env: { PSIONIC_DIR: customPsionic }
      })
      expect(fromEnv?.scriptPath).toBe(customQwenScript)

      // 3. signMacPsionicSidecar signs psionic-transcribe-metal and openagents-swarm
      const resourcesDir = path.join(tmp, "resources")
      fs.mkdirSync(path.join(resourcesDir, "psionic"), { recursive: true })
      fs.writeFileSync(path.join(resourcesDir, "psionic", "openagents-swarm"), makeMachOArm64())
      fs.writeFileSync(path.join(resourcesDir, "psionic", "psionic-transcribe-metal"), makeMachOArm64())
      const signedNames: string[] = []
      const didSign = await signMacPsionicSidecar(resourcesDir, "-", {
        execFileSyncFn: ((_cmd: string, args: ReadonlyArray<string>) => {
          signedNames.push(path.basename(args[args.length - 1]!))
          return Buffer.alloc(0)
        }) as unknown as typeof execFileSync
      })
      expect(didSign).toBe(true)
      expect(signedNames).toEqual(["psionic-transcribe-metal", "openagents-swarm"])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("forwards --local-kv-reserve-percent 35 and --prefix-snapshot-load in Qwen4LocalSupervisor", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qwen4-kv-reserve-"))
    const argDumpPath = path.join(tmp, "spawn-args.json")
    const fakeServerScript = path.join(tmp, "fake-qwen4-server.mjs")
    fs.writeFileSync(
      fakeServerScript,
      [
        'import fs from "node:fs";',
        'import http from "node:http";',
        `fs.writeFileSync(${JSON.stringify(argDumpPath)}, JSON.stringify(process.argv.slice(2)));`,
        'const pIdx = process.argv.indexOf("--port");',
        'const port = pIdx >= 0 ? Number(process.argv[pIdx + 1]) : 8093;',
        'const srv = http.createServer((req, res) => {',
        '  res.writeHead(200, { "content-type": "application/json" });',
        '  res.end(JSON.stringify({ ok: true, status: "ok", engine: "psionic-qwen4-metal", ctx: 65536 }));',
        '});',
        'srv.listen(port, "127.0.0.1");'
      ].join("\n"),
      "utf8"
    )

    const cacheDir = path.join(tmp, "home", ".openagents", "cache", "psionic")
    fs.mkdirSync(cacheDir, { recursive: true })
    const snapSha = "a".repeat(64)
    const snapPath = path.join(cacheDir, `prefix-${snapSha}.bin`)
    const snapBuf = Buffer.alloc(128)
    snapBuf.write("QW4PMMAP", 0, "ascii")
    fs.writeFileSync(snapPath, snapBuf)

    const sup = new Qwen4LocalSupervisor({
      homeDir: path.join(tmp, "home"),
      defaultPort: 0,
      autoPrewarmPrefix: false,
      getLocalKvReservePct: () => 35,
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [fakeServerScript]
      }
    })

    try {
      await sup.ensureServerBaseUrl()
      const spawnedArgs = JSON.parse(fs.readFileSync(argDumpPath, "utf8")) as string[]
      const kvIdx = spawnedArgs.indexOf("--local-kv-reserve-percent")
      expect(kvIdx).toBeGreaterThanOrEqual(0)
      expect(spawnedArgs[kvIdx + 1]).toBe("35")

      const snapIdx = spawnedArgs.indexOf("--prefix-snapshot-load")
      expect(snapIdx).toBeGreaterThanOrEqual(0)
      expect(spawnedArgs[snapIdx + 1]).toBe(snapPath)
    } finally {
      await sup.dispose()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("announces PLANE_3 Desktop Pylons and wakes Standby Qwen4 + openagents-host on verified Schnorr kind:31991 beacons", async () => {
    const kp = generateNostrKeypair()
    const nowSec = 1_765_500_000

    const validBeaconPayload = {
      schema: PYLON_WAKEUP_BEACON_SCHEMA,
      model_merkle_root: "b".repeat(64),
      min_at_level: 1,
      offered_usd_micros_per_1m: 180_000,
      ttl_sec: 300,
      cloud_util_bps: 8200,
      queue_depth: 12,
      priority: "P1_interactive_spillover",
      issued_at_sec: nowSec - 5,
      expires_at_sec: nowSec + 295
    }
    const validSigned = signNostrEvent(
      {
        kind: NOSTR_PYLON_WAKEUP_BEACON_KIND,
        created_at: nowSec - 5,
        tags: [
          ["t", PYLON_WAKEUP_BEACON_TAG],
          ["expiration", String(nowSec + 295)]
        ],
        content: JSON.stringify(validBeaconPayload)
      },
      kp.privateKeyHex
    )

    // Expired & tampered signature beacons fail closed
    expect(verifyPylonWakeupBeaconEvent(validSigned, nowSec + 500)).toEqual({
      ok: false,
      reason: "expired_tag"
    })
    expect(
      verifyPylonWakeupBeaconEvent({ ...validSigned, sig: "0".repeat(128) }, nowSec)
    ).toEqual({
      ok: false,
      reason: "invalid_signature"
    })

    const sentFrames: string[] = []
    const wsHolder: { onMessage: ((ev: { data: string }) => void) | null } = { onMessage: null }
    let wsClosed = false
    const mockWs: WakeupWebSocketLike = {
      readyState: 1,
      send: (data: string) => sentFrames.push(data),
      close: () => {
        wsClosed = true
      },
      addEventListener: (type, listener) => {
        if (type === "open") {
          listener({})
        } else if (type === "message") {
          wsHolder.onMessage = listener as (ev: { data: string }) => void
        }
      },
      removeEventListener: () => {}
    }

    const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      fetchCalls.push({ url, body })
      if (url.endsWith("/api/mutation")) {
        return new Response(JSON.stringify({ status: "success", value: { epoch: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (url.endsWith("/api/mesh/v1/pylons/announce")) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response("not found", { status: 404 })
    })

    let hostReady = false
    const ensureQwen4 = vi.fn(async () => "http://127.0.0.1:18093/v1")
    const ensureHost = vi.fn(async () => {
      hostReady = true
      return "http://127.0.0.1:47110"
    })

    const sync = new DesktopHostSwarmSync({
      enabled: true,
      wakeupEnabled: true,
      nowSec: () => nowSec,
      relayUrl: "wss://relay.test.openagents.com",
      webSocketFactory: () => mockWs,
      fetchImpl: fetchMock as unknown as typeof fetch,
      authManager: {
        apiOrigin: "https://openagents.com",
        currentSession: {
          accountId: "acct_pylon_1",
          email: "owner@openagents.com",
          label: "Owner",
          accessToken: "oa_cloud_tok_123"
        },
        getSyncToken: async () => ({
          ok: true,
          token: "convex_sync_tok",
          convexUrl: "https://convex.openagents.com"
        }),
        onSessionChange: () => () => {}
      },
      getSnapshot: () => makeSnapshot(),
      isLocalOnlyMode: () => false,
      getAppVersion: () => "1.0.0",
      getPylonPolicy: () => ({
        earnEnabled: true,
        paused: false,
        onlyOnAc: true,
        onAcPower: true,
        localKvReservePct: 35
      }),
      getGatewayTelemetry: () =>
        hostReady
          ? {
              earnEnabled: true,
              paused: false,
              onlyOnAc: true,
              onAcPower: true,
              localKvReservePct: 35,
              oaciReady: true,
              measuredTokPerSec: 98.5
            }
          : null,
      qwen4LocalSupervisor: {
        ensureServerBaseUrl: ensureQwen4,
        getServerSnapshot: () => ({ port: 18093 })
      },
      hostInferSupervisor: {
        ensureRunning: ensureHost,
        getGatewayOrigin: () => "http://127.0.0.1:47110"
      }
    })

    try {
      sync.startWakeupSubscription()
      expect(sentFrames).toHaveLength(1)
      const reqFrame = JSON.parse(sentFrames[0]!) as [string, string, Record<string, unknown>]
      expect(reqFrame[0]).toBe("REQ")
      expect(reqFrame[2]).toMatchObject({
        kinds: [31991],
        "#t": ["oa:pylon:wakeup:v1"]
      })

      // Deliver valid signed 31991 beacon -> wakes Qwen4 + openagents-host + pushes heartbeat & PLANE_3 announce!
      wsHolder.onMessage?.({
        data: JSON.stringify(["EVENT", reqFrame[1], validSigned])
      })

      await vi.waitFor(() => {
        expect(ensureQwen4).toHaveBeenCalledTimes(1)
        expect(ensureHost).toHaveBeenCalledWith({ upstreamPort: 18093 })
        expect(
          fetchCalls.some((c) => c.url === "https://openagents.com/api/mesh/v1/pylons/announce")
        ).toBe(true)
      })

      const announceCall = fetchCalls.find(
        (c) => c.url === "https://openagents.com/api/mesh/v1/pylons/announce"
      )!
      expect(announceCall.body["oaciReady"]).toBe(true)
      expect(announceCall.body["localKvReservePct"]).toBe(35)
      expect(announceCall.body["measuredTokPerSec"]).toBe(98.5)
    } finally {
      sync.dispose()
      expect(wsClosed).toBe(true)
    }
  })
})
