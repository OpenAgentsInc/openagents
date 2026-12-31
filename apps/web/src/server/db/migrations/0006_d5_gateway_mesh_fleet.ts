import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0006D5GatewayMeshFleet: MigrationDefinition = Migration.define({
  id: "0006_d5_gateway_mesh_fleet",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d5_gateway_mesh_fleet"))
})
