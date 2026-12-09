// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path bounded read-only R1 lookup providers, #14449 Wave F2)
/**
 * Bounded Read-Only Lookup Providers (`packages/agent/src/q/fastpath/lookups.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §2.1, §4.1 & §8.2).
 *
 * Security invariants:
 * - Strictly read-only (`mutates: false`, `executesArbitraryShell: false`).
 * - Fixed `execFile("git", [...])` with zero shell interpolation.
 * - Workspace confined (`activeCwd` only).
 * - Hard timeout clamped via `#authority` `clampLookupTimeoutMs` (`<= 150 ms`).
 * - All dynamic output scrubbed through `scrubSplitEgressText` (`secretMasker`).
 * - Credits lookup reports USD credits only (`AGENTS.md` v1.0 invariant: zero `sats`/`Bitcoin`).
 */
import { execFile } from "node:child_process"
import fs from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { OpenAgentsMode } from "@openagentsinc/shared/openagents-mode.ts"
import { formatHandoffUsdMicros } from "@openagentsinc/shared/openagents-handoff.ts"
import { scrubSplitEgressText } from "../secretScrubber.ts"
import { clampLookupTimeoutMs } from "./authorityGate.ts"

const execFileAsync = promisify(execFile)

export interface FastPathRuntimeLookupContext {
  readonly cwd: string
  readonly modelId: string
  readonly profileId: string
  readonly appVersion?: string | undefined
  readonly mode?: OpenAgentsMode | undefined
  readonly localOnlyMode?: boolean | undefined
  readonly inferenceHostLabel?: string | undefined
  readonly inferenceBackend?: string | undefined
  readonly inferenceGpuName?: string | undefined
  readonly inferenceTransportLabel?: string | undefined
  readonly executionHostLabel?: string | undefined
  readonly delegatesSummary?: {
    readonly antigravityStatus?: string | undefined
    readonly claudeStatus?: string | undefined
  } | undefined
  readonly ledgerSummary?: {
    readonly goalSummary: string
    readonly lockedCount: number
    readonly totalCount: number
  } | null | undefined
  readonly creditsUsdFormatted?: string | undefined
  readonly creditsUsdMicros?: number | undefined
  readonly fetchCloudCreditsUsd?: (() => Promise<string | number | null | undefined>) | undefined
  readonly nowMs?: number | undefined
}

export interface FastPathLookupResult {
  readonly ok: boolean
  readonly variables: Readonly<Record<string, string>>
  readonly elapsedMs: number
  readonly reason?: string | undefined
}

export interface QFastPathLookupProvider {
  readonly id: string
  readonly mutates: false
  readonly executesArbitraryShell: false
  readonly workspaceConfined: true
  readonly execute: (
    ctx: FastPathRuntimeLookupContext,
    timeoutMs: number
  ) => Promise<FastPathLookupResult>
}

const scrubVariables = (
  raw: Readonly<Record<string, string>>
): Readonly<Record<string, string>> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) {
    out[k] = scrubSplitEgressText(v).text
  }
  return out
}

const runGitReadonly = async (
  cwd: string,
  args: ReadonlyArray<string>,
  timeoutMs: number
): Promise<string | null> => {
  try {
    const res = await execFileAsync("git", [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0"
      }
    })
    return typeof res.stdout === "string" ? res.stdout : String(res.stdout ?? "")
  } catch {
    return null
  }
}

