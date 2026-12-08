// The real `TeamDocsApi` (docs/team-docs/README.md), one per team.
//
// It always has the REST routes under `/api/teams/:id/docs`. With a live
// Convex connection it watches the list and a doc's steps through `teamDocs:*`
// and sends edits there. Without one it polls the REST routes every two
// seconds, so two people still see each other's edits, a little later.
import {
  TeamDocRejectedError,
  type TeamDocCreateArgs,
  type TeamDocPushArgs,
  type TeamDocUpdateArgs,
  type TeamDocsApi,
  type TeamDocsTeam
} from "@openagentsinc/ui/docs"
import type {
  TeamDocDetail,
  TeamDocImage,
  TeamDocPushResult,
  TeamDocStepsSince,
  TeamDocSummary
} from "@openagentsinc/shared/team-docs.ts"

export const TEAM_DOCS_POLL_MS = 2000

/** One REST call. Rejects only when the server could not be reached. */
export type TeamDocsRest = (
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: Record<string, unknown>
) => Promise<{ readonly status: number; readonly data: unknown }>

/** The `teamDocs:*` functions over a live connection. Each rejects like `TeamDocsApi` does. */
export interface TeamDocsLive {
  readonly watchList: (
    teamId: string,
    onDocs: (docs: unknown) => void,
    onError: (error: unknown) => void
  ) => () => void
  readonly watchSteps: (
    docId: string,
    version: number,
    onSteps: (steps: unknown) => void,
    onError: (error: unknown) => void
  ) => () => void
  readonly get: (docId: string) => Promise<unknown>
  readonly pushSteps: (args: TeamDocPushArgs) => Promise<unknown>
  readonly create: (args: TeamDocCreateArgs) => Promise<unknown>
  readonly update: (args: TeamDocUpdateArgs) => Promise<unknown>
  /** Uploads the bytes to storage and attaches them. */
  readonly uploadImage: (args: { readonly docId: string; readonly file: Blob }) => Promise<unknown>
}

export interface RemoteTeamDocsOptions {
  readonly teamId: string
  readonly rest: TeamDocsRest
  /** The live connection, or null to poll. Asked on every call. */
  readonly live?: (() => Promise<TeamDocsLive | null>) | undefined
  readonly pollMs?: number | undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined)

const text = (value: unknown, key: string): string | null => {
  const found = field(value, key)
  return typeof found === "string" ? found : null
}

const summaryOf = (raw: unknown): TeamDocSummary | null => {
  const docId = text(raw, "docId")
  const teamId = text(raw, "teamId")
  const title = text(raw, "title")
  const access = field(raw, "access")
  const updatedMs = field(raw, "updatedMs")
  if (docId === null || teamId === null || title === null) return null
  if (access !== "team" && access !== "people") return null
  return {
    docId,
    teamId,
    title,
    access,
    updatedMs: typeof updatedMs === "number" ? updatedMs : 0,
    updatedByName: text(raw, "updatedByName")
  }
}

const listOf = (raw: unknown): ReadonlyArray<TeamDocSummary> => {
  const rows = Array.isArray(raw) ? raw : field(raw, "docs")
  return Array.isArray(rows)
    ? rows.flatMap((row) => {
      const summary = summaryOf(row)
      return summary === null ? [] : [summary]
    })
    : []
}

const imagesOf = (raw: unknown): ReadonlyArray<TeamDocImage> =>
  Array.isArray(raw)
    ? raw.flatMap((image) => {
      const imageId = text(image, "imageId")
      const url = text(image, "url")
      return imageId === null || url === null
        ? []
        : [{ imageId, url, mimeType: text(image, "mimeType") ?? "" }]
    })
    : []

const detailOf = (raw: unknown): TeamDocDetail | null => {
  const doc = isRecord(raw) && "doc" in raw ? raw["doc"] : raw
  const summary = summaryOf(doc)
  const docJson = text(doc, "docJson")
  const version = field(doc, "version")
  if (summary === null || docJson === null || typeof version !== "number") return null
  const members = field(doc, "memberAccountIds")
  return {
    ...summary,
    memberAccountIds: Array.isArray(members) ? members.filter((id): id is string => typeof id === "string") : [],
    docJson,
    version,
    canWrite: field(doc, "canWrite") === true,
    archived: field(doc, "archived") === true,
    createdByAccountId: text(doc, "createdByAccountId") ?? "",
    images: imagesOf(field(doc, "images"))
  }
}

