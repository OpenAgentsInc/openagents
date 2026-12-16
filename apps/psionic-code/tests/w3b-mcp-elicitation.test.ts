import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  McpManager,
  writeStoredMcpOAuthGrant,
  type McpElicitationResponse,
  type McpGetPromptResult,
  type McpPromptSchema,
  type McpReadResourceResult,
  type McpResourceSchema,
  type McpServerState
} from "../src/mcp/client.ts"
import {
  createElicitationModalDescriptor,
  createMcpElicitationHandler,
  parseElicitationFormFields,
  parseElicitationUrl,
  validateElicitationForm
} from "../src/tui/elicitationModal.ts"
import {
  createMcpManagerModalDescriptor,
  formatToolAnnotationBadges,
  type McpManagerLike
} from "../src/tui/mcpManagerModal.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"

function k(
  name: string,
  opts: { sequence?: string; ctrl?: boolean; meta?: boolean; shift?: boolean } = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 3B — Multi-Level /mcp Manager Modal", () => {
  it("drills down across servers -> tools/resources/prompts, reads resources, persists enable/disable, and triggers OAuth login/logout", async () => {
    const cwd = makeTempDir("psionic-mcp-cwd-")
    const homeDir = makeTempDir("psionic-mcp-home-")
    const projectMcpPath = path.join(cwd, ".mcp.json")
    fs.writeFileSync(
      projectMcpPath,
      JSON.stringify(
        {
          mcpServers: {
            docs: { type: "http", url: "https://docs.example.test/mcp" },
            localfs: { type: "stdio", command: "node", args: ["server.js"] }
          }
        },
        null,
        2
      )
    )

    // Pre-seed an OAuth grant for `docs`
    writeStoredMcpOAuthGrant(homeDir, "docs", {
      serverKey: "docs",
      resourceUrl: "https://docs.example.test/mcp",
      issuer: "https://auth.example.test",
      authorizationEndpoint: "https://auth.example.test/authorize",
      tokenEndpoint: "https://auth.example.test/token",
      clientId: "client_1",
      redirectUri: "http://127.0.0.1:4302/oauth/callback",
      scopes: ["mcp:read"],
      resourceUri: "https://docs.example.test/mcp",
      accessToken: "tok_live",
      tokenType: "Bearer",
      expiresAtMs: Date.now() + 3_600_000,
      updatedAtMs: Date.now()
    })

    const resources: ReadonlyArray<McpResourceSchema> = [
      {
        serverName: "docs",
        uri: "docs://guide/intro",
        name: "Introduction",
        mimeType: "text/markdown"
      }
    ]
    const prompts: ReadonlyArray<McpPromptSchema> = [
      {
        serverName: "docs",
        name: "summarize_doc",
        description: "Summarize an API guide",
        arguments: [{ name: "topic", required: false, description: "Optional topic" }]
      }
    ]

    const servers: Array<McpServerState> = [
      {
        spec: {
          key: "docs",
          name: "docs",
          transport: "http",
          url: "https://docs.example.test/mcp",
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: [{ agent: "workspace", filePath: projectMcpPath, displayPath: ".mcp.json" }]
        },
        status: "connected",
        tools: [
          {
            name: "search_docs",
            description: "Search reference docs",
            annotations: { readOnlyHint: true, idempotentHint: true },
            inputSchema: { type: "object", properties: { query: { type: "string" } } }
          }
        ],
        resources,
        prompts
      },
      {
        spec: {
          key: "localfs",
          name: "localfs",
          transport: "stdio",
          command: "node",
          args: ["server.js"],
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: [{ agent: "workspace", filePath: projectMcpPath, displayPath: ".mcp.json" }]
        },
        status: "disconnected",
        tools: []
      }
    ]

    const readResource = vi.fn(
      async (serverName: string, uri: string): Promise<McpReadResourceResult> => ({
        serverName,
        uri,
        contents: [{ uri, kind: "text", text: "# Intro\nWelcome to MCP.", byteLength: 23 }]
      })
    )
    const getPrompt = vi.fn(
      async (serverName: string, promptName: string): Promise<McpGetPromptResult> => ({
        serverName,
        promptName,
        messages: [{ role: "user", content: "Summarize the guide." }]
      })
    )
    const authenticateServerOAuth = vi.fn(async () => ({
      serverKey: "docs",
      resourceUrl: "https://docs.example.test/mcp",
      issuer: "https://auth.example.test",
      authorizationEndpoint: "https://auth.example.test/authorize",
      tokenEndpoint: "https://auth.example.test/token",
      clientId: "client_1",
      redirectUri: "http://127.0.0.1:4302/oauth/callback",
      scopes: ["mcp:read"],
      resourceUri: "https://docs.example.test/mcp",
      accessToken: "tok_refreshed",
      tokenType: "Bearer",
      expiresAtMs: Date.now() + 3_600_000,
      updatedAtMs: Date.now()
    }))

    const mockManager: McpManagerLike = {
      listServers: () => servers,
      refreshDiscovery: () => {
        const parsed = JSON.parse(fs.readFileSync(projectMcpPath, "utf8")) as {
          mcpServers: Record<string, { disabled?: boolean }>
        }
        for (const s of servers) {
          const disabled = parsed.mcpServers[s.spec.name]?.disabled === true
          ;(s.spec as { disabled?: boolean }).disabled = disabled
          if (disabled) s.status = "disabled"
          else if (s.status === "disabled") s.status = "disconnected"
        }
        return servers
      },
      connectServer: vi.fn(async (name: string) => {
        const srv = servers.find((s) => s.spec.name === name)
        if (srv) srv.status = "connected"
        return { ok: true, message: `Connected ${name}` }
      }),
      disconnectServer: vi.fn((name: string) => {
        const srv = servers.find((s) => s.spec.name === name)
        if (!srv) return false
        srv.status = "disconnected"
        return true
      }),
      listResources: vi.fn(async () => resources),
      readResource,
      listPrompts: vi.fn(async () => prompts),
      getPrompt,
      authenticateServerOAuth
    }

    const stack = createModalStackController()
    const { controller, descriptor } = createMcpManagerModalDescriptor({
      manager: mockManager,
      cwd,
      homeDir
    })
    stack.push(descriptor)

    expect(controller.getState().oauthStatusByServer["docs"]).toBe("authenticated")
    expect(formatToolAnnotationBadges(servers[0]!.tools[0]!)).toEqual([
      "read-only",
      "idempotent"
    ])

    // Drill into `docs` server detail
    await controller.openServerDetail("docs")
    expect(controller.getState().view).toBe("server-detail")
    expect(controller.getState().detailTab).toBe("tools")

    // Drill into tool detail and back
    stack.dispatchKey(k("return"))
    expect(controller.getState().view).toBe("tool-detail")
    expect(controller.getState().activeTool?.name).toBe("search_docs")
    stack.dispatchKey(k("escape"))
    expect(controller.getState().view).toBe("server-detail")

    // Switch to Resources tab -> open resource detail -> calls readResource()
    stack.dispatchKey(k("tab"))
    expect(controller.getState().detailTab).toBe("resources")
    await controller.openResourceDetail(resources[0]!)
    expect(readResource).toHaveBeenCalledWith("docs", "docs://guide/intro")
    expect(controller.getState().view).toBe("resource-detail")
    expect(controller.getState().activeResourceContent?.contents[0]?.text).toContain(
      "Welcome to MCP."
    )
    stack.dispatchKey(k("backspace"))
    expect(controller.getState().view).toBe("server-detail")

    // Switch to Prompts tab -> open prompt detail -> invokes prompt on Enter
    stack.dispatchKey(k("tab"))
    expect(controller.getState().detailTab).toBe("prompts")
    await controller.openPromptDetail(prompts[0]!)
    expect(getPrompt).toHaveBeenCalledWith("docs", "summarize_doc", {})
    expect(controller.getState().view).toBe("prompt-detail")

    // Trigger OAuth login & logout while back in server-detail
    stack.dispatchKey(k("escape"))
    expect(await controller.triggerOAuthLogin("docs")).toBe(true)
    expect(authenticateServerOAuth).toHaveBeenCalledWith("docs")

    expect(await controller.triggerOAuthLogout("docs")).toBe(true)
    expect(controller.getState().oauthStatusByServer["docs"]).toBe("none")

    // Persistent disable writes `disabled: true` into .mcp.json and updates status
    const afterDisable = await controller.toggleServerEnabled("docs")
    expect(afterDisable).toBe(false)
    const diskConfig = JSON.parse(fs.readFileSync(projectMcpPath, "utf8")) as {
      mcpServers: Record<string, { disabled?: boolean }>
    }
    expect(diskConfig.mcpServers["docs"]?.disabled).toBe(true)
    expect(controller.getActiveServer()?.status).toBe("disabled")

    // Re-enable removes `disabled` and reconnects
    const afterEnable = await controller.toggleServerEnabled("docs")
    expect(afterEnable).toBe(true)
    const diskConfigAfter = JSON.parse(fs.readFileSync(projectMcpPath, "utf8")) as {
      mcpServers: Record<string, { disabled?: boolean }>
    }
    expect(diskConfigAfter.mcpServers["docs"]?.disabled).toBeUndefined()
    expect(controller.getActiveServer()?.status).toBe("connected")
  })
})

