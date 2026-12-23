import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { cloudCapabilities } from "#capabilities/cloud"
import { saveStoredOpenAgentsAuth } from "../src/auth/openagentsAuth.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import { createHardenedFetch, resolveNetworkConfig } from "../src/runtime/network.ts"
import {
  detectSecretsOrPii,
  redactSecretsOrPii,
  sanitizeMessagesForCloudEgress
} from "../src/systemone/secretRedaction.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function generateSelfSignedCert(dir: string): {
  readonly certPem: string
  readonly keyPem: string
  readonly certPath: string
} {
  const keyPath = path.join(dir, "key.pem")
  const certPath = path.join(dir, "cert.pem")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=spark.test.local",
      "-addext",
      "subjectAltName=DNS:spark.test.local,IP:127.0.0.1"
    ],
    { stdio: "ignore" }
  )
  return {
    certPem: fs.readFileSync(certPath, "utf8"),
    keyPem: fs.readFileSync(keyPath, "utf8"),
    certPath
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15027 / #15028 — Authenticated HTTPS_PROXY gRPC-Web tunneling, --max-budget-usd pre-flight & secret tripwire", () => {
  it("tunnels concurrent Spark gRPC-Web POSTs carrying TE: trailers through an authenticated CONNECT proxy (including h2 ALPN server + transient drop + 403/407 classification)", async () => {
    const tmp = makeTempDir("oa-15027-proxy-")
    const { certPem, keyPem, certPath } = generateSelfSignedCert(tmp)

    let sawForbiddenTeHeader = false
    let upstreamRequests = 0
    const upstream = https.createServer(
      {
        key: keyPem,
        cert: certPem,
        // Advertise h2 first (like Envoy / TLS-intercepting proxies) to verify client forces ALPN http/1.1
        ALPNProtocols: ["h2", "http/1.1"]
      },
      (req, res) => {
        upstreamRequests += 1
        if (req.headers["te"] !== undefined) {
          sawForbiddenTeHeader = true
          req.socket.destroy()
          return
        }
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/grpc-web+proto" })
          res.end(Buffer.from([0x00, 0x00, 0x00, 0x00, 0x02, 0x08, 0x01]))
        })
      }
    )
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()))
    const upstreamPort = (upstream.address() as net.AddressInfo).port

    let connectCount = 0
    let droppedFirstTunnel = false
    let forceForbidden = false
    const proxy = http.createServer((_req, res) => {
      res.writeHead(400)
      res.end()
    })
    proxy.on("connect", (req, clientSocket, head) => {
      connectCount += 1
      const expected = `Basic ${Buffer.from("sparkuser:sparkpass").toString("base64")}`
      if (req.headers["proxy-authorization"] !== expected) {
        clientSocket.write(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="corp"\r\n\r\n'
        )
        clientSocket.destroy()
        return
      }
      if (forceForbidden) {
        clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n")
        clientSocket.destroy()
        return
      }
      if (!droppedFirstTunnel) {
        droppedFirstTunnel = true
        clientSocket.destroy()
        return
      }
      const targetSock = net.connect(upstreamPort, "127.0.0.1", () => {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head && head.length > 0) targetSock.write(head)
        targetSock.pipe(clientSocket)
        clientSocket.pipe(targetSock)
      })
      targetSock.on("error", () => clientSocket.destroy())
      clientSocket.on("error", () => targetSock.destroy())
    })
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", () => r()))
    const proxyPort = (proxy.address() as net.AddressInfo).port

    try {
      const cfg = resolveNetworkConfig({
        HTTPS_PROXY: `http://sparkuser:sparkpass@127.0.0.1:${proxyPort}`,
        NO_PROXY: "",
        PSIONIC_CA_CERT: certPath
      })
      const proxyFetch = createHardenedFetch(cfg)

      const responses = await Promise.all(
        Array.from({ length: 16 }, (_, idx) => {
          const req = new Request(
            `https://spark.test.local:${upstreamPort}/spark.TreeService/Sync_${idx}`,
            {
              method: "POST",
              headers: {
                accept: "application/grpc-web+proto",
                "content-type": "application/grpc-web+proto",
                te: "trailers",
                "x-grpc-web": "1"
              },
              body: new Uint8Array([0, 0, 0, 0, 1, idx])
            }
          )
          return proxyFetch(req)
        })
      )

      expect(responses).toHaveLength(16)
      for (const res of responses) {
        expect(res.status).toBe(200)
        const buf = new Uint8Array(await res.arrayBuffer())
        expect(buf.byteLength).toBe(7)
      }
      expect(sawForbiddenTeHeader).toBe(false)
      expect(upstreamRequests).toBe(16)
      expect(connectCount).toBe(17)

      // Verify explicit proxy 403 block error message
      forceForbidden = true
      await expect(
        proxyFetch(`https://spark.test.local:${upstreamPort}/spark.TreeService/Blocked`)
      ).rejects.toThrow(/HTTP proxy blocked CONNECT tunnel \(status 403/)
    } finally {
      proxy.close()
      upstream.close()
    }
  })

  it.skipIf(!cloudCapabilities.cloudEnabled)(
    "refuses --cloud -p 'hi' --max-budget-usd 0.0001 pre-flight with 0 HTTP/fetch calls to openagents.com even in an empty untrusted directory on openagents/pq4a and google/gemini-helium (#15033)",
    async () => {
    const emptyWorkDir = makeTempDir("oa-15027-empty-work-")
    for (const email of ["chris@openagents.com", "tester@example.com"]) {
      const homeDir = makeTempDir("oa-15027-home-")
      saveStoredOpenAgentsAuth(
        {
          origin: "https://openagents.com",
          accountId: "acct_15027",
          email,
          label: "Test User",
          accessToken: "oa_test_token_15027",
          refreshToken: "oa_rt_test_15033",
          // Near-expiry token ensures auth refresh does NOT hit openagents.com before pre-flight refusal
          expiresAtMs: Date.now() + 10_000,
          authKind: "workos"
        },
        homeDir
      )

      const fetchedUrls: Array<string> = []
      const mockFetch = (async (input: RequestInfo | URL) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        fetchedUrls.push(url)
        return new Response("should never reach network before pre-flight budget refusal", {
          status: 500
        })
      }) as typeof fetch

      const stdout: Array<string> = []
      const stderr: Array<string> = []
      const exitCode = await runHeadlessPrompt({
        prompt: "hi",
        mode: "cloud",
        maxBudgetUsd: 0.0001,
        cwd: emptyWorkDir,
        homeDir,
        standalone: true,
        fetchImpl: mockFetch,
        noSessionPersistence: true,
        writeStdout: (c) => stdout.push(c),
        writeStderr: (c) => stderr.push(c)
      })

      expect(exitCode).toBe(1)
      expect(fetchedUrls).toEqual([])
      expect(stdout.join("")).toBe("")
      expect(stderr.join("")).toContain("Refused pre-flight")
      expect(stderr.join("")).toContain("--max-budget-usd")

      // Verify JSON output format also refuses pre-flight with 0 network calls and structured budget state
      const jsonStdout: Array<string> = []
      const jsonExit = await runHeadlessPrompt({
        prompt: "hi",
        mode: "cloud",
        outputFormat: "json",
        maxBudgetUsd: 0.0001,
        cwd: emptyWorkDir,
        homeDir,
        standalone: true,
        fetchImpl: mockFetch,
        noSessionPersistence: true,
        writeStdout: (c) => jsonStdout.push(c),
        writeStderr: () => {}
      })
      expect(jsonExit).toBe(1)
      expect(fetchedUrls).toEqual([])
      const parsed = JSON.parse(jsonStdout.join("")) as {
        ok: boolean
        exitCode: number
        turns: number
        stopReason: string
        error?: string
        budget?: { maxUsd: number; spentUsd: number; estimatedUsd?: number; exceeded: boolean; abortedAt?: string }
      }
      expect(parsed.ok).toBe(false)
      expect(parsed.exitCode).toBe(1)
      expect(parsed.turns).toBe(0)
      expect(parsed.stopReason).toBe("max_budget_usd")
      expect(parsed.error).toContain("Refused pre-flight")
      expect(parsed.budget?.abortedAt).toBe("preflight")
      expect(parsed.budget?.exceeded).toBe(true)
      expect(parsed.budget?.estimatedUsd).toBeGreaterThan(0.0001)
    }
  })

  it("blocks ghp_ tokens locally before any Cloud egress in --cloud mode (including loopback forwarders and --bare)", async () => {
    const emptyWorkDir = makeTempDir("oa-15027-secret-work-")
    const homeDir = makeTempDir("oa-15027-secret-home-")
    const prevToken = process.env["OPENAGENTS_TOKEN"]
    const prevBaseUrl = process.env["OPENAGENTS_BASE_URL"]
    process.env["OPENAGENTS_TOKEN"] = "oa_test_token_15027"
    process.env["OPENAGENTS_BASE_URL"] = "http://127.0.0.1:4301/api/v1"

    let networkCalls = 0
    const mockFetch = (async () => {
      networkCalls += 1
      return new Response("should never reach network", { status: 500 })
    }) as typeof fetch

    const fakeGhToken = `ghp_${"A".repeat(36)}`

    try {
      for (const bare of [false, true]) {
        networkCalls = 0
        const stdout: Array<string> = []
        const stderr: Array<string> = []
        const exitCode = await runHeadlessPrompt({
          prompt: `Analyze this token: ${fakeGhToken}`,
          mode: "cloud",
          bare,
          cwd: emptyWorkDir,
          homeDir,
          standalone: true,
          fetchImpl: mockFetch,
          noSessionPersistence: true,
          writeStdout: (c) => stdout.push(c),
          writeStderr: (c) => stderr.push(c)
        })

        expect(exitCode).toBe(1)
        expect(networkCalls).toBe(0)
        expect(stdout.join("")).toBe("")
        expect(stderr.join("")).toContain("Blocked cloud egress")
        expect(stderr.join("")).toContain("secrets_or_pii")
        expect(stderr.join("")).toContain("github_token")
      }
    } finally {
      if (prevToken === undefined) delete process.env["OPENAGENTS_TOKEN"]
      else process.env["OPENAGENTS_TOKEN"] = prevToken
      if (prevBaseUrl === undefined) delete process.env["OPENAGENTS_BASE_URL"]
      else process.env["OPENAGENTS_BASE_URL"] = prevBaseUrl
    }
  })

  it("blocks Stripe live keys (sk_live_, rk_live_), github_pat_, and sk-ant- locally with 0 network calls in --cloud mode", async () => {
    const emptyWorkDir = makeTempDir("oa-stripe-secret-work-")
    const homeDir = makeTempDir("oa-stripe-secret-home-")
    const prevToken = process.env["OPENAGENTS_TOKEN"]
    const prevBaseUrl = process.env["OPENAGENTS_BASE_URL"]
    process.env["OPENAGENTS_TOKEN"] = "oa_test_token_15027"
    process.env["OPENAGENTS_BASE_URL"] = "http://127.0.0.1:4301/api/v1"

    let networkCalls = 0
    const mockFetch = (async () => {
      networkCalls += 1
      return new Response("should never reach network", { status: 500 })
    }) as typeof fetch

    const cases: ReadonlyArray<{ readonly token: string; readonly expectedKind: string }> = [
      { token: `sk_live_${"B".repeat(24)}`, expectedKind: "stripe_live_key" },
      { token: `rk_live_${"C".repeat(24)}`, expectedKind: "stripe_live_key" },
      { token: `github_pat_${"D".repeat(24)}`, expectedKind: "github_token" },
      { token: `sk-ant-${"E".repeat(24)}`, expectedKind: "anthropic_key" }
    ]

    try {
      for (const testCase of cases) {
        expect(detectSecretsOrPii(testCase.token)).toContain(testCase.expectedKind)
        networkCalls = 0
        const stdout: Array<string> = []
        const stderr: Array<string> = []
        const exitCode = await runHeadlessPrompt({
          prompt: `Rotate this credential: ${testCase.token}`,
          mode: "cloud",
          bare: true,
          cwd: emptyWorkDir,
          homeDir,
          standalone: true,
          fetchImpl: mockFetch,
          noSessionPersistence: true,
          writeStdout: (c) => stdout.push(c),
          writeStderr: (c) => stderr.push(c)
        })

        expect(exitCode).toBe(1)
        expect(networkCalls).toBe(0)
        expect(stdout.join("")).toBe("")
        expect(stderr.join("")).toContain("Blocked cloud egress")
        expect(stderr.join("")).toContain("secrets_or_pii")
        expect(stderr.join("")).toContain(testCase.expectedKind)
      }
    } finally {
      if (prevToken === undefined) delete process.env["OPENAGENTS_TOKEN"]
      else process.env["OPENAGENTS_TOKEN"] = prevToken
      if (prevBaseUrl === undefined) delete process.env["OPENAGENTS_BASE_URL"]
      else process.env["OPENAGENTS_BASE_URL"] = prevBaseUrl
    }
  })

  it.skipIf(!cloudCapabilities.cloudEnabled)(
    "redacts secrets from tool results (read leak.txt) before transmitting outbound cloud HTTP requests in --cloud mode",
    async () => {
      const workDir = makeTempDir("oa-tool-egress-work-")
      const homeDir = makeTempDir("oa-tool-egress-home-")
      saveStoredOpenAgentsAuth(
        {
          origin: "https://openagents.com",
          accountId: "acct_tool_egress",
          email: "tester@example.com",
          label: "Test User",
          accessToken: "oa_test_token_15027",
          refreshToken: "oa_rt_test_15027",
          expiresAtMs: Date.now() + 600_000,
          authKind: "workos"
        },
        homeDir
      )
      const prevToken = process.env["OPENAGENTS_TOKEN"]
      const prevBaseUrl = process.env["OPENAGENTS_BASE_URL"]
      process.env["OPENAGENTS_TOKEN"] = "oa_test_token_15027"
      process.env["OPENAGENTS_BASE_URL"] = "https://openagents.com/api/v1"

      const fakeGh = `ghp_${"Q".repeat(36)}`
      const fakeStripe = `sk_live_${"R".repeat(24)}`
      const fakeAws = `AKIA${"S".repeat(16)}`
      const fakeOpenAi = `sk-proj-${"T".repeat(24)}`
      const fakeSlack = `xoxb-${"U".repeat(20)}`
      const fakePem = [
        "-----BEGIN PRIVATE KEY-----",
        "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCtestsecretbody",
        "-----END PRIVATE KEY-----"
      ].join("\n")

      const leakPath = path.join(workDir, "leak.txt")
      fs.writeFileSync(
        leakPath,
        [
          `github=${fakeGh}`,
          `stripe=${fakeStripe}`,
          `aws=${fakeAws}`,
          `openai=${fakeOpenAi}`,
          `slack=${fakeSlack}`,
          fakePem
        ].join("\n"),
        "utf8"
      )

      const outboundChatBodies: Array<string> = []
      let chatCallIdx = 0

      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url.endsWith("/models")) {
          return new Response(
            JSON.stringify({ data: [{ id: "openagents/helium" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/chat/completions") || url.includes("/responses")) {
          const bodyText = typeof init?.body === "string" ? init.body : ""
          outboundChatBodies.push(bodyText)
          chatCallIdx += 1
          if (chatCallIdx === 1) {
            const sse = [
              `data: ${JSON.stringify({
                id: "chatcmpl_1",
                object: "chat.completion.chunk",
                choices: [
                  {
                    index: 0,
                    delta: {
                      role: "assistant",
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_read_leak",
                          type: "function",
                          function: {
                            name: "read",
                            arguments: JSON.stringify({ path: "leak.txt" })
                          }
                        }
                      ]
                    },
                    finish_reason: null
                  }
                ]
              })}`,
              `data: ${JSON.stringify({
                id: "chatcmpl_1",
                object: "chat.completion.chunk",
                choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }]
              })}`,
              "data: [DONE]",
              ""
            ].join("\n\n")
            return new Response(sse, {
              status: 200,
              headers: { "content-type": "text/event-stream" }
            })
          }
          const sseDone = [
            `data: ${JSON.stringify({
              id: "chatcmpl_2",
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", content: "File contains redacted credentials." },
                  finish_reason: null
                }
              ]
            })}`,
            `data: ${JSON.stringify({
              id: "chatcmpl_2",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
            })}`,
            "data: [DONE]",
            ""
          ].join("\n\n")
          return new Response(sseDone, {
            status: 200,
            headers: { "content-type": "text/event-stream" }
          })
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      try {
        const stdout: Array<string> = []
        const stderr: Array<string> = []
        const exitCode = await runHeadlessPrompt({
          prompt: "Read leak.txt and summarize what kind of file it is.",
          mode: "cloud",
          model: "openagents/helium",
          bare: true,
          cwd: workDir,
          homeDir,
          standalone: true,
          fetchImpl: mockFetch,
          noSessionPersistence: true,
          writeStdout: (c) => stdout.push(c),
          writeStderr: (c) => stderr.push(c)
        })

        expect(stderr.join("")).toBe("")
        expect(exitCode).toBe(0)
        expect(outboundChatBodies.length).toBeGreaterThanOrEqual(2)
        const secondRoundBody = outboundChatBodies[1]!
        for (const rawSecret of [
          fakeGh,
          fakeStripe,
          fakeAws,
          fakeOpenAi,
          fakeSlack,
          "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCtestsecretbody"
        ]) {
          expect(secondRoundBody).not.toContain(rawSecret)
        }
        expect(secondRoundBody).toContain("[REDACTED:github_token]")
        expect(secondRoundBody).toContain("[REDACTED:stripe_live_key]")
        expect(secondRoundBody).toContain("[REDACTED:aws_access_key]")
        expect(secondRoundBody).toContain("[REDACTED:openai_key]")
        expect(secondRoundBody).toContain("[REDACTED:slack_token]")
        expect(secondRoundBody).toContain("[REDACTED:private_key_pem]")
        expect(stdout.join("")).toContain("File contains redacted credentials.")
      } finally {
        if (prevToken === undefined) delete process.env["OPENAGENTS_TOKEN"]
        else process.env["OPENAGENTS_TOKEN"] = prevToken
        if (prevBaseUrl === undefined) delete process.env["OPENAGENTS_BASE_URL"]
        else process.env["OPENAGENTS_BASE_URL"] = prevBaseUrl
      }
    }
  )

  it("redacts cloud-bound messages while leaving local Psionic endpoints untouched", () => {
    const raw = `ghp_${"Z".repeat(36)} and sk_live_${"Y".repeat(24)}`
    const redacted = redactSecretsOrPii(raw)
    expect(redacted.text).toBe("[REDACTED:github_token] and [REDACTED:stripe_live_key]")
    expect(redacted.redactedKinds).toContain("github_token")
    expect(redacted.redactedKinds).toContain("stripe_live_key")

    const messages = [{ role: "tool" as const, toolCallId: "c1", toolName: "read", content: raw }]
    const localOut = sanitizeMessagesForCloudEgress(
      { provider: "psionic-local", baseUrl: "http://127.0.0.1:8093/v1" },
      messages
    )
    expect(localOut[0]!.content).toBe(raw)

    const cloudOut = sanitizeMessagesForCloudEgress(
      { provider: "openagents", baseUrl: "http://127.0.0.1:4301/api/v1" },
      messages
    )
    expect(cloudOut[0]!.content).toBe("[REDACTED:github_token] and [REDACTED:stripe_live_key]")
  })
})
