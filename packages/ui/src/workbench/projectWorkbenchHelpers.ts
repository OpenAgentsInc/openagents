import { Schema } from "effect"
import type { ProjectLibraryItem } from "@openagentsinc/shared/teams-projects.ts"

export const PlanDesktopHostOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  platform: Schema.optional(Schema.String),
  online: Schema.Boolean
})
export type PlanDesktopHostOption = typeof PlanDesktopHostOption.Type

export const isMcpAppSurfaceLibraryItem = (item: ProjectLibraryItem): boolean =>
  item.mimeType.trim().toLowerCase().includes("profile=mcp-app")
