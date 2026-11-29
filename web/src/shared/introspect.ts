import { Schema } from "effect"

/**
 * Shared Universal Introspection & Borderless Session Control Bus schema
 * powering WP3 (#14179) and WP4 (#14180) across Desktop, Web, and iOS.
 */

export const IntrospectSessionKind = Schema.Literals([
  "desktop",
  "cloud",
  "tui",
  "remote"
])
export type IntrospectSessionKind = typeof IntrospectSessionKind.Type

export const IntrospectSessionStatus = Schema.Literals(["running", "idle", "error"])
export type IntrospectSessionStatus = typeof IntrospectSessionStatus.Type

export const IntrospectSessionRecord = Schema.Struct({
  id: Schema.String,
  kind: IntrospectSessionKind,
  harness: Schema.String,
  machineId: Schema.String,
  machineLabel: Schema.String,
  title: Schema.String,
  cwd: Schema.String,
  branch: Schema.String,
  status: IntrospectSessionStatus,
  updatedAtMs: Schema.Number,
  pid: Schema.Number,
  preview: Schema.String,
  commandable: Schema.Boolean,
  conversationId: Schema.optional(Schema.NullOr(Schema.String))
})
export type IntrospectSessionRecord = typeof IntrospectSessionRecord.Type

export const IntrospectMachineRecord = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  host: Schema.String,
  platform: Schema.String,
  online: Schema.Boolean,
  activeRuns: Schema.Number,
  cpuCount: Schema.optional(Schema.Number),
  ramGb: Schema.optional(Schema.Number),
  gpuSummary: Schema.optional(Schema.String)
})
export type IntrospectMachineRecord = typeof IntrospectMachineRecord.Type

export const IntrospectListResponse = Schema.Struct({
  busMode: Schema.String,
  updatedAtMs: Schema.Number,
  sessions: Schema.Array(IntrospectSessionRecord),
  machines: Schema.Array(IntrospectMachineRecord)
})
export type IntrospectListResponse = typeof IntrospectListResponse.Type

export const IntrospectReadResponse = Schema.Struct({
  ok: Schema.Boolean,
  sessionId: Schema.String,
  output: Schema.String,
  statusLabel: Schema.String,
  running: Schema.Boolean,
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type IntrospectReadResponse = typeof IntrospectReadResponse.Type

export const IntrospectCommandResponse = Schema.Struct({
  ok: Schema.Boolean,
  sessionId: Schema.String,
  status: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
  error: Schema.optional(Schema.NullOr(Schema.String))
})
export type IntrospectCommandResponse = typeof IntrospectCommandResponse.Type

export const emptyIntrospectList = (): IntrospectListResponse => ({
  busMode: "unbounded",
  updatedAtMs: 0,
  sessions: [],
  machines: []
})

export const normalizeIntrospectList = (raw: unknown): IntrospectListResponse => {
  const empty = emptyIntrospectList()
  if (typeof raw !== "object" || raw === null) return empty
  const rec = raw as Record<string, unknown>
  const rawSessions = Array.isArray(rec["sessions"]) ? rec["sessions"] : []
  const sessions: Array<IntrospectSessionRecord> = []
  for (const item of rawSessions) {
    if (typeof item !== "object" || item === null) continue
    const s = item as Record<string, unknown>
    const id = typeof s["id"] === "string" ? s["id"].trim() : ""
    if (!id) continue
    const rawKind = s["kind"]
    if (rawKind === "harness") continue
    const kind: IntrospectSessionKind =
      rawKind === "desktop" ||
      rawKind === "cloud" ||
      rawKind === "tui" ||
      rawKind === "remote"
        ? rawKind
        : "tui"
    const rawStatus = s["status"]
    const status: IntrospectSessionStatus =
      rawStatus === "running" || rawStatus === "error" ? rawStatus : "idle"
    const convId =
      typeof s["conversationId"] === "string"
        ? s["conversationId"]
        : typeof s["chat_id"] === "string"
          ? s["chat_id"]
          : null
    sessions.push({
      id,
      kind,
      harness: typeof s["harness"] === "string" ? s["harness"] : kind,
      machineId:
        typeof s["machineId"] === "string"
          ? s["machineId"]
          : typeof s["machine_id"] === "string"
            ? s["machine_id"]
            : "local",
      machineLabel:
        typeof s["machineLabel"] === "string"
          ? s["machineLabel"]
          : typeof s["machine_label"] === "string"
            ? s["machine_label"]
            : "This Computer",
      title: typeof s["title"] === "string" && s["title"].trim().length > 0 ? s["title"] : id,
      cwd: typeof s["cwd"] === "string" ? s["cwd"] : "",
      branch: typeof s["branch"] === "string" ? s["branch"] : "",
      status,
      updatedAtMs:
        typeof s["updatedAtMs"] === "number"
          ? s["updatedAtMs"]
          : typeof s["updated_ms"] === "number"
            ? s["updated_ms"]
            : 0,
      pid: typeof s["pid"] === "number" ? s["pid"] : 0,
      preview: typeof s["preview"] === "string" ? s["preview"] : "",
      commandable: s["commandable"] !== false,
      ...(convId ? { conversationId: convId } : {})
    })
  }
  const rawMachines = Array.isArray(rec["machines"]) ? rec["machines"] : []
  const machines: Array<IntrospectMachineRecord> = []
  for (const item of rawMachines) {
    if (typeof item !== "object" || item === null) continue
    const m = item as Record<string, unknown>
    const id = typeof m["id"] === "string" ? m["id"].trim() : ""
    if (!id) continue
    machines.push({
      id,
      label: typeof m["label"] === "string" && m["label"].length > 0 ? m["label"] : id,
      host: typeof m["host"] === "string" ? m["host"] : "",
      platform: typeof m["platform"] === "string" ? m["platform"] : typeof m["os"] === "string" ? m["os"] : "",
      online: m["online"] === true || m["status"] === "online",
      activeRuns: typeof m["activeRuns"] === "number" ? m["activeRuns"] : 0,
      ...(typeof m["cpuCount"] === "number" ? { cpuCount: m["cpuCount"] } : {}),
      ...(typeof m["ramGb"] === "number" ? { ramGb: m["ramGb"] } : {}),
      ...(typeof m["gpuSummary"] === "string" && m["gpuSummary"].length > 0
        ? { gpuSummary: m["gpuSummary"] }
        : {})
    })
  }
  return {
    busMode: typeof rec["busMode"] === "string" ? rec["busMode"] : typeof rec["bus_mode"] === "string" ? rec["bus_mode"] : "unbounded",
    updatedAtMs: typeof rec["updatedAtMs"] === "number" ? rec["updatedAtMs"] : Date.now(),
    sessions,
    machines
  }
}

/**
 * Parses a borderless cross-session command prefix in any composer:
 *   `@session:<session_id> <prompt or command>`
 * Returns null if the message is a normal chat prompt.
 */
export const parseSessionMention = (
  raw: string
): { readonly targetId: string; readonly body: string } | null => {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("@session:")) return null
  const rest = trimmed.slice("@session:".length)
  const wsIdx = rest.search(/\s/)
  if (wsIdx <= 0) return null
  const targetId = rest.slice(0, wsIdx).trim()
  const body = rest.slice(wsIdx).trim()
  if (!targetId || !body) return null
  return { targetId, body }
}
