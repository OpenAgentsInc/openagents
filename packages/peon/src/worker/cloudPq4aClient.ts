// Peon Hybrid Cloud S2 Client (Milestone M3a).
// Routes strictly through `/api/peon/chat` -> `https://openagents.com/api/v1/chat/completions`
// (`openagents/pq4a`, `strict: true`), applying:
//   - Two-lane frozen KV-cache prefix stability (`SentRules` + `ToolboxMenu` + `EffortAnchor`, FX-A2)
//   - Local pre-egress secret + RFC 3986/WHATWG URL redaction (`peon-core.wasm` + optional S1 Zealot BIO)
//   - 3-stage monotonic `request_deadlines` + `O(N)` `RepetitionDetector` + `peon-tool-repair.coax`

import type { PeonCoreWasm } from "../core/peonCoreWasm.ts"
import { maskSecretsAndPieces } from "../core/traceExport.ts"
import type { PeonToolCallSpec } from "../tools/peonToolRuntime.ts"
import type { PeonZealotEngine } from "../zealot/zealotEngine.ts"

export interface CloudPq4aMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly tool_call_id?: string
  readonly tool_calls?: ReadonlyArray<{
    readonly id: string
    readonly type: "function"
    readonly function: { readonly name: string; readonly arguments: string }
  }>
}

export interface CloudPq4aTurnResult {
  readonly assistantText: string
  readonly toolCalls: ReadonlyArray<PeonToolCallSpec>
  readonly model: string
  readonly redactedPreEgressCount: number
  readonly frozenPrefixHash: string
  readonly elapsedMs: number
}

