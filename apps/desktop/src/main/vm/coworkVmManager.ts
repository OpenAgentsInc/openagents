import {
  ByteSize,
  Cause,
  Data,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  ManagedRuntime,
  Option,
  Path,
  PlatformError,
  Schedule,
  Schema
} from "effect"
// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Unprivileged macOS arm64 Cowork Linux Micro-VM Manager (`apps/desktop/src/main/vm/coworkVmManager.ts`, #14270).
 *
 * Manages `~/.openagents/vm/` (`vmlinuz`, `rootfs.img.zst` -> `rootfs.img`, APFS copy-on-write
 * per-session `sessiondata.img`), compiles & ad-hoc signs `oa-cowork-vz.swift` with
 * `com.apple.security.virtualization` (requiring zero root `vmnet` privileges), mounts selective
 * `VirtioFS` shares with `.env*`/credential masking, and fails closed with `CoworkVmImageMissingError`
 * whenever guest kernel/rootfs images are absent on disk.
 */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  createMaskedVirtioFsMountViewEffect,
  DEFAULT_VIRTIOFS_MOUNT_TAG,
  type MaskedVirtioFsMountView
} from "./secretMasker.ts"
import {
  evaluateVsockEgressHost,
  type HostVsockEgressProxyHandle,
  startHostVsockEgressProxyEffect,
  type VsockBridgeError,
  VsockGuestToolRouter,
  type VsockEgressPolicy
} from "./vsockBridge.ts"

export class CoworkVmOperationError extends Data.TaggedError("CoworkVmOperationError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const toCoworkVmOperationError = (cause: unknown): CoworkVmOperationError =>
  cause instanceof CoworkVmOperationError
    ? cause
    : new CoworkVmOperationError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause
      })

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

const syncStatEffect = (p: string): Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError> =>
  Effect.try({
    try: () => {
      const st = fs.statSync(p)
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return {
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
      }
    },
    catch: (cause) => toSyncFsError("stat", p, cause)
  })

const syncReadFileEffect = (p: string): Effect.Effect<Uint8Array, PlatformError.PlatformError> =>
  Effect.try({
    try: () => new Uint8Array(fs.readFileSync(p)),
    catch: (cause) => toSyncFsError("readFile", p, cause)
  })

const syncWriteFileEffect = (
  p: string,
  data: Uint8Array
): Effect.Effect<void, PlatformError.PlatformError> =>
  Effect.try({
    try: () => fs.writeFileSync(p, data),
    catch: (cause) => toSyncFsError("writeFile", p, cause)
  })

/**
 * Thin synchronous Node `FileSystem` compat adapter solely for legacy sync entrypoints
 * (`inspectCoworkVmHostReadiness`, `ensureCompiledCoworkVzRunner`, `ensureCoworkVmProvisioned`).
 * Async and Effect paths use `NodePersistenceLayer` (or `makeMemoryFileSystem` in tests).
 */
export const syncCoworkFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => syncStatEffect(p).pipe(Effect.as(true), Effect.orElseSucceed(() => false)),
  readFile: syncReadFileEffect,
  readFileString: (p, encoding) =>
    syncReadFileEffect(p).pipe(
      Effect.map((u8) => Buffer.from(u8).toString((encoding as BufferEncoding | undefined) ?? "utf8"))
    ),
  writeFile: syncWriteFileEffect,
  writeFileString: (p, data) => syncWriteFileEffect(p, Buffer.from(data, "utf8")),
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
      try: () =>
        fs.rmSync(p, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false
        }),
      catch: (cause) => toSyncFsError("remove", p, cause)
    }),
  stat: syncStatEffect
})

export const syncCoworkPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> =
  Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, syncCoworkFileSystem), Path.layer)

const execFileEffect = (
  file: string,
  args: ReadonlyArray<string>,
  timeoutMs: number
): Effect.Effect<void, CoworkVmOperationError> =>
  Effect.callback<void, CoworkVmOperationError>((resume) => {
    let settled = false
    const child = execFile(
      file,
      [...args],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err) => {
        if (settled) return
        settled = true
        if (err) resume(Effect.fail(toCoworkVmOperationError(err)))
        else resume(Effect.void)
      }
    )
    return Effect.sync(() => {
      if (!settled) {
        settled = true
        child.kill("SIGKILL")
      }
    })
  })

