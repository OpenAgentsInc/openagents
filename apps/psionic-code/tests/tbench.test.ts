import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  CONTAINER_LOGS_MAX_CHARS,
  CONTAINER_LOGS_TOOL_NAME,
  ChatSession,
  CONTAINER_BASH_PREVIEW_HEAD_BYTES,
  CONTAINER_BASH_PREVIEW_TAIL_BYTES,
  DEFAULT_CONTAINER_READ_MAX_BYTES,
  DEFAULT_CONTAINER_READ_MAX_LINES,
  EXPLICIT_CONTAINER_READ_MAX_BYTES,
  EXPLICIT_CONTAINER_READ_MAX_LINES,
  PsionicTBenchController,
  buildPsionicTBenchPrompt,
  cleanupContainerBashSpillFiles,
  collectStepZeroContainerBriefing,
  computeAutocompleteItems,
  createContainerLogsTool,
  createDefaultWorkspaceTools,
  evaluateContainerPhaseTactic,
  extractContainerRequirements,
  formatComposeServicesSummary,
  formatFooterLeft,
  formatPsionicTBenchTaskListMarkdown,
  isLikelyReadOnlyContainerBash,
  judgeContainerRequirementsDecision,
  paginateContainerReadContent,
  parseContainerTacticProfile,
  parseTBenchSlashCommand,
  resetContainerBashSpillCounter,
  runContainerBash,
  runContainerLogs,
  runContainerRead,
  wrapWorkspaceToolsForContainer,
  type ChatEndpoint,
  type ChatTurnEvent,
  type ContainerExecFn
} from "../src/index.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Psionic Code Terminal-Bench /bench & /tbench integration", () => {
  it("parses /bench, /tbench, /tb, and /terminal-bench commands identically", () => {
    expect(parseTBenchSlashCommand("/bench")?.subcommand).toBe("list")
    expect(parseTBenchSlashCommand("/tbench")?.subcommand).toBe("list")
    expect(parseTBenchSlashCommand("/bench fix-git")).toMatchObject({
      subcommand: "run",
      taskQuery: "fix-git",
      loadOnly: false,
      noVerify: false
    })
    expect(parseTBenchSlashCommand("/bench load db-wal-recovery")).toMatchObject({
      subcommand: "load",
      taskQuery: "db-wal-recovery",
      loadOnly: true
    })
    expect(parseTBenchSlashCommand("/bench random tb2 --no-verify")).toMatchObject({
      subcommand: "random",
      suite: "tb2",
      noVerify: true
    })
    expect(parseTBenchSlashCommand("/bench verify")?.subcommand).toBe("verify")
    expect(parseTBenchSlashCommand("/bench status")?.subcommand).toBe("status")
    expect(parseTBenchSlashCommand("/bench reset")?.subcommand).toBe("reset")
    expect(parseTBenchSlashCommand("/bench stop")?.subcommand).toBe("stop")
    expect(parseTBenchSlashCommand("/bench help")?.subcommand).toBe("help")
  })

  it("routes /bench and /tbench through ChatSession.handleInput and includes tbench badge in footer", () => {
    const session = new ChatSession(mockEndpoint, "system", [], "local")
    expect(session.handleInput("/bench fix-git")).toEqual({
      kind: "tbench",
      rawCommand: "/bench fix-git"
    })
    expect(session.handleInput("/tbench list tb2")).toEqual({
      kind: "tbench",
      rawCommand: "/tbench list tb2"
    })
    expect(session.handleInput("/tb verify")).toEqual({
      kind: "tbench",
      rawCommand: "/tb verify"
    })

    const footer = formatFooterLeft({
      endpoint: mockEndpoint,
      mode: "auto",
      tbenchBadge: "tbench:fix-git"
    })
    expect(footer).toContain("PQ4A")
    expect(footer).toContain("tbench:fix-git")
  })

  it("provides live task & subcommand autocomplete for /bench and /tbench arguments", () => {
    const slashItems = computeAutocompleteItems("/ben")
    expect(slashItems.some((item) => item.label.startsWith("/bench"))).toBe(true)

    const argItems = computeAutocompleteItems("/bench db-wal")
    expect(argItems.length).toBeGreaterThan(0)
    expect(argItems[0]?.label).toBe("db-wal-recovery")

    const subItems = computeAutocompleteItems("/bench ver")
    expect(subItems.some((item) => item.label === "verify")).toBe(true)
  })

  it("executes help/status/stop cleanly and enforces forbidden container paths (/tests, /solution)", async () => {
    let bound: SessionContainerBinding | null = null
    const controller = new PsionicTBenchController({
      onBindContainer: (b) => {
        bound = b
      },
      onUnbindContainer: () => {
        bound = null
      }
    })

    const helpRes = await controller.executeSlashCommand("/bench help")
    expect(helpRes.kind).toBe("markdown")
    if (helpRes.kind === "markdown") {
      expect(helpRes.markdown).toContain("/bench <task>")
      expect(helpRes.markdown).toContain("/bench verify")
    }

    const statusRes = await controller.executeSlashCommand("/bench status")
    expect(statusRes.kind).toBe("markdown")
    if (statusRes.kind === "markdown") {
      expect(statusRes.markdown).toContain("No Terminal-Bench container")
    }

    const fakeBinding: SessionContainerBinding = {
      containerName: "oa-tbench-test-fake",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-fake-mirror",
      launcherDir: "/tmp/oa-tbench-fake-launcher",
      taskSlug: "fix-git"
    }
    bound = fakeBinding
    const wrapped = wrapWorkspaceToolsForContainer(createDefaultWorkspaceTools(), () => bound)
    const readTool = wrapped.find((t) => t.name === "read")!
    const envTool = wrapped.find((t) => t.name === "env_info")!

    const forbidden = await Effect.runPromise(
      readTool.executeRaw(JSON.stringify({ path: "/tests/test_outputs.py" }), {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1"
      })
    )
    expect(forbidden.ok).toBe(false)
    expect(forbidden.content).toContain("Refused")

    const envOut = await Effect.runPromise(
      envTool.executeRaw("{}", {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1",
        model: "local/pq4a",
        provider: "psionic-pq4a"
      })
    )
    expect(envOut.ok).toBe(true)
    expect(envOut.content).toContain("oa-tbench-test-fake")
    expect(envOut.content).toContain("fix-git")
  })

  it("classifies read-only vs mutating container bash commands accurately", () => {
    expect(isLikelyReadOnlyContainerBash("ls -la /app && find /app -type f 2>/dev/null")).toBe(true)
    expect(isLikelyReadOnlyContainerBash("git status && git log --oneline -n 5 2>&1")).toBe(true)
    expect(isLikelyReadOnlyContainerBash("python3 -c 'import bs4; print(bs4.__version__)'")).toBe(true)
    expect(
      isLikelyReadOnlyContainerBash('python3 -c "if 2 > 1 and 3 >= 2: print(\'ok\')"')
    ).toBe(true)
    expect(
      isLikelyReadOnlyContainerBash("python3 - <<'EOF'\nfor x in [1, 2]:\n  if x > 0: print(x)\nEOF")
    ).toBe(true)
    expect(isLikelyReadOnlyContainerBash("echo hello > /app/out.txt")).toBe(false)
    expect(isLikelyReadOnlyContainerBash("cat << 'EOF' > /app/filter.py\nprint(1)\nEOF")).toBe(false)
    expect(isLikelyReadOnlyContainerBash("rm -rf /app/tmp")).toBe(false)
    expect(isLikelyReadOnlyContainerBash("pip install lxml")).toBe(false)
    expect(
      isLikelyReadOnlyContainerBash("python3 -c \"open('/app/a.py', 'w').write('x')\"")
    ).toBe(false)
  })

  it("auto-retries truncated empty SSE streams and continues zero-write container prose plans", async () => {
    const encoder = new TextEncoder()
    const sse = (lines: ReadonlyArray<string>): Response =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const line of lines) {
              controller.enqueue(encoder.encode(`${line}\n\n`))
            }
            controller.close()
          }
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )

    const session = new ChatSession(
      {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "google/gemini-4-neon",
        apiKey: "tok"
      },
      undefined,
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      "/tmp",
      undefined,
      { reasoningEffort: "medium", decisionSettings: { enabled: false } }
    )
    session.bindContainer({
      containerName: "oa-tbench-test-retry",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-retry-mirror",
      launcherDir: "/tmp/oa-tbench-retry-launcher",
      taskSlug: "session-window-debug"
    })

    let callCount = 0
    const seenEfforts: Array<unknown> = []
    const mockFetch: typeof fetch = async (_input, init) => {
      callCount += 1
      if (typeof init?.body === "string") {
        const parsed = JSON.parse(init.body) as Record<string, unknown>
        seenEfforts.push(parsed["reasoning_effort"])
      }
      if (callCount === 1) {
        // Call 1: unexpected SSE EOF mid-reasoning (no [DONE], no finish_reason, empty text)
        return sse(['data: {"choices":[{"delta":{"reasoning_content":"Thinking..."}}]}'])
      }
      if (callCount === 2) {
        // Call 2: prose-only plan with 0 writes -> triggers zero-write continuation nudge
        return sse([
          'data: {"choices":[{"delta":{"content":"Let me design the fix first."},"finish_reason":"stop"}]}',
          "data: [DONE]"
        ])
      }
      // Call 3: completes cleanly after nudges
      return sse([
        'data: {"choices":[{"delta":{"content":"Implemented and verified."},"finish_reason":"stop"}]}',
        "data: [DONE]"
      ])
    }

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      session.streamTurn("Fix the bug", { fetchImpl: mockFetch }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
        )
      )
    )

    expect(callCount).toBe(4) // 1 truncated retry + 2 zero-write continuations + final answer
    expect(seenEfforts[0]).toBe("medium")
    expect(seenEfforts[1]).toBe("low") // stepped down after truncated SSE retry
    const doneEvent = events.find((e) => e._tag === "Done")
    expect(doneEvent?._tag).toBe("Done")
    if (doneEvent && doneEvent._tag === "Done") {
      expect(doneEvent.text).toContain("Implemented and verified.")
    }
  })

  it("extracts atomic container requirements and evaluates Nemotron container tactics cleanly", async () => {
    const reqs = extractContainerRequirements(
      [
        "[Terminal-Bench Practice Environment]",
        "- Task: sample",
        "",
        "Task Instruction:",
        "Fix the processor in /app/app/. Observed symptoms:",
        "- Sessions that were recently active get prematurely garbage-collected.",
        "- Merging two sessions fails to retract the previously fired aggregate.",
        "",
        "[Step-0 Container Snapshot]",
        "```",
        "=== FILES ===",
        "```"
      ].join("\n")
    )
    expect(reqs.length).toBeGreaterThanOrEqual(2)
    expect(reqs[0]?.text).toContain("prematurely garbage-collected")
    expect(reqs[1]?.text).toContain("retract the previously fired aggregate")

    expect(parseContainerTacticProfile("phase-effort")).toBe("phase-effort")
    expect(parseContainerTacticProfile("hybrid-delegate")).toBe("hybrid-delegate")
    expect(parseContainerTacticProfile("invalid-value", "off")).toBe("off")

    // Offline fallback check for Tactic A (edit thrash)
    const thrashDecision = await Effect.runPromise(
      evaluateContainerPhaseTactic(undefined, {
        taskSummary: "Fix session window bugs",
        round: 8,
        stepZeroInlined: true,
        filesEdited: ["/app/app/events.py"],
        editCountsByFile: { "/app/app/events.py": 5 },
        consecutiveReadOnlyRounds: 0,
        consecutiveErrors: 0,
        recentTools: ["edit(events.py)", "edit(events.py)"],
        hasRunSelfTest: false,
        lastToolOk: true
      })
    )
    expect(thrashDecision.fallback).toBe(true)
    expect(thrashDecision.editThrash).toBe(true)
    expect(thrashDecision.deterministicCue).toContain("selftest")

    // Syntax error deterministic gate for Tactic B
    const syntaxJudge = await Effect.runPromise(
      judgeContainerRequirementsDecision(undefined, {
        rawPrompt: "Task Instruction:\n- Fix /app/filter.py to remove scripts",
        assistantFinalText: "Done",
        evidence: {
          modifiedFiles: ["/app/filter.py"],
          syntaxOk: false,
          syntaxErrors: "SyntaxError: invalid syntax at line 12",
          diffOrCodeExcerpt: "",
          latestTestOutput: ""
        },
        repairPass: 0
      })
    )
    expect(syntaxJudge.allSatisfied).toBe(false)
    expect(syntaxJudge.shouldRepair).toBe(true)
    expect(syntaxJudge.repairPrompt).toContain("SyntaxError")
  })

  it("excludes Ch 247 sealed holdout splits from filterTBenchTasks when includeSealedHoldouts is false", async () => {
    const { filterTBenchTasks, isSealedTBenchSplit } = await import(
      "@openagentsinc/agent/q/tbench/tbenchCatalog.ts"
    )
    type TaskDescriptor = Parameters<typeof filterTBenchTasks>[0][number]
    const makeTask = (slug: string, ch247Split: TaskDescriptor["ch247Split"]): TaskDescriptor =>
      ({
        id: `tb4:${slug}`,
        slug,
        name: slug,
        suite: "tb4",
        suiteLabel: "TB 4.1",
        category: "software",
        subcategory: "",
        difficulty: "medium",
        description: "sample",
        tags: [],
        ch247Split
      }) as unknown as TaskDescriptor
    const tasks: ReadonlyArray<TaskDescriptor> = [
      makeTask("dev-one", "tb41_dev"),
      makeTask("confirm-one", "tb41_confirm"),
      makeTask("vault-one", "tb41_vault")
    ]
    const playable = filterTBenchTasks(tasks, { suite: "tb4", includeSealedHoldouts: false })
    expect(playable.map((t) => t.slug)).toEqual(["dev-one"])
    expect(playable.every((t) => !isSealedTBenchSplit(t.ch247Split))).toBe(true)

    const all = filterTBenchTasks(tasks, { suite: "tb4", includeSealedHoldouts: true })
    expect(all.map((t) => t.slug)).toEqual(["dev-one", "confirm-one", "vault-one"])
  })

  it("validates container_logs arguments, enforces 12 KB output cap, and exposes container_logs only on compose sessions (#14738)", async () => {
    const composeBinding: SessionContainerBinding = {
      containerName: "oa-tb-heat-pump-warranty-abc123-main-1",
      dockerBin: "/usr/local/bin/docker",
      dockerHost: "unix:///tmp/colima.sock",
      containerWorkdir: "/workspace",
      hostMirrorDir: "/tmp/oa-tb-hpw-mirror",
      launcherDir: "/tmp/oa-tb-hpw-launcher",
      taskSlug: "heat-pump-warranty",
      composeProjectName: "oa-tb-heat-pump-warranty-abc123",
      composeFilePath: "/tmp/hpw/environment/docker-compose.yaml",
      composeBaseFilePath: "/tmp/trials/hpw/docker-compose.base.yaml",
      composeEnvFilePath: "/tmp/trials/hpw/.env",
      composeServices: [
        "main",
        "warranty-portal",
        "asset-ledger",
        "document-vault",
        "returns-ledger",
        "compliance-ledger",
        "warranty-inbox"
      ],
      primaryService: "main",
      composeBin: "/usr/local/bin/docker",
      composePrefixArgs: ["compose"]
    }

    const singleBinding: SessionContainerBinding = {
      containerName: "oa-tb-single",
      dockerBin: "/usr/local/bin/docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tb-single-mirror",
      launcherDir: "/tmp/oa-tb-single-launcher",
      taskSlug: "fix-git"
    }

    // Rejects non-compose binding
    const nonComposeRes = await runContainerLogs(
      JSON.stringify({ service: "main" }),
      singleBinding
    )
    expect(nonComposeRes.ok).toBe(false)
    expect(nonComposeRes.content).toContain("docker-compose")

    // Rejects missing / invalid / unknown service, out-of-range tail, and unsafe since
    expect((await runContainerLogs("{}", composeBinding)).ok).toBe(false)
    expect((await runContainerLogs(JSON.stringify({ service: "../evil" }), composeBinding)).ok).toBe(false)
    const unknownSvc = await runContainerLogs(JSON.stringify({ service: "nonexistent" }), composeBinding)
    expect(unknownSvc.ok).toBe(false)
    expect(unknownSvc.content).toContain("warranty-portal")
    expect(
      (await runContainerLogs(JSON.stringify({ service: "warranty-portal", tail: 5000 }), composeBinding)).ok
    ).toBe(false)
    expect(
      (await runContainerLogs(JSON.stringify({ service: "warranty-portal", since: "--follow" }), composeBinding)).ok
    ).toBe(false)

    // Executes docker compose logs with exact flags and caps output strictly at 12 KB
    const seenCalls: Array<{ bin: string; args: ReadonlyArray<string> }> = []
    const hugeLog = `${"OLD_LOG_LINE\n".repeat(1200)}FINAL_SENTINEL_LINE`
    const tool = createContainerLogsTool(
      () => composeBinding,
      async (opts) => {
        seenCalls.push({ bin: opts.binding.dockerBin, args: opts.args })
        return {
          exitCode: 0,
          timedOut: false,
          stdout: Buffer.from(hugeLog, "utf8"),
          stderr: ""
        }
      }
    )

    const logOut = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ service: "warranty-portal", tail: 50, since: "5m" }), {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1"
      })
    )
    expect(logOut.ok).toBe(true)
    expect(logOut.content.length).toBeLessThanOrEqual(CONTAINER_LOGS_MAX_CHARS)
    expect(logOut.content).toContain("FINAL_SENTINEL_LINE")
    expect(logOut.preview).toContain("capped")
    expect(seenCalls).toHaveLength(1)
    expect(seenCalls[0]?.args).toEqual([
      "compose",
      "-p",
      "oa-tb-heat-pump-warranty-abc123",
      "--project-directory",
      "/tmp/hpw/environment",
      "--env-file",
      "/tmp/trials/hpw/.env",
      "-f",
      "/tmp/trials/hpw/docker-compose.base.yaml",
      "-f",
      "/tmp/hpw/environment/docker-compose.yaml",
      "logs",
      "--no-color",
      "--tail",
      "50",
      "--since",
      "5m",
      "warranty-portal"
    ])

    // ChatSession exposes `container_logs` ONLY when composeProjectName is bound
    const session = new ChatSession(mockEndpoint, undefined, [], "local")
    expect(session.getTools().some((t) => t.name === CONTAINER_LOGS_TOOL_NAME)).toBe(false)
    session.bindContainer(singleBinding)
    expect(session.getTools().some((t) => t.name === CONTAINER_LOGS_TOOL_NAME)).toBe(false)
    session.bindContainer(composeBinding)
    expect(session.getTools().some((t) => t.name === CONTAINER_LOGS_TOOL_NAME)).toBe(true)
    expect(session.getResolvedSystemPrompt()).toContain("container_logs")
    session.unbindContainer()
    expect(session.getTools().some((t) => t.name === CONTAINER_LOGS_TOOL_NAME)).toBe(false)
  })

  it("includes compose service health, state, and ports in Step-0 briefing, prompt, and catalog table (#14738)", async () => {
    const composeBinding: SessionContainerBinding = {
      containerName: "oa-tb-hpw-main-1",
      dockerBin: "/usr/local/bin/docker",
      dockerHost: null,
      containerWorkdir: "/workspace",
      hostMirrorDir: "/tmp/mirror",
      launcherDir: "/tmp/launcher",
      taskSlug: "heat-pump-warranty",
      composeProjectName: "oa-tb-hpw-123456",
      composeFilePath: "/tmp/hpw/environment/docker-compose.yaml",
      composeServices: ["main", "warranty-portal", "asset-ledger"],
      primaryService: "main",
      composeBin: "/usr/local/bin/docker",
      composePrefixArgs: ["compose"]
    }

    const briefing = await collectStepZeroContainerBriefing(composeBinding, {
      runCommand: async () => ({
        exitCode: 0,
        timedOut: false,
        stdout: [
          JSON.stringify({ Service: "main", State: "running", Health: "healthy" }),
          JSON.stringify({
            Service: "warranty-portal",
            State: "running",
            Health: "healthy",
            Publishers: [{ TargetPort: 8000, PublishedPort: 0, Protocol: "tcp" }]
          }),
          JSON.stringify({
            Service: "asset-ledger",
            State: "running",
            Health: "healthy",
            Publishers: [{ TargetPort: 8001, PublishedPort: 0, Protocol: "tcp" }]
          })
        ].join("\n"),
        stderr: "",
        combined: ""
      }),
      execImpl: async () => ({
        exitCode: 0,
        timedOut: false,
        stdout: Buffer.from("=== RUNTIMES ===\npython3: Python 3.13.0\n", "utf8"),
        stderr: ""
      })
    })
    expect(briefing).toBeDefined()
    expect(briefing).toContain("=== COMPOSE_SERVICES (project=oa-tb-hpw-123456) ===")
    expect(briefing).toContain("main [primary] (state=running, health=healthy)")
    expect(briefing).toContain("warranty-portal (state=running, health=healthy, ports=8000/tcp)")
    expect(briefing).toContain("asset-ledger (state=running, health=healthy, ports=8001/tcp)")
    expect(briefing).toContain("python3: Python 3.13.0")

    expect(formatComposeServicesSummary([], ["main", "kafka"], "main")).toContain("main [primary]")

    const prompt = buildPsionicTBenchPrompt(
      {
        trialId: "t1",
        conversationId: "c1",
        task: {
          id: "tb4/heat-pump-warranty",
          slug: "heat-pump-warranty",
          suite: "tb4",
          suiteLabel: "TB 4.1",
          taskDir: "/tmp/hpw",
          name: "terminal-bench/heat-pump-warranty",
          version: "4.1.0",
          description: "",
          category: "Operations",
          subcategory: "Claims",
          difficulty: "tb4.1",
          tags: [],
          artifacts: [],
          dockerImage: null,
          hasEnvironmentDockerfile: true,
          composeFilePath: "/tmp/hpw/environment/docker-compose.yaml",
          composeServices: ["main", "warranty-portal", "asset-ledger"],
          primaryService: "main",
          verifierEnvironmentMode: "separate",
          hasSeparateVerifierDockerfile: true,
          hasVerifyScript: true,
          cpus: 2,
          gpus: 0,
          gpuTypes: [],
          memoryMb: 4096,
          buildTimeoutSec: 600,
          agentTimeoutSec: 900,
          verifierTimeoutSec: 300,
          instruction: "Process warranty claims."
        },
        runtime: {
          dockerBin: "docker",
          dockerHost: null,
          endpointLabel: "Colima",
          serverVersion: "27.1",
          osArch: "linux/arm64",
          startedColimaProfile: null
        },
        imageTag: "oa-tbench/heat-pump-warranty:abc",
        imageSource: "built",
        containerName: "oa-tb-hpw-main-1",
        containerId: "abc123",
        containerWorkdir: "/workspace",
        hostMirrorDir: "/tmp/mirror",
        launcherDir: "/tmp/launcher",
        initialFiles: [],
        startedAtMs: Date.now(),
        composeProjectName: "oa-tb-hpw-123456",
        composeServices: ["main", "warranty-portal", "asset-ledger"],
        primaryService: "main",
        lastVerification: null
      },
      undefined,
      briefing
    )
    expect(prompt).toContain("Compose Project: `oa-tb-hpw-123456`")
    expect(prompt).toContain("container_logs")
    expect(prompt).toContain("warranty-portal (state=running, health=healthy, ports=8000/tcp)")

    const listMd = formatPsionicTBenchTaskListMarkdown(
      [
        {
          id: "tb4/heat-pump-warranty",
          slug: "heat-pump-warranty",
          suite: "tb4",
          suiteLabel: "TB 4.1",
          taskDir: "/tmp/hpw",
          name: "heat-pump-warranty",
          version: "4.1",
          description: "",
          category: "Operations",
          subcategory: "",
          difficulty: "tb4.1",
          tags: [],
          artifacts: [],
          dockerImage: null,
          hasEnvironmentDockerfile: true,
          composeFilePath: "/tmp/hpw/environment/docker-compose.yaml",
          composeServices: ["main", "warranty-portal", "asset-ledger"],
          primaryService: "main",
          verifierEnvironmentMode: "separate",
          hasSeparateVerifierDockerfile: true,
          hasVerifyScript: true,
          cpus: 2,
          gpus: 0,
          gpuTypes: [],
          memoryMb: 4096,
          buildTimeoutSec: 600,
          agentTimeoutSec: 900,
          verifierTimeoutSec: 300,
          instruction: "Work queue."
        }
      ],
      [
        {
          id: "tb4/heat-pump-warranty",
          slug: "heat-pump-warranty",
          suite: "tb4",
          suiteLabel: "TB 4.1",
          taskDir: "/tmp/hpw",
          name: "heat-pump-warranty",
          version: "4.1",
          description: "",
          category: "Operations",
          subcategory: "",
          difficulty: "tb4.1",
          tags: [],
          artifacts: [],
          dockerImage: null,
          hasEnvironmentDockerfile: true,
          composeFilePath: "/tmp/hpw/environment/docker-compose.yaml",
          composeServices: ["main", "warranty-portal", "asset-ledger"],
          primaryService: "main",
          verifierEnvironmentMode: "separate",
          hasSeparateVerifierDockerfile: true,
          hasVerifyScript: true,
          cpus: 2,
          gpus: 0,
          gpuTypes: [],
          memoryMb: 4096,
          buildTimeoutSec: 600,
          agentTimeoutSec: 900,
          verifierTimeoutSec: 300,
          instruction: "Work queue."
        }
      ],
      ""
    )
    expect(listMd).toContain("compose (3 svc)")
  })

  it("enforces strict container read pagination (250 lines / 16 KB default, 500 lines / 32 KB explicit) with continuation hints", async () => {
    const binding: SessionContainerBinding = {
      containerName: "oa-tbench-test-read-page",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-read-mirror",
      launcherDir: "/tmp/oa-tbench-read-launcher",
      taskSlug: "vllm-deepseek-streaming"
    }

    const files = new Map<string, string>()
    const lines1420 = Array.from({ length: 1_420 }, (_, i) => `line_${i + 1}: payload_value_${i + 1}`)
    files.set("/app/vllm/engine.py", `${lines1420.join("\n")}\n`)

    const longLines = Array.from({ length: 240 }, (_, i) => `row_${i + 1}:${"x".repeat(220)}`)
    files.set("/app/vllm/wide.py", `${longLines.join("\n")}\n`)

    files.set("/app/vllm/minified.json", `{"blob":"${"a".repeat(40_000)}"}`)

    const mockExec: ContainerExecFn = async ({ args }) => {
      const targetPath = args[args.length - 1] ?? ""
      const content = files.get(targetPath)
      if (content === undefined) {
        return { exitCode: 44, stdout: Buffer.alloc(0), stderr: "", timedOut: false }
      }
      return { exitCode: 0, stdout: Buffer.from(content, "utf8"), stderr: "", timedOut: false }
    }

    // 1. Default read (limit omitted) caps at 250 lines and appends exact continuation footer
    const page1 = await runContainerRead(
      JSON.stringify({ path: "/app/vllm/engine.py" }),
      binding,
      mockExec
    )
    expect(page1.ok).toBe(true)
    expect(page1.content).toContain("/app/vllm/engine.py (lines 1-250 of 1420)")
    expect(page1.content).toContain("  250| line_250: payload_value_250")
    expect(page1.content).not.toContain("  251| line_251:")
    expect(page1.content).toContain(
      `[showing lines 1–250 of 1,420 — use read("/app/vllm/engine.py", offset=251, limit=${DEFAULT_CONTAINER_READ_MAX_LINES}) or grep() to inspect specific sections]`
    )

    // 2. Continuation page with explicit limit > 500 clamps strictly to 500 lines
    const page2 = await runContainerRead(
      JSON.stringify({ path: "/app/vllm/engine.py", offset: 251, limit: 2_000 }),
      binding,
      mockExec
    )
    expect(page2.ok).toBe(true)
    expect(page2.content).toContain(
      `/app/vllm/engine.py (lines 251-${250 + EXPLICIT_CONTAINER_READ_MAX_LINES} of 1420)`
    )
    expect(page2.content).toContain("offset=751, limit=250")

    // 3. Final page has no continuation footer
    const finalPage = await runContainerRead(
      JSON.stringify({ path: "/app/vllm/engine.py", offset: 1_201, limit: 250 }),
      binding,
      mockExec
    )
    expect(finalPage.ok).toBe(true)
    expect(finalPage.content).toContain("/app/vllm/engine.py (lines 1201-1420 of 1420)")
    expect(finalPage.content).not.toContain("[showing lines ")

    // 4. Default byte cap (16 KB) clips before 250 lines when lines are wide, and explicit limit caps at 32 KB
    const wideDefault = await runContainerRead(
      JSON.stringify({ path: "/app/vllm/wide.py" }),
      binding,
      mockExec
    )
    expect(wideDefault.ok).toBe(true)
    const wideDefaultPage = paginateContainerReadContent("/app/vllm/wide.py", files.get("/app/vllm/wide.py")!)
    expect(wideDefaultPage.clippedByBytes).toBe(true)
    expect(wideDefaultPage.endLine).toBeLessThan(DEFAULT_CONTAINER_READ_MAX_LINES)
    expect(Buffer.byteLength(wideDefault.content, "utf8")).toBeLessThanOrEqual(
      DEFAULT_CONTAINER_READ_MAX_BYTES + 512
    )
    expect(wideDefault.content).toContain(`offset=${wideDefaultPage.endLine + 1}, limit=250`)

    const wideExplicit = paginateContainerReadContent("/app/vllm/wide.py", files.get("/app/vllm/wide.py")!, {
      limit: 500
    })
    expect(wideExplicit.clippedByBytes).toBe(true)
    expect(wideExplicit.endLine).toBeGreaterThan(wideDefaultPage.endLine)
    expect(Buffer.byteLength(wideExplicit.content, "utf8")).toBeLessThanOrEqual(
      EXPLICIT_CONTAINER_READ_MAX_BYTES + 512
    )

    // 5. Oversized single-line file stays strictly bounded within 16 KB
    const minified = await runContainerRead(
      JSON.stringify({ path: "/app/vllm/minified.json" }),
      binding,
      mockExec
    )
    expect(minified.ok).toBe(true)
    expect(minified.content).toContain("[line truncated]")
    expect(Buffer.byteLength(minified.content, "utf8")).toBeLessThanOrEqual(
      DEFAULT_CONTAINER_READ_MAX_BYTES + 512
    )

    // 6. Container tool descriptions advise grep / line-ranged read when bound and stay clean when unbound
    let activeBinding: SessionContainerBinding | null = null
    const baseTools = createDefaultWorkspaceTools()
    const origReadDesc = baseTools.find((t) => t.name === "read")!.description
    const wrapped = wrapWorkspaceToolsForContainer(baseTools, () => activeBinding, {
      execInContainer: mockExec
    })
    const wrappedRead = wrapped.find((t) => t.name === "read")!
    const wrappedBash = wrapped.find((t) => t.name === "bash")!
    expect(wrappedRead.description).toBe(origReadDesc)
    activeBinding = binding
    expect(wrappedRead.description).toContain("250 lines / 16 KB")
    expect(wrappedRead.description).toContain("grep()")
    expect(wrappedBash.description).toContain("/tmp/oa-out-N.log")
  })

  it("spills oversized container bash output (> 12 KB or > 200 lines) to /tmp/oa-out-N.log without touching /app", async () => {
    const binding: SessionContainerBinding = {
      containerName: "oa-tbench-test-bash-spill",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-spill-mirror",
      launcherDir: "/tmp/oa-tbench-spill-launcher",
      taskSlug: "vf2-speedup-networkx"
    }
    resetContainerBashSpillCounter(binding.containerName)

    const containerFiles = new Map<string, string>()
    const writtenPaths: Array<string> = []
    let cleanedUp = false

    const bigLogLines = Array.from(
      { length: 1_840 },
      (_, i) =>
        `[${String(i + 1).padStart(4, "0")}] ${
          i === 0
            ? "TOP_COMPILER_DIAGNOSTIC: error[E0308] mismatched types in src/vf2.rs:42"
            : i === 1_839
              ? "BOTTOM_TEST_SUMMARY: FAILED tests/test_vf2.py::test_digraph_iso (59 passed, 1 failed)"
              : `build_log_detail_entry_${i + 1}_payload_padding_for_size`
        }`
    )
    const bigLogText = bigLogLines.join("\n")
    expect(Buffer.byteLength(bigLogText, "utf8")).toBeGreaterThan(80 * 1024)

    const shortManyLines = Array.from({ length: 260 }, (_, i) => `item_${i + 1}`).join("\n")
    expect(Buffer.byteLength(shortManyLines, "utf8")).toBeLessThan(12 * 1024)

    const mockExec: ContainerExecFn = async ({ args, stdinBuffer }) => {
      const joined = args.join(" ")
      if (joined.includes('cat > "$1"')) {
        const dest = args[args.length - 1] ?? ""
        writtenPaths.push(dest)
        containerFiles.set(dest, stdinBuffer ? stdinBuffer.toString("utf8") : "")
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false }
      }
      if (joined.includes("rm -f /tmp/oa-out-*.log")) {
        cleanedUp = true
        for (const key of [...containerFiles.keys()]) {
          if (key.startsWith("/tmp/oa-out-")) containerFiles.delete(key)
        }
        return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false }
      }
      if (joined.includes('if [ ! -e "$1" ]')) {
        const targetPath = args[args.length - 1] ?? ""
        const content = containerFiles.get(targetPath)
        if (content === undefined) {
          return { exitCode: 44, stdout: Buffer.alloc(0), stderr: "", timedOut: false }
        }
        return { exitCode: 0, stdout: Buffer.from(content, "utf8"), stderr: "", timedOut: false }
      }
      const cmd = args[args.length - 1] ?? ""
      if (cmd === "echo small") {
        return { exitCode: 0, stdout: Buffer.from("small ok\n", "utf8"), stderr: "", timedOut: false }
      }
      if (cmd === "cargo test --verbose") {
        return { exitCode: 1, stdout: Buffer.from(bigLogText, "utf8"), stderr: "", timedOut: false }
      }
      if (cmd === "seq 1 260") {
        return { exitCode: 0, stdout: Buffer.from(shortManyLines, "utf8"), stderr: "", timedOut: false }
      }
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false }
    }

    // 1. Small output stays inline without spilling
    const smallRes = await runContainerBash(JSON.stringify({ command: "echo small" }), binding, mockExec)
    expect(smallRes.ok).toBe(true)
    expect(smallRes.content).toContain("small ok")
    expect(writtenPaths).toHaveLength(0)

    // 2. Oversized > 12 KB output spills to /tmp/oa-out-1.log, never touches /app, keeps head (<=4KB) + tail (<=6KB)
    const bigRes = await runContainerBash(
      JSON.stringify({ command: "cargo test --verbose" }),
      binding,
      mockExec
    )
    expect(bigRes.ok).toBe(false)
    expect(writtenPaths).toEqual(["/tmp/oa-out-1.log"])
    expect(writtenPaths.every((p) => p.startsWith("/tmp/oa-out-") && !p.startsWith("/app"))).toBe(true)
    expect(containerFiles.get("/tmp/oa-out-1.log")).toBe(bigLogText)
    expect(bigRes.content).toContain("TOP_COMPILER_DIAGNOSTIC: error[E0308]")
    expect(bigRes.content).toContain("BOTTOM_TEST_SUMMARY: FAILED tests/test_vf2.py::test_digraph_iso")
    expect(bigRes.content).toContain("1,840 lines saved to /tmp/oa-out-1.log — inspect with read or grep]")
    expect(Buffer.byteLength(bigRes.content, "utf8")).toBeLessThanOrEqual(
      CONTAINER_BASH_PREVIEW_HEAD_BYTES + CONTAINER_BASH_PREVIEW_TAIL_BYTES + 1024
    )

    // 3. Spilled file can be retrieved with strict pagination via runContainerRead
    const readSpill = await runContainerRead(
      JSON.stringify({ path: "/tmp/oa-out-1.log", offset: 900, limit: 25 }),
      binding,
      mockExec
    )
    expect(readSpill.ok).toBe(true)
    expect(readSpill.content).toContain("/tmp/oa-out-1.log (lines 900-924 of 1840)")
    expect(readSpill.content).toContain("build_log_detail_entry_900")

    // 4. Output exceeding 200 lines (even under 12 KB) spills to /tmp/oa-out-2.log with bounded lines
    const lineSpillRes = await runContainerBash(
      JSON.stringify({ command: "seq 1 260" }),
      binding,
      mockExec
    )
    expect(lineSpillRes.ok).toBe(true)
    expect(writtenPaths).toEqual(["/tmp/oa-out-1.log", "/tmp/oa-out-2.log"])
    expect(lineSpillRes.content).toContain("260 lines saved to /tmp/oa-out-2.log — inspect with read or grep]")
    expect(lineSpillRes.content).toContain("item_1")
    expect(lineSpillRes.content).toContain("item_260")
    expect(lineSpillRes.content).not.toContain("item_120\n")

    // 5. Cleanup removes /tmp/oa-out-*.log and resets counter back to 1
    const cleanRes = await cleanupContainerBashSpillFiles(binding, mockExec)
    expect(cleanRes.ok).toBe(true)
    expect(cleanedUp).toBe(true)
    expect(containerFiles.size).toBe(0)

    const afterCleanupRes = await runContainerBash(
      JSON.stringify({ command: "seq 1 260" }),
      binding,
      mockExec
    )
    expect(afterCleanupRes.content).toContain("/tmp/oa-out-1.log")
  })
})
