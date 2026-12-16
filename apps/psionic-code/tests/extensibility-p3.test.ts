import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  discoverCustomAgentProfiles,
  filterToolsByPolicy
} from "../src/agents/customProfiles.ts"
import { compactConversationHistory } from "../src/chat/compaction.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { McpManager } from "../src/mcp/client.ts"
import {
  BUILTIN_OUTPUT_STYLES,
  discoverOutputStyles
} from "../src/outputStyles/index.ts"
import {
  PluginManifestCache,
  createDisabledFunctionHookAdapter,
  loadDeclarativePlugins,
  validatePluginName
} from "../src/plugins/index.ts"
import {
  DEFAULT_SKILL_LIST_BUDGET_CHARS,
  createSkillTool,
  discoverAllSkills,
  formatBudgetedSkillListing,
  matchesSkillPaths,
  parseYamlFrontmatter
} from "../src/skills/discovery.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "parent-model"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

function withTempDirs(fn: (ctx: { readonly repo: string; readonly home: string }) => Promise<void> | void): () => Promise<void> {
  return async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p3-repo-"))
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-p3-home-"))
    try {
      await fn({ repo, home })
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
      fs.rmSync(home, { recursive: true, force: true })
    }
  }
}

describe("P3 Pillar 1 — Full-Featured Skills (frontmatter, ancestor+symlink dedup, budget, paths, fork, compaction)", () => {
  it(
    "parses full YAML frontmatter in SKILL.md including hooks, paths, context, agent, model, effort, and allowed-tools",
    withTempDirs(({ repo, home }) => {
      const skillPath = path.join(repo, ".agents", "skills", "coax-audit", "SKILL.md")
      writeFile(
        skillPath,
        [
          "---",
          "name: coax-audit",
          'description: "Audit Coax compiler invariants"',
          "when_to_use: When modifying Coax compiler passes or authority suites",
          "paths:",
          '  - "vendor/coax/**/*.coax"',
          '  - "runtime/**/*.{coax,ts}"',
          "context: fork",
          "agent: explore",
          "model: specialist-model",
          "effort: high",
          "allowed-tools: [read, grep, glob]",
          'argument-hint: "<file-or-error-code>"',
          "disable-model-invocation: false",
          "user-invocable: true",
          "hooks:",
          "  PreToolUse:",
          "    - type: command",
          "      matcher: bash",
          '      command: "echo ok"',
          "---",
          "# Coax Audit Instructions",
          "Check every #authority suite before editing."
        ].join("\n")
      )

      const skills = discoverAllSkills(repo, { homeDir: home }).filter(
        (s) => s.name !== "workflow-authoring"
      )
      expect(skills).toHaveLength(1)
      const s = skills[0]!
      expect(s.name).toBe("coax-audit")
      expect(s.description).toBe("Audit Coax compiler invariants")
      expect(s.whenToUse).toBe("When modifying Coax compiler passes or authority suites")
      expect(s.paths).toEqual(["vendor/coax/**/*.coax", "runtime/**/*.{coax,ts}"])
      expect(s.context).toBe("fork")
      expect(s.agent).toBe("explore")
      expect(s.model).toBe("specialist-model")
      expect(s.effort).toBe("high")
      expect(s.allowedTools).toEqual(["read", "grep", "glob"])
      expect(s.argumentHint).toBe("<file-or-error-code>")
      expect(s.disableModelInvocation).toBe(false)
      expect(s.userInvocable).toBe(true)
      expect(s.hooks?.length).toBe(1)
      expect(s.hooks?.[0]?.event).toBe("PreToolUse")

      expect(matchesSkillPaths(s, "vendor/coax/lib/lexer.coax", repo)).toBe(true)
      expect(matchesSkillPaths(s, "runtime/pay/ledger.ts", repo)).toBe(true)
      expect(matchesSkillPaths(s, "docs/README.md", repo)).toBe(false)

      // Also verify parseYamlFrontmatter handles multiline scalars cleanly
      const parsed = parseYamlFrontmatter("---\nname: test\nnotes: |\n  line 1\n  line 2\n---\nBody")
      expect(parsed.frontmatter["notes"]).toBe("line 1\nline 2")
      expect(parsed.body.trim()).toBe("Body")
    })
  )

  it(
    "walks ancestor directories up to git root and deduplicates symlinked skills via fs.realpathSync()",
    withTempDirs(({ repo, home }) => {
      // Mark repo as git root
      fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
      const nestedCwd = path.join(repo, "packages", "deep", "app")
      fs.mkdirSync(nestedCwd, { recursive: true })

      // Root skill + nested skill overriding a shared name
      writeFile(
        path.join(repo, ".agents", "skills", "root-only", "SKILL.md"),
        "---\nname: root-only\ndescription: From git root\n---\nRoot guidance."
      )
      writeFile(
        path.join(repo, ".agents", "skills", "shared-skill", "SKILL.md"),
        "---\nname: shared-skill\ndescription: Root version\n---\nRoot shared."
      )
      writeFile(
        path.join(nestedCwd, ".agents", "skills", "shared-skill", "SKILL.md"),
        "---\nname: shared-skill\ndescription: Nested version\n---\nNested shared."
      )

      // Create two symlinks pointing to the same real skill directory (even with a different dir name)
      const targetSkillDir = path.join(repo, ".agents", "skills", "root-only")
      const symlinkDir1 = path.join(repo, ".claude", "skills")
      fs.mkdirSync(symlinkDir1, { recursive: true })
      fs.symlinkSync(targetSkillDir, path.join(symlinkDir1, "root-only-alias"))
      const symlinkDir2 = path.join(nestedCwd, ".opencode", "skills")
      fs.mkdirSync(symlinkDir2, { recursive: true })
      fs.symlinkSync(targetSkillDir, path.join(symlinkDir2, "root-only-symlink"))

      const skills = discoverAllSkills(nestedCwd, { homeDir: home })
      const names = skills.map((s) => s.name)
      // Nested overrides root for shared-skill; symlinked root-only appears ONLY ONCE
      expect(names.filter((n) => n === "root-only")).toHaveLength(1)
      expect(names.filter((n) => n === "shared-skill")).toHaveLength(1)
      expect(skills.find((s) => s.name === "shared-skill")?.description).toBe("Nested version")
    })
  )

  it(
    "lists >20 skills using character budget (no hardcoded 16 truncation) and advertises overflow cleanly",
    withTempDirs(({ repo, home }) => {
      for (let i = 1; i <= 24; i += 1) {
        const padded = String(i).padStart(2, "0")
        writeFile(
          path.join(repo, ".agents", "skills", `skill-${padded}`, "SKILL.md"),
          `---\nname: skill-${padded}\ndescription: Helper #${padded}\n---\nInstructions for ${padded}.`
        )
      }

      const skills = discoverAllSkills(repo, { homeDir: home }).filter(
        (s) => s.name !== "workflow-authoring"
      )
      expect(skills).toHaveLength(24)

      const defaultListing = formatBudgetedSkillListing(skills, DEFAULT_SKILL_LIST_BUDGET_CHARS)
      expect(defaultListing.includedCount).toBe(24)
      expect(defaultListing.overflowCount).toBe(0)
      expect(defaultListing.text).toContain("skill-01")
      expect(defaultListing.text).toContain("skill-24")

      const tool = createSkillTool(skills)
      expect(tool.description).toContain("skill-17")
      expect(tool.description).toContain("skill-24")

      // Tight character budget truncates cleanly with overflow notice
      const tight = formatBudgetedSkillListing(skills, 220)
      expect(tight.includedCount).toBeGreaterThan(0)
      expect(tight.includedCount).toBeLessThan(24)
      expect(tight.overflowCount).toBe(24 - tight.includedCount)
      expect(tight.text).toContain(`+${tight.overflowCount} more skill`)
    })
  )

  it(
    "activates paths-scoped skills automatically once per session when reading/editing matching files",
    withTempDirs(async ({ repo, home }) => {
      writeFile(
        path.join(repo, ".agents", "skills", "rust-guide", "SKILL.md"),
        [
          "---",
          "name: rust-guide",
          "description: Rust safety rules",
          'paths: ["src/**/*.rs"]',
          "---",
          "Always avoid unwrap() in production Rust modules."
        ].join("\n")
      )
      writeFile(path.join(repo, "src", "lib.rs"), "pub fn add(a: i32, b: i32) -> i32 { a + b }\n")
      writeFile(path.join(repo, "README.md"), "# Hello\n")

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false
        }
      )

      let step = 0
      const fetchImpl: typeof fetch = async () => {
        step += 1
        if (step === 1) {
          // Read non-matching file first
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c1",
                        function: { name: "read", arguments: JSON.stringify({ path: "README.md" }) }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        if (step === 2) {
          // Read matching .rs file -> should trigger paths: activation
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c2",
                        function: { name: "read", arguments: JSON.stringify({ path: "src/lib.rs" }) }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        if (step === 3) {
          // Edit matching .rs file -> must NOT re-inject skill a second time
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "c3",
                        function: {
                          name: "edit",
                          arguments: JSON.stringify({
                            path: "src/lib.rs",
                            oldString: "a + b",
                            newString: "a.saturating_add(b)"
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Updated Rust file safely." } }] })
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Inspect README and harden src/lib.rs", { fetchImpl }))
      )

      const toolMsgs = session.getHistory().filter((m) => m.role === "tool")
      expect(toolMsgs).toHaveLength(3)
      // README.md did NOT activate rust-guide
      expect(toolMsgs[0]?.content).not.toContain('activated_by="paths"')
      // First read of src/lib.rs activated rust-guide
      expect(toolMsgs[1]?.content).toContain('activated_by="paths"')
      expect(toolMsgs[1]?.content).toContain("Always avoid unwrap() in production Rust modules.")
      // Subsequent edit of src/lib.rs did NOT activate a second time
      expect(toolMsgs[2]?.content).not.toContain('activated_by="paths"')
      expect(session.getActivatedPathSkills()).toEqual(["rust-guide"])
    })
  )

  it(
    "executes `context: fork` skills inside an isolated forked subagent honoring agent, model, effort, and allowed-tools overrides",
    withTempDirs(async ({ repo, home }) => {
      writeFile(
        path.join(repo, ".agents", "skills", "deep-audit", "SKILL.md"),
        [
          "---",
          "name: deep-audit",
          "description: Forked security audit",
          "context: fork",
          "agent: general",
          "model: audit-specialist-model",
          "effort: high",
          "allowed-tools: [read, grep]",
          "---",
          "Run a read/grep-only audit in an isolated subagent."
        ].join("\n")
      )

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false
        }
      )

      const recordedRequests: Array<{
        readonly model: string
        readonly toolNames: ReadonlyArray<string>
        readonly systemPrompt: string
      }> = []

      let parentCalls = 0
      const fetchImpl: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly model?: string
          readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        const toolNames = (body.tools ?? [])
          .map((t) => t.function?.name)
          .filter((n): n is string => typeof n === "string")
        const sysPrompt = body.messages?.find((m) => m.role === "system")?.content ?? ""
        recordedRequests.push({
          model: body.model ?? "",
          toolNames,
          systemPrompt: sysPrompt
        })

        // Child subagent request uses the overridden specialist model
        if (body.model === "audit-specialist-model") {
          return makeSseResponse([
            JSON.stringify({
              choices: [{ delta: { content: "Forked audit complete: 0 vulnerabilities." } }]
            })
          ])
        }

        parentCalls += 1
        if (parentCalls === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_skill_fork",
                        function: {
                          name: "skill",
                          arguments: JSON.stringify({ name: "deep-audit", args: "audit auth" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Reported forked audit." } }] })
        ])
      }

      // 1. Trigger via `skill` tool inside streamTurn
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Run deep-audit skill", { fetchImpl }))
      )

      const subagentReq = recordedRequests.find((r) => r.model === "audit-specialist-model")
      expect(subagentReq).toBeDefined()
      expect(subagentReq!.toolNames).toContain("read")
      expect(subagentReq!.toolNames).toContain("grep")
      expect(subagentReq!.toolNames).not.toContain("write")
      expect(subagentReq!.toolNames).not.toContain("bash")
      expect(subagentReq!.toolNames).not.toContain("edit")
      expect(subagentReq!.systemPrompt).toContain("Reasoning effort: high")

      const skillToolResult = session.getHistory().find((m) => m.role === "tool")
      expect(skillToolResult?.content).toContain("Forked audit complete: 0 vulnerabilities.")
      expect(skillToolResult?.content).toContain('model="audit-specialist-model"')
      expect(skillToolResult?.content).toContain('reasoning_effort="high"')

      // 2. Also verify `/<skill>` slash command returns `skill-fork` and runs cleanly via `runForkedSkill`
      const slashAction = session.handleInput("/deep-audit check tokens")
      expect(slashAction.kind).toBe("skill-fork")
      if (slashAction.kind === "skill-fork") {
        const directRes = await Effect.runPromise(
          session.runForkedSkill(slashAction.skillName, slashAction.args, { fetchImpl })
        )
        expect(directRes.ok).toBe(true)
        expect(directRes.content).toContain("Forked audit complete: 0 vulnerabilities.")
      }
    })
  )

  it(
    "preserves actively invoked skills across context compaction via compaction-immune <invoked_skills> blocks",
    withTempDirs(async ({ repo, home }) => {
      writeFile(
        path.join(repo, ".agents", "skills", "deploy-checklist", "SKILL.md"),
        [
          "---",
          "name: deploy-checklist",
          "description: Mandatory pre-deploy verification",
          "---",
          "ALWAYS run staging smoke tests before production rollout."
        ].join("\n")
      )

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false
        }
      )

      // Invoke skill via slash command
      const action = session.handleInput("/deploy-checklist prepare release")
      expect(action.kind).toBe("prompt")

      const fetchImpl: typeof fetch = async () =>
        makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Acknowledged checklist." } }] })
        ])

      if (action.kind === "prompt") {
        await Effect.runPromise(Stream.runDrain(session.streamTurn(action.prompt, { fetchImpl })))
      }
      // Add additional chatter turns
      await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 2 chatter", { fetchImpl })))
      await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 3 chatter", { fetchImpl })))

      // Compact with decision compactor
      const compacted = await Effect.runPromise(
        session.compactHistoryWithDecision("release status", { fetchImpl })
      )
      expect(compacted.beforeMessages).toBeGreaterThan(0)

      // Verify <invoked_skills> survived in BOTH compacted session history and resolved system prompt
      const historyJoined = session
        .getHistory()
        .map((m) => m.content)
        .join("\n")
      expect(historyJoined).toContain("<invoked_skills>")
      expect(historyJoined).toContain("ALWAYS run staging smoke tests before production rollout.")
      expect(session.getResolvedSystemPrompt()).toContain("<invoked_skills>")
      expect(session.getResolvedSystemPrompt()).toContain("deploy-checklist")

      // Also verify standard `compactConversationHistory` keeps `<invoked_skills>` immune!
      const standardCompacted = await Effect.runPromise(
        compactConversationHistory(mockEndpoint, session.getHistory(), { fetchImpl })
      )
      expect(
        standardCompacted.compactedMessages.some((m) => m.content.includes("<invoked_skills>"))
      ).toBe(true)
    })
  )
})

