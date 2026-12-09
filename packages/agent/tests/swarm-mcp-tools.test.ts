// Firm reason: 6 (Unit tests for all 9 Swarm / Torrent Host-Control MCP tools, input validation, dryRun safety, and passkey redaction).
import assert from "node:assert/strict"
import { describe, it, vi } from "vitest"
import {
  dispatchHostControlMcpTool,
  HOST_CONTROL_MCP_TOOLS,
  redactSwarmMcpPayload,
  SessionMcpHost,
  type HostControlMcpBackend
} from "../src/index.ts"

const SWARM_TOOL_NAMES = [
  "SwarmStatus",
  "SwarmInspectTorrent",
  "SwarmSearchPirateFace",
  "SwarmGetRepoInfo",
  "SwarmDownload",
  "SwarmControl",
  "SwarmSetConfig",
  "SwarmPublish",
  "SwarmGetGlobalPyramid"
] as const

function makeBaseBackend(overrides: Partial<HostControlMcpBackend> = {}): HostControlMcpBackend {
  return {
    whoAmI: async () => ({
      userId: "usr_test",
      hostName: "mac-test",
      platform: process.platform,
      activeWorkspacePath: "/tmp"
    }),
    listRepositories: async () => [],
    listModels: async () => [],
    listWorkspaces: async () => [],
    getWorkspaces: async () => [],
    createWorkspace: async () => ({
      workspace: {
        id: "/tmp",
        name: "tmp",
        path: "/tmp",
        repoRoot: "/tmp",
        branch: "main",
        targetBranch: "main",
        archived: false
      }
    }),
    archiveWorkspaces: async () => ({ archivedIds: [] }),
    listSessions: async () => [],
    getSessions: async () => [],
    createSession: async () => ({
      id: "s1",
      harness: "openagents",
      title: "test",
      status: "idle",
      workspacePath: "/tmp",
      updatedAtMs: 0
    }),
    sendSessionMessage: async () => ({ ok: true, mode: "queue" }),
    waitForSessions: async () => ({ timedOut: false, sessions: [] }),
    listSessionMessages: async () => ({ messages: [], nextAfterIndex: null }),
    cancelSessions: async () => ({ cancelledIds: [] }),
    getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "", diff: "" }),
    getDiffComments: async () => [],
    addDiffComment: async () => ({
      id: "c1",
      repoRoot: "/tmp",
      workspaceId: "/tmp",
      filePath: "a.ts",
      line: 1,
      side: "RIGHT",
      body: "ok",
      author: "agent",
      authorName: "Agent",
      createdAtMs: 0,
      resolved: false
    }),
    setTargetBranch: async () => ({ ok: true, targetBranch: "main" }),
    notifyUser: async () => ({ ok: true }),
    ...overrides
  }
}

