#!/usr/bin/env node
/**
 * Stages Vercel Build Output API v3 (`.vercel/output`) for `https://peon.openagents.com`:
 *   - Static HTML (`max-age=0, must-revalidate`) + immutable SRI-verified hashed JS/WASM assets
 *   - Edge function `/api/peon/github-tarball` (1-request public repo proxy, <= 25 MiB cap)
 *   - Edge function `/api/peon/models/manifest.json`
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { buildPeonModelsManifest } from "../../../packages/peon/src/core/modelsManifest.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SITE_ROOT = path.resolve(HERE, "..")
const DIST_DIR = path.join(SITE_ROOT, "dist")
const OUT_DIR = path.join(SITE_ROOT, ".vercel", "output")
const STATIC_DIR = path.join(OUT_DIR, "static")

if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
  console.error("Missing dist/index.html — run `pnpm build` first.")
  process.exit(1)
}

fs.rmSync(OUT_DIR, { recursive: true, force: true })
fs.mkdirSync(STATIC_DIR, { recursive: true })
fs.cpSync(DIST_DIR, STATIC_DIR, { recursive: true })

// Inject SRI integrity="sha256-..." on built module scripts in index.html
const indexPath = path.join(STATIC_DIR, "index.html")
let html = fs.readFileSync(indexPath, "utf8")
html = html.replace(/<script([^>]*?)src="(\/assets\/[^"]+\.js)"([^>]*)>/g, (full, pre, src, post) => {
  const filePath = path.join(STATIC_DIR, src.replace(/^\//, ""))
  if (!fs.existsSync(filePath) || full.includes("integrity=")) return full
  const digest = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("base64")
  return `<script${pre}src="${src}" integrity="sha256-${digest}" crossorigin="anonymous"${post}>`
})
fs.writeFileSync(indexPath, html, "utf8")

// Edge Function 1: /api/peon/github-tarball
const tarFuncDir = path.join(OUT_DIR, "functions", "api", "peon", "github-tarball.func")
fs.mkdirSync(tarFuncDir, { recursive: true })
fs.writeFileSync(
  path.join(tarFuncDir, ".vc-config.json"),
  JSON.stringify({ runtime: "edge", entrypoint: "index.js" }, null, 2) + "\n"
)
fs.writeFileSync(
  path.join(tarFuncDir, "index.js"),
  `const REPO_RE = /^[A-Za-z0-9._-]+\\/[A-Za-z0-9._-]+$/;
const REF_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const MAX_BYTES = 25 * 1024 * 1024;
export default async function handler(request) {
  const url = new URL(request.url);
  const repo = (url.searchParams.get("repo") || "").trim();
  const ref = (url.searchParams.get("ref") || "main").trim() || "main";
  if (!REPO_RE.test(repo) || !REF_RE.test(ref) || ref.includes("..")) {
    return Response.json({ error: "Invalid repo or ref" }, { status: 400 });
  }
  const upstream = await fetch("https://codeload.github.com/" + repo + "/tar.gz/" + encodeURIComponent(ref), {
    redirect: "manual",
    headers: { "User-Agent": "peon-openagents/0.1" }
  });
  if (!upstream.ok) return Response.json({ error: "GitHub HTTP " + upstream.status }, { status: upstream.status });
  const len = Number(upstream.headers.get("content-length") || "0");
  if (Number.isFinite(len) && len > MAX_BYTES) return Response.json({ error: "Tarball > 25 MiB" }, { status: 413 });
  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "application/gzip",
      "Cache-Control": "public, max-age=300",
      "X-Peon-Repo": repo,
      "X-Peon-Ref": ref
    }
  });
}
`
)

// Edge Function 2: /api/peon/models/manifest.json
const manFuncDir = path.join(OUT_DIR, "functions", "api", "peon", "models", "manifest.json.func")
fs.mkdirSync(manFuncDir, { recursive: true })
fs.writeFileSync(
  path.join(manFuncDir, ".vc-config.json"),
  JSON.stringify({ runtime: "edge", entrypoint: "index.js" }, null, 2) + "\n"
)
const manifestJson = JSON.stringify(buildPeonModelsManifest(), null, 2)
fs.writeFileSync(
  path.join(manFuncDir, "index.js"),
  `export default async function handler() {
  return Response.json(${manifestJson}, { headers: { "Cache-Control": "public, max-age=60" } });
}
`
)

// Edge Function 3: POST /api/peon/chat -> https://openagents.com/api/v1/chat/completions
const chatFuncDir = path.join(OUT_DIR, "functions", "api", "peon", "chat.func")
fs.mkdirSync(chatFuncDir, { recursive: true })
fs.writeFileSync(
  path.join(chatFuncDir, ".vc-config.json"),
  JSON.stringify({ runtime: "edge", entrypoint: "index.js" }, null, 2) + "\n"
)
fs.writeFileSync(
  path.join(chatFuncDir, "index.js"),
  `const MAX_BODY = 32768;
export default async function handler(req) {
  if (req.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY) {
    return Response.json({ error: "Payload exceeds 32 KiB limit" }, { status: 413 });
  }
  const key = (typeof process !== "undefined" && process.env && process.env.OPENAGENTS_API_KEY) || "";
  if (!key) {
    return Response.json({ error: "OpenAgents Cloud auth required for Peon Hybrid" }, { status: 401 });
  }
  let body;
  try { body = JSON.parse(raw); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  const upstream = await fetch("https://openagents.com/api/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({
      model: typeof body.model === "string" && body.model ? body.model : "openagents/pq4a",
      messages: Array.isArray(body.messages) ? body.messages : [],
      tools: Array.isArray(body.tools) ? body.tools : undefined,
      max_tokens: Math.min(1024, Math.max(32, Number(body.max_tokens) || 512)),
      temperature: typeof body.temperature === "number" ? body.temperature : 0.2
    })
  });
  const data = await upstream.json().catch(() => ({ error: "Upstream HTTP " + upstream.status }));
  return Response.json(data, { status: upstream.status });
}
`
)

fs.writeFileSync(
  path.join(OUT_DIR, "config.json"),
  JSON.stringify(
    {
      version: 3,
      routes: [
        {
          src: "^/assets/(.*)$",
          headers: { "Cache-Control": "public, max-age=31536000, immutable" },
          continue: true
        },
        {
          src: "^/wasm/(.*\\.wasm)$",
          headers: {
            "Content-Type": "application/wasm",
            "Cache-Control": "public, max-age=31536000, immutable"
          },
          continue: true
        },
        {
          src: "^/$",
          headers: { "Cache-Control": "public, max-age=0, must-revalidate" },
          continue: true
        },
        { handle: "filesystem" }
      ],
      overrides: {
        "index.html": { path: "", contentType: "text/html; charset=utf-8" }
      }
    },
    null,
    2
  ) + "\n"
)

process.stdout.write("[peon-site] Staged .vercel/output v3 (SRI index.html + Edge /api/peon/*)\n")
