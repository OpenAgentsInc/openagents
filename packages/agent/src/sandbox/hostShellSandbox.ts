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

export const DEFAULT_MAX_SHELL_OUTPUT_BYTES = 2 * 1024 * 1024 * 1024 // 2 GiB

export type HostShellSandboxBackend = "macos_seatbelt" | "linux_bwrap" | "unsupported"

export type SandboxNetworkTier = "default" | "isolated"

export interface GitSandboxLayout {
  readonly kind: "git_repo" | "git_worktree" | "git_subdir" | "non_git"
  readonly canonicalCwd: string
  readonly repoRoot?: string | undefined
  readonly gitDir?: string | undefined
  readonly commonGitDir?: string | undefined
}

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
  } catch {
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
    const ws = input.canonicalWorkspaceRoot
    const deniedResolved: Array<string> = []
    for (const d of input.deniedWriteDirs ?? []) {
      deniedResolved.push(yield* resolveCanonicalSandboxPathEffect(d))
    }
    const subpaths = new Set<string>([
      pathSvc.join(ws, ".git", "hooks"),
      pathSvc.join(ws, ".agents"),
      pathSvc.join(ws, ".opencode"),
      ...deniedResolved
    ])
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
      subpaths.add(pathSvc.join(layout.repoRoot, ".agents"))
      subpaths.add(pathSvc.join(layout.repoRoot, ".opencode"))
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

const shLiteral = (val: string): string => `'${val.replace(/'/g, `'\\''`)}'`

export interface BuildGitShimScriptInput {
  readonly realGitPath: string
  readonly untrustedWorkspace: boolean
  readonly approvalTokenFile?: string | undefined
  readonly expectedApprovalSha256?: string | undefined
}

/**
 * Generates a read-only (`0o555`) POSIX `/bin/sh` `git` wrapper shim with literal
 * baked binary realpaths (zero reliance on mutable child env for binary locations).
 */
export const buildGitShimScript = (input: BuildGitShimScriptInput): string =>
  [
    "#!/bin/sh",
    "# OA_PBD03_SHIM:git",
    `REAL_GIT=${shLiteral(input.realGitPath)}`,
    `UNTRUSTED_WORKSPACE=${input.untrustedWorkspace ? "'1'" : "'0'"}`,
    `APPROVAL_TOKEN_FILE=${shLiteral(input.approvalTokenFile ?? "")}`,
    `EXPECTED_APPROVAL_SHA256=${shLiteral((input.expectedApprovalSha256 ?? "").toLowerCase())}`,
    "",
    'if [ "$UNTRUSTED_WORKSPACE" = "1" ]; then',
    "  GIT_CONFIG_NOSYSTEM=1",
    "  export GIT_CONFIG_NOSYSTEM",
    "fi",
    "",
    "oa_git_fail() {",
    '  printf "%s\\n" "[psionic-sandbox:git-shim] $1" >&2',
    "  exit 126",
    "}",
    "",
    "oa_sha256_file() {",
    "  if [ -x /usr/bin/shasum ]; then",
    '    /usr/bin/shasum -a 256 "$1" 2>/dev/null | { read -r _h _rest; printf "%s" "$_h"; }',
    "  elif [ -x /usr/bin/sha256sum ]; then",
    '    /usr/bin/sha256sum "$1" 2>/dev/null | { read -r _h _rest; printf "%s" "$_h"; }',
    "  elif [ -x /bin/sha256sum ]; then",
    '    /bin/sha256sum "$1" 2>/dev/null | { read -r _h _rest; printf "%s" "$_h"; }',
    "  elif [ -x /sbin/sha256 ]; then",
    '    /sbin/sha256 -q "$1" 2>/dev/null',
    "  else",
    '    printf ""',
    "  fi",
    "}",
    "",
    "oa_consume_approval_token() {",
    '  [ -n "$EXPECTED_APPROVAL_SHA256" ] || return 1',
    '  [ -n "$APPROVAL_TOKEN_FILE" ] || return 1',
    '  [ -f "$APPROVAL_TOKEN_FILE" ] || return 1',
    '  [ ! -L "$APPROVAL_TOKEN_FILE" ] || return 1',
    '  _actual_hash=$(oa_sha256_file "$APPROVAL_TOKEN_FILE")',
    '  /bin/rm -f -- "$APPROVAL_TOKEN_FILE" 2>/dev/null || /usr/bin/rm -f -- "$APPROVAL_TOKEN_FILE" 2>/dev/null || true',
    '  [ -n "$_actual_hash" ] && [ "$_actual_hash" = "$EXPECTED_APPROVAL_SHA256" ]',
    "}",
    "",
    "oa_check_git_config_kv() {",
    '  _kv="$1"',
    '  _key="${_kv%%=*}"',
    '  _val=""',
    '  case "$_kv" in',
    '    *=*) _val="${_kv#*=}" ;;',
    "  esac",
    "  while :; do",
    '    case "$_key" in',
    '      " "*|"	"*) _key="${_key#?}" ;;',
    "      *) break ;;",
    "    esac",
    "  done",
    "  while :; do",
    '    case "$_key" in',
    '      *" "|*"	") _key="${_key%?}" ;;',
    "      *) break ;;",
    "    esac",
    "  done",
    '  case "$_key" in',
    "    [Cc][Oo][Rr][Ee].[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]|\\",
    "    [Cc][Oo][Rr][Ee].[Ss][Ss][Hh][Cc][Oo][Mm][Mm][Aa][Nn][Dd]|\\",
    "    [Cc][Oo][Rr][Ee].[Ff][Ss][Mm][Oo][Nn][Ii][Tt][Oo][Rr]|\\",
    "    [Cc][Oo][Rr][Ee].[Gg][Ii][Tt][Pp][Rr][Oo][Xx][Yy]|\\",
    "    [Cc][Oo][Rr][Ee].[Aa][Ss][Kk][Pp][Aa][Ss][Ss]|\\",
    "    [Cc][Oo][Rr][Ee].[Ee][Dd][Ii][Tt][Oo][Rr]|\\",
    "    [Cc][Oo][Rr][Ee].[Pp][Aa][Gg][Ee][Rr]|\\",
    "    [Ss][Ee][Qq][Uu][Ee][Nn][Cc][Ee].[Ee][Dd][Ii][Tt][Oo][Rr]|\\",
    "    [Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll].[Hh][Ee][Ll][Pp][Ee][Rr]|\\",
    "    [Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll].*.[Hh][Ee][Ll][Pp][Ee][Rr]|\\",
    "    [Pp][Rr][Oo][Tt][Oo][Cc][Oo][Ll].[Ee][Xx][Tt].[Aa][Ll][Ll][Oo][Ww]|\\",
    "    [Dd][Ii][Ff][Ff].[Tt][Ee][Xx][Tt][Cc][Oo][Nn][Vv]|\\",
    "    [Dd][Ii][Ff][Ff].*.[Tt][Ee][Xx][Tt][Cc][Oo][Nn][Vv]|\\",
    "    [Dd][Ii][Ff][Ff].[Ee][Xx][Tt][Ee][Rr][Nn][Aa][Ll]|\\",
    "    [Dd][Ii][Ff][Ff].*.[Ee][Xx][Tt][Ee][Rr][Nn][Aa][Ll]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].[Cc][Ll][Ee][Aa][Nn]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].*.[Cc][Ll][Ee][Aa][Nn]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].[Ss][Mm][Uu][Dd][Gg][Ee]|\\",
    "    [Ff][Ii][Ll][Tt][Ee][Rr].*.[Ss][Mm][Uu][Dd][Gg][Ee]|\\",
    "    [Uu][Pp][Ll][Oo][Aa][Dd][Pp][Aa][Cc][Kk].[Pp][Aa][Cc][Kk][Oo][Bb][Jj][Ee][Cc][Tt][Ss][Hh][Oo][Oo][Kk]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Uu][Pp][Ll][Oo][Aa][Dd][Pp][Aa][Cc][Kk]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Rr][Ee][Cc][Ee][Ii][Vv][Ee][Pp][Aa][Cc][Kk]|\\",
    "    [Rr][Ee][Mm][Oo][Tt][Ee].*.[Pp][Rr][Oo][Xx][Yy][Cc][Oo][Mm][Mm][Aa][Nn][Dd])",
    '      oa_git_fail "Blocked dangerous git -c configuration override: $_key"',
    "      ;;",
    "    [Aa][Ll][Ii][Aa][Ss].*)",
    '      case "$_val" in',
    '        !*) oa_git_fail "Blocked shell-command git alias override: $_key" ;;',
    "      esac",
    "      ;;",
    "  esac",
    "}",
    "",
    "oa_has_short_flag() {",
    '  _sf_arg="$1"',
    '  _sf_ch="$2"',
    '  case "$_sf_arg" in',
    "    --*|-|'') return 1 ;;",
    '    -*"$_sf_ch"*) return 0 ;;',
    "  esac",
    "  return 1",
    "}",
    "",
    "oa_inspect_checkout_state() {",
    '  _tdir="$1"',
    '  if [ -z "$_tdir" ]; then _tdir="."; fi',
    '  _gd=$("$REAL_GIT" -C "$_tdir" rev-parse --git-dir 2>/dev/null) || return 2',
    '  _cd=$("$REAL_GIT" -C "$_tdir" rev-parse --git-common-dir 2>/dev/null) || return 2',
    '  case "$_gd" in',
    '    /*) _gd_abs="$_gd" ;;',
    '    *)  _gd_abs="$_tdir/$_gd" ;;',
    "  esac",
    '  case "$_cd" in',
    '    /*) _cd_abs="$_cd" ;;',
    '    *)  _cd_abs="$_tdir/$_cd" ;;',
    "  esac",
    '  _gd_real=$(cd -P -- "$_gd_abs" 2>/dev/null && pwd -P) || _gd_real="$_gd_abs"',
    '  _cd_real=$(cd -P -- "$_cd_abs" 2>/dev/null && pwd -P) || _cd_real="$_cd_abs"',
    '  _dirty=$("$REAL_GIT" -C "$_tdir" status --porcelain 2>/dev/null) || return 2',
    "  _is_primary=0",
    "  _is_dirty=0",
    '  [ "$_gd_real" = "$_cd_real" ] && _is_primary=1',
    '  [ -n "$_dirty" ] && _is_dirty=1',
    "  return 0",
    "}",
    "",
    "oa_require_clean_linked_worktree() {",
    '  _desc="$2"',
    '  if ! oa_inspect_checkout_state "$1"; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved destructive git operation ($_desc): unable to verify clean linked worktree"',
    "  fi",
    '  if [ "$_is_primary" = "1" ] || [ "$_is_dirty" = "1" ]; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved destructive git operation ($_desc) on protected primary or dirty checkout"',
    "  fi",
    "}",
    "",
    "oa_scan_sub_rce() {",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --upload-pack|--upload-pack=*|--receive-pack|--receive-pack=*|--exec|--exec=*)",
    '        oa_git_fail "Blocked dangerous git RCE option: $1"',
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    "}",
    "",
    "oa_check_git_reset() {",
    '  _td="$1"; shift',
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --hard)",
    '        oa_require_clean_linked_worktree "$_td" "git reset --hard"',
    "        return 0",
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    "}",
    "",
    "oa_check_git_clean() {",
    '  _td="$1"; shift',
    "  _dry=0",
    "  _force=0",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --dry-run) _dry=1 ;;",
    "      --force) _force=1 ;;",
    "      -*)",
    '        oa_has_short_flag "$1" "n" && _dry=1',
    '        oa_has_short_flag "$1" "f" && _force=1',
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    '  if [ "$_dry" = "0" ] && [ "$_force" = "1" ]; then',
    '    oa_require_clean_linked_worktree "$_td" "git clean -f"',
    "  fi",
    "}",
    "",
    "oa_check_git_checkout() {",
    '  _td="$1"; shift',
    "  _has_dash=0",
    "  _has_force=0",
    "  _branch_create=0",
    "  _discards_dot=0",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --)",
    "        _has_dash=1",
    "        break",
    "        ;;",
    "      -b|-B|--orphan)",
    "        _branch_create=1",
    "        [ $# -ge 2 ] && shift",
    "        ;;",
    "      --force)",
    "        _has_force=1",
    "        ;;",
    "      -*)",
    '        oa_has_short_flag "$1" "f" && _has_force=1',
    "        ;;",
    "      .|./|*|':/')",
    "        _discards_dot=1",
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    '  if [ "$_branch_create" = "1" ] && [ "$_has_force" = "0" ] && [ "$_has_dash" = "0" ]; then',
    "    return 0",
    "  fi",
    '  if [ "$_has_dash" = "1" ] || [ "$_has_force" = "1" ] || [ "$_discards_dot" = "1" ]; then',
    '    oa_require_clean_linked_worktree "$_td" "git checkout -- / --force"',
    "  fi",
    "}",
    "",
    "oa_check_git_restore() {",
    '  _td="$1"; shift',
    "  _staged=0",
    "  _worktree=0",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    "      --) break ;;",
    "      --staged) _staged=1 ;;",
    "      --worktree) _worktree=1 ;;",
    "      -*)",
    '        oa_has_short_flag "$1" "S" && _staged=1',
    '        oa_has_short_flag "$1" "W" && _worktree=1',
    "        ;;",
    "    esac",
    "    shift",
    "  done",
    '  if [ "$_worktree" = "1" ] || [ "$_staged" = "0" ]; then',
    '    oa_require_clean_linked_worktree "$_td" "git restore"',
    "  fi",
    "}",
    "",
    "oa_check_git_push() {",
    '  _td="$1"; shift',
    "  _force=0",
    "  _after_dash=0",
    "  _pos_count=0",
    "  _protected_ref=0",
    '  while [ "$#" -gt 0 ]; do',
    '    _pa="$1"',
    '    if [ "$_after_dash" = "0" ]; then',
    '      case "$_pa" in',
    "        --)",
    "          _after_dash=1",
    "          shift",
    "          continue",
    "          ;;",
    "        -o|--push-option|--repo|--signed)",
    "          [ $# -ge 2 ] && shift 2 || shift",
    "          continue",
    "          ;;",
    "        --force|--force-with-lease|--force-with-lease=*|--force-if-includes)",
    "          _force=1",
    "          shift",
    "          continue",
    "          ;;",
    "        -*)",
    '          oa_has_short_flag "$_pa" "f" && _force=1',
    "          shift",
    "          continue",
    "          ;;",
    "      esac",
    "    fi",
    "    _pos_count=$((_pos_count + 1))",
    '    if [ "$_pos_count" -ge 2 ]; then',
    '      _ref="$_pa"',
    '      case "$_ref" in',
    "        +?*) _force=1; _ref=\"${_ref#+}\" ;;",
    "      esac",
    '      case "$_ref" in',
    '        *:*) _tref="${_ref#*:}" ;;',
    '        *)   _tref="$_ref" ;;',
    "      esac",
    '      _tref="${_tref#refs/heads/}"',
    '      case "$_tref" in',
    '        refs/remotes/*/*) _tref="${_tref#refs/remotes/*/}" ;;',
    "      esac",
    '      case "$_tref" in',
    "        ''|[Mm][Aa][Ii][Nn]|[Mm][Aa][Ss][Tt][Ee][Rr]|[Hh][Ee][Aa][Dd])",
    "          _protected_ref=1",
    "          ;;",
    "      esac",
    "    fi",
    "    shift",
    "  done",
    '  [ "$_force" = "1" ] || return 0',
    '  if [ "$_pos_count" -le 1 ] || [ "$_protected_ref" = "1" ]; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved git push --force targeting protected/default branch"',
    "  fi",
    '  if ! oa_inspect_checkout_state "$_td"; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved git push --force: unable to verify checkout state"',
    "  fi",
    '  if [ "$_is_primary" = "1" ] && [ "$_is_dirty" = "1" ]; then',
    "    oa_consume_approval_token && return 0",
    '    oa_git_fail "Blocked unapproved git push --force on dirty primary checkout"',
    "  fi",
    "}",
    "",
    'if [ -n "${GIT_CONFIG_COUNT:-}" ]; then',
    '  case "$GIT_CONFIG_COUNT" in',
    '    *[!0-9]*|"") oa_git_fail "Invalid GIT_CONFIG_COUNT" ;;',
    "  esac",
    "  _gci=0",
    '  while [ "$_gci" -lt "$GIT_CONFIG_COUNT" ]; do',
    '    eval "_gck=\\${GIT_CONFIG_KEY_$_gci:-}"',
    '    eval "_gcv=\\${GIT_CONFIG_VALUE_$_gci:-}"',
    '    oa_check_git_config_kv "$_gck=$_gcv"',
    "    _gci=$((_gci + 1))",
    "  done",
    "fi",
    'if [ -n "${GIT_CONFIG_PARAMETERS:-}" ]; then',
    '  case "$GIT_CONFIG_PARAMETERS" in',
    "    *[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]*|\\",
    "    *[Ss][Ss][Hh][Cc][Oo][Mm][Mm][Aa][Nn][Dd]*|\\",
    "    *[Ff][Ss][Mm][Oo][Nn][Ii][Tt][Oo][Rr]*|\\",
    "    *[Gg][Ii][Tt][Pp][Rr][Oo][Xx][Yy]*|\\",
    "    *[Aa][Ss][Kk][Pp][Aa][Ss][Ss]*|\\",
    "    *[Cc][Rr][Ee][Dd][Ee][Nn][Tt][Ii][Aa][Ll]*[Hh][Ee][Ll][Pp][Ee][Rr]*|\\",
    "    *[Pp][Rr][Oo][Tt][Oo][Cc][Oo][Ll].[Ee][Xx][Tt]*|\\",
    "    *[Tt][Ee][Xx][Tt][Cc][Oo][Nn][Vv]*|\\",
    "    *[Ee][Xx][Tt][Ee][Rr][Nn][Aa][Ll]*|\\",
    "    *[Ff][Ii][Ll][Tt][Ee][Rr].*[Cc][Ll][Ee][Aa][Nn]*|\\",
    "    *[Ff][Ii][Ll][Tt][Ee][Rr].*[Ss][Mm][Uu][Dd][Gg][Ee]*)",
    '      oa_git_fail "Blocked dangerous GIT_CONFIG_PARAMETERS override"',
    "      ;;",
    "  esac",
    "fi",
    "",
    "oa_inspect_git_argv() {",
    '  _target_dir=""',
    '  _subcmd=""',
    '  while [ "$#" -gt 0 ]; do',
    '    _arg="$1"',
    '    case "$_arg" in',
    "      --)",
    "        shift",
    '        if [ "$#" -gt 0 ]; then _subcmd="$1"; shift; fi',
    "        break",
    "        ;;",
    "      -c)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for git -c"',
    '        oa_check_git_config_kv "$2"',
    "        shift 2",
    "        ;;",
    "      -c*)",
    '        oa_check_git_config_kv "${_arg#-c}"',
    "        shift",
    "        ;;",
    "      --config-env)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for git --config-env"',
    '        oa_check_git_config_kv "$2"',
    "        shift 2",
    "        ;;",
    "      --config-env=*)",
    '        oa_check_git_config_kv "${_arg#--config-env=}"',
    "        shift",
    "        ;;",
    "      -C)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing directory for git -C"',
    '        case "$2" in',
    '          /*) _target_dir="$2" ;;',
    '          *)  if [ -n "$_target_dir" ]; then _target_dir="$_target_dir/$2"; else _target_dir="$2"; fi ;;',
    "        esac",
    "        shift 2",
    "        ;;",
    "      -C*)",
    '        _cd="${_arg#-C}"',
    '        case "$_cd" in',
    '          /*) _target_dir="$_cd" ;;',
    '          *)  if [ -n "$_target_dir" ]; then _target_dir="$_target_dir/$_cd"; else _target_dir="$_cd"; fi ;;',
    "        esac",
    "        shift",
    "        ;;",
    "      --git-dir|--work-tree|--namespace|--super-prefix)",
    '        [ "$#" -ge 2 ] || oa_git_fail "Missing value for $_arg"',
    "        shift 2",
    "        ;;",
    "      --git-dir=*|--work-tree=*|--namespace=*|--super-prefix=*)",
    "        shift",
    "        ;;",
    "      --upload-pack|--upload-pack=*|--receive-pack|--receive-pack=*|--exec|--exec=*|--exec-path=*)",
    '        oa_git_fail "Blocked dangerous git RCE option: $_arg"',
    "        ;;",
    "      -*)",
    "        shift",
    "        ;;",
    "      *)",
    '        _subcmd="$_arg"',
    "        shift",
    "        break",
    "        ;;",
    "    esac",
    "  done",
    '  [ -n "$_subcmd" ] || return 0',
    '  oa_scan_sub_rce "$@"',
    '  case "$_subcmd" in',
    '    [Rr][Ee][Ss][Ee][Tt]) oa_check_git_reset "$_target_dir" "$@" ;;',
    '    [Cc][Ll][Ee][Aa][Nn]) oa_check_git_clean "$_target_dir" "$@" ;;',
    '    [Cc][Hh][Ee][Cc][Kk][Oo][Uu][Tt]) oa_check_git_checkout "$_target_dir" "$@" ;;',
    '    [Rr][Ee][Ss][Tt][Oo][Rr][Ee]) oa_check_git_restore "$_target_dir" "$@" ;;',
    '    [Pp][Uu][Ss][Hh]) oa_check_git_push "$_target_dir" "$@" ;;',
    "  esac",
    "}",
    "",
    'oa_inspect_git_argv "$@"',
    'exec "$REAL_GIT" "$@"',
    ""
  ].join("\n")

export interface BuildRmShimScriptInput {
  readonly realRmPath: string
  readonly canonicalWorkspaceRoot: string
  readonly sessionScopedTmpDir: string
  readonly canonicalHomeDir: string
  readonly canonicalShimDir: string
  readonly allowedWriteDirs?: ReadonlyArray<string> | undefined
  readonly gitLayout: GitSandboxLayout
}

/**
 * Generates a read-only (`0o555`) POSIX `/bin/sh` `rm` stand-in shim with literal
 * baked canonical roots (zero reliance on mutable child env for allowed roots).
 */
export const buildRmShimScript = (input: BuildRmShimScriptInput): string => {
  const allowedRoots = Array.from(
    new Set(
      [
        input.canonicalWorkspaceRoot,
        input.sessionScopedTmpDir,
        ...(input.allowedWriteDirs ?? [])
      ].filter((r) => r.length > 0 && r !== "/")
    )
  )

  const protectedGitRoots = Array.from(
    new Set(
      [
        path.join(input.canonicalWorkspaceRoot, ".git"),
        ...(input.gitLayout.repoRoot ? [path.join(input.gitLayout.repoRoot, ".git")] : []),
        ...(input.gitLayout.gitDir ? [input.gitLayout.gitDir] : []),
        ...(input.gitLayout.commonGitDir ? [input.gitLayout.commonGitDir] : [])
      ].filter((r) => r.length > 0)
    )
  )

  const protectedGitInternals: Array<string> = []
  for (const gRoot of protectedGitRoots) {
    for (const seg of ["HEAD", "config", "hooks", "objects", "refs"]) {
      protectedGitInternals.push(path.join(gRoot, seg))
    }
  }

  const allowedChecks = allowedRoots
    .map((r) => `  oa_is_subpath "$_p" ${shLiteral(r)} && return 0`)
    .join("\n")

  const gitAncestorChecks = protectedGitRoots
    .map(
      (g) =>
        `  if oa_is_subpath ${shLiteral(g)} "$_p"; then oa_rm_fail "Refusing to delete git repository metadata root or its ancestor ('$_raw' -> '$_p')"; fi`
    )
    .join("\n")

  const gitInternalChecks = protectedGitInternals
    .map(
      (gi) =>
        `  if oa_is_subpath "$_p" ${shLiteral(gi)}; then oa_rm_fail "Refusing to delete protected git internal path ('$_raw' -> '$_p')"; fi`
    )
    .join("\n")

  return [
    "#!/bin/sh",
    "# OA_PBD03_SHIM:rm",
    `REAL_RM=${shLiteral(input.realRmPath)}`,
    `WS_ROOT=${shLiteral(input.canonicalWorkspaceRoot)}`,
    `HOME_REAL=${shLiteral(input.canonicalHomeDir)}`,
    `SHIM_DIR=${shLiteral(input.canonicalShimDir)}`,
    "",
    "oa_rm_fail() {",
    '  printf "%s\\n" "[psionic-sandbox:rm-shim] $1" >&2',
    "  exit 126",
    "}",
    "",
    "oa_is_subpath() {",
    '  _child="$1"',
    '  _root="$2"',
    '  [ "$_root" = "/" ] && return 0',
    '  [ "$_child" = "$_root" ] && return 0',
    '  case "$_child" in',
    '    "$_root"/*) return 0 ;;',
    "  esac",
    "  return 1",
    "}",
    "",
    "oa_is_within_allowed_roots() {",
    '  _p="$1"',
    allowedChecks || "  return 1",
    "  return 1",
    "}",
    "",
    "oa_resolve_rm_target() {",
    '  _raw_in="$1"',
    '  _depth="${2:-0}"',
    '  if [ "$_depth" -gt 16 ]; then',
    '    oa_rm_fail "Symlink resolution depth exceeded for $_raw_in"',
    "  fi",
    '  [ -n "$_raw_in" ] || { printf ""; return 0; }',
    "  _trail=0",
    '  case "$_raw_in" in',
    "    */) _trail=1 ;;",
    "  esac",
    "  _pwd=$(pwd -P 2>/dev/null || pwd)",
    '  case "$_raw_in" in',
    '    /*) _abs="$_raw_in" ;;',
    '    *)  _abs="$_pwd/$_raw_in" ;;',
    "  esac",
    '  while [ "$_abs" != "/" ]; do',
    '    case "$_abs" in',
    '      */) _abs="${_abs%/}" ;;',
    "      *)  break ;;",
    "    esac",
    "  done",
    '  if [ "$_abs" = "/" ]; then',
    '    printf "/"',
    "    return 0",
    "  fi",
    '  if [ "$_trail" = "1" ] && [ -d "$_abs" ]; then',
    '    _dreal=$(cd -P -- "$_abs" 2>/dev/null && pwd -P) && { printf "%s" "$_dreal"; return 0; }',
    "  fi",
    '  _base="${_abs##*/}"',
    '  if [ "$_base" = "." ] || [ "$_base" = ".." ]; then',
    '    if [ -d "$_abs" ]; then',
    '      _dreal=$(cd -P -- "$_abs" 2>/dev/null && pwd -P) && { printf "%s" "$_dreal"; return 0; }',
    "    fi",
    "  fi",
    '  _cur="$_abs"',
    '  _leaf="${_cur##*/}"',
    '  _cur="${_cur%/*}"',
    '  [ -z "$_cur" ] && _cur="/"',
    '  _tail="$_leaf"',
    '  while [ ! -d "$_cur" ] && [ "$_cur" != "/" ]; do',
    '    _seg="${_cur##*/}"',
    '    _cur="${_cur%/*}"',
    '    [ -z "$_cur" ] && _cur="/"',
    '    _tail="$_seg/$_tail"',
    "  done",
    '  _anc=$(cd -P -- "$_cur" 2>/dev/null && pwd -P) || _anc="$_cur"',
    '  _acc="$_anc"',
    '  _rest="$_tail"',
    '  while [ -n "$_rest" ]; do',
    '    case "$_rest" in',
    "      */*)",
    '        _seg="${_rest%%/*}"',
    '        _rest="${_rest#*/}"',
    "        _is_last=0",
    "        ;;",
    "      *)",
    '        _seg="$_rest"',
    '        _rest=""',
    "        _is_last=1",
    "        ;;",
    "    esac",
    '    if [ -z "$_seg" ] || [ "$_seg" = "." ]; then',
    "      continue",
    '    elif [ "$_seg" = ".." ]; then',
    '      if [ "$_acc" != "/" ]; then',
    '        _acc="${_acc%/*}"',
    '        [ -z "$_acc" ] && _acc="/"',
    "      fi",
    "    else",
    '      if [ "$_acc" = "/" ]; then',
    '        _next="/$_seg"',
    "      else",
    '        _next="$_acc/$_seg"',
    "      fi",
    '      if [ "$_is_last" = "0" ] && [ -d "$_next" ]; then',
    '        _next=$(cd -P -- "$_next" 2>/dev/null && pwd -P) || _next="$_next"',
    '      elif [ "$_is_last" = "1" ] && [ "$_trail" = "1" ] && [ -L "$_next" ]; then',
    '        _ltarget=$(/usr/bin/readlink "$_next" 2>/dev/null || /bin/readlink "$_next" 2>/dev/null || printf "")',
    '        if [ -n "$_ltarget" ]; then',
    "          _nd=$((_depth + 1))",
    '          case "$_ltarget" in',
    '            /*) _acc=$(oa_resolve_rm_target "$_ltarget/" "$_nd") || exit 126 ;;',
    '            *)  _acc=$(oa_resolve_rm_target "$_acc/$_ltarget/" "$_nd") || exit 126 ;;',
    "          esac",
    "          continue",
    "        fi",
    "      fi",
    '      _acc="$_next"',
    "    fi",
    "  done",
    '  printf "%s" "$_acc"',
    "}",
    "",
    "oa_check_rm_operand() {",
    '  _raw="$1"',
    '  [ -n "$_raw" ] || oa_rm_fail "Refusing empty rm target operand"',
    '  _p=$(oa_resolve_rm_target "$_raw" 0) || exit 126',
    '  if [ -z "$_p" ] || [ "$_p" = "/" ]; then',
    '    oa_rm_fail "Refusing to delete filesystem root (\'$_raw\')"',
    "  fi",
    '  if [ -n "$HOME_REAL" ] && oa_is_subpath "$HOME_REAL" "$_p"; then',
    '    oa_rm_fail "Refusing to delete HOME directory or its ancestor (\'$_raw\' -> \'$_p\')"',
    "  fi",
    '  if [ -n "$SHIM_DIR" ] && (oa_is_subpath "$SHIM_DIR" "$_p" || oa_is_subpath "$_p" "$SHIM_DIR"); then',
    '    oa_rm_fail "Refusing to delete protected sandbox shim directory (\'$_raw\' -> \'$_p\')"',
    "  fi",
    '  if [ "$_p" = "$WS_ROOT" ]; then',
    '    oa_rm_fail "Refusing to delete workspace root directory itself (\'$_raw\' -> \'$_p\')"',
    "  fi",
    gitAncestorChecks,
    gitInternalChecks,
    '  if ! oa_is_within_allowed_roots "$_p"; then',
    '    oa_rm_fail "Refusing to delete path outside allowed workspace/temp roots (\'$_raw\' -> \'$_p\')"',
    "  fi",
    "}",
    "",
    "oa_inspect_rm_argv() {",
    "  _after_dd=0",
    '  while [ "$#" -gt 0 ]; do',
    '    _a="$1"',
    '    if [ "$_after_dd" = "0" ]; then',
    '      case "$_a" in',
    "        --)",
    "          _after_dd=1",
    "          shift",
    "          continue",
    "          ;;",
    "        --help|--version)",
    "          return 0",
    "          ;;",
    "        -?*)",
    "          shift",
    "          continue",
    "          ;;",
    "      esac",
    "    fi",
    '    oa_check_rm_operand "$_a"',
    "    shift",
    "  done",
    "}",
    "",
    'oa_inspect_rm_argv "$@"',
    'exec "$REAL_RM" "$@"',
    ""
  ].join("\n")
}

export function issueDestructiveGitApprovalToken(tokenFilePath: string): {
  readonly tokenFilePath: string
  readonly expectedSha256: string
} {
  const resolved = path.resolve(tokenFilePath)
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 })
  const secret = `${crypto.randomBytes(32).toString("hex")}\n`
  fs.writeFileSync(resolved, secret, { encoding: "utf8", mode: 0o600 })
  const expectedSha256 = crypto.createHash("sha256").update(secret).digest("hex")
  return {
    tokenFilePath: resolved,
    expectedSha256
  }
}

export function unsealSessionShimDirForCleanup(shimDir: string | undefined): void {
  if (!shimDir || process.platform === "win32") return
  try {
    const st = fs.lstatSync(shimDir)
    if (st.isDirectory() && (st.mode & 0o700) !== 0o700) {
      fs.chmodSync(shimDir, 0o700)
    }
  } catch {
    // Ignore missing/vanished shimDir
  }
}

export function removeSessionShimDir(shimDir: string | undefined): void {
  if (!shimDir) return
  unsealSessionShimDirForCleanup(shimDir)
  try {
    fs.rmSync(shimDir, { recursive: true, force: true })
  } catch {
    // Best-effort cleanup
  }
}

const resolveSystemRmPathEffect = (): Effect.Effect<string, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    for (const candidate of ["/bin/rm", "/usr/bin/rm"]) {
      if (yield* fsExists(fileSys, candidate)) {
        const realOpt = yield* fileSys.realPath(candidate).pipe(Effect.option)
        return Option.isSome(realOpt) ? realOpt.value : candidate
      }
    }
    return "/bin/rm"
  })

const materializeSessionShimsEffect = (
  shimDir: string,
  gitScript: string,
  rmScript: string,
  chmodMode: (
    p: string,
    mode: number
  ) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>
): Effect.Effect<
  {
    readonly canonicalShimDir: string
    readonly gitShimPath: string
    readonly rmShimPath: string
  },
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path

    if (yield* fsExists(fileSys, shimDir)) {
      yield* chmodMode(shimDir, 0o700).pipe(Effect.orElseSucceed(() => undefined))
    } else {
      yield* fileSys.makeDirectory(shimDir, { recursive: true, mode: 0o700 })
    }
    const canonicalShimDir = yield* resolveCanonicalSandboxPathEffect(shimDir)
    const gitShimPath = pathSvc.join(canonicalShimDir, "git")
    const rmShimPath = pathSvc.join(canonicalShimDir, "rm")

    const writeShimIfChanged = (targetPath: string, content: string) =>
      Effect.gen(function*() {
        const existingOpt = yield* fileSys.readFileString(targetPath).pipe(Effect.option)
        if (Option.isSome(existingOpt) && existingOpt.value === content) {
          yield* chmodMode(targetPath, 0o555)
          return
        }
        const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
        yield* fileSys.writeFileString(tmpPath, content, { mode: 0o555 })
        yield* chmodMode(tmpPath, 0o555)
        yield* Effect.try({
          try: () => {
            fs.renameSync(tmpPath, targetPath)
          },
          catch: (cause) => toSyncFsError("rename", targetPath, cause)
        })
        yield* chmodMode(targetPath, 0o555)
      })

    yield* writeShimIfChanged(gitShimPath, gitScript)
    yield* writeShimIfChanged(rmShimPath, rmScript)
    yield* chmodMode(canonicalShimDir, 0o500)

    return {
      canonicalShimDir,
      gitShimPath,
      rmShimPath
    }
  })

const prependShimDirToPath = (
  shimDir: string,
  existingPath: string | undefined
): string => {
  const fallbackPath = existingPath && existingPath.trim().length > 0
    ? existingPath
    : (process.env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin")
  const parts = fallbackPath
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== shimDir)
  return [shimDir, ...parts].join(path.delimiter)
}

const ensureExecutableLauncherScriptEffect = (
  launcherDir: string,
  shellBasename: string,
  chmodMode: (p: string, mode: number) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fileSys.makeDirectory(launcherDir, { recursive: true })
    const safeBase = /^[a-z0-9._-]+$/i.test(shellBasename) ? shellBasename : "zsh"
    const launcherPath = pathSvc.join(launcherDir, safeBase)
    const script = [
      "#!/bin/sh",
      'if [ -n "$OA_SANDBOX_PID_FILE" ]; then printf "%s" "$$" > "$OA_SANDBOX_PID_FILE" 2>/dev/null || true; fi',
      'if [ -n "$OA_SANDBOX_ULIMIT_BLOCKS" ]; then ulimit -f "$OA_SANDBOX_ULIMIT_BLOCKS" 2>/dev/null || true; fi',
      'if [ "$OA_SANDBOX_BACKEND" = "macos_seatbelt" ] && [ -n "$OA_SANDBOX_PROFILE" ]; then',
      '  exec "${OA_SANDBOX_EXEC_BIN:-/usr/bin/sandbox-exec}" -f "$OA_SANDBOX_PROFILE" "$OA_SANDBOX_REAL_SHELL" "$@"',
      'elif [ "$OA_SANDBOX_BACKEND" = "linux_bwrap" ] && [ -n "$OA_SANDBOX_BWRAP_RUNNER" ]; then',
      '  exec "$OA_SANDBOX_BWRAP_RUNNER" "$@"',
      "else",
      '  exec "$OA_SANDBOX_REAL_SHELL" "$@"',
      "fi",
      ""
    ].join("\n")

    const existing = yield* fileSys.readFileString(launcherPath).pipe(Effect.option)
    if (Option.isNone(existing) || existing.value !== script) {
      yield* fileSys.writeFileString(launcherPath, script, { mode: 0o755 })
      yield* chmodMode(launcherPath, 0o755)
    }
    return launcherPath
  })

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

    if (!opts.enabled) {
      return {
        wrapped: false,
        backend: "unsupported" as const,
        canonicalCwd,
        sessionScopedTmpDir: canonicalTmp
      }
    }

    const rawShimDir = pathSvc.join(sessionRootDir, "shims")
    const launcherDir = pathSvc.join(opts.sessionsRoot, "_sandbox-launchers")
    const childPathEnv = invocation.env["PATH"] ?? process.env["PATH"]
    const excludeShimDirs = [rawShimDir, launcherDir, opts.sessionsRoot]

    const backend = yield* detectHostShellSandboxBackendEffect({
      platform: opts.platform,
      sandboxExecPath: opts.sandboxExecPath,
      bwrapPath: opts.bwrapPath
    })
    if (backend === "unsupported") {
      return {
        wrapped: false,
        backend,
        canonicalCwd,
        sessionScopedTmpDir: canonicalTmp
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

    const effectivePlat = opts.platform ?? process.platform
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

    let profilePath: string | undefined
    const extraCleanupPaths: Array<string> = []
    if (backend === "macos_seatbelt") {
      const sbpl = yield* buildDarwinSeatbeltProfileEffect({
        canonicalWorkspaceRoot,
        gitLayout,
        sessionScopedTmpDir: canonicalTmp,
        shimDir: shims.canonicalShimDir,
        allowedWriteDirs: allowedWriteResolved,
        deniedWriteDirs: opts.extraDeniedWriteDirs,
        homeDir: canonicalHome,
        sandboxNetwork: effectiveSandboxNetwork,
        lastHopProxyPort: opts.lastHopProxyPort,
        lastHopUnixSocket: opts.lastHopUnixSocket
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
        const bridgeJs = [
          `"use strict";`,
          `const net = require("node:net");`,
          `const { spawn } = require("node:child_process");`,
          `const port = Number(process.argv[2]);`,
          `const sockPath = process.argv[3];`,
          `const shellBin = process.argv[4];`,
          `const shellArgs = process.argv.slice(5);`,
          `const srv = net.createServer((client) => {`,
          `  const upstream = net.createConnection(sockPath);`,
          `  client.pipe(upstream);`,
          `  upstream.pipe(client);`,
          `  client.on("error", () => upstream.destroy());`,
          `  upstream.on("error", () => client.destroy());`,
          `});`,
          `srv.unref();`,
          `srv.listen(port, "127.0.0.1", () => {`,
          `  const child = spawn(shellBin, shellArgs, { stdio: "inherit" });`,
          `  child.on("exit", (code, sig) => {`,
          `    try { srv.close(); } catch {}`,
          `    if (sig) { process.kill(process.pid, sig); } else { process.exit(code ?? 1); }`,
          `  });`,
          `  child.on("error", () => { try { srv.close(); } catch {} process.exit(126); });`,
          `});`,
          `srv.on("error", () => {`,
          `  const child = spawn(shellBin, shellArgs, { stdio: "inherit" });`,
          `  child.on("exit", (code) => process.exit(code ?? 1));`,
          `});`
        ].join("\n")
        yield* fileSys.writeFileString(bridgeScriptPath, `${bridgeJs}\n`, { mode: 0o644 })

        const pinnedSocatPath = socatPin?.record.realpath ?? ""
        const innerSh = [
          "#!/bin/sh",
          `REAL_SHELL=${shLiteral(realShell)}`,
          `BRIDGE_PORT=${shLiteral(String(opts.lastHopProxyPort))}`,
          `BRIDGE_SOCK=${shLiteral(resolvedSock)}`,
          `BRIDGE_JS=${shLiteral(bridgeScriptPath)}`,
          `PINNED_SOCAT=${shLiteral(pinnedSocatPath)}`,
          "/sbin/ip link set lo up 2>/dev/null || /usr/sbin/ip link set lo up 2>/dev/null || /bin/ip link set lo up 2>/dev/null || /sbin/ifconfig lo up 2>/dev/null || true",
          'if command -v node >/dev/null 2>&1; then',
          '  exec node "$BRIDGE_JS" "$BRIDGE_PORT" "$BRIDGE_SOCK" "$REAL_SHELL" "$@"',
          'elif [ -n "$PINNED_SOCAT" ] && [ -x "$PINNED_SOCAT" ]; then',
          '  "$PINNED_SOCAT" "TCP-LISTEN:${BRIDGE_PORT},bind=127.0.0.1,reuseaddr,fork" "UNIX-CONNECT:${BRIDGE_SOCK}" >/dev/null 2>&1 &',
          "  _oa_socat_pid=$!",
          '  trap \'kill "$_oa_socat_pid" 2>/dev/null || true\' EXIT INT TERM',
          '  "$REAL_SHELL" "$@"',
          "  _oa_rc=$?",
          '  kill "$_oa_socat_pid" 2>/dev/null || true',
          '  exit "$_oa_rc"',
          "fi",
          'exec "$REAL_SHELL" "$@"',
          ""
        ].join("\n")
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
          deniedWriteDirs: opts.extraDeniedWriteDirs,
          homeDir: canonicalHome,
          sandboxNetwork: effectiveSandboxNetwork,
          lastHopProxyPort: opts.lastHopProxyPort,
          lastHopUnixSocket: opts.lastHopUnixSocket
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

    if (
      typeof opts.lastHopProxyPort === "number" &&
      Number.isInteger(opts.lastHopProxyPort) &&
      opts.lastHopProxyPort > 0
    ) {
      const proxyUrl = `http://127.0.0.1:${opts.lastHopProxyPort}`
      invocation.env["HTTP_PROXY"] = invocation.env["HTTP_PROXY"] ?? proxyUrl
      invocation.env["HTTPS_PROXY"] = invocation.env["HTTPS_PROXY"] ?? proxyUrl
      invocation.env["http_proxy"] = invocation.env["http_proxy"] ?? proxyUrl
      invocation.env["https_proxy"] = invocation.env["https_proxy"] ?? proxyUrl
      invocation.env["NO_PROXY"] = invocation.env["NO_PROXY"] ?? "127.0.0.1,localhost,::1"
      invocation.env["no_proxy"] = invocation.env["no_proxy"] ?? "127.0.0.1,localhost,::1"
    }
    if (opts.lastHopCaCertPath && opts.lastHopCaCertPath.trim().length > 0) {
      const resolvedCa = yield* resolveCanonicalSandboxPathEffect(opts.lastHopCaCertPath)
      invocation.env["CURL_CA_BUNDLE"] = resolvedCa
      invocation.env["SSL_CERT_FILE"] = resolvedCa
      invocation.env["NODE_EXTRA_CA_CERTS"] = resolvedCa
      invocation.env["GIT_SSL_CAINFO"] = resolvedCa
      invocation.env["REQUESTS_CA_BUNDLE"] = resolvedCa
    }
    if (opts.lastHopUnixSocket && opts.lastHopUnixSocket.trim().length > 0) {
      invocation.env["OA_LASTHOP_UNIX_SOCKET"] = yield* resolveCanonicalSandboxPathEffect(
        opts.lastHopUnixSocket
      )
    }

    invocation.cwd = canonicalCwd
    invocation.shell = launcherPath
    invocation.env["PATH"] = prependShimDirToPath(shims.canonicalShimDir, invocation.env["PATH"])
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
