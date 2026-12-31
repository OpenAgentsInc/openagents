import { Migration, type MigrationDefinition } from "@openagentsinc/server-core/server"
import { getTablesForDomain } from "../tableCatalog.ts"
import { applyDomainTablesToMigration } from "./ddlCompiler.ts"

export const migration0003D2E2eeKmsCloudMirror: MigrationDefinition = Migration.define({
  id: "0003_d2_e2ee_kms_cloud_mirror",
  up: (schema) =>
    applyDomainTablesToMigration(schema, getTablesForDomain("d2_e2ee_kms_cloud_mirror"))
})
