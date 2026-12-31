import { useCallback, useEffect, useMemo, useState } from "react";
import {
  discoverAntigravityEndpoint,
  listAntigravitySessions,
  startAntigravityOAuthLogin,
  submitAntigravityOAuthCode,
  type AntigravityEndpoint,
  type AntigravityExecutionMode,
  type AntigravitySessionSummary,
  type AntigravityStatus,
  type AntigravityTransportKind,
} from "./antigravityClient.ts";
import type { PairedHostRecord } from "./hostClient.ts";
import { triggerHaptic } from "../ui/haptics.ts";

export interface OpenAntigravityThreadParams {
  readonly sessionId: string;
  readonly title?: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly mode?: AntigravityExecutionMode;
  readonly bridgeUrl?: string;
  readonly transport?: AntigravityTransportKind;
  readonly initialPrompt?: string;
}

export function useAntigravityScreenController(options: {
  readonly host: PairedHostRecord | null;
  readonly directBridgeUrl?: string;
  readonly onOpenThread: (params: OpenAntigravityThreadParams) => void;
}) {
  const [endpoint, setEndpoint] = useState<AntigravityEndpoint | null>(null);
  const [status, setStatus] = useState<AntigravityStatus | null>(null);
  const [sessions, setSessions] = useState<ReadonlyArray<AntigravitySessionSummary>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [oauthFlowId, setOauthFlowId] = useState<string | null>(null);
  const [oauthRequiresCode, setOauthRequiresCode] = useState(false);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const disc = await discoverAntigravityEndpoint({
      host: options.host,
      directBridgeUrl: options.directBridgeUrl || null,
    });
    if (!disc.ok || !disc.endpoint) {
      setEndpoint(null);
      setStatus(null);
      setSessions([]);
      setError(disc.error ?? "No Antigravity host found.");
      setLoading(false);
      return;
    }

    setEndpoint(disc.endpoint);
    setStatus(disc.status);
    try {
      const list = await listAntigravitySessions(disc.endpoint, { limit: 80 });
      setSessions(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to list Antigravity conversations.");
    }
    setLoading(false);
  }, [options.directBridgeUrl, options.host]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleStartOAuth = useCallback(async () => {
    if (!endpoint) return;
    setOauthBusy(true);
    const res = await startAntigravityOAuthLogin(endpoint);
    setOauthUrl(res.authorizationUrl);
    setOauthFlowId(res.flowId);
    setOauthRequiresCode(res.requiresCodePaste);
    setOauthNotice(res.message);
    setOauthBusy(false);
  }, [endpoint]);

  const handleSubmitOAuthCode = useCallback(
    async (code: string) => {
      if (!endpoint) return;
      setOauthBusy(true);
      const res = await submitAntigravityOAuthCode(endpoint, code, oauthFlowId);
      setOauthBusy(false);
      if (res.ok) {
        setOauthUrl(null);
        setOauthNotice("Google log-in verified.");
        await loadAll();
      } else {
        setOauthNotice(res.error ?? "Code verification failed.");
      }
    },
    [endpoint, oauthFlowId, loadAll],
  );

  const handleNewChat = useCallback(() => {
    triggerHaptic("light");
    const defaultCwd = sessions[0]?.cwd ?? "";
    options.onOpenThread({
      sessionId: "__new__",
      title: "",
      cwd: defaultCwd,
      model: status?.defaultModel ?? "gemini-4-neon",
      mode: status?.defaultMode ?? "auto",
      bridgeUrl: endpoint?.baseUrl,
      transport: endpoint?.transport,
    });
  }, [endpoint, options, sessions, status]);

  const handleSelectSession = useCallback(
    (session: AntigravitySessionSummary) => {
      triggerHaptic("light");
      options.onOpenThread({
        sessionId: session.sessionId,
        title: session.title,
        cwd: session.cwd,
        model: session.model,
        mode: session.mode,
        bridgeUrl: endpoint?.baseUrl,
        transport: endpoint?.transport,
      });
    },
    [endpoint, options],
  );

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.model.toLowerCase().includes(q),
    );
  }, [sessions, searchQuery]);

  return {
    endpoint,
    status,
    sessions,
    filteredSessions,
    loading,
    error,
    searchQuery,
    setSearchQuery,
    oauthUrl,
    oauthRequiresCode,
    oauthNotice,
    oauthBusy,
    loadAll,
    handleStartOAuth,
    handleSubmitOAuthCode,
    handleNewChat,
    handleSelectSession,
  };
}
