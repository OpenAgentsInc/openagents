/**
 * Stage 1 (`PLG-01`, `#14928`) — Deterministic `<namespace>/<name>` Collision & Scope Resolver.
 *
 * Enforces (`SPEC.md` §2.2):
 *   1. Scope precedence: `Admin (4) > Profile (3) > User (2) > Workspace (1)`.
 *   2. `disabled - enabled` dominance: `disabled` always beats `enabled` at equal or higher scope;
 *      no lower scope can re-enable a plugin disabled at a higher scope.
 *   3. Built-in namespace anti-shadowing: third-party / workspace / foreign plugins cannot claim
 *      `openagents/*` or `psionic/*` or shadow built-in capability names.
 *   4. Deterministic tie-breaking: scope rank descending, then UTF-16 lexical `pluginId`.
 */
import * as Schema from "effect/Schema"
import type { ResolvedPluginSnapshot } from "./manifest.ts"

export const PLUGIN_CONFIG_SCOPES = ["admin", "profile", "user", "workspace"] as const
export type PluginConfigScope = (typeof PLUGIN_CONFIG_SCOPES)[number]
export const PluginConfigScopeSchema = Schema.Literals(PLUGIN_CONFIG_SCOPES)

export const PLUGIN_SCOPE_RANK: Readonly<Record<PluginConfigScope, 1 | 2 | 3 | 4>> = {
  workspace: 1,
  user: 2,
  profile: 3,
  admin: 4
}

export const RESERVED_FIRST_PARTY_NAMESPACES: ReadonlySet<string> = new Set([
  "openagents",
  "psionic"
])

export interface ScopedPluginRuleSet {
  readonly scope: PluginConfigScope
  readonly enabled?: ReadonlyArray<string> | undefined
  readonly disabled?: ReadonlyArray<string> | undefined
}

export interface PluginResolutionCandidate {
  readonly snapshot: ResolvedPluginSnapshot
  readonly discoveryScope: PluginConfigScope
  /** True only for host-verified first-party or admin-provisioned OpenAgents bundles. */
  readonly isFirstPartyTrusted?: boolean | undefined
  /** Per-candidate default enablement when unmentioned in `scopedRules` (`ZC-02`). */
  readonly defaultEnabled?: boolean | undefined
}

export interface PluginResolutionDiagnostic {
  readonly code:
    | "BUILTIN_NAMESPACE_SHADOW_BLOCKED"
    | "BUILTIN_CAPABILITY_SHADOW_BLOCKED"
    | "PLUGIN_ID_COLLISION_RESOLVED"
    | "CAPABILITY_SHORTNAME_TIE_RESOLVED"
    | "DISABLED_BY_SCOPE"
  readonly pluginId: string
  readonly scope: PluginConfigScope
  readonly winnerPluginId?: string | undefined
  readonly message: string
}

export interface ResolvedNamespaceCatalog {
  readonly activePlugins: ReadonlyArray<ResolvedPluginSnapshot>
  readonly disabledPluginIds: ReadonlyArray<string>
  readonly blockedShadowPluginIds: ReadonlyArray<string>
  /** Maps unqualified skill/command short name -> winning `<namespace>/<name>` `pluginId`. */
  readonly bareSkillWinners: Readonly<Record<string, string>>
  readonly bareCommandWinners: Readonly<Record<string, string>>
  readonly diagnostics: ReadonlyArray<PluginResolutionDiagnostic>
}

function compareLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Matches exact `<namespace>/<name>`, namespace glob `<namespace>/*`, or global `*`.
 */
export function matchesPluginSelector(selector: string, pluginId: string): boolean {
  const clean = selector.trim().toLowerCase()
  const target = pluginId.trim().toLowerCase()
  if (clean.length === 0 || target.length === 0) return false
  if (clean === "*") return true
  if (clean.endsWith("/*")) {
    const prefix = clean.slice(0, -1) // "<namespace>/"
    return target.startsWith(prefix)
  }
  return clean === target
}

export interface EffectivePluginScopeDecision {
  readonly enabled: boolean
  readonly decidingScope: PluginConfigScope | "default"
  readonly explicitlyDisabled: boolean
}

/**
 * Computes `enabled - disabled` across `Admin > Profile > User > Workspace`:
 * - Higher scopes strictly dominate lower scopes.
 * - Within the same scope, `disabled` ALWAYS overrides `enabled` (`disabled - enabled`).
 * - If no scope mentions `pluginId`, defaults to `defaultEnabled` (false unless already enabled in host store).
 */
