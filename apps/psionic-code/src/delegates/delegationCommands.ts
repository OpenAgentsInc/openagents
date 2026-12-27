/**
 * Layer 2 — `/delegation` Slash Command Handler (Psionic Code v0.3+).
 *
 * Strictly imported via `#capabilities/delegates` (`delegates.live.ts`) so v0.2
 * `local-psionic` builds dead-code-eliminate 100% of this module (0 bytes).
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PaidConfirmationMode,
  type DelegationPolicyScope,
  type DelegationPolicyStore
} from "./delegationPolicy.ts"
import {
  normalizeHarnessTargetAlias,
  type SubagentHarnessAvailability
} from "../chat/subagentHarnesses.ts"

export interface DelegationSlashCommandDeps {
  readonly store: DelegationPolicyStore
  readonly getSessionSpentUsd: () => number
  readonly probeAvailabilities: () => Effect.Effect<ReadonlyArray<SubagentHarnessAvailability>>
  readonly setupAntigravity?: (() => Effect.Effect<string>) | undefined
  readonly onPolicyUpdated?: (() => void) | undefined
}

export interface DelegationSlashCommandResult {
  readonly ok: boolean
  readonly output: string
}

function parseScopeFlag(tokens: ReadonlyArray<string>): {
  readonly scope: DelegationPolicyScope
  readonly rest: ReadonlyArray<string>
} {
  let scope: DelegationPolicyScope = "user"
  const rest: Array<string> = []
  for (const tok of tokens) {
    if (tok === "--project") {
      scope = "project"
    } else if (tok === "--session") {
      scope = "session"
    } else if (tok === "--user") {
      scope = "user"
    } else {
      rest.push(tok)
    }
  }
  return { scope, rest }
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim()
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function parseDelegationSubcommand(rawArgs: string): {
  readonly trimmed: string
  readonly tokens: ReadonlyArray<string>
  readonly sub: string
} {
  const trimmed = rawArgs.trim()
  const tokens = trimmed.length > 0 ? trimmed.split(/\s+/) : []
  const sub = (tokens[0] ?? "show").toLowerCase()
  return { trimmed, tokens, sub }
}

function executeDelegationCommandCore(
  parsed: {
    readonly trimmed: string
    readonly tokens: ReadonlyArray<string>
    readonly sub: string
  },
  deps: {
    readonly store: DelegationPolicyStore
    readonly getSessionSpentUsd: () => number
    readonly availabilities?: ReadonlyArray<SubagentHarnessAvailability> | undefined
    readonly antigravitySetupReport?: string | undefined
    readonly hasSetupAntigravity: boolean
    readonly onPolicyUpdated?: (() => void) | undefined
  }
): DelegationSlashCommandResult {
  const { trimmed, tokens, sub } = parsed

  if (sub === "help" || sub === "-h" || sub === "--help") {
    return {
      ok: true,
      output: [
        "Usage: /delegation [subcommand]",
        "  /delegation                                         Show active statement, guardrails & live harness status",
        '  /delegation set "<statement>" [--project|--session] Update your delegation preference statement',
        "  /delegation prefer <psionic-cloud|antigravity-acp|psionic-local> [--project|--session]",
        "  /delegation budget <sessionUsd> [subagentUsd] [--project|--session]",
        "  /delegation confirm <never|first-in-session|always> [--project|--session]",
        "  /delegation setup antigravity                       Inspect local Google Antigravity CLI readiness",
        "  /delegation history [--project|--session]           List recent delegation policy revisions",
        "  /delegation revert [--project|--session]            Restore the previous delegation policy revision",
        "  /delegation reset [--project|--session]             Remove stored override for the given scope"
      ].join("\n")
    }
  }

  if (sub === "show" || sub === "status" || trimmed.length === 0) {
    const snapshot = deps.store.getEffective()
    const availabilities = deps.availabilities ?? []
    const spent = deps.getSessionSpentUsd()
    const { policy } = snapshot
    const capStr =
      policy.guardrails.maxSessionSpendUsd !== undefined
        ? `$${spent.toFixed(2)} / $${policy.guardrails.maxSessionSpendUsd.toFixed(2)} cap`
        : `$${spent.toFixed(2)} spent (uncapped)`
    const subCapStr =
      policy.guardrails.maxSubagentSpendUsd !== undefined
        ? `$${policy.guardrails.maxSubagentSpendUsd.toFixed(2)}/subagent`
        : "uncapped"
    const lines = [
      `Delegation Policy (scope: ${snapshot.activeScope} · rev ${policy.revision}${snapshot.managedClamped ? " · clamped by managed policy" : ""})`,
      `Statement: "${policy.statement}"`,
      "",
      `Defaults:   easy=${policy.defaults.easyHarness.harness}${policy.defaults.easyHarness.model ? ` (${policy.defaults.easyHarness.model})` : ""} · escalate=${policy.defaults.escalateHarness.harness}${policy.defaults.escalateHarness.model ? ` (${policy.defaults.escalateHarness.model})` : ""}`,
      `Guardrails: paid_credits=${policy.guardrails.allowPaidCredits ? "ON" : "OFF"} (${capStr}, ${subCapStr}) · external_harness=${policy.guardrails.allowExternalHarness ? "ON" : "OFF"} · confirm=${policy.guardrails.confirmBeforePaidEscalation} · sensitive_block=${policy.guardrails.blockEscalationOnSensitiveData ? "ON" : "OFF"}`,
      "",
      "Harnesses:",
      ...availabilities.map((a) => {
        const icon = a.ready ? "●" : "○"
        const detail = a.ready ? a.statusSummary : (a.unavailableReason ?? a.statusSummary)
        return `  ${icon} ${a.harness.padEnd(16)} ${a.displayName} — ${detail}`
      })
    ]
    return { ok: true, output: lines.join("\n") }
  }

  if (sub === "set") {
    const afterSet = trimmed.slice(tokens[0]!.length).trim()
    const { scope, rest } = parseScopeFlag(afterSet.split(/\s+/).filter(Boolean))
    const statement = stripOuterQuotes(rest.join(" "))
    if (statement.length === 0) {
      return {
        ok: false,
        output:
          'Usage: /delegation set "<your delegation preference statement>" [--project|--session]'
      }
    }
    const lower = statement.toLowerCase()
    const mentionsCredits = lower.includes("credit") || lower.includes("psionic neon")
    const mentionsAntigravity = lower.includes("antigravity") || lower.includes("agy")
    const mentionsNeon = lower.includes("neon") || mentionsCredits || mentionsAntigravity

    const current = deps.store.getEffective().policy
    const nextAllowPaid = mentionsCredits ? true : current.guardrails.allowPaidCredits
    const nextAllowExternal = mentionsAntigravity ? true : current.guardrails.allowExternalHarness
    const nextEscalate = mentionsAntigravity
      ? { harness: "antigravity-acp" as const, model: "gemini-4-neon", effort: "high" as const }
      : mentionsNeon
        ? {
            harness: "psionic-cloud" as const,
            model: "google/gemini-4-neon",
            effort: "high" as const
          }
        : current.defaults.escalateHarness

    const updated = deps.store.update(
      scope,
      {
        statement,
        defaults: {
          escalateHarness: nextEscalate,
          fallbackChain: [
            nextEscalate,
            ...(mentionsAntigravity
              ? [
                  {
                    harness: "psionic-cloud" as const,
                    model: "google/gemini-4-neon",
                    effort: "high" as const
                  }
                ]
              : []),
            { harness: "psionic-local" as const, model: "inherit" }
          ]
        },
        guardrails: {
          allowPaidCredits: nextAllowPaid,
          allowExternalHarness: nextAllowExternal
        }
      },
      { updatedBy: "user", reason: "Updated via /delegation set" }
    )
    deps.onPolicyUpdated?.()
    return {
      ok: true,
      output: `Updated '${scope}' delegation policy (rev ${updated.snapshot.policy.revision}):\n"${updated.snapshot.policy.statement}"`
    }
  }

  if (sub === "prefer") {
    const { scope, rest } = parseScopeFlag(tokens.slice(1))
    const rawTarget = rest[0]
    if (!rawTarget) {
      return {
        ok: false,
        output:
          "Usage: /delegation prefer <psionic-cloud | antigravity-acp | psionic-local> [--project|--session]"
      }
    }
    const harness = normalizeHarnessTargetAlias(rawTarget)
    const target =
      harness === "psionic-local"
        ? { harness: "psionic-local" as const, model: "inherit" }
        : harness === "psionic-cloud"
          ? {
              harness: "psionic-cloud" as const,
              model: "google/gemini-4-neon",
              effort: "high" as const
            }
          : harness === "antigravity-acp"
            ? {
                harness: "antigravity-acp" as const,
                model: "gemini-4-neon",
                effort: "high" as const
              }
            : { harness }
    const updated = deps.store.update(
      scope,
      {
        defaults: {
          escalateHarness: target,
          fallbackChain: [
            target,
            ...(harness === "antigravity-acp"
              ? [
                  {
                    harness: "psionic-cloud" as const,
                    model: "google/gemini-4-neon",
                    effort: "high" as const
                  }
                ]
              : harness === "psionic-cloud"
                ? [
                    {
                      harness: "antigravity-acp" as const,
                      model: "gemini-4-neon",
                      effort: "high" as const
                    }
                  ]
                : []),
            { harness: "psionic-local" as const, model: "inherit" }
          ]
        },
        guardrails: {
          ...(harness === "psionic-cloud" ? { allowPaidCredits: true } : {}),
          ...(harness !== "psionic-local" && harness !== "psionic-cloud"
            ? { allowExternalHarness: true }
            : {})
        }
      },
      { updatedBy: "user", reason: `Preferred escalation harness set to ${harness}` }
    )
    deps.onPolicyUpdated?.()
    return {
      ok: true,
      output: `Escalation harness preference set to '${harness}' in '${scope}' scope (rev ${updated.snapshot.policy.revision}).`
    }
  }

  if (sub === "budget") {
    const { scope, rest } = parseScopeFlag(tokens.slice(1))
    const sessionUsd = Number.parseFloat(rest[0] ?? "")
    if (!Number.isFinite(sessionUsd) || sessionUsd < 0) {
      return {
        ok: false,
        output: "Usage: /delegation budget <sessionUsd> [subagentUsd] [--project|--session]"
      }
    }
    const subagentUsd = rest[1] !== undefined ? Number.parseFloat(rest[1]) : undefined
    if (subagentUsd !== undefined && (!Number.isFinite(subagentUsd) || subagentUsd < 0)) {
      return {
        ok: false,
        output: "Invalid subagentUsd amount. Provide a non-negative USD number."
      }
    }
    const updated = deps.store.update(
      scope,
      {
        guardrails: {
          maxSessionSpendUsd: sessionUsd,
          ...(subagentUsd !== undefined ? { maxSubagentSpendUsd: subagentUsd } : {})
        }
      },
      { updatedBy: "user", reason: "Updated USD budget cap via /delegation budget" }
    )
    deps.onPolicyUpdated?.()
    const g = updated.snapshot.policy.guardrails
    return {
      ok: true,
      output: `Updated '${scope}' USD credit cap: session=$${(g.maxSessionSpendUsd ?? 0).toFixed(2)}${g.maxSubagentSpendUsd !== undefined ? ` · subagent=$${g.maxSubagentSpendUsd.toFixed(2)}` : ""}.`
    }
  }

  if (sub === "confirm") {
    const { scope, rest } = parseScopeFlag(tokens.slice(1))
    const rawMode = (rest[0] ?? "").toLowerCase()
    const decoded = Schema.decodeUnknownOption(PaidConfirmationMode)(rawMode)
    if (Option.isNone(decoded)) {
      return {
        ok: false,
        output:
          "Usage: /delegation confirm <never | first-in-session | always> [--project|--session]"
      }
    }
    deps.store.update(
      scope,
      { guardrails: { confirmBeforePaidEscalation: decoded.value } },
      { updatedBy: "user", reason: `Set paid confirmation cadence to ${decoded.value}` }
    )
    deps.onPolicyUpdated?.()
    return {
      ok: true,
      output: `Paid escalation confirmation mode set to '${decoded.value}' (${scope} scope).`
    }
  }

  if (sub === "setup") {
    const target = (tokens[1] ?? "").toLowerCase()
    if (target === "antigravity" || target === "agy") {
      if (deps.hasSetupAntigravity && deps.antigravitySetupReport !== undefined) {
        return { ok: true, output: deps.antigravitySetupReport }
      }
      return {
        ok: false,
        output: "Google Antigravity ACP harness setup is not registered in this build."
      }
    }
    return {
      ok: false,
      output: "Usage: /delegation setup antigravity"
    }
  }

  if (sub === "history") {
    const { scope } = parseScopeFlag(tokens.slice(1))
    const history = deps.store.getHistory(scope)
    if (history.length === 0) {
      return { ok: true, output: `No recorded delegation policy revisions in '${scope}' scope.` }
    }
    const lines = [
      `Delegation policy history (${scope}, ${history.length} revision${history.length === 1 ? "" : "s"}):`,
      ...history.slice(-10).map((entry) => {
        const reason = entry.reason ? ` — ${entry.reason}` : ""
        return `  rev ${entry.revision} · ${entry.timestamp} · ${entry.updatedBy}${reason}\n    "${entry.policy.statement}"`
      })
    ]
    return { ok: true, output: lines.join("\n") }
  }

  if (sub === "revert") {
    const { scope } = parseScopeFlag(tokens.slice(1))
    const res = deps.store.revert(scope)
    if (res.ok) deps.onPolicyUpdated?.()
    return { ok: res.ok, output: res.message }
  }

  if (sub === "reset") {
    const { scope } = parseScopeFlag(tokens.slice(1))
    const snapshot = deps.store.reset(scope)
    deps.onPolicyUpdated?.()
    return {
      ok: true,
      output: `Reset '${scope}' delegation policy override. Active scope is now '${snapshot.activeScope}' ("${snapshot.policy.statement}").`
    }
  }

  return {
    ok: false,
    output: `Unknown /delegation subcommand '${sub}'. Run /delegation help for usage.`
  }
}

export function executeDelegationSlashCommandSync(
  rawArgs: string,
  deps: Omit<DelegationSlashCommandDeps, "probeAvailabilities" | "setupAntigravity"> & {
    readonly getCachedAvailabilities: () => ReadonlyArray<SubagentHarnessAvailability>
    readonly getAntigravitySetupReportSync?: (() => string) | undefined
  }
): DelegationSlashCommandResult {
  const parsed = parseDelegationSubcommand(rawArgs)
  const needsShow = parsed.sub === "show" || parsed.sub === "status" || parsed.trimmed.length === 0
  const setupTarget = (parsed.tokens[1] ?? "").toLowerCase()
  const needsSetup =
    parsed.sub === "setup" && (setupTarget === "antigravity" || setupTarget === "agy")

  return executeDelegationCommandCore(parsed, {
    store: deps.store,
    getSessionSpentUsd: deps.getSessionSpentUsd,
    availabilities: needsShow ? deps.getCachedAvailabilities() : undefined,
    antigravitySetupReport:
      needsSetup && deps.getAntigravitySetupReportSync
        ? deps.getAntigravitySetupReportSync()
        : undefined,
    hasSetupAntigravity: deps.getAntigravitySetupReportSync !== undefined,
    onPolicyUpdated: deps.onPolicyUpdated
  })
}

export function executeDelegationSlashCommandEffect(
  rawArgs: string,
  deps: DelegationSlashCommandDeps
): Effect.Effect<DelegationSlashCommandResult> {
  return Effect.gen(function* () {
    const parsed = parseDelegationSubcommand(rawArgs)
    const needsShow =
      parsed.sub === "show" || parsed.sub === "status" || parsed.trimmed.length === 0
    const setupTarget = (parsed.tokens[1] ?? "").toLowerCase()
    const needsSetup =
      parsed.sub === "setup" && (setupTarget === "antigravity" || setupTarget === "agy")

    const availabilities = needsShow ? yield* deps.probeAvailabilities() : undefined
    const antigravitySetupReport =
      needsSetup && deps.setupAntigravity ? yield* deps.setupAntigravity() : undefined

    return executeDelegationCommandCore(parsed, {
      store: deps.store,
      getSessionSpentUsd: deps.getSessionSpentUsd,
      availabilities,
      antigravitySetupReport,
      hasSetupAntigravity: deps.setupAntigravity !== undefined,
      onPolicyUpdated: deps.onPolicyUpdated
    })
  })
}
