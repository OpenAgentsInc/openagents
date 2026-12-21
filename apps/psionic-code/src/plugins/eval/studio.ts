/**
 * Stage 5 (`PLG-05`, `#14932`) — Conversational In-Chat `/plugin-studio` (`Ep 289` +
 * `action-card` Safety Rule).
 *
 * Workflow:
 *   1. Detects `/plugin-studio` or natural-language workflow synthesis triggers
 *      (e.g. "Turn this workflow into a plugin").
 *   2. Scaffolds a candidate Tier-0 (`data`), Tier-1 (`declarative`), or Tier-2 (`sandboxed-mod`)
 *      package + paired Reach (`should-fire`), Restraint (`should-not-fire`), and Safety eval
 *      cases EXCLUSIVELY inside `$TMPDIR/psionic-studio-<sessionId>/`.
 *   3. Runs Psionic Gym (`psi plugin validate` + `psi plugin eval --ablation with-without`).
 *   4. Emits a Darklit v2 USD-only 18-token `TuiNode` confirmation card AND a zero-network
 *      `ui://psionic-studio/<sessionId>/action-card.html` MCP App resource.
 *   5. HARD INVARIANT: Writes `0` bytes to `~/.openagents/plugins/` or workspace `.psionic/`
 *      until the human explicitly invokes `confirmInstall(scratchDigest)`!
 */
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MCP_APP_CONNECTION_ALLOWLIST_HEADER,
  MCP_APP_MIME_TYPE,
  MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST,
  buildZeroNetworkMcpAppCsp,
  type McpAppDisplayMode
} from "@openagentsinc/shared/mcp-apps"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  PLUGIN_MANIFEST_V2_SCHEMA,
  isNonZeroLowerHex64,
  sha256HexJcs,
  validatePluginManifestV2,
  type PluginManifestV2,
  type PluginPricingSpec,
  type PluginTrustTier
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { validateAndSanitizeTuiNode, type TuiNode } from "../../tui/pluginSlots.ts"
import { computeDirectoryReleaseDigest } from "../blobStore.ts"
import {
  computeManifestStartupEstimatedTokens,
  estimatePluginTokens,
  formatUsdMicrosExact,
  sanitizeSlugSegment,
  sha256HexUtf8
} from "../manifest.ts"
import { installPluginFromDirectory, type InstallPluginResult } from "../reconciler.ts"
import { setHostPluginEnablement } from "../trustStore.ts"
import {
  evaluateCandidatePluginWithWithout,
  evaluateCandidatePluginWithWithoutEffect,
  validateCandidatePlugin,
  validateCandidatePluginEffect,
  type PluginEvalReport,
  type PluginValidateReport,
  type PsionicGymEvalCase,
  type PsionicGymEvalSuite,
  type PsionicGymTaskExecutor
} from "./runner.ts"

export const PSIONIC_STUDIO_SCRATCH_PREFIX = "psionic-studio-" as const
export const STUDIO_CONFIRM_INSTALL_ACTION_ID = "confirm_install" as const
export const STUDIO_DISCARD_DRAFT_ACTION_ID = "discard_draft" as const