const hasNonEmptyFileEffect = (
  filePath: string
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const present = yield* fsSvc.exists(filePath).pipe(Effect.orElseSucceed(() => false))
    if (!present) return false
    const info = yield* fsSvc.stat(filePath).pipe(Effect.option)
    return Option.isSome(info) && Number(info.value.size) > 0
  })

export const DEFAULT_COWORK_VSOCK_PORT = 10_420
export const DEFAULT_COWORK_EGRESS_VSOCK_PORT = 10_421

export interface CoworkVmHostReadiness {
  readonly supportedPlatform: boolean
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly vmRootDir: string
  readonly kernelPath: string
  readonly initrdPath: string
  readonly compressedRootfsPath: string
  readonly decompressedRootfsPath: string
  readonly hasKernel: boolean
  readonly hasRootfs: boolean
  readonly readyToBoot: boolean
  readonly missingArtifacts: ReadonlyArray<string>
}

export class CoworkVmImageMissingError extends Schema.TaggedError<CoworkVmImageMissingError>()(
  "CoworkVmImageMissingError",
  {
    vmRootDir: Schema.String,
    missingArtifacts: Schema.Array(Schema.String),
    message: Schema.String
  }
) {
  static fromReadiness(readiness: CoworkVmHostReadiness): CoworkVmImageMissingError {
    return new CoworkVmImageMissingError({
      vmRootDir: readiness.vmRootDir,
      missingArtifacts: [...readiness.missingArtifacts],
      message: `Cowork Linux micro-VM cannot boot: missing guest artifacts in "${readiness.vmRootDir}" (${readiness.missingArtifacts.join(", ")}). Provision an arm64 Linux kernel (vmlinuz) and rootfs image (rootfs.img.zst or rootfs.img) under ~/.openagents/vm/.`
    })
  }
}

export const resolveOpenAgentsVmRoot = (overrideDir?: string | undefined): string => {
  if (overrideDir && overrideDir.trim().length > 0) {
    return path.resolve(overrideDir.trim())
  }
  const envDir = process.env["OA_COWORK_VM_DIR"]?.trim()
  if (envDir) {
    return path.resolve(envDir)
  }
  return path.join(os.homedir(), ".openagents", "vm")
}

export const inspectCoworkVmHostReadinessEffect = (options?: {
  readonly vmRootDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
}): Effect.Effect<CoworkVmHostReadiness, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const p = yield* Path.Path
    const platform = options?.platform ?? process.platform
    const arch = options?.arch ?? process.arch
    const supportedPlatform = platform === "darwin" && arch === "arm64"
    const vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
    const kernelPath = p.join(vmRootDir, "vmlinuz")
    const initrdPath = p.join(vmRootDir, "initramfs.img")
    const compressedRootfsPath = p.join(vmRootDir, "rootfs.img.zst")
    const decompressedRootfsPath = p.join(vmRootDir, "rootfs.img")

    const hasKernel = yield* hasNonEmptyFileEffect(kernelPath)
    const hasCompressedRootfs = yield* hasNonEmptyFileEffect(compressedRootfsPath)
    const hasDecompressedRootfs = yield* hasNonEmptyFileEffect(decompressedRootfsPath)
    const hasRootfs = hasCompressedRootfs || hasDecompressedRootfs

    const missingArtifacts: Array<string> = []
    if (!supportedPlatform) {
      missingArtifacts.push(`darwin-arm64 Virtualization.framework (found ${platform}-${arch})`)
    }
    if (!hasKernel) {
      missingArtifacts.push("vmlinuz")
    }
    if (!hasRootfs) {
      missingArtifacts.push("rootfs.img.zst")
    }

    return {
      supportedPlatform,
      platform,
      arch,
      vmRootDir,
      kernelPath,
      initrdPath,
      compressedRootfsPath,
      decompressedRootfsPath,
      hasKernel,
      hasRootfs,
      readyToBoot: supportedPlatform && hasKernel && hasRootfs,
      missingArtifacts
    }
  })

