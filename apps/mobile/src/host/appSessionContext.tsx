import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { OABridge } from "app-oabridge";
import { OAExtensions } from "app-oaextensions";
import { OAHostLink } from "app-oahostlink";
import { OALocalAI } from "app-oalocalai";
import { OAPush } from "app-oapush";
import { OASparkWallet } from "app-oasparkwallet";
import {
  loadCloudAccount,
  refreshSavedCloudAccount,
  type CloudAccountSession,
} from "./cloudAccount.ts";
import {
  loadDrawerRoutines,
  toggleDrawerRoutine,
  type DrawerRoutineItem,
} from "./drawerState.ts";
import {
  autoConnectHost,
  createHostSession,
  deleteHostSession,
  fetchHostHealth,
  fetchHostSessions,
  fetchPsionicHostCapabilities,
  loadHostCatalog,
  parsePairingQrPayload,
  redeemPairingCode,
  removeHostFromCatalog,
  type HostHealth,
  type PairedHostRecord,
  type PsionicHostCapabilities,
  type RemoteSessionSummary,
} from "./hostClient.ts";
import {
  drainLocalAiOnBackground,
  MAX_BACKGROUND_GPU_DRAIN_MS,
  registerOALocalAIBridge,
  resumeLocalAiOnForeground,
} from "./localAi.ts";
import {
  consumePendingShareHandoff,
  publishSiriSnapshot,
  setOAExtensionsBridge,
} from "./osExtensions.ts";
import {
  loadPsionicPrefs,
  savePsionicPrefs,
  type PsionicMobilePrefs,
} from "./psionicPrefs.ts";
import { setNativePushBridge } from "./pushNotifications.ts";
import { loadPinnedSessionIds, togglePinSession } from "./sessionTriage.ts";
import { setNativeSparkWalletBridge } from "./sparkWallet.ts";
import {
  getLastBackgroundDurationMs,
  raceRoutesOnForegroundWake,
  setNativeHostLink,
} from "./sseStream.ts";

// Register native Nitro bridges once at startup (safe no-op outside native runtime).
let bridgesRegistered = false;
export function registerNativeNitroBridges(): void {
  if (bridgesRegistered) return;
  bridgesRegistered = true;
  try {
    setNativeHostLink(OAHostLink);
  } catch {
    // ignore
  }
  try {
    setNativePushBridge(OAPush);
  } catch {
    // ignore
  }
  try {
    setOAExtensionsBridge(OAExtensions);
  } catch {
    // ignore
  }
  try {
    registerOALocalAIBridge(new OALocalAI());
  } catch {
    // ignore
  }
  try {
    setNativeSparkWalletBridge(OASparkWallet);
  } catch {
    // ignore
  }
}

const HOME_SESSION_LIMIT = 50;

export interface AppSessionContextValue {
  readonly connecting: boolean;
  readonly refreshing: boolean;
  readonly host: PairedHostRecord | null;
  readonly savedHosts: ReadonlyArray<PairedHostRecord>;
  readonly health: HostHealth | null;
  readonly capabilities: PsionicHostCapabilities | null;
  readonly prefs: PsionicMobilePrefs;
  readonly sessions: ReadonlyArray<RemoteSessionSummary>;
  readonly pinnedIds: ReadonlySet<string>;
  readonly routines: ReadonlyArray<DrawerRoutineItem>;
  readonly cloudAccount: CloudAccountSession | null;
  readonly statusNote: string;
  readonly runConnect: (overrideUrl?: string, preferredServerId?: string) => Promise<void>;
  readonly runRefresh: () => Promise<void>;
  readonly refreshCapabilities: () => Promise<void>;
  readonly refreshCloudAccount: () => Promise<void>;
  readonly updateCloudAccount: (next: CloudAccountSession | null) => void;
  readonly togglePin: (sessionId: string) => void;
  readonly toggleRoutine: (routineId: string, nextEnabled: boolean) => void;
  readonly setRoutines: (next: ReadonlyArray<DrawerRoutineItem>) => void;
  readonly updatePrefs: (patch: Partial<PsionicMobilePrefs>) => void;
  readonly upsertSession: (session: RemoteSessionSummary) => void;
  readonly pairManualOrQr: (
    urlOrPayload: string,
    code: string,
    expectedHostPublicKey?: string,
    candidateUrls?: ReadonlyArray<string>,
  ) => Promise<boolean>;
  readonly disconnectHost: (serverId: string) => void;
  readonly createAndOpenChat: (
    opts: {
      readonly title?: string;
      readonly model?: string;
      readonly cwd?: string;
      readonly permissionMode?: string;
      readonly reasoningEffort?: string;
      readonly executionStrategy?: "kv-append" | "zeratul-crafted";
    },
    onCreated: (session: RemoteSessionSummary) => void,
  ) => Promise<string | null>;
  readonly deleteSession: (sessionId: string) => Promise<void>;
}

const AppSessionContext = createContext<AppSessionContextValue | null>(null);

export function useAppSessions(): AppSessionContextValue {
  const ctx = useContext(AppSessionContext);
  if (!ctx) throw new Error("AppSessionContext missing");
  return ctx;
}

