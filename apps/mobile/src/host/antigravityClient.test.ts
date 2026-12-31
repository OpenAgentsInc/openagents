import { describe, expect, it, vi } from "vitest";
import {
  answerAntigravityQuestion,
  buildCandidateBaseUrls,
  buildUnifiedDiffFromOldNew,
  cancelAntigravityTurn,
  compactAntigravitySession,
  compareAntigravitySemver,
  createAntigravitySession,
  createInitialAntigravityThreadState,
  detectAntigravitySoftQuota,
  discoverAntigravityEndpoint,
  extractAntigravityChildSessionId,
  fetchAntigravityQuota,
  fetchAntigravitySessionEvents,
  formatAntigravityToolTitle,
  isAntigravityVersionSupported,
  listAntigravitySessions,
  normalizeQuotaBuckets,
  parseCompoundDurationMs,
  reduceAntigravityEvents,
  rollbackAntigravitySession,
  sanitizeAntigravityToolOutput,
  sanitizeGoogleUpgradeUri,
  sendAntigravityPrompt,
  settleAntigravityApproval,
  startAntigravityOAuthLogin,
  submitAntigravityOAuthCode,
  toToolWorkSteps,
  truncateCommandHeadSafe,
  updateAntigravitySessionConfig,
  type AntigravityEndpoint,
  type AntigravityRawEvent,
} from "./antigravityClient.ts";
import type { PairedHostRecord } from "./hostClient.ts";

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SAMPLE_HOST: PairedHostRecord = {
  serverId: "srv_mac_1",
  hostName: "Chris-MacBook-Pro",
  version: "0.7.0",
  activeUrl: "http://100.64.0.12:49375",
  activeKind: "tailscale",
  sessionToken: "pss1.test-token",
  deviceId: "dev_iphone",
  expiresAt: "2027-12-30T00:00:00Z",
  candidateUrls: [
    { kind: "tailscale", url: "http://100.64.0.12:49375" },
    { kind: "lan", url: "http://192.168.1.42:49375" },
    { kind: "loopback", url: "http://127.0.0.1:49375" },
  ],
};

