import { Data } from "effect"
/**
 * The client's view of team docs (docs/team-docs/README.md).
 *
 * The doc screens talk to this one interface. The web app backs it with
 * Convex, the desktop and phone shells with their live connection and REST,
 * and stories and tests with `createMemoryTeamDocsApi`.
 */
import {
  EMPTY_TEAM_DOC_JSON,
  TEAM_DOC_IMAGE_MAX_BYTES,
  TEAM_DOC_RESET_STEP,
  TEAM_DOC_TITLE_MAX,
  isTeamDocImageMimeType,
  type TeamDocAccess,
  type TeamDocDetail,
  type TeamDocImage,
  type TeamDocPushResult,
  type TeamDocStep,
  type TeamDocStepsSince,
  type TeamDocSummary
} from "@openagentsinc/shared/team-docs.ts"
import { applyTeamDocSteps, parseTeamDocJson } from "@openagentsinc/shared/team-doc-schema.ts"

export interface TeamDocCreateArgs {
  readonly teamId: string
  readonly title: string
  readonly access: TeamDocAccess
  readonly memberAccountIds: ReadonlyArray<string>
}

export interface TeamDocUpdateArgs {
  readonly docId: string
  readonly title?: string | undefined
  readonly access?: TeamDocAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly archived?: boolean | undefined
}

export interface TeamDocPushArgs {
  readonly docId: string
  readonly version: number
  readonly steps: ReadonlyArray<string>
  readonly clientId: string
}

export type TeamDocsUnwatch = () => void

/**
 * The server refused a change and sending it again would not help: the doc
 * was archived, the person lost write access, or the change is not valid.
 */
export class TeamDocRejectedError extends Data.TaggedError("TeamDocRejectedError")<{
  readonly message: string
}> {
  constructor(message = "") {
    super({ message })
  }
}

/** Who a doc can be shared with, and whether this person may write in the team. */
export interface TeamDocsTeam {
  readonly members: ReadonlyArray<{ readonly accountId: string; readonly name: string }>
  /** True when this person's team role is viewer. */
  readonly viewer: boolean
}

export interface TeamDocsApi {
  /** Calls `onDocs` now and after every change to the team's docs. */
  readonly watchList: (
    teamId: string,
    onDocs: (docs: ReadonlyArray<TeamDocSummary>) => void,
    onError?: (error: unknown) => void
  ) => TeamDocsUnwatch
  readonly get: (docId: string) => Promise<TeamDocDetail | null>
  /** Calls `onSteps` with every step after `version`, now and as steps arrive. */
  readonly watchSteps: (
    docId: string,
    version: number,
    onSteps: (steps: TeamDocStepsSince) => void,
    onError?: (error: unknown) => void
  ) => TeamDocsUnwatch
  /**
   * `ok: false` means the version was stale. Rejects with `TeamDocRejectedError`
   * when the server refused the steps, and with anything else when it can't be reached.
   */
  readonly pushSteps: (args: TeamDocPushArgs) => Promise<TeamDocPushResult>
  readonly create: (args: TeamDocCreateArgs) => Promise<{ readonly docId: string }>
  readonly update: (args: TeamDocUpdateArgs) => Promise<{ readonly ok: boolean }>
  readonly uploadImage: (args: { readonly docId: string; readonly file: Blob }) => Promise<TeamDocImage>
  /** The team's members, for the share sheet. */
  readonly team: (teamId: string) => Promise<TeamDocsTeam>
}

// ---------------------------------------------------------------------------
// In-memory authority: stories, tests and local review
// ---------------------------------------------------------------------------

interface MemoryDoc {
  docId: string
  teamId: string
  title: string
  access: TeamDocAccess
  memberAccountIds: Array<string>
  docJson: string
  version: number
  archived: boolean
  createdByAccountId: string
  updatedByName: string | null
  updatedMs: number
  steps: Array<TeamDocStep>
  images: Array<TeamDocImage>
}

interface MemoryState {
  seq: number
  docs: Record<string, MemoryDoc>
}

/** The part of `Storage` the shared authority needs. */
export interface MemoryTeamDocsStorage {
  readonly getItem: (key: string) => string | null
  readonly setItem: (key: string, value: string) => void
}

export interface MemoryTeamDocsOptions {
  /** The account this client acts as. */
  readonly accountId?: string | undefined
  readonly accountName?: string | undefined
  /** Team role of this client. A viewer can't write. */
  readonly viewer?: boolean | undefined
  readonly now?: (() => number) | undefined
  /**
   * Keeps the authority in `storage` under `storageKey`, so two windows of one
   * origin edit the same docs. Call `refresh()` when the other window writes.
   */
  readonly storage?: MemoryTeamDocsStorage | undefined
  readonly storageKey?: string | undefined
}

