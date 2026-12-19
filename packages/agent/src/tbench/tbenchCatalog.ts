// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench task catalog discovery, task.toml parser & canary-safe instruction loader).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ByteSize, Data, Effect, FileSystem, Layer, Option, Path, PlatformError } from "effect"

export class TBenchCatalogError extends Data.TaggedError("TBenchCatalogError")<{
  readonly message: string
}> {}

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))
import { NodePathLayer, NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type {
  ResolveTBenchTaskInput,
  TBenchArtifactSpec,
  TBenchCatalogOptions,
  TBenchCh247SplitId,
  TBenchComposeServiceStatus,
  TBenchProgressCallbacks,
  TBenchSplitsManifest,
  TBenchSuiteId,
  TBenchTaskDescriptor,
  TBenchVerifierCollectSpec
} from "./tbenchTypes.ts"

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => fs.readdirSync(p),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    }),
  readFileString: (p) =>
    Effect.try({
      try: () => fs.readFileSync(p, "utf8"),
      catch: (cause) => toSyncFsError("readFileString", p, cause)
    })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  NodePathLayer
)

export const DEFAULT_TBENCH_UPSTREAM_REPO_URL =
  "https://github.com/harbor-framework/terminal-bench.git"
export const DEFAULT_TBENCH_UPSTREAM_REF = "main"

export const isSealedTBenchSplit = (split: TBenchCh247SplitId | undefined): boolean =>
  split === "tb41_confirm" || split === "tb41_vault" || split === "tb2_vault10_holdout"

export const classifyTBenchTaskSplit = (
  slug: string,
  suite: TBenchSuiteId,
  manifest: TBenchSplitsManifest | null
): TBenchCh247SplitId => {
  if (!manifest) return "unassigned"
  const norm = slug.trim().toLowerCase()
  if (suite !== "tb2") {
    const taskMeta = manifest.tasks[norm]
    if (taskMeta) return taskMeta.split
    if (manifest.splits.tb41_confirm.includes(norm)) return "tb41_confirm"
    if (manifest.splits.tb41_vault.includes(norm)) return "tb41_vault"
    if (manifest.splits.tb41_dev.includes(norm)) return "tb41_dev"
  }
  if (suite !== "tb4") {
    if (manifest.splits.tb2_vault10_holdout.includes(norm)) return "tb2_vault10_holdout"
    if (manifest.splits.tb2_anchor12_dev.includes(norm)) return "tb2_anchor12_dev"
  }
  return "unassigned"
}

const MODULE_REPO_SPLITS_CANDIDATES: ReadonlyArray<string> = (() => {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    return [
      path.resolve(dir, "..", "..", "..", "evals", "terminal-bench", "splits", "tb41-splits.json"),
      path.resolve(dir, "..", "..", "..", "..", "evals", "terminal-bench", "splits", "tb41-splits.json"),
      path.resolve(dir, "..", "..", "..", "..", "..", "evals", "terminal-bench", "splits", "tb41-splits.json")
    ]
  } catch {
    return []
  }
})()

const resolveDefaultSplitsFilePath = (opts?: TBenchCatalogOptions): string | null => {
  const env = opts?.env ?? process.env
  const candidates = [
    opts?.splitsFilePath?.trim(),
    env["TBENCH_SPLITS_FILE"]?.trim(),
    path.resolve(process.cwd(), "evals", "terminal-bench", "splits", "tb41-splits.json"),
    path.resolve(process.cwd(), "..", "..", "evals", "terminal-bench", "splits", "tb41-splits.json"),
    ...MODULE_REPO_SPLITS_CANDIDATES,
    path.join(resolveOpenAgentsHomeDir(opts), "tbench", "tb41-splits.json")
  ].filter((p): p is string => Boolean(p && p.length > 0))
  for (const cand of candidates) {
    if (syncStatOrNull(cand)?.isFile()) return cand
  }
  return null
}

export const loadTBenchSplitsManifest = (
  opts?: TBenchCatalogOptions
): TBenchSplitsManifest | null => {
  const filePath = resolveDefaultSplitsFilePath(opts)
  if (!filePath) return null
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as TBenchSplitsManifest
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.splits === "object" &&
      parsed.splits !== null &&
      typeof parsed.tasks === "object" &&
      parsed.tasks !== null
    ) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

export const resolveOpenAgentsHomeDir = (opts?: TBenchCatalogOptions): string => {
  const env = opts?.env ?? process.env
  const home = opts?.homeDir ?? os.homedir()
  const explicit = env["OPENAGENTS_HOME"]?.trim()
  return explicit && explicit.length > 0 ? path.resolve(explicit) : path.join(home, ".openagents")
}

export const resolveManagedTBenchRepoDir = (opts?: TBenchCatalogOptions): string =>
  path.join(resolveOpenAgentsHomeDir(opts), "tbench", "terminal-bench")

export const resolveExecutableOnSystem = (
  binaryName: string,
  env: NodeJS.ProcessEnv = process.env,
  extraDirs: ReadonlyArray<string> = []
): string | null => {
  const pathDirs = (env["PATH"] ?? "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
  const home = os.homedir()
  const fallbackDirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    path.join(home, ".nix-profile", "bin"),
    "/run/current-system/sw/bin",
    "/snap/bin",
    "/usr/bin",
    "/bin",
    path.join(home, ".local", "bin"),
    ...extraDirs
  ]
  const seen = new Set<string>()
  for (const dir of [...pathDirs, ...fallbackDirs]) {
    if (seen.has(dir)) continue
    seen.add(dir)
    const candidate = path.join(dir, binaryName)
    try {
      const st = syncStatOrNull(candidate)
      if (st?.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      }
    } catch {
      // ignore non-executable or inaccessible candidate
    }
  }
  return null
}

interface TBenchSuiteRoot {
  readonly suite: TBenchSuiteId
  readonly suiteLabel: string
  readonly dir: string
}

const CANARY_LINE_RE =
  /^\s*(?:#|<!--).*?(?:BENCHMARK DATA SHOULD NEVER APPEAR|harbor-canary|terminal-bench-canary).*?(?:-->)?\s*$/gim

export const stripTBenchCanaryComments = (raw: string): string =>
  raw.replace(CANARY_LINE_RE, "").trim()

const unquoteTomlString = (raw: string): string => {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\")
  }
  return trimmed
}

