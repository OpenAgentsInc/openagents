#!/usr/bin/env node
/**
 * Pre-publicity boundary gate (`pnpm check:public-boundary`) for Consolidation Epic #72 (#67).
 *
 * Audits every file slated for public migration to `OpenAgentsInc/openagents` (`web/`) and
 * fails closed if any private cloud identifier, proprietary auth SDK import, private git
 * bundle reference, or raw secret pattern leaks into public-bound source.
 */
import fs from "node:fs"
import path from "node:path"

const ROOT = process.cwd()

const PUBLIC_DIRS = [
  "src/acp",
  "src/client",
  "src/mcp",
  "src/sandbox",
  "src/server",
  "src/standalone",
  "public",
  "scripts",
  "../../packages/shared/src",
  "../../packages/ui/styles",
  "../../packages/ui/src",
  "../../packages/agent/src",
  "../../packages/voice/src",
  "../../packages/effect-acp/src",
  "../../packages/effect-3d/src",
  "../../packages/worlds/src",
  "../../apps/gamebuilder/src",
  "../../apps/desktop",
  "../../apps/ios",
  "../../apps/android",
  "confect",
  "convex",
  "evals"
]

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "out",
  "build",
  "Generated",
  ".gradle",
  ".kotlin",
  "DerivedData",
  ".build"
])

const PUBLIC_ROOT_FILES = ["Dockerfile.sandbox"]

/**
 * Explicitly hosted-only files that remain strictly in private `OpenAgentsInc/openagents.com`
 * (excluded from public migration in CONSOL-2), plus this gate script's own regex definitions.
 */
const PRIVATE_ONLY_FILES = new Set(["scripts/check-public-boundary.mjs"])

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".md",
  ".html",
  ".base",
  ".swift",
  ".kt",
  ".kts",
  ".xml",
  ".plist",
  ".entitlements",
  ".sh"
])

const FORBIDDEN_RULES = [
  {
    id: "workos-sdk-import",
    pattern: /@workos-inc\/node/,
    message: "Proprietary @workos-inc/node SDK import must stay in private hosted WorkOSService adapter"
  },
  {
    id: "gcp-project-id",
    pattern: /(?<![A-Za-z0-9_-])openagentsgemini(?![A-Za-z0-9_-])/,
    message: "Hardcoded GCP project ID must stay in private deploy/ ops or env vars"
  },
  {
    id: "prod-cloud-run-url",
    pattern: /oa-sandbox-bridge-ezxz4mgdsq-uc\.a\.run\.app/,
    message: "Hardcoded production Cloud Run URL must be parameterized via OA_SANDBOX_BRIDGE_URL"
  },
  {
    id: "private-repo-bundle",
    pattern: /openagents\.com\.bundle/,
    message: "Private repository git bundle reference must stay in private hosted Dockerfile overlay"
  },
  {
    id: "workos-prod-client-id",
    pattern: /\bclient_01[A-Z0-9]{20,}\b/,
    message: "Hardcoded WorkOS production client ID must never appear in public-bound source"
  },
  {
    id: "private-pem-key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    message: "Private key material must never appear in public-bound source"
  }
]

function walk(dirRel, out) {
  const abs = path.join(ROOT, dirRel)
  if (!fs.existsSync(abs)) return
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const rel = path.posix.join(dirRel, entry.name)
    if (entry.isDirectory()) {
      walk(rel, out)
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name)
      if (TEXT_EXTENSIONS.has(ext) || entry.name === "Dockerfile.sandbox") {
        out.push(rel)
      }
    }
  }
}

const files = []
for (const d of PUBLIC_DIRS) walk(d, files)
for (const f of PUBLIC_ROOT_FILES) {
  if (fs.existsSync(path.join(ROOT, f))) files.push(f)
}

const violations = []
let auditedCount = 0

for (const rel of files.sort()) {
  if (PRIVATE_ONLY_FILES.has(rel)) continue
  auditedCount += 1
  const text = fs.readFileSync(path.join(ROOT, rel), "utf8")
  const lines = text.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const rule of FORBIDDEN_RULES) {
      if (rule.pattern.test(line)) {
        violations.push(`${rel}:${i + 1} [${rule.id}] ${rule.message}`)
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`check:public-boundary FAILED (${violations.length} violation(s)):`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(
  `check:public-boundary passed (${auditedCount} public-bound files audited, 0 WorkOS SDK leaks, 0 GCP/private infra leaks, 0 secret leaks)`
)
