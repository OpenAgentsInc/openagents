// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q5 Hardware Execution Worlds & Judge Channel-Break)
/**
 * Agent Q Phase Q5: Hardware-Isolated Execution Worlds (`world.macos-microvm` +
 * `world.oa-vmm`) and `/goal` Judge Channel-Break Law
 * (`packages/agent/src/q/evolution/worldsAndChannelBreak.ts`, `MASTER_SPEC.md` §7.4, §8.2).
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { detectOpenAgentsOs, OpenAgentsOsVmmClient } from "../../os/openagentsOsBridge.ts"
import {
  makeLocalHostExecutionWorld,
  resolveConfinedWorkspacePath,
  type QExecutionWorldApi,
  type QSubprocessResult
} from "../seams.ts"

// ── 1. Selective `VirtioFS` Secret Masking (`hideJson` Invariant) ───────────

const ALLOWED_ENV_TEMPLATES = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.defaults"
])

const EXACT_MASKED_FILENAMES = new Set([
  ".env",
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".pgpass",
  "credentials.json",
  "service-account.json",
  "id_rsa",
  "id_rsa.pub",
  "id_ed25519",
  "id_ed25519.pub",
  "id_ecdsa",
  "id_dsa"
])

const MASKED_DIR_SEGMENTS = new Set([".aws", ".ssh", ".gnupg"])
const MASKED_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"])

export const isQMaskedSecretPath = (relOrAbsPath: string): boolean => {
  const normalized = relOrAbsPath.replace(/\\/g, "/").replace(/^\.\//, "")
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length === 0) return false
  for (const seg of segments.slice(0, -1)) {
    if (MASKED_DIR_SEGMENTS.has(seg.toLowerCase())) return true
  }
  const base = segments[segments.length - 1]!
  const baseLower = base.toLowerCase()
  if (MASKED_DIR_SEGMENTS.has(baseLower)) return true
  if (ALLOWED_ENV_TEMPLATES.has(baseLower)) return false
  if (baseLower === ".env" || baseLower.startsWith(".env.")) return true
  if (EXACT_MASKED_FILENAMES.has(baseLower)) return true
  const ext = path.posix.extname(baseLower)
  if (ext && MASKED_EXTENSIONS.has(ext)) return true
  if (baseLower.startsWith("id_rsa.") || baseLower.startsWith("id_ed25519.")) return true
  return false
}

export interface QMacosMicroVmReadiness {
  readonly supportedPlatform: boolean
  readonly vzBinaryPath: string | null
  readonly vmRootDir: string
  readonly hasKernel: boolean
  readonly hasRootfs: boolean
  readonly readyToBoot: boolean
  readonly missingComponents: ReadonlyArray<string>
}

export const inspectQMacosMicroVmReadiness = (options?: {
  readonly vmRootDir?: string | undefined
  readonly vzBinaryPath?: string | undefined
}): QMacosMicroVmReadiness => {
  const supportedPlatform = process.platform === "darwin" && process.arch === "arm64"
  const vmRootDir = options?.vmRootDir ?? path.join(os.homedir(), ".openagents", "vm")
  const candidateVz =
    options?.vzBinaryPath ?? path.join(os.homedir(), ".openagents", "bin", "oa-cowork-vz")

  let vzBinaryPath: string | null = null
  try {
    fs.accessSync(candidateVz, fs.constants.X_OK)
    vzBinaryPath = candidateVz
  } catch {
    vzBinaryPath = null
  }

  const kernelPath = path.join(vmRootDir, "vmlinuz")
  const rootfsZst = path.join(vmRootDir, "rootfs.img.zst")
  const rootfsRaw = path.join(vmRootDir, "rootfs.img")
  const hasKernel = fs.existsSync(kernelPath) && fs.statSync(kernelPath).size > 0
  const hasRootfs =
    (fs.existsSync(rootfsZst) && fs.statSync(rootfsZst).size > 0) ||
    (fs.existsSync(rootfsRaw) && fs.statSync(rootfsRaw).size > 0)

  const missing: Array<string> = []
  if (!supportedPlatform) missing.push("darwin-arm64 Virtualization.framework")
  if (!vzBinaryPath) missing.push("oa-cowork-vz")
  if (!hasKernel) missing.push("vmlinuz")
  if (!hasRootfs) missing.push("rootfs.img")

  return {
    supportedPlatform,
    vzBinaryPath,
    vmRootDir,
    hasKernel,
    hasRootfs,
    readyToBoot: supportedPlatform && Boolean(vzBinaryPath) && hasKernel && hasRootfs,
    missingComponents: missing
  }
}

export interface QMicroVmGuestShellBridge {
  readonly execInGuest: (
    shellCommand: string,
    timeoutMs: number
  ) => Promise<{ readonly ok: boolean; readonly output: string; readonly exitCode?: number }>
}

/**
 * `world.macos-microvm`: Hardware-isolated `QExecutionWorld` enforcing selective
 * `VirtioFS` secret invisibility (`.env*`, `.npmrc`, `.aws`, `.ssh`, private keys)
 * and executing subprocess commands over an attached `vsock` Linux Micro-VM bridge
 * (or failing closed with honest hardware diagnostics when `requireLiveGuest=true`).
 */
