#!/usr/bin/env node
/**
 * Builds `apps/peon-site/public/` static assets for Peon M1:
 *   1. Copies `packages/peon/src/wasm/peon-core.wasm` -> `public/wasm/peon-core.wasm`
 *   2. Copies Psionic Sans / Mono fonts -> `public/fonts/`
 *   3. Packs curated OpenAgents files into single-frame Zstd `OARP1` (`public/demo/openagents-peon-demo.oarp1.zst`)
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SITE_ROOT = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(SITE_ROOT, "../..")

const INCLUDE_PREFIXES = [
  "README.md",
  "AGENTS.md",
  "package.json",
  "packages/peon/package.json",
  "packages/peon/src/",
  "apps/peon-site/package.json",
  "apps/peon-site/src/",
  "apps/peon-site/bootstrap/",
  "runtime/local/peon/",
  "runtime/local/mobile/zeratul-local-loop.coax",
  "runtime/local/kernels/",
  "docs/psionic/2026-12-29-peon-mvp-spec.md",
  "docs/psionic/2026-12-29-peon-tiny-browser-coding-agent-audit.md"
]

const TEXT_EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".coax", ".c", ".h", ".md", ".json", ".css", ".html", ".sh"])

function extractSymbols(relPath, content) {
  const syms = []
  const seen = new Set()
  for (const line of content.split("\n")) {
    if (syms.length >= 16) break
    const m =
      /^\s*export\s+(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line) ||
      /^([A-Za-z_][A-Za-z0-9_]*)\s*::\s*(?:struct|enum|\()/.exec(line) ||
      (relPath.endsWith(".md") ? /^#{1,2}\s+(.+)$/.exec(line) : null)
    const s = m?.[1]?.trim().slice(0, 48)
    if (s && !seen.has(s)) {
      seen.add(s)
      syms.push(s)
    }
  }
  return syms
}

function collectFiles() {
  const out = []
  const walk = (abs, rel) => {
    if (!fs.existsSync(abs)) return
    const st = fs.statSync(abs)
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(abs).sort()) {
        if (entry === "node_modules" || entry === "dist" || entry === ".vercel") continue
        walk(path.join(abs, entry), rel ? `${rel}/${entry}` : entry)
      }
      return
    }
    if (!st.isFile() || st.size > 256 * 1024) return
    const ext = path.extname(rel).toLowerCase()
    if (!TEXT_EXTS.has(ext)) return
    out.push({ path: rel, content: fs.readFileSync(abs, "utf8") })
  }
  for (const pref of INCLUDE_PREFIXES) {
    walk(path.join(REPO_ROOT, pref), pref.replace(/\/$/, ""))
  }
  return out.sort((a, b) => {
    const ea = path.extname(a.path)
    const eb = path.extname(b.path)
    if (ea !== eb) return ea < eb ? -1 : 1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })
}

function recentCommits() {
  try {
    const raw = execFileSync(
      "git",
      ["-C", REPO_ROOT, "log", "-n", "25", "--format=%h%x1f%cs%x1f%an%x1f%s"],
      { encoding: "utf8" }
    )
    return raw
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha = "", date = "", author = "", subject = ""] = line.split("\x1f")
        return { sha, date, author, subject, files: [] }
      })
  } catch {
    return []
  }
}

// 1. Copy peon-core.wasm
const wasmSrc = path.join(REPO_ROOT, "packages/peon/src/wasm/peon-core.wasm")
const wasmDst = path.join(SITE_ROOT, "public/wasm/peon-core.wasm")
fs.mkdirSync(path.dirname(wasmDst), { recursive: true })
fs.copyFileSync(wasmSrc, wasmDst)

// 2. Copy fonts
const fontSrcDir = path.join(REPO_ROOT, "apps/zeratul-site/public/fonts")
const fontDstDir = path.join(SITE_ROOT, "public/fonts")
fs.mkdirSync(fontDstDir, { recursive: true })
for (const fn of ["PsionicSans-Variable.woff2", "PsionicMono-Variable.woff2"]) {
  const src = path.join(fontSrcDir, fn)
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(fontDstDir, fn))
}

// 3. Build OARP1 + zstd -19 demo pack
const files = collectFiles()
const enc = new TextEncoder()
const chunks = []
const entries = []
let offset = 0
for (const f of files) {
  const bytes = enc.encode(f.content)
  entries.push({
    p: f.path,
    o: offset,
    n: bytes.byteLength,
    l: f.content.split("\n").length,
    s: extractSymbols(f.path, f.content)
  })
  chunks.push(bytes)
  offset += bytes.byteLength
}

const headSha = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
const header = {
  v: 1,
  repo: "OpenAgentsInc/openagents",
  branch: "main",
  commitSha: headSha,
  shortSha: headSha.slice(0, 10),
  commitDate: new Date().toISOString().slice(0, 10),
  recentCommits: recentCommits(),
  files: entries
}
const headerBytes = enc.encode(JSON.stringify(header))
const rawPack = new Uint8Array(12 + headerBytes.byteLength + offset)
rawPack.set(new Uint8Array([0x4f, 0x41, 0x52, 0x50, 0x31, 0x00, 0x00, 0x00]), 0)
new DataView(rawPack.buffer).setUint32(8, headerBytes.byteLength, true)
rawPack.set(headerBytes, 12)
let pos = 12 + headerBytes.byteLength
for (const ch of chunks) {
  rawPack.set(ch, pos)
  pos += ch.byteLength
}

const demoDst = path.join(SITE_ROOT, "public/demo/openagents-peon-demo.oarp1.zst")
fs.mkdirSync(path.dirname(demoDst), { recursive: true })
const tmpRaw = path.join(os.tmpdir(), `peon-demo-${process.pid}.oarp1`)
fs.writeFileSync(tmpRaw, rawPack)
try {
  execFileSync("zstd", ["-19", "-f", "-q", tmpRaw, "-o", demoDst])
} catch (err) {
  if (!fs.existsSync(demoDst)) {
    throw err
  }
  process.stdout.write("[peon-site] zstd CLI unavailable; keeping prebuilt public/demo/openagents-peon-demo.oarp1.zst\n")
} finally {
  fs.rmSync(tmpRaw, { force: true })
}

const zstSize = fs.statSync(demoDst).size
const wasmSize = fs.statSync(wasmDst).size
process.stdout.write(
  `[peon-site] Staged peon-core.wasm (${wasmSize} B) + demo pack (${files.length} files, ${rawPack.byteLength} B raw -> ${zstSize} B zst)\n`
)
