#!/usr/bin/env node
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DIST_DIR = path.join(SITE_ROOT, "dist")
const OUT_DIR = path.join(SITE_ROOT, ".vercel", "output")
const STATIC_DIR = path.join(OUT_DIR, "static")
const FUNC_DIR = path.join(OUT_DIR, "functions", "api", "demo", "precognition.func")

if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
  console.error("Missing dist/index.html — run `pnpm build` first.")
  process.exit(1)
}

fs.rmSync(OUT_DIR, { recursive: true, force: true })
fs.mkdirSync(STATIC_DIR, { recursive: true })
fs.cpSync(DIST_DIR, STATIC_DIR, { recursive: true })

/** @type {Record<string, { path: string; contentType: string }>} */
const overrides = {
  "index.html": { path: "", contentType: "text/html; charset=utf-8" }
}
const docsStaticDir = path.join(STATIC_DIR, "docs")
if (fs.existsSync(path.join(docsStaticDir, "index.html"))) {
  overrides["docs/index.html"] = { path: "docs", contentType: "text/html; charset=utf-8" }
  const docEntries = fs
    .readdirSync(docsStaticDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of docEntries) {
    if (entry.isDirectory() && fs.existsSync(path.join(docsStaticDir, entry.name, "index.html"))) {
      overrides[`docs/${entry.name}/index.html`] = {
        path: `docs/${entry.name}`,
        contentType: "text/html; charset=utf-8"
      }
    }
  }
}

fs.mkdirSync(FUNC_DIR, { recursive: true })
fs.writeFileSync(
  path.join(FUNC_DIR, ".vc-config.json"),
  JSON.stringify({ runtime: "edge", entrypoint: "index.js" }, null, 2) + "\n",
  "utf8"
)

const edgeHandlerJs = `const RESERVED = new Set(["@admin", "@root", "@coalesce", "@effuse", "@system", "@openagents"]);
const TIERS = new Set(["starter", "pro", "enterprise"]);

function matchWildcard(pattern, field) {
  if (pattern === "*") return field.length > 0;
  const pParts = pattern.split(".");
  const fParts = field.split(".");
  if (pParts.length !== fParts.length) return false;
  for (let i = 0; i < pParts.length; i++) {
    if (pParts[i] !== "*" && pParts[i] !== fParts[i]) return false;
  }
  return true;
}

function validatePayload(raw) {
  const errors = {};
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const handle = typeof obj.handle === "string" ? obj.handle : "";
  const slug = typeof obj.projectSlug === "string" ? obj.projectSlug : "";
  const tier = typeof obj.tier === "string" ? obj.tier : "";

  if (!/^@[a-z0-9_]{3,24}$/.test(handle)) {
    errors.handle = ["Start with @ and use 3–24 lowercase letters, digits, or underscores."];
  } else if (RESERVED.has(handle.toLowerCase())) {
    errors.handle = [\`Handle \${handle} is reserved.\`];
  }
  if (slug.length < 3) {
    errors.projectSlug = ["Use at least 3 characters."];
  } else if (slug.length > 36) {
    errors.projectSlug = ["Keep slug under 36 characters."];
  } else if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    errors.projectSlug = ["Use 3–36 lowercase letters, digits, and single hyphens."];
  }
  if (!TIERS.has(tier)) {
    errors.tier = ["Select Starter, Pro, or Enterprise."];
  }
  return { ok: Object.keys(errors).length === 0, errors, handle, slug, tier };
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { Allow: "POST, OPTIONS", Vary: "Precognition" } });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ message: "Method not allowed." }), {
      status: 405,
      headers: { "Content-Type": "application/json; charset=utf-8", Allow: "POST, OPTIONS" }
    });
  }
  let body = {};
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ message: "Malformed JSON body." }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }
  const isPrecog = (request.headers.get("precognition") || "").toLowerCase() === "true";
  const onlyHeader = request.headers.get("precognition-validate-only") || "";
  const onlyPatterns = onlyHeader.split(",").map((s) => s.trim()).filter(Boolean);
  const res = validatePayload(body);

  let filtered = res.errors;
  if (isPrecog && onlyPatterns.length > 0 && !onlyPatterns.includes("*")) {
    filtered = {};
    for (const [k, msgs] of Object.entries(res.errors)) {
      if (onlyPatterns.some((pat) => matchWildcard(pat, k))) {
        filtered[k] = msgs;
      }
    }
  }

  if (Object.keys(filtered).length > 0) {
    const firstMsg = Object.values(filtered)[0][0] || "The given data was invalid.";
    const headers = { "Content-Type": "application/json; charset=utf-8", Vary: "Precognition" };
    if (isPrecog) headers["Precognition"] = "true";
    return new Response(JSON.stringify({ message: firstMsg, errors: filtered }), { status: 422, headers });
  }

  if (isPrecog) {
    return new Response(null, {
      status: 204,
      headers: { Precognition: "true", "Precognition-Success": "true", Vary: "Precognition" }
    });
  }

  return new Response(
    JSON.stringify({ ok: true, created: true, handle: res.handle, projectSlug: res.slug, tier: res.tier }),
    { status: 201, headers: { "Content-Type": "application/json; charset=utf-8" } }
  );
}
`
fs.writeFileSync(path.join(FUNC_DIR, "index.js"), edgeHandlerJs, "utf8")

const config = {
  version: 3,
  overrides,
  routes: [
    {
      src: "^/assets/(.*)$",
      headers: { "Cache-Control": "public, max-age=31536000, immutable" },
      continue: true
    },
    {
      src: "^/(.*)$",
      headers: {
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin"
      },
      continue: true
    },
    { src: "^/api/demo/precognition$", dest: "/api/demo/precognition" },
    { handle: "filesystem" },
    { src: "^/(.*)$", dest: "/" }
  ]
}
fs.writeFileSync(path.join(OUT_DIR, "config.json"), JSON.stringify(config, null, 2) + "\n", "utf8")
const docRouteCount = Object.keys(overrides).length
console.log(
  `[build-vercel] Staged .vercel/output (${docRouteCount} HTML route overrides + edge /api/demo/precognition)`
)
