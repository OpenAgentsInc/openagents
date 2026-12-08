/**
 * In-memory per-session GitHub credential broker state, warm `/workspace-cache`
 * zero-copy git hydration, workspace pruning, connected desktop host discovery,
 * and `AGENTS.md` workspace manifest materialization for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import { isValidWorkspaceSessionId } from "@openagentsinc/shared/workspace-core.ts"
import {
  formatWorkspaceManifest,
  type ConnectedDesktopSummary,
  type HydratedRepoSummary,
  type WorkspaceManifestOptions
} from "@openagentsinc/shared/workspace-manifest.ts"
import {
  CACHE_REFRESH_TTL_MS,
  cacheRefreshedAt,
  canUseConvexForAccount,
  convexBridge,
  DESKTOP_HOSTS_CACHE_TTL_MS,
  desktopHostsCache,
  inflightCacheRefresh,
  inflightHydration,
  MAX_CONCURRENT_HYDRATIONS,
  MAX_IDLE_SESSION_DIRS,
  PORT,
  PRE_HYDRATE_MEMORY_PCT,
  REPO_CACHE_ROOT,
  resolveControlPlaneOrigin,
  runExec,
  sessionIsolation,
  TOKEN,
  workers,
  WORKSPACE_ROOT
} from "./bridge-state.ts"
import type {
  GitAuthPayload,
  InMemorySessionGitAuth,
  LiveSandboxWorker,
  RepoSpec
} from "./bridge-types.ts"
import type { ConvexDesktopHostSummary } from "./convex-client.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPath,
  chownSessionTree,
  type SessionIsolationContext
} from "./session-isolation.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export const parseGitAuth = (raw: unknown): GitAuthPayload | undefined => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const token = typeof rec["token"] === "string" ? rec["token"].trim() : ""
  if (token.length === 0) return undefined
  return {
    token,
    login:
      typeof rec["login"] === "string" && rec["login"].trim().length > 0
        ? rec["login"].trim()
        : "x-access-token",
    name:
      typeof rec["name"] === "string" && rec["name"].trim().length > 0
        ? rec["name"].trim()
        : "OpenAgents User",
    email:
      typeof rec["email"] === "string" && rec["email"].trim().length > 0
        ? rec["email"].trim()
        : "user@openagents.com"
  }
}

export const gitAuthPaths = (sessionId: string) => {
  const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  return {
    authFile: path.join("/tmp", `oa-git-auth-${safeId}.json`),
    ghDir: path.join("/tmp", `oa-gh-${safeId}`)
  }
}

// Keep per-session GitHub credentials strictly in bridge-server memory (NEVER on /tmp disk!)
// and serve them exclusively via loopback `POST /local/git-credential` authenticated by a
// random 24-byte per-session secret passed via process env.
const sessionGitAuthBySession = new Map<string, InMemorySessionGitAuth>()
const sessionGitAuthBySecret = new Map<string, InMemorySessionGitAuth>()

export const ensureSessionGitSecret = (sessionId: string): string => {
  const existing = sessionGitAuthBySession.get(sessionId)
  if (existing) return existing.secret
  const secret = randomBytes(24).toString("hex")
  const rec: InMemorySessionGitAuth = { sessionId, secret }
  sessionGitAuthBySession.set(sessionId, rec)
  sessionGitAuthBySecret.set(secret, rec)
  return secret
}

export const hasSessionGitAuth = (sessionId: string): boolean => {
  const rec = sessionGitAuthBySession.get(sessionId)
  return Boolean(rec?.auth && rec.auth.token.length > 0)
}

export const findGitAuthBySecret = (candidate: string): GitAuthPayload | null => {
  if (candidate.length === 0) return null
  const got = Buffer.from(candidate)
  for (const [secret, rec] of sessionGitAuthBySecret) {
    const exp = Buffer.from(secret)
    if (got.length === exp.length && timingSafeEqual(got, exp)) {
      return rec.auth ?? null
    }
  }
  return null
}

export const writeSessionGitAuth = (sessionId: string, auth: GitAuthPayload) => {
  ensureSessionGitSecret(sessionId)
  const rec = sessionGitAuthBySession.get(sessionId)!
  rec.auth = auth
}

export const clearSessionGitAuth = (sessionId: string) => {
  const rec = sessionGitAuthBySession.get(sessionId)
  if (rec) {
    sessionGitAuthBySecret.delete(rec.secret)
    sessionGitAuthBySession.delete(sessionId)
  }
  // Best-effort cleanup of any legacy /tmp files from prior bridge versions
  const { authFile, ghDir } = gitAuthPaths(sessionId)
  try {
    fs.rmSync(authFile, { force: true })
  } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
  try {
    fs.rmSync(ghDir, { recursive: true, force: true })
  } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
}

export const sessionGitEnv = (sessionId: string, auth?: GitAuthPayload): NodeJS.ProcessEnv => {
  if (auth) {
    writeSessionGitAuth(sessionId, auth)
  }
  const gitSecret = ensureSessionGitSecret(sessionId)
  const loopbackBaseUrl = `http://127.0.0.1:${PORT}`
  const iso = sessionIsolation.getSession(sessionId)
  return buildSanitizedChildEnv(process.env, {
    ...(iso ? buildSessionIsolationEnv(iso) : {}),
    GIT_TERMINAL_PROMPT: "0",
    SSH_CONNECTION: "1",
    OA_GIT_CREDENTIAL_URL: `${loopbackBaseUrl}/local/git-credential`,
    OA_GIT_CREDENTIAL_SECRET: gitSecret,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "/usr/local/bin/git-credential-oa",
    ...(auth
      ? {
          GIT_AUTHOR_NAME: auth.name,
          GIT_AUTHOR_EMAIL: auth.email,
          GIT_COMMITTER_NAME: auth.name,
          GIT_COMMITTER_EMAIL: auth.email
        }
      : {})
  })
}

export const isSafeSlug = (slug: string): boolean => {
  if (slug.length < 3 || slug.length > 128) return false
  const parts = slug.split("/")
  if (parts.length !== 2) return false
  const [owner, name] = parts as [string, string]
  if (!owner || !name || owner.startsWith(".") || name.startsWith(".")) return false
  return /^[a-zA-Z0-9._-]+$/.test(owner) && /^[a-zA-Z0-9._-]+$/.test(name)
}

export const isSafeRef = (ref: string): boolean => {
  if (ref.length === 0) return true
  if (
    ref.length > 128 ||
    ref.startsWith("-") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.includes("..")
  ) {
    return false
  }
  return /^[a-zA-Z0-9._/-]+$/.test(ref)
}

export const safeDirName = (slug: string, explicit?: string): string => {
  const candidate = (explicit ?? "").trim()
  if (candidate.length > 0 && /^[a-zA-Z0-9._-]{1,64}$/.test(candidate) && !candidate.startsWith(".")) {
    return candidate
  }
  const tail = slug.slice(slug.indexOf("/") + 1).replace(/[^a-zA-Z0-9._-]/g, "_")
  return tail.length > 0 && !tail.startsWith(".") ? tail : "repo"
}

export const parseDefaultRepos = (): ReadonlyArray<RepoSpec> => {
  const raw = process.env["OA_DEFAULT_REPOS"] ?? ""
  const out: Array<RepoSpec> = []
  for (const piece of raw.split(",")) {
    const trimmed = piece.trim()
    if (!trimmed) continue
    const at = trimmed.indexOf("@")
    const slug = at > 0 ? trimmed.slice(0, at).trim() : trimmed
    const ref = at > 0 ? trimmed.slice(at + 1).trim() : "main"
    if (isSafeSlug(slug) && isSafeRef(ref)) {
      out.push({ slug, ref: ref || "main", dir: safeDirName(slug) })
    }
  }
  return out
}

export const DEFAULT_REPOS: ReadonlyArray<RepoSpec> = parseDefaultRepos()

export const parseRequestedRepos = (raw: unknown): ReadonlyArray<RepoSpec> | undefined => {
  if (!Array.isArray(raw)) return undefined
  const out: Array<RepoSpec> = []
  const seen = new Set<string>()
  for (const item of raw.slice(0, 8)) {
    if (typeof item === "string") {
      const at = item.indexOf("@")
      const slug = (at > 0 ? item.slice(0, at) : item).trim()
      const ref = (at > 0 ? item.slice(at + 1) : "main").trim()
      if (isSafeSlug(slug) && isSafeRef(ref)) {
        const dir = safeDirName(slug)
        if (!seen.has(dir)) {
          seen.add(dir)
          out.push({ slug, ref: ref || "main", dir })
        }
      }
    } else if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>
      const slug = typeof rec["slug"] === "string" ? rec["slug"].trim() : ""
      const ref = typeof rec["ref"] === "string" ? rec["ref"].trim() : "main"
      const explicitDir = typeof rec["dir"] === "string" ? rec["dir"].trim() : undefined
      if (isSafeSlug(slug) && isSafeRef(ref)) {
        const dir = safeDirName(slug, explicitDir)
        if (!seen.has(dir)) {
          seen.add(dir)
          out.push({ slug, ref: ref || "main", dir })
        }
      }
    }
  }
  return out
}

let cachedRepoIndex: Map<string, string> | null = null

export const scanCachedRepos = async (): Promise<Map<string, string>> => {
  if (cachedRepoIndex) return cachedRepoIndex
  const map = new Map<string, string>()
  try {
    if (fs.existsSync(REPO_CACHE_ROOT)) {
      const entries = fs.readdirSync(REPO_CACHE_ROOT, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const full = path.join(REPO_CACHE_ROOT, entry.name)
        if (!fs.existsSync(path.join(full, ".git"))) continue
        const res = await runExec("git", ["-C", full, "remote", "get-url", "origin"], {
          timeoutMs: 5_000
        })
        if (res.ok) {
          const url = res.stdout.trim()
          const m = /github\.com[:/]([a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+?)(?:\.git)?$/i.exec(url)
          if (m && m[1]) {
            map.set(m[1].toLowerCase(), full)
          }
        }
      }
    }
  } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
  cachedRepoIndex = map
  return map
}

let activeHydrationSlots = 0
const hydrationWaitQueue: Array<() => void> = []

export const acquireHydrationSlot = async (onWait?: () => void): Promise<() => void> => {
  if (activeHydrationSlots >= MAX_CONCURRENT_HYDRATIONS) {
    onWait?.()
    await new Promise<void>((resolve) => {
      hydrationWaitQueue.push(resolve)
    })
  }
  activeHydrationSlots += 1
  let released = false
  return () => {
    if (released) return
    released = true
    activeHydrationSlots = Math.max(0, activeHydrationSlots - 1)
    const next = hydrationWaitQueue.shift()
    if (next) next()
  }
}

export const pruneOldWorkspaces = (keepSessionId: string) => {
  try {
    const keepSafe = keepSessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
    const entries = fs
      .readdirSync(WORKSPACE_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== keepSafe && !e.name.startsWith(".oa-trash-"))
      .map((e) => {
        const full = path.join(WORKSPACE_ROOT, e.name)
        const stat = fs.statSync(full)
        return { name: e.name, full, mtimeMs: stat.mtimeMs }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)

    const activeDirs = new Set(Array.from(workers.values()).map((w) => w.cwd))
    let kept = 1 // include keepSessionId
    for (const entry of entries) {
      if (activeDirs.has(entry.full)) {
        kept += 1
        continue
      }
      if (kept >= MAX_IDLE_SESSION_DIRS) {
        sessionIsolation.reapSession(entry.name, { removeWorkspace: false })
        // Rename out of the way in <1ms and delete asynchronously so Turn 1 never stalls
        // synchronously removing 27k+ files from old session workspaces.
        const trashPath = path.join(
          WORKSPACE_ROOT,
          `.oa-trash-${Date.now()}-${randomBytes(4).toString("hex")}`
        )
        try {
          fs.renameSync(entry.full, trashPath)
          void fs.promises.rm(trashPath, { recursive: true, force: true }).catch((err) => { recordNonFatalError("bridge-git-hydration", err) })
        } catch {
          void fs.promises.rm(entry.full, { recursive: true, force: true }).catch((err) => { recordNonFatalError("bridge-git-hydration", err) })
        }
      } else {
        kept += 1
      }
    }
  } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
}

export const resolveSessionCwd = (
  sessionId: string,
  requested?: string,
  accountId?: string
): string => {
  const rawSafe = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_")
  const safeId = isValidWorkspaceSessionId(rawSafe) ? rawSafe : "default"
  let sessionRoot = path.resolve(WORKSPACE_ROOT, safeId)
  if (sessionRoot === WORKSPACE_ROOT || !sessionRoot.startsWith(`${WORKSPACE_ROOT}${path.sep}`)) {
    sessionRoot = path.join(WORKSPACE_ROOT, "default")
  }
  let target = sessionRoot
  // Strictly confine any requested cwd to subdirectories INSIDE this session's own root
  // (never allow pointing at a sibling session directory under WORKSPACE_ROOT).
  if (requested && requested.trim().length > 0) {
    const trimmed = requested.trim()
    const resolved = trimmed.startsWith("/")
      ? path.resolve(trimmed)
      : path.resolve(sessionRoot, trimmed)
    if (resolved === sessionRoot || resolved.startsWith(`${sessionRoot}${path.sep}`)) {
      target = resolved
    }
  }
  if (!fs.existsSync(sessionRoot)) {
    pruneOldWorkspaces(safeId)
  }
  const iso = sessionIsolation.ensureSession(safeId, {
    cwd: sessionRoot,
    ...(accountId && accountId.trim().length > 0 ? { accountId: accountId.trim() } : {})
  })
  if (target !== sessionRoot && !fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true, mode: 0o700 })
    chownSessionTree(iso, target)
  }
  return target
}

export const configureRepoIdentity = async (
  targetDir: string,
  auth: GitAuthPayload | undefined,
  env: NodeJS.ProcessEnv,
  iso?: SessionIsolationContext
) => {
  if (!auth) return
  await runExec("git", ["-C", targetDir, "config", "user.name", auth.name], {
    timeoutMs: 5_000,
    env,
    uid: iso?.uid,
    gid: iso?.gid
  })
  await runExec("git", ["-C", targetDir, "config", "user.email", auth.email], {
    timeoutMs: 5_000,
    env,
    uid: iso?.uid,
    gid: iso?.gid
  })
}

export const willSeedCachedCoaxBin = (cachedDir: string | undefined, targetDir: string): boolean => {
  if (!cachedDir) return false
  const srcBin = path.join(cachedDir, "coax", "bin")
  const dstCoax = path.join(targetDir, "coax")
  const dstBin = path.join(dstCoax, "bin")
  return (
    fs.existsSync(path.join(srcBin, "coax")) &&
    fs.existsSync(dstCoax) &&
    !fs.existsSync(path.join(dstBin, "coax"))
  )
}

export const seedCachedCoaxBin = (
  cachedDir: string | undefined,
  targetDir: string,
  iso?: SessionIsolationContext
): boolean => {
  if (!willSeedCachedCoaxBin(cachedDir, targetDir)) return false
  const srcBin = path.join(cachedDir!, "coax", "bin")
  const dstBin = path.join(targetDir, "coax", "bin")
  try {
    // Symlink individual entries inside a real coax/bin directory so executing
    // ./coax/bin/coax reads directly from the read-only image lowerdir (0 bytes
    // of tmpfs RAM copy-up) while allowing atomic rebuilds inside targetDir.
    fs.mkdirSync(dstBin, { recursive: true })
    for (const entry of fs.readdirSync(srcBin, { withFileTypes: true })) {
      const srcPath = path.join(srcBin, entry.name)
      const dstPath = path.join(dstBin, entry.name)
      if (fs.existsSync(dstPath)) continue
      try {
        fs.symlinkSync(srcPath, dstPath)
      } catch {
        fs.cpSync(srcPath, dstPath, { recursive: true })
      }
    }
    chownSessionTree(iso, dstBin)
    return true
  } catch {
    // non-fatal; agent can still run ./coax/build.sh with installed C/C++ toolchain
    return false
  }
}

/**
 * Whether refreshing a warm cached repo from GitHub should block hydration
 * synchronously before starting the turn.
 *
 * Never block on `main` (or any branch already present in the warm cache):
 * hydrate immediately from the local cache and let `refreshCachedRepo` sync
 * latest commits in the background. Only block synchronously when the caller
 * explicitly requested a non-default branch that does not exist locally yet.
 */
