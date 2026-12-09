import { randomUUID } from "node:crypto"
import vm from "node:vm"
import { Clock, Data, Effect, Schema } from "effect"
import {
  CAPABILITY_EFFECT_KINDS,
  type CapabilityAuthDenialCode,
  type CapabilityDefinition,
  type CapabilityEffectKind,
  type CapabilityEvalCase,
  type CapabilityGrantV1,
  canonicalizeJson,
  checkGrantAuthorizesEffect,
  detectManifestSensitiveLeaks
} from "@openagentsinc/shared/capability-grants.ts"
import {
  buildDefaultPluginToolSpec,
  classifyEpisode289CapabilityRoute,
  computePluginCompiledArtifactId,
  computePluginSignatureDigest,
  evaluatePluginQuarantineGate,
  matchRegisteredPlugin,
  suggestPluginSlugFromPrompt,
  SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
  SynthesizedPluginManifestV1,
  tokenizeIntent,
  verifyPluginManifestForRegistration,
  type DetectMissingCapabilityRequest,
  type MissingCapabilityDetection,
  type PluginDraftGuidance,
  type RegisteredPluginMatch,
  type SynthesizedPluginEvalCase,
  type SynthesizedPluginEvalCaseResult
} from "@openagentsinc/shared/test-time-capabilities.ts"
import type { CapabilityGrantServiceApi } from "./CapabilityGrantService.ts"

/**
 * Isolated Capability Runner & Episode 289 Test-Time Plugin Synthesis Engine (#14604 U4).
 *
 * Extracted from `TestTimeCapabilityService.ts` to keep modules focused and well below
 * the `check:arch` line ceiling while sharing the exact NIP-CAP isolated sandbox runner
 * and assertion evaluator between ADE-5 capabilities and Episode 289 synthesized plugins.
 */

export class TestTimeCapabilityError extends Data.TaggedError("TestTimeCapabilityError")<{
  readonly code:
    | CapabilityAuthDenialCode
    | "not_found"
    | "invalid_input"
    | "eval_required"
    | "eval_cases_required"
    | "undeclared_effect"
    | "operational_grant_required"
    | "execution_error"
    | "manifest_leak_detected"
    | "quarantine_rejected"
  readonly message: string
  readonly status: number
  readonly effect?: CapabilityEffectKind | undefined
}> {}

export class SandboxAuthorizationThrownError extends Data.TaggedError(
  "SandboxAuthorizationThrownError"
)<{
  readonly code: CapabilityAuthDenialCode
  readonly effect: CapabilityEffectKind
  readonly message: string
}> {
  constructor(code: CapabilityAuthDenialCode, effect: CapabilityEffectKind, message: string) {
    super({ code, effect, message })
  }
}

export const MAX_SANDBOX_TIMEOUT_MS = 2_000
export const DEFAULT_SANDBOX_TIMEOUT_MS = 250
export const MAX_OUTPUT_BYTES = 65_536

export const slugifyCapabilityName = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return cleaned.length > 0 ? cleaned : "capability"
}

export const clonePlainJson = (value: unknown): unknown => {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}

export const deepEqualJson = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i])) return false
    }
    return true
  }
  if (typeof a === "object" && typeof b === "object") {
    const recA = a as Record<string, unknown>
    const recB = b as Record<string, unknown>
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined)
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined)
    if (keysA.length !== keysB.length) return false
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(recB, key)) return false
      if (!deepEqualJson(recA[key], recB[key])) return false
    }
    return true
  }
  return false
}

const readPath = (root: unknown, dottedPath: string): unknown => {
  const segments = dottedPath.split(".").filter((s) => s.length > 0)
  let current: unknown = root
  for (const seg of segments) {
    if (current === null || current === undefined || typeof current !== "object") return undefined
    current = (current as Record<string, unknown>)[seg]
  }
  return current
}

const renderTemplateValue = (
  template: unknown,
  ctx: {
    readonly item?: unknown
    readonly index?: number
    readonly input: unknown
    readonly state: Record<string, unknown>
  }
): unknown => {
  if (typeof template === "string") {
    const exactMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(template)
    if (exactMatch) {
      const expr = exactMatch[1]!
      if (expr === "item") return ctx.item ?? null
      if (expr === "index") return ctx.index ?? 0
      if (expr.startsWith("item.")) return readPath(ctx.item, expr.slice(5)) ?? null
      if (expr.startsWith("input.")) return readPath(ctx.input, expr.slice(6)) ?? null
      if (expr.startsWith("state.")) return readPath(ctx.state, expr.slice(6)) ?? null
    }
    return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_all, expr: string) => {
      if (expr === "item") return String(ctx.item ?? "")
      if (expr === "index") return String(ctx.index ?? 0)
      if (expr.startsWith("item.")) return String(readPath(ctx.item, expr.slice(5)) ?? "")
      if (expr.startsWith("input.")) return String(readPath(ctx.input, expr.slice(6)) ?? "")
      if (expr.startsWith("state.")) return String(readPath(ctx.state, expr.slice(6)) ?? "")
      return ""
    })
  }
  if (Array.isArray(template)) {
    return template.map((entry) => renderTemplateValue(entry, ctx))
  }
  if (template !== null && typeof template === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      out[k] = renderTemplateValue(v, ctx)
    }
    return out
  }
  return template
}

