// Firm reason: 6 (Effect v4 FileSystem.FileSystem & Path.Path Node + In-Memory layers and atomic persistence helpers #14524).
import fsp from "node:fs/promises"
import nodePath from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { ByteSize, Effect, FileSystem, Layer, Option, Path, PlatformError, Schema } from "effect"

const toSystemError = (
  method: string,
  pathOrDescriptor: string,
  cause: unknown,
  tag: PlatformError.SystemErrorTag = "Unknown"
): PlatformError.PlatformError => {
  const code = (cause as { readonly code?: string } | null)?.code
  const resolvedTag: PlatformError.SystemErrorTag =
    code === "ENOENT"
      ? "NotFound"
      : code === "EACCES" || code === "EPERM"
        ? "PermissionDenied"
        : code === "EEXIST"
          ? "AlreadyExists"
          : tag
  return PlatformError.systemError({
    _tag: resolvedTag,
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })
}

const makeFileInfo = (
  type: FileSystem.File.Type,
  sizeBytes: number,
  mtimeMs = Date.now()
): FileSystem.File.Info => ({
  type,
  mtime: Option.some(new Date(mtimeMs)),
  atime: Option.some(new Date(mtimeMs)),
  birthtime: Option.some(new Date(mtimeMs)),
  dev: 0n,
  ino: Option.none(),
  mode: type === "Directory" ? 0o755 : 0o644,
  nlink: Option.some(1n),
  uid: Option.none(),
  gid: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(sizeBytes),
  blksize: Option.none(),
  blocks: Option.none()
})

/**
 * Production Node `FileSystem.FileSystem` implementation backed by `node:fs/promises`.
 */
export const nodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) =>
    Effect.promise(() =>
      fsp
        .access(p)
        .then(() => true)
        .catch(() => false)
    ),
  readFile: (p) =>
    Effect.tryPromise({
      try: async () => new Uint8Array(await fsp.readFile(p)),
      catch: (cause) => toSystemError("readFile", p, cause)
    }),
  readFileString: (p, encoding) =>
    Effect.tryPromise({
      try: () => fsp.readFile(p, { encoding: (encoding as BufferEncoding | undefined) ?? "utf8" }),
      catch: (cause) => toSystemError("readFileString", p, cause)
    }),
  writeFile: (p, data) =>
    Effect.tryPromise({
      try: () => fsp.writeFile(p, data),
      catch: (cause) => toSystemError("writeFile", p, cause)
    }),
  writeFileString: (p, data) =>
    Effect.tryPromise({
      try: () => fsp.writeFile(p, data, "utf8"),
      catch: (cause) => toSystemError("writeFileString", p, cause)
    }),
  makeDirectory: (p, options) =>
    Effect.tryPromise({
      try: async () => {
        await fsp.mkdir(p, {
          recursive: options?.recursive ?? false,
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSystemError("makeDirectory", p, cause)
    }),
  readDirectory: (p) =>
    Effect.tryPromise({
      try: () => fsp.readdir(p),
      catch: (cause) => toSystemError("readDirectory", p, cause)
    }),
  remove: (p, options) =>
    Effect.tryPromise({
      try: () =>
        fsp.rm(p, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false
        }),
      catch: (cause) => toSystemError("remove", p, cause)
    }),
  rename: (oldPath, newPath) =>
    Effect.tryPromise({
      try: () => fsp.rename(oldPath, newPath),
      catch: (cause) => toSystemError("rename", oldPath, cause)
    }),
  realPath: (p) =>
    Effect.tryPromise({
      try: () => fsp.realpath(p),
      catch: (cause) => toSystemError("realPath", p, cause)
    }),
  stat: (p) =>
    Effect.tryPromise({
      try: async () => {
        const st = await fsp.stat(p)
        const type: FileSystem.File.Type = st.isDirectory()
          ? "Directory"
          : st.isSymbolicLink()
            ? "SymbolicLink"
            : "File"
        return makeFileInfo(type, st.size, st.mtimeMs)
      },
      catch: (cause) => toSystemError("stat", p, cause)
    })
})

const makeNodePathService = (
  impl: typeof nodePath.posix | typeof nodePath.win32,
  windows?: boolean
): Path.Path =>
  Path.make({
    ...impl,
    fromFileUrl: (url) =>
      Effect.try({
        try: () => fileURLToPath(url, windows === undefined ? undefined : { windows }),
        catch: (cause) =>
          new PlatformError.BadArgument({
            module: "Path",
            method: "fromFileUrl",
            cause
          })
      }),
    toFileUrl: (p) =>
      Effect.try({
        try: () => pathToFileURL(p, windows === undefined ? undefined : { windows }),
        catch: (cause) =>
          new PlatformError.BadArgument({
            module: "Path",
            method: "toFileUrl",
            cause
          })
      })
  })