export interface MemoryTeamDocsApi extends TeamDocsApi {
  /** A second client of the same authority, as another account. */
  readonly as: (options: Pick<MemoryTeamDocsOptions, "accountId" | "accountName" | "viewer">) => MemoryTeamDocsApi
  /** While offline, `pushSteps` rejects and watchers hear nothing. */
  readonly setOffline: (offline: boolean) => void
  /** Replaces a doc's content, as an agent does. Clients reload. */
  readonly replaceContent: (docId: string, docJson: string) => { readonly ok: boolean; readonly version: number }
  /** Adds a doc with content, for fixtures. */
  readonly seed: (doc: {
    readonly docId: string
    readonly teamId: string
    readonly title: string
    readonly docJson?: string | undefined
    readonly access?: TeamDocAccess | undefined
    readonly memberAccountIds?: ReadonlyArray<string> | undefined
    readonly updatedByName?: string | null | undefined
    readonly updatedMs?: number | undefined
    readonly images?: ReadonlyArray<TeamDocImage> | undefined
  }) => void
  /** Re-reads shared storage and tells every watcher. */
  readonly refresh: () => void
  /** Sets the members the share sheet offers. */
  readonly setMembers: (members: TeamDocsTeam["members"]) => void
}

interface MemoryCore {
  state: MemoryState
  offline: boolean
  readonly listeners: Set<() => void>
  readonly now: () => number
  readonly storage: MemoryTeamDocsStorage | undefined
  readonly storageKey: string
  members: TeamDocsTeam["members"]
}

const loadState = (core: MemoryCore): MemoryState => {
  if (core.storage === undefined) return core.state
  try {
    const raw = core.storage.getItem(core.storageKey)
    if (raw !== null) core.state = JSON.parse(raw) as MemoryState
  } catch {
    // Keep what is in memory.
  }
  return core.state
}

const saveState = (core: MemoryCore): void => {
  if (core.storage !== undefined) {
    try {
      core.storage.setItem(core.storageKey, JSON.stringify(core.state))
    } catch {
      // A full store keeps the in-memory copy.
    }
  }
  for (const listener of [...core.listeners]) listener()
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)))
  }
  return btoa(binary)
}

