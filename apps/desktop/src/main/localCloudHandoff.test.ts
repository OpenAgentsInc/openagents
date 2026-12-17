// Firm reason: 6 (Desktop E2E tests for Local <-> Cloud thread handoff, SQLite hydration, secret scrubbing, and zero silent egress, #14603 U3).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID,
  OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_RECEIPT_SCHEMA_ID,
  type HandoffMessage,
  type HandoffSymbolicStateLedger
} from "@openagentsinc/shared/openagents-handoff.ts"
import {
  createDesktopThreadHandoffBridge,
  createLocalThreadHandoffStore
} from "./localCloudHandoff.ts"

const SAMPLE_LEDGER: HandoffSymbolicStateLedger = {
  goalContract: {
    verbatimPrompt: "Audit auth without leaking sk_live_1234567890abcdef123456",
    acceptanceChecks: ["0 cloud calls in Local", "SQLite + QSymbolicStateLedger hydrated"]
  },
  compactionImmuneConstraints: [
    { scopePath: "runtime/agent/mode-authority.coax", rule: "0 surviving mutants" }
  ],
  confirmedInvariants: [
    { id: "inv-d-1", fact: "Desktop boots into Local ($0.00)", witnessSeq: 1 }
  ],
  activeHypotheses: [
    {
      id: "hyp-d-1",
      claim: "Ensure AKIAIOSFODNN7EXAMPLE is redacted before egress"
    }
  ],
  falsifiedDeadEnds: [],
  subgoals: [
    {
      id: "sg-d-1",
      title: "Verify offline continuation",
      verifyCommand: "pnpm --dir apps/desktop test",
      status: "verified_locked",
      lockedAtSeq: 4
    }
  ]
}

const LOCAL_MESSAGES: ReadonlyArray<HandoffMessage> = [
  {
    id: "m1",
    role: "user",
    content: "Check token sk-proj-9876543210abcdefghijklmnop locally first",
    createdAtMs: 1_000
  },
  {
    id: "m2",
    role: "assistant",
    content: "PRIVATE LOCAL SCRATCHPAD NOT SELECTED FOR UPLOAD",
    createdAtMs: 2_000
  },
  {
    id: "m3",
    role: "assistant",
    content: "Verified locally; API_TOKEN=topsecretvalue12345 isolated",
    createdAtMs: 3_000
  }
]

