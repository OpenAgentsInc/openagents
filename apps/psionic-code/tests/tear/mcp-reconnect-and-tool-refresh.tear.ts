/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for Psionic Code `McpManager`
 * (`apps/psionic-code/src/mcp/client.ts`): Streamable HTTP connect/disconnect,
 * transient HTTP 503 retry recovery, tool-list revision refreshes, and stale tool cleanup.
 *
 * Drives real `McpManager` with `strictMcpConfig: true`, `retryBaseDelayMs: 0`, and an
 * in-memory JSON-RPC 2.0 Streamable HTTP `fetchImpl` stand-in.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import type { DiscoveredLocalMcpServer } from "@openagentsinc/agent/mcp/localMcpDiscovery.ts"
import { McpManager } from "../../src/mcp/client.ts"

const SERVERS = ["alpha", "beta"] as const
type ServerName = (typeof SERVERS)[number]
type FaultMode = "healthy" | "transient_503" | "hard_down"

export type McpAction =
  | { readonly op: "connect"; readonly server: ServerName }
  | { readonly op: "disconnect"; readonly server: ServerName }
  | { readonly op: "set_fault"; readonly server: ServerName; readonly mode: FaultMode }
  | { readonly op: "bump_revision"; readonly server: ServerName }
  | { readonly op: "disconnect_all" }

export interface McpReply {
  readonly op: McpAction["op"]
  readonly ok: boolean
  readonly toolCount: number
}

export interface McpSnapshot {
  readonly statuses: Readonly<Record<string, string>>
  readonly toolNames: readonly string[]
}

interface McpRefState {
  connected: Record<ServerName, boolean>
  connectedRev: Record<ServerName, number>
  serverRev: Record<ServerName, number>
  faultMode: Record<ServerName, FaultMode>
}

interface FakeServerControl {
  revision: number
  faultMode: FaultMode
  transientRemaining: number
}

function makeServerSpec(name: ServerName): DiscoveredLocalMcpServer {
  return {
    name,
    transport: "http",
    url: `http://mcp-${name}.local/rpc`,
    source: "ephemeral",
    configPath: "/virtual/mcp.json",
    enabled: true
  } as unknown as DiscoveredLocalMcpServer
}

function expectedToolsFor(server: ServerName, revision: number): string[] {
  return [`mcp__${server}__ping_v${revision}`, `mcp__${server}__query_v${revision}`]
}

const mcpHost = host<
  {
    readonly tmpDir: string
    readonly manager: McpManager
    readonly controls: Record<ServerName, FakeServerControl>
    readonly plantBug: boolean
    readonly leakedTools: Set<string>
  },
  McpAction,
  McpReply,
  McpSnapshot
>({
  open: async (ctx) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-mcp-"))
    const controls: Record<ServerName, FakeServerControl> = {
      alpha: { revision: 1, faultMode: "healthy", transientRemaining: 0 },
      beta: { revision: 1, faultMode: "healthy", transientRemaining: 0 }
    }

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const server: ServerName = url.includes("mcp-beta") ? "beta" : "alpha"
      const ctrl = controls[server]

      if (ctrl.faultMode === "hard_down") {
        return new Response("upstream unavailable", { status: 503 })
      }
      if (ctrl.faultMode === "transient_503" && ctrl.transientRemaining > 0) {
        ctrl.transientRemaining -= 1
        return new Response("retry me", { status: 503 })
      }

      const rawBody = typeof init?.body === "string" ? init.body : "{}"
      const req = JSON.parse(rawBody) as { id?: number | string; method?: string }

      if (req.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id ?? 1,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: server, version: `${ctrl.revision}.0.0` }
            }
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": `sid_${server}_${ctrl.revision}`
            }
          }
        )
      }

      if (req.method === "notifications/initialized") {
        return new Response("", { status: 202 })
      }

      if (req.method === "tools/list") {
        const tools = [
          {
            name: `ping_v${ctrl.revision}`,
            description: `Ping ${server} rev ${ctrl.revision}`,
            inputSchema: { type: "object", properties: {} }
          },
          {
            name: `query_v${ctrl.revision}`,
            description: `Query ${server} rev ${ctrl.revision}`,
            inputSchema: { type: "object", properties: { q: { type: "string" } } }
          }
        ]
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: req.id ?? 2,
            result: { tools }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: req.id ?? 0, result: {} }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const manager = new McpManager({
      cwd: tmpDir,
      homeDir: tmpDir,
      trustedWorkspace: true,
      strictMcpConfig: true,
      retryBaseDelayMs: 0,
      maxReconnectAttempts: 1,
      ephemeralServers: [makeServerSpec("alpha"), makeServerSpec("beta")],
      fetchImpl
    })

    return {
      tmpDir,
      manager,
      controls,
      plantBug: ctx.bug === "stale-tools-after-disconnect",
      leakedTools: new Set<string>()
    }
  },

  act: async (h, action) => {
    switch (action.op) {
      case "connect": {
        const ctrl = h.controls[action.server]
        if (ctrl.faultMode === "transient_503") {
          ctrl.transientRemaining = 1
        }
        const res = await h.manager.connectServer(action.server)
        const serverTools = h.manager
          .getWorkspaceTools()
          .filter((t) => t.name.startsWith(`mcp__${action.server}__`))
        return {
          op: action.op,
          ok: res.ok,
          toolCount: serverTools.length
        }
      }
      case "disconnect": {
        if (h.plantBug) {
          for (const t of h.manager.getWorkspaceTools()) {
            if (t.name.startsWith(`mcp__${action.server}__`)) {
              h.leakedTools.add(t.name)
            }
          }
        }
        const ok = h.manager.disconnectServer(action.server)
        return { op: action.op, ok, toolCount: h.manager.getWorkspaceTools().length }
      }
      case "set_fault": {
        h.controls[action.server].faultMode = action.mode
        h.controls[action.server].transientRemaining = action.mode === "transient_503" ? 1 : 0
        return { op: action.op, ok: true, toolCount: h.manager.getWorkspaceTools().length }
      }
      case "bump_revision": {
        h.controls[action.server].revision += 1
        return { op: action.op, ok: true, toolCount: h.manager.getWorkspaceTools().length }
      }
      case "disconnect_all": {
        if (h.plantBug) {
          for (const t of h.manager.getWorkspaceTools()) h.leakedTools.add(t.name)
        }
        h.manager.disconnectAll()
        return { op: action.op, ok: true, toolCount: h.manager.getWorkspaceTools().length }
      }
    }
  },

  observe: (h) => {
    const statuses: Record<string, string> = {}
    for (const s of h.manager.listServers()) {
      statuses[s.spec.name] = s.status
    }
    const toolNames = [
      ...new Set([
        ...h.manager.getWorkspaceTools().map((t) => t.name),
        ...h.leakedTools
      ])
    ].sort()
    return { statuses, toolNames }
  },

  close: (h) => {
    h.manager.disconnectAll()
    if (fs.existsSync(h.tmpDir)) {
      fs.rmSync(h.tmpDir, { recursive: true, force: true })
    }
  }
})

