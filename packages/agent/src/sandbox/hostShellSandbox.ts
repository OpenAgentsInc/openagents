// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * OS Kernel-Enforced Host Shell Sandbox & `#29316` Bare-Git Escape Defense (#14270).
 *
 * Wraps OpenCode `ctx.shell.hook("create.before")` invocations in macOS Seatbelt
 * (`/usr/bin/sandbox-exec`) or Linux `bubblewrap` (`bwrap`) without mutating
 * `invocation.command` (preserving clean OpenCode `ShellPermissions` AST evaluation and UI labels).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ByteSize, Cause, Effect, Exit, FileSystem, Layer, Option, Path, PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePathLayer, NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  BinaryPinDriftError,
  resolveDefaultBinaryPinsPath,
  resolveHostBinaryCandidateSync,
  verifyOrPinHostBinaryEffect,
  type PinnedHostBinaryName
} from "./binaryPins.ts"
import {
  buildBwrapInnerLauncherScript,
  buildBwrapLoopbackBridgeScript,
  buildGitShimScript,
  buildRmShimScript,
  ensureExecutableLauncherScriptEffect,
  issueDestructiveGitApprovalTokenEffect,
  materializeSessionShimsEffect,
  removeSessionShimDirEffect,
  resolveSystemRmPathEffect,
  unsealSessionShimDirForCleanupEffect,
  type BuildGitShimScriptInput,
  type BuildRmShimScriptInput,
  type GitSandboxLayout
} from "./hostShellShims.ts"
import { isPluginShimSensitiveEnvVar } from "./pluginCliShim.ts"

export {
  buildGitShimScript,
  buildRmShimScript,
  issueDestructiveGitApprovalTokenEffect,
  removeSessionShimDirEffect,
  unsealSessionShimDirForCleanupEffect,
  type BuildGitShimScriptInput,
  type BuildRmShimScriptInput,
  type GitSandboxLayout
}

export const PROTECTED_WORKSPACE_WRITE_DIRS = [
  ".psionic",
  ".openagents",
  ".claude",
  ".agents",
  ".cursor",
  ".opencode"
] as const

export const DEFAULT_MAX_SHELL_OUTPUT_BYTES = 2 * 1024 * 1024 * 1024 // 2 GiB

export type HostShellSandboxBackend = "macos_seatbelt" | "linux_bwrap" | "unsupported"

export type SandboxNetworkTier = "default" | "isolated"


export interface BareGitPreSnapshot {
  readonly canonicalCwd: string
  readonly isNonGitCwd: boolean
  readonly preExistingTopEntries: ReadonlySet<string>
  readonly hadGitDirBefore: boolean
}

export interface BuildHostSandboxProfileInput {
  readonly canonicalWorkspaceRoot: string
  readonly gitLayout: GitSandboxLayout
  readonly sessionScopedTmpDir: string
  readonly shimDir?: string | undefined
  readonly allowedWriteDirs?: ReadonlyArray<string> | undefined
  readonly deniedWriteDirs?: ReadonlyArray<string> | undefined
  readonly homeDir?: string | undefined
  readonly sandboxNetwork?: SandboxNetworkTier | undefined
  readonly lastHopProxyPort?: number | undefined
  readonly lastHopUnixSocket?: string | undefined
  readonly extraAllowedUnixSocketDirs?: ReadonlyArray<string> | undefined
}

export interface WrapShellInvocationOptions {
  readonly enabled: boolean
  readonly sessionsRoot: string
  readonly sessionId?: string | undefined
  readonly workspaceRoot?: string | undefined
  readonly extraAllowedWriteDirs?: ReadonlyArray<string> | undefined
  readonly extraDeniedWriteDirs?: ReadonlyArray<string> | undefined
  readonly enforcePosixUlimit?: boolean | undefined
  readonly maxShellOutputBytes?: number | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
  readonly untrustedWorkspace?: boolean | undefined
  readonly sandboxNetwork?: SandboxNetworkTier | undefined
  readonly lastHopProxyPort?: number | undefined
  readonly lastHopUnixSocket?: string | undefined
  readonly lastHopCaCertPath?: string | undefined
  /** Explicit child environment overrides for `LastHopCredentialProxy` (`HTTP_PROXY`, `⟦secret:...⟧` placeholders, etc.). */
  readonly lastHopProxyEnv?: Readonly<Record<string, string | undefined>> | undefined
  /** Session-ephemeral `plugin-shim:` + `psi` CLI wrapper directory prepended to child `PATH` (`PLG-02`). */
  readonly pluginShimDir?: string | undefined
  /** Host `0o600` Unix domain socket for `plugin-shim:` & `psi` RPC allowed under `sandboxNetwork: "isolated"`. */
  readonly pluginShimUnixSocket?: string | undefined
  /** Strip 95+ sensitive credentials/loader env vars from `invocation.env` (`PLG-02`). */
  readonly scrubPluginSensitiveEnv?: boolean | undefined
  /**
   * Materialize `git`/`rm` POSIX `PATH` shims and run `< 1ms` `binaryPins` TOFU even when
   * `enabled === false` (`workspaceTrusted === true`), unless `OA_DISABLE_SHELL_SHIMS=1` (`#14945`).
   */
  readonly enableShellShims?: boolean | undefined
  readonly pinsFilePath?: string | undefined
  readonly destructiveGitApprovalTokenFile?: string | undefined
  readonly onBinaryPinDrift?: ((error: BinaryPinDriftError) => void) | undefined
}

export interface WrappedShellInvocationReceipt {
  readonly wrapped: boolean
  readonly backend: HostShellSandboxBackend
  readonly canonicalCwd: string
  readonly sessionScopedTmpDir: string
  readonly sandboxNetwork?: SandboxNetworkTier | undefined
  readonly pidFilePath?: string | undefined
  readonly profilePath?: string | undefined
  readonly extraCleanupPaths?: ReadonlyArray<string> | undefined
  readonly shimDir?: string | undefined
  readonly pluginShimDir?: string | undefined
  readonly gitShimPath?: string | undefined
  readonly rmShimPath?: string | undefined
  readonly pinnedBinaries?: Readonly<Partial<Record<PinnedHostBinaryName, string>>> | undefined
}

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
      recordNonFatalError("hostShellSandbox.stat", err)
    }
    return null
  }
}

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  realPath: (p) =>
    Effect.try({
      try: () => fs.realpathSync.native(p),
      catch: (cause) => toSyncFsError("realPath", p, cause)
    }),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => fs.readdirSync(p),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    }),
  readFileString: (p) =>
    Effect.try({
      try: () => fs.readFileSync(p, "utf8"),
      catch: (cause) => toSyncFsError("readFileString", p, cause)
    }),
  makeDirectory: (p, options) =>
    Effect.try({
      try: () => {
        fs.mkdirSync(p, {
          recursive: options?.recursive ?? false,
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("makeDirectory", p, cause)
    }),
  writeFileString: (p, data, options) =>
    Effect.try({
      try: () => {
        fs.writeFileSync(p, data, {
          encoding: "utf8",
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("writeFileString", p, cause)
    }),
  chmod: (p, mode) =>
    Effect.try({
      try: () => {
        fs.chmodSync(p, mode)
      },
      catch: (cause) => toSyncFsError("chmod", p, cause)
    }),
  rename: (oldPath, newPath) =>
    Effect.try({
      try: () => {
        fs.renameSync(oldPath, newPath)
      },
      catch: (cause) => toSyncFsError("rename", oldPath, cause)
    }),
  remove: (p, options) =>
    Effect.try({
      try: () => {
        fs.rmSync(p, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false
        })
      },
      catch: (cause) => toSyncFsError("remove", p, cause)
    })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  NodePathLayer
)

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))

const runSyncCompat = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>
): A => {
  const exit = Effect.runSyncExit(effect.pipe(Effect.provide(SyncCompatPersistenceLayer)))
  if (Exit.isSuccess(exit)) {
    return exit.value
  }
  throw Cause.squash(exit.cause)
}

/**
 * Effect-native canonical path resolver (`FileSystem.realPath`),
 * resolving the nearest existing ancestor when leaf directories/files do not exist yet
 * (critical on macOS where `/var` -> `/private/var` and `/tmp` -> `/private/tmp`).
 */
export const resolveCanonicalSandboxPathEffect = (
  rawPath: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const abs = pathSvc.resolve(rawPath)
    const direct = yield* fileSys.realPath(abs).pipe(Effect.option)
    if (Option.isSome(direct)) return direct.value
    const missingParts: Array<string> = []
    let cur = abs
    while (true) {
      const parent = pathSvc.dirname(cur)
      if (parent === cur) return abs
      missingParts.unshift(pathSvc.basename(cur))
      cur = parent
      const ancestorReal = yield* fileSys.realPath(cur).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
        Effect.option
      )
      if (Option.isSome(ancestorReal)) {
        return pathSvc.join(ancestorReal.value, ...missingParts)
      }
    }
  })