describe("Wave 3B — MCP ElicitationModal (JSON-Schema Form & URL Confirmation)", () => {
  it("parses and validates string/number/integer/boolean/enum JSON-Schema fields and resolves accept with typed content", () => {
    const schema = {
      type: "object",
      required: ["email", "retries", "env"],
      properties: {
        email: { type: "string", title: "Contact Email", format: "email", minLength: 5 },
        retries: { type: "integer", title: "Retries", minimum: 1, maximum: 5, default: 2 },
        dryRun: { type: "boolean", title: "Dry Run", default: false },
        env: {
          type: "string",
          title: "Environment",
          enum: ["dev", "staging", "prod"],
          enumNames: ["Development", "Staging", "Production"]
        }
      }
    } as const

    const fields = parseElicitationFormFields(schema)
    expect(fields.map((f) => `${f.name}:${f.kind}`)).toEqual([
      "email:string",
      "retries:integer",
      "dryRun:boolean",
      "env:enum"
    ])

    // Invalid form catches missing email & out-of-range integer
    const bad = validateElicitationForm(
      fields,
      { email: "not-an-email", retries: "99", dryRun: false, env: "dev" },
      { env: 0 }
    )
    expect(bad.valid).toBe(false)
    expect(bad.errors["email"]).toContain("email")
    expect(bad.errors["retries"]).toContain("<= 5")

    // Drive interactive modal through keyboard inputs
    const stack = createModalStackController()
    const resolved: Array<McpElicitationResponse> = []
    const { controller, descriptor } = createElicitationModalDescriptor({
      request: {
        serverName: "deploy-mcp",
        mode: "form",
        message: "Configure release parameters",
        requestedSchema: schema
      },
      onResolve: (res) => resolved.push(res)
    })
    stack.push(descriptor)

    // Attempt Ctrl+S immediately -> blocked by missing required email
    stack.dispatchKey(k("s", { ctrl: true }))
    expect(resolved.length).toBe(0)
    expect(controller.getState().fieldErrors["email"]).toBeDefined()
    expect(controller.getState().focusIndex).toBe(0)

    // Type valid email
    for (const ch of "ops@example.test") {
      stack.dispatchKey(k(ch, { sequence: ch }))
    }
    // Tab to retries -> replace "2" with "3"
    stack.dispatchKey(k("tab"))
    stack.dispatchKey(k("backspace"))
    stack.dispatchKey(k("3", { sequence: "3" }))
    // Tab to dryRun -> toggle true with Space
    stack.dispatchKey(k("tab"))
    stack.dispatchKey(k("space", { sequence: " " }))
    // Tab to env -> cycle from "dev" to "staging" with Right
    stack.dispatchKey(k("tab"))
    stack.dispatchKey(k("right"))

    // Submit with Enter on last field
    const submitRes = stack.dispatchKey(k("return"))
    expect(submitRes.handled && submitRes.close).toBe(true)
    expect(resolved[0]).toEqual({
      action: "accept",
      content: {
        email: "ops@example.test",
        retries: 3,
        dryRun: true,
        env: "staging"
      }
    })
  })

  it("handles URL/OAuth confirmations and integrates directly with McpManager.setElicitationHandler()", async () => {
    expect(parseElicitationUrl("https://oauth.example.test/auth").isHttps).toBe(true)
    expect(parseElicitationUrl("http://remote.example.test/auth").warning).toContain(
      "unencrypted http://"
    )
    expect(parseElicitationUrl("javascript:alert(1)").valid).toBe(false)

    const stack = createModalStackController()
    const openedUrls: Array<string> = []
    const handler = createMcpElicitationHandler({
      pushModal: (descriptor) => stack.push(descriptor),
      onOpenUrl: (url) => openedUrls.push(url)
    })

    const manager = new McpManager({
      cwd: makeTempDir("psionic-elicit-cwd-"),
      homeDir: makeTempDir("psionic-elicit-home-"),
      strictMcpConfig: true,
      ephemeralServers: [],
      elicitationHandler: handler
    })

    // 1. URL elicitation -> user presses `y` to accept & open URL
    const urlPromise = manager.handleElicitationRequest("github-mcp", {
      mode: "url",
      message: "Complete OAuth sign-in in your browser",
      url: "https://auth.example.test/authorize?client_id=123",
      elicitationId: "elicit_url_1"
    })
    expect(stack.isOpen()).toBe(true)
    stack.dispatchKey(k("y", { sequence: "y" }))
    const urlResponse = await urlPromise
    expect(urlResponse).toEqual({ action: "accept" })
    expect(openedUrls).toEqual(["https://auth.example.test/authorize?client_id=123"])

    // 2. URL elicitation -> user presses `n` to decline
    const declinePromise = manager.handleElicitationRequest("github-mcp", {
      mode: "url",
      message: "Open external page?",
      url: "https://auth.example.test/other"
    })
    stack.dispatchKey(k("n", { sequence: "n" }))
    expect(await declinePromise).toEqual({ action: "decline" })

    // 3. Form elicitation -> user presses Esc to cancel
    const cancelPromise = manager.handleElicitationRequest("github-mcp", {
      mode: "form",
      message: "Enter token label",
      requestedSchema: {
        type: "object",
        properties: { label: { type: "string" } }
      }
    })
    stack.dispatchKey(k("escape"))
    expect(await cancelPromise).toEqual({ action: "cancel" })

    manager.disconnectAll()
  })
})