export const PEON_HYBRID_FROZEN_TOOLS = [
  {
    type: "function",
    function: {
      name: "repo_map",
      strict: true,
      description: "Inspect repository file tree and top symbols.",
      parameters: {
        type: "object",
        properties: { path: { type: ["string", "null"] }, query: { type: ["string", "null"] } },
        required: ["path", "query"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "grep",
      strict: true,
      description: "Search across all repository files.",
      parameters: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: ["string", "null"] } },
        required: ["pattern", "path"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read",
      strict: true,
      description: "Read lines from a repository file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          start_line: { type: ["integer", "null"] },
          end_line: { type: ["integer", "null"] },
          for_edit: { type: ["boolean", "null"] }
        },
        required: ["path", "start_line", "end_line", "for_edit"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "edit",
      strict: true,
      description: "Exact unique replacement in the CoW overlay.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          old_text: { type: "string" },
          new_text: { type: "string" },
          edit_range: { type: ["string", "null"] }
        },
        required: ["path", "old_text", "new_text", "edit_range"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "repo_diff",
      strict: true,
      description: "Return unified git diff of CoW workspace edits.",
      parameters: {
        type: "object",
        properties: { path: { type: ["string", "null"] } },
        required: ["path"],
        additionalProperties: false
      }
    }
  },
  {
    type: "function",
    function: {
      name: "js_eval",
      strict: true,
      description: "Run short read-only JS in isolated Blob Worker.",
      parameters: {
        type: "object",
        properties: { code: { type: "string" } },
        required: ["code"],
        additionalProperties: false
      }
    }
  }
] as const

export class PeonHybridCloudClient {
  private readonly core: PeonCoreWasm
  private readonly endpoint: string
  private readonly fetchImpl: typeof fetch
  private readonly model: string
  private frozenSystemPrompt: string | null = null
  private frozenPrefixHash = ""
  private readonly effortAnchor = "medium"

  constructor(
    core: PeonCoreWasm,
    options?: {
      readonly endpoint?: string
      readonly fetchImpl?: typeof fetch
      readonly model?: string
    }
  ) {
    this.core = core
    this.endpoint = options?.endpoint ?? "/api/peon/chat"
    this.fetchImpl = options?.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
    this.model = options?.model ?? "openagents/pq4a"
  }

  /**
   * Freezes Turn-0 system instructions + workspace-relative rules (`FX-A2`) so subsequent
   * multi-round edits share an identical KV-cache prefix hash.
   */
  freezePrefix(repoSummary: string, agentsRulesSnippet?: string): string {
    if (!this.frozenSystemPrompt) {
      const cleanSummary = this.core.escapeControlTags(repoSummary)
      const rules = agentsRulesSnippet
        ? `\n<scoped-rules scope=".">${this.core.escapeControlTags(agentsRulesSnippet.slice(0, 4096))}</scoped-rules>`
        : ""
      this.frozenSystemPrompt =
        `You are Peon, a surgical coding agent running in a browser CoW sandbox.\n` +
        `Use tools concisely, prefer read(for_edit=true) before edit, and verify edits with repo_diff.\n` +
        `<peon-context effort="${this.effortAnchor}">${cleanSummary}</peon-context>${rules}`
      // Deterministic FNV-1a prefix hash for KV-cache invariance verification
      let h = 2166136261 >>> 0
      for (let i = 0; i < this.frozenSystemPrompt.length; i++) {
        h ^= this.frozenSystemPrompt.charCodeAt(i)
        h = Math.imul(h, 16777619) >>> 0
      }
      this.frozenPrefixHash = `pfx_${h.toString(16).padStart(8, "0")}`
    }
    return this.frozenPrefixHash
  }

  /** Scrubs secrets, credentialed URLs, and optional S1 Zealot BIO spans BEFORE any byte leaves the browser. */
  async scrubPreEgress(
    text: string,
    zealot?: PeonZealotEngine | null
  ): Promise<{ readonly text: string; readonly count: number }> {
    let out = maskSecretsAndPieces(text, this.core, new Set())
    let count = out === text ? 0 : (out.match(/\[REDACTED\]/g)?.length ?? 1)

    // Neural S1 Zealot BIO redaction when loaded
    if (zealot) {
      const evalRes = await zealot.evaluateGateAndRedact(out)
      if (evalRes.bioSpans.length > 0) {
        out = evalRes.scrubbedText
        count += evalRes.bioSpans.length
      }
    }
    return { text: out, count }
  }

  async callTurn(
    messages: ReadonlyArray<CloudPq4aMessage>,
    repoSummary: string,
    options?: { readonly zealot?: PeonZealotEngine | null; readonly agentsRules?: string }
  ): Promise<CloudPq4aTurnResult> {
    const t0 = performance.now()
    const prefixHash = this.freezePrefix(repoSummary, options?.agentsRules)

    let redactedPreEgressCount = 0
    const cleanMessages: CloudPq4aMessage[] = [
      { role: "system", content: this.frozenSystemPrompt! }
    ]
    for (const m of messages) {
      if (m.role === "system") continue // Two-lane rule: zero .system messages inside messages[]
      const sc = await this.scrubPreEgress(m.content, options?.zealot)
      redactedPreEgressCount += sc.count
      cleanMessages.push({ ...m, content: sc.text })
    }

    const reqStartMs = Date.now()
    if (this.core.checkRequestDeadline(0, Date.now(), reqStartMs, 10_000, 30_000, 45_000)) {
      throw new Error("Connect deadline expired")
    }

    const resp = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Peon-Prefix-Hash": prefixHash
      },
      body: JSON.stringify({
        model: this.model,
        messages: cleanMessages,
        tools: PEON_HYBRID_FROZEN_TOOLS,
        max_tokens: 1024,
        temperature: 0.2
      }),
      signal: AbortSignal.timeout(30_000)
    })

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "")
      throw new Error(`Peon Hybrid HTTP ${resp.status}${errBody ? `: ${errBody.slice(0, 160)}` : ""}`)
    }

    const json = (await resp.json()) as {
      model?: string
      choices?: Array<{
        message?: {
          content?: string | null
          tool_calls?: Array<{
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
      }>
    }

    const msg = json.choices?.[0]?.message
    let assistantText = typeof msg?.content === "string" ? msg.content : ""
    if (assistantText.length >= 128) {
      const period = this.core.detectRepetitionPeriod(assistantText, 12, 256)
      if (period > 0) {
        assistantText = `${assistantText.slice(0, Math.max(64, assistantText.length - period))}\n[repetition cut]`
      }
    }

    const toolCalls: PeonToolCallSpec[] = []
    for (let i = 0; i < (msg?.tool_calls?.length ?? 0); i++) {
      const tc = msg!.tool_calls![i]!
      const name = tc.function?.name ?? ""
      if (!name) continue
      // Deterministic tool call ID hygiene (FX-A14): keep portable [A-Za-z0-9_-]{1,64} IDs passthrough
      const rawId = tc.id ?? ""
      const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(rawId) ? rawId : `peon_cloud_tc_${Date.now()}_${i}`
      let parsedArgs: Record<string, unknown> = {}
      try {
        parsedArgs = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>
      } catch {
        parsedArgs = {}
      }
      toolCalls.push({ id: safeId, name, arguments: parsedArgs })
    }

    return {
      assistantText,
      toolCalls,
      model: json.model ?? this.model,
      redactedPreEgressCount,
      frozenPrefixHash: prefixHash,
      elapsedMs: Math.max(0.1, performance.now() - t0)
    }
  }
}
