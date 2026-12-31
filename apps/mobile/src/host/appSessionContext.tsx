import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
} from "react";
import { RegistryContext, useAtom, useAtomSet } from "@effect/atom-react";
import { createMemoryPlatformBridge, type PlatformBridge } from "@openagentsinc/app-contracts";
import {
  createMobileSessionAtomRuntime,
  makePlatformBridgeLayer,
  mobileCapabilitiesAtom,
  mobileConnectingAtom,
  mobileHealthAtom,
  mobileHostAtom,
  mobilePinnedIdsAtom,
  mobileRefreshingAtom,
  mobileSavedHostsAtom,
  mobileSessionsAtom,
  mobileStatusNoteAtom,
  removeMobileSession,
  upsertMobileSession,
} from "@openagentsinc/client-runtime";
import { OABridge } from "app-oabridge";
import { OAExtensions } from "app-oaextensions";
import { OAHostLink } from "app-oahostlink";
import { OALocalAI } from "app-oalocalai";
import { OAPush } from "app-oapush";
import { OASparkWallet } from "app-oasparkwallet";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  refreshSavedCloudAccount,
  type CloudAccountSession,
} from "./cloudAccount.ts";
import { AssistantSyncStore } from "./assistantSync.ts";
import {
  toggleDrawerRoutine,
  type DrawerRoutineItem,
} from "./drawerState.ts";
import {
  hydrateAllMobileAtomsEffect,
  mobileCloudAccountAtom,
  mobilePrefsAtom,
  mobileRoutinesAtom,
} from "./mobileSessionStore.ts";
import {
  autoConnectHost,
  createHostSession,
  deleteHostSession,
  fetchHostHealth,
  fetchHostSessions,
  fetchPsionicHostCapabilities,
  parsePairingQrPayload,
  redeemPairingCode,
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
  savePsionicPrefs,
  type PsionicMobilePrefs,
} from "./psionicPrefs.ts";
import { setNativePushBridge } from "./pushNotifications.ts";
import { setNativeSparkWalletBridge } from "./sparkWallet.ts";
import {
  getLastBackgroundDurationMs,
  raceRoutesOnForegroundWake,
  setNativeHostLink,
} from "./sseStream.ts";

export {
  hydrateAllMobileAtomsEffect,
  mobileCloudAccountAtom,
  mobilePrefsAtom,
  mobileRoutinesAtom,
};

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

