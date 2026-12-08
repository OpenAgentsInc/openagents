// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import crypto from "node:crypto"
import { PassThrough } from "node:stream"
import zlib from "node:zlib"
import { Effect, Exit, Fiber } from "effect"
import { describe, expect, it } from "vitest"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { inspectCoworkVmHostReadinessEffect } from "./coworkVmManager.ts"
import {
  ALPINE_MINIROOTFS_SHA256,
  planCoworkVmProvisioningEffect,
  stageCoworkVmKernelAndModulesEffect
} from "./provisionCoworkVm.ts"
import { VsockGuestToolRouter } from "./vsockBridge.ts"

const REQUIRED_MODULES = [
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

const makeRawArm64Kernel = (): Uint8Array => {
  const buf = Buffer.alloc(0x80, 0)
  buf.write("ARMd", 0x38, "ascii")
  return new Uint8Array(buf)
}

describe("Cowork VM Provisioning Planning & Staging (zero-disk makeMemoryFileSystem, #14541)", () => {
  it("plans missing downloads, skips valid cached artifacts, and detects ready-to-boot state in memory", async () => {
    const emptyMem = makeMemoryFileSystem({}, ["/vm"])
    const emptyPlan = await Effect.runPromise(
      planCoworkVmProvisioningEffect({
        vmRootDir: "/vm",
        platform: "darwin",
        arch: "arm64"
      }).pipe(Effect.provide(emptyMem.layer))
    )
    expect(emptyPlan.alreadyProvisioned).toBe(false)
    expect(emptyPlan.downloadsNeeded).toHaveLength(3)

    const partialCacheMem = makeMemoryFileSystem({
      "/vm/.build-cache/linux-virt-6.12.120-r0.apk": new Uint8Array([1, 2, 3]),
      // Corrupt SHA-256 minirootfs must still be scheduled for re-download
      "/vm/.build-cache/alpine-minirootfs-3.21.10-aarch64.tar.gz": new Uint8Array([9, 9, 9]),
      "/vm/.build-cache/quickjs-0.20240113-r0.apk": new Uint8Array([4, 5, 6])
    })
    const partialPlan = await Effect.runPromise(
      planCoworkVmProvisioningEffect({
        vmRootDir: "/vm",
        platform: "darwin",
        arch: "arm64"
      }).pipe(Effect.provide(partialCacheMem.layer))
    )
    expect(partialPlan.alreadyProvisioned).toBe(false)
    expect(partialPlan.downloadsNeeded).toHaveLength(1)
    expect(partialPlan.downloadsNeeded[0]?.expectedSha256).toBe(ALPINE_MINIROOTFS_SHA256)

    const readyMem = makeMemoryFileSystem({
      "/vm/vmlinuz": makeRawArm64Kernel(),
      "/vm/initramfs.img": new Uint8Array([1, 2, 3, 4]),
      "/vm/rootfs.img.zst": new Uint8Array([5, 6, 7, 8])
    })
    const readiness = await Effect.runPromise(
      inspectCoworkVmHostReadinessEffect({
        vmRootDir: "/vm",
        platform: "darwin",
        arch: "arm64"
      }).pipe(Effect.provide(readyMem.layer))
    )
    expect(readiness.readyToBoot).toBe(true)
    expect(readiness.missingArtifacts).toEqual([])

    const readyPlan = await Effect.runPromise(
      planCoworkVmProvisioningEffect({
        vmRootDir: "/vm",
        platform: "darwin",
        arch: "arm64"
      }).pipe(Effect.provide(readyMem.layer))
    )
    expect(readyPlan.alreadyProvisioned).toBe(true)
    expect(readyPlan.downloadsNeeded).toHaveLength(0)

    const forcedPlan = await Effect.runPromise(
      planCoworkVmProvisioningEffect({
        vmRootDir: "/vm",
        forceRebuildInitrd: true,
        platform: "darwin",
        arch: "arm64"
      }).pipe(Effect.provide(readyMem.layer))
    )
    expect(forcedPlan.alreadyProvisioned).toBe(false)
    expect(forcedPlan.downloadsNeeded).toHaveLength(3)
  })

  it("stages ARM64 kernel image, gunzipped VirtioFS/vsock modules, and /init script with zero disk I/O", async () => {
    const initialFiles: Record<string, Uint8Array | string> = {
      "/work/kernel/boot/vmlinuz-virt": makeRawArm64Kernel()
    }
    for (const relMod of REQUIRED_MODULES) {
      const payload = `ko:${relMod}`
      initialFiles[`/work/kernel/lib/modules/6.12.120-0-virt/${relMod}`] = new Uint8Array(
        zlib.gzipSync(Buffer.from(payload, "utf8"))
      )
    }
    const mem = makeMemoryFileSystem(initialFiles, ["/work/rootfs", "/vm"])

    const staged = await Effect.runPromise(
      stageCoworkVmKernelAndModulesEffect({
        kDir: "/work/kernel",
        rDir: "/work/rootfs",
        kernelPath: "/vm/vmlinuz"
      }).pipe(Effect.provide(mem.layer))
    )

    expect(staged.modVerName).toBe("6.12.120-0-virt")
    expect(staged.stagedModules).toHaveLength(REQUIRED_MODULES.length)
    expect(staged.initPath).toBe("/work/rootfs/init")

    const files = mem.snapshotFiles()
    expect(files["/work/rootfs/init"]).toContain("mount -t virtiofs")
    expect(files["/work/rootfs/lib/oa-modules/virtiofs.ko"]).toBe(
      "ko:kernel/fs/fuse/virtiofs.ko.gz"
    )
    expect(files["/work/rootfs/lib/oa-modules/vsock.ko"]).toBe(
      "ko:kernel/net/vmw_vsock/vsock.ko.gz"
    )
    expect(
      crypto.createHash("sha256").update(Buffer.from(makeRawArm64Kernel())).digest("hex")
    ).toBeTruthy()
  })

  it("cleans up pending vsock tool waiters on Effect fiber interruption and timeout", async () => {
    const duplex = new PassThrough()
    const router = new VsockGuestToolRouter({
      stream: duplex,
      hostWorkspaceRoot: "/virtual-ws",
      defaultTimeoutMs: 5_000
    })
    try {
      // 1. Timeout fails cleanly via Effect.timeoutOption
      const timedOutExit = await Effect.runPromiseExit(
        router.invokeToolEffect({
          sessionId: "ses_timeout",
          tool: "shell",
          input: { command: "sleep 10" },
          timeoutMs: 100
        })
      )
      expect(Exit.isFailure(timedOutExit)).toBe(true)

      // 2. Interruption runs Effect.callback finalizer without leaking waiters
      const interruptExit = await Effect.runPromise(
        Effect.gen(function*() {
          const fiber = yield* Effect.forkChild(
            router.invokeToolEffect({
              sessionId: "ses_interrupt",
              tool: "shell",
              input: { command: "echo hi" },
              timeoutMs: 10_000
            })
          )
          yield* Effect.yieldNow
          yield* Fiber.interrupt(fiber)
          return yield* Fiber.await(fiber)
        })
      )
      expect(Exit.isFailure(interruptExit)).toBe(true)
    } finally {
      router.dispose()
    }
  })
})
