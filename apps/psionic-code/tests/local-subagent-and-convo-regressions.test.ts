import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { delegatesCapabilities } from "#capabilities/delegates"
import { discoverSkills } from "@openagentsinc/agent/skills/discovery.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  isLocalSubagentEndpoint,
  resolveSubagentEndpoint
} from "../src/chat/subagent.ts"
import type { AvailableModelOption, ChatEndpoint } from "../src/chat/provider.ts"
import { makeChatSessionDriver } from "../src/server/sessionDriver.ts"
import { renderAgentTool } from "../src/tui/renderers/agentAndTaskRenderers.ts"
import { resolveThemePreset } from "../src/tui/theme.ts"

const GLIMMER_ENDPOINT: ChatEndpoint = {
  provider: "psionic-glimmer",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8096/v1",
  model: "local/muse-glimmer-1.5"
}

const PQ4A_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const LOCAL_CATALOG: ReadonlyArray<AvailableModelOption> = [
  {
    id: "local/muse-glimmer-1.5",
    label: "Muse Glimmer 1.5",
    provider: "psionic-glimmer",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8096/v1",
    status: "live",
    aliases: ["muse-glimmer-1.5", "muse-glimmer", "glimmer"]
  },
  {
    id: "local/pq4a",
    label: "PQ4A",
    provider: "psionic-pq4a",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8093/v1",
    status: "live",
    aliases: ["pq4a"]
  },
  {
    id: "local/mistral-5-nano",
    label: "Mistral 5 Nano",
    provider: "psionic-nemochonk",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:8095/v1",
    status: "local-installed",
    aliases: ["mistral-5-nano", "nemochonk"]
  }
]

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Local subagent model guard & ses_a181c964649b conversation regressions", () => {
  it("disallows a local model from delegating subagents to any different local model", () => {
    expect(isLocalSubagentEndpoint(GLIMMER_ENDPOINT)).toBe(true)
    expect(isLocalSubagentEndpoint(PQ4A_ENDPOINT)).toBe(true)

    // Different live local model -> blocked
    const pq4aFromGlimmer = resolveSubagentEndpoint("local/pq4a", GLIMMER_ENDPOINT, LOCAL_CATALOG, {
      mode: "auto"
    })
    expect(pq4aFromGlimmer.ok).toBe(false)
    if (!pq4aFromGlimmer.ok) {
      expect(pq4aFromGlimmer.error).toContain("cannot delegate subagents to a different local model")
      expect(pq4aFromGlimmer.error).toContain("only one local model is kept in memory")
    }

    // Different local alias -> blocked
    const mistralFromGlimmer = resolveSubagentEndpoint("mistral-5-nano", GLIMMER_ENDPOINT, LOCAL_CATALOG, {
      mode: "auto"
    })
    expect(mistralFromGlimmer.ok).toBe(false)

    // Arbitrary unrecognized model ID on a local parent -> blocked (never mutates parentEndpoint.model)
    const unknownFromGlimmer = resolveSubagentEndpoint("local/some-other-model", GLIMMER_ENDPOINT, LOCAL_CATALOG, {
      mode: "auto"
    })
    expect(unknownFromGlimmer.ok).toBe(false)

    // Same local model (exact, alias, inherit, or omitted) -> allowed and resolves to parentEndpoint
    expect(resolveSubagentEndpoint(undefined, GLIMMER_ENDPOINT, LOCAL_CATALOG, { mode: "auto" })).toEqual({
      ok: true,
      endpoint: GLIMMER_ENDPOINT
    })
    expect(resolveSubagentEndpoint("inherit", GLIMMER_ENDPOINT, LOCAL_CATALOG, { mode: "auto" })).toEqual({
      ok: true,
      endpoint: GLIMMER_ENDPOINT
    })
    expect(resolveSubagentEndpoint("muse-glimmer", GLIMMER_ENDPOINT, LOCAL_CATALOG, { mode: "auto" })).toEqual({
      ok: true,
      endpoint: GLIMMER_ENDPOINT
    })
  })

  it("never advertises hardcoded local/pq4a in Muse Glimmer delegation policy, blocks cross-local agent calls, and inherits active local model", async () => {
    const cwd = makeTempDir("psionic-local-guard-cwd-")
    const homeDir = makeTempDir("psionic-local-guard-home-")

    const session = new ChatSession(
      GLIMMER_ENDPOINT,
      undefined,
      LOCAL_CATALOG,
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true, permissionMode: "bypassPermissions" }
    )

    try {
      const prompt = session.getResolvedSystemPrompt()
      if (delegatesCapabilities.delegatesEnabled) {
        expect(prompt).toContain("<delegation_policy")
        expect(prompt).toContain("Use the active local model for all subagents by default")
        expect(prompt).toContain("psionic-local (local/muse-glimmer-1.5)")
        expect(prompt).not.toContain("Use local PQ4A for all subagents by default")
        expect(prompt).not.toContain("psionic-local(local/pq4a)")
      }

      // `/agents model local/pq4a` must be rejected while on local/muse-glimmer-1.5
      const slashRes = session.handleInput("/agents model local/pq4a")
      expect(slashRes.kind).toBe("output")
      if (slashRes.kind === "output") {
        expect(slashRes.text).toContain("cannot delegate subagents to a different local model")
      }
      expect(session.getSubagentModel()).toBeUndefined()

      // Explicit cross-local `agent({ model: "local/pq4a" })` must fail immediately
      const agentTool = session.getTools().find((t) => t.name === "agent")!
      const crossRes = await Effect.runPromise(
        agentTool.executeRaw(
          JSON.stringify({
            description: "Attempt cross-local delegation",
            prompt: "Inspect repo",
            subagent_type: "explore",
            model: "local/pq4a"
          }),
          { cwd, sessionId: "s-glimmer", agentId: "leader" } as never
        )
      )
      expect(crossRes.ok).toBe(false)
      expect(crossRes.content).toContain("cannot delegate subagents to a different local model")

      // Switching from PQ4A to Muse Glimmer clears stale local subagentModel and refreshes prompt
      session.setEndpoint(PQ4A_ENDPOINT)
      session.setSubagentModel("local/pq4a")
      expect(session.getSubagentModel()).toBe("local/pq4a")
      session.setEndpoint(GLIMMER_ENDPOINT)
      expect(session.getSubagentModel()).toBeUndefined()
      if (delegatesCapabilities.delegatesEnabled) {
        expect(session.getResolvedSystemPrompt()).toContain("psionic-local (local/muse-glimmer-1.5)")
      }
    } finally {
      session.disposeLsp()
    }
  })

  it("renders real tool counts, tokens, duration, model & live progress on inline Agent cards without prebuilt agentTree", () => {
    const theme = resolveThemePreset("dark").tokens
    const ctx = {
      theme,
      verbose: false,
      cwd: "/Users/christopherdavid/work/openagents",
      terminalWidth: 120
    }

    const completedPlan = renderAgentTool(
      {
        id: "call_gl_0",
        name: "agent",
        summary: "explore: Inspect repo top level",
        rawArgs: JSON.stringify({
          description: "Inspect repo top level",
          subagent_type: "explore",
          prompt: "Inspect the repo root"
        }),
        state: "success",
        outcome: "ok",
        preview: "8 tools · 13,229 tok",
        durationMs: 189_119,
        fullOutput:
          '<subagent_result id="subagent-1" type="explore" description="Inspect repo top level" harness="psionic-local" model="local/muse-glimmer-1.5" reasoning_effort="xhigh" permission_mode="bypassPermissions" tools="8" tokens="13229" duration_ms="189119">\nSummary body here.\n</subagent_result>'
      },
      ctx
    )

    expect(completedPlan.badge?.label).toBe("explore · local/muse-glimmer-1.5")
    expect(completedPlan.lines[0]?.text).toContain("8 tool uses")
    expect(completedPlan.lines[0]?.text).toContain("13.2k tokens")
    expect(completedPlan.lines[0]?.text).not.toContain("0 tool uses")

    const runningPlan = renderAgentTool(
      {
        id: "call_gl_1",
        name: "agent",
        summary: "explore: Inspect psionic-code app",
        rawArgs: JSON.stringify({
          description: "Inspect psionic-code app",
          subagent_type: "explore",
          prompt: "Inspect apps/psionic-code"
        }),
        state: "running",
        progressDetail: "5 tools · running read…"
      },
      ctx
    )
    expect(runningPlan.lines[0]?.text).toContain("5 tool uses")
    expect(runningPlan.lines[0]?.text).toContain("running read…")

    const previewOnlyPlan = renderAgentTool(
      {
        id: "call_gl_2",
        name: "agent",
        summary: "explore: Inspect packages layout",
        state: "success",
        outcome: "ok",
        preview: "20 tools · 75,392 tok",
        durationMs: 152_746
      },
      ctx
    )
    expect(previewOnlyPlan.lines[0]?.text).toContain("20 tool uses")
    expect(previewOnlyPlan.lines[0]?.text).toContain("75.4k tokens")
  })

  it("honors headless: false on CreateSessionRequest so interactive TUI sessions do not claim headless CLI mode", async () => {
    const cwd = makeTempDir("psionic-tui-headless-cwd-")
    const homeDir = makeTempDir("psionic-tui-headless-home-")
    const driver = makeChatSessionDriver({
      homeDir,
      enforceWorkspaceTrust: false,
      defaultEndpoint: GLIMMER_ENDPOINT,
      defaultSessionOptions: { bare: true }
    })

    const tuiSession = await Effect.runPromise(
      driver.createSession({
        sessionID: "ses_tui_interactive",
        cwd,
        respawnCount: 0,
        engineContext: undefined as never,
        request: {
          cwd,
          model: GLIMMER_ENDPOINT.model,
          provider: GLIMMER_ENDPOINT.provider,
          baseUrl: GLIMMER_ENDPOINT.baseUrl,
          headless: false
        }
      })
    )
    const rawTui = tuiSession.raw as ChatSession
    expect(rawTui.getResolvedSystemPrompt()).not.toContain("headless CLI mode")
    expect(rawTui.getResolvedSystemPrompt()).toContain("terminal coding assistant")
    rawTui.disposeLsp()

    const headlessSession = await Effect.runPromise(
      driver.createSession({
        sessionID: "ses_headless_default",
        cwd,
        respawnCount: 0,
        engineContext: undefined as never,
        request: {
          cwd,
          model: GLIMMER_ENDPOINT.model,
          provider: GLIMMER_ENDPOINT.provider,
          baseUrl: GLIMMER_ENDPOINT.baseUrl
        }
      })
    )
    const rawHeadless = headlessSession.raw as ChatSession
    expect(rawHeadless.getResolvedSystemPrompt()).toContain("headless CLI mode")
    rawHeadless.disposeLsp()
  })

  it("emits usage.contextTokens on Done so daemon-backed clients keep footer ctx % accurate", async () => {
    const cwd = makeTempDir("psionic-ctx-cwd-")
    const homeDir = makeTempDir("psionic-ctx-home-")
    const mockFetch: typeof fetch = async () =>
      new Response(
        [
          `data: ${JSON.stringify({
            choices: [{ delta: { content: "Hi there!" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 17200, completion_tokens: 42 }
          })}`,
          "",
          "data: [DONE]",
          ""
        ].join("\n"),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )

    const session = new ChatSession(
      GLIMMER_ENDPOINT,
      undefined,
      LOCAL_CATALOG,
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, bare: true }
    )
    try {
      const events = await Effect.runPromise(
        session.streamTurn("hello", { fetchImpl: mockFetch }).pipe(Stream.runCollect)
      )
      const done = [...events].find((e) => e._tag === "Done")
      expect(done?._tag).toBe("Done")
      if (done?._tag === "Done") {
        expect(done.usage?.contextTokens).toBeGreaterThanOrEqual(17200)
      }
    } finally {
      session.disposeLsp()
    }
  })

  it("skips deleted skills inside .trash directories during skill discovery", () => {
    const homeDir = makeTempDir("psionic-trash-home-")
    const cwd = makeTempDir("psionic-trash-cwd-")
    const skillsRoot = path.join(homeDir, ".claude", "skills")
    fs.mkdirSync(path.join(skillsRoot, "good-skill"), { recursive: true })
    fs.writeFileSync(
      path.join(skillsRoot, "good-skill", "SKILL.md"),
      "---\nname: good-skill\ndescription: Active skill\n---\nInstructions.\n",
      "utf8"
    )
    fs.mkdirSync(path.join(skillsRoot, ".trash", "179700-deleted", "trashed-skill"), {
      recursive: true
    })
    fs.writeFileSync(
      path.join(skillsRoot, ".trash", "179700-deleted", "trashed-skill", "SKILL.md"),
      "---\nname: trashed-skill\ndescription: Deleted skill\n---\nShould never load.\n",
      "utf8"
    )

    const skills = discoverSkills(cwd, { homeDir })
    const names = skills.map((s) => s.name)
    expect(names).toContain("good-skill")
    expect(names).not.toContain("trashed-skill")
  })
})
