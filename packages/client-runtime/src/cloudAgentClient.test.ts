import { DEFAULT_CLOUD_AGENT_URL } from "@openagentsinc/app-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  createCloudAgent,
  getCloudAuthStatus,
  listCloudAgents,
  normalizeCloudAgentUrl,
  resolveCloudAgentModel,
  steerCloudAgent,
} from "./cloudAgentClient.ts";

describe("cloudAgentClient", () => {
  const config = {
    url: "https://openagents-cloud-agent.vercel.app/",
    token: "oa_test_token",
  };

  it("sends Bearer auth and normalizes URLs across list/create/steer/auth", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? "GET", auth: headers.get("Authorization") });

      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            configured: true,
            email: "chris@openagents.com",
            projectId: "openagentsgemini",
            region: "us-central1",
            authMethod: "oauth-business",
            sourceHost: "mac",
            updatedAt: "2026-12-30T00:00:00.000Z",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/agents") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            agent: {
              id: "ca_1",
              name: "Demo",
              status: "running",
              sandboxName: "oa-ca-1",
              repoUrl: null,
              model: "gemini-4-neon-medium",
              agyConversationId: null,
              activeActivity: "Starting...",
              lastError: null,
              createdAt: "2026-12-30T00:00:00.000Z",
              updatedAt: "2026-12-30T00:00:00.000Z",
              messages: [],
              lastEventSeq: 1,
              gitSummary: null,
            },
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/api/agents")) {
        return new Response(JSON.stringify({ agents: [] }), { status: 200 });
      }
      if (url.endsWith("/api/agents/ca_1/steer")) {
        return new Response(
          JSON.stringify({
            agent: {
              id: "ca_1",
              name: "Demo",
              status: "running",
              sandboxName: "oa-ca-1",
              repoUrl: null,
              model: "gemini-4-neon-medium",
              agyConversationId: "conv-1",
              activeActivity: "Steering...",
              lastError: null,
              createdAt: "2026-12-30T00:00:00.000Z",
              updatedAt: "2026-12-30T00:00:01.000Z",
              messages: [],
              lastEventSeq: 2,
              gitSummary: null,
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    });

    const auth = await getCloudAuthStatus(config, mockFetch as unknown as typeof fetch);
    expect(auth.configured).toBe(true);
    expect(auth.email).toBe("chris@openagents.com");

    const agents = await listCloudAgents(config, mockFetch as unknown as typeof fetch);
    expect(agents).toEqual([]);

    const created = await createCloudAgent(
      config,
      { prompt: "Build a widget" },
      mockFetch as unknown as typeof fetch,
    );
    expect(created.id).toBe("ca_1");

    const steered = await steerCloudAgent(
      config,
      "ca_1",
      { prompt: "Add tests", interrupt: true },
      mockFetch as unknown as typeof fetch,
    );
    expect(steered.agyConversationId).toBe("conv-1");

    expect(calls.every((c) => c.auth === "Bearer oa_test_token")).toBe(true);
    expect(calls[0]?.url).toBe("https://openagents-cloud-agent.vercel.app/api/auth/status");
  });

  it("migrates retired cloud.openagents.com URL, maps non-Cloud models to default Cloud model, and wraps network errors", async () => {
    expect(normalizeCloudAgentUrl("https://cloud.openagents.com/")).toBe(DEFAULT_CLOUD_AGENT_URL);
    expect(normalizeCloudAgentUrl("https://custom-cloud.example.com///")).toBe(
      "https://custom-cloud.example.com",
    );

    expect(resolveCloudAgentModel("deepseek-v4-1-flash-1214")).toBe("gemini-4-neon-medium");
    expect(resolveCloudAgentModel("glm-5-3")).toBe("gemini-4-neon-medium");
    expect(resolveCloudAgentModel("")).toBe("gemini-4-neon-medium");
    expect(resolveCloudAgentModel("gemini-4-carbon-high")).toBe("gemini-4-carbon-high");

    const failingFetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(
      createCloudAgent(
        { url: "https://cloud.openagents.com", token: "oa_test_token" },
        { prompt: "hi" },
        failingFetch as unknown as typeof fetch,
      ),
    ).rejects.toThrow(
      `Could not reach Cloud Agent server (${DEFAULT_CLOUD_AGENT_URL}): Failed to fetch`,
    );
  });
});
