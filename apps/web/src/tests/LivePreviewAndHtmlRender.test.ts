import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { describe, it } from "@effect/vitest"
import { Cause, Context, Effect, Exit, Layer, Option } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway } from "../mcp/Gateway.ts"
import { makeMcpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { signMcpAccessToken } from "../mcp/OAuthServer.ts"
import { PREVIEW_MCP_TOOL_NAMES, PREVIEW_MCP_WRITE_TOOLS } from "../mcp/PreviewControlPlane.ts"
import {
  buildHeadlessChromiumArgs,
  createPreviewManager,
  detectChromiumExecutable,
  handleSandboxPreviewRequest
} from "../sandbox/preview-manager.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { PreviewService } from "../server/PreviewService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { PREVIEW_ROUTE_SPECS } from "../server/routes/previewRoutes.ts"
import { validateDeclaredRouteSpecs } from "../server/routes/routeAuth.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  buildHtmlRenderCsp,
  classifyDiscoveredServer,
  DESKTOP_PREVIEW_CAPABILITY,
  encodeDesktopPreviewCommand,
  extractHtmlRenderBlocks,
  formatHtmlRenderBlock,
  formatPreviewContextChipsForPrompt,
  isImageMagicBytes,
  isPrivateOrMetadataHost,
  isStrictLoopbackHost,
  parseDesktopPreviewCommand,
  parseLsofListeningPorts,
  parseProcNetTcpListeningPorts,
  parseSsListeningPorts,
  partitionDiscoveredServers,
  prepareMonochromeHtmlRenderDocument,
  resolvePreviewViewport,
  rotatePreviewViewport,
  validateHtmlRenderSource,
  validatePreviewTargetUrl,
  validateTunnelTarget,
  type DiscoveredPreviewServer
} from "@openagentsinc/shared/preview.ts"

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=",
  "base64"
)

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly port: number; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(String(err))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  return { server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` }
}

const closeServer = (server: http.Server): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()))

const readBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8")
}

const startTestAppServer = () =>
  startNodeServer((req, res) => {
    if (req.url === "/second") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end("<!doctype html><html><head><title>Second Page</title></head><body><h1>Second Page</h1></body></html>")
      return
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    res.end(`<!doctype html>
<html>
  <head><title>Demo Preview App</title></head>
  <body style="margin:0;padding:24px;font-family:'Psionic Sans',sans-serif;">
    <h1 id="heading">Hello Live Preview</h1>
    <button id="submit-btn" class="primary-cta" style="width:160px;height:44px;">Save Changes</button>
    <input id="name-input" type="text" placeholder="Type name" />
    <div id="status">idle</div>
    <script>
      console.log("preview-app-booted");
      document.getElementById("submit-btn").addEventListener("click", function() {
        document.getElementById("status").textContent = "clicked";
        console.log("button-clicked");
      });
    </script>
  </body>
</html>`)
  })

describe("WP-4.1 Live App Previews, Loopback SSRF Guard, Local Preview Tunnel & Inline html_render (#35)", () => {
  it("parses Linux /proc/net/tcp, lsof, and ss listening port tables cleanly", () => {
    const procNetTcp = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345",
      "   1: 00000000:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12346",
      "   2: 0100007F:1F90 00000000:0000 01 00000000:00000000 00:00000000 00000000  1000        0 12347"
    ].join("\n")
    const procPorts = parseProcNetTcpListeningPorts(procNetTcp)
    assert.deepEqual(
      procPorts.map((p) => p.port),
      [3000, 5173]
    )

    const lsofRaw = [
      "p1234",
      "cnode",
      "n127.0.0.1:3000",
      "p5678",
      "cvite",
      "n[::1]:5173",
      "p9999",
      "cforeign",
      "n10.0.0.5:4000"
    ].join("\n")
    const lsofPorts = parseLsofListeningPorts(lsofRaw)
    assert.deepEqual(lsofPorts, [
      { port: 3000, pid: 1234, processName: "node" },
      { port: 5173, pid: 5678, processName: "vite" }
    ])

    const ssRaw = [
      "State   Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
      'LISTEN  0      511    127.0.0.1:4173     0.0.0.0:*         users:(("vite",pid=444,fd=21))',
      'LISTEN  0      511    192.168.1.9:9999   0.0.0.0:*         users:(("lan",pid=445,fd=22))'
    ].join("\n")
    const ssPorts = parseSsListeningPorts(ssRaw)
    assert.deepEqual(ssPorts, [{ port: 4173, pid: 444, processName: "vite" }])
  })

  it("classifies and partitions likely web/dev servers from background system, IDE, LSP, and daemon ports", () => {
    const mk = (
      port: number,
      processName: string | null,
      title?: string
    ): DiscoveredPreviewServer => ({
      port,
      host: "127.0.0.1",
      url: `http://127.0.0.1:${port}`,
      pid: port,
      processName,
      ...(title !== undefined ? { title } : {}),
      protocol: "http",
      source: "local"
    })

    const mixed: ReadonlyArray<DiscoveredPreviewServer> = [
      mk(5000, "ControlCenter"),
      mk(11434, "ollama"),
      mk(1119, "Battle.net"),
      mk(49821, "language_server_macos_arm"),
      mk(51234, "Antigravity"),
      mk(52010, "IPNExtension"),
      mk(53100, "Devin\\x20Helper"),
      mk(54400, "Google\\x20Chrome"),
      mk(58234, "node"), // ephemeral runtime IPC port with no HTML title
      mk(5173, "vite", "OpenAgents Web"),
      mk(3000, "next-server"),
      mk(4000, "bun"),
      mk(8000, "python3.12"),
      mk(8001, "uvicorn"),
      mk(3005, "rails"),
      mk(8081, "go"),
      mk(8082, "cargo"),
      mk(8083, "php"),
      mk(8088, "caddy"),
      mk(4321, "deno")
    ]

    assert.strictEqual(classifyDiscoveredServer(mk(5000, "ControlCenter")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(11434, "ollama")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(1119, "Battle.net")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(49821, "language_server")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(51234, "Antigravity")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(52010, "IPNExtension")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(53100, "Devin\\x20Helper")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(54400, "Google\\x20Chrome")).category, "system")
    assert.strictEqual(classifyDiscoveredServer(mk(58234, "node")).category, "system")

    assert.strictEqual(classifyDiscoveredServer(mk(5173, "vite", "OpenAgents Web")).category, "dev_server")
    assert.strictEqual(classifyDiscoveredServer(mk(3000, "node")).category, "dev_server")
    assert.strictEqual(classifyDiscoveredServer(mk(8000, "nginx")).category, "dev_server")
    assert.strictEqual(classifyDiscoveredServer(mk(8088, "httpd")).category, "dev_server")

    const partitioned = partitionDiscoveredServers(mixed)
    assert.strictEqual(partitioned.devServers.length, 11)
    assert.strictEqual(partitioned.systemServers.length, 9)
    // Vite with HTML title ranks #1 ahead of untitled servers
    assert.strictEqual(partitioned.devServers[0]!.server.port, 5173)
    assert.isFalse(
      partitioned.devServers.some((s) =>
        ["ControlCenter", "ollama", "Battle.net", "Antigravity", "IPNExtension"].includes(
          s.server.processName ?? ""
        )
      )
    )
  })

  it("enforces strict loopback-only & non-control-port SSRF blocking across URL and tunnel validators", () => {
    // Allowed loopback targets
    const ok1 = validatePreviewTargetUrl("http://localhost:3000/dashboard")
    assert.isTrue(ok1.ok)
    const ok2 = validatePreviewTargetUrl("127.0.0.1:5173")
    assert.isTrue(ok2.ok)
    const ok3 = validatePreviewTargetUrl("http://[::1]:4321/")
    assert.isTrue(ok3.ok)
    const ok4 = validatePreviewTargetUrl("http://app.localhost:3001")
    assert.isTrue(ok4.ok)

    assert.isTrue(isStrictLoopbackHost("localhost"))
    assert.isTrue(isStrictLoopbackHost("127.0.0.1"))
    assert.isTrue(isStrictLoopbackHost("[::1]"))
    assert.isFalse(isStrictLoopbackHost("0.0.0.0"))
    assert.isFalse(isStrictLoopbackHost("169.254.169.254"))
    assert.isTrue(isPrivateOrMetadataHost("169.254.169.254"))
    assert.isTrue(isPrivateOrMetadataHost("metadata.google.internal"))
    assert.isTrue(isPrivateOrMetadataHost("::ffff:169.254.169.254"))

    // Blocked SSRF hosts, obfuscated IPs, credentials, and non-web schemes
    const ssrfTargets = [
      "https://example.com",
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://10.0.0.1:3000",
      "http://192.168.1.10:3000",
      "http://172.16.0.2:3000",
      "http://0.0.0.0:3000",
      "http://[::ffff:169.254.169.254]:80/",
      "http://2130706433:3000/",
      "http://0x7f000001:3000/",
      "http://0177.0.0.1:3000/",
      "http://user:pass@localhost:3000/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>"
    ]
    for (const target of ssrfTargets) {
      const res = validatePreviewTargetUrl(target)
      assert.isFalse(res.ok, `expected SSRF block for ${target}`)
      if (!res.ok) assert.strictEqual(res.code, "ssrf_blocked")
    }

    // Blocked infrastructure & control-plane ports
    for (const blockedPort of [22, 3210, 3211, 4774, 5432, 6379, 8080, 8787, 9222]) {
      const res = validatePreviewTargetUrl(`http://127.0.0.1:${blockedPort}/`)
      assert.isFalse(res.ok, `expected port block for ${blockedPort}`)
      if (!res.ok) assert.strictEqual(res.code, "port_blocked")

      const tunnelRes = validateTunnelTarget({ port: blockedPort, path: "/" })
      assert.isFalse(tunnelRes.ok, `expected tunnel port block for ${blockedPort}`)
      if (!tunnelRes.ok) assert.strictEqual(tunnelRes.code, "port_blocked")
    }

    // Extra dynamic bridge port blocking
    const customBlocked = validatePreviewTargetUrl("http://127.0.0.1:45678/", {
      extraBlockedPorts: [45678]
    })
    assert.isFalse(customBlocked.ok)
    if (!customBlocked.ok) assert.strictEqual(customBlocked.code, "port_blocked")

    // Tunnel SSRF blocking
    const badHost = validateTunnelTarget({ host: "169.254.169.254", port: 3000, path: "/" })
    assert.isFalse(badHost.ok)
    if (!badHost.ok) assert.strictEqual(badHost.code, "ssrf_blocked")

    const badPath = validateTunnelTarget({ host: "127.0.0.1", port: 3000, path: "//evil.com" })
    assert.isFalse(badPath.ok)

    // Viewport presets & rotation
    const mobile = resolvePreviewViewport({ mode: "mobile" })
    assert.strictEqual(mobile.width, 390)
    assert.strictEqual(mobile.height, 844)
    const rotated = rotatePreviewViewport(mobile)
    assert.strictEqual(rotated.width, 844)
    assert.strictEqual(rotated.height, 390)
    assert.isTrue(rotated.rotated)
  })

  it("enforces strict html_render CSP, viewport-height rejection, magic-byte validation, and monochrome theme injection", () => {
    const csp = buildHtmlRenderCsp()
    assert.include(csp, "default-src 'none'")
    assert.include(csp, "connect-src 'none'")
    assert.include(csp, "img-src data:")
    assert.include(csp, "frame-src 'none'")
    assert.include(csp, "object-src 'none'")
    assert.include(csp, "form-action 'none'")

    assert.isTrue(validateHtmlRenderSource("<div style='height:200px'>ok</div>").ok)
    const badVh = validateHtmlRenderSource("<style>.wrap { min-height: 100vh; }</style><div>bad</div>")
    assert.isFalse(badVh.ok)
    const badDvh = validateHtmlRenderSource("<div style='height: 50dvh'>bad</div>")
    assert.isFalse(badDvh.ok)

    // Strips author-injected CSP meta and prepends strict monochrome CSP + CSS vars
    const prepared = prepareMonochromeHtmlRenderDocument(
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body><h1>Chart</h1></body></html>',
      { theme: "dark" }
    )
    assert.notInclude(prepared, "default-src *")
    assert.include(prepared, "default-src &#39;none&#39;".replace(/&#39;/g, "'"))
    assert.include(prepared, "--bg-surface:#000000")
    assert.include(prepared, "--text-primary:#f5f5f7")
    assert.include(prepared, "overscroll-behavior:none")
    // There is no light mode: an old "light" value still gives Darklit.
    assert.strictEqual(prepareMonochromeHtmlRenderDocument("<p>x</p>", { theme: "light" }).includes("#ffffff"), false)

    // Image magic-byte verification blocks disguised secrets
    assert.isTrue(isImageMagicBytes(ONE_PIXEL_PNG))
    assert.isTrue(isImageMagicBytes(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")))
    assert.isFalse(isImageMagicBytes(Buffer.from("SECRET_API_KEY=sk_live_12345")))

    // Fenced block format + extract roundtrip
    const block = formatHtmlRenderBlock({
      id: "hr_1",
      title: "Latency Chart",
      html: "<div>chart</div>",
      height: 240,
      verified: true,
      verifiedBy: "chromium",
      consoleErrors: [],
      inlinedAssets: 0,
      csp,
      createdAtMs: 1000
    })
    const extracted = extractHtmlRenderBlocks(`Here is your chart:\n\n${block}\n\nDone.`)
    assert.strictEqual(extracted.renders.length, 1)
    assert.strictEqual(extracted.renders[0]!.title, "Latency Chart")
    assert.include(extracted.textWithoutBlocks, "Here is your chart:")
    assert.notInclude(extracted.textWithoutBlocks, "openagents-html-render")

    // ContextChip prompt formatting
    const prompt = formatPreviewContextChipsForPrompt(
      [
        {
          id: "chip_1",
          kind: "element",
          label: "#submit-btn",
          url: "http://localhost:3000/",
          selector: "#submit-btn",
          tagName: "button",
          textPreview: "Save Changes",
          note: "Increase horizontal padding"
        }
      ],
      "Make it monochrome"
    )
    assert.include(prompt, "[Attached Preview Context]")
    assert.include(prompt, "Selector: `#submit-btn`")
    assert.include(prompt, "Note: Increase horizontal padding")
    assert.include(prompt, "Make it monochrome")
  })

  it("drives sandbox PreviewManager HTTP fallback + human/agent control handoff + handleSandboxPreviewRequest routes", async () => {
    const app = await startTestAppServer()
    const manager = createPreviewManager({
      source: "cloud_sandbox",
      chromeBin: null,
      blockedPorts: [8080, 8787]
    })

    // Wrap handleSandboxPreviewRequest in a real HTTP server to test sandbox bridge routes
    const bridgeSrv = await startNodeServer(async (req, res) => {
      const handled = await handleSandboxPreviewRequest(req, res, {
        manager,
        resolveSessionCwd: () => undefined
      })
      if (!handled) {
        res.writeHead(404)
        res.end("not found")
      }
    })

    try {
      // 1. Open preview via sandbox bridge route
      const openRes = await fetch(`${bridgeSrv.origin}/sessions/s1/preview/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: app.origin })
      })
      assert.strictEqual(openRes.status, 200)
      const opened = (await openRes.json()) as { session: { id: string; title: string; backend: string; controlOwner: string } }
      assert.strictEqual(opened.session.title, "Demo Preview App")
      assert.strictEqual(opened.session.backend, "http_snapshot")
      assert.strictEqual(opened.session.controlOwner, "agent")

      // 2. Take control as human -> agent click MUST be rejected with 409 human_control_active
      const takeRes = await fetch(
        `${bridgeSrv.origin}/sessions/s1/preview/sessions/${opened.session.id}/action`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "take_control", controllerId: "alice" })
        }
      )
      assert.strictEqual(takeRes.status, 200)

      const blockedAgentClick = await fetch(
        `${bridgeSrv.origin}/sessions/s1/preview/sessions/${opened.session.id}/action`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "click", x: 50, y: 50, actor: "agent" })
        }
      )
      assert.strictEqual(blockedAgentClick.status, 409)
      const errBody = (await blockedAgentClick.json()) as { code: string }
      assert.strictEqual(errBody.code, "human_control_active")

      // 3. Release control -> agent click succeeds & updates visible agentCursor
      const relRes = await fetch(
        `${bridgeSrv.origin}/sessions/s1/preview/sessions/${opened.session.id}/action`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "release_control", controllerId: "alice" })
        }
      )
      assert.strictEqual(relRes.status, 200)

      const agentClick = await fetch(
        `${bridgeSrv.origin}/sessions/s1/preview/sessions/${opened.session.id}/action`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ type: "click", x: 120, y: 80, actor: "agent" })
        }
      )
      assert.strictEqual(agentClick.status, 200)
      const clicked = (await agentClick.json()) as { session: { agentCursor: { x: number; y: number; phase: string } | null } }
      assert.isNotNull(clicked.session.agentCursor)
      assert.strictEqual(clicked.session.agentCursor?.x, 120)
      assert.strictEqual(clicked.session.agentCursor?.y, 80)
      assert.strictEqual(clicked.session.agentCursor?.phase, "click")

      // 4. SSRF blocked on sandbox route
      const ssrfRes = await fetch(`${bridgeSrv.origin}/sessions/s1/preview/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data" })
      })
      assert.strictEqual(ssrfRes.status, 403)
    } finally {
      await manager.dispose()
      await closeServer(bridgeSrv.server)
      await closeServer(app.server)
    }
  })

  it("disables OS keychain access in headless Chromium args so temp HOME never triggers macOS Keychain Not Found", () => {
    const args = buildHeadlessChromiumArgs({
      userDataDir: "/tmp/oa-preview-chrome-test",
      noSandbox: false
    })
    assert.include(args, "--headless=new")
    assert.include(args, "--use-mock-keychain")
    assert.include(args, "--password-store=basic")
    assert.include(args, "--user-data-dir=/tmp/oa-preview-chrome-test")
    assert.isBelow(args.indexOf("--headless=new"), args.indexOf("--user-data-dir=/tmp/oa-preview-chrome-test"))
    assert.notInclude(args, "--no-sandbox")

    const noSandboxArgs = buildHeadlessChromiumArgs({
      userDataDir: "/tmp/oa-preview-chrome-test",
      noSandbox: true
    })
    assert.include(noSandboxArgs, "--no-sandbox")
    assert.include(noSandboxArgs, "--disable-setuid-sandbox")
  })

  it("drives lazy headless Chromium CDP screencast/screenshot, DOM pick, console capture, and verified html_render when Chrome is installed", async () => {
    const chromeBin = detectChromiumExecutable()
    if (!chromeBin) {
      // Environment without Chrome binary: static fallback is already tested above
      return
    }
    const app = await startTestAppServer()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-preview-cdp-"))
    fs.writeFileSync(path.join(tmpDir, "dot.png"), ONE_PIXEL_PNG)
    const manager = createPreviewManager({
      source: "local",
      chromeBin,
      blockedPorts: [8080, 8787]
    })

    try {
      const opened = await manager.openSession({
        sessionId: "cdp_s1",
        url: app.origin,
        viewport: { mode: "desktop", width: 1024, height: 640 }
      })
      assert.strictEqual(opened.backend, "cdp")
      assert.strictEqual(opened.title, "Demo Preview App")
      assert.isNotNull(opened.frame)
      assert.isTrue((opened.frame?.dataBase64.length ?? 0) > 50)

      // Pick DOM element by selector
      const pickRes = await manager.performAction("cdp_s1", opened.id, {
        type: "pick",
        selector: "#submit-btn"
      })
      assert.isDefined(pickRes.picked)
      assert.strictEqual(pickRes.picked?.selector, "#submit-btn")
      assert.strictEqual(pickRes.picked?.tagName, "button")
      assert.include(pickRes.picked?.textPreview ?? "", "Save Changes")

      // Click by selector updates agent cursor & triggers console log
      const clickRes = await manager.performAction("cdp_s1", opened.id, {
        type: "click",
        selector: "#submit-btn",
        actor: "agent"
      })
      assert.isNotNull(clickRes.session.agentCursor)
      assert.strictEqual(clickRes.session.agentCursor?.phase, "click")

      // Verified html_render with real workspace PNG asset inlining
      const rendered = await manager.verifyHtmlRender({
        title: "Monochrome Metric",
        html: `<div style="padding:16px"><h2>Throughput</h2><img src="./dot.png" width="16" height="16"></div>`,
        allowedRootDir: tmpDir
      })
      assert.isTrue(rendered.verified)
      assert.strictEqual(rendered.verifiedBy, "chromium")
      assert.strictEqual(rendered.inlinedAssets, 1)
      assert.include(rendered.html, "data:image/png;base64,")
      assert.isAtLeast(rendered.height, 80)
    } finally {
      await manager.dispose()
      await closeServer(app.server)
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 30_000)

  it("verifies desktop-host-bridge.mjs byte identity, local preview tunnel proxy_http/snapshot, and SSRF/control-port blocking", async () => {
    // Thin forwarding shim between scripts/ and canonical public/
    const scriptsCopy = fs.readFileSync(path.resolve("scripts/desktop-host-bridge.mjs"), "utf8")
    const publicCopy = fs.readFileSync(path.resolve("public/desktop-host-bridge.mjs"), "utf8")
    assert.isTrue(scriptsCopy.includes("../public/desktop-host-bridge.mjs"))
    assert.isAtMost(scriptsCopy.split("\n").length, 50)
    assert.isAbove(publicCopy.length, 1000)

    // Codec roundtrip
    const encoded = encodeDesktopPreviewCommand({
      action: "proxy_http",
      threadId: "t1",
      port: 3000,
      path: "/hello"
    })
    const decoded = parseDesktopPreviewCommand(encoded)
    assert.isTrue(decoded.matched && decoded.ok)

    // Import desktop-host-bridge helpers directly
    const bridgeMod = (await import(
      pathToFileURL(path.resolve("scripts/desktop-host-bridge.mjs")).href
    )) as {
      executeDesktopPreviewCommand: (
        command: string,
        opts?: { extraBlockedPorts?: ReadonlyArray<number> }
      ) => Promise<{ status: string; exitCode: number; stdout: string; stderr: string } | null>
      validateDesktopPreviewTarget: (input: {
        host?: string
        port: number
        path?: string
        extraBlockedPorts?: ReadonlyArray<number>
      }) => { ok: boolean; code?: string }
    }

    const app = await startTestAppServer()
    try {
      // 1. Proxy loopback HTTP request cleanly
      const proxyCmd = encodeDesktopPreviewCommand({
        action: "proxy_http",
        threadId: "t1",
        port: app.port,
        host: "127.0.0.1",
        path: "/"
      })
      const proxyExec = await bridgeMod.executeDesktopPreviewCommand(proxyCmd)
      assert.isNotNull(proxyExec)
      assert.strictEqual(proxyExec!.exitCode, 0)
      const proxyJson = JSON.parse(proxyExec!.stdout) as {
        ok: true
        data: { status: number; bodyBase64: string }
      }
      assert.isTrue(proxyJson.ok)
      assert.strictEqual(proxyJson.data.status, 200)
      assert.include(Buffer.from(proxyJson.data.bodyBase64, "base64").toString("utf8"), "Demo Preview App")

      // 2. Snapshot returns title & HTML excerpt
      const snapCmd = encodeDesktopPreviewCommand({
        action: "snapshot",
        threadId: "t1",
        port: app.port,
        path: "/"
      })
      const snapExec = await bridgeMod.executeDesktopPreviewCommand(snapCmd)
      assert.isNotNull(snapExec)
      const snapJson = JSON.parse(snapExec!.stdout) as { ok: true; data: { title: string } }
      assert.isTrue(snapJson.ok)
      assert.strictEqual(snapJson.data.title, "Demo Preview App")

      // 3. Blocks non-loopback SSRF and blocked control/dynamic bridge ports
      const ssrfCmd = encodeDesktopPreviewCommand({
        action: "proxy_http",
        threadId: "t1",
        host: "169.254.169.254",
        port: 80,
        path: "/latest/meta-data"
      })
      const ssrfExec = await bridgeMod.executeDesktopPreviewCommand(ssrfCmd)
      assert.isNotNull(ssrfExec)
      const ssrfJson = JSON.parse(ssrfExec!.stdout) as { ok: false; code: string; status: number }
      assert.isFalse(ssrfJson.ok)
      assert.strictEqual(ssrfJson.status, 403)
      assert.strictEqual(ssrfJson.code, "ssrf_blocked")

      const bridgePortBlocked = bridgeMod.validateDesktopPreviewTarget({
        host: "127.0.0.1",
        port: app.port,
        path: "/",
        extraBlockedPorts: [app.port]
      })
      assert.isFalse(bridgePortBlocked.ok)
      assert.strictEqual(bridgePortBlocked.code, "port_blocked")
    } finally {
      await closeServer(app.server)
    }
  })

  it("enforces DesktopHostHub.invokePreview capability gating and authenticated PreviewRoutes with cross-tenant isolation & strict CSP", async () => {
    // 1. routeAuth spec validation
    validateDeclaredRouteSpecs(PREVIEW_ROUTE_SPECS)
    assert.isAtLeast(PREVIEW_ROUTE_SPECS.length, 9)

    // 2. Build ApiRoutes server with isolated PreviewService + Auth + DesktopHostHub
    const prevDisableChrome = process.env["OA_PREVIEW_DISABLE_CHROME"]
    process.env["OA_PREVIEW_DISABLE_CHROME"] = "1"
    const app = await startTestAppServer()
    const secret = "preview-routes-test-secret-0123456789!"

    const baseLayer = Layer.mergeAll(
      Layer.succeed(
        Auth,
        Auth.make({
          mode: "required",
          sessionSecret: secret,
          apiTokens: new Map(),
          defaultDevAccount: "acct_dev"
        })
      ),
      SessionEventStore.layerMemory,
      WorkerBackend.layerUnattached(),
      WorkspaceService.layerFromEnv,
      DesktopHostHub.layerMemory,
      TeamProjectStore.layerMemory
    )
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
    const withPreview = PreviewService.layerFromEnv.pipe(Layer.provideMerge(withHub))
    const routesLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
      Layer.provide(withPreview),
      Layer.provide(HttpServer.layerServices)
    )
    const { handler, dispose } = HttpRouter.toWebHandler(routesLayer)

    try {
      const aliceToken = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )
      const bobToken = signSessionToken(
        { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
        secret
      )
      const aliceHeaders = {
        cookie: `${SESSION_COOKIE_NAME}=${aliceToken}`,
        "content-type": "application/json"
      }
      const bobHeaders = {
        cookie: `${SESSION_COOKIE_NAME}=${bobToken}`,
        "content-type": "application/json"
      }

      // Unauthenticated -> 401
      const unauth = await handler(new Request("https://openagents.com/api/preview/servers?sessionId=s1"))
      assert.strictEqual(unauth.status, 401)

      // Create a conversation owned by Alice so session authorization resolves to Alice
      const convRes = await handler(
        new Request("https://openagents.com/api/v1/conversations", {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ title: "Alice Preview Thread" })
        })
      )
      assert.strictEqual(convRes.status, 201)
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id

      // Alice opens preview session for her conversation
      const openRes = await handler(
        new Request("https://openagents.com/api/preview/sessions", {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({ sessionId: convId, url: app.origin })
        })
      )
      assert.strictEqual(openRes.status, 200)
      const opened = (await openRes.json()) as { session: { id: string; title: string } }
      assert.strictEqual(opened.session.title, "Demo Preview App")

      // Bob cannot inspect Alice's preview session (403/404)
      const bobGet = await handler(
        new Request(
          `https://openagents.com/api/preview/sessions/${opened.session.id}?sessionId=${encodeURIComponent(convId)}`,
          { headers: bobHeaders }
        )
      )
      assert.isTrue(bobGet.status === 403 || bobGet.status === 404)

      // Alice creates an inline html_render artifact and fetches it with strict CSP headers
      const renderRes = await handler(
        new Request("https://openagents.com/api/preview/html-render", {
          method: "POST",
          headers: aliceHeaders,
          body: JSON.stringify({
            title: "Build Summary",
            html: "<section><h3>All checks green</h3></section>"
          })
        })
      )
      assert.strictEqual(renderRes.status, 200)
      const rendered = (await renderRes.json()) as {
        artifact: { id: string; csp: string }
        markdownBlock: string
      }
      assert.include(rendered.artifact.csp, "default-src 'none'")
      assert.include(rendered.markdownBlock, "openagents-html-render")

      const docRes = await handler(
        new Request(`https://openagents.com/api/preview/html-render/${rendered.artifact.id}`, {
          headers: aliceHeaders
        })
      )
      assert.strictEqual(docRes.status, 200)
      assert.include(docRes.headers.get("content-security-policy") ?? "", "default-src 'none'")
      assert.strictEqual(docRes.headers.get("x-frame-options"), "SAMEORIGIN")
      assert.include(await docRes.text(), "All checks green")

      // Bob cannot read Alice's html_render artifact
      const bobDoc = await handler(
        new Request(`https://openagents.com/api/preview/html-render/${rendered.artifact.id}`, {
          headers: bobHeaders
        })
      )
      assert.strictEqual(bobDoc.status, 404)

      // Register desktop host WITHOUT preview_tunnel capability -> upgrade required (426)
      const hubCtx = await Effect.runPromise(Effect.scoped(Layer.build(DesktopHostHub.layerMemory)))
      const hub = Context.get(hubCtx, DesktopHostHub)
      const oldHostId = "b".repeat(64)
      await Effect.runPromise(
        hub.registerHost("acct_alice", {
          hostId: oldHostId,
          label: "Old Bridge",
          hostname: "old.local",
          platform: "darwin",
          arch: "arm64",
          generation: 1,
          workspaceRoots: ["/tmp"],
          capabilities: ["exec"]
        })
      )
      const oldExit = await Effect.runPromise(
        Effect.exit(
          hub.invokePreview("acct_alice", {
            hostId: oldHostId,
            request: { action: "discover_ports", threadId: "t1" }
          })
        )
      )
      assert.isTrue(Exit.isFailure(oldExit))
      if (Exit.isFailure(oldExit)) {
        const errOpt = Cause.findErrorOption(oldExit.cause)
        assert.isTrue(Option.isSome(errOpt))
        if (Option.isSome(errOpt)) {
          assert.strictEqual(errOpt.value.status, 503)
          assert.strictEqual(errOpt.value.code, "desktop_host_upgrade_required")
        }
      }
      // Verify capability constant matches
      assert.strictEqual(DESKTOP_PREVIEW_CAPABILITY, "preview_tunnel")
    } finally {
      if (prevDisableChrome === undefined) delete process.env["OA_PREVIEW_DISABLE_CHROME"]
      else process.env["OA_PREVIEW_DISABLE_CHROME"] = prevDisableChrome
      await dispose()
      await closeServer(app.server)
    }
  })

  it("exposes preview_* and html_render MCP tools with strict scope enforcement, asset confinement, and live execution", async () => {
    assert.strictEqual(PREVIEW_MCP_TOOL_NAMES.length, 9)
    assert.isTrue(PREVIEW_MCP_WRITE_TOOLS.has("preview_navigate"))
    assert.isTrue(PREVIEW_MCP_WRITE_TOOLS.has("preview_click"))
    assert.isTrue(PREVIEW_MCP_WRITE_TOOLS.has("html_render"))
    assert.isFalse(PREVIEW_MCP_WRITE_TOOLS.has("preview_discover_servers"))

    const prevDisableChrome = process.env["OA_PREVIEW_DISABLE_CHROME"]
    process.env["OA_PREVIEW_DISABLE_CHROME"] = "1"
    const secret = "preview-mcp-test-secret-0123456789!!"
    const app = await startTestAppServer()
    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-html-render-"))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mcp-outside-"))
    fs.writeFileSync(path.join(workspaceDir, "chart.png"), ONE_PIXEL_PNG)
    fs.writeFileSync(path.join(workspaceDir, "fake.png"), "AWS_SECRET_ACCESS_KEY=supersecret")
    fs.writeFileSync(path.join(outsideDir, "escaped.png"), ONE_PIXEL_PNG)
    fs.symlinkSync(path.join(outsideDir, "escaped.png"), path.join(workspaceDir, "link.png"))

    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_mcp_dev"
    })
    const vaultCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(McpCredentialVault.layerMemory("preview-mcp-vault-secret")))
    )
    const vault = Context.get(vaultCtx, McpCredentialVault)
    const storeCtx = await Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const workspaceConv = await Effect.runPromise(
      storeInstance.createConversation("acct_alice", {
        title: "MCP Preview Workspace",
        workspace: workspaceDir
      })
    )
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(McpCredentialVault, vault),
      GoalVerifier.layerFromEnv,
      Layer.succeed(SessionEventStore, storeInstance),
      MemoryLedgerStore.layerMemory,
      GitHubConnectionStore.layerFromEnv,
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv,
      ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory)),
      McpGateway.layer.pipe(
        Layer.provideMerge(McpOAuthClient.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpCredentialVault, vault),
            McpCacheStore.layerMemory(),
            FetchHttpClient.layer
          )
        )
      )
    )
    const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
    const withHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
    const withCoord = ProjectCoordinator.layer.pipe(Layer.provideMerge(withHub))
    const fullControlPlane = PreviewService.layerFromEnv.pipe(Layer.provideMerge(withCoord))

    const mcpRoutes = Layer.mergeAll(makeMcpHttpRoutes(), HttpServer.layerServices).pipe(
      Layer.provide(fullControlPlane),
      Layer.provide(HttpServer.layerServices)
    )
    const web = HttpRouter.toWebHandler(mcpRoutes)
    const srv = await startNodeServer(async (req, res) => {
      const body = req.method !== "GET" && req.method !== "HEAD" ? await readBody(req) : undefined
      const webReq = new Request(`${srv.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(body !== undefined ? { body } : {})
      })
      const webRes = await web.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    try {
      const token = signMcpAccessToken(
        {
          accountId: "acct_alice",
          label: "Alice",
          scopes: ["mcp:read", "mcp:write"],
          aud: `${srv.origin}/mcp`
        },
        secret
      )

      await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          const { tools } = yield* client.listToolsWithCacheHint()
          const names = new Set(tools.map((t) => t.name))
          for (const expected of PREVIEW_MCP_TOOL_NAMES) {
            assert.isTrue(names.has(expected), `missing MCP tool ${expected}`)
          }
          const byName = (name: string) => tools.find((t) => t.name === name)!

          // 1. preview_navigate -> preview_screenshot -> preview_control
          const navRes = yield* client.callTool({
            tool: byName("preview_navigate"),
            arguments: { session_id: workspaceConv.id, url: app.origin }
          })
          assert.isNotTrue(navRes.isError)
          const navData = navRes.structuredContent as {
            session: { id: string; title: string }
          }
          assert.strictEqual(navData.session.title, "Demo Preview App")

          const shotRes = yield* client.callTool({
            tool: byName("preview_screenshot"),
            arguments: { session_id: workspaceConv.id, preview_id: navData.session.id }
          })
          assert.isNotTrue(shotRes.isError)

          const ctrlRes = yield* client.callTool({
            tool: byName("preview_control"),
            arguments: {
              session_id: workspaceConv.id,
              preview_id: navData.session.id,
              action: "take_control"
            }
          })
          assert.isNotTrue(ctrlRes.isError)
          const ctrlData = ctrlRes.structuredContent as { controlOwner: string }
          assert.strictEqual(ctrlData.controlOwner, "human")

          // 2. html_render rejects 100vh
          const vhRes = yield* client.callTool({
            tool: byName("html_render"),
            arguments: {
              session_id: workspaceConv.id,
              title: "Bad Height",
              html: "<div style='height:100vh'>bad</div>"
            }
          })
          assert.isTrue(vhRes.isError)

          // 3. html_render rejects traversal, symlink escape, and disguised non-image file
          const traversalRes = yield* client.callTool({
            tool: byName("html_render"),
            arguments: {
              session_id: workspaceConv.id,
              title: "Traversal",
              html: '<img src="../outside/escaped.png">'
            }
          })
          assert.isTrue(traversalRes.isError)

          const symlinkRes = yield* client.callTool({
            tool: byName("html_render"),
            arguments: {
              session_id: workspaceConv.id,
              title: "Symlink Escape",
              html: '<img src="./link.png">'
            }
          })
          assert.isTrue(symlinkRes.isError)

          const fakeImgRes = yield* client.callTool({
            tool: byName("html_render"),
            arguments: {
              session_id: workspaceConv.id,
              title: "Fake Image",
              html: '<img src="./fake.png">'
            }
          })
          assert.isTrue(fakeImgRes.isError)

          // 4. html_render succeeds with valid in-workspace PNG asset & strict CSP
          const okRender = yield* client.callTool({
            tool: byName("html_render"),
            arguments: {
              session_id: workspaceConv.id,
              title: "Pipeline Diagram",
              html: '<section><h3>Pipeline</h3><img src="./chart.png" width="16" height="16"></section>'
            }
          })
          assert.isNotTrue(okRender.isError)
          const okData = okRender.structuredContent as {
            artifact: { inlinedAssets: number; csp: string }
            markdownBlock: string
          }
          assert.strictEqual(okData.artifact.inlinedAssets, 1)
          assert.include(okData.artifact.csp, "default-src 'none'")
          assert.include(okData.markdownBlock, "openagents-html-render")
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "preview-test-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: `${srv.origin}/mcp`,
              headers: { authorization: `Bearer ${token}` }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )
    } finally {
      if (prevDisableChrome === undefined) delete process.env["OA_PREVIEW_DISABLE_CHROME"]
      else process.env["OA_PREVIEW_DISABLE_CHROME"] = prevDisableChrome
      await closeServer(srv.server)
      await web.dispose()
      await closeServer(app.server)
      fs.rmSync(workspaceDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  }, 30_000)
})
