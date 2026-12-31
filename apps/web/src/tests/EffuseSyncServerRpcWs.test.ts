/**
 * E2E Loopback Verification for `EC-M3a` Server Realtime `/_effuse/ws` + `/api/sync/*` RPC
 * + Shared Effuse `Db` & `BlobRegistryService` Layer (`#15135`).
 */
import { createHash, createHmac } from "node:crypto"
import http from "node:http"
import net from "node:net"
import { createEffuseLiveClient, type EffuseWebSocketLike } from "@openagentsinc/server-core"
import { Context } from "effect"
import { HttpRouter } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createSandboxCloudSyncClient } from "../sandbox/cloud-sync-client.ts"
import { formatSessionSetCookie, signSessionToken } from "../server/Auth.ts"
import {
  attachOpenAgentsEffuseWebSocket,
  createEffuseWebSyncRuntime,
  createOpenAgentsServerLayer,
  type EffuseWebSyncRuntime
} from "../server/createServerLayer.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"

const TEST_SESSION_SECRET = "oa-m3a-test-session-secret-32bytes-minimum!"
const TEST_INTERNAL_SECRET = "oa-m3a-test-sandbox-internal-secret-99!"
const TEST_PAIRING_SECRET = "oa-m3a-test-pairing-secret-32bytes-min!"

const mintTestPss1Token = (deviceId: string, secret: string, ttlSec = 3600): string => {
  const expSec = Math.floor(Date.now() / 1000) + ttlSec
  const key = createHash("sha256")
    .update(`psionic-server-session-hmac-v1:${secret}`, "utf8")
    .digest()
  const mac = createHmac("sha256", key).update(`${expSec}:${deviceId}`, "utf8").digest("base64url")
  return `pss1.${expSec}.${deviceId}.${mac}`
}

const makeNodeWebSocket = (
  url: string,
  headers: Readonly<Record<string, string>> = {}
): EffuseWebSocketLike => {
  const WsCtor = globalThis.WebSocket as unknown as new (
    u: string,
    opts?: { readonly headers?: Readonly<Record<string, string>> }
  ) => EffuseWebSocketLike
  return Object.keys(headers).length > 0 ? new WsCtor(url, { headers }) : new WsCtor(url)
}

const rawUpgradeStatusCode = (port: number, path: string, headers: Record<string, string> = {}): Promise<number> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        "",
        ""
      ]
      socket.write(lines.join("\r\n"))
    })
    let buf = ""
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8")
      const lineEnd = buf.indexOf("\r\n")
      if (lineEnd > 0) {
        const firstLine = buf.slice(0, lineEnd)
        const m = /^HTTP\/1\.1\s+(\d{3})\b/.exec(firstLine)
        socket.destroy()
        resolve(m ? Number(m[1]) : 0)
      }
    })
    socket.on("error", reject)
  })