describe("Desktop Local <-> Cloud Thread Handoff Bridge (#14603 U3)", () => {
  it("keeps 0 cloud calls while resting in Local, rejects unconfirmed/over-cap promotions locally, and blocks silent escalation", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-handoff-local-"))
    let networkCalls = 0
    try {
      const store = createLocalThreadHandoffStore(path.join(tmp, "handoff.sqlite"))
      store.upsertThread({
        localThreadId: "local_thr_1",
        cloudConversationId: null,
        title: "Local Agent Q Session",
        mode: "local",
        messages: LOCAL_MESSAGES,
        symbolicLedger: SAMPLE_LEDGER,
        projectContext: {
          name: "openagents",
          cwd: "/workspace/openagents",
          branch: "feat/u3-local-cloud-handoff"
        },
        updatedAtMs: 3_000
      })

      const bridge = createDesktopThreadHandoffBridge({
        store,
        fetchImpl: async () => {
          networkCalls += 1
          return new Response("{}", { status: 200 })
        }
      })

      // 1. Preview runs strictly offline with 0 cloud calls
      const preview = bridge.previewLocalToCloud({
        localThreadId: "local_thr_1",
        messageIds: ["m1", "m3"],
        includeSymbolicLedger: true,
        includeProjectContext: true
      })
      expect(preview.selectedMessages.map((m) => m.id)).toEqual(["m1", "m3"])
      expect(preview.redactedSecretCount).toBeGreaterThanOrEqual(4)
      expect(networkCalls).toBe(0)

      // 2. Unconfirmed promotion fails closed with 403 and 0 cloud calls
      const unconfirmed = await bridge.promoteLocalToCloud({
        localThreadId: "local_thr_1",
        explicitUserConfirmed: false,
        hasAuthenticatedSession: true,
        messageIds: ["m1", "m3"],
        includeSymbolicLedger: true,
        includeProjectContext: true,
        maxUsdCostMicros: 500_000,
        estimatedCostUsdMicros: 25_000,
        balanceUsdMicros: 5_000_000,
        apiOrigin: "https://openagents.com"
      })
      expect(unconfirmed.ok).toBe(false)
      expect(unconfirmed.httpStatus).toBe(403)
      expect(unconfirmed.verdict).toBe("deny_confirm")
      expect(networkCalls).toBe(0)

      // 3. Exceeding USD spend cap fails closed with 402 and 0 cloud calls
      const overCap = await bridge.promoteLocalToCloud({
        localThreadId: "local_thr_1",
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        messageIds: ["m1", "m3"],
        includeSymbolicLedger: true,
        includeProjectContext: true,
        maxUsdCostMicros: 10_000,
        estimatedCostUsdMicros: 25_000,
        balanceUsdMicros: 5_000_000,
        apiOrigin: "https://openagents.com"
      })
      expect(overCap.ok).toBe(false)
      expect(overCap.httpStatus).toBe(402)
      expect(overCap.verdict).toBe("deny_cap")
      expect(networkCalls).toBe(0)

      // 4. Silent escalation in Local is denied when explicitEscalationEnabled === false
      const silentEsc = bridge.evaluateLocalEscalation({
        mode: "local",
        explicitEscalationEnabled: false,
        hasAuth: true,
        localConfidenceBps: 2_000,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 500_000,
        expectedLossCloudMicros: 20_000,
        balanceUsdMicros: 5_000_000,
        estimatedCostUsdMicros: 15_000
      })
      expect(silentEsc.allowed).toBe(false)
      expect(silentEsc.verdict).toBe("deny_disabled")
      expect(networkCalls).toBe(0)

      store.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("scrubs secrets pre-egress on confirmed Local -> Cloud promotion and hydrates Cloud -> Local into SQLite + QSymbolicStateLedger for offline $0.00 continuation", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-handoff-e2e-"))
    const outboundBodies: Array<{ readonly url: string; readonly rawBody: string }> = []
    try {
      const dbPath = path.join(tmp, "handoff.sqlite")
      const ledgerFilePath = path.join(tmp, "q-symbolic-ledger.json")
      const store = createLocalThreadHandoffStore(dbPath)
      store.upsertThread({
        localThreadId: "local_thr_e2e",
        cloudConversationId: null,
        title: "E2E Thread",
        mode: "local",
        messages: LOCAL_MESSAGES,
        symbolicLedger: SAMPLE_LEDGER,
        projectContext: {
          name: "openagents",
          instructions: "Keep AKIAIOSFODNN7EXAMPLE scrubbed",
          cwd: "/workspace/openagents",
          branch: "main"
        },
        updatedAtMs: 3_000
      })

      let savedCloudMessages: Array<HandoffMessage> = []
      let savedCloudLedger: HandoffSymbolicStateLedger | undefined

      const bridge = createDesktopThreadHandoffBridge({
        store,
        fetchImpl: async (input, init) => {
          const url = String(input)
          const rawBody = String(init?.body ?? "{}")
          outboundBodies.push({ url, rawBody })
          const parsed = JSON.parse(rawBody) as Record<string, unknown>

          if (url.endsWith("/v1/handoff/local-to-cloud")) {
            savedCloudMessages = (parsed["messages"] as Array<HandoffMessage>) ?? []
            savedCloudLedger = parsed["symbolicLedger"] as HandoffSymbolicStateLedger | undefined
            return new Response(
              JSON.stringify({
                schema: OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_RECEIPT_SCHEMA_ID,
                ok: true,
                cloudConversationId: "conv_cloud_e2e_1",
                localThreadId: parsed["localThreadId"],
                mode: "cloud",
                uploadedMessageIds: savedCloudMessages.map((m) => m.id),
                redactedSecretCount: 4,
                symbolicLedgerPreserved: savedCloudLedger !== undefined,
                projectContextIncluded: parsed["projectContext"] !== undefined,
                previewSummary: parsed["previewSummary"],
                maxUsdCostMicros: parsed["maxUsdCostMicros"],
                estimatedCostUsdMicros: parsed["estimatedCostUsdMicros"],
                balanceUsdMicros: 10_000_000,
                balanceUsdFormatted: "$10.00",
                promotedAtMs: 4_000
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }

          if (url.endsWith("/v1/handoff/cloud-to-local")) {
            return new Response(
              JSON.stringify({
                schema: OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID,
                cloudConversationId: "conv_cloud_e2e_1",
                localThreadId: "local_thr_e2e",
                title: "E2E Thread",
                mode: "local",
                costUsdMicros: 0,
                offlineCapable: true,
                messages: [
                  ...savedCloudMessages,
                  {
                    id: "cloud_m4",
                    role: "assistant",
                    content: "Cloud synthesis completed cleanly.",
                    createdAtMs: 5_000
                  }
                ],
                ...(savedCloudLedger ? { symbolicLedger: savedCloudLedger } : {}),
                hydratedAtMs: 6_000
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }

          return new Response("Not found", { status: 404 })
        }
      })

      // 1. Confirmed Local -> Cloud selective promotion
      const promoted = await bridge.promoteLocalToCloud({
        localThreadId: "local_thr_e2e",
        explicitUserConfirmed: true,
        hasAuthenticatedSession: true,
        messageIds: ["m1", "m3"],
        includeSymbolicLedger: true,
        includeProjectContext: true,
        maxUsdCostMicros: 500_000,
        estimatedCostUsdMicros: 25_000,
        balanceUsdMicros: 10_000_000,
        apiOrigin: "https://openagents.com",
        authHeaders: { authorization: "Bearer test_session_token" }
      })

      expect(promoted.ok).toBe(true)
      expect(promoted.receipt?.cloudConversationId).toBe("conv_cloud_e2e_1")
      expect(promoted.receipt?.balanceUsdFormatted).toBe("$10.00")
      expect(outboundBodies).toHaveLength(1)

      // Prove raw secrets & unselected local message NEVER crossed the wire
      const sentWire = outboundBodies[0]!.rawBody
      expect(sentWire).not.toContain("sk-proj-9876543210abcdefghijklmnop")
      expect(sentWire).not.toContain("sk_live_1234567890abcdef123456")
      expect(sentWire).not.toContain("topsecretvalue12345")
      expect(sentWire).not.toContain("AKIAIOSFODNN7EXAMPLE")
      expect(sentWire).not.toContain("PRIVATE LOCAL SCRATCHPAD")

      expect(store.getThread("local_thr_e2e")?.mode).toBe("cloud")
      expect(store.getThread("local_thr_e2e")?.cloudConversationId).toBe("conv_cloud_e2e_1")

      // 2. Flip back Cloud -> Local and hydrate SQLite + Agent Q disk symbolic ledger
      const hydrated = await bridge.hydrateCloudToLocal({
        cloudConversationId: "conv_cloud_e2e_1",
        localThreadId: "local_thr_e2e",
        includeSymbolicLedger: true,
        apiOrigin: "https://openagents.com",
        authHeaders: { authorization: "Bearer test_session_token" },
        ledgerFilePath
      })

      expect(hydrated.ok).toBe(true)
      expect(hydrated.bundle?.mode).toBe("local")
      expect(hydrated.bundle?.costUsdMicros).toBe(0)
      expect(hydrated.bundle?.offlineCapable).toBe(true)
      expect(hydrated.storedThread?.mode).toBe("local")
      expect(hydrated.storedThread?.messages.map((m) => m.id)).toEqual(["m1", "m3", "cloud_m4"])

      // Verify hydrated symbolic ledger file was written cleanly to disk with secrets redacted!
      const rawLedgerJson = fs.readFileSync(ledgerFilePath, "utf8")
      const loadedLedger = JSON.parse(rawLedgerJson) as HandoffSymbolicStateLedger
      expect(loadedLedger).not.toBeNull()
      expect(loadedLedger.subgoals[0]?.status).toBe("verified_locked")
      expect(loadedLedger.goalContract.verbatimPrompt).not.toContain("sk_live_1234567890abcdef123456")

      // Verify persistence survives SQLite reopen for offline Agent Q continuation
      store.close()
      const reopened = createLocalThreadHandoffStore(dbPath)
      const persisted = reopened.getThread("local_thr_e2e")
      expect(persisted?.mode).toBe("local")
      expect(persisted?.messages).toHaveLength(3)
      expect(persisted?.symbolicLedger?.subgoals[0]?.id).toBe("sg-d-1")
      reopened.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