export const shouldSyncCachedRepoSynchronously = (
  cachedDir: string,
  targetRef: string
): boolean => {
  const ref = targetRef.trim()
  if (ref.length === 0 || ref === "main") return false
  const localHead = path.join(cachedDir, ".git", "refs", "heads", ref)
  return !fs.existsSync(localHead)
}

export const refreshCachedRepo = async (
  cachedDir: string,
  slug: string,
  targetRef: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> => {
  const key = `${slug.toLowerCase()}@${targetRef}`
  const last = cacheRefreshedAt.get(key) ?? 0
  if (Date.now() - last < CACHE_REFRESH_TTL_MS) {
    return true
  }
  const existing = inflightCacheRefresh.get(key)
  if (existing) {
    await existing
    return true
  }
  const work = (async () => {
    try {
      const remoteRes = await runExec("git", ["-C", cachedDir, "remote", "get-url", "origin"], {
        timeoutMs: 5_000,
        env
      })
      const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ""
      if (!/^https:\/\/github\.com\//i.test(remoteUrl)) {
        cacheRefreshedAt.set(key, Date.now())
        return
      }
      const fetched = await runExec(
        "git",
        ["-C", cachedDir, "fetch", "--depth=1", "--quiet", "origin", targetRef],
        { timeoutMs: 25_000, env }
      )
      if (fetched.ok) {
        await runExec(
          "git",
          ["-C", cachedDir, "update-ref", `refs/heads/${targetRef}`, "FETCH_HEAD"],
          { timeoutMs: 5_000, env }
        )
        cacheRefreshedAt.set(key, Date.now())
      }
    } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
  })()
  inflightCacheRefresh.set(key, work)
  try {
    await work
    return true
  } finally {
    if (inflightCacheRefresh.get(key) === work) {
      inflightCacheRefresh.delete(key)
    }
  }
}

export const hydrateFromCachedRepoZeroCopy = async (
  cachedDir: string,
  targetDir: string,
  targetRef: string,
  remoteUrl: string,
  env: NodeJS.ProcessEnv,
  iso?: SessionIsolationContext
): Promise<boolean> => {
  const objectsDir = path.resolve(cachedDir, ".git", "objects")
  if (!fs.existsSync(objectsDir)) return false

  let branch = targetRef || "main"
  let shaRes = await runExec(
    "git",
    ["-C", cachedDir, "rev-parse", "--verify", `refs/heads/${branch}`],
    { timeoutMs: 5_000, env }
  )
  if (!shaRes.ok) {
    shaRes = await runExec(
      "git",
      ["-C", cachedDir, "rev-parse", "--verify", `refs/remotes/origin/${branch}`],
      { timeoutMs: 5_000, env }
    )
  }
  if (!shaRes.ok) {
    const headBranch = await runExec("git", ["-C", cachedDir, "symbolic-ref", "--short", "HEAD"], {
      timeoutMs: 5_000,
      env
    })
    if (headBranch.ok && headBranch.stdout.trim().length > 0) {
      branch = headBranch.stdout.trim()
    }
    shaRes = await runExec("git", ["-C", cachedDir, "rev-parse", "--verify", "HEAD"], {
      timeoutMs: 5_000,
      env
    })
  }
  const sha = shaRes.ok ? shaRes.stdout.trim() : ""
  if (!/^[0-9a-f]{40}$/i.test(sha)) return false

  const sessionExec = { env, uid: iso?.uid, gid: iso?.gid }
  try {
    fs.mkdirSync(targetDir, { recursive: true })
    chownSessionPath(iso, targetDir)
    const initRes = await runExec("git", ["init", "-q", "-b", branch, targetDir], {
      timeoutMs: 10_000,
      ...sessionExec
    })
    if (!initRes.ok) throw new Error("git init failed")

    const infoDir = path.join(targetDir, ".git", "objects", "info")
    fs.mkdirSync(infoDir, { recursive: true })
    const altPath = path.join(infoDir, "alternates")
    fs.writeFileSync(altPath, `${objectsDir}\n`, "utf8")
    chownSessionPath(iso, infoDir)
    chownSessionPath(iso, altPath)

    const cachedShallow = path.join(cachedDir, ".git", "shallow")
    if (fs.existsSync(cachedShallow)) {
      const targetShallow = path.join(targetDir, ".git", "shallow")
      fs.copyFileSync(cachedShallow, targetShallow)
      chownSessionPath(iso, targetShallow)
    }

    const r1 = await runExec("git", ["-C", targetDir, "remote", "add", "origin", remoteUrl], {
      timeoutMs: 5_000,
      ...sessionExec
    })
    const r2 = await runExec("git", ["-C", targetDir, "config", `branch.${branch}.remote`, "origin"], {
      timeoutMs: 5_000,
      ...sessionExec
    })
    const r3 = await runExec(
      "git",
      ["-C", targetDir, "config", `branch.${branch}.merge`, `refs/heads/${branch}`],
      { timeoutMs: 5_000, ...sessionExec }
    )
    const [r4, r5] = await Promise.all([
      runExec("git", ["-C", targetDir, "update-ref", `refs/heads/${branch}`, sha], {
        timeoutMs: 5_000,
        ...sessionExec
      }),
      runExec("git", ["-C", targetDir, "update-ref", `refs/remotes/origin/${branch}`, sha], {
        timeoutMs: 5_000,
        ...sessionExec
      })
    ])
    if (!r1.ok || !r2.ok || !r3.ok || !r4.ok || !r5.ok) {
      throw new Error("git ref/remote setup failed")
    }

    const checkoutRes = await runExec("git", ["-C", targetDir, "checkout", "-q", "-f", branch], {
      timeoutMs: 30_000,
      ...sessionExec
    })
    if (!checkoutRes.ok) throw new Error(`git checkout failed: ${checkoutRes.stderr}`)
    return true
  } catch {
    try {
      fs.rmSync(targetDir, { recursive: true, force: true })
    } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
    return false
  }
}

export const hydrateSingleRepo = async (
  sessionId: string,
  sessionCwd: string,
  repo: RepoSpec,
  cacheMap: Map<string, string>,
  auth?: GitAuthPayload,
  onStage?: (stage: "cloning" | "syncing" | "seeding") => void
): Promise<boolean> => {
  const iso = sessionIsolation.getSession(sessionId)
  const targetDir = path.join(sessionCwd, repo.dir)
  const env = sessionGitEnv(sessionId, auth)
  const sessionExec = { env, uid: iso?.uid, gid: iso?.gid }
  const cachedDir = cacheMap.get(repo.slug.toLowerCase())
  if (fs.existsSync(path.join(targetDir, ".git"))) {
    await configureRepoIdentity(targetDir, auth, env, iso)
    if (willSeedCachedCoaxBin(cachedDir, targetDir)) {
      onStage?.("seeding")
      seedCachedCoaxBin(cachedDir, targetDir, iso)
    }
    return true
  }
  const remoteUrl = `https://github.com/${repo.slug}.git`

  if (cachedDir && fs.existsSync(path.join(cachedDir, ".git"))) {
    const targetRef = repo.ref || "main"
    // Never block a turn waiting on `git fetch` when the warm cache already has
    // the repo/branch on disk: refresh in the background and hydrate immediately.
    // Only block synchronously for an explicit non-default ref missing from cache.
    if (auth || targetRef !== "main") {
      if (shouldSyncCachedRepoSynchronously(cachedDir, targetRef)) {
        onStage?.("syncing")
        await refreshCachedRepo(cachedDir, repo.slug, targetRef, env)
      } else {
        void refreshCachedRepo(cachedDir, repo.slug, targetRef, env).catch((err) => { recordNonFatalError("bridge-git-hydration", err) })
      }
    }
    onStage?.("cloning")
    let hydrated = await hydrateFromCachedRepoZeroCopy(
      cachedDir,
      targetDir,
      targetRef,
      remoteUrl,
      env,
      iso
    )
    if (!hydrated) {
      const cloneArgs = ["clone", "--local", "--shared", "--quiet"]
      if (targetRef.length > 0) {
        cloneArgs.push("--branch", targetRef)
      }
      cloneArgs.push(cachedDir, targetDir)
      let cloned = await runExec("git", cloneArgs, { timeoutMs: 30_000, ...sessionExec })
      if (!cloned.ok && targetRef.length > 0) {
        cloned = await runExec(
          "git",
          ["clone", "--local", "--shared", "--quiet", cachedDir, targetDir],
          { timeoutMs: 30_000, ...sessionExec }
        )
      }
      if (cloned.ok) {
        await runExec("git", ["-C", targetDir, "remote", "set-url", "origin", remoteUrl], {
          timeoutMs: 5_000,
          ...sessionExec
        })
        hydrated = true
      }
    }
    if (hydrated) {
      await configureRepoIdentity(targetDir, auth, env, iso)
      if (willSeedCachedCoaxBin(cachedDir, targetDir)) {
        onStage?.("seeding")
        seedCachedCoaxBin(cachedDir, targetDir, iso)
      }
      return true
    }
  }

  // On-demand shallow clone from GitHub for any user-specified repository not in warm cache.
  onStage?.("syncing")
  const args = ["clone", "--depth=1", "--single-branch", "--quiet"]
  if (repo.ref && repo.ref.length > 0) {
    args.push("--branch", repo.ref)
  }
  args.push(remoteUrl, targetDir)
  const res = await runExec("git", args, { timeoutMs: 60_000, ...sessionExec })
  if (res.ok) {
    await configureRepoIdentity(targetDir, auth, env, iso)
    return true
  }

  // Fallback without --branch in case default branch is not `main` (e.g. `master`).
  if (repo.ref === "main") {
    const retry = await runExec(
      "git",
      ["clone", "--depth=1", "--single-branch", "--quiet", remoteUrl, targetDir],
      { timeoutMs: 60_000, ...sessionExec }
    )
    if (retry.ok) {
      await configureRepoIdentity(targetDir, auth, env, iso)
    }
    return retry.ok
  }
  return false
}

export const resolveDesktopHostInSummaries = (
  summaries: ReadonlyArray<ConvexDesktopHostSummary>,
  selectorRaw?: string
):
  | { readonly ok: true; readonly summary: ConvexDesktopHostSummary }
  | { readonly ok: false; readonly code: string; readonly error: string } => {
  const selector = (selectorRaw ?? "").trim()
  if (selector.length === 0) {
    const preferred = summaries.find(
      (s) =>
        s.online &&
        s.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, summary: preferred }
    const anyOnline = summaries.find((s) => s.online)
    if (anyOnline) return { ok: true, summary: anyOnline }
    return { ok: false, code: "offline", error: "No online desktop hosts available for this account." }
  }
  const lower = selector.toLowerCase()
  const exactId = summaries.find((s) => s.host.hostId === selector)
  if (exactId) return { ok: true, summary: exactId }
  const exactName = summaries.filter(
    (s) => s.host.label.toLowerCase() === lower || s.host.hostname.toLowerCase() === lower
  )
  if (exactName.length === 1) return { ok: true, summary: exactName[0]! }
  const prefix = summaries.filter((s) => s.host.hostId.toLowerCase().startsWith(lower))
  if (prefix.length === 1) return { ok: true, summary: prefix[0]! }
  const sub = summaries.filter(
    (s) =>
      s.host.label.toLowerCase().includes(lower) || s.host.hostname.toLowerCase().includes(lower)
  )
  if (sub.length === 1) return { ok: true, summary: sub[0]! }
  if (exactName.length > 1 || prefix.length > 1 || sub.length > 1) {
    return { ok: false, code: "malformed", error: `Ambiguous desktop host selector "${selector}".` }
  }
  return { ok: false, code: "not_found", error: `Desktop host "${selector}" not found.` }
}

export const mapConvexDesktopSummaryToCliHost = (s: ConvexDesktopHostSummary) => ({
  id: s.host.hostId,
  label: s.host.label,
  hostname: s.host.hostname,
  platform: s.host.platform,
  arch: s.host.arch,
  generation: s.host.generation,
  epoch: s.host.epoch,
  online: s.online,
  lastSeenMs: s.host.lastSeenMs,
  workspaceRoots: s.host.workspaceRoots,
  capabilities: s.host.capabilities,
  activeGrants: s.activeGrants.map((g) => ({
    id: g.grantId,
    hostId: g.hostId,
    epoch: g.epoch,
    rights: g.rights,
    workspaceRoots: g.workspaceRoots,
    issuedAtMs: g.issuedMs,
    expiresAtMs: g.expiresMs
  }))
})

export const fetchLiveDesktopHosts = async (
  live: LiveSandboxWorker,
  opts?: { readonly bypassCache?: boolean | undefined }
): Promise<ReadonlyArray<ConnectedDesktopSummary>> => {
  if (!live.accountId) return []
  if (!opts?.bypassCache) {
    const cached = desktopHostsCache.get(live.accountId)
    if (cached && Date.now() - cached.fetchedAtMs < DESKTOP_HOSTS_CACHE_TTL_MS) {
      return cached.hosts
    }
  }
  const cacheAndReturn = (hosts: ReadonlyArray<ConnectedDesktopSummary>) => {
    desktopHostsCache.set(live.accountId, { hosts, fetchedAtMs: Date.now() })
    return hosts
  }
  if (canUseConvexForAccount(live.accountId) && convexBridge) {
    try {
      const summaries = await convexBridge.listDesktopHosts(live.accountId)
      return cacheAndReturn(
        summaries.map((s) => ({
          id: s.host.hostId,
          label: s.host.label,
          hostname: s.host.hostname,
          platform: s.host.platform,
          arch: s.host.arch,
          online: s.online,
          workspaceRoots: s.host.workspaceRoots,
          capabilities: s.host.capabilities
        }))
      )
    } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
  }
  const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
  if (!cpOrigin) return []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1500)
  try {
    const res = await fetch(
      `${cpOrigin}/api/internal/desktop/hosts?accountId=${encodeURIComponent(live.accountId)}`,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          ...(TOKEN ? { "x-oa-sandbox-token": TOKEN } : {})
        },
        signal: controller.signal
      }
    )
    if (!res.ok) return []
    const parsed = (await res.json()) as { hosts?: ReadonlyArray<Record<string, unknown>> }
    const rawHosts = Array.isArray(parsed.hosts) ? parsed.hosts : []
    return cacheAndReturn(
      rawHosts.map((h) => ({
        id: typeof h["id"] === "string" ? h["id"] : "",
        label: typeof h["label"] === "string" ? h["label"] : "",
        hostname: typeof h["hostname"] === "string" ? h["hostname"] : "",
        platform: typeof h["platform"] === "string" ? h["platform"] : "",
        arch: typeof h["arch"] === "string" ? h["arch"] : "",
        online: Boolean(h["online"]),
        workspaceRoots: Array.isArray(h["workspaceRoots"])
          ? h["workspaceRoots"].filter((r): r is string => typeof r === "string")
          : [],
        capabilities: Array.isArray(h["capabilities"])
          ? h["capabilities"].filter((c): c is string => typeof c === "string")
          : undefined
      }))
    )
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