const makeClient = (
  core: MemoryCore,
  who: { readonly accountId: string; readonly accountName: string; readonly viewer: boolean }
): MemoryTeamDocsApi => {
  const canSee = (doc: MemoryDoc): boolean =>
    doc.access === "team" || doc.memberAccountIds.includes(who.accountId)
  const visible = (docId: string): MemoryDoc | null => {
    const doc = loadState(core).docs[docId]
    return doc !== undefined && canSee(doc) ? doc : null
  }
  const summary = (doc: MemoryDoc): TeamDocSummary => ({
    docId: doc.docId,
    teamId: doc.teamId,
    title: doc.title,
    access: doc.access,
    updatedMs: doc.updatedMs,
    updatedByName: doc.updatedByName
  })
  const listOf = (teamId: string): ReadonlyArray<TeamDocSummary> =>
    Object.values(loadState(core).docs)
      .filter((doc) => doc.teamId === teamId && !doc.archived && canSee(doc))
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .map(summary)
  const touch = (doc: MemoryDoc): void => {
    doc.updatedMs = core.now()
    doc.updatedByName = who.accountName
  }
  const watch = (emit: () => void): TeamDocsUnwatch => {
    const listener = () => {
      if (!core.offline) emit()
    }
    core.listeners.add(listener)
    queueMicrotask(listener)
    return () => {
      core.listeners.delete(listener)
    }
  }

  return {
    watchList: (teamId, onDocs) => {
      let last = ""
      return watch(() => {
        const docs = listOf(teamId)
        const signature = JSON.stringify(docs)
        if (signature === last) return
        last = signature
        onDocs(docs)
      })
    },
    get: async (docId) => {
      const doc = visible(docId)
      if (doc === null) return null
      return {
        ...summary(doc),
        memberAccountIds: [...doc.memberAccountIds],
        docJson: doc.docJson,
        version: doc.version,
        canWrite: !who.viewer,
        archived: doc.archived,
        createdByAccountId: doc.createdByAccountId,
        images: [...doc.images]
      }
    },
    watchSteps: (docId, version, onSteps) => {
      let lastVersion = -1
      return watch(() => {
        const doc = visible(docId)
        if (doc === null || doc.version === lastVersion) return
        lastVersion = doc.version
        onSteps({ version: doc.version, steps: doc.steps.filter((step) => step.version > version) })
      })
    },
    pushSteps: async ({ docId, version, steps, clientId }) => {
      if (core.offline) throw new Error("offline")
      const doc = visible(docId)
      if (doc === null || who.viewer) throw new Error("not found")
      if (version !== doc.version) return { ok: false, version: doc.version }
      const applied = applyTeamDocSteps(doc.docJson, steps)
      if (!applied.ok) throw new Error(applied.reason)
      doc.docJson = applied.docJson
      for (const stepJson of steps) {
        doc.version += 1
        doc.steps.push({ version: doc.version, stepJson, clientId })
      }
      touch(doc)
      saveState(core)
      return { ok: true, version: doc.version }
    },
    create: async ({ teamId, title, access, memberAccountIds }) => {
      if (core.offline) throw new Error("offline")
      const state = loadState(core)
      state.seq += 1
      const docId = `doc_${state.seq.toString(36).padStart(4, "0")}`
      state.docs[docId] = {
        docId,
        teamId,
        title: title.trim().slice(0, TEAM_DOC_TITLE_MAX) || "Untitled",
        access,
        memberAccountIds: [...new Set([who.accountId, ...memberAccountIds])],
        docJson: EMPTY_TEAM_DOC_JSON,
        version: 0,
        archived: false,
        createdByAccountId: who.accountId,
        updatedByName: who.accountName,
        updatedMs: core.now(),
        steps: [],
        images: []
      }
      saveState(core)
      return { docId }
    },
    update: async ({ docId, title, access, memberAccountIds, archived }) => {
      if (core.offline) throw new Error("offline")
      const doc = visible(docId)
      if (doc === null || who.viewer) return { ok: false }
      if (title !== undefined) {
        const clean = title.trim().slice(0, TEAM_DOC_TITLE_MAX)
        if (clean.length === 0) return { ok: false }
        doc.title = clean
      }
      if (access !== undefined) doc.access = access
      if (memberAccountIds !== undefined) {
        doc.memberAccountIds = [...new Set([doc.createdByAccountId, ...memberAccountIds])]
      }
      if (archived !== undefined) doc.archived = archived
      touch(doc)
      saveState(core)
      return { ok: true }
    },
    uploadImage: async ({ docId, file }) => {
      if (core.offline) throw new Error("offline")
      if (!isTeamDocImageMimeType(file.type)) throw new Error("Use a PNG, JPEG, WebP or GIF image.")
      if (file.size > TEAM_DOC_IMAGE_MAX_BYTES) throw new Error("Images can be 10 MB at most.")
      const bytes = new Uint8Array(await file.arrayBuffer())
      const state = loadState(core)
      const doc = state.docs[docId]
      if (doc === undefined || !canSee(doc) || who.viewer) throw new Error("not found")
      state.seq += 1
      const image: TeamDocImage = {
        imageId: `img_${state.seq.toString(36).padStart(4, "0")}`,
        url: `data:${file.type};base64,${bytesToBase64(bytes)}`,
        mimeType: file.type
      }
      doc.images.push(image)
      saveState(core)
      return image
    },
    team: async () => ({
      members: core.members.some((member) => member.accountId === who.accountId)
        ? core.members
        : [{ accountId: who.accountId, name: who.accountName }, ...core.members],
      viewer: who.viewer
    }),
    setMembers: (members) => {
      core.members = members
    },
    as: (next) =>
      makeClient(core, {
        accountId: next.accountId ?? who.accountId,
        accountName: next.accountName ?? who.accountName,
        viewer: next.viewer === true
      }),
    setOffline: (offline) => {
      core.offline = offline
      if (!offline) for (const listener of [...core.listeners]) listener()
    },
    replaceContent: (docId, docJson) => {
      const doc = loadState(core).docs[docId]
      if (doc === undefined) return { ok: false, version: 0 }
      doc.docJson = JSON.stringify(parseTeamDocJson(docJson).toJSON())
      doc.version += 1
      doc.steps.push({ version: doc.version, stepJson: TEAM_DOC_RESET_STEP, clientId: "server" })
      touch(doc)
      saveState(core)
      return { ok: true, version: doc.version }
    },
    seed: (doc) => {
      const state = loadState(core)
      if (state.docs[doc.docId] !== undefined) return
      state.docs[doc.docId] = {
        docId: doc.docId,
        teamId: doc.teamId,
        title: doc.title,
        access: doc.access ?? "team",
        memberAccountIds: [...(doc.memberAccountIds ?? [who.accountId])],
        docJson: doc.docJson ?? EMPTY_TEAM_DOC_JSON,
        version: 0,
        archived: false,
        createdByAccountId: who.accountId,
        updatedByName: doc.updatedByName === undefined ? who.accountName : doc.updatedByName,
        updatedMs: doc.updatedMs ?? core.now(),
        steps: [],
        images: [...(doc.images ?? [])]
      }
      saveState(core)
    },
    refresh: () => {
      loadState(core)
      for (const listener of [...core.listeners]) listener()
    }
  }
}

/** A whole docs backend in memory: the same checks and versions as the server. */
export const createMemoryTeamDocsApi = (options?: MemoryTeamDocsOptions): MemoryTeamDocsApi => {
  const core: MemoryCore = {
    state: { seq: 0, docs: {} },
    offline: false,
    listeners: new Set(),
    now: options?.now ?? (() => Date.now()),
    storage: options?.storage,
    storageKey: options?.storageKey ?? "oa.teamDocs.memory",
    members: []
  }
  return makeClient(core, {
    accountId: options?.accountId ?? "acct_you",
    accountName: options?.accountName ?? "You",
    viewer: options?.viewer === true
  })
}
