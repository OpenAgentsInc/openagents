// Firm reason: 6 (Unit tests for OpenAgents Desktop IPC and HostControlMcpBackend wiring to OpenAgents OS services).
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.0.0-test",
    getPath: (name: string) => path.join(os.tmpdir(), `oa-test-${name}`),
    isReady: () => false,
    whenReady: () => new Promise(() => {})
  },
  BrowserWindow: class {},
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  Notification: { isSupported: () => false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8")
  },
  shell: { openExternal: vi.fn(), openPath: vi.fn(), showItemInFolder: vi.fn() }
}))

vi.mock("electron-updater", () => ({
  default: {
    autoUpdater: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      on: () => {},
      checkForUpdates: async () => null,
      quitAndInstall: () => {}
    }
  }
}))

import { dispatchHostControlMcpTool, type OpenAgentsOsBridgeOptions } from "@openagentsinc/agent"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { handleIdeInvokeWithContext } from "./ipc/ideInvokeHandlers.ts"
import type { IdeInvokeContext } from "./ipc/ipcTypes.ts"
import { handleOpenAgentsOsIdeInvoke, isOpenAgentsOsIdeMethod } from "./ipc/openagentsOsIpc.ts"
import { createDesktopHostControlBackend } from "./mcp/desktopHostControlBackend.ts"

const cleanupDirs: Array<string> = []
const activeServers: Array<net.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

