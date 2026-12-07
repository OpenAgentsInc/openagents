// Team docs (docs/team-docs/README.md): the queries and commands of the Docs
// screens, and the layers that back them. `teamDocsLayersFromApi` runs them on
// any `TeamDocsApi` (the in-memory one in tests, the app shell's live
// connection). `TeamDocsLayersConvex` is the web app's: Convex `teamDocs:*`
// with the `/api/teams/:id/docs` routes as the fallback.
import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
import type { TeamDocsApi } from "@openagentsinc/ui/docs"
import { ConvexBrowserClient, type ConvexConnection } from "../services/ConvexClientLayer.ts"
import { WorkspaceQueryError } from "./WorkspaceQueries.ts"

// ---------------------------------------------------------------------------
// Wire schemas (packages/shared/src/team-docs.ts)
// ---------------------------------------------------------------------------

export const TeamDocAccessSchema = Schema.Literals(["team", "people"])

export const TeamDocSummarySchema = Schema.Struct({
  docId: Schema.String,
  teamId: Schema.String,
  title: Schema.String,
  access: TeamDocAccessSchema,
  updatedMs: Schema.Number,
  updatedByName: Schema.NullOr(Schema.String)
})

export const TeamDocImageSchema = Schema.Struct({
  imageId: Schema.String,
  url: Schema.String,
  mimeType: Schema.String
})

export const TeamDocDetailSchema = Schema.Struct({
  ...TeamDocSummarySchema.fields,
  memberAccountIds: Schema.Array(Schema.String),
  docJson: Schema.String,
  version: Schema.Number,
  canWrite: Schema.Boolean,
  archived: Schema.Boolean,
  createdByAccountId: Schema.String,
  images: Schema.Array(TeamDocImageSchema)
})
export type TeamDocDetailWire = typeof TeamDocDetailSchema.Type

export const TeamDocStepSchema = Schema.Struct({
  version: Schema.Number,
  stepJson: Schema.String,
  clientId: Schema.String
})

export const TeamDocStepsSchema = Schema.Struct({
  version: Schema.Number,
  steps: Schema.Array(TeamDocStepSchema)
})
export type TeamDocStepsWire = typeof TeamDocStepsSchema.Type

export const TeamDocsListResult = Schema.Struct({ docs: Schema.Array(TeamDocSummarySchema) })
export const TeamDocResult = Schema.Struct({ doc: Schema.NullOr(TeamDocDetailSchema) })
export const TeamDocsTeamResult = Schema.Struct({
  members: Schema.Array(Schema.Struct({ accountId: Schema.String, name: Schema.String })),
  viewer: Schema.Boolean
})
export type TeamDocsTeamResult = typeof TeamDocsTeamResult.Type

const NO_STEPS: TeamDocStepsWire = { version: -1, steps: [] }
const NO_TEAM: TeamDocsTeamResult = { members: [], viewer: false }

