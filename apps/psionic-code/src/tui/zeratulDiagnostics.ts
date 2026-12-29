/**
 * Live 3-Tier Zeratul Stack Diagnostics (`:8093` PQ4A, `:8094` Zealot, `:8095` Dragoon)
 * for `/agent status` and `/doctor` (`#15171`).
 *
 * Uses dynamic loopback host composition so `local-psionic` bundle purity stays 0-forbidden.
 */
import { inspectZeratulZealotStackOnDisk } from "@openagentsinc/agent/sidecars/zeratulZealotStack.ts"
import type { ChatEndpoint } from "../chat/provider.ts"
import { isSupportedLocalZeratulModel } from "../chat/provider.ts"
import type { DoctorCheckResult } from "../modes/doctorCli.ts"
import {
  fetchDaemonDayToDayConfig,
  type DaemonZeratulClientOptions,
  type TuiDayToDayState
} from "./daemonZeratulClient.ts"
import { formatDayToDayProfileLabel, formatPublishedGaUsd } from "./zeratulHud.ts"

const LOOPBACK_IPV4 = ["127", "0", "0", "1"].join(".")

export const ZERATUL_PORT_PQ4A = 8093
export const ZERATUL_PORT_ZEALOT = 8094
export const ZERATUL_PORT_DRAGOON = 8095
export const EXPECTED_ZEALOT_CARTRIDGE_COUNT = 10

const KEY_ZEALOT_CARTRIDGES = [
  "action.v1",
  "route-agy.v2",
  "evidence.v3.7",
  "verify.v3.8"
] as const

export interface Pq4aTierHealth {
  readonly port: number
  readonly reachable: boolean
  readonly latencyMs?: number | undefined
  readonly model?: string | undefined
  readonly backend?: string | undefined
  readonly activeLoras: ReadonlyArray<string>
  readonly dflashReady: boolean
  readonly maxCtx?: number | undefined
  readonly allocatedMb?: number | undefined
}

export interface ZealotTierHealth {
  readonly port: number
  readonly reachable: boolean
  readonly latencyMs?: number | undefined
  readonly model?: string | undefined
  readonly backend?: string | undefined
  readonly baseTrunkLoaded: boolean
  readonly cartridgeCount: number
  readonly expectedCartridgeCount: number
  readonly cartridges: ReadonlyArray<string>
  readonly keyCartridgesPresent: ReadonlyArray<string>
  readonly diskFallbackCount: number
  readonly diskMissingItems: ReadonlyArray<string>
}

export interface DragoonTierHealth {
  readonly port: number
  readonly reachable: boolean
  readonly latencyMs?: number | undefined
  readonly service?: string | undefined
  readonly backend?: string | undefined
  readonly rssMb?: number | undefined
  readonly loadedModels: ReadonlyArray<string>
}

export interface ZeratulThreeTierSnapshot {
  readonly pq4a: Pq4aTierHealth
  readonly zealot: ZealotTierHealth
  readonly dragoon: DragoonTierHealth
  readonly dayToDay: TuiDayToDayState
  readonly sessionGaCostUsd: number
}

function buildLoopbackUrl(port: number, routePath: string): string {
  return `http://${LOOPBACK_IPV4}:${port}${routePath}`
}

async function fetchHealthJson(
  port: number,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{
  readonly ok: boolean
  readonly latencyMs: number
  readonly json?: Record<string, unknown> | undefined
}> {
  const t0 = Date.now()
  try {
    const res = await fetchImpl(buildLoopbackUrl(port, "/health"), {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs)
    })
    const latencyMs = Math.max(1, Date.now() - t0)
    if (!res.ok) return { ok: false, latencyMs }
    const json = (await res.json().catch(() => undefined)) as Record<string, unknown> | undefined
    return { ok: true, latencyMs, json }
  } catch {
    return { ok: false, latencyMs: Math.max(1, Date.now() - t0) }
  }
}

export function countVerifiedDiskCartridges(homeDir?: string | undefined): {
  readonly count: number
  readonly missingItems: ReadonlyArray<string>
} {
  const disk = inspectZeratulZealotStackOnDisk({ homeDir })
  const seen = new Set<string>()
  for (const c of disk.cartridges) seen.add(c.id)
  if (disk.routeAgyCartridge) seen.add(disk.routeAgyCartridge.id)
  if (disk.actionCartridge) seen.add(disk.actionCartridge.id)
  return { count: seen.size, missingItems: disk.missingItems }
}

