import workpoolTest from "@convex-dev/workpool/test"
import { describe, expect, it } from "@effect/vitest"
import { convexTest } from "convex-test"
import { Effect, Exit, Layer } from "effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import { Auth } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { InteractionService, InteractionServiceError } from "../server/InteractionService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { PlatformV1ManagedService } from "../server/PlatformV1ManagedService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeWaveN5Layer = (defaultAccountId = "acct_n5_owner") => {
  const teamLayer = TeamProjectStore.layerMemory
  const baseStores = Layer.mergeAll(
    Auth.layerDev(defaultAccountId),
    GoalVerifier.layerFromEnv,
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    CreditLedgerService.layerFromEnv,
    MemoryLedgerStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    teamLayer,
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(teamLayer))
  )
  const withGitHub = GitHubPrService.layer.pipe(Layer.provideMerge(baseStores))
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGitHub))
  const interactionLayer = InteractionService.layerMemory({
    replyTokenSecret: "wave-n5-reply-hmac-secret-0123456789!",
    publicOrigin: "http://localhost"
  }).pipe(Layer.provideMerge(coreHub))
  const managedLayer = PlatformV1ManagedService.layerMemory().pipe(
    Layer.provideMerge(interactionLayer)
  )
  return Layer.mergeAll(coreHub, interactionLayer, managedLayer)
}

