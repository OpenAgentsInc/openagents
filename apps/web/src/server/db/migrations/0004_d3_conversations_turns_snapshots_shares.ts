import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0004D3ConversationsTurnsSnapshotsShares: MigrationDefinition =
  Migration.define({
    id: "0004_d3_conversations_turns_snapshots_shares",
    up: (schema) =>
      applyDomainTablesToMigration(
        schema,
        getTablesForDomain("d3_conversations_turns_snapshots_shares")
      )
  })
