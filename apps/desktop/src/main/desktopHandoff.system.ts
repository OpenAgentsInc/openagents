/**
 * Multi-host deterministic Tear system test (`*.system.ts`) for OpenAgents Desktop
 * Local <-> Cloud mode handoff + Psionic daemon SSE sequence continuity & 409 approval idempotency.
 */
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import {
  desktopMainHost,
  type DesktopMainAction,
  type DesktopMainReply,
  type DesktopMainSnapshot
} from "./tear/desktopMainHost.ts"
import {
  desktopPsionicServerHost,
  type DesktopServerSnapshot
} from "./tear/desktopPsionicServerHost.ts"

export type DesktopHandoffAction = { readonly desktopMain: DesktopMainAction }

interface DesktopHandoffSnapshots {
  readonly desktopMain: DesktopMainSnapshot
  readonly server: DesktopServerSnapshot
}

interface DesktopHandoffState {
  step: number
  signedIn: boolean
  localOnly: boolean
  settledApprovals: string[]
}

const snapshotsOf = (w: { readonly snapshots: object }): DesktopHandoffSnapshots =>
  w.snapshots as unknown as DesktopHandoffSnapshots

export default test<DesktopHandoffAction, DesktopHandoffState>({
  id: "desktop-local-cloud-handoff",
  description: "Multi-host Desktop main + Psionic server Local <-> Cloud handoff, SSE continuity, and approval idempotency",
  maxSteps: 12,
  bug: "drop-auth-on-handoff",
  hosts: {
    desktopMain: desktopMainHost,
    server: desktopPsionicServerHost
  },
  links: {
    desktopMain: ["server"]
  },

  state: () => ({
    step: 1,
    signedIn: false,
    localOnly: false,
    settledApprovals: []
  }),

  choices(w): Choice<DesktopHandoffAction>[] {
    const { server } = snapshotsOf(w)
    const n = w.state.step

    if (!server.sessionExists) {
      return [choice({ desktopMain: { kind: "signInAndEnsureSession" } }, 10)]
    }

    if (server.pendingApprovalIDs.length > 0) {
      const approvalID = server.pendingApprovalIDs[0]!
      return [
        choice(
          {
            desktopMain: { kind: "settleApproval", approvalID, decision: "allow" }
          },
          5
        ),
        choice(
          {
            desktopMain: { kind: "settleApproval", approvalID, decision: "deny" }
          },
          3
        )
      ]
    }

    const out: Choice<DesktopHandoffAction>[] = [
      choice({ desktopMain: { kind: "switchToLocal" } }, 4),
      choice({ desktopMain: { kind: "switchToCloud" } }, 5),
      choice(
        {
          desktopMain: { kind: "submitTurn", prompt: `hello-${n}`, wait: true }
        },
        3
      ),
      choice(
        {
          desktopMain: {
            kind: "submitTurn",
            prompt: `NEED_APPROVAL:appr_${n}`,
            wait: false
          }
        },
        3
      ),
      choice({ desktopMain: { kind: "reconnectAndSync" } }, 3)
    ]

    if (w.state.settledApprovals.length > 0) {
      const prev = w.state.settledApprovals[w.state.settledApprovals.length - 1]!
      out.push(
        choice(
          {
            desktopMain: { kind: "settleApproval", approvalID: prev, decision: "deny" }
          },
          2
        )
      )
    }

    if (!w.state.signedIn) {
      out.push(choice({ desktopMain: { kind: "signInAndEnsureSession" } }, 4))
    }

    return out
  },

  act(w, action) {
    w.state.step += 1
    w.hosts.desktopMain.send(action.desktopMain)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as DesktopMainReply
    const a = sent.action as unknown as DesktopMainAction
    if (a.kind === "signInAndEnsureSession") {
      expect(reply.authState, "handoff-sign-in-state").toEqual("signed_in")
      w.state.signedIn = true
      w.state.localOnly = false
      return
    }
    if (a.kind === "switchToLocal") {
      expect(reply.authState, "handoff-local-state").toEqual("local_only")
      w.state.localOnly = true
      return
    }
    if (a.kind === "switchToCloud") {
      if (w.state.signedIn) {
        expect(reply.authState, "handoff-restore-signed-in").toEqual("signed_in")
      }
      w.state.localOnly = false
      return
    }
    if (a.kind === "settleApproval") {
      if (reply.httpStatus === 200) {
        if (!w.state.settledApprovals.includes(a.approvalID)) {
          w.state.settledApprovals.push(a.approvalID)
        }
      } else if (w.state.settledApprovals.includes(a.approvalID)) {
        expect(reply.httpStatus, "duplicate-approval-returns-409").toEqual(409)
      }
      return
    }
    if (a.kind === "logout") {
      w.state.signedIn = false
      w.state.localOnly = true
    }
  },

  check(w) {
    const { desktopMain, server } = snapshotsOf(w)

    assert(
      !desktopMain.emittedSignedOutAfterSignIn,
      "no-signed-out-during-handoff",
      "Desktop main emitted signed_out during Local <-> Cloud handoff for a verified user"
    )

    // Sequence continuity: strictly contiguous [1..highestSeq] with 0 gaps and 0 duplicates
    for (let i = 0; i < desktopMain.seqs.length; i++) {
      expect(desktopMain.seqs[i], `sse-seq-contiguous-${i}`).toEqual(i + 1)
    }

    assert(
      server.maxToolExecutionsPerApproval <= 1,
      "tool-executed-at-most-once",
      `approval tool executed ${server.maxToolExecutionsPerApproval} times`
    )

    for (const [appr, count] of Object.entries(desktopMain.settle200ByApproval)) {
      assert(count <= 1, `single-200-winner-${appr}`, `approval ${appr} got ${count} 200 responses`)
    }
  }
})
