/**
 * Multi-host Tear deterministic system test (`*.system.ts`) for `@openagentsinc/effect-acp`
 * Streamable HTTP/SSE transport (`POST /acp` + `GET /acp` SSE + `Last-Event-ID` resumption +
 * `AcpCookieJar` sticky affinity + `DELETE /acp` close).
 */
import { choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import {
  acpClientHost,
  type AcpClientAction,
  type AcpClientReply,
  type AcpClientSnapshot
} from "./tests/tear/acpClientHost.ts"
import { acpServerHost, type AcpServerSnapshot } from "./tests/tear/acpServerHost.ts"

export type AcpSystemAction = { readonly client: AcpClientAction }

interface AcpSystemSnapshots {
  readonly client: AcpClientSnapshot
  readonly server: AcpServerSnapshot
}

interface AcpSystemState {
  seq: number
  lastPullPulledAll: boolean
}

const snaps = (w: { readonly snapshots: object }): AcpSystemSnapshots =>
  w.snapshots as unknown as AcpSystemSnapshots

export default test<AcpSystemAction, AcpSystemState>({
  id: "effect-acp-http-sse-transport",
  description:
    "Multi-host ACP Streamable HTTP/SSE initialize, sticky cookie affinity, Last-Event-ID resumption, and clean DELETE close",
  maxSteps: 10,
  bug: "drop-sse-resumption",
  hosts: {
    client: acpClientHost,
    server: acpServerHost
  },
  links: {
    client: ["server"]
  },

  state: () => ({ seq: 1, lastPullPulledAll: true }),

  choices(w): Choice<AcpSystemAction>[] {
    const { client, server } = snaps(w)
    if (!server.initialized || client.connectionId === null) {
      return [choice({ client: { kind: "initialize" } }, 10)]
    }
    if (client.closed) {
      return [choice({ client: { kind: "initialize" } }, 5)]
    }
    const out: Choice<AcpSystemAction>[] = [
      choice({ client: { kind: "echo", seq: w.state.seq } }, 4),
      choice({ client: { kind: "pullSse" } }, server.totalEventsEmitted > client.seenEventIds.length ? 6 : 1),
      choice({ client: { kind: "close" } }, server.echoRequestsHandled >= 2 ? 2 : 1)
    ]
    return out
  },

  act(w, action) {
    if (action.client.kind === "echo") {
      w.state.seq += 1
      w.state.lastPullPulledAll = false
    }
    w.hosts.client.send(action.client)
  },

  reply(w, sent, rawReply) {
    if (sent.host !== "client") return
    const rep = rawReply as AcpClientReply
    const { client, server } = snaps(w)
    if (rep.kind === "initialize") {
      expect(rep.ok, "initialize-succeeded").toEqual(true)
      expect(client.hasAffinityCookie, "sticky-affinity-cookie-set").toEqual(true)
    } else if (rep.kind === "echo") {
      expect(rep.ok, "echo-matched-seq").toEqual(true)
    } else if (rep.kind === "pullSse") {
      expect(rep.ok, "sse-pull-200").toEqual(true)
      expect(client.seenEventIds.length, "sse-caught-up-to-server-events").toEqual(
        server.totalEventsEmitted
      )
      w.state.lastPullPulledAll = true
    } else if (rep.kind === "close") {
      expect(rep.ok, "delete-close-204").toEqual(true)
      expect(server.closed, "server-marked-closed").toEqual(true)
    }
  },

  check(w) {
    const { client, server } = snaps(w)
    expect(client.duplicateEventCount, "zero-duplicate-sse-events").toEqual(0)
    // Verify event IDs are strictly contiguous 1..N whenever caught up
    for (let i = 0; i < client.seenEventIds.length; i++) {
      expect(client.seenEventIds[i], "contiguous-sse-event-ids").toEqual(i + 1)
    }
    if (server.echoRequestsHandled > 0) {
      expect(server.cookieHeaderSeenCount > 0, "server-received-affinity-cookie").toEqual(true)
    }
  }
})