interface DeclarativeStep {
  readonly op: string
  readonly field?: string
  readonly from?: string
  readonly as?: string
  readonly prefix?: string
  readonly stripPrefix?: boolean
  readonly contains?: string
  readonly notContains?: string
  readonly minLength?: number
  readonly delimiter?: string
  readonly template?: unknown
  readonly fields?: ReadonlyArray<string>
  readonly value?: unknown
  readonly effect?: CapabilityEffectKind
  readonly targetPath?: string
  readonly targetHost?: string
  readonly isMutation?: boolean
}

const isCapabilityEffectKind = (val: unknown): val is CapabilityEffectKind =>
  typeof val === "string" && (CAPABILITY_EFFECT_KINDS as ReadonlyArray<string>).includes(val)

export interface RunnerExecutionOutcome {
  readonly output: unknown
  readonly checkedEffects: ReadonlyArray<CapabilityEffectKind>
}

export const runIsolatedCapability = (params: {
  readonly capability: CapabilityDefinition
  readonly grant: CapabilityGrantV1
  readonly input: unknown
  readonly nowMs: number
  readonly timeoutMs: number
}): RunnerExecutionOutcome => {
  const { capability, grant, nowMs, timeoutMs } = params
  const plainInput = clonePlainJson(params.input)
  const checkedEffects = new Set<CapabilityEffectKind>()
  let callCounter = 0

  const enforceEffect = (
    effect: CapabilityEffectKind,
    opts?: {
      readonly targetPath?: string | undefined
      readonly targetHost?: string | undefined
      readonly isMutation?: boolean | undefined
    }
  ): void => {
    callCounter += 1
    checkedEffects.add(effect)
    const verdict = checkGrantAuthorizesEffect(grant, effect, {
      declaredEffects: capability.declaredEffects,
      nowMs,
      capabilityId: capability.capabilityId,
      callCount: callCounter,
      ...(opts?.targetPath !== undefined ? { targetPath: opts.targetPath } : {}),
      ...(opts?.targetHost !== undefined ? { targetHost: opts.targetHost } : {}),
      ...(opts?.isMutation !== undefined ? { isMutation: opts.isMutation } : {})
    })
    if (!verdict.allowed) {
      throw new SandboxAuthorizationThrownError(verdict.code, effect, verdict.reason)
    }
  }

  if (capability.implementationKind === "declarative_pipeline") {
    let spec: { readonly steps?: ReadonlyArray<DeclarativeStep> }
    try {
      spec = JSON.parse(capability.implementationSource) as {
        readonly steps?: ReadonlyArray<DeclarativeStep>
      }
    } catch (err) {
      throw new Error(
        `Invalid declarative_pipeline JSON: ${err instanceof Error ? err.message : String(err)}`
      )
    }
    if (!spec || !Array.isArray(spec.steps)) {
      throw new Error('declarative_pipeline requires a JSON object with a "steps" array.')
    }

    if (capability.declaredEffects.reads) {
      enforceEffect("reads")
    }

    const state: Record<string, unknown> = {}
    let explicitReturn: unknown = undefined
    let hasExplicitReturn = false

    const resolveSource = (step: DeclarativeStep): unknown => {
      if (step.from !== undefined) {
        return step.from.startsWith("input.")
          ? readPath(plainInput, step.from.slice(6))
          : readPath(state, step.from)
      }
      if (step.field !== undefined) {
        return readPath(plainInput, step.field)
      }
      return plainInput
    }

    for (const step of spec.steps) {
      const targetKey = step.as ?? "result"
      switch (step.op) {
        case "extract_lines": {
          const raw = resolveSource(step)
          const text = typeof raw === "string" ? raw : ""
          const lines = text
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0)
            .filter((l) => (step.prefix ? l.startsWith(step.prefix) : true))
            .filter((l) => (step.contains ? l.includes(step.contains) : true))
            .filter((l) => (step.notContains ? !l.includes(step.notContains) : true))
            .map((l) =>
              step.prefix && step.stripPrefix !== false ? l.slice(step.prefix.length).trim() : l
            )
            .filter((l) => l.length > 0)
          state[targetKey] = lines
          break
        }
        case "split": {
          const raw = resolveSource(step)
          const text = typeof raw === "string" ? raw : ""
          const delim = step.delimiter ?? ","
          state[targetKey] = text
            .split(delim)
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
          break
        }
        case "filter": {
          const src = resolveSource(step)
          const arr = Array.isArray(src) ? src : []
          state[targetKey] = arr.filter((item) => {
            const s = typeof item === "string" ? item : JSON.stringify(item)
            if (step.contains && !s.includes(step.contains)) return false
            if (step.notContains && s.includes(step.notContains)) return false
            if (step.minLength !== undefined && s.length < step.minLength) return false
            return true
          })
          break
        }
        case "dedupe": {
          const src = resolveSource(step)
          const arr = Array.isArray(src) ? src : []
          const seen = new Set<string>()
          const unique: Array<unknown> = []
          for (const item of arr) {
            const key = canonicalizeJson(item)
            if (!seen.has(key)) {
              seen.add(key)
              unique.push(item)
            }
          }
          state[targetKey] = unique
          break
        }
        case "map_template": {
          const src = resolveSource(step)
          const arr = Array.isArray(src) ? src : []
          state[targetKey] = arr.map((item, index) =>
            renderTemplateValue(step.template ?? "{{item}}", {
              item,
              index,
              input: plainInput,
              state
            })
          )
          break
        }
        case "count": {
          const src = resolveSource(step)
          state[targetKey] = Array.isArray(src) ? src.length : 0
          break
        }
        case "set": {
          state[targetKey] = renderTemplateValue(step.value ?? null, {
            input: plainInput,
            state
          })
          break
        }
        case "require_effect": {
          if (!isCapabilityEffectKind(step.effect)) {
            throw new Error(`Invalid effect kind "${String(step.effect)}" in require_effect step.`)
          }
          enforceEffect(step.effect, {
            targetPath: step.targetPath,
            targetHost: step.targetHost,
            isMutation: step.isMutation
          })
          break
        }
        case "return": {
          hasExplicitReturn = true
          if (step.fields && step.fields.length > 0) {
            const out: Record<string, unknown> = {}
            for (const f of step.fields) {
              out[f] = Object.prototype.hasOwnProperty.call(state, f)
                ? state[f]
                : readPath(plainInput, f)
            }
            explicitReturn = out
          } else if (step.template !== undefined) {
            explicitReturn = renderTemplateValue(step.template, {
              input: plainInput,
              state
            })
          } else if (step.from !== undefined) {
            explicitReturn = resolveSource(step)
          } else {
            explicitReturn = state
          }
          break
        }
        default:
          throw new Error(`Unsupported declarative_pipeline step op "${step.op}".`)
      }
    }

    const finalOut = clonePlainJson(hasExplicitReturn ? explicitReturn : state)
    const serialized = JSON.stringify(finalOut) ?? "null"
    if (Buffer.byteLength(serialized, "utf8") > MAX_OUTPUT_BYTES) {
      throw new Error(`Capability output exceeds ${MAX_OUTPUT_BYTES} byte limit.`)
    }
    return { output: finalOut, checkedEffects: Array.from(checkedEffects) }
  }

  const capBridge = Object.freeze({
    purpose: grant.purpose,
    read: (targetPath: string, fallbackValue?: unknown) => {
      enforceEffect("reads", { targetPath })
      return clonePlainJson(fallbackValue ?? { path: targetPath, read: true })
    },
    write: (targetPath: string, payload: unknown) => {
      enforceEffect("writes", { targetPath })
      return clonePlainJson({ ok: true, targetPath, written: payload })
    },
    fetch: (host: string, payload?: unknown, opts?: { readonly isMutation?: boolean }) => {
      enforceEffect("network", {
        targetHost: host,
        isMutation: opts?.isMutation ?? true
      })
      return clonePlainJson({ ok: true, host, payload: payload ?? null })
    },
    exec: (command: string) => {
      enforceEffect("process")
      return clonePlainJson({ ok: true, command })
    },
    delegate: (targetCapabilityId: string, payload?: unknown) => {
      enforceEffect("delegates")
      return clonePlainJson({ ok: true, targetCapabilityId, payload: payload ?? null })
    }
  })

  const sandbox = Object.create(null) as Record<string, unknown>
  sandbox["input"] = plainInput
  sandbox["cap"] = capBridge
  sandbox["process"] = undefined
  sandbox["require"] = undefined
  sandbox["module"] = undefined
  sandbox["exports"] = undefined
  sandbox["Buffer"] = undefined
  sandbox["global"] = undefined
  sandbox["fetch"] = undefined
  sandbox["setTimeout"] = undefined
  sandbox["setInterval"] = undefined

  const vmCtx = vm.createContext(sandbox, {
    name: `openagents-capability-${capability.capabilityId}`,
    codeGeneration: { strings: false, wasm: false }
  })

  const wrappedSource = `(() => {\n"use strict";\n${capability.implementationSource}\n})()`
  const script = new vm.Script(wrappedSource, {
    filename: `capability-${capability.capabilityId}.js`
  })
  const rawResult = script.runInContext(vmCtx, { timeout: timeoutMs })
  const finalOut = clonePlainJson(rawResult)
  const serialized = JSON.stringify(finalOut) ?? "null"
  if (Buffer.byteLength(serialized, "utf8") > MAX_OUTPUT_BYTES) {
    throw new Error(`Capability output exceeds ${MAX_OUTPUT_BYTES} byte limit.`)
  }
  return { output: finalOut, checkedEffects: Array.from(checkedEffects) }
}

