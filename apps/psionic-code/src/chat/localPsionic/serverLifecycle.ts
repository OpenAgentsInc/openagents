/**
 * Local Psionic server launch planner, LoRA SHA-256 verification, and sidecar lifecycle launcher.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { setTimeout as delayMs } from "node:timers/promises"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import {
  forgetManagedPsionicChild,
  isLocalPsionicSidecarPinned,
  listActiveLocalPsionicPids,
  pinLocalPsionicSidecar,
  registerManagedPsionicChild,
  stopLocalPsionicServerOnPort,
  stopManagedPsionicServers,
  terminateManagedPsionicChildAttempt,
  unloadIdleUnpinnedLocalPsionicSidecars,
  unpinLocalPsionicSidecar,
  type UnloadIdleLocalSidecarsOptions,
  type UnloadIdleLocalSidecarsResult
} from "../../runtime/localPsionicProcessControl.ts"
import {
  PSIONIC_CUDA_KERNEL_ASSETS,
  ensurePsionicCudaKernel,
  ensurePsionicReleaseBinaries,
  resolveBundledPsionicBinDirs,
  resolveExecutableInDirs,
  sanitizeLinuxElfFileInPlace
} from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import { QWEN4_PQ4A_LORA_COMPANION } from "@openagentsinc/agent/sidecars/catalog.ts"
import { ensurePq4aDflash2Companion } from "@openagentsinc/agent/sidecars/qwen4LocalPaths.ts"
import {
  PsionicModelStore,
  type PsionicDownloadProgress
} from "@openagentsinc/agent/sidecars/store.ts"
import { resolveSwarmBinaryPath } from "@openagentsinc/agent/sidecars/swarmSeedManager.ts"
import { isLocalPsionicParentBindingActive } from "../../runtime/parentBinding.ts"
import {
  existingFile,
  type InstalledLocalPsionicModel,
  type PsionicServerInfo,
  type PsionicServerProps
} from "./schemasAndCatalog.ts"
import {
  getBinaryServerInfoCached,
  isServerHealthy,
  probePsionicServerInfo,
  setBinaryServerInfoCached
} from "./probesAndHealthGenerate.ts"
import {
  inspectHeavyMetalLockBusy,
  isStaleOrEphemeralServerBinary,
  probeListeningProcessExecutable,
  stopExistingPsionicOnPort,
  type ListeningProcessInfo,
  type LocalPsionicProcessProbeDeps
} from "./processHygieneAndStop.ts"

const execFileAsync = promisify(execFile)

export {
  isLocalPsionicSidecarPinned,
  listActiveLocalPsionicPids,
  pinLocalPsionicSidecar,
  stopLocalPsionicServerOnPort,
  stopManagedPsionicServers,
  unloadIdleUnpinnedLocalPsionicSidecars,
  unpinLocalPsionicSidecar,
  type UnloadIdleLocalSidecarsOptions,
  type UnloadIdleLocalSidecarsResult
}

function normalizeOptionalPath(value: string | undefined): string | undefined {
  if (!value || value.trim().length === 0) return undefined
  try {
    return fs.realpathSync(value)
  } catch {
    return path.resolve(value)
  }
}

function propsMatchRequestedLora(
  props: PsionicServerProps | undefined,
  requestedLoraPath: string | undefined
): boolean {
  if (!props) return requestedLoraPath === undefined
  const active = normalizeOptionalPath(props.activeLoraPath)
  const wanted = normalizeOptionalPath(requestedLoraPath)
  if (wanted === undefined) return active === undefined
  return active === wanted
}

async function ensureLoraFileOnDisk(
  spec: InstalledLocalPsionicModel,
  options: {
    readonly onProgress?: ((msg: string) => void) | undefined
    readonly fetchImpl: typeof fetch
    readonly homeDir: string
    readonly customFetchProvided: boolean
  }
): Promise<string> {
  if (!spec.loraPath) {
    throw new Error(`No LoRA path defined for ${spec.id}`)
  }
  if (existingFile(spec.loraPath)) {
    return spec.loraPath
  }
  if (!spec.loraDownloadUrl) {
    throw new Error(`Missing LoRA adapter at ${spec.loraPath}`)
  }

  // Use shared PsionicModelStore + openagents-swarm (PirateFace + NostrFace BEP 52)
  // for real downloads; fall back to direct fetch only when a custom test fetchImpl is injected.
  if (!options.customFetchProvided && spec.kind === "pq4a") {
    const bundledBinDirs = resolveBundledPsionicBinDirs()
    const swarmBinName = process.platform === "win32" ? "openagents-swarm.exe" : "openagents-swarm"
    const swarmBinaryPath =
      resolveExecutableInDirs(swarmBinName, bundledBinDirs) ?? resolveSwarmBinaryPath()
    const store = new PsionicModelStore({
      homeDir: options.homeDir,
      swarmBinaryPath
    })
    const onProgress = (ev: PsionicDownloadProgress): void => {
      const pct =
        ev.totalBytes > 0
          ? Math.min(100, Math.round((ev.downloadedBytes / ev.totalBytes) * 100))
          : 0
      const src = ev.source ? ` · ${ev.source}` : ""
      options.onProgress?.(`Downloading PQ4A surgical LoRA (${pct}%${src})…`)
    }
    store.on("progress", onProgress)
    try {
      await store.downloadCompanion(QWEN4_PQ4A_LORA_COMPANION)
      if (existingFile(spec.loraPath)) {
        return spec.loraPath
      }
    } finally {
      store.off("progress", onProgress)
    }
  }

  options.onProgress?.(`Downloading PQ4A surgical LoRA (86.3 MB) from Hugging Face…`)
  const res = await options.fetchImpl(spec.loraDownloadUrl)
  if (!res.ok) {
    throw new Error(`Failed to download PQ4A LoRA (HTTP ${res.status})`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (spec.loraSha256) {
    const gotHash = createHash("sha256").update(buf).digest("hex")
    if (gotHash !== spec.loraSha256) {
      throw new Error(
        `PQ4A LoRA SHA-256 mismatch (expected ${spec.loraSha256.slice(0, 12)}…, got ${gotHash.slice(0, 12)}…)`
      )
    }
  }
  fs.mkdirSync(path.dirname(spec.loraPath), { recursive: true, mode: 0o755 })
  const tmpPath = `${spec.loraPath}.${process.pid}.tmp`
  fs.writeFileSync(tmpPath, buf)
  fs.renameSync(tmpPath, spec.loraPath)
  return spec.loraPath
}

export interface LocalPsionicLaunchPlan {
  readonly label: string
  readonly args: ReadonlyArray<string>
}

const binaryHelpCache = new Map<string, string | undefined>()

async function probeBinaryHelpText(binaryPath: string): Promise<string | undefined> {
  let cacheKey = binaryPath
  try {
    const st = fs.statSync(binaryPath)
    cacheKey = `${binaryPath}:${st.mtimeMs}:${st.size}`
  } catch {
    // fallback to path-only key
  }
  if (binaryHelpCache.has(cacheKey)) {
    return binaryHelpCache.get(cacheKey)
  }

  let helpText: string | undefined
  try {
    const res = await execFileAsync(binaryPath, ["--help"], {
      timeout: 2_000,
      maxBuffer: 256 * 1024
    })
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim()
    helpText = combined.length > 0 ? combined : undefined
  } catch (err) {
    const e = err as { readonly stdout?: string | Buffer; readonly stderr?: string | Buffer }
    const out = typeof e.stdout === "string" ? e.stdout : (e.stdout?.toString("utf8") ?? "")
    const errOut = typeof e.stderr === "string" ? e.stderr : (e.stderr?.toString("utf8") ?? "")
    const combined = `${out}\n${errOut}`.trim()
    helpText = combined.length > 0 ? combined : undefined
  }
  binaryHelpCache.set(cacheKey, helpText)
  return helpText
}

function binaryFingerprintKey(binaryPath: string): string {
  try {
    const st = fs.statSync(binaryPath)
    return `${binaryPath}:${st.mtimeMs}:${st.size}`
  } catch {
    return binaryPath
  }
}

function supportsFlagViaServerInfo(
  flag: string,
  serverInfo: PsionicServerInfo | undefined
): boolean | undefined {
  if (!serverInfo) return undefined
  // Any #1272+ sidecar serving typed `/server_info` (carrying `capabilities`, `capacities`,
  // or `model_defaults`) supports all current Psionic CLI launch flags natively.
  const isModernServerInfo =
    serverInfo.capabilities !== undefined ||
    serverInfo.capacities !== undefined ||
    serverInfo.model_defaults !== undefined
  if (!isModernServerInfo) return undefined
  if (
    flag === "--dflash2" ||
    flag === "--mtp" ||
    flag === "--max-slots" ||
    flag === "--mmproj" ||
    flag === "--lora" ||
    flag === "--auto-prefix-cache" ||
    flag === "--model-id"
  ) {
    return true
  }
  return undefined
}

export interface BuildLocalPsionicLaunchPlanOptions {
  readonly bindToParentProcess?: boolean | undefined
  readonly parentPid?: number | undefined
}

/**
 * Build ordered, deduplicated CLI argument plans for `psionic-qwen4-serve` so
 * newer binaries get DFlash2 + single-slot max speed (inferred from typed `/server_info`
 * when available, falling back to legacy `--help` text only for pre-`#1272` sidecars).
 */
