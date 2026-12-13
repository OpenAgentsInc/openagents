// Firm reason: 6 (Unit tests for OO-03 & OO-17 & OO-22 Desktop PLANE_0, HostInferLocalSupervisor, 31991 wakeup, QSplitSessionBindingManager IPC, and DesktopWalletRpcServer lifecycle).
import type { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"
import { HOST_INFER_GATEWAY_SCHEMA_ID } from "@openagentsinc/shared/agent-q-routing.ts"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { SeedCustody, WALLET_RPC_SCHEMA_VERSION } from "@openagentsinc/wallet"
import { signMacPsionicSidecar } from "../../electron-builder.config.ts"
import { stageHostDaemonIfPossible } from "../../script/stage-host-daemon.ts"
import { resolvePsionicScriptAndRoot } from "../../script/stage-psionic.ts"
import { DESKTOP_TARGETS } from "../../script/utils.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import {
  applyExecutionTargetForRuntime,
  applyInferenceTargetForRuntime,
  executeSplitSlashCommandInDesktop,
  handleSplitRoutingIdeInvoke
} from "./ipc/splitRoutingIpc.ts"
import { DesktopLocalKeyManager } from "./localEncryptionKeyManager.ts"
import { AgentQSplitRouter } from "./psionic/agentQSplitRouter.ts"
import {
  DesktopHostSwarmSync,
  NOSTR_PYLON_WAKEUP_BEACON_KIND,
  PYLON_WAKEUP_BEACON_SCHEMA,
  PYLON_WAKEUP_BEACON_TAG,
  verifyPylonWakeupBeaconEvent,
  type WakeupWebSocketLike
} from "./psionic/desktopHostSwarmSync.ts"
import {
  buildHostInferSpawnArgs,
  HostInferLocalSupervisor,
  resolveHostDaemonBinaryPath
} from "./psionic/host-infer-local.ts"
import { Qwen4LocalSupervisor } from "./psionic/qwen4-local.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "./storage.ts"
import {
  buildDesktopMainWalletLayer,
  createDesktopSpendApprovalHandler,
  startDesktopMainWalletRpc
} from "./wallet/desktopWalletMainRuntime.ts"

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

      // 3. stageHostDaemonIfPossible compiles apps/daemon/host.coax via tool.sh with COAX_TOOL_BUILD_ONLY=1
      const hostCoax = path.join(wtRepo, "apps", "daemon", "host.coax")
      const toolSh = path.join(wtRepo, "vendor", "coax", "coax", "web", "tool.sh")
      const coaxBin = path.join(wtRepo, "vendor", "coax", "coax", "bin", "coax")
      fs.mkdirSync(path.dirname(hostCoax), { recursive: true })
      fs.mkdirSync(path.dirname(toolSh), { recursive: true })
      fs.mkdirSync(path.dirname(coaxBin), { recursive: true })
      fs.writeFileSync(hostCoax, "// host.coax\n")
      fs.writeFileSync(toolSh, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      fs.writeFileSync(coaxBin, "fake-coax-compiler-v1", { mode: 0o755 })
      const coaxHash = crypto.createHash("sha256").update("fake-coax-compiler-v1").digest("hex")

      const stagingDir = path.join(tmp, "stage-darwin-arm64")
      fs.mkdirSync(stagingDir, { recursive: true })
      const stagedFiles: string[] = []
      let seenBuildOnlyEnv: string | undefined

      const stagedOk = stageHostDaemonIfPossible({
        repoRoot: wtRepo,
        stagingDir,
        target: DESKTOP_TARGETS.find((t) => t.target === "darwin-arm64")!,
        binaryFormat: "macho-arm64",
        hostPlatform: "darwin",
        hostArch: "arm64",
        env: {},
        coaxBin,
        execFileSyncFn: ((cmd: string, args: ReadonlyArray<string>, opts?: { env?: NodeJS.ProcessEnv }) => {
          if (cmd === "bash" && args[0] === toolSh && args[1] === hostCoax) {
            seenBuildOnlyEnv = opts?.env?.["COAX_TOOL_BUILD_ONLY"]
            const outBin = path.join(path.dirname(toolSh), "build", "tools", `host-${coaxHash}`)
            fs.mkdirSync(path.dirname(outBin), { recursive: true })
            fs.writeFileSync(outBin, makeMachOArm64())
          }
          return ""
        }) as unknown as typeof execFileSync,
        validateBinary: () => {},
        stagedFiles
      })

      expect(stagedOk).toBe(true)
      expect(seenBuildOnlyEnv).toBe("1")
      expect(stagedFiles).toContain("openagents-host")
      const stagedHostPath = path.join(stagingDir, "openagents-host")
      expect(fs.existsSync(stagedHostPath)).toBe(true)
      if (process.platform !== "win32") {
        expect(fs.statSync(stagedHostPath).mode & 0o777).toBe(0o755)
      }

      // OA_SKIP_HOST_DAEMON=1 skips cleanly
      expect(
        stageHostDaemonIfPossible({
          repoRoot: wtRepo,
          stagingDir,
          target: DESKTOP_TARGETS.find((t) => t.target === "darwin-arm64")!,
          binaryFormat: "macho-arm64",
          hostPlatform: "darwin",
          hostArch: "arm64",
          env: { OA_SKIP_HOST_DAEMON: "1" },
          execFileSyncFn: (() => "") as unknown as typeof execFileSync,
          validateBinary: () => {},
          stagedFiles: []
        })
      ).toBe(false)

      // 4. signMacPsionicSidecar signs openagents-host and psionic-transcribe-metal
      const resourcesDir = path.join(tmp, "resources")
      fs.mkdirSync(path.join(resourcesDir, "psionic"), { recursive: true })
      fs.writeFileSync(path.join(resourcesDir, "psionic", "openagents-host"), makeMachOArm64())
      fs.writeFileSync(path.join(resourcesDir, "psionic", "psionic-transcribe-metal"), makeMachOArm64())
      const signedNames: string[] = []
      const didSign = await signMacPsionicSidecar(resourcesDir, "-", {
        execFileSyncFn: ((_cmd: string, args: ReadonlyArray<string>) => {
          signedNames.push(path.basename(args[args.length - 1]!))
          return Buffer.alloc(0)
        }) as unknown as typeof execFileSync
      })
      expect(didSign).toBe(true)
      expect(signedNames).toEqual(["psionic-transcribe-metal", "openagents-host"])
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

  it("supervises openagents-host in HostInferLocalSupervisor, controls Pylon policy, and proxies local requests with X-Psionic-Request-Tier: local", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-host-infer-sup-"))
    const spawnArgsFile = path.join(tmp, "host-args.json")
    const fakeHostBin = path.join(tmp, "fake-openagents-host.mjs")

    // Mock openagents-host implementing /v1/infer/info, /v1/infer/grant, /v1/infer/pylon, and /v1/chat/completions
    fs.writeFileSync(
      fakeHostBin,
      [
        'import crypto from "node:crypto";',
        'import fs from "node:fs";',
        'import http from "node:http";',
        `fs.writeFileSync(${JSON.stringify(spawnArgsFile)}, JSON.stringify(process.argv.slice(2)));`,
        'const args = process.argv.slice(2);',
        'const val = (flag, d) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : d; };',
        'const port = Number(val("--infer-port", "0"));',
        'const portFile = val("--infer-port-file", "");',
        'let earnEnabled = args.includes("--pylon-earn");',
        'let paused = args.includes("--pylon-paused");',
        'let onlyOnAc = !args.includes("--allow-on-battery");',
        'let localKvReservePct = Number(val("--local-kv-reserve-pct", "35"));',
        'const grantSecretHex = "11".repeat(32);',
        'const hostId = "22".repeat(32);',
        'let lastChatHeaders = {};',
        'const infoJson = () => ({',
        `  schema: ${JSON.stringify(HOST_INFER_GATEWAY_SCHEMA_ID)},`,
        '  protocolVersion: 1,',
        '  hostId,',
        '  oaciReady: earnEnabled && !paused,',
        '  pylonEarnEnabled: earnEnabled,',
        '  pylonPaused: paused,',
        '  onlyOnAc,',
        '  onAcPower: true,',
        '  localKvReservePct,',
        '  queueDepth: 0,',
        '  activeTierCounts: { local: 0, trusted: 0, mesh: 0 },',
        '  models: [{ id: "qwen4-35b-a3b", measuredTokPerSec: 112.4 }]',
        '});',
        'const srv = http.createServer((req, res) => {',
        '  let body = "";',
        '  req.on("data", (c) => (body += c));',
        '  req.on("end", () => {',
        '    if (req.url === "/v1/infer/info") {',
        '      res.writeHead(200, { "content-type": "application/json" });',
        '      res.end(JSON.stringify(infoJson()));',
        '      return;',
        '    }',
        '    if (req.url === "/v1/infer/grant") {',
        '      res.writeHead(200, { "content-type": "application/json" });',
        '      res.end(JSON.stringify({ ok: true, hostId, grantId: "33".repeat(32), epoch: 1, expiresAtMs: Date.now() + 3600000, tier: "local", rights: ["infer"], grantSecretHex }));',
        '      return;',
        '    }',
        '    if (!req.headers["x-oa-signature"]) {',
        '      res.writeHead(403, { "content-type": "application/json" });',
        '      res.end(JSON.stringify({ error: "missing signature" }));',
        '      return;',
        '    }',
        '    if (req.url === "/v1/infer/pylon") {',
        '      const patch = JSON.parse(body || "{}");',
        '      if (typeof patch.earnEnabled === "boolean") earnEnabled = patch.earnEnabled;',
        '      if (typeof patch.paused === "boolean") paused = patch.paused;',
        '      if (typeof patch.onlyOnAc === "boolean") onlyOnAc = patch.onlyOnAc;',
        '      if (typeof patch.localKvReservePct === "number") localKvReservePct = patch.localKvReservePct;',
        '      res.writeHead(200, { "content-type": "application/json" });',
        '      res.end(JSON.stringify(infoJson()));',
        '      return;',
        '    }',
        '    if (req.url === "/v1/chat/completions") {',
        '      lastChatHeaders = req.headers;',
        '      res.writeHead(200, { "content-type": "application/json", "x-upstream-tier": "local" });',
        '      res.end(JSON.stringify({ ok: true, signedHostId: req.headers["x-oa-host-id"], lastChatHeaders }));',
        '      return;',
        '    }',
        '    res.writeHead(404); res.end();',
        '  });',
        '});',
        'srv.listen(port, "127.0.0.1", () => {',
        '  const bound = srv.address().port;',
        '  if (portFile) fs.writeFileSync(portFile, `${bound} ${hostId}\\n`);',
        '});'
      ].join("\n"),
      "utf8"
    )

    // Binary path resolution checks
    const envBinFile = path.join(tmp, "custom-openagents-host")
    fs.writeFileSync(envBinFile, "bin")
    expect(resolveHostDaemonBinaryPath({ env: { OPENAGENTS_HOST_BIN: envBinFile } })).toBe(
      envBinFile
    )
    expect(
      buildHostInferSpawnArgs({
        inferPort: 47110,
        upstreamPort: 8093,
        portFilePath: "/tmp/openagents-host.port",
        earnEnabled: true,
        onlyOnAc: true,
        localKvReservePct: 35
      })
    ).toEqual([
      "serve",
      "--no-relay",
      "--infer-enable",
      "--infer-test-loopback",
      "--infer-port",
      "47110",
      "--infer-upstream-port",
      "8093",
      "--infer-port-file",
      "/tmp/openagents-host.port",
      "--local-kv-reserve-pct",
      "35",
      "--pylon-earn",
      "--only-on-ac"
    ])

    const sup = new HostInferLocalSupervisor({
      homeDir: path.join(tmp, "home"),
      defaultPort: 0,
      getUpstreamPort: () => 18093,
      getEarnEnabled: () => true,
      getLocalKvReservePct: () => 35,
      spawnCommand: {
        command: process.execPath,
        prefixArgs: [fakeHostBin]
      }
    })

    try {
      const origin = await sup.ensureRunning()
      expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

      const telemetry0 = sup.getLatestGatewayTelemetry()
      expect(telemetry0?.earnEnabled).toBe(true)
      expect(telemetry0?.oaciReady).toBe(true)
      expect(telemetry0?.localKvReservePct).toBe(35)
      expect(telemetry0?.measuredTokPerSec).toBe(112.4)

      const proxyBase = sup.getLocalProxyBaseUrl()
      expect(proxyBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/)

      // Route an unsigned local OpenAI request through getLocalProxyBaseUrl() -> arrives signed at openagents-host!
      const chatRes = await fetch(`${proxyBase}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "ping" }] })
      })
      expect(chatRes.status).toBe(200)
      expect(chatRes.headers.get("x-psionic-request-tier")).toBe("local")
      const chatJson = (await chatRes.json()) as { ok: boolean; signedHostId: string }
      expect(chatJson.ok).toBe(true)
      expect(chatJson.signedHostId).toBe("22".repeat(32))

      // Live POST /v1/infer/pylon policy update
      const updated = await sup.controlPylon({ paused: true, localKvReservePct: 45 })
      expect(updated.paused).toBe(true)
      expect(updated.oaciReady).toBe(false)
      expect(updated.localKvReservePct).toBe(45)
    } finally {
      await sup.stop()
      expect(sup.getLocalProxyBaseUrl()).toBeNull()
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

  it("wires QSplitSessionBindingManager through Desktop splitRoutingIpc (/infer & /exec), StepZeroProbe, workspace-context clear, and <context_delta>", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "oa-qsplit-ipc-"))
    fs.writeFileSync(path.join(tmpRepo, "README.md"), "# Local Workspace\n")

    let prefs: DesktopPrefs = {
      ...DEFAULT_DESKTOP_PREFS,
      selectedModel: "agent-q/agent-q",
      agentQInferenceTarget: "local",
      agentQExecutionTarget: "local"
    }
    const splitBindings = new Map<string, unknown>()
    const contextNotes: Array<{ convId: string; note: string }> = []
    const clearedConvs: string[] = []
    let remoteWorldClosed = false
    let activeRemoteExec: { hostId: string; hostLabel: string; cwd: string } | null = null

    const tailscaleJson = JSON.stringify({
      Self: { HostName: "mac", OS: "macOS", UserID: 9, Online: true, TailscaleIPs: ["100.64.0.1"] },
      Peer: {
        p1: {
          HostName: "workstation-4090",
          OS: "linux",
          UserID: 9,
          Online: true,
          CurAddr: "10.0.0.8:41641",
          TailscaleIPs: ["100.64.0.2"]
        }
      }
    })

    const router = new AgentQSplitRouter({
      getPrefs: () => prefs,
      getActiveCwd: () => tmpRepo,
      stateDir: null,
      runTailscaleStatusJson: async () => tailscaleJson,
      fetchImpl: (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url === "http://100.64.0.2:47110/v1/infer/info") {
          return new Response(
            JSON.stringify({
              schema: HOST_INFER_GATEWAY_SCHEMA_ID,
              protocolVersion: 1,
              hostId: "f".repeat(64),
              label: "workstation-4090",
              enabled: true,
              state: "ready",
              backend: "cuda",
              gpuName: "RTX 4090",
              models: [{ id: "qwen4-35b-a3b", contextTokens: 262144, mtpReady: true, visionReady: false }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch,
      onWorkspaceContextClear: (convId) => clearedConvs.push(convId),
      createRemoteExecutionWorld: ({ hostIp, hostLabel, rootCwd }) => ({
        world: {
          worldId: `remote-host:${hostIp}`,
          isolationKind: "remote-host",
          rootCwd,
          probeStepZero: async () => ({
            os: "linux",
            arch: "x86_64",
            shell: "/bin/bash",
            cwd: rootCwd,
            gitBranch: "main",
            gitHead: "deadbeef1234",
            gitDirtyCount: 2,
            topLevelEntries: ["Cargo.toml", "src"],
            toolchains: ["rustc 1.86"]
          }),
          fs: {
            readText: async () => "",
            writeText: async () => {},
            exists: async () => true,
            listDir: async () => ["Cargo.toml", "src"]
          },
          subprocess: {
            exec: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false })
          },
          worktrees: {
            createIsolated: async (_ref, dir) => dir,
            removeIsolated: async () => {}
          }
        },
        client: {} as never,
        hostId: "f".repeat(64),
        hostLabel,
        rootCwd,
        close: () => {
          remoteWorldClosed = true
        }
      })
    })

    const fakeRt = {
      activeCwd: tmpRepo,
      prefs,
      store: {
        savePrefs: (patch: Partial<DesktopPrefs>) => {
          prefs = { ...prefs, ...patch }
          fakeRt.prefs = prefs
          return prefs
        }
      },
      agentQSplitRouter: router,
      qwen4TelemetryHub: {
        setRemoteInferenceRoute: () => {}
      },
      windowBus: {
        pushIdeEventToWeb: () => {},
        pushEventToWeb: () => {}
      },
      engine: {
        getActiveConversationId: () => "conv-split-1",
        resolveSessionIdForConversation: (c: string) => `ses-${c}`,
        getConversationRemoteExecution: () => activeRemoteExec,
        bindConversationRemoteExecution: async (
          _convId: string,
          binding: { hostId: string; hostLabel: string; cwd: string } | null
        ) => {
          activeRemoteExec = binding
          return null
        },
        setConversationSplitBinding: (convId: string, binding: unknown) => {
          splitBindings.set(convId, binding)
        },
        queueConversationContextNote: (convId: string, note: string) => {
          contextNotes.push({ convId, note })
        },
        setCwd: () => true
      }
    } as unknown as DesktopRuntime

    try {
      await router.refreshHosts({ force: true })

      // 1. IPC splitRoutingSetInferenceTarget updates QSplitSessionBindingManager + engine.setConversationSplitBinding
      const infRes = await handleSplitRoutingIdeInvoke(
        { ensureRuntime: () => fakeRt } as never,
        "splitRoutingSetInferenceTarget",
        { target: "workstation-4090", conversationId: "conv-split-1" }
      )
      expect(infRes["ok"]).toBe(true)
      expect(router.bindingManager.getBinding("conv-split-1")?.inference).toMatchObject({
        kind: "connected_host",
        hostLabel: "workstation-4090"
      })
      expect(splitBindings.get("conv-split-1")).toEqual(
        router.bindingManager.getBinding("conv-split-1")
      )

      // 2. Slash /exec workstation-4090 /srv/repo runs StepZeroProbe, clears workspace-context, and queues <context_delta>
      const handledExec = await executeSplitSlashCommandInDesktop(fakeRt, {
        commandText: "/exec workstation-4090 /srv/repo",
        conversationId: "conv-split-1"
      })
      expect(handledExec).toBe(true)
      expect(clearedConvs).toContain("conv-split-1")
      expect(router.bindingManager.getLastStepZeroProbe("conv-split-1")?.topLevelEntries).toEqual([
        "Cargo.toml",
        "src"
      ])
      expect(contextNotes.length).toBeGreaterThanOrEqual(1)
      expect(contextNotes.at(-1)?.note).toContain('<context_delta kind="execution_host_changed"')
      expect(contextNotes.at(-1)?.note).toContain("Cargo.toml, src")

      // 3. Direct applyInferenceTargetForRuntime + applyExecutionTargetForRuntime back to local & disposeAll()
      await applyInferenceTargetForRuntime(fakeRt, "local", "conv-split-1")
      await applyExecutionTargetForRuntime(fakeRt, "local", tmpRepo, "conv-split-1")
      expect(remoteWorldClosed).toBe(true)
      expect(router.bindingManager.getBinding("conv-split-1")?.execution.kind).toBe("local")

      router.dispose()
      expect(router.bindingManager.getBinding("conv-split-1")).toBeUndefined()
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })

  it("starts DesktopWalletRpcServer with 0600 foreman-control.json + mirror, enforces interactive dialog approval, and closes cleanly", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-main-wallet-rpc-"))
    const homeDir = path.join(tmp, "home")
    fs.mkdirSync(homeDir, { recursive: true })
    const keyManager = new DesktopLocalKeyManager({
      testKey: crypto.randomBytes(32),
      homeDir
    })

    try {
      // 1. Verify env-seed fallback when localKeyManager is null (headless/dev-keychain mode)
      const fallbackLayer = buildDesktopMainWalletLayer({
        localKeyManager: null,
        homeDir,
        network: "regtest",
        env: {
          OA_WALLET_FAKE_DRIVER: "1",
          OA_SPARK_MNEMONIC:
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
        }
      })
      expect(fallbackLayer).toBeDefined()

      // Also verify custody layer with active keyManager
      const seedRes = await Effect.runPromise(
        Effect.gen(function* () {
          const c = yield* SeedCustody
          return yield* c.storeMnemonicIfMissing(
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
          )
        }).pipe(
          Effect.provide(
            // Exercise makeDesktopWalletCustodyLayer via keyManager directly
            (await import("./wallet/desktopWalletCustody.ts")).makeDesktopWalletCustodyLayer({
              keyManager,
              homeDir
            })
          )
        )
      )
      expect(seedRes).toBe(true)

      // 2. Fail-closed approval handler when headless or window missing
      const headlessApproval = createDesktopSpendApprovalHandler({
        getPrimaryWindow: () => null,
        showMessageBox: async () => ({ response: 1, checkboxChecked: false }),
        isHeadless: () => true
      })
      expect(
        await headlessApproval({
          destination: "spark1test",
          amountSats: 250,
          feeSats: 2,
          rail: "spark",
          reason: "test"
        })
      ).toBe(false)

      // 3. Full main-process DesktopWalletRpcServer lifecycle on darwin paths + interactive approval dialog
      let dialogResponseIndex = 0
      const seenDialogs: Electron.MessageBoxOptions[] = []
      const fakeWindow = { isDestroyed: () => false } as unknown as Electron.BrowserWindow

      const handle = await startDesktopMainWalletRpc({
        localKeyManager: keyManager,
        homeDir,
        platform: "darwin",
        isHeadless: () => false,
        getPrimaryWindow: () => fakeWindow,
        showMessageBox: async (_win, opts) => {
          seenDialogs.push(opts)
          return { response: dialogResponseIndex, checkboxChecked: false }
        },
        env: {
          OA_WALLET_FAKE_DRIVER: "1",
          OA_WALLET_FAKE_BALANCE_SATS: "20000"
        }
      })

      const macControlPath = path.join(
        homeDir,
        "Library",
        "Application Support",
        "Coder",
        "foreman-control.json"
      )
      const xdgMirrorPath = path.join(homeDir, ".config", "openagents", "foreman-control.json")

      try {
        expect(handle.controlFilePath).toBe(macControlPath)
        expect(fs.existsSync(macControlPath)).toBe(true)
        expect(fs.existsSync(xdgMirrorPath)).toBe(true)
        if (process.platform !== "win32") {
          expect(fs.statSync(macControlPath).mode & 0o777).toBe(0o600)
          expect(fs.statSync(xdgMirrorPath).mode & 0o777).toBe(0o600)
        }

        const headers = {
          authorization: `Bearer ${handle.token}`,
          "content-type": "application/json"
        }

        const stRes = await fetch(`${handle.url}/v1/wallet/status`, { headers })
        expect(stRes.status).toBe(200)
        const stJson = (await stRes.json()) as Record<string, unknown>
        expect(stJson["schema_version"]).toBe(WALLET_RPC_SCHEMA_VERSION)
        expect(stJson["balance_sats"]).toBe(20_000)

        const dest = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"

        // User dismisses/cancels dialog (response = 0) -> 403 refused_by_user
        dialogResponseIndex = 0
        const denied = await fetch(`${handle.url}/v1/wallet/pay`, {
          method: "POST",
          headers,
          body: JSON.stringify({ destination: dest, amount_sats: 400, reason: "cli-test" })
        })
        expect(denied.status).toBe(403)
        expect(seenDialogs.at(-1)?.detail).toContain("400 sats")
        expect(seenDialogs.at(-1)?.detail).toContain(dest)

        // User approves dialog (response = 1) -> 200 sent
        dialogResponseIndex = 1
        const approved = await fetch(`${handle.url}/v1/wallet/pay`, {
          method: "POST",
          headers,
          body: JSON.stringify({ destination: dest, amount_sats: 400, reason: "cli-test" })
        })
        expect(approved.status).toBe(200)
        const approvedJson = (await approved.json()) as Record<string, unknown>
        expect(approvedJson["status"]).toBe("sent")
      } finally {
        await handle.close()
      }

      // Both control files unlinked on close()
      expect(fs.existsSync(macControlPath)).toBe(false)
      expect(fs.existsSync(xdgMirrorPath)).toBe(false)
    } finally {
      keyManager.dispose()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
