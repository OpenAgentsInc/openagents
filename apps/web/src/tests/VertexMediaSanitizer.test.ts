import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import {
  isUpstreamMalformedMediaError,
  sanitizeMultimodalMessages,
  validateDataUrlMedia
} from "@openagentsinc/shared/vertex-media.ts"
import { applyVertexThinkingConfig } from "@openagentsinc/shared/vertex-thoughts.ts"
import { Auth } from "../server/Auth.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"

// Minimal structurally valid 1x1 PNG (67 bytes)
const VALID_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

// Minimal structurally valid JPEG container: SOI + SOF0 (1x1) + SOS + payload + EOI
const buildValidJpegBytes = (): Uint8Array =>
  new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, // SOF0 1x1
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
    0x7f, 0x00, // entropy bytes
    0xff, 0xd9 // EOI
  ])

const VALID_JPEG_B64 = Buffer.from(buildValidJpegBytes()).toString("base64")
// Exact reproducer of c497dd2e: truncated JPEG missing FF D9 EOI marker
const TRUNCATED_JPEG_B64 = Buffer.from(buildValidJpegBytes().slice(0, -4)).toString("base64")
// Truncated PNG missing IEND chunk
const TRUNCATED_PNG_B64 = Buffer.from(
  Buffer.from(VALID_PNG_B64, "base64").subarray(0, 42)
).toString("base64")
// HTML error text mislabeled as JPEG
const FAKE_HTML_B64 = Buffer.from("<html><body>502 Bad Gateway</body></html>").toString("base64")

const VERTEX_400_MALFORMED = JSON.stringify([
  {
    error: {
      code: 400,
      message: "The provided file is malformed or corrupted and could not be decoded.",
      status: "INVALID_ARGUMENT"
    }
  }
])

