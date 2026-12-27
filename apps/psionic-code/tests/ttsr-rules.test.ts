import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { createSessionTranscript, parseSessionFile } from "../src/chat/transcript.ts"
import {
  BUILTIN_TTSR_RULES,
  TtsrCoordinator,
  loadWorkspaceTtsrRules
} from "../src/chat/ttsrRules.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" })
  fs.writeFileSync(
    path.join(dir, "AGENTS.md"),
    "# Rules\nNever edit files in the main checkout. Always use worktree isolation (`git worktree add`).\n",
    "utf8"
  )
  fs.writeFileSync(path.join(dir, "index.ts"), "export const v = 1\n", "utf8")
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Time-Traveling Stream Rules (TTSR) (#14888 / OMP-05)", () => {
  it("intercepts git-destructive-reset and main-checkout-edit pre-execution (even in mixed read+write batches), strips draft, injects <ttsr_rule>, and self-corrects without hitting user approval modal", async () => {
    expect(BUILTIN_TTSR_RULES.map((r) => r.id)).toEqual([
      "git-destructive-reset",
      "main-checkout-edit",
      "git-rebase-dirty-tree",
      "unbounded-test-suite-in-loop",
      "no-direct-google-api"
    ])

    const repoDir = makeTempDir("psionic-ttsr-repo-")
    initGitRepo(repoDir)

    const transcript = createSessionTranscript({
      cwd: repoDir,
      endpoint: mockEndpoint,
      sessionsDir: path.join(repoDir, ".sessions")
    })!

    const approvalPrompts: Array<string> = []
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repoDir,
      transcript,
      {
        permissionMode: "auto",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    let roundCall = 0
    const requestBodies: Array<string> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      roundCall += 1
      requestBodies.push(typeof init?.body === "string" ? init.body : "")
      if (roundCall === 1) {
        // Mixed batch: 2 reads + 1 violating write directly in primary checkout!
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "c_read_1",
                      type: "function",
                      function: { name: "read", arguments: JSON.stringify({ filePath: "index.ts" }) }
                    },
                    {
                      index: 1,
                      id: "c_read_2",
                      type: "function",
                      function: { name: "read", arguments: JSON.stringify({ filePath: "AGENTS.md" }) }
                    },
                    {
                      index: 2,
                      id: "c_bad_write",
                      type: "function",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          filePath: "clobbered.ts",
                          content: "export const bad = true\n"
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })
        ])
      }
      if (roundCall === 2) {
        // Next round: tries `git fetch origin main && git reset --hard origin/main` -> intercepted by `git-destructive-reset`!
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "c_bad_reset",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: "git fetch origin main && git reset --hard origin/main"
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({
          choices: [
            {
              delta: {
                content: "Understood — I will create an isolated worktree before making changes."
              },
              finish_reason: "stop"
            }
          ]
        })
      ])
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Implement feature safely", {
            fetchImpl,
            onApprovalRequest: async (req) => {
              approvalPrompts.push(req.toolName)
              return "deny"
            }
          })
        )
      )
    )
    await transcript.flush()

    // 1. Neither `clobbered.ts` nor any approval modal fired!
    expect(fs.existsSync(path.join(repoDir, "clobbered.ts"))).toBe(false)
    expect(approvalPrompts).toEqual([])
    expect(roundCall).toBe(3)

    // 2. Round 2 saw `<ttsr_rule id="main-checkout-edit">` and Round 3 saw `<ttsr_rule id="git-destructive-reset">`
    expect(requestBodies[1]).toContain('id=\\"main-checkout-edit\\"')
    expect(requestBodies[2]).toContain('id=\\"git-destructive-reset\\"')

    // 3. Aborted drafts were stripped from committed session history!
    const committedToolCalls = session
      .getHistory()
      .flatMap((m) => m.toolCalls ?? [])
      .map((tc) => tc.id)
    expect(committedToolCalls).not.toContain("c_bad_write")
    expect(committedToolCalls).not.toContain("c_bad_reset")

    // 4. Both `ttsr_trigger` events persisted in JSONL!
    const loaded = parseSessionFile(transcript.filePath)
    expect(loaded?.ttsrTriggers?.map((t) => t.ruleId)).toEqual([
      "main-checkout-edit",
      "git-destructive-reset"
    ])
    expect(
      events.some((e) => ChatTurnEvent.guards.SystemOneNotice(e) && e.component === "ttsr")
    ).toBe(true)
  })

  it("enforces git-rebase-dirty-tree, unbounded-test-suite-in-loop, and no-direct-google-api built-in rules", () => {
    const repoDir = makeTempDir("psionic-ttsr-builtins-")
    initGitRepo(repoDir)
    // Make working tree dirty
    fs.writeFileSync(path.join(repoDir, "index.ts"), "export const v = 2 // dirty\n", "utf8")

    const coord = new TtsrCoordinator()

    // Rule 3: `git-rebase-dirty-tree`
    const rebaseRes = coord.evaluateToolCalls({
      cwd: repoDir,
      userPrompt: "Rebase onto main",
      round: 0,
      calls: [{ toolName: "bash", rawArgs: JSON.stringify({ command: "git fetch origin main && git rebase origin/main" }) }]
    })
    expect(rebaseRes.kind).toBe("interrupt_and_retry")
    if (rebaseRes.kind === "interrupt_and_retry") {
      expect(rebaseRes.ruleId).toBe("git-rebase-dirty-tree")
    }

    // Rule 4: `unbounded-test-suite-in-loop` after a specific test file failed
    coord.observeRoundResults([
      {
        effectiveName: "bash",
        ok: false,
        mutated: false,
        content: " FAIL  tests/auth-flow.test.ts > rejects expired token\nAssertionError: expected 401"
      }
    ])
    const fullSuiteRes = coord.evaluateToolCalls({
      cwd: repoDir,
      userPrompt: "Fix auth test",
      round: 1,
      calls: [
        {
          toolName: "bash",
          rawArgs: JSON.stringify({
            command: "pnpm --dir apps/psionic-code test:local && pnpm --dir apps/psionic-code test:cloud"
          })
        }
      ]
    })
    expect(fullSuiteRes.kind).toBe("interrupt_and_retry")
    if (fullSuiteRes.kind === "interrupt_and_retry") {
      expect(fullSuiteRes.ruleId).toBe("unbounded-test-suite-in-loop")
    }

    // Targeted test file run IS allowed immediately!
    const targetedRes = coord.evaluateToolCalls({
      cwd: repoDir,
      userPrompt: "Fix auth test",
      round: 2,
      calls: [
        {
          toolName: "bash",
          rawArgs: JSON.stringify({ command: "timeout 30 pnpm vitest run tests/auth-flow.test.ts" })
        }
      ]
    })
    expect(targetedRes.kind).toBe("allow")

    // Rule 5: `no-direct-google-api` catches direct Google endpoint & GEMINI_API_KEY in code/bash while allowing rg searches
    const rgAllow = coord.evaluateToolCalls({
      cwd: repoDir,
      userPrompt: "Audit endpoints",
      round: 3,
      calls: [
        {
          toolName: "bash",
          rawArgs: JSON.stringify({ command: "rg generativelanguage.googleapis.com src/" })
        }
      ]
    })
    expect(rgAllow.kind).toBe("allow")

    const directGoogleBlocked = coord.evaluateToolCalls({
      cwd: repoDir,
      worktreeRoot: repoDir,
      userPrompt: "Add helper",
      round: 3,
      calls: [
        {
          toolName: "write",
          rawArgs: JSON.stringify({
            filePath: "src/client.ts",
            content: "const url = 'https://generativelanguage.googleapis.com/v1beta/models'\n"
          }),
          parsedInput: {
            filePath: "src/client.ts",
            content: "const url = 'https://generativelanguage.googleapis.com/v1beta/models'\n"
          }
        }
      ]
    })
    expect(directGoogleBlocked.kind).toBe("interrupt_and_retry")
    if (directGoogleBlocked.kind === "interrupt_and_retry") {
      expect(directGoogleBlocked.ruleId).toBe("no-direct-google-api")
    }
  })

  it("hot-loads .agents/ttsr/*.md with 0 base system-prompt tokens, intercepts stream_text mid-stream, and downgrades explicit user overrides to approval", async () => {
    const ws = makeTempDir("psionic-ttsr-workspace-")
    const ttsrDir = path.join(ws, ".agents", "ttsr")
    fs.mkdirSync(ttsrDir, { recursive: true })
    fs.writeFileSync(
      path.join(ttsrDir, "no-legacy-ui.md"),
      [
        "---",
        "id: no-legacy-ui-mention",
        "scope: stream_text",
        "match: FORBIDDEN_STREAM_PHRASE_XYZ",
        "action: interrupt_and_retry",
        "cooldownRounds: 2",
        "maxTriggersPerTurn: 1",
        "---",
        "Never emit FORBIDDEN_STREAM_PHRASE_XYZ; use @openagentsinc/ui primitives instead."
      ].join("\n"),
      "utf8"
    )

    const loadedRules = loadWorkspaceTtsrRules(ws)
    expect(loadedRules).toHaveLength(1)
    expect(loadedRules[0]!.id).toBe("no-legacy-ui-mention")

    const session = new ChatSession(
      mockEndpoint,
      "Clean base system prompt",
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      ws,
      undefined,
      {
        permissionMode: "bypassPermissions",
        bare: true,
        decisionSettings: { enabled: false }
      }
    )

    let callIdx = 0
    const seenSystemPrompts: Array<string> = []
    const seenBodies: Array<string> = []
    const fetchImpl: typeof fetch = async (_input, init) => {
      callIdx += 1
      const rawBody = String(init?.body ?? "{}")
      seenBodies.push(rawBody)
      const parsed = JSON.parse(rawBody) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
      }
      const sys = parsed.messages?.find((m) => m.role === "system")?.content ?? ""
      seenSystemPrompts.push(sys)

      if (callIdx === 1) {
        // Emit forbidden stream phrase mid-stream -> aborted & retried!
        return makeSseResponse([
          JSON.stringify({
            choices: [{ delta: { content: "You should import FORBIDDEN_STREAM_PHRASE_XYZ here." } }]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Use @openagentsinc/ui Row and InlinePair." } }]
        })
      ])
    }

    const events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(session.streamTurn("How should I build the panel?", { fetchImpl }))
      )
    )

    expect(callIdx).toBe(2)
    // 0 prompt tokens spent in system prompt before OR after trigger!
    expect(seenSystemPrompts[0]).not.toContain("no-legacy-ui-mention")
    expect(seenSystemPrompts[0]).not.toContain("FORBIDDEN_STREAM_PHRASE_XYZ")
    // Round 2 received `<ttsr_rule id="no-legacy-ui-mention">`
    expect(seenBodies[1]).toContain('id=\\"no-legacy-ui-mention\\"')
    const doneEv = events.find((e) => ChatTurnEvent.guards.Done(e))
    expect(doneEv && ChatTurnEvent.guards.Done(doneEv) ? doneEv.text : "").toBe(
      "Use @openagentsinc/ui Row and InlinePair."
    )

    // Explicit user override test: user prompt explicitly mentions `git reset --hard` -> downgrades to approval!
    const repoDir = makeTempDir("psionic-ttsr-override-")
    initGitRepo(repoDir)
    const coord = new TtsrCoordinator()
    const downgraded = coord.evaluateToolCalls({
      cwd: repoDir,
      userPrompt: "Please run git reset --hard HEAD right now to discard local scratch edits",
      round: 0,
      calls: [{ toolName: "bash", rawArgs: JSON.stringify({ command: "git reset --hard HEAD" }) }]
    })
    expect(downgraded.kind).toBe("inject_warning")
    if (downgraded.kind === "inject_warning") {
      expect(downgraded.warnings[0]?.triggerEvent.action).toBe("downgraded_to_approval")
      expect(downgraded.approvalRequiredRuleIds.size).toBe(1)
    }
  })

  it("main-checkout-edit intercepts bash heredoc/redirect writes and git commit in primary checkout while allowing linked worktrees and /dev/null or /tmp writes (#15103)", () => {
    const repoDir = makeTempDir("psionic-ttsr-bash-main-")
    initGitRepo(repoDir)
    fs.writeFileSync(
      path.join(repoDir, "AGENTS.md"),
      "Worktree isolation: never edit the primary checkout; use git worktree add ../oa-topic origin/main.\n",
      "utf8"
    )
    const wtDir = path.join(path.dirname(repoDir), `${path.basename(repoDir)}-wt`)
    execFileSync("git", ["worktree", "add", "-b", "wt-test", wtDir, "HEAD"], {
      cwd: repoDir,
      stdio: "ignore"
    })
    try {
      const coord = new TtsrCoordinator()

      // 1. Round 1: `write` intercepted in primary checkout
      const writeHit = coord.evaluateToolCalls({
        cwd: repoDir,
        userPrompt: "audit convex usage",
        round: 1,
        calls: [{ toolName: "write", rawArgs: JSON.stringify({ filePath: "docs/audits/a.md", content: "# hi" }) }]
      })
      expect(writeHit.kind).toBe("interrupt_and_retry")

      // 2. Round 3 (after cooldownRounds: 1): bash heredoc bypass `cat > docs/audits/a.md <<'EOF'` ALSO intercepted!
      const bashBypass = coord.evaluateToolCalls({
        cwd: repoDir,
        userPrompt: "audit convex usage",
        round: 3,
        calls: [
          {
            toolName: "bash",
            rawArgs: JSON.stringify({
              command: "mkdir -p docs/audits && cat > docs/audits/a.md <<'EOF'\n# Audit\nEOF\ngit add docs/audits/a.md && git commit -m 'docs: audit'"
            })
          }
        ]
      })
      expect(bashBypass.kind).toBe("interrupt_and_retry")
      if (bashBypass.kind === "interrupt_and_retry") {
        expect(bashBypass.triggerEvent.ruleId).toBe("main-checkout-edit")
        expect(bashBypass.triggerEvent.matchedPreview).toContain("docs/audits/a.md")
      }

      // 3. Fresh coordinator: read-only commands, `2>/dev/null`, `/tmp/probe.txt`, and writes inside linked worktree are ALLOWED
      const coord2 = new TtsrCoordinator()
      const allowedReadOnly = coord2.evaluateToolCalls({
        cwd: repoDir,
        userPrompt: "audit convex usage",
        round: 1,
        calls: [
          { toolName: "bash", rawArgs: JSON.stringify({ command: "ls apps/web 2>/dev/null && git status --short" }) },
          { toolName: "bash", rawArgs: JSON.stringify({ command: "echo hi > /tmp/probe.txt" }) },
          { toolName: "bash", rawArgs: JSON.stringify({ command: `cd ${wtDir} && cat > note.md <<'EOF'\nok\nEOF\ngit commit -m 'ok'` }) }
        ]
      })
      expect(allowedReadOnly.kind).toBe("allow")

      // 4. `git commit` directly in primary checkout is intercepted
      const commitInMain = coord2.evaluateToolCalls({
        cwd: repoDir,
        userPrompt: "audit convex usage",
        round: 2,
        calls: [{ toolName: "bash", rawArgs: JSON.stringify({ command: "git commit -m 'direct main commit'" }) }]
      })
      expect(commitInMain.kind).toBe("interrupt_and_retry")
    } finally {
      fs.rmSync(wtDir, { recursive: true, force: true })
    }
  })

  propTest(
    "PBT: every TTSR rule strictly enforces maxTriggersPerTurn and cooldownRounds (never loops infinitely)",
    property(
      gen.tuple(
        gen.int({ min: 1, max: 4 }),
        gen.int({ min: 0, max: 5 }),
        gen.int({ min: 5, max: 30 })
      ),
      ([maxTriggers, cooldown, totalRounds]) => {
        const coord = new TtsrCoordinator({
          includeBuiltins: false,
          loadWorkspaceRules: false,
          extraRules: [
            {
              id: "pbt-rule",
              scope: "tool_call",
              action: "interrupt_and_retry",
              reminder: "Do not call forbidden_pattern",
              cooldownRounds: cooldown,
              maxTriggersPerTurn: maxTriggers,
              match: /forbidden_pattern/
            }
          ]
        })

        const triggeredRounds: Array<number> = []
        for (let r = 0; r < totalRounds; r += 1) {
          const res = coord.evaluateToolCalls({
            cwd: "/tmp",
            userPrompt: "normal task",
            round: r,
            calls: [{ toolName: "bash", rawArgs: '{"command":"echo forbidden_pattern"}' }]
          })
          if (res.kind === "interrupt_and_retry") {
            triggeredRounds.push(r)
          }
        }

        expect(triggeredRounds.length).toBeLessThanOrEqual(maxTriggers)
        for (let i = 1; i < triggeredRounds.length; i += 1) {
          expect(triggeredRounds[i]! - triggeredRounds[i - 1]!).toBeGreaterThan(cooldown)
        }
      }
    )
  )
})