export const syncCoworkPersistenceRuntime: ManagedRuntime.ManagedRuntime<
  FileSystem.FileSystem | Path.Path,
  never
> = ManagedRuntime.make(syncCoworkPersistenceLayer)

export const inspectCoworkVmHostReadiness = (options?: {
  readonly vmRootDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
}): CoworkVmHostReadiness =>
  syncCoworkPersistenceRuntime.runSync(inspectCoworkVmHostReadinessEffect(options))

/**
 * Effect-native per-session copy-on-write scratch disk preparation using `FileSystem.FileSystem`
 * and `Path.Path` plus async `COPYFILE_FICLONE` / sparse truncation.
 */
export const prepareCoworkSessionDiskEffect = (options: {
  readonly baseRootfsPath: string
  readonly sessionDir: string
  readonly scratchBytes?: number | undefined
}): Effect.Effect<
  { readonly sessionRootfsPath: string; readonly sessionScratchPath: string },
  CoworkVmOperationError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    yield* fsSvc
      .makeDirectory(options.sessionDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))
    const sessionRootfsPath = p.join(options.sessionDir, "rootfs-cow.img")
    const sessionScratchPath = p.join(options.sessionDir, "sessiondata.img")

    const rootfsExists = yield* fsSvc
      .exists(sessionRootfsPath)
      .pipe(Effect.orElseSucceed(() => false))
    if (!rootfsExists) {
      yield* Effect.tryPromise({
        try: async () => {
          try {
            await fsp.copyFile(
              options.baseRootfsPath,
              sessionRootfsPath,
              fs.constants.COPYFILE_FICLONE
            )
          } catch {
            await fsp.copyFile(options.baseRootfsPath, sessionRootfsPath)
          }
        },
        catch: toCoworkVmOperationError
      })
    }

    const scratchExists = yield* fsSvc
      .exists(sessionScratchPath)
      .pipe(Effect.orElseSucceed(() => false))
    if (!scratchExists) {
      const scratchBytes = Math.max(16 * 1024 * 1024, options.scratchBytes ?? 512 * 1024 * 1024)
      yield* Effect.tryPromise({
        try: async () => {
          const fh = await fsp.open(sessionScratchPath, "w")
          try {
            await fh.truncate(scratchBytes)
          } finally {
            await fh.close()
          }
        },
        catch: toCoworkVmOperationError
      })
    }

    return { sessionRootfsPath, sessionScratchPath }
  })

/**
 * Creates a per-session copy-on-write scratch disk (`sessiondata.img`) cloned via APFS `cp -c`
 * (`COPYFILE_FICLONE`) from a base image or initialized as a sparse ext4 scratch image.
 */
export const prepareCoworkSessionDisk = (options: {
  readonly baseRootfsPath: string
  readonly sessionDir: string
  readonly scratchBytes?: number | undefined
}): { readonly sessionRootfsPath: string; readonly sessionScratchPath: string } =>
  syncCoworkPersistenceRuntime.runSync(
    Effect.gen(function*() {
      const fsSvc = yield* FileSystem.FileSystem
      const p = yield* Path.Path
      yield* fsSvc.makeDirectory(options.sessionDir, { recursive: true })
      const sessionRootfsPath = p.join(options.sessionDir, "rootfs-cow.img")
      const sessionScratchPath = p.join(options.sessionDir, "sessiondata.img")

      if (!(yield* fsSvc.exists(sessionRootfsPath))) {
        for (const flags of [fs.constants.COPYFILE_FICLONE, 0]) {
          try {
            fs.copyFileSync(options.baseRootfsPath, sessionRootfsPath, flags)
            break
          } catch (err) {
            if (flags === 0) throw err
          }
        }
      }

      if (!(yield* fsSvc.exists(sessionScratchPath))) {
        const scratchBytes = Math.max(16 * 1024 * 1024, options.scratchBytes ?? 512 * 1024 * 1024)
        yield* fsSvc.writeFileString(sessionScratchPath, "")
        fs.truncateSync(sessionScratchPath, scratchBytes)
      }

      return { sessionRootfsPath, sessionScratchPath }
    })
  )