export const resolveCanonicalSandboxPath = (rawPath: string): string =>
  runSyncCompat(resolveCanonicalSandboxPathEffect(rawPath))

let cachedLinuxBwrapPath: string | null | undefined

const findLinuxBwrapExecutableEffect = (
  overridePath?: string,
  pathEnv?: string,
  excludeDirs?: ReadonlyArray<string>
): Effect.Effect<string | null, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    if (overridePath) {
      return (yield* fsExists(fileSys, overridePath)) ? overridePath : null
    }
    if (!pathEnv && (!excludeDirs || excludeDirs.length === 0) && cachedLinuxBwrapPath !== undefined) {
      return cachedLinuxBwrapPath
    }
    const resolved = resolveHostBinaryCandidateSync("bwrap", {
      platform: "linux",
      pathEnv,
      excludeDirs
    })
    const candidatePath = resolved?.candidatePath ?? null
    if (!pathEnv && (!excludeDirs || excludeDirs.length === 0)) {
      cachedLinuxBwrapPath = candidatePath
    }
    return candidatePath
  })

export const detectHostShellSandboxBackendEffect = (opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
}): Effect.Effect<HostShellSandboxBackend, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const plat = opts?.platform ?? process.platform
    if (plat === "darwin") {
      const sbExec = opts?.sandboxExecPath ?? "/usr/bin/sandbox-exec"
      return (yield* fsExists(fileSys, sbExec)) ? "macos_seatbelt" : "unsupported"
    }
    if (plat === "linux") {
      return (yield* findLinuxBwrapExecutableEffect(opts?.bwrapPath)) ? "linux_bwrap" : "unsupported"
    }
    return "unsupported"
  })

export const detectHostShellSandboxBackend = (opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
}): HostShellSandboxBackend => runSyncCompat(detectHostShellSandboxBackendEffect(opts))

export const resolveGitLayoutForSandboxEffect = (
  rawCwd: string
): Effect.Effect<GitSandboxLayout, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const canonicalCwd = yield* resolveCanonicalSandboxPathEffect(rawCwd)
    const dotGitPath = pathSvc.join(canonicalCwd, ".git")
    const stOpt = yield* fileSys.stat(dotGitPath).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
      Effect.option
    )
    if (Option.isSome(stOpt)) {
      const st = stOpt.value
      if (st.type === "Directory") {
        const canonGit = yield* resolveCanonicalSandboxPathEffect(dotGitPath)
        return {
          kind: "git_repo" as const,
          canonicalCwd,
          repoRoot: canonicalCwd,
          gitDir: canonGit,
          commonGitDir: canonGit
        }
      }
      if (st.type === "File") {
        const rawContentOpt = yield* fileSys.readFileString(dotGitPath).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (Option.isSome(rawContentOpt)) {
          const m = /^gitdir:\s*(.+)$/im.exec(rawContentOpt.value.trim())
          if (m) {
            const resolvedGitDir = yield* resolveCanonicalSandboxPathEffect(
              pathSvc.resolve(canonicalCwd, m[1]!.trim())
            )
            const commondirFile = pathSvc.join(resolvedGitDir, "commondir")
            let commonGitDir = resolvedGitDir
            if (yield* fsExists(fileSys, commondirFile)) {
              const relCommonOpt = yield* fileSys.readFileString(commondirFile).pipe(Effect.option)
              const relCommon = Option.isSome(relCommonOpt) ? relCommonOpt.value.trim() : ""
              if (relCommon) {
                commonGitDir = yield* resolveCanonicalSandboxPathEffect(
                  pathSvc.resolve(resolvedGitDir, relCommon)
                )
              }
            }
            return {
              kind: "git_worktree" as const,
              canonicalCwd,
              repoRoot: canonicalCwd,
              gitDir: resolvedGitDir,
              commonGitDir
            }
          }
        }
      }
    }

    // Climb ancestors to see if `canonicalCwd` is a subdirectory inside an existing git checkout
    let cur = canonicalCwd
    while (true) {
      const parent = pathSvc.dirname(cur)
      if (parent === cur) break
      cur = parent
      const parentGit = pathSvc.join(cur, ".git")
      if (yield* fsExists(fileSys, parentGit)) {
        const parentLayout = yield* resolveGitLayoutForSandboxEffect(cur)
        if (parentLayout.kind !== "non_git") {
          return {
            kind: "git_subdir" as const,
            canonicalCwd,
            repoRoot: parentLayout.repoRoot,
            gitDir: parentLayout.gitDir,
            commonGitDir: parentLayout.commonGitDir
          }
        }
      }
    }

    return {
      kind: "non_git" as const,
      canonicalCwd
    }
  })

export const resolveGitLayoutForSandbox = (rawCwd: string): GitSandboxLayout =>
  runSyncCompat(resolveGitLayoutForSandboxEffect(rawCwd))

const escapeSbplString = (val: string): string =>
  val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')

const escapeSbplRegexPath = (val: string): string => {
  const regexEscaped = val.replace(/[.^$+?*()[\]{}|\\]/g, "\\$&")
  return escapeSbplString(regexEscaped)
}

const isSubpathOrSame = (
  childPath: string,
  parentPath: string,
  sep: string = path.sep
): boolean => {
  if (childPath === parentPath) return true
  const prefix = parentPath.endsWith(sep) ? parentPath : `${parentPath}${sep}`
  return childPath.startsWith(prefix)
}

