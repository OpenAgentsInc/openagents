import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import { OAConnectors } from "app-oaconnectors";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  type TextInputRef,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import {
  authorizeConnector,
  CONNECTOR_CATEGORIES,
  countConnectedConnectors,
  DEFAULT_CONNECTOR_CATALOG,
  disconnectConnector,
  fetchCloudConnectors,
  filterConnectors,
  getPhoneConnectorPermission,
  getRecommendedConnectorsForRole,
  hydrateConnectorCatalog,
  loadPhoneConnectorToggles,
  PHONE_CONNECTOR_PRIVACY_SUBTITLE,
  togglePhoneConnector,
  type CloudConnectorRecord,
  type ConnectorCatalogItem,
  type ConnectorCategory,
  type PhoneConnectorKind,
  type PhoneConnectorToggleMap,
  type PhonePermissionStatus,
} from "../host/connectors.ts";
import {
  authorizeExecutorServer,
  DEFAULT_EXECUTOR_BASE_URL,
  EXECUTOR_OAUTH_CALLBACK_SCHEME,
  EXECUTOR_OAUTH_REDIRECT_URI,
  getDefaultExecutorAuthCoordinator,
  loadExecutorGrants,
  removeExecutorGrant,
  type ExecutorGrantRecord,
} from "../host/executorAuth.ts";
import {
  fetchExecutorAppUiUrl,
  fetchExecutorInventory,
  loadCustomMcpServers,
  probeCustomMcpServer,
  removeCustomMcpServer,
  saveCustomMcpServer,
  type CustomMcpServerRecord,
  type ExecutorInventoryApp,
} from "../host/executorClient.ts";
import type { PsionicPluginSnapshot } from "../host/hostClient.ts";
import { PillBadge } from "../ui/Badge.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { GlassSurface } from "../ui/GlassSurface.tsx";
import { TogglePill } from "../ui/Grouped.tsx";
import { triggerHaptic as safeHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface ConnectAppsSheetProps {
  readonly onClose: () => void;
  readonly accessToken?: string | null;
  readonly role?: string | null;
  readonly daemonPlugins?: PsionicPluginSnapshot | null;
  readonly initialCategory?: ConnectorCategory;
  readonly onToggleDaemonPlugin?: (pluginId: string, enabled: boolean) => Promise<void> | void;
  readonly onConnectorsChanged?: (catalog: ReadonlyArray<ConnectorCatalogItem>) => void;
}

const PHONE_KINDS: ReadonlyArray<PhoneConnectorKind> = ["calendar", "reminders", "contacts"];

function permissionLabel(status: PhonePermissionStatus | undefined): string {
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

function permissionTone(status: PhonePermissionStatus | undefined): "ok" | "warn" | "neutral" {
  if (status === "granted") return "ok";
  if (status === "denied" || status === "restricted") return "warn";
  return "neutral";
}

function ConnectorIconBadge(props: { readonly item: ConnectorCatalogItem }) {
  return (
    <View
      layout={{
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface2,
        borderColor: THEME.borderStrong,
        cornerRadius: 13,
      }}
    >
      <Icon name={props.item.iconName} size={20} color={props.item.accentColor} />
    </View>
  );
}

function SectionHeading(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly showChevron?: boolean;
  readonly onPress?: () => void;
}) {
  const content = (
    <View layout={{ gap: 2, paddingHorizontal: 2 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={16}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.title}
        </Text>
        {props.showChevron ? (
          <Icon name="chevron.right" size={12} color={THEME.inkMuted} />
        ) : null}
      </View>
      {props.subtitle ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.subtitle}
        </Text>
      ) : null}
    </View>
  );

  if (props.onPress) {
    return <Pressable onPress={props.onPress}>{content}</Pressable>;
  }
  return content;
}

