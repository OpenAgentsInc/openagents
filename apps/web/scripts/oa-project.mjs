#!/usr/bin/env node
/**
 * OpenAgents Programmatic Project & Autonomous Control CLI (`oa-project`).
 *
 * Inspect and control OpenAgents Projects v2 workspaces, specs, memory,
 * guardrails, routines, coordinator messages, threads, and overnight
 * autonomous waves directly from the terminal.
 *
 * Auth resolution (secrets are NEVER printed):
 *   1. `--origin <url>` or `OA_CONTROL_PLANE_ORIGIN` / `OA_DESKTOP_ORIGIN`
 *      (falls back to `~/.openagents/desktop-bridge/bridge.env`, default `https://openagents.com`)
 *   2. Credentials:
 *      - `OA_DESKTOP_TOKEN` (`Authorization: Bearer <token>`)
 *      - `OA_SESSION_COOKIE` (`Cookie: oa_session=<value>`)
 *      - `~/.openagents/desktop-bridge/bridge.env` (`OA_DESKTOP_TOKEN` or `OA_SESSION_COOKIE`)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { executeConnectorsCommand, parseConnectorsCommand } from "./oa-project-connectors.mjs"

export const DEFAULT_ORIGIN = "https://openagents.com"
export const DEFAULT_BRIDGE_ENV_REL = path.join(".openagents", "desktop-bridge", "bridge.env")

const VALID_TARGETS = new Set(["cloud", "desktop"])
const VALID_EFFORTS = new Set(["low", "medium", "high"])
const TRIAGE_ORDER = ["waiting_on_user", "working", "ready_for_review", "idle", "resolved"]

export const parseEnvFile = (filePath) => {
  const out = {}
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    for (const line of raw.split(/\r?\n/)) {
      let trimmed = line.trim()
      if (!trimmed || trimmed.startsWith("#")) continue
      if (trimmed.startsWith("export ")) {
        trimmed = trimmed.slice("export ".length).trim()
      }
      const eq = trimmed.indexOf("=")
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      let val = trimmed.slice(eq + 1).trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1)
      }
      if (key) out[key] = val
    }
  } catch {
    // Missing or unreadable bridge.env is non-fatal when env vars are set.
  }
  return out
}

const normalizeSessionCookie = (raw) => {
  const trimmed = String(raw || "").trim()
  if (!trimmed) return ""
  if (/(?:^|;\s*)oa_session=/.test(trimmed)) {
    return trimmed
  }
  return `oa_session=${trimmed}`
}

const normalizeOrigin = (raw) => {
  const cleaned = String(raw || DEFAULT_ORIGIN).trim().replace(/\/+$/, "")
  if (!/^https?:\/\/[^/\s]+/i.test(cleaned)) {
    throw new Error(`Invalid origin URL: "${cleaned}". Expected http:// or https:// URL.`)
  }
  return cleaned
}

const redactAuthText = (text, auth) => {
  let out = String(text ?? "")
  const secrets = []
  if (auth && auth.headers) {
    if (typeof auth.headers.authorization === "string") {
      const bare = auth.headers.authorization.replace(/^Bearer\s+/i, "").trim()
      if (bare.length >= 4) secrets.push(bare)
      secrets.push(auth.headers.authorization)
    }
    if (typeof auth.headers.cookie === "string") {
      const bare = auth.headers.cookie.replace(/(?:^|;\s*)oa_session=/, "").trim()
      if (bare.length >= 4) secrets.push(bare)
      secrets.push(auth.headers.cookie)
    }
  }
  for (const secret of secrets) {
    if (secret) {
      out = out.split(secret).join("[REDACTED]")
    }
  }
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
  out = out.replace(/\b(oa_session=)[^\s;,"']+/gi, "$1[REDACTED]")
  return out
}

export const resolveAuthConfig = (opts = {}) => {
  const env = opts.env ?? process.env
  const envFile =
    opts.envFile ?? path.join(os.homedir(), DEFAULT_BRIDGE_ENV_REL)
  const fileVars = parseEnvFile(envFile)

  const origin = normalizeOrigin(
    opts.origin ||
      env.OA_CONTROL_PLANE_ORIGIN ||
      env.OA_DESKTOP_ORIGIN ||
      fileVars.OA_CONTROL_PLANE_ORIGIN ||
      fileVars.OA_DESKTOP_ORIGIN ||
      DEFAULT_ORIGIN
  )

  const envToken = String(env.OA_DESKTOP_TOKEN || "").trim()
  if (envToken) {
    return {
      origin,
      authKind: "bearer",
      source: "env:OA_DESKTOP_TOKEN",
      headers: { authorization: `Bearer ${envToken}` }
    }
  }

  const envCookie = normalizeSessionCookie(env.OA_SESSION_COOKIE)
  if (envCookie) {
    return {
      origin,
      authKind: "cookie",
      source: "env:OA_SESSION_COOKIE",
      headers: { cookie: envCookie }
    }
  }

  const fileToken = String(fileVars.OA_DESKTOP_TOKEN || "").trim()
  if (fileToken) {
    return {
      origin,
      authKind: "bearer",
      source: "bridge.env:OA_DESKTOP_TOKEN",
      headers: { authorization: `Bearer ${fileToken}` }
    }
  }

  const fileCookie = normalizeSessionCookie(fileVars.OA_SESSION_COOKIE)
  if (fileCookie) {
    return {
      origin,
      authKind: "cookie",
      source: "bridge.env:OA_SESSION_COOKIE",
      headers: { cookie: fileCookie }
    }
  }

  throw new Error(
    "No OpenAgents credentials found. Set OA_DESKTOP_TOKEN or OA_SESSION_COOKIE, or configure ~/.openagents/desktop-bridge/bridge.env."
  )
}

export const usageText = () =>
  [
    "OpenAgents Project & Autonomous Control CLI (oa-project)",
    "",
    "Usage:",
    "  oa-project list [--team-id ID] [--include-archived] [--origin URL] [--json]",
    "  oa-project status <projectId> [--origin URL] [--json]",
    "  oa-project update <projectId> [--goal TEXT] [--instructions-file PATH] [--memory-file PATH]",
    "             [--plan-before-start true|false] [--max-threads N]",
    "             [--allowed-paths a,b] [--forbidden-paths c,d]",
    "             [--max-fix-iterations N] [--daily-budget-usd N]",
    "             [--pause | --resume] [--origin URL] [--json]",
    "  oa-project sync-spec <projectId> <markdown-file> [--title TITLE] [--folder Specs]",
    "             [--pin | --unpin] [--id ITEM_ID] [--origin URL] [--json]",
    "  oa-project routine list <projectId> [--origin URL] [--json]",
    "  oa-project routine upsert <projectId> --name NAME --schedule LABEL [--cron EXPR]",
    "             [--timezone TZ] (--prompt TEXT | --prompt-file PATH)",
    "             [--enabled true|false] [--id ID] [--origin URL] [--json]",
    "  oa-project routine enable <projectId> <routineId> [--origin URL] [--json]",
    "  oa-project routine disable <projectId> <routineId> [--origin URL] [--json]",
    "  oa-project routine run <projectId> <routineId> [--origin URL] [--json]",
    "  oa-project message <projectId> <text> [--skip-plan] [--target cloud|desktop]",
    "             [--host-id ID] [--origin URL] [--json]",
    "  oa-project spawn <projectId> --title TITLE (--prompt TEXT | --prompt-file PATH)",
    "             [--branch NAME] [--target cloud|desktop] [--host-id ID]",
    "             [--effort low|medium|high] [--origin URL] [--json]",
    "  oa-project launch-wave <projectId> --issues 14155,14163,14154",
    "             [--repo OpenAgentsInc/openagents] [--target cloud|desktop]",
    "             [--branch-prefix oa/psionic] [--host-id ID]",
    "             [--effort low|medium|high] [--origin URL] [--json]",
    "  oa-project connectors auth <provider> [--owner-scope account|team|project] [--owner-id ID]",
    "             [--access-mode read_write|read_only|approval_gated_write] [--return-to PATH] [--origin URL] [--json]",
    "  oa-project connectors browse <connectionId> [--parent-id ID] [--drive-id ID] [--query TEXT] [--origin URL] [--json]",
    "  oa-project connectors mount --scope account|team|project --scope-id ID --connection ID",
    "             --provider google_drive --alias SLUG --folder-id ID [--folder-name NAME]",
    "             [--drive-id ID] [--visibility private|team|public]",
    "             [--access-mode read_write|read_only|approval_gated_write]",
    "             [--sync-mode bidirectional|pull_only|mcp_only] [--origin URL] [--json]",
    "  oa-project connectors list (--project ID [--effective] | --scope account|team|project --scope-id ID) [--origin URL] [--json]",
    "  oa-project connectors sync <mountId> [--origin URL] [--json]",
    "  oa-project connectors files <mountId> [--mode live|synced] [--folder-id ID] [--query TEXT] [--origin URL] [--json]",
    "  oa-project connectors override --project ID --mount TEAM_MOUNT_ID (--enable | --disable) [--origin URL] [--json]",
    "  oa-project connectors unmount --scope account|team|project --scope-id ID <mountId> [--origin URL] [--json]",
    ""
  ].join("\n")

const parseBoolFlag = (raw, flagName) => {
  const norm = String(raw ?? "").trim().toLowerCase()
  if (norm === "true" || norm === "1" || norm === "yes") return true
  if (norm === "false" || norm === "0" || norm === "no") return false
  throw new Error(`Invalid boolean for ${flagName}: "${raw}" (expected true or false).`)
}

const parsePositiveIntFlag = (raw, flagName) => {
  const trimmed = String(raw ?? "").trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid integer for ${flagName}: "${raw}" (expected a positive integer).`)
  }
  const n = Number(trimmed)
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`Invalid integer for ${flagName}: "${raw}" (expected >= 1).`)
  }
  return n
}

const parseNonNegativeNumberFlag = (raw, flagName) => {
  const trimmed = String(raw ?? "").trim().replace(/^\$/, "")
  if (!trimmed) {
    throw new Error(`Invalid number for ${flagName}: "${raw}".`)
  }
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid number for ${flagName}: "${raw}" (expected a non-negative number).`)
  }
  return n
}

export const parseCsvList = (raw) =>
  String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

export const parseIssueNumbers = (raw) => {
  const items = Array.isArray(raw) ? raw : String(raw ?? "").split(",")
  const seen = new Set()
  const out = []
  for (const entry of items) {
    const cleaned = String(entry ?? "").trim().replace(/^#/, "")
    if (!cleaned) continue
    if (!/^\d+$/.test(cleaned)) {
      throw new Error(`Invalid issue number: "${entry}" (expected positive integers like 14155,14163).`)
    }
    const num = Number(cleaned)
    if (!Number.isSafeInteger(num) || num <= 0) {
      throw new Error(`Invalid issue number: "${entry}".`)
    }
    if (!seen.has(num)) {
      seen.add(num)
      out.push(num)
    }
  }
  return out
}

const VALUE_FLAGS = new Set([
  "--origin",
  "--team-id",
  "--goal",
  "--instructions-file",
  "--memory-file",
  "--plan-before-start",
  "--max-threads",
  "--allowed-paths",
  "--forbidden-paths",
  "--max-fix-iterations",
  "--daily-budget-usd",
  "--title",
  "--folder",
  "--id",
  "--name",
  "--schedule",
  "--cron",
  "--timezone",
  "--prompt",
  "--prompt-file",
  "--enabled",
  "--target",
  "--host-id",
  "--branch",
  "--effort",
  "--issues",
  "--repo",
  "--branch-prefix",
  "--owner-scope",
  "--owner-id",
  "--access-mode",
  "--return-to",
  "--parent-id",
  "--drive-id",
  "--query",
  "--scope",
  "--scope-id",
  "--connection",
  "--provider",
  "--alias",
  "--folder-id",
  "--folder-name",
  "--visibility",
  "--sync-mode",
  "--project",
  "--mode",
  "--mount"
])

const BOOL_SWITCHES = new Set([
  "--json",
  "--help",
  "-h",
  "--include-archived",
  "--pause",
  "--resume",
  "--pin",
  "--unpin",
  "--skip-plan",
  "--effective",
  "--enable",
  "--disable"
])

const tokenizeArgv = (argv) => {
  const positionals = []
  const flags = {}
  const setFlags = new Set()

  for (let i = 0; i < argv.length; i += 1) {
    const tok = String(argv[i])
    if (tok === "--") {
      for (let j = i + 1; j < argv.length; j += 1) {
        positionals.push(String(argv[j]))
      }
      break
    }
    if (tok === "-h" || tok === "--help") {
      flags["--help"] = true
      setFlags.add("--help")
      continue
    }
    if (tok.startsWith("--")) {
      const eqIdx = tok.indexOf("=")
      const name = eqIdx > 0 ? tok.slice(0, eqIdx) : tok
      const eqVal = eqIdx > 0 ? tok.slice(eqIdx + 1) : undefined

      if (BOOL_SWITCHES.has(name)) {
        if (eqVal !== undefined) {
          flags[name] = parseBoolFlag(eqVal, name)
        } else {
          flags[name] = true
        }
        setFlags.add(name)
        continue
      }

      if (VALUE_FLAGS.has(name)) {
        let val = eqVal
        if (val === undefined) {
          if (i + 1 >= argv.length) {
            throw new Error(`Missing value for ${name}.`)
          }
          val = String(argv[++i])
        }
        flags[name] = val
        setFlags.add(name)
        continue
      }

      throw new Error(`Unknown option: ${name}`)
    }
    positionals.push(tok)
  }

  return { positionals, flags, setFlags }
}

export const parseCliArgs = (argv) => {
  const { positionals, flags, setFlags } = tokenizeArgv(argv)
  const origin = typeof flags["--origin"] === "string" ? flags["--origin"].trim() : undefined
  const asJson = flags["--json"] === true

  if (flags["--help"] === true || positionals.length === 0) {
    return { kind: "help", origin, asJson }
  }

  const command = positionals[0]

  if (command === "list") {
    return {
      kind: "list",
      origin,
      asJson,
      teamId: typeof flags["--team-id"] === "string" ? flags["--team-id"].trim() || undefined : undefined,
      includeArchived: flags["--include-archived"] === true
    }
  }

  if (command === "status") {
    const projectId = (positionals[1] || "").trim()
    if (!projectId) {
      throw new Error("status requires <projectId>.")
    }
    return { kind: "status", projectId, origin, asJson }
  }

  if (command === "update") {
    const projectId = (positionals[1] || "").trim()
    if (!projectId) {
      throw new Error("update requires <projectId>.")
    }
    if (flags["--pause"] === true && flags["--resume"] === true) {
      throw new Error("Cannot pass both --pause and --resume together.")
    }
    const planBeforeStart = setFlags.has("--plan-before-start")
      ? parseBoolFlag(flags["--plan-before-start"], "--plan-before-start")
      : undefined
    const maxThreads = setFlags.has("--max-threads")
      ? parsePositiveIntFlag(flags["--max-threads"], "--max-threads")
      : undefined
    const allowedPaths = setFlags.has("--allowed-paths")
      ? parseCsvList(flags["--allowed-paths"])
      : undefined
    const forbiddenPaths = setFlags.has("--forbidden-paths")
      ? parseCsvList(flags["--forbidden-paths"])
      : undefined
    const maxFixIterations = setFlags.has("--max-fix-iterations")
      ? parsePositiveIntFlag(flags["--max-fix-iterations"], "--max-fix-iterations")
      : undefined
    const dailyBudgetUsd = setFlags.has("--daily-budget-usd")
      ? parseNonNegativeNumberFlag(flags["--daily-budget-usd"], "--daily-budget-usd")
      : undefined
    const paused =
      flags["--pause"] === true ? true : flags["--resume"] === true ? false : undefined

    const goal = setFlags.has("--goal") ? String(flags["--goal"]) : undefined
    const instructionsFile = setFlags.has("--instructions-file")
      ? String(flags["--instructions-file"]).trim()
      : undefined
    const memoryFile = setFlags.has("--memory-file")
      ? String(flags["--memory-file"]).trim()
      : undefined

    const hasAnyUpdate =
      goal !== undefined ||
      instructionsFile !== undefined ||
      memoryFile !== undefined ||
      planBeforeStart !== undefined ||
      maxThreads !== undefined ||
      allowedPaths !== undefined ||
      forbiddenPaths !== undefined ||
      maxFixIterations !== undefined ||
      dailyBudgetUsd !== undefined ||
      paused !== undefined

    if (!hasAnyUpdate) {
      throw new Error("update requires at least one setting flag (e.g. --goal, --memory-file, --pause).")
    }

    return {
      kind: "update",
      projectId,
      goal,
      instructionsFile,
      memoryFile,
      planBeforeStart,
      maxThreads,
      allowedPaths,
      forbiddenPaths,
      maxFixIterations,
      dailyBudgetUsd,
      paused,
      origin,
      asJson
    }
  }

  if (command === "sync-spec") {
    const projectId = (positionals[1] || "").trim()
    const filePath = (positionals[2] || "").trim()
    if (!projectId || !filePath) {
      throw new Error("sync-spec requires <projectId> <markdown-file>.")
    }
    if (flags["--pin"] === true && flags["--unpin"] === true) {
      throw new Error("Cannot pass both --pin and --unpin together.")
    }
    const pinned =
      flags["--pin"] === true ? true : flags["--unpin"] === true ? false : undefined
    return {
      kind: "sync-spec",
      projectId,
      filePath,
      title: setFlags.has("--title") ? String(flags["--title"]).trim() : undefined,
      folder: setFlags.has("--folder")
        ? String(flags["--folder"]).trim() || "Specs"
        : "Specs",
      id: setFlags.has("--id") ? String(flags["--id"]).trim() || undefined : undefined,
      pinned,
      origin,
      asJson
    }
  }

  if (command === "routine") {
    const sub = (positionals[1] || "").trim()
    if (!sub) {
      throw new Error("routine requires a subcommand: list | upsert | enable | disable | run.")
    }

    if (sub === "list") {
      const projectId = (positionals[2] || "").trim()
      if (!projectId) throw new Error("routine list requires <projectId>.")
      return { kind: "routine-list", projectId, origin, asJson }
    }

    if (sub === "upsert") {
      const projectId = (positionals[2] || "").trim()
      if (!projectId) throw new Error("routine upsert requires <projectId>.")
      const name = setFlags.has("--name") ? String(flags["--name"]).trim() : ""
      if (!name) throw new Error("routine upsert requires --name NAME.")
      const schedule = setFlags.has("--schedule") ? String(flags["--schedule"]).trim() : undefined
      const cron = setFlags.has("--cron") ? String(flags["--cron"]).trim() : undefined
      const timezone = setFlags.has("--timezone") ? String(flags["--timezone"]).trim() : undefined
      const prompt = setFlags.has("--prompt") ? String(flags["--prompt"]) : undefined
      const promptFile = setFlags.has("--prompt-file")
        ? String(flags["--prompt-file"]).trim()
        : undefined
      if (!prompt && !promptFile) {
        throw new Error("routine upsert requires --prompt TEXT or --prompt-file PATH.")
      }
      if (prompt && promptFile) {
        throw new Error("Pass either --prompt or --prompt-file, not both.")
      }
      const enabled = setFlags.has("--enabled")
        ? parseBoolFlag(flags["--enabled"], "--enabled")
        : undefined
      const id = setFlags.has("--id") ? String(flags["--id"]).trim() || undefined : undefined
      return {
        kind: "routine-upsert",
        projectId,
        id,
        name,
        schedule,
        cron,
        timezone,
        prompt,
        promptFile,
        enabled,
        origin,
        asJson
      }
    }

    if (sub === "enable" || sub === "disable") {
      const projectId = (positionals[2] || "").trim()
      const routineId = (positionals[3] || "").trim()
      if (!projectId || !routineId) {
        throw new Error(`routine ${sub} requires <projectId> <routineId>.`)
      }
      return {
        kind: "routine-toggle",
        projectId,
        routineId,
        enabled: sub === "enable",
        origin,
        asJson
      }
    }

    if (sub === "run") {
      const projectId = (positionals[2] || "").trim()
      const routineId = (positionals[3] || "").trim()
      if (!projectId || !routineId) {
        throw new Error("routine run requires <projectId> <routineId>.")
      }
      return {
        kind: "routine-run",
        projectId,
        routineId,
        origin,
        asJson
      }
    }

    throw new Error(`Unknown routine subcommand: "${sub}" (expected list, upsert, enable, disable, run).`)
  }

  if (command === "connectors") {
    return parseConnectorsCommand(positionals, flags, setFlags, origin, asJson)
  }

  if (command === "message") {
    const projectId = (positionals[1] || "").trim()
    const text = positionals.slice(2).join(" ").trim()
    if (!projectId || !text) {
      throw new Error("message requires <projectId> <text>.")
    }
    const target = setFlags.has("--target") ? String(flags["--target"]).trim().toLowerCase() : undefined
    if (target !== undefined && !VALID_TARGETS.has(target)) {
      throw new Error(`Invalid --target "${target}" (expected cloud or desktop).`)
    }
    const hostId = setFlags.has("--host-id") ? String(flags["--host-id"]).trim() || undefined : undefined
    return {
      kind: "message",
      projectId,
      text,
      skipPlan: flags["--skip-plan"] === true,
      target,
      hostId,
      origin,
      asJson
    }
  }

  if (command === "spawn") {
    const projectId = (positionals[1] || "").trim()
    if (!projectId) {
      throw new Error("spawn requires <projectId>.")
    }
    const title = setFlags.has("--title") ? String(flags["--title"]).trim() : ""
    if (!title) {
      throw new Error("spawn requires --title TITLE.")
    }
    const prompt = setFlags.has("--prompt") ? String(flags["--prompt"]) : undefined
    const promptFile = setFlags.has("--prompt-file")
      ? String(flags["--prompt-file"]).trim()
      : undefined
    if (!prompt && !promptFile) {
      throw new Error("spawn requires --prompt TEXT or --prompt-file PATH.")
    }
    if (prompt && promptFile) {
      throw new Error("Pass either --prompt or --prompt-file, not both.")
    }
    const target = setFlags.has("--target") ? String(flags["--target"]).trim().toLowerCase() : undefined
    if (target !== undefined && !VALID_TARGETS.has(target)) {
      throw new Error(`Invalid --target "${target}" (expected cloud or desktop).`)
    }
    const effort = setFlags.has("--effort") ? String(flags["--effort"]).trim().toLowerCase() : undefined
    if (effort !== undefined && !VALID_EFFORTS.has(effort)) {
      throw new Error(`Invalid --effort "${effort}" (expected low, medium, or high).`)
    }
    const branch = setFlags.has("--branch") ? String(flags["--branch"]).trim() || undefined : undefined
    const hostId = setFlags.has("--host-id") ? String(flags["--host-id"]).trim() || undefined : undefined
    return {
      kind: "spawn",
      projectId,
      title,
      prompt,
      promptFile,
      branch,
      target,
      hostId,
      effort,
      origin,
      asJson
    }
  }

  if (command === "launch-wave") {
    const projectId = (positionals[1] || "").trim()
    if (!projectId) {
      throw new Error("launch-wave requires <projectId>.")
    }
    if (!setFlags.has("--issues")) {
      throw new Error("launch-wave requires --issues 14155,14163,...")
    }
    const issues = parseIssueNumbers(flags["--issues"])
    if (issues.length === 0) {
      throw new Error("launch-wave requires at least one valid issue number in --issues.")
    }
    const repo = setFlags.has("--repo")
      ? String(flags["--repo"]).trim() || "OpenAgentsInc/openagents"
      : "OpenAgentsInc/openagents"
    const branchPrefix = setFlags.has("--branch-prefix")
      ? String(flags["--branch-prefix"]).trim() || "oa/wave"
      : "oa/wave"
    const target = setFlags.has("--target") ? String(flags["--target"]).trim().toLowerCase() : undefined
    if (target !== undefined && !VALID_TARGETS.has(target)) {
      throw new Error(`Invalid --target "${target}" (expected cloud or desktop).`)
    }
    const effort = setFlags.has("--effort") ? String(flags["--effort"]).trim().toLowerCase() : undefined
    if (effort !== undefined && !VALID_EFFORTS.has(effort)) {
      throw new Error(`Invalid --effort "${effort}" (expected low, medium, or high).`)
    }
    const hostId = setFlags.has("--host-id") ? String(flags["--host-id"]).trim() || undefined : undefined
    return {
      kind: "launch-wave",
      projectId,
      issues,
      repo,
      branchPrefix,
      target,
      hostId,
      effort,
      origin,
      asJson
    }
  }

  return { kind: "unknown", command, origin, asJson }
}

export const buildWavePrompts = (opts = {}) => {
  const issues = parseIssueNumbers(opts.issues)
  if (issues.length === 0) {
    throw new Error("buildWavePrompts requires at least one issue number.")
  }
  const repo = String(opts.repo || "OpenAgentsInc/openagents").trim()
  const rawPrefix = String(opts.branchPrefix || "oa/wave").trim()
  const cleanPrefix = rawPrefix.replace(/[/\-]+$/, "") || "oa/wave"
  const isPsionic =
    /psionic/i.test(cleanPrefix) || repo.toLowerCase() === "openagentsinc/openagents"
  const isWebRepo = repo.toLowerCase() === "openagentsinc/openagents.com"

  const verificationBlock = isWebRepo
    ? [
        "- Run `pnpm verify` (`pnpm check`, `pnpm check:ui`, `pnpm test`, `pnpm build:vercel`, desktop/mobile builds) and ensure exit code 0.",
        "- Verify zero unsolicited UI chrome and zero raw controls outside `src/ui/`."
      ].join("\n")
    : isPsionic
      ? [
          "- Run targeted Coax tests (`./coax/bin/coax test <FILE> --only <SUBSTR>`).",
          "- Run `psionic/check.sh --only <UNIT>` (debug + release checks) when touching `psionic/**`.",
          "- Run `./coax/bin/coax mutate <FILE> --changed origin/main` and resolve all surviving mutants.",
          "- Preserve invariants documented in `psionic/INVARIANTS.md` and stay strictly within project path guardrails."
        ].join("\n")
      : [
          "- Run the repository's full unit test, typecheck, and build verification suite until every check exits 0.",
          "- Stay strictly within the scope of the issue and project path guardrails."
        ].join("\n")

  return issues.map((issueNumber) => {
    const branchName = `${cleanPrefix}-${issueNumber}`
    const title = `Issue #${issueNumber} (${repo})`
    const issueUrl = `https://github.com/${repo}/issues/${issueNumber}`
    const prompt = [
      `Autonomously scope, implement, and verify GitHub issue #${issueNumber} in \`${repo}\`.`,
      "",
      `- Issue: ${issueUrl}`,
      `- Isolated branch: \`${branchName}\``,
      ...(opts.target ? [`- Execution target: \`${opts.target}\``] : []),
      "",
      "Execution checklist:",
      `1. Read issue #${issueNumber}, repository \`AGENTS.md\`, project \`MEMORY.md\`, and pinned Library specs before editing.`,
      `2. Work exclusively on isolated branch \`${branchName}\` off latest \`origin/main\`. Do not touch unrelated files or out-of-scope paths.`,
      "3. Implement the smallest clean, well-tested change satisfying every acceptance criterion in the issue.",
      "4. Deterministic verification requirements:",
      verificationBlock,
      `5. Commit cleanly, push \`${branchName}\`, and open a draft Pull Request referencing \`Closes #${issueNumber}\` with exact verification commands and exit receipts.`,
      "6. Do not claim completion until all verification gates pass and git/PR state is confirmed."
    ].join("\n")

    return {
      issueNumber,
      title,
      branchName,
      prompt,
      ...(opts.target ? { executionTarget: opts.target } : {}),
      ...(opts.hostId ? { desktopHostId: opts.hostId } : {}),
      ...(opts.effort ? { effort: opts.effort } : {})
    }
  })
}

const formatIso = (ms) => {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "-"
  try {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")
  } catch {
    return "-"
  }
}

const oneLine = (raw, maxLen = 120) => {
  const clean = String(raw || "").replace(/\s+/g, " ").trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export const formatProjectList = (body) => {
  const projects = Array.isArray(body?.projects) ? body.projects : []
  if (projects.length === 0) {
    return "No projects found.\n"
  }
  const lines = []
  for (const p of projects) {
    const repos =
      Array.isArray(p.repos) && p.repos.length > 0
        ? p.repos.map((r) => r.slug).filter(Boolean).join(", ")
        : p.githubRepo || "-"
    const flags = []
    if (p.paused) flags.push("paused")
    if (p.archived) flags.push("archived")
    if (p.planBeforeStart) flags.push("plan-before-start")
    if (typeof p.maxConcurrentThreads === "number") {
      flags.push(`maxThreads=${p.maxConcurrentThreads}`)
    }
    const flagStr = flags.length > 0 ? `  [${flags.join(", ")}]` : ""
    lines.push(`${p.id}  ${p.name}  repos=${repos}${flagStr}`)
    if (p.goal && String(p.goal).trim()) {
      lines.push(`  goal: ${oneLine(p.goal, 140)}`)
    }
  }
  return `${lines.join("\n")}\n`
}

export const formatWorkspaceStatus = (body) => {
  const ws = body?.workspace ?? body ?? {}
  const p = ws.project ?? {}
  const threads = Array.isArray(ws.threads) ? ws.threads : []
  const prs = Array.isArray(ws.pullRequests) ? ws.pullRequests : []
  const routines = Array.isArray(ws.routines) ? ws.routines : []
  const libraryItems = Array.isArray(ws.libraryItems) ? ws.libraryItems : []

  const repos =
    Array.isArray(p.repos) && p.repos.length > 0
      ? p.repos.map((r) => r.slug).filter(Boolean).join(", ")
      : p.githubRepo || "-"

  const lines = [
    `Project: ${p.name || "(unnamed)"} (${p.id || "unknown"})`,
    `Repos: ${repos}`,
    `State: ${p.paused ? "PAUSED" : "ACTIVE"} | planBeforeStart=${Boolean(p.planBeforeStart)} | maxThreads=${p.maxConcurrentThreads ?? "-"} | effort=${p.coordinatorEffort ?? "-"}/${p.threadEffort ?? "-"}`
  ]

  const guardrails = []
  if (Array.isArray(p.allowedPathGlobs) && p.allowedPathGlobs.length > 0) {
    guardrails.push(`allowed=[${p.allowedPathGlobs.join(", ")}]`)
  }
  if (Array.isArray(p.forbiddenPathGlobs) && p.forbiddenPathGlobs.length > 0) {
    guardrails.push(`forbidden=[${p.forbiddenPathGlobs.join(", ")}]`)
  }
  if (typeof p.maxFixIterationsPerPr === "number") {
    guardrails.push(`maxFixIterations=${p.maxFixIterationsPerPr}`)
  }
  if (typeof p.dailyBudgetUsd === "number") {
    guardrails.push(`dailyBudgetUsd=$${p.dailyBudgetUsd}`)
  }
  if (guardrails.length > 0) {
    lines.push(`Guardrails: ${guardrails.join(" | ")}`)
  }

  lines.push(`Goal: ${p.goal && String(p.goal).trim() ? oneLine(p.goal, 240) : "(none)"}`)

  // Threads grouped by triage state
  const byTriage = new Map()
  for (const state of TRIAGE_ORDER) byTriage.set(state, [])
  for (const t of threads) {
    const key = t.triageState || "idle"
    if (!byTriage.has(key)) byTriage.set(key, [])
    byTriage.get(key).push(t)
  }
  const triageSummary = Array.from(byTriage.entries())
    .filter(([, list]) => list.length > 0)
    .map(([state, list]) => `${state}=${list.length}`)
    .join(", ")

  lines.push("")
  lines.push(`Threads (${threads.length}): ${triageSummary || "none"}`)
  for (const [state, list] of byTriage.entries()) {
    if (list.length === 0 || state === "resolved") continue
    lines.push(`  [${state}] (${list.length})`)
    for (const t of list) {
      const target = t.executionTarget === "desktop" && t.desktopHostId
        ? `desktop:${t.desktopHostId}`
        : t.executionTarget || "cloud"
      lines.push(`    - ${t.conversationId}  ${t.title}  branch=${t.branchName || "-"}  target=${target}`)
      if (t.blockedQuestion) {
        lines.push(`      blocked: ${oneLine(t.blockedQuestion, 140)}`)
      } else if (t.triageSummary) {
        lines.push(`      summary: ${oneLine(t.triageSummary, 140)}`)
      }
    }
  }

  // Open PRs
  const openPrs = prs.filter((pr) => pr.status !== "merged" && pr.status !== "closed")
  lines.push("")
  lines.push(`Open PRs (${openPrs.length} open / ${prs.length} total):`)
  if (openPrs.length === 0) {
    lines.push("  (none)")
  } else {
    for (const pr of openPrs) {
      const ci = `ci=${pr.ciPassed ?? 0}✓/${pr.ciInProgress ?? 0}…/${pr.ciFailed ?? 0}✗`
      lines.push(
        `  - ${pr.repoSlug}#${pr.prNumber} [${pr.status}] ${pr.title} (${ci}, branch=${pr.branchName || "-"})`
      )
    }
  }

  // Routines
  lines.push("")
  lines.push(`Routines (${routines.length}):`)
  if (routines.length === 0) {
    lines.push("  (none)")
  } else {
    for (const r of routines) {
      const stateLabel = r.enabled ? "enabled" : "disabled"
      lines.push(
        `  - ${r.id}  [${stateLabel}] ${r.name}  schedule="${r.scheduleLabel || r.cronExpression || "-"}"  nextRun=${formatIso(r.nextRunAtMs)}  lastStatus=${r.lastStatus || "-"}`
      )
    }
  }

  // Library items
  lines.push("")
  lines.push(`Library (${libraryItems.length}):`)
  if (libraryItems.length === 0) {
    lines.push("  (none)")
  } else {
    for (const item of libraryItems) {
      const pin = item.pinned ? " [pinned]" : ""
      lines.push(
        `  - ${item.id}  ${item.folder || "Library"}/${item.title}${pin} (${item.kind || "upload"}, ${item.mimeType || "text/plain"})`
      )
    }
  }

  return `${lines.join("\n")}\n`
}

const formatRoutinesList = (routines) => {
  if (!Array.isArray(routines) || routines.length === 0) {
    return "No routines configured.\n"
  }
  const lines = routines.map(
    (r) =>
      `${r.id}  [${r.enabled ? "enabled" : "disabled"}]  ${r.name}  schedule="${r.scheduleLabel || "-"}"  cron="${r.cronExpression || "-"}"  tz=${r.timezone || "UTC"}  nextRun=${formatIso(r.nextRunAtMs)}  lastStatus=${r.lastStatus || "-"}`
  )
  return `${lines.join("\n")}\n`
}

const requestApi = async (auth, method, pathname, body, fetchImpl) => {
  const headers = {
    accept: "application/json",
    ...auth.headers,
    ...(body !== undefined ? { "content-type": "application/json" } : {})
  }
  const init = {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }
  const res = await fetchImpl(`${auth.origin}${pathname}`, init)
  const text = await res.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : {}
  } catch {
    parsed = { error: text || `HTTP ${res.status}` }
  }
  return { ok: res.ok, status: res.status, body: parsed }
}

const formatApiError = (label, res, auth) => {
  const rawErr =
    (res.body && typeof res.body.error === "string" && res.body.error) ||
    JSON.stringify(res.body)
  return `oa-project ${label} failed (${res.status}): ${redactAuthText(rawErr, auth)}\n`
}

const readTextFile = (filePath, label, readFileSyncImpl) => {
  try {
    return readFileSyncImpl(filePath, "utf8")
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Failed to read ${label} "${filePath}": ${msg}`)
  }
}

export const runOaProjectCli = async (argv, deps = {}) => {
  const fetchImpl = deps.fetchImpl ?? fetch
  const stdout = deps.stdout ?? ((s) => process.stdout.write(s))
  const stderr = deps.stderr ?? ((s) => process.stderr.write(s))
  const readFileSyncImpl = deps.readFileSync ?? fs.readFileSync

  let parsed
  try {
    parsed = parseCliArgs(argv)
  } catch (err) {
    stderr(`oa-project error: ${err instanceof Error ? err.message : String(err)}\n`)
    return 2
  }

  if (parsed.kind === "help") {
    stdout(usageText())
    return 0
  }

  if (parsed.kind === "unknown") {
    stderr(`Unknown command: ${parsed.command}\n\n${usageText()}`)
    return 2
  }

  let auth
  try {
    auth =
      deps.auth ??
      resolveAuthConfig({
        origin: parsed.origin,
        env: deps.env,
        envFile: deps.envFile
      })
  } catch (err) {
    stderr(`oa-project auth error: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }

  try {
    if (parsed.kind === "list") {
      const qs = new URLSearchParams()
      if (parsed.teamId) qs.set("teamId", parsed.teamId)
      if (parsed.includeArchived) qs.set("includeArchived", "true")
      const suffix = qs.toString() ? `?${qs.toString()}` : ""
      const res = await requestApi(auth, "GET", `/api/projects${suffix}`, undefined, fetchImpl)
      if (!res.ok) {
        stderr(formatApiError("list", res, auth))
        return 1
      }
      stdout(parsed.asJson ? `${JSON.stringify(res.body, null, 2)}\n` : formatProjectList(res.body))
      return 0
    }

    if (parsed.kind === "status") {
      const pid = encodeURIComponent(parsed.projectId)
      const res = await requestApi(auth, "GET", `/api/projects/${pid}/workspace`, undefined, fetchImpl)
      if (!res.ok) {
        stderr(formatApiError("status", res, auth))
        return 1
      }
      stdout(
        parsed.asJson ? `${JSON.stringify(res.body, null, 2)}\n` : formatWorkspaceStatus(res.body)
      )
      return 0
    }

    if (parsed.kind === "update") {
      const pid = encodeURIComponent(parsed.projectId)
      const patch = {}
      if (parsed.goal !== undefined) patch.goal = parsed.goal
      if (parsed.instructionsFile !== undefined) {
        patch.instructions = readTextFile(
          parsed.instructionsFile,
          "instructions file",
          readFileSyncImpl
        )
      }
      if (parsed.planBeforeStart !== undefined) patch.planBeforeStart = parsed.planBeforeStart
      if (parsed.maxThreads !== undefined) patch.maxConcurrentThreads = parsed.maxThreads
      if (parsed.allowedPaths !== undefined) patch.allowedPathGlobs = parsed.allowedPaths
      if (parsed.forbiddenPaths !== undefined) patch.forbiddenPathGlobs = parsed.forbiddenPaths
      if (parsed.maxFixIterations !== undefined) {
        patch.maxFixIterationsPerPr = parsed.maxFixIterations
      }
      if (parsed.dailyBudgetUsd !== undefined) patch.dailyBudgetUsd = parsed.dailyBudgetUsd
      if (parsed.paused !== undefined) patch.paused = parsed.paused

      const patchKeys = Object.keys(patch)
      let latestProject = null
      let memoryUpdated = false

      if (patchKeys.length > 0) {
        const res = await requestApi(auth, "PATCH", `/api/projects/${pid}`, patch, fetchImpl)
        if (!res.ok) {
          stderr(formatApiError("update", res, auth))
          return 1
        }
        latestProject = res.body?.project ?? res.body
      }

      if (parsed.memoryFile !== undefined) {
        const memoryText = readTextFile(parsed.memoryFile, "memory file", readFileSyncImpl)
        const memRes = await requestApi(
          auth,
          "PUT",
          `/api/projects/${pid}/memory`,
          { mode: "replace", text: memoryText },
          fetchImpl
        )
        if (!memRes.ok) {
          stderr(formatApiError("update memory", memRes, auth))
          return 1
        }
        latestProject = memRes.body?.project ?? latestProject
        memoryUpdated = true
      }

      const resultPayload = {
        project: latestProject,
        patchedFields: patchKeys,
        memoryUpdated
      }
      if (parsed.asJson) {
        stdout(`${JSON.stringify(resultPayload, null, 2)}\n`)
      } else {
        const changes = [...patchKeys, ...(memoryUpdated ? ["memoryDoc"] : [])]
        stdout(
          `Updated project ${latestProject?.name || parsed.projectId} (${parsed.projectId}): ${changes.join(", ")}\n`
        )
      }
      return 0
    }

    if (parsed.kind === "sync-spec") {
      const pid = encodeURIComponent(parsed.projectId)
      const content = readTextFile(parsed.filePath, "markdown spec", readFileSyncImpl)
      const fileName = path.basename(parsed.filePath)
      const title = parsed.title || fileName
      const folder = parsed.folder || "Specs"

      let targetId = parsed.id
      let matchedExisting = false
      if (!targetId) {
        const wsRes = await requestApi(auth, "GET", `/api/projects/${pid}/workspace`, undefined, fetchImpl)
        if (!wsRes.ok) {
          stderr(formatApiError("sync-spec (workspace lookup)", wsRes, auth))
          return 1
        }
        const items = Array.isArray(wsRes.body?.workspace?.libraryItems)
          ? wsRes.body.workspace.libraryItems
          : []
        const normTitle = title.trim().toLowerCase()
        const normFolder = folder.trim().toLowerCase()
        const exactMatch =
          items.find(
            (i) =>
              String(i.title || "").trim().toLowerCase() === normTitle &&
              String(i.folder || "").trim().toLowerCase() === normFolder
          ) ??
          items.find((i) => String(i.title || "").trim().toLowerCase() === normTitle)
        if (exactMatch && exactMatch.id) {
          targetId = String(exactMatch.id)
          matchedExisting = true
        }
      }

      const payload = {
        ...(targetId ? { id: targetId } : {}),
        kind: "upload",
        folder,
        title,
        mimeType: "text/markdown",
        content,
        fileName,
        byteLength: Buffer.byteLength(content, "utf8"),
        ...(parsed.pinned !== undefined ? { pinned: parsed.pinned } : {})
      }

      const res = await requestApi(auth, "POST", `/api/projects/${pid}/library`, payload, fetchImpl)
      if (!res.ok) {
        stderr(formatApiError("sync-spec", res, auth))
        return 1
      }
      const item = res.body?.item ?? res.body
      if (parsed.asJson) {
        stdout(
          `${JSON.stringify({ item, updated: Boolean(parsed.id || matchedExisting) }, null, 2)}\n`
        )
      } else {
        const verb = parsed.id || matchedExisting ? "Updated" : "Synced"
        stdout(
          `${verb} spec "${item?.title || title}" (${item?.id || targetId || "new"}) in ${item?.folder || folder}${item?.pinned ? " [pinned]" : ""}\n`
        )
      }
      return 0
    }

    if (parsed.kind === "routine-list") {
      const pid = encodeURIComponent(parsed.projectId)
      const res = await requestApi(auth, "GET", `/api/projects/${pid}/workspace`, undefined, fetchImpl)
      if (!res.ok) {
        stderr(formatApiError("routine list", res, auth))
        return 1
      }
      const routines = Array.isArray(res.body?.workspace?.routines)
        ? res.body.workspace.routines
        : []
      stdout(
        parsed.asJson
          ? `${JSON.stringify({ projectId: parsed.projectId, routines }, null, 2)}\n`
          : formatRoutinesList(routines)
      )
      return 0
    }

    if (parsed.kind === "routine-upsert") {
      const pid = encodeURIComponent(parsed.projectId)
      const prompt = parsed.promptFile
        ? readTextFile(parsed.promptFile, "routine prompt file", readFileSyncImpl)
        : parsed.prompt
      const payload = {
        ...(parsed.id ? { id: parsed.id } : {}),
        name: parsed.name,
        ...(parsed.schedule ? { scheduleLabel: parsed.schedule } : {}),
        ...(parsed.cron ? { cronExpression: parsed.cron } : {}),
        ...(parsed.timezone ? { timezone: parsed.timezone } : {}),
        prompt,
        ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {})
      }
      const res = await requestApi(auth, "POST", `/api/projects/${pid}/routines`, payload, fetchImpl)
      if (!res.ok) {
        stderr(formatApiError("routine upsert", res, auth))
        return 1
      }
      const r = res.body?.routine ?? res.body
      if (parsed.asJson) {
        stdout(`${JSON.stringify(res.body, null, 2)}\n`)
      } else {
        stdout(
          `Saved routine "${r?.name || parsed.name}" (${r?.id || "unknown"}) [${r?.enabled ? "enabled" : "disabled"}] schedule="${r?.scheduleLabel || parsed.schedule || "-"}"\n`
        )
      }
      return 0
    }

    if (parsed.kind === "routine-toggle") {
      const pid = encodeURIComponent(parsed.projectId)
      const rid = encodeURIComponent(parsed.routineId)
      const res = await requestApi(
        auth,
        "PATCH",
        `/api/projects/${pid}/routines/${rid}`,
        { enabled: parsed.enabled },
        fetchImpl
      )
      if (!res.ok) {
        stderr(formatApiError(parsed.enabled ? "routine enable" : "routine disable", res, auth))
        return 1
      }
      const r = res.body?.routine ?? res.body
      if (parsed.asJson) {
        stdout(`${JSON.stringify(res.body, null, 2)}\n`)
      } else {
        stdout(
          `${parsed.enabled ? "Enabled" : "Disabled"} routine "${r?.name || parsed.routineId}" (${r?.id || parsed.routineId})\n`
        )
      }
      return 0
    }

    if (parsed.kind === "routine-run") {
      const pid = encodeURIComponent(parsed.projectId)
      const rid = encodeURIComponent(parsed.routineId)
      const res = await requestApi(
        auth,
        "POST",
        `/api/projects/${pid}/routines/${rid}/run`,
        {},
        fetchImpl
      )
      if (!res.ok) {
        stderr(formatApiError("routine run", res, auth))
        return 1
      }
      const thread = res.body?.thread ?? res.body
      if (parsed.asJson) {
        stdout(`${JSON.stringify(res.body, null, 2)}\n`)
      } else {
        stdout(
          `Triggered routine ${parsed.routineId} -> thread ${thread?.conversationId || "unknown"} (${thread?.title || ""}) branch=${thread?.branchName || "-"}\n`
        )
      }
      return 0
    }

    if (parsed.kind === "message") {
      const pid = encodeURIComponent(parsed.projectId)
      const payload = {
        text: parsed.text,
        ...(parsed.skipPlan ? { skipPlan: true } : {}),
        ...(parsed.target ? { executionTarget: parsed.target } : {}),
        ...(parsed.hostId ? { desktopHostId: parsed.hostId } : {})
      }
      const res = await requestApi(
        auth,
        "POST",
        `/api/projects/${pid}/coordinator/message`,
        payload,
        fetchImpl
      )
      if (!res.ok) {
        stderr(formatApiError("message", res, auth))
        return 1
      }
      if (parsed.asJson) {
        stdout(`${JSON.stringify(res.body, null, 2)}\n`)
      } else {
        const b = res.body || {}
        const lines = [`Coordinator action: ${b.action || "ok"}`]
        if (Array.isArray(b.spawnedThreadIds) && b.spawnedThreadIds.length > 0) {
          lines.push(`Spawned threads: ${b.spawnedThreadIds.join(", ")}`)
        }
        if (b.routedThreadId) {
          lines.push(`Routed thread: ${b.routedThreadId}`)
        }
        if (b.routineId) {
          lines.push(`Routine: ${b.routineId}`)
        }
        if (b.summary) {
          lines.push(String(b.summary))
        }
        stdout(`${lines.join("\n")}\n`)
      }
      return 0
    }

    if (parsed.kind === "spawn") {
      const pid = encodeURIComponent(parsed.projectId)
      const prompt = parsed.promptFile
        ? readTextFile(parsed.promptFile, "prompt file", readFileSyncImpl)
        : parsed.prompt
      const payload = {
        title: parsed.title,
        prompt,
        ...(parsed.branch ? { branchName: parsed.branch } : {}),
        ...(parsed.target ? { executionTarget: parsed.target } : {}),
        ...(parsed.hostId ? { desktopHostId: parsed.hostId } : {}),
        ...(parsed.effort ? { effort: parsed.effort } : {})
      }
      const res = await requestApi(auth, "POST", `/api/projects/${pid}/threads`, payload, fetchImpl)
      if (!res.ok) {
        stderr(formatApiError("spawn", res, auth))
        return 1
      }
      const thread = res.body?.thread ?? res.body
      if (parsed.asJson) {
        stdout(`${JSON.stringify(res.body, null, 2)}\n`)
      } else {
        stdout(
          `Spawned thread ${thread?.conversationId || "unknown"} "${thread?.title || parsed.title}" branch=${thread?.branchName || parsed.branch || "-"} target=${thread?.executionTarget || parsed.target || "cloud"}\n`
        )
      }
      return 0
    }

    if (parsed.kind === "launch-wave") {
      const pid = encodeURIComponent(parsed.projectId)
      const specs = buildWavePrompts({
        issues: parsed.issues,
        repo: parsed.repo,
        branchPrefix: parsed.branchPrefix,
        target: parsed.target,
        hostId: parsed.hostId,
        effort: parsed.effort
      })

      const spawned = []
      const errors = []
      for (const spec of specs) {
        const payload = {
          title: spec.title,
          prompt: spec.prompt,
          branchName: spec.branchName,
          ...(spec.executionTarget ? { executionTarget: spec.executionTarget } : {}),
          ...(spec.desktopHostId ? { desktopHostId: spec.desktopHostId } : {}),
          ...(spec.effort ? { effort: spec.effort } : {})
        }
        const res = await requestApi(auth, "POST", `/api/projects/${pid}/threads`, payload, fetchImpl)
        if (!res.ok) {
          errors.push({
            issueNumber: spec.issueNumber,
            branchName: spec.branchName,
            status: res.status,
            error: redactAuthText(
              (res.body && typeof res.body.error === "string" && res.body.error) ||
                JSON.stringify(res.body),
              auth
            )
          })
          continue
        }
        const thread = res.body?.thread ?? res.body
        spawned.push({
          issueNumber: spec.issueNumber,
          branchName: thread?.branchName || spec.branchName,
          conversationId: thread?.conversationId || null,
          title: thread?.title || spec.title,
          triageState: thread?.triageState || "working",
          executionTarget: thread?.executionTarget || spec.executionTarget || "cloud",
          thread
        })
      }

      const summary = {
        projectId: parsed.projectId,
        repo: parsed.repo,
        branchPrefix: parsed.branchPrefix,
        spawned,
        errors
      }

      if (parsed.asJson) {
        stdout(`${JSON.stringify(summary, null, 2)}\n`)
      } else {
        const lines = [
          `Launched wave for ${parsed.repo} (${spawned.length}/${specs.length} threads started):`
        ]
        for (const item of spawned) {
          lines.push(
            `  - #${item.issueNumber} -> ${item.conversationId || "unknown"}  branch=${item.branchName}  state=${item.triageState}  target=${item.executionTarget}`
          )
        }
        for (const errItem of errors) {
          lines.push(
            `  ! #${errItem.issueNumber} (${errItem.branchName}) failed (${errItem.status}): ${errItem.error}`
          )
        }
        stdout(`${lines.join("\n")}\n`)
      }

      if (errors.length > 0) {
        stderr(`oa-project launch-wave: ${errors.length} thread(s) failed to launch.\n`)
        return 1
      }
      return 0
    }

    if (parsed.kind.startsWith("connectors-")) {
      const code = await executeConnectorsCommand(parsed, {
        auth,
        fetchImpl,
        requestApi,
        formatApiError,
        stdout,
        stderr
      })
      if (code !== null) return code
    }

    return 2
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    stderr(`oa-project error: ${redactAuthText(msg, auth)}\n`)
    return 1
  }
}

const isDirectExecution = () => {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])
  }
}

if (isDirectExecution()) {
  runOaProjectCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(
        `oa-project error: ${redactAuthText(err instanceof Error ? err.message : String(err))}\n`
      )
      process.exit(1)
    })
}