export const createBuiltinFastPathLookupProviders = (): ReadonlyArray<QFastPathLookupProvider> => {
  const runtimeState: QFastPathLookupProvider = {
    id: "runtime_state",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx) => {
      const t0 = performance.now()
      const now = new Date(ctx.nowMs ?? Date.now())
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "local"
      const timeFmt = now.toLocaleTimeString("en-US", {
        hour: "numeric",
        minute: "2-digit"
      })
      const dateFmt = now.toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric"
      })
      const host = ctx.inferenceHostLabel?.trim() || "This computer"
      const backend = ctx.inferenceBackend?.trim() || "Psionic"
      const gpu = ctx.inferenceGpuName?.trim()
      const brainSummary = gpu ? `${host} (${gpu})` : `${host} (${backend})`
      return {
        ok: true,
        elapsedMs: Math.max(0.1, performance.now() - t0),
        variables: scrubVariables({
          modelId: ctx.modelId || "agent-q/agent-q",
          profileId: ctx.profileId || "q-desktop",
          appVersion: ctx.appVersion || "1.0.0",
          localOnlyMode: ctx.localOnlyMode ? "local-only" : "signed-in",
          brainSummary,
          localTimeFormatted: timeFmt,
          localDateFormatted: dateFmt,
          localTimeZone: tz
        })
      }
    }
  }

  const splitRoutingStatus: QFastPathLookupProvider = {
    id: "split_routing_status",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx) => {
      const t0 = performance.now()
      const cwdBase = path.basename(ctx.cwd || process.cwd()) || ctx.cwd
      const inferenceHostLabel = ctx.inferenceHostLabel?.trim() || "This computer"
      const backend = ctx.inferenceBackend?.trim() || "Psionic"
      const gpuName = ctx.inferenceGpuName?.trim() || "local GPU"
      const transportLabel = ctx.inferenceTransportLabel?.trim() || "local loopback"
      const executionHostLabel = ctx.executionHostLabel?.trim() || "This computer"
      return {
        ok: true,
        elapsedMs: Math.max(0.1, performance.now() - t0),
        variables: scrubVariables({
          modelId: ctx.modelId || "agent-q/agent-q",
          inferenceHostLabel,
          backend,
          gpuName,
          transportLabel,
          executionHostLabel,
          cwdBasename: cwdBase
        })
      }
    }
  }

