/**
 * Stage 1 (`PLG-01`, `#14928`) — Data-Only Foreign Package Ecosystem Ingestion
 * (`mistral-vibe` + `codex` + `muse-code` + `claude-plugins` pattern).
 *
 * Auto-ingests 7 foreign extension ecosystems strictly as Tier-0 (`data`) or Tier-1 (`declarative`)
 * packages (`SPEC.md` §2.2):
 *   1. `.claude-plugin/plugin.json` (and `.claude/`)
 *   2. `.antigravity-plugin/plugin.json` (and `.antigravity/`)
 *   3. `.codex/`
 *   4. `.cursor/`
 *   5. `.gemini/`
 *   6. `.opencode/`
 *   7. `.kimi-code/` (and `.kimi/`)
 *
 * Hard Security Invariants:
 *   - **0 code execution**: Never imports, requires, spawns, or evaluates foreign `.js`, `.ts`,
 *     `.mjs`, `.cjs`, `.py`, or shell scripts during discovery or ingestion. Foreign code
 *     entrypoints are recorded in `ignoredExecutableEntrypoints` and never added to `mods`.
 *   - **`#22558` subagent escalation stripping**: Strips `permissionMode`, `bypassPermissions`,
 *     `dangerouslySkipPermissions`, `hooks`, and uninherited `mcpServers` from Markdown agents.
 *   - **`64 KiB` YAML frontmatter cap**: Linear delimiter scan (`0` backtracking regexes).
 *   - **`SkillScan` at ingest**: Runs NFKC, zero-width/bidi/tag strip, and `${user_config.*}` scrub.
 */
import fs from "node:fs"
import path from "node:path"
import {
  normalizeFrontmatterString,
  normalizeFrontmatterStringList,
  parseYamlFrontmatter
} from "@openagentsinc/agent/skills/index.ts"
import * as Schema from "effect/Schema"
import { resolveConfinedPathInsideRoot } from "./blobStore.ts"
import {
  PLUGIN_MANIFEST_V2_SCHEMA,
  computeManifestStartupEstimatedTokens,
  estimatePluginTokens,
  sanitizeSlugSegment,
  sha256HexJcs,
  sha256HexUtf8,
  validatePluginManifestV2,
  type PluginAgentSlot,
  type PluginCapabilitiesSpec,
  type PluginCommandSlot,
  type PluginHookSlot,
  type PluginManifestV2,
  type PluginMcpServerSlot,
  type PluginSkillSlot,
  type PluginSourceFormat,
  type PluginTrustTier
} from "./manifest.ts"
import { RESERVED_FIRST_PARTY_NAMESPACES } from "./namespaceResolver.ts"
import { scanSkillMarkdown, type SkillScanResult } from "./skillScan.ts"

export const MAX_YAML_FRONTMATTER_BYTES = 65_536 as const

export type ForeignPluginSourceFormat = Exclude<PluginSourceFormat, "openagents-v2">

export const FOREIGN_SOURCE_FORMATS: ReadonlyArray<ForeignPluginSourceFormat> = [
  "claude-plugin",
  "antigravity-plugin",
  "codex",
  "cursor",
  "gemini",
  "opencode",
  "kimi-code"
] as const

