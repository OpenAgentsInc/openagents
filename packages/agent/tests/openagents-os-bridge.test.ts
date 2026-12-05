// Firm reason: 6 (Approved packages/ TypeScript unit tests for OpenAgents OS bridge using real local AF_UNIX socket servers and mock oa-vmm binary).
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, it } from "vitest"
import {
  detectOpenAgentsOs,
  OpenAgentsOsCompositorClient,
  OpenAgentsOsSignerClient,
  OpenAgentsOsVmmClient,
  queryOpenAgentsOsStatus
} from "../src/index.ts"

const cleanupPaths: Array<string> = []
const activeServers: Array<net.Server> = []

function makeShortTempDir(prefix: string): string {
  // Keep AF_UNIX socket paths well under macOS 104-byte sun_path limit.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupPaths.push(dir)
  return dir
}

async function startUnixJsonLineServer(
  socketPath: string,
  handler: (req: Record<string, unknown>) => Record<string, unknown> | null | Promise<Record<string, unknown> | null>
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
          void (async () => {
            const parsed = JSON.parse(line) as Record<string, unknown>
            const reply = await handler(parsed)
            if (reply !== null && !conn.destroyed) {
              conn.write(`${JSON.stringify(reply)}\n`)
            }
          })()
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
  while (cleanupPaths.length > 0) {
    const dir = cleanupPaths.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("OpenAgents OS host bridge (grants, oa-signer, oa-compositor, oa-vmm, oa-update)", () => {
  it("gracefully returns detected:false on non-OpenAgents-OS hosts without throwing", async () => {
    const tmp = makeShortTempDir("oa-noos-")
    const emptyBin = path.join(tmp, "bin")
    fs.mkdirSync(emptyBin, { recursive: true })

    const det = await detectOpenAgentsOs(
      { PATH: emptyBin },
      {
        etcDir: path.join(tmp, "etc-missing"),
        signerSocketPath: path.join(tmp, "missing-signer.sock"),
        compositorSocketPath: path.join(tmp, "missing-desk.sock"),
        binarySearchDirs: [emptyBin]
      }
    )

    assert.equal(det.detected, false)
    assert.equal(det.host, null)
    assert.equal(det.power, null)
    assert.equal(det.isolation, null)
    assert.equal(det.screens, null)
    assert.equal(det.updates, null)
    assert.equal(det.sockets.signer.exists, false)
    assert.equal(det.sockets.compositor.exists, false)
    assert.equal(det.binaries.oaVmm.exists, false)
    assert.equal(det.binaries.oaUpdate.exists, false)

    const status = await queryOpenAgentsOsStatus({
      env: { PATH: emptyBin },
      paths: {
        etcDir: path.join(tmp, "etc-missing"),
        signerSocketPath: path.join(tmp, "missing-signer.sock"),
        compositorSocketPath: path.join(tmp, "missing-desk.sock"),
        updateStateDir: path.join(tmp, "missing-update"),
        binarySearchDirs: [emptyBin]
      }
    })
    assert.equal(status.detected, false)
    assert.equal(status.signer.reachable, false)
    assert.equal(status.compositor.reachable, false)
    assert.equal(status.vmm.available, false)
    assert.equal(status.updates.state, null)
  })

  it("completes live AF_UNIX round-trips for oa-signer (status, pubkey, sign_nostr, spend, mint_token, errors, timeout)", async () => {
    const tmp = makeShortTempDir("oa-sgn-")
    const sockPath = path.join(tmp, "signer.sock")
    const receivedOps: Array<Record<string, unknown>> = []
    const pubkeyHex = "a".repeat(64)
    const eventIdHex = "b".repeat(64)
    const sigHex = "c".repeat(128)

    await startUnixJsonLineServer(sockPath, (req) => {
      receivedOps.push(req)
      const op = req["op"]
      if (op === "status") {
        return {
          ok: true,
          verdict: "allow",
          proto_version: 1,
          backend: "tpm2_tools",
          tpm_present: true,
          sealed: true,
          pubkey: pubkeyHex,
          current_epoch: 3,
          spent_today_cents: 150,
          per_tx_cap_cents: 500,
          daily_cap_cents: 2000,
          pending_approvals: 1,
          host_uid: 1000,
          peer_uid: 1000,
          peer_pid: 4242
        }
      }
      if (op === "pubkey") {
        return {
          ok: true,
          verdict: "allow",
          pubkey: pubkeyHex,
          current_epoch: 3
        }
      }
      if (op === "sign_nostr") {
        if (req["domain"] === "untrusted_app") {
          return {
            ok: false,
            verdict: "deny",
            current_epoch: 3,
            reason: "nostr_kind_denied"
          }
        }
        return {
          ok: true,
          verdict: "allow",
          current_epoch: 3,
          id: eventIdHex,
          pubkey: pubkeyHex,
          sig: sigHex,
          event: {
            id: eventIdHex,
            pubkey: pubkeyHex,
            created_at: req["created_at"] || 1700000000,
            kind: req["kind"],
            tags: [],
            content: req["content"],
            sig: sigHex
          }
        }
      }
      if (op === "spend") {
        const amt = Number(req["amount_cents"])
        if (amt > 500) {
          return {
            ok: false,
            verdict: "require_human_approval",
            approval_id: "apr-7",
            amount_cents: amt,
            spent_today_cents: 150,
            remaining_daily_cents: 1850,
            current_epoch: 3,
            reason: "require_human_approval"
          }
        }
        return {
          ok: true,
          verdict: "allow",
          amount_cents: amt,
          spent_today_cents: 150 + amt,
          remaining_daily_cents: 1850 - amt,
          current_epoch: 3
        }
      }
      if (op === "mint_token") {
        return {
          ok: true,
          verdict: "allow",
          token: "oat1.v1|agent_vm|api:read|e=3|exp=1700000300.deadbeef",
          granted_ttl_s: Math.min(600, Number(req["ttl_s"])),
          expires_at: 1700000300,
          current_epoch: 3
        }
      }
      return { ok: false, verdict: "deny", current_epoch: 3, reason: "unknown_op" }
    })

    const client = new OpenAgentsOsSignerClient({ socketPath: sockPath, timeoutMs: 2_000 })

    const st = await client.status()
    assert.equal(st.ok, true)
    assert.equal(st.backend, "tpm2_tools")
    assert.equal(st.tpm_present, true)
    assert.equal(st.sealed, true)
    assert.equal(st.pubkey, pubkeyHex)
    assert.equal(st.current_epoch, 3)

    const pk = await client.pubkey()
    assert.equal(pk.ok, true)
    assert.equal(pk.pubkey, pubkeyHex)
    assert.equal(pk.current_epoch, 3)

    const signed = await client.signNostr({
      domain: "host_session",
      kind: 1,
      content: "hello from openagents",
      tags: [["t", "os"]],
      grantEpoch: 3,
      createdAt: 1700000001
    })
    assert.equal(signed.ok, true)
    assert.equal(signed.verdict, "allow")
    assert.equal(signed.id, eventIdHex)
    assert.equal(signed.sig, sigHex)
    assert.equal(signed.event?.["content"], "hello from openagents")

    const denied = await client.signNostr({
      domain: "untrusted_app",
      kind: 1,
      content: "blocked",
      grantEpoch: 3
    })
    assert.equal(denied.ok, false)
    assert.equal(denied.verdict, "deny")
    assert.equal(denied.reason, "nostr_kind_denied")

    const spendOk = await client.authorizeSpend({
      domain: "agent_vm",
      amountCents: 250,
      grantEpoch: 3,
      memo: "inference batch"
    })
    assert.equal(spendOk.ok, true)
    assert.equal(spendOk.verdict, "allow")
    assert.equal(spendOk.spent_today_cents, 400)
    assert.equal(receivedOps.some((r) => r["op"] === "spend" && r["amount_cents"] === 250), true)

    const spendEsc = await client.authorizeSpend({
      domain: "agent_vm",
      amountCents: 900,
      grantEpoch: 3
    })
    assert.equal(spendEsc.ok, false)
    assert.equal(spendEsc.verdict, "require_human_approval")
    assert.equal(spendEsc.approval_id, "apr-7")

    const minted = await client.mintSessionToken({
      domain: "agent_vm",
      scope: "api:read",
      ttlSeconds: 900,
      grantEpoch: 3
    })
    assert.equal(minted.ok, true)
    assert.equal(minted.granted_ttl_s, 600)
    assert.ok(minted.token?.startsWith("oat1."))
    assert.equal(receivedOps.some((r) => r["op"] === "mint_token" && r["ttl_s"] === 900), true)

    // Verify hard timeout on unresponsive Unix socket
    const slowSock = path.join(tmp, "slow.sock")
    await startUnixJsonLineServer(slowSock, () => null)
    const slowClient = new OpenAgentsOsSignerClient({ socketPath: slowSock, timeoutMs: 120 })
    await assert.rejects(() => slowClient.status(), /timed out/i)
  })

  it("completes live AF_UNIX round-trips for oa-compositor desk-control-v2 (info + list)", async () => {
    const tmp = makeShortTempDir("oa-cmp-")
    const deskSock = path.join(tmp, "desk.sock")

    await startUnixJsonLineServer(deskSock, (req) => {
      assert.equal(req["generation"], 2)
      if (req["type"] === "info") {
        return {
          generation: 2,
          type: "info",
          session: 9,
          heads: 2,
          bbox_w: 5760,
          bbox_h: 2160,
          active: false,
          cpu_readbacks: 0,
          stuck_keys: 0,
          drm_cards: 1,
          drm_master: true,
          drm_setcrtcs: 2,
          drm_pageflips: 240,
          drm_master_drops: 0,
          drm_master_reacquires: 0,
          vt_active_num: 1,
          vt_switches: 0,
          wl_clients: 4,
          wl_commits: 100,
          shm_commits: 10,
          dmabuf_commits: 90,
          dmabuf_imports: 90,
          dmabuf_presents: 90,
          prime_imports: 90,
          fb2_imports: 90,
          direct_scanouts: 45,
          virtio_gpu_imports: 2,
          xwayland_display: 0,
          xwayland_ready: true,
          xwayland_windows: 1,
          head_details: [
            {
              card: 0,
              conn: 1,
              name: "DP-1",
              panel_w: 3840,
              panel_h: 2160,
              stood_w: 3840,
              stood_h: 2160,
              transform: 0,
              x: 0,
              y: 0,
              refresh_mhz: 60000
            },
            {
              card: 0,
              conn: 2,
              name: "DP-2",
              panel_w: 2160,
              panel_h: 1920,
              stood_w: 1920,
              stood_h: 2160,
              transform: 1,
              x: 3840,
              y: 0,
              refresh_mhz: 60000
            }
          ]
        }
      }
      if (req["type"] === "list") {
        return {
          generation: 2,
          type: "windows",
          session: 9,
          windows: [
            { handle: 1, revision: 4, width: 1920, height: 1080, focused: true },
            { handle: 2, revision: 2, width: 1200, height: 800, focused: false }
          ]
        }
      }
      return { generation: 2, type: "refused", session: 9, code: "bad_request" }
    })

    const comp = new OpenAgentsOsCompositorClient({ socketPath: deskSock, timeoutMs: 2_000 })
    const info = await comp.info()
    assert.equal(info.type, "info")
    assert.equal(info.heads, 2)
    assert.equal(info.bbox_w, 5760)
    assert.equal(info.cpu_readbacks, 0)
    assert.equal(info.xwayland_ready, true)
    assert.equal(info.head_details.length, 2)
    assert.equal(info.head_details[1]?.name, "DP-2")
    assert.equal(info.head_details[1]?.transform, 1)

    const list = await comp.list()
    assert.equal(list.type, "windows")
    assert.equal(list.windows.length, 2)
    assert.equal(list.windows[0]?.focused, true)
    assert.equal(list.windows[1]?.handle, 2)
  })

  it("wraps oa-vmm CLI commands, parses VmLimitError on non-zero exit, and aggregates full status snapshot with /etc/openagents-os grants", async () => {
    const tmp = makeShortTempDir("oa-full-")
    const etcDir = path.join(tmp, "etc")
    const binDir = path.join(tmp, "bin")
    const updDir = path.join(tmp, "update")
    fs.mkdirSync(etcDir, { recursive: true })
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(updDir, { recursive: true })

    // Materialize /etc/openagents-os/*.json grants matching linux/nix/modules/openagents-os.nix
    fs.writeFileSync(
      path.join(etcDir, "host.json"),
      JSON.stringify({
        schema: "openagents.os.host.v1",
        hostname: "oa-workstation-01",
        profile: "workstation",
        primary_user: "operator",
        state_version: "26.05",
        security: {
          wheel_needs_password: true,
          git_safe_wildcard: false,
          control_port: 18080,
          control_bind: "127.0.0.1",
          unprivileged_userns_clone: false,
          dmesg_console_off: true,
          allowed_tcp_ports: [22]
        }
      })
    )
    fs.writeFileSync(
      path.join(etcDir, "power.json"),
      JSON.stringify({
        schema: "openagents.os.power.v1",
        hostname: "oa-workstation-01",
        cpu_rapl_watts: 95,
        cpu_max_perf_pct: 90,
        gpu_serving_pct: 80,
        pylon_enabled: true,
        pylon_idle_s: 600,
        pylon_rest_s: 300
      })
    )
    fs.writeFileSync(
      path.join(etcDir, "isolation.json"),
      JSON.stringify({
        schema: "openagents.os.isolation.v1",
        hostname: "oa-workstation-01",
        disk_floor_gb: 40,
        vm_ram_gb: 2,
        vm_cpus: 2,
        max_vms: 6,
        tasks_max: 2048,
        memory_max_gb: 32,
        vsock_rpc_port: 10420,
        vsock_egress_port: 10421
      })
    )
    fs.writeFileSync(
      path.join(etcDir, "screens.json"),
      JSON.stringify({
        schema: "openagents.os.screens.v1",
        hostname: "oa-workstation-01",
        profile: "workstation",
        screens: [{ name: "DP-1", width: 3840, height: 2160, refresh_hz: 60, rotation: 0 }]
      })
    )
    fs.writeFileSync(
      path.join(etcDir, "updates.json"),
      JSON.stringify({
        schema: "openagents.os.updates.v1",
        hostname: "oa-workstation-01",
        channel: "stable",
        boot_tries: 3,
        auto_reboot: false,
        dual_boot_specialisation: true
      })
    )

    fs.writeFileSync(path.join(updDir, "installed"), "abc123456789\n")
    fs.writeFileSync(path.join(updDir, "rejected"), "bad0001\nbad0002\n")
    fs.writeFileSync(path.join(updDir, "pinned"), "pin9999\n")

    // Create mock oa-vmm executable script
    const mockVmmPath = path.join(binDir, "oa-vmm")
    const mockUpdatePath = path.join(binDir, "oa-update")
    fs.writeFileSync(
      mockVmmPath,
      [
        "#!/bin/sh",
        'cmd="$1"',
        "shift",
        'if [ "$cmd" = "list-runs" ]; then',
        `  printf '%s\\n' '{"ok":true,"runs":[{"run_id":"run-1","events":4,"terminal":"completed","action":"already_settled"}]}'`,
        "  exit 0",
        "fi",
        'if [ "$cmd" = "order-run" ]; then',
        '  case "$*" in',
        '    *--run-id\\ over-cap*)',
        `      printf '%s\\n' '{"ok":false,"error":"VmLimitError","verdict":"ram_exhausted","limit_name":"max_vms_ram","current_value":6,"limit_value":6,"knob":"isolation.vm_ram_gb"}'`,
        "      exit 1",
        "      ;;",
        "  esac",
        `  printf '%s\\n' '{"ok":true,"run_id":"run-2","vm_id":"vm-1","terminal":"completed","events":4,"reply_raw":"{\\"ok\\":true,\\"stdout\\":\\"hi\\"}"}'`,
        "  exit 0",
        "fi",
        'if [ "$cmd" = "read-run-events" ]; then',
        `  printf '%s\\n' '{"ok":true,"run_id":"run-1","event_count":4,"action":"already_settled","terminal":"completed","log_checksum":777,"jsonl":"{\\"seq\\":1,\\"kind\\":\\"submitted\\"}\\n"}'`,
        "  exit 0",
        "fi",
        'if [ "$cmd" = "stop-run" ]; then',
        `  printf '%s\\n' '{"ok":true,"run_id":"run-2","action":"settle_unknown_outcome","terminal":"aborted","unknown_outcome":true,"unknown_outcome_tool_id":1,"may_auto_retry":false,"retry_tool_id":0,"re_executed":false,"appended_terminal":true,"used_checkpoint":false,"fell_back_to_replay":true,"event_count":3}'`,
        "  exit 0",
        "fi",
        `printf '%s\\n' '{"ok":false,"error":"unknown_cmd"}'`,
        "exit 2"
      ].join("\n"),
      { mode: 0o755 }
    )
    fs.writeFileSync(mockUpdatePath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

    // Live mock signer & compositor sockets
    const signerSock = path.join(tmp, "signer.sock")
    const deskSock = path.join(tmp, "desk.sock")
    await startUnixJsonLineServer(signerSock, () => ({
      ok: true,
      verdict: "allow",
      proto_version: 1,
      backend: "tpm2_hw",
      tpm_present: true,
      sealed: true,
      pubkey: "1".repeat(64),
      current_epoch: 2,
      spent_today_cents: 0,
      per_tx_cap_cents: 500,
      daily_cap_cents: 2000,
      pending_approvals: 0
    }))
    await startUnixJsonLineServer(deskSock, (req) =>
      req["type"] === "info"
        ? {
            generation: 2,
            type: "info",
            session: 1,
            heads: 1,
            bbox_w: 3840,
            bbox_h: 2160,
            active: false,
            cpu_readbacks: 0,
            stuck_keys: 0,
            drm_cards: 1,
            drm_master: true,
            drm_setcrtcs: 1,
            drm_pageflips: 10,
            drm_master_drops: 0,
            drm_master_reacquires: 0,
            vt_active_num: 1,
            vt_switches: 0,
            wl_clients: 1,
            wl_commits: 5,
            shm_commits: 1,
            dmabuf_commits: 4,
            dmabuf_imports: 4,
            dmabuf_presents: 4,
            prime_imports: 4,
            fb2_imports: 4,
            direct_scanouts: 4,
            virtio_gpu_imports: 0,
            xwayland_display: 0,
            xwayland_ready: true,
            xwayland_windows: 0,
            head_details: []
          }
        : {
            generation: 2,
            type: "windows",
            session: 1,
            windows: [{ handle: 1, revision: 1, width: 3840, height: 2160, focused: true }]
          }
    )

    // Test OpenAgentsOsVmmClient directly
    const vmm = new OpenAgentsOsVmmClient({ binaryPath: mockVmmPath, stateDir: path.join(tmp, "vmm") })
    const runs = await vmm.listRuns()
    assert.equal(runs.ok, true)
    assert.equal(runs.runs.length, 1)
    assert.equal(runs.runs[0]?.run_id, "run-1")

    const ordered = await vmm.orderRun({
      runId: "run-2",
      vmId: "vm-1",
      cid: 10,
      tool: "exec",
      cmd: "echo hi"
    })
    assert.equal(ordered.ok, true)
    assert.equal(ordered.terminal, "completed")

    const overCap = await vmm.orderRun({
      runId: "over-cap",
      vmId: "vm-7",
      tool: "exec",
      cmd: "echo blocked"
    })
    assert.equal(overCap.ok, false)
    assert.equal(overCap.error, "VmLimitError")
    assert.equal(overCap.limit_name, "max_vms_ram")
    assert.equal(overCap.knob, "isolation.vm_ram_gb")

    const evs = await vmm.readRunEvents({ runId: "run-1" })
    assert.equal(evs.ok, true)
    assert.equal(evs.event_count, 4)
    assert.equal(evs.log_checksum, 777)

    const stopped = await vmm.stopRun({ runId: "run-2" })
    assert.equal(stopped.ok, true)
    assert.equal(stopped.action, "settle_unknown_outcome")
    assert.equal(stopped.unknown_outcome, true)
    assert.equal(stopped.re_executed, false)

    // Test aggregated status snapshot
    const snapshot = await queryOpenAgentsOsStatus({
      env: { PATH: binDir },
      paths: {
        etcDir,
        signerSocketPath: signerSock,
        compositorSocketPath: deskSock,
        updateStateDir: updDir,
        binarySearchDirs: [binDir]
      }
    })
    assert.equal(snapshot.detected, true)
    assert.equal(snapshot.detection.host?.hostname, "oa-workstation-01")
    assert.equal(snapshot.detection.power?.cpu_rapl_watts, 95)
    assert.equal(snapshot.detection.isolation?.max_vms, 6)
    assert.equal(snapshot.detection.screens?.screens[0]?.name, "DP-1")
    assert.equal(snapshot.detection.updates?.dual_boot_specialisation, true)
    assert.equal(snapshot.signer.reachable, true)
    assert.equal(snapshot.signer.status?.backend, "tpm2_hw")
    assert.equal(snapshot.compositor.reachable, true)
    assert.equal(snapshot.compositor.info?.bbox_w, 3840)
    assert.equal(snapshot.compositor.windows.length, 1)
    assert.equal(snapshot.vmm.available, true)
    assert.equal(snapshot.vmm.runs.length, 1)
    assert.equal(snapshot.updates.available, true)
    assert.equal(snapshot.updates.state?.installedCommit, "abc123456789")
    assert.deepEqual(snapshot.updates.state?.rejectedCommits, ["bad0001", "bad0002"])
    assert.deepEqual(snapshot.updates.state?.pinnedCommits, ["pin9999"])
  })
})
