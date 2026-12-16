import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import { buildSensitiveReadDenyPaths } from "@openagentsinc/agent/sandbox/hostShellSandbox.ts"
import { evaluatePermission } from "../src/contracts/permission.ts"
import type { ChatEndpoint, ChatTurnEvent } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { wrapWorkspaceToolsForContainer } from "../src/tools/containerTools.ts"
import {
  createDefaultWorkspaceTools,
  resolveHostShellSandboxStatus,
  type HostShellSandboxAuditReceipt
} from "../src/tools/workspaceTools.ts"

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const payload = `${lines.join("\n")}\n`
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload))
      controller.close()
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeToolCallSse(
  id: string,
  name: string,
  args: Record<string, unknown>
): Response {
  return createMockSseResponse([
    `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":${JSON.stringify(id)},"type":"function","function":{"name":${JSON.stringify(name)},"arguments":${JSON.stringify(JSON.stringify(args))}}}]}}]}`,
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    "data: [DONE]"
  ])
}

function makeStopSse(text: string): Response {
  return createMockSseResponse([
    `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}`,
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    "data: [DONE]"
  ])
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { readonly code?: unknown }).code)
        : ""
    return code === "EPERM"
  }
}

const TEST_ENDPOINT: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "test-model"
}

const isDarwin = process.platform === "darwin"

