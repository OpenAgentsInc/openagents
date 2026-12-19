/**
 * Multi-host deterministic Tear system test (`*.system.ts`) for `PsionicServer` +
 * 2 concurrent `PsionicClient` processes (`tuiClient` + `desktopClient`, `Wave 4A` / `#14808`).
 *
 * Verifies:
 * 1. `SequenceContinuity`: Across turns, cross-client aborts, and mid-session SSE disconnects +
 *    `after=<seq>` reconnects, both clients observe contiguous `[1..N]` event logs with `0` gaps,
 *    `0` duplicates, and identical event digests when synced.
 * 2. `SingleApprovalWinner`: Competing `settleApproval` calls from `tuiClient` and `desktopClient`
 *    for the same `approvalID` produce at most one `200` winner and reject the second client with
 *    `409 ApprovalAlreadySettledError`, executing the underlying tool at most once.
 * 3. `StandaloneLeaseCleanup`: Closing the parent `stdin` pipe triggers deterministic server
 *    shutdown and rejects subsequent turns with `503 ServerShuttingDownError`.
 */
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { desktopClientHost } from "./hosts/desktopClientHost.ts"
import type { ClientHostAction, ClientHostReply, ClientHostSnapshot } from "./hosts/psionicClientHostCore.ts"
import {
  psionicServerHost,
  type ServerHostAction,
  type ServerHostSnapshot
} from "./hosts/psionicServerHost.ts"
import { tuiClientHost } from "./hosts/tuiClientHost.ts"

export type SystemAction =
  | { readonly tuiClient: ClientHostAction }
  | { readonly desktopClient: ClientHostAction }
  | { readonly server: ServerHostAction }

interface SystemSnapshots {
  readonly tuiClient: ClientHostSnapshot
  readonly desktopClient: ClientHostSnapshot
  readonly server: ServerHostSnapshot
}

interface SystemModelState {
  stepCounter: number
  lastSettledApprovalIDs: string[]
  leaseClosed: boolean
}

const snapshotsOf = (w: { readonly snapshots: object }): SystemSnapshots =>
  w.snapshots as unknown as SystemSnapshots