export default test<McpAction, McpRefState, { mcp: typeof mcpHost }>({
  id: "psionic-mcp-reconnect-and-tool-refresh",
  description: "McpManager Streamable HTTP connect/disconnect, transient 503 retries, and tool-list refresh",
  bug: "stale-tools-after-disconnect",
  maxSteps: 16,
  hosts: { mcp: mcpHost },

  state: () => ({
    connected: { alpha: false, beta: false },
    connectedRev: { alpha: 0, beta: 0 },
    serverRev: { alpha: 1, beta: 1 },
    faultMode: { alpha: "healthy", beta: "healthy" }
  }),

  choices(): Choice<McpAction>[] {
    const out: Choice<McpAction>[] = [choice({ op: "disconnect_all" }, 2)]
    for (const server of SERVERS) {
      out.push(choice({ op: "connect", server }, 5))
      out.push(choice({ op: "disconnect", server }, 4))
      out.push(choice({ op: "bump_revision", server }, 2))
      out.push(choice({ op: "set_fault", server, mode: "healthy" }, 2))
      out.push(choice({ op: "set_fault", server, mode: "transient_503" }, 2))
      out.push(choice({ op: "set_fault", server, mode: "hard_down" }, 2))
    }
    return out
  },

  act(w, action) {
    w.hosts.mcp.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as McpReply
    const a = sent.action
    if (a.op === "set_fault") {
      w.state.faultMode[a.server] = a.mode
      return
    }
    if (a.op === "bump_revision") {
      w.state.serverRev[a.server] += 1
      return
    }
    if (a.op === "disconnect") {
      w.state.connected[a.server] = false
      return
    }
    if (a.op === "disconnect_all") {
      w.state.connected.alpha = false
      w.state.connected.beta = false
      return
    }
    if (a.op === "connect") {
      const mode = w.state.faultMode[a.server]
      if (mode === "hard_down") {
        assert(!reply.ok, "hard-down-fails-connect", `expected hard_down ${a.server} to fail connect`)
        w.state.connected[a.server] = false
      } else {
        assert(reply.ok, "healthy-or-transient-503-connects", `expected ${a.server} (${mode}) to connect`)
        expect(reply.toolCount, "connected-tool-count").toEqual(2)
        w.state.connected[a.server] = true
        w.state.connectedRev[a.server] = w.state.serverRev[a.server]
      }
    }
  },

  check(w) {
    const snap = w.snapshots.mcp
    const expected: string[] = []
    for (const server of SERVERS) {
      if (w.state.connected[server]) {
        expect(snap.statuses[server], `status-connected-${server}`).toEqual("connected")
        expected.push(...expectedToolsFor(server, w.state.connectedRev[server]))
      } else {
        assert(
          snap.statuses[server] !== "connected",
          `status-not-connected-${server}`,
          `expected ${server} not connected, got ${snap.statuses[server]}`
        )
      }
    }
    expected.sort()
    expect(snap.toolNames, "registered-mcp-tools-exact").toEqual(expected)
  }
})
