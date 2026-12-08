import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { Data, Context, Effect, Layer } from "effect"
import {
  formatPushHooksElicitationCommand,
  HUSKY_V9_SHIM_CONTENT,
  PUSH_HOOK_NAMES,
  type PushHookConfiguredCommand,
  type PushHooksApprovalDetailsData
} from "@openagentsinc/shared/git-push-hooks.ts"
import { type ManagedRuntimeMode } from "@openagentsinc/shared/managed-policy.ts"
import type { PendingPermit } from "@openagentsinc/shared/wire.ts"
import { type ManagedPolicyApi } from "./ManagedPolicy.ts"

export type GitPushHookErrorCode =
  | "hooks_discovery_failed"
  | "hook_unreadable"
  | "approval_required"
  | "digest_mismatch"
  | "launcher_prepare_failed"

export class GitPushHookError extends Data.TaggedError("GitPushHookError")<{
  readonly code: GitPushHookErrorCode
  readonly message: string
  readonly pushHooks?: PushHooksApprovalDetailsData | undefined
}> {
  constructor(code: GitPushHookErrorCode, message: string, pushHooks?: PushHooksApprovalDetailsData | undefined) {
    super({ code, message, ...(pushHooks !== undefined ? { pushHooks } : {}) })
  }
}

export interface DiscoveredHookFile {
  readonly name: string
  readonly file: string
}

export interface DiscoveredConfiguredHook {
  readonly name: string
  readonly command: string
  readonly pushEvents: ReadonlyArray<string>
}

export interface PushHookInspectionResult {
  readonly hooksDir: string
  readonly hooks: ReadonlyArray<DiscoveredHookFile>
  readonly files: ReadonlyArray<string>
  readonly configured: ReadonlyArray<DiscoveredConfiguredHook>
  readonly commands: ReadonlyArray<PushHookConfiguredCommand>
  readonly digest: string | null
  readonly hasActiveHooks: boolean
}

export interface PreparedGitPushPlan {
  readonly mode: "bypass" | "hooks_disabled" | "approved_hooks"
  readonly gitArgsPrefix: ReadonlyArray<string>
  readonly gitEnv: Readonly<Record<string, string>>
  readonly approvedDigest: string | null
  readonly cleanup: () => Promise<void>
}

export interface GitExecOutput {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export type GitCommandRunner = (
  cwd: string,
  args: ReadonlyArray<string>,
  env?: Readonly<Record<string, string | undefined>>
) => Promise<GitExecOutput>

const defaultGitRunner: GitCommandRunner = (cwd, args, env) =>
  new Promise((resolve, reject) => {
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env }
    if (env) {
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) {
          delete mergedEnv[k]
        } else {
          mergedEnv[k] = v
        }
      }
    }
    execFile(
      "git",
      [...args],
      { cwd, env: mergedEnv, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err && typeof (err as NodeJS.ErrnoException).code === "string") {
          reject(err)
          return
        }
        const exitCode =
          err && typeof (err as { code?: unknown }).code === "number"
            ? Number((err as { code?: number }).code)
            : err
              ? 1
              : 0
        resolve({ exitCode, stdout: stdout ?? "", stderr: stderr ?? "" })
      }
    )
  })

const sha256Hex = (input: string | Uint8Array): string =>
  createHash("sha256").update(input).digest("hex")

/**
 * Extracts Husky v8 sourced script path (e.g. `. "$(dirname -- "$0")/_/husky.sh"`)
 * in addition to Husky v9 / Vite+ shim detection.
 */
const isHuskyV8Shim = (text: string): boolean =>
  /dirname\s+(?:--\s+)?"\$0".*\/_\/husky\.sh/.test(text)