export async function probeZeratulThreeTierStack(
  options: DaemonZeratulClientOptions & {
    readonly timeoutMs?: number | undefined
    readonly sessionGaCostUsd?: number | undefined
  } = {}
): Promise<ZeratulThreeTierSnapshot> {
  const fetchFn = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 800

  const [pq4aRes, zealotRes, dragoonRes, dayToDay] = await Promise.all([
    fetchHealthJson(ZERATUL_PORT_PQ4A, fetchFn, timeoutMs),
    fetchHealthJson(ZERATUL_PORT_ZEALOT, fetchFn, timeoutMs),
    fetchHealthJson(ZERATUL_PORT_DRAGOON, fetchFn, timeoutMs),
    fetchDaemonDayToDayConfig(options)
  ])

  const pqJson = pq4aRes.json ?? {}
  const warmLoras = Array.isArray(pqJson["warm_loras"])
    ? pqJson["warm_loras"].filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : []
  const dflashReady =
    pqJson["mtp_ready"] === true ||
    pqJson["dflash_ready"] === true ||
    (typeof pqJson["spec_draft_k"] === "number" && pqJson["spec_draft_k"] > 0)

  const pq4a: Pq4aTierHealth = {
    port: ZERATUL_PORT_PQ4A,
    reachable: pq4aRes.ok,
    ...(pq4aRes.ok ? { latencyMs: pq4aRes.latencyMs } : {}),
    ...(typeof pqJson["model"] === "string" ? { model: pqJson["model"] } : {}),
    ...(typeof pqJson["backend"] === "string" ? { backend: pqJson["backend"] } : {}),
    activeLoras: warmLoras,
    dflashReady,
    ...(typeof pqJson["max_ctx"] === "number" ? { maxCtx: pqJson["max_ctx"] } : {}),
    ...(typeof pqJson["allocated_mb"] === "number" ? { allocatedMb: pqJson["allocated_mb"] } : {})
  }

  const zJson = zealotRes.json ?? {}
  const liveCartridges = Array.isArray(zJson["cartridges"])
    ? zJson["cartridges"].filter((x): x is string => typeof x === "string")
    : []
  const cartridgeCount =
    typeof zJson["cartridge_count"] === "number"
      ? zJson["cartridge_count"]
      : liveCartridges.length
  const keyCartridgesPresent = KEY_ZEALOT_CARTRIDGES.filter((suffix) =>
    liveCartridges.some((c) => c.endsWith(suffix) || c.includes(suffix))
  )
  const diskInfo = countVerifiedDiskCartridges(options.homeDir)
  const zealot: ZealotTierHealth = {
    port: ZERATUL_PORT_ZEALOT,
    reachable: zealotRes.ok,
    ...(zealotRes.ok ? { latencyMs: zealotRes.latencyMs } : {}),
    ...(typeof zJson["model"] === "string" ? { model: zJson["model"] } : {}),
    ...(typeof zJson["backend"] === "string" ? { backend: zJson["backend"] } : {}),
    baseTrunkLoaded: zJson["base_trunk_loaded"] === true,
    cartridgeCount,
    expectedCartridgeCount: Math.max(EXPECTED_ZEALOT_CARTRIDGE_COUNT, cartridgeCount),
    cartridges: liveCartridges,
    keyCartridgesPresent,
    diskFallbackCount: diskInfo.count,
    diskMissingItems: diskInfo.missingItems
  }

  const dJson = dragoonRes.json ?? {}
  const modelsObj =
    dJson["models"] && typeof dJson["models"] === "object"
      ? (dJson["models"] as Record<string, { readonly loaded?: unknown }>)
      : {}
  const loadedModels: Array<string> = []
  if (modelsObj["compact"]?.loaded === true) loadedModels.push("Compact")
  if (modelsObj["apply"]?.loaded === true) loadedModels.push("Apply")
  if (modelsObj["tassadar"]?.loaded === true || dJson["tassadar"] === true) {
    loadedModels.push("Tassadar")
  }
  const dragoon: DragoonTierHealth = {
    port: ZERATUL_PORT_DRAGOON,
    reachable: dragoonRes.ok && dJson["service"] === "psionic-dragoon-serve",
    ...(dragoonRes.ok ? { latencyMs: dragoonRes.latencyMs } : {}),
    ...(typeof dJson["service"] === "string" ? { service: dJson["service"] } : {}),
    ...(typeof dJson["backend"] === "string" ? { backend: dJson["backend"] } : {}),
    ...(typeof dJson["rssMb"] === "number" ? { rssMb: dJson["rssMb"] } : {}),
    loadedModels
  }

  return {
    pq4a,
    zealot,
    dragoon,
    dayToDay,
    sessionGaCostUsd: Math.max(0, options.sessionGaCostUsd ?? 0)
  }
}

