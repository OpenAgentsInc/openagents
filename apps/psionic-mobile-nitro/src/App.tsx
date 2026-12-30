import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { TapGestureRecognizer, Text, View, ViewControllerContext } from "nitro-ui-renderer";
import {
  CommandPalette,
  installHardwareKeyboardShortcuts,
} from "./features/commands/CommandPalette";
import { FilesScreen } from "./features/files/FilesScreen";
import { GitScreen } from "./features/git/GitScreen";
import { GymScreen } from "./features/gym/GymScreen";
import { HostsScreen } from "./features/hosts/HostsScreen";
import { InboxScreen } from "./features/inbox/InboxScreen";
import { PreviewSheet } from "./features/preview/PreviewSheet";
import { ReviewScreen } from "./features/review/ReviewScreen";
import { TerminalScreen } from "./features/terminal/TerminalScreen";
import { ThreadScreen } from "./features/thread/ThreadScreen";
import {
  bootstrapWaveN2State,
  teardownWaveN2State,
  waveN2Registry,
} from "./state/atoms";
import { bootstrapLocalAiState } from "./state/localAiAtoms";
import {
  activeThreadSubTabAtom,
  createNewSession,
  loadPreviewWorkbench,
  openSession,
  refreshInbox,
  sessionsAtom,
  subscribeActiveHostEvents,
  teardownWorkbenchEvents,
  type ThreadSubTab,
} from "./state/workbenchAtoms";
import { SplitLayout, useIsWideViewport } from "./ui/SplitLayout";

const TABS = ["Inbox", "Thread", "Hosts", "Gym"] as const;
type TabId = (typeof TABS)[number];