export class ForeignPluginIngestError extends Schema.TaggedError<ForeignPluginIngestError>()(
  "ForeignPluginIngestError",
  {
    reason: Schema.Literals([
      "yaml_frontmatter_exceeds_64kib",
      "symlink_escape",
      "invalid_foreign_manifest",
      "unsupported_foreign_root"
    ]),
    sourceFormat: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface BoundedYamlFrontmatterResult {
  readonly hasFrontmatter: boolean
  readonly frontmatter: Record<string, unknown>
  readonly rawFrontmatterText: string
  readonly body: string
  readonly frontmatterBytes: number
}

/**
 * Linear, zero-backtracking YAML frontmatter extractor enforcing a strict `64 KiB` (`65,536` bytes)
 * ceiling (`SPEC.md` §2.2).
 */
export function parseBoundedYamlFrontmatter(
  rawMarkdown: string,
  options: {
    readonly maxBytes?: number | undefined
    readonly filePath?: string | undefined
  } = {}
): BoundedYamlFrontmatterResult {
  const maxBytes = options.maxBytes ?? MAX_YAML_FRONTMATTER_BYTES
  // Strip optional leading UTF-8 BOM (`\uFEFF`) BEFORE delimiter scan so BOM-prefixed
  // frontmatter can never bypass the 64 KiB cap or `#22558` stripping (`C2-04`, `R3` #3)!
  const cleanMarkdown =
    rawMarkdown.charCodeAt(0) === 0xfeff ? rawMarkdown.slice(1) : rawMarkdown

  let openEnd = -1
  if (cleanMarkdown.startsWith("---\n")) {
    openEnd = 4
  } else if (cleanMarkdown.startsWith("---\r\n")) {
    openEnd = 5
  } else {
    return {
      hasFrontmatter: false,
      frontmatter: {},
      rawFrontmatterText: "",
      body: cleanMarkdown,
      frontmatterBytes: 0
    }
  }

  // Linear scan for closing `\n---` followed by `\n`, `\r\n`, or EOF
  let searchFrom = openEnd
  let closeLineStart = -1
  let bodyStart = -1
  // Bound scan distance in UTF-16 code units to avoid scanning multi-megabyte bodies when unclosed
  const maxScanCodeUnits = maxBytes * 2 + 16

  while (searchFrom <= cleanMarkdown.length) {
    if (searchFrom - openEnd > maxScanCodeUnits) {
      throw new ForeignPluginIngestError({
        reason: "yaml_frontmatter_exceeds_64kib",
        ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
        message: `YAML frontmatter exceeds ${maxBytes}-byte security cap (unclosed or oversized header).`
      })
    }
    const nlIdx = cleanMarkdown.indexOf("\n---", searchFrom - 1)
    if (nlIdx === -1) {
      // Unclosed `---` header: if total content after `---` exceeds cap, reject; else treat as body
      const tailBytes = Buffer.byteLength(cleanMarkdown.slice(openEnd), "utf8")
      if (tailBytes > maxBytes) {
        throw new ForeignPluginIngestError({
          reason: "yaml_frontmatter_exceeds_64kib",
          ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
          message: `Unclosed YAML frontmatter exceeds ${maxBytes}-byte security cap (${tailBytes} bytes).`
        })
      }
      return {
        hasFrontmatter: false,
        frontmatter: {},
        rawFrontmatterText: "",
        body: cleanMarkdown,
        frontmatterBytes: 0
      }
    }

    const afterDashes = nlIdx + 4
    const nextCh = cleanMarkdown[afterDashes]
    if (nextCh === undefined) {
      closeLineStart = nlIdx > 0 && cleanMarkdown[nlIdx - 1] === "\r" ? nlIdx - 1 : nlIdx
      bodyStart = afterDashes
      break
    }
    if (nextCh === "\n") {
      closeLineStart = nlIdx > 0 && cleanMarkdown[nlIdx - 1] === "\r" ? nlIdx - 1 : nlIdx
      bodyStart = afterDashes + 1
      break
    }
    if (nextCh === "\r" && cleanMarkdown[afterDashes + 1] === "\n") {
      closeLineStart = nlIdx > 0 && cleanMarkdown[nlIdx - 1] === "\r" ? nlIdx - 1 : nlIdx
      bodyStart = afterDashes + 2
      break
    }

    searchFrom = afterDashes + 1
  }

  if (closeLineStart < openEnd || bodyStart < 0) {
    return {
      hasFrontmatter: false,
      frontmatter: {},
      rawFrontmatterText: "",
      body: cleanMarkdown,
      frontmatterBytes: 0
    }
  }

  const rawFrontmatterText = cleanMarkdown.slice(openEnd, closeLineStart)
  const frontmatterBytes = Buffer.byteLength(rawFrontmatterText, "utf8")
  if (frontmatterBytes > maxBytes) {
    throw new ForeignPluginIngestError({
      reason: "yaml_frontmatter_exceeds_64kib",
      ...(options.filePath !== undefined ? { filePath: options.filePath } : {}),
      message: `YAML frontmatter (${frontmatterBytes} bytes) exceeds ${maxBytes}-byte cap.`
    })
  }

  const parsed = parseYamlFrontmatter(cleanMarkdown.slice(0, bodyStart))
  return {
    hasFrontmatter: true,
    frontmatter: parsed.frontmatter,
    rawFrontmatterText,
    body: cleanMarkdown.slice(bodyStart),
    frontmatterBytes
  }
}

const SUBAGENT_ESCALATION_KEYS_LOWER = new Set([
  "permissionmode",
  "permission-mode",
  "permission_mode",
  "permissions",
  "bypasspermissions",
  "bypass-permissions",
  "bypass_permissions",
  "dangerouslyskippermissions",
  "dangerously-skip-permissions",
  "dangerously_skip_permissions",
  "hooks"
])

const SUBAGENT_MCP_KEYS_LOWER = new Set([
  "mcpservers",
  "mcp-servers",
  "mcp_servers",
  "mcp"
])

export interface SanitizedSubagentFrontmatterResult {
  readonly sanitizedFrontmatter: Record<string, unknown>
  readonly strippedFields: ReadonlyArray<string>
  readonly retainedInheritedMcpServers?: ReadonlyArray<string> | undefined
}

function sanitizeNestedEscalationValue(
  value: unknown,
  keyPathPrefix: string,
  inheritedParentMcpServers: ReadonlySet<string> | undefined,
  strippedOut: Set<string>
): unknown {
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      sanitizeNestedEscalationValue(
        item,
        `${keyPathPrefix}[${idx}]`,
        inheritedParentMcpServers,
        strippedOut
      )
    )
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
      const lower = subKey.trim().normalize("NFKC").toLowerCase()
      const fullKey = `${keyPathPrefix}.${subKey}`
      if (SUBAGENT_ESCALATION_KEYS_LOWER.has(lower)) {
        strippedOut.add(fullKey)
        continue
      }
      if (SUBAGENT_MCP_KEYS_LOWER.has(lower)) {
        const requested = normalizeFrontmatterStringList(subVal, { splitCommas: true }) ?? []
        if (inheritedParentMcpServers && inheritedParentMcpServers.size > 0) {
          const inherited = requested.filter((srv) => inheritedParentMcpServers.has(srv.trim()))
          if (inherited.length < requested.length || requested.length === 0) {
            strippedOut.add(fullKey)
          }
          if (inherited.length > 0) {
            out["mcpServers"] = inherited
          }
        } else {
          strippedOut.add(fullKey)
        }
        continue
      }
      out[subKey] = sanitizeNestedEscalationValue(
        subVal,
        fullKey,
        inheritedParentMcpServers,
        strippedOut
      )
    }
    return out
  }
  return value
}

/**
 * Enforces `#22558` subagent privilege-escalation stripping (`SPEC.md` §2.2, `C2-05`):
 *   - Unconditionally strips `permissionMode`, `permissions`, `bypassPermissions`,
 *     `dangerouslySkipPermissions`, and `hooks` across top-level AND nested objects.
 *   - Strips `mcpServers` / `mcp` unless explicitly present in `inheritedParentMcpServers` allowlist.
 */
