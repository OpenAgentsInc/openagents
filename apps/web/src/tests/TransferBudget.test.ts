import { gzipSync } from "node:zlib"
import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import { Id } from "../../confect/_generated/id"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { Storage } from "../../confect/_generated/services"
import { PayloadTooLargeError } from "../../confect/events.spec"
import {
  EVENTS_DEFAULT_PAGE_LIMIT,
  EVENTS_MAX_PAGE_LIMIT,
  INLINE_PAYLOAD_CAP_BYTES,
  PROJECT_OVERVIEW_MAX_ACTIVITY,
  PROJECT_OVERVIEW_MAX_CONNECTORS,
  PROJECT_OVERVIEW_MAX_LIBRARY_ITEMS,
  PROJECT_OVERVIEW_MAX_PULL_REQUESTS,
  PROJECT_OVERVIEW_MAX_ROUTINES,
  PROJECT_OVERVIEW_MAX_THREADS,
  SIDEBAR_DEFAULT_LIMIT,
  SIDEBAR_MAX_LIMIT
} from "../../confect/shared/schemas"
import { foldConvexSnapshotToSessionSnapshot } from "../client/queries/SessionStream.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  assertNoForbiddenPayloadKeys,
  assertWithinTransferBudget,
  evaluateTransferBudget,
  findForbiddenPayloadKeys,
  formatTransferBudgetJson,
  formatTransferBudgetMarkdown,
  makeBudgetCheck,
  measureJsonPayload,
  TRANSFER_BUDGETS,
  TransferBudgetReportSchema,
  utf8StringByteLength,
  type TransferBudgetCheck
} from "@openagentsinc/shared/transfer-budget.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectTestLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, modules)

const aliceIdentity = {
  subject: "acct_alice_budget_01",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_budget_1",
  trust: "L2",
  orgId: "org_openagents"
}

const gzipBytesOf = (value: unknown): number =>
  gzipSync(Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8")).byteLength

const makeMemoryApiHarness = async (accountId = "acct_local_dev") => {
  const store = await Effect.runPromise(
    Effect.gen(function*() {
      return yield* SessionEventStore
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(accountId),
    Layer.succeed(SessionEventStore, store),
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
  )
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )
  const webHandler = HttpRouter.toWebHandler(ApiRoutes.pipe(Layer.provide(serverLayer)))
  return { store, webHandler }
}

const readSseFrames = async (
  response: Response,
  opts: {
    readonly expectedFrames?: number | undefined
    readonly until?: ((frame: { readonly rawFrame: string; readonly event: string; readonly id: number; readonly data: unknown }) => boolean) | undefined
    readonly timeoutMs?: number | undefined
  }
): Promise<Array<{ readonly rawFrame: string; readonly event: string; readonly id: number; readonly data: unknown }>> => {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const frames: Array<{ readonly rawFrame: string; readonly event: string; readonly id: number; readonly data: unknown }> = []
  let buf = ""
  let doneReached = false

  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () =>
        reject(
          new Error(
            `Timed out reading SSE frames (got ${frames.length}, expected=${opts.expectedFrames ?? "until"})`
          )
        ),
      opts.timeoutMs ?? 5_000
    )
  )

  const pump = (async () => {
    while (!doneReached) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n")
      let idx = buf.indexOf("\n\n")
      while (idx !== -1) {
        const rawBlock = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (!rawBlock.startsWith(":")) {
          const lines = rawBlock.split("\n")
          const eventLine = lines.find((l) => l.startsWith("event:"))
          const idLine = lines.find((l) => l.startsWith("id:"))
          const dataLine = lines.find((l) => l.startsWith("data:"))
          if (dataLine) {
            const event = eventLine ? eventLine.slice(6).trim() : "message"
            const id = idLine ? Number(idLine.slice(3).trim()) : 0
            const rawJson = dataLine.startsWith("data: ") ? dataLine.slice(6) : dataLine.slice(5)
            const frame = {
              rawFrame: `${rawBlock}\n\n`,
              event,
              id,
              data: JSON.parse(rawJson)
            }
            frames.push(frame)
            if (
              (opts.expectedFrames !== undefined && frames.length >= opts.expectedFrames) ||
              (opts.until !== undefined && opts.until(frame))
            ) {
              doneReached = true
              break
            }
          }
        }
        idx = buf.indexOf("\n\n")
      }
    }
  })()

  try {
    await Promise.race([pump, timeout])
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return frames
}

