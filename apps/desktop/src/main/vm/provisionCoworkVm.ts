// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Deterministic Cowork arm64 Linux Micro-VM Artifact Provisioner (`apps/desktop/src/main/vm/provisionCoworkVm.ts`, #14270).
 *
 * Builds `~/.openagents/vm/{vmlinuz,initramfs.img,rootfs.img.zst}` for Apple `Virtualization.framework`:
 *   1. Extracts the uncompressed ARM64 `Image` (`ARMd` magic at `0x38`) from Alpine `v3.21` `linux-virt` EFI-zboot.
 *   2. Compiles the static `aarch64-linux-musl` `oa-cowork-vsockd` bridge daemon via `zig cc`.
 *   3. Packs an `initramfs.img` (`newc` cpio.gz, `uid=0 gid=0`) containing Alpine `3.21.10` minirootfs,
 *      QuickJS (`qjs`), `oa-cowork-vsockd`, `oa-cowork-agent.js`, gunzipped VirtioFS/vsock kernel modules,
 *      and `/init` (`mount -t virtiofs oa_workspace /workspace` + `oa-cowork-vsockd`).
 *   4. Produces a zstd-compressed base `rootfs.img.zst` disk image for `VZVirtioBlockDeviceConfiguration`.
 */
import { execFile, execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { Effect, FileSystem, Option, Path } from "effect"
import {
  CoworkVmOperationError,
  inspectCoworkVmHostReadinessEffect,
  resolveOpenAgentsVmRoot,
  syncCoworkPersistenceRuntime,
  toCoworkVmOperationError
} from "./coworkVmManager.ts"

export const ALPINE_V321_MIRROR = "https://dl-cdn.alpinelinux.org/alpine/v3.21"
export const ALPINE_LINUX_VIRT_APK_URL = `${ALPINE_V321_MIRROR}/main/aarch64/linux-virt-6.12.120-r0.apk`
export const ALPINE_MINIROOTFS_URL = `${ALPINE_V321_MIRROR}/releases/aarch64/alpine-minirootfs-3.21.10-aarch64.tar.gz`
export const ALPINE_MINIROOTFS_SHA256 =
  "fc957a820e80660eec7c1dde2b619385f153f1c04d0eb537449eb6b6c24ba107"
export const ALPINE_QUICKJS_APK_URL = `${ALPINE_V321_MIRROR}/community/aarch64/quickjs-0.20240113-r0.apk`

const REQUIRED_KERNEL_MODULES = [
  "kernel/drivers/char/hw_random/rng-core.ko.gz",
  "kernel/drivers/char/hw_random/virtio-rng.ko.gz",
  "kernel/drivers/virtio/virtio_mmio.ko.gz",
  "kernel/drivers/block/virtio_blk.ko.gz",
  "kernel/fs/fuse/fuse.ko.gz",
  "kernel/fs/fuse/virtiofs.ko.gz",
  "kernel/net/vmw_vsock/vsock.ko.gz",
  "kernel/net/vmw_vsock/vmw_vsock_virtio_transport_common.ko.gz",
  "kernel/net/vmw_vsock/vmw_vsock_virtio_transport.ko.gz"
] as const

const GUEST_INIT_SCRIPT = `#!/bin/sh
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mkdir -p /proc /sys /dev /tmp /run /workspace
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mkdir -p /dev/pts /dev/shm
mount -t devpts devpts /dev/pts 2>/dev/null || true
mount -t tmpfs tmpfs /tmp
mount -t tmpfs tmpfs /run

for mod in rng-core virtio-rng virtio_mmio virtio_blk fuse virtiofs vsock vmw_vsock_virtio_transport_common vmw_vsock_virtio_transport; do
  if [ -f "/lib/oa-modules/\${mod}.ko" ]; then
    insmod "/lib/oa-modules/\${mod}.ko" 2>/dev/null || true
  fi
done

ifconfig lo 127.0.0.1 netmask 255.0.0.0 up 2>/dev/null || ip link set lo up 2>/dev/null || true

MOUNT_TAG="oa_workspace"
TOOL_PORT="10420"
EGRESS_PORT="10421"
for arg in $(cat /proc/cmdline); do
  case "$arg" in
    oa_mount_tag=*) MOUNT_TAG="\${arg#oa_mount_tag=}" ;;
    oa_vsock_port=*) TOOL_PORT="\${arg#oa_vsock_port=}" ;;
    oa_egress_port=*) EGRESS_PORT="\${arg#oa_egress_port=}" ;;
  esac
done

mount -t virtiofs "$MOUNT_TAG" /workspace

/usr/local/bin/oa-cowork-vsockd "$TOOL_PORT" "$EGRESS_PORT"
poweroff -f
`

export interface CoworkVmArtifactDownload {
  readonly url: string
  readonly destPath: string
  readonly expectedSha256?: string | undefined
}

export interface CoworkVmProvisioningPlan {
  readonly vmRootDir: string
  readonly cacheDir: string
  readonly kernelPath: string
  readonly initrdPath: string
  readonly compressedRootfsPath: string
  readonly alreadyProvisioned: boolean
  readonly linuxVirtApk: string
  readonly minirootfsTar: string
  readonly quickjsApk: string
  readonly downloadsNeeded: ReadonlyArray<CoworkVmArtifactDownload>
}

/**
 * Extracts a raw ARM64 `Image` (`ARMd` magic at byte `0x38`) from an EFI `zimg` zboot kernel image
 * (or returns the buffer directly if it already carries the `ARMd` header).
 */
export const extractArm64KernelImage = (vmlinuzBytes: Buffer): Buffer => {
  if (vmlinuzBytes.length > 0x40 && vmlinuzBytes.subarray(0x38, 0x3c).toString("ascii") === "ARMd") {
    return vmlinuzBytes
  }
  if (
    vmlinuzBytes.length > 0x24 &&
    vmlinuzBytes.subarray(0, 2).toString("ascii") === "MZ" &&
    vmlinuzBytes.subarray(4, 8).toString("ascii") === "zimg"
  ) {
    const payloadOffset = vmlinuzBytes.readUInt32LE(0x08)
    const payloadSize = vmlinuzBytes.readUInt32LE(0x0c)
    const compType = vmlinuzBytes.subarray(0x18, 0x20).toString("ascii").replace(/\0+$/, "")
    const payload = vmlinuzBytes.subarray(payloadOffset, payloadOffset + payloadSize)
    if (compType === "gzip") {
      const raw = zlib.gunzipSync(payload)
      if (raw.length > 0x40 && raw.subarray(0x38, 0x3c).toString("ascii") === "ARMd") {
        return raw
      }
    }
  }
  throw new Error(
    "Unsupported arm64 kernel image format: expected raw ARM64 Image (ARMd) or gzip EFI zboot (MZ/zimg)."
  )
}

const isCachedArtifactValidEffect = (
  item: CoworkVmArtifactDownload
): Effect.Effect<boolean, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const present = yield* fsSvc.exists(item.destPath).pipe(Effect.orElseSucceed(() => false))
    if (!present) return false
    const stOpt = yield* fsSvc.stat(item.destPath).pipe(Effect.option)
    if (Option.isNone(stOpt) || Number(stOpt.value.size) <= 0) return false
    if (!item.expectedSha256) return true
    const bytesOpt = yield* fsSvc.readFile(item.destPath).pipe(Effect.option)
    if (Option.isNone(bytesOpt)) return false
    const existingSha = crypto.createHash("sha256").update(bytesOpt.value).digest("hex")
    return existingSha === item.expectedSha256
  })

