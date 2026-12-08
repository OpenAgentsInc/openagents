// Firm reason: 1 (Effect v4 Dropbox folder browsing, jailed file listing, and content download adapter for ScopedConnectorService, #14491).
import { Effect } from "effect"
import type {
  BrowsableResourceItem,
  DropboxResourceFilter
} from "@openagentsinc/shared/scoped-connectors.ts"

const DROPBOX_API_BASE = "https://api.dropboxapi.com/2"
const DROPBOX_CONTENT_BASE = "https://content.dropboxapi.com/2"
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024

export type DropboxErrorCode =
  | "invalid_input"
  | "forbidden_outside_mount"
  | "not_found"
  | "file_too_large"
  | "upstream_error"

export class DropboxError {
  readonly _tag = "DropboxError"
  readonly status: number
  readonly code: DropboxErrorCode
  readonly message: string

  constructor(
    message: string,
    status = 500,
    code: DropboxErrorCode = "upstream_error"
  ) {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface DropboxFileSummary {
  readonly id: string
  readonly name: string
  readonly pathLower: string
  readonly pathDisplay: string
  readonly size: number
  readonly isFolder: boolean
  readonly serverModified?: string | undefined
  readonly contentHash?: string | undefined
}

export interface DropboxFetchFn {
  (input: string | URL, init?: RequestInit): Promise<Response>
}

interface RawDropboxEntry {
  readonly ".tag"?: string
  readonly id?: string
  readonly name?: string
  readonly path_lower?: string
  readonly path_display?: string
  readonly size?: number
  readonly server_modified?: string
  readonly content_hash?: string
}

export const normalizeDropboxPath = (raw: string): string => {
  const trimmed = raw.trim().replace(/\\/g, "/")
  if (trimmed === "" || trimmed === "/") return ""
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`
  return withLead.replace(/\/+$/g, "")
}

export const isDropboxPathInsideRoot = (candidatePath: string, rootPath: string): boolean => {
  const normCandidate = normalizeDropboxPath(candidatePath).toLowerCase()
  const normRoot = normalizeDropboxPath(rootPath).toLowerCase()
  if (normCandidate.includes("/../") || normCandidate.endsWith("/..")) return false
  if (normRoot === "") return true
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}/`)
}

const mapEntry = (raw: RawDropboxEntry): DropboxFileSummary => ({
  id: String(raw.id ?? raw.path_lower ?? raw.name ?? ""),
  name: String(raw.name ?? "Untitled"),
  pathLower: String(raw.path_lower ?? ""),
  pathDisplay: String(raw.path_display ?? raw.path_lower ?? ""),
  size: typeof raw.size === "number" && Number.isFinite(raw.size) ? raw.size : 0,
  isFolder: raw[".tag"] === "folder",
  ...(typeof raw.server_modified === "string" ? { serverModified: raw.server_modified } : {}),
  ...(typeof raw.content_hash === "string" ? { contentHash: raw.content_hash } : {})
})

export interface DropboxAdapterApi {
  readonly browseFolders: (
    accessToken: string,
    opts?: {
      readonly parentPath?: string | undefined
      readonly query?: string | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<ReadonlyArray<BrowsableResourceItem>, DropboxError>

  readonly listFilesInFolder: (
    accessToken: string,
    filter: DropboxResourceFilter,
    opts?: { readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<DropboxFileSummary>, DropboxError>

  readonly readFileText: (
    accessToken: string,
    filePath: string,
    filter: DropboxResourceFilter
  ) => Effect.Effect<{ readonly path: string; readonly text: string; readonly byteLength: number }, DropboxError>
}

export const makeDropboxAdapter = (fetchImpl: DropboxFetchFn = fetch): DropboxAdapterApi => {
  const postJson = <T>(accessToken: string, path: string, body: unknown): Effect.Effect<T, DropboxError> =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetchImpl(`${DROPBOX_API_BASE}${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            accept: "application/json"
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(12_000)
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          throw new DropboxError(
            `Dropbox API ${path} failed (${res.status}): ${text.slice(0, 240)}`,
            res.status === 404 ? 404 : res.status >= 400 && res.status < 500 ? 400 : 502,
            res.status === 404 ? "not_found" : "upstream_error"
          )
        }
        return (await res.json()) as T
      },
      catch: (err) =>
        err instanceof DropboxError
          ? err
          : new DropboxError(err instanceof Error ? err.message : String(err), 502, "upstream_error")
    })

  return {
    browseFolders: (accessToken, opts) =>
      Effect.gen(function*() {
        const path = normalizeDropboxPath(opts?.parentPath ?? "")
        const limit = Math.max(1, Math.min(opts?.limit ?? 100, 200))
        const res = yield* postJson<{ readonly entries?: ReadonlyArray<RawDropboxEntry> }>(
          accessToken,
          "/files/list_folder",
          { path, recursive: false, include_deleted: false, limit }
        )
        const query = (opts?.query ?? "").trim().toLowerCase()
        return (res.entries ?? [])
          .filter((e) => e[".tag"] === "folder")
          .map(mapEntry)
          .filter((e) => query.length === 0 || e.name.toLowerCase().includes(query))
          .map(
            (e): BrowsableResourceItem => ({
              id: e.pathLower || e.id,
              name: e.name,
              kind: "folder",
              hasChildren: true,
              mimeType: "application/vnd.dropbox.folder",
              ...(e.serverModified ? { modifiedTime: e.serverModified } : {})
            })
          )
      }),

    listFilesInFolder: (accessToken, filter, opts) =>
      Effect.gen(function*() {
        const rootPath = normalizeDropboxPath(filter.rootPath)
        const limit = Math.max(1, Math.min(opts?.limit ?? 200, 500))
        const res = yield* postJson<{ readonly entries?: ReadonlyArray<RawDropboxEntry> }>(
          accessToken,
          "/files/list_folder",
          {
            path: rootPath,
            recursive: filter.includeSubfolders,
            include_deleted: false,
            limit
          }
        )
        const maxBytes = filter.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
        return (res.entries ?? [])
          .filter((e) => e[".tag"] === "file")
          .map(mapEntry)
          .filter(
            (e) =>
              isDropboxPathInsideRoot(e.pathLower || e.pathDisplay, rootPath) &&
              e.size <= maxBytes
          )
      }),

    readFileText: (accessToken, filePath, filter) =>
      Effect.gen(function*() {
        const normPath = normalizeDropboxPath(filePath)
        if (!normPath || !isDropboxPathInsideRoot(normPath, filter.rootPath)) {
          return yield* Effect.fail(
            new DropboxError(
              `Path "${filePath}" is outside mounted Dropbox folder "${filter.rootPath}".`,
              403,
              "forbidden_outside_mount"
            )
          )
        }
        const maxBytes = filter.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await fetchImpl(`${DROPBOX_CONTENT_BASE}/files/download`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${accessToken}`,
                "Dropbox-API-Arg": JSON.stringify({ path: normPath })
              },
              signal: AbortSignal.timeout(15_000)
            })
            if (!res.ok) {
              const errText = await res.text().catch(() => "")
              throw new DropboxError(
                `Dropbox download failed (${res.status}): ${errText.slice(0, 200)}`,
                res.status === 404 ? 404 : 502,
                res.status === 404 ? "not_found" : "upstream_error"
              )
            }
            const buf = new Uint8Array(await res.arrayBuffer())
            if (buf.byteLength > maxBytes) {
              throw new DropboxError(
                `File "${normPath}" (${buf.byteLength} bytes) exceeds limit (${maxBytes} bytes).`,
                413,
                "file_too_large"
              )
            }
            return {
              path: normPath,
              text: new TextDecoder("utf-8", { fatal: false }).decode(buf),
              byteLength: buf.byteLength
            }
          },
          catch: (err) =>
            err instanceof DropboxError
              ? err
              : new DropboxError(err instanceof Error ? err.message : String(err), 502, "upstream_error")
        })
      })
  }
}
