import { useCallback, useEffect, useMemo, useState } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import { FilesScreen } from "./features/files/FilesScreen";
import { GitScreen } from "./features/git/GitScreen";
import { GymScreen } from "./features/gym/GymScreen";
import { HostsScreen } from "./features/hosts/HostsScreen";
import { InboxScreen } from "./features/inbox/InboxScreen";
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
  loadPreviewWorkbench,
  openSession,
  refreshInbox,
  sessionsAtom,
  subscribeActiveHostEvents,
  teardownWorkbenchEvents,
  type ThreadSubTab,
} from "./state/workbenchAtoms";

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

function PsionicCodeShell() {
  const [activeTab, setActiveTab] = useState<TabId>("Inbox");
  const sessions = useAtomValue(sessionsAtom);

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

  const handleOpenSession = useCallback((sessionId: string) => {
    waveN2Registry.set(activeThreadSubTabAtom, "chat");
    void openSession(sessionId);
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

  return (
    <View
      layout={{
        flexGrow: 1,
        flexDirection: "column",
        justifyContent: "space-between",
        paddingTop: 58,
        paddingBottom: 22,
        paddingHorizontal: 14,
      }}
      style={{ background: "#000000" }}
    >
      <View layout={{ flexGrow: 1, flexShrink: 1 }}>
        {activeTab === "Inbox" ? (
          <InboxScreen
            onOpenSession={handleOpenSession}
            onOpenHosts={() => setActiveTab("Hosts")}
          />
        ) : activeTab === "Thread" ? (
          <ThreadScreen
            renderSubTab={renderThreadSubTab}
            onBackToInbox={() => setActiveTab("Inbox")}
          />
        ) : activeTab === "Hosts" ? (
          <HostsScreen />
        ) : (
          <GymScreen />
        )}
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
            selected={tab === activeTab}
            badgeCount={tab === "Inbox" ? needsInputCount : undefined}
            onSelect={() => setActiveTab(tab)}
          />
        ))}
      </View>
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