/**
 * Pure Effect `FileSystem` + `Path` provisioning planner: inspects host readiness,
 * initrd presence, and cached build artifacts (including SHA-256 verification) with zero disk assumptions.
 */
export const planCoworkVmProvisioningEffect = (options?: {
  readonly vmRootDir?: string | undefined
  readonly cacheDir?: string | undefined
  readonly forceRebuildInitrd?: boolean | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
}): Effect.Effect<CoworkVmProvisioningPlan, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
    const readiness = yield* inspectCoworkVmHostReadinessEffect({
      vmRootDir,
      platform: options?.platform,
      arch: options?.arch
    })
    const initrdStat = yield* fsSvc.stat(readiness.initrdPath).pipe(Effect.option)
    const hasInitrd = Option.isSome(initrdStat) && Number(initrdStat.value.size) > 0
    const alreadyProvisioned =
      readiness.readyToBoot && hasInitrd && !options?.forceRebuildInitrd

    const cacheDir = options?.cacheDir ?? p.join(vmRootDir, ".build-cache")
    const linuxVirtApk = p.join(cacheDir, "linux-virt-6.12.120-r0.apk")
    const minirootfsTar = p.join(cacheDir, "alpine-minirootfs-3.21.10-aarch64.tar.gz")
    const quickjsApk = p.join(cacheDir, "quickjs-0.20240113-r0.apk")

    const allDownloads: ReadonlyArray<CoworkVmArtifactDownload> = [
      { url: ALPINE_LINUX_VIRT_APK_URL, destPath: linuxVirtApk },
      {
        url: ALPINE_MINIROOTFS_URL,
        destPath: minirootfsTar,
        expectedSha256: ALPINE_MINIROOTFS_SHA256
      },
      { url: ALPINE_QUICKJS_APK_URL, destPath: quickjsApk }
    ]

    const downloadsNeeded: Array<CoworkVmArtifactDownload> = []
    if (!alreadyProvisioned) {
      for (const item of allDownloads) {
        if (!(yield* isCachedArtifactValidEffect(item))) {
          downloadsNeeded.push(item)
        }
      }
    }

    return {
      vmRootDir,
      cacheDir,
      kernelPath: readiness.kernelPath,
      initrdPath: readiness.initrdPath,
      compressedRootfsPath: readiness.compressedRootfsPath,
      alreadyProvisioned,
      linuxVirtApk,
      minirootfsTar,
      quickjsApk,
      downloadsNeeded
    }
  })

