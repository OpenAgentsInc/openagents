/**
 * Team docs for the HTTP server (docs/team-docs/README.md).
 *
 * Convex mode calls the `teamDocs:*Internal` functions. Memory mode keeps the
 * same rules in process, for local development and tests: both decide access
 * with `teamDocPermission` and apply steps with `applyTeamDocSteps`.
 */
import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import {
  normalizeTeamDocMembers,
  normalizeTeamDocTitle,
  TEAM_DOC_JSON_MAX_BYTES,
  TEAM_DOC_STEPS_PER_PUSH_MAX,
  teamDocImageProblem,
  teamDocJsonByteLength,
  teamDocPermission,
  type TeamDocRole
} from "@openagentsinc/shared/team-doc-access.ts"
import {
  applyTeamDocSteps,
  diffTeamDocToSteps,
  parseTeamDocJson
} from "@openagentsinc/shared/team-doc-schema.ts"
import {
  EMPTY_TEAM_DOC_JSON,
  TEAM_DOC_RESET_STEP,
  TEAM_DOC_STEPS_KEPT,
  type TeamDocAccess,
  type TeamDocActorKind,
  type TeamDocApplyEditResult,
  type TeamDocDetail,
  type TeamDocPushResult,
  type TeamDocStep,
  type TeamDocStepsSince,
  type TeamDocSummary
} from "@openagentsinc/shared/team-docs.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class TeamDocStoreError {
  readonly _tag = "TeamDocStoreError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface CreateTeamDocInput {
  readonly title: string
  readonly access: TeamDocAccess
  readonly memberAccountIds: ReadonlyArray<string>
  /** The first content; the empty document when left out. */
  readonly docJson?: string | undefined
}

export interface UpdateTeamDocInput {
  readonly title?: string | undefined
  readonly access?: TeamDocAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly archived?: boolean | undefined
}

export interface TeamDocImageUpload {
  readonly mimeType: string
  readonly bytes: Uint8Array
}

export interface PushTeamDocStepsInput {
  readonly version: number
  readonly steps: ReadonlyArray<string>
  readonly clientId: string
  readonly actorKind?: TeamDocActorKind | undefined
  readonly actorLabel?: string | undefined
  readonly agentRunId?: string | undefined
}

export interface ApplyTeamDocEditInput {
  readonly docJson: string
  readonly clientId?: string | undefined
  readonly actorKind?: TeamDocActorKind | undefined
  readonly actorLabel?: string | undefined
  readonly agentRunId?: string | undefined
}

export interface TeamDocStoreApi {
  readonly mode: "memory" | "convex"
  /** Empty when the caller is not a member of the team. */
  readonly list: (
    accountId: string,
    teamId: string
  ) => Effect.Effect<ReadonlyArray<TeamDocSummary>, TeamDocStoreError>
  /** Null when the doc does not exist or the caller cannot see it. */
  readonly get: (accountId: string, docId: string) => Effect.Effect<TeamDocDetail | null, TeamDocStoreError>
  readonly stepsSince: (
    accountId: string,
    docId: string,
    version: number
  ) => Effect.Effect<TeamDocStepsSince, TeamDocStoreError>
  readonly pushSteps: (
    accountId: string,
    docId: string,
    input: PushTeamDocStepsInput
  ) => Effect.Effect<TeamDocPushResult, TeamDocStoreError>
  readonly create: (
    accountId: string,
    teamId: string,
    input: CreateTeamDocInput
  ) => Effect.Effect<{ readonly docId: string }, TeamDocStoreError>
  readonly update: (
    accountId: string,
    docId: string,
    input: UpdateTeamDocInput
  ) => Effect.Effect<{ readonly ok: boolean }, TeamDocStoreError>
  readonly replaceContent: (
    accountId: string,
    docId: string,
    docJson: string
  ) => Effect.Effect<TeamDocPushResult, TeamDocStoreError>
  /**
   * Non-locking edit: diffs the current doc against `input.docJson` and appends
   * real ProseMirror steps (not `"reset"`), preserving concurrent human edits.
   */
  readonly applyEdit: (
    accountId: string,
    docId: string,
    input: ApplyTeamDocEditInput
  ) => Effect.Effect<TeamDocApplyEditResult, TeamDocStoreError>
  /** Checks type and size, stores the bytes and attaches the image to the doc. */
  readonly addImage: (
    accountId: string,
    docId: string,
    upload: TeamDocImageUpload
  ) => Effect.Effect<{ readonly imageId: string; readonly url: string }, TeamDocStoreError>
}

