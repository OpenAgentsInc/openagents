/**
 * Disabled `#capabilities/trace-seller` adapter shipped in Psionic Code `local-psionic` AND `< 0.5.0` `cloud`.
 *
 * CRITICAL: Uses `import type` ONLY — zero runtime imports of `@openagentsinc/trace-seller`,
 * `@openagentsinc/shared/trace-broker.ts`, or Psionic Gym, guaranteeing 0 bytes and 0 CLI/slash/tool
 * surfaces in `local-psionic` and `< 0.5.0` `cloud-psionic` builds cut from `main`.
 */
import type {
  AtifCuratedPluginBundle,
  CurateAtifTrajectoryToPluginOptions,
  TraceSellerCapabilities
} from "./traceSeller.types.ts"

export async function curateAtifTrajectoryToPlugin(
  _options: CurateAtifTrajectoryToPluginOptions
): Promise<AtifCuratedPluginBundle | null> {
  return null
}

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
  },

  async curateAtifTrajectoryToPlugin() {
    return null
  }
}
