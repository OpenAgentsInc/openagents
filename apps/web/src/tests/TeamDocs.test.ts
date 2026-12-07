/**
 * Team docs (docs/team-docs/README.md): the Convex functions, the in-memory
 * server store, and the REST routes.
 */
import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { TEAM_DOC_JSON_MAX_BYTES } from "@openagentsinc/shared/team-doc-access.ts"
import {
  EMPTY_TEAM_DOC_JSON,
  TEAM_DOC_IMAGE_MAX_BYTES,
  TEAM_DOC_RESET_STEP,
  TEAM_DOC_STEPS_KEPT,
  type TeamDocDetail,
  type TeamDocSummary
} from "@openagentsinc/shared/team-docs.ts"
import type { TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import convexSchema from "../../confect/_generated/convexSchema"
import type { Id } from "../../confect/_generated/id"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { DatabaseReader } from "../../confect/_generated/services"
import {
  InvalidTeamDocError,
  TeamDocAccessDeniedError,
  TeamDocNotFoundError
} from "../../confect/teamDocs.spec"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamDocStore, TeamDocStoreError } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectLayer = () => TestConfect_.layer(confectSchema, convexSchema, modules)

const identity = (name: string) => ({
  subject: `acct_${name}_td`,
  issuer: "https://openagents.com",
  email: `${name}@openagents.com`,
  sid: `sid_${name}_td`,
  trust: "L2"
})

const alice = identity("alice") // owner
const bob = identity("bob") // member
const carol = identity("carol") // admin
const dave = identity("dave") // viewer
const erin = identity("erin") // member
const olive = identity("olive") // not in the team

const expectFailure = <A, E>(result: Result.Result<A, E>): E => {
  assert(Result.isFailure(result))
  return result.failure
}

/** Inserts `text` at the start of the first paragraph. */
const insertStep = (text: string, at = 1): string =>
  JSON.stringify({ stepType: "replace", from: at, to: at, slice: { content: [{ type: "text", text }] } })

/** A step that points outside any small document. */
const BAD_STEP = JSON.stringify({ stepType: "replace", from: 4000, to: 4001 })

const paragraphDoc = (text: string): string =>
  JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] })

const firstText = (docJson: string): string => {
  const doc = JSON.parse(docJson) as { content: ReadonlyArray<{ content?: ReadonlyArray<{ text?: string }> }> }
  return doc.content[0]?.content?.map((node) => node.text ?? "").join("") ?? ""
}

/** Well-formed but never uploaded; the functions under test refuse before reading it. */
const FAKE_STORAGE_ID = "10000_storage" as Id<"_storage">