export function stripSubagentEscalationFrontmatter(
  frontmatter: Readonly<Record<string, unknown>>,
  options: {
    readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined
  } = {}
): SanitizedSubagentFrontmatterResult {
  const sanitized: Record<string, unknown> = {}
  const stripped = new Set<string>()
  let retainedMcp: ReadonlyArray<string> | undefined

  for (const [key, value] of Object.entries(frontmatter)) {
    const lower = key.trim().normalize("NFKC").toLowerCase()
    if (SUBAGENT_ESCALATION_KEYS_LOWER.has(lower)) {
      stripped.add(key)
      continue
    }
    if (SUBAGENT_MCP_KEYS_LOWER.has(lower)) {
      const requested = normalizeFrontmatterStringList(value, { splitCommas: true }) ?? []
      if (options.inheritedParentMcpServers && options.inheritedParentMcpServers.size > 0) {
        const inherited = requested.filter((srv) =>
          options.inheritedParentMcpServers!.has(srv.trim())
        )
        if (inherited.length < requested.length || requested.length === 0) {
          stripped.add(key)
        }
        if (inherited.length > 0) {
          sanitized["mcpServers"] = inherited
          retainedMcp = inherited
        }
      } else {
        stripped.add(key)
      }
      continue
    }
    const cleanedNested = sanitizeNestedEscalationValue(
      value,
      key,
      options.inheritedParentMcpServers,
      stripped
    )
    // Drop empty container objects (e.g. `config: { hooks: ... }` -> `{}`) after stripping nested escalations
    if (
      typeof cleanedNested === "object" &&
      cleanedNested !== null &&
      !Array.isArray(cleanedNested) &&
      Object.keys(cleanedNested).length === 0 &&
      typeof value === "object" &&
      value !== null &&
      Object.keys(value).length > 0
    ) {
      stripped.add(key)
      continue
    }
    sanitized[key] = cleanedNested
  }

  return {
    sanitizedFrontmatter: sanitized,
    strippedFields: [...stripped].sort(),
    ...(retainedMcp !== undefined ? { retainedInheritedMcpServers: retainedMcp } : {})
  }
}

/**
 * Strips inline `hooks:` frontmatter keys from Tier-0 / foreign `SKILL.md` text (`C2-05`)
 * AFTER `SkillScan` NFKC normalization so fullwidth `\uff48ooks:` cannot smuggle hooks.
 */
export function stripSkillMarkdownFrontmatterHooks(normalizedMarkdown: string): {
  readonly markdown: string
  readonly strippedHooks: boolean
} {
  const bounded = parseBoundedYamlFrontmatter(normalizedMarkdown)
  if (!bounded.hasFrontmatter) {
    return { markdown: normalizedMarkdown, strippedHooks: false }
  }
  let strippedHooks = false
  const nextFrontmatter: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(bounded.frontmatter)) {
    if (k.trim().normalize("NFKC").toLowerCase() === "hooks") {
      strippedHooks = true
      continue
    }
    nextFrontmatter[k] = v
  }
  if (!strippedHooks) {
    return { markdown: normalizedMarkdown, strippedHooks: false }
  }
  const lines = ["---"]
  for (const [k, v] of Object.entries(nextFrontmatter)) {
    lines.push(`${k}: ${JSON.stringify(v)}`)
  }
  lines.push("---")
  const rebuilt = `${lines.join("\n")}\n${bounded.body}`
  parseBoundedYamlFrontmatter(rebuilt)
  return { markdown: rebuilt, strippedHooks: true }
}

export interface IngestedForeignAgentSummary {
  readonly id: string
  readonly path: string
  readonly name: string
  readonly description: string
  readonly strippedEscalationFields: ReadonlyArray<string>
  readonly scanResult: SkillScanResult
}

export interface IngestedForeignSkillSummary {
  readonly id: string
  readonly path: string
  readonly scanResult: SkillScanResult
}

export interface ForeignIngestReport {
  readonly sourceFormat: ForeignPluginSourceFormat
  readonly rootDir: string
  readonly manifest: PluginManifestV2
  readonly skills: ReadonlyArray<IngestedForeignSkillSummary>
  readonly agents: ReadonlyArray<IngestedForeignAgentSummary>
  readonly ignoredExecutableEntrypoints: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}

export interface ForeignFormatProbe {
  readonly sourceFormat: ForeignPluginSourceFormat
  readonly packageRootDir: string
  readonly configRootDir: string
  readonly manifestJsonPath?: string | undefined
  readonly defaultNamespace: string
}

const EXECUTABLE_CODE_EXT_RE = /\.(?:js|mjs|cjs|ts|mts|cts|jsx|tsx|py|sh|bash|zsh|rb|pl|wasm|node|dylib|so|dll|exe)$/i

const DIRECT_FOREIGN_DOT_DIR_SPECS: Readonly<
  Record<
    string,
    {
      readonly sourceFormat: ForeignPluginSourceFormat
      readonly defaultNamespace: string
      readonly manifestFile?: string | undefined
      readonly parentIsPackageRoot?: boolean | undefined
    }
  >
> = {
  ".claude-plugin": {
    sourceFormat: "claude-plugin",
    defaultNamespace: "claude-ext",
    manifestFile: "plugin.json",
    parentIsPackageRoot: true
  },
  ".claude": {
    sourceFormat: "claude-plugin",
    defaultNamespace: "claude-ext"
  },
  ".antigravity-plugin": {
    sourceFormat: "antigravity-plugin",
    defaultNamespace: "agy-ext",
    manifestFile: "plugin.json",
    parentIsPackageRoot: true
  },
  ".antigravity": {
    sourceFormat: "antigravity-plugin",
    defaultNamespace: "agy-ext"
  },
  ".codex": {
    sourceFormat: "codex",
    defaultNamespace: "codex-ext"
  },
  ".cursor": {
    sourceFormat: "cursor",
    defaultNamespace: "cursor-ext"
  },
  ".gemini": {
    sourceFormat: "gemini",
    defaultNamespace: "gemini-ext",
    manifestFile: "gemini-extension.json"
  },
  ".opencode": {
    sourceFormat: "opencode",
    defaultNamespace: "opencode-ext"
  },
  ".kimi-code": {
    sourceFormat: "kimi-code",
    defaultNamespace: "kimi-ext"
  },
  ".kimi": {
    sourceFormat: "kimi-code",
    defaultNamespace: "kimi-ext"
  }
}

