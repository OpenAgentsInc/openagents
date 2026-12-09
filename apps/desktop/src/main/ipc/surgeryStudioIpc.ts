// Firm reason: 6 (Desktop Electron IPC handlers for Behavioral Surgery 3D Studio: real async on-disk safetensors Frobenius inspection, live runtime scorecard hydration, job commissioning, and popout control).
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import {
  SURGERY_MODEL_FAMILIES,
  buildSurgeryJobSpecFromDraft,
  makeDefaultSurgeryStudioSnapshot,
  parseSafetensorsLoRaHeaderAndDeltas,
  type SurgeryModelFamily,
  type SurgeryStudioSnapshot
} from "@openagentsinc/shared/behavioral-surgery-viz.ts"
import { SURGERY_DEFAULT_OBJECTIVE_PROFILE } from "@openagentsinc/shared/behavioral-surgery.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const SURGERY_STUDIO_IDE_METHODS = new Set([
  "surgeryStudioGetSnapshot",
  "surgeryStudioInspectAdapter",
  "surgeryStudioCommissionJob",
  "surgeryStudioSetPopout"
])

export function isSurgeryStudioIdeMethod(method: string): boolean {
  return SURGERY_STUDIO_IDE_METHODS.has(method)
}

interface StoredCommissionJob {
  readonly jobId: string
  readonly modelFamily: SurgeryModelFamily
  readonly objectiveProfile: string
  readonly usdCapCents: number
  readonly varKeep: number
  readonly maxRank: number
  readonly maxKlNats: number
  readonly status: "queued" | "running" | "completed"
  readonly createdAtMs: number
}

const getJobsStorePath = (): string =>
  path.join(os.homedir(), ".openagents", "desktop", "surgery-jobs.json")

const readStoredJobs = async (): Promise<ReadonlyArray<StoredCommissionJob>> => {
  try {
    const raw = await fs.readFile(getJobsStorePath(), "utf8")
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.slice(0, 24) as StoredCommissionJob[]
  } catch (err) {
    recordNonFatalError("desktop/surgery-studio", err, "read-stored-jobs")
    return []
  }
}

const writeStoredJobs = async (jobs: ReadonlyArray<StoredCommissionJob>): Promise<void> => {
  try {
    const file = getJobsStorePath()
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify(jobs.slice(0, 24), null, 2), "utf8")
  } catch (err) {
    recordNonFatalError("desktop/surgery-studio", err, "write-stored-jobs")
  }
}

const resolveKnownLocalAdapterPath = async (
  family: SurgeryModelFamily,
  armId: "arm1_base" | "arm2_spellbreaker" | "arm3_psionic"
): Promise<string | null> => {
  const modelsRoot = path.join(os.homedir(), ".openagents", "models")
  const candidates: string[] = []
  if (family === "qwen4" && armId === "arm2_spellbreaker") {
    candidates.push(
      path.join(modelsRoot, "qwen4-35b-a3b", "spellbreaker-lora", "adapter_model.safetensors")
    )
  } else if (family === "qwen4" && armId === "arm3_psionic") {
    candidates.push(
      path.join(modelsRoot, "qwen4-35b-a3b", "psionic-surgical-lora", "adapter_model.safetensors")
    )
  }
  for (const c of candidates) {
    try {
      const st = await fs.stat(c)
      if (st.isFile()) return c
    } catch (err) {
      recordNonFatalError("desktop/surgery-studio", err, "probe-local-adapter-path")
    }
  }
  return null
}

/**
 * Inspects a real `.safetensors` LoRA file on disk asynchronously (up to 160 MiB full read for exact
 * Frobenius norms, or 4 MiB header prefix if larger) and computes its SHA-256 + per-layer deltas.
 */
export async function inspectSafetensorsLoRaFileOnDisk(
  adapterPath: string,
  family: SurgeryModelFamily
): Promise<
  | {
      readonly ok: true
      readonly adapterPath: string
      readonly sizeBytes: number
      readonly sha256: string
      readonly parsed: Extract<ReturnType<typeof parseSafetensorsLoRaHeaderAndDeltas>, { ok: true }>
    }
  | { readonly ok: false; readonly error: string }
