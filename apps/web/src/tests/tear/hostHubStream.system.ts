/**
 * Multi-host deterministic system test (`*.system.ts`) for OpenAgents `DesktopHostHub` +
 * SSE streaming + fake `llm` stand-in service.
 *
 * Runs two separate Effect 4 host processes (`server` running real `DesktopHostHub.layerMemory`
 * and `client` following `/events` SSE) wired through Tear's virtual clock and network switch.
 */
import {
  assert,
  choice,
  expect,
  reply,
  test,
  type Choice,
  type OpenCall,
  type ReplyPart
} from "@anomaly/tear/mbt"
import { desktopClientHost, type DesktopClientAction, type DesktopClientReply, type DesktopClientSnapshot } from "./hosts/desktopClient.ts"
import { hubServerHost, type HubServerSnapshot } from "./hosts/hubServer.ts"

export type SystemAction =
  | { readonly client: DesktopClientAction }
  | { readonly llm: { readonly call: string; readonly part: ReplyPart } }

interface SystemSnapshots {
  readonly client: DesktopClientSnapshot
  readonly server: HubServerSnapshot
}

const snapshotsOf = (w: { readonly snapshots: object }): SystemSnapshots =>
  w.snapshots as unknown as SystemSnapshots

const openLlmCalls = (w: { readonly calls: readonly OpenCall[] }): readonly OpenCall[] =>
  w.calls.filter((c) => c.service === "llm")

const ANSWER = "desktop-ok"

export default test<SystemAction>({
  id: "desktop-host-hub-stream",
  description: "DesktopHostHub grant/revoke lifecycle, SSE busy coordination, and upstream LLM replies",
  maxSteps: 8,
  bug: "response-clobbers-sse",
  hosts: {
    client: desktopClientHost,
    server: hubServerHost
  },
  links: {
    client: ["server"],
    server: ["llm"]
  },
  services: ["llm"],

  choices(w): Choice<SystemAction>[] {
    const { client, server } = snapshotsOf(w)
    const waiting = openLlmCalls(w)
    const out: Choice<SystemAction>[] = []

    // Answer any open upstream LLM call (success, 500 error, or abrupt TCP transport cut)
    for (const c of waiting) {
      out.push(choice({ llm: { call: c.id, part: reply.json(200, { text: ANSWER }) } }, 3))
      out.push(choice({ llm: { call: c.id, part: reply.json(500, { error: "upstream_500" }) } }, 1))
      out.push(choice({ llm: { call: c.id, part: reply.cut() } }, 1))
    }

    if (client.inFlight === 0 && waiting.length === 0) {
      if (!server.registered || server.activeGrants === 0) {
        out.push(choice({ client: { kind: "register" } }, 3))
      }
      // Submit is offered both when authorized and when revoked (to verify grant enforcement!)
      out.push(choice({ client: { kind: "submit", text: "status" } }, 3))
      if (server.registered && server.activeGrants > 0) {
        out.push(choice({ client: { kind: "revoke" } }, 2))
      }
    }

    return out
  },

  reply(w, sent, rawReply) {
    if (sent.host !== "client") return
    const action = sent.action as DesktopClientAction
    const rep = rawReply as DesktopClientReply
    const { server } = snapshotsOf(w)

    if (action.kind === "submit" && rep.kind === "submit") {
      if (server.activeGrants === 0) {
        expect(rep.accepted, "revoked-turn-rejected").toEqual(false)
        expect(rep.reason, "revoked-reason").toEqual("no_active_grant")
      } else {
        expect(rep.accepted, "authorized-turn-accepted").toEqual(true)
      }
    }
  },

  check(w) {
    const { client, server } = snapshotsOf(w)
    const waiting = openLlmCalls(w).length > 0

    expect(server.busy, "busy-while-llm-call").toEqual(waiting)
    expect(client.busy, "busy-agrees").toEqual(server.busy)

    if (server.registered) {
      expect(client.epoch, "epoch-agrees").toEqual(server.epoch)
    }

    if (server.activeGrants === 0) {
      assert(!waiting, "revoked-blocks-llm", "no LLM call should be open without active DesktopHostHub grant")
    }

    if (client.inFlight === 0 && !waiting) {
      expect(client.transcript, "transcripts-agree").toEqual(server.transcript)
    }
  }
})
