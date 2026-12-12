import { Command, Component, Router } from "effect/ui"
import { Effect, Option, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { computeInferenceCostMicros, formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  CreateMeshApiKeyResponseSchema,
  MeshApiKeyListResponseSchema,
  MeshApiKeySummarySchema,
  MeshEarnPreferencesUpdateResponseSchema,
  MeshEarnStatusSchema,
  MeshForgeJobListResponseSchema,
  MeshForgeJobSchema,
  MeshForgePublishResponseSchema,
  MeshOverviewSchema,
  MeshPirateFacePyramidResponseSchema,
  MeshPirateFaceSearchResponseSchema,
  MeshPrivacyTierSchema,
  MeshRemoteSwarmControlOpSchema,
  MeshRemoteSwarmControlResponseSchema,
  MeshTopologySchema,
  type MeshApiKeySummary,
  type MeshEarnStatus,
  type MeshForgeJob,
  type MeshForgeJobMode,
  type MeshForgePublishResponse,
  type MeshOverview,
  type MeshPirateFacePyramidResponse,
  type MeshPirateFaceSearchItem,
  type MeshPirateFaceSearchResponse,
  type MeshPrivacyTier,
  type MeshRemoteSwarmControlResponse,
  type MeshTopology,
  type MeshWorkloadClass
} from "@openagentsinc/shared/mesh.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type {
  DevWalletBackupStatus,
  DevWalletExitExport,
  DevWalletP2mrSweepResult,
  DevWalletPayResponse,
  DevWalletQuoteResponse,
  DevWalletRail,
  DevWalletReceiptItem,
  DevWalletReceiveResponse,
  DevWalletStatus
} from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import {
  formatMeshUsd,
  meshPrivacyTierLabel,
  type MeshActivityTick,
  type MeshApiKeyItem,
  type MeshEarnClassItem,
  type MeshFleetDeviceItem,
  type MeshForgeJobItem,
  type MeshForgeMode,
  type MeshForgeStageItem,
  type MeshLedgerEntry,
  type MeshNetworkNodeMeta,
  type MeshOverviewModelItem,
  type MeshPlaygroundModelOption,
  type MeshPublicOverview,
  type MeshSwarmModelItem,
  type MeshWorkspaceCoreTab,
  type MeshWorkspaceTab
} from "@openagentsinc/ui/desktop-kit"
import type { SplineGraphEdge, SplineGraphNode } from "@openagentsinc/ui"
import {
  fetchSchemaJsonEffect,
  HttpJsonError,
  parseErrorDetailFromText
} from "../services/fetchSchemaJson.ts"
import { isMobileHost } from "../services/MobileBridge.ts"
import { makeDevWalletClient } from "../services/WalletClient.ts"
import {
  getAppIdeBridge,
  invokeNativeRpc,
  isElectronLocalModelHost,
  type NativeDesktopWindow
} from "../app/bridge.ts"
import { defineAppUpdateHandlers, isMeshRoute } from "./AppTypes.ts"

export { isMeshRoute }

const CORE_MESH_TABS: ReadonlySet<MeshWorkspaceCoreTab> = new Set([
  "earn",
  "network",
  "playground",
  "forge",
  "api",
  "credits"
])

export const normalizeMeshTab = (
  rawTab: string | null | undefined,
  walletAllowed: boolean
): { readonly tab: MeshWorkspaceTab; readonly redirectedFromWallet: boolean } => {
  const clean = (rawTab ?? "").trim().toLowerCase()
  if (clean === "wallet") {
    return walletAllowed
      ? { tab: "wallet", redirectedFromWallet: false }
      : { tab: "credits", redirectedFromWallet: true }
  }
  if (CORE_MESH_TABS.has(clean as MeshWorkspaceCoreTab)) {
    return { tab: clean as MeshWorkspaceCoreTab, redirectedFromWallet: false }
  }
  return { tab: "earn", redirectedFromWallet: false }
}

export const meshTabFromRoute = (
  route: AppRoute,
  walletAllowed: boolean = isDevWalletUiEnabled()
): { readonly tab: MeshWorkspaceTab; readonly redirectedFromWallet: boolean } => {
  if (route._tag === "MeshTab") {
    return normalizeMeshTab(route.params.tab, walletAllowed)
  }
  return { tab: "earn", redirectedFromWallet: false }
}

export const isMeshPlaygroundAlias = (rawTab: string | null | undefined): boolean =>
  (rawTab ?? "").trim().toLowerCase() === "playground"

export const buildPlaygroundDeepLink = (opts?: {
  readonly model?: string | null | undefined
  readonly tier?: string | null | undefined
  readonly currentSearch?: string | undefined
}): string => {
  const params = new URLSearchParams(opts?.currentSearch ?? "")
  const next = new URLSearchParams()
  const model = (opts?.model ?? params.get("model") ?? "").trim()
  const tier = (opts?.tier ?? params.get("tier") ?? "").trim()
  if (model.length > 0) next.set("model", model)
  if (tier.length > 0) next.set("tier", tier)
  const qs = next.toString()
  return qs.length > 0 ? `/playground?${qs}` : "/playground"
}

export const meshRouteForTab = (tab: MeshWorkspaceTab): AppRoute =>
  tab === "earn" ? AppRoute.Mesh() : AppRoute.MeshTab({ params: { tab } })

export const meshUpdateHandlers = defineAppUpdateHandlers({
  OpenedMesh: ($, { tab }) => {
    const allowed = isDevWalletUiEnabled()
    const resolved = normalizeMeshTab(tab, allowed)
    const target = meshRouteForTab(resolved.tab)
    return $.evolve({
      ...($.model.isMobile ? { sidebarOpen: false } : {})
    }).run(Command.map(Router.push(AppRoute, target), () => Component.noop))
  }
})

// ---------------------------------------------------------------------------
// Response Schemas for Composed Endpoints
// ---------------------------------------------------------------------------

export const MeshCreditStatusSchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  balanceUsdMicros: Schema.Number,
  balanceFormatted: Schema.optional(Schema.String),
  nearestExpiryMs: Schema.optional(Schema.NullOr(Schema.Number)),
  updatedMs: Schema.optional(Schema.Number)
})
export type MeshCreditStatus = typeof MeshCreditStatusSchema.Type

export const MeshCreditLedgerEntrySchema = Schema.Struct({
  entryId: Schema.String,
  kind: Schema.Literals(["grant", "debit"]),
  deltaMicros: Schema.Number,
  amountMicros: Schema.Number,
  balanceAfterMicros: Schema.Number,
  reason: Schema.String,
  model: Schema.NullOr(Schema.String),
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  createdAtMs: Schema.Number
})
export type MeshCreditLedgerEntry = typeof MeshCreditLedgerEntrySchema.Type

