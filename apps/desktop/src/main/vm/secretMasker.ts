// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Selective `VirtioFS` Host Mount & `hideJson` Secret Masking for Cowork Micro-VMs (#14270).
 *
 * Ensures `.env*` (except `.env.example`/`.env.sample`/`.env.template`), `.npmrc`, `.netrc`,
 * `.pypirc`, SSH/AWS/GPG credentials, and private key files remain invisible inside the
 * autonomous Linux guest mount while preserving non-secret workspace edits.
 */
import fs from "node:fs"
import path from "node:path"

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

const walkRelativePaths = (
  rootDir: string,
  curRel = "",
  out: Array<string> = []
): ReadonlyArray<string> => {
  const absDir = curRel ? path.join(rootDir, curRel) : rootDir
  let entries: Array<fs.Dirent> = []
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") {
      continue
    }
    const rel = curRel ? `${curRel}/${entry.name}` : entry.name
    out.push(rel)
    if (entry.isDirectory()) {
      walkRelativePaths(rootDir, rel, out)
    }
  }
  return out
}

export const buildVirtioFsHideJsonManifest = (
  workspaceRoot: string,
  options?: {
    readonly mountTag?: string | undefined
    readonly extraPatterns?: ReadonlyArray<string> | undefined
  }
): VirtioFsHideJsonManifest => {
  const absRoot = path.resolve(workspaceRoot)
  const candidates = walkRelativePaths(absRoot)
  const hidden = candidates
    .filter((rel) => isMaskedWorkspaceSecretPath(rel, options?.extraPatterns))
    .sort()
  return {
    version: 1,
    mountTag: options?.mountTag ?? DEFAULT_VIRTIOFS_MOUNT_TAG,
    workspaceRoot: absRoot,
    hiddenRelativePaths: hidden
  }
}

const cloneOrCopyFile = (src: string, dst: string): void => {
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  const st = fs.statSync(src)
  try {
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_FICLONE)
  } catch {
    fs.copyFileSync(src, dst)
  }
  fs.chmodSync(dst, st.mode)
}

export interface MaskedVirtioFsMountView {
  readonly mountPath: string
  readonly hideJsonPath: string
  readonly manifest: VirtioFsHideJsonManifest
  readonly syncBackToWorkspace: () => ReadonlyArray<string>
  readonly getCumulativeSyncedPaths: () => ReadonlyArray<string>
}