/**
 * Host-platform `Path.Path` implementation backed by `node:path` (POSIX on macOS/Linux,
 * Win32 on Windows — never misclassifies `C:\...` drive paths as relative).
 */
export const nodePathService: Path.Path = makeNodePathService(nodePath)

export const NodePathLayer: Layer.Layer<Path.Path> = Layer.succeed(Path.Path, nodePathService)

export const NodePathPosixLayer: Layer.Layer<Path.Path> = Layer.succeed(
  Path.Path,
  makeNodePathService(nodePath.posix, false)
)

export const NodePathWin32Layer: Layer.Layer<Path.Path> = Layer.succeed(
  Path.Path,
  makeNodePathService(nodePath.win32, true)
)

export const NodeFileSystemLayer: Layer.Layer<FileSystem.FileSystem> = Layer.succeed(
  FileSystem.FileSystem,
  nodeFileSystem
)

export const NodePersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  NodeFileSystemLayer,
  NodePathLayer
)

export interface MemoryFileSystemHandle {
  readonly fileSystem: FileSystem.FileSystem
  readonly layer: Layer.Layer<FileSystem.FileSystem | Path.Path>
  readonly snapshotFiles: () => Readonly<Record<string, string>>
  readonly hasDir: (dirPath: string) => boolean
}

/**
 * Deterministic in-memory `FileSystem.FileSystem` + `Path.Path` layer for unit tests
 * with zero disk I/O (#14524).
 */
export const makeMemoryFileSystem = (
  initialFiles?: Readonly<Record<string, string | Uint8Array>>,
  initialDirs?: ReadonlyArray<string>
): MemoryFileSystemHandle => {
  const files = new Map<string, Uint8Array>()
  const dirs = new Set<string>(["/"])
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  const norm = (p: string): string => nodePath.posix.normalize(p.replace(/\\/g, "/"))

  const addParentDirs = (filePath: string): void => {
    let cur = nodePath.posix.dirname(norm(filePath))
    while (cur && cur !== "." && !dirs.has(cur)) {
      dirs.add(cur)
      const next = nodePath.posix.dirname(cur)
      if (next === cur) break
      cur = next
    }
  }

  if (initialDirs) {
    for (const d of initialDirs) {
      const nd = norm(d)
      dirs.add(nd)
      addParentDirs(nd)
    }
  }
  if (initialFiles) {
    for (const [k, v] of Object.entries(initialFiles)) {
      const nk = norm(k)
      addParentDirs(nk)
      files.set(nk, typeof v === "string" ? encoder.encode(v) : new Uint8Array(v))
    }
  }

  const fileSystem = FileSystem.makeNoop({
    exists: (p) =>
      Effect.sync(() => {
        const np = norm(p)
        return files.has(np) || dirs.has(np)
      }),
    readFile: (p) =>
      Effect.suspend(() => {
        const np = norm(p)
        const buf = files.get(np)
        if (!buf) {
          return Effect.fail(toSystemError("readFile", p, new Error(`ENOENT: ${p}`), "NotFound"))
        }
        return Effect.succeed(new Uint8Array(buf))
      }),
    readFileString: (p) =>
      Effect.suspend(() => {
        const np = norm(p)
        const buf = files.get(np)
        if (!buf) {
          return Effect.fail(
            toSystemError("readFileString", p, new Error(`ENOENT: ${p}`), "NotFound")
          )
        }
        return Effect.succeed(decoder.decode(buf))
      }),
    writeFile: (p, data) =>
      Effect.sync(() => {
        const np = norm(p)
        addParentDirs(np)
        files.set(np, new Uint8Array(data))
      }),
    writeFileString: (p, data) =>
      Effect.sync(() => {
        const np = norm(p)
        addParentDirs(np)
        files.set(np, encoder.encode(data))
      }),
    makeDirectory: (p) =>
      Effect.sync(() => {
        const np = norm(p)
        dirs.add(np)
        addParentDirs(np)
      }),
    readDirectory: (p) =>
      Effect.suspend(() => {
        const np = norm(p)
        if (!dirs.has(np)) {
          return Effect.fail(
            toSystemError("readDirectory", p, new Error(`ENOENT: ${p}`), "NotFound")
          )
        }
        const entries = new Set<string>()
        const prefix = np === "/" ? "/" : `${np}/`
        for (const k of files.keys()) {
          if (k.startsWith(prefix)) {
            const rel = k.slice(prefix.length)
            const first = rel.split("/")[0]
            if (first) entries.add(first)
          }
        }
        for (const d of dirs) {
          if (d !== np && d.startsWith(prefix)) {
            const rel = d.slice(prefix.length)
            const first = rel.split("/")[0]
            if (first) entries.add(first)
          }
        }
        return Effect.succeed([...entries].sort())
      }),
    remove: (p, options) =>
      Effect.suspend(() => {
        const np = norm(p)
        if (files.delete(np)) return Effect.void
        if (dirs.has(np)) {
          if (options?.recursive) {
            const prefix = np === "/" ? "/" : `${np}/`
            for (const k of [...files.keys()]) {
              if (k.startsWith(prefix)) files.delete(k)
            }
            for (const d of [...dirs]) {
              if (d === np || d.startsWith(prefix)) dirs.delete(d)
            }
          } else {
            dirs.delete(np)
          }
          return Effect.void
        }
        if (options?.force) return Effect.void
        return Effect.fail(toSystemError("remove", p, new Error(`ENOENT: ${p}`), "NotFound"))
      }),
    rename: (oldPath, newPath) =>
      Effect.suspend(() => {
        const oldN = norm(oldPath)
        const newN = norm(newPath)
        const buf = files.get(oldN)
        if (!buf) {
          return Effect.fail(toSystemError("rename", oldPath, new Error(`ENOENT: ${oldPath}`), "NotFound"))
        }
        addParentDirs(newN)
        files.set(newN, buf)
        files.delete(oldN)
        return Effect.void
      }),
    realPath: (p) =>
      Effect.suspend(() => {
        const np = norm(p)
        if (files.has(np) || dirs.has(np)) return Effect.succeed(np)
        return Effect.fail(toSystemError("realPath", p, new Error(`ENOENT: ${p}`), "NotFound"))
      }),
    stat: (p) =>
      Effect.suspend(() => {
        const np = norm(p)
        const buf = files.get(np)
        if (buf) return Effect.succeed(makeFileInfo("File", buf.byteLength))
        if (dirs.has(np)) return Effect.succeed(makeFileInfo("Directory", 0))
        return Effect.fail(toSystemError("stat", p, new Error(`ENOENT: ${p}`), "NotFound"))
      })
  })

  return {
    fileSystem,
    layer: Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, fileSystem), Path.layer),
    snapshotFiles: () => {
      const out: Record<string, string> = {}
      for (const [k, v] of files.entries()) {
        out[k] = decoder.decode(v)
      }
      return out
    },
    hasDir: (dirPath) => dirs.has(norm(dirPath))
  }
}

