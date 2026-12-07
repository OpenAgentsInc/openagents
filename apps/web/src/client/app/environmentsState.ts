// The app's environments state: what the Environments map of the desktop and
// mobile shells reads. The view is `renderAppEnvironmentsPane` in
// `../pages/EnvironmentsPage.ts`. It lives here, not beside the view, because
// `msg.ts` and `schemas.ts` read these schemas while they load, and the page
// reaches `msg.ts` through the swarm monitor.
import { Schema } from "effect"
import {
  DesktopHostSwarmSummary,
  sanitizeDesktopHostSwarmSummary
} from "@openagentsinc/shared/desktop-host.ts"
import {
  builtInEnvironments,
  DEFAULT_ENV_ID,
  DEFAULT_SANDBOX_IMAGE,
  EnvironmentRepo,
  parseRepoSpec,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { TOPOLOGY_MAP_INITIAL_STATE, TopologyMapState } from "@openagentsinc/ui/workbench"

export const APP_ENV_PREFS_STORAGE_KEY = "oa.bare.environment.prefs.v1"

export const AppExecutionTargetKind = Schema.Literals(["cloud", "desktop"])
export type AppExecutionTargetKind = typeof AppExecutionTargetKind.Type

export const AppDesktopHostItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  hostname: Schema.String,
  platform: Schema.String,
  arch: Schema.String,
  online: Schema.Boolean,
  lastSeenMs: Schema.Number,
  workspaceRoots: Schema.Array(Schema.String),
  capabilities: Schema.Array(Schema.String),
  activeGrantsCount: Schema.Number,
  drainState: Schema.optional(Schema.String),
  activeRuns: Schema.optional(Schema.Number),
  nearestGrantExpiresAtMs: Schema.optional(Schema.Number),
  transportPath: Schema.optional(Schema.String),
  directUdpRttMs: Schema.optional(Schema.Number),
  kexMode: Schema.optional(Schema.String),
  swarmSummary: Schema.optional(DesktopHostSwarmSummary)
})
export type AppDesktopHostItem = typeof AppDesktopHostItem.Type

export const AppHostControlAuditItem = Schema.Struct({
  id: Schema.String,
  action: Schema.String,
  status: Schema.String,
  createdAtMs: Schema.Number,
  summary: Schema.optional(Schema.String)
})
export type AppHostControlAuditItem = typeof AppHostControlAuditItem.Type

export const AppPendingTargetHandoff = Schema.Struct({
  targetKind: AppExecutionTargetKind,
  envId: Schema.String,
  desktopHostId: Schema.NullOr(Schema.String),
  label: Schema.String,
  requiresPromoteConsent: Schema.Boolean
})
export type AppPendingTargetHandoff = typeof AppPendingTargetHandoff.Type

export const AppEnvironmentsState = Schema.Struct({
  loaded: Schema.Boolean,
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  /** The map's selection, focus and open details. */
  map: TopologyMapState,
  activeEnvId: Schema.String,
  activeTargetKind: AppExecutionTargetKind,
  activeDesktopHostId: Schema.NullOr(Schema.String),
  activeDesktopCwd: Schema.NullOr(Schema.String),
  environments: Schema.Array(SandboxEnvironment),
  hosts: Schema.Array(AppDesktopHostItem),
  cachedRepos: Schema.Array(Schema.String),
  connectCommand: Schema.NullOr(Schema.String),
  mintingToken: Schema.Boolean,

  // Dual-track pairing sheet (#14351) & chat target switcher (#14350)
  pairSheetOpen: Schema.Boolean,
  pairMode: Schema.Literals(["code", "local"]),
  pairCodeInput: Schema.String,
  pairLocalOriginInput: Schema.String,
  pairLocalTokenInput: Schema.String,
  localPairedOrigin: Schema.NullOr(Schema.String),
  localPairedReachable: Schema.NullOr(Schema.Boolean),
  targetSheetOpen: Schema.Boolean,

  // Host Manage sheet (#14352 folder picker + #14355 grants/controls/audit)
  manageHostId: Schema.NullOr(Schema.String),
  manageAudit: Schema.Array(AppHostControlAuditItem),
  manageBusy: Schema.Boolean,

  // Mid-conversation target handoff (#14354)
  pendingTargetHandoff: Schema.NullOr(AppPendingTargetHandoff),
  handoffBusy: Schema.Boolean,
  handoffError: Schema.NullOr(Schema.String),

  // Create / edit sandbox environment form
  formMode: Schema.Literals(["none", "create", "edit"]),
  editingId: Schema.NullOr(Schema.String),
  draftName: Schema.String,
  draftTeamId: Schema.NullOr(Schema.String),
  draftRepos: Schema.Array(EnvironmentRepo),
  draftSetup: Schema.String,
  repoInput: Schema.String
})
export type AppEnvironmentsState = typeof AppEnvironmentsState.Type