const parseTomlStringArray = (raw: string): Array<string> => {
  const inner = raw.trim()
  if (!inner.startsWith("[") || !inner.endsWith("]")) return []
  const body = inner.slice(1, -1).trim()
  if (body.length === 0) return []
  const out: Array<string> = []
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) {
    const val = (m[1] ?? m[2] ?? "").trim()
    if (val.length > 0) out.push(val)
  }
  return out
}

/**
 * Lightweight, zero-dependency parser for Harbor / Terminal-Bench `task.toml` files
 * supporting top-level keys, `[task]`, `[metadata]`, `[environment]`, `[agent]`, and `[verifier]`,
 * including multiline `artifacts = [\n ... \n]` arrays.
 */
export const parseHarborTaskToml = (
  tomlText: string
): Record<string, Record<string, string | number | boolean | ReadonlyArray<string>>> => {
  const result: Record<string, Record<string, string | number | boolean | ReadonlyArray<string>>> = {
    root: {}
  }
  let section = "root"
  const lines = tomlText.split(/\r?\n/)

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]!
    const hashIdx = (() => {
      let inDouble = false
      let inSingle = false
      for (let c = 0; c < rawLine.length; c += 1) {
        const ch = rawLine[c]!
        if (ch === '"' && !inSingle && rawLine[c - 1] !== "\\") inDouble = !inDouble
        else if (ch === "'" && !inDouble) inSingle = !inSingle
        else if (ch === "#" && !inDouble && !inSingle) return c
      }
      return -1
    })()
    const clean = (hashIdx >= 0 ? rawLine.slice(0, hashIdx) : rawLine).trim()
    if (clean.length === 0) continue

    if (clean.startsWith("[[") && clean.endsWith("]]")) {
      section = clean.slice(2, -2).trim()
      if (!result[section]) result[section] = {}
      continue
    }
    if (clean.startsWith("[") && clean.endsWith("]")) {
      section = clean.slice(1, -1).trim()
      if (!result[section]) result[section] = {}
      continue
    }

    const eqIdx = clean.indexOf("=")
    if (eqIdx <= 0) continue
    const key = clean.slice(0, eqIdx).trim()
    let valText = clean.slice(eqIdx + 1).trim()

    if (valText.startsWith("[") && !valText.endsWith("]")) {
      const parts = [valText]
      while (i + 1 < lines.length) {
        i += 1
        const nextLine = lines[i]!
        const nextClean = nextLine.replace(/#.*$/, "").trim()
        parts.push(nextClean)
        if (nextClean.endsWith("]")) break
      }
      valText = parts.join(" ")
    }

    const bucket = (result[section] ??= {})
    if (valText.startsWith("[") && valText.endsWith("]")) {
      bucket[key] = parseTomlStringArray(valText)
    } else if (valText === "true" || valText === "false") {
      bucket[key] = valText === "true"
    } else if (/^-?\d+(?:\.\d+)?$/.test(valText)) {
      bucket[key] = Number(valText)
    } else {
      bucket[key] = unquoteTomlString(valText)
    }
  }

  return result
}

export interface ParsedDockerComposeServiceMeta {
  readonly hasBuild: boolean
  readonly hasImage: boolean
  readonly hasWorkingDir: boolean
  readonly hasCommand: boolean
  readonly hasHealthcheck: boolean
  readonly exposedPorts?: ReadonlyArray<number> | undefined
}

export interface ParsedDockerComposeVncEndpoint {
  readonly host: string
  readonly port: number
}

export interface ParsedDockerComposeManifest {
  readonly services: ReadonlyArray<string>
  readonly primaryService: string | undefined
  readonly serviceMeta: Readonly<Record<string, ParsedDockerComposeServiceMeta>>
  readonly vncEndpoint?: ParsedDockerComposeVncEndpoint | undefined
}

