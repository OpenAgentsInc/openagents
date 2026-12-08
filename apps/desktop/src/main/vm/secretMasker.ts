// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Selective `VirtioFS` Host Mount & `hideJson` Secret Masking for Cowork Micro-VMs (#14270).
 *
 * Ensures `.env*` (except `.env.example`/`.env.sample`/`.env.template`), `.npmrc`, `.netrc`,
 * `.pypirc`, SSH/AWS/GPG credentials, and private key files remain invisible inside the
 * autonomous Linux guest mount while preserving non-secret workspace edits.
 */
import { constants as fsConstants } from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import { Effect, FileSystem, ManagedRuntime, Path, PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"

const secretMaskerRuntime = ManagedRuntime.make(NodePersistenceLayer)

const toFsPlatformError = (
  method: string,
  pathOrDescriptor: string,
  cause: unknown
): PlatformError.PlatformError => {
  const code = (cause as { readonly code?: string } | null)?.code
  const tag: PlatformError.SystemErrorTag =
    code === "ENOENT"
      ? "NotFound"
      : code === "EACCES" || code === "EPERM"
        ? "PermissionDenied"
        : code === "EEXIST"
          ? "AlreadyExists"
          : "Unknown"
  return PlatformError.systemError({
    _tag: tag,
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })
}

export const DEFAULT_VIRTIOFS_MOUNT_TAG = "oa_workspace"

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
  ".git-credentials",
  ".vault-token",
  ".terraformrc",
  ".s3cfg",
  ".boto",
  "credentials.json",
  "service-account.json",
  "application_default_credentials.json",
  "id_rsa",
  "id_rsa.pub",
  "id_ed25519",
  "id_ed25519.pub",
  "id_ecdsa",
  "id_ecdsa.pub",
  "id_dsa",
  "id_dsa.pub"
])

const MASKED_DIRECTORY_SEGMENTS = new Set([
  ".aws",
  ".ssh",
  ".gnupg",
  ".gcloud",
  ".openagents"
])

const MASKED_RELATIVE_SUFFIXES: ReadonlyArray<string> = [
  ".kube/config",
  ".docker/config.json",
  ".git/config"
]

const MASKED_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".keystore",
  ".jks",
  ".tfstate",
  ".tfvars",
  ".ppk",
  ".kdbx"
])

const matchesSimpleGlob = (relPosix: string, baseLower: string, pattern: string): boolean => {
  const clean = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase()
  if (!clean) return false
  if (clean.endsWith("/**")) {
    const prefix = clean.slice(0, -3)
    return relPosix.toLowerCase() === prefix || relPosix.toLowerCase().startsWith(`${prefix}/`)
  }
  if (clean.startsWith("*.")) {
    return baseLower.endsWith(clean.slice(1))
  }
  if (clean.endsWith("*")) {
    const prefix = clean.slice(0, -1)
    return baseLower.startsWith(prefix) || relPosix.toLowerCase().startsWith(prefix)
  }
  return baseLower === clean || relPosix.toLowerCase() === clean
}

export const isMaskedWorkspaceSecretPath = (
  relOrAbsPath: string,
  extraPatterns?: ReadonlyArray<string> | undefined
): boolean => {
  const normalized = relOrAbsPath.replace(/\\/g, "/").replace(/^\.\//, "")
  const normalizedLower = normalized.toLowerCase()
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length === 0) return false

  for (const suffix of MASKED_RELATIVE_SUFFIXES) {
    if (normalizedLower === suffix || normalizedLower.endsWith(`/${suffix}`)) {
      return true
    }
  }

  for (const seg of segments.slice(0, -1)) {
    if (MASKED_DIRECTORY_SEGMENTS.has(seg.toLowerCase())) {
      return true
    }
  }

  const base = segments[segments.length - 1]!
  const baseLower = base.toLowerCase()
  if (MASKED_DIRECTORY_SEGMENTS.has(baseLower)) {
    return true
  }
  if (ALLOWED_ENV_TEMPLATES.has(baseLower)) {
    return false
  }
  if (baseLower === ".env" || baseLower.startsWith(".env.")) {
    return true
  }
  if (EXACT_MASKED_FILENAMES.has(baseLower)) {
    return true
  }
  const ext = path.posix.extname(baseLower)
  if (ext && MASKED_EXTENSIONS.has(ext)) {
    return true
  }
  if (
    baseLower.startsWith("id_rsa.") ||
    baseLower.startsWith("id_ed25519.") ||
    baseLower.startsWith("id_ecdsa.") ||
    baseLower.includes(".tfstate.")
  ) {
    return true
  }

  for (const pat of extraPatterns ?? []) {
    if (matchesSimpleGlob(normalized, baseLower, pat)) {
      return true
    }
  }
  return false
}

