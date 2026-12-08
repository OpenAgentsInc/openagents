// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  CoworkVmImageMissingError,
  CoworkVmManager,
  ensureCompiledCoworkVzRunner,
  inspectCoworkVmHostReadiness,
  prepareCoworkSessionDisk
} from "./coworkVmManager.ts"
import {
  buildVirtioFsHideJsonManifest,
  createMaskedVirtioFsMountView,
  isMaskedWorkspaceSecretPath
} from "./secretMasker.ts"
import {
  evaluateVsockEgressHost,
  translateHostPathToGuestMount,
  VsockGuestToolRouter,
  type VsockToolRequest
} from "./vsockBridge.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Desktop Cowork Micro-VM (`VirtioFS` Secret Masking, `vsock` Egress & VZ Runner, #14270)", () => {
  it("masks `.env*`, `.npmrc`, `.netrc`, SSH/AWS credentials & private keys in VirtioFS mounts while syncing safe guest edits back", async () => {
    expect(isMaskedWorkspaceSecretPath(".env")).toBe(true)
    expect(isMaskedWorkspaceSecretPath(".env.local")).toBe(true)
    expect(isMaskedWorkspaceSecretPath("apps/web/.env.production")).toBe(true)
    expect(isMaskedWorkspaceSecretPath(".env.example")).toBe(false)
    expect(isMaskedWorkspaceSecretPath(".env.template")).toBe(false)
    expect(isMaskedWorkspaceSecretPath(".npmrc")).toBe(true)
    expect(isMaskedWorkspaceSecretPath(".netrc")).toBe(true)
    expect(isMaskedWorkspaceSecretPath("certs/prod.pem")).toBe(true)
    expect(isMaskedWorkspaceSecretPath(".aws/credentials")).toBe(true)
    expect(isMaskedWorkspaceSecretPath(".ssh/id_ed25519")).toBe(true)
    expect(isMaskedWorkspaceSecretPath("src/index.ts")).toBe(false)

    const ws = makeTempDir("oa-cowork-ws-")
    const staging = makeTempDir("oa-cowork-stage-")
    fs.mkdirSync(path.join(ws, "src"), { recursive: true })
    fs.mkdirSync(path.join(ws, ".aws"), { recursive: true })
    fs.writeFileSync(path.join(ws, ".env"), "OPENAI_API_KEY=sk-secret-live\n", "utf8")
    fs.writeFileSync(path.join(ws, ".env.local"), "DATABASE_URL=postgres://secret\n", "utf8")
    fs.writeFileSync(path.join(ws, ".env.example"), "OPENAI_API_KEY=\n", "utf8")
    fs.writeFileSync(path.join(ws, ".npmrc"), "//registry.npmjs.org/:_authToken=npm_secret\n", "utf8")
    fs.writeFileSync(path.join(ws, ".aws", "credentials"), "[default]\naws_secret_access_key=xyz\n", "utf8")
    fs.writeFileSync(path.join(ws, "src", "main.ts"), "export const v = 1\n", "utf8")

    const manifest = await buildVirtioFsHideJsonManifest(ws)
    expect(manifest.hiddenRelativePaths).toEqual([
      ".aws",
      ".aws/credentials",
      ".env",
      ".env.local",
      ".npmrc"
    ])

    const view = await createMaskedVirtioFsMountView({
      workspaceRoot: ws,
      stagingRoot: staging
    })
    expect(fs.existsSync(path.join(view.mountPath, ".env"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".env.local"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".npmrc"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".aws"))).toBe(false)
    expect(fs.existsSync(path.join(view.mountPath, ".env.example"))).toBe(true)
    expect(fs.readFileSync(path.join(view.mountPath, "src", "main.ts"), "utf8")).toBe(
      "export const v = 1\n"
    )

    // Simulate guest edits inside VirtioFS mount + attempted `.env` secret overwrite
    fs.writeFileSync(path.join(view.mountPath, "src", "main.ts"), "export const v = 2\n", "utf8")
    fs.writeFileSync(path.join(view.mountPath, ".env"), "CLOBBERED=1\n", "utf8")

    const synced = await view.syncBackToWorkspace()
    expect(synced).toEqual(["src/main.ts"])
    expect(fs.readFileSync(path.join(ws, "src", "main.ts"), "utf8")).toBe("export const v = 2\n")
    // Host `.env` secret MUST remain untouched!
    expect(fs.readFileSync(path.join(ws, ".env"), "utf8")).toBe("OPENAI_API_KEY=sk-secret-live\n")
  })

  it("enforces unprivileged vsock egress policy (blocking SSRF metadata, loopback, RFC1918, and denylists) and routes OpenCode tools over NDJSON vsock", async () => {
    expect(evaluateVsockEgressHost("169.254.169.254").allowed).toBe(false)
    expect(evaluateVsockEgressHost("metadata.google.internal", { allowPrivateNetwork: true }).allowed).toBe(false)
    expect(evaluateVsockEgressHost("127.0.0.1").allowed).toBe(false)
    expect(evaluateVsockEgressHost("::1").allowed).toBe(false)
    expect(evaluateVsockEgressHost("10.1.2.3").allowed).toBe(false)
    expect(evaluateVsockEgressHost("192.168.1.20").allowed).toBe(false)
    expect(evaluateVsockEgressHost("localhost").allowed).toBe(false)

    const policy = {
      allowedDomains: ["registry.npmjs.org", "*.github.com"],
      deniedDomains: ["gist.github.com"]
    }
    expect(evaluateVsockEgressHost("registry.npmjs.org", policy)).toEqual({
      allowed: true,
      reason: "allowed"
    })
    expect(evaluateVsockEgressHost("api.github.com", policy)).toEqual({
      allowed: true,
      reason: "allowed"
    })
    expect(evaluateVsockEgressHost("gist.github.com", policy).allowed).toBe(false)
    expect(evaluateVsockEgressHost("evil.example.com", policy).allowed).toBe(false)

    const ws = makeTempDir("oa-vsock-ws-")
    expect(translateHostPathToGuestMount(path.join(ws, "src/app.ts"), ws)).toBe(
      "/workspace/src/app.ts"
    )
    expect(() => translateHostPathToGuestMount("/etc/passwd", ws)).toThrow(/escapes mounted workspace/)

    // Duplex loopback simulating host <-> guest `VZVirtioSocketConnection`
    const hostToGuest = new PassThrough()
    const guestToHost = new PassThrough()
    const hostDuplex = new PassThrough()
    hostDuplex.write = hostToGuest.write.bind(hostToGuest) as typeof hostDuplex.write
    guestToHost.on("data", (chunk) => hostDuplex.push(chunk))

    const seenGuestRequests: Array<VsockToolRequest> = []
    hostToGuest.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n").filter(Boolean)) {
        const req = JSON.parse(line) as VsockToolRequest
        seenGuestRequests.push(req)
        guestToHost.write(
          `${JSON.stringify({
            id: req.id,
            type: "tool.result",
            ok: true,
            exitCode: 0,
            output: `executed:${req.tool}:${String(req.input["path"] ?? req.input["cwd"] ?? "")}`
          })}\n`
        )
      }
    })

    const router = new VsockGuestToolRouter({
      stream: hostDuplex,
      hostWorkspaceRoot: ws
    })
    try {
      const readRes = await router.invokeTool({
        sessionId: "ses_cowork_1",
        tool: "read",
        input: { path: path.join(ws, "packages/agent/src/index.ts") }
      })
      expect(readRes.ok).toBe(true)
      expect(readRes.output).toBe("executed:read:/workspace/packages/agent/src/index.ts")

      const shellRes = await router.invokeTool({
        sessionId: "ses_cowork_1",
        tool: "shell",
        input: { command: "pnpm test" }
      })
      expect(shellRes.ok).toBe(true)
      expect(shellRes.output).toBe("executed:shell:/workspace")
      expect(seenGuestRequests).toHaveLength(2)

      await expect(
        router.invokeTool({
          sessionId: "ses_cowork_1",
          tool: "read",
          input: { path: "../outside.txt" }
        })
      ).rejects.toThrow(/escapes mounted workspace/)
    } finally {
      router.dispose()
    }
  })

  it("fails closed with CoworkVmImageMissingError when guest images are absent, clones CoW session disks, and compiles & signs oa-cowork-vz with Virtualization entitlement on darwin-arm64", async () => {
    const emptyVmRoot = makeTempDir("oa-vm-empty-")
    const readiness = inspectCoworkVmHostReadiness({
      vmRootDir: emptyVmRoot,
      platform: "darwin",
      arch: "arm64"
    })
    expect(readiness.supportedPlatform).toBe(true)
    expect(readiness.readyToBoot).toBe(false)
    expect(readiness.missingArtifacts).toEqual(["vmlinuz", "rootfs.img.zst"])

    const mgr = new CoworkVmManager({ vmRootDir: emptyVmRoot })
    await expect(
      mgr.bootSessionVm({
        sessionId: "ses_missing_img",
        workspaceRoot: emptyVmRoot
      })
    ).rejects.toBeInstanceOf(CoworkVmImageMissingError)

    // Verify APFS CoW session disk preparation
    const baseImg = path.join(emptyVmRoot, "base-rootfs.img")
    fs.writeFileSync(baseImg, Buffer.alloc(65536, 0x41))
    const disks = prepareCoworkSessionDisk({
      baseRootfsPath: baseImg,
      sessionDir: path.join(emptyVmRoot, "sessions", "s1"),
      scratchBytes: 16 * 1024 * 1024
    })
    expect(fs.statSync(disks.sessionRootfsPath).size).toBe(65536)
    expect(fs.statSync(disks.sessionScratchPath).size).toBe(16 * 1024 * 1024)

    if (process.platform === "darwin" && process.arch === "arm64") {
      const binOut = makeTempDir("oa-vz-bin-")
      const compiledBin = ensureCompiledCoworkVzRunner(binOut)
      expect(fs.existsSync(compiledBin)).toBe(true)
      const entitlementsOut = execFileSync(
        "codesign",
        ["-d", "--entitlements", ":-", compiledBin],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
      )
      expect(entitlementsOut).toContain("com.apple.security.virtualization")
    }
  }, 60_000)
})