export const writeWorkspaceManifest = async (
  sessionCwd: string,
  repos: ReadonlyArray<RepoSpec>,
  env: NodeJS.ProcessEnv,
  desktopHosts?: ReadonlyArray<ConnectedDesktopSummary>,
  manifestOpts?: WorkspaceManifestOptions,
  iso?: SessionIsolationContext
) => {
  const summaries: Array<HydratedRepoSummary> = []
  for (const repo of repos) {
    const dirPath = path.join(sessionCwd, repo.dir)
    if (!fs.existsSync(path.join(dirPath, ".git"))) continue
    const [branchRes, headRes] = await Promise.all([
      runExec("git", ["-C", dirPath, "rev-parse", "--abbrev-ref", "HEAD"], {
        timeoutMs: 5_000,
        env,
        uid: iso?.uid,
        gid: iso?.gid
      }),
      runExec("git", ["-C", dirPath, "log", "-1", "--format=%h %s"], {
        timeoutMs: 5_000,
        env,
        uid: iso?.uid,
        gid: iso?.gid
      })
    ])
    summaries.push({
      dir: repo.dir,
      slug: repo.slug,
      branch: branchRes.ok ? branchRes.stdout.trim() : repo.ref || "main",
      head: headRes.ok ? headRes.stdout.trim().slice(0, 100) : ""
    })
  }
  const manifestPath = path.join(sessionCwd, "AGENTS.md")
  const content = formatWorkspaceManifest(sessionCwd, summaries, desktopHosts, manifestOpts)
  if (content.length > 0) {
    try {
      fs.writeFileSync(manifestPath, content, { encoding: "utf8", mode: 0o600 })
      chownSessionPath(iso, manifestPath, 0o600)
    } catch (err) { recordNonFatalError("bridge-git-hydration", err) }
  }
}