export interface VirtioFsHideJsonManifest {
  readonly version: 1
  readonly mountTag: string
  readonly workspaceRoot: string
  readonly hiddenRelativePaths: ReadonlyArray<string>
}

const walkRelativePathsEffect = (
  rootDir: string,
  curRel = "",
  out: Array<string> = []
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const absDir = curRel ? pathSvc.join(rootDir, curRel) : rootDir
    const names = yield* fsSvc.readDirectory(absDir).pipe(
      Effect.catch((err) => {
        recordNonFatalError("desktop/secret-masker", err, `read-dir:${absDir}`)
        return Effect.succeed<ReadonlyArray<string>>([])
      })
    )
    for (const name of names) {
      if (name === "node_modules" || name === ".git") {
        continue
      }
      const rel = curRel ? `${curRel}/${name}` : name
      out.push(rel)
      const entryPath = pathSvc.join(absDir, name)
      const isDir = yield* Effect.tryPromise({
        try: async () => (await fsp.lstat(entryPath)).isDirectory(),
        catch: (err) => toFsPlatformError("lstat", entryPath, err)
      }).pipe(Effect.catch(() => Effect.succeed(false)))
      if (isDir) {
        yield* walkRelativePathsEffect(rootDir, rel, out)
      }
    }
    return out
  })

export const buildVirtioFsHideJsonManifestEffect = (
  workspaceRoot: string,
  options?: {
    readonly mountTag?: string | undefined
    readonly extraPatterns?: ReadonlyArray<string> | undefined
  }
): Effect.Effect<VirtioFsHideJsonManifest, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const absRoot = pathSvc.resolve(workspaceRoot)
    const candidates = yield* walkRelativePathsEffect(absRoot)
    const hidden = candidates
      .filter((rel) => isMaskedWorkspaceSecretPath(rel, options?.extraPatterns))
      .sort()
    return {
      version: 1,
      mountTag: options?.mountTag ?? DEFAULT_VIRTIOFS_MOUNT_TAG,
      workspaceRoot: absRoot,
      hiddenRelativePaths: hidden
    }
  })

export const buildVirtioFsHideJsonManifest = (
  workspaceRoot: string,
  options?: {
    readonly mountTag?: string | undefined
    readonly extraPatterns?: ReadonlyArray<string> | undefined
  }
): Promise<VirtioFsHideJsonManifest> =>
  secretMaskerRuntime.runPromise(buildVirtioFsHideJsonManifestEffect(workspaceRoot, options))

const cloneOrCopyFileEffect = (
  src: string,
  dst: string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fsSvc.makeDirectory(pathSvc.dirname(dst), { recursive: true })
    const st = yield* Effect.tryPromise({
      try: () => fsp.stat(src),
      catch: (err) => toFsPlatformError("stat", src, err)
    })
    yield* Effect.tryPromise({
      try: () => fsp.copyFile(src, dst, fsConstants.COPYFILE_FICLONE),
      catch: (err) => toFsPlatformError("copyFile", dst, err)
    }).pipe(
      Effect.catch(() =>
        Effect.tryPromise({
          try: () => fsp.copyFile(src, dst),
          catch: (err) => toFsPlatformError("copyFile", dst, err)
        })
      )
    )
    yield* Effect.tryPromise({
      try: () => fsp.chmod(dst, st.mode),
      catch: (err) => toFsPlatformError("chmod", dst, err)
    })
  })

export interface MaskedVirtioFsMountView {
  readonly mountPath: string
  readonly hideJsonPath: string
  readonly manifest: VirtioFsHideJsonManifest
  readonly syncBackToWorkspace: () => Promise<ReadonlyArray<string>>
  readonly syncBackToWorkspaceEffect: () => Effect.Effect<
    ReadonlyArray<string>,
    PlatformError.PlatformError,
    FileSystem.FileSystem | Path.Path
  >
  readonly getCumulativeSyncedPaths: () => ReadonlyArray<string>
}

const isPathWithinRoot = (
  pathSvc: Path.Path,
  rootReal: string,
  candidateReal: string
): boolean => {
  const rel = pathSvc.relative(rootReal, candidateReal)
  return rel === "" || (!rel.startsWith("..") && !pathSvc.isAbsolute(rel))
}