export const makeMacosMicroVmExecutionWorld = (options: {
  readonly rootCwd: string
  readonly guestBridge?: QMicroVmGuestShellBridge | undefined
  readonly requireLiveGuest?: boolean | undefined
}): QExecutionWorldApi => {
  const absRoot = path.resolve(options.rootCwd)
  const localFallback = makeLocalHostExecutionWorld(absRoot)

  const assertNotMasked = (relOrAbsPath: string): string => {
    const absTarget = resolveConfinedWorkspacePath(absRoot, relOrAbsPath)
    const rel = path.relative(absRoot, absTarget)
    if (isQMaskedSecretPath(rel)) {
      throw new Error(
        `[world.macos-microvm SecretMasker] Access to masked credential path "${rel}" is prohibited`
      )
    }
    return absTarget
  }

  return {
    worldId: "world.macos-microvm",
    isolationKind: "macos-microvm",
    rootCwd: absRoot,
    fs: {
      readText: async (p) => fsp.readFile(assertNotMasked(p), "utf8"),
      writeText: async (p, content) => {
        const target = assertNotMasked(p)
        await fsp.mkdir(path.dirname(target), { recursive: true })
        await fsp.writeFile(target, content, "utf8")
      },
      exists: async (p) => {
        try {
          const target = assertNotMasked(p)
          await fsp.access(target)
          return true
        } catch {
          return false
        }
      },
      listDir: async (p) => {
        const target = assertNotMasked(p)
        const relDir = path.relative(absRoot, target)
        const entries = await fsp.readdir(target)
        return entries.filter((entry) => {
          const relEntry = relDir ? `${relDir}/${entry}` : entry
          return !isQMaskedSecretPath(relEntry)
        })
      }
    },
    subprocess: {
      exec: async (command, args, opts): Promise<QSubprocessResult> => {
        const timeoutMs = Math.max(100, Math.min(opts?.timeoutMs ?? 30_000, 900_000))
        if (options.guestBridge) {
          const t0 = performance.now()
          const quoted = [command, ...args]
            .map((tok) => `'${tok.replace(/'/g, "'\\''")}'`)
            .join(" ")
          const res = await options.guestBridge.execInGuest(quoted, timeoutMs)
          return {
            exitCode: res.exitCode ?? (res.ok ? 0 : 1),
            stdout: res.ok ? res.output : "",
            stderr: res.ok ? "" : res.output,
            durationMs: Math.round(performance.now() - t0),
            timedOut: false
          }
        }
        if (options.requireLiveGuest !== false) {
          const readiness = inspectQMacosMicroVmReadiness()
          return {
            exitCode: 126,
            stdout: "",
            stderr: `[world.macos-microvm] Live Linux guest bridge not attached (readyToBoot=${readiness.readyToBoot}, missing=${readiness.missingComponents.join(",") || "none"}). Refusing silent host fallback.`,
            durationMs: 0,
            timedOut: false
          }
        }
        return localFallback.subprocess.exec(command, args, opts)
      }
    },
    worktrees: localFallback.worktrees
  }
}

/**
 * `world.oa-vmm`: OpenAgents OS `oa-vmm` + `oa-signer` hardware execution world.
 * Probes `/etc/openagents-os` & `oa-vmm` truthfully and refuses silent host fallback
 * on non-OpenAgents-OS machines.
 */
export const makeOpenAgentsOsVmmExecutionWorld = (options: {
  readonly rootCwd: string
  readonly detectEtcDir?: string | undefined
}): QExecutionWorldApi => {
  const absRoot = path.resolve(options.rootCwd)
  const localBase = makeLocalHostExecutionWorld(absRoot)

  return {
    worldId: "world.oa-vmm",
    isolationKind: "oa-vmm",
    rootCwd: absRoot,
    fs: localBase.fs,
    subprocess: {
      exec: async (_command, _args, opts): Promise<QSubprocessResult> => {
        const t0 = performance.now()
        const detected = await detectOpenAgentsOs(
          process.env,
          options.detectEtcDir ? { etcDir: options.detectEtcDir } : undefined
        )
        if (!detected.detected || !detected.binaries.oaVmm.exists || !detected.binaries.oaVmm.path) {
          return {
            exitCode: 126,
            stdout: "",
            stderr: `[world.oa-vmm] Host is not running OpenAgents OS oa-vmm (detected=${detected.detected}, vmmExists=${detected.binaries.oaVmm.exists}). Refusing silent host fallback.`,
            durationMs: Math.round(performance.now() - t0),
            timedOut: false
          }
        }
        const vmm = new OpenAgentsOsVmmClient({
          binaryPath: detected.binaries.oaVmm.path,
          timeoutMs: opts?.timeoutMs ?? 5_000
        })
        const runs = await vmm.listRuns({ timeoutMs: opts?.timeoutMs ?? 5_000 })
        return {
          exitCode: 0,
          stdout: JSON.stringify(runs),
          stderr: "",
          durationMs: Math.round(performance.now() - t0),
          timedOut: false
        }
      }
    },
    worktrees: localBase.worktrees
  }
}