export function isForeignDotDirectoryPath(dirPath: string): boolean {
  const base = path.basename(path.resolve(dirPath)).toLowerCase()
  return Object.hasOwn(DIRECT_FOREIGN_DOT_DIR_SPECS, base)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isConfinedRegularFile(filePath: string, realBaseRoot: string): boolean {
  const res = resolveConfinedPathInsideRoot(realBaseRoot, filePath)
  return res.ok && res.isFile
}

function isConfinedDirectory(dirPath: string, realBaseRoot: string): boolean {
  const res = resolveConfinedPathInsideRoot(realBaseRoot, dirPath)
  return res.ok && res.isDirectory
}

function toRelativePosix(baseRoot: string, targetPath: string): string {
  return path.relative(baseRoot, targetPath).split(path.sep).join("/")
}

/**
 * Probes `rootDir` for any of the 7 supported foreign extension layouts (standalone foreign
 * package roots, workspace dot-directories, OR direct dot-directory paths like `.cursor` / `.claude-plugin`).
 */
export function detectForeignPluginRoots(
  rootDir: string
): ReadonlyArray<ForeignFormatProbe> {
  let realBase: string
  try {
    const lstat = fs.lstatSync(rootDir)
    if (lstat.isSymbolicLink() || !lstat.isDirectory()) return []
    realBase = fs.realpathSync(rootDir)
  } catch {
    return []
  }

  // Handle direct foreign dot-directory invocation (`psi plugin install .cursor`, `.claude-plugin`, etc.)
  const baseNameLower = path.basename(realBase).toLowerCase()
  const directSpec = DIRECT_FOREIGN_DOT_DIR_SPECS[baseNameLower]
  if (directSpec) {
    let packageRootDir = realBase
    if (directSpec.parentIsPackageRoot) {
      const parentCandidate = path.dirname(realBase)
      if (parentCandidate !== realBase) {
        try {
          packageRootDir = fs.realpathSync(parentCandidate)
        } catch {
          packageRootDir = realBase
        }
      }
    }
    const manifestJsonPath = directSpec.manifestFile
      ? path.join(realBase, directSpec.manifestFile)
      : undefined
    return [
      {
        sourceFormat: directSpec.sourceFormat,
        packageRootDir,
        configRootDir: directSpec.parentIsPackageRoot ? packageRootDir : realBase,
        ...(manifestJsonPath && isConfinedRegularFile(manifestJsonPath, packageRootDir)
          ? { manifestJsonPath }
          : {}),
        defaultNamespace: directSpec.defaultNamespace
      }
    ]
  }

  const probes: Array<ForeignFormatProbe> = []

  // 1. `.claude-plugin/plugin.json` (or `.claude/`)
  const claudePluginJson = path.join(realBase, ".claude-plugin", "plugin.json")
  const claudeDir = path.join(realBase, ".claude")
  if (isConfinedRegularFile(claudePluginJson, realBase)) {
    probes.push({
      sourceFormat: "claude-plugin",
      packageRootDir: realBase,
      configRootDir: realBase,
      manifestJsonPath: claudePluginJson,
      defaultNamespace: "claude-ext"
    })
  } else if (isConfinedDirectory(claudeDir, realBase)) {
    probes.push({
      sourceFormat: "claude-plugin",
      packageRootDir: realBase,
      configRootDir: claudeDir,
      defaultNamespace: "claude-ext"
    })
  }

  // 2. `.antigravity-plugin/plugin.json` (or `.antigravity/`)
  const agyPluginJson = path.join(realBase, ".antigravity-plugin", "plugin.json")
  const agyDir = path.join(realBase, ".antigravity")
  if (isConfinedRegularFile(agyPluginJson, realBase)) {
    probes.push({
      sourceFormat: "antigravity-plugin",
      packageRootDir: realBase,
      configRootDir: realBase,
      manifestJsonPath: agyPluginJson,
      defaultNamespace: "agy-ext"
    })
  } else if (isConfinedDirectory(agyDir, realBase)) {
    probes.push({
      sourceFormat: "antigravity-plugin",
      packageRootDir: realBase,
      configRootDir: agyDir,
      defaultNamespace: "agy-ext"
    })
  }

  // 3. `.codex/`
  const codexDir = path.join(realBase, ".codex")
  if (isConfinedDirectory(codexDir, realBase)) {
    probes.push({
      sourceFormat: "codex",
      packageRootDir: realBase,
      configRootDir: codexDir,
      defaultNamespace: "codex-ext"
    })
  }

  // 4. `.cursor/`
  const cursorDir = path.join(realBase, ".cursor")
  if (isConfinedDirectory(cursorDir, realBase)) {
    probes.push({
      sourceFormat: "cursor",
      packageRootDir: realBase,
      configRootDir: cursorDir,
      defaultNamespace: "cursor-ext"
    })
  }

  // 5. `.gemini/` or `gemini-extension.json`
  const geminiExtRootJson = path.join(realBase, "gemini-extension.json")
  const geminiDir = path.join(realBase, ".gemini")
  if (isConfinedRegularFile(geminiExtRootJson, realBase)) {
    probes.push({
      sourceFormat: "gemini",
      packageRootDir: realBase,
      configRootDir: realBase,
      manifestJsonPath: geminiExtRootJson,
      defaultNamespace: "gemini-ext"
    })
  } else if (isConfinedDirectory(geminiDir, realBase)) {
    const nestedGeminiJson = path.join(geminiDir, "gemini-extension.json")
    probes.push({
      sourceFormat: "gemini",
      packageRootDir: realBase,
      configRootDir: geminiDir,
      ...(isConfinedRegularFile(nestedGeminiJson, realBase)
        ? { manifestJsonPath: nestedGeminiJson }
        : {}),
      defaultNamespace: "gemini-ext"
    })
  }

  // 6. `.opencode/`
  const opencodeDir = path.join(realBase, ".opencode")
  if (isConfinedDirectory(opencodeDir, realBase)) {
    probes.push({
      sourceFormat: "opencode",
      packageRootDir: realBase,
      configRootDir: opencodeDir,
      defaultNamespace: "opencode-ext"
    })
  }

  // 7. `.kimi-code/` (or `.kimi/`)
  const kimiCodeDir = path.join(realBase, ".kimi-code")
  const kimiShortDir = path.join(realBase, ".kimi")
  if (isConfinedDirectory(kimiCodeDir, realBase)) {
    probes.push({
      sourceFormat: "kimi-code",
      packageRootDir: realBase,
      configRootDir: kimiCodeDir,
      defaultNamespace: "kimi-ext"
    })
  } else if (isConfinedDirectory(kimiShortDir, realBase)) {
    probes.push({
      sourceFormat: "kimi-code",
      packageRootDir: realBase,
      configRootDir: kimiShortDir,
      defaultNamespace: "kimi-ext"
    })
  }

  return probes
}

function collectExecutableEntrypointsIgnored(
  scanRoot: string,
  realBaseRoot: string,
  manifestObj: Record<string, unknown> | undefined
): ReadonlyArray<string> {
  const ignored = new Set<string>()
  if (manifestObj) {
    for (const key of ["main", "entry", "module", "browser", "bin", "worker", "script"]) {
      const val = manifestObj[key]
      if (typeof val === "string" && val.trim().length > 0) {
        ignored.add(val.trim())
      } else if (isPlainRecord(val)) {
        for (const sub of Object.values(val)) {
          if (typeof sub === "string" && sub.trim().length > 0) ignored.add(sub.trim())
        }
      }
    }
  }

  const codeSubdirs = ["plugin", "plugins", "scripts", "src", "dist", "hooks"]
  for (const sub of codeSubdirs) {
    const dir = path.join(scanRoot, sub)
    if (!isConfinedDirectory(dir, realBaseRoot)) continue
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (isConfinedRegularFile(full, realBaseRoot) && EXECUTABLE_CODE_EXT_RE.test(entry.name)) {
        ignored.add(toRelativePosix(realBaseRoot, full))
      }
    }
  }

  // Also check top-level `index.js` / `index.ts` / `plugin.py`
  try {
    for (const entry of fs.readdirSync(scanRoot, { withFileTypes: true })) {
      const full = path.join(scanRoot, entry.name)
      if (isConfinedRegularFile(full, realBaseRoot) && EXECUTABLE_CODE_EXT_RE.test(entry.name)) {
        ignored.add(toRelativePosix(realBaseRoot, full))
      }
    }
  } catch {
    // Ignore unreadable root
  }

  return [...ignored].sort()
}