function extractComposeContainerPorts(rawSpec: string): ReadonlyArray<number> {
  const cleaned = rawSpec
    .replace(/#.*$/, "")
    .trim()
    .replace(/^-\s*/, "")
    .replace(/^["']|["']$/g, "")
    .trim()
  if (cleaned.length === 0) return []
  const targetMatch = cleaned.match(/^target\s*:\s*(\d{1,5})(?:\s|$)/)
  if (targetMatch?.[1]) {
    const port = Number.parseInt(targetMatch[1], 10)
    return Number.isFinite(port) && port >= 1 && port <= 65535 ? [port] : []
  }
  const strippedProto = cleaned.replace(/\/(?:tcp|udp)$/i, "")
  const arrowParts = strippedProto.split("->")
  const rhs = (arrowParts.length > 1 ? arrowParts[arrowParts.length - 1] : strippedProto) ?? ""
  const colonParts = rhs.split(":")
  const portToken = (colonParts[colonParts.length - 1] ?? "").trim()
  const rangeMatch = portToken.match(/^(\d{1,5})-(\d{1,5})$/)
  if (rangeMatch?.[1] && rangeMatch[2]) {
    const start = Number.parseInt(rangeMatch[1], 10)
    const end = Number.parseInt(rangeMatch[2], 10)
    if (start <= 5900 && end >= 5900) return [5900]
    return Number.isFinite(start) && start >= 1 && start <= 65535 ? [start] : []
  }
  if (/^\d{1,5}$/.test(portToken)) {
    const port = Number.parseInt(portToken, 10)
    return Number.isFinite(port) && port >= 1 && port <= 65535 ? [port] : []
  }
  return []
}

/**
 * Zero-dependency parser for the top-level `services:` section of `docker-compose.yaml` / `.yml`.
 * Identifies service names, per-service metadata (`build`, `image`, `working_dir`, `command`,
 * `healthcheck`, `ports`/`expose`), selects the primary agent service (`main`, else `client`,
 * else first service with `working_dir`, else first service with `build`, else first declared
 * service), and detects any VNC workstation endpoint exposing port `5900`.
 */
export const parseDockerComposeServices = (yamlText: string): ParsedDockerComposeManifest => {
  const lines = yamlText.split(/\r?\n/)
  const services: Array<string> = []
  const meta: Record<
    string,
    {
      hasBuild: boolean
      hasImage: boolean
      hasWorkingDir: boolean
      hasCommand: boolean
      hasHealthcheck: boolean
      exposedPorts: Array<number>
    }
  > = {}

  let inServices = false
  let serviceIndent: number | null = null
  let currentService: string | null = null
  let propIndent: number | null = null
  let currentProp: string | null = null

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue
    const indent = rawLine.length - rawLine.trimStart().length

    if (!inServices) {
      if (indent === 0 && /^services\s*:(?:\s*(?:#.*)?)?$/.test(trimmed)) {
        inServices = true
      }
      continue
    }

    // Reached another top-level key (`networks:`, `volumes:`, etc.)
    if (indent === 0) {
      break
    }

    if (serviceIndent === null) {
      serviceIndent = indent
    }

    if (indent === serviceIndent) {
      const m = trimmed.match(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:(?:\s*(?:#.*)?)?$/)
      const svcName = (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim()
      if (svcName.length > 0) {
        currentService = svcName
        propIndent = null
        currentProp = null
        if (!meta[svcName]) {
          services.push(svcName)
          meta[svcName] = {
            hasBuild: false,
            hasImage: false,
            hasWorkingDir: false,
            hasCommand: false,
            hasHealthcheck: false,
            exposedPorts: []
          }
        }
      }
      continue
    }

    if (currentService && indent > serviceIndent) {
      if (propIndent === null || indent < propIndent) {
        propIndent = indent
      }
      if (indent === propIndent) {
        const propMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*:(.*)$/)
        const prop = propMatch?.[1] ?? null
        const inlineRest = (propMatch?.[2] ?? "").trim()
        currentProp = prop
        const entry = meta[currentService]
        if (entry && prop) {
          if (prop === "build") entry.hasBuild = true
          else if (prop === "image") entry.hasImage = true
          else if (prop === "working_dir") entry.hasWorkingDir = true
          else if (prop === "command") entry.hasCommand = true
          else if (prop === "healthcheck") entry.hasHealthcheck = true
          else if ((prop === "ports" || prop === "expose") && inlineRest.startsWith("[")) {
            const inner = inlineRest.replace(/^\[|\]$/g, "")
            for (const tok of inner.split(",")) {
              for (const port of extractComposeContainerPorts(tok)) {
                if (!entry.exposedPorts.includes(port)) entry.exposedPorts.push(port)
              }
            }
          }
        }
      } else if (
        propIndent !== null &&
        indent > propIndent &&
        (currentProp === "ports" || currentProp === "expose")
      ) {
        const entry = meta[currentService]
        if (entry) {
          for (const port of extractComposeContainerPorts(trimmed)) {
            if (!entry.exposedPorts.includes(port)) entry.exposedPorts.push(port)
          }
        }
      }
    }
  }

  let primaryService: string | undefined
  if (services.includes("main")) {
    primaryService = "main"
  } else if (services.includes("client")) {
    primaryService = "client"
  } else {
    primaryService =
      services.find((s) => meta[s]?.hasWorkingDir) ??
      services.find((s) => meta[s]?.hasBuild) ??
      services[0]
  }

  const vncCandidates = services.filter((s) => meta[s]?.exposedPorts.includes(5900))
  const vncHost = vncCandidates.find((s) => s !== primaryService) ?? vncCandidates[0]
  const vncEndpoint = vncHost ? { host: vncHost, port: 5900 } : undefined

  const finalizedMeta: Record<string, ParsedDockerComposeServiceMeta> = {}
  for (const svc of services) {
    const m = meta[svc]!
    finalizedMeta[svc] = {
      hasBuild: m.hasBuild,
      hasImage: m.hasImage,
      hasWorkingDir: m.hasWorkingDir,
      hasCommand: m.hasCommand,
      hasHealthcheck: m.hasHealthcheck,
      ...(m.exposedPorts.length > 0 ? { exposedPorts: m.exposedPorts } : {})
    }
  }

  return {
    services,
    primaryService,
    serviceMeta: finalizedMeta,
    ...(vncEndpoint ? { vncEndpoint } : {})
  }
}

/**
 * Detects whether a docker-compose stack exposes VNC port `5900` (from either parsed
 * `docker-compose.yaml` `ports:`/`expose:` declarations or live `docker compose ps` status),
 * preferring a non-primary sibling service (e.g. `legacy-workstation`) when available.
 */
export const detectComposeVncEndpoint = (
  yamlText: string,
  runtimeServices?: ReadonlyArray<TBenchComposeServiceStatus>,
  primaryService?: string
): ParsedDockerComposeVncEndpoint | undefined => {
  if (runtimeServices && runtimeServices.length > 0) {
    const runtimeMatches = runtimeServices.filter(
      (svc) => typeof svc.ports === "string" && /(?:^|[^\d])5900(?:\/tcp)?(?:$|[^\d])/.test(svc.ports)
    )
    const preferredRuntime =
      runtimeMatches.find((s) => s.service !== primaryService) ?? runtimeMatches[0]
    if (preferredRuntime) {
      return { host: preferredRuntime.service, port: 5900 }
    }
  }
  const parsed = parseDockerComposeServices(yamlText)
  if (!parsed.vncEndpoint) return undefined
  if (primaryService && parsed.vncEndpoint.host === primaryService) {
    const sibling = parsed.services.find(
      (s) => s !== primaryService && parsed.serviceMeta[s]?.exposedPorts?.includes(5900)
    )
    if (sibling) return { host: sibling, port: 5900 }
  }
  return parsed.vncEndpoint
}

/**
 * Parses Harbor `task.toml` root `artifacts = [...]` entries, supporting both plain string
 * paths (`"/app/src/"`) and inline service-scoped tables (`{ source = "/audit/decisions.json", service = "warranty-portal" }`).
 */
export const parseHarborTaskArtifacts = (
  tomlText: string
): {
  readonly plainPaths: ReadonlyArray<string>
  readonly specs: ReadonlyArray<TBenchArtifactSpec>
} => {
  const lines = tomlText.split(/\r?\n/)
  let inRoot = true
  let arrayBody: string | null = null

  for (let i = 0; i < lines.length; i += 1) {
    const clean = lines[i]!.replace(/#.*$/, "").trim()
    if (clean.length === 0) continue
    if (clean.startsWith("[")) {
      inRoot = false
      continue
    }
    if (!inRoot) continue
    const match = clean.match(/^artifacts\s*=\s*(\[.*)$/)
    if (!match) continue
    let valText = match[1]!.trim()
    if (!valText.endsWith("]")) {
      const parts = [valText]
      while (i + 1 < lines.length) {
        i += 1
        const nextClean = lines[i]!.replace(/#.*$/, "").trim()
        parts.push(nextClean)
        if (nextClean.endsWith("]")) break
      }
      valText = parts.join(" ")
    }
    if (valText.startsWith("[") && valText.endsWith("]")) {
      arrayBody = valText.slice(1, -1).trim()
    }
    break
  }

  if (!arrayBody) {
    return { plainPaths: [], specs: [] }
  }

  const plainPaths: Array<string> = []
  const specs: Array<TBenchArtifactSpec> = []
  const tokenRe = /\{([^}]*)\}|"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(arrayBody)) !== null) {
    if (m[1] !== undefined) {
      const tableText = m[1]
      const kv: Record<string, string> = {}
      const kvRe = /([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')/g
      let km: RegExpExecArray | null
      while ((km = kvRe.exec(tableText)) !== null) {
        const k = km[1]?.trim()
        const v = (km[2] ?? km[3] ?? "").trim()
        if (k && v) kv[k] = v
      }
      if (kv["source"]) {
        specs.push({
          source: kv["source"],
          ...(kv["service"] ? { service: kv["service"] } : {}),
          ...(kv["target"] ? { target: kv["target"] } : {})
        })
      }
    } else {
      const strVal = (m[2] ?? m[3] ?? "").trim()
      if (strVal.length > 0) {
        plainPaths.push(strVal)
        specs.push({ source: strVal })
      }
    }
  }

  return { plainPaths, specs }
}

/**
 * Parses repeated `[[verifier.collect]]` sections from Harbor `task.toml`.
 */
export const parseHarborVerifierCollect = (
  tomlText: string
): ReadonlyArray<TBenchVerifierCollectSpec> => {
  const lines = tomlText.split(/\r?\n/)
  const out: Array<TBenchVerifierCollectSpec> = []
  let active: { service?: string; command?: string; timeoutSec?: number } | null = null

  const flush = (): void => {
    if (active && active.service && active.command) {
      out.push({
        service: active.service,
        command: active.command,
        ...(active.timeoutSec !== undefined ? { timeoutSec: active.timeoutSec } : {})
      })
    }
    active = null
  }

  for (const rawLine of lines) {
    const hashIdx = (() => {
      let inDouble = false
      let inSingle = false
      for (let c = 0; c < rawLine.length; c += 1) {
        const ch = rawLine[c]!
        if (ch === '"' && !inSingle && rawLine[c - 1] !== "\\") inDouble = !inDouble
        else if (ch === "'" && !inDouble) inSingle = !inSingle
        else if (ch === "#" && !inDouble && !inSingle) return c
      }
      return -1
    })()
    const clean = (hashIdx >= 0 ? rawLine.slice(0, hashIdx) : rawLine).trim()
    if (clean.length === 0) continue

    if (clean.startsWith("[[") && clean.endsWith("]]")) {
      flush()
      const sec = clean.slice(2, -2).trim()
      if (sec === "verifier.collect") {
        active = {}
      }
      continue
    }
    if (clean.startsWith("[") && clean.endsWith("]")) {
      flush()
      continue
    }
    if (!active) continue
    const eqIdx = clean.indexOf("=")
    if (eqIdx <= 0) continue
    const key = clean.slice(0, eqIdx).trim()
    const valText = clean.slice(eqIdx + 1).trim()
    if (key === "service") {
      active.service = unquoteTomlString(valText)
    } else if (key === "command") {
      active.command = unquoteTomlString(valText)
    } else if (key === "timeout_sec" && /^-?\d+(?:\.\d+)?$/.test(valText)) {
      const n = Number(valText)
      if (Number.isFinite(n) && n > 0) active.timeoutSec = n
    }
  }
  flush()
  return out
}

export const resolveTBenchSuiteRootsEffect = (
  opts?: TBenchCatalogOptions
): Effect.Effect<ReadonlyArray<TBenchSuiteRoot>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const env = opts?.env ?? process.env
    const candidates: Array<TBenchSuiteRoot> = []
    const seen = new Set<string>()

    const pushCandidate = (
      suite: TBenchSuiteId,
      suiteLabel: string,
      rawDir: string | undefined
    ): Effect.Effect<void, never> =>
      Effect.gen(function*() {
        if (!rawDir || rawDir.trim().length === 0) return
        const resolved = pathSvc.resolve(rawDir.trim())
        if (seen.has(resolved)) return
        const stOpt = yield* fileSys.stat(resolved).pipe(Effect.option)
        if (Option.isSome(stOpt) && stOpt.value.type === "Directory") {
          seen.add(resolved)
          candidates.push({ suite, suiteLabel, dir: resolved })
        }
      })

    for (const extra of opts?.extraRoots ?? []) {
      yield* pushCandidate(extra.suite, extra.suiteLabel, extra.dir)
    }

    const explicitRoot = env["TBENCH_DIR"]?.trim()
    if (explicitRoot && explicitRoot.length > 0) {
      const resolvedRoot = pathSvc.resolve(explicitRoot)
      const tasksSub = pathSvc.join(resolvedRoot, "tasks")
      const legacySub = pathSvc.join(resolvedRoot, "legacy")
      const hadStandardSubdirs =
        (yield* fsExists(fileSys, tasksSub)) || (yield* fsExists(fileSys, legacySub))
      if (hadStandardSubdirs) {
        yield* pushCandidate("tb4", "TB 4.1", tasksSub)
        yield* pushCandidate("tb2", "TB 2.0", legacySub)
      } else {
        yield* pushCandidate("custom", "TB Custom", resolvedRoot)
      }
    }

    yield* pushCandidate("tb4", "TB 4.1", env["TB41_TASKS_DIR"])
    yield* pushCandidate("tb4", "TB 4.1", env["TB_TASKS_DIR"])
    yield* pushCandidate("tb2", "TB 2.0", env["TB2_TASKS_DIR"])

    const managedRepoDir = resolveManagedTBenchRepoDir(opts)
    yield* pushCandidate("tb4", "TB 4.1", pathSvc.join(managedRepoDir, "tasks"))
    yield* pushCandidate("tb2", "TB 2.0", pathSvc.join(managedRepoDir, "legacy"))
    yield* pushCandidate(
      "custom",
      "Local TB",
      pathSvc.join(resolveOpenAgentsHomeDir(opts), "tbench", "tasks")
    )

    return candidates
  })

export const resolveTBenchSuiteRoots = (
  opts?: TBenchCatalogOptions
): ReadonlyArray<TBenchSuiteRoot> =>
  Effect.runSync(resolveTBenchSuiteRootsEffect(opts).pipe(Effect.provide(SyncCompatPersistenceLayer)))

export const loadTBenchTaskFromDirectoryEffect = (
  taskDir: string,
  suite: TBenchSuiteId = "custom",
  suiteLabel = "Custom TB",
  splitsManifest?: TBenchSplitsManifest | null
): Effect.Effect<TBenchTaskDescriptor | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const resolvedDir = pathSvc.resolve(taskDir)
    const taskTomlPath = pathSvc.join(resolvedDir, "task.toml")
    const instructionPath = pathSvc.join(resolvedDir, "instruction.md")
    const rawTomlOpt = yield* fileSys.readFileString(taskTomlPath).pipe(Effect.option)
    if (Option.isNone(rawTomlOpt)) return null
    const rawInstructionOpt = yield* fileSys.readFileString(instructionPath).pipe(Effect.option)
    if (Option.isNone(rawInstructionOpt)) return null

    const parsed = parseHarborTaskToml(rawTomlOpt.value)
    const rootSec = parsed["root"] ?? {}
    const taskSec = parsed["task"] ?? {}
    const metaSec = parsed["metadata"] ?? {}
    const envSec = parsed["environment"] ?? {}
    const agentSec = parsed["agent"] ?? {}
    const verSec = parsed["verifier"] ?? {}

    const slug = pathSvc.basename(resolvedDir)
    const str = (v: unknown, fallback = ""): string =>
      typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback
    const num = (v: unknown, fallback: number): number =>
      typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback
    const arr = (v: unknown): ReadonlyArray<string> =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []

    const name = str(taskSec["name"], `terminal-bench/${slug}`)
    const version = str(taskSec["version"], str(rootSec["schema_version"], "1.0"))
    const description = str(taskSec["description"], "")
    const category = str(metaSec["category"], "general")
    const subcategory = str(metaSec["subcategory"], "")
    const difficulty = str(metaSec["difficulty"], suite === "tb4" ? "tb4.1" : "medium")
    const tags = arr(metaSec["tags"]).length > 0 ? arr(metaSec["tags"]) : arr(taskSec["keywords"])
    const parsedArtifacts = parseHarborTaskArtifacts(rawTomlOpt.value)
    const artifacts =
      parsedArtifacts.plainPaths.length > 0
        ? parsedArtifacts.plainPaths
        : parsedArtifacts.specs.length > 0
          ? []
          : arr(rootSec["artifacts"])
    const serviceArtifacts =
      parsedArtifacts.specs.some((s) => Boolean(s.service || s.target))
        ? parsedArtifacts.specs
        : undefined
    const verEnvSec = parsed["verifier.env"] ?? {}
    const verifierEnvEntries = Object.entries(verEnvSec)
      .filter((entry): entry is [string, string | number | boolean] => !Array.isArray(entry[1]))
      .map(([k, v]) => [k, String(v)] as const)
    const verifierEnv =
      verifierEnvEntries.length > 0 ? Object.fromEntries(verifierEnvEntries) : undefined
    const verifierCollectParsed = parseHarborVerifierCollect(rawTomlOpt.value)
    const verifierCollect = verifierCollectParsed.length > 0 ? verifierCollectParsed : undefined
    const dockerImageRaw = str(envSec["docker_image"], "")
    const envDir = pathSvc.join(resolvedDir, "environment")
    const hasEnvironmentDockerfile = yield* fsExists(
      fileSys,
      pathSvc.join(envDir, "Dockerfile")
    )
    const composeYamlPath = pathSvc.join(envDir, "docker-compose.yaml")
    const composeYmlPath = pathSvc.join(envDir, "docker-compose.yml")
    const composeFilePath = (yield* fsExists(fileSys, composeYamlPath))
      ? composeYamlPath
      : (yield* fsExists(fileSys, composeYmlPath))
        ? composeYmlPath
        : undefined
    let composeServices: ReadonlyArray<string> | undefined
    let primaryService: string | undefined
    if (composeFilePath) {
      const composeTextOpt = yield* fileSys.readFileString(composeFilePath).pipe(Effect.option)
      if (Option.isSome(composeTextOpt)) {
        const parsedCompose = parseDockerComposeServices(composeTextOpt.value)
        if (parsedCompose.services.length > 0) {
          composeServices = parsedCompose.services
          primaryService = parsedCompose.primaryService
        }
      }
    }
    const hasSeparateVerifierDockerfile = yield* fsExists(
      fileSys,
      pathSvc.join(resolvedDir, "tests", "Dockerfile")
    )
    const hasVerifyScript = yield* fsExists(fileSys, pathSvc.join(resolvedDir, "tests", "test.sh"))
    const verifierEnvironmentMode =
      str(verSec["environment_mode"], "same").toLowerCase() === "separate" &&
      hasSeparateVerifierDockerfile
        ? ("separate" as const)
        : ("same" as const)

    const instruction = stripTBenchCanaryComments(rawInstructionOpt.value)
    if (instruction.length === 0) return null

    const rawGpus = envSec["gpus"]
    const gpus =
      typeof rawGpus === "number" && Number.isFinite(rawGpus) && rawGpus > 0
        ? Math.min(8, Math.round(rawGpus))
        : 0
    const gpuTypes = arr(envSec["gpu_types"])
    const resolvedManifest = splitsManifest !== undefined ? splitsManifest : loadTBenchSplitsManifest()
    const ch247Split = classifyTBenchTaskSplit(slug, suite, resolvedManifest)

    return {
      id: `${suite}/${slug}`,
      slug,
      suite,
      suiteLabel,
      taskDir: resolvedDir,
      name,
      version,
      description,
      category,
      subcategory,
      difficulty,
      tags,
      artifacts,
      ...(serviceArtifacts ? { serviceArtifacts } : {}),
      ...(verifierEnv ? { verifierEnv } : {}),
      ...(verifierCollect ? { verifierCollect } : {}),
      dockerImage: dockerImageRaw.length > 0 ? dockerImageRaw : null,
      hasEnvironmentDockerfile,
      ...(composeFilePath ? { composeFilePath } : {}),
      ...(composeServices ? { composeServices } : {}),
      ...(primaryService ? { primaryService } : {}),
      verifierEnvironmentMode,
      hasSeparateVerifierDockerfile,
      hasVerifyScript,
      cpus: Math.max(1, Math.min(16, Math.round(num(envSec["cpus"], 2)))),
      gpus,
      gpuTypes,
      memoryMb: Math.max(512, Math.min(32_768, Math.round(num(envSec["memory_mb"], 4096)))),
      buildTimeoutSec: Math.max(60, Math.round(num(envSec["build_timeout_sec"], 600))),
      agentTimeoutSec: Math.max(60, Math.round(num(agentSec["timeout_sec"], 900))),
      verifierTimeoutSec: Math.max(60, Math.round(num(verSec["timeout_sec"], 600))),
      ...(ch247Split !== "unassigned" ? { ch247Split } : {}),
      instruction
    }
  })

export const loadTBenchTaskFromDirectory = (
  taskDir: string,
  suite: TBenchSuiteId = "custom",
  suiteLabel = "Custom TB"
): TBenchTaskDescriptor | null =>
  Effect.runSync(
    loadTBenchTaskFromDirectoryEffect(taskDir, suite, suiteLabel).pipe(
      Effect.provide(SyncCompatPersistenceLayer)
    )
  )

export const discoverTBenchCatalogEffect = (
  opts?: TBenchCatalogOptions
): Effect.Effect<ReadonlyArray<TBenchTaskDescriptor>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const roots = yield* resolveTBenchSuiteRootsEffect(opts)
    const splitsManifest = loadTBenchSplitsManifest(opts)
    const tasks: Array<TBenchTaskDescriptor> = []
    const seenDirs = new Set<string>()

    for (const root of roots) {
      const namesOpt = yield* fileSys.readDirectory(root.dir).pipe(Effect.option)
      if (Option.isNone(namesOpt)) continue
      const names = [...namesOpt.value].sort((a, b) => a.localeCompare(b))
      for (const name of names) {
        if (name.startsWith(".")) continue
        const taskDir = pathSvc.join(root.dir, name)
        if (seenDirs.has(taskDir)) continue
        const stOpt = yield* fileSys.stat(taskDir).pipe(Effect.option)
        if (Option.isNone(stOpt) || stOpt.value.type !== "Directory") continue
        const loaded = yield* loadTBenchTaskFromDirectoryEffect(
          taskDir,
          root.suite,
          root.suiteLabel,
          splitsManifest
        )
        if (loaded) {
          seenDirs.add(taskDir)
          tasks.push(loaded)
        }
      }
    }
    return tasks
  })

export const discoverTBenchCatalog = (
  opts?: TBenchCatalogOptions
): ReadonlyArray<TBenchTaskDescriptor> =>
  Effect.runSync(discoverTBenchCatalogEffect(opts).pipe(Effect.provide(SyncCompatPersistenceLayer)))

export const filterTBenchTasks = (
  catalog: ReadonlyArray<TBenchTaskDescriptor>,
  options: {
    readonly suite?: "auto" | "tb4" | "tb2" | undefined
    readonly filter?: string | undefined
    readonly includeSealedHoldouts?: boolean | undefined
  }
): ReadonlyArray<TBenchTaskDescriptor> => {
  const suiteFilter = options.suite ?? "auto"
  const rawFilter = (options.filter ?? "").trim().toLowerCase()
  const tokens = rawFilter.split(/\s+/).filter(Boolean)

  return catalog.filter((t) => {
    if (options.includeSealedHoldouts === false && isSealedTBenchSplit(t.ch247Split)) {
      return false
    }
    if (suiteFilter !== "auto" && t.suite !== suiteFilter) {
      return false
    }
    if (tokens.length === 0) return true
    const haystack = [
      t.id,
      t.slug,
      t.name,
      t.suite,
      t.suiteLabel,
      t.category,
      t.subcategory,
      t.difficulty,
      t.description,
      ...t.tags
    ]
      .join(" ")
      .toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  })
}

export const resolveTBenchTaskEffect = (
  input: ResolveTBenchTaskInput
): Effect.Effect<
  {
    readonly task: TBenchTaskDescriptor | null
    readonly candidates: ReadonlyArray<TBenchTaskDescriptor>
    readonly error?: string | undefined
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const rawQuery = input.query.trim()

    if (!input.random && (rawQuery.includes(pathSvc.sep) || rawQuery.startsWith("."))) {
      const directCandidate = pathSvc.resolve(rawQuery)
      const directLoaded = yield* loadTBenchTaskFromDirectoryEffect(
        directCandidate,
        "custom",
        "Custom TB"
      )
      if (directLoaded) {
        return { task: directLoaded, candidates: [directLoaded] }
      }
    }

    const catalog = yield* discoverTBenchCatalogEffect(input.catalogOptions)
    if (catalog.length === 0) {
      return {
        task: null,
        candidates: [],
        error:
          "No Terminal-Bench tasks found in `~/.openagents/tbench/`. Run `/tbench sync` (or check internet connectivity for initial Harbor catalog download) or place custom tasks in `~/.openagents/tbench/tasks`."
      }
    }

    if (input.random) {
      const matching = filterTBenchTasks(catalog, {
        suite: input.suite,
        filter: rawQuery,
        includeSealedHoldouts: input.includeSealedHoldouts === true
      })
      if (matching.length === 0) {
        return {
          task: null,
          candidates: [],
          error: `No Terminal-Bench tasks matched filter "${rawQuery || input.suite || "all"}".`
        }
      }
      const idx = Math.floor(Math.random() * matching.length)
      return { task: matching[idx]!, candidates: matching }
    }

    let effectiveSuite = input.suite ?? "auto"
    let cleanSlug = rawQuery.replace(/^terminal-bench\//i, "").trim()
    if (/^(?:tb4|tasks)\//i.test(cleanSlug)) {
      effectiveSuite = "tb4"
      cleanSlug = cleanSlug.replace(/^(?:tb4|tasks)\//i, "")
    } else if (/^(?:tb2|legacy)\//i.test(cleanSlug)) {
      effectiveSuite = "tb2"
      cleanSlug = cleanSlug.replace(/^(?:tb2|legacy)\//i, "")
    }
    const lowerSlug = cleanSlug.toLowerCase()

    const scoped =
      effectiveSuite === "auto" ? catalog : catalog.filter((t) => t.suite === effectiveSuite)

    const exact = scoped.find(
      (t) =>
        t.slug.toLowerCase() === lowerSlug ||
        t.id.toLowerCase() === rawQuery.toLowerCase() ||
        t.name.toLowerCase() === rawQuery.toLowerCase()
    )
    if (exact) return { task: exact, candidates: [exact] }

    const prefixMatches = scoped.filter((t) => t.slug.toLowerCase().startsWith(lowerSlug))
    if (prefixMatches.length === 1) return { task: prefixMatches[0]!, candidates: prefixMatches }

    const substringMatches = filterTBenchTasks(catalog, {
      suite: effectiveSuite,
      filter: cleanSlug
    })
    if (substringMatches.length >= 1) {
      return { task: substringMatches[0]!, candidates: substringMatches }
    }

    return {
      task: null,
      candidates: [],
      error: `Unknown Terminal-Bench task "${rawQuery}". Run \`/tbench list\` or \`/tbench list ${cleanSlug}\` to browse ${catalog.length} available tasks.`
    }
  })

export const resolveTBenchTask = (
  input: ResolveTBenchTaskInput
): {
  readonly task: TBenchTaskDescriptor | null
  readonly candidates: ReadonlyArray<TBenchTaskDescriptor>
  readonly error?: string | undefined
} => Effect.runSync(resolveTBenchTaskEffect(input).pipe(Effect.provide(SyncCompatPersistenceLayer)))

export interface TBenchCatalogSyncResult {
  readonly ok: boolean
  readonly action: "already_present" | "cloned" | "updated" | "disabled"
  readonly repoDir: string
  readonly tasks: ReadonlyArray<TBenchTaskDescriptor>
  readonly error?: string | undefined
}

const inFlightSyncByDir = new Map<string, Promise<TBenchCatalogSyncResult>>()

const runGitSubprocess = (options: {
  readonly gitBin: string
  readonly args: ReadonlyArray<string>
  readonly env: NodeJS.ProcessEnv
  readonly timeoutMs: number
  readonly onLine?: ((line: string) => void) | undefined
}): Promise<{ readonly exitCode: number; readonly timedOut: boolean; readonly output: string }> =>
  new Promise((resolve) => {
    let output = ""
    let lineBuf = ""
    let timedOut = false
    let settled = false

    const flush = (chunk: string) => {
      output = (output + chunk).slice(-16_000)
      if (!options.onLine) return
      lineBuf += chunk
      const parts = lineBuf.split(/\r?\n|\r/)
      lineBuf = parts.pop() ?? ""
      for (const p of parts) {
        const clean = p.trim()
        if (clean.length > 0) options.onLine(clean)
      }
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.gitBin, [...options.args], {
        env: { ...options.env, GIT_TERMINAL_PROMPT: "0" },
        stdio: ["ignore", "pipe", "pipe"]
      })
    } catch (err) {
      resolve({
        exitCode: 127,
        timedOut: false,
        output: err instanceof Error ? err.message : String(err)
      })
      return
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill("SIGTERM")
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }, 1_500).unref()
    }, options.timeoutMs)
    timer.unref?.()

    child.stdout?.on("data", (b: Buffer) => flush(b.toString("utf8")))
    child.stderr?.on("data", (b: Buffer) => flush(b.toString("utf8")))

    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (lineBuf.trim().length > 0) options.onLine?.(lineBuf.trim())
      resolve({ exitCode: code, timedOut, output: output.trim() })
    }
    child.on("error", (err) => {
      flush(`\n${err.message}`)
      finish(127)
    })
    child.on("close", (code) => finish(typeof code === "number" ? code : timedOut ? 124 : 1))
  })

export const ensureTBenchCatalogSyncedEffect = (options?: {
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly forceUpdate?: boolean | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
}): Effect.Effect<TBenchCatalogSyncResult, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const catalogOpts = options?.catalogOptions
    const env = catalogOpts?.env ?? process.env
    const repoDir = resolveManagedTBenchRepoDir(catalogOpts)

    if (!options?.forceUpdate) {
      const existing = yield* discoverTBenchCatalogEffect(catalogOpts)
      if (existing.length > 0) {
        return {
          ok: true,
          action: "already_present" as const,
          repoDir,
          tasks: existing
        }
      }
      if (env["TBENCH_NO_AUTO_SYNC"] === "1") {
        return {
          ok: false,
          action: "disabled" as const,
          repoDir,
          tasks: [],
          error: "TBENCH_NO_AUTO_SYNC=1 disabled automatic Terminal-Bench catalog sync."
        }
      }
    }

    const gitBin = resolveExecutableOnSystem("git", env)
    if (!gitBin) {
      const existing = yield* discoverTBenchCatalogEffect(catalogOpts)
      return {
        ok: existing.length > 0,
        action: "disabled" as const,
        repoDir,
        tasks: existing,
        error:
          "git CLI not found on PATH; cannot sync Terminal-Bench catalog into ~/.openagents/tbench."
      }
    }

    const repoUrl = env["TBENCH_REPO_URL"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REPO_URL
    const repoRef = env["TBENCH_REPO_REF"]?.trim() || DEFAULT_TBENCH_UPSTREAM_REF
    const parentDir = pathSvc.dirname(repoDir)
    yield* fileSys.makeDirectory(parentDir, { recursive: true }).pipe(Effect.ignore)

    const stepId = "tbench-catalog-sync"
    const hasGitCheckout = yield* fsExists(fileSys, pathSvc.join(repoDir, ".git"))

    if (hasGitCheckout && options?.forceUpdate) {
      const label = `[tbench sync] Update Terminal-Bench catalog (${repoRef})`
      options?.progress?.onStatus?.("Updating Terminal-Bench catalog…", repoDir)
      options?.progress?.onStepStart?.(stepId, label)
      const fetchRes = yield* Effect.promise(() =>
        runGitSubprocess({
          gitBin,
          args: ["-C", repoDir, "fetch", "--depth", "1", "origin", repoRef],
          env,
          timeoutMs: 120_000,
          onLine: (line) => options?.progress?.onStepOutput?.(stepId, line)
        })
      )
      if (fetchRes.exitCode === 0) {
        const resetRes = yield* Effect.promise(() =>
          runGitSubprocess({
            gitBin,
            args: ["-C", repoDir, "reset", "--hard", "FETCH_HEAD"],
            env,
            timeoutMs: 30_000
          })
        )
        const updatedTasks = yield* discoverTBenchCatalogEffect(catalogOpts)
        options?.progress?.onStepFinish?.(stepId, {
          commandLabel: label,
          exitCode: resetRes.exitCode,
          output: `Updated ${repoDir} (${updatedTasks.length} tasks)\n${resetRes.output}`
        })
        if (resetRes.exitCode === 0) {
          return {
            ok: true,
            action: "updated" as const,
            repoDir,
            tasks: updatedTasks
          }
        }
      }
    }

    const stageDir = `${repoDir}.tmp-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
    const cloneLabel = `[tbench sync] Download Terminal-Bench 4.1 + 2.0 catalog into ~/.openagents/tbench`
    options?.progress?.onStatus?.(
      "Downloading Terminal-Bench tasks…",
      `${repoUrl} -> ~/.openagents/tbench/terminal-bench`
    )
    options?.progress?.onStepStart?.(stepId, cloneLabel)

    const cloneRes = yield* Effect.promise(() =>
      runGitSubprocess({
        gitBin,
        args: [
          "clone",
          "--depth",
          "1",
          "--branch",
          repoRef,
          "--single-branch",
          "--progress",
          repoUrl,
          stageDir
        ],
        env,
        timeoutMs: 180_000,
        onLine: (line) => {
          options?.progress?.onStepOutput?.(stepId, line)
          options?.progress?.onStatus?.("Downloading Terminal-Bench tasks…", line.slice(0, 100))
        }
      })
    )

    if (cloneRes.exitCode !== 0) {
      yield* fileSys.remove(stageDir, { recursive: true, force: true }).pipe(Effect.ignore)
      options?.progress?.onStepFinish?.(stepId, {
        commandLabel: cloneLabel,
        exitCode: cloneRes.exitCode || 1,
        timedOut: cloneRes.timedOut,
        output: cloneRes.output
      })
      const fallback = yield* discoverTBenchCatalogEffect(catalogOpts)
      return {
        ok: fallback.length > 0,
        action: "cloned" as const,
        repoDir,
        tasks: fallback,
        error: `Failed to clone ${repoUrl} (exit ${cloneRes.exitCode}): ${cloneRes.output.slice(-600)}`
      }
    }

    const swapRes = yield* Effect.gen(function*() {
      if (yield* fsExists(fileSys, repoDir)) {
        const backupDir = `${repoDir}.bak-${Date.now()}`
        yield* fileSys.rename(repoDir, backupDir)
        const moveStage = yield* fileSys.rename(stageDir, repoDir).pipe(Effect.option)
        if (Option.isNone(moveStage)) {
          yield* fileSys.rename(backupDir, repoDir).pipe(Effect.ignore)
          return yield* Effect.fail(
            new TBenchCatalogError({ message: `Failed to activate staged catalog at ${repoDir}` })
          )
        }
        yield* fileSys.remove(backupDir, { recursive: true, force: true }).pipe(Effect.ignore)
      } else {
        yield* fileSys.rename(stageDir, repoDir)
      }
      return undefined
    }).pipe(
      Effect.match({
        onFailure: (err) => ({ ok: false as const, message: err.message }),
        onSuccess: () => ({ ok: true as const })
      })
    )

    if (!swapRes.ok) {
      yield* fileSys.remove(stageDir, { recursive: true, force: true }).pipe(Effect.ignore)
      options?.progress?.onStepFinish?.(stepId, {
        commandLabel: cloneLabel,
        exitCode: 1,
        output: swapRes.message
      })
      return {
        ok: false,
        action: "cloned" as const,
        repoDir,
        tasks: yield* discoverTBenchCatalogEffect(catalogOpts),
        error: swapRes.message
      }
    }

    const syncedTasks = yield* discoverTBenchCatalogEffect(catalogOpts)
    options?.progress?.onStepFinish?.(stepId, {
      commandLabel: cloneLabel,
      exitCode: 0,
      output: `Synced ${syncedTasks.length} Terminal-Bench tasks into ${repoDir}`
    })
    return {
      ok: syncedTasks.length > 0,
      action: "cloned" as const,
      repoDir,
      tasks: syncedTasks
    }
  })

/**
 * Ensures the Terminal-Bench task catalog (`TB 4.1` + `TB 2.0`) is present under
 * `~/.openagents/tbench/terminal-bench` by performing an atomic shallow clone from
 * `https://github.com/harbor-framework/terminal-bench.git` (or updating when `forceUpdate` is set).
 */
export const ensureTBenchCatalogSynced = async (options?: {
  readonly catalogOptions?: TBenchCatalogOptions | undefined
  readonly forceUpdate?: boolean | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
}): Promise<TBenchCatalogSyncResult> => {
  const repoDir = resolveManagedTBenchRepoDir(options?.catalogOptions)
  const active = inFlightSyncByDir.get(repoDir)
  if (active) return active

  const promise = Effect.runPromise(
    ensureTBenchCatalogSyncedEffect(options).pipe(Effect.provide(NodePersistenceLayer))
  )

  inFlightSyncByDir.set(repoDir, promise)
  try {
    return await promise
  } finally {
    inFlightSyncByDir.delete(repoDir)
  }
}
