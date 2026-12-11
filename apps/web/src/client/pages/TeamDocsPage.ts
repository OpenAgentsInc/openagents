// Team docs (docs/team-docs/README.md): the list of a team's docs, and one
// doc open for writing. The web app and the desktop and phone shells both
// place this component; the layers behind its queries and commands differ.
//
// The editor owns the text. This page owns the network: it loads the doc,
// hands the editor the steps that arrive, and sends the editor's unsent steps
// one push at a time. Text typed while a push fails stays in the editor and
// is sent again.
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { TEAM_DOC_TITLE_MAX } from "@openagentsinc/shared/team-docs.ts"
import {
  DocEditor,
  type DocEditorEvent,
  DocPage,
  DocShareSheet,
  DocUploadResult,
  DocsList
} from "@openagentsinc/ui/docs"
import { RingGlyph } from "@openagentsinc/ui"
import {
  CreateTeamDocAck,
  CreateTeamDocCommand,
  PushTeamDocStepsAck,
  PushTeamDocStepsCommand,
  TeamDocAccessSchema,
  TeamDocAck,
  TeamDocImageSchema,
  TeamDocQuery,
  TeamDocResult,
  TeamDocStepsQuery,
  TeamDocsListQuery,
  TeamDocsTeamQuery,
  UpdateTeamDocCommand,
  UploadTeamDocImageAck,
  UploadTeamDocImageCommand
} from "../queries/TeamDocsQueries.ts"

/** One `pushSteps` call carries at most this many steps (team-doc-access.ts). */
const PUSH_STEPS_MAX = 200
/** Watch the steps from a newer version once this many have arrived. */
const REWATCH_AFTER = 200
const RETRY_MS = 2000

export const TeamDocsSync = Schema.Literals(["idle", "saving", "offline", "rejected"])
export type TeamDocsSync = typeof TeamDocsSync.Type

export const TeamDocsPageProps = Schema.Struct({
  teamId: Schema.String,
  /** Null shows the list. */
  docId: Schema.NullOr(Schema.String),
  shareOpen: Schema.Boolean
})
export type TeamDocsPageProps = typeof TeamDocsPageProps.Type

const Sendable = Schema.Struct({
  version: Schema.Number,
  steps: Schema.Array(Schema.String),
  clientId: Schema.String
})

export const TeamDocsPageModel = Schema.Struct({
  /** False in a server render, whose results are placeholders: the browser asks again. */
  hydrated: Schema.Boolean,
  creating: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** The snapshot the editor started from, or was last reloaded with. */
  loaded: Schema.NullOr(Schema.Struct({ docJson: Schema.String, version: Schema.Number })),
  loadNonce: Schema.Number,
  refresh: Schema.Number,
  reloading: Schema.Boolean,
  /** The version `stepsSince` is watched from. Negative until the doc loads. */
  watchVersion: Schema.Number,
  ready: Schema.Boolean,
  /** The doc's title as stored. */
  docTitle: Schema.String,
  /** The title being typed, until it is saved. */
  titleDraft: Schema.NullOr(Schema.String),
  /** Who sees the doc, as just chosen, until the doc loads again. */
  share: Schema.NullOr(
    Schema.Struct({ access: TeamDocAccessSchema, memberAccountIds: Schema.Array(Schema.String) })
  ),
  /** The editor's unsent steps. */
  pending: Schema.NullOr(Sendable),
  pushing: Schema.Boolean,
  /** The version the last push was based on. */
  sentVersion: Schema.Number,
  sync: TeamDocsSync,
  uploads: Schema.Array(DocUploadResult),
  /** Images uploaded here, shown before the doc's own list has them. */
  uploadedImages: Schema.Array(TeamDocImageSchema)
})
export type TeamDocsPageModel = typeof TeamDocsPageModel.Type

