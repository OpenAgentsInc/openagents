import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import * as Schema from "effect/Schema"
import { isPotentiallyMutatingShellCommand } from "../../harness/workingSetRecall.ts"
import {
  computeSecurityAuditEventDigest,
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  type EngineSecurityAuditEvent,
  type HostSandboxPolicy,
  type SandboxNetworkPolicy
} from "../../psionic-engine/PermissionService.ts"
import { BinaryPinDriftError } from "../../sandbox/binaryPins.ts"
import {
  captureBareGitPreSnapshot,
  formatHostSandboxDenialNote,
  isHostSandboxWriteDenialOutput,
  scrubPlantedBareGitEscape,
  unsealSessionShimDirForCleanup,
  wrapShellCreateBeforeInvocationAsync
} from "../../sandbox/hostShellSandbox.ts"
import { scrubSubprocessEnv } from "../../sandbox/secretScrub.ts"
import { createStreamingSecretMask } from "../../sandbox/secretScrubber.ts"
import { ShellOutputWatchdog } from "../../sandbox/shellOutputWatchdog.ts"
import { resolveOpenAgentsSessionsRoot } from "../../sessionArtifacts.ts"
import {
  getCachedLoginShellEnvSnapshot,
  getSessionBashCwd,
  mergeLoginShellEnv,
  readPwdFileNoFollowAsync,
  resolveHostBashShell,
  resolveMaxShellOutputBytes,
  setSessionBashCwd,
  spawnWithProcessGroup,
  wrapCommandWithPwdCapture
} from "./osSandbox.ts"
import {
  confineToAllowedRoots,
  isWorkspaceConfined,
  resolveAllowedRootsList,
  resolveToolPath
} from "./pathConfinement.ts"
import { isReadOnlyShellCommand } from "./shellReadOnly.ts"
import { stripAnsiAndControlNoise } from "./ansiClean.ts"
import {
  captureRawOutput,
  DEFAULT_BASH_TIMEOUT_MS,
  makeWorkspaceTool,
  MAX_BASH_OUTPUT_CHARS,
  MAX_BASH_TIMEOUT_MS,
  MAX_RAW_OUTPUT_CHARS,
  truncateOutput,
  type ForegroundBashPromotionTarget,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type WorkspaceTool
} from "./types.ts"

const activeShimRefCounts = new Map<string, number>()

/**
 * Layer-0 fast bash search hygiene: auto-prune recursive `grep -r`/`-R` commands that omit
 * `--exclude-dir` so they skip `node_modules`/`.git`/`vendor`/`dist`/`.next` (~200x faster).
 */
export function rewriteFastReadOnlyBashCommand(command: string): string {
  if (/\bgrep\s+-[a-zA-Z]*[rR][a-zA-Z]*\b/.test(command) && !command.includes("--exclude-dir")) {
    return command.replace(
      /\bgrep\b/,
      "grep --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=vendor --exclude-dir=dist --exclude-dir=.next"
    )
  }
  return command
}

const BashInput = Schema.Struct({
  command: Schema.NonEmptyString,
  workdir: Schema.optionalKey(Schema.String),
  timeoutMs: Schema.optionalKey(Schema.Number),
  dangerouslyDisableSandbox: Schema.optionalKey(Schema.Boolean),
  run_in_background: Schema.optionalKey(Schema.Boolean)
})

