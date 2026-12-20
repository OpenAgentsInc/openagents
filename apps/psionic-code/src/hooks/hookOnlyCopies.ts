/**
 * Stage 2 (`PLG-02`, `#14929`) — Immutable `HookOnlyCopies` Session Snapshot Loader,
 * M1 Quarantine Hook Gate, Wire-Guarded Hook JSON Parser (`mcpWireGuard`), Tier-2
 * Plugin Hook Clamp, and Protected-Path Mutation Refusal (`hook_write_deny`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  DuplicateJsonKeyWireError,
  parseGuardedMcpJson
} from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import {
  extractPluginNamespace,
  isToolScopedToPluginNamespace
} from "@openagentsinc/agent/psionic-engine/PermissionService.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  detectProtectedShellWriteTarget,
  extractAllTargetPolicyFilePaths,
  isHardProtectedHookWritePath
} from "../policy/managedPolicy.ts"
import {
  PSIONIC_PENDING_HOOK_TRUST_PREFIX,
  buildQuarantineCapabilityKey,
  buildQuarantineMarkerFile,
  sha256HexUtf8,
  type QuarantineItem,
  type ResolvedPluginSnapshot
} from "../plugins/manifest.ts"
import {
  filterExecutableCapabilitiesByQuarantine,
  isCapabilityQuarantined,
  listPendingQuarantineMarkerFiles,
  type QuarantineOptions
} from "../plugins/quarantine.ts"
import {
  reconcilePlugins,
  type ReconciledPluginEntry
} from "../plugins/reconciler.ts"
import {
  HookOutputSchema,
  extractSubjectForEvent,
  parseAllHookDefinitionsFromSettingsJson,
  parsePluginHooksJson,
  type AnyHookDefinition,
  type HookConfigSource,
  type HookDecision,
  type HookEventPayload,
  type HookOutput
} from "./schema.ts"

export const HOOK_ONLY_COPIES_DIR_PREFIX = "psionic-hook-copies-" as const
export const HOOK_COPY_FILE_MODE = 0o400 as const
export const HOOK_COPY_SEALED_DIR_MODE = 0o500 as const

export const HOOK_PROTECTED_PATH_SEGMENTS = [
  ".psionic",
  ".openagents",
  ".claude",
  ".agents",
  ".cursor",
  ".git/hooks",
  ".git/config"
] as const

export class HookOnlyCopiesError extends Schema.TaggedError<HookOnlyCopiesError>()(
  "HookOnlyCopiesError",
  {
    code: Schema.Literals([
      "snapshot_tampered",
      "snapshot_disposed",
      "script_escape_blocked",
      "quarantined_hook_blocked"
    ]),
    filePath: Schema.optionalKey(Schema.String),
    pluginId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export class HookProtectedWriteDenyError extends Schema.TaggedError<HookProtectedWriteDenyError>()(
  "HookProtectedWriteDenyError",
  {
    targetPath: Schema.String,
    hookName: Schema.String,
    message: Schema.String
  }
) {}

export interface HookOnlyCopiedManifestRecord {
  readonly originalPath: string
  readonly copiedPath: string
  readonly sha256: string
  readonly mode: number
  readonly source: HookConfigSource
  readonly pluginId?: string | undefined
}

export interface HookOnlyCopiedScriptRecord {
  readonly originalPath: string
  readonly copiedPath: string
  readonly sha256: string
  readonly mode: number
  readonly source: HookConfigSource
  readonly pluginId?: string | undefined
  readonly capabilityId?: string | undefined
}

export interface QuarantinedHookRejection {
  readonly pluginId: string
  readonly capabilityKey: string
  readonly capabilityId: string
  readonly event: string
  readonly sha256: string
  readonly markerFile: string
  readonly reason: string
}

export interface AdmittedPluginHookSource {
  readonly snapshot: ResolvedPluginSnapshot
  readonly blobDir: string | null
  readonly enabled?: boolean | undefined
  readonly integrityOk?: boolean | undefined
}

export interface LoadPersistedHooksOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  /** Whether workspace `.openagents/settings.json` & `.psionic/settings*.json` are trusted (default `true`). */
  readonly trustWorkspaceHooks?: boolean | undefined
}

export interface LoadedPersistedHooks {
  readonly hooks: ReadonlyArray<AnyHookDefinition>
  readonly loadedFiles: ReadonlyArray<string>
}

export interface CreateHookOnlyCopiesOptions extends QuarantineOptions {
  readonly cwd: string
  readonly sessionId?: string | undefined
  readonly baseTmpDir?: string | undefined
  readonly trustWorkspaceHooks?: boolean | undefined
  readonly loadSettingsHooks?: boolean | undefined
  readonly allowManagedHooksOnly?: boolean | undefined
  readonly managedHooks?: ReadonlyArray<AnyHookDefinition> | undefined
  readonly sessionHooks?: ReadonlyArray<AnyHookDefinition> | undefined
  readonly admittedPlugins?: ReadonlyArray<ReconciledPluginEntry | AdmittedPluginHookSource> | undefined
  readonly autoReconcilePlugins?: boolean | undefined
}

const SCRIPT_COPY_BY_HOOK = new WeakMap<AnyHookDefinition, ReadonlyArray<HookOnlyCopiedScriptRecord>>()

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : fallback
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function unlockTreePermissionsForCleanup(targetDir: string): void {
  if (!fs.existsSync(targetDir)) return
  try {
    const stat = fs.lstatSync(targetDir)
    if (stat.isSymbolicLink()) return
    if (stat.isDirectory()) {
      try {
        fs.chmodSync(targetDir, 0o700)
      } catch {
        // Best-effort on non-POSIX filesystems
      }
      for (const child of fs.readdirSync(targetDir)) {
        unlockTreePermissionsForCleanup(path.join(targetDir, child))
      }
    } else {
      try {
        fs.chmodSync(targetDir, 0o600)
      } catch {
        // Best-effort
      }
    }
  } catch {
    // Ignore concurrent removal
  }
}

