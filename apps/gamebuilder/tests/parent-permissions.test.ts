import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import type {
  ParentAuditEvent,
  ParentPermissionGrant,
  ServerWireMessage
} from "@openagentsinc/worlds"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"
import {
  EmailApiAdapter,
  InMemoryNotificationAdapter,
  SmsApiAdapter,
  WebhookPushAdapter,
  type ParentNotificationReceipt
} from "../src/server/parent-permissions.ts"

const waitForMessage = (
  ws: WebSocket,
  predicate: (msg: ServerWireMessage) => boolean,
  timeoutMs = 5000
): Promise<ServerWireMessage> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMsg)
      reject(new Error("Timed out waiting for WebSocket message"))
    }, timeoutMs)
    const onMsg = (buf: WebSocket.RawData) => {
      const msg = JSON.parse(buf.toString("utf8")) as ServerWireMessage
      if (predicate(msg)) {
        clearTimeout(timer)
        ws.off("message", onMsg)
        resolve(msg)
      }
    }
    ws.on("message", onMsg)
  })

const waitForClose = (ws: WebSocket, timeoutMs = 5000): Promise<{ code: number; reason: string }> =>
  new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 1000, reason: "" })
      return
    }
    const timer = setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs)
    ws.once("close", (code, reasonBuf) => {
      clearTimeout(timer)
      resolve({ code, reason: reasonBuf.toString("utf8") })
    })
  })

