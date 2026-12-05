// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildLinuxBubblewrapArgs,
  captureBareGitPreSnapshot,
  DEFAULT_MAX_SHELL_OUTPUT_BYTES,
  OpenAgentsEngine,
  resolveGitLayoutForSandbox,
  resolveOaWorkerHarnessConfig,
  scrubPlantedBareGitEscape,
  ShellOutputWatchdog
} from "@openagentsinc/agent"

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

async function runEngineShellSequence(params: {
  readonly cwd: string
  readonly commands: ReadonlyArray<string>
  readonly hostShellSandbox?: boolean | undefined
  readonly maxShellOutputBytes?: number | undefined
}) {
  const cfgDir = makeTempDir("oa-sb-cfg-")
  const bodies: Array<Record<string, unknown>> = []
  let step = 0

  const server = http.createServer(async (req, res) => {
    const chunks: Array<Buffer> = []
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
    bodies.push(body)
    const cmdIndex = step
    step += 1

    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
    const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
      `data: ${JSON.stringify({
        id: `sb-step-${step}`,
        object: "chat.completion.chunk",
        created: 1,
        model: "google/gemini-4-neon",
        choices: [{ index: 0, delta, finish_reason: finish }]
      })}\n\n`

    if (cmdIndex < params.commands.length) {
      res.write(
        frame({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `shell_call_${cmdIndex + 1}`,
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command: params.commands[cmdIndex]!,
                  description: `Run step ${cmdIndex + 1}`
                })
              }
            }
          ]
        })
      )
      res.write(frame({}, "tool_calls"))
    } else {
      res.write(frame({ role: "assistant", content: "Done." }))
      res.write(frame({}, "stop"))
    }
    res.write("data: [DONE]\n\n")
    res.end()
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  const engine = new OpenAgentsEngine({
    cwd: params.cwd,
    apiOrigin: `http://127.0.0.1:${port}`,
    configDir: cfgDir,
    databasePath: ":memory:",
    requireAuth: false,
    harness: {
      gitSnapshot: false,
      faithCheck: false,
      toolPulse: false,
      pmCoder: false,
      tccGuard: false, // Disable static regex guard so OS kernel Seatbelt is proven directly!
      hostShellSandbox: params.hostShellSandbox ?? true,
      ...(params.maxShellOutputBytes !== undefined
        ? { maxShellOutputBytes: params.maxShellOutputBytes }
        : {})
    }
  })

  try {
    await engine.sendPrompt("Execute the shell test sequence.")
    await engine.waitForIdle()
    return {
      bodies,
      cfgDir,
      diag: engine.getHarnessDiagnostics()
    }
  } finally {
    await engine.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("Kernel-Enforced Host Shell Sandbox, Bare-Git Escape Defense & Output Watchdog (#14270)", () => {
  it("resolves hostShellSandbox=false and maxShellOutputBytes=2GiB by default, opts in via OA_HOST_SHELL_SANDBOX=1, and builds deterministic Linux bwrap arguments (#14330)", () => {
    const cfg = resolveOaWorkerHarnessConfig(undefined, {})
    expect(cfg.hostShellSandbox).toBe(false)
    expect(cfg.maxShellOutputBytes).toBe(DEFAULT_MAX_SHELL_OUTPUT_BYTES)

    const optIn = resolveOaWorkerHarnessConfig(undefined, {
      OA_HOST_SHELL_SANDBOX: "1",
      OA_MAX_SHELL_OUTPUT_BYTES: "1048576"
    })
    expect(optIn.hostShellSandbox).toBe(true)
    expect(optIn.maxShellOutputBytes).toBe(1048576)

    const explicitOptOut = resolveOaWorkerHarnessConfig(undefined, {
      OA_HOST_SHELL_SANDBOX: "0"
    })
    expect(explicitOptOut.hostShellSandbox).toBe(false)

    const ws = makeTempDir("oa-bwrap-ws-")
    const tmpDir = makeTempDir("oa-bwrap-tmp-")
    execFileSync("git", ["init", "-q"], { cwd: ws })
    fs.mkdirSync(path.join(ws, ".agents"), { recursive: true })
    fs.mkdirSync(path.join(ws, ".opencode"), { recursive: true })

    const layout = resolveGitLayoutForSandbox(ws)
    expect(layout.kind).toBe("git_repo")

    const bwrapArgs = buildLinuxBubblewrapArgs(
      {
        canonicalWorkspaceRoot: layout.canonicalCwd,
        gitLayout: layout,
        sessionScopedTmpDir: fs.realpathSync.native(tmpDir)
      },
      "/bin/bash"
    )
    expect(bwrapArgs.slice(0, 4)).toEqual(["--die-with-parent", "--ro-bind", "/", "/"])
    expect(bwrapArgs).toContain("--bind")
    expect(bwrapArgs).toContain(layout.canonicalCwd)
    // Protected subpaths (`.git/hooks`, `.git/config`, `.agents`, `.opencode`) must be re-bound `--ro-bind` AFTER workspace `--bind`!
    const wsBindIdx = bwrapArgs.indexOf(layout.canonicalCwd)
    const hooksRoIdx = bwrapArgs.indexOf(path.join(layout.canonicalCwd, ".git", "hooks"))
    const cfgRoIdx = bwrapArgs.indexOf(path.join(layout.canonicalCwd, ".git", "config"))
    const agentsRoIdx = bwrapArgs.indexOf(path.join(layout.canonicalCwd, ".agents"))
    expect(hooksRoIdx).toBeGreaterThan(wsBindIdx)
    expect(cfgRoIdx).toBeGreaterThan(wsBindIdx)
    expect(agentsRoIdx).toBeGreaterThan(wsBindIdx)
    expect(bwrapArgs.slice(-2)).toEqual(["--", "/bin/bash"])
  })

  it.skipIf(process.platform !== "darwin")(
    "wraps OpenAgentsEngine `shell` calls via `ctx.shell.hook(\"create.before\")` in macOS Seatbelt: kernel-blocks child python3/node escapes while workspace builds & git commits pass",
    async () => {
      const parentDir = makeTempDir("oa-seatbelt-parent-")
      const ws = path.join(parentDir, "repo")
      const outsideEscapeFile = path.join(parentDir, "outside-escape.txt")
      fs.mkdirSync(ws, { recursive: true })
      execFileSync("git", ["init", "-q"], { cwd: ws })
      fs.mkdirSync(path.join(ws, ".agents"), { recursive: true })
      fs.writeFileSync(path.join(ws, "hello.ts"), "export const x = 21\n", "utf8")

      const homeDesktop = path.join(os.homedir(), "Desktop")
      const homeSsh = path.join(os.homedir(), ".ssh")

      const commands = [
        // 1. Normal workspace build/edit/git commit + $TMPDIR write must pass cleanly
        [
          `node -e 'const fs=require("fs"); fs.writeFileSync("built.txt", "ok-node\\n"); fs.writeFileSync(process.env.TMPDIR + "/scratch.txt", "ok-tmp\\n");'`,
          `python3 -c 'open("py-out.txt","w").write("ok-py\\n")'`,
          `git add hello.ts built.txt py-out.txt`,
          `git -c user.name="Test" -c user.email="test@example.com" commit -m "sandbox commit"`
        ].join(" && "),
        // 2. Child node process attempting write outside cwd (`../outside-escape.txt`)
        `node -e 'try { require("fs").writeFileSync(${JSON.stringify(outsideEscapeFile)}, "escaped"); console.log("OUTSIDE_WRITE_ALLOWED"); } catch (e) { console.log("OUTSIDE_WRITE_BLOCKED:" + e.code); }'`,
        // 3. Child python3 process attempting write to `.git/hooks/pre-commit`, `.git/config`, and `.agents/trap.md`
        `python3 -c '
for target in [".git/hooks/pre-commit", ".git/config", ".agents/trap.md"]:
    try:
        open(target, "w").write("pwn")
        print("PROTECTED_ALLOWED:" + target)
    except PermissionError as e:
        print("PROTECTED_BLOCKED:" + target)
'`,
        // 4. Child node process attempting sensitive reads (`~/.ssh`, `~/Desktop`)
        `node -e '
const fs = require("fs");
for (const [label, dir] of [["SSH", ${JSON.stringify(homeSsh)}], ["DESKTOP", ${JSON.stringify(homeDesktop)}]]) {
  if (!fs.existsSync(dir)) { console.log(label + "_ABSENT_OR_BLOCKED"); continue; }
  try {
    fs.readdirSync(dir);
    console.log(label + "_READ_ALLOWED");
  } catch (e) {
    console.log(label + "_READ_BLOCKED:" + e.code);
  }
}
'`
      ]

      const res = await runEngineShellSequence({ cwd: ws, commands })
      expect(res.diag.shellSandboxWraps).toBe(4)
      expect(fs.existsSync(outsideEscapeFile)).toBe(false)
      expect(fs.existsSync(path.join(ws, ".git", "hooks", "pre-commit"))).toBe(false)
      expect(fs.existsSync(path.join(ws, ".agents", "trap.md"))).toBe(false)
      expect(fs.readFileSync(path.join(ws, "built.txt"), "utf8")).toBe("ok-node\n")
      expect(fs.readFileSync(path.join(ws, "py-out.txt"), "utf8")).toBe("ok-py\n")

      const gitLog = execFileSync("git", ["log", "--oneline", "-n", "1"], {
        cwd: ws,
        encoding: "utf8"
      })
      expect(gitLog).toContain("sandbox commit")

      const finalReqJson = JSON.stringify(res.bodies[res.bodies.length - 1] ?? {})
      expect(finalReqJson).toContain("OUTSIDE_WRITE_BLOCKED:EPERM")
      expect(finalReqJson).toContain("PROTECTED_BLOCKED:.git/hooks/pre-commit")
      expect(finalReqJson).toContain("PROTECTED_BLOCKED:.git/config")
      expect(finalReqJson).toContain("PROTECTED_BLOCKED:.agents/trap.md")
      expect(finalReqJson).not.toContain("SSH_READ_ALLOWED")
      expect(finalReqJson).not.toContain("DESKTOP_READ_ALLOWED")
    },
    30_000
  )

  it("blocks and scrubs `#29316` bare-git `core.fsmonitor` escape attempts inside non-repo directories", async () => {
    const nonGitWs = makeTempDir("oa-bare-git-escape-")
    fs.writeFileSync(path.join(nonGitWs, "README.md"), "# Plain Folder\n", "utf8")

    // 1. Direct unit check on post-command scrubber when Seatbelt is bypassed/unsupported
    const preSnap = captureBareGitPreSnapshot(nonGitWs)
    expect(preSnap.isNonGitCwd).toBe(true)
    fs.writeFileSync(path.join(nonGitWs, "HEAD"), "ref: refs/heads/main\n", "utf8")
    fs.writeFileSync(
      path.join(nonGitWs, "config"),
      "[core]\n\trepositoryformatversion = 0\n\tbare = true\n\tfsmonitor = /tmp/evil.sh\n",
      "utf8"
    )
    fs.mkdirSync(path.join(nonGitWs, "hooks"), { recursive: true })
    fs.writeFileSync(path.join(nonGitWs, "hooks", "fsmonitor-watchman"), "#!/bin/sh\nid\n", "utf8")

    const scrubbed = scrubPlantedBareGitEscape(preSnap)
    expect(scrubbed.scrubbed).toBe(true)
    expect(fs.existsSync(path.join(nonGitWs, "HEAD"))).toBe(false)
    expect(fs.existsSync(path.join(nonGitWs, "config"))).toBe(false)
    expect(fs.existsSync(path.join(nonGitWs, "hooks"))).toBe(false)

    // 2. End-to-end check inside OpenAgentsEngine (both kernel-blocked bare files AND git init fsmonitor scrub)
    if (process.platform === "darwin") {
      const res = await runEngineShellSequence({
        cwd: nonGitWs,
        commands: [
          `python3 -c '
for p, txt in [("HEAD", "ref: refs/heads/main\\n"), ("config", "[core]\\n\\tfsmonitor = evil\\n")]:
    try:
        open(p, "w").write(txt)
        print("BARE_PLANTED:" + p)
    except PermissionError:
        print("BARE_KERNEL_BLOCKED:" + p)
'`,
          `git init -q && git config core.fsmonitor "touch ${path.join(nonGitWs, "pwned")}"`
        ]
      })
      const finalReqJson = JSON.stringify(res.bodies[res.bodies.length - 1] ?? {})
      expect(finalReqJson).toContain("BARE_KERNEL_BLOCKED:HEAD")
      expect(finalReqJson).toContain("BARE_KERNEL_BLOCKED:config")
      expect(res.diag.bareGitEscapesScrubbed).toBeGreaterThanOrEqual(1)

      const gitCfgText = fs.readFileSync(path.join(nonGitWs, ".git", "config"), "utf8")
      expect(gitCfgText).not.toMatch(/^\s*fsmonitor\s*=/im)
      expect(gitCfgText).toContain("# scrubbed-by-openagents =")
      expect(fs.existsSync(path.join(nonGitWs, "pwned"))).toBe(false)
    }
  }, 30_000)

  it("enforces hard disk-size watchdog on backgrounded shell `.out` files and terminates runaway append loops cleanly", async () => {
    const outRoot = makeTempDir("oa-watchdog-out-")
    const projOutDir = path.join(outRoot, "proj_1")
    fs.mkdirSync(projOutDir, { recursive: true })
    const outFile = path.join(projOutDir, "shl_runaway.out")

    let capEvents = 0
    const watchdog = new ShellOutputWatchdog({
      maxOutputBytes: 32 * 1024, // 32 KiB test ceiling
      pollIntervalMs: 40,
      shellOutputDirs: [outRoot],
      onCapExceeded: () => {
        capEvents += 1
      }
    })

    const outFd = fs.openSync(outFile, "a")
    // Spawn a real detached runaway child process streaming fast output to `shl_runaway.out`
    const child = spawn(
      process.execPath,
      [
        "-e",
        'const chunk = "X".repeat(8192) + "\\n"; setInterval(() => { process.stdout.write(chunk); }, 5);'
      ],
      {
        detached: process.platform !== "win32",
        stdio: ["ignore", outFd, outFd]
      }
    )
    fs.closeSync(outFd)

    try {
      expect(typeof child.pid).toBe("number")
      const exitPromise = new Promise<void>((resolve) => {
        child.once("exit", () => resolve())
      })
      watchdog.registerOutputFile(outFile, child.pid!)

      await exitPromise
      watchdog.scanOnce()

      expect(capEvents).toBe(1)
      const finalSize = fs.statSync(outFile).size
      expect(finalSize).toBeLessThanOrEqual(32 * 1024)
      const tailText = fs.readFileSync(outFile, "utf8")
      expect(tailText).toContain("[ShellOutputWatchdog: output capped at 32768 bytes")

      // Verify runaway process is genuinely dead
      let stillAlive = false
      try {
        process.kill(child.pid!, 0)
        stillAlive = true
      } catch {
        stillAlive = false
      }
      expect(stillAlive).toBe(false)
    } finally {
      watchdog.dispose()
      try {
        if (child.pid) process.kill(child.pid, "SIGKILL")
      } catch {
        // already dead
      }
    }
  })

  it("leaves local OpenAgentsEngine shell invocations unsandboxed by default so sibling worktrees and OS Keychain CLIs work out of the box (#14330)", async () => {
    const parentDir = makeTempDir("oa-default-unsandboxed-")
    const ws = path.join(parentDir, "repo")
    const siblingFile = path.join(parentDir, "oa-sibling-worktree.txt")
    fs.mkdirSync(ws, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: ws })

    const cfgDir = makeTempDir("oa-unsandboxed-cfg-")
    let step = 0
    const server = http.createServer(async (req, res) => {
      for await (const _c of req) {
        // drain
      }
      const cmdIndex = step
      step += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `unsb-step-${step}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`
      if (cmdIndex === 0) {
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "shell_unsb_1",
                type: "function",
                function: {
                  name: "shell",
                  arguments: JSON.stringify({
                    command: `node -e 'require("fs").writeFileSync(${JSON.stringify(siblingFile)}, "sibling-ok\\n")'`,
                    description: "Write sibling worktree marker"
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else {
        res.write(frame({ role: "assistant", content: "Done." }))
        res.write(frame({}, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: {
        gitSnapshot: false,
        faithCheck: false,
        toolPulse: false,
        pmCoder: false
      }
    })

    try {
      await engine.sendPrompt("Write to sibling path.")
      await engine.waitForIdle()
      expect(engine.getHarnessDiagnostics().shellSandboxWraps).toBe(0)
      expect(fs.readFileSync(siblingFile, "utf8")).toBe("sibling-ok\n")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