function resolveMobilePlatformBridge(explicit?: PlatformBridge | null): PlatformBridge {
  if (explicit) return explicit;
  try {
    if (
      OABridge &&
      typeof OABridge.getSecureItem === "function" &&
      typeof OABridge.setSecureItem === "function"
    ) {
      return OABridge;
    }
  } catch {
    // Outside native Nitro runtime (e.g. Vitest).
  }
  return createMemoryPlatformBridge("OpenAgents Mobile");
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
      readonly agentId?: string;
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

export interface AppSessionProviderProps {
  readonly children: ReactNode;
  /** Optional explicit `PlatformBridge` injected into the Effect `PlatformBridgeService` Layer. */
  readonly bridge?: PlatformBridge;
  /** Optional explicit Effect `AtomRegistry` (defaults to an isolated registry per provider). */
  readonly registry?: AtomRegistry.AtomRegistry;
}

function AppSessionProviderInner(props: {
  readonly children: ReactNode;
  readonly bridge: PlatformBridge;
  readonly registry: AtomRegistry.AtomRegistry;
}) {
  const bridgeLayer = useMemo(() => makePlatformBridgeLayer(props.bridge), [props.bridge]);
  const sessionAtoms = useMemo(
    () => createMobileSessionAtomRuntime(bridgeLayer),
    [bridgeLayer],
  );

  // Bind every session field directly to `@openagentsinc/client-runtime` Effect Atoms.
  const [connecting, setConnecting] = useAtom(mobileConnectingAtom);
  const [refreshing, setRefreshing] = useAtom(mobileRefreshingAtom);
  const [host, setHost] = useAtom(mobileHostAtom);
  const [savedHosts] = useAtom(mobileSavedHostsAtom);
  const [health, setHealth] = useAtom(mobileHealthAtom);
  const [capabilities, setCapabilities] = useAtom(mobileCapabilitiesAtom);
  const [sessions, setSessions] = useAtom(mobileSessionsAtom);
  const [pinnedIds] = useAtom(mobilePinnedIdsAtom);
  const [statusNote, setStatusNote] = useAtom(mobileStatusNoteAtom);
  const [prefs, setPrefs] = useAtom(mobilePrefsAtom);
  const [routines, setRoutines] = useAtom(mobileRoutinesAtom);
  const [cloudAccount, setCloudAccount] = useAtom(mobileCloudAccountAtom);

  // Effect `Atom.runtime` action dispatchers backed by `PlatformBridgeService` Layer.
  const triggerSyncSavedHosts = useAtomSet(sessionAtoms.syncSavedHostsFn);
  const triggerTogglePin = useAtomSet(sessionAtoms.togglePinFn);
  const triggerDisconnectHost = useAtomSet(sessionAtoms.disconnectHostFn);

  const syncCatalog = useCallback(() => {
    triggerSyncSavedHosts(undefined);
  }, [triggerSyncSavedHosts]);

  const refreshCloudAccount = useCallback(async () => {
    const res = await refreshSavedCloudAccount();
    if (res.ok && res.session) {
      setCloudAccount(res.session);
    }
  }, [setCloudAccount]);

  const togglePin = useCallback(
    (sessionId: string) => {
      triggerTogglePin(sessionId);
    },
    [triggerTogglePin],
  );

  const syncDrawerRoutinesFromHost = useCallback(
    async (targetHost: PairedHostRecord | null) => {
      if (!targetHost) return;
      try {
        const store = new AssistantSyncStore({ host: targetHost });
        const synced = await store.sync();
        if (!synced.ok) return;
        const active = synced.state.routines.filter((r) => !r.deletedAt);
        if (active.length === 0) return;
        const mapped: DrawerRoutineItem[] = active.map((r) => ({
          id: r.id,
          title: r.title,
          scheduleLabel: r.cronExpression,
          nextRunLabel: r.nextRunAt
            ? new Date(r.nextRunAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
            : r.enabled
              ? "Scheduled"
              : "Paused",
          enabled: r.enabled,
          sessionId: "autopilot-main",
          cronExpression: r.cronExpression,
          gateCommand: r.gateCommand,
        }));
        setRoutines(mapped);
      } catch {
        // Non-fatal; keep cached Drawer routines.
      }
    },
    [setRoutines],
  );

  const toggleRoutine = useCallback(
    (routineId: string, nextEnabled: boolean) => {
      setRoutines((prev) => toggleDrawerRoutine(routineId, prev, props.bridge));
      if (host) {
        const store = new AssistantSyncStore({ host });
        void store.toggleAndSyncRoutine(routineId, nextEnabled).then(() => {
          void syncDrawerRoutinesFromHost(host);
        });
      }
    },
    [host, props.bridge, setRoutines, syncDrawerRoutinesFromHost],
  );

  const updatePrefs = useCallback(
    (patch: Partial<PsionicMobilePrefs>) => {
      setPrefs((prev) => {
        const next: PsionicMobilePrefs = { ...prev, ...patch };
        savePsionicPrefs(next, props.bridge);
        return next;
      });
    },
    [props.bridge, setPrefs],
  );

  const upsertSession = useCallback(
    (updated: RemoteSessionSummary) => {
      setSessions((prev) => upsertMobileSession(prev, updated));
    },
    [setSessions],
  );

  const refreshCapabilities = useCallback(async () => {
    if (!host) return;
    const caps = await fetchPsionicHostCapabilities(host);
    setCapabilities(caps);
  }, [host, setCapabilities]);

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
        void syncDrawerRoutinesFromHost(result.host);
      } else {
        setHost(null);
        setHealth(null);
        setCapabilities(null);
        setSessions([]);
        setStatusNote(result.error ?? "Not connected");
      }
      setConnecting(false);
    },
    [setCapabilities, setConnecting, setHealth, setHost, setSessions, setStatusNote, syncCatalog],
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
      void syncDrawerRoutinesFromHost(host);
      setStatusNote(`Live · ${nextHealth.rttMs} ms`);
    } else {
      setRefreshing(false);
      await runConnect();
      return;
    }
    setRefreshing(false);
  }, [host, runConnect, setCapabilities, setHealth, setRefreshing, setSessions, setStatusNote]);

  const pairManualOrQr = useCallback(
    async (
      urlOrPayload: string,
      code: string,
      expectedHostPublicKey?: string,
      candidateUrls?: ReadonlyArray<string>,
    ): Promise<boolean> => {
      const parsed = parsePairingQrPayload(urlOrPayload);
      const effectiveUrl = parsed?.url || urlOrPayload;
      const effectiveUrls =
        candidateUrls && candidateUrls.length > 0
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
      return props.registry.get(mobileSavedHostsAtom).length > 0;
    },
    [
      props.registry,
      runConnect,
      setCapabilities,
      setConnecting,
      setHealth,
      setHost,
      setSessions,
      setStatusNote,
      syncCatalog,
    ],
  );

  const disconnectHost = useCallback(
    (serverId: string) => {
      triggerDisconnectHost(serverId);
    },
    [triggerDisconnectHost],
  );

  const createAndOpenChat = useCallback(
    async (
      opts: {
        readonly title?: string;
        readonly agentId?: string;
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
        ...(opts.agentId ? { agentId: opts.agentId } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        permissionMode: opts.permissionMode ?? "bypassPermissions",
        ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
        ...(opts.executionStrategy ? { executionStrategy: opts.executionStrategy } : {}),
      });
      if (res.ok) {
        const next = res.session;
        setSessions((prev) => upsertMobileSession(prev, next));
        onCreated(next);
        return null;
      }
      return res.error;
    },
    [host, setSessions],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      if (!host) return;
      setSessions((prev) => removeMobileSession(prev, sessionId));
      await deleteHostSession(host, sessionId);
      void runRefresh();
    },
    [host, runRefresh, setSessions],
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
      props.bridge.setOnForeground(() => {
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
      props.bridge.setOnBackground(() => {
        drainLocalAiOnBackground(MAX_BACKGROUND_GPU_DRAIN_MS);
      });
      return () => {
        props.bridge.setOnForeground(undefined);
        props.bridge.setOnBackground(undefined);
      };
    } catch {
      return undefined;
    }
  }, [host, props.bridge, runRefresh, setHost]);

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
      setCloudAccount,
      setRoutines,
      statusNote,
      togglePin,
      toggleRoutine,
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

export function AppSessionProvider(props: AppSessionProviderProps) {
  registerNativeNitroBridges();

  const resolvedBridge = useMemo(
    () => resolveMobilePlatformBridge(props.bridge),
    [props.bridge],
  );

  const atomRegistry = useMemo(() => {
    const reg = props.registry ?? AtomRegistry.make();
    Effect.runSync(
      hydrateAllMobileAtomsEffect(reg).pipe(
        Effect.provide(makePlatformBridgeLayer(resolvedBridge)),
      ),
    );
    return reg;
  }, [props.registry, resolvedBridge]);

  return (
    <RegistryContext.Provider value={atomRegistry}>
      <AppSessionProviderInner bridge={resolvedBridge} registry={atomRegistry}>
        {props.children}
      </AppSessionProviderInner>
    </RegistryContext.Provider>
  );
}
