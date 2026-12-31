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
} from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import { buildPeonModelsManifest } from "@openagentsinc/peon"
import { renderPeonSiteView, type PeonMsg } from "../src/App.ts"
import { PeonPagePropsSchema, type PeonPageProps } from "../src/shared/pageSchema.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const SITE_ROOT = fs.existsSync(path.join(HERE, "dist"))
  ? HERE
  : path.resolve(HERE, "..")

const MAX_TARBALL_BYTES = 25 * 1024 * 1024
const MAX_CHAT_BODY_BYTES = 32 * 1024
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

function createPeonChatHandler(env: Readonly<Record<string, string | undefined>>) {
  const cloudBase = (env["OPENAGENTS_API_BASE"] ?? OPENAGENTS_CLOUD_API_V1_BASE).replace(/\/$/, "")
  return (ctx: RequestContext): Effect.Effect<EffuseResponse> =>
    Effect.promise(async (): Promise<EffuseResponse> => {
      const rawText = typeof ctx.body === "string" ? ctx.body : JSON.stringify(ctx.body ?? {})
      if (new TextEncoder().encode(rawText).byteLength > MAX_CHAT_BODY_BYTES) {
        return EffuseResponse.json({ error: "Chat payload exceeds 32 KiB limit" }, { status: 413 })
      }
      let parsed: Record<string, unknown>
      try {
        parsed = typeof ctx.body === "object" && ctx.body !== null ? (ctx.body as Record<string, unknown>) : (JSON.parse(rawText) as Record<string, unknown>)
      } catch {
        return EffuseResponse.json({ error: "Invalid JSON body" }, { status: 400 })
      }

      const bearer = env["OPENAGENTS_API_KEY"]?.trim() || ""
      if (!bearer) {
        return EffuseResponse.json(
          { error: "OpenAgents Cloud auth required for Peon Hybrid (set OPENAGENTS_API_KEY or log in)" },
          { status: 401 }
        )
      }

      const maxTokens = Math.min(1024, Math.max(32, Number(parsed["max_tokens"] ?? 512) || 512))
      const upstreamPayload = {
        model: typeof parsed["model"] === "string" && parsed["model"] ? parsed["model"] : "openagents/pq4a",
        messages: Array.isArray(parsed["messages"]) ? parsed["messages"] : [],
        tools: Array.isArray(parsed["tools"]) ? parsed["tools"] : undefined,
        max_tokens: maxTokens,
        temperature: typeof parsed["temperature"] === "number" ? parsed["temperature"] : 0.2
      }

      let upstream: Response
      try {
        upstream = await fetch(`${cloudBase}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bearer}`
          },
          body: JSON.stringify(upstreamPayload),
          signal: AbortSignal.timeout(30_000)
        })
      } catch (err) {
        return EffuseResponse.json(
          { error: `OpenAgents Cloud unreachable: ${err instanceof Error ? err.message : String(err)}` },
          { status: 502 }
        )
      }
      const data = await upstream.json().catch(() => ({ error: `Upstream HTTP ${upstream.status}` }))
      return EffuseResponse.json(data, { status: upstream.status })
    })
}

function createLocalModelsHandler(localModelsDir: string) {
  const allowed: Record<string, string> = {
    "zealot-gate-96m-q8-v1.zq8": path.join(localModelsDir, "zealot-gate-96m-q8-v1", "zealot-gate-96m-q8-v1.zq8"),
    "zealot-bpe-32k.zbpe": path.join(localModelsDir, "zealot-gate-96m-q8-v1", "zealot-bpe-32k.zbpe"),
    "Qwen3-0.6B-Q8_0.gguf": path.join(localModelsDir, "Qwen3-0.6B-Q8_0.gguf")
  }
  return (ctx: RequestContext): Effect.Effect<EffuseResponse> =>
    Effect.promise(async (): Promise<EffuseResponse> => {
      const name = new URL(ctx.request.url).pathname.split("/").pop() ?? ""
      const filePath = allowed[name]
      if (!filePath || !fs.existsSync(filePath)) {
        return EffuseResponse.json({ error: "Model artifact not found" }, { status: 404 })
      }
      const bytes = fs.readFileSync(filePath)
      return new EffuseResponse({
        statusCode: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": "public, max-age=3600",
          "Access-Control-Allow-Origin": "*"
        },
        bodyPayload: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      })
    })
}

export function createPeonSiteApp(
  env: Readonly<Record<string, string | undefined>> = process.env
): DefinedCoalesceApp {
  const siteRoot = env["PEON_SITE_ROOT"]?.trim() || SITE_ROOT
  const distDir = path.join(siteRoot, "dist")
  const publicDir = fs.existsSync(distDir) ? distDir : path.join(siteRoot, "public")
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
      trustedHosts: ["localhost", "127.0.0.1", "[::1]", "peon.openagents.com", "*.openagents.com", "*.run.app"]
    },
    routes: (router) => {
      router.health("/up")
      router.get(
        "/wasm/peon-core.wasm",
        () =>
          Effect.sync(() => {
            const wasmPath = path.join(publicDir, "wasm", "peon-core.wasm")
            if (!fs.existsSync(wasmPath)) {
              return EffuseResponse.json({ error: "peon-core.wasm not found" }, { status: 404 })
            }
            const bytes = fs.readFileSync(wasmPath)
            return new EffuseResponse({
              statusCode: 200,
              headers: {
                "Content-Type": "application/wasm",
                "Content-Length": String(bytes.byteLength),
                "Cache-Control": "public, max-age=31536000, immutable"
              },
              bodyPayload: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            })
          }),
        { name: "peon.wasm" }
      )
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
      router.post("/api/peon/chat", createPeonChatHandler(env), {
        name: "api.peon.chat",
        middleware: ["api"]
      })
      const localModelsDir = env["PEON_LOCAL_MODELS_DIR"]?.trim()
      if (localModelsDir && fs.existsSync(localModelsDir)) {
        const localHandler = createLocalModelsHandler(localModelsDir)
        router.get("/api/peon/local-models/zealot-gate-96m-q8-v1.zq8", localHandler, {
          name: "api.peon.local-models.zq8"
        })
        router.get("/api/peon/local-models/zealot-bpe-32k.zbpe", localHandler, {
          name: "api.peon.local-models.zbpe"
        })
        router.get("/api/peon/local-models/Qwen3-0.6B-Q8_0.gguf", localHandler, {
          name: "api.peon.local-models.qwen3"
        })
      }
      router.get(
        "/api/peon/models/manifest.json",
        (ctx: RequestContext) =>
          ctx.json(
            buildPeonModelsManifest(
              localModelsDir && fs.existsSync(localModelsDir)
                ? { localModelsBaseUrl: "/api/peon/local-models" }
                : undefined
            ),
            { status: 200 }
          ),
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
