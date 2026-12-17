/**
 * Disabled `#capabilities/tbench-ui` adapter resolved under `--conditions=psionic-dev-tbench-disabled`.
 */
import type { TBenchUiCapabilities } from "./tbench.types.ts"

export const tbenchUiCapabilities: TBenchUiCapabilities = {
  tbenchEnabled: false,
  formatVisualToolLedgerAction() {
    return undefined
  },
  buildTBenchAutocompleteItems() {
    return undefined
  },
  loadTBenchCapabilities: () =>
    import("./tbench.disabled.ts").then((mod) => mod.tbenchCapabilities)
}
