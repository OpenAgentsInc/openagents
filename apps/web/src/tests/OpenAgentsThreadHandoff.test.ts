import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it } from "vitest"
import {
  CC_EV_COMPLETED,
  CC_EV_TEXT_DELTA,
  CC_EV_USER_MESSAGE,
  makeTurnId
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  CloudToLocalHydrationBundleV1Schema,
  LocalToCloudPromotionReceiptV1Schema,
  OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
  type HandoffSymbolicStateLedger
} from "@openagentsinc/shared/openagents-handoff.ts"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { SessionEventStore, type SessionEventStoreApi } from "../server/SessionEventStore.ts"
import {
  OPENAGENTS_HANDOFF_ROUTE_SPECS,
  makeOpenAgentsHandoffRoutes
} from "../server/routes/openagentsHandoffRoutes.ts"
import { validateDeclaredRouteSpecs } from "../server/routes/routeAuth.ts"

const TEST_LEDGER: HandoffSymbolicStateLedger = {
  goalContract: {
    verbatimPrompt: "Verify Local <-> Cloud handoff without leaking sk_live_11112222333344445555",
    acceptanceChecks: ["403 when unconfirmed", "QSymbolicStateLedger preserved"]
  },
  compactionImmuneConstraints: [
    { scopePath: "runtime/agent/mode-authority.coax", rule: "0 surviving mutants" }
  ],
  confirmedInvariants: [
    { id: "inv-u3-1", fact: "Local mode emits 0 cloud requests", witnessSeq: 2 }
  ],
  activeHypotheses: [
    {
      id: "hyp-u3-1",
      claim: "Check AKIAIOSFODNN7EXAMPLE is scrubbed before cloud storage",
      distinguishingProbe: "inspect cloud events"
    }
  ],
  falsifiedDeadEnds: [
    {
      approachSignature: "auto-sync-without-confirm",
      counterexampleSummary: "Rejected with HTTP 403 deny_confirm",
      witnessSeq: 3
    }
  ],
  subgoals: [
    {
      id: "sg-u3-1",
      title: "Promote thread selectively",
      verifyCommand: "pnpm test",
      status: "verified_locked",
      lockedAtSeq: 5
    }
  ]
}

const buildHandoffHandler = async (opts?: {
  readonly authMode?: "dev" | "required"
  readonly initialBalanceMicros?: number
}) => {
  const store = await Effect.runPromise(SessionEventStore.makeMemoryEffect())
  const credits = CreditLedgerService.makeMemory({ enforceBalance: true })
  if ((opts?.initialBalanceMicros ?? 0) > 0 && credits.grantCredits) {
    await Effect.runPromise(
      credits.grantCredits({
        accountId: "acct_u3_test",
        grantId: "grant_u3_init",
        amountMicros: opts!.initialBalanceMicros!,
        expiresAtMs: Date.now() + 30 * 24 * 60 * 60 * 1000
      })
    )
  }

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: opts?.authMode ?? "dev",
      sessionSecret: "test-u3-handoff-secret-0123456789abcdef",
      apiTokens: new Map(),
      defaultDevAccount: "acct_u3_test"
    })
  )
  const routerLayer = Layer.mergeAll(makeOpenAgentsHandoffRoutes(), HttpServer.layerServices).pipe(
    Layer.provide(
      Layer.mergeAll(
        authLayer,
        Layer.succeed(SessionEventStore, store),
        Layer.succeed(CreditLedgerService, credits)
      )
    )
  )
  const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)
  return { handler, dispose, store }
}

const postJson = (handler: (req: Request) => Promise<Response>, path: string, body: unknown) =>
  handler(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    })
  )

