// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-pro CLI & coding-agent plugin installer, #14383).
/**
 * OpenAgents Pro Coding-Agent CLI, Plugin Installer & Session Auto-Resume Bridge (`oa-pro`, #14383).
 *
 * Commands:
 *   - `oa-pro install [--target all|claude|codex|desktop] [--dir <root>] [--project <id>] [--origin <url>]`
 *   - `oa-pro session-start [--cwd <dir>] [--repo <owner/name>] [--project <id>] [--session <id>] [--harness <h>] [--format markdown|json|claude-hook]`
 *   - `oa-pro ask|email|slack --project <id> [--to <recipient>] [--session <id>] [--harness <h>] [--cwd <dir>] [--resume auto|confirm] [--choice <id:label> ...] <prompt>`
 *   - `oa-pro remember [--scope user|project|team] [--project <id>] [--team <id>] [--key <k>] <text>`
 *   - `oa-pro consult --project <id> --to <@teammate> <question>`
 *   - `oa-pro surface --project <id> [--title <t>] <prompt>`
 *   - `oa-pro resume [--session <id>] [--harness <h>] [--cwd <dir>] [--apply] [--confirm <interactionId>] [--json]`
 *   - `oa-pro rpc <openagents.domain.verb> [--input <json|@file>] [--scope <s>] [--scope-id <id>] [--idempotency-key <k>] [--get] [--if-none-match <etag>] [--preview] [--token <t>] [--origin <url>]`
 *   - `oa-pro docs [uri] [--query <q>] [--token <t>] [--origin <url>]`
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { ActionCatalogEntry } from "@openagentsinc/shared/action-catalog.ts"
import {
  admitSdkOutputDirectory,
  evaluateSdkCheckExitCode,
  extractGeneratedSdkDigestHeader,
  generateWorkspaceSdk,
  parseSdkTargetLanguage,
  selectSdkCatalogSource
} from "@openagentsinc/shared/sdk-codegen.ts"
import { asOptionalString, asString, isRecord, parseEnvFile, parseJsonSafe } from "./env-utils.ts"
import { runArchDescribeCommand, runSyncSkillsCommand } from "./oa-pro-arch-skills.ts"
import { runRsiCommand } from "./oa-pro-rsi.ts"

const DEFAULT_ORIGIN = "https://openagents.com"

const mapRpcExitCode = (httpStatus: number): number => {
  if ((httpStatus >= 200 && httpStatus <= 299) || httpStatus === 304) return 0
  if (httpStatus === 400 || httpStatus === 404 || httpStatus === 405 || httpStatus === 422) return 2
  if (httpStatus === 401) return 3
  if (httpStatus === 403) return 4
  return 5
}

const isValidRpcActionName = (name: string): boolean =>
  name.length >= 14 &&
  name.length <= 128 &&
  /^openagents\.[a-z0-9_]+(?:\.[a-z0-9_]+)+$/.test(name)
const HTTP_TIMEOUT_MS = 10_000

export type EnvMap = Readonly<Record<string, string | undefined>>
export type FetchLike = typeof fetch

export interface OaProRuntimeOptions {
  readonly env?: EnvMap | undefined
  readonly envFile?: string | undefined
  readonly cwd?: string | undefined
  readonly fetchImpl?: FetchLike | undefined
  readonly stdout?: ((text: string) => void) | undefined
  readonly stderr?: ((text: string) => void) | undefined
}

export interface ProAuthConfig {
  readonly origin: string
  readonly headers: Readonly<Record<string, string>>
}

const redactSecrets = (text: string, auth?: ProAuthConfig): string => {
  let out = text
  const authHeader = auth?.headers["authorization"]
  if (authHeader) {
    const bare = authHeader.replace(/^Bearer\s+/i, "").trim()
    if (bare.length >= 4) out = out.split(bare).join("[REDACTED]")
    out = out.split(authHeader).join("Bearer [REDACTED]")
  }
  const cookieHeader = auth?.headers["cookie"]
  if (cookieHeader) {
    out = out.split(cookieHeader).join("oa_session=[REDACTED]")
  }
  return out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
}

export const resolveProAuth = (
  explicitOrigin: string | undefined,
  opts: OaProRuntimeOptions = {}
): ProAuthConfig => {
  const env = opts.env ?? process.env
  const envFile =
    opts.envFile ?? path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const fileVars = parseEnvFile(envFile)

  const origin = String(
    explicitOrigin ||
      env["OA_CONTROL_PLANE_ORIGIN"] ||
      env["OA_DESKTOP_ORIGIN"] ||
      env["OA_API_ORIGIN"] ||
      fileVars["OA_CONTROL_PLANE_ORIGIN"] ||
      fileVars["OA_DESKTOP_ORIGIN"] ||
      DEFAULT_ORIGIN
  )
    .trim()
    .replace(/\/+$/, "")

  const token = String(
    env["OA_DESKTOP_TOKEN"] || env["OA_API_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || ""
  ).trim()
  if (token) {
    return {
      origin,
      headers: { authorization: `Bearer ${token}` }
    }
  }

  const rawCookie = String(
    env["OA_SESSION_COOKIE"] || fileVars["OA_SESSION_COOKIE"] || ""
  ).trim()
  if (rawCookie) {
    const cookie = /(?:^|;\s*)oa_session=/.test(rawCookie) ? rawCookie : `oa_session=${rawCookie}`
    return {
      origin,
      headers: { cookie }
    }
  }

  throw new Error(
    "Missing OpenAgents credentials. Set OA_DESKTOP_TOKEN, OA_SESSION_COOKIE, or configure ~/.openagents/desktop-bridge/bridge.env."
  )
}

const requestJson = async (
  auth: ProAuthConfig,
  method: "GET" | "POST" | "PUT",
  routePath: string,
  body: unknown | undefined,
  fetchImpl: FetchLike = fetch
): Promise<{ readonly ok: boolean; readonly status: number; readonly data: unknown }> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${auth.origin}${routePath}`, {
      method,
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...auth.headers
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal
    })
    const raw = await res.text()
    const parsed = parseJsonSafe(raw)
    return {
      ok: res.ok,
      status: res.status,
      data: parsed.ok ? parsed.value : { raw }
    }
  } finally {
    clearTimeout(timer)
  }
}

const extractErrorMessage = (data: unknown, status: number): string => {
  if (isRecord(data)) {
    if (typeof data["error"] === "string") return data["error"]
    if (isRecord(data["error"]) && typeof data["error"]["message"] === "string") {
      return data["error"]["message"]
    }
    if (typeof data["message"] === "string") return data["message"]
  }
  return `HTTP ${status}`
}

const buildSkillCommandMarkdown = (input: {
  readonly command: "ask" | "email" | "slack" | "remember" | "consult" | "surface"
  readonly defaultProject?: string | undefined
}): string => {
  const projFlag = input.defaultProject ? ` --project "${input.defaultProject}"` : " --project $OA_PROJECT_ID"
  switch (input.command) {
    case "ask":
      return [
        "---",
        "description: Create an OpenAgents Project Interaction ([ASK]) and correlate replies back into this session",
        "---",
        "",
        "Gather the open decision or blocking question from the current session, extract 2-4 crisp options (highlighting your recommended choice first), and run:",
        "```sh",
        `npx oa-pro ask${projFlag} --session "\${CLAUDE_SESSION_ID:-local}" --harness claude --cwd "$PWD" $ARGUMENTS`,
        "```",
        "Record the returned `ixn_` ID in your response so when the reply arrives, `oa-pro resume --apply` feeds the answer straight back into this session."
      ].join("\n")
    case "email":
      return [
        "---",
        "description: Dispatch a mobile-first [ASK] HTML email digest for the blocking questions in this session",
        "---",
        "",
        "Synthesize the pointed questions + supporting session context and dispatch an `[ASK]` email digest tied to this session:",
        "```sh",
        `npx oa-pro email${projFlag} --session "\${CLAUDE_SESSION_ID:-local}" --harness claude --cwd "$PWD" $ARGUMENTS`,
        "```"
      ].join("\n")
    case "slack":
      return [
        "---",
        "description: Dispatch an interactive [ASK] Slack message tied to this session's symbolic ledger",
        "---",
        "",
        "Synthesize the pointed questions + supporting session context and dispatch an `[ASK]` Slack message tied to this session:",
        "```sh",
        `npx oa-pro slack${projFlag} --session "\${CLAUDE_SESSION_ID:-local}" --harness claude --cwd "$PWD" $ARGUMENTS`,
        "```"
      ].join("\n")
    case "remember":
      return [
        "---",
        "description: Save a persistent personal, project, or team standing rule across repositories",
        "---",
        "",
        "Persist this standing rule so `SessionStart` automatically hydrates it in future sessions across repositories:",
        "```sh",
        `npx oa-pro remember${input.defaultProject ? ` --project "${input.defaultProject}"` : ""} $ARGUMENTS`,
        "```"
      ].join("\n")
    case "consult":
      return [
        "---",
        "description: Consult a teammate's authorized OpenAgents context via governed ACP delegation",
        "---",
        "",
        "Run a governed read-only ACP consultation against the target teammate's authorized context:",
        "```sh",
        `npx oa-pro consult${projFlag} $ARGUMENTS`,
        "```"
      ].join("\n")
    case "surface":
      return [
        "---",
        "description: Publish a live interactive MCP Apps decision surface into the Project Library",
        "---",
        "",
        "Generate and publish an interactive `text/html;profile=mcp-app` surface (`openagents.surface.v1`) for scope/capacity triage or collaborative review:",
        "```sh",
        `npx oa-pro surface${projFlag} $ARGUMENTS`,
        "```"
      ].join("\n")
  }
}

export interface InstallPluginResult {
  readonly targetDir: string
  readonly writtenFiles: ReadonlyArray<string>
}

export const installProPluginBundle = (input: {
  readonly targetDir: string
  readonly target: "all" | "claude" | "codex" | "desktop"
  readonly projectId?: string | undefined
  readonly origin?: string | undefined
  readonly cliScriptPath?: string | undefined
  readonly mcpScriptPath?: string | undefined
}): InstallPluginResult => {
  const root = path.resolve(input.targetDir)
  const written: Array<string> = []
  const cliCmd = input.cliScriptPath ? `node "${input.cliScriptPath}"` : "npx oa-pro"
  const mcpArgs = input.mcpScriptPath ? [input.mcpScriptPath] : ["openagents-mcp"]
  const mcpCommand = input.mcpScriptPath ? "node" : "npx"
  const origin = (input.origin ?? DEFAULT_ORIGIN).trim().replace(/\/+$/, "")

  const writeFileEnsured = (relPath: string, content: string) => {
    const abs = path.join(root, relPath)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, content, "utf8")
    written.push(relPath)
  }

  const includeClaude = input.target === "all" || input.target === "claude"
  const includeCodex = input.target === "all" || input.target === "codex"
  const includeDesktop = input.target === "all" || input.target === "desktop"

  if (includeClaude) {
    const pluginManifest = {
      name: "openagents-pro",
      version: "1.0.0",
      description:
        "OpenAgents Pro closed-loop [ASK] email/Slack digests, cross-repo memory hydration, teammate ACP consultation, and live MCP Apps surfaces.",
      commands: "./.claude/commands",
      hooks: "./.claude-plugin/hooks.json"
    }
    writeFileEnsured(".claude-plugin/plugin.json", `${JSON.stringify(pluginManifest, null, 2)}\n`)

    const hookCmd = `${cliCmd} session-start --harness claude --format claude-hook${
      input.projectId ? ` --project ${input.projectId}` : ""
    }`
    const hooksConfig = {
      hooks: {
        SessionStart: [
          {
            matcher: "*",
            hooks: [
              {
                type: "command",
                command: hookCmd,
                timeout: 12
              }
            ]
          }
        ]
      }
    }
    writeFileEnsured(".claude-plugin/hooks.json", `${JSON.stringify(hooksConfig, null, 2)}\n`)

    const commands: ReadonlyArray<"ask" | "email" | "slack" | "remember" | "consult" | "surface"> = [
      "ask",
      "email",
      "slack",
      "remember",
      "consult",
      "surface"
    ]
    for (const cmd of commands) {
      writeFileEnsured(
        `.claude/commands/${cmd}.md`,
        `${buildSkillCommandMarkdown({
          command: cmd,
          ...(input.projectId ? { defaultProject: input.projectId } : {})
        })}\n`
      )
    }

    const mcpJson = {
      mcpServers: {
        openagents: {
          command: mcpCommand,
          args: mcpArgs,
          env: {
            OA_CONTROL_PLANE_ORIGIN: origin,
            ...(input.projectId ? { OA_PROJECT_ID: input.projectId } : {})
          }
        }
      }
    }
    writeFileEnsured(".mcp.json", `${JSON.stringify(mcpJson, null, 2)}\n`)
  }

  if (includeCodex) {
    const skillDoc = [
      "---",
      "name: openagents-pro",
      "description: Closed-loop [ASK] email/Slack digests, cross-repo personal & team memory, teammate ACP consultation, and live MCP Apps surfaces.",
      "---",
      "",
      "# OpenAgents Pro Skill (`oa-pro`)",
      "",
      "1. **Hydrate standing rules & pending `[ASK]` replies at session start:**",
      `   \`${cliCmd} session-start --harness codex --cwd "$PWD"${
        input.projectId ? ` --project "${input.projectId}"` : ""
      }\``,
      "2. **Send pointed `[ASK]` email or Slack digests tied to this session:**",
      `   \`${cliCmd} email --to <recipient> --session "$CODEX_THREAD_ID" --harness codex --cwd "$PWD"${
        input.projectId ? ` --project "${input.projectId}"` : " --project <projectId>"
      } "<question>"\``,
      "3. **Save cross-repo personal or team memories:**",
      `   \`${cliCmd} remember --scope user "<rule>"\``,
      "4. **Check and apply answered `[ASK]` decisions:**",
      `   \`${cliCmd} resume --harness codex --cwd "$PWD" --apply\``
    ].join("\n")
    writeFileEnsured(".agents/skills/openagents-pro/SKILL.md", `${skillDoc}\n`)
  }

  if (includeDesktop) {
    const desktopManifest = {
      schema: "openagents.desktop.pro_plugin.v1",
      origin,
      ...(input.projectId ? { defaultProjectId: input.projectId } : {}),
      sessionStartHydration: true,
      defaultResumeMode: "confirm",
      commands: ["ask", "email", "slack", "remember", "consult", "surface", "resume"]
    }
    writeFileEnsured(".openagents/pro-plugin.json", `${JSON.stringify(desktopManifest, null, 2)}\n`)
  }

  return { targetDir: root, writtenFiles: written }
}

const parseFlagArgs = (argv: ReadonlyArray<string>) => {
  const flags = new Map<string, Array<string>>()
  const bools = new Set<string>()
  const positional: Array<string> = []

  const booleanFlags = new Set([
    "apply",
    "json",
    "help",
    "auto-resume",
    "get",
    "preview",
    "check",
    "confine-cwd",
    "dry-run",
    "force-local",
    "force-remote"
  ])

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!
    if (token === "-h" || token === "--help") {
      bools.add("help")
      continue
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=")
      if (eq > 2) {
        const key = token.slice(2, eq)
        const val = token.slice(eq + 1)
        const arr = flags.get(key) ?? []
        arr.push(val)
        flags.set(key, arr)
        continue
      }
      const key = token.slice(2)
      if (booleanFlags.has(key)) {
        bools.add(key)
        continue
      }
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith("--")) {
        const arr = flags.get(key) ?? []
        arr.push(next)
        flags.set(key, arr)
        i += 1
      } else {
        bools.add(key)
      }
      continue
    }
    positional.push(token)
  }

  const getOne = (key: string): string | undefined => {
    const arr = flags.get(key)
    return arr && arr.length > 0 ? arr[arr.length - 1] : undefined
  }
  const getAll = (key: string): ReadonlyArray<string> => flags.get(key) ?? []

  return { flags, bools, positional, getOne, getAll }
}

const printUsage = (write: (s: string) => void) => {
  write(
    [
      "Usage: oa-pro <command> [options]",
      "",
      "Commands:",
      "  install        Generate Claude Code, Codex, and OpenAgents Desktop Pro plugin manifests & SessionStart hooks",
      "  session-start  Hydrate user/project/team memories, RAG chunks, and pending [ASK] resumes for a session",
      "  ask            Create a project Interaction tied to the current local/Desktop session",
      "  email          Send a mobile-first [ASK] HTML email digest tied to the current session",
      "  slack          Send an interactive [ASK] Slack digest tied to the current session",
      "  remember       Save a cross-repo user, project, or team memory rule",
      "  consult        Run a governed read-only ACP consultation with a teammate (@handle)",
      "  surface        Publish a live interactive MCP Apps decision surface to the Project Library",
      "  resume         List or apply answered [ASK] decisions back into a local/Desktop session",
      "  rpc            Invoke any registered openagents.<domain>.<verb> action uniformly (--input, --get, --preview)",
      "  docs           Read or search the OpenAgents Programmable Workspace catalog",
      "  sdk            Generate deterministic TypeScript or Python workspace clients (--lang ts|py --out <dir> [--check])",
      "  sync           Bidirectional three-way skill sync (oa-pro sync skills [--dir .agents/skills] [--direction both|push|pull])",
      "  arch           Introspect live tagged workspace systems & render orthogonal schematic SVGs (oa-pro arch describe [--tag <t>] [--svg <out.svg>])",
      "  rsi            Onboard, calibrate, run, steer & audit OpenAgents RSI loops (onboard|calibrate|start|run-shift|status|pause|resume|cap|scorecard)",
      ""
    ].join("\n")
  )
}

export const runCli = async (
  argv: ReadonlyArray<string>,
  opts: OaProRuntimeOptions = {}
): Promise<number> => {
  const stdout = opts.stdout ?? ((s: string) => process.stdout.write(s))
  const stderr = opts.stderr ?? ((s: string) => process.stderr.write(s))
  const fetchImpl = opts.fetchImpl ?? fetch
  const defaultCwd = opts.cwd ?? process.cwd()

  const subcommand = (argv[0] ?? "").trim()
  const parsed = parseFlagArgs(argv.slice(1))

  if (
    !subcommand ||
    subcommand === "help" ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    parsed.bools.has("help")
  ) {
    printUsage(stdout)
    return 0
  }

  if (subcommand === "install") {
    const rawTarget = (parsed.getOne("target") ?? "all").trim()
    if (
      rawTarget !== "all" &&
      rawTarget !== "claude" &&
      rawTarget !== "codex" &&
      rawTarget !== "desktop"
    ) {
      stderr(`Invalid --target "${rawTarget}". Expected all|claude|codex|desktop.\n`)
      return 1
    }
    const dir = parsed.getOne("dir") ?? defaultCwd
    const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"]
    const origin = parsed.getOne("origin") ?? opts.env?.["OA_CONTROL_PLANE_ORIGIN"]
    const cliScriptPath = parsed.getOne("cli-path")
    const mcpScriptPath = parsed.getOne("mcp-path")
    const res = installProPluginBundle({
      targetDir: dir,
      target: rawTarget,
      ...(projectId ? { projectId } : {}),
      ...(origin ? { origin } : {}),
      ...(cliScriptPath ? { cliScriptPath } : {}),
      ...(mcpScriptPath ? { mcpScriptPath } : {})
    })
    if (parsed.bools.has("json")) {
      stdout(`${JSON.stringify(res, null, 2)}\n`)
    } else {
      stdout(
        `Installed OpenAgents Pro plugin (${rawTarget}) in ${res.targetDir} (${res.writtenFiles.length} files):\n` +
          res.writtenFiles.map((f) => `  - ${f}`).join("\n") +
          "\n"
      )
    }
    return 0
  }

  if (subcommand === "sync") {
    return runSyncSkillsCommand({
      parsed,
      opts,
      defaultCwd,
      defaultOrigin: DEFAULT_ORIGIN,
      httpTimeoutMs: HTTP_TIMEOUT_MS,
      fetchImpl,
      stdout,
      stderr,
      resolveProAuth,
      mapRpcExitCode
    })
  }

  if (subcommand === "arch") {
    return runArchDescribeCommand({
      parsed,
      opts,
      defaultCwd,
      defaultOrigin: DEFAULT_ORIGIN,
      httpTimeoutMs: HTTP_TIMEOUT_MS,
      fetchImpl,
      stdout,
      stderr,
      resolveProAuth,
      mapRpcExitCode
    })
  }

  if (subcommand === "rsi") {
    return runRsiCommand({
      parsed,
      opts,
      envOrigin:
        opts.env?.["OA_CONTROL_PLANE_ORIGIN"] ??
        opts.env?.["OA_DESKTOP_ORIGIN"] ??
        opts.env?.["OA_API_ORIGIN"],
      defaultCwd,
      defaultOrigin: DEFAULT_ORIGIN,
      httpTimeoutMs: HTTP_TIMEOUT_MS,
      fetchImpl,
      stdout,
      stderr,
      resolveProAuth,
      redactSecrets,
      mapRpcExitCode
    })
  }

  if (subcommand === "sdk") {
    const verb = (parsed.positional[0] ?? "").trim()
    if (verb !== "generate") {
      stderr("Usage: oa-pro sdk generate --lang ts|py [--catalog <path> | --origin <url>] --out <dir> [--check]\n")
      return 2
    }
    const lang = parseSdkTargetLanguage(parsed.getOne("lang") ?? "")
    if (!lang) {
      stderr('oa-pro sdk generate requires --lang ts|py.\n')
      return 2
    }
    const outDirRaw = (parsed.getOne("out") ?? "").trim()
    const confineCwd = parsed.bools.has("confine-cwd")
    if (!admitSdkOutputDirectory(outDirRaw, confineCwd)) {
      stderr("oa-pro sdk generate: invalid or disallowed --out directory path.\n")
      return 2
    }
    const catalogFlag = parsed.getOne("catalog")
    const explicitOriginFlag = parsed.getOne("origin")
    const envOrigin =
      opts.env?.["OA_CONTROL_PLANE_ORIGIN"] ?? process.env["OA_CONTROL_PLANE_ORIGIN"] ?? ""
    const sourceMode = selectSdkCatalogSource({
      hasCatalogFlag: catalogFlag !== undefined,
      hasExplicitOriginFlag: explicitOriginFlag !== undefined,
      hasDefaultOrigin: Boolean(envOrigin.trim() || DEFAULT_ORIGIN)
    })
    if (sourceMode === "conflict") {
      stderr("oa-pro sdk generate: pass either --catalog <file> or --origin <url>, not both.\n")
      return 2
    }
    if (sourceMode === "missing") {
      stderr("oa-pro sdk generate: missing catalog source (--catalog or --origin).\n")
      return 2
    }

    let rawCatalogJson: unknown
    if (sourceMode === "file" && catalogFlag) {
      const resolvedCatPath = path.resolve(defaultCwd, catalogFlag)
      let rawText: string
      try {
        rawText = fs.readFileSync(resolvedCatPath, "utf8")
      } catch (e) {
        stderr(`oa-pro sdk generate: cannot read --catalog "${catalogFlag}": ${e instanceof Error ? e.message : String(e)}\n`)
        return 2
      }
      const decoded = parseJsonSafe(rawText)
      if (!decoded.ok) {
        stderr("oa-pro sdk generate: --catalog file is not valid JSON.\n")
        return 2
      }
      rawCatalogJson = decoded.value
    } else {
      const targetOrigin = (explicitOriginFlag || envOrigin || DEFAULT_ORIGIN)
        .trim()
        .replace(/\/+$/, "")
      const headers: Record<string, string> = { accept: "application/json" }
      const explicitToken = (parsed.getOne("token") ?? "").trim()
      if (explicitToken) {
        headers["authorization"] = `Bearer ${explicitToken}`
      } else {
        try {
          const auth = resolveProAuth(targetOrigin, opts)
          Object.assign(headers, auth.headers)
        } catch {
          // Allow unauthenticated / open-mode catalog export fetch
        }
      }
      const res = await fetchImpl(`${targetOrigin}/api/v1/catalog/export?mode=all`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      })
      if (!res.ok) {
        stderr(`oa-pro sdk generate: failed to fetch catalog (${res.status}).\n`)
        return mapRpcExitCode(res.status)
      }
      rawCatalogJson = await res.json()
    }

    const actionsArr = Array.isArray(rawCatalogJson)
      ? rawCatalogJson
      : isRecord(rawCatalogJson) && Array.isArray(rawCatalogJson["actions"])
        ? rawCatalogJson["actions"]
        : null
    if (!actionsArr) {
      stderr("oa-pro sdk generate: catalog payload must contain an 'actions' array.\n")
      return 2
    }

    const generated = generateWorkspaceSdk({
      actions: actionsArr as ReadonlyArray<ActionCatalogEntry>,
      lang
    })
    const resolvedOutDir = path.resolve(defaultCwd, outDirRaw)
    const targetFile = path.join(resolvedOutDir, generated.fileName)

    if (parsed.bools.has("check")) {
      const exists = fs.existsSync(targetFile)
      const currentContent = exists ? fs.readFileSync(targetFile, "utf8") : ""
      const headerSha = exists ? extractGeneratedSdkDigestHeader(currentContent) : null
      const exitCode = evaluateSdkCheckExitCode({
        fileExists: exists,
        digestMatches: headerSha === generated.catalogSha256,
        bytesMatch: currentContent === generated.content
      })
      if (exitCode !== 0) {
        stderr(
          `SDK drift detected in ${targetFile} (expected sha256=${generated.catalogSha256}, found=${headerSha ?? "missing"}).\n`
        )
        return 1
      }
      if (parsed.bools.has("json")) {
        stdout(
          `${JSON.stringify(
            {
              ok: true,
              checked: true,
              file: targetFile,
              lang,
              actionCount: generated.actionCount,
              catalogSha256: generated.catalogSha256
            },
            null,
            2
          )}\n`
        )
      } else {
        stdout(`SDK check passed: ${targetFile} (${generated.actionCount} actions, sha256=${generated.catalogSha256.slice(0, 12)}).\n`)
      }
      return 0
    }

    fs.mkdirSync(resolvedOutDir, { recursive: true })
    fs.writeFileSync(targetFile, generated.content, "utf8")
    if (parsed.bools.has("json")) {
      stdout(
        `${JSON.stringify(
          {
            ok: true,
            file: targetFile,
            lang,
            actionCount: generated.actionCount,
            catalogSha256: generated.catalogSha256
          },
          null,
          2
        )}\n`
      )
    } else {
      stdout(
        `Generated ${lang.toUpperCase()} Workspace SDK: ${targetFile} (${generated.actionCount} actions, sha256=${generated.catalogSha256.slice(0, 12)}).\n`
      )
    }
    return 0
  }

  if (subcommand === "rpc" || subcommand === "docs") {
    const isDocs = subcommand === "docs"
    const action = isDocs ? "openagents.docs.catalog_read" : (parsed.positional[0] ?? "").trim()
    if (!isValidRpcActionName(action)) {
      stderr(`Invalid or missing action "${action}". Expected openagents.<domain>.<verb>.\n`)
      return 2
    }
    let inputObj: Record<string, unknown> = {}
    if (isDocs) {
      const posUri = (parsed.positional[0] ?? "").trim()
      const uri =
        posUri && posUri !== "read" && posUri !== "search" ? posUri : parsed.getOne("uri")
      const query = parsed.getOne("query")
      inputObj = {
        ...(uri ? { uri } : !query ? { uri: "openagents-docs:///index.md" } : {}),
        ...(query ? { query } : {})
      }
    } else {
      const rawInput = parsed.getOne("input")
      const inputFile = parsed.getOne("input-file")
      const jsonText = inputFile
        ? fs.readFileSync(path.resolve(defaultCwd, inputFile), "utf8")
        : rawInput?.startsWith("@")
          ? fs.readFileSync(path.resolve(defaultCwd, rawInput.slice(1)), "utf8")
          : (rawInput ?? "{}")
      const decoded = parseJsonSafe(jsonText)
      if (!decoded.ok || !isRecord(decoded.value)) {
        stderr("oa-pro rpc --input must be a JSON object.\n")
        return 2
      }
      inputObj = decoded.value
    }

    const version = Number.parseInt(parsed.getOne("version") ?? "1", 10)
    if (!Number.isInteger(version) || version < 1) {
      stderr("oa-pro rpc --version must be a positive integer.\n")
      return 2
    }
    const scope = parsed.getOne("scope")
    const scopeId = parsed.getOne("scope-id")
    const idempotencyKey = parsed.getOne("idempotency-key")
    const ifNoneMatch = parsed.getOne("if-none-match")
    const isGet = parsed.bools.has("get")
    const isPreview = parsed.bools.has("preview")
    const explicitOrigin = (
      parsed.getOne("origin") ||
      opts.env?.["OA_CONTROL_PLANE_ORIGIN"] ||
      process.env["OA_CONTROL_PLANE_ORIGIN"] ||
      DEFAULT_ORIGIN
    )
      .trim()
      .replace(/\/+$/, "")

    let method: "GET" | "POST" = "POST"
    let fullUrl = `${explicitOrigin}/api/v1/invoke`
    let reqBody: Record<string, unknown> | undefined
    if (isGet) {
      method = "GET"
      const effScope = scope || "account"
      const effScopeId = scopeId || "self"
      const qs =
        Object.keys(inputObj).length > 0
          ? `?input=${encodeURIComponent(JSON.stringify(inputObj))}`
          : ""
      fullUrl = `${explicitOrigin}/api/v1/invoke/${encodeURIComponent(effScope)}/${encodeURIComponent(effScopeId)}/v${version}/${encodeURIComponent(action)}${qs}`
      if (Buffer.byteLength(fullUrl, "utf8") > 8192) {
        stderr("oa-pro rpc --get URL exceeds 8,192 bytes; omit --get to use POST.\n")
        return 2
      }
    } else {
      reqBody = {
        action,
        ...(scope ? { scope } : {}),
        ...(scopeId ? { scope_id: scopeId } : {}),
        input: inputObj,
        options: {
          version,
          ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {})
        }
      }
    }

    if (isPreview) {
      stdout(
        `${JSON.stringify(
          {
            preview: true,
            method,
            url: fullUrl,
            ...(reqBody ? { body: reqBody } : {})
          },
          null,
          2
        )}\n`
      )
      return 0
    }

    const explicitToken = (parsed.getOne("token") ?? "").trim()
    let rpcHeaders: Record<string, string> = { accept: "application/json" }
    if (explicitToken) {
      rpcHeaders["authorization"] = `Bearer ${explicitToken}`
    } else {
      try {
        const resolved = resolveProAuth(explicitOrigin, opts)
        rpcHeaders = { ...rpcHeaders, ...resolved.headers }
      } catch (e) {
        stderr(`${e instanceof Error ? e.message : String(e)}\n`)
        return 3
      }
    }
    if (method === "POST") rpcHeaders["content-type"] = "application/json"
    if (method === "GET" && ifNoneMatch) rpcHeaders["if-none-match"] = ifNoneMatch

    try {
      const res = await fetchImpl(fullUrl, {
        method,
        headers: rpcHeaders,
        ...(reqBody ? { body: JSON.stringify(reqBody) } : {}),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      })
      if (res.status === 304) {
        stdout(`${JSON.stringify({ not_modified: true, status: 304 })}\n`)
        return 0
      }
      const rawText = await res.text()
      if (rawText.trim().length > 0) stdout(`${rawText.trim()}\n`)
      return mapRpcExitCode(res.status)
    } catch (e) {
      stderr(`oa-pro rpc network error: ${e instanceof Error ? e.message : String(e)}\n`)
      return 5
    }
  }

  let auth: ProAuthConfig | undefined
  try {
    auth = resolveProAuth(parsed.getOne("origin"), opts)

    if (subcommand === "session-start") {
      const cwd = parsed.getOne("cwd") ?? defaultCwd
      const repo = parsed.getOne("repo")
      const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"]
      const query = parsed.getOne("query")
      const harness = parsed.getOne("harness") ?? "cli"
      const sessionId =
        parsed.getOne("session") ??
        opts.env?.["CLAUDE_SESSION_ID"] ??
        opts.env?.["OA_LOCAL_SESSION_ID"]
      const format = parsed.getOne("format") ?? (parsed.bools.has("json") ? "json" : "markdown")

      const qs = new URLSearchParams()
      if (cwd) qs.set("cwd", cwd)
      if (repo) qs.set("repo", repo)
      if (projectId) qs.set("projectId", projectId)
      if (query) qs.set("q", query)
      if (harness) qs.set("harness", harness)
      if (sessionId) qs.set("localSessionId", sessionId)

      const resp = await requestJson(
        auth,
        "GET",
        `/api/context/session-start?${qs.toString()}`,
        undefined,
        fetchImpl
      )
      if (!resp.ok || !isRecord(resp.data)) {
        stderr(`oa-pro session-start failed: ${extractErrorMessage(resp.data, resp.status)}\n`)
        return 1
      }
      const md = asString(resp.data["renderedContextMarkdown"], "")
      if (format === "json") {
        stdout(`${JSON.stringify(resp.data, null, 2)}\n`)
      } else if (format === "claude-hook") {
        stdout(
          `${JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "SessionStart",
              additionalContext: md
            }
          })}\n`
        )
      } else {
        stdout(`${md}\n`)
      }
      return 0
    }

    if (subcommand === "ask" || subcommand === "email" || subcommand === "slack") {
      const projectId =
        parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? ""
      if (!projectId) {
        stderr(`oa-pro ${subcommand} requires --project <projectId> (or OA_PROJECT_ID).\n`)
        return 1
      }
      const recipient = parsed.getOne("to")
      const channel =
        subcommand === "email"
          ? "email"
          : subcommand === "slack"
            ? "slack"
            : (parsed.getOne("channel") ?? (recipient?.includes("@") && recipient.includes(".") ? "email" : recipient ? "slack" : "in_app"))
      const resumeMode =
        parsed.getOne("resume") ?? (parsed.bools.has("auto-resume") ? "auto" : channel === "in_app" ? "auto" : "confirm")
      const harnessRaw = parsed.getOne("harness") ?? "cli"
      const harness =
        harnessRaw === "claude" ||
        harnessRaw === "codex" ||
        harnessRaw === "openagents-desktop" ||
        harnessRaw === "cli"
          ? harnessRaw
          : "cli"
      const localSessionId =
        parsed.getOne("session") ??
        opts.env?.["CLAUDE_SESSION_ID"] ??
        opts.env?.["OA_LOCAL_SESSION_ID"] ??
        ""
      const cwd = parsed.getOne("cwd") ?? defaultCwd
      const title = parsed.getOne("title")
      const subject = parsed.getOne("subject")
      const supportingContext = parsed.getOne("context")
      const prompt = parsed.positional.join(" ").trim()
      if (!prompt) {
        stderr(`oa-pro ${subcommand} requires a question/prompt argument.\n`)
        return 1
      }

      const choices = parsed.getAll("choice").map((raw, idx) => {
        const colon = raw.indexOf(":")
        if (colon > 0) {
          return {
            id: raw.slice(0, colon).trim(),
            label: raw.slice(colon + 1).trim(),
            ...(idx === 0 ? { recommended: true } : {})
          }
        }
        return {
          id: `opt_${idx + 1}`,
          label: raw.trim(),
          ...(idx === 0 ? { recommended: true } : {})
        }
      })

      const body: Record<string, unknown> = {
        prompt,
        channel,
        resumeMode,
        ...(title ? { title } : {}),
        ...(subject ? { subject } : {}),
        ...(supportingContext ? { supportingContext } : {}),
        ...(recipient ? { recipientRef: recipient } : {}),
        ...(choices.length > 0 ? { choices } : {}),
        ...(localSessionId
          ? {
              localSessionBinding: {
                harness,
                localSessionId,
                cwd
              }
            }
          : {})
      }

      const resp = await requestJson(
        auth,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/interactions`,
        body,
        fetchImpl
      )
      if (!resp.ok || !isRecord(resp.data)) {
        stderr(`oa-pro ${subcommand} failed: ${extractErrorMessage(resp.data, resp.status)}\n`)
        return 1
      }
      if (parsed.bools.has("json")) {
        stdout(`${JSON.stringify(resp.data, null, 2)}\n`)
      } else {
        const ixn = isRecord(resp.data["interaction"]) ? resp.data["interaction"] : {}
        const deliv = isRecord(resp.data["delivery"]) ? resp.data["delivery"] : {}
        stdout(
          `Created Interaction ${asString(ixn["interactionId"], "ixn_?")} (${asString(deliv["channel"], channel)} -> ${asString(deliv["recipient"], "in_app")}, resumeMode=${asString(ixn["resumeMode"], resumeMode)})\n`
        )
      }
      return 0
    }

    if (subcommand === "remember") {
      const scopeRaw = parsed.getOne("scope") ?? "user"
      if (scopeRaw !== "user" && scopeRaw !== "project" && scopeRaw !== "team") {
        stderr(`oa-pro remember: invalid --scope "${scopeRaw}". Expected user|project|team.\n`)
        return 1
      }
      const scopeId =
        scopeRaw === "user"
          ? (parsed.getOne("user") ?? "me")
          : scopeRaw === "project"
            ? (parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? "")
            : (parsed.getOne("team") ?? opts.env?.["OA_TEAM_ID"] ?? "")
      if (!scopeId) {
        stderr(`oa-pro remember (--scope ${scopeRaw}) requires --${scopeRaw} <id>.\n`)
        return 1
      }
      const value = parsed.positional.join(" ").trim()
      if (!value) {
        stderr("oa-pro remember requires rule/fact text.\n")
        return 1
      }
      const key = parsed.getOne("key")
      const resp = await requestJson(
        auth,
        "POST",
        `/api/scopes/${scopeRaw}/${encodeURIComponent(scopeId)}/memory`,
        {
          op: "remember",
          text: value,
          ...(key ? { key } : {})
        },
        fetchImpl
      )
      if (!resp.ok) {
        stderr(`oa-pro remember failed: ${extractErrorMessage(resp.data, resp.status)}\n`)
        return 1
      }
      if (parsed.bools.has("json")) {
        stdout(`${JSON.stringify(resp.data, null, 2)}\n`)
      } else {
        const fact = isRecord(resp.data) && isRecord(resp.data["fact"]) ? resp.data["fact"] : {}
        stdout(
          `Saved ${scopeRaw} memory [${asString(fact["key"], key ?? "rule")}]: ${asString(fact["text"], value)}\n`
        )
      }
      return 0
    }

    if (subcommand === "consult") {
      const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? ""
      const to = parsed.getOne("to") ?? ""
      const question = parsed.positional.join(" ").trim()
      if (!projectId || !to || !question) {
        stderr("oa-pro consult requires --project <id> --to <@teammate> <question>.\n")
        return 1
      }
      const resp = await requestJson(
        auth,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/acp`,
        {
          targetAccountId: to.replace(/^@/, ""),
          question,
          ...(parsed.getOne("approve")
            ? { approvedInteractionId: parsed.getOne("approve") }
            : {})
        },
        fetchImpl
      )
      if (!resp.ok) {
        stderr(`oa-pro consult failed: ${extractErrorMessage(resp.data, resp.status)}\n`)
        return 1
      }
      stdout(`${JSON.stringify(resp.data, null, 2)}\n`)
      return 0
    }

    if (subcommand === "surface") {
      const projectId = parsed.getOne("project") ?? opts.env?.["OA_PROJECT_ID"] ?? ""
      const prompt = parsed.positional.join(" ").trim()
      const title = parsed.getOne("title") ?? (prompt.slice(0, 64) || "Decision Surface")
      if (!projectId || !prompt) {
        stderr("oa-pro surface requires --project <id> <prompt>.\n")
        return 1
      }
      const resp = await requestJson(
        auth,
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/coordinator/message`,
        {
          text: `/surface ${title} :: ${prompt}`
        },
        fetchImpl
      )
      if (!resp.ok) {
        stderr(`oa-pro surface failed: ${extractErrorMessage(resp.data, resp.status)}\n`)
        return 1
      }
      stdout(`${JSON.stringify(resp.data, null, 2)}\n`)
      return 0
    }

    if (subcommand === "resume") {
      const confirmId = parsed.getOne("confirm")
      if (confirmId) {
        const choiceId = parsed.getOne("choice")
        const freeformText = parsed.positional.join(" ").trim() || undefined
        const ackResp = await requestJson(
          auth,
          "POST",
          `/api/interactions/${encodeURIComponent(confirmId)}/ack-resume`,
          {
            confirmPending: true,
            ...(choiceId ? { choiceId } : {}),
            ...(freeformText ? { freeformText } : {})
          },
          fetchImpl
        )
        if (!ackResp.ok || !isRecord(ackResp.data)) {
          stderr(`oa-pro resume --confirm failed: ${extractErrorMessage(ackResp.data, ackResp.status)}\n`)
          return 1
        }
        if (parsed.bools.has("json")) {
          stdout(`${JSON.stringify(ackResp.data, null, 2)}\n`)
        } else {
          stdout(`${asString(ackResp.data["resumePrompt"], "")}\n`)
        }
        return 0
      }

      const qs = new URLSearchParams()
      const harness = parsed.getOne("harness")
      const sessionId = parsed.getOne("session")
      const cwd = parsed.getOne("cwd")
      if (harness) qs.set("harness", harness)
      if (sessionId) qs.set("localSessionId", sessionId)
      if (cwd) qs.set("cwd", cwd)

      const queueResp = await requestJson(
        auth,
        "GET",
        `/api/interactions/resume-queue?${qs.toString()}`,
        undefined,
        fetchImpl
      )
      if (!queueResp.ok || !isRecord(queueResp.data)) {
        stderr(`oa-pro resume failed: ${extractErrorMessage(queueResp.data, queueResp.status)}\n`)
        return 1
      }

      const items = Array.isArray(queueResp.data["items"]) ? queueResp.data["items"] : []
      if (parsed.bools.has("apply") && items.length > 0) {
        const appliedPrompts: Array<string> = []
        for (const rawItem of items) {
          if (!isRecord(rawItem) || !isRecord(rawItem["interaction"])) continue
          const id = asOptionalString(rawItem["interaction"]["interactionId"])
          const mode = asString(rawItem["deliveryMode"], "confirm_ready")
          if (!id) continue
          const ack = await requestJson(
            auth,
            "POST",
            `/api/interactions/${encodeURIComponent(id)}/ack-resume`,
            { confirmPending: mode === "confirm_ready" },
            fetchImpl
          )
          if (ack.ok && isRecord(ack.data)) {
            appliedPrompts.push(asString(ack.data["resumePrompt"], ""))
          }
        }
        if (parsed.bools.has("json")) {
          stdout(`${JSON.stringify({ appliedCount: appliedPrompts.length, prompts: appliedPrompts }, null, 2)}\n`)
        } else {
          stdout(`${appliedPrompts.join("\n\n")}\n`)
        }
        return 0
      }

      if (parsed.bools.has("json")) {
        stdout(`${JSON.stringify(queueResp.data, null, 2)}\n`)
      } else if (items.length === 0) {
        stdout("No pending Interaction resumes.\n")
      } else {
        for (const rawItem of items) {
          if (!isRecord(rawItem) || !isRecord(rawItem["interaction"])) continue
          const id = asString(rawItem["interaction"]["interactionId"], "ixn_?")
          const mode = asString(rawItem["deliveryMode"], "confirm_ready")
          const rule = asString(rawItem["appliedConstraintRule"], "")
          stdout(`[${mode}] ${id}: ${rule}\n`)
        }
      }
      return 0
    }

    stderr(`Unknown oa-pro command: "${subcommand}". Run "oa-pro --help" for usage.\n`)
    return 1
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err)
    stderr(`oa-pro error: ${redactSecrets(rawMsg, auth)}\n`)
    return 1
  }
}
