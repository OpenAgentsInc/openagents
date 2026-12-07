import { describe, expect, it } from "vitest"
import { makeInitialAppEnvironmentsState } from "../client/app/environmentsState.ts"
import {
  formatMobileTargetChipLabel,
  isMobileSelectedTargetOffline
} from "../client/app/views/mobileTargetStripView.ts"

describe("Mobile connected desktop target label & offline detection (#14350, #14353)", () => {
  it("formats Track + Target labels for Pro Cloud, Pro Desktop, and Local Direct paired hosts", () => {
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
})
