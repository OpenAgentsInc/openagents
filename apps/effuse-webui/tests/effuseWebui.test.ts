import * as crypto from "node:crypto"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { createEffuseLiveClient } from "@openagentsinc/effuse"
import { readEmbeddedEffusePage } from "@openagentsinc/effuse/page"
import { createEffuseWebuiApp } from "../bootstrap/app.ts"
import {
  buildClosedArtifactCsp,
  mintArtifactViewToken,
  renderSandboxedArtifactDocument,
  verifyArtifactViewToken
} from "../src/server/artifacts.ts"
import { runSandboxedAutomation, validateAutomationScript } from "../src/server/automations.ts"
import { compileSafeRegex, runKbExec } from "../src/server/kbExec.ts"
import { pathRank, recallHierarchicalMemories } from "../src/server/memory.ts"
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  SESSION_BINDING_HEADER
} from "../src/server/sessionBinding.ts"
import {
  coalesceAdjacentTextDeltas,
  StreamReplayRegistry
} from "../src/server/streamReplay.ts"
import { rankDeferredTools } from "../src/server/toolSearch.ts"
import { DEFERRED_TOOL_CATALOG } from "../src/server/aiRuntime.ts"

describe("Effuse Workspace — Clean-Room Open WebUI Primitives & Full-Stack Server", () => {
  it("OWUI-A2: kb_exec supports POSIX pipes, sed, grep, wc, and blocks traversal/ReDoS/shell ops", () => {
    const docs = [
      {
        id: "d1",
        path: "/runbooks/auth.md",
        title: "Auth",
        content: "line1 alpha\nline2 replay kill-switch\nline3 beta\nline4 replay check",
        bytes: 66,
        sha256: "abc",
        updatedAtIso: "2026-12-26T00:00:00Z"
      },
      {
        id: "d2",
        path: "/docs/design.md",
        title: "Design",
        content: "Darklit v2 on #000000 void\nPsionic Sans chrome",
        bytes: 46,
        sha256: "def",
        updatedAtIso: "2026-12-26T00:00:00Z"
      }
    ]

    const piped = runKbExec("grep -i replay /runbooks/auth.md | wc -l", docs)
    expect(piped.ok).toBe(true)
    expect(piped.stdout.trim()).toBe("2")
    expect(piped.stages).toBe(2)

    const sedRange = runKbExec("sed -n '2,3p' /runbooks/auth.md", docs)
    expect(sedRange.ok).toBe(true)
    expect(sedRange.stdout).toBe("line2 replay kill-switch\nline3 beta")

    const tree = runKbExec("tree /", docs)
    expect(tree.ok).toBe(true)
    expect(tree.stdout).toContain("runbooks/")
    expect(tree.stdout).toContain("design.md")

    // Security gates: path traversal, shell injection, nested-quantifier ReDoS
    expect(runKbExec("cat /../etc/passwd", docs).ok).toBe(false)
    expect(runKbExec("ls /; rm -rf /", docs).ok).toBe(false)
    expect(runKbExec("ls $(whoami)", docs).ok).toBe(false)
    expect(() => compileSafeRegex("(a+)+$", false)).toThrow(/Nested quantifiers/i)
  })

  it("OWUI-A10: 4-tier path-hierarchical memory recall ranks exact > child > parent > sibling", () => {
    expect(pathRank("/workspace/effuse", "/workspace/effuse")).toBe(100)
    expect(pathRank("/workspace/effuse", "/workspace/effuse/security")).toBeGreaterThan(
      pathRank("/workspace/effuse", "/workspace")
    )
    expect(pathRank("/workspace/effuse", "/workspace")).toBeGreaterThan(
      pathRank("/workspace/effuse", "/workspace/other")
    )
    expect(pathRank("/workspace/effuse", "/unrelated/path")).toBe(0)

    const recalled = recallHierarchicalMemories(
      [
        {
          id: "m1",
          path: "/preferences/theme",
          scope: "account",
          kind: "user",
          content: "Darklit v2",
          updatedAtIso: "2026-12-26T00:00:00Z"
        },
        {
          id: "m2",
          path: "/workspace/effuse/security",
          scope: "folder",
          kind: "context",
          content: "HTTP 428 ECDSA binding",
          updatedAtIso: "2026-12-26T00:00:00Z"
        }
      ],
      { query: "Tell me about /workspace/effuse binding" }
    )
    expect(recalled.userMemories.length).toBe(1)
    expect(recalled.folderMemories.length).toBe(1)
    expect(recalled.formattedContext).toContain("Darklit v2")
  })

  it("OWUI-04: BM25 deferred tool search short-circuits exact names and splits camelCase", () => {
    const exact = rankDeferredTools("kb_exec", DEFERRED_TOOL_CATALOG, 3)
    expect(exact[0]?.tool.name).toBe("kb_exec")
    expect(exact[0]?.exactMatch).toBe(true)

    const semantic = rankDeferredTools("posix shell grep files", DEFERRED_TOOL_CATALOG, 3)
    expect(semantic[0]?.tool.name).toBe("kb_exec")
  })

  it("OWUI-A6: StreamReplayRegistry coalesces adjacent text deltas with zero DB writes", () => {
    const reg = new StreamReplayRegistry()
    reg.createRun({ runId: "r1", chatId: "c1", messageId: "m1", modelId: "local/workspace-sim" })
    for (let i = 0; i < 120; i++) {
      reg.appendText("r1", "a")
    }
    const snap = reg.snapshot("r1")
    expect(snap?.content.length).toBe(120)
    expect(snap?.seq).toBe(120)

    const compacted = coalesceAdjacentTextDeltas([
      { seq: 1, kind: "text", delta: "hel" },
      { seq: 2, kind: "text", delta: "lo" },
      { seq: 3, kind: "status", status: "done" }
    ])
    expect(compacted.length).toBe(2)
    expect(compacted[0]?.kind === "text" ? compacted[0].delta : "").toBe("hello")
  })

  it("OWUI-A4: Code-first automations consume 0 tokens when prompt is null and reject host escapes", () => {
    const bad = validateAutomationScript(`process.exit(1)`)
    expect(bad.ok).toBe(false)

    const dynamicTool = validateAutomationScript(`const x = "kb_exec"; callTool(x, {});`)
    expect(dynamicTool.ok).toBe(false)

    const silent = runSandboxedAutomation({
      script: `const r = callTool("kb_exec", { command: "ls /" }); log(r.ok); return { state: { n: (state.n || 0) + 1 }, prompt: null };`,
      state: { n: 2 },
      toolInvoker: () => ({ ok: true })
    })
    expect(silent.ok).toBe(true)
    expect(silent.status).toBe("silent")
    expect(silent.prompt).toBeNull()
    expect(silent.nextState["n"]).toBe(3)

    const escalated = runSandboxedAutomation({
      script: `return { state: { alert: true }, prompt: "Investigate alert" };`,
      state: {},
      toolInvoker: () => null
    })
    expect(escalated.status).toBe("escalated")
    expect(escalated.prompt).toBe("Investigate alert")
  })

  it("OWUI-A9: Artifact view tokens expire cleanly and emit server-derived closed CSP + one-shot nonce", () => {
    const secret = "test-secret"
    const minted = mintArtifactViewToken(secret, {
      artifactId: "art_1",
      version: 2,
      nowMs: 1_000_000,
      ttlMs: 10_000
    })
    expect(verifyArtifactViewToken(secret, minted.token, 1_005_000)?.artifactId).toBe("art_1")
    expect(verifyArtifactViewToken(secret, minted.token, 1_020_000)).toBeNull()

    const csp = buildClosedArtifactCsp()
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("base-uri 'none'")
    expect(csp).toContain("form-action 'none'")

    const doc = renderSandboxedArtifactDocument({
      html: "<div>ok</div>",
      initialStateJson: JSON.stringify({ checks: 1 }),
      nonce: minted.nonce
    })
    expect(doc).toContain("if (bound) return;")
    expect(doc).toContain(minted.nonce)
  })

  it("SSR + X-Effuse visits + Precognition + Detached Chat Runs + LiveQuery WebSocket E2E", async () => {
    const webui = await Effect.runPromise(createEffuseWebuiApp({ dbPath: ":memory:" }))
    const handler = webui.app.toWebHandler()

    // 1. Health probe
    const up = await handler(new Request("http://127.0.0.1/up"))
    expect(up.status).toBe(200)

    // 2. Full SSR HTML with embedded __EFFUSE_PAGE__ envelope & Darklit theme
    const ssr = await handler(new Request("http://127.0.0.1/"))
    expect(ssr.status).toBe(200)
    const html = await ssr.text()
    expect(html).toContain("Effuse Workspace")
    expect(html).toContain("ew-shell")
    expect(html).toContain("ew-composer-pill")
    const envelope = readEmbeddedEffusePage(html)
    expect(envelope._tag).toBe("Some")

    // 3. X-Effuse JSON visit
    const visit = await handler(
      new Request("http://127.0.0.1/knowledge", {
        headers: { "X-Effuse": "true", "X-Effuse-Version": "effuse-webui-v2" }
      })
    )
    expect(visit.status).toBe(200)
    const visitJson = (await visit.json()) as { readonly component: string; readonly props: { readonly view: string } }
    expect(visitJson.component).toBe("EffuseWebuiApp")
    expect(visitJson.props.view).toBe("knowledge")

    // 4. Schema Precognition on /api/knowledge (204 valid, 422 invalid — 0 DB writes!)
    const precogBad = await handler(
      new Request("http://127.0.0.1/api/knowledge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "path"
        },
        body: JSON.stringify({ path: "bad path!!", title: "T", content: "C" })
      })
    )
    expect(precogBad.status).toBe(422)

    const precogGood = await handler(
      new Request("http://127.0.0.1/api/knowledge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Precognition: "true",
          "Precognition-Validate-Only": "path"
        },
        body: JSON.stringify({ path: "/notes/ok.md", title: "T", content: "C" })
      })
    )
    expect(precogGood.status).toBe(204)

    // 5. Detached chat run executes real kb_exec + recall_memory tools and persists final message
    const createdChat = await handler(
      new Request("http://127.0.0.1/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId: "local/workspace-sim" })
      })
    )
    expect(createdChat.status).toBe(201)
    const { chat } = (await createdChat.json()) as { readonly chat: { readonly id: string } }

    const runResp = await handler(
      new Request(`http://127.0.0.1/api/chats/${chat.id}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Check darklit theme rules", modelId: "local/workspace-sim" })
      })
    )
    expect(runResp.status).toBe(202)

    // Wait briefly for detached background fiber to finish and write final assistant message
    let finalAssistant: { readonly status: string; readonly content: string; readonly steps: ReadonlyArray<unknown> } | undefined
    for (let attempt = 0; attempt < 40; attempt++) {
      const check = await handler(new Request(`http://127.0.0.1/api/chats/${chat.id}`))
      const body = (await check.json()) as {
        readonly messages: ReadonlyArray<{ readonly role: string; readonly status: string; readonly content: string; readonly steps: ReadonlyArray<unknown> }>
      }
      const asst = body.messages.find((m) => m.role === "assistant")
      if (asst && asst.status === "done") {
        finalAssistant = asst
        break
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(finalAssistant?.status).toBe("done")
    expect(finalAssistant?.steps.length).toBeGreaterThanOrEqual(2)
    expect(finalAssistant?.content).toContain("Darklit")
  })

  it("OWUI-A1: Web Crypto ECDSA P-256 Session Binding (HTTP 428 challenge) & Atomic Refresh-Replay Kill Switch", async () => {
    const webui = await Effect.runPromise(createEffuseWebuiApp({ dbPath: ":memory:" }))
    const handler = webui.app.toWebHandler()

    // 1. Login over proxied HTTPS sets HttpOnly + Secure cookies and X-Effuse-Session-Binding: required
    const loginResp = await handler(
      new Request("https://workspace.openagents.com/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https" },
        body: JSON.stringify({ userLabel: "chris" })
      })
    )
    expect(loginResp.status).toBe(200)
    expect(loginResp.headers.get(SESSION_BINDING_HEADER)).toBe("required")
    const setCookies = loginResp.headers.getSetCookie()
    expect(setCookies.some((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`) && c.includes("HttpOnly") && c.includes("Secure"))).toBe(true)
    expect(setCookies.some((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`) && c.includes("Path=/api/auth"))).toBe(true)

    const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ")

    // 2. Generate real ECDSA P-256 keypair (matching browser Web Crypto IEEE P1363 format) and bind
    const keyPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    const spkiB64 = keyPair.publicKey.export({ type: "spki", format: "der" }).toString("base64url")

    const chalResp = await handler(
      new Request("https://workspace.openagents.com/api/auth/challenge", {
        method: "POST",
        headers: { Cookie: cookieHeader }
      })
    )
    expect(chalResp.status).toBe(200)
    const { challenge: bindChallenge } = (await chalResp.json()) as { readonly challenge: string }
    const bindSig = crypto
      .sign("sha256", Buffer.from(bindChallenge, "utf8"), {
        key: keyPair.privateKey,
        dsaEncoding: "ieee-p1363"
      })
      .toString("base64url")

    const bindResp = await handler(
      new Request("https://workspace.openagents.com/api/auth/bind", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ publicKeySpki: spkiB64, challenge: bindChallenge, signature: bindSig })
      })
    )
    expect(bindResp.status).toBe(200)
    const boundData = (await bindResp.json()) as { readonly session: { readonly bound: boolean; readonly deviceKeyFingerprint: string } }
    expect(boundData.session.bound).toBe(true)
    expect(boundData.session.deviceKeyFingerprint).toMatch(/^[a-f0-9]{8}:[a-f0-9]{8}$/)

    // 3. Refresh without signature returns HTTP 428 Precondition Required with HMAC challenge
    const r428 = await handler(
      new Request("https://workspace.openagents.com/api/auth/refresh", {
        method: "POST",
        headers: { Cookie: cookieHeader }
      })
    )
    expect(r428.status).toBe(428)
    const { challenge: refreshChal } = (await r428.json()) as { readonly challenge: string }

    // 4. Sign the 428 challenge -> atomic refresh rotation succeeds!
    const refreshSig = crypto
      .sign("sha256", Buffer.from(refreshChal, "utf8"), {
        key: keyPair.privateKey,
        dsaEncoding: "ieee-p1363"
      })
      .toString("base64url")

    const r200 = await handler(
      new Request("https://workspace.openagents.com/api/auth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ challenge: refreshChal, signature: refreshSig })
      })
    )
    expect(r200.status).toBe(200)
    const rotData = (await r200.json()) as { readonly session: { readonly rotationCount: number } }
    expect(rotData.session.rotationCount).toBe(1)

    // 5. Simulate stale token replay -> atomic kill-switch revokes entire session!
    const replayResp = await handler(
      new Request("https://workspace.openagents.com/api/auth/simulate-replay", {
        method: "POST",
        headers: { Cookie: cookieHeader }
      })
    )
    expect(replayResp.status).toBe(200)
    const replayData = (await replayResp.json()) as {
      readonly outcome: string
      readonly session: { readonly status: string; readonly replayBlockedCount: number }
    }
    expect(replayData.outcome).toBe("replay_revoked")
    expect(replayData.session.status).toBe("revoked")
    expect(replayData.session.replayBlockedCount).toBe(1)
  })

  it("Live RFC 6455 WebSocket + afterCommit LiveQuery pushes workspace updates on mutation", async () => {
    const webui = await Effect.runPromise(createEffuseWebuiApp({ dbPath: ":memory:" }))
    const running = await Effect.runPromise(
      webui.app.listen({ host: "127.0.0.1", port: 0 })
    )
    try {
      expect(running.wsUrl).toBeDefined()
      const client = createEffuseLiveClient({ url: running.wsUrl! })
      await client.connect()

      const snapshots: Array<{ readonly version: number; readonly chatCount: number }> = []
      const unsub = client.watchQuery<{ readonly chats: ReadonlyArray<unknown> }>(
        "workspace.summary",
        {},
        {
          onSnapshot: (snap) => {
            snapshots.push({ version: snap.version, chatCount: snap.data.chats.length })
          }
        }
      )

      // Wait for initial snapshot
      for (let i = 0; i < 40 && snapshots.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(snapshots.length).toBeGreaterThanOrEqual(1)
      const initialCount = snapshots[0]!.chatCount

      // Create a new chat over HTTP -> afterCommit LiveQuery should push v2 automatically!
      const createRes = await fetch(`${running.url}/api/chats`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Live query test", modelId: "local/workspace-sim" })
      })
      expect(createRes.status).toBe(201)

      for (let i = 0; i < 50 && snapshots.length < 2; i++) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(snapshots.length).toBeGreaterThanOrEqual(2)
      expect(snapshots[snapshots.length - 1]!.chatCount).toBe(initialCount + 1)

      unsub()
      client.close()
    } finally {
      await running.closePromise()
    }
  })

  it("Open WebUI v2: Arena 2-model parallel runs, search, folders, fork, compact, export", async () => {
    const webui = await Effect.runPromise(createEffuseWebuiApp({ dbPath: ":memory:" }))
    const handler = webui.app.toWebHandler()

    // Create folder & chat inside it with compareModelId (Arena mode)
    const folderResp = await handler(
      new Request("http://127.0.0.1/api/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Benchmarks" })
      })
    )
    expect(folderResp.status).toBe(201)
    const { folder } = (await folderResp.json()) as { readonly folder: { readonly id: string } }

    const chatResp = await handler(
      new Request("http://127.0.0.1/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Arena Roofline Compare",
          modelId: "local/workspace-sim",
          folderId: folder.id
        })
      })
    )
    expect(chatResp.status).toBe(201)
    const { chat } = (await chatResp.json()) as { readonly chat: { readonly id: string } }

    // Search chats by title
    const searchResp = await handler(new Request("http://127.0.0.1/api/chats?q=Roofline"))
    const searchJson = (await searchResp.json()) as { readonly chats: ReadonlyArray<{ readonly id: string }> }
    expect(searchJson.chats.some((c) => c.id === chat.id)).toBe(true)

    // Dispatch parallel 2-model Arena turn
    const runResp = await handler(
      new Request(`http://127.0.0.1/api/chats/${chat.id}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Compare Effuse runtime architecture",
          modelId: "local/workspace-sim",
          compareModelId: "preset:effuse-architect",
          permissionMode: "allow-all"
        })
      })
    )
    expect(runResp.status).toBe(202)
    const runJson = (await runResp.json()) as {
      readonly runIds: ReadonlyArray<string>
      readonly messages: ReadonlyArray<{ readonly id: string; readonly role: string }>
    }
    expect(runJson.runIds.length).toBe(2)
    expect(runJson.messages.filter((m) => m.role === "assistant").length).toBe(2)

    // Wait for both detached Arena runs to complete
    let messages: ReadonlyArray<{ readonly id: string; readonly role: string; readonly status: string }> = []
    for (let i = 0; i < 60; i++) {
      const mResp = await handler(new Request(`http://127.0.0.1/api/chats/${chat.id}`))
      const mJson = (await mResp.json()) as { readonly messages: typeof messages }
      messages = mJson.messages
      const doneAsst = messages.filter((m) => m.role === "assistant" && m.status === "done")
      if (doneAsst.length >= 2) break
      await new Promise((r) => setTimeout(r, 25))
    }
    const doneAsst = messages.filter((m) => m.role === "assistant" && m.status === "done")
    expect(doneAsst.length).toBe(2)

    // Fork chat at first assistant message
    const forkResp = await handler(
      new Request(`http://127.0.0.1/api/chats/${chat.id}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId: doneAsst[0]!.id })
      })
    )
    expect(forkResp.status).toBe(201)
    const forkJson = (await forkResp.json()) as { readonly chat: { readonly id: string; readonly title: string } }
    expect(forkJson.chat.title).toContain("(fork)")

    // Compact chat history
    const compactResp = await handler(
      new Request(`http://127.0.0.1/api/chats/${chat.id}/compact`, { method: "POST" })
    )
    expect(compactResp.status).toBe(200)
    const compactJson = (await compactResp.json()) as { readonly summary: { readonly isCompaction: boolean } }
    expect(compactJson.summary.isCompaction).toBe(true)

    // Markdown export
    const exportResp = await handler(new Request(`http://127.0.0.1/api/chats/${chat.id}/export`))
    expect(exportResp.status).toBe(200)
    const md = await exportResp.text()
    expect(md).toContain("# Arena Roofline Compare")
  })

  it("Open WebUI v2: Default-ON VM Workspace Tool sandbox, Notes, Canvas live peer merge, Channels, Connections", async () => {
    const webui = await Effect.runPromise(createEffuseWebuiApp({ dbPath: ":memory:" }))
    const handler = webui.app.toWebHandler()

    // 1. Run seeded ga_cost_calc tool inside default-ON VM sandbox
    const testResp = await handler(
      new Request("http://127.0.0.1/api/tools/ga_cost_calc/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "neon", inputTokens: 1_000_000, outputTokens: 100_000 })
      })
    )
    expect(testResp.status).toBe(200)
    const testJson = (await testResp.json()) as {
      readonly result: { readonly ok: boolean; readonly output: { readonly usd: number } }
    }
    expect(testJson.result.ok).toBe(true)
    expect(testJson.result.output.usd).toBe(4.5)

    // 2. Reject forbidden host escape in Workspace Tool creation
    const escapeToolResp = await handler(
      new Request("http://127.0.0.1/api/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "bad_tool",
          name: "Bad",
          description: "Tries to escape VM",
          script: "function run() { return process.env; }",
          valvesJson: "{}"
        })
      })
    )
    expect(escapeToolResp.status).toBe(201)
    const runBad = await handler(
      new Request("http://127.0.0.1/api/tools/bad_tool/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      })
    )
    const runBadJson = (await runBad.json()) as { readonly result: { readonly ok: boolean; readonly error: string } }
    expect(runBadJson.result.ok).toBe(false)
    expect(runBadJson.result.error).toContain("process")

    // 3. Upsert Note + Live Canvas AI-as-peer merge
    const noteResp = await handler(
      new Request("http://127.0.0.1/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Release Notes", markdown: "# v2\n\nAll green." })
      })
    )
    expect(noteResp.status).toBe(201)

    const canvasResp = await handler(
      new Request("http://127.0.0.1/api/canvases/cnv_main/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          addNodes: [{ id: "n_ai_1", label: "VM Sandbox", kind: "tool", x: 520, y: 120, body: "250ms timeout" }],
          addEdges: [{ id: "e_ai_1", from: "n2", to: "n_ai_1", label: "runs" }]
        })
      })
    )
    expect(canvasResp.status).toBe(200)
    const canvasJson = (await canvasResp.json()) as {
      readonly canvas: { readonly nodes: ReadonlyArray<{ readonly id: string }>; readonly version: number }
    }
    expect(canvasJson.canvas.nodes.some((n) => n.id === "n_ai_1")).toBe(true)
    expect(canvasJson.canvas.version).toBeGreaterThanOrEqual(2)

    // 4. Channels + @assistant live reply
    const chResp = await handler(
      new Request("http://127.0.0.1/api/channels/chn_general/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "@assistant status" })
      })
    )
    expect(chResp.status).toBe(201)
    const chJson = (await chResp.json()) as { readonly channelMessages: ReadonlyArray<{ readonly role: string }> }
    expect(chJson.channelMessages.some((m) => m.role === "assistant")).toBe(true)

    // 5. Connections per-key SQLite config (never echoes raw secret back!)
    const connResp = await handler(
      new Request("http://127.0.0.1/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          openagentsApiBase: "https://openagents.com/api/v1",
          openagentsApiKey: "oa_test_secret_1234567890",
          deferredToolSearch: true
        })
      })
    )
    expect(connResp.status).toBe(200)
    const connText = await connResp.text()
    expect(connText).not.toContain("oa_test_secret_1234567890")
    const connJson = JSON.parse(connText) as {
      readonly connections: { readonly openagentsKeyConfigured: boolean }
      readonly models: ReadonlyArray<{ readonly id: string }>
    }
    expect(connJson.connections.openagentsKeyConfigured).toBe(true)
    expect(connJson.models.every((m) => !m.id.toLowerCase().includes("anthropic"))).toBe(true)
  })
})