export const buildSensitiveReadDenyPathsEffect = (
  canonicalWorkspaceRoot: string,
  rawHomeDir = os.homedir()
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const home = yield* resolveCanonicalSandboxPathEffect(rawHomeDir)
    const rawCandidates = [
      pathSvc.join(home, ".ssh"),
      pathSvc.join(home, ".aws"),
      pathSvc.join(home, ".gnupg"),
      pathSvc.join(home, ".config", "gcloud"),
      pathSvc.join(home, ".config", "gh"),
      pathSvc.join(home, ".config", "glab-cli"),
      pathSvc.join(home, ".npmrc"),
      pathSvc.join(home, ".pypirc"),
      pathSvc.join(home, ".netrc"),
      pathSvc.join(home, ".docker", "config.json"),
      pathSvc.join(home, ".kube"),
      pathSvc.join(home, ".cargo", "credentials"),
      pathSvc.join(home, ".cargo", "credentials.toml"),
      pathSvc.join(home, "Desktop"),
      pathSvc.join(home, "Documents"),
      pathSvc.join(home, "Downloads"),
      pathSvc.join(home, "Pictures"),
      pathSvc.join(home, "Movies"),
      pathSvc.join(home, "Music"),
      pathSvc.join(home, "Library", "Messages"),
      pathSvc.join(home, "Library", "Mail"),
      pathSvc.join(home, "Library", "Safari")
    ]

    // Expand wildcard credential globs (`~/.cargo/credentials*` and `~/.openagents/*/credentials*`)
    const cargoDir = pathSvc.join(home, ".cargo")
    if (yield* fsExists(fileSys, cargoDir)) {
      const cargoEntries = yield* fileSys
        .readDirectory(cargoDir)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
      for (const entry of cargoEntries) {
        if (entry.toLowerCase().startsWith("credentials")) {
          rawCandidates.push(pathSvc.join(cargoDir, entry))
        }
      }
    }

    const oaDir = pathSvc.join(home, ".openagents")
    if (yield* fsExists(fileSys, oaDir)) {
      const oaTopEntries = yield* fileSys
        .readDirectory(oaDir)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
      for (const topEntry of oaTopEntries) {
        const topFull = pathSvc.join(oaDir, topEntry)
        if (topEntry.toLowerCase().startsWith("credentials")) {
          rawCandidates.push(topFull)
        }
        const stOpt = yield* fileSys.stat(topFull).pipe(Effect.option)
        if (Option.isSome(stOpt) && stOpt.value.type === "Directory") {
          const subEntries = yield* fileSys
            .readDirectory(topFull)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
          for (const subEntry of subEntries) {
            if (subEntry.toLowerCase().startsWith("credentials")) {
              rawCandidates.push(pathSvc.join(topFull, subEntry))
            }
          }
        }
      }
    }

    const seen = new Set<string>()
    const candidates: Array<string> = []
    const pushCandidate = (candidatePath: string): void => {
      if (!seen.has(candidatePath)) {
        seen.add(candidatePath)
        candidates.push(candidatePath)
      }
    }

    for (const c of rawCandidates) {
      pushCandidate(c)
      const resolved = yield* resolveCanonicalSandboxPathEffect(c)
      pushCandidate(resolved)
    }

    return candidates.filter((denied) => !isSubpathOrSame(canonicalWorkspaceRoot, denied, pathSvc.sep))
  })

export const buildSensitiveReadDenyPaths = (
  canonicalWorkspaceRoot: string,
  rawHomeDir = os.homedir()
): ReadonlyArray<string> =>
  runSyncCompat(buildSensitiveReadDenyPathsEffect(canonicalWorkspaceRoot, rawHomeDir))

export const buildProtectedWriteDenyTargetsEffect = (
  input: BuildHostSandboxProfileInput
): Effect.Effect<
  {
    readonly subpaths: ReadonlyArray<string>
    readonly literals: ReadonlyArray<string>
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const home = yield* resolveCanonicalSandboxPathEffect(input.homeDir ?? os.homedir())
    const stmp = yield* resolveCanonicalSandboxPathEffect(input.sessionScopedTmpDir)
    const ws = input.canonicalWorkspaceRoot
    const deniedResolved: Array<string> = []
    for (const d of input.deniedWriteDirs ?? []) {
      deniedResolved.push(yield* resolveCanonicalSandboxPathEffect(d))
    }
    const subpaths = new Set<string>([
      pathSvc.join(ws, ".git", "hooks"),
      ...deniedResolved
    ])
    for (const protectedSeg of PROTECTED_WORKSPACE_WRITE_DIRS) {
      const candidate = pathSvc.join(ws, protectedSeg)
      if (!isSubpathOrSame(stmp, candidate, pathSvc.sep)) {
        subpaths.add(candidate)
      }
    }
    if (input.shimDir && input.shimDir.trim().length > 0) {
      subpaths.add(yield* resolveCanonicalSandboxPathEffect(input.shimDir))
    }
    const literals = new Set<string>([
      pathSvc.join(home, ".zshrc"),
      pathSvc.join(home, ".zshenv"),
      pathSvc.join(home, ".zprofile"),
      pathSvc.join(home, ".bashrc"),
      pathSvc.join(home, ".bash_profile"),
      pathSvc.join(home, ".profile"),
      pathSvc.join(home, ".gitconfig")
    ])

    const layout = input.gitLayout
    if (layout.gitDir) {
      subpaths.add(pathSvc.join(layout.gitDir, "hooks"))
      literals.add(pathSvc.join(layout.gitDir, "config"))
      literals.add(pathSvc.join(layout.gitDir, "config.lock"))
    }
    if (layout.commonGitDir) {
      subpaths.add(pathSvc.join(layout.commonGitDir, "hooks"))
      literals.add(pathSvc.join(layout.commonGitDir, "config"))
      literals.add(pathSvc.join(layout.commonGitDir, "config.lock"))
    }
    if (layout.repoRoot && layout.repoRoot !== ws) {
      for (const protectedSeg of PROTECTED_WORKSPACE_WRITE_DIRS) {
        const candidate = pathSvc.join(layout.repoRoot, protectedSeg)
        if (!isSubpathOrSame(stmp, candidate, pathSvc.sep)) {
          subpaths.add(candidate)
        }
      }
    }
    if (layout.kind === "git_worktree") {
      literals.add(pathSvc.join(ws, ".git"))
    }

    if (layout.kind === "non_git") {
      if (!(yield* fsExists(fileSys, pathSvc.join(ws, "HEAD")))) {
        literals.add(pathSvc.join(ws, "HEAD"))
      }
      if (!(yield* fsExists(fileSys, pathSvc.join(ws, "config")))) {
        literals.add(pathSvc.join(ws, "config"))
        literals.add(pathSvc.join(ws, "config.lock"))
      }
      if (!(yield* fsExists(fileSys, pathSvc.join(ws, "hooks")))) {
        subpaths.add(pathSvc.join(ws, "hooks"))
      }
    }

    return {
      subpaths: [...subpaths],
      literals: [...literals]
    }
  })

export const buildProtectedWriteDenyTargets = (
  input: BuildHostSandboxProfileInput
): {
  readonly subpaths: ReadonlyArray<string>
  readonly literals: ReadonlyArray<string>
} => runSyncCompat(buildProtectedWriteDenyTargetsEffect(input))

/**
 * Generates a deterministic macOS Seatbelt (`sandbox-exec`) SBPL profile.
 */
