import { useCallback, useRef, useState } from "react";
import {
  type DiscoverSummary,
  type FetchLike,
  McpHttpSession,
  type McpPrompt,
  type McpResource,
  type McpTool,
  type ProbeReport,
  type PromptGetOutcome,
  type ResourceReadOutcome,
  type ToolCallOutcome,
  type WireLogEntry,
  probeEndpoint,
} from "./mcpClient.ts";

type TabId = "tools" | "resources" | "prompts" | "trace";

export interface AppProps {
  readonly defaultUrl?: string;
  readonly fetchImpl?: FetchLike;
}

export function App({ defaultUrl = "https://openagents.com/mcp", fetchImpl = fetch }: AppProps) {
  const [url, setUrl] = useState(defaultUrl);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [probe, setProbe] = useState<ProbeReport | null>(null);
  const [server, setServer] = useState<DiscoverSummary | null>(null);
  const [tools, setTools] = useState<readonly McpTool[]>([]);
  const [resources, setResources] = useState<readonly McpResource[]>([]);
  const [prompts, setPrompts] = useState<readonly McpPrompt[]>([]);
  const [logs, setLogs] = useState<readonly WireLogEntry[]>([]);

  const [activeTab, setActiveTab] = useState<TabId>("tools");
  const [selectedTool, setSelectedTool] = useState<string>("");
  const [toolArgsJson, setToolArgsJson] = useState("{}");
  const [toolOutput, setToolOutput] = useState<ToolCallOutcome | null>(null);

  const [resourceOutput, setResourceOutput] = useState<ResourceReadOutcome | null>(null);

  const [selectedPrompt, setSelectedPrompt] = useState<string>("");
  const [promptArgsJson, setPromptArgsJson] = useState('{"goal":"Verify MCP 2026-07-28"}');
  const [promptOutput, setPromptOutput] = useState<PromptGetOutcome | null>(null);

  const sessionRef = useRef<McpHttpSession | null>(null);

  const appendLog = useCallback((entry: WireLogEntry) => {
    setLogs((prev) => [entry, ...prev].slice(0, 50));
  }, []);

  const handleProbe = async () => {
    setBusy(true);
    setError(null);
    try {
      const report = await probeEndpoint(url, fetchImpl);
      setProbe(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConnect = async () => {
    setBusy(true);
    setError(null);
    setToolOutput(null);
    setResourceOutput(null);
    setPromptOutput(null);
    try {
      const session = new McpHttpSession({ url, token, fetchImpl, onLog: appendLog });
      sessionRef.current = session;
      const summary = await session.discover();
      setServer(summary);

      const [nextTools, nextResources, nextPrompts] = await Promise.all([
        session.listTools().catch(() => [] as readonly McpTool[]),
        session.listResources().catch(() => [] as readonly McpResource[]),
        session.listPrompts().catch(() => [] as readonly McpPrompt[]),
      ]);
      setTools(nextTools);
      setResources(nextResources);
      setPrompts(nextPrompts);
      if (nextTools[0]) setSelectedTool(nextTools[0].name);
      if (nextPrompts[0]) setSelectedPrompt(nextPrompts[0].name);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCallTool = async () => {
    const session = sessionRef.current;
    if (!session || !selectedTool) return;
    setBusy(true);
    setError(null);
    try {
      const parsedArgs = toolArgsJson.trim() ? (JSON.parse(toolArgsJson) as Record<string, unknown>) : {};
      const out = await session.callTool(selectedTool, parsedArgs);
      setToolOutput(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReadResource = async (uri: string) => {
    const session = sessionRef.current;
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      const out = await session.readResource(uri);
      setResourceOutput(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGetPrompt = async () => {
    const session = sessionRef.current;
    if (!session || !selectedPrompt) return;
    setBusy(true);
    setError(null);
    try {
      const parsedArgs = promptArgsJson.trim()
        ? (JSON.parse(promptArgsJson) as Record<string, string>)
        : {};
      const out = await session.getPrompt(selectedPrompt, parsedArgs);
      setPromptOutput(out);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="oa-shell">
      <header className="oa-header">
        <div>
          <h1>OpenAgents MCP 2026-07-28 Workbench</h1>
          <p className="oa-subtitle">
            React 19 example consuming OpenAgents Streamable HTTP &amp; OAuth 2.1 endpoints
          </p>
        </div>
        {server && (
          <div className="oa-server-pill" data-testid="server-banner">
            {server.serverName}/{server.serverVersion} ({server.mode})
          </div>
        )}
      </header>

      <section className="oa-panel oa-controls">
        <label className="oa-field">
          <span>MCP Endpoint URL</span>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://openagents.com/mcp"
            aria-label="MCP Endpoint URL"
          />
        </label>
        <label className="oa-field">
          <span>Bearer Token (optional for local / probe)</span>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="oa_..."
            aria-label="Bearer Token"
          />
        </label>
        <div className="oa-actions">
          <button type="button" onClick={handleProbe} disabled={busy}>
            Probe Endpoint
          </button>
          <button type="button" className="oa-primary" onClick={handleConnect} disabled={busy}>
            Connect &amp; Discover
          </button>
        </div>
      </section>

      {error && (
        <div className="oa-error" role="alert">
          {error}
        </div>
      )}

      {probe && (
        <section className="oa-panel" data-testid="probe-panel">
          <h2>OAuth 2.1 &amp; Stateless Protocol Probe</h2>
          <ul className="oa-check-list">
            {probe.checks.map((c) => (
              <li key={c.id} className={c.ok ? "oa-ok" : "oa-fail"}>
                <strong>{c.ok ? "PASS" : "FAIL"}</strong> — {c.label}
                <span className="oa-detail">{c.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {server && (
        <section className="oa-panel">
          <nav className="oa-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "tools"}
              onClick={() => setActiveTab("tools")}
            >
              Tools ({tools.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "resources"}
              onClick={() => setActiveTab("resources")}
            >
              Resources ({resources.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "prompts"}
              onClick={() => setActiveTab("prompts")}
            >
              Prompts ({prompts.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "trace"}
              onClick={() => setActiveTab("trace")}
            >
              Wire Trace ({logs.length})
            </button>
          </nav>

          {activeTab === "tools" && (
            <div className="oa-split">
              <ul className="oa-list">
                {tools.map((t) => (
                  <li key={t.name}>
                    <button
                      type="button"
                      className={selectedTool === t.name ? "oa-item-active" : "oa-item"}
                      onClick={() => setSelectedTool(t.name)}
                    >
                      <span className="oa-mono">{t.name}</span>
                      {t.description && <small>{t.description}</small>}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="oa-workbench">
                <label className="oa-field">
                  <span>Arguments JSON for {selectedTool || "(select a tool)"}</span>
                  <textarea
                    rows={5}
                    value={toolArgsJson}
                    onChange={(e) => setToolArgsJson(e.target.value)}
                    aria-label="Tool Arguments JSON"
                  />
                </label>
                <button
                  type="button"
                  className="oa-primary"
                  onClick={handleCallTool}
                  disabled={busy || !selectedTool}
                >
                  Invoke Tool
                </button>
                {toolOutput && (
                  <pre className="oa-output" data-testid="tool-output">
                    {toolOutput.text}
                  </pre>
                )}
              </div>
            </div>
          )}

          {activeTab === "resources" && (
            <div className="oa-split">
              <ul className="oa-list">
                {resources.map((r) => (
                  <li key={r.uri}>
                    <button
                      type="button"
                      className={resourceOutput?.uri === r.uri ? "oa-item-active" : "oa-item"}
                      onClick={() => handleReadResource(r.uri)}
                    >
                      <span className="oa-mono">{r.uri}</span>
                      <small>{r.description ?? r.name}</small>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="oa-workbench">
                {resourceOutput ? (
                  <>
                    <div className="oa-meta" data-testid="resource-cache-meta">
                      {resourceOutput.uri} — cache: {resourceOutput.cacheHit ? "HIT" : "MISS"}
                      {resourceOutput.ttlMs ? ` (ttlMs=${resourceOutput.ttlMs})` : ""}
                    </div>
                    <pre className="oa-output" data-testid="resource-output">
                      {resourceOutput.text}
                    </pre>
                  </>
                ) : (
                  <p className="oa-muted">Select a resource to read via resources/read.</p>
                )}
              </div>
            </div>
          )}

          {activeTab === "prompts" && (
            <div className="oa-split">
              <ul className="oa-list">
                {prompts.map((p) => (
                  <li key={p.name}>
                    <button
                      type="button"
                      className={selectedPrompt === p.name ? "oa-item-active" : "oa-item"}
                      onClick={() => setSelectedPrompt(p.name)}
                    >
                      <span className="oa-mono">{p.name}</span>
                      {p.description && <small>{p.description}</small>}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="oa-workbench">
                <label className="oa-field">
                  <span>Prompt Arguments JSON for {selectedPrompt || "(select a prompt)"}</span>
                  <textarea
                    rows={4}
                    value={promptArgsJson}
                    onChange={(e) => setPromptArgsJson(e.target.value)}
                    aria-label="Prompt Arguments JSON"
                  />
                </label>
                <button
                  type="button"
                  className="oa-primary"
                  onClick={handleGetPrompt}
                  disabled={busy || !selectedPrompt}
                >
                  Fetch Prompt
                </button>
                {promptOutput && (
                  <pre className="oa-output" data-testid="prompt-output">
                    {JSON.stringify(promptOutput.messages, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          )}

          {activeTab === "trace" && (
            <ul className="oa-check-list">
              {logs.map((entry) => (
                <li key={entry.id} className={entry.ok ? "oa-ok" : "oa-fail"}>
                  <span className="oa-mono">
                    #{entry.id} {entry.method}
                  </span>{" "}
                  — {entry.summary} ({entry.durationMs}ms)
                  <span className="oa-detail oa-mono">traceparent={entry.traceparent}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </main>
  );
}
