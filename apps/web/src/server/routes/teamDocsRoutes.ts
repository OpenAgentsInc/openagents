/**
 * Team docs HTTP routes (`/api/teams/:id/docs*`), for the desktop and phone
 * shells, the CLI and agents. Contract: docs/team-docs/README.md.
 */
import { Effect, Layer, Schema } from "effect"
import { HttpRouter } from "effect/http"
import { teamDocImageProblem } from "@openagentsinc/shared/team-doc-access.ts"
import { TEAM_DOC_IMAGE_MAX_BYTES } from "@openagentsinc/shared/team-docs.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  readSessionId
} from "../http/apiRouteHelpers.ts"
import { TeamDocStore, TeamDocStoreError } from "../TeamDocStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_DOCS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/docs",
  authScope: "team_member",
  summary: "List the team docs the caller can see, newest change first"
}

const ROUTE_CREATE_DOC: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/docs",
  authScope: "team_member",
  summary: "Create a team doc, optionally with its first content"
}

const ROUTE_GET_DOC: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/docs/:docId",
  authScope: "team_member",
  summary: "Fetch a team doc with its content, version and images"
}

const ROUTE_PATCH_DOC: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/teams/:id/docs/:docId",
  authScope: "team_member",
  summary: "Rename a team doc, change who sees it, or archive it"
}

const ROUTE_REPLACE_DOC_CONTENT: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/teams/:id/docs/:docId/content",
  authScope: "team_member",
  summary: "Replace the whole content of a team doc"
}

const ROUTE_ADD_DOC_IMAGE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/docs/:docId/images",
  authScope: "team_member",
  summary: "Upload an image and attach it to a team doc"
}

const ROUTE_DOC_STEPS_SINCE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/teams/:id/docs/:docId/steps",
  authScope: "team_member",
  summary: "Read the edits to a team doc after a version (?since=N)"
}

const ROUTE_PUSH_DOC_STEPS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/teams/:id/docs/:docId/steps",
  authScope: "team_member",
  summary: "Add edits to a team doc on top of a version"
}

export const TEAM_DOCS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_DOCS,
  ROUTE_CREATE_DOC,
  ROUTE_GET_DOC,
  ROUTE_PATCH_DOC,
  ROUTE_REPLACE_DOC_CONTENT,
  ROUTE_ADD_DOC_IMAGE,
  ROUTE_DOC_STEPS_SINCE,
  ROUTE_PUSH_DOC_STEPS
]

const TeamDocAccessBody = Schema.Literals(["team", "people"])

const CreateTeamDocBody = Schema.Struct({
  title: Schema.String,
  access: TeamDocAccessBody,
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  docJson: Schema.optional(Schema.String)
})

const PatchTeamDocBody = Schema.Struct({
  title: Schema.optional(Schema.String),
  access: Schema.optional(TeamDocAccessBody),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  archived: Schema.optional(Schema.Boolean)
})

const ReplaceTeamDocContentBody = Schema.Struct({ docJson: Schema.String })

const AddTeamDocImageBody = Schema.Struct({
  mimeType: Schema.String,
  dataBase64: Schema.String
})

const PushTeamDocStepsBody = Schema.Struct({
  version: Schema.Number,
  steps: Schema.Array(Schema.String),
  clientId: Schema.String
})

const NO_STORE = { "cache-control": "no-store" }

const mapDocError = (err: unknown) =>
  err instanceof TeamDocStoreError
    ? err.status >= 500
      ? Effect.logError(`api.team_doc_store_error status=${err.status} msg=${err.message}`).pipe(
          Effect.andThen(jsonError(err.status, err.message))
        )
      : jsonError(err.status, err.message)
    : mapAnyError(err)