export const MeshCreditLedgerResponseSchema = Schema.Struct({
  balanceUsdMicros: Schema.Number,
  entries: Schema.Array(MeshCreditLedgerEntrySchema),
  hasMore: Schema.optional(Schema.Boolean)
})
export type MeshCreditLedgerResponse = typeof MeshCreditLedgerResponseSchema.Type

const CheckoutResponseSchema = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  sessionId: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String)
})

const PairInitResponseSchema = Schema.Struct({
  code: Schema.String,
  formattedCode: Schema.optional(Schema.String),
  expiresAtMs: Schema.optional(Schema.Number)
})

const SwarmClaimResponseSchema = Schema.Struct({
  ok: Schema.optional(Schema.Boolean),
  claimedMicros: Schema.optional(Schema.Number),
  claimedCents: Schema.optional(Schema.Number),
  message: Schema.optional(Schema.String)
})

const ChatCompletionJsonBodySchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  choices: Schema.optional(
    Schema.Array(
      Schema.Struct({
        delta: Schema.optional(
          Schema.Struct({
            content: Schema.optional(Schema.NullOr(Schema.String))
          })
        ),
        message: Schema.optional(
          Schema.Struct({
            content: Schema.optional(Schema.NullOr(Schema.String))
          })
        ),
        finish_reason: Schema.optional(Schema.NullOr(Schema.String))
      })
    )
  ),
  usage: Schema.optional(
    Schema.Struct({
      prompt_tokens: Schema.optional(Schema.Number),
      completion_tokens: Schema.optional(Schema.Number),
      total_tokens: Schema.optional(Schema.Number)
    })
  )
})

const ChatCompletionSseChunkSchema = Schema.fromJsonString(ChatCompletionJsonBodySchema)

// ---------------------------------------------------------------------------
// Formatting & Projection Helpers
// ---------------------------------------------------------------------------

export const formatMeshRelativeAge = (atMs: number, nowMs: number = Date.now()): string => {
  if (!Number.isFinite(atMs) || atMs <= 0) return "just now"
  const diffSec = Math.max(0, Math.floor((nowMs - atMs) / 1000))
  if (diffSec < 45) return "just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 48) return `${diffHr}h`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d`
}

export const meshEarnModeSummary = (
  mode: MeshEarnStatus["preferences"]["mode"],
  activeClasses: number
): string => {
  const modeLabel =
    mode === "only_me"
      ? "Only me"
      : mode === "dedicated"
        ? "Dedicated"
        : mode === "overnight_bare"
          ? "Overnight"
          : "Owner-first"
  return `${modeLabel}, ${activeClasses} classes`
}

const WORKLOAD_CLASS_HINTS: Readonly<Record<MeshWorkloadClass, string>> = {
  pirate: "Seeds verified open weights to nearby peers.",
  pylon: "Serves private inference when your machine is idle.",
  wizard: "Runs scheduled fine-tuning and behavioral surgery.",
  rogue: "Verifies outputs and flags degraded peers.",
  builder: "Runs sandboxed build and test checks."
}

export const projectOverviewToUi = (overview: MeshOverview): MeshPublicOverview => ({
  onlineNodes: overview.onlineNodes,
  seededModels: overview.seededModels,
  supportedModels: overview.supportedModels.map(
    (m): MeshOverviewModelItem => ({
      id: m.id,
      name: m.label,
      detail: meshPrivacyTierLabel(m.minTier),
      hint: `${Math.round(m.contextWindow / 1024)}k context window.`
    })
  )
})

export const projectSupportedModelsToOptions = (
  overview: MeshOverview | null
): ReadonlyArray<MeshPlaygroundModelOption> => {
  if (overview === null || overview.supportedModels.length === 0) {
    return [{ value: "openagents", label: "OpenAgents Cloud (Auto)" }]
  }
  return overview.supportedModels.map((m) => ({
    value: m.id,
    label: m.label
  }))
}

export const projectEarnClasses = (
  status: MeshEarnStatus,
  updatingClassId: string | null
): ReadonlyArray<MeshEarnClassItem> =>
  status.classes.map((cls) => ({
    id: cls.id,
    label: cls.label,
    level: cls.level,
    metric: cls.metric,
    hint: WORKLOAD_CLASS_HINTS[cls.id],
    enabled: cls.enabled,
    disabled: updatingClassId === cls.id
  }))

export const projectEarnActivity = (
  status: MeshEarnStatus,
  nowMs: number = Date.now()
): ReadonlyArray<MeshActivityTick> =>
  status.activity.map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    age: formatMeshRelativeAge(item.atMs, nowMs),
    state: item.state,
    receipt: item.receipt
  }))