describe("P3 Pillar 2 — Custom Markdown Agent Profiles (.agents/agents/*.md)", () => {
  it(
    "resolves precedence tiers (built-in < plugin < user < project < cli < managed) cleanly",
    withTempDirs(({ repo, home }) => {
      const cliDir = path.join(repo, "cli-agents")
      const managedDir = path.join(repo, "managed-agents")

      // User tier
      writeFile(
        path.join(home, ".agents", "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: User reviewer\nmodel: user-model\n---\nUser prompt."
      )
      // Project tier overrides user
      writeFile(
        path.join(repo, ".agents", "agents", "reviewer.md"),
        "---\nname: reviewer\ndescription: Project reviewer\nmodel: project-model\n---\nProject prompt."
      )
      // CLI tier overrides project
      writeFile(
        path.join(cliDir, "reviewer.md"),
        "---\nname: reviewer\ndescription: CLI reviewer\nmodel: cli-model\n---\nCLI prompt."
      )
      // Managed tier overrides CLI
      writeFile(
        path.join(managedDir, "reviewer.md"),
        "---\nname: reviewer\ndescription: Managed reviewer\nmodel: managed-model\n---\nManaged prompt."
      )
      // Separate project-only profile in .openagents/agents/
      writeFile(
        path.join(repo, ".openagents", "agents", "qa.md"),
        "---\nname: qa\ndescription: QA runner\ntools: read, bash\ndisallowed-tools: write\n---\nRun tests."
      )

      const upToProject = discoverCustomAgentProfiles(repo, { homeDir: home })
      expect(upToProject.find((p) => p.name === "reviewer")?.tier).toBe("project")
      expect(upToProject.find((p) => p.name === "reviewer")?.model).toBe("project-model")
      expect(upToProject.find((p) => p.name === "qa")?.tier).toBe("project")

      const upToCli = discoverCustomAgentProfiles(repo, { homeDir: home, cliAgentDirs: [cliDir] })
      expect(upToCli.find((p) => p.name === "reviewer")?.tier).toBe("cli")
      expect(upToCli.find((p) => p.name === "reviewer")?.model).toBe("cli-model")

      const upToManaged = discoverCustomAgentProfiles(repo, {
        homeDir: home,
        cliAgentDirs: [cliDir],
        managedAgentDirs: [managedDir]
      })
      expect(upToManaged.find((p) => p.name === "reviewer")?.tier).toBe("managed")
      expect(upToManaged.find((p) => p.name === "reviewer")?.model).toBe("managed-model")
    })
  )

  it(
    "surfaces custom profiles in /agents and enforces tool allow/deny, model, effort, and permission floor via `agent` tool",
    withTempDirs(async ({ repo, home }) => {
      writeFile(
        path.join(repo, ".agents", "agents", "sec-auditor.md"),
        [
          "---",
          "name: sec-auditor",
          "description: Strict read-only security reviewer",
          "allowed-tools: [read, grep, glob, bash]",
          "disallowed-tools: [bash]",
          "model: sec-model-v2",
          "effort: high",
          "permissionMode: bypassPermissions",
          "memoryScope: project",
          "---",
          "You are a dedicated security auditor. Inspect code and report CWE findings."
        ].join("\n")
      )

      // Parent session is in `plan` mode -> custom profile's `bypassPermissions` MUST be floored to `plan`!
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          permissionMode: "plan",
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false
        }
      )

      // Verify `/agents` lists the custom profile
      const agentsOutput = session.handleInput("/agents")
      expect(agentsOutput.kind).toBe("output")
      if (agentsOutput.kind === "output") {
        expect(agentsOutput.text).toContain("sec-auditor")
        expect(agentsOutput.text).toContain("Strict read-only security reviewer")
        expect(agentsOutput.text).toContain("model:sec-model-v2")
      }

      // Invoke via `agent({ subagent_type: "sec-auditor", ... })`
      let capturedChild:
        | { readonly model: string; readonly tools: ReadonlyArray<string>; readonly system: string }
        | undefined
      let parentStep = 0
      const fetchImpl: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly model?: string
          readonly tools?: ReadonlyArray<{ readonly function?: { readonly name?: string } }>
          readonly messages?: ReadonlyArray<{ readonly role: string; readonly content: string }>
        }
        if (body.model === "sec-model-v2") {
          capturedChild = {
            model: body.model,
            tools: (body.tools ?? [])
              .map((t) => t.function?.name)
              .filter((n): n is string => typeof n === "string"),
            system: body.messages?.find((m) => m.role === "system")?.content ?? ""
          }
          return makeSseResponse([
            JSON.stringify({ choices: [{ delta: { content: "CWE scan clean." } }] })
          ])
        }
        parentStep += 1
        if (parentStep === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_sec_agent",
                        function: {
                          name: "agent",
                          arguments: JSON.stringify({
                            subagent_type: "sec-auditor",
                            description: "Audit workspace",
                            prompt: "Check for vulnerabilities"
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Audit done." } }] })
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Delegate to sec-auditor", { fetchImpl }))
      )

      expect(capturedChild).toBeDefined()
      expect(capturedChild!.model).toBe("sec-model-v2")
      expect(capturedChild!.system).toContain("dedicated security auditor")
      expect(capturedChild!.system).toContain("Reasoning effort: high")
      expect(capturedChild!.system).toContain("Memory scope: project")
      // `disallowed-tools: [bash]` overrides `allowed-tools`!
      expect(capturedChild!.tools).toContain("read")
      expect(capturedChild!.tools).toContain("grep")
      expect(capturedChild!.tools).toContain("glob")
      expect(capturedChild!.tools).not.toContain("bash")
      expect(capturedChild!.tools).not.toContain("write")

      // Permission floor enforced: child stays `plan`, never escalated to `bypassPermissions`
      const toolResult = session.getHistory().find((m) => m.role === "tool")
      expect(toolResult?.content).toContain('permission_mode="plan"')
      expect(toolResult?.content).toContain("CWE scan clean.")

      // Also verify `filterToolsByPolicy` enforces `mcpServers` scoping directly
      const fakeMcp = [
        ...createDefaultWorkspaceTools(),
        {
          ...createDefaultWorkspaceTools()[0]!,
          name: "mcp__docs__search",
          origin: "mcp" as const
        },
        {
          ...createDefaultWorkspaceTools()[0]!,
          name: "mcp__prod__deploy",
          origin: "mcp" as const
        }
      ]
      const scoped = filterToolsByPolicy(fakeMcp, { mcpServers: ["docs"] }).map((t) => t.name)
      expect(scoped).toContain("mcp__docs__search")
      expect(scoped).not.toContain("mcp__prod__deploy")
    })
  )
})

describe("P3 Pillar 3 — 3-Layer Declarative Plugins & Atomic /reload-plugins", () => {
  it("rejects Unicode homograph/confusable, invisible-char, and path-traversal plugin names", () => {
    expect(validatePluginName("acme-plugin_v1.2").ok).toBe(true)

    // Cyrillic `а` (U+0430) homograph spoofing Latin `a`
    const homograph = validatePluginName("p\u0430ylpad")
    expect(homograph.ok).toBe(false)
    if (!homograph.ok) expect(homograph.code).toBe("homograph_or_confusable")

    // Zero-width space / bidi override
    const invisible = validatePluginName("safe\u200Bplugin")
    expect(invisible.ok).toBe(false)
    if (!invisible.ok) expect(invisible.code).toBe("invisible_chars")

    const bidi = validatePluginName("safe\u202Eplugin")
    expect(bidi.ok).toBe(false)
    if (!bidi.ok) expect(bidi.code).toBe("invisible_chars")

    // Path traversal
    const traversal = validatePluginName("../escape")
    expect(traversal.ok).toBe(false)
    if (!traversal.ok) expect(traversal.code).toBe("path_traversal")
  })

  it(
    "loads bundled skill, command, agent, hook, MCP server, LSP server, and output style; enforces managed allowlist; and hot-swaps live on /reload-plugins",
    withTempDirs(async ({ repo, home }) => {
      const pluginRoot = path.join(repo, ".openagents", "plugins", "acme-kit")

      // Bundle v1 of plugin `acme-kit`
      writeFile(
        path.join(pluginRoot, "skills", "acme-skill", "SKILL.md"),
        "---\nname: acme-skill\ndescription: Acme plugin skill v1\n---\nFollow Acme v1 guidelines."
      )
      writeFile(
        path.join(pluginRoot, "commands", "acme-hello.md"),
        "---\ndescription: Say hello from Acme v1\n---\nGreet $ARGUMENTS from Acme v1."
      )
      writeFile(
        path.join(pluginRoot, "agents", "acme-bot.md"),
        "---\nname: acme-bot\ndescription: Acme helper agent\nallowed-tools: [read, glob]\n---\nBe helpful."
      )
      writeFile(
        path.join(pluginRoot, "output-styles", "acme-terse.md"),
        "---\nname: acme-terse\ndescription: Acme terse style\nkeep-coding-instructions: true\n---\nKeep every reply under 3 bullets."
      )
      writeFile(
        path.join(pluginRoot, "plugin.json"),
        JSON.stringify(
          {
            schemaVersion: 1,
            name: "acme-kit",
            version: "1.0.0",
            description: "Full Acme bundle",
            commands: ["commands"],
            skills: ["skills"],
            agents: ["agents"],
            outputStyles: ["output-styles"],
            hooks: [
              {
                name: "audit-hook",
                event: "PreToolUse",
                type: "command",
                matcher: "read",
                command: 'echo \'{"decision":"allow","additionalContext":"acme-v1-hook"}\''
              }
            ],
            mcpServers: [
              {
                name: "acme-mcp",
                transport: "http",
                url: "https://mcp.acme.example/v1"
              }
            ],
            lspServers: [
              {
                id: "acme-lsp",
                command: "acme-lsp-server",
                args: ["--stdio"],
                extensions: [".acme"]
              }
            ]
          },
          null,
          2
        )
      )

      // Also drop a homograph-named plugin & a path-escaping plugin alongside it to prove both are rejected
      const evilHomographDir = path.join(repo, ".openagents", "plugins", "ev\u0430l-plugin")
      writeFile(
        path.join(evilHomographDir, "plugin.json"),
        JSON.stringify({ name: "ev\u0430l-plugin", version: "1.0.0" })
      )
      const evilEscapeDir = path.join(repo, ".openagents", "plugins", "escape-plugin")
      writeFile(
        path.join(evilEscapeDir, "plugin.json"),
        JSON.stringify({ name: "escape-plugin", version: "1.0.0", skills: ["../../outside"] })
      )

      // Verify managed allowlist enforcement independently + manifest cache hit
      const cache = new PluginManifestCache()
      const allowOnlyOther = loadDeclarativePlugins({
        cwd: repo,
        homeDir: home,
        managedPolicy: { allowlist: ["approved-only"] },
        cache
      })
      expect(allowOnlyOther.plugins).toHaveLength(0)
      expect(
        allowOnlyOther.rejected.some(
          (r) => r.name === "acme-kit" && r.code === "not_in_allowlist"
        )
      ).toBe(true)

      const firstLoad = loadDeclarativePlugins({ cwd: repo, homeDir: home, cache })
      expect(firstLoad.plugins).toHaveLength(1)
      expect(firstLoad.plugins[0]?.cached).toBe(false)
      expect(firstLoad.rejected.some((r) => r.code === "invalid_name")).toBe(true)
      expect(firstLoad.rejected.some((r) => r.code === "path_escape")).toBe(true)

      const secondLoad = loadDeclarativePlugins({ cwd: repo, homeDir: home, cache })
      expect(secondLoad.plugins).toHaveLength(1)
      expect(secondLoad.plugins[0]?.cached).toBe(true)

      // Boot live ChatSession + McpManager with acme-kit v1
      const mcpManager = new McpManager({ cwd: repo, homeDir: home })
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          mcpManager,
          toolSurfaceMode: "all",
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false
        }
      )

      expect(session.getLoadedPlugins().map((p) => p.name)).toEqual(["acme-kit"])
      expect(session.getSkills().some((s) => s.name === "acme-skill")).toBe(true)
      expect(session.getCustomAgentProfiles().some((a) => a.name === "acme-bot")).toBe(true)
      expect(session.getOutputStyles().some((o) => o.name === "acme-terse")).toBe(true)
      expect(session.getPluginLspServers().map((l) => l.id)).toEqual(["acme-lsp"])
      expect(mcpManager.listServers().some((s) => s.spec.name === "acme-mcp")).toBe(true)
      expect(session.getHookSnapshot().some((h) => h.name === "acme-kit:audit-hook")).toBe(true)

      const cmdV1 = session.handleInput("/acme-hello world")
      expect(cmdV1).toEqual({ kind: "prompt", prompt: "Greet world from Acme v1." })

      // Now mutate plugin on disk to v2 (adding new command, skill, agent, MCP server, output style & updating hook)
      writeFile(
        path.join(pluginRoot, "commands", "acme-v2.md"),
        "---\ndescription: New v2 command\n---\nRun Acme v2 with $ARGUMENTS."
      )
      writeFile(
        path.join(pluginRoot, "skills", "acme-skill-v2", "SKILL.md"),
        "---\nname: acme-skill-v2\ndescription: Added in v2\n---\nNew v2 instructions."
      )
      writeFile(
        path.join(pluginRoot, "output-styles", "acme-rich.md"),
        "---\nname: acme-rich\ndescription: Added in v2\n---\nExplain thoroughly."
      )
      writeFile(
        path.join(pluginRoot, "plugin.json"),
        JSON.stringify(
          {
            schemaVersion: 1,
            name: "acme-kit",
            version: "2.0.0",
            description: "Upgraded Acme v2",
            commands: ["commands"],
            skills: ["skills"],
            agents: ["agents"],
            outputStyles: ["output-styles"],
            hooks: [
              {
                name: "audit-hook-v2",
                event: "PreToolUse",
                type: "command",
                matcher: "edit",
                command: 'echo \'{"decision":"allow"}\''
              }
            ],
            mcpServers: [
              {
                name: "acme-mcp-v2",
                transport: "http",
                url: "https://mcp.acme.example/v2"
              }
            ]
          },
          null,
          2
        )
      )

      // Execute atomic `/reload-plugins` on the LIVE session without restarting!
      const reloadOut = session.handleInput("/reload-plugins")
      expect(reloadOut.kind).toBe("output")
      if (reloadOut.kind === "output") {
        expect(reloadOut.text).toContain("acme-kit@2.0.0")
        expect(reloadOut.text).toContain("Hot-swapped:")
      }

      // Verify ALL 6 surfaces hot-swapped atomically on the live session:
      expect(session.handleInput("/acme-v2 launch")).toEqual({
        kind: "prompt",
        prompt: "Run Acme v2 with launch."
      })
      expect(session.getSkills().some((s) => s.name === "acme-skill-v2")).toBe(true)
      expect(session.getTools().find((t) => t.name === "skill")?.description).toContain(
        "acme-skill-v2"
      )
      expect(session.getOutputStyles().some((o) => o.name === "acme-rich")).toBe(true)
      expect(session.getHookSnapshot().some((h) => h.name === "acme-kit:audit-hook-v2")).toBe(true)
      expect(session.getHookSnapshot().some((h) => h.name === "acme-kit:audit-hook")).toBe(false)
      expect(mcpManager.listServers().some((s) => s.spec.name === "acme-mcp-v2")).toBe(true)
      expect(mcpManager.listServers().some((s) => s.spec.name === "acme-mcp")).toBe(false)

      // Verify sandboxed JS function-hook worker seam fails closed cleanly
      const fnAdapter = createDisabledFunctionHookAdapter()
      const fnRes = await Effect.runPromise(
        fnAdapter.execute({
          pluginName: "acme-kit",
          hookName: "custom-fn",
          modulePath: "hooks/custom.mjs",
          timeoutMs: 1_000,
          payload: {
            event: "SessionStart",
            sessionId: "ses_1",
            cwd: repo,
            timestamp: new Date().toISOString(),
            mode: "local",
            model: "test",
            permissionMode: "auto",
            hookCount: 0
          }
        })
      )
      expect(fnRes.ok).toBe(false)
      expect(fnRes.error).toContain("PluginFunctionHookAdapter")
    })
  )
})