export interface StoredAppEnvironmentPrefs {
  readonly activeEnvId: string
  readonly activeTargetKind: AppExecutionTargetKind
  readonly activeDesktopHostId: string | null
  readonly activeDesktopCwd?: string | null | undefined
  readonly localPairedOrigin?: string | null | undefined
}

export const readStoredAppEnvironmentPrefs = (): StoredAppEnvironmentPrefs => {
  const fallback: StoredAppEnvironmentPrefs = {
    activeEnvId: DEFAULT_ENV_ID,
    activeTargetKind: "cloud",
    activeDesktopHostId: null,
    activeDesktopCwd: null,
    localPairedOrigin: null
  }
  try {
    if (typeof window === "undefined" || !window.localStorage) return fallback
    const raw = window.localStorage.getItem(APP_ENV_PREFS_STORAGE_KEY)
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return fallback
    const rec = parsed as Record<string, unknown>
    const activeEnvId =
      typeof rec["activeEnvId"] === "string" && rec["activeEnvId"].trim().length > 0
        ? rec["activeEnvId"].trim()
        : DEFAULT_ENV_ID
    const activeTargetKind: AppExecutionTargetKind =
      rec["activeTargetKind"] === "desktop" ? "desktop" : "cloud"
    const activeDesktopHostId =
      typeof rec["activeDesktopHostId"] === "string" && rec["activeDesktopHostId"].trim().length > 0
        ? rec["activeDesktopHostId"].trim()
        : null
    const activeDesktopCwd =
      typeof rec["activeDesktopCwd"] === "string" && rec["activeDesktopCwd"].trim().length > 0
        ? rec["activeDesktopCwd"].trim()
        : null
    const localPairedOrigin =
      typeof rec["localPairedOrigin"] === "string" &&
      (rec["localPairedOrigin"].trim().startsWith("http://") ||
        rec["localPairedOrigin"].trim().startsWith("https://"))
        ? rec["localPairedOrigin"].trim().replace(/\/+$/, "")
        : null
    return {
      activeEnvId,
      activeTargetKind: activeTargetKind === "desktop" && activeDesktopHostId ? "desktop" : "cloud",
      activeDesktopHostId,
      activeDesktopCwd,
      localPairedOrigin
    }
  } catch {
    return fallback
  }
}

export const persistAppEnvironmentPrefs = (prefs: StoredAppEnvironmentPrefs): void => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    window.localStorage.setItem(APP_ENV_PREFS_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage failures
  }
}

export const makeInitialAppEnvironmentsState = (): AppEnvironmentsState => {
  const stored = readStoredAppEnvironmentPrefs()
  return {
    loaded: false,
    loading: false,
    busy: false,
    error: null,
    notice: null,
    map: TOPOLOGY_MAP_INITIAL_STATE,
    activeEnvId: stored.activeEnvId,
    activeTargetKind: stored.activeTargetKind,
    activeDesktopHostId: stored.activeDesktopHostId,
    activeDesktopCwd: stored.activeDesktopCwd ?? null,
    environments: [...builtInEnvironments(0)],
    hosts: [],
    cachedRepos: [],
    connectCommand: null,
    mintingToken: false,
    pairSheetOpen: false,
    pairMode: "code",
    pairCodeInput: "",
    pairLocalOriginInput: stored.localPairedOrigin ?? "",
    pairLocalTokenInput: "",
    localPairedOrigin: stored.localPairedOrigin ?? null,
    localPairedReachable: null,
    targetSheetOpen: false,
    manageHostId: null,
    manageAudit: [],
    manageBusy: false,
    pendingTargetHandoff: null,
    handoffBusy: false,
    handoffError: null,
    formMode: "none",
    editingId: null,
    draftName: "",
    draftTeamId: null,
    draftRepos: [],
    draftSetup: "",
    repoInput: ""
  }
}

const asRecord = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null

const str = (rec: Record<string, unknown>, key: string, fallback = ""): string =>
  typeof rec[key] === "string" ? (rec[key] as string) : fallback

const num = (rec: Record<string, unknown>, key: string, fallback = 0): number =>
  typeof rec[key] === "number" && Number.isFinite(rec[key] as number)
    ? (rec[key] as number)
    : fallback

export const parseAppSandboxEnvironment = (raw: unknown): SandboxEnvironment | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = str(rec, "id").trim()
  const name = str(rec, "name").trim()
  if (!id || !name) return null
  const repos: Array<EnvironmentRepo> = []
  if (Array.isArray(rec["repos"])) {
    for (const item of rec["repos"]) {
      if (typeof item === "string") {
        const parsed = parseRepoSpec(item)
        if (parsed) repos.push(parsed)
      } else {
        const r = asRecord(item)
        if (!r) continue
        const slug = str(r, "slug").trim()
        if (!slug) continue
        const ref = str(r, "ref").trim()
        const dir = str(r, "dir").trim()
        repos.push({
          slug,
          ...(ref.length > 0 ? { ref } : {}),
          ...(dir.length > 0 ? { dir } : {})
        })
      }
    }
  }
  const rawTeamId = rec["teamId"]
  const teamId =
    typeof rawTeamId === "string" && rawTeamId.trim().length > 0 ? rawTeamId.trim() : null
  return {
    id,
    ...(teamId !== null ? { teamId } : {}),
    name,
    description: str(rec, "description"),
    image: str(rec, "image", DEFAULT_SANDBOX_IMAGE) || DEFAULT_SANDBOX_IMAGE,
    repos,
    setupCommand: str(rec, "setupCommand"),
    isDefault: rec["isDefault"] === true,
    builtIn: rec["builtIn"] === true,
    updatedAtMs: num(rec, "updatedAtMs", 0)
  }
}