export function buildLocalPsionicLaunchPlans(
  spec: InstalledLocalPsionicModel,
  resolvedLoraPath: string | undefined,
  helpText?: string | undefined,
  serverInfo?: PsionicServerInfo | undefined,
  options?: BuildLocalPsionicLaunchPlanOptions | undefined
): ReadonlyArray<LocalPsionicLaunchPlan> {
  const supports = (flag: string): boolean => {
    const fromInfo = supportsFlagViaServerInfo(flag, serverInfo)
    if (fromInfo !== undefined) return fromInfo
    return helpText === undefined || helpText.includes(flag)
  }
  const effectiveParentPid = options?.parentPid ?? process.pid
  const shouldPassParentPid =
    options?.bindToParentProcess === true &&
    Number.isInteger(effectiveParentPid) &&
    effectiveParentPid > 0 &&
    supports("--parent-pid")
  const parentPidArgs = shouldPassParentPid ? ["--parent-pid", String(effectiveParentPid)] : []
  const bareIncludesParentPid =
    shouldPassParentPid && typeof helpText === "string" && helpText.includes("--parent-pid")

  const baseArgs: Array<string> = [
    "--model",
    spec.modelPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(spec.port)
  ]
  if (spec.kernelsPath) {
    baseArgs.push("--kernels", spec.kernelsPath)
  }

  if (spec.kind === "nemochonk") {
    const args = [...baseArgs]
    if (supports("--model-id")) args.push("--model-id", spec.id)
    if (parentPidArgs.length > 0) args.push(...parentPidArgs)
    if (parentPidArgs.length > 0 && !bareIncludesParentPid) {
      const fallback = [...baseArgs]
      if (supports("--model-id")) fallback.push("--model-id", spec.id)
      return [
        { label: "optimal", args },
        { label: "bare", args: fallback }
      ]
    }
    return [{ label: "optimal", args }]
  }

  if (spec.kind === "glimmer") {
    const args = [...baseArgs]
    if (spec.dflashDir && (supports("--dflash2") || supports("--dflash"))) {
      args.push(supports("--dflash2") ? "--dflash2" : "--dflash", spec.dflashDir)
    }
    if (spec.mmprojPath && supports("--mmproj")) args.push("--mmproj", spec.mmprojPath)
    if (resolvedLoraPath && supports("--lora")) args.push("--lora", resolvedLoraPath)
    if (supports("--max-slots")) args.push("--max-slots", "1")
    if (supports("--auto-prefix-cache")) args.push("--auto-prefix-cache")
    if (supports("--model-id")) args.push("--model-id", spec.id)
    if (parentPidArgs.length > 0) args.push(...parentPidArgs)
    return [{ label: "optimal", args }]
  }

  const candidates: Array<LocalPsionicLaunchPlan> = []
  const optimal = [...baseArgs]
  if (spec.dflashDir && supports("--dflash2")) {
    // Prefer DFlash2 B=8 (K=7) in single-slot mode for 3-4x faster local coding decode.
    optimal.push("--dflash2", spec.dflashDir, "--max-slots", "1")
  } else if (spec.mtpPath && supports("--mtp")) {
    optimal.push("--mtp", spec.mtpPath, "--max-slots", "1")
  }
  if (spec.mmprojPath && supports("--mmproj")) optimal.push("--mmproj", spec.mmprojPath)
  if (resolvedLoraPath && supports("--lora")) optimal.push("--lora", resolvedLoraPath)
  if (supports("--auto-prefix-cache")) optimal.push("--auto-prefix-cache")
  if (parentPidArgs.length > 0) optimal.push(...parentPidArgs)
  candidates.push({ label: "optimal", args: optimal })

  // Compatibility plan: drop `--dflash2` and `--max-slots` (older psionic-qwen4-serve
  // binaries reject one or both with exit code 2), keeping MTP, vision, LoRA, and prefix cache.
  const compat = [...baseArgs]
  if (spec.mtpPath && supports("--mtp")) compat.push("--mtp", spec.mtpPath)
  if (spec.mmprojPath && supports("--mmproj")) compat.push("--mmproj", spec.mmprojPath)
  if (resolvedLoraPath && supports("--lora")) compat.push("--lora", resolvedLoraPath)
  if (supports("--auto-prefix-cache")) compat.push("--auto-prefix-cache")
  if (parentPidArgs.length > 0) compat.push(...parentPidArgs)
  candidates.push({ label: "compat", args: compat })

  // Minimal core plan: model + kernels + LoRA only.
  const minimal = [...baseArgs]
  if (resolvedLoraPath && supports("--lora")) minimal.push("--lora", resolvedLoraPath)
  if (parentPidArgs.length > 0) minimal.push(...parentPidArgs)
  candidates.push({ label: "minimal", args: minimal })

  // Bare fallback: model + kernels only (plus --parent-pid when explicitly verified via --help).
  candidates.push({
    label: "bare",
    args: bareIncludesParentPid ? [...baseArgs, ...parentPidArgs] : [...baseArgs]
  })

  const deduped: Array<LocalPsionicLaunchPlan> = []
  const seen = new Set<string>()
  for (const plan of candidates) {
    const key = plan.args.join("\0")
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(plan)
  }
  return deduped
}