export function AppSessionProvider(props: { readonly children: ReactNode }) {
  registerNativeNitroBridges();

  const [connecting, setConnecting] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [host, setHost] = useState<PairedHostRecord | null>(null);
  const [savedHosts, setSavedHosts] = useState<ReadonlyArray<PairedHostRecord>>(
    () => loadHostCatalog().hosts,
  );
  const [health, setHealth] = useState<HostHealth | null>(null);
  const [capabilities, setCapabilities] = useState<PsionicHostCapabilities | null>(null);
  const [prefs, setPrefs] = useState<PsionicMobilePrefs>(() => loadPsionicPrefs());
  const [sessions, setSessions] = useState<ReadonlyArray<RemoteSessionSummary>>([]);
  const [pinnedIds, setPinnedIds] = useState<ReadonlySet<string>>(() => loadPinnedSessionIds());
  const [routines, setRoutines] = useState<ReadonlyArray<DrawerRoutineItem>>(() =>
    loadDrawerRoutines(),
  );
  const [cloudAccount, setCloudAccount] = useState<CloudAccountSession | null>(() =>
    loadCloudAccount(),
  );
  const [statusNote, setStatusNote] = useState("Searching Tailscale & LAN for your Mac...");

  const syncCatalog = useCallback(() => {
    setSavedHosts(loadHostCatalog().hosts);
  }, []);

  const refreshCloudAccount = useCallback(async () => {
    const res = await refreshSavedCloudAccount();
    if (res.ok && res.session) {
      setCloudAccount(res.session);
    }
  }, []);

  const togglePin = useCallback((sessionId: string) => {
    const res = togglePinSession(sessionId);
    setPinnedIds(res.pinnedIds);
  }, []);

  const toggleRoutine = useCallback((routineId: string, _nextEnabled: boolean) => {
    setRoutines((prev) => toggleDrawerRoutine(routineId, prev));
  }, []);

  const updatePrefs = useCallback((patch: Partial<PsionicMobilePrefs>) => {
    setPrefs((prev) => {
      const next: PsionicMobilePrefs = { ...prev, ...patch };
      savePsionicPrefs(next);
      return next;
    });
  }, []);

  const upsertSession = useCallback((updated: RemoteSessionSummary) => {
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === updated.id);
      if (!exists) return [updated, ...prev];
      return prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s));
    });
  }, []);

  const refreshCapabilities = useCallback(async () => {
    if (!host) return;
    const caps = await fetchPsionicHostCapabilities(host);
    setCapabilities(caps);
  }, [host]);

  const runConnect = useCallback(
    async (overrideUrl?: string, preferredServerId?: string) => {
      setConnecting(true);
      setStatusNote(
        overrideUrl ? `Connecting to ${overrideUrl}...` : "Connecting over Tailscale & LAN...",
      );
      const result = await autoConnectHost(overrideUrl, preferredServerId);
      syncCatalog();
      if (result.ok && result.host) {
        setHost(result.host);
        setHealth(result.health ?? null);
        setStatusNote(`Connected via ${result.host.activeKind.toUpperCase()}`);
        const [list, caps] = await Promise.all([
          fetchHostSessions(result.host, HOME_SESSION_LIMIT),
          fetchPsionicHostCapabilities(result.host),
        ]);
        setSessions(list);
        setCapabilities(caps);
      } else {
        setHost(null);
        setHealth(null);
        setCapabilities(null);
        setSessions([]);
        setStatusNote(result.error ?? "Not connected");
      }
      setConnecting(false);
    },
    [syncCatalog],
  );

  const runRefresh = useCallback(async () => {
    if (!host) {
      await runConnect();
      return;
    }
    setRefreshing(true);
    const nextHealth = await fetchHostHealth(host);
    if (nextHealth) {
      setHealth(nextHealth);
      const [list, caps] = await Promise.all([
        fetchHostSessions(host, HOME_SESSION_LIMIT),
        fetchPsionicHostCapabilities(host),
      ]);
      setSessions(list);
      setCapabilities(caps);
      setStatusNote(`Live · ${nextHealth.rttMs} ms`);
    } else {
      setRefreshing(false);
      await runConnect();
      return;
    }
    setRefreshing(false);
  }, [host, runConnect]);

  const pairManualOrQr = useCallback(
    async (
      urlOrPayload: string,
      code: string,
      expectedHostPublicKey?: string,
      candidateUrls?: ReadonlyArray<string>,
    ): Promise<boolean> => {
      const parsed = parsePairingQrPayload(urlOrPayload);
      const effectiveUrl = parsed?.url || urlOrPayload;
      const effectiveUrls = candidateUrls && candidateUrls.length > 0
        ? candidateUrls
        : parsed?.urls && parsed.urls.length > 0
          ? parsed.urls
          : [effectiveUrl];
      const effectiveCode = code.trim() || parsed?.code || "";
      const effectivePubkey = expectedHostPublicKey?.trim() || parsed?.hostPublicKey;

      setConnecting(true);
      if (effectiveCode.length > 0) {
        setStatusNote("Redeeming pairing code...");
        const res = await redeemPairingCode(effectiveUrls, effectiveCode, effectivePubkey);
        syncCatalog();
        if (res.ok) {
          setHost(res.host);
          const [nextHealth, list, caps] = await Promise.all([
            fetchHostHealth(res.host),
            fetchHostSessions(res.host, HOME_SESSION_LIMIT),
            fetchPsionicHostCapabilities(res.host),
          ]);
          setHealth(nextHealth);
          setSessions(list);
          setCapabilities(caps);
          setStatusNote(`Paired with ${res.host.hostName}`);
          setConnecting(false);
          return true;
        }
        setStatusNote(res.error);
        setConnecting(false);
        return false;
      }
      await runConnect(effectiveUrl);
      return loadHostCatalog().hosts.length > 0;
    },
    [runConnect, syncCatalog],
  );

  const disconnectHost = useCallback((serverId: string) => {
    const nextCatalog = removeHostFromCatalog(serverId);
    setSavedHosts(nextCatalog.hosts);
    setHost(null);
    setHealth(null);
    setCapabilities(null);
    setSessions([]);
    setStatusNote("Disconnected");
  }, []);

  const createAndOpenChat = useCallback(
    async (
      opts: {
        readonly title?: string;
        readonly model?: string;
        readonly cwd?: string;
        readonly permissionMode?: string;
        readonly reasoningEffort?: string;
        readonly executionStrategy?: "kv-append" | "zeratul-crafted";
      },
      onCreated: (session: RemoteSessionSummary) => void,
    ): Promise<string | null> => {
      if (!host) return "Not connected to a host.";
      const res = await createHostSession(host, {
        title: opts.title?.trim() || "New Chat",
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        permissionMode: opts.permissionMode ?? "bypassPermissions",
        ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
        ...(opts.executionStrategy ? { executionStrategy: opts.executionStrategy } : {}),
      });
      if (res.ok) {
        const next = res.session;
        setSessions((prev) => [next, ...prev.filter((s) => s.id !== next.id)]);
        onCreated(next);
        return null;
      }
      return res.error;
    },
    [host],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      if (!host) return;
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      await deleteHostSession(host, sessionId);
      void runRefresh();
    },
    [host, runRefresh],
  );

  useEffect(() => {
    void runConnect();
    void refreshCloudAccount();
    consumePendingShareHandoff();
  }, [refreshCloudAccount, runConnect]);

  // Publish compact Siri & CoreSpotlight snapshot whenever sessions change.
  useEffect(() => {
    if (!host || sessions.length === 0) return;
    publishSiriSnapshot(
      sessions.map((s) => ({
        id: s.id,
        title: s.title,
        status: s.status,
        cwd: s.cwd,
        model: s.model,
        turns: s.turns,
        updatedAt: s.updatedAt,
        hostName: host.hostName,
      })),
    );
  }, [host, sessions]);

  // Foreground wake route-race (150ms fast-winner) + background GPU drain (<= 150ms).
  useEffect(() => {
    try {
      OABridge.setOnForeground(() => {
        resumeLocalAiOnForeground();
        consumePendingShareHandoff();
        const bgMs = getLastBackgroundDurationMs();
        if (host && bgMs > 3000) {
          void raceRoutesOnForegroundWake(host, bgMs).then((outcome) => {
            if (outcome.switched) {
              setHost(outcome.host);
            }
            void runRefresh();
          });
        } else {
          void runRefresh();
        }
      });
      OABridge.setOnBackground(() => {
        drainLocalAiOnBackground(MAX_BACKGROUND_GPU_DRAIN_MS);
      });
      return () => {
        OABridge.setOnForeground(undefined);
        OABridge.setOnBackground(undefined);
      };
    } catch {
      return undefined;
    }
  }, [host, runRefresh]);

  const ctxValue = useMemo<AppSessionContextValue>(
    () => ({
      connecting,
      refreshing,
      host,
      savedHosts,
      health,
      capabilities,
      prefs,
      sessions,
      pinnedIds,
      routines,
      cloudAccount,
      statusNote,
      runConnect,
      runRefresh,
      refreshCapabilities,
      refreshCloudAccount,
      updateCloudAccount: setCloudAccount,
      togglePin,
      toggleRoutine,
      setRoutines,
      updatePrefs,
      upsertSession,
      pairManualOrQr,
      disconnectHost,
      createAndOpenChat,
      deleteSession,
    }),
    [
      capabilities,
      cloudAccount,
      connecting,
      createAndOpenChat,
      deleteSession,
      disconnectHost,
      health,
      host,
      pairManualOrQr,
      pinnedIds,
      prefs,
      refreshCapabilities,
      refreshCloudAccount,
      refreshing,
      routines,
      runConnect,
      runRefresh,
      savedHosts,
      sessions,
      statusNote,
      togglePin,
      toggleRoutine,
      setRoutines,
      updatePrefs,
      upsertSession,
    ],
  );

  return (
    <AppSessionContext.Provider value={ctxValue}>
      {props.children}
    </AppSessionContext.Provider>
  );
}