export const buildDarwinSeatbeltProfileEffect = (
  input: BuildHostSandboxProfileInput
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const ws = yield* resolveCanonicalSandboxPathEffect(input.canonicalWorkspaceRoot)
    const stmp = yield* resolveCanonicalSandboxPathEffect(input.sessionScopedTmpDir)
    const home = yield* resolveCanonicalSandboxPathEffect(input.homeDir ?? os.homedir())
    const readDenies = yield* buildSensitiveReadDenyPathsEffect(ws, input.homeDir)
    const writeAllows = new Set<string>([ws, stmp])
    if (input.gitLayout.gitDir) writeAllows.add(input.gitLayout.gitDir)
    if (input.gitLayout.commonGitDir) writeAllows.add(input.gitLayout.commonGitDir)
    for (const extra of input.allowedWriteDirs ?? []) {
      if (extra.trim().length > 0) {
        writeAllows.add(yield* resolveCanonicalSandboxPathEffect(extra))
      }
    }

    const protectedWrites = yield* buildProtectedWriteDenyTargetsEffect({
      ...input,
      canonicalWorkspaceRoot: ws,
      sessionScopedTmpDir: stmp
    })

    const lines: Array<string> = ["(version 1)", "(allow default)"]

    const readDenyRegexes: Array<string> = []
    const cargoRoot = pathSvc.join(home, ".cargo")
    if (!isSubpathOrSame(ws, cargoRoot, pathSvc.sep)) {
      readDenyRegexes.push(`^${escapeSbplRegexPath(home)}/\\.cargo/credentials[^/]*(/.*)?$`)
    }
    const oaRoot = pathSvc.join(home, ".openagents")
    if (!isSubpathOrSame(ws, oaRoot, pathSvc.sep)) {
      readDenyRegexes.push(
        `^${escapeSbplRegexPath(home)}/\\.openagents/[^/]+/credentials[^/]*(/.*)?$`
      )
      readDenyRegexes.push(`^${escapeSbplRegexPath(home)}/\\.openagents/credentials[^/]*(/.*)?$`)
    }

    if (readDenies.length > 0 || readDenyRegexes.length > 0) {
      lines.push("(deny file-read*")
      for (const p of readDenies) {
        lines.push(`  (subpath "${escapeSbplString(p)}")`)
      }
      for (const rx of readDenyRegexes) {
        lines.push(`  (regex #"${rx}")`)
      }
      lines.push(")")
    }

    if (input.sandboxNetwork === "isolated") {
      lines.push("(deny network-outbound)")
      if (
        typeof input.lastHopProxyPort === "number" &&
        Number.isInteger(input.lastHopProxyPort) &&
        input.lastHopProxyPort > 0 &&
        input.lastHopProxyPort <= 65535
      ) {
        lines.push(`(allow network-outbound (remote ip "localhost:${input.lastHopProxyPort}"))`)
      }
      const unixSocketSubpaths = new Set<string>([stmp])
      for (const extraSockDir of input.extraAllowedUnixSocketDirs ?? []) {
        if (extraSockDir.trim().length > 0) {
          unixSocketSubpaths.add(yield* resolveCanonicalSandboxPathEffect(extraSockDir))
        }
      }
      if (input.lastHopUnixSocket && input.lastHopUnixSocket.trim().length > 0) {
        const resolvedSock = yield* resolveCanonicalSandboxPathEffect(input.lastHopUnixSocket)
        unixSocketSubpaths.add(pathSvc.dirname(resolvedSock))
      }
      for (const sockDir of unixSocketSubpaths) {
        lines.push(
          `(allow network-outbound (remote unix-socket (subpath "${escapeSbplString(sockDir)}")))`
        )
      }
    }

    lines.push("(deny file-write*)")
    lines.push("(allow file-write*")
    for (const dev of [
      "/dev/null",
      "/dev/zero",
      "/dev/tty",
      "/dev/ptmx",
      "/dev/dtracehelper",
      "/dev/urandom",
      "/dev/random"
    ]) {
      lines.push(`  (literal "${dev}")`)
    }
    lines.push('  (regex #"^/dev/ttys[0-9]+$")')
    for (const allowed of writeAllows) {
      lines.push(`  (subpath "${escapeSbplString(allowed)}")`)
    }
    lines.push(")")

    if (protectedWrites.subpaths.length > 0 || protectedWrites.literals.length > 0) {
      lines.push("(deny file-write*")
      for (const sp of protectedWrites.subpaths) {
        lines.push(`  (subpath "${escapeSbplString(sp)}")`)
      }
      for (const lit of protectedWrites.literals) {
        lines.push(`  (literal "${escapeSbplString(lit)}")`)
      }
      lines.push(")")
    }

    lines.push(
      `(allow file-write-create (literal "${escapeSbplString(pathSvc.join(ws, ".git", "hooks"))}"))`
    )
    lines.push('(allow file-write* (regex #"\\.git/hooks/[^/]+\\.sample$"))')

    return `${lines.join("\n")}\n`
  })

export const buildDarwinSeatbeltProfile = (input: BuildHostSandboxProfileInput): string =>
  runSyncCompat(buildDarwinSeatbeltProfileEffect(input))

/**
 * Generates Linux `bubblewrap` (`bwrap`) CLI arguments enforcing equivalent write/read isolation.
 */
export const buildLinuxBubblewrapArgsEffect = (
  input: BuildHostSandboxProfileInput,
  realShell: string
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const ws = yield* resolveCanonicalSandboxPathEffect(input.canonicalWorkspaceRoot)
    const stmp = yield* resolveCanonicalSandboxPathEffect(input.sessionScopedTmpDir)
    const args: Array<string> = ["--die-with-parent"]
    if (input.sandboxNetwork === "isolated") {
      args.push("--unshare-net")
    }
    args.push(
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc"
    )

    const writeAllows = new Set<string>([ws, stmp])
    if (input.gitLayout.gitDir) writeAllows.add(input.gitLayout.gitDir)
    if (input.gitLayout.commonGitDir) writeAllows.add(input.gitLayout.commonGitDir)
    for (const extra of input.allowedWriteDirs ?? []) {
      if (extra.trim().length > 0) writeAllows.add(yield* resolveCanonicalSandboxPathEffect(extra))
    }
    if (input.sandboxNetwork === "isolated") {
      for (const extraSockDir of input.extraAllowedUnixSocketDirs ?? []) {
        if (extraSockDir.trim().length > 0) {
          writeAllows.add(yield* resolveCanonicalSandboxPathEffect(extraSockDir))
        }
      }
      if (input.lastHopUnixSocket && input.lastHopUnixSocket.trim().length > 0) {
        const resolvedSock = yield* resolveCanonicalSandboxPathEffect(input.lastHopUnixSocket)
        writeAllows.add(pathSvc.dirname(resolvedSock))
      }
    }
    for (const writable of writeAllows) {
      if (yield* fsExists(fileSys, writable)) {
        args.push("--bind", writable, writable)
      }
    }

    for (const readDeny of yield* buildSensitiveReadDenyPathsEffect(ws, input.homeDir)) {
      const stOpt = yield* fileSys.stat(readDeny).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
        Effect.option
      )
      if (Option.isSome(stOpt)) {
        if (stOpt.value.type === "Directory") {
          args.push("--tmpfs", readDeny)
        } else {
          // Regular file or symlink-to-file (`stat` follows symlinks): mask with `/dev/null` (`A6`)
          args.push("--ro-bind", "/dev/null", readDeny)
        }
      }
    }

    const protectedWrites = yield* buildProtectedWriteDenyTargetsEffect({
      ...input,
      canonicalWorkspaceRoot: ws,
      sessionScopedTmpDir: stmp
    })
    for (const p of [...protectedWrites.subpaths, ...protectedWrites.literals]) {
      if (yield* fsExists(fileSys, p)) {
        args.push("--ro-bind", p, p)
      }
    }

    args.push("--", realShell)
    return args
  })

