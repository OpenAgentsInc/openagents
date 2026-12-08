import fsp from "node:fs/promises"
import nodePath from "node:path"
import {
  ByteSize,
  Config,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  PlatformError,
  Redacted
} from "effect"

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
  mode?: number,
  mtimeMs = Date.now()
): FileSystem.File.Info => ({
  type,
  mtime: Option.some(new Date(mtimeMs)),
  atime: Option.some(new Date(mtimeMs)),
  birthtime: Option.some(new Date(mtimeMs)),
  dev: 0n,
  ino: Option.none(),
  mode: mode ?? (type === "Directory" ? 0o755 : 0o644),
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
  writeFile: (p, data, options) =>
    Effect.tryPromise({
      try: () =>
        options?.flag === "a" || options?.flag === "a+"
          ? fsp.appendFile(p, data, {
              ...(options.mode !== undefined ? { mode: options.mode } : {})
            })
          : fsp.writeFile(p, data, {
              ...(options?.mode !== undefined ? { mode: options.mode } : {}),
              ...(options?.flag !== undefined ? { flag: options.flag } : {})
            }),
      catch: (cause) => toSystemError("writeFile", p, cause)
    }),
  writeFileString: (p, data, options) =>
    Effect.tryPromise({
      try: () =>
        options?.flag === "a" || options?.flag === "a+"
          ? fsp.appendFile(p, data, {
              encoding: "utf8",
              ...(options.mode !== undefined ? { mode: options.mode } : {})
            })
          : fsp.writeFile(p, data, {
              encoding: "utf8",
              ...(options?.mode !== undefined ? { mode: options.mode } : {}),
              ...(options?.flag !== undefined ? { flag: options.flag } : {})
            }),
      catch: (cause) => toSystemError("writeFileString", p, cause)
    }),
  chmod: (p, mode) =>
    Effect.tryPromise({
      try: () => fsp.chmod(p, mode),
      catch: (cause) => toSystemError("chmod", p, cause)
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
        return makeFileInfo(type, st.size, st.mode, st.mtimeMs)
      },
      catch: (cause) => toSystemError("stat", p, cause)
    })
})

export const NodeFileSystemLayer: Layer.Layer<FileSystem.FileSystem> = Layer.succeed(
  FileSystem.FileSystem,
  nodeFileSystem
)

export const NodePersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  NodeFileSystemLayer,
  Path.layer
)

export interface MemoryFileSystemHandle {
  readonly fileSystem: FileSystem.FileSystem
  readonly layer: Layer.Layer<FileSystem.FileSystem | Path.Path>
  readonly snapshotFiles: () => Readonly<Record<string, string>>
  readonly snapshotBytes: () => Readonly<Record<string, Uint8Array>>
  readonly hasDir: (dirPath: string) => boolean
  readonly modeOf: (targetPath: string) => number | undefined
}

/**
 * Deterministic zero-disk in-memory `FileSystem.FileSystem` + `Path.Path` layer
 * for `@openagentsinc/wallet` unit tests.
 */
