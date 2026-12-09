import { Schema } from "effect"

export const AppMcpConnectorInfo = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean
})
export type AppMcpConnectorInfo = typeof AppMcpConnectorInfo.Type

export const parseAppMcpConnectors = (raw: unknown): ReadonlyArray<AppMcpConnectorInfo> => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return []
  const servers = (raw as Record<string, unknown>)["servers"]
  if (!Array.isArray(servers)) return []
  const out: Array<AppMcpConnectorInfo> = []
  for (const entry of servers) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec["id"] === "string" ? rec["id"].trim() : ""
    const name = typeof rec["name"] === "string" ? rec["name"].trim() : id
    if (!id) continue
    out.push({ id, name: name || id, enabled: rec["enabled"] !== false })
  }
  return out
}

export const AppChatInfoDiffFile = Schema.Struct({
  path: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  patch: Schema.NullOr(Schema.String)
})
export type AppChatInfoDiffFile = typeof AppChatInfoDiffFile.Type

export const AppChatInfoPreview = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  mode: Schema.Literals(["diff", "file"]),
  loading: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  patch: Schema.NullOr(Schema.String),
  content: Schema.NullOr(Schema.String),
  truncated: Schema.Boolean
})
export type AppChatInfoPreview = typeof AppChatInfoPreview.Type