function TabButton({
  label,
  selected,
  badgeCount,
  onSelect,
}: {
  label: TabId;
  selected: boolean;
  badgeCount?: number;
  onSelect: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onSelect();
    return [tap];
  }, [onSelect]);

  return (
    <View
      layout={{
        flexGrow: 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        paddingVertical: 11,
      }}
      style={{
        background: selected ? "#142632" : "#0B0D10",
        cornerRadius: 12,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={selected ? "#22D3EE" : "#94A3B8"}
        fontSize={13}
        fontWeight={selected ? "semibold" : "regular"}
      >
        {label}
      </Text>
      {badgeCount && badgeCount > 0 ? (
        <View
          layout={{ paddingHorizontal: 5, paddingVertical: 1 }}
          style={{ background: "#2B2110", cornerRadius: 999 }}
        >
          <Text color="#FBBF24" fontSize={10} fontWeight="bold">
            {String(badgeCount)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function QuickActionPill({
  label,
  active,
  onPress,
}: {
  label: string;
  active?: boolean;
  onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onPress();
    return [tap];
  }, [onPress]);

  return (
    <View
      layout={{ paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 }}
      style={{
        background: active ? "#142632" : "#0B0D10",
        borderColor: active ? "#22D3EE" : "#1E242D",
        cornerRadius: 999,
      }}
      gestureRecognizers={gestures}
    >
      <Text color={active ? "#22D3EE" : "#94A3B8"} fontSize={11} fontWeight="semibold">
        {label}
      </Text>
    </View>
  );
}

function PsionicCodeShell() {
  const [activeTab, setActiveTab] = useState<TabId>("Inbox");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const sessions = useAtomValue(sessionsAtom);
  const isWide = useIsWideViewport(840);
  const viewController = useContext(ViewControllerContext);

  const needsInputCount = useMemo(
    () => sessions.filter((s) => s.shelf === "needs_input").length,
    [sessions],
  );

  useEffect(() => {
    bootstrapWaveN2State();
    bootstrapLocalAiState();
    loadPreviewWorkbench();
    void refreshInbox();
    void subscribeActiveHostEvents();
    return () => {
      teardownWorkbenchEvents();
      teardownWaveN2State();
    };
  }, []);

  useEffect(() => {
    return installHardwareKeyboardShortcuts({
      viewController: viewController ?? undefined,
      onCommandPalette: () => setPaletteOpen((v) => !v),
      onDismissPalette: () => {
        setPaletteOpen(false);
        setPreviewOpen(false);
      },
      onNewSession: () => {
        void createNewSession().then((id) => {
          if (id) setActiveTab("Thread");
        });
      },
      onSelectTab: (tab) => {
        setPreviewOpen(false);
        setActiveTab(tab);
      },
      onOpenPreview: () => setPreviewOpen(true),
    });
  }, [viewController]);

  const handleOpenSession = useCallback((sessionId: string) => {
    waveN2Registry.set(activeThreadSubTabAtom, "chat");
    void openSession(sessionId);
    setPreviewOpen(false);
    setActiveTab("Thread");
  }, []);

  const renderThreadSubTab = useCallback((subTab: Exclude<ThreadSubTab, "chat">) => {
    switch (subTab) {
      case "review":
        return <ReviewScreen />;
      case "files":
        return <FilesScreen />;
      case "git":
        return <GitScreen />;
      case "terminal":
        return <TerminalScreen />;
    }
  }, []);

  const mainPane = previewOpen ? (
    <PreviewSheet open={previewOpen} onClose={() => setPreviewOpen(false)} />
  ) : activeTab === "Inbox" && !isWide ? (
    <InboxScreen
      onOpenSession={handleOpenSession}
      onOpenHosts={() => setActiveTab("Hosts")}
    />
  ) : activeTab === "Thread" || (activeTab === "Inbox" && isWide) ? (
    <ThreadScreen
      renderSubTab={renderThreadSubTab}
      onBackToInbox={() => setActiveTab("Inbox")}
    />
  ) : activeTab === "Hosts" ? (
    <HostsScreen />
  ) : (
    <GymScreen />
  );

  return (
    <View
      layout={{
        flexGrow: 1,
        flexDirection: "column",
        justifyContent: "space-between",
        paddingTop: 56,
        paddingBottom: 20,
        paddingHorizontal: 14,
      }}
      style={{ background: "#000000" }}
    >
      {/* Subtle Top Utility Strip (⌘K Command Palette & :port Authenticated Preview) */}
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 8,
          marginBottom: 6,
        }}
      >
        <QuickActionPill
          label="Preview :port"
          active={previewOpen}
          onPress={() => setPreviewOpen((v) => !v)}
        />
        <QuickActionPill
          label="⌘K Commands"
          active={paletteOpen}
          onPress={() => setPaletteOpen((v) => !v)}
        />
      </View>

      {/* Adaptive iPad/Foldable Split or Compact Mobile Main Pane */}
      <View layout={{ flexGrow: 1, flexShrink: 1 }}>
        <SplitLayout
          wide={isWide}
          sidebar={
            <InboxScreen
              onOpenSession={handleOpenSession}
              onOpenHosts={() => {
                setPreviewOpen(false);
                setActiveTab("Hosts");
              }}
            />
          }
          main={mainPane}
        />
      </View>

      {/* Bottom 4-Tab Bar */}
      <View
        layout={{
          flexDirection: "row",
          gap: 6,
          padding: 6,
          marginTop: 10,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 16,
        }}
      >
        {TABS.map((tab) => (
          <TabButton
            key={tab}
            label={tab}
            selected={!previewOpen && activeTab === tab}
            badgeCount={tab === "Inbox" ? needsInputCount : undefined}
            onSelect={() => {
              setPreviewOpen(false);
              setActiveTab(tab);
            }}
          />
        ))}
      </View>

      {/* Hardware Keyboard & Quick Action Command Palette Overlay */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigateTab={(tab) => {
          setPreviewOpen(false);
          setActiveTab(tab);
        }}
        onOpenSession={handleOpenSession}
        onOpenPreview={() => setPreviewOpen(true)}
      />
    </View>
  );
}

export function PsionicCodeApp() {
  return (
    <RegistryContext.Provider value={waveN2Registry}>
      <PsionicCodeShell />
    </RegistryContext.Provider>
  );
}
