import { useCallback, useEffect, useMemo, useState } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import { PsiHighlights } from "psi-highlights";
import { PsiPlatform } from "psi-platform";
import { FilesScreen } from "./features/files/FilesScreen";
import { GitScreen } from "./features/git/GitScreen";
import { HostsScreen } from "./features/hosts/HostsScreen";
import { InboxScreen } from "./features/inbox/InboxScreen";
import { ReviewScreen } from "./features/review/ReviewScreen";
import { TerminalScreen } from "./features/terminal/TerminalScreen";
import { ThreadScreen } from "./features/thread/ThreadScreen";
import {
  bootstrapWaveN2State,
  cloudSummaryAtom,
  outboxItemsAtom,
  pairedHostsAtom,
  pushStatusAtom,
  teardownWaveN2State,
  waveN2Registry,
} from "./state/atoms";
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

function GymPlaceholderScreen() {
  const pairedHosts = useAtomValue(pairedHostsAtom);
  const outboxItems = useAtomValue(outboxItemsAtom);
  const pushStatus = useAtomValue(pushStatusAtom);
  const cloudSummary = useAtomValue(cloudSummaryAtom);

  const probe = useMemo(() => {
    try {
      const platform = new PsiPlatform();
      const build = platform.getAppBuild();
      const highlights = new PsiHighlights();
      const tokens = highlights.tokenize("fn main() -> u64 { 42 }\n", 1);
      return {
        host: `${build.deviceName} · iOS ${build.systemVersion}`,
        version: build.version,
        tokens: tokens ? Math.floor(tokens.byteLength / 8) : 0,
      };
    } catch {
      return { host: "Psionic Code Mobile", version: "0.7.0", tokens: 0 };
    }
  }, []);

  return (
    <View layout={{ flexDirection: "column", gap: 16, paddingHorizontal: 4, paddingTop: 8 }}>
      <View
        layout={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 5 }}
        style={{ background: "#0E1A24", borderColor: "#1F3B4D", cornerRadius: 999 }}
      >
        <Text color="#22D3EE" fontSize={11} fontWeight="bold">
          ON-DEVICE AI · WAVE N4 NEXT
        </Text>
      </View>

      <Text color="#F8FAFC" fontSize={26} fontWeight="bold">
        Local AI &amp; Fenix
      </Text>

      <Text color="#94A3B8" fontSize={14}>
        Zealot Metal/NEON Gym · Dragoon &amp; Qwen3 local models · 120 Hz Duplex Voice · Fenix PMW1 WASI Cartridges.
      </Text>

      <View
        layout={{ flexDirection: "column", gap: 10, padding: 16, borderWidth: 1 }}
        style={{ background: "#0B0D10", borderColor: "#1E242D", cornerRadius: 14 }}
      >
        <Text color="#E2E8F0" fontSize={14} fontWeight="semibold">
          Runtime Readiness
        </Text>
        <Text color="#22D3EE" fontSize={13} numberOfLines={1} iosRenderer="core-text">
          {`• Device: ${probe.host} (v${probe.version})`}
        </Text>
        <Text color="#34D399" fontSize={13} numberOfLines={1} iosRenderer="core-text">
          {`• E2EE Push Key: ${pushStatus?.keyFingerprint ?? "ready"}`}
        </Text>
        <Text color="#CBD5E1" fontSize={13}>
          {`• Paired Hosts: ${pairedHosts.length} · Outbox: ${outboxItems.length} · Lexer: ${probe.tokens} tok`}
        </Text>
        <Text color="#94A3B8" fontSize={12}>
          {cloudSummary.configured
            ? `• Cloud Mirror: Mode 2 OA3E v3 (${cloudSummary.email ?? "connected"})`
            : "• Cloud Mirror: Mode 1 Zero Cloud (strict local isolation)"}
        </Text>
      </View>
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
          <GymPlaceholderScreen />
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
