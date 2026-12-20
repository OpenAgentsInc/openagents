/**
 * Disabled `#capabilities/wallet` adapter shipped in Psionic Code `< 0.5.0` (`v0.2`–`v0.4.x`).
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of `@openagentsinc/wallet`,
 * `walletRuntime.ts`, `walletTools.ts`, or `walletModal.ts`, guaranteeing 0 bytes and 0
 * UI/CLI/tool surfaces in `v0.4.1`.
 */
import type { WalletCapabilities } from "./wallet.types.ts"

export const walletCapabilities: WalletCapabilities = {
  walletEnabled: false,

  getBuiltinSlashCommands() {
    return []
  },

  handleSlashCommand() {
    return undefined
  },

  createWorkspaceTools() {
    return []
  },

  async hydrateFooterBadge() {
    return () => {}
  },

  async loadWalletModalModule() {
    return undefined
  },

  async getRuntime() {
    return undefined
  },

  async handleDaemonRequest() {
    return null
  },

  async attachDaemonClient() {
    return false
  },

  detachDaemonClient() {
    // No-op when wallet feature is disabled.
  },

  async runWalletCli() {
    return 2
  }
}
