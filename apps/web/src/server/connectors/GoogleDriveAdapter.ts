import { Data, Effect } from "effect"
import { serverFetchCompat } from "../http/effectHttp.ts"
import type {
  BrowsableResourceItem,
  DriveFileSummary,
  GoogleDriveResourceFilter
} from "@openagentsinc/shared/scoped-connectors.ts"

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"
const FOLDER_MIME = "application/vnd.google-apps.folder"
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_JAIL_DEPTH = 32

export type GoogleDriveErrorCode =
  | "invalid_input"
  | "forbidden_outside_mount"
  | "not_found"
  | "file_too_large"
  | "sync_conflict"
  | "upstream_error"

export class GoogleDriveError extends Data.TaggedError("GoogleDriveError")<{
  readonly status: number
  readonly code: GoogleDriveErrorCode
  readonly message: string
}> {
  constructor(message: string, status = 500, code: GoogleDriveErrorCode = "upstream_error") {
    super({ message, status, code })
  }
}

export interface GoogleDriveFetchFn {
  (input: string | URL, init?: RequestInit): Promise<Response>
}

interface RawDriveFile {
  readonly id?: string
  readonly name?: string
  readonly mimeType?: string
  readonly size?: string | number
  readonly modifiedTime?: string
  readonly md5Checksum?: string
  readonly webViewLink?: string
  readonly parents?: ReadonlyArray<string>
  readonly driveId?: string
  readonly trashed?: boolean
}

const mapDriveFile = (raw: RawDriveFile): DriveFileSummary => {
  const mimeType = typeof raw.mimeType === "string" ? raw.mimeType : "application/octet-stream"
  const parsedSize =
    typeof raw.size === "number"
      ? raw.size
      : typeof raw.size === "string" && raw.size.trim().length > 0
        ? Number.parseInt(raw.size, 10)
        : undefined
  return {
    id: String(raw.id ?? ""),
    name: String(raw.name ?? "Untitled"),
    mimeType,
    ...(parsedSize !== undefined && Number.isFinite(parsedSize) ? { size: parsedSize } : {}),
    ...(typeof raw.modifiedTime === "string" ? { modifiedTime: raw.modifiedTime } : {}),
    ...(typeof raw.md5Checksum === "string" ? { md5Checksum: raw.md5Checksum } : {}),
    ...(typeof raw.webViewLink === "string" ? { webViewLink: raw.webViewLink } : {}),
    parents: Array.isArray(raw.parents) ? raw.parents.map(String) : [],
    ...(typeof raw.driveId === "string" ? { driveId: raw.driveId } : {}),
    ...(typeof raw.trashed === "boolean" ? { trashed: raw.trashed } : {}),
    isFolder: mimeType === FOLDER_MIME
  }
}

const escapeDriveQueryString = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")

const resolveExportMime = (
  googleMime: string,
  requested?: string
): { readonly exportMime: string; readonly isExport: boolean } => {
  if (requested && requested.trim().length > 0) {
    return { exportMime: requested.trim(), isExport: googleMime.startsWith("application/vnd.google-apps.") }
  }
  switch (googleMime) {
    case "application/vnd.google-apps.document":
      return { exportMime: "text/markdown", isExport: true }
    case "application/vnd.google-apps.spreadsheet":
      return { exportMime: "text/csv", isExport: true }
    case "application/vnd.google-apps.presentation":
      return { exportMime: "text/plain", isExport: true }
    case "application/vnd.google-apps.drawing":
      return { exportMime: "image/svg+xml", isExport: true }
    default:
      return { exportMime: googleMime, isExport: false }
  }
}

const FILE_FIELDS = "id,name,mimeType,size,modifiedTime,md5Checksum,webViewLink,parents,driveId,trashed"