const isSafeHostSyncTargetEffect = (
  absWorkspace: string,
  absWorkspaceReal: string,
  relPath: string
): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const normalized = relPath.replace(/\\/g, "/")
    const segments = normalized.split("/").filter(Boolean)
    if (segments.length === 0) return false
    let cur = absWorkspace
    for (const seg of segments) {
      if (seg === "." || seg === "..") return false
      cur = pathSvc.join(cur, seg)
      const probe = yield* Effect.tryPromise({
        try: async () => {
          const lst = await fsp.lstat(cur)
          return { exists: true as const, isSymlink: lst.isSymbolicLink() }
        },
        catch: (err) => toFsPlatformError("lstat", cur, err)
      }).pipe(
        Effect.catch((err) => {
          if (err.reason._tag === "NotFound") {
            return Effect.succeed({ exists: false as const, isSymlink: false })
          }
          return Effect.fail(err)
        }),
        Effect.option
      )
      if (probe._tag === "None") {
        return false
      }
      if (!probe.value.exists) {
        break
      }
      if (probe.value.isSymlink) {
        return false
      }
      const realCur = yield* fsSvc.realPath(cur).pipe(Effect.option)
      if (realCur._tag === "None") {
        return false
      }
      if (!isPathWithinRoot(pathSvc, absWorkspaceReal, realCur.value)) {
        return false
      }
    }
    return true
  })

/**
 * Stages a selective `VirtioFS` directory share excluding all secret-masked files (`hideJson` pattern)
 * so the Linux micro-VM kernel never receives host credentials over `VirtioFS`.
 */