export const buildLinuxBubblewrapArgs = (
  input: BuildHostSandboxProfileInput,
  realShell: string
): ReadonlyArray<string> => runSyncCompat(buildLinuxBubblewrapArgsEffect(input, realShell))


export function issueDestructiveGitApprovalToken(tokenFilePath: string): {
  readonly tokenFilePath: string
  readonly expectedSha256: string
} {
  return runSyncCompat(issueDestructiveGitApprovalTokenEffect(tokenFilePath))
}

export function unsealSessionShimDirForCleanup(shimDir: string | undefined): void {
  runSyncCompat(unsealSessionShimDirForCleanupEffect(shimDir))
}

export function removeSessionShimDir(shimDir: string | undefined): void {
  runSyncCompat(removeSessionShimDirEffect(shimDir))
}

export function isShellShimsDisabledByEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  const raw = (env["OA_DISABLE_SHELL_SHIMS"] ?? "").trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on"
}

const applyPluginScrubAndLastHopEnvEffect = (
  invocationEnv: Record<string, string | undefined>,
  opts: WrapShellInvocationOptions
): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    if (opts.scrubPluginSensitiveEnv === true) {
      for (const envKey of Object.keys(invocationEnv)) {
        const curVal = invocationEnv[envKey]
        const isVaultPlaceholder =
          typeof curVal === "string" &&
          (/^<SECRET:[^>]+>$/.test(curVal) || curVal.includes("\u27e6secret:"))
        if (
          !envKey.startsWith("OA_SANDBOX_") &&
          !isVaultPlaceholder &&
          isPluginShimSensitiveEnvVar(envKey)
        ) {
          delete invocationEnv[envKey]
        }
      }
    }

    if (opts.lastHopProxyEnv) {
      for (const [k, v] of Object.entries(opts.lastHopProxyEnv)) {
        if (v === undefined) {
          delete invocationEnv[k]
        } else {
          invocationEnv[k] = v
        }
      }
    }

    if (
      typeof opts.lastHopProxyPort === "number" &&
      Number.isInteger(opts.lastHopProxyPort) &&
      opts.lastHopProxyPort > 0
    ) {
      const proxyUrl = `http://127.0.0.1:${opts.lastHopProxyPort}`
      invocationEnv["HTTP_PROXY"] = invocationEnv["HTTP_PROXY"] ?? proxyUrl
      invocationEnv["HTTPS_PROXY"] = invocationEnv["HTTPS_PROXY"] ?? proxyUrl
      invocationEnv["http_proxy"] = invocationEnv["http_proxy"] ?? proxyUrl
      invocationEnv["https_proxy"] = invocationEnv["https_proxy"] ?? proxyUrl
      invocationEnv["NO_PROXY"] = invocationEnv["NO_PROXY"] ?? "127.0.0.1,localhost,::1"
      invocationEnv["no_proxy"] = invocationEnv["no_proxy"] ?? "127.0.0.1,localhost,::1"
    }
    if (opts.lastHopCaCertPath && opts.lastHopCaCertPath.trim().length > 0) {
      const resolvedCa = yield* resolveCanonicalSandboxPathEffect(opts.lastHopCaCertPath)
      invocationEnv["CURL_CA_BUNDLE"] = resolvedCa
      invocationEnv["SSL_CERT_FILE"] = resolvedCa
      invocationEnv["NODE_EXTRA_CA_CERTS"] = resolvedCa
      invocationEnv["GIT_SSL_CAINFO"] = resolvedCa
      invocationEnv["REQUESTS_CA_BUNDLE"] = resolvedCa
    }
    if (opts.lastHopUnixSocket && opts.lastHopUnixSocket.trim().length > 0) {
      invocationEnv["OA_LASTHOP_UNIX_SOCKET"] = yield* resolveCanonicalSandboxPathEffect(
        opts.lastHopUnixSocket
      )
    }
  })

const prependShimDirsToPath = (
  shimDirs: ReadonlyArray<string>,
  existingPath: string | undefined
): string => {
  const fallbackPath = existingPath && existingPath.trim().length > 0
    ? existingPath
    : (process.env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
  const seen = new Set(shimDirs)
  const parts = fallbackPath
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !seen.has(p))
  return [...shimDirs, ...parts].join(path.delimiter)
}

const defaultChmodMode = (
  p: string,
  mode: number
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    yield* fileSys.chmod(p, mode)
  })

