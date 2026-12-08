import { describe, expect, it } from "vitest"
import { parseAppDesktopHostItem } from "../client/app/environmentsState.ts"
import {
  formatGrantExpiryLabel,
  formatHostTransportLabel
} from "../client/app/views/mobileHostManageSheetView.ts"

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
    expect(formatHostTransportLabel(parsed!)).toBe("Direct UDP (12 ms) · ML-KEM-768")
    expect(formatGrantExpiryLabel(parsed!.nearestGrantExpiresAtMs, now)).toBe("6h left")

    const relayHost = { ...parsed!, transportPath: "relay" as const, directUdpRttMs: undefined }
    expect(formatHostTransportLabel(relayHost)).toBe("Relay · ML-KEM-768")

    const tailscaleHost = { ...parsed!, transportPath: "tailscale" as const, kexMode: undefined }
    expect(formatHostTransportLabel(tailscaleHost)).toBe("Tailscale")
    expect(formatGrantExpiryLabel(now - 1000, now)).toBe("Expired")
  })
})
