import { Migration, type MigrationDefinition } from "@openagentsinc/effuse/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0007D6ExplorerLedger: MigrationDefinition = Migration.define({
  id: "0007_d6_explorer_ledger",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d6_explorer_ledger"))
})
