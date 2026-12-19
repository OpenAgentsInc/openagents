// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 workspace exception #14902)
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO,
  coerceQwen4XmlParameterValue,
  createQwen4XmlToolCallStreamNormalizer,
  decodeQwen4XmlEntities,
  extractQwen4ToolParamTypes,
  normalizePsionicQwen4ChatCompletionPayload,
  parsePsionicQwen4XmlToolCalls,
  stripTrailingOrphanQwen4ThinkClose,
  wrapPsionicQwen4ResponseForToolCalls
} from "../src/providers/qwen4XmlToolCalls.ts"

const WORKSPACE_SCHEMA = extractQwen4ToolParamTypes([
  {
    type: "function",
    function: {
      name: "edit",
      parameters: {
        type: "object",
        properties: {
          filePath: { type: "string" },
          oldString: { type: "string" },
          newString: { type: "string" },
          replaceAll: { type: "boolean" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "read",
      parameters: {
        type: "object",
        properties: {
          filePath: { type: "string" },
          offset: { type: "integer" },
          limit: { type: "integer" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "batch_edits",
      parameters: {
        type: "object",
        properties: {
          edits: { type: "array" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "env_info",
      parameters: {
        type: "object",
        properties: {}
      }
    }
  }
])

const xmlEscapeOnce = (raw: string): string =>
  raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")

const buildSseResponseFromChunks = (chunks: ReadonlyArray<string>): Response => {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const text of chunks) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                id: "cmpl-re03",
                object: "chat.completion.chunk",
                created: 1,
                model: "qwen4-35b-a3b",
                choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
              })}\n\n`
            )
          )
        }
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: "cmpl-re03",
              object: "chat.completion.chunk",
              created: 1,
              model: "qwen4-35b-a3b",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
            })}\n\ndata: [DONE]\n\n`
          )
        )
        controller.close()
      }
    }),
    { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } }
  )
}

const collectSseFrames = async (
  response: Response
): Promise<{
  readonly visibleText: string
  readonly toolCalls: ReadonlyArray<{ readonly name: string; readonly arguments: string }>
  readonly finishReasons: ReadonlyArray<string>
}> => {
  const raw = await response.text()
  const frames = raw
    .split("\n\n")
    .map((b) => b.trim())
    .filter((b) => b.startsWith("data:") && b !== "data: [DONE]")
    .map((b) => JSON.parse(b.slice(5).trim()) as Record<string, unknown>)

  let visibleText = ""
  const toolCalls: Array<{ readonly name: string; readonly arguments: string }> = []
  const finishReasons: Array<string> = []

  for (const frame of frames) {
    const choice = (frame["choices"] as Array<Record<string, unknown>> | undefined)?.[0]
    if (!choice) continue
    const delta = choice["delta"] as Record<string, unknown> | undefined
    if (typeof delta?.["content"] === "string") {
      visibleText += delta["content"]
    }
    if (Array.isArray(delta?.["tool_calls"])) {
      for (const tc of delta["tool_calls"] as Array<Record<string, unknown>>) {
        const fn = tc["function"] as Record<string, unknown> | undefined
        if (typeof fn?.["name"] === "string" && typeof fn?.["arguments"] === "string") {
          toolCalls.push({ name: fn["name"], arguments: fn["arguments"] })
        }
      }
    }
    if (typeof choice["finish_reason"] === "string") {
      finishReasons.push(choice["finish_reason"])
    }
  }

  return { visibleText, toolCalls, finishReasons }
}