// ---------------------------------------------------------------------------
// Composable FileSystem + Path Persistence Primitives
// ---------------------------------------------------------------------------

export const ensureParentDirEffect = (
  filePath: string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const dir = p.dirname(filePath)
    if (dir && dir !== "." && dir !== "/") {
      yield* fs.makeDirectory(dir, { recursive: true })
    }
  })

export const writeJsonAtomicEffect = (
  filePath: string,
  value: unknown
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    yield* ensureParentDirEffect(filePath)
    const tmpPath = `${filePath}.tmp`
    yield* fs.writeFileString(tmpPath, `${JSON.stringify(value, null, 2)}\n`)
    yield* fs.rename(tmpPath, filePath)
  })

export const readJsonFileEffect = <A, I>(
  filePath: string,
  schema: Schema.Codec<A, I>
): Effect.Effect<Option.Option<A>, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const present = yield* fs.exists(filePath)
    if (!present) return Option.none<A>()
    const raw = yield* fs.readFileString(filePath)
    const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(raw).pipe(
      Effect.option
    )
    return decoded
  })

export const appendJsonLineEffect = (
  filePath: string,
  record: unknown
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    yield* ensureParentDirEffect(filePath)
    const existing = (yield* fs.exists(filePath)) ? yield* fs.readFileString(filePath) : ""
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? `${existing}\n` : existing
    yield* fs.writeFileString(filePath, `${prefix}${JSON.stringify(record)}\n`)
  })

export const readJsonLinesEffect = <A, I>(
  filePath: string,
  schema: Schema.Codec<A, I>
): Effect.Effect<ReadonlyArray<A>, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(filePath))) return []
    const raw = yield* fs.readFileString(filePath)
    const lines = raw
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    const results: Array<A> = []
    const jsonSchema = Schema.fromJsonString(schema)
    for (const line of lines) {
      const parsed = yield* Schema.decodeUnknownEffect(jsonSchema)(line).pipe(Effect.option)
      if (Option.isSome(parsed)) results.push(parsed.value)
    }
    return results
  })