export const TeamDocsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const { authenticate, teamProjectStore } = yield* ApiRouteSharedContext
    const provided = yield* Effect.serviceOption(TeamDocStore)
    const docs = provided._tag === "Some" ? provided.value : TeamDocStore.makeMemory(teamProjectStore)

    const readDocId = HttpRouter.params.pipe(Effect.map((params) => (params["docId"] ?? "").trim()))

    /** The doc, when the caller can see it and it belongs to the team in the path. */
    const findDoc = (accountId: string, teamId: string, docId: string) =>
      docs.get(accountId, docId).pipe(
        Effect.map((doc) => (doc !== null && doc.teamId === teamId ? doc : null))
      )

    return [
      declareRoute(
        ROUTE_LIST_DOCS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const list = yield* docs.list(principal.accountId, teamId)
            return yield* jsonResponse({ docs: list }, 200, NO_STORE)
          }).pipe(Effect.catch(mapDocError))
      ),

      declareRoute(
        ROUTE_CREATE_DOC,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const body = yield* decodeJsonBody(CreateTeamDocBody, req)
            const { docId } = yield* docs.create(principal.accountId, teamId, {
              title: body.title,
              access: body.access,
              memberAccountIds: body.memberAccountIds ?? [],
              docJson: body.docJson
            })
            const doc = yield* docs.get(principal.accountId, docId)
            return yield* jsonResponse({ docId, doc }, 201)
          }).pipe(Effect.catch(mapDocError))
      ),

      declareRoute(
        ROUTE_GET_DOC,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const docId = yield* readDocId
            const doc = yield* findDoc(principal.accountId, teamId, docId)
            if (doc === null) return yield* jsonError(404, "Doc not found.")
            return yield* jsonResponse({ doc }, 200, NO_STORE)
          }).pipe(Effect.catch(mapDocError))
      ),

      declareRoute(
        ROUTE_PATCH_DOC,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const docId = yield* readDocId
            const body = yield* decodeJsonBody(PatchTeamDocBody, req)
            if ((yield* findDoc(principal.accountId, teamId, docId)) === null) {
              return yield* jsonError(404, "Doc not found.")
            }
            yield* docs.update(principal.accountId, docId, body)
            // Null when the caller just removed themselves from a `people` doc.
            const doc = yield* docs.get(principal.accountId, docId)
            return yield* jsonResponse({ ok: true, doc }, 200)
          }).pipe(Effect.catch(mapDocError))
      ),

      declareRoute(
        ROUTE_REPLACE_DOC_CONTENT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const docId = yield* readDocId
            const body = yield* decodeJsonBody(ReplaceTeamDocContentBody, req)
            if ((yield* findDoc(principal.accountId, teamId, docId)) === null) {
              return yield* jsonError(404, "Doc not found.")
            }
            const result = yield* docs.replaceContent(principal.accountId, docId, body.docJson)
            return yield* jsonResponse(result, 200)
          }).pipe(Effect.catch(mapDocError))
      ),

      declareRoute(
        ROUTE_ADD_DOC_IMAGE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const docId = yield* readDocId
            const body = yield* decodeJsonBody(AddTeamDocImageBody, req)
            if ((yield* findDoc(principal.accountId, teamId, docId)) === null) {
              return yield* jsonError(404, "Doc not found.")
            }
            const mimeType = body.mimeType.trim().toLowerCase()
            const base64 = body.dataBase64.replace(/^data:[^;]+;base64,/i, "").trim()
            // Four base64 characters carry three bytes; refuse before decoding.
            if (base64.length > Math.ceil(TEAM_DOC_IMAGE_MAX_BYTES / 3) * 4 + 4) {
              return yield* jsonError(413, "Images can be at most 10 MB.")
            }
            const bytes = new Uint8Array(Buffer.from(base64, "base64"))
            const problem = teamDocImageProblem(mimeType, bytes.byteLength)
            if (problem !== null) {
              return yield* jsonError(bytes.byteLength > TEAM_DOC_IMAGE_MAX_BYTES ? 413 : 400, problem)
            }
            const image = yield* docs.addImage(principal.accountId, docId, { mimeType, bytes })
            return yield* jsonResponse(image, 201)
          }).pipe(Effect.catch(mapDocError))
      ),

      // Live editing for clients without a Convex connection: they poll this.
      declareRoute(
        ROUTE_DOC_STEPS_SINCE,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const docId = yield* readDocId
            const since = Number(new URL(req.url, "http://localhost").searchParams.get("since") ?? "0")
            if (!Number.isInteger(since) || since < 0) return yield* jsonError(400, "since must be a version.")
            if ((yield* findDoc(principal.accountId, teamId, docId)) === null) {
              return yield* jsonError(404, "Doc not found.")
            }
            const result = yield* docs.stepsSince(principal.accountId, docId, since)
            return yield* jsonResponse(result, 200, NO_STORE)
          }).pipe(Effect.catch(mapDocError))
      ),

      declareRoute(
        ROUTE_PUSH_DOC_STEPS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const teamId = yield* readSessionId
            const docId = yield* readDocId
            const body = yield* decodeJsonBody(PushTeamDocStepsBody, req)
            if ((yield* findDoc(principal.accountId, teamId, docId)) === null) {
              return yield* jsonError(404, "Doc not found.")
            }
            const result = yield* docs.pushSteps(principal.accountId, docId, body)
            return yield* jsonResponse(result, 200)
          }).pipe(Effect.catch(mapDocError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
