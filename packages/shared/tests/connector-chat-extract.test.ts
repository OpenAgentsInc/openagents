import { describe, expect, it } from "vitest"
import { extractMessageConnectorActions } from "../src/connector-chat-extract.ts"
import type { ChatMessage } from "../src/wire.ts"

const makeAssistantMsg = (
  text: string,
  tools: ChatMessage["tools"] = []
): ChatMessage => ({
  id: "msg-1",
  role: "assistant",
  turn: 1,
  thinking: "",
  text,
  tools,
  ending: "end_turn",
  streaming: false
})

describe("extractMessageConnectorActions", () => {
  it("extracts Google Drive reconnect card with mount and account metadata from assistant prose", () => {
    const msg = makeAssistantMsg(
      [
        "I checked your connected Google Drive mount (`Cakbam`, `mnt_72462c7412f5fac6313a`) to read the new USPTO research request and hit a live auth error:",
        "",
        "`OAuth token refresh failed for Google Drive (HTTP 400).`",
        "",
        "1. **Reconnect Google Drive** in OpenAgents settings (1-click OAuth refresh for `chris@openagents.com`)."
      ].join("\n")
    )

    const extracted = extractMessageConnectorActions(msg, { projectId: "7435540b-021d-4fd3-a4ee-073907892ad4" })
    expect(extracted.actions).toHaveLength(1)
    const card = extracted.actions[0]!
    expect(card.provider).toBe("google_drive")
    expect(card.actionKind).toBe("reconnect")
    expect(card.title).toBe("Reconnect Google Drive")
    expect(card.statusLabel).toBe("Auth expired")
    expect(card.detail).toContain("OAuth token refresh failed for Google Drive (HTTP 400)")
    expect(card.mountId).toBe("mnt_72462c7412f5fac6313a")
    expect(card.mountLabel).toBe("Cakbam")
    expect(card.accountHint).toBe("chris@openagents.com")
    expect(card.destinationHref).toBe("/teams?tab=connectors")
    expect(card.canStartOAuth).toBe(true)
  })

  it("extracts and strips explicit fenced oa-connector-action directive blocks", () => {
    const msg = makeAssistantMsg(
      [
        "Please connect Notion so I can sync your specs.",
        "",
        "```oa-connector-action",
        JSON.stringify({
          provider: "notion",
          action: "connect",
          detail: "Notion workspace is not connected yet.",
          accessMode: "read_write"
        }),
        "```"
      ].join("\n")
    )

    const extracted = extractMessageConnectorActions(msg)
    expect(extracted.textWithoutBlocks).toBe("Please connect Notion so I can sync your specs.")
    expect(extracted.actions).toHaveLength(1)
    expect(extracted.actions[0]!.provider).toBe("notion")
    expect(extracted.actions[0]!.actionKind).toBe("connect")
    expect(extracted.actions[0]!.title).toBe("Connect Notion")
    expect(extracted.actions[0]!.canStartOAuth).toBe(true)
  })

  it("extracts connector action cards from tool outputs when prose does not repeat the raw error", () => {
    const msg = makeAssistantMsg("I tried reading the folder but hit an auth error.", [
      {
        id: "t1",
        kind: "command",
        command: "oa-mcp call openagents.drive.list_files '{}'",
        output:
          '{"error":"OAuth token refresh failed for Google Drive (HTTP 400, invalid_grant: Token has been expired or revoked).","code":"oauth_exchange_failed"}',
        path: "",
        found: true,
        exit: 1,
        timedOut: false
      }
    ])

    const extracted = extractMessageConnectorActions(msg)
    expect(extracted.actions).toHaveLength(1)
    expect(extracted.actions[0]!.provider).toBe("google_drive")
    expect(extracted.actions[0]!.actionKind).toBe("reconnect")
    expect(extracted.actions[0]!.detail).toContain("invalid_grant")
  })

  it("does not emit false positives for casual mentions of Google Drive or GitHub without auth errors", () => {
    const msg = makeAssistantMsg(
      "We can mirror docs into Google Drive and track pull requests on GitHub once the prototype is ready."
    )
    const extracted = extractMessageConnectorActions(msg)
    expect(extracted.actions).toHaveLength(0)
  })
})