const queryError = (message: string): WorkspaceQueryError => ({ _tag: "WorkspaceQueryError", message })

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** A team's docs, newest change first. Live where the backend is. */
export class TeamDocsListQuery extends Query.StreamService<TeamDocsListQuery>()(
  "openagents/TeamDocsListQuery",
  {
    args: { teamId: Schema.String, refresh: Schema.Number },
    success: TeamDocsListResult,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerSsr = this.toLayer(() => Stream.succeed({ docs: [] }))
}

/** One doc as loaded: content, version, access and images. Raise `refresh` to load it again. */
export class TeamDocQuery extends Query.Service<TeamDocQuery>()(
  "openagents/TeamDocQuery",
  {
    args: { docId: Schema.String, refresh: Schema.Number },
    success: TeamDocResult,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerSsr = this.toLayer(() => Effect.succeed({ doc: null }))
}

/** Every step after `version`, as they arrive. A negative version watches nothing. */
export class TeamDocStepsQuery extends Query.StreamService<TeamDocStepsQuery>()(
  "openagents/TeamDocStepsQuery",
  {
    args: { docId: Schema.String, version: Schema.Number },
    success: TeamDocStepsSchema,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerSsr = this.toLayer(() => Stream.succeed(NO_STEPS))
}

/** The team's members, for the share sheet, and whether this person may write. */
export class TeamDocsTeamQuery extends Query.Service<TeamDocsTeamQuery>()(
  "openagents/TeamDocsTeamQuery",
  {
    args: { teamId: Schema.String },
    success: TeamDocsTeamResult,
    error: WorkspaceQueryError,
    staleTime: "30 seconds"
  }
) {
  static readonly layerSsr = this.toLayer(() => Effect.succeed(NO_TEAM))
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export const CreateTeamDocAck = UiSchema.TaggedEnum({
  Created: { docId: Schema.String },
  Failed: { message: Schema.String }
})
export type CreateTeamDocAck = typeof CreateTeamDocAck.Type

export const TeamDocAck = UiSchema.TaggedEnum({
  Ok: {},
  Failed: { message: Schema.String }
})
export type TeamDocAck = typeof TeamDocAck.Type

export const PushTeamDocStepsAck = UiSchema.TaggedEnum({
  /** `ok: false` means the version was stale: wait for the next steps, then send again. */
  Pushed: { ok: Schema.Boolean, version: Schema.Number },
  /** The server could not be reached. */
  Failed: { message: Schema.String }
})
export type PushTeamDocStepsAck = typeof PushTeamDocStepsAck.Type

export const UploadTeamDocImageAck = UiSchema.TaggedEnum({
  Uploaded: { uploadId: Schema.String, imageId: Schema.String, url: Schema.String, mimeType: Schema.String },
  Failed: { uploadId: Schema.String, message: Schema.String }
})
export type UploadTeamDocImageAck = typeof UploadTeamDocImageAck.Type

export class CreateTeamDocCommand extends Command.Service<CreateTeamDocCommand>()(
  "openagents/CreateTeamDoc",
  {
    args: {
      teamId: Schema.String,
      title: Schema.String,
      access: TeamDocAccessSchema,
      memberAccountIds: Schema.Array(Schema.String)
    },
    success: CreateTeamDocAck,
    mode: "queue"
  }
) {
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(CreateTeamDocAck.Failed({ message: "Docs are not available here." }))
  )
}

export class UpdateTeamDocCommand extends Command.Service<UpdateTeamDocCommand>()(
  "openagents/UpdateTeamDoc",
  {
    args: {
      teamId: Schema.String,
      docId: Schema.String,
      title: Schema.optional(Schema.String),
      access: Schema.optional(TeamDocAccessSchema),
      memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
      archived: Schema.optional(Schema.Boolean)
    },
    success: TeamDocAck,
    mode: "queue"
  }
) {
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(TeamDocAck.Failed({ message: "Docs are not available here." }))
  )
}

export class PushTeamDocStepsCommand extends Command.Service<PushTeamDocStepsCommand>()(
  "openagents/PushTeamDocSteps",
  {
    args: {
      docId: Schema.String,
      version: Schema.Number,
      steps: Schema.Array(Schema.String),
      clientId: Schema.String
    },
    success: PushTeamDocStepsAck,
    mode: "queue"
  }
) {
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(PushTeamDocStepsAck.Failed({ message: "Docs are not available here." }))
  )
}

export class UploadTeamDocImageCommand extends Command.Service<UploadTeamDocImageCommand>()(
  "openagents/UploadTeamDocImage",
  {
    args: {
      teamId: Schema.String,
      docId: Schema.String,
      uploadId: Schema.String,
      file: Schema.Unknown
    },
    success: UploadTeamDocImageAck,
    mode: "queue"
  }
) {
  static readonly layerNoop = this.toLayer(({ uploadId }) =>
    Effect.succeed(UploadTeamDocImageAck.Failed({ uploadId, message: "Docs are not available here." }))
  )
}

const messageOf = (cause: unknown, fallback: string): string =>
  cause instanceof Error && cause.message.trim().length > 0 ? cause.message : fallback

// ---------------------------------------------------------------------------
// Layers on a TeamDocsApi
// ---------------------------------------------------------------------------

const watchStream = <A>(register: (emit: (value: A) => void) => () => void): Stream.Stream<A> =>
  Stream.callback<A>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => register((value) => void Queue.offerUnsafe(queue, value))),
      (unwatch) => Effect.sync(unwatch)
    )
  )

const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, unknown> =>
  Effect.tryPromise({ try: run, catch: (cause) => cause })

/**
 * Every Docs query and command on one `TeamDocsApi`. `resolve` is called per
 * request, so a host can hand out its connection once it has one.
 */
