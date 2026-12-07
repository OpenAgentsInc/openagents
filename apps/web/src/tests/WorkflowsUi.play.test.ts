// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { Effect, Layer, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import {
  AnswerWorkflowQuestionCommand,
  CancelWorkflowRunCommand,
  CommandAck,
  ResumeWorkflowRunCommand,
  SessionCommandsNoop,
  StartWorkflowRunCommand
} from "../client/commands/SessionCommands.ts"
import { ProjectWorkspacePage } from "../client/pages/ProjectWorkspacePage.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { builtInEnvironments } from "@openagentsinc/shared/environments.ts"
import type { ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type { ProjectWorkflowsSnapshot } from "@openagentsinc/shared/workflows.ts"
import { WorkflowRunsPanel } from "@openagentsinc/ui/workbench"

const sampleWorkflowsSnapshot = (projectId = "prj_wf_ui"): ProjectWorkflowsSnapshot => ({
  projectId,
  workflows: [
    {
      workflowId: "wf_pr_pipeline_v1",
      projectId,
      name: "pr-ship-pipeline",
      version: 1,
      description: "Gemini triage -> Codex implement -> Claude review -> Human ship approval",
      enabled: true,
      concurrency: 2,
      asks: {
        deploy: "Release Approval"
      },
      triggers: [
        {
          id: "trig_cron_nightly",
          kind: "cron",
          label: "Nightly sweep",
          cronExpression: "0 9 * * 1-5",
          timezone: "UTC"
        },
        {
          id: "trig_gh_pr",
          kind: "github_pr",
          label: "PR opened",
          repoSlug: "OpenAgentsInc/openagents.com",
          eventActions: ["opened", "synchronize"],
          labels: ["automerge"]
        },
        {
          id: "trig_hook_deploy",
          kind: "webhook",
          label: "CI Hook",
          webhookName: "ci-complete",
          webhookPath: `/api/workflows/hooks/${projectId}/wf_pr_pipeline_v1/ci-complete`,
          signature: {
            header: "x-hub-signature-256",
            prefix: "sha256=",
            encoding: "hex",
            required: true
          }
        }
      ],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000
    }
  ],
  runs: [
    {
      runId: "wfr_multi_1",
      workflowId: "wf_pr_pipeline_v1",
      workflowName: "pr-ship-pipeline",
      workflowVersion: 1,
      projectId,
      idempotencyKey: "pr-42",
      parentRunId: null,
      title: "PR #42 · Multi-provider durable ship pipeline",
      status: "waiting",
      detail: "ask ship_gate",
      tags: ["pr-42", "multi-provider"],
      subject: {
        kind: "pull_request",
        key: "OpenAgentsInc/openagents.com#42",
        title: "Add durable workflows"
      },
      payloadJson: JSON.stringify({ prNumber: 42 }),
      resultJson: null,
      steps: [
        {
          name: "triage",
          kind: "agent",
          status: "completed",
          attempts: 1,
          startedAtMs: 1_700_000_000_000,
          endedAtMs: 1_700_000_004_200,
          detail: null,
          resultJson: JSON.stringify({ risk: "low", summary: "Scoped to workflows module" }),
          said: "Triaged PR #42 as low risk.",
          provider: "google",
          providerAccountId: "pa_google_1",
          model: "google/gemini-4-neon",
          effort: "low",
          executionTarget: "cloud",
          threadId: "thr_wf_triage"
        },
        {
          name: "implement",
          kind: "agent",
          status: "completed",
          attempts: 1,
          startedAtMs: 1_700_000_004_200,
          endedAtMs: 1_700_000_018_500,
          detail: "validated after 1 correction",
          resultJson: JSON.stringify({ filesChanged: 4, testsPassed: true }),
          said: "Implemented fix in isolated worktree.",
          provider: "openai",
          providerAccountId: "pa_openai_1",
          model: "openai/gpt-5.4",
          effort: "high",
          executionTarget: "cloud",
          threadId: "thr_wf_impl",
          worktreeBranch: "oa/wf-fix-42"
        },
        {
          name: "review",
          kind: "agent",
          status: "completed",
          attempts: 1,
          startedAtMs: 1_700_000_018_500,
          endedAtMs: 1_700_000_026_000,
          detail: null,
          resultJson: JSON.stringify({ approved: true, notes: "LGTM" }),
          said: "Reviewed diff on local desktop harness.",
          provider: "anthropic",
          providerAccountId: "pa_claude_1",
          model: "anthropic/claude-opus-4-6",
          effort: "max",
          executionTarget: "desktop",
          threadId: "thr_wf_review"
        },
        {
          name: "ship_gate",
          kind: "ask",
          status: "running",
          attempts: 1,
          startedAtMs: 1_700_000_026_000,
          endedAtMs: null,
          detail: "Ship PR #42 to production?",
          resultJson: null,
          said: null
        }
      ],
      openQuestions: [
        {
          runId: "wfr_multi_1",
          workflowId: "wf_pr_pipeline_v1",
          workflowName: "pr-ship-pipeline",
          projectId,
          stepName: "ship_gate",
          title: "Ship PR #42 to production?",
          body: "Gemini triaged, Codex implemented in `oa/wf-fix-42`, and Claude approved.",
          kind: "deploy",
          kindLabel: "Release Approval",
          choices: [
            { value: "Approve", description: "Merge and deploy to production" },
            {
              value: "Hold",
              description: "Pause release and explain what needs rework",
              requireReason: true
            }
          ],
          links: [
            { label: "PR #42", url: "https://github.com/OpenAgentsInc/openagents.com/pull/42" }
          ],
          askedAtMs: 1_700_000_026_000,
          deadlineMs: null
        }
      ],
      pauses: 0,
      resumesAtMs: null,
      startedAtMs: 1_700_000_000_000,
      endedAtMs: null,
      updatedAtMs: 1_700_000_030_000
    },
    {
      runId: "wfr_paused_2",
      workflowId: "wf_pr_pipeline_v1",
      workflowName: "pr-ship-pipeline",
      workflowVersion: 1,
      projectId,
      idempotencyKey: "pr-43",
      parentRunId: null,
      title: "PR #43 · Flaky integration step paused",
      status: "paused",
      detail: "verify: Upstream registry returned 503",
      tags: ["pr-43"],
      subject: null,
      payloadJson: JSON.stringify({ prNumber: 43 }),
      resultJson: null,
      steps: [
        {
          name: "prep",
          kind: "step",
          status: "completed",
          attempts: 1,
          startedAtMs: 1_700_000_010_000,
          endedAtMs: 1_700_000_011_000,
          detail: null,
          resultJson: JSON.stringify({ ok: true }),
          said: null
        },
        {
          name: "verify",
          kind: "step",
          status: "failed",
          attempts: 1,
          startedAtMs: 1_700_000_011_000,
          endedAtMs: 1_700_000_012_500,
          detail: "Upstream registry returned 503",
          resultJson: null,
          said: null
        }
      ],
      openQuestions: [],
      pauses: 1,
      resumesAtMs: null,
      startedAtMs: 1_700_000_010_000,
      endedAtMs: null,
      updatedAtMs: 1_700_000_012_500
    }
  ],
  openQuestions: [
    {
      runId: "wfr_multi_1",
      workflowId: "wf_pr_pipeline_v1",
      workflowName: "pr-ship-pipeline",
      projectId,
      stepName: "ship_gate",
      title: "Ship PR #42 to production?",
      body: "Gemini triaged, Codex implemented in `oa/wf-fix-42`, and Claude approved.",
      kind: "deploy",
      kindLabel: "Release Approval",
      choices: [
        { value: "Approve", description: "Merge and deploy to production" },
        {
          value: "Hold",
          description: "Pause release and explain what needs rework",
          requireReason: true
        }
      ],
      links: [
        { label: "PR #42", url: "https://github.com/OpenAgentsInc/openagents.com/pull/42" }
      ],
      askedAtMs: 1_700_000_026_000,
      deadlineMs: null
    }
  ],
  deliveries: [
    {
      deliveryId: "x-github-delivery:del_ok_1",
      projectId,
      workflowId: "wf_pr_pipeline_v1",
      workflowName: "pr-ship-pipeline",
      triggerName: "ci-complete",
      receivedAtMs: 1_700_000_020_000,
      status: "accepted",
      runId: "wfr_multi_1",
      headersRedacted: {
        "x-hub-signature-256": "[redacted]",
        "content-type": "application/json"
      },
      renderedPreview:
        "<webhook-data-a1b2c3d4e5f6>{\"status\":\"green\"}</webhook-data-a1b2c3d4e5f6>",
      error: null
    },
    {
      deliveryId: "x-github-delivery:del_bad_sig",
      projectId,
      workflowId: "wf_pr_pipeline_v1",
      workflowName: "pr-ship-pipeline",
      triggerName: "ci-complete",
      receivedAtMs: 1_700_000_025_000,
      status: "rejected_signature",
      runId: null,
      headersRedacted: { "x-hub-signature-256": "[redacted]" },
      renderedPreview: null,
      error: "Webhook HMAC-SHA256 signature verification failed."
    }
  ],
  error: null
})

const sampleWorkspaceBundle = (projectId = "prj_wf_ui"): ProjectWorkspaceBundle => ({
  project: {
    id: projectId,
    accountId: "acc_test",
    teamId: null,
    name: "OpenAgents Core",
    slug: "openagents-core",
    description: "Multi-provider control plane",
    goal: "Ship durable workflows",
    icon: "layers",
    githubRepo: "OpenAgentsInc/openagents.com",
    repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
    instructions: "Always run pnpm verify.",
    defaultEnvironmentId: null,
    defaultModel: "google/gemini-4-neon",
    coordinatorModel: "google/gemini-4-neon",
    coordinatorEffort: "medium",
    threadModel: "openai/gpt-5.4",
    threadEffort: "medium",
    maxConcurrentThreads: 5,
    planBeforeStart: false,
    autoContinueOnLimitReset: true,
    coordinatorConversationId: "conv_coord_wf",
    memoryDoc: "Always verify before merge.",
    memoryUpdatedAtMs: 1_700_000_000_000,
    defaultTools: [],
    visibility: "private",
    pinned: false,
    paused: false,
    archived: false,
    createdByAccountId: "acc_test",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000
  },
  coordinatorConversationId: "conv_coord_wf",
  threads: [],
  pullRequests: [],
  libraryItems: [],
  routines: [
    {
      id: "rtn_nightly",
      projectId,
      name: "Nightly CI Watch",
      scheduleLabel: "Weekdays at 9:00 AM",
      cronExpression: "0 9 * * 1-5",
      timezone: "UTC",
      prompt: "Check failing CI runs",
      enabled: true,
      lastRunAtMs: null,
      nextRunAtMs: 1_700_100_000_000,
      lastStatus: "scheduled",
      lastSpawnedConversationId: null,
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000
    }
  ],
  connectors: [],
  activity: [],
  usage: {
    totalThreads: 0,
    workingThreads: 0,
    waitingThreads: 0,
    reviewThreads: 0,
    resolvedThreads: 0,
    openPrs: 0,
    mergedPrs: 0,
    artifactCount: 0,
    activeRoutines: 1,
    connectedServices: 0,
    totalTurns: 4
  }
})

describe("WorkflowRunsPanel & Projects v2 Durable Workflows UI (Play + SSR)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "drives multi-provider step timeline, Needs you requireReason validation, Pause resume, Cancel, and Triggers/Webhooks inspector",
    () =>
      Effect.gen(function*() {
        const snapshot = sampleWorkflowsSnapshot()
        const events: Array<unknown> = []

        const HarnessMsg = UiSchema.TaggedEnum({
          Answered: {
            runId: Schema.String,
            stepName: Schema.String,
            choice: Schema.String,
            reason: Schema.optional(Schema.String)
          },
          Resumed: { runId: Schema.String },
          Cancelled: { runId: Schema.String },
          Started: { workflowId: Schema.String },
          OpenedThread: { threadId: Schema.String }
        })

        const Harness = Html.component({
          name: "WorkflowRunsPanelHarness",
          model: Schema.Struct({ count: Schema.Number }),
          message: HarnessMsg,
          restore: false
        }).make({
          init: () => ({ count: 0 }),
          update: {
            Answered: ($, { runId, stepName, choice, reason }) => {
              events.push({
                _tag: "AnsweredQuestion",
                runId,
                stepName,
                choice,
                ...(reason !== undefined ? { reason } : {})
              })
              return $.evolve({ count: (n) => n + 1 })
            },
            Resumed: ($, { runId }) => {
              events.push({ _tag: "RequestedResumeRun", runId })
              return $.evolve({ count: (n) => n + 1 })
            },
            Cancelled: ($, { runId }) => {
              events.push({ _tag: "RequestedCancelRun", runId })
              return $.evolve({ count: (n) => n + 1 })
            },
            Started: ($, { workflowId }) => {
              events.push({ _tag: "RequestedStartRun", workflowId })
              return $.evolve({ count: (n) => n + 1 })
            },
            OpenedThread: ($, { threadId }) => {
              events.push({ _tag: "RequestedOpenThread", threadId })
              return $.evolve({ count: (n) => n + 1 })
            }
          },
          view: (h) =>
            WorkflowRunsPanel(h, {
              key: "harness-wf-panel",
              props: { snapshot, nowMs: 1_700_000_060_000 },
              onEmit: {
                AnsweredQuestion: (p) => HarnessMsg.Answered(p),
                RequestedResumeRun: ({ runId }) => HarnessMsg.Resumed({ runId }),
                RequestedCancelRun: ({ runId }) => HarnessMsg.Cancelled({ runId }),
                RequestedStartRun: ({ workflowId }) => HarnessMsg.Started({ workflowId }),
                RequestedOpenThread: ({ threadId }) => HarnessMsg.OpenedThread({ threadId })
              }
            })
        })

        const play = yield* HtmlPlay.make(Harness, {})
        yield* TestClock.adjust("20 millis")

        // 1. Defaults to Needs you tab with run feed and open approval card
        yield* play.expect(Locator.testId("workflow-runs-panel")).toExist()
        yield* play.expect(Locator.testId("workflow-run-feed-wfr_multi_1")).toExist()
        yield* play.expect(Locator.testId("workflow-question-card-wfr_multi_1-ship_gate")).toExist()

        // 2. Step timeline displays heterogeneous Gemini -> Codex -> Claude steps
        yield* play.click(Locator.testId("workflow-step-row-triage"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("workflow-step-detail-triage")).toExist()
        yield* play.expect(Locator.text("Gemini")).toExist()
        yield* play.expect(Locator.text("google/gemini-4-neon")).toExist()

        yield* play.click(Locator.testId("workflow-step-row-implement"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("workflow-step-detail-implement")).toExist()
        yield* play.expect(Locator.text("OpenAI / Codex")).toExist()
        yield* play.expect(Locator.text("oa/wf-fix-42")).toExist()

        yield* play.click(Locator.testId("workflow-step-row-review"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("workflow-step-detail-review")).toExist()
        yield* play.expect(Locator.text("Claude")).toExist()
        yield* play.expect(Locator.text("Desktop")).toExist()

        // 3. Clicking a requireReason=true choice ("Hold") without a reason opens inline validation & does NOT emit
        yield* play.click(Locator.testId("workflow-choice-btn-ship_gate-Hold"))
        yield* TestClock.adjust("20 millis")
        expect(events).toHaveLength(0)
        yield* play.expect(Locator.testId("workflow-reason-input-ship_gate")).toExist()
        yield* play.expect(Locator.testId("workflow-reason-required-ship_gate")).toExist()
        yield* play.expect(
          Locator.text('"Hold" requires a reason before submitting.')
        ).toExist()

        // 4. Typing a reason and clicking "Hold" emits AnsweredQuestion with exact reason
        yield* play.type(Locator.testId("workflow-reason-input-ship_gate"), "Wait for canary soak")
        yield* TestClock.adjust("10 millis")
        yield* play.click(Locator.testId("workflow-choice-btn-ship_gate-Hold"))
        yield* TestClock.adjust("20 millis")
        expect(events).toContainEqual({
          _tag: "AnsweredQuestion",
          runId: "wfr_multi_1",
          stepName: "ship_gate",
          choice: "Hold",
          reason: "Wait for canary soak"
        })

        // 5. Clicking Stop on active run emits RequestedCancelRun
        yield* play.click(Locator.testId("workflow-cancel-btn-wfr_multi_1"))
        yield* TestClock.adjust("20 millis")
        expect(events).toContainEqual({
          _tag: "RequestedCancelRun",
          runId: "wfr_multi_1"
        })

        // 6. Select paused run -> shows Pause card -> Resume emits RequestedResumeRun
        yield* play.click(Locator.testId("workflow-run-item-wfr_paused_2"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("workflow-pause-card-wfr_paused_2")).toExist()
        yield* play.click(Locator.testId("workflow-resume-btn-wfr_paused_2"))
        yield* TestClock.adjust("20 millis")
        expect(events).toContainEqual({
          _tag: "RequestedResumeRun",
          runId: "wfr_paused_2"
        })

        // 7. Switch to Triggers inspector -> shows cron, GitHub PR trigger, HMAC webhook endpoint, and deliveries
        yield* play.click(Locator.text("Triggers"))
        yield* TestClock.adjust("20 millis")
        yield* play.expect(Locator.testId("workflow-triggers-inspector")).toExist()
        yield* play.expect(Locator.testId("workflow-def-card-wf_pr_pipeline_v1")).toExist()
        yield* play.expect(Locator.testId("workflow-delivery-x-github-delivery:del_ok_1")).toExist()
        yield* play.expect(Locator.testId("workflow-delivery-x-github-delivery:del_bad_sig")).toExist()

        yield* play.click(Locator.testId("workflow-start-btn-wf_pr_pipeline_v1"))
        yield* TestClock.adjust("20 millis")
        expect(events).toContainEqual({
          _tag: "RequestedStartRun",
          workflowId: "wf_pr_pipeline_v1"
        })
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect(
    "surfaces workflow ask() approval gates in Projects v2 Waiting on you and renders WorkflowRunsPanel alongside Routines",
    () =>
      Effect.gen(function*() {
        const answeredCalls: Array<{ runId: string; stepName: string; choice: string }> = []
        const resumedCalls: Array<string> = []
        const cancelledCalls: Array<string> = []
        const startedCalls: Array<string> = []

        const bundle = sampleWorkspaceBundle()
        const wfSnapshot = sampleWorkflowsSnapshot()
        const emptyCoordSession: SessionSnapshot = {
          sessionId: bundle.coordinatorConversationId,
          seq: 1,
          status: "ready",
          activeTurn: 0,
          title: "Project Coordinator",
          cwd: "/workspace/openagents.com",
          model: "google/gemini-4-neon",
          messages: [],
          todos: [],
          pendingPermit: null,
          lastError: null,
          stats: null,
          workerPid: null
        }

        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          ProjectWorkspaceQuery.toLayer(() => Stream.succeed({ workspace: bundle })),
          ProjectMcpStateQuery.layerSsr,
          ProjectWorkflowsQuery.toLayer(() => Effect.succeed(wfSnapshot)),
          SessionStream.toLayer(() => Stream.succeed(emptyCoordSession)),
          AnswerWorkflowQuestionCommand.toLayer(({ runId, stepName, choice }) => {
            answeredCalls.push({ runId, stepName, choice })
            return Effect.succeed(CommandAck.Ok())
          }),
          ResumeWorkflowRunCommand.toLayer(({ runId }) => {
            resumedCalls.push(runId)
            return Effect.succeed(CommandAck.Ok())
          }),
          CancelWorkflowRunCommand.toLayer(({ runId }) => {
            cancelledCalls.push(runId)
            return Effect.succeed(CommandAck.Ok())
          }),
          StartWorkflowRunCommand.toLayer(({ workflowId }) => {
            startedCalls.push(workflowId)
            return Effect.succeed(CommandAck.Ok())
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectWorkspacePage, {
            projectId: bundle.project.id,
            environments: [...builtInEnvironments()],
            cachedRepos: ["OpenAgentsInc/openagents.com"],
            defaultModel: "google/gemini-4-neon",
            defaultEffort: "medium",
            overviewOpen: true,
            settingsOpen: false
          })
          yield* TestClock.adjust("40 millis")

          // 1. Open workflow ask() surfaces directly inside Threads -> Waiting on you!
          yield* play.expect(Locator.testId("waiting-workflow-approvals")).toExist()
          yield* play.expect(
            Locator.testId("waiting-workflow-question-wfr_multi_1-ship_gate")
          ).toExist()

          // Direct choice button answers immediately via AnswerWorkflowQuestionCommand
          yield* play.click(Locator.testId("waiting-wf-choice-ship_gate-Approve"))
          yield* TestClock.adjust("20 millis")
          expect(answeredCalls).toContainEqual({
            runId: "wfr_multi_1",
            stepName: "ship_gate",
            choice: "Approve"
          })

          // 2. Switch to Workflows / Routines tab (`tab-routines`) -> both WorkflowRunsPanel and Scheduled Routines render
          yield* play.click(Locator.testId("tab-routines"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("workflow-runs-panel")).toExist()
          yield* play.expect(Locator.testId("workflow-run-feed-wfr_multi_1")).toExist()
          yield* play.expect(Locator.testId("routine-card-rtn_nightly")).toExist()
          yield* play.click(Locator.testId("routine-row-rtn_nightly"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("routine-run-btn-rtn_nightly")).toExist()

          // Resume paused run from inside ProjectWorkspacePage
          yield* play.click(Locator.testId("workflow-run-item-wfr_paused_2"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("workflow-resume-btn-wfr_paused_2"))
          yield* TestClock.adjust("20 millis")
          expect(resumedCalls).toContain("wfr_paused_2")
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect("renders WorkflowRunsPanel cleanly under SSR without throwing", () =>
    Effect.gen(function*() {
      const rendered = yield* HtmlServer.renderToHtml(WorkflowRunsPanel, {
        snapshot: sampleWorkflowsSnapshot(),
        nowMs: 1_700_000_060_000
      })
      expect(rendered.html).toContain("workflow-runs-panel")
      expect(rendered.html).toContain("PR #42")
      expect(rendered.html).toContain("Ship PR #42 to production?")
    })
  )
})
