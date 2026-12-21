/**
 * Layer 2 — Persisted custom OpenAI/Anthropic-compatible provider registry
 * (`~/.openagents/psionic-code/providers.json`, `0600` permissions).
 *
 * Allows users to register custom inference gateways (such as OpenCode Console
 * `https://opencode.ai/inference/openai/v1`, OpenCode Go, Fireworks, OpenRouter,
 * or private OpenAI/Anthropic-compatible servers) so their models appear in
 * Psionic Code's `/model` picker, autocomplete popover, and `--model` CLI flag.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"

export const CustomProviderProtocol = Schema.Literals(["openai", "openai-responses", "anthropic"])
export type CustomProviderProtocol = typeof CustomProviderProtocol.Type

export const CustomProviderWireApi = Schema.Literals(["chat", "responses"])
export type CustomProviderWireApi = typeof CustomProviderWireApi.Type

export const CustomProviderModelEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.String),
  aliases: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  contextLimit: Schema.optionalKey(Schema.Number)
})
export type CustomProviderModelEntry = typeof CustomProviderModelEntry.Type

export const CustomProviderConfig = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optionalKey(Schema.String),
  protocol: Schema.optionalKey(CustomProviderProtocol),
  wireApi: Schema.optionalKey(CustomProviderWireApi),
  baseUrl: Schema.NonEmptyString,
  apiKey: Schema.optionalKey(Schema.String),
  apiKeyEnv: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  sessionHeader: Schema.optionalKey(Schema.String),
  models: Schema.optionalKey(Schema.Array(CustomProviderModelEntry)),
  discoverModels: Schema.optionalKey(Schema.Boolean),
  enabled: Schema.optionalKey(Schema.Boolean)
})
export type CustomProviderConfig = typeof CustomProviderConfig.Type

export function resolveCustomProviderProtocol(
  provider: Pick<CustomProviderConfig, "protocol" | "wireApi">
): CustomProviderProtocol {
  if (provider.protocol === "anthropic") return "anthropic"
  if (provider.protocol === "openai-responses") return "openai-responses"
  if ((provider.protocol ?? "openai") === "openai" && provider.wireApi === "responses") {
    return "openai-responses"
  }
  return "openai"
}

export const CustomProvidersFile = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  providers: Schema.Array(CustomProviderConfig)
})
export type CustomProvidersFile = typeof CustomProvidersFile.Type

const CustomProvidersFileJson = Schema.fromJsonString(CustomProvidersFile)

export const OPENCODE_INFERENCE_BASE_URL = "https://opencode.ai/inference/openai/v1" as const
export const OPENCODE_GO_INFERENCE_BASE_URL = "https://opencode.ai/inference/go/openai/v1" as const

export const OPENCODE_CURATED_MODELS: ReadonlyArray<CustomProviderModelEntry> = [
  {
    id: "deepseek-v4.1-flash-ultra-fast",
    label: "DeepSeek V4.1 Flash 1214 Ultra Fast",
    aliases: [
      "opencode/deepseek-v4.1-flash-ultra-fast",
      "deepseek-ultra-fast",
      "flash-ultra-fast",
      "flash-ultra"
    ],
    contextLimit: 1_000_000
  },
  {
    id: "deepseek-v4.1-flash-fast",
    label: "DeepSeek V4.1 Flash 1214 Fast",
    aliases: ["opencode/deepseek-v4.1-flash-fast", "deepseek-fast", "flash-fast"],
    contextLimit: 1_000_000
  },
  {
    id: "deepseek-v4.1-flash",
    label: "DeepSeek V4.1 Flash 1214",
    aliases: ["opencode/deepseek-v4.1-flash"],
    contextLimit: 1_000_000
  },
  {
    id: "deepseek-v4-pro",
    label: "DeepSeek V4 Pro",
    aliases: ["opencode/deepseek-v4-pro"],
    contextLimit: 1_000_000
  }
]

export const OPENCODE_GO_CURATED_MODELS: ReadonlyArray<CustomProviderModelEntry> = [
  {
    id: "deepseek-v4.1-flash-fast",
    label: "DeepSeek V4.1 Flash 1214 Fast (Go)",
    aliases: ["opencode-go/deepseek-v4.1-flash-fast"],
    contextLimit: 1_000_000
  },
  {
    id: "deepseek-v4.1-flash",
    label: "DeepSeek V4.1 Flash 1214 (Go)",
    aliases: ["opencode-go/deepseek-v4.1-flash"],
    contextLimit: 1_000_000
  },
  {
    id: "deepseek-v4-pro",
    label: "DeepSeek V4 Pro (Go)",
    aliases: ["opencode-go/deepseek-v4-pro"],
    contextLimit: 1_000_000
  }
]

export const CUSTOM_PROVIDER_PRESETS: Readonly<Record<string, CustomProviderConfig>> = {
  opencode: {
    id: "opencode",
    name: "OpenCode",
    protocol: "openai",
    baseUrl: OPENCODE_INFERENCE_BASE_URL,
    apiKeyEnv: "OPENCODE_API_KEY",
    sessionHeader: "x-opencode-session",
    models: OPENCODE_CURATED_MODELS,
    discoverModels: false,
    enabled: true
  },
  "opencode-go": {
    id: "opencode-go",
    name: "OpenCode Go",
    protocol: "openai",
    baseUrl: OPENCODE_GO_INFERENCE_BASE_URL,
    apiKeyEnv: "OPENCODE_API_KEY",
    sessionHeader: "x-opencode-session",
    models: OPENCODE_GO_CURATED_MODELS,
    discoverModels: false,
    enabled: true
  },
  fireworks: {
    id: "fireworks",
    name: "Fireworks",
    protocol: "openai",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    apiKeyEnv: "FIREWORKS_API_KEY",
    models: [
      {
        id: "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast",
        label: "DeepSeek V4.1 Flash Ultra-fast (Fireworks)",
        aliases: ["fireworks/deepseek-v4p1-flash-1017-ultrafast", "fireworks-ultrafast"],
        contextLimit: 1_048_576
      }
    ],
    discoverModels: false,
    enabled: true
  }
}

export function resolveCustomProvidersFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "providers.json")
}

export function normalizeProviderId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

export function isLoopbackBaseUrl(baseUrl: string): boolean {
  return isStrictLoopbackUrl(baseUrl)
}

export function maskApiKey(apiKey: string | undefined): string {
  if (!apiKey) return "(none)"
  const trimmed = apiKey.trim()
  if (trimmed.length === 0) return "(none)"
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}…`
  return `${trimmed.slice(0, 10)}…`
}

export function resolveCustomProviderApiKey(
  provider: CustomProviderConfig,
  env: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  const direct = provider.apiKey?.trim()
  if (direct && direct.length > 0) return direct
  const envName = provider.apiKeyEnv?.trim()
  if (envName && envName.length > 0) {
    const fromEnv = env[envName]?.trim()
    if (fromEnv && fromEnv.length > 0) return fromEnv
  }
  return undefined
}

export function readCustomProviders(
  homeDir: string = os.homedir()
): ReadonlyArray<CustomProviderConfig> {
  const filePath = resolveCustomProvidersFilePath(homeDir)
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const decoded = Schema.decodeOption(CustomProvidersFileJson)(raw)
    if (Option.isNone(decoded)) return []
    return decoded.value.providers
  } catch {
    return []
  }
}

function writeCustomProvidersFile(
  providers: ReadonlyArray<CustomProviderConfig>,
  homeDir: string = os.homedir()
): ReadonlyArray<CustomProviderConfig> {
  const filePath = resolveCustomProvidersFilePath(homeDir)
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const payload = Schema.decodeSync(CustomProvidersFile)({
    version: 1,
    providers: [...providers]
  })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
  fs.chmodSync(tmpPath, 0o600)
  fs.renameSync(tmpPath, filePath)
  return payload.providers
}

export function upsertCustomProvider(
  input: CustomProviderConfig,
  homeDir: string = os.homedir()
): CustomProviderConfig {
  const normalizedId = normalizeProviderId(input.id)
  if (normalizedId.length === 0) {
    throw new Error("Provider id must contain at least one alphanumeric character.")
  }
  const normalizedBaseUrl = input.baseUrl.trim().replace(/\/+$/, "")
  if (!/^https?:\/\//i.test(normalizedBaseUrl)) {
    throw new Error(
      `Provider baseUrl must start with http:// or https:// (got '${input.baseUrl}').`
    )
  }
  const normalized = Schema.decodeSync(CustomProviderConfig)({
    ...input,
    id: normalizedId,
    baseUrl: normalizedBaseUrl,
    ...(input.apiKey !== undefined ? { apiKey: input.apiKey.trim() } : {})
  })
  const existing = readCustomProviders(homeDir)
  const next: Array<CustomProviderConfig> = []
  let replaced = false
  for (const item of existing) {
    if (normalizeProviderId(item.id) === normalizedId) {
      next.push(normalized)
      replaced = true
    } else {
      next.push(item)
    }
  }
  if (!replaced) {
    next.push(normalized)
  }
  writeCustomProvidersFile(next, homeDir)
  return normalized
}

export function removeCustomProvider(id: string, homeDir: string = os.homedir()): boolean {
  const target = normalizeProviderId(id)
  if (target.length === 0) return false
  const existing = readCustomProviders(homeDir)
  const remaining = existing.filter((item) => normalizeProviderId(item.id) !== target)
  if (remaining.length === existing.length) return false
  writeCustomProvidersFile(remaining, homeDir)
  return true
}

export function buildPresetProviderConfig(
  presetId: string,
  apiKey?: string | undefined,
  overrides?: {
    readonly baseUrl?: string | undefined
    readonly protocol?: CustomProviderProtocol | undefined
    readonly wireApi?: CustomProviderWireApi | undefined
    readonly discoverModels?: boolean | undefined
    readonly models?: ReadonlyArray<CustomProviderModelEntry> | undefined
  }
): CustomProviderConfig | undefined {
  const preset = CUSTOM_PROVIDER_PRESETS[normalizeProviderId(presetId)]
  if (!preset) return undefined
  return {
    ...preset,
    ...(apiKey && apiKey.trim().length > 0 ? { apiKey: apiKey.trim() } : {}),
    ...(overrides?.baseUrl ? { baseUrl: overrides.baseUrl.trim().replace(/\/+$/, "") } : {}),
    ...(overrides?.protocol ? { protocol: overrides.protocol } : {}),
    ...(overrides?.wireApi ? { wireApi: overrides.wireApi } : {}),
    ...(overrides?.discoverModels !== undefined
      ? { discoverModels: overrides.discoverModels }
      : {}),
    ...(overrides?.models !== undefined ? { models: overrides.models } : {})
  }
}

export function formatCustomProvidersList(
  providers: ReadonlyArray<CustomProviderConfig>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir: string = os.homedir()
): string {
  const filePath = resolveCustomProvidersFilePath(homeDir)
  if (providers.length === 0) {
    return [
      `No custom providers registered in ${filePath}.`,
      "",
      "Add one with:",
      "  /provider add opencode <oc_sk_...>                          (DeepSeek V4.1 Flash Ultra Fast / Fast / Flash)",
      "  /provider add <id> <baseUrl> <apiKey> [model1,model2,...]   (any OpenAI-compatible endpoint)",
      "  psi provider add opencode <oc_sk_...>"
    ].join("\n")
  }
  const lines: Array<string> = [`Custom providers (${filePath}):`]
  for (const p of providers) {
    const key = resolveCustomProviderApiKey(p, env)
    const keySource = p.apiKey
      ? `stored ${maskApiKey(p.apiKey)}`
      : key && p.apiKeyEnv
        ? `env $${p.apiKeyEnv} (${maskApiKey(key)})`
        : "no key"
    const status = p.enabled === false ? "disabled" : "enabled"
    const modelSummary =
      p.models && p.models.length > 0
        ? p.models.map((m) => m.id).join(", ")
        : p.discoverModels === false
          ? "(none)"
          : "(auto-discovered via GET /models)"
    const effectiveProtocol = resolveCustomProviderProtocol(p)
    lines.push(`  • ${p.id}${p.name ? ` (${p.name})` : ""} [${status} · ${effectiveProtocol}]`)
    lines.push(`    URL:    ${p.baseUrl}`)
    lines.push(`    Key:    ${keySource}`)
    lines.push(`    Models: ${modelSummary}`)
  }
  lines.push("")
  lines.push(
    "Commands: /provider add opencode <key> · /provider add <id> <url> <key> [models] · /provider remove <id>"
  )
  return lines.join("\n")
}

export interface CustomProviderCommandResult {
  readonly ok: boolean
  readonly changed: boolean
  readonly output: string
}

export const CUSTOM_PROVIDER_USAGE = [
  "Custom provider commands (~/.openagents/psionic-code/providers.json):",
  "  /provider                                         List registered custom providers",
  "  /provider add opencode <oc_sk_...>                Register OpenCode API (DeepSeek V4.1 Flash Ultra Fast / Fast / Flash)",
  "  /provider add opencode-go <oc_sk_...>             Register OpenCode Go subscription models",
  "  /provider add fireworks <fw_...>                  Register Fireworks DeepSeek Ultra-fast",
  "  /provider add <id> <baseUrl> <apiKey> [models]    Register any OpenAI-compatible provider (comma-separated models)",
  "  /provider remove <id>                             Remove a registered provider",
  "",
  "Optional flags on `add`: --models a,b  --discover  --responses  --wire-api chat|responses  --anthropic  --session-header <name>"
].join("\n")

export function executeCustomProviderCommand(
  rawArgs: ReadonlyArray<string>,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  } = {}
): CustomProviderCommandResult {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const args = rawArgs.map((a) => a.trim()).filter((a) => a.length > 0)
  const verb = (args[0] ?? "list").toLowerCase()

  if (verb === "list" || verb === "ls") {
    return {
      ok: true,
      changed: false,
      output: formatCustomProvidersList(readCustomProviders(homeDir), env, homeDir)
    }
  }

  if (verb === "help" || verb === "-h" || verb === "--help") {
    return { ok: true, changed: false, output: CUSTOM_PROVIDER_USAGE }
  }

  if (verb === "remove" || verb === "rm" || verb === "delete") {
    const target = args[1]
    if (!target) {
      return { ok: false, changed: false, output: "Usage: /provider remove <id>" }
    }
    const removed = removeCustomProvider(target, homeDir)
    if (!removed) {
      return {
        ok: false,
        changed: false,
        output: `No custom provider '${target}' found in ${resolveCustomProvidersFilePath(homeDir)}.`
      }
    }
    return {
      ok: true,
      changed: true,
      output: `Removed custom provider '${normalizeProviderId(target)}' from ${resolveCustomProvidersFilePath(homeDir)}.`
    }
  }

  if (verb === "add" || verb === "set") {
    const positional: Array<string> = []
    let modelsFlag: string | undefined
    let baseUrlFlag: string | undefined
    let sessionHeaderFlag: string | undefined
    let discoverFlag: boolean | undefined
    let protocolFlag: CustomProviderProtocol | undefined
    let wireApiFlag: CustomProviderWireApi | undefined

    for (let i = 1; i < args.length; i += 1) {
      const token = args[i]!
      if (token === "--discover") {
        discoverFlag = true
        continue
      }
      if (token === "--no-discover") {
        discoverFlag = false
        continue
      }
      if (token === "--anthropic") {
        protocolFlag = "anthropic"
        continue
      }
      if (token === "--openai") {
        protocolFlag = "openai"
        continue
      }
      if (token === "--responses" || token === "--openai-responses") {
        protocolFlag = "openai-responses"
        wireApiFlag = "responses"
        continue
      }
      if (token === "--wire-api" && args[i + 1]) {
        const rawWire = args[i + 1]!.toLowerCase()
        if (rawWire !== "chat" && rawWire !== "responses") {
          return {
            ok: false,
            changed: false,
            output: `Invalid --wire-api '${args[i + 1]}' (expected 'chat' or 'responses').`
          }
        }
        wireApiFlag = rawWire
        i += 1
        continue
      }
      if (token.startsWith("--wire-api=")) {
        const rawWire = token.slice("--wire-api=".length).toLowerCase()
        if (rawWire !== "chat" && rawWire !== "responses") {
          return {
            ok: false,
            changed: false,
            output: `Invalid --wire-api '${rawWire}' (expected 'chat' or 'responses').`
          }
        }
        wireApiFlag = rawWire
        continue
      }
      if ((token === "--models" || token === "-m") && args[i + 1]) {
        modelsFlag = args[i + 1]
        i += 1
        continue
      }
      if (token === "--base-url" && args[i + 1]) {
        baseUrlFlag = args[i + 1]
        i += 1
        continue
      }
      if (token === "--session-header" && args[i + 1]) {
        sessionHeaderFlag = args[i + 1]
        i += 1
        continue
      }
      positional.push(token)
    }

    const id = positional[0]
    if (!id) {
      return { ok: false, changed: false, output: CUSTOM_PROVIDER_USAGE }
    }

    const parseModelsList = (
      raw: string | undefined
    ): ReadonlyArray<CustomProviderModelEntry> | undefined => {
      if (!raw) return undefined
      const ids = raw
        .split(",")
        .map((m) => m.trim())
        .filter((m) => m.length > 0)
      if (ids.length === 0) return undefined
      return ids.map((modelId) => ({ id: modelId }))
    }

    const preset = CUSTOM_PROVIDER_PRESETS[normalizeProviderId(id)]
    const second = positional[1]
    if (preset && (!second || !/^https?:\/\//i.test(second))) {
      const key = second
      if (!key && !resolveCustomProviderApiKey(preset, env)) {
        return {
          ok: false,
          changed: false,
          output: `Missing API key for preset '${preset.id}'. Usage: /provider add ${preset.id} <apiKey>`
        }
      }
      const parsedModels = parseModelsList(modelsFlag ?? positional[2])
      const config = buildPresetProviderConfig(preset.id, key, {
        baseUrl: baseUrlFlag,
        protocol: protocolFlag,
        wireApi: wireApiFlag,
        discoverModels: discoverFlag,
        models: parsedModels
      })
      if (!config) {
        return { ok: false, changed: false, output: `Unknown preset '${id}'.` }
      }
      const saved = upsertCustomProvider(
        sessionHeaderFlag ? { ...config, sessionHeader: sessionHeaderFlag } : config,
        homeDir
      )
      const count = saved.models?.length ?? 0
      return {
        ok: true,
        changed: true,
        output: [
          `Saved custom provider '${saved.id}' (${saved.baseUrl}) to ${resolveCustomProvidersFilePath(homeDir)} (0600).`,
          `Key: ${maskApiKey(resolveCustomProviderApiKey(saved, env))} · Models: ${count > 0 ? saved.models!.map((m) => m.id).join(", ") : "auto-discovered"}`,
          "Use /model to pick a model from this provider."
        ].join("\n")
      }
    }

    const baseUrl = baseUrlFlag ?? positional[1]
    const apiKey = baseUrlFlag ? positional[1] : positional[2]
    const modelsRaw = modelsFlag ?? (baseUrlFlag ? positional[2] : positional[3])
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
      return {
        ok: false,
        changed: false,
        output:
          "Usage: /provider add <id> <https://base-url/v1> <apiKey> [model1,model2,...]\n" +
          "   or: /provider add opencode <oc_sk_...>"
      }
    }
    const parsedModels = parseModelsList(modelsRaw)
    try {
      const saved = upsertCustomProvider(
        {
          id,
          protocol: protocolFlag ?? (wireApiFlag === "responses" ? "openai-responses" : "openai"),
          ...(wireApiFlag ? { wireApi: wireApiFlag } : {}),
          baseUrl,
          ...(apiKey && apiKey.length > 0 ? { apiKey } : {}),
          ...(sessionHeaderFlag ? { sessionHeader: sessionHeaderFlag } : {}),
          ...(parsedModels ? { models: parsedModels } : {}),
          ...(discoverFlag !== undefined
            ? { discoverModels: discoverFlag }
            : parsedModels
              ? { discoverModels: false }
              : { discoverModels: true }),
          enabled: true
        },
        homeDir
      )
      return {
        ok: true,
        changed: true,
        output: [
          `Saved custom provider '${saved.id}' (${saved.baseUrl}) to ${resolveCustomProvidersFilePath(homeDir)} (0600).`,
          `Key: ${maskApiKey(resolveCustomProviderApiKey(saved, env))} · Models: ${saved.models && saved.models.length > 0 ? saved.models.map((m) => m.id).join(", ") : "auto-discovered via /models"}`,
          "Use /model to pick a model from this provider."
        ].join("\n")
      }
    } catch (err) {
      return {
        ok: false,
        changed: false,
        output: err instanceof Error ? err.message : String(err)
      }
    }
  }

  return {
    ok: false,
    changed: false,
    output: `Unknown /provider action '${verb}'.\n\n${CUSTOM_PROVIDER_USAGE}`
  }
}