export const TeamDocsPageMessage = UiSchema.TaggedEnum({
  Hydrated: {},
  ClickedCreate: {},
  SettledCreate: { result: CreateTeamDocAck },
  ClickedOpen: { docId: Schema.String },
  ChangedDoc: { result: Schema.Unknown },
  ChangedSteps: { version: Schema.Number },
  /** A `DocEditorEvent`. It can carry a `File`, so it is not decoded. */
  EditorSaid: { event: Schema.Unknown },
  SettledPush: { result: PushTeamDocStepsAck },
  RetriedPush: {},
  RetriedLoad: {},
  SettledUpload: { result: UploadTeamDocImageAck },
  TypedTitle: { value: Schema.String },
  CommittedTitle: {},
  SettledUpdate: { result: TeamDocAck },
  PickedAccess: { access: TeamDocAccessSchema },
  ToggledMember: { accountId: Schema.String, included: Schema.Boolean },
  ClosedShare: {}
})
export type TeamDocsPageMessage = typeof TeamDocsPageMessage.Type

export const TeamDocsPageEmit = UiSchema.TaggedEnum({
  OpenedDoc: { docId: Schema.String },
  /** What the host's header shows for the open doc. */
  ChangedHeader: { title: Schema.String, sync: TeamDocsSync },
  ClosedShare: {}
})
export type TeamDocsPageEmit = typeof TeamDocsPageEmit.Type

const RetryPushLater = Command.make(
  "openagents/TeamDocsRetryPush",
  { mode: "switch" },
  () => Effect.sleep(`${RETRY_MS} millis`).pipe(Effect.as(TeamDocsPageMessage.RetriedPush()))
)

/** Fires once in a browser. A server render never runs it. */
const hydratedSubscription = Subscription.make(
  "openagents/TeamDocsHydrated",
  Stream.callback<typeof TeamDocsPageMessage.Type>((queue) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") Queue.offerUnsafe(queue, TeamDocsPageMessage.Hydrated())
    })
  )
)

const RetryLoadLater = Command.make(
  "openagents/TeamDocsRetryLoad",
  { mode: "switch" },
  () => Effect.sleep(`${RETRY_MS} millis`).pipe(Effect.as(TeamDocsPageMessage.RetriedLoad()))
)

const shownTitle = (model: TeamDocsPageModel): string => model.titleDraft ?? model.docTitle

const header = (model: TeamDocsPageModel) =>
  TeamDocsPageEmit.ChangedHeader({ title: shownTitle(model), sync: model.sync })

const pushCommand = (teamId: string, docId: string, pending: typeof Sendable.Type) =>
  Command.map(
    PushTeamDocStepsCommand.make({
      teamId,
      docId,
      version: pending.version,
      steps: pending.steps.slice(0, PUSH_STEPS_MAX),
      clientId: pending.clientId
    }),
    (result) => TeamDocsPageMessage.SettledPush({ result })
  )