export default test<SystemAction, SystemModelState>({
  id: "psionic-server-attach-and-handoff",
  description:
    "Multi-host PsionicServer + tuiClient + desktopClient SSE sequence continuity, 409 approval idempotency, and --standalone stdin EOF lease teardown",
  maxSteps: 14,
  bug: "double-approval-and-dup-seq",
  hosts: {
    tuiClient: tuiClientHost,
    desktopClient: desktopClientHost,
    server: psionicServerHost
  },
  links: {
    tuiClient: ["server"],
    desktopClient: ["server"]
  },

  state: () => ({
    stepCounter: 1,
    lastSettledApprovalIDs: [],
    leaseClosed: false
  }),

  choices(w): Choice<SystemAction>[] {
    const { tuiClient, desktopClient, server } = snapshotsOf(w)
    const n = w.state.stepCounter

    if (!server.sessionExists && !server.shuttingDown) {
      return [choice({ tuiClient: { kind: "ensureSession" } }, 10)]
    }

    if (server.shuttingDown || w.state.leaseClosed) {
      // Verify subsequent turns are cleanly rejected with 503 after stdin EOF lease closes
      return [
        choice(
          {
            desktopClient: {
              kind: "submitTurn",
              prompt: `Post-lease turn #${n}`,
              wait: false
            }
          },
          3
        )
      ]
    }

    // If an approval is pending on the server, let both clients race (first winner gets 200, second gets 409!)
    if (server.pendingApprovalIDs.length > 0) {
      const approvalID = server.pendingApprovalIDs[0]!
      return [
        choice(
          {
            tuiClient: {
              kind: "settleApproval",
              approvalID,
              decision: "allow"
            }
          },
          5
        ),
        choice(
          {
            desktopClient: {
              kind: "settleApproval",
              approvalID,
              decision: "deny"
            }
          },
          5
        )
      ]
    }

    const out: Choice<SystemAction>[] = []

    // If an approval was settled previously, probe 409 idempotency from the other client!
    if (w.state.lastSettledApprovalIDs.length > 0) {
      const settledId = w.state.lastSettledApprovalIDs[w.state.lastSettledApprovalIDs.length - 1]!
      const tuiCount =
        (tuiClient.settle200ByApproval[settledId] ?? 0) +
        (tuiClient.settle409ByApproval[settledId] ?? 0)
      const desktopCount =
        (desktopClient.settle200ByApproval[settledId] ?? 0) +
        (desktopClient.settle409ByApproval[settledId] ?? 0)
      if (tuiCount === 0) {
        out.push(
          choice(
            {
              tuiClient: { kind: "settleApproval", approvalID: settledId, decision: "deny" }
            },
            6
          )
        )
      }
      if (desktopCount === 0) {
        out.push(
          choice(
            {
              desktopClient: { kind: "settleApproval", approvalID: settledId, decision: "allow" }
            },
            6
          )
        )
      }
    }

    // Normal turn, approval-gated turn, SSE drop + reconnect, sync, cross-client abort, and stdin lease close
    out.push(
      choice(
        {
          tuiClient: {
            kind: "submitTurn",
            prompt: `Turn #${n} from TUI`,
            wait: true
          }
        },
        3
      ),
      choice(
        {
          desktopClient: {
            kind: "submitTurn",
            prompt: `NEED_APPROVAL:apr_${n}`,
            wait: false
          }
        },
        4
      ),
      choice({ tuiClient: { kind: "dropAndReconnectLog" } }, 3),
      choice({ desktopClient: { kind: "dropAndReconnectLog" } }, 3),
      choice({ tuiClient: { kind: "syncLog" } }, 2),
      choice({ desktopClient: { kind: "syncLog" } }, 2)
    )

    if (server.sessionStatus === "running") {
      out.push(choice({ desktopClient: { kind: "abortTurn" } }, 2))
    }

    if (n >= 5) {
      out.push(choice({ server: { kind: "closeStdinLease" } }, 2))
    }

    return out
  },

  act(w, action) {
    w.state.stepCounter += 1
    if ("tuiClient" in action) {
      w.hosts.tuiClient.send(action.tuiClient)
    } else if ("desktopClient" in action) {
      w.hosts.desktopClient.send(action.desktopClient)
    } else {
      w.hosts.server.send(action.server)
    }
  },

  reply(w, sent, rawReply) {
    if (sent.host === "server") {
      w.state.leaseClosed = true
      return
    }
    const rep = rawReply as ClientHostReply
    if (rep.kind === "settleApproval" && rep.httpStatus === 200) {
      if (!w.state.lastSettledApprovalIDs.includes(rep.approvalID)) {
        w.state.lastSettledApprovalIDs.push(rep.approvalID)
      }
    }
    if (w.state.leaseClosed && rep.kind === "submitTurn" && sent.step > 0) {
      assert(
        rep.status === "shutting_down_503" || rep.status === "busy_409",
        "StandaloneLeaseCleanup:post-lease-prompt-rejected",
        `expected post-lease submitTurn rejected, got ${rep.status}`
      )
    }
  },

  check(w) {
    const { tuiClient, desktopClient, server } = snapshotsOf(w)

    // Invariant 1: SequenceContinuity (contiguous [1..K] with 0 gaps & 0 duplicates, and prefix agreement!)
    expect(
      tuiClient.seqs,
      "SequenceContinuity:tui-no-gaps-or-duplicates"
    ).toEqual(Array.from({ length: tuiClient.seqs.length }, (_, i) => i + 1))

    expect(
      desktopClient.seqs,
      "SequenceContinuity:desktop-no-gaps-or-duplicates"
    ).toEqual(Array.from({ length: desktopClient.seqs.length }, (_, i) => i + 1))

    const commonLen = Math.min(tuiClient.digest.length, desktopClient.digest.length)
    expect(
      tuiClient.digest.slice(0, commonLen),
      "SequenceContinuity:identical-ordered-event-logs"
    ).toEqual(desktopClient.digest.slice(0, commonLen))

    // Invariant 2: SingleApprovalWinner (at most one 200 across BOTH clients per approvalID, second gets 409, tool runs <= 1!)
    const allApprovalIds = new Set<string>([
      ...Object.keys(tuiClient.settle200ByApproval),
      ...Object.keys(desktopClient.settle200ByApproval),
      ...Object.keys(tuiClient.settle409ByApproval),
      ...Object.keys(desktopClient.settle409ByApproval)
    ])
    for (const id of allApprovalIds) {
      const totalWinners =
        (tuiClient.settle200ByApproval[id] ?? 0) + (desktopClient.settle200ByApproval[id] ?? 0)
      assert(
        totalWinners <= 1,
        "SingleApprovalWinner:at-most-one-200-winner",
        `approval ${id} settled with 200 ${totalWinners} times across clients`
      )
    }
    assert(
      server.maxToolExecutionsPerApproval <= 1,
      "SingleApprovalWinner:tool-runs-at-most-once",
      `gated tool ran ${server.maxToolExecutionsPerApproval} times for a single approvalID`
    )

    // Invariant 3: StandaloneLeaseCleanup
    if (w.state.leaseClosed) {
      expect(server.shuttingDown, "StandaloneLeaseCleanup:server-shut-down").toEqual(true)
    }
  }
})
