import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket from "ws"
import {
  applyWorldCommand,
  createWorldState,
  evaluateAccessGate,
  hmacSha256Base64Url,
  signCommunitySeatTicket,
  verifyCommunitySeatTicket,
  type AccessGatePolicy,
  type ServerWireMessage
} from "@openagentsinc/worlds"
import {
  createHttpCommunityVerifier,
  type CommunityEntitlementVerifier
} from "../src/server/community-gate.ts"
import { createGameBuilderServer, type GameBuilderServerHandle } from "../src/server/index.ts"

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

const openWs = async (url: string): Promise<WebSocket> => {
  const ws = new WebSocket(url)
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve())
    ws.once("error", reject)
  })
  return ws
}

describe("@openagentsinc/worlds + gamebuilder — Community & Classroom Access Gating (#14477)", () => {
  let srv: GameBuilderServerHandle
  let tmpGcsDir: string

  const mockVerifier: CommunityEntitlementVerifier = {
    async verifyEntitlement(req) {
      if (req.provider === "twitch") {
        if (req.accessToken === "twitch-sub-t2") {
          return {
            eligible: true,
            provider: "twitch",
            channelOrCourseId: req.channelOrCourseId,
            handle: req.handle ?? "sub_builder",
            tier: "2"
          }
        }
        return {
          eligible: false,
          provider: "twitch",
          channelOrCourseId: req.channelOrCourseId,
          reason: "No active Twitch subscription."
        }
      }
      if (req.provider === "youtube") {
        if (req.accessToken === "yt-member-gold") {
          return {
            eligible: true,
            provider: "youtube",
            channelOrCourseId: req.channelOrCourseId,
            handle: req.handle ?? "yt_member",
            tier: "Gold"
          }
        }
        return {
          eligible: false,
          provider: "youtube",
          channelOrCourseId: req.channelOrCourseId,
          reason: "No active YouTube channel membership."
        }
      }
      if (req.provider === "patreon") {
        if (req.accessToken === "patreon-active-t2") {
          return {
            eligible: true,
            provider: "patreon",
            channelOrCourseId: req.channelOrCourseId,
            handle: req.handle ?? "patron_one",
            tier: "2"
          }
        }
        return {
          eligible: false,
          provider: "patreon",
          channelOrCourseId: req.channelOrCourseId,
          reason: "No active Patreon pledge."
        }
      }
      return {
        eligible: false,
        provider: req.provider,
        channelOrCourseId: req.channelOrCourseId,
        reason: "Not enrolled."
      }
    },
    async syncClassroomRoster(req) {
      return {
        courseId: req.courseId,
        handles: ["maya@school.edu", "devon@school.edu", "sam@school.edu"],
        studentCount: 3
      }
    }
  }

  beforeAll(async () => {
    tmpGcsDir = fs.mkdtempSync(path.join(os.tmpdir(), "gb-gate-test-"))
    srv = await createGameBuilderServer({
      port: 0,
      host: "127.0.0.1",
      gcsLocalDir: tmpGcsDir,
      ticketSecret: "test-community-gate-secret",
      communityVerifier: mockVerifier,
      idleFlushMs: 60_000
    })
  })

  afterAll(async () => {
    await srv.close()
    fs.rmSync(tmpGcsDir, { recursive: true, force: true })
  })

  it("matches Node HMAC-SHA256 bit-for-bit, verifies signed seat tickets, and audits SetAccessGate", () => {
    const secret = "hmac-parity-secret"
    const msg = "payload.test.12345"
    const pureSig = hmacSha256Base64Url(secret, msg)
    const nodeSig = crypto.createHmac("sha256", secret).update(msg).digest("base64url")
    expect(pureSig).toBe(nodeSig)

    const now = 1_700_000_000_000
    const ticket = signCommunitySeatTicket(secret, {
      worldId: "w_1",
      actorId: "u_sub",
      displayName: "SubOne",
      pubKey: "ed25519:u_sub",
      gateMode: "community_role",
      seatKind: "member",
      provider: "twitch",
      channelOrCourseId: "astro_builds",
      tier: "2",
      issuedAtMs: now,
      expMs: now + 60_000
    })
    const ok = verifyCommunitySeatTicket(secret, ticket, "w_1", "u_sub", now + 1000)
    expect(ok.ok).toBe(true)
    expect(verifyCommunitySeatTicket(secret, ticket, "w_other", "u_sub", now + 1000).ok).toBe(false)
    expect(verifyCommunitySeatTicket(secret, ticket, "w_1", "u_sub", now + 65_000).ok).toBe(false)
    expect(verifyCommunitySeatTicket(secret, `${ticket}x`, "w_1", "u_sub", now + 1000).ok).toBe(false)

    // Pure SetAccessGate command + audit log
    const world = createWorldState({
      worldId: "w_gate_unit",
      name: "Gate Unit World",
      seed: "MARS-42",
      ownerActorId: "owner_1",
      ownerName: "Owner",
      inviteCode: "GATE42",
      nowMs: now
    })
    const policy: AccessGatePolicy = {
      mode: "allowlist",
      allowedHandles: ["alice"],
      allowGuestSeats: false,
      revokedActorIds: []
    }
    const res = applyWorldCommand(world, {
      kind: "SetAccessGate",
      commandId: "cmd_gate_1",
      actorId: "owner_1",
      actorName: "Owner",
      wallTimeMs: now + 100,
      accessGate: policy
    })
    expect(res.ok).toBe(true)
    expect(res.auditEntry?.action).toBe("SetAccessGate")
    expect(res.state.manifest.accessGate?.mode).toBe("allowlist")
    expect(evaluateAccessGate(policy, { actorId: "owner_1", role: "owner" }).allowed).toBe(true)
    expect(evaluateAccessGate(policy, { actorId: "u_alice", handle: "@Alice" }).allowed).toBe(true)
    expect(evaluateAccessGate(policy, { actorId: "u_bob", handle: "bob" }).allowed).toBe(false)
  })

  it("verifies Twitch, YouTube, Patreon, and Google Classroom via HTTP-backed verifier", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes("api.twitch.tv/helix/subscriptions/user")) {
        if (url.includes("user_id=sub_ok")) {
          return new Response(
            JSON.stringify({ data: [{ tier: "2000", user_login: "twitch_vip", broadcaster_id: "chan_9" }] }),
            { status: 200 }
          )
        }
        return new Response(JSON.stringify({ data: [] }), { status: 404 })
      }
      if (url.includes("googleapis.com/youtube/v3/members")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                snippet: {
                  creatorChannelId: "UC_CREATOR",
                  memberDetails: { channelId: "UC_MEM1", displayName: "YTBuilder" },
                  membershipsDetails: { highestAccessibleLevelDisplayName: "Tier 2" }
                }
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.includes("patreon.com/api/oauth2/v2/identity")) {
        return new Response(
          JSON.stringify({
            data: { attributes: { vanity: "patron_hero" } },
            included: [
              { type: "tier", id: "t1", attributes: { title: "Supporter" } },
              {
                type: "member",
                id: "m1",
                attributes: { patron_status: "active_patron" },
                relationships: {
                  campaign: { data: { id: "camp_77" } },
                  currently_entitled_tiers: { data: [{ id: "t1" }] }
                }
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.includes("classroom.googleapis.com/v1/courses/course_101/students")) {
        return new Response(
          JSON.stringify({
            students: [
              { userId: "s1", profile: { emailAddress: "student1@school.edu" } },
              { userId: "s2", profile: { emailAddress: "student2@school.edu" } }
            ]
          }),
          { status: 200 }
        )
      }
      return new Response("not found", { status: 404 })
    }

    const verifier = createHttpCommunityVerifier({ fetchImpl: fakeFetch, twitchClientId: "cid_test" })

    const twitchOk = await verifier.verifyEntitlement({
      provider: "twitch",
      channelOrCourseId: "chan_9",
      accessToken: "tok",
      userId: "sub_ok"
    })
    expect(twitchOk.eligible).toBe(true)
    expect(twitchOk.tier).toBe("2")

    const twitchDeny = await verifier.verifyEntitlement({
      provider: "twitch",
      channelOrCourseId: "chan_9",
      accessToken: "tok",
      userId: "non_sub"
    })
    expect(twitchDeny.eligible).toBe(false)

    const ytOk = await verifier.verifyEntitlement({
      provider: "youtube",
      channelOrCourseId: "UC_CREATOR",
      accessToken: "tok",
      userId: "UC_MEM1"
    })
    expect(ytOk.eligible).toBe(true)

    const patreonOk = await verifier.verifyEntitlement({
      provider: "patreon",
      channelOrCourseId: "camp_77",
      accessToken: "tok"
    })
    expect(patreonOk.eligible).toBe(true)
    expect(patreonOk.tier).toBe("Supporter")

    const roster = await verifier.syncClassroomRoster!({ courseId: "course_101", accessToken: "tok" })
    expect(roster.studentCount).toBe(2)
    expect(roster.handles).toContain("student1@school.edu")
  })

  it("enforces Twitch/YouTube/Patreon subscriber gating with clear deny instructions, smooth ticket reconnect, and instant revocation kick", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Creator Club Mars",
        seed: "MARS-42",
        ownerActorId: "creator_host",
        ownerName: "Creator"
      })
    })
    const created = (await createRes.json()) as { worldId: string }
    const worldId = created.worldId
    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${worldId}`

    // Configure Twitch Tier 2 subscriber gate
    const policyRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "creator_host",
        actorName: "Creator",
        policy: {
          mode: "community_role",
          provider: "twitch",
          channelOrCourseId: "creator_live",
          requiredTier: "2",
          allowedHandles: [],
          allowGuestSeats: false,
          revokedActorIds: []
        }
      })
    })
    expect(policyRes.status).toBe(200)

    // Non-subscriber denied with clear qualification message
    const denyRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "viewer_free",
        displayName: "FreeViewer",
        provider: "twitch",
        accessToken: "twitch-nonsub"
      })
    })
    expect(denyRes.status).toBe(403)
    const denyBody = (await denyRes.json()) as { code: string; error: string; instructions: string }
    expect(denyBody.code).toBe("COMMUNITY_REQUIRED")
    expect(denyBody.error).toContain("Twitch")
    expect(denyBody.error).toContain("creator_live")
    expect(denyBody.instructions).toContain("tier 2")

    // Direct WS Hello without ticket is immediately rejected
    const blockedWs = await openWs(wsUrl)
    const blockedKickP = waitForMessage(blockedWs, (m) => m.type === "Kicked")
    blockedWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: "viewer_free",
        displayName: "FreeViewer",
        pubKey: "ed25519:viewer_free"
      })
    )
    const blockedKick = (await blockedKickP) as Extract<ServerWireMessage, { type: "Kicked" }>
    expect(blockedKick.reason).toContain("Twitch")
    blockedWs.close()

    // Owner always bypasses gate without a subscriber ticket
    const ownerWs = await openWs(wsUrl)
    const ownerWelcomeP = waitForMessage(ownerWs, (m) => m.type === "Welcome")
    ownerWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: "creator_host",
        displayName: "Creator",
        pubKey: "ed25519:creator_host"
      })
    )
    const ownerWelcome = (await ownerWelcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(ownerWelcome.role).toBe("owner")

    // Qualifying Twitch Tier 2 subscriber gets a short-lived signed seatTicket and joins
    const allowRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "sub_user_1",
        displayName: "SubBuilder",
        pubKey: "ed25519:sub_user_1",
        provider: "twitch",
        accessToken: "twitch-sub-t2"
      })
    })
    expect(allowRes.status).toBe(200)
    const allowBody = (await allowRes.json()) as { seatTicket: string; seatKind: string }
    expect(allowBody.seatKind).toBe("member")
    expect(allowBody.seatTicket).toContain(".")

    const subWs = await openWs(wsUrl)
    const subWelcomeP = waitForMessage(subWs, (m) => m.type === "Welcome")
    subWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: "sub_user_1",
        displayName: "SubBuilder",
        pubKey: "ed25519:sub_user_1",
        seatTicket: allowBody.seatTicket
      })
    )
    const subWelcome = (await subWelcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(subWelcome.actorId).toBe("sub_user_1")

    // Smooth reconnect using cached signed seatTicket
    subWs.close()
    await new Promise((r) => setTimeout(r, 30))

    const subWs2 = await openWs(wsUrl)
    const reconnectWelcomeP = waitForMessage(subWs2, (m) => m.type === "Welcome")
    subWs2.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: "sub_user_1",
        displayName: "SubBuilder",
        pubKey: "ed25519:sub_user_1",
        seatTicket: allowBody.seatTicket
      })
    )
    const reconnectWelcome = (await reconnectWelcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(reconnectWelcome.actorId).toBe("sub_user_1")

    // Instant revocation immediately kicks active WS and blocks rejoin even with old signed ticket
    const revokedKickP = waitForMessage(subWs2, (m) => m.type === "Kicked")
    const revokeRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "creator_host",
        actorName: "Creator",
        targetActorId: "sub_user_1"
      })
    })
    expect(revokeRes.status).toBe(200)
    const revokeBody = (await revokeRes.json()) as { kickedActors: string[] }
    expect(revokeBody.kickedActors).toContain("sub_user_1")

    const revokedKick = (await revokedKickP) as Extract<ServerWireMessage, { type: "Kicked" }>
    expect(revokedKick.reason).toContain("Access revoked")

    const rejoinWs = await openWs(wsUrl)
    const rejoinKickP = waitForMessage(rejoinWs, (m) => m.type === "Kicked")
    rejoinWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: "sub_user_1",
        displayName: "SubBuilder",
        pubKey: "ed25519:sub_user_1",
        seatTicket: allowBody.seatTicket
      })
    )
    const rejoinKick = (await rejoinKickP) as Extract<ServerWireMessage, { type: "Kicked" }>
    expect(rejoinKick.reason).toContain("revoked")
    rejoinWs.close()

    // Switch gate to YouTube and Patreon to confirm both verify cleanly
    await fetch(`${srv.url}/api/worlds/${worldId}/gate/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "creator_host",
        policy: {
          mode: "community_role",
          provider: "youtube",
          channelOrCourseId: "UC_DEMO",
          requiredTier: "Gold",
          allowedHandles: [],
          allowGuestSeats: false,
          revokedActorIds: []
        }
      })
    })
    const ytAllow = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "yt_user_1",
        displayName: "YTSub",
        provider: "youtube",
        accessToken: "yt-member-gold"
      })
    })
    expect(ytAllow.status).toBe(200)

    await fetch(`${srv.url}/api/worlds/${worldId}/gate/policy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "creator_host",
        policy: {
          mode: "community_role",
          provider: "patreon",
          channelOrCourseId: "camp_demo",
          requiredTier: "2",
          allowedHandles: [],
          allowGuestSeats: false,
          revokedActorIds: []
        }
      })
    })
    const patreonAllow = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "pat_user_1",
        displayName: "PatronOne",
        provider: "patreon",
        accessToken: "patreon-active-t2"
      })
    })
    expect(patreonAllow.status).toBe(200)

    ownerWs.close()
  })

  it("supports Google Classroom roster sync, rotating class code drop-in guest join, and instant class-end disconnect", async () => {
    const createRes = await fetch(`${srv.url}/api/worlds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Robotics Period 3",
        seed: "MARS-42",
        ownerActorId: "teacher_1",
        ownerName: "Ms. Rivera"
      })
    })
    const created = (await createRes.json()) as { worldId: string }
    const worldId = created.worldId
    const wsUrl = srv.url.replace("http://", "ws://") + `/ws/${worldId}`

    // Sync Google Classroom roster
    const syncRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/roster-sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "teacher_1",
        actorName: "Ms. Rivera",
        courseId: "robotics-p3",
        accessToken: "classroom-oauth-tok"
      })
    })
    expect(syncRes.status).toBe(200)
    const syncBody = (await syncRes.json()) as { studentCount: number; allowedHandles: string[] }
    expect(syncBody.studentCount).toBe(3)
    expect(syncBody.allowedHandles).toContain("maya@school.edu")

    // Rostered student verifies and joins
    const rosteredRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "stu_maya",
        displayName: "Maya",
        handle: "maya@school.edu"
      })
    })
    expect(rosteredRes.status).toBe(200)
    const rosteredBody = (await rosteredRes.json()) as { seatKind: string; seatTicket: string }
    expect(rosteredBody.seatKind).toBe("member")

    // Teacher rotates class join code for drop-in students
    const codeRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/class-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "teacher_1",
        actorName: "Ms. Rivera",
        action: "rotate",
        ttlMinutes: 45
      })
    })
    expect(codeRes.status).toBe(200)
    const codeBody = (await codeRes.json()) as { classCode: string; classCodeExpiresAtMs: number }
    expect(codeBody.classCode).toHaveLength(6)
    expect(codeBody.classCodeExpiresAtMs).toBeGreaterThan(Date.now())

    // Drop-in student joins with ONLY displayName + rotating classCode (no account / no actorId!)
    const guestRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "Jordan",
        classCode: codeBody.classCode
      })
    })
    expect(guestRes.status).toBe(200)
    const guestBody = (await guestRes.json()) as {
      actorId: string
      seatKind: string
      seatTicket: string
    }
    expect(guestBody.actorId.startsWith("guest_")).toBe(true)
    expect(guestBody.seatKind).toBe("guest")

    const guestWs = await openWs(wsUrl)
    const guestWelcomeP = waitForMessage(guestWs, (m) => m.type === "Welcome")
    guestWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: guestBody.actorId,
        displayName: "Jordan",
        pubKey: `guest:${guestBody.actorId}`,
        seatTicket: guestBody.seatTicket
      })
    )
    const guestWelcome = (await guestWelcomeP) as Extract<ServerWireMessage, { type: "Welcome" }>
    expect(guestWelcome.actorId).toBe(guestBody.actorId)

    // Ending class immediately disconnects active guest seats and blocks rejoin
    const guestKickP = waitForMessage(guestWs, (m) => m.type === "Kicked")
    const endRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/class-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actorId: "teacher_1",
        actorName: "Ms. Rivera",
        action: "end"
      })
    })
    expect(endRes.status).toBe(200)
    const endBody = (await endRes.json()) as { classCode: string | null; kickedActors: string[] }
    expect(endBody.classCode).toBeNull()
    expect(endBody.kickedActors).toContain(guestBody.actorId)

    const guestKick = (await guestKickP) as Extract<ServerWireMessage, { type: "Kicked" }>
    expect(guestKick.reason).toContain("class ended")

    // Guest cannot rejoin with old class code or old guest seatTicket
    const retryCodeRes = await fetch(`${srv.url}/api/worlds/${worldId}/gate/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: "Jordan",
        classCode: codeBody.classCode
      })
    })
    expect(retryCodeRes.status).toBe(403)

    const retryWs = await openWs(wsUrl)
    const retryKickP = waitForMessage(retryWs, (m) => m.type === "Kicked")
    retryWs.send(
      JSON.stringify({
        type: "Hello",
        worldId,
        actorId: guestBody.actorId,
        displayName: "Jordan",
        pubKey: `guest:${guestBody.actorId}`,
        seatTicket: guestBody.seatTicket
      })
    )
    await retryKickP
    retryWs.close()
  })
})
