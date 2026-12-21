/**
 * Pure leaf helpers for session tool validation, permission rule deduplication/removal,
 * directory confinement/management, `ShellOutputWatchdog` sandbox options, and read-only
 * `/goal` verification subagent execution (`TC-03` / `#14956`).
 */
import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { DEFAULT_MAX_SHELL_OUTPUT_BYTES } from "../../sandbox/hostShellSandbox.ts"
import { ShellOutputWatchdog } from "../../sandbox/shellOutputWatchdog.ts"
import { FileStateCache } from "../../tools/fileStateCache.ts"
import {
  toWireToolDefinitions,
  validateToolParameters,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolSandboxOptions
} from "../../tools/workspaceTools.ts"
import {
  countOutstandingGoalTasks,
  type GoalGateCommandOutput,
  type GoalStore,
  type VerifySubagentOutcome,
  type VerifySubagentRequest
} from "../GoalService.ts"
import {
  BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
  ChatTurnEvent,
  streamChatTurn,
  type ChatEndpoint,
  type ChatMessage,
  type ChatToolCall,
  type ReasoningEffortProfile
} from "../providers/index.ts"
import { buildSubagentSystemPrompt, createVerifySubagentTools } from "../SubagentService.ts"
import {
  isAuthoritativeVerificationCheckCommand,
  isVerifyReadOnlyBashCheckCommand,
  parseVerifySubagentVerdict
} from "../verifyBashClassifier.ts"

export { countOutstandingGoalTasks }

function expandHomeDirPrefix(rawPath: string, homeDir: string = os.homedir()): string {
  if (rawPath === "~") return homeDir
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(homeDir, rawPath.slice(2))
  }
  return rawPath
}

export function validateToolInputStrict(
  tool: WorkspaceTool,
  input: Record<string, unknown>,
  ctx: WorkspaceToolContext
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (tool.validateInput) {
    const customCheck = tool.validateInput(input, ctx)
    if (!customCheck.ok) return customCheck
    if (tool.name !== "todowrite") {
      const paramCheck = validateToolParameters(tool.parameters, input)
      if (!paramCheck.ok) return paramCheck
    }
    return { ok: true }
  }
  return validateToolParameters(tool.parameters, input)
}

export function dedupePermissionRules<
  TRule extends {
    readonly source: string
    readonly behavior: string
    readonly toolName: string
    readonly pattern?: string | undefined
  }