export interface GoogleDriveAdapterApi {
  readonly browseFolders: (
    accessToken: string,
    opts?: {
      readonly parentId?: string | undefined
      readonly driveId?: string | undefined
      readonly query?: string | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<ReadonlyArray<BrowsableResourceItem>, GoogleDriveError>

  readonly verifyInFolderJail: (
    accessToken: string,
    fileId: string,
    filter: GoogleDriveResourceFilter
  ) => Effect.Effect<DriveFileSummary, GoogleDriveError>

  readonly listFiles: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    opts?: {
      readonly folderId?: string | undefined
      readonly pageToken?: string | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<
    { readonly files: ReadonlyArray<DriveFileSummary>; readonly nextPageToken?: string | undefined },
    GoogleDriveError
  >

  readonly searchFiles: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    opts: {
      readonly query: string
      readonly mimeType?: string | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<ReadonlyArray<DriveFileSummary>, GoogleDriveError>

  readonly getFileMetadata: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    fileId: string
  ) => Effect.Effect<DriveFileSummary, GoogleDriveError>

  readonly readFile: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    fileId: string,
    opts?: { readonly exportFormat?: string | undefined }
  ) => Effect.Effect<
    {
      readonly file: DriveFileSummary
      readonly content: string
      readonly encoding: "utf8" | "base64"
      readonly contentType: string
      readonly byteLength: number
    },
    GoogleDriveError
  >

  readonly createOrUpdateFile: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    input: {
      readonly parentFolderId?: string | undefined
      readonly fileId?: string | undefined
      readonly name: string
      readonly content: string
      readonly mimeType?: string | undefined
      readonly expectedModifiedTime?: string | undefined
    }
  ) => Effect.Effect<DriveFileSummary, GoogleDriveError>

  readonly createFolder: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    input: {
      readonly parentFolderId?: string | undefined
      readonly name: string
    }
  ) => Effect.Effect<DriveFileSummary, GoogleDriveError>

  readonly trashFile: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    fileId: string
  ) => Effect.Effect<{ readonly fileId: string; readonly trashed: boolean }, GoogleDriveError>

  readonly syncFolder: (
    accessToken: string,
    filter: GoogleDriveResourceFilter,
    opts?: { readonly cursor?: string | undefined; readonly maxFiles?: number | undefined }
  ) => Effect.Effect<
    {
      readonly files: ReadonlyArray<{
        readonly file: DriveFileSummary
        readonly relativePath: string
        readonly deleted: boolean
      }>
      readonly nextCursor: string
    },
    GoogleDriveError
  >
}

