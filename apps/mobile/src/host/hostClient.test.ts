import { afterEach, describe, expect, it, vi } from "vitest";
import {
  configureHostSession,
  createHostSession,
  DEFAULT_PROBE_URLS,
  fetchPsionicHostCapabilities,
  prioritizeDesktopBridgeUrls,
  sendSessionPrompt,
  type PairedHostRecord,
} from "./hostClient.ts";

const TEST_HOST: PairedHostRecord = {
  serverId: "srv_test_desktop",
  hostName: "Test-Mac",
  version: "1.0.0",
  activeUrl: "http://127.0.0.1:49377",
  activeKind: "loopback",
  sessionToken: "oa_pair_test_token",
  deviceId: "dev_test",
  expiresAt: "2027-01-01T00:00:00.000Z",
  candidateUrls: [{ kind: "loopback", url: "http://127.0.0.1:49377" }],
};

describe("hostClient multi-harness capabilities and routing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("probes OpenAgents Desktop LocalBridge (:49377) ahead of standalone psi service (:49375)", () => {
    expect(DEFAULT_PROBE_URLS).toEqual(["http://127.0.0.1:49377", "http://127.0.0.1:49375"]);
    expect(
      prioritizeDesktopBridgeUrls([
        "http://macbook.local:49375",
        "http://127.0.0.1:49375",
        "http://127.0.0.1:49377",
      ]),
    ).toEqual([
      "http://macbook.local:49377",
      "http://127.0.0.1:49377",
      "http://macbook.local:49375",
      "http://127.0.0.1:49375",
    ]);
  });

  it("parses Desktop /api/capabilities agents and merges ready default models first", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/capabilities")) {
        return new Response(
          JSON.stringify({
            ok: true,
            hostKind: "openagents-desktop",
            defaultModel: "gemini-4-neon-medium",
            models: [
              { id: "gemini-4-neon-medium", label: "Gemini Neon", provider: "antigravity" },
              { id: "extra/cap-model", label: "Extra Model", provider: "custom" },
            ],
            agents: [
              {
                id: "antigravity",
                name: "Antigravity",
                installed: true,
                ready: true,
                version: "1.6.6",
                defaultModel: "gemini-4-neon-medium",
                models: [
                  { id: "gemini-4-neon-medium", label: "Gemini Neon" },
                  { id: "gemini-4-carbon", label: "Gemini Carbon" },
                ],
                supportsEffort: true,
                statusDetail: "Ready · 2 models",
              },
              {
                id: "psionic",
                name: "Psionic Code",
                installed: true,
                ready: true,
                version: "0.7.0",
                defaultModel: "psionic/zeratul",
                models: [
                  { id: "psionic/zeratul", label: "Zeratul (3-Tier)" },
                  { id: "local/pq4a", label: "PQ4A (Local)" },
                ],
                supportsEffort: true,
                statusDetail: "Ready · 2 models",
              },
              {
                id: "maple",
                name: "Maple",
                installed: true,
                ready: true,
                version: "0.0.35",
                defaultModel: "deepseek-v4-1-flash-1214",
                models: [
                  { id: "deepseek-v4-1-flash-1214", label: "DeepSeek V4.1 Flash" },
                  { id: "glm-5-3-flash", label: "GLM 5.3 Flash" },
                ],
                supportsEffort: true,
                statusDetail: "Ready · 2 models",
              },
              {
                id: "droid",
                name: "Factory Droid",
                installed: true,
                ready: false,
                version: "0.5.0",
                defaultModel: "droid/default",
                models: [{ id: "droid/default", label: "Droid Default" }],
                supportsEffort: false,
                statusDetail: "Authentication required",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const caps = await fetchPsionicHostCapabilities(TEST_HOST);
    expect(caps.hostKind).toBe("openagents-desktop");
    expect(caps.agents?.map((a) => a.id)).toEqual(["antigravity", "psionic", "maple", "droid"]);
    expect(caps.agents?.find((a) => a.id === "maple")?.models).toEqual([
      { id: "deepseek-v4-1-flash-1214", label: "DeepSeek V4.1 Flash" },
      { id: "glm-5-3-flash", label: "GLM 5.3 Flash" },
    ]);
    // Ready harnesses' defaultModel values are prioritized first, deduplicated, and unready agent models are not pushed ahead.
    expect(caps.availableModels.slice(0, 3)).toEqual([
      "gemini-4-neon-medium",
      "psionic/zeratul",
      "deepseek-v4-1-flash-1214",
    ]);
    expect(caps.availableModels).toContain("gemini-4-carbon");
    expect(caps.availableModels).toContain("local/pq4a");
    expect(caps.availableModels).toContain("glm-5-3-flash");
    expect(caps.availableModels).toContain("extra/cap-model");
    expect(caps.availableModels).not.toContain("droid/default");
  });

  it("stays backwards-compatible with standalone psionic-code daemon when /api/capabilities returns 404", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/setup/status")) {
        return new Response(
          JSON.stringify({
            configured: true,
            activeMode: "local",
            pinnedProvider: "psionic",
            pinnedModel: "psionic/zeratul",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/providers")) {
        return new Response(
          JSON.stringify({
            providers: [
              {
                id: "psionic",
                label: "Psionic",
                kind: "local",
                configured: true,
                defaultModel: "psionic/zeratul",
                models: ["psionic/zeratul", "local/pq4a"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const caps = await fetchPsionicHostCapabilities(TEST_HOST);
    expect(caps.isPsionicCode).toBe(true);
    expect(caps.hostKind).toBeUndefined();
    expect(caps.agents).toBeUndefined();
    expect(caps.availableModels).toEqual(["psionic/zeratul", "local/pq4a"]);
  });

  it("forwards agentId in createHostSession, configureHostSession, and sendSessionPrompt", async () => {
    const recorded: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      recorded.push({ url, body });
      if (url.endsWith("/api/session")) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: {
              id: "oa_sess_1",
              title: "Maple Test",
              status: "idle",
              cwd: "/tmp",
              agentId: "maple",
              model: "deepseek-v4-1-flash-1214",
              turns: 0,
              updatedAt: "2026-12-31T00:00:00.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/session/oa_sess_1/config")) {
        return new Response(
          JSON.stringify({
            ok: true,
            session: {
              id: "oa_sess_1",
              title: "Maple Test",
              status: "idle",
              cwd: "/tmp",
              agentId: "psionic",
              model: "psionic/zeratul",
              turns: 0,
              updatedAt: "2026-12-31T00:00:01.000Z",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/session/oa_sess_1/prompt")) {
        return new Response(JSON.stringify({ accepted: true, turnNumber: 1, startSeq: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const created = await createHostSession(TEST_HOST, {
      title: "Maple Test",
      agentId: "maple",
      model: "deepseek-v4-1-flash-1214",
    });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.session.agentId).toBe("maple");
    }

    const configured = await configureHostSession(TEST_HOST, "oa_sess_1", {
      agentId: "psionic",
      model: "psionic/zeratul",
    });
    expect(configured.ok).toBe(true);
    if (configured.ok) {
      expect(configured.session.agentId).toBe("psionic");
    }

    const prompted = await sendSessionPrompt(
      TEST_HOST,
      "oa_sess_1",
      "hello psionic",
      "prompt",
      undefined,
      { agentId: "psionic", model: "psionic/zeratul" },
    );
    expect(prompted.ok).toBe(true);

    expect(recorded[0]?.body).toMatchObject({
      agentId: "maple",
      model: "deepseek-v4-1-flash-1214",
    });
    expect(recorded[1]?.body).toMatchObject({
      agentId: "psionic",
      model: "psionic/zeratul",
    });
    expect(recorded[2]?.body).toMatchObject({
      prompt: "hello psionic",
      agentId: "psionic",
      model: "psionic/zeratul",
    });
  });
});