describe("Wave T3-N5 — Pro Interaction (ixn_) & Deployment (depl_) Enrichments (#14420)", () => {
  it.effect(
    "enforces #authority reply validation (unknown choice #50333, mandatory reason #42515, freeform gate) and preserves contextLinks + resolvedBy attribution",
    () =>
      Effect.gen(function*() {
        const accountId = "acct_n5_owner"
        const teamProjectStore = yield* TeamProjectStore
        const interactions = yield* InteractionService

        const createdProj = yield* teamProjectStore.upsertProject(accountId, {
          name: "Wave N5 Safety Project"
        })
        const projectId = createdProj.id

        const created = yield* interactions.createInteraction(accountId, projectId, {
          kind: "action_approval",
          title: "Approve high-risk production migration",
          prompt: "Select rollout path for production database cutover.",
          allowFreeform: false,
          contextLinks: [
            { label: "Migration Runbook", url: "https://docs.example.com/runbook/42" },
            { label: "Diff PR #482", url: "https://github.com/org/repo/pull/482" }
          ],
          choices: [
            {
              id: "canary_safe",
              label: "Staged 5% canary",
              description: "Rolls out to 1 shard with automatic error budget rollback.",
              recommended: true
            },
            {
              id: "force_cutover",
              label: "Force immediate 100% cutover",
              description: "Bypasses canary soak; requires incident commander justification.",
              requireReason: true
            }
          ]
        })

        expect(created.interaction.kind).toBe("action_approval")
        expect(created.interaction.contextLinks).toEqual([
          { label: "Migration Runbook", url: "https://docs.example.com/runbook/42" },
          { label: "Diff PR #482", url: "https://github.com/org/repo/pull/482" }
        ])
        expect(created.interaction.choices[1]?.description).toContain("Bypasses canary soak")
        expect(created.interaction.choices[1]?.requireReason).toBe(true)

        // 1. Unknown choiceId is rejected with 400 unknown_interaction_choice (#50333)
        const unknownExit = yield* Effect.exit(
          interactions.resolveInteraction(accountId, projectId, created.interaction.interactionId, {
            choiceId: "non_existent_option"
          })
        )
        expect(Exit.isFailure(unknownExit)).toBe(true)
        if (Exit.isFailure(unknownExit)) {
          const err = unknownExit.cause.reasons[0]
          const failVal = err && "error" in err ? (err.error as InteractionServiceError) : null
          expect(failVal?.status).toBe(400)
          expect(failVal?.message).toContain("unknown_interaction_choice")
        }

        // 2. Pure freeform is rejected when allowFreeform === false
        const freeformExit = yield* Effect.exit(
          interactions.resolveInteraction(accountId, projectId, created.interaction.interactionId, {
            freeformText: "Do something custom"
          })
        )
        expect(Exit.isFailure(freeformExit)).toBe(true)

        // 3. Selecting a choice with requireReason: true without reason/note fails with 400 interaction_reason_required (#42515)
        const missingReasonExit = yield* Effect.exit(
          interactions.resolveInteraction(accountId, projectId, created.interaction.interactionId, {
            choiceId: "force_cutover",
            reason: "   "
          })
        )
        expect(Exit.isFailure(missingReasonExit)).toBe(true)
        if (Exit.isFailure(missingReasonExit)) {
          const err = missingReasonExit.cause.reasons[0]
          const failVal = err && "error" in err ? (err.error as InteractionServiceError) : null
          expect(failVal?.status).toBe(400)
          expect(failVal?.message).toContain("interaction_reason_required")
        }

        // 4. Supplying a rationale note resolves cleanly and records resolvedByAccountId + resolvedByLabel
        const resolved = yield* interactions.resolveInteraction(
          accountId,
          projectId,
          created.interaction.interactionId,
          {
            choiceId: "force_cutover",
            note: "SEV-1 mitigation approved by on-call IC (INC-91).",
            respondentLabel: "Commander Alice"
          }
        )
        expect(resolved.interaction.state).toBe("resolved")
        expect(resolved.interaction.resolvedByAccountId).toBe(accountId)
        expect(resolved.interaction.resolvedByLabel).toBe("Commander Alice")
        expect(resolved.interaction.resolution?.reason).toBe(
          "SEV-1 mitigation approved by on-call IC (INC-91)."
        )

        // 5. Interaction-level requireReason also enforces rationale even on choices without per-choice requireReason
        const ixnLevelReason = yield* interactions.createInteraction(accountId, projectId, {
          kind: "disclosure_signoff",
          title: "Cross-boundary disclosure",
          prompt: "Approve sharing redacted summary?",
          requireReason: true,
          choices: [{ id: "approve_share", label: "Approve" }]
        })
        const ixnMissingExit = yield* Effect.exit(
          interactions.resolveInteraction(
            accountId,
            projectId,
            ixnLevelReason.interaction.interactionId,
            { choiceId: "approve_share" }
          )
        )
        expect(Exit.isFailure(ixnMissingExit)).toBe(true)

        const ixnResolved = yield* interactions.resolveInteraction(
          accountId,
          projectId,
          ixnLevelReason.interaction.interactionId,
          { choiceId: "approve_share", reason: "Verified zero PII in excerpt." }
        )
        expect(ixnResolved.interaction.state).toBe("resolved")
      }).pipe(Effect.provide(makeWaveN5Layer()))
  )

  it.effect(
    "withdraws Interaction with non-cancelling { outcome: 'withdrawn' } continuation without aborting ManagedSession or DeploymentRun (#42506) and filters Attention Inbox by kind (#42008)",
    () =>
      Effect.gen(function*() {
        const accountId = "acct_n5_owner"
        const teamProjectStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const interactions = yield* InteractionService
        const managed = yield* PlatformV1ManagedService
        const eventStore = yield* SessionEventStore

        const createdProj = yield* teamProjectStore.upsertProject(accountId, {
          name: "Wave N5 Withdraw & Inbox Project"
        })
        const projectId = createdProj.id
        const coordConvId = yield* workspaceStore.ensureCoordinator(accountId, projectId)

        // Create Managed Agent + Environment + Deployment + active DeploymentRun
        const agent = yield* managed.createAgent(accountId, {
          name: "Deploy Worker",
          model: "gemini-4-neon",
          project_id: projectId
        })
        const env = yield* managed.createEnvironment(accountId, {
          name: "Cloud Sandbox",
          project_id: projectId
        })
        const depl = yield* managed.createDeployment(accountId, {
          name: "PR Reviewer",
          agent_id: String(agent["id"]),
          environment_id: String(env["id"]),
          project_id: projectId
        })
        const run = yield* managed.triggerDeploymentRun(accountId, String(depl["id"]), {
          subjectKey: "pr:openagents/repo#101"
        })
        const sessionId = String(run["session_id"])

        // Create interactions across all 5 Pro kinds for Attention Inbox filtering (#42008)
        const qIxn = yield* interactions.createInteraction(accountId, projectId, {
          kind: "question",
          targetKind: "managed_session",
          targetId: sessionId,
          title: "Clarify target branch",
          prompt: "Should we target main or release/v1?",
          localSessionBinding: {
            harness: "openagents-desktop",
            localSessionId: sessionId
          }
        })
        yield* interactions.createInteraction(accountId, projectId, {
          kind: "tool_approval",
          title: "Approve shell command",
          prompt: "Run migration dry-run?"
        })
        yield* interactions.createInteraction(accountId, projectId, {
          kind: "action_approval",
          title: "Approve GitHub merge",
          prompt: "Squash merge PR #101?"
        })
        yield* interactions.createInteraction(accountId, projectId, {
          kind: "disclosure_signoff",
          title: "Sign off external excerpt",
          prompt: "Share benchmark summary?"
        })
        yield* interactions.createInteraction(accountId, projectId, {
          kind: "custom_tool",
          title: "Execute custom MCP widget",
          prompt: "Invoke custom billing reconciler?"
        })

        const allInbox = yield* interactions.listAttentionInbox(accountId)
        expect(allInbox.interactions).toHaveLength(5)

        const onlyToolApproval = yield* interactions.listAttentionInbox(accountId, {
          kind: "tool_approval"
        })
        expect(onlyToolApproval.interactions.map((i) => i.kind)).toEqual(["tool_approval"])

        const multiKinds = yield* interactions.listAttentionInbox(accountId, {
          kinds: ["disclosure_signoff", "custom_tool"]
        })
        expect(multiKinds.interactions).toHaveLength(2)
        expect(new Set(multiKinds.interactions.map((i) => i.kind))).toEqual(
          new Set(["disclosure_signoff", "custom_tool"])
        )

        // Withdraw question on managed_session with default resumeOnWithdraw=true (#42506)
        const withdrawn = yield* interactions.withdrawInteraction(
          accountId,
          projectId,
          qIxn.interaction.interactionId,
          { reason: "Found target branch in PR metadata; no human input needed." }
        )
        expect(withdrawn.state).toBe("withdrawn")
        expect(withdrawn.resolution?.outcome).toBe("withdrawn")
        expect(withdrawn.resolution?.reason).toBe(
          "Found target branch in PR metadata; no human input needed."
        )
        expect(withdrawn.resolution?.resumedSession).toBe(true)

        // Parent ManagedSession and DeploymentRun remain running (NOT cancelled/aborted!)
        const sessionAfter = yield* managed.getSession(accountId, sessionId)
        expect(sessionAfter["status"]).toBe("running")
        const runAfter = yield* managed.getDeploymentRun(accountId, String(run["id"]))
        expect(runAfter["status"]).toBe("running")

        // Resume queue contains the non-cancelling { outcome: "withdrawn" } continuation until acked
        const resumeQueue = yield* interactions.listResumeQueue(accountId, {
          harness: "openagents-desktop",
          localSessionId: sessionId
        })
        expect(resumeQueue.items).toHaveLength(1)
        expect(resumeQueue.items[0]?.outcome).toBe("withdrawn")
        expect(resumeQueue.items[0]?.withdrawReason).toBe(
          "Found target branch in PR metadata; no human input needed."
        )
        expect(resumeQueue.items[0]?.resumePrompt).toContain('outcome="withdrawn"')

        const acked = yield* interactions.ackResumeDelivery(
          accountId,
          qIxn.interaction.interactionId
        )
        expect(acked.resumePrompt).toContain('outcome="withdrawn"')

        const resumeQueueAfterAck = yield* interactions.listResumeQueue(accountId, {
          harness: "openagents-desktop",
          localSessionId: sessionId
        })
        expect(resumeQueueAfterAck.items).toHaveLength(0)

        // Also verify conversation target withdrawal injects continuation turn without cancelling
        const convId = coordConvId
        const convIxn = yield* interactions.createInteraction(accountId, projectId, {
          kind: "question",
          targetKind: "conversation",
          targetId: convId,
          title: "Optional style preference",
          prompt: "Tabs or spaces?"
        })
        const convWithdrawn = yield* interactions.withdrawInteraction(
          accountId,
          projectId,
          convIxn.interaction.interactionId,
          { reason: "Detected Biome config automatically", resumeOnWithdraw: true }
        )
        expect(convWithdrawn.state).toBe("withdrawn")
        expect(convWithdrawn.resolution?.resumedSession).toBe(true)
        const convEvents = yield* eventStore
          .listEvents(accountId, convId, 0, 50)
          .pipe(Effect.orElseSucceed(() => []))
        expect(
          convEvents.some(
            (e) =>
              "text" in e &&
              typeof e.text === "string" &&
              e.text.includes('outcome="withdrawn"')
          )
        ).toBe(true)
      }).pipe(Effect.provide(makeWaveN5Layer()))
  )

  it.effect(
    "enforces named Deployment concurrency pools with FIFO auto-promotion (#42518) and subjectKey deduplication/lookup (#42517), plus additive Confect table schemas",
    () =>
      Effect.gen(function*() {
        const accountId = "acct_n5_owner"
        const managed = yield* PlatformV1ManagedService

        const agent = yield* managed.createAgent(accountId, {
          name: "Pool Agent",
          model: "gemini-4-neon"
        })
        const env = yield* managed.createEnvironment(accountId, {
          name: "Pool Sandbox"
        })

        // Two deployments sharing named concurrencyPoolKey = "pool:pr-ci" with maxConcurrentRuns = 2
        const deplA = yield* managed.createDeployment(accountId, {
          name: "PR Check A",
          agent_id: String(agent["id"]),
          environment_id: String(env["id"]),
          concurrencyPoolKey: "pool:pr-ci",
          maxConcurrentRuns: 2
        })
        const deplB = yield* managed.createDeployment(accountId, {
          name: "PR Check B",
          agent_id: String(agent["id"]),
          environment_id: String(env["id"]),
          concurrencyPoolKey: "pool:pr-ci",
          maxConcurrentRuns: 2
        })
        expect(deplA["concurrency_pool_key"]).toBe("pool:pr-ci")
        expect(deplA["max_concurrent_runs"]).toBe(2)

        const run1 = yield* managed.triggerDeploymentRun(accountId, String(deplA["id"]), {
          subjectKey: "pr:owner/repo#482",
          triggerType: "webhook"
        })
        expect(run1["status"]).toBe("running")
        expect(run1["poolPosition"]).toBe("running")
        expect(run1["deduped"]).toBe(false)

        // Duplicate webhook for the same active subjectKey returns existing run without stampeding (#42517)
        const run1Dup = yield* managed.triggerDeploymentRun(accountId, String(deplA["id"]), {
          subjectKey: "pr:owner/repo#482",
          triggerType: "webhook"
        })
        expect(run1Dup["deduped"]).toBe(true)
        expect(run1Dup["id"]).toBe(run1["id"])
        expect(run1Dup["session_id"]).toBe(run1["session_id"])

        // Second distinct subject fills the 2-slot pool
        const run2 = yield* managed.triggerDeploymentRun(accountId, String(deplB["id"]), {
          subjectKey: "pr:owner/repo#483",
          triggerType: "webhook"
        })
        expect(run2["status"]).toBe("running")
        expect(run2["poolPosition"]).toBe("running")

        // Third and fourth subjects exceed maxConcurrentRuns=2 -> queued in FIFO order!
        const run3 = yield* managed.triggerDeploymentRun(accountId, String(deplA["id"]), {
          subjectKey: "pr:owner/repo#484",
          triggerType: "webhook"
        })
        const run4 = yield* managed.triggerDeploymentRun(accountId, String(deplB["id"]), {
          subjectKey: "pr:owner/repo#485",
          triggerType: "webhook"
        })
        expect(run3["status"]).toBe("queued")
        expect(run3["poolPosition"]).toBe("queued")
        expect(run4["status"]).toBe("queued")
        expect(run4["poolPosition"]).toBe("queued")

        // Dedupe also holds while a run is queued
        const run3Dup = yield* managed.triggerDeploymentRun(accountId, String(deplA["id"]), {
          subjectKey: "pr:owner/repo#484"
        })
        expect(run3Dup["deduped"]).toBe(true)
        expect(run3Dup["id"]).toBe(run3["id"])

        // Completing run1 auto-promotes oldest queued run (run3) to running while run4 remains queued!
        const settled1 = yield* managed.completeDeploymentRun(accountId, String(run1["id"]), {
          status: "completed"
        })
        expect(settled1["status"]).toBe("completed")

        const run3Promoted = yield* managed.getDeploymentRun(accountId, String(run3["id"]))
        const run4StillQueued = yield* managed.getDeploymentRun(accountId, String(run4["id"]))
        expect(run3Promoted["status"]).toBe("running")
        expect(run3Promoted["poolPosition"]).toBe("running")
        expect(run4StillQueued["status"]).toBe("queued")

        // Stopping run2's session also auto-promotes run4!
        yield* managed.archiveSession(accountId, String(run2["session_id"]))
        const run4Promoted = yield* managed.getDeploymentRun(accountId, String(run4["id"]))
        expect(run4Promoted["status"]).toBe("running")
        expect(run4Promoted["poolPosition"]).toBe("running")

        // Once pr:owner/repo#482 has completed, re-triggering starts a new run and subjectKey lookup returns both
        const run1Retry = yield* managed.triggerDeploymentRun(accountId, String(deplA["id"]), {
          subjectKey: "pr:owner/repo#482"
        })
        expect(run1Retry["deduped"]).toBe(false)
        expect(run1Retry["id"]).not.toBe(run1["id"])

        const bySubject = yield* managed.listDeploymentRuns(accountId, {
          subjectKey: "pr:owner/repo#482"
        })
        expect(bySubject).toHaveLength(2)

        // Verify Confect table definitions accept all additive fields and by_subjectKey index
        const t = convexTest(convexSchema, confectModules)
        workpoolTest.register(t, "workpool")
        yield* Effect.promise(() =>
          t.run(async (ctx) => {
            await ctx.db.insert("interactions", {
              interactionId: "ixn_confect_n5",
              projectId: "prj_n5",
              accountId,
              targetKind: "managed_session",
              targetId: "sesn_1",
              kind: "tool_approval",
              state: "open",
              title: "Approve tool",
              prompt: "Allow?",
              choices: [
                {
                  choiceId: "yes",
                  label: "Allow",
                  description: "Runs read-only check",
                  requireReason: true
                }
              ],
              allowFreeform: false,
              requireReason: true,
              contextLinks: [{ label: "Spec", url: "https://openagents.com/spec" }],
              resumeMode: "auto",
              externalBindings: [],
              createdMs: 1000,
              updatedMs: 1000
            })
            await ctx.db.insert("deployments", {
              deploymentId: "depl_confect_n5",
              ownerScope: "account",
              ownerId: accountId,
              name: "Pooled Depl",
              agentId: "agent_1",
              environmentId: "env_1",
              vaultIds: [],
              memoryStoreIds: [],
              resourcesJson: "[]",
              initialEventsJson: "[]",
              triggerKind: "webhook",
              concurrencyPoolKey: "pool:pr-ci",
              maxConcurrentRuns: 2,
              status: "active",
              createdByAccountId: accountId,
              createdMs: 1000,
              updatedMs: 1000
            })
            await ctx.db.insert("deploymentRuns", {
              deploymentRunId: "drun_confect_n5",
              deploymentId: "depl_confect_n5",
              ownerScope: "account",
              ownerId: accountId,
              triggerType: "webhook",
              subjectKey: "pr:owner/repo#482",
              poolPosition: "queued",
              sessionId: "sesn_1",
              agentSnapshotJson: "{}",
              hasError: false,
              createdMs: 1000
            })
            const indexedRuns = await ctx.db
              .query("deploymentRuns")
              .withIndex("by_subjectKey", (q) =>
                q
                  .eq("ownerScope", "account")
                  .eq("ownerId", accountId)
                  .eq("subjectKey", "pr:owner/repo#482")
              )
              .collect()
            expect(indexedRuns).toHaveLength(1)
            expect(indexedRuns[0]?.poolPosition).toBe("queued")
          })
        )
        void refs
      }).pipe(Effect.provide(makeWaveN5Layer()))
  )
})