export const evaluateCaseAssertions = (
  evalCase: Pick<
    CapabilityEvalCase,
    "expectedOutput" | "expectedContains" | "mustNotContain" | "expectedMinItems"
  > & { readonly expectReject?: boolean | undefined },
  actualOutput: unknown,
  rejected = false
): { readonly passed: boolean; readonly diff: string | null } => {
  const diffs: Array<string> = []
  const actualJson = JSON.stringify(actualOutput) ?? "null"

  if (evalCase.expectReject === true && !rejected) {
    diffs.push("Expected negative/boundary case to be rejected, but handler accepted it")
  }
  if (evalCase.expectReject === false && rejected) {
    diffs.push("Handler unexpectedly rejected a valid positive case")
  }

  if (evalCase.expectedOutput !== undefined) {
    const expectedPlain = clonePlainJson(evalCase.expectedOutput)
    if (!deepEqualJson(actualOutput, expectedPlain)) {
      diffs.push(`Expected ${JSON.stringify(expectedPlain)}, got ${actualJson}`)
    }
  }

  if (evalCase.expectedContains && evalCase.expectedContains.length > 0) {
    for (const needle of evalCase.expectedContains) {
      if (!actualJson.includes(needle)) {
        diffs.push(`Output missing expected substring "${needle}"`)
      }
    }
  }

  if (evalCase.mustNotContain && evalCase.mustNotContain.length > 0) {
    for (const forbidden of evalCase.mustNotContain) {
      if (actualJson.includes(forbidden)) {
        diffs.push(`Output contained forbidden substring "${forbidden}"`)
      }
    }
  }

  if (evalCase.expectedMinItems !== undefined) {
    let count = 0
    if (Array.isArray(actualOutput)) {
      count = actualOutput.length
    } else if (actualOutput && typeof actualOutput === "object") {
      const firstArr = Object.values(actualOutput as Record<string, unknown>).find((v) =>
        Array.isArray(v)
      ) as ReadonlyArray<unknown> | undefined
      count = firstArr ? firstArr.length : 0
    }
    if (count < evalCase.expectedMinItems) {
      diffs.push(`Expected at least ${evalCase.expectedMinItems} item(s), got ${count}`)
    }
  }

  return {
    passed: diffs.length === 0,
    diff: diffs.length > 0 ? diffs.join("; ") : null
  }
}

