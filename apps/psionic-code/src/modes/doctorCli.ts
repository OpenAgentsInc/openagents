/**
 * Local-Psionic `/doctor` health-check engine & CLI runner (`R2-11`) for Psionic Code v0.2.
 *
 * Strictly local-Psionic-only (zero cloud, zero third-party LLM servers):
 * 1. Local Psionic server binaries & installed on-disk model packs
 * 2. Local Psionic loopback serving ports (`:8093`, `:18794`, `:8091`, `:8090`, `:8081`, `:18197`)
 * 3. Decision-8B local loopback daemon (`:8094` / `OA_PSIONIC_DECISION_URL`)
 * 4. `ripgrep` (`rg`) availability
 * 5. `git` availability & workspace repository state
 * 6. Settings cascade & local managed-policy JSON validity
 * 7. User keybindings JSON & conflict/shadowing validity
 * 8. MCP config files & live server health
 * 9. Workspace/user instruction file (`AGENTS.md`/`CLAUDE.md`) sizes
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import * as Effect from "effect/Effect"
import {
  LARGE_INSTRUCTION_ADVISORY_CHARS,
  discoverWorkspaceInstructions
} from "../chat/instructions.ts"
import { resolveBundledPsionicBinDirs } from "@openagentsinc/agent/sidecars/binaryResolver.ts"
import {
  ModelProfileStore,
  type ModelQualificationReceipt
} from "@openagentsinc/agent/sidecars/modelProfileStore.ts"
import { ModelQualificationService } from "@openagentsinc/agent/sidecars/qualification/runner.ts"
import {
  auditSidecarConfinement,
  discoverInstalledLocalPsionicModels,
  formatPsionicResidencySummary,
  isEphemeralTempPath,
  isStaleOrEphemeralServerBinary,
  probeListeningProcessExecutable,
  probePsionicServerInfo,
  type ListeningProcessInfo,
  type LocalPsionicProcessProbeDeps,
  type PsionicServerInfo,
  type SidecarConfinementAuditResult
} from "../chat/localPsionic.ts"
import type { McpServerState } from "../mcp/client.ts"
import { validateHooksInSettingsJson } from "../hooks/schema.ts"
import { mcpConfigPathForScope } from "./mcpCli.ts"
import { resolveDefaultManagedSettingsDir } from "../policy/managedPolicy.ts"
import {
  readSettingsFile,
  resolvePsionicConfigDir,
  type SettingsLayerName
} from "../runtime/settingsCascade.ts"
import {
  formatHostMemoryStatusLine,
  inspectHostMemoryStatusSnapshot,
  type HostMemoryGuardSnapshot
} from "../runtime/hostMemoryGuard.ts"
import { loadUserKeybindings } from "../tui/keymap.ts"
import {
  buildZeratulDoctorCheck,
  probeZeratulThreeTierStack
} from "../tui/zeratulDiagnostics.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

const execFileAsync = promisify(execFile)

export type DoctorCheckStatus = "pass" | "warn" | "fail"

export type DoctorCheckCategory = "runtime" | "tools" | "config" | "extensibility" | "workspace"

export interface DoctorCheckResult {
  readonly id: string
  readonly title: string
  readonly category: DoctorCheckCategory
  readonly status: DoctorCheckStatus
  readonly summary: string
  readonly detail?: string | undefined
  readonly fix?: string | undefined
  readonly durationMs: number
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface DoctorReportCounts {
  readonly pass: number
  readonly warn: number
  readonly fail: number
  readonly total: number
}

export interface DoctorReport {
  readonly ok: boolean
  readonly version: string
  readonly cwd: string
  readonly generatedAt: string
  readonly durationMs: number
  readonly counts: DoctorReportCounts
  readonly checks: ReadonlyArray<DoctorCheckResult>
  readonly memoryPressure?: HostMemoryGuardSnapshot | undefined
}

export interface DoctorExecResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

export type DoctorExecImpl = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly timeoutMs: number }
) => Promise<DoctorExecResult>

export interface LocalPsionicPortSpec {
  readonly name: string
  readonly provider: string
  readonly port: number
  readonly baseUrl: string
  readonly expectedBinaryName: string
}

export const LOCAL_PSIONIC_SERVING_PORTS: ReadonlyArray<LocalPsionicPortSpec> = [
  {
    name: "PQ4A",
    provider: "psionic-pq4a",
    port: 8093,
    baseUrl: "http://127.0.0.1:8093",
    expectedBinaryName: "psionic-qwen4-serve"
  },
  {
    name: "Mistral 5 Nano",
    provider: "psionic-nemochonk",
    port: 8095,
    baseUrl: "http://127.0.0.1:8095",
    expectedBinaryName: "psionic-nemochonk-serve"
  },
  {
    name: "Muse Glimmer 1.5",
    provider: "psionic-glimmer",
    port: 8096,
    baseUrl: "http://127.0.0.1:8096",
    expectedBinaryName: "psionic-glimmer-serve"
  }
]

export const LOCAL_PSIONIC_BINARY_NAMES = ["psionic-qwen4-serve"] as const

export const DEFAULT_DOCTOR_PROBE_TIMEOUT_MS = 450
export const DEFAULT_DOCTOR_EXEC_TIMEOUT_MS = 2_500
export const TOTAL_INSTRUCTIONS_WARNING_CHARS = 60_000

export interface RunDoctorChecksOptions {
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly execImpl?: DoctorExecImpl | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly execTimeoutMs?: number | undefined
  readonly binaryDirs?: ReadonlyArray<string> | undefined
  readonly managedSettingsDir?: string | undefined
  readonly trustWorkspace?: boolean | undefined
  readonly mcpServers?: ReadonlyArray<McpServerState> | undefined
  readonly largeInstructionAdvisoryChars?: number | undefined
  readonly probeListeningProcess?:
    | ((port: number) => Promise<ListeningProcessInfo | undefined>)
    | undefined
  readonly processProbeDeps?:
    | Pick<LocalPsionicProcessProbeDeps, "existsSync" | "realpathSync" | "platform" | "tmpDir">
    | undefined
  readonly strictConfinement?: boolean | undefined
  readonly qualifyLive?: boolean | undefined
}

export { ModelQualificationService }

async function defaultExecImpl(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly timeoutMs: number }
): Promise<DoctorExecResult> {
  try {
    const res = await execFileAsync(command, [...args], {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      encoding: "utf8",
      maxBuffer: 256 * 1024
    })
    return {
      ok: true,
      stdout: String(res.stdout ?? "").trim(),
      stderr: String(res.stderr ?? "").trim(),
      code: 0
    }
  } catch (err) {
    const e = err as {
      readonly code?: number | string | undefined
      readonly stdout?: string | Buffer | undefined
      readonly stderr?: string | Buffer | undefined
      readonly message?: string | undefined
    }
    return {
      ok: false,
      stdout: typeof e.stdout === "string" ? e.stdout.trim() : "",
      stderr:
        typeof e.stderr === "string" && e.stderr.trim().length > 0
          ? e.stderr.trim()
          : (e.message ?? String(err)),
      code: typeof e.code === "number" ? e.code : 1
    }
  }
}

function isExecutableFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath)
    if (!st.isFile()) return false
    if (process.platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function findBinaryInDirs(
  binaryName: string,
  dirs: ReadonlyArray<string>,
  platform: NodeJS.Platform
): string | undefined {
  const candidates = platform === "win32" ? [`${binaryName}.exe`, binaryName] : [binaryName]
  for (const dir of dirs) {
    if (!dir || dir.trim().length === 0) continue
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate)
      if (isExecutableFile(fullPath)) {
        return fullPath
      }
    }
  }
  return undefined
}

function resolveBinarySearchDirs(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
  extraDirs?: ReadonlyArray<string>
): ReadonlyArray<string> {
  const seen = new Set<string>()
  const out: Array<string> = []
  const add = (dir: string | undefined): void => {
    const clean = dir?.trim()
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    out.push(clean)
  }
  if (extraDirs) {
    for (const d of extraDirs) add(d)
  }
  for (const d of resolveBundledPsionicBinDirs({ env: env as NodeJS.ProcessEnv })) {
    add(d)
  }
  add(path.join(homeDir, ".openagents", "bin"))
  const pathEnv = env["PATH"] ?? ""
  for (const seg of pathEnv.split(path.delimiter)) {
    add(seg)
  }
  return out
}

async function probeLoopbackJson(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{
  readonly ok: boolean
  readonly status?: number | undefined
  readonly body?: unknown
}> {
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) {
      return { ok: false, status: res.status }
    }
    const text = await res.text()
    try {
      return { ok: true, status: res.status, body: JSON.parse(text) }
    } catch {
      return { ok: true, status: res.status, body: text }
    }
  } catch {
    return { ok: false }
  }
}

async function checkPsionicBinaries(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  binaryDirs?: ReadonlyArray<string>
): Promise<DoctorCheckResult> {
  const startedAt = Date.now()
  const dirs = resolveBinarySearchDirs(homeDir, env, binaryDirs)
  const foundBinaries: Array<{ readonly name: string; readonly path: string }> = []
  const missingBinaries: Array<string> = []

  for (const name of LOCAL_PSIONIC_BINARY_NAMES) {
    const located = findBinaryInDirs(name, dirs, platform)
    if (located) {
      foundBinaries.push({ name, path: located })
    } else {
      missingBinaries.push(name)
    }
  }

  let installedModels: ReadonlyArray<{ readonly id: string; readonly kind: string }> = []
  try {
    installedModels = discoverInstalledLocalPsionicModels(homeDir, env as NodeJS.ProcessEnv).map(
      (m) => ({ id: m.id, kind: m.kind })
    )
  } catch {
    installedModels = []
  }

  const durationMs = Date.now() - startedAt
  if (foundBinaries.length > 0 && installedModels.length > 0) {
    return {
      id: "psionic-binaries",
      title: "Local Psionic Binaries & Models",
      category: "runtime",
      status: "pass",
      summary: `${foundBinaries.length}/${LOCAL_PSIONIC_BINARY_NAMES.length} binaries, ${installedModels.length} local model pack(s)`,
      detail: [
        `Binaries: ${foundBinaries.map((b) => `${b.name} (${b.path})`).join(", ")}`,
        `Models: ${installedModels.map((m) => m.id).join(", ")}`
      ].join("\n"),
      durationMs,
      metadata: { foundBinaries, missingBinaries, installedModels }
    }
  }

  if (foundBinaries.length > 0 || installedModels.length > 0) {
    return {
      id: "psionic-binaries",
      title: "Local Psionic Binaries & Models",
      category: "runtime",
      status: "warn",
      summary: `${foundBinaries.length}/${LOCAL_PSIONIC_BINARY_NAMES.length} binaries, ${installedModels.length} local model pack(s)`,
      detail:
        missingBinaries.length > 0
          ? `Missing binaries: ${missingBinaries.join(", ")}`
          : "No local model packs discovered under ~/.openagents/models/",
      fix: "Run 'psionic-code setup' or 'psionic-code models install pq4a'.",
      durationMs,
      metadata: { foundBinaries, missingBinaries, installedModels }
    }
  }

  return {
    id: "psionic-binaries",
    title: "Local Psionic Binaries & Models",
    category: "runtime",
    status: "warn",
    summary: "No local Psionic binaries or model packs found",
    detail: `Searched ${path.join(homeDir, ".openagents", "bin")} and PATH for ${LOCAL_PSIONIC_BINARY_NAMES.join(", ")}.`,
    fix: "Run 'psionic-code setup' to install local Psionic binaries and PQ4A weights.",
    durationMs,
    metadata: { foundBinaries, missingBinaries, installedModels }
  }
}

async function checkPsionicServingPorts(
  fetchImpl: typeof fetch,
  timeoutMs: number,
  options: {
    readonly expectedBinaryPath?: string | undefined
    readonly expectedBinaryPathsByPort?: Readonly<Record<number, string | undefined>> | undefined
    readonly probeListeningProcess?:
      | ((port: number) => Promise<ListeningProcessInfo | undefined>)
      | undefined
    readonly processProbeDeps?:
      | Pick<LocalPsionicProcessProbeDeps, "existsSync" | "realpathSync" | "platform" | "tmpDir">
      | undefined
    readonly allowDefaultProcessProbe: boolean
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly strictConfinement?: boolean | undefined
  }
): Promise<DoctorCheckResult> {
  const startedAt = Date.now()
  const probes = await Promise.all(
    LOCAL_PSIONIC_SERVING_PORTS.map(async (spec) => {
      let reachable = false
      let modelIds: ReadonlyArray<string> = []
      let serverInfo: PsionicServerInfo | undefined
      const modelsProbe = await probeLoopbackJson(`${spec.baseUrl}/v1/models`, fetchImpl, timeoutMs)
      if (modelsProbe.ok) {
        const rawData =
          typeof modelsProbe.body === "object" &&
          modelsProbe.body !== null &&
          Array.isArray((modelsProbe.body as { readonly data?: unknown }).data)
            ? (modelsProbe.body as { readonly data: ReadonlyArray<{ readonly id?: string }> }).data
            : []
        modelIds = rawData
          .map((m) => (typeof m?.id === "string" ? m.id : ""))
          .filter((id) => id.length > 0)
        reachable = true
      } else if (spec.port === 8093) {
        const propsProbe = await probeLoopbackJson(`${spec.baseUrl}/props`, fetchImpl, timeoutMs)
        if (propsProbe.ok) {
          reachable = true
        }
      }
      const probedServer = await probePsionicServerInfo(spec.baseUrl, {
        fetchImpl,
        timeoutMs,
        enforceLocalOnly: true
      }).catch(() => undefined)
      if (probedServer) {
        serverInfo = probedServer.info
        reachable = true
      }
      if (!reachable) {
        return {
          spec,
          reachable: false,
          modelIds: [] as ReadonlyArray<string>,
          serverInfo: undefined as PsionicServerInfo | undefined,
          proc: undefined as ListeningProcessInfo | undefined,
          staleReason: undefined as string | undefined,
          staleDetail: undefined as string | undefined
        }
      }
      const proc =
        options.probeListeningProcess !== undefined
          ? await options.probeListeningProcess(spec.port)
          : options.allowDefaultProcessProbe
            ? await probeListeningProcessExecutable(spec.port, options.processProbeDeps)
            : undefined

      let staleReason: string | undefined
      let staleDetail: string | undefined
      const portExpectedBinary =
        options.expectedBinaryPathsByPort?.[spec.port] ??
        (spec.port === 8093 ? options.expectedBinaryPath : undefined)
      if (proc) {
        if (portExpectedBinary) {
          const assessment = isStaleOrEphemeralServerBinary(
            proc.executablePath,
            portExpectedBinary,
            {
              ...options.processProbeDeps,
              runningExistsOnDisk: proc.existsOnDisk
            }
          )
          if (assessment.stale) {
            staleReason = assessment.reason
            staleDetail = assessment.detail
          }
        } else if (!proc.existsOnDisk) {
          staleReason = "deleted-binary"
          staleDetail = `running binary no longer exists on disk (${proc.executablePath})`
        } else if (isEphemeralTempPath(proc.executablePath, options.processProbeDeps)) {
          staleReason = "ephemeral-temp-path"
          staleDetail = `running from ephemeral temp path (${proc.executablePath})`
        }
      }
      return { spec, reachable: true, modelIds, serverInfo, proc, staleReason, staleDetail }
    })
  )

  const live = probes.filter((p) => p.reachable)
  const durationMs = Date.now() - startedAt

  if (live.length > 0) {
    const staleLive = live.filter((p) => p.staleReason !== undefined)
    const liveWithConfinement = live.map((p) => ({
      ...p,
      confinement: auditSidecarConfinement(p.serverInfo, {
        port: p.spec.port,
        providerName: p.spec.provider,
        expectedBinaryName: p.spec.expectedBinaryName,
        strictConfinement: options.strictConfinement,
        env: options.env
      })
    }))
    const confinementWarnings = liveWithConfinement.filter((p) => p.confinement.status === "warn")
    const liveSummary = liveWithConfinement
      .map((p) => {
        const modelsPart = p.modelIds.length > 0 ? ` [${p.modelIds.slice(0, 2).join(", ")}]` : ""
        const resSummary = formatPsionicResidencySummary(p.serverInfo)
        const resPart = resSummary ? ` (${resSummary})` : ""
        return `:${p.spec.port} ${p.spec.name}${modelsPart}${resPart}`
      })
      .join(", ")
    const detailLines: Array<string> = []
    for (const p of liveWithConfinement) {
      if (p.proc !== undefined) {
        const base = `:${p.spec.port} PID ${p.proc.pid} → ${p.proc.executablePath}`
        detailLines.push(p.staleDetail ? `${base} (WARNING: ${p.staleDetail})` : base)
      }
      if (
        p.serverInfo &&
        (p.serverInfo.gpu_resident_bytes !== undefined ||
          p.serverInfo.host_anon_bytes !== undefined ||
          p.serverInfo.peak_footprint_bytes !== undefined ||
          p.serverInfo.in_flight_requests !== undefined ||
          p.serverInfo.draining !== undefined)
      ) {
        const kvParts: Array<string> = []
        if (p.serverInfo.gpu_resident_bytes !== undefined) {
          kvParts.push(`gpu_resident_bytes=${p.serverInfo.gpu_resident_bytes}`)
        }
        if (p.serverInfo.host_anon_bytes !== undefined) {
          kvParts.push(`host_anon_bytes=${p.serverInfo.host_anon_bytes}`)
        }
        if (p.serverInfo.peak_footprint_bytes !== undefined) {
          kvParts.push(`peak_footprint_bytes=${p.serverInfo.peak_footprint_bytes}`)
        }
        if (p.serverInfo.in_flight_requests !== undefined) {
          kvParts.push(`in_flight_requests=${p.serverInfo.in_flight_requests}`)
        }
        if (p.serverInfo.draining !== undefined) {
          kvParts.push(`draining=${String(p.serverInfo.draining)}`)
        }
        if (p.serverInfo.kernel_cache_timeout_fallbacks !== undefined) {
          kvParts.push(
            `kernel_cache_timeout_fallbacks=${Math.max(0, Math.trunc(p.serverInfo.kernel_cache_timeout_fallbacks))}`
          )
        }
        detailLines.push(`:${p.spec.port} residency: ${kvParts.join(" · ")}`)
      }
      if (p.confinement.detailLine) {
        detailLines.push(p.confinement.detailLine)
      }
    }

    const buildPortMetadata = (
      p: (typeof liveWithConfinement)[number]
    ): Record<string, unknown> => ({
      port: p.spec.port,
      provider: p.spec.provider,
      models: p.modelIds,
      ...(p.proc ? { pid: p.proc.pid, binaryPath: p.proc.executablePath } : {}),
      ...(p.staleReason ? { staleReason: p.staleReason } : {}),
      ...(p.serverInfo?.gpu_resident_bytes !== undefined
        ? { gpuResidentBytes: p.serverInfo.gpu_resident_bytes }
        : {}),
      ...(p.serverInfo?.host_anon_bytes !== undefined
        ? { hostAnonBytes: p.serverInfo.host_anon_bytes }
        : {}),
      ...(p.serverInfo?.peak_footprint_bytes !== undefined
        ? { peakFootprintBytes: p.serverInfo.peak_footprint_bytes }
        : {}),
      ...(p.serverInfo?.in_flight_requests !== undefined
        ? { inFlightRequests: p.serverInfo.in_flight_requests }
        : {}),
      ...(p.serverInfo?.draining !== undefined ? { draining: p.serverInfo.draining } : {}),
      ...(p.serverInfo?.kernel_cache_timeout_fallbacks !== undefined
        ? {
            kernelCacheTimeoutFallbacks: Math.max(
              0,
              Math.trunc(p.serverInfo.kernel_cache_timeout_fallbacks)
            )
          }
        : {}),
      ...(p.confinement.confined !== null
        ? {
            sandbox: {
              confined: p.confinement.confined,
              mechanism: p.confinement.mechanism,
              trustManifestSha256: p.confinement.trustManifestSha256
            }
          }
        : {}),
      confinement: p.confinement satisfies SidecarConfinementAuditResult
    })

    if (staleLive.length > 0) {
      const firstStale = staleLive[0]!
      const staleExpectedBin =
        options.expectedBinaryPathsByPort?.[firstStale.spec.port] ??
        (firstStale.spec.port === 8093 ? options.expectedBinaryPath : undefined)
      const pidHint = firstStale.proc ? ` (PID ${firstStale.proc.pid})` : ""
      return {
        id: "psionic-ports",
        title: "Local Psionic Loopback Servers",
        category: "runtime",
        status: "warn",
        summary: `${live.length} live local server(s), stale binary on :${firstStale.spec.port}: ${firstStale.staleReason}`,
        detail: detailLines.join("\n"),
        fix: staleExpectedBin
          ? `Restart psionic-code or stop stale server${pidHint} so :${firstStale.spec.port} launches ${staleExpectedBin}.`
          : `Stop stale server${pidHint} on :${firstStale.spec.port} and relaunch from ~/.openagents/bin/${firstStale.spec.expectedBinaryName}.`,
        durationMs,
        metadata: {
          livePorts: liveWithConfinement.map(buildPortMetadata)
        }
      }
    }

    if (confinementWarnings.length > 0) {
      const firstWarn = confinementWarnings[0]!.confinement
      return {
        id: "psionic-ports",
        title: "Local Psionic Loopback Servers",
        category: "runtime",
        status: "warn",
        summary: `${live.length} live local server(s) (${liveSummary}) — ${firstWarn.warningReason ?? "unconfined sidecar"}`,
        detail: detailLines.join("\n"),
        ...(firstWarn.remediation ? { fix: firstWarn.remediation } : {}),
        durationMs,
        metadata: {
          livePorts: liveWithConfinement.map(buildPortMetadata)
        }
      }
    }

    return {
      id: "psionic-ports",
      title: "Local Psionic Loopback Servers",
      category: "runtime",
      status: "pass",
      summary: `${live.length} live local server(s): ${liveSummary}`,
      ...(detailLines.length > 0 ? { detail: detailLines.join("\n") } : {}),
      durationMs,
      metadata: {
        livePorts: liveWithConfinement.map(buildPortMetadata)
      }
    }
  }

  return {
    id: "psionic-ports",
    title: "Local Psionic Loopback Servers",
    category: "runtime",
    status: "warn",
    summary: "No local Psionic inference server responding on loopback ports",
    detail: `Checked ${LOCAL_PSIONIC_SERVING_PORTS.map((p) => `127.0.0.1:${p.port}`).join(", ")}.`,
    fix: "Start a local Psionic server (e.g. psionic-qwen4-serve on 127.0.0.1:8093) or run 'psionic-code setup'.",
    durationMs,
    metadata: { livePorts: [] }
  }
}

async function checkRipgrep(
  cwd: string,
  execImpl: DoctorExecImpl,
  timeoutMs: number
): Promise<DoctorCheckResult> {
  const startedAt = Date.now()
  const res = await execImpl("rg", ["--version"], { cwd, timeoutMs })
  const durationMs = Date.now() - startedAt
  if (res.ok) {
    const firstLine = res.stdout.split(/\r?\n/)[0]?.trim() || "ripgrep available"
    return {
      id: "ripgrep",
      title: "ripgrep (rg)",
      category: "tools",
      status: "pass",
      summary: firstLine,
      durationMs
    }
  }
  return {
    id: "ripgrep",
    title: "ripgrep (rg)",
    category: "tools",
    status: "fail",
    summary: "ripgrep (`rg`) not found in PATH",
    detail: res.stderr || "Required for fast grep and gitignore-aware glob tools.",
    fix: "Install ripgrep (e.g. `brew install ripgrep` on macOS or `apt install ripgrep` on Linux).",
    durationMs
  }
}

async function checkGit(
  cwd: string,
  execImpl: DoctorExecImpl,
  timeoutMs: number
): Promise<DoctorCheckResult> {
  const startedAt = Date.now()
  const versionRes = await execImpl("git", ["--version"], { cwd, timeoutMs })
  if (!versionRes.ok) {
    return {
      id: "git",
      title: "Git",
      category: "tools",
      status: "fail",
      summary: "git not found in PATH",
      detail: versionRes.stderr || "Git is required for checkpoints, rewind, and worktrees.",
      fix: "Install Git and ensure `git` is available in PATH.",
      durationMs: Date.now() - startedAt
    }
  }
  const versionLine = versionRes.stdout.split(/\r?\n/)[0]?.trim() || "git available"
  const repoRes = await execImpl("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeoutMs })
  const durationMs = Date.now() - startedAt
  if (!repoRes.ok) {
    return {
      id: "git",
      title: "Git",
      category: "tools",
      status: "warn",
      summary: `${versionLine} (current directory is not a Git repository)`,
      detail: `Worktree and git-diff features are inactive outside a Git repository (${cwd}).`,
      durationMs
    }
  }
  const branch = repoRes.stdout.split(/\r?\n/)[0]?.trim() || "HEAD"
  return {
    id: "git",
    title: "Git",
    category: "tools",
    status: "pass",
    summary: `${versionLine} · branch ${branch}`,
    durationMs,
    metadata: { version: versionLine, branch }
  }
}

function checkSettingsAndManagedPolicy(
  cwd: string,
  homeDir: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  managedSettingsDir?: string
): DoctorCheckResult {
  const startedAt = Date.now()
  const targets: Array<{ readonly filePath: string; readonly layer: SettingsLayerName }> = [
    { filePath: path.join(homeDir, ".openagents", "psionic-code", "settings.json"), layer: "user" },
    { filePath: path.join(cwd, ".openagents", "settings.json"), layer: "project" },
    { filePath: path.join(cwd, ".psionic", "settings.json"), layer: "project" },
    { filePath: path.join(cwd, ".psionic", "settings.local.json"), layer: "local" }
  ]

  const managedDir = managedSettingsDir ?? resolveDefaultManagedSettingsDir(platform, env)
  const managedFiles = [
    path.join(managedDir, "managed-settings.json"),
    path.join(managedDir, "policy.json")
  ]

  const errors: Array<string> = []
  const warnings: Array<string> = []
  const validFiles: Array<string> = []

  for (const target of targets) {
    const res = readSettingsFile(target.filePath, target.layer)
    if (!res.exists) continue
    if (!res.ok) {
      errors.push(`${target.filePath}: ${res.warning?.message ?? "invalid settings JSON"}`)
    } else {
      validFiles.push(target.filePath)
      if (res.warning) {
        warnings.push(`${target.filePath}: ${res.warning.message}`)
      }
      try {
        const raw = fs.readFileSync(target.filePath, "utf8")
        for (const hookWarning of validateHooksInSettingsJson(raw, target.filePath)) {
          warnings.push(hookWarning)
        }
      } catch {
        // Already read by readSettingsFile; ignore transient read error here.
      }
    }
  }

  for (const mFile of managedFiles) {
    if (!fs.existsSync(mFile)) continue
    try {
      const raw = fs.readFileSync(mFile, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        errors.push(`${mFile}: managed policy root must be a JSON object`)
      } else {
        validFiles.push(mFile)
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      errors.push(`${mFile}: malformed managed policy JSON (${detail})`)
    }
  }

  const durationMs = Date.now() - startedAt
  if (errors.length > 0) {
    return {
      id: "settings-policy",
      title: "Settings & Managed Policy JSON",
      category: "config",
      status: "fail",
      summary: `${errors.length} invalid settings/policy file(s)`,
      detail: errors.join("\n"),
      fix: "Fix the malformed JSON syntax in the reported settings or managed policy file.",
      durationMs,
      metadata: { validFiles, errors, warnings }
    }
  }
  if (warnings.length > 0) {
    return {
      id: "settings-policy",
      title: "Settings & Managed Policy JSON",
      category: "config",
      status: "warn",
      summary: `${validFiles.length} file(s) loaded with ${warnings.length} warning(s)`,
      detail: warnings.join("\n"),
      fix: "Review and fix the reported settings or hook entries (hook groups use {\"matcher\":\"\",\"hooks\":[{\"type\":\"command\",\"command\":\"...\"}]}).",
      durationMs,
      metadata: { validFiles, warnings }
    }
  }
  return {
    id: "settings-policy",
    title: "Settings & Managed Policy JSON",
    category: "config",
    status: "pass",
    summary:
      validFiles.length > 0
        ? `${validFiles.length} settings/policy file(s) valid`
        : "Using clean default settings (no overrides on disk)",
    durationMs,
    metadata: { validFiles }
  }
}

function checkKeybindings(homeDir: string): DoctorCheckResult {
  const startedAt = Date.now()
  const loaded = loadUserKeybindings(homeDir)
  const durationMs = Date.now() - startedAt

  if (!loaded.exists) {
    return {
      id: "keybindings",
      title: "Keybindings",
      category: "config",
      status: "pass",
      summary: "Default keybindings active",
      durationMs,
      metadata: { filePath: loaded.filePath, exists: false }
    }
  }

  const parseFailures = loaded.warnings.filter(
    (w) => w.code === "malformed_json" || w.code === "read_error"
  )
  if (parseFailures.length > 0) {
    return {
      id: "keybindings",
      title: "Keybindings",
      category: "config",
      status: "fail",
      summary: `${parseFailures.length} keybindings parse error(s) in ${loaded.filePath}`,
      detail: parseFailures.map((w) => w.message).join("\n"),
      fix: `Fix JSON syntax in ${loaded.filePath} or run '/keybindings' to inspect bindings.`,
      durationMs,
      metadata: { filePath: loaded.filePath, warnings: loaded.warnings }
    }
  }

  if (loaded.warnings.length > 0) {
    return {
      id: "keybindings",
      title: "Keybindings",
      category: "config",
      status: "warn",
      summary: `${loaded.overrides.length} override(s) with ${loaded.warnings.length} warning(s)`,
      detail: loaded.warnings.map((w) => `[${w.code}] ${w.message}`).join("\n"),
      fix: `Review conflicting or unknown bindings in ${loaded.filePath}.`,
      durationMs,
      metadata: { filePath: loaded.filePath, warnings: loaded.warnings }
    }
  }

  return {
    id: "keybindings",
    title: "Keybindings",
    category: "config",
    status: "pass",
    summary: `${loaded.overrides.length} custom override(s) valid`,
    durationMs,
    metadata: { filePath: loaded.filePath, count: loaded.overrides.length }
  }
}

function checkMcpConfigAndHealth(
  cwd: string,
  homeDir: string,
  mcpServers?: ReadonlyArray<McpServerState>
): DoctorCheckResult {
  const startedAt = Date.now()
  const configPaths = [
    ...new Set([
      mcpConfigPathForScope("local", { cwd, homeDir }),
      path.join(resolvePsionicConfigDir({ homeDir }), "mcp.json"),
      path.join(cwd, ".mcp.json"),
      path.join(cwd, ".cursor", "mcp.json")
    ])
  ]

  const parseErrors: Array<string> = []
  let configuredCount = 0
  const validConfigs: Array<string> = []

  for (const cfgPath of configPaths) {
    if (!fs.existsSync(cfgPath)) continue
    try {
      const raw = fs.readFileSync(cfgPath, "utf8")
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        parseErrors.push(`${cfgPath}: root must be a JSON object`)
        continue
      }
      const rec = parsed as Record<string, unknown>
      const serversObj = rec["mcpServers"] ?? rec["servers"]
      if (
        serversObj !== undefined &&
        (typeof serversObj !== "object" || serversObj === null || Array.isArray(serversObj))
      ) {
        parseErrors.push(`${cfgPath}: 'mcpServers' must be a JSON object`)
        continue
      }
      validConfigs.push(cfgPath)
      if (serversObj && typeof serversObj === "object") {
        configuredCount += Object.keys(serversObj as Record<string, unknown>).length
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      parseErrors.push(`${cfgPath}: malformed JSON (${detail})`)
    }
  }

  const erroredServers = (mcpServers ?? []).filter((s) => s.status === "error")
  const connectedServers = (mcpServers ?? []).filter((s) => s.status === "connected")
  const disconnectedServers = (mcpServers ?? []).filter((s) => s.status === "disconnected")
  const durationMs = Date.now() - startedAt

  if (parseErrors.length > 0 || erroredServers.length > 0) {
    const details = [
      ...parseErrors,
      ...erroredServers.map(
        (s) => `Server '${s.spec.name}' error: ${s.error ?? "connection failed"}`
      )
    ]
    return {
      id: "mcp",
      title: "MCP Config & Servers",
      category: "extensibility",
      status: "fail",
      summary:
        parseErrors.length > 0
          ? `${parseErrors.length} malformed MCP config file(s)`
          : `${erroredServers.length} MCP server(s) in error state`,
      detail: details.join("\n"),
      fix: "Repair malformed MCP JSON or inspect server connectivity via '/mcp'.",
      durationMs,
      metadata: {
        validConfigs,
        configuredCount,
        connected: connectedServers.length,
        errored: erroredServers.length
      }
    }
  }

  if (disconnectedServers.length > 0) {
    return {
      id: "mcp",
      title: "MCP Config & Servers",
      category: "extensibility",
      status: "warn",
      summary: `${connectedServers.length} connected, ${disconnectedServers.length} disconnected (${validConfigs.length} config file(s))`,
      detail: `Disconnected: ${disconnectedServers.map((s) => s.spec.name).join(", ")}`,
      fix: "Run '/mcp connect <name>' to connect idle MCP servers.",
      durationMs,
      metadata: { validConfigs, configuredCount, connected: connectedServers.length }
    }
  }

  return {
    id: "mcp",
    title: "MCP Config & Servers",
    category: "extensibility",
    status: "pass",
    summary:
      mcpServers && mcpServers.length > 0
        ? `${connectedServers.length}/${mcpServers.length} MCP server(s) connected`
        : configuredCount > 0
          ? `${configuredCount} MCP server(s) configured across ${validConfigs.length} file(s)`
          : "No MCP servers configured",
    durationMs,
    metadata: { validConfigs, configuredCount, connected: connectedServers.length }
  }
}

function checkInstructionSizes(
  cwd: string,
  homeDir: string,
  platform: NodeJS.Platform,
  largeFileAdvisoryChars: number
): DoctorCheckResult {
  const startedAt = Date.now()
  const discovered = discoverWorkspaceInstructions(cwd, {
    homeDir,
    includeGlobalScopes: true,
    platform,
    largeFileAdvisoryChars
  })
  const durationMs = Date.now() - startedAt

  if (discovered.length === 0) {
    return {
      id: "instructions",
      title: "Instruction Files (AGENTS.md / CLAUDE.md)",
      category: "workspace",
      status: "pass",
      summary: "No workspace instruction files found",
      durationMs,
      metadata: { count: 0, totalChars: 0 }
    }
  }

  const totalChars = discovered.reduce((acc, f) => acc + f.content.length, 0)
  const oversized = discovered.filter(
    (f) => f.content.length > largeFileAdvisoryChars || f.advisoryWarning !== undefined
  )

  const fileList = discovered
    .map((f) => `${f.relativePath} (${f.content.length.toLocaleString("en-US")} chars, ${f.scope})`)
    .join(", ")

  if (oversized.length > 0 || totalChars > TOTAL_INSTRUCTIONS_WARNING_CHARS) {
    return {
      id: "instructions",
      title: "Instruction Files (AGENTS.md / CLAUDE.md)",
      category: "workspace",
      status: "warn",
      summary: `${discovered.length} file(s), ${totalChars.toLocaleString("en-US")} total chars (${oversized.length} oversized)`,
      detail: `Loaded: ${fileList}`,
      fix: `Keep individual instruction files under ${largeFileAdvisoryChars.toLocaleString("en-US")} chars to preserve local context budget.`,
      durationMs,
      metadata: {
        count: discovered.length,
        totalChars,
        oversizedPaths: oversized.map((f) => f.filePath)
      }
    }
  }

  return {
    id: "instructions",
    title: "Instruction Files (AGENTS.md / CLAUDE.md)",
    category: "workspace",
    status: "pass",
    summary: `${discovered.length} file(s), ${totalChars.toLocaleString("en-US")} total chars`,
    detail: `Loaded: ${fileList}`,
    durationMs,
    metadata: { count: discovered.length, totalChars }
  }
}

/**
 * Execute all local-Psionic health checks and return a structured `DoctorReport`.
 */
