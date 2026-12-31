import {
  ScrollView,
  ScrollViewContent,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { DrawerShell } from "../components/DrawerShell.tsx";
import { LeftDrawerContent } from "../components/LeftDrawerContent.tsx";
import { UndoToast } from "../components/UndoToast.tsx";
import { HomeCloudAgentsSection } from "../components/home/HomeCloudAgentsSection.tsx";
import { HomeEmptyState } from "../components/home/HomeEmptyState.tsx";
import { HomeHeader } from "../components/home/HomeHeader.tsx";
import { HomeLocalSessionsSection } from "../components/home/HomeLocalSessionsSection.tsx";
import { HomeManualPairingForm } from "../components/home/HomeManualPairingForm.tsx";
import {
  shouldShowHomeEmptyState,
  shouldShowHomeSearchBar,
} from "../host/homeScreenModel.ts";
import { useHomeScreenController } from "../host/useHomeScreenController.ts";
import { SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";
import type { PsionicSettingsTab } from "./PsionicSettingsScreen.tsx";

export interface HomeScreenProps {
  readonly onOpenChat: (sessionId: string) => void;
  readonly onNewChat: (initialMode?: "local" | "cloud") => void;
  readonly onOpenDevSettings: () => void;
  readonly onOpenPsionicSettings: (initialTab?: PsionicSettingsTab) => void;
  readonly onOpenAccount: () => void;
  readonly onOpenConnectApps: () => void;
  readonly onOpenCreateAgent: () => void;
  readonly onOpenRoutines: () => void;
  readonly onOpenWallet: () => void;
  readonly onOpenCloudAgent: (agentId: string, name?: string) => void;
  readonly onOpenAntigravity: () => void;
}

/**
 * Home / Thread List following `docs/DESIGN_GUIDE.md` Blueprint B:
 * - 3-slot header ONLY: `[≡]` | `Chats` | `[+]`
 * - Zero host telemetry cards, zero button walls, zero inline config pill clouds
 * - Flat hairline-separated 2-line rows (`title + timestamp`, `workspace preview`)
 * - Swipe-to-pin/archive/delete via `SwipeActionsRow` + `UndoToast`
 * - `ScrollView` ONLY (never Nitro `List`)
 */
export function HomeScreen(props: HomeScreenProps) {
  const safeArea = useSafeAreaInsets();
  const ctrl = useHomeScreenController({
    onOpenChat: props.onOpenChat,
    onNewChat: props.onNewChat,
  });
  const { app } = ctrl;

  const showSearch = shouldShowHomeSearchBar({
    hasHost: Boolean(app.host),
    sessionCount: app.sessions.length,
    cloudAgentCount: ctrl.cloudAgents.length,
  });
  const showEmptyState = shouldShowHomeEmptyState({
    hasHost: Boolean(app.host),
    cloudAgentCount: ctrl.cloudAgents.length,
    showManual: ctrl.showManual,
  });

  const drawerPanel = (
    <LeftDrawerContent
      sessions={app.sessions}
      pinnedIds={Array.from(app.pinnedIds)}
      hosts={app.savedHosts}
      activeHostServerId={app.host?.serverId ?? null}
      activeHostHealth={app.health}
      routines={app.routines}
      userDisplayName={app.cloudAccount?.profile.displayName ?? "OpenAgents User"}
      planLabel={
        app.cloudAccount && !app.cloudAccount.localOnlyMode
          ? app.cloudAccount.profile.planTier
          : null
      }
      balanceUsdMicros={
        app.cloudAccount && !app.cloudAccount.localOnlyMode
          ? app.cloudAccount.credits.balanceUsdCents * 10_000
          : null
      }
      onSelectSession={(sessionId) => {
        ctrl.setDrawerOpen(false);
        props.onOpenChat(sessionId);
      }}
      onTogglePin={(sessionId) => app.togglePin(sessionId)}
      onNewChat={() => {
        ctrl.setDrawerOpen(false);
        ctrl.handleNewChat();
      }}
      onSelectHost={(serverId) => {
        ctrl.setDrawerOpen(false);
        void app.runConnect(undefined, serverId);
      }}
      onPairComputer={() => {
        ctrl.setDrawerOpen(false);
        ctrl.setShowManual(true);
      }}
      onOpenChats={() => ctrl.setDrawerOpen(false)}
      onToggleRoutine={(routineId, nextEnabled) => app.toggleRoutine(routineId, nextEnabled)}
      onSelectRoutine={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenRoutines();
      }}
      onOpenAccount={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenAccount();
      }}
      onOpenConnectApps={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenConnectApps();
      }}
      onOpenAntigravity={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenAntigravity();
      }}
      onOpenWallet={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenWallet();
      }}
      onOpenAgents={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenCreateAgent();
      }}
      onOpenRoutines={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenRoutines();
      }}
      onOpenPsionicSettings={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenPsionicSettings("Session");
      }}
      onOpenDevSettings={() => {
        ctrl.setDrawerOpen(false);
        props.onOpenDevSettings();
      }}
    />
  );

  return (
    <DrawerShell
      isOpen={ctrl.drawerOpen}
      onClose={() => ctrl.setDrawerOpen(false)}
      reducedMotion={app.prefs.reducedMotion}
      drawer={drawerPanel}
    >
      <View layout={{ flexGrow: 1, position: "relative" }} style={{ background: THEME.bg }}>
        <HomeHeader
          safeAreaTop={safeArea.top}
          showSearch={showSearch}
          errorNotice={ctrl.errorNotice}
          onOpenDrawer={() => ctrl.setDrawerOpen(true)}
          onNewChat={ctrl.handleNewChat}
          onSearchChange={ctrl.setSearchQuery}
        />

        <ScrollView layout={{ flex: 1 }}>
          <ScrollViewContent
            layout={{
              paddingBottom: Math.max(SPACING.xl, safeArea.bottom + SPACING.md),
            }}
          >
            {ctrl.showManual ? (
              <HomeManualPairingForm
                manualUrl={ctrl.manualUrl}
                pairingCode={ctrl.pairingCode}
                connecting={app.connecting}
                onChangeManualUrl={ctrl.setManualUrl}
                onChangePairingCode={ctrl.setPairingCode}
                onConnect={() => void ctrl.handleManualPair()}
                onScanQr={() => void ctrl.handleScanQr()}
                onCancel={() => ctrl.setShowManual(false)}
              />
            ) : null}

            <HomeCloudAgentsSection
              agents={ctrl.filteredCloudAgents}
              totalCloudAgentCount={ctrl.cloudAgents.length}
              hasHost={Boolean(app.host)}
              showSectionLabel={Boolean(app.host && ctrl.filteredSessions.length > 0)}
              searchQuery={ctrl.searchQuery}
              onOpenCloudAgent={props.onOpenCloudAgent}
            />

            {showEmptyState ? (
              <HomeEmptyState
                hasCloudToken={Boolean(ctrl.cloudConfig.token)}
                connecting={app.connecting}
                onStartCloudChat={() => props.onNewChat("cloud")}
                onConnectLocal={() => void app.runConnect()}
                onOpenManualPair={() => ctrl.setShowManual(true)}
              />
            ) : null}

            {app.host ? (
              <HomeLocalSessionsSection
                sessions={ctrl.filteredSessions}
                pinnedIds={app.pinnedIds}
                hasCloudAgentsVisible={ctrl.filteredCloudAgents.length > 0}
                searchQuery={ctrl.searchQuery}
                onOpenSession={ctrl.handleOpenSession}
                onSwipeAction={ctrl.handleSessionSwipeAction}
                onNewChat={ctrl.handleNewChat}
              />
            ) : null}
          </ScrollViewContent>
        </ScrollView>

        <UndoToast action={ctrl.pendingTriage} onUndo={ctrl.handleUndoTriage} />
      </View>
    </DrawerShell>
  );
}
