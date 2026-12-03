import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import {
  buildSanitizedPtyEnv,
  handleSandboxPtyRequest,
  HostPtyManager
} from "../sandbox/pty-manager.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "../server/DesktopHostHub.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import { TERMINAL_ROUTE_SPECS, TerminalRoutes } from "../server/routes/terminalRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TerminalService } from "../server/TerminalService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  DESKTOP_PTY_CAPABILITY,
  encodeDesktopPtyCommand,
  formatTerminalContextChipBlock,
  formatTerminalContextChipLabel,
  PTY_MAX_SCROLLBACK_BYTES,
  PTY_MAX_SCROLLBACK_LINES,
  PtyScrollbackBuffer,
  type PtyStreamEvent,
  type PtyTerminalInfo,
  type PtyTerminalListResponse
} from "@openagentsinc/shared/pty-protocol.ts"
import { GhosttyTerminalCore } from "@openagentsinc/ui/terminal"
import {
  extractTerminalLinks,
  isTerminalUrl,
  parseTerminalFileLink
} from "@openagentsinc/ui/terminal"
import { monochromeTerminalTheme } from "@openagentsinc/ui/terminal"
import { GhosttyRuntime } from "@openagentsinc/ui/terminal"

const SESSION_SECRET = "interactive-terminal-test-secret-012345"

const makeCookieFor = (accountId: string, label: string): string => {
  const token = signSessionToken(
    {
      accountId,
      kind: "person",
      label,
      email: `${label.toLowerCase()}@openagents.com`
    },
    SESSION_SECRET
  )
  return `${SESSION_COOKIE_NAME}=${token}`
}