const createWorld = async (
  baseUrl: string,
  opts: { readonly name: string; readonly ownerActorId: string; readonly ownerName: string }
): Promise<{ readonly worldId: string; readonly inviteCode: string }> => {
  const res = await fetch(`${baseUrl}/api/worlds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: opts.name,
      seed: "MARS-42",
      ownerActorId: opts.ownerActorId,
      ownerName: opts.ownerName,
      starterTemplateId: "mars-42-frontier"
    })
  })
  expect(res.status).toBe(200)
  return (await res.json()) as { worldId: string; inviteCode: string }
}

const connectWs = async (
  baseUrl: string,
  worldId: string,
  actorId: string,
  displayName: string
): Promise<{ ws: WebSocket; firstMessage: ServerWireMessage }> => {
  const wsUrl = baseUrl.replace("http://", "ws://") + `/ws/${worldId}`
  const ws = new WebSocket(wsUrl)
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve())
    ws.once("error", reject)
  })
  const firstP = waitForMessage(ws, (m) => m.type === "Welcome" || m.type === "Kicked")
  ws.send(
    JSON.stringify({
      type: "Hello",
      worldId,
      actorId,
      displayName,
      pubKey: `ed25519:${actorId}`
    })
  )
  const firstMessage = await firstP
  return { ws, firstMessage }
}

describe("@openagentsinc/gamebuilder — Real Parent Notifications, Standing Permissions & Instant Revocation", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string
  let clockMs = 1_750_000_000_000

  const capturedRequests: Array<{ url: string; body: Record<string, unknown> }> = []
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    capturedRequests.push({ url, body })
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json", "x-message-id": `ext_${capturedRequests.length}` }
    })
  }

  const pushAdapter = new WebhookPushAdapter({
    webhookUrl: "https://notify.example.test/push",
    authToken: "push-token",
    fetchImpl: mockFetch
  })
  const emailAdapter = new EmailApiAdapter({
    apiUrl: "https://notify.example.test/email",
    apiKey: "email-key",
    fromAddress: "family@openagents.com",
    fetchImpl: mockFetch
  })
  const smsAdapter = new SmsApiAdapter({
    apiUrl: "https://notify.example.test/sms",
    apiKey: "sms-key",
    fromNumber: "+15550100999",
    fetchImpl: mockFetch
  })

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-family-test-"))
    srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      idleFlushMs: 60_000,
      parentNotificationAdapters: [pushAdapter, emailAdapter, smsAdapter],
      parentRequestTtlMs: 10_000,
      now: () => clockMs
    })
  })

  afterAll(async () => {
    await srv.close()
    fs.rmSync(tmpGcsDir, { recursive: true, force: true })
  })

  it("dispatches push, email, and SMS notifications with approval URL on child join requests", async () => {
    const world = await createWorld(srv.url, {
      name: "Outpost Notify",
      ownerActorId: "host_notify",
      ownerName: "Host One"
    })

    // Email channel inferred from parent email contact
    const emailJoin = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_email",
        displayName: "Alex",
        pubKey: "ed25519:child_email",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(emailJoin.status).toBe(202)
    const emailBody = (await emailJoin.json()) as {
      request: { requestId: string }
      parentApprovalUrl: string
      notifications: ReadonlyArray<ParentNotificationReceipt>
    }
    expect(emailBody.parentApprovalUrl).toContain(`/parent/${emailBody.request.requestId}`)
    expect(emailBody.notifications).toHaveLength(1)
    expect(emailBody.notifications[0]?.delivered).toBe(true)
    expect(emailBody.notifications[0]?.channel).toBe("email")
    expect(emailBody.notifications[0]?.recipient).toBe("parent@example.com")
    expect(capturedRequests.at(-1)?.url).toBe("https://notify.example.test/email")
    expect(capturedRequests.at(-1)?.body.approvalUrl).toBe(emailBody.parentApprovalUrl)

    // SMS channel inferred from phone number
    const smsJoin = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_sms",
        displayName: "Sam",
        pubKey: "ed25519:child_sms",
        childMode: true,
        parentContact: "+15550100123"
      })
    })
    expect(smsJoin.status).toBe(202)
    const smsBody = (await smsJoin.json()) as {
      parentApprovalUrl: string
      notifications: ReadonlyArray<ParentNotificationReceipt>
    }
    expect(smsBody.notifications[0]?.delivered).toBe(true)
    expect(smsBody.notifications[0]?.channel).toBe("sms")
    expect(capturedRequests.at(-1)?.url).toBe("https://notify.example.test/sms")
    expect(capturedRequests.at(-1)?.body.approvalUrl).toBe(smsBody.parentApprovalUrl)

    // Push webhook channel via explicit push contact
    const pushJoin = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_push",
        displayName: "Casey",
        pubKey: "ed25519:child_push",
        childMode: true,
        parentContact: "push:device-01"
      })
    })
    expect(pushJoin.status).toBe(202)
    const pushBody = (await pushJoin.json()) as {
      parentApprovalUrl: string
      notifications: ReadonlyArray<ParentNotificationReceipt>
    }
    expect(pushBody.notifications[0]?.delivered).toBe(true)
    expect(pushBody.notifications[0]?.channel).toBe("push")
    expect(capturedRequests.at(-1)?.url).toBe("https://notify.example.test/push")
    expect(capturedRequests.at(-1)?.body.approvalUrl).toBe(pushBody.parentApprovalUrl)

    // InMemoryNotificationAdapter direct sanity check
    const memAdapter = new InMemoryNotificationAdapter({ channel: "magic_link" })
    const memReceipt = await memAdapter.send({
      requestId: "par_mem",
      childActorId: "child_mem",
      childName: "Jordan",
      worldId: world.worldId,
      worldName: "Outpost Notify",
      hostActorId: "host_notify",
      hostName: "Host One",
      inviteCode: world.inviteCode,
      approvalUrl: `${srv.url}/parent/par_mem`,
      expiresAtMs: clockMs + 10_000,
      recipient: "parent@example.com"
    })
    expect(memReceipt.delivered).toBe(true)
    expect(memAdapter.deliveries).toHaveLength(1)
  })

  it("unlocks child via live SSE within <2s of parent 1-tap approval without restarting", async () => {
    const world = await createWorld(srv.url, {
      name: "Outpost Instant",
      ownerActorId: "host_sse",
      ownerName: "Host SSE"
    })

    const joinRes = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_sse",
        displayName: "Riley",
        pubKey: "ed25519:child_sse",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(joinRes.status).toBe(202)
    const { request } = (await joinRes.json()) as { request: { requestId: string } }

    const ac = new AbortController()
    const sseRes = await fetch(
      `${srv.url}/api/events?actorId=child_sse&requestId=${request.requestId}`,
      { signal: ac.signal }
    )
    const reader = sseRes.body!.getReader()
    const dec = new TextDecoder()
    expect(dec.decode((await reader.read()).value)).toContain("event: connected")

    const startedAt = Date.now()
    const approveRes = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: request.requestId,
        decision: "approved",
        scope: "one_time_world"
      })
    })
    expect(approveRes.status).toBe(200)
    const unlockChunk = dec.decode((await reader.read()).value)
    const elapsedMs = Date.now() - startedAt
    ac.abort()

    expect(elapsedMs).toBeLessThan(2000)
    expect(unlockChunk).toContain("event: parent_approval")
    expect(unlockChunk).toContain('"status":"approved"')

    // Child connects immediately via WS without restarting
    const { ws, firstMessage } = await connectWs(srv.url, world.worldId, "child_sse", "Riley")
    expect(firstMessage.type).toBe("Welcome")
    ws.close()
  })

  it("auto-allows subsequent joins for standing_world and across worlds/sessions for standing_host", async () => {
    const worldA = await createWorld(srv.url, {
      name: "Host One Alpha",
      ownerActorId: "host_one",
      ownerName: "Host One"
    })
    const worldB = await createWorld(srv.url, {
      name: "Host One Beta",
      ownerActorId: "host_one",
      ownerName: "Host One"
    })
    const worldC = await createWorld(srv.url, {
      name: "Host Two Gamma",
      ownerActorId: "host_two",
      ownerName: "Host Two"
    })

    // 1. standing_world: unlocks World A repeatedly, does NOT unlock World B
    const reqSw = await fetch(`${srv.url}/api/worlds/${worldA.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_world",
        displayName: "Morgan",
        pubKey: "ed25519:child_sw",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(reqSw.status).toBe(202)
    const swBody = (await reqSw.json()) as { request: { requestId: string } }

    const approveSw = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: swBody.request.requestId,
        decision: "approved",
        scope: "standing_world"
      })
    })
    expect(approveSw.status).toBe(200)

    const rejoinWorldA = await fetch(`${srv.url}/api/worlds/${worldA.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_world",
        displayName: "Morgan",
        pubKey: "ed25519:child_sw",
        childMode: true
      })
    })
    expect(rejoinWorldA.status).toBe(200)

    const joinWorldBBlocked = await fetch(`${srv.url}/api/worlds/${worldB.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_world",
        displayName: "Morgan",
        pubKey: "ed25519:child_sw",
        childMode: true
      })
    })
    expect(joinWorldBBlocked.status).toBe(202)

    // 2. standing_host: unlocks BOTH World A and World B (Host One), blocks World C (Host Two)
    const reqSh = await fetch(`${srv.url}/api/worlds/${worldA.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_host",
        displayName: "Taylor",
        pubKey: "ed25519:child_sh",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(reqSh.status).toBe(202)
    const shBody = (await reqSh.json()) as { request: { requestId: string } }

    const approveSh = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: shBody.request.requestId,
        decision: "approved",
        scope: "standing_host"
      })
    })
    expect(approveSh.status).toBe(200)

    const autoWorldA = await fetch(`${srv.url}/api/worlds/${worldA.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_host",
        displayName: "Taylor",
        pubKey: "ed25519:child_sh",
        childMode: true
      })
    })
    expect(autoWorldA.status).toBe(200)

    const autoWorldB = await fetch(`${srv.url}/api/worlds/${worldB.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_host",
        displayName: "Taylor",
        pubKey: "ed25519:child_sh",
        childMode: true
      })
    })
    expect(autoWorldB.status).toBe(200)

    const otherHostWorldC = await fetch(`${srv.url}/api/worlds/${worldC.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_standing_host",
        displayName: "Taylor",
        pubKey: "ed25519:child_sh",
        childMode: true
      })
    })
    expect(otherHostWorldC.status).toBe(202)
  })

  it("instantly kicks active child WebSocket sessions on revocation, emits SSE revocation, and blocks rejoin", async () => {
    const worldA = await createWorld(srv.url, {
      name: "Revoke Alpha",
      ownerActorId: "host_rev",
      ownerName: "Host Rev"
    })
    const worldB = await createWorld(srv.url, {
      name: "Revoke Beta",
      ownerActorId: "host_rev",
      ownerName: "Host Rev"
    })

    const joinReq = await fetch(`${srv.url}/api/worlds/${worldA.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_revoke",
        displayName: "Quinn",
        pubKey: "ed25519:child_revoke",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(joinReq.status).toBe(202)
    const { request } = (await joinReq.json()) as { request: { requestId: string } }

    const approveRes = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: request.requestId,
        decision: "approved",
        scope: "standing_host"
      })
    })
    expect(approveRes.status).toBe(200)
    const { grant } = (await approveRes.json()) as { grant: ParentPermissionGrant }

    // Connect active WS sessions to both worlds
    const connA = await connectWs(srv.url, worldA.worldId, "child_revoke", "Quinn")
    const connB = await connectWs(srv.url, worldB.worldId, "child_revoke", "Quinn")
    expect(connA.firstMessage.type).toBe("Welcome")
    expect(connB.firstMessage.type).toBe("Welcome")
    const resumeTokenA = (connA.firstMessage as Extract<ServerWireMessage, { type: "Welcome" }>).resumeToken

    // Subscribe to SSE to observe revocation event
    const ac = new AbortController()
    const sseRes = await fetch(`${srv.url}/api/events?actorId=child_revoke`, { signal: ac.signal })
    const reader = sseRes.body!.getReader()
    const dec = new TextDecoder()
    expect(dec.decode((await reader.read()).value)).toContain("event: connected")

    const kickAP = waitForMessage(connA.ws, (m) => m.type === "Kicked")
    const kickBP = waitForMessage(connB.ws, (m) => m.type === "Kicked")
    const closeAP = waitForClose(connA.ws)
    const closeBP = waitForClose(connB.ws)

    const revokeRes = await fetch(`${srv.url}/api/parent/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grantId: grant.grantId })
    })
    expect(revokeRes.status).toBe(200)
    const revokeBody = (await revokeRes.json()) as {
      ok: boolean
      kickedCount: number
      kickedWorlds: ReadonlyArray<string>
    }
    expect(revokeBody.ok).toBe(true)
    expect(revokeBody.kickedCount).toBe(2)
    expect(revokeBody.kickedWorlds).toContain(worldA.worldId)
    expect(revokeBody.kickedWorlds).toContain(worldB.worldId)

    const [kickedA, kickedB, closedA, closedB] = await Promise.all([
      kickAP,
      kickBP,
      closeAP,
      closeBP
    ])
    expect(kickedA.type).toBe("Kicked")
    expect(kickedB.type).toBe("Kicked")
    expect(closedA.code).toBe(4003)
    expect(closedB.code).toBe(4003)

    const sseRevokeChunk = dec.decode((await reader.read()).value)
    ac.abort()
    expect(sseRevokeChunk).toContain("event: parent_revocation")
    expect(sseRevokeChunk).toContain(grant.grantId)

    // Rejoin via HTTP /join is blocked (requires new parent approval)
    const rejoinHttp = await fetch(`${srv.url}/api/worlds/${worldA.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_revoke",
        displayName: "Quinn",
        pubKey: "ed25519:child_revoke",
        childMode: true
      })
    })
    expect(rejoinHttp.status).toBe(202)

    // Direct WS Hello & Resume are immediately rejected
    const blockedHello = await connectWs(srv.url, worldA.worldId, "child_revoke", "Quinn")
    expect(blockedHello.firstMessage.type).toBe("Kicked")
    blockedHello.ws.close()

    const wsResume = new WebSocket(srv.url.replace("http://", "ws://") + `/ws/${worldA.worldId}`)
    await new Promise<void>((resolve) => wsResume.once("open", () => resolve()))
    const resumeKickP = waitForMessage(wsResume, (m) => m.type === "Kicked")
    wsResume.send(
      JSON.stringify({
        type: "Resume",
        worldId: worldA.worldId,
        actorId: "child_revoke",
        resumeToken: resumeTokenA,
        sessionGen: 1
      })
    )
    const resumeKicked = await resumeKickP
    expect(resumeKicked.type).toBe("Kicked")
    wsResume.close()
  })

  it("rejects expired approval requests with 410 Gone and records full parent audit trail", async () => {
    const world = await createWorld(srv.url, {
      name: "Outpost Audit",
      ownerActorId: "host_audit",
      ownerName: "Host Audit"
    })

    // 1. Expired approval request returns 410 Gone
    const joinExpired = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_expiry",
        displayName: "Avery",
        pubKey: "ed25519:child_expiry",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(joinExpired.status).toBe(202)
    const { request: expReq } = (await joinExpired.json()) as {
      request: { requestId: string; expiresAtMs: number }
    }
    expect(expReq.expiresAtMs).toBe(clockMs + 10_000)

    clockMs += 10_001

    const getExpired = await fetch(`${srv.url}/api/parent/requests/${expReq.requestId}`)
    expect(getExpired.status).toBe(410)
    const getExpiredBody = (await getExpired.json()) as { code: string; error: string }
    expect(getExpiredBody.code).toBe("REQUEST_EXPIRED")

    const approveExpired = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: expReq.requestId,
        decision: "approved",
        scope: "one_time_world"
      })
    })
    expect(approveExpired.status).toBe(410)

    // 2. Time-limited grant expires cleanly & audit trail captures requested -> approved -> joined -> revoked
    const joinFresh = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_audit",
        displayName: "Skyler",
        pubKey: "ed25519:child_audit",
        childMode: true,
        parentContact: "parent@example.com"
      })
    })
    expect(joinFresh.status).toBe(202)
    const { request: freshReq } = (await joinFresh.json()) as { request: { requestId: string } }

    const approveFresh = await fetch(`${srv.url}/api/parent/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: freshReq.requestId,
        decision: "approved",
        scope: "standing_world",
        expiresInMs: 5_000
      })
    })
    expect(approveFresh.status).toBe(200)
    const { grant: timedGrant } = (await approveFresh.json()) as { grant: ParentPermissionGrant }

    // Join while valid
    const autoJoin = await fetch(`${srv.url}/api/worlds/${world.worldId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "child_audit",
        displayName: "Skyler",
        pubKey: "ed25519:child_audit",
        childMode: true
      })
    })
    expect(autoJoin.status).toBe(200)

    // Revoke and check audit log
    const revokeRes = await fetch(`${srv.url}/api/parent/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grantId: timedGrant.grantId })
    })
    expect(revokeRes.status).toBe(200)

    const auditRes = await fetch(`${srv.url}/api/parent/audit?childActorId=child_audit`)
    expect(auditRes.status).toBe(200)
    const auditBody = (await auditRes.json()) as {
      events: ReadonlyArray<ParentAuditEvent>
      grants: ReadonlyArray<ParentPermissionGrant>
    }
    const actions = auditBody.events.map((e) => e.action)
    expect(actions).toContain("requested")
    expect(actions).toContain("approved")
    expect(actions).toContain("joined")
    expect(actions).toContain("revoked")
    expect(auditBody.events.every((e) => e.childActorId === "child_audit")).toBe(true)
    expect(auditBody.events.every((e) => e.worldId === world.worldId)).toBe(true)
    expect(auditBody.events.every((e) => e.hostActorId === "host_audit")).toBe(true)
    expect(auditBody.grants.some((g) => g.grantId === timedGrant.grantId && g.revokedAtMs !== undefined)).toBe(
      true
    )
  })
})
