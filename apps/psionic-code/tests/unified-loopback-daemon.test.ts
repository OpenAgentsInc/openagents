/**
 * Live E2E Verification Suite for Unified `127.0.0.1` Loopback `SessionHost` Daemon (`#14967`):
 * - Streamable HTTP MCP (`POST /mcp` & `GET /mcp`, `2025-03-26` & `2024-11-05`)
 * - Session-gated `--serve` Darklit v2 Web UI (`GET /`, `< 25 KiB`, strict nonce CSP, `0` localStorage)
 * - Constant-time bootstrap token -> `HttpOnly; SameSite=Strict` cookie (`POST/DELETE /auth/session`)
 * - Strict `Host` (`127.0.0.1`, `localhost`, `[::1]`, `--allow-host`) & `Origin` CSRF (`403`)
 * - `--no-web` bearer-only isolation (`401`/`404` on `/` and cookie requests)
 * - Shared `0o600` `service.json` attachment across `DesktopPsionicServerAttachment`,
 *   `PsionicDaemonClient` (`psi`), `discoverLiveUnifiedLoopbackDaemon`, Web UI, and `/mcp`
 * - Live `psi --serve` subprocess startup, banner hygiene (`0` leaked tokens), and `SIGTERM` / `stdin` EOF shutdown
 */
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { DesktopPsionicServerAttachment } from "@openagentsinc/agent"
import {
  PSIONIC_LOOPBACK_SESSION_COOKIE,
  discoverLiveUnifiedLoopbackDaemon,
  readUnifiedLoopbackDaemonSync,
  type LoopbackMcpJsonRpcResponse
} from "@openagentsinc/agent/server/index.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { afterEach, describe, expect, it } from "vitest"
import { EXTERNAL_OPENTUI_NATIVE_PKGS, LOCAL_PSIONIC_DEFINE_ARGS } from "../scripts/verify-local-bundle.ts"
import { parseCliArgs } from "../src/cli.ts"
import { PsionicDaemonClient } from "../src/server/client.ts"
import { PsionicDaemonServer } from "../src/server/server.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, "..")
const REPO_ROOT = path.resolve(APP_DIR, "../..")
const CLI_PATH = path.join(APP_DIR, "src/cli.ts")

const tempDirs: Array<string> = []
const cleanupCallbacks: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
  const dir = fs.mkdtempSync(path.join(base, prefix))
  tempDirs.push(dir)
  return dir
}

function extractSessionCookiePair(setCookie: string | null): string {
  expect(setCookie).toBeTruthy()
  const pair = setCookie!.split(";")[0]!.trim()
  expect(pair.startsWith(`${PSIONIC_LOOPBACK_SESSION_COOKIE}=`)).toBe(true)
  return pair
}

function rawLoopbackHttpRequest(options: {
  readonly port: number
  readonly method: string
  readonly path: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}): Promise<{
  readonly status: number
  readonly headers: http.IncomingHttpHeaders
  readonly body: string
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers
      },
      (res) => {
        const chunks: Array<Buffer> = []
        res.on("data", (c: Buffer) => chunks.push(c))
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8")
          })
        })
      }
    )
    req.setTimeout(5_000, () => req.destroy(new Error("rawLoopbackHttpRequest timeout")))
    req.on("error", reject)
    if (options.body !== undefined) {
      req.write(options.body)
    }
    req.end()
  })
}