describe("Wire-Budget Gates (TransferBudget) (#39)", () => {
  it.layer(makeConfectTestLayer(), { buildPerTest: true })(
    "enforces strict byte & row budgets across Convex sidebar shell, Projects v2 overview, and conversation hydration",
    (test) => {
      test.effect(
        "bounds Convex sidebar shell snapshots (conversations.list), excludes archived/deleting threads, and prevents raw event/diff leakage",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)

            // Seed 65 active threads + 90 archived threads + 5 deleting threads
            // Attach real turnEvents with diffs/tool output to active threads to prove
            // sidebar docs never inline transcript payloads.
            for (let i = 0; i < 65; i += 1) {
              const extId = `conv_active_${String(i).padStart(3, "0")}`
              yield* alice.mutation(refs.public.conversations.ensure, {
                externalId: extId,
                title: `Active thread ${i + 1}`,
                workspace: "/workspace/openagents.com",
                sourceDevice: "web"
              })
              if (i < 5) {
                yield* alice.mutation(refs.public.events.appendEvent, {
                  conversationId: extId,
                  turnId: `trn_active_${i}`,
                  kind: "tool_result",
                  toolName: "Bash",
                  toolArgs: "git diff HEAD",
                  text: "Command output ".repeat(500),
                  diff: "+added line\n-removed line\n".repeat(400)
                })
              }
            }

            for (let i = 0; i < 90; i += 1) {
              const extId = `conv_archived_${String(i).padStart(3, "0")}`
              yield* alice.mutation(refs.public.conversations.ensure, {
                externalId: extId,
                title: `Archived thread ${i + 1}`,
                workspace: "/workspace/openagents.com"
              })
              yield* alice.mutation(refs.public.conversations.updateMeta, {
                externalId: extId,
                archived: true
              })
            }

            for (let i = 0; i < 5; i += 1) {
              const extId = `conv_deleting_${String(i).padStart(3, "0")}`
              yield* alice.mutation(refs.public.conversations.ensure, {
                externalId: extId,
                title: `Deleting thread ${i + 1}`
              })
              yield* alice.mutation(refs.public.conversations.deleteConversation, {
                externalId: extId
              })
            }

            const defaultSidebar = yield* alice.query(refs.public.conversations.list, {})
            const explicitActive = yield* alice.query(refs.public.conversations.list, {
              archived: false,
              limit: 999_999
            })
            const lazyArchived = yield* alice.query(refs.public.conversations.list, {
              archived: true,
              limit: 50
            })

            expect(defaultSidebar).toHaveLength(65)
            expect(explicitActive).toHaveLength(65)
            expect(lazyArchived).toHaveLength(50)

            const archivedInDefault = defaultSidebar.filter((doc) => doc.archived === true).length
            const deletingInDefault = defaultSidebar.filter((doc) => doc.deleting === true).length
            expect(archivedInDefault).toBe(0)
            expect(deletingInDefault).toBe(0)

            assertNoForbiddenPayloadKeys(
              "conversations.list(default)",
              defaultSidebar,
              TRANSFER_BUDGETS.sidebarShell.forbiddenKeys
            )

            const measured = measureJsonPayload(defaultSidebar, {
              rows: defaultSidebar.length,
              gzipBytes: gzipBytesOf(defaultSidebar)
            })

            const checks: Array<TransferBudgetCheck> = [
              makeBudgetCheck({
                surface: "sidebar_shell",
                scenario: "conversations.list (65 active, 90 archived, 5 deleting)",
                metric: "rows",
                unit: "count",
                observed: defaultSidebar.length,
                ceiling: SIDEBAR_DEFAULT_LIMIT
              }),
              makeBudgetCheck({
                surface: "sidebar_shell",
                scenario: "conversations.list (65 active, 90 archived, 5 deleting)",
                metric: "archived rows leaked",
                unit: "count",
                observed: archivedInDefault,
                ceiling: 0
              }),
              makeBudgetCheck({
                surface: "sidebar_shell",
                scenario: "conversations.list (65 active, 90 archived, 5 deleting)",
                metric: "decoded JSON",
                unit: "bytes",
                observed: measured.decodedBytes,
                ceiling: TRANSFER_BUDGETS.sidebarShell.maxDecodedBytes
              }),
              makeBudgetCheck({
                surface: "sidebar_shell",
                scenario: "conversations.list (65 active, 90 archived, 5 deleting)",
                metric: "avg bytes per row",
                unit: "bytes",
                observed: measured.avgBytesPerRow ?? 0,
                ceiling: TRANSFER_BUDGETS.sidebarShell.maxAvgBytesPerRow
              }),
              makeBudgetCheck({
                surface: "sidebar_shell",
                scenario: "conversations.list (65 active, 90 archived, 5 deleting)",
                metric: "gzipped JSON",
                unit: "bytes",
                observed: measured.gzipBytes ?? 0,
                ceiling: null
              })
            ]

            const report = assertWithinTransferBudget(checks)
            expect(report.ok).toBe(true)
            expect(SIDEBAR_MAX_LIMIT).toBe(TRANSFER_BUDGETS.sidebarShell.hardPageMaxRows)
          })
      )

      test.effect(
        "bounds Projects v2 overview queries (projectWorkspace.getWorkspace), excludes archived threads, and enforces offloaded binary library items",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)

            const project = yield* alice.mutation(refs.public.projects.upsert, {
              name: "Heavy Workspace Budget Test",
              description: "Verifies strict row and byte caps on Projects v2 overview.",
              goal: "Keep overview snapshots compact even on active multi-repo projects."
            })

            // Seed 135 active threads + 30 archived threads (> PROJECT_OVERVIEW_MAX_THREADS=120)
            for (let i = 0; i < 135; i += 1) {
              yield* alice.mutation(refs.public.projectWorkspace.spawnThread, {
                projectId: project.projectId,
                externalId: `prj_thr_active_${String(i).padStart(3, "0")}`,
                title: `Worker thread ${i + 1}`,
                triageState: i % 3 === 0 ? "ready_for_review" : "working",
                triageSummary: `Completed step ${i + 1}`
              })
            }
            for (let i = 0; i < 30; i += 1) {
              const extId = `prj_thr_archived_${String(i).padStart(3, "0")}`
              yield* alice.mutation(refs.public.projectWorkspace.spawnThread, {
                projectId: project.projectId,
                externalId: extId,
                title: `Archived project thread ${i + 1}`
              })
              yield* alice.mutation(refs.public.conversations.updateMeta, {
                externalId: extId,
                archived: true
              })
            }

            // Seed 115 pull requests (> PROJECT_OVERVIEW_MAX_PULL_REQUESTS=100)
            for (let i = 0; i < 115; i += 1) {
              yield* alice.mutation(refs.public.projectWorkspace.upsertPullRequest, {
                projectId: project.projectId,
                prId: `pr_budget_${String(i).padStart(3, "0")}`,
                conversationId: `prj_thr_active_${String(i % 120).padStart(3, "0")}`,
                repoSlug: "OpenAgentsInc/openagents.com",
                prNumber: 1000 + i,
                title: `PR #${1000 + i}: Tighten wire budget`,
                url: `https://github.com/OpenAgentsInc/openagents.com/pull/${1000 + i}`,
                branchName: `oa/pr-${1000 + i}`,
                status: i % 4 === 0 ? "merged" : "open",
                additions: 40,
                deletions: 12
              })
            }

            // Seed 110 library items (> PROJECT_OVERVIEW_MAX_LIBRARY_ITEMS=100):
            // mix of concise markdown notes + offloaded binary uploads (`storageId`, empty inline `content`)
            for (let i = 0; i < 110; i += 1) {
              const isBinaryUpload = i % 2 === 0
              yield* alice.mutation(refs.public.projectWorkspace.upsertLibraryItem, {
                projectId: project.projectId,
                itemId: `lib_budget_${String(i).padStart(3, "0")}`,
                kind: isBinaryUpload ? "upload" : "artifact",
                title: isBinaryUpload ? `architecture-diagram-${i}.pdf` : `Spec summary ${i}`,
                mimeType: isBinaryUpload ? "application/pdf" : "text/markdown",
                content: isBinaryUpload ? "" : `# Summary ${i}\nConcise spec note.`,
                summary: isBinaryUpload ? `PDF upload (${256 + i} KiB)` : `Summary ${i}`,
                ...(isBinaryUpload
                  ? {
                      storageId: `blob_pdf_${i}`,
                      byteLength: (256 + i) * 1024,
                      fileName: `architecture-diagram-${i}.pdf`
                    }
                  : {})
              })
            }

            // Seed 70 routines (> PROJECT_OVERVIEW_MAX_ROUTINES=60)
            for (let i = 0; i < 70; i += 1) {
              yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
                projectId: project.projectId,
                routineId: `rtn_budget_${String(i).padStart(3, "0")}`,
                name: `Nightly check ${i + 1}`,
                scheduleLabel: "Every day at 09:00 UTC",
                cronExpression: "0 9 * * *",
                timezone: "UTC",
                prompt: "Run verification suite and report regressions."
              })
            }

            // Seed 70 connectors (> PROJECT_OVERVIEW_MAX_CONNECTORS=60)
            for (let i = 0; i < 70; i += 1) {
              yield* alice.mutation(refs.public.projectWorkspace.toggleConnector, {
                projectId: project.projectId,
                connectorSlug: `connector-budget-${String(i).padStart(3, "0")}`,
                name: `Connector ${i + 1}`,
                category: "Engineering",
                description: "Bounded test connector",
                enabled: i % 2 === 0
              })
            }

            const overview = yield* alice.query(refs.public.projectWorkspace.getWorkspace, {
              projectId: project.projectId
            })
            assert(overview !== null)

            // Verify every collection is strictly bounded at its configured cap
            expect(overview.threads.length).toBeLessThanOrEqual(PROJECT_OVERVIEW_MAX_THREADS)
            expect(overview.threads.length).toBe(PROJECT_OVERVIEW_MAX_THREADS)
            expect(overview.pullRequests.length).toBe(PROJECT_OVERVIEW_MAX_PULL_REQUESTS)
            expect(overview.libraryItems.length).toBe(PROJECT_OVERVIEW_MAX_LIBRARY_ITEMS)
            expect(overview.routines.length).toBe(PROJECT_OVERVIEW_MAX_ROUTINES)
            expect(overview.connectors.length).toBe(PROJECT_OVERVIEW_MAX_CONNECTORS)
            expect(overview.activity.length).toBeLessThanOrEqual(PROJECT_OVERVIEW_MAX_ACTIVITY)

            // Verify zero archived/deleting threads leaked into overview
            const archivedCount = overview.threads.filter((t) => t.archived === true).length
            expect(archivedCount).toBe(0)

            // Verify no raw diff/message/tool bodies leaked onto thread rows
            assertNoForbiddenPayloadKeys(
              "projectWorkspace.getWorkspace.threads",
              overview.threads,
              TRANSFER_BUDGETS.projectWorkspaceOverview.forbiddenThreadKeys
            )

            // Verify offloaded binary library uploads carry empty inline content
            const binaryInlineBytes = overview.libraryItems
              .filter((item) => item.storageId !== undefined)
              .reduce((sum, item) => sum + utf8StringByteLength(item.content), 0)
            expect(binaryInlineBytes).toBe(0)

            const measured = measureJsonPayload(overview, {
              gzipBytes: gzipBytesOf(overview)
            })

            const checks: Array<TransferBudgetCheck> = [
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "threads",
                unit: "count",
                observed: overview.threads.length,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxThreads
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "archived threads leaked",
                unit: "count",
                observed: archivedCount,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxArchivedThreads
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "pullRequests",
                unit: "count",
                observed: overview.pullRequests.length,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxPullRequests
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "libraryItems",
                unit: "count",
                observed: overview.libraryItems.length,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxLibraryItems
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "binary inline content",
                unit: "bytes",
                observed: binaryInlineBytes,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxBinaryInlineContentBytes
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "routines",
                unit: "count",
                observed: overview.routines.length,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxRoutines
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "connectors",
                unit: "count",
                observed: overview.connectors.length,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxConnectors
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "activity",
                unit: "count",
                observed: overview.activity.length,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxActivity
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "decoded JSON",
                unit: "bytes",
                observed: measured.decodedBytes,
                ceiling: TRANSFER_BUDGETS.projectWorkspaceOverview.maxDecodedBytes
              }),
              makeBudgetCheck({
                surface: "project_workspace_overview",
                scenario: "getWorkspace (heavy project stress)",
                metric: "gzipped JSON",
                unit: "bytes",
                observed: measured.gzipBytes ?? 0,
                ceiling: null
              })
            ]

            assertWithinTransferBudget(checks)
          })
      )

      test.effect(
        "bounds conversation initial hydration (events.listEvents + snapshots.getSessionSnapshot), rejects oversized inline tool/diff payloads, and lazily resolves offloaded blobs",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)
            const convId = "conv_hydration_budget_01"

            yield* alice.mutation(refs.public.conversations.ensure, {
              externalId: convId,
              title: "Long multi-turn hydration test",
              workspace: "/workspace/openagents.com"
            })

            // 1. Oversized raw tool/diff payload MUST be rejected inline (`PayloadTooLargeError`)
            const hugeRawDiff = "+export const line = 'x';\n".repeat(6_000) // ~156 KiB > 128 KiB cap
            expect(utf8StringByteLength(hugeRawDiff)).toBeGreaterThan(INLINE_PAYLOAD_CAP_BYTES)
            const inlineReject = yield* Effect.result(
              alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId: "trn_huge_1",
                kind: "tool_result",
                toolName: "Bash",
                toolArgs: "git diff HEAD",
                text: "diff output",
                diff: hugeRawDiff
              })
            )
            assert(Result.isFailure(inlineReject))
            expect(inlineReject.failure).toBeInstanceOf(PayloadTooLargeError)

            // Oversized stream delta MUST also be rejected inline
            const deltaReject = yield* Effect.result(
              alice.mutation(refs.public.events.appendStreamDelta, {
                conversationId: convId,
                turnId: "trn_huge_1",
                kind: "text_delta",
                text: "A".repeat(INLINE_PAYLOAD_CAP_BYTES + 128)
              })
            )
            assert(Result.isFailure(deltaReject))
            expect(deltaReject.failure).toBeInstanceOf(PayloadTooLargeError)

            // 2. Offload oversized raw tool/diff payload to Convex File Storage (`blobStorageId`)
            const uploadUrl = yield* alice.mutation(refs.public.events.generateUploadUrl)
            expect(uploadUrl.length).toBeGreaterThan(0)
            const blobBytes = Buffer.from(hugeRawDiff, "utf8")
            const storageId = yield* c.run(
              Effect.gen(function*() {
                const storage = yield* Storage
                return yield* storage.store(new Blob([blobBytes], { type: "text/plain" }))
              }),
              Id("_storage")
            )

            // 3. Seed 540 compact turn events across 90 turns, referencing offloaded blobs instead of inline megabytes
            for (let t = 0; t < 90; t += 1) {
              const turnId = `trn_hyd_${String(t).padStart(3, "0")}`
              yield* alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId,
                kind: "user_message",
                text: `Prompt turn ${t + 1}`
              })
              yield* alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId,
                kind: "thinking_delta",
                text: `Analyzing step ${t + 1}`
              })
              yield* alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId,
                kind: "tool_call",
                toolId: `tool_${t}`,
                toolName: "Bash",
                toolArgs: "pnpm check"
              })
              yield* alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId,
                kind: "tool_result",
                toolId: `tool_${t}`,
                toolName: "Bash",
                toolArgs: "pnpm check",
                text: "",
                diff: "",
                blobStorageId: storageId,
                blobByteLength: blobBytes.byteLength
              })
              yield* alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId,
                kind: "text_delta",
                text: `Done step ${t + 1}.`
              })
              yield* alice.mutation(refs.public.events.appendEvent, {
                conversationId: convId,
                turnId,
                kind: "completed",
                stopReason: "finished"
              })
            }

            // Default hydration page MUST cap at EVENTS_DEFAULT_PAGE_LIMIT (500)
            const defaultPage = yield* alice.query(refs.public.events.listEvents, {
              conversationId: convId
            })
            expect(defaultPage).toHaveLength(EVENTS_DEFAULT_PAGE_LIMIT)

            // Over-large limit request MUST clamp at EVENTS_MAX_PAGE_LIMIT (1000)
            const clampedPage = yield* alice.query(refs.public.events.listEvents, {
              conversationId: convId,
              limit: 99_999
            })
            expect(clampedPage).toHaveLength(540)
            expect(clampedPage.length).toBeLessThanOrEqual(EVENTS_MAX_PAGE_LIMIT)

            // Incremental cursor pagination strictly returns remaining 40 rows without repeating earlier history
            const tailPage = yield* alice.query(refs.public.events.listEvents, {
              conversationId: convId,
              afterSeq: defaultPage[defaultPage.length - 1]!.sequence
            })
            expect(tailPage).toHaveLength(40)

            // Offloaded raw tool/diff bodies stay empty inline, and resolve lazily via getBlobUrl
            const firstToolResult = defaultPage.find((e) => e.kind === "tool_result")
            assert(firstToolResult !== undefined)
            expect(firstToolResult.text).toBe("")
            expect(firstToolResult.diff).toBe("")
            expect(firstToolResult.blobStorageId).toBe(storageId)
            expect(firstToolResult.blobByteLength).toBe(blobBytes.byteLength)

            const lazyUrl = yield* alice.query(refs.public.events.getBlobUrl, { storageId })
            expect(typeof lazyUrl).toBe("string")
            expect((lazyUrl ?? "").length).toBeGreaterThan(0)

            // Stream deltas compact cleanly down to 0 ephemeral rows on turn settlement
            const activeTurnId = "trn_live_compact_1"
            for (let d = 1; d <= 12; d += 1) {
              yield* alice.mutation(refs.public.events.appendStreamDelta, {
                conversationId: convId,
                turnId: activeTurnId,
                kind: "text_delta",
                text: `chunk-${d} `
              })
            }
            const beforeCompact = yield* alice.query(refs.public.events.listStreamDeltas, {
              turnId: activeTurnId
            })
            expect(beforeCompact).toHaveLength(12)

            const compacted = yield* alice.mutation(refs.public.events.compactStreamDeltas, {
              conversationId: convId,
              turnId: activeTurnId
            })
            expect(compacted.compactedDeltas).toBe(12)
            expect(compacted.createdEvents).toBe(1)

            const afterCompact = yield* alice.query(refs.public.events.listStreamDeltas, {
              turnId: activeTurnId
            })
            expect(afterCompact).toHaveLength(0)

            // Verify snapshots.getSessionSnapshot folds cleanly without duplicating compacted deltas
            const snapPayload = yield* alice.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: convId
            })
            expect(snapPayload.streamDeltas).toHaveLength(0)
            const folded = foldConvexSnapshotToSessionSnapshot(convId, snapPayload, {
              nowMs: Date.now()
            })
            expect(folded.messages.length).toBeGreaterThan(0)

            const hydrationMeasured = measureJsonPayload(defaultPage, {
              rows: defaultPage.length,
              gzipBytes: gzipBytesOf(defaultPage)
            })

            const checks: Array<TransferBudgetCheck> = [
              makeBudgetCheck({
                surface: "conversation_hydration",
                scenario: "events.listEvents default page (540 total events w/ offloaded diffs)",
                metric: "rows",
                unit: "count",
                observed: defaultPage.length,
                ceiling: TRANSFER_BUDGETS.conversationHydration.defaultPageMaxRows
              }),
              makeBudgetCheck({
                surface: "conversation_hydration",
                scenario: "events.listEvents default page (540 total events w/ offloaded diffs)",
                metric: "decoded JSON",
                unit: "bytes",
                observed: hydrationMeasured.decodedBytes,
                ceiling: TRANSFER_BUDGETS.conversationHydration.maxInitialHydrationBytes
              }),
              makeBudgetCheck({
                surface: "conversation_hydration",
                scenario: "events.listEvents default page (540 total events w/ offloaded diffs)",
                metric: "gzipped JSON",
                unit: "bytes",
                observed: hydrationMeasured.gzipBytes ?? 0,
                ceiling: null
              }),
              makeBudgetCheck({
                surface: "conversation_hydration",
                scenario: "events.compactStreamDeltas",
                metric: "remaining ephemeral streamDeltas",
                unit: "count",
                observed: afterCompact.length,
                ceiling: TRANSFER_BUDGETS.conversationHydration.maxStreamDeltasAfterCompaction
              })
            ]

            assertWithinTransferBudget(checks)
          })
      )
    }
  )

  it("bounds HTTP conversation pagination and live SSE delta wire egress (/api/v1/* & /api/sessions/:id/stream)", async () => {
    const accountId = "acct_local_dev"
    const { store, webHandler } = await makeMemoryApiHarness(accountId)
    const convId = "conv_sse_budget_01"

    await Effect.runPromise(
      Effect.gen(function*() {
        // Seed 520 conversations (300 active + 220 archived) to check GET /api/v1/conversations cap
        for (let i = 0; i < 60; i += 1) {
          yield* store.createConversation(accountId, {
            id: `http_active_${i}`,
            title: `HTTP Active ${i}`
          })
        }
        for (let i = 0; i < 40; i += 1) {
          const created = yield* store.createConversation(accountId, {
            id: `http_archived_${i}`,
            title: `HTTP Archived ${i}`
          })
          yield* store.updateConversationMeta(accountId, created.id, { archived: true })
        }

        yield* store.createConversation(accountId, {
          id: convId,
          title: "SSE Wire Budget Conversation"
        })
        for (let i = 0; i < 550; i += 1) {
          yield* store.appendEvent(accountId, {
            conversation: convId,
            turn: `trn_hist_${Math.floor(i / 5)}`,
            event: {
              kind: i % 5 === 0 ? "user_message" : "text_delta",
              text: `historical message ${i}`
            }
          })
        }
      })
    )

    // 1. Check GET /api/v1/conversations excludes archived by default & clamps huge limit
    const convListRes = await webHandler.handler(
      new Request("http://localhost/api/v1/conversations?limit=999999")
    )
    expect(convListRes.status).toBe(200)
    const convListBody = (await convListRes.json()) as {
      readonly conversations: ReadonlyArray<{ readonly archived: boolean }>
    }
    expect(convListBody.conversations.every((c) => c.archived === false)).toBe(true)
    expect(convListBody.conversations.length).toBeLessThanOrEqual(
      TRANSFER_BUDGETS.sidebarShell.hardPageMaxRows
    )
    assertNoForbiddenPayloadKeys(
      "GET /api/v1/conversations",
      convListBody.conversations,
      TRANSFER_BUDGETS.sidebarShell.forbiddenKeys
    )

    // 2. Check GET /api/v1/conversations/:id/events caps initial page at 512 rows
    const eventsPageRes = await webHandler.handler(
      new Request(`http://localhost/api/v1/conversations/${convId}/events?after=0`)
    )
    expect(eventsPageRes.status).toBe(200)
    const eventsPageBody = (await eventsPageRes.json()) as {
      readonly events: ReadonlyArray<{ readonly eventId: number }>
    }
    expect(eventsPageBody.events).toHaveLength(
      TRANSFER_BUDGETS.conversationHydration.httpEventsPageMaxRows
    )

    // Incremental cursor fetch gets only the tail 38 events
    const lastCursor = eventsPageBody.events[eventsPageBody.events.length - 1]!.eventId
    const tailEventsRes = await webHandler.handler(
      new Request(`http://localhost/api/v1/conversations/${convId}/events?after=${lastCursor}`)
    )
    const tailEventsBody = (await tailEventsRes.json()) as {
      readonly events: ReadonlyArray<{ readonly eventId: number }>
    }
    expect(tailEventsBody.events).toHaveLength(38)
    const latestEventId = tailEventsBody.events[tailEventsBody.events.length - 1]!.eventId

    // 3. Emit a 5-event incremental turn, then measure resumed SSE delta wire egress
    //    using Last-Event-ID (strictly skipping all 550 prior historical events)
    await Effect.runPromise(
      Effect.gen(function*() {
        const liveTurn = "trn_sse_live_01"
        yield* store.appendEvent(accountId, {
          conversation: convId,
          turn: liveTurn,
          event: { kind: "started", text: "Run check" }
        })
        yield* store.appendEvent(accountId, {
          conversation: convId,
          turn: liveTurn,
          event: { kind: "thinking_delta", text: "Inspecting changed files." }
        })
        yield* store.appendEvent(accountId, {
          conversation: convId,
          turn: liveTurn,
          event: { kind: "tool_call", toolId: "tc_1", toolName: "Bash", toolArgs: "pnpm check" }
        })
        yield* store.appendEvent(accountId, {
          conversation: convId,
          turn: liveTurn,
          event: { kind: "text_delta", text: "All typechecks passed with 0 errors." }
        })
        yield* store.appendEvent(accountId, {
          conversation: convId,
          turn: liveTurn,
          event: { kind: "completed", stopReason: "finished" }
        })
      })
    )

    const sseConvRes = await webHandler.handler(
      new Request(`http://localhost/api/v1/conversations/${convId}/stream`, {
        headers: {
          accept: "text/event-stream",
          "last-event-id": String(latestEventId)
        }
      })
    )
    expect(sseConvRes.status).toBe(200)

    const sseAcctRes = await webHandler.handler(
      new Request("http://localhost/api/v1/account/stream?after=0", {
        headers: { accept: "text/event-stream" }
      })
    )
    expect(sseAcctRes.status).toBe(200)

    const [convFrames, acctFrames] = await Promise.all([
      readSseFrames(sseConvRes, { expectedFrames: 5 }),
      readSseFrames(sseAcctRes, {
        until: (frame) => {
          const d = frame.data as { readonly eventType?: string; readonly turn?: string }
          return d.eventType === "turn_completed" && d.turn === "trn_sse_live_01"
        }
      })
    ])
    expect(convFrames).toHaveLength(5)
    expect(convFrames.every((f) => f.event === "chat_event" && f.id > latestEventId)).toBe(true)

    const maxSingleConvFrameBytes = Math.max(
      ...convFrames.map((f) => utf8StringByteLength(f.rawFrame))
    )
    const totalConvSseBytes = convFrames.reduce(
      (sum, f) => sum + utf8StringByteLength(f.rawFrame),
      0
    )
    const maxAcctFrameBytes = Math.max(
      ...acctFrames.map((f) => utf8StringByteLength(f.rawFrame))
    )

    // Verify account feed frames carry ZERO raw transcript/diff/tool fields
    assertNoForbiddenPayloadKeys(
      "GET /api/v1/account/stream",
      acctFrames.map((f) => f.data),
      TRANSFER_BUDGETS.sidebarShell.forbiddenKeys
    )

    // 4. Measure live /api/sessions/:id/stream initial snapshot SSE frame on a bounded session
    const boundedConvId = "conv_session_sse_01"
    await Effect.runPromise(
      Effect.gen(function*() {
        yield* store.createConversation(accountId, {
          id: boundedConvId,
          title: "Bounded Session SSE"
        })
        yield* store.appendEvent(accountId, {
          conversation: boundedConvId,
          turn: "trn_s1",
          event: { kind: "user_message", text: "Summarize status" }
        })
        yield* store.appendEvent(accountId, {
          conversation: boundedConvId,
          turn: "trn_s1",
          event: { kind: "text_delta", text: "Everything is green." }
        })
        yield* store.appendEvent(accountId, {
          conversation: boundedConvId,
          turn: "trn_s1",
          event: { kind: "completed", stopReason: "finished" }
        })
      })
    )
    const sessSseRes = await webHandler.handler(
      new Request(`http://localhost/api/sessions/${boundedConvId}/stream`, {
        headers: { accept: "text/event-stream" }
      })
    )
    expect(sessSseRes.status).toBe(200)
    const sessFrames = await readSseFrames(sessSseRes, { expectedFrames: 1 })
    const sessFrameBytes = utf8StringByteLength(sessFrames[0]!.rawFrame)

    const checks: Array<TransferBudgetCheck> = [
      makeBudgetCheck({
        surface: "conversation_hydration",
        scenario: "GET /api/v1/conversations/:id/events",
        metric: "page rows",
        unit: "count",
        observed: eventsPageBody.events.length,
        ceiling: TRANSFER_BUDGETS.conversationHydration.httpEventsPageMaxRows
      }),
      makeBudgetCheck({
        surface: "live_stream_delta",
        scenario: "GET /api/v1/conversations/:id/stream (resumed turn)",
        metric: "max single SSE frame",
        unit: "bytes",
        observed: maxSingleConvFrameBytes,
        ceiling: TRANSFER_BUDGETS.liveStreamDelta.maxSingleDeltaEventBytes
      }),
      makeBudgetCheck({
        surface: "live_stream_delta",
        scenario: "GET /api/v1/conversations/:id/stream (resumed turn)",
        metric: "total 5-event turn SSE wire bytes",
        unit: "bytes",
        observed: totalConvSseBytes,
        ceiling: TRANSFER_BUDGETS.liveStreamDelta.maxTurnSseTotalWireBytes
      }),
      makeBudgetCheck({
        surface: "live_stream_delta",
        scenario: "GET /api/v1/account/stream",
        metric: "max account feed SSE frame",
        unit: "bytes",
        observed: maxAcctFrameBytes,
        ceiling: TRANSFER_BUDGETS.liveStreamDelta.maxAccountFeedFrameBytes
      }),
      makeBudgetCheck({
        surface: "live_stream_delta",
        scenario: "GET /api/sessions/:id/stream",
        metric: "initial snapshot SSE frame",
        unit: "bytes",
        observed: sessFrameBytes,
        ceiling: TRANSFER_BUDGETS.liveStreamDelta.maxSessionSnapshotFrameBytes
      })
    ]

    const report = assertWithinTransferBudget(checks)
    expect(Schema.decodeUnknownSync(TransferBudgetReportSchema)(report).ok).toBe(true)

    await webHandler.dispose()
  })

  it("fails loudly when intentional payload bloat, row cap overrun, or forbidden raw tool/diff keys regress", () => {
    // 1. Intentional byte-cap bloat MUST fail loudly
    const bloatedChecks: Array<TransferBudgetCheck> = [
      makeBudgetCheck({
        surface: "sidebar_shell",
        scenario: "intentional bloat regression",
        metric: "decoded JSON",
        unit: "bytes",
        observed: TRANSFER_BUDGETS.sidebarShell.maxDecodedBytes + 4096,
        ceiling: TRANSFER_BUDGETS.sidebarShell.maxDecodedBytes,
        detail: "simulated unpaged sidebar payload"
      }),
      makeBudgetCheck({
        surface: "project_workspace_overview",
        scenario: "intentional archived leak regression",
        metric: "archived threads leaked",
        unit: "count",
        observed: 3,
        ceiling: 0
      })
    ]

    const evaluated = evaluateTransferBudget(bloatedChecks)
    expect(evaluated.ok).toBe(false)
    expect(evaluated.failedChecks).toBe(2)
    expect(evaluated.violations).toHaveLength(2)
    expect(evaluated.violations[0]).toContain("sidebar_shell")
    expect(evaluated.violations[1]).toContain("archived threads leaked")
    expect(() => assertWithinTransferBudget(bloatedChecks)).toThrow(/TransferBudget gate failed with 2 violation/)

    // 2. Intentional raw diff/toolOutput leakage onto a shell row MUST fail loudly
    const leakySidebarRow = [
      {
        externalId: "conv_leaky_1",
        title: "Leaky row",
        archived: false,
        diff: "+massive raw diff leaked into sidebar",
        nested: { toolOutput: "raw stdout" }
      }
    ]
    const hits = findForbiddenPayloadKeys(
      leakySidebarRow,
      TRANSFER_BUDGETS.sidebarShell.forbiddenKeys
    )
    expect(hits).toEqual(["[0].diff", "[0].nested.toolOutput"])
    expect(() =>
      assertNoForbiddenPayloadKeys(
        "leaky sidebar",
        leakySidebarRow,
        TRANSFER_BUDGETS.sidebarShell.forbiddenKeys
      )
    ).toThrow(/TransferBudget forbidden payload keys/)

    // 3. Report formatters emit structured Markdown & JSON
    const md = formatTransferBudgetMarkdown(evaluated)
    expect(md).toContain("# OpenAgents Wire Transfer Budget Report")
    expect(md).toContain("| sidebar_shell | intentional bloat regression |")
    expect(md).toContain("## Violations")

    const jsonStr = formatTransferBudgetJson(evaluated)
    const parsed = Schema.decodeUnknownSync(TransferBudgetReportSchema)(JSON.parse(jsonStr))
    expect(parsed.ok).toBe(false)
    expect(parsed.violations).toHaveLength(2)
  })
})