const readConfiguredHooks = (
  cwd: string,
  runGit: GitCommandRunner
): Effect.Effect<ReadonlyArray<DiscoveredConfiguredHook>, GitPushHookError> =>
  Effect.gen(function*() {
    const listed = yield* Effect.tryPromise({
      try: () =>
        runGit(
          cwd,
          ["config", "--null", "--get-regexp", "^hook\\..+\\.(command|event|enabled)$"],
          { GIT_CONFIG: undefined }
        ),
      catch: (err) =>
        new GitPushHookError(
          "hooks_discovery_failed",
          `Could not read Git configured hooks: ${String(err)}`
        )
    })

    // Git exits 1 with empty stdout when no matching keys exist.
    if (listed.exitCode === 1 && listed.stdout === "") {
      return []
    }
    if (listed.exitCode !== 0) {
      return yield* Effect.fail(
        new GitPushHookError(
          "hooks_discovery_failed",
          `Could not read hooks from Git configuration (exit ${listed.exitCode}).`
        )
      )
    }

    const sections = new Map<string, { command: string; events: Array<string>; off: boolean }>()
    for (const record of listed.stdout.split("\0")) {
      if (record === "") continue
      const nl = record.indexOf("\n")
      const rawKey = nl === -1 ? record : record.slice(0, nl)
      const value = nl === -1 ? undefined : record.slice(nl + 1)
      const match = /^hook\.(.+)\.(command|event|enabled)$/.exec(rawKey)
      if (!match) {
        return yield* Effect.fail(
          new GitPushHookError(
            "hooks_discovery_failed",
            `Unexpected git config hook record: ${rawKey}`
          )
        )
      }
      const hookName = match[1]!
      const field = match[2]!
      const entry = sections.get(hookName) ?? { command: "", events: [], off: false }
      sections.set(hookName, entry)
      if (field === "command") {
        entry.command = value ?? ""
      } else if (field === "enabled") {
        entry.off = /^(false|no|off|0|)$/i.test(value ?? "true")
      } else if (field === "event") {
        if (value === "") {
          entry.events = []
        } else {
          entry.events.push(value ?? PUSH_HOOK_NAMES[0])
        }
      }
    }

    const out: Array<DiscoveredConfiguredHook> = []
    for (const [name, section] of sections) {
      if (section.command === "" && section.events.length === 0) continue
      const pushEvents = section.off
        ? []
        : PUSH_HOOK_NAMES.filter((ev) => section.events.includes(ev))
      out.push({ name, command: section.command, pushEvents })
    }
    out.sort((a, b) => a.name.localeCompare(b.name))
    return out
  })

const readHookFileFailClosed = (
  file: string,
  requireExecutable: boolean,
  platform: NodeJS.Platform
): Effect.Effect<Uint8Array | null, GitPushHookError> =>
  Effect.gen(function*() {
    const statRes = yield* Effect.tryPromise({
      try: () => fs.stat(file),
      catch: (err) => ({
        code:
          typeof err === "object" && err !== null && "code" in err
            ? String((err as { readonly code?: unknown }).code)
            : "",
        message: String(err)
      })
    }).pipe(Effect.result)

    if (statRes._tag === "Failure") {
      const { code, message } = statRes.failure
      // Absent file or non-directory hooksPath like /dev/null -> no hook.
      if (code === "ENOENT" || code === "ENOTDIR") {
        return null
      }
      return yield* Effect.fail(
        new GitPushHookError("hook_unreadable", `Could not stat hook ${file}: ${message}`)
      )
    }

    const stat = statRes.success
    if (!stat.isFile()) return null
    if (requireExecutable && platform !== "win32" && (stat.mode & 0o111) === 0) {
      return null
    }

    const bytes = yield* Effect.tryPromise({
      try: () => fs.readFile(file),
      catch: (err) =>
        new GitPushHookError("hook_unreadable", `Could not read hook ${file}: ${String(err)}`)
    })
    return new Uint8Array(bytes)
  })

const buildGitConfigDisableEnv = (
  baseEnv: Readonly<Record<string, string | undefined>>,
  disabledHookNames: ReadonlyArray<string>
): Readonly<Record<string, string>> => {
  if (disabledHookNames.length === 0) return {}
  const existingCount = Number.parseInt(baseEnv["GIT_CONFIG_COUNT"] ?? "0", 10)
  let count = Number.isFinite(existingCount) && existingCount > 0 ? existingCount : 0
  const env: Record<string, string> = {}
  for (const name of disabledHookNames) {
    env[`GIT_CONFIG_KEY_${count}`] = `hook.${name}.enabled`
    env[`GIT_CONFIG_VALUE_${count}`] = "false"
    count += 1
  }
  env["GIT_CONFIG_COUNT"] = String(count)
  return env
}