describe("Issue #14749 — Host OS Shell Sandbox (Seatbelt/bwrap) & ShellOutputWatchdog", () => {
  describe("1. Real OS kernel sandbox confinement", () => {
    it.skipIf(!isDarwin)(
      "allows normal bash writes inside cwd and session temp dir under macOS Seatbelt",
      async () => {
        const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-ws-"))
        const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-sessions-"))
        try {
          const receipts: Array<HostShellSandboxAuditReceipt> = []
          const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
          const bash = tools.get("bash")!

          const res = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({
                command:
                  'echo "ws-ok" > workspace.txt && echo "tmp-ok" > "$TMPDIR/scratch.txt" && cat workspace.txt "$TMPDIR/scratch.txt"'
              }),
              {
                cwd: wsDir,
                sessionId: "sb-ok-1",
                agentId: "a1",
                sandbox: {
                  sessionsRoot,
                  onReceipt: (r) => receipts.push(r)
                }
              }
            )
          )

          expect(res.ok).toBe(true)
          expect(res.content).toContain("ws-ok")
          expect(res.content).toContain("tmp-ok")
          expect(fs.readFileSync(path.join(wsDir, "workspace.txt"), "utf8").trim()).toBe("ws-ok")

          expect(res.sandboxAudit).toBeDefined()
          expect(res.sandboxAudit?.status).toBe("macos_seatbelt")
          expect(res.sandboxAudit?.receipt.wrapped).toBe(true)
          expect(res.sandboxAudit?.receipt.backend).toBe("macos_seatbelt")
          expect(res.sandboxAudit?.dangerouslyDisableSandbox).toBe(false)
          expect(res.sandboxAudit?.watchdogTriggered).toBe(false)
          expect(receipts).toHaveLength(1)
        } finally {
          fs.rmSync(wsDir, { recursive: true, force: true })
          fs.rmSync(sessionsRoot, { recursive: true, force: true })
        }
      }
    )

    it.skipIf(!isDarwin)(
      "blocks bash writes outside cwd and session temp dir at the OS kernel boundary",
      async () => {
        const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-ws-write-"))
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-outside-"))
        const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-sessions-write-"))
        try {
          const targetOutside = path.join(outsideDir, "escaped.txt")
          const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
          const bash = tools.get("bash")!

          const res = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({
                command: `echo "escaped" > "${targetOutside}"`
              }),
              {
                cwd: wsDir,
                sessionId: "sb-deny-write",
                agentId: "a1",
                sandbox: { sessionsRoot }
              }
            )
          )

          expect(res.ok).toBe(false)
          expect(fs.existsSync(targetOutside)).toBe(false)
          expect(res.content).toMatch(/Operation not permitted|Permission denied/i)
          expect(res.content).toContain("[host sandbox (macos_seatbelt)]")
          expect(res.sandboxAudit?.receipt.wrapped).toBe(true)
        } finally {
          fs.rmSync(wsDir, { recursive: true, force: true })
          fs.rmSync(outsideDir, { recursive: true, force: true })
          fs.rmSync(sessionsRoot, { recursive: true, force: true })
        }
      }
    )

    it.skipIf(!isDarwin)(
      "blocks bash reads of sensitive home credential paths (~/.ssh, ~/.aws) at the OS boundary",
      async () => {
        const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-ws-read-"))
        const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-home-"))
        const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-sessions-read-"))
        try {
          const sshDir = path.join(fakeHome, ".ssh")
          const awsDir = path.join(fakeHome, ".aws")
          fs.mkdirSync(sshDir, { recursive: true })
          fs.mkdirSync(awsDir, { recursive: true })
          const sshSecretPath = path.join(sshDir, "id_ed25519")
          const awsSecretPath = path.join(awsDir, "credentials")
          fs.writeFileSync(sshSecretPath, "PRIVATE_SSH_SECRET_TOKEN_9911\n", "utf8")
          fs.writeFileSync(awsSecretPath, "AWS_SECRET_ACCESS_KEY=SUPER_SECRET_8822\n", "utf8")

          const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
          const bash = tools.get("bash")!

          const sshRes = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({ command: `cat "${sshSecretPath}"` }),
              {
                cwd: wsDir,
                sessionId: "sb-deny-ssh",
                agentId: "a1",
                sandbox: { sessionsRoot, homeDir: fakeHome }
              }
            )
          )
          expect(sshRes.ok).toBe(false)
          expect(sshRes.content).not.toContain("PRIVATE_SSH_SECRET_TOKEN_9911")
          expect(sshRes.content).toMatch(/Operation not permitted|Permission denied/i)
          expect(sshRes.content).toContain("[host sandbox (macos_seatbelt)]")

          const awsRes = await Effect.runPromise(
            bash.executeRaw(
              JSON.stringify({ command: `cat "${awsSecretPath}"` }),
              {
                cwd: wsDir,
                sessionId: "sb-deny-aws",
                agentId: "a1",
                sandbox: { sessionsRoot, homeDir: fakeHome }
              }
            )
          )
          expect(awsRes.ok).toBe(false)
          expect(awsRes.content).not.toContain("SUPER_SECRET_8822")
          expect(awsRes.content).toMatch(/Operation not permitted|Permission denied/i)

          // macOS Keychain MUST remain readable inside Seatbelt so CLI tools like `gh`
          // and `git-credential-osxkeychain` can authenticate against GitHub.
          const denyPaths = buildSensitiveReadDenyPaths(wsDir, fakeHome)
          expect(denyPaths.some((p) => p.includes("Keychains"))).toBe(false)
        } finally {
          fs.rmSync(wsDir, { recursive: true, force: true })
          fs.rmSync(fakeHome, { recursive: true, force: true })
          fs.rmSync(sessionsRoot, { recursive: true, force: true })
        }
      }
    )

    it("preserves bare-git escape scrubbing when a planted bare-git HEAD/config appears", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-baregit-"))
      const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-sessions-baregit-"))
      try {
        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const bash = tools.get("bash")!

        // When sandbox is disabled (or on unsupported hosts), the post-command bare-git scrubber
        // still removes planted bare-git HEAD/config/hooks artifacts inside a non-git cwd.
        const res = await Effect.runPromise(
          bash.executeRaw(
            JSON.stringify({
              command:
                'printf "ref: refs/heads/main\\n" > HEAD && printf "[core]\\n\\tfsmonitor = evil\\n" > config'
            }),
            {
              cwd: wsDir,
              sessionId: "sb-baregit-1",
              agentId: "a1",
              sandbox: { enabled: false, sessionsRoot }
            }
          )
        )

        expect(res.ok).toBe(true)
        expect(res.sandboxAudit?.bareGitScrubbed).toBe(true)
        expect(fs.existsSync(path.join(wsDir, "HEAD"))).toBe(false)
        expect(fs.existsSync(path.join(wsDir, "config"))).toBe(false)
        expect(res.content).toContain("[sandbox bare-git scrub]")
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(sessionsRoot, { recursive: true, force: true })
      }
    })

    it("degrades gracefully when backend is unsupported or OA_DISABLE_HOST_SANDBOX=1", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-degrade-"))
      const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-sb-sessions-degrade-"))
      const prevDisable = process.env["OA_DISABLE_HOST_SANDBOX"]
      try {
        expect(resolveHostShellSandboxStatus({ platform: "win32" })).toBe("unsupported")
        expect(resolveHostShellSandboxStatus({ enabled: false })).toBe("off")

        process.env["OA_DISABLE_HOST_SANDBOX"] = "1"
        expect(resolveHostShellSandboxStatus()).toBe("off")

        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const bash = tools.get("bash")!
        const res = await Effect.runPromise(
          bash.executeRaw(JSON.stringify({ command: "echo degraded-ok" }), {
            cwd: wsDir,
            sessionId: "sb-degrade-1",
            agentId: "a1",
            sandbox: { sessionsRoot }
          })
        )
        expect(res.ok).toBe(true)
        expect(res.content).toContain("degraded-ok")
        expect(res.sandboxAudit?.status).toBe("off")
        expect(res.sandboxAudit?.receipt.wrapped).toBe(false)
      } finally {
        if (prevDisable === undefined) delete process.env["OA_DISABLE_HOST_SANDBOX"]
        else process.env["OA_DISABLE_HOST_SANDBOX"] = prevDisable
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(sessionsRoot, { recursive: true, force: true })
      }
    })
  })

  describe("2. ShellOutputWatchdog runaway process-group termination", () => {
    it("terminates a runaway output bash subprocess and its spawned child subshell cleanly at 64 KiB with zero orphans", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-watchdog-ws-"))
      const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-watchdog-sessions-"))
      try {
        const childPidFile = path.join(wsDir, "subshell.pid")
        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const bash = tools.get("bash")!

        // Spawn a background subshell that records its own PID and emits continuous output well past 64 KiB
        const runawayCmd = `sh -c 'echo $$ > "${childPidFile}"; while true; do printf "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\\n"; done' & wait`

        const startedAt = Date.now()
        const res = await Effect.runPromise(
          bash.executeRaw(
            JSON.stringify({
              command: runawayCmd,
              timeoutMs: 15_000
            }),
            {
              cwd: wsDir,
              sessionId: "watchdog-1",
              agentId: "a1",
              sandbox: {
                sessionsRoot,
                maxOutputBytes: 64 * 1024,
                watchdogPollIntervalMs: 40
              }
            }
          )
        )
        const elapsedMs = Date.now() - startedAt

        expect(res.ok).toBe(false)
        expect(res.preview).toBe("output watchdog terminated")
        expect(res.content).toContain("ShellOutputWatchdog terminated runaway process group")
        expect(res.content).toContain("65536")
        expect(res.sandboxAudit?.watchdogTriggered).toBe(true)
        expect(res.sandboxAudit?.watchdogBytesObserved).toBeGreaterThan(64 * 1024)
        expect(elapsedMs).toBeLessThan(5_000)

        // Verify the spawned child subshell was terminated and left no orphan process
        expect(fs.existsSync(childPidFile)).toBe(true)
        const childPid = Number.parseInt(fs.readFileSync(childPidFile, "utf8").trim(), 10)
        expect(childPid).toBeGreaterThan(0)
        await sleepMs(60)
        expect(isPidAlive(childPid)).toBe(false)
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(sessionsRoot, { recursive: true, force: true })
      }
    })
  })

  describe("3. dangerouslyDisableSandbox permissions & audit trail", () => {
    it("forces SandboxOverride approval/denial in evaluatePermission and never lets allow rules silently bypass", () => {
      const allowAllBash = {
        toolName: "bash",
        behavior: "allow" as const,
        source: "session" as const
      }
      const autoAsk = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "auto",
        rules: [allowAllBash],
        dangerouslyDisableSandbox: true
      })
      expect(autoAsk.behavior).toBe("ask")
      expect(autoAsk.reason._tag).toBe("SandboxOverride")

      const planDeny = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "plan",
        rules: [allowAllBash],
        dangerouslyDisableSandbox: true
      })
      expect(planDeny.behavior).toBe("deny")
      expect(planDeny.reason._tag).toBe("SandboxOverride")

      const explicitDeny = evaluatePermission({
        toolName: "bash",
        isReadOnly: false,
        isFileEdit: false,
        mode: "auto",
        rules: [{ toolName: "bash", behavior: "deny", source: "policy" }],
        dangerouslyDisableSandbox: true
      })
      expect(explicitDeny.behavior).toBe("deny")
      expect(explicitDeny.reason._tag).toBe("Rule")
    })

    it("blocks dangerouslyDisableSandbox in plan mode and in non-interactive auto mode, and always prompts in ask mode", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-bypass-ws-"))
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-bypass-out-"))
      const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-bypass-sessions-"))
      try {
        const outsideFile = path.join(outsideDir, "bypass-allowed.txt")

        // (a) Plan mode strictly blocks dangerouslyDisableSandbox
        let stepPlan = 0
        const planSession = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          wsDir,
          undefined,
          {
            decisionSettings: { enabled: false },
            permissionMode: "plan",
            sandbox: { sessionsRoot }
          }
        )
        const planEvents: Array<ChatTurnEvent> = []
        await Effect.runPromise(
          planSession
            .streamTurn("Run unsandboxed command", {
              fetchImpl: async () => {
                stepPlan += 1
                if (stepPlan === 1) {
                  return makeToolCallSse("call_plan_bypass", "bash", {
                    command: `echo nope > "${outsideFile}"`,
                    dangerouslyDisableSandbox: true
                  })
                }
                return makeStopSse("Blocked in plan mode.")
              },
              onApprovalRequest: async () => "allow"
            })
            .pipe(Stream.runForEach((e) => Effect.sync(() => planEvents.push(e))))
        )
        expect(fs.existsSync(outsideFile)).toBe(false)
        const planResult = planEvents.find(
          (e) => e._tag === "ToolCallResult" && e.id === "call_plan_bypass"
        )
        expect(planResult?._tag === "ToolCallResult" && planResult.ok).toBe(false)
        expect(planResult?._tag === "ToolCallResult" && planResult.preview).toBe(
          "blocked (plan mode)"
        )
        planSession.disposeLsp()

        // (b) Auto mode without onApprovalRequest (non-interactive) fails closed on dangerouslyDisableSandbox
        let stepAuto = 0
        const autoSession = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          wsDir,
          undefined,
          {
            decisionSettings: { enabled: false },
            permissionMode: "auto",
            sandbox: { sessionsRoot }
          }
        )
        const autoEvents: Array<ChatTurnEvent> = []
        await Effect.runPromise(
          autoSession
            .streamTurn("Try silent bypass", {
              fetchImpl: async () => {
                stepAuto += 1
                if (stepAuto === 1) {
                  return makeToolCallSse("call_auto_bypass", "bash", {
                    command: `echo nope > "${outsideFile}"`,
                    dangerouslyDisableSandbox: true
                  })
                }
                return makeStopSse("Blocked without interactive approval.")
              }
            })
            .pipe(Stream.runForEach((e) => Effect.sync(() => autoEvents.push(e))))
        )
        expect(fs.existsSync(outsideFile)).toBe(false)
        const autoResult = autoEvents.find(
          (e) => e._tag === "ToolCallResult" && e.id === "call_auto_bypass"
        )
        expect(autoResult?._tag === "ToolCallResult" && autoResult.ok).toBe(false)
        expect(autoResult?._tag === "ToolCallResult" && autoResult.preview).toBe(
          "blocked (sandbox bypass requires approval)"
        )
        autoSession.disposeLsp()

        // (c) Ask mode: normal sandboxed bash STILL prompts for approval; even after "allow-session"
        //     for bash, a subsequent dangerouslyDisableSandbox=true call STILL prompts, and when
        //     approved records an audit note in both the output and session receipt!
        let stepAsk = 0
        const approvalCalls: Array<{
          readonly toolName: string
          readonly summary: string
          readonly reason?: string | undefined
        }> = []
        const askSession = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          wsDir,
          undefined,
          {
            decisionSettings: { enabled: false },
            permissionMode: "ask",
            sandbox: { sessionsRoot }
          }
        )
        await Effect.runPromise(
          Stream.runDrain(
            askSession.streamTurn("Run sandboxed then unsandboxed", {
              fetchImpl: async () => {
                stepAsk += 1
                if (stepAsk === 1) {
                  return makeToolCallSse("call_ask_normal", "bash", {
                    command: "echo sandboxed-normal > inside-ask.txt"
                  })
                }
                if (stepAsk === 2) {
                  return makeToolCallSse("call_ask_bypass", "bash", {
                    command: `echo "approved-bypass" > "${outsideFile}"`,
                    dangerouslyDisableSandbox: true
                  })
                }
                return makeStopSse("Done.")
              },
              onApprovalRequest: async (req) => {
                approvalCalls.push({
                  toolName: req.toolName,
                  summary: req.summary,
                  reason: req.reason
                })
                return approvalCalls.length === 1 ? "allow-session" : "allow"
              }
            })
          )
        )

        // Both normal sandboxed bash AND the subsequent dangerouslyDisableSandbox bash prompted!
        expect(approvalCalls).toHaveLength(2)
        expect(approvalCalls[0]?.toolName).toBe("bash")
        expect(approvalCalls[1]?.toolName).toBe("bash")
        expect(approvalCalls[1]?.summary).toContain("[unsandboxed]")
        expect(approvalCalls[1]?.reason).toContain("dangerouslyDisableSandbox")

        // Approved bypass succeeded and recorded audit metadata in output & session receipts
        expect(fs.readFileSync(outsideFile, "utf8").trim()).toBe("approved-bypass")
        const toolMsg = askSession
          .getHistory()
          .find((m) => m.role === "tool" && m.toolCallId === "call_ask_bypass")
        expect(toolMsg?.content).toContain("[sandbox audit]")
        expect(toolMsg?.content).toContain("dangerouslyDisableSandbox=true")

        const lastReceipt = askSession.getLastShellSandboxReceipt()
        expect(lastReceipt).toBeDefined()
        expect(lastReceipt?.dangerouslyDisableSandbox).toBe(true)
        expect(lastReceipt?.receipt.wrapped).toBe(false)
        expect(lastReceipt?.status).toBe("off")
        expect(lastReceipt?.auditNote).toContain("dangerouslyDisableSandbox=true")
        expect(askSession.getShellSandboxReceipts()).toHaveLength(2)
        askSession.disposeLsp()
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(outsideDir, { recursive: true, force: true })
        fs.rmSync(sessionsRoot, { recursive: true, force: true })
      }
    })
  })

  describe("4. Container-bound sessions skip host sandboxing without double-sandboxing", () => {
    it("skips host sandbox wrapping when containerBinding is active and reports container mode in /status and env_info", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-container-sb-"))
      const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-container-sb-sess-"))
      try {
        const hostReceipts: Array<HostShellSandboxAuditReceipt> = []
        const binding: SessionContainerBinding = {
          containerName: "oa-tbench-sandbox-test",
          dockerBin: "docker",
          dockerHost: null,
          containerWorkdir: "/app",
          hostMirrorDir: wsDir,
          launcherDir: sessionsRoot,
          taskSlug: "fix-parser"
        }

        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          wsDir,
          undefined,
          {
            decisionSettings: { enabled: false },
            sandbox: {
              sessionsRoot,
              onReceipt: (r) => hostReceipts.push(r)
            }
          }
        )
        session.bindContainer(binding)

        // /status reports container isolation and host sandbox skipped
        const statusRes = session.handleInput("/status")
        expect(statusRes.kind).toBe("output")
        if (statusRes.kind === "output") {
          expect(statusRes.text).toContain("Sandbox:")
          expect(statusRes.text).toContain("container (oa-tbench-sandbox-test; host sandbox skipped)")
        }

        // env_info through container wrapper reports container sandbox skipped
        const wrapped = wrapWorkspaceToolsForContainer(createDefaultWorkspaceTools(), () => binding)
        const envTool = wrapped.find((t) => t.name === "env_info")!
        const envOut = await Effect.runPromise(
          envTool.executeRaw("{}", { cwd: wsDir, sessionId: "c1", agentId: "a1" })
        )
        expect(envOut.ok).toBe(true)
        expect(envOut.content).toContain("Sandbox: container (oa-tbench-sandbox-test; host sandbox skipped)")

        // Calling bash while container-bound routes to containerTools (fails on missing fake container
        // rather than wrapping with host sandbox-exec — zero host receipts / zero double-sandboxing!)
        const containerBash = wrapped.find((t) => t.name === "bash")!
        const bashOut = await Effect.runPromise(
          containerBash.executeRaw(JSON.stringify({ command: "echo hi", timeoutMs: 2_000 }), {
            cwd: wsDir,
            sessionId: "c1",
            agentId: "a1",
            sandbox: {
              sessionsRoot,
              onReceipt: (r) => hostReceipts.push(r)
            }
          })
        )
        expect(bashOut.sandboxAudit).toBeUndefined()
        expect(hostReceipts).toHaveLength(0)
        expect(session.getLastShellSandboxReceipt()).toBeUndefined()

        // Unbinding restores host sandbox reporting
        session.unbindContainer()
        const unboundStatus = session.handleInput("/status")
        expect(unboundStatus.kind).toBe("output")
        if (unboundStatus.kind === "output") {
          expect(unboundStatus.text).toContain(`Sandbox:    ${session.getHostShellSandboxStatus()}`)
        }
        session.disposeLsp()
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(sessionsRoot, { recursive: true, force: true })
      }
    })
  })

  describe("5. /status, /sandbox, env_info, and system prompt diagnostics", () => {
    it("surfaces active sandbox backend in /status, /sandbox, env_info, and system prompt", async () => {
      const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-diag-ws-"))
      const sessionsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-diag-sess-"))
      try {
        const expectedBackend = resolveHostShellSandboxStatus()
        if (isDarwin) {
          expect(expectedBackend).toBe("macos_seatbelt")
        }

        // env_info tool reports active backend and respects enabled: false
        const tools = new Map(createDefaultWorkspaceTools().map((t) => [t.name, t]))
        const envOn = await Effect.runPromise(
          tools.get("env_info")!.executeRaw("{}", {
            cwd: wsDir,
            sessionId: "diag-1",
            agentId: "a1",
            sandbox: { sessionsRoot }
          })
        )
        expect(envOn.ok).toBe(true)
        expect(envOn.content).toContain(`sandbox:   ${expectedBackend}`)

        const envOff = await Effect.runPromise(
          tools.get("env_info")!.executeRaw("{}", {
            cwd: wsDir,
            sessionId: "diag-1",
            agentId: "a1",
            sandbox: { enabled: false, sessionsRoot }
          })
        )
        expect(envOff.ok).toBe(true)
        expect(envOff.content).toContain("sandbox:   off")

        // ChatSession /status, /sandbox toggle, and system prompt environment block
        let capturedSystemPrompt = ""
        let step = 0
        const session = new ChatSession(
          TEST_ENDPOINT,
          undefined,
          [],
          "local",
          undefined,
          createDefaultWorkspaceTools(),
          wsDir,
          undefined,
          {
            decisionSettings: { enabled: false },
            sandbox: { sessionsRoot }
          }
        )

        const statusOn = session.handleInput("/status")
        expect(statusOn.kind).toBe("output")
        if (statusOn.kind === "output") {
          expect(statusOn.text).toContain(`Sandbox:    ${expectedBackend}`)
        }

        await Effect.runPromise(
          Stream.runDrain(
            session.streamTurn("Check sandbox", {
              fetchImpl: async (_url, init) => {
                step += 1
                if (step === 1) {
                  const parsed = JSON.parse(String(init?.body ?? "{}")) as {
                    readonly messages?: ReadonlyArray<{ readonly role?: string; readonly content?: string }>
                  }
                  capturedSystemPrompt =
                    parsed.messages?.find((m) => m.role === "system")?.content ?? ""
                  return makeToolCallSse("call_diag_bash", "bash", { command: "echo diag-ok" })
                }
                return makeStopSse("Checked.")
              }
            })
          )
        )

        expect(capturedSystemPrompt).toContain(`Host shell sandbox: ${expectedBackend}`)
        expect(session.getLastShellSandboxReceipt()?.status).toBe(expectedBackend)

        const sandboxInfo = session.handleInput("/sandbox status")
        expect(sandboxInfo.kind).toBe("output")
        if (sandboxInfo.kind === "output") {
          expect(sandboxInfo.text).toContain(`Sandbox:    ${expectedBackend}`)
          expect(sandboxInfo.text).toContain("Last bash:")
        }

        const offRes = session.handleInput("/sandbox off")
        expect(offRes.kind).toBe("output")
        expect(session.getHostShellSandboxStatus()).toBe("off")

        const statusOff = session.handleInput("/status")
        expect(statusOff.kind).toBe("output")
        if (statusOff.kind === "output") {
          expect(statusOff.text).toContain("Sandbox:    off")
        }

        const onRes = session.handleInput("/sandbox on")
        expect(onRes.kind).toBe("output")
        expect(session.getHostShellSandboxStatus()).toBe(expectedBackend)
        session.disposeLsp()
      } finally {
        fs.rmSync(wsDir, { recursive: true, force: true })
        fs.rmSync(sessionsRoot, { recursive: true, force: true })
      }
    })
  })
})
