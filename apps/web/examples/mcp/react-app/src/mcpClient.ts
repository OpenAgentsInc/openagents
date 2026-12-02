// Firm reason: 1 (Browser fetch client for the React MCP 2026-07-28 example app)
export const MCP_PROTOCOL_2026 = "2026-07-28";
export const MCP_PROTOCOL_2025 = "2025-11-25";

export interface ProbeCheck {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly status?: number;
  readonly detail: string;
}

export interface ProbeReport {
  readonly endpointUrl: string;
  readonly checks: readonly ProbeCheck[];
  readonly prm?: {
    readonly resource: string;
    readonly authorization_servers: readonly string[];
    readonly scopes_supported?: readonly string[];
  };
  readonly cimd?: {
    readonly client_id: string;
    readonly client_name?: string;
    readonly grant_types?: readonly string[];
  };
}

export interface McpTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
}

export interface McpResource {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface McpPrompt {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments?: readonly {
    readonly name: string;
    readonly description?: string;
    readonly required?: boolean;
  }[];
}

export interface WireLogEntry {
  readonly id: number;
  readonly timestamp: string;
  readonly method: string;
  readonly traceparent: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
}

export interface DiscoverSummary {
  readonly mode: typeof MCP_PROTOCOL_2026 | typeof MCP_PROTOCOL_2025;
  readonly serverName: string;
  readonly serverVersion: string;
  readonly supportedVersions: readonly string[];
  readonly instructions?: string;
  readonly capabilities: Record<string, unknown>;
}

export interface ResourceReadOutcome {
  readonly uri: string;
  readonly text: string;
  readonly mimeType?: string;
  readonly cacheHit: boolean;
  readonly ttlMs?: number;
  readonly cacheScope?: string;
}

export interface ToolCallOutcome {
  readonly isError: boolean;
  readonly text: string;
  readonly structuredContent?: unknown;
  readonly raw: unknown;
}

export interface PromptGetOutcome {
  readonly description?: string;
  readonly messages: readonly {
    readonly role: string;
    readonly content: { readonly type: string; readonly text?: string };
  }[];
}

export type FetchLike = typeof fetch;

export function createTraceparent(): string {
  const bytes = new Uint8Array(24);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `00-${hex.slice(0, 32)}-${hex.slice(32, 48)}-01`;
}

export function deriveWellKnownUrls(mcpUrl: string): {
  readonly origin: string;
  readonly prmUrl: string;
  readonly cimdUrl: string;
} {
  const parsed = new URL(mcpUrl, "https://openagents.com");
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return {
    origin: parsed.origin,
    prmUrl: `${parsed.origin}/.well-known/oauth-protected-resource${cleanPath}`,
    cimdUrl: `${parsed.origin}/.well-known/oauth-client.json`,
  };
}

export async function probeEndpoint(
  mcpUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<ProbeReport> {
  const { origin, prmUrl, cimdUrl } = deriveWellKnownUrls(mcpUrl);
  const checks: ProbeCheck[] = [];
  let prmData: ProbeReport["prm"];
  let cimdData: ProbeReport["cimd"];

  // 1. RFC 9728 Protected Resource Metadata
  try {
    const res = await fetchImpl(prmUrl, { headers: { Accept: "application/json" } });
    if (res.status === 200) {
      const json = (await res.json()) as {
        resource?: string;
        authorization_servers?: string[];
        scopes_supported?: string[];
      };
      const valid =
        typeof json.resource === "string" &&
        json.resource.toLowerCase().startsWith(origin.toLowerCase()) &&
        Array.isArray(json.authorization_servers) &&
        json.authorization_servers.length > 0;
      if (valid) {
        prmData = {
          resource: json.resource!,
          authorization_servers: json.authorization_servers!,
          scopes_supported: json.scopes_supported,
        };
      }
      checks.push({
        id: "prm",
        label: "RFC 9728 Protected Resource Metadata",
        ok: valid,
        status: res.status,
        detail: valid
          ? `resource=${json.resource} as=${json.authorization_servers![0]}`
          : "PRM failed RFC 8707 resource validation",
      });
    } else {
      checks.push({
        id: "prm",
        label: "RFC 9728 Protected Resource Metadata",
        ok: false,
        status: res.status,
        detail: `HTTP ${res.status} at ${prmUrl}`,
      });
    }
  } catch (err) {
    checks.push({
      id: "prm",
      label: "RFC 9728 Protected Resource Metadata",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Client ID Metadata Document (CIMD)
  try {
    const res = await fetchImpl(cimdUrl, { headers: { Accept: "application/json" } });
    if (res.status === 200) {
      const json = (await res.json()) as {
        client_id?: string;
        client_name?: string;
        grant_types?: string[];
      };
      const valid = typeof json.client_id === "string" && json.client_id.startsWith("https://");
      if (valid) {
        cimdData = {
          client_id: json.client_id!,
          client_name: json.client_name,
          grant_types: json.grant_types,
        };
      }
      checks.push({
        id: "cimd",
        label: "OAuth 2.1 CIMD (/.well-known/oauth-client.json)",
        ok: valid,
        status: res.status,
        detail: valid ? `client_id=${json.client_id}` : "Invalid CIMD client_id",
      });
    } else {
      checks.push({
        id: "cimd",
        label: "OAuth 2.1 CIMD (/.well-known/oauth-client.json)",
        ok: false,
        status: res.status,
        detail: `HTTP ${res.status}`,
      });
    }
  } catch (err) {
    checks.push({
      id: "cimd",
      label: "OAuth 2.1 CIMD (/.well-known/oauth-client.json)",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Strict stateless 2026-07-28 GET & DELETE -> HTTP 405
  try {
    const getRes = await fetchImpl(mcpUrl, {
      method: "GET",
      headers: { Accept: "text/event-stream" },
    });
    const delRes = await fetchImpl(mcpUrl, { method: "DELETE" });
    const ok = getRes.status === 405 && delRes.status === 405;
    checks.push({
      id: "stateless-405",
      label: "Stateless 2026-07-28 GET/DELETE -> 405",
      ok,
      status: getRes.status,
      detail: `GET=${getRes.status} DELETE=${delRes.status} Allow=${getRes.headers.get("allow") ?? ""}`,
    });
  } catch (err) {
    checks.push({
      id: "stateless-405",
      label: "Stateless 2026-07-28 GET/DELETE -> 405",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Unauthenticated POST /mcp -> HTTP 401 + WWW-Authenticate Bearer
  try {
    const res = await fetchImpl(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "MCP-Protocol-Version": MCP_PROTOCOL_2026,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }),
    });
    const wa = res.headers.get("www-authenticate") ?? "";
    const ok = res.status === 401 && wa.toLowerCase().startsWith("bearer");
    checks.push({
      id: "auth-401",
      label: "Unauthenticated POST -> 401 Bearer",
      ok,
      status: res.status,
      detail: wa || `HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({
      id: "auth-401",
      label: "Unauthenticated POST -> 401 Bearer",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 5. RFC 9449 DPoP proof guard
  try {
    const res = await fetchImpl(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: "DPoP bogus",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    const wa = res.headers.get("www-authenticate") ?? "";
    const ok = res.status === 401 && wa.toLowerCase().includes("invalid_dpop_proof");
    checks.push({
      id: "dpop",
      label: "RFC 9449 DPoP Proof Guard",
      ok,
      status: res.status,
      detail: wa || `HTTP ${res.status}`,
    });
  } catch (err) {
    checks.push({
      id: "dpop",
      label: "RFC 9449 DPoP Proof Guard",
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    endpointUrl: mcpUrl,
    checks,
    ...(prmData ? { prm: prmData } : {}),
    ...(cimdData ? { cimd: cimdData } : {}),
  };
}

interface CachedResourceEntry {
  readonly expiresAt: number;
  readonly text: string;
  readonly mimeType?: string;
  readonly ttlMs: number;
  readonly cacheScope?: string;
}

export class McpHttpSession {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly onLog?: (entry: WireLogEntry) => void;
  private nextId = 1;
  private mode: typeof MCP_PROTOCOL_2026 | typeof MCP_PROTOCOL_2025 = MCP_PROTOCOL_2026;
  private sessionId = "";
  private readonly resourceCache = new Map<string, CachedResourceEntry>();

  constructor(options: {
    readonly url: string;
    readonly token?: string;
    readonly fetchImpl?: FetchLike;
    readonly onLog?: (entry: WireLogEntry) => void;
  }) {
    this.url = options.url;
    this.token = (options.token ?? "").trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onLog = options.onLog;
  }

  private async rpc<T>(
    method: string,
    params: Record<string, unknown> = {},
    nameHeader?: string,
  ): Promise<T> {
    const id = this.nextId++;
    const traceparent = createTraceparent();
    const startedAt = Date.now();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": this.mode,
    };
    if (this.mode === MCP_PROTOCOL_2026) {
      headers["Mcp-Method"] = method;
      if (nameHeader) headers["Mcp-Name"] = nameHeader;
    }
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;

    const wireParams =
      this.mode === MCP_PROTOCOL_2026
        ? {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_2026,
              "io.modelcontextprotocol/clientInfo": {
                name: "openagents-react-example",
                version: "0.1.0",
              },
              "io.modelcontextprotocol/clientCapabilities": {
                elicitation: { form: {}, url: {} },
              },
              traceparent,
            },
          }
        : params;

    const resp = await this.fetchImpl(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params: wireParams }),
    });

    const sid = resp.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;

    const rawText = await resp.text();
    const durationMs = Date.now() - startedAt;

    if (!resp.ok) {
      this.onLog?.({
        id,
        timestamp: new Date().toISOString(),
        method,
        traceparent,
        ok: false,
        durationMs,
        summary: `HTTP ${resp.status}`,
      });
      throw new Error(`HTTP ${resp.status} for ${method}: ${rawText.slice(0, 240)}`);
    }

    const ct = resp.headers.get("content-type") ?? "";
    let envelope: { result?: T; error?: { code: number; message: string } };
    if (ct.includes("text/event-stream")) {
      const lines = rawText
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      let found: typeof envelope | undefined;
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const parsed = JSON.parse(lines[i]) as { id?: number; result?: T; error?: { code: number; message: string } };
          if (parsed.id === id) {
            found = parsed;
            break;
          }
        } catch {
          // ignore non-JSON SSE frames
        }
      }
      if (!found) throw new Error(`Missing JSON-RPC response in SSE stream for ${method}`);
      envelope = found;
    } else {
      envelope = JSON.parse(rawText) as typeof envelope;
    }

    if (envelope.error) {
      this.onLog?.({
        id,
        timestamp: new Date().toISOString(),
        method,
        traceparent,
        ok: false,
        durationMs,
        summary: `RPC ${envelope.error.code}: ${envelope.error.message}`,
      });
      throw new Error(`JSON-RPC ${envelope.error.code}: ${envelope.error.message}`);
    }

    this.onLog?.({
      id,
      timestamp: new Date().toISOString(),
      method,
      traceparent,
      ok: true,
      durationMs,
      summary: "200 OK",
    });

    return envelope.result as T;
  }

  async discover(): Promise<DiscoverSummary> {
    this.mode = MCP_PROTOCOL_2026;
    try {
      const res = await this.rpc<{
        supportedVersions?: string[];
        capabilities?: Record<string, unknown>;
        instructions?: string;
        _meta?: {
          "io.modelcontextprotocol/serverInfo"?: { name?: string; version?: string };
        };
      }>("server/discover", {});
      const info = res._meta?.["io.modelcontextprotocol/serverInfo"] ?? {};
      return {
        mode: MCP_PROTOCOL_2026,
        serverName: info.name ?? "openagents-mcp",
        serverVersion: info.version ?? "0.0.0",
        supportedVersions: res.supportedVersions ?? [MCP_PROTOCOL_2026],
        instructions: res.instructions,
        capabilities: res.capabilities ?? {},
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("HTTP 401") || msg.includes("HTTP 403")) throw err;
      // Fallback to 2025-11-25 initialize + notifications/initialized
      this.mode = MCP_PROTOCOL_2025;
      const init = await this.rpc<{
        protocolVersion?: string;
        capabilities?: Record<string, unknown>;
        instructions?: string;
        serverInfo?: { name?: string; version?: string };
      }>("initialize", {
        protocolVersion: MCP_PROTOCOL_2025,
        capabilities: { elicitation: { form: {}, url: {} } },
        clientInfo: { name: "openagents-react-example", version: "0.1.0" },
      });
      await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "MCP-Protocol-Version": MCP_PROTOCOL_2025,
          ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      return {
        mode: MCP_PROTOCOL_2025,
        serverName: init.serverInfo?.name ?? "mcp-server",
        serverVersion: init.serverInfo?.version ?? "0.0.0",
        supportedVersions: [init.protocolVersion ?? MCP_PROTOCOL_2025],
        instructions: init.instructions,
        capabilities: init.capabilities ?? {},
      };
    }
  }

  async listTools(): Promise<readonly McpTool[]> {
    const res = await this.rpc<{ tools?: McpTool[] }>("tools/list", {});
    return res.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallOutcome> {
    const res = await this.rpc<{
      isError?: boolean;
      content?: { type: string; text?: string }[];
      structuredContent?: unknown;
    }>("tools/call", { name, arguments: args }, name);
    const firstText = res.content?.find((c) => typeof c.text === "string")?.text;
    return {
      isError: Boolean(res.isError),
      text: firstText ?? JSON.stringify(res, null, 2),
      structuredContent: res.structuredContent,
      raw: res,
    };
  }

  async listResources(): Promise<readonly McpResource[]> {
    const res = await this.rpc<{ resources?: McpResource[] }>("resources/list", {});
    return res.resources ?? [];
  }

  async readResource(uri: string, bypassCache = false): Promise<ResourceReadOutcome> {
    const cached = !bypassCache ? this.resourceCache.get(uri) : undefined;
    if (cached && Date.now() < cached.expiresAt) {
      return {
        uri,
        text: cached.text,
        mimeType: cached.mimeType,
        cacheHit: true,
        ttlMs: cached.ttlMs,
        cacheScope: cached.cacheScope,
      };
    }

    const res = await this.rpc<{
      contents?: { uri: string; mimeType?: string; text?: string }[];
      ttlMs?: number;
      cacheScope?: string;
    }>("resources/read", { uri }, uri);
    const first = res.contents?.[0];
    const text = first?.text ?? "";
    const ttlMs = typeof res.ttlMs === "number" ? res.ttlMs : undefined;
    if (ttlMs && ttlMs > 0) {
      this.resourceCache.set(uri, {
        expiresAt: Date.now() + ttlMs,
        text,
        mimeType: first?.mimeType,
        ttlMs,
        cacheScope: res.cacheScope,
      });
    }
    return {
      uri,
      text,
      mimeType: first?.mimeType,
      cacheHit: false,
      ttlMs,
      cacheScope: res.cacheScope,
    };
  }

  async listPrompts(): Promise<readonly McpPrompt[]> {
    const res = await this.rpc<{ prompts?: McpPrompt[] }>("prompts/list", {});
    return res.prompts ?? [];
  }

  async getPrompt(name: string, args: Record<string, string>): Promise<PromptGetOutcome> {
    return this.rpc<PromptGetOutcome>("prompts/get", { name, arguments: args }, name);
  }
}
