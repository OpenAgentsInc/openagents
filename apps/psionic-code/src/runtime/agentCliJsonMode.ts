/**
 * Pure Local Coding-Agent Environment Detection, Single-Line JSON Receipt Formatting,
 * and Offline Bundled Documentation Path Resolution (`#15089` / Wave C13).
 *
 * Strictly zero cloud URLs, zero external SDKs, and zero interior Effect runtime calls so
 * `verify:purity` (`local-psionic` bundle) and `check-thin-core` stay 100% clean.
 */
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  redactToolDefinitionsForTelemetry,
  scrubDurableTelemetryText
} from "@openagentsinc/agent/psionic-engine/DurableTelemetry.ts"
import type { RegisteredSecretsInput, ScrubTextOptions } from "./secretScrub.ts"

export const CODING_AGENT_ENV_VARS = ["AI_AGENT", "CLAUDECODE", "CODEX", "OPENCODE"] as const

export type CodingAgentEnvVar = (typeof CODING_AGENT_ENV_VARS)[number]

export interface CodingAgentEnvironmentDetection {
  readonly active: boolean
  readonly detectedVar: CodingAgentEnvVar | null
  readonly agentName: string | null
}

function isTruthyAgentEnvValue(raw: string | undefined): boolean {
  if (typeof raw !== "string") return false
  const trimmed = raw.trim()
  if (trimmed.length === 0) return false
  const lower = trimmed.toLowerCase()
  return lower !== "0" && lower !== "false" && lower !== "no" && lower !== "off"
}

/**
 * Inspects environment variables (`AI_AGENT`, `CLAUDECODE`, `CODEX`, `OPENCODE`) to detect
 * whether the CLI is running inside an automated coding agent harness.
 */
export function detectCodingAgentEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env
): CodingAgentEnvironmentDetection {
  for (const varName of CODING_AGENT_ENV_VARS) {
    const raw = env[varName]
    if (isTruthyAgentEnvValue(raw)) {
      const trimmed = (raw ?? "").trim()
      const explicitLabel =
        trimmed !== "1" && trimmed.toLowerCase() !== "true" ? trimmed : varName.toLowerCase()
      return {
        active: true,
        detectedVar: varName,
        agentName: explicitLabel
      }
    }
  }
  return {
    active: false,
    detectedVar: null,
    agentName: null
  }
}

/**
 * Returns `true` when any coding-agent environment marker (`AI_AGENT`, `CLAUDECODE`,
 * `CODEX`, `OPENCODE`) is enabled.
 */
export function isCodingAgentEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return detectCodingAgentEnvironment(env).active
}