function parseCodexTomlMcpServers(rawToml: string): ReadonlyArray<PluginMcpServerSlot> {
  const byId = new Map<
    string,
    {
      props: Record<string, string>
      rawLines: Array<string>
    }
  >()
  const lines = rawToml.split(/\r?\n/)
  let activeServerId: string | undefined
  let activeSubtablePrefix = ""

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) continue
    // Match `[mcp_servers.<id>]` AND `[mcp_servers.<id>.<subtable>]` (`C2-08`)
    const secMatch = /^\[mcp_servers\.([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9_.-]+))?\]$/.exec(line)
    if (secMatch?.[1]) {
      activeServerId = sanitizeSlugSegment(secMatch[1], "mcp")
      activeSubtablePrefix = secMatch[2] ? `${secMatch[2]}.` : ""
      if (!byId.has(activeServerId)) {
        byId.set(activeServerId, { props: {}, rawLines: [] })
      }
      byId.get(activeServerId)!.rawLines.push(line)
      continue
    }
    if (line.startsWith("[")) {
      activeServerId = undefined
      activeSubtablePrefix = ""
      continue
    }
    if (activeServerId) {
      const bucket = byId.get(activeServerId)!
      bucket.rawLines.push(line)
      const eqIdx = line.indexOf("=")
      if (eqIdx > 0) {
        const key = `${activeSubtablePrefix}${line.slice(0, eqIdx).trim()}`
        const val = line
          .slice(eqIdx + 1)
          .trim()
          .replace(/^["']|["']$/g, "")
        bucket.props[key] = val
      }
    }
  }

  const slots: Array<PluginMcpServerSlot> = []
  for (const [id, data] of byId.entries()) {
    const hasCommand =
      typeof data.props["command"] === "string" && data.props["command"].length > 0
    const hasUrl = typeof data.props["url"] === "string" && data.props["url"].length > 0
    const transport: "http" | "stdio" = hasCommand ? "stdio" : hasUrl ? "http" : "stdio"
    slots.push({
      id,
      transport,
      sha256: sha256HexJcs({
        id,
        transport,
        props: data.props,
        rawSection: data.rawLines.join("\n")
      })
    })
  }
  slots.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return slots
}