const stepsOf = (raw: unknown): TeamDocStepsSince | null => {
  const version = field(raw, "version")
  const steps = field(raw, "steps")
  if (typeof version !== "number" || !Array.isArray(steps)) return null
  return {
    version,
    steps: steps.flatMap((step) => {
      const stepVersion = field(step, "version")
      const stepJson = text(step, "stepJson")
      return typeof stepVersion !== "number" || stepJson === null
        ? []
        : [{
          version: stepVersion,
          stepJson,
          clientId: text(step, "clientId") ?? "",
          ...(field(step, "actorKind") === "human" || field(step, "actorKind") === "agent"
            ? { actorKind: field(step, "actorKind") as "human" | "agent" }
            : {}),
          ...(text(step, "actorLabel") !== null ? { actorLabel: text(step, "actorLabel")! } : {}),
          ...(text(step, "agentRunId") !== null ? { agentRunId: text(step, "agentRunId")! } : {})
        }]
    })
  }
}

const pushOf = (raw: unknown, fallbackVersion: number): TeamDocPushResult => {
  const version = field(raw, "version")
  return { ok: field(raw, "ok") === true, version: typeof version === "number" ? version : fallbackVersion }
}

const teamOf = (raw: unknown): TeamDocsTeam => {
  const members = field(raw, "members")
  return {
    members: Array.isArray(members)
      ? members.flatMap((member) => {
        const accountId = text(member, "accountId")
        if (accountId === null || accountId.length === 0) return []
        const displayName = text(member, "displayName")?.trim() ?? ""
        const email = text(member, "email") ?? ""
        return [{ accountId, name: displayName.length > 0 ? displayName : email.length > 0 ? email : accountId }]
      })
      : [],
    viewer: field(raw, "currentUserRole") === "viewer"
  }
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)))
  }
  return btoa(binary)
}

/** A REST answer the caller cannot fix by sending again. */
const refused = (status: number): boolean => status >= 400 && status < 500 && status !== 408 && status !== 429

const errorText = (data: unknown, fallback: string): string => {
  const error = text(data, "error")
  return error !== null && error.trim().length > 0 ? error : fallback
}

/**
 * Calls `read` now and every `pollMs`, and `emit` when the answer changes.
 * While `read` fails or has no answer (the server is busy or unreachable), the
 * wait doubles, up to four times `pollMs`.
 */