describe("antigravityClient — pure protocol helpers", () => {
  it("validates semver and minimum ACP version (>= 1.5.10)", () => {
    expect(compareAntigravitySemver("1.5.22", "1.5.10")).toBeGreaterThan(0);
    expect(compareAntigravitySemver("1.5.9", "1.5.10")).toBeLessThan(0);
    expect(isAntigravityVersionSupported("1.5.10")).toBe(true);
    expect(isAntigravityVersionSupported("1.5.22-5241614164164608")).toBe(true);
    expect(isAntigravityVersionSupported("2.0.0")).toBe(true);
    expect(isAntigravityVersionSupported("1.5.9")).toBe(false);
    expect(isAntigravityVersionSupported(null)).toBe(false);
  });

  it("restricts upgradeUri strictly to https Google domains", () => {
    expect(sanitizeGoogleUpgradeUri("https://antigravity.google/plans")).toBe(
      "https://antigravity.google/plans",
    );
    expect(sanitizeGoogleUpgradeUri("https://one.google.com/ai-plans")).toBe(
      "https://one.google.com/ai-plans",
    );
    expect(sanitizeGoogleUpgradeUri("http://antigravity.google/plans")).toBeNull();
    expect(sanitizeGoogleUpgradeUri("https://evil.example.com/google.com")).toBeNull();
  });

  it("truncates command heads UTF-8-safely and sanitizes agy tool headers", () => {
    const truncated = truncateCommandHeadSafe("pnpm --dir apps/web test --filter 🚀🔥🧪 long-command", 28);
    expect(truncated.startsWith("pnpm --dir apps/web")).toBe(true);
    expect(truncated.endsWith("…")).toBe(true);

    const rawOutput =
      "Created At: 2026-12-30T10:00:00Z\nCompleted At: 2026-12-30T10:00:01Z\nCommand exited with code 0.\n\nCommand output:\nhello world\n";
    expect(sanitizeAntigravityToolOutput(rawOutput)).toBe("hello world");
    expect(formatAntigravityToolTitle("run mcp_github_create_issue")).toBe(
      "github · create issue",
    );
  });

  it("detects forwarded child-conversation tool IDs and soft quota notices on end_turn", () => {
    const parent = "11111111-1111-1111-1111-111111111111";
    const child = "22222222-2222-2222-2222-222222222222";
    expect(extractAntigravityChildSessionId(`${child}:call_42`, parent)).toBe(child);
    expect(extractAntigravityChildSessionId(`${parent}:call_42`, parent)).toBeNull();
    expect(extractAntigravityChildSessionId("call_42", parent)).toBeNull();

    expect(parseCompoundDurationMs("2h 14m")).toBe(2 * 3_600_000 + 14 * 60_000);
    const now = 1_700_000_000_000;
    const notice = detectAntigravitySoftQuota(
      "⚠️ You have exhausted your quota on this model. It resets in 2h 14m.",
      now,
    );
    expect(notice).not.toBeNull();
    expect(notice?.resetsInLabel).toBe("2h 14m");
    expect(notice?.resetsAtMs).toBe(now + 2 * 3_600_000 + 14 * 60_000);
    expect(detectAntigravitySoftQuota("Normal response text")).toBeNull();
  });

  it("normalizes raw `agy usage --json` quota buckets and synthesizes unified diffs", () => {
    const buckets = normalizeQuotaBuckets({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini models",
              buckets: [
                {
                  id: "gemini-5h",
                  window: "5h",
                  remaining_fraction: 0.35,
                  reset_time: "2026-12-30T23:00:00Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-weekly",
                  window: "weekly",
                  remaining_fraction: 0.8,
                  reset_time: "2027-01-04T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });
    expect(buckets).toHaveLength(2);
    expect(buckets[0]).toMatchObject({
      modelGroup: "Gemini",
      window: "5h",
      usedPercent: 65,
    });
    expect(buckets[1]).toMatchObject({
      modelGroup: "Claude and GPT",
      window: "weekly",
      usedPercent: 20,
    });

    const diff = buildUnifiedDiffFromOldNew(
      "/work/app/src/index.ts",
      "const a = 1;\nconst b = 2;\n",
      "const a = 1;\nconst b = 3;\nconst c = 4;\n",
    );
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.patchText).toContain("-const b = 2;");
    expect(diff.patchText).toContain("+const b = 3;");
  });
});

describe("antigravityClient — discovery & fallback across loopback, LAN, Tailscale & direct", () => {
  it("orders direct bridge first, then activeUrl, then loopback -> LAN -> Tailscale", () => {
    const candidates = buildCandidateBaseUrls({
      host: SAMPLE_HOST,
      directBridgeUrl: "192.168.1.99:5387/",
    });
    expect(candidates.map((c) => c.url)).toEqual([
      "http://192.168.1.99:5387",
      "http://100.64.0.12:49375",
      "http://127.0.0.1:49375",
      "http://192.168.1.42:49375",
    ]);
    expect(candidates[0]?.isDirect).toBe(true);
    expect(candidates[2]?.routeKind).toBe("loopback");
  });

  it("connects to paired ACP bridge `/api/antigravity/status` when available", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      expect(url).toBe("http://100.64.0.12:49375/api/antigravity/status");
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        "Bearer pss1.test-token",
      );
      return makeJsonResponse({
        available: true,
        installed: true,
        version: "1.5.22",
        authMode: "oauth_personal",
        authStatus: "authenticated",
        accountEmail: "dev@openagents.com",
        tier: {
          id: "ultra",
          name: "Google AI Ultra",
          upgradeUri: "https://antigravity.google/plans",
        },
        availableModels: [
          { id: "gemini-4-neon", name: "Gemini 4 Neon", isDefault: true, supportedEfforts: ["low", "medium", "high", "xhigh"] },
        ],
        availableModes: ["default", "accept-edits", "auto", "plan"],
        quotaBuckets: [
          { id: "g-5h", modelGroup: "Gemini", label: "Gemini · 5h", window: "5h", remainingFraction: 0.6 },
        ],
      });
    });

    const result = await discoverAntigravityEndpoint(
      { host: SAMPLE_HOST },
      { fetchImpl: fetchMock },
    );

    expect(result.ok).toBe(true);
    expect(result.endpoint?.transport).toBe("paired-acp-bridge");
    expect(result.endpoint?.routeKind).toBe("tailscale");
    expect(result.status?.version).toBe("1.5.22");
    expect(result.status?.tier?.name).toBe("Google AI Ultra");
    expect(result.status?.quotaBuckets[0]?.usedPercent).toBe(40);
  });

  it("automatically falls back to Psionic Code `/api/catalog/session?harness=antigravity` on 404", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/antigravity/status")) {
        return makeJsonResponse({ error: "not found" }, 404);
      }
      if (url.includes("/api/catalog/session?harness=antigravity")) {
        return makeJsonResponse({
          sessions: [
            {
              catalogId: "cat_antigravity_abc",
              title: "Existing Brain Session",
              cwd: "/Users/dev/work/openagents",
              updatedAt: "2026-12-30T20:00:00Z",
            },
          ],
        });
      }
      return makeJsonResponse({}, 500);
    });

    const result = await discoverAntigravityEndpoint(
      { host: SAMPLE_HOST },
      { fetchImpl: fetchMock },
    );

    expect(result.ok).toBe(true);
    expect(result.endpoint?.transport).toBe("paired-catalog-fallback");
    expect(result.status?.activeSessionCount).toBe(1);
  });

  it("supports direct bridge URL with custom CSRF header", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      expect(String(input)).toBe("http://127.0.0.1:5387/api/antigravity/status");
      expect((init?.headers as Record<string, string>)?.["x-codeium-csrf-token"]).toBe(
        "csrf_123",
      );
      return makeJsonResponse({ available: true, version: "1.5.24", authStatus: "authenticated" });
    });

    const result = await discoverAntigravityEndpoint(
      { directBridgeUrl: "127.0.0.1:5387", directCsrfToken: "csrf_123" },
      { fetchImpl: fetchMock },
    );

    expect(result.ok).toBe(true);
    expect(result.endpoint?.transport).toBe("direct-bridge");
    expect(result.endpoint?.routeKind).toBe("loopback");
  });
});