describe("Vertex multimodal media pre-flight sanitizer and HTTP 400 self-healing", () => {
  it("accepts structurally valid PNG, JPEG, WebP, GIF, and PDF data URLs", () => {
    expect(validateDataUrlMedia(`data:image/png;base64,${VALID_PNG_B64}`).ok).toBe(true)
    expect(validateDataUrlMedia(`data:image/jpeg;base64,${VALID_JPEG_B64}`).ok).toBe(true)

    const validGif = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
      0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, // 1x1
      0x3b // trailer
    ])
    expect(
      validateDataUrlMedia(`data:image/gif;base64,${Buffer.from(validGif).toString("base64")}`).ok
    ).toBe(true)

    const validPdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n").toString("base64")
    expect(validateDataUrlMedia(`data:application/pdf;base64,${validPdf}`).ok).toBe(true)
  })

  it("auto-repairs mismatched MIME labels when real bytes are a valid image", () => {
    const res = validateDataUrlMedia(`data:image/jpeg;base64,${VALID_PNG_B64}`)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.repaired).toBe(true)
      expect(res.url.startsWith("data:image/png;base64,")).toBe(true)
    }
  })

  it("catches truncated JPEGs, truncated PNGs, fake HTML images, and invalid base64 pre-flight", () => {
    const truncJpg = validateDataUrlMedia(`data:image/jpeg;base64,${TRUNCATED_JPEG_B64}`)
    expect(truncJpg.ok).toBe(false)
    if (!truncJpg.ok) {
      expect(truncJpg.reason).toContain("EOI")
    }

    const truncPng = validateDataUrlMedia(`data:image/png;base64,${TRUNCATED_PNG_B64}`)
    expect(truncPng.ok).toBe(false)

    const fakeHtml = validateDataUrlMedia(`data:image/jpeg;base64,${FAKE_HTML_B64}`)
    expect(fakeHtml.ok).toBe(false)

    const badB64 = validateDataUrlMedia("data:image/png;base64,%%%not-base64%%%")
    expect(badB64.ok).toBe(false)
  })

  it("replaces broken attachments with diagnostic text while preserving valid ones inside applyVertexThinkingConfig", () => {
    const body: Record<string, unknown> = {
      model: "google/gemini-4-neon",
      reasoning_effort: "medium",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect both thumbnails" },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${TRUNCATED_JPEG_B64}` } },
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${VALID_PNG_B64}` } }
          ]
        }
      ]
    }
    applyVertexThinkingConfig(body, body)

    const msgs = body["messages"] as Array<{ content: Array<Record<string, unknown>> }>
    const parts = msgs[0]!.content
    expect(parts[0]).toEqual({ type: "text", text: "Inspect both thumbnails" })
    expect(parts[1]!["type"]).toBe("text")
    expect(String(parts[1]!["text"])).toContain("Attachment omitted")
    expect(parts[2]!["type"]).toBe("image_url")
    expect(
      ((parts[2]!["image_url"] as Record<string, unknown>)["url"] as string).startsWith(
        "data:image/png;base64,"
      )
    ).toBe(true)
  })

  it("detects Vertex AI HTTP 400 malformed/corrupted media errors accurately", () => {
    expect(isUpstreamMalformedMediaError(400, VERTEX_400_MALFORMED)).toBe(true)
    expect(isUpstreamMalformedMediaError(400, "Unable to process input image")).toBe(true)
    expect(isUpstreamMalformedMediaError(400, "Unknown field reasoning_effort")).toBe(false)
    expect(isUpstreamMalformedMediaError(500, VERTEX_400_MALFORMED)).toBe(false)
  })

  it("self-heals inside /api/v1/inference when Vertex AI returns HTTP 400 malformed file despite valid container", async () => {
    const receivedBodies: Array<Record<string, unknown>> = []
    let callCount = 0
    const mockFetch: typeof fetch = async (_input, init) => {
      callCount++
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      receivedBodies.push(parsed)
      if (callCount === 1) {
        return new Response(VERTEX_400_MALFORMED, {
          status: 400,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl_recovered",
          choices: [{ index: 0, message: { role: "assistant", content: "Recovered cleanly!" }, finish_reason: "stop" }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const authLayer = Layer.succeed(Auth, {
      resolveHeaders: () =>
        Effect.succeed({
          accountId: "acct_test",
          authMethod: "dev_local",
          label: "Test",
          email: "test@openagents.com",
          isAdmin: false
        })
    } as never)

    const router = makeInferenceRoutes({
      env: {
        OA_INFERENCE_URL:
          "https://aiplatform.us.rep.googleapis.com/v1/projects/test/locations/us/endpoints/openapi/chat/completions",
        OA_INFERENCE_TOKEN: "test-token"
      },
      fetchImpl: mockFetch
    })

    const { dispose, handler } = HttpRouter.toWebHandler(
      Layer.provide(router, authLayer),
      { disableLogger: true }
    )
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gemini-4-neon",
            stream: false,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Check this image" },
                  { type: "image_url", image_url: { url: `data:image/png;base64,${VALID_PNG_B64}` } }
                ]
              }
            ]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(callCount).toBe(2)
      const json = (await res.json()) as { choices: Array<{ message: { content: string } }> }
      expect(json.choices[0]!.message.content).toBe("Recovered cleanly!")

      // Retry request #2 must have stripped the inline media into a diagnostic text placeholder.
      const retryMsgs = receivedBodies[1]!["messages"] as Array<{
        content: Array<Record<string, unknown>>
      }>
      expect(retryMsgs[0]!.content[1]!["type"]).toBe("text")
      expect(String(retryMsgs[0]!.content[1]!["text"])).toContain("Attachment omitted")
    } finally {
      await dispose()
    }
  })

  it("stripAllInlineMedia removes every inline media format cleanly on fallback", () => {
    const res = sanitizeMultimodalMessages(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "hi" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${VALID_PNG_B64}` } },
            { type: "file", file: { file_data: `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n%%EOF").toString("base64")}` } }
          ]
        }
      ],
      { stripAllInlineMedia: true }
    )
    expect(res.mutated).toBe(true)
    expect(res.omittedCount).toBe(2)
  })

  it("normalizes OpenAI file PDF parts to Vertex-compatible image_url parts inside applyVertexThinkingConfig while preserving file parts by default", () => {
    const pdfB64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64")
    const dataUrl = `data:application/pdf;base64,${pdfB64}`
    const nonVertex = sanitizeMultimodalMessages([
      {
        role: "user",
        content: [{ type: "file", file: { filename: "board.pdf", file_data: dataUrl } }]
      }
    ])
    expect(nonVertex.mutated).toBe(false)
    expect(
      ((nonVertex.messages[0] as { content: Array<Record<string, unknown>> }).content[0]!)["type"]
    ).toBe("file")

    const vertexBody: Record<string, unknown> = {
      model: "google/gemini-4-neon",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Summarize this PDF" },
            { type: "file", file: { filename: "board.pdf", file_data: dataUrl } }
          ]
        }
      ]
    }
    applyVertexThinkingConfig(vertexBody)
    const normalizedParts = (
      vertexBody["messages"] as Array<{ content: Array<Record<string, unknown>> }>
    )[0]!.content
    expect(normalizedParts[1]!["type"]).toBe("image_url")
    expect((normalizedParts[1]!["image_url"] as { url: string }).url).toBe(dataUrl)
  })
})