function ConnectorCardRow(props: {
  readonly item: ConnectorCatalogItem;
  readonly busy: boolean;
  readonly showReason?: boolean;
  readonly actionLabelOverride?: string;
  readonly onAction: (item: ConnectorCatalogItem) => void;
}) {
  const { item, busy } = props;
  const actionLabel = busy
    ? "Working"
    : props.actionLabelOverride
      ? props.actionLabelOverride
      : item.connected
        ? "Connected"
        : item.needsAuth
          ? "Reconnect"
          : "Connect";

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 13,
      }}
    >
      <ConnectorIconBadge item={item} />

      <View layout={{ flex: 1, gap: 3 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {item.name}
          </Text>
          {item.verified ? (
            <Icon name="checkmark.circle.fill" size={13} color={THEME.verified} />
          ) : null}
        </View>

        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          lineHeight={18}
          numberOfLines={2}
        >
          {item.description}
        </Text>

        {props.showReason && item.reason ? (
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {item.reason}
          </Text>
        ) : null}
      </View>

      <Pressable
        disabled={busy}
        onPress={() => props.onAction(item)}
        layout={{
          paddingHorizontal: 14,
          paddingVertical: 7,
          borderWidth: item.connected ? 1 : 0,
        }}
        style={{
          background: item.connected ? THEME.surface2 : "#FFFFFF",
          borderColor: item.connected ? THEME.borderStrong : "#FFFFFF",
          cornerRadius: 999,
          opacity: busy ? 0.55 : 1,
        }}
      >
        <Text
          color={item.connected ? THEME.inkPrimary : THEME.inkInverse}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

function PhoneConnectorRow(props: {
  readonly item: ConnectorCatalogItem;
  readonly busy: boolean;
  readonly onToggle: (kind: PhoneConnectorKind, nextEnabled: boolean) => void;
}) {
  const { item, busy } = props;
  const phoneKind = item.phoneKind;
  if (!phoneKind) return null;

  const isOn = item.phoneToggleEnabled === true && item.phonePermission === "granted";

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 13,
      }}
    >
      <ConnectorIconBadge item={item} />

      <View layout={{ flex: 1, gap: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {item.name}
          </Text>
          <PillBadge
            label={permissionLabel(item.phonePermission)}
            tone={permissionTone(item.phonePermission)}
          />
        </View>

        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          lineHeight={18}
          numberOfLines={2}
        >
          {item.description}
        </Text>

        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {item.privacyNote ?? PHONE_CONNECTOR_PRIVACY_SUBTITLE}
        </Text>
      </View>

      <View style={{ opacity: busy ? 0.55 : 1 }}>
        <TogglePill
          value={isOn}
          onToggle={(next) => {
            if (!busy) props.onToggle(phoneKind, next);
          }}
        />
      </View>
    </View>
  );
}

function CardGroup(props: { readonly children: ReadonlyArray<ReactNode> }) {
  const valid = props.children.filter(Boolean);
  if (valid.length === 0) return null;
  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 18,
      }}
    >
      {valid.map((child, idx) => (
        <View key={idx}>
          {idx > 0 ? (
            <View
              layout={{ height: 1, marginLeft: 70 }}
              style={{ background: THEME.separator }}
            />
          ) : null}
          {child}
        </View>
      ))}
    </View>
  );
}