export function evaluateScopedPluginEnablement(
  pluginId: string,
  scopedRules: ReadonlyArray<ScopedPluginRuleSet>,
  defaultEnabled = false
): EffectivePluginScopeDecision {
  const orderedScopes: ReadonlyArray<PluginConfigScope> = [
    "admin",
    "profile",
    "user",
    "workspace"
  ]

  for (const scope of orderedScopes) {
    const layersAtScope = scopedRules.filter((r) => r.scope === scope)
    if (layersAtScope.length === 0) continue

    const isDisabledHere = layersAtScope.some((layer) =>
      (layer.disabled ?? []).some((pat) => matchesPluginSelector(pat, pluginId))
    )
    if (isDisabledHere) {
      return {
        enabled: false,
        decidingScope: scope,
        explicitlyDisabled: true
      }
    }

    const isEnabledHere = layersAtScope.some((layer) =>
      (layer.enabled ?? []).some((pat) => matchesPluginSelector(pat, pluginId))
    )
    if (isEnabledHere) {
      return {
        enabled: true,
        decidingScope: scope,
        explicitlyDisabled: false
      }
    }
  }

  return {
    enabled: defaultEnabled,
    decidingScope: "default",
    explicitlyDisabled: false
  }
}

export interface ResolvePluginNamespacesInput {
  readonly candidates: ReadonlyArray<PluginResolutionCandidate>
  readonly scopedRules?: ReadonlyArray<ScopedPluginRuleSet> | undefined
  /** Built-in host skill/command names (`verify`, `debug`, `plugins`, etc.) that plugins must never shadow. */
  readonly reservedBuiltinNames?: ReadonlySet<string> | undefined
  /** Whether candidates not mentioned in `scopedRules` default to enabled (default `false`). */
  readonly defaultEnabled?: boolean | undefined
}

function isAllowedReservedNamespaceCandidate(candidate: PluginResolutionCandidate): boolean {
  const claimsReservedNs = RESERVED_FIRST_PARTY_NAMESPACES.has(candidate.snapshot.namespace)
  const claimsTier3 = candidate.snapshot.trustTier === "first-party-effect"
  if (!claimsReservedNs && !claimsTier3) {
    return true
  }
  if (candidate.snapshot.sourceFormat !== "openagents-v2") {
    return false
  }
  // Never trust self-declared `trustTier: "first-party-effect"` or `openagents/*` / `psionic/*`
  // unless `isFirstPartyTrusted` (verified admin discovery scope or trusted Ed25519 signature)!
  return candidate.isFirstPartyTrusted === true || candidate.discoveryScope === "admin"
}

function compareCandidates(a: PluginResolutionCandidate, b: PluginResolutionCandidate): number {
  const rankDiff =
    PLUGIN_SCOPE_RANK[b.discoveryScope] - PLUGIN_SCOPE_RANK[a.discoveryScope]
  if (rankDiff !== 0) return rankDiff
  const idDiff = compareLexical(a.snapshot.pluginId, b.snapshot.pluginId)
  if (idDiff !== 0) return idDiff
  return compareLexical(a.snapshot.releaseDigest, b.snapshot.releaseDigest)
}

/**
 * Deterministically resolves active `<namespace>/<name>` snapshots, enforcing `disabled - enabled`
 * scope precedence and preventing shadowing of `openagents/*` and `psionic/*` built-ins.
 */
