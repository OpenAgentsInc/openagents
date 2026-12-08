import { Schema } from "effect"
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
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createMaskedVirtioFsMountView,
  DEFAULT_VIRTIOFS_MOUNT_TAG,
  type MaskedVirtioFsMountView
} from "./secretMasker.ts"
import {
  evaluateVsockEgressHost,
  type HostVsockEgressProxyHandle,
  startHostVsockEgressProxy,
  VsockGuestToolRouter,
  type VsockEgressPolicy
} from "./vsockBridge.ts"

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

export const inspectCoworkVmHostReadiness = (options?: {
  readonly vmRootDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
}): CoworkVmHostReadiness => {
  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch
  const supportedPlatform = platform === "darwin" && arch === "arm64"
  const vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
  const kernelPath = path.join(vmRootDir, "vmlinuz")
  const initrdPath = path.join(vmRootDir, "initramfs.img")
  const compressedRootfsPath = path.join(vmRootDir, "rootfs.img.zst")
  const decompressedRootfsPath = path.join(vmRootDir, "rootfs.img")

  const hasKernel = fs.existsSync(kernelPath) && fs.statSync(kernelPath).size > 0
  const hasCompressedRootfs =
    fs.existsSync(compressedRootfsPath) && fs.statSync(compressedRootfsPath).size > 0
  const hasDecompressedRootfs =
    fs.existsSync(decompressedRootfsPath) && fs.statSync(decompressedRootfsPath).size > 0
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
}

/**
 * Creates a per-session copy-on-write scratch disk (`sessiondata.img`) cloned via APFS `cp -c`
 * (`COPYFILE_FICLONE`) from a base image or initialized as a sparse ext4 scratch image.
 */
export const prepareCoworkSessionDisk = (options: {
  readonly baseRootfsPath: string
  readonly sessionDir: string
  readonly scratchBytes?: number | undefined
}): { readonly sessionRootfsPath: string; readonly sessionScratchPath: string } => {
  fs.mkdirSync(options.sessionDir, { recursive: true })
  const sessionRootfsPath = path.join(options.sessionDir, "rootfs-cow.img")
  const sessionScratchPath = path.join(options.sessionDir, "sessiondata.img")

  if (!fs.existsSync(sessionRootfsPath)) {
    try {
      fs.copyFileSync(options.baseRootfsPath, sessionRootfsPath, fs.constants.COPYFILE_FICLONE)
    } catch {
      fs.copyFileSync(options.baseRootfsPath, sessionRootfsPath)
    }
  }

  if (!fs.existsSync(sessionScratchPath)) {
    const scratchBytes = Math.max(16 * 1024 * 1024, options.scratchBytes ?? 512 * 1024 * 1024)
    const fd = fs.openSync(sessionScratchPath, "w")
    try {
      fs.ftruncateSync(fd, scratchBytes)
    } finally {
      fs.closeSync(fd)
    }
  }

  return { sessionRootfsPath, sessionScratchPath }
}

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

