/**
 * Wave 3 (`TC-06`, `#14959`) — Persisted `psionic-defaults` (`NIP-CAP` `30180`) Catalog Ledger.
 *
 * Stores multi-trainer Gym-promoted `NIP-CAP` (`30180`) capability claims under
 * `<pluginsRootDir>/promoted-defaults.json` (`0o600`) so `defaultCatalog.ts` (`listDefaultFirstPartyCatalog`,
 * `resolveDefaultFirstPartyPluginDir`, `installDefaultFirstPartyPlugin`) resolves promoted plugins
 * alongside bundled first-party defaults (`0` circular imports, `0` unregistered `*.vN` literals).
 */
import fs from "node:fs"
import path from "node:path"
import {
  PSIONIC_DEFAULTS_POLICY_SLUG,
  encodeNipCapClaimV1Jcs,
  isNonZeroLowerHex64,
  isValidPluginId,
  validateNipCapClaimV1,
  type NipCapClaimV1,
  type PluginManifestV2,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import { computeDirectoryReleaseDigest } from "./blobStore.ts"
import {
  loadPluginManifestFile,
  normalizePluginManifestToSnapshot,
  resolvePluginManifestPath
} from "./manifest.ts"
import { resolvePluginsRootDir, type QuarantineOptions } from "./quarantine.ts"

export interface PersistedPromotedDefaultRecord {
  readonly policySlug: typeof PSIONIC_DEFAULTS_POLICY_SLUG
  readonly pluginId: string
  readonly version: string
  readonly releaseDigest: string
  readonly sourceDir: string
  readonly nipCapCoord: string
  readonly nipExtCoord: string
  readonly claim: NipCapClaimV1
  readonly claimJcs: string
  readonly verifiedTrainerPubkeys: ReadonlyArray<string>
  readonly validatingSecondSuiteEventIds: ReadonlyArray<string>
  readonly toolNames: ReadonlyArray<string>
  readonly promotedAtSec: number
}

interface PromotedDefaultsFileData {
  readonly formatVersion: 1
  readonly updatedAtSec: number
  readonly entries: Readonly<Record<string, PersistedPromotedDefaultRecord>>
}

export interface HydratedPromotedCatalogItem {
  readonly catalogSlug: "psionic-defaults"
  readonly pluginId: string
  readonly sourceDir: string
  readonly manifest: PluginManifestV2
  readonly releaseDigest: string
  readonly snapshot: ResolvedPluginSnapshot
  readonly toolNames: ReadonlyArray<string>
  readonly promotedRecord: PersistedPromotedDefaultRecord
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function resolvePromotedDefaultsFilePath(options: QuarantineOptions = {}): string {
  return path.join(resolvePluginsRootDir(options), "promoted-defaults.json")
}

export function loadPromotedDefaultsRecords(
  options: QuarantineOptions = {}
): ReadonlyArray<PersistedPromotedDefaultRecord> {
  const filePath = resolvePromotedDefaultsFilePath(options)
  if (!fs.existsSync(filePath)) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
    if (
      !isPlainRecord(parsed) ||
      parsed["formatVersion"] !== 1 ||
      !isPlainRecord(parsed["entries"])
    ) {
      return []
    }
    const out: Array<PersistedPromotedDefaultRecord> = []
    for (const raw of Object.values(parsed["entries"])) {
      if (!isPlainRecord(raw)) continue
      const pluginId =
        typeof raw["pluginId"] === "string" ? raw["pluginId"].trim().toLowerCase() : ""
      const releaseDigest =
        typeof raw["releaseDigest"] === "string" ? raw["releaseDigest"].trim().toLowerCase() : ""
      const sourceDir = typeof raw["sourceDir"] === "string" ? raw["sourceDir"] : ""
      if (!isValidPluginId(pluginId) || !isNonZeroLowerHex64(releaseDigest) || !sourceDir) {
        continue
      }
      const claim = validateNipCapClaimV1(raw["claim"])
      const claimJcs = encodeNipCapClaimV1Jcs(claim)
      out.push({
        policySlug: PSIONIC_DEFAULTS_POLICY_SLUG,
        pluginId,
        version: typeof raw["version"] === "string" ? raw["version"] : "1.0.0",
        releaseDigest,
        sourceDir,
        nipCapCoord:
          typeof raw["nipCapCoord"] === "string"
            ? raw["nipCapCoord"]
            : `30180:${claim.pubkey}:${claim.dTag}`,
        nipExtCoord:
          typeof raw["nipExtCoord"] === "string"
            ? raw["nipExtCoord"]
            : `3184:${claim.pubkey}:${claim.dTag}`,
        claim,
        claimJcs,
        verifiedTrainerPubkeys: Array.isArray(raw["verifiedTrainerPubkeys"])
          ? raw["verifiedTrainerPubkeys"].filter((x): x is string => typeof x === "string")
          : [],
        validatingSecondSuiteEventIds: Array.isArray(raw["validatingSecondSuiteEventIds"])
          ? raw["validatingSecondSuiteEventIds"].filter((x): x is string => typeof x === "string")
          : [],
        toolNames: Array.isArray(raw["toolNames"])
          ? raw["toolNames"].filter((x): x is string => typeof x === "string")
          : [],
        promotedAtSec:
          typeof raw["promotedAtSec"] === "number" && Number.isSafeInteger(raw["promotedAtSec"])
            ? raw["promotedAtSec"]
            : claim.created_at
      })
    }
    return out
  } catch {
    return []
  }
}

export function recordPromotedDefaultPlugin(
  record: PersistedPromotedDefaultRecord,
  options: QuarantineOptions = {}
): string {
  const validatedClaim = validateNipCapClaimV1(record.claim)
  const claimJcs = encodeNipCapClaimV1Jcs(validatedClaim)
  const existingList = loadPromotedDefaultsRecords(options)
  const entries: Record<string, PersistedPromotedDefaultRecord> = {}
  for (const prev of existingList) {
    entries[prev.pluginId] = prev
  }
  entries[record.pluginId.toLowerCase()] = {
    ...record,
    pluginId: record.pluginId.toLowerCase(),
    releaseDigest: record.releaseDigest.toLowerCase(),
    claim: validatedClaim,
    claimJcs
  }

  const filePath = resolvePromotedDefaultsFilePath(options)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const payload: PromotedDefaultsFileData = {
    formatVersion: 1,
    updatedAtSec: record.promotedAtSec,
    entries
  }
  const tmpPath = `${filePath}.tmp.${process.pid}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, filePath)
  return filePath
}

export function resolvePromotedDefaultPluginRecord(
  idOrSlug: string,
  options: QuarantineOptions = {}
): PersistedPromotedDefaultRecord | undefined {
  const clean = idOrSlug.trim().toLowerCase()
  if (!clean) return undefined
  const records = loadPromotedDefaultsRecords(options)
  for (const rec of records) {
    const slug = rec.pluginId.split("/")[1] ?? ""
    if (rec.pluginId === clean || slug === clean) {
      if (!fs.existsSync(path.join(rec.sourceDir, "openagents-plugin.json"))) {
        continue
      }
      try {
        const actualDigest = computeDirectoryReleaseDigest(rec.sourceDir).releaseDigest
        if (actualDigest === rec.releaseDigest) {
          return rec
        }
      } catch {
        // Skip unreadable or post-promotion mutated source directory
      }
    }
  }
  return undefined
}

export function listHydratedPromotedCatalogItems(
  options: QuarantineOptions = {}
): ReadonlyArray<HydratedPromotedCatalogItem> {
  const records = loadPromotedDefaultsRecords(options)
  const out: Array<HydratedPromotedCatalogItem> = []
  for (const rec of records) {
    const manifestPath = resolvePluginManifestPath(rec.sourceDir)
    if (!manifestPath) continue
    try {
      const manifest = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
      const actualDigest = computeDirectoryReleaseDigest(rec.sourceDir).releaseDigest
      if (actualDigest !== rec.releaseDigest) continue
      const snapshot = normalizePluginManifestToSnapshot({
        manifest: {
          ...manifest,
          nipExtCoord: rec.nipExtCoord,
          evalClaimCoord: rec.nipCapCoord
        },
        releaseDigest: rec.releaseDigest,
        sourceFormat: "openagents-v2",
        quarantineState: { status: "clean", pendingItems: [] }
      })
      out.push({
        catalogSlug: "psionic-defaults",
        pluginId: rec.pluginId,
        sourceDir: rec.sourceDir,
        manifest,
        releaseDigest: rec.releaseDigest,
        snapshot,
        toolNames: rec.toolNames,
        promotedRecord: rec
      })
    } catch {
      // Skip unreadable or mutated source directory
    }
  }
  return out
}

export const GENERATE_IMAGE_TOOL_NAME = "generate_image" as const
export const NOTEBOOK_READ_TOOL_NAME = "notebook_read" as const
export const NOTEBOOK_EDIT_TOOL_NAME = "notebook_edit" as const
export const READ_PDF_TOOL_NAME = "read_pdf" as const
export const CRON_CREATE_TOOL_NAME = "cron_create" as const
export const CRON_LIST_TOOL_NAME = "cron_list" as const
export const CRON_DELETE_TOOL_NAME = "cron_delete" as const
export const SLEEP_TOOL_NAME = "sleep" as const
export const CONTAINER_LOGS_TOOL_NAME = "container_logs" as const
export const READ_IMAGE_TOOL_NAME = "read_image" as const
export const VNC_SCREENSHOT_TOOL_NAME = "vnc_screenshot" as const
export const VNC_ACTION_TOOL_NAME = "vnc_action" as const
export const SOVEREIGN_RELAY_HEALTH_TOOL_NAME = "sovereign_relay_health" as const
export const SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME = "sovereign_discover_agents" as const
export const SOVEREIGN_CONSULT_AGENT_TOOL_NAME = "sovereign_consult_agent" as const
export const SOVEREIGN_SPAWN_AGENT_TOOL_NAME = "sovereign_spawn_agent" as const
export const SOVEREIGN_X402_QUOTE_TOOL_NAME = "sovereign_x402_quote" as const
export const DAYTODAY_STATUS_TOOL_NAME = "daytoday_status" as const
export const DAYTODAY_SET_PROFILE_TOOL_NAME = "daytoday_set_profile" as const
export const ISSUE_PLAN_DAG_TOOL_NAME = "issue_plan_dag" as const
export const ISSUE_VERIFY_CLOSURE_GATE_TOOL_NAME = "issue_verify_closure_gate" as const
export const FORENSICS_SCAN_TRANSCRIPT_TOOL_NAME = "forensics_scan_transcript" as const
export const FORENSICS_DIFF_DOC_VS_CODE_TOOL_NAME = "forensics_diff_doc_vs_code" as const
export const FLEET_TPU_PROBE_TOOL_NAME = "fleet_tpu_probe" as const
export const FLEET_MIRA_EXEC_TOOL_NAME = "fleet_mira_exec" as const
export const FLEET_GCS_LS_TOOL_NAME = "fleet_gcs_ls" as const

export interface FirstPartyPluginCatalogSpec {
  readonly pluginId: string
  readonly dirName: string
  readonly releaseDigest: string
  readonly tools: ReadonlyArray<string>
}

export const DEFAULT_FIRST_PARTY_PLUGIN_SPECS: ReadonlyArray<FirstPartyPluginCatalogSpec> = [
  {
    pluginId: "psionic/oa-image-gen",
    dirName: "oa-image-gen",
    releaseDigest: "bdb29a1cd3c496bf3982927a68dfcc826237a0d28c962717cba1071a2344c39d",
    tools: [GENERATE_IMAGE_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-notebooks",
    dirName: "oa-notebooks",
    releaseDigest: "ae25ba09e6d77695b0b57d4b6a41272edaa6d7dcdc2fad0989135588373eb200",
    tools: [NOTEBOOK_READ_TOOL_NAME, NOTEBOOK_EDIT_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-pdf",
    dirName: "oa-pdf",
    releaseDigest: "709ae6830258f8a0b25f788ec87c4595793cb21fbb7ef810d286c427ecd0c91c",
    tools: [READ_PDF_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-scheduler",
    dirName: "oa-scheduler",
    releaseDigest: "a916b30a62763f398fbca64ff77a45003db8ec3e517ccf59047ee04f6b1c2f19",
    tools: [CRON_CREATE_TOOL_NAME, CRON_LIST_TOOL_NAME, CRON_DELETE_TOOL_NAME, SLEEP_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-containers",
    dirName: "oa-containers",
    releaseDigest: "a8f5f2de8da8de977dd60163fbd79e67360355fb366eaad1be3df3b62ba7640f",
    tools: [
      CONTAINER_LOGS_TOOL_NAME,
      READ_IMAGE_TOOL_NAME,
      VNC_SCREENSHOT_TOOL_NAME,
      VNC_ACTION_TOOL_NAME
    ]
  },
  {
    pluginId: "psionic/oa-sovereign",
    dirName: "oa-sovereign",
    releaseDigest: "972ec040b833d91fbd21fa4dd6e5b12f367036449a5124478f809c844db2b378",
    tools: [
      SOVEREIGN_RELAY_HEALTH_TOOL_NAME,
      SOVEREIGN_DISCOVER_AGENTS_TOOL_NAME,
      SOVEREIGN_CONSULT_AGENT_TOOL_NAME,
      SOVEREIGN_SPAWN_AGENT_TOOL_NAME,
      SOVEREIGN_X402_QUOTE_TOOL_NAME
    ]
  },
  {
    pluginId: "psionic/oa-daytoday-dev",
    dirName: "oa-daytoday-dev",
    releaseDigest: "b38223157204ee39af0f1234dd7f4f705e29bb7990b755218d26606bcfef76c3",
    tools: [DAYTODAY_STATUS_TOOL_NAME, DAYTODAY_SET_PROFILE_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-issue-closer",
    dirName: "oa-issue-closer",
    releaseDigest: "6bc2f999d7862bc79f1d93abbf08366662f6b23340758a8099b53969b6dd48c1",
    tools: [ISSUE_PLAN_DAG_TOOL_NAME, ISSUE_VERIFY_CLOSURE_GATE_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-chat-forensics",
    dirName: "oa-chat-forensics",
    releaseDigest: "101423c78d1637e78d2b675d4992e7ba3e6fab6c8dd6b5b4664034247c810cb6",
    tools: [FORENSICS_SCAN_TRANSCRIPT_TOOL_NAME, FORENSICS_DIFF_DOC_VS_CODE_TOOL_NAME]
  },
  {
    pluginId: "psionic/oa-fleet-ops",
    dirName: "oa-fleet-ops",
    releaseDigest: "9fa0598f1263d99ec1b86a4b28bfd18188bf66ff0f10e0429909774f49204a8d",
    tools: [FLEET_TPU_PROBE_TOOL_NAME, FLEET_MIRA_EXEC_TOOL_NAME, FLEET_GCS_LS_TOOL_NAME]
  },
  ...(typeof __PSIONIC_FEATURE_TRACE_SELLER__ !== "undefined" && __PSIONIC_FEATURE_TRACE_SELLER__
    ? [
        {
          pluginId: "psionic/oa-trace-seller",
          dirName: "oa-trace-seller",
          releaseDigest: "977de2cb14e929cd0669bb06c82647a03b4d0bfae1498b8e45f5d0dcf1bcb46d",
          tools: [
            "dave_discover",
            "dave_negotiate",
            "dave_sell",
            "trace_seller_status",
            "trace_seller_scan",
            "trace_seller_prepare",
            "trace_seller_estimate",
            "trace_seller_sell",
            "spark_wallet_status",
            "spark_wallet_withdraw"
          ]
        }
      ]
    : [])
]