export interface AgentJsonModeOptions {
  readonly jsonFlag?: boolean | undefined
  readonly humanFlag?: boolean | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

/**
 * Resolves whether CLI commands should emit compact single-line JSON output instead of
 * ANSI/decorative human prose (`--json` wins, `--human` overrides env auto-detection).
 */
export function shouldEmitAgentJsonOutput(options?: AgentJsonModeOptions): boolean {
  if (options?.jsonFlag === true) return true
  if (options?.humanFlag === true) return false
  return isCodingAgentEnvironment(options?.env)
}

// Matches CSI/OSC terminal ANSI escape codes (`\u001B[...m`, `\u009B...`) without control-regex lint warnings
const ANSI_ESCAPE_RE = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}]*${String.fromCharCode(7)})`,
  "g"
)

function stripAnsiCodes(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, "")
}

function sanitizeJsonReceiptNode(
  value: unknown,
  scrubSecrets: boolean,
  scrubOpts: ScrubTextOptions | undefined
): unknown {
  if (typeof value === "string") {
    const clean = stripAnsiCodes(value)
    return scrubSecrets ? scrubDurableTelemetryText(clean, scrubOpts) : clean
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonReceiptNode(item, scrubSecrets, scrubOpts))
  }
  if (typeof value === "object" && value !== null) {
    const base = scrubSecrets
      ? (redactToolDefinitionsForTelemetry([value], scrubOpts)[0] as Record<string, unknown>)
      : (value as Record<string, unknown>)
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(base)) {
      out[k] = sanitizeJsonReceiptNode(v, scrubSecrets, scrubOpts)
    }
    return out
  }
  return value
}

export interface FormatAgentJsonReceiptOptions {
  /** Scrub credentials, tokens, and PII canaries before serializing (default: `true`). */
  readonly scrubSecrets?: boolean | undefined
  /** Optional exact secrets to scrub alongside built-in token/PII detectors. */
  readonly secrets?: RegisteredSecretsInput | undefined
}

/**
 * Formats a structured CLI receipt as a guaranteed single-line JSON string (zero ANSI escapes,
 * zero unescaped newlines, and deterministic secret/PII scrubbing by default).
 */
export function formatAgentJsonReceipt<T extends Readonly<Record<string, unknown>>>(
  receipt: T,
  options?: FormatAgentJsonReceiptOptions
): string {
  const scrubSecrets = options?.scrubSecrets !== false
  const scrubOpts: ScrubTextOptions | undefined =
    options?.secrets !== undefined ? { secrets: options.secrets } : undefined
  const sanitized = sanitizeJsonReceiptNode(receipt, scrubSecrets, scrubOpts)
  return JSON.stringify(sanitized)
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))

function isScanBoundaryDir(dir: string): boolean {
  const resolved = path.resolve(dir)
  const parent = path.dirname(resolved)
  if (parent === resolved) return true
  if (
    resolved === "/Users" ||
    resolved === "/home" ||
    resolved === "/Volumes" ||
    resolved === "/tmp" ||
    resolved === "/private/tmp" ||
    resolved === "/var/folders"
  ) {
    return true
  }
  if (parent === "/Users" || parent === "/home" || parent === "/Volumes") {
    return true
  }
  return false
}

function collectWorkspaceAnchors(startDir: string): ReadonlyArray<string> {
  const anchors: Array<string> = []
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 12; depth += 1) {
    if (isScanBoundaryDir(current)) break
    anchors.push(current)
    if (
      fs.existsSync(path.join(current, ".git")) ||
      fs.existsSync(path.join(current, "pnpm-workspace.yaml"))
    ) {
      break
    }
    const next = path.dirname(current)
    if (next === current) break
    current = next
  }
  return anchors
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

export type BundledOfflineDocsPackageType = "effuse" | "coalesce" | "ui"

export type BundledOfflineDocsPackageName =
  | "@openagentsinc/effuse"
  | "@openagentsinc/coalesce"
  | "@openagentsinc/ui"

const DOCS_PACKAGE_METADATA: Readonly<
  Record<
    BundledOfflineDocsPackageType,
    {
      readonly packageName: BundledOfflineDocsPackageName
      readonly monorepoSubdir: string
      readonly cliSiblingPackageName: string | null
      readonly siblingDirName: string
    }
  >
> = {
  effuse: {
    packageName: "@openagentsinc/effuse",
    monorepoSubdir: path.join("packages", "effuse", "docs"),
    cliSiblingPackageName: "@openagentsinc/effuse-cli",
    siblingDirName: "effuse"
  },
  coalesce: {
    packageName: "@openagentsinc/coalesce",
    monorepoSubdir: path.join("packages", "coalesce", "docs"),
    cliSiblingPackageName: "@openagentsinc/coalesce-cli",
    siblingDirName: "coalesce"
  },
  ui: {
    packageName: "@openagentsinc/ui",
    monorepoSubdir: path.join("packages", "ui", "docs"),
    cliSiblingPackageName: null,
    siblingDirName: "ui"
  }
}

function normalizeDocsPackageTypeToken(raw: string): BundledOfflineDocsPackageType | null {
  const normalized = raw.trim().toLowerCase()
  if (normalized === "effuse" || normalized === "@openagentsinc/effuse") return "effuse"
  if (normalized === "coalesce" || normalized === "@openagentsinc/coalesce") return "coalesce"
  if (normalized === "ui" || normalized === "@openagentsinc/ui") return "ui"
  return null
}

function readAnchorPackageName(anchor: string): string | null {
  const pkgJsonPath = path.join(anchor, "package.json")
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
      readonly name?: unknown
    }
    return typeof parsed.name === "string" ? parsed.name : null
  } catch {
    return null
  }
}

function candidateDocsDirsForAnchor(
  anchor: string,
  packageType: BundledOfflineDocsPackageType
): ReadonlyArray<string> {
  const meta = DOCS_PACKAGE_METADATA[packageType]
  const out: Array<string> = []

  const pkgJsonPath = path.join(anchor, "package.json")
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const req = createRequire(pkgJsonPath)
      const resolvedPkgJson = req.resolve(`${meta.packageName}/package.json`)
      out.push(path.join(path.dirname(resolvedPkgJson), "docs"))
    } catch {
      // Fall back to direct node_modules and workspace layout checks
    }
  }

  out.push(path.join(anchor, "node_modules", ...meta.packageName.split("/"), "docs"))
  out.push(path.join(anchor, meta.monorepoSubdir))

  const anchorPkgName = readAnchorPackageName(anchor)
  if (anchorPkgName === meta.packageName) {
    out.push(path.join(anchor, "docs"))
  } else if (meta.cliSiblingPackageName !== null && anchorPkgName === meta.cliSiblingPackageName) {
    out.push(path.resolve(anchor, "..", meta.siblingDirName, "docs"))
  } else if (packageType === "ui" && anchorPkgName === "@openagentsinc/coalesce") {
    out.push(path.resolve(anchor, "..", "ui", "docs"))
  }

  return out
}

export type ParsedDocsCliFlags =
  | {
      readonly ok: true
      readonly packageType: BundledOfflineDocsPackageType
      readonly topic: string | undefined
      readonly list: boolean
      readonly help: boolean
      readonly json: boolean
      readonly human: boolean
      readonly rootDir: string | undefined
    }
  | {
      readonly ok: false
      readonly error: string
    }

/**
 * Pure CLI argument parser for offline framework/UI documentation lookup (`--effuse`,
 * `--coalesce`, `--ui`, `--package <effuse|coalesce|ui>`, `--list`, `--root <dir>`, `[topic]`).
 */
export function parseDocsCliFlag(argv: ReadonlyArray<string>): ParsedDocsCliFlags {
  let packageType: BundledOfflineDocsPackageType = "effuse"
  let explicitPackageCount = 0
  let topic: string | undefined
  let list = false
  let help = false
  let json = false
  let human = false
  let rootDir: string | undefined

  const assignPackageType = (next: BundledOfflineDocsPackageType): string | null => {
    if (explicitPackageCount > 0 && packageType !== next) {
      return "Conflicting package flags: specify at most one of --effuse, --coalesce, or --ui."
    }
    packageType = next
    explicitPackageCount += 1
    return null
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? ""
    if (arg === "--effuse") {
      const conflict = assignPackageType("effuse")
      if (conflict !== null) return { ok: false, error: conflict }
    } else if (arg === "--coalesce") {
      const conflict = assignPackageType("coalesce")
      if (conflict !== null) return { ok: false, error: conflict }
    } else if (arg === "--ui") {
      const conflict = assignPackageType("ui")
      if (conflict !== null) return { ok: false, error: conflict }
    } else if (arg === "--package" || arg.startsWith("--package=")) {
      const rawVal = arg.startsWith("--package=") ? arg.slice("--package=".length) : argv[++i]
      if (!rawVal) {
        return { ok: false, error: "Missing package name after --package (expected effuse, coalesce, or ui)." }
      }
      const parsedPkg = normalizeDocsPackageTypeToken(rawVal)
      if (parsedPkg === null) {
        return {
          ok: false,
          error: `Unknown docs package "${rawVal}". Expected effuse, coalesce, or ui.`
        }
      }
      const conflict = assignPackageType(parsedPkg)
      if (conflict !== null) return { ok: false, error: conflict }
    } else if (arg === "--list") {
      list = true
    } else if (arg === "--json") {
      json = true
    } else if (arg === "--human") {
      human = true
    } else if (arg === "--help" || arg === "-h") {
      help = true
    } else if (arg === "--root" || arg.startsWith("--root=")) {
      const rawRoot = arg.startsWith("--root=") ? arg.slice("--root=".length) : argv[++i]
      if (!rawRoot || rawRoot.trim().length === 0) {
        return { ok: false, error: "Missing directory argument after --root." }
      }
      rootDir = rawRoot
    } else if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown flag: ${arg}` }
    } else if (topic === undefined) {
      topic = arg
    } else {
      return { ok: false, error: `Unexpected extra positional argument: ${arg}` }
    }
  }

  return {
    ok: true,
    packageType,
    topic,
    list,
    help,
    json,
    human,
    rootDir
  }
}