>(rules: ReadonlyArray<TRule>): Array<TRule> {
  const seen = new Set<string>()
  const out: Array<TRule> = []
  for (const rule of rules) {
    const pat = rule.pattern?.trim() ?? ""
    const key = `${rule.source}|${rule.behavior}|${rule.toolName}|${pat}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(rule)
  }
  return out
}

export function canonicalizeDirForSession(cwd: string, rawDir: string): string | undefined {
  const trimmed = rawDir.trim()
  if (trimmed.length === 0) return undefined
  const resolved = path.resolve(cwd, expandHomeDirPrefix(trimmed))
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function resolveConfiguredMaxOutputBytes(configuredMax?: number): number {
  const envMaxRaw =
    process.env["OA_MAX_SHELL_OUTPUT_BYTES"]?.trim() ??
    process.env["PSIONIC_MAX_SHELL_OUTPUT_BYTES"]?.trim()
  const envMax = envMaxRaw ? Number.parseInt(envMaxRaw, 10) : Number.NaN
  if (typeof configuredMax === "number" && Number.isFinite(configuredMax) && configuredMax > 0) {
    return configuredMax
  }
  if (Number.isFinite(envMax) && envMax > 0) {
    return envMax
  }
  return DEFAULT_MAX_SHELL_OUTPUT_BYTES
}

export function createSessionShellOutputWatchdog(options?: {
  readonly maxOutputBytes?: number | undefined
  readonly watchdogPollIntervalMs?: number | undefined
}): ShellOutputWatchdog {
  return new ShellOutputWatchdog({
    maxOutputBytes: resolveConfiguredMaxOutputBytes(options?.maxOutputBytes),
    pollIntervalMs: options?.watchdogPollIntervalMs ?? 50,
    shellOutputDirs: []
  })
}

export function buildWatchdogOptionsForToolContext(deps: {
  readonly homeDir: string | undefined
  readonly additionalDirs: ReadonlyArray<string>
  readonly maxOutputBytes: number | undefined
  readonly watchdog: ShellOutputWatchdog
  readonly untrustedWorkspace?: boolean | undefined
  readonly forceSandboxEnabled?: boolean | undefined
}): WorkspaceToolSandboxOptions {
  const sessionsRoot = deps.homeDir ? path.join(deps.homeDir, ".openagents", "sessions") : undefined
  const envSandboxNet =
    process.env["PSIONIC_SANDBOX_NET"]?.trim() || process.env["OA_SANDBOX_NETWORK"]?.trim()
  const enableSandbox =
    deps.forceSandboxEnabled === true ||
    deps.untrustedWorkspace === true ||
    envSandboxNet === "isolated" ||
    process.env["OA_ENABLE_HOST_SANDBOX"] === "1"
  return {
    enabled: enableSandbox,
    ...(deps.untrustedWorkspace === true ? { untrustedWorkspace: true } : {}),
    ...(deps.untrustedWorkspace === true || envSandboxNet === "isolated"
      ? { sandboxNetworkPolicy: "isolated" as const }
      : {}),
    ...(deps.maxOutputBytes !== undefined ? { maxOutputBytes: deps.maxOutputBytes } : {}),
    ...(sessionsRoot !== undefined ? { sessionsRoot } : {}),
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    ...(deps.additionalDirs.length > 0 ? { extraAllowedWriteDirs: [...deps.additionalDirs] } : {}),
    watchdog: deps.watchdog
  }
}

const DEFAULT_GOAL_VERIFY_CMD_TIMEOUT_MS = 60_000
const MAX_VERIFY_SUBAGENT_ROUNDS = 8

export function executeReadOnlyGoalVerificationCommand(
  command: string,
  cwd: string
): Effect.Effect<GoalGateCommandOutput> {
  const verdict = isVerifyReadOnlyBashCheckCommand(command)
  if (!verdict.allowed) {
    return Effect.succeed({
      ok: false,
      exitCode: 126,
      stdout: "",
      stderr: verdict.reason ?? "Disallowed verification command."
    })
  }
  return Effect.callback((resume) => {
    const child = execFile(
      "/bin/sh",
      ["-lc", command],
      {
        cwd,
        timeout: DEFAULT_GOAL_VERIFY_CMD_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", CI: "1" }
      },
      (err, stdout, stderr) => {
        const exitCode = err && typeof err.code === "number" ? err.code : err !== null ? 1 : 0
        resume(
          Effect.succeed({
            ok: err === null && exitCode === 0,
            exitCode,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? "")
          })
        )
      }
    )
    return Effect.sync(() => {
      try {
        child.kill("SIGKILL")
      } catch {}
    })
  })
}

export function runSessionReadOnlyVerifySubagent(
  deps: {
    readonly homeDir: string | undefined
    readonly goalStore: GoalStore
    readonly hookFetchImpl: typeof fetch | undefined
    readonly getActiveTurnFetchImpl: () => typeof fetch | undefined
    readonly getEndpoint: () => ChatEndpoint
    readonly getAdditionalDirs: () => ReadonlyArray<string>
    readonly isToolAllowedByPlugins?: ((toolName: string) => boolean) | undefined
  },
  req: VerifySubagentRequest
): Effect.Effect<VerifySubagentOutcome> {
  return Effect.gen(function* () {
    let verifierReadCount = 0
    let verifierBashCheckCount = 0
    const pendingGateReceipts: Array<{
      readonly command: string
      readonly output: GoalGateCommandOutput
    }> = []
    const flushVerifiedGateReceipts = (): void => {
      if (!req.snapshot.isGitRepo) return
      for (const rec of pendingGateReceipts) {
        deps.goalStore.getGateCache().store(req.snapshot.digest, rec.command, rec.output)
      }
    }
    const verifyWatchdog = createSessionShellOutputWatchdog()
    const rawVerifyTools = createVerifySubagentTools({
      confineWorkspace: true,
      allowedRoots: () => deps.getAdditionalDirs(),
      sandbox: {
        ...buildWatchdogOptionsForToolContext({
          homeDir: deps.homeDir,
          additionalDirs: deps.getAdditionalDirs(),
          maxOutputBytes: undefined,
          watchdog: verifyWatchdog,
          forceSandboxEnabled: true
        }),
        enabled: true,
        sandboxNetworkPolicy: "isolated"
      },
      onReadToolExecuted: () => {
        verifierReadCount += 1
      },
      onBashCheckExecuted: (cmd, out) => {
        verifierBashCheckCount += 1
        if (req.snapshot.isGitRepo && isAuthoritativeVerificationCheckCommand(cmd)) {
          pendingGateReceipts.push({
            command: cmd,
            output: {
              ok: out.ok,
              exitCode: out.ok ? 0 : 1,
              stdout: out.ok ? out.content : "",
              stderr: out.ok ? "" : out.content
            }
          })
        }
      }
    })
    const verifyTools = deps.isToolAllowedByPlugins
      ? rawVerifyTools.filter((t) => deps.isToolAllowedByPlugins!(t.name))
      : rawVerifyTools
    const toolMap = new Map<string, WorkspaceTool>(verifyTools.map((t) => [t.name, t]))
    const wireTools = toWireToolDefinitions(verifyTools)
    const endpoint = deps.getEndpoint()
    const verifyFileStateCache = new FileStateCache()
    const verifySessionId = `${req.goal.sessionId}:verify_${crypto.randomBytes(3).toString("hex")}`
    const toolContext: WorkspaceToolContext = {
      cwd: req.cwd,
      sessionId: verifySessionId,
      agentId: "verify",
      model: endpoint.model,
      provider: endpoint.provider,
      endpointBaseUrl: endpoint.baseUrl,
      confineWorkspace: true,
      allowedRoots: () => deps.getAdditionalDirs(),
      persistBashCwd: false,
      fileStateCache: verifyFileStateCache,
      signal: req.signal
    }
    const messages: Array<ChatMessage> = [
      { role: "system", content: buildSubagentSystemPrompt("verify", req.cwd) },
      { role: "user", content: req.verificationPrompt }
    ]
    let lastReply = ""
    for (let round = 0; round < MAX_VERIFY_SUBAGENT_ROUNDS; round += 1) {
      let roundText = ""
      let roundCalls: ReadonlyArray<ChatToolCall> = []
      yield* streamChatTurn(endpoint, messages, {
        tools: wireTools,
        reasoningEffort: "medium",
        homeDir: deps.homeDir,
        retry: BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS,
        signal: req.signal,
        fetchImpl: deps.getActiveTurnFetchImpl() ?? deps.hookFetchImpl
      }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ChatTurnEvent.guards.Delta(ev)) {
              roundText += ev.text
            } else if (ChatTurnEvent.guards.Done(ev)) {
              if (ev.text.trim().length > 0) {
                roundText = ev.text
              }
              roundCalls = ev.toolCalls ?? []
            }
          })
        )
      )
      lastReply = roundText
      if (roundCalls.length === 0) {
        const verdict = parseVerifySubagentVerdict(roundText)
        if (verdict.passed) {
          flushVerifiedGateReceipts()
        }
        return {
          passed: verdict.passed,
          summary: verdict.summary,
          verifierReadCount,
          verifierBashCheckCount,
          gaps: verdict.gaps
        } satisfies VerifySubagentOutcome
      }
      messages.push({
        role: "assistant",
        content: roundText,
        toolCalls: roundCalls.map((c) => ({ ...c }))
      })
      for (const call of roundCalls) {
        const targetTool = toolMap.get(call.name)
        const out: { readonly ok: boolean; readonly content: string } = targetTool
          ? yield* targetTool.executeRaw(call.arguments, { ...toolContext, toolCallId: call.id })
          : {
              ok: false,
              content: `Tool '${call.name}' is prohibited for read-only 'verify' subagent.`
            }
        messages.push({
          role: "tool",
          toolCallId: call.id,
          toolName: call.name,
          content: out.content
        })
      }
    }
    const fallbackVerdict = parseVerifySubagentVerdict(lastReply)
    if (fallbackVerdict.passed) {
      flushVerifiedGateReceipts()
    }
    return {
      passed: fallbackVerdict.passed,
      summary: fallbackVerdict.summary,
      verifierReadCount,
      verifierBashCheckCount,
      gaps: fallbackVerdict.gaps
    } satisfies VerifySubagentOutcome
  }).pipe(
    Effect.catch((err) =>
      Effect.succeed<VerifySubagentOutcome>({
        passed: false,
        summary: `Verify subagent failed closed: ${err instanceof Error ? err.message : String(err)}`,
        verifierReadCount: 0,
        verifierBashCheckCount: 0,
        gaps: [`Verify subagent error: ${err instanceof Error ? err.message : String(err)}`]
      })
    )
  )
}

export function applySessionConfigSetting<TColor extends string = string>(
  target: {
    readonly setReasoningEffort: (effort: ReasoningEffortProfile) => void
    readonly setOutputStyle: (name: string) => {
      readonly ok: boolean
      readonly style?: { readonly name: string } | undefined
      readonly message: string
    }
    readonly setSessionColor: (color: TColor) => void
    readonly setPrefersReducedMotion: (enabled: boolean) => void
    readonly setSubagentEffort: (effort: ReasoningEffortProfile | undefined) => void
  },
  key: string,
  value: string | boolean
):
  | { readonly ok: true; readonly value?: string | boolean | undefined }
  | { readonly ok: false; readonly error: string } {
  if (key === "reasoningEffort" && typeof value === "string") {
    target.setReasoningEffort(value as ReasoningEffortProfile)
    return { ok: true, value }
  }
  if (key === "outputStyle" && typeof value === "string") {
    const res = target.setOutputStyle(value)
    return res.ok && res.style
      ? { ok: true, value: res.style.name }
      : { ok: false, error: res.message }
  }
  if (key === "color" && typeof value === "string") {
    target.setSessionColor(value as TColor)
    return { ok: true, value }
  }
  if (key === "prefersReducedMotion" && typeof value === "boolean") {
    target.setPrefersReducedMotion(value)
    return { ok: true, value }
  }
  if (key === "subagentEffort" && typeof value === "string") {
    target.setSubagentEffort(value === "inherit" ? undefined : (value as ReasoningEffortProfile))
    return { ok: true, value }
  }
  return { ok: true, value }
}

export function addSessionDirectory(
  cwd: string,
  additionalDirs: Array<string>,
  dirPath: string
): {
  readonly ok: boolean
  readonly path?: string | undefined
  readonly alreadyAdded?: boolean | undefined
  readonly error?: string | undefined
} {
  const trimmed = dirPath.trim()
  if (trimmed.length === 0) return { ok: false, error: "Directory path must not be empty." }
  const resolved = path.resolve(cwd, expandHomeDirPrefix(trimmed))
  let canonical = resolved
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) return { ok: false, error: `Not a directory: ${resolved}` }
    canonical = fs.realpathSync(resolved)
  } catch {
    return { ok: false, error: `Directory does not exist or is unreadable: ${resolved}` }
  }
  if (additionalDirs.includes(canonical)) return { ok: true, path: canonical, alreadyAdded: true }
  additionalDirs.push(canonical)
  return { ok: true, path: canonical, alreadyAdded: false }
}

export function removeSessionDirectory(
  cwd: string,
  additionalDirs: Array<string>,
  dirPath: string
): boolean {
  const trimmed = dirPath.trim()
  if (trimmed.length === 0) return false
  const resolved = path.resolve(cwd, expandHomeDirPrefix(trimmed))
  const canonical = canonicalizeDirForSession(cwd, trimmed)
  let removed = false
  for (let idx = additionalDirs.length - 1; idx >= 0; idx -= 1) {
    const existing = additionalDirs[idx]!
    if (existing === canonical || existing === resolved) {
      additionalDirs.splice(idx, 1)
      removed = true
    }
  }
  return removed
}

export function removeSessionPermissionRule<
  TRule extends {
    readonly toolName: string
    readonly behavior: string
    readonly pattern?: string | undefined
  }
>(
  configuredPermissionRules: Array<TRule>,
  sessionAllowRules: Array<TRule>,
  rule: {
    readonly toolName: string
    readonly behavior: string
    readonly pattern?: string | undefined
  }
): { readonly nextConfigured: Array<TRule>; readonly removed: boolean } {
  const targetPattern = rule.pattern?.trim() || undefined
  const matchesTarget = (c: TRule): boolean =>
    c.toolName === rule.toolName &&
    c.behavior === rule.behavior &&
    (c.pattern?.trim() || undefined) === targetPattern
  let removed = false
  const nextConfigured = configuredPermissionRules.filter((c) => {
    if (matchesTarget(c)) {
      removed = true
      return false
    }
    return true
  })
  for (let idx = sessionAllowRules.length - 1; idx >= 0; idx -= 1) {
    if (matchesTarget(sessionAllowRules[idx]!)) {
      sessionAllowRules.splice(idx, 1)
      removed = true
    }
  }
  return { nextConfigured, removed }
}
