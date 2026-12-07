import { describe, expect, it } from "vitest"
import {
  makeInitialAppEnvironmentsState,
  parseAppDesktopHostItem
} from "../client/app/environmentsState.ts"
import {
  formatGrantExpiryLabel,
  formatHostTransportLabel
} from "../client/app/views/mobileHostManageSheetView.ts"
import {
  formatMobileTargetChipLabel,
  isMobileSelectedTargetOffline
} from "../client/app/views/mobileTargetStripView.ts"

describe("Mobile connected desktop target label & offline detection (#14350, #14352, #14353, #14355)", () => {
  it("formats Track + Target labels for Pro Cloud, Pro Desktop, Desktop + folder, and Local Direct paired hosts", () => {
    const base = makeInitialAppEnvironmentsState()
    expect(formatMobileTargetChipLabel(base)).toBe("Pro · Cloud")

    const withDesktop = {
      ...base,
      activeTargetKind: "desktop" as const,
      activeDesktopHostId: "host_mac_1",
      hosts: [
        {
          id: "host_mac_1",
          label: "MacBook Pro",
          hostname: "macbook.local",
          platform: "darwin",
          arch: "arm64",
          online: true,
          lastSeenMs: Date.now(),
          workspaceRoots: ["/Users/chris/work/openagents"],
          capabilities: [],
          activeGrantsCount: 1
        }
      ]
    }
    expect(formatMobileTargetChipLabel(withDesktop)).toBe("Pro · MacBook Pro")
    expect(
      formatMobileTargetChipLabel({
        ...withDesktop,
        activeDesktopCwd: "/Users/chris/work/openagents"
      })
    ).toBe("Pro · MacBook Pro · openagents")
    expect(isMobileSelectedTargetOffline(withDesktop).offline).toBe(false)

    const withOfflineDesktop = {
      ...withDesktop,
      hosts: [{ ...withDesktop.hosts[0]!, online: false }]
    }
    expect(isMobileSelectedTargetOffline(withOfflineDesktop)).toEqual({
      offline: true,
      label: "MacBook Pro"
    })

    const withLocalDirect = {
      ...base,
      localPairedOrigin: "http://100.64.0.12:47110",
      localPairedReachable: true
    }
    expect(formatMobileTargetChipLabel(withLocalDirect)).toBe("Local · 100.64.0.12")
    expect(isMobileSelectedTargetOffline(withLocalDirect).offline).toBe(false)

    const withLocalUnreachable = {
      ...withLocalDirect,
      localPairedReachable: false
    }
    expect(isMobileSelectedTargetOffline(withLocalUnreachable)).toEqual({
      offline: true,
      label: "100.64.0.12"
    })
  })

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