export function resolvePluginNamespaces(
  input: ResolvePluginNamespacesInput
): ResolvedNamespaceCatalog {
  const diagnostics: Array<PluginResolutionDiagnostic> = []
  const blockedShadowPluginIds: Array<string> = []
  const disabledPluginIds = new Set<string>()
  const rules = input.scopedRules ?? []
  const reservedNames = input.reservedBuiltinNames ?? new Set<string>()

  // 1. Filter out unauthorized `openagents/*` and `psionic/*` namespace claims
  const validCandidates: Array<PluginResolutionCandidate> = []
  for (const candidate of input.candidates) {
    if (!isAllowedReservedNamespaceCandidate(candidate)) {
      blockedShadowPluginIds.push(candidate.snapshot.pluginId)
      diagnostics.push({
        code: "BUILTIN_NAMESPACE_SHADOW_BLOCKED",
        pluginId: candidate.snapshot.pluginId,
        scope: candidate.discoveryScope,
        message: `Blocked untrusted plugin '${candidate.snapshot.pluginId}' (${candidate.snapshot.sourceFormat}, scope=${candidate.discoveryScope}) from claiming reserved namespace '${candidate.snapshot.namespace}/*'.`
      })
      continue
    }
    validCandidates.push(candidate)
  }

  // 2. Deduplicate same `pluginId` across discovery scopes (`Admin > Profile > User > Workspace`, then lexical digest)
  const sortedCandidates = [...validCandidates].sort(compareCandidates)
  const winningCandidateById = new Map<string, PluginResolutionCandidate>()
  for (const candidate of sortedCandidates) {
    const existing = winningCandidateById.get(candidate.snapshot.pluginId)
    if (!existing) {
      winningCandidateById.set(candidate.snapshot.pluginId, candidate)
    } else {
      diagnostics.push({
        code: "PLUGIN_ID_COLLISION_RESOLVED",
        pluginId: candidate.snapshot.pluginId,
        scope: candidate.discoveryScope,
        winnerPluginId: existing.snapshot.pluginId,
        message: `Plugin '${candidate.snapshot.pluginId}' at scope '${candidate.discoveryScope}' shadowed by higher-precedence scope '${existing.discoveryScope}'.`
      })
    }
  }

  // 3. Evaluate `enabled - disabled` rules per winning `<namespace>/<name>`
  const activeCandidates: Array<PluginResolutionCandidate> = []
  for (const candidate of winningCandidateById.values()) {
    const decision = evaluateScopedPluginEnablement(
      candidate.snapshot.pluginId,
      rules,
      candidate.defaultEnabled ?? input.defaultEnabled ?? false
    )
    if (!decision.enabled) {
      disabledPluginIds.add(candidate.snapshot.pluginId)
      if (decision.explicitlyDisabled && decision.decidingScope !== "default") {
        diagnostics.push({
          code: "DISABLED_BY_SCOPE",
          pluginId: candidate.snapshot.pluginId,
          scope: decision.decidingScope,
          message: `Plugin '${candidate.snapshot.pluginId}' disabled by '${decision.decidingScope}' scope rule.`
        })
      }
      continue
    }
    activeCandidates.push(candidate)
  }

  // Sort active candidates deterministically: reserved first-party first, then scope rank, then lexical pluginId
  activeCandidates.sort((a, b) => {
    const aFirstParty = RESERVED_FIRST_PARTY_NAMESPACES.has(a.snapshot.namespace) ? 1 : 0
    const bFirstParty = RESERVED_FIRST_PARTY_NAMESPACES.has(b.snapshot.namespace) ? 1 : 0
    if (bFirstParty !== aFirstParty) return bFirstParty - aFirstParty
    return compareCandidates(a, b)
  })

  // 4. Resolve bare skill & command short-name collisions (protecting built-ins; qualified `<ns>/<name>:<id>` always reachable)
  const bareSkillWinners: Record<string, string> = {}
  const bareCommandWinners: Record<string, string> = {}

  for (const cand of activeCandidates) {
    const pluginId = cand.snapshot.pluginId
    const isReservedNs = RESERVED_FIRST_PARTY_NAMESPACES.has(cand.snapshot.namespace)

    for (const skill of cand.snapshot.capabilities.skills) {
      const bare = skill.id.trim().toLowerCase()
      if (!bare) continue
      if (reservedNames.has(bare) && !isReservedNs) {
        diagnostics.push({
          code: "BUILTIN_CAPABILITY_SHADOW_BLOCKED",
          pluginId,
          scope: cand.discoveryScope,
          message: `Skill '${skill.id}' from '${pluginId}' cannot shadow built-in '${bare}' (use qualified '${pluginId}:${skill.id}').`
        })
        continue
      }
      const prevWinner = bareSkillWinners[bare]
      if (prevWinner === undefined) {
        bareSkillWinners[bare] = pluginId
      } else if (prevWinner !== pluginId) {
        diagnostics.push({
          code: "CAPABILITY_SHORTNAME_TIE_RESOLVED",
          pluginId,
          scope: cand.discoveryScope,
          winnerPluginId: prevWinner,
          message: `Bare skill '${bare}' from '${pluginId}' yielded to '${prevWinner}'.`
        })
      }
    }

    for (const cmd of cand.snapshot.capabilities.commands) {
      const bare = cmd.id.trim().toLowerCase()
      if (!bare) continue
      if (reservedNames.has(bare) && !isReservedNs) {
        diagnostics.push({
          code: "BUILTIN_CAPABILITY_SHADOW_BLOCKED",
          pluginId,
          scope: cand.discoveryScope,
          message: `Command '${cmd.id}' from '${pluginId}' cannot shadow built-in '/${bare}'.`
        })
        continue
      }
      const prevWinner = bareCommandWinners[bare]
      if (prevWinner === undefined) {
        bareCommandWinners[bare] = pluginId
      } else if (prevWinner !== pluginId) {
        diagnostics.push({
          code: "CAPABILITY_SHORTNAME_TIE_RESOLVED",
          pluginId,
          scope: cand.discoveryScope,
          winnerPluginId: prevWinner,
          message: `Bare command '/${bare}' from '${pluginId}' yielded to '${prevWinner}'.`
        })
      }
    }
  }

  const activePlugins = [...activeCandidates]
    .map((c) => c.snapshot)
    .sort((a, b) => compareLexical(a.pluginId, b.pluginId))

  return {
    activePlugins,
    disabledPluginIds: [...disabledPluginIds].sort(compareLexical),
    blockedShadowPluginIds: [...new Set(blockedShadowPluginIds)].sort(compareLexical),
    bareSkillWinners,
    bareCommandWinners,
    diagnostics
  }
}