const prepareApprovedLauncherDir = (
  stateDir: string,
  hooks: ReadonlyArray<DiscoveredHookFile>,
  platform: NodeJS.Platform
): Effect.Effect<{ readonly dir: string; readonly cleanup: () => Promise<void> }, GitPushHookError> =>
  Effect.gen(function*() {
    const parent = path.join(stateDir, "push-hooks")
    let dir = ""
    const writeRes = yield* Effect.tryPromise({
      try: async () => {
        await fs.mkdir(parent, { recursive: true, mode: 0o700 })
        dir = await fs.mkdtemp(path.join(parent, "push-"))
        if (platform !== "win32") {
          await fs.chmod(dir, 0o700)
        }
        for (const hook of hooks) {
          const target = platform === "win32" ? hook.file.replaceAll("\\", "/") : hook.file
          const launcherPath = path.join(dir, hook.name)
          const script = `#!/bin/sh\nexec '${target.replaceAll("'", "'\\''")}' "$@"\n`
          await fs.writeFile(launcherPath, script, { mode: 0o755 })
          if (platform !== "win32") {
            await fs.chmod(launcherPath, 0o755)
          }
        }
      },
      catch: (err) => (err instanceof Error ? err.message : String(err))
    }).pipe(Effect.result)

    if (writeRes._tag === "Failure") {
      if (dir) {
        yield* Effect.promise(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}))
      }
      return yield* Effect.fail(
        new GitPushHookError(
          "launcher_prepare_failed",
          `Could not prepare approved push hook launchers. Nothing was pushed: ${String(writeRes.failure)}`
        )
      )
    }

    const cleanup = async () => {
      if (dir) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    }

    // Probe execution permission (catches noexec mounts before Git silently skips hooks)
    if (platform !== "win32") {
      const probePath = path.join(dir, ".oa-hook-probe")
      const probeRes = yield* Effect.tryPromise({
        try: async () => {
          await fs.writeFile(probePath, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
          await fs.chmod(probePath, 0o755)
          await new Promise<void>((resolve, reject) => {
            execFile(probePath, [], { cwd: dir, env: {}, timeout: 5_000 }, (err) => {
              if (err) reject(err)
              else resolve()
            })
          })
          await fs.rm(probePath, { force: true })
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(Effect.result)

      if (probeRes._tag === "Failure") {
        yield* Effect.promise(() => cleanup())
        return yield* Effect.fail(
          new GitPushHookError(
            "launcher_prepare_failed",
            `Could not execute push hooks from state directory (possible noexec mount). Nothing was pushed: ${String(probeRes.failure)}`
          )
        )
      }
    }

    return { dir, cleanup }
  })

export interface GitPushHookGuardApi {
  readonly inspectPushHooks: (
    cwd: string
  ) => Effect.Effect<PushHookInspectionResult, GitPushHookError>

  readonly preparePush: (input: {
    readonly cwd: string
    readonly branch: string
    readonly remote?: string | undefined
    readonly executionMode: ManagedRuntimeMode
    readonly policy?: Pick<ManagedPolicyApi, "isBypassAllowed"> | undefined
    readonly hookBehavior?: "disable_hooks" | "require_approval" | undefined
    readonly approvedDigest?: string | null | undefined
    readonly baseEnv?: Readonly<Record<string, string | undefined>> | undefined
  }) => Effect.Effect<PreparedGitPushPlan, GitPushHookError>

  readonly buildApprovalPermit: (input: {
    readonly ticket: number
    readonly branch: string
    readonly remote?: string | undefined
    readonly inspection: PushHookInspectionResult
  }) => PendingPermit | null
}

export interface GitPushHookGuardOptions {
  readonly runGit?: GitCommandRunner | undefined
  readonly stateDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
}

export const makeGitPushHookGuard = (
  opts?: GitPushHookGuardOptions
): GitPushHookGuardApi => {
  const runGit = opts?.runGit ?? defaultGitRunner
  const stateDir = opts?.stateDir ?? path.join(os.tmpdir(), "openagents-state")
  const platform = opts?.platform ?? os.platform()

  const inspectPushHooks = (
    cwd: string
  ): Effect.Effect<PushHookInspectionResult, GitPushHookError> =>
    Effect.gen(function*() {
      const located = yield* Effect.tryPromise({
        try: () => runGit(cwd, ["rev-parse", "--git-path", "hooks"]),
        catch: (err) =>
          new GitPushHookError(
            "hooks_discovery_failed",
            `Could not resolve repository hooks directory: ${String(err)}`
          )
      })

      const rawHooksPath = located.stdout.replace(/\r?\n$/, "").trim()
      if (located.exitCode !== 0 || rawHooksPath.length === 0) {
        return yield* Effect.fail(
          new GitPushHookError(
            "hooks_discovery_failed",
            "Could not resolve repository hooks directory via git rev-parse --git-path hooks."
          )
        )
      }

      const hooksDir = path.resolve(cwd, rawHooksPath)
      const hooks: Array<DiscoveredHookFile> = []
      const covered = new Map<string, Uint8Array>()

      for (const name of PUSH_HOOK_NAMES) {
        const hookFile = path.join(hooksDir, name)
        const contents = yield* readHookFileFailClosed(hookFile, true, platform)
        if (contents === null) continue
        hooks.push({ name, file: hookFile })
        covered.set(hookFile, contents)

        const normalizedText = new TextDecoder().decode(contents).replaceAll("\r\n", "\n").trim()
        if (normalizedText === HUSKY_V9_SHIM_CONTENT) {
          for (const extra of [
            path.join(hooksDir, "h"),
            path.join(path.dirname(hooksDir), name)
          ]) {
            const extraContents = yield* readHookFileFailClosed(extra, false, platform)
            if (extraContents !== null) {
              covered.set(extra, extraContents)
            }
          }
        } else if (isHuskyV8Shim(normalizedText)) {
          const huskySh = path.join(hooksDir, "_", "husky.sh")
          const huskyContents = yield* readHookFileFailClosed(huskySh, false, platform)
          if (huskyContents !== null) {
            covered.set(huskySh, huskyContents)
          }
        }
      }

      const configured = yield* readConfiguredHooks(cwd, runGit)
      const activeConfigured = configured.filter((hook) => hook.pushEvents.length > 0)
      const commands: ReadonlyArray<PushHookConfiguredCommand> = activeConfigured.map((h) => ({
        name: h.name,
        command: h.command,
        events: [...h.pushEvents]
      }))

      if (hooks.length === 0 && commands.length === 0) {
        return {
          hooksDir,
          hooks: [],
          files: [],
          configured,
          commands: [],
          digest: null,
          hasActiveHooks: false
        }
      }

      const sortedFiles = [...covered.keys()].sort((a, b) => a.localeCompare(b))
      const digestParts: Array<string> = []
      for (const file of sortedFiles) {
        const bytes = covered.get(file)!
        digestParts.push(`${file}\0${sha256Hex(bytes)}`)
      }
      for (const hook of activeConfigured) {
        digestParts.push(`hook\0${hook.name}\0${hook.command}\0${hook.pushEvents.join(",")}`)
      }

      const digest = sha256Hex(digestParts.join("\n"))
      return {
        hooksDir,
        hooks,
        files: sortedFiles,
        configured,
        commands,
        digest,
        hasActiveHooks: true
      }
    })

  const buildApprovalDetails = (
    branch: string,
    remote: string | undefined,
    inspection: PushHookInspectionResult
  ): PushHooksApprovalDetailsData | null => {
    if (!inspection.hasActiveHooks || inspection.digest === null) return null
    return {
      branch,
      ...(remote !== undefined && remote.trim().length > 0 ? { remote: remote.trim() } : {}),
      files: [...inspection.files],
      commands: [...inspection.commands],
      digest: inspection.digest
    }
  }

  const preparePush: GitPushHookGuardApi["preparePush"] = (input) =>
    Effect.gen(function*() {
      const bypassAllowed =
        input.executionMode === "auto" &&
        (input.policy === undefined || input.policy.isBypassAllowed())

      if (bypassAllowed) {
        return {
          mode: "bypass" as const,
          gitArgsPrefix: [],
          gitEnv: {},
          approvedDigest: null,
          cleanup: async () => {}
        }
      }

      const inspection = yield* inspectPushHooks(input.cwd)
      const allConfiguredNames = inspection.configured.map((h) => h.name)

      // No active push hooks -> still enforce fail-closed hooksPath=/dev/null + disable configured hooks.
      if (!inspection.hasActiveHooks || inspection.digest === null) {
        return {
          mode: "hooks_disabled" as const,
          gitArgsPrefix: ["-c", "core.hooksPath=/dev/null"],
          gitEnv: buildGitConfigDisableEnv(input.baseEnv ?? {}, allConfiguredNames),
          approvedDigest: null,
          cleanup: async () => {}
        }
      }

      // Caller opted to run push safely with hooks disabled in non-bypass mode.
      if (input.hookBehavior === "disable_hooks" && !input.approvedDigest) {
        return {
          mode: "hooks_disabled" as const,
          gitArgsPrefix: ["-c", "core.hooksPath=/dev/null"],
          gitEnv: buildGitConfigDisableEnv(input.baseEnv ?? {}, allConfiguredNames),
          approvedDigest: null,
          cleanup: async () => {}
        }
      }

      const details = buildApprovalDetails(input.branch, input.remote, inspection)!
      const providedDigest = (input.approvedDigest ?? "").trim()

      if (providedDigest.length === 0) {
        return yield* Effect.fail(
          new GitPushHookError(
            "approval_required",
            "Repository push hooks require explicit user approval before pushing in non-bypass mode.",
            details
          )
        )
      }

      if (providedDigest !== inspection.digest) {
        return yield* Effect.fail(
          new GitPushHookError(
            "digest_mismatch",
            "Repository push hooks changed after approval (SHA-256 digest mismatch). Nothing was pushed.",
            details
          )
        )
      }

      // Approved digest matches fresh re-read! Prepare isolated launcher dir & disable non-approved hooks.
      const approvedNames = new Set(inspection.commands.map((c) => c.name))
      const disabledNames = inspection.configured
        .filter((h) => !approvedNames.has(h.name))
        .map((h) => h.name)

      const launcher = yield* prepareApprovedLauncherDir(stateDir, inspection.hooks, platform)
      return {
        mode: "approved_hooks" as const,
        gitArgsPrefix: ["-c", `core.hooksPath=${launcher.dir}`],
        gitEnv: buildGitConfigDisableEnv(input.baseEnv ?? {}, disabledNames),
        approvedDigest: inspection.digest,
        cleanup: launcher.cleanup
      }
    })

  const buildApprovalPermit: GitPushHookGuardApi["buildApprovalPermit"] = (input) => {
    const details = buildApprovalDetails(input.branch, input.remote, input.inspection)
    if (details === null) return null
    return {
      ticket: input.ticket,
      kind: "permit",
      question: false,
      title: "Approve repository Git push hooks",
      command: formatPushHooksElicitationCommand(details),
      options: [],
      pushHooks: details
    }
  }

  return {
    inspectPushHooks,
    preparePush,
    buildApprovalPermit
  }
}

export class GitPushHookGuard extends Context.Service<GitPushHookGuard, GitPushHookGuardApi>()(
  "openagents/GitPushHookGuard"
) {
  static readonly layer: Layer.Layer<GitPushHookGuard> = Layer.sync(GitPushHookGuard, () =>
    GitPushHookGuard.of(makeGitPushHookGuard())
  )

  static readonly makeLayer = (opts?: GitPushHookGuardOptions): Layer.Layer<GitPushHookGuard> =>
    Layer.sync(GitPushHookGuard, () => GitPushHookGuard.of(makeGitPushHookGuard(opts)))
}