export const makeGoogleDriveAdapter = (
  fetchFn: GoogleDriveFetchFn = (input, init) => serverFetchCompat(input, init)
): GoogleDriveAdapterApi => {
  const driveJson = <T>(
    accessToken: string,
    url: string,
    init?: RequestInit
  ): Effect.Effect<T, GoogleDriveError> =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(url, {
          ...init,
          headers: {
            authorization: `Bearer ${accessToken}`,
            ...(init?.headers ?? {})
          }
        })
        if (!res.ok) {
          const bodyText = await res.text().catch(() => "")
          if (res.status === 404) {
            throw new GoogleDriveError(`Google Drive resource not found.`, 404, "not_found")
          }
          if (res.status === 401 || res.status === 403) {
            throw new GoogleDriveError(
              `Google Drive API authorization failed (HTTP ${res.status}). ${bodyText.slice(0, 200)}`.trim(),
              res.status,
              "upstream_error"
            )
          }
          throw new GoogleDriveError(
            `Google Drive API error (HTTP ${res.status}). ${bodyText.slice(0, 200)}`.trim(),
            res.status,
            "upstream_error"
          )
        }
        return (await res.json()) as T
      },
      catch: (err) =>
        err instanceof GoogleDriveError
          ? err
          : new GoogleDriveError(
              `Google Drive network error: ${err instanceof Error ? err.message : String(err)}`,
              502,
              "upstream_error"
            )
    })

  const fetchFileRaw = (
    accessToken: string,
    fileId: string
  ): Effect.Effect<DriveFileSummary, GoogleDriveError> => {
    const cleanId = fileId.trim()
    if (cleanId.length === 0) {
      return Effect.fail(new GoogleDriveError("fileId is required.", 400, "invalid_input"))
    }
    const url = new URL(`${DRIVE_API_BASE}/files/${encodeURIComponent(cleanId)}`)
    url.searchParams.set("fields", FILE_FIELDS)
    url.searchParams.set("supportsAllDrives", "true")
    return driveJson<RawDriveFile>(accessToken, url.toString()).pipe(Effect.map(mapDriveFile))
  }

  /**
   * Walks the Google Drive `parents` chain upward to prove `fileId` lives inside
   * `filter.rootFolderId`. Fails closed with `403 forbidden_outside_mount` otherwise.
   */
  const verifyInFolderJail = (
    accessToken: string,
    fileId: string,
    filter: GoogleDriveResourceFilter
  ): Effect.Effect<DriveFileSummary, GoogleDriveError> =>
    Effect.gen(function*() {
      const targetRoot = filter.rootFolderId.trim()
      const file = yield* fetchFileRaw(accessToken, fileId)
      if (targetRoot.toLowerCase() === "root") {
        return file
      }
      if (file.id === targetRoot) {
        return file
      }
      if (!filter.includeSubfolders) {
        if (file.parents.includes(targetRoot)) {
          return file
        }
        return yield* Effect.fail(
          new GoogleDriveError(
            `File "${file.id}" is outside the mounted Google Drive folder "${targetRoot}".`,
            403,
            "forbidden_outside_mount"
          )
        )
      }

      const visited = new Set<string>([file.id])
      let frontier = [...file.parents]
      let depth = 0
      while (frontier.length > 0 && depth < MAX_JAIL_DEPTH) {
        depth += 1
        const nextFrontier: Array<string> = []
        for (const parentId of frontier) {
          if (parentId === targetRoot) {
            return file
          }
          if (visited.has(parentId)) continue
          visited.add(parentId)
          const parentMeta = yield* fetchFileRaw(accessToken, parentId).pipe(
            Effect.catch(() => Effect.succeed(null))
          )
          if (parentMeta) {
            for (const gp of parentMeta.parents) {
              if (!visited.has(gp)) nextFrontier.push(gp)
            }
          }
        }
        frontier = nextFrontier
      }

      return yield* Effect.fail(
        new GoogleDriveError(
          `File "${file.id}" is outside the mounted Google Drive folder "${targetRoot}".`,
          403,
          "forbidden_outside_mount"
        )
      )
    })

  const browseFolders: GoogleDriveAdapterApi["browseFolders"] = (accessToken, opts) =>
    Effect.gen(function*() {
      const limit = Math.max(1, Math.min(opts?.limit ?? 50, 100))
      const results: Array<BrowsableResourceItem> = []

      // At the top level (no parentId and no driveId), include Shared Drives first.
      if (!opts?.parentId && !opts?.driveId && !opts?.query) {
        const drivesUrl = new URL(`${DRIVE_API_BASE}/drives`)
        drivesUrl.searchParams.set("pageSize", "25")
        const drivesRes = yield* driveJson<{
          readonly drives?: ReadonlyArray<{ readonly id: string; readonly name: string }>
        }>(accessToken, drivesUrl.toString()).pipe(
          Effect.catch(() => Effect.succeed({ drives: [] }))
        )
        for (const d of drivesRes.drives ?? []) {
          results.push({
            id: d.id,
            name: d.name,
            kind: "drive",
            driveId: d.id,
            hasChildren: true
          })
        }
      }

      const url = new URL(`${DRIVE_API_BASE}/files`)
      const clauses: Array<string> = [`mimeType = '${FOLDER_MIME}'`, "trashed = false"]
      if (opts?.query && opts.query.trim().length > 0) {
        clauses.push(`name contains '${escapeDriveQueryString(opts.query.trim())}'`)
      } else if (opts?.parentId && opts.parentId.trim().length > 0) {
        clauses.push(`'${escapeDriveQueryString(opts.parentId.trim())}' in parents`)
      } else if (opts?.driveId && opts.driveId.trim().length > 0) {
        clauses.push(`'${escapeDriveQueryString(opts.driveId.trim())}' in parents`)
      } else {
        clauses.push("'root' in parents")
      }

      url.searchParams.set("q", clauses.join(" and "))
      url.searchParams.set("pageSize", String(limit))
      url.searchParams.set("orderBy", "name")
      url.searchParams.set("fields", `files(${FILE_FIELDS})`)
      url.searchParams.set("supportsAllDrives", "true")
      url.searchParams.set("includeItemsFromAllDrives", "true")
      if (opts?.driveId && opts.driveId.trim().length > 0) {
        url.searchParams.set("corpora", "drive")
        url.searchParams.set("driveId", opts.driveId.trim())
      }

      const filesRes = yield* driveJson<{ readonly files?: ReadonlyArray<RawDriveFile> }>(
        accessToken,
        url.toString()
      )
      for (const raw of filesRes.files ?? []) {
        const mapped = mapDriveFile(raw)
        results.push({
          id: mapped.id,
          name: mapped.name,
          kind: "folder",
          ...(mapped.parents[0] ? { parentId: mapped.parents[0] } : {}),
          ...(mapped.driveId ? { driveId: mapped.driveId } : {}),
          mimeType: mapped.mimeType,
          ...(mapped.modifiedTime ? { modifiedTime: mapped.modifiedTime } : {}),
          ...(mapped.webViewLink ? { webViewLink: mapped.webViewLink } : {}),
          hasChildren: true
        })
      }

      return results
    })

  const listFiles: GoogleDriveAdapterApi["listFiles"] = (accessToken, filter, opts) =>
    Effect.gen(function*() {
      const targetFolderId = (opts?.folderId ?? filter.rootFolderId).trim()
      if (targetFolderId !== filter.rootFolderId.trim()) {
        yield* verifyInFolderJail(accessToken, targetFolderId, filter)
      }
      const limit = Math.max(1, Math.min(opts?.limit ?? 50, 200))
      const url = new URL(`${DRIVE_API_BASE}/files`)
      url.searchParams.set(
        "q",
        `'${escapeDriveQueryString(targetFolderId)}' in parents and trashed = false`
      )
      url.searchParams.set("pageSize", String(limit))
      url.searchParams.set("orderBy", "folder,name")
      url.searchParams.set("fields", `nextPageToken,files(${FILE_FIELDS})`)
      url.searchParams.set("supportsAllDrives", "true")
      url.searchParams.set("includeItemsFromAllDrives", "true")
      if (filter.driveId) {
        url.searchParams.set("corpora", "drive")
        url.searchParams.set("driveId", filter.driveId)
      }
      if (opts?.pageToken) {
        url.searchParams.set("pageToken", opts.pageToken)
      }
      const res = yield* driveJson<{
        readonly files?: ReadonlyArray<RawDriveFile>
        readonly nextPageToken?: string
      }>(accessToken, url.toString())

      return {
        files: (res.files ?? []).map(mapDriveFile),
        ...(res.nextPageToken ? { nextPageToken: res.nextPageToken } : {})
      }
    })

  const searchFiles: GoogleDriveAdapterApi["searchFiles"] = (accessToken, filter, opts) =>
    Effect.gen(function*() {
      const q = opts.query.trim()
      if (q.length === 0) {
        return yield* Effect.fail(new GoogleDriveError("Search query is required.", 400, "invalid_input"))
      }
      const limit = Math.max(1, Math.min(opts.limit ?? 25, 100))
      const clauses = [
        "trashed = false",
        `(name contains '${escapeDriveQueryString(q)}' or fullText contains '${escapeDriveQueryString(q)}')`
      ]
      if (!filter.includeSubfolders) {
        clauses.push(`'${escapeDriveQueryString(filter.rootFolderId.trim())}' in parents`)
      }
      if (opts.mimeType && opts.mimeType.trim().length > 0) {
        clauses.push(`mimeType = '${escapeDriveQueryString(opts.mimeType.trim())}'`)
      }

      const url = new URL(`${DRIVE_API_BASE}/files`)
      url.searchParams.set("q", clauses.join(" and "))
      url.searchParams.set("pageSize", String(Math.min(limit * 2, 100)))
      url.searchParams.set("fields", `files(${FILE_FIELDS})`)
      url.searchParams.set("supportsAllDrives", "true")
      url.searchParams.set("includeItemsFromAllDrives", "true")
      if (filter.driveId) {
        url.searchParams.set("corpora", "drive")
        url.searchParams.set("driveId", filter.driveId)
      }

      const res = yield* driveJson<{ readonly files?: ReadonlyArray<RawDriveFile> }>(
        accessToken,
        url.toString()
      )
      const candidates = (res.files ?? []).map(mapDriveFile)
      const jailed: Array<DriveFileSummary> = []
      for (const candidate of candidates) {
        if (jailed.length >= limit) break
        const verified = yield* verifyInFolderJail(accessToken, candidate.id, filter).pipe(
          Effect.catch(() => Effect.succeed(null))
        )
        if (verified) jailed.push(verified)
      }
      return jailed
    })

  const getFileMetadata: GoogleDriveAdapterApi["getFileMetadata"] = (
    accessToken,
    filter,
    fileId
  ) => verifyInFolderJail(accessToken, fileId, filter)

  const readFile: GoogleDriveAdapterApi["readFile"] = (accessToken, filter, fileId, opts) =>
    Effect.gen(function*() {
      const file = yield* verifyInFolderJail(accessToken, fileId, filter)
      if (file.isFolder) {
        return yield* Effect.fail(
          new GoogleDriveError(`"${file.name}" is a folder; use drive_list_files instead.`, 400, "invalid_input")
        )
      }
      const maxBytes = filter.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
      if (file.size !== undefined && file.size > maxBytes) {
        return yield* Effect.fail(
          new GoogleDriveError(
            `File "${file.name}" (${file.size} bytes) exceeds mount limit (${maxBytes} bytes).`,
            413,
            "file_too_large"
          )
        )
      }

      const { exportMime, isExport } = resolveExportMime(file.mimeType, opts?.exportFormat)
      const url = isExport
        ? `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(exportMime)}`
        : `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`

      const result = yield* Effect.tryPromise({
        try: async () => {
          const res = await fetchFn(url, {
            headers: { authorization: `Bearer ${accessToken}` }
          })
          if (!res.ok) {
            const body = await res.text().catch(() => "")
            throw new GoogleDriveError(
              `Google Drive read failed (HTTP ${res.status}). ${body.slice(0, 200)}`.trim(),
              res.status,
              "upstream_error"
            )
          }
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.byteLength > maxBytes) {
            throw new GoogleDriveError(
              `File "${file.name}" (${buf.byteLength} bytes) exceeds mount limit (${maxBytes} bytes).`,
              413,
              "file_too_large"
            )
          }
          const contentType = res.headers.get("content-type") ?? exportMime
          const isText =
            contentType.startsWith("text/") ||
            contentType.includes("json") ||
            contentType.includes("xml") ||
            contentType.includes("javascript") ||
            contentType.includes("markdown") ||
            contentType.includes("csv")
          return {
            content: isText ? buf.toString("utf8") : buf.toString("base64"),
            encoding: (isText ? "utf8" : "base64") as "utf8" | "base64",
            contentType,
            byteLength: buf.byteLength
          }
        },
        catch: (err) =>
          err instanceof GoogleDriveError
            ? err
            : new GoogleDriveError(
                `Google Drive read error: ${err instanceof Error ? err.message : String(err)}`,
                502,
                "upstream_error"
              )
      })

      return { file, ...result }
    })

  const createOrUpdateFile: GoogleDriveAdapterApi["createOrUpdateFile"] = (
    accessToken,
    filter,
    input
  ) =>
    Effect.gen(function*() {
      const mimeType = (input.mimeType ?? "text/markdown").trim()
      const boundary = `oa_drive_${Date.now().toString(36)}`

      if (input.fileId && input.fileId.trim().length > 0) {
        const existing = yield* verifyInFolderJail(accessToken, input.fileId.trim(), filter)
        if (
          input.expectedModifiedTime &&
          existing.modifiedTime &&
          existing.modifiedTime !== input.expectedModifiedTime
        ) {
          return yield* Effect.fail(
            new GoogleDriveError(
              `Sync conflict: "${existing.name}" was modified in Google Drive (${existing.modifiedTime} != ${input.expectedModifiedTime}).`,
              409,
              "sync_conflict"
            )
          )
        }
        const metadata = JSON.stringify({ name: input.name || existing.name, mimeType })
        const body =
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
          `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${input.content}\r\n--${boundary}--`
        const url = `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existing.id)}?uploadType=multipart&supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`
        const updated = yield* driveJson<RawDriveFile>(accessToken, url, {
          method: "PATCH",
          headers: { "content-type": `multipart/related; boundary=${boundary}` },
          body
        })
        return mapDriveFile(updated)
      }

      const parentId = (input.parentFolderId ?? filter.rootFolderId).trim()
      if (parentId !== filter.rootFolderId.trim()) {
        yield* verifyInFolderJail(accessToken, parentId, filter)
      }
      const metadata = JSON.stringify({
        name: input.name.trim() || "Untitled.md",
        mimeType,
        parents: [parentId]
      })
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n${input.content}\r\n--${boundary}--`
      const url = `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`
      const created = yield* driveJson<RawDriveFile>(accessToken, url, {
        method: "POST",
        headers: { "content-type": `multipart/related; boundary=${boundary}` },
        body
      })
      return mapDriveFile(created)
    })

  const createFolder: GoogleDriveAdapterApi["createFolder"] = (accessToken, filter, input) =>
    Effect.gen(function*() {
      const parentId = (input.parentFolderId ?? filter.rootFolderId).trim()
      if (parentId !== filter.rootFolderId.trim()) {
        yield* verifyInFolderJail(accessToken, parentId, filter)
      }
      const url = `${DRIVE_API_BASE}/files?supportsAllDrives=true&fields=${encodeURIComponent(FILE_FIELDS)}`
      const created = yield* driveJson<RawDriveFile>(accessToken, url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: input.name.trim() || "New Folder",
          mimeType: FOLDER_MIME,
          parents: [parentId]
        })
      })
      return mapDriveFile(created)
    })

  const trashFile: GoogleDriveAdapterApi["trashFile"] = (accessToken, filter, fileId) =>
    Effect.gen(function*() {
      const existing = yield* verifyInFolderJail(accessToken, fileId, filter)
      if (existing.id === filter.rootFolderId.trim()) {
        return yield* Effect.fail(
          new GoogleDriveError("Cannot trash the mounted root folder itself.", 403, "forbidden_outside_mount")
        )
      }
      const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(existing.id)}?supportsAllDrives=true`
      yield* driveJson<RawDriveFile>(accessToken, url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trashed: true })
      })
      return { fileId: existing.id, trashed: true }
    })

  const syncFolder: GoogleDriveAdapterApi["syncFolder"] = (accessToken, filter, opts) =>
    Effect.gen(function*() {
      const maxFiles = Math.max(1, Math.min(opts?.maxFiles ?? 500, 2000))
      const synced: Array<{
        readonly file: DriveFileSummary
        readonly relativePath: string
        readonly deleted: boolean
      }> = []

      // Always grab a fresh startPageToken if no cursor was provided.
      if (!opts?.cursor) {
        const tokenUrl = new URL(`${DRIVE_API_BASE}/changes/startPageToken`)
        tokenUrl.searchParams.set("supportsAllDrives", "true")
        if (filter.driveId) tokenUrl.searchParams.set("driveId", filter.driveId)
        const tokenRes = yield* driveJson<{ readonly startPageToken?: string }>(
          accessToken,
          tokenUrl.toString()
        ).pipe(Effect.catch(() => Effect.succeed({ startPageToken: String(Date.now()) })))

        const queue: Array<{ readonly folderId: string; readonly prefix: string }> = [
          { folderId: filter.rootFolderId.trim(), prefix: "" }
        ]
        const visited = new Set<string>([filter.rootFolderId.trim()])

        while (queue.length > 0 && synced.length < maxFiles) {
          const current = queue.shift()!
          let pageToken: string | undefined = undefined
          do {
            const page: {
              readonly files: ReadonlyArray<DriveFileSummary>
              readonly nextPageToken?: string | undefined
            } = yield* listFiles(accessToken, filter, {
              folderId: current.folderId,
              ...(pageToken ? { pageToken } : {}),
              limit: 100
            })
            for (const f of page.files) {
              if (synced.length >= maxFiles) break
              const relativePath = current.prefix ? `${current.prefix}/${f.name}` : f.name
              synced.push({ file: f, relativePath, deleted: f.trashed === true })
              if (f.isFolder && filter.includeSubfolders && !visited.has(f.id)) {
                visited.add(f.id)
                queue.push({ folderId: f.id, prefix: relativePath })
              }
            }
            pageToken = page.nextPageToken
          } while (pageToken && synced.length < maxFiles)
        }

        return {
          files: synced,
          nextCursor: tokenRes.startPageToken ?? String(Date.now())
        }
      }

      // Incremental sync using Drive changes.list
      let pageToken: string | undefined = opts.cursor
      let nextCursor = opts.cursor
      while (pageToken && synced.length < maxFiles) {
        const url = new URL(`${DRIVE_API_BASE}/changes`)
        url.searchParams.set("pageToken", pageToken)
        url.searchParams.set("supportsAllDrives", "true")
        url.searchParams.set("includeItemsFromAllDrives", "true")
        url.searchParams.set("fields", `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`)
        if (filter.driveId) url.searchParams.set("driveId", filter.driveId)

        const res = yield* driveJson<{
          readonly nextPageToken?: string
          readonly newStartPageToken?: string
          readonly changes?: ReadonlyArray<{
            readonly fileId?: string
            readonly removed?: boolean
            readonly file?: RawDriveFile
          }>
        }>(accessToken, url.toString())

        for (const change of res.changes ?? []) {
          if (synced.length >= maxFiles) break
          if (change.removed || change.file?.trashed) {
            const fid = String(change.fileId ?? change.file?.id ?? "")
            if (fid) {
              synced.push({
                file: change.file
                  ? mapDriveFile(change.file)
                  : {
                      id: fid,
                      name: fid,
                      mimeType: "application/octet-stream",
                      parents: [],
                      trashed: true,
                      isFolder: false
                    },
                relativePath: change.file?.name ?? fid,
                deleted: true
              })
            }
            continue
          }
          if (!change.file?.id) continue
          const verified = yield* verifyInFolderJail(accessToken, change.file.id, filter).pipe(
            Effect.catch(() => Effect.succeed(null))
          )
          if (verified) {
            synced.push({
              file: verified,
              relativePath: verified.name,
              deleted: false
            })
          }
        }

        if (res.newStartPageToken) nextCursor = res.newStartPageToken
        pageToken = res.nextPageToken
      }

      return { files: synced, nextCursor }
    })

  return {
    browseFolders,
    verifyInFolderJail,
    listFiles,
    searchFiles,
    getFileMetadata,
    readFile,
    createOrUpdateFile,
    createFolder,
    trashFile,
    syncFolder
  }
}