export function ConnectAppsSheet(props: ConnectAppsSheetProps) {
  const safeArea = useSafeAreaInsets();
  const searchInputRef = useRef<TextInputRef>(null);
  const executorUrlInputRef = useRef<TextInputRef>(null);
  const mcpUrlInputRef = useRef<TextInputRef>(null);

  const [selectedCategory, setSelectedCategory] = useState<ConnectorCategory>(
    props.initialCategory ?? "All",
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
  const [localConnectedOverrides, setLocalConnectedOverrides] = useState<Record<string, boolean>>({});

  // Executor & Remote MCP state
  const [addPanelExpanded, setAddPanelExpanded] = useState(
    props.initialCategory === "Executor & MCP",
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
      fetchCloudConnectors({ accessToken: props.accessToken }),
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
  }, [hydrateExecutorInventories, props.accessToken]);

  useEffect(() => {
    void refreshLiveState();
  }, [refreshLiveState]);

  const catalog = useMemo(() => {
    const hydrated = hydrateConnectorCatalog({
      baseCatalog: DEFAULT_CONNECTOR_CATALOG,
      cloudConnectors,
      daemonPlugins: props.daemonPlugins ?? null,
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
    props.daemonPlugins,
    phoneToggles,
    phonePermissions,
    executorApps,
    customMcpServers,
    localConnectedOverrides,
  ]);

  useEffect(() => {
    props.onConnectorsChanged?.(catalog);
  }, [catalog, props.onConnectorsChanged]);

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
    const recs = getRecommendedConnectorsForRole(props.role, catalog);
    return filterConnectors(recs, {
      category: selectedCategory,
      connectedOnly,
      query: searchQuery,
    }).slice(0, 4);
  }, [props.role, catalog, selectedCategory, connectedOnly, searchQuery]);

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
        (selectedCategory !== "All" || searchQuery.trim().length > 0 || !recommendedIds.has(item.id)),
    );
  }, [filteredCatalog, recommendedItems, selectedCategory, searchQuery]);

  const handleConnectExecutor = useCallback(async () => {
    const targetUrl =
      executorTargetMode === "cloud"
        ? DEFAULT_EXECUTOR_BASE_URL
        : executorSelfHostUrl.trim();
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
            setStatusMessage(
              err instanceof Error ? err.message : `Could not open ${item.name}.`,
            );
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
          if (item.pluginId && props.onToggleDaemonPlugin) {
            await props.onToggleDaemonPlugin(item.pluginId, nextEnabled);
          }
          setLocalConnectedOverrides((prev) => ({ ...prev, [item.id]: nextEnabled }));
          setStatusMessage(
            nextEnabled ? `${item.name} enabled for your agents.` : `${item.name} disconnected.`,
          );
          safeHaptic("success");
          return;
        }

        if (item.connected) {
          const res = await disconnectConnector(item, props.accessToken);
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

        const authRes = await authorizeConnector(item, props.accessToken, { bridge: OAConnectors });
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
      props.accessToken,
      props.onToggleDaemonPlugin,
      refreshLiveState,
    ],
  );

  const clearFilters = useCallback(() => {
    setSelectedCategory("All");
    setConnectedOnly(false);
    setSearchQuery("");
    try {
      searchInputRef.current?.setText("");
    } catch {
      // ignore
    }
  }, []);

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

  return (
    <View
      layout={{ flex: 1, paddingTop: safeArea.top }}
      style={{ background: THEME.bg }}
    >
      {/* Header: × Close | Connect apps | interactive N connected pill */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: 12,
          gap: 12,
        }}
      >
        <Pressable
          onPress={() => {
            safeHaptic("light");
            props.onClose();
          }}
          accessibilityTitle="Close Connect apps"
          layout={{
            width: 36,
            height: 36,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.border,
            cornerRadius: 999,
          }}
        >
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={18}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            ×
          </Text>
        </Pressable>

        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={17}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Connect apps
        </Text>

        <Pressable
          onPress={() => {
            safeHaptic("light");
            setConnectedOnly((prev) => !prev);
          }}
          accessibilityTitle={`${totalConnected} connected filter`}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderWidth: 1,
          }}
          style={{
            background: connectedOnly ? THEME.accentBg : THEME.surface1,
            borderColor: connectedOnly ? THEME.accent : THEME.border,
            cornerRadius: 999,
          }}
        >
          <View
            layout={{ width: 6, height: 6 }}
            style={{
              background: totalConnected > 0 ? THEME.ok : THEME.inkMuted,
              cornerRadius: 999,
            }}
          />
          <Text
            color={connectedOnly ? THEME.accent : THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {`${totalConnected} connected`}
          </Text>
        </Pressable>
      </View>

      {/* Horizontal Category Filter Chips */}
      <ScrollView
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        layout={{ flex: 0, height: 40 }}
      >
        <ScrollViewContent
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 16,
            paddingVertical: 2,
          }}
        >
          {CONNECTOR_CATEGORIES.map((category) => {
            const active = category === selectedCategory;
            return (
              <Pressable
                key={category}
                onPress={() => {
                  safeHaptic("light");
                  setSelectedCategory(category);
                }}
                layout={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderWidth: 1,
                }}
                style={{
                  background: active ? "#FFFFFF" : THEME.surface1,
                  borderColor: active ? "#FFFFFF" : THEME.border,
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={active ? THEME.inkInverse : THEME.inkSecondary}
                  font={active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {category}
                </Text>
              </Pressable>
            );
          })}
        </ScrollViewContent>
      </ScrollView>

      {/* Status feedback banner */}
      {statusMessage ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            marginHorizontal: 16,
            marginTop: 8,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderWidth: 1,
            gap: 8,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.borderStrong,
            cornerRadius: 12,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={13}
            layout={{ flex: 1 }}
          >
            {statusMessage}
          </Text>
          <Pressable onPress={() => setStatusMessage(null)}>
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
              ×
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* Main Scrollable Directory */}
      <ScrollView showsVerticalScrollIndicator={false} layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: safeArea.bottom + 92,
            gap: 22,
          }}
        >
          {/* Inline Collapsible + Connect Executor / Add MCP URL Card */}
          {showExecutorAddCard ? (
            <View
              layout={{ overflow: "hidden", borderWidth: 1 }}
              style={{
                background: THEME.surface1,
                borderColor: addPanelExpanded ? THEME.accentBorder : THEME.border,
                cornerRadius: 18,
              }}
            >
              <Pressable
                onPress={() => {
                  safeHaptic("light");
                  setAddPanelExpanded((prev) => !prev);
                }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  paddingHorizontal: 14,
                  paddingVertical: 13,
                  gap: 10,
                }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                  <View
                    layout={{
                      width: 34,
                      height: 34,
                      alignItems: "center",
                      justifyContent: "center",
                      borderWidth: 1,
                    }}
                    style={{
                      background: THEME.accentBg,
                      borderColor: THEME.accentBorder,
                      cornerRadius: 10,
                    }}
                  >
                    <Icon name="plus" size={16} color={THEME.accent} />
                  </View>
                  <View layout={{ flex: 1, gap: 2 }}>
                    <Text
                      color={THEME.inkPrimary}
                      font={PSIONIC_FONTS.sans.semibold}
                      fontSize={14}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      Connect Executor / Add MCP URL
                    </Text>
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.sans.regular}
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      Executor Cloud, self-host, or remote MCP server
                    </Text>
                  </View>
                </View>
                <Icon
                  name={addPanelExpanded ? "chevron.down" : "chevron.right"}
                  size={12}
                  color={THEME.inkMuted}
                />
              </Pressable>

              {addPanelExpanded ? (
                <View layout={{ paddingHorizontal: 14, paddingBottom: 14, gap: 12 }}>
                  <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

                  {/* Mode segmented switcher: Executor | Remote MCP URL */}
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <Pressable
                      onPress={() => {
                        safeHaptic("light");
                        setAddPanelMode("executor");
                      }}
                      layout={{
                        flex: 1,
                        alignItems: "center",
                        paddingVertical: 8,
                        borderWidth: 1,
                      }}
                      style={{
                        background: addPanelMode === "executor" ? "#FFFFFF" : THEME.surface2,
                        borderColor: addPanelMode === "executor" ? "#FFFFFF" : THEME.border,
                        cornerRadius: 10,
                      }}
                    >
                      <Text
                        color={addPanelMode === "executor" ? THEME.inkInverse : THEME.inkSecondary}
                        font={PSIONIC_FONTS.sans.semibold}
                        fontSize={13}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        Executor
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={() => {
                        safeHaptic("light");
                        setAddPanelMode("mcp");
                      }}
                      layout={{
                        flex: 1,
                        alignItems: "center",
                        paddingVertical: 8,
                        borderWidth: 1,
                      }}
                      style={{
                        background: addPanelMode === "mcp" ? "#FFFFFF" : THEME.surface2,
                        borderColor: addPanelMode === "mcp" ? "#FFFFFF" : THEME.border,
                        cornerRadius: 10,
                      }}
                    >
                      <Text
                        color={addPanelMode === "mcp" ? THEME.inkInverse : THEME.inkSecondary}
                        font={PSIONIC_FONTS.sans.semibold}
                        fontSize={13}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        Remote MCP URL
                      </Text>
                    </Pressable>
                  </View>

                  {addPanelMode === "executor" ? (
                    <View layout={{ gap: 10 }}>
                      <View layout={{ flexDirection: "row", gap: 8 }}>
                        <Pressable
                          onPress={() => setExecutorTargetMode("cloud")}
                          layout={{
                            paddingHorizontal: 12,
                            paddingVertical: 6,
                            borderWidth: 1,
                          }}
                          style={{
                            background:
                              executorTargetMode === "cloud" ? THEME.accentBg : THEME.surface2,
                            borderColor:
                              executorTargetMode === "cloud" ? THEME.accent : THEME.border,
                            cornerRadius: 999,
                          }}
                        >
                          <Text
                            color={
                              executorTargetMode === "cloud" ? THEME.accent : THEME.inkSecondary
                            }
                            font={PSIONIC_FONTS.sans.medium}
                            fontSize={12}
                            numberOfLines={1}
                            iosRenderer="core-text"
                          >
                            Executor Cloud
                          </Text>
                        </Pressable>

                        <Pressable
                          onPress={() => setExecutorTargetMode("self_host")}
                          layout={{
                            paddingHorizontal: 12,
                            paddingVertical: 6,
                            borderWidth: 1,
                          }}
                          style={{
                            background:
                              executorTargetMode === "self_host" ? THEME.accentBg : THEME.surface2,
                            borderColor:
                              executorTargetMode === "self_host" ? THEME.accent : THEME.border,
                            cornerRadius: 999,
                          }}
                        >
                          <Text
                            color={
                              executorTargetMode === "self_host" ? THEME.accent : THEME.inkSecondary
                            }
                            font={PSIONIC_FONTS.sans.medium}
                            fontSize={12}
                            numberOfLines={1}
                            iosRenderer="core-text"
                          >
                            Self-Host URL
                          </Text>
                        </Pressable>
                      </View>

                      {executorTargetMode === "cloud" ? (
                        <Text
                          color={THEME.inkMuted}
                          font={PSIONIC_FONTS.mono.regular}
                          fontSize={12}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {DEFAULT_EXECUTOR_BASE_URL}
                        </Text>
                      ) : (
                        <View
                          layout={{ paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1 }}
                          style={{
                            background: THEME.bg,
                            borderColor: THEME.borderStrong,
                            cornerRadius: 12,
                          }}
                        >
                          <TextInput
                            ref={executorUrlInputRef}
                            placeholder="https://executor.example.com"
                            defaultValue={executorSelfHostUrl}
                            onTextChanged={(ev) => setExecutorSelfHostUrl(ev.text)}
                            layout={{ height: 32, paddingVertical: 4 }}
                          />
                        </View>
                      )}

                      <Pressable
                        disabled={executorBusy}
                        onPress={() => void handleConnectExecutor()}
                        layout={{
                          alignItems: "center",
                          justifyContent: "center",
                          paddingVertical: 10,
                          paddingHorizontal: 16,
                        }}
                        style={{
                          background: "#FFFFFF",
                          cornerRadius: 999,
                          opacity: executorBusy ? 0.55 : 1,
                        }}
                      >
                        <Text
                          color={THEME.inkInverse}
                          font={PSIONIC_FONTS.sans.semibold}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {executorBusy ? "Connecting..." : "Connect Executor"}
                        </Text>
                      </Pressable>

                      {executorGrants.length > 0 ? (
                        <View layout={{ gap: 6, paddingTop: 4 }}>
                          {executorGrants.map((grant) => (
                            <View
                              key={grant.key}
                              layout={{
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderWidth: 1,
                                gap: 8,
                              }}
                              style={{
                                background: THEME.surface2,
                                borderColor: THEME.border,
                                cornerRadius: 10,
                              }}
                            >
                              <View layout={{ flex: 1, gap: 2 }}>
                                <Text
                                  color={THEME.inkPrimary}
                                  font={PSIONIC_FONTS.sans.medium}
                                  fontSize={13}
                                  numberOfLines={1}
                                  iosRenderer="core-text"
                                >
                                  {grant.orgName ?? grant.orgId}
                                </Text>
                                <Text
                                  color={THEME.inkMuted}
                                  font={PSIONIC_FONTS.mono.regular}
                                  fontSize={11}
                                  numberOfLines={1}
                                  iosRenderer="core-text"
                                >
                                  {grant.serverOrigin}
                                </Text>
                              </View>
                              <Pressable
                                onPress={() => void handleDisconnectExecutorGrant(grant)}
                                layout={{ paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 }}
                                style={{
                                  background: THEME.surface1,
                                  borderColor: THEME.borderStrong,
                                  cornerRadius: 999,
                                }}
                              >
                                <Text
                                  color={THEME.inkSecondary}
                                  font={PSIONIC_FONTS.sans.medium}
                                  fontSize={12}
                                  numberOfLines={1}
                                  iosRenderer="core-text"
                                >
                                  Remove
                                </Text>
                              </Pressable>
                            </View>
                          ))}
                        </View>
                      ) : null}
                    </View>
                  ) : (
                    <View layout={{ gap: 10 }}>
                      <View
                        layout={{ paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1 }}
                        style={{
                          background: THEME.bg,
                          borderColor: THEME.borderStrong,
                          cornerRadius: 12,
                        }}
                      >
                        <TextInput
                          ref={mcpUrlInputRef}
                          placeholder="https://mcp.example.com/mcp"
                          defaultValue={mcpUrlInput}
                          onTextChanged={(ev) => setMcpUrlInput(ev.text)}
                          layout={{ height: 32, paddingVertical: 4 }}
                        />
                      </View>
                      <Pressable
                        disabled={mcpBusy}
                        onPress={() => void handleProbeAndSaveMcp()}
                        layout={{
                          alignItems: "center",
                          justifyContent: "center",
                          paddingVertical: 10,
                          paddingHorizontal: 16,
                        }}
                        style={{
                          background: "#FFFFFF",
                          cornerRadius: 999,
                          opacity: mcpBusy ? 0.55 : 1,
                        }}
                      >
                        <Text
                          color={THEME.inkInverse}
                          font={PSIONIC_FONTS.sans.semibold}
                          fontSize={13}
                          numberOfLines={1}
                          iosRenderer="core-text"
                        >
                          {mcpBusy ? "Probing server..." : "Probe & Save MCP"}
                        </Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              ) : null}
            </View>
          ) : null}

          {/* Executor & MCP hydrated apps + saved remote MCP servers */}
          {executorMcpItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title="Executor & MCP"
                subtitle="Hydrated Executor org apps & saved remote MCP servers"
                showChevron={selectedCategory === "All"}
                onPress={
                  selectedCategory === "All"
                    ? () => setSelectedCategory("Executor & MCP")
                    : undefined
                }
              />
              <CardGroup>
                {executorMcpItems.map((item) => (
                  <ConnectorCardRow
                    key={item.id}
                    item={item}
                    busy={busyId === item.id}
                    actionLabelOverride={item.kind === "executor_app" ? "Open" : "Remove"}
                    onAction={handleConnectorAction}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {/* For you section */}
          {recommendedItems.length > 0 && (isAllMode || selectedCategory === "All") ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading title="For you" showChevron={true} />
              <CardGroup>
                {recommendedItems.map((item) => (
                  <ConnectorCardRow
                    key={`rec-${item.id}`}
                    item={item}
                    busy={busyId === item.id}
                    showReason={true}
                    onAction={handleConnectorAction}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {/* On this phone section */}
          {phoneItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title="On this phone"
                subtitle={PHONE_CONNECTOR_PRIVACY_SUBTITLE}
                showChevron={selectedCategory === "All"}
                onPress={
                  selectedCategory === "All"
                    ? () => setSelectedCategory("On this phone")
                    : undefined
                }
              />
              <CardGroup>
                {phoneItems.map((item) => (
                  <PhoneConnectorRow
                    key={item.id}
                    item={item}
                    busy={busyId === item.id}
                    onToggle={handlePhoneToggle}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {/* Team plugins section */}
          {teamPluginItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title="Team plugins"
                showChevron={selectedCategory === "All"}
                onPress={
                  selectedCategory === "All"
                    ? () => setSelectedCategory("Team plugins")
                    : undefined
                }
              />
              <CardGroup>
                {teamPluginItems.map((item) => (
                  <ConnectorCardRow
                    key={item.id}
                    item={item}
                    busy={busyId === item.id}
                    onAction={handleConnectorAction}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {/* Featured apps section */}
          {featuredAppItems.length > 0 ? (
            <View layout={{ gap: 10 }}>
              <SectionHeading
                title={selectedCategory === "All" ? "Featured apps" : selectedCategory}
                showChevron={selectedCategory === "All"}
              />
              <CardGroup>
                {featuredAppItems.map((item) => (
                  <ConnectorCardRow
                    key={item.id}
                    item={item}
                    busy={busyId === item.id}
                    onAction={handleConnectorAction}
                  />
                ))}
              </CardGroup>
            </View>
          ) : null}

          {/* Empty state */}
          {!hasAnyResults ? (
            <View
              layout={{
                alignItems: "center",
                justifyContent: "center",
                paddingVertical: 44,
                paddingHorizontal: 24,
                gap: 10,
                borderWidth: 1,
              }}
              style={{
                background: THEME.surface1,
                borderColor: THEME.border,
                cornerRadius: 18,
              }}
            >
              <Text
                color={THEME.inkPrimary}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={15}
              >
                No matching apps
              </Text>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={13}
                textAlign="center"
              >
                {connectedOnly
                  ? "No apps are connected in this filter yet."
                  : "Try another category or clear your search."}
              </Text>
              <Pressable
                onPress={clearFilters}
                layout={{ paddingHorizontal: 14, paddingVertical: 8, marginTop: 4 }}
                style={{ background: "#FFFFFF", cornerRadius: 999 }}
              >
                <Text
                  color={THEME.inkInverse}
                  font={PSIONIC_FONTS.sans.semibold}
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  Reset filters
                </Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>

      {/* Docked Bottom Search Bar (solid OLED footer so rows never collide underneath) */}
      <View
        layout={{
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: Math.max(18, safeArea.bottom + 10),
        }}
        style={{ background: THEME.bg }}
      >
        <GlassSurface
          cornerRadius={999}
          interactive={true}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 14,
            paddingVertical: 8,
          }}
        >
          <Icon name="magnifyingglass" size={16} color={THEME.inkSecondary} />
          <TextInput
            ref={searchInputRef}
            placeholder="Search across apps and skills"
            defaultValue={searchQuery}
            onTextChanged={(ev) => setSearchQuery(ev.text)}
            layout={{
              flex: 1,
              height: 32,
              paddingVertical: 4,
            }}
          />
          {searchQuery.length > 0 ? (
            <Pressable
              onPress={() => {
                setSearchQuery("");
                try {
                  searchInputRef.current?.setText("");
                } catch {
                  // ignore
                }
              }}
              accessibilityTitle="Clear search"
              layout={{
                width: 24,
                height: 24,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{ background: THEME.surface2, cornerRadius: 999 }}
            >
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                ×
              </Text>
            </Pressable>
          ) : null}
        </GlassSurface>
      </View>
    </View>
  );
}