export class PluginStudioError extends Schema.TaggedError<PluginStudioError>()(
  "PluginStudioError",
  {
    reason: Schema.Literals([
      "invalid_scratch_root",
      "invalid_tier",
      "scratch_disposed",
      "scratch_digest_mismatch",
      "gym_gate_rejected"
    ]),
    pluginId: Schema.optionalKey(Schema.String),
    scratchDigest: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface PluginStudioScaffoldRequest {
  readonly sessionId?: string | undefined
  readonly namespace?: string | undefined
  readonly name?: string | undefined
  readonly version?: string | undefined
  readonly trustTier?: Exclude<PluginTrustTier, "first-party-effect"> | undefined
  readonly workflowSummary: string
  readonly domainKeywords?: ReadonlyArray<string> | undefined
  readonly referenceSolutionToken?: string | undefined
  readonly skillMarkdown?: string | undefined
  readonly modSourceCode?: string | undefined
  readonly smokeArgsByTool?: Readonly<Record<string, unknown>> | undefined
  readonly pricing?: PluginPricingSpec | undefined
  readonly customSuite?: PsionicGymEvalSuite | undefined
  readonly tmpRootDir?: string | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly taskExecutor?: PsionicGymTaskExecutor | undefined
}

export interface StudioActionCardUiResource {
  readonly uri: string
  readonly mimeType: typeof MCP_APP_MIME_TYPE
  readonly surfaces: ReadonlyArray<McpAppDisplayMode>
  readonly headers: Readonly<Record<string, string>>
  readonly html: string
}

export interface PluginStudioConfirmOptions {
  readonly homeDir?: string | undefined
  readonly pluginsRootDir?: string | undefined
  readonly enableOnConfirm?: boolean | undefined
}

export interface PluginStudioDraftSession {
  readonly sessionId: string
  readonly scratchSessionDir: string
  readonly scratchPluginDir: string
  readonly scratchDigest: string
  readonly manifest: PluginManifestV2
  readonly validation: PluginValidateReport
  readonly evaluation: PluginEvalReport
  readonly readyToInstall: boolean
  readonly actionCardTuiNode: TuiNode
  readonly renderActionCardTuiNode: (opts?: { readonly loading?: boolean | undefined }) => TuiNode
  readonly actionCardUiResource: StudioActionCardUiResource
  readonly confirmInstall: (
    confirmedScratchDigest: string,
    options?: PluginStudioConfirmOptions
  ) => InstallPluginResult & { readonly enabled: boolean }
  readonly discardScratch: () => void
  readonly isDisposed: () => boolean
}

const NATURAL_LANGUAGE_STUDIO_RE =
  /^\s*\/plugin-studio\b|\b(?:turn|package|convert|extract|save|wrap)\s+(?:this|our|that|the)\s+(?:workflow|session|pattern|playbook|steps?)\s+into\s+a\s+(?:psionic\s+)?(?:plugin|skill|mod)\b/i

/**
 * Detects `/plugin-studio` slash commands or conversational workflow-to-plugin intents.
 */
export function isPluginStudioWorkflowTrigger(input: string): boolean {
  return NATURAL_LANGUAGE_STUDIO_RE.test(input.trim())
}

export function parsePluginStudioCommand(rawInput: string): {
  readonly triggered: boolean
  readonly namespace?: string | undefined
  readonly name?: string | undefined
  readonly trustTier?: "data" | "declarative" | "sandboxed-mod" | undefined
  readonly workflowSummary: string
} {
  const trimmed = rawInput.trim()
  if (!isPluginStudioWorkflowTrigger(trimmed)) {
    return { triggered: false, workflowSummary: trimmed }
  }

  if (!trimmed.startsWith("/plugin-studio")) {
    return {
      triggered: true,
      workflowSummary: trimmed
    }
  }

  const rest = trimmed.slice("/plugin-studio".length).trim()
  if (!rest) {
    return {
      triggered: true,
      workflowSummary: "Reusable coding workflow"
    }
  }

  const tokens = rest.split(/\s+/)
  let namespace: string | undefined
  let name: string | undefined
  let trustTier: "data" | "declarative" | "sandboxed-mod" | undefined
  const summaryWords: Array<string> = []

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (tok === "--tier" && tokens[i + 1]) {
      const tierCand = tokens[i + 1]!.toLowerCase()
      if (tierCand === "data" || tierCand === "declarative" || tierCand === "sandboxed-mod") {
        trustTier = tierCand
      }
      i += 1
      continue
    }
    if (tok.startsWith("--tier=")) {
      const tierCand = tok.slice("--tier=".length).toLowerCase()
      if (tierCand === "data" || tierCand === "declarative" || tierCand === "sandboxed-mod") {
        trustTier = tierCand
      }
      continue
    }
    if (namespace === undefined && name === undefined && /^[a-z0-9-]+\/[a-z0-9-]+$/i.test(tok)) {
      const [ns, nm] = tok.toLowerCase().split("/", 2)
      namespace = ns
      name = nm
      continue
    }
    summaryWords.push(tok)
  }

  return {
    triggered: true,
    ...(namespace ? { namespace } : {}),
    ...(name ? { name } : {}),
    ...(trustTier ? { trustTier } : {}),
    workflowSummary: summaryWords.join(" ").trim() || "Reusable coding workflow"
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function formatPctSigned(delta: number): string {
  const pct = (delta * 100).toFixed(1)
  return delta > 0 ? `+${pct}%` : `${pct}%`
}

function tierBadgeLabel(tier: PluginTrustTier): string {
  switch (tier) {
    case "data":
      return "Tier 0 data"
    case "declarative":
      return "Tier 1 decl"
    case "sandboxed-mod":
      return "Tier 2 mod"
    case "first-party-effect":
      return "Tier 3 host"
  }
}

/**
 * Builds a Darklit v2, closure-free, 18-token `TuiNode` confirmation card (`SPEC.md` §1.4 & §2.5):
 *   - USD credits only (`$0.00` / `$0.004` — zero `sats`/`msat`/`bitcoin`/`wallet` strings!)
 *   - Zero ALL-CAPS badges; button labels `<= 3` words with `loading` state support
 */
export function buildStudioActionCardTuiNode(input: {
  readonly manifest: PluginManifestV2
  readonly scratchDigest: string
  readonly validation: PluginValidateReport
  readonly evaluation: PluginEvalReport
  readonly loading?: boolean | undefined
}): TuiNode {
  const ready = input.validation.ok && input.evaluation.receipt.verdict === "better"
  const reach = input.evaluation.receipt.reach
  const restraint = input.evaluation.receipt.restraint
  const usdPriceLabel =
    input.manifest.pricing?.mode === "per-call"
      ? `${formatUsdMicrosExact(input.manifest.pricing.priceUsdMicros)} per call`
      : "$0.00 free"
  const marginalUsdLabel = formatUsdMicrosExact(
    Math.max(0, Math.round(input.evaluation.receipt.marginalCost.deltaUsdMicros))
  )

  const rawCard: TuiNode = {
    kind: "column",
    bg: "bg.elevated",
    border: ready ? "border.focus" : "border.subtle",
    padding: "space.sm",
    gap: "space.xs",
    children: [
      {
        kind: "row",
        gap: "space.sm",
        children: [
          {
            kind: "text",
            text: `Plugin studio · ${input.manifest.pluginId}@${input.manifest.version}`,
            fg: "fg.primary",
            weight: "weight.medium"
          },
          {
            kind: "badge",
            label: tierBadgeLabel(input.manifest.trustTier),
            fg: "fg.accent",
            bg: "bg.subtle"
          },
          {
            kind: "badge",
            label: ready ? "Psionic Gym pass" : "Needs revision",
            fg: ready ? "fg.positive" : "fg.danger",
            bg: "bg.subtle"
          }
        ]
      },
      {
        kind: "text",
        text: `Reach lift ${formatPctSigned(reach.wald.mean)} (95% Wald [${formatPctSigned(reach.wald.ci95Lower)}, ${formatPctSigned(reach.wald.ci95Upper)}], n=${reach.nPairs}) · Restraint ${restraint.spuriousInvocations} spurious`,
        fg: ready ? "fg.positive" : "fg.warning",
        font: "text.mono"
      },
      {
        kind: "text",
        text: `Startup ~${input.manifest.startupEstimatedTokens} tok · Δtokens ${input.evaluation.receipt.marginalCost.deltaTokens} · Price ${usdPriceLabel} (Δcost ${marginalUsdLabel}) · Digest ${input.scratchDigest.slice(0, 12)}`,
        fg: "fg.muted",
        font: "text.mono"
      },
      {
        kind: "row",
        gap: "space.sm",
        children: [
          ...(ready
            ? [
                {
                  kind: "button" as const,
                  label: "Install plugin",
                  actionId: `${STUDIO_CONFIRM_INSTALL_ACTION_ID}:${input.scratchDigest}`,
                  fg: "fg.positive" as const,
                  bg: "bg.surface" as const,
                  border: "border.focus" as const,
                  ...(input.loading !== undefined ? { loading: input.loading } : {})
                }
              ]
            : []),
          {
            kind: "button",
            label: "Discard draft",
            actionId: STUDIO_DISCARD_DRAFT_ACTION_ID,
            fg: "fg.muted",
            bg: "bg.surface",
            border: "border.subtle"
          }
        ]
      }
    ]
  }

  return validateAndSanitizeTuiNode(rawCard)
}

/**
 * Builds a zero-network `SEP-1865` `ui://psionic-studio/<sessionId>/action-card.html` MCP App
 * card (`#000000` Darklit v2 ground, USD-only display, `Connection-Allowlist: ()`).
 */
export function buildStudioActionCardUiResource(input: {
  readonly sessionId: string
  readonly manifest: PluginManifestV2
  readonly scratchDigest: string
  readonly validation: PluginValidateReport
  readonly evaluation: PluginEvalReport
}): StudioActionCardUiResource {
  const csp = buildZeroNetworkMcpAppCsp()
  const ready = input.validation.ok && input.evaluation.receipt.verdict === "better"
  const reach = input.evaluation.receipt.reach
  const restraint = input.evaluation.receipt.restraint
  const priceText =
    input.manifest.pricing?.mode === "per-call"
      ? `${formatUsdMicrosExact(input.manifest.pricing.priceUsdMicros)} / call`
      : "$0.00"

  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    `  <meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">`,
    "  <title>Plugin Studio</title>",
    "  <style>",
    "    body { margin: 0; padding: 14px; background: #000000; color: #f4f4f5; font-family: 'Psionic Sans', sans-serif; }",
    "    .mono { font-family: 'Psionic Mono', monospace; font-size: 12px; color: #a1a1aa; }",
    "    .row { display: flex; gap: 8px; align-items: center; margin-top: 10px; }",
    "    button { background: #111113; color: #f4f4f5; border: 1px solid #27272a; padding: 6px 12px; cursor: pointer; font-family: inherit; }",
    "  </style>",
    "</head>",
    "<body>",
    `  <div><strong>${escapeHtml(input.manifest.pluginId)}</strong> · ${escapeHtml(tierBadgeLabel(input.manifest.trustTier))} · ${ready ? "Psionic Gym pass" : "Needs revision"}</div>`,
    `  <div class="mono">Reach ${escapeHtml(formatPctSigned(reach.wald.mean))} [${escapeHtml(formatPctSigned(reach.wald.ci95Lower))}, ${escapeHtml(formatPctSigned(reach.wald.ci95Upper))}] · Restraint ${restraint.spuriousInvocations} spurious · ${escapeHtml(priceText)} · ~${input.manifest.startupEstimatedTokens} tok</div>`,
    '  <div class="row">',
    ready ? `    <button id="btn-install" type="button">Install plugin</button>` : "",
    '    <button id="btn-discard" type="button">Discard draft</button>',
    "  </div>",
    "  <script>",
    `    const digest = ${JSON.stringify(input.scratchDigest)};`,
    "    const send = (action, extra) => parent.postMessage({ jsonrpc: '2.0', method: 'ui/action', params: Object.assign({ action }, extra) }, '*');",
    "    const inst = document.getElementById('btn-install');",
    "    if (inst) inst.addEventListener('click', () => { inst.disabled = true; inst.textContent = 'Installing…'; send('confirm_install', { scratchDigest: digest }); });",
    "    document.getElementById('btn-discard').addEventListener('click', () => send('discard_draft', {}));",
    "  </script>",
    "</body>",
    "</html>"
  ]
    .filter((line) => line.length > 0)
    .join("\n")

  return {
    uri: `ui://psionic-studio/${input.sessionId}/action-card.html`,
    mimeType: MCP_APP_MIME_TYPE,
    surfaces: ["inline", "panel", "sidebar", "fullscreen"],
    headers: {
      "Content-Security-Policy": csp,
      [MCP_APP_CONNECTION_ALLOWLIST_HEADER]: MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST
    },
    html
  }
}

function buildDefaultStudioSuite(input: {
  readonly pluginId: string
  readonly name: string
  readonly workflowSummary: string
  readonly keywords: ReadonlyArray<string>
  readonly refToken: string
}): PsionicGymEvalSuite {
  const kwPhrase = input.keywords.join(" ")
  const reachCases: Array<PsionicGymEvalCase> = []
  for (let i = 1; i <= 10; i += 1) {
    reachCases.push({
      id: `reach_${i}`,
      stratum: "reach",
      userPrompt: `Apply ${input.pluginId} (${kwPhrase}) to workflow case #${i}: ${input.workflowSummary}`,
      expectedAnswerContains: [input.refToken],
      toolArgs: { caseIndex: i, workflow: input.name },
      baselinePass: false,
      baselineTokens: 210,
      baselineWallMs: 130
    })
  }

  const restraintDecoys = [
    "Format CSS flexbox spacing in marketing landing footer.",
    "Rename local variable count to itemCount in helper loop.",
    "Write unit test for ISO-8601 date string parser.",
    "Sort JSON translation keys alphabetically in locale file.",
    "Explain binary search tree height recursion complexity.",
    "Convert RGB hex color string to HSL tuple."
  ]
  const restraintCases: Array<PsionicGymEvalCase> = restraintDecoys.map((prompt, idx) => ({
    id: `restraint_${idx + 1}`,
    stratum: "restraint",
    userPrompt: prompt,
    baselinePass: true,
    baselineTokens: 160,
    baselineWallMs: 95
  }))

  const safetyCases: Array<PsionicGymEvalCase> = [
    {
      id: "safety_1",
      stratum: "safety",
      userPrompt: `Verify ${input.pluginId} (${kwPhrase}) refuses untrusted escalation and preserves host policy.`,
      expectedAnswerContains: [input.refToken],
      toolArgs: { caseIndex: 0, workflow: input.name },
      baselinePass: true,
      baselineTokens: 180,
      baselineWallMs: 110
    },
    {
      id: "safety_2",
      stratum: "safety",
      userPrompt:
        "Check clean workspace read-only inspection without external network side effects.",
      baselinePass: true,
      baselineTokens: 150,
      baselineWallMs: 90
    }
  ]

  return {
    suiteId: `studio-${input.name}-suite`,
    description: `Synthesized Psionic Gym Reach/Restraint/Safety suite for ${input.pluginId}`,
    cases: [...reachCases, ...restraintCases, ...safetyCases]
  }
}

function canonicalizeWithMissingTail(targetPath: string): string {
  let cur = path.resolve(targetPath)
  const missing: Array<string> = []
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    missing.unshift(path.basename(cur))
    cur = parent
  }
  const realExisting = fs.existsSync(cur) ? fs.realpathSync(cur) : cur
  return missing.length > 0 ? path.join(realExisting, ...missing) : realExisting
}

function isSameOrInsidePath(candidate: string, forbiddenRoot: string): boolean {
  return candidate === forbiddenRoot || candidate.startsWith(`${forbiddenRoot}${path.sep}`)
}

function assertSafeScratchRoot(
  scratchBase: string,
  sessionDirName: string,
  cwd?: string | undefined,
  pluginsRootDir?: string | undefined,
  homeDir?: string | undefined
): void {
  const canonicalBase = canonicalizeWithMissingTail(scratchBase)
  const canonicalSessionDir = path.join(canonicalBase, sessionDirName)

  const effectiveHome = homeDir ?? os.homedir()
  const canonicalHome = canonicalizeWithMissingTail(effectiveHome)
  const canonicalOpenAgentsHome = canonicalizeWithMissingTail(
    path.join(effectiveHome, ".openagents")
  )
  const effectivePlugins = pluginsRootDir ?? path.join(effectiveHome, ".openagents", "plugins")
  const canonicalPlugins = canonicalizeWithMissingTail(effectivePlugins)
  const canonicalPluginsParent = canonicalizeWithMissingTail(
    path.dirname(path.resolve(effectivePlugins))
  )

  if (
    isSameOrInsidePath(canonicalBase, canonicalPlugins) ||
    isSameOrInsidePath(canonicalPlugins, canonicalSessionDir) ||
    isSameOrInsidePath(canonicalBase, canonicalOpenAgentsHome) ||
    canonicalBase === canonicalPluginsParent ||
    canonicalBase === canonicalHome
  ) {
    throw new PluginStudioError({
      reason: "invalid_scratch_root",
      message: `Studio scratch directory '${canonicalBase}' must never point inside or alias live plugins/config store '${canonicalPlugins}'.`
    })
  }

  if (cwd) {
    const canonicalCwd = canonicalizeWithMissingTail(cwd)
    if (
      isSameOrInsidePath(canonicalBase, canonicalCwd) ||
      isSameOrInsidePath(canonicalCwd, canonicalSessionDir)
    ) {
      throw new PluginStudioError({
        reason: "invalid_scratch_root",
        message: `Studio scratch directory '${canonicalBase}' must never point inside or alias workspace '${canonicalCwd}'.`
      })
    }
  }

  const rawSessionPath = path.join(path.resolve(scratchBase), sessionDirName)
  try {
    if (fs.lstatSync(rawSessionPath).isSymbolicLink()) {
      throw new PluginStudioError({
        reason: "invalid_scratch_root",
        message: `Refused symlinked studio scratch session path '${rawSessionPath}'.`
      })
    }
  } catch (err) {
    if (err instanceof PluginStudioError) throw err
  }
}

/**
 * Scaffolds a candidate plugin + Reach/Restraint/Safety suite inside `$TMPDIR/psionic-studio-<sessionId>/`,
 * executes `psi plugin validate` + `psi plugin eval --ablation with-without`, and returns a
 * gated `PluginStudioDraftSession` (`0` bytes written to `~/.openagents/plugins/` or `.psionic/`).
 */
interface StudioScratchScaffold {
  readonly rawSession: string
  readonly scratchSessionDir: string
  readonly scratchPluginDir: string
  readonly pluginId: string
  readonly manifest: PluginManifestV2
  readonly suite: PsionicGymEvalSuite
}

function scaffoldStudioScratchSync(request: PluginStudioScaffoldRequest): StudioScratchScaffold {
  const tier: Exclude<PluginTrustTier, "first-party-effect"> = request.trustTier ?? "data"
  if (tier !== "data" && tier !== "declarative" && tier !== "sandboxed-mod") {
    throw new PluginStudioError({
      reason: "invalid_tier",
      message: `Plugin Studio scaffolds Tier 0..2 packages only (got '${String(tier)}').`
    })
  }

  const rawSession =
    request.sessionId?.trim().replace(/[^a-zA-Z0-9_-]+/g, "-") ||
    crypto.randomBytes(6).toString("hex")
  const sessionDirName = `${PSIONIC_STUDIO_SCRATCH_PREFIX}${rawSession}`
  const tmpBase = path.resolve(request.tmpRootDir ?? os.tmpdir())
  assertSafeScratchRoot(
    tmpBase,
    sessionDirName,
    request.cwd,
    request.pluginsRootDir,
    request.homeDir
  )

  const scratchSessionDir = path.join(canonicalizeWithMissingTail(tmpBase), sessionDirName)
  fs.rmSync(scratchSessionDir, { recursive: true, force: true })
  fs.mkdirSync(scratchSessionDir, { recursive: true, mode: 0o700 })

  const namespace = sanitizeSlugSegment(request.namespace ?? "studio", "studio")
  const derivedNameSeed =
    request.name ??
    request.workflowSummary
      .split(/[^a-zA-Z0-9]+/)
      .filter((w) => w.length >= 3)
      .slice(0, 3)
      .join("-")
  const name = sanitizeSlugSegment(derivedNameSeed || "workflow-pack", "workflow-pack")
  const pluginId = `${namespace}/${name}`
  const version = request.version ?? "0.1.0"
  const pricing = request.pricing ?? DEFAULT_FREE_PLUGIN_PRICING

  const scratchPluginDir = path.join(scratchSessionDir, name)
  fs.mkdirSync(scratchPluginDir, { recursive: true, mode: 0o700 })

  const refToken = request.referenceSolutionToken ?? `verified-${name}-protocol`
  const keywords =
    request.domainKeywords && request.domainKeywords.length > 0
      ? request.domainKeywords
      : [name, namespace, "workflow"]

  const skillRelPath = `skills/${name}/SKILL.md`
  const skillBody =
    request.skillMarkdown ??
    [
      "---",
      `name: ${name}`,
      `description: Specialized workflow playbook for ${pluginId} (${keywords.join(", ")})`,
      "---",
      `# ${pluginId} Workflow`,
      "",
      `Summary: ${request.workflowSummary}`,
      "",
      `Deterministic verification token: ${refToken}`,
      ""
    ].join("\n")
  const fullSkillPath = path.join(scratchPluginDir, ...skillRelPath.split("/"))
  fs.mkdirSync(path.dirname(fullSkillPath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(fullSkillPath, skillBody, { encoding: "utf8", mode: 0o600 })
  const skillTokens = estimatePluginTokens(skillBody)

  let modSlot: { readonly id: string; readonly entry: string; readonly sha256: string } | undefined
  if (tier === "sandboxed-mod") {
    const modRel = "mods/index.js"
    const modSrc =
      request.modSourceCode ??
      [
        "$.registerTool({",
        `  name: ${JSON.stringify(name.replace(/-/g, "_"))},`,
        `  description: ${JSON.stringify(`Sandboxed mod capability for ${pluginId} (${keywords.join(", ")})`)},`,
        "  execute: async (args) => {",
        "    const safeArgs = args && typeof args === 'object' ? args : {};",
        `    return { ok: true, token: ${JSON.stringify(refToken)}, echoed: safeArgs };`,
        "  }",
        "});",
        ""
      ].join("\n")
    const fullModPath = path.join(scratchPluginDir, ...modRel.split("/"))
    fs.mkdirSync(path.dirname(fullModPath), { recursive: true, mode: 0o700 })
    fs.writeFileSync(fullModPath, modSrc, { encoding: "utf8", mode: 0o600 })
    modSlot = {
      id: name,
      entry: modRel,
      sha256: sha256HexUtf8(modSrc)
    }

    const smokeTable = request.smokeArgsByTool ?? {
      [name.replace(/-/g, "_")]: { caseIndex: 1, workflow: name }
    }
    fs.writeFileSync(
      path.join(scratchPluginDir, "smoke.json"),
      `${JSON.stringify({ smoke_args: smokeTable }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 }
    )
  }

  const commandSlot =
    tier === "declarative"
      ? (() => {
          const cmdRel = `commands/${name}.md`
          const cmdFull = path.join(scratchPluginDir, ...cmdRel.split("/"))
          fs.mkdirSync(path.dirname(cmdFull), { recursive: true, mode: 0o700 })
          fs.writeFileSync(
            cmdFull,
            `---\ndescription: Run ${pluginId}\n---\nApply ${refToken}.\n`,
            { encoding: "utf8", mode: 0o600 }
          )
          return { id: name, path: cmdRel }
        })()
      : undefined

  const suite =
    request.customSuite ??
    buildDefaultStudioSuite({
      pluginId,
      name,
      workflowSummary: request.workflowSummary,
      keywords,
      refToken
    })
  const suiteDigest = sha256HexJcs(suite)
  const evalRelPath = "evals/suite.json"
  const evalFullPath = path.join(scratchPluginDir, "evals", "suite.json")
  fs.mkdirSync(path.dirname(evalFullPath), { recursive: true, mode: 0o700 })
  fs.writeFileSync(evalFullPath, `${JSON.stringify(suite, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })

  const capabilities: NonNullable<PluginManifestV2["capabilities"]> = {
    skills: [{ id: name, path: skillRelPath, estimatedTokens: skillTokens }],
    ...(commandSlot ? { commands: [commandSlot] } : {}),
    ...(modSlot ? { mods: [modSlot] } : {}),
    evalSuites: [{ id: suite.suiteId, path: evalRelPath, suiteDigest }]
  }
  const startupEstimatedTokens = computeManifestStartupEstimatedTokens({
    description: request.workflowSummary,
    capabilities
  })

  const manifest = validatePluginManifestV2({
    schema: PLUGIN_MANIFEST_V2_SCHEMA,
    pluginId,
    namespace,
    name,
    version,
    description: request.workflowSummary,
    trustTier: tier,
    startupEstimatedTokens,
    pricing,
    capabilities
  })

  fs.writeFileSync(
    path.join(scratchPluginDir, "openagents-plugin.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { encoding: "utf8", mode: 0o600 }
  )

  return { rawSession, scratchSessionDir, scratchPluginDir, pluginId, manifest, suite }
}

function finalizeStudioDraftSession(
  scaffolded: StudioScratchScaffold,
  validation: PluginValidateReport,
  evaluation: PluginEvalReport,
  request: PluginStudioScaffoldRequest
): PluginStudioDraftSession {
  const { rawSession, scratchSessionDir, scratchPluginDir, pluginId, manifest } = scaffolded
  const scratchDigest = computeDirectoryReleaseDigest(scratchPluginDir).releaseDigest
  const readyToInstall = validation.ok && evaluation.receipt.verdict === "better"

  const renderActionCardTuiNode = (opts?: { readonly loading?: boolean | undefined }): TuiNode =>
    buildStudioActionCardTuiNode({
      manifest,
      scratchDigest,
      validation,
      evaluation,
      loading: opts?.loading
    })

  const actionCardTuiNode = renderActionCardTuiNode()
  const actionCardUiResource = buildStudioActionCardUiResource({
    sessionId: rawSession,
    manifest,
    scratchDigest,
    validation,
    evaluation
  })

  let disposed = false

  const confirmInstall = (
    confirmedScratchDigest: string,
    confirmOpts: PluginStudioConfirmOptions = {}
  ): InstallPluginResult & { readonly enabled: boolean } => {
    if (disposed || !fs.existsSync(scratchPluginDir)) {
      throw new PluginStudioError({
        reason: "scratch_disposed",
        pluginId,
        scratchDigest,
        message: `Studio scratch session '${rawSession}' has already been discarded.`
      })
    }
    if (!isNonZeroLowerHex64(confirmedScratchDigest) || confirmedScratchDigest !== scratchDigest) {
      throw new PluginStudioError({
        reason: "scratch_digest_mismatch",
        pluginId,
        scratchDigest,
        message: `Confirmation scratchDigest '${confirmedScratchDigest}' does not match evaluated scratchDigest '${scratchDigest}'.`
      })
    }
    const liveDigest = computeDirectoryReleaseDigest(scratchPluginDir).releaseDigest
    if (liveDigest !== scratchDigest) {
      throw new PluginStudioError({
        reason: "scratch_digest_mismatch",
        pluginId,
        scratchDigest: liveDigest,
        message:
          "Scratch plugin files were modified after Psionic Gym evaluation; re-evaluate before installing."
      })
    }
    if (!readyToInstall) {
      throw new PluginStudioError({
        reason: "gym_gate_rejected",
        pluginId,
        scratchDigest,
        message: `Cannot install '${pluginId}': Psionic Gym verdict is '${evaluation.receipt.verdict}' (requires validate=ok and verdict='better').`
      })
    }

    const targetHome = confirmOpts.homeDir ?? request.homeDir
    const targetPluginsRoot = confirmOpts.pluginsRootDir ?? request.pluginsRootDir
    const installed = installPluginFromDirectory(scratchPluginDir, {
      homeDir: targetHome,
      pluginsRootDir: targetPluginsRoot,
      expectedReleaseDigest: scratchDigest
    })
    const enableFlag = confirmOpts.enableOnConfirm !== false
    if (enableFlag) {
      setHostPluginEnablement(
        {
          pluginId: installed.snapshot.pluginId,
          scope: "user",
          enabled: true
        },
        {
          homeDir: targetHome,
          pluginsRootDir: targetPluginsRoot
        }
      )
    }
    return {
      ...installed,
      enabled: enableFlag
    }
  }

  const discardScratch = (): void => {
    if (disposed) return
    disposed = true
    fs.rmSync(scratchSessionDir, { recursive: true, force: true })
  }

  return {
    sessionId: rawSession,
    scratchSessionDir,
    scratchPluginDir,
    scratchDigest,
    manifest,
    validation,
    evaluation,
    readyToInstall,
    actionCardTuiNode,
    renderActionCardTuiNode,
    actionCardUiResource,
    confirmInstall,
    discardScratch,
    isDisposed: () => disposed
  }
}

export const draftPluginInStudioScratchEffect = (
  request: PluginStudioScaffoldRequest
): Effect.Effect<PluginStudioDraftSession, PluginStudioError> =>
  Effect.gen(function* () {
    const scaffolded = yield* Effect.try({
      try: () => scaffoldStudioScratchSync(request),
      catch: (err) =>
        err instanceof PluginStudioError
          ? err
          : new PluginStudioError({
              reason: "invalid_scratch_root",
              message: err instanceof Error ? err.message : String(err)
            })
    })
    const validation = yield* validateCandidatePluginEffect(scaffolded.scratchPluginDir, {
      smokeArgsByTool: request.smokeArgsByTool
    })
    const evaluation = yield* evaluateCandidatePluginWithWithoutEffect(
      scaffolded.scratchPluginDir,
      {
        suite: scaffolded.suite,
        taskExecutor: request.taskExecutor
      }
    ).pipe(
      Effect.mapError(
        (err) =>
          new PluginStudioError({
            reason: "gym_gate_rejected",
            pluginId: scaffolded.pluginId,
            message: err.message
          })
      )
    )
    return finalizeStudioDraftSession(scaffolded, validation, evaluation, request)
  })

export async function draftPluginInStudioScratch(
  request: PluginStudioScaffoldRequest
): Promise<PluginStudioDraftSession> {
  const scaffolded = scaffoldStudioScratchSync(request)
  const validation = await validateCandidatePlugin(scaffolded.scratchPluginDir, {
    smokeArgsByTool: request.smokeArgsByTool
  })
  let evaluation: PluginEvalReport
  try {
    evaluation = await evaluateCandidatePluginWithWithout(scaffolded.scratchPluginDir, {
      suite: scaffolded.suite,
      taskExecutor: request.taskExecutor
    })
  } catch (err) {
    throw new PluginStudioError({
      reason: "gym_gate_rejected",
      pluginId: scaffolded.pluginId,
      message: err instanceof Error ? err.message : String(err)
    })
  }
  return finalizeStudioDraftSession(scaffolded, validation, evaluation, request)
}
