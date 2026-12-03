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
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { inspectCoworkVmHostReadiness, resolveOpenAgentsVmRoot } from "./coworkVmManager.ts"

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

const downloadFileIfMissing = (url: string, destPath: string, expectedSha256?: string): void => {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
    if (!expectedSha256) return
    const existingSha = crypto
      .createHash("sha256")
      .update(fs.readFileSync(destPath))
      .digest("hex")
    if (existingSha === expectedSha256) return
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  execFileSync("curl", ["-fsSL", "--retry", "2", "-o", destPath, url], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000
  })
  if (expectedSha256) {
    const actual = crypto.createHash("sha256").update(fs.readFileSync(destPath)).digest("hex")
    if (actual !== expectedSha256) {
      fs.rmSync(destPath, { force: true })
      throw new Error(
        `SHA-256 mismatch for downloaded ${url}: expected ${expectedSha256}, got ${actual}`
      )
    }
  }
}

export const ensureCoworkVmProvisioned = (options?: {
  readonly vmRootDir?: string | undefined
  readonly cacheDir?: string | undefined
  readonly forceRebuildInitrd?: boolean | undefined
}): {
  readonly vmRootDir: string
  readonly kernelPath: string
  readonly initrdPath: string
  readonly compressedRootfsPath: string
} => {
  const vmRootDir = resolveOpenAgentsVmRoot(options?.vmRootDir)
  fs.mkdirSync(vmRootDir, { recursive: true })

  const readiness = inspectCoworkVmHostReadiness({ vmRootDir })
  if (
    readiness.readyToBoot &&
    fs.existsSync(readiness.initrdPath) &&
    fs.statSync(readiness.initrdPath).size > 0 &&
    !options?.forceRebuildInitrd
  ) {
    return {
      vmRootDir,
      kernelPath: readiness.kernelPath,
      initrdPath: readiness.initrdPath,
      compressedRootfsPath: readiness.compressedRootfsPath
    }
  }

  const dlCache =
    options?.cacheDir ?? path.join(vmRootDir, ".build-cache")
  fs.mkdirSync(dlCache, { recursive: true })

  const linuxVirtApk = path.join(dlCache, "linux-virt-6.12.120-r0.apk")
  const minirootfsTar = path.join(dlCache, "alpine-minirootfs-3.21.10-aarch64.tar.gz")
  const quickjsApk = path.join(dlCache, "quickjs-0.20240113-r0.apk")

  downloadFileIfMissing(ALPINE_LINUX_VIRT_APK_URL, linuxVirtApk)
  downloadFileIfMissing(ALPINE_MINIROOTFS_URL, minirootfsTar, ALPINE_MINIROOTFS_SHA256)
  downloadFileIfMissing(ALPINE_QUICKJS_APK_URL, quickjsApk)

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-vm-prov-"))
  try {
    const kDir = path.join(workDir, "kernel")
    const rDir = path.join(workDir, "rootfs")
    const qDir = path.join(workDir, "qjs")
    fs.mkdirSync(kDir, { recursive: true })
    fs.mkdirSync(rDir, { recursive: true })
    fs.mkdirSync(qDir, { recursive: true })

    execFileSync("bsdtar", ["-xf", linuxVirtApk, "-C", kDir], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000
    })
    execFileSync("bsdtar", ["-xf", minirootfsTar, "-C", rDir], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000
    })
    execFileSync("bsdtar", ["-xf", quickjsApk, "-C", qDir], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000
    })

    // 1. Extract raw ARM64 Linux Image (`vmlinuz`)
    const vmlinuzVirtPath = path.join(kDir, "boot", "vmlinuz-virt")
    const rawKernel = extractArm64KernelImage(fs.readFileSync(vmlinuzVirtPath))
    fs.writeFileSync(readiness.kernelPath, rawKernel)

    // 2. Copy gunzipped kernel modules into `/lib/oa-modules/` inside initramfs root
    const modVerRoot = path.join(kDir, "lib", "modules")
    const modVerName = fs.readdirSync(modVerRoot).find((d) => d.endsWith("-virt"))
    if (!modVerName) {
      throw new Error("Could not find /lib/modules/*-virt inside linux-virt APK.")
    }
    const oaModDir = path.join(rDir, "lib", "oa-modules")
    fs.mkdirSync(oaModDir, { recursive: true })
    for (const relModGz of REQUIRED_KERNEL_MODULES) {
      const fullGz = path.join(modVerRoot, modVerName, relModGz)
      if (!fs.existsSync(fullGz)) {
        throw new Error(`Missing required Linux guest module: ${relModGz}`)
      }
      const koBytes = zlib.gunzipSync(fs.readFileSync(fullGz))
      const baseKoName = path.basename(relModGz).replace(/\.gz$/, "")
      fs.writeFileSync(path.join(oaModDir, baseKoName), koBytes)
    }

    // 3. Install `qjs`, compile static `oa-cowork-vsockd`, and install `oa-cowork-agent.js` + `/init`
    fs.mkdirSync(path.join(rDir, "usr", "bin"), { recursive: true })
    fs.mkdirSync(path.join(rDir, "usr", "local", "bin"), { recursive: true })
    fs.copyFileSync(path.join(qDir, "usr", "bin", "qjs"), path.join(rDir, "usr", "bin", "qjs"))
    fs.chmodSync(path.join(rDir, "usr", "bin", "qjs"), 0o755)

    const thisDir = path.dirname(fileURLToPath(import.meta.url))
    const cSrc = path.join(thisDir, "oa-cowork-vsockd.c")
    const jsSrc = path.join(thisDir, "oa-cowork-agent.js")
    const vsockdOut = path.join(rDir, "usr", "local", "bin", "oa-cowork-vsockd")
    const agentJsOut = path.join(rDir, "usr", "local", "bin", "oa-cowork-agent.js")

    execFileSync(
      "zig",
      ["cc", "-target", "aarch64-linux-musl", "-O2", "-static", "-pthread", cSrc, "-o", vsockdOut],
      {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000
      }
    )
    fs.chmodSync(vsockdOut, 0o755)
    fs.copyFileSync(jsSrc, agentJsOut)
    fs.chmodSync(agentJsOut, 0o644)

    const initPath = path.join(rDir, "init")
    fs.writeFileSync(initPath, GUEST_INIT_SCRIPT, { encoding: "utf8", mode: 0o755 })
    fs.chmodSync(initPath, 0o755)

    // 4. Pack `initramfs.img` (`newc` cpio.gz with root:root ownership)
    execFileSync(
      "bsdtar",
      ["--format=newc", "--uid", "0", "--gid", "0", "-czf", readiness.initrdPath, "-C", rDir, "."],
      {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000
      }
    )

    // 5. Create compressed base `rootfs.img.zst` block image (64 MiB sparse raw disk)
    const rawDiskPath = path.join(workDir, "rootfs.raw")
    const fd = fs.openSync(rawDiskPath, "w")
    try {
      fs.ftruncateSync(fd, 64 * 1024 * 1024)
    } finally {
      fs.closeSync(fd)
    }
    execFileSync("zstd", ["-1", "-f", rawDiskPath, "-o", readiness.compressedRootfsPath], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000
    })

    return {
      vmRootDir,
      kernelPath: readiness.kernelPath,
      initrdPath: readiness.initrdPath,
      compressedRootfsPath: readiness.compressedRootfsPath
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}
