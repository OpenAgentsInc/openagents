// Firm reason: 6 (Prevents unsynchronized zwp_linux_dmabuf_v1 / gbm_bo partial-swap tile tearing & gray-box VRAM flicker on Linux Wayland + NVIDIA / OpenAgentsOS).
import fs from "node:fs"

export interface CommandLineLike {
  readonly hasSwitch: (name: string) => boolean
  readonly appendSwitch: (name: string, value?: string) => void
}

export interface LinuxWaylandGpuCheckOptions {
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly argv?: ReadonlyArray<string> | undefined
  readonly pathExists?: ((filePath: string) => boolean) | undefined
}

const NVIDIA_LINUX_PATHS = [
  "/dev/nvidiactl",
  "/sys/module/nvidia_drm",
  "/proc/driver/nvidia/version"
] as const

function parseExplicitBoolOverride(raw: string | undefined): boolean | null {
  const norm = raw?.trim().toLowerCase()
  if (!norm) return null
  if (norm === "1" || norm === "true" || norm === "on" || norm === "yes") return true
  if (norm === "0" || norm === "false" || norm === "off" || norm === "no") return false
  return null
}

/**
 * Determines whether Chromium's display `gpu-compositing` (`zwp_linux_dmabuf_v1` + `gbm_bo`)
 * must fall back to vblank-synchronized double-buffered `wl_shm` presentation on Linux:
 *
 * - NVIDIA's proprietary `nvidia-drm` driver does not attach implicit `dma_resv` fences to
 *   `gbm_bo` DMABUFs. On Wayland compositors without `linux-drm-syncobj-v1` explicit sync
 *   (including `oa-compositor`), Chromium's partial-swap `256x256` tile rasterization in
 *   scroll containers (`.oa-app-thread`) races live DRM plane scanout and flashes stale/gray
 *   VRAM rectangles during 60 Hz token/spinner streaming.
 * - Disabling display `gpu-compositing` switches only the final `viz::Display` presentation
 *   to clean double-buffered `wl_shm` while keeping GPU/CUDA sidecars and WebGL available.
 */
export function shouldDisableLinuxWaylandGpuCompositing(
  options?: LinuxWaylandGpuCheckOptions
): boolean {
  const platform = options?.platform ?? process.platform
  if (platform !== "linux") return false

  const env = options?.env ?? process.env
  const argv = options?.argv ?? process.argv
  const pathExists = options?.pathExists ?? ((p: string) => fs.existsSync(p))

  if (parseExplicitBoolOverride(env["OA_DISABLE_GPU_COMPOSITING"]) === true) {
    return true
  }
  const gpuCompOverride = parseExplicitBoolOverride(env["OA_LINUX_GPU_COMPOSITING"])
  if (gpuCompOverride !== null) {
    return !gpuCompOverride
  }

  const explicitX11Arg = argv.some(
    (arg) => arg === "--ozone-platform=x11" || arg.startsWith("--ozone-platform=x11")
  )
  const ozoneHint = env["ELECTRON_OZONE_PLATFORM_HINT"]?.trim().toLowerCase()
  if (explicitX11Arg || ozoneHint === "x11") {
    return false
  }

  const explicitWaylandArg = argv.some(
    (arg) => arg === "--ozone-platform=wayland" || arg.startsWith("--ozone-platform=wayland")
  )
  const isWaylandSession =
    explicitWaylandArg ||
    ozoneHint === "wayland" ||
    Boolean(env["WAYLAND_DISPLAY"]?.trim()) ||
    env["XDG_SESSION_TYPE"]?.trim().toLowerCase() === "wayland"

  if (!isWaylandSession) {
    return false
  }

  const isOpenAgentsOs =
    env["XDG_CURRENT_DESKTOP"]?.trim().toLowerCase() === "openagentsos" ||
    Boolean(env["OA_DESK_SOCKET"]?.trim())
  if (isOpenAgentsOs) {
    return true
  }

  return NVIDIA_LINUX_PATHS.some((p) => {
    try {
      return pathExists(p)
    } catch {
      return false
    }
  })
}

export function applyLinuxWaylandGpuWorkarounds(
  commandLine: CommandLineLike,
  options?: LinuxWaylandGpuCheckOptions
): boolean {
  if (!shouldDisableLinuxWaylandGpuCompositing(options)) {
    return false
  }
  if (!commandLine.hasSwitch("disable-gpu-compositing")) {
    commandLine.appendSwitch("disable-gpu-compositing")
  }
  return true
}
