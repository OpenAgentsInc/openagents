// Team docs (docs/team-docs/README.md): the queries and commands of the Docs
// screens, and the layers that back them. `teamDocsLayersFromApi` runs them on
// a `TeamDocsApi` per team: the in-memory one in tests, and the one in
// services/TeamDocsRemoteApi.ts in the web app and the app shells.
import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Fiber, Layer, ManagedRuntime, Queue, Schema, Stream } from "effect"
import { TeamDocRejectedError, type TeamDocsApi } from "@openagentsinc/ui/docs"
import refs from "../../../confect/_generated/refs.ts"
import { ConvexBrowserClient, type ConvexConnection } from "../services/ConvexClientLayer.ts"
import {
  createRemoteTeamDocsApi,
  fetchTeamDocsRest,
  teamDocsApiByTeam,
  type TeamDocsLive
} from "../services/TeamDocsRemoteApi.ts"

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

export const TeamDocActorKindSchema = Schema.Literals(["human", "agent"])

export const TeamDocStepSchema = Schema.Struct({
  version: Schema.Number,
  stepJson: Schema.String,
  clientId: Schema.String,
  actorKind: Schema.optional(TeamDocActorKindSchema),
  actorLabel: Schema.optional(Schema.String),
  agentRunId: Schema.optional(Schema.String)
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

export const TeamDocsQueryError = Schema.TaggedStruct("TeamDocsQueryError", { message: Schema.String })
export type TeamDocsQueryError = typeof TeamDocsQueryError.Type

const NO_STEPS: TeamDocStepsWire = { version: -1, steps: [] }
const NO_TEAM: TeamDocsTeamResult = { members: [], viewer: false }

const queryError = (message: string): TeamDocsQueryError => ({ _tag: "TeamDocsQueryError", message })

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** A team's docs, newest change first. Live where the backend is. */
export class TeamDocsListQuery extends Query.StreamService<TeamDocsListQuery>()(
  "openagents/TeamDocsListQuery",
  {
    args: { teamId: Schema.String, refresh: Schema.Number },
    success: TeamDocsListResult,
    error: TeamDocsQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerSsr = this.toLayer(() => Stream.succeed({ docs: [] }))
}

/** One doc as loaded: content, version, access and images. Raise `refresh` to load it again. */
export class TeamDocQuery extends Query.Service<TeamDocQuery>()(
  "openagents/TeamDocQuery",
  {
    args: { teamId: Schema.String, docId: Schema.String, refresh: Schema.Number },
    success: TeamDocResult,
    error: TeamDocsQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerSsr = this.toLayer(() => Effect.succeed({ doc: null }))
}

/** Every step after `version`, as they arrive. A negative version watches nothing. */
export class TeamDocStepsQuery extends Query.StreamService<TeamDocStepsQuery>()(
  "openagents/TeamDocStepsQuery",
  {
    args: { teamId: Schema.String, docId: Schema.String, version: Schema.Number },
    success: TeamDocStepsSchema,
    error: TeamDocsQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerSsr = this.toLayer(() => Stream.succeed(NO_STEPS))
}

/** The team's members, for the share sheet, and whether this person may write. */
export class TeamDocsTeamQuery extends Query.Service<TeamDocsTeamQuery>()(
  "openagents/TeamDocsTeamQuery",
  {
    args: { teamId: Schema.String, refresh: Schema.Number },
    success: TeamDocsTeamResult,
    error: TeamDocsQueryError,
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
  /** The server refused the steps; sending them again would not help. */
  Rejected: { message: Schema.String },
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
      teamId: Schema.String,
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

const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, TeamDocsQueryError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => queryError(cause instanceof Error ? cause.message : String(cause))
  })

/**
 * Every Docs query and command, on the `TeamDocsApi` that `resolve` returns
 * for a team. `resolve` is called per request, so a host can hand out its
 * connection once it has one.
 */
export const teamDocsLayersFromApi = (resolve: (teamId: string) => TeamDocsApi | null) => {
  const api = (teamId: string): Effect.Effect<TeamDocsApi, TeamDocsQueryError> => {
    const found = teamId.length > 0 ? resolve(teamId) : null
    return found !== null ? Effect.succeed(found) : Effect.fail(queryError("Docs are not available here."))
  }
  return Layer.mergeAll(
    TeamDocsListQuery.toLayer(({ teamId }) => {
      const found = teamId.length > 0 ? resolve(teamId) : null
      if (found === null) return Stream.succeed({ docs: [] })
      return watchStream<typeof TeamDocsListResult.Type>((emit) =>
        found.watchList(teamId, (docs) => emit({ docs: [...docs] }))
      )
    }),
    TeamDocQuery.toLayer(({ teamId, docId }) =>
      docId.length === 0
        ? Effect.succeed({ doc: null })
        : api(teamId).pipe(
          Effect.flatMap((found) => attempt(() => found.get(docId))),
          Effect.map((doc) => ({
            doc: doc === null
              ? null
              : { ...doc, memberAccountIds: [...doc.memberAccountIds], images: [...doc.images] }
          })),
          Effect.mapError((cause) => queryError(messageOf(cause, "Couldn't load the doc.")))
        )
    ),
    TeamDocStepsQuery.toLayer(({ teamId, docId, version }) => {
      const found = teamId.length > 0 ? resolve(teamId) : null
      if (found === null || docId.length === 0 || version < 0) return Stream.succeed(NO_STEPS)
      return watchStream<TeamDocStepsWire>((emit) =>
        found.watchSteps(docId, version, (batch) => emit({ version: batch.version, steps: [...batch.steps] }))
      )
    }),
    TeamDocsTeamQuery.toLayer(({ teamId }) =>
      api(teamId).pipe(
        Effect.flatMap((found) => attempt(() => found.team(teamId))),
        Effect.map((team) => ({ members: [...team.members], viewer: team.viewer })),
        Effect.catch(() => Effect.succeed(NO_TEAM))
      )
    ),
    CreateTeamDocCommand.toLayer((args) =>
      api(args.teamId).pipe(
        Effect.flatMap((found) => attempt(() => found.create(args))),
        Effect.map(({ docId }) => CreateTeamDocAck.Created({ docId })),
        Effect.catch((cause) =>
          Effect.succeed(CreateTeamDocAck.Failed({ message: messageOf(cause, "Couldn't create the doc.") }))
        )
      )
    ),
    UpdateTeamDocCommand.toLayer(({ teamId, ...patch }) =>
      api(teamId).pipe(
        Effect.flatMap((found) => attempt(() => found.update(patch))),
        Effect.map(({ ok }) => ok ? TeamDocAck.Ok() : TeamDocAck.Failed({ message: "Couldn't save the change." })),
        Effect.catch((cause) =>
          Effect.succeed(TeamDocAck.Failed({ message: messageOf(cause, "Couldn't save the change.") }))
        )
      )
    ),
    PushTeamDocStepsCommand.toLayer(({ teamId, ...args }) =>
      api(teamId).pipe(
        Effect.flatMap((found) => attempt(() => found.pushSteps(args))),
        Effect.map(({ ok, version }) => PushTeamDocStepsAck.Pushed({ ok, version })),
        Effect.catch((cause) =>
          Effect.succeed(
            cause instanceof TeamDocRejectedError
              ? PushTeamDocStepsAck.Rejected({ message: messageOf(cause, "Not saved") })
              : PushTeamDocStepsAck.Failed({ message: messageOf(cause, "Offline") })
          )
        )
      )
    ),
    UploadTeamDocImageCommand.toLayer(({ teamId, docId, uploadId, file }) =>
      api(teamId).pipe(
        Effect.flatMap((found) =>
          file instanceof Blob
            ? attempt(() => found.uploadImage({ docId, file }))
            : Effect.fail(queryError("That file could not be read."))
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
// The web app: Convex teamDocs:* when signed in to it, REST polling otherwise
// ---------------------------------------------------------------------------

const TEAM_DOC_ERROR_TAGS = ["TeamDocNotFoundError", "TeamDocAccessDeniedError", "InvalidTeamDocError"]

const isTeamDocError = (cause: unknown): boolean =>
  typeof cause === "object" && cause !== null &&
  TEAM_DOC_ERROR_TAGS.includes(String((cause as { readonly _tag?: unknown })._tag))

const teamDocsRuntime = ManagedRuntime.make(Layer.empty)

/**
 * Runs one call. A mutation sent while the socket is down waits for it, so
 * after eight seconds the call counts as not reaching the server.
 */
const runLive = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> => {
  const outcome = await teamDocsRuntime.runPromise(
    effect.pipe(
      Effect.timeoutOrElse({
        duration: "8 seconds",
        orElse: () => Effect.fail("timeout" as const)
      }),
      Effect.match({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (cause) => ({ ok: false as const, cause })
      })
    )
  )
  if (outcome.ok) return outcome.value
  if (isTeamDocError(outcome.cause)) throw new TeamDocRejectedError("Not saved")
  throw new Error("Offline")
}

const watchLive = <A, E>(
  stream: Stream.Stream<A, E>,
  onValue: (value: A) => void,
  onError: (error: unknown) => void
): () => void => {
  const fiber = teamDocsRuntime.runFork(
    stream.pipe(
      Stream.runForEach((value) => Effect.sync(() => onValue(value))),
      Effect.catch((cause) => Effect.sync(() => onError(cause)))
    )
  )
  return () => void teamDocsRuntime.runFork(Fiber.interrupt(fiber))
}

const liveFromConnection = (conn: ConvexConnection): TeamDocsLive => {
  const fn = refs.public.teamDocs
  const client = conn.client
  return {
    watchList: (teamId, onDocs, onError) => watchLive(client.reactiveQuery(fn.list, { teamId }), onDocs, onError),
    watchSteps: (docId, version, onSteps, onError) =>
      watchLive(client.reactiveQuery(fn.stepsSince, { docId, version }), onSteps, onError),
    get: (docId) => runLive(client.query(fn.get, { docId })),
    pushSteps: (args) => runLive(client.mutation(fn.pushSteps, { ...args, steps: [...args.steps] })),
    create: (args) => runLive(client.mutation(fn.create, { ...args, memberAccountIds: [...args.memberAccountIds] })),
    update: ({ memberAccountIds, ...patch }) =>
      runLive(
        client.mutation(fn.update, {
          ...patch,
          ...(memberAccountIds !== undefined ? { memberAccountIds: [...memberAccountIds] } : {})
        })
      ),
    uploadImage: async ({ docId, file }) => {
      const { uploadUrl } = await runLive(client.mutation(fn.generateImageUploadUrl, { docId }))
      const res = await fetch(uploadUrl, { method: "POST", headers: { "content-type": file.type }, body: file })
      if (!res.ok) throw new Error("Couldn't upload.")
      const stored = (await res.json()) as { readonly storageId?: unknown }
      if (typeof stored.storageId !== "string") throw new Error("Couldn't upload.")
      return runLive(
        client.mutation(fn.attachImage, {
          docId,
          storageId: stored.storageId as never,
          mimeType: file.type,
          byteLength: file.size
        })
      )
    }
  }
}

export const TeamDocsLayersConvex = Layer.unwrap(
  Effect.gen(function*() {
    const convex = yield* ConvexBrowserClient
    const live = (): Promise<TeamDocsLive | null> =>
      teamDocsRuntime.runPromise(
        convex.getClient().pipe(Effect.map((conn) => (conn === null ? null : liveFromConnection(conn))))
      )
    return teamDocsLayersFromApi(
      teamDocsApiByTeam((teamId) => createRemoteTeamDocsApi({ teamId, rest: fetchTeamDocsRest, live }))
    )
  })
)

/** REST only, polling: for a browser host with no Convex layer. */
export const TeamDocsLayersRest = teamDocsLayersFromApi(
  teamDocsApiByTeam((teamId) => createRemoteTeamDocsApi({ teamId, rest: fetchTeamDocsRest }))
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

/**
 * Team docs with nothing behind them. `SessionCommandsNoop` includes it, so a
 * test host or a server render of the app has the docs queries too: the docs
 * queries and commands always come as one set.
 */
export const TeamDocsNoop = Layer.mergeAll(TeamDocsQueriesSsr, TeamDocsCommandsNoop)