export const createMaskedVirtioFsMountViewEffect = (options: {
  readonly workspaceRoot: string
  readonly stagingRoot: string
  readonly mountTag?: string | undefined
  readonly extraPatterns?: ReadonlyArray<string> | undefined
}): Effect.Effect<
  MaskedVirtioFsMountView,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const absWorkspace = pathSvc.resolve(options.workspaceRoot)
    const absWorkspaceReal = yield* fsSvc
      .realPath(absWorkspace)
      .pipe(Effect.catch(() => Effect.succeed(absWorkspace)))
    const absStaging = pathSvc.resolve(options.stagingRoot)
    const mountPath = pathSvc.join(absStaging, "workspace")
    yield* fsSvc.remove(mountPath, { recursive: true, force: true })
    yield* fsSvc.makeDirectory(mountPath, { recursive: true })

    const hiddenPaths: Array<string> = []

    const stageTreeEffect = (
      relDir: string
    ): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function*() {
        const srcDir = relDir ? pathSvc.join(absWorkspace, relDir) : absWorkspace
        const names = yield* fsSvc.readDirectory(srcDir)
        for (const name of names) {
          const relPath = relDir ? `${relDir}/${name}` : name
          if (name === ".git") {
            // Never leak `.git` (especially `.git/config` with embedded HTTPS credentials) into guest VMs
            const gitConfigPath = pathSvc.join(absWorkspace, relPath, "config")
            const hasGitConfig = yield* fsSvc.exists(gitConfigPath)
            hiddenPaths.push(hasGitConfig ? `${relPath}/config` : relPath)
            continue
          }
          if (isMaskedWorkspaceSecretPath(relPath, options.extraPatterns)) {
            hiddenPaths.push(relPath)
            continue
          }
          const srcPath = pathSvc.join(absWorkspace, relPath)
          const dstPath = pathSvc.join(mountPath, relPath)
          const lst = yield* Effect.tryPromise({
            try: () => fsp.lstat(srcPath),
            catch: (err) => toFsPlatformError("lstat", srcPath, err)
          })
          if (lst.isSymbolicLink()) {
            // Refuse symlinks pointing outside workspace or targeting masked secret paths
            const linkOk = yield* Effect.gen(function*() {
              const realTarget = yield* fsSvc.realPath(srcPath)
              const relFromWs = pathSvc.relative(absWorkspaceReal, realTarget).replace(/\\/g, "/")
              if (
                relFromWs.startsWith("..") ||
                pathSvc.isAbsolute(relFromWs) ||
                isMaskedWorkspaceSecretPath(relFromWs, options.extraPatterns)
              ) {
                return false
              }
              const linkTarget = yield* Effect.tryPromise({
                try: () => fsp.readlink(srcPath),
                catch: (err) => toFsPlatformError("readlink", srcPath, err)
              })
              yield* fsSvc.makeDirectory(pathSvc.dirname(dstPath), { recursive: true })
              yield* Effect.tryPromise({
                try: () => fsp.symlink(linkTarget, dstPath),
                catch: (err) => toFsPlatformError("symlink", dstPath, err)
              })
              return true
            }).pipe(Effect.catch(() => Effect.succeed(false)))
            if (!linkOk) {
              hiddenPaths.push(relPath)
            }
            continue
          }
          if (lst.isDirectory()) {
            yield* fsSvc.makeDirectory(dstPath, { recursive: true })
            yield* stageTreeEffect(relPath)
          } else if (lst.isFile()) {
            yield* cloneOrCopyFileEffect(srcPath, dstPath)
          }
        }
      })

    yield* stageTreeEffect("")
    hiddenPaths.sort()

    const manifest: VirtioFsHideJsonManifest = {
      version: 1,
      mountTag: options.mountTag ?? DEFAULT_VIRTIOFS_MOUNT_TAG,
      workspaceRoot: absWorkspace,
      hiddenRelativePaths: hiddenPaths
    }
    const hideJsonPath = pathSvc.join(absStaging, "hide.json")
    yield* fsSvc.writeFileString(hideJsonPath, JSON.stringify(manifest, null, 2))

    const cumulativeSynced = new Set<string>()

    const syncBackToWorkspaceEffect = (): Effect.Effect<
      ReadonlyArray<string>,
      PlatformError.PlatformError,
      FileSystem.FileSystem | Path.Path
    > =>
      Effect.gen(function*() {
        const synced: Array<string> = []
        const walkMountEffect = (
          relDir: string
        ): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
          Effect.gen(function*() {
            const curMountDir = relDir ? pathSvc.join(mountPath, relDir) : mountPath
            if (!(yield* fsSvc.exists(curMountDir))) return
            const names = yield* fsSvc.readDirectory(curMountDir)
            for (const name of names) {
              if (name === ".git") {
                continue
              }
              const relPath = relDir ? `${relDir}/${name}` : name
              const guestFile = pathSvc.join(mountPath, relPath)
              const lst = yield* Effect.tryPromise({
                try: () => fsp.lstat(guestFile),
                catch: (err) => toFsPlatformError("lstat", guestFile, err)
              })
              if (lst.isSymbolicLink()) {
                continue
              }
              if (isMaskedWorkspaceSecretPath(relPath, options.extraPatterns)) {
                // Never allow a guest write to overwrite or plant a masked credential file on the host
                continue
              }
              const safeTarget = yield* isSafeHostSyncTargetEffect(
                absWorkspace,
                absWorkspaceReal,
                relPath
              )
              if (!safeTarget) {
                // Refuse host symlink targets or any parent component traversing a symlink outside absWorkspace
                continue
              }
              const hostFile = pathSvc.join(absWorkspace, relPath)
              if (lst.isDirectory()) {
                yield* fsSvc.makeDirectory(hostFile, { recursive: true })
                yield* walkMountEffect(relPath)
              } else if (lst.isFile()) {
                let changed = !(yield* fsSvc.exists(hostFile))
                if (!changed) {
                  const gBuf = yield* fsSvc.readFile(guestFile)
                  const hBuf = yield* fsSvc.readFile(hostFile)
                  changed = !Buffer.from(gBuf).equals(Buffer.from(hBuf))
                }
                if (changed) {
                  yield* cloneOrCopyFileEffect(guestFile, hostFile)
                  synced.push(relPath)
                  cumulativeSynced.add(relPath)
                }
              }
            }
          })
        yield* walkMountEffect("")
        return synced.sort()
      })

    return {
      mountPath,
      hideJsonPath,
      manifest,
      syncBackToWorkspaceEffect,
      syncBackToWorkspace: () => secretMaskerRuntime.runPromise(syncBackToWorkspaceEffect()),
      getCumulativeSyncedPaths: () => [...cumulativeSynced].sort()
    }
  })

export const createMaskedVirtioFsMountView = (options: {
  readonly workspaceRoot: string
  readonly stagingRoot: string
  readonly mountTag?: string | undefined
  readonly extraPatterns?: ReadonlyArray<string> | undefined
}): Promise<MaskedVirtioFsMountView> =>
  secretMaskerRuntime.runPromise(createMaskedVirtioFsMountViewEffect(options))
