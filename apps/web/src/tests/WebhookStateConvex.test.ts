import { Spec } from "@confect/core"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, expectTypeOf, it } from "@effect/vitest"
import { Effect, Layer, Logger, Result, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { vi } from "vitest"
import * as webhookStateConvex from "../../convex/webhookState"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { DatabaseReader } from "../../confect/_generated/services"
import confectSpec from "../../confect/_generated/spec"
import crons from "../../confect/crons"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import {
  ConvexAdminClient,
  ConvexAdminError,
  type ConvexAdminClientApi
} from "../server/ConvexAdminClient.ts"
import {
  computeGitHubWebhookSignature,
  DEFAULT_WEBHOOK_DELIVERY_TTL_MS,
  GitHubWebhookStateError,
  GitHubWebhookStateStore,
  MAX_WEBHOOK_DELIVERY_TTL_MS,
  MIN_WEBHOOK_DELIVERY_TTL_MS,
  parseGitHubWebhookPayload,
  processGitHubWebhookEvent,
  type GitHubWebhookDeps,
  type GitHubWebhookStateStoreApi
} from "../server/GitHubWebhookService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import type { ProjectPullRequest } from "@openagentsinc/shared/teams-projects.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const convexModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, convexModules)

const makeConvexClientFromTestConfect = (c: {
  readonly query: (ref: any, args?: any) => Effect.Effect<any, any>
  readonly mutation: (ref: any, args?: any) => Effect.Effect<any, any>
}): ConvexAdminClientApi => {
  const resolveRef = (refPath: string): any => {
    const [mod, fn] = refPath.split(":")
    const group = (refs.internal as Record<string, Record<string, unknown>>)[mod ?? ""]
    if (!group || !(fn && fn in group)) {
      throw new ConvexAdminError(`Unknown internal ref ${refPath}`, 404)
    }
    return group[fn]
  }
  const mapErr = (err: unknown) =>
    err instanceof ConvexAdminError
      ? err
      : new ConvexAdminError(String(err), 500)

  return {
    url: "http://test-confect.local",
    query: (refPath, args) =>
      c.query(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    mutation: (refPath, args) =>
      c.mutation(resolveRef(refPath), args ?? {}).pipe(Effect.mapError(mapErr)),
    action: () => Effect.fail(new ConvexAdminError("action not supported in test bridge", 501)),
    watchDesktopExec: () => Effect.succeed(null)
  }
}

const makeTrackedPr = (overrides?: Partial<ProjectPullRequest>): ProjectPullRequest => ({
  id: "pr_convex_1",
  projectId: "proj_convex_1",
  conversationId: "conv_convex_1",
  repoSlug: "OpenAgentsInc/DemoRepo",
  prNumber: 42,
  title: "Persist webhook state in Convex",
  url: "https://github.com/OpenAgentsInc/DemoRepo/pull/42",
  branchName: "oa/issue-23",
  status: "open",
  ciPassed: 0,
  ciInProgress: 0,
  ciFailed: 0,
  additions: 120,
  deletions: 12,
  autoMerge: false,
  autoFixCi: true,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  ...overrides
})

const makeFailingCheckRunPayload = (repoSlug: string, prNumber: number, name = "vitest") => ({
  action: "completed",
  repository: { full_name: repoSlug },
  check_run: {
    name,
    status: "completed",
    conclusion: "failure",
    html_url: `https://github.com/${repoSlug}/runs/1001`,
    head_sha: "sha_fail_1",
    check_suite: { head_branch: "oa/issue-23" },
    pull_requests: [{ number: prNumber }],
    output: { summary: "Assertion failed in test suite" }
  }
})

const makeSynchronizePrPayload = (repoSlug: string, prNumber: number) => ({
  action: "synchronize",
  repository: { full_name: repoSlug },
  pull_request: {
    number: prNumber,
    title: "Persist webhook state in Convex",
    html_url: `https://github.com/${repoSlug}/pull/${prNumber}`,
    state: "open",
    draft: false,
    merged: false,
    additions: 125,
    deletions: 12,
    head: { ref: "oa/issue-23" }
  }
})

describe("Issue #23 (WP-0.1) Part 2: Convex webhookState, GitHubWebhookStateStore & Daily TTL Crons", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "strictly server-internal Convex exposure",
    (test) => {
      test.effect(
        "exposes zero public webhookState functions at compile time, runtime, and Convex export metadata",
        () =>
          Effect.sync(() => {
            expectTypeOf<"webhookState" extends keyof typeof refs.public ? true : false>().toEqualTypeOf<false>()
            expect("webhookState" in refs.internal).toBe(true)

            const specGroups = Spec.groups(confectSpec)
            const specFns = Object.values(specGroups.webhookState.functions) as Array<{
              readonly functionVisibility?: string
            }>
            expect(specFns.length).toBeGreaterThanOrEqual(5)
            for (const fnSpec of specFns) {
              expect(fnSpec.functionVisibility).toBe("internal")
            }

            const exportedFns = Object.entries(webhookStateConvex)
            expect(exportedFns.length).toBeGreaterThanOrEqual(5)
            for (const [name, fn] of exportedFns) {
              const meta = fn as { readonly isInternal?: boolean; readonly isPublic?: boolean }
              expect(meta.isInternal, `${name} must be strictly internal`).toBe(true)
              expect(meta.isPublic, `${name} must not be public`).not.toBe(true)
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "atomic delivery deduplication, concurrency, and TTL expiry re-claim",
    (test) => {
      test.effect(
        "deduplicates trimmed IDs, enforces single winner under concurrency, ignores blank IDs, and allows re-claim after expiry",
        () =>
          Effect.gen(function*() {
            vi.useFakeTimers()
            try {
              const startMs = Date.UTC(2026, 10, 10, 0, 0, 0)
              vi.setSystemTime(startMs)

              const c = yield* TestConfect
              const client = makeConvexClientFromTestConfect(c)
              const store = GitHubWebhookStateStore.makeConvex({ client })
              expect(store.mode).toBe("convex")

              // Blank ID is a safe no-op
              const blank = yield* store.claimDelivery("   ")
              expect(blank).toMatchObject({ claimed: false, duplicate: false, deliveryId: "" })
              expect(yield* store.hasDelivery("   ")).toBe(false)

              // First claim wins, trimmed duplicate loses
              const first = yield* store.claimDelivery("dlv_abc_1", {
                eventName: "check_run",
                ttlMs: 60_000
              })
              expect(first.claimed).toBe(true)
              expect(first.duplicate).toBe(false)
              expect(first.deliveryId).toBe("dlv_abc_1")
              expect(yield* store.hasDelivery("dlv_abc_1")).toBe(true)

              const dup = yield* store.claimDelivery("  dlv_abc_1  ", { eventName: "check_run" })
              expect(dup.claimed).toBe(false)
              expect(dup.duplicate).toBe(true)

              // Concurrent claims on the same ID: strictly 1 wins, N-1 see duplicate
              const race = yield* Effect.all(
                [
                  store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 }),
                  store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 }),
                  store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 }),
                  store.claimDelivery("dlv_race_1", { eventName: "check_run", ttlMs: 60_000 })
                ],
                { concurrency: "unbounded" }
              )
              expect(race.filter((r) => r.claimed).length).toBe(1)
              expect(race.filter((r) => r.duplicate).length).toBe(3)

              // Advance past TTL: hasDelivery becomes false and re-claim succeeds cleanly
              vi.advanceTimersByTime(61_000)
              expect(yield* store.hasDelivery("dlv_abc_1")).toBe(false)
              const reclaimed = yield* store.claimDelivery("dlv_abc_1", {
                eventName: "pull_request",
                ttlMs: 60_000
              })
              expect(reclaimed.claimed).toBe(true)
              expect(reclaimed.duplicate).toBe(false)
              expect(yield* store.hasDelivery("dlv_abc_1")).toBe(true)
            } finally {
              vi.useRealTimers()
            }
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "atomic 3-round PR fix circuit breaker and case-insensitive by_repo_pr keying",
    (test) => {
      test.effect(
        "enforces default 3-round breaker across mixed-case repoSlugs, custom limits (2 and 0), and clean resets",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const store = GitHubWebhookStateStore.makeConvex({ client })

            expect(yield* store.getPrFixIteration("OpenAgentsInc/DemoRepo", 42)).toBe(0)

            const r1 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "OpenAgentsInc/DemoRepo",
              prNumber: 42,
              projectId: "proj_1",
              reason: "github_ci_failed:vitest"
            })
            expect(r1).toEqual({ allowed: true, currentIterations: 0, nextIteration: 1, limit: 3 })

            const r2 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "openagentsinc/demorepo",
              prNumber: 42
            })
            expect(r2).toEqual({ allowed: true, currentIterations: 1, nextIteration: 2, limit: 3 })

            const r3 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "  OPENAGENTSINC/DEMOREPO  ",
              prNumber: 42
            })
            expect(r3).toEqual({ allowed: true, currentIterations: 2, nextIteration: 3, limit: 3 })

            // Round 4 trips breaker
            const r4 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "OpenAgentsInc/DemoRepo",
              prNumber: 42
            })
            expect(r4).toEqual({ allowed: false, currentIterations: 3, nextIteration: 3, limit: 3 })
            expect(yield* store.getPrFixIteration("openagentsinc/demorepo", 42)).toBe(3)

            // Reset deletes row and restores count to 0
            yield* store.resetPrFixIteration("OPENAGENTSINC/DEMOREPO", 42)
            expect(yield* store.getPrFixIteration("OpenAgentsInc/DemoRepo", 42)).toBe(0)
            const afterReset = yield* store.tryIncrementPrFixIteration({
              repoSlug: "OpenAgentsInc/DemoRepo",
              prNumber: 42
            })
            expect(afterReset).toEqual({
              allowed: true,
              currentIterations: 0,
              nextIteration: 1,
              limit: 3
            })

            // Custom limit = 2
            const c1 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "org/custom2",
              prNumber: 7,
              maxIterations: 2
            })
            const c2 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "org/custom2",
              prNumber: 7,
              maxIterations: 2
            })
            const c3 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "org/custom2",
              prNumber: 7,
              maxIterations: 2
            })
            expect(c1.allowed).toBe(true)
            expect(c2.allowed).toBe(true)
            expect(c3).toEqual({ allowed: false, currentIterations: 2, nextIteration: 2, limit: 2 })

            // Custom limit = 0
            const z1 = yield* store.tryIncrementPrFixIteration({
              repoSlug: "org/zero",
              prNumber: 9,
              maxIterations: 0
            })
            expect(z1).toEqual({ allowed: false, currentIterations: 0, nextIteration: 0, limit: 0 })
          })
      )
    }
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "simulated Vercel cold-start persistence for direct processGitHubWebhookEvent",
    (test) => {
      test.effect(
        "preserves delivery dedupe, 3-round circuit breaker, and synchronize reset across brand-new service instances",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            let trackedPr = makeTrackedPr()
            let dispatchedTurns = 0
            const triageUpdates: Array<{ readonly triageState: string }> = []

            const makeDeps = (stateStore: GitHubWebhookStateStoreApi): GitHubWebhookDeps => ({
              findTrackedPullRequests: () =>
                Effect.succeed([{ pr: trackedPr, ownerAccountId: "acct_alice" }]),
              updatePullRequest: (_acct, _proj, _prId, patch) =>
                Effect.sync(() => {
                  trackedPr = {
                    ...trackedPr,
                    ...(patch.status !== undefined ? { status: patch.status } : {}),
                    ...(patch.title !== undefined ? { title: patch.title } : {}),
                    ...(patch.ciPassed !== undefined ? { ciPassed: patch.ciPassed } : {}),
                    ...(patch.ciInProgress !== undefined
                      ? { ciInProgress: patch.ciInProgress }
                      : {}),
                    ...(patch.ciFailed !== undefined ? { ciFailed: patch.ciFailed } : {}),
                    ...(patch.additions !== undefined ? { additions: patch.additions } : {}),
                    ...(patch.deletions !== undefined ? { deletions: patch.deletions } : {})
                  }
                  return trackedPr
                }),
              dispatchThreadTurn: () =>
                Effect.sync(() => {
                  dispatchedTurns += 1
                }),
              tryAutoMergePr: () => Effect.succeed({ merged: false }),
              updateThreadState: ({ triageState }) =>
                Effect.sync(() => {
                  triageUpdates.push({ triageState })
                }),
              stateStore
            })

            const failEvent = parseGitHubWebhookPayload(
              "check_run",
              makeFailingCheckRunPayload(trackedPr.repoSlug, trackedPr.prNumber)
            )
            const syncEvent = parseGitHubWebhookPayload(
              "pull_request",
              makeSynchronizePrPayload(trackedPr.repoSlug, trackedPr.prNumber)
            )

            // Instance A: dispatch 3 failing check_run webhooks (dlv_1..3)
            const storeA = GitHubWebhookStateStore.makeConvex({ client })
            for (const dlv of ["dlv_1", "dlv_2", "dlv_3"]) {
              const res = yield* processGitHubWebhookEvent(makeDeps(storeA), failEvent, {
                deliveryId: dlv
              })
              expect(res.duplicate).toBe(false)
              expect(res.actions.some((a) => a.kind === "turn_dispatched")).toBe(true)
            }
            expect(dispatchedTurns).toBe(3)

            // Instance B (cold start — zero shared RAM):
            // 1) Replay dlv_1 -> duplicate, 0 new turns
            const storeB = GitHubWebhookStateStore.makeConvex({ client })
            const replay = yield* processGitHubWebhookEvent(makeDeps(storeB), failEvent, {
              deliveryId: "dlv_1"
            })
            expect(replay.duplicate).toBe(true)
            expect(replay.actions).toEqual([{ kind: "duplicate_delivery", deliveryId: "dlv_1" }])
            expect(dispatchedTurns).toBe(3)

            // 2) dlv_4 -> trips 3-round circuit breaker across cold start!
            const tripped = yield* processGitHubWebhookEvent(makeDeps(storeB), failEvent, {
              deliveryId: "dlv_4"
            })
            expect(tripped.duplicate).toBe(false)
            expect(dispatchedTurns).toBe(3)
            const esc = tripped.actions.find((a) => a.kind === "circuit_breaker_escalated")
            expect(esc).toBeDefined()
            if (esc && esc.kind === "circuit_breaker_escalated") {
              expect(esc.attempts).toBe(3)
              expect(esc.limit).toBe(3)
              expect(esc.triageState).toBe("waiting_on_user")
            }
            expect(triageUpdates).toEqual([{ triageState: "waiting_on_user" }])

            // 3) dlv_5 (pull_request synchronize) -> resets persisted PR fix counter
            const synced = yield* processGitHubWebhookEvent(makeDeps(storeB), syncEvent, {
              deliveryId: "dlv_5"
            })
            expect(synced.duplicate).toBe(false)

            // Instance C (second cold start): dlv_6 dispatches fix turn #1 again!
            const storeC = GitHubWebhookStateStore.makeConvex({ client })
            const postReset = yield* processGitHubWebhookEvent(makeDeps(storeC), failEvent, {
              deliveryId: "dlv_6"
            })
            expect(postReset.duplicate).toBe(false)
            expect(postReset.actions.some((a) => a.kind === "turn_dispatched")).toBe(true)
            expect(dispatchedTurns).toBe(4)
          })
      )
    }
  )

  it.live(
    "end-to-end HTTP POST /api/webhooks/github survives fresh ApiRoutes handler cold start and returns HTTP 503 when Convex state store is unavailable",
    () =>
      Effect.gen(function*() {
            const c = yield* TestConfect
            const client = makeConvexClientFromTestConfect(c)
            const prevWhSecret = process.env["OA_GITHUB_WEBHOOK_SECRET"]
            const whSecret = "test-convex-webhook-hmac-secret"
            process.env["OA_GITHUB_WEBHOOK_SECRET"] = whSecret

            // Shared backing stores for projects/PRs/events across simulated cold-start HTTP handlers
            const teamStore = TeamProjectStore.makeMemory()
            const workspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
            const eventStore = yield* SessionEventStore.pipe(
              Effect.provide(SessionEventStore.layerMemory)
            )

            const proj = yield* teamStore.upsertProject("acct_dev", {
              name: "Webhook Cold Start Project"
            })
            const conv = yield* eventStore.createConversation("acct_dev", {
              title: "Fix CI thread"
            })
            yield* workspaceStore.upsertPullRequest("acct_dev", proj.id, {
              conversationId: conv.id,
              repoSlug: "OpenAgentsInc/HttpColdStart",
              prNumber: 77,
              title: "HTTP cold-start breaker test",
              branchName: "oa/issue-23",
              autoFixCi: true
            })

            const makeHandler = (webhookStateStore: GitHubWebhookStateStoreApi) => {
              const testLayer = Layer.mergeAll(ApiRoutes, HttpServer.layerServices).pipe(
                Layer.provide(
                  Layer.mergeAll(
                    SessionHub.layer.pipe(
                      Layer.provideMerge(
                        Layer.mergeAll(
                          Layer.succeed(
                            Auth,
                            Auth.make({
                              mode: "dev",
                              sessionSecret: "webhook-http-test-session-secret",
                              apiTokens: new Map(),
                              defaultDevAccount: "acct_dev"
                            })
                          ),
                          Layer.succeed(SessionEventStore, eventStore),
                          Layer.succeed(TeamProjectStore, teamStore),
                          Layer.succeed(ProjectWorkspaceStore, workspaceStore),
                          Layer.succeed(GitHubWebhookStateStore, webhookStateStore),
                          WorkerBackend.layerUnattached(),
                          WorkspaceService.layerFromEnv
                        )
                      )
                    )
                  )
                )
              )
              return HttpRouter.toWebHandler(testLayer)
            }

            const sendWebhook = async (
              handler: (req: Request) => Promise<Response>,
              eventName: string,
              deliveryId: string,
              payload: unknown
            ) => {
              const rawBody = JSON.stringify(payload)
              const res = await handler(
                new Request("http://localhost/api/webhooks/github", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    "x-github-event": eventName,
                    "x-github-delivery": deliveryId,
                    "x-hub-signature-256": computeGitHubWebhookSignature(rawBody, whSecret)
                  },
                  body: rawBody
                })
              )
              return { status: res.status, data: (await res.json()) as Record<string, any> }
            }

            const h1 = makeHandler(GitHubWebhookStateStore.makeConvex({ client }))
            const h2 = makeHandler(GitHubWebhookStateStore.makeConvex({ client }))
            const failingClient: ConvexAdminClientApi = {
              url: "http://offline.local",
              query: () => Effect.fail(new ConvexAdminError("Convex unreachable", 502)),
              mutation: () => Effect.fail(new ConvexAdminError("Convex unreachable", 502)),
              action: () => Effect.fail(new ConvexAdminError("Convex unreachable", 502)),
              watchDesktopExec: () => Effect.succeed(null)
            }
            const hOffline = makeHandler(
              GitHubWebhookStateStore.makeConvex({ client: failingClient })
            )

            try {
              const failPayload = makeFailingCheckRunPayload("OpenAgentsInc/HttpColdStart", 77)
              const syncPayload = makeSynchronizePrPayload("OpenAgentsInc/HttpColdStart", 77)

              // Handler 1 handles deliveries 1..3
              for (const dlv of ["http_dlv_1", "http_dlv_2", "http_dlv_3"]) {
                const res = yield* Effect.promise(() =>
                  sendWebhook(h1.handler, "check_run", dlv, failPayload)
                )
                expect(res.status).toBe(200)
                expect(res.data.duplicate).toBe(false)
                expect(res.data.actions.some((a: any) => a.kind === "turn_dispatched")).toBe(true)
              }

              // Handler 2 (fresh ApiRoutes instance — simulated cold start):
              // Replayed http_dlv_1 is deduplicated!
              const dupRes = yield* Effect.promise(() =>
                sendWebhook(h2.handler, "check_run", "http_dlv_1", failPayload)
              )
              expect(dupRes.status).toBe(200)
              expect(dupRes.data.duplicate).toBe(true)

              // Delivery 4 trips the 3-round circuit breaker across cold start!
              const tripRes = yield* Effect.promise(() =>
                sendWebhook(h2.handler, "check_run", "http_dlv_4", failPayload)
              )
              expect(tripRes.status).toBe(200)
              expect(
                tripRes.data.actions.some((a: any) => a.kind === "circuit_breaker_escalated")
              ).toBe(true)

              // Delivery 5 (synchronize) resets counter; delivery 6 dispatches again
              const syncRes = yield* Effect.promise(() =>
                sendWebhook(h2.handler, "pull_request", "http_dlv_5", syncPayload)
              )
              expect(syncRes.status).toBe(200)

              const resumeRes = yield* Effect.promise(() =>
                sendWebhook(h2.handler, "check_run", "http_dlv_6", failPayload)
              )
              expect(resumeRes.status).toBe(200)
              expect(resumeRes.data.actions.some((a: any) => a.kind === "turn_dispatched")).toBe(
                true
              )

              // Fail-closed outage: Convex outage returns HTTP 503 (never silently falls back to RAM)
              const offlineRes = yield* Effect.promise(() =>
                sendWebhook(hOffline.handler, "check_run", "http_dlv_offline", failPayload)
              )
              expect(offlineRes.status).toBe(503)

              // Direct processGitHubWebhookEvent also fails closed with GitHubWebhookStateError(503)
              const directOutage = yield* processGitHubWebhookEvent(
                {
                  findTrackedPullRequests: () => Effect.succeed([]),
                  updatePullRequest: () => Effect.succeed(null),
                  dispatchThreadTurn: () => Effect.void,
                  tryAutoMergePr: () => Effect.succeed({ merged: false }),
                  stateStore: GitHubWebhookStateStore.makeConvex({ client: failingClient })
                },
                parseGitHubWebhookPayload("check_run", failPayload),
                { deliveryId: "direct_offline_1" }
              ).pipe(Effect.result)
              expect(Result.isFailure(directOutage)).toBe(true)
              if (Result.isFailure(directOutage)) {
                expect(directOutage.failure).toBeInstanceOf(GitHubWebhookStateError)
                expect(directOutage.failure.status).toBe(503)
              }

              // Non-critical reset failure on synchronize is logged and ignored (does NOT fail with 503)
              const partialFailStore: GitHubWebhookStateStoreApi = {
                ...GitHubWebhookStateStore.makeMemory(),
                resetPrFixIteration: () =>
                  Effect.fail(new GitHubWebhookStateError("Transient reset error", 503))
              }
              const resetSoft = yield* processGitHubWebhookEvent(
                {
                  findTrackedPullRequests: () =>
                    Effect.succeed([{ pr: makeTrackedPr(), ownerAccountId: "acct_alice" }]),
                  updatePullRequest: () => Effect.succeed(makeTrackedPr()),
                  dispatchThreadTurn: () => Effect.void,
                  tryAutoMergePr: () => Effect.succeed({ merged: false }),
                  stateStore: partialFailStore
                },
                parseGitHubWebhookPayload("pull_request", syncPayload),
                { deliveryId: "soft_reset_dlv" }
              )
              expect(resetSoft.ok).toBe(true)
            } finally {
              if (prevWhSecret === undefined) delete process.env["OA_GITHUB_WEBHOOK_SECRET"]
              else process.env["OA_GITHUB_WEBHOOK_SECRET"] = prevWhSecret
              yield* Effect.promise(() =>
                Promise.all([h1.dispose(), h2.dispose(), hOffline.dispose()])
              )
            }
          }).pipe(Effect.provide(makeConfectTestLayer()))
  )

  it.effect("GitHubWebhookStateStore.layerFromEnv auto-selects Convex vs memory", () =>
    Effect.gen(function*() {
      const keys = [
        "CONVEX_URL",
        "OA_CONVEX_URL",
        "CONVEX_DEPLOY_KEY",
        "OA_CONVEX_DEPLOY_KEY"
      ] as const
      const saved: Record<string, string | undefined> = {}
      for (const k of keys) saved[k] = process.env[k]

      try {
        for (const k of keys) delete process.env[k]
        const mem = yield* GitHubWebhookStateStore.pipe(
          Effect.provide(GitHubWebhookStateStore.layerFromEnv)
        )
        expect(mem.mode).toBe("memory")

        process.env["CONVEX_URL"] = "https://example.convex.cloud"
        process.env["CONVEX_DEPLOY_KEY"] = "dev:test-deploy-key"
        const convex = yield* GitHubWebhookStateStore.pipe(
          Effect.provide(GitHubWebhookStateStore.layerFromEnv)
        )
        expect(convex.mode).toBe("convex")
      } finally {
        for (const k of keys) {
          if (saved[k] === undefined) delete process.env[k]
          else process.env[k] = saved[k]
        }
      }
    })
  )

  it("registers daily TTL pruning crons for both webhook state and mcp credentials in confect/crons.ts", () => {
    expect(crons.cronJobs["cleanup expired webhook state"]).toBeDefined()
    expect(crons.convexCronJobs.crons["cleanup expired webhook state"]).toEqual(
      expect.objectContaining({
        name: "maintenance:cleanupExpiredWebhookState",
        schedule: { type: "cron", cron: "0 4 * * *" }
      })
    )

    expect(crons.cronJobs["cleanup expired mcp credentials"]).toBeDefined()
    expect(crons.convexCronJobs.crons["cleanup expired mcp credentials"]).toEqual(
      expect.objectContaining({
        name: "maintenance:cleanupExpiredMcpCredentials",
        schedule: { type: "cron", cron: "15 4 * * *" }
      })
    )
  })

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "bounded batch daily TTL pruning for webhookDeliveries & prFixIterations",
    (test) => {
      test.effect(
        "prunes expired deliveries and >30d stale PR fix iterations across self-chaining batches while keeping fresh rows",
        () =>
          Effect.gen(function*() {
            vi.useFakeTimers()
            try {
              const oct1 = Date.UTC(2026, 9, 1, 0, 0, 0)
              vi.setSystemTime(oct1)

              const c = yield* TestConfect

              // Seed 4 deliveries (7-day TTL) and 3 PR fix iteration records on Oct 1
              for (const i of [1, 2, 3, 4]) {
                yield* c.mutation(refs.internal.webhookState.claimDeliveryInternal, {
                  deliveryId: `dlv_old_${i}`,
                  eventName: "check_run"
                })
              }
              for (const prNum of [101, 102, 103]) {
                yield* c.mutation(refs.internal.webhookState.tryIncrementPrFixIterationInternal, {
                  repoSlug: "org/stale-repo",
                  prNumber: prNum
                })
              }

              // Advance 35 days (past 7d delivery TTL and 30d PR fix retention) and seed 1 fresh each
              vi.advanceTimersByTime(35 * 24 * 60 * 60 * 1000)
              yield* c.mutation(refs.internal.webhookState.claimDeliveryInternal, {
                deliveryId: "dlv_fresh_1",
                eventName: "check_run"
              })
              yield* c.mutation(refs.internal.webhookState.tryIncrementPrFixIterationInternal, {
                repoSlug: "org/fresh-repo",
                prNumber: 201
              })

              // Run first bounded batch (batchSize = 3 -> deletes 3 of 4 expired deliveries, schedules continuation)
              const firstBatch = yield* c.mutation(
                refs.internal.maintenance.cleanupExpiredWebhookState,
                { batchSize: 3 }
              )
              expect(firstBatch).toEqual({
                deletedCount: 3,
                deletedDeliveries: 3,
                deletedIterations: 0,
                hasMore: true
              })

              // Drain all self-chaining batches
              yield* c.finishAllScheduledFunctions(() => vi.runAllTimers())

              // Verify ONLY the 1 fresh delivery and 1 fresh PR iteration remain!
              const remainingJson = yield* c.run(
                Effect.gen(function*() {
                  const reader = yield* DatabaseReader
                  const deliveries = yield* reader
                    .table("webhookDeliveries")
                    .index("by_creation_time")
                    .collect()
                    .pipe(Effect.orDie)
                  const iterations = yield* reader
                    .table("prFixIterations")
                    .index("by_creation_time")
                    .collect()
                    .pipe(Effect.orDie)
                  return JSON.stringify({ deliveries, iterations })
                }),
                Schema.String
              )
              const remaining = JSON.parse(remainingJson) as {
                readonly deliveries: ReadonlyArray<{ readonly deliveryId: string }>
                readonly iterations: ReadonlyArray<{
                  readonly repoSlug: string
                  readonly prNumber: number
                }>
              }

              expect(remaining.deliveries.map((d) => d.deliveryId)).toEqual(["dlv_fresh_1"])
              expect(remaining.iterations.map((r) => `${r.repoSlug}#${r.prNumber}`)).toEqual([
                "org/fresh-repo#201"
              ])
            } finally {
              vi.useRealTimers()
            }
          })
      )
    }
  )

  it.effect(
    "regression: real HTTP ConvexAdminClient wire serialization never emits JSON null for NaN/Infinity ttlMs, maxIterations, or prNumber",
    () =>
      Effect.gen(function*() {
        const sentPayloads: Array<{
          readonly path: string
          readonly args: Record<string, unknown>
        }> = []

        const strictHttpClient = ConvexAdminClient.make({
          convexUrl: "http://convex-webhook-wire.local",
          deployKey: "dev:wire-key",
          fetchImpl: (async (_input, init) => {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as {
              readonly path: string
              readonly args: Record<string, unknown>
            }
            sentPayloads.push(parsed)
            // Enforce real Convex float64 argument validation: reject any JSON null value!
            for (const [k, v] of Object.entries(parsed.args)) {
              if (v === null) {
                return new Response(
                  JSON.stringify({
                    status: "error",
                    errorMessage: `ArgumentValidationError: ${k} was null`
                  }),
                  { status: 500, headers: { "content-type": "application/json" } }
                )
              }
            }
            const value =
              parsed.path === "webhookState:claimDeliveryInternal"
                ? {
                    claimed: true,
                    duplicate: false,
                    deliveryId: String(parsed.args["deliveryId"] ?? ""),
                    receivedMs: 1_700_000_000_000,
                    expiresAtMs: 1_700_604_800_000
                  }
                : parsed.path === "webhookState:tryIncrementPrFixIterationInternal"
                  ? { allowed: true, currentIterations: 0, nextIteration: 1, limit: 3 }
                  : parsed.path === "webhookState:getPrFixIterationInternal"
                    ? { iterations: 1, updatedMs: 1_700_000_000_000 }
                    : { reset: true }
            return new Response(JSON.stringify({ status: "success", value }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }) as typeof fetch
        })

        const store = GitHubWebhookStateStore.makeConvex({
          client: strictHttpClient,
          deliveryTtlMs: Number.NaN
        })

        yield* store.claimDelivery("dlv_wire_nan", { ttlMs: Number.NaN })
        yield* store.claimDelivery("dlv_wire_inf", { ttlMs: Number.POSITIVE_INFINITY })
        yield* store.claimDelivery("dlv_wire_zero", { ttlMs: 0 })
        yield* store.claimDelivery("dlv_wire_neg", { ttlMs: -5_000 })
        yield* store.claimDelivery("dlv_wire_huge", { ttlMs: 1e18 })
        yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/wire",
          prNumber: Number.NaN,
          maxIterations: Number.NaN
        })
        yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/wire",
          prNumber: 42.9,
          maxIterations: Number.POSITIVE_INFINITY
        })
        yield* store.tryIncrementPrFixIteration({
          repoSlug: "org/wire",
          prNumber: Number.POSITIVE_INFINITY,
          maxIterations: -5
        })
        yield* store.getPrFixIteration("org/wire", 42.9)
        yield* store.resetPrFixIteration("org/wire", Number.NaN)

        expect(sentPayloads.length).toBe(10)
        // NaN, Infinity, 0, -5000 ttlMs omitted from wire args (so Convex applies 7d default)
        for (const idx of [0, 1, 2, 3]) {
          expect("ttlMs" in sentPayloads[idx]!.args).toBe(false)
        }
        // 1e18 clamped to 90 days
        expect(sentPayloads[4]!.args["ttlMs"]).toBe(MAX_WEBHOOK_DELIVERY_TTL_MS)
        // NaN/Infinity/negative maxIterations omitted; prNumber normalized to finite integer
        expect(sentPayloads[5]!.args["prNumber"]).toBe(0)
        expect("maxIterations" in sentPayloads[5]!.args).toBe(false)
        expect(sentPayloads[6]!.args["prNumber"]).toBe(42)
        expect("maxIterations" in sentPayloads[6]!.args).toBe(false)
        expect(sentPayloads[7]!.args["prNumber"]).toBe(0)
        expect("maxIterations" in sentPayloads[7]!.args).toBe(false)
        expect(sentPayloads[8]!.args["prNumber"]).toBe(42)
        expect(sentPayloads[9]!.args["prNumber"]).toBe(0)
      })
  )

  it.live(
    "regression: upstream Convex 401/404 errors fail closed with HTTP 503 and log via Effect.logError",
    () =>
      Effect.gen(function*() {
        // 1. Direct store mapping normalizes ALL Convex 4xx/5xx errors to status 503
        for (const upstreamStatus of [401, 403, 404, 429, 500, 502]) {
          const errClient: ConvexAdminClientApi = {
            url: "http://convex-err.local",
            query: () => Effect.fail(new ConvexAdminError("upstream auth/routing failure", upstreamStatus)),
            mutation: () => Effect.fail(new ConvexAdminError("upstream auth/routing failure", upstreamStatus)),
            action: () => Effect.fail(new ConvexAdminError("upstream auth/routing failure", upstreamStatus)),
            watchDesktopExec: () => Effect.succeed(null)
          }
          const store = GitHubWebhookStateStore.makeConvex({ client: errClient })
          const res = yield* store.claimDelivery("dlv_err_1").pipe(Effect.result)
          expect(Result.isFailure(res)).toBe(true)
          if (Result.isFailure(res)) {
            expect(res.failure).toBeInstanceOf(GitHubWebhookStateError)
            expect(res.failure.status).toBe(503)
            expect(res.failure.message).toContain(`(${upstreamStatus})`)
          }
        }

        // 2. End-to-end HTTP POST /api/webhooks/github returns 503 (never 401) and invokes Effect.logError
        const prevWhSecret = process.env["OA_GITHUB_WEBHOOK_SECRET"]
        const whSecret = "test-401-fail-closed-webhook-secret"
        process.env["OA_GITHUB_WEBHOOK_SECRET"] = whSecret

        const capturedErrorLogs: Array<string> = []
        const captureLogger = Logger.make(({ logLevel, message }) => {
          if (String(logLevel) === "Error" || String(logLevel) === "Fatal") {
            capturedErrorLogs.push(String(message))
          }
        })

        const teamStore = TeamProjectStore.makeMemory()
        const workspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
        const eventStore = yield* SessionEventStore.pipe(
          Effect.provide(SessionEventStore.layerMemory)
        )
        const authFailClient: ConvexAdminClientApi = {
          url: "http://convex-401.local",
          query: () => Effect.fail(new ConvexAdminError("Unauthorized deploy key", 401)),
          mutation: () => Effect.fail(new ConvexAdminError("Unauthorized deploy key", 401)),
          action: () => Effect.fail(new ConvexAdminError("Unauthorized deploy key", 401)),
          watchDesktopExec: () => Effect.succeed(null)
        }
        const routeLayer = Layer.mergeAll(
          ApiRoutes,
          HttpServer.layerServices,
          Logger.layer([captureLogger])
        ).pipe(
          Layer.provide(
            SessionHub.layer.pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  Layer.succeed(
                    Auth,
                    Auth.make({
                      mode: "dev",
                      sessionSecret: "webhook-401-session-secret",
                      apiTokens: new Map(),
                      defaultDevAccount: "acct_dev"
                    })
                  ),
                  Layer.succeed(SessionEventStore, eventStore),
                  Layer.succeed(TeamProjectStore, teamStore),
                  Layer.succeed(ProjectWorkspaceStore, workspaceStore),
                  Layer.succeed(
                    GitHubWebhookStateStore,
                    GitHubWebhookStateStore.makeConvex({ client: authFailClient })
                  ),
                  WorkerBackend.layerUnattached(),
                  WorkspaceService.layerFromEnv
                )
              )
            )
          )
        )
        const { handler, dispose } = HttpRouter.toWebHandler(routeLayer)
        try {
          const rawBody = JSON.stringify(makeFailingCheckRunPayload("OpenAgentsInc/DemoRepo", 42))
          const res = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/webhooks/github", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-github-event": "check_run",
                  "x-github-delivery": "dlv_convex_401",
                  "x-hub-signature-256": computeGitHubWebhookSignature(rawBody, whSecret)
                },
                body: rawBody
              })
            )
          )
          expect(res.status).toBe(503)
          expect(
            capturedErrorLogs.some((m) => m.includes("api.github_webhook_state_error status=503"))
          ).toBe(true)
        } finally {
          if (prevWhSecret === undefined) delete process.env["OA_GITHUB_WEBHOOK_SECRET"]
          else process.env["OA_GITHUB_WEBHOOK_SECRET"] = prevWhSecret
          yield* Effect.promise(() => dispose())
        }
      })
  )

  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "regression: strict Memory vs Convex parity for fractional prNumber and ttlMs/maxIterations extremes",
    (test) => {
      test.effect(
        "produces identical results in Memory and Convex for prNumber=42.9, ttlMs=(0, -5000, 500, 1e18, NaN, Infinity), and maxIterations=(0, -5, NaN, Infinity)",
        () =>
          Effect.gen(function*() {
            vi.useFakeTimers()
            try {
              const startMs = Date.UTC(2026, 10, 15, 0, 0, 0)
              vi.setSystemTime(startMs)

              const c = yield* TestConfect
              const client = makeConvexClientFromTestConfect(c)
              const convexStore = GitHubWebhookStateStore.makeConvex({ client })
              const memStore = GitHubWebhookStateStore.makeMemory()

              // 1. Fractional prNumber (42.9 -> 42) parity
              const convInc = yield* convexStore.tryIncrementPrFixIteration({
                repoSlug: "Org/FracRepo",
                prNumber: 42.9
              })
              const memInc = yield* memStore.tryIncrementPrFixIteration({
                repoSlug: "Org/FracRepo",
                prNumber: 42.9
              })
              expect(convInc).toEqual(memInc)
              expect(yield* convexStore.getPrFixIteration("org/fracrepo", 42)).toBe(1)
              expect(yield* memStore.getPrFixIteration("org/fracrepo", 42)).toBe(1)

              // 2. Delivery TTL extremes parity
              const ttlCases: ReadonlyArray<readonly [string, number, number]> = [
                ["zero", 0, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
                ["neg", -5_000, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
                ["nan", Number.NaN, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
                ["inf", Number.POSITIVE_INFINITY, DEFAULT_WEBHOOK_DELIVERY_TTL_MS],
                ["small", 500, MIN_WEBHOOK_DELIVERY_TTL_MS],
                ["huge", 1e18, MAX_WEBHOOK_DELIVERY_TTL_MS]
              ]
              for (const [label, inputTtl, expectedTtl] of ttlCases) {
                const cRes = yield* convexStore.claimDelivery(`dlv_par_${label}`, {
                  ttlMs: inputTtl
                })
                const mRes = yield* memStore.claimDelivery(`dlv_par_${label}`, {
                  ttlMs: inputTtl
                })
                expect(cRes.expiresAtMs - cRes.receivedMs, `Convex ttl case ${label}`).toBe(
                  expectedTtl
                )
                expect(mRes.expiresAtMs - mRes.receivedMs, `Memory ttl case ${label}`).toBe(
                  expectedTtl
                )
              }

              // Also verify direct Convex mutation with ttlMs: 0 / -5000 falls back to 7 days
              const directZero = yield* c.mutation(refs.internal.webhookState.claimDeliveryInternal, {
                deliveryId: "dlv_direct_zero",
                ttlMs: 0
              })
              expect(directZero.expiresAtMs - directZero.receivedMs).toBe(
                DEFAULT_WEBHOOK_DELIVERY_TTL_MS
              )

              // 3. maxIterations extremes parity
              for (const [label, maxIter, expectedAllowed, expectedLimit] of [
                ["zero", 0, false, 0],
                ["neg", -5, true, 3],
                ["nan", Number.NaN, true, 3],
                ["inf", Number.POSITIVE_INFINITY, true, 3]
              ] as const) {
                const cRes = yield* convexStore.tryIncrementPrFixIteration({
                  repoSlug: `org/max_${label}`,
                  prNumber: 1,
                  maxIterations: maxIter
                })
                const mRes = yield* memStore.tryIncrementPrFixIteration({
                  repoSlug: `org/max_${label}`,
                  prNumber: 1,
                  maxIterations: maxIter
                })
                expect(cRes).toEqual(mRes)
                expect(cRes.allowed).toBe(expectedAllowed)
                expect(cRes.limit).toBe(expectedLimit)
              }
            } finally {
              vi.useRealTimers()
            }
          })
      )
    }
  )
})
