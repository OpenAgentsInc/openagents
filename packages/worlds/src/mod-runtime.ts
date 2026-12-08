/**
 * Versioned, capability-sandboxed, deterministic mod runtime and custom content
 * schemas for OpenAgents GameBuilder worlds.
 *
 * - Stable Mod API v1 (`MOD_API_VERSION = 1`) with forward-compatibility adapter
 *   for v2 host engine internals so existing v1 mods survive engine updates.
 * - Executes untrusted mod hooks inside an isolated Node `vm.createContext`
 *   sandbox (`codeGeneration: { strings: false, wasm: false }`,
 *   `microtaskMode: "afterEvaluate"`, zero outer-realm object/function exposure,
 *   hard CPU timeout, bounded output/memory quotas, and deterministic seeded RNG).
 * - Browser-safe: loads `node:vm` via `process.getBuiltinModule("node:vm")` only
 *   when running under Node, and exposes pure-JS static validation everywhere.
 */

import { Schema } from "effect"

export const MOD_API_VERSION = 1
export const MIN_SUPPORTED_MOD_API_VERSION = 1
export const MAX_SUPPORTED_MOD_API_VERSION = 1
export const CURRENT_MOD_HOST_ENGINE_VERSION = 2

export const DEFAULT_MOD_CPU_TIMEOUT_MS = 50
export const MAX_MOD_CPU_TIMEOUT_MS = 250
export const DEFAULT_MOD_MAX_ACTIONS = 16
export const DEFAULT_MOD_MAX_OUTPUT_BYTES = 16 * 1024
export const DEFAULT_MOD_MAX_SOURCE_BYTES = 64 * 1024
export const DEFAULT_MOD_MAX_NOTICE_LENGTH = 160

export const AUDIO_PROVENANCES = [
  "openagents-owned",
  "procedural-synth",
  "mod-unverified"
] as const
export const AudioProvenanceSchema = Schema.Literals(AUDIO_PROVENANCES)
export type AudioProvenance = typeof AudioProvenanceSchema.Type

export const MOD_CAPABILITIES = [
  "world_read",
  "spawn_piece",
  "chat_trigger",
  "audio_cue"
] as const
export const ModCapabilitySchema = Schema.Literals(MOD_CAPABILITIES)
export type ModCapability = typeof ModCapabilitySchema.Type

export const MOD_HOOK_NAMES = [
  "onPiecePlaced",
  "onChatTrigger",
  "onTick"
] as const
export const ModHookNameSchema = Schema.Literals(MOD_HOOK_NAMES)
export type ModHookName = typeof ModHookNameSchema.Type

const MOD_SPAWN_PIECE_KINDS = [
  "hab_wall",
  "solar_panel",
  "chest",
  "beacon",
  "bridge",
  "rover_pad",
  "supply_crate",
  "battery_pedestal"
] as const
export type ModSpawnPieceKind = (typeof MOD_SPAWN_PIECE_KINDS)[number]
const MOD_SPAWN_PIECE_KIND_SET: ReadonlySet<string> = new Set(MOD_SPAWN_PIECE_KINDS)

export const CustomAssetRefSchema = Schema.Struct({
  assetId: Schema.String,
  kind: Schema.Literals(["glb", "audio"]),
  name: Schema.String,
  sha256: Schema.String,
  sizeBytes: Schema.Number,
  triangleCount: Schema.optional(Schema.Number),
  audioProvenance: AudioProvenanceSchema,
  url: Schema.String
})
export type CustomAssetRef = typeof CustomAssetRefSchema.Type

export const ModScriptManifestSchema = Schema.Struct({
  modId: Schema.String,
  name: Schema.String,
  version: Schema.String,
  apiVersion: Schema.Number,
  capabilities: Schema.Array(ModCapabilitySchema),
  source: Schema.String,
  sha256: Schema.String,
  enabled: Schema.Boolean
})
export type ModScriptManifest = typeof ModScriptManifestSchema.Type

