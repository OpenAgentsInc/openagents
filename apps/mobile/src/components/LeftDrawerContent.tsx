import { useMemo, useRef, useState } from "react";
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
  type DrawerFilterMode,
  type DrawerRoutineItem,
  type DrawerSessionInput,
  filterDrawerItems,
  formatUsdCredits,
} from "../host/drawerState.ts";
import type { HostHealth, PairedHostRecord } from "../host/hostClient.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface DrawerPairedComputer {
  readonly serverId: string;
  readonly hostName: string;
  readonly online: boolean;
  readonly rttMs?: number | null;
  readonly active?: boolean;
  readonly routeLabel?: string;
}

export interface DrawerConnectorIcon {
  readonly id: string;
  readonly iconName: string;
  readonly tintColor?: string;
  readonly badgeBg?: string;
}

export interface LeftDrawerContentProps {
  readonly sessions: ReadonlyArray<DrawerSessionInput>;
  readonly activeSessionId?: string | null;
  readonly pinnedIds: ReadonlyArray<string>;
  readonly filterMode?: DrawerFilterMode;
  readonly onChangeFilterMode?: (mode: DrawerFilterMode) => void;
  readonly onSelectSession: (sessionId: string) => void;
  readonly onSelectPrimaryAssistant?: () => void;
  readonly onTogglePin: (sessionId: string) => void;
  readonly onNewChat: () => void;
  readonly pairedComputers?: ReadonlyArray<DrawerPairedComputer>;
  readonly hosts?: ReadonlyArray<PairedHostRecord>;
  readonly activeHostServerId?: string | null;
  readonly activeHostHealth?: HostHealth | null;
  readonly onSelectHost?: (serverId: string) => void;
  readonly onPairComputer: () => void;
  readonly onScanQr?: () => void;
  readonly routines: ReadonlyArray<DrawerRoutineItem>;
  readonly onToggleRoutine: (routineId: string, nextEnabled: boolean) => void;
  readonly onSelectRoutine?: (routine: DrawerRoutineItem) => void;
  readonly userDisplayName?: string;
  readonly planLabel?: string | null;
  readonly balanceUsdMicros?: number | null;
  readonly connectorIcons?: ReadonlyArray<DrawerConnectorIcon>;
  readonly onOpenAccount: () => void;
  readonly onOpenChats?: () => void;
  readonly onOpenConnectApps: () => void;
  readonly onOpenAntigravity?: () => void;
  readonly onOpenWallet?: () => void;
  readonly onOpenAgents?: () => void;
  readonly onOpenRoutines?: () => void;
  readonly onOpenPsionicSettings?: () => void;
  readonly onOpenDevSettings?: () => void;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "OA";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

function DrawerSectionLabel(props: { readonly title: string }) {
  return (
    <Text
      color={THEME.inkMuted}
      font={PSIONIC_FONTS.sans.semibold}
      fontSize={12}
      numberOfLines={1}
      iosRenderer="core-text"
      layout={{ paddingHorizontal: SPACING.md, paddingBottom: SPACING.xs }}
    >
      {props.title}
    </Text>
  );
}

function DrawerHairline() {
  return (
    <View
      layout={{ height: 1, marginLeft: SPACING.md }}
      style={{ background: THEME.separator }}
    />
  );
}

function DrawerNavRow(props: {
  readonly icon: string;
  readonly title: string;
  readonly detail?: string;
  readonly accent?: boolean;
  readonly dotColor?: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      onPress={() => {
        triggerHaptic("light");
        props.onPress();
      }}
      accessibilityTitle={props.title}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: SPACING.sm,
        paddingHorizontal: SPACING.md,
        minHeight: HIT_TARGET,
        paddingVertical: SPACING.sm,
      }}
    >
      <Icon
        name={props.icon}
        size={17}
        color={props.accent ? THEME.accent : THEME.inkSecondary}
      />
      <Text
        color={props.accent ? THEME.accent : THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.medium}
        fontSize={15}
        numberOfLines={1}
        iosRenderer="core-text"
        layout={{ flex: 1 }}
      >
        {props.title}
      </Text>
      {props.detail ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.detail}
        </Text>
      ) : null}
      {props.dotColor ? (
        <View
          layout={{ width: SPACING.xs, height: SPACING.xs }}
          style={{ background: props.dotColor, cornerRadius: RADIUS.pill }}
        />
      ) : null}
    </Pressable>
  );
}