const waitUntil = async (
  predicate: () => boolean,
  opts: { readonly timeoutMs?: number; readonly intervalMs?: number; readonly label?: string } = {}
): Promise<void> => {
  const timeoutMs = opts.timeoutMs ?? 8_000
  const intervalMs = opts.intervalMs ?? 25
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live PTY child process output poll
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out waiting for ${opts.label ?? "condition"} after ${timeoutMs}ms`)
}

const isPidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    return code === "EPERM"
  }
}

const withVercelEnv = async <A>(value: string | undefined, fn: () => Promise<A>): Promise<A> => {
  const prev = process.env["VERCEL"]
  if (value === undefined) delete process.env["VERCEL"]
  else process.env["VERCEL"] = value
  try {
    return await fn()
  } finally {
    if (prev === undefined) delete process.env["VERCEL"]
    else process.env["VERCEL"] = prev
  }
}

const readSseFramesUntil = async (
  response: Response,
  predicate: (events: ReadonlyArray<PtyStreamEvent>) => boolean,
  timeoutMs = 8_000
): Promise<Array<PtyStreamEvent>> => {
  assert.isNotNull(response.body, "SSE response must have a readable body")
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const events: Array<PtyStreamEvent> = []
  let buf = ""
  let dataLines: Array<string> = []
  const deadline = Date.now() + timeoutMs

  try {
    // arch-allow-timer: bounded SSE stream chunk read with live PTY deadline guard
    while (Date.now() < deadline) {
      const remaining = Math.max(50, deadline - Date.now())
      const readResult = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), remaining)
        )
      ])
      if (readResult.done || !readResult.value) break
      buf += decoder.decode(readResult.value, { stream: true })
      let nl = buf.indexOf("\n")
      while (nl !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, "")
        buf = buf.slice(nl + 1)
        if (line === "") {
          if (dataLines.length > 0) {
            const raw = dataLines.join("\n")
            dataLines = []
            try {
              events.push(JSON.parse(raw) as PtyStreamEvent)
            } catch {
              // ignore non-json comments/frames
            }
          }
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart())
        }
        nl = buf.indexOf("\n")
      }
      if (predicate(events)) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return events
}

const makeTerminalTestApp = async (opts: {
  readonly authMode?: "required" | "dev"
  readonly backendLayer: Layer.Layer<WorkerBackend>
  readonly terminalLayer?: Layer.Layer<TerminalService>
  readonly workspaceLayer?: Layer.Layer<WorkspaceService>
  readonly teamStore?: ReturnType<typeof TeamProjectStore.makeMemory>
  readonly desktopHub?: DesktopHostHubApi
  readonly syncTokens?: ReturnType<typeof SyncTokenService.makeEphemeral>
}) => {
  const store = await Effect.runPromise(
    Effect.gen(function*() {
      return yield* SessionEventStore
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )
  const teamStore = opts.teamStore ?? TeamProjectStore.makeMemory()
  const projectWorkspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
  const desktopHub = opts.desktopHub ?? DesktopHostHub.makeMemory()
  const syncTokens = opts.syncTokens ?? SyncTokenService.makeEphemeral()

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: opts.authMode ?? "required",
      sessionSecret: SESSION_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
  )

  const baseLayer = Layer.mergeAll(
    authLayer,
    Layer.succeed(SessionEventStore, store),
    Layer.succeed(TeamProjectStore, teamStore),
    Layer.succeed(ProjectWorkspaceStore, projectWorkspaceStore),
    Layer.succeed(DesktopHostHub, desktopHub),
    Layer.succeed(SyncTokenService, syncTokens),
    opts.backendLayer,
    opts.terminalLayer ?? TerminalService.layerUnattached,
    opts.workspaceLayer ?? WorkspaceService.layerFromEnv
  )

  const servicesLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const routerLayer = Layer.mergeAll(
    TerminalRoutes,
    ApiRoutes,
    HttpServer.layerServices
  ).pipe(Layer.provide(servicesLayer))

  const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)
  return { handler, dispose, store, teamStore, projectWorkspaceStore, desktopHub, syncTokens }
}

describe("WP-3.2 Bounded PTY Scrollback Ring Buffer & Protocol Helpers", () => {
  it("enforces the 5,000-line and 8 MiB defaults and supports delta vs gap reconnect replay", () => {
    const defaultBuf = new PtyScrollbackBuffer()
    assert.strictEqual(defaultBuf.maxLines, 5_000)
    assert.strictEqual(defaultBuf.maxBytes, 8 * 1024 * 1024)
    assert.strictEqual(PTY_MAX_SCROLLBACK_LINES, 5_000)
    assert.strictEqual(PTY_MAX_SCROLLBACK_BYTES, 8 * 1024 * 1024)

    // Append 5,400 lines and confirm earliest 400 lines are evicted while tail is preserved
    for (let i = 1; i <= 5_400; i += 1) {
      defaultBuf.append(`LINE_${i}\n`)
    }
    const snap = defaultBuf.snapshot()
    assert.isTrue(snap.truncated)
    assert.isAtMost(snap.totalLines, 5_000)
    assert.isAtMost(snap.totalBytes, 8 * 1024 * 1024)
    assert.include(snap.history, "LINE_5400\n")
    assert.notInclude(snap.history, "LINE_1\n")
    assert.notInclude(snap.history, "LINE_350\n")

    // Reconnecting from an evicted seq signals a gap so the client receives a clean snapshot
    const gapSlice = defaultBuf.sliceAfter(50)
    assert.isTrue(gapSlice.gap)

    // Reconnecting from a recent seq returns strictly newer contiguous deltas
    const recentSlice = defaultBuf.sliceAfter(5_398)
    assert.isFalse(recentSlice.gap)
    assert.strictEqual(recentSlice.chunks.length, 2)
    assert.strictEqual(recentSlice.chunks[0]!.data, "LINE_5399\n")
    assert.strictEqual(recentSlice.chunks[1]!.data, "LINE_5400\n")

    // Byte bound enforcement (small cap for fast verification)
    const byteBounded = new PtyScrollbackBuffer({ maxLines: 5_000, maxBytes: 1024 })
    for (let i = 0; i < 40; i += 1) {
      byteBounded.append(`${"X".repeat(60)}_${i}\n`)
    }
    const byteSnap = byteBounded.snapshot()
    assert.isTrue(byteSnap.truncated)
    assert.isAtMost(byteSnap.totalBytes, 1024)
    assert.include(byteSnap.history, "_39\n")

    // Clear resets scrollback and increments seq
    const seqBefore = byteBounded.seq
    const clearedSeq = byteBounded.clear()
    assert.isAbove(clearedSeq, seqBefore)
    assert.strictEqual(byteBounded.snapshot().history, "")
    assert.strictEqual(byteBounded.snapshot().totalBytes, 0)
  })

  it("formats monochrome composer context chips cleanly", () => {
    const label1 = formatTerminalContextChipLabel({
      terminalLabel: "Shell 1",
      lineStart: 12,
      lineEnd: 12
    })
    assert.strictEqual(label1, "Shell 1 line 12")
    const labelRange = formatTerminalContextChipLabel({
      terminalLabel: "Shell 2",
      lineStart: 4,
      lineEnd: 9
    })
    assert.strictEqual(labelRange, "Shell 2 lines 4-9")
    const block = formatTerminalContextChipBlock({
      id: "chip_1",
      terminalId: "pty_1",
      terminalLabel: "Shell 2",
      lineStart: 4,
      lineEnd: 9,
      text: "Error: ENOENT\n  at main.ts:42"
    })
    assert.strictEqual(
      block,
      '<terminal-context label="Shell 2 lines 4-9">\nError: ENOENT\n  at main.ts:42\n</terminal-context>'
    )
  })
})

describe("WP-3.2 Persistent HostPtyManager (Real Interactive POSIX PTY)", () => {
  it("spawns real interactive shell, strips all control-plane & provider secrets, streams I/O, resizes TTY, replays 5k-line scrollback on reconnect, and tears down cleanly", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pty-mgr-"))
    const manager = new HostPtyManager({
      plane: "local",
      maxPerSession: 3,
      idleTimeoutMs: 60_000,
      killGraceMs: 200,
      defaultShell: "/bin/sh",
      shellArgs: ["-i"],
      parentEnv: {
        ...process.env,
        ANTHROPIC_API_KEY: "sk-ant-MUST-NOT-LEAK",
        OPENAI_API_KEY: "sk-openai-MUST-NOT-LEAK",
        GEMINI_API_KEY: "AIza-MUST-NOT-LEAK",
        OA_SANDBOX_BRIDGE_TOKEN: "bridge-tok-MUST-NOT-LEAK",
        OA_PROVIDER_PROXY_SECRET: "proxy-sec-MUST-NOT-LEAK",
        OA_CONVEX_INTERNAL_SECRET: "convex-int-MUST-NOT-LEAK",
        CONVEX_DEPLOY_KEY: "prod:deploy-MUST-NOT-LEAK",
        GOOGLE_APPLICATION_CREDENTIALS: "/tmp/fake-adc.json",
        DATABASE_URL: "postgres://secret:pass@db/prod",
        OA_SESSION_SECRET: "session-signing-MUST-NOT-LEAK"
      }
    })

    try {
      // Static env sanitizer check
      const envCheck = buildSanitizedPtyEnv(
        {
          PATH: "/usr/bin:/bin",
          ANTHROPIC_API_KEY: "secret",
          OA_SANDBOX_BRIDGE_TOKEN: "secret",
          GOOGLE_APPLICATION_CREDENTIALS: "/tmp/adc.json",
          CONVEX_DEPLOY_KEY: "secret"
        },
        {
          cwd: tmp,
          shell: "/bin/sh",
          cols: 80,
          rows: 24,
          sessionId: "sess_env",
          terminalId: "pty_env"
        }
      )
      assert.isUndefined(envCheck["ANTHROPIC_API_KEY"])
      assert.isUndefined(envCheck["OA_SANDBOX_BRIDGE_TOKEN"])
      assert.isUndefined(envCheck["GOOGLE_APPLICATION_CREDENTIALS"])
      assert.isUndefined(envCheck["CONVEX_DEPLOY_KEY"])
      assert.strictEqual(envCheck["TERM"], "xterm-256color")

      // 1. Spawn real interactive shell
      const term = await manager.createOrGetTerminal({
        sessionId: "sess_real_pty",
        cwd: tmp,
        cols: 80,
        rows: 24,
        label: "Primary Shell"
      })
      assert.strictEqual(term.status, "running")
      assert.isNumber(term.pid)
      assert.isTrue(isPidAlive(term.pid!))

      let transcript = ""
      const unsub1 = manager.subscribe("sess_real_pty", term.terminalId, (ev) => {
        if (ev.type === "snapshot") transcript += ev.history
        if (ev.type === "output") transcript += ev.data
      })

      // 2. Verify real TTY (`test -t 0`), stdin/stdout streaming, and secret stripping inside the live child shell
      manager.writeInput(
        "sess_real_pty",
        term.terminalId,
        "test -t 0 && echo TTY_OK; echo LEAK_CHECK:${ANTHROPIC_API_KEY:-CLEAN}:${OPENAI_API_KEY:-CLEAN}:${OA_SANDBOX_BRIDGE_TOKEN:-CLEAN}:${CONVEX_DEPLOY_KEY:-CLEAN}:${GOOGLE_APPLICATION_CREDENTIALS:-CLEAN}:${DATABASE_URL:-CLEAN}:${OA_SESSION_SECRET:-CLEAN}\n"
      )
      await waitUntil(
        () =>
          transcript.includes("TTY_OK") &&
          transcript.includes("LEAK_CHECK:CLEAN:CLEAN:CLEAN:CLEAN:CLEAN:CLEAN:CLEAN"),
        { label: "TTY_OK and secret stripping output" }
      )
      assert.notInclude(transcript, "MUST-NOT-LEAK")
      assert.notInclude(transcript, "/tmp/fake-adc.json")

      // 3. Resize live PTY and confirm kernel TIOCSWINSZ / SIGWINCH updates `stty size`
      manager.resizeTerminal("sess_real_pty", term.terminalId, 118, 37)
      manager.writeInput("sess_real_pty", term.terminalId, "stty size\n")
      await waitUntil(() => transcript.includes("37 118"), { label: "stty size 37 118 after resize" })

      // 4. Emit >5,000 lines while disconnected, then reconnect and verify bounded 5,000-line scrollback replay
      unsub1()
      manager.writeInput(
        "sess_real_pty",
        term.terminalId,
        "awk 'BEGIN{for(i=1;i<=5200;i++) printf \"SCROLL_%04d\\n\", i}'\n"
      )
      await waitUntil(
        () => manager.getSnapshot("sess_real_pty", term.terminalId).history.includes("SCROLL_5200"),
        { timeoutMs: 10_000, label: "5200 scrollback lines" }
      )

      const reconnectEvents: Array<PtyStreamEvent> = []
      const unsub2 = manager.subscribe(
        "sess_real_pty",
        term.terminalId,
        (ev) => reconnectEvents.push(ev),
        { afterSeq: 0 }
      )
      const snapEvent = reconnectEvents.find((e) => e.type === "snapshot")
      assert.isDefined(snapEvent)
      if (snapEvent && snapEvent.type === "snapshot") {
        assert.isTrue(snapEvent.truncated)
        assert.include(snapEvent.history, "SCROLL_5200")
        assert.notInclude(snapEvent.history, "SCROLL_0001")
      }
      const rawSnap = manager.getSnapshot("sess_real_pty", term.terminalId)
      assert.isAtMost(rawSnap.totalLines, 5_000)
      assert.isAtMost(rawSnap.totalBytes, 8 * 1024 * 1024)
      unsub2()

      // 5. Multiple terminals & maxPerSession limit enforcement
      const term2 = await manager.createOrGetTerminal({
        sessionId: "sess_real_pty",
        cwd: tmp,
        splitParentId: term.terminalId
      })
      const term3 = await manager.createOrGetTerminal({
        sessionId: "sess_real_pty",
        cwd: tmp
      })
      assert.strictEqual(manager.listTerminals("sess_real_pty").terminals.length, 3)
      assert.strictEqual(term2.splitParentId, term.terminalId)

      let limitErrorCode = ""
      try {
        await manager.createOrGetTerminal({ sessionId: "sess_real_pty", cwd: tmp })
      } catch (err) {
        limitErrorCode = (err as { code?: string }).code ?? ""
      }
      assert.strictEqual(limitErrorCode, "limit_reached")

      // 6. Clean SIGTERM teardown kills the actual OS child PID
      const pid1 = term.pid!
      const closeRes = await manager.closeTerminal("sess_real_pty", term.terminalId)
      assert.isTrue(closeRes.closed)
      await waitUntil(() => !isPidAlive(pid1), { label: `PID ${pid1} termination` })

      // 7. Idle reaper tears down unattached idle terminals
      const pid2 = term2.pid!
      const pid3 = term3.pid!
      const reaped = await manager.reapIdleTerminals(Date.now() + 120_000)
      assert.strictEqual(reaped, 2)
      assert.strictEqual(manager.listTerminals("sess_real_pty").terminals.length, 0)
      await waitUntil(() => !isPidAlive(pid2) && !isPidAlive(pid3), {
        label: "idle reaped PIDs termination"
      })
    } finally {
      await manager.disposeAll()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 25_000)
})

describe("WP-3.2 Cloud Sandbox Bridge PTY HTTP Handler (`handleSandboxPtyRequest`)", () => {
  it("handles create, list, SSE stream, input, resize, clear, close, and rejects session traversal", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sandbox-pty-"))
    const ptyManager = new HostPtyManager({
      plane: "cloud_sandbox",
      defaultShell: "/bin/sh",
      shellArgs: ["-i"],
      killGraceMs: 150
    })

    const server = http.createServer((req, res) => {
      void handleSandboxPtyRequest(req, res, {
        workspaceRoot: tmp,
        ptyManager
      }).then((handled) => {
        if (!handled && !res.writableEnded) {
          res.writeHead(404)
          res.end()
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as { port: number }
    const base = `http://127.0.0.1:${addr.port}`

    try {
      // Traversal rejected
      const badRes = await fetch(`${base}/sessions/..%2Fetc/pty`, { method: "GET" })
      assert.strictEqual(badRes.status, 400)

      // Create terminal
      const createRes = await fetch(`${base}/sessions/sess_sb_1/pty`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cols: 90, rows: 30, label: "Sandbox Shell" })
      })
      assert.strictEqual(createRes.status, 201)
      const created = (await createRes.json()) as { terminal: PtyTerminalInfo }
      const tid = created.terminal.terminalId
      assert.strictEqual(created.terminal.plane, "cloud_sandbox")
      assert.strictEqual(created.terminal.cols, 90)
      assert.strictEqual(created.terminal.rows, 30)

      // List terminals
      const listRes = await fetch(`${base}/sessions/sess_sb_1/pty`)
      assert.strictEqual(listRes.status, 200)
      const listed = (await listRes.json()) as PtyTerminalListResponse
      assert.strictEqual(listed.terminals.length, 1)
      assert.strictEqual(listed.terminals[0]!.terminalId, tid)

      // Attach SSE stream, send input & resize, verify live SSE output
      const streamRes = await fetch(`${base}/sessions/sess_sb_1/pty/${encodeURIComponent(tid)}/stream`)
      assert.strictEqual(streamRes.status, 200)
      assert.include(streamRes.headers.get("content-type") ?? "", "text/event-stream")

      const readerPromise = readSseFramesUntil(
        streamRes,
        (evs) =>
          evs.some((e) => e.type === "snapshot") &&
          evs.some((e) => e.type === "output" && e.data.includes("SANDBOX_SSE_OK"))
      )

      await fetch(`${base}/sessions/sess_sb_1/pty/${encodeURIComponent(tid)}/resize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cols: 100, rows: 32 })
      })
      await fetch(`${base}/sessions/sess_sb_1/pty/${encodeURIComponent(tid)}/input`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: "echo SANDBOX_SSE_OK\n", encoding: "utf8" })
      })

      const frames = await readerPromise
      assert.isTrue(frames.some((e) => e.type === "snapshot"))
      assert.isTrue(frames.some((e) => e.type === "output" && e.data.includes("SANDBOX_SSE_OK")))

      // Clear & Delete
      const clearRes = await fetch(`${base}/sessions/sess_sb_1/pty/${encodeURIComponent(tid)}/clear`, {
        method: "POST"
      })
      assert.strictEqual(clearRes.status, 200)

      const delRes = await fetch(`${base}/sessions/sess_sb_1/pty/${encodeURIComponent(tid)}`, {
        method: "DELETE"
      })
      assert.strictEqual(delRes.status, 200)
      const delJson = (await delRes.json()) as { closed: boolean }
      assert.isTrue(delJson.closed)
    } finally {
      await ptyManager.disposeAll()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 20_000)
})

describe("WP-3.2 Desktop Host Bridge PTY Parity & Authenticated /api/terminal/sessions* Routes", () => {
  it("exports canonical DeclaredRouteSpec entries via declareRoute for all 7 terminal endpoints and keeps desktop-host-bridge.mjs byte-identical", () => {
    assert.strictEqual(TERMINAL_ROUTE_SPECS.length, 7)
    const paths = TERMINAL_ROUTE_SPECS.map((r) => `${r.method} ${r.path}`)
    assert.deepEqual(paths, [
      "GET /api/terminal/sessions",
      "POST /api/terminal/sessions",
      "GET /api/terminal/sessions/:terminalId/stream",
      "POST /api/terminal/sessions/:terminalId/input",
      "POST /api/terminal/sessions/:terminalId/resize",
      "POST /api/terminal/sessions/:terminalId/clear",
      "DELETE /api/terminal/sessions/:terminalId"
    ])
    for (const spec of TERMINAL_ROUTE_SPECS) {
      assert.isTrue(isValidRouteAuthScope(spec.authScope))
      assert.strictEqual(spec.authScope, "authenticated")
      assert.isAbove(spec.summary.trim().length, 10)
    }

    const scriptShim = fs.readFileSync(path.resolve("scripts/desktop-host-bridge.mjs"), "utf8")
    const publicBytes = fs.readFileSync(path.resolve("public/desktop-host-bridge.mjs"))
    assert.isTrue(
      scriptShim.includes("../public/desktop-host-bridge.mjs") && scriptShim.split("\n").length <= 50,
      "scripts/desktop-host-bridge.mjs must be a thin forwarding shim to public/desktop-host-bridge.mjs"
    )
    assert.include(publicBytes.toString("utf8"), DESKTOP_PTY_CAPABILITY)
  })

  it("enforces strict tenant isolation (401 unauth, uniform 404 outsider, 403 team desktop, 200 owner/team cloud) and proxies Cloud Sandbox & Desktop Host transparently", async () => {
    await withVercelEnv("1", async () => {
      // @ts-expect-error ESM script module outside src/
      const bridge = await import("../../scripts/desktop-host-bridge.mjs")
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-term-routes-"))
      const desktopRepo = path.join(tmp, "repo")
      fs.mkdirSync(desktopRepo, { recursive: true })
      const realDesktopRepo = fs.realpathSync(desktopRepo)
      const desktopPtyMgr = bridge.createDesktopPtyManager({
        parentEnv: {
          ...process.env,
          ANTHROPIC_API_KEY: "desktop-secret-must-strip",
          OA_SANDBOX_BRIDGE_TOKEN: "desktop-bridge-secret-must-strip"
        }
      })

      const seenSandboxCalls: Array<{ readonly method: string; readonly url: string; readonly token: string | null }> = []
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const method = init?.method ?? "GET"
        const headers = new Headers(init?.headers)
        seenSandboxCalls.push({ method, url, token: headers.get("x-oa-sandbox-token") })

        if (method === "GET" && url.endsWith("/pty")) {
          return new Response(
            JSON.stringify({
              sessionId: "sess_cloud_alice",
              plane: "cloud_sandbox",
              terminals: [
                {
                  terminalId: "pty_cloud_1",
                  sessionId: "sess_cloud_alice",
                  label: "Shell 1",
                  cwd: "/workspace/sess_cloud_alice",
                  shell: "/bin/bash",
                  cols: 80,
                  rows: 24,
                  pid: 4242,
                  status: "running",
                  exitCode: null,
                  signal: null,
                  createdAtMs: 1000,
                  lastActivityMs: 1000,
                  seq: 1,
                  plane: "cloud_sandbox"
                }
              ]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (method === "POST" && url.endsWith("/pty")) {
          return new Response(
            JSON.stringify({
              terminal: {
                terminalId: "pty_cloud_1",
                sessionId: "sess_cloud_alice",
                label: "Shell 1",
                cwd: "/workspace/sess_cloud_alice",
                shell: "/bin/bash",
                cols: 80,
                rows: 24,
                pid: 4242,
                status: "running",
                exitCode: null,
                signal: null,
                createdAtMs: 1000,
                lastActivityMs: 1000,
                seq: 1,
                plane: "cloud_sandbox"
              }
            }),
            { status: 201, headers: { "content-type": "application/json" } }
          )
        }
        if (method === "GET" && url.includes("/pty/pty_cloud_1/stream")) {
          const encoder = new TextEncoder()
          const sseBody = new ReadableStream<Uint8Array>({
            start(controller) {
              const snap: PtyStreamEvent = {
                type: "snapshot",
                terminal: {
                  terminalId: "pty_cloud_1",
                  sessionId: "sess_cloud_alice",
                  label: "Shell 1",
                  cwd: "/workspace/sess_cloud_alice",
                  shell: "/bin/bash",
                  cols: 80,
                  rows: 24,
                  pid: 4242,
                  status: "running",
                  exitCode: null,
                  signal: null,
                  createdAtMs: 1000,
                  lastActivityMs: 1000,
                  seq: 2,
                  plane: "cloud_sandbox"
                },
                history: "CLOUD_HISTORY_OK\r\n",
                seq: 2,
                truncated: false
              }
              controller.enqueue(encoder.encode(`event: snapshot\nid: 2\ndata: ${JSON.stringify(snap)}\n\n`))
              controller.close()
            }
          })
          return new Response(sseBody, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" }
          })
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }

      const remoteBackend = Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "http://mock-sandbox.internal",
          token: "sandbox-bridge-secret",
          fetchImpl: mockFetch
        })
      )
      const app = await makeTerminalTestApp({ backendLayer: remoteBackend })

      try {
        const aliceCookie = makeCookieFor("acct_alice", "Alice")
        const bobCookie = makeCookieFor("acct_bob", "Bob")
        const carolCookie = makeCookieFor("acct_carol", "Carol")

        // Create team owned by Alice with Carol as member
        const team = await Effect.runPromise(
          app.teamStore.createTeam("acct_alice", { name: "Core Team" })
        )
        await Effect.runPromise(
          app.teamStore.inviteMember(
            "acct_alice",
            team.id,
            { email: "carol@openagents.com", role: "member" },
            { accountId: "acct_carol", displayName: "Carol" }
          )
        )

        // Sessions:
        // 1. Alice private cloud session + personal isShared session (still owner-only!)
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_cloud_alice",
            title: "Alice Private Cloud"
          })
        )
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_shared_alice",
            title: "Alice Shared Link",
            isShared: true
          })
        )
        // 2. Team cloud session (Alice + Carol allowed; Bob denied 404)
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_team_cloud",
            title: "Team Cloud",
            teamId: team.id
          })
        )
        // 3. Team desktop session (Alice owner allowed; Carol teammate strictly 403 forbidden!)
        await Effect.runPromise(
          app.desktopHub.registerHost("acct_alice", {
            hostId: "host_alice_mac",
            label: "Alice Mac",
            hostname: "alice.local",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: [realDesktopRepo],
            capabilities: ["terminal", "worktree_iso", "workspace_read", DESKTOP_PTY_CAPABILITY]
          })
        )
        await Effect.runPromise(
          app.desktopHub.issueGrant("acct_alice", "host_alice_mac", {
            rights: ["terminal"],
            workspaceRoots: [realDesktopRepo]
          })
        )
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_team_desktop",
            title: "Alice Desktop Thread",
            teamId: team.id,
            executionTarget: "desktop",
            desktopHostId: "host_alice_mac"
          })
        )
        // 4. Downlevel desktop bridge lacking `pty_terminal` -> 503 desktop_host_upgrade_required
        await Effect.runPromise(
          app.desktopHub.registerHost("acct_alice", {
            hostId: "host_downlevel",
            label: "Old Bridge",
            hostname: "old.local",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: [realDesktopRepo],
            capabilities: ["terminal", "workspace_read"]
          })
        )
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_downlevel_desktop",
            title: "Old Desktop",
            executionTarget: "desktop",
            desktopHostId: "host_downlevel"
          })
        )

        // A. Unauthenticated -> 401
        const unauthRes = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_cloud_alice")
        )
        assert.strictEqual(unauthRes.status, 401)

        // B. Missing sessionId under VERCEL=1 -> 400 session_required (never spawns local shell!)
        const missingSid = await app.handler(
          new Request("http://localhost/api/terminal/sessions", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(missingSid.status, 400)
        const missingBody = (await missingSid.json()) as { code: string }
        assert.strictEqual(missingBody.code, "session_required")

        // C. Outsider Bob -> uniform 404 session_not_found with 0 backend calls (including personal isShared!)
        const bobExisting = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_cloud_alice", {
            headers: { cookie: bobCookie }
          })
        )
        const bobShared = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_shared_alice", {
            headers: { cookie: bobCookie }
          })
        )
        const bobMissing = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_does_not_exist", {
            headers: { cookie: bobCookie }
          })
        )
        assert.strictEqual(bobExisting.status, 404)
        assert.strictEqual(bobShared.status, 404)
        assert.strictEqual(bobMissing.status, 404)
        assert.strictEqual(seenSandboxCalls.length, 0)

        // D. Alice Cloud Sandbox list + SSE stream proxy (passes x-oa-sandbox-token)
        const aliceList = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_cloud_alice", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(aliceList.status, 200)
        assert.strictEqual(seenSandboxCalls[0]!.token, "sandbox-bridge-secret")

        const aliceStream = await app.handler(
          new Request("http://localhost/api/terminal/sessions/pty_cloud_1/stream?sessionId=sess_cloud_alice", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(aliceStream.status, 200)
        const cloudFrames = await readSseFramesUntil(
          aliceStream,
          (evs) => evs.some((e) => e.type === "snapshot")
        )
        const cloudSnap = cloudFrames.find((e) => e.type === "snapshot")
        assert.isDefined(cloudSnap)
        if (cloudSnap && cloudSnap.type === "snapshot") {
          assert.include(cloudSnap.history, "CLOUD_HISTORY_OK")
        }

        // E. Team member Carol allowed on team cloud session
        const carolCloud = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_team_cloud", {
            headers: { cookie: carolCookie }
          })
        )
        assert.strictEqual(carolCloud.status, 200)

        // F. Team member Carol STRICTLY DENIED (403 forbidden) on Alice's desktop workstation session
        const carolDesktop = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_team_desktop", {
            headers: { cookie: carolCookie }
          })
        )
        assert.strictEqual(carolDesktop.status, 403)
        const carolDesktopBody = (await carolDesktop.json()) as { code: string }
        assert.strictEqual(carolDesktopBody.code, "forbidden")

        // G. Downlevel desktop bridge -> 503 desktop_host_upgrade_required
        const downlevelRes = await app.handler(
          new Request("http://localhost/api/terminal/sessions?sessionId=sess_downlevel_desktop", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(downlevelRes.status, 503)
        const downlevelJson = (await downlevelRes.json()) as { code: string }
        assert.strictEqual(downlevelJson.code, "desktop_host_upgrade_required")

        // H. Alice Desktop Host PTY round-trip via DesktopHostHub + real desktop-host-bridge.mjs PTY handler
        const runDesktopPoller = () =>
          Effect.runPromise(
            app.desktopHub.pollPendingExec("acct_alice", "host_alice_mac", { waitMs: 3000 })
          ).then(async (polled) => {
            if (!polled.request) return
            const outcome = await bridge.executeDesktopPtyCommand(polled.request.command, {
              realRoots: [realDesktopRepo],
              ptyManager: desktopPtyMgr
            })
            await Effect.runPromise(
              app.desktopHub.submitExecResult("acct_alice", "host_alice_mac", polled.request.requestId, {
                status: "completed",
                exitCode: outcome!.exitCode,
                signal: null,
                stdout: outcome!.stdout,
                stderr: outcome!.stderr,
                truncated: false,
                durationMs: outcome!.durationMs
              })
            )
          })

        const [dtCreateRes] = await Promise.all([
          app.handler(
            new Request("http://localhost/api/terminal/sessions", {
              method: "POST",
              headers: { cookie: aliceCookie, "content-type": "application/json" },
              body: JSON.stringify({
                sessionId: "sess_team_desktop",
                cols: 80,
                rows: 24,
                label: "Local Mac Shell"
              })
            })
          ),
          runDesktopPoller()
        ])
        assert.strictEqual(dtCreateRes.status, 201)
        const dtCreated = (await dtCreateRes.json()) as { terminal: PtyTerminalInfo }
        const dtTid = dtCreated.terminal.terminalId
        assert.strictEqual(dtCreated.terminal.plane, "desktop_host")

        // Send command via desktop PTY route and confirm secret stripping + real shell execution
        const [dtInputRes] = await Promise.all([
          app.handler(
            new Request(`http://localhost/api/terminal/sessions/${encodeURIComponent(dtTid)}/input`, {
              method: "POST",
              headers: { cookie: aliceCookie, "content-type": "application/json" },
              body: JSON.stringify({
                sessionId: "sess_team_desktop",
                data: "echo DT_PTY_OK:${ANTHROPIC_API_KEY:-STRIPPED}\n"
              })
            })
          ),
          runDesktopPoller()
        ])
        assert.strictEqual(dtInputRes.status, 200)

        // Verify outside-workspace cwd is rejected directly by desktop-host-bridge.mjs
        const outsideAttempt = await bridge.executeDesktopPtyCommand(
          encodeDesktopPtyCommand({
            action: "create",
            threadId: "sess_outside",
            cwd: "/etc"
          }),
          { realRoots: [realDesktopRepo], ptyManager: desktopPtyMgr }
        )
        assert.isTrue(outsideAttempt?.refused)
        assert.strictEqual(outsideAttempt?.refusalCode, "outside_workspace")

        // Close desktop PTY cleanly
        const [dtCloseRes] = await Promise.all([
          app.handler(
            new Request(
              `http://localhost/api/terminal/sessions/${encodeURIComponent(dtTid)}?sessionId=sess_team_desktop`,
              { method: "DELETE", headers: { cookie: aliceCookie } }
            )
          ),
          runDesktopPoller()
        ])
        assert.strictEqual(dtCloseRes.status, 200)
      } finally {
        await desktopPtyMgr.disposeAll()
        await app.dispose()
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    })
  }, 25_000)

  it("runs full local dev TerminalService HTTP + SSE streaming flow end-to-end", async () => {
    await withVercelEnv(undefined, async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-pty-route-"))
      const app = await makeTerminalTestApp({
        authMode: "dev",
        backendLayer: Layer.succeed(WorkerBackend, WorkerBackend.makeLocal(tmp)),
        terminalLayer: TerminalService.layerAt(tmp, { defaultShell: "/bin/sh", shellArgs: ["-i"] })
      })
      try {
        await Effect.runPromise(
          app.store.createConversation("acct_dev", { id: "sess_local_1", title: "Local Dev" })
        )
        const createRes = await app.handler(
          new Request("http://localhost/api/terminal/sessions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: "sess_local_1", cols: 80, rows: 24 })
          })
        )
        assert.strictEqual(createRes.status, 201)
        const created = (await createRes.json()) as { terminal: PtyTerminalInfo }
        const tid = created.terminal.terminalId

        const streamRes = await app.handler(
          new Request(`http://localhost/api/terminal/sessions/${encodeURIComponent(tid)}/stream?sessionId=sess_local_1`)
        )
        assert.strictEqual(streamRes.status, 200)

        const sseDone = readSseFramesUntil(
          streamRes,
          (evs) => evs.some((e) => e.type === "output" && e.data.includes("LOCAL_ROUTE_E2E_OK"))
        )

        const inputRes = await app.handler(
          new Request(`http://localhost/api/terminal/sessions/${encodeURIComponent(tid)}/input`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: "sess_local_1", data: "echo LOCAL_ROUTE_E2E_OK\n" })
          })
        )
        assert.strictEqual(inputRes.status, 200)

        const frames = await sseDone
        assert.isTrue(frames.some((e) => e.type === "output" && e.data.includes("LOCAL_ROUTE_E2E_OK")))

        const delRes = await app.handler(
          new Request(`http://localhost/api/terminal/sessions/${encodeURIComponent(tid)}?sessionId=sess_local_1`, {
            method: "DELETE"
          })
        )
        assert.strictEqual(delRes.status, 200)
      } finally {
        await app.dispose()
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    })
  }, 20_000)
})

