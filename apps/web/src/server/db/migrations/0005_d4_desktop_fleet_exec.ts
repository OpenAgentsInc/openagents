import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0005D4DesktopFleetExec: MigrationDefinition = Migration.define({
  id: "0005_d4_desktop_fleet_exec",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d4_desktop_fleet_exec"))
})