describe("antigravityClient — conversations, prompting, stop, config, approvals & questions", () => {
  const endpoint: AntigravityEndpoint = {
    baseUrl: "http://100.64.0.12:49375",
    routeKind: "tailscale",
    transport: "paired-acp-bridge",
    authToken: "pss1.test-token",
    hostName: "Chris-MacBook-Pro",
    rttMs: 8,
  };

  it("lists and creates Antigravity sessions sorted by updatedAt desc", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      if (init?.method === "GET" && url.includes("/api/antigravity/sessions")) {
        return makeJsonResponse({
          sessions: [
            {
              sessionId: "s_old",
              title: "Older Task",
              cwd: "/work/a",
              status: "idle",
              model: "gemini-4-neon",
              mode: "auto",
              updatedAt: "2026-12-30T10:00:00Z",
            },
            {
              sessionId: "s_new",
              title: "Active Refactor",
              cwd: "/work/b",
              status: "waiting_approval",
              model: "gemini-4-carbon",
              mode: "accept-edits",
              pendingApprovalCount: 1,
              updatedAt: "2026-12-30T12:00:00Z",
            },
          ],
        });
      }
      if (init?.method === "POST" && url.endsWith("/api/antigravity/sessions")) {
        const body = JSON.parse(String(init.body));
        expect(body).toMatchObject({
          cwd: "/work/openagents",
          model: "gemini-4-neon",
          effort: "high",
          mode: "plan",
          prompt: "Audit routes",
        });
        return makeJsonResponse({
          session: {
            sessionId: "s_created",
            title: "Audit routes",
            cwd: "/work/openagents",
            status: "running",
            model: "gemini-4-neon",
            mode: "plan",
            updatedAt: "2026-12-30T13:00:00Z",
          },
        });
      }
      return makeJsonResponse({}, 404);
    });

    const sessions = await listAntigravitySessions(endpoint, { limit: 20 }, { fetchImpl: fetchMock });
    expect(sessions.map((s) => s.sessionId)).toEqual(["s_new", "s_old"]);
    expect(sessions[0]?.pendingApprovalCount).toBe(1);

    const created = await createAntigravitySession(
      endpoint,
      {
        cwd: "/work/openagents",
        model: "gemini-4-neon",
        effort: "high",
        mode: "plan",
        prompt: "Audit routes",
      },
      { fetchImpl: fetchMock },
    );
    expect(created.ok).toBe(true);
    expect(created.session?.sessionId).toBe("s_created");
  });

  it("sends prompts with mid-turn steer, cancels turns, switches model/effort/mode, and settles approvals & questions", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.endsWith("/prompt")) return makeJsonResponse({ sessionId: "s1", steered: true });
      if (url.endsWith("/config")) return makeJsonResponse({ model: "gemini-4-carbon", effort: "high", mode: "auto" });
      if (url.endsWith("/rollback")) return makeJsonResponse({ sessionId: "s1_replayed" });
      if (url.endsWith("/auth/login")) {
        return makeJsonResponse({
          authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc",
          flowId: "flow_1",
          requiresCodePaste: true,
        });
      }
      if (url.endsWith("/quota")) {
        return makeJsonResponse({
          buckets: [{ id: "g5", modelGroup: "Gemini", label: "Gemini · 5h", window: "5h", remainingFraction: 0.5 }],
        });
      }
      return makeJsonResponse({ ok: true });
    });

    const promptRes = await sendAntigravityPrompt(
      endpoint,
      "s1",
      { text: "Focus on tests first", steer: true },
      { fetchImpl: fetchMock },
    );
    expect(promptRes).toMatchObject({ ok: true, steered: true });

    const stopRes = await cancelAntigravityTurn(endpoint, "s1", { fetchImpl: fetchMock });
    expect(stopRes.ok).toBe(true);

    const cfgRes = await updateAntigravitySessionConfig(
      endpoint,
      "s1",
      { model: "gemini-4-carbon", effort: "high", mode: "auto" },
      { fetchImpl: fetchMock },
    );
    expect(cfgRes).toMatchObject({ ok: true, model: "gemini-4-carbon", effort: "high", mode: "auto" });

    const aprRes = await settleAntigravityApproval(
      endpoint,
      "s1",
      "req_cmd_1",
      { optionId: "allow_once", kind: "allow_once" },
      { fetchImpl: fetchMock },
    );
    expect(aprRes.ok).toBe(true);

    const qRes = await answerAntigravityQuestion(
      endpoint,
      "s1",
      "req_q_1",
      { optionId: "opt_b", text: "Use PostgreSQL" },
      { fetchImpl: fetchMock },
    );
    expect(qRes.ok).toBe(true);

    const compactRes = await compactAntigravitySession(endpoint, "s1", { fetchImpl: fetchMock });
    expect(compactRes.ok).toBe(true);

    const rbRes = await rollbackAntigravitySession(endpoint, "s1", 2, "Updated prompt", { fetchImpl: fetchMock });
    expect(rbRes).toMatchObject({ ok: true, sessionId: "s1_replayed" });

    const loginRes = await startAntigravityOAuthLogin(endpoint, { fetchImpl: fetchMock });
    expect(loginRes.ok).toBe(true);
    expect(loginRes.requiresCodePaste).toBe(true);

    const codeRes = await submitAntigravityOAuthCode(endpoint, "4/0A-test-code", "flow_1", { fetchImpl: fetchMock });
    expect(codeRes.ok).toBe(true);

    const quotaRes = await fetchAntigravityQuota(endpoint, { fetchImpl: fetchMock });
    expect(quotaRes.buckets[0]?.usedPercent).toBe(50);

    // Verify exact endpoints were invoked
    expect(calls.some((c) => c.url.endsWith("/api/antigravity/sessions/s1/prompt") && c.body.steer === true)).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/api/antigravity/sessions/s1/cancel"))).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/api/antigravity/sessions/s1/approval/req_cmd_1"))).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/api/antigravity/sessions/s1/question/req_q_1"))).toBe(true);
  });

  it("handles catalog fallback event fetching & continuation cleanly", async () => {
    const fallbackEndpoint: AntigravityEndpoint = {
      ...endpoint,
      transport: "paired-catalog-fallback",
    };
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/catalog/session/cat_antigravity_1")) {
        return makeJsonResponse({
          catalogId: "cat_antigravity_1",
          title: "Saved Antigravity Chat",
          cwd: "/work/openagents",
          messages: [
            { role: "user", text: "Explain ACP" },
            { role: "assistant", text: "ACP is JSON-RPC 2.0 over stdio." },
          ],
        });
      }
      if (init?.method === "POST" && url.endsWith("/api/catalog/session/cat_antigravity_1/continue")) {
        return makeJsonResponse({ sessionId: "sess_live_42" });
      }
      return makeJsonResponse({}, 404);
    });

    const evs = await fetchAntigravitySessionEvents(
      fallbackEndpoint,
      "cat_antigravity_1",
      0,
      { fetchImpl: fetchMock },
    );
    expect(evs.ok).toBe(true);
    expect(evs.events).toHaveLength(2);

    const cont = await sendAntigravityPrompt(
      fallbackEndpoint,
      "cat_antigravity_1",
      { text: "Continue implementing" },
      { fetchImpl: fetchMock },
    );
    expect(cont).toEqual({ ok: true, sessionId: "sess_live_42" });
  });
});