export async function runDoctorChecks(options: RunDoctorChecksOptions = {}): Promise<DoctorReport> {
  const startedAt = Date.now()
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const homeDir = path.resolve(options.homeDir ?? os.homedir())
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const fetchImpl = options.fetchImpl ?? fetch
  const execImpl = options.execImpl ?? defaultExecImpl
  const probeTimeoutMs = Math.max(
    50,
    Math.floor(options.probeTimeoutMs ?? DEFAULT_DOCTOR_PROBE_TIMEOUT_MS)
  )
  const execTimeoutMs = Math.max(
    100,
    Math.floor(options.execTimeoutMs ?? DEFAULT_DOCTOR_EXEC_TIMEOUT_MS)
  )
  const largeInstructionAdvisoryChars =
    options.largeInstructionAdvisoryChars ?? LARGE_INSTRUCTION_ADVISORY_CHARS

  const binarySearchDirs = resolveBinarySearchDirs(homeDir, env, options.binaryDirs)
  const expectedBinaryPathsByPort: Record<number, string | undefined> = {}
  try {
    const installedSpecs = discoverInstalledLocalPsionicModels(homeDir, env as NodeJS.ProcessEnv)
    for (const spec of installedSpecs) {
      expectedBinaryPathsByPort[spec.port] = spec.binaryPath
    }
  } catch {
    // fallback to search dirs per port below
  }
  for (const portSpec of LOCAL_PSIONIC_SERVING_PORTS) {
    if (!expectedBinaryPathsByPort[portSpec.port]) {
      expectedBinaryPathsByPort[portSpec.port] = findBinaryInDirs(
        portSpec.expectedBinaryName,
        binarySearchDirs,
        platform
      )
    }
  }
  const expectedQwen4Binary = expectedBinaryPathsByPort[8093]

  const zeratulStartedAt = Date.now()
  const [binariesCheck, portsCheck, zeratulSnap, ripgrepCheck, gitCheck] = await Promise.all([
    checkPsionicBinaries(homeDir, env, platform, options.binaryDirs),
    checkPsionicServingPorts(fetchImpl, probeTimeoutMs, {
      expectedBinaryPath: expectedQwen4Binary,
      expectedBinaryPathsByPort,
      probeListeningProcess: options.probeListeningProcess,
      processProbeDeps: options.processProbeDeps,
      allowDefaultProcessProbe: options.fetchImpl === undefined,
      env,
      strictConfinement: options.strictConfinement
    }),
    probeZeratulThreeTierStack({
      homeDir,
      env,
      fetchImpl,
      timeoutMs: probeTimeoutMs
    }),
    checkRipgrep(cwd, execImpl, execTimeoutMs),
    checkGit(cwd, execImpl, execTimeoutMs)
  ])
  const zeratulCheck = buildZeratulDoctorCheck(zeratulSnap, Math.max(1, Date.now() - zeratulStartedAt))

  const settingsCheck = checkSettingsAndManagedPolicy(
    cwd,
    homeDir,
    platform,
    env,
    options.managedSettingsDir
  )
  const keybindingsCheck = checkKeybindings(homeDir)
  const mcpCheck = checkMcpConfigAndHealth(cwd, homeDir, options.mcpServers)
  const instructionsCheck = checkInstructionSizes(
    cwd,
    homeDir,
    platform,
    largeInstructionAdvisoryChars
  )

  const checks: ReadonlyArray<DoctorCheckResult> = [
    binariesCheck,
    portsCheck,
    zeratulCheck,
    ripgrepCheck,
    gitCheck,
    settingsCheck,
    keybindingsCheck,
    mcpCheck,
    instructionsCheck
  ]

  let pass = 0
  let warn = 0
  let fail = 0
  for (const c of checks) {
    if (c.status === "pass") pass += 1
    else if (c.status === "warn") warn += 1
    else fail += 1
  }

  const memoryPressure = inspectHostMemoryStatusSnapshot({ homeDir })

  return {
    ok: fail === 0,
    version: PSIONIC_CODE_VERSION,
    cwd,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    counts: { pass, warn, fail, total: checks.length },
    checks,
    memoryPressure
  }
}

