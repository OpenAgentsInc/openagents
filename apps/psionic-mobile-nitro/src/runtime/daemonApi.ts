import { hostLink, type AuthenticatedRequestResponse } from "./hostLink.ts";

export type SessionAttentionShelf = "needs_input" | "active" | "settled";

export interface DaemonSessionSummary {
  readonly id: string;
  readonly hostId: string;
  readonly title: string;
  readonly harness: string;
  readonly model?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly status: string;
  readonly shelf: SessionAttentionShelf;
  readonly pendingApprovalCount: number;
  readonly updatedAtMs: number;
  readonly preview?: string | undefined;
  readonly catalogId?: string | undefined;
  readonly isExternalCatalog?: boolean | undefined;
}

export interface DaemonPendingApproval {
  readonly approvalId: string;
  readonly kind: string;
  readonly toolName?: string | undefined;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly commandPreview?: string | undefined;
  readonly diffPreview?: string | undefined;
}

export interface DaemonLogItem {
  readonly id: string;
  readonly role: "user" | "assistant" | "tool" | "system" | "approval";
  readonly text: string;
  readonly toolName?: string | undefined;
  readonly toolStatus?: "running" | "done" | "error" | undefined;
  readonly toolInputPreview?: string | undefined;
  readonly toolOutputPreview?: string | undefined;
  readonly approval?: DaemonPendingApproval | undefined;
  readonly timestampMs: number;
}

export interface DaemonFileEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "dir";
  readonly sizeBytes?: number | undefined;
}

export interface DaemonGitFileChange {
  readonly path: string;
  readonly status: string;
  readonly staged: boolean;
}

export interface DaemonGitStatus {
  readonly branch: string;
  readonly ahead: number;
  readonly behind: number;
  readonly clean: boolean;
  readonly changes: ReadonlyArray<DaemonGitFileChange>;
  readonly lastCommitSubject?: string | undefined;
}

export interface DaemonPtySummary {
  readonly ptyId: string;
  readonly title: string;
  readonly cols: number;
  readonly rows: number;
  readonly running: boolean;
  readonly scrollback?: string | undefined;
}

