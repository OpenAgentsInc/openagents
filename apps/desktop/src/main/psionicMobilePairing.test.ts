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

import { powerSaveBlocker } from "electron"
import {
  closeDesktopMobilePairingResources,
  computeStableMobilePairingSnapshot,
  setMobilePairingKeepAwake
} from "./psionicMobilePairing.ts"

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
})
