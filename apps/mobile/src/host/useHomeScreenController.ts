import {
  listCloudAgents,
  saveStoredCloudAgentConfig,
} from "@openagentsinc/client-runtime";
import {
  DEFAULT_CLOUD_AGENT_URL,
  resolveRuntimeFetch,
  type CloudAgentConfig,
  type CloudAgentSummary,
} from "@openagentsinc/app-contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import { triggerHaptic } from "../ui/haptics.ts";
import { useAppSessions } from "./appSessionContext.tsx";
import {
  ensureFreshMobileCloudAgentConfig,
  resolveMobileCloudAgentConfig,
} from "./cloudAgentAuth.ts";
import {
  filterHomeCloudAgents,
  filterHomeSessions,
} from "./homeScreenModel.ts";
import {
  parsePairingQrPayload,
  type RemoteSessionSummary,
} from "./hostClient.ts";
import {
  SessionTriageUndoController,
  type PendingTriageAction,
} from "./sessionTriage.ts";

export interface UseHomeScreenControllerOptions {
  readonly onOpenChat: (sessionId: string) => void;
  readonly onNewChat: (initialMode?: "local" | "cloud") => void;
}

export function useHomeScreenController(options: UseHomeScreenControllerOptions) {
  const { onOpenChat, onNewChat } = options;
  const app = useAppSessions();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [pendingTriage, setPendingTriage] = useState<PendingTriageAction | null>(null);
  const [hiddenTriageIds, setHiddenTriageIds] = useState<ReadonlySet<string>>(() => new Set());
  const [cloudConfig, setCloudConfig] = useState<CloudAgentConfig>(() =>
    resolveMobileCloudAgentConfig(app.cloudAccount),
  );
  const [cloudAgents, setCloudAgents] = useState<ReadonlyArray<CloudAgentSummary>>([]);

  useEffect(() => {
    const resolved = resolveMobileCloudAgentConfig(app.cloudAccount);
    setCloudConfig((prev) =>
      prev.url === resolved.url && prev.token === resolved.token ? prev : resolved,
    );
  }, [app.cloudAccount]);

  // Fallback: if not signed in to OpenAgents, pull Cloud Agent config from paired Desktop.
  useEffect(() => {
    if (cloudConfig.token || !app.host) return;
    let cancelled = false;
    const base = app.host.activeUrl.replace(/\/+$/, "");
    void resolveRuntimeFetch()(`${base}/api/cloud-agent/config`, {
      method: "GET",
      headers: { Authorization: `Bearer ${app.host.sessionToken}` },
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as Partial<CloudAgentConfig>;
        if (!cancelled && typeof data.token === "string" && data.token.trim()) {
          const saved = saveStoredCloudAgentConfig({
            url: typeof data.url === "string" && data.url.trim() ? data.url : DEFAULT_CLOUD_AGENT_URL,
            token: data.token.trim(),
          });
          setCloudConfig(saved);
        }
      })
      .catch(() => {
        // Desktop may be offline; ignore silently.
      });
    return () => {
      cancelled = true;
    };
  }, [app.host, cloudConfig.token]);

  useEffect(() => {
    if (!cloudConfig.token) {
      setCloudAgents([]);
      return;
    }
    let cancelled = false;
    const pull = () => {
      void ensureFreshMobileCloudAgentConfig(app.cloudAccount)
        .then((freshCfg) =>
          listCloudAgents(freshCfg).catch(async (err) => {
            if (/401|unauthorized/i.test(err instanceof Error ? err.message : "")) {
              const retried = await ensureFreshMobileCloudAgentConfig(app.cloudAccount, true);
              return listCloudAgents(retried);
            }
            throw err;
          }),
        )
        .then((list) => {
          if (!cancelled) setCloudAgents(list);
        })
        .catch(() => {
          // Keep last known synced Cloud Agents on transient network error.
        });
    };
    pull();
    const timer = setInterval(pull, 10_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [app.cloudAccount, cloudConfig]);

  const triageRef = useRef<SessionTriageUndoController | null>(null);
  if (!triageRef.current) {
    triageRef.current = new SessionTriageUndoController({
      onStateChange: (pending, hidden) => {
        setPendingTriage(pending);
        setHiddenTriageIds(hidden);
      },
    });
  }

  useEffect(() => {
    const ctrl = triageRef.current;
    return () => {
      void ctrl?.flushPendingOnUnmount();
    };
  }, []);

  const filteredSessions = useMemo(
    () => filterHomeSessions(app.sessions, app.pinnedIds, hiddenTriageIds, searchQuery),
    [app.pinnedIds, app.sessions, hiddenTriageIds, searchQuery],
  );

  const filteredCloudAgents = useMemo(
    () => filterHomeCloudAgents(cloudAgents, searchQuery),
    [cloudAgents, searchQuery],
  );

  const handleOpenSession = useCallback(
    (session: RemoteSessionSummary) => {
      triggerHaptic("light");
      onOpenChat(session.id);
    },
    [onOpenChat],
  );

  const handleNewChat = useCallback(() => {
    if (!app.host && !cloudConfig.token) {
      setShowManual(true);
      return;
    }
    triggerHaptic("light");
    onNewChat(app.host ? "local" : "cloud");
  }, [app.host, cloudConfig.token, onNewChat]);

  const handleScanQr = useCallback(async () => {
    try {
      const scanned = await OABridge.scanQrCode();
      if (!scanned) return;
      const parsed = parsePairingQrPayload(scanned);
      if (!parsed) {
        setErrorNotice("QR code did not contain a valid OpenAgents host URL.");
        return;
      }
      setManualUrl(parsed.url);
      setPairingCode(parsed.code);
      setShowManual(true);
      const ok = await app.pairManualOrQr(
        parsed.url,
        parsed.code,
        parsed.hostPublicKey,
        parsed.urls,
      );
      if (ok) {
        setPairingCode("");
        setShowManual(false);
      }
    } catch {
      // Ignore camera cancellation.
    }
  }, [app]);

  const handleManualPair = useCallback(async () => {
    const parsed = parsePairingQrPayload(manualUrl);
    const ok = await app.pairManualOrQr(
      parsed?.url ?? manualUrl,
      pairingCode.trim() || parsed?.code || "",
      parsed?.hostPublicKey,
      parsed?.urls,
    );
    if (ok) {
      setPairingCode("");
      setShowManual(false);
    }
  }, [app, manualUrl, pairingCode]);

  const handleSessionSwipeAction = useCallback(
    (session: RemoteSessionSummary, actionId: string) => {
      if (actionId === "pin" || actionId === "unpin") {
        app.togglePin(session.id);
      } else if (actionId === "archive") {
        triageRef.current?.scheduleArchive(
          { id: session.id, title: session.title || session.id },
          async (ref) => {
            await app.deleteSession(ref.id);
            triageRef.current?.reconcileRemoved(ref.id);
          },
        );
      } else if (actionId === "delete") {
        triageRef.current?.scheduleDelete(
          { id: session.id, title: session.title || session.id },
          async (ref) => {
            await app.deleteSession(ref.id);
            triageRef.current?.reconcileRemoved(ref.id);
          },
        );
      }
    },
    [app],
  );

  const handleUndoTriage = useCallback(() => {
    triageRef.current?.undo();
  }, []);

  return {
    app,
    drawerOpen,
    setDrawerOpen,
    searchQuery,
    setSearchQuery,
    showManual,
    setShowManual,
    manualUrl,
    setManualUrl,
    pairingCode,
    setPairingCode,
    errorNotice,
    pendingTriage,
    cloudConfig,
    cloudAgents,
    filteredSessions,
    filteredCloudAgents,
    handleOpenSession,
    handleNewChat,
    handleScanQr,
    handleManualPair,
    handleSessionSwipeAction,
    handleUndoTriage,
  };
}
