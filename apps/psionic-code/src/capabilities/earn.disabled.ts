/**
 * Zero-byte disabled stub for `#capabilities/earn` (`local-psionic` & `< 0.6.0`).
 * Strictly `import type` only so zero cloud, wallet, or trace-broker modules enter the bundle.
 */
import type { EarnCapabilities } from "./earn.types.ts"

export const earnCapabilities: EarnCapabilities = {
  earnEnabled: false,
  getBuiltinSlashCommands() {
    return []
  },
  handleSlashCommand() {
    return undefined
  },
  async hydrateFooterBadge() {
    return () => {}
  },
  createEarnTranscriptControllerSync() {
    return undefined
  },
  async createEarnTranscriptController() {
    return undefined
  },
  async createConciergeSession() {
    return undefined
  },
  async runEarnCli() {
    return 2
  }
}