let preHydrateMemoryReclaimFn:
  | ((keepSessionId: string, targetPct: number) => Promise<void>)
  | null = null

export const setPreHydrateMemoryReclaimer = (
  fn: (keepSessionId: string, targetPct: number) => Promise<void>
) => {
  preHydrateMemoryReclaimFn = fn
}

export const prepareSessionRepos = async (
  live: LiveSandboxWorker,
  repos: ReadonlyArray<RepoSpec>,
  setupCommand?: string,
  gitAuth?: GitAuthPayload,
  opts?: {
    readonly skipManifest?: boolean | undefined
    readonly onPhase?: ((phase: string, label: string, detail?: string) => void) | undefined
  }
): Promise<ReadonlyArray<string>> => {
  const existing = inflightHydration.get(live.sessionId)
  if (existing) {
    await existing
  }
  if (gitAuth) {
    writeSessionGitAuth(live.sessionId, gitAuth)
  }
  const iso = sessionIsolation.getSession(live.sessionId)
  const missing = repos.filter(
    (r) => !live.hydratedDirs.has(r.dir) && !fs.existsSync(path.join(live.cwd, r.dir, ".git"))
  )
  const shouldRunSetup =
    typeof setupCommand === "string" && setupCommand.trim().length > 0 && !live.setupRan

  const env = sessionGitEnv(live.sessionId, gitAuth)
  const nextAuthSig = gitAuth ? `${gitAuth.login}\0${gitAuth.name}\0${gitAuth.email}` : ""

  // Refresh git author identity on already-hydrated repos only when identity changed.
  if (gitAuth && missing.length === 0 && nextAuthSig !== live.gitAuthSig) {
    await Promise.all(
      repos
        .filter((r) => fs.existsSync(path.join(live.cwd, r.dir, ".git")))
        .map((r) => configureRepoIdentity(path.join(live.cwd, r.dir), gitAuth, env, iso))
    )
    live.gitAuthSig = nextAuthSig
  }

  if (missing.length === 0 && !shouldRunSetup) {
    if (!opts?.skipManifest && repos.length > 0 && !fs.existsSync(path.join(live.cwd, "AGENTS.md"))) {
      await writeWorkspaceManifest(live.cwd, repos, env, undefined, undefined, iso)
    }
    return repos.map((r) => r.dir).filter((d) => fs.existsSync(path.join(live.cwd, d, ".git")))
  }

  const work = (async () => {
    const releaseSlot = await acquireHydrationSlot(() => {
      opts?.onPhase?.(
        "queued_workspace",
        "Waiting for workspace slot…",
        missing.map((r) => r.dir).join(", ")
      )
    })
    try {
      await preHydrateMemoryReclaimFn?.(live.sessionId, PRE_HYDRATE_MEMORY_PCT)
      const cacheMap = await scanCachedRepos()
      const cloningDirs = new Set<string>()
      const syncingDirs = new Set<string>()
      const seedingDirs = new Set<string>()
      const publishRepoPhase = () => {
        if (cloningDirs.size > 0 && syncingDirs.size > 0) {
          opts?.onPhase?.(
            "hydrating_repos",
            "Preparing repositories…",
            `cloning ${Array.from(cloningDirs).join(", ")} · syncing ${Array.from(syncingDirs).join(", ")}`
          )
        } else if (syncingDirs.size > 0) {
          opts?.onPhase?.(
            "syncing_repos",
            "Syncing latest commits from GitHub…",
            Array.from(syncingDirs).join(", ")
          )
        } else if (cloningDirs.size > 0) {
          opts?.onPhase?.(
            "cloning_repos",
            "Cloning repositories…",
            Array.from(cloningDirs).join(", ")
          )
        } else if (seedingDirs.size > 0) {
          opts?.onPhase?.(
            "seeding_toolchain",
            "Preparing Coax toolchain…",
            Array.from(seedingDirs).join(", ")
          )
        }
      }
      await Promise.all(
        missing.map(async (repo) => {
          try {
            const ok = await hydrateSingleRepo(
              live.sessionId,
              live.cwd,
              repo,
              cacheMap,
              gitAuth,
              (stage) => {
                cloningDirs.delete(repo.dir)
                syncingDirs.delete(repo.dir)
                seedingDirs.delete(repo.dir)
                if (stage === "cloning") cloningDirs.add(repo.dir)
                else if (stage === "syncing") syncingDirs.add(repo.dir)
                else if (stage === "seeding") seedingDirs.add(repo.dir)
                publishRepoPhase()
              }
            )
            if (ok) live.hydratedDirs.add(repo.dir)
          } finally {
            cloningDirs.delete(repo.dir)
            syncingDirs.delete(repo.dir)
            seedingDirs.delete(repo.dir)
            publishRepoPhase()
          }
        })
      )
      if (gitAuth) {
        live.gitAuthSig = nextAuthSig
      }
      if (!opts?.skipManifest) {
        await writeWorkspaceManifest(live.cwd, repos, env, undefined, undefined, iso)
      }
      if (shouldRunSetup && setupCommand) {
        live.setupRan = true
        opts?.onPhase?.("running_setup", "Running setup command…", setupCommand.trim().slice(0, 60))
        await runExec("bash", ["-lc", setupCommand], {
          cwd: live.cwd,
          timeoutMs: 60_000,
          env,
          uid: iso?.uid,
          gid: iso?.gid
        })
      }
      return repos.map((r) => r.dir).filter((d) => fs.existsSync(path.join(live.cwd, d, ".git")))
    } finally {
      releaseSlot()
    }
  })()

  inflightHydration.set(live.sessionId, work)
  try {
    return await work
  } finally {
    if (inflightHydration.get(live.sessionId) === work) {
      inflightHydration.delete(live.sessionId)
    }
  }
}
