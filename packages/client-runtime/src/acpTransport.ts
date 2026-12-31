import type {
  AcpAgentDescriptor,
  AgyStatus,
  AgyStreamEvent,
  AgyTurnRequest,
  CreateWorktreeResult,
  DesktopBridgeApi,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import { resolveRuntimeFetch } from "@openagentsinc/app-contracts";

/**
 * Platform-agnostic ACP + Workspace Git transport consumed by both
 * OpenAgents Desktop (loopback HTTP/SSE or Electron IPC) and OpenAgents Mobile
 * (paired LAN / Tailscale HTTP/SSE with Ed25519 host-proof pinning).
 */
export interface AcpTransport {
  readonly kind: "desktop-ipc" | "http-bridge";
  getAgyStatus(): Promise<AgyStatus>;
  listAcpAgents(): Promise<readonly AcpAgentDescriptor[]>;
  startAgyTurn(
    req: AgyTurnRequest,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  cancelAgyTurn(runId: string): Promise<boolean>;
  onAgyEvent(listener: (event: AgyStreamEvent) => void): () => void;
  inspectWorkspace(cwd: string): Promise<WorkspaceGitInfo>;
  switchGitBranch(
    cwd: string,
    branch: string,
    create?: boolean,
  ): Promise<{ readonly ok: boolean; readonly error?: string | undefined }>;
  createGitWorktree(cwd: string, baseBranch?: string): Promise<CreateWorktreeResult>;
}

export function createDesktopIpcTransport(api: DesktopBridgeApi): AcpTransport {
  return {
    kind: "desktop-ipc",
    getAgyStatus: () => api.getAgyStatus(),
    listAcpAgents: () => api.listAcpAgents(),
    startAgyTurn: (req) => api.startAgyTurn(req),
    cancelAgyTurn: (runId) => api.cancelAgyTurn(runId),
    onAgyEvent: (listener) => api.onAgyEvent(listener),
    inspectWorkspace: (cwd) => api.inspectWorkspace(cwd),
    switchGitBranch: (cwd, branch, create) => api.switchGitBranch(cwd, branch, create),
    createGitWorktree: (cwd, baseBranch) => api.createGitWorktree(cwd, baseBranch),
  };
}

export interface HttpBridgeTransportOptions {
  readonly baseUrl: string;
  readonly bearerToken: string;
  readonly fetchImpl?: typeof globalThis.fetch;
  /**
   * Optional preflight gate invoked before sending `Authorization: Bearer <token>`
   * (e.g. `verifyHostIdentityBeforeAuth` Ed25519 host-proof pinning when connecting from Mobile over LAN/Tailscale).
   */
  readonly verifyBeforeAuth?: () => Promise<boolean>;
}

/**
 * Parses SSE `data: {...}\n\n` frames incrementally from a chunked byte stream.
 */
export function parseSseChunkBuffer(
  buffer: string,
): { readonly events: AgyStreamEvent[]; readonly remainder: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const events: AgyStreamEvent[] = [];
  let rest = normalized;

  while (true) {
    const boundary = rest.indexOf("\n\n");
    if (boundary < 0) break;
    const rawBlock = rest.slice(0, boundary);
    rest = rest.slice(boundary + 2);

    const dataLines: string[] = [];
    for (const line of rawBlock.split("\n")) {
      if (line.startsWith(":")) continue; // heartbeat comment
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload) continue;
    try {
      const parsed = JSON.parse(payload) as AgyStreamEvent;
      if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed SSE frames.
    }
  }

  return { events, remainder: rest };
}

/**
 * Connects over HTTP/SSE to OpenAgents Desktop's `DesktopLocalBridgeServer`
 * (or any compatible Psionic ACP daemon).
 */
export function createHttpBridgeTransport(options: HttpBridgeTransportOptions): AcpTransport {
  const cleanBase = options.baseUrl.trim().replace(/\/+$/, "");
  const getFetch = () => resolveRuntimeFetch(options.fetchImpl);

  let preflightVerified = !options.verifyBeforeAuth;

  async function ensureVerified(): Promise<void> {
    if (preflightVerified || !options.verifyBeforeAuth) return;
    const ok = await options.verifyBeforeAuth();
    if (!ok) {
      throw new Error("Host Ed25519 identity proof verification failed; refusing to send bearer token.");
    }
    preflightVerified = true;
  }

  async function requestJson<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    await ensureVerified();
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${options.bearerToken}`,
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const res = await getFetch()(`${cleanBase}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(errText || `Bridge HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  return {
    kind: "http-bridge",
    getAgyStatus: () => requestJson<AgyStatus>("GET", "/api/acp/status"),
    listAcpAgents: () => requestJson<readonly AcpAgentDescriptor[]>("GET", "/api/acp/agents"),
    startAgyTurn: async (req) => {
      try {
        return await requestJson<{ readonly ok: boolean; readonly error?: string }>(
          "POST",
          "/api/acp/turns",
          req,
        );
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to reach local ACP bridge",
        };
      }
    },
    cancelAgyTurn: async (runId) => {
      try {
        const res = await requestJson<{ readonly ok: boolean }>(
          "POST",
          `/api/acp/turns/${encodeURIComponent(runId)}/cancel`,
        );
        return Boolean(res.ok);
      } catch {
        return false;
      }
    },
    inspectWorkspace: (cwd) =>
      requestJson<WorkspaceGitInfo>("POST", "/api/workspace/inspect", { cwd }),
    switchGitBranch: (cwd, branch, create) =>
      requestJson<{ readonly ok: boolean; readonly error?: string }>(
        "POST",
        "/api/workspace/switch-branch",
        { cwd, branch, ...(create ? { create: true } : {}) },
      ),
    createGitWorktree: (cwd, baseBranch) =>
      requestJson<CreateWorktreeResult>("POST", "/api/workspace/create-worktree", {
        cwd,
        baseBranch,
      }),
    onAgyEvent(listener: (event: AgyStreamEvent) => void): () => void {
      let disposed = false;
      let controller: AbortController | null = null;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;

      const connect = async () => {
        if (disposed) return;
        try {
          await ensureVerified();
          controller = new AbortController();
          const res = await getFetch()(`${cleanBase}/api/acp/events`, {
            method: "GET",
            headers: {
              Accept: "text/event-stream",
              "Cache-Control": "no-store",
              Authorization: `Bearer ${options.bearerToken}`,
            },
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            throw new Error(`SSE stream HTTP ${res.status}`);
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (!disposed) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;
            buffer += decoder.decode(value, { stream: true });
            const parsed = parseSseChunkBuffer(buffer);
            buffer = parsed.remainder;
            for (const ev of parsed.events) {
              if (!disposed) listener(ev);
            }
          }
        } catch {
          // Reconnect with brief backoff unless disposed.
        }

        if (!disposed) {
          retryTimer = setTimeout(() => {
            void connect();
          }, 1200);
        }
      };

      void connect();

      return () => {
        disposed = true;
        if (retryTimer !== null) clearTimeout(retryTimer);
        try {
          controller?.abort();
        } catch {
          // Ignore abort errors.
        }
      };
    },
  };
}
