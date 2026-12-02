import { describe, expect, it } from "vitest"
import { foldCloudEventsToSnapshot } from "@openagentsinc/shared/cloud-wire.ts"
import {
  ATTACHMENTS_TOOL_NAME,
  decodeAttachmentsToolArgs,
  encodeAnswerLine,
  encodeAttachmentsToolArgs,
  encodePinnedLine,
  encodeSteerLine,
  encodeStopLine,
  encodeTaskLine,
  formatPinnedMemoryContext,
  formatPinnedProjectContext,
  MAX_PINNED_CONTEXT_BYTES,
  parseWorkerLine,
  sanitizeImageAttachments
} from "@openagentsinc/shared/wire.ts"

describe("mcworker-wire codecs", () => {
  it("encodes owner -> worker lines with exact mcworker-wire field names", () => {
    const taskLine = encodeTaskLine({
      task: "hello",
      session: "demo",
      cwd: "/tmp/work",
      gated: true,
      model: "google/gemini-4-neon",
      effort: "low"
    })
    expect(taskLine.endsWith("\n")).toBe(true)
    expect(JSON.parse(taskLine)).toEqual({
      task: "hello",
      session: "demo",
      cwd: "/tmp/work",
      gated: true,
      model: "google/gemini-4-neon",
      effort: "low"
    })

    expect(JSON.parse(encodeAnswerLine({ answer: true, ticket: 7, why: "ok" }))).toEqual({
      answer: true,
      ticket: 7,
      why: "ok"
    })

    expect(JSON.parse(encodeSteerLine({ id: "s1", steer: "focus", turn: 2 }))).toEqual({
      steer: "focus",
      id: "s1",
      turn: 2
    })

    expect(encodeStopLine()).toBe("{\"stop\":true}\n")

    const pinnedLine = encodePinnedLine("## Project Goal\nShip zero-loss scheduling.\n")
    expect(pinnedLine.endsWith("\n")).toBe(true)
    expect(JSON.parse(pinnedLine)).toEqual({
      pinned: "## Project Goal\nShip zero-loss scheduling.\n"
    })
  })

  it("formats non-evictable pinned project context with Goal & Memory prioritized inside 24 KiB budget (#10)", () => {
    const pinned = formatPinnedProjectContext({
      projectName: "Reliability",
      goal: "Zero dropped routines",
      memoryDoc: "- Staging port is 3220\n- Never skip verification",
      instructions: "A".repeat(MAX_PINNED_CONTEXT_BYTES + 4096),
      libraryItems: [{ folder: "Specs", title: "Audit", summary: "Summary" }]
    })
    expect(Buffer.byteLength(pinned, "utf8")).toBeLessThanOrEqual(MAX_PINNED_CONTEXT_BYTES)
    expect(pinned).toContain("## Project Goal\nZero dropped routines")
    expect(pinned).toContain("## Project Memory (MEMORY.md)\n- Staging port is 3220")
    expect(pinned).toContain("[pinned context truncated")

    expect(formatPinnedProjectContext({ projectName: "Empty" })).toBe("")
  })

  it("formats non-evictable verified memory facts, explicit conflicts, and proxy notes within budget (#14172)", () => {
    const standalone = formatPinnedMemoryContext({
      facts: [
        { scope: "user", key: "preferred_editor", version: 2, text: "neovim" },
        // Redacted / non-current / conflicted facts must never leak into active section
        { scope: "user", key: "redacted_key", version: 1, text: "   " },
        { scope: "user", key: "forgotten_key", version: 1, text: "secret", state: "forgotten" },
        { scope: "user", key: "staging_port", version: 1, text: "3220" }
      ],
      conflicts: [
        {
          scope: "user",
          key: "staging_port",
          versions: [
            { version: 1, text: "3220" },
            { version: 2, text: "9999" }
          ]
        }
      ],
      memoryProxyAvailable: true
    })
    expect(standalone).toContain("# Active Verified Memory Facts")
    expect(standalone).toContain("- [user] preferred_editor (v2): neovim")
    expect(standalone).not.toContain("redacted_key")
    expect(standalone).not.toContain("forgotten_key")
    const activeSection = standalone.split("# Memory Conflicts Requiring Resolution")[0] ?? ""
    expect(activeSection).not.toContain("staging_port")
    expect(standalone).toContain("# Memory Conflicts Requiring Resolution")
    expect(standalone).toContain("- [user] staging_port:")
    expect(standalone).toContain("- v1: 3220")
    expect(standalone).toContain("- v2: 9999")
    expect(standalone).toContain("$OA_SANDBOX_MEMORY_URL/facts")
    expect(standalone).toContain("$OA_SANDBOX_MEMORY_SECRET")

    // Empty memory without cloud proxy returns ""
    expect(formatPinnedMemoryContext({ facts: [], conflicts: [], memoryProxyAvailable: false })).toBe("")

    // Project pinned context prioritizes Verified Memory ahead of huge instructions within 24 KiB
    const projPinned = formatPinnedProjectContext({
      projectName: "MemorySync",
      goal: "Durable recall across compactions",
      memory: {
        facts: [
          { scope: "user", key: "timezone", version: 1, text: "America/Chicago" },
          { scope: "project", key: "staging_port", version: 1, text: "3220" }
        ],
        memoryProxyAvailable: true
      },
      instructions: "B".repeat(MAX_PINNED_CONTEXT_BYTES + 4096)
    })
    expect(Buffer.byteLength(projPinned, "utf8")).toBeLessThanOrEqual(MAX_PINNED_CONTEXT_BYTES)
    expect(projPinned).toContain("## Project Goal\nDurable recall across compactions")
    expect(projPinned).toContain("# Active Verified Memory Facts")
    expect(projPinned).toContain("- [user] timezone (v1): America/Chicago")
    expect(projPinned).toContain("- [project] staging_port (v1): 3220")
    expect(projPinned).toContain("$OA_SANDBOX_MEMORY_URL/facts")
  })

  it("parses worker -> owner frames and skips unknown kinds forward-compatibly", () => {
    expect(parseWorkerLine("{\"kind\":\"ready\"}")).toEqual({ kind: "ready" })
    expect(parseWorkerLine("{\"kind\":\"reply\",\"text\":\"hi\"}")).toEqual({
      kind: "reply",
      text: "hi"
    })
    expect(
      parseWorkerLine("{\"kind\":\"ask\",\"command\":\"ls -la\",\"ticket\":3}")
    ).toEqual({ kind: "ask", command: "ls -la", ticket: 3 })
    expect(
      parseWorkerLine(
        "{\"kind\":\"permit\",\"ticket\":4,\"question\":false,\"title\":\"Run bash\",\"command\":\"git status\",\"options\":[\"Allow\",\"Deny\"]}"
      )
    ).toEqual({
      kind: "permit",
      ticket: 4,
      question: false,
      title: "Run bash",
      command: "git status",
      options: ["Allow", "Deny"]
    })
    expect(parseWorkerLine("{\"kind\":\"future_unknown_kind\",\"x\":1}")).toBeNull()
    expect(parseWorkerLine("not json")).toBeNull()
  })

  it("encodes multimodal image attachments in mcworker-wire format and supplies captionless fallback prompt", () => {
    const sampleB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2f8AAAAASUVORK5CYII="
    const line = encodeTaskLine({
      task: "",
      session: "s-img",
      cwd: "/tmp/work",
      attachments: [
        {
          id: "img_1",
          name: "screen.png",
          mimeType: "image/png",
          data: sampleB64
        }
      ]
    })
    const parsed = JSON.parse(line) as Record<string, unknown>
    expect(parsed["task"]).toBe("Analyze the attached image.")
    expect(parsed["attachments"]).toEqual([
      {
        name: "screen.png",
        mime_type: "image/png",
        data: sampleB64
      }
    ])
  })

  it("sanitizes attachments, caps persisted thumbnails, and folds user_message attachments on reload", () => {
    const sampleB64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2f8AAAAASUVORK5CYII="
    const sanitized = sanitizeImageAttachments([
      { id: "a1", name: "photo.jpg", mime_type: "image/jpg", data: `data:image/jpeg;base64,${sampleB64}` },
      { id: "bad", name: "doc.pdf", mimeType: "application/pdf", data: sampleB64 }
    ])
    expect(sanitized).toHaveLength(1)
    expect(sanitized[0]?.mimeType).toBe("image/jpeg")
    expect(sanitized[0]?.data).toBe(sampleB64)

    const toolArgs = encodeAttachmentsToolArgs(sanitized)
    expect(toolArgs).toBeDefined()
    expect(decodeAttachmentsToolArgs(ATTACHMENTS_TOOL_NAME, toolArgs!)).toHaveLength(1)

    const snap = foldCloudEventsToSnapshot("conv-img", null, [
      {
        eventId: 1,
        conversation: "conv-img",
        turn: "trn_1",
        sequence: 1,
        kind: "user_message",
        text: "What is in this screenshot?",
        toolId: "",
        toolName: ATTACHMENTS_TOOL_NAME,
        toolArgs: toolArgs!,
        diff: "",
        failed: false,
        approvalStatus: "",
        compute: "sandbox",
        model: "google/gemini-4-neon",
        costMsat: 0,
        sourceDevice: "web",
        workspace: "/workspace",
        usage: null,
        stopReason: "",
        createdAtMs: 1000
      }
    ])
    expect(snap.messages).toHaveLength(1)
    expect(snap.messages[0]?.attachments).toHaveLength(1)
    expect(snap.messages[0]?.attachments?.[0]?.name).toBe("photo.jpg")
  })
})