export function formatDoctorReport(
  report: DoctorReport,
  options: { readonly json?: boolean | undefined; readonly verbose?: boolean | undefined } = {}
): string {
  if (options.json) {
    return `${JSON.stringify(report, null, 2)}\n`
  }

  const lines: Array<string> = [
    `Psionic Code v${report.version} — Local Health Diagnostics (/doctor)`,
    `Workspace: ${report.cwd}`,
    ...(report.memoryPressure
      ? [`Memory:    ${formatHostMemoryStatusLine(report.memoryPressure)}`]
      : []),
    ""
  ]

  for (const check of report.checks) {
    const icon = check.status === "pass" ? "✓" : check.status === "warn" ? "!" : "✕"
    const tag = check.status.toUpperCase().padEnd(4)
    lines.push(`  ${icon} [${tag}] ${check.title}: ${check.summary}`)
    if (check.detail && (options.verbose || check.status !== "pass")) {
      for (const detailLine of check.detail.split(/\r?\n/)) {
        lines.push(`      ${detailLine}`)
      }
    }
    if (check.fix && check.status !== "pass") {
      lines.push(`      Fix: ${check.fix}`)
    }
  }

  lines.push("")
  lines.push(
    `Summary: ${report.counts.pass} passed, ${report.counts.warn} warnings, ${report.counts.fail} failed (${report.durationMs}ms)`
  )
  return lines.join("\n")
}