export const teamDocsLayersFromApi = (resolve: () => TeamDocsApi | null) => {
  const api = (): Effect.Effect<TeamDocsApi, WorkspaceQueryError> => {
    const found = resolve()
    return found !== null ? Effect.succeed(found) : Effect.fail(queryError("Docs are not available here."))
  }
  return Layer.mergeAll(
    TeamDocsListQuery.toLayer(({ teamId }) => {
      const found = resolve()
      if (found === null || teamId.length === 0) return Stream.succeed({ docs: [] })
      return watchStream<typeof TeamDocsListResult.Type>((emit) =>
        found.watchList(teamId, (docs) => emit({ docs: [...docs] }))
      )
    }),
    TeamDocQuery.toLayer(({ docId }) =>
      docId.length === 0
        ? Effect.succeed({ doc: null })
        : api().pipe(
          Effect.flatMap((found) => attempt(() => found.get(docId))),
          Effect.map((doc) => ({
            doc: doc === null
              ? null
              : { ...doc, memberAccountIds: [...doc.memberAccountIds], images: [...doc.images] }
          })),
          Effect.mapError((cause) => queryError(messageOf(cause, "Couldn't load the doc.")))
        )
    ),
    TeamDocStepsQuery.toLayer(({ docId, version }) => {
      const found = resolve()
      if (found === null || docId.length === 0 || version < 0) return Stream.succeed(NO_STEPS)
      return watchStream<TeamDocStepsWire>((emit) =>
        found.watchSteps(docId, version, (batch) => emit({ version: batch.version, steps: [...batch.steps] }))
      )
    }),
    TeamDocsTeamQuery.toLayer(({ teamId }) =>
      teamId.length === 0
        ? Effect.succeed(NO_TEAM)
        : api().pipe(
          Effect.flatMap((found) => attempt(() => found.team(teamId))),
          Effect.map((team) => ({ members: [...team.members], viewer: team.viewer })),
          Effect.catch(() => Effect.succeed(NO_TEAM))
        )
    ),
    CreateTeamDocCommand.toLayer((args) =>
      api().pipe(
        Effect.flatMap((found) => attempt(() => found.create(args))),
        Effect.map(({ docId }) => CreateTeamDocAck.Created({ docId })),
        Effect.catch((cause) =>
          Effect.succeed(CreateTeamDocAck.Failed({ message: messageOf(cause, "Couldn't create the doc.") }))
        )
      )
    ),
    UpdateTeamDocCommand.toLayer(({ teamId: _teamId, ...patch }) =>
      api().pipe(
        Effect.flatMap((found) => attempt(() => found.update(patch))),
        Effect.map(({ ok }) => ok ? TeamDocAck.Ok() : TeamDocAck.Failed({ message: "Couldn't save the change." })),
        Effect.catch((cause) =>
          Effect.succeed(TeamDocAck.Failed({ message: messageOf(cause, "Couldn't save the change.") }))
        )
      )
    ),
    PushTeamDocStepsCommand.toLayer((args) =>
      api().pipe(
        Effect.flatMap((found) => attempt(() => found.pushSteps(args))),
        Effect.map(({ ok, version }) => PushTeamDocStepsAck.Pushed({ ok, version })),
        Effect.catch((cause) =>
          Effect.succeed(PushTeamDocStepsAck.Failed({ message: messageOf(cause, "Offline") }))
        )
      )
    ),
    UploadTeamDocImageCommand.toLayer(({ docId, uploadId, file }) =>
      api().pipe(
        Effect.flatMap((found) =>
          file instanceof Blob
            ? attempt(() => found.uploadImage({ docId, file }))
            : Effect.fail(new Error("That file could not be read."))
        ),
        Effect.map((image) => UploadTeamDocImageAck.Uploaded({ uploadId, ...image })),
        Effect.catch((cause) =>
          Effect.succeed(UploadTeamDocImageAck.Failed({ uploadId, message: messageOf(cause, "Couldn't upload.") }))
        )
      )
    )
  )
}

// ---------------------------------------------------------------------------
// REST: /api/teams/:id/docs
// ---------------------------------------------------------------------------

const docsPath = (teamId: string, docId?: string, tail?: string): string =>
  `/api/teams/${encodeURIComponent(teamId)}/docs` +
  (docId !== undefined ? `/${encodeURIComponent(docId)}` : "") +
  (tail !== undefined ? `/${tail}` : "")

const restJson = (
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: Record<string, unknown>
): Effect.Effect<unknown, Error> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(path, {
        method,
        cache: "no-store",
        ...(body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : {})
      })
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as unknown
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause)))
  })

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined

/** A route may answer with the value or wrap it: `[...]` or `{ docs: [...] }`. */
const unwrap = (value: unknown, key: string): unknown => field(value, key) ?? value

const decodeList = Schema.decodeUnknownOption(Schema.Array(TeamDocSummarySchema))
const decodeDetail = Schema.decodeUnknownOption(TeamDocDetailSchema)
const decodeSteps = Schema.decodeUnknownOption(TeamDocStepsSchema)

const listOf = (raw: unknown): typeof TeamDocsListResult.Type => ({
  docs: [...Option.getOrElse(decodeList(unwrap(raw, "docs")), () => [])]
})

