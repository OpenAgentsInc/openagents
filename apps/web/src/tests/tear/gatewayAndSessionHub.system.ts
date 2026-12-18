/**
 * Multi-host Tear deterministic system test (`*.system.ts`) for `apps/web`
 * Gateway + SessionEventStore + CreditLedgerService + fake SSE `llm` stand-in service.
 *
 * Proves:
 * 1. Exact USD credit conservation across retries, upstream 500s, and mid-stream TCP cuts (`reply.cut()`).
 * 2. Zero cross-tenant event bleed between `acct_alpha` and `acct_beta`.
 * 3. Idempotent once-per-turn credit deduction even when the same `turnId` is retried.
 */
import {
  choice,
  expect,
  reply,
  test,
  type Choice,
  type OpenCall,
  type ReplyPart
} from "@anomaly/tear/mbt"
import {
  gatewayClientHost,
  type GatewayClientAction,
  type GatewayClientSnapshot
} from "./hosts/gatewayClientHost.ts"
import {
  GATEWAY_ACCOUNTS,
  gatewayServerHost,
  INITIAL_GRANT_MICROS,
  TURN_COST_MICROS,
  type GatewayServerSnapshot
} from "./hosts/gatewayServerHost.ts"

export type GatewaySystemAction =
  | { readonly client: GatewayClientAction }
  | { readonly llm: { readonly call: string; readonly part: ReplyPart } }

interface GatewaySystemSnapshots {
  readonly client: GatewayClientSnapshot
  readonly gateway: GatewayServerSnapshot
}

interface GatewaySystemState {
  seq: number
  lastAlphaTurnId: string | null
  streamPhase: Record<string, "head" | "chunk">
}

const snaps = (w: { readonly snapshots: object }): GatewaySystemSnapshots =>
  w.snapshots as unknown as GatewaySystemSnapshots

const openLlm = (w: { readonly calls: readonly OpenCall[] }): readonly OpenCall[] =>
  w.calls.filter((c) => c.service === "llm")

export default test<GatewaySystemAction, GatewaySystemState>({
  id: "web-gateway-session-credits",
  description:
    "Multi-host Gateway + CreditLedgerService + SessionEventStore SSE streaming, TCP cut faults, tenant isolation, and once-per-turn billing",
  maxSteps: 12,
  allowPending: true,
  bug: "double-bill-turn",
  hosts: {
    client: gatewayClientHost,
    gateway: gatewayServerHost
  },
  links: {
    client: ["gateway"],
    gateway: ["llm"]
  },
  services: ["llm"],

  state: () => ({ seq: 1, lastAlphaTurnId: null, streamPhase: {} }),

  choices(w): Choice<GatewaySystemAction>[] {
    const waiting = openLlm(w)
    const out: Choice<GatewaySystemAction>[] = []

    for (const c of waiting) {
      const phase = w.state.streamPhase[c.id]
      if (!phase) {
        out.push(choice({ llm: { call: c.id, part: reply.sseHead() } }, 5))
        out.push(choice({ llm: { call: c.id, part: reply.json(500, { error: "upstream_500" }) } }, 1))
        out.push(choice({ llm: { call: c.id, part: reply.cut() } }, 1))
      } else if (phase === "head") {
        out.push(choice({ llm: { call: c.id, part: reply.sseJson({ delta: "DONE" }) } }, 5))
        out.push(choice({ llm: { call: c.id, part: reply.cut() } }, 1))
      } else {
        out.push(choice({ llm: { call: c.id, part: reply.end() } }, 6))
        out.push(choice({ llm: { call: c.id, part: reply.cut() } }, 1))
      }
    }

    if (waiting.length === 0) {
      const seq = w.state.seq
      out.push(
        choice(
          {
            client: {
              kind: "submitTurn",
              accountId: "acct_alpha",
              turnId: `t_${seq}`,
              prompt: `alpha-${seq}`
            }
          },
          4
        )
      )
      out.push(
        choice(
          {
            client: {
              kind: "submitTurn",
              accountId: "acct_beta",
              turnId: `t_${seq}`,
              prompt: `beta-${seq}`
            }
          },
          2
        )
      )
      if (w.state.lastAlphaTurnId) {
        // Retry the exact same turnId to test idempotent credit deduction!
        out.push(
          choice(
            {
              client: {
                kind: "submitTurn",
                accountId: "acct_alpha",
                turnId: w.state.lastAlphaTurnId,
                prompt: "alpha-retry"
              }
            },
            6
          )
        )
      }
    }

    return out
  },

  act(w, action) {
    if ("llm" in action) {
      const call = action.llm.call
      const cur = w.state.streamPhase[call]
      if (!cur && action.llm.part.kind === "send") {
        w.state.streamPhase = { ...w.state.streamPhase, [call]: "head" }
      } else if (cur === "head" && action.llm.part.kind === "send") {
        w.state.streamPhase = { ...w.state.streamPhase, [call]: "chunk" }
      }
      w.services.llm.reply(call, action.llm.part)
      return
    }
    w.state.seq += 1
    if (action.client.accountId === "acct_alpha") {
      w.state.lastAlphaTurnId = action.client.turnId
    }
    w.hosts.client.send(action.client)
  },

  check(w) {
    const { gateway } = snaps(w)
    expect(gateway.crossTenantEventBleed, "zero-cross-tenant-bleed").toEqual(0)
    for (const acct of GATEWAY_ACCOUNTS) {
      const expectedBalance =
        INITIAL_GRANT_MICROS - gateway.settledTurnsByAccount[acct] * TURN_COST_MICROS
      expect(gateway.balances[acct], `exact-once-per-turn-balance-${acct}`).toEqual(expectedBalance)
      expect(gateway.eventCountByAccount[acct], `events-match-settled-turns-${acct}`).toEqual(
        gateway.settledTurnsByAccount[acct]
      )
    }
  }
})