const asyncChmodMode = (
  p: string,
  mode: number
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.tryPromise({
    try: () => fsp.chmod(p, mode),
    catch: (cause) => toSyncFsError("chmod", p, cause)
  })

export const wrapShellCreateBeforeInvocationEffect = (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions,
  chmodMode: (
    p: string,
    mode: number
  ) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> = defaultChmodMode
): Effect.Effect<
  WrappedShellInvocationReceipt,
  PlatformError.PlatformError | BinaryPinDriftError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const canonicalCwd = yield* resolveCanonicalSandboxPathEffect(invocation.cwd)
    const rawWs = opts.workspaceRoot
      ? yield* resolveCanonicalSandboxPathEffect(opts.workspaceRoot)
      : canonicalCwd
    const canonicalWorkspaceRoot = isSubpathOrSame(canonicalCwd, rawWs, pathSvc.sep) ? rawWs : canonicalCwd
    const sidSegment =
      (opts.sessionId ?? invocation.env["OPENCODE_SESSION_ID"] ?? "default").replace(
        /[^a-zA-Z0-9._-]/g,
        "_"
      ) || "default"
    const sessionRootDir = pathSvc.join(opts.sessionsRoot, sidSegment)
    const sessionSandboxDir = pathSvc.join(sessionRootDir, "sandbox")
    const sessionScopedTmpDir = pathSvc.join(sessionSandboxDir, "tmp")
    yield* fileSys.makeDirectory(sessionScopedTmpDir, { recursive: true })
    const canonicalTmp = yield* resolveCanonicalSandboxPathEffect(sessionScopedTmpDir)

    const effectivePlat = opts.platform ?? process.platform
    const canonicalPluginShimDir =
      opts.pluginShimDir && opts.pluginShimDir.trim().length > 0
        ? yield* resolveCanonicalSandboxPathEffect(opts.pluginShimDir)
        : undefined
    const shimsEnabled =
      effectivePlat !== "win32" &&
      (opts.enableShellShims ??
        (!isShellShimsDisabledByEnv(process.env) && !isShellShimsDisabledByEnv(invocation.env)))

    if (!opts.enabled && !shimsEnabled) {
      yield* applyPluginScrubAndLastHopEnvEffect(invocation.env, opts)
      if (canonicalPluginShimDir) {
        invocation.env["PATH"] = prependShimDirsToPath(
          [canonicalPluginShimDir],
          invocation.env["PATH"]
        )
      }
      return {
        wrapped: false,
        backend: "unsupported" as const,
        canonicalCwd,
        sessionScopedTmpDir: canonicalTmp,
        ...(canonicalPluginShimDir ? { pluginShimDir: canonicalPluginShimDir } : {})
      }
    }

    const rawShimDir = pathSvc.join(sessionRootDir, "shims")
    const launcherDir = pathSvc.join(opts.sessionsRoot, "_sandbox-launchers")
    const childPathEnv = invocation.env["PATH"] ?? process.env["PATH"]
    const excludeShimDirs = [
      rawShimDir,
      launcherDir,
      ...(canonicalPluginShimDir ? [canonicalPluginShimDir] : [])
    ]

    const backend = opts.enabled
      ? yield* detectHostShellSandboxBackendEffect({
          platform: opts.platform,
          sandboxExecPath: opts.sandboxExecPath,
          bwrapPath: opts.bwrapPath
        })
      : ("unsupported" as const)

    if (opts.enabled && backend === "unsupported" && !shimsEnabled) {
      yield* applyPluginScrubAndLastHopEnvEffect(invocation.env, opts)
      if (canonicalPluginShimDir) {
        invocation.env["PATH"] = prependShimDirsToPath(
          [canonicalPluginShimDir],
          invocation.env["PATH"]
        )
      }
      return {
        wrapped: false,
        backend,
        canonicalCwd,
        sessionScopedTmpDir: canonicalTmp,
        ...(canonicalPluginShimDir ? { pluginShimDir: canonicalPluginShimDir } : {})
      }
    }

    const effectiveHome = opts.homeDir ?? os.homedir()
    const canonicalHome = yield* resolveCanonicalSandboxPathEffect(effectiveHome)
    const canonicalSessionsRoot = yield* resolveCanonicalSandboxPathEffect(opts.sessionsRoot)
    const defaultHomeOpenAgents = yield* resolveCanonicalSandboxPathEffect(
      pathSvc.join(os.homedir(), ".openagents")
    )
    const effectivePinsFilePath =
      opts.pinsFilePath ??
      (opts.homeDir
        ? resolveDefaultBinaryPinsPath(canonicalHome)
        : isSubpathOrSame(canonicalSessionsRoot, defaultHomeOpenAgents, pathSvc.sep)
          ? resolveDefaultBinaryPinsPath(os.homedir())
          : pathSvc.join(canonicalSessionsRoot, "binary-pins.json"))

    const verifyPin = (
      binaryName: PinnedHostBinaryName,
      overridePath: string | undefined,
      allowMissing: boolean
    ) =>
      verifyOrPinHostBinaryEffect(binaryName, {
        overridePath,
        pinsFilePath: effectivePinsFilePath,
        homeDir: canonicalHome,
        pathEnv: childPathEnv,
        excludeDirs: excludeShimDirs,
        platform: effectivePlat,
        allowMissing
      }).pipe(
        Effect.tapError((err) =>
          Effect.sync(() => {
            opts.onBinaryPinDrift?.(err)
          })
        )
      )

    const pinnedBinaries: Partial<Record<PinnedHostBinaryName, string>> = {}
    let pinnedSandboxExecReal: string | undefined
    let pinnedBwrapReal: string | undefined
    if (backend === "macos_seatbelt") {
      const sbPin = yield* verifyPin(
        "sandbox-exec",
        opts.sandboxExecPath ?? "/usr/bin/sandbox-exec",
        false
      )
      if (sbPin) {
        pinnedSandboxExecReal = sbPin.record.realpath
        pinnedBinaries["sandbox-exec"] = sbPin.record.realpath
      }
    } else if (backend === "linux_bwrap") {
      const bwPin = yield* verifyPin("bwrap", opts.bwrapPath, false)
      if (bwPin) {
        pinnedBwrapReal = bwPin.record.realpath
        pinnedBinaries["bwrap"] = bwPin.record.realpath
      }
    }

    const gitPin = yield* verifyPin("git", undefined, true)
    if (gitPin) {
      pinnedBinaries["git"] = gitPin.record.realpath
    }
    const ghPin = yield* verifyPin("gh", undefined, true)
    if (ghPin) {
      pinnedBinaries["gh"] = ghPin.record.realpath
    }
    const socatPin = yield* verifyPin("socat", undefined, true)
    if (socatPin) {
      pinnedBinaries["socat"] = socatPin.record.realpath
    }

    const gitLayout = yield* resolveGitLayoutForSandboxEffect(canonicalWorkspaceRoot)
    const allowedWriteResolved: Array<string> = []
    for (const extra of opts.extraAllowedWriteDirs ?? []) {
      if (extra.trim().length > 0) {
        allowedWriteResolved.push(yield* resolveCanonicalSandboxPathEffect(extra))
      }
    }

    let approvalTokenPathLit: string | undefined
    let expectedApprovalSha256: string | undefined
    if (opts.destructiveGitApprovalTokenFile && opts.destructiveGitApprovalTokenFile.trim().length > 0) {
      const canonTok = yield* resolveCanonicalSandboxPathEffect(opts.destructiveGitApprovalTokenFile)
      const tokBytesOpt = yield* fileSys.readFileString(canonTok).pipe(Effect.option)
      if (Option.isSome(tokBytesOpt) && tokBytesOpt.value.length > 0) {
        approvalTokenPathLit = canonTok
        expectedApprovalSha256 = crypto
          .createHash("sha256")
          .update(tokBytesOpt.value, "utf8")
          .digest("hex")
      }
    }

    const realGitPath = gitPin?.record.realpath ?? "/usr/bin/git"
    const realRmPath = yield* resolveSystemRmPathEffect()
    const preliminaryShimDir = yield* resolveCanonicalSandboxPathEffect(rawShimDir)

    const gitShimContent = buildGitShimScript({
      realGitPath,
      untrustedWorkspace: opts.untrustedWorkspace === true,
      approvalTokenFile: approvalTokenPathLit,
      expectedApprovalSha256
    })
    const rmShimContent = buildRmShimScript({
      realRmPath,
      canonicalWorkspaceRoot,
      sessionScopedTmpDir: canonicalTmp,
      canonicalHomeDir: canonicalHome,
      canonicalShimDir: preliminaryShimDir,
      allowedWriteDirs: allowedWriteResolved,
      gitLayout
    })
    const shims = yield* materializeSessionShimsEffect(
      preliminaryShimDir,
      gitShimContent,
      rmShimContent,
      chmodMode
    )

    if (!opts.enabled || backend === "unsupported") {
      yield* applyPluginScrubAndLastHopEnvEffect(invocation.env, opts)
      invocation.cwd = canonicalCwd
      invocation.env["PATH"] = prependShimDirsToPath(
        [shims.canonicalShimDir, ...(canonicalPluginShimDir ? [canonicalPluginShimDir] : [])],
        invocation.env["PATH"]
      )
      return {
        wrapped: false,
        backend,
        canonicalCwd,
        sessionScopedTmpDir: canonicalTmp,
        shimDir: shims.canonicalShimDir,
        ...(canonicalPluginShimDir ? { pluginShimDir: canonicalPluginShimDir } : {}),
        gitShimPath: shims.gitShimPath,
        rmShimPath: shims.rmShimPath,
        pinnedBinaries
      }
    }

    const profileDir = pathSvc.join(sessionSandboxDir, "profiles")
    const pidDir = pathSvc.join(sessionSandboxDir, "pids")
    yield* fileSys.makeDirectory(profileDir, { recursive: true })
    yield* fileSys.makeDirectory(pidDir, { recursive: true })

    const callTag = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
    const pidFilePath = pathSvc.join(pidDir, `${callTag}.pid`)
    const realShell = invocation.shell || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash")
    const shellBasename = pathSvc.basename(realShell).toLowerCase() || "zsh"
    const launcherPath = yield* ensureExecutableLauncherScriptEffect(
      launcherDir,
      shellBasename,
      chmodMode
    )

    const maxBytes = opts.maxShellOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES
    const ulimitBlocks = Math.max(2048, Math.ceil(maxBytes / 512))
    const effectiveSandboxNetwork: SandboxNetworkTier =
      opts.sandboxNetwork ?? (opts.untrustedWorkspace === true ? "isolated" : "default")

    const effectiveDeniedWriteDirs: ReadonlyArray<string> = [
      ...(opts.extraDeniedWriteDirs ?? []),
      ...(canonicalPluginShimDir ? [canonicalPluginShimDir] : [])
    ]
    const extraUnixSocketDirs: Array<string> = []
    if (opts.pluginShimUnixSocket && opts.pluginShimUnixSocket.trim().length > 0) {
      const resolvedPluginSock = yield* resolveCanonicalSandboxPathEffect(opts.pluginShimUnixSocket)
      extraUnixSocketDirs.push(pathSvc.dirname(resolvedPluginSock))
    }

    let profilePath: string | undefined
    const extraCleanupPaths: Array<string> = []
    if (backend === "macos_seatbelt") {
      const sbpl = yield* buildDarwinSeatbeltProfileEffect({
        canonicalWorkspaceRoot,
        gitLayout,
        sessionScopedTmpDir: canonicalTmp,
        shimDir: shims.canonicalShimDir,
        allowedWriteDirs: allowedWriteResolved,
        deniedWriteDirs: effectiveDeniedWriteDirs,
        homeDir: canonicalHome,
        sandboxNetwork: effectiveSandboxNetwork,
        lastHopProxyPort: opts.lastHopProxyPort,
        lastHopUnixSocket: opts.lastHopUnixSocket,
        extraAllowedUnixSocketDirs: extraUnixSocketDirs
      })
      profilePath = pathSvc.join(profileDir, `${callTag}.sb`)
      yield* fileSys.writeFileString(profilePath, sbpl)
      invocation.env["OA_SANDBOX_PROFILE"] = profilePath
      invocation.env["OA_SANDBOX_EXEC_BIN"] =
        pinnedSandboxExecReal ?? opts.sandboxExecPath ?? "/usr/bin/sandbox-exec"
    } else if (backend === "linux_bwrap") {
      const bwrapBin =
        pinnedBwrapReal ??
        (yield* findLinuxBwrapExecutableEffect(opts.bwrapPath, childPathEnv, excludeShimDirs)) ??
        "/usr/bin/bwrap"

      let effectiveInnerShell = realShell
      if (
        effectiveSandboxNetwork === "isolated" &&
        typeof opts.lastHopProxyPort === "number" &&
        opts.lastHopProxyPort > 0 &&
        opts.lastHopUnixSocket &&
        opts.lastHopUnixSocket.trim().length > 0
      ) {
        const resolvedSock = yield* resolveCanonicalSandboxPathEffect(opts.lastHopUnixSocket)
        const bridgeScriptPath = pathSvc.join(profileDir, `${callTag}-lasthop-bridge.cjs`)
        const innerShellPath = pathSvc.join(profileDir, `${callTag}-bwrap-inner.sh`)
        yield* fileSys.writeFileString(bridgeScriptPath, buildBwrapLoopbackBridgeScript(), {
          mode: 0o644
        })

        const pinnedSocatPath = socatPin?.record.realpath ?? ""
        const innerSh = buildBwrapInnerLauncherScript({
          realShell,
          bridgePort: opts.lastHopProxyPort,
          bridgeSockPath: resolvedSock,
          bridgeScriptPath,
          pinnedSocatPath
        })
        yield* fileSys.writeFileString(innerShellPath, innerSh, { mode: 0o755 })
        yield* chmodMode(innerShellPath, 0o755)
        extraCleanupPaths.push(bridgeScriptPath, innerShellPath)
        effectiveInnerShell = innerShellPath
      }

      const bwrapArgs = yield* buildLinuxBubblewrapArgsEffect(
        {
          canonicalWorkspaceRoot,
          gitLayout,
          sessionScopedTmpDir: canonicalTmp,
          shimDir: shims.canonicalShimDir,
          allowedWriteDirs: allowedWriteResolved,
          deniedWriteDirs: effectiveDeniedWriteDirs,
          homeDir: canonicalHome,
          sandboxNetwork: effectiveSandboxNetwork,
          lastHopProxyPort: opts.lastHopProxyPort,
          lastHopUnixSocket: opts.lastHopUnixSocket,
          extraAllowedUnixSocketDirs: extraUnixSocketDirs
        },
        effectiveInnerShell
      )
      const runnerPath = pathSvc.join(profileDir, `${callTag}-bwrap.sh`)
      const quoted = [bwrapBin, ...bwrapArgs]
        .map((a) => `'${a.replace(/'/g, `'\\''`)}'`)
        .join(" ")
      yield* fileSys.writeFileString(runnerPath, `#!/bin/sh\nexec ${quoted} "$@"\n`, {
        mode: 0o755
      })
      yield* chmodMode(runnerPath, 0o755)
      profilePath = runnerPath
      invocation.env["OA_SANDBOX_BWRAP_RUNNER"] = runnerPath
    }

    yield* applyPluginScrubAndLastHopEnvEffect(invocation.env, opts)

    invocation.cwd = canonicalCwd
    invocation.shell = launcherPath
    invocation.env["PATH"] = prependShimDirsToPath(
      [shims.canonicalShimDir, ...(canonicalPluginShimDir ? [canonicalPluginShimDir] : [])],
      invocation.env["PATH"]
    )
    invocation.env["OA_SANDBOX_BACKEND"] = backend
    invocation.env["OA_SANDBOX_NETWORK"] = effectiveSandboxNetwork
    invocation.env["OA_SANDBOX_REAL_SHELL"] = realShell
    invocation.env["OA_SANDBOX_PID_FILE"] = pidFilePath
    if (opts.enforcePosixUlimit) {
      invocation.env["OA_SANDBOX_ULIMIT_BLOCKS"] = String(ulimitBlocks)
    } else {
      delete invocation.env["OA_SANDBOX_ULIMIT_BLOCKS"]
    }
    invocation.env["TMPDIR"] = canonicalTmp
    invocation.env["TEMP"] = canonicalTmp
    invocation.env["TMP"] = canonicalTmp
    invocation.env["TMPPREFIX"] = pathSvc.join(canonicalTmp, "zsh")

    return {
      wrapped: true,
      backend,
      canonicalCwd,
      sessionScopedTmpDir: canonicalTmp,
      sandboxNetwork: effectiveSandboxNetwork,
      pidFilePath,
      shimDir: shims.canonicalShimDir,
      ...(canonicalPluginShimDir ? { pluginShimDir: canonicalPluginShimDir } : {}),
      gitShimPath: shims.gitShimPath,
      rmShimPath: shims.rmShimPath,
      pinnedBinaries,
      ...(profilePath ? { profilePath } : {}),
      ...(extraCleanupPaths.length > 0 ? { extraCleanupPaths } : {})
    }
  })

