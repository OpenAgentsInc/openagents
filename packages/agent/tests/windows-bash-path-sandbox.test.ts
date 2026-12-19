import path from "node:path"
import { Effect, FileSystem, Layer, PlatformError } from "effect"
import { describe, expect, it } from "vitest"
import { NodePathWin32Layer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  resolveCanonicalSandboxPathEffect,
  wrapShellCreateBeforeInvocationEffect
} from "../src/sandbox/hostShellSandbox.ts"
import { resolveHostBashShell } from "../src/tools/workspace/osSandbox.ts"

const makeWin32MockFsLayer = (initialDirs: ReadonlyArray<string>) => {
  const dirs = new Set<string>(initialDirs.map((d) => path.win32.normalize(d)))
  const createdDirs: Array<string> = []

  const norm = (p: string): string => path.win32.normalize(p)

  const addTree = (dir: string): void => {
    let cur = norm(dir)
    while (cur && !dirs.has(cur)) {
      dirs.add(cur)
      const parent = path.win32.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }

  for (const d of initialDirs) addTree(d)

  const fileSystem = FileSystem.makeNoop({
    exists: (p) => Effect.sync(() => dirs.has(norm(p))),
    realPath: (p) =>
      Effect.suspend(() => {
        const n = norm(p)
        if (dirs.has(n)) return Effect.succeed(n)
        return Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "FileSystem",
            method: "realPath",
            pathOrDescriptor: p,
            description: `ENOENT: ${p}`
          })
        )
      }),
    makeDirectory: (p, opts) =>
      Effect.sync(() => {
        const n = norm(p)
        createdDirs.push(n)
        if (opts?.recursive) {
          addTree(n)
        } else {
          dirs.add(n)
        }
      })
  })

  return {
    createdDirs,
    layer: Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, fileSystem), NodePathWin32Layer)
  }
}

describe("Windows bash path & shell regression checks", () => {
  it("does not double-prepend cwd on Windows drive paths in wrapShellCreateBeforeInvocationEffect", () => {
    const winCwd = "C:\\Users\\meta_"
    const sessionsRoot = "C:\\Users\\meta_\\.openagents\\sessions"
    const sessionId = "2026-12-18_18-39-07-b05b212e"
    const mockFs = makeWin32MockFsLayer([winCwd, sessionsRoot])

    const invocation = {
      command: "echo ok",
      cwd: winCwd,
      timeout: 30_000,
      shell: "cmd.exe",
      env: {} as Record<string, string | undefined>
    }

    const receipt = Effect.runSync(
      wrapShellCreateBeforeInvocationEffect(invocation, {
        enabled: false,
        sessionsRoot,
        sessionId,
        workspaceRoot: winCwd,
        platform: "win32"
      }).pipe(Effect.provide(mockFs.layer))
    )

    expect(receipt.wrapped).toBe(false)
    expect(receipt.canonicalCwd).toBe("C:\\Users\\meta_")
    expect(receipt.sessionScopedTmpDir).toBe(
      "C:\\Users\\meta_\\.openagents\\sessions\\2026-12-18_18-39-07-b05b212e\\sandbox\\tmp"
    )
    const outDir = path.win32.join(path.win32.dirname(receipt.sessionScopedTmpDir), "out")
    expect(outDir).toBe(
      "C:\\Users\\meta_\\.openagents\\sessions\\2026-12-18_18-39-07-b05b212e\\sandbox\\out"
    )
    expect(outDir).not.toContain("C:\\Users\\meta_\\C:\\Users\\meta_")
    expect(mockFs.createdDirs).toEqual([
      "C:\\Users\\meta_\\.openagents\\sessions\\2026-12-18_18-39-07-b05b212e\\sandbox\\tmp"
    ])
  })

  it("resolveCanonicalSandboxPathEffect preserves Windows drive roots for missing leaf paths", () => {
    const mockFs = makeWin32MockFsLayer(["C:\\Users\\meta_"])
    const resolved = Effect.runSync(
      resolveCanonicalSandboxPathEffect(
        "C:\\Users\\meta_\\.openagents\\sessions\\s1\\sandbox\\out"
      ).pipe(Effect.provide(mockFs.layer))
    )
    expect(resolved).toBe("C:\\Users\\meta_\\.openagents\\sessions\\s1\\sandbox\\out")
  })

  it("resolveHostBashShell selects platform shells and skips WSL System32 bash stub on Windows", () => {
    expect(resolveHostBashShell({ platform: "darwin" })).toEqual({
      shellBin: "/bin/zsh",
      shellArgs: ["-c"],
      shellFlag: "-c"
    })

    expect(resolveHostBashShell({ platform: "linux" })).toEqual({
      shellBin: "/bin/sh",
      shellArgs: ["-c"],
      shellFlag: "-c"
    })

    // Prefers Git Bash when installed
    const gitBash = resolveHostBashShell({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files", ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      fileExists: (p) => p === "C:\\Program Files\\Git\\bin\\bash.exe"
    })
    expect(gitBash).toEqual({
      shellBin: "C:\\Program Files\\Git\\bin\\bash.exe",
      shellArgs: ["-c"],
      shellFlag: "-c"
    })

    // Skips WSL System32\bash.exe and falls back to ComSpec when Git Bash is absent
    const cmdFallback = resolveHostBashShell({
      platform: "win32",
      env: {
        Path: "C:\\Windows\\System32;C:\\Users\\meta_\\AppData\\Local\\Microsoft\\WindowsApps",
        ComSpec: "C:\\Windows\\System32\\cmd.exe"
      },
      fileExists: (p) =>
        p.toLowerCase().endsWith("\\windows\\system32\\bash.exe") ||
        p.toLowerCase().endsWith("\\windowsapps\\bash.exe")
    })
    expect(cmdFallback).toEqual({
      shellBin: "C:\\Windows\\System32\\cmd.exe",
      shellArgs: ["/d", "/s", "/c"],
      shellFlag: "/c"
    })

    // Respects explicit OA_WINDOWS_BASH_PATH override
    const override = resolveHostBashShell({
      platform: "win32",
      env: { OA_WINDOWS_BASH_PATH: "D:\\Tools\\Git\\bin\\bash.exe" },
      fileExists: (p) => p === "D:\\Tools\\Git\\bin\\bash.exe"
    })
    expect(override).toEqual({
      shellBin: "D:\\Tools\\Git\\bin\\bash.exe",
      shellArgs: ["-c"],
      shellFlag: "-c"
    })
  })
})
