#!/usr/bin/env node
/**
 * Clean-Room Anti-Cheat & Prompt Hygiene Guard (`scripts/ci/check-zeratul-cleanroom.mjs`).
 *
 * Enforces Ch. 247 beyond task-slug scanning: blocks benchmark-specific solution recipes,
 * algorithm/library cheat sheets (from `c2ead7cbfd`/`1b0ac8bd65`), and pink-elephant
 * negative tool-roleplay bandaids from ever re-entering shipped runtime source under
 * `packages/agent/src/` or `apps/psionic-code/src/`.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")

const SCAN_ROOTS = [
  path.join(REPO_ROOT, "packages/agent/src"),
  path.join(REPO_ROOT, "apps/psionic-code/src")
]

const FORBIDDEN_PATTERNS = [
  { id: "tb41-vf2-1wl", re: /\b1-WL\s+colors?\b|compiled_capsule|3\/4-cycle\s+counts|\bPyCapsule\b.*bitset/i, reason: "TB 4.1 vf2-speedup-networkx solution leak" },
  { id: "tb41-vllm-parser", re: /\bDelegatingParser\b|\bprevious_token_ids\b.*\bdelta_token_ids\b/i, reason: "TB 4.1 vllm-deepseek-streaming solution leak" },
  { id: "tb41-freecad-impeller", re: /\bFreeCAD(?:Cmd)?\b|hub-to-blade|AttachmentOffset|Part::Feature|bore\/fillet/i, reason: "TB 4.1 freecad-impeller solution leak" },
  { id: "tb41-layout-diff", re: /\/tmp\/diff_eval\.py|multi-DB\s*\(ERP\/MES\/WMS\)/i, reason: "TB 4.1 layout/ERP solution leak" },
  { id: "tb2-nginx-pypi-hint", re: /\blimit_req_zone\b|\bvectorops\b|\/var\/www\/html\/hello\.html/i, reason: "TB 2.0 Core-12 task-specific solution leak" },
  { id: "pink-elephant-tool-prose", re: /NEVER\s+emit\s+fake\s+`\*\*Tool\s+Call:/i, reason: "Pink-elephant negative tool-call prompt bandaid" },
  { id: "keyword-tool-stripping", re: /\bisPureConversationalZeratulPrompt\b/, reason: "Brittle keyword-regex tool stripping (breaks KV cache & causes zero-tool hallucinations)" }
]

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "__tests__") continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full)
  }
  return out
}

const violations = []
for (const root of SCAN_ROOTS) {
  for (const file of walk(root)) {
    const rel = path.relative(REPO_ROOT, file)
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      for (const rule of FORBIDDEN_PATTERNS) {
        if (rule.re.test(lines[i])) {
          violations.push({ rel, line: i + 1, id: rule.id, reason: rule.reason, snippet: lines[i].trim().slice(0, 120) })
        }
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`[check:zeratul-cleanroom] FAILED (${violations.length} violation(s)):`)
  for (const v of violations) {
    console.error(`  ${v.rel}:${v.line} [${v.id}] ${v.reason}\n    ${v.snippet}`)
  }
  process.exit(1)
}

console.log("[check:zeratul-cleanroom] OK (0 benchmark solution leaks or prompt-bandaid regressions)")
