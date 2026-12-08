/**
 * Team docs for the HTTP server (docs/team-docs/README.md, #14512).
 *
 * Convex mode calls the `teamDocs:*Internal` functions and seals `title`,
 * `docJson`, and `teamDocSteps.stepJson` under `VaultCryptoV2` (`oa_v2:` Cloud
 * KMS / Enterprise Team CMEK) with atomic optimistic-concurrency CAS (`commitEncryptedStepsInternal`).
 * Memory mode enforces the exact same ACL, ProseMirror step diff/apply, and
 * optional KMS/CMEK encryption rules in-process for deterministic tests.
 */
import { randomUUID } from "node:crypto"
import { Data, Context, Effect, Layer } from "effect"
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
import {
  EncryptionKeyService,
  type EncryptionKeyServiceApi
} from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope, type VaultCryptoError } from "./crypto/VaultCryptoV2.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "./TeamProjectStore.ts"

export class TeamDocStoreError extends Data.TaggedError("TeamDocStoreError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 500) {
    super({ message, status })
  }
}

export interface TeamDocStoreOptions {
  readonly encryptionService?: EncryptionKeyServiceApi | null | undefined
  readonly encryptAtRest?: boolean | undefined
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

export interface RawStoredTeamDocInspection {
  readonly docId: string
  readonly teamId: string
  readonly title: string
  readonly docJson: string
  readonly steps: ReadonlyArray<{ readonly version: number; readonly stepJson: string }>
  readonly encrypted: boolean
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
  readonly getRawStoredDocForInspection?: (
    docId: string
  ) => Effect.Effect<RawStoredTeamDocInspection | null>
}

const notFound = () => new TeamDocStoreError("Doc not found.", 404)
const invalid = (reason: string) => new TeamDocStoreError(reason, 400)
const denied = (reason: string) => new TeamDocStoreError(reason, 403)
const mapCryptoError = (err: VaultCryptoError): TeamDocStoreError =>
  new TeamDocStoreError(err.message, err.status)

const encryptDocField = (
  opts: TeamDocStoreOptions | undefined,
  params: {
    readonly tableName: "teamDocs" | "teamDocSteps"
    readonly teamId: string
    readonly recordId: string
    readonly subPurpose: "title" | "doc_json" | "step_json"
    readonly plaintext: string
  }
): Effect.Effect<{ readonly encrypted: boolean; readonly value: string }, TeamDocStoreError> => {
  const enc = opts?.encryptionService
  if (!enc || params.plaintext.length === 0 || isVaultCryptoV2Envelope(params.plaintext)) {
    return Effect.succeed({ encrypted: false, value: params.plaintext })
  }
  if (params.subPurpose === "step_json" && params.plaintext === TEAM_DOC_RESET_STEP) {
    return Effect.succeed({ encrypted: false, value: params.plaintext })
  }
  return enc
    .encryptRecordString({
      tableName: params.tableName,
      tenantScope: "team",
      tenantId: params.teamId,
      teamId: params.teamId,
      recordId: params.recordId,
      plaintext: params.plaintext,
      subPurpose: params.subPurpose,
      ...(opts?.encryptAtRest !== undefined ? { forceEncrypt: opts.encryptAtRest } : {})
    })
    .pipe(
      Effect.map((r) => ({ encrypted: r.encrypted, value: r.value })),
      Effect.mapError(mapCryptoError)
    )
}

const decryptDocField = (
  opts: TeamDocStoreOptions | undefined,
  params: {
    readonly tableName: "teamDocs" | "teamDocSteps"
    readonly teamId: string
    readonly recordId: string
    readonly subPurpose: "title" | "doc_json" | "step_json"
    readonly stored: string
  }
): Effect.Effect<string, TeamDocStoreError> => {
  if (!isVaultCryptoV2Envelope(params.stored)) {
    return Effect.succeed(params.stored)
  }
  const enc = opts?.encryptionService
  if (!enc) {
    return Effect.fail(
      new TeamDocStoreError("Encrypted team document requires EncryptionKeyService.", 503)
    )
  }
  return enc
    .decryptRecordString({
      tableName: params.tableName,
      tenantScope: "team",
      tenantId: params.teamId,
      teamId: params.teamId,
      recordId: params.recordId,
      stored: params.stored,
      subPurpose: params.subPurpose
    })
    .pipe(Effect.mapError(mapCryptoError))
}

const validatePlainDocJson = (docJson: string): Effect.Effect<string, TeamDocStoreError> =>
  Effect.gen(function*() {
    if (teamDocJsonByteLength(docJson) > TEAM_DOC_JSON_MAX_BYTES) {
      return yield* Effect.fail(invalid("The doc is too large."))
    }
    const normalized = yield* Effect.try({
      try: () => JSON.stringify(parseTeamDocJson(docJson).toJSON()),
      catch: () => invalid("The content is not a valid doc.")
    })
    if (teamDocJsonByteLength(normalized) > TEAM_DOC_JSON_MAX_BYTES) {
      return yield* Effect.fail(invalid("The doc is too large."))
    }
    return normalized
  })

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
  static readonly makeMemory = (
    teamProjectStore: TeamProjectStoreApi,
    options?: TeamDocStoreOptions
  ): TeamDocStoreApi => {
    const docs = new Map<string, MemoryDoc>()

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

    const hydrateSummary = (
      doc: MemoryDoc,
      names: ReadonlyMap<string, string>
    ): Effect.Effect<TeamDocSummary, TeamDocStoreError> =>
      decryptDocField(options, {
        tableName: "teamDocs",
        teamId: doc.teamId,
        recordId: doc.docId,
        subPurpose: "title",
        stored: doc.title
      }).pipe(
        Effect.map((title) => ({
          docId: doc.docId,
          teamId: doc.teamId,
          title,
          access: doc.access,
          updatedMs: doc.updatedMs,
          updatedByName: names.get(doc.updatedByAccountId) ?? null
        }))
      )

    const touch = (doc: MemoryDoc, accountId: string) => {
      doc.updatedMs = Math.max(Date.now(), doc.updatedMs + 1)
      doc.updatedByAccountId = accountId
    }

    const pruneSteps = (doc: MemoryDoc) => {
      const cutoff = doc.version - TEAM_DOC_STEPS_KEPT
      if (cutoff > 0) doc.steps = doc.steps.filter((step) => step.version > cutoff)
    }

    const pushStepsImpl = (
      accountId: string,
      docId: string,
      input: PushTeamDocStepsInput
    ): Effect.Effect<TeamDocPushResult, TeamDocStoreError> =>
      Effect.gen(function*() {
        const { doc } = yield* requireWritable(accountId, docId)
        if (input.steps.length > TEAM_DOC_STEPS_PER_PUSH_MAX) {
          return yield* Effect.fail(
            invalid(`Send at most ${TEAM_DOC_STEPS_PER_PUSH_MAX} steps at a time.`)
          )
        }
        if (input.version !== doc.version) return { ok: false, version: doc.version }
        if (input.steps.length === 0) return { ok: true, version: doc.version }
        const currentPlainDoc = yield* decryptDocField(options, {
          tableName: "teamDocs",
          teamId: doc.teamId,
          recordId: doc.docId,
          subPurpose: "doc_json",
          stored: doc.docJson
        })
        const applied = applyTeamDocSteps(currentPlainDoc, input.steps)
        if (!applied.ok) {
          return yield* Effect.fail(invalid(`The change does not apply: ${applied.reason}`))
        }
        if (teamDocJsonByteLength(applied.docJson) > TEAM_DOC_JSON_MAX_BYTES) {
          return yield* Effect.fail(invalid("The doc is too large."))
        }
        const actorLabel = input.actorLabel?.trim()
        const agentRunId = input.agentRunId?.trim()
        const encNextDoc = yield* encryptDocField(options, {
          tableName: "teamDocs",
          teamId: doc.teamId,
          recordId: doc.docId,
          subPurpose: "doc_json",
          plaintext: applied.docJson
        })
        let nextVer = doc.version
        const newSteps: Array<TeamDocStep> = []
        for (const stepJson of input.steps) {
          nextVer += 1
          const encStep = yield* encryptDocField(options, {
            tableName: "teamDocSteps",
            teamId: doc.teamId,
            recordId: `${doc.docId}:${nextVer}`,
            subPurpose: "step_json",
            plaintext: stepJson
          })
          newSteps.push({
            version: nextVer,
            stepJson: encStep.value,
            clientId: input.clientId,
            ...(input.actorKind !== undefined ? { actorKind: input.actorKind } : {}),
            ...(actorLabel !== undefined && actorLabel.length > 0 ? { actorLabel } : {}),
            ...(agentRunId !== undefined && agentRunId.length > 0 ? { agentRunId } : {})
          })
        }
        doc.version = nextVer
        doc.steps.push(...newSteps)
        doc.docJson = encNextDoc.value
        touch(doc, accountId)
        pruneSteps(doc)
        return { ok: true, version: doc.version }
      })

    return TeamDocStore.of({
      mode: "memory",

      list: (accountId, teamId) =>
        Effect.gen(function*() {
          const team = yield* teamView(accountId, teamId)
          if (team === null) return []
          const candidates = Array.from(docs.values())
            .filter(
              (doc) =>
                doc.teamId === teamId &&
                !doc.archived &&
                teamDocPermission(doc, accountId, team.role).canRead
            )
            .sort((a, b) => b.updatedMs - a.updatedMs)
          return yield* Effect.forEach(candidates, (doc) => hydrateSummary(doc, team.names))
        }),

      get: (accountId, docId) =>
        Effect.gen(function*() {
          const found = yield* visible(accountId, docId)
          if (found === null) return null
          const { doc } = found
          const [sum, plainDocJson] = yield* Effect.all([
            hydrateSummary(doc, found.team.names),
            decryptDocField(options, {
              tableName: "teamDocs",
              teamId: doc.teamId,
              recordId: doc.docId,
              subPurpose: "doc_json",
              stored: doc.docJson
            })
          ])
          return {
            ...sum,
            memberAccountIds: doc.memberAccountIds,
            docJson: plainDocJson,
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
          if (!complete) {
            return {
              version: doc.version,
              steps: [{ version: doc.version, stepJson: TEAM_DOC_RESET_STEP, clientId: "" }]
            }
          }
          const decSteps = yield* Effect.forEach(steps, (step) =>
            decryptDocField(options, {
              tableName: "teamDocSteps",
              teamId: doc.teamId,
              recordId: `${doc.docId}:${step.version}`,
              subPurpose: "step_json",
              stored: step.stepJson
            }).pipe(Effect.map((stepJson) => ({ ...step, stepJson })))
          )
          return { version: doc.version, steps: decSteps }
        }),

      pushSteps: pushStepsImpl,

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
          const plainDocJson =
            input.docJson === undefined ? EMPTY_TEAM_DOC_JSON : yield* validatePlainDocJson(input.docJson)
          const now = Date.now()
          const docId = `doc_${randomUUID().replace(/-/g, "")}`
          const [encTitle, encDoc] = yield* Effect.all([
            encryptDocField(options, {
              tableName: "teamDocs",
              teamId,
              recordId: docId,
              subPurpose: "title",
              plaintext: title
            }),
            encryptDocField(options, {
              tableName: "teamDocs",
              teamId,
              recordId: docId,
              subPurpose: "doc_json",
              plaintext: plainDocJson
            })
          ])
          docs.set(docId, {
            docId,
            teamId,
            title: encTitle.value,
            access: input.access,
            memberAccountIds,
            docJson: encDoc.value,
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
          let storedTitle = doc.title
          if (input.title !== undefined) {
            const clean = normalizeTeamDocTitle(input.title)
            if (clean === null) return yield* Effect.fail(invalid("A title must be 1 to 120 characters."))
            const enc = yield* encryptDocField(options, {
              tableName: "teamDocs",
              teamId: doc.teamId,
              recordId: doc.docId,
              subPurpose: "title",
              plaintext: clean
            })
            storedTitle = enc.value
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
          doc.title = storedTitle
          doc.access = access
          doc.memberAccountIds = memberAccountIds
          if (input.archived !== undefined) doc.archived = input.archived
          touch(doc, accountId)
          return { ok: true }
        }),

      replaceContent: (accountId, docId, docJson) =>
        Effect.gen(function*() {
          const { doc } = yield* requireWritable(accountId, docId)
          const checked = yield* validatePlainDocJson(docJson)
          const encDoc = yield* encryptDocField(options, {
            tableName: "teamDocs",
            teamId: doc.teamId,
            recordId: doc.docId,
            subPurpose: "doc_json",
            plaintext: checked
          })
          doc.version += 1
          doc.steps.push({ version: doc.version, stepJson: TEAM_DOC_RESET_STEP, clientId: "" })
          doc.docJson = encDoc.value
          touch(doc, accountId)
          pruneSteps(doc)
          return { ok: true, version: doc.version }
        }),

      applyEdit: (accountId, docId, input) =>
        Effect.gen(function*() {
          const { doc } = yield* requireWritable(accountId, docId)
          const checked = yield* validatePlainDocJson(input.docJson)
          const currentPlainDoc = yield* decryptDocField(options, {
            tableName: "teamDocs",
            teamId: doc.teamId,
            recordId: doc.docId,
            subPurpose: "doc_json",
            stored: doc.docJson
          })
          const steps = yield* Effect.try({
            try: () => diffTeamDocToSteps(currentPlainDoc, checked),
            catch: () => invalid("Could not compute document edit steps.")
          })
          if (steps.length === 0) return { ok: true, version: doc.version, stepsApplied: 0 }
          const pushed = yield* pushStepsImpl(accountId, docId, {
            version: doc.version,
            steps,
            clientId: (input.clientId ?? "agent").trim() || "agent",
            actorKind: input.actorKind ?? "agent",
            actorLabel: input.actorLabel,
            agentRunId: input.agentRunId
          })
          return { ok: pushed.ok, version: pushed.version, stepsApplied: pushed.ok ? steps.length : 0 }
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
        }),

      getRawStoredDocForInspection: (docId) =>
        Effect.sync(() => {
          const doc = docs.get(docId)
          if (!doc) return null
          return {
            docId: doc.docId,
            teamId: doc.teamId,
            title: doc.title,
            docJson: doc.docJson,
            steps: doc.steps.map((s) => ({ version: s.version, stepJson: s.stepJson })),
            encrypted:
              isVaultCryptoV2Envelope(doc.title) ||
              isVaultCryptoV2Envelope(doc.docJson) ||
              doc.steps.some((s) => isVaultCryptoV2Envelope(s.stepJson))
          }
        })
    })
  }

  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: TeamDocStoreOptions
  ): TeamDocStoreApi => {
    const getRawDetail = (accountId: string, docId: string) =>
      client
        .query<TeamDocDetail | null>("teamDocs:getInternal", { accountId, docId })
        .pipe(Effect.mapError(mapConvexError))

    const hydrateDetail = (raw: TeamDocDetail): Effect.Effect<TeamDocDetail, TeamDocStoreError> =>
      Effect.all([
        decryptDocField(options, {
          tableName: "teamDocs",
          teamId: raw.teamId,
          recordId: raw.docId,
          subPurpose: "title",
          stored: raw.title
        }),
        decryptDocField(options, {
          tableName: "teamDocs",
          teamId: raw.teamId,
          recordId: raw.docId,
          subPurpose: "doc_json",
          stored: raw.docJson
        })
      ]).pipe(Effect.map(([title, docJson]) => ({ ...raw, title, docJson })))

    const pushStepsConvex = (
      accountId: string,
      docId: string,
      input: PushTeamDocStepsInput
    ): Effect.Effect<TeamDocPushResult, TeamDocStoreError> => {
      if (!options?.encryptionService) {
        return client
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
          .pipe(Effect.mapError(mapConvexError))
      }
      return Effect.gen(function*() {
        if (input.steps.length > TEAM_DOC_STEPS_PER_PUSH_MAX) {
          return yield* Effect.fail(
            invalid(`Send at most ${TEAM_DOC_STEPS_PER_PUSH_MAX} steps at a time.`)
          )
        }
        const rawDoc = yield* getRawDetail(accountId, docId)
        if (!rawDoc) return yield* Effect.fail(notFound())
        if (!rawDoc.canWrite) return yield* Effect.fail(denied("Viewers cannot change docs."))
        if (input.version !== rawDoc.version) {
          return { ok: false, version: rawDoc.version }
        }
        if (input.steps.length === 0) {
          return { ok: true, version: rawDoc.version }
        }
        const currentPlainDoc = yield* decryptDocField(options, {
          tableName: "teamDocs",
          teamId: rawDoc.teamId,
          recordId: rawDoc.docId,
          subPurpose: "doc_json",
          stored: rawDoc.docJson
        })
        const applied = applyTeamDocSteps(currentPlainDoc, input.steps)
        if (!applied.ok) {
          return yield* Effect.fail(invalid(`The change does not apply: ${applied.reason}`))
        }
        if (teamDocJsonByteLength(applied.docJson) > TEAM_DOC_JSON_MAX_BYTES) {
          return yield* Effect.fail(invalid("The doc is too large."))
        }
        const encDoc = yield* encryptDocField(options, {
          tableName: "teamDocs",
          teamId: rawDoc.teamId,
          recordId: rawDoc.docId,
          subPurpose: "doc_json",
          plaintext: applied.docJson
        })
        let nextVer = rawDoc.version
        const encryptedSteps: Array<string> = []
        for (const stepJson of input.steps) {
          nextVer += 1
          const encStep = yield* encryptDocField(options, {
            tableName: "teamDocSteps",
            teamId: rawDoc.teamId,
            recordId: `${rawDoc.docId}:${nextVer}`,
            subPurpose: "step_json",
            plaintext: stepJson
          })
          encryptedSteps.push(encStep.value)
        }
        return yield* client
          .mutation<TeamDocPushResult>("teamDocs:commitEncryptedStepsInternal", {
            accountId,
            docId,
            expectedVersion: input.version,
            newDocJson: encDoc.value,
            encryptedSteps,
            clientId: input.clientId,
            ...(input.actorKind !== undefined ? { actorKind: input.actorKind } : {}),
            ...(input.actorLabel !== undefined ? { actorLabel: input.actorLabel } : {}),
            ...(input.agentRunId !== undefined ? { agentRunId: input.agentRunId } : {})
          })
          .pipe(Effect.mapError(mapConvexError))
      })
    }

    return TeamDocStore.of({
      mode: "convex",

      list: (accountId, teamId) =>
        client
          .query<ReadonlyArray<TeamDocSummary>>("teamDocs:listInternal", { accountId, teamId })
          .pipe(
            Effect.mapError(mapConvexError),
            Effect.flatMap((rows) =>
              Effect.forEach(
                rows,
                (row) =>
                  decryptDocField(options, {
                    tableName: "teamDocs",
                    teamId: row.teamId,
                    recordId: row.docId,
                    subPurpose: "title",
                    stored: row.title
                  }).pipe(Effect.map((title) => ({ ...row, title }))),
                { concurrency: 16 }
              )
            )
          ),

      get: (accountId, docId) =>
        getRawDetail(accountId, docId).pipe(
          Effect.flatMap((raw) => (raw === null ? Effect.succeed(null) : hydrateDetail(raw)))
        ),

      stepsSince: (accountId, docId, version) =>
        Effect.gen(function*() {
          const res = yield* client
            .query<TeamDocStepsSince>("teamDocs:stepsSinceInternal", { accountId, docId, version })
            .pipe(Effect.mapError(mapConvexError))
          if (
            res.steps.length === 0 ||
            !res.steps.some((s) => isVaultCryptoV2Envelope(s.stepJson))
          ) {
            return res
          }
          const rawDoc = yield* getRawDetail(accountId, docId)
          if (!rawDoc) return yield* Effect.fail(notFound())
          const steps = yield* Effect.forEach(
            res.steps,
            (step) =>
              decryptDocField(options, {
                tableName: "teamDocSteps",
                teamId: rawDoc.teamId,
                recordId: `${docId}:${step.version}`,
                subPurpose: "step_json",
                stored: step.stepJson
              }).pipe(Effect.map((stepJson) => ({ ...step, stepJson }))),
            { concurrency: 16 }
          )
          return { version: res.version, steps }
        }),

      pushSteps: pushStepsConvex,

      create: (accountId, teamId, input) =>
        Effect.gen(function*() {
          const cleanTitle = normalizeTeamDocTitle(input.title)
          if (cleanTitle === null) {
            return yield* Effect.fail(invalid("A title must be 1 to 120 characters."))
          }
          const plainDocJson =
            input.docJson === undefined ? EMPTY_TEAM_DOC_JSON : yield* validatePlainDocJson(input.docJson)
          const docId = `doc_${randomUUID().replace(/-/g, "")}`
          const [encTitle, encDoc] = yield* Effect.all([
            encryptDocField(options, {
              tableName: "teamDocs",
              teamId,
              recordId: docId,
              subPurpose: "title",
              plaintext: cleanTitle
            }),
            encryptDocField(options, {
              tableName: "teamDocs",
              teamId,
              recordId: docId,
              subPurpose: "doc_json",
              plaintext: plainDocJson
            })
          ])
          return yield* client
            .mutation<{ readonly docId: string }>("teamDocs:createInternal", {
              accountId,
              teamId,
              docId,
              title: encTitle.value,
              access: input.access,
              memberAccountIds: input.memberAccountIds,
              docJson: encDoc.value
            })
            .pipe(Effect.mapError(mapConvexError))
        }),

      update: (accountId, docId, input) =>
        Effect.gen(function*() {
          let storedTitle: string | undefined = undefined
          if (input.title !== undefined) {
            const clean = normalizeTeamDocTitle(input.title)
            if (clean === null) {
              return yield* Effect.fail(invalid("A title must be 1 to 120 characters."))
            }
            if (options?.encryptionService) {
              const rawDoc = yield* getRawDetail(accountId, docId)
              if (!rawDoc) return yield* Effect.fail(notFound())
              const enc = yield* encryptDocField(options, {
                tableName: "teamDocs",
                teamId: rawDoc.teamId,
                recordId: docId,
                subPurpose: "title",
                plaintext: clean
              })
              storedTitle = enc.value
            } else {
              storedTitle = clean
            }
          }
          return yield* client
            .mutation<{ readonly ok: boolean }>("teamDocs:updateInternal", {
              accountId,
              docId,
              ...(storedTitle !== undefined ? { title: storedTitle } : {}),
              access: input.access,
              memberAccountIds: input.memberAccountIds,
              archived: input.archived
            })
            .pipe(Effect.mapError(mapConvexError))
        }),

      replaceContent: (accountId, docId, docJson) =>
        Effect.gen(function*() {
          const checked = yield* validatePlainDocJson(docJson)
          let payload = checked
          if (options?.encryptionService) {
            const rawDoc = yield* getRawDetail(accountId, docId)
            if (!rawDoc) return yield* Effect.fail(notFound())
            const enc = yield* encryptDocField(options, {
              tableName: "teamDocs",
              teamId: rawDoc.teamId,
              recordId: docId,
              subPurpose: "doc_json",
              plaintext: checked
            })
            payload = enc.value
          }
          return yield* client
            .mutation<TeamDocPushResult>("teamDocs:replaceContentInternal", {
              accountId,
              docId,
              docJson: payload
            })
            .pipe(Effect.mapError(mapConvexError))
        }),

      applyEdit: (accountId, docId, input) => {
        if (!options?.encryptionService) {
          return client
            .mutation<TeamDocApplyEditResult>("teamDocs:applyEditInternal", {
              accountId,
              docId,
              docJson: input.docJson,
              ...(input.clientId !== undefined ? { clientId: input.clientId } : {}),
              ...(input.actorKind !== undefined ? { actorKind: input.actorKind } : {}),
              ...(input.actorLabel !== undefined ? { actorLabel: input.actorLabel } : {}),
              ...(input.agentRunId !== undefined ? { agentRunId: input.agentRunId } : {})
            })
            .pipe(Effect.mapError(mapConvexError))
        }
        return Effect.gen(function*() {
          const checked = yield* validatePlainDocJson(input.docJson)
          const rawDoc = yield* getRawDetail(accountId, docId)
          if (!rawDoc) return yield* Effect.fail(notFound())
          if (!rawDoc.canWrite) return yield* Effect.fail(denied("Viewers cannot change docs."))
          const currentPlainDoc = yield* decryptDocField(options, {
            tableName: "teamDocs",
            teamId: rawDoc.teamId,
            recordId: docId,
            subPurpose: "doc_json",
            stored: rawDoc.docJson
          })
          const steps = yield* Effect.try({
            try: () => diffTeamDocToSteps(currentPlainDoc, checked),
            catch: () => invalid("Could not compute document edit steps.")
          })
          if (steps.length === 0) {
            return { ok: true, version: rawDoc.version, stepsApplied: 0 }
          }
          const pushed = yield* pushStepsConvex(accountId, docId, {
            version: rawDoc.version,
            steps,
            clientId: (input.clientId ?? "agent").trim() || "agent",
            actorKind: input.actorKind ?? "agent",
            actorLabel: input.actorLabel,
            agentRunId: input.agentRunId
          })
          return {
            ok: pushed.ok,
            version: pushed.version,
            stepsApplied: pushed.ok ? steps.length : 0
          }
        })
      },

      addImage: (accountId, docId, upload) =>
        Effect.gen(function*() {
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
  }

  static readonly layerMemory: Layer.Layer<TeamDocStore, never, TeamProjectStore> = Layer.effect(
    TeamDocStore,
    Effect.gen(function*() {
      const teamProjectStore = yield* TeamProjectStore
      const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
      return TeamDocStore.makeMemory(teamProjectStore, {
        encryptionService: encOpt._tag === "Some" ? encOpt.value : null
      })
    })
  )

  static readonly layerConvex = (
    config: ConvexAdminClientConfig,
    options?: TeamDocStoreOptions
  ): Layer.Layer<TeamDocStore> =>
    Layer.effect(
      TeamDocStore,
      Effect.gen(function*() {
        const encOpt = yield* Effect.serviceOption(EncryptionKeyService)
        return TeamDocStore.makeConvex(ConvexAdminClient.make(config), {
          ...options,
          encryptionService:
            options?.encryptionService !== undefined
              ? options.encryptionService
              : encOpt._tag === "Some"
                ? encOpt.value
                : null
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<TeamDocStore, never, TeamProjectStore> = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) return TeamDocStore.layerConvex(convex)
      return TeamDocStore.layerMemory
    })
  )
}