export const parseAppDesktopHostItem = (raw: unknown): AppDesktopHostItem | null => {
  const outer = asRecord(raw)
  if (!outer) return null
  const nestedHost = asRecord(outer["host"])
  const rec = nestedHost ?? outer
  const id = (str(rec, "id") || str(rec, "hostId") || str(rec, "host_pubkey")).trim()
  if (!id) return null
  const hostname = str(rec, "hostname").trim()
  const label = (str(rec, "label") || str(rec, "display_name") || hostname || id.slice(0, 12)).trim()
  const workspaceRoots = Array.isArray(rec["workspaceRoots"])
    ? (rec["workspaceRoots"] as ReadonlyArray<unknown>)
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : []
  const capabilities = Array.isArray(rec["capabilities"])
    ? (rec["capabilities"] as ReadonlyArray<unknown>)
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : []
  const rawActiveGrants = nestedHost ? outer["activeGrants"] : rec["activeGrants"]
  const activeGrantsCount = Array.isArray(rawActiveGrants)
    ? rawActiveGrants.length
    : num(rec, "activeGrantsCount", 0)
  let nearestGrantExpiresAtMs: number | undefined
  if (Array.isArray(rawActiveGrants)) {
    for (const g of rawActiveGrants) {
      const gr = asRecord(g)
      const exp = gr ? num(gr, "expiresAtMs", 0) : 0
      if (exp > 0 && (nearestGrantExpiresAtMs === undefined || exp < nearestGrantExpiresAtMs)) {
        nearestGrantExpiresAtMs = exp
      }
    }
  }
  const drainState = (str(outer, "drainState") || str(rec, "drainState")).trim() || undefined
  const activeRunsRaw = nestedHost ? num(outer, "activeRuns", -1) : num(rec, "activeRuns", -1)
  const activeRuns = activeRunsRaw >= 0 ? activeRunsRaw : undefined
  const transportPath = (str(outer, "transportPath") || str(rec, "transportPath")).trim() || undefined
  const directUdpRttMsRaw = nestedHost ? num(outer, "directUdpRttMs", -1) : num(rec, "directUdpRttMs", -1)
  const directUdpRttMs = directUdpRttMsRaw >= 0 ? directUdpRttMsRaw : undefined
  const kexMode = (str(outer, "kexMode") || str(rec, "kexMode")).trim() || undefined
  const online = nestedHost ? outer["online"] === true : rec["online"] === true
  const rawSwarm = asRecord(rec["swarmSummary"])
  const swarmSummary = rawSwarm
    ? sanitizeDesktopHostSwarmSummary(rawSwarm as unknown as DesktopHostSwarmSummary)
    : undefined
  return {
    id,
    label,
    hostname,
    platform: str(rec, "platform"),
    arch: str(rec, "arch"),
    online,
    lastSeenMs: num(rec, "lastSeenMs", 0) || num(rec, "last_seen_ms", 0),
    workspaceRoots,
    capabilities,
    activeGrantsCount,
    ...(drainState !== undefined ? { drainState } : {}),
    ...(activeRuns !== undefined ? { activeRuns } : {}),
    ...(nearestGrantExpiresAtMs !== undefined ? { nearestGrantExpiresAtMs } : {}),
    ...(transportPath !== undefined ? { transportPath } : {}),
    ...(directUdpRttMs !== undefined ? { directUdpRttMs } : {}),
    ...(kexMode !== undefined ? { kexMode } : {}),
    ...(swarmSummary !== undefined ? { swarmSummary } : {})
  }
}

export const formatAppEnvironmentSummary = (env: AppEnvironmentsState): string => {
  if (env.activeTargetKind === "desktop" && env.activeDesktopHostId) {
    const host = env.hosts.find((h) => h.id === env.activeDesktopHostId)
    if (host) {
      return `Machine · ${host.label}${host.online ? " (online)" : " (offline)"}`
    }
    return "Desktop Machine"
  }
  const active =
    env.environments.find((item) => item.id === env.activeEnvId) ??
    env.environments[0] ??
    null
  const count = env.environments.length
  const onlineHosts = env.hosts.filter((h) => h.online).length
  const parts: Array<string> = [active ? active.name : "Empty Workspace"]
  if (count > 1) parts.push(`${count} sandboxes`)
  if (onlineHosts > 0) parts.push(`${onlineHosts} machine${onlineHosts === 1 ? "" : "s"} online`)
  return parts.join(" · ")
}