const poll = <A>(
  pollMs: number,
  read: () => Promise<A | null>,
  emit: (value: A) => void,
  same: (a: A, b: A) => boolean,
  onError?: ((error: unknown) => void) | undefined
): () => void => {
  let stopped = false
  let last: A | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let wait = pollMs
  const tick = async (): Promise<void> => {
    try {
      const value = await read()
      if (stopped) return
      wait = value === null ? Math.min(wait * 2, pollMs * 4) : pollMs
      if (value !== null && (last === null || !same(last, value))) {
        last = value
        emit(value)
      }
    } catch (error) {
      wait = Math.min(wait * 2, pollMs * 4)
      if (!stopped) onError?.(error)
    }
    if (!stopped) timer = setTimeout(() => void tick(), wait)
  }
  void tick()
  return () => {
    stopped = true
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * Starts a live watch when there is a connection and a poll when there is
 * not. If the live watch fails, it polls from then on.
 */
const watchLiveOrPoll = (
  live: RemoteTeamDocsOptions["live"],
  startLive: (found: TeamDocsLive, onError: (error: unknown) => void) => () => void,
  startPoll: () => () => void
): () => void => {
  let stopped = false
  let stop: () => void = () => {}
  const fallBack = (): void => {
    stop()
    if (!stopped) stop = startPoll()
  }
  void (live === undefined ? Promise.resolve(null) : live().catch(() => null)).then((found) => {
    if (stopped) return
    stop = found === null ? startPoll() : startLive(found, fallBack)
  })
  return () => {
    stopped = true
    stop()
  }
}

const OA_V2_PREFIX = "oa_v2:"
const isCipher = (v: string | null | undefined): boolean =>
  typeof v === "string" && v.startsWith(OA_V2_PREFIX)

export const createRemoteTeamDocsApi = (options: RemoteTeamDocsOptions): TeamDocsApi => {
  const { rest, teamId } = options
  const pollMs = options.pollMs ?? TEAM_DOCS_POLL_MS
  const base = `/api/teams/${encodeURIComponent(teamId)}/docs`
  const docPath = (docId: string, tail?: string): string =>
    `${base}/${encodeURIComponent(docId)}${tail !== undefined ? `/${tail}` : ""}`
  const live = async (): Promise<TeamDocsLive | null> =>
    options.live === undefined ? null : await options.live().catch(() => null)

  const restGet = async (docId: string): Promise<TeamDocDetail | null> => {
    const res = await rest("GET", docPath(docId))
    if (res.status === 404) return null
    if (res.status !== 200) throw new Error(errorText(res.data, "Couldn't load the doc."))
    return detailOf(res.data)
  }

  return {
    watchList: (_teamId, onDocs, onError) =>
      watchLiveOrPoll(
        options.live,
        (found, failed) =>
          found.watchList(
            teamId,
            (raw) => {
              const parsed = listOf(raw)
              if (parsed.some((d) => isCipher(d.title))) {
                void rest("GET", base)
                  .then((res) => {
                    if (res.status === 200) onDocs(listOf(res.data))
                  })
                  .catch(() => {})
                return
              }
              onDocs(parsed)
            },
            failed
          ),
        () =>
          poll(
            pollMs,
            async () => {
              const res = await rest("GET", base)
              return res.status === 200 ? listOf(res.data) : null
            },
            onDocs,
            (a, b) => JSON.stringify(a) === JSON.stringify(b),
            onError
          )
      ),

    get: async (docId) => {
      const found = await live()
      if (found === null) return restGet(docId)
      try {
        const det = detailOf(await found.get(docId))
        if (det === null || isCipher(det.title) || isCipher(det.docJson)) {
          return restGet(docId)
        }
        return det
      } catch {
        return restGet(docId)
      }
    },

    watchSteps: (docId, version, onSteps, onError) =>
      watchLiveOrPoll(
        options.live,
        (found, failed) =>
          found.watchSteps(
            docId,
            version,
            (raw) => {
              const batch = stepsOf(raw)
              if (batch === null) return
              if (batch.steps.some((s) => isCipher(s.stepJson))) {
                void rest("GET", `${docPath(docId, "steps")}?since=${version}`)
                  .then((res) => {
                    if (res.status === 200) {
                      const hydrated = stepsOf(res.data)
                      if (hydrated !== null) onSteps(hydrated)
                    }
                  })
                  .catch(() => {})
                return
              }
              onSteps(batch)
            },
            failed
          ),
        () =>
          poll(
            pollMs,
            async () => {
              const res = await rest("GET", `${docPath(docId, "steps")}?since=${version}`)
              return res.status === 200 ? stepsOf(res.data) : null
            },
            onSteps,
            (a, b) => a.version === b.version && a.steps.length === b.steps.length,
            onError
          )
      ),

    pushSteps: async (args) => {
      const res = await rest("POST", docPath(args.docId, "steps"), {
        version: args.version,
        steps: [...args.steps],
        clientId: args.clientId
      })
      if (res.status === 200) return pushOf(res.data, args.version)
      if (refused(res.status)) throw new TeamDocRejectedError(errorText(res.data, "Not saved"))
      throw new Error(errorText(res.data, "Offline"))
    },

    create: async (args) => {
      const res = await rest("POST", base, {
        title: args.title,
        access: args.access,
        memberAccountIds: [...args.memberAccountIds]
      })
      if (res.status !== 201 && res.status !== 200) {
        throw new Error(errorText(res.data, "Couldn't create the doc."))
      }
      const docId = text(res.data, "docId")
      if (docId === null || docId.length === 0) {
        throw new Error(errorText(res.data, "Couldn't create the doc."))
      }
      return { docId }
    },

    update: async ({ docId, ...patch }) => {
      const res = await rest("PATCH", docPath(docId), {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.access !== undefined ? { access: patch.access } : {}),
        ...(patch.memberAccountIds !== undefined
          ? { memberAccountIds: [...patch.memberAccountIds] }
          : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {})
      })
      if (res.status !== 200) throw new Error(errorText(res.data, "Couldn't save the change."))
      return { ok: true }
    },

    uploadImage: async ({ docId, file }) => {
      const found = await live()
      const raw = found !== null
        ? await found.uploadImage({ docId, file })
        : await (async () => {
          const res = await rest("POST", docPath(docId, "images"), {
            mimeType: file.type,
            dataBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer()))
          })
          if (res.status !== 201 && res.status !== 200) throw new Error(errorText(res.data, "Couldn't upload."))
          return res.data
        })()
      const imageId = text(raw, "imageId")
      const url = text(raw, "url")
      if (imageId === null || url === null) throw new Error("Couldn't upload.")
      return { imageId, url, mimeType: file.type }
    },

    team: async () => {
      const res = await rest("GET", `/api/teams/${encodeURIComponent(teamId)}`)
      return res.status === 200 ? teamOf(res.data) : { members: [], viewer: false }
    }
  }
}

/** One API per team, made on first use. */
export const teamDocsApiByTeam = (
  make: (teamId: string) => TeamDocsApi
): (teamId: string) => TeamDocsApi => {
  const made = new Map<string, TeamDocsApi>()
  return (teamId) => {
    const found = made.get(teamId)
    if (found !== undefined) return found
    const api = make(teamId)
    made.set(teamId, api)
    return api
  }
}

/** The browser's REST: same-origin fetch with the session cookie. */
export const fetchTeamDocsRest: TeamDocsRest = async (method, path, body) => {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
  })
  let data: unknown = null
  try {
    data = await res.json()
  } catch {
    data = null
  }
  return { status: res.status, data }
}
