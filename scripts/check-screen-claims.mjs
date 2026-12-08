#!/usr/bin/env node
/**
 * Maps a git diff (or explicit file list) to touched UI screens using
 * `docs/design/screens/screen-paths.json` and warns when another open project
 * claim names any of the same screens.
 *
 * Warning only (exits 0 on overlap): releases are never blocked by anything
 * except a regression.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..")
const DEFAULT_MAP_PATH = path.join(REPO_ROOT, "docs/design/screens/screen-paths.json")

export const loadScreenPathMap = (mapPath = DEFAULT_MAP_PATH) =>
  JSON.parse(fs.readFileSync(mapPath, "utf8"))

const globToRegExp = (pattern) => {
  let out = "^"
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === "*" && pattern[i + 1] === "*") {
      out += ".*"
      i += 1
      if (pattern[i + 1] === "/") i += 1
    } else if (ch === "*") {
      out += "[^/]*"
    } else if ("+.?^${}()|[]\\".includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  out += "$"
  return new RegExp(out)
}

export const screensForFiles = (files, pathMap = loadScreenPathMap()) => {
  const known = new Set(pathMap.screens ?? [])
  const compiled = (pathMap.rules ?? []).map((rule) => ({
    re: globToRegExp(rule.pattern),
    screens: rule.screens
  }))
  const touched = new Set()

  for (const rawFile of files) {
    const rel = String(rawFile).trim().replace(/^\.?\//, "").replace(/\\/g, "/")
    if (!rel) continue

    const invMatch = /^docs\/design\/screens\/([a-z0-9-]+)\.md$/.exec(rel)
    if (invMatch && known.has(invMatch[1])) {
      touched.add(invMatch[1])
    }

    for (const rule of compiled) {
      if (rule.re.test(rel)) {
        for (const sc of rule.screens) touched.add(sc)
      }
    }
  }

  return [...touched].sort()
}

export const parseClaimScreens = (raw) =>
  String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)

export const findScreenClaimConflicts = ({ touchedScreens, claims, selfName = "" }) => {
  const touchedSet = new Set(touchedScreens)
  if (touchedSet.size === 0) return []
  const me = String(selfName ?? "").trim()
  const conflicts = []

  for (const item of claims) {
    if (!item || typeof item !== "object") continue
    const status = String(item.status ?? "open")
    if (status === "resolved" || status === "closed") continue
    const holder = String(item.claimed_by ?? item.claimedBy ?? "").trim()
    if (!holder || (me && holder === me)) continue
    const claimedScreens = parseClaimScreens(item.claimed_screen ?? item.claimedScreen ?? "")
    const overlap = claimedScreens.filter((sc) => touchedSet.has(sc))
    if (overlap.length > 0) {
      conflicts.push({
        slug: String(item.slug ?? item.alias ?? "unknown"),
        holder,
        screens: overlap
      })
    }
  }

  return conflicts
}

const readGitChangedFiles = (baseRef) => {
  try {
    const out = execFileSync(
      "git",
      baseRef ? ["diff", "--name-only", baseRef] : ["diff", "--name-only", "HEAD"],
      { cwd: REPO_ROOT, encoding: "utf8", timeout: 8_000, stdio: ["ignore", "pipe", "ignore"] }
    )
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

const readOpenClaims = ({ claimsJsonPath, projectSlug }) => {
  if (claimsJsonPath) {
    const parsed = JSON.parse(fs.readFileSync(claimsJsonPath, "utf8"))
    return Array.isArray(parsed) ? parsed : (parsed.items ?? [])
  }

  const cliCandidates = [
    path.join(REPO_ROOT, "apps/cli/bin/openagents"),
    path.join(REPO_ROOT, "bin/openagents")
  ]
  const bin = cliCandidates.find((p) => fs.existsSync(p))
  if (!bin) return []

  try {
    const args = ["project", "list", "--json"]
    if (projectSlug) args.push("--project", projectSlug)
    const raw = execFileSync(bin, args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 8_000,
      stdio: ["ignore", "pipe", "ignore"]
    })
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : (parsed.items ?? [])
  } catch {
    return []
  }
}

export const runCheckScreenClaimsCli = (argv = process.argv.slice(2), io = { out: process.stdout, err: process.stderr }) => {
  let baseRef = ""
  let claimsJsonPath = ""
  let selfName = process.env.OA_AGENT_NAME ?? ""
  let projectSlug = ""
  const explicitFiles = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--base") {
      baseRef = argv[++i] ?? ""
    } else if (arg === "--claims-json") {
      claimsJsonPath = argv[++i] ?? ""
    } else if (arg === "--by") {
      selfName = argv[++i] ?? ""
    } else if (arg === "--project") {
      projectSlug = argv[++i] ?? ""
    } else if (arg === "--files") {
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        explicitFiles.push(argv[++i])
      }
    } else if (arg === "--help" || arg === "-h") {
      io.out.write(
        "Usage: node scripts/check-screen-claims.mjs [--base REF] [--files PATH...] [--by AGENT] [--project SLUG] [--claims-json FILE]\n"
      )
      return 0
    } else if (!arg.startsWith("--")) {
      explicitFiles.push(arg)
    } else {
      io.err.write(`Unknown option: ${arg}\n`)
      return 2
    }
  }

  const files = explicitFiles.length > 0 ? explicitFiles : readGitChangedFiles(baseRef || "origin/main")
  const touchedScreens = screensForFiles(files)
  io.out.write(
    touchedScreens.length > 0
      ? `screens touched: ${touchedScreens.join(", ")}\n`
      : "screens touched: (none)\n"
  )

  if (touchedScreens.length === 0) return 0

  const claims = readOpenClaims({ claimsJsonPath, projectSlug })
  const conflicts = findScreenClaimConflicts({ touchedScreens, claims, selfName })
  for (const c of conflicts) {
    io.err.write(
      `warning: screen "${c.screens.join(", ")}" is also claimed by ${c.holder} on ${c.slug}\n`
    )
  }
  return 0
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  process.exitCode = runCheckScreenClaimsCli()
}