const BundleChestItemSchema = Schema.Struct({
  itemId: Schema.String,
  name: Schema.String,
  qty: Schema.Number
})

const BundleModPackSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  gravity: Schema.Number,
  jumpVelocity: Schema.Number,
  moveSpeed: Schema.Number,
  roverTint: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
  skyTint: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
  ambientProvenance: AudioProvenanceSchema,
  customItems: Schema.Array(BundleChestItemSchema)
})

export const UploadedModBundleSchema = Schema.Struct({
  bundleId: Schema.optional(Schema.String),
  modPack: Schema.optional(BundleModPackSchema),
  modScript: Schema.optional(ModScriptManifestSchema),
  assets: Schema.optional(Schema.Array(CustomAssetRefSchema)),
  activateModPack: Schema.optional(Schema.Boolean)
})
export type UploadedModBundle = typeof UploadedModBundleSchema.Type

export interface ModHostWorldV1Context {
  readonly engineVersion: 1
  readonly worldId?: string | undefined
  readonly seed: string
  readonly pieceCount: number
  readonly tick: number
  readonly streamerSafeMode?: boolean | undefined
}

export interface ModHostWorldV2Context {
  readonly engineVersion: 2
  readonly manifest: {
    readonly worldId: string
    readonly seed: string
    readonly modPackId: string
    readonly schemaVersion: number
  }
  readonly simulation: {
    readonly tick: number
    readonly entityCount: number
  }
  readonly policy: {
    readonly streamerSafeMode: boolean
  }
}

export type ModHostWorldContext = ModHostWorldV1Context | ModHostWorldV2Context

export interface ApiV1HostAdapter {
  readonly apiVersion: 1
  readonly engineVersion: 1 | 2
  readonly worldId: string
  readonly seed: string
  readonly pieceCount: number
  readonly tick: number
  readonly streamerSafeMode: boolean
}

/**
 * Forward-compatibility adapter translating v1 or v2 host engine internals into
 * the stable Mod API v1 surface so v1 scripts run identically across upgrades.
 */
export const createApiV1CompatAdapter = (context: ModHostWorldContext): ApiV1HostAdapter => {
  if (context.engineVersion === 1) {
    return {
      apiVersion: 1,
      engineVersion: 1,
      worldId: context.worldId ?? "world",
      seed: context.seed,
      pieceCount: Math.max(0, Math.floor(context.pieceCount)),
      tick: Math.max(0, Math.floor(context.tick)),
      streamerSafeMode: Boolean(context.streamerSafeMode)
    }
  }
  return {
    apiVersion: 1,
    engineVersion: 2,
    worldId: context.manifest.worldId,
    seed: context.manifest.seed,
    pieceCount: Math.max(0, Math.floor(context.simulation.entityCount)),
    tick: Math.max(0, Math.floor(context.simulation.tick)),
    streamerSafeMode: Boolean(context.policy.streamerSafeMode)
  }
}

export interface DeterministicRng {
  readonly nextFloat: () => number
  readonly nextInt: (minInclusive: number, maxInclusive: number) => number
}

