import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Context, Effect, Layer, Redacted } from "effect"
import { describe, expect, it } from "vitest"
import {
  canonicalJson,
  CodeModeContinuationSigner,
  makeCodeModeContinuationSigner,
  ProgressiveGateway
} from "../mcp/ProgressiveGateway.ts"
import { ALL_MCP_SCOPES, type McpAccountContext } from "../mcp/OAuthServer.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const ALICE_ACCOUNT: McpAccountContext = {
  accountId: "acct_vai06_alice",
  kind: "person",
  label: "Alice",
  sessionId: "sess_vai06_alice",
  scopes: [...ALL_MCP_SCOPES],
  origin: "http://127.0.0.1:3000"
}

const BOB_ACCOUNT: McpAccountContext = {
  accountId: "acct_vai06_bob",
  kind: "person",
  label: "Bob",
  sessionId: "sess_vai06_bob",
  scopes: [...ALL_MCP_SCOPES],
  origin: "http://127.0.0.1:3000"
}

describe("VAI-06 (#14926): Redacted-Signed Code-Mode Continuations Across Worker Restarts", () => {
  propTest(
    "1. canonicalJson is invariant under recursive object key permutations",
    property(
      gen.string({ minLength: 1, maxLength: 12 }),
      gen.int({ min: -1000, max: 1000 }),
      gen.bool(),
      (label, count, active) => {
        const a = { z: label, nested: { b: count, a: active }, list: [{ y: 2, x: 1 }] }
        const b = { list: [{ x: 1, y: 2 }], nested: { a: active, b: count }, z: label }
        expect(canonicalJson(a)).toBe(canonicalJson(b))
      }
    )
  )

  it("2. enforces HMAC signature, accountId isolation, 60s clock-skew ceiling, expiry, and single-use nonce", () => {
    let currentNow = 1_750_000_000_000
    const signer = makeCodeModeContinuationSigner({
      secret: Redacted.make("vai06-unit-hmac-secret-key-0001"),
      now: () => currentNow,
      clockSkewCeilingMs: 60_000
    })

    const token = signer.signContinuation({
      accountId: "acct_alice",
      requestId: "apr_0123456789abcdef01234567",
      expiresAtMs: currentNow + 300_000,
      code: "return 42;",
      timeoutMs: 10_000,
      maxToolCalls: 8,
      pendingStatus: "approval-required",
      pendingPath: "openagents.conversations.create",
      priorToolResults: [],
      answeredDecisions: []
    })

    // Wrong account -> strict "not-found" (does not consume nonce!)
    const wrongAcct = signer.verifyContinuation(token, {
      accountId: "acct_intruder",
      expectedRequestId: "apr_0123456789abcdef01234567"
    })
    expect(wrongAcct).toEqual({
      ok: false,
      reason: "not-found",
      message:
        "No active pending interaction 'apr_0123456789abcdef01234567' found for this account."
    })

    // Tampered signature -> "malformed"
    const tampered = `${token.slice(0, -2)}${token.endsWith("aa") ? "bb" : "aa"}`
    const tamperedRes = signer.verifyContinuation(tampered, {
      accountId: "acct_alice",
      expectedRequestId: "apr_0123456789abcdef01234567"
    })
    expect(tamperedRes.ok).toBe(false)
    if (!tamperedRes.ok) {
      expect(tamperedRes.reason).toBe("malformed")
    }

    // Clock skew > 60s into future (simulate verifier clock 90s behind issuer) -> "malformed"
    const savedNow = currentNow
    currentNow = savedNow - 90_000
    const futureSkewRes = signer.verifyContinuation(token, {
      accountId: "acct_alice",
      expectedRequestId: "apr_0123456789abcdef01234567"
    })
    expect(futureSkewRes.ok).toBe(false)
    if (!futureSkewRes.ok) {
      expect(futureSkewRes.reason).toBe("malformed")
    }

    // Expired -> "expired"
    currentNow = savedNow + 300_001
    const expiredRes = signer.verifyContinuation(token, {
      accountId: "acct_alice",
      expectedRequestId: "apr_0123456789abcdef01234567"
    })
    expect(expiredRes.ok).toBe(false)
    if (!expiredRes.ok) {
      expect(expiredRes.reason).toBe("expired")
    }

    // Valid verification consumes nonce; second replay -> "answered"
    currentNow = savedNow + 1_000
    const okRes = signer.verifyContinuation(token, {
      accountId: "acct_alice",
      expectedRequestId: "apr_0123456789abcdef01234567"
    })
    expect(okRes.ok).toBe(true)

    const replayRes = signer.verifyContinuation(token, {
      accountId: "acct_alice",
      expectedRequestId: "apr_0123456789abcdef01234567"
    })
    expect(replayRes.ok).toBe(false)
    if (!replayRes.ok) {
      expect(replayRes.reason).toBe("answered")
    }
  })

  it("3. resumes a multi-step Code-Mode script on a fresh ProgressiveGateway worker without re-executing prior side-effecting tool calls", async () => {
    const sharedSecret = Redacted.make("vai06-cross-worker-shared-secret-9999")

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // Shared backing database (`SessionEventStore`), but TWO completely separate
          // `ProgressiveGateway` instances (`worker1` and `worker2`) with disjoint in-memory `PendingEntry` maps!
          const baseStores = Layer.mergeAll(
            GoalVerifier.layerFromEnv,
            SessionEventStore.layerMemory,
            MemoryLedgerStore.layerMemory,
            GitHubConnectionStore.layerFromEnv,
            WorkerBackend.layerUnattached(),
            DesktopHostHub.layerMemory,
            WorkspaceService.layerFromEnv,
            TeamProjectStore.layerMemory
          )
          const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
          const sharedInfraCtx = yield* Layer.build(
            SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
          )
          const sharedStore = Context.get(sharedInfraCtx, SessionEventStore)
          const sharedInfraLayer = Layer.succeedContext(sharedInfraCtx)

          const buildWorkerGateway = () =>
            Layer.build(
              ProgressiveGateway.layer.pipe(
                Layer.provide(CodeModeContinuationSigner.makeLayer({ secret: sharedSecret })),
                Layer.provide(sharedInfraLayer)
              )
            )

          const worker1Ctx = yield* buildWorkerGateway()
          const worker2Ctx = yield* buildWorkerGateway()
          const worker1 = Context.get(worker1Ctx, ProgressiveGateway)
          const worker2 = Context.get(worker2Ctx, ProgressiveGateway)

          // Code-Mode script executes TWO sequential mutating calls (`conversations.create`).
          // Step 1 pauses on `worker1`, gets approved on `worker1` (creating "Conv 1"),
          // and then Step 2 pauses on `worker1`, emitting a signed `continuation_token`!
          const script = `
            const first = await tools.openagents.conversations.create({ title: "Conv 1" });
            const second = await tools.openagents.conversations.create({ title: "Conv 2" });
            return { firstId: first.conversation.id, secondId: second.conversation.id };
          `

          const pause1 = yield* worker1.execute(ALICE_ACCOUNT, {
            code: script,
            require_approval_for_writes: true
          })
          expect(pause1.status).toBe("approval-required")
          expect(typeof pause1.requestId).toBe("string")
          expect(typeof pause1.continuation_token).toBe("string")

          // Approve Step 1 on worker1 -> creates "Conv 1", then pauses at Step 2 with updated `continuation_token`!
          const pause2 = yield* worker1.resume(ALICE_ACCOUNT, {
            request_id: pause1.requestId!,
            decision: { action: "approve" }
          })
          expect(pause2.status).toBe("approval-required")
          expect(typeof pause2.requestId).toBe("string")
          expect(typeof pause2.continuation_token).toBe("string")

          // Confirm "Conv 1" already exists in the shared store before worker restart
          const beforeRestartConvs = yield* sharedStore.listConversations(ALICE_ACCOUNT.accountId)
          expect(beforeRestartConvs.length).toBe(1)

          // Cross-account attempt on worker2 MUST fail closed ("not-found")
          const bobAttempt = yield* worker2.resume(BOB_ACCOUNT, {
            request_id: pause2.requestId!,
            decision: { action: "approve" },
            continuation_token: pause2.continuation_token!
          })
          expect(bobAttempt.ok).toBe(false)
          expect(bobAttempt.status).toBe("unavailable")
          expect(bobAttempt.reason).toBe("not-found")

          // Now resume Step 2 on `worker2` (which has ZERO in-memory PendingEntry for pause2.requestId!)
          const completed = yield* worker2.resume(ALICE_ACCOUNT, {
            request_id: pause2.requestId!,
            decision: { action: "approve" },
            continuation_token: pause2.continuation_token!
          })
          expect(completed.ok).toBe(true)
          expect(completed.status).toBe("completed")

          // CRITICAL INVARIANT: Total conversations MUST be 2 ("Conv 1" was replayed from signed
          // priorToolResults without re-executing `conversations.create`, and "Conv 2" ran once!)
          const afterResumeConvs = yield* sharedStore.listConversations(ALICE_ACCOUNT.accountId)
          expect(afterResumeConvs.length).toBe(2)

          const val = completed.value as { firstId: string; secondId: string }
          expect(typeof val.firstId).toBe("string")
          expect(typeof val.secondId).toBe("string")
          expect(val.firstId).not.toBe(val.secondId)

          // Replaying the same continuation_token again on worker2 MUST fail closed ("answered")
          const replayAttempt = yield* worker2.resume(ALICE_ACCOUNT, {
            request_id: pause2.requestId!,
            decision: { action: "approve" },
            continuation_token: pause2.continuation_token!
          })
          expect(replayAttempt.ok).toBe(false)
          expect(replayAttempt.status).toBe("unavailable")
          expect(replayAttempt.reason).toBe("answered")
        })
      )
    )
  })
})
