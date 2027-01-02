import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { compileZeratulRoundContext } from "../contextCompiler.ts"
import { createZeratulTurnHooks } from "../turnLoopHooks.ts"
import { ZeratulWorkingMemory } from "../workingMemory.ts"
import { serializeOpenAiMessages } from "../../providers/openaiChatWire.ts"
import { isLocalVisionCapableEndpoint } from "../../providers/systemPromptAndWireConfig.ts"
import { makeLocalPsionicProviderRegistry } from "../../providers/LocalPsionicProviderLayer.ts"
import { resolveCatalogNativeDriverSpec } from "../../../server/drivers/index.ts"

describe("Zeratul vision forwarding, tool-call leak stripping, and Antigravity driver routing", () => {
  const sampleImage = {
    mediaType: "image/png" as const,
    dataBase64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    label: "red_pixel.png"
  }

  it("preserves active user turn images in compileZeratulRoundContext (including hard-capped rounds)", () => {
    const memory = new ZeratulWorkingMemory("Describe the attached screenshot")
    const compiled = compileZeratulRoundContext({
      memory,
      roundIndex: 0,
      route: "FAST_LOCAL",
      maxCraftedTokens: 2048,
      appendEquivalentMessages: [
        { role: "user", content: "What color is this image?", images: [sampleImage] }
      ]
    })

    const userMsg = compiled.messages.find((m) => m.role === "user")
    expect(userMsg?.images).toHaveLength(1)
    expect(userMsg?.images?.[0]?.mediaType).toBe("image/png")
    expect(userMsg?.images?.[0]?.dataBase64).toBe(sampleImage.dataBase64)

    // Verify hard-cap branch also preserves images
    const capped = compileZeratulRoundContext({
      memory,
      roundIndex: 0,
      route: "FAST_LOCAL",
      maxCraftedTokens: 768,
      appendEquivalentMessages: [
        {
          role: "user",
          content: `Describe image ${"x".repeat(4000)}`,
          images: [sampleImage]
        }
      ]
    })
    const cappedUser = capped.messages.find((m) => m.role === "user")
    expect(cappedUser?.images).toHaveLength(1)
    expect(cappedUser?.images?.[0]?.dataBase64).toBe(sampleImage.dataBase64)
  })

  it("forwards EngineImageAttachment and ChatImageAttachment through createZeratulTurnHooks", async () => {
    const hooks = createZeratulTurnHooks({
      executionStrategy: "zeratul-crafted",
      model: "psionic/zeratul",
      sessionId: "ses_vision_hook_test",
      turnId: "turn_1",
      turnNumber: 1,
      prompt: "What is in this screenshot?"
    })

    const round = await Effect.runPromise(
      hooks.prepareRoundEffect({
        roundIndex: 0,
        availableTools: [],
        appendEquivalentMessages: [
          {
            role: "user",
            content: "What is in this screenshot?",
            images: [{ mediaType: "image/png", base64Data: sampleImage.dataBase64 }]
          }
        ]
      })
    )

    expect(round).toBeDefined()
    const chatUser = round!.chatMessages.find((m) => m.role === "user")
    const engineUser = round!.engineMessages.find((m) => m.role === "user")
    expect(chatUser?.images).toHaveLength(1)
    expect(chatUser?.images?.[0]?.dataBase64).toBe(sampleImage.dataBase64)
    expect(engineUser?.images).toHaveLength(1)
    expect(engineUser?.images?.[0]?.base64Data).toBe(sampleImage.dataBase64)
  })

  it("serializes inline image_url parts for local endpoints with supportsVision=true", () => {
    const endpoint = {
      baseUrl: "http://127.0.0.1:8093/v1/chat/completions",
      model: "psionic/zeratul",
      supportsVision: true
    }
    expect(isLocalVisionCapableEndpoint(endpoint)).toBe(true)

    const wire = serializeOpenAiMessages(
      [{ role: "user", content: "What color is this?", images: [sampleImage] }],
      false,
      endpoint
    ) as Array<{ role: string; content: unknown }>

    expect(wire).toHaveLength(1)
    expect(Array.isArray(wire[0]?.content)).toBe(true)
    const parts = wire[0]?.content as Array<Record<string, unknown>>
    expect(parts.some((p) => p["type"] === "image_url")).toBe(true)
  })

  it("strips leaked Qwen4 XML tool_call markup on explicit tools=[] wrap-up rounds", async () => {
    const ssePayload = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content:
                "Checking now.\n<tool_call>\n<function=bash>\n<parameter=command>git status</parameter>\n</function>\n</tool_call>"
            },
            finish_reason: null
          }
        ]
      })}`,
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }]
      })}`,
      "data: [DONE]",
      ""
    ].join("\n\n")

    const fakeFetch: typeof fetch = async () =>
      new Response(ssePayload, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })

    const provider = makeLocalPsionicProviderRegistry({
      strictLoopback: true,
      fetchImpl: fakeFetch
    })

    const events = await Effect.runPromise(
      Stream.runCollect(
        provider.streamRound!({
          sessionId: "ses_xml_strip",
          turnId: "turn_1",
          baseUrl: "http://127.0.0.1:8093/v1/chat/completions",
          model: "psionic/zeratul",
          messages: [{ role: "user", content: "Wrap up." }],
          tools: []
        })
      )
    )

    const doneEvent = Array.from(events).find((ev) => ev._tag === "Done")
    expect(doneEvent).toBeDefined()
    if (doneEvent && doneEvent._tag === "Done") {
      expect(doneEvent.text).not.toContain("<tool_call>")
      expect(doneEvent.text).not.toContain("<function=bash>")
      expect(doneEvent.text).toContain("Checking now.")
    }
  })

  it("maps antigravity to the native ACP agy driver spec", () => {
    const spec = resolveCatalogNativeDriverSpec("antigravity")
    expect(spec).toMatchObject({
      driverKind: "acp",
      command: "agy",
      args: ["acp"]
    })
  })
})