const fnv1a32 = (input: string): number => {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministic Mulberry32 PRNG seeded from a canonical string. */
export const createDeterministicRng = (seedInput: string): DeterministicRng => {
  let state = fnv1a32(seedInput) || 0x9e3779b9
  const nextFloat = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const nextInt = (minInclusive: number, maxInclusive: number): number => {
    const lo = Math.ceil(Math.min(minInclusive, maxInclusive))
    const hi = Math.floor(Math.max(minInclusive, maxInclusive))
    return lo + Math.floor(nextFloat() * (hi - lo + 1))
  }
  return { nextFloat, nextInt }
}

export type ModSpawnPieceAction = {
  readonly kind: "spawn_piece"
  readonly pieceKind: ModSpawnPieceKind
  readonly x: number
  readonly y: number
  readonly z: number
  readonly rotY: number
  readonly colorHex?: string | undefined
}

export type ModEmitNoticeAction = {
  readonly kind: "emit_notice"
  readonly message: string
}

export type ModPlayAudioCueAction = {
  readonly kind: "play_audio_cue"
  readonly cue: string
  readonly provenance: AudioProvenance
}

export type ModRuntimeAction =
  | ModSpawnPieceAction
  | ModEmitNoticeAction
  | ModPlayAudioCueAction

export interface MutedModAudioCue {
  readonly cue: string
  readonly provenance: AudioProvenance
  readonly reason: string
}

export interface ModHookEventPayload {
  readonly actorId?: string | undefined
  readonly actorName?: string | undefined
  readonly text?: string | undefined
  readonly trigger?: string | undefined
  readonly pieceId?: string | undefined
  readonly pieceKind?: string | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly z?: number | undefined
  readonly tick?: number | undefined
  readonly nonce?: string | undefined
}

export type ModViolationKind =
  | "disabled"
  | "unsupported_api_version"
  | "source_too_large"
  | "missing_capability"
  | "cpu_timeout"
  | "sandbox_escape"
  | "quota_exceeded"
  | "runtime_error"
  | "unsupported_environment"

export interface ModExecutionResult {
  readonly ok: boolean
  readonly invoked: boolean
  readonly modId: string
  readonly hook: ModHookName
  readonly apiVersion: number
  readonly engineVersion: 1 | 2
  readonly actions: ReadonlyArray<ModRuntimeAction>
  readonly deniedCapabilities: ReadonlyArray<ModCapability>
  readonly mutedAudioCues: ReadonlyArray<MutedModAudioCue>
  readonly violation?: ModViolationKind | undefined
  readonly error?: string | undefined
}

export interface ModSourceValidationResult {
  readonly ok: boolean
  readonly errors: ReadonlyArray<string>
  readonly detectedHooks: ReadonlyArray<ModHookName>
  readonly sizeBytes: number
}

const FORBIDDEN_STATIC_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\bimport\s*\(/, label: "Dynamic import() is disallowed in mod scripts" },
  { pattern: /\b__proto__\b/, label: "Prototype mutation (__proto__) is disallowed in mod scripts" }
]

/**
 * Pure-JS static validator runnable in both browser and Node before upload or execution.
 */
export const validateModScriptSource = (
  source: string,
  maxBytes = DEFAULT_MOD_MAX_SOURCE_BYTES
): ModSourceValidationResult => {
  const errors: Array<string> = []
  const sizeBytes = new TextEncoder().encode(source).byteLength
  if (!source.trim()) {
    errors.push("Mod script source must not be empty")
  }
  if (sizeBytes > maxBytes) {
    errors.push(`Mod script exceeds ${maxBytes} byte limit (${sizeBytes} bytes)`)
  }
  for (const rule of FORBIDDEN_STATIC_PATTERNS) {
    if (rule.pattern.test(source)) {
      errors.push(rule.label)
    }
  }
  const detectedHooks: Array<ModHookName> = []
  for (const hook of MOD_HOOK_NAMES) {
    const fnRe = new RegExp(`(?:function\\s+${hook}\\b|(?:hooks|exports)\\.${hook}\\s*=)`)
    if (fnRe.test(source)) {
      detectedHooks.push(hook)
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    detectedHooks,
    sizeBytes
  }
}

export interface SandboxedModRuntimeOptions {
  readonly cpuBudgetMs?: number | undefined
  readonly maxActions?: number | undefined
  readonly maxOutputBytes?: number | undefined
  readonly maxSourceBytes?: number | undefined
}

export interface SandboxedModRuntime {
  readonly executeHook: (
    mod: ModScriptManifest,
    hook: ModHookName,
    hostContext: ModHostWorldContext,
    event?: ModHookEventPayload
  ) => ModExecutionResult
}

interface NodeVmLike {
  readonly createContext: (
    sandbox?: object,
    options?: {
      readonly codeGeneration?: { readonly strings?: boolean; readonly wasm?: boolean }
      readonly microtaskMode?: "afterEvaluate"
    }
  ) => object
  readonly Script: new (code: string) => {
    readonly runInContext: (context: object, options?: { readonly timeout?: number }) => unknown
  }
}

const getNodeVm = (): NodeVmLike | null => {
  if (typeof process === "undefined") return null
  const getBuiltin = (process as unknown as {
    readonly getBuiltinModule?: (id: string) => unknown
  }).getBuiltinModule
  if (typeof getBuiltin !== "function") return null
  try {
    const mod = getBuiltin("node:vm") as NodeVmLike | undefined
    if (mod && typeof mod.createContext === "function" && typeof mod.Script === "function") {
      return mod
    }
  } catch {
    return null
  }
  return null
}

const clampNum = (value: unknown, min: number, max: number, fallback = 0): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

const normalizeColorHex = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : undefined
}

