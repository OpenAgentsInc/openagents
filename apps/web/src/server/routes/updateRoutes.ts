/**
 * Unified Cross-Platform Auto-Updater Control Plane Route (`GET /api/updates/manifest`, #14189):
 *
 *   - `channel=dev`: monitors remote pushes to `origin/main` (via GitHub Commits API with 30s
 *     ETag caching) and attaches `dev-latest` release artifact metadata (`dev-manifest.json`)
 *     so machines without local build toolchains (e.g. Windows) can self-update over HTTPS.
 *   - `channel=production`: monitors latest tagged SemVer releases (GitHub Releases `latest`
 *     and/or signed `openagents.desktop.update.v1` feed), never triggering on untagged main commits.
 */
import { Data, Effect } from "effect"

class UpdateManifestError extends Data.TaggedError("UpdateManifestError")<{
  readonly message: string
}> {}
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  type AppUpdateAppKind,
  type AppUpdateArch,
  type AppUpdateArtifact,
  type AppUpdateChannel,
  type AppUpdateManifest,
  type AppUpdatePlatform,
  normalizeCommitSha,
  parseSemVer
} from "@openagentsinc/shared/app-update.ts"
import {
  declareRoute,
  UPDATE_ROUTE_AUTH_SPECS,
  UPDATE_ROUTE_SPECS
} from "./routeAuth.ts"

export { UPDATE_ROUTE_SPECS }

const CACHE_TTL_MS = 30_000
const DEFAULT_OPENAGENTS_REPO = "OpenAgentsInc/openagents"
const DEFAULT_WEB_REPO = "OpenAgentsInc/openagents.com"
const DEFAULT_PROD_VERSION = "1.0.0"

interface CachedJson<T> {
  readonly value: T
  readonly etag: string | null
  readonly fetchedAtMs: number
}

interface GithubMainHead {
  readonly commit: string
  readonly summary: string
  readonly publishedAt: string
  readonly source: string
}

interface DevAssetEntry {
  readonly url: string
  readonly sha256: string
  readonly size: number
  readonly format: "zip" | "tar.gz" | "dmg" | "appimage" | "ipa" | "none"
  readonly commit?: string | undefined
  readonly version?: string | undefined
  readonly build?: number | undefined
}

interface DevReleaseManifest {
  readonly commit: string
  readonly version: string
  readonly build: number
  readonly publishedAt: string
  readonly assets: Readonly<Record<string, DevAssetEntry>>
}

interface ProdReleaseInfo {
  readonly version: string
  readonly build: number
  readonly commit: string
  readonly summary: string
  readonly publishedAt: string
  readonly source: string
  readonly assets: Readonly<Record<string, AppUpdateArtifact>>
}

const mainHeadCache = new Map<string, CachedJson<GithubMainHead>>()
let devManifestCache: CachedJson<DevReleaseManifest | null> | null = null
let prodReleaseCache: CachedJson<ProdReleaseInfo> | null = null

export const resetUpdateManifestCachesForTests = (): void => {
  mainHeadCache.clear()
  devManifestCache = null
  prodReleaseCache = null
}

const parseAppKind = (raw: string | null): AppUpdateAppKind => {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "desktop":
      return "desktop"
    case "web":
      return "web"
    case "ios":
      return "ios"
    case "cli":
      return "cli"
    case "daemon":
      return "daemon"
    default:
      return "desktop-bare"
  }
}

const parseChannel = (raw: string | null): AppUpdateChannel =>
  (raw ?? "").trim().toLowerCase() === "dev" ? "dev" : "production"

const parsePlatform = (raw: string | null, app: AppUpdateAppKind): AppUpdatePlatform => {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "macos":
    case "darwin":
      return "macos"
    case "linux":
      return "linux"
    case "windows":
    case "win32":
      return "windows"
    case "ios":
      return "ios"
    case "web":
      return "web"
    default:
      if (app === "ios") return "ios"
      if (app === "web") return "web"
      return "macos"
  }
}

const parseArch = (raw: string | null, platform: AppUpdatePlatform): AppUpdateArch => {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "arm64":
    case "aarch64":
      return "arm64"
    case "x64":
    case "x86_64":
    case "amd64":
      return "x64"
    case "noarch":
      return "noarch"
    default:
      if (platform === "web") return "noarch"
      if (platform === "ios" || platform === "macos") return "arm64"
      return "x64"
  }
}

