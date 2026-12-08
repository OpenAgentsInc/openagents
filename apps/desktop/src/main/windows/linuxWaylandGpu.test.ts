// Firm reason: 6 (Unit tests for Linux Wayland + NVIDIA / OpenAgentsOS GPU compositing tear/flicker guard).
import { describe, expect, it } from "vitest"
import {
  applyLinuxWaylandGpuWorkarounds,
  shouldDisableLinuxWaylandGpuCompositing
} from "./linuxWaylandGpu.ts"

describe("Linux Wayland + NVIDIA / OpenAgentsOS streaming flicker guard", () => {
  it("never disables GPU compositing on macOS or Windows", () => {
    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "darwin",
        env: { WAYLAND_DISPLAY: "wayland-0", XDG_CURRENT_DESKTOP: "OpenAgentsOS" },
        argv: [],
        pathExists: () => true
      })
    ).toBe(false)

    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "win32",
        env: { WAYLAND_DISPLAY: "wayland-0" },
        argv: [],
        pathExists: () => true
      })
    ).toBe(false)
  })

  it("disables GPU compositing on Linux Wayland when NVIDIA DRM driver is loaded", () => {
    const switches: Array<string> = []
    const applied = applyLinuxWaylandGpuWorkarounds(
      {
        hasSwitch: (name) => switches.includes(name),
        appendSwitch: (name) => switches.push(name)
      },
      {
        platform: "linux",
        env: { WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland" },
        argv: ["electron", "."],
        pathExists: (p) => p === "/dev/nvidiactl"
      }
    )

    expect(applied).toBe(true)
    expect(switches).toEqual(["disable-gpu-compositing"])
  })

  it("disables GPU compositing on OpenAgentsOS Wayland compositor even without /dev/nvidiactl", () => {
    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "linux",
        env: {
          WAYLAND_DISPLAY: "wayland-0",
          XDG_CURRENT_DESKTOP: "OpenAgentsOS"
        },
        argv: [],
        pathExists: () => false
      })
    ).toBe(true)
  })

  it("keeps GPU compositing enabled on Linux Mesa/Intel/AMD Wayland and on X11 sessions", () => {
    // Mesa Wayland (implicit dma_resv fences work natively)
    expect(
      shouldDisableLinuxWaylandGpuWorkaroundsMesa()
    ).toBe(false)

    // Explicit X11 session on NVIDIA
    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "linux",
        env: { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" },
        argv: ["electron", "."],
        pathExists: (p) => p === "/dev/nvidiactl"
      })
    ).toBe(false)

    // Explicit --ozone-platform=x11 override even when WAYLAND_DISPLAY is present
    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "linux",
        env: { WAYLAND_DISPLAY: "wayland-0", XDG_CURRENT_DESKTOP: "OpenAgentsOS" },
        argv: ["electron", "--ozone-platform=x11", "."],
        pathExists: () => true
      })
    ).toBe(false)
  })

  it("honors explicit OA_LINUX_GPU_COMPOSITING=1 and OA_LINUX_GPU_COMPOSITING=0 overrides", () => {
    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "linux",
        env: {
          WAYLAND_DISPLAY: "wayland-0",
          XDG_CURRENT_DESKTOP: "OpenAgentsOS",
          OA_LINUX_GPU_COMPOSITING: "1"
        },
        argv: [],
        pathExists: () => true
      })
    ).toBe(false)

    expect(
      shouldDisableLinuxWaylandGpuCompositing({
        platform: "linux",
        env: {
          DISPLAY: ":0",
          OA_LINUX_GPU_COMPOSITING: "0"
        },
        argv: [],
        pathExists: () => false
      })
    ).toBe(true)
  })
})

function shouldDisableLinuxWaylandGpuWorkaroundsMesa(): boolean {
  return shouldDisableLinuxWaylandGpuCompositing({
    platform: "linux",
    env: { WAYLAND_DISPLAY: "wayland-0", XDG_CURRENT_DESKTOP: "GNOME" },
    argv: [],
    pathExists: () => false
  })
}
