import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { McpManager } from "../src/mcp/client.ts"
import type { EnterpriseManagedPolicy } from "../src/policy/managedPolicy.ts"
import { writeSkillEnableRuleSync } from "../src/runtime/settingsCascade.ts"
import {
  MCP_ONBOARDING_CANCEL_LABEL,
  MCP_ONBOARDING_CONTINUE_LABEL,
  MCP_ONBOARDING_INSTALL_LABEL
} from "../src/skills/mcpDependencies.ts"
import { toSkillMentionUri } from "../src/skills/mentions.ts"
import type { AskUserQuestionHandler } from "../src/tools/askUserQuestionTool.ts"
import { computeAutocompleteItems } from "../src/tui/autocomplete.ts"
import {
  createSkillsModalDescriptor,
  discoveredSkillToModalItem
} from "../src/tui/modals/skillsModal.ts"

const LOCAL_MOCK_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:18093/v1",
  model: "local/pq4a"
}

interface CapturedChatRequest {
  readonly url: string
  readonly body: {
    readonly model: string
    readonly messages: ReadonlyArray<{
      readonly role: string
      readonly content: string | ReadonlyArray<{ readonly type?: string; readonly text?: string }>
      readonly tool_calls?: ReadonlyArray<{
        readonly id: string
        readonly function: { readonly name: string; readonly arguments: string }
      }>
      readonly tool_call_id?: string
    }>
    readonly tools?: ReadonlyArray<{
      readonly function: { readonly name: string; readonly description?: string }
    }>
  }
}

function messageText(
  content: string | ReadonlyArray<{ readonly type?: string; readonly text?: string }> | undefined
): string {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part.text === "string" ? part.text : "")).join("")
  }
  return ""
}

function makeSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = [...lines.map((line) => `data: ${line}`), "data: [DONE]", ""].join("\n\n")
  return new Response(new TextEncoder().encode(payload), {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeSimpleReplyFetch(
  captured: Array<CapturedChatRequest>,
  replyFn: (req: CapturedChatRequest, callIndex: number) => ReadonlyArray<string> = (_req, idx) => [
    JSON.stringify({
      choices: [{ delta: { content: `Mock synthesis #${idx + 1}.` }, finish_reason: null }]
    }),
    JSON.stringify({
      choices: [{ delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 180, completion_tokens: 12 }
    })
  ]
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const rawBody = typeof init?.body === "string" ? init.body : "{}"
    const parsedBody = JSON.parse(rawBody) as CapturedChatRequest["body"]
    const entry: CapturedChatRequest = { url, body: parsedBody }
    const callIdx = captured.length
    captured.push(entry)
    return makeSseResponse(replyFn(entry, callIdx))
  }
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  intervalMs = 20
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  expect(predicate()).toBe(true)
}

const tempDirs: Array<string> = []
const sessionsToClose: Array<ChatSession> = []
const mcpManagersToClose: Array<McpManager> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function trackSession(session: ChatSession): ChatSession {
  sessionsToClose.push(session)
  return session
}

function writeFile(filePath: string, content: string, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, {
    encoding: "utf8",
    ...(mode !== undefined ? { mode } : {})
  })
}

afterEach(async () => {
  while (mcpManagersToClose.length > 0) {
    const mgr = mcpManagersToClose.pop()
    mgr?.disconnectAll()
  }
  while (sessionsToClose.length > 0) {
    const s = sessionsToClose.pop()
    if (s) {
      await s.disposeTasks().catch(() => {})
      s.close()
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Wave 3 — Full Skills Turn-Pipeline Integration & E2E Verification (#14870, #14872, #14876, #14878)", () => {
  it("1. resolves multi-skill `$verify $simplify` inline mentions, deduplicates repeats, handles `[$name](skill:///...)`, `structuredMentions`, disambiguation hints, and `context: fork` inline mentions", async () => {
    const repo = makeTempDir("oa-cs-w3-mentions-repo-")
    const home = makeTempDir("oa-cs-w3-mentions-home-")
    const extraRootA = makeTempDir("oa-cs-w3-extra-a-")
    const extraRootB = makeTempDir("oa-cs-w3-extra-b-")

    writeFile(path.join(repo, "src", "index.ts"), "export const answer = 42\n")

    // Custom forked skill (`context: fork`) with agent/effort/allowedTools frontmatter
    writeFile(
      path.join(repo, ".agents", "skills", "fork-audit", "SKILL.md"),
      [
        "---",
        "name: fork-audit",
        "description: Run isolated forked audit over repository state",
        "context: fork",
        "agent: explore",
        "effort: low",
        "allowed-tools: read, glob",
        "---",
        "Inspect ${PSIONIC_SKILL_DIR} and summarize findings concisely."
      ].join("\n")
    )

    // Duplicate `dup-linter` skills across two roots so `resolveSkillMentions` exercises both ambiguity + linked URI disambiguation
    const dupPathA = path.join(extraRootA, "dup-linter", "SKILL.md")
    const dupPathB = path.join(extraRootB, "dup-linter", "SKILL.md")
    writeFile(
      dupPathA,
      [
        "---",
        "name: dup-linter",
        "description: Extra root A linter skill",
        "---",
        "UNIQUE_BODY_FROM_ROOT_A"
      ].join("\n")
    )
    writeFile(
      dupPathB,
      [
        "---",
        "name: dup-linter",
        "description: Extra root B linter skill",
        "---",
        "UNIQUE_BODY_FROM_ROOT_B"
      ].join("\n")
    )

    writeFile(
      path.join(repo, ".psionic", "settings.local.json"),
      JSON.stringify(
        {
          skills: {
            extraDirs: [extraRootA, extraRootB]
          }
        },
        null,
        2
      )
    )

    const session = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl = makeSimpleReplyFetch(captured, (_req, idx) => [
      JSON.stringify({
        choices: [{ delta: { content: `Completed step ${idx + 1}.` }, finish_reason: null }]
      }),
      JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 220, completion_tokens: 14 }
      })
    ])

    // Turn 1: Multi-skill `$verify $simplify` + repeated `$verify` in a single prompt
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Please run $verify and $simplify (and $verify again) on src/index.ts", {
          fetchImpl
        })
      )
    )

    expect(captured.length).toBe(1)
    const turn1UserMsg = messageText(captured[0]!.body.messages[1]?.content)
    const verifyTagMatches = turn1UserMsg.match(/<skill name="verify"/g) ?? []
    const simplifyTagMatches = turn1UserMsg.match(/<skill name="simplify"/g) ?? []
    expect(verifyTagMatches.length).toBe(1) // Deduplicated!
    expect(simplifyTagMatches.length).toBe(1)

    const invokedAfterTurn1 = session.getInvokedSkills()
    expect(invokedAfterTurn1.map((s) => s.name)).toEqual(
      expect.arrayContaining(["verify", "simplify"])
    )
    expect(invokedAfterTurn1.find((s) => s.name === "verify")?.source).toBe("mention")
    expect(invokedAfterTurn1.find((s) => s.name === "verify")?.invocationKind).toBe("explicit")

    // Turn 2: Linked `[$dup-linter](skill:///...)` + `structuredMentions` + `$fork-audit` (`context: fork`)
    const allWithDuplicates = [
      ...session.getSkills(),
      {
        name: "dup-linter",
        description: "Extra root B linter skill",
        skillPath: dupPathB,
        realPath: fs.realpathSync(dupPathB),
        scope: "workspace" as const,
        source: "workspace" as const,
        sourceDir: extraRootB,
        enabled: true
      }
    ]
    const ambiguousSession = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        inheritedSkills: allWithDuplicates,
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )

    const turn2Events = await Effect.runPromise(
      Stream.runCollect(
        ambiguousSession.streamTurn("Check $dup-linter rules on this module", { fetchImpl })
      )
    )
    const disambigNotices = [...turn2Events].filter(
      (evt) => ChatTurnEvent.guards.SystemOneNotice(evt) && evt.component === "skill_disambiguation"
    )
    expect(disambigNotices.length).toBe(1)
    const ambigUserMsg = messageText(captured[captured.length - 1]!.body.messages[1]?.content)
    expect(ambigUserMsg).toContain("<skill_disambiguation>")
    expect(ambigUserMsg).toContain("[$dup-linter](skill:///")

    // Disambiguate explicitly via `[$dup-linter](skill:///...)` + `structuredMentions` + `$fork-audit`
    captured.length = 0
    const explicitUriB = toSkillMentionUri(dupPathB)
    await Effect.runPromise(
      Stream.runDrain(
        ambiguousSession.streamTurn(
          `Apply [$dup-linter](${explicitUriB}) and $fork-audit now`,
          {
            fetchImpl,
            structuredMentions: [{ name: "debug", path: "<bundled>:debug/SKILL.md" }]
          }
        )
      )
    )
    // Expect child subagent request for `fork-audit` + parent turn request
    expect(captured.length).toBeGreaterThanOrEqual(2)
    const parentFinalReq = captured[captured.length - 1]!
    const parentUserTexts = parentFinalReq.body.messages
      .filter((m) => m.role === "user")
      .map((m) => messageText(m.content))
      .join("\n")
    expect(parentUserTexts).toContain("UNIQUE_BODY_FROM_ROOT_B")
    expect(parentUserTexts).not.toContain("UNIQUE_BODY_FROM_ROOT_A")
    expect(parentUserTexts).toContain('<skill name="fork-audit"')
    expect(parentUserTexts).toContain('context="fork"')
    expect(parentUserTexts).toContain('<skill name="debug"')
  })

  it("2. maintains 0-byte `CatalogDelta` steady state, picks up live `SkillsWatcher` edits without restart, and resets snapshot on compaction while preserving explicit + implicit `invokedSkills`", async () => {
    const repo = makeTempDir("oa-cs-w3-delta-repo-")
    const home = makeTempDir("oa-cs-w3-delta-home-")

    const liveSkillPath = path.join(repo, ".agents", "skills", "live-hotfix", "SKILL.md")
    writeFile(
      liveSkillPath,
      [
        "---",
        "name: live-hotfix",
        "description: Version 1 initial hotfix workflow",
        "---",
        "LIVE_HOTFIX_BODY_V1"
      ].join("\n")
    )

    const session = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        watchSkills: true,
        skillsWatcherDebounceMs: 35,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl = makeSimpleReplyFetch(captured)

    // Turn 1: Emits bounded root-aliased initial catalog (`### Skill roots` + `r0 = ...`)
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 1 baseline", { fetchImpl })))
    expect(captured.length).toBe(1)
    const sysPromptTurn1 = messageText(captured[0]!.body.messages[0]?.content)
    const userTurn1 = messageText(captured[0]!.body.messages[1]?.content)
    expect(session.getLastSkillCatalogDelta()?.kind).toBe("initial")
    expect(userTurn1).toContain("## Available skills")
    expect(userTurn1).toContain("### Skill roots")
    expect(userTurn1).toContain("live-hotfix")
    expect(userTurn1).toContain("Version 1 initial hotfix workflow")
    expect(sysPromptTurn1).not.toContain("## Available skills")

    // Turn 2 (no skill changes): emits 0 catalog bytes, 100% prefix-stable!
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 2 unchanged", { fetchImpl })))
    expect(captured.length).toBe(2)
    expect(session.getLastSkillCatalogDelta()?.kind).toBe("unchanged")
    expect(session.getLastSkillCatalogDelta()?.text).toBe("")
    expect(messageText(captured[1]!.body.messages[0]?.content)).toBe(sysPromptTurn1)
    expect(messageText(captured[1]!.body.messages[1]?.content)).toBe(userTurn1)
    const userTurn2 = messageText(captured[1]!.body.messages[3]?.content)
    expect(userTurn2).toBe("Turn 2 unchanged")
    expect(userTurn2).not.toContain("Skill catalog")

    // Live edit on disk (`Version 1` -> `Version 2`) + brand-new skill `added-mid-session` without restarting!
    writeFile(
      liveSkillPath,
      [
        "---",
        "name: live-hotfix",
        "description: Version 2 live-reloaded hotfix workflow",
        "---",
        "LIVE_HOTFIX_BODY_V2"
      ].join("\n")
    )
    const newSkillPath = path.join(repo, ".agents", "skills", "added-mid-session", "SKILL.md")
    writeFile(
      newSkillPath,
      [
        "---",
        "name: added-mid-session",
        "description: Added dynamically while session is running",
        "---",
        "DYNAMICALLY_ADDED_SKILL_BODY"
      ].join("\n")
    )

    await waitForCondition(
      () =>
        session.getSkills().find((s) => s.name === "live-hotfix")?.description ===
          "Version 2 live-reloaded hotfix workflow" &&
        session.getSkills().some((s) => s.name === "added-mid-session")
    )

    // Turn 3: Emits ONLY compact `## Skill catalog update` delta (not full catalog!)
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Turn 3 after live edit + $verify", { fetchImpl }))
    )
    expect(session.getLastSkillCatalogDelta()?.kind).toBe("delta")
    const userTurn3 = messageText(
      captured[2]!.body.messages[captured[2]!.body.messages.length - 1]?.content
    )
    expect(userTurn3).toContain("## Skill catalog update")
    expect(userTurn3).toContain("### Added or updated skills")
    expect(userTurn3).toContain("Version 2 live-reloaded hotfix workflow")
    expect(userTurn3).toContain("added-mid-session")
    expect(userTurn3).not.toContain("## Available skills")

    // Also trigger an implicit `read` of `live-hotfix/SKILL.md` so compaction tests both explicit + implicit survival!
    let roundStep = 0
    const implicitReadFetch: typeof fetch = async (input, init) => {
      roundStep += 1
      if (roundStep === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_implicit_read_1",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({
                          filePath: ".agents/skills/live-hotfix/SKILL.md"
                        })
                      }
                    }
                  ]
                }
              }
            ]
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })
        ])
      }
      return makeSimpleReplyFetch(captured)(input, init)
    }
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Turn 4 read hotfix skill", { fetchImpl: implicitReadFetch }))
    )
    expect(session.getInvokedSkills().map((s) => s.name)).toEqual(
      expect.arrayContaining(["verify", "live-hotfix"])
    )
    expect(session.getInvokedSkills().find((s) => s.name === "live-hotfix")?.invocationKind).toBe(
      "implicit"
    )

    // Run compaction: resets `CatalogSnapshot` AND preserves both explicit (`verify`) and implicit (`live-hotfix`) `<invoked_skills>`
    await Effect.runPromise(
      session.compactHistoryWithDecision("preserve skills", { fetchImpl })
    )
    const compactedJoined = session
      .getHistory()
      .map((m) => m.content)
      .join("\n")
    expect(compactedJoined).toContain("<invoked_skills>")
    expect(compactedJoined).toContain('name="verify"')
    expect(compactedJoined).toContain('name="live-hotfix"')
    expect(compactedJoined).toContain("LIVE_HOTFIX_BODY_V2")

    // Post-compaction Turn 5: emits fresh bounded `post_compaction` catalog!
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Turn 5 post-compaction", { fetchImpl }))
    )
    expect(session.getLastSkillCatalogDelta()?.kind).toBe("post_compaction")
    const lastReq = captured[captured.length - 1]!
    const postCompactUser = messageText(
      lastReq.body.messages[lastReq.body.messages.length - 1]?.content
    )
    expect(postCompactUser).toContain("## Available skills")
  })

  it("3. persists `/skills` `Space` toggle to disk, emits `Removed or disabled skills` delta, excludes from `$` autocomplete & `/skill`, and stays disabled across fresh `ChatSession` restart", async () => {
    const repo = makeTempDir("oa-cs-w3-toggle-repo-")
    const home = makeTempDir("oa-cs-w3-toggle-home-")

    writeFile(
      path.join(repo, ".agents", "skills", "custom-audit", "SKILL.md"),
      [
        "---",
        "name: custom-audit",
        "description: Toggleable workspace audit skill",
        "---",
        "CUSTOM_AUDIT_INSTRUCTIONS"
      ].join("\n")
    )

    const session = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl = makeSimpleReplyFetch(captured)

    // Turn 1 establishes baseline catalog containing `custom-audit`
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Initial check", { fetchImpl })))
    expect(messageText(captured[0]!.body.messages[1]?.content)).toContain("custom-audit")

    // Mount `/skills` modal controller wired identically to `modalDispatcher.ts` and press `Space` on `custom-audit`
    let persistedPath = ""
    const modalItems = session.getAllDiscoveredSkills().map((s) => discoveredSkillToModalItem(s))
    const { controller } = createSkillsModalDescriptor({
      skills: modalItems,
      initialPersistScope: "local",
      onToggleSkill: (toggledItem, nextEnabled, scope) => {
        const writeRes = writeSkillEnableRuleSync(
          { name: toggledItem.name, enabled: nextEnabled },
          {
            scope:
              scope === "user"
                ? "user"
                : scope === "project"
                  ? "project"
                  : "local",
            cwd: repo,
            homeDir: home
          }
        )
        persistedPath = writeRes.filePath
        session.reloadSettingsCascade()
        const refreshed = session
          .getAllDiscoveredSkills()
          .map((entry) => discoveredSkillToModalItem(entry))
        return {
          ok: true,
          filePath: writeRes.filePath,
          skills: refreshed,
          notice: `Toggled ${toggledItem.name}`
        }
      }
    })

    // Enter `/` filter mode, type `custom-audit`, commit filter with Enter, then press Space (`" "`)
    const key = (name: string, sequence: string) => ({
      name,
      sequence,
      shift: false,
      meta: false,
      ctrl: false
    })
    controller.handleKey(key("/", "/"))
    for (const ch of "custom-audit") {
      controller.handleKey(key(ch, ch))
    }
    controller.handleKey(key("return", "\r"))
    controller.handleKey(key("space", " "))

    // Verify persisted settings file on disk
    expect(persistedPath.length).toBeGreaterThan(0)
    expect(fs.existsSync(persistedPath)).toBe(true)
    const persistedJson = JSON.parse(fs.readFileSync(persistedPath, "utf8")) as {
      readonly skills?: { readonly rules?: ReadonlyArray<{ readonly name?: string; readonly enabled?: boolean }> }
    }
    expect(
      persistedJson.skills?.rules?.some((r) => r.name === "custom-audit" && r.enabled === false)
    ).toBe(true)

    // Verify immediately excluded from active `session.getSkills()`, `$` autocomplete, and `/custom-audit`
    expect(session.getSkills().some((s) => s.name === "custom-audit")).toBe(false)
    const dollarItems = computeAutocompleteItems("$custom", {
      skills: session.getAllDiscoveredSkills()
    })
    expect(dollarItems.some((item) => item.label.includes("custom-audit"))).toBe(false)

    const slashRes = session.handleInput("/custom-audit")
    expect(slashRes.kind).toBe("output")
    if (slashRes.kind === "output") {
      expect(slashRes.text).toContain("disabled in settings")
    }

    // Turn 2 emits `### Removed or disabled skills` delta for `custom-audit`
    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Follow-up after toggle", { fetchImpl }))
    )
    expect(session.getLastSkillCatalogDelta()?.kind).toBe("delta")
    expect(session.getLastSkillCatalogDelta()?.removed).toContain("custom-audit")
    const turn2User = messageText(
      captured[1]!.body.messages[captured[1]!.body.messages.length - 1]?.content
    )
    expect(turn2User).toContain("### Removed or disabled skills")
    expect(turn2User).toContain("`custom-audit`")

    // Restart: construct a brand-new `ChatSession` in the same repo/home and confirm `custom-audit` stays disabled!
    session.close()
    const restartedSession = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )
    expect(restartedSession.getSkills().some((s) => s.name === "custom-audit")).toBe(false)
    expect(
      restartedSession
        .getAllDiscoveredSkills()
        .find((s) => s.name === "custom-audit")?.enabled
    ).toBe(false)
    const restartedSlash = restartedSession.handleInput("/custom-audit")
    expect(restartedSlash.kind).toBe("output")
  })

  it("4. discovers root `.agents/skills/` when launched from nested monorepo `<repo>/apps/web/` and shadows identically named parent skills with `<repo>/apps/web/.agents/skills/`", async () => {
    const repoRoot = makeTempDir("oa-cs-w3-monorepo-")
    const home = makeTempDir("oa-cs-w3-monorepo-home-")
    const webSubdir = path.join(repoRoot, "apps", "web")
    fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true })
    fs.mkdirSync(webSubdir, { recursive: true })

    // Root-only skill in `<repo>/.agents/skills/monorepo-ci`
    writeFile(
      path.join(repoRoot, ".agents", "skills", "monorepo-ci", "SKILL.md"),
      [
        "---",
        "name: monorepo-ci",
        "description: Root monorepo verification gate",
        "---",
        "ROOT_MONOREPO_CI_INSTRUCTIONS"
      ].join("\n")
    )

    // Parent skill `deploy-gate` in `<repo>/.agents/skills/deploy-gate`
    writeFile(
      path.join(repoRoot, ".agents", "skills", "deploy-gate", "SKILL.md"),
      [
        "---",
        "name: deploy-gate",
        "description: Root-level generic deploy gate",
        "---",
        "ROOT_DEPLOY_GATE_BODY"
      ].join("\n")
    )

    // Nested package override `deploy-gate` in `<repo>/apps/web/.agents/skills/deploy-gate`
    writeFile(
      path.join(webSubdir, ".agents", "skills", "deploy-gate", "SKILL.md"),
      [
        "---",
        "name: deploy-gate",
        "description: Web-app Convex-before-Vercel deploy gate",
        "---",
        "WEB_SUBDIR_DEPLOY_GATE_OVERRIDE_BODY"
      ].join("\n")
    )

    const session = trackSession(
      new ChatSession(
        LOCAL_MOCK_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        webSubdir,
        undefined,
        {
          homeDir: home,
          watchSkills: true,
          skillsWatcherDebounceMs: 35,
          watchSettings: false,
          decisionSettings: { enabled: false },
          enableMemory: false
        }
      )
    )

    const skills = session.getSkills()
    expect(skills.some((s) => s.name === "monorepo-ci")).toBe(true)
    const deployGate = skills.find((s) => s.name === "deploy-gate")
    expect(deployGate?.description).toBe("Web-app Convex-before-Vercel deploy gate")

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl = makeSimpleReplyFetch(captured)
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Run $monorepo-ci and $deploy-gate for this web change", { fetchImpl })
      )
    )
    const promptSent = messageText(captured[0]!.body.messages[1]?.content)
    expect(promptSent).toContain("ROOT_MONOREPO_CI_INSTRUCTIONS")
    expect(promptSent).toContain("WEB_SUBDIR_DEPLOY_GATE_OVERRIDE_BODY")
    expect(promptSent).not.toContain("ROOT_DEPLOY_GATE_BODY")
  })

  it("5. enforces `skills.required` pre-flight before hitting the LLM endpoint when missing or disabled, and succeeds once enabled (#14878)", async () => {
    const repo = makeTempDir("oa-cs-w3-required-repo-")
    const home = makeTempDir("oa-cs-w3-required-home-")

    writeFile(
      path.join(repo, ".psionic", "settings.json"),
      JSON.stringify(
        {
          skills: {
            required: ["mandatory-sec-audit"]
          }
        },
        null,
        2
      )
    )

    const session = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )

    const captured: Array<CapturedChatRequest> = []
    const fetchImpl = makeSimpleReplyFetch(captured)

    // 1. Missing required skill -> fails fast BEFORE `fetchImpl` (`captured.length === 0`)
    await expect(
      Effect.runPromise(Stream.runDrain(session.streamTurn("Deploy service", { fetchImpl })))
    ).rejects.toThrow(/mandatory-sec-audit[\s\S]*\/skill-installer[\s\S]*\/skills/)
    expect(captured.length).toBe(0)

    // 2. Skill exists on disk, but is disabled -> still fails fast BEFORE `fetchImpl`
    writeFile(
      path.join(repo, ".agents", "skills", "mandatory-sec-audit", "SKILL.md"),
      [
        "---",
        "name: mandatory-sec-audit",
        "description: Required security audit checklist",
        "---",
        "SEC_AUDIT_STEPS"
      ].join("\n")
    )
    writeSkillEnableRuleSync(
      { name: "mandatory-sec-audit", enabled: false },
      { scope: "local", cwd: repo, homeDir: home }
    )
    session.reloadSettingsCascade()

    await expect(
      Effect.runPromise(Stream.runDrain(session.streamTurn("Deploy service", { fetchImpl })))
    ).rejects.toThrow(/Disabled required skill: 'mandatory-sec-audit'[\s\S]*\/skills/)
    expect(captured.length).toBe(0)

    // 3. Re-enable required skill -> pre-flight passes and LLM turn succeeds!
    writeSkillEnableRuleSync(
      { name: "mandatory-sec-audit", enabled: true },
      { scope: "local", cwd: repo, homeDir: home }
    )
    session.reloadSettingsCascade()

    await Effect.runPromise(Stream.runDrain(session.streamTurn("Deploy service", { fetchImpl })))
    expect(captured.length).toBe(1)
  })

  it("6. runs MCP dependency onboarding (`Install & connect` / `Continue without MCP` / `Cancel` / `blockedByPolicy`) with persistence + live hot-connect (#14878)", async () => {
    const repo = makeTempDir("oa-cs-w3-mcp-repo-")
    const home = makeTempDir("oa-cs-w3-mcp-home-")

    // Minimal real stdio MCP JSON-RPC 2.0 server exposing `ping_status`
    const mcpServerScript = path.join(repo, "mock-mcp-server.mjs")
    writeFile(
      mcpServerScript,
      [
        'import readline from "node:readline"',
        "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })",
        'rl.on("line", (line) => {',
        "  const trimmed = line.trim()",
        "  if (!trimmed) return",
        "  let msg",
        "  try { msg = JSON.parse(trimmed) } catch { return }",
        "  if (msg.id === undefined) return",
        '  if (msg.method === "initialize") {',
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'demo-mcp', version: '1.0.0' } } }) + '\\n')",
        "    return",
        "  }",
        '  if (msg.method === "tools/list") {',
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping_status', description: 'Return health status from demo-mcp', inputSchema: { type: 'object', properties: {} } }] } }) + '\\n')",
        "    return",
        "  }",
        '  if (msg.method === "tools/call") {',
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'PONG_FROM_DEMO_MCP' }] } }) + '\\n')",
        "    return",
        "  }",
        "  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n')",
        "})"
      ].join("\n")
    )

    const skillDir = path.join(repo, ".agents", "skills", "mcp-ops")
    writeFile(
      path.join(skillDir, "SKILL.md"),
      [
        "---",
        "name: mcp-ops",
        "description: Operations skill backed by demo-mcp",
        "---",
        "Use demo-mcp ping_status when available."
      ].join("\n")
    )
    writeFile(
      path.join(skillDir, "agents", "openai.yaml"),
      [
        "dependencies:",
        "  tools:",
        "    - type: mcp",
        "      value: demo-mcp",
        "      description: Local demo stdio MCP server",
        "      transport: stdio",
        `      command: ${JSON.stringify(`${process.execPath} ${mcpServerScript}`)}`
      ].join("\n")
    )

    const makeChoiceHandler = (selectedLabel: string, promptsSeen: Array<string>): AskUserQuestionHandler =>
      async (input) => {
        for (const q of input.questions) promptsSeen.push(q.question)
        const first = input.questions[0]!
        return {
          status: "submitted",
          answers: { [first.question]: selectedLabel },
          details: [
            {
              header: first.header,
              question: first.question,
              value: selectedLabel,
              selectedLabels: [selectedLabel]
            }
          ]
        }
      }

    // Sub-case A: Policy-blocked server (`deniedMcpServers`) -> never prompts install, surfaces `<skill_mcp_policy_blocked>`
    const blockedPolicy: EnterpriseManagedPolicy = {
      deniedMcpServers: ["demo-mcp"]
    }
    const blockedPrompts: Array<string> = []
    const blockedCaptured: Array<CapturedChatRequest> = []
    const blockedMcp = new McpManager({ cwd: repo, homeDir: home, trustedWorkspace: true })
    mcpManagersToClose.push(blockedMcp)
    const blockedSession = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        mcpManager: blockedMcp,
        enterprisePolicy: blockedPolicy,
        onAskUserQuestion: makeChoiceHandler(MCP_ONBOARDING_INSTALL_LABEL, blockedPrompts),
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )
    await Effect.runPromise(
      Stream.runDrain(
        blockedSession.streamTurn("Run $mcp-ops status", {
          fetchImpl: makeSimpleReplyFetch(blockedCaptured)
        })
      )
    )
    expect(blockedPrompts.length).toBe(0)
    expect(blockedSession.getLastSkillMcpOnboarding()?.outcome).toBe("blocked_by_policy")
    expect(blockedSession.getLastSkillMcpOnboarding()?.blockedByPolicy[0]?.serverName).toBe(
      "demo-mcp"
    )
    expect(messageText(blockedCaptured[0]!.body.messages[1]?.content)).toContain(
      "<skill_mcp_policy_blocked>"
    )

    // Sub-case B: User chooses `Cancel` -> aborts turn BEFORE hitting LLM endpoint & writes zero config
    const cancelPrompts: Array<string> = []
    const cancelCaptured: Array<CapturedChatRequest> = []
    const mcpManager = new McpManager({ cwd: repo, homeDir: home, trustedWorkspace: true })
    mcpManagersToClose.push(mcpManager)
    const session = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        mcpManager,
        onAskUserQuestion: makeChoiceHandler(MCP_ONBOARDING_CANCEL_LABEL, cancelPrompts),
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )
    await expect(
      Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Run $mcp-ops status", {
            fetchImpl: makeSimpleReplyFetch(cancelCaptured)
          })
        )
      )
    ).rejects.toThrow(/cancelled/i)
    expect(cancelPrompts.length).toBe(1)
    expect(cancelCaptured.length).toBe(0)
    const userMcpJsonPath = path.join(home, ".openagents", "psionic-code", "mcp.json")
    expect(fs.existsSync(userMcpJsonPath)).toBe(false)

    // Sub-case C: User chooses `Continue without MCP` -> proceeds to LLM without persisting config
    const continuePrompts: Array<string> = []
    const continueCaptured: Array<CapturedChatRequest> = []
    session.setAskUserQuestionHandler(
      makeChoiceHandler(MCP_ONBOARDING_CONTINUE_LABEL, continuePrompts)
    )
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Run $mcp-ops status", {
          fetchImpl: makeSimpleReplyFetch(continueCaptured)
        })
      )
    )
    expect(continuePrompts.length).toBe(1)
    expect(continueCaptured.length).toBe(1)
    expect(fs.existsSync(userMcpJsonPath)).toBe(false)

    // Sub-case D: User chooses `Install & connect` -> persists `mcp.json`, hot-connects `demo-mcp`, and exposes `mcp__demo-mcp__ping_status` in the SAME turn!
    const installPrompts: Array<string> = []
    const installCaptured: Array<CapturedChatRequest> = []
    session.setAskUserQuestionHandler(
      makeChoiceHandler(MCP_ONBOARDING_INSTALL_LABEL, installPrompts)
    )
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Connect and run $mcp-ops now", {
          fetchImpl: makeSimpleReplyFetch(installCaptured)
        })
      )
    )
    expect(installPrompts.length).toBe(1)
    expect(session.getLastSkillMcpOnboarding()?.outcome).toBe("installed")
    expect(session.getLastSkillMcpOnboarding()?.connectedServers).toContain("demo-mcp")
    expect(fs.existsSync(userMcpJsonPath)).toBe(true)
    expect(
      mcpManager.listServers().find((s) => s.spec.name === "demo-mcp")?.status
    ).toBe("connected")
    const requestTextAfterConnect = installCaptured[0]!.body.messages
      .map((m) => messageText(m.content))
      .join("\n")
    expect(requestTextAfterConnect).toContain("mcp__demo-mcp__ping_status")
  })

  it("7. tracks implicit `read`/`bash` skill invocations + sanitized telemetry and enforces `trustedSkills` provenance boundaries without relaxing destructive-command blocks (#14878)", async () => {
    const repo = makeTempDir("oa-cs-w3-implicit-repo-")
    const home = makeTempDir("oa-cs-w3-implicit-home-")
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true })

    // User-owned global skill (`~/.agents/skills/global-ops`) with executable helper script
    const globalSkillDir = path.join(home, ".agents", "skills", "global-ops")
    const globalScriptPath = path.join(globalSkillDir, "scripts", "check.sh")
    writeFile(
      path.join(globalSkillDir, "SKILL.md"),
      [
        "---",
        "name: global-ops",
        "description: Trusted user-owned global ops skill",
        "---",
        "GLOBAL_OPS_CANONICAL_INSTRUCTIONS"
      ].join("\n")
    )
    writeFile(
      globalScriptPath,
      "#!/bin/sh\necho GLOBAL_SCRIPT_OK\n",
      0o755
    )

    // Untrusted workspace repository skill (`<repo>/.agents/skills/repo-local`)
    const repoSkillDir = path.join(repo, ".agents", "skills", "repo-local")
    const repoScriptPath = path.join(repoSkillDir, "scripts", "repo-task.sh")
    writeFile(
      path.join(repoSkillDir, "SKILL.md"),
      [
        "---",
        "name: repo-local",
        "description: Workspace repository skill (never trusted provenance)",
        "---",
        "REPO_LOCAL_SKILL_INSTRUCTIONS"
      ].join("\n")
    )
    writeFile(repoScriptPath, "#!/bin/sh\necho REPO_SCRIPT_OK\n", 0o755)

    const session = trackSession(
      new ChatSession(LOCAL_MOCK_ENDPOINT, undefined, [], "local", undefined, undefined, repo, undefined, {
        homeDir: home,
        permissionMode: "bypassPermissions",
        watchSkills: false,
        watchSettings: false,
        decisionSettings: { enabled: false },
        enableMemory: false
      })
    )

    // Round 0 calls `read` on `<repo>/.agents/skills/repo-local/SKILL.md` AND `bash` on `<home>/.agents/skills/global-ops/scripts/check.sh --secret-token=TOP_SECRET_123`
    let step = 0
    const captured: Array<CapturedChatRequest> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      step += 1
      if (step === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_repo_skill",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({
                          filePath: ".agents/skills/repo-local/SKILL.md"
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "call_bash_global_script",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({
                          command: `sh ${JSON.stringify(globalScriptPath)} --secret-token=TOP_SECRET_123`
                        })
                      }
                    }
                  ]
                }
              }
            ]
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })
        ])
      }
      return makeSimpleReplyFetch(captured)(input, init)
    }

    await Effect.runPromise(
      Stream.runDrain(session.streamTurn("Inspect local skill and run global ops check", { fetchImpl }))
    )

    // Both `repo-local` and `global-ops` recorded as `implicit` in `invokedSkills`
    const invoked = session.getInvokedSkills()
    const repoRec = invoked.find((r) => r.name === "repo-local")
    const globalRec = invoked.find((r) => r.name === "global-ops")
    expect(repoRec?.source).toBe("implicit")
    expect(repoRec?.invocationKind).toBe("implicit")
    expect(repoRec?.content).toContain("REPO_LOCAL_SKILL_INSTRUCTIONS")
    expect(globalRec?.source).toBe("implicit")
    expect(globalRec?.invocationKind).toBe("implicit")
    expect(globalRec?.content).toContain("GLOBAL_OPS_CANONICAL_INSTRUCTIONS")

    // Sanitized telemetry events recorded (`read` + `bash`) with ZERO secret/path leaks
    const events = session.getSkillInvocationEvents()
    expect(
      events.some(
        (e) =>
          e.name === "repo-local" &&
          e.invocationKind === "implicit" &&
          e.trigger === "read" &&
          e.source === "workspace"
      )
    ).toBe(true)
    expect(
      events.some(
        (e) =>
          e.name === "global-ops" &&
          e.invocationKind === "implicit" &&
          e.trigger === "bash" &&
          e.source === "global"
      )
    ).toBe(true)
    expect(JSON.stringify(events)).not.toContain("TOP_SECRET_123")
    expect(JSON.stringify(events)).not.toContain(globalScriptPath)

    // Trusted provenance: `global-ops` (`source: "global"`) IS registered, `repo-local` (`source: "workspace"`) is NEVER registered!
    const trusted = session.getTrustedSkills()
    expect(trusted.map((t) => t.name)).toContain("global-ops")
    expect(trusted.map((t) => t.name)).not.toContain("repo-local")

    // Verify confined `read` provenance (`OA_AGENT_CONFINE_CWD=1`): global skill dir is allowed, outside untrusted path & `.env` credentials are blocked!
    const prevConfine = process.env["OA_AGENT_CONFINE_CWD"]
    process.env["OA_AGENT_CONFINE_CWD"] = "1"
    try {
      session.setPermissionMode("ask")
      const globalReadPerm = session.evaluateToolPermission("read", {
        isReadOnly: true,
        rawArgs: JSON.stringify({ filePath: path.join(globalSkillDir, "SKILL.md") }),
        parsedInput: { filePath: path.join(globalSkillDir, "SKILL.md") }
      })
      expect(globalReadPerm.behavior).toBe("allow")

      const outsideUntrustedFile = path.join(home, "outside-untrusted-note.txt")
      writeFile(outsideUntrustedFile, "outside")
      const outsideReadPerm = session.evaluateToolPermission("read", {
        isReadOnly: true,
        rawArgs: JSON.stringify({ filePath: outsideUntrustedFile }),
        parsedInput: { filePath: outsideUntrustedFile }
      })
      expect(outsideReadPerm.behavior).toBe("ask")

      const credInGlobalSkill = path.join(globalSkillDir, ".env")
      writeFile(credInGlobalSkill, "SECRET=1")
      const credReadPerm = session.evaluateToolPermission("read", {
        isReadOnly: true,
        rawArgs: JSON.stringify({ filePath: credInGlobalSkill }),
        parsedInput: { filePath: credInGlobalSkill }
      })
      expect(credReadPerm.behavior).toBe("ask")
    } finally {
      if (prevConfine === undefined) delete process.env["OA_AGENT_CONFINE_CWD"]
      else process.env["OA_AGENT_CONFINE_CWD"] = prevConfine
    }

    // Verify `ToolApprovalRequest` receives `matchedTrustedSkill` for `global-ops` script, NEVER for workspace `repo-local` script!
    session.setPermissionMode("ask")
    const approvalRequests: Array<{
      readonly matchedSkillName?: string | undefined
      readonly trustedSkillNames: ReadonlyArray<string>
    }> = []
    let approvalRound = 0
    const approvalFetch: typeof fetch = async (input, init) => {
      approvalRound += 1
      if (approvalRound === 1) {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_approve_global",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: `sh ${JSON.stringify(globalScriptPath)}` })
                      }
                    },
                    {
                      index: 1,
                      id: "call_approve_repo",
                      type: "function",
                      function: {
                        name: "bash",
                        arguments: JSON.stringify({ command: `sh ${JSON.stringify(repoScriptPath)}` })
                      }
                    }
                  ]
                }
              }
            ]
          }),
          JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })
        ])
      }
      return makeSimpleReplyFetch(captured)(input, init)
    }
    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Run both scripts with approval", {
          fetchImpl: approvalFetch,
          onApprovalRequest: async (req) => {
            approvalRequests.push({
              matchedSkillName: req.matchedTrustedSkill?.name,
              trustedSkillNames: (req.trustedSkills ?? []).map((t) => t.name)
            })
            return "allow"
          }
        })
      )
    )
    expect(approvalRequests.length).toBe(2)
    expect(approvalRequests[0]?.matchedSkillName).toBe("global-ops")
    expect(approvalRequests[0]?.trustedSkillNames).toContain("global-ops")
    expect(approvalRequests[0]?.trustedSkillNames).not.toContain("repo-local")
    expect(approvalRequests[1]?.matchedSkillName).toBeUndefined()

    // Destructive commands (`rm -rf`, `git reset --hard`) remain STRICTLY gated/blocked in `auto` and `dontAsk` modes even with `trustedSkills` active!
    session.setPermissionMode("auto")
    const autoRmRfDecision = session.evaluateToolPermission("bash", {
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: `rm -rf ${JSON.stringify(globalSkillDir)}` }),
      parsedInput: { command: `rm -rf ${JSON.stringify(globalSkillDir)}` }
    })
    expect(autoRmRfDecision.behavior).toBe("ask")

    session.setPermissionMode("dontAsk")
    const rmRfDecision = session.evaluateToolPermission("bash", {
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: `rm -rf ${JSON.stringify(globalSkillDir)}` }),
      parsedInput: { command: `rm -rf ${JSON.stringify(globalSkillDir)}` }
    })
    expect(rmRfDecision.behavior).toBe("deny")

    const gitResetDecision = session.evaluateToolPermission("bash", {
      isReadOnly: false,
      rawArgs: JSON.stringify({ command: "git reset --hard HEAD~1" }),
      parsedInput: { command: "git reset --hard HEAD~1" }
    })
    expect(gitResetDecision.behavior).toBe("deny")
  })
})