export const projectTopologyToUi = (
  topology: MeshTopology,
  seedingBusyId: string | null
): {
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
  readonly rootId: string | null
  readonly nodeMeta: Readonly<Record<string, MeshNetworkNodeMeta>>
  readonly swarm: ReadonlyArray<MeshSwarmModelItem>
  readonly fleetDevices: ReadonlyArray<MeshFleetDeviceItem>
  readonly summaryPrimary: string
  readonly summaryMuted: string
  readonly fleetTitle: string
  readonly fleetStatusMuted: string
} => {
  const nodes: ReadonlyArray<SplineGraphNode> = topology.nodes.map((n) => ({
    id: n.id,
    label: n.label,
    ...(n.ring !== undefined ? { ring: n.ring } : {}),
    ...(n.kind !== undefined ? { kind: n.kind } : {}),
    ...(n.group !== undefined ? { group: n.group } : {}),
    ...(n.stateLabel !== undefined ? { stateLabel: n.stateLabel } : {}),
    ...(n.quiet !== undefined ? { quiet: n.quiet } : {})
  }))

  const edges: ReadonlyArray<SplineGraphEdge> = topology.edges.map((e) => ({
    from: e.from,
    to: e.to
  }))

  const hub = topology.nodes.find((n) => n.role === "hub")
  const rootId = hub?.id ?? topology.nodes[0]?.id ?? null

  const nodeMeta: Record<string, MeshNetworkNodeMeta> = {}
  for (const node of topology.nodes) {
    const bullets: Array<string> = []
    if (node.hardware) bullets.push(node.hardware)
    if (node.privacyTier) bullets.push(meshPrivacyTierLabel(node.privacyTier))
    if (node.region) bullets.push(node.region)
    if (node.seededCount !== undefined && node.seededCount > 0) {
      bullets.push(`${node.seededCount} models seeded`)
    }
    if (bullets.length === 0) {
      bullets.push(node.online ? "Online" : "Offline")
    }

    const details: Array<{ readonly label: string; readonly value: string }> = [
      { label: "Role", value: node.role.replaceAll("_", " ") },
      { label: "Status", value: node.online ? "Online" : "Offline" }
    ]
    if (node.hardware) details.push({ label: "Hardware", value: node.hardware })
    if (node.region) details.push({ label: "Region", value: node.region })
    if (node.privacyTier) {
      details.push({ label: "Privacy", value: meshPrivacyTierLabel(node.privacyTier) })
    }

    nodeMeta[node.id] = {
      id: node.id,
      name: node.label,
      ringState:
        node.role === "hub" ? "person" : node.online ? "semantic" : "idle",
      ringTone: node.online ? "ok" : "warn",
      bullets: bullets.slice(0, 4),
      summary: node.stateLabel ?? (node.online ? "Connected mesh node." : "Offline node."),
      actionLabel: node.role === "hosted_pylon" ? "Test in Playground" : undefined,
      details
    }
  }

  const swarm: ReadonlyArray<MeshSwarmModelItem> = topology.swarmModels.map((m) => ({
    id: m.id,
    name: m.name,
    size: m.sizeLabel,
    seeders: m.seeders,
    seeding: m.seeding,
    busy: seedingBusyId === m.id
  }))

  const fleetDevices: ReadonlyArray<MeshFleetDeviceItem> = topology.hosts.map((host) => ({
    id: host.hostId,
    name: host.label,
    detail: `${host.hardware}, ${host.online ? "online" : "offline"}`,
    state: host.online ? "semantic" : "idle",
    tone: host.online ? "ok" : "warn",
    hint: `${host.platform} workstation with ${host.seededCount} seeded models.`
  }))

  const onlineNodes = topology.nodes.filter((n) => n.online).length
  const onlineHosts = topology.hosts.filter((h) => h.online).length
  const primaryFleet = topology.fleets[0]

  return {
    nodes,
    edges,
    rootId,
    nodeMeta,
    swarm,
    fleetDevices,
    summaryPrimary: `${onlineNodes} online`,
    summaryMuted: `${topology.hostedPylons.length} pylons, ${topology.hosts.length} paired`,
    fleetTitle: primaryFleet?.name ?? "Private fleet",
    fleetStatusMuted:
      topology.hosts.length > 0
        ? `${onlineHosts} of ${topology.hosts.length} online`
        : "No paired workstations"
  }
}

export const forgeModeToApi = (mode: MeshForgeMode): MeshForgeJobMode =>
  mode === "JSONL Fine-Tune" ? "jsonl_finetune" : "surgical_lora"

export const forgeModeFromApi = (mode: MeshForgeJobMode): MeshForgeMode =>
  mode === "jsonl_finetune" ? "JSONL Fine-Tune" : "Surgical LoRA"

export const projectForgeJobToUi = (
  job: MeshForgeJob,
  nowMs: number = Date.now()
): MeshForgeJobItem => ({
  id: job.jobId,
  name: job.name,
  baseModel: job.baseModel,
  mode: forgeModeFromApi(job.mode),
  status: job.status,
  tokens:
    job.trainedTokens >= 1_000_000
      ? `${(job.trainedTokens / 1_000_000).toFixed(1)}M`
      : job.trainedTokens >= 1_000
        ? `${Math.round(job.trainedTokens / 1_000)}k`
        : String(job.trainedTokens),
  epochs: job.epochs,
  created: formatMeshRelativeAge(job.createdAtMs, nowMs),
  manifest: job.manifestName ?? "Pending",
  stages: job.events.map(
    (ev, idx): MeshForgeStageItem => ({
      id: `${job.jobId}-ev-${idx}`,
      title: ev.stage,
      state: ev.state,
      summary: ev.summary
    })
  )
})

export const projectApiKeyToUi = (
  key: MeshApiKeySummary,
  nowMs: number = Date.now(),
  busyKeyId: string | null = null
): MeshApiKeyItem => ({
  id: key.keyId,
  label: key.label,
  prefix: key.prefix,
  minTier: key.minTier,
  ...(key.lastUsedAtMs !== null
    ? { lastUsedLabel: formatMeshRelativeAge(key.lastUsedAtMs, nowMs) }
    : {}),
  revoked: key.revokedAtMs !== null,
  busy: busyKeyId === key.keyId
})

export const projectLedgerEntryToUi = (
  entry: MeshCreditLedgerEntry,
  nowMs: number = Date.now()
): MeshLedgerEntry => {
  const absFormatted = formatUsdCredits(Math.abs(entry.deltaMicros))
  const signed = entry.deltaMicros >= 0 ? `+${absFormatted}` : `-${absFormatted}`
  const label =
    entry.kind === "grant"
      ? entry.reason.replaceAll("_", " ")
      : entry.model
        ? `Inference (${entry.model})`
        : "Inference"
  const tokenSummary =
    entry.inputTokens > 0 || entry.outputTokens > 0
      ? `${entry.inputTokens} in, ${entry.outputTokens} out tokens.`
      : undefined
  return {
    id: entry.entryId,
    label: label.charAt(0).toUpperCase() + label.slice(1),
    ...(tokenSummary !== undefined ? { detail: tokenSummary } : {}),
    amount: signed,
    age: formatMeshRelativeAge(entry.createdAtMs, nowMs)
  }
}

export const microsToCents = (micros: number): number =>
  Math.max(0, Math.round(micros / 10_000))

// ---------------------------------------------------------------------------
// Live HTTP / Native Cloud API Bridge Commands (Effect v4, zero raw fetch)
// ---------------------------------------------------------------------------

export const hasNativeCloudApiBridge = (): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as NativeDesktopWindow
  return Boolean(
    typeof win.OpenAgentsDesktop?.agent?.postMessage === "function" ||
      typeof win.__oaDesktopPostMessage === "function" ||
      win.webkit?.messageHandlers?.oaDesktop
  )
}

export const shouldUseNativeCloudApi = (): boolean => {
  if (typeof window === "undefined") return false
  if (!hasNativeCloudApiBridge()) return false
  return (
    window.location?.protocol === "openagents:" ||
    window.location?.protocol === "file:" ||
    isMobileHost() ||
    isElectronLocalModelHost()
  )
}

