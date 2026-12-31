import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import { OAConnectors } from "app-oaconnectors";
import type { TextInputRef } from "nitro-ui-renderer";
import {
  authorizeConnector,
  countConnectedConnectors,
  DEFAULT_CONNECTOR_CATALOG,
  disconnectConnector,
  fetchCloudConnectors,
  filterConnectors,
  getPhoneConnectorPermission,
  getRecommendedConnectorsForRole,
  hydrateConnectorCatalog,
  loadPhoneConnectorToggles,
  togglePhoneConnector,
  type CloudConnectorRecord,
  type ConnectorCatalogItem,
  type ConnectorCategory,
  type PhoneConnectorKind,
  type PhoneConnectorToggleMap,
  type PhonePermissionStatus,
} from "./connectors.ts";
import {
  authorizeExecutorServer,
  DEFAULT_EXECUTOR_BASE_URL,
  EXECUTOR_OAUTH_CALLBACK_SCHEME,
  EXECUTOR_OAUTH_REDIRECT_URI,
  getDefaultExecutorAuthCoordinator,
  loadExecutorGrants,
  removeExecutorGrant,
  type ExecutorGrantRecord,
} from "./executorAuth.ts";
import {
  fetchExecutorAppUiUrl,
  fetchExecutorInventory,
  loadCustomMcpServers,
  probeCustomMcpServer,
  removeCustomMcpServer,
  saveCustomMcpServer,
  type CustomMcpServerRecord,
  type ExecutorInventoryApp,
} from "./executorClient.ts";
import type { PsionicPluginSnapshot } from "./hostClient.ts";
import { triggerHaptic as safeHaptic } from "../ui/haptics.ts";

const PHONE_KINDS: ReadonlyArray<PhoneConnectorKind> = ["calendar", "reminders", "contacts"];

export function permissionLabel(status: PhonePermissionStatus | undefined): string {
  switch (status) {
    case "granted":
      return "Allowed";
    case "denied":
      return "Denied in Settings";
    case "restricted":
      return "Restricted";
    case "unavailable":
      return "Unavailable";
    default:
      return "Not requested";
  }
}

export function permissionTone(status: PhonePermissionStatus | undefined): "ok" | "warn" | "neutral" {
  if (status === "granted") return "ok";
  if (status === "denied" || status === "restricted") return "warn";
  return "neutral";
}

export interface ConnectAppsControllerInput {
  readonly accessToken?: string | null;
  readonly role?: string | null;
  readonly daemonPlugins?: PsionicPluginSnapshot | null;
  readonly initialCategory?: ConnectorCategory;
  readonly onToggleDaemonPlugin?: (pluginId: string, enabled: boolean) => Promise<void> | void;
  readonly onConnectorsChanged?: (catalog: ReadonlyArray<ConnectorCatalogItem>) => void;
}