const VIRTUALIZATION_ENTITLEMENTS_PLIST = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  "<dict>",
  "  <key>com.apple.security.virtualization</key>",
  "  <true/>",
  "</dict>",
  "</plist>",
  ""
].join("\n")

const needsCoworkVzBuildEffect = (
  swiftSrc: string,
  binPath: string
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const binExists = yield* fsSvc.exists(binPath).pipe(Effect.orElseSucceed(() => false))
    if (!binExists) return true
    const srcInfo = yield* fsSvc.stat(swiftSrc).pipe(Effect.option)
    const binInfo = yield* fsSvc.stat(binPath).pipe(Effect.option)
    if (Option.isNone(srcInfo) || Option.isNone(binInfo)) return true
    const srcMs = Option.isSome(srcInfo.value.mtime) ? srcInfo.value.mtime.value.getTime() : 0
    const binMs = Option.isSome(binInfo.value.mtime) ? binInfo.value.mtime.value.getTime() : 0
    return srcMs > binMs
  })

export const ensureCompiledCoworkVzRunnerEffect = (
  binDir?: string | undefined
): Effect.Effect<string, CoworkVmOperationError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const outDir = binDir ? p.resolve(binDir) : p.join(os.homedir(), ".openagents", "bin")
    yield* fsSvc
      .makeDirectory(outDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))
    const swiftSrc = p.join(p.dirname(fileURLToPath(import.meta.url)), "oa-cowork-vz.swift")
    const binPath = p.join(outDir, "oa-cowork-vz")
    const plistPath = p.join(outDir, "oa-cowork-vz.entitlements.plist")

    if (yield* needsCoworkVzBuildEffect(swiftSrc, binPath)) {
      yield* fsSvc
        .writeFileString(plistPath, VIRTUALIZATION_ENTITLEMENTS_PLIST)
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* execFileEffect(
        "xcrun",
        ["swiftc", "-parse-as-library", "-O", swiftSrc, "-o", binPath],
        60_000
      )
      yield* execFileEffect(
        "codesign",
        ["--force", "--sign", "-", "--entitlements", plistPath, binPath],
        15_000
      )
    }
    return binPath
  })

export const ensureCompiledCoworkVzRunner = (binDir?: string | undefined): string =>
  syncCoworkPersistenceRuntime.runSync(
    Effect.gen(function*() {
      const fsSvc = yield* FileSystem.FileSystem
      const p = yield* Path.Path
      const outDir = binDir ? p.resolve(binDir) : p.join(os.homedir(), ".openagents", "bin")
      yield* fsSvc.makeDirectory(outDir, { recursive: true })
      const swiftSrc = p.join(p.dirname(fileURLToPath(import.meta.url)), "oa-cowork-vz.swift")
      const binPath = p.join(outDir, "oa-cowork-vz")
      const plistPath = p.join(outDir, "oa-cowork-vz.entitlements.plist")

      if (yield* needsCoworkVzBuildEffect(swiftSrc, binPath)) {
        yield* fsSvc.writeFileString(plistPath, VIRTUALIZATION_ENTITLEMENTS_PLIST)
        execFileSync("xcrun", ["swiftc", "-parse-as-library", "-O", swiftSrc, "-o", binPath], {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 60_000
        })
        execFileSync(
          "codesign",
          ["--force", "--sign", "-", "--entitlements", plistPath, binPath],
          {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 15_000
          }
        )
      }
      return binPath
    })
  )

export interface ActiveCoworkSessionVm {
  readonly sessionId: string
  readonly workspaceRoot: string
  readonly maskedMount: MaskedVirtioFsMountView
  readonly egressPolicy: VsockEgressPolicy
  readonly egressProxy: HostVsockEgressProxyHandle
  readonly router: VsockGuestToolRouter
  readonly checkEgress: (host: string) => ReturnType<typeof evaluateVsockEgressHost>
  readonly syncAndStop: () => Promise<ReadonlyArray<string>>
}

