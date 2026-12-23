import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Scope from "effect/Scope"
import { describe, expect, it } from "vitest"
import { ServerFetch } from "../fetch.ts"
import {
  MOBILE_CLIENT_MCP_TOOL_NAMES,
  SESSION_HOST_MCP_TOOLS,
  createMobileClientMcpBroker
} from "../index.ts"
import { HostPairingCoordinator } from "../pairingAuth.ts"

describe("Consent-Gated Reverse Mobile MCP Broker & Routes (#15047)", () => {
  it("streams client_mcp.request SSE events, enforces paired_remote reply auth, settles single-winner replies, and rejects unsafe schemes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-client-mcp-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const masterToken = "mcp_owner_secret_15047"
      const coordinator = new HostPairingCoordinator({ stateDir: path.join(tmpDir, "pairing") })
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpDir,
          pairingCoordinator: coordinator,
          clientMcpDefaultTimeoutMs: 5_000
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // Pair two mobile devices so we can verify single-winner 409 race safety
      const mintPairToken = async (deviceName: string): Promise<string> => {
        const pairRes = await built.handler(
          new Request("http://127.0.0.1/api/pair", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${masterToken}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ hostName: "Workstation", port: 49375 })
          })
        )
        expect(pairRes.status).toBe(200)
        const pairJson = (await pairRes.json()) as { code: string }

        const redeemRes = await built.handler(
          new Request("http://127.0.0.1/api/pair/redeem", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: pairJson.code, deviceName })
          })
        )
        expect(redeemRes.status).toBe(200)
        const redeemJson = (await redeemRes.json()) as { sessionToken: string }
        return redeemJson.sessionToken
      }

      const phoneTokenA = await mintPairToken("iPhone 16 Pro")
      const phoneTokenB = await mintPairToken("Pixel 9 Pro")

      // Create a session
      const createRes = await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ title: "Voice + Mobile MCP Session", cwd: tmpDir })
        })
      )
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { id: string }
      const sessionID = created.id

      // Subscribe to SSE `/api/event` as Phone A
      const sseAbort = new AbortController()
      const sseEvents: Array<{ type: string; data: Record<string, unknown> }> = []
      const sseRes = await built.handler(
        new Request("http://127.0.0.1/api/event", {
          headers: {
            Authorization: `Bearer ${phoneTokenA}`,
            Accept: "text/event-stream"
          },
          signal: sseAbort.signal
        })
      )
      expect(sseRes.status).toBe(200)
      const sseReader = sseRes.body!.getReader()
      const decoder = new TextDecoder()
      const sseLoop = (async () => {
        let buf = ""
        let curEvent = "message"
        let dataLines: Array<string> = []
        try {
          while (true) {
            const { done, value } = await sseReader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            let nl = buf.indexOf("\n")
            while (nl >= 0) {
              const line = buf.slice(0, nl).replace(/\r$/, "")
              buf = buf.slice(nl + 1)
              if (line === "") {
                if (dataLines.length > 0) {
                  const parsed = JSON.parse(dataLines.join("\n")) as {
                    type: string
                    data: Record<string, unknown>
                  }
                  sseEvents.push({ type: curEvent, data: parsed.data })
                }
                curEvent = "message"
                dataLines = []
              } else if (line.startsWith("event:")) {
                curEvent = line.slice(6).trim()
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim())
              }
              nl = buf.indexOf("\n")
            }
          }
        } catch {
          // Aborted on cleanup
        }
      })()

      // Paired phone MUST NOT be allowed to forge a reverse-MCP request (403)
      const forgedReq = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${phoneTokenA}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            toolName: "mobile.open_url",
            args: { url: "https://openagents.com" }
          })
        })
      )
      expect(forgedReq.status).toBe(403)

      // Unsafe javascript: scheme MUST be rejected (400)
      const badSchemeRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            toolName: "mobile.open_url",
            args: { url: "javascript:alert(1)" }
          })
        })
      )
      expect(badSchemeRes.status).toBe(400)

      // Dispatch `mobile.capture_photo` from local_owner session and await consent
      const requestPromise = built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            toolName: "mobile.capture_photo",
            args: { prompt: "Snap whiteboard architecture diagram", preferCamera: true }
          })
        })
      )

      // Wait for SSE `client_mcp.request` frame to arrive on Phone A
      const deadline = Date.now() + 3_000
      while (!sseEvents.some((ev) => ev.type === "client_mcp.request")) {
        if (Date.now() > deadline) throw new Error("Timed out waiting for client_mcp.request SSE")
        await new Promise((r) => setTimeout(r, 15))
      }
      const reqEvent = sseEvents.find((ev) => ev.type === "client_mcp.request")!
      const callId = String(reqEvent.data["callId"])
      expect(reqEvent.data["toolName"]).toBe("mobile.capture_photo")
      expect(callId.startsWith("cmcp_")).toBe(true)

      // Pending list includes the active request before consent
      const pendingRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/pending`, {
          headers: { Authorization: `Bearer ${phoneTokenA}` }
        })
      )
      expect(pendingRes.status).toBe(200)
      const pendingJson = (await pendingRes.json()) as { requests: Array<{ callId: string }> }
      expect(pendingJson.requests.map((r) => r.callId)).toContain(callId)

      // Local owner MUST NOT be allowed to self-settle `client-mcp/reply` (403)
      const ownerSelfApprove = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ callId, approved: true, result: { bypassed: true } })
        })
      )
      expect(ownerSelfApprove.status).toBe(403)

      // Phone A explicitly confirms and returns attachment metadata
      const approveRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${phoneTokenA}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            callId,
            approved: true,
            result: {
              attachments: [{ fileName: "whiteboard.jpg", mediaType: "image/jpeg", width: 1568 }]
            }
          })
        })
      )
      expect(approveRes.status).toBe(200)

      // Phone B racing late receives deterministic 409 ClientMcpAlreadySettledError
      const raceLoserRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${phoneTokenB}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ callId, approved: false })
        })
      )
      expect(raceLoserRes.status).toBe(409)

      const settledRequestRes = await requestPromise
      expect(settledRequestRes.status).toBe(200)
      const settledJson = (await settledRequestRes.json()) as {
        ok: boolean
        approved: boolean
        result: { attachments: Array<{ fileName: string }> }
      }
      expect(settledJson.ok).toBe(true)
      expect(settledJson.approved).toBe(true)
      expect(settledJson.result.attachments[0]?.fileName).toBe("whiteboard.jpg")

      // Timeout path returns 408 cleanly when user ignores prompt
      const timeoutRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            toolName: "mobile.share_file",
            args: { title: "Release summary", text: "All tests green" },
            timeoutMs: 120
          })
        })
      )
      expect(timeoutRes.status).toBe(408)
      const timeoutBody = (await timeoutRes.json()) as { ok: boolean; timedOut: boolean; approved: boolean }
      expect(timeoutBody.ok).toBe(false)
      expect(timeoutBody.timedOut).toBe(true)
      expect(timeoutBody.approved).toBe(false)

      sseAbort.abort()
      await sseLoop
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("rejects SSRF pushNotifyUrl on redeemOffer without burning pairing code, cancels pending MCP on session.removed, and dispatches via /mcp", async () => {
    expect(typeof createMobileClientMcpBroker).toBe("function")
    expect(MOBILE_CLIENT_MCP_TOOL_NAMES).toEqual([
      "mobile.capture_photo",
      "mobile.open_url",
      "mobile.share_file"
    ])
    expect(SESSION_HOST_MCP_TOOLS.map((t) => t.name)).toEqual(
      expect.arrayContaining(["mobile.capture_photo", "mobile.open_url", "mobile.share_file"])
    )

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-client-mcp-stage3-"))
    const scope = Effect.runSync(Scope.make())
    try {
      const masterToken = "mcp_owner_secret_stage3"
      const coordinator = new HostPairingCoordinator({ stateDir: path.join(tmpDir, "pairing") })
      const built = await Effect.runPromise(
        ServerFetch.makeWithContext({
          token: masterToken,
          defaultDirectory: tmpDir,
          pairingCoordinator: coordinator,
          clientMcpDefaultTimeoutMs: 5_000
        }).pipe(Effect.provideService(Scope.Scope, scope))
      )

      // 1. Mint offer -> SSRF pushNotifyUrl fails 400 WITHOUT burning the pairing code!
      const pairRes = await built.handler(
        new Request("http://127.0.0.1/api/pair", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ hostName: "Workstation", port: 49375 })
        })
      )
      const { code } = (await pairRes.json()) as { code: string }

      const ssrfRedeem = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code,
            deviceName: "Attacker",
            pushNotifyUrl: "http://169.254.169.254/v2/notify/metadata",
            pushPublicKey: "invalid"
          })
        })
      )
      expect(ssrfRedeem.status).toBe(400)

      // Same code STILL redeems cleanly when valid!
      const goodRedeem = await built.handler(
        new Request("http://127.0.0.1/api/pair/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, deviceName: "Legit iPhone" })
        })
      )
      expect(goodRedeem.status).toBe(200)
      const { sessionToken: phoneToken } = (await goodRedeem.json()) as { sessionToken: string }

      // 2. Create session & dispatch mobile.open_url via Streamable HTTP POST /mcp!
      const createRes = await built.handler(
        new Request("http://127.0.0.1/api/session", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ title: "MCP Loopback Dispatch", cwd: tmpDir })
        })
      )
      const { id: sessionID } = (await createRes.json()) as { id: string }

      const mcpCallPromise = built.handler(
        new Request("http://127.0.0.1/mcp", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 77,
            method: "tools/call",
            params: {
              name: "mobile.open_url",
              arguments: {
                sessionID,
                url: "https://openagents.com/docs",
                timeoutMs: 5_000
              }
            }
          })
        })
      )

      // Wait until pending request is registered, then settle from paired mobile token
      let pendingCallId = ""
      for (let attempt = 0; attempt < 40 && !pendingCallId; attempt++) {
        const pendingList = built.clientMcp.listPending(sessionID)
        if (pendingList.length > 0) {
          pendingCallId = pendingList[0]!.callId
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(pendingCallId.length).toBeGreaterThan(0)

      const replyRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/reply`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${phoneToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            callId: pendingCallId,
            approved: true,
            result: { openedUrl: "https://openagents.com/docs" }
          })
        })
      )
      expect(replyRes.status).toBe(200)

      const mcpCallRes = await mcpCallPromise
      expect(mcpCallRes.status).toBe(200)
      const mcpJson = (await mcpCallRes.json()) as {
        result: { isError?: boolean; structuredContent: { approved: boolean } }
      }
      expect(mcpJson.result.isError).toBeUndefined()
      expect(mcpJson.result.structuredContent.approved).toBe(true)

      // 3. Removing session cancels any in-flight client_mcp request immediately
      const doomedPromise = built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}/client-mcp/request`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${masterToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            toolName: "mobile.open_url",
            args: { url: "https://openagents.com" },
            timeoutMs: 30_000
          })
        })
      )
      while (built.clientMcp.listPending(sessionID).length === 0) {
        await new Promise((r) => setTimeout(r, 10))
      }
      const delRes = await built.handler(
        new Request(`http://127.0.0.1/api/session/${sessionID}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${masterToken}` }
        })
      )
      expect(delRes.status).toBe(200)
      const doomedRes = await doomedPromise
      expect(doomedRes.status).toBe(200)
      const doomedJson = (await doomedRes.json()) as {
        ok: boolean
        approved: boolean
        error?: string
      }
      expect(doomedJson.approved).toBe(false)
      expect(doomedJson.error).toBeDefined()
      expect(built.clientMcp.listPending(sessionID)).toHaveLength(0)
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
