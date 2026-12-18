/**
 * Disabled `#capabilities/trace-seller` adapter shipped in Psionic Code v0.2 AND v0.3.
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of `@openagentsinc/trace-seller`
 * or `@openagentsinc/shared/trace-broker.ts`, guaranteeing 0 bytes and 0 CLI/slash/tool
 * surfaces in any v0.2 or v0.3 build cut from `main`.
 */
import type { TraceSellerCapabilities } from "./traceSeller.types.ts"

export const traceSellerCapabilities: TraceSellerCapabilities = {
  traceSellerEnabled: false,

  getBuiltinSlashCommands() {
    return []
  },

  createSessionTraceSellerHost() {
    return undefined
  },

  async runCliSubcommand() {
    return 2
  }
}
