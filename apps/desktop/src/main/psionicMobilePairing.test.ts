import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ServerProcess } from "@openagentsinc/agent"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => {
  const activeIds = new Set<number>()
  let seq = 10
  return {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "OpenAgents",
      getPath: () => "/tmp",
      isPackaged: false,
      on: () => {}
    },
    powerSaveBlocker: {
      start: vi.fn(() => {
        const id = ++seq
        activeIds.add(id)
        return id
      }),
      stop: vi.fn((id: number) => {
        activeIds.delete(id)
      }),
      isStarted: vi.fn((id: number) => activeIds.has(id))
    }
  }
})

vi.mock("./updater.ts", () => ({
  applyDownloadedUpdateNow: vi.fn(),
  checkForUpdatesNow: vi.fn(),
  getUpdateSnapshot: vi.fn(() => ({ status: "idle" }))
}))

import { powerSaveBlocker } from "electron"
import {
  closeDesktopMobilePairingResources,
  computeStableMobilePairingSnapshot,
  getDesktopMobilePairingState,
  setMobilePairingKeepAwake
} from "./psionicMobilePairing.ts"
import { handleDesktopMessageWithContext } from "./ipc/desktopMessageRouter.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import type { DesktopMessageContext } from "./ipc/ipcTypes.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await closeDesktopMobilePairingResources()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Desktop Settings › Mobile Pairing coordinator (#15042)", () => {
  it("auto-refreshes QR offer when daemon PID or tunnel route changes mid-render", async () => {
    let sampleCall = 0
    const samples = [
      // Attempt 1 before: PID 1001, no tunnel
      {
        pid: 1001,
        serverId: "srv_old",
        daemonUrl: "http://127.0.0.1:41001",
        token: "tok_1",
        tunnelPublicUrl: null
      },
      // Attempt 1 after: daemon restarted to PID 2002 + new blind tunnel!
      {
        pid: 2002,
        serverId: "srv_new",
        daemonUrl: "http://127.0.0.1:42002",
        token: "tok_2",
        tunnelPublicUrl: "https://a1b2c3d4e5f60718.tun1.tunnel.openagents.com"
      },
      // Attempt 2 before: stable PID 2002 + tunnel
      {
        pid: 2002,
        serverId: "srv_new",
        daemonUrl: "http://127.0.0.1:42002",
        token: "tok_2",
        tunnelPublicUrl: "https://a1b2c3d4e5f60718.tun1.tunnel.openagents.com"
      },
      // Attempt 2 after: stable PID 2002 + tunnel
      {
        pid: 2002,
        serverId: "srv_new",
        daemonUrl: "http://127.0.0.1:42002",
        token: "tok_2",
        tunnelPublicUrl: "https://a1b2c3d4e5f60718.tun1.tunnel.openagents.com"
      }
    ]

    const snap = await computeStableMobilePairingSnapshot({
      keepAwake: false,
      sampleState: async () => samples[Math.min(sampleCall++, samples.length - 1)]!,
      resolveGatewayPort: async () => 49375,
      mintOffer: async (sample) => ({
        code: `code_${sample.pid}`,
        confirmationCode: sample.pid === 2002 ? "NEW777" : "DEAD00",
        hostId: sample.serverId,
        hostName: "Studio Mac",
        hostPublicKeySpki: "MCowBQYDK2VwAyEA0123456789abcdef0123456789abcdef",
        expiresAtMs: Date.now() + 300_000,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        candidateUrls: [
          { kind: "lan", url: "http://192.168.1.20:49375" },
          ...(sample.tunnelPublicUrl
            ? [{ kind: "blind_tunnel" as const, url: sample.tunnelPublicUrl }]
            : [])
        ],
        pairUri: `psioniccode://pair?code=code_${sample.pid}`,
        webConnectUrl: `http://192.168.1.20:49375/auth/connect/code_${sample.pid}`
      }),
      listDevices: async () => [
        {
          deviceId: "dev_iphone_1",
          deviceName: "Christopher iPhone",
          pairedAt: "2026-12-23T00:00:00.000Z",
          expiresAt: "2028-01-27T00:00:00.000Z"
        }
      ]
    })

    expect(snap.ok).toBe(true)
    expect(snap.stabilityRetries).toBe(1)
    expect(snap.daemonPid).toBe(2002)
    expect(snap.confirmationCode).toBe("NEW777")
    expect(snap.pairUri).toContain("code_2002")
    expect(snap.qrViewBoxSize).toBeGreaterThan(20)
    expect(snap.qrPathData).toContain("M")
    expect(snap.routes.map((r) => r.label)).toEqual(["Local network", "Tunnel"])
    expect(snap.devices).toHaveLength(1)
  })

  it("toggles Electron powerSaveBlocker('prevent-app-suspension') and pairs/revokes against real ServerProcess", async () => {
    expect(setMobilePairingKeepAwake(true)).toBe(true)
    expect(powerSaveBlocker.start).toHaveBeenCalledWith("prevent-app-suspension")
    expect(setMobilePairingKeepAwake(false)).toBe(false)
    expect(powerSaveBlocker.stop).toHaveBeenCalled()

    const root = makeTempDir("oa-desktop-pair-")
    const serviceFile = path.join(root, "service.json")
    const scope = Effect.runSync(Scope.make())
    try {
      const proc = await Effect.runPromiseWith(Context.empty())(
        ServerProcess.start({
          serviceFile,
          pairingStateDir: root,
          port: 0,
          defaultDirectory: root
        }).pipe(Scope.provide(scope))
      )

      const offerRes = await fetch(`${proc.registration.url}/api/pair`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${proc.registration.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ port: 49375, hostName: "Desktop Host" })
      })
      expect(offerRes.ok).toBe(true)
      const offer = (await offerRes.json()) as { code: string }

      const redeemRes = await fetch(`${proc.registration.url}/api/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: offer.code, deviceName: "Test iPhone" })
      })
      expect(redeemRes.ok).toBe(true)
      const redeemed = (await redeemRes.json()) as { deviceId: string }

      const revokeRes = await fetch(`${proc.registration.url}/api/pair/revoke`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${proc.registration.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ deviceId: redeemed.deviceId })
      })
      expect(revokeRes.ok).toBe(true)

      const listRes = await fetch(`${proc.registration.url}/api/pair/devices`, {
        headers: { authorization: `Bearer ${proc.registration.token}` }
      })
      const listBody = (await listRes.json()) as { devices: ReadonlyArray<unknown> }
      expect(listBody.devices).toEqual([])
    } finally {
      await Effect.runPromiseWith(Context.empty())(Scope.close(scope, Exit.void))
    }
  })

  it("preserves 302 + Set-Cookie with redirect: 'manual' and blocks self-preview on daemonPort through Desktop owned gateway", async () => {
    const root = makeTempDir("oa-desktop-gw-redirect-")
    const prevConfigDir = process.env["PSIONIC_CONFIG_DIR"]
    process.env["PSIONIC_CONFIG_DIR"] = root
    const scope = Effect.runSync(Scope.make())
    try {
      const proc = await Effect.runPromiseWith(Context.empty())(
        ServerProcess.start({
          serviceFile: path.join(root, "service.json"),
          pairingStateDir: root,
          port: 0,
          defaultDirectory: root
        }).pipe(Scope.provide(scope))
      )

      const mockRt = {
        psionicServerAttachment: {
          getConnection: () => ({
            url: proc.registration.url,
            token: proc.registration.token
          }),
          registerMcpCloser: () => () => {}
        }
      } as unknown as DesktopRuntime

      const state = await getDesktopMobilePairingState(mockRt)
      expect(state.ok).toBe(true)
      expect(state.gatewayPort).toBeGreaterThan(0)
      const gwBase = `http://127.0.0.1:${state.gatewayPort}`

      const offerCode = new URL(state.pairUri.replace("psioniccode://", "http://")).searchParams.get("c")
      expect(offerCode).toBeTruthy()

      // 1. Browser preview-bot GET /auth/connect/:code MUST return 302 Location (not auto-followed to 404/200)
      const connectRes = await fetch(`${gwBase}/auth/connect/${encodeURIComponent(offerCode!)}`, {
        headers: { accept: "text/html" },
        redirect: "manual"
      })
      expect(connectRes.status).toBe(302)
      expect(connectRes.headers.get("location")).toContain(`#pair=${encodeURIComponent(offerCode!)}`)

      // 2. daemonPort passed to startPairedNetworkGateway MUST forbid minting a preview ticket targeting the daemon itself
      const sessRes = await fetch(`${proc.registration.url}/api/session`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${proc.registration.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ title: "Preview Guard", cwd: root })
      })
      const created = (await sessRes.json()) as { id: string }

      const selfTicketRes = await fetch(
        `${gwBase}/api/session/${encodeURIComponent(created.id)}/preview-ticket`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${proc.registration.token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ port: proc.registration.port })
        }
      )
      expect(selfTicketRes.status).toBe(403)
    } finally {
      if (prevConfigDir === undefined) {
        delete process.env["PSIONIC_CONFIG_DIR"]
      } else {
        process.env["PSIONIC_CONFIG_DIR"] = prevConfigDir
      }
      await closeDesktopMobilePairingResources()
      await Effect.runPromiseWith(Context.empty())(Scope.close(scope, Exit.void))
    }
  })

  it("ignores historical entries <= baselineSeq on Desktop attached submit and re-arms passive session log follower", async () => {
    const pushedEvents: Array<Record<string, unknown>> = []
    const pushedIdeEvents: Array<Record<string, unknown>> = []
    const acks: Array<{ id: string; accepted: boolean }> = []
    const followCalls: Array<{
      afterSeq: number | undefined
      onEntry: (entry: { seq: number; type: string; event?: unknown; error?: string }) => void
      unfollowed: boolean
    }> = []
    let currentLastSeen = 0

    const mockAttachment = {
      getConnection: () => ({ mode: "attached" }),
      getLastSeenSeq: () => currentLastSeen,
      ensureSession: async () => ({
        id: "ses_shared_turn2",
        latestSeq: 4
      }),
      followSession: (
        _sessionId: string,
        opts?: {
          afterSeq?: number
          onEntry?: (entry: { seq: number; type: string; event?: unknown; error?: string }) => void
        }
      ) => {
        const record = {
          afterSeq: opts?.afterSeq,
          onEntry: opts?.onEntry ?? (() => {}),
          unfollowed: false
        }
        followCalls.push(record)
        return async () => {
          record.unfollowed = true
        }
      },
      steerSession: async () => {
        const active = followCalls[0]!
        // Simulate server replaying historical seq 3 (turn_complete from Turn 1) + seq 4 before Turn 2 seq 5-7!
        active.onEntry({
          seq: 3,
          type: "turn_event",
          event: { _tag: "Delta", text: "STALE_TURN_1_TEXT" }
        })
        active.onEntry({ seq: 4, type: "turn_complete" })
        // Active follower MUST NOT have unfollowed on seq <= baselineSeq (4)!
        expect(active.unfollowed).toBe(false)

        currentLastSeen = 5
        active.onEntry({ seq: 5, type: "turn_start" })
        currentLastSeen = 6
        active.onEntry({
          seq: 6,
          type: "turn_event",
          event: { _tag: "Delta", text: "Fresh Turn 2 reply" }
        })
        currentLastSeen = 7
        active.onEntry({ seq: 7, type: "turn_complete" })
        return { accepted: true, status: "running" }
      }
    }

    const mockRuntime = {
      prefs: { selectedModel: "psionic-local" },
      qwen4Local: null,
      authVerified: true,
      authManager: { isAuthenticated: true },
      localOnlyMode: false,
      replyPreviewByConv: new Map<string, string>(),
      activeCwd: "/workspace",
      engine: {
        getConversationContainer: () => null,
        setModel: () => {}
      },
      psionicServerAttachment: mockAttachment
    } as unknown as DesktopRuntime

    const mockCtx: DesktopMessageContext = {
      ensureRuntime: () => mockRuntime,
      pushRpcReplyToWeb: () => {},
      pushSubmitAckToWeb: (id: string, accepted: boolean) => {
        acks.push({ id, accepted })
      },
      pushEventToWeb: (ev: unknown) => {
        pushedEvents.push(ev as Record<string, unknown>)
      },
      pushIdeEventToWeb: (ev: unknown) => {
        pushedIdeEvents.push(ev as Record<string, unknown>)
      },
      pushAuthStateToWeb: () => {},
      openWorkspaceFolderDialog: async () => null
    } as unknown as DesktopMessageContext

    handleDesktopMessageWithContext(mockCtx, {
      id: "ack_turn2",
      method: "submit",
      conversationId: "ses_shared_turn2",
      text: "Continue from Desktop"
    })

    // Allow microtasks from async IIFE to complete
    await new Promise((r) => setTimeout(r, 30))

    expect(acks).toEqual([{ id: "ack_turn2", accepted: true }])
    expect(followCalls.length).toBe(2)
    expect(followCalls[0]!.afterSeq).toBe(4)
    expect(followCalls[0]!.unfollowed).toBe(true)

    // Only Turn 2 delta pushed; stale Turn 1 delta ignored
    const replyTexts = pushedEvents
      .filter((e) => e["kind"] === "reply")
      .map((e) => e["text"])
    expect(replyTexts).toEqual(["Fresh Turn 2 reply"])

    // Passive follower re-armed at seq 7 and forwards Turn 3 external CLI/Mobile log entries!
    const passive = followCalls[1]!
    expect(passive.afterSeq).toBe(7)
    expect(passive.unfollowed).toBe(false)
    passive.onEntry({
      seq: 8,
      type: "turn_event",
      event: { _tag: "Delta", text: "Turn 3 from Mobile" }
    })
    expect(
      pushedIdeEvents.some(
        (ev) => (ev["entry"] as { seq?: number } | undefined)?.seq === 8
      )
    ).toBe(true)
  })
})