export function isCliUsageFailure(exitCode: number | null, logContent: string): boolean {
  if (exitCode === 2) return true
  return /\bUsage:\s|\bunknown (?:argument|option|flag)\b|\bunrecognized (?:argument|option|flag)\b/i.test(
    logContent
  )
}

export function isTransientGpuMemoryFailure(exitCode: number | null, logContent: string): boolean {
  if (exitCode === 0 || exitCode === 2) return false
  return /\binsufficient GPU VRAM\b|\bCUDA_ERROR_OUT_OF_MEMORY\b|\bout of memory\b|\bpsionic-metal-heavy\.lock\b|\bheavy Metal lock busy\b/i.test(
    logContent
  )
}

/**
 * Compute the minimum CUDA SGMV LoRA VRAM pool size (MiB) required to load `loraPath`
 * cleanly on `psionic-qwen4-serve`. Prevents `qwen4-cuda.c`'s 64 MiB fallback when free
 * VRAM after model + KV + prefix load is < 4 GiB from rejecting the 86.3 MiB PQ4A LoRA.
 */
export function computeLoraPoolVramMb(
  loraPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  if (!loraPath) return undefined
  let bytes = 96 * 1024 * 1024
  try {
    const st = fs.statSync(loraPath)
    if (st.isFile() && st.size > 0) bytes = st.size
  } catch {
    // use safe 96 MiB fallback estimate
  }
  const neededMb = Math.max(128, Math.ceil((bytes * 1.25) / (1024 * 1024) / 16) * 16)
  const existing = Number.parseInt(env["QWEN4_LORA_VRAM_MB"]?.trim() ?? "", 10)
  if (Number.isFinite(existing) && existing >= neededMb) {
    return String(existing)
  }
  return String(neededMb)
}