export function useConnectAppsController(input: ConnectAppsControllerInput) {
  const searchInputRef = useRef<TextInputRef>(null);
  const executorUrlInputRef = useRef<TextInputRef>(null);
  const mcpUrlInputRef = useRef<TextInputRef>(null);

  const [selectedCategory, setSelectedCategory] = useState<ConnectorCategory>(
    input.initialCategory ?? "All",
  );
  const [connectedOnly, setConnectedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [cloudConnectors, setCloudConnectors] = useState<ReadonlyArray<CloudConnectorRecord>>([]);
  const [phoneToggles, setPhoneToggles] = useState<PhoneConnectorToggleMap>(() =>
    loadPhoneConnectorToggles(),
  );
  const [phonePermissions, setPhonePermissions] = useState<
    Partial<Record<PhoneConnectorKind, PhonePermissionStatus>>
  >({});
  const [localConnectedOverrides, setLocalConnectedOverrides] = useState<Record<string, boolean>>(
    {},
  );

  const [addPanelExpanded, setAddPanelExpanded] = useState(
    input.initialCategory === "Executor & MCP",
  );
  const [addPanelMode, setAddPanelMode] = useState<"executor" | "mcp">("executor");
  const [executorTargetMode, setExecutorTargetMode] = useState<"cloud" | "self_host">("cloud");
  const [executorSelfHostUrl, setExecutorSelfHostUrl] = useState("");
  const [mcpUrlInput, setMcpUrlInput] = useState("");
  const [executorBusy, setExecutorBusy] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [executorGrants, setExecutorGrants] = useState<ReadonlyArray<ExecutorGrantRecord>>(() =>
    loadExecutorGrants(),
  );
  const [executorApps, setExecutorApps] = useState<ReadonlyArray<ExecutorInventoryApp>>([]);
  const [customMcpServers, setCustomMcpServers] = useState<ReadonlyArray<CustomMcpServerRecord>>(
    () => loadCustomMcpServers(),
  );

  const hydrateExecutorInventories = useCallback(
    async (grants: ReadonlyArray<ExecutorGrantRecord>) => {
      if (grants.length === 0) {
        setExecutorApps([]);
        return;
      }
      const coordinator = getDefaultExecutorAuthCoordinator();
      const snapshots = await Promise.allSettled(
        grants.map((grant) => fetchExecutorInventory(grant, { coordinator })),
      );
      const nextApps: ExecutorInventoryApp[] = [];
      for (const res of snapshots) {
        if (res.status === "fulfilled") {
          nextApps.push(...res.value.apps);
        }
      }
      setExecutorApps(nextApps);
    },
    [],
  );

  const refreshLiveState = useCallback(async () => {
    const storedGrants = loadExecutorGrants();
    setExecutorGrants(storedGrants);
    setCustomMcpServers(loadCustomMcpServers());

    const [permEntries, cloudRes] = await Promise.all([
      Promise.all(
        PHONE_KINDS.map(
          async (kind) => [kind, await getPhoneConnectorPermission(kind, OAConnectors)] as const,
        ),
      ),
      fetchCloudConnectors({ accessToken: input.accessToken }),
      hydrateExecutorInventories(storedGrants),
    ]);

    const nextPerms: Partial<Record<PhoneConnectorKind, PhonePermissionStatus>> = {};
    for (const [kind, perm] of permEntries) {
      nextPerms[kind] = perm;
    }
    setPhonePermissions(nextPerms);
    if (cloudRes.ok && !cloudRes.notModified) {
      setCloudConnectors(cloudRes.connectors);
    }
  }, [hydrateExecutorInventories, input.accessToken]);

  useEffect(() => {
    void refreshLiveState();
  }, [refreshLiveState]);

  const catalog = useMemo(() => {
    const hydrated = hydrateConnectorCatalog({
      baseCatalog: DEFAULT_CONNECTOR_CATALOG,
      cloudConnectors,
      daemonPlugins: input.daemonPlugins ?? null,
      phoneToggles,
      phonePermissions,
      executorApps,
      customMcpServers,
    });
    if (Object.keys(localConnectedOverrides).length === 0) return hydrated;
    return hydrated.map((item) => {
      const override = localConnectedOverrides[item.id];
      return override === undefined ? item : { ...item, connected: override };
    });
  }, [
    cloudConnectors,
    input.daemonPlugins,
    phoneToggles,
    phonePermissions,
    executorApps,
    customMcpServers,
    localConnectedOverrides,
  ]);

  useEffect(() => {
    input.onConnectorsChanged?.(catalog);
  }, [catalog, input.onConnectorsChanged]);

  const totalConnected = useMemo(() => countConnectedConnectors(catalog), [catalog]);

  const filteredCatalog = useMemo(
    () =>
      filterConnectors(catalog, {
        category: selectedCategory,
        connectedOnly,
        query: searchQuery,
      }),
    [catalog, selectedCategory, connectedOnly, searchQuery],
  );

  const recommendedItems = useMemo(() => {
    const recs = getRecommendedConnectorsForRole(input.role, catalog);
    return filterConnectors(recs, {
      category: selectedCategory,
      connectedOnly,
      query: searchQuery,
    }).slice(0, 4);
  }, [input.role, catalog, selectedCategory, connectedOnly, searchQuery]);

  const phoneItems = useMemo(
    () => filteredCatalog.filter((item) => item.kind === "phone"),
    [filteredCatalog],
  );

  const teamPluginItems = useMemo(
    () => filteredCatalog.filter((item) => item.kind === "team_plugin"),
    [filteredCatalog],
  );

  const executorMcpItems = useMemo(
    () =>
      filteredCatalog.filter(
        (item) => item.kind === "executor_app" || item.kind === "custom_mcp",
      ),
    [filteredCatalog],
  );

  const featuredAppItems = useMemo(() => {
    const recommendedIds = new Set(recommendedItems.map((r) => r.id));
    return filteredCatalog.filter(
      (item) =>
        item.kind === "cloud_oauth" &&
        (selectedCategory !== "All" ||
          searchQuery.trim().length > 0 ||
          !recommendedIds.has(item.id)),
    );
  }, [filteredCatalog, recommendedItems, selectedCategory, searchQuery]);

  const handleConnectExecutor = useCallback(async () => {
    const targetUrl =
      executorTargetMode === "cloud" ? DEFAULT_EXECUTOR_BASE_URL : executorSelfHostUrl.trim();
    if (!targetUrl) {
      setStatusMessage("Enter a valid https:// Executor server URL.");
      safeHaptic("warning");
      return;
    }

    setExecutorBusy(true);
    setStatusMessage(null);
    safeHaptic("light");
    try {
      const grant = await authorizeExecutorServer(targetUrl, {
        bridge: OAConnectors,
        callbackScheme: EXECUTOR_OAUTH_CALLBACK_SCHEME,
        redirectUri: EXECUTOR_OAUTH_REDIRECT_URI,
      });
      const updatedGrants = loadExecutorGrants();
      setExecutorGrants(updatedGrants);
      await hydrateExecutorInventories(updatedGrants);
      setStatusMessage(
        `Connected Executor (${grant.orgName ?? grant.orgId}) at ${grant.serverOrigin}.`,
      );
      safeHaptic("success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not connect Executor server.";
      setStatusMessage(msg);
      safeHaptic("warning");
    } finally {
      setExecutorBusy(false);
    }
  }, [executorSelfHostUrl, executorTargetMode, hydrateExecutorInventories]);

  const handleDisconnectExecutorGrant = useCallback(
    async (grant: ExecutorGrantRecord) => {
      safeHaptic("light");
      removeExecutorGrant(grant);
      const updatedGrants = loadExecutorGrants();
      setExecutorGrants(updatedGrants);
      await hydrateExecutorInventories(updatedGrants);
      setStatusMessage(`Disconnected Executor (${grant.orgName ?? grant.orgId}).`);
      safeHaptic("success");
    },
    [hydrateExecutorInventories],
  );

  const handleProbeAndSaveMcp = useCallback(async () => {
    const candidate = mcpUrlInput.trim();
    if (!candidate) {
      setStatusMessage("Paste a Remote MCP server URL first.");
      safeHaptic("warning");
      return;
    }

    setMcpBusy(true);
    setStatusMessage(null);
    safeHaptic("light");
    try {
      const probe = await probeCustomMcpServer(candidate);
      const saved = saveCustomMcpServer({
        url: probe.normalizedUrl,
        name: probe.serverName,
        requiresAuth: probe.requiresAuth,
        oauthDiscovery: probe.oauthDiscovery,
        tools: probe.tools,
      });
      setCustomMcpServers(loadCustomMcpServers());
      setMcpUrlInput("");
      try {
        mcpUrlInputRef.current?.setText("");
      } catch {
        // ignore
      }
      setStatusMessage(
        `Saved ${saved.name} (${saved.tools.length} ${saved.tools.length === 1 ? "tool" : "tools"}${saved.requiresAuth ? " · OAuth detected" : ""}).`,
      );
      safeHaptic("success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Remote MCP probe failed.";
      setStatusMessage(msg);
      safeHaptic("warning");
    } finally {
      setMcpBusy(false);
    }
  }, [mcpUrlInput]);

  const handleRemoveCustomMcp = useCallback((idOrUrl: string, label: string) => {
    safeHaptic("light");
    removeCustomMcpServer(idOrUrl);
    setCustomMcpServers(loadCustomMcpServers());
    setStatusMessage(`Removed ${label}.`);
    safeHaptic("success");
  }, []);

  const handlePhoneToggle = useCallback(
    async (kind: PhoneConnectorKind, nextEnabled: boolean) => {
      const itemId = `phone_${kind}`;
      setBusyId(itemId);
      setStatusMessage(null);
      safeHaptic("light");
      try {
        const res = await togglePhoneConnector(kind, nextEnabled, { bridge: OAConnectors });
        setPhoneToggles(res.toggles);
        setPhonePermissions((prev) => ({ ...prev, [kind]: res.permission }));
        if (nextEnabled && res.permission !== "granted") {
          setStatusMessage(
            res.permission === "denied"
              ? `Enable ${kind} access in iOS/Android Settings to use on-demand queries.`
              : `${kind} permission is ${permissionLabel(res.permission).toLowerCase()}.`,
          );
          safeHaptic("warning");
        } else {
          safeHaptic("success");
        }
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  const handleConnectorAction = useCallback(
    async (item: ConnectorCatalogItem) => {
      if (item.kind === "phone" && item.phoneKind) {
        await handlePhoneToggle(item.phoneKind, !item.connected);
        return;
      }

      setBusyId(item.id);
      setStatusMessage(null);
      safeHaptic("light");
      try {
        if (item.kind === "executor_app" && item.executorAppId && item.executorGrantKey) {
          const grant = executorGrants.find((g) => g.key === item.executorGrantKey);
          if (!grant) {
            setStatusMessage(`Reconnect Executor to launch ${item.name}.`);
            safeHaptic("warning");
            return;
          }
          try {
            const coordinator = getDefaultExecutorAuthCoordinator();
            const launchUrl = await fetchExecutorAppUiUrl(grant, item.executorAppId, {
              coordinator,
            });
            OABridge.openInAppBrowser(launchUrl);
            safeHaptic("success");
          } catch (err) {
            setStatusMessage(err instanceof Error ? err.message : `Could not open ${item.name}.`);
            safeHaptic("warning");
          }
          return;
        }

        if (item.kind === "custom_mcp" && item.mcpUrl) {
          handleRemoveCustomMcp(item.mcpUrl, item.name);
          return;
        }

        if (item.kind === "team_plugin") {
          const nextEnabled = !item.connected;
          if (item.pluginId && input.onToggleDaemonPlugin) {
            await input.onToggleDaemonPlugin(item.pluginId, nextEnabled);
          }
          setLocalConnectedOverrides((prev) => ({ ...prev, [item.id]: nextEnabled }));
          setStatusMessage(
            nextEnabled ? `${item.name} enabled for your agents.` : `${item.name} disconnected.`,
          );
          safeHaptic("success");
          return;
        }

        if (item.connected) {
          const res = await disconnectConnector(item, input.accessToken);
          if (res.ok) {
            setLocalConnectedOverrides((prev) => ({ ...prev, [item.id]: false }));
            setStatusMessage(`${item.name} disconnected from OpenAgents vault.`);
            safeHaptic("success");
            void refreshLiveState();
          } else {
            setStatusMessage(`Could not disconnect ${item.name} (${res.error ?? "error"}).`);
            safeHaptic("error");
          }
          return;
        }

        const authRes = await authorizeConnector(item, input.accessToken, { bridge: OAConnectors });
        if (authRes.ok) {
          setLocalConnectedOverrides((prev) => ({ ...prev, [item.id]: true }));
          setStatusMessage(`${item.name} connected securely via OpenAgents vault.`);
          safeHaptic("success");
          void refreshLiveState();
        } else if (!authRes.cancelled) {
          setStatusMessage(`Could not connect ${item.name} (${authRes.error ?? "oauth_error"}).`);
          safeHaptic("warning");
        }
      } finally {
        setBusyId(null);
      }
    },
    [
      executorGrants,
      handlePhoneToggle,
      handleRemoveCustomMcp,
      input.accessToken,
      input.onToggleDaemonPlugin,
      refreshLiveState,
    ],
  );

  const clearSearch = useCallback(() => {
    setSearchQuery("");
    try {
      searchInputRef.current?.setText("");
    } catch {
      // ignore
    }
  }, []);

  const clearFilters = useCallback(() => {
    setSelectedCategory("All");
    setConnectedOnly(false);
    clearSearch();
  }, [clearSearch]);

  const isAllMode = selectedCategory === "All" && searchQuery.trim().length === 0;
  const showExecutorAddCard =
    (selectedCategory === "All" || selectedCategory === "Executor & MCP") &&
    searchQuery.trim().length === 0;
  const hasAnyResults =
    recommendedItems.length > 0 ||
    phoneItems.length > 0 ||
    executorMcpItems.length > 0 ||
    teamPluginItems.length > 0 ||
    featuredAppItems.length > 0 ||
    selectedCategory === "Executor & MCP";

  return {
    searchInputRef,
    executorUrlInputRef,
    mcpUrlInputRef,
    selectedCategory,
    setSelectedCategory,
    connectedOnly,
    setConnectedOnly,
    searchQuery,
    setSearchQuery,
    busyId,
    statusMessage,
    setStatusMessage,
    addPanelExpanded,
    setAddPanelExpanded,
    addPanelMode,
    setAddPanelMode,
    executorTargetMode,
    setExecutorTargetMode,
    executorSelfHostUrl,
    setExecutorSelfHostUrl,
    mcpUrlInput,
    setMcpUrlInput,
    executorBusy,
    mcpBusy,
    executorGrants,
    totalConnected,
    recommendedItems,
    phoneItems,
    teamPluginItems,
    executorMcpItems,
    featuredAppItems,
    isAllMode,
    showExecutorAddCard,
    hasAnyResults,
    handleConnectExecutor,
    handleDisconnectExecutorGrant,
    handleProbeAndSaveMcp,
    handlePhoneToggle,
    handleConnectorAction,
    clearSearch,
    clearFilters,
  };
}