/**
 * Stages the raw ARM64 Linux `Image`, gunzipped VirtioFS/vsock guest kernel modules,
 * and `/init` script through Effect `FileSystem.FileSystem` and `Path.Path`.
 */
export const stageCoworkVmKernelAndModulesEffect = (params: {
  readonly kDir: string
  readonly rDir: string
  readonly kernelPath: string
}): Effect.Effect<
  { readonly modVerName: string; readonly stagedModules: ReadonlyArray<string>; readonly initPath: string },
  CoworkVmOperationError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const p = yield* Path.Path

    const vmlinuzVirtPath = p.join(params.kDir, "boot", "vmlinuz-virt")
    const vmlinuzBytes = yield* fsSvc
      .readFile(vmlinuzVirtPath)
      .pipe(Effect.mapError(toCoworkVmOperationError))
    const rawKernel = yield* Effect.try({
      try: () => extractArm64KernelImage(Buffer.from(vmlinuzBytes)),
      catch: toCoworkVmOperationError
    })
    yield* fsSvc
      .writeFile(params.kernelPath, rawKernel)
      .pipe(Effect.mapError(toCoworkVmOperationError))

    const modVerRoot = p.join(params.kDir, "lib", "modules")
    const modEntries = yield* fsSvc
      .readDirectory(modVerRoot)
      .pipe(Effect.mapError(toCoworkVmOperationError))
    const modVerName = modEntries.find((d) => d.endsWith("-virt"))
    if (!modVerName) {
      return yield* Effect.fail(
        new CoworkVmOperationError({
          message: "Could not find /lib/modules/*-virt inside linux-virt APK."
        })
      )
    }

    const oaModDir = p.join(params.rDir, "lib", "oa-modules")
    yield* fsSvc
      .makeDirectory(oaModDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))

    const stagedModules: Array<string> = []
    for (const relModGz of REQUIRED_KERNEL_MODULES) {
      const fullGz = p.join(modVerRoot, modVerName, relModGz)
      const present = yield* fsSvc.exists(fullGz).pipe(Effect.orElseSucceed(() => false))
      if (!present) {
        return yield* Effect.fail(
          new CoworkVmOperationError({ message: `Missing required Linux guest module: ${relModGz}` })
        )
      }
      const gzBytes = yield* fsSvc
        .readFile(fullGz)
        .pipe(Effect.mapError(toCoworkVmOperationError))
      const koBytes = yield* Effect.try({
        try: () => zlib.gunzipSync(gzBytes),
        catch: toCoworkVmOperationError
      })
      const baseKoName = p.basename(relModGz).replace(/\.gz$/, "")
      yield* fsSvc
        .writeFile(p.join(oaModDir, baseKoName), koBytes)
        .pipe(Effect.mapError(toCoworkVmOperationError))
      stagedModules.push(baseKoName)
    }

    const initPath = p.join(params.rDir, "init")
    yield* fsSvc
      .writeFileString(initPath, GUEST_INIT_SCRIPT)
      .pipe(Effect.mapError(toCoworkVmOperationError))

    return { modVerName, stagedModules, initPath }
  })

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