async function startUnixJsonServer(
  socketPath: string,
  handler: (req: Record<string, unknown>) => Record<string, unknown>
): Promise<net.Server> {
  const server = net.createServer((conn) => {
    let buf = ""
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      let nl = buf.indexOf("\n")
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line.length > 0) {
          const reply = handler(JSON.parse(line) as Record<string, unknown>)
          conn.write(`${JSON.stringify(reply)}\n`)
        }
        nl = buf.indexOf("\n")
      }
    })
  })
  activeServers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(socketPath, () => resolve())
  })
  return server
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Desktop OpenAgents OS IPC & HostControlMcpBackend wiring", () => {
  it("routes openagents-os:* IPC methods cleanly through handleIdeInvokeWithContext with graceful non-OAOS fallback", async () => {
    expect(isOpenAgentsOsIdeMethod("openagents-os:status")).toBe(true)
    expect(isOpenAgentsOsIdeMethod("openagents-os:signer-pubkey")).toBe(true)
    expect(isOpenAgentsOsIdeMethod("openagents-os:vmm-list-runs")).toBe(true)
    expect(isOpenAgentsOsIdeMethod("openagents-os:vmm-order-run")).toBe(true)
    expect(isOpenAgentsOsIdeMethod("openagents-os:vmm-stop-run")).toBe(true)
    expect(isOpenAgentsOsIdeMethod("unknownMethod")).toBe(false)

    const ctx = {
      ensureRuntime: () =>
        ({
          localModels: { handleInvoke: async () => null }
        }) as unknown as DesktopRuntime
    } as unknown as IdeInvokeContext

    const res = await handleIdeInvokeWithContext(ctx, {
      method: "openagents-os:status",
      params: {}
    })
    expect(res["ok"]).toBe(true)
    const status = res["status"] as { detected: boolean; checkedAtMs: number }
    expect(typeof status.detected).toBe("boolean")
    expect(typeof status.checkedAtMs).toBe("number")
  })

  it("bridges IPC handlers and HostControlMcpBackend tools to live oa-signer, oa-compositor, and oa-vmm", async () => {
    const tmp = makeTempDir("oa-desk-os-")
    const etcDir = path.join(tmp, "etc")
    const binDir = path.join(tmp, "bin")
    fs.mkdirSync(etcDir, { recursive: true })
    fs.mkdirSync(binDir, { recursive: true })

    fs.writeFileSync(
      path.join(etcDir, "host.json"),
      JSON.stringify({
        schema: "openagents.os.host.v1",
        hostname: "oa-box",
        profile: "workstation",
        primary_user: "chris",
        state_version: "26.05",
        security: {
          wheel_needs_password: true,
          git_safe_wildcard: false,
          control_port: 18080,
          control_bind: "127.0.0.1",
          unprivileged_userns_clone: false,
          dmesg_console_off: true,
          allowed_tcp_ports: []
        }
      })
    )

    const signerSock = path.join(tmp, "signer.sock")
    const deskSock = path.join(tmp, "desk.sock")
    const pubkeyHex = "f".repeat(64)

    await startUnixJsonServer(signerSock, (req) => {
      if (req["op"] === "status") {
        return {
          ok: true,
          verdict: "allow",
          proto_version: 1,
          backend: "tpm2_tools",
          tpm_present: true,
          sealed: true,
          pubkey: pubkeyHex,
          current_epoch: 5,
          spent_today_cents: 0,
          per_tx_cap_cents: 500,
          daily_cap_cents: 2000,
          pending_approvals: 0
        }
      }
      if (req["op"] === "pubkey") {
        return { ok: true, verdict: "allow", pubkey: pubkeyHex, current_epoch: 5 }
      }
      if (req["op"] === "mint_token") {
        return {
          ok: true,
          verdict: "allow",
          token: "oat1.v1|host_session|desktop|e=5|exp=1700000300.abcd",
          granted_ttl_s: Number(req["ttl_s"]),
          expires_at: 1700000300,
          current_epoch: 5
        }
      }
      return { ok: false, verdict: "deny", current_epoch: 5, reason: "unsupported" }
    })

    await startUnixJsonServer(deskSock, (req) =>
      req["type"] === "info"
        ? {
            generation: 2,
            type: "info",
            session: 2,
            heads: 1,
            bbox_w: 2560,
            bbox_h: 1440,
            active: false,
            cpu_readbacks: 0,
            stuck_keys: 0,
            drm_cards: 1,
            drm_master: true,
            drm_setcrtcs: 1,
            drm_pageflips: 12,
            drm_master_drops: 0,
            drm_master_reacquires: 0,
            vt_active_num: 1,
            vt_switches: 0,
            wl_clients: 2,
            wl_commits: 8,
            shm_commits: 2,
            dmabuf_commits: 6,
            dmabuf_imports: 6,
            dmabuf_presents: 6,
            prime_imports: 6,
            fb2_imports: 6,
            direct_scanouts: 6,
            virtio_gpu_imports: 0,
            xwayland_display: 0,
            xwayland_ready: true,
            xwayland_windows: 0,
            head_details: []
          }
        : {
            generation: 2,
            type: "windows",
            session: 2,
            windows: [{ handle: 3, revision: 1, width: 1280, height: 720, focused: true }]
          }
    )

    const mockVmm = path.join(binDir, "oa-vmm")
    fs.writeFileSync(
      mockVmm,
      [
        "#!/bin/sh",
        'cmd="$1"; shift',
        'case "$cmd" in',
        "  list-runs)",
        `    printf '%s\\n' '{"ok":true,"runs":[{"run_id":"r-1","events":4,"terminal":"completed","action":"already_settled"}]}'`,
        "    ;;",
        "  order-run)",
        `    printf '%s\\n' '{"ok":true,"run_id":"r-2","vm_id":"vm-1","terminal":"completed","events":4,"reply_raw":"{\\"ok\\":true}"}'`,
        "    ;;",
        "  read-run-events)",
        `    printf '%s\\n' '{"ok":true,"run_id":"r-1","event_count":4,"action":"already_settled","terminal":"completed","log_checksum":99,"jsonl":""}'`,
        "    ;;",
        "  stop-run)",
        `    printf '%s\\n' '{"ok":true,"run_id":"r-2","action":"settle_unknown_outcome","terminal":"aborted","unknown_outcome":true,"re_executed":false,"event_count":3}'`,
        "    ;;",
        "  *)",
        `    printf '%s\\n' '{"ok":false,"error":"unknown"}'`,
        "    exit 2",
        "    ;;",
        "esac"
      ].join("\n"),
      { mode: 0o755 }
    )

    const bridgeOpts: OpenAgentsOsBridgeOptions = {
      env: { PATH: binDir },
      paths: {
        etcDir,
        signerSocketPath: signerSock,
        compositorSocketPath: deskSock,
        vmmBinaryPath: mockVmm,
        binarySearchDirs: [binDir]
      },
      timeoutMs: 2_000
    }

    // 1. Desktop IPC handlers
    const stRes = await handleOpenAgentsOsIdeInvoke("openagents-os:status", {}, bridgeOpts)
    expect(stRes["ok"]).toBe(true)
    const snap = stRes["status"] as {
      detected: boolean
      signer: { reachable: boolean }
      compositor: { reachable: boolean }
      vmm: { available: boolean; runs: Array<{ run_id: string }> }
    }
    expect(snap.detected).toBe(true)
    expect(snap.signer.reachable).toBe(true)
    expect(snap.compositor.reachable).toBe(true)
    expect(snap.vmm.available).toBe(true)
    expect(snap.vmm.runs[0]?.run_id).toBe("r-1")

    const pkRes = await handleOpenAgentsOsIdeInvoke("openagents-os:signer-pubkey", {}, bridgeOpts)
    expect(pkRes["ok"]).toBe(true)
    expect(pkRes["pubkey"]).toBe(pubkeyHex)
    expect(pkRes["current_epoch"]).toBe(5)

    const mintRes = await handleOpenAgentsOsIdeInvoke(
      "openagents-os:signer-mint-session",
      { domain: "host_session", scope: "desktop", ttlSeconds: 300 },
      bridgeOpts
    )
    expect(mintRes["ok"]).toBe(true)
    expect(String(mintRes["token"])).toContain("oat1.")

    const compInfoRes = await handleOpenAgentsOsIdeInvoke(
      "openagents-os:compositor-info",
      {},
      bridgeOpts
    )
    expect(compInfoRes["ok"]).toBe(true)

    const compListRes = await handleOpenAgentsOsIdeInvoke(
      "openagents-os:compositor-list",
      {},
      bridgeOpts
    )
    expect(compListRes["ok"]).toBe(true)
    expect((compListRes["windows"] as Array<unknown>).length).toBe(1)

    const orderRes = await handleOpenAgentsOsIdeInvoke(
      "openagents-os:vmm-order-run",
      { runId: "r-2", vmId: "vm-1", tool: "exec", cmd: "uname -a" },
      bridgeOpts
    )
    expect(orderRes["ok"]).toBe(true)
    expect(orderRes["run_id"]).toBe("r-2")

    const stopRes = await handleOpenAgentsOsIdeInvoke(
      "openagents-os:vmm-stop-run",
      { runId: "r-2" },
      bridgeOpts
    )
    expect(stopRes["ok"]).toBe(true)
    expect(stopRes["unknown_outcome"]).toBe(true)

    // 2. HostControlMcpBackend MCP tool dispatch
    const backend = createDesktopHostControlBackend({
      getActiveCwd: () => tmp,
      getRecentCwds: () => [],
      authManager: { currentSession: null } as never,
      mcpStore: {} as never,
      terminalManager: {} as never,
      windowBus: {} as never,
      getNotificationsEnabled: () => false,
      getEngine: () => null,
      antigravityDelegate: { getStatus: () => ({ availableModels: [] }) } as never,
      claudeDelegate: {} as never,
      openAgentsOsOptions: bridgeOpts
    })

    const mcpStatus = (await dispatchHostControlMcpTool(
      backend,
      "GetOpenAgentsOsStatus",
      {},
      tmp
    )) as { detected: boolean; signer: { reachable: boolean } }
    expect(mcpStatus.detected).toBe(true)
    expect(mcpStatus.signer.reachable).toBe(true)

    const mcpRuns = (await dispatchHostControlMcpTool(
      backend,
      "OpenAgentsOsVmmControl",
      { action: "list_runs" },
      tmp
    )) as { ok: boolean; runs: Array<{ run_id: string }> }
    expect(mcpRuns.ok).toBe(true)
    expect(mcpRuns.runs[0]?.run_id).toBe("r-1")
  })
})
