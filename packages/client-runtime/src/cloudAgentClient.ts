import {
  DEFAULT_CLOUD_AGENT_URL,
  getPlatformBridge,
  resolveRuntimeFetch,
  type CloudAgentAuthStatus,
  type CloudAgentConfig,
  type CloudAgentDetail,
  type CloudAgentDiffResponse,
  type CloudAgentEventsResponse,
  type CloudAgentSummary,
  type CreateCloudAgentRequest,
  type SteerCloudAgentRequest,
} from "@openagentsinc/app-contracts";

export const CLOUD_AGENT_CONFIG_STORAGE_KEY = "openagents.cloud_agent_config.v1";

export const CLOUD_AGENT_MODELS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon Medium" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon High" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon High" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen Medium" },
  { id: "gemini-3.8-flash-low", label: "Gemini 3.8 Flash Fast" },
];

const RETIRED_CLOUD_AGENT_HOSTS = new Set(["cloud.openagents.com"]);
const DEFAULT_CLOUD_AGENT_MODEL_ID = CLOUD_AGENT_MODELS[0]!.id;

export function normalizeCloudAgentUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_CLOUD_AGENT_URL;
  try {
    const parsed = new URL(trimmed);
    if (RETIRED_CLOUD_AGENT_HOSTS.has(parsed.hostname.toLowerCase())) {
      return DEFAULT_CLOUD_AGENT_URL;
    }
  } catch {
    // Preserve non-URL strings verbatim if caller passed a relative path.
  }
  return trimmed;
}

/**
 * Ensures the model sent to the Vercel Sandbox Cloud Agent (`agy --model ...`)
 * is a Cloud-supported Gemini model rather than a local-only ACP harness model
 * (e.g. Maple's `deepseek-v4-1-flash-1214`).
 */
export function resolveCloudAgentModel(candidate?: string | null): string {
  const trimmed = typeof candidate === "string" ? candidate.trim() : "";
  if (!trimmed) return DEFAULT_CLOUD_AGENT_MODEL_ID;
  if (CLOUD_AGENT_MODELS.some((m) => m.id === trimmed)) {
    return trimmed;
  }
  if (/^gemini-/i.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_CLOUD_AGENT_MODEL_ID;
}

export function loadStoredCloudAgentConfig(): CloudAgentConfig {
  try {
    const raw = getPlatformBridge()?.getSecureItem(CLOUD_AGENT_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudAgentConfig>;
      return {
        url: normalizeCloudAgentUrl(typeof parsed.url === "string" ? parsed.url : DEFAULT_CLOUD_AGENT_URL),
        token: typeof parsed.token === "string" ? parsed.token.trim() : "",
      };
    }
  } catch {
    // Ignore corrupt storage.
  }
  return { url: DEFAULT_CLOUD_AGENT_URL, token: "" };
}

export function saveStoredCloudAgentConfig(config: CloudAgentConfig): CloudAgentConfig {
  const normalized: CloudAgentConfig = {
    url: normalizeCloudAgentUrl(config.url),
    token: config.token.trim(),
  };
  try {
    getPlatformBridge()?.setSecureItem(
      CLOUD_AGENT_CONFIG_STORAGE_KEY,
      JSON.stringify(normalized),
    );
  } catch {
    // Ignore outside native/desktop bridge.
  }
  return normalized;
}

async function cloudFetchJson<T>(
  config: CloudAgentConfig,
  path: string,
  init?: RequestInit,
  fetchOverride?: typeof globalThis.fetch,
): Promise<T> {
  const baseUrl = normalizeCloudAgentUrl(config.url);
  const token = config.token.trim();
  if (!token) {
    throw new Error("Cloud Agent API token is not configured.");
  }
  const fetchImpl = resolveRuntimeFetch(fetchOverride);
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not reach Cloud Agent server (${baseUrl}): ${msg}`);
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    const errMsg =
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : `Cloud Agent request failed (HTTP ${res.status})`;
    throw new Error(errMsg);
  }
  return parsed as T;
}

export async function getCloudAuthStatus(
  config: CloudAgentConfig,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentAuthStatus> {
  return cloudFetchJson<CloudAgentAuthStatus>(config, "/api/auth/status", { method: "GET" }, fetchOverride);
}

export async function listCloudAgents(
  config: CloudAgentConfig,
  fetchOverride?: typeof globalThis.fetch,
): Promise<ReadonlyArray<CloudAgentSummary>> {
  const res = await cloudFetchJson<{ agents: CloudAgentSummary[] }>(
    config,
    "/api/agents",
    { method: "GET" },
    fetchOverride,
  );
  return Array.isArray(res.agents) ? res.agents : [];
}

export async function getCloudAgent(
  config: CloudAgentConfig,
  agentId: string,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentDetail> {
  const res = await cloudFetchJson<{ agent: CloudAgentDetail }>(
    config,
    `/api/agents/${encodeURIComponent(agentId)}`,
    { method: "GET" },
    fetchOverride,
  );
  return res.agent;
}

export async function createCloudAgent(
  config: CloudAgentConfig,
  req: CreateCloudAgentRequest,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentDetail> {
  const res = await cloudFetchJson<{ agent: CloudAgentDetail }>(
    config,
    "/api/agents",
    { method: "POST", body: JSON.stringify(req) },
    fetchOverride,
  );
  return res.agent;
}

export async function steerCloudAgent(
  config: CloudAgentConfig,
  agentId: string,
  req: SteerCloudAgentRequest,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentDetail> {
  const res = await cloudFetchJson<{ agent: CloudAgentDetail }>(
    config,
    `/api/agents/${encodeURIComponent(agentId)}/steer`,
    { method: "POST", body: JSON.stringify(req) },
    fetchOverride,
  );
  return res.agent;
}

export async function stopCloudAgent(
  config: CloudAgentConfig,
  agentId: string,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentDetail> {
  const res = await cloudFetchJson<{ agent: CloudAgentDetail }>(
    config,
    `/api/agents/${encodeURIComponent(agentId)}/stop`,
    { method: "POST", body: "{}" },
    fetchOverride,
  );
  return res.agent;
}

export async function deleteCloudAgent(
  config: CloudAgentConfig,
  agentId: string,
  fetchOverride?: typeof globalThis.fetch,
): Promise<void> {
  await cloudFetchJson<{ ok: boolean }>(
    config,
    `/api/agents/${encodeURIComponent(agentId)}`,
    { method: "DELETE" },
    fetchOverride,
  );
}

export async function getCloudAgentEvents(
  config: CloudAgentConfig,
  agentId: string,
  afterSeq = 0,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentEventsResponse> {
  return cloudFetchJson<CloudAgentEventsResponse>(
    config,
    `/api/agents/${encodeURIComponent(agentId)}/events?after=${Math.max(0, Math.floor(afterSeq))}`,
    { method: "GET" },
    fetchOverride,
  );
}

export async function getCloudAgentDiff(
  config: CloudAgentConfig,
  agentId: string,
  fetchOverride?: typeof globalThis.fetch,
): Promise<CloudAgentDiffResponse> {
  return cloudFetchJson<CloudAgentDiffResponse>(
    config,
    `/api/agents/${encodeURIComponent(agentId)}/diff`,
    { method: "GET" },
    fetchOverride,
  );
}
