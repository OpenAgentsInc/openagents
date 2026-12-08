import { Data, Effect, Layer } from "effect"
import {
  DEV_SEED_ACCOUNT_ID,
  DEV_SEED_APPROVAL_THREAD_ID,
  DEV_SEED_DONE_THREAD_1_ID,
  DEV_SEED_DONE_THREAD_2_ID,
  DEV_SEED_EMPTY_CHAT_ID,
  DEV_SEED_LONG_THREAD_ID,
  DEV_SEED_NPUB,
  DEV_SEED_PROJECT_ID,
  DEV_SEED_PUBKEY_HEX,
  DEV_SEED_TEAM_MEMBER_ACCOUNT_ID,
  DEV_SEED_WORKING_THREAD_ID,
  isSeededTestAccountId
} from "@openagentsinc/shared/dev-seed-fixture.ts"
import type { AppendEventInput } from "./SessionEventStore.ts"
import { isProductionEnvironment } from "./Auth.ts"
import { resolveBillingAccountId } from "@openagentsinc/shared/credits.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { GitHubConnectionStore } from "./GitHubConnectionStore.ts"
import { InteractionService } from "./InteractionService.ts"
import { NostrIdentityService } from "./NostrIdentityService.ts"
import { ProjectWorkspaceStore } from "./ProjectWorkspaceStore.ts"
import { SessionEventStore } from "./SessionEventStore.ts"
import { TeamDocStore } from "./TeamDocStore.ts"
import { TeamProjectStore } from "./TeamProjectStore.ts"

export { isSeededTestAccountId }

export class DevSeedFixtureForbiddenError extends Data.TaggedError("DevSeedFixtureForbiddenError")<{
  readonly message: string
}> {
  constructor(messageOrProps: string | { readonly message: string }) {
    super(typeof messageOrProps === "string" ? { message: messageOrProps } : messageOrProps)
  }
}

/**
 * Verifies whether `OA_DEV_SEED_FIXTURE=1` is requested AND safe to enable.
 *
 * Strictly local-dev-only: throws `DevSeedFixtureForbiddenError` if enabled in
 * production (`NODE_ENV=production`, `VERCEL_ENV=production`, `K_SERVICE`, `VERCEL=1`)
 * or when any live Convex or WorkOS backend credential/URL is present.
 */
export const assertDevSeedFixtureAllowed = (
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean => {
  const flag = (env["OA_DEV_SEED_FIXTURE"] ?? "").trim().toLowerCase()
  if (flag !== "1" && flag !== "true") {
    return false
  }
  if (isProductionEnvironment(env) || (env["VERCEL"] ?? "").trim() === "1") {
    throw new DevSeedFixtureForbiddenError(
      "OA_DEV_SEED_FIXTURE cannot be enabled in production environments."
    )
  }
  const hasConvex =
    (env["CONVEX_URL"] ?? "").trim().length > 0 ||
    (env["OA_CONVEX_URL"] ?? "").trim().length > 0 ||
    (env["VITE_CONVEX_URL"] ?? "").trim().length > 0
  if (hasConvex) {
    throw new DevSeedFixtureForbiddenError(
      "OA_DEV_SEED_FIXTURE requires local in-memory mode and refuses Convex URLs."
    )
  }
  const hasWorkosSecret =
    (env["WORKOS_API_KEY"] ?? "").trim().length > 0 ||
    (env["OA_WORKOS_API_KEY"] ?? "").trim().length > 0
  if (hasWorkosSecret) {
    throw new DevSeedFixtureForbiddenError(
      "OA_DEV_SEED_FIXTURE refuses live WorkOS API credentials."
    )
  }
  return true
}

const buildReleaseChecklistDocJson = (): string =>
  JSON.stringify({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Verify session key rotation, webhook signatures, and zero-downtime rollout steps before promoting staging."
          }
        ]
      },
      {
        type: "bullet_list",
        content: [
          {
            type: "list_item",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Confirm epoch header verification passes unit suite." }]
              }
            ]
          },
          {
            type: "list_item",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Review database index migration plan with Marcus." }]
              }
            ]
          },
          {
            type: "list_item",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Run smoke checks on Harbor staging worker." }]
              }
            ]
          }
        ]
      }
    ]
  })