export const makeMemoryFileSystem = (
  initialFiles?: Readonly<Record<string, string | Uint8Array>>,
  initialDirs?: ReadonlyArray<string>
): MemoryFileSystemHandle => {
  const files = new Map<string, Uint8Array>()
  const dirs = new Set<string>(["/"])
  const modes = new Map<string, number>()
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

  const concatBytes = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    const out = new Uint8Array(a.byteLength + b.byteLength)
    out.set(a, 0)
    out.set(b, a.byteLength)
    return out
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
    writeFile: (p, data, options) =>
      Effect.sync(() => {
        const np = norm(p)
        addParentDirs(np)
        const chunk = new Uint8Array(data)
        if (options?.flag === "a" || options?.flag === "a+") {
          const prev = files.get(np)
          files.set(np, prev ? concatBytes(prev, chunk) : chunk)
        } else {
          files.set(np, chunk)
        }
        if (options?.mode !== undefined) {
          modes.set(np, options.mode)
        }
      }),
    writeFileString: (p, data, options) =>
      Effect.sync(() => {
        const np = norm(p)
        addParentDirs(np)
        const chunk = encoder.encode(data)
        if (options?.flag === "a" || options?.flag === "a+") {
          const prev = files.get(np)
          files.set(np, prev ? concatBytes(prev, chunk) : chunk)
        } else {
          files.set(np, chunk)
        }
        if (options?.mode !== undefined) {
          modes.set(np, options.mode)
        }
      }),
    chmod: (p, mode) =>
      Effect.suspend(() => {
        const np = norm(p)
        if (!files.has(np) && !dirs.has(np)) {
          return Effect.fail(toSystemError("chmod", p, new Error(`ENOENT: ${p}`), "NotFound"))
        }
        modes.set(np, mode)
        return Effect.void
      }),
    makeDirectory: (p, options) =>
      Effect.sync(() => {
        const np = norm(p)
        dirs.add(np)
        addParentDirs(np)
        if (options?.mode !== undefined) {
          modes.set(np, options.mode)
        }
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
        if (files.delete(np)) {
          modes.delete(np)
          return Effect.void
        }
        if (dirs.has(np)) {
          if (options?.recursive) {
            const prefix = np === "/" ? "/" : `${np}/`
            for (const k of [...files.keys()]) {
              if (k.startsWith(prefix)) {
                files.delete(k)
                modes.delete(k)
              }
            }
            for (const d of [...dirs]) {
              if (d === np || d.startsWith(prefix)) {
                dirs.delete(d)
                modes.delete(d)
              }
            }
          } else {
            dirs.delete(np)
            modes.delete(np)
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
          return Effect.fail(
            toSystemError("rename", oldPath, new Error(`ENOENT: ${oldPath}`), "NotFound")
          )
        }
        addParentDirs(newN)
        files.set(newN, buf)
        files.delete(oldN)
        const mode = modes.get(oldN)
        if (mode !== undefined) {
          modes.set(newN, mode)
          modes.delete(oldN)
        }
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
        if (buf) return Effect.succeed(makeFileInfo("File", buf.byteLength, modes.get(np)))
        if (dirs.has(np)) return Effect.succeed(makeFileInfo("Directory", 0, modes.get(np)))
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
    snapshotBytes: () => {
      const out: Record<string, Uint8Array> = {}
      for (const [k, v] of files.entries()) {
        out[k] = new Uint8Array(v)
      }
      return out
    },
    hasDir: (dirPath) => dirs.has(norm(dirPath)),
    modeOf: (targetPath) => modes.get(norm(targetPath))
  }
}

// ---------------------------------------------------------------------------
// Effect Config / Config.Redacted Environment Parsers
// ---------------------------------------------------------------------------

export const toStringEnvRecord = (
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

export const optWalletStringConfig = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const trimmed = v.trim()
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none()
      })
    )
  )

export const optWalletRedactedConfig = (
  name: string
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const trimmed = Redacted.value(r).trim()
        return trimmed.length > 0 ? Option.some(Redacted.make(trimmed)) : Option.none()
      })
    )
  )

export const firstWalletRedactedConfig = (
  names: ReadonlyArray<string>
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.all(names.map(optWalletRedactedConfig)).pipe(
    Config.map((opts) => {
      for (const opt of opts) {
        if (Option.isSome(opt)) return opt
      }
      return Option.none()
    })
  )

export const sparkMnemonicConfig: Config.Config<Option.Option<Redacted.Redacted<string>>> =
  optWalletRedactedConfig("OA_SPARK_MNEMONIC")

export const sparkApiKeyConfig: Config.Config<Option.Option<Redacted.Redacted<string>>> =
  firstWalletRedactedConfig(["BREEZ_API_KEY", "SPARK_API_KEY"])

export const sparkBridgeEnvConfig = Config.all({
  useFakeDriver: optWalletStringConfig("OA_SPARK_BRIDGE_FAKE").pipe(
    Config.map((opt) => Option.getOrElse(opt, () => "") === "1")
  ),
  mainnetArmed: optWalletStringConfig("OA_EXECUTOR_MAINNET_ARMED").pipe(
    Config.map((opt) => Option.getOrElse(opt, () => "") === "1")
  ),
  mnemonic: sparkMnemonicConfig,
  apiKey: sparkApiKeyConfig,
  fakeBalanceSats: optWalletStringConfig("OA_SPARK_FAKE_BALANCE_SATS").pipe(
    Config.map((opt) => {
      const n = Number(Option.getOrElse(opt, () => "50000"))
      return Number.isFinite(n) ? n : 50_000
    })
  ),
  fakeFeeSats: optWalletStringConfig("OA_SPARK_FAKE_FEE_SATS").pipe(
    Config.map((opt) => {
      const n = Number(Option.getOrElse(opt, () => "0"))
      return Number.isFinite(n) ? n : 0
    })
  )
})

export const provideOptionalEnvConfig = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<A, E, R> =>
  env !== undefined
    ? effect.pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: toStringEnvRecord(env) })))
      )
    : effect