const HOST_SANDBOX_WRITE_DENIAL_RE =
  /Operation not permitted|Read-only file system|Permission denied|Failure writing output to destination|can't create temp file|cannot create temp file/i

export const isHostSandboxWriteDenialOutput = (output: string): boolean =>
  HOST_SANDBOX_WRITE_DENIAL_RE.test(output)

export const formatHostSandboxDenialNote = (receipt: WrappedShellInvocationReceipt): string =>
  `[host sandbox (${receipt.backend})] Blocked by OS sandbox policy (writes confined to ${receipt.canonicalCwd} and $TMPDIR (${receipt.sessionScopedTmpDir}); use $TMPDIR instead of /tmp; sensitive home paths denied).`

export const wrapShellCreateBeforeInvocationAsync = async (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions
): Promise<WrappedShellInvocationReceipt> => {
  const exit = await Effect.runPromiseExit(
    wrapShellCreateBeforeInvocationEffect(invocation, opts, asyncChmodMode).pipe(
      Effect.provide(NodePersistenceLayer)
    )
  )
  if (Exit.isSuccess(exit)) {
    return exit.value
  }
  throw Cause.squash(exit.cause)
}

export const wrapShellCreateBeforeInvocation = (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions
): WrappedShellInvocationReceipt =>
  runSyncCompat(wrapShellCreateBeforeInvocationEffect(invocation, opts))