export const seedLocalDevFixture = Effect.gen(function*() {
  const teamProjectStore = yield* TeamProjectStore
  const projectWorkspaceStore = yield* ProjectWorkspaceStore
  const teamDocStore = yield* TeamDocStore
  const eventStore = yield* SessionEventStore
  const creditLedger = yield* CreditLedgerService
  const gitHubStore = yield* GitHubConnectionStore
  const interactionService = yield* InteractionService
  const nostrIdentity = yield* NostrIdentityService

  if (
    teamProjectStore.mode !== "memory" ||
    projectWorkspaceStore.mode !== "memory" ||
    teamDocStore.mode !== "memory" ||
    eventStore.mode !== "memory" ||
    creditLedger.mode !== "memory"
  ) {
    return yield* Effect.die(
      new DevSeedFixtureForbiddenError(
        "seedLocalDevFixture requires all stores to run in local memory mode."
      )
    )
  }

  const accountId = DEV_SEED_ACCOUNT_ID
  const workspaceDir = (process.env["OA_SPIKE_CWD"] ?? "").trim() || process.cwd()
  const BASE_MS = Date.now() - 360_000

  // Seed Nostr sovereign identity metadata for clean account display
  yield* nostrIdentity.updateDataRights(accountId, {
    ownerEncryptedDefault: true,
    allowRedactedEvalSharing: false
  })

  // 1. Seed GitHub connection (1 connector at account level + 1 project connector)
  yield* gitHubStore
    .save(accountId, {
      token: "gho_local_fixture_token_not_real",
      login: "northstar-dev",
      name: "Elena Vance",
      email: "",
      scopes: ["repo", "read:user"]
    })
    .pipe(Effect.ignore)

  // 2. Seed Team ("Northstar")
  const team = yield* teamProjectStore.createTeam(
    accountId,
    {
      name: "Northstar",
      description: "Core runtime and sync engineering.",
      visibility: "private"
    },
    { displayName: "Elena Vance" }
  )

  // 3. Seed Credits ($50.00 grant - $1.28 across 3 completed turns = $48.72 balance)
  if (creditLedger.grantCredits) {
    for (const billingAcct of [accountId, resolveBillingAccountId(accountId, team.id)]) {
      yield* creditLedger.grantCredits({
        accountId: billingAcct,
        grantId: `grant_seed_harbor_${billingAcct}`,
        amountMicros: 50_000_000,
        expiresAtMs: BASE_MS + 90 * 24 * 60 * 60 * 1000,
        grantType: "topup",
        reason: "Prepaid USD workspace credits",
        nowMs: BASE_MS
      })
      yield* creditLedger.deduct({
        accountId: billingAcct,
        amountMicros: 480_000,
        reason: "chat_turn",
        model: "agent-q/agent-q",
        conversationId: DEV_SEED_LONG_THREAD_ID,
        turnId: "turn_long_1",
        stopReason: "finished",
        inputTokens: 14_200,
        outputTokens: 2_450,
        cachedTokens: 8_100,
        nowMs: BASE_MS + 60_000
      })
      yield* creditLedger.deduct({
        accountId: billingAcct,
        amountMicros: 520_000,
        reason: "chat_turn",
        model: "agent-q/agent-q",
        conversationId: DEV_SEED_DONE_THREAD_1_ID,
        turnId: "turn_done_1",
        stopReason: "finished",
        inputTokens: 18_400,
        outputTokens: 3_120,
        cachedTokens: 11_000,
        nowMs: BASE_MS + 120_000
      })
      yield* creditLedger.deduct({
        accountId: billingAcct,
        amountMicros: 280_000,
        reason: "chat_turn",
        model: "agent-q/agent-q",
        conversationId: DEV_SEED_DONE_THREAD_2_ID,
        turnId: "turn_done_2",
        stopReason: "finished",
        inputTokens: 9_600,
        outputTokens: 1_480,
        cachedTokens: 4_200,
        nowMs: BASE_MS + 180_000
      })
    }
  }

  // 4. Seed Project ("Harbor") with memory context, routine, and connector
  const project = yield* teamProjectStore.upsertProject(accountId, {
    id: DEV_SEED_PROJECT_ID,
    teamId: team.id,
    name: "Harbor",
    slug: "harbor",
    description: "Zero-downtime session rotation and webhook verification.",
    goal: "Ship key epoch rotation with zero dropped active sessions.",
    githubRepo: "northstar/harbor",
    repos: [{ slug: "northstar/harbor", ref: "main" }],
    memoryDoc:
      "# Harbor Notes\n\n- Session tokens carry a 2-byte key epoch prefix.\n- Run `pnpm test` before opening pull requests.\n",
    visibility: "team",
    pinned: true
  })

  yield* projectWorkspaceStore.toggleConnector(accountId, project.id, "github", {
    enabled: true,
    name: "GitHub",
    category: "code",
    description: "Pull requests and check runs for northstar/harbor"
  })

  yield* projectWorkspaceStore.upsertRoutine(accountId, project.id, {
    id: "rt_seed_nightly_01",
    name: "Nightly typecheck",
    scheduleLabel: "Daily 03:00 CT",
    cronExpression: "0 3 * * *",
    timezone: "America/Chicago",
    prompt: "Run full typecheck and report any broken contracts.",
    enabled: true
  })

  // 5. Seed Team Doc ("Harbor Release Checklist")
  const createdDoc = yield* teamDocStore.create(accountId, team.id, {
    title: "Harbor Release Checklist",
    access: "team",
    memberAccountIds: [accountId, DEV_SEED_TEAM_MEMBER_ACCOUNT_ID],
    docJson: buildReleaseChecklistDocJson()
  })

  // 6. Seed Empty Chat + 5 Project Threads in mixed states (working, waiting_on_user x2, ready_for_review, resolved)
  yield* eventStore.ensureConversation(accountId, DEV_SEED_EMPTY_CHAT_ID, {
    title: "",
    workspace: workspaceDir,
    sourceDevice: "web"
  })

  const appendBatch = (
    conversationId: string,
    turnId: string,
    events: ReadonlyArray<AppendEventInput["event"]>
  ) =>
    Effect.forEach(
      events,
      (ev) =>
        eventStore.appendEvent(accountId, {
          conversation: conversationId,
          turn: turnId,
          event: ev,
          compute: "cloud",
          model: "claude-opus-4-6",
          sourceDevice: "web",
          workspace: workspaceDir
        }),
      { discard: true }
    )

  // Thread 1: Working
  yield* projectWorkspaceStore.spawnThread(accountId, project.id, {
    externalId: DEV_SEED_WORKING_THREAD_ID,
    title: "Streamline token refresh retry",
    branchName: "feat/token-refresh-retry",
    executionTarget: "cloud",
    triageState: "working",
    triageSummary: "Running retry backoff test suite",
    progressDone: 2,
    progressTotal: 4
  })
  yield* eventStore.ensureConversation(accountId, DEV_SEED_WORKING_THREAD_ID, {
    title: "Streamline token refresh retry",
    teamId: team.id,
    projectId: project.id,
    branchName: "feat/token-refresh-retry",
    workspace: workspaceDir,
    sourceDevice: "web"
  })
  yield* appendBatch(DEV_SEED_WORKING_THREAD_ID, "turn_work_1", [
    {
      kind: "user_message",
      text: "Add jittered retry backoff when token refresh hits a transient 502.",
      createdAtMs: BASE_MS + 200_000
    },
    { kind: "started", createdAtMs: BASE_MS + 200_100 },
    {
      kind: "thinking_delta",
      text: "Checking refresh retry loop in src/session.ts.",
      createdAtMs: BASE_MS + 200_200
    },
    {
      kind: "tool_call",
      toolId: "call_work_1",
      toolName: "Bash",
      toolArgs: JSON.stringify({ command: "pnpm test tests/session.test.ts" }),
      createdAtMs: BASE_MS + 200_400
    }
  ])

  // Thread 2: Long transcript + tool rows + open question (Waiting on user)
  const openQuestionText =
    "Allow a 24-hour key overlap window during rotation, or cut over immediately?"
  yield* projectWorkspaceStore.spawnThread(accountId, project.id, {
    externalId: DEV_SEED_LONG_THREAD_ID,
    title: "Choose session key rotation policy",
    branchName: "feat/key-epoch-rotation",
    executionTarget: "cloud",
    triageState: "waiting_on_user",
    triageSummary: "Waiting on key overlap window decision",
    blockedQuestion: openQuestionText,
    progressDone: 3,
    progressTotal: 4
  })
  yield* eventStore.ensureConversation(accountId, DEV_SEED_LONG_THREAD_ID, {
    title: "Choose session key rotation policy",
    teamId: team.id,
    projectId: project.id,
    branchName: "feat/key-epoch-rotation",
    blockedQuestion: openQuestionText,
    workspace: workspaceDir,
    sourceDevice: "web"
  })

  const longTurns: ReadonlyArray<{
    readonly turnId: string
    readonly user: string
    readonly thought: string
    readonly reply: string
    readonly tools?: ReadonlyArray<AppendEventInput["event"]>
  }> = [
    {
      turnId: "turn_long_1",
      user: "Audit src/tokens.ts and src/session.ts to see how session cookies verify signing keys today.",
      thought: "Reading src/tokens.ts and src/session.ts to trace key lookup.",
      tools: [
        {
          kind: "tool_call",
          toolId: "tl_read_1",
          toolName: "Read",
          toolArgs: "src/tokens.ts"
        },
        {
          kind: "tool_result",
          toolId: "tl_read_1",
          toolName: "Read",
          toolArgs: "src/tokens.ts",
          text: "export function verifyToken(raw: string, secret: string): TokenPayload | null {\n  // Single static secret check\n}"
        },
        {
          kind: "tool_call",
          toolId: "tl_read_2",
          toolName: "Read",
          toolArgs: "src/session.ts"
        },
        {
          kind: "tool_result",
          toolId: "tl_read_2",
          toolName: "Read",
          toolArgs: "src/session.ts",
          text: "export function readSession(cookieHeader: string | undefined, secret: string) {\n  return verifyToken(parseCookie(cookieHeader), secret)\n}"
        }
      ],
      reply:
        "Today `verifyToken` in `src/tokens.ts` checks a single static secret with HMAC-SHA256 and has no key-epoch header. Rotating the secret invalidates every active browser session at once.\n\nTo rotate cleanly, we can prefix tokens with a compact epoch tag (`v2.<epoch>.<payload>.<sig>`) and verify against an ordered key ring."
    },
    {
      turnId: "turn_long_2",
      user: "Implement the key ring verifier in src/tokens.ts and run the unit tests.",
      thought: "Editing src/tokens.ts to parse key epochs and running tests.",
      tools: [
        {
          kind: "tool_call",
          toolId: "tl_edit_1",
          toolName: "Edit",
          toolArgs: JSON.stringify({ file_path: "src/tokens.ts" })
        },
        {
          kind: "tool_result",
          toolId: "tl_edit_1",
          toolName: "Edit",
          diff: "--- a/src/tokens.ts\n+++ b/src/tokens.ts\n@@ -1,6 +1,12 @@\n+export interface KeyRing {\n+  readonly activeEpoch: number\n+  readonly keys: ReadonlyMap<number, string>\n+}\n",
          text: "Updated src/tokens.ts"
        },
        {
          kind: "tool_call",
          toolId: "tl_bash_1",
          toolName: "Bash",
          toolArgs: JSON.stringify({ command: "pnpm test" })
        },
        {
          kind: "tool_result",
          toolId: "tl_bash_1",
          toolName: "Bash",
          failed: true,
          text: "FAIL tests/session.test.ts > rejects unknown epoch\nAssertionError: expected null, got { sub: 'u_1' }"
        },
        {
          kind: "tool_call",
          toolId: "tl_edit_2",
          toolName: "Edit",
          toolArgs: JSON.stringify({ file_path: "src/session.ts" })
        },
        {
          kind: "tool_result",
          toolId: "tl_edit_2",
          toolName: "Edit",
          diff: "--- a/src/session.ts\n+++ b/src/session.ts\n@@ -4,3 +4,4 @@\n+  if (!ring.keys.has(parsed.epoch)) return null\n",
          text: "Updated src/session.ts"
        },
        {
          kind: "tool_call",
          toolId: "tl_bash_2",
          toolName: "Bash",
          toolArgs: JSON.stringify({ command: "pnpm test" })
        },
        {
          kind: "tool_result",
          toolId: "tl_bash_2",
          toolName: "Bash",
          failed: false,
          text: "PASS tests/session.test.ts (14 tests in 48ms)"
        }
      ],
      reply:
        "Added `KeyRing` epoch lookup in `src/tokens.ts`, tightened unknown-epoch rejection in `src/session.ts`, and verified all 14 tests pass."
    },
    {
      turnId: "turn_long_3",
      user: "How should we handle tokens minted without an epoch prefix from before the deploy?",
      thought: "Checking legacy v1 token fallback rules.",
      reply:
        "Treat unprefixed tokens as epoch `0` only while epoch `0` remains in the key ring. Once epoch `0` is retired, unprefixed tokens fail closed in constant time alongside unknown epochs."
    },
    {
      turnId: "turn_long_4",
      user: "Check clock skew bounds and replay cache memory usage under burst load.",
      thought: "Calculating memory footprint for bounded replay cache.",
      reply:
        "At 4,096 entries (64-byte SHA-256 hex key + 8-byte expiry timestamp), the replay map stays under 400 KB per worker instance and evicts expired entries before inserting new keys."
    },
    {
      turnId: "turn_long_5",
      user: "Wire automatic cookie refresh when a valid prior-epoch cookie hits /api/auth/me.",
      thought: "Inspecting cookie re-issuance path on /api/auth/me.",
      reply:
        "Wired silent re-signing: when a request authenticates with a non-active key in `ring.keys`, the response sets a fresh `HttpOnly; SameSite=Lax` cookie signed under `ring.activeEpoch`."
    }
  ]

  let tsCursor = BASE_MS + 300_000
  for (const item of longTurns) {
    const events: Array<AppendEventInput["event"]> = [
      { kind: "user_message", text: item.user, createdAtMs: (tsCursor += 1_000) },
      { kind: "started", createdAtMs: (tsCursor += 100) },
      { kind: "thinking_delta", text: item.thought, createdAtMs: (tsCursor += 100) },
      ...(item.tools ?? []).map((t) => ({ ...t, createdAtMs: (tsCursor += 200) })),
      { kind: "text_delta", text: item.reply, createdAtMs: (tsCursor += 200) },
      { kind: "completed", stopReason: "finished", createdAtMs: (tsCursor += 100) }
    ]
    yield* appendBatch(DEV_SEED_LONG_THREAD_ID, item.turnId, events)
  }

  // Open question turn at the bottom of the long thread
  yield* appendBatch(DEV_SEED_LONG_THREAD_ID, "turn_long_6_ask", [
    {
      kind: "user_message",
      text: "Finalize the production rotation config for Harbor.",
      createdAtMs: (tsCursor += 1_000)
    },
    { kind: "started", createdAtMs: (tsCursor += 100) },
    {
      kind: "thinking_delta",
      text: "Need confirmation on overlap window before writing rotation config.",
      createdAtMs: (tsCursor += 100)
    },
    {
      kind: "approval",
      approvalStatus: "requested",
      ticket: 7,
      question: true,
      text: openQuestionText,
      options: ["24-hour overlap window", "Immediate cutover"],
      createdAtMs: (tsCursor += 200)
    }
  ])
  void interactionService

  // Thread 3: Waiting on user (approval)
  yield* projectWorkspaceStore.spawnThread(accountId, project.id, {
    externalId: DEV_SEED_APPROVAL_THREAD_ID,
    title: "Approve index migration",
    branchName: "feat/session-epoch-index",
    executionTarget: "cloud",
    triageState: "waiting_on_user",
    triageSummary: "Waiting to run index migration check",
    blockedQuestion: "Run concurrent index creation against local test schema?"
  })
  yield* eventStore.ensureConversation(accountId, DEV_SEED_APPROVAL_THREAD_ID, {
    title: "Approve index migration",
    teamId: team.id,
    projectId: project.id,
    branchName: "feat/session-epoch-index",
    workspace: workspaceDir,
    sourceDevice: "web"
  })
  yield* appendBatch(DEV_SEED_APPROVAL_THREAD_ID, "turn_appr_1", [
    {
      kind: "user_message",
      text: "Add the composite index on (account_id, key_epoch) and verify migration.",
      createdAtMs: (tsCursor += 1_000)
    },
    { kind: "started", createdAtMs: (tsCursor += 100) },
    {
      kind: "approval",
      approvalStatus: "requested",
      ticket: 3,
      question: false,
      toolName: "Bash",
      text: "pnpm migrate:verify --concurrent",
      createdAtMs: (tsCursor += 200)
    }
  ])

  // Thread 4: Done (ready_for_review) + PR
  yield* projectWorkspaceStore.spawnThread(accountId, project.id, {
    externalId: DEV_SEED_DONE_THREAD_1_ID,
    title: "Trim bundle size on mobile shell",
    branchName: "fix/mobile-bundle-trim",
    executionTarget: "cloud",
    triageState: "ready_for_review",
    triageSummary: "Reduced mobile chunk by 38 KB; PR #42 green"
  })
  yield* eventStore.ensureConversation(accountId, DEV_SEED_DONE_THREAD_1_ID, {
    title: "Trim bundle size on mobile shell",
    teamId: team.id,
    projectId: project.id,
    branchName: "fix/mobile-bundle-trim",
    workspace: workspaceDir,
    sourceDevice: "web"
  })
  yield* appendBatch(DEV_SEED_DONE_THREAD_1_ID, "turn_done_1", [
    {
      kind: "user_message",
      text: "Lazy-load syntax grammars in the mobile bundle.",
      createdAtMs: (tsCursor += 1_000)
    },
    { kind: "started", createdAtMs: (tsCursor += 100) },
    {
      kind: "text_delta",
      text: "Moved language grammars behind dynamic imports and verified zero eager `.wasm` assets.",
      createdAtMs: (tsCursor += 200)
    },
    { kind: "completed", stopReason: "finished", createdAtMs: (tsCursor += 100) }
  ])
  yield* projectWorkspaceStore.upsertPullRequest(accountId, project.id, {
    id: "pr_seed_42",
    conversationId: DEV_SEED_DONE_THREAD_1_ID,
    repoSlug: "northstar/harbor",
    prNumber: 42,
    title: "perf(mobile): lazy-load syntax grammars",
    branchName: "fix/mobile-bundle-trim",
    baseBranch: "main",
    status: "open",
    additions: 46,
    deletions: 118,
    ciPassed: 4,
    ciInProgress: 0,
    ciFailed: 0
  })

  // Thread 5: Done (resolved)
  yield* projectWorkspaceStore.spawnThread(accountId, project.id, {
    externalId: DEV_SEED_DONE_THREAD_2_ID,
    title: "Harden webhook signature check",
    branchName: "fix/webhook-timing-safe",
    executionTarget: "cloud",
    triageState: "resolved",
    triageSummary: "Merged constant-time signature check"
  })
  yield* eventStore.ensureConversation(accountId, DEV_SEED_DONE_THREAD_2_ID, {
    title: "Harden webhook signature check",
    teamId: team.id,
    projectId: project.id,
    branchName: "fix/webhook-timing-safe",
    workspace: workspaceDir,
    sourceDevice: "web"
  })
  yield* appendBatch(DEV_SEED_DONE_THREAD_2_ID, "turn_done_2", [
    {
      kind: "user_message",
      text: "Switch webhook HMAC comparison to timingSafeEqual.",
      createdAtMs: (tsCursor += 1_000)
    },
    { kind: "started", createdAtMs: (tsCursor += 100) },
    {
      kind: "text_delta",
      text: "Replaced string equality with length-guarded `timingSafeEqual` and added replay skew tests.",
      createdAtMs: (tsCursor += 200)
    },
    { kind: "completed", stopReason: "finished", createdAtMs: (tsCursor += 100) }
  ])

  return {
    accountId,
    npub: DEV_SEED_NPUB,
    pubkeyHex: DEV_SEED_PUBKEY_HEX,
    teamId: team.id,
    projectId: project.id,
    docId: createdDoc.docId
  }
})

export const DevSeedFixtureLayer = Layer.effectDiscard(
  Effect.suspend(() =>
    assertDevSeedFixtureAllowed(process.env) ? seedLocalDevFixture : Effect.void
  )
)
