import { describe, expect, it } from "vitest"
import { parseAppDesktopHostItem } from "../client/app/environmentsState.ts"

describe("Connected desktop host telemetry, transport path, drain state, and grant expiry (#14355)", () => {
  it("parses desktop host telemetry, transport path, drain state, and grant expiry (#14355)", () => {
    const now = 1_800_000_000_000
    const parsed = parseAppDesktopHostItem({
      id: "host_4080",
      label: "CoderOS 4080",
      hostname: "coderos-4080",
      platform: "linux",
      arch: "x64",
      online: true,
      lastSeenMs: now,
      workspaceRoots: ["/home/chris/work/openagents", "/home/chris/work/psionic"],
      capabilities: ["gpu:RTX 4080", "vram_gb:16"],
      drainState: "draining",
      activeRuns: 2,
      activeGrants: [{ expiresAtMs: now + 6 * 3_600_000 }],
      transportPath: "direct_udp",
      directUdpRttMs: 11.8,
      kexMode: "hybrid_x25519_mlkem768_v2"
    })
    expect(parsed).not.toBeNull()
    expect(parsed!.drainState).toBe("draining")
    expect(parsed!.activeRuns).toBe(2)
    expect(parsed!.activeGrantsCount).toBe(1)
    expect(parsed!.transportPath).toBe("direct_udp")
    expect(parsed!.directUdpRttMs).toBe(11.8)
    expect(parsed!.kexMode).toBe("hybrid_x25519_mlkem768_v2")
    expect(parsed!.nearestGrantExpiresAtMs).toBe(now + 6 * 3_600_000)
  })
})
