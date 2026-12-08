/**
 * Shared schemas, payload parsers, and USD formatters for the Darklit Project Automations
 * & Architecture Atlas Inspector (`#14497`, `#14559`).
 */
import { Schema } from "effect"

export const ScheduleRow = Schema.Struct({
  schedule_id: Schema.String,
  name: Schema.String,
  rrule: Schema.String,
  timezone: Schema.String,
  paused: Schema.Boolean,
  revision: Schema.Number,
  fire_count: Schema.Number
})
export type ScheduleRow = typeof ScheduleRow.Type

export const FunctionRow = Schema.Struct({
  function_id: Schema.String,
  name: Schema.String,
  runtime: Schema.String,
  state: Schema.String,
  active_revision: Schema.NullOr(Schema.Number)
})
export type FunctionRow = typeof FunctionRow.Type

export const DatabaseRow = Schema.Struct({
  database_id: Schema.String,
  slug: Schema.String,
  schema_version: Schema.Number
})
export type DatabaseRow = typeof DatabaseRow.Type

export const MachineRow = Schema.Struct({
  machine_id: Schema.String,
  slug: Schema.String,
  backend_kind: Schema.String,
  state: Schema.String
})
export type MachineRow = typeof MachineRow.Type

export const WebsiteRow = Schema.Struct({
  website_id: Schema.String,
  slug: Schema.String,
  serve_path: Schema.String,
  route_count: Schema.Number
})
export type WebsiteRow = typeof WebsiteRow.Type

export const TagSpendRow = Schema.Struct({
  tag: Schema.String,
  month_spend_usd_micros: Schema.Number,
  cap_usd_micros: Schema.NullOr(Schema.Number),
  decision: Schema.String
})
export type TagSpendRow = typeof TagSpendRow.Type

export const SkillBundleRow = Schema.Struct({
  slug: Schema.String,
  title: Schema.String,
  version: Schema.Number,
  sha256: Schema.String,
  kb_path: Schema.String
})
export type SkillBundleRow = typeof SkillBundleRow.Type

export const McpConnectionRow = Schema.Struct({
  connection_id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  auth_mode: Schema.String,
  enabled: Schema.Boolean,
  cached_tool_count: Schema.Number,
  sealed: Schema.Boolean
})
export type McpConnectionRow = typeof McpConnectionRow.Type

export const BrowserRecipeRow = Schema.Struct({
  recipe_slug: Schema.String,
  origin: Schema.String,
  session_id: Schema.NullOr(Schema.String),
  step_count: Schema.Number,
  landmark_count: Schema.Number,
  active_lease_holder: Schema.NullOr(Schema.String),
  active_lease_expires_at_ms: Schema.NullOr(Schema.Number)
})
export type BrowserRecipeRow = typeof BrowserRecipeRow.Type

export const ArchitectureNodeSummary = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.String
})
export type ArchitectureNodeSummary = typeof ArchitectureNodeSummary.Type

export const ArchitectureAtlasSnapshot = Schema.Struct({
  tag: Schema.NullOr(Schema.String),
  title: Schema.String,
  svg: Schema.String,
  node_count: Schema.Number,
  edge_count: Schema.Number,
  nodes: Schema.Array(ArchitectureNodeSummary),
  starter_prompt: Schema.String
})
export type ArchitectureAtlasSnapshot = typeof ArchitectureAtlasSnapshot.Type

export const SubstrateSnapshot = Schema.Struct({
  schedules: Schema.Array(ScheduleRow),
  functions: Schema.Array(FunctionRow),
  waitingWorkflows: Schema.Number,
  databases: Schema.Array(DatabaseRow),
  machines: Schema.Array(MachineRow),
  websites: Schema.Array(WebsiteRow),
  tags: Schema.Array(Schema.String),
  tagCount: Schema.Number,
  skills: Schema.Array(SkillBundleRow),
  mcpConnections: Schema.Array(McpConnectionRow),
  browserRecipes: Schema.Array(BrowserRecipeRow),
  architecture: ArchitectureAtlasSnapshot,
  totalSpendUsdMicros: Schema.Number,
  tagSpends: Schema.Array(TagSpendRow),
  spanCount: Schema.Number,
  p50Ms: Schema.Number,
  p95Ms: Schema.Number,
  rate5xxBps: Schema.Number
})
export type SubstrateSnapshot = typeof SubstrateSnapshot.Type