export const TeamDocsPage = Html.component({
  name: "TeamDocsPage",
  props: TeamDocsPageProps,
  model: TeamDocsPageModel,
  message: TeamDocsPageMessage,
  events: TeamDocsPageEmit,
  queries: {
    list: {
      query: TeamDocsListQuery,
      args: ({ props }) => (props.docId === null ? { teamId: props.teamId, refresh: 0 } : undefined)
    },
    team: {
      query: TeamDocsTeamQuery,
      args: ({ props, model }) => ({ teamId: props.teamId, refresh: model.hydrated ? 1 : 0 })
    },
    doc: {
      query: TeamDocQuery,
      args: ({ props, model }) =>
        props.docId === null ? undefined : { teamId: props.teamId, docId: props.docId, refresh: model.refresh },
      onChange: (result) => TeamDocsPageMessage.ChangedDoc({ result })
    },
    steps: {
      query: TeamDocStepsQuery,
      args: ({ props, model }) =>
        props.docId === null || model.watchVersion < 0
          ? undefined
          : { teamId: props.teamId, docId: props.docId, version: model.watchVersion },
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? TeamDocsPageMessage.ChangedSteps({ version: result.value.version }) : undefined
    }
  }
}).make({
  init: () => ({
    hydrated: false,
    creating: false,
    error: null,
    loaded: null,
    loadNonce: 0,
    refresh: 0,
    reloading: false,
    watchVersion: -1,
    ready: false,
    docTitle: "",
    titleDraft: null,
    share: null,
    pending: null,
    pushing: false,
    sentVersion: -1,
    sync: "idle" as const,
    uploads: [],
    uploadedImages: []
  }),
  subscriptions: () => [hydratedSubscription],
  update: {
    Hydrated: ($) => ($.model.hydrated ? $.model : $.evolve({ hydrated: true, refresh: $.model.refresh + 1 })),

    ClickedCreate: ($) =>
      $.model.creating
        ? $.model
        : $.evolve({ creating: true, error: null }).run(
          Command.map(
            CreateTeamDocCommand.make({
              teamId: $.props.teamId,
              title: "Untitled",
              access: "team",
              memberAccountIds: []
            }),
            (result) => TeamDocsPageMessage.SettledCreate({ result })
          )
        ),

    SettledCreate: ($, { result }) =>
      result._tag === "Created"
        ? $.evolve({ creating: false }).emit(TeamDocsPageEmit.OpenedDoc({ docId: result.docId }))
        : $.evolve({ creating: false, error: result.message }),

    ClickedOpen: ($, { docId }) => $.emit(TeamDocsPageEmit.OpenedDoc({ docId })),

    ChangedDoc: ($, { result }) => {
      const opened = result as AsyncResult.AsyncResult<typeof TeamDocResult.Type, unknown>
      // The server could not be reached: say so, and ask again shortly.
      if (AsyncResult.isFailure(opened) && !opened.waiting) {
        return $.evolve({ sync: "offline" }).run(RetryLoadLater.make({}))
      }
      if (!AsyncResult.isSuccess(opened) || opened.waiting) return $.model
      const doc = opened.value.doc
      if (doc === null) return $.model
      const meta = { docTitle: doc.title, share: null }
      // The first load, or the load a reset asked for: the editor starts from this snapshot.
      if ($.model.loaded === null || $.model.reloading) {
        const next = {
          ...$.model,
          ...meta,
          loaded: { docJson: doc.docJson, version: doc.version },
          loadNonce: $.model.loaded === null ? $.model.loadNonce : $.model.loadNonce + 1,
          reloading: false,
          watchVersion: doc.version,
          pending: null,
          pushing: false,
          sentVersion: -1,
          sync: "idle" as const
        }
        return $.evolve(next).emit(header(next))
      }
      // A load that failed earlier said Offline; this one reached the server.
      const reached = $.model.sync === "offline" && $.model.pending === null
        ? { ...meta, sync: "idle" as const }
        : meta
      const next = { ...$.model, ...reached }
      return $.evolve(reached).emit(header(next))
    },

    ChangedSteps: ($, { version }) =>
      $.model.watchVersion >= 0 && version - $.model.watchVersion >= REWATCH_AFTER && !$.model.reloading
        ? $.evolve({ watchVersion: version })
        : $.model,

    EditorSaid: ($, message) => {
      const event = message.event as DocEditorEvent
      const docId = $.props.docId
      if (docId === null) return $.model
      switch (event._tag) {
        case "Ready":
          return $.evolve({ ready: true })
        case "Settled": {
          const next = { ...$.model, pending: null, sync: "idle" as const }
          return $.evolve({ pending: null, sync: "idle" }).emit(header(next))
        }
        case "Sendable": {
          const pending = { version: event.version, steps: [...event.steps], clientId: event.clientId }
          // One push at a time, and one per version: after a push, the editor's
          // version moves on when the server's steps arrive, and that sends the rest.
          const send = !$.model.pushing &&
            (pending.version !== $.model.sentVersion || $.model.sync === "rejected")
          const sync = $.model.sync === "offline" ? "offline" as const : "saving" as const
          const next = { ...$.model, pending, sync }
          if (!send) return $.evolve({ pending, sync }).emit(header(next))
          return $.evolve({ pending, sync, pushing: true, sentVersion: pending.version })
            .run(pushCommand($.props.teamId, docId, pending))
            .emit(header(next))
        }
        case "NeedsReload":
          return $.model.reloading
            ? $.model
            : $.evolve({ reloading: true, refresh: $.model.refresh + 1 })
        case "MissingImage":
          return $.model.reloading ? $.model : $.evolve({ refresh: $.model.refresh + 1 })
        case "ImageFile":
          return $.run(
            Command.map(
              UploadTeamDocImageCommand.make({
                teamId: $.props.teamId,
                docId,
                uploadId: event.uploadId,
                file: event.file
              }),
              (result) => TeamDocsPageMessage.SettledUpload({ result })
            )
          )
      }
    },

    SettledPush: ($, { result }) => {
      const docId = $.props.docId
      if (docId === null) return $.model
      if (result._tag === "Failed") {
        const next = { ...$.model, pushing: false, sync: "offline" as const }
        return $.evolve({ pushing: false, sync: "offline" }).run(RetryPushLater.make({})).emit(header(next))
      }
      if (result._tag === "Rejected") {
        const next = { ...$.model, pushing: false, sync: "rejected" as const }
        return $.evolve({ pushing: false, sync: "rejected" }).emit(header(next))
      }
      const pending = $.model.pending
      const sync = pending === null ? "idle" as const : "saving" as const
      const next = { ...$.model, pushing: false, sync }
      // The steps this push confirmed may have arrived before its answer did.
      if (pending !== null && pending.version !== $.model.sentVersion) {
        return $.evolve({ pushing: true, sync, sentVersion: pending.version })
          .run(pushCommand($.props.teamId, docId, pending))
          .emit(header(next))
      }
      return $.evolve({ pushing: false, sync }).emit(header(next))
    },

    RetriedLoad: ($) => $.evolve({ refresh: $.model.refresh + 1 }),

    RetriedPush: ($) => {
      const docId = $.props.docId
      const pending = $.model.pending
      if (docId === null || pending === null || $.model.pushing) return $.model
      return $.evolve({ pushing: true, sentVersion: pending.version }).run(
        pushCommand($.props.teamId, docId, pending)
      )
    },

    SettledUpload: ($, { result }) =>
      result._tag === "Uploaded"
        ? $.evolve({
          uploads: [...$.model.uploads, { uploadId: result.uploadId, imageId: result.imageId, url: result.url }],
          uploadedImages: [
            ...$.model.uploadedImages,
            { imageId: result.imageId, url: result.url, mimeType: result.mimeType }
          ]
        })
        : $.evolve({
          uploads: [...$.model.uploads, { uploadId: result.uploadId, imageId: null, url: null }]
        }),

    TypedTitle: ($, { value }) => {
      const titleDraft = value.slice(0, TEAM_DOC_TITLE_MAX)
      const next = { ...$.model, titleDraft }
      return $.evolve({ titleDraft }).emit(header(next))
    },

    CommittedTitle: ($) => {
      const docId = $.props.docId
      const title = $.model.titleDraft?.trim() ?? null
      if (docId === null || title === null) return $.model
      if (title.length === 0 || title === $.model.docTitle) return $.evolve({ titleDraft: null })
      return $.evolve({ titleDraft: title, error: null }).run(
        Command.map(
          UpdateTeamDocCommand.make({ teamId: $.props.teamId, docId, title }),
          (result) => TeamDocsPageMessage.SettledUpdate({ result })
        )
      )
    },

    // The doc loads again, which clears the title draft and the chosen sharing.
    SettledUpdate: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
          refresh: $.model.refresh + 1,
          docTitle: $.model.titleDraft ?? $.model.docTitle,
          titleDraft: null,
          error: null
        })
        : $.evolve({ titleDraft: null, share: null, error: result.message }),

    PickedAccess: ($, { access }) => {
      const docId = $.props.docId
      const doc = AsyncResult.isSuccess($.queries.doc) ? $.queries.doc.value.doc : null
      if (docId === null || doc === null) return $.model
      const memberAccountIds = [...($.model.share?.memberAccountIds ?? doc.memberAccountIds)]
      return $.evolve({ share: { access, memberAccountIds }, error: null }).run(
        Command.map(
          UpdateTeamDocCommand.make({ teamId: $.props.teamId, docId, access }),
          (result) => TeamDocsPageMessage.SettledUpdate({ result })
        )
      )
    },

    ToggledMember: ($, { accountId, included }) => {
      const docId = $.props.docId
      const doc = AsyncResult.isSuccess($.queries.doc) ? $.queries.doc.value.doc : null
      if (docId === null || doc === null) return $.model
      const current = $.model.share?.memberAccountIds ?? doc.memberAccountIds
      const memberAccountIds = included
        ? [...new Set([...current, accountId])]
        : current.filter((id) => id !== accountId)
      return $.evolve({ share: { access: "people", memberAccountIds }, error: null }).run(
        Command.map(
          UpdateTeamDocCommand.make({ teamId: $.props.teamId, docId, access: "people", memberAccountIds }),
          (result) => TeamDocsPageMessage.SettledUpdate({ result })
        )
      )
    },

    ClosedShare: ($) => $.emit(TeamDocsPageEmit.ClosedShare())
  },

  view: (h, model) => {
    const props = h.props
    const team = AsyncResult.isSuccess(h.queries.team) ? h.queries.team.value : { members: [], viewer: false }
    const note = model.error !== null
      ? h.p.class("oa-docs-note").attrs({ role: "alert", "data-tone": "alert", "data-testid": "docs-error" })
        .children(model.error)
      : model.sync === "offline" || model.sync === "rejected"
      ? h.p.class("oa-docs-note").attrs({ role: "status", "data-tone": "alert", "data-testid": "doc-sync-note" })
        .children(model.sync === "offline" ? "Offline" : "Not saved")
      : null

    if (props.docId === null) {
      const list = h.queries.list
      const docs = AsyncResult.isSuccess(list) ? list.value.docs : []
      return h.div.class("oa-docs-screen").attrs({ "data-testid": "team-docs-page", "data-view": "list" }).children(
        DocsList<TeamDocsPageMessage>(h, {
          docs,
          nowMs: Date.now(),
          loading: !AsyncResult.isSuccess(list) && !AsyncResult.isFailure(list),
          canCreate: !team.viewer,
          creating: model.creating,
          onOpen: (docId) => TeamDocsPageMessage.ClickedOpen({ docId }),
          onCreate: TeamDocsPageMessage.ClickedCreate()
        }),
        note
      )
    }

    const opened = h.queries.doc
    const doc = AsyncResult.isSuccess(opened) ? opened.value.doc : null
    const loaded = model.loaded
    if (doc === null || loaded === null) {
      // Not found only once the browser has asked and the server said so.
      const missing = model.hydrated && AsyncResult.isSuccess(opened) && !opened.waiting
      return h.div.class("oa-docs-screen").attrs({ "data-testid": "team-docs-page", "data-view": "doc" }).children(
        h.div.class("oa-doc-column").children(
          missing
            ? h.p.class("oa-docs-list-empty").attrs({ "data-testid": "doc-missing" }).children("Doc not found")
            : RingGlyph(h, { state: "working", size: 12, label: "Loading the doc" })
        ),
        note
      )
    }

    const steps = AsyncResult.isSuccess(h.queries.steps) ? h.queries.steps.value : null
    const images = [
      ...doc.images,
      ...model.uploadedImages.filter((mine) => !doc.images.some((image) => image.imageId === mine.imageId))
    ]
    const title = shownTitle(model)
    const share = model.share ?? { access: doc.access, memberAccountIds: doc.memberAccountIds }
    return h.div.class("oa-docs-screen").attrs({ "data-testid": "team-docs-page", "data-view": "doc" }).children(
      DocPage<TeamDocsPageMessage>(h, {
        title,
        canWrite: doc.canWrite,
        onTitleInput: (value) => TeamDocsPageMessage.TypedTitle({ value }),
        onTitleCommit: TeamDocsPageMessage.CommittedTitle(),
        testId: "doc-page",
        editor: DocEditor<TeamDocsPageMessage>(h, {
          key: `doc-editor-${doc.docId}`,
          docJson: loaded.docJson,
          version: loaded.version,
          loadNonce: model.loadNonce,
          canWrite: doc.canWrite,
          images,
          ...(steps !== null && steps.version >= 0
            ? { remoteVersion: steps.version, remoteSteps: steps.steps }
            : {}),
          uploads: model.uploads,
          ariaLabel: title.length > 0 ? title : "Untitled",
          showStatic: !model.ready,
          testId: "doc-editor",
          onEvent: (event) => TeamDocsPageMessage.EditorSaid({ event })
        })
      }),
      note,
      DocShareSheet<TeamDocsPageMessage>(h, {
        key: "doc-share",
        open: props.shareOpen,
        access: share.access,
        members: team.members,
        memberAccountIds: share.memberAccountIds,
        creatorAccountId: doc.createdByAccountId,
        canWrite: doc.canWrite,
        onClose: TeamDocsPageMessage.ClosedShare(),
        onAccess: (access) => TeamDocsPageMessage.PickedAccess({ access }),
        onMember: (accountId, included) => TeamDocsPageMessage.ToggledMember({ accountId, included })
      })
    )
  }
})