const githubHeaders = (
  env: Readonly<Record<string, string | undefined>>,
  etag?: string | null
): Record<string, string> => {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "OpenAgents-Updater/2.0"
  }
  const token = (env["OA_GITHUB_UPDATE_TOKEN"] ?? env["GITHUB_TOKEN"] ?? "").trim()
  if (token.length > 0) {
    headers["authorization"] = `Bearer ${token}`
  }
  if (etag) {
    headers["if-none-match"] = etag
  }
  return headers
}

const fetchGithubMainHead = async (
  repo: string,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch
): Promise<GithubMainHead> => {
  const overrideSha = normalizeCommitSha(
    (repo === DEFAULT_WEB_REPO ? env["OA_DEV_WEB_MAIN_COMMIT"] : env["OA_DEV_MAIN_COMMIT"]) ?? ""
  )
  if (overrideSha) {
    return {
      commit: overrideSha,
      summary: (env["OA_DEV_MAIN_SUMMARY"] ?? "Latest main commit").trim(),
      publishedAt: new Date().toISOString(),
      source: "env_override"
    }
  }

  const now = Date.now()
  const cached = mainHeadCache.get(repo)
  if (cached && now - cached.fetchedAtMs < CACHE_TTL_MS) {
    return cached.value
  }

  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/commits/main`, {
      headers: githubHeaders(env, cached?.etag)
    })
    if (res.status === 304 && cached) {
      const refreshed: CachedJson<GithubMainHead> = { ...cached, fetchedAtMs: now }
      mainHeadCache.set(repo, refreshed)
      return refreshed.value
    }
    if (res.ok) {
      const body = (await res.json()) as Record<string, unknown>
      const sha = normalizeCommitSha(typeof body["sha"] === "string" ? body["sha"] : "")
      const commitObj =
        typeof body["commit"] === "object" && body["commit"] !== null
          ? (body["commit"] as Record<string, unknown>)
          : null
      const rawMsg = typeof commitObj?.["message"] === "string" ? commitObj["message"] : ""
      const summary = rawMsg.split(/\r?\n/, 1)[0]?.trim() || "Latest main push"
      const committer =
        typeof commitObj?.["committer"] === "object" && commitObj["committer"] !== null
          ? (commitObj["committer"] as Record<string, unknown>)
          : null
      const publishedAt =
        typeof committer?.["date"] === "string" ? committer["date"] : new Date().toISOString()
      if (sha) {
        const value: GithubMainHead = {
          commit: sha,
          summary,
          publishedAt,
          source: "github_main"
        }
        mainHeadCache.set(repo, {
          value,
          etag: res.headers.get("etag"),
          fetchedAtMs: now
        })
        return value
      }
    }
  } catch {
    // Fall back to cache or Vercel commit SHA below
  }

  if (cached) return cached.value
  const vercelSha = normalizeCommitSha(env["VERCEL_GIT_COMMIT_SHA"] ?? "")
  return {
    commit: vercelSha ?? "",
    summary: vercelSha ? "Deployed commit" : "Unable to query remote main",
    publishedAt: new Date().toISOString(),
    source: vercelSha ? "vercel_env" : "unavailable"
  }
}

const fetchDevReleaseManifest = async (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch
): Promise<DevReleaseManifest | null> => {
  const now = Date.now()
  if (devManifestCache && now - devManifestCache.fetchedAtMs < CACHE_TTL_MS) {
    return devManifestCache.value
  }
  const url = (
    env["OA_DEV_MANIFEST_URL"] ??
    `https://github.com/${DEFAULT_OPENAGENTS_REPO}/releases/download/dev-latest/dev-manifest.json`
  ).trim()
  if (!url) return null
  try {
    const res = await fetchImpl(url, {
      headers: {
        accept: "application/json",
        "user-agent": "OpenAgents-Updater/2.0",
        ...(devManifestCache?.etag ? { "if-none-match": devManifestCache.etag } : {})
      }
    })
    if (res.status === 304 && devManifestCache) {
      devManifestCache = { ...devManifestCache, fetchedAtMs: now }
      return devManifestCache.value
    }
    if (res.ok) {
      const raw = (await res.json()) as Record<string, unknown>
      const commit = normalizeCommitSha(typeof raw["commit"] === "string" ? raw["commit"] : "") ?? ""
      const version =
        typeof raw["version"] === "string" && raw["version"].trim().length > 0
          ? raw["version"].trim()
          : DEFAULT_PROD_VERSION
      const build = typeof raw["build"] === "number" && Number.isFinite(raw["build"]) ? Math.trunc(raw["build"]) : 0
      const publishedAt =
        typeof raw["publishedAt"] === "string" ? raw["publishedAt"] : new Date().toISOString()
      const rawAssets =
        typeof raw["assets"] === "object" && raw["assets"] !== null && !Array.isArray(raw["assets"])
          ? (raw["assets"] as Record<string, unknown>)
          : {}
      const assets: Record<string, DevAssetEntry> = {}
      for (const [k, v] of Object.entries(rawAssets)) {
        if (typeof v !== "object" || v === null || Array.isArray(v)) continue
        const rec = v as Record<string, unknown>
        const aUrl = typeof rec["url"] === "string" ? rec["url"].trim() : ""
        const sha256 =
          typeof rec["sha256"] === "string" ? rec["sha256"].trim().toLowerCase() : ""
        const size = typeof rec["size"] === "number" && Number.isFinite(rec["size"]) ? Math.trunc(rec["size"]) : 0
        const fmt = rec["format"]
        const format =
          fmt === "zip" || fmt === "tar.gz" || fmt === "dmg" || fmt === "appimage" || fmt === "ipa"
            ? fmt
            : "zip"
        if (aUrl.startsWith("https://") && /^[0-9a-f]{64}$/.test(sha256) && size > 0) {
          assets[k] = {
            url: aUrl,
            sha256,
            size,
            format,
            ...(typeof rec["commit"] === "string" ? { commit: rec["commit"] } : {}),
            ...(typeof rec["version"] === "string" ? { version: rec["version"] } : {}),
            ...(typeof rec["build"] === "number" ? { build: Math.trunc(rec["build"]) } : {})
          }
        }
      }
      const value: DevReleaseManifest = { commit, version, build, publishedAt, assets }
      devManifestCache = { value, etag: res.headers.get("etag"), fetchedAtMs: now }
      return value
    }
  } catch {
    // dev-latest release is optional; local-rebuild clients still work without it
  }
  devManifestCache = { value: devManifestCache?.value ?? null, etag: null, fetchedAtMs: now }
  return devManifestCache.value
}