const isPathWithinRoot = (rootReal: string, candidateReal: string): boolean => {
  const rel = path.relative(rootReal, candidateReal)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

const isSafeHostSyncTarget = (
  absWorkspace: string,
  absWorkspaceReal: string,
  relPath: string
): boolean => {
  const normalized = relPath.replace(/\\/g, "/")
  const segments = normalized.split("/").filter(Boolean)
  if (segments.length === 0) return false
  let cur = absWorkspace
  for (const seg of segments) {
    if (seg === "." || seg === "..") return false
    cur = path.join(cur, seg)
    try {
      const lst = fs.lstatSync(cur)
      if (lst.isSymbolicLink()) {
        return false
      }
      const realCur = fs.realpathSync(cur)
      if (!isPathWithinRoot(absWorkspaceReal, realCur)) {
        return false
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === "ENOENT") {
        break
      }
      return false
    }
  }
  return true
}

/**
 * Stages a selective `VirtioFS` directory share excluding all secret-masked files (`hideJson` pattern)
 * so the Linux micro-VM kernel never receives host credentials over `VirtioFS`.
 */
export const createMaskedVirtioFsMountView = (options: {
  readonly workspaceRoot: string
  readonly stagingRoot: string
  readonly mountTag?: string | undefined
  readonly extraPatterns?: ReadonlyArray<string> | undefined
}): MaskedVirtioFsMountView => {
  const absWorkspace = path.resolve(options.workspaceRoot)
  let absWorkspaceReal = absWorkspace
  try {
    absWorkspaceReal = fs.realpathSync(absWorkspace)
  } catch {
    absWorkspaceReal = absWorkspace
  }
  const absStaging = path.resolve(options.stagingRoot)
  const mountPath = path.join(absStaging, "workspace")
  fs.rmSync(mountPath, { recursive: true, force: true })
  fs.mkdirSync(mountPath, { recursive: true })

  const hiddenPaths: Array<string> = []

  const stageTree = (relDir: string): void => {
    const srcDir = relDir ? path.join(absWorkspace, relDir) : absWorkspace
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.name === ".git") {
        // Never leak `.git` (especially `.git/config` with embedded HTTPS credentials) into guest VMs
        const gitConfigPath = path.join(absWorkspace, relPath, "config")
        hiddenPaths.push(fs.existsSync(gitConfigPath) ? `${relPath}/config` : relPath)
        continue
      }
      if (isMaskedWorkspaceSecretPath(relPath, options.extraPatterns)) {
        hiddenPaths.push(relPath)
        continue
      }
      const srcPath = path.join(absWorkspace, relPath)
      const dstPath = path.join(mountPath, relPath)
      if (entry.isSymbolicLink()) {
        // Refuse symlinks pointing outside workspace or targeting masked secret paths
        try {
          const realTarget = fs.realpathSync(srcPath)
          const relFromWs = path.relative(absWorkspaceReal, realTarget).replace(/\\/g, "/")
          if (
            relFromWs.startsWith("..") ||
            path.isAbsolute(relFromWs) ||
            isMaskedWorkspaceSecretPath(relFromWs, options.extraPatterns)
          ) {
            hiddenPaths.push(relPath)
            continue
          }
          const linkTarget = fs.readlinkSync(srcPath)
          fs.mkdirSync(path.dirname(dstPath), { recursive: true })
          fs.symlinkSync(linkTarget, dstPath)
        } catch {
          hiddenPaths.push(relPath)
        }
        continue
      }
      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true })
        stageTree(relPath)
      } else if (entry.isFile()) {
        cloneOrCopyFile(srcPath, dstPath)
      }
    }
  }

  stageTree("")
  hiddenPaths.sort()

  const manifest: VirtioFsHideJsonManifest = {
    version: 1,
    mountTag: options.mountTag ?? DEFAULT_VIRTIOFS_MOUNT_TAG,
    workspaceRoot: absWorkspace,
    hiddenRelativePaths: hiddenPaths
  }
  const hideJsonPath = path.join(absStaging, "hide.json")
  fs.writeFileSync(hideJsonPath, JSON.stringify(manifest, null, 2), "utf8")

  const cumulativeSynced = new Set<string>()

  const syncBackToWorkspace = (): ReadonlyArray<string> => {
    const synced: Array<string> = []
    const walkMount = (relDir: string): void => {
      const curMountDir = relDir ? path.join(mountPath, relDir) : mountPath
      if (!fs.existsSync(curMountDir)) return
      for (const entry of fs.readdirSync(curMountDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || entry.name === ".git") {
          continue
        }
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
        if (isMaskedWorkspaceSecretPath(relPath, options.extraPatterns)) {
          // Never allow a guest write to overwrite or plant a masked credential file on the host
          continue
        }
        if (!isSafeHostSyncTarget(absWorkspace, absWorkspaceReal, relPath)) {
          // Refuse host symlink targets or any parent component traversing a symlink outside absWorkspace
          continue
        }
        const guestFile = path.join(mountPath, relPath)
        const hostFile = path.join(absWorkspace, relPath)
        if (entry.isDirectory()) {
          fs.mkdirSync(hostFile, { recursive: true })
          walkMount(relPath)
        } else if (entry.isFile()) {
          let changed = !fs.existsSync(hostFile)
          if (!changed) {
            const gBuf = fs.readFileSync(guestFile)
            const hBuf = fs.readFileSync(hostFile)
            changed = !gBuf.equals(hBuf)
          }
          if (changed) {
            cloneOrCopyFile(guestFile, hostFile)
            synced.push(relPath)
            cumulativeSynced.add(relPath)
          }
        }
      }
    }
    walkMount("")
    return synced.sort()
  }

  return {
    mountPath,
    hideJsonPath,
    manifest,
    syncBackToWorkspace,
    getCumulativeSyncedPaths: () => [...cumulativeSynced].sort()
  }
}