async function readGitTopLevelAndHeadFast(
  startCwd: string
): Promise<{ readonly topLevel: string; readonly branch: string } | null> {
  let dir = path.resolve(startCwd)
  for (let depth = 0; depth < 16; depth += 1) {
    const dotGit = path.join(dir, ".git")
    try {
      const st = await fs.stat(dotGit)
      let gitDir = dotGit
      if (st.isFile()) {
        const ptr = (await fs.readFile(dotGit, "utf8")).trim()
        const m = /^gitdir:\s*(.+)$/i.exec(ptr)
        if (!m?.[1]) return null
        gitDir = path.resolve(dir, m[1].trim())
      } else if (!st.isDirectory()) {
        return null
      }
      const headContent = (await fs.readFile(path.join(gitDir, "HEAD"), "utf8")).trim()
      const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(headContent)
      const branch = refMatch?.[1]?.trim() || "HEAD"
      return { topLevel: dir, branch }
    } catch {
      const parent = path.dirname(dir)
      if (parent === dir) return null
      dir = parent
    }
  }
  return null
}

  const gitReadonly: QFastPathLookupProvider = {
    id: "git_readonly",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx, timeoutMs) => {
      const t0 = performance.now()
      const cwd = ctx.cwd
      if (!cwd) {
        return { ok: false, variables: {}, elapsedMs: 0, reason: "no_cwd" }
      }
      const fastMeta = await readGitTopLevelAndHeadFast(cwd)
      if (!fastMeta) {
        return {
          ok: false,
          variables: {},
          elapsedMs: Math.max(0.1, performance.now() - t0),
          reason: "not_a_git_repo"
        }
      }
      const bounded = clampLookupTimeoutMs(timeoutMs)
      const subTimeoutMs = Math.max(25, Math.min(bounded - 45, Math.floor(bounded * 0.6)))
      const [headRaw, statusRaw] = await Promise.all([
        runGitReadonly(cwd, ["--no-optional-locks", "log", "-1", "--format=%h%x1f%s%x1f%cr"], subTimeoutMs),
        runGitReadonly(cwd, ["--no-optional-locks", "status", "--porcelain=v1", "-uno"], subTimeoutMs)
      ])
      const branch = fastMeta.branch
      const [headShort = "", headSubject = "", headRelativeTime = ""] = (headRaw ?? "")
        .trim()
        .split("\x1f")
      const lines = (statusRaw ?? "")
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.length > 0)
      let stagedCount = 0
      let modifiedCount = 0
      let untrackedCount = 0
      for (const line of lines) {
        if (line.startsWith("??")) {
          untrackedCount += 1
        } else {
          const x = line[0] ?? " "
          const y = line[1] ?? " "
          if (x !== " " && x !== "?") stagedCount += 1
          if (y !== " " && y !== "?") modifiedCount += 1
        }
      }
      const dirtySummary =
        statusRaw === null
          ? "tracked status pending"
          : lines.length === 0
            ? "clean working tree"
            : `${stagedCount} staged, ${modifiedCount} modified, ${untrackedCount} untracked`
      const previewLines = lines.slice(0, 10).map((l) => `- \`${l}\``)
      if (lines.length > 10) {
        previewLines.push(`- …and ${lines.length - 10} more`)
      }
      const compactFileList =
        previewLines.length > 0 ? previewLines.join("\n") : "- Working tree is clean."
      const repoName = path.basename(fastMeta.topLevel) || path.basename(cwd)

      return {
        ok: true,
        elapsedMs: Math.max(0.1, performance.now() - t0),
        variables: scrubVariables({
          cwd,
          cwdBasename: path.basename(cwd) || cwd,
          repoName,
          branch,
          headShort: headShort || "unknown",
          headSubject: headSubject || "(no commits yet)",
          headRelativeTime: headRelativeTime || "unknown",
          stagedCount: String(stagedCount),
          modifiedCount: String(modifiedCount),
          untrackedCount: String(untrackedCount),
          dirtySummary,
          compactFileList
        })
      }
    }
  }

  const workspaceStat: QFastPathLookupProvider = {
    id: "workspace_stat",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx) => {
      const t0 = performance.now()
      const cwd = ctx.cwd
      if (!cwd) {
        return { ok: false, variables: {}, elapsedMs: 0, reason: "no_cwd" }
      }
      try {
        const [entries, fastMeta] = await Promise.all([
          fs.readdir(cwd, { withFileTypes: true }),
          readGitTopLevelAndHeadFast(cwd)
        ])
        const visible = entries
          .filter((e) => !e.name.startsWith(".git"))
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
          .sort()
        const topLevelSummary =
          visible.length <= 12
            ? visible.join(", ")
            : `${visible.slice(0, 12).join(", ")} (+${visible.length - 12} more)`
        return {
          ok: true,
          elapsedMs: Math.max(0.1, performance.now() - t0),
          variables: scrubVariables({
            cwd,
            cwdBasename: path.basename(cwd) || cwd,
            entryCount: String(visible.length),
            topLevelSummary: topLevelSummary || "(empty directory)",
            repoName: fastMeta ? path.basename(fastMeta.topLevel) : path.basename(cwd),
            branch: fastMeta ? fastMeta.branch : "no git",
            dirtySummary: fastMeta ? "git repo active" : "not a git repo"
          })
        }
      } catch {
        return {
          ok: false,
          variables: {},
          elapsedMs: Math.max(0.1, performance.now() - t0),
          reason: "readdir_failed"
        }
      }
    }
  }

  const ledgerReadonly: QFastPathLookupProvider = {
    id: "ledger_readonly",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx) => {
      const t0 = performance.now()
      const ledger = ctx.ledgerSummary
      if (!ledger || !ledger.goalSummary.trim()) {
        return {
          ok: false,
          variables: {},
          elapsedMs: Math.max(0.1, performance.now() - t0),
          reason: "empty_ledger"
        }
      }
      return {
        ok: true,
        elapsedMs: Math.max(0.1, performance.now() - t0),
        variables: scrubVariables({
          goalSummary: ledger.goalSummary.trim().slice(0, 240),
          lockedCount: String(ledger.lockedCount),
          totalCount: String(ledger.totalCount)
        })
      }
    }
  }

  const delegatesStatus: QFastPathLookupProvider = {
    id: "delegates_status",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx) => {
      const t0 = performance.now()
      return {
        ok: true,
        elapsedMs: Math.max(0.1, performance.now() - t0),
        variables: scrubVariables({
          agyStatus: ctx.delegatesSummary?.antigravityStatus?.trim() || "not configured",
          claudeStatus: ctx.delegatesSummary?.claudeStatus?.trim() || "not configured"
        })
      }
    }
  }

  const sanitizeUsdCreditsValue = (raw: string | number | null | undefined): string => {
    if (typeof raw === "number") {
      return formatHandoffUsdMicros(raw)
    }
    const trimmed = typeof raw === "string" ? raw.trim() : ""
    if (!trimmed) return "$0.00"
    // AGENTS.md v1.0 UI invariant: USD credits only, never sats/Bitcoin/Lightning/Wallet.
    if (/\bsats?\b|\bbitcoin\b|\blightning\b|\bwallet\b/i.test(trimmed)) {
      return "$0.00"
    }
    return trimmed
  }

  const creditsUsd: QFastPathLookupProvider = {
    id: "credits_usd",
    mutates: false,
    executesArbitraryShell: false,
    workspaceConfined: true,
    execute: async (ctx) => {
      const t0 = performance.now()
      const isLocal = ctx.mode === "local" || ctx.localOnlyMode === true
      const isCloud = ctx.mode === "cloud" || (!isLocal && ctx.localOnlyMode === false)

      // Local mode (or localOnlyMode): immediate truthful offline $0.00 reply with ZERO hosted probes.
      if (isLocal) {
        const localReply = "$0.00 · Local (Agent Q)"
        return {
          ok: true,
          elapsedMs: Math.max(0.1, performance.now() - t0),
          variables: scrubVariables({
            creditsMode: "local",
            creditsUsdFormatted: localReply,
            creditsReplyLine: localReply,
            probedHostedBalance: "false"
          })
        }
      }

      if (isCloud) {
        let probed = false
        let liveRaw: string | number | null | undefined =
          ctx.creditsUsdMicros !== undefined ? ctx.creditsUsdMicros : ctx.creditsUsdFormatted
        if (ctx.fetchCloudCreditsUsd) {
          probed = true
          try {
            const fetched = await ctx.fetchCloudCreditsUsd()
            if (fetched !== null && fetched !== undefined) {
              liveRaw = fetched
            }
          } catch {
            // Fall back to cached USD credits snapshot on transient probe failure.
          }
        }
        const sanitized = sanitizeUsdCreditsValue(liveRaw)
        return {
          ok: true,
          elapsedMs: Math.max(0.1, performance.now() - t0),
          variables: scrubVariables({
            creditsMode: "cloud",
            creditsUsdFormatted: sanitized,
            creditsReplyLine: `OpenAgents Cloud credit balance: **${sanitized}**.`,
            probedHostedBalance: probed ? "true" : "false"
          })
        }
      }

      // Unspecified mode: if an explicit balance was supplied, format both Local $0.00 and Cloud USD;
      // otherwise fail closed to Local offline $0.00 without probing hosted balance.
      if (ctx.creditsUsdFormatted !== undefined || ctx.creditsUsdMicros !== undefined) {
        const sanitized = sanitizeUsdCreditsValue(
          ctx.creditsUsdMicros !== undefined ? ctx.creditsUsdMicros : ctx.creditsUsdFormatted
        )
        return {
          ok: true,
          elapsedMs: Math.max(0.1, performance.now() - t0),
          variables: scrubVariables({
            creditsMode: "cloud",
            creditsUsdFormatted: sanitized,
            creditsReplyLine: `Local Agent Q runs at **$0.00**. Cloud credit balance: **${sanitized}**.`,
            probedHostedBalance: "false"
          })
        }
      }

      const localFallback = "$0.00 · Local (Agent Q)"
      return {
        ok: true,
        elapsedMs: Math.max(0.1, performance.now() - t0),
        variables: scrubVariables({
          creditsMode: "local",
          creditsUsdFormatted: localFallback,
          creditsReplyLine: localFallback,
          probedHostedBalance: "false"
        })
      }
    }
  }

  return [
    runtimeState,
    splitRoutingStatus,
    gitReadonly,
    workspaceStat,
    ledgerReadonly,
    delegatesStatus,
    creditsUsd
  ]
}

export const executeLookupWithTimeout = async (
  provider: QFastPathLookupProvider,
  ctx: FastPathRuntimeLookupContext,
  requestedTimeoutMs: number
): Promise<FastPathLookupResult> => {
  const timeoutMs = clampLookupTimeoutMs(requestedTimeoutMs)
  const t0 = performance.now()
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const res = await Promise.race<FastPathLookupResult>([
      provider.execute(ctx, timeoutMs),
      new Promise<FastPathLookupResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            ok: false,
            variables: {},
            elapsedMs: Math.max(timeoutMs, performance.now() - t0),
            reason: `timeout_${timeoutMs}ms`
          })
        }, timeoutMs)
        timer.unref?.()
      })
    ])
    return res
  } catch (err) {
    return {
      ok: false,
      variables: {},
      elapsedMs: Math.max(0.1, performance.now() - t0),
      reason: err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