const detectAssetKeyAndFormat = (
  name: string
): { readonly key: string; readonly format: AppUpdateArtifact["format"] } | null => {
  const lower = name.toLowerCase()
  if (lower.includes("windows") && lower.includes("x64") && lower.endsWith(".zip")) {
    return { key: "windows-x64", format: "zip" }
  }
  if (lower.includes("windows") && lower.includes("arm64") && lower.endsWith(".zip")) {
    return { key: "windows-arm64", format: "zip" }
  }
  if ((lower.includes("macos") || lower.includes("darwin")) && lower.includes("arm64")) {
    return { key: "macos-arm64", format: lower.endsWith(".dmg") ? "dmg" : "zip" }
  }
  if ((lower.includes("macos") || lower.includes("darwin")) && lower.includes("x64")) {
    return { key: "macos-x64", format: lower.endsWith(".dmg") ? "dmg" : "zip" }
  }
  if (lower.includes("linux") && lower.includes("x64")) {
    return { key: "linux-x64", format: lower.endsWith(".appimage") ? "appimage" : "tar.gz" }
  }
  if (lower.includes("linux") && lower.includes("arm64")) {
    return { key: "linux-arm64", format: lower.endsWith(".appimage") ? "appimage" : "tar.gz" }
  }
  return null
}