export const meshRequestSchemaJsonEffect = <A>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  schema: Schema.Decoder<A, never>,
  options: {
    readonly body?: Record<string, unknown> | undefined
    readonly errorFallback: string
    readonly timeoutMs?: number | undefined
  }
): Effect.Effect<A, HttpJsonError> =>
  Effect.suspend(() => {
    if (!shouldUseNativeCloudApi()) {
      return fetchSchemaJsonEffect(path, schema, {
        method,
        credentials: "same-origin",
        headers:
          options.body !== undefined
            ? { "content-type": "application/json", accept: "application/json" }
            : { accept: "application/json" },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        errorFallback: options.errorFallback
      })
    }
    return Effect.tryPromise({
      try: async () => {
        const rpcRes = await invokeNativeRpc<Record<string, unknown>>(
          "cloudApi",
          {
            httpMethod: method,
            path,
            ...(options.body !== undefined ? { payload: options.body } : {})
          },
          options.timeoutMs ?? 25_000
        )
        if (rpcRes === null) {
          throw new HttpJsonError({
            message: `${options.errorFallback} (bridge unavailable)`,
            status: 0
          })
        }
        const status =
          typeof rpcRes["status"] === "number" && Number.isFinite(rpcRes["status"])
            ? rpcRes["status"]
            : rpcRes["ok"] === true
              ? 200
              : 0
        if (rpcRes["ok"] !== true) {
          const dataRec =
            typeof rpcRes["data"] === "object" &&
            rpcRes["data"] !== null &&
            !Array.isArray(rpcRes["data"])
              ? (rpcRes["data"] as Record<string, unknown>)
              : null
          const rawErr =
            typeof rpcRes["error"] === "string" && rpcRes["error"].trim().length > 0
              ? rpcRes["error"].trim()
              : typeof dataRec?.["error"] === "string" && dataRec["error"].trim().length > 0
                ? dataRec["error"].trim()
                : typeof dataRec?.["message"] === "string" && dataRec["message"].trim().length > 0
                  ? dataRec["message"].trim()
                  : status > 0
                    ? `${options.errorFallback} (HTTP ${status})`
                    : options.errorFallback
          const code =
            typeof dataRec?.["code"] === "string" && dataRec["code"].trim().length > 0
              ? dataRec["code"].trim()
              : undefined
          throw new HttpJsonError({
            message: rawErr,
            status,
            ...(code !== undefined ? { code } : {})
          })
        }
        return Schema.decodeUnknownSync(schema)(rpcRes["data"])
      },
      catch: (err) =>
        err instanceof HttpJsonError
          ? err
          : new HttpJsonError({
              message: err instanceof Error ? err.message : String(err),
              status: 0
            })
    })
  })