const normalizeProvenance = (value: unknown): AudioProvenance => {
  if (value === "openagents-owned" || value === "procedural-synth" || value === "mod-unverified") {
    return value
  }
  return "mod-unverified"
}

const sanitizeEventPayload = (event: ModHookEventPayload | undefined): Record<string, unknown> => {
  if (!event) return {}
  const out: Record<string, unknown> = {}
  if (typeof event.actorId === "string") out.actorId = event.actorId.slice(0, 64)
  if (typeof event.actorName === "string") out.actorName = event.actorName.slice(0, 48)
  if (typeof event.text === "string") out.text = event.text.slice(0, 240)
  if (typeof event.trigger === "string") out.trigger = event.trigger.slice(0, 48)
  if (typeof event.pieceId === "string") out.pieceId = event.pieceId.slice(0, 64)
  if (typeof event.pieceKind === "string") out.pieceKind = event.pieceKind.slice(0, 32)
  if (typeof event.x === "number" && Number.isFinite(event.x)) out.x = event.x
  if (typeof event.y === "number" && Number.isFinite(event.y)) out.y = event.y
  if (typeof event.z === "number" && Number.isFinite(event.z)) out.z = event.z
  if (typeof event.tick === "number" && Number.isFinite(event.tick)) out.tick = event.tick
  if (typeof event.nonce === "string") out.nonce = event.nonce.slice(0, 64)
  return out
}

const buildSandboxWrapperCode = (source: string): string => `(function(
  __dispatch,
  __hookName,
  __eventJson,
  globalThis,
  global,
  self,
  window,
  process,
  require,
  module,
  fetch,
  Buffer,
  Function,
  setTimeout,
  setInterval,
  setImmediate,
  queueMicrotask,
  WebAssembly,
  Proxy,
  Reflect
) {
  "use strict";
  const __call = (op, argJson) => {
    const raw = __dispatch(op, argJson || "");
    const res = JSON.parse(raw);
    if (!res.ok) {
      if (res.fatal) {
        throw new Error(String(res.error || "Mod runtime error"));
      }
      return res;
    }
    return res;
  };
  const api = Object.freeze(Object.assign(Object.create(null), {
    apiVersion: 1,
    getSeed() {
      const r = __call("getSeed");
      return r.ok ? r.value : null;
    },
    getPieceCount() {
      const r = __call("getPieceCount");
      return r.ok ? r.value : 0;
    },
    getTick() {
      const r = __call("getTick");
      return r.ok ? r.value : 0;
    },
    nextRandom() {
      const r = __call("nextRandom");
      return r.ok ? r.value : 0;
    },
    spawnPiece(spec) {
      const safeSpec = spec && typeof spec === "object" ? spec : {};
      const r = __call("spawnPiece", JSON.stringify(safeSpec));
      return r.ok ? { ok: true } : { ok: false, reason: r.error || "Denied" };
    },
    emitNotice(message) {
      const r = __call("emitNotice", JSON.stringify({ message: String(message ?? "") }));
      return r.ok ? { ok: true } : { ok: false, reason: r.error || "Denied" };
    },
    playAudioCue(cue, provenance) {
      const r = __call(
        "playAudioCue",
        JSON.stringify({ cue: String(cue ?? ""), provenance: provenance === undefined ? "mod-unverified" : String(provenance) })
      );
      return r.ok
        ? { ok: true, muted: false }
        : { ok: false, muted: Boolean(r.muted), reason: r.error || "Denied" };
    }
  }));
  const hooks = Object.create(null);
  const exports = hooks;
  const event = Object.freeze(JSON.parse(__eventJson));
  ${source}
  const handler =
    typeof hooks[__hookName] === "function"
      ? hooks[__hookName]
      : (__hookName === "onPiecePlaced" && typeof onPiecePlaced === "function"
          ? onPiecePlaced
          : __hookName === "onChatTrigger" && typeof onChatTrigger === "function"
            ? onChatTrigger
            : __hookName === "onTick" && typeof onTick === "function"
              ? onTick
              : null);
  if (!handler) {
    return JSON.stringify({ invoked: false });
  }
  handler(api, event);
  return JSON.stringify({ invoked: true });
})`