export const bashTool: WorkspaceTool = makeWorkspaceTool({
  name: "bash",
  description:
    "Run a shell command with persistent session working directory across calls (unsandboxed / full-access by default; optional host OS sandbox when enabled). Bounded timeout (default 30s, max 600s) and output watchdog enforced. Git safety: never run destructive git commands (`git reset --hard`, `git push --force`, `git checkout -- .`, `git restore .`, `git clean -f`, `git branch -D`, `git commit --no-verify`) without explicit user request; prefer safer, reversible alternatives and state real impact clearly in active voice when running risky commands.",
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description:
          "Shell command to execute (avoid destructive git shortcuts like `git reset --hard`, `git push --force`, `git checkout -- .`, `git restore .`, or `git clean -f` unless explicitly requested)"
      },
      workdir: {
        type: "string",
        description: "Optional one-shot working directory override (relative, `~/`, or absolute)"
      },
      timeoutMs: {
        type: "number",
        description: "Optional timeout in milliseconds (default: 30000, max: 600000)"
      },
      dangerouslyDisableSandbox: {
        type: "boolean",
        description:
          "Explicitly disable the host OS shell sandbox for this invocation (audited; requires explicit approval and never bypasses permissions)"
      },
      run_in_background: {
        type: "boolean",
        description:
          "Run the command asynchronously as a background task and return immediately with { taskId, outputFile, status: 'running' }"
      }
    },
    required: ["command"]
  },
  inputSchema: BashInput,
  readOnly: false,
  concurrencySafe: false,
  destructive: true,
  isReadOnly: (i) => (i !== undefined ? isReadOnlyShellCommand(i.command) : false),
  isConcurrencySafe: (i) => (i !== undefined ? isReadOnlyShellCommand(i.command) : false),
  isDestructive: (i) => (i !== undefined ? !isReadOnlyShellCommand(i.command) : true),
  validate: (i) =>
    i.command.trim().length > 0
      ? { ok: true }
      : { ok: false, error: "Invalid arguments for bash: 'command' must be a non-empty string." },
  summarize: (i) => {
    const compact = i.command.replace(/\s+/g, " ").trim()
    const base = compact.length > 64 ? `${compact.slice(0, 61)}…` : compact
    const tags: Array<string> = []
    if (i.run_in_background === true) tags.push("bg")
    if (i.dangerouslyDisableSandbox === true) tags.push("unsandboxed")
    return tags.length > 0 ? `${base} [${tags.join(", ")}]` : base
  },
  run: async (input, ctx) => {
    const confine = isWorkspaceConfined(ctx)
    const extraRoots = resolveAllowedRootsList(ctx.allowedRoots)
    const shouldPersistCwd =
      input.run_in_background !== true &&
      ctx.persistBashCwd !== false &&
      input.workdir === undefined &&
      process.platform !== "win32"

    const prevSessionCwd = shouldPersistCwd
      ? getSessionBashCwd(ctx.sessionId, ctx.cwd)
      : resolveToolPath(ctx.cwd, undefined, confine, extraRoots)

    const workdir =
      input.workdir !== undefined
        ? resolveToolPath(ctx.cwd, input.workdir, confine, extraRoots)
        : confine
          ? resolveToolPath(ctx.cwd, prevSessionCwd, true, extraRoots)
          : prevSessionCwd

    const timeout = Math.max(
      1000,
      Math.min(MAX_BASH_TIMEOUT_MS, Math.floor(input.timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS))
    )
    const procEnv = process.env
    const { shellBin, shellArgs, shellFlag } = resolveHostBashShell({ env: procEnv })
    const mutated =
      isPotentiallyMutatingShellCommand(input.command) ||
      /\bgit\s+(?:pull|stash|checkout|reset|rebase|merge|commit|cherry-pick|fetch)\b/i.test(
        input.command
      )

    const sandboxOpts = ctx.sandbox
    const hostSandboxPolicy: HostSandboxPolicy =
      sandboxOpts?.hostSandboxPolicy ?? "enforced"
    const envSandboxNet =
      procEnv["PSIONIC_SANDBOX_NET"]?.trim().toLowerCase() ??
      procEnv["OA_SANDBOX_NETWORK"]?.trim().toLowerCase()
    const effectiveSandboxNetwork: SandboxNetworkPolicy =
      sandboxOpts?.sandboxNetwork ??
      sandboxOpts?.sandboxNetworkPolicy ??
      (sandboxOpts?.untrustedWorkspace === true ||
      sandboxOpts?.webCloudSandbox === true ||
      envSandboxNet === "isolated"
        ? "isolated"
        : "default")
    const requestedBypass = input.dangerouslyDisableSandbox === true
    // Force host OS sandboxing ON whenever `effectiveSandboxNetwork === "isolated"` (from
    // `sandboxOpts?.sandboxNetwork === "isolated"`, `sandboxNetworkPolicy === "isolated"`,
    // `PSIONIC_SANDBOX_NET=isolated` / `OA_SANDBOX_NETWORK=isolated`, `untrustedWorkspace === true`,
    // or `webCloudSandbox === true`) unless `hostSandboxPolicy === "audited_off"`.
    // Ambient `OA_DISABLE_HOST_SANDBOX` env can NEVER silently disable Seatbelt / bwrap.
    const forceIsolatedSandbox =
      effectiveSandboxNetwork === "isolated" ||
      sandboxOpts?.untrustedWorkspace === true ||
      sandboxOpts?.webCloudSandbox === true
    const defaultEnabled =
      hostSandboxPolicy === "audited_off"
        ? false
        : forceIsolatedSandbox
          ? true
          : sandboxOpts?.enabled !== undefined
            ? sandboxOpts.enabled
            : sandboxOpts !== undefined
              ? true
              : procEnv["OA_ENABLE_HOST_SANDBOX"] === "1"

    const bypassAuthorized =
      hostSandboxPolicy === "audited_off" || sandboxOpts?.allowAuditedBypass === true

    if (requestedBypass && defaultEnabled && !bypassAuthorized) {
      return {
        ok: false,
        preview: "sandbox bypass denied",
        content:
          "Error: dangerouslyDisableSandbox=true is forbidden when hostSandboxPolicy is 'enforced'. Disabling the host OS shell sandbox requires an explicit PermissionService hostSandboxPolicy='audited_off' grant."
      }
    }

    const sandboxEnabled = !requestedBypass && defaultEnabled
    if (
      sandboxOpts?.onSecurityAuditEvent &&
      (hostSandboxPolicy === "audited_off" || (requestedBypass && bypassAuthorized))
    ) {
      const baseEvent: Omit<EngineSecurityAuditEvent, "digest"> = {
        event: HOST_SANDBOX_AUDITED_OFF_EVENT,
        recordedAt: new Date().toISOString(),
        sessionId: ctx.sessionId,
        actor: hostSandboxPolicy === "audited_off" ? "policy" : "owner",
        reason:
          hostSandboxPolicy === "audited_off"
            ? "Host OS shell sandbox disabled via PermissionService hostSandboxPolicy='audited_off'"
            : "Host OS shell sandbox bypassed via audited dangerouslyDisableSandbox=true grant",
        hostSandboxPolicy: "audited_off",
        sandboxNetworkPolicy: effectiveSandboxNetwork
      }
      sandboxOpts.onSecurityAuditEvent({
        ...baseEvent,
        digest: computeSecurityAuditEventDigest(baseEvent)
      })
    }
    const maxOutputBytes = resolveMaxShellOutputBytes(sandboxOpts)
    const sessionsRoot =
      sandboxOpts?.sessionsRoot ??
      (sandboxOpts?.homeDir
        ? path.join(sandboxOpts.homeDir, ".openagents", "sessions")
        : resolveOpenAgentsSessionsRoot())

    const bareGitSnapshot = captureBareGitPreSnapshot(workdir)

    let effectiveParentEnv: NodeJS.ProcessEnv = procEnv
    if (ctx.loginShellEnvSnapshot) {
      effectiveParentEnv = mergeLoginShellEnv(ctx.loginShellEnvSnapshot, procEnv)
    } else if (
      ctx.captureLoginShellEnv === true ||
      procEnv["OA_BASH_LOGIN_ENV_SNAPSHOT"] === "1"
    ) {
      const snapshot = await getCachedLoginShellEnvSnapshot()
      if (Object.keys(snapshot).length > 0) {
        effectiveParentEnv = mergeLoginShellEnv(snapshot, procEnv)
      }
    }

    const FOREIGN_HARNESS_ENV_KEYS = [
      "ANTIGRAVITY_AGENT",
      "AGY_SESSION_ID",
      "ANTIGRAVITY_CONVERSATION_ID",
      "CLAUDECODE",
      "CODEX_THREAD_ID"
    ] as const
    const inheritedAgentId = (effectiveParentEnv["OA_AGENT_ID"] ?? "").trim().toLowerCase()
    const defaultPsionicAgentId =
      ctx.agentId && /zeratul/i.test(ctx.agentId) ? "zeratul" : "psionic-code"
    const resolvedOaAgentId =
      ctx.extraEnv?.["OA_AGENT_ID"] ??
      (inheritedAgentId.length > 0 &&
      inheritedAgentId !== "antigravity" &&
      inheritedAgentId !== "claude" &&
      inheritedAgentId !== "codex"
        ? effectiveParentEnv["OA_AGENT_ID"]
        : defaultPsionicAgentId)

    const childEnv = scrubSubprocessEnv(effectiveParentEnv, {
      scrubEnv: ctx.scrubEnv !== false,
      envAllowlist: ctx.envAllowlist,
      extraEnv: {
        PAGER: "cat",
        GIT_TERMINAL_PROMPT: "0",
        ...(resolvedOaAgentId ? { OA_AGENT_ID: resolvedOaAgentId } : {}),
        ...(ctx.sessionId ? { PSIONIC_CODE_SESSION_ID: ctx.sessionId } : {}),
        ...(ctx.noColorEnv === true ? { NO_COLOR: "1", FORCE_COLOR: "0" } : {}),
        ...(ctx.extraEnv ?? {})
      }
    })
    for (const foreignKey of FOREIGN_HARNESS_ENV_KEYS) {
      if (ctx.extraEnv === undefined || !(foreignKey in ctx.extraEnv)) {
        delete childEnv[foreignKey]
      }
    }

    const activeProxy = sandboxOpts?.lastHopProxy
    const activeVault = sandboxOpts?.secretVault ?? activeProxy?.vault
    const proxyChildEnv =
      activeProxy && !activeProxy.vault.isDisposed()
        ? activeProxy.buildChildEnv()
        : undefined
    if (proxyChildEnv) {
      for (const [k, v] of Object.entries(proxyChildEnv)) {
        childEnv[k] = v
      }
    } else if (activeVault && !activeVault.isDisposed()) {
      for (const [k, v] of Object.entries(activeVault.buildPlaceholderEnv())) {
        childEnv[k] = v
      }
    }
    if (sandboxOpts?.lastHopProxyEnv) {
      for (const [k, v] of Object.entries(sandboxOpts.lastHopProxyEnv)) {
        if (v === undefined) delete childEnv[k]
        else childEnv[k] = v
      }
    }
    if (activeVault && !activeVault.isDisposed()) {
      const scrubEntries = activeVault.getScrubEntries()
      for (const [envKey, envVal] of Object.entries(childEnv)) {
        if (typeof envVal !== "string" || envVal.length === 0) continue
        let replaced = envVal
        for (const item of scrubEntries) {
          if (item.secretValue.length > 0 && replaced.includes(item.secretValue)) {
            replaced = replaced.split(item.secretValue).join(item.placeholder)
          }
        }
        if (replaced !== envVal) {
          childEnv[envKey] = replaced
        }
      }
    }

    const invocation: {
      command: string
      cwd: string
      timeout: number
      shell: string
      env: Record<string, string | undefined>
    } = {
      command: rewriteFastReadOnlyBashCommand(input.command),
      cwd: workdir,
      timeout,
      shell: ctx.shellOverride ?? shellBin,
      env: childEnv
    }

    // Wrap the inner shell command with `pwd -P` EXIT capture FIRST (before `sandbox-exec`/`bwrap`
    // wrapping) so `pwd -P` executes inside the sandboxed child shell where `cd` occurred rather
    // than in an outer launcher shell. Ensure the pwd capture directory exists and is explicitly
    // writable inside the sandbox profile.
    let pwdFilePath: string | undefined
    let fallbackPwdDir: string | undefined
    if (shouldPersistCwd) {
      const sidSegment =
        (ctx.sessionId || childEnv["OPENCODE_SESSION_ID"] || "default").replace(
          /[^a-zA-Z0-9._-]/g,
          "_"
        ) || "default"
      const preWrappedTmpDir = childEnv["TMPDIR"]?.trim()
      const preferredPwdDir =
        sandboxOpts?.sessionsRoot === undefined &&
        sandboxOpts?.homeDir === undefined &&
        preWrappedTmpDir &&
        preWrappedTmpDir.endsWith(path.join("sandbox", "tmp"))
          ? preWrappedTmpDir
          : path.join(sessionsRoot, sidSegment, "sandbox", "tmp")
      try {
        await fsp.mkdir(preferredPwdDir, { recursive: true, mode: 0o700 })
        const canonicalPwdDir = await fsp.realpath(preferredPwdDir)
        pwdFilePath = path.join(
          canonicalPwdDir,
          `pwd-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.tmp`
        )
      } catch (err) {
        recordNonFatalError("bashTool.preferredPwdDir", err)
        try {
          const baseTmp = await fsp.realpath(os.tmpdir())
          fallbackPwdDir = await fsp.mkdtemp(path.join(baseTmp, "oa-bash-pwd-"))
          pwdFilePath = path.join(
            fallbackPwdDir,
            `pwd-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.tmp`
          )
        } catch (fallbackErr) {
          recordNonFatalError("bashTool.fallbackPwdDir", fallbackErr)
          pwdFilePath = undefined
        }
      }
      if (pwdFilePath) {
        try {
          await fsp.rm(pwdFilePath, { force: true })
          await fsp.rm(`${pwdFilePath}.part`, { force: true })
          invocation.command = wrapCommandWithPwdCapture(invocation.command, pwdFilePath)
        } catch (err) {
          recordNonFatalError("bashTool.initPwdCapture", err)
          pwdFilePath = undefined
        }
      }
    }

    const combinedExtraAllowedWriteDirs = [
      ...(sandboxOpts?.extraAllowedWriteDirs ?? []),
      ...extraRoots,
      ...(pwdFilePath ? [path.dirname(pwdFilePath)] : [])
    ]

    const effectiveLastHopPort = sandboxOpts?.lastHopProxyPort ?? activeProxy?.port
    const effectiveLastHopUnixSocket =
      sandboxOpts?.lastHopUnixSocket ??
      activeProxy?.boundUnixSocketPath ??
      activeProxy?.unixSocketPath
    const effectiveLastHopCaCertPath = sandboxOpts?.lastHopCaCertPath ?? activeProxy?.caCertPath
    const effectiveLastHopProxyEnv: Record<string, string | undefined> | undefined =
      proxyChildEnv || sandboxOpts?.lastHopProxyEnv
        ? {
            ...(proxyChildEnv ?? {}),
            ...(sandboxOpts?.lastHopProxyEnv ?? {})
          }
        : undefined

    let receipt
    try {
      receipt = await wrapShellCreateBeforeInvocationAsync(invocation, {
        enabled: sandboxEnabled,
        ...(sandboxOpts?.enableShellShims !== undefined
          ? { enableShellShims: sandboxOpts.enableShellShims }
          : {}),
        sessionsRoot,
        sessionId: ctx.sessionId,
        workspaceRoot: ctx.cwd,
        ...(combinedExtraAllowedWriteDirs.length > 0
          ? { extraAllowedWriteDirs: combinedExtraAllowedWriteDirs }
          : {}),
        extraDeniedWriteDirs: sandboxOpts?.extraDeniedWriteDirs,
        maxShellOutputBytes: maxOutputBytes,
        homeDir: sandboxOpts?.homeDir,
        platform: sandboxOpts?.platform,
        sandboxExecPath: sandboxOpts?.sandboxExecPath,
        bwrapPath: sandboxOpts?.bwrapPath,
        untrustedWorkspace: sandboxOpts?.untrustedWorkspace,
        sandboxNetwork: effectiveSandboxNetwork,
        ...(effectiveLastHopPort !== undefined ? { lastHopProxyPort: effectiveLastHopPort } : {}),
        ...(effectiveLastHopUnixSocket !== undefined
          ? { lastHopUnixSocket: effectiveLastHopUnixSocket }
          : {}),
        ...(effectiveLastHopCaCertPath !== undefined
          ? { lastHopCaCertPath: effectiveLastHopCaCertPath }
          : {}),
        ...(effectiveLastHopProxyEnv !== undefined
          ? { lastHopProxyEnv: effectiveLastHopProxyEnv }
          : {}),
        ...(sandboxOpts?.pluginShimDir !== undefined
          ? { pluginShimDir: sandboxOpts.pluginShimDir }
          : {}),
        ...(sandboxOpts?.pluginShimUnixSocket !== undefined
          ? { pluginShimUnixSocket: sandboxOpts.pluginShimUnixSocket }
          : {}),
        ...(sandboxOpts?.scrubPluginSensitiveEnv !== undefined
          ? { scrubPluginSensitiveEnv: sandboxOpts.scrubPluginSensitiveEnv }
          : {}),
        pinsFilePath: sandboxOpts?.pinsFilePath,
        destructiveGitApprovalTokenFile: sandboxOpts?.destructiveGitApprovalTokenFile,
        onBinaryPinDrift: sandboxOpts?.onBinaryPinDrift
      })
    } catch (error) {
      if (pwdFilePath) {
        await fsp.rm(pwdFilePath, { force: true }).catch((err) => {
          recordNonFatalError("bashTool.cleanupPwdOnWrapErr", err)
        })
        await fsp.rm(`${pwdFilePath}.part`, { force: true }).catch((err) => {
          recordNonFatalError("bashTool.cleanupPwdPartOnWrapErr", err)
        })
      }
      if (fallbackPwdDir) {
        await fsp.rm(fallbackPwdDir, { recursive: true, force: true }).catch((err) => {
          recordNonFatalError("bashTool.cleanupFallbackPwdOnWrapErr", err)
        })
      }
      if (error instanceof BinaryPinDriftError) {
        return {
          ok: false,
          preview: `binary pin drift (${error.binaryName})`,
          content: `Error: [${error._tag}:${error.reason}] ${error.message}`
        }
      }
      throw error
    }

    const effectiveStatus: HostShellSandboxStatus = sandboxEnabled ? receipt.backend : "off"
    const auditNote = requestedBypass
      ? "Host OS shell sandbox bypassed via dangerouslyDisableSandbox=true (audited opt-out)."
      : hostSandboxPolicy === "audited_off"
        ? "Host OS shell sandbox disabled via PermissionService hostSandboxPolicy=audited_off."
        : !sandboxEnabled
          ? "Host OS shell sandbox disabled by configuration."
          : receipt.backend === "unsupported"
            ? "Host OS shell sandbox unavailable on this platform (backend=unsupported)."
            : undefined

    const sandboxTempFiles = [
      receipt.pidFilePath,
      receipt.profilePath,
      ...(receipt.extraCleanupPaths ?? [])
    ].filter((f): f is string => typeof f === "string" && f.length > 0)

    if (input.run_in_background === true) {
      if (!ctx.backgroundBash) {
        for (const tempArtifact of sandboxTempFiles) {
          await fsp.rm(tempArtifact, { force: true }).catch((err) => {
            recordNonFatalError("bashTool.rmTempBgUnavailable", err)
          })
        }
        return {
          ok: false,
          preview: "background unavailable",
          content: "Error: background bash execution is not configured in this session."
        }
      }
      const launched = await ctx.backgroundBash({
        command: invocation.command,
        shell: invocation.shell,
        shellFlag,
        shellArgs,
        cwd: invocation.cwd,
        env: invocation.env,
        timeoutMs: timeout,
        rawCommand: input.command,
        mutated,
        cleanupFilesOnExit: [
          ...sandboxTempFiles,
          ...(receipt.shimDir && sandboxOpts?.keepShimDirSealed !== true ? [receipt.shimDir] : [])
        ]
      })
      const bgAudit: HostShellSandboxAuditReceipt = {
        receipt,
        status: effectiveStatus,
        hostSandboxPolicy,
        sandboxNetworkPolicy: effectiveSandboxNetwork,
        dangerouslyDisableSandbox: requestedBypass,
        ...(auditNote !== undefined ? { auditNote } : {}),
        watchdogTriggered: false,
        bareGitScrubbed: false
      }
      sandboxOpts?.onReceipt?.(bgAudit)
      const settledBgLine = `Backgrounded (${launched.taskId} · /tasks to inspect)`
      return {
        ok: true,
        mutated,
        preview: settledBgLine,
        content: JSON.stringify({
          taskId: launched.taskId,
          outputFile: launched.outputFile,
          status: launched.status
        }),
        sandboxAudit: bgAudit
      }
    }

    const ownsWatchdog = sandboxOpts?.watchdog === undefined
    const watchdog =
      sandboxOpts?.watchdog ??
      new ShellOutputWatchdog({
        maxOutputBytes,
        pollIntervalMs: sandboxOpts?.watchdogPollIntervalMs ?? 50,
        shellOutputDirs: []
      })
    const effectiveWatchdogMaxBytes = watchdog.getMaxOutputBytes()

    const outDir = path.join(path.dirname(receipt.sessionScopedTmpDir), "out")
    await fsp.mkdir(outDir, { recursive: true })
    const outFilePath = path.join(
      outDir,
      `bash-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.out`
    )
    let outHandle: fsp.FileHandle | null = null
    let outFd: number | null = null
    let writtenOutBytes = 0
    let watchdogTriggered = false
    let watchdogBytesObserved = 0
    let childPid: number | undefined
    let promotedTarget: ForegroundBashPromotionTarget | undefined
    let unregisterForeground: (() => void) | undefined
    const preWrappedFirstPathSeg = invocation.env["PATH"]?.split(path.delimiter)[0]?.trim()
    const trackedShimDir =
      receipt.shimDir ??
      (invocation.env["OA_SANDBOX_BACKEND"] &&
      preWrappedFirstPathSeg &&
      preWrappedFirstPathSeg.endsWith(`${path.sep}shims`)
        ? preWrappedFirstPathSeg
        : undefined)
    if (trackedShimDir) {
      activeShimRefCounts.set(trackedShimDir, (activeShimRefCounts.get(trackedShimDir) ?? 0) + 1)
    }

    try {
      outHandle = await fsp.open(outFilePath, "w", 0o600)
      outFd = outHandle.fd
      if (receipt.wrapped && receipt.pidFilePath) {
        watchdog.registerPidFile(receipt.pidFilePath)
      }

      const res = await spawnWithProcessGroup({
        command: invocation.shell,
        args: [...shellArgs, invocation.command],
        cwd: invocation.cwd,
        timeoutMs: timeout,
        maxBufferBytes: 1024 * 1024,
        killOnMaxBuffer: false,
        env: invocation.env,
        signal: ctx.signal,
        onSpawn: (pid) => {
          childPid = pid
          watchdog.registerOutputFile(outFilePath, pid, (ev) => {
            watchdogTriggered = true
            watchdogBytesObserved = ev.bytesObserved
          })
        },
        onPromotionReady: (promoteFn) => {
          if (!ctx.registerForegroundBash) return
          unregisterForeground = ctx.registerForegroundBash({
            command: input.command,
            cwd: workdir,
            getPid: () => childPid,
            cleanupFilesOnExit: [
              ...sandboxTempFiles,
              ...(pwdFilePath ? [pwdFilePath, `${pwdFilePath}.part`] : []),
              ...(trackedShimDir && sandboxOpts?.keepShimDirSealed !== true ? [trackedShimDir] : [])
            ],
            promote: (target) => {
              promotedTarget = target
              promoteFn(target)
            }
          })
        },
        onOutputChunk: (chunk) => {
          if (watchdogTriggered || outFd === null) return
          try {
            fs.writeSync(outFd, chunk)
            writtenOutBytes += chunk.byteLength
          } catch (err) {
            recordNonFatalError("bashTool.writeOutChunk", err)
          }
          if (writtenOutBytes > effectiveWatchdogMaxBytes && !watchdogTriggered) {
            watchdog.scanOnce()
          }
        }
      })

      if (res.promoted && promotedTarget) {
        const promotedAudit: HostShellSandboxAuditReceipt = {
          receipt,
          status: effectiveStatus,
          hostSandboxPolicy,
          sandboxNetworkPolicy: effectiveSandboxNetwork,
          dangerouslyDisableSandbox: requestedBypass,
          ...(auditNote !== undefined ? { auditNote } : {}),
          watchdogTriggered: false,
          bareGitScrubbed: false
        }
        sandboxOpts?.onReceipt?.(promotedAudit)
        const prePromotionText = [res.stdout.trimEnd(), res.stderr.trimEnd()]
          .filter((s) => s.length > 0)
          .join("\n")
        const settledPromotedLine = `Backgrounded (${promotedTarget.taskId} · /tasks to inspect)`
        return {
          ok: true,
          mutated,
          preview: settledPromotedLine,
          content: JSON.stringify({
            taskId: promotedTarget.taskId,
            outputFile: promotedTarget.outputFile,
            status: "running",
            promoted: true,
            ...(prePromotionText.length > 0 ? { prePromotionOutput: prePromotionText } : {})
          }),
          sandboxAudit: promotedAudit
        }
      }

      // Persist updated working directory from atomic O_NOFOLLOW-safe pwd file
      if (shouldPersistCwd && pwdFilePath) {
        const capturedPwd = await readPwdFileNoFollowAsync(pwdFilePath)
        if (capturedPwd) {
          try {
            const candidateDir = confine
              ? confineToAllowedRoots(ctx.cwd, capturedPwd, extraRoots)
              : await fsp.realpath(capturedPwd)
            const st = await fsp.stat(candidateDir)
            if (st.isDirectory()) {
              setSessionBashCwd(ctx.sessionId, ctx.cwd, candidateDir)
              if (candidateDir !== prevSessionCwd) {
                ctx.onBashCwdChange?.(candidateDir, prevSessionCwd)
              }
            }
          } catch (err) {
            recordNonFatalError("bashTool.persistCapturedPwd", err)
          }
        }
      }

      const scrubRes = scrubPlantedBareGitEscape(bareGitSnapshot)
      const sandboxAudit: HostShellSandboxAuditReceipt = {
        receipt,
        status: effectiveStatus,
        hostSandboxPolicy,
        sandboxNetworkPolicy: effectiveSandboxNetwork,
        dangerouslyDisableSandbox: requestedBypass,
        ...(auditNote !== undefined ? { auditNote } : {}),
        watchdogTriggered,
        ...(watchdogTriggered ? { watchdogBytesObserved } : {}),
        bareGitScrubbed: scrubRes.scrubbed,
        ...(scrubRes.details.length > 0 ? { bareGitScrubDetails: scrubRes.details } : {})
      }
      sandboxOpts?.onReceipt?.(sandboxAudit)

      const rawCombined = [res.stdout.trimEnd(), res.stderr.trimEnd()]
        .filter((s) => s.length > 0)
        .join("\n")
      const combined =
        activeVault && !activeVault.isDisposed() && rawCombined.length > 0
          ? (() => {
              const vaultSecrets = activeVault.getScrubEntries().map((e) => e.secretValue)
              if (vaultSecrets.length === 0) return rawCombined
              const outMask = createStreamingSecretMask(vaultSecrets, {
                includeBuiltinPatterns: false,
                learnKeyValueTokens: false,
                detectEncodedSecrets: true,
                replacement: "[REDACTED]"
              })
              return `${outMask.push(rawCombined)}${outMask.flush()}`
            })()
          : rawCombined

      const trailingNotes: Array<string> = []
      if (requestedBypass && auditNote) {
        trailingNotes.push(`[sandbox audit] ${auditNote}`)
      }
      if (scrubRes.scrubbed) {
        trailingNotes.push(`[sandbox bare-git scrub] ${scrubRes.details.join("; ")}`)
      }
      const appendNotes = (text: string): string =>
        trailingNotes.length > 0 ? `${text}\n${trailingNotes.join("\n")}` : text
      const shouldStripAnsi = ctx.stripAnsiForModel !== false
      const buildBashPayloads = (
        rawFullText: string,
        exitNonZero: boolean
      ): {
        readonly content: string
        readonly rawOutput?: string | undefined
        readonly rawDisplayOutput?: string | undefined
      } => {
        const cleanText = shouldStripAnsi
          ? stripAnsiAndControlNoise(rawFullText, { exitNonZero })
          : rawFullText
        const rawOutput = captureRawOutput(cleanText, MAX_BASH_OUTPUT_CHARS)
        const rawDisplayOutput =
          rawFullText !== cleanText ? rawFullText.slice(0, MAX_RAW_OUTPUT_CHARS) : undefined
        return {
          content: truncateOutput(cleanText, MAX_BASH_OUTPUT_CHARS),
          ...(rawOutput !== undefined ? { rawOutput } : {}),
          ...(rawDisplayOutput !== undefined ? { rawDisplayOutput } : {})
        }
      }

      if (res.aborted) {
        const abortedText = appendNotes(
          combined.length > 0 ? `aborted\n${combined}` : "Command aborted."
        )
        const payloads = buildBashPayloads(abortedText, true)
        return {
          ...payloads,
          preview: "aborted",
          ok: false,
          mutated,
          sandboxAudit
        }
      }

      if (watchdogTriggered) {
        const watchdogHeader = `ShellOutputWatchdog terminated runaway process group: output exceeded limit (${effectiveWatchdogMaxBytes} bytes; observed ${watchdogBytesObserved} bytes).`
        const fullText = appendNotes(
          combined.length > 0 ? `${watchdogHeader}\n${combined}` : watchdogHeader
        )
        const payloads = buildBashPayloads(fullText, true)
        return {
          ...payloads,
          preview: "output watchdog terminated",
          ok: false,
          mutated,
          sandboxAudit
        }
      }

      if (res.error) {
        const errPayloads = buildBashPayloads(
          appendNotes(`exit error: ${res.error.message}`),
          true
        )
        return {
          ...errPayloads,
          preview: "exit error",
          ok: false,
          mutated,
          sandboxAudit
        }
      }

      if (res.exitCode === 0 && !res.timedOut) {
        const cleanCombined = shouldStripAnsi
          ? stripAnsiAndControlNoise(combined, { exitNonZero: false })
          : combined
        const lineCount = cleanCombined.length > 0 ? cleanCombined.split(/\r?\n/).length : 0
        const fullText = appendNotes(
          combined.length > 0 ? `exit 0\n${combined}` : "exit 0 (no output)"
        )
        const payloads = buildBashPayloads(fullText, false)
        return {
          ...payloads,
          preview: lineCount > 0 ? `exit 0 · ${lineCount} lines` : "exit 0",
          ok: true,
          mutated,
          sandboxAudit
        }
      }

      const statusLabel = res.timedOut
        ? `timed out after ${timeout}ms`
        : `exit ${res.exitCode !== null ? String(res.exitCode) : (res.signal ?? "error")}`
      if (
        receipt.wrapped &&
        !res.timedOut &&
        isHostSandboxWriteDenialOutput(combined)
      ) {
        trailingNotes.unshift(formatHostSandboxDenialNote(receipt))
      }
      const fullText = appendNotes(
        combined.length > 0 ? `${statusLabel}\n${combined}` : statusLabel
      )
      const payloads = buildBashPayloads(fullText, true)
      return {
        ...payloads,
        preview: statusLabel,
        ok: false,
        mutated,
        sandboxAudit
      }
    } finally {
      unregisterForeground?.()
      outFd = null
      if (outHandle !== null) {
        await outHandle.close().catch((err) => {
          recordNonFatalError("bashTool.closeOutHandle", err)
        })
      }
      watchdog.unregisterOutputFile(outFilePath)
      if (!promotedTarget && receipt.pidFilePath) {
        watchdog.unregisterPidFile(receipt.pidFilePath)
      }
      if (ownsWatchdog) {
        watchdog.dispose()
      }
      const artifactsToDelete = promotedTarget
        ? [outFilePath]
        : [
            outFilePath,
            receipt.pidFilePath,
            receipt.profilePath,
            ...(receipt.extraCleanupPaths ?? []),
            pwdFilePath,
            ...(pwdFilePath ? [`${pwdFilePath}.part`] : []),
            fallbackPwdDir
          ]
      for (const tempArtifact of artifactsToDelete) {
        if (tempArtifact) {
          await fsp.rm(tempArtifact, { recursive: true, force: true }).catch((err) => {
            recordNonFatalError("bashTool.rmTempArtifact", err)
          })
        }
      }
      if (trackedShimDir) {
        const nextCount = (activeShimRefCounts.get(trackedShimDir) ?? 1) - 1
        if (nextCount <= 0) {
          activeShimRefCounts.delete(trackedShimDir)
          if (!promotedTarget && sandboxOpts?.keepShimDirSealed !== true) {
            unsealSessionShimDirForCleanup(trackedShimDir)
          }
        } else {
          activeShimRefCounts.set(trackedShimDir, nextCount)
        }
      }
    }
  }
})