> {
  try {
    const st = await fs.stat(adapterPath)
    if (!st.isFile()) {
      return { ok: false, error: `Not a regular file: ${adapterPath}` }
    }
    const maxFullReadBytes = 160 * 1024 * 1024
    let buf: Buffer
    if (st.size <= maxFullReadBytes) {
      buf = await fs.readFile(adapterPath)
    } else {
      const fh = await fs.open(adapterPath, "r")
      try {
        const slice = Buffer.alloc(Math.min(st.size, 4 * 1024 * 1024))
        await fh.read(slice, 0, slice.byteLength, 0)
        buf = slice
      } finally {
        await fh.close()
      }
    }
    const parsed = parseSafetensorsLoRaHeaderAndDeltas(
      new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      family
    )
    if (!parsed.ok) {
      return { ok: false, error: parsed.error }
    }
    const sha256 =
      st.size <= maxFullReadBytes
        ? createHash("sha256").update(buf).digest("hex")
        : createHash("sha256").update(await fs.readFile(adapterPath)).digest("hex")
    return {
      ok: true,
      adapterPath,
      sizeBytes: st.size,
      sha256,
      parsed
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

export async function handleSurgeryStudioIdeInvoke(
  ctx: IdeInvokeContext,
  method: string,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  if (method === "surgeryStudioSetPopout") {
    const wantOpen = params["poppedOut"] === true
    const poppedOut = rt.surgeryPopout?.setPoppedOut(wantOpen) ?? false
    return { ok: true, poppedOut }
  }

  if (method === "surgeryStudioInspectAdapter") {
    const adapterPath =
      typeof params["adapterPath"] === "string" ? params["adapterPath"].trim() : ""
    const rawFamily = typeof params["modelFamily"] === "string" ? params["modelFamily"] : "qwen4"
    const modelFamily: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
      rawFamily
    )
      ? (rawFamily as SurgeryModelFamily)
      : "qwen4"
    if (!adapterPath) {
      return { ok: false, error: "adapterPath is required." }
    }
    const res = await inspectSafetensorsLoRaFileOnDisk(adapterPath, modelFamily)
    if (!res.ok) {
      return { ok: false, error: res.error }
    }
    return {
      ok: true,
      adapterPath: res.adapterPath,
      sizeBytes: res.sizeBytes,
      sha256: res.sha256,
      pairCount: res.parsed.pairCount,
      rank: res.parsed.rank,
      hasMoeOrGateEdits: res.parsed.hasMoeOrGateEdits,
      offendingKeys: res.parsed.offendingKeys,
      meanRelDelta: res.parsed.meanRelDelta,
      maxRelDelta: res.parsed.maxRelDelta,
      normsComputedFromWeights: res.parsed.normsComputedFromWeights,
      layers: res.parsed.layers
    }
  }

  if (method === "surgeryStudioCommissionJob") {
    const rawFamily = typeof params["modelFamily"] === "string" ? params["modelFamily"] : "qwen4"
    const modelFamily: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
      rawFamily
    )
      ? (rawFamily as SurgeryModelFamily)
      : "qwen4"
    const objectiveProfile =
      typeof params["objectiveProfile"] === "string" && params["objectiveProfile"].trim().length > 0
        ? params["objectiveProfile"].trim()
        : SURGERY_DEFAULT_OBJECTIVE_PROFILE
    const varKeep =
      typeof params["varKeep"] === "number" && Number.isFinite(params["varKeep"])
        ? params["varKeep"]
        : 0.85
    const maxRank =
      typeof params["maxRank"] === "number" && Number.isFinite(params["maxRank"])
        ? params["maxRank"]
        : 32
    const maxKlNats =
      typeof params["maxKlNats"] === "number" && Number.isFinite(params["maxKlNats"])
        ? params["maxKlNats"]
        : 0.05
    const usdCapCents =
      typeof params["usdCapCents"] === "number" && Number.isFinite(params["usdCapCents"])
        ? Math.max(0, Math.round(params["usdCapCents"]))
        : 1500
    const baseModelSha256 =
      typeof params["baseModelSha256"] === "string" && params["baseModelSha256"].trim().length === 64
        ? params["baseModelSha256"].trim()
        : "a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff01"

    const { jobId, spec } = buildSurgeryJobSpecFromDraft({
      modelFamily,
      objectiveProfile,
      baseModelSha256,
      varKeep,
      maxRank,
      maxKlNats,
      usdCapCents
    })

    const nextJob: StoredCommissionJob = {
      jobId,
      modelFamily,
      objectiveProfile,
      usdCapCents,
      varKeep: spec.var_keep,
      maxRank: spec.max_rank,
      maxKlNats: spec.max_kl_nats,
      status: "queued",
      createdAtMs: Date.now()
    }
    const jobs = [nextJob, ...(await readStoredJobs())]
    await writeStoredJobs(jobs)

    return {
      ok: true,
      job: nextJob,
      spec,
      recentCommissionedJobs: jobs
    }
  }

  if (method === "surgeryStudioGetSnapshot") {
    const rawFamily = typeof params["modelFamily"] === "string" ? params["modelFamily"] : "qwen4"
    const modelFamily: SurgeryModelFamily = (SURGERY_MODEL_FAMILIES as ReadonlyArray<string>).includes(
      rawFamily
    )
      ? (rawFamily as SurgeryModelFamily)
      : "qwen4"
    const rawArm = params["selectedArmId"]
    const selectedArmId =
      rawArm === "arm1_base" || rawArm === "arm2_spellbreaker" || rawArm === "arm3_psionic"
        ? rawArm
        : undefined
    const protectEditedPreview =
      typeof params["protectEditedPreview"] === "boolean"
        ? params["protectEditedPreview"]
        : true

    const qwenSrv = rt.qwen4Local?.getServerSnapshot()
    const baseSnap = makeDefaultSurgeryStudioSnapshot({
      modelFamily,
      selectedArmId,
      protectEditedPreview,
      activeLoraPath: qwenSrv?.activeLoraPath ?? null,
      activeScorecard: qwenSrv?.activeSurgicalScorecard ?? null
    })

    const [localSpellbreakerPath, localPsionicCandidate] = await Promise.all([
      resolveKnownLocalAdapterPath(modelFamily, "arm2_spellbreaker"),
      resolveKnownLocalAdapterPath(modelFamily, "arm3_psionic")
    ])
    const localPsionicPath = qwenSrv?.activeLoraPath ?? localPsionicCandidate

    const inspectTargetPath =
      baseSnap.selectedArmId === "arm2_spellbreaker"
        ? localSpellbreakerPath
        : baseSnap.selectedArmId === "arm3_psionic"
          ? localPsionicPath
          : null

    let layers = baseSnap.layers
    let editedTensorCount = baseSnap.editedTensorCount
    let frozenTensorCount = baseSnap.frozenTensorCount
    let hasMoeOrGateEdits = baseSnap.hasMoeOrGateEdits
    let source: SurgeryStudioSnapshot["source"] = "desktop_ipc"

    if (inspectTargetPath && inspectTargetPath.endsWith(".safetensors")) {
      const inspected = await inspectSafetensorsLoRaFileOnDisk(inspectTargetPath, modelFamily)
      if (inspected.ok) {
        layers = inspected.parsed.layers
        editedTensorCount = inspected.parsed.pairCount
        frozenTensorCount = Math.max(0, baseSnap.totalTensors - inspected.parsed.pairCount)
        hasMoeOrGateEdits = inspected.parsed.hasMoeOrGateEdits
        source = "live_runtime"
      }
    }

    const arms = baseSnap.arms.map((arm) => {
      if (arm.armId === "arm2_spellbreaker" && localSpellbreakerPath) {
        return {
          ...arm,
          adapterPath: localSpellbreakerPath,
          sourceTag: "on_disk" as const
        }
      }
      if (arm.armId === "arm3_psionic" && localPsionicPath) {
        return {
          ...arm,
          adapterPath: localPsionicPath
        }
      }
      return arm
    })

    const marketplace = baseSnap.marketplace.map((item) => {
      if (item.adapterId === "spellbreaker-qwen4-r2-kl4" && localSpellbreakerPath) {
        return { ...item, installedLocalPath: localSpellbreakerPath }
      }
      if (item.adapterId === `${modelFamily}-surgical-bounded-ipo-v1` && localPsionicPath) {
        return { ...item, installedLocalPath: localPsionicPath }
      }
      return item
    })

    const snapshot: SurgeryStudioSnapshot = {
      ...baseSnap,
      source,
      layers,
      editedTensorCount,
      frozenTensorCount,
      hasMoeOrGateEdits,
      arms,
      marketplace,
      recentCommissionedJobs: await readStoredJobs()
    }

    return {
      ok: true,
      poppedOut: rt.surgeryPopout?.isOpen() ?? false,
      snapshot
    }
  }

  return { ok: false, error: `Unknown Surgery Studio method: ${method}` }
}