/**
 * Creates a capability-sandboxed deterministic mod runtime.
 */
export const createSandboxedModRuntime = (
  options: SandboxedModRuntimeOptions = {}
): SandboxedModRuntime => {
  const cpuBudgetMs = Math.max(
    5,
    Math.min(MAX_MOD_CPU_TIMEOUT_MS, options.cpuBudgetMs ?? DEFAULT_MOD_CPU_TIMEOUT_MS)
  )
  const maxActions = Math.max(1, Math.min(64, options.maxActions ?? DEFAULT_MOD_MAX_ACTIONS))
  const maxOutputBytes = Math.max(
    256,
    Math.min(64 * 1024, options.maxOutputBytes ?? DEFAULT_MOD_MAX_OUTPUT_BYTES)
  )
  const maxSourceBytes = Math.max(
    256,
    Math.min(256 * 1024, options.maxSourceBytes ?? DEFAULT_MOD_MAX_SOURCE_BYTES)
  )

  return {
    executeHook: (mod, hook, hostContext, event): ModExecutionResult => {
      const adapter = createApiV1CompatAdapter(hostContext)
      const actions: Array<ModRuntimeAction> = []
      const deniedCapabilities: Array<ModCapability> = []
      const mutedAudioCues: Array<MutedModAudioCue> = []

      const baseResult = {
        modId: mod.modId,
        hook,
        apiVersion: mod.apiVersion,
        engineVersion: adapter.engineVersion
      }

      if (!mod.enabled) {
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation: "disabled",
          error: `Mod "${mod.modId}" is disabled`
        }
      }

      if (
        !Number.isInteger(mod.apiVersion) ||
        mod.apiVersion < MIN_SUPPORTED_MOD_API_VERSION ||
        mod.apiVersion > MAX_SUPPORTED_MOD_API_VERSION
      ) {
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation: "unsupported_api_version",
          error: `Unsupported mod apiVersion ${String(mod.apiVersion)} (supported: v${MOD_API_VERSION})`
        }
      }

      const sourceBytes = new TextEncoder().encode(mod.source).byteLength
      if (sourceBytes > maxSourceBytes) {
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation: "source_too_large",
          error: `Mod script exceeds ${maxSourceBytes} byte limit`
        }
      }

      const capSet = new Set<ModCapability>(mod.capabilities)
      if (hook === "onChatTrigger" && !capSet.has("chat_trigger")) {
        deniedCapabilities.push("chat_trigger")
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation: "missing_capability",
          error: "Missing capability: chat_trigger"
        }
      }

      const staticCheck = validateModScriptSource(mod.source, maxSourceBytes)
      if (!staticCheck.ok) {
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation: "sandbox_escape",
          error: staticCheck.errors.join("; ")
        }
      }

      const vm = getNodeVm()
      if (!vm) {
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation: "unsupported_environment",
          error: "Sandboxed script execution requires authoritative host runtime"
        }
      }

      const safeEvent = sanitizeEventPayload(event)
      const rngSeed = [
        adapter.seed,
        mod.modId,
        hook,
        String(adapter.tick),
        String(safeEvent.nonce ?? safeEvent.pieceId ?? safeEvent.text ?? "")
      ].join("|")
      const rng = createDeterministicRng(rngSeed)

      let outputBytes = 0
      let quotaExceeded = false

      const recordDenied = (cap: ModCapability): string => {
        if (!deniedCapabilities.includes(cap)) {
          deniedCapabilities.push(cap)
        }
        return JSON.stringify({ ok: false, error: `Missing capability: ${cap}` })
      }

      const consumeActionQuota = (payloadBytes: number): string | null => {
        if (actions.length >= maxActions) {
          quotaExceeded = true
          return JSON.stringify({
            ok: false,
            fatal: true,
            error: `Mod output action quota exceeded (max ${maxActions})`
          })
        }
        outputBytes += payloadBytes
        if (outputBytes > maxOutputBytes) {
          quotaExceeded = true
          return JSON.stringify({
            ok: false,
            fatal: true,
            error: `Mod output memory quota exceeded (max ${maxOutputBytes} bytes)`
          })
        }
        return null
      }

      const dispatch = (op: string, argJson: string): string => {
        switch (op) {
          case "getSeed": {
            if (!capSet.has("world_read")) return recordDenied("world_read")
            return JSON.stringify({ ok: true, value: adapter.seed })
          }
          case "getPieceCount": {
            if (!capSet.has("world_read")) return recordDenied("world_read")
            return JSON.stringify({ ok: true, value: adapter.pieceCount })
          }
          case "getTick": {
            if (!capSet.has("world_read")) return recordDenied("world_read")
            return JSON.stringify({ ok: true, value: adapter.tick })
          }
          case "nextRandom": {
            return JSON.stringify({ ok: true, value: rng.nextFloat() })
          }
          case "spawnPiece": {
            if (!capSet.has("spawn_piece")) return recordDenied("spawn_piece")
            let parsed: Record<string, unknown> = {}
            try {
              parsed = JSON.parse(argJson || "{}") as Record<string, unknown>
            } catch {
              return JSON.stringify({ ok: false, error: "Invalid spawnPiece payload" })
            }
            const rawKind = typeof parsed.kind === "string" ? parsed.kind : "supply_crate"
            if (!MOD_SPAWN_PIECE_KIND_SET.has(rawKind)) {
              return JSON.stringify({ ok: false, error: `Unsupported piece kind: ${rawKind}` })
            }
            const quotaErr = consumeActionQuota(128)
            if (quotaErr) return quotaErr
            const colorHex = normalizeColorHex(parsed.colorHex)
            actions.push({
              kind: "spawn_piece",
              pieceKind: rawKind as ModSpawnPieceKind,
              x: clampNum(parsed.x, -96, 96, 0),
              y: clampNum(parsed.y, 0, 64, 0),
              z: clampNum(parsed.z, -96, 96, 0),
              rotY: clampNum(parsed.rotY, -Math.PI * 2, Math.PI * 2, 0),
              ...(colorHex !== undefined ? { colorHex } : {})
            })
            return JSON.stringify({ ok: true })
          }
          case "emitNotice": {
            let parsed: Record<string, unknown> = {}
            try {
              parsed = JSON.parse(argJson || "{}") as Record<string, unknown>
            } catch {
              return JSON.stringify({ ok: false, error: "Invalid notice payload" })
            }
            const rawMsg = typeof parsed.message === "string" ? parsed.message.trim() : ""
            const message = rawMsg.slice(0, DEFAULT_MOD_MAX_NOTICE_LENGTH)
            if (!message) {
              return JSON.stringify({ ok: false, error: "Notice message must not be empty" })
            }
            const quotaErr = consumeActionQuota(message.length + 32)
            if (quotaErr) return quotaErr
            actions.push({ kind: "emit_notice", message })
            return JSON.stringify({ ok: true })
          }
          case "playAudioCue": {
            if (!capSet.has("audio_cue")) return recordDenied("audio_cue")
            let parsed: Record<string, unknown> = {}
            try {
              parsed = JSON.parse(argJson || "{}") as Record<string, unknown>
            } catch {
              return JSON.stringify({ ok: false, error: "Invalid audio cue payload" })
            }
            const cue = typeof parsed.cue === "string" ? parsed.cue.trim().slice(0, 64) : ""
            if (!cue) {
              return JSON.stringify({ ok: false, error: "Audio cue name required" })
            }
            const provenance = normalizeProvenance(parsed.provenance)
            if (adapter.streamerSafeMode && provenance === "mod-unverified") {
              const reason = "Muted by Streamer Safe Mode"
              mutedAudioCues.push({ cue, provenance, reason })
              return JSON.stringify({ ok: false, muted: true, error: reason })
            }
            const quotaErr = consumeActionQuota(cue.length + 48)
            if (quotaErr) return quotaErr
            actions.push({ kind: "play_audio_cue", cue, provenance })
            return JSON.stringify({ ok: true, muted: false })
          }
          default:
            return JSON.stringify({ ok: false, error: `Unknown host API op: ${op}` })
        }
      }

      const sandbox = Object.create(null) as Record<string, unknown>
      const context = vm.createContext(sandbox, {
        codeGeneration: { strings: false, wasm: false },
        microtaskMode: "afterEvaluate"
      })

      try {
        const script = new vm.Script(buildSandboxWrapperCode(mod.source))
        const runner = script.runInContext(context, { timeout: cpuBudgetMs }) as (
          dispatchFn: (op: string, argJson: string) => string,
          hookName: string,
          eventJson: string
        ) => string

        // Invoke inside a short VM wrapper so execution itself is strictly bounded by `timeout`.
        const invokeBox = Object.assign(Object.create(null) as Record<string, unknown>, {
          __run: () => runner(dispatch, hook, JSON.stringify(safeEvent))
        })
        const invokeCtx = vm.createContext(invokeBox, {
          codeGeneration: { strings: false, wasm: false },
          microtaskMode: "afterEvaluate"
        })
        const invokeScript = new vm.Script("__run()")
        const rawOutcome = invokeScript.runInContext(invokeCtx, {
          timeout: cpuBudgetMs
        }) as string
        const parsedOutcome = JSON.parse(rawOutcome || "{}") as { invoked?: boolean }

        return {
          ...baseResult,
          ok: true,
          invoked: Boolean(parsedOutcome.invoked),
          actions,
          deniedCapabilities,
          mutedAudioCues
        }
      } catch (err) {
        const errObj = err && typeof err === "object" ? (err as { message?: unknown; name?: unknown }) : null
        const message =
          errObj && typeof errObj.message === "string" ? errObj.message : String(err)
        const name = errObj && typeof errObj.name === "string" ? errObj.name : ""
        let violation: ModViolationKind = "runtime_error"
        if (quotaExceeded) {
          violation = "quota_exceeded"
        } else if (
          message.includes("Script execution timed out") ||
          message.includes("timed out")
        ) {
          violation = "cpu_timeout"
        } else if (
          name === "EvalError" ||
          message.includes("Code generation from strings disallowed") ||
          message.includes("dynamic import")
        ) {
          violation = "sandbox_escape"
        }
        return {
          ...baseResult,
          ok: false,
          invoked: false,
          actions,
          deniedCapabilities,
          mutedAudioCues,
          violation,
          error: message
        }
      }
    }
  }
}
