#!/usr/bin/env node
/**
 * Builds a single-frame Zstandard-compressed `OARP1` (OpenAgents Repo Pack v1)
 * bundle from the current `OpenAgentsInc/openagents` git HEAD for Psionic Code Mobile.
 *
 * Wire format (post `pmc_zstd_decompress`):
 *   [0..8)   Magic: "OARP1\0\0\0"
 *   [8..12)  headerLen: uint32 little-endian
 *   [12..12+H) UTF-8 JSON header { v: 1, repo, branch, commitSha, shortSha, commitDate, recentCommits, files }
 *   [12+H..) Concatenated UTF-8 file bytes sorted by (extension, path) for maximal Zstd cross-file compression
 *
 * Usage:
 *   node apps/psionic-mobile/scripts/build-mobile-repo-pack.mjs [--out /path/to/openagents-demo.oarp1.zst]
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoDir = path.resolve(__dirname, "../../..")

const TEXT_EXTS = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs",
  ".swift", ".c", ".h", ".m", ".mm", ".metal",
  ".coax", ".md", ".json", ".yaml", ".yml", ".toml",
  ".sh", ".py", ".sql", ".css", ".html", ".txt",
  ".kt", ".gradle", ".kts", ".rs", ".go"
])

const SKIP_BASENAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "Cargo.lock"
])

const CORE_EXACT_OR_PREFIXES = [
  "AGENTS.md",
  "README.md",
  "package.json",
  "apps/INVARIANTS.md",
  "apps/psionic-code/package.json",
  "apps/psionic-code/README.md",
  "apps/psionic-code/src/",
  "apps/psionic-mobile/package.json",
  "apps/psionic-mobile/ios/Bridge.h",
  "apps/psionic-mobile/ios/project.yml",
  "apps/psionic-mobile/ios/Sources/",
  "apps/psionic-mobile/native-zstd/",
  "apps/psionic-mobile/native-zealot/",
  "apps/psionic-mobile/native-dragoon/",
  "apps/psionic-mobile/native-qwen3/",
  "apps/psionic-mobile/native-voice/",
  "apps/psionic-mobile/src/",
  "apps/psionic-desktop/README.md",
  "apps/psionic-desktop/macos/Sources/",
  "apps/psionic-desktop/macos/Shaders/",
  "packages/agent/package.json",
  "packages/agent/src/",
  "packages/shared/package.json",
  "packages/shared/src/",
  "packages/coalesce/package.json",
  "packages/coalesce/src/",
  "packages/ui/package.json",
  "packages/ui/src/",
  "runtime/local/",
  "protocols/",
  "docs/mobile/",
  "docs/psionic/"
]

const MAX_FILE_BYTES = 256 * 1024
const MAX_TOTAL_RAW_BYTES = 48 * 1024 * 1024

function parseArgs(argv) {
  let outPath = path.join(repoDir, "apps/psionic-mobile/ios/Generated/DemoRepo/openagents-demo.oarp1.zst")
  let repoName = "OpenAgentsInc/openagents"
  let commitLimit = 60
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1]) {
      outPath = path.resolve(argv[++i])
    } else if (argv[i] === "--repo" && argv[i + 1]) {
      repoName = argv[++i]
    } else if (argv[i] === "--commits" && argv[i + 1]) {
      commitLimit = Math.max(1, Math.min(200, Number(argv[++i]) || 60))
    }
  }
  return { outPath, repoName, commitLimit }
}

function git(args) {
  return execFileSync("git", ["-C", repoDir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  })
}

function shouldIncludeFile(relPath) {
  const base = path.basename(relPath)
  if (SKIP_BASENAMES.has(base)) return false
  if (
    relPath.includes("/__tests__/") ||
    relPath.includes("/tests/") ||
    relPath.includes("/fixtures/") ||
    relPath.includes("/Generated/") ||
    relPath.endsWith(".test.ts") ||
    relPath.endsWith(".test.tsx") ||
    relPath.endsWith(".spec.ts") ||
    relPath.endsWith(".snap") ||
    relPath.endsWith(".min.js")
  ) {
    return false
  }
  const ext = path.extname(relPath).toLowerCase()
  if (!TEXT_EXTS.has(ext) && base !== "Makefile" && base !== "Dockerfile") {
    return false
  }
  return CORE_EXACT_OR_PREFIXES.some((p) => relPath === p || relPath.startsWith(p))
}

function extractSymbols(relPath, text) {
  const ext = path.extname(relPath).toLowerCase()
  const out = []
  const seen = new Set()
  const push = (sym) => {
    const clean = sym.trim()
    if (!clean || clean.length > 64 || seen.has(clean)) return
    seen.add(clean)
    out.push(clean)
  }

  let regexes = []
  if (ext === ".swift") {
    regexes = [
      /^\s*(?:public|internal|private|fileprivate|open|final|indirect|nonisolated)?\s*(?:class|struct|enum|protocol|actor|extension)\s+([A-Za-z_][A-Za-z0-9_]*)/gm,
      /^\s*(?:public|internal|open|static|class|nonisolated)?\s*func\s+([A-Za-z_][A-Za-z0-9_]*)/gm
    ]
  } else if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".mjs") {
    regexes = [
      /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm
    ]
  } else if (ext === ".coax") {
    regexes = [
      /^\s*(?:export\s+)?(?:fn|proc|struct|type|authority|effect|const)\s+([A-Za-z_][A-Za-z0-9_]*)/gm
    ]
  } else if (ext === ".c" || ext === ".h" || ext === ".m" || ext === ".metal") {
    regexes = [
      /^(?:static\s+)?(?:inline\s+)?(?:kernel\s+|vertex\s+|fragment\s+)?[A-Za-z_][A-Za-z0-9_*\s]{1,48}\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm
    ]
  } else if (ext === ".md") {
    regexes = [/^#{1,2}\s+([^\n#]{3,60})/gm]
  }

  for (const re of regexes) {
    let m
    while ((m = re.exec(text)) !== null) {
      push(m[1])
      if (out.length >= 16) return out
    }
  }
  return out
}

function collectRecentCommits(limit) {
  const raw = git([
    "log",
    `-n${limit}`,
    "--date=short",
    "--name-only",
    "--pretty=format:===COMMIT===%n%h%x1f%ad%x1f%an%x1f%s"
  ])
  const blocks = raw.split("===COMMIT===\n").filter(Boolean)
  const commits = []
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) continue
    const [sha, date, author, ...subjParts] = lines[0].split("\x1f")
    const subject = subjParts.join(" ").slice(0, 140)
    const files = lines.slice(1).slice(0, 8)
    commits.push({
      sha: sha || "",
      date: date || "",
      author: (author || "").slice(0, 32),
      subject,
      files
    })
  }
  return commits
}

function main() {
  const { outPath, repoName, commitLimit } = parseArgs(process.argv.slice(2))
  const commitSha = git(["rev-parse", "HEAD"]).trim()
  const shortSha = commitSha.slice(0, 10)
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]).trim() || "main"
  const commitDate = git(["log", "-1", "--format=%cI"]).trim()
  const recentCommits = collectRecentCommits(commitLimit)

  const tracked = git(["ls-files"]).split("\n").filter(Boolean)
  const selected = tracked.filter(shouldIncludeFile)

  // Sort by (extension, path) to maximize cross-file Zstandard match density
  selected.sort((a, b) => {
    const ea = path.extname(a).toLowerCase()
    const eb = path.extname(b).toLowerCase()
    if (ea !== eb) return ea < eb ? -1 : 1
    return a < b ? -1 : a > b ? 1 : 0
  })

  const fileEntries = []
  const payloadChunks = []
  let payloadOffset = 0
  let totalLines = 0

  for (const relPath of selected) {
    const absPath = path.join(repoDir, relPath)
    let stat
    try {
      stat = fs.statSync(absPath)
    } catch {
      continue
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue
    const buf = fs.readFileSync(absPath)
    // Skip binary files containing NUL bytes
    if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) continue
    if (payloadOffset + buf.length > MAX_TOTAL_RAW_BYTES) break

    const text = buf.toString("utf8")
    const lines = text.length === 0 ? 0 : text.split("\n").length
    const symbols = extractSymbols(relPath, text)
    totalLines += lines

    fileEntries.push({
      p: relPath,
      o: payloadOffset,
      n: buf.length,
      l: lines,
      s: symbols
    })
    payloadChunks.push(buf)
    payloadOffset += buf.length
  }

  const headerObj = {
    v: 1,
    repo: repoName,
    branch,
    commitSha,
    shortSha,
    commitDate,
    recentCommits,
    files: fileEntries
  }
  const headerBuf = Buffer.from(JSON.stringify(headerObj), "utf8")
  const magicBuf = Buffer.from([0x4f, 0x41, 0x52, 0x50, 0x31, 0x00, 0x00, 0x00]) // "OARP1\0\0\0"
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32LE(headerBuf.length, 0)

  const rawPack = Buffer.concat([magicBuf, lenBuf, headerBuf, ...payloadChunks])

  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  const tmpRaw = path.join(os.tmpdir(), `oarp1-${process.pid}-${Date.now()}.oarp1`)
  fs.writeFileSync(tmpRaw, rawPack)
  try {
    // Use single-frame zstd -19 (includes XXH64 checksum by default) for native pmc_zstd_decompress
    execFileSync("zstd", ["-19", "-q", "-f", tmpRaw, "-o", outPath])
  } finally {
    try {
      fs.unlinkSync(tmpRaw)
    } catch {}
  }

  const zstSize = fs.statSync(outPath).size
  const ratio = (rawPack.length / Math.max(1, zstSize)).toFixed(2)
  console.log(
    `Built OARP1 pack: ${outPath}\n` +
      `  repo=${repoName}@${shortSha} (${branch}) commits=${recentCommits.length}\n` +
      `  files=${fileEntries.length} lines=${totalLines.toLocaleString()} raw=${(rawPack.length / 1024 / 1024).toFixed(2)} MiB -> zstd=${(zstSize / 1024 / 1024).toFixed(2)} MiB (${ratio}x)`
  )
}

main()