describe("antigravityClient — live ACP & bridge event reducer", () => {
  it("parses thoughts, markdown, tool calls, unified diffs, update_steps plans, subagents, approvals, dual questions, usage & errors", () => {
    const parentId = "11111111-1111-1111-1111-111111111111";
    const childId = "22222222-2222-2222-2222-222222222222";
    const initial = createInitialAntigravityThreadState({
      sessionId: parentId,
      cwd: "/work/openagents",
      model: "gemini-4-neon",
      mode: "auto",
    });

    const events: AntigravityRawEvent[] = [
      {
        seq: 1,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { text: "Inspecting daemon routes\nChecking antigravityClient.ts" },
          },
        },
      },
      {
        seq: 2,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc_plan",
            title: "Run update_steps",
            kind: "other",
            rawInput: {
              steps: [
                { id: "1", title: "Verify ACP protocol", status: "completed" },
                { id: "2", title: "Build mobile screens", status: "in_progress" },
              ],
            },
          },
        },
      },
      {
        seq: 3,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: `${childId}:tc_sub_1`,
            title: "grep_search",
            status: "in_progress",
          },
        },
      },
      {
        seq: 4,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_edit_1",
            kind: "edit",
            title: "edit_file",
            status: "completed",
            locations: [{ path: "/work/openagents/src/server.ts" }],
            content: [
              {
                type: "diff",
                path: "/work/openagents/src/server.ts",
                oldText: "const port = 3000;\n",
                newText: "const port = 49375;\n",
              },
            ],
          },
        },
      },
      {
        seq: 5,
        method: "session/request_permission",
        params: {
          requestId: "perm_shell_1",
          toolCall: {
            toolCallId: "tc_cmd_1",
            kind: "execute",
            title: "run_command",
            rawInput: { CommandLine: "git push origin HEAD:main" },
          },
          _meta: { agy: { security: { warning: "Pushes commits to remote origin." } } },
          options: [
            { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject_once", name: "Deny", kind: "reject_once" },
          ],
        },
      },
      {
        seq: 6,
        method: "session/request_permission",
        params: {
          requestId: "perm_q_1",
          toolCall: {
            toolCallId: "interaction_choice_1",
            title: "Which deployment target should I build?",
          },
          options: [
            { optionId: "opt_ios", name: "iOS TestFlight", kind: "allow_once" },
            { optionId: "opt_android", name: "Android APK", kind: "allow_once" },
          ],
        },
      },
      {
        seq: 7,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "usage_update",
            used: 48_000,
            size: 512_000,
          },
        },
      },
      {
        seq: 8,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { text: "Updated **server.ts** and ready for approval." },
          },
        },
      },
      {
        seq: 9,
        type: "usage",
        payload: {
          inputTokens: 12_000,
          thoughtTokens: 3_000,
          outputTokens: 1_500,
        },
      },
      {
        seq: 10,
        type: "approval_resolved",
        payload: { requestId: "perm_shell_1", kind: "allow_once" },
      },
      {
        seq: 11,
        type: "turn_complete",
      },
    ];

    const state = reduceAntigravityEvents(initial, events);

    expect(state.lastCursor).toBe(11);
    expect(state.status).toBe("idle");
    expect(state.items.some((i) => i.kind === "thought")).toBe(true);
    expect(state.items.some((i) => i.kind === "plan" && i.steps.length === 2)).toBe(true);
    expect(state.subagents).toHaveLength(1);
    expect(state.subagents[0]?.id).toBe(childId);

    const toolGroup = state.items.find((i) => i.kind === "tool_group");
    expect(toolGroup?.kind).toBe("tool_group");
    if (toolGroup?.kind === "tool_group") {
      expect(toolGroup.tools[0]?.diff?.additions).toBe(1);
      expect(toolGroup.tools[0]?.diff?.deletions).toBe(1);
      const steps = toToolWorkSteps(toolGroup.tools);
      expect(steps[0]?.outputPreview).toContain("+const port = 49375;");
    }

    // Approval was resolved cleanly
    expect(state.pendingApprovals).toHaveLength(0);
    const aprItem = state.items.find((i) => i.kind === "approval");
    expect(aprItem?.kind === "approval" && aprItem.approval.decision).toBe("allow_once");
    expect(aprItem?.kind === "approval" && aprItem.approval.securityWarning).toContain("remote origin");

    // Dual question synthesis converted `interaction_*` into an interactive question
    expect(state.pendingQuestions).toHaveLength(1);
    expect(state.pendingQuestions[0]?.options).toHaveLength(2);

    // Token usage does not double-count thoughtTokens inside outputTokens
    expect(state.usage?.thoughtTokens).toBe(3_000);
    expect(state.usage?.outputTokens).toBe(1_500);
    expect(state.usage?.totalTokens).toBe(16_500);
    expect(state.usage?.contextUsedTokens).toBe(48_000);
    expect(state.usage?.contextWindowSize).toBe(512_000);
  });

  it("detects soft quota exhaustion on end_turn and sets paused status", () => {
    const initial = createInitialAntigravityThreadState({ sessionId: "s_quota" });
    const state = reduceAntigravityEvents(initial, [
      {
        seq: 1,
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              text: "⚠️ Individual quota reached on this model. It resets in 1h 30m.",
            },
          },
        },
      },
      { seq: 2, type: "turn_complete" },
    ]);

    expect(state.status).toBe("paused");
    expect(state.softQuotaNotice?.resetsInLabel).toBe("1h 30m");
  });
});
