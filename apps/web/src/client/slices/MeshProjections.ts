import { Schema } from "effect"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import type {
  MeshApiKeySummary,
  MeshEarnStatus,
  MeshForgeJob,
  MeshForgeJobMode,
  MeshOverview,
  MeshTopology,
  MeshWorkloadClass
} from "@openagentsinc/shared/mesh.ts"
import {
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
  type MeshSwarmModelItem
} from "@openagentsinc/ui/desktop-kit"
import type { SplineGraphEdge, SplineGraphNode } from "@openagentsinc/ui"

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
      ringState: node.role === "hub" ? "person" : node.online ? "semantic" : "idle",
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