export const FetchMeshOverviewCmd = Command.make(
  "mesh/FetchOverview",
  {},
  () =>
    meshRequestSchemaJsonEffect("GET", "/api/mesh/overview", MeshOverviewSchema, {
      errorFallback: "Could not load Model Mesh overview"
    }).pipe(
      Effect.map((overview) => ({ ok: true as const, overview, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({ ok: false as const, overview: null, error: err.message })
      )
    )
)

export const FetchMeshEarnStatusCmd = Command.make(
  "mesh/FetchEarnStatus",
  {},
  () =>
    meshRequestSchemaJsonEffect("GET", "/api/mesh/earn/status", MeshEarnStatusSchema, {
      errorFallback: "Could not load Earn status"
    }).pipe(
      Effect.map((status) => ({ ok: true as const, status, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({ ok: false as const, status: null, error: err.message })
      )
    )
)

export const UpdateMeshEarnPrefsCmd = Command.make(
  "mesh/UpdateEarnPrefs",
  {
    args: {
      enabled: Schema.optional(Schema.Boolean),
      classId: Schema.optional(Schema.String),
      classEnabled: Schema.optional(Schema.Boolean)
    }
  },
  ({ enabled, classId, classEnabled }) => {
    const payload: Record<string, unknown> = {}
    if (enabled !== undefined) payload["enabled"] = enabled
    if (classId !== undefined && classEnabled !== undefined) {
      payload["classes"] = { [classId]: classEnabled }
    }
    return meshRequestSchemaJsonEffect(
      "POST",
      "/api/mesh/earn/preferences",
      MeshEarnPreferencesUpdateResponseSchema,
      {
        body: payload,
        errorFallback: "Could not save Earn preferences"
      }
    ).pipe(
      Effect.map((res) => ({
        ok: true as const,
        preferences: res.preferences,
        syncedHostIds: res.syncedHostIds,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          preferences: null,
          syncedHostIds: [] as ReadonlyArray<string>,
          error: err.message
        })
      )
    )
  }
)

export const ClaimMeshSwarmXpCmd = Command.make(
  "mesh/ClaimSwarmXp",
  {},
  () =>
    meshRequestSchemaJsonEffect("POST", "/api/xp/swarm/claim", SwarmClaimResponseSchema, {
      body: {},
      errorFallback: "Could not claim rewards"
    }).pipe(
      Effect.map((res) => ({
        ok: true as const,
        claimedCents:
          res.claimedCents ??
          (res.claimedMicros !== undefined ? microsToCents(res.claimedMicros) : 0),
        message: res.message ?? null,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          claimedCents: 0,
          message: null as string | null,
          error: err.message
        })
      )
    )
)

export const FetchMeshTopologyCmd = Command.make(
  "mesh/FetchTopology",
  {},
  () =>
    meshRequestSchemaJsonEffect("GET", "/api/mesh/topology", MeshTopologySchema, {
      errorFallback: "Could not load network topology"
    }).pipe(
      Effect.map((topology) => ({ ok: true as const, topology, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({ ok: false as const, topology: null, error: err.message })
      )
    )
)

export const InitDesktopPairCmd = Command.make(
  "mesh/InitDesktopPair",
  {},
  () =>
    meshRequestSchemaJsonEffect("POST", "/api/desktop/pair/init", PairInitResponseSchema, {
      body: {},
      errorFallback: "Could not create pairing code"
    }).pipe(
      Effect.map((res) => ({
        ok: true as const,
        code: res.formattedCode ?? res.code,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({ ok: false as const, code: null as string | null, error: err.message })
      )
    )
)

export const ToggleDesktopSwarmSeedCmd = Command.make(
  "mesh/ToggleDesktopSwarmSeed",
  {
    args: {
      modelId: Schema.String,
      currentlySeeding: Schema.Boolean
    }
  },
  ({ modelId, currentlySeeding }) =>
    Effect.tryPromise({
      try: async () => {
        const invoke = getAppIdeBridge()?.invokeIde
        if (typeof invoke !== "function") {
          return {
            ok: false as const,
            modelId,
            seeding: currentlySeeding,
            error: "Desktop seeder bridge unavailable"
          }
        }
        const action = currentlySeeding ? "pause" : "resume"
        const res = await invoke("localModelSwarmAction", { action, torrentId: modelId })
        if (res?.["ok"] === false) {
          return {
            ok: false as const,
            modelId,
            seeding: currentlySeeding,
            error:
              typeof res["error"] === "string" && res["error"].trim().length > 0
                ? res["error"].trim()
                : "Seeder update failed"
          }
        }
        return {
          ok: true as const,
          modelId,
          seeding: !currentlySeeding,
          error: null as string | null
        }
      },
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(
      Effect.catch((message) =>
        Effect.succeed({
          ok: false as const,
          modelId,
          seeding: currentlySeeding,
          error: message
        })
      )
    )
)

export const FetchMeshForgeJobsCmd = Command.make(
  "mesh/FetchForgeJobs",
  {},
  () =>
    meshRequestSchemaJsonEffect("GET", "/api/mesh/forge/jobs", MeshForgeJobListResponseSchema, {
      errorFallback: "Could not load Forge jobs"
    }).pipe(
      Effect.map((res) => ({ ok: true as const, jobs: res.jobs, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          jobs: [] as ReadonlyArray<MeshForgeJob>,
          error: err.message
        })
      )
    )
)

export const FetchMeshForgeJobDetailCmd = Command.make(
  "mesh/FetchForgeJobDetail",
  { args: { jobId: Schema.String } },
  ({ jobId }) =>
    meshRequestSchemaJsonEffect(
      "GET",
      `/api/mesh/forge/jobs/${encodeURIComponent(jobId)}`,
      MeshForgeJobSchema,
      {
        errorFallback: "Could not inspect Forge job"
      }
    ).pipe(
      Effect.map((job) => ({ ok: true as const, job, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          job: null as MeshForgeJob | null,
          error: err.message
        })
      )
    )
)

export const CreateMeshForgeJobCmd = Command.make(
  "mesh/CreateForgeJob",
  {
    args: {
      name: Schema.String,
      baseModel: Schema.String,
      mode: Schema.Literals(["surgical_lora", "jsonl_finetune"])
    }
  },
  ({ name, baseModel, mode }) =>
    meshRequestSchemaJsonEffect("POST", "/api/mesh/forge/jobs", MeshForgeJobSchema, {
      body: {
        name: name.trim(),
        baseModel,
        mode,
        epochs: 3
      },
      errorFallback: "Could not queue Forge job"
    }).pipe(
      Effect.map((job) => ({ ok: true as const, job, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          job: null as MeshForgeJob | null,
          error: err.message
        })
      )
    )
)

export const FetchMeshApiKeysCmd = Command.make(
  "mesh/FetchApiKeys",
  {},
  () =>
    meshRequestSchemaJsonEffect("GET", "/api/mesh/api-keys", MeshApiKeyListResponseSchema, {
      errorFallback: "Could not load API keys"
    }).pipe(
      Effect.map((res) => ({ ok: true as const, keys: res.keys, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          keys: [] as ReadonlyArray<MeshApiKeySummary>,
          error: err.message
        })
      )
    )
)

export const CreateMeshApiKeyCmd = Command.make(
  "mesh/CreateApiKey",
  {
    args: {
      label: Schema.String,
      minTier: MeshPrivacyTierSchema,
      rotateKeyId: Schema.optional(Schema.String)
    }
  },
  ({ label, minTier, rotateKeyId }) =>
    meshRequestSchemaJsonEffect("POST", "/api/mesh/api-keys", CreateMeshApiKeyResponseSchema, {
      body: {
        label,
        minTier,
        ...(rotateKeyId !== undefined ? { rotateKeyId } : {})
      },
      errorFallback: "Could not create API key"
    }).pipe(
      Effect.map((res) => ({
        ok: true as const,
        key: res.key,
        secret: res.secret,
        rotatedKeyId: res.rotatedKeyId,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          key: null as MeshApiKeySummary | null,
          secret: null as string | null,
          rotatedKeyId: null as string | null,
          error: err.message
        })
      )
    )
)

export const UpdateMeshApiKeyCmd = Command.make(
  "mesh/UpdateApiKey",
  {
    args: {
      keyId: Schema.String,
      minTier: MeshPrivacyTierSchema
    }
  },
  ({ keyId, minTier }) =>
    meshRequestSchemaJsonEffect(
      "PATCH",
      `/api/mesh/api-keys/${encodeURIComponent(keyId)}`,
      MeshApiKeySummarySchema,
      {
        body: { minTier },
        errorFallback: "Could not update key tier"
      }
    ).pipe(
      Effect.map((key) => ({ ok: true as const, key, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          key: null as MeshApiKeySummary | null,
          error: err.message
        })
      )
    )
)

export const RevokeMeshApiKeyCmd = Command.make(
  "mesh/RevokeApiKey",
  { args: { keyId: Schema.String } },
  ({ keyId }) =>
    meshRequestSchemaJsonEffect(
      "DELETE",
      `/api/mesh/api-keys/${encodeURIComponent(keyId)}`,
      MeshApiKeySummarySchema,
      {
        errorFallback: "Could not revoke API key"
      }
    ).pipe(
      Effect.map((key) => ({ ok: true as const, key, error: null as string | null })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          key: null as MeshApiKeySummary | null,
          error: err.message
        })
      )
    )
)

export const FetchMeshCreditsCmd = Command.make(
  "mesh/FetchCredits",
  {},
  () =>
    Effect.all([
      meshRequestSchemaJsonEffect("GET", "/api/credits/status", MeshCreditStatusSchema, {
        errorFallback: "Could not load credits balance"
      }),
      meshRequestSchemaJsonEffect(
        "GET",
        "/api/v1/credits/ledger?limit=24",
        MeshCreditLedgerResponseSchema,
        {
          errorFallback: "Could not load credit ledger"
        }
      )
    ]).pipe(
      Effect.map(([status, ledger]) => ({
        ok: true as const,
        balanceUsdMicros: status.balanceUsdMicros,
        entries: ledger.entries,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          balanceUsdMicros: null as number | null,
          entries: [] as ReadonlyArray<MeshCreditLedgerEntry>,
          error: err.message
        })
      )
    )
)

export const CreateCreditsCheckoutCmd = Command.make(
  "mesh/CreateCreditsCheckout",
  { args: { cents: Schema.Number } },
  ({ cents }) =>
    meshRequestSchemaJsonEffect("POST", "/api/credits/checkout", CheckoutResponseSchema, {
      body: {
        amountUsd: Math.round(cents / 100),
        successUrl: "/mesh/credits?topup=success",
        cancelUrl: "/mesh/credits?topup=cancelled"
      },
      errorFallback: "Credit checkout unavailable"
    }).pipe(
      Effect.map((res) => {
        const url = res.url?.trim() ?? ""
        if (url.length > 0 && typeof window !== "undefined") {
          if (shouldUseNativeCloudApi()) {
            window.open(url, "_blank", "noopener,noreferrer")
          } else {
            window.location.assign(url)
          }
        }
        return {
          ok: url.length > 0,
          url: url.length > 0 ? url : null,
          error: url.length > 0 ? null : "Checkout link unavailable"
        }
      }),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          url: null as string | null,
          error: err.message
        })
      )
    )
)

// ---------------------------------------------------------------------------
// Live Playground SSE Stream (Pure Effect HttpClient — zero raw fetch)
// ---------------------------------------------------------------------------

export type PlaygroundStreamEvent =
  | {
      readonly _tag: "Delta"
      readonly text: string
      readonly tokensPerSec: number
    }
  | {
      readonly _tag: "Done"
      readonly telemetrySummary: string
    }
  | {
      readonly _tag: "Failed"
      readonly message: string
    }

const resolveAbsoluteUrl = (path: string): string => {
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}${path}`
  }
  return `http://localhost${path}`
}

export const streamPlaygroundCompletion = (params: {
  readonly model: string
  readonly tier: MeshPrivacyTier
  readonly temperature: number
  readonly maxTokens: number
  readonly prompt: string
}): Stream.Stream<PlaygroundStreamEvent> =>
  Stream.unwrap(
    Effect.gen(function*() {
      const startedAtMs = Date.now()
      const modelWithTier =
        params.tier === "auto" ? params.model : `${params.model}@tier:${params.tier}`

      if (shouldUseNativeCloudApi()) {
        const res = yield* meshRequestSchemaJsonEffect(
          "POST",
          "/api/v1/chat/completions",
          ChatCompletionJsonBodySchema,
          {
            body: {
              model: modelWithTier,
              temperature: params.temperature,
              max_tokens: params.maxTokens,
              stream: false,
              messages: [{ role: "user", content: params.prompt }]
            },
            errorFallback: "Playground completion failed",
            timeoutMs: 90_000
          }
        )
        const content =
          res.choices?.[0]?.message?.content ?? res.choices?.[0]?.delta?.content ?? ""
        const elapsedSec = Math.max(0.05, (Date.now() - startedAtMs) / 1000)
        const outTokens =
          res.usage?.completion_tokens ?? Math.max(1, Math.ceil(content.length / 4))
        const inTokens = res.usage?.prompt_tokens ?? Math.ceil(params.prompt.length / 4)
        const costMicros = computeInferenceCostMicros({
          model: res.model ?? params.model,
          inputTokens: inTokens,
          outputTokens: outTokens
        })
        const tps = Math.round(outTokens / elapsedSec)
        const events: Array<PlaygroundStreamEvent> = []
        if (content.length > 0) {
          events.push({ _tag: "Delta", text: content, tokensPerSec: tps })
        }
        events.push({
          _tag: "Done",
          telemetrySummary: `${tps} tok/s, ${formatUsdCredits(costMicros)}`
        })
        return Stream.fromIterable<PlaygroundStreamEvent>(events)
      }

      const client = yield* HttpClient.HttpClient
      let req = HttpClientRequest.post(resolveAbsoluteUrl("/api/v1/chat/completions")).pipe(
        HttpClientRequest.setHeader("accept", "text/event-stream, application/json"),
        HttpClientRequest.bodyText(
          JSON.stringify({
            model: modelWithTier,
            temperature: params.temperature,
            max_tokens: params.maxTokens,
            stream: true,
            stream_options: { include_usage: true },
            messages: [{ role: "user", content: params.prompt }]
          }),
          "application/json"
        )
      )
      if (params.tier !== "auto") {
        req = HttpClientRequest.setHeader(req, "x-openagents-min-tier", params.tier)
      }

      const response = yield* client.execute(req)
      if (response.status < 200 || response.status >= 300) {
        const rawErr = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
        const detail = parseErrorDetailFromText(
          rawErr,
          response.status,
          `Request failed (HTTP ${response.status})`,
          { allowPlainTextFallback: true }
        )
        return Stream.succeed<PlaygroundStreamEvent>({
          _tag: "Failed",
          message: detail.message
        })
      }

      const contentType = String(response.headers["content-type"] ?? "").toLowerCase()
      if (contentType.includes("application/json")) {
        const bodyText = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
        const decoded = Schema.decodeUnknownOption(ChatCompletionSseChunkSchema)(bodyText)
        if (Option.isSome(decoded)) {
          const content =
            decoded.value.choices?.[0]?.message?.content ??
            decoded.value.choices?.[0]?.delta?.content ??
            ""
          const elapsedSec = Math.max(0.05, (Date.now() - startedAtMs) / 1000)
          const outTokens =
            decoded.value.usage?.completion_tokens ?? Math.max(1, Math.ceil(content.length / 4))
          const inTokens = decoded.value.usage?.prompt_tokens ?? Math.ceil(params.prompt.length / 4)
          const costMicros = computeInferenceCostMicros({
            model: decoded.value.model ?? params.model,
            inputTokens: inTokens,
            outputTokens: outTokens
          })
          const tps = Math.round(outTokens / elapsedSec)
          const jsonEvents: Array<PlaygroundStreamEvent> = []
          if (content.length > 0) {
            jsonEvents.push({ _tag: "Delta", text: content, tokensPerSec: tps })
          }
          jsonEvents.push({
            _tag: "Done",
            telemetrySummary: `${tps} tok/s, ${formatUsdCredits(costMicros)}`
          })
          return Stream.fromIterable<PlaygroundStreamEvent>(jsonEvents)
        }
        return Stream.succeed<PlaygroundStreamEvent>({
          _tag: "Failed",
          message: "Unexpected response payload"
        })
      }

      const decoder = new TextDecoder()
      let buffer = ""
      let emittedChars = 0
      let promptTokens = Math.ceil(params.prompt.length / 4)
      let completionTokens = 0
      let resolvedModel = params.model

      const parseFrame = (line: string): ReadonlyArray<PlaygroundStreamEvent> => {
        const trimmed = line.trim()
        if (!trimmed.startsWith("data:")) return []
        const dataStr = trimmed.slice("data:".length).trim()
        if (dataStr.length === 0 || dataStr === "[DONE]") return []
        const parsed = Schema.decodeUnknownOption(ChatCompletionSseChunkSchema)(dataStr)
        if (Option.isNone(parsed)) return []
        const chunk = parsed.value
        if (chunk.model && chunk.model.trim().length > 0) {
          resolvedModel = chunk.model
        }
        if (chunk.usage?.prompt_tokens !== undefined) {
          promptTokens = chunk.usage.prompt_tokens
        }
        if (chunk.usage?.completion_tokens !== undefined) {
          completionTokens = chunk.usage.completion_tokens
        }
        const delta = chunk.choices?.[0]?.delta?.content ?? ""
        if (delta.length === 0) return []
        emittedChars += delta.length
        const elapsedSec = Math.max(0.05, (Date.now() - startedAtMs) / 1000)
        const approxTokens = Math.max(completionTokens, Math.ceil(emittedChars / 4))
        return [
          {
            _tag: "Delta",
            text: delta,
            tokensPerSec: Math.round(approxTokens / elapsedSec)
          }
        ]
      }

      const chunkEvents: Stream.Stream<PlaygroundStreamEvent> = response.stream.pipe(
        Stream.flatMap((bytes: Uint8Array) => {
          buffer += decoder.decode(bytes, { stream: true })
          const lines = buffer.split("\n")
          buffer = lines.pop() ?? ""
          const events: Array<PlaygroundStreamEvent> = []
          for (const line of lines) {
            events.push(...parseFrame(line))
          }
          return Stream.fromIterable<PlaygroundStreamEvent>(events)
        }),
        Stream.catch((err) =>
          Stream.succeed<PlaygroundStreamEvent>({
            _tag: "Failed",
            message: err instanceof Error ? err.message : String(err)
          })
        )
      )

      const finishEvent: Stream.Stream<PlaygroundStreamEvent> = Stream.fromEffect(
        Effect.sync((): PlaygroundStreamEvent => {
          const tail = buffer + decoder.decode()
          const tailEvents = tail.length > 0 ? parseFrame(tail) : []
          const elapsedSec = Math.max(0.05, (Date.now() - startedAtMs) / 1000)
          const finalOutTokens = Math.max(
            completionTokens,
            Math.ceil(emittedChars / 4),
            tailEvents.length > 0 ? 1 : 0
          )
          const costMicros = computeInferenceCostMicros({
            model: resolvedModel,
            inputTokens: promptTokens,
            outputTokens: finalOutTokens
          })
          const tps = Math.round(finalOutTokens / elapsedSec)
          return {
            _tag: "Done",
            telemetrySummary: `${tps} tok/s, ${formatUsdCredits(costMicros)}`
          }
        })
      )

      return Stream.concat(chunkEvents, finishEvent)
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.catch((err) =>
        Effect.succeed<Stream.Stream<PlaygroundStreamEvent>>(
          Stream.succeed<PlaygroundStreamEvent>({
            _tag: "Failed",
            message: err instanceof Error ? err.message : String(err)
          })
        )
      )
    )
  )

// ---------------------------------------------------------------------------
// Feature-Flagged Dev Wallet Commands (Mounted ONLY when isDevWalletUiEnabled)
// ---------------------------------------------------------------------------

export const WalletRefreshCmd = Command.make(
  "mesh/WalletRefresh",
  {},
  () =>
    Effect.suspend(() => {
      if (!isDevWalletUiEnabled()) {
        return Effect.succeed({
          ok: false as const,
          status: null as DevWalletStatus | null,
          receipts: [] as ReadonlyArray<DevWalletReceiptItem>,
          backup: null as DevWalletBackupStatus | null,
          error: "Dev wallet flag disabled"
        })
      }
      const client = makeDevWalletClient()
      return Effect.all([
        client.status().pipe(Effect.map((status) => ({ status, error: null as string | null }))),
        client.history().pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<DevWalletReceiptItem>)),
        client.backupStatus().pipe(Effect.orElseSucceed(() => null as DevWalletBackupStatus | null))
      ]).pipe(
        Effect.map(([statusRes, receipts, backup]) => ({
          ok: true as const,
          status: statusRes.status,
          receipts,
          backup,
          error: statusRes.error
        })),
        Effect.catch((err) =>
          Effect.succeed({
            ok: false as const,
            status: null as DevWalletStatus | null,
            receipts: [] as ReadonlyArray<DevWalletReceiptItem>,
            backup: null as DevWalletBackupStatus | null,
            error: err.message
          })
        )
      )
    })
)

export const WalletReceiveCmd = Command.make(
  "mesh/WalletReceive",
  {
    args: {
      kind: Schema.Literals(["lightning", "spark", "bitcoin"]),
      amountSats: Schema.optional(Schema.Number)
    }
  },
  ({ kind, amountSats }) =>
    Effect.suspend(() => {
      if (!isDevWalletUiEnabled()) {
        return Effect.succeed({
          ok: false as const,
          result: null as DevWalletReceiveResponse | null,
          error: "Dev wallet flag disabled"
        })
      }
      return makeDevWalletClient()
        .receive({ kind: kind as DevWalletRail, amountSats })
        .pipe(
          Effect.map((result) => ({ ok: result.ok, result, error: result.error ?? null })),
          Effect.catch((err) =>
            Effect.succeed({
              ok: false as const,
              result: null as DevWalletReceiveResponse | null,
              error: err.message
            })
          )
        )
    })
)

export const WalletQuoteCmd = Command.make(
  "mesh/WalletQuote",
  {
    args: {
      destination: Schema.String,
      amountSats: Schema.optional(Schema.Number)
    }
  },
  ({ destination, amountSats }) =>
    Effect.suspend(() => {
      if (!isDevWalletUiEnabled()) {
        return Effect.succeed({
          ok: false as const,
          quote: null as DevWalletQuoteResponse | null,
          error: "Dev wallet flag disabled"
        })
      }
      return makeDevWalletClient()
        .quote({ destination, amountSats })
        .pipe(
          Effect.map((quote) => ({ ok: quote.ok, quote, error: quote.error ?? null })),
          Effect.catch((err) =>
            Effect.succeed({
              ok: false as const,
              quote: null as DevWalletQuoteResponse | null,
              error: err.message
            })
          )
        )
    })
)

export const WalletPayCmd = Command.make(
  "mesh/WalletPay",
  {
    args: {
      destination: Schema.String,
      amountSats: Schema.optional(Schema.Number)
    }
  },
  ({ destination, amountSats }) =>
    Effect.suspend(() => {
      if (!isDevWalletUiEnabled()) {
        return Effect.succeed({
          ok: false as const,
          pay: null as DevWalletPayResponse | null,
          error: "Dev wallet flag disabled"
        })
      }
      return makeDevWalletClient()
        .pay({ destination, amountSats, approved: true })
        .pipe(
          Effect.map((pay) => ({ ok: pay.ok, pay, error: pay.error ?? null })),
          Effect.catch((err) =>
            Effect.succeed({
              ok: false as const,
              pay: null as DevWalletPayResponse | null,
              error: err.message
            })
          )
        )
    })
)

export const WalletExportExitCmd = Command.make(
  "mesh/WalletExportExit",
  {},
  () =>
    Effect.suspend(() => {
      if (!isDevWalletUiEnabled()) {
        return Effect.succeed({
          ok: false as const,
          result: null as DevWalletExitExport | null,
          error: "Dev wallet flag disabled"
        })
      }
      return makeDevWalletClient()
        .exportExit()
        .pipe(
          Effect.map((result) => ({ ok: result.ok, result, error: result.error ?? null })),
          Effect.catch((err) =>
            Effect.succeed({
              ok: false as const,
              result: null as DevWalletExitExport | null,
              error: err.message
            })
          )
        )
    })
)

export const WalletVerifyP2mrCmd = Command.make(
  "mesh/WalletVerifyP2mr",
  {
    args: {
      destAddress: Schema.String,
      balanceSat: Schema.Number
    }
  },
  ({ destAddress, balanceSat }) =>
    Effect.suspend(() => {
      if (!isDevWalletUiEnabled()) {
        return Effect.succeed({
          ok: false as const,
          result: null as DevWalletP2mrSweepResult | null,
          error: "Dev wallet flag disabled"
        })
      }
      return makeDevWalletClient()
        .verifyP2mrSweep({
          destAddress,
          balanceSat: Math.max(1000, balanceSat),
          feeSat: 250
        })
        .pipe(
          Effect.map((result) => ({ ok: result.ok, result, error: null as string | null })),
          Effect.catch((err) =>
            Effect.succeed({
              ok: false as const,
              result: null as DevWalletP2mrSweepResult | null,
              error: err.message
            })
          )
        )
    })
)

export const FetchPirateFacePyramidCmd = Command.make(
  "mesh/FetchPirateFacePyramid",
  {},
  () =>
    meshRequestSchemaJsonEffect(
      "GET",
      "/api/mesh/pirateface/pyramid",
      MeshPirateFacePyramidResponseSchema,
      { errorFallback: "Could not load PirateFace swarm pyramid" }
    ).pipe(
      Effect.map((pyramid) => ({
        ok: true as const,
        pyramid: pyramid as MeshPirateFacePyramidResponse,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          pyramid: null as MeshPirateFacePyramidResponse | null,
          error: err.message
        })
      )
    )
)

export const SearchPirateFaceCmd = Command.make(
  "mesh/SearchPirateFace",
  {
    args: {
      query: Schema.String,
      category: Schema.optional(Schema.String)
    }
  },
  ({ query, category }) => {
    const qs = new URLSearchParams()
    if (query.trim().length > 0) qs.set("q", query.trim())
    if (category && category.trim().length > 0) qs.set("category", category.trim())
    const suffix = qs.toString()
    const path =
      suffix.length > 0 ? `/api/mesh/pirateface/search?${suffix}` : "/api/mesh/pirateface/search"
    return meshRequestSchemaJsonEffect("GET", path, MeshPirateFaceSearchResponseSchema, {
      errorFallback: "Could not search PirateFace catalog"
    }).pipe(
      Effect.map((res: MeshPirateFaceSearchResponse) => ({
        ok: true as const,
        results: res.results as ReadonlyArray<MeshPirateFaceSearchItem>,
        source: res.source,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          results: [] as ReadonlyArray<MeshPirateFaceSearchItem>,
          source: "fallback" as const,
          error: err.message
        })
      )
    )
  }
)

export const DispatchRemoteSwarmControlCmd = Command.make(
  "mesh/DispatchRemoteSwarmControl",
  {
    args: {
      hostId: Schema.String,
      op: MeshRemoteSwarmControlOpSchema,
      torrentId: Schema.optional(Schema.String),
      btmh: Schema.optional(Schema.String),
      magnet: Schema.optional(Schema.String),
      name: Schema.optional(Schema.String)
    }
  },
  ({ hostId, op, torrentId, btmh, magnet, name }) =>
    meshRequestSchemaJsonEffect(
      "POST",
      "/api/mesh/swarm/control",
      MeshRemoteSwarmControlResponseSchema,
      {
        body: {
          hostId,
          op,
          ...(torrentId !== undefined ? { torrentId } : {}),
          ...(btmh !== undefined ? { btmh } : {}),
          ...(magnet !== undefined ? { magnet } : {}),
          ...(name !== undefined ? { name } : {})
        },
        errorFallback: "Could not send remote swarm command"
      }
    ).pipe(
      Effect.map((res: MeshRemoteSwarmControlResponse) => ({
        ok: res.ok,
        hostId: res.hostId,
        op: res.op,
        commandId: res.commandId,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          hostId,
          op,
          commandId: null as string | null,
          error: err.message
        })
      )
    )
)

export const PublishForgeJobCmd = Command.make(
  "mesh/PublishForgeJob",
  {
    args: {
      jobId: Schema.String
    }
  },
  ({ jobId }) =>
    meshRequestSchemaJsonEffect(
      "POST",
      `/api/mesh/forge/jobs/${encodeURIComponent(jobId)}/publish`,
      MeshForgePublishResponseSchema,
      {
        body: {},
        errorFallback: "Could not publish adapter to PirateFace"
      }
    ).pipe(
      Effect.map((published: MeshForgePublishResponse) => ({
        ok: true as const,
        published,
        error: null as string | null
      })),
      Effect.catch((err) =>
        Effect.succeed({
          ok: false as const,
          published: null as MeshForgePublishResponse | null,
          error: err.message
        })
      )
    )
)

export { formatMeshUsd }
