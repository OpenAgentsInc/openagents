// Firm reason: 6 (Desktop IPC submit tests verifying local PDF text extraction and native multimodal attachment forwarding, #14336).
import { describe, expect, it, vi } from "vitest"

vi.mock("./updater.ts", () => ({
  applyDownloadedUpdateNow: vi.fn(),
  checkForUpdatesNow: vi.fn(),
  getUpdateSnapshot: vi.fn(() => ({ status: "idle" }))
}))

import { handleDesktopMessageWithContext, type DesktopMessageContext } from "./ipc/desktopMessageRouter.ts"

function buildSimpleValidPdf(text: string): Buffer {
  const stream = Buffer.from(`BT /F1 14 Tf 72 720 Td (${text}) Tj ET`, "latin1")
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream.toString("latin1")}\nendstream`
  ]
  const chunks: Array<string> = ["%PDF-1.4\n"]
  const offsets: Array<number> = [0]
  let pos = chunks[0]!.length
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(pos)
    const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
    chunks.push(entry)
    pos += entry.length
  }
  const xrefPos = pos
  chunks.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`)
  for (let i = 1; i <= objects.length; i += 1) {
    chunks.push(`${String(offsets[i]!).padStart(10, "0")} 00000 n \n`)
  }
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`)
  return Buffer.from(chunks.join(""), "latin1")
}

describe("Desktop IPC PDF file attachment submission", () => {
  it("extracts PDF text and attaches native application/pdf for multimodal models, while omitting binary PDF on text-only local models", async () => {
    const pdfB64 = buildSimpleValidPdf("Desktop Board Summary").toString("base64")

    const makeHarness = (selectedModel: string) => {
      let resolvePrompt: ((val: { prompt: string; opts: Record<string, unknown> }) => void) | null = null
      const promptPromise = new Promise<{ prompt: string; opts: Record<string, unknown> }>((resolve) => {
        resolvePrompt = resolve
      })
      const acks: Array<{ id: string; accepted: boolean }> = []
      const ctx = {
        ensureRuntime: () => ({
          authVerified: true,
          localOnlyMode: false,
          authManager: { isAuthenticated: true },
          prefs: { selectedModel },
          replyPreviewByConv: new Map(),
          engine: {
            sendPrompt: vi.fn((prompt: string, opts: Record<string, unknown>) => {
              resolvePrompt?.({ prompt, opts })
              return Promise.resolve()
            })
          }
        }),
        pushEventToWeb: vi.fn(),
        pushAuthStateToWeb: vi.fn(),
        pushRpcReplyToWeb: vi.fn(),
        pushSubmitAckToWeb: vi.fn((id: string, accepted: boolean) => {
          acks.push({ id, accepted })
        })
      } as unknown as DesktopMessageContext
      return { ctx, acks, promptPromise }
    }

    // 1. Multimodal model (Gemini 4 Neon): gets extracted text + native PDF attachment
    const neon = makeHarness("openagents/google/gemini-4-neon")
    handleDesktopMessageWithContext(neon.ctx, {
      id: "ack_pdf_1",
      method: "submit",
      conversationId: "conv_pdf_1",
      text: "Summarize this board.",
      fileAttachments: [
        {
          id: "doc_1",
          name: "board.pdf",
          mimeType: "application/pdf",
          sizeBytes: 512,
          category: "pdf",
          dataBase64: pdfB64,
          status: "ready"
        }
      ]
    })
    expect(neon.acks).toEqual([{ id: "ack_pdf_1", accepted: true }])
    const neonSent = await neon.promptPromise
    expect(neonSent.prompt).toContain("Desktop Board Summary")
    expect(neonSent.prompt).toContain("1 page")
    const neonAttachments = neonSent.opts["attachments"] as Array<{ mimeType: string; name: string }>
    expect(neonAttachments).toHaveLength(1)
    expect(neonAttachments[0]?.mimeType).toBe("application/pdf")
    expect(neonAttachments[0]?.name).toBe("board.pdf")

    // 2. Text-only local model (Inkling): still gets full extracted PDF text, with zero binary attachment
    const local = makeHarness("psionic/inkling-2-mini")
    handleDesktopMessageWithContext(local.ctx, {
      id: "ack_pdf_2",
      method: "submit",
      conversationId: "conv_pdf_2",
      text: "Summarize this board.",
      fileAttachments: [
        {
          id: "doc_2",
          name: "board.pdf",
          mimeType: "application/pdf",
          sizeBytes: 512,
          category: "pdf",
          dataBase64: pdfB64,
          status: "ready"
        }
      ]
    })
    expect(local.acks).toEqual([{ id: "ack_pdf_2", accepted: true }])
    const localSent = await local.promptPromise
    expect(localSent.prompt).toContain("Desktop Board Summary")
    const localAttachments = localSent.opts["attachments"] as Array<unknown>
    expect(localAttachments).toHaveLength(0)
  })
})
