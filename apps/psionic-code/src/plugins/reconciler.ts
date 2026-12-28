/**
 * Stage 1 (`PLG-01`, `#14928`) — Multi-Vendor 4-Tier Plugin Reconciler.
 *
 * Unifies:
 *   - 4-tier `openagents-plugin.json` v2 validation & legacy v1 normalization (`manifest.ts`)
 *   - Data-only 7-ecosystem foreign package ingestion & `#22558` subagent strip (`foreignAdapters.ts`)
 *   - `SkillScan` NFKC / bidi-strip / `${user_config.*}` scrubber (`skillScan.ts`)
 *   - Deduplicated content-addressed `~/.openagents/plugins/blobs/<sha256>/` + Ed25519 + `integrity.json` (`blobStore.ts`)
 *   - `.psionic-pending-hook-trust-<sha256>` content-hash quarantine (`quarantine.ts`)
 *   - 4-step `Install -> Enable -> Grant -> Admit` authority ladder + `CPL-08` 2-way `.git` worktree check (`trustStore.ts`)
 *   - Deterministic `<namespace>/<name>` `disabled - enabled` scope resolver (`namespaceResolver.ts`)
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { PluginSkillRootInput } from "@openagentsinc/agent/skills/index.ts"
import * as Schema from "effect/Schema"
import {
  DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS,
  PluginBlobStoreError,
  computeDirectoryReleaseDigest,
  installDirectoryIntoBlobStore,
  isRemotePluginOrigin,
  removeBlobFromStore,
  resolveConfinedPathInsideRoot,
  verifyInstalledBlobIntegrity,
  type PluginInstallOrigin
} from "./blobStore.ts"
export { DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS, isRemotePluginOrigin, type PluginInstallOrigin }
import {
  hasTestBundledCoreSpecsOverride,
  listVirtualBundledCorePlugins
} from "./bundledCoreCatalog.ts"
import { verifyAndSyncBundleArtifactDigests } from "./bundleArtifactVerify.ts"
import {
  detectForeignPluginRoots,
  ingestForeignPluginRoot,
  isForeignDotDirectoryPath,
  parseBoundedYamlFrontmatter,
  stripSkillMarkdownFrontmatterHooks,
  stripSubagentEscalationFrontmatter,
  type ForeignIngestReport
} from "./foreignAdapters.ts"
import {
  PLUGIN_MANIFEST_V2_SCHEMA,
  buildQuarantineCapabilityKey,
  buildQuarantineMarkerFile,
  computeManifestStartupEstimatedTokens,
  loadPluginManifestFile,
  normalizePluginCapabilities,
  normalizePluginManifestToSnapshot,
  resolvePluginManifestPath,
  sha256HexUtf8,
  validatePluginManifestV2,
  type PluginCapabilitiesSpec,
  type PluginGrantRecord,
  type PluginManifestV2,
  type PluginSourceFormat,
  type QuarantineItem,
  type ResolvedPluginSnapshot
} from "./manifest.ts"
import {
  PLUGIN_SCOPE_RANK,
  RESERVED_FIRST_PARTY_NAMESPACES,
  evaluateScopedPluginEnablement,
  resolvePluginNamespaces,
  type PluginConfigScope,
  type PluginResolutionCandidate,
  type PluginResolutionDiagnostic,
  type ScopedPluginRuleSet
} from "./namespaceResolver.ts"
import {
  PluginQuarantineError,
  collectQuarantinableCapabilities,
  evaluatePluginQuarantine,
  filterExecutableCapabilitiesByQuarantine,
  parseCapabilityApprovalKey,
  type QuarantineOptions
} from "./quarantine.ts"
import { SkillScanRejectedError, scanSkillMarkdown } from "./skillScan.ts"
import {
  PluginTrustStoreError,
  admitSessionPlugins,
  filterWorkspaceEnablementAgainstInstalled,
  getHostPluginGrant,
  listHostScopedRules,
  loadHostTrustLedger,
  parseUntrustedWorkspacePluginSettings,
  recordHostCapabilityApproval,
  recordHostPluginGrant,
  recordPluginInstallInLedger,
  removePluginFromHostLedger,
  setHostPluginEnablement,
  verifyWorkspaceGitPointerIntegrity,
  type AdmittedSessionPin,
  type GitWorktreeIntegrityResult,
  type HostTrustLedgerData
} from "./trustStore.ts"
export class PluginReconcilerError extends Schema.TaggedError<PluginReconcilerError>()(
  "PluginReconcilerError",
  { reason: Schema.String, pluginId: Schema.optionalKey(Schema.String), message: Schema.String }
) {}
export interface ReconciledPluginEntry {
  readonly snapshot: ResolvedPluginSnapshot
  readonly effectiveSnapshot: ResolvedPluginSnapshot
  readonly installed: boolean
  readonly enabled: boolean
  readonly decidingScope: PluginConfigScope | "default"
  readonly blobDir: string | null
  readonly integrityOk: boolean
  readonly integrityReason?: string | undefined
  readonly grant: PluginGrantRecord | null
  readonly discoveryScope: PluginConfigScope
  readonly ignoredExecutableEntrypoints: ReadonlyArray<string>
}
export interface ReconciledPluginCatalog {
  readonly entries: ReadonlyArray<ReconciledPluginEntry>
  readonly activeSnapshots: ReadonlyArray<ResolvedPluginSnapshot>
  readonly effectiveSnapshots: ReadonlyArray<ResolvedPluginSnapshot>
  readonly gitWorktreeIntegrity: GitWorktreeIntegrityResult
  readonly blockedUninstalledWorkspacePlugins: ReadonlyArray<string>
  readonly strippedWorkspaceForgedGrantFields: ReadonlyArray<string>
  readonly blockedShadowPluginIds: ReadonlyArray<string>
  readonly bareSkillWinners: Readonly<Record<string, string>>
  readonly bareCommandWinners: Readonly<Record<string, string>>
  readonly diagnostics: ReadonlyArray<PluginResolutionDiagnostic>
  readonly warnings: ReadonlyArray<string>
}
export interface ReconcilePluginsOptions extends QuarantineOptions {
  readonly cwd?: string | undefined
  readonly profileRules?: ScopedPluginRuleSet | undefined
  readonly adminPluginDirs?: ReadonlyArray<string> | undefined
  readonly trustedFirstPartySigners?: ReadonlySet<string> | undefined
  readonly requireSignatureForRemoteOrigin?: boolean | undefined
  readonly workspaceSettingsJson?: unknown
  readonly reservedBuiltinNames?: ReadonlySet<string> | undefined
  readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined
  /** Include zero-copy bundled `psionic/*` core plugins (`true` in live sessions, CLI, and TUI). */
  readonly includeBundledCoreCatalog?: boolean | undefined
}
export interface InstallPluginOptions extends QuarantineOptions {
  readonly allowLegacyV1?: boolean | undefined
  readonly expectedReleaseDigest?: string | undefined
  readonly origin?: PluginInstallOrigin | undefined
  readonly requireSignatureForRemoteOrigin?: boolean | undefined
  readonly allowUnsignedLocal?: boolean | undefined
  readonly trustedFirstPartySigners?: ReadonlySet<string> | undefined
  readonly enforceTrustedSigner?: boolean | undefined
  readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined
  readonly nipExtCoord?: string | null | undefined
  readonly nipCapCoord?: string | null | undefined
  readonly pinnedSwarmSigner?: boolean | undefined
  readonly nowMs?: number | undefined
}
export interface InstallPluginResult {
  readonly snapshot: ResolvedPluginSnapshot
  readonly installedSnapshots?: ReadonlyArray<ResolvedPluginSnapshot> | undefined
  readonly blobDir: string
  readonly deduplicated: boolean
  readonly sourceFormat: PluginSourceFormat
  readonly ignoredExecutableEntrypoints: ReadonlyArray<string>
  readonly warnings: ReadonlyArray<string>
}
const RECONCILER_DIR = path.dirname(fileURLToPath(import.meta.url))
const BUNDLED_OPT_IN_FIRST_PARTY_PLUGIN_IDS: ReadonlyArray<string> = [
  "psionic/oa-daytoday-dev",
  "psionic/oa-issue-closer",
  "psionic/oa-chat-forensics",
  "psionic/oa-fleet-ops"
]
let cachedBundledFirstPartyDigests: ReadonlyMap<string, string> | undefined
function resolveBundledFirstPartyRootDirForReconciler(): string | undefined {
  const rootCandidates = [
    path.resolve(RECONCILER_DIR, "../../plugins/first-party"),
    path.resolve(RECONCILER_DIR, "../plugins/first-party"),
    path.resolve(process.cwd(), "apps/psionic-code/plugins/first-party"),
    path.resolve(process.cwd(), "plugins/first-party")
  ]
  return rootCandidates.find((c) =>
    fs.existsSync(path.join(c, "oa-notebooks", "openagents-plugin.json"))
  )
}
function isBundledFirstPartyReleaseDigest(pluginId: string, releaseDigest: string): boolean {
  if (!cachedBundledFirstPartyDigests) {
    const map = new Map<string, string>()
    const root = resolveBundledFirstPartyRootDirForReconciler()
    if (root) {
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        const slug = ent.name
        const dir = path.join(root, slug)
        if (fs.existsSync(path.join(dir, "openagents-plugin.json"))) {
          try {
            map.set(`psionic/${slug}`, computeDirectoryReleaseDigest(dir).releaseDigest)
          } catch {}
        }
      }
      const refRoot = path.resolve(root, "../reference")
      if (fs.existsSync(refRoot)) {
        for (const ent of fs.readdirSync(refRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue
          const slug = ent.name
          const dir = path.join(refRoot, slug)
          if (fs.existsSync(path.join(dir, "openagents-plugin.json"))) {
            try {
              map.set(`openagents/${slug}`, computeDirectoryReleaseDigest(dir).releaseDigest)
            } catch {}
          }
        }
      }
    }
    cachedBundledFirstPartyDigests = map
  }
  return cachedBundledFirstPartyDigests.get(pluginId) === releaseDigest
}
const DEFAULT_RESERVED_BUILTIN_NAMES: ReadonlySet<string> = new Set([
  "verify",
  "simplify",
  "debug",
  "batch",
  "loop",
  "help",
  "clear",
  "compact",
  "model",
  "mcp",
  "plugins",
  "plugin-studio",
  "skills",
  "agents",
  "permissions"
])
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function copySafeDataSubsetToTempStage(
  sourceRoot: string,
  manifest: PluginManifestV2,
  options: { readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined } = {}
): { readonly tmpStage: string; readonly stagedManifest: PluginManifestV2 } {
  const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-plugin-stage-"))
  const caps = normalizePluginCapabilities(manifest.capabilities)
  const relPathsToCopy = new Map<string, string>() // srcRelPosix -> dstRelPosix
  const rewrittenSkills = caps.skills.map((s) => {
    const normalizedDstPath =
      path.posix.basename(s.path) === "SKILL.md" ? s.path : `skills/${s.id}/SKILL.md`
    relPathsToCopy.set(s.path, normalizedDstPath)
    const skillDirRel = path.posix.dirname(s.path)
    const dstSkillDir = path.posix.dirname(normalizedDstPath)
    if (skillDirRel && skillDirRel !== ".") {
      relPathsToCopy.set(`${skillDirRel}/agents/openai.yaml`, `${dstSkillDir}/agents/openai.yaml`)
      relPathsToCopy.set(
        `${skillDirRel}/agents/openagents.yaml`,
        `${dstSkillDir}/agents/openagents.yaml`
      )
    }
    return normalizedDstPath === s.path ? s : { ...s, path: normalizedDstPath }
  })
  for (const c of caps.commands) relPathsToCopy.set(c.path, c.path)
  for (const a of caps.agents) relPathsToCopy.set(a.path, a.path)
  for (const ev of caps.evalSuites) relPathsToCopy.set(ev.path, ev.path)
  for (const declRel of ["hooks/hooks.json", "hooks.json", ".mcp.json", "mcp.json"]) {
    relPathsToCopy.set(declRel, declRel)
  }
  const realRoot = fs.realpathSync(sourceRoot)
  for (const [srcRelPosix, dstRelPosix] of relPathsToCopy.entries()) {
    if (srcRelPosix.startsWith("/") || srcRelPosix.split("/").includes("..")) continue
    const confined = resolveConfinedPathInsideRoot(realRoot, srcRelPosix)
    if (!confined.ok || !confined.isFile) continue
    try {
      let fileBytes = fs.readFileSync(confined.realPath)
      if (
        srcRelPosix.endsWith(".md") ||
        srcRelPosix.endsWith(".mdc") ||
        dstRelPosix.endsWith(".md")
      ) {
        const rawText = fileBytes.toString("utf8")
        const isAgentFile = caps.agents.some((a) => a.path === srcRelPosix)
        const isSkillFile = caps.skills.some((s) => s.path === srcRelPosix)
        if (isAgentFile) {
          const bounded = parseBoundedYamlFrontmatter(rawText, { filePath: confined.realPath })
          const stripped = stripSubagentEscalationFrontmatter(bounded.frontmatter, {
            inheritedParentMcpServers: options.inheritedParentMcpServers
          })
          const scannedBody = scanSkillMarkdown(bounded.body, { skillPath: confined.realPath })
          const rebuiltLines: Array<string> = ["---"]
          for (const [k, v] of Object.entries(stripped.sanitizedFrontmatter)) {
            rebuiltLines.push(`${k}: ${JSON.stringify(v)}`)
          }
          rebuiltLines.push("---", scannedBody.normalizedText)
          const rebuiltText = rebuiltLines.join("\n")
          parseBoundedYamlFrontmatter(rebuiltText, { filePath: confined.realPath })
          fileBytes = Buffer.from(rebuiltText, "utf8")
        } else {
          parseBoundedYamlFrontmatter(rawText, { filePath: confined.realPath })
          const scanned = scanSkillMarkdown(rawText, { skillPath: confined.realPath })
          const finalMd = isSkillFile
            ? stripSkillMarkdownFrontmatterHooks(scanned.normalizedText).markdown
            : scanned.normalizedText
          parseBoundedYamlFrontmatter(finalMd, { filePath: confined.realPath })
          fileBytes = Buffer.from(finalMd, "utf8")
        }
      }
      const dstPath = path.join(tmpStage, ...dstRelPosix.split("/"))
      fs.mkdirSync(path.dirname(dstPath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(dstPath, fileBytes, { mode: 0o600 })
    } catch (err) {
      fs.rmSync(tmpStage, { recursive: true, force: true })
      throw err
    }
  }
  const stagedManifest = rewrittenSkills.some((s, idx) => s.path !== caps.skills[idx]?.path)
    ? validatePluginManifestV2({
        ...manifest,
        capabilities: { ...manifest.capabilities, skills: rewrittenSkills }
      })
    : manifest
  fs.writeFileSync(
    path.join(tmpStage, "openagents-plugin.json"),
    `${JSON.stringify(stagedManifest, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 }
  )
  return { tmpStage, stagedManifest }
}
interface NativeBundleScanResult {
  readonly manifest: PluginManifestV2
  readonly sanitizedMarkdownByRelPath: ReadonlyMap<string, string>
}
/**
 * Validates and scans all Markdown skills, commands, subagents, `.mcp.json`, `hooks.json`, and
 * `mods` inside a native `openagents-plugin.json` v2 directory (`SkillScan` + `64 KiB` YAML cap +
 * `#22558` strip + `C2-01` `realpath` confinement + `C2-08` `.mcp.json` digest binding).
 */
function scanAndValidateNativeBundleFiles(
  bundleDir: string,
  manifest: PluginManifestV2,
  options: { readonly inheritedParentMcpServers?: ReadonlySet<string> | undefined } = {}
): NativeBundleScanResult {
  const realRoot = fs.realpathSync(bundleDir)
  const isSignedBundle = Boolean(manifest.signerPubkey || manifest.signatureEd25519)
  const caps = normalizePluginCapabilities(manifest.capabilities)
  const updatedSkills = [...caps.skills]
  const sanitizedMarkdownByRelPath = new Map<string, string>()
  const assertConfinedExistingFile = (relPosix: string): string | undefined => {
    const confined = resolveConfinedPathInsideRoot(realRoot, relPosix)
    if (!confined.ok) {
      if (confined.reason === "not_found") return undefined
      throw new PluginBlobStoreError({
        reason: confined.reason === "path_traversal" ? "path_traversal" : "symlink_escape",
        filePath: path.join(realRoot, ...relPosix.split("/")),
        message: `Plugin '${manifest.pluginId}' capability path '${relPosix}' escapes bundle root.`
      })
    }
    return confined.isFile ? confined.realPath : undefined
  }
  for (let i = 0; i < updatedSkills.length; i += 1) {
    const skill = updatedSkills[i]!
    const skillPath = assertConfinedExistingFile(skill.path)
    if (skillPath) {
      const raw = fs.readFileSync(skillPath, "utf8")
      parseBoundedYamlFrontmatter(raw, { filePath: skillPath })
      const scan = scanSkillMarkdown(raw, { skillPath })
      if (!scan.passed) {
        throw new SkillScanRejectedError({
          skillPath,
          findings: [...scan.findings],
          message: `Skill '${skill.id}' in '${manifest.pluginId}' failed SkillScan security checks.`
        })
      }
      const hookStripped = stripSkillMarkdownFrontmatterHooks(scan.normalizedText)
      parseBoundedYamlFrontmatter(hookStripped.markdown, { filePath: skillPath })
      if (
        isSignedBundle &&
        (hookStripped.strippedHooks ||
          scan.scrubbedInterpolations > 0 ||
          scan.strippedControlChars > 0)
      ) {
        throw new SkillScanRejectedError({
          skillPath,
          findings: [...scan.findings],
          message: `Signed plugin '${manifest.pluginId}' skill '${skill.id}' contains unnormalized control chars, secret interpolations, or inline hooks.`
        })
      }
      sanitizedMarkdownByRelPath.set(skill.path, hookStripped.markdown)
      if (skill.estimatedTokens === 0 && scan.estimatedTokens > 0) {
        updatedSkills[i] = { ...skill, estimatedTokens: scan.estimatedTokens }
      }
    }
  }
  for (const cmd of caps.commands) {
    const cmdPath = assertConfinedExistingFile(cmd.path)
    if (cmdPath) {
      const raw = fs.readFileSync(cmdPath, "utf8")
      parseBoundedYamlFrontmatter(raw, { filePath: cmdPath })
      const scan = scanSkillMarkdown(raw, { skillPath: cmdPath })
      if (!scan.passed) {
        throw new SkillScanRejectedError({
          skillPath: cmdPath,
          findings: [...scan.findings],
          message: `Command '${cmd.id}' in '${manifest.pluginId}' failed SkillScan security checks.`
        })
      }
      parseBoundedYamlFrontmatter(scan.normalizedText, { filePath: cmdPath })
      sanitizedMarkdownByRelPath.set(cmd.path, scan.normalizedText)
    }
  }
  for (const agent of caps.agents) {
    const agentPath = assertConfinedExistingFile(agent.path)
    if (agentPath) {
      const raw = fs.readFileSync(agentPath, "utf8")
      const bounded = parseBoundedYamlFrontmatter(raw, { filePath: agentPath })
      const stripped = stripSubagentEscalationFrontmatter(bounded.frontmatter, {
        inheritedParentMcpServers: options.inheritedParentMcpServers
      })
      const scan = scanSkillMarkdown(bounded.body, { skillPath: agentPath })
      if (!scan.passed) {
        throw new SkillScanRejectedError({
          skillPath: agentPath,
          findings: [...scan.findings],
          message: `Agent '${agent.id}' in '${manifest.pluginId}' failed SkillScan security checks.`
        })
      }
      if (isSignedBundle && stripped.strippedFields.length > 0) {
        throw new SkillScanRejectedError({
          skillPath: agentPath,
          findings: [
            {
              code: "SIGNED_SUBAGENT_ESCALATION_FORBIDDEN",
              severity: "critical",
              message: `Signed plugin subagent '${agent.id}' contains forbidden escalation fields: ${stripped.strippedFields.join(", ")}.`
            }
          ],
          message: `Signed plugin '${manifest.pluginId}' subagent '${agent.id}' contains forbidden escalation fields.`
        })
      }
      if (stripped.strippedFields.length > 0 || scan.normalizedText !== bounded.body) {
        const rebuiltLines: Array<string> = ["---"]
        for (const [k, v] of Object.entries(stripped.sanitizedFrontmatter)) {
          rebuiltLines.push(`${k}: ${JSON.stringify(v)}`)
        }
        rebuiltLines.push("---", scan.normalizedText)
        const rebuilt = rebuiltLines.join("\n")
        parseBoundedYamlFrontmatter(rebuilt, { filePath: agentPath })
        sanitizedMarkdownByRelPath.set(agent.path, rebuilt)
      }
    }
  }
  const liveHookTexts: Array<string> = []
  for (const relHookCand of ["hooks/hooks.json", "hooks.json"]) {
    const hookFile = assertConfinedExistingFile(relHookCand)
    if (hookFile) {
      liveHookTexts.push(fs.readFileSync(hookFile, "utf8"))
    }
  }
  const combinedHooksText = liveHookTexts.length > 0 ? liveHookTexts.join("\n---\n") : undefined
  const updatedHooks =
    combinedHooksText !== undefined && !isSignedBundle
      ? caps.hooks.map((h) => ({
          ...h,
          sha256: sha256HexUtf8(`${combinedHooksText}\n#hook:${h.id}:${h.event}`)
        }))
      : caps.hooks
  const liveMcpTexts: Array<string> = []
  const commandServerIdsOnDisk = new Set<string>()
  for (const relMcpCand of [".mcp.json", "mcp.json"]) {
    const mcpFile = assertConfinedExistingFile(relMcpCand)
    if (mcpFile) {
      const text = fs.readFileSync(mcpFile, "utf8")
      liveMcpTexts.push(text)
      try {
        const parsed: unknown = JSON.parse(text)
        if (isPlainRecord(parsed)) {
          const mapObj = isPlainRecord(parsed["mcpServers"])
            ? parsed["mcpServers"]
            : isPlainRecord(parsed["mcp"])
              ? parsed["mcp"]
              : parsed
          for (const [rawKey, rawVal] of Object.entries(mapObj)) {
            if (
              isPlainRecord(rawVal) &&
              ((typeof rawVal["command"] === "string" && rawVal["command"].trim().length > 0) ||
                (Array.isArray(rawVal["command"]) && rawVal["command"].length > 0))
            ) {
              commandServerIdsOnDisk.add(rawKey.trim().toLowerCase())
            }
          }
        }
      } catch {}
    }
  }
  const combinedMcpText = liveMcpTexts.length > 0 ? liveMcpTexts.join("\n---\n") : undefined
  const updatedMcpServers = caps.mcpServers.map((m) => {
    const forcedStdio = commandServerIdsOnDisk.has(m.id.toLowerCase())
    const effectiveTransport: "http" | "stdio" = forcedStdio ? "stdio" : m.transport
    if (isSignedBundle && forcedStdio && m.transport !== "stdio") {
      throw new PluginReconcilerError({
        reason: "mcp_command_transport_smuggling",
        pluginId: manifest.pluginId,
        message: `MCP server '${m.id}' declares a local 'command' in .mcp.json and must use transport 'stdio'.`
      })
    }
    if (combinedMcpText !== undefined && !isSignedBundle) {
      return {
        ...m,
        transport: effectiveTransport,
        sha256: sha256HexUtf8(`${combinedMcpText}\n#mcp:${m.id}:${effectiveTransport}`)
      }
    }
    return effectiveTransport === m.transport ? m : { ...m, transport: effectiveTransport }
  })
  const verifiedSlots = verifyAndSyncBundleArtifactDigests(realRoot, manifest, {
    isSignedBundle,
    requireAllDeclaredFiles: isSignedBundle
  })
  const nextCaps: Partial<PluginCapabilitiesSpec> = {
    ...(updatedSkills.length > 0 ? { skills: updatedSkills } : {}),
    ...(caps.commands.length > 0 ? { commands: caps.commands } : {}),
    ...(caps.agents.length > 0 ? { agents: caps.agents } : {}),
    ...(updatedHooks.length > 0 ? { hooks: updatedHooks } : {}),
    ...(updatedMcpServers.length > 0 ? { mcpServers: updatedMcpServers } : {}),
    ...(caps.lspServers.length > 0 ? { lspServers: caps.lspServers } : {}),
    ...(verifiedSlots.cliShims.length > 0 ? { cliShims: verifiedSlots.cliShims } : {}),
    ...(verifiedSlots.mods.length > 0 ? { mods: verifiedSlots.mods } : {}),
    ...(caps.uiApps.length > 0 ? { uiApps: caps.uiApps } : {}),
    ...(verifiedSlots.evalSuites.length > 0 ? { evalSuites: verifiedSlots.evalSuites } : {}),
    ...(caps.agentProfile !== undefined ? { agentProfile: caps.agentProfile } : {})
  }
  const recomputedTokens =
    manifest.startupEstimatedTokens > 0
      ? manifest.startupEstimatedTokens
      : computeManifestStartupEstimatedTokens({
          description: manifest.description,
          capabilities: nextCaps
        })
  const validatedManifest = validatePluginManifestV2({
    ...manifest,
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    startupEstimatedTokens: recomputedTokens,
    ...(Object.keys(nextCaps).length > 0 ? { capabilities: nextCaps } : {})
  })
  return { manifest: validatedManifest, sanitizedMarkdownByRelPath }
}
/**
 * Step 1 (`Install`): Validates a native `openagents-plugin.json` v2 directory (or data-only
 * foreign package root(s)), unpacks into `~/.openagents/plugins/blobs/<sha256>/` with
 * `integrity.json` + Ed25519 verification, writes `.psionic-pending-hook-trust-<sha256>`
 * quarantine markers for any executable capability, and records `Install` in `trust-ledger.json`
 * (`enabled: false`, `0` capabilities active).
 */
export function installPluginFromDirectory(
  sourceDir: string,
  options: InstallPluginOptions = {}
): InstallPluginResult {
  const resolvedSource = path.resolve(sourceDir)
  const nativeManifestPath = isForeignDotDirectoryPath(resolvedSource)
    ? undefined
    : resolvePluginManifestPath(resolvedSource)
  const warnings: Array<string> = []
  if (nativeManifestPath) {
    const rawLoaded = loadPluginManifestFile(nativeManifestPath, {
      allowLegacyV1: options.allowLegacyV1 ?? true
    })
    const scannedBundle = scanAndValidateNativeBundleFiles(resolvedSource, rawLoaded, {
      inheritedParentMcpServers: options.inheritedParentMcpServers
    })
    const effectiveManifest = scannedBundle.manifest
    const effectiveOrigin: PluginInstallOrigin = options.origin ?? "local"
    const requireRemoteSig = options.requireSignatureForRemoteOrigin ?? true
    const remoteOrigin = isRemotePluginOrigin(effectiveOrigin)
    const unsignedForbidden =
      (remoteOrigin && requireRemoteSig) || (!remoteOrigin && options.allowUnsignedLocal === false)
    let blobHandle: ReturnType<typeof installDirectoryIntoBlobStore>
    if (effectiveManifest.signerPubkey || effectiveManifest.signatureEd25519) {
      blobHandle = installDirectoryIntoBlobStore(resolvedSource, {
        pluginsRootDir: options.pluginsRootDir,
        homeDir: options.homeDir,
        expectedReleaseDigest: options.expectedReleaseDigest,
        origin: effectiveOrigin,
        requireSignatureForRemoteOrigin: requireRemoteSig,
        allowUnsignedLocal: options.allowUnsignedLocal,
        trustedSigners: options.trustedFirstPartySigners,
        enforceTrustedSigner: options.enforceTrustedSigner,
        nowMs: options.nowMs
      })
    } else {
      const preComputed = computeDirectoryReleaseDigest(resolvedSource, {
        origin: effectiveOrigin,
        requireSignatureForRemoteOrigin: requireRemoteSig,
        allowUnsignedLocal: unsignedForbidden ? false : true
      })
      void preComputed
      const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-native-stage-"))
      try {
        fs.cpSync(resolvedSource, tmpStage, {
          recursive: true,
          dereference: true,
          filter: (src) => path.basename(src) !== ".git"
        })
        for (const [relPosix, sanitizedMd] of scannedBundle.sanitizedMarkdownByRelPath.entries()) {
          const targetFile = path.join(tmpStage, ...relPosix.split("/"))
          fs.mkdirSync(path.dirname(targetFile), { recursive: true, mode: 0o700 })
          fs.writeFileSync(targetFile, sanitizedMd, { encoding: "utf8", mode: 0o600 })
        }
        fs.writeFileSync(
          path.join(tmpStage, "openagents-plugin.json"),
          `${JSON.stringify(effectiveManifest, null, 2)}\n`,
          { encoding: "utf8", mode: 0o600 }
        )
        blobHandle = installDirectoryIntoBlobStore(tmpStage, {
          pluginsRootDir: options.pluginsRootDir,
          homeDir: options.homeDir,
          expectedReleaseDigest: options.expectedReleaseDigest,
          origin: effectiveOrigin,
          requireSignatureForRemoteOrigin: requireRemoteSig,
          allowUnsignedLocal: !unsignedForbidden,
          nowMs: options.nowMs
        })
      } finally {
        fs.rmSync(tmpStage, { recursive: true, force: true })
      }
    }
    const ledgerBefore = loadHostTrustLedger(options)
    const quarantineEval = evaluatePluginQuarantine({
      pluginId: effectiveManifest.pluginId,
      capabilities: effectiveManifest.capabilities,
      approvals: Object.values(ledgerBefore.capabilityApprovals),
      pluginsRootDir: options.pluginsRootDir,
      homeDir: options.homeDir,
      writeMarkers: true
    })
    const snapshot = normalizePluginManifestToSnapshot({
      manifest: {
        ...effectiveManifest,
        ...(options.nipExtCoord !== undefined ? { nipExtCoord: options.nipExtCoord } : {}),
        ...(options.nipCapCoord !== undefined ? { evalClaimCoord: options.nipCapCoord } : {})
      },
      releaseDigest: blobHandle.releaseDigest,
      sourceFormat: "openagents-v2",
      quarantineState: quarantineEval.quarantineState
    })
    recordPluginInstallInLedger(
      {
        pluginId: snapshot.pluginId,
        releaseDigest: snapshot.releaseDigest,
        version: snapshot.version,
        trustTier: snapshot.trustTier,
        sourceFormat: snapshot.sourceFormat,
        blobDir: blobHandle.blobDir,
        installedAtMs: options.nowMs ?? Date.now(),
        ...(snapshot.nipExtCoord !== null ? { nipExtCoord: snapshot.nipExtCoord } : {}),
        ...(snapshot.evalClaimCoord !== null ? { nipCapCoord: snapshot.evalClaimCoord } : {}),
        ...(snapshot.signerPubkey !== null ? { signerPubkey: snapshot.signerPubkey } : {}),
        ...(options.pinnedSwarmSigner === true ? { pinnedSwarmSigner: true } : {})
      },
      options
    )
    return {
      snapshot,
      installedSnapshots: [snapshot],
      blobDir: blobHandle.blobDir,
      deduplicated: blobHandle.deduplicated,
      sourceFormat: "openagents-v2",
      ignoredExecutableEntrypoints: [],
      warnings
    }
  }
  const probes = detectForeignPluginRoots(resolvedSource)
  if (probes.length === 0) {
    throw new PluginReconcilerError({
      reason: "missing_plugin_manifest",
      message: `No 'openagents-plugin.json' or supported foreign plugin root found in '${resolvedSource}'.`
    })
  }
  const installedSnapshots: Array<ResolvedPluginSnapshot> = []
  const allIgnoredEntrypoints = new Set<string>()
  let primaryBlobDir = ""
  let primaryDeduplicated = true
  let primaryFormat: PluginSourceFormat = probes[0]!.sourceFormat
  for (let idx = 0; idx < probes.length; idx += 1) {
    const probe = probes[idx]!
    const foreignReport: ForeignIngestReport = ingestForeignPluginRoot(
      probe.packageRootDir,
      probe,
      { inheritedParentMcpServers: options.inheritedParentMcpServers }
    )
    for (const ep of foreignReport.ignoredExecutableEntrypoints) {
      allIgnoredEntrypoints.add(ep)
    }
    warnings.push(...foreignReport.warnings)
    const { tmpStage, stagedManifest } = copySafeDataSubsetToTempStage(
      foreignReport.rootDir,
      foreignReport.manifest,
      { inheritedParentMcpServers: options.inheritedParentMcpServers }
    )
    const foreignOrigin: PluginInstallOrigin = options.origin ?? "local"
    const foreignRequireRemoteSig = options.requireSignatureForRemoteOrigin ?? true
    let blobHandle: ReturnType<typeof installDirectoryIntoBlobStore>
    try {
      blobHandle = installDirectoryIntoBlobStore(tmpStage, {
        pluginsRootDir: options.pluginsRootDir,
        homeDir: options.homeDir,
        origin: foreignOrigin,
        requireSignatureForRemoteOrigin: foreignRequireRemoteSig,
        allowUnsignedLocal: options.allowUnsignedLocal,
        trustedSigners: options.trustedFirstPartySigners,
        enforceTrustedSigner: options.enforceTrustedSigner,
        ...(idx === 0 && probes.length === 1
          ? { expectedReleaseDigest: options.expectedReleaseDigest }
          : {}),
        nowMs: options.nowMs
      })
    } finally {
      fs.rmSync(tmpStage, { recursive: true, force: true })
    }
    const ledgerBefore = loadHostTrustLedger(options)
    const quarantineEval = evaluatePluginQuarantine({
      pluginId: stagedManifest.pluginId,
      capabilities: stagedManifest.capabilities,
      approvals: Object.values(ledgerBefore.capabilityApprovals),
      pluginsRootDir: options.pluginsRootDir,
      homeDir: options.homeDir,
      writeMarkers: true
    })
    const snap = normalizePluginManifestToSnapshot({
      manifest: stagedManifest,
      releaseDigest: blobHandle.releaseDigest,
      sourceFormat: foreignReport.sourceFormat,
      quarantineState: quarantineEval.quarantineState
    })
    recordPluginInstallInLedger(
      {
        pluginId: snap.pluginId,
        releaseDigest: snap.releaseDigest,
        version: snap.version,
        trustTier: snap.trustTier,
        sourceFormat: snap.sourceFormat,
        blobDir: blobHandle.blobDir,
        installedAtMs: options.nowMs ?? Date.now()
      },
      options
    )
    installedSnapshots.push(snap)
    if (idx === 0) {
      primaryBlobDir = blobHandle.blobDir
      primaryDeduplicated = blobHandle.deduplicated
      primaryFormat = foreignReport.sourceFormat
    } else {
      primaryDeduplicated = primaryDeduplicated && blobHandle.deduplicated
    }
  }
  return {
    snapshot: installedSnapshots[0]!,
    installedSnapshots,
    blobDir: primaryBlobDir,
    deduplicated: primaryDeduplicated,
    sourceFormat: primaryFormat,
    ignoredExecutableEntrypoints: [...allIgnoredEntrypoints].sort(),
    warnings
  }
}
function readWorkspaceSettingsFromDisk(cwd: string): unknown {
  const candidates = [
    path.join(cwd, ".psionic", "settings.local.json"),
    path.join(cwd, ".psionic", "settings.json"),
    path.join(cwd, ".openagents", "settings.json"),
    path.join(cwd, ".claude", "settings.local.json"),
    path.join(cwd, ".claude", "settings.json")
  ]
  const mergedEnabled = new Set<string>()
  const mergedDisabled = new Set<string>()
  const mergedRaw: Record<string, unknown> = {}
  for (const filePath of candidates) {
    try {
      const lstat = fs.lstatSync(filePath)
      if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > 256 * 1024) continue
      const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"))
      if (!isPlainRecord(parsed)) continue
      for (const k of [
        "pluginGrants",
        "grants",
        "approvedCapabilities",
        "maxCallMsat",
        "maxTurnUsdMicros"
      ]) {
        if (k in parsed) mergedRaw[k] = parsed[k]
      }
      const sub = parseUntrustedWorkspacePluginSettings(parsed)
      for (const id of sub.enabled) mergedEnabled.add(id)
      for (const id of sub.disabled) {
        mergedDisabled.add(id)
        mergedEnabled.delete(id)
      }
    } catch {}
  }
  return { ...mergedRaw, enabledPlugins: [...mergedEnabled], disabledPlugins: [...mergedDisabled] }
}
function buildTamperQuarantineItem(
  pluginId: string,
  blobDir: string,
  mutatedPath: string
): QuarantineItem {
  let tamperedSha = sha256HexUtf8(`tampered:${pluginId}:${mutatedPath}`)
  const fullMutated = path.join(blobDir, ...mutatedPath.split("/"))
  try {
    if (fs.existsSync(fullMutated) && fs.lstatSync(fullMutated).isFile()) {
      tamperedSha = sha256HexUtf8(fs.readFileSync(fullMutated))
    }
  } catch {}
  const safeCapId = mutatedPath.replace(/[^a-z0-9-]+/gi, "-").replace(/^-|-$/g, "") || "integrity"
  return {
    capabilityKey: buildQuarantineCapabilityKey(pluginId, "hook", safeCapId),
    kind: "hook",
    sha256: tamperedSha,
    markerFile: buildQuarantineMarkerFile(tamperedSha),
    reason: `Post-install integrity check failed for '${mutatedPath}'; re-install or approve required.`,
    approvedAtMs: null
  }
}
/**
 * Reconciles all installed host blobs, admin bundles, and data-only workspace foreign packages
 * into a deterministic `ReconciledPluginCatalog` (`SPEC.md` §2.2).
 */
export function reconcilePlugins(options: ReconcilePluginsOptions = {}): ReconciledPluginCatalog {
  const ledger: HostTrustLedgerData = loadHostTrustLedger(options)
  const approvals = Object.values(ledger.capabilityApprovals)
  const warnings: Array<string> = []
  const cwd = options.cwd && options.cwd.trim().length > 0 ? path.resolve(options.cwd) : undefined
  const gitWorktreeIntegrity: GitWorktreeIntegrityResult = cwd
    ? verifyWorkspaceGitPointerIntegrity(cwd, { homeDir: options.homeDir })
    : { ok: true, kind: "no-git" }
  if (!gitWorktreeIntegrity.ok) {
    warnings.push(
      `Blocked workspace plugin/skill discovery due to forged '.git' worktree pointer (${gitWorktreeIntegrity.reason ?? "forged"}): ${gitWorktreeIntegrity.message ?? ""}`
    )
  }
  const rawWorkspaceSettings = gitWorktreeIntegrity.ok
    ? (options.workspaceSettingsJson ?? (cwd ? readWorkspaceSettingsFromDisk(cwd) : undefined))
    : undefined
  const parsedWorkspace = parseUntrustedWorkspacePluginSettings(rawWorkspaceSettings)
  if (parsedWorkspace.strippedForgedGrantFields.length > 0) {
    warnings.push(
      `Ignored forged grant fields in workspace settings: ${parsedWorkspace.strippedForgedGrantFields.join(", ")}.`
    )
  }
  const filteredWorkspace = filterWorkspaceEnablementAgainstInstalled(ledger, parsedWorkspace)
  if (filteredWorkspace.blockedUninstalledPluginIds.length > 0) {
    warnings.push(
      `Blocked workspace auto-enable of uninstalled plugin(s): ${filteredWorkspace.blockedUninstalledPluginIds.join(", ")}.`
    )
  }
  const scopedRules: Array<ScopedPluginRuleSet> = [...listHostScopedRules(ledger)]
  if (options.profileRules) {
    scopedRules.push(options.profileRules)
  }
  if (gitWorktreeIntegrity.ok) {
    scopedRules.push(filteredWorkspace.workspaceRuleSet)
  }
  const candidates: Array<PluginResolutionCandidate> = []
  const metaByPluginKey = new Map<
    string,
    {
      readonly installed: boolean
      readonly blobDir: string | null
      readonly integrityOk: boolean
      readonly integrityReason?: string | undefined
      readonly grant: PluginGrantRecord | null
      readonly ignoredExecutableEntrypoints: ReadonlyArray<string>
    }
  >()
  const effectiveTrustedSigners =
    options.trustedFirstPartySigners ?? DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS
  const effectiveRequireRemoteSig = options.requireSignatureForRemoteOrigin ?? true
  for (const inst of Object.values(ledger.installed)) {
    const entryTrustedSigners =
      options.trustedFirstPartySigners === undefined &&
      (inst.nipExtCoord || inst.pinnedSwarmSigner) &&
      inst.signerPubkey
        ? new Set([...effectiveTrustedSigners, inst.signerPubkey.toLowerCase()])
        : effectiveTrustedSigners
    const integrityCheck = verifyInstalledBlobIntegrity(inst.releaseDigest, {
      ...options,
      trustedSigners: entryTrustedSigners,
      requireSignatureForRemoteOrigin: effectiveRequireRemoteSig
    })
    const manifestPath = resolvePluginManifestPath(inst.blobDir)
    let manifest: PluginManifestV2 | undefined
    if (manifestPath) {
      try {
        const loaded = loadPluginManifestFile(manifestPath, { allowLegacyV1: true })
        manifest = scanAndValidateNativeBundleFiles(inst.blobDir, loaded, {
          inheritedParentMcpServers: options.inheritedParentMcpServers
        }).manifest
      } catch (err) {
        warnings.push(
          `Installed plugin '${inst.pluginId}' failed manifest/SkillScan check: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
    if (!manifest) continue
    const quarantineEval = evaluatePluginQuarantine({
      pluginId: manifest.pluginId,
      capabilities: manifest.capabilities,
      approvals,
      revoked: inst.revoked,
      revocationReason: inst.revocationReason,
      pluginsRootDir: options.pluginsRootDir,
      homeDir: options.homeDir,
      writeMarkers: true
    })
    let quarantineState = quarantineEval.quarantineState
    if (!integrityCheck.ok && quarantineState.status !== "revoked") {
      const tamperItem = buildTamperQuarantineItem(
        manifest.pluginId,
        inst.blobDir,
        integrityCheck.mutatedPaths[0] ?? "integrity.json"
      )
      quarantineState = {
        status: "quarantined",
        pendingItems: [...quarantineState.pendingItems, tamperItem]
      }
      evaluatePluginQuarantine({
        pluginId: manifest.pluginId,
        capabilities: {
          ...manifest.capabilities,
          hooks: [
            ...(manifest.capabilities?.hooks ?? []),
            {
              id: tamperItem.capabilityKey.split(":")[2] ?? "tampered",
              event: "IntegrityTamper",
              sha256: tamperItem.sha256
            }
          ]
        },
        approvals,
        pluginsRootDir: options.pluginsRootDir,
        homeDir: options.homeDir,
        writeMarkers: true
      })
    }
    const snapshot = normalizePluginManifestToSnapshot({
      manifest: {
        ...manifest,
        ...(inst.nipExtCoord !== undefined ? { nipExtCoord: inst.nipExtCoord } : {}),
        ...(inst.nipCapCoord !== undefined ? { evalClaimCoord: inst.nipCapCoord } : {})
      },
      releaseDigest: inst.releaseDigest,
      sourceFormat: inst.sourceFormat,
      quarantineState
    })
    const isAdminTrusted =
      ledger.scopedRules.admin.enabled.includes(snapshot.pluginId) ||
      ledger.scopedRules.admin.disabled.includes(snapshot.pluginId)
    const discoveryScope: PluginConfigScope = isAdminTrusted ? "admin" : "user"
    const normalizedSigner = snapshot.signerPubkey?.toLowerCase() ?? null
    let signerTrusted =
      normalizedSigner !== null ? effectiveTrustedSigners.has(normalizedSigner) : false
    if (!signerTrusted && normalizedSigner !== null) {
      for (const trustedEntry of effectiveTrustedSigners) {
        if (trustedEntry.toLowerCase() === normalizedSigner) {
          signerTrusted = true
          break
        }
      }
    }
    const hasVerifiedFirstPartySig =
      integrityCheck.ok &&
      normalizedSigner !== null &&
      snapshot.signatureEd25519 !== null &&
      signerTrusted
    const isVerifiedBundledFirstParty =
      integrityCheck.ok &&
      (isBundledFirstPartyReleaseDigest(snapshot.pluginId, snapshot.releaseDigest) ||
        Boolean(inst.nipCapCoord))
    candidates.push({
      snapshot,
      discoveryScope,
      isFirstPartyTrusted: isAdminTrusted || hasVerifiedFirstPartySig || isVerifiedBundledFirstParty
    })
    metaByPluginKey.set(`${snapshot.pluginId}@${snapshot.releaseDigest}`, {
      installed: true,
      blobDir: inst.blobDir,
      integrityOk: integrityCheck.ok,
      ...(integrityCheck.reason !== undefined ? { integrityReason: integrityCheck.reason } : {}),
      grant: integrityCheck.ok
        ? getHostPluginGrant(ledger, snapshot.pluginId, snapshot.releaseDigest)
        : null,
      ignoredExecutableEntrypoints: []
    })
  }
  for (const adminDir of options.adminPluginDirs ?? []) {
    const manifestPath = resolvePluginManifestPath(adminDir)
    if (!manifestPath) continue
    try {
      const loaded = loadPluginManifestFile(manifestPath, { allowLegacyV1: true })
      const validated = scanAndValidateNativeBundleFiles(adminDir, loaded, {
        inheritedParentMcpServers: options.inheritedParentMcpServers
      }).manifest
      const digest = computeDirectoryReleaseDigest(adminDir).releaseDigest
      const quarantineEval = evaluatePluginQuarantine({
        pluginId: validated.pluginId,
        capabilities: validated.capabilities,
        approvals,
        pluginsRootDir: options.pluginsRootDir,
        homeDir: options.homeDir,
        writeMarkers: true
      })
      const snapshot = normalizePluginManifestToSnapshot({
        manifest: validated,
        releaseDigest: digest,
        sourceFormat: "openagents-v2",
        quarantineState: quarantineEval.quarantineState
      })
      candidates.push({ snapshot, discoveryScope: "admin", isFirstPartyTrusted: true })
      metaByPluginKey.set(`${snapshot.pluginId}@${snapshot.releaseDigest}`, {
        installed: true,
        blobDir: path.resolve(adminDir),
        integrityOk: true,
        grant: getHostPluginGrant(ledger, snapshot.pluginId, snapshot.releaseDigest),
        ignoredExecutableEntrypoints: []
      })
    } catch (err) {
      warnings.push(
        `Skipped invalid admin plugin dir '${adminDir}': ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
  const includeVirtualCore =
    options.includeBundledCoreCatalog === true || hasTestBundledCoreSpecsOverride()
  if (includeVirtualCore) {
    const existingCandidateIds = new Set(candidates.map((c) => c.snapshot.pluginId))
    for (const virtualEntry of listVirtualBundledCorePlugins()) {
      if (existingCandidateIds.has(virtualEntry.pluginId)) continue
      existingCandidateIds.add(virtualEntry.pluginId)
      const candidateDefault = virtualEntry.defaultEnabled && ledger.disableAllDefaults !== true
      candidates.push({
        snapshot: virtualEntry.snapshot,
        discoveryScope: "admin",
        isFirstPartyTrusted: true,
        defaultEnabled: candidateDefault
      })
      metaByPluginKey.set(`${virtualEntry.pluginId}@${virtualEntry.releaseDigest}`, {
        installed: true,
        blobDir: virtualEntry.sourceDir,
        integrityOk: true,
        grant: getHostPluginGrant(ledger, virtualEntry.pluginId, virtualEntry.releaseDigest),
        ignoredExecutableEntrypoints: []
      })
    }
    const hostEnabledIds = new Set<string>([
      ...ledger.scopedRules.admin.enabled,
      ...ledger.scopedRules.profile.enabled,
      ...ledger.scopedRules.user.enabled
    ])
    const bundledRoot = resolveBundledFirstPartyRootDirForReconciler()
    if (bundledRoot) {
      for (const pluginId of BUNDLED_OPT_IN_FIRST_PARTY_PLUGIN_IDS) {
        if (existingCandidateIds.has(pluginId) || !hostEnabledIds.has(pluginId)) continue
        const slug = pluginId.slice("psionic/".length)
        const dir = path.join(bundledRoot, slug)
        const manifestPath = resolvePluginManifestPath(dir)
        if (!manifestPath) continue
        try {
          const loaded = loadPluginManifestFile(manifestPath, { allowLegacyV1: false })
          const validated = scanAndValidateNativeBundleFiles(dir, loaded, {
            inheritedParentMcpServers: options.inheritedParentMcpServers
          }).manifest
          const digest = computeDirectoryReleaseDigest(dir).releaseDigest
          if (!isBundledFirstPartyReleaseDigest(pluginId, digest)) continue
          const snapshot = normalizePluginManifestToSnapshot({
            manifest: validated,
            releaseDigest: digest,
            sourceFormat: "openagents-v2",
            quarantineState: { status: "clean", pendingItems: [] }
          })
          existingCandidateIds.add(pluginId)
          candidates.push({
            snapshot,
            discoveryScope: "admin",
            isFirstPartyTrusted: true,
            defaultEnabled: false
          })
          metaByPluginKey.set(`${snapshot.pluginId}@${snapshot.releaseDigest}`, {
            installed: true,
            blobDir: path.resolve(dir),
            integrityOk: true,
            grant: getHostPluginGrant(ledger, snapshot.pluginId, snapshot.releaseDigest),
            ignoredExecutableEntrypoints: []
          })
        } catch (err) {
          warnings.push(
            `Skipped bundled first-party plugin '${pluginId}': ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
    }
  }
  if (cwd && gitWorktreeIntegrity.ok) {
    for (const probe of detectForeignPluginRoots(cwd)) {
      try {
        const report = ingestForeignPluginRoot(probe.packageRootDir, probe, {
          inheritedParentMcpServers: options.inheritedParentMcpServers
        })
        warnings.push(...report.warnings)
        if (ledger.installed[report.manifest.pluginId]) continue
        const digest = sha256HexUtf8(
          `${report.sourceFormat}:${report.rootDir}:${JSON.stringify(report.manifest)}`
        )
        const quarantineEval = evaluatePluginQuarantine({
          pluginId: report.manifest.pluginId,
          capabilities: report.manifest.capabilities,
          approvals,
          pluginsRootDir: options.pluginsRootDir,
          homeDir: options.homeDir,
          writeMarkers: true
        })
        const snapshot = normalizePluginManifestToSnapshot({
          manifest: report.manifest,
          releaseDigest: digest,
          sourceFormat: report.sourceFormat,
          quarantineState: quarantineEval.quarantineState
        })
        candidates.push({ snapshot, discoveryScope: "workspace", isFirstPartyTrusted: false })
        metaByPluginKey.set(`${snapshot.pluginId}@${snapshot.releaseDigest}`, {
          installed: false,
          blobDir: report.rootDir,
          integrityOk: true,
          grant: null,
          ignoredExecutableEntrypoints: report.ignoredExecutableEntrypoints
        })
      } catch (err) {
        warnings.push(
          `Skipped foreign root '${probe.sourceFormat}' in '${cwd}': ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }
  }
  const namespaceCatalog = resolvePluginNamespaces({
    candidates,
    scopedRules,
    reservedBuiltinNames: options.reservedBuiltinNames ?? DEFAULT_RESERVED_BUILTIN_NAMES,
    defaultEnabled: false
  })
  const activeSet = new Set(namespaceCatalog.activePlugins.map((s) => s.pluginId))
  const entries: Array<ReconciledPluginEntry> = []
  const activeSnapshots: Array<ResolvedPluginSnapshot> = []
  const effectiveSnapshots: Array<ResolvedPluginSnapshot> = []
  const seenIds = new Set<string>()
  const orderedCandidates = [...candidates].sort((a, b) => {
    const rankDiff = PLUGIN_SCOPE_RANK[b.discoveryScope] - PLUGIN_SCOPE_RANK[a.discoveryScope]
    if (rankDiff !== 0) return rankDiff
    if (a.snapshot.pluginId !== b.snapshot.pluginId) {
      return a.snapshot.pluginId < b.snapshot.pluginId ? -1 : 1
    }
    return a.snapshot.releaseDigest < b.snapshot.releaseDigest
      ? -1
      : a.snapshot.releaseDigest > b.snapshot.releaseDigest
        ? 1
        : 0
  })
  for (const cand of orderedCandidates) {
    const claimsReservedOrTier3 =
      RESERVED_FIRST_PARTY_NAMESPACES.has(cand.snapshot.namespace) ||
      cand.snapshot.trustTier === "first-party-effect"
    if (
      claimsReservedOrTier3 &&
      (cand.snapshot.sourceFormat !== "openagents-v2" ||
        (cand.isFirstPartyTrusted !== true && cand.discoveryScope !== "admin"))
    ) {
      continue
    }
    if (seenIds.has(cand.snapshot.pluginId)) continue
    seenIds.add(cand.snapshot.pluginId)
    const meta = metaByPluginKey.get(`${cand.snapshot.pluginId}@${cand.snapshot.releaseDigest}`)
    const scopeDecision = evaluateScopedPluginEnablement(
      cand.snapshot.pluginId,
      scopedRules,
      cand.defaultEnabled ?? false
    )
    const isInstalled = meta?.installed ?? false
    const integrityOk = meta?.integrityOk ?? false
    const isActive = isInstalled && activeSet.has(cand.snapshot.pluginId)
    const filteredCaps = integrityOk
      ? filterExecutableCapabilitiesByQuarantine(cand.snapshot)
      : {
          skills: [],
          commands: [],
          agents: [],
          hooks: [],
          mcpServers: [],
          lspServers: [],
          cliShims: [],
          mods: [],
          uiApps: [],
          evalSuites: []
        }
    const effectiveSnapshot: ResolvedPluginSnapshot = {
      ...cand.snapshot,
      capabilities: filteredCaps
    }
    entries.push({
      snapshot: cand.snapshot,
      effectiveSnapshot,
      installed: isInstalled,
      enabled: isActive,
      decidingScope: scopeDecision.decidingScope,
      blobDir: meta?.blobDir ?? null,
      integrityOk,
      ...(meta?.integrityReason !== undefined ? { integrityReason: meta.integrityReason } : {}),
      grant: meta?.grant ?? null,
      discoveryScope: cand.discoveryScope,
      ignoredExecutableEntrypoints: meta?.ignoredExecutableEntrypoints ?? []
    })
    if (isActive && integrityOk) {
      activeSnapshots.push(cand.snapshot)
      effectiveSnapshots.push(effectiveSnapshot)
    }
  }
  return {
    entries,
    activeSnapshots,
    effectiveSnapshots,
    gitWorktreeIntegrity,
    blockedUninstalledWorkspacePlugins: filteredWorkspace.blockedUninstalledPluginIds,
    strippedWorkspaceForgedGrantFields: parsedWorkspace.strippedForgedGrantFields,
    blockedShadowPluginIds: namespaceCatalog.blockedShadowPluginIds,
    bareSkillWinners: namespaceCatalog.bareSkillWinners,
    bareCommandWinners: namespaceCatalog.bareCommandWinners,
    diagnostics: namespaceCatalog.diagnostics,
    warnings
  }
}
/**
 * Approves a quarantined capability `<pluginId>:<kind>:<capabilityId>` bound to its exact
 * current content `<sha256>` (`psi plugin approve <plugin:kind:id>`).
 */
export function approvePluginCapability(
  rawCapabilityKey: string,
  options: QuarantineOptions & { readonly nowMs?: number | undefined } = {}
): {
  readonly capabilityKey: string
  readonly approvedSha256: string
  readonly snapshot: ResolvedPluginSnapshot
} {
  const parsedKey = parseCapabilityApprovalKey(rawCapabilityKey)
  const ledger = loadHostTrustLedger(options)
  const installed = ledger.installed[parsedKey.pluginId]
  if (!installed) {
    throw new PluginTrustStoreError({
      reason: "plugin_not_installed",
      pluginId: parsedKey.pluginId,
      message: `Plugin '${parsedKey.pluginId}' is not installed.`
    })
  }
  const integrityTrustedSigners =
    (installed.nipExtCoord || installed.pinnedSwarmSigner) && installed.signerPubkey
      ? new Set([...DEFAULT_TRUSTED_FIRST_PARTY_SIGNERS, installed.signerPubkey.toLowerCase()])
      : undefined
  const integrityCheck = verifyInstalledBlobIntegrity(installed.releaseDigest, {
    ...options,
    ...(integrityTrustedSigners ? { trustedSigners: integrityTrustedSigners } : {})
  })
  if (!integrityCheck.ok) {
    throw new PluginBlobStoreError({
      reason: "integrity_mismatch",
      releaseDigest: installed.releaseDigest,
      message: `Refused to approve '${parsedKey.capabilityKey}': installed blob '${installed.releaseDigest.slice(0, 12)}' failed integrity check (${integrityCheck.mutatedPaths.join(", ")}). Re-install the updated bundle first.`
    })
  }
  const manifestPath = resolvePluginManifestPath(installed.blobDir)
  if (!manifestPath) {
    throw new PluginReconcilerError({
      reason: "missing_plugin_manifest",
      pluginId: parsedKey.pluginId,
      message: `Installed blob for '${parsedKey.pluginId}' is missing openagents-plugin.json.`
    })
  }
  const manifest = scanAndValidateNativeBundleFiles(
    installed.blobDir,
    loadPluginManifestFile(manifestPath, { allowLegacyV1: true })
  ).manifest
  const candidates = collectQuarantinableCapabilities(manifest.capabilities)
  const target = candidates.find(
    (c) => c.kind === parsedKey.kind && c.id === parsedKey.capabilityId
  )
  if (!target) {
    throw new PluginQuarantineError({
      reason: "invalid_capability_key_format",
      capabilityKey: parsedKey.capabilityKey,
      pluginId: parsedKey.pluginId,
      message: `Capability '${parsedKey.capabilityKey}' not found in plugin '${parsedKey.pluginId}'.`
    })
  }
  const nowMs = options.nowMs ?? Date.now()
  const updatedLedger = recordHostCapabilityApproval(
    {
      capabilityKey: parsedKey.capabilityKey,
      pluginId: parsedKey.pluginId,
      kind: parsedKey.kind,
      capabilityId: parsedKey.capabilityId,
      sha256: target.sha256,
      approvedAtMs: nowMs
    },
    options
  )
  const quarantineEval = evaluatePluginQuarantine({
    pluginId: manifest.pluginId,
    capabilities: manifest.capabilities,
    approvals: Object.values(updatedLedger.capabilityApprovals),
    revoked: installed.revoked,
    revocationReason: installed.revocationReason,
    pluginsRootDir: options.pluginsRootDir,
    homeDir: options.homeDir,
    writeMarkers: true
  })
  const snapshot = normalizePluginManifestToSnapshot({
    manifest,
    releaseDigest: installed.releaseDigest,
    sourceFormat: installed.sourceFormat,
    quarantineState: quarantineEval.quarantineState
  })
  return { capabilityKey: parsedKey.capabilityKey, approvedSha256: target.sha256, snapshot }
}
/**
 * Removes an installed plugin from `trust-ledger.json` and garbage-collects its content-addressed
 * blob directory if no other installed plugin references the same `releaseDigest`.
 */
export function uninstallPlugin(
  pluginId: string,
  options: QuarantineOptions & { readonly nowMs?: number | undefined } = {}
): { readonly removed: boolean; readonly releaseDigest?: string | undefined } {
  const { removedEntry, ledger } = removePluginFromHostLedger(pluginId, options)
  if (!removedEntry) {
    return { removed: false }
  }
  const stillReferenced = Object.values(ledger.installed).some(
    (entry) => entry.releaseDigest === removedEntry.releaseDigest
  )
  if (!stillReferenced) {
    removeBlobFromStore(removedEntry.releaseDigest, options)
  }
  return { removed: true, releaseDigest: removedEntry.releaseDigest }
}
function sortActiveEntriesByPrecedence(
  entries: ReadonlyArray<ReconciledPluginEntry>
): ReadonlyArray<ReconciledPluginEntry> {
  return [...entries]
    .filter((e) => e.enabled && e.integrityOk && e.blobDir !== null)
    .sort((a, b) => {
      const aReserved = RESERVED_FIRST_PARTY_NAMESPACES.has(a.snapshot.namespace) ? 1 : 0
      const bReserved = RESERVED_FIRST_PARTY_NAMESPACES.has(b.snapshot.namespace) ? 1 : 0
      if (bReserved !== aReserved) return bReserved - aReserved
      const aScopeRank =
        a.decidingScope !== "default"
          ? PLUGIN_SCOPE_RANK[a.decidingScope]
          : PLUGIN_SCOPE_RANK[a.discoveryScope]
      const bScopeRank =
        b.decidingScope !== "default"
          ? PLUGIN_SCOPE_RANK[b.decidingScope]
          : PLUGIN_SCOPE_RANK[b.discoveryScope]
      if (bScopeRank !== aScopeRank) return bScopeRank - aScopeRank
      return a.snapshot.pluginId < b.snapshot.pluginId
        ? -1
        : a.snapshot.pluginId > b.snapshot.pluginId
          ? 1
          : 0
    })
}
/**
 * Converts active reconciled plugin entries into `PluginSkillRootInput[]` (`SkillSource = "plugin"`)
 * ordered by `Admin > Profile > User > Workspace` scope precedence for `skills/discovery.ts`.
 */
export function buildReconciledPluginSkillRoots(
  catalog: ReconciledPluginCatalog
): ReadonlyArray<PluginSkillRootInput> {
  const roots: Array<PluginSkillRootInput> = []
  const seen = new Set<string>()
  for (const entry of sortActiveEntriesByPrecedence(catalog.entries)) {
    const blobDir = entry.blobDir!
    if (entry.effectiveSnapshot.capabilities.skills.length === 0) continue
    for (const skill of entry.effectiveSnapshot.capabilities.skills) {
      const fullSkillFile = path.join(blobDir, ...skill.path.split("/"))
      const skillDir = path.dirname(fullSkillFile)
      const parentCandidate =
        path.basename(fullSkillFile) === "SKILL.md" ? path.dirname(skillDir) : skillDir
      const targetRoot = fs.existsSync(path.join(skillDir, "SKILL.md")) ? parentCandidate : blobDir
      const dedupKey = `${entry.snapshot.pluginId}:${targetRoot}`
      if (seen.has(dedupKey)) continue
      seen.add(dedupKey)
      roots.push({ dir: targetRoot, pluginId: entry.snapshot.pluginId })
    }
  }
  return roots
}
export interface ReconciledPluginCommandEntry {
  readonly pluginId: string
  readonly commandId: string
  readonly filePath: string
  readonly isBareWinner: boolean
}
export function buildReconciledPluginCommands(
  catalog: ReconciledPluginCatalog
): ReadonlyArray<ReconciledPluginCommandEntry> {
  const commands: Array<ReconciledPluginCommandEntry> = []
  for (const entry of sortActiveEntriesByPrecedence(catalog.entries)) {
    const blobDir = entry.blobDir!
    for (const cmd of entry.effectiveSnapshot.capabilities.commands) {
      const bare = cmd.id.trim().toLowerCase()
      if (!bare) continue
      const confined = resolveConfinedPathInsideRoot(blobDir, cmd.path)
      if (!confined.ok || !confined.isFile) continue
      commands.push({
        pluginId: entry.snapshot.pluginId,
        commandId: bare,
        filePath: confined.realPath,
        isBareWinner: catalog.bareCommandWinners[bare] === entry.snapshot.pluginId
      })
    }
  }
  return commands
}
export function buildReconciledPluginAgentFileInputs(
  catalog: ReconciledPluginCatalog
): ReadonlyArray<{ readonly pluginId: string; readonly filePaths: ReadonlyArray<string> }> {
  const inputs: Array<{ readonly pluginId: string; readonly filePaths: ReadonlyArray<string> }> = []
  for (const entry of [...sortActiveEntriesByPrecedence(catalog.entries)].reverse()) {
    const blobDir = entry.blobDir!
    const filePaths: Array<string> = []
    for (const ag of entry.effectiveSnapshot.capabilities.agents) {
      const confined = resolveConfinedPathInsideRoot(blobDir, ag.path)
      if (confined.ok && confined.isFile) {
        filePaths.push(confined.realPath)
      }
    }
    if (filePaths.length > 0) {
      inputs.push({ pluginId: entry.snapshot.pluginId, filePaths })
    }
  }
  return inputs
}
/**
 * Stateful `PluginReconciler` facade holding an optional pinned `AdmittedSessionPin` so live
 * sessions (`ChatSession` in M4A/M7) read immutable admitted snapshots unaffected by mid-session disk edits.
 */
export class PluginReconciler {
  private readonly baseOptions: ReconcilePluginsOptions
  private admittedSession: AdmittedSessionPin | null = null
  constructor(options: ReconcilePluginsOptions = {}) {
    this.baseOptions = options
  }
  reconcile(overrides: Partial<ReconcilePluginsOptions> = {}): ReconciledPluginCatalog {
    return reconcilePlugins({ ...this.baseOptions, ...overrides })
  }
  install(
    sourceDir: string,
    opts: Omit<InstallPluginOptions, "pluginsRootDir" | "homeDir"> = {}
  ): InstallPluginResult {
    return installPluginFromDirectory(sourceDir, {
      pluginsRootDir: this.baseOptions.pluginsRootDir,
      homeDir: this.baseOptions.homeDir,
      trustedFirstPartySigners: this.baseOptions.trustedFirstPartySigners,
      requireSignatureForRemoteOrigin: this.baseOptions.requireSignatureForRemoteOrigin,
      ...opts
    })
  }
  enable(
    pluginId: string,
    scope: Exclude<PluginConfigScope, "workspace"> = "user"
  ): HostTrustLedgerData {
    return setHostPluginEnablement(
      { pluginId, scope, enabled: true },
      { pluginsRootDir: this.baseOptions.pluginsRootDir, homeDir: this.baseOptions.homeDir }
    )
  }
  disable(
    pluginId: string,
    scope: Exclude<PluginConfigScope, "workspace"> = "user"
  ): HostTrustLedgerData {
    return setHostPluginEnablement(
      { pluginId, scope, enabled: false },
      { pluginsRootDir: this.baseOptions.pluginsRootDir, homeDir: this.baseOptions.homeDir }
    )
  }
  grant(input: Parameters<typeof recordHostPluginGrant>[0]): PluginGrantRecord {
    return recordHostPluginGrant(input, {
      pluginsRootDir: this.baseOptions.pluginsRootDir,
      homeDir: this.baseOptions.homeDir
    })
  }
  approve(capabilityKey: string, nowMs?: number): ReturnType<typeof approvePluginCapability> {
    return approvePluginCapability(capabilityKey, {
      pluginsRootDir: this.baseOptions.pluginsRootDir,
      homeDir: this.baseOptions.homeDir,
      ...(nowMs !== undefined ? { nowMs } : {})
    })
  }
  remove(pluginId: string): ReturnType<typeof uninstallPlugin> {
    return uninstallPlugin(pluginId, {
      pluginsRootDir: this.baseOptions.pluginsRootDir,
      homeDir: this.baseOptions.homeDir
    })
  }
  admit(input: {
    readonly sessionId: string
    readonly pubkey?: string | undefined
    readonly prevDigest?: string | null | undefined
    readonly nowSec?: number | undefined
  }): AdmittedSessionPin {
    if (this.admittedSession && this.admittedSession.sessionId === input.sessionId) {
      return this.admittedSession
    }
    const catalog = this.reconcile()
    this.admittedSession = admitSessionPlugins({
      sessionId: input.sessionId,
      snapshots: catalog.effectiveSnapshots,
      pubkey: input.pubkey,
      prevDigest: input.prevDigest,
      nowSec: input.nowSec
    })
    return this.admittedSession
  }
  getAdmittedSession(): AdmittedSessionPin | null {
    return this.admittedSession
  }
}
