import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import { resolveModelContextWindowTokens } from "../src/chat/compaction.ts"
import {
  buildPresetProviderConfig,
  executeCustomProviderCommand,
  maskApiKey,
  OPENCODE_INFERENCE_BASE_URL,
  readCustomProviders,
  removeCustomProvider,
  resolveCustomProvidersFilePath,
  upsertCustomProvider
} from "../src/chat/customProviders.ts"
import {
  discoverAvailableModels,
  matchCatalogModel,
  optionToEndpoint,
  resolveChatSelection,
  streamChatTurn
} from "../src/chat/provider.ts"
import { computeAutocompleteItems } from "../src/tui/autocomplete.ts"
import { formatEndpointBackend, formatModelDisplayName } from "../src/tui/layout.ts"

const tempDirs: Array<string> = []

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psi-custom-providers-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("customProviders store & catalog integration", () => {
  it("persists opencode preset to ~/.openagents/psionic-code/providers.json with 0600 permissions and masks keys", () => {
    const homeDir = makeTempHome()
    const res = executeCustomProviderCommand(
      ["add", "opencode", "oc_sk_test123456_secretvalue"],
      { homeDir, env: {} }
    )
    expect(res.ok).toBe(true)
    expect(res.changed).toBe(true)
    expect(res.output).not.toContain("secretvalue")
    expect(res.output).toContain("oc_sk_test…")

    const filePath = resolveCustomProvidersFilePath(homeDir)
    expect(fs.existsSync(filePath)).toBe(true)
    const mode = fs.statSync(filePath).mode & 0o777
    expect(mode).toBe(0o600)

    const loaded = readCustomProviders(homeDir)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.id).toBe("opencode")
    expect(loaded[0]?.baseUrl).toBe(OPENCODE_INFERENCE_BASE_URL)
    expect(loaded[0]?.sessionHeader).toBe("x-opencode-session")
    expect(loaded[0]?.models?.map((m) => m.id)).toEqual([
      "deepseek-v4.1-flash-ultra-fast",
      "deepseek-v4.1-flash-fast",
      "deepseek-v4.1-flash",
      "deepseek-v4-pro"
    ])

    const listRes = executeCustomProviderCommand(["list"], { homeDir, env: {} })
    expect(listRes.ok).toBe(true)
    expect(listRes.output).not.toContain("secretvalue")
    expect(listRes.output).toContain("deepseek-v4.1-flash-ultra-fast")
    expect(maskApiKey("oc_sk_test123456_secretvalue")).toBe("oc_sk_test…")

    const rmRes = executeCustomProviderCommand(["remove", "opencode"], { homeDir, env: {} })
    expect(rmRes.ok).toBe(true)
    expect(rmRes.changed).toBe(true)
    expect(readCustomProviders(homeDir)).toHaveLength(0)
    expect(removeCustomProvider("opencode", homeDir)).toBe(false)
  })

  it("discovers registered OpenCode models in catalog, resolves aliases, and deduplicates against OPENCODE_API_KEY env", async () => {
    const homeDir = makeTempHome()
    const preset = buildPresetProviderConfig("opencode", "oc_sk_stored_key_123")!
    upsertCustomProvider(preset, homeDir)

    const catalog = await discoverAvailableModels({
      mode: "cloud",
      homeDir,
      env: { OPENCODE_API_KEY: "oc_sk_env_key_should_not_dup" },
      fetchImpl: (async () => {
        throw new Error("no network probe expected for curated models")
      }) as typeof fetch
    })

    const opencodeModels = catalog.filter((m) => m.provider === "opencode")
    expect(opencodeModels).toHaveLength(4)

    const ultra = matchCatalogModel(catalog, "flash-ultra")
    expect(ultra?.id).toBe("deepseek-v4.1-flash-ultra-fast")
    expect(ultra?.apiKey).toBe("oc_sk_stored_key_123")
    expect(ultra?.sessionHeader).toBe("x-opencode-session")
    expect(ultra?.contextLimit).toBe(1_000_000)

    const endpoint = optionToEndpoint(ultra!)
    expect(endpoint.provider).toBe("opencode")
    expect(endpoint.baseUrl).toBe(OPENCODE_INFERENCE_BASE_URL)
    expect(endpoint.sessionHeader).toBe("x-opencode-session")
    expect(resolveModelContextWindowTokens(endpoint)).toBe(1_000_000)
    expect(formatModelDisplayName(endpoint)).toBe("DeepSeek V4.1 Flash Ultra Fast")
    expect(formatEndpointBackend(endpoint)).toBe("OpenCode")

    const fast = matchCatalogModel(catalog, "deepseek-v4.1-flash-fast")
    expect(fast).toBeDefined()
    expect(formatModelDisplayName(optionToEndpoint(fast!))).toBe("DeepSeek V4.1 Flash Fast")
  })

  it("supports OPENCODE_API_KEY env fallback when providers.json is absent", async () => {
    const homeDir = makeTempHome()
    const selection = await Effect.runPromise(
      resolveChatSelection({
        mode: "cloud",
        model: "deepseek-v4.1-flash-ultra-fast",
        homeDir,
        env: { OPENCODE_API_KEY: "oc_sk_env_only_key" },
        fetchImpl: (async () => {
          throw new Error("no network probe expected")
        }) as typeof fetch
      })
    )
    expect(selection.endpoint.provider).toBe("opencode")
    expect(selection.endpoint.model).toBe("deepseek-v4.1-flash-ultra-fast")
    expect(selection.endpoint.apiKey).toBe("oc_sk_env_only_key")
  })

  it("probes GET /models for arbitrary custom providers when discoverModels is enabled, filtering non-chat and opencode free models", async () => {
    const homeDir = makeTempHome()
    upsertCustomProvider(
      {
        id: "my-gateway",
        baseUrl: "https://opencode.ai/inference/openai/v1",
        apiKey: "oc_sk_discover_test",
        discoverModels: true,
        enabled: true
      },
      homeDir
    )

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === "https://opencode.ai/inference/openai/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              { id: "deepseek-v4.1-flash-free", name: "Free", type: "chat" },
              { id: "veo-3.1-fast", name: "Veo", type: "video" },
              { id: "deepseek-v4.1-flash-ultra-fast", name: "DeepSeek V4.1 Flash 1214 Ultra Fast", type: "chat" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const catalog = await discoverAvailableModels({
      mode: "cloud",
      homeDir,
      env: {},
      fetchImpl: fakeFetch
    })

    const discovered = catalog.filter((m) => m.provider === "my-gateway")
    expect(discovered.map((m) => m.id)).toEqual(["deepseek-v4.1-flash-ultra-fast"])
    expect(discovered[0]?.label).toBe("DeepSeek V4.1 Flash 1214 Ultra Fast")
  })

  it("injects custom headers, x-opencode-session, and OpenCode DeepSeek reasoning_effort mapping on streamChatTurn", async () => {
    let capturedHeaders: Headers | undefined
    let capturedBody: Record<string, unknown> | undefined

    const fakeFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = new Headers(init?.headers)
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const sse = [
        'data: {"choices":[{"delta":{"reasoning_content":"plan","content":"OK"},"finish_reason":"stop"}]}',
        "data: [DONE]",
        ""
      ].join("\n")
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })
    }

    const events = await Effect.runPromise(
      Stream.runCollect(
        streamChatTurn(
          {
            provider: "opencode",
            protocol: "openai",
            baseUrl: OPENCODE_INFERENCE_BASE_URL,
            model: "deepseek-v4.1-flash-ultra-fast",
            apiKey: "oc_sk_stream_key",
            headers: { "x-custom-trace": "psi-1" },
            sessionHeader: "x-opencode-session"
          },
          [{ role: "user", content: "hi" }],
          {
            reasoningEffort: "xhigh",
            sessionId: "ses_custom_42",
            fetchImpl: fakeFetch
          }
        )
      )
    )

    expect(Array.from(events).length).toBeGreaterThan(0)
    expect(capturedHeaders?.get("authorization")).toBe("Bearer oc_sk_stream_key")
    expect(capturedHeaders?.get("x-opencode-session")).toBe("ses_custom_42")
    expect(capturedHeaders?.get("x-custom-trace")).toBe("psi-1")
    expect(capturedBody?.["reasoning_effort"]).toBe("max")
  })

  it("surfaces custom provider models in interactive `/model ` autocomplete picker and parses `psi provider` CLI subcommand", () => {
    const models = [
      {
        id: "openagents/pq4a",
        label: "PQ4A",
        provider: "openagents",
        protocol: "openai" as const,
        baseUrl: "https://openagents.com/api/v1",
        status: "cloud" as const
      },
      {
        id: "deepseek-v4.1-flash-ultra-fast",
        label: "DeepSeek V4.1 Flash 1214 Ultra Fast",
        provider: "opencode",
        protocol: "openai" as const,
        baseUrl: OPENCODE_INFERENCE_BASE_URL,
        status: "cloud" as const,
        aliases: ["opencode/deepseek-v4.1-flash-ultra-fast", "flash-ultra"]
      }
    ]

    const all = computeAutocompleteItems("/model ", {
      models,
      activeModel: { id: "openagents/pq4a", baseUrl: "https://openagents.com/api/v1" }
    })
    expect(all).toHaveLength(2)
    expect(all[0]?.label).toBe("* 1. openagents/pq4a")
    expect(all[1]?.label).toBe("2. deepseek-v4.1-flash-ultra-fast")
    expect(all[1]?.submitImmediately).toBe(true)

    const filtered = computeAutocompleteItems("/model ultra", { models })
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.replacement).toBe("/model deepseek-v4.1-flash-ultra-fast")

    const parsed = parseCliArgs(["provider", "add", "opencode", "oc_sk_abc"])
    expect(parsed.mode).toBe("provider")
    expect(parsed.providerArgs).toEqual(["add", "opencode", "oc_sk_abc"])
  })

  it("resolves numeric `/model <n>` autocomplete by 1-based catalog index instead of fuzzy-matching digits in aliases like pq4a", () => {
    const models = [
      {
        id: "google/gemini-4-neon",
        label: "Gemini 4 Neon",
        provider: "openagents",
        protocol: "openai" as const,
        baseUrl: "https://openagents.com/api/v1",
        status: "cloud" as const,
        aliases: ["neon"]
      },
      {
        id: "google/gemini-4-carbon",
        label: "Gemini 4 Carbon",
        provider: "openagents",
        protocol: "openai" as const,
        baseUrl: "https://openagents.com/api/v1",
        status: "cloud" as const,
        aliases: ["carbon"]
      },
      {
        id: "openagents/pq4a",
        label: "PQ4A (TPU & Swarm)",
        provider: "openagents",
        protocol: "openai" as const,
        baseUrl: "https://openagents.com/api/v1",
        status: "cloud" as const,
        aliases: ["pq4a"]
      },
      {
        id: "deepseek-v4.1-flash-ultra-fast",
        label: "DeepSeek V4.1 Flash 1214 Ultra Fast",
        provider: "opencode",
        protocol: "openai" as const,
        baseUrl: OPENCODE_INFERENCE_BASE_URL,
        status: "cloud" as const,
        aliases: ["opencode/deepseek-v4.1-flash-ultra-fast", "flash-ultra"]
      }
    ]

    const pick4 = computeAutocompleteItems("/model 4", {
      models,
      activeModel: { id: "openagents/pq4a", baseUrl: "https://openagents.com/api/v1" }
    })
    expect(pick4).toHaveLength(1)
    expect(pick4[0]?.label).toBe("4. deepseek-v4.1-flash-ultra-fast")
    expect(pick4[0]?.replacement).toBe("/model deepseek-v4.1-flash-ultra-fast")
    expect(pick4[0]?.submitImmediately).toBe(true)

    const pick3 = computeAutocompleteItems("/model 3", {
      models,
      activeModel: { id: "openagents/pq4a", baseUrl: "https://openagents.com/api/v1" }
    })
    expect(pick3).toHaveLength(1)
    expect(pick3[0]?.label).toBe("* 3. openagents/pq4a")
    expect(pick3[0]?.replacement).toBe("/model openagents/pq4a")

    expect(computeAutocompleteItems("/model 0", { models })).toEqual([])
    expect(computeAutocompleteItems("/model 99", { models })).toEqual([])
    expect(matchCatalogModel(models, "4")?.id).toBe("deepseek-v4.1-flash-ultra-fast")
    expect(matchCatalogModel(models, "0")).toBeUndefined()
    expect(matchCatalogModel(models, "99")).toBeUndefined()
  })
})
