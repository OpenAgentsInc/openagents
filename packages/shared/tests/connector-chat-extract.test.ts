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

  it("extracts paused approval-required (apr_*) and input-required (elc_*) gateway tool outputs for inline resume cards (#14682)", () => {
    const msg = makeAssistantMsg("Waiting for your approval to create the note.", [
      {
        id: "t-apr",
        kind: "command",
        command: "oa-mcp execute ...",
        output: JSON.stringify({
          ok: false,
          status: "approval-required",
          requestId: "apr_0123456789abcdef01234567",
          expiresAt: 1_900_000_000_000,
          invocation: { path: "acme-notes.notes.create", namespace: "acme-notes", kind: "write" },
          elicitation: { message: "Approve mutating tool call 'acme-notes.notes.create'?" },
          connectorActionCard: { provider: "notion", action: "approve_write", mountId: "mnt_oapi_1" }
        }),
        path: "",
        found: true,
        exit: 0,
        timedOut: false
      },
      {
        id: "t-elc",
        kind: "command",
        command: "oa-mcp call ...",
        output: JSON.stringify({
          ok: false,
          status: "input-required",
          requestId: "elc_fedcba9876543210fedcba98",
          invocation: { path: "jira.issues.create", namespace: "jira", kind: "write" },
          elicitation: {
            message: "Provide Jira project key",
            requestedSchema: {
              type: "object",
              required: ["projectKey"],
              properties: {
                projectKey: { type: "string", title: "Project key", description: "e.g. ENG" }
              }
            }
          }
        }),
        path: "",
        found: true,
        exit: 0,
        timedOut: false
      }
    ])

    const extracted = extractMessageConnectorActions(msg)
    expect(extracted.actions).toHaveLength(2)
    const apr = extracted.actions.find((a) => a.actionKind === "approve_write")!
    expect(apr.requestId).toBe("apr_0123456789abcdef01234567")
    expect(apr.toolPath).toBe("acme-notes.notes.create")
    expect(apr.mountId).toBe("mnt_oapi_1")
    expect(apr.canStartOAuth).toBe(false)

    const elc = extracted.actions.find((a) => a.actionKind === "input_required")!
    expect(elc.requestId).toBe("elc_fedcba9876543210fedcba98")
    expect(elc.provider).toBe("jira")
    expect(elc.inputFields).toEqual([
      { name: "projectKey", label: "Project key", required: true, placeholder: "e.g. ENG" }
    ])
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

  it("ignores successful tool outputs (oa-chats read, library.add) and scopes mount metadata per provider", () => {
    const msg = makeAssistantMsg(
      [
        "I checked your connected Google Drive mount (`Cakbam`, `mnt_72462c7412f5fac6313a`) and hit a live auth error:",
        "`OAuth token refresh failed for Google Drive (HTTP 400).`",
        "1. **Reconnect Google Drive** in OpenAgents settings (1-click OAuth refresh for `chris@openagents.com`)."
      ].join("\n"),
      [
        {
          id: "t-drive-err",
          kind: "command",
          command: `oa-mcp call openagents.drive.list_files '{"mount_id":"mnt_72462c7412f5fac6313a"}'`,
          output:
            '{\n  "results": [\n    {\n      "path": "openagents.drive.list_files",\n      "ok": false,\n      "error": {\n        "code": "tool_error",\n        "message": "OAuth token refresh failed for Google Drive (HTTP 400)."\n      }\n    }\n  ]\n}\n\nExit code: 1',
          path: "",
          found: true,
          exit: 1,
          timedOut: false
        },
        {
          id: "t-chats-read",
          kind: "command",
          command: "oa-chats read 6fb62800-cb40-45ac-bde7-c4806f294775 --tail 20",
          output: "Old chat mentioned Jira and OAuth token refresh failed for Google Drive (HTTP 400).",
          path: "",
          found: true,
          exit: 0,
          timedOut: false
        },
        {
          id: "t-mail-err",
          kind: "command",
          command: `oa-mcp call openagents.mail.list_inbox '{"query":"kiki"}'`,
          output:
            '{\n  "results": [\n    {\n      "path": "openagents.mail.list_inbox",\n      "ok": false,\n      "error": {\n        "code": "tool_error",\n        "message": "not_connected: Google Workspace is not connected for this account. Ask the user to complete 1-click OAuth first."\n      }\n    }\n  ]\n}\n\nExit code: 1',
          path: "",
          found: true,
          exit: 1,
          timedOut: false
        },
        {
          id: "t-lib-ok",
          kind: "command",
          command: `oa-mcp call openagents.library.add '{"title":"Draft"}'`,
          output:
            '{\n  "results": [\n    {\n      "path": "openagents.library.add",\n      "ok": true,\n      "value": { "content": "Google Workspace / Google Drive OAuth once reconnected" }\n    }\n  ]\n}',
          path: "",
          found: true,
          exit: 0,
          timedOut: false
        }
      ]
    )

    const extracted = extractMessageConnectorActions(msg, {
      projectId: "7435540b-021d-4fd3-a4ee-073907892ad4"
    })
    // Assistant reply only called out Google Drive; incidental unmentioned mail.list_inbox probe is suppressed
    expect(extracted.actions).toHaveLength(1)

    const drive = extracted.actions[0]!
    expect(drive.provider).toBe("google_drive")
    expect(drive.actionKind).toBe("reconnect")
    expect(drive.mountId).toBe("mnt_72462c7412f5fac6313a")
    expect(drive.mountLabel).toBe("Cakbam")
    expect(drive.accountHint).toBe("chris@openagents.com")
    expect(drive.detail).toBe("OAuth token refresh failed for Google Drive (HTTP 400).")

    // When the assistant reply DOES mention Google Workspace, it emits without leaking Drive mount metadata
    const bothMsg: ChatMessage = {
      ...msg,
      text: `${msg.text}\nAlso connect Google Workspace to check your inbox.`
    }
    const bothExtracted = extractMessageConnectorActions(bothMsg, {
      projectId: "7435540b-021d-4fd3-a4ee-073907892ad4"
    })
    expect(bothExtracted.actions).toHaveLength(2)
    const workspace = bothExtracted.actions.find((a) => a.provider === "google_workspace")!
    expect(workspace.actionKind).toBe("connect")
    expect(workspace.detail).toBe("Google Workspace is not connected for this account.")
    expect(workspace.mountId).toBeUndefined()
    expect(workspace.mountLabel).toBeUndefined()
    expect(workspace.accountHint).toBeUndefined()
  })
})