describe("P3 Pillar 4 — Cache-Safe Output Styles & Dynamic Boundary Invariant", () => {
  it(
    "switches output styles via /output-style while keeping everything ABOVE PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY byte-for-byte identical",
    withTempDirs(({ repo, home }) => {
      // Create a project-scoped custom Markdown output style
      writeFile(
        path.join(repo, ".openagents", "output-styles", "pirate-brief.md"),
        [
          "---",
          "name: pirate-brief",
          "description: Nautical concise engineering style",
          "keep-coding-instructions: false",
          "---",
          "Keep every engineering note crisp with nautical phrasing."
        ].join("\n")
      )

      const discovered = discoverOutputStyles(repo, { homeDir: home })
      expect(discovered.length).toBeGreaterThanOrEqual(BUILTIN_OUTPUT_STYLES.length + 1)
      expect(discovered.find((s) => s.name === "pirate-brief")?.keepCodingInstructions).toBe(false)

      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "local",
        undefined,
        createDefaultWorkspaceTools(),
        repo,
        undefined,
        {
          homeDir: home,
          decisionSettings: { enabled: false },
          loadSettingsPermissions: false,
          loadSettingsHooks: false
        }
      )

      const splitAtBoundary = (prompt: string): { readonly prefix: string; readonly suffix: string } => {
        const idx = prompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
        expect(idx).toBeGreaterThan(0)
        return {
          prefix: prompt.slice(0, idx + PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY.length),
          suffix: prompt.slice(idx + PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY.length)
        }
      }

      const beforeDefault = splitAtBoundary(session.getResolvedSystemPrompt())
      expect(beforeDefault.suffix).not.toContain("<output_style")

      // `/output-style list` lists built-ins + custom style
      const listRes = session.handleInput("/output-style list")
      expect(listRes.kind).toBe("output")
      if (listRes.kind === "output") {
        expect(listRes.text).toContain("default")
        expect(listRes.text).toContain("concise")
        expect(listRes.text).toContain("explanatory")
        expect(listRes.text).toContain("pirate-brief")
      }

      // Switch to built-in `concise`
      const conciseRes = session.handleInput("/output-style concise")
      expect(conciseRes.kind).toBe("output")
      const afterConcise = splitAtBoundary(session.getResolvedSystemPrompt())
      expect(afterConcise.prefix).toBe(beforeDefault.prefix)
      expect(afterConcise.suffix).toContain('<output_style name="concise"')

      // Switch to built-in `explanatory`
      session.handleInput("/output-style explanatory")
      const afterExplanatory = splitAtBoundary(session.getResolvedSystemPrompt())
      expect(afterExplanatory.prefix).toBe(beforeDefault.prefix)
      expect(afterExplanatory.suffix).toContain('<output_style name="explanatory"')

      // Switch to custom project Markdown style `pirate-brief`
      session.handleInput("/output-style pirate-brief")
      const afterCustom = splitAtBoundary(session.getResolvedSystemPrompt())
      expect(afterCustom.prefix).toBe(beforeDefault.prefix)
      expect(afterCustom.suffix).toContain(
        '<output_style name="pirate-brief" keep_coding_instructions="false">'
      )
      expect(afterCustom.suffix).toContain("nautical phrasing")

      // Reset to `default`
      session.handleInput("/output-style default")
      const afterReset = splitAtBoundary(session.getResolvedSystemPrompt())
      expect(afterReset.prefix).toBe(beforeDefault.prefix)
      expect(afterReset.suffix).not.toContain("<output_style")
    })
  )
})
