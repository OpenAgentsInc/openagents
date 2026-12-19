import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  clearPsionicServerProbeCachesForTests,
  setCachedPsionicServerInfo,
  type PsionicProbedServerInfo,
  type PsionicServerInfo
} from "../src/chat/localPsionic.ts"
import { saveStoredPreferences } from "../src/chat/preferences.ts"
import {
  buildProviderRequestSpec,
  ChatTurnEvent,
  clearPsionicPrefixSeedCacheForTests,
  isPsionicPrefixWarmed,
  isStrictEligibleToolDefinition,
  prewarmPsionicQwen4Prefix,
  probeEndpointServerInfo,
  requestNonStreamingChatTurn,
  seedPsionicPromptPrefix,
  serializeOpenAiWireTools,
  serializeResponsesTools,
  streamChatTurn,
  supportsStrictToolsEndpoint,
  supportsStructuralTagEndpoint,
  type ChatEndpoint,
  type StructuralTagSpec
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  deriveWorkspaceCorpusId,
  MAX_WORKSPACE_CORPUS_SYNC_BYTES,
  MAX_WORKSPACE_CORPUS_SYNC_TOKENS,
  packWorkspaceCorpusAddPayload,
  resolveSafeWorkspaceCorpusEndpoint,
  WorkspaceCorpusManager
} from "../src/chat/workspaceCorpusManager.ts"
import { makeAgentId } from "../src/contracts/ids.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import { convertMcpInputSchema } from "../src/mcp/client.ts"
import { CloudEndpointBlockedError } from "../src/runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../src/runtime/loopback.ts"
import { ShutdownCoordinator } from "../src/runtime/shutdown.ts"
import {
  createDefaultWorkspaceTools,
  toWireToolDefinitions,
  type ToolWireDefinition
} from "../src/tools/workspaceTools.ts"
import { createWorktreeTools } from "../src/tools/worktreeTools.ts"

function makeServerInfoFixture(overrides?: {
  readonly strict_tools?: boolean
  readonly structural_tag?: boolean
  readonly external_corpus?: boolean
}): PsionicServerInfo {
  return {
    ok: true,
    status: "ok",
    engine_build: "psionic-qwen4-v2",
    backend: "psionic-metal",
    active_backend: "metal",
    model: "local/pq4a",
    model_id: "local/pq4a",
    model_family: "qwen4exp",
    architecture: "qwen4exp",
    max_ctx: 131_072,
    max_slots: 2,
    supports_tools: true,
    capabilities: {
      strict_tools: overrides?.strict_tools ?? true,
      structural_tag: overrides?.structural_tag ?? true,
      external_corpus: overrides?.external_corpus ?? true,
      max_new_tokens_zero: true,
      responses_api: true,
      health_generate: true,
      tiered_cache_telemetry: true,
      vision: false,
      speculative_decoding: true
    }
  }
}

function makeProbedInfo(overrides?: {
  readonly strict_tools?: boolean
  readonly structural_tag?: boolean
  readonly external_corpus?: boolean
}): PsionicProbedServerInfo {
  const info = makeServerInfoFixture(overrides)
  return {
    source: "server_info",
    info,
    props: {
      modelId: "local/pq4a",
      activeLoraId: undefined,
      activeLoraPath: undefined,
      dflashReady: true,
      draftK: 8,
      contextWindowTokens: 131_072,
      maxSlots: 2
    },
    probedAtMs: Date.now()
  }
}