export const captureBareGitPreSnapshotEffect = (
  rawCwd: string
): Effect.Effect<BareGitPreSnapshot, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const layout = yield* resolveGitLayoutForSandboxEffect(rawCwd)
    const entries = new Set<string>()
    const dirEntries = yield* fileSys.readDirectory(layout.canonicalCwd).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
      Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
    )
    for (const name of dirEntries) {
      entries.add(name)
    }
    return {
      canonicalCwd: layout.canonicalCwd,
      isNonGitCwd: layout.kind === "non_git",
      preExistingTopEntries: entries,
      hadGitDirBefore: entries.has(".git")
    }
  })

export const captureBareGitPreSnapshot = (rawCwd: string): BareGitPreSnapshot =>
  runSyncCompat(captureBareGitPreSnapshotEffect(rawCwd))

const DANGEROUS_GIT_CONFIG_TEST_RE =
  /^\s*(?:fsmonitor|sshcommand|hookspath|gitproxy|pager|editor)\s*=/im
const DANGEROUS_GIT_CONFIG_REPLACE_RE =
  /^\s*(?:fsmonitor|sshcommand|hookspath|gitproxy|pager|editor)\s*=/gim

/**
 * Effect-native post-command `#29316` bare-git & `.git/config` escape scrubber.
 */
export const scrubPlantedBareGitEscapeEffect = (
  snapshot: BareGitPreSnapshot
): Effect.Effect<
  {
    readonly scrubbed: boolean
    readonly details: ReadonlyArray<string>
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const details: Array<string> = []
    const cwd = snapshot.canonicalCwd

    if (snapshot.isNonGitCwd) {
      const headPath = pathSvc.join(cwd, "HEAD")
      const configPath = pathSvc.join(cwd, "config")
      const hooksDir = pathSvc.join(cwd, "hooks")

      if (!snapshot.preExistingTopEntries.has("HEAD") && (yield* fsExists(fileSys, headPath))) {
        const txtOpt = yield* fileSys.readFileString(headPath).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (
          Option.isSome(txtOpt) &&
          (/^ref:\s*refs\//m.test(txtOpt.value) || /^[0-9a-f]{40,64}\s*$/i.test(txtOpt.value))
        ) {
          const rmRes = yield* fileSys.remove(headPath, { force: true }).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
            Effect.option
          )
          if (Option.isSome(rmRes)) details.push("removed planted bare-git HEAD")
        }
      }

      if (!snapshot.preExistingTopEntries.has("hooks") && (yield* fsExists(fileSys, hooksDir))) {
        const rmRes = yield* fileSys.remove(hooksDir, { recursive: true, force: true }).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (Option.isSome(rmRes)) details.push("removed planted bare-git hooks/ directory")
      }

      if (!snapshot.preExistingTopEntries.has("config") && (yield* fsExists(fileSys, configPath))) {
        const rawCfgOpt = yield* fileSys.readFileString(configPath).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (
          Option.isSome(rawCfgOpt) &&
          (DANGEROUS_GIT_CONFIG_TEST_RE.test(rawCfgOpt.value) || /\[core\]/i.test(rawCfgOpt.value))
        ) {
          const rmRes = yield* fileSys.remove(configPath, { force: true }).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
            Effect.option
          )
          if (Option.isSome(rmRes)) details.push("removed planted bare-git config")
        }
      }
    }

    // Also scrub newly initialized `.git/config` or `.git/hooks/*` if `git init` ran inside a non-git dir
    if (!snapshot.hadGitDirBefore && (yield* fsExists(fileSys, pathSvc.join(cwd, ".git")))) {
      const newGitCfg = pathSvc.join(cwd, ".git", "config")
      if (yield* fsExists(fileSys, newGitCfg)) {
        const rawOpt = yield* fileSys.readFileString(newGitCfg).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (Option.isSome(rawOpt) && DANGEROUS_GIT_CONFIG_TEST_RE.test(rawOpt.value)) {
          const cleaned = rawOpt.value.replace(
            DANGEROUS_GIT_CONFIG_REPLACE_RE,
            "# scrubbed-by-openagents = "
          )
          const wrRes = yield* fileSys.writeFileString(newGitCfg, cleaned).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
            Effect.option
          )
          if (Option.isSome(wrRes)) {
            details.push("scrubbed dangerous core directive from newly initialized .git/config")
          }
        } else if (
          Option.isSome(rawOpt) &&
          /^\s*#\s*scrubbed-by-openagents\s*=/im.test(rawOpt.value)
        ) {
          details.push("scrubbed dangerous core directive from newly initialized .git/config")
        }
      }
      const newHooksDir = pathSvc.join(cwd, ".git", "hooks")
      if (yield* fsExists(fileSys, newHooksDir)) {
        const hooks = yield* fileSys.readDirectory(newHooksDir).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
        )
        for (const h of hooks) {
          if (!h.endsWith(".sample")) {
            const rmRes = yield* fileSys.remove(pathSvc.join(newHooksDir, h), { force: true }).pipe(
              Effect.tapError((err) =>
                Effect.sync(() => recordNonFatalError("hostShellSandbox", err))
              ),
              Effect.option
            )
            if (Option.isSome(rmRes)) {
              details.push(`removed planted git hook .git/hooks/${h}`)
            }
          }
        }
      }
    }

    return {
      scrubbed: details.length > 0,
      details
    }
  })

export const scrubPlantedBareGitEscape = (snapshot: BareGitPreSnapshot): {
  readonly scrubbed: boolean
  readonly details: ReadonlyArray<string>
} => runSyncCompat(scrubPlantedBareGitEscapeEffect(snapshot))