export type DaemonGitAction = "pull" | "stage" | "commit" | "push" | "checkout";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStr(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

function readNum(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.length > 0) {
      const parsed = Date.parse(v);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

export function classifySessionShelf(
  status: string,
  pendingApprovalCount: number,
): SessionAttentionShelf {
  const s = status.toLowerCase();
  if (
    pendingApprovalCount > 0 ||
    s.includes("approval") ||
    s.includes("waiting") ||
    s.includes("question") ||
    s.includes("needs_input")
  ) {
    return "needs_input";
  }
  if (s.includes("run") || s.includes("stream") || s.includes("busy") || s.includes("active") || s.includes("think")) {
    return "active";
  }
  return "settled";
}

function normalizeSession(raw: unknown, hostId: string, isExternal = false): DaemonSessionSummary | null {
  if (!isRecord(raw)) return null;
  const id = readStr(raw, "id", "sessionId", "session_id", "catalogId");
  if (!id) return null;
  const status = readStr(raw, "status", "state", "turnState") ?? "idle";
  const pendingApprovalCount =
    typeof raw.pendingApprovalCount === "number"
      ? raw.pendingApprovalCount
      : Array.isArray(raw.pendingApprovals)
        ? raw.pendingApprovals.length
        : 0;
  const harness =
    readStr(raw, "harness", "provider", "source", "agent") ??
    (isExternal ? "external" : "psionic");
  const updatedAtMs =
    readNum(raw, "updatedAtMs", "updated_at_ms", "updatedAt", "createdAtMs", "createdAt") ??
    Date.now();
  return {
    id,
    hostId,
    title: readStr(raw, "title", "name", "summary") ?? `Session ${id.slice(0, 8)}`,
    harness: harness.toLowerCase(),
    model: readStr(raw, "model", "modelId"),
    workspacePath: readStr(raw, "workspacePath", "cwd", "repoRoot", "directory"),
    branch: readStr(raw, "branch", "gitBranch"),
    status,
    shelf: classifySessionShelf(status, pendingApprovalCount),
    pendingApprovalCount,
    updatedAtMs,
    preview: readStr(raw, "lastMessagePreview", "preview", "lastPrompt"),
    catalogId: isExternal ? id : readStr(raw, "catalogId"),
    isExternalCatalog: isExternal,
  };
}

function normalizeLogItem(raw: unknown, index: number): DaemonLogItem | null {
  if (!isRecord(raw)) return null;
  const id = readStr(raw, "id", "eventId", "messageId") ?? `log-${index}`;
  const kind = (readStr(raw, "role", "type", "kind") ?? "assistant").toLowerCase();
  const timestampMs = readNum(raw, "timestampMs", "createdAtMs", "createdAt", "ts") ?? Date.now();

  if (kind.includes("approval") || isRecord(raw.approval)) {
    const a = isRecord(raw.approval) ? raw.approval : raw;
    const approvalId = readStr(a, "approvalId", "id") ?? id;
    return {
      id,
      role: "approval",
      text: readStr(a, "summary", "title", "commandPreview") ?? "Approval requested",
      approval: {
        approvalId,
        kind: readStr(a, "kind", "approvalKind") ?? "tool",
        toolName: readStr(a, "toolName", "tool"),
        title: readStr(a, "title"),
        summary: readStr(a, "summary"),
        commandPreview: readStr(a, "commandPreview", "command"),
        diffPreview: readStr(a, "diffPreview"),
      },
      timestampMs,
    };
  }

  if (kind.includes("tool") || readStr(raw, "toolName", "tool")) {
    const toolStatusRaw = (readStr(raw, "toolStatus", "status") ?? "done").toLowerCase();
    const toolStatus: "running" | "done" | "error" = toolStatusRaw.includes("err") || toolStatusRaw.includes("fail")
      ? "error"
      : toolStatusRaw.includes("run") || toolStatusRaw.includes("pend")
        ? "running"
        : "done";
    return {
      id,
      role: "tool",
      text: readStr(raw, "summary", "text", "content", "title") ?? "",
      toolName: readStr(raw, "toolName", "tool", "name") ?? "tool",
      toolStatus,
      toolInputPreview: readStr(raw, "inputPreview", "command", "path"),
      toolOutputPreview: readStr(raw, "outputPreview", "output"),
      timestampMs,
    };
  }

  const role: DaemonLogItem["role"] =
    kind === "user" ? "user" : kind === "system" ? "system" : "assistant";
  const text =
    readStr(raw, "text", "content", "markdown", "message", "delta") ??
    (Array.isArray(raw.parts)
      ? raw.parts
          .map((p) => (isRecord(p) && typeof p.text === "string" ? p.text : ""))
          .filter(Boolean)
          .join("\n")
      : "");
  if (!text) return null;
  return { id, role, text, timestampMs };
}

async function req<T>(
  hostId: string,
  method: string,
  path: string,
  opts?: { query?: Record<string, string>; body?: unknown; timeoutMs?: number },
): Promise<AuthenticatedRequestResponse<T>> {
  return hostLink.authenticatedRequest<T>(hostId, method, path, opts);
}

export const daemonApi = {
  async listSessions(hostId: string): Promise<DaemonSessionSummary[]> {
    const [liveRes, catalogRes] = await Promise.allSettled([
      req<unknown>(hostId, "GET", "/api/session"),
      req<unknown>(hostId, "GET", "/api/catalog/session"),
    ]);

    if (liveRes.status === "rejected" && catalogRes.status === "rejected") {
      throw liveRes.reason instanceof Error
        ? liveRes.reason
        : new Error(String(liveRes.reason ?? "Host unreachable"));
    }

    const out: DaemonSessionSummary[] = [];
    const seen = new Set<string>();

    if (liveRes.status === "fulfilled" && liveRes.value.status >= 200 && liveRes.value.status < 300) {
      const body = liveRes.value.body;
      const arr = Array.isArray(body)
        ? body
        : isRecord(body) && Array.isArray(body.sessions)
          ? body.sessions
          : [];
      for (const raw of arr) {
        const s = normalizeSession(raw, hostId, false);
        if (s && !seen.has(s.id)) {
          seen.add(s.id);
          out.push(s);
        }
      }
    }

    if (
      catalogRes.status === "fulfilled" &&
      catalogRes.value.status >= 200 &&
      catalogRes.value.status < 300
    ) {
      const body = catalogRes.value.body;
      const arr = Array.isArray(body)
        ? body
        : isRecord(body) && Array.isArray(body.sessions)
          ? body.sessions
          : [];
      for (const raw of arr) {
        const s = normalizeSession(raw, hostId, true);
        if (s && !seen.has(s.id)) {
          seen.add(s.id);
          out.push(s);
        }
      }
    }

    out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return out;
  },

  async createSession(
    hostId: string,
    input: { title?: string; workspacePath?: string; model?: string; permissionMode?: string },
  ): Promise<DaemonSessionSummary> {
    const res = await req<unknown>(hostId, "POST", "/api/session", {
      body: {
        title: input.title,
        cwd: input.workspacePath,
        model: input.model,
        permissionMode: input.permissionMode ?? "bypassPermissions",
      },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Create session failed (HTTP ${res.status})`);
    }
    const body = isRecord(res.body) && isRecord(res.body.session) ? res.body.session : res.body;
    const normalized = normalizeSession(body, hostId, false);
    if (!normalized) {
      throw new Error("Daemon returned malformed session payload");
    }
    return normalized;
  },

  async getSessionLog(hostId: string, sessionId: string): Promise<DaemonLogItem[]> {
    const res = await req<unknown>(
      hostId,
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/log`,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Load session log failed (HTTP ${res.status})`);
    }
    const body = res.body;
    const arr = Array.isArray(body)
      ? body
      : isRecord(body) && Array.isArray(body.entries)
        ? body.entries
        : isRecord(body) && Array.isArray(body.items)
          ? body.items
          : isRecord(body) && Array.isArray(body.messages)
            ? body.messages
            : [];
    const items: DaemonLogItem[] = [];
    for (let i = 0; i < arr.length; i++) {
      const normalized = normalizeLogItem(arr[i], i);
      if (normalized) items.push(normalized);
    }
    return items;
  },

  async sendPrompt(
    hostId: string,
    sessionId: string,
    input: { prompt: string; clientMessageId: string; permissionMode?: string; steer?: boolean },
  ): Promise<boolean> {
    const res = await req<unknown>(
      hostId,
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/prompt`,
      {
        body: {
          prompt: input.prompt,
          clientMessageId: input.clientMessageId,
          permissionMode: input.permissionMode ?? "bypassPermissions",
          steer: input.steer ?? false,
        },
      },
    );
    return res.status >= 200 && res.status < 300;
  },

  async abortSession(hostId: string, sessionId: string): Promise<void> {
    await req<unknown>(hostId, "POST", `/api/session/${encodeURIComponent(sessionId)}/abort`);
  },

  async settleApproval(
    hostId: string,
    sessionId: string,
    approvalId: string,
    decision: "allow" | "allow_always" | "deny",
  ): Promise<boolean> {
    const res = await req<unknown>(
      hostId,
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/approval/${encodeURIComponent(approvalId)}`,
      { body: { decision } },
    );
    return res.status >= 200 && res.status < 300;
  },

  async archiveSessionsBulk(hostId: string, sessionIds: ReadonlyArray<string>): Promise<void> {
    await req<unknown>(hostId, "POST", "/api/session/archive/bulk", {
      body: { sessionIds },
    });
  },

  async getSessionDiff(
    hostId: string,
    sessionId: string,
    scope: "all" | "uncommitted" | "turn" = "all",
  ): Promise<string> {
    const res = await req<unknown>(
      hostId,
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/diff`,
      { query: { scope } },
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Load diff failed (HTTP ${res.status})`);
    }
    if (typeof res.body === "string") return res.body;
    if (isRecord(res.body)) {
      return readStr(res.body, "diff", "patch", "unifiedDiff") ?? "";
    }
    return "";
  },

  async listWorkspaceFiles(
    hostId: string,
    sessionId: string,
    dirPath = "",
  ): Promise<DaemonFileEntry[]> {
    const res = await req<unknown>(
      hostId,
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/fs/list`,
      { query: dirPath ? { path: dirPath } : undefined },
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`List files failed (HTTP ${res.status})`);
    }
    const body = res.body;
    const arr = Array.isArray(body)
      ? body
      : isRecord(body) && Array.isArray(body.entries)
        ? body.entries
        : isRecord(body) && Array.isArray(body.files)
          ? body.files
          : [];
    const entries: DaemonFileEntry[] = [];
    for (const raw of arr) {
      if (!isRecord(raw)) continue;
      const p = readStr(raw, "path", "relPath", "name");
      if (!p) continue;
      const name = readStr(raw, "name") ?? p.split("/").pop() ?? p;
      const isDir =
        raw.kind === "dir" ||
        raw.type === "dir" ||
        raw.type === "directory" ||
        raw.isDirectory === true;
      entries.push({
        name,
        path: p,
        kind: isDir ? "dir" : "file",
        sizeBytes: typeof raw.sizeBytes === "number" ? raw.sizeBytes : typeof raw.size === "number" ? raw.size : undefined,
      });
    }
    entries.sort((a, b) =>
      a.kind !== b.kind ? (a.kind === "dir" ? -1 : 1) : a.name.localeCompare(b.name),
    );
    return entries;
  },

  async readWorkspaceFile(
    hostId: string,
    sessionId: string,
    filePath: string,
  ): Promise<string> {
    const res = await req<unknown>(
      hostId,
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/fs/read`,
      { query: { path: filePath } },
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Read file failed (HTTP ${res.status})`);
    }
    if (typeof res.body === "string") return res.body;
    if (isRecord(res.body)) {
      return readStr(res.body, "content", "text") ?? "";
    }
    return "";
  },

  async getGitStatus(hostId: string, sessionId: string): Promise<DaemonGitStatus> {
    const res = await req<unknown>(
      hostId,
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/git/status`,
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Git status failed (HTTP ${res.status})`);
    }
    const body = isRecord(res.body) ? res.body : {};
    const rawChanges = Array.isArray(body.changes)
      ? body.changes
      : Array.isArray(body.files)
        ? body.files
        : [];
    const changes: DaemonGitFileChange[] = [];
    for (const c of rawChanges) {
      if (!isRecord(c)) continue;
      const p = readStr(c, "path", "file");
      if (!p) continue;
      changes.push({
        path: p,
        status: readStr(c, "status", "code", "xy") ?? "M",
        staged: c.staged === true,
      });
    }
    return {
      branch: readStr(body, "branch", "head") ?? "main",
      ahead: typeof body.ahead === "number" ? body.ahead : 0,
      behind: typeof body.behind === "number" ? body.behind : 0,
      clean: body.clean === true || changes.length === 0,
      changes,
      lastCommitSubject: readStr(body, "lastCommitSubject", "headSubject"),
    };
  },

  async runGitAction(
    hostId: string,
    sessionId: string,
    action: DaemonGitAction,
    payload?: Record<string, unknown>,
  ): Promise<string> {
    const res = await req<unknown>(
      hostId,
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/git/${action}`,
      { body: payload ?? {} },
    );
    if (res.status < 200 || res.status >= 300) {
      const msg = isRecord(res.body) ? readStr(res.body, "error", "message") : undefined;
      throw new Error(msg ?? `git ${action} failed (HTTP ${res.status})`);
    }
    if (typeof res.body === "string") return res.body;
    if (isRecord(res.body)) {
      return readStr(res.body, "output", "summary", "message") ?? `git ${action} succeeded`;
    }
    return `git ${action} succeeded`;
  },

  async listPtys(hostId: string, sessionId: string): Promise<DaemonPtySummary[]> {
    const res = await req<unknown>(
      hostId,
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/pty`,
    );
    if (res.status < 200 || res.status >= 300) {
      return [];
    }
    const body = res.body;
    const arr = Array.isArray(body)
      ? body
      : isRecord(body) && Array.isArray(body.ptys)
        ? body.ptys
        : [];
    const out: DaemonPtySummary[] = [];
    for (const raw of arr) {
      if (!isRecord(raw)) continue;
      const ptyId = readStr(raw, "ptyId", "id");
      if (!ptyId) continue;
      out.push({
        ptyId,
        title: readStr(raw, "title", "shell", "command") ?? `pty-${ptyId.slice(0, 6)}`,
        cols: typeof raw.cols === "number" ? raw.cols : 80,
        rows: typeof raw.rows === "number" ? raw.rows : 24,
        running: raw.running !== false,
        scrollback: readStr(raw, "scrollback", "buffer"),
      });
    }
    return out;
  },

  async createPty(
    hostId: string,
    sessionId: string,
    cols = 80,
    rows = 24,
  ): Promise<DaemonPtySummary> {
    const res = await req<unknown>(
      hostId,
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/pty`,
      { body: { cols, rows } },
    );
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Create PTY failed (HTTP ${res.status})`);
    }
    const body = isRecord(res.body) && isRecord(res.body.pty) ? res.body.pty : res.body;
    const obj = isRecord(body) ? body : {};
    return {
      ptyId: readStr(obj, "ptyId", "id") ?? `pty-${Date.now()}`,
      title: readStr(obj, "title", "shell") ?? "zsh",
      cols: typeof obj.cols === "number" ? obj.cols : cols,
      rows: typeof obj.rows === "number" ? obj.rows : rows,
      running: true,
      scrollback: readStr(obj, "scrollback"),
    };
  },

  async sendPtyInput(
    hostId: string,
    sessionId: string,
    ptyId: string,
    data: string,
  ): Promise<void> {
    await req<unknown>(
      hostId,
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(ptyId)}/input`,
      { body: { data } },
    );
  },

  async resizePty(
    hostId: string,
    sessionId: string,
    ptyId: string,
    cols: number,
    rows: number,
  ): Promise<void> {
    await req<unknown>(
      hostId,
      "PATCH",
      `/api/session/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(ptyId)}`,
      { body: { cols, rows } },
    );
  },

  async closePty(hostId: string, sessionId: string, ptyId: string): Promise<void> {
    await req<unknown>(
      hostId,
      "DELETE",
      `/api/session/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(ptyId)}`,
    );
  },

  subscribeEvents(
    hostId: string,
    onEvent: (frame: Record<string, unknown>) => void,
  ): Promise<() => void> {
    return hostLink.subscribeSse(`daemon-events-${hostId}`, hostId, "/api/event", onEvent);
  },
};