export interface ResolveBundledOfflineDocsOptions {
  readonly topic?: string | undefined
  readonly packageType?: BundledOfflineDocsPackageType | undefined
  readonly cwd?: string | undefined
  readonly rootDir?: string | undefined
}

export type BundledOfflineDocsResolution =
  | {
      readonly ok: true
      readonly packageName: BundledOfflineDocsPackageName
      readonly docsDir: string
      readonly guidePath: string | null
    }
  | {
      readonly ok: false
      readonly packageName: BundledOfflineDocsPackageName
      readonly error: string
      readonly searched: ReadonlyArray<string>
    }

/**
 * Pure offline documentation path resolver for `@openagentsinc/effuse/docs`,
 * `@openagentsinc/coalesce/docs`, and `@openagentsinc/ui/docs` — zero network calls,
 * bounded strictly within workspace roots.
 */
export function resolveBundledOfflineDocsPath(
  options?: ResolveBundledOfflineDocsOptions
): BundledOfflineDocsResolution {
  const packageType: BundledOfflineDocsPackageType = options?.packageType ?? "effuse"
  const packageName = DOCS_PACKAGE_METADATA[packageType].packageName
  const searched: Array<string> = []

  const checkDir = (candidate: string): string | null => {
    const resolved = path.resolve(candidate)
    if (!searched.includes(resolved)) searched.push(resolved)
    return isDirectory(resolved) ? resolved : null
  }

  let foundDocsDir: string | null = null
  if (typeof options?.rootDir === "string" && options.rootDir.trim().length > 0) {
    const explicitRoot = path.resolve(options.rootDir)
    for (const cand of candidateDocsDirsForAnchor(explicitRoot, packageType)) {
      const hit = checkDir(cand)
      if (hit !== null) {
        foundDocsDir = hit
        break
      }
    }
    if (
      foundDocsDir === null &&
      isDirectory(explicitRoot) &&
      fs.existsSync(path.join(explicitRoot, "documentation.md"))
    ) {
      foundDocsDir = explicitRoot
    }
  } else {
    const startCwd =
      typeof options?.cwd === "string" && options.cwd.trim().length > 0
        ? path.resolve(options.cwd)
        : process.cwd()
    const anchors = [...collectWorkspaceAnchors(startCwd), ...collectWorkspaceAnchors(MODULE_DIR)]
    const seen = new Set<string>()
    outer: for (const anchor of anchors) {
      if (seen.has(anchor)) continue
      seen.add(anchor)
      for (const cand of candidateDocsDirsForAnchor(anchor, packageType)) {
        const hit = checkDir(cand)
        if (hit !== null) {
          foundDocsDir = hit
          break outer
        }
      }
    }
  }

  if (foundDocsDir === null) {
    return {
      ok: false,
      packageName,
      error: `Could not locate offline docs directory for ${packageName}.`,
      searched
    }
  }

  if (options?.topic === undefined || options.topic.trim().length === 0) {
    return {
      ok: true,
      packageName,
      docsDir: foundDocsDir,
      guidePath: null
    }
  }

  const slug = options.topic.trim().replace(/\.md$/i, "")
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(slug)) {
    return {
      ok: false,
      packageName,
      error: `Invalid topic slug "${options.topic}". Expected an alphanumeric/kebab-case guide name.`,
      searched
    }
  }

  const guideFile = path.resolve(foundDocsDir, `${slug}.md`)
  if (!fs.existsSync(guideFile)) {
    return {
      ok: false,
      packageName,
      error: `Guide "${slug}.md" was not found in ${foundDocsDir}.`,
      searched
    }
  }

  return {
    ok: true,
    packageName,
    docsDir: foundDocsDir,
    guidePath: guideFile
  }
}