export interface RunDoctorCliOptions extends RunDoctorChecksOptions {
  readonly json?: boolean | undefined
  readonly verbose?: boolean | undefined
  readonly stdout?: ((text: string) => void) | undefined
}

/**
 * CLI entrypoint for `psionic-code doctor [--json] [--verbose]`.
 * Returns exit code `0` when zero checks fail, `1` when one or more checks fail.
 */
export async function runDoctorCli(options: RunDoctorCliOptions = {}): Promise<number> {
  const report = await runDoctorChecks(options)
  const formatted = formatDoctorReport(report, {
    json: options.json,
    verbose: options.verbose
  })
  const write = options.stdout ?? ((text: string) => process.stdout.write(`${text}\n`))
  write(formatted.endsWith("\n") ? formatted.slice(0, -1) : formatted)
  return report.ok ? 0 : 1
}

/**
 * Effect-native `/doctor` diagnostic runner consuming `ModelQualificationService` to attach
 * cached `ModelProfileStore` qualification profiles and optional live `P1-P6` loopback qualification.
 */
export const runDoctorChecksEffect = (
  options: RunDoctorChecksOptions = {}
): Effect.Effect<DoctorReport, never, ModelQualificationService> =>
  Effect.gen(function* () {
    const qualificationSvc = yield* ModelQualificationService
    const baseReport = yield* Effect.promise(() => runDoctorChecks(options))
    const homeDir = path.resolve(options.homeDir ?? os.homedir())
    const env = options.env ?? process.env
    const shouldQualifyLive =
      options.qualifyLive === true || env["OA_PSIONIC_DOCTOR_QUALIFY"] === "1"

    const profileStore = new ModelProfileStore({ homeDir })
    const cachedProfiles = yield* Effect.promise(() => profileStore.readAll())
    const cachedList = Object.values(cachedProfiles)

    const enrichedChecks = yield* Effect.forEach(baseReport.checks, (check) =>
      Effect.gen(function* () {
        if (check.id !== "psionic-ports") return check
        const rawLivePorts = Array.isArray(check.metadata?.["livePorts"])
          ? (check.metadata!["livePorts"] as ReadonlyArray<Record<string, unknown>>)
          : []

        const liveReceipts: Array<ModelQualificationReceipt> = []
        if (shouldQualifyLive && rawLivePorts.length > 0) {
          for (const lp of rawLivePorts) {
            const port = typeof lp["port"] === "number" ? lp["port"] : undefined
            const models = Array.isArray(lp["models"])
              ? (lp["models"] as ReadonlyArray<string>)
              : []
            if (!port) continue
            const qExit = yield* Effect.result(
              qualificationSvc.qualifyLocalModel({
                weightsSha256:
                  typeof lp["weightsSha256"] === "string"
                    ? lp["weightsSha256"]
                    : `loopback-port-${port}`,
                baseUrl: `http://127.0.0.1:${port}`,
                modelId: models[0] ?? "qwen4-35b-a3b",
                fetchFn: options.fetchImpl,
                timeoutMs: options.probeTimeoutMs
                  ? Math.max(500, options.probeTimeoutMs * 4)
                  : 15_000
              })
            )
            if (qExit._tag === "Success") {
              liveReceipts.push(qExit.success)
            }
          }
        }

        const qualificationSummary = (liveReceipts.length > 0 ? liveReceipts : cachedList).map(
          (r) => ({
            modelId: r.modelId,
            passed: r.passed,
            badgeSummary: r.badgeSummary,
            qualifiedAt: r.qualifiedAt
          })
        )

        const extraDetailLines = liveReceipts.map(
          (r) => `qualified ${r.modelId}: ${r.badgeSummary}`
        )
        const mergedDetail =
          extraDetailLines.length > 0
            ? [check.detail, ...extraDetailLines].filter(Boolean).join("\n")
            : check.detail

        return {
          ...check,
          ...(mergedDetail !== undefined ? { detail: mergedDetail } : {}),
          metadata: {
            ...(check.metadata ?? {}),
            qualificationProfiles: qualificationSummary
          }
        } satisfies DoctorCheckResult
      })
    )

    return {
      ...baseReport,
      checks: enrichedChecks
    }
  })

export const runDoctorCliEffect = (
  options: RunDoctorCliOptions = {}
): Effect.Effect<number, never, ModelQualificationService> =>
  Effect.gen(function* () {
    const report = yield* runDoctorChecksEffect(options)
    const formatted = formatDoctorReport(report, {
      json: options.json,
      verbose: options.verbose
    })
    const write = options.stdout ?? ((text: string) => process.stdout.write(`${text}\n`))
    write(formatted.endsWith("\n") ? formatted.slice(0, -1) : formatted)
    return report.ok ? 0 : 1
  })