const detailOf = (raw: unknown): typeof TeamDocResult.Type => ({
  doc: Option.getOrNull(decodeDetail(unwrap(raw, "doc")))
})

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)))
  }
  return btoa(binary)
}

const teamOf = (raw: unknown): TeamDocsTeamResult => {
  const members = field(raw, "members")
  return {
    members: Array.isArray(members)
      ? members.flatMap((member) => {
        const accountId = field(member, "accountId")
        if (typeof accountId !== "string" || accountId.length === 0) return []
        const displayName = field(member, "displayName")
        const email = field(member, "email")
        const name = typeof displayName === "string" && displayName.trim().length > 0
          ? displayName.trim()
          : typeof email === "string" && email.length > 0
          ? email
          : accountId
        return [{ accountId, name }]
      })
      : [],
    viewer: field(raw, "currentUserRole") === "viewer"
  }
}

const fetchTeam = (teamId: string): Effect.Effect<TeamDocsTeamResult> =>
  restJson("GET", `/api/teams/${encodeURIComponent(teamId)}`).pipe(
    Effect.map(teamOf),
    Effect.catch(() => Effect.succeed(NO_TEAM))
  )

// ---------------------------------------------------------------------------
// The web app: Convex teamDocs:*, REST as the fallback
// ---------------------------------------------------------------------------

type LooseClient = {
  readonly query: (ref: unknown, args: unknown) => Effect.Effect<unknown, unknown>
  readonly mutation: (ref: unknown, args: unknown) => Effect.Effect<unknown, unknown>
  readonly reactiveQuery: (ref: unknown, args: unknown) => Stream.Stream<unknown, unknown>
}

interface TeamDocsLive {
  readonly client: LooseClient
  readonly fn: Readonly<Record<string, unknown>>
}

/**
 * The connection and the `teamDocs` function refs, or null when either is
 * missing. The refs are read by name so this file builds before the generated
 * refs include the group; then every call below takes the REST path.
 */
const liveOf = (conn: ConvexConnection | null): TeamDocsLive | null => {
  if (conn === null) return null
  const group = (refs.public as unknown as Record<string, unknown>)["teamDocs"]
  if (typeof group !== "object" || group === null) return null
  return { client: conn.client as unknown as LooseClient, fn: group as Record<string, unknown> }
}

export const TeamDocsLayersConvex: Layer.Layer<
  | TeamDocsListQuery
  | TeamDocQuery
  | TeamDocStepsQuery
  | TeamDocsTeamQuery
  | CreateTeamDocCommand
  | UpdateTeamDocCommand
  | PushTeamDocStepsCommand
  | UploadTeamDocImageCommand,
  never,
  ConvexBrowserClient