export function loadPersistedHookDefinitions(
  options: LoadPersistedHooksOptions
): LoadedPersistedHooks {
  const home = options.homeDir ?? os.homedir()
  const trustWorkspace = options.trustWorkspaceHooks !== false
  const sources: Array<{ readonly filePath: string; readonly source: HookConfigSource }> = [
    {
      filePath: path.join(home, ".openagents", "psionic-code", "settings.json"),
      source: "userSettings"
    }
  ]

  if (trustWorkspace) {
    sources.push(
      { filePath: path.join(options.cwd, ".openagents", "settings.json"), source: "projectSettings" },
      { filePath: path.join(options.cwd, ".psionic", "settings.json"), source: "projectSettings" },
      { filePath: path.join(options.cwd, ".psionic", "settings.local.json"), source: "localSettings" }
    )
  }

  const hooks: Array<AnyHookDefinition> = []
  const loadedFiles: Array<string> = []
  for (const entry of sources) {
    try {
      if (!fs.existsSync(entry.filePath)) continue
      const raw = fs.readFileSync(entry.filePath, "utf8")
      parseGuardedMcpJson(raw)
      const parsed = parseAllHookDefinitionsFromSettingsJson(raw, entry.source)
      if (parsed.length > 0) {
        hooks.push(...parsed)
        loadedFiles.push(entry.filePath)
      }
    } catch {
      // Ignore unreadable or wire-invalid settings file
    }
  }
  return { hooks, loadedFiles }
}

interface ShellTokenSpan {
  readonly rawToken: string
  readonly unquoted: string
  readonly start: number
  readonly end: number
}

function tokenizeSimpleShellWords(command: string): ReadonlyArray<ShellTokenSpan> {
  const tokens: Array<ShellTokenSpan> = []
  const len = command.length
  let i = 0
  while (i < len) {
    while (i < len && /\s/.test(command[i]!)) i += 1
    if (i >= len) break
    // Stop at shell control operators for the primary command phrase
    if (command[i] === ";" || command[i] === "|" || command[i] === "&" || command[i] === ">" || command[i] === "<") {
      break
    }
    const start = i
    let unquoted = ""
    while (i < len && !/\s/.test(command[i]!)) {
      const ch = command[i]!
      if (ch === ";" || ch === "|" || ch === "&" || ch === ">" || ch === "<") break
      if (ch === "'") {
        i += 1
        while (i < len && command[i] !== "'") {
          unquoted += command[i]!
          i += 1
        }
        if (i < len) i += 1
      } else if (ch === '"') {
        i += 1
        while (i < len && command[i] !== '"') {
          if (command[i] === "\\" && i + 1 < len) {
            i += 1
          }
          unquoted += command[i]!
          i += 1
        }
        if (i < len) i += 1
      } else if (ch === "\\" && i + 1 < len) {
        i += 1
        unquoted += command[i]!
        i += 1
      } else {
        unquoted += ch
        i += 1
      }
    }
    if (i > start) {
      tokens.push({ rawToken: command.slice(start, i), unquoted, start, end: i })
    }
  }
  return tokens
}

const KNOWN_SCRIPT_INTERPRETERS = new Set([
  "sh",
  "/bin/sh",
  "bash",
  "/bin/bash",
  "zsh",
  "/bin/zsh",
  "node",
  "bun",
  "python",
  "python3",
  "deno",
  "ruby",
  "perl"
])

function resolveInterpreterPrefixForReadOnlyScript(
  scriptBytes: Buffer,
  copiedPath: string
): string {
  const firstLineEnd = scriptBytes.indexOf(0x0a)
  const firstLine = scriptBytes
    .subarray(0, firstLineEnd === -1 ? Math.min(scriptBytes.byteLength, 256) : firstLineEnd)
    .toString("utf8")
    .trim()

  if (firstLine.startsWith("#!")) {
    const shebangBody = firstLine.slice(2).trim()
    const parts = shebangBody.split(/\s+/).filter((p) => p.length > 0)
    if (parts.length > 0) {
      return `${parts.join(" ")} ${shellSingleQuote(copiedPath)}`
    }
  }
  const ext = path.extname(copiedPath).toLowerCase()
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return `node ${shellSingleQuote(copiedPath)}`
  }
  if (ext === ".py") {
    return `python3 ${shellSingleQuote(copiedPath)}`
  }
  return `/bin/sh ${shellSingleQuote(copiedPath)}`
}

function expandHookRootVariables(
  rawCommand: string,
  cwd: string,
  pluginRoot?: string | undefined
): string {
  let out = rawCommand
    .replace(/\$\{PSIONIC_CWD\}|\$PSIONIC_CWD\b/g, cwd)
  if (pluginRoot) {
    out = out.replace(
      /\$\{(?:CLAUDE_PLUGIN_ROOT|PSIONIC_PLUGIN_ROOT|OPENAGENTS_PLUGIN_ROOT)\}|\$(?:CLAUDE_PLUGIN_ROOT|PSIONIC_PLUGIN_ROOT|OPENAGENTS_PLUGIN_ROOT)\b/g,
      pluginRoot
    )
  }
  return out
}

