import type { QFastPathRouter } from "./router.ts"
import type { FastPathRuntimeLookupContext } from "./lookups.ts"

export interface FastPathSessionMessageLike {
  readonly role: string
  readonly text: string
  readonly durationMs?: number | undefined
  readonly activities: ReadonlyArray<{ readonly kind: string }>
  readonly stats?: {
    readonly ttftMs?: number | undefined
    readonly outputTokens?: number | undefined
    readonly fastPath?: unknown
  } | undefined
}

export interface FastPathControlEngineLike {
  getFastPathRouter(): QFastPathRouter
  buildFastPathLookupContext(opts?: {
    readonly conversationId?: string | undefined
    readonly cwd?: string | undefined
  }): FastPathRuntimeLookupContext
}

export function listFastPathRulesForEngine(engine: FastPathControlEngineLike) {
  const router = engine.getFastPathRouter()
  const rules = router.registry.listRules()
  return {
    ok: true,
    enabled: router.isEnabled(),
    backgroundPrewarmEnabled: router.isBackgroundPrewarmEnabled(),
    count: rules.length,
    rules,
    lookupProviders: router.registry.listLookupProviderIds(),
    quarantinedPacks: router.registry.getQuarantinedPacks()
  }
}

export function registerFastPathRuleForEngine(
  engine: FastPathControlEngineLike,
  rawRule: unknown
) {
  const rule = engine.getFastPathRouter().registry.registerRule(rawRule)
  return { ok: true, rule }
}

export function updateFastPathRuleForEngine(
  engine: FastPathControlEngineLike,
  id: string,
  patch: {
    readonly mode?: "disabled" | "shadow" | "active" | undefined
    readonly priority?: number | undefined
  }
) {
  const router = engine.getFastPathRouter()
  let rule = router.registry.getRule(id) ?? null
  if (!rule) return null
  if (patch.mode !== undefined) {
    rule = router.registry.setRuleMode(id, patch.mode)
  }
  if (patch.priority !== undefined) {
    rule = router.registry.setRulePriority(id, patch.priority)
  }
  return rule ? { ok: true, rule } : null
}

export function removeFastPathRuleForEngine(engine: FastPathControlEngineLike, id: string) {
  const removed = engine.getFastPathRouter().registry.unregisterRule(id)
  return { ok: true, removed }
}

export async function testFastPathPromptForEngine(
  engine: FastPathControlEngineLike,
  defaultCwd: string,
  input: {
    readonly prompt: string
    readonly cwd?: string | undefined
    readonly conversationId?: string | undefined
    readonly hasActiveSubgoals?: boolean | undefined
    readonly evalOrTbenchProfile?: boolean | undefined
  }
) {
  const router = engine.getFastPathRouter()
  const lookupContext = engine.buildFastPathLookupContext({
    conversationId: input.conversationId,
    cwd: input.cwd ?? defaultCwd
  })
  const res = await router.testPrompt(input.prompt, lookupContext, {
    hasActiveSubgoals: input.hasActiveSubgoals,
    evalOrTbenchProfile: input.evalOrTbenchProfile
  })
  return { ok: true, ...res }
}

export function getFastPathTelemetryForEngine(engine: FastPathControlEngineLike) {
  return { ok: true, ...engine.getFastPathRouter().getTelemetry() }
}

export function verifyFastPathRulesForEngine(engine: FastPathControlEngineLike) {
  return engine.getFastPathRouter().registry.verifyAll()
}

export function mineFastPathCandidatesForEngine(
  engine: FastPathControlEngineLike,
  sessions: Iterable<{ readonly messages: ReadonlyArray<FastPathSessionMessageLike> }>,
  opts?: {
    readonly minTtftMs?: number | undefined
    readonly minCount?: number | undefined
  }
) {
  const router = engine.getFastPathRouter()
  const turns: Array<{
    readonly prompt: string
    readonly reply: string
    readonly ttftMs: number
    readonly toolCallsCount: number
    readonly outputTokens?: number | undefined
  }> = []
  for (const rec of sessions) {
    for (let i = 0; i < rec.messages.length - 1; i++) {
      const u = rec.messages[i]!
      const a = rec.messages[i + 1]!
      if (u.role === "user" && a.role === "assistant" && !a.stats?.fastPath) {
        turns.push({
          prompt: u.text,
          reply: a.text,
          ttftMs: a.stats?.ttftMs ?? a.durationMs ?? 0,
          toolCallsCount: a.activities.filter((act) => act.kind !== "thought").length,
          ...(a.stats?.outputTokens !== undefined ? { outputTokens: a.stats.outputTokens } : {})
        })
      }
    }
  }
  const candidates = router.mineCandidates(turns, opts)
  return { ok: true, scannedTurns: turns.length, count: candidates.length, candidates }
}