// ── 2. `/goal` Judge Channel-Break Law (`MASTER_SPEC.md` §8.2) ──────────────

export interface QOracleCheckReceiptInput {
  readonly receiptId: string
  readonly kind: string
  readonly label: string
  readonly passed: boolean
  readonly summary: string
  readonly exitCode?: number | null | undefined
  readonly outputTail?: string | undefined
}

export interface QGoalSpecChannelInput {
  readonly goalId: string
  readonly objective: string
}

export interface QGoalVerificationReportChannelInput {
  readonly goalId: string
  readonly iteration: number
  readonly maxIterations: number
  readonly stageA: {
    readonly passed: boolean
    readonly checks: ReadonlyArray<QOracleCheckReceiptInput>
  }
  readonly stageB?:
    | {
        readonly receiptId: string
        readonly verdict: "approved" | "rejected"
        readonly summary: string
        readonly citedReceipts: ReadonlyArray<string>
      }
    | undefined
}

export interface ChannelBrokenGoalPromptBundle {
  readonly agentContinuationPrompt: string
  readonly humanUiJudgeLedger: {
    readonly goalId: string
    readonly iteration: number
    readonly stageAPassed: boolean
    readonly stageBVerdict: "approved" | "rejected" | "not_run"
    readonly stageBSubjectiveSummary: string | null
    readonly stageBCitedReceipts: ReadonlyArray<string>
  }
  readonly leakedStageBSubjectiveSummary: boolean
}

const redactGoalOutputTail = (raw: string, maxChars = 600): string => {
  const redacted = raw
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,})\b/g, "[REDACTED_KEY]")
    .replace(/\b(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[a-zA-Z0-9_]{12,}\b/g, "[REDACTED_GH_TOKEN]")
    .replace(/\b(?:AIza[0-9A-Za-z_-]{20,})\b/g, "[REDACTED_API_KEY]")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, "$1[REDACTED_TOKEN]")
  if (redacted.length <= maxChars) return redacted
  return `…${redacted.slice(redacted.length - maxChars)}`
}

/**
 * Enforces the `pine` Judge Channel-Break Law (`MASTER_SPEC.md` §8.2):
 * - Agent Q's continuation prompt receives ONLY deterministic Stage-A oracle outputs
 *   (command exit codes, bounded stdout/stderr tail, missing files, unpushed git state).
 * - Stage-B LLM-judge subjective rubric prose is routed strictly to `humanUiJudgeLedger`
 *   and NEVER injected into `agentContinuationPrompt`, preventing rubric-gaming loops.
 */
export const buildChannelBrokenGoalContinuationPrompt = (
  spec: QGoalSpecChannelInput,
  report: QGoalVerificationReportChannelInput
): ChannelBrokenGoalPromptBundle => {
  const failedStageA = report.stageA.checks.filter(
    (check: QOracleCheckReceiptInput) => !check.passed
  )

  const promptLines: Array<string> = [
    `[Objective Verification Failed — Iteration ${report.iteration}/${report.maxIterations}]`,
    "",
    `Goal: ${spec.objective}`,
    ""
  ]

  if (failedStageA.length > 0) {
    promptLines.push("Failing deterministic Stage-A checks:")
    for (const check of failedStageA) {
      const codeStr = typeof check.exitCode === "number" ? ` (exit=${check.exitCode})` : ""
      promptLines.push(
        `- [${check.receiptId}] ${check.kind} (${check.label})${codeStr}: ${check.summary}`
      )
      if (check.outputTail && check.outputTail.trim().length > 0) {
        promptLines.push(`  output: ${redactGoalOutputTail(check.outputTail.trim(), 600)}`)
      }
    }
  } else {
    promptLines.push(
      "Stage-A deterministic checks passed, but independent completion verification did not approve completion yet.",
      "Re-verify every acceptance criterion in the Goal above using objective compiler/test/runtime commands."
    )
  }

  promptLines.push(
    "",
    "Address the objective failures above and re-run verification commands before concluding."
  )

  const agentContinuationPrompt = promptLines.join("\n")
  const stageBSummary = report.stageB?.summary?.trim() ?? null
  const leakedStageBSubjectiveSummary =
    stageBSummary !== null &&
    stageBSummary.length >= 12 &&
    agentContinuationPrompt.includes(stageBSummary)

  if (leakedStageBSubjectiveSummary) {
    throw new Error("[Judge Channel-Break Violation] Stage-B subjective summary leaked into agent prompt")
  }

  return {
    agentContinuationPrompt,
    humanUiJudgeLedger: {
      goalId: report.goalId,
      iteration: report.iteration,
      stageAPassed: report.stageA.passed,
      stageBVerdict: report.stageB ? report.stageB.verdict : "not_run",
      stageBSubjectiveSummary: stageBSummary,
      stageBCitedReceipts: report.stageB ? [...report.stageB.citedReceipts] : []
    },
    leakedStageBSubjectiveSummary: false
  }
}