> = Layer.unwrap(
  Effect.gen(function*() {
    const convex = yield* ConvexBrowserClient
    const live = convex.getClient().pipe(Effect.map(liveOf))
    return Layer.mergeAll(
      TeamDocsListQuery.toLayer(({ teamId }) => {
        if (teamId.length === 0) return Stream.succeed({ docs: [] })
        const rest = restJson("GET", docsPath(teamId)).pipe(
          Effect.map(listOf),
          Effect.mapError((cause) => queryError(cause.message))
        )
        return Stream.unwrap(
          live.pipe(
            Effect.map((found) =>
              found === null
                ? Stream.fromEffect(rest)
                : found.client.reactiveQuery(found.fn["list"], { teamId }).pipe(
                  Stream.map(listOf),
                  Stream.catch(() => Stream.fromEffect(rest))
                )
            )
          )
        )
      }),
      TeamDocQuery.toLayer(({ docId }) => {
        if (docId.length === 0) return Effect.succeed({ doc: null })
        return live.pipe(
          Effect.flatMap((found) =>
            found === null
              ? Effect.fail(queryError("Log in to open this doc."))
              : found.client.query(found.fn["get"], { docId }).pipe(
                Effect.map(detailOf),
                Effect.mapError(() => queryError("Couldn't load the doc."))
              )
          )
        )
      }),
      TeamDocStepsQuery.toLayer(({ docId, version }) => {
        if (docId.length === 0 || version < 0) return Stream.succeed(NO_STEPS)
        return Stream.unwrap(
          live.pipe(
            Effect.map((found) =>
              found === null
                ? Stream.succeed(NO_STEPS)
                : found.client.reactiveQuery(found.fn["stepsSince"], { docId, version }).pipe(
                  Stream.map((raw) => Option.getOrElse(decodeSteps(raw), () => NO_STEPS)),
                  Stream.mapError(() => queryError("Lost the connection."))
                )
            )
          )
        )
      }),
      TeamDocsTeamQuery.toLayer(({ teamId }) => (teamId.length === 0 ? Effect.succeed(NO_TEAM) : fetchTeam(teamId))),
      CreateTeamDocCommand.toLayer((args) =>
        live.pipe(
          Effect.flatMap((found) =>
            found === null
              ? restJson("POST", docsPath(args.teamId), { ...args })
              : found.client.mutation(found.fn["create"], { ...args })
          ),
          Effect.map((raw) => {
            const docId = field(raw, "docId")
            return typeof docId === "string" && docId.length > 0
              ? CreateTeamDocAck.Created({ docId })
              : CreateTeamDocAck.Failed({ message: "Couldn't create the doc." })
          }),
          Effect.catch(() => Effect.succeed(CreateTeamDocAck.Failed({ message: "Couldn't create the doc." })))
        )
      ),
      UpdateTeamDocCommand.toLayer(({ teamId, docId, ...patch }) =>
        live.pipe(
          Effect.flatMap((found) =>
            found === null
              ? restJson("PATCH", docsPath(teamId, docId), { ...patch })
              : found.client.mutation(found.fn["update"], { docId, ...patch })
          ),
          Effect.map((raw) =>
            field(raw, "ok") === false ? TeamDocAck.Failed({ message: "Couldn't save the change." }) : TeamDocAck.Ok()
          ),
          Effect.catch(() => Effect.succeed(TeamDocAck.Failed({ message: "Couldn't save the change." })))
        )
      ),
      PushTeamDocStepsCommand.toLayer((args) =>
        live.pipe(
          Effect.flatMap((found) =>
            found === null
              ? Effect.fail(new Error("offline"))
              : found.client.mutation(found.fn["pushSteps"], { ...args, steps: [...args.steps] })
          ),
          Effect.map((raw) => {
            const version = field(raw, "version")
            return PushTeamDocStepsAck.Pushed({
              ok: field(raw, "ok") === true,
              version: typeof version === "number" ? version : args.version
            })
          }),
          Effect.catch(() => Effect.succeed(PushTeamDocStepsAck.Failed({ message: "Offline" })))
        )
      ),
      UploadTeamDocImageCommand.toLayer(({ teamId, docId, uploadId, file }) =>
        Effect.gen(function*() {
          if (!(file instanceof Blob)) return yield* Effect.fail(new Error("That file could not be read."))
          const found = yield* live
          const raw = found === null
            ? yield* restJson("POST", docsPath(teamId, docId, "images"), {
              mimeType: file.type,
              dataBase64: bytesToBase64(new Uint8Array(yield* Effect.promise(() => file.arrayBuffer())))
            })
            : yield* Effect.gen(function*() {
              const ticket = yield* found.client.mutation(found.fn["generateImageUploadUrl"], { docId })
              const uploadUrl = field(ticket, "uploadUrl")
              if (typeof uploadUrl !== "string") return yield* Effect.fail(new Error("no upload address"))
              const stored = yield* Effect.tryPromise({
                try: async () => {
                  const res = await fetch(uploadUrl, {
                    method: "POST",
                    headers: { "content-type": file.type },
                    body: file
                  })
                  if (!res.ok) throw new Error(`HTTP ${res.status}`)
                  return (await res.json()) as unknown
                },
                catch: (cause) => cause
              })
              return yield* found.client.mutation(found.fn["attachImage"], {
                docId,
                storageId: field(stored, "storageId"),
                mimeType: file.type,
                byteLength: file.size
              })
            })
          const imageId = field(raw, "imageId")
          const url = field(raw, "url")
          if (typeof imageId !== "string" || typeof url !== "string") {
            return yield* Effect.fail(new Error("no image"))
          }
          return UploadTeamDocImageAck.Uploaded({ uploadId, imageId, url, mimeType: file.type })
        }).pipe(
          Effect.catch(() => Effect.succeed(UploadTeamDocImageAck.Failed({ uploadId, message: "Couldn't upload." })))
        )
      )
    )
  })
)

/** Server render and hosts without docs: empty lists, and commands that say so. */
export const TeamDocsQueriesSsr = Layer.mergeAll(
  TeamDocsListQuery.layerSsr,
  TeamDocQuery.layerSsr,
  TeamDocStepsQuery.layerSsr,
  TeamDocsTeamQuery.layerSsr
)

export const TeamDocsCommandsNoop = Layer.mergeAll(
  CreateTeamDocCommand.layerNoop,
  UpdateTeamDocCommand.layerNoop,
  PushTeamDocStepsCommand.layerNoop,
  UploadTeamDocImageCommand.layerNoop
)