export function formatProcessFailureLog(logContent: string): string {
  const trimmed = logContent.trim()
  if (!trimmed) return ""
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const diagnosticLines = lines.filter((line) => !/^Usage:\s/i.test(line))
  if (diagnosticLines.length > 0) {
    const joined = diagnosticLines.slice(-4).join(" | ")
    return joined.length > 400 ? joined.slice(-400) : joined
  }
  return trimmed.length > 320 ? `${trimmed.slice(0, 320)}…` : trimmed
}

/**
 * Ensure a discovered local Psionic Metal/CUDA server is running with the exact requested
 * base / LoRA variant on its loopback port. Spawns detached with logs in
 * `~/.openagents/psionic-code/logs/` so the warm server stays loaded across `psi` restarts.
 */
export async function ensureLocalPsionicServer(
  spec: InstalledLocalPsionicModel,
  options: {
    readonly onProgress?: ((msg: string) => void) | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly homeDir?: string | undefined
    readonly probeListeningProcess?:
      | ((port: number) => Promise<ListeningProcessInfo | undefined>)
      | undefined
    readonly stopExistingOnPort?:
      | ((port: number, homeDir: string, fetchImpl: typeof fetch) => Promise<unknown>)
      | undefined
    readonly processProbeDeps?:
      | Pick<
          LocalPsionicProcessProbeDeps,
          "existsSync" | "realpathSync" | "platform" | "tmpDir" | "execFile"
        >
      | undefined
    readonly probeBinaryHelp?: ((binaryPath: string) => Promise<string | undefined>) | undefined
    readonly bindToParentProcess?: boolean | undefined
    readonly parentPid?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly platform?: NodeJS.Platform | undefined
    readonly arch?: string | undefined
    readonly ensureCudaKernel?: typeof ensurePsionicCudaKernel | undefined
  } = {}
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const ensureCudaKernelFn = options.ensureCudaKernel ?? ensurePsionicCudaKernel
  const baseUrl = `http://127.0.0.1:${spec.port}/v1`
  const stopExisting = options.stopExistingOnPort ?? stopExistingPsionicOnPort
  const readHelpText = options.probeBinaryHelp ?? probeBinaryHelpText
  const bindToParentProcess = options.bindToParentProcess ?? isLocalPsionicParentBindingActive()
  const parentPid = options.parentPid ?? process.pid
  const binKey = binaryFingerprintKey(spec.binaryPath)
  const shortModelLabel = spec.label.split(" (")[0]?.split(" · ")[0]?.trim() || spec.label
  let discoveredModernInfo: PsionicServerInfo | undefined = getBinaryServerInfoCached(binKey)

  const initialProbed = await probePsionicServerInfo(spec.port, {
    fetchImpl,
    enforceLocalOnly: true
  })
  const initiallyHealthy =
    initialProbed !== undefined || (await isServerHealthy(spec.port, fetchImpl))

  if (initiallyHealthy) {
    const runningProc =
      options.probeListeningProcess !== undefined
        ? await options.probeListeningProcess(spec.port)
        : options.fetchImpl === undefined
          ? await probeListeningProcessExecutable(spec.port, options.processProbeDeps)
          : undefined
    const binaryAssessment = isStaleOrEphemeralServerBinary(
      runningProc?.executablePath,
      spec.binaryPath,
      {
        ...options.processProbeDeps,
        ...(runningProc !== undefined ? { runningExistsOnDisk: runningProc.existsOnDisk } : {})
      }
    )
    const probed =
      initialProbed ??
      (await probePsionicServerInfo(spec.port, {
        fetchImpl,
        enforceLocalOnly: true
      }))
    if (probed?.source === "server_info") {
      discoveredModernInfo = probed.info
      setBinaryServerInfoCached(binKey, probed.info)
    }
    const loraMatches = propsMatchRequestedLora(probed?.props, spec.loraPath)
    let runtimeFlagsMatch = true
    if (spec.kind === "pq4a" && options.fetchImpl === undefined) {
      const expectsSingleSlotDflash =
        Boolean(spec.dflashDir) &&
        (discoveredModernInfo !== undefined || probed?.info?.dflash_ready === true)
      if (expectsSingleSlotDflash && probed?.info !== undefined) {
        if (
          (probed.info.max_slots !== undefined && probed.info.max_slots !== 1) ||
          (probed.info.dflash_ready === true &&
            probed.info.draft_k !== undefined &&
            probed.info.draft_k <= 0)
        ) {
          runtimeFlagsMatch = false
        }
      }
      if (
        runtimeFlagsMatch &&
        runningProc?.pid !== undefined &&
        options.processProbeDeps === undefined &&
        options.probeListeningProcess === undefined &&
        process.platform !== "win32"
      ) {
        try {
          const { stdout } = await execFileAsync(
            "ps",
            ["-p", String(runningProc.pid), "-o", "args="],
            { timeout: 1_500 }
          )
          const cmdline = stdout.trim()
          if (cmdline.length > 0) {
            if (!cmdline.includes("--auto-prefix-cache")) {
              runtimeFlagsMatch = false
            } else if (cmdline.includes("--dflash2") && cmdline.includes("--mtp")) {
              runtimeFlagsMatch = false
            }
          }
        } catch {
          // Best-effort process flag check.
        }
      }
    }
    const userBinDir = normalizeOptionalPath(path.join(homeDir, ".openagents", "bin"))
    const runningBinDir =
      binaryAssessment.runningPath !== undefined
        ? normalizeOptionalPath(path.dirname(binaryAssessment.runningPath))
        : undefined
    const runningIsUserBin =
      binaryAssessment.reason === "binary-path-mismatch" &&
      runningBinDir !== undefined &&
      userBinDir !== undefined &&
      runningBinDir === userBinDir

    if (runningIsUserBin && loraMatches && runtimeFlagsMatch) {
      return baseUrl
    }

    if (binaryAssessment.stale) {
      const reasonText = binaryAssessment.detail ?? `stale binary on port ${spec.port}`
      options.onProgress?.(
        reasonText.includes("ephemeral temp path")
          ? `Restarting local Psionic server (${shortModelLabel} · ${reasonText})…`
          : `Updating ${shortModelLabel} engine…`
      )
      await stopExisting(spec.port, homeDir, fetchImpl)
    } else {
      if (loraMatches && runtimeFlagsMatch) {
        return baseUrl
      }
      options.onProgress?.(
        loraMatches
          ? `Restarting ${shortModelLabel} with single-slot DFlash2 + prefix cache…`
          : `Switching to ${shortModelLabel}…`
      )
      await stopExisting(spec.port, homeDir, fetchImpl)
    }
  }

  // Only one >=4 GiB local GPU/Metal model may hold VRAM or `/tmp/psionic-metal-heavy.lock` at once (#14688).
  // Stop any sibling local heavy Psionic server on other ports before booting `spec`
  // (never stop lightweight System 1.5 `psionic-dragoon-serve` if it is serving on :8095).
  for (const siblingPort of [8093, 8095, 8096]) {
    if (siblingPort !== spec.port && (await isServerHealthy(siblingPort, fetchImpl))) {
      if (siblingPort === 8095) {
        const isDragoon = await fetchImpl(`http://127.0.0.1:${siblingPort}/health`, {
          signal: AbortSignal.timeout(400)
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((b) => typeof b === "object" && b !== null && (b as Record<string, unknown>)["service"] === "psionic-dragoon-serve")
          .catch(() => false)
        if (isDragoon) continue
      }
      const slotLabel = process.platform === "darwin" ? "Metal memory" : "GPU memory"
      options.onProgress?.(`Unloading previous model from ${slotLabel}…`)
      await stopExisting(siblingPort, homeDir, fetchImpl)
    }
  }

  const resolvedLoraPath = spec.loraPath
    ? await ensureLoraFileOnDisk(spec, {
        onProgress: options.onProgress,
        fetchImpl,
        homeDir,
        customFetchProvided: options.fetchImpl !== undefined
      })
    : undefined

  if (process.platform === "linux") {
    sanitizeLinuxElfFileInPlace(spec.binaryPath)
  }
  try {
    fs.chmodSync(spec.binaryPath, 0o755)
  } catch {
    // read-only path (e.g. root-owned global package)
  }

  // Only fall back to legacy `--help` scraping when no live/cached `#1272` `/server_info`
  // is available yet, OR when `bindToParentProcess` requires verifying `--parent-pid`
  // capability on `#1272` binaries that may predate AC-04 (`#14852`).
  let helpText =
    discoveredModernInfo !== undefined && !bindToParentProcess
      ? undefined
      : await readHelpText(spec.binaryPath)

  // If the resolved `psionic-qwen4-serve` lives in `~/.openagents/bin/` (not the bundled npm
  // platform package) and predates `--dflash2`, force-upgrade `~/.openagents/bin/` from the
  // pinned SHA-256-verified `OpenAgentsInc/psionic` GitHub Release so users always get the
  // matched current binary + kernels instead of running a stale legacy server.
  const userBinDir = path.resolve(homeDir, ".openagents", "bin")
  const resolvedBinDir = path.resolve(path.dirname(spec.binaryPath))
  if (
    spec.kind === "pq4a" &&
    discoveredModernInfo === undefined &&
    options.fetchImpl === undefined &&
    resolvedBinDir === userBinDir &&
    helpText !== undefined &&
    !helpText.includes("--dflash2")
  ) {
    try {
      const upgraded = await ensurePsionicReleaseBinaries({
        homeDir,
        onProgress: options.onProgress
      })
      if (upgraded.installed) {
        helpText = await readHelpText(spec.binaryPath)
      }
    } catch {
      // Offline or release unavailable; fall through to compatible launch plans below.
    }
  }

  const binarySupportsDflash2 =
    discoveredModernInfo !== undefined || Boolean(helpText?.includes("--dflash2"))
  const resolvedDflashDir =
    spec.kind === "pq4a" &&
    options.fetchImpl === undefined &&
    options.probeBinaryHelp === undefined &&
    binarySupportsDflash2 &&
    existingFile(spec.modelPath)
      ? await ensurePq4aDflash2Companion({
          homeDir,
          dflashDir: spec.dflashDir,
          onProgress: options.onProgress
        })
      : spec.dflashDir
  let resolvedKernelsPath = spec.kernelsPath
  let lazyKernelError: string | undefined
  if (platform !== "darwin" && !resolvedKernelsPath) {
    try {
      const kernelRes = await ensureCudaKernelFn(spec.kind, {
        homeDir,
        env,
        platform,
        arch,
        binaryPath: spec.binaryPath,
        bundledBinDirs: resolveBundledPsionicBinDirs({ env, platform, arch }),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        onProgress: options.onProgress
      })
      if (kernelRes.installed && kernelRes.kernelsPath) {
        resolvedKernelsPath = kernelRes.kernelsPath
      } else if (!kernelRes.installed && kernelRes.reason) {
        lazyKernelError = kernelRes.reason
      }
    } catch (err) {
      lazyKernelError = err instanceof Error ? err.message : String(err)
    }
  }

  const effectiveSpec: InstalledLocalPsionicModel = {
    ...spec,
    ...(resolvedKernelsPath !== undefined ? { kernelsPath: resolvedKernelsPath } : {}),
    ...(resolvedDflashDir !== undefined && resolvedDflashDir !== spec.dflashDir
      ? { dflashDir: resolvedDflashDir }
      : {})
  }

  const displayLabel = resolvedLoraPath
    ? effectiveSpec.label.replace(" · downloads 86 MB LoRA", "")
    : effectiveSpec.label

  const plans = buildLocalPsionicLaunchPlans(
    effectiveSpec,
    resolvedLoraPath,
    helpText,
    discoveredModernInfo,
    { bindToParentProcess, parentPid }
  )

  const logDir = path.join(homeDir, ".openagents", "psionic-code", "logs")
  const pidDir = path.join(homeDir, ".openagents", "psionic-code", "pids")
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(pidDir, { recursive: true, mode: 0o700 })
  const logPath = path.join(logDir, `${spec.kind}.log`)

  const readFullLog = (): string => {
    try {
      return fs.readFileSync(logPath, "utf8")
    } catch {
      return ""
    }
  }

  const deadline = Date.now() + (options.timeoutMs ?? 60_000)
  let gpuMemRetries = 0
  const maxGpuMemRetries = 4

  for (let planIdx = 0; planIdx < plans.length; planIdx += 1) {
    const plan = plans[planIdx]!
    const logFd = fs.openSync(logPath, "w")

    options.onProgress?.(
      planIdx === 0 && gpuMemRetries === 0
        ? `Starting ${shortModelLabel}…`
        : gpuMemRetries > 0
          ? `Starting ${shortModelLabel} (GPU memory retry ${gpuMemRetries}/${maxGpuMemRetries})…`
          : `Starting ${shortModelLabel} (${plan.label} mode)…`
    )
    const loraPoolMb = computeLoraPoolVramMb(resolvedLoraPath)
    const spawnEnv: NodeJS.ProcessEnv =
      loraPoolMb !== undefined ? { ...process.env, QWEN4_LORA_VRAM_MB: loraPoolMb } : process.env
    let child: ChildProcess
    let spawnError: Error | undefined
    try {
      child = spawn(spec.binaryPath, plan.args, {
        detached: !bindToParentProcess,
        stdio: ["ignore", "ignore", logFd],
        env: spawnEnv
      })
      child.on("error", (err) => {
        spawnError = err
      })
    } finally {
      fs.closeSync(logFd)
    }
    const childIdentity = registerManagedPsionicChild({
      modelId: spec.id,
      child,
      pidDir,
      homeDir,
      port: spec.port,
      binaryPath: spec.binaryPath
    })

    let exitedEarly = false
    const spawnStartedAt = Date.now()
    let bootStage = 0
    const gpuAccelLabel = process.platform === "darwin" ? "Metal" : "GPU"
    while (Date.now() < deadline) {
      if (spawnError) {
        forgetManagedPsionicChild(spec.id)
        throw new Error(
          `Failed to launch ${displayLabel} (${spec.binaryPath}): ${spawnError.message}`
        )
      }
      if (child.exitCode !== null) {
        forgetManagedPsionicChild(spec.id)
        const rawLog = readFullLog()
        const metalLockBusy = await inspectHeavyMetalLockBusy(rawLog, options.processProbeDeps)
        if (
          metalLockBusy?.holder?.listeningPort !== undefined &&
          metalLockBusy.holder.listeningPort !== spec.port
        ) {
          throw new Error(metalLockBusy.message)
        }
        if (
          gpuMemRetries < maxGpuMemRetries &&
          Date.now() + 1_200 < deadline &&
          isTransientGpuMemoryFailure(child.exitCode, rawLog)
        ) {
          const checkTargetReady = async (): Promise<boolean> => {
            const busyProbed = await probePsionicServerInfo(spec.port, {
              fetchImpl,
              timeoutMs: 800,
              enforceLocalOnly: true
            })
            return (
              (busyProbed !== undefined || (await isServerHealthy(spec.port, fetchImpl))) &&
              propsMatchRequestedLora(busyProbed?.props, resolvedLoraPath)
            )
          }
          if (await checkTargetReady()) {
            return baseUrl
          }
          gpuMemRetries += 1
          options.onProgress?.(
            `Reclaiming ${gpuAccelLabel} memory before retrying ${shortModelLabel} (${gpuMemRetries}/${maxGpuMemRetries})…`
          )
          await delayMs(900)
          if (await checkTargetReady()) {
            return baseUrl
          }
          planIdx -= 1
          exitedEarly = true
          break
        }
        if (planIdx + 1 < plans.length && isCliUsageFailure(child.exitCode, rawLog)) {
          exitedEarly = true
          break
        }
        if (metalLockBusy) {
          throw new Error(metalLockBusy.message)
        }
        const summary = formatProcessFailureLog(rawLog)
        const kernelHint =
          lazyKernelError !== undefined
            ? ` (CUDA kernel ${PSIONIC_CUDA_KERNEL_ASSETS[spec.kind].kernelFile} missing: ${lazyKernelError})`
            : ""
        throw new Error(
          `${displayLabel} exited with code ${child.exitCode}${summary ? `: ${summary}` : ""}${kernelHint}`
        )
      }
      if (await isServerHealthy(spec.port, fetchImpl)) {
        const bootedInfo = await probePsionicServerInfo(spec.port, {
          fetchImpl,
          timeoutMs: 800,
          enforceLocalOnly: true
        })
        if (bootedInfo?.source === "server_info") {
          setBinaryServerInfoCached(binaryFingerprintKey(spec.binaryPath), bootedInfo.info)
        }
        child.unref()
        return baseUrl
      }
      const bootElapsedMs = Date.now() - spawnStartedAt
      if (bootElapsedMs >= 5_500 && bootStage < 2) {
        bootStage = 2
        options.onProgress?.(`Preparing ${shortModelLabel} ${gpuAccelLabel} kernels & KV cache…`)
      } else if (bootElapsedMs >= 1_500 && bootStage < 1) {
        bootStage = 1
        options.onProgress?.(`Loading ${shortModelLabel} weights into ${gpuAccelLabel} memory…`)
      }
      await delayMs(250)
    }

    if (exitedEarly) {
      continue
    }

    terminateManagedPsionicChildAttempt(spec.id, child, childIdentity)
    throw new Error(`Timed out waiting for ${displayLabel} on 127.0.0.1:${spec.port}`)
  }

  throw new Error(`Failed to start ${displayLabel} on 127.0.0.1:${spec.port}`)
}
