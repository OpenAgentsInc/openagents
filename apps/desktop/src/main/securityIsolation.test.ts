// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { isTrustedAppUrl } from "@openagentsinc/shared/electron-bridge.ts"
import {
  MAX_MCP_APP_POSTMESSAGE_BYTES,
  validateIdeInvokePayload,
  validateMcpAppPostMessage,
  validateThemeChangePayload,
  validateTrafficLightPositionPayload
} from "../shared/ipc.ts"
import {
  buildArtifactSandboxCsp,
  DesktopArtifactStore,
  serveArtifactProtocolRequest
} from "./artifacts/artifactProtocol.ts"
import {
  buildSessionHaloWindowOptions,
  ensureCompiledComputerUseProbe,
  evaluateComputerUseSafety,
  NativeComputerUseConsentRegistry,
  OutOfProcessComputerUseHelper,
  type ComputerUseEnvironmentSnapshot
} from "./computer-use/computerUseGate.ts"
import { DesktopTerminalManager } from "./ide/terminal.ts"
import {
  buildMcpAppFrameDocument,
  DesktopMcpAppRegistry,
  extractSurfaceBridgeRequest,
  serveMcpAppProtocolRequest
} from "./mcp/mcpAppProtocol.ts"
import {
  getFastFallbackShellEnv,
  resetShellEnvCacheForTests,
  resolveLoginShellEnv
} from "./shell-env.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  resetShellEnvCacheForTests()
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Desktop Artifact & MCP UI Isolation, Worker PTY/Shell-Path & 5-Invariant Computer Use Gate (#14271)", () => {
  it("rewrites HTML/SVG/Mermaid off-thread onto `oa-artifact://` with strict CSP, v1..vN versions, and untrusted IPC rejection", async () => {
    expect(isTrustedAppUrl("oa-artifact://preview/chart-1?v=1", { isPackaged: false })).toBe(false)
    expect(isTrustedAppUrl("oa-mcp-app://panel/github/pr-1", { isPackaged: false })).toBe(false)

    const store = new DesktopArtifactStore()
    try {
      const v1 = await store.createOrUpdate({
        id: "arch-diagram",
        title: "Architecture v1",
        kind: "mermaid",
        rawSource: 'flowchart TD\n  Main["Electron Main"] --> Artifact["oa-artifact://"]'
      })
      expect(v1.version.version).toBe(1)
      expect(v1.previewUrl).toBe("oa-artifact://preview/arch-diagram?v=1")
      expect(v1.version.rewrittenHtml).toContain("<svg")
      expect(v1.version.rewrittenHtml).toContain("Electron Main")
      expect(v1.version.rewrittenHtml).toContain("oa-artifact://")

      // Update to v2 interactive HTML attempting CSP override + external script load
      const v2 = await store.createOrUpdate({
        id: "arch-diagram",
        title: "Interactive Widget v2",
        kind: "html",
        rawSource: [
          '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://evil.example/"></head>',
          '<body><script src="https://evil.example/steal.js"></script><script>window.__ranInline = 1;</script><h1>v2</h1></body></html>'
        ].join("")
      })
      expect(v2.record.latestVersion).toBe(2)
      expect(v2.version.rewrittenHtml).not.toContain("default-src *")
      expect(v2.version.rewrittenHtml).not.toContain("<base")
      expect(v2.version.rewrittenHtml).not.toContain("https://evil.example/steal.js")
      expect(v2.version.rewrittenHtml).toContain("connect-src &#x27;none&#x27;".replace("&#x27;", "'") ? "connect-src 'none'" : "connect-src")
      expect(v2.version.rewrittenHtml).toContain('Object.defineProperty(window,"electron"')

      const resV1 = serveArtifactProtocolRequest("oa-artifact://preview/arch-diagram?v=1", store)
      expect(resV1.status).toBe(200)
      expect(resV1.headers.get("Content-Security-Policy")).toBe(
        buildArtifactSandboxCsp({ forMeta: false })
      )
      expect(await resV1.text()).toContain("<svg")

      const resSourceV2 = serveArtifactProtocolRequest(
        "oa-artifact://preview/arch-diagram?v=2&view=source",
        store
      )
      expect(resSourceV2.status).toBe(200)
      expect(await resSourceV2.text()).toContain("<h1>v2</h1>")
    } finally {
      await store.dispose()
    }
  })

  it("enforces <= 256 KiB string-only Effect Schema validation on `oa-mcp-app://` postMessage & Electron IPC payloads", async () => {
    // Non-string structured-clone payloads MUST be dropped
    expect(validateMcpAppPostMessage({ jsonrpc: "2.0", method: "x" })).toEqual({
      ok: false,
      reason: "non_string_payload",
      byteLength: 0
    })
    expect(validateMcpAppPostMessage(new Uint8Array([1, 2, 3]))).toEqual({
      ok: false,
      reason: "non_string_payload",
      byteLength: 0
    })

    // > 256 KiB string payload MUST be dropped
    const oversized = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ui.blob",
      params: { data: "A".repeat(MAX_MCP_APP_POSTMESSAGE_BYTES + 128) }
    })
    const overRes = validateMcpAppPostMessage(oversized)
    expect(overRes.ok).toBe(false)
    if (!overRes.ok) {
      expect(overRes.reason).toBe("payload_exceeds_256kib")
    }

    // Valid <= 256 KiB JSON-RPC 2.0 string envelope passes Effect Schema
    const registry = new DesktopMcpAppRegistry()
    const url = registry.registerPanel({
      namespace: "sentry",
      panelId: "issue-detail",
      title: "Sentry Issue",
      htmlBody: "<div>Issue #42</div>"
    })
    expect(url).toBe("oa-mcp-app://panel/sentry/issue-detail")

    const resp = serveMcpAppProtocolRequest(url, registry)
    expect(resp.status).toBe(200)
    const doc = await resp.text()
    expect(doc).toContain("oaMcpBridge")
    expect(doc).toContain('for(const k of["electron","OpenAgentsDesktop","process","require","global","Buffer"]')

    const validMsg = JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "panel.selectIssue",
      params: { issueId: "SEN-42" }
    })
    const accepted = registry.receivePostMessage("oa-mcp-app://panel", validMsg)
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.envelope.method).toBe("panel.selectIssue")
    }
    expect(registry.receivePostMessage("https://evil.example", validMsg).ok).toBe(false)

    // Schema-typed Electron IPC boundary checks
    expect(validateIdeInvokePayload({ method: "ideGetState" }).ok).toBe(true)
    expect(validateIdeInvokePayload({ method: "" }).ok).toBe(false)
    expect(validateIdeInvokePayload("bad").ok).toBe(false)
    expect(validateTrafficLightPositionPayload({ x: 14.2, y: 16.8 })).toEqual({ x: 14, y: 17 })
    expect(validateTrafficLightPositionPayload({ x: Number.NaN, y: 10 })).toBeNull()
    expect(
      validateThemeChangePayload({
        id: "institute-noir",
        isDark: true,
        backgroundColor: "#09090a",
        symbolColor: "#f3f2ee"
      })
    ).toEqual({
      id: "institute-noir",
      isDark: true,
      backgroundColor: "#09090a",
      symbolColor: "#f3f2ee"
    })
    expect(
      validateThemeChangePayload({
        id: "bad",
        isDark: true,
        backgroundColor: "javascript:alert(1)",
        symbolColor: "#ffffff"
      })
    ).toBeNull()

    const docDirect = buildMcpAppFrameDocument({
      namespace: "linear",
      panelId: "board",
      title: "Board",
      htmlBody: '<script src="https://cdn.evil.com/x.js"></script><p>ok</p>'
    })
    expect(docDirect).not.toContain("https://cdn.evil.com/x.js")

    // Pro surface revision registration + surface_bridge JSON-RPC extraction (#14385)
    const surfUrl = registry.registerSurfaceRevision({
      revisionId: "artv_desk_1",
      itemId: "surf_desk_1",
      projectId: "proj_desk",
      revision: 1,
      title: "Desktop Scope Surface",
      mimeType: "text/html;profile=mcp-app",
      content: "<div>Surface Body</div>",
      summary: "Keep | Reduce",
      sha256: "f".repeat(64),
      byteLength: 23,
      actorAccountId: "acct_desk",
      createdMs: 1_000
    })
    expect(surfUrl).toBe("oa-mcp-app://panel/pro-surface/surf_desk_1_r1")
    const surfResp = serveMcpAppProtocolRequest(surfUrl, registry)
    expect(surfResp.status).toBe(200)
    expect(await surfResp.text()).toContain("Surface Body")

    const bridgeValidated = registry.receivePostMessage(
      "oa-mcp-app://panel",
      JSON.stringify({
        jsonrpc: "2.0",
        id: "surf_call_1",
        method: "tools/call",
        params: {
          name: "surface_bridge",
          arguments: {
            action: "patch_work_items",
            summaryNote: "Set API -> keep_reduced",
            workPatches: [{ workItemId: "work_desk_1", disposition: "keep_reduced" }]
          }
        }
      })
    )
    expect(extractSurfaceBridgeRequest(bridgeValidated)).toEqual({
      action: "patch_work_items",
      summaryNote: "Set API -> keep_reduced",
      workPatches: [{ workItemId: "work_desk_1", disposition: "keep_reduced" }]
    })
  })

  it("harvests login-shell PATH off-main-thread without blocking cold start and recovers cleanly when `pty-host` is SIGKILLed", async () => {
    const startFast = performance.now()
    const fastEnv = getFastFallbackShellEnv()
    const fastElapsedMs = performance.now() - startFast
    expect(fastElapsedMs).toBeLessThan(25)
    expect(fastEnv["PATH"]).toContain(".cargo/bin")

    // Slow login shell simulation: worker times out cleanly without stalling the main event loop
    const slowScriptDir = makeTempDir("oa-slow-shell-")
    const slowShell = path.join(slowScriptDir, "slow-zsh.sh")
    fs.writeFileSync(slowShell, "#!/bin/sh\nsleep 5\n", { mode: 0o755 })
    fs.chmodSync(slowShell, 0o755)

    let timerTicksDuringWorker = 0
    const ticker = setInterval(() => {
      timerTicksDuringWorker += 1
    }, 15)
    let resolvedSlow: Record<string, string>
    try {
      resolvedSlow = await resolveLoginShellEnv({
        shellOverride: slowShell,
        timeoutMs: 350
      })
    } finally {
      clearInterval(ticker)
    }
    // Proves main thread stayed responsive (event-loop timer ticked continuously while worker ran!)
    expect(timerTicksDuringWorker).toBeGreaterThanOrEqual(3)
    expect(resolvedSlow["PATH"]).toBeTruthy()

    // Crash-isolated `pty-host` test + `SIGKILL` recovery + `<sessionsDir>/<sid>/terminals/` mirror
    const ws = makeTempDir("oa-pty-ws-")
    const sessionsDir = makeTempDir("oa-pty-sessions-")
    const receivedChunks: Array<string> = []
    let notifyData: (() => void) | null = null

    const term = new DesktopTerminalManager(
      ws,
      {
        onData: (chunk) => {
          receivedChunks.push(chunk)
          notifyData?.()
        },
        onStatus: () => {}
      },
      {
        getSessionId: () => "ses_pty_test",
        sessionsDir
      }
    )

    try {
      const waitForOutput = (substr: string, timeoutMs = 5_000): Promise<void> =>
        new Promise((resolve, reject) => {
          if (receivedChunks.join("").includes(substr)) {
            resolve()
            return
          }
          const deadline = setTimeout(() => {
            notifyData = null
            reject(new Error(`Timed out waiting for terminal output "${substr}"`))
          }, timeoutMs)
          notifyData = () => {
            if (receivedChunks.join("").includes(substr)) {
              clearTimeout(deadline)
              notifyData = null
              resolve()
            }
          }
        })

      await term.createTab(ws, "Build Shell")
      const ping1 = await term.pingPtyHost()
      expect(ping1.pong).toBe(true)
      expect(ping1.pid).toBeGreaterThan(1)
      expect(ping1.pid).not.toBe(process.pid)

      await term.write("echo PTY_BEFORE_CRASH_OK\n")
      await waitForOutput("PTY_BEFORE_CRASH_OK")

      const mirrorFile = path.join(sessionsDir, "ses_pty_test", "terminals", "term-1.txt")
      expect(fs.existsSync(mirrorFile)).toBe(true)
      expect(fs.readFileSync(mirrorFile, "utf8")).toContain("PTY_BEFORE_CRASH_OK")

      // Murder `pty-host` with SIGKILL — main process MUST NOT crash and MUST auto-recover!
      process.kill(ping1.pid, "SIGKILL")

      // Wait deterministically via `pingPtyHost` retry after old daemon closes
      let ping2 = { pong: false, pid: ping1.pid }
      for (let attempt = 0; attempt < 25; attempt++) {
        try {
          const candidate = await term.pingPtyHost()
          if (candidate.pong && candidate.pid !== ping1.pid) {
            ping2 = candidate
            break
          }
        } catch {
          // old process closing
        }
        await new Promise((r) => setTimeout(r, 40))
      }
      expect(ping2.pong).toBe(true)
      expect(ping2.pid).not.toBe(ping1.pid)
      expect(term.getPtyHostCrashCount()).toBeGreaterThanOrEqual(1)

      await term.write("echo PTY_AFTER_RECOVERY_OK\n")
      await waitForOutput("PTY_AFTER_RECOVERY_OK")
      expect(fs.readFileSync(mirrorFile, "utf8")).toContain("PTY_AFTER_RECOVERY_OK")
    } finally {
      await term.kill()
    }
  })

  it("deterministically refuses synthetic Computer Use actions across all 5 safety refusal invariants in out-of-process helper", async () => {
    const consent = new NativeComputerUseConsentRegistry()
    const helper = new OutOfProcessComputerUseHelper({ consent })

    const baseSafeSnapshot: ComputerUseEnvironmentSnapshot = {
      secureEventInputEnabled: false,
      focusedElementRole: "AXButton",
      lastHumanHidAgeMs: 2_500,
      windowsFrontToBack: [
        {
          windowId: 101,
          ownerPid: 4242,
          ownerName: "TargetApp",
          zOrder: 0,
          bounds: { x: 100, y: 100, width: 800, height: 600 },
          onActiveSpace: true
        }
      ]
    }

    try {
      // Refusal 5a: Ungranted target PID (`ungranted_target_pid`)
      const ungranted = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "click", targetPid: 4242, x: 250, y: 250 },
        snapshotOverride: baseSafeSnapshot
      })
      expect(ungranted).toMatchObject({ allowed: false, code: "ungranted_target_pid" })

      // Grant PID 4242, but leave `sessionHalo` inactive -> still refused!
      consent.grantTargetPid("cu_1", 4242)
      const noHalo = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "click", targetPid: 4242, x: 250, y: 250 },
        snapshotOverride: baseSafeSnapshot
      })
      expect(noHalo).toMatchObject({ allowed: false, code: "ungranted_target_pid" })

      // Activate `sessionHalo` -> clean baseline action is now allowed!
      consent.setSessionHaloActive("cu_1", true)
      const allowed = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "click", targetPid: 4242, x: 250, y: 250 },
        snapshotOverride: baseSafeSnapshot
      })
      expect(allowed).toEqual({ allowed: true, targetPid: 4242, hitWindowId: 101 })

      // Refusal 1: Secure Input active (`secure_input_active` via Carbon SecureInput OR AXSecureTextField)
      const secureCarbon = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "key", targetPid: 4242, text: "hunter2" },
        snapshotOverride: { ...baseSafeSnapshot, secureEventInputEnabled: true }
      })
      expect(secureCarbon).toMatchObject({ allowed: false, code: "secure_input_active" })

      const secureAx = evaluateComputerUseSafety({
        proposal: { sessionId: "cu_1", action: "type", targetPid: 4242, text: "secret" },
        snapshot: { ...baseSafeSnapshot, focusedElementRole: "AXSecureTextField" },
        grantedPids: consent.getGrantedPids("cu_1"),
        sessionHaloActive: true
      })
      expect(secureAx).toMatchObject({ allowed: false, code: "secure_input_active" })

      // Refusal 2: Active human typing (`user_actively_typing`)
      const humanTyping = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "type", targetPid: 4242, text: "hello" },
        snapshotOverride: { ...baseSafeSnapshot, lastHumanHidAgeMs: 120 }
      })
      expect(humanTyping).toMatchObject({ allowed: false, code: "user_actively_typing" })

      // Refusal 3: Foreign-PID hit-test & foreign overlay occlusion (`hit_test_foreign_pid`)
      const occludedByForeignBanner = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "click", targetPid: 4242, x: 250, y: 250 },
        snapshotOverride: {
          ...baseSafeSnapshot,
          windowsFrontToBack: [
            {
              windowId: 999,
              ownerPid: 7777,
              ownerName: "1Password Prompt",
              zOrder: 0,
              bounds: { x: 200, y: 200, width: 300, height: 200 },
              onActiveSpace: true
            },
            ...baseSafeSnapshot.windowsFrontToBack
          ]
        }
      })
      expect(occludedByForeignBanner).toMatchObject({
        allowed: false,
        code: "hit_test_foreign_pid"
      })

      // Refusal 4: Off-Space containment (`off_space_containment_unverifiable`)
      const offSpace = await helper.evaluateProposal({
        proposal: { sessionId: "cu_1", action: "click", targetPid: 4242, x: 250, y: 250 },
        snapshotOverride: {
          ...baseSafeSnapshot,
          windowsFrontToBack: [
            {
              ...baseSafeSnapshot.windowsFrontToBack[0]!,
              onActiveSpace: false
            }
          ]
        }
      })
      expect(offSpace).toMatchObject({
        allowed: false,
        code: "off_space_containment_unverifiable"
      })

      // Verify click-through `sessionHalo` window config & real Swift macOS probe compilation
      const haloOpts = buildSessionHaloWindowOptions({ x: 0, y: 0, width: 1440, height: 900 })
      expect(haloOpts.focusable).toBe(false)
      expect(haloOpts.alwaysOnTop).toBe(true)
      expect(haloOpts.clickThrough).toBe(true)

      if (process.platform === "darwin") {
        const probeDir = makeTempDir("oa-cu-probe-bin-")
        const probeBin = ensureCompiledComputerUseProbe(probeDir)
        expect(fs.existsSync(probeBin)).toBe(true)
      }
    } finally {
      helper.dispose()
    }
  })
})