export class CoworkVmManager {
  private readonly vmRootDir: string
  private readonly persistenceRuntime = ManagedRuntime.make(NodePersistenceLayer)
  private readonly sessions = new Map<
    string,
    {
      readonly proc: ChildProcess
      readonly handle: ActiveCoworkSessionVm
    }
  >()

  constructor(options?: { readonly vmRootDir?: string | undefined }) {
    this.vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
  }

  inspectReadiness(): CoworkVmHostReadiness {
    return inspectCoworkVmHostReadiness({ vmRootDir: this.vmRootDir })
  }

  getSessionVm(sessionId: string): ActiveCoworkSessionVm | null {
    return this.sessions.get(sessionId)?.handle ?? null
  }

  private ensureDecompressedBaseRootfsEffect(
    readiness: CoworkVmHostReadiness
  ): Effect.Effect<string, CoworkVmOperationError, FileSystem.FileSystem> {
    return Effect.gen(function*() {
      if (yield* hasNonEmptyFileEffect(readiness.decompressedRootfsPath)) {
        return readiness.decompressedRootfsPath
      }
      yield* execFileEffect(
        "zstd",
        ["-d", "-f", readiness.compressedRootfsPath, "-o", readiness.decompressedRootfsPath],
        120_000
      )
      return readiness.decompressedRootfsPath
    })
  }

