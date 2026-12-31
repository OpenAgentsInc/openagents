import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0008D7AgentsProjectsVaults: MigrationDefinition = Migration.define({
  id: "0008_d7_agents_projects_vaults",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d7_agents_projects_vaults"))
})
