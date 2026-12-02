// Firm reason: 6 (Electron main rate-limited macOS NSHapticFeedbackManager bridge).
import {
  createHapticCooldownGate,
  type DesktopHapticType
} from "@openagentsinc/shared/electron-bridge.ts"
import { createRequire } from "node:module"
import path from "node:path"

export interface MacosHapticsAddon {
  readonly performFeedback: (type: DesktopHapticType) => void
}

const DEFAULT_HAPTIC_COOLDOWN_MS = 50
let cachedAddon: MacosHapticsAddon | null | undefined

function loadOptionalHapticsAddon(): MacosHapticsAddon | null {
  if (cachedAddon !== undefined) return cachedAddon
  if (process.platform !== "darwin") {
    cachedAddon = null
    return null
  }
  const req = createRequire(import.meta.url)
  const candidates = [
    "@openagentsinc/macos-haptics",
    ...(process.resourcesPath
      ? [path.join(process.resourcesPath, "native", "macos-haptics.node")]
      : [])
  ]
  for (const id of candidates) {
    try {
      const mod = req(id) as Partial<MacosHapticsAddon> | null
      if (mod && typeof mod.performFeedback === "function") {
        cachedAddon = { performFeedback: mod.performFeedback }
        return cachedAddon
      }
    } catch {
      // Optional native addon not bundled; degrade gracefully.
    }
  }
  cachedAddon = null
  return null
}

export interface DesktopHapticsController {
  readonly perform: (type: unknown) => boolean
  readonly resetCooldown: () => void
}

export function createDesktopHapticsController(opts?: {
  readonly cooldownMs?: number
  readonly platform?: NodeJS.Platform
  readonly now?: () => number
  readonly addon?: MacosHapticsAddon | null
}): DesktopHapticsController {
  const gate = createHapticCooldownGate(opts?.cooldownMs ?? DEFAULT_HAPTIC_COOLDOWN_MS)
  const platform = opts?.platform ?? process.platform

  return {
    perform: (type: unknown): boolean => {
      if (platform !== "darwin") return false
      const nowMs = opts?.now ? opts.now() : Date.now()
      if (!gate.accept(type, nowMs)) return false
      const addon = opts?.addon !== undefined ? opts.addon : loadOptionalHapticsAddon()
      try {
        addon?.performFeedback(type as DesktopHapticType)
      } catch {
        // Never throw from tactile feedback
      }
      return true
    },
    resetCooldown: () => {
      gate.reset()
    }
  }
}

export const defaultDesktopHaptics = createDesktopHapticsController()
