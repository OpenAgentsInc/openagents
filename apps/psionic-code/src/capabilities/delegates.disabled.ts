/**
 * Disabled `#capabilities/delegates` adapter shipped in Psionic Code v0.2 (`local-psionic`).
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of delegationPolicy,
 * delegationRouter, subagentHarnesses, delegationCommands, harnesses/*, or delegates/*,
 * guaranteeing 0 bytes and 0 live UI/CLI/tool surfaces in any v0.2 build cut from `main`.
 */
import type { DelegatesCapabilities } from "./delegates.types.ts"

export const delegatesCapabilities: DelegatesCapabilities = {
  delegatesEnabled: false,

  getAgentToolExtraParameters() {
    return {}
  },

  getBuiltinSlashCommands() {
    return []
  },

  formatHarnessBadgePrefix() {
    return ""
  },

  createSessionDelegationHost() {
    return undefined
  }
}
