// Firm reason: 6 (Approved packages/agent TypeScript module — zero-dependency Harbor task.toml, docker-compose & canary comment parsers).
import type {
  TBenchArtifactSpec,
  TBenchComposeServiceStatus,
  TBenchVerifierCollectSpec
} from "./tbenchTypes.ts"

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
  const result: Record<
    string,
    Record<string, string | number | boolean | ReadonlyArray<string>>
  > = {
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

export const detectComposeVncEndpoint = (
  yamlText: string,
  runtimeServices?: ReadonlyArray<TBenchComposeServiceStatus>,
  primaryService?: string
): ParsedDockerComposeVncEndpoint | undefined => {
  if (runtimeServices && runtimeServices.length > 0) {
    const runtimeMatches = runtimeServices.filter(
      (svc) =>
        typeof svc.ports === "string" && /(?:^|[^\d])5900(?:\/tcp)?(?:$|[^\d])/.test(svc.ports)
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
      const kvRe =
        /([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)')/g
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
