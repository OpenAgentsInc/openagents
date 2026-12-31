import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0002D1AccountsBillingTeams: MigrationDefinition = Migration.define({
  id: "0002_d1_accounts_billing_teams",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d1_accounts_billing_teams"))
})
