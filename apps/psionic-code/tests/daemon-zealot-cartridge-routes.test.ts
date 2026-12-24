import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { clearDecisionProbeCacheForTests } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import { afterEach, describe, expect, it } from "vitest"
import { PsionicDaemonServer } from "../src/server/index.ts"

const tempRoots: Array<string> = []
const mockServers: Array<http.Server> = []
const daemons: Array<PsionicDaemonServer> = []

function makeSandbox(): { readonly daemonDir: string; readonly home: string; readonly repo: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-daemon-zealot-cart-")))
  tempRoots.push(root)
  const home = path.join(root, "home")
  const daemonDir = path.join(root, "daemon")
  const repo = path.join(root, "repo")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(daemonDir, { recursive: true })
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
  return { daemonDir, home, repo }
}

async function startMockZealotServe(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Promise<string> {
  const server = http.createServer((req, res) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => {
      handler(req, Buffer.concat(chunks).toString("utf8"), res)
    })
  })
  mockServers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as AddressInfo
  return `http://127.0.0.1:${addr.port}`
}

afterEach(async () => {
  clearDecisionProbeCacheForTests()
  while (daemons.length > 0) {
    const d = daemons.pop()!
    await d.stop()
  }
  while (mockServers.length > 0) {
    const s = mockServers.pop()!
    await new Promise<void>((resolve) => s.close(() => resolve()))
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("PsionicDaemonServer ZCT1 v2 Cartridge Routes (/api/zealot/cartridges, /api/zealot/cartridge)", () => {
  it("enforces bearer authentication and proxies GET /api/zealot/cartridges and POST /api/zealot/cartridge", async () => {
    const { daemonDir, home, repo } = makeSandbox()
    const seenRequests: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = []

    const mockZealotUrl = await startMockZealotServe((req, body, res) => {
      res.setHeader("Content-Type", "application/json")
      if (req.method === "GET" && req.url === "/health") {
        res.end(JSON.stringify({ ok: true, status: "ok", model: "zealot-gate-96m-q8-v1" }))
        return
      }
      if (req.method === "GET" && req.url === "/v1/cartridges") {
        res.end(
          JSON.stringify({
            ok: true,
            base_trunk_loaded: true,
            base_trunk_path: "/models/zealot-base-96m-v1/zealot-base-96m-q8-v1.zq8",
            cartridge_count: 5,
            cartridges: [
              {
                id: "oa.zealot.route.v2",
                head_topo: "cls_3class",
                head_rows: 3,
                n_lora_slices: 22,
                lora_rank: 16,
                t_cal: 1.0,
                bytes: 1_750_264,
                sha256: "3e711b3e347a4b7961cc7f693c799477d2571dcff2f4f41a658e4a776d05a5e1",
                admitted: true,
                labels: ["FAST_LOCAL", "MEDIUM_EDIT", "DEEP_FRONTIER"]
              },
              {
                id: "oa.zealot.flag-sec.v2",
                head_topo: "line_7class",
                head_rows: 7,
                n_lora_slices: 22,
                lora_rank: 16,
                t_cal: 1.0,
                bytes: 1_753_368,
                sha256: "876a5689520ed2b68fe82e8999966f3dc37c76b9b62e935aec8517d5618708f3",
                admitted: true,
                labels: ["CLEAN", "SQLI", "CMDI", "PATH_TRAV", "SECRET", "SSRF", "AUTH_BYPASS"]
              },
              {
                id: "oa.zealot.evidence.v2",
                head_topo: "cand_binary",
                head_rows: 1,
                n_lora_slices: 22,
                lora_rank: 16,
                t_cal: 1.0,
                bytes: 1_748_712,
                sha256: "12972374829d45a8fa39938bb10df2506c22363c1ffe897bd4a2ce9d6ffbf0b2",
                admitted: true
              }
            ]
          })
        )
        return
      }
      if (req.method === "POST" && req.url === "/v1/zealot/cartridge") {
        const parsed = JSON.parse(body) as Record<string, unknown>
        seenRequests.push({ url: req.url, body: parsed })
        if (parsed["cartridge"] === "route") {
          res.end(
            JSON.stringify({
              ok: true,
              cartridge: "oa.zealot.route.v2",
              head_topo: "cls_3class",
              trunk: "zealot-base-96m-q8-v1",
              superposed_count: parsed["superpose"] === true ? 4 : 1,
              tokens: 28,
              latency_ms: 9.25,
              label: "DEEP_FRONTIER",
              class_index: 2,
              confidence: 0.9981,
              probabilities: { FAST_LOCAL: 0.0005, MEDIUM_EDIT: 0.0014, DEEP_FRONTIER: 0.9981 },
              logits: [-8.1, -7.2, 4.9]
            })
          )
          return
        }
        if (parsed["cartridge"] === "flag-sec") {
          res.end(
            JSON.stringify({
              ok: true,
              cartridge: "oa.zealot.flag-sec.v2",
              head_topo: "line_7class",
              trunk: "zealot-base-96m-q8-v1",
              superposed_count: 1,
              tokens: 44,
              latency_ms: 11.4,
              lines: [
                { index: 0, label: "CLEAN", class_index: 0, confidence: 0.99, probabilities: { CLEAN: 0.99 } },
                { index: 1, label: "SQLI", class_index: 1, confidence: 0.91, probabilities: { SQLI: 0.91 } }
              ],
              flagged_count: 1
            })
          )
          return
        }
        if (parsed["cartridge"] === "evidence") {
          res.end(
            JSON.stringify({
              ok: true,
              cartridge: "oa.zealot.evidence.v2",
              head_topo: "cand_binary",
              trunk: "zealot-base-96m-q8-v1",
              superposed_count: 1,
              tokens: 64,
              latency_ms: 13.7,
              scores: [
                { index: 0, score: 0.14, logit: -1.8 },
                { index: 1, score: 0.93, logit: 2.6 }
              ],
              ranked_indices: [1, 0]
            })
          )
          return
        }
      }
      res.statusCode = 404
      res.end(JSON.stringify({ ok: false }))
    })

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultCwd: repo,
      homeDir: home,
      adminSkillsDir: null,
      managedSettingsPath: null,
      persistSession: false,
      decisionEndpointUrl: mockZealotUrl
    })
    daemons.push(daemon)
    const state = await daemon.start()
    const authHeaders = { Authorization: `Bearer ${state.token}` }

    // 1. Unauthenticated request must be rejected with 401
    const unauthRes = await fetch(`${state.url}/api/zealot/cartridges`)
    expect(unauthRes.status).toBe(401)

    // 2. Authenticated GET /api/zealot/cartridges returns mounted cartridges
    const listRes = await fetch(`${state.url}/api/zealot/cartridges`, { headers: authHeaders })
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as {
      available: boolean
      endpoint: string | null
      baseTrunkLoaded: boolean
      cartridgeCount: number
      cartridges: Array<{ id: string }>
    }
    expect(listBody.available).toBe(true)
    expect(listBody.endpoint).toBe(mockZealotUrl)
    expect(listBody.baseTrunkLoaded).toBe(true)
    expect(listBody.cartridgeCount).toBe(5)
    expect(listBody.cartridges.map((c) => c.id)).toContain("oa.zealot.route.v2")

    // 3. Authenticated POST /api/zealot/cartridge (route + superpose)
    const routeRes = await fetch(`${state.url}/api/zealot/cartridge`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        cartridge: "route",
        text: "Design a distributed Raft consensus storage engine",
        superpose: true
      })
    })
    expect(routeRes.status).toBe(200)
    const routeBody = (await routeRes.json()) as {
      cartridge: string
      label: string
      confidence: number
      probabilities: Record<string, number>
      latency_ms: number
      superposed_count: number
    }
    expect(routeBody.cartridge).toBe("oa.zealot.route.v2")
    expect(routeBody.label).toBe("DEEP_FRONTIER")
    expect(routeBody.confidence).toBeCloseTo(0.9981, 4)
    expect(routeBody.superposed_count).toBe(4)
    expect(routeBody.latency_ms).toBeCloseTo(9.25, 2)

    // 4. Authenticated POST /api/zealot/cartridge (flag-sec -> exposes lines & line_labels)
    const flagRes = await fetch(`${state.url}/api/zealot/cartridge`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        cartridge: "flag-sec",
        lines: ["const ok = 1", "db.query('SELECT * FROM t WHERE id=' + id)"]
      })
    })
    expect(flagRes.status).toBe(200)
    const flagBody = (await flagRes.json()) as {
      cartridge: string
      lines: Array<{ label: string }>
      line_labels: Array<{ label: string }>
    }
    expect(flagBody.cartridge).toBe("oa.zealot.flag-sec.v2")
    expect(flagBody.line_labels).toHaveLength(2)
    expect(flagBody.line_labels[1]?.label).toBe("SQLI")
    expect(flagBody.lines).toEqual(flagBody.line_labels)

    // 5. Authenticated POST /api/zealot/cartridge (evidence -> exposes scores & candidate_scores)
    const evRes = await fetch(`${state.url}/api/zealot/cartridge`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        cartridge: "evidence",
        text: "Fix Raft lease renewal race",
        candidates: ["README.md: overview", "raft/lease.ts: renewLease()"]
      })
    })
    expect(evRes.status).toBe(200)
    const evBody = (await evRes.json()) as {
      cartridge: string
      scores: Array<{ index: number; score: number }>
      candidate_scores: Array<{ index: number; score: number }>
      ranked_indices: Array<number>
    }
    expect(evBody.cartridge).toBe("oa.zealot.evidence.v2")
    expect(evBody.candidate_scores).toHaveLength(2)
    expect(evBody.ranked_indices).toEqual([1, 0])
    expect(evBody.scores).toEqual(evBody.candidate_scores)

    // 6. Invalid cartridge returns 400
    const badRes = await fetch(`${state.url}/api/zealot/cartridge`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ cartridge: "nonexistent", text: "hello" })
    })
    expect(badRes.status).toBe(400)
    expect(seenRequests).toHaveLength(3)
  })

  it("reports available=false on GET and 503 on POST when local zealot sidecar is unreachable", async () => {
    const { daemonDir, home, repo } = makeSandbox()
    // Allocate and immediately close an ephemeral loopback port so nothing is listening there
    const deadServer = http.createServer()
    await new Promise<void>((resolve) => deadServer.listen(0, "127.0.0.1", () => resolve()))
    const deadPort = (deadServer.address() as AddressInfo).port
    await new Promise<void>((resolve) => deadServer.close(() => resolve()))

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultCwd: repo,
      homeDir: home,
      adminSkillsDir: null,
      managedSettingsPath: null,
      persistSession: false,
      decisionEndpointUrl: `http://127.0.0.1:${deadPort}`
    })
    daemons.push(daemon)
    const state = await daemon.start()
    const authHeaders = { Authorization: `Bearer ${state.token}` }

    const listRes = await fetch(`${state.url}/api/zealot/cartridges`, { headers: authHeaders })
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as {
      available: boolean
      endpoint: string | null
      cartridges: Array<unknown>
    }
    expect(listBody.available).toBe(false)
    expect(listBody.endpoint).toBeNull()
    expect(listBody.cartridges).toEqual([])

    const postRes = await fetch(`${state.url}/api/zealot/cartridge`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ cartridge: "route", text: "hello" })
    })
    expect(postRes.status).toBe(503)
  })
})