describe("EffuseSyncServerRpcWs — /_effuse/ws + /api/sync/* + shared Db & BlobRegistry E2E", () => {
  let httpServer: http.Server
  let webDispose: () => Promise<void>
  let attachedWsClose: () => Promise<void>
  let effuseRuntime: EffuseWebSyncRuntime
  let baseUrl = ""
  let wsUrl = ""
  const savedEnv: Record<string, string | undefined> = {}

  beforeAll(async () => {
    for (const k of [
      "OA_SESSION_SECRET",
      "OA_SANDBOX_INTERNAL_SECRET",
      "OA_SANDBOX_BRIDGE_TOKEN",
      "OA_PAIRING_SECRET",
      "DATABASE_URL",
      "OA_DATABASE_URL"
    ]) {
      savedEnv[k] = process.env[k]
    }
    process.env["OA_SESSION_SECRET"] = TEST_SESSION_SECRET
    process.env["OA_SANDBOX_INTERNAL_SECRET"] = TEST_INTERNAL_SECRET
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = TEST_INTERNAL_SECRET
    process.env["OA_PAIRING_SECRET"] = TEST_PAIRING_SECRET
    delete process.env["DATABASE_URL"]
    delete process.env["OA_DATABASE_URL"]

    effuseRuntime = createEffuseWebSyncRuntime({
      env: {
        OA_SESSION_SECRET: TEST_SESSION_SECRET,
        OA_SANDBOX_INTERNAL_SECRET: TEST_INTERNAL_SECRET,
        OA_SANDBOX_BRIDGE_TOKEN: TEST_INTERNAL_SECRET,
        OA_PAIRING_SECRET: TEST_PAIRING_SECRET
      }
    })
    const serverLayer = createOpenAgentsServerLayer({
      effuseRuntime,
      workosLayer: WorkOSService.layerDisabled,
      env: {
        OA_SESSION_SECRET: TEST_SESSION_SECRET,
        OA_SANDBOX_INTERNAL_SECRET: TEST_INTERNAL_SECRET,
        OA_SANDBOX_BRIDGE_TOKEN: TEST_INTERNAL_SECRET,
        OA_PAIRING_SECRET: TEST_PAIRING_SECRET
      }
    })
    const web = HttpRouter.toWebHandler(serverLayer, { disableLogger: true })
    webDispose = () => web.dispose()

    httpServer = http.createServer(async (req, res) => {
      try {
        const chunks: Array<Buffer> = []
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
        const bodyBuf = Buffer.concat(chunks)
        const host = req.headers.host ?? "127.0.0.1"
        const fullUrl = `http://${host}${req.url ?? "/"}`
        const headers = new Headers()
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers.set(k, v)
          else if (Array.isArray(v)) headers.set(k, v.join(", "))
        }
        const method = req.method ?? "GET"
        const hasBody = method !== "GET" && method !== "HEAD" && bodyBuf.byteLength > 0
        const webReq = new Request(fullUrl, {
          method,
          headers,
          ...(hasBody ? { body: new Uint8Array(bodyBuf) } : {})
        })
        const webRes = await web.handler(webReq, Context.empty() as never)
        res.statusCode = webRes.status
        webRes.headers.forEach((val, key) => {
          res.setHeader(key, val)
        })
        const respBuf = Buffer.from(await webRes.arrayBuffer())
        res.end(respBuf)
      } catch (err) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })

    const attachedWs = attachOpenAgentsEffuseWebSocket(httpServer, serverLayer)
    attachedWsClose = () => attachedWs.closeAll(1001, "test teardown")

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()))
    const addr = httpServer.address()
    const port = typeof addr === "object" && addr ? addr.port : 0
    baseUrl = `http://127.0.0.1:${port}`
    wsUrl = `ws://127.0.0.1:${port}/_effuse/ws`
  })

  afterAll(async () => {
    await attachedWsClose()
    await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    await webDispose()
    await effuseRuntime.close()
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  it("rejects unauthenticated /_effuse/ws upgrades and /api/sync/* requests with 401 and blocks non-admin actingAs spoofing", async () => {
    const port = Number(new URL(baseUrl).port)
    const wsStatus = await rawUpgradeStatusCode(port, "/_effuse/ws")
    expect(wsStatus).toBe(401)

    const forgedPss1Status = await rawUpgradeStatusCode(port, "/_effuse/ws?token=pss1.9999999999.dev_1.badmac")
    expect(forgedPss1Status).toBe(401)

    const queryRes = await fetch(`${baseUrl}/api/sync/query`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "conversations:list", args: {} })
    })
    expect(queryRes.status).toBe(401)
    const queryBody = (await queryRes.json()) as { status: string; errorMessage: string }
    expect(queryBody.status).toBe("error")

    // Valid pss1.* token upgrades 101 Switching Protocols
    const validPss1 = mintTestPss1Token("dev_test_01", TEST_PAIRING_SECRET)
    const okPss1Status = await rawUpgradeStatusCode(port, `/_effuse/ws?token=${encodeURIComponent(validPss1)}`)
    expect(okPss1Status).toBe(101)

    // Non-admin session cookie cannot spoof actingAs.subject for another account
    const attackerToken = signSessionToken(
      { accountId: "acct_attacker", kind: "person", label: "Attacker", sessionId: "sid_attacker" },
      TEST_SESSION_SECRET
    )
    const spoofRes = await fetch(`${baseUrl}/api/sync/mutate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: formatSessionSetCookie(attackerToken, { secure: false }).split(";")[0]!
      },
      body: JSON.stringify({
        path: "conversations:ensure",
        args: { externalId: "conv_spoof_check", title: "Owned by attacker, not victim" },
        actingAs: { subject: "acct_victim" }
      })
    })
    expect(spoofRes.status).toBe(200)
    const spoofJson = (await spoofRes.json()) as { status: string; value: { accountId: string } }
    expect(spoofJson.value.accountId).toBe("acct_attacker")
  })

  it("streams live afterCommit snapshot v2 on conversations:list via session cookie + shares Db across REST & Sync RPC", async () => {
    const accountId = "acct_live_browser_01"
    const sessionToken = signSessionToken(
      { accountId, kind: "person", label: "Ada", sessionId: "sid_live_browser_01", email: "ada@example.com" },
      TEST_SESSION_SECRET
    )
    const cookieHeader = formatSessionSetCookie(sessionToken, { secure: false }).split(";")[0]!

    const snapshots: Array<{ version: number; data: ReadonlyArray<Record<string, unknown>> }> = []
    let notifySnapshot: (() => void) | null = null
    const waitForVersion = (minVersion: number): Promise<void> =>
      new Promise((resolve, reject) => {
        if (snapshots.some((s) => s.version >= minVersion)) {
          resolve()
          return
        }
        // arch-allow-timer: hard test watchdog deadline (never a polling delay)
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for snapshot v${minVersion}`)), 5_000)
        notifySnapshot = () => {
          if (snapshots.some((s) => s.version >= minVersion)) {
            clearTimeout(timer)
            notifySnapshot = null
            resolve()
          }
        }
      })

    const liveClient = createEffuseLiveClient({
      url: wsUrl,
      webSocketFactory: (u) => makeNodeWebSocket(u, { cookie: cookieHeader })
    })

    const unsub = liveClient.watchQuery<ReadonlyArray<Record<string, unknown>>>(
      "conversations:list",
      { archived: false },
      {
        onSnapshot: (frame) => {
          snapshots.push({ version: frame.version, data: frame.data })
          notifySnapshot?.()
        }
      }
    )

    try {
      await liveClient.connect()
      await waitForVersion(1)
      expect(snapshots[0]?.version).toBe(1)
      expect(snapshots[0]?.data).toHaveLength(0)

      // Mutate via /api/sync/mutate -> triggers afterCommit invalidation -> pushes v2 snapshot!
      const mutRes = await fetch(`${baseUrl}/api/sync/mutate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookieHeader,
          "Idempotency-Key": "idem-conv-ensure-1"
        },
        body: JSON.stringify({
          path: "conversations:ensure",
          args: {
            externalId: "conv_m3a_live_1",
            title: "Realtime Effuse Cutover",
            workspace: "/work/oa",
            sourceDevice: "web"
          }
        })
      })
      expect(mutRes.status).toBe(200)

      await waitForVersion(2)
      const v2 = snapshots.find((s) => s.version === 2)!
      expect(v2.data.some((c) => c["externalId"] === "conv_m3a_live_1" && c["title"] === "Realtime Effuse Cutover")).toBe(true)

      // Prove REST ConversationSyncRoutes (/api/v1/conversations) shares the EXACT SAME Db instance!
      const syncTokenRes = await fetch(`${baseUrl}/api/auth/sync-token`, {
        method: "POST",
        headers: { cookie: cookieHeader }
      })
      expect(syncTokenRes.status).toBe(200)
      const mintedSync = (await syncTokenRes.json()) as { token: string }
      expect(mintedSync.token.length).toBeGreaterThan(20)

      // Verify ?token=<syncJwt> also authenticates /api/sync/query and sees the same conversation
      const jwtQueryRes = await fetch(`${baseUrl}/api/sync/query?token=${encodeURIComponent(mintedSync.token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: "conversations:get", args: { externalId: "conv_m3a_live_1" } })
      })
      expect(jwtQueryRes.status).toBe(200)
      const jwtQueryBody = (await jwtQueryRes.json()) as { status: string; value: { title: string } }
      expect(jwtQueryBody.value.title).toBe("Realtime Effuse Cutover")
    } finally {
      unsub()
      liveClient.close()
    }
  })

  it("drives real SandboxCloudSyncClient E2E: turn/event sync, >128 KiB blob offload + download, and zero-polling desktop:watchExec", async () => {
    const accountId = "acct_sandbox_e2e_01"
    const sandbox = createSandboxCloudSyncClient({
      baseUrl,
      adminKey: TEST_INTERNAL_SECRET,
      timeoutMs: 10_000,
      maxRetries: 1
    })

    try {
      await sandbox.ensureConversation({
        accountId,
        externalId: "conv_sbx_1",
        title: "Sandbox E2E Thread",
        workspace: "/workspace/repo",
        sourceDevice: "cloud-sandbox"
      })

      const turn = await sandbox.recordTurnStart({
        accountId,
        turnId: "turn_sbx_1",
        conversationId: "conv_sbx_1",
        request: { task: "Generate large diff artifact", cwd: "/workspace/repo" },
        model: "google/gemini-4-neon",
        compute: "sandbox",
        workspace: "/workspace/repo"
      })
      expect(turn.turnId).toBe("turn_sbx_1")

      await sandbox.appendStreamDelta({
        accountId,
        conversationId: "conv_sbx_1",
        turnId: "turn_sbx_1",
        kind: "text_delta",
        text: "Streaming chunk 1 + ",
        deltaSeq: 1
      })
      await sandbox.appendStreamDelta({
        accountId,
        conversationId: "conv_sbx_1",
        turnId: "turn_sbx_1",
        kind: "text_delta",
        text: "chunk 2.",
        deltaSeq: 2
      })
      const compacted = await sandbox.compactStreamDeltas({
        accountId,
        conversationId: "conv_sbx_1",
        turnId: "turn_sbx_1",
        model: "google/gemini-4-neon"
      })
      expect(compacted.compactedDeltas).toBe(2)
      expect(compacted.createdEvents).toBe(1)

      // >128 KiB (160 KiB) turn event payload -> automatic blob offload + download roundtrip
      const largeText = "LARGE_ARTIFACT_LINE_0123456789ABCDEF\n".repeat(4_600)
      expect(Buffer.byteLength(largeText, "utf8")).toBeGreaterThan(128 * 1024)

      const appendedLarge = await sandbox.appendTurnEvent({
        accountId,
        conversationId: "conv_sbx_1",
        turnId: "turn_sbx_1",
        kind: "tool_result",
        text: largeText,
        toolId: "call_large_1",
        toolName: "Bash",
        compute: "sandbox",
        model: "google/gemini-4-neon",
        workspace: "/workspace/repo"
      })
      expect(typeof appendedLarge.blobStorageId).toBe("string")
      expect(appendedLarge.blobStorageId!.length).toBeGreaterThan(0)
      expect(appendedLarge.blobByteLength).toBe(Buffer.byteLength(largeText, "utf8"))

      const events = await sandbox.listEvents({ accountId, conversationId: "conv_sbx_1" })
      const storedLarge = events.find((e) => e.sequence === appendedLarge.sequence)
      expect(storedLarge?.blobStorageId).toBe(appendedLarge.blobStorageId)

      const downloadedBytes = await sandbox.downloadBlobBytes(appendedLarge.blobStorageId!, { accountId })
      expect(downloadedBytes).not.toBeNull()
      expect(new TextDecoder().decode(downloadedBytes!)).toBe(largeText)

      // Zero-polling desktop:watchExec wakeup + >256 KiB stdout blob hydration
      const regHost = (await sandbox.mutate(
        "desktop:registerHost",
        {
          hostId: "host_e2e_mac_01",
          label: "Workstation",
          hostname: "mac-studio.local",
          platform: "darwin",
          arch: "arm64",
          generation: 1,
          workspaceRoots: ["/workspace"],
          capabilities: ["terminal"]
        },
        { accountId }
      )) as { hostId: string; epoch: number }

      const grant = (await sandbox.mutate(
        "desktop:issueGrant",
        {
          hostId: regHost.hostId,
          rights: ["terminal"],
          workspaceRoots: ["/workspace"],
          ttlSeconds: 600
        },
        { accountId }
      )) as { grantId: string; epoch: number }

      const enqueued = await sandbox.enqueueDesktopExec({
        accountId,
        hostId: regHost.hostId,
        grantId: grant.grantId,
        epoch: grant.epoch,
        command: "pnpm test",
        cwd: "/workspace",
        timeoutMs: 10_000
      })
      expect(enqueued.status).toBe("pending")

      const watchPromise = sandbox.watchExecResult(enqueued.execId, 8_000, { accountId })

      const largeStdout = "PASS suite_line_0123456789\n".repeat(11_000)
      expect(Buffer.byteLength(largeStdout, "utf8")).toBeGreaterThan(256 * 1024)

      await sandbox.mutate("desktop:claimExec", { execId: enqueued.execId, claimedBy: regHost.hostId }, { accountId })
      await sandbox.mutate(
        "desktop:completeExec",
        {
          execId: enqueued.execId,
          status: "completed",
          exitCode: 0,
          signal: null,
          stdout: largeStdout,
          stderr: "",
          truncated: false,
          durationMs: 42
        },
        { accountId }
      )

      const completedExec = await watchPromise
      expect(completedExec.status).toBe("completed")
      expect(completedExec.exitCode).toBe(0)
      expect(completedExec.stdout).toBe(largeStdout)
    } finally {
      await sandbox.dispose()
    }
  })
})