export const ensureCoworkVmProvisionedEffect = (options?: {
  readonly vmRootDir?: string | undefined
  readonly cacheDir?: string | undefined
  readonly forceRebuildInitrd?: boolean | undefined
}): Effect.Effect<
  {
    readonly vmRootDir: string
    readonly kernelPath: string
    readonly initrdPath: string
    readonly compressedRootfsPath: string
  },
  CoworkVmOperationError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
    yield* fsSvc
      .makeDirectory(vmRootDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))

    const plan = yield* planCoworkVmProvisioningEffect({
      ...options,
      vmRootDir
    })
    if (plan.alreadyProvisioned) {
      return {
        vmRootDir: plan.vmRootDir,
        kernelPath: plan.kernelPath,
        initrdPath: plan.initrdPath,
        compressedRootfsPath: plan.compressedRootfsPath
      }
    }

    yield* fsSvc
      .makeDirectory(plan.cacheDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))

    for (const item of plan.downloadsNeeded) {
      yield* fsSvc
        .makeDirectory(p.dirname(item.destPath), { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* execFileEffect("curl", ["-fsSL", "--retry", "2", "-o", item.destPath, item.url], 120_000)
      if (item.expectedSha256) {
        const bytes = yield* fsSvc
          .readFile(item.destPath)
          .pipe(Effect.mapError(toCoworkVmOperationError))
        const actual = crypto.createHash("sha256").update(bytes).digest("hex")
        if (actual !== item.expectedSha256) {
          yield* fsSvc.remove(item.destPath, { force: true }).pipe(Effect.ignore)
          return yield* Effect.fail(
            new CoworkVmOperationError({
              message: `SHA-256 mismatch for downloaded ${item.url}: expected ${item.expectedSha256}, got ${actual}`
            })
          )
        }
      }
    }

    const workDir = yield* Effect.tryPromise({
      try: () => fsp.mkdtemp(p.join(os.tmpdir(), "oa-vm-prov-")),
      catch: toCoworkVmOperationError
    })

    return yield* Effect.gen(function*() {
      const kDir = p.join(workDir, "kernel")
      const rDir = p.join(workDir, "rootfs")
      const qDir = p.join(workDir, "qjs")
      yield* fsSvc
        .makeDirectory(kDir, { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc
        .makeDirectory(rDir, { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc
        .makeDirectory(qDir, { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))

      yield* execFileEffect("bsdtar", ["-xf", plan.linuxVirtApk, "-C", kDir], 60_000)
      yield* execFileEffect("bsdtar", ["-xf", plan.minirootfsTar, "-C", rDir], 60_000)
      yield* execFileEffect("bsdtar", ["-xf", plan.quickjsApk, "-C", qDir], 60_000)

      const staged = yield* stageCoworkVmKernelAndModulesEffect({
        kDir,
        rDir,
        kernelPath: plan.kernelPath
      })

      yield* fsSvc
        .makeDirectory(p.join(rDir, "usr", "bin"), { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc
        .makeDirectory(p.join(rDir, "usr", "local", "bin"), { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))

      const qjsDst = p.join(rDir, "usr", "bin", "qjs")
      const qjsBytes = yield* fsSvc
        .readFile(p.join(qDir, "usr", "bin", "qjs"))
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc.writeFile(qjsDst, qjsBytes).pipe(Effect.mapError(toCoworkVmOperationError))

      const thisDir = p.dirname(fileURLToPath(import.meta.url))
      const cSrc = p.join(thisDir, "oa-cowork-vsockd.c")
      const jsSrc = p.join(thisDir, "oa-cowork-agent.js")
      const vsockdOut = p.join(rDir, "usr", "local", "bin", "oa-cowork-vsockd")
      const agentJsOut = p.join(rDir, "usr", "local", "bin", "oa-cowork-agent.js")

      yield* execFileEffect(
        "zig",
        ["cc", "-target", "aarch64-linux-musl", "-O2", "-static", "-pthread", cSrc, "-o", vsockdOut],
        120_000
      )
      const jsBytes = yield* fsSvc
        .readFile(jsSrc)
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc.writeFile(agentJsOut, jsBytes).pipe(Effect.mapError(toCoworkVmOperationError))

      yield* Effect.tryPromise({
        try: async () => {
          await fsp.chmod(qjsDst, 0o755)
          await fsp.chmod(vsockdOut, 0o755)
          await fsp.chmod(agentJsOut, 0o644)
          await fsp.chmod(staged.initPath, 0o755)
        },
        catch: toCoworkVmOperationError
      })

      yield* execFileEffect(
        "bsdtar",
        ["--format=newc", "--uid", "0", "--gid", "0", "-czf", plan.initrdPath, "-C", rDir, "."],
        120_000
      )

      const rawDiskPath = p.join(workDir, "rootfs.raw")
      yield* Effect.tryPromise({
        try: async () => {
          const fh = await fsp.open(rawDiskPath, "w")
          try {
            await fh.truncate(64 * 1024 * 1024)
          } finally {
            await fh.close()
          }
        },
        catch: toCoworkVmOperationError
      })
      yield* execFileEffect("zstd", ["-1", "-f", rawDiskPath, "-o", plan.compressedRootfsPath], 60_000)

      return {
        vmRootDir: plan.vmRootDir,
        kernelPath: plan.kernelPath,
        initrdPath: plan.initrdPath,
        compressedRootfsPath: plan.compressedRootfsPath
      }
    }).pipe(Effect.ensuring(fsSvc.remove(workDir, { recursive: true, force: true }).pipe(Effect.ignore)))
  })

const ensureCoworkVmProvisionedSyncEffect = (options?: {
  readonly vmRootDir?: string | undefined
  readonly cacheDir?: string | undefined
  readonly forceRebuildInitrd?: boolean | undefined
}): Effect.Effect<
  {
    readonly vmRootDir: string
    readonly kernelPath: string
    readonly initrdPath: string
    readonly compressedRootfsPath: string
  },
  CoworkVmOperationError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fsSvc = yield* FileSystem.FileSystem
    const p = yield* Path.Path
    const vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
    yield* fsSvc
      .makeDirectory(vmRootDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))

    const plan = yield* planCoworkVmProvisioningEffect({ ...options, vmRootDir })
    if (plan.alreadyProvisioned) {
      return {
        vmRootDir: plan.vmRootDir,
        kernelPath: plan.kernelPath,
        initrdPath: plan.initrdPath,
        compressedRootfsPath: plan.compressedRootfsPath
      }
    }

    yield* fsSvc
      .makeDirectory(plan.cacheDir, { recursive: true })
      .pipe(Effect.mapError(toCoworkVmOperationError))
    for (const item of plan.downloadsNeeded) {
      yield* fsSvc
        .makeDirectory(p.dirname(item.destPath), { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* Effect.try({
        try: () => {
          execFileSync("curl", ["-fsSL", "--retry", "2", "-o", item.destPath, item.url], {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 120_000
          })
        },
        catch: toCoworkVmOperationError
      })
      if (item.expectedSha256) {
        const bytes = yield* fsSvc
          .readFile(item.destPath)
          .pipe(Effect.mapError(toCoworkVmOperationError))
        const actual = crypto.createHash("sha256").update(bytes).digest("hex")
        if (actual !== item.expectedSha256) {
          yield* fsSvc.remove(item.destPath, { force: true }).pipe(Effect.ignore)
          return yield* Effect.fail(
            new CoworkVmOperationError({
              message: `SHA-256 mismatch for downloaded ${item.url}: expected ${item.expectedSha256}, got ${actual}`
            })
          )
        }
      }
    }

    const workDir = p.join(os.tmpdir(), `oa-vm-prov-${crypto.randomBytes(6).toString("hex")}`)
    yield* fsSvc
      .makeDirectory(workDir, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(toCoworkVmOperationError))

    return yield* Effect.gen(function*() {
      const kDir = p.join(workDir, "kernel")
      const rDir = p.join(workDir, "rootfs")
      const qDir = p.join(workDir, "qjs")
      yield* fsSvc
        .makeDirectory(kDir, { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc
        .makeDirectory(rDir, { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc
        .makeDirectory(qDir, { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))

      yield* Effect.try({
        try: () => {
          execFileSync("bsdtar", ["-xf", plan.linuxVirtApk, "-C", kDir], {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 60_000
          })
          execFileSync("bsdtar", ["-xf", plan.minirootfsTar, "-C", rDir], {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 60_000
          })
          execFileSync("bsdtar", ["-xf", plan.quickjsApk, "-C", qDir], {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 60_000
          })
        },
        catch: toCoworkVmOperationError
      })

      const staged = yield* stageCoworkVmKernelAndModulesEffect({
        kDir,
        rDir,
        kernelPath: plan.kernelPath
      })

      yield* fsSvc
        .makeDirectory(p.join(rDir, "usr", "bin"), { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc
        .makeDirectory(p.join(rDir, "usr", "local", "bin"), { recursive: true })
        .pipe(Effect.mapError(toCoworkVmOperationError))
      const qjsDst = p.join(rDir, "usr", "bin", "qjs")
      const qjsBytes = yield* fsSvc
        .readFile(p.join(qDir, "usr", "bin", "qjs"))
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc.writeFile(qjsDst, qjsBytes).pipe(Effect.mapError(toCoworkVmOperationError))

      const thisDir = p.dirname(fileURLToPath(import.meta.url))
      const cSrc = p.join(thisDir, "oa-cowork-vsockd.c")
      const jsSrc = p.join(thisDir, "oa-cowork-agent.js")
      const vsockdOut = p.join(rDir, "usr", "local", "bin", "oa-cowork-vsockd")
      const agentJsOut = p.join(rDir, "usr", "local", "bin", "oa-cowork-agent.js")

      yield* Effect.try({
        try: () => {
          execFileSync(
            "zig",
            ["cc", "-target", "aarch64-linux-musl", "-O2", "-static", "-pthread", cSrc, "-o", vsockdOut],
            {
              stdio: ["ignore", "pipe", "pipe"],
              timeout: 120_000
            }
          )
        },
        catch: toCoworkVmOperationError
      })
      const jsBytes = yield* fsSvc
        .readFile(jsSrc)
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* fsSvc.writeFile(agentJsOut, jsBytes).pipe(Effect.mapError(toCoworkVmOperationError))

      yield* Effect.try({
        try: () => {
          for (const [target, mode] of [
            [qjsDst, 0o755],
            [vsockdOut, 0o755],
            [agentJsOut, 0o644],
            [staged.initPath, 0o755]
          ] as const) {
            fs.chmodSync(target, mode)
          }
          execFileSync(
            "bsdtar",
            ["--format=newc", "--uid", "0", "--gid", "0", "-czf", plan.initrdPath, "-C", rDir, "."],
            {
              stdio: ["ignore", "pipe", "pipe"],
              timeout: 120_000
            }
          )
        },
        catch: toCoworkVmOperationError
      })

      const rawDiskPath = p.join(workDir, "rootfs.raw")
      yield* fsSvc
        .writeFileString(rawDiskPath, "")
        .pipe(Effect.mapError(toCoworkVmOperationError))
      yield* Effect.try({
        try: () => {
          fs.truncateSync(rawDiskPath, 64 * 1024 * 1024)
          execFileSync("zstd", ["-1", "-f", rawDiskPath, "-o", plan.compressedRootfsPath], {
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 60_000
          })
        },
        catch: toCoworkVmOperationError
      })

      return {
        vmRootDir: plan.vmRootDir,
        kernelPath: plan.kernelPath,
        initrdPath: plan.initrdPath,
        compressedRootfsPath: plan.compressedRootfsPath
      }
    }).pipe(
      Effect.ensuring(fsSvc.remove(workDir, { recursive: true, force: true }).pipe(Effect.ignore))
    )
  })

export const ensureCoworkVmProvisioned = (options?: {
  readonly vmRootDir?: string | undefined
  readonly cacheDir?: string | undefined
  readonly forceRebuildInitrd?: boolean | undefined
}): {
  readonly vmRootDir: string
  readonly kernelPath: string
  readonly initrdPath: string
  readonly compressedRootfsPath: string
} => syncCoworkPersistenceRuntime.runSync(ensureCoworkVmProvisionedSyncEffect(options))