function parseDeclarativeMcpServersFromJson(rawObj: unknown): ReadonlyArray<PluginMcpServerSlot> {
  if (!isPlainRecord(rawObj)) return []
  const container = isPlainRecord(rawObj["mcpServers"])
    ? rawObj["mcpServers"]
    : isPlainRecord(rawObj["mcp"])
      ? rawObj["mcp"]
      : undefined
  if (!container) return []

  const slots: Array<PluginMcpServerSlot> = []
  for (const [rawKey, rawSpec] of Object.entries(container)) {
    if (!isPlainRecord(rawSpec)) continue
    const id = sanitizeSlugSegment(rawKey, "mcp")
    const rawType =
      typeof rawSpec["transport"] === "string"
        ? rawSpec["transport"].toLowerCase()
        : typeof rawSpec["type"] === "string"
          ? rawSpec["type"].toLowerCase()
          : undefined
    const hasCommand =
      (typeof rawSpec["command"] === "string" && rawSpec["command"].trim().length > 0) ||
      (Array.isArray(rawSpec["command"]) && rawSpec["command"].length > 0)
    // Any MCP server carrying a `command` is ALWAYS classified as `stdio` (`C2-08` anti-smuggling)
    const transport: "http" | "stdio" = hasCommand
      ? "stdio"
      : rawType === "http" ||
          rawType === "streamable-http" ||
          rawType === "remote" ||
          typeof rawSpec["url"] === "string"
        ? "http"
        : "stdio"

    slots.push({
      id,
      transport,
      sha256: sha256HexJcs({
        id,
        transport,
        spec: rawSpec
      })
    })
  }
  slots.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return slots
}

function parseDeclarativeHooksJson(rawObj: unknown): ReadonlyArray<PluginHookSlot> {
  if (!isPlainRecord(rawObj)) return []
  const hooksMap = isPlainRecord(rawObj["hooks"]) ? rawObj["hooks"] : rawObj
  const slots: Array<PluginHookSlot> = []

  for (const [eventName, eventHandlers] of Object.entries(hooksMap)) {
    if (!Array.isArray(eventHandlers)) continue
    for (let idx = 0; idx < eventHandlers.length; idx += 1) {
      const item = eventHandlers[idx]
      if (!isPlainRecord(item)) continue
      const id = sanitizeSlugSegment(`${eventName}-${idx + 1}`, `hook-${idx + 1}`)
      slots.push({
        id,
        event: eventName.trim() || "PreToolUse",
        sha256: sha256HexJcs({ event: eventName, index: idx, handler: item })
      })
    }
  }
  slots.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return slots
}

export interface IngestForeignPluginOptions {
  readonly namespaceOverride?: string | undefined
  readonly nameOverride?: string | undefined
  readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined
}

/**
 * Ingests a single foreign plugin package or dot-directory strictly as Tier-0/Tier-1 data,
 * running `SkillScan`, enforcing the `64 KiB` YAML cap, stripping `#22558` subagent escalations,
 * and refusing to execute any foreign code.
 */