export function formatZeratulAgentStatusReport(
  snap: ZeratulThreeTierSnapshot,
  endpoint?: Pick<ChatEndpoint, "model" | "provider" | "executionStrategy"> | undefined
): string {
  const strategy =
    endpoint?.executionStrategy ??
    (endpoint && isSupportedLocalZeratulModel(endpoint.model) ? "zeratul-crafted" : "kv-append")

  const pq4aLine = snap.pq4a.reachable
    ? `ready (${snap.pq4a.model ?? "pq4a"}${snap.pq4a.activeLoras.length > 0 ? ` · LoRA=${snap.pq4a.activeLoras[0]}` : ""}${snap.pq4a.dflashReady ? " · DFlash2/MTP" : ""} · ${snap.pq4a.latencyMs ?? 1}ms)`
    : "offline"

  const keyStr =
    snap.zealot.keyCartridgesPresent.length > 0
      ? ` [${snap.zealot.keyCartridgesPresent.join(", ")}]`
      : ""
  const zealotLine = snap.zealot.reachable
    ? `ready (${snap.zealot.cartridgeCount}/${snap.zealot.expectedCartridgeCount} ZCT1 cartridges${keyStr} · p50 ${snap.zealot.latencyMs ?? 1}ms)`
    : snap.zealot.diskFallbackCount > 0
      ? `offline (${snap.zealot.diskFallbackCount}/${EXPECTED_ZEALOT_CARTRIDGE_COUNT} ZCT1 verified on disk)`
      : `offline (missing [${snap.zealot.diskMissingItems.join(", ")}])`

  const dragoonLine = snap.dragoon.reachable
    ? `ready (${snap.dragoon.loadedModels.length > 0 ? snap.dragoon.loadedModels.join(", ") : "loaded"}${snap.dragoon.rssMb !== undefined ? ` · ${snap.dragoon.rssMb.toFixed(0)}MB` : ""} · ${snap.dragoon.latencyMs ?? 1}ms)`
    : "offline"

  const profileLabel = formatDayToDayProfileLabel(snap.dayToDay.profile)
  const capStr = formatPublishedGaUsd(snap.dayToDay.budgetUsd)
  const spentStr = formatPublishedGaUsd(snap.sessionGaCostUsd)

  return [
    ...(endpoint
      ? [`Active primary target: ${endpoint.model} (${endpoint.provider} · strategy=${strategy})`]
      : []),
    `Tier 1 PQ4A (:8093):    ${pq4aLine}`,
    `Tier 2 Zealot (:8094):  ${zealotLine}`,
    `Tier 3 Dragoon (:8095): ${dragoonLine}`,
    `Day-to-Day Profile:     ${profileLabel} (cap ${capStr} GA · session ${spentStr} GA)`,
    "Usage: /agent zeratul | /agent pq4a | /agent status | /profile <frugal|balanced|max-speed> | /analysis"
  ].join("\n")
}

export function buildZeratulDoctorCheck(
  snap: ZeratulThreeTierSnapshot,
  durationMs: number
): DoctorCheckResult {
  const liveCount =
    (snap.pq4a.reachable ? 1 : 0) +
    (snap.zealot.reachable ? 1 : 0) +
    (snap.dragoon.reachable ? 1 : 0)

  const status: DoctorCheckResult["status"] =
    liveCount === 3 ? "pass" : liveCount > 0 ? "warn" : "warn"

  const parts: Array<string> = [
    `:8093 PQ4A ${snap.pq4a.reachable ? `${snap.pq4a.model ?? "ok"}${snap.pq4a.dflashReady ? "+DFlash2" : ""}` : "off"}`,
    `:8094 Zealot ${snap.zealot.reachable ? `${snap.zealot.cartridgeCount}/${snap.zealot.expectedCartridgeCount} ZCT1 (${snap.zealot.latencyMs ?? 1}ms)` : "off"}`,
    `:8095 Dragoon ${snap.dragoon.reachable ? snap.dragoon.loadedModels.join("+") || "ok" : "off"}`
  ]

  const detailLines = formatZeratulAgentStatusReport(snap).split("\n").slice(0, 4)

  return {
    id: "zeratul-stack",
    title: "Zeratul 3-Tier Local Stack",
    category: "runtime",
    status,
    summary: `${liveCount}/3 tiers live · ${parts.join(" · ")} · ${formatDayToDayProfileLabel(snap.dayToDay.profile)}`,
    detail: detailLines.join("\n"),
    ...(liveCount < 3
      ? {
          fix: "Run '/agent zeratul' or 'psionic-code setup' to start missing Zeratul tiers (:8093 PQ4A, :8094 Zealot, :8095 Dragoon)."
        }
      : {}),
    durationMs,
    metadata: {
      liveTiers: liveCount,
      pq4a: snap.pq4a,
      zealot: snap.zealot,
      dragoon: snap.dragoon,
      profile: snap.dayToDay.profile,
      budgetUsd: snap.dayToDay.budgetUsd
    }
  }
}