export const emptySnapshot = (): SubstrateSnapshot => ({
  schedules: [],
  functions: [],
  waitingWorkflows: 0,
  databases: [],
  machines: [],
  websites: [],
  tags: [],
  tagCount: 0,
  skills: [],
  mcpConnections: [],
  browserRecipes: [],
  architecture: {
    tag: null,
    title: "",
    svg: "",
    node_count: 0,
    edge_count: 0,
    nodes: [],
    starter_prompt: ""
  },
  totalSpendUsdMicros: 0,
  tagSpends: [],
  spanCount: 0,
  p50Ms: 0,
  p95Ms: 0,
  rate5xxBps: 0
})

export const formatUsdMicros = (micros: number): string =>
  `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`

const recOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

export const parseOverviewPayload = (raw: Record<string, unknown>): SubstrateSnapshot => {
  const rawSchedules = Array.isArray(raw["schedules"]) ? raw["schedules"] : []
  const rawFunctions = Array.isArray(raw["functions"]) ? raw["functions"] : []
  const rawRuns = Array.isArray(raw["workflow_runs"]) ? raw["workflow_runs"] : []
  const rawDbs = Array.isArray(raw["databases"]) ? raw["databases"] : []
  const rawMachines = Array.isArray(raw["machines"]) ? raw["machines"] : []
  const rawSites = Array.isArray(raw["websites"]) ? raw["websites"] : []
  const rawTags = Array.isArray(raw["tags"]) ? raw["tags"] : []
  const rawSkills = Array.isArray(raw["skills"]) ? raw["skills"] : []
  const rawMcp = Array.isArray(raw["mcp_connections"]) ? raw["mcp_connections"] : []
  const rawRecipes = Array.isArray(raw["browser_recipes"]) ? raw["browser_recipes"] : []
  const arch = recOf(raw["architecture"])
  const billing = recOf(raw["billing"])
  const telemetry = recOf(raw["telemetry"])
  const rawTagSpends = Array.isArray(billing["tags"]) ? billing["tags"] : []

  const parsedTags: Array<string> = []
  for (const t of rawTags) {
    if (typeof t === "string" && t.trim().length > 0) {
      parsedTags.push(t.trim())
    } else if (t && typeof t === "object") {
      const name = (t as Record<string, unknown>)["tag"] ?? (t as Record<string, unknown>)["name"]
      if (typeof name === "string" && name.trim().length > 0) parsedTags.push(name.trim())
    }
  }

  return {
    schedules: rawSchedules.map((item) => {
      const r = recOf(item)
      return {
        schedule_id: String(r["schedule_id"] ?? ""),
        name: String(r["name"] ?? ""),
        rrule: String(r["rrule"] ?? ""),
        timezone: String(r["timezone"] ?? "UTC"),
        paused: Boolean(r["paused"]),
        revision: typeof r["revision"] === "number" ? r["revision"] : 1,
        fire_count: typeof r["fire_count"] === "number" ? r["fire_count"] : 0
      }
    }),
    functions: rawFunctions.map((item) => {
      const r = recOf(item)
      return {
        function_id: String(r["function_id"] ?? ""),
        name: String(r["name"] ?? ""),
        runtime: String(r["runtime"] ?? "nodejs24"),
        state: String(r["state"] ?? "created"),
        active_revision: typeof r["active_revision"] === "number" ? r["active_revision"] : null
      }
    }),
    waitingWorkflows: rawRuns.filter((r) => recOf(r)["status"] === "waiting").length,
    databases: rawDbs.map((item) => {
      const r = recOf(item)
      return {
        database_id: String(r["database_id"] ?? ""),
        slug: String(r["slug"] ?? ""),
        schema_version: typeof r["schema_version"] === "number" ? r["schema_version"] : 0
      }
    }),
    machines: rawMachines.map((item) => {
      const r = recOf(item)
      return {
        machine_id: String(r["machine_id"] ?? ""),
        slug: String(r["slug"] ?? ""),
        backend_kind: String(r["backend_kind"] ?? "cloud_sandbox"),
        state: String(r["state"] ?? "running")
      }
    }),
    websites: rawSites.map((item) => {
      const r = recOf(item)
      return {
        website_id: String(r["website_id"] ?? ""),
        slug: String(r["slug"] ?? ""),
        serve_path: String(r["serve_path"] ?? `/sites/${String(r["slug"] ?? "")}`),
        route_count: Array.isArray(r["routes"]) ? r["routes"].length : 0
      }
    }),
    tags: parsedTags,
    tagCount: parsedTags.length,
    skills: rawSkills.map((item) => {
      const r = recOf(item)
      const slug = String(r["slug"] ?? "")
      return {
        slug,
        title: String(r["title"] ?? slug),
        version: typeof r["version"] === "number" ? r["version"] : 1,
        sha256: String(r["bundle_sha256"] ?? r["sha256"] ?? ""),
        kb_path: String(r["kb_path"] ?? `/workspace/skills/${slug}/SKILL.md`)
      }
    }),
    mcpConnections: rawMcp.map((item) => {
      const r = recOf(item)
      return {
        connection_id: String(r["connection_id"] ?? ""),
        name: String(r["name"] ?? ""),
        url: String(r["url"] ?? ""),
        auth_mode: String(r["auth_mode"] ?? "none"),
        enabled: r["enabled"] !== false,
        cached_tool_count: typeof r["cached_tool_count"] === "number" ? r["cached_tool_count"] : 0,
        sealed: Boolean(r["has_bearer_token"] || r["has_oauth_token"] || r["auth_mode"] !== "none")
      }
    }),
    browserRecipes: rawRecipes.map((item) => {
      const r = recOf(item)
      const lease = recOf(r["active_lease"])
      return {
        recipe_slug: String(r["recipe_slug"] ?? ""),
        origin: String(r["origin"] ?? ""),
        session_id: typeof r["session_id"] === "string" ? r["session_id"] : null,
        step_count: typeof r["step_count"] === "number" ? r["step_count"] : 0,
        landmark_count: typeof r["landmark_count"] === "number" ? r["landmark_count"] : 0,
        active_lease_holder: typeof lease["holder_id"] === "string" ? lease["holder_id"] : null,
        active_lease_expires_at_ms:
          typeof lease["expires_at_ms"] === "number" ? lease["expires_at_ms"] : null
      }
    }),
    architecture: {
      tag: typeof arch["tag"] === "string" ? arch["tag"] : null,
      title: String(arch["title"] ?? ""),
      svg: typeof arch["svg"] === "string" ? arch["svg"] : "",
      node_count: typeof arch["node_count"] === "number" ? arch["node_count"] : 0,
      edge_count: typeof arch["edge_count"] === "number" ? arch["edge_count"] : 0,
      nodes: Array.isArray(arch["nodes"])
        ? arch["nodes"].map((n) => {
            const nr = recOf(n)
            return {
              id: String(nr["id"] ?? ""),
              label: String(nr["label"] ?? ""),
              kind: String(nr["kind"] ?? "resource")
            }
          })
        : [],
      starter_prompt: typeof arch["starter_prompt"] === "string" ? arch["starter_prompt"] : ""
    },
    totalSpendUsdMicros:
      typeof billing["total_month_spend_usd_micros"] === "number"
        ? billing["total_month_spend_usd_micros"]
        : 0,
    tagSpends: rawTagSpends.map((row) => {
      const r = recOf(row)
      return {
        tag: String(r["tag"] ?? ""),
        month_spend_usd_micros:
          typeof r["month_spend_usd_micros"] === "number" ? r["month_spend_usd_micros"] : 0,
        cap_usd_micros:
          typeof r["tag_monthly_cap_usd_micros"] === "number"
            ? r["tag_monthly_cap_usd_micros"]
            : null,
        decision: String(r["cutoff_decision"] ?? r["decision"] ?? "ok")
      }
    }),
    spanCount: typeof telemetry["total_count"] === "number" ? telemetry["total_count"] : 0,
    p50Ms: typeof telemetry["p50_ms"] === "number" ? telemetry["p50_ms"] : 0,
    p95Ms: typeof telemetry["p95_ms"] === "number" ? telemetry["p95_ms"] : 0,
    rate5xxBps: typeof telemetry["rate_5xx_bps"] === "number" ? telemetry["rate_5xx_bps"] : 0
  }
}