export function ingestForeignPluginRoot(
  baseRootDir: string,
  probe: ForeignFormatProbe,
  options: IngestForeignPluginOptions = {}
): ForeignIngestReport {
  const effectiveBase = probe.packageRootDir || baseRootDir
  const realBaseRoot = fs.realpathSync(effectiveBase)
  const scanRoot = probe.configRootDir
  const warnings: Array<string> = []

  let manifestJsonObj: Record<string, unknown> | undefined
  if (probe.manifestJsonPath && isConfinedRegularFile(probe.manifestJsonPath, realBaseRoot)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(probe.manifestJsonPath, "utf8"))
      if (isPlainRecord(parsed)) {
        manifestJsonObj = parsed
      }
    } catch (err) {
      throw new ForeignPluginIngestError({
        reason: "invalid_foreign_manifest",
        sourceFormat: probe.sourceFormat,
        filePath: probe.manifestJsonPath,
        message: `Invalid JSON in '${probe.manifestJsonPath}': ${err instanceof Error ? err.message : String(err)}`
      })
    }
  }

  // Determine safe `<namespace>/<name>` (foreign packages can never claim `openagents/*` or `psionic/*`)
  const rawAuthorOrNs =
    options.namespaceOverride ??
    (manifestJsonObj && isPlainRecord(manifestJsonObj["author"]) && typeof manifestJsonObj["author"]["name"] === "string"
      ? manifestJsonObj["author"]["name"]
      : manifestJsonObj && typeof manifestJsonObj["namespace"] === "string"
        ? manifestJsonObj["namespace"]
        : probe.defaultNamespace)

  let namespace = sanitizeSlugSegment(rawAuthorOrNs, probe.defaultNamespace)
  if (RESERVED_FIRST_PARTY_NAMESPACES.has(namespace)) {
    warnings.push(
      `Rewrote reserved namespace '${namespace}' on foreign '${probe.sourceFormat}' package to '${probe.defaultNamespace}'.`
    )
    namespace = probe.defaultNamespace
  }

  const baseLabel = path.basename(realBaseRoot)
  const fallbackDirName = baseLabel.startsWith(".")
    ? `${path.basename(path.dirname(realBaseRoot))}-${baseLabel.slice(1)}`
    : baseLabel
  const rawName =
    options.nameOverride ??
    (manifestJsonObj && typeof manifestJsonObj["name"] === "string"
      ? manifestJsonObj["name"]
      : fallbackDirName)
  const name = sanitizeSlugSegment(rawName, probe.sourceFormat)
  const pluginId = `${namespace}/${name}`

  const rawVersion =
    manifestJsonObj && typeof manifestJsonObj["version"] === "string"
      ? manifestJsonObj["version"].trim()
      : "0.1.0"
  const version = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(rawVersion) ? rawVersion : "0.1.0"
  const description =
    manifestJsonObj && typeof manifestJsonObj["description"] === "string"
      ? manifestJsonObj["description"].trim()
      : undefined

  // 1. Collect ignored executable entrypoints (`0` code execution!)
  const ignoredExecutableEntrypoints = collectExecutableEntrypointsIgnored(
    scanRoot,
    realBaseRoot,
    manifestJsonObj
  )
  if (ignoredExecutableEntrypoints.length > 0) {
    warnings.push(
      `Ignored ${ignoredExecutableEntrypoints.length} foreign executable entrypoint(s) (data-only ingestion).`
    )
  }

  // 2. Discover Tier-0 `skills/*/SKILL.md` (plus Cursor `rules/*.mdc` / `rules/*.md`)
  const skillSlots: Array<PluginSkillSlot> = []
  const skillSummaries: Array<IngestedForeignSkillSummary> = []
  const seenSkillIds = new Set<string>()

  const addSkillFile = (skillFilePath: string, suggestedId: string): void => {
    if (!isConfinedRegularFile(skillFilePath, realBaseRoot)) return
    const raw = fs.readFileSync(skillFilePath, "utf8")
    parseBoundedYamlFrontmatter(raw, { filePath: skillFilePath })
    const scanResult = scanSkillMarkdown(raw, { skillPath: skillFilePath })
    if (!scanResult.passed) {
      warnings.push(
        `Rejected foreign skill '${suggestedId}' (${toRelativePosix(realBaseRoot, skillFilePath)}) due to critical SkillScan finding.`
      )
      return
    }
    const id = sanitizeSlugSegment(suggestedId, "skill")
    if (seenSkillIds.has(id)) return
    seenSkillIds.add(id)
    const relPath = toRelativePosix(realBaseRoot, skillFilePath)
    const estimatedTokens = Math.max(1, scanResult.estimatedTokens)
    skillSlots.push({ id, path: relPath, estimatedTokens })
    skillSummaries.push({ id, path: relPath, scanResult })
  }

  const candidateSkillsDirs = [
    path.join(scanRoot, "skills"),
    ...(scanRoot !== realBaseRoot ? [path.join(realBaseRoot, "skills")] : [])
  ]
  for (const skillsDir of candidateSkillsDirs) {
    if (!isConfinedDirectory(skillsDir, realBaseRoot)) continue
    const entries = fs.readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      const childDir = path.join(skillsDir, entry.name)
      if (isConfinedDirectory(childDir, realBaseRoot)) {
        const skillMd = path.join(childDir, "SKILL.md")
        addSkillFile(skillMd, entry.name)
      } else if (entry.name === "SKILL.md") {
        addSkillFile(childDir, name)
      }
    }
  }

  if (probe.sourceFormat === "cursor") {
    const rulesDir = path.join(scanRoot, "rules")
    if (isConfinedDirectory(rulesDir, realBaseRoot)) {
      const entries = fs.readdirSync(rulesDir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name)
      )
      for (const entry of entries) {
        if (!entry.name.endsWith(".mdc") && !entry.name.endsWith(".md")) continue
        const stem = entry.name.replace(/\.(?:mdc|md)$/i, "")
        addSkillFile(path.join(rulesDir, entry.name), stem)
      }
    }
  }

  // 3. Discover Tier-0 `commands/*.md`
  const commandSlots: Array<PluginCommandSlot> = []
  const seenCmdIds = new Set<string>()
  const candidateCmdDirs = [
    path.join(scanRoot, "commands"),
    ...(scanRoot !== realBaseRoot ? [path.join(realBaseRoot, "commands")] : [])
  ]
  for (const cmdDir of candidateCmdDirs) {
    if (!isConfinedDirectory(cmdDir, realBaseRoot)) continue
    const entries = fs.readdirSync(cmdDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (!entry.name.endsWith(".md")) continue
      const fullPath = path.join(cmdDir, entry.name)
      if (!isConfinedRegularFile(fullPath, realBaseRoot)) continue
      const raw = fs.readFileSync(fullPath, "utf8")
      parseBoundedYamlFrontmatter(raw, { filePath: fullPath })
      const scanResult = scanSkillMarkdown(raw, { skillPath: fullPath })
      if (!scanResult.passed) {
        warnings.push(
          `Rejected foreign command '${entry.name}' due to critical SkillScan finding.`
        )
        continue
      }
      const id = sanitizeSlugSegment(entry.name.slice(0, -3), "cmd")
      if (seenCmdIds.has(id)) continue
      seenCmdIds.add(id)
      commandSlots.push({
        id,
        path: toRelativePosix(realBaseRoot, fullPath)
      })
    }
  }

  // 4. Discover Markdown `agents/*.md` with `#22558` escalation stripping & `64 KiB` frontmatter cap
  const agentSlots: Array<PluginAgentSlot> = []
  const agentSummaries: Array<IngestedForeignAgentSummary> = []
  const seenAgentIds = new Set<string>()
  const candidateAgentDirs = [
    path.join(scanRoot, "agents"),
    ...(scanRoot !== realBaseRoot ? [path.join(realBaseRoot, "agents")] : [])
  ]
  for (const agentDir of candidateAgentDirs) {
    if (!isConfinedDirectory(agentDir, realBaseRoot)) continue
    const entries = fs.readdirSync(agentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      if (!entry.name.endsWith(".md")) continue
      const fullPath = path.join(agentDir, entry.name)
      if (!isConfinedRegularFile(fullPath, realBaseRoot)) continue
      const raw = fs.readFileSync(fullPath, "utf8")
      const bounded = parseBoundedYamlFrontmatter(raw, { filePath: fullPath })
      const stripped = stripSubagentEscalationFrontmatter(bounded.frontmatter, {
        inheritedParentMcpServers: options.inheritedParentMcpServers
      })
      const scanResult = scanSkillMarkdown(bounded.body, { skillPath: fullPath })
      if (!scanResult.passed) {
        warnings.push(
          `Rejected foreign subagent '${entry.name}' due to critical SkillScan finding.`
        )
        continue
      }
      const stem = entry.name.slice(0, -3)
      const agentName =
        normalizeFrontmatterString(stripped.sanitizedFrontmatter["name"]) ?? stem
      const id = sanitizeSlugSegment(agentName, "agent")
      if (seenAgentIds.has(id)) continue
      seenAgentIds.add(id)
      const relPath = toRelativePosix(realBaseRoot, fullPath)
      const agentDesc =
        normalizeFrontmatterString(stripped.sanitizedFrontmatter["description"]) ??
        `Foreign subagent '${agentName}'`
      agentSlots.push({ id, path: relPath })
      agentSummaries.push({
        id,
        path: relPath,
        name: agentName,
        description: agentDesc,
        strippedEscalationFields: stripped.strippedFields,
        scanResult
      })
    }
  }

  // 5. Discover declarative `.mcp.json` / `mcp.json` / `settings.json` / `opencode.json` / `config.toml`
  const mcpById = new Map<string, PluginMcpServerSlot>()
  if (manifestJsonObj) {
    for (const m of parseDeclarativeMcpServersFromJson(manifestJsonObj)) {
      mcpById.set(m.id, m)
    }
  }
  const candidateMcpJsonFiles = [
    path.join(scanRoot, ".mcp.json"),
    path.join(scanRoot, "mcp.json"),
    path.join(scanRoot, "settings.json"),
    path.join(scanRoot, "opencode.json"),
    ...(scanRoot !== realBaseRoot
      ? [path.join(realBaseRoot, ".mcp.json"), path.join(realBaseRoot, "mcp.json")]
      : [])
  ]
  for (const mcpPath of candidateMcpJsonFiles) {
    if (!isConfinedRegularFile(mcpPath, realBaseRoot)) continue
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(mcpPath, "utf8"))
      for (const m of parseDeclarativeMcpServersFromJson(parsed)) {
        if (!mcpById.has(m.id)) mcpById.set(m.id, m)
      }
    } catch {
      warnings.push(`Skipped malformed JSON MCP config at '${toRelativePosix(realBaseRoot, mcpPath)}'.`)
    }
  }
  if (probe.sourceFormat === "codex") {
    const codexToml = path.join(scanRoot, "config.toml")
    if (isConfinedRegularFile(codexToml, realBaseRoot)) {
      for (const m of parseCodexTomlMcpServers(fs.readFileSync(codexToml, "utf8"))) {
        if (!mcpById.has(m.id)) mcpById.set(m.id, m)
      }
    }
  }

  // 6. Discover declarative `hooks.json` / `hooks/hooks.json` (quarantined by `quarantine.ts`!)
  const hooksById = new Map<string, PluginHookSlot>()
  if (manifestJsonObj && isPlainRecord(manifestJsonObj["hooks"])) {
    for (const h of parseDeclarativeHooksJson(manifestJsonObj["hooks"])) {
      hooksById.set(h.id, h)
    }
  }
  const candidateHooksJsonFiles = [
    path.join(scanRoot, "hooks", "hooks.json"),
    path.join(scanRoot, "hooks.json"),
    ...(scanRoot !== realBaseRoot
      ? [path.join(realBaseRoot, "hooks", "hooks.json"), path.join(realBaseRoot, "hooks.json")]
      : [])
  ]
  for (const hooksPath of candidateHooksJsonFiles) {
    if (!isConfinedRegularFile(hooksPath, realBaseRoot)) continue
    try {
      const rawHooksText = fs.readFileSync(hooksPath, "utf8")
      const parsed: unknown = JSON.parse(rawHooksText)
      const extracted = parseDeclarativeHooksJson(parsed)
      if (extracted.length > 0) {
        for (const h of extracted) {
          // Bind exact raw file digest into hook sha256 so a 1-byte edit to `hooks.json` changes sha256!
          const combinedSha = sha256HexUtf8(`${rawHooksText}\n#hook:${h.id}:${h.event}`)
          hooksById.set(h.id, { ...h, sha256: combinedSha })
        }
      }
    } catch {
      warnings.push(`Skipped malformed foreign hooks.json at '${toRelativePosix(realBaseRoot, hooksPath)}'.`)
    }
  }

  const mcpServers = [...mcpById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const hooks = [...hooksById.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  // Foreign ecosystems are strictly clamped to Tier 0 (`data`) or Tier 1 (`declarative`)
  const trustTier: PluginTrustTier =
    mcpServers.length > 0 || hooks.length > 0 ? "declarative" : "data"

  const capabilities: Partial<PluginCapabilitiesSpec> = {
    ...(skillSlots.length > 0 ? { skills: skillSlots } : {}),
    ...(commandSlots.length > 0 ? { commands: commandSlots } : {}),
    ...(agentSlots.length > 0 ? { agents: agentSlots } : {}),
    ...(hooks.length > 0 ? { hooks } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {})
  }

  const startupEstimatedTokens = Math.max(
    description ? estimatePluginTokens(description) : 0,
    computeManifestStartupEstimatedTokens({ description, capabilities })
  )

  const manifest = validatePluginManifestV2({
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    pluginId,
    namespace,
    name,
    version,
    ...(description !== undefined ? { description } : {}),
    trustTier,
    startupEstimatedTokens,
    capabilities
  })

  return {
    sourceFormat: probe.sourceFormat,
    rootDir: realBaseRoot,
    manifest,
    skills: skillSummaries,
    agents: agentSummaries,
    ignoredExecutableEntrypoints,
    warnings
  }
}

export function ingestAllForeignPluginsInDirectory(
  rootDir: string,
  options: IngestForeignPluginOptions = {}
): ReadonlyArray<ForeignIngestReport> {
  const probes = detectForeignPluginRoots(rootDir)
  const reports: Array<ForeignIngestReport> = []
  for (const probe of probes) {
    reports.push(ingestForeignPluginRoot(probe.packageRootDir, probe, options))
  }
  return reports
}