const fetchProductionRelease = async (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch
): Promise<ProdReleaseInfo> => {
  const envVersion = (env["OPENAGENTS_PROD_VERSION"] ?? "").trim()
  const envBuildRaw = Number(env["OPENAGENTS_PROD_BUILD"] ?? "0")
  const envBuild = Number.isFinite(envBuildRaw) && envBuildRaw > 0 ? Math.trunc(envBuildRaw) : 0
  if (envVersion.length > 0 && parseSemVer(envVersion) !== null) {
    const commit = normalizeCommitSha(env["OPENAGENTS_PROD_COMMIT"] ?? env["VERCEL_GIT_COMMIT_SHA"] ?? "") ?? ""
    return {
      version: envVersion.replace(/^[vV]/, ""),
      build: envBuild,
      commit,
      summary: (env["OPENAGENTS_PROD_NOTES"] ?? `Release ${envVersion}`).trim(),
      publishedAt: new Date().toISOString(),
      source: "env_release",
      assets: {}
    }
  }

  const now = Date.now()
  if (prodReleaseCache && now - prodReleaseCache.fetchedAtMs < CACHE_TTL_MS) {
    return prodReleaseCache.value
  }

  const repo = (env["OA_PROD_RELEASE_REPO"] ?? DEFAULT_OPENAGENTS_REPO).trim()
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: githubHeaders(env, prodReleaseCache?.etag)
    })
    if (res.status === 304 && prodReleaseCache) {
      prodReleaseCache = { ...prodReleaseCache, fetchedAtMs: now }
      return prodReleaseCache.value
    }
    if (res.ok) {
      const body = (await res.json()) as Record<string, unknown>
      const tag = typeof body["tag_name"] === "string" ? body["tag_name"].trim() : ""
      const parsedVer = parseSemVer(tag)
      if (parsedVer) {
        const version = tag.replace(/^[vV]/, "")
        const summary =
          typeof body["name"] === "string" && body["name"].trim().length > 0
            ? body["name"].trim()
            : `OpenAgents ${version}`
        const publishedAt =
          typeof body["published_at"] === "string"
            ? body["published_at"]
            : new Date().toISOString()
        const rawAssets = Array.isArray(body["assets"]) ? body["assets"] : []
        let signedEnvelopeUrl: string | null = null
        for (const a of rawAssets) {
          if (typeof a !== "object" || a === null) continue
          const rec = a as Record<string, unknown>
          const name = typeof rec["name"] === "string" ? rec["name"] : ""
          const url = typeof rec["browser_download_url"] === "string" ? rec["browser_download_url"] : ""
          if (name === "openagents-desktop-update.json" && url.startsWith("https://")) {
            signedEnvelopeUrl = url
          }
        }
        const assets: Record<string, AppUpdateArtifact> = {}
        for (const a of rawAssets) {
          if (typeof a !== "object" || a === null) continue
          const rec = a as Record<string, unknown>
          const name = typeof rec["name"] === "string" ? rec["name"] : ""
          const url = typeof rec["browser_download_url"] === "string" ? rec["browser_download_url"] : ""
          const size = typeof rec["size"] === "number" && Number.isFinite(rec["size"]) ? Math.trunc(rec["size"]) : 0
          const digestRaw = typeof rec["digest"] === "string" ? rec["digest"].trim().toLowerCase() : ""
          const sha256 = digestRaw.startsWith("sha256:") ? digestRaw.slice(7) : digestRaw
          const detected = detectAssetKeyAndFormat(name)
          if (detected && url.startsWith("https://") && size > 0) {
            assets[detected.key] = {
              url,
              sha256: /^[0-9a-f]{64}$/.test(sha256) ? sha256 : "",
              size,
              format: detected.format,
              signedEnvelopeUrl
            }
          }
        }
        const value: ProdReleaseInfo = {
          version,
          build: 0,
          commit: "",
          summary,
          publishedAt,
          source: "github_release",
          assets
        }
        prodReleaseCache = { value, etag: res.headers.get("etag"), fetchedAtMs: now }
        return value
      }
    }
  } catch {
    // fall back to cache or default baseline version
  }

  if (prodReleaseCache) return prodReleaseCache.value
  return {
    version: DEFAULT_PROD_VERSION,
    build: 0,
    commit: normalizeCommitSha(env["VERCEL_GIT_COMMIT_SHA"] ?? "") ?? "",
    summary: `OpenAgents ${DEFAULT_PROD_VERSION}`,
    publishedAt: new Date().toISOString(),
    source: "baseline",
    assets: {}
  }
}