describe("Swarm / Torrent Host-Control MCP Toolset", () => {
  it("registers all 9 Swarm tools in HOST_CONTROL_MCP_TOOLS and SessionMcpHost tools/list", async () => {
    for (const name of SWARM_TOOL_NAMES) {
      assert.ok(
        HOST_CONTROL_MCP_TOOLS.some((t) => t.name === name),
        `Expected ${name} in HOST_CONTROL_MCP_TOOLS`
      )
    }

    const host = new SessionMcpHost({
      hostBackend: makeBaseBackend(),
      getWorkspaceDir: () => "/tmp",
      getManagedServers: () => [],
      getExcludedServerIdsForRepo: () => new Set()
    })
    const { baseUrl } = await host.start()
    try {
      const resp = await fetch(`${baseUrl}/mcp/openagents`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${host.getBearerSecret()}`
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
      })
      assert.equal(resp.status, 200)
      const json = (await resp.json()) as { result: { tools: Array<{ name: string }> } }
      const names = new Set(json.result.tools.map((t) => t.name))
      for (const toolName of SWARM_TOOL_NAMES) {
        assert.ok(names.has(toolName), `Expected ${toolName} in SessionMcpHost tools/list`)
      }
    } finally {
      await host.close()
    }
  })

  it("dispatches all 9 tools to HostControlMcpBackend and defaults SwarmPublish dryRun to true", async () => {
    const swarmStatus = vi.fn(async (input) => ({ ok: true, input }))
    const swarmInspectTorrent = vi.fn(async (input) => ({ ok: true, input }))
    const swarmSearchPirateFace = vi.fn(async (input) => ({ ok: true, input, results: [] }))
    const swarmGetRepoInfo = vi.fn(async (input) => ({ ok: true, input, files: [] }))
    const swarmDownload = vi.fn(async (input) => ({ ok: true, input }))
    const swarmControl = vi.fn(async (input) => ({ ok: true, input }))
    const swarmSetConfig = vi.fn(async (input) => ({ ok: true, input }))
    const swarmPublish = vi.fn(async (input) => ({ ok: true, input, dryRun: input.dryRun }))
    const swarmGetGlobalPyramid = vi.fn(async () => ({ ok: true, totalTorrents: 42 }))

    const backend = makeBaseBackend({
      swarmStatus,
      swarmInspectTorrent,
      swarmSearchPirateFace,
      swarmGetRepoInfo,
      swarmDownload,
      swarmControl,
      swarmSetConfig,
      swarmPublish,
      swarmGetGlobalPyramid
    })

    await dispatchHostControlMcpTool(
      backend,
      "SwarmStatus",
      { includePeers: false, includeTorrents: true },
      "/tmp"
    )
    assert.deepEqual(swarmStatus.mock.calls[0]?.[0], { includePeers: false, includeTorrents: true })

    await dispatchHostControlMcpTool(backend, "SwarmInspectTorrent", { query: "qwen3" }, "/tmp")
    assert.deepEqual(swarmInspectTorrent.mock.calls[0]?.[0], { query: "qwen3" })

    await dispatchHostControlMcpTool(
      backend,
      "SwarmSearchPirateFace",
      { query: "qwen", offline: true, syncIndex: false },
      "/tmp"
    )
    assert.deepEqual(swarmSearchPirateFace.mock.calls[0]?.[0], {
      query: "qwen",
      offline: true,
      syncIndex: false
    })

    await dispatchHostControlMcpTool(
      backend,
      "SwarmGetRepoInfo",
      { repoId: "Qwen/Qwen3-8B-GGUF" },
      "/tmp"
    )
    assert.deepEqual(swarmGetRepoInfo.mock.calls[0]?.[0], { repoId: "Qwen/Qwen3-8B-GGUF" })

    await dispatchHostControlMcpTool(
      backend,
      "SwarmDownload",
      {
        repoId: "Qwen/Qwen3-8B-GGUF",
        pathInRepo: "Qwen3-8B-Q4_K_M.gguf",
        sha256: "a".repeat(64)
      },
      "/tmp"
    )
    assert.deepEqual(swarmDownload.mock.calls[0]?.[0], {
      repoId: "Qwen/Qwen3-8B-GGUF",
      pathInRepo: "Qwen3-8B-Q4_K_M.gguf",
      sha256: "a".repeat(64)
    })

    await dispatchHostControlMcpTool(
      backend,
      "SwarmControl",
      { action: "pause", torrentId: "tor_1" },
      "/tmp"
    )
    assert.deepEqual(swarmControl.mock.calls[0]?.[0], { action: "pause", torrentId: "tor_1" })

    await dispatchHostControlMcpTool(
      backend,
      "SwarmSetConfig",
      { enabled: true, maxUploadMbps: 25, maxDownloadMbps: 100, hfFirst: false },
      "/tmp"
    )
    assert.deepEqual(swarmSetConfig.mock.calls[0]?.[0], {
      enabled: true,
      maxUploadMbps: 25,
      maxDownloadMbps: 100,
      hfFirst: false
    })

    // SwarmPublish omits dryRun -> MUST default to dryRun: true
    await dispatchHostControlMcpTool(
      backend,
      "SwarmPublish",
      { repo: "Qwen/Qwen3-8B-GGUF", files: ["/tmp/model.gguf"], quant: "Q4_K_M" },
      "/tmp"
    )
    assert.deepEqual(swarmPublish.mock.calls[0]?.[0], {
      repo: "Qwen/Qwen3-8B-GGUF",
      files: ["/tmp/model.gguf"],
      quant: "Q4_K_M",
      dryRun: true
    })

    // Explicit dryRun: false passes through
    await dispatchHostControlMcpTool(
      backend,
      "SwarmPublish",
      { repo: "Qwen/Qwen3-8B-GGUF", files: ["/tmp/model.gguf"], dryRun: false },
      "/tmp"
    )
    assert.equal(swarmPublish.mock.calls[1]?.[0]?.dryRun, false)

    const pyramid = await dispatchHostControlMcpTool(backend, "SwarmGetGlobalPyramid", {}, "/tmp")
    assert.equal(swarmGetGlobalPyramid.mock.calls.length, 1)
    assert.deepEqual(pyramid, { ok: true, totalTorrents: 42 })
  })

  it("validates inputs strictly and returns graceful errors when backend methods are unconfigured", async () => {
    const unconfigured = makeBaseBackend()
    for (const toolName of SWARM_TOOL_NAMES) {
      const res = (await dispatchHostControlMcpTool(unconfigured, toolName, {}, "/tmp")) as {
        ok: boolean
        error: string
      }
      assert.equal(res.ok, false)
      assert.match(res.error, /not configured/i)
    }

    const backend = makeBaseBackend({
      swarmInspectTorrent: async () => ({ ok: true }),
      swarmSearchPirateFace: async () => ({ ok: true }),
      swarmGetRepoInfo: async () => ({ ok: true }),
      swarmDownload: async () => ({ ok: true }),
      swarmControl: async () => ({ ok: true }),
      swarmSetConfig: async () => ({ ok: true }),
      swarmPublish: async () => ({ ok: true })
    })

    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmInspectTorrent", { query: "" }, "/tmp"),
      /non-empty query/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmGetRepoInfo", { repoId: "not-org-model" }, "/tmp"),
      /ORG\/MODEL/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmDownload", {}, "/tmp"),
      /at least one of magnet/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmDownload", { magnet: "http://not-magnet" }, "/tmp"),
      /magnet:\?/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmDownload", { repoId: "a/b", sha256: "xyz" }, "/tmp"),
      /64 hex/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmControl", { action: "pause" }, "/tmp"),
      /requires torrentId or filePath/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmControl", { action: "invalidAction" }, "/tmp"),
      /requires action/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmSetConfig", { maxUploadMbps: -5 }, "/tmp"),
      />= 0/i
    )
    await assert.rejects(
      () => dispatchHostControlMcpTool(backend, "SwarmPublish", { repo: "a/b", files: [] }, "/tmp"),
      /1 to 16/i
    )
  })

  it("scrubs :6970/<passkey> (plain and URL-encoded) and pfct_* tokens from every Swarm tool response", async () => {
    const backend = makeBaseBackend({
      swarmStatus: async () => ({
        ok: true,
        trackers: [
          { url: "https://tracker.pirateface.co:6970/my_super_secret_key/announce?auth=1" }
        ],
        magnet:
          "magnet:?xt=urn:btmh:1220abc&tr=https%3A%2F%2Fpirateface.io%3A6970%2Fencoded_passkey_99%2Fannounce",
        note: "Bearer pfct_live_secret_token_999"
      })
    })
    const res = await dispatchHostControlMcpTool(backend, "SwarmStatus", {}, "/tmp")
    const serialized = JSON.stringify(res)
    assert.ok(!serialized.includes("my_super_secret_key"))
    assert.ok(!serialized.includes("encoded_passkey_99"))
    assert.ok(!serialized.includes("pfct_"))
    assert.ok(serialized.includes(":6970/<redacted>/announce"))
    assert.ok(serialized.includes("%3A6970%2F<redacted>%2Fannounce"))

    const direct = redactSwarmMcpPayload({
      raw: "http://tracker.pirateface.co:6970/passkey_only",
      key: "pfct_abc123XYZ"
    })
    assert.equal(direct.raw, "http://tracker.pirateface.co:6970/<redacted>")
    assert.equal(direct.key, "<redacted>")
  })
})