/**
 * Single canonical navigation home per `docs/DESIGN_GUIDE.md` Blueprint D:
 * - Search + New Chat at top
 * - Flat hairline-separated navigation rows (`Antigravity`, `Wallet`, `Agents`, `Routines`, `Connect Apps`)
 * - Paired Computers (flat rows + Pair / Scan QR)
 * - Pinned chats (only when pinned) + Settings (`Psionic Settings`, `Developer Settings`)
 * - Quiet 1-row sticky account footer
 */
export function LeftDrawerContent(props: LeftDrawerContentProps) {
  const safeArea = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<TextInputRef | null>(null);

  const filtered = useMemo(
    () =>
      filterDrawerItems(props.sessions, props.pinnedIds, props.filterMode ?? "all", query, {
        routines: props.routines,
      }),
    [props.sessions, props.pinnedIds, props.filterMode, query, props.routines],
  );

  const computers = useMemo<ReadonlyArray<DrawerPairedComputer>>(() => {
    const base: ReadonlyArray<DrawerPairedComputer> =
      props.pairedComputers ??
      (props.hosts ?? []).map((h) => {
        const isActive = h.serverId === props.activeHostServerId;
        const rttMs =
          isActive && props.activeHostHealth ? props.activeHostHealth.rttMs : undefined;
        return {
          serverId: h.serverId,
          hostName: h.hostName,
          online: isActive && props.activeHostHealth != null,
          rttMs,
          active: isActive,
          routeLabel: h.activeKind,
        };
      });
    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter((c) => c.hostName.toLowerCase().includes(q));
  }, [props.pairedComputers, props.hosts, props.activeHostServerId, props.activeHostHealth, query]);

  const displayName = (props.userDisplayName ?? "OpenAgents User").trim() || "OpenAgents User";
  const usdLabel = formatUsdCredits(props.balanceUsdMicros, "Local Mode");
  const accountSubtitle =
    props.balanceUsdMicros != null && props.planLabel && props.planLabel.trim().length > 0
      ? `${props.planLabel.trim()} · ${usdLabel}`
      : usdLabel;

  const isSearching = query.trim().length > 0;
  const searchResults = isSearching ? [...filtered.pinned, ...filtered.recent] : [];

  const navItems = useMemo(
    () =>
      [
        props.onOpenChats
          ? {
              id: "chats",
              icon: "bubble.left",
              title: "Chats",
              detail: props.sessions.length > 0 ? String(props.sessions.length) : undefined,
              onPress: props.onOpenChats,
            }
          : null,
        props.onOpenAgents
          ? { id: "agents", icon: "person.2", title: "Agents", onPress: props.onOpenAgents }
          : null,
        props.onOpenRoutines
          ? {
              id: "routines",
              icon: "clock",
              title: "Routines",
              detail: props.routines.length > 0 ? String(props.routines.length) : undefined,
              onPress: props.onOpenRoutines,
            }
          : null,
        {
          id: "connectors",
          icon: "square.grid.2x2",
          title: "Connect Apps",
          onPress: props.onOpenConnectApps,
        },
        props.onOpenWallet
          ? { id: "wallet", icon: "bolt", title: "Wallet", onPress: props.onOpenWallet }
          : null,
        props.onOpenAntigravity
          ? { id: "antigravity", icon: "sparkles", title: "Antigravity", onPress: props.onOpenAntigravity }
          : null,
      ].filter((x): x is NonNullable<typeof x> => x !== null),
    [
      props.onOpenAgents,
      props.onOpenAntigravity,
      props.onOpenChats,
      props.onOpenConnectApps,
      props.onOpenRoutines,
      props.onOpenWallet,
      props.routines.length,
      props.sessions.length,
    ],
  );

  const topPad = Math.max(SPACING.md, safeArea.top + SPACING.xs);
  const bottomPad = Math.max(SPACING.md, safeArea.bottom + SPACING.xs);

  return (
    <View layout={{ flex: 1 }} style={{ background: THEME.surface0 }}>
      {/* Top Search + New Chat */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: SPACING.xs,
          paddingTop: topPad,
          paddingHorizontal: SPACING.md,
          paddingBottom: SPACING.sm,
        }}
      >
        <View
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: SPACING.xs,
            height: 40,
            paddingHorizontal: SPACING.sm,
          }}
          style={{
            background: THEME.surface1,
            cornerRadius: RADIUS.container,
          }}
        >
          <Icon name="magnifyingglass" size={14} color={THEME.inkMuted} />
          <TextInput
            ref={searchInputRef}
            verbatim={true}
            placeholder="Search"
            defaultValue=""
            onTextChanged={(ev) => setQuery(ev.text)}
            layout={{ flex: 1, height: 32 }}
          />
          {query.length > 0 ? (
            <Pressable
              onPress={() => {
                setQuery("");
                try {
                  searchInputRef.current?.setText("");
                } catch {
                  // Ignore outside native runtime.
                }
              }}
              accessibilityTitle="Clear search"
              layout={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="xmark.circle.fill" size={14} color={THEME.inkMuted} />
            </Pressable>
          ) : null}
        </View>

        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onNewChat();
          }}
          accessibilityTitle="New chat"
          layout={{
            width: HIT_TARGET,
            height: HIT_TARGET,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="plus" size={20} color={THEME.inkPrimary} />
        </Pressable>
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        layout={{ flex: 1 }}
      >
        <ScrollViewContent
          layout={{
            paddingTop: SPACING.md,
            paddingBottom: SPACING.lg,
            gap: SPACING.lg,
          }}
        >
          {/* Search results when actively typing */}
          {isSearching ? (
            <View>
              <DrawerSectionLabel title="Chats" />
              {searchResults.length === 0 ? (
                <Text
                  color={THEME.inkMuted}
                  font={PSIONIC_FONTS.sans.regular}
                  fontSize={14}
                  layout={{ paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm }}
                >
                  No matching chats.
                </Text>
              ) : (
                searchResults.slice(0, 12).map((item, idx) => (
                  <View key={item.id}>
                    {idx > 0 ? <DrawerHairline /> : null}
                    <Pressable
                      onPress={() => {
                        triggerHaptic("light");
                        props.onSelectSession(item.id);
                      }}
                      layout={{
                        paddingHorizontal: SPACING.md,
                        paddingVertical: SPACING.sm,
                        gap: SPACING.xxs,
                      }}
                    >
                      <Text
                        color={THEME.inkPrimary}
                        font={PSIONIC_FONTS.sans.medium}
                        fontSize={15}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {item.title}
                      </Text>
                      <Text
                        color={THEME.inkMuted}
                        font={PSIONIC_FONTS.sans.regular}
                        fontSize={13}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {item.subtitle || "OpenAgents"}
                      </Text>
                    </Pressable>
                  </View>
                ))
              )}
            </View>
          ) : null}

          {/* Primary Destinations — Single Canonical Home */}
          {!isSearching ? (
            <View>
              <DrawerSectionLabel title="Workspace" />
              {navItems.map((item, idx) => (
                <View key={item.id}>
                  {idx > 0 ? <DrawerHairline /> : null}
                  <DrawerNavRow
                    icon={item.icon}
                    title={item.title}
                    detail={item.detail}
                    onPress={item.onPress}
                  />
                </View>
              ))}
            </View>
          ) : null}

          {/* Pinned Chats (only shown when user has pinned chats) */}
          {!isSearching && filtered.pinned.length > 0 ? (
            <View>
              <DrawerSectionLabel title="Pinned" />
              {filtered.pinned.map((item, idx) => (
                <View key={item.id}>
                  {idx > 0 ? <DrawerHairline /> : null}
                  <Pressable
                    onPress={() => {
                      triggerHaptic("light");
                      props.onSelectSession(item.id);
                    }}
                    onLongPress={() => {
                      triggerHaptic("light");
                      props.onTogglePin(item.id);
                    }}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACING.xs,
                      paddingHorizontal: SPACING.md,
                      paddingVertical: SPACING.sm,
                      minHeight: HIT_TARGET,
                    }}
                  >
                    <Text
                      color={THEME.inkPrimary}
                      font={PSIONIC_FONTS.sans.medium}
                      fontSize={15}
                      numberOfLines={1}
                      iosRenderer="core-text"
                      layout={{ flex: 1 }}
                    >
                      {item.title}
                    </Text>
                    {item.relativeTime ? (
                      <Text
                        color={THEME.inkMuted}
                        font={PSIONIC_FONTS.sans.regular}
                        fontSize={13}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {item.relativeTime}
                      </Text>
                    ) : null}
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {/* Paired Computers */}
          <View>
            <DrawerSectionLabel title="Computers" />
            {computers.map((comp, idx) => {
              const detail =
                comp.online && typeof comp.rttMs === "number" && Number.isFinite(comp.rttMs)
                  ? `${Math.round(comp.rttMs)}ms`
                  : comp.online
                    ? "Online"
                    : "Offline";
              return (
                <View key={comp.serverId}>
                  {idx > 0 ? <DrawerHairline /> : null}
                  <DrawerNavRow
                    icon="laptopcomputer"
                    title={comp.hostName}
                    detail={detail}
                    dotColor={comp.online ? THEME.ok : THEME.inkMuted}
                    onPress={() => props.onSelectHost?.(comp.serverId)}
                  />
                </View>
              );
            })}
            {computers.length > 0 ? <DrawerHairline /> : null}
            <DrawerNavRow
              icon="plus"
              title="New computer"
              accent={true}
              onPress={props.onPairComputer}
            />
          </View>

          {/* Settings */}
          {!isSearching && (props.onOpenPsionicSettings || props.onOpenDevSettings) ? (
            <View>
              <DrawerSectionLabel title="Settings" />
              {props.onOpenPsionicSettings ? (
                <DrawerNavRow
                  icon="slider.horizontal.3"
                  title="Psionic Settings"
                  onPress={props.onOpenPsionicSettings}
                />
              ) : null}
              {props.onOpenPsionicSettings && props.onOpenDevSettings ? <DrawerHairline /> : null}
              {props.onOpenDevSettings ? (
                <DrawerNavRow
                  icon="gearshape"
                  title="Developer Settings"
                  onPress={props.onOpenDevSettings}
                />
              ) : null}
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>

      {/* Quiet 1-Row Sticky Account Footer */}
      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      <Pressable
        onPress={() => {
          triggerHaptic("light");
          props.onOpenAccount();
        }}
        accessibilityTitle="Open account"
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: SPACING.sm,
          paddingHorizontal: SPACING.md,
          paddingTop: SPACING.sm,
          paddingBottom: bottomPad,
        }}
        style={{ background: THEME.bg }}
      >
        <View
          layout={{
            width: 32,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
          style={{
            background: THEME.surface2,
            cornerRadius: RADIUS.pill,
          }}
        >
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {getInitials(displayName)}
          </Text>
        </View>

        <View layout={{ flex: 1, gap: 2 }}>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={14}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {displayName}
          </Text>
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {accountSubtitle}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}