  bootSessionVmEffect(options: {
    readonly sessionId: string
    readonly workspaceRoot: string
    readonly egressPolicy?: VsockEgressPolicy | undefined
    readonly customUpstreamResolver?:
      | ((host: string, port: number) => { readonly host: string; readonly port: number } | null)
      | undefined
    readonly cpus?: number | undefined
    readonly memoryMiB?: number | undefined
    readonly bootTimeoutMs?: number | undefined
  }): Effect.Effect<
    ActiveCoworkSessionVm,
    CoworkVmImageMissingError | CoworkVmOperationError | VsockBridgeError,
    FileSystem.FileSystem | Path.Path
  > {
    const self = this
    return Effect.gen(function*() {
      const fsSvc = yield* FileSystem.FileSystem
      const p = yield* Path.Path
      const existing = self.sessions.get(options.sessionId)
      if (existing) {
        return existing.handle
      }

      const readiness = yield* inspectCoworkVmHostReadinessEffect({ vmRootDir: self.vmRootDir })
      if (!readiness.readyToBoot) {
        return yield* Effect.fail(CoworkVmImageMissingError.fromReadiness(readiness))
      }

      const baseRootfs = yield* self.ensureDecompressedBaseRootfsEffect(readiness)
      const safeSid = options.sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
      const sessionDir = p.join(self.vmRootDir, "sessions", safeSid)
      const disks = yield* prepareCoworkSessionDiskEffect({
        baseRootfsPath: baseRootfs,
        sessionDir
      })

      const maskedMount = yield* createMaskedVirtioFsMountViewEffect({
        workspaceRoot: options.workspaceRoot,
        stagingRoot: p.join(sessionDir, "virtiofs"),
        mountTag: DEFAULT_VIRTIOFS_MOUNT_TAG
      }).pipe(Effect.mapError(toCoworkVmOperationError))

      const runnerBin = yield* ensureCompiledCoworkVzRunnerEffect()
      // Keep Unix domain socket paths short (`< 64` bytes) under `/tmp` so Darwin `sun_path` (`104` bytes) never overflows.
      const sockTag = crypto
        .createHash("sha256")
        .update(`${self.vmRootDir}:${options.sessionId}:${process.pid}`)
        .digest("hex")
        .slice(0, 12)
      const unixBridgeSock = p.join("/tmp", `oa-vz-${sockTag}-t.sock`)
      const egressUnixSock = p.join("/tmp", `oa-vz-${sockTag}-e.sock`)
      yield* fsSvc.remove(unixBridgeSock, { force: true }).pipe(Effect.ignore)
      yield* fsSvc.remove(egressUnixSock, { force: true }).pipe(Effect.ignore)

      const egressPolicy = options.egressPolicy ?? {}
      const egressProxy = yield* startHostVsockEgressProxyEffect({
        unixSocketPath: egressUnixSock,
        getPolicy: () => egressPolicy,
        customUpstreamResolver: options.customUpstreamResolver
      })

      const args = [
        "--kernel",
        readiness.kernelPath,
        "--rootfs",
        disks.sessionRootfsPath,
        "--session-disk",
        disks.sessionScratchPath,
        "--mount-dir",
        maskedMount.mountPath,
        "--mount-tag",
        DEFAULT_VIRTIOFS_MOUNT_TAG,
        "--vsock-port",
        String(DEFAULT_COWORK_VSOCK_PORT),
        "--unix-socket",
        unixBridgeSock,
        "--egress-vsock-port",
        String(DEFAULT_COWORK_EGRESS_VSOCK_PORT),
        "--egress-unix-socket",
        egressUnixSock,
        "--cpus",
        String(Math.max(1, options.cpus ?? 2)),
        "--memory-mib",
        String(Math.max(512, options.memoryMiB ?? 2048))
      ]
      if (yield* fsSvc.exists(readiness.initrdPath).pipe(Effect.orElseSucceed(() => false))) {
        args.push("--initrd", readiness.initrdPath)
      }

      const proc = spawn(runnerBin, args, {
        cwd: sessionDir,
        stdio: ["ignore", "pipe", "pipe"]
      })
      let stderrTail = ""
      proc.stderr?.on("data", (chunk: Buffer | string) => {
        stderrTail = `${stderrTail}${typeof chunk === "string" ? chunk : chunk.toString("utf8")}`.slice(
          -4096
        )
      })

      const bootTimeoutMs = Math.max(1_000, options.bootTimeoutMs ?? 20_000)

      const procExitEffect: Effect.Effect<net.Socket, CoworkVmOperationError> = Effect.callback<
        net.Socket,
        CoworkVmOperationError
      >((resume) => {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          resume(
            Effect.fail(
              new CoworkVmOperationError({
                message: `Cowork micro-VM runner exited early before guest vsock handshake (code=${String(proc.exitCode)}, signal=${String(proc.signalCode)}). Stderr: ${stderrTail.trim()}`
              })
            )
          )
          return
        }
        let settled = false
        const cleanup = () => {
          proc.off("exit", onExit)
        }
        const onExit = (code: number | null, sig: NodeJS.Signals | null) => {
          if (settled) return
          settled = true
          cleanup()
          resume(
            Effect.fail(
              new CoworkVmOperationError({
                message: `Cowork micro-VM runner exited early before guest vsock handshake (code=${String(code)}, signal=${String(sig)}). Stderr: ${stderrTail.trim()}`
              })
            )
          )
        }
        proc.once("exit", onExit)
        return Effect.sync(() => {
          if (!settled) {
            settled = true
            cleanup()
          }
        })
      })

      const connectOnceEffect: Effect.Effect<net.Socket, CoworkVmOperationError> = Effect.gen(function*() {
        const sockExists = yield* fsSvc.exists(unixBridgeSock).pipe(Effect.orElseSucceed(() => false))
        if (!sockExists) {
          return yield* Effect.fail(new CoworkVmOperationError({ message: "socket_not_ready" }))
        }
        return yield* Effect.callback<net.Socket, CoworkVmOperationError>((resume) => {
          let settled = false
          const sock = net.createConnection(unixBridgeSock)
          const cleanup = () => {
            sock.off("connect", onConnect)
            sock.off("error", onError)
          }
          const onConnect = () => {
            if (settled) return
            settled = true
            cleanup()
            resume(Effect.succeed(sock))
          }
          const onError = (err: Error) => {
            if (settled) return
            settled = true
            cleanup()
            sock.destroy()
            resume(Effect.fail(toCoworkVmOperationError(err)))
          }
          sock.once("connect", onConnect)
          sock.once("error", onError)
          return Effect.sync(() => {
            if (!settled) {
              settled = true
              cleanup()
              sock.destroy()
            }
          })
        })
      })

      const connectWithRetry = connectOnceEffect.pipe(
        Effect.retry(Schedule.spaced(Duration.millis(50)))
      )

      const socketResult = yield* Effect.raceFirst(connectWithRetry, procExitEffect).pipe(
        Effect.timeoutOption(Duration.millis(bootTimeoutMs)),
        Effect.flatMap((maybeSocket) => {
          if (Option.isNone(maybeSocket)) {
            try {
              proc.kill("SIGKILL")
            } catch (err) {
              recordNonFatalError("desktop/cowork-vm", err, "boot-timeout-sigkill")
            }
            return Effect.fail(
              new CoworkVmOperationError({
                message: `Cowork micro-VM boot timed out after ${bootTimeoutMs} ms. Runner stderr: ${stderrTail.trim()}`
              })
            )
          }
          return Effect.succeed(maybeSocket.value)
        }),
        Effect.tapError(() =>
          Effect.gen(function*() {
            yield* Effect.tryPromise(() => egressProxy.close()).pipe(Effect.ignore)
            yield* fsSvc.remove(unixBridgeSock, { force: true }).pipe(Effect.ignore)
          })
        )
      )

      const router = new VsockGuestToolRouter({
        stream: socketResult,
        hostWorkspaceRoot: options.workspaceRoot
      })

      const syncAndStopEffect = Effect.gen(function*() {
        self.sessions.delete(options.sessionId)
        router.dispose()
        yield* Effect.tryPromise(() => egressProxy.close()).pipe(Effect.ignore)
        try {
          proc.kill("SIGTERM")
        } catch (err) {
          recordNonFatalError("desktop/cowork-vm", err, "stop-sigterm")
        }
        const exitedGracefully = yield* Effect.callback<void>((resume) => {
          if (proc.exitCode !== null || proc.signalCode !== null) {
            resume(Effect.void)
            return
          }
          let settled = false
          const cleanup = () => {
            proc.off("exit", onExit)
          }
          const onExit = () => {
            if (settled) return
            settled = true
            cleanup()
            resume(Effect.void)
          }
          proc.once("exit", onExit)
          return Effect.sync(() => {
            if (!settled) {
              settled = true
              cleanup()
            }
          })
        }).pipe(Effect.timeoutOption(Duration.millis(2_000)))
        if (Option.isNone(exitedGracefully)) {
          try {
            proc.kill("SIGKILL")
          } catch (err) {
            recordNonFatalError("desktop/cowork-vm", err, "stop-sigkill")
          }
        }
        yield* fsSvc.remove(unixBridgeSock, { force: true }).pipe(Effect.ignore)
        yield* maskedMount.syncBackToWorkspaceEffect().pipe(Effect.ignore)
        return maskedMount.getCumulativeSyncedPaths()
      })

      const handle: ActiveCoworkSessionVm = {
        sessionId: options.sessionId,
        workspaceRoot: p.resolve(options.workspaceRoot),
        maskedMount,
        egressPolicy,
        egressProxy,
        router,
        checkEgress: (host: string) => evaluateVsockEgressHost(host, egressPolicy),
        syncAndStop: () => self.persistenceRuntime.runPromise(syncAndStopEffect)
      }

      self.sessions.set(options.sessionId, { proc, handle })
      return handle
    })
  }

  async bootSessionVm(options: {
    readonly sessionId: string
    readonly workspaceRoot: string
    readonly egressPolicy?: VsockEgressPolicy | undefined
    readonly customUpstreamResolver?:
      | ((host: string, port: number) => { readonly host: string; readonly port: number } | null)
      | undefined
    readonly cpus?: number | undefined
    readonly memoryMiB?: number | undefined
    readonly bootTimeoutMs?: number | undefined
  }): Promise<ActiveCoworkSessionVm> {
    const exit = await this.persistenceRuntime.runPromiseExit(this.bootSessionVmEffect(options))
    if (Exit.isFailure(exit)) {
      throw Cause.squash(exit.cause)
    }
    return exit.value
  }

  async disposeAll(): Promise<void> {
    const entries = [...this.sessions.values()]
    this.sessions.clear()
    for (const entry of entries) {
      await entry.handle.syncAndStop()
    }
  }
}
