import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { probeReusableLocalQwen4UrlFromLockError } from "../src/server/sessionDriver.ts"
import {
  ensureLocalPsionicServer,
  inspectHeavyMetalLockBusy,
  isEphemeralTempPath,
  isStaleOrEphemeralServerBinary,
  parseHeavyMetalLockBusy,
  probeListeningProcessExecutable,
  resolvePreferredGlimmerBinaryPath,
  stopManagedPsionicServers,
  type InstalledLocalPsionicModel,
  type ListeningProcessInfo
} from "../src/chat/localPsionic.ts"
import { runDoctorChecks, type DoctorExecImpl } from "../src/modes/doctorCli.ts"

describe("localPsionic stale/ephemeral binary detection (#14788)", () => {
  it("detects ephemeral temp paths across /tmp, /private/tmp, /var/folders, and os.tmpdir()", () => {
    const customTmp = "/custom/temp/root"
    const deps = {
      platform: "darwin" as const,
      tmpDir: customTmp,
      realpathSync: (p: string) => p
    }
    expect(
      isEphemeralTempPath(
        "/private/tmp/oa-rc4-mac-verify/pkg/node_modules/@openagentsinc/psionic-code-darwin-arm64/bin/psionic-qwen4-serve",
        deps
      )
    ).toBe(true)
    expect(isEphemeralTempPath("/tmp/verify-bin/psionic-qwen4-serve", deps)).toBe(true)
    expect(isEphemeralTempPath("/var/folders/ab/cd123/T/psionic-qwen4-serve", deps)).toBe(true)
    expect(isEphemeralTempPath("/private/var/folders/ab/cd123/T/psionic-qwen4-serve", deps)).toBe(
      true
    )
    expect(isEphemeralTempPath("/custom/temp/root/stage/psionic-qwen4-serve", deps)).toBe(true)
    expect(isEphemeralTempPath("/Users/alice/.openagents/bin/psionic-qwen4-serve", deps)).toBe(
      false
    )
    expect(
      isEphemeralTempPath(
        "/Users/alice/work/openagents/apps/psionic-code/bin/psionic-qwen4-serve",
        deps
      )
    ).toBe(false)
  })

  it("probes listening executable via lsof + ps -ww on macOS and /proc/<pid>/exe on Linux", async () => {
    const darwinInfo = await probeListeningProcessExecutable(8093, {
      platform: "darwin",
      existsSync: (p) => p.includes("oa-rc4-mac-verify"),
      execFile: async (cmd, args) => {
        if (cmd === "lsof" && args.includes("tcp:8093")) {
          return { stdout: "5192\n" }
        }
        if (cmd === "ps" && args.includes("comm=")) {
          return {
            stdout:
              "/private/tmp/oa-rc4-mac-verify/pkg/node_modules/@openagentsinc/psionic-code-darwin-arm64/bin/psionic-qwen4-serve\n"
          }
        }
        throw new Error(`unexpected command ${cmd} ${args.join(" ")}`)
      }
    })
    expect(darwinInfo).toEqual({
      pid: 5192,
      executablePath:
        "/private/tmp/oa-rc4-mac-verify/pkg/node_modules/@openagentsinc/psionic-code-darwin-arm64/bin/psionic-qwen4-serve",
      existsOnDisk: true
    })

    // Fallback to `ps -ww -o args=` when `comm=` only returns a short basename
    const fallbackInfo = await probeListeningProcessExecutable(8093, {
      platform: "darwin",
      existsSync: () => true,
      execFile: async (cmd, args) => {
        if (cmd === "lsof") return { stdout: "7777\n" }
        if (cmd === "ps" && args.includes("comm=")) return { stdout: "psionic-qwen4-serve\n" }
        if (cmd === "ps" && args.includes("args=")) {
          return {
            stdout: "/Users/alice/.openagents/bin/psionic-qwen4-serve --model /m.gguf --port 8093\n"
          }
        }
        throw new Error("unexpected")
      }
    })
    expect(fallbackInfo).toEqual({
      pid: 7777,
      executablePath: "/Users/alice/.openagents/bin/psionic-qwen4-serve",
      existsOnDisk: true
    })

    // Fallback to `ps -ww -o args=` when macOS `comm=` truncates an absolute path at 16 chars
    // (e.g. "/Users/christoph" doesn't exist, or "/Users/alice/bin" matches a parent directory)
    const truncatedDarwinInfo = await probeListeningProcessExecutable(8093, {
      platform: "darwin",
      existsSync: (p) =>
        p === "/Users/christopherdavid/.openagents/bin/psionic-qwen4-serve" ||
        p === "/Users/alice/bin",
      execFile: async (cmd, args) => {
        if (cmd === "lsof") return { stdout: "58762\n" }
        if (cmd === "ps" && args.includes("comm=")) return { stdout: "/Users/christoph\n" }
        if (cmd === "ps" && args.includes("args=")) {
          return {
            stdout:
              "/Users/christopherdavid/.openagents/bin/psionic-qwen4-serve --model /m.gguf --port 8093\n"
          }
        }
        throw new Error("unexpected")
      }
    })
    expect(truncatedDarwinInfo).toEqual({
      pid: 58762,
      executablePath: "/Users/christopherdavid/.openagents/bin/psionic-qwen4-serve",
      existsOnDisk: true
    })

    const truncatedDarwinDirInfo = await probeListeningProcessExecutable(8093, {
      platform: "darwin",
      existsSync: (p) =>
        p === "/Users/alice/bin" || p === "/Users/alice/bin/psionic-qwen4-serve",
      execFile: async (cmd, args) => {
        if (cmd === "lsof") return { stdout: "58763\n" }
        if (cmd === "ps" && args.includes("comm=")) return { stdout: "/Users/alice/bin\n" }
        if (cmd === "ps" && args.includes("args=")) {
          return {
            stdout: "/Users/alice/bin/psionic-qwen4-serve --model /m.gguf --port 8093\n"
          }
        }
        throw new Error("unexpected")
      }
    })
    expect(truncatedDarwinDirInfo).toEqual({
      pid: 58763,
      executablePath: "/Users/alice/bin/psionic-qwen4-serve",
      existsOnDisk: true
    })

    // Linux /proc/<pid>/exe with (deleted) suffix
    const linuxDeleted = await probeListeningProcessExecutable(8093, {
      platform: "linux",
      readlink: () => "/home/alice/.openagents/bin/psionic-qwen4-serve (deleted)",
      existsSync: () => true,
      execFile: async (cmd) => {
        if (cmd === "lsof") return { stdout: "4242\n" }
        throw new Error("unexpected")
      }
    })
    expect(linuxDeleted).toEqual({
      pid: 4242,
      executablePath: "/home/alice/.openagents/bin/psionic-qwen4-serve",
      existsOnDisk: false
    })

    // Linux falls back to ss -H -ltnp when lsof is not installed
    const linuxSs = await probeListeningProcessExecutable(8095, {
      platform: "linux",
      readlink: () => "/home/alice/.openagents/bin/psionic-nemochonk-serve",
      existsSync: () => true,
      execFile: async (cmd) => {
        if (cmd === "lsof") throw new Error("ENOENT: lsof")
        if (cmd === "ss") {
          return {
            stdout:
              'LISTEN 0 64 127.0.0.1:8095 0.0.0.0:* users:(("psionic-nemocho",pid=69119,fd=12))\n'
          }
        }
        throw new Error("unexpected")
      }
    })
    expect(linuxSs).toEqual({
      pid: 69119,
      executablePath: "/home/alice/.openagents/bin/psionic-nemochonk-serve",
      existsOnDisk: true
    })

    // Fail-open when lsof errors or returns empty
    const failOpen = await probeListeningProcessExecutable(8093, {
      platform: "darwin",
      execFile: async () => {
        throw new Error("lsof unavailable")
      }
    })
    expect(failOpen).toBeUndefined()
  })

  it("classifies ephemeral, deleted, mismatched, symlink-equal, and fail-open binaries accurately", () => {
    const expected = "/Users/alice/.openagents/bin/psionic-qwen4-serve"
    const existing = new Set<string>([
      expected,
      "/private/tmp/oa-rc4-mac-verify/bin/psionic-qwen4-serve",
      "/opt/old/psionic-qwen4-serve",
      "/Users/alice/symlink-to-expected"
    ])
    const realpaths: Record<string, string> = {
      "/Users/alice/symlink-to-expected": expected
    }
    const deps = {
      platform: "darwin" as const,
      tmpDir: "/var/folders/xx/yy/T",
      existsSync: (p: string) => existing.has(p),
      realpathSync: (p: string) => realpaths[p] ?? p
    }

    // Fail-open when running binary path could not be probed
    expect(isStaleOrEphemeralServerBinary(undefined, expected, deps).stale).toBe(false)

    // Ephemeral temp path
    const ephemeral = isStaleOrEphemeralServerBinary(
      "/private/tmp/oa-rc4-mac-verify/bin/psionic-qwen4-serve",
      expected,
      deps
    )
    expect(ephemeral.stale).toBe(true)
    expect(ephemeral.reason).toBe("ephemeral-temp-path")

    // Deleted binary
    const deleted = isStaleOrEphemeralServerBinary(
      "/Users/alice/.openagents/bin/psionic-qwen4-serve-old",
      expected,
      deps
    )
    expect(deleted.stale).toBe(true)
    expect(deleted.reason).toBe("deleted-binary")

    // Mismatched non-temp path
    const mismatch = isStaleOrEphemeralServerBinary(
      "/opt/old/psionic-qwen4-serve",
      expected,
      deps
    )
    expect(mismatch.stale).toBe(true)
    expect(mismatch.reason).toBe("binary-path-mismatch")

    // Exact match through symlink (realpathSync equality)
    expect(
      isStaleOrEphemeralServerBinary("/Users/alice/symlink-to-expected", expected, deps).stale
    ).toBe(false)

    // Explicit PSIONIC_QWEN4_BIN pointing to the exact same temp path does not loop-restart
    const explicitTemp = "/private/tmp/oa-rc4-mac-verify/bin/psionic-qwen4-serve"
    expect(isStaleOrEphemeralServerBinary(explicitTemp, explicitTemp, deps).stale).toBe(false)
  })

  it("restarts stale /private/tmp server in ensureLocalPsionicServer and preserves healthy matching or fail-open servers", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-stale-restart-"))
    const fakeBin = path.join(tmp, "psionic-qwen4-serve")
    const loraFile = path.join(tmp, "adapter_model.safetensors")
    const startedMarker = path.join(tmp, "started.marker")
    fs.writeFileSync(loraFile, "fake-lora")
    fs.writeFileSync(
      fakeBin,
      [
        "#!/usr/bin/env sh",
        'for a in "$@"; do',
        '  if [ "$a" = "--help" ]; then',
        '    echo "Usage: psionic-qwen4-serve --model --host --port --dflash2 --max-slots --lora --auto-prefix-cache"',
        "    exit 0",
        "  fi",
        "done",
        `printf 'booted\\n' > "${startedMarker}"`,
        "sleep 30"
      ].join("\n"),
      { mode: 0o755 }
    )

    const spec: InstalledLocalPsionicModel = {
      id: "local/pq4a",
      label: "PQ4A — Psionic Qwen 4 Abliterated (Local · v24_L11_24)",
      binaryPath: fakeBin,
      kernelsPath: undefined,
      modelPath: "/models/qwen4.gguf",
      mtpPath: undefined,
      dflashDir: undefined,
      mmprojPath: undefined,
      loraPath: loraFile,
      loraInstalled: true,
      port: 18996,
      kind: "pq4a"
    }

    // Use a custom tmpDir that does NOT include `tmp`, so `fakeBin` acts as the canonical non-temp
    // expected binary while `/private/tmp/oa-rc4-mac-verify/...` is flagged as ephemeral!
    const probeDeps = {
      platform: "darwin" as const,
      tmpDir: "/var/folders/test/T",
      existsSync: (p: string) =>
        p === fakeBin || p.startsWith("/private/tmp/oa-rc4-mac-verify/") || fs.existsSync(p),
      realpathSync: (p: string) => {
        try {
          return fs.realpathSync(p)
        } catch {
          return p
        }
      }
    }

    // Note: on macOS os.tmpdir() is /var/folders/..., so fakeBin in os.tmpdir() WOULD match
    // /var/folders/ if we didn't give it a non-temp canonical path via realpathSync!
    const nonTempExpectedPath = "/opt/openagents/bin/psionic-qwen4-serve"
    const canonicalProbeDeps = {
      ...probeDeps,
      existsSync: (p: string) =>
        p === fakeBin ||
        p === nonTempExpectedPath ||
        p.startsWith("/private/tmp/oa-rc4-mac-verify/") ||
        fs.existsSync(p),
      realpathSync: (p: string) => (p === fakeBin ? nonTempExpectedPath : p)
    }

    try {
      // 1. Fail-open: probeListeningProcess returns undefined -> reuses healthy server without stopping
      let stopCalls = 0
      const healthyFetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/health")) return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
        if (url.endsWith("/props")) {
          return new Response(
            JSON.stringify({ active_lora_path: loraFile }),
            { status: 200 }
          )
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch

      const reusedUrl = await ensureLocalPsionicServer(spec, {
        homeDir: tmp,
        fetchImpl: healthyFetch,
        probeListeningProcess: async () => undefined,
        stopExistingOnPort: async () => {
          stopCalls += 1
        },
        processProbeDeps: canonicalProbeDeps
      })
      expect(reusedUrl).toBe("http://127.0.0.1:18996/v1")
      expect(stopCalls).toBe(0)
      expect(fs.existsSync(startedMarker)).toBe(false)

      // 2. Matching binary -> reuses healthy server without stopping
      const matchingProc: ListeningProcessInfo = {
        pid: 1234,
        executablePath: nonTempExpectedPath,
        existsOnDisk: true
      }
      await ensureLocalPsionicServer(spec, {
        homeDir: tmp,
        fetchImpl: healthyFetch,
        probeListeningProcess: async () => matchingProc,
        stopExistingOnPort: async () => {
          stopCalls += 1
        },
        processProbeDeps: canonicalProbeDeps
      })
      expect(stopCalls).toBe(0)

      // 2b. Healthy user-installed ~/.openagents/bin/psionic-qwen4-serve with matching LoRA
      //     must be reused without killing it when npx resolves a different bundled cache path
      const fakeUserHome = "/Users/psionic-test-home"
      const userInstalledBin = `${fakeUserHome}/.openagents/bin/psionic-qwen4-serve`
      const userBinProc: ListeningProcessInfo = {
        pid: 58762,
        executablePath: userInstalledBin,
        existsOnDisk: true
      }
      await ensureLocalPsionicServer(spec, {
        homeDir: fakeUserHome,
        fetchImpl: healthyFetch,
        probeListeningProcess: async () => userBinProc,
        stopExistingOnPort: async () => {
          stopCalls += 1
        },
        processProbeDeps: {
          ...canonicalProbeDeps,
          existsSync: (p: string) => p === userInstalledBin || canonicalProbeDeps.existsSync(p),
          realpathSync: (p: string) => (p === userInstalledBin ? userInstalledBin : canonicalProbeDeps.realpathSync(p))
        }
      })
      expect(stopCalls).toBe(0)

      // 3. Stale /private/tmp binary -> stops stale server and spawns spec.binaryPath!
      let stoppedStale = false
      const progress: Array<string> = []
      const restartFetch = (async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.endsWith("/health")) {
          if (!stoppedStale || fs.existsSync(startedMarker)) {
            return new Response(JSON.stringify({ status: "ok" }), { status: 200 })
          }
          throw new Error("stopped")
        }
        if (url.endsWith("/props")) {
          return new Response(
            JSON.stringify({ active_lora_path: loraFile }),
            { status: 200 }
          )
        }
        return new Response("not found", { status: 404 })
      }) as typeof fetch

      const restartedUrl = await ensureLocalPsionicServer(spec, {
        homeDir: tmp,
        fetchImpl: restartFetch,
        timeoutMs: 8_000,
        onProgress: (m) => progress.push(m),
        probeListeningProcess: async () => ({
          pid: 5192,
          executablePath:
            "/private/tmp/oa-rc4-mac-verify/pkg/node_modules/@openagentsinc/psionic-code-darwin-arm64/bin/psionic-qwen4-serve",
          existsOnDisk: true
        }),
        stopExistingOnPort: async () => {
          stopCalls += 1
          stoppedStale = true
        },
        processProbeDeps: canonicalProbeDeps
      })

      expect(restartedUrl).toBe("http://127.0.0.1:18996/v1")
      expect(stopCalls).toBe(1)
      expect(fs.existsSync(startedMarker)).toBe(true)
      expect(progress.some((m) => m.includes("Restarting local Psionic server") && m.includes("ephemeral temp path"))).toBe(true)
    } finally {
      stopManagedPsionicServers()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("surfaces stale /private/tmp binary warning in /doctor psionic-ports check", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psi-doctor-stale-"))
    const binDir = path.join(tmp, ".openagents", "bin")
    const cwd = path.join(tmp, "repo")
    const managedDir = path.join(tmp, "managed")
    fs.mkdirSync(binDir, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(managedDir, { recursive: true })
    const expectedBin = path.join(binDir, "psionic-qwen4-serve")
    fs.writeFileSync(expectedBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })

    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url === "http://127.0.0.1:8093/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "qwen4-35b-a3b" }] }), { status: 200 })
      }
      throw new Error("unreachable")
    }) as typeof fetch

    const execImpl: DoctorExecImpl = async (cmd, args) => {
      if (cmd === "rg") return { ok: true, stdout: "ripgrep 14.1.0", stderr: "", code: 0 }
      if (cmd === "git" && args[0] === "--version") {
        return { ok: true, stdout: "git version 2.45.0", stderr: "", code: 0 }
      }
      if (cmd === "git" && args[0] === "rev-parse") {
        return { ok: true, stdout: "main", stderr: "", code: 0 }
      }
      return { ok: false, stdout: "", stderr: "", code: 1 }
    }

    const nonTempExpected = "/opt/openagents/bin/psionic-qwen4-serve"
    const processProbeDeps = {
      platform: "darwin" as const,
      tmpDir: "/var/folders/test/T",
      existsSync: (p: string) =>
        p === expectedBin ||
        p === nonTempExpected ||
        p.startsWith("/private/tmp/oa-rc4-mac-verify/") ||
        fs.existsSync(p),
      realpathSync: (p: string) => (p === expectedBin ? nonTempExpected : p)
    }

    try {
      const staleReport = await runDoctorChecks({
        cwd,
        homeDir: tmp,
        managedSettingsDir: managedDir,
        env: { PATH: binDir },
        fetchImpl,
        execImpl,
        probeListeningProcess: async () => ({
          pid: 5192,
          executablePath:
            "/private/tmp/oa-rc4-mac-verify/pkg/node_modules/@openagentsinc/psionic-code-darwin-arm64/bin/psionic-qwen4-serve",
          existsOnDisk: true
        }),
        processProbeDeps
      })
      const stalePorts = staleReport.checks.find((c) => c.id === "psionic-ports")
      expect(stalePorts?.status).toBe("warn")
      expect(stalePorts?.summary).toContain("stale binary on :8093")
      expect(stalePorts?.summary).toContain("ephemeral-temp-path")
      expect(stalePorts?.detail).toContain("PID 5192")
      expect(stalePorts?.detail).toContain("/private/tmp/oa-rc4-mac-verify/")
      expect(stalePorts?.fix).toContain("PID 5192")

      const cleanReport = await runDoctorChecks({
        cwd,
        homeDir: tmp,
        managedSettingsDir: managedDir,
        env: { PATH: binDir },
        fetchImpl,
        execImpl,
        probeListeningProcess: async () => ({
          pid: 8888,
          executablePath: nonTempExpected,
          existsOnDisk: true
        }),
        processProbeDeps
      })
      const cleanPorts = cleanReport.checks.find((c) => c.id === "psionic-ports")
      expect(cleanPorts?.status).toBe("pass")
      expect(cleanPorts?.detail).toContain("PID 8888")
      expect(cleanPorts?.detail).toContain(nonTempExpected)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("prefers newer ~/.openagents/bin/psionic-glimmer-serve over older bundled binary and honors explicit env override", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-glimmer-bin-pref-"))
    try {
      const bundledDir = path.join(tmp, "bundled")
      const userBinDir = path.join(tmp, "home", ".openagents", "bin")
      const overrideDir = path.join(tmp, "override")
      fs.mkdirSync(bundledDir, { recursive: true })
      fs.mkdirSync(userBinDir, { recursive: true })
      fs.mkdirSync(overrideDir, { recursive: true })

      const bundledBin = path.join(bundledDir, "psionic-glimmer-serve")
      const userBin = path.join(userBinDir, "psionic-glimmer-serve")
      const overrideBin = path.join(overrideDir, "psionic-glimmer-serve")
      for (const p of [bundledBin, userBin, overrideBin]) {
        fs.writeFileSync(p, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
      }
      const oldTime = new Date(Date.now() - 60_000)
      const newTime = new Date(Date.now())
      fs.utimesSync(bundledBin, oldTime, oldTime)
      fs.utimesSync(userBin, newTime, newTime)

      expect(
        resolvePreferredGlimmerBinaryPath({
          homeDir: path.join(tmp, "home"),
          env: {},
          bundledBinDirs: [bundledDir],
          platform: "darwin"
        })
      ).toBe(userBin)

      fs.utimesSync(bundledBin, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000))
      expect(
        resolvePreferredGlimmerBinaryPath({
          homeDir: path.join(tmp, "home"),
          env: {},
          bundledBinDirs: [bundledDir],
          platform: "darwin"
        })
      ).toBe(bundledBin)

      expect(
        resolvePreferredGlimmerBinaryPath({
          homeDir: path.join(tmp, "home"),
          env: { OA_PSIONIC_GLIMMER_BIN: overrideBin },
          bundledBinDirs: [bundledDir],
          platform: "darwin"
        })
      ).toBe(path.resolve(overrideBin))
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("formats a clean status message when heavy Metal lock is held by another server", async () => {
    const rawStderr =
      'pipelines (65536 ctx)" | psionic-qwen4-serve: failed to open session: pm_wrap(tmp) failed on shard 0: Metal admission refused (0.46 GiB req, 3.78 GiB proc): heavy Metal lock busy (pid=77244 slots=1 slot=0 proc_mb=3868 req_mb=469 cmd=/Users/christopherdavid/.openagents/bin/psionic-qwen4-serve); only 1 >=4 GiB local Metal model may run at once'

    const parsed = parseHeavyMetalLockBusy(rawStderr)
    expect(parsed).toEqual({
      pid: 77244,
      cmd: "/Users/christopherdavid/.openagents/bin/psionic-qwen4-serve",
      binaryName: "psionic-qwen4-serve"
    })

    const withPort = await inspectHeavyMetalLockBusy(rawStderr, {
      execFile: async (cmd) => {
        if (cmd === "lsof") {
          return {
            stdout: "psionic-q 77244 user 9u IPv4 0x1 0t0 TCP 127.0.0.1:8098 (LISTEN)\n"
          }
        }
        throw new Error(`unexpected ${cmd}`)
      }
    })
    expect(withPort?.holder?.listeningPort).toBe(8098)
    expect(withPort?.message).toContain("Local Metal GPU busy: psionic-qwen4-serve (pid 77244)")
    expect(withPort?.message).toContain("on :8098")
    expect(withPort?.message).toContain("--base-url http://127.0.0.1:8098")
    expect(withPort?.message).not.toContain("pm_wrap(tmp)")

    const withoutPort = await inspectHeavyMetalLockBusy(rawStderr, {
      execFile: async () => {
        throw new Error("no socket")
      }
    })
    expect(withoutPort?.holder?.listeningPort).toBeUndefined()
    expect(withoutPort?.message).toContain("Local Metal GPU busy: psionic-qwen4-serve (pid 77244)")
    expect(withoutPort?.message).toContain("/mode cloud")

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-metal-lock-busy-"))
    try {
      const fakeBin = path.join(tmp, "psionic-qwen4-serve")
      fs.writeFileSync(
        fakeBin,
        `#!/bin/sh\nif [ "$1" = "--help" ]; then echo "--dflash2 --max-slots"; exit 0; fi\necho '${rawStderr.replace(/'/g, "")}' >&2\nexit 1\n`,
        { mode: 0o755 }
      )
      const spec: InstalledLocalPsionicModel = {
        id: "local/pq4a",
        label: "PQ4A",
        kind: "pq4a",
        port: 18093,
        binaryPath: fakeBin,
        modelPath: path.join(tmp, "model.gguf"),
        kernelsPath: undefined,
        mtpPath: undefined,
        mmprojPath: undefined,
        loraPath: undefined,
        loraInstalled: false
      }
      await expect(
        ensureLocalPsionicServer(spec, {
          homeDir: tmp,
          timeoutMs: 5_000,
          fetchImpl: (async () => {
            throw new Error("ECONNREFUSED")
          }) as unknown as typeof fetch,
          processProbeDeps: {
            execFile: async (cmd) => {
              if (cmd === "lsof") {
                return {
                  stdout: "psionic-q 77244 user 9u IPv4 0x1 0t0 TCP 127.0.0.1:8098 (LISTEN)\n"
                }
              }
              throw new Error("unexpected")
            }
          }
        })
      ).rejects.toThrow(
        "Local Metal GPU busy: psionic-qwen4-serve (pid 77244) is using the single heavy-model slot on :8098."
      )
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("reuses a healthy live psionic-qwen4-serve reported by heavy Metal lock busy", async () => {
    const busyMsg =
      "Local Metal GPU busy: psionic-qwen4-serve (pid 77244) is using the single heavy-model slot on :8098. Wait for it to finish, stop pid 77244, share it via --base-url http://127.0.0.1:8098, or run /mode cloud."

    const reused = await probeReusableLocalQwen4UrlFromLockError(
      busyMsg,
      (async (url) => {
        expect(String(url)).toBe("http://127.0.0.1:8098/health")
        return new Response(
          JSON.stringify({ status: "ok", model_family: "qwen4", draining: false, max_ctx: 65536 }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }) as typeof fetch,
      "psionic/zeratul"
    )
    expect(reused).toEqual({
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8098/v1",
      model: "psionic/zeratul",
      executionStrategy: "zeratul-crafted",
      contextLimit: 65536
    })

    // Reject draining, wrong model family, or unrelated binary
    const draining = await probeReusableLocalQwen4UrlFromLockError(
      busyMsg,
      (async () =>
        new Response(JSON.stringify({ status: "ok", model_family: "qwen4", draining: true }), {
          status: 200
        })) as typeof fetch,
      "psionic/zeratul"
    )
    expect(draining).toBeUndefined()

    const wrongBin = await probeReusableLocalQwen4UrlFromLockError(
      "Local Metal GPU busy: psionic-glimmer-serve (pid 79488) is using the single heavy-model slot on :8096.",
      (async () => {
        throw new Error("should not probe")
      }) as typeof fetch,
      "psionic/zeratul"
    )
    expect(wrongBin).toBeUndefined()
  })
})
