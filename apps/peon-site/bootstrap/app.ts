import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { OPENAGENTS_CLOUD_API_V1_BASE } from "@openagentsinc/coalesce"
import {
  CoalesceApp,
  CoalescePage,
  type DefinedCoalesceApp
} from "@openagentsinc/coalesce/server"
import {
  EffuseResponse,
  type RequestContext,
  type ViteManifestChunk
} from "@openagentsinc/effuse/server"
import { Effect } from "effect"
import { buildPeonModelsManifest } from "@openagentsinc/peon"
import { renderPeonSiteView, type PeonMsg } from "../src/App.ts"
import { PeonPagePropsSchema, type PeonPageProps } from "../src/shared/pageSchema.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const SITE_ROOT = path.resolve(HERE, "..")

const MAX_TARBALL_BYTES = 25 * 1024 * 1024
const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const REF_PATTERN = /^[A-Za-z0-9._/-]{1,128}$/

export const PeonSitePage = CoalescePage.define<
  typeof PeonPagePropsSchema,
  PeonMsg
>({
  component: "PeonSiteApp",
  theme: "psionic",
  title: () => "Peon — Tiny Coding Agent in the Browser",
  propsSchema: PeonPagePropsSchema,
  render: (h, props: PeonPageProps) => renderPeonSiteView(h, props)
})

function loadViteManifestIfBuilt(
  distDir: string
): Readonly<Record<string, ViteManifestChunk>> | undefined {
  const candidates = [
    path.join(distDir, ".vite", "manifest.json"),
    path.join(distDir, "manifest.json")
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, ViteManifestChunk>
      } catch {
        // Ignore
      }
    }
  }
  return undefined
}

function resolveDefaultAppKey(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env["APP_KEY"]?.trim()
  if (raw && raw.length > 0) return raw
  const derived = crypto
    .createHash("sha256")
    .update("peon-site-public-stateless-v1", "utf8")
    .digest("base64")
  return `base64:${derived}`
}

function handleGitHubTarballProxy(ctx: RequestContext): Effect.Effect<EffuseResponse> {
  return Effect.promise(async (): Promise<EffuseResponse> => {
    const url = new URL(ctx.request.url)
    const repo = (url.searchParams.get("repo") ?? "").trim()
    const ref = (url.searchParams.get("ref") ?? "main").trim() || "main"
    if (!REPO_PATTERN.test(repo) || !REF_PATTERN.test(ref) || ref.includes("..")) {
      return EffuseResponse.json({ error: "Invalid repo or ref parameter" }, { status: 400 })
    }

    const upstreamUrl = `https://codeload.github.com/${repo}/tar.gz/${encodeURIComponent(ref)}`
    let resp: Response
    try {
      resp = await fetch(upstreamUrl, {
        redirect: "manual",
        headers: { "User-Agent": "peon-openagents/0.1" },
        signal: AbortSignal.timeout(20_000)
      })
    } catch (err) {
      return EffuseResponse.json(
        { error: `GitHub upstream unreachable: ${err instanceof Error ? err.message : String(err)}` },
        { status: 502 }
      )
    }
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location") ?? ""
      if (!loc.startsWith("https://codeload.github.com/")) {
        return EffuseResponse.json({ error: "Blocked untrusted redirect origin" }, { status: 502 })
      }
    }
    if (!resp.ok) {
      return EffuseResponse.json({ error: `Upstream GitHub HTTP ${resp.status}` }, { status: resp.status })
    }

    const contentLength = Number(resp.headers.get("content-length") ?? "0")
    if (Number.isFinite(contentLength) && contentLength > MAX_TARBALL_BYTES) {
      return EffuseResponse.json({ error: "Repository tarball exceeds 25 MiB limit" }, { status: 413 })
    }

    const chunks: Uint8Array[] = []
    let total = 0
    const reader = resp.body?.getReader()
    if (!reader) {
      return EffuseResponse.json({ error: "Empty upstream tarball body" }, { status: 502 })
    }
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_TARBALL_BYTES) {
        await reader.cancel()
        return EffuseResponse.json({ error: "Repository tarball exceeds 25 MiB limit" }, { status: 413 })
      }
      chunks.push(value)
    }

    const merged = new Uint8Array(total)
    let off = 0
    for (const ch of chunks) {
      merged.set(ch, off)
      off += ch.byteLength
    }

    return new EffuseResponse({
      statusCode: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Cache-Control": "public, max-age=300",
        "X-Peon-Repo": repo,
        "X-Peon-Ref": ref
      },
      bodyPayload: merged
    })
  })
}

export function createPeonSiteApp(
  env: Readonly<Record<string, string | undefined>> = process.env
): DefinedCoalesceApp {
  const distDir = path.join(SITE_ROOT, "dist")
  const publicDir = fs.existsSync(distDir) ? distDir : path.join(SITE_ROOT, "public")
  const viteManifest = loadViteManifestIfBuilt(distDir)
  const siteOrigin = env["APP_URL"] ?? "https://peon.openagents.com"

  return CoalesceApp.define({
    name: env["APP_NAME"] ?? "peon-site",
    env,
    config: {
      appUrl: siteOrigin,
      appKey: resolveDefaultAppKey(env),
      assetVersion: env["COALESCE_ASSET_VERSION"] ?? "peon-m1-v1",
      publicDir,
      viteManifest,
      fontFamily: "Psionic Sans",
      fonts: ["Psionic Sans", "Psionic Mono"]
    },
    middleware: {
      global: ["telemetry", "trustProxies", "trustHosts", "securityHeaders", "trimStrings"],
      api: ["forceJsonErrors", "throttle:api"],
      trustedHosts: ["localhost", "127.0.0.1", "[::1]", "peon.openagents.com", "*.openagents.com", "*.vercel.app"]
    },
    routes: (router) => {
      router.health("/up")
      router.get(
        "/",
        (ctx: RequestContext) =>
          ctx.page(PeonSitePage, {
            releaseTag: "peon-m1-v0.1",
            wasmUrl: "/wasm/peon-core.wasm",
            demoPackUrl: "/demo/openagents-peon-demo.oarp1.zst",
            siteOrigin
          }),
        { name: "peon.home" }
      )
      router.get("/api/peon/github-tarball", handleGitHubTarballProxy, {
        name: "api.peon.github-tarball",
        middleware: ["api"]
      })
      router.get(
        "/api/peon/models/manifest.json",
        (ctx: RequestContext) => ctx.json(buildPeonModelsManifest(), { status: 200 }),
        { name: "api.peon.models.manifest", middleware: ["api"] }
      )
    },
    surfaces: [
      {
        component: PeonSitePage.component,
        theme: "psionic"
      }
    ],
    psionic: {
      cloudBaseUrl: env["OPENAGENTS_API_BASE"] ?? OPENAGENTS_CLOUD_API_V1_BASE,
      getCloudBearerToken: () => env["OPENAGENTS_API_KEY"] ?? null
    },
    themes: {
      defaultTheme: "psionic",
      allowed: ["psionic", "darklit"]
    },
    shutdownTimeoutMs: 10000
  })
}

export const app = createPeonSiteApp()
export default app
