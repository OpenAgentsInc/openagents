import type { MigrationDefinition } from "@openagentsinc/server-core/server"
import { migration0001CoreStorageAndRollups } from "./0001_core_storage_and_rollups.ts"
import { migration0002D1AccountsBillingTeams } from "./0002_d1_accounts_billing_teams.ts"
import { migration0003D2E2eeKmsCloudMirror } from "./0003_d2_e2ee_kms_cloud_mirror.ts"
import { migration0004D3ConversationsTurnsSnapshotsShares } from "./0004_d3_conversations_turns_snapshots_shares.ts"
import { migration0005D4DesktopFleetExec } from "./0005_d4_desktop_fleet_exec.ts"
import { migration0006D5GatewayMeshFleet } from "./0006_d5_gateway_mesh_fleet.ts"
import { migration0007D6ExplorerLedger } from "./0007_d6_explorer_ledger.ts"
import { migration0008D7AgentsProjectsVaults } from "./0008_d7_agents_projects_vaults.ts"
import { migration0009D8MemoryTraces } from "./0009_d8_memory_traces.ts"

export {
  migration0001CoreStorageAndRollups,
  migration0002D1AccountsBillingTeams,
  migration0003D2E2eeKmsCloudMirror,
  migration0004D3ConversationsTurnsSnapshotsShares,
  migration0005D4DesktopFleetExec,
  migration0006D5GatewayMeshFleet,
  migration0007D6ExplorerLedger,
  migration0008D7AgentsProjectsVaults,
  migration0009D8MemoryTraces
}
export * from "./ddlCompiler.ts"

export const WEB_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  migration0001CoreStorageAndRollups,
  migration0002D1AccountsBillingTeams,
  migration0003D2E2eeKmsCloudMirror,
  migration0004D3ConversationsTurnsSnapshotsShares,
  migration0005D4DesktopFleetExec,
  migration0006D5GatewayMeshFleet,
  migration0007D6ExplorerLedger,
  migration0008D7AgentsProjectsVaults,
  migration0009D8MemoryTraces
]