describe("OpenAgents Local <-> Cloud Thread Handoff HTTP Routes (#14603 U3)", () => {
  it("declares valid authenticated route specs for /v1/handoff/local-to-cloud and /v1/handoff/cloud-to-local", () => {
    expect(OPENAGENTS_HANDOFF_ROUTE_SPECS).toHaveLength(2)
    expect(validateDeclaredRouteSpecs(OPENAGENTS_HANDOFF_ROUTE_SPECS)).toEqual([])
    for (const spec of OPENAGENTS_HANDOFF_ROUTE_SPECS) {
      expect(spec.authScope).toBe("authenticated")
    }
  })

  it("rejects unauthenticated requests with 401 and unconfirmed promotions with 403", async () => {
    const reqAuth = await buildHandoffHandler({ authMode: "required" })
    try {
      const unauthRes = await postJson(reqAuth.handler, "/v1/handoff/local-to-cloud", {
        localThreadId: "thr_1",
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        messageIds: ["m1"],
        messages: [{ id: "m1", role: "user", content: "hi", createdAtMs: 1_000 }],
        includeSymbolicLedger: false,
        includeProjectContext: false,
        maxUsdCostMicros: 100_000
      })
      expect(unauthRes.status).toBe(401)
    } finally {
      await reqAuth.dispose()
    }

    const dev = await buildHandoffHandler({ initialBalanceMicros: 5_000_000 })
    try {
      const unconfirmedRes = await postJson(dev.handler, "/v1/handoff/local-to-cloud", {
        schema: OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
        localThreadId: "thr_unconfirmed",
        explicitUserConfirmed: false,
        hasAuthenticatedSession: true,
        messageIds: ["m1"],
        messages: [{ id: "m1", role: "user", content: "hello", createdAtMs: 1_000 }],
        includeSymbolicLedger: true,
        symbolicLedger: TEST_LEDGER,
        includeProjectContext: false,
        maxUsdCostMicros: 500_000,
        estimatedCostUsdMicros: 25_000
      })
      expect(unconfirmedRes.status).toBe(403)
      const json = (await unconfirmedRes.json()) as { readonly ok: boolean; readonly verdict: string }
      expect(json.ok).toBe(false)
      expect(json.verdict).toBe("deny_confirm")
      const convs = await Effect.runPromise(dev.store.listConversations("acct_u3_test"))
      expect(convs).toHaveLength(0)
    } finally {
      await dev.dispose()
    }
  })

  it("enforces USD spend caps and account USD balance floors with 402", async () => {
    const dev = await buildHandoffHandler({ initialBalanceMicros: 100_000 }) // $0.10
    try {
      const capRes = await postJson(dev.handler, "/v1/handoff/local-to-cloud", {
        localThreadId: "thr_cap",
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        messageIds: ["m1"],
        messages: [{ id: "m1", role: "user", content: "test cap", createdAtMs: 1_000 }],
        includeSymbolicLedger: false,
        includeProjectContext: false,
        maxUsdCostMicros: 20_000,
        estimatedCostUsdMicros: 50_000
      })
      expect(capRes.status).toBe(402)
      const capJson = (await capRes.json()) as { readonly verdict: string }
      expect(capJson.verdict).toBe("deny_cap")

      const balRes = await postJson(dev.handler, "/v1/handoff/local-to-cloud", {
        localThreadId: "thr_bal",
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        messageIds: ["m1"],
        messages: [{ id: "m1", role: "user", content: "test balance", createdAtMs: 1_000 }],
        includeSymbolicLedger: false,
        includeProjectContext: false,
        maxUsdCostMicros: 500_000,
        estimatedCostUsdMicros: 250_000
      })
      expect(balRes.status).toBe(402)
      const balJson = (await balRes.json()) as { readonly verdict: string; readonly balanceUsdFormatted: string }
      expect(balJson.verdict).toBe("deny_insufficient")
      expect(balJson.balanceUsdFormatted).toBe("$0.10")
    } finally {
      await dev.dispose()
    }
  })

  it("runs full Local -> Cloud selective promotion (scrubbing secrets) -> Cloud turn -> Cloud -> Local offline hydration preserving QSymbolicStateLedger", async () => {
    const dev = await buildHandoffHandler({ initialBalanceMicros: 10_000_000 }) // $10.00
    try {
      const promotePayload = {
        schema: OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
        localThreadId: "local_thr_e2e",
        title: "Handoff E2E Thread",
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        messageIds: ["m1", "m3"],
        messages: [
          {
            id: "m1",
            role: "user" as const,
            content: "Please review sk-proj-1234567890abcdefghijklmnop in auth flow",
            createdAtMs: 1_000
          },
          {
            id: "m2",
            role: "assistant" as const,
            content: "LOCAL-ONLY UNSELECTED DRAFT MUST NEVER UPLOAD",
            createdAtMs: 2_000
          },
          {
            id: "m3",
            role: "assistant" as const,
            content: "Checked locally with API_TOKEN=secretvalue987654",
            createdAtMs: 3_000
          }
        ],
        includeSymbolicLedger: true,
        symbolicLedger: TEST_LEDGER,
        includeProjectContext: true,
        projectContext: {
          projectId: "proj_oa",
          name: "OpenAgents",
          instructions: "Keep AKIAIOSFODNN7EXAMPLE redacted",
          branch: "feat/u3-local-cloud-handoff"
        },
        maxUsdCostMicros: 1_000_000,
        estimatedCostUsdMicros: 25_000,
        idempotencyKey: "idem_u3_e2e_1"
      }

      const promoRes = await postJson(dev.handler, "/v1/handoff/local-to-cloud", promotePayload)
      expect(promoRes.status).toBe(200)
      const receipt = Schema.decodeUnknownSync(LocalToCloudPromotionReceiptV1Schema)(
        await promoRes.json()
      )
      expect(receipt.ok).toBe(true)
      expect(receipt.mode).toBe("cloud")
      expect(receipt.uploadedMessageIds).toEqual(["m1", "m3"])
      expect(receipt.redactedSecretCount).toBeGreaterThanOrEqual(4)
      expect(receipt.symbolicLedgerPreserved).toBe(true)
      expect(receipt.projectContextIncluded).toBe(true)
      expect(receipt.balanceUsdFormatted).toBe("$10.00")
      expect(receipt.balanceUsdFormatted.toLowerCase()).not.toMatch(/sat|bitcoin|lightning|wallet/)

      // Idempotent replay returns exact same cloudConversationId
      const replayRes = await postJson(dev.handler, "/v1/handoff/local-to-cloud", promotePayload)
      expect(replayRes.status).toBe(200)
      const replayJson = (await replayRes.json()) as {
        readonly cloudConversationId: string
        readonly replayed?: boolean
      }
      expect(replayJson.cloudConversationId).toBe(receipt.cloudConversationId)
      expect(replayJson.replayed).toBe(true)

      // Simulate a routed Cloud continuation turn on the promoted Cloud conversation
      const appendCloudTurn = async (store: SessionEventStoreApi, conversationId: string) => {
        const userTurn = makeTurnId()
        await Effect.runPromise(
          store.appendEvent("acct_u3_test", {
            conversation: conversationId,
            turn: userTurn,
            sourceDevice: "web",
            event: {
              kind: CC_EV_USER_MESSAGE,
              text: "Continue in Cloud and summarize next steps",
              toolId: "cloud_m4"
            }
          })
        )
        const asstTurn = makeTurnId()
        await Effect.runPromise(
          store.appendEvent("acct_u3_test", {
            conversation: conversationId,
            turn: asstTurn,
            sourceDevice: "web",
            event: {
              kind: CC_EV_TEXT_DELTA,
              text: "Cloud routed reply: ",
              toolId: "cloud_m5"
            }
          })
        )
        await Effect.runPromise(
          store.appendEvent("acct_u3_test", {
            conversation: conversationId,
            turn: asstTurn,
            sourceDevice: "web",
            event: {
              kind: CC_EV_TEXT_DELTA,
              text: "ready to hand back to Agent Q locally."
            }
          })
        )
        await Effect.runPromise(
          store.appendEvent("acct_u3_test", {
            conversation: conversationId,
            turn: asstTurn,
            sourceDevice: "web",
            event: {
              kind: CC_EV_COMPLETED,
              stopReason: "end_turn"
            }
          })
        )
      }
      await appendCloudTurn(dev.store, receipt.cloudConversationId)

      // Flip back Cloud -> Local: hydrate messages + scrubbed QSymbolicStateLedger + projectContext
      const hydrateRes = await postJson(dev.handler, "/v1/handoff/cloud-to-local", {
        cloudConversationId: receipt.cloudConversationId,
        localThreadId: "local_thr_e2e",
        includeSymbolicLedger: true
      })
      expect(hydrateRes.status).toBe(200)
      const bundle = Schema.decodeUnknownSync(CloudToLocalHydrationBundleV1Schema)(
        await hydrateRes.json()
      )
      expect(bundle.mode).toBe("local")
      expect(bundle.costUsdMicros).toBe(0)
      expect(bundle.offlineCapable).toBe(true)
      expect(bundle.localThreadId).toBe("local_thr_e2e")
      expect(bundle.messages.map((m) => m.id)).toEqual(["m1", "m3", "cloud_m4", "cloud_m5"])
      expect(bundle.messages.some((m) => m.content.includes("LOCAL-ONLY UNSELECTED"))).toBe(false)
      expect(bundle.messages[0]?.content).not.toContain("sk-proj-1234567890abcdefghijklmnop")
      expect(bundle.messages[1]?.content).not.toContain("secretvalue987654")
      expect(bundle.messages[3]?.content).toBe(
        "Cloud routed reply: ready to hand back to Agent Q locally."
      )
      expect(bundle.symbolicLedger?.subgoals[0]?.status).toBe("verified_locked")
      expect(bundle.symbolicLedger?.goalContract.verbatimPrompt).not.toContain(
        "sk_live_11112222333344445555"
      )
      expect(bundle.symbolicLedger?.activeHypotheses[0]?.claim).not.toContain(
        "AKIAIOSFODNN7EXAMPLE"
      )
      expect(bundle.projectContext?.name).toBe("OpenAgents")
      expect(bundle.projectContext?.instructions).not.toContain("AKIAIOSFODNN7EXAMPLE")
    } finally {
      await dev.dispose()
    }
  })
})
