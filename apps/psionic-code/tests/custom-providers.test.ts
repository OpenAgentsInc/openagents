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
  resolveCustomProviderProtocol,
  resolveCustomProvidersFilePath,
  upsertCustomProvider
} from "../src/chat/customProviders.ts"
import {
  ChatTurnEvent,
  discoverAvailableModels,
  matchCatalogModel,
  optionToEndpoint,
  resolveChatSelection,
  streamChatTurn,
  type ChatMessage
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
    expect(res.output).not.toContain("oc_sk_test")
    expect(res.output).toContain("••••alue")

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
    expect(listRes.output).not.toContain("oc_sk_test")
    expect(listRes.output).toContain("stored ••••alue")
    expect(listRes.output).toContain("deepseek-v4.1-flash-ultra-fast")
    expect(maskApiKey("oc_sk_test123456_secretvalue")).toBe("••••alue")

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

  it("preserves backward-compatible providers.json decoding while supporting wireApi='responses', protocol='openai-responses', and --responses CLI flag", () => {
    const homeDir = makeTempHome()
    const filePath = resolveCustomProvidersFilePath(homeDir)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(
      filePath,
      JSON.stringify(
        {
          version: 1,
          providers: [
            {
              id: "legacy-openai",
              baseUrl: "https://legacy.example.internal/v1",
              apiKey: "sk_legacy_123456"
            },
            {
              id: "grid-wire",
              protocol: "openai",
              wireApi: "responses",
              baseUrl: "https://grid.example.internal/v1",
              apiKey: "sk_grid_123456"
            },
            {
              id: "legacy-anthropic",
              protocol: "anthropic",
              baseUrl: "https://anth.example.internal/v1",
              apiKey: "sk_anth_123456"
            }
          ]
        },
        null,
        2
      ),
      "utf8"
    )

    const decoded = readCustomProviders(homeDir)
    expect(decoded).toHaveLength(3)
    expect(resolveCustomProviderProtocol(decoded[0]!)).toBe("openai")
    expect(resolveCustomProviderProtocol(decoded[1]!)).toBe("openai-responses")
    expect(resolveCustomProviderProtocol(decoded[2]!)).toBe("anthropic")

    const addRes = executeCustomProviderCommand(
      [
        "add",
        "qvac-b300",
        "https://b300.grid.internal/v1",
        "sk_qvac_secret_987654",
        "--responses",
        "--discover"
      ],
      { homeDir, env: {} }
    )
    expect(addRes.ok).toBe(true)
    expect(addRes.changed).toBe(true)
    expect(addRes.output).not.toContain("secret_987654")

    const wireFlagRes = executeCustomProviderCommand(
      [
        "add",
        "qvac-h100",
        "https://h100.grid.internal/v1",
        "sk_h100_secret_987654",
        "--openai",
        "--wire-api=responses"
      ],
      { homeDir, env: {} }
    )
    expect(wireFlagRes.ok).toBe(true)

    const listRes = executeCustomProviderCommand(["list"], { homeDir, env: {} })
    expect(listRes.ok).toBe(true)
    expect(listRes.output).toContain("qvac-b300 [enabled · openai-responses]")
    expect(listRes.output).toContain("qvac-h100 [enabled · openai-responses]")
    expect(listRes.output).toContain("grid-wire [enabled · openai-responses]")
  })

  it("discovers custom /v1/responses models and enriches contextLimit, maxSlots, and capabilities from /server_info (with /props fallback)", async () => {
    const homeDir = makeTempHome()
    upsertCustomProvider(
      {
        id: "qvac-grid",
        wireApi: "responses",
        baseUrl: "https://grid.cluster.internal/v1",
        apiKey: "sk_grid_token",
        headers: { "x-cluster-tenant": "eng" },
        discoverModels: true,
        enabled: true
      },
      homeDir
    )
    upsertCustomProvider(
      {
        id: "psionic-multi-gpu",
        protocol: "openai-responses",
        baseUrl: "https://psionic.cluster.internal/v1",
        apiKey: "sk_psi_token",
        models: [{ id: "qwen4-35b-a3b", label: "Qwen4 35B Cluster" }],
        discoverModels: true,
        enabled: true
      },
      homeDir
    )

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const hdrs = new Headers(init?.headers)
      if (url === "https://grid.cluster.internal/v1/models") {
        expect(hdrs.get("x-cluster-tenant")).toBe("eng")
        expect(hdrs.get("authorization")).toBe("Bearer sk_grid_token")
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "deepseek-v4.1-flash",
                name: "DeepSeek V4.1 Flash (QVAC Grid)",
                supported_endpoints: ["/v1/responses"]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://grid.cluster.internal/server_info") {
        return new Response(
          JSON.stringify({
            ok: true,
            active_backend: "cuda",
            context_length: 262144,
            max_slots: 16,
            capabilities: {
              responses_api: true,
              max_new_tokens_zero: true,
              tiered_cache_telemetry: true
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://psionic.cluster.internal/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://psionic.cluster.internal/props") {
        return new Response(
          JSON.stringify({ max_ctx: 131072, max_slots: 8, dflash_ready: true }),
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

    const gridModel = matchCatalogModel(catalog, "qvac-grid/deepseek-v4.1-flash")
    expect(gridModel).toBeDefined()
    expect(gridModel?.protocol).toBe("openai-responses")
    expect(gridModel?.contextLimit).toBe(262144)
    expect(gridModel?.maxSlots).toBe(16)
    expect(gridModel?.capabilities?.responsesApi).toBe(true)
    expect(gridModel?.capabilities?.maxNewTokensZero).toBe(true)

    const gridEndpoint = optionToEndpoint(gridModel!)
    expect(gridEndpoint.protocol).toBe("openai-responses")
    expect(resolveModelContextWindowTokens(gridEndpoint)).toBe(262144)

    const pinnedCluster = matchCatalogModel(catalog, "psionic-multi-gpu/qwen4-35b-a3b")
    expect(pinnedCluster).toBeDefined()
    expect(pinnedCluster?.protocol).toBe("openai-responses")
    expect(pinnedCluster?.contextLimit).toBe(131072)
    expect(pinnedCluster?.maxSlots).toBe(8)

    // Verify end-to-end custom /v1/responses multi-turn streamChatTurn round-trip
    const requests: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = []
    const turn1Events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(
            gridEndpoint,
            [
              { role: "system", content: "Be concise." },
              { role: "user", content: "Patch README" }
            ],
            {
              tools: [
                {
                  name: "apply_patch",
                  description: "Apply patch",
                  kind: "custom",
                  format: { type: "grammar", syntax: "lark", definition: "start: /.+/" },
                  parameters: { type: "object", properties: {}, required: [] }
                }
              ],
              reasoningEffort: "high",
              fetchImpl: async (input, init) => {
                requests.push({
                  url: String(input),
                  body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
                })
                const sse = [
                  'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":0,"item":{"id":"rs_g1","type":"reasoning","summary":[{"type":"summary_text","text":"Will patch README."}],"encrypted_content":"sglang-reasoning-v1.grid_trace_1","status":"completed"}}\n',
                  'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":1,"item":{"id":"ctc_g1","call_id":"call_patch_g1","name":"apply_patch","type":"custom_tool_call","input":"*** Begin Patch\\n*** End Patch"}}\n',
                  'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_g1","object":"response","status":"completed","usage":{"input_tokens":120,"output_tokens":18}}}\n'
                ].join("\n")
                return new Response(sse, {
                  status: 200,
                  headers: { "content-type": "text/event-stream" }
                })
              }
            }
          )
        )
      )
    )

    expect(requests[0]?.url).toBe("https://grid.cluster.internal/v1/responses")
    expect(requests[0]?.body["store"]).toBe(false)
    expect(requests[0]?.body["include"]).toEqual(["reasoning.encrypted_content"])
    const done1 = turn1Events.find(ChatTurnEvent.guards.Done)!
    expect(done1.reasoningEncryptedContent).toBe("sglang-reasoning-v1.grid_trace_1")
    expect(done1.toolCalls?.[0]?.kind).toBe("custom")

    const turn2History: ReadonlyArray<ChatMessage> = [
      { role: "system", content: "Be concise." },
      { role: "user", content: "Patch README" },
      {
        role: "assistant",
        content: done1.text,
        reasoningContent: done1.reasoning,
        reasoningEncryptedContent: done1.reasoningEncryptedContent!,
        reasoningItemId: done1.reasoningItemId!,
        toolCalls: done1.toolCalls!
      },
      {
        role: "tool",
        toolCallId: "call_patch_g1",
        toolName: "apply_patch",
        content: "Patched README."
      }
    ]

    await Effect.runPromise(
      Stream.runCollect(
        streamChatTurn(gridEndpoint, turn2History, {
          fetchImpl: async (input, init) => {
            requests.push({
              url: String(input),
              body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
            })
            return new Response(
              'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Done."}\n\n' +
                'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_g2","object":"response","status":"completed","usage":{"input_tokens":160,"output_tokens":4}}}\n\n',
              { status: 200, headers: { "content-type": "text/event-stream" } }
            )
          }
        })
      )
    )

    const turn2Input = requests[1]?.body["input"] as ReadonlyArray<Record<string, unknown>>
    expect(turn2Input).toEqual([
      { type: "message", role: "user", content: "Patch README" },
      {
        type: "reasoning",
        id: "rs_g1",
        summary: [{ type: "summary_text", text: "Will patch README." }],
        encrypted_content: "sglang-reasoning-v1.grid_trace_1"
      },
      {
        type: "custom_tool_call",
        call_id: "call_patch_g1",
        name: "apply_patch",
        input: "*** Begin Patch\n*** End Patch"
      },
      {
        type: "custom_tool_call_output",
        call_id: "call_patch_g1",
        output: "Patched README."
      }
    ])
  })

  it("never probes /server_info, /props, or /health on custom providers pointing to cloud endpoints", async () => {
    const homeDir = makeTempHome()
    upsertCustomProvider(
      {
        id: "or-custom",
        protocol: "openai-responses",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-secret-token",
        discoverModels: true,
        enabled: true
      },
      homeDir
    )
    upsertCustomProvider(
      {
        id: "oa-trailing-dot",
        protocol: "openai",
        baseUrl: "https://api.openai.com./v1",
        apiKey: "sk-oa-secret-token",
        discoverModels: true,
        enabled: true
      },
      homeDir
    )

    const seenUrls: Array<string> = []
    const catalog = await discoverAvailableModels({
      mode: "cloud",
      homeDir,
      env: {},
      fetchImpl: async (input) => {
        const url = String(input)
        seenUrls.push(url)
        if (url.endsWith("/models")) {
          return new Response(
            JSON.stringify({ data: [{ id: "gpt-4.1-mini" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("unexpected sidecar probe", { status: 500 })
      }
    })

    expect(
      seenUrls.some(
        (u) => u.includes("/server_info") || u.includes("/props") || u.includes("/health")
      )
    ).toBe(false)
    expect(matchCatalogModel(catalog, "or-custom/gpt-4.1-mini")).toBeDefined()
  })

  it("masks provider API keys to at most 4 characters across maskApiKey, provider add, and provider list (#15005)", () => {
    expect(maskApiKey(undefined)).toBe("(none)")
    expect(maskApiKey("")).toBe("(none)")
    expect(maskApiKey("   ")).toBe("(none)")

    // Short keys (< 12 chars) reveal 0 secret characters
    for (const shortKey of ["a", "ab", "abcd", "short123", "test-key-1", "12345678901"]) {
      expect(maskApiKey(shortKey)).toBe("••••")
    }

    // 12+ char keys reveal strictly at most 4 characters (never a 10-char prefix)
    expect(maskApiKey("test-key-1234567890")).toBe("••••7890")
    expect(maskApiKey("sk-live-secret9999")).toBe("••••9999")

    const homeDir = makeTempHome()
    const addLong = executeCustomProviderCommand(
      ["add", "demo-long", "https://example.invalid/v1", "test-key-1234567890"],
      { homeDir, env: {} }
    )
    expect(addLong.ok).toBe(true)
    expect(addLong.output).toContain("Key: ••••7890")
    expect(addLong.output).not.toContain("test-key-1")

    const addShort = executeCustomProviderCommand(
      ["add", "demo-short", "https://example.invalid/v1", "short123"],
      { homeDir, env: {} }
    )
    expect(addShort.ok).toBe(true)
    expect(addShort.output).toContain("Key: ••••")
    expect(addShort.output).not.toContain("short123")
    expect(addShort.output).not.toContain("sh…")

    const listRes = executeCustomProviderCommand(["list"], { homeDir, env: {} })
    expect(listRes.ok).toBe(true)
    expect(listRes.output).toContain("stored ••••7890")
    expect(listRes.output).toContain("stored ••••")
    expect(listRes.output).not.toContain("test-key-1")
    expect(listRes.output).not.toContain("short123")
  })
})
