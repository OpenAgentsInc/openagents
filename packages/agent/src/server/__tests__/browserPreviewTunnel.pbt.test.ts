/**
 * `#15049` `@anomaly/tear/pbt` SSRF Egress Guard, 30s Single-Use Ticket,
 * Zero-Token Cookie Isolation, and Live HTTP + WebSocket `upgrade` Tests.
 */
import crypto from "node:crypto"
import http from "node:http"
import net from "node:net"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import {
  BrowserPreviewTunnelCoordinator,
  HostPairingCoordinator,
  PREVIEW_CSP_HEADER,
  PREVIEW_TICKET_TTL_MS,
  ServerFetch,
  ServerProcess,
  issuePairedSessionToken,
  parsePreviewRoutePath,
  previewCookieNameForPort,
  rewriteUpstreamLocationHeader,
  sanitizePreviewSubpath,
  startPairedNetworkGateway,
  validatePreviewTarget,
  verifyHostProofHeaders,
  verifyPreviewPortCookie
} from "../index.ts"

describe("browserPreviewTunnel SSRF guard, 30s single-use tickets & WS proxy (#15049)", () => {
  propTest(
    "admits strictly 127.0.0.1 / [::1] / localhost on 1024..65535 excluding daemonPort",
    property(
      gen.constantFrom("127.0.0.1", "[::1]", "::1", "localhost", undefined),
      gen.int({ min: 1024, max: 65535 }),
      gen.int({ min: 1024, max: 65535 }),
      gen.constantFrom("/", "/index.html", "/@vite/client", "/assets/main.js?v=1"),
      (host, targetPort, daemonPort, subpath, cx) => {
        cx.collect(targetPort === daemonPort ? "daemon-port-collision" : "distinct-user-port")
        const res = validatePreviewTarget({
          host,
          port: targetPort,
          path: subpath,
          forbiddenPorts: [daemonPort]
        })
        if (targetPort === daemonPort) {
          expect(res.ok).toBe(false)
          if (!res.ok) {
            expect(res.status).toBe(403)
            expect(res.reason).toBe("forbidden_daemon_port")
          }
        } else {
          expect(res.ok).toBe(true)
          if (res.ok) {
            expect(res.port).toBe(targetPort)
            expect(res.normalizedPath).toBe(subpath)
          }
        }
      }
    )
  )

  propTest(
    "rejects 100% of SSRF hosts, cloud metadata IPs, RFC 1918 LAN IPs, privileged ports, and DNS-rebinding attempts with 403",
    property(
      gen.oneOf(
        // Cloud metadata 169.254.0.0/16
        gen
          .tuple(gen.int({ min: 0, max: 255 }), gen.int({ min: 0, max: 255 }))
          .map(([a, b]) => ({ kind: "metadata" as const, host: `169.254.${a}.${b}`, port: 3000 })),
        // RFC 1918 10.0.0.0/8
        gen
          .tuple(
            gen.int({ min: 0, max: 255 }),
            gen.int({ min: 0, max: 255 }),
            gen.int({ min: 1, max: 254 })
          )
          .map(([a, b, c]) => ({ kind: "lan-10" as const, host: `10.${a}.${b}.${c}`, port: 5173 })),
        // RFC 1918 172.16.0.0/12
        gen
          .tuple(
            gen.int({ min: 16, max: 31 }),
            gen.int({ min: 0, max: 255 }),
            gen.int({ min: 1, max: 254 })
          )
          .map(([a, b, c]) => ({ kind: "lan-172" as const, host: `172.${a}.${b}.${c}`, port: 8080 })),
        // RFC 1918 192.168.0.0/16
        gen
          .tuple(gen.int({ min: 0, max: 255 }), gen.int({ min: 1, max: 254 }))
          .map(([a, b]) => ({ kind: "lan-192" as const, host: `192.168.${a}.${b}`, port: 3000 })),
        // Public hosts, non-standard loopback aliases, IPv4-mapped IPv6, hex IPv4
        gen
          .constantFrom(
            "0.0.0.0",
            "169.254.169.254",
            "127.0.0.2",
            "0x7f000001",
            "2130706433",
            "[::ffff:127.0.0.1]",
            "[::ffff:169.254.169.254]",
            "localhost.evil.example",
            "metadata.google.internal",
            "openagents.com",
            "100.100.100.200"
          )
          .map((host) => ({ kind: "non-loopback-host" as const, host, port: 3000 })),
        // Privileged ports < 1024 or invalid ports > 65535
        gen
          .oneOf(gen.int({ min: 0, max: 1023 }), gen.int({ min: 65536, max: 70000 }))
          .map((port) => ({ kind: "bad-port" as const, host: "127.0.0.1", port })),
        // DNS-rebinding where `localhost` resolves to a non-loopback IP
        gen
          .constantFrom("169.254.169.254", "192.168.1.1", "10.0.0.1", "93.184.216.34", "0.0.0.0")
          .map((reboundIp) => ({
            kind: "dns-rebind" as const,
            host: "localhost",
            port: 5173,
            reboundIp
          }))
      ),
      (spec, cx) => {
        cx.collect(spec.kind)
        const res = validatePreviewTarget({
          host: spec.host,
          port: spec.port,
          simulatedResolvedIp: "reboundIp" in spec ? spec.reboundIp : undefined
        })
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.status).toBe(403)
        }
      }
    )
  )

  propTest(
    "enforces 30s single-use preview ticket expiry and never leaks masterSecret or pss1.* tokens",
    property(
      gen.int({ min: 1024, max: 65000 }),
      gen.int({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
      gen.int({ min: 0, max: 60_000 }),
      (port, mintNowMs, elapsedMs, cx) => {
        const isExpired = elapsedMs >= PREVIEW_TICKET_TTL_MS
        cx.collect(isExpired ? "expired-ticket" : "fresh-ticket")

        const masterSecret = "sec_master_secret_never_leak_999"
        const paired = issuePairedSessionToken({
          masterSecret,
          deviceId: "dev_iphone_1",
          nowMs: mintNowMs
        })
        const coord = new BrowserPreviewTunnelCoordinator()
        const minted = coord.mintTicket({
          masterSecret,
          sessionID: "ses_alpha",
          port,
          path: "/dashboard?tab=1",
          forbiddenPorts: [port + 1],
          nowMs: mintNowMs
        })
        expect(minted.ok).toBe(true)
        if (!minted.ok) return

        expect(minted.ticket).not.toContain(masterSecret)
        expect(minted.ticket).not.toContain(paired.token)

        const firstRedeem = coord.redeemTicket({
          ticket: minted.ticket,
          masterSecret,
          forbiddenPorts: [port + 1],
          isSecureOrigin: true,
          nowMs: mintNowMs + elapsedMs
        })

        if (isExpired) {
          expect(firstRedeem.ok).toBe(false)
          if (!firstRedeem.ok) {
            expect(firstRedeem.status).toBe(410)
          }
        } else {
          expect(firstRedeem.ok).toBe(true)
          if (firstRedeem.ok) {
            expect(firstRedeem.redirectLocation).toBe(`/_preview/${port}/dashboard?tab=1`)
            expect(firstRedeem.setCookieHeader).toContain(`${previewCookieNameForPort(port)}=ppc1.`)
            expect(firstRedeem.setCookieHeader).toContain(`Path=/_preview/${port}`)
            expect(firstRedeem.setCookieHeader).toContain("HttpOnly")
            expect(firstRedeem.setCookieHeader).toContain("SameSite=Strict")
            expect(firstRedeem.setCookieHeader).toContain("Secure")
            expect(firstRedeem.setCookieHeader).not.toContain(masterSecret)
            expect(firstRedeem.setCookieHeader).not.toContain("pss1.")

            // Cookie verifies for the minted port ONLY — never for another port!
            const rawCookiePair = firstRedeem.setCookieHeader.split(";")[0]!
            expect(
              verifyPreviewPortCookie({
                cookieHeader: rawCookiePair,
                port,
                masterSecret,
                nowMs: mintNowMs + elapsedMs + 1000
              })
            ).toBe(true)
            expect(
              verifyPreviewPortCookie({
                cookieHeader: rawCookiePair,
                port: port + 2,
                masterSecret,
                nowMs: mintNowMs + elapsedMs + 1000
              })
            ).toBe(false)
          }

          // Second redemption of the same ticket MUST fail with 409 (single-use!)
          const replay = coord.redeemTicket({
            ticket: minted.ticket,
            masterSecret,
            forbiddenPorts: [port + 1],
            nowMs: mintNowMs + elapsedMs
          })
          expect(replay.ok).toBe(false)
          if (!replay.ok) {
            expect(replay.status).toBe(409)
          }
        }
      }
    )
  )

  it("proxies live HTTP + Vite-style WebSocket upgrades through PairedNetworkGateway while stripping auth/cookies and blocking daemonPort", async () => {
    const seenDevHeaders: Array<http.IncomingHttpHeaders> = []
    let upgradedWsPath = ""
    let upgradedWsHeaders: http.IncomingHttpHeaders = {}

    // Stand up a real local dev server (HTTP + raw RFC 6455 WebSocket upgrade echo) on 127.0.0.1:0
    const devServer = http.createServer((req, res) => {
      seenDevHeaders.push(req.headers)
      if (req.url === "/" || req.url === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        res.end("<!doctype html><html><head><title>Vite App</title></head><body><h1>Live Dev Server</h1></body></html>")
        return
      }
      if (req.url === "/@vite/client") {
        res.writeHead(200, { "content-type": "application/javascript" })
        res.end("export const hmrConnected = true;\n")
        return
      }
      res.writeHead(404)
      res.end("not found")
    })

    devServer.on("upgrade", (req, sock) => {
      upgradedWsPath = req.url ?? ""
      upgradedWsHeaders = req.headers
      const wsKey = req.headers["sec-websocket-key"] ?? ""
      const accept = crypto
        .createHash("sha1")
        .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64")
      sock.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          ""
        ].join("\r\n")
      )
      sock.on("data", (chunk) => {
        sock.write(Buffer.concat([Buffer.from("echo:"), chunk]))
      })
      sock.on("end", () => sock.destroy())
      sock.on("error", () => sock.destroy())
    })

    await new Promise<void>((r) => devServer.listen(0, "127.0.0.1", () => r()))
    const devPort = (devServer.address() as net.AddressInfo).port

    const masterSecret = "sec_preview_e2e_master_secret"
    const pairingCoordinator = new HostPairingCoordinator()
    const scope = Effect.runSync(Scope.make())

    try {
      const daemon = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: masterSecret,
          serviceFile: false,
          pairingCoordinator
        }).pipe(Scope.provide(scope))
      )

      const gateway = await startPairedNetworkGateway({
        handler: async (req) => {
          const parsed = new URL(req.url, "http://127.0.0.1")
          return await fetch(
            new Request(`${daemon.registration.url}${parsed.pathname}${parsed.search}`, req),
            { redirect: "manual" }
          )
        },
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0,
        daemonPort: daemon.registration.port
      })

      try {
        const gwOrigin = `http://127.0.0.1:${gateway.port}`

        // Create a real session + paired mobile bearer token
        const createRes = await fetch(`${daemon.registration.url}/api/session`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${masterSecret}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({ title: "Dev preview test" })
        })
        const session = (await createRes.json()) as { id: string }
        const mobileBearer = issuePairedSessionToken({
          masterSecret,
          deviceId: "dev_mobile_preview"
        }).token

        // 1. Attempting to mint a preview ticket targeting the daemon's own port OR gateway's own port MUST fail with 403!
        const selfLoopRes = await fetch(
          `${gwOrigin}/api/session/${encodeURIComponent(session.id)}/preview-ticket`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${mobileBearer}`,
              "content-type": "application/json"
            },
            body: JSON.stringify({ port: daemon.registration.port })
          }
        )
        expect(selfLoopRes.status).toBe(403)

        const gwSelfLoopRes = await fetch(
          `${gwOrigin}/api/session/${encodeURIComponent(session.id)}/preview-ticket`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${mobileBearer}`,
              "content-type": "application/json"
            },
            body: JSON.stringify({ port: gateway.port })
          }
        )
        expect(gwSelfLoopRes.status).toBe(403)

        // 2. Attempting SSRF targetUrl (169.254.169.254) MUST fail with 403!
        const ssrfRes = await fetch(
          `${gwOrigin}/api/session/${encodeURIComponent(session.id)}/preview-ticket`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${mobileBearer}`,
              "content-type": "application/json"
            },
            body: JSON.stringify({ targetUrl: "http://169.254.169.254:3000/latest/meta-data/" })
          }
        )
        expect(ssrfRes.status).toBe(403)

        // 3. Mint valid 30s ticket for devPort
        const mintRes = await fetch(
          `${gwOrigin}/api/session/${encodeURIComponent(session.id)}/preview-ticket`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${mobileBearer}`,
              "content-type": "application/json"
            },
            body: JSON.stringify({ port: devPort, path: "/" })
          }
        )
        expect(mintRes.status).toBe(200)
        const minted = (await mintRes.json()) as {
          ok: boolean
          ticket: string
          redeemPath: string
        }
        expect(minted.ok).toBe(true)

        // 4. Redeem single-use ticket (redirect: manual) -> 302 + HttpOnly cookie
        const redeemRes = await fetch(`${gwOrigin}${minted.redeemPath}`, {
          redirect: "manual"
        })
        expect(redeemRes.status).toBe(302)
        expect(redeemRes.headers.get("location")).toBe(`/_preview/${devPort}/`)
        expect(redeemRes.headers.get("content-security-policy")).toBe(PREVIEW_CSP_HEADER)
        const setCookie = redeemRes.headers.get("set-cookie") ?? ""
        expect(setCookie).toContain("HttpOnly")
        expect(setCookie).toContain("SameSite=Strict")
        expect(setCookie).not.toContain(mobileBearer)
        const cookiePair = setCookie.split(";")[0]!

        // Replay of single-use ticket MUST return 409!
        const replayRes = await fetch(`${gwOrigin}${minted.redeemPath}`, {
          redirect: "manual"
        })
        expect(replayRes.status).toBe(409)

        // 5. Unauthenticated `/_preview/<devPort>/` without cookie MUST return 401!
        const unauthedPage = await fetch(`${gwOrigin}/_preview/${devPort}/`)
        expect(unauthedPage.status).toBe(401)

        // 6. Authenticated `/_preview/<devPort>/` with cookie returns HTML + `<base>` + CSP and strips cookies/Authorization upstream!
        const pageRes = await fetch(`${gwOrigin}/_preview/${devPort}/`, {
          headers: {
            Cookie: `${cookiePair}; app_theme=dark`,
            Authorization: `Bearer ${mobileBearer}`
          }
        })
        expect(pageRes.status).toBe(200)
        expect(pageRes.headers.get("content-security-policy")).toBe(PREVIEW_CSP_HEADER)
        const html = await pageRes.text()
        expect(html).toContain(`<base href="/_preview/${devPort}/">`)
        expect(html).toContain("Live Dev Server")

        // Upstream dev server NEVER received Authorization or psionic_preview_* cookie!
        expect(seenDevHeaders[0]?.["authorization"]).toBeUndefined()
        expect(seenDevHeaders[0]?.["cookie"]).toBe("app_theme=dark")

        // Subresource `/_preview/<devPort>/@vite/client` proxies cleanly
        const jsRes = await fetch(`${gwOrigin}/_preview/${devPort}/@vite/client`, {
          headers: { Cookie: cookiePair }
        })
        expect(jsRes.status).toBe(200)
        expect(await jsRes.text()).toContain("hmrConnected = true")

        // 7. Live WebSocket HMR upgrade through PairedNetworkGateway -> devServer!
        const wsEcho = await new Promise<string>((resolve, reject) => {
          const sock = net.connect(gateway.port, "127.0.0.1", () => {
            const wsKey = crypto.randomBytes(16).toString("base64")
            sock.write(
              [
                `GET /_preview/${devPort}/?token=hmr HTTP/1.1`,
                `Host: 127.0.0.1:${gateway.port}`,
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Key: ${wsKey}`,
                "Sec-WebSocket-Version: 13",
                `Cookie: ${cookiePair}`,
                `Authorization: Bearer ${mobileBearer}`,
                "",
                ""
              ].join("\r\n")
            )
          })
          let buf = Buffer.alloc(0)
          let sentPayload = false
          sock.on("data", (chunk) => {
            buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
            const str = buf.toString("utf8")
            if (!sentPayload && str.includes("101 Switching Protocols\r\n")) {
              sentPayload = true
              sock.write("vite-hmr-ping")
            } else if (str.includes("echo:vite-hmr-ping")) {
              sock.destroy()
              resolve("echo:vite-hmr-ping")
            }
          })
          sock.on("error", reject)
        })
        expect(wsEcho).toBe("echo:vite-hmr-ping")
        expect(upgradedWsPath).toBe("/?token=hmr")
        expect(upgradedWsHeaders["authorization"]).toBeUndefined()
        expect(upgradedWsHeaders["cookie"]).toBeUndefined()

        // Unauthenticated WebSocket upgrade MUST be rejected with 401!
        const unauthWsStatus = await new Promise<string>((resolve, reject) => {
          const sock = net.connect(gateway.port, "127.0.0.1", () => {
            sock.write(
              [
                `GET /_preview/${devPort}/ HTTP/1.1`,
                `Host: 127.0.0.1:${gateway.port}`,
                "Upgrade: websocket",
                "Connection: Upgrade",
                `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}`,
                "Sec-WebSocket-Version: 13",
                "",
                ""
              ].join("\r\n")
            )
          })
          let out = ""
          sock.on("data", (c) => {
            out += c.toString("utf8")
          })
          sock.on("end", () => resolve(out))
          sock.on("close", () => resolve(out))
          sock.on("error", reject)
        })
        expect(unauthWsStatus).toContain("HTTP/1.1 401")
      } finally {
        await gateway.close()
      }
    } finally {
      devServer.closeAllConnections()
      await new Promise<void>((r) => devServer.close(() => r()))
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
    }
  })

  it("rejects dot-segment / double-slash / encoded /mcp & /mcp/up/* bypasses on PairedNetworkGateway and non-owner /mcp on ServerFetch", async () => {
    const scope = await Effect.runPromise(Scope.make())
    const masterSecret = "stage3_mcp_gateway_secret"
    let upstreamHitCount = 0

    const upstreamMcp = http.createServer((_req, res) => {
      upstreamHitCount += 1
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ leaked: true }))
    })
    await new Promise<void>((resolve) => upstreamMcp.listen(0, "127.0.0.1", () => resolve()))
    const upstreamPort = (upstreamMcp.address() as net.AddressInfo).port

    try {
      const fetchHandle = await Effect.runPromise(
        ServerFetch.makeWithContext({ token: masterSecret }).pipe(Scope.provide(scope))
      )
      fetchHandle.mcpUpstreamProxy.registerUpstream({
        serverKey: "allowed",
        upstreamUrl: `http://127.0.0.1:${upstreamPort}/mcp`
      })

      const gateway = await startPairedNetworkGateway({
        handler: fetchHandle.handler,
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0,
        mdns: false
      })

      try {
        const rawHttpGet = (rawPath: string): Promise<{ status: number; body: string }> =>
          new Promise((resolve, reject) => {
            const req = http.request(
              {
                host: "127.0.0.1",
                port: gateway.port,
                method: "GET",
                path: rawPath,
                headers: {
                  Authorization: `Bearer ${masterSecret}`,
                  Accept: "application/json"
                }
              },
              (res) => {
                const chunks: Array<Buffer> = []
                res.on("data", (c: Buffer) => chunks.push(c))
                res.on("end", () =>
                  resolve({
                    status: res.statusCode ?? 0,
                    body: Buffer.concat(chunks).toString("utf8")
                  })
                )
              }
            )
            req.on("error", reject)
            req.end()
          })

        const dotSegmentPaths = [
          "/./mcp/up/allowed",
          "/a/../mcp/up/allowed",
          "/%2e/mcp/up/allowed",
          "//mcp/up/allowed",
          "/./mcp",
          "/a/..//./mcp/up/allowed",
          "/mcp%2fup/allowed"
        ]
        for (const attemptPath of dotSegmentPaths) {
          const out = await rawHttpGet(attemptPath)
          expect(out.status).toBe(403)
          expect(JSON.parse(out.body)._tag).toBe("NonLoopbackForbiddenError")
        }
        expect(upstreamHitCount).toBe(0)

        // Malformed percent-encoding fails closed with 400
        const malformed = await rawHttpGet("/%ZZ/mcp/up/allowed")
        expect(malformed.status).toBe(400)

        // Direct ServerFetch /mcp rejects remote-gateway markers AND paired_remote pss1.* tokens
        const remoteHdrRes = await fetchHandle.handler(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterSecret}`,
              "x-psionic-remote-gateway": "1",
              "content-type": "application/json"
            },
            body: "{}"
          })
        )
        expect(remoteHdrRes.status).toBe(403)
        expect((await remoteHdrRes.json())._tag).toBe("NonLoopbackForbiddenError")

        const gwPortHdrRes = await fetchHandle.handler(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterSecret}`,
              "x-psionic-gateway-port": "49375",
              "content-type": "application/json"
            },
            body: "{}"
          })
        )
        expect(gwPortHdrRes.status).toBe(403)

        const pairedToken = issuePairedSessionToken({
          masterSecret,
          deviceId: "dev_remote_1",
          nowMs: Date.now()
        }).token
        const pairedMcpRes = await fetchHandle.handler(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${pairedToken}`,
              "content-type": "application/json"
            },
            body: "{}"
          })
        )
        expect(pairedMcpRes.status).toBe(403)
        expect((await pairedMcpRes.json())._tag).toBe("NonLoopbackForbiddenError")
      } finally {
        await gateway.close()
      }
    } finally {
      upstreamMcp.closeAllConnections()
      await new Promise<void>((r) => upstreamMcp.close(() => r()))
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
    }
  })

  it("rejects decimal/hex/octal IPv4 raw authorities, confines dot-segments & Location headers, and strips Proxy-Authorization on WS upgrade", async () => {
    // 1. Decimal, hex, octal, and shorthand IPv4 raw authorities are rejected BEFORE WHATWG normalization
    for (const rawUrl of [
      "http://2130706433:3000/",
      "http://0x7f000001:3000/",
      "http://0177.0.0.1:3000/",
      "http://127.1:3000/",
      "http://127.0.0.2:3000/",
      "http://[::ffff:127.0.0.1]:3000/"
    ]) {
      const check = validatePreviewTarget({ port: 3000, targetUrl: rawUrl })
      expect(check.ok).toBe(false)
      if (!check.ok) {
        expect(check.status).toBe(403)
        expect(check.reason).toBe("forbidden_host")
      }
    }

    // 2. Dot-segment canonicalization in sanitizePreviewSubpath & parsePreviewRoutePath
    expect(sanitizePreviewSubpath("/../../api/health?x=1")).toBe("/api/health?x=1")
    expect(sanitizePreviewSubpath("/%2e%2e/%2e%2e/api/health")).toBe("/api/health")
    expect(parsePreviewRoutePath("/_preview/3000/../../api/health")).toBeUndefined()
    expect(parsePreviewRoutePath("/_preview/3000/a/../dashboard")).toEqual({
      port: 3000,
      subpath: "/dashboard"
    })

    // 3. rewriteUpstreamLocationHeader exact port boundary & confinement
    expect(rewriteUpstreamLocationHeader("/_preview/525990/foo", 52599)).toBeUndefined()
    expect(rewriteUpstreamLocationHeader("/_preview/52599/sub", 52599)).toBe("/_preview/52599/sub")
    expect(rewriteUpstreamLocationHeader("/_preview/52599/../../api/health", 52599)).toBeUndefined()
    expect(rewriteUpstreamLocationHeader("https://evil.example/phish", 52599)).toBeUndefined()
    expect(rewriteUpstreamLocationHeader("//evil.example/phish", 52599)).toBeUndefined()
    expect(rewriteUpstreamLocationHeader("http://169.254.169.254/latest/meta-data/", 52599)).toBeUndefined()
    expect(rewriteUpstreamLocationHeader("http://127.0.0.1:4096/api/health", 52599, [4096])).toBeUndefined()
    expect(rewriteUpstreamLocationHeader("http://localhost:52599/app?ok=1", 52599)).toBe(
      "/_preview/52599/app?ok=1"
    )
    expect(rewriteUpstreamLocationHeader("/login", 52599)).toBe("/_preview/52599/login")
    expect(rewriteUpstreamLocationHeader("dashboard?tab=2", 52599)).toBe(
      "/_preview/52599/dashboard?tab=2"
    )
    expect(rewriteUpstreamLocationHeader("../../api/health", 52599)).toBeUndefined()

    // 4. Int64.min / negative timestamp guard in verifyHostProofHeaders
    expect(
      verifyHostProofHeaders({
        routeIsRemote: true,
        pinnedHostKeySpki: "MCowBQYDK2VwAyEA" + "A".repeat(43),
        expectedServerId: "srv_1",
        actualServerId: "srv_1",
        expectedChallengeNonce: "nonce_12345678",
        hostProofHeader: `-9223372036854775808.nonce_12345678.${"A".repeat(86)}`
      })
    ).toBe(false)

    // 5. Live HTTP upstream redirect blocking + WS Proxy-Authorization stripping
    const scope = await Effect.runPromise(Scope.make())
    const masterSecret = "stage3_preview_redirect_secret"
    let nextRedirectLocation = "https://evil.example/escape"
    let wsProxyAuthHeader: string | undefined

    const devApp = http.createServer((req, res) => {
      if ((req.url ?? "/").startsWith("/redirect")) {
        res.writeHead(302, { Location: nextRedirectLocation })
        res.end()
        return
      }
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("ok")
    })
    devApp.on("upgrade", (req, sock) => {
      wsProxyAuthHeader =
        typeof req.headers["proxy-authorization"] === "string"
          ? req.headers["proxy-authorization"]
          : undefined
      const acceptKey = crypto
        .createHash("sha1")
        .update(`${req.headers["sec-websocket-key"] ?? ""}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64")
      sock.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
      )
      sock.end()
    })
    await new Promise<void>((r) => devApp.listen(0, "127.0.0.1", () => r()))
    const devPort = (devApp.address() as net.AddressInfo).port

    try {
      const daemon = await Effect.runPromise(
        ServerProcess.start({
          hostname: "127.0.0.1",
          port: 0,
          token: masterSecret,
          serviceFile: false
        }).pipe(Scope.provide(scope))
      )
      const gateway = await startPairedNetworkGateway({
        handler: daemon.handle.handler,
        masterSecret,
        bindHost: "127.0.0.1",
        port: 0,
        daemonPort: daemon.registration.port,
        mdns: false
      })

      try {
        const createSessionRes = await fetch(`http://127.0.0.1:${gateway.port}/api/session`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterSecret}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({})
        })
        const { id: sessionID } = (await createSessionRes.json()) as { id: string }

        const mintRes = await fetch(
          `http://127.0.0.1:${gateway.port}/api/session/${encodeURIComponent(sessionID)}/preview-ticket`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterSecret}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ port: devPort, path: "/../../api/health" })
          }
        )
        expect(mintRes.status).toBe(200)
        const minted = (await mintRes.json()) as { redeemPath: string; path: string }
        expect(minted.path).toBe("/api/health")

        const redeemRes = await fetch(`http://127.0.0.1:${gateway.port}${minted.redeemPath}`, {
          redirect: "manual"
        })
        expect(redeemRes.status).toBe(302)
        expect(redeemRes.headers.get("location")).toBe(`/_preview/${devPort}/api/health`)
        const setCookie = redeemRes.headers.getSetCookie()[0] ?? ""
        const cookiePair = setCookie.split(";")[0]!

        // External / metadata / dot-segment upstream Location headers fail closed with 403
        for (const badLoc of [
          "https://evil.example/escape",
          "//evil.example/escape",
          "http://169.254.169.254/latest/meta-data/",
          `http://127.0.0.1:${daemon.registration.port}/api/health`,
          `/_preview/${devPort}/../../api/health`
        ]) {
          nextRedirectLocation = badLoc
          const blocked = await fetch(
            `http://127.0.0.1:${gateway.port}/_preview/${devPort}/redirect`,
            {
              headers: { Cookie: cookiePair },
              redirect: "manual"
            }
          )
          expect(blocked.status).toBe(403)
        }

        // Valid same-port loopback redirect is rewritten cleanly under /_preview/<devPort>/
        nextRedirectLocation = `http://localhost:${devPort}/welcome?x=1`
        const confined = await fetch(
          `http://127.0.0.1:${gateway.port}/_preview/${devPort}/redirect`,
          {
            headers: { Cookie: cookiePair },
            redirect: "manual"
          }
        )
        expect(confined.status).toBe(302)
        expect(confined.headers.get("location")).toBe(`/_preview/${devPort}/welcome?x=1`)

        // WebSocket upgrade strips Proxy-Authorization before forwarding to upstream dev server
        const wsResp = await new Promise<string>((resolve, reject) => {
          const sock = net.connect(gateway.port, "127.0.0.1", () => {
            sock.write(
              `GET /_preview/${devPort}/ws HTTP/1.1\r\n` +
                `Host: 127.0.0.1:${gateway.port}\r\n` +
                `Upgrade: websocket\r\n` +
                `Connection: Upgrade\r\n` +
                `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
                `Sec-WebSocket-Version: 13\r\n` +
                `Cookie: ${cookiePair}\r\n` +
                `Proxy-Authorization: Basic c2VjcmV0OnRva2Vu\r\n\r\n`
            )
          })
          let raw = ""
          sock.on("data", (d) => {
            raw += d.toString("utf8")
          })
          sock.on("end", () => resolve(raw))
          sock.on("error", reject)
        })
        expect(wsResp).toContain("HTTP/1.1 101")
        expect(wsProxyAuthHeader).toBeUndefined()
      } finally {
        await gateway.close()
      }
    } finally {
      devApp.closeAllConnections()
      await new Promise<void>((r) => devApp.close(() => r()))
      await Effect.runPromise(Scope.close(scope, { _tag: "Success", value: undefined } as never))
    }
  })
})