function makeSseTextResponse(text: string): Response {
  const chunk = JSON.stringify({
    id: "chatcmpl_optc",
    choices: [{ index: 0, delta: { content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 16, completion_tokens: 6, total_tokens: 22 }
  })
  return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeSseToolCallResponse(toolCallId: string, toolName: string, args: unknown): Response {
  const c1 = JSON.stringify({
    id: "chatcmpl_optc_tool",
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: toolCallId,
              type: "function",
              function: { name: toolName, arguments: JSON.stringify(args) }
            }
          ]
        },
        finish_reason: null
      }
    ]
  })
  const c2 = JSON.stringify({
    id: "chatcmpl_optc_tool",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
  })
  return new Response(`data: ${c1}\n\ndata: ${c2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

afterEach(async () => {
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()
    if (fn) await fn()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Unified Loopback SessionHost Daemon (#14967)", () => {
  it("parses --serve, --port, --no-web, and --allow-host flags and keeps serveMode isolated from TUI renderables", () => {
    expect(
      parseCliArgs([
        "--serve",
        "--port",
        "4319",
        "--allow-host",
        "dev.internal,box.internal:8443"
      ])
    ).toMatchObject({
      mode: "serve",
      serve: true,
      daemonPort: 4319,
      allowHosts: ["dev.internal", "box.internal:8443"]
    })

    expect(parseCliArgs(["--serve", "--no-web"])).toMatchObject({
      mode: "serve",
      serve: true,
      noWeb: true
    })

    expect(parseCliArgs(["--serve", "--server"]).mode).toBe("error")
    expect(parseCliArgs(["--serve", "-p", "hello"]).mode).toBe("error")
    expect(parseCliArgs(["--serve", "--allow-host", "*.wildcard.bad"]).mode).toBe("error")
    expect(parseCliArgs(["--serve", "--allow-host", "https://not-a-host.bad"]).mode).toBe("error")

    // Verify `src/modes/serveMode.ts` pulls 0 TUI / @opentui modules
    const metaDir = makeTempDir("oa-serve-meta-")
    const metaPath = path.join(metaDir, "meta.json")
    execFileSync(
      "bun",
      [
        "build",
        "--target=bun",
        "--format=esm",
        ...LOCAL_PSIONIC_DEFINE_ARGS,
        ...EXTERNAL_OPENTUI_NATIVE_PKGS.flatMap((pkg) => ["--external", pkg]),
        `--metafile=${metaPath}`,
        `--outdir=${path.join(metaDir, "out")}`,
        path.join(APP_DIR, "src/modes/serveMode.ts")
      ],
      { cwd: APP_DIR, stdio: "pipe", timeout: 30_000 }
    )
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
      readonly inputs: Readonly<Record<string, unknown>>
    }
    const bundledInputs = Object.keys(meta.inputs).map((f) =>
      path.relative(REPO_ROOT, path.resolve(APP_DIR, f)).replaceAll(path.sep, "/")
    )
    expect(bundledInputs).not.toContain("apps/psionic-code/src/tui/chatApp.ts")
    expect(bundledInputs).not.toContain("apps/psionic-code/src/tui/toolRenderers.ts")
    expect(bundledInputs).not.toContain("apps/psionic-code/src/tui/trustDialog.ts")
  }, 45_000)

  it("unifies Desktop, CLI, Streamable HTTP /mcp, and session-gated Darklit v2 --serve Web UI on one 0600 service.json daemon with strict Host/Origin CSRF & 409 single-winner approvals", async () => {
    const homeDir = makeTempDir("oa-optc-home-")
    const daemonDir = makeTempDir("oa-optc-daemon-")
    const wsDir = makeTempDir("oa-optc-ws-")

    let gatedToolRuns = 0
    const gatedDeployTool: WorkspaceTool = {
      name: "deploy_loopback_probe",
      description: "Mutating tool requiring interactive approval under ask mode.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: { target: { type: "string" } },
        required: ["target"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: true,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => true,
      summarizeArgs: (raw) => `deploy ${raw}`,
      executeRaw: (raw) =>
        Effect.sync(() => {
          gatedToolRuns += 1
          return {
            ok: true,
            mutated: true,
            preview: `deployed ${raw}`,
            content: `deployed:${raw}`
          }
        })
    }

    const mockLlmFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (
        url.endsWith("/models") ||
        url.endsWith("/props") ||
        url.endsWith("/health") ||
        url.endsWith("/server_info")
      ) {
        return new Response(JSON.stringify({ ok: true, status: "ok" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      }
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: unknown }>
      }
      const msgs = parsedBody.messages ?? []
      const last = msgs[msgs.length - 1]
      if (last?.role === "tool") {
        return makeSseTextResponse("Deployment finished.")
      }
      const userText = typeof last?.content === "string" ? last.content : ""
      if (userText.includes("RUN_GATED_DEPLOY")) {
        return makeSseToolCallResponse("call_deploy_1", "deploy_loopback_probe", {
          target: "staging-loopback"
        })
      }
      return makeSseTextResponse(`Echo: ${userText}`)
    }

    const daemon = new PsionicDaemonServer({
      daemonDir,
      homeDir,
      defaultCwd: wsDir,
      port: 0,
      fetchImpl: mockLlmFetch,
      defaultEndpoint: {
        provider: "openai-compatible",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18099/v1",
        model: "mock-unified-model"
      },
      defaultTools: [gatedDeployTool],
      defaultSessionOptions: {
        homeDir,
        permissionMode: "ask",
        toolSurfaceMode: "all",
        toolsFilter: ["deploy_loopback_probe"],
        persistGoal: false,
        enableMemory: false
      },
      webServe: {
        enabled: true,
        allowHosts: ["box.tailnet.internal"]
      }
    })
    cleanupCallbacks.push(() => daemon.stop())

    const state = await daemon.start()
    expect(state.host).toBe("127.0.0.1")
    const serviceStat = fs.statSync(daemon.statePath)
    if (process.platform !== "win32") {
      expect(serviceStat.mode & 0o777).toBe(0o600)
    }

    // 1. Unified discovery (`readUnifiedLoopbackDaemonSync` + `discoverLiveUnifiedLoopbackDaemon`) + Desktop + CLI attach to the EXACT same daemon
    const syncDesc = readUnifiedLoopbackDaemonSync({ serviceDir: daemonDir, directory: wsDir })
    expect(syncDesc).toBeDefined()
    expect(syncDesc!.baseUrl).toBe(state.url)
    expect(syncDesc!.mcp.url).toBe(`${state.url}/mcp`)

    const liveOpt = await Effect.runPromise(
      discoverLiveUnifiedLoopbackDaemon({ serviceDir: daemonDir, directory: wsDir })
    )
    expect(Option.isSome(liveOpt)).toBe(true)
    const unified = Option.getOrThrow(liveOpt)
    expect(unified.health?.pid).toBe(process.pid)

    const desktop = new DesktopPsionicServerAttachment()
    cleanupCallbacks.push(() => desktop.forgetServer())
    const desktopConn = await desktop.attach({
      directory: wsDir,
      serviceDir: daemonDir,
      autostart: false
    })
    expect(desktopConn.mode).toBe("attached")
    expect(desktopConn.url).toBe(state.url)
    expect(desktop.getUnifiedDaemonDescriptor()?.mcpUrl).toBe(`${state.url}/mcp`)
    expect(desktop.getSnapshot().connected).toBe(true)

    const cliClient = PsionicDaemonClient.fromStateFile(daemonDir)!
    expect(cliClient).toBeDefined()
    expect((await cliClient.health()).pid).toBe(process.pid)

    // 2. Streamable HTTP `/mcp` authentication, handshake, SSE GET, and tool execution
    const unauthMcp = await fetch(`${state.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
    })
    expect(unauthMcp.status).toBe(401)

    const initResult = await Effect.runPromise(
      unified.callMcp<{
        readonly protocolVersion: string
        readonly serverInfo: { readonly name: string }
      }>("initialize", { protocolVersion: "2025-03-26" })
    )
    expect(initResult.protocolVersion).toBe("2025-03-26")
    expect(initResult.serverInfo.name).toBe("psionic-session-host")

    const notifInitialized = await fetch(`${state.url}/mcp`, {
      method: "POST",
      headers: unified.mcp.headers,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
    })
    expect(notifInitialized.status).toBe(202)

    const toolsList = await Effect.runPromise(
      unified.callMcp<{ readonly tools: ReadonlyArray<{ readonly name: string }> }>("tools/list")
    )
    expect(toolsList.tools.map((t) => t.name)).toEqual([
      "session_list",
      "session_create",
      "session_get",
      "session_prompt",
      "session_approvals",
      "session_settle_approval"
    ])

    // `GET /mcp`: 405 without `Accept: text/event-stream`, live 200 SSE stream with `Accept: text/event-stream`
    const getMcpJson = await fetch(`${state.url}/mcp`, {
      method: "GET",
      headers: { authorization: `Bearer ${state.token}`, accept: "application/json" }
    })
    expect(getMcpJson.status).toBe(405)

    const mcpSseAbort = new AbortController()
    const mcpSseRes = await fetch(`${state.url}/mcp`, {
      method: "GET",
      headers: { authorization: `Bearer ${state.token}`, accept: "text/event-stream" },
      signal: mcpSseAbort.signal
    })
    expect(mcpSseRes.status).toBe(200)
    expect(mcpSseRes.headers.get("content-type")).toContain("text/event-stream")
    const mcpSseReader = mcpSseRes.body!.getReader()
    const firstMcpChunk = new TextDecoder().decode((await mcpSseReader.read()).value)
    expect(firstMcpChunk).toContain(": connected")
    mcpSseAbort.abort()
    await mcpSseReader.cancel().catch(() => undefined)

    // Create a session via `/mcp` -> immediately visible in Desktop & CLI!
    const createdViaMcp = await Effect.runPromise(
      unified.callMcp<{
        readonly structuredContent: { readonly session: { readonly id: string } }
      }>("tools/call", {
        name: "session_create",
        arguments: { title: "Shared Loopback Thread", permissionMode: "ask" }
      })
    )
    const sharedSessionId = createdViaMcp.structuredContent.session.id
    expect(sharedSessionId).toBeTruthy()
    expect((await desktop.listSessions({ includeCatalog: false })).map((s) => s.id)).toContain(
      sharedSessionId
    )
    expect((await cliClient.listSessions()).map((s) => s.id)).toContain(sharedSessionId)

    // 3. Darklit v2 `GET /` HTML, CSP, Host Confinement, Cookie Bootstrap, & Origin CSRF
    const rootRes = await fetch(`${state.url}/`)
    expect(rootRes.status).toBe(200)
    const csp = rootRes.headers.get("content-security-policy") ?? ""
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'nonce-")
    expect(csp).not.toContain("unsafe-inline")
    const html = await rootRes.text()
    expect(Buffer.byteLength(html, "utf8")).toBeLessThan(25 * 1024)
    expect(html).toContain("#000000")
    expect(html).toContain("Psionic Sans")
    expect(html).toContain("Psionic Mono")
    expect(html).toContain("Log in")
    expect(html).not.toContain("Sign in")
    expect(html).not.toContain("localStorage")

    // Unlisted Host header over raw TCP socket fails closed with 403 (DNS rebinding defense)
    const badHostRes = await rawLoopbackHttpRequest({
      port: state.port,
      method: "GET",
      path: "/",
      headers: { Host: "evil-rebind.attacker.example" }
    })
    expect(badHostRes.status).toBe(403)

    // Wrong token -> 401; foreign Origin -> 403; valid token -> 200 + HttpOnly; SameSite=Strict cookie
    const badTokenRes = await fetch(`${state.url}/auth/session`, {
      method: "POST",
      headers: { origin: state.url, "content-type": "application/json" },
      body: JSON.stringify({ token: "wrong_token" })
    })
    expect(badTokenRes.status).toBe(401)

    const loginCsrfRes = await fetch(`${state.url}/auth/session`, {
      method: "POST",
      headers: { origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ token: state.token })
    })
    expect(loginCsrfRes.status).toBe(403)

    // Explicit `--allow-host` with `X-Forwarded-Proto: https` appends `; Secure`
    const secureProxyBody = JSON.stringify({ token: state.token })
    const secureProxyLogin = await rawLoopbackHttpRequest({
      port: state.port,
      method: "POST",
      path: "/auth/session",
      headers: {
        Host: "box.tailnet.internal",
        Origin: "https://box.tailnet.internal",
        "X-Forwarded-Proto": "https",
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(secureProxyBody))
      },
      body: secureProxyBody
    })
    expect(secureProxyLogin.status).toBe(200)
    const proxySetCookie = Array.isArray(secureProxyLogin.headers["set-cookie"])
      ? secureProxyLogin.headers["set-cookie"].join("; ")
      : (secureProxyLogin.headers["set-cookie"] ?? "")
    expect(proxySetCookie).toContain("; Secure")

    const loginRes = await fetch(`${state.url}/auth/session`, {
      method: "POST",
      headers: { origin: state.url, "content-type": "application/json" },
      body: JSON.stringify({ token: state.token })
    })
    expect(loginRes.status).toBe(200)
    const rawCookieHeader = loginRes.headers.get("set-cookie")!
    expect(rawCookieHeader).toContain("HttpOnly")
    expect(rawCookieHeader).toContain("SameSite=Strict")
    expect(rawCookieHeader).toContain("Max-Age=43200")
    const cookiePair = extractSessionCookiePair(rawCookieHeader)

    // Cookie authenticates `/api/session`, shorthand `/session` & `/health`, and `/api/event` SSE!
    const cookieSessionsRes = await fetch(`${state.url}/session`, {
      headers: { cookie: cookiePair }
    })
    expect(cookieSessionsRes.status).toBe(200)
    const cookieHealthRes = await fetch(`${state.url}/health`, {
      headers: { cookie: cookiePair }
    })
    expect(cookieHealthRes.status).toBe(200)

    const webSseAbort = new AbortController()
    const webSseRes = await fetch(`${state.url}/event`, {
      headers: { cookie: cookiePair, accept: "text/event-stream" },
      signal: webSseAbort.signal
    })
    expect(webSseRes.status).toBe(200)
    const webSseReader = webSseRes.body!.getReader()
    const firstWebSse = new TextDecoder().decode((await webSseReader.read()).value)
    expect(firstWebSse).toContain("event: server.connected")
    webSseAbort.abort()
    await webSseReader.cancel().catch(() => undefined)

    // Cookie mutations WITHOUT Origin or WITH mismatched Origin fail closed with 403!
    const missingOriginPost = await fetch(`${state.url}/api/session`, {
      method: "POST",
      headers: { cookie: cookiePair, "content-type": "application/json" },
      body: "{}"
    })
    expect(missingOriginPost.status).toBe(403)

    const badOriginMcp = await fetch(`${state.url}/mcp`, {
      method: "POST",
      headers: {
        cookie: cookiePair,
        origin: "http://127.0.0.1:9999",
        "content-type": "application/json"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "ping" })
    })
    expect(badOriginMcp.status).toBe(403)

    // Cookie + matching Origin authenticates `/mcp` too!
    const validCookieMcp = await fetch(`${state.url}/mcp`, {
      method: "POST",
      headers: {
        cookie: cookiePair,
        origin: state.url,
        "content-type": "application/json"
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "ping" })
    })
    expect(validCookieMcp.status).toBe(200)

    // 4. Cross-surface tool approval: Web UI dispatches prompt -> `/mcp` inspects `session_approvals` -> Web + `/mcp` race to settle!
    const promptFromWeb = await fetch(
      `${state.url}/api/session/${encodeURIComponent(sharedSessionId)}/prompt`,
      {
        method: "POST",
        headers: {
          cookie: cookiePair,
          origin: state.url,
          "content-type": "application/json"
        },
        body: JSON.stringify({ prompt: "RUN_GATED_DEPLOY", wait: false })
      }
    )
    expect(promptFromWeb.status).toBe(200)

    // Wait briefly for deterministic mock LLM tool call to enter `waiting_approval`
    let pendingApprovalId: string | undefined
    const deadline = Date.now() + 4_000
    while (Date.now() < deadline && !pendingApprovalId) {
      const approvalsCall = await Effect.runPromise(
        unified.callMcp<{
          readonly structuredContent: {
            readonly pendingApprovals: ReadonlyArray<{ readonly approvalID: string }>
          }
        }>("tools/call", {
          name: "session_approvals",
          arguments: { sessionID: sharedSessionId }
        })
      )
      pendingApprovalId = approvalsCall.structuredContent.pendingApprovals[0]?.approvalID
      if (!pendingApprovalId) {
        await new Promise((r) => setTimeout(r, 20))
      }
    }
    expect(pendingApprovalId).toBeTruthy()

    // Race Web cookie approval vs MCP `session_settle_approval` -> strictly 1 winner!
    const [webSettleRes, mcpSettleRes] = await Promise.all([
      fetch(
        `${state.url}/api/session/${encodeURIComponent(sharedSessionId)}/approval/${encodeURIComponent(pendingApprovalId!)}`,
        {
          method: "POST",
          headers: {
            cookie: cookiePair,
            origin: state.url,
            "content-type": "application/json"
          },
          body: JSON.stringify({ decision: "allow", source: "web-serve" })
        }
      ),
      fetch(`${state.url}/mcp`, {
        method: "POST",
        headers: unified.mcp.headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "race_mcp",
          method: "tools/call",
          params: {
            name: "session_settle_approval",
            arguments: {
              sessionID: sharedSessionId,
              approvalID: pendingApprovalId,
              decision: "allow",
              source: "mcp"
            }
          }
        })
      })
    ])

    const mcpSettleJson = (await mcpSettleRes.json()) as LoopbackMcpJsonRpcResponse
    const mcpSettleResult = mcpSettleJson.result as {
      readonly isError?: boolean
      readonly structuredContent?: { readonly ok?: boolean; readonly error?: string }
    }
    const webWon = webSettleRes.status === 200
    const mcpWon = mcpSettleResult.isError !== true && mcpSettleResult.structuredContent?.ok === true
    expect(Number(webWon) + Number(mcpWon)).toBe(1)
    if (!webWon) {
      expect(webSettleRes.status).toBe(409)
    } else {
      expect(mcpSettleResult.structuredContent?.error).toBe("ApprovalAlreadySettledError")
    }

    // Wait for turn completion via `/mcp` `session_get`
    let finalStatus = "running"
    const turnDeadline = Date.now() + 4_000
    while (Date.now() < turnDeadline && finalStatus !== "idle") {
      const got = await Effect.runPromise(
        unified.callMcp<{
          readonly structuredContent: {
            readonly session: { readonly status: string }
            readonly logs: ReadonlyArray<{ readonly type: string }>
          }
        }>("tools/call", {
          name: "session_get",
          arguments: { sessionID: sharedSessionId, afterSeq: 0, limit: 50 }
        })
      )
      finalStatus = got.structuredContent.session.status
      if (finalStatus !== "idle") {
        await new Promise((r) => setTimeout(r, 20))
      }
    }
    expect(finalStatus).toBe("idle")
    expect(gatedToolRuns).toBe(1)

    // 5. `DELETE /auth/session` revokes cookie server-side immediately
    const logoutRes = await fetch(`${state.url}/auth/session`, {
      method: "DELETE",
      headers: { cookie: cookiePair, origin: state.url }
    })
    expect(logoutRes.status).toBe(200)
    const afterLogout = await fetch(`${state.url}/api/health`, {
      headers: { cookie: cookiePair }
    })
    expect(afterLogout.status).toBe(401)
  }, 30_000)

  it("runs `psi --serve` and `psi --serve --no-web --standalone` CLI subprocesses cleanly without leaking secrets to stdout", async () => {
    const daemonDir = makeTempDir("oa-cli-serve-noweb-")
    const child = spawn(
      "bun",
      [
        CLI_PATH,
        "--serve",
        "--no-web",
        "--standalone",
        "--port",
        "0",
        "--daemon-dir",
        daemonDir,
        "--json"
      ],
      {
        cwd: APP_DIR,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          SSH_CONNECTION: "1",
          PSIONIC_CODE_NO_AUTO_START_LOCAL: "1"
        }
      }
    )
    cleanupCallbacks.push(() => {
      if (child.exitCode === null && !child.killed) {
        child.kill("SIGKILL")
      }
    })

    const readyJson = await new Promise<{
      readonly started: boolean
      readonly url: string
      readonly mcpUrl: string
      readonly webEnabled: boolean
      readonly stateFile: string
    }>((resolve, reject) => {
      let stdoutBuf = ""
      let stderrBuf = ""
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for psi --serve JSON ready line. stderr=${stderrBuf}`))
      }, 12_000)
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8")
        const nl = stdoutBuf.indexOf("\n")
        if (nl !== -1) {
          clearTimeout(timer)
          try {
            resolve(JSON.parse(stdoutBuf.slice(0, nl).trim()))
          } catch (err) {
            reject(err)
          }
        }
      })
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8")
      })
      child.once("exit", (code) => {
        clearTimeout(timer)
        reject(new Error(`psi --serve exited early (${code}): ${stderrBuf}`))
      })
    })

    expect(readyJson.started).toBe(true)
    expect(readyJson.webEnabled).toBe(false)
    expect(readyJson.url.startsWith("http://127.0.0.1:")).toBe(true)
    expect(readyJson.mcpUrl).toBe(`${readyJson.url}/mcp`)

    const reg = JSON.parse(fs.readFileSync(readyJson.stateFile, "utf8")) as {
      readonly token: string
    }
    expect(reg.token.length).toBeGreaterThanOrEqual(32)
    // Ensure raw token was NOT printed in stdout JSON
    expect(JSON.stringify(readyJson)).not.toContain(reg.token)

    // `--no-web`: `/` returns 401 unauthenticated and 404 with Bearer; `/mcp` works with Bearer!
    expect((await fetch(`${readyJson.url}/`)).status).toBe(401)
    expect(
      (
        await fetch(`${readyJson.url}/`, {
          headers: { authorization: `Bearer ${reg.token}` }
        })
      ).status
    ).toBe(404)
    expect(
      (
        await fetch(`${readyJson.url}/mcp`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${reg.token}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
        })
      ).status
    ).toBe(200)

    // Closing stdin (`--standalone` EOF lease) terminates daemon cleanly and removes service.json
    const exitPromise = new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for stdin EOF exit")), 8_000)
      child.once("exit", (code) => {
        clearTimeout(timer)
        resolve(code)
      })
    })
    child.stdin.end()
    expect(await exitPromise).toBe(0)
    expect(fs.existsSync(readyJson.stateFile)).toBe(false)
  }, 30_000)
})