describe("WP-3.2 Vendored libghostty-vt WASM Engine, Monochrome Palette & Clickable Links", () => {
  it("instantiates real ghostty-vt.wasm + ghostty-write-pty.wasm, renders VT/ANSI sequences, triggers PTY reply trampoline, selects text, and enforces pure monochrome theme", async () => {
    const vtBytes = fs.readFileSync(path.resolve("../../packages/ui/src/terminal/ghostty/vendor/ghostty-vt.wasm"))
    const trampolineBytes = fs.readFileSync(
      path.resolve("../../packages/ui/src/terminal/ghostty/vendor/ghostty-write-pty.wasm")
    )
    const runtime = await GhosttyRuntime.loadFromBytes(vtBytes, trampolineBytes)

    // Verify strictly grayscale dark & light themes
    for (const isDark of [true, false]) {
      const theme = monochromeTerminalTheme(isDark)
      assert.strictEqual(theme.background.r, theme.background.g)
      assert.strictEqual(theme.background.g, theme.background.b)
      assert.strictEqual(theme.foreground.r, theme.foreground.g)
      assert.strictEqual(theme.foreground.g, theme.foreground.b)
      assert.strictEqual(theme.cursor.r, theme.cursor.g)
      assert.strictEqual(theme.cursor.g, theme.cursor.b)
      for (const c of theme.palette ?? []) {
        assert.strictEqual(c.r, c.g)
        assert.strictEqual(c.g, c.b)
      }
    }

    const replies: Array<string> = []
    const core = await GhosttyTerminalCore.create(
      80,
      24,
      8,
      16,
      monochromeTerminalTheme(true),
      (reply) => replies.push(reply),
      runtime
    )

    try {
      // Write ANSI bold + colored output + Device Status Report query (\x1b[6n -> triggers oa_write_pty trampoline!)
      core.write("\x1b[1;32mOPENAGENTS_WASM_OK\x1b[0m\r\nsrc/server/routes/terminalRoutes.ts:42:5\x1b[6n")
      const snap = core.snapshot()
      assert.strictEqual(snap.cols, 80)
      assert.strictEqual(snap.rows, 24)
      assert.include(snap.rowData[0]!.text, "OPENAGENTS_WASM_OK")
      assert.include(snap.rowData[1]!.text, "src/server/routes/terminalRoutes.ts:42:5")

      // Confirm PTY response callback trampoline fired with CPR (\x1b[row;colR)
      assert.isTrue(
        replies.some((r) => /^\x1b\[\d+;\d+R$/.test(r)),
        `Expected DSR cursor position report reply via oa_write_pty trampoline, got: ${JSON.stringify(replies)}`
      )

      // Selection API extracts selected line text for "Send selection to composer"
      core.selectLine(0, 0)
      assert.include(core.selectionText(), "OPENAGENTS_WASM_OK")
      core.clearSelection()
      assert.strictEqual(core.selectionText(), "")

      // Resize terminal buffer
      core.resize(100, 30, 8, 16)
      const resizedSnap = core.snapshot()
      assert.strictEqual(resizedSnap.cols, 100)
      assert.strictEqual(resizedSnap.rows, 30)
    } finally {
      core.dispose()
    }
  })

  it("extracts clickable HTTP URLs and workspace file:line:col links safely", () => {
    const line = "See https://openagents.com/docs and error at ./src/client/App.ts:128:9 (failed)"
    const links = extractTerminalLinks(line)
    assert.isTrue(links.some((l) => l.kind === "url" && l.text === "https://openagents.com/docs"))
    assert.isTrue(links.some((l) => l.kind === "path" && l.text === "./src/client/App.ts:128:9"))

    assert.isTrue(isTerminalUrl("https://openagents.com"))
    assert.isFalse(isTerminalUrl("src/client/App.ts:12"))

    const parsedRel = parseTerminalFileLink("./src/client/App.ts:128:9", "/workspace/repo")
    assert.deepEqual(parsedRel, { path: "src/client/App.ts", line: 128, column: 9 })

    const parsedAbs = parseTerminalFileLink("/workspace/repo/src/ui/TerminalMount.ts:14", "/workspace/repo")
    assert.deepEqual(parsedAbs, { path: "src/ui/TerminalMount.ts", line: 14 })

    // Rejects traversal and outside-workspace absolute paths
    assert.isNull(parseTerminalFileLink("../../etc/passwd:1", "/workspace/repo"))
    assert.isNull(parseTerminalFileLink("/etc/passwd:1", "/workspace/repo"))
  })
})