const strategyFor = (
  app: AppUpdateAppKind,
  channel: AppUpdateChannel,
  platform: AppUpdatePlatform
): AppUpdateManifest["strategy"] => {
  if (app === "web" || platform === "web") return "reload"
  if (app === "ios" || platform === "ios") return "external_store"
  return channel === "dev" ? "download_or_rebuild" : "download"
}

export interface UpdateRoutesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export const makeUpdateRoutes = (options?: UpdateRoutesOptions) =>
  HttpRouter.addAll(
    Effect.sync(() => {
      const env = options?.env ?? process.env
      const fetchImpl = options?.fetchImpl ?? globalThis.fetch

      return [
        declareRoute(UPDATE_ROUTE_AUTH_SPECS.getManifest, (req: HttpServerRequest.HttpServerRequest) =>
          Effect.tryPromise({
            try: async (): Promise<AppUpdateManifest> => {
              const url = new URL(req.url, "https://openagents.com")
              const app = parseAppKind(url.searchParams.get("app"))
              const channel = parseChannel(url.searchParams.get("channel"))
              const platform = parsePlatform(url.searchParams.get("platform"), app)
              const arch = parseArch(url.searchParams.get("arch"), platform)
              const assetKey = `${platform}-${arch}`
              const checkedAt = new Date().toISOString()

              if (channel === "dev") {
                const repo = app === "web" ? DEFAULT_WEB_REPO : DEFAULT_OPENAGENTS_REPO
                let [head, devRel] = await Promise.all([
                  fetchGithubMainHead(repo, env, fetchImpl),
                  app === "web" ? Promise.resolve(null) : fetchDevReleaseManifest(env, fetchImpl)
                ])
                if (app === "web" && head.commit.length === 0) {
                  head = await fetchGithubMainHead(DEFAULT_OPENAGENTS_REPO, env, fetchImpl)
                }
                const devAsset = devRel?.assets[assetKey] ?? null
                const artifact: AppUpdateArtifact | null = devAsset
                  ? {
                      url: devAsset.url,
                      sha256: devAsset.sha256,
                      size: devAsset.size,
                      format: devAsset.format,
                      signedEnvelopeUrl: null
                    }
                  : null
                const latestCommit = head.commit || devRel?.commit || ""
                return {
                  schema: "openagents.update.v2",
                  app,
                  channel: "dev",
                  platform,
                  arch,
                  checkedAt,
                  latest: {
                    version: devRel?.version ?? DEFAULT_PROD_VERSION,
                    build: devRel?.build ?? 0,
                    commit: latestCommit,
                    shortCommit: latestCommit.slice(0, 10),
                    summary: head.summary,
                    publishedAt: head.publishedAt,
                    source: head.source
                  },
                  artifact,
                  strategy: strategyFor(app, "dev", platform),
                  pollIntervalSec: 60
                }
              }

              const prod = await fetchProductionRelease(env, fetchImpl)
              const artifact = prod.assets[assetKey] ?? null
              return {
                schema: "openagents.update.v2",
                app,
                channel: "production",
                platform,
                arch,
                checkedAt,
                latest: {
                  version: prod.version,
                  build: prod.build,
                  commit: prod.commit,
                  shortCommit: prod.commit.slice(0, 10),
                  summary: prod.summary,
                  publishedAt: prod.publishedAt,
                  source: prod.source
                },
                artifact,
                strategy: strategyFor(app, "production", platform),
                pollIntervalSec: 300
              }
            },
            catch: (err) =>
              new UpdateManifestError({
                message: err instanceof Error ? err.message : "Failed to build update manifest."
              })
          }).pipe(
            Effect.flatMap((manifest) =>
              HttpServerResponse.json(manifest, {
                status: 200,
                headers: {
                  "cache-control": "public, max-age=15, stale-while-revalidate=30",
                  "x-content-type-options": "nosniff"
                }
              }).pipe(Effect.orDie)
            ),
            Effect.catch((err) =>
              HttpServerResponse.json(
                { error: err.message, code: "update_manifest_unavailable" },
                { status: 503, headers: { "cache-control": "no-store" } }
              ).pipe(Effect.orDie)
            )
          )
        )
      ]
    })
  )

export const UpdateRoutes = makeUpdateRoutes()