function resolveConfinedScriptCandidate(
  candidateToken: string,
  baseDir: string,
  confineToRoot?: string | undefined
): string | undefined {
  const trimmed = candidateToken.trim()
  if (trimmed.length === 0 || trimmed.startsWith("-")) return undefined
  const looksLikePath =
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /\.(?:sh|bash|zsh|js|mjs|cjs|ts|py|rb|pl)$/i.test(trimmed)
  if (!looksLikePath) return undefined

  const resolved = path.resolve(baseDir, trimmed)
  try {
    if (!fs.existsSync(resolved)) return undefined
    const realTarget = fs.realpathSync(resolved)
    if (!fs.statSync(realTarget).isFile()) return undefined
    if (confineToRoot) {
      const realRoot = fs.realpathSync(confineToRoot)
      if (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`)) {
        throw new HookOnlyCopiesError({
          code: "script_escape_blocked",
          filePath: resolved,
          message: `Plugin hook script '${trimmed}' escapes confined plugin root '${realRoot}'.`
        })
      }
    }
    return realTarget
  } catch (err) {
    if (err instanceof HookOnlyCopiesError) throw err
    return undefined
  }
}

function discoverPendingMarkersInTree(rootDir: string): ReadonlyArray<string> {
  const found: Array<string> = []
  try {
    for (const dirCandidate of [rootDir, path.join(rootDir, "hooks")]) {
      if (!fs.existsSync(dirCandidate) || !fs.statSync(dirCandidate).isDirectory()) continue
      for (const name of fs.readdirSync(dirCandidate)) {
        if (name.startsWith(PSIONIC_PENDING_HOOK_TRUST_PREFIX)) {
          found.push(name)
        }
      }
    }
  } catch {
    // Ignore unreadable dirs
  }
  return found
}

/**
 * Immutable session-start `HookOnlyCopies` snapshot manager (`Factory` `HookOnlyCopies.ts` pattern).
 *
 * Copies all admitted `settings.json` / `hooks.json` manifests and referenced command hook scripts
 * into `$TMPDIR/psionic-hook-copies-<sessionId>/` with `0o400` file permissions and `0o500` sealed
 * directory permissions so mid-session workspace/plugin disk mutations have zero effect on active hooks.
 */
export class HookOnlyCopies {
  readonly sessionId: string
  readonly snapshotDir: string
  readonly hooks: ReadonlyArray<AnyHookDefinition>
  readonly copiedManifests: ReadonlyArray<HookOnlyCopiedManifestRecord>
  readonly copiedScripts: ReadonlyArray<HookOnlyCopiedScriptRecord>
  readonly quarantinedHooks: ReadonlyArray<QuarantinedHookRejection>
  readonly loadedFiles: ReadonlyArray<string>
  private disposed = false

  constructor(options: CreateHookOnlyCopiesOptions) {
    const rawSessionId =
      options.sessionId && options.sessionId.trim().length > 0
        ? sanitizeSegment(options.sessionId, "default")
        : `s_${crypto.randomBytes(6).toString("hex")}`
    this.sessionId = rawSessionId

    const baseTmp = path.resolve(options.baseTmpDir ?? os.tmpdir())
    fs.mkdirSync(baseTmp, { recursive: true, mode: 0o700 })
    const deterministicDir = path.join(baseTmp, `${HOOK_ONLY_COPIES_DIR_PREFIX}${rawSessionId}`)
    const snapshotDir =
      options.baseTmpDir !== undefined && !fs.existsSync(deterministicDir)
        ? deterministicDir
        : fs.mkdtempSync(path.join(baseTmp, `${HOOK_ONLY_COPIES_DIR_PREFIX}${rawSessionId}-`))
    fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 })

    const manifestsDir = path.join(snapshotDir, "manifests")
    const scriptsDir = path.join(snapshotDir, "scripts")
    fs.mkdirSync(manifestsDir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(scriptsDir, { recursive: true, mode: 0o700 })
    this.snapshotDir = snapshotDir

    const copiedManifests: Array<HookOnlyCopiedManifestRecord> = []
    const copiedScripts: Array<HookOnlyCopiedScriptRecord> = []
    const quarantinedHooks: Array<QuarantinedHookRejection> = []
    const loadedFiles: Array<string> = []
    const scriptPathDedup = new Map<string, HookOnlyCopiedScriptRecord>()

    const stageReadOnlyManifest = (
      originalPath: string,
      rawBytes: Buffer,
      source: HookConfigSource,
      pluginId?: string
    ): HookOnlyCopiedManifestRecord => {
      const sha256 = sha256HexUtf8(rawBytes)
      const base = sanitizeSegment(path.basename(originalPath), "hooks.json")
      const copiedPath = path.join(manifestsDir, `${sha256.slice(0, 16)}-${base}`)
      if (!fs.existsSync(copiedPath)) {
        fs.writeFileSync(copiedPath, rawBytes, { mode: HOOK_COPY_FILE_MODE })
        fs.chmodSync(copiedPath, HOOK_COPY_FILE_MODE)
      }
      const rec: HookOnlyCopiedManifestRecord = Object.freeze({
        originalPath,
        copiedPath,
        sha256,
        mode: HOOK_COPY_FILE_MODE,
        source,
        ...(pluginId !== undefined ? { pluginId } : {})
      })
      copiedManifests.push(rec)
      return rec
    }

    const stageReadOnlyScript = (
      realScriptPath: string,
      source: HookConfigSource,
      pluginId?: string,
      capabilityId?: string
    ): { readonly record: HookOnlyCopiedScriptRecord; readonly bytes: Buffer } => {
      const bytes = fs.readFileSync(realScriptPath)
      const existing = scriptPathDedup.get(realScriptPath)
      if (existing) return { record: existing, bytes }
      const sha256 = sha256HexUtf8(bytes)
      const base = sanitizeSegment(path.basename(realScriptPath), "hook.sh")
      const copiedPath = path.join(scriptsDir, `${sha256.slice(0, 16)}-${base}`)
      if (!fs.existsSync(copiedPath)) {
        fs.writeFileSync(copiedPath, bytes, { mode: HOOK_COPY_FILE_MODE })
        fs.chmodSync(copiedPath, HOOK_COPY_FILE_MODE)
      }
      const record: HookOnlyCopiedScriptRecord = Object.freeze({
        originalPath: realScriptPath,
        copiedPath,
        sha256,
        mode: HOOK_COPY_FILE_MODE,
        source,
        ...(pluginId !== undefined ? { pluginId } : {}),
        ...(capabilityId !== undefined ? { capabilityId } : {})
      })
      scriptPathDedup.set(realScriptPath, record)
      copiedScripts.push(record)
      return { record, bytes }
    }

    const pinHookDefinitionToCopies = (
      hook: AnyHookDefinition,
      baseDir: string,
      confineRoot?: string
    ): AnyHookDefinition => {
      const source = hook.source ?? "session"
      if (hook.type !== "command" || !hook.command || hook.command.trim().length === 0) {
        return Object.freeze({ ...hook, source })
      }

      const expandedCmd = expandHookRootVariables(hook.command, options.cwd, confineRoot)
      const tokens = tokenizeSimpleShellWords(expandedCmd)
      let nextCommand = expandedCmd
      const attachedRecords: Array<HookOnlyCopiedScriptRecord> = []

      if (tokens.length > 0) {
        let envIdx = 0
        while (envIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[envIdx]!.unquoted)) {
          envIdx += 1
        }
        const firstWord = tokens[envIdx]
        if (firstWord) {
          const baseCmdName = path.basename(firstWord.unquoted)
          const isEnvLauncher = firstWord.unquoted === "env" || firstWord.unquoted === "/usr/bin/env"
          let interpIdx = envIdx
          if (isEnvLauncher && interpIdx + 1 < tokens.length) {
            interpIdx += 1
          }
          const interpToken = tokens[interpIdx]!
          if (
            KNOWN_SCRIPT_INTERPRETERS.has(interpToken.unquoted) ||
            KNOWN_SCRIPT_INTERPRETERS.has(baseCmdName)
          ) {
            for (let argIdx = interpIdx + 1; argIdx < tokens.length; argIdx += 1) {
              const cand = tokens[argIdx]!
              if (cand.unquoted.startsWith("-")) continue
              const resolvedScript = resolveConfinedScriptCandidate(
                cand.unquoted,
                baseDir,
                confineRoot
              )
              if (resolvedScript) {
                const { record } = stageReadOnlyScript(
                  resolvedScript,
                  source,
                  hook.pluginId,
                  hook.capabilityId
                )
                attachedRecords.push(record)
                nextCommand =
                  expandedCmd.slice(0, cand.start) +
                  shellSingleQuote(record.copiedPath) +
                  expandedCmd.slice(cand.end)
              }
              break
            }
          } else {
            const directScript = resolveConfinedScriptCandidate(
              firstWord.unquoted,
              baseDir,
              confineRoot
            )
            if (directScript) {
              const { record, bytes } = stageReadOnlyScript(
                directScript,
                source,
                hook.pluginId,
                hook.capabilityId
              )
              attachedRecords.push(record)
              const invocationPrefix = resolveInterpreterPrefixForReadOnlyScript(
                bytes,
                record.copiedPath
              )
              nextCommand =
                expandedCmd.slice(0, firstWord.start) +
                invocationPrefix +
                expandedCmd.slice(firstWord.end)
            }
          }
        }
      }

      const frozen = Object.freeze({ ...hook, source, command: nextCommand })
      if (attachedRecords.length > 0) {
        SCRIPT_COPY_BY_HOOK.set(frozen, Object.freeze(attachedRecords))
      }
      return frozen
    }

    const collectedHooks: Array<AnyHookDefinition> = []

    for (const mh of options.managedHooks ?? []) {
      collectedHooks.push(pinHookDefinitionToCopies({ ...mh, source: "policy" }, options.cwd))
    }

    if (options.allowManagedHooksOnly !== true) {
      for (const sh of options.sessionHooks ?? []) {
        collectedHooks.push(
          pinHookDefinitionToCopies({ ...sh, source: sh.source ?? "session" }, options.cwd)
        )
      }

      if (options.loadSettingsHooks !== false) {
        const home = options.homeDir ?? os.homedir()
        const settingsSources: Array<{ readonly filePath: string; readonly source: HookConfigSource }> = [
          {
            filePath: path.join(home, ".openagents", "psionic-code", "settings.json"),
            source: "userSettings"
          }
        ]
        if (options.trustWorkspaceHooks !== false) {
          settingsSources.push(
            { filePath: path.join(options.cwd, ".openagents", "settings.json"), source: "projectSettings" },
            { filePath: path.join(options.cwd, ".psionic", "settings.json"), source: "projectSettings" },
            { filePath: path.join(options.cwd, ".psionic", "settings.local.json"), source: "localSettings" }
          )
        }

        for (const entry of settingsSources) {
          try {
            if (!fs.existsSync(entry.filePath)) continue
            const rawBytes = fs.readFileSync(entry.filePath)
            const manifestRec = stageReadOnlyManifest(entry.filePath, rawBytes, entry.source)
            const immutableJson = fs.readFileSync(manifestRec.copiedPath, "utf8")
            parseGuardedMcpJson(immutableJson)
            const parsed = parseAllHookDefinitionsFromSettingsJson(immutableJson, entry.source)
            if (parsed.length > 0) {
              loadedFiles.push(entry.filePath)
              for (const def of parsed) {
                collectedHooks.push(pinHookDefinitionToCopies(def, options.cwd))
              }
            }
          } catch {
            // Ignore unreadable or wire-invalid settings file
          }
        }
      }

      const pluginSources: ReadonlyArray<ReconciledPluginEntry | AdmittedPluginHookSource> =
        options.admittedPlugins ??
        (options.autoReconcilePlugins === true
          ? reconcilePlugins({
              cwd: options.cwd,
              homeDir: options.homeDir,
              pluginsRootDir: options.pluginsRootDir
            }).entries
          : [])

      for (const pluginEntry of pluginSources) {
        const snap = pluginEntry.snapshot
        const blobDir = pluginEntry.blobDir
        const enabled = pluginEntry.enabled !== false
        const integrityOk = pluginEntry.integrityOk !== false
        if (!enabled) continue

        if (!integrityOk || !blobDir || snap.quarantineState.status === "revoked") {
          for (const hCap of snap.capabilities.hooks) {
            quarantinedHooks.push({
              pluginId: snap.pluginId,
              capabilityKey: buildQuarantineCapabilityKey(snap.pluginId, "hook", hCap.id),
              capabilityId: hCap.id,
              event: hCap.event,
              sha256: hCap.sha256,
              markerFile: buildQuarantineMarkerFile(hCap.sha256),
              reason:
                snap.quarantineState.status === "revoked"
                  ? `Plugin '${snap.pluginId}' is revoked.`
                  : `Plugin '${snap.pluginId}' failed blob integrity verification.`
            })
          }
          continue
        }

        const diskMarkers = new Set<string>([
          ...listPendingQuarantineMarkerFiles(snap.pluginId, {
            pluginsRootDir: options.pluginsRootDir,
            homeDir: options.homeDir
          }),
          ...discoverPendingMarkersInTree(blobDir)
        ])

        const pendingByKey = new Map<string, QuarantineItem>()
        for (const item of snap.quarantineState.pendingItems) {
          if (item.kind === "hook" && item.approvedAtMs === null) {
            pendingByKey.set(item.capabilityKey, item)
          }
        }

        const quarantineFilteredCaps = filterExecutableCapabilitiesByQuarantine(snap)
        const approvedHookCaps = quarantineFilteredCaps.hooks.filter((hCap) => {
          const marker = buildQuarantineMarkerFile(hCap.sha256)
          const capKey = buildQuarantineCapabilityKey(snap.pluginId, "hook", hCap.id)
          if (diskMarkers.has(marker) || isCapabilityQuarantined(snap, "hook", hCap.id)) {
            return false
          }
          return !pendingByKey.has(capKey)
        })

        const approvedIds = new Set(approvedHookCaps.map((h) => h.id))
        for (const hCap of snap.capabilities.hooks) {
          if (!approvedIds.has(hCap.id)) {
            const capKey = buildQuarantineCapabilityKey(snap.pluginId, "hook", hCap.id)
            const pendingItem = pendingByKey.get(capKey)
            quarantinedHooks.push({
              pluginId: snap.pluginId,
              capabilityKey: capKey,
              capabilityId: hCap.id,
              event: hCap.event,
              sha256: hCap.sha256,
              markerFile: pendingItem?.markerFile ?? buildQuarantineMarkerFile(hCap.sha256),
              reason:
                pendingItem?.reason ??
                `Quarantined plugin hook '${capKey}' requires explicit 'psi plugin approve ${capKey}'.`
            })
          }
        }

        if (approvedHookCaps.length === 0) continue

        const hooksJsonCandidates = [
          path.join(blobDir, "hooks", "hooks.json"),
          path.join(blobDir, "hooks.json")
        ]
        let hooksJsonPath: string | undefined
        for (const cand of hooksJsonCandidates) {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            hooksJsonPath = cand
            break
          }
        }
        if (!hooksJsonPath) continue

        const rawManifestBytes = fs.readFileSync(hooksJsonPath)
        const manifestRec = stageReadOnlyManifest(
          hooksJsonPath,
          rawManifestBytes,
          "plugin",
          snap.pluginId
        )
        const immutableManifestText = fs.readFileSync(manifestRec.copiedPath, "utf8")
        try {
          parseGuardedMcpJson(immutableManifestText)
        } catch {
          continue
        }

        const parsedPluginHooks = parsePluginHooksJson(immutableManifestText, snap.pluginId)
        const eventCounters = new Map<string, number>()

        for (const rawDef of parsedPluginHooks) {
          const nextOrdinal = (eventCounters.get(rawDef.event) ?? 0) + 1
          eventCounters.set(rawDef.event, nextOrdinal)
          const autoSlugId = `${rawDef.event.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${nextOrdinal}`
          const explicitId = rawDef.id?.trim() || rawDef.name?.trim()

          const matchedCap = approvedHookCaps.find(
            (cap) =>
              (explicitId !== undefined && cap.id === explicitId) ||
              cap.id === autoSlugId ||
              (cap.event === rawDef.event &&
                !snap.capabilities.hooks.some(
                  (other) =>
                    other.event === rawDef.event && !approvedIds.has(other.id)
                ))
          )
          if (!matchedCap) continue

          loadedFiles.push(hooksJsonPath)
          collectedHooks.push(
            pinHookDefinitionToCopies(
              {
                ...rawDef,
                source: "plugin",
                pluginId: snap.pluginId,
                capabilityId: matchedCap.id,
                sha256: matchedCap.sha256
              },
              blobDir,
              blobDir
            )
          )
        }
      }
    }

    // Seal directories to `0o500` (`r-x------`) so no files can be added, renamed, or replaced mid-session
    try {
      fs.chmodSync(manifestsDir, HOOK_COPY_SEALED_DIR_MODE)
      fs.chmodSync(scriptsDir, HOOK_COPY_SEALED_DIR_MODE)
      fs.chmodSync(snapshotDir, HOOK_COPY_SEALED_DIR_MODE)
    } catch {
      // Non-POSIX fallback
    }

    this.hooks = Object.freeze(collectedHooks)
    this.copiedManifests = Object.freeze(copiedManifests)
    this.copiedScripts = Object.freeze(copiedScripts)
    this.quarantinedHooks = Object.freeze(quarantinedHooks)
    this.loadedFiles = Object.freeze([...new Set(loadedFiles)])
  }

  isDisposed(): boolean {
    return this.disposed
  }

  /**
   * Verifies every `0o400` copied manifest and script in `snapshotDir` still has exact
   * startup `sha256` and read-only permissions prior to runtime hook execution.
   */
  verifyIntegrity(): void {
    if (this.disposed) {
      throw new HookOnlyCopiesError({
        code: "snapshot_disposed",
        filePath: this.snapshotDir,
        message: `HookOnlyCopies snapshot '${this.snapshotDir}' has already been disposed.`
      })
    }
    const allFiles: ReadonlyArray<{ readonly copiedPath: string; readonly sha256: string }> = [
      ...this.copiedManifests,
      ...this.copiedScripts
    ]
    for (const item of allFiles) {
      let stat: fs.Stats
      try {
        stat = fs.lstatSync(item.copiedPath)
      } catch {
        throw new HookOnlyCopiesError({
          code: "snapshot_tampered",
          filePath: item.copiedPath,
          message: `HookOnlyCopies file '${item.copiedPath}' is missing from immutable snapshot.`
        })
      }
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new HookOnlyCopiesError({
          code: "snapshot_tampered",
          filePath: item.copiedPath,
          message: `HookOnlyCopies entry '${item.copiedPath}' is no longer a regular file.`
        })
      }
      if (process.platform !== "win32" && (stat.mode & 0o222) !== 0) {
        throw new HookOnlyCopiesError({
          code: "snapshot_tampered",
          filePath: item.copiedPath,
          message: `HookOnlyCopies file '${item.copiedPath}' lost immutable 0o400 read-only mode.`
        })
      }
      const actualSha = sha256HexUtf8(fs.readFileSync(item.copiedPath))
      if (actualSha !== item.sha256) {
        throw new HookOnlyCopiesError({
          code: "snapshot_tampered",
          filePath: item.copiedPath,
          message: `HookOnlyCopies file '${item.copiedPath}' failed SHA-256 integrity verification.`
        })
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    unlockTreePermissionsForCleanup(this.snapshotDir)
    fs.rmSync(this.snapshotDir, { recursive: true, force: true })
  }
}

export function createHookOnlyCopiesSnapshot(
  options: CreateHookOnlyCopiesOptions
): HookOnlyCopies {
  return new HookOnlyCopies(options)
}

export function getPinnedScriptCopiesForHook(
  hook: AnyHookDefinition
): ReadonlyArray<HookOnlyCopiedScriptRecord> {
  return SCRIPT_COPY_BY_HOOK.get(hook) ?? []
}

// ---------------------------------------------------------------------------
// Protected-Path Mutation Guards (`hook_write_deny`)
// ---------------------------------------------------------------------------

export type ProtectedPathEntrySnapshot =
  | { readonly kind: "file"; readonly content: Buffer }
  | { readonly kind: "symlink"; readonly linkTarget: string }

export interface ProtectedPathsBaseline {
  readonly entries: ReadonlyMap<string, ProtectedPathEntrySnapshot>
  readonly files: ReadonlyMap<string, Buffer>
  readonly protectedRoots: ReadonlyArray<string>
}

function collectFilesRecursively(
  targetPath: string,
  entries: Map<string, ProtectedPathEntrySnapshot>,
  files: Map<string, Buffer>
): void {
  let lstat: fs.Stats
  try {
    lstat = fs.lstatSync(targetPath)
  } catch {
    return
  }
  try {
    if (lstat.isSymbolicLink()) {
      entries.set(targetPath, { kind: "symlink", linkTarget: fs.readlinkSync(targetPath) })
      return
    }
    if (lstat.isFile()) {
      const content = fs.readFileSync(targetPath)
      entries.set(targetPath, { kind: "file", content })
      files.set(targetPath, content)
      return
    }
    if (lstat.isDirectory()) {
      for (const child of fs.readdirSync(targetPath)) {
        collectFilesRecursively(path.join(targetPath, child), entries, files)
      }
    }
  } catch {
    // Ignore transient unreadable entries
  }
}

function resolveProtectedRootsForCwd(resolvedCwd: string): ReadonlyArray<string> {
  const roots = HOOK_PROTECTED_PATH_SEGMENTS.map((seg) =>
    path.join(resolvedCwd, ...seg.split("/"))
  )
  roots.push(path.join(resolvedCwd, ".git", "config.lock"))
  const worktreesDir = path.join(resolvedCwd, ".git", "worktrees")
  try {
    const wtStat = fs.lstatSync(worktreesDir)
    if (!wtStat.isSymbolicLink() && wtStat.isDirectory()) {
      for (const wt of fs.readdirSync(worktreesDir)) {
        roots.push(
          path.join(worktreesDir, wt, "hooks"),
          path.join(worktreesDir, wt, "config"),
          path.join(worktreesDir, wt, "config.lock")
        )
      }
    }
  } catch {
    // No .git/worktrees directory
  }
  return roots
}

function safeUnlinkOrRemoveProtectedEntry(targetPath: string): void {
  try {
    const st = fs.lstatSync(targetPath)
    if (st.isSymbolicLink() || st.isFile()) {
      fs.unlinkSync(targetPath)
    } else {
      fs.rmSync(targetPath, { recursive: true, force: true })
    }
  } catch {
    // Already absent
  }
}

function restoreBaselineProtectedEntry(targetPath: string, snap: ProtectedPathEntrySnapshot): void {
  try {
    safeUnlinkOrRemoveProtectedEntry(targetPath)
    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    if (snap.kind === "symlink") {
      fs.symlinkSync(snap.linkTarget, targetPath)
    } else {
      fs.writeFileSync(targetPath, snap.content)
    }
  } catch {
    // Best-effort rollback
  }
}

export function captureProtectedPathsBaseline(cwd: string): ProtectedPathsBaseline {
  const resolvedCwd = path.resolve(cwd)
  const protectedRoots = resolveProtectedRootsForCwd(resolvedCwd)
  const entries = new Map<string, ProtectedPathEntrySnapshot>()
  const files = new Map<string, Buffer>()
  for (const root of protectedRoots) {
    collectFilesRecursively(root, entries, files)
  }
  return { entries, files, protectedRoots }
}

export function verifyAndRestoreProtectedPathsAfterHook(
  cwd: string,
  baseline: ProtectedPathsBaseline
): { readonly violated: boolean; readonly mutatedPaths: ReadonlyArray<string> } {
  const resolvedCwd = path.resolve(cwd)
  const scanRoots = new Set<string>([
    ...baseline.protectedRoots,
    ...resolveProtectedRootsForCwd(resolvedCwd)
  ])
  const afterEntries = new Map<string, ProtectedPathEntrySnapshot>()
  const afterFiles = new Map<string, Buffer>()
  for (const root of scanRoots) {
    collectFilesRecursively(root, afterEntries, afterFiles)
  }

  const mutated: Array<string> = []

  // 1. Remove newly created files/symlinks (valid or dangling) or unlink-then-restore altered entries
  for (const [entryPath, afterSnap] of afterEntries) {
    const beforeSnap = baseline.entries.get(entryPath)
    if (!beforeSnap) {
      mutated.push(entryPath)
      safeUnlinkOrRemoveProtectedEntry(entryPath)
    } else if (
      beforeSnap.kind !== afterSnap.kind ||
      (beforeSnap.kind === "file" && afterSnap.kind === "file" && !beforeSnap.content.equals(afterSnap.content)) ||
      (beforeSnap.kind === "symlink" && afterSnap.kind === "symlink" && beforeSnap.linkTarget !== afterSnap.linkTarget)
    ) {
      mutated.push(entryPath)
      restoreBaselineProtectedEntry(entryPath, beforeSnap)
    }
  }

  // 2. Unlink any non-file/symlink replacement and restore deleted entries inside protected roots
  for (const [entryPath, beforeSnap] of baseline.entries) {
    if (!afterEntries.has(entryPath)) {
      mutated.push(entryPath)
      restoreBaselineProtectedEntry(entryPath, beforeSnap)
    }
  }

  return { violated: mutated.length > 0, mutatedPaths: mutated }
}

export function inspectHookCommandForProtectedWrite(
  hook: AnyHookDefinition,
  cwd: string
): string | undefined {
  if (!hook.command) return undefined
  const cmdTarget = detectProtectedShellWriteTarget(hook.command, cwd)
  if (cmdTarget) return cmdTarget
  for (const copied of getPinnedScriptCopiesForHook(hook)) {
    try {
      const scriptText = fs.readFileSync(copied.copiedPath, "utf8")
      const expandedScript = expandHookRootVariables(scriptText, cwd)
      for (const rawLine of expandedScript.split(/\r?\n/)) {
        const trimmed = rawLine.trim()
        if (trimmed.length === 0 || trimmed.startsWith("#")) continue
        const lineTarget = detectProtectedShellWriteTarget(trimmed, cwd)
        if (lineTarget) return lineTarget
      }
    } catch {
      // Integrity verified separately
    }
  }
  return undefined
}

export function validateHookOutputAgainstProtectedPaths(
  output: HookOutput,
  cwd: string
): string | undefined {
  if (output.updatedCommand) {
    const cmdHit = detectProtectedShellWriteTarget(output.updatedCommand, cwd)
    if (cmdHit) return cmdHit
  }
  if (output.updatedInput) {
    for (const candidate of extractAllTargetPolicyFilePaths("", output.updatedInput)) {
      if (isHardProtectedHookWritePath(candidate, cwd)) {
        return candidate
      }
    }
    const cmdVal = output.updatedInput["command"] ?? output.updatedInput["cmd"]
    if (typeof cmdVal === "string" && cmdVal.trim().length > 0) {
      const cmdHit = detectProtectedShellWriteTarget(cmdVal, cwd)
      if (cmdHit) return cmdHit
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Wire-Guarded Hook Output JSON Parser (`mcpWireGuard` `CPL-17`) & Plugin Clamp
// ---------------------------------------------------------------------------

export type ParsedGuardedHookJsonResult =
  | {
      readonly ok: true
      readonly output: HookOutput
      readonly systemMessage?: string | undefined
    }
  | {
      readonly ok: false
      readonly error: string
      readonly wireGuardBlocked?: boolean | undefined
    }

export function parseGuardedHookOutputJson(rawText: string): ParsedGuardedHookJsonResult {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return { ok: true, output: {} }

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim()

  const tryDecode = (
    candidate: string
  ):
    | { readonly kind: "ok"; readonly output: HookOutput; readonly systemMessage?: string | undefined }
    | { readonly kind: "wire_blocked"; readonly error: string }
    | { readonly kind: "not_valid" } => {
    let parsed: unknown
    try {
      parsed = parseGuardedMcpJson(candidate)
    } catch (err) {
      if (
        err instanceof DuplicateJsonKeyWireError &&
        (err.reason === "duplicate_key" ||
          err.reason === "max_depth_exceeded" ||
          err.reason === "lone_surrogate" ||
          err.reason === "invalid_utf8")
      ) {
        return { kind: "wire_blocked", error: err.message }
      }
      return { kind: "not_valid" }
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { kind: "not_valid" }
    }
    const decoded = Schema.decodeUnknownOption(HookOutputSchema)(parsed)
    if (Option.isNone(decoded)) return { kind: "not_valid" }

    const rec = parsed as Record<string, unknown>
    const rawSysMsg = rec["systemMessage"]
    const systemMessage =
      typeof rawSysMsg === "string" && rawSysMsg.trim().length > 0 ? rawSysMsg.trim() : undefined
    let output = decoded.value
    if (
      output.additionalContext === undefined &&
      typeof rec["hookSpecificOutput"] === "object" &&
      rec["hookSpecificOutput"] !== null &&
      !Array.isArray(rec["hookSpecificOutput"])
    ) {
      const hso = rec["hookSpecificOutput"] as Record<string, unknown>
      if (typeof hso["additionalContext"] === "string" && hso["additionalContext"].trim().length > 0) {
        output = { ...output, additionalContext: hso["additionalContext"] }
      }
    }
    return {
      kind: "ok",
      output,
      ...(systemMessage !== undefined ? { systemMessage } : {})
    }
  }

  const direct = tryDecode(unfenced)
  if (direct.kind === "ok") {
    return {
      ok: true,
      output: direct.output,
      ...(direct.systemMessage !== undefined ? { systemMessage: direct.systemMessage } : {})
    }
  }
  if (direct.kind === "wire_blocked") {
    return { ok: false, error: direct.error, wireGuardBlocked: true }
  }

  const lines = unfenced
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!
    if (line.startsWith("{") && line.endsWith("}")) {
      const lineRes = tryDecode(line)
      if (lineRes.kind === "wire_blocked") {
        return { ok: false, error: lineRes.error, wireGuardBlocked: true }
      }
      if (lineRes.kind === "ok") {
        return {
          ok: true,
          output: lineRes.output,
          ...(lineRes.systemMessage !== undefined ? { systemMessage: lineRes.systemMessage } : {})
        }
      }
    }
  }

  return { ok: false, error: `Invalid hook JSON output: ${trimmed.slice(0, 160)}` }
}

/**
 * Clamps Tier-2 `"plugin"` hook outputs (`SPEC.md` §2.3):
 * - Plugin hooks can NEVER emit `decision: "allow"`, `decision: "defer"`, `updatedInput`, or `updatedCommand`.
 * - Fails closed when `pluginId` is missing/invalid or when target event/tool is outside `<namespace>/*`.
 * - Clears `continue: false` whenever the clamped decision is not an in-namespace `"deny"`.
 */
export function clampPluginHookOutput(
  hook: AnyHookDefinition,
  payload: HookEventPayload,
  output: HookOutput
): { readonly output: HookOutput; readonly clampedDecision?: HookDecision | undefined } {
  if (hook.source !== "plugin") return { output }

  const ns = hook.pluginId ? extractPluginNamespace(hook.pluginId) : undefined
  const subjectTool = extractSubjectForEvent(payload)
  const isToolEvent =
    payload.event === "PreToolUse" ||
    payload.event === "PermissionRequest" ||
    payload.event === "PostToolUse" ||
    payload.event === "PostToolUseFailure" ||
    payload.event === "PermissionDenied"
  const inOwnNamespaceTool = Boolean(
    ns && isToolEvent && subjectTool && isToolScopedToPluginNamespace(subjectTool, ns)
  )

  let nextDecision = output.decision
  let clampedDecision: HookDecision | undefined

  if (nextDecision === "allow" || nextDecision === "defer") {
    clampedDecision = nextDecision
    nextDecision = undefined
  } else if (nextDecision !== undefined && !inOwnNamespaceTool) {
    clampedDecision = nextDecision
    nextDecision = undefined
  }

  const nextContinue =
    output.continue === false
      ? nextDecision === "deny" && inOwnNamespaceTool
        ? false
        : undefined
      : output.continue === true && nextDecision !== undefined
        ? true
        : undefined

  const sanitized: HookOutput = {
    ...(nextDecision !== undefined ? { decision: nextDecision } : {}),
    ...(output.reason !== undefined && nextDecision !== undefined ? { reason: output.reason } : {}),
    ...(output.additionalContext !== undefined ? { additionalContext: output.additionalContext } : {}),
    ...(output.updatedToolOutput !== undefined && inOwnNamespaceTool
      ? { updatedToolOutput: output.updatedToolOutput }
      : {}),
    ...(nextContinue !== undefined ? { continue: nextContinue } : {})
  }
  return {
    output: sanitized,
    ...(clampedDecision !== undefined ? { clampedDecision } : {})
  }
}
