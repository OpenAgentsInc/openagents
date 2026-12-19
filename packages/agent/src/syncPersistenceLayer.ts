// Firm reason: 6 (Shared Effect v4 sync FileSystem/Path boundary bridge for legacy synchronous constructors & methods #14580).
import fs from "node:fs"
import { ByteSize, Effect, FileSystem, Layer, ManagedRuntime, Option, Path, PlatformError } from "effect"
import { NodePathLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"

const toSyncFsError = (
  method: string,
  pathOrDescriptor: string,
  cause: unknown
): PlatformError.PlatformError => {
  const code = (cause as { readonly code?: string } | null)?.code
  const tag: PlatformError.SystemErrorTag =
    code === "ENOENT"
      ? "NotFound"
      : code === "EACCES" || code === "EPERM"
        ? "PermissionDenied"
        : code === "EEXIST"
          ? "AlreadyExists"
          : "Unknown"
  return PlatformError.systemError({
    _tag: tag,
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })
}

const statSyncOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

export const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => statSyncOrNull(p) !== null),
  stat: (p) =>
    Effect.suspend(() => {
      const st = statSyncOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readFile: (p) =>
    Effect.try({
      try: () => new Uint8Array(fs.readFileSync(p)),
      catch: (cause) => toSyncFsError("readFile", p, cause)
    }),
  readFileString: (p, encoding) =>
    Effect.try({
      try: () => fs.readFileSync(p, (encoding as BufferEncoding | undefined) ?? "utf8"),
      catch: (cause) => toSyncFsError("readFileString", p, cause)
    }),
  writeFile: (p, data, options) =>
    Effect.try({
      try: () => {
        fs.writeFileSync(p, data, {
          ...(options?.flag !== undefined ? { flag: options.flag } : {}),
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("writeFile", p, cause)
    }),
  writeFileString: (p, data, options) =>
    Effect.try({
      try: () => {
        fs.writeFileSync(p, data, {
          encoding: "utf8",
          ...(options?.flag !== undefined ? { flag: options.flag } : {}),
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("writeFileString", p, cause)
    }),
  makeDirectory: (p, options) =>
    Effect.try({
      try: () => {
        fs.mkdirSync(p, {
          recursive: options?.recursive ?? false,
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("makeDirectory", p, cause)
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => fs.readdirSync(p),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    }),
  remove: (p, options) =>
    Effect.try({
      try: () => {
        fs.rmSync(p, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false
        })
      },
      catch: (cause) => toSyncFsError("remove", p, cause)
    }),
  rename: (oldPath, newPath) =>
    Effect.try({
      try: () => {
        fs.renameSync(oldPath, newPath)
      },
      catch: (cause) => toSyncFsError("rename", oldPath, cause)
    })
})

export const SyncNodeFileSystemLayer: Layer.Layer<FileSystem.FileSystem> = Layer.succeed(
  FileSystem.FileSystem,
  syncNodeFileSystem
)

export const SyncNodePersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> =
  Layer.mergeAll(SyncNodeFileSystemLayer, NodePathLayer)

export const syncPersistenceRuntime: ManagedRuntime.ManagedRuntime<
  FileSystem.FileSystem | Path.Path,
  never
> = ManagedRuntime.make(SyncNodePersistenceLayer)