export const ensureCompiledCoworkVzRunner = (binDir?: string | undefined): string => {
  const outDir = binDir ? path.resolve(binDir) : path.join(os.homedir(), ".openagents", "bin")
  fs.mkdirSync(outDir, { recursive: true })
  const swiftSrc = path.join(path.dirname(fileURLToPath(import.meta.url)), "oa-cowork-vz.swift")
  const binPath = path.join(outDir, "oa-cowork-vz")
  const plistPath = path.join(outDir, "oa-cowork-vz.entitlements.plist")

  const needsBuild =
    !fs.existsSync(binPath) ||
    fs.statSync(swiftSrc).mtimeMs > fs.statSync(binPath).mtimeMs
  if (needsBuild) {
    fs.writeFileSync(plistPath, VIRTUALIZATION_ENTITLEMENTS_PLIST, "utf8")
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
}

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

  private ensureDecompressedBaseRootfs(readiness: CoworkVmHostReadiness): string {
    if (
      fs.existsSync(readiness.decompressedRootfsPath) &&
      fs.statSync(readiness.decompressedRootfsPath).size > 0
    ) {
      return readiness.decompressedRootfsPath
    }
    execFileSync(
      "zstd",
      ["-d", "-f", readiness.compressedRootfsPath, "-o", readiness.decompressedRootfsPath],
      {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000
      }
    )
    return readiness.decompressedRootfsPath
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
    const existing = this.sessions.get(options.sessionId)
    if (existing) {
      return existing.handle
    }

    const readiness = this.inspectReadiness()
    if (!readiness.readyToBoot) {
      throw CoworkVmImageMissingError.fromReadiness(readiness)
    }

    const baseRootfs = this.ensureDecompressedBaseRootfs(readiness)
    const safeSid = options.sessionId.replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
    const sessionDir = path.join(this.vmRootDir, "sessions", safeSid)
    const disks = prepareCoworkSessionDisk({
      baseRootfsPath: baseRootfs,
      sessionDir
    })

    const maskedMount = createMaskedVirtioFsMountView({
      workspaceRoot: options.workspaceRoot,
      stagingRoot: path.join(sessionDir, "virtiofs"),
      mountTag: DEFAULT_VIRTIOFS_MOUNT_TAG
    })

    const runnerBin = ensureCompiledCoworkVzRunner()
    // Keep Unix domain socket paths short (`< 64` bytes) under `/tmp` so Darwin `sun_path` (`104` bytes) never overflows.
    const sockTag = crypto
      .createHash("sha256")
      .update(`${this.vmRootDir}:${options.sessionId}:${process.pid}`)
      .digest("hex")
      .slice(0, 12)
    const unixBridgeSock = path.join("/tmp", `oa-vz-${sockTag}-t.sock`)
    const egressUnixSock = path.join("/tmp", `oa-vz-${sockTag}-e.sock`)
    fs.rmSync(unixBridgeSock, { force: true })
    fs.rmSync(egressUnixSock, { force: true })

    const egressPolicy = options.egressPolicy ?? {}
    const egressProxy = await startHostVsockEgressProxy({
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
    if (fs.existsSync(readiness.initrdPath)) {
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
    let socket: net.Socket
    try {
      socket = await new Promise<net.Socket>((resolve, reject) => {
        const deadline = setTimeout(() => {
          proc.kill("SIGKILL")
          reject(
            new Error(
              `Cowork micro-VM boot timed out after ${bootTimeoutMs} ms. Runner stderr: ${stderrTail.trim()}`
            )
          )
        }, bootTimeoutMs)

        proc.once("exit", (code, sig) => {
          clearTimeout(deadline)
          reject(
            new Error(
              `Cowork micro-VM runner exited early before guest vsock handshake (code=${String(code)}, signal=${String(sig)}). Stderr: ${stderrTail.trim()}`
            )
          )
        })

        const tryConnect = (): void => {
          if (!fs.existsSync(unixBridgeSock)) {
            const retry = setTimeout(tryConnect, 50)
            retry.unref?.()
            return
          }
          const sock = net.createConnection(unixBridgeSock)
          sock.once("connect", () => {
            clearTimeout(deadline)
            resolve(sock)
          })
          sock.once("error", () => {
            sock.destroy()
            const retry = setTimeout(tryConnect, 60)
            retry.unref?.()
          })
        }
        tryConnect()
      })
    } catch (err) {
      await egressProxy.close().catch(() => undefined)
      fs.rmSync(unixBridgeSock, { force: true })
      throw err
    }

    const router = new VsockGuestToolRouter({
      stream: socket,
      hostWorkspaceRoot: options.workspaceRoot
    })

    const handle: ActiveCoworkSessionVm = {
      sessionId: options.sessionId,
      workspaceRoot: path.resolve(options.workspaceRoot),
      maskedMount,
      egressPolicy,
      egressProxy,
      router,
      checkEgress: (host: string) => evaluateVsockEgressHost(host, egressPolicy),
      syncAndStop: async () => {
        this.sessions.delete(options.sessionId)
        router.dispose()
        await egressProxy.close().catch(() => undefined)
        try {
          proc.kill("SIGTERM")
        } catch {
          // already exited
        }
        await new Promise<void>((resolve) => {
          if (proc.exitCode !== null || proc.signalCode !== null) {
            resolve()
            return
          }
          const killTimer = setTimeout(() => {
            try {
              proc.kill("SIGKILL")
            } catch {
              // ignore
            }
            resolve()
          }, 2_000)
          killTimer.unref?.()
          proc.once("exit", () => {
            clearTimeout(killTimer)
            resolve()
          })
        })
        fs.rmSync(unixBridgeSock, { force: true })
        maskedMount.syncBackToWorkspace()
        return maskedMount.getCumulativeSyncedPaths()
      }
    }

    this.sessions.set(options.sessionId, { proc, handle })
    return handle
  }

  async disposeAll(): Promise<void> {
    const entries = [...this.sessions.values()]
    this.sessions.clear()
    for (const entry of entries) {
      await entry.handle.syncAndStop()
    }
  }
}