function makeSseResponse(chunks: ReadonlyArray<object>): Response {
  const payload = `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Issue #14824 — Strict / structural_tag constrained tool calling & WorkspaceCorpusManager", () => {
  const tempDirs: Array<string> = []

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    clearPsionicServerProbeCachesForTests()
    clearPsionicPrefixSeedCacheForTests()
  })

  afterEach(() => {
    clearPsionicServerProbeCachesForTests()
    clearPsionicPrefixSeedCacheForTests()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("emits strict:true on eligible workspace & MCP tools across /v1/chat/completions and /v1/responses, and omits strict on unsupported/custom/open-map tools", () => {
    const baseUrl = "http://127.0.0.1:18097/v1"
    const chatEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl,
      model: "local/pq4a"
    }
    const responsesEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai-responses",
      baseUrl,
      model: "local/pq4a"
    }

    const builtinTools = toWireToolDefinitions(createDefaultWorkspaceTools())
    const mcpTool: ToolWireDefinition = {
      name: "mcp__github__get_issue",
      description: "Fetch issue details",
      parameters: convertMcpInputSchema({
        type: "object",
        properties: {
          repo: { type: "string" },
          issue_number: { type: "integer" }
        },
        required: ["repo", "issue_number"],
        additionalProperties: false
      })
    }
    const openDynamicMapTool: ToolWireDefinition = {
      name: "mcp__kv__put_arbitrary",
      description: "Accepts arbitrary undeclared dynamic keys",
      parameters: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: true
      }
    }
    const brokenRequiredTool: ToolWireDefinition = {
      name: "broken_required_tool",
      description: "Required key missing from properties",
      parameters: {
        type: "object",
        properties: { present: { type: "string" } },
        required: ["present", "ghost_missing"]
      }
    }
    const customFreeformTool: ToolWireDefinition = {
      name: "apply_patch_custom",
      description: "Custom freeform patch tool",
      kind: "custom",
      parameters: { type: "object", properties: {}, required: [] }
    }
    const explicitOptOutTool: ToolWireDefinition = {
      name: "manual_unconstrained",
      description: "Explicitly opted out of strict mode",
      strict: false,
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      }
    }

    const allTools: ReadonlyArray<ToolWireDefinition> = [
      ...builtinTools,
      mcpTool,
      openDynamicMapTool,
      brokenRequiredTool,
      customFreeformTool,
      explicitOptOutTool
    ]

    // 1. Before /server_info advertises strict_tools: clean fallback with zero `strict` flags
    expect(supportsStrictToolsEndpoint(chatEndpoint)).toBe(false)
    const unprobedSpec = buildProviderRequestSpec(
      chatEndpoint,
      [{ role: "user", content: "hi" }],
      allTools,
      "auto",
      "medium",
      undefined
    )
    const unprobedPayload = JSON.parse(unprobedSpec.body) as {
      readonly tools: ReadonlyArray<{ readonly function: { readonly name: string; readonly strict?: boolean } }>
    }
    expect(unprobedPayload.tools.every((t) => t.function.strict === undefined)).toBe(true)

    // 2. When /server_info advertises strict_tools: true
    setCachedPsionicServerInfo(
      "http://127.0.0.1:18097",
      makeProbedInfo({ strict_tools: true, structural_tag: true })
    )
    expect(supportsStrictToolsEndpoint(chatEndpoint)).toBe(true)
    expect(supportsStructuralTagEndpoint(chatEndpoint)).toBe(true)

    const strictChatSpec = buildProviderRequestSpec(
      chatEndpoint,
      [{ role: "user", content: "inspect files" }],
      allTools,
      "auto",
      "medium",
      undefined
    )
    const strictChatBody = JSON.parse(strictChatSpec.body) as {
      readonly tools: ReadonlyArray<{
        readonly function: { readonly name: string; readonly strict?: boolean }
      }>
    }
    const byNameChat = new Map(strictChatBody.tools.map((t) => [t.function.name, t.function.strict]))
    for (const builtin of builtinTools) {
      expect(byNameChat.get(builtin.name)).toBe(true)
    }
    expect(byNameChat.get("mcp__github__get_issue")).toBe(true)
    expect(byNameChat.get("mcp__kv__put_arbitrary")).toBeUndefined()
    expect(byNameChat.get("broken_required_tool")).toBeUndefined()
    expect(byNameChat.get("manual_unconstrained")).toBeUndefined()

    // 3. /v1/responses emits top-level `tools[].strict: true` on eligible function tools and omits on custom tools
    const strictRespSpec = buildProviderRequestSpec(
      responsesEndpoint,
      [{ role: "user", content: "inspect files" }],
      allTools,
      "auto",
      "medium",
      undefined
    )
    const strictRespBody = JSON.parse(strictRespSpec.body) as {
      readonly tools: ReadonlyArray<{
        readonly type: string
        readonly name: string
        readonly strict?: boolean
      }>
    }
    const byNameResp = new Map(strictRespBody.tools.map((t) => [t.name, t]))
    expect(byNameResp.get("read")?.strict).toBe(true)
    expect(byNameResp.get("edit")?.strict).toBe(true)
    expect(byNameResp.get("mcp__github__get_issue")?.strict).toBe(true)
    expect(byNameResp.get("apply_patch_custom")?.type).toBe("custom")
    expect(byNameResp.get("apply_patch_custom")?.strict).toBeUndefined()
    expect(byNameResp.get("mcp__kv__put_arbitrary")?.strict).toBeUndefined()
  })

  it("honors PSIONIC_STRICT_TOOLS=0 env opt-out, preferences.json strictTools:false, structural_tag passthrough, and HTTP 400 strict fallback", async () => {
    const tmpHome = makeTempDir("psi-strict-prefs-")
    const baseUrl = "http://127.0.0.1:18098/v1"
    setCachedPsionicServerInfo(
      "http://127.0.0.1:18098",
      makeProbedInfo({ strict_tools: true, structural_tag: true })
    )
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl,
      model: "local/pq4a"
    }
    const tools = toWireToolDefinitions(createDefaultWorkspaceTools()).slice(0, 3)

    // 1. Env opt-out PSIONIC_STRICT_TOOLS=0
    const envOptOutSpec = buildProviderRequestSpec(
      endpoint,
      [{ role: "user", content: "hi" }],
      tools,
      "auto",
      "medium",
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      { env: { PSIONIC_STRICT_TOOLS: "0" }, homeDir: tmpHome }
    )
    expect(envOptOutSpec.usedStrictTools).toBe(false)
    const envOptOutTools = (JSON.parse(envOptOutSpec.body) as { tools: Array<{ function: { strict?: boolean } }> }).tools
    expect(envOptOutTools.every((t) => t.function.strict === undefined)).toBe(true)

    // 2. Persisted preferences.json opt-out (`strictTools: false`)
    saveStoredPreferences({ strictTools: false }, tmpHome)
    clearPsionicPrefixSeedCacheForTests()
    setCachedPsionicServerInfo(
      "http://127.0.0.1:18098",
      makeProbedInfo({ strict_tools: true, structural_tag: true })
    )
    expect(supportsStrictToolsEndpoint(endpoint, { env: {}, homeDir: tmpHome })).toBe(false)

    // 3. Explicit structural_tag passthrough suppresses conflicting strict tools in the same request
    saveStoredPreferences({ strictTools: true }, tmpHome)
    clearPsionicPrefixSeedCacheForTests()
    setCachedPsionicServerInfo(
      "http://127.0.0.1:18098",
      makeProbedInfo({ strict_tools: true, structural_tag: true })
    )
    const tagSpec: StructuralTagSpec = {
      type: "structural_tag",
      triggers: ["<patch_json>"],
      structures: [
        {
          begin: "<patch_json>\n",
          schema: {
            type: "object",
            properties: { file: { type: "string" }, line: { type: "integer" } },
            required: ["file", "line"],
            additionalProperties: false
          },
          end: "\n</patch_json>"
        }
      ]
    }
    const withTag = buildProviderRequestSpec(
      endpoint,
      [{ role: "user", content: "emit patch" }],
      tools,
      "auto",
      "medium",
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      { env: {}, homeDir: tmpHome, structuralTag: tagSpec }
    )
    expect(withTag.usedStructuralTag).toBe(true)
    expect(withTag.usedStrictTools).toBe(false)
    const parsedTagBody = JSON.parse(withTag.body) as {
      readonly structural_tag?: StructuralTagSpec
      readonly tools?: Array<{ readonly function: { readonly strict?: boolean } }>
    }
    expect(parsedTagBody.structural_tag).toEqual(tagSpec)
    expect(parsedTagBody.tools?.every((t) => t.function.strict === undefined)).toBe(true)

    // 4. Graceful HTTP 400 fallback when an endpoint rejects strict tool schema
    const sentStrictFlags: Array<boolean> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly tools?: Array<{ readonly function: { readonly strict?: boolean } }>
      }
      const hadStrict = body.tools?.some((t) => t.function.strict === true) ?? false
      sentStrictFlags.push(hadStrict)
      if (hadStrict) {
        return new Response(
          JSON.stringify({
            error: {
              type: "invalid_request_error",
              message: "invalid or unsupported parameter schema in strict tool"
            }
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        )
      }
      return makeSseResponse([
        { choices: [{ delta: { content: "Recovered cleanly without strict." } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 42, completion_tokens: 6 } }
      ])
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(endpoint, [{ role: "user", content: "hello" }], {
            tools,
            env: {},
            homeDir: tmpHome,
            fetchImpl: mockFetch
          })
        )
      )
    ) as Array<ChatTurnEvent>
    expect(sentStrictFlags).toEqual([true, false])
    const done = events.find((e) => e._tag === "Done")
    expect(done?._tag === "Done" && done.text).toBe("Recovered cleanly without strict.")
    // Negative capability cached: subsequent turn goes straight to non-strict
    expect(supportsStrictToolsEndpoint(endpoint, { env: {}, homeDir: tmpHome })).toBe(false)
  })

  it("preserves 100% byte-identical wire tools across prewarmPsionicQwen4Prefix, seedPsionicPromptPrefix, requestNonStreamingChatTurn, and streamChatTurn", async () => {
    const baseUrl = "http://127.0.0.1:18099/v1"
    setCachedPsionicServerInfo("http://127.0.0.1:18099", makeProbedInfo({ strict_tools: true }))
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl,
      model: "local/pq4a"
    }
    const tools = toWireToolDefinitions(createDefaultWorkspaceTools())
    const systemPrompt = "Static coding system prompt\n__PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY__\nDynamic tail"
    const canonicalExpected = JSON.stringify(serializeOpenAiWireTools(tools, { strictTools: true }))

    const observedToolsJsonByRoute = new Map<string, string>()
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const body = JSON.parse(String(init?.body ?? "{}")) as { readonly tools?: unknown; readonly stream?: boolean; readonly max_tokens?: number }
      const routeLabel = url.endsWith("/v1/prefix-prewarm")
        ? "prewarm"
        : body.max_tokens === 0
          ? "seed"
          : body.stream === false
            ? "nonstream"
            : "stream"
      observedToolsJsonByRoute.set(routeLabel, JSON.stringify(body.tools))

      if (url.endsWith("/v1/prefix-prewarm")) {
        return new Response(JSON.stringify({ status: "ok", cached_tokens: 512 }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      if (body.stream === false) {
        return new Response(
          JSON.stringify({
            id: "cmpl-1",
            choices: [{ index: 0, message: { role: "assistant", content: body.max_tokens === 0 ? "" : "ok" }, finish_reason: body.max_tokens === 0 ? "length" : "stop" }],
            usage: { prompt_tokens: 512, completion_tokens: body.max_tokens === 0 ? 0 : 1 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return makeSseResponse([
        { choices: [{ delta: { content: "ok" } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 512, completion_tokens: 1 } }
      ])
    }

    // 1. Prewarm populates exact strict-aware prefix cache key
    await prewarmPsionicQwen4Prefix(endpoint, systemPrompt, tools, mockFetch, 0, { env: {} })
    expect(observedToolsJsonByRoute.get("prewarm")).toBe(canonicalExpected)
    expect(isPsionicPrefixWarmed(baseUrl, endpoint.model, systemPrompt, tools, { env: {} })).toBe(true)

    // 2. Subagent prefix seed recognizes warm prefix and skips redundant HTTP request!
    const warmSeed = await seedPsionicPromptPrefix(endpoint, {
      systemPrompt,
      tools,
      env: {},
      fetchImpl: mockFetch
    })
    expect(warmSeed.ok).toBe(true)
    expect(warmSeed.skipped).toBe(true)

    // 3. Cold seed + non-streaming + streaming all produce the exact same `tools` JSON bytes
    clearPsionicPrefixSeedCacheForTests()
    setCachedPsionicServerInfo("http://127.0.0.1:18099", makeProbedInfo({ strict_tools: true }))

    const coldSeed = await seedPsionicPromptPrefix(endpoint, {
      systemPrompt,
      tools,
      env: {},
      fetchImpl: mockFetch
    })
    expect(coldSeed.ok).toBe(true)
    expect(coldSeed.skipped).toBe(false)

    await Effect.runPromise(
      requestNonStreamingChatTurn(
        endpoint,
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: "ping" }
        ],
        { tools, env: {}, fetchImpl: mockFetch }
      )
    )
    await Effect.runPromise(
      Stream.runCollect(
        streamChatTurn(
          endpoint,
          [
            { role: "system", content: systemPrompt },
            { role: "user", content: "ping" }
          ],
          { tools, env: {}, fetchImpl: mockFetch }
        )
      )
    )

    expect(observedToolsJsonByRoute.get("seed")).toBe(canonicalExpected)
    expect(observedToolsJsonByRoute.get("nonstream")).toBe(canonicalExpected)
    expect(observedToolsJsonByRoute.get("stream")).toBe(canonicalExpected)
  })

  it("syncs read/grep/edit + git diff hunks into /v1/corpus/add and removes corpora cleanly on /clear, worktree switch, and ShutdownCoordinator teardown", async () => {
    const repoDir = makeTempDir("psi-corpus-git-")
    const wtBaseDir = makeTempDir("psi-corpus-wt-")
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "Psionic Test"], { cwd: repoDir, stdio: "ignore" })
    fs.writeFileSync(
      path.join(repoDir, "engine.ts"),
      "export const hyperQuantumTokenAlpha = 41;\nexport function computeFlux() { return hyperQuantumTokenAlpha; }\n",
      "utf8"
    )
    execFileSync("git", ["add", "engine.ts"], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" })

    const baseUrl = "http://127.0.0.1:18101/v1"
    setCachedPsionicServerInfo(
      "http://127.0.0.1:18101",
      makeProbedInfo({ strict_tools: true, external_corpus: true })
    )
    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl,
      model: "local/pq4a"
    }

    const serverCorpora = new Map<string, { tokenCount: number; documents: ReadonlyArray<string> }>()
    const addRequests: Array<{ corpus_id: string; documents: ReadonlyArray<string>; max_tokens: number }> = []
    const removeRequests: Array<{ corpus_id: string }> = []
    let chatTurnCall = 0

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/v1/corpus/add")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          readonly corpus_id: string
          readonly documents: ReadonlyArray<string>
          readonly max_tokens: number
        }
        // Assert strict wire contract: zero extra keys!
        expect(Object.keys(parsed).sort()).toEqual(["corpus_id", "documents", "max_tokens"])
        expect(parsed.max_tokens).toBeLessThanOrEqual(MAX_WORKSPACE_CORPUS_SYNC_TOKENS)
        expect(Buffer.byteLength(String(init?.body ?? ""), "utf8")).toBeLessThanOrEqual(
          MAX_WORKSPACE_CORPUS_SYNC_BYTES
        )
        addRequests.push(parsed)
        const tokCount = parsed.documents.join("\n").split(/\s+/).length
        serverCorpora.set(parsed.corpus_id, { tokenCount: tokCount, documents: parsed.documents })
        return new Response(
          JSON.stringify({
            ok: true,
            status: "ok",
            corpus_id: parsed.corpus_id,
            loaded_token_count: tokCount,
            documents_loaded: parsed.documents.length,
            documents_total: parsed.documents.length,
            truncated: false
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/v1/corpus/remove")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { readonly corpus_id: string }
        expect(Object.keys(parsed)).toEqual(["corpus_id"])
        removeRequests.push(parsed)
        const existed = serverCorpora.delete(parsed.corpus_id)
        return new Response(
          JSON.stringify({
            ok: true,
            status: "ok",
            corpus_id: parsed.corpus_id,
            removed: existed
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/v1/corpus/list")) {
        const list = Array.from(serverCorpora.entries()).map(([corpus_id, data]) => ({
          corpus_id,
          token_count: data.tokenCount,
          documents: data.documents.length
        }))
        return new Response(
          JSON.stringify({
            ok: true,
            corpora: list,
            total_tokens: list.reduce((acc, x) => acc + x.token_count, 0)
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      chatTurnCall += 1
      if (chatTurnCall === 1) {
        return makeSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_r",
                      type: "function",
                      function: { name: "read", arguments: JSON.stringify({ filePath: "engine.ts" }) }
                    },
                    {
                      index: 1,
                      id: "call_g",
                      type: "function",
                      function: { name: "grep", arguments: JSON.stringify({ pattern: "hyperQuantumTokenAlpha" }) }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
        ])
      }
      if (chatTurnCall === 2) {
        return makeSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_e",
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "engine.ts",
                          oldString: "hyperQuantumTokenAlpha = 41;",
                          newString: "hyperQuantumTokenAlpha = 42;"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
        ])
      }
      return makeSseResponse([
        { choices: [{ delta: { content: "Updated engine.ts to 42." } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 8 } }
      ])
    }

    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repoDir,
      undefined,
      {
        worktreesBaseDir: wtBaseDir,
        workspaceCorpusOptions: { fetchImpl: mockFetch, debounceMs: 0 }
      }
    )

    const initialCorpusId = session.getWorkspaceCorpus().getCorpusId()
    expect(initialCorpusId).toMatch(/^psicode-[0-9a-f]{12}-/)

    await Effect.runPromise(
      Stream.runCollect(
        session.streamTurn("Inspect and update hyperQuantumTokenAlpha in engine.ts", {
          fetchImpl: mockFetch
        })
      )
    )

    // Both round 1 (read + grep) and round 2 (edit + git diff hunk) synced into `initialCorpusId`
    expect(addRequests.length).toBe(2)
    expect(addRequests[0]?.corpus_id).toBe(initialCorpusId)
    const latestDocsJoined = addRequests[1]!.documents.join("\n")
    expect(latestDocsJoined).toContain("hyperQuantumTokenAlpha = 42;")
    expect(latestDocsJoined).toContain("// git diff")
    expect(latestDocsJoined).toContain("+export const hyperQuantumTokenAlpha = 42;")

    // Re-syncing identical content is SHA-256 deduplicated (0 extra HTTP calls)
    const dedupRes = await session.getWorkspaceCorpus().sync(baseUrl, { fetchImpl: mockFetch })
    expect(dedupRes.status).toBe("deduped")
    expect(addRequests.length).toBe(2)

    // GET /v1/corpus/list reports loaded corpus
    const listedBeforeClear = await session.getWorkspaceCorpus().list(baseUrl, { fetchImpl: mockFetch })
    expect(listedBeforeClear?.corpora).toHaveLength(1)
    expect(listedBeforeClear?.corpora[0]?.corpus_id).toBe(initialCorpusId)

    // 1. `/clear` removes the active corpus via POST /v1/corpus/remove
    session.clear()
    await session.getWorkspaceCorpus().awaitIdle()
    expect(removeRequests).toContainEqual({ corpus_id: initialCorpusId })
    expect(serverCorpora.size).toBe(0)

    // 2. Re-add, then switch git worktree via `enter_worktree`: old corpus removed & new corpus_id rotated
    session.getWorkspaceCorpus().recordRead("engine.ts", "export const afterClear = true;")
    const reSync = await session.getWorkspaceCorpus().sync(baseUrl, { fetchImpl: mockFetch })
    expect(reSync.status).toBe("synced")
    expect(serverCorpora.has(initialCorpusId)).toBe(true)

    const wtTools = createWorktreeTools(session.getWorktreeManager())
    const enterTool = wtTools.tools.find((t) => t.name === "enter_worktree")!
    await Effect.runPromise(
      enterTool.executeRaw(JSON.stringify({ name: "feat-corpus" }), {
        cwd: repoDir,
        sessionId: session.getSessionId(),
        agentId: makeAgentId("agent_test")
      })
    )
    await session.getWorkspaceCorpus().awaitIdle()

    const worktreeCorpusId = session.getWorkspaceCorpus().getCorpusId()
    expect(worktreeCorpusId).not.toBe(initialCorpusId)
    expect(serverCorpora.has(initialCorpusId)).toBe(false)

    // Sync inside new worktree, then shut down via ShutdownCoordinator -> removes worktree corpus!
    session.getWorkspaceCorpus().recordEdit("engine.ts", "export const insideWorktree = 99;")
    await session.getWorkspaceCorpus().sync(baseUrl, { fetchImpl: mockFetch })
    expect(serverCorpora.has(worktreeCorpusId)).toBe(true)

    const coordinator = new ShutdownCoordinator({ timeoutMs: 2_000 })
    coordinator.register("session-corpus", () => session.disposeTasks())
    await coordinator.shutdown({ exitCode: 0 })
    expect(serverCorpora.size).toBe(0)
    expect(removeRequests).toContainEqual({ corpus_id: worktreeCorpusId })
  })

  it("falls back to /v1/workspace-context on 404 strictly on loopback and backs off exponentially on 409 corpus_load_in_progress", async () => {
    const tmpDir = makeTempDir("psi-corpus-404-409-")
    let fakeNow = 10_000
    let legacyCalls = 0
    let conflictCount = 0
    let addAttemptsOnBusy = 0

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith("http://127.0.0.1:18102")) {
        if (url.endsWith("/v1/corpus/add")) {
          return new Response("Not Found", { status: 404 })
        }
        if (url.endsWith("/v1/workspace-context")) {
          legacyCalls += 1
          return new Response(JSON.stringify({ status: "ok" }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
      }
      if (url.startsWith("http://127.0.0.1:18103") && url.endsWith("/v1/corpus/add")) {
        addAttemptsOnBusy += 1
        if (conflictCount < 2) {
          conflictCount += 1
          return new Response(
            JSON.stringify({
              ok: false,
              error: "corpus_load_in_progress",
              message: "Another corpus load is already in progress."
            }),
            { status: 409, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({
            ok: true,
            status: "ok",
            corpus_id: "ok-after-backoff",
            loaded_token_count: 64,
            documents_loaded: 1,
            documents_total: 1,
            truncated: false
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("unexpected", { status: 500 })
    }

    const mgr = new WorkspaceCorpusManager({
      sessionId: "ses_backoff_test",
      worktreePath: tmpDir,
      fetchImpl: mockFetch,
      initialBackoffMs: 250,
      now: () => fakeNow
    })
    mgr.recordRead("src/main.ts", "export const symbolForDrafting = 12345;")

    // 1. 404 on strict loopback falls back to POST /v1/workspace-context
    const fallbackRes = await mgr.sync("http://127.0.0.1:18102/v1")
    expect(fallbackRes.status).toBe("fallback_workspace_context")
    expect(legacyCalls).toBe(1)

    // 2. 409 conflict enters bounded exponential backoff (250ms -> 500ms) without hammering server
    const firstBusy = await mgr.sync("http://127.0.0.1:18103/v1")
    expect(firstBusy).toEqual({
      status: "busy_backoff",
      corpusId: mgr.getCorpusId(),
      retryAfterMs: 250
    })
    expect(addAttemptsOnBusy).toBe(1)

    // Calling sync 100ms later stays gated locally without making an HTTP call
    fakeNow += 100
    const gatedDuringBackoff = await mgr.sync("http://127.0.0.1:18103/v1")
    expect(gatedDuringBackoff.status).toBe("busy_backoff")
    expect(addAttemptsOnBusy).toBe(1)

    // Advance past 250ms -> second 409 doubles backoff to 500ms
    fakeNow += 200
    const secondBusy = await mgr.sync("http://127.0.0.1:18103/v1")
    expect(secondBusy).toEqual({
      status: "busy_backoff",
      corpusId: mgr.getCorpusId(),
      retryAfterMs: 500
    })
    expect(addAttemptsOnBusy).toBe(2)

    // Advance past 500ms -> succeeds cleanly and clears backoff
    fakeNow += 550
    const recovered = await mgr.sync("http://127.0.0.1:18103/v1")
    expect(recovered.status).toBe("synced")
    expect(addAttemptsOnBusy).toBe(3)

    // 3. In cloud profile, if a verified self-hosted remote server returns 404 on /v1/corpus/add,
    // it MUST NEVER fall back to /v1/workspace-context!
    if (isCloudFeatureEnabled()) {
      const selfHostedUrl = "https://grid-node.internal.example/v1"
      let remoteLegacyHit = false
      const remoteFetch: typeof fetch = async (input) => {
        const u = String(input)
        if (u.endsWith("/server_info")) {
          return new Response(
            JSON.stringify(makeServerInfoFixture({ external_corpus: true })),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (u.endsWith("/v1/corpus/add")) {
          return new Response("Not Found", { status: 404 })
        }
        if (u.endsWith("/v1/workspace-context")) {
          remoteLegacyHit = true
          return new Response("LEAK!", { status: 200 })
        }
        return new Response("unexpected", { status: 500 })
      }
      await probeEndpointServerInfo(selfHostedUrl, undefined, remoteFetch, 500)
      const remoteRes = await mgr.sync(selfHostedUrl, { fetchImpl: remoteFetch })
      expect(remoteRes.status).toBe("unsupported")
      expect(remoteLegacyHit).toBe(false)
    }
  })

  // =========================================================================
  // @anomaly/tear Property-Based Tests (runs in both local-psionic & cloud!)
  // =========================================================================

  const CLOUD_AND_HOSTILE_URL_CANDIDATES = [
    `https://${["api", "openai", "com"].join(".")}/v1`,
    `https://${["api", "anthropic", "com"].join(".")}/v1`,
    `https://${["openagents", "com"].join(".")}/api/v1`,
    `https://${["staging", "openagents", "com"].join(".")}/api/v1`,
    `https://${["openrouter", "ai"].join(".")}/api/v1`,
    `https://${["api", "fireworks", "ai"].join(".")}/inference/v1`,
    `https://${["opencode", "ai"].join(".")}/inference/v1`,
    "https://evil.example.com/v1",
    "http://192.168.1.50:8093/v1",
    "http://10.0.0.12:8093/v1",
    "http://169.254.169.254/latest/meta-data",
    "http://0.0.0.0:8093/v1",
    "http://[::]:8093/v1",
    "http://0177.0.0.1:8093/v1",
    "http://0x7f000001:8093/v1",
    "http://127.1:8093/v1",
    "http://2130706433:8093/v1",
    "http://token:secret@127.0.0.1:8093/v1",
    "https://127.0.0.1:8093/v1",
    "ws://127.0.0.1:8093/v1"
  ] as const

  const VALID_LOOPBACK_URLS = [
    "http://127.0.0.1:8093/v1",
    "http://127.0.0.1:18097/v1/chat/completions",
    "http://localhost:18097/v1",
    "http://[::1]:18097/v1"
  ] as const

  propTest(
    "WorkspaceCorpusManager enforces zero cloud & non-loopback leakage across add, remove, list, and 404 fallback in both profiles",
    property(
      gen.oneOf(
        gen.constantFrom(...CLOUD_AND_HOSTILE_URL_CANDIDATES),
        gen.constantFrom(...VALID_LOOPBACK_URLS)
      ),
      gen.constantFrom("sync", "remove", "list", "sync_404"),
      gen.bool(),
      async (candidateUrl, op, spoofExternalCorpusCap, cx) => {
        clearPsionicServerProbeCachesForTests()
        clearPsionicPrefixSeedCacheForTests()

        const strictLoopback = isStrictLoopbackUrl(candidateUrl)
        cx.collect(strictLoopback ? "strict-loopback" : "hostile-or-cloud")

        let networkCalls = 0
        let workspaceContextFallbackCalls = 0
        const spyFetch: typeof fetch = async (input) => {
          networkCalls += 1
          const u = String(input)
          if (u.endsWith("/v1/workspace-context")) {
            workspaceContextFallbackCalls += 1
          }
          if (op === "sync_404" && u.endsWith("/v1/corpus/add")) {
            return new Response("Not Found", { status: 404 })
          }
          if (u.endsWith("/v1/corpus/list")) {
            return new Response(JSON.stringify({ ok: true, corpora: [], total_tokens: 0 }), {
              status: 200
            })
          }
          if (u.endsWith("/v1/corpus/remove")) {
            return new Response(
              JSON.stringify({ ok: true, status: "ok", corpus_id: "c1", removed: true }),
              { status: 200 }
            )
          }
          return new Response(
            JSON.stringify({
              ok: true,
              status: "ok",
              corpus_id: "c1",
              loaded_token_count: 10,
              documents_loaded: 1,
              documents_total: 1,
              truncated: false
            }),
            { status: 200 }
          )
        }

        const mgr = new WorkspaceCorpusManager({
          sessionId: "pbt-session",
          worktreePath: os.tmpdir(),
          fetchImpl: spyFetch,
          debounceMs: 0
        })
        mgr.recordRead("secret.ts", "const TOP_SECRET_IDENTIFIER = 'never_leak_to_cloud';")

        // Determine if candidateUrl is a legitimately authorized self-hosted URL in cloud mode:
        // ONLY when cloud is enabled, spoofExternalCorpusCap === true, URL is valid http/https
        // without credentials/disallowed hosts/forbidden cloud domains!
        const cloudEnabled = isCloudFeatureEnabled()
        let allowedNonLoopbackInCloud = false
        if (!strictLoopback && cloudEnabled && spoofExternalCorpusCap) {
          try {
            resolveSafeWorkspaceCorpusEndpoint(candidateUrl, {
              explicitExternalCorpusCapability: true
            })
            allowedNonLoopbackInCloud = true
          } catch {
            allowedNonLoopbackInCloud = false
          }
        }

        const reqOpts = {
          fetchImpl: spyFetch,
          explicitExternalCorpusCapability: spoofExternalCorpusCap ? true : undefined
        }

        if (!strictLoopback && !allowedNonLoopbackInCloud) {
          let blockedError: unknown
          try {
            if (op === "sync" || op === "sync_404") {
              await mgr.sync(candidateUrl, reqOpts)
            } else if (op === "remove") {
              await mgr.removeFromEndpoint(candidateUrl, mgr.getCorpusId(), reqOpts)
            } else {
              await mgr.list(candidateUrl, reqOpts)
            }
          } catch (err) {
            blockedError = err
          }
          expect(blockedError).toBeInstanceOf(CloudEndpointBlockedError)
          expect(networkCalls).toBe(0)
          expect(workspaceContextFallbackCalls).toBe(0)
        } else if (strictLoopback) {
          if (op === "sync" || op === "sync_404") {
            const r = await mgr.sync(candidateUrl, reqOpts)
            expect(r.status).toBe(op === "sync_404" ? "fallback_workspace_context" : "synced")
          } else if (op === "remove") {
            const r = await mgr.removeFromEndpoint(candidateUrl, mgr.getCorpusId(), reqOpts)
            expect(r).toBe(true)
          } else {
            const r = await mgr.list(candidateUrl, reqOpts)
            expect(r?.ok).toBe(true)
          }
        } else {
          // Authorized self-hosted non-loopback in cloud mode (`explicitExternalCorpusCapability: true`),
          // STILL must NEVER hit forbidden cloud domains AND must NEVER fall back to /v1/workspace-context on 404!
          for (const cloudNeedle of ["openai", "anthropic", "openagents.com", "openrouter", "fireworks", "opencode.ai"]) {
            expect(candidateUrl.toLowerCase()).not.toContain(cloudNeedle)
          }
          if (op === "sync_404") {
            const r = await mgr.sync(candidateUrl, reqOpts)
            expect(r.status).toBe("unsupported")
            expect(workspaceContextFallbackCalls).toBe(0)
          }
        }
      }
    )
  )

  propTest(
    "packWorkspaceCorpusAddPayload bounds UTF-8 bytes <= maxBytes, preserves valid UTF-8 codepoints, and deduplicates identical content",
    property(
      gen.array(
        gen.record({
          name: gen.constantFrom("a.ts", "b.ts", "c.ts", "unicode.ts"),
          chunk: gen.constantFrom(
            "export const identifierAlphaBetaGamma = 1024;\n",
            "function compute rocket 🚀🔥日本語テスト() { return 'café naïve'; }\n",
            "type TensorShape = readonly [number, number, number];\n"
          ),
          repeats: gen.int({ min: 1, max: 120 })
        }),
        { minLength: 1, maxLength: 8 }
      ),
      gen.int({ min: 768, max: MAX_WORKSPACE_CORPUS_SYNC_BYTES }),
      (items, maxBytes) => {
        const mgr = new WorkspaceCorpusManager({
          sessionId: "ses_pack_pbt",
          worktreePath: os.tmpdir()
        })
        for (const item of items) {
          mgr.recordRead(item.name, item.chunk.repeat(item.repeats))
        }
        const corpusId = deriveWorkspaceCorpusId(os.tmpdir(), "ses_pack_pbt")
        expect(Buffer.byteLength(corpusId, "utf8")).toBeLessThanOrEqual(127)

        const packed = packWorkspaceCorpusAddPayload(mgr.getExcerpts(), {
          corpusId,
          maxBytes,
          maxTokens: MAX_WORKSPACE_CORPUS_SYNC_TOKENS
        })
        expect(packed).not.toBeNull()
        if (packed) {
          expect(packed.byteLength).toBeLessThanOrEqual(maxBytes)
          expect(Buffer.byteLength(packed.serializedBody, "utf8")).toBe(packed.byteLength)
          expect(packed.serializedBody.includes("\uFFFD")).toBe(false)
          expect(Object.keys(packed.payload).sort()).toEqual([
            "corpus_id",
            "documents",
            "max_tokens"
          ])
          expect(packed.payload.max_tokens).toBeLessThanOrEqual(MAX_WORKSPACE_CORPUS_SYNC_TOKENS)
          const uniqueDocs = new Set(packed.payload.documents)
          expect(uniqueDocs.size).toBe(packed.payload.documents.length)
        }
      }
    )
  )

  propTest(
    "serializeOpenAiWireTools and serializeResponsesTools agree 100% on strict schema eligibility and emit deterministic wire JSON",
    property(
      gen.record({
        kind: gen.constantFrom("function" as const, "custom" as const),
        strictOverride: gen.constantFrom(undefined, true, false),
        propCount: gen.int({ min: 0, max: 3 }),
        includeGhostRequired: gen.bool(),
        additionalProps: gen.constantFrom(undefined, false, true)
      }),
      gen.bool(),
      (shape, endpointStrictEnabled) => {
        const properties: Record<string, { type: "string" | "integer" }> = {}
        const required: Array<string> = []
        for (let i = 0; i < shape.propCount; i += 1) {
          const key = `arg_${i}`
          properties[key] = { type: i % 2 === 0 ? "string" : "integer" }
          required.push(key)
        }
        if (shape.includeGhostRequired) {
          required.push("missing_key")
        }
        const tool: ToolWireDefinition = {
          name: "sample_tool",
          description: "Generated test tool",
          kind: shape.kind,
          ...(shape.strictOverride !== undefined ? { strict: shape.strictOverride } : {}),
          parameters: {
            type: "object",
            properties,
            required,
            ...(shape.additionalProps !== undefined
              ? { additionalProperties: shape.additionalProps }
              : {})
          }
        }

        const openAi1 = serializeOpenAiWireTools([tool], { strictTools: endpointStrictEnabled })
        const openAi2 = serializeOpenAiWireTools([tool], { strictTools: endpointStrictEnabled })
        expect(JSON.stringify(openAi1)).toBe(JSON.stringify(openAi2))

        const resp1 = serializeResponsesTools([tool], { strictTools: endpointStrictEnabled })
        const resp2 = serializeResponsesTools([tool], { strictTools: endpointStrictEnabled })
        expect(JSON.stringify(resp1)).toBe(JSON.stringify(resp2))

        const expectedEligible =
          shape.kind !== "custom" &&
          shape.strictOverride !== false &&
          !shape.includeGhostRequired &&
          !(shape.propCount === 0 && shape.additionalProps === true)
        expect(isStrictEligibleToolDefinition(tool)).toBe(expectedEligible)

        const shouldHaveStrict =
          endpointStrictEnabled === true
            ? expectedEligible
            : endpointStrictEnabled === false
              ? false
              : shape.strictOverride === true && expectedEligible

        if (shape.kind === "custom") {
          expect(resp1[0]?.type).toBe("custom")
          expect("strict" in resp1[0]!).toBe(false)
        } else {
          expect(openAi1[0]?.function.strict === true).toBe(shouldHaveStrict)
          expect(resp1[0]?.type === "function" && resp1[0].strict === true).toBe(shouldHaveStrict)
        }
      }
    )
  )
})
