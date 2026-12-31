import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0009D8MemoryTraces: MigrationDefinition = Migration.define({
  id: "0009_d8_memory_traces",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d8_memory_traces"))
})