const notFound = () => new TeamDocStoreError("Doc not found.", 404)
const invalid = (reason: string) => new TeamDocStoreError(reason, 400)
const denied = (reason: string) => new TeamDocStoreError(reason, 403)

const errorDataRecord = (errorData: unknown): Record<string, unknown> | null => {
  let value = errorData
  if (typeof value === "string") {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null
}

const mapConvexError = (err: ConvexAdminError): TeamDocStoreError => {
  const data = errorDataRecord(err.errorData)
  const tag = typeof data?.["_tag"] === "string" ? data["_tag"] : ""
  const reason = typeof data?.["reason"] === "string" ? data["reason"] : null
  const has = (name: string) => tag === name || err.message.includes(name)
  if (has("TeamDocNotFoundError")) return notFound()
  if (has("TeamDocAccessDeniedError")) return denied(reason ?? "Not allowed to change this doc.")
  if (has("InvalidTeamDocError")) return invalid(reason ?? "That change is not valid.")
  return new TeamDocStoreError(err.message, err.status)
}

interface MemoryDoc {
  readonly docId: string
  readonly teamId: string
  title: string
  access: TeamDocAccess
  memberAccountIds: ReadonlyArray<string>
  docJson: string
  version: number
  archived: boolean
  readonly createdByAccountId: string
  updatedByAccountId: string
  readonly createdMs: number
  updatedMs: number
  steps: Array<TeamDocStep>
  readonly images: Array<{ readonly imageId: string; readonly url: string; readonly mimeType: string }>
}

export class TeamDocStore extends Context.Service<TeamDocStore, TeamDocStoreApi>()(
  "openagents/TeamDocStore"
) {
  static readonly makeMemory = (teamProjectStore: TeamProjectStoreApi): TeamDocStoreApi => {
    const docs = new Map<string, MemoryDoc>()

    /** The caller's role and the team's member names; null when not a member. */
    const teamView = (accountId: string, teamId: string) =>
      teamProjectStore.getTeam(accountId, teamId).pipe(
        Effect.mapError((err) => new TeamDocStoreError(err.message, err.status)),
        Effect.map((details) => {
          if (details === null) return null
          const names = new Map<string, string>()
          const roles = new Map<string, TeamDocRole>()
          for (const member of details.members) {
            roles.set(member.accountId, member.role)
            const name = member.displayName ?? member.email
            if (name !== null && name.length > 0) names.set(member.accountId, name)
          }
          return { role: details.currentUserRole as TeamDocRole, names, roles }
        })
      )

    const visible = (accountId: string, docId: string) =>
      Effect.gen(function*() {
        const doc = docs.get(docId)
        if (doc === undefined) return null
        const team = yield* teamView(accountId, doc.teamId)
        const permission = teamDocPermission(doc, accountId, team?.role ?? null)
        if (team === null || !permission.canRead) return null
        return { doc, team, canWrite: permission.canWrite }
      })

    const requireVisible = (accountId: string, docId: string) =>
      Effect.gen(function*() {
        const found = yield* visible(accountId, docId)
        if (found === null) return yield* Effect.fail(notFound())
        return found
      })

    const requireWritable = (accountId: string, docId: string) =>
      Effect.gen(function*() {
        const found = yield* requireVisible(accountId, docId)
        if (!found.canWrite) return yield* Effect.fail(denied("Viewers cannot change docs."))
        return found
      })

    const requireMembers = (roles: ReadonlyMap<string, TeamDocRole>, accountIds: ReadonlyArray<string>) =>
      accountIds.every((id) => roles.has(id))
        ? Effect.succeed(accountIds)
        : Effect.fail(invalid("Everyone listed must be a member of the team."))

    const checkedDocJson = (docJson: string) =>
      Effect.gen(function*() {
        if (teamDocJsonByteLength(docJson) > TEAM_DOC_JSON_MAX_BYTES) {
          return yield* Effect.fail(invalid("The doc is too large."))
        }
        return yield* Effect.try({
          try: () => JSON.stringify(parseTeamDocJson(docJson).toJSON()),
          catch: () => invalid("The content is not a valid doc.")
        })
      })

    const summary = (doc: MemoryDoc, names: ReadonlyMap<string, string>): TeamDocSummary => ({
      docId: doc.docId,
      teamId: doc.teamId,
      title: doc.title,
      access: doc.access,
      updatedMs: doc.updatedMs,
      updatedByName: names.get(doc.updatedByAccountId) ?? null
    })

    const touch = (doc: MemoryDoc, accountId: string) => {
      // Strictly increasing, so "newest change first" is stable within one millisecond.
      doc.updatedMs = Math.max(Date.now(), doc.updatedMs + 1)
      doc.updatedByAccountId = accountId
    }

    const pruneSteps = (doc: MemoryDoc) => {
      const cutoff = doc.version - TEAM_DOC_STEPS_KEPT
      if (cutoff > 0) doc.steps = doc.steps.filter((step) => step.version > cutoff)
    }

    return TeamDocStore.of({
      mode: "memory",

      list: (accountId, teamId) =>
        Effect.gen(function*() {
          const team = yield* teamView(accountId, teamId)
          if (team === null) return []
          return Array.from(docs.values())
            .filter(
              (doc) =>
                doc.teamId === teamId &&
                !doc.archived &&
                teamDocPermission(doc, accountId, team.role).canRead
            )
            .sort((a, b) => b.updatedMs - a.updatedMs)
            .map((doc) => summary(doc, team.names))
        }),

      get: (accountId, docId) =>
        Effect.gen(function*() {
          const found = yield* visible(accountId, docId)
          if (found === null) return null
          const { doc } = found
          return {
            ...summary(doc, found.team.names),
            memberAccountIds: doc.memberAccountIds,
            docJson: doc.docJson,
            version: doc.version,
            canWrite: found.canWrite,
            archived: doc.archived,
            createdByAccountId: doc.createdByAccountId,
            images: doc.images.slice()
          }
        }),

      stepsSince: (accountId, docId, version) =>
        Effect.gen(function*() {
          const { doc } = yield* requireVisible(accountId, docId)
          if (version >= doc.version) return { version: doc.version, steps: [] }
          const steps = doc.steps.filter((step) => step.version > version)
          const complete =
            steps[0]?.version === version + 1 && steps[steps.length - 1]?.version === doc.version
          return complete
            ? { version: doc.version, steps }
            : {
                version: doc.version,
                steps: [{ version: doc.version, stepJson: TEAM_DOC_RESET_STEP, clientId: "" }]
              }
        }),

      pushSteps: (accountId, docId, input) =>
        Effect.gen(function*() {
          const { doc } = yield* requireWritable(accountId, docId)
          if (input.steps.length > TEAM_DOC_STEPS_PER_PUSH_MAX) {
            return yield* Effect.fail(
              invalid(`Send at most ${TEAM_DOC_STEPS_PER_PUSH_MAX} steps at a time.`)
            )
          }
          if (input.version !== doc.version) return { ok: false, version: doc.version }
          if (input.steps.length === 0) return { ok: true, version: doc.version }
          const applied = applyTeamDocSteps(doc.docJson, input.steps)
          if (!applied.ok) {
            return yield* Effect.fail(invalid(`The change does not apply: ${applied.reason}`))
          }
          if (teamDocJsonByteLength(applied.docJson) > TEAM_DOC_JSON_MAX_BYTES) {
            return yield* Effect.fail(invalid("The doc is too large."))
          }
          const actorLabel = input.actorLabel?.trim()
          const agentRunId = input.agentRunId?.trim()
          for (const stepJson of input.steps) {
            doc.version += 1
            doc.steps.push({
              version: doc.version,
              stepJson,
              clientId: input.clientId,
              ...(input.actorKind !== undefined ? { actorKind: input.actorKind } : {}),
              ...(actorLabel !== undefined && actorLabel.length > 0 ? { actorLabel } : {}),
              ...(agentRunId !== undefined && agentRunId.length > 0 ? { agentRunId } : {})
            })
          }
          doc.docJson = applied.docJson
          touch(doc, accountId)
          pruneSteps(doc)
          return { ok: true, version: doc.version }
        }),

      create: (accountId, teamId, input) =>
        Effect.gen(function*() {
          const team = yield* teamView(accountId, teamId)
          if (team === null) return yield* Effect.fail(denied("Not a member of this team."))
          if (team.role === "viewer") return yield* Effect.fail(denied("Viewers cannot create docs."))
          const title = normalizeTeamDocTitle(input.title)
          if (title === null) return yield* Effect.fail(invalid("A title must be 1 to 120 characters."))
          const memberAccountIds = yield* requireMembers(
            team.roles,
            normalizeTeamDocMembers(input.access, input.memberAccountIds, accountId)
          )
          const docJson =
            input.docJson === undefined ? EMPTY_TEAM_DOC_JSON : yield* checkedDocJson(input.docJson)
          const now = Date.now()
          const docId = `doc_${randomUUID().replace(/-/g, "")}`
          docs.set(docId, {
            docId,
            teamId,
            title,
            access: input.access,
            memberAccountIds,
            docJson,
            version: 0,
            archived: false,
            createdByAccountId: accountId,
            updatedByAccountId: accountId,
            createdMs: now,
            updatedMs: now,
            steps: [],
            images: []
          })
          return { docId }
        }),

      update: (accountId, docId, input) =>
        Effect.gen(function*() {
          const { doc, team } = yield* requireWritable(accountId, docId)
          let title = doc.title
          if (input.title !== undefined) {
            const clean = normalizeTeamDocTitle(input.title)
            if (clean === null) return yield* Effect.fail(invalid("A title must be 1 to 120 characters."))
            title = clean
          }
          const access = input.access ?? doc.access
          let memberAccountIds = doc.memberAccountIds
          if (input.access !== undefined || input.memberAccountIds !== undefined) {
            memberAccountIds = yield* requireMembers(
              team.roles,
              normalizeTeamDocMembers(
                access,
                input.memberAccountIds ?? doc.memberAccountIds,
                doc.createdByAccountId
              )
            )
          }
          doc.title = title
          doc.access = access
          doc.memberAccountIds = memberAccountIds
          if (input.archived !== undefined) doc.archived = input.archived
          touch(doc, accountId)
          return { ok: true }
        }),

      replaceContent: (accountId, docId, docJson) =>
        Effect.gen(function*() {
          const { doc } = yield* requireWritable(accountId, docId)
          const checked = yield* checkedDocJson(docJson)
          doc.version += 1
          doc.steps.push({ version: doc.version, stepJson: TEAM_DOC_RESET_STEP, clientId: "" })
          doc.docJson = checked
          touch(doc, accountId)
          pruneSteps(doc)
          return { ok: true, version: doc.version }
        }),

      applyEdit: (accountId, docId, input) =>
        Effect.gen(function*() {
          const { doc } = yield* requireWritable(accountId, docId)
          const checked = yield* checkedDocJson(input.docJson)
          const steps = yield* Effect.try({
            try: () => diffTeamDocToSteps(doc.docJson, checked),
            catch: () => invalid("Could not compute document edit steps.")
          })
          if (steps.length === 0) return { ok: true, version: doc.version, stepsApplied: 0 }
          const applied = applyTeamDocSteps(doc.docJson, steps)
          if (!applied.ok) {
            return yield* Effect.fail(invalid(`The change does not apply: ${applied.reason}`))
          }
          if (teamDocJsonByteLength(applied.docJson) > TEAM_DOC_JSON_MAX_BYTES) {
            return yield* Effect.fail(invalid("The doc is too large."))
          }
          const clientId = (input.clientId ?? "agent").trim() || "agent"
          const actorKind: TeamDocActorKind = input.actorKind ?? "agent"
          const actorLabel = input.actorLabel?.trim()
          const agentRunId = input.agentRunId?.trim()
          for (const stepJson of steps) {
            doc.version += 1
            doc.steps.push({
              version: doc.version,
              stepJson,
              clientId,
              actorKind,
              ...(actorLabel !== undefined && actorLabel.length > 0 ? { actorLabel } : {}),
              ...(agentRunId !== undefined && agentRunId.length > 0 ? { agentRunId } : {})
            })
          }
          doc.docJson = applied.docJson
          touch(doc, accountId)
          pruneSteps(doc)
          return { ok: true, version: doc.version, stepsApplied: steps.length }
        }),

      addImage: (accountId, docId, upload) =>
        Effect.gen(function*() {
          const { doc } = yield* requireWritable(accountId, docId)
          const problem = teamDocImageProblem(upload.mimeType, upload.bytes.byteLength)
          if (problem !== null) return yield* Effect.fail(invalid(problem))
          const image = {
            imageId: `img_${randomUUID().replace(/-/g, "")}`,
            url: `data:${upload.mimeType};base64,${Buffer.from(upload.bytes).toString("base64")}`,
            mimeType: upload.mimeType
          }
          doc.images.push(image)
          return { imageId: image.imageId, url: image.url }
        })
    })
  }

  static readonly makeConvex = (client: ConvexAdminClientApi): TeamDocStoreApi =>
    TeamDocStore.of({
      mode: "convex",

      list: (accountId, teamId) =>
        client
          .query<ReadonlyArray<TeamDocSummary>>("teamDocs:listInternal", { accountId, teamId })
          .pipe(Effect.mapError(mapConvexError)),

      get: (accountId, docId) =>
        client
          .query<TeamDocDetail | null>("teamDocs:getInternal", { accountId, docId })
          .pipe(Effect.mapError(mapConvexError)),

      stepsSince: (accountId, docId, version) =>
        client
          .query<TeamDocStepsSince>("teamDocs:stepsSinceInternal", { accountId, docId, version })
          .pipe(Effect.mapError(mapConvexError)),

      pushSteps: (accountId, docId, input) =>
        client
          .mutation<TeamDocPushResult>("teamDocs:pushStepsInternal", {
            accountId,
            docId,
            version: input.version,
            steps: input.steps,
            clientId: input.clientId,
            ...(input.actorKind !== undefined ? { actorKind: input.actorKind } : {}),
            ...(input.actorLabel !== undefined ? { actorLabel: input.actorLabel } : {}),
            ...(input.agentRunId !== undefined ? { agentRunId: input.agentRunId } : {})
          })
          .pipe(Effect.mapError(mapConvexError)),

      create: (accountId, teamId, input) =>
        client
          .mutation<{ readonly docId: string }>("teamDocs:createInternal", {
            accountId,
            teamId,
            title: input.title,
            access: input.access,
            memberAccountIds: input.memberAccountIds,
            docJson: input.docJson
          })
          .pipe(Effect.mapError(mapConvexError)),

      update: (accountId, docId, input) =>
        client
          .mutation<{ readonly ok: boolean }>("teamDocs:updateInternal", {
            accountId,
            docId,
            title: input.title,
            access: input.access,
            memberAccountIds: input.memberAccountIds,
            archived: input.archived
          })
          .pipe(Effect.mapError(mapConvexError)),

      replaceContent: (accountId, docId, docJson) =>
        client
          .mutation<TeamDocPushResult>("teamDocs:replaceContentInternal", { accountId, docId, docJson })
          .pipe(Effect.mapError(mapConvexError)),

      applyEdit: (accountId, docId, input) =>
        client
          .mutation<TeamDocApplyEditResult>("teamDocs:applyEditInternal", {
            accountId,
            docId,
            docJson: input.docJson,
            ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
            ...(input.actorKind !== undefined ? { actorKind: input.actorKind } : {}),
            ...(input.actorLabel !== undefined ? { actorLabel: input.actorLabel } : {}),
            ...(input.agentRunId !== undefined ? { agentRunId: input.agentRunId } : {})
          })
          .pipe(Effect.mapError(mapConvexError)),

      addImage: (accountId, docId, upload) =>
        Effect.gen(function*() {
          // Refuse a bad file before asking for an upload URL or sending bytes.
          const problem = teamDocImageProblem(upload.mimeType, upload.bytes.byteLength)
          if (problem !== null) return yield* Effect.fail(invalid(problem))
          const { uploadUrl } = yield* client
            .mutation<{ readonly uploadUrl: string }>("teamDocs:generateImageUploadUrlInternal", {
              accountId,
              docId
            })
            .pipe(Effect.mapError(mapConvexError))
          const storageId = yield* Effect.tryPromise({
            try: async () => {
              const res = await fetch(uploadUrl, {
                method: "POST",
                headers: { "content-type": upload.mimeType },
                body: Buffer.from(upload.bytes)
              })
              if (!res.ok) {
                throw new TeamDocStoreError(`The image upload failed (HTTP ${res.status}).`, 502)
              }
              const json = (await res.json()) as Record<string, unknown>
              const id = typeof json["storageId"] === "string" ? json["storageId"].trim() : ""
              if (id.length === 0) {
                throw new TeamDocStoreError("The image upload did not return a storage id.", 502)
              }
              return id
            },
            catch: (err) =>
              err instanceof TeamDocStoreError
                ? err
                : new TeamDocStoreError(`The image upload failed: ${String(err)}`, 502)
          })
          return yield* client
            .mutation<{ readonly imageId: string; readonly url: string }>("teamDocs:attachImageInternal", {
              accountId,
              docId,
              storageId,
              mimeType: upload.mimeType,
              byteLength: upload.bytes.byteLength
            })
            .pipe(Effect.mapError(mapConvexError))
        })
    })

  static readonly layerMemory: Layer.Layer<TeamDocStore, never, TeamProjectStore> = Layer.effect(
    TeamDocStore,
    Effect.map(TeamProjectStore, (teamProjectStore) => TeamDocStore.makeMemory(teamProjectStore))
  )

  static readonly layerConvex = (config: ConvexAdminClientConfig): Layer.Layer<TeamDocStore> =>
    Layer.sync(TeamDocStore, () => TeamDocStore.makeConvex(ConvexAdminClient.make(config)))

  static readonly layerFromEnv: Layer.Layer<TeamDocStore, never, TeamProjectStore> = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) return TeamDocStore.layerConvex(convex)
      return TeamDocStore.layerMemory
    })
  )
}