describe("Team docs", () => {
  it.layer(makeConfectLayer(), { buildPerTest: true })("Convex functions", (test) => {
    const setUpTeam = Effect.gen(function*() {
      const c = yield* TestConfect
      const as = {
        alice: c.withIdentity(alice),
        bob: c.withIdentity(bob),
        carol: c.withIdentity(carol),
        dave: c.withIdentity(dave),
        erin: c.withIdentity(erin),
        olive: c.withIdentity(olive)
      }
      const team = yield* as.alice.mutation(refs.public.teams.create, { name: "Docs Team" })
      const join = (
        who: (typeof as)[keyof typeof as],
        id: ReturnType<typeof identity>,
        role: "admin" | "member" | "viewer",
        displayName: string
      ) =>
        Effect.gen(function*() {
          yield* who.mutation(refs.public.accounts.upsertProfile, { displayName })
          const outcome = yield* as.alice.mutation(refs.public.teams.inviteMember, {
            teamId: team.id,
            email: id.email,
            role
          })
          expect(outcome.kind).toBe("added")
        })
      yield* join(as.bob, bob, "member", "Bob Member")
      yield* join(as.carol, carol, "admin", "Carol Admin")
      yield* join(as.dave, dave, "viewer", "Dave Viewer")
      yield* join(as.erin, erin, "member", "Erin Member")
      yield* as.olive.mutation(refs.public.accounts.upsertProfile, { displayName: "Olive Outside" })
      return { c, as, teamId: team.id }
    })

    test.effect("a team doc is visible to members and not to an outsider; viewers never write", () =>
      Effect.gen(function*() {
        const { as, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "  Launch plan  ",
          access: "team",
          memberAccountIds: []
        })
        expect(docId.startsWith("doc_")).toBe(true)

        const forAlice = yield* as.alice.query(refs.public.teamDocs.get, { docId })
        expect(forAlice?.title).toBe("Launch plan")
        expect(forAlice?.docJson).toBe(EMPTY_TEAM_DOC_JSON)
        expect(forAlice?.version).toBe(0)
        expect(forAlice?.canWrite).toBe(true)
        expect(forAlice?.archived).toBe(false)
        expect(forAlice?.memberAccountIds).toEqual([])
        expect(forAlice?.images).toEqual([])

        const forBob = yield* as.bob.query(refs.public.teamDocs.get, { docId })
        expect(forBob?.canWrite).toBe(true)
        expect((yield* as.bob.query(refs.public.teamDocs.list, { teamId })).map((d) => d.docId)).toEqual([docId])

        // The outsider: not found, not listed, and no write reaches the doc.
        expect(yield* as.olive.query(refs.public.teamDocs.get, { docId })).toBeNull()
        expect(yield* as.olive.query(refs.public.teamDocs.list, { teamId })).toEqual([])
        const outsiderSteps = yield* Effect.result(
          as.olive.query(refs.public.teamDocs.stepsSince, { docId, version: 0 })
        )
        expect(expectFailure(outsiderSteps)).toBeInstanceOf(TeamDocNotFoundError)
        const outsiderPush = yield* Effect.result(
          as.olive.mutation(refs.public.teamDocs.pushSteps, {
            docId,
            version: 0,
            steps: [insertStep("x")],
            clientId: "olive"
          })
        )
        expect(expectFailure(outsiderPush)).toBeInstanceOf(TeamDocNotFoundError)
        const outsiderCreate = yield* Effect.result(
          as.olive.mutation(refs.public.teamDocs.create, {
            teamId,
            title: "Sneaky",
            access: "team",
            memberAccountIds: []
          })
        )
        expect(expectFailure(outsiderCreate)).toBeInstanceOf(TeamDocAccessDeniedError)

        // The viewer reads but never writes.
        const forDave = yield* as.dave.query(refs.public.teamDocs.get, { docId })
        expect(forDave?.canWrite).toBe(false)
        const viewerAttempts: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
          as.dave.mutation(refs.public.teamDocs.pushSteps, {
            docId,
            version: 0,
            steps: [insertStep("x")],
            clientId: "dave"
          }),
          as.dave.mutation(refs.public.teamDocs.replaceContent, { docId, docJson: paragraphDoc("x") }),
          as.dave.mutation(refs.public.teamDocs.update, { docId, title: "Renamed" }),
          as.dave.mutation(refs.public.teamDocs.generateImageUploadUrl, { docId }),
          as.dave.mutation(refs.public.teamDocs.attachImage, {
            docId,
            storageId: FAKE_STORAGE_ID,
            mimeType: "image/png",
            byteLength: 10
          }),
          as.dave.mutation(refs.public.teamDocs.create, {
            teamId,
            title: "By a viewer",
            access: "team",
            memberAccountIds: []
          })
        ]
        for (const attempt of viewerAttempts) {
          expect(expectFailure(yield* Effect.result(attempt))).toBeInstanceOf(TeamDocAccessDeniedError)
        }
        const untouched = yield* as.alice.query(refs.public.teamDocs.get, { docId })
        expect(untouched?.version).toBe(0)
        expect(untouched?.title).toBe("Launch plan")

        // Title limits.
        for (const title of ["   ", "x".repeat(121)]) {
          const bad = yield* Effect.result(
            as.alice.mutation(refs.public.teamDocs.create, { teamId, title, access: "team", memberAccountIds: [] })
          )
          expect(expectFailure(bad)).toBeInstanceOf(InvalidTeamDocError)
        }

        // Rename and archive: the last editor is named, archived docs leave the list.
        yield* as.bob.mutation(refs.public.teamDocs.update, { docId, title: "Launch plan v2" })
        const listed = yield* as.alice.query(refs.public.teamDocs.list, { teamId })
        expect(listed[0]?.title).toBe("Launch plan v2")
        expect(listed[0]?.updatedByName).toBe("Bob Member")
        yield* as.alice.mutation(refs.public.teamDocs.update, { docId, archived: true })
        expect(yield* as.alice.query(refs.public.teamDocs.list, { teamId })).toEqual([])
        expect((yield* as.alice.query(refs.public.teamDocs.get, { docId }))?.archived).toBe(true)
      })
    )

    test.effect("a people doc is visible only to the listed accounts, even to admins", () =>
      Effect.gen(function*() {
        const { as, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "Offer details",
          access: "people",
          memberAccountIds: [bob.subject]
        })

        const forAlice = yield* as.alice.query(refs.public.teamDocs.get, { docId })
        // The creator is always included.
        expect(forAlice?.memberAccountIds).toEqual([alice.subject, bob.subject])
        expect((yield* as.bob.query(refs.public.teamDocs.get, { docId }))?.canWrite).toBe(true)
        expect((yield* as.bob.query(refs.public.teamDocs.list, { teamId })).map((d) => d.docId)).toEqual([docId])

        // A third member, an admin who is not listed, and an outsider: not found.
        for (const hidden of [as.erin, as.carol, as.dave, as.olive]) {
          expect(yield* hidden.query(refs.public.teamDocs.get, { docId })).toBeNull()
          expect(yield* hidden.query(refs.public.teamDocs.list, { teamId })).toEqual([])
          const steps = yield* Effect.result(hidden.query(refs.public.teamDocs.stepsSince, { docId, version: 0 }))
          expect(expectFailure(steps)).toBeInstanceOf(TeamDocNotFoundError)
          const push = yield* Effect.result(
            hidden.mutation(refs.public.teamDocs.pushSteps, {
              docId,
              version: 0,
              steps: [insertStep("x")],
              clientId: "hidden"
            })
          )
          expect(expectFailure(push)).toBeInstanceOf(TeamDocNotFoundError)
          const rename = yield* Effect.result(hidden.mutation(refs.public.teamDocs.update, { docId, title: "Mine" }))
          expect(expectFailure(rename)).toBeInstanceOf(TeamDocNotFoundError)
        }

        // Everyone listed must be a member of the team.
        const withOutsider = yield* Effect.result(
          as.alice.mutation(refs.public.teamDocs.create, {
            teamId,
            title: "With an outsider",
            access: "people",
            memberAccountIds: [olive.subject]
          })
        )
        expect(expectFailure(withOutsider)).toBeInstanceOf(InvalidTeamDocError)
        const addOutsider = yield* Effect.result(
          as.alice.mutation(refs.public.teamDocs.update, { docId, memberAccountIds: [bob.subject, olive.subject] })
        )
        expect(expectFailure(addOutsider)).toBeInstanceOf(InvalidTeamDocError)

        // A listed viewer reads but does not write.
        yield* as.bob.mutation(refs.public.teamDocs.update, { docId, memberAccountIds: [bob.subject, dave.subject] })
        const forDave = yield* as.dave.query(refs.public.teamDocs.get, { docId })
        expect(forDave?.canWrite).toBe(false)
        expect(forDave?.memberAccountIds).toEqual([alice.subject, bob.subject, dave.subject])

        // Opening it to the team shows it to the others; closing it hides it again.
        yield* as.alice.mutation(refs.public.teamDocs.update, { docId, access: "team" })
        expect((yield* as.carol.query(refs.public.teamDocs.get, { docId }))?.memberAccountIds).toEqual([])
        yield* as.alice.mutation(refs.public.teamDocs.update, { docId, access: "people", memberAccountIds: [] })
        expect(yield* as.carol.query(refs.public.teamDocs.get, { docId })).toBeNull()
        expect(yield* as.bob.query(refs.public.teamDocs.get, { docId })).toBeNull()
      })
    )

    test.effect("pushSteps refuses a stale version, then accepts the rebased steps", () =>
      Effect.gen(function*() {
        const { as, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "Notes",
          access: "team",
          memberAccountIds: []
        })

        // Alice and Bob both type on version 0. Alice's push lands first.
        const first = yield* as.alice.mutation(refs.public.teamDocs.pushSteps, {
          docId,
          version: 0,
          steps: [insertStep("A")],
          clientId: "client-alice"
        })
        expect(first).toEqual({ ok: true, version: 1 })

        const stale = yield* as.bob.mutation(refs.public.teamDocs.pushSteps, {
          docId,
          version: 0,
          steps: [insertStep("B")],
          clientId: "client-bob"
        })
        expect(stale).toEqual({ ok: false, version: 1 })
        const afterStale = yield* as.bob.query(refs.public.teamDocs.get, { docId })
        expect(afterStale?.version).toBe(1)
        expect(firstText(afterStale?.docJson ?? "")).toBe("A")

        // Bob reads what he missed, rebases onto it and sends again.
        const missed = yield* as.bob.query(refs.public.teamDocs.stepsSince, { docId, version: 0 })
        expect(missed).toEqual({
          version: 1,
          steps: [{ version: 1, stepJson: insertStep("A"), clientId: "client-alice" }]
        })
        const rebased = yield* as.bob.mutation(refs.public.teamDocs.pushSteps, {
          docId,
          version: missed.version,
          steps: [insertStep("B", 2), insertStep("C", 3)],
          clientId: "client-bob"
        })
        expect(rebased).toEqual({ ok: true, version: 3 })

        const merged = yield* as.alice.query(refs.public.teamDocs.get, { docId })
        expect(merged?.version).toBe(3)
        expect(firstText(merged?.docJson ?? "")).toBe("ABC")
        expect(merged?.updatedByName).toBe("Bob Member")

        const all = yield* as.alice.query(refs.public.teamDocs.stepsSince, { docId, version: 0 })
        expect(all.steps.map((step) => [step.version, step.clientId])).toEqual([
          [1, "client-alice"],
          [2, "client-bob"],
          [3, "client-bob"]
        ])
        expect(yield* as.alice.query(refs.public.teamDocs.stepsSince, { docId, version: 3 })).toEqual({
          version: 3,
          steps: []
        })
      })
    )

    test.effect("a step that does not apply is refused and nothing is stored", () =>
      Effect.gen(function*() {
        const { as, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "Notes",
          access: "team",
          memberAccountIds: []
        })
        yield* as.alice.mutation(refs.public.teamDocs.pushSteps, {
          docId,
          version: 0,
          steps: [insertStep("A")],
          clientId: "client-alice"
        })
        const before = yield* as.alice.query(refs.public.teamDocs.get, { docId })

        // A good step followed by a bad one: the whole batch is refused.
        const attempts = [[BAD_STEP], [insertStep("B"), BAD_STEP], ["not json"], [JSON.stringify({ stepType: "nope" })]]
        for (const steps of attempts) {
          const refused = yield* Effect.result(
            as.bob.mutation(refs.public.teamDocs.pushSteps, { docId, version: 1, steps, clientId: "client-bob" })
          )
          expect(expectFailure(refused)).toBeInstanceOf(InvalidTeamDocError)
        }
        // More than 200 steps in one call is refused too.
        const tooMany = yield* Effect.result(
          as.bob.mutation(refs.public.teamDocs.pushSteps, {
            docId,
            version: 1,
            steps: Array.from({ length: 201 }, () => insertStep("z")),
            clientId: "client-bob"
          })
        )
        expect(expectFailure(tooMany)).toBeInstanceOf(InvalidTeamDocError)

        const after = yield* as.alice.query(refs.public.teamDocs.get, { docId })
        expect(after?.version).toBe(1)
        expect(after?.docJson).toBe(before?.docJson)
        expect(after?.updatedMs).toBe(before?.updatedMs)
        const log = yield* as.alice.query(refs.public.teamDocs.stepsSince, { docId, version: 0 })
        expect(log.steps).toHaveLength(1)
      })
    )

    test.effect("replaceContent checks the document and writes one reset step", () =>
      Effect.gen(function*() {
        const { as, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "Report",
          access: "team",
          memberAccountIds: []
        })
        yield* as.alice.mutation(refs.public.teamDocs.pushSteps, {
          docId,
          version: 0,
          steps: [insertStep("A")],
          clientId: "client-alice"
        })

        const replaced = yield* as.bob.mutation(refs.public.teamDocs.replaceContent, {
          docId,
          docJson: paragraphDoc("A whole new page")
        })
        expect(replaced).toEqual({ ok: true, version: 2 })
        const doc = yield* as.alice.query(refs.public.teamDocs.get, { docId })
        expect(doc?.version).toBe(2)
        expect(firstText(doc?.docJson ?? "")).toBe("A whole new page")

        const since = yield* as.alice.query(refs.public.teamDocs.stepsSince, { docId, version: 1 })
        expect(since).toEqual({ version: 2, steps: [{ version: 2, stepJson: TEAM_DOC_RESET_STEP, clientId: "" }] })

        // Steps based on the version before the reset are stale.
        const stale = yield* as.alice.mutation(refs.public.teamDocs.pushSteps, {
          docId,
          version: 1,
          steps: [insertStep("x")],
          clientId: "client-alice"
        })
        expect(stale).toEqual({ ok: false, version: 2 })

        const invalidDocs = [
          "not json",
          JSON.stringify({ type: "doc", content: [] }),
          JSON.stringify({ type: "doc", content: [{ type: "table" }] }),
          paragraphDoc("x".repeat(TEAM_DOC_JSON_MAX_BYTES))
        ]
        for (const docJson of invalidDocs) {
          const refused = yield* Effect.result(as.alice.mutation(refs.public.teamDocs.replaceContent, { docId, docJson }))
          expect(expectFailure(refused)).toBeInstanceOf(InvalidTeamDocError)
        }
        expect((yield* as.alice.query(refs.public.teamDocs.get, { docId }))?.version).toBe(2)
      })
    )

    test.effect("keeps only the newest steps; a client that fell behind them is told to reload", () =>
      Effect.gen(function*() {
        const { as, c, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "Long",
          access: "team",
          memberAccountIds: []
        })
        const batch = Array.from({ length: 200 }, () => insertStep("a"))
        const pushes = TEAM_DOC_STEPS_KEPT / 200 + 1
        for (let i = 0; i < pushes; i++) {
          const pushed = yield* as.alice.mutation(refs.public.teamDocs.pushSteps, {
            docId,
            version: i * 200,
            steps: batch,
            clientId: "client-alice"
          })
          expect(pushed).toEqual({ ok: true, version: (i + 1) * 200 })
        }
        const version = pushes * 200

        const stored = yield* c.run(
          Effect.gen(function*() {
            const reader = yield* DatabaseReader
            const rows = yield* reader
              .table("teamDocSteps")
              .index("by_doc_version", (q) => q.eq("docId", docId))
              .collect()
              .pipe(Effect.orDie)
            return { count: rows.length, oldest: rows[0]?.version ?? -1 }
          }),
          Schema.Struct({ count: Schema.Number, oldest: Schema.Number })
        )
        expect(stored).toEqual({ count: TEAM_DOC_STEPS_KEPT, oldest: version - TEAM_DOC_STEPS_KEPT + 1 })

        const recent = yield* as.bob.query(refs.public.teamDocs.stepsSince, { docId, version: version - 3 })
        expect(recent.steps.map((step) => step.version)).toEqual([version - 2, version - 1, version])
        const behind = yield* as.bob.query(refs.public.teamDocs.stepsSince, { docId, version: 10 })
        expect(behind).toEqual({ version, steps: [{ version, stepJson: TEAM_DOC_RESET_STEP, clientId: "" }] })
      })
    )

    test.effect("attachImage refuses a bad type, an oversize file and an upload that does not exist", () =>
      Effect.gen(function*() {
        const { as, teamId } = yield* setUpTeam
        const { docId } = yield* as.alice.mutation(refs.public.teamDocs.create, {
          teamId,
          title: "Pictures",
          access: "team",
          memberAccountIds: []
        })
        const { uploadUrl } = yield* as.bob.mutation(refs.public.teamDocs.generateImageUploadUrl, { docId })
        expect(uploadUrl.startsWith("https://")).toBe(true)

        const attempts = [
          { mimeType: "image/svg+xml", byteLength: 1000 },
          { mimeType: "application/pdf", byteLength: 1000 },
          { mimeType: "image/png", byteLength: TEAM_DOC_IMAGE_MAX_BYTES + 1 },
          { mimeType: "image/png", byteLength: 0 },
          // Allowed type and size, but nothing was uploaded under this id.
          { mimeType: "image/png", byteLength: 1000 }
        ]
        for (const attempt of attempts) {
          const refused = yield* Effect.result(
            as.bob.mutation(refs.public.teamDocs.attachImage, { docId, storageId: FAKE_STORAGE_ID, ...attempt })
          )
          expect(expectFailure(refused)).toBeInstanceOf(InvalidTeamDocError)
        }
        expect((yield* as.alice.query(refs.public.teamDocs.get, { docId }))?.images).toEqual([])
      })
    )

    test.effect("the internal twins apply the same rules for the account they are given", () =>
      Effect.gen(function*() {
        const { as, c, teamId } = yield* setUpTeam
        const { docId } = yield* c.mutation(refs.internal.teamDocs.createInternal, {
          accountId: alice.subject,
          teamId,
          title: "From the server",
          access: "people",
          memberAccountIds: [bob.subject],
          docJson: paragraphDoc("First page")
        })
        const forBob = yield* c.query(refs.internal.teamDocs.getInternal, { accountId: bob.subject, docId })
        expect(firstText(forBob?.docJson ?? "")).toBe("First page")
        expect(forBob?.version).toBe(0)
        expect(yield* c.query(refs.internal.teamDocs.getInternal, { accountId: carol.subject, docId })).toBeNull()
        expect(yield* c.query(refs.internal.teamDocs.listInternal, { accountId: erin.subject, teamId })).toEqual([])
        expect(
          (yield* c.query(refs.internal.teamDocs.listInternal, { accountId: bob.subject, teamId })).map((d) => d.docId)
        ).toEqual([docId])

        const pushed = yield* c.mutation(refs.internal.teamDocs.pushStepsInternal, {
          accountId: bob.subject,
          docId,
          version: 0,
          steps: [insertStep("> ")],
          clientId: "server"
        })
        expect(pushed).toEqual({ ok: true, version: 1 })
        const hiddenPush = yield* Effect.result(
          c.mutation(refs.internal.teamDocs.pushStepsInternal, {
            accountId: carol.subject,
            docId,
            version: 1,
            steps: [insertStep("x")],
            clientId: "server"
          })
        )
        expect(expectFailure(hiddenPush)).toBeInstanceOf(TeamDocNotFoundError)
        const replaced = yield* c.mutation(refs.internal.teamDocs.replaceContentInternal, {
          accountId: alice.subject,
          docId,
          docJson: paragraphDoc("Second page")
        })
        expect(replaced).toEqual({ ok: true, version: 2 })
        expect(
          (yield* c.query(refs.internal.teamDocs.stepsSinceInternal, { accountId: bob.subject, docId, version: 1 })).steps
        ).toEqual([{ version: 2, stepJson: TEAM_DOC_RESET_STEP, clientId: "" }])
        // Non-locking agent edit via applyEditInternal emits real ProseMirror steps with agent attribution.
        const applied = yield* c.mutation(refs.internal.teamDocs.applyEditInternal, {
          accountId: bob.subject,
          docId,
          docJson: paragraphDoc("Second page refined"),
          actorKind: "agent",
          actorLabel: "Agent Q",
          agentRunId: "run_99"
        })
        expect(applied.ok).toBe(true)
        expect(applied.stepsApplied).toBeGreaterThan(0)
        const afterEdit = yield* c.query(refs.internal.teamDocs.stepsSinceInternal, {
          accountId: alice.subject,
          docId,
          version: 2
        })
        expect(afterEdit.steps.length).toBe(applied.stepsApplied)
        expect(afterEdit.steps[0]?.stepJson).not.toBe(TEAM_DOC_RESET_STEP)
        expect(afterEdit.steps[0]?.actorKind).toBe("agent")
        expect(afterEdit.steps[0]?.actorLabel).toBe("Agent Q")
        expect(afterEdit.steps[0]?.agentRunId).toBe("run_99")
        yield* c.mutation(refs.internal.teamDocs.updateInternal, { accountId: bob.subject, docId, title: "Renamed" })
        expect((yield* as.alice.query(refs.public.teamDocs.get, { docId }))?.title).toBe("Renamed")
      })
    )
  })

  describe("server store (memory mode) and REST", () => {
    const OTHER = "acct_other_td"
    const THIRD = "acct_third_td"

    /** A team owned by `owner` with `OTHER` as a member and `THIRD` as a viewer. */
    const setUpStores = (owner: string) =>
      Effect.gen(function*() {
        const teams = TeamProjectStore.makeMemory()
        const docs = TeamDocStore.makeMemory(teams)
        const team = yield* teams.createTeam(owner, { name: "Docs Team" }, { displayName: "The Owner" })
        yield* teams.inviteMember(
          owner,
          team.id,
          { email: "other@openagents.com", role: "member" },
          { accountId: OTHER, displayName: "The Other" }
        )
        yield* teams.inviteMember(
          owner,
          team.id,
          { email: "third@openagents.com", role: "viewer" },
          { accountId: THIRD }
        )
        return { teams, docs, teamId: team.id }
      })

    const failure = <A>(effect: Effect.Effect<A, TeamDocStoreError>) =>
      Effect.result(effect).pipe(Effect.map((result) => expectFailure(result)))

    it.effect("applies the same rules as the Convex functions", () =>
      Effect.gen(function*() {
        const owner = "acct_owner_td"
        const { docs, teamId } = yield* setUpStores(owner)

        const { docId } = yield* docs.create(owner, teamId, { title: " Plan ", access: "team", memberAccountIds: [] })
        expect((yield* docs.get(OTHER, docId))?.title).toBe("Plan")
        expect((yield* docs.get(THIRD, docId))?.canWrite).toBe(false)
        expect(yield* docs.get("acct_nobody_td", docId)).toBeNull()
        expect(yield* docs.list("acct_nobody_td", teamId)).toEqual([])
        expect((yield* failure(docs.stepsSince("acct_nobody_td", docId, 0))).status).toBe(404)
        expect((yield* failure(docs.pushSteps(THIRD, docId, { version: 0, steps: [insertStep("x")], clientId: "t" }))).status).toBe(403)
        expect((yield* failure(docs.create(THIRD, teamId, { title: "V", access: "team", memberAccountIds: [] }))).status).toBe(403)
        expect((yield* failure(docs.create(owner, teamId, { title: "", access: "team", memberAccountIds: [] }))).status).toBe(400)

        // Stale push, rebase, bad step.
        expect(yield* docs.pushSteps(owner, docId, { version: 0, steps: [insertStep("A")], clientId: "o" })).toEqual({ ok: true, version: 1 })
        expect(yield* docs.pushSteps(OTHER, docId, { version: 0, steps: [insertStep("B")], clientId: "x" })).toEqual({ ok: false, version: 1 })
        const missed = yield* docs.stepsSince(OTHER, docId, 0)
        expect(missed).toEqual({ version: 1, steps: [{ version: 1, stepJson: insertStep("A"), clientId: "o" }] })
        expect(yield* docs.pushSteps(OTHER, docId, { version: 1, steps: [insertStep("B", 2)], clientId: "x" })).toEqual({ ok: true, version: 2 })
        expect((yield* failure(docs.pushSteps(OTHER, docId, { version: 2, steps: [insertStep("C"), BAD_STEP], clientId: "x" }))).status).toBe(400)
        const doc = yield* docs.get(owner, docId)
        expect(doc?.version).toBe(2)
        expect(firstText(doc?.docJson ?? "")).toBe("AB")
        expect(doc?.updatedByName).toBe("The Other")
        expect((yield* docs.stepsSince(owner, docId, 0)).steps).toHaveLength(2)

        // Reset step.
        expect(yield* docs.replaceContent(owner, docId, paragraphDoc("New"))).toEqual({ ok: true, version: 3 })
        expect((yield* docs.stepsSince(OTHER, docId, 2)).steps).toEqual([{ version: 3, stepJson: TEAM_DOC_RESET_STEP, clientId: "" }])
        expect((yield* failure(docs.replaceContent(owner, docId, "{}"))).status).toBe(400)

        // People doc: hidden from a member who is not listed.
        const secret = yield* docs.create(OTHER, teamId, { title: "Private", access: "people", memberAccountIds: [] })
        expect((yield* docs.get(OTHER, secret.docId))?.memberAccountIds).toEqual([OTHER])
        expect(yield* docs.get(owner, secret.docId)).toBeNull()
        expect((yield* docs.list(owner, teamId)).map((d) => d.docId)).toEqual([docId])
        expect((yield* failure(docs.update(owner, secret.docId, { title: "Mine" }))).status).toBe(404)
        expect((yield* failure(docs.update(OTHER, secret.docId, { memberAccountIds: ["acct_nobody_td"] }))).status).toBe(400)

        // Images.
        expect((yield* failure(docs.addImage(owner, docId, { mimeType: "image/svg+xml", bytes: new Uint8Array(8) }))).status).toBe(400)
        expect(
          (yield* failure(docs.addImage(owner, docId, { mimeType: "image/png", bytes: new Uint8Array(TEAM_DOC_IMAGE_MAX_BYTES + 1) }))).status
        ).toBe(400)
        const image = yield* docs.addImage(owner, docId, { mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]) })
        expect(image.imageId.startsWith("img_")).toBe(true)
        expect((yield* docs.get(OTHER, docId))?.images).toEqual([{ ...image, mimeType: "image/png" }])

        // Archive.
        yield* docs.update(owner, docId, { archived: true })
        expect(yield* docs.list(owner, teamId)).toEqual([])
      })
    )

    it("serves the REST routes and answers 404 for a doc the caller cannot see", async () => {
      const teams = TeamProjectStore.makeMemory()
      const docs = TeamDocStore.makeMemory(teams)
      const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
      const serverLayer = Layer.mergeAll(
        SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Auth.layerDev(),
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              Layer.succeed(TeamProjectStore, teams),
              Layer.succeed(TeamDocStore, docs),
              GitHubConnectionStore.layerMemory,
              WorkOSService.layerDisabled,
              WorkerBackend.layerUnattached()
            )
          )
        ),
        DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
        WorkspaceService.layerFromEnv,
        HttpServer.layerServices
      )
      const { handler, dispose } = HttpRouter.toWebHandler(ApiRoutes.pipe(Layer.provide(serverLayer)))
      const call = (method: string, path: string, body?: unknown) =>
        handler(
          new Request(`http://localhost${path}`, {
            method,
            ...(body !== undefined
              ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
              : {})
          })
        )

      try {
        const teamRes = await call("POST", "/api/teams", { name: "Platform Team" })
        expect(teamRes.status).toBe(201)
        const { team } = (await teamRes.json()) as { team: TeamSummary }
        const base = `/api/teams/${team.id}/docs`
        const me = team.ownerAccountId

        // Create, with a first page.
        const createRes = await call("POST", base, {
          title: "Release notes",
          access: "team",
          memberAccountIds: [],
          docJson: paragraphDoc("Hello")
        })
        expect(createRes.status).toBe(201)
        const created = (await createRes.json()) as { docId: string; doc: TeamDocDetail }
        expect(created.doc.docId).toBe(created.docId)
        expect(created.doc.title).toBe("Release notes")
        expect(created.doc.version).toBe(0)
        expect(created.doc.canWrite).toBe(true)
        const docPath = `${base}/${created.docId}`

        // List and detail.
        const listRes = await call("GET", base)
        expect(listRes.status).toBe(200)
        const listed = (await listRes.json()) as { docs: ReadonlyArray<TeamDocSummary> }
        expect(listed.docs.map((d) => d.docId)).toEqual([created.docId])
        const getRes = await call("GET", docPath)
        expect(getRes.status).toBe(200)
        expect(firstText(((await getRes.json()) as { doc: TeamDocDetail }).doc.docJson)).toBe("Hello")

        // Rename.
        const patchRes = await call("PATCH", docPath, { title: "Release notes 2" })
        expect(patchRes.status).toBe(200)
        expect(((await patchRes.json()) as { ok: boolean; doc: TeamDocDetail }).doc.title).toBe("Release notes 2")
        expect((await call("PATCH", docPath, { title: "" })).status).toBe(400)

        // Replace the content.
        const putRes = await call("PUT", `${docPath}/content`, { docJson: paragraphDoc("Rewritten") })
        expect(putRes.status).toBe(200)
        expect(await putRes.json()).toEqual({ ok: true, version: 1 })
        expect((await call("PUT", `${docPath}/content`, { docJson: "{}" })).status).toBe(400)

        // Images: a good one, a bad type, an oversize file.
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")
        const imageRes = await call("POST", `${docPath}/images`, { mimeType: "image/png", dataBase64: png })
        expect(imageRes.status).toBe(201)
        const image = (await imageRes.json()) as { imageId: string; url: string }
        expect(image.imageId.startsWith("img_")).toBe(true)
        expect(image.url.length).toBeGreaterThan(0)
        expect((await call("POST", `${docPath}/images`, { mimeType: "image/svg+xml", dataBase64: png })).status).toBe(400)
        expect((await call("POST", `${docPath}/images`, { mimeType: "image/png", dataBase64: "" })).status).toBe(400)
        const oversize = Buffer.alloc(TEAM_DOC_IMAGE_MAX_BYTES + 1, 1).toString("base64")
        expect((await call("POST", `${docPath}/images`, { mimeType: "image/png", dataBase64: oversize })).status).toBe(413)
        const detail = ((await (await call("GET", docPath)).json()) as { doc: TeamDocDetail }).doc
        expect(detail.version).toBe(1)
        expect(detail.images).toEqual([{ ...image, mimeType: "image/png" }])

        // Live editing over REST: push a step, read it back, and a stale push is refused.
        const step = JSON.stringify({
          stepType: "replace",
          from: 1,
          to: 1,
          slice: { content: [{ type: "text", text: "A" }] }
        })
        const pushRes = await call("POST", `${docPath}/steps`, { version: 1, steps: [step], clientId: "c1" })
        expect(pushRes.status).toBe(200)
        expect(await pushRes.json()).toEqual({ ok: true, version: 2 })
        const staleRes = await call("POST", `${docPath}/steps`, { version: 1, steps: [step], clientId: "c2" })
        expect(await staleRes.json()).toEqual({ ok: false, version: 2 })
        const sinceRes = await call("GET", `${docPath}/steps?since=1`)
        expect(sinceRes.status).toBe(200)
        expect(await sinceRes.json()).toEqual({
          version: 2,
          steps: [{ version: 2, stepJson: step, clientId: "c1" }]
        })
        expect((await call("GET", `${docPath}/steps?since=-1`)).status).toBe(400)
        expect(firstText(((await (await call("GET", docPath)).json()) as { doc: TeamDocDetail }).doc.docJson)).toBe(
          "ARewritten"
        )

        // A `people` doc in my team that does not list me: 404 everywhere, and not in my list.
        await Effect.runPromise(
          teams.inviteMember(me, team.id, { email: "other@openagents.com", role: "member" }, { accountId: OTHER })
        )
        const hidden = await Effect.runPromise(
          docs.create(OTHER, team.id, { title: "Not for the owner", access: "people", memberAccountIds: [] })
        )
        const hiddenPath = `${base}/${hidden.docId}`
        expect((await call("GET", hiddenPath)).status).toBe(404)
        expect((await call("PATCH", hiddenPath, { title: "Mine now" })).status).toBe(404)
        expect((await call("PUT", `${hiddenPath}/content`, { docJson: paragraphDoc("x") })).status).toBe(404)
        expect((await call("POST", `${hiddenPath}/images`, { mimeType: "image/png", dataBase64: png })).status).toBe(404)
        expect((await call("GET", `${hiddenPath}/steps?since=0`)).status).toBe(404)
        expect((await call("POST", `${hiddenPath}/steps`, { version: 0, steps: [step], clientId: "c1" })).status).toBe(404)
        expect((await call("GET", `${base}/doc_missing`)).status).toBe(404)
        const afterHidden = (await (await call("GET", base)).json()) as { docs: ReadonlyArray<TeamDocSummary> }
        expect(afterHidden.docs.map((d) => d.docId)).toEqual([created.docId])
        expect((await Effect.runPromise(docs.get(OTHER, hidden.docId)))?.title).toBe("Not for the owner")

        // Another team's doc, and my doc under the wrong team id.
        const otherTeam = await Effect.runPromise(teams.createTeam(OTHER, { name: "Elsewhere" }))
        const elsewhere = await Effect.runPromise(
          docs.create(OTHER, otherTeam.id, { title: "Elsewhere", access: "team", memberAccountIds: [] })
        )
        expect((await call("GET", `/api/teams/${otherTeam.id}/docs/${elsewhere.docId}`)).status).toBe(404)
        expect((await call("GET", `/api/teams/${otherTeam.id}/docs/${created.docId}`)).status).toBe(404)
        const otherList = await call("GET", `/api/teams/${otherTeam.id}/docs`)
        expect(((await otherList.json()) as { docs: ReadonlyArray<unknown> }).docs).toEqual([])
        expect(
          (await call("POST", `/api/teams/${otherTeam.id}/docs`, { title: "Sneaky", access: "team" })).status
        ).toBe(403)
      } finally {
        await dispose()
      }
    })
  })
})