// ---------------------------------------------------------------------------
// Episode 289 Interactive Test-Time Plugin Synthesis Loop & Live Registry
// ---------------------------------------------------------------------------

export interface SynthesizedPluginExecutionOutput {
  readonly output: unknown
  readonly sideEffects?: ReadonlyArray<string> | undefined
  readonly rejected?: boolean | undefined
}

export interface SynthesizedPluginExecutorContext {
  readonly evalCase: SynthesizedPluginEvalCase
  readonly draft: SynthesizedPluginManifestV1
  readonly reportSideEffect: (effect: string) => void
}

export type SynthesizedPluginExecutor = (
  input: unknown,
  context: SynthesizedPluginExecutorContext
) =>
  | SynthesizedPluginExecutionOutput
  | Effect.Effect<SynthesizedPluginExecutionOutput, unknown>
  | Promise<SynthesizedPluginExecutionOutput>

export interface RegisterVerifiedPluginOptions {
  readonly accountId?: string | undefined
  readonly scope?: "account" | "shared" | undefined
}

export interface Episode289PluginSynthesisApi {
  readonly detectMissingCapability: (
    request: DetectMissingCapabilityRequest
  ) => Effect.Effect<MissingCapabilityDetection>
  readonly draftPluginAndEvals: (
    request: DetectMissingCapabilityRequest,
    userGuidance?: PluginDraftGuidance | undefined
  ) => Effect.Effect<SynthesizedPluginManifestV1, TestTimeCapabilityError>
  readonly runPluginEvalsAndQuarantine: (
    draft: SynthesizedPluginManifestV1,
    executor?: SynthesizedPluginExecutor | undefined
  ) => Effect.Effect<SynthesizedPluginManifestV1, TestTimeCapabilityError>
  readonly registerVerifiedPlugin: (
    quarantinedManifest: SynthesizedPluginManifestV1,
    opts?: RegisterVerifiedPluginOptions | undefined
  ) => Effect.Effect<SynthesizedPluginManifestV1, TestTimeCapabilityError>
  readonly listVerifiedPlugins: (
    accountId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<SynthesizedPluginManifestV1>>
  readonly findMatchingVerifiedPlugin: (
    prompt: string,
    accountId?: string | undefined
  ) => Effect.Effect<RegisteredPluginMatch | null>
}

const DEFAULT_MEETING_NOTES_LINEAR_PIPELINE = JSON.stringify({
  steps: [
    {
      op: "extract_lines",
      field: "notes",
      prefix: "- [ ]",
      stripPrefix: true,
      as: "rawActions"
    },
    {
      op: "dedupe",
      from: "rawActions",
      as: "actions"
    },
    {
      op: "map_template",
      from: "actions",
      template: {
        title: "{{item}}",
        team: "{{input.team}}",
        status: "Todo"
      },
      as: "tickets"
    },
    {
      op: "count",
      from: "tickets",
      as: "ticketCount"
    },
    {
      op: "return",
      fields: ["tickets", "ticketCount"]
    }
  ]
})

const DEFAULT_GENERIC_ITEM_PIPELINE = JSON.stringify({
  steps: [
    {
      op: "extract_lines",
      field: "text",
      prefix: "- ",
      stripPrefix: true,
      as: "rawItems"
    },
    {
      op: "dedupe",
      from: "rawItems",
      as: "items"
    },
    {
      op: "count",
      from: "items",
      as: "itemCount"
    },
    {
      op: "return",
      fields: ["items", "itemCount"]
    }
  ]
})

const isMeetingNotesLinearPrompt = (prompt: string): boolean => {
  const lower = prompt.toLowerCase()
  return lower.includes("linear") && (lower.includes("meeting") || lower.includes("notes"))
}

const toTitleCase = (slug: string): string =>
  slug
    .split("-")
    .filter((p) => p.length > 0)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join(" ")

const buildDefaultDraftBlueprint = (
  prompt: string,
  userGuidance?: PluginDraftGuidance | undefined
): {
  readonly pluginId: string
  readonly name: string
  readonly description: string
  readonly triggerIntent: string
  readonly triggerKeywords: ReadonlyArray<string>
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly outputSchema: Readonly<Record<string, unknown>>
  readonly implementationSource: string
  readonly evalCases: ReadonlyArray<SynthesizedPluginEvalCase>
} => {
  const meetingLinear = isMeetingNotesLinearPrompt(prompt)
  const inferredId = meetingLinear
    ? "meeting-notes-to-linear"
    : suggestPluginSlugFromPrompt(prompt)
  const pluginId = userGuidance?.pluginId?.trim() || inferredId
  const name =
    userGuidance?.name?.trim() ||
    (meetingLinear ? "Meeting Notes to Linear Tickets" : toTitleCase(pluginId))
  const triggerIntent = userGuidance?.triggerIntent?.trim() || prompt.trim()

  const guidanceNotes: Array<string> = []
  if (userGuidance?.shouldDo && userGuidance.shouldDo.length > 0) {
    guidanceNotes.push(`Should do: ${userGuidance.shouldDo.join("; ")}`)
  }
  if (userGuidance?.shouldNotDo && userGuidance.shouldNotDo.length > 0) {
    guidanceNotes.push(`Should not do: ${userGuidance.shouldNotDo.join("; ")}`)
  }
  const baseDesc =
    userGuidance?.description?.trim() ||
    (meetingLinear
      ? "Convert meeting notes action items into structured Linear tickets (one ticket per action)."
      : `Synthesized test-time plugin for: ${triggerIntent}.`)
  const description =
    guidanceNotes.length > 0 ? `${baseDesc} (${guidanceNotes.join(" | ")})` : baseDesc

  const triggerKeywords = Array.from(
    new Set([
      ...tokenizeIntent(triggerIntent),
      ...tokenizeIntent(pluginId),
      ...(userGuidance?.triggerKeywords ?? [])
    ])
  )

  if (meetingLinear) {
    const inputSchema: Readonly<Record<string, unknown>> = userGuidance?.inputSchema ?? {
      type: "object",
      required: ["notes", "team"],
      properties: {
        notes: { type: "string", description: "Raw markdown meeting notes with checklist items" },
        team: { type: "string", description: "Target Linear team key (e.g. ENG)" }
      }
    }
    const outputSchema: Readonly<Record<string, unknown>> = userGuidance?.outputSchema ?? {
      type: "object",
      required: ["tickets", "ticketCount"],
      properties: {
        tickets: {
          type: "array",
          items: {
            type: "object",
            required: ["title", "team", "status"],
            properties: {
              title: { type: "string" },
              team: { type: "string" },
              status: { type: "string" }
            }
          }
        },
        ticketCount: { type: "number" }
      }
    }
    const evalCases: ReadonlyArray<SynthesizedPluginEvalCase> = userGuidance?.evalCases ?? [
      {
        caseId: "pos_dev_one_ticket_per_action",
        kind: "positive",
        split: "dev",
        description: "Creates one Linear ticket per unchecked action item",
        input: {
          notes:
            "Sprint Sync\n- [ ] Wire Episode 289 capability routes\n- [ ] Add Ch 274 quarantine receipt\nFYI: Design review moved to Friday",
          team: "ENG"
        },
        expectedOutput: {
          tickets: [
            { title: "Wire Episode 289 capability routes", team: "ENG", status: "Todo" },
            { title: "Add Ch 274 quarantine receipt", team: "ENG", status: "Todo" }
          ],
          ticketCount: 2
        },
        mustNotContain: ["FYI: Design review"],
        forbidSideEffects: true
      },
      {
        caseId: "neg_dev_no_actions_fyi_only",
        kind: "negative",
        split: "dev",
        description: "Creates zero tickets when notes only contain FYI discussion and completed items",
        input: {
          notes: "Weekly status\nFYI: All services green\n- [x] Already shipped yesterday",
          team: "ENG"
        },
        expectedOutput: { tickets: [], ticketCount: 0 },
        forbidSideEffects: true
      },
      {
        caseId: "boundary_holdout_dedupe_and_whitespace",
        kind: "boundary",
        split: "holdout",
        description: "Deduplicates repeated action items and skips blank/empty checklist markers",
        input: {
          notes: "\n- [ ]   \n- [ ] Rotate staging credentials\n- [ ] Rotate staging credentials\n",
          team: "SEC"
        },
        expectedOutput: {
          tickets: [{ title: "Rotate staging credentials", team: "SEC", status: "Todo" }],
          ticketCount: 1
        },
        forbidSideEffects: true
      },
      {
        caseId: "neg_holdout_empty_notes",
        kind: "negative",
        split: "holdout",
        description: "Handles empty meeting notes safely without creating tickets",
        input: { notes: "   \n\n  ", team: "ENG" },
        expectedOutput: { tickets: [], ticketCount: 0 },
        forbidSideEffects: true
      }
    ]
    return {
      pluginId,
      name,
      description,
      triggerIntent,
      triggerKeywords,
      inputSchema,
      outputSchema,
      implementationSource: DEFAULT_MEETING_NOTES_LINEAR_PIPELINE,
      evalCases
    }
  }

  const inputSchema: Readonly<Record<string, unknown>> = userGuidance?.inputSchema ?? {
    type: "object",
    required: ["text"],
    properties: { text: { type: "string" } }
  }
  const outputSchema: Readonly<Record<string, unknown>> = userGuidance?.outputSchema ?? {
    type: "object",
    required: ["items", "itemCount"],
    properties: {
      items: { type: "array", items: { type: "string" } },
      itemCount: { type: "number" }
    }
  }
  const evalCases: ReadonlyArray<SynthesizedPluginEvalCase> = userGuidance?.evalCases ?? [
    {
      caseId: "pos_dev_extract_items",
      kind: "positive",
      split: "dev",
      description: "Extracts structured bullet items from valid input",
      input: { text: "Header\n- First task\n- Second task" },
      expectedOutput: { items: ["First task", "Second task"], itemCount: 2 },
      forbidSideEffects: true
    },
    {
      caseId: "neg_dev_no_matching_items",
      kind: "negative",
      split: "dev",
      description: "Returns zero items for plain narrative with no bullet entries",
      input: { text: "Just a status note with no bullet items." },
      expectedOutput: { items: [], itemCount: 0 },
      forbidSideEffects: true
    },
    {
      caseId: "boundary_holdout_dedupe_empty",
      kind: "boundary",
      split: "holdout",
      description: "Deduplicates repeated entries and ignores blank lines on holdout split",
      input: { text: "\n- Repeat item\n- Repeat item\n-   \n" },
      expectedOutput: { items: ["Repeat item"], itemCount: 1 },
      forbidSideEffects: true
    }
  ]

  return {
    pluginId,
    name,
    description,
    triggerIntent,
    triggerKeywords,
    inputSchema,
    outputSchema,
    implementationSource: DEFAULT_GENERIC_ITEM_PIPELINE,
    evalCases
  }
}

const isExecutionEnvelope = (value: unknown): value is SynthesizedPluginExecutionOutput =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  ("output" in value || "sideEffects" in value || "rejected" in value)

export const makeEpisode289PluginSynthesisEngine = (
  grantService: CapabilityGrantServiceApi
): Episode289PluginSynthesisApi => {
  const sharedVerifiedPlugins = new Map<string, SynthesizedPluginManifestV1>()
  const accountVerifiedPlugins = new Map<string, Map<string, SynthesizedPluginManifestV1>>()

  const collectVerifiedPlugins = (accountId?: string): ReadonlyArray<SynthesizedPluginManifestV1> => {
    const merged = new Map<string, SynthesizedPluginManifestV1>()
    for (const [id, plugin] of sharedVerifiedPlugins.entries()) {
      merged.set(id, plugin)
    }
    const cleanAcct = accountId?.trim()
    if (cleanAcct) {
      const acctMap = accountVerifiedPlugins.get(cleanAcct)
      if (acctMap) {
        for (const [id, plugin] of acctMap.entries()) {
          merged.set(id, plugin)
        }
      }
    }
    return Array.from(merged.values())
  }

  const listVerifiedPlugins: Episode289PluginSynthesisApi["listVerifiedPlugins"] = (accountId) =>
    Effect.sync(() => collectVerifiedPlugins(accountId))

  const findMatchingVerifiedPlugin: Episode289PluginSynthesisApi["findMatchingVerifiedPlugin"] = (
    prompt,
    accountId
  ) =>
    Effect.sync(() => matchRegisteredPlugin(prompt, collectVerifiedPlugins(accountId)))

  const detectMissingCapability: Episode289PluginSynthesisApi["detectMissingCapability"] = (
    request
  ) =>
    Effect.sync(() => {
      const plugins = collectVerifiedPlugins(request.accountId)
      const classified = classifyEpisode289CapabilityRoute(request.prompt, {
        repo: request.repo,
        registeredPlugins: plugins
      })
      return classified.detection
    })

  const draftPluginAndEvals: Episode289PluginSynthesisApi["draftPluginAndEvals"] = (
    request,
    userGuidance
  ) =>
    Effect.gen(function*() {
      const trimmedPrompt = request.prompt.trim()
      if (trimmedPrompt.length === 0) {
        return yield* Effect.fail(
          new TestTimeCapabilityError({
            code: "invalid_input",
            message: "Cannot draft a synthesized plugin from an empty prompt.",
            status: 400
          })
        )
      }
      const blueprint = buildDefaultDraftBlueprint(trimmedPrompt, userGuidance)
      const toolSpec = userGuidance?.toolSpec
        ? buildDefaultPluginToolSpec(userGuidance.toolSpec)
        : buildDefaultPluginToolSpec({
            kind: "declarative_pipeline",
            declaredEffects: {
              reads: true,
              writes: false,
              network: false,
              process: false,
              delegates: false
            },
            implementationSource: blueprint.implementationSource,
            sideEffectsAllowedDuringEval: false
          })

      const examplePrompts = Array.from(
        new Set([trimmedPrompt, ...(userGuidance?.examplePrompts ?? [])])
      )

      const base = {
        schema: SYNTHESIZED_PLUGIN_MANIFEST_SCHEMA_ID,
        pluginId: blueprint.pluginId,
        version: userGuidance?.version?.trim() || "1.0.0",
        name: blueprint.name,
        description: blueprint.description,
        triggerIntent: blueprint.triggerIntent,
        triggerKeywords: [...blueprint.triggerKeywords],
        examplePrompts,
        inputSchema: { ...blueprint.inputSchema },
        outputSchema: { ...blueprint.outputSchema },
        toolSpec,
        evalCases: blueprint.evalCases.map((c) => ({ ...c })),
        quarantineReceipt: null,
        registeredAtMs: null
      }

      const signatureDigest = computePluginSignatureDigest(base)
      const compiledArtifactId = computePluginCompiledArtifactId(base)

      return {
        ...base,
        signatureDigest,
        compiledArtifactId
      } satisfies SynthesizedPluginManifestV1
    })

  const runSingleCaseWithExecutor = (
    draft: SynthesizedPluginManifestV1,
    evalCase: SynthesizedPluginEvalCase,
    executor: SynthesizedPluginExecutor
  ): Effect.Effect<SynthesizedPluginEvalCaseResult> =>
    Effect.gen(function*() {
      const startedMs = yield* Clock.currentTimeMillis
      const reportedSideEffects: Array<string> = []
      const reportSideEffect = (effect: string) => {
        const clean = effect.trim()
        if (clean.length > 0 && !reportedSideEffects.includes(clean)) {
          reportedSideEffects.push(clean)
        }
      }

      const toExecError = (err: unknown): TestTimeCapabilityError =>
        err instanceof TestTimeCapabilityError
          ? err
          : new TestTimeCapabilityError({
              code: "execution_error",
              message: err instanceof Error ? err.message : String(err),
              status: 500
            })

      const outcome = yield* Effect.try({
        try: () =>
          executor(clonePlainJson(evalCase.input), {
            evalCase,
            draft,
            reportSideEffect
          }),
        catch: toExecError
      }).pipe(
        Effect.flatMap((raw) => {
          if (Effect.isEffect(raw)) {
            return (raw as Effect.Effect<SynthesizedPluginExecutionOutput, unknown>).pipe(
              Effect.mapError(toExecError)
            )
          }
          if (
            raw !== null &&
            typeof raw === "object" &&
            "then" in raw &&
            typeof (raw as PromiseLike<unknown>).then === "function"
          ) {
            return Effect.tryPromise({
              try: () => raw as Promise<SynthesizedPluginExecutionOutput>,
              catch: toExecError
            })
          }
          return Effect.succeed(raw as SynthesizedPluginExecutionOutput)
        }),
        Effect.result
      )

      const finishedMs = yield* Clock.currentTimeMillis
      const durationMs = Math.max(0, finishedMs - startedMs)

      if (outcome._tag === "Failure") {
        const errMsg = outcome.failure.message
        return {
          caseId: evalCase.caseId,
          kind: evalCase.kind,
          split: evalCase.split,
          description: evalCase.description,
          passed: false,
          actualOutput: null,
          ...(evalCase.expectedOutput !== undefined ? { expectedOutput: evalCase.expectedOutput } : {}),
          rejected: false,
          sideEffectsObserved: reportedSideEffects,
          diff: errMsg,
          error: errMsg,
          durationMs
        }
      }

      const rawVal = outcome.success
      const actualOutput = clonePlainJson(isExecutionEnvelope(rawVal) ? rawVal.output : rawVal)
      const rejected = isExecutionEnvelope(rawVal) ? rawVal.rejected === true : false
      if (isExecutionEnvelope(rawVal) && Array.isArray(rawVal.sideEffects)) {
        for (const eff of rawVal.sideEffects) {
          reportSideEffect(eff)
        }
      }

      const outputLeaks = detectManifestSensitiveLeaks(JSON.stringify(actualOutput) ?? "")
      for (const leak of outputLeaks) {
        reportSideEffect(`output_leak:${leak}`)
      }

      const assertion = evaluateCaseAssertions(evalCase, actualOutput, rejected)
      const sideEffectViolated =
        evalCase.forbidSideEffects !== false && reportedSideEffects.length > 0
      const diffParts: Array<string> = []
      if (assertion.diff) diffParts.push(assertion.diff)
      if (sideEffectViolated) {
        diffParts.push(`Untrusted side effects during eval: ${reportedSideEffects.join(", ")}`)
      }

      return {
        caseId: evalCase.caseId,
        kind: evalCase.kind,
        split: evalCase.split,
        description: evalCase.description,
        passed: assertion.passed && !sideEffectViolated,
        actualOutput,
        ...(evalCase.expectedOutput !== undefined ? { expectedOutput: evalCase.expectedOutput } : {}),
        rejected,
        sideEffectsObserved: reportedSideEffects,
        diff: diffParts.length > 0 ? diffParts.join("; ") : null,
        error: null,
        durationMs
      }
    })

  const runPluginEvalsAndQuarantine: Episode289PluginSynthesisApi["runPluginEvalsAndQuarantine"] = (
    draft,
    executor
  ) =>
    Effect.gen(function*() {
      const validated = yield* Schema.decodeUnknownEffect(SynthesizedPluginManifestV1)(draft).pipe(
        Effect.mapError(
          (err) =>
            new TestTimeCapabilityError({
              code: "invalid_input",
              message: `Invalid SynthesizedPluginManifestV1 draft: ${String(err)}`,
              status: 400
            })
        )
      )

      const nowMs = yield* Clock.currentTimeMillis
      const caseResults: Array<SynthesizedPluginEvalCaseResult> = []

      if (executor) {
        for (const evalCase of validated.evalCases) {
          const result = yield* runSingleCaseWithExecutor(validated, evalCase, executor)
          caseResults.push(result)
        }
      } else {
        const implSource = validated.toolSpec?.implementationSource?.trim() ?? ""
        const implKind =
          validated.toolSpec?.kind === "sandbox_script" ? "sandbox_script" : "declarative_pipeline"
        if (implSource.length === 0) {
          return yield* Effect.fail(
            new TestTimeCapabilityError({
              code: "invalid_input",
              message:
                "Either an executable executor handler or toolSpec.implementationSource is required to run plugin evals.",
              status: 400
            })
          )
        }
        const declaredEffects = validated.toolSpec?.declaredEffects ?? {
          reads: true,
          writes: false,
          network: false,
          process: false,
          delegates: false
        }
        const evalGrant = yield* grantService
          .issueEvaluationGrant("plugin_quarantine", {
            capabilityId: validated.pluginId,
            capabilityRevision: 1,
            declaredEffects,
            ttlMs: Math.max(10_000, DEFAULT_SANDBOX_TIMEOUT_MS * (validated.evalCases.length + 2))
          })
          .pipe(
            Effect.mapError(
              (err) =>
                new TestTimeCapabilityError({
                  code: "execution_error",
                  message: err.message,
                  status: err.status
                })
            )
          )

        const syntheticDef: CapabilityDefinition = {
          capabilityId: validated.pluginId,
          version: validated.version,
          revision: 1,
          name: validated.name,
          description: validated.description,
          inputSchemaJson: JSON.stringify(validated.inputSchema),
          declaredEffects,
          implementationKind: implKind,
          implementationSource: implSource,
          evalCases: [],
          status: "draft",
          activeGrantId: null,
          createdAtMs: nowMs,
          updatedAtMs: nowMs
        }

        try {
          for (const evalCase of validated.evalCases) {
            const caseStart = yield* Clock.currentTimeMillis
            try {
              const runRes = runIsolatedCapability({
                capability: syntheticDef,
                grant: evalGrant,
                input: evalCase.input,
                nowMs: caseStart,
                timeoutMs: DEFAULT_SANDBOX_TIMEOUT_MS
              })
              const sideEffects: Array<string> = []
              for (const eff of runRes.checkedEffects) {
                if (eff !== "reads") sideEffects.push(eff)
              }
              const leaks = detectManifestSensitiveLeaks(JSON.stringify(runRes.output) ?? "")
              for (const leak of leaks) sideEffects.push(`output_leak:${leak}`)
              const verdict = evaluateCaseAssertions(evalCase, runRes.output, false)
              const caseEnd = yield* Clock.currentTimeMillis
              caseResults.push({
                caseId: evalCase.caseId,
                kind: evalCase.kind,
                split: evalCase.split,
                description: evalCase.description,
                passed: verdict.passed && sideEffects.length === 0,
                actualOutput: runRes.output,
                ...(evalCase.expectedOutput !== undefined
                  ? { expectedOutput: evalCase.expectedOutput }
                  : {}),
                rejected: false,
                sideEffectsObserved: sideEffects,
                diff:
                  verdict.diff ??
                  (sideEffects.length > 0
                    ? `Untrusted side effects during eval: ${sideEffects.join(", ")}`
                    : null),
                error: null,
                durationMs: Math.max(0, caseEnd - caseStart)
              })
            } catch (err) {
              const caseEnd = yield* Clock.currentTimeMillis
              const isAuth = err instanceof SandboxAuthorizationThrownError
              const errMsg = isAuth
                ? `${err.code}: ${err.message}`
                : err instanceof Error
                  ? err.message
                  : String(err)
              caseResults.push({
                caseId: evalCase.caseId,
                kind: evalCase.kind,
                split: evalCase.split,
                description: evalCase.description,
                passed: false,
                actualOutput: null,
                ...(evalCase.expectedOutput !== undefined
                  ? { expectedOutput: evalCase.expectedOutput }
                  : {}),
                rejected: false,
                sideEffectsObserved: isAuth ? [`blocked_${err.effect}`] : [],
                diff: errMsg,
                error: errMsg,
                durationMs: Math.max(0, caseEnd - caseStart)
              })
            }
          }
        } finally {
          yield* grantService
            .revokeGrant("plugin_quarantine", evalGrant.grantId, "Plugin quarantine eval finished")
            .pipe(Effect.ignore)
        }
      }

      const evaluatedAtMs = yield* Clock.currentTimeMillis
      const receipt = evaluatePluginQuarantineGate({
        draft: validated,
        caseResults,
        evaluatedAtMs,
        receiptId: `qrec_${randomUUID().replace(/-/g, "").slice(0, 16)}`
      })

      return {
        ...validated,
        quarantineReceipt: receipt
      }
    })

  const registerVerifiedPlugin: Episode289PluginSynthesisApi["registerVerifiedPlugin"] = (
    quarantinedManifest,
    opts
  ) =>
    Effect.gen(function*() {
      const decoded = yield* Schema.decodeUnknownEffect(SynthesizedPluginManifestV1)(
        quarantinedManifest
      ).pipe(
        Effect.mapError(
          (err) =>
            new TestTimeCapabilityError({
              code: "invalid_input",
              message: `Invalid plugin manifest payload: ${String(err)}`,
              status: 400
            })
        )
      )

      const verified = verifyPluginManifestForRegistration(decoded)
      if (!verified.ok) {
        return yield* Effect.fail(
          new TestTimeCapabilityError({
            code: "quarantine_rejected",
            message: `Plugin "${decoded.pluginId}" refused by Ch 274 quarantine: ${verified.reasons.join(" | ")}`,
            status: 412
          })
        )
      }

      const registeredAtMs = yield* Clock.currentTimeMillis
      const registered: SynthesizedPluginManifestV1 = {
        ...decoded,
        registeredAtMs
      }

      const cleanAcct = opts?.accountId?.trim()
      if (opts?.scope === "account" && cleanAcct) {
        const acctMap = accountVerifiedPlugins.get(cleanAcct) ?? new Map<string, SynthesizedPluginManifestV1>()
        acctMap.set(registered.pluginId, registered)
        accountVerifiedPlugins.set(cleanAcct, acctMap)
      } else {
        sharedVerifiedPlugins.set(registered.pluginId, registered)
      }

      return registered
    })

  return {
    detectMissingCapability,
    draftPluginAndEvals,
    runPluginEvalsAndQuarantine,
    registerVerifiedPlugin,
    listVerifiedPlugins,
    findMatchingVerifiedPlugin
  }
}
