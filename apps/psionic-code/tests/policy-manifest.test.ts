import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import { afterEach, describe, expect, it } from "vitest"
import { buildAtifDocument } from "../src/chat/atif.ts"
import { DecisionAuditStore } from "../src/chat/decisionGate.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { parseCliArgs } from "../src/cli.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import {
  POLICY_MANIFEST_SCHEMA_VERSION,
  buildDefaultPolicyManifest,
  getComponentPin,
  loadPolicyManifestFile
} from "../src/systemone/manifest.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("SO-03 Digested PolicyManifest & ComponentTraceSpan in ATIF-v2.0", () => {
  it("computes deterministic SHA-256 implDigest and manifestDigest that change when thresholds change", () => {
    const m1 = buildDefaultPolicyManifest()
    const m2 = buildDefaultPolicyManifest()
    expect(m1.schemaVersion).toBe(POLICY_MANIFEST_SCHEMA_VERSION)
    expect(m1.manifestDigest).toHaveLength(64)
    expect(m1.manifestDigest).toBe(m2.manifestDigest)
    expect(m1.components.length).toBeGreaterThanOrEqual(10)

    const m3 = buildDefaultPolicyManifest({
      name: "tuned-v2",
      components: [{ kind: "turn_briefing", threshold: 0.72 }]
    })
    expect(m3.manifestDigest).not.toBe(m1.manifestDigest)
    expect(getComponentPin(m3, "turn_briefing")?.implDigest).not.toBe(
      getComponentPin(m1, "turn_briefing")?.implDigest
    )
    expect(getComponentPin(m3, "tool_safety")?.implDigest).toBe(
      getComponentPin(m1, "tool_safety")?.implDigest
    )
  })

  it("loads PolicyManifest override files and rejects malformed files fail-closed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-policy-"))
    tempDirs.push(dir)
    const overridePath = path.join(dir, "policy.json")
    fs.writeFileSync(
      overridePath,
      JSON.stringify({
        name: "custom-override",
        components: [{ kind: "tool_safety", threshold: 0.62, enabled: true }]
      }),
      "utf8"
    )
    const loaded = loadPolicyManifestFile(overridePath)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.manifest.name).toBe("custom-override")
      expect(getComponentPin(loaded.manifest, "tool_safety")?.threshold).toBe(0.62)
    }

    const badPath = path.join(dir, "bad.json")
    fs.writeFileSync(badPath, "{not json", "utf8")
    const bad = loadPolicyManifestFile(badPath)
    expect(bad.ok).toBe(false)
  })

  it("records ComponentTraceSpans in ATIF-v2.0 export and renders /decision trace and manifest", () => {
    const manifest = buildDefaultPolicyManifest({ name: "trace-test" })
    const store = new DecisionAuditStore(128, manifest)
    store.setTurnNumber(2)
    store.record({
      id: "dec_1234abcd",
      kind: "turn_briefing",
      model: "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16",
      layout: "state_sees_no_questions",
      latencyMs: 38,
      fallback: false,
      verdict: "files=2,skills=1,probes=1",
      probabilities: { "src/a.ts": 0.91 },
      timestamp: new Date().toISOString()
    })

    const spans = store.getSpans()
    expect(spans).toHaveLength(1)
    expect(spans[0]?.manifestDigest).toBe(manifest.manifestDigest)
    expect(spans[0]?.implDigest).toBe(getComponentPin(manifest, "turn_briefing")?.implDigest)
    expect(spans[0]?.turnNumber).toBe(2)

    const atif = buildAtifDocument({
      sessionId: "sess_trace_test",
      cwd: process.cwd(),
      model: "local/pq4a",
      provider: "psionic-pq4a",
      executionMode: "local",
      history: [
        { role: "user", content: "Inspect src/a.ts" },
        { role: "assistant", content: "Done." }
      ],
      decisionReceipts: store.getReceipts(),
      policyManifest: manifest,
      componentSpans: spans
    })
    const sysOneExt = atif.trajectory.extensions?.["com.openagents.systemone"]
    expect(sysOneExt?.["policy_manifest_digest"]).toBe(manifest.manifestDigest)
    expect(Array.isArray(sysOneExt?.["component_spans"])).toBe(true)
    const validated = parseAndValidateAtif(atif.canonical_jsonl)
    expect(validated.ok).toBe(true)

    const ep: ChatEndpoint = {
      provider: "openagents",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4"
    }
    const session = new ChatSession(ep, undefined, [], "local", undefined, [], process.cwd(), undefined, {
      enableSubagents: false,
      policyManifest: manifest
    })
    const traceOut = session.handleInput("/decision trace")
    expect(traceOut.kind).toBe("output")
    if (traceOut.kind === "output") {
      expect(traceOut.text).toContain(manifest.manifestDigest.slice(0, 12))
    }
    const manifestOut = session.handleInput("/decision manifest")
    expect(manifestOut.kind).toBe("output")
    if (manifestOut.kind === "output") {
      expect(manifestOut.text).toContain("so.turn_briefing.v1")
      expect(manifestOut.text).toContain(manifest.manifestDigest)
    }
  })

  it("parses --policy in CLI and emits policyManifestDigest in headless --json mode", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-headless-policy-"))
    tempDirs.push(dir)
    const policyPath = path.join(dir, "custom-policy.json")
    fs.writeFileSync(
      policyPath,
      JSON.stringify({ name: "headless-policy-test", components: [{ kind: "turn_briefing", threshold: 0.65 }] }),
      "utf8"
    )
    const parsed = parseCliArgs(["-p", "hello", "--policy", policyPath, "--json"])
    expect(parsed.mode).toBe("print")
    expect(parsed.policyPath).toBe(policyPath)

    const lines: Array<string> = []
    const mockFetch: typeof fetch = async () => {
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] })}`,
        "data: [DONE]",
        ""
      ].join("\n\n")
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    }
    const code = await runHeadlessPrompt({
      prompt: "hello",
      mode: "local",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "local/pq4a",
      policyPath,
      cwd: dir,
      json: true,
      writeStdout: (c) => lines.push(c),
      writeStderr: () => {},
      fetchImpl: mockFetch
    })
    expect(code).toBe(0)
    const events = lines
      .join("")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
    const sessionHeader = events.find((e) => e.type === "session")
    expect(typeof sessionHeader?.policyManifestDigest).toBe("string")
    expect((sessionHeader?.policyManifestDigest as string).length).toBe(64)
  })
})