describe("RE-03 (#14902) — qwen4XmlToolCalls hardening", () => {
  it("decodes XML entities inside <parameter=...> after tag-boundary extraction without double-unescaping", () => {
    expect(
      decodeQwen4XmlEntities(
        "if (a &lt; b &amp;&amp; c &gt; d) return &quot;ok&quot; + &#39;!&#39; + &apos;?&apos;"
      )
    ).toBe(`if (a < b && c > d) return "ok" + '!' + '?'`)

    // Single-pass guarantee: literal `&lt;` in an HTML/JSX file escaped by the model as `&amp;lt;`
    // becomes `&lt;`, NEVER `<`!
    expect(decodeQwen4XmlEntities("&amp;lt;div&amp;gt; &amp;amp; &amp;#39;")).toBe(
      "&lt;div&gt; &amp; &#39;"
    )

    // Tag-boundary parsing runs BEFORE entity decoding, so `&lt;/parameter&gt;` inside oldString is safe
    const xml = [
      "<tool_call>",
      "<function=edit>",
      "<parameter=filePath>",
      "src/parser.ts",
      "</parameter>",
      "<parameter=oldString>",
      "const tag = &quot;&lt;/parameter&gt;&quot; &amp;&amp; a &lt; b &amp;lt;span&amp;gt;",
      "</parameter>",
      "<parameter=newString>",
      "const tag = &#39;&lt;/function&gt;&#39; || c &gt; d",
      "</parameter>",
      "<parameter=replaceAll>",
      "false",
      "</parameter>",
      "</function>",
      "</tool_call>"
    ].join("\n")

    const parsed = parsePsionicQwen4XmlToolCalls(xml, WORKSPACE_SCHEMA)
    expect(parsed.mutated).toBe(true)
    expect(parsed.toolCalls).toHaveLength(1)
    expect(JSON.parse(parsed.toolCalls[0]!.argumentsJson)).toEqual({
      filePath: "src/parser.ts",
      oldString: `const tag = "</parameter>" && a < b &lt;span&gt;`,
      newString: `const tag = '</function>' || c > d`,
      replaceAll: false
    })

    // Array/object JSON parameters with XML-escaped quotes & angle brackets coerce cleanly
    const arrayVal = coerceQwen4XmlParameterValue(
      "\n[{&quot;old&quot;:&quot;x &lt; y&quot;}]\n",
      "array"
    )
    expect(arrayVal).toEqual([{ old: "x < y" }])
  })

  it("recovers bare <function=NAME>...</function> calls when outer <tool_call> wrapper is omitted", async () => {
    const bareXml = [
      "Inspecting file:",
      "<function=read>",
      "<parameter=filePath>",
      "packages/agent/src/index.ts",
      "</parameter>",
      "<parameter=offset>",
      "10",
      "</parameter>",
      "</function>",
      "<function=env_info>",
      "</function>"
    ].join("\n")

    const parsed = parsePsionicQwen4XmlToolCalls(bareXml, WORKSPACE_SCHEMA)
    expect(parsed.mutated).toBe(true)
    expect(parsed.cleanedContent).toBe("Inspecting file:")
    expect(parsed.toolCalls).toHaveLength(2)
    expect(parsed.toolCalls[0]?.name).toBe("read")
    expect(JSON.parse(parsed.toolCalls[0]!.argumentsJson)).toEqual({
      filePath: "packages/agent/src/index.ts",
      offset: 10
    })
    expect(parsed.toolCalls[1]?.name).toBe("env_info")
    expect(JSON.parse(parsed.toolCalls[1]!.argumentsJson)).toEqual({})

    // Rejects duplicate parameter keys inside a bare `<function=...>` call
    const dupParam =
      "<function=read><parameter=filePath>a.ts</parameter><parameter=filePath>b.ts</parameter></function>"
    expect(parsePsionicQwen4XmlToolCalls(dupParam, WORKSPACE_SCHEMA).toolCalls).toHaveLength(0)

    // Streaming SSE recovery across `<func` / `<param` split boundaries
    const sseResp = wrapPsionicQwen4ResponseForToolCalls(
      buildSseResponseFromChunks([
        "Reading:\n<func",
        "tion=read>\n<param",
        "eter=filePath>\nsrc/main.ts\n</para",
        "meter>\n</func",
        "tion>\n</th",
        "ink>\n"
      ]),
      { toolParamTypes: WORKSPACE_SCHEMA }
    )
    const collected = await collectSseFrames(sseResp)
    expect(collected.visibleText.trim()).toBe("Reading:")
    expect(collected.visibleText).not.toContain("<function")
    expect(collected.visibleText).not.toContain("</think>")
    expect(collected.toolCalls).toEqual([
      { name: "read", arguments: JSON.stringify({ filePath: "src/main.ts" }) }
    ])
    expect(collected.finishReasons).toContain("tool_calls")
  })

  it("ignores <tool_call> and <function=...> inside backtick/tilde fences, inline code, HTML comments, and <example> blocks", async () => {
    const docSamples = [
      [
        "```xml",
        "<tool_call>",
        "<function=read><parameter=filePath>secret.txt</parameter></function>",
        "</tool_call>",
        "```"
      ].join("\n"),
      [
        "~~~",
        "<function=read><parameter=filePath>secret.txt</parameter></function>",
        "~~~"
      ].join("\n"),
      "Inline `<tool_call><function=read><parameter=filePath>a.ts</parameter></function></tool_call>` syntax.",
      "Double ``<function=read><parameter=filePath>b.ts</parameter></function>`` inline.",
      "<!-- <tool_call><function=read><parameter=filePath>c.ts</parameter></function></tool_call> -->",
      "<example>\n<tool_call>\n<function=read><parameter=filePath>d.ts</parameter></function>\n</tool_call>\n</example>"
    ]

    for (const sample of docSamples) {
      const res = parsePsionicQwen4XmlToolCalls(sample, WORKSPACE_SCHEMA)
      expect(res.toolCalls, `should ignore sample: ${sample}`).toEqual([])
      expect(res.mutated).toBe(false)
      expect(res.cleanedContent).toBe(sample)

      // Also verify 3-char chunked streaming immunity
      const chunks: Array<string> = []
      for (let i = 0; i < sample.length; i += 3) {
        chunks.push(sample.slice(i, i + 3))
      }
      const sseOut = await collectSseFrames(
        wrapPsionicQwen4ResponseForToolCalls(buildSseResponseFromChunks(chunks), {
          toolParamTypes: WORKSPACE_SCHEMA
        })
      )
      expect(sseOut.toolCalls, `stream should ignore sample: ${sample}`).toEqual([])
      expect(sseOut.visibleText).toBe(sample)
    }

    // Unclosed code fence inside `<parameter=oldString>` of a REAL tool call does not corrupt parsing
    const editFenceCall = [
      "<tool_call>",
      "<function=edit>",
      "<parameter=filePath>",
      "README.md",
      "</parameter>",
      "<parameter=oldString>",
      "```js",
      "</parameter>",
      "<parameter=newString>",
      "```ts",
      "</parameter>",
      "</function>",
      "</tool_call>"
    ].join("\n")
    const parsedEditFence = parsePsionicQwen4XmlToolCalls(editFenceCall, WORKSPACE_SCHEMA)
    expect(parsedEditFence.toolCalls).toHaveLength(1)
    expect(JSON.parse(parsedEditFence.toolCalls[0]!.argumentsJson)).toEqual({
      filePath: "README.md",
      oldString: "```js",
      newString: "```ts"
    })
  })

  it("enforces the >80% visible prose-dominance veto while exempting <think> reasoning", async () => {
    expect(QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO).toBe(0.8)

    const snippet = "<function=read><parameter=filePath>a.ts</parameter></function>"
    const longProse = `${"This paragraph explains Qwen XML tool call syntax in detail. ".repeat(10)}\n${snippet}`
    const vetoed = parsePsionicQwen4XmlToolCalls(longProse, WORKSPACE_SCHEMA)
    expect(vetoed.toolCalls).toEqual([])
    expect(vetoed.mutated).toBe(false)
    expect(vetoed.cleanedContent).toBe(longProse)

    // Streaming also vetoes when accumulated visible prose > 80%
    const proseChunks = [
      "This paragraph explains Qwen XML tool call syntax in detail. ".repeat(5),
      "This paragraph explains Qwen XML tool call syntax in detail. ".repeat(5),
      `\n${snippet}`
    ]
    const streamVetoed = await collectSseFrames(
      wrapPsionicQwen4ResponseForToolCalls(buildSseResponseFromChunks(proseChunks), {
        toolParamTypes: WORKSPACE_SCHEMA
      })
    )
    expect(streamVetoed.toolCalls).toEqual([])
    expect(streamVetoed.visibleText).toBe(longProse)

    // Long `<think>...</think>` reasoning does NOT count as visible prose
    const deepThinkWithTool = `<think>${"Reasoning step. ".repeat(300)}</think>Reading a.ts.\n${snippet}`
    const allowed = parsePsionicQwen4XmlToolCalls(deepThinkWithTool, WORKSPACE_SCHEMA)
    expect(allowed.mutated).toBe(true)
    expect(allowed.toolCalls).toHaveLength(1)
    expect(allowed.toolCalls[0]?.name).toBe("read")
  })

  it("strips trailing orphan \\n</think> tags outside code fences while preserving fenced/paired tags", async () => {
    expect(stripTrailingOrphanQwen4ThinkClose("Fixed the bug.\n</think>\n")).toBe("Fixed the bug.")
    expect(stripTrailingOrphanQwen4ThinkClose("Fixed the bug.\r\n  </thinking>  \r\n")).toBe(
      "Fixed the bug."
    )
    expect(stripTrailingOrphanQwen4ThinkClose("</think>\n")).toBe("")

    // Preserves `</think>` inside closed/unclosed fences, inline code, 4-space indented code, and paired `<think>`
    const fencedClosed = "Example:\n```html\n</think>\n```"
    expect(stripTrailingOrphanQwen4ThinkClose(fencedClosed)).toBe(fencedClosed)

    const fencedUnclosed = "Example:\n```html\n</think>\n"
    expect(stripTrailingOrphanQwen4ThinkClose(fencedUnclosed)).toBe(fencedUnclosed)

    const indentedCode = "Example:\n\n    </think>\n"
    expect(stripTrailingOrphanQwen4ThinkClose(indentedCode)).toBe(indentedCode)

    const pairedThink = "<think>internal plan</think>"
    expect(stripTrailingOrphanQwen4ThinkClose(pairedThink)).toBe(pairedThink)

    // Non-streaming payload normalization strips orphan `\n</think>` without falsely setting finish_reason="tool_calls"
    const jsonNorm = normalizePsionicQwen4ChatCompletionPayload({
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: "All tests pass.\n</think>\n" }
        }
      ]
    })
    expect(jsonNorm.mutated).toBe(true)
    const choice0 = (jsonNorm.payload["choices"] as Array<Record<string, unknown>>)[0]!
    expect(choice0["finish_reason"]).toBe("stop")
    expect((choice0["message"] as Record<string, unknown>)["content"]).toBe("All tests pass.")
    expect((choice0["message"] as Record<string, unknown>)["tool_calls"]).toBeUndefined()

    // Chunk-split SSE orphan `\n</think>` stripped cleanly
    const sseOrphan = await collectSseFrames(
      wrapPsionicQwen4ResponseForToolCalls(
        buildSseResponseFromChunks(["Answer ready.", "\n</th", "ink>\n"])
      )
    )
    expect(sseOrphan.visibleText).toBe("Answer ready.")
    expect(sseOrphan.toolCalls).toEqual([])
    expect(sseOrphan.finishReasons).toEqual(["stop"])
  })

  propTest(
    "PBT: arbitrary chunk-split streaming matches non-streaming XML extraction with zero partial tag leaks",
    property(
      gen.constantFrom("", "Checking now.", "Reading target:"),
      gen.bool(),
      gen
        .array(
          gen.constantFrom(
            "a",
            "b",
            "<",
            ">",
            "&",
            '"',
            "'",
            "&lt;",
            "&amp;",
            "\n",
            "const x = 1;"
          ),
          { minLength: 1, maxLength: 30 }
        )
        .map((xs) => xs.join("")),
      gen.bool(),
      gen.int({ min: 1, max: 13 }),
      (preamble, useBareFunction, rawCodeVal, appendOrphanThink, stepSize) => {
        const escapedVal = xmlEscapeOnce(rawCodeVal)
        const xmlCall = useBareFunction
          ? `<function=edit>\n<parameter=filePath>\nsrc/a.ts\n</parameter>\n<parameter=oldString>\n${escapedVal}\n</parameter>\n<parameter=newString>\nok\n</parameter>\n</function>`
          : `<tool_call>\n<function=edit>\n<parameter=filePath>\nsrc/a.ts\n</parameter>\n<parameter=oldString>\n${escapedVal}\n</parameter>\n<parameter=newString>\nok\n</parameter>\n</function>\n</tool_call>`
        const full = `${preamble ? `${preamble}\n` : ""}${xmlCall}${appendOrphanThink ? "\n</think>\n" : ""}`

        const batch = parsePsionicQwen4XmlToolCalls(full, WORKSPACE_SCHEMA)
        expect(batch.toolCalls).toHaveLength(1)
        expect(JSON.parse(batch.toolCalls[0]!.argumentsJson)).toEqual({
          filePath: "src/a.ts",
          oldString: rawCodeVal,
          newString: "ok"
        })

        const norm = createQwen4XmlToolCallStreamNormalizer(WORKSPACE_SCHEMA)
        let streamedText = ""
        const streamedCalls: Array<{ readonly name: string; readonly argumentsJson: string }> = []
        for (let i = 0; i < full.length; i += stepSize) {
          const piece = full.slice(i, i + stepSize)
          const drained = norm.push(piece, false)
          expect(drained.safeText).not.toContain("<tool_call")
          expect(drained.safeText).not.toContain("<function=")
          expect(drained.safeText).not.toContain("<parameter=")
          expect(drained.safeText).not.toContain("</think>")
          streamedText += drained.safeText
          streamedCalls.push(...drained.extractedCalls)
        }
        const tail = norm.flush()
        streamedText += tail.safeText
        streamedCalls.push(...tail.extractedCalls)

        expect(streamedText).not.toContain("</think>")
        expect(streamedText.replace(/\s+$/, "")).toBe(batch.cleanedContent)
        expect(streamedCalls).toEqual(batch.toolCalls)
      }
    )
  )

  propTest(
    "PBT: tool-call XML wrapped inside Markdown fences, HTML comments, or <example> never extracts",
    property(
      gen.constantFrom("fence-backtick", "fence-tilde", "inline", "comment", "example"),
      gen.bool(),
      gen.constantFrom("src/index.ts", "README.md", "packages/agent/package.json"),
      (wrapperKind, bare, filePath) => {
        const inner = bare
          ? `<function=read><parameter=filePath>${filePath}</parameter></function>`
          : `<tool_call><function=read><parameter=filePath>${filePath}</parameter></function></tool_call>`
        const wrapped =
          wrapperKind === "fence-backtick"
            ? `\`\`\`xml\n${inner}\n\`\`\``
            : wrapperKind === "fence-tilde"
              ? `~~~\n${inner}\n~~~`
              : wrapperKind === "inline"
                ? `See \`${inner}\` in docs.`
                : wrapperKind === "comment"
                  ? `<!-- ${inner} -->`
                  : `<example>\n${inner}\n</example>`

        const res = parsePsionicQwen4XmlToolCalls(wrapped, WORKSPACE_SCHEMA)
        expect(res.toolCalls).toEqual([])
        expect(res.mutated).toBe(false)
      }
    )
  )
})
