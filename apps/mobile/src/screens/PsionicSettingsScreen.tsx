import {
  ScrollView,
  ScrollViewContent,
  Text,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { PsionicPluginsTab } from "../components/settings/PsionicPluginsTab.tsx";
import { PsionicProfileTab } from "../components/settings/PsionicProfileTab.tsx";
import { PsionicSessionTab } from "../components/settings/PsionicSessionTab.tsx";
import { PsionicSkillsTab } from "../components/settings/PsionicSkillsTab.tsx";
import type {
  HostHealth,
  PairedHostRecord,
  PsionicHostCapabilities,
  RemoteSessionSummary,
} from "../host/hostClient.ts";
import type { PsionicMobilePrefs } from "../host/psionicPrefs.ts";
import {
  SETTINGS_TABS,
  type PsionicSettingsTab,
} from "../host/psionicSettingsModel.ts";
import { usePsionicSettingsController } from "../host/usePsionicSettingsController.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { SegmentedControl } from "../ui/Controls.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export type { PsionicSettingsTab };

export interface PsionicSettingsScreenProps {
  readonly host: PairedHostRecord;
  readonly health: HostHealth | null;
  readonly capabilities: PsionicHostCapabilities | null;
  readonly prefs: PsionicMobilePrefs;
  readonly recentCwds: ReadonlyArray<string>;
  readonly activeSession?: RemoteSessionSummary | null;
  readonly initialTab?: PsionicSettingsTab;
  readonly onUpdatePrefs: (patch: Partial<PsionicMobilePrefs>) => void;
  readonly onSessionUpdated?: (session: RemoteSessionSummary) => void;
  readonly onRefreshCapabilities: () => Promise<void>;
  readonly onOpenConnectApps?: () => void;
  readonly onBack: () => void;
}

/**
 * Settings screen following `docs/DESIGN_GUIDE.md` Blueprint E:
 * - Clean 3-slot header (zero header text pills)
 * - Flat `GroupedSection` / `GroupedRow` lists with `24pt` section rhythm
 * - Tap-to-pick inline flat lists instead of wrapping pill clouds
 */
export function PsionicSettingsScreen(props: PsionicSettingsScreenProps) {
  const safeArea = useSafeAreaInsets();
  const ctrl = usePsionicSettingsController({
    host: props.host,
    capabilities: props.capabilities,
    prefs: props.prefs,
    activeSession: props.activeSession,
    initialTab: props.initialTab,
    onUpdatePrefs: props.onUpdatePrefs,
    onSessionUpdated: props.onSessionUpdated,
    onRefreshCapabilities: props.onRefreshCapabilities,
  });

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* Clean 3-Slot Header (Zero Header Text Pills) */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: Math.max(54, safeArea.top + SPACING.xs),
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
        style={{ background: THEME.bg }}
      >
        <BackButton onPress={props.onBack} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={17}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {ctrl.activeSession ? "Session Settings" : "Psionic Settings"}
        </Text>
        <View layout={{ width: HIT_TARGET, height: HIT_TARGET }} />
      </View>

      {/* Tabs */}
      <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingBottom: SPACING.sm }}>
        <SegmentedControl
          options={SETTINGS_TABS}
          value={ctrl.tab}
          onChange={(next) => ctrl.setTab(next as PsionicSettingsTab)}
        />
      </View>

      {ctrl.feedback ? (
        <Pressable
          onPress={ctrl.clearFeedback}
          layout={{
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingBottom: SPACING.xs,
          }}
        >
          <Text color={THEME.accent} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
            {ctrl.feedback}
          </Text>
        </Pressable>
      ) : null}

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingTop: SPACING.md,
            paddingBottom: Math.max(SPACING.xxl, safeArea.bottom + SPACING.lg),
            gap: SPACING.lg,
          }}
        >
          {ctrl.tab === "Session" ? (
            <PsionicSessionTab
              host={props.host}
              health={props.health}
              setup={ctrl.setup}
              prefs={props.prefs}
              recentCwds={props.recentCwds}
              activeSession={ctrl.activeSession}
              availableModels={ctrl.availableModels}
              currentModel={ctrl.currentModel}
              currentPermission={ctrl.currentPermission}
              currentEffort={ctrl.currentEffort}
              currentStrategyLabel={ctrl.currentStrategyLabel}
              openPicker={ctrl.openPicker}
              busyKey={ctrl.busyKey}
              onTogglePicker={ctrl.togglePicker}
              onClosePicker={ctrl.closePicker}
              onUpdatePrefs={props.onUpdatePrefs}
              onApplySessionPatch={ctrl.applySessionPatch}
              onRunSessionAction={ctrl.runSessionAction}
              onOpenConnectApps={props.onOpenConnectApps}
              onFeedback={ctrl.flashFeedback}
            />
          ) : null}

          {ctrl.tab === "Profile" ? (
            <PsionicProfileTab
              daytoday={ctrl.daytoday}
              openPicker={ctrl.openPicker}
              onTogglePicker={ctrl.togglePicker}
              onUpdateDayToDay={ctrl.handleUpdateDayToDay}
              onTogglePlugin={ctrl.handleTogglePlugin}
            />
          ) : null}

          {ctrl.tab === "Plugins" ? (
            <PsionicPluginsTab
              pluginsSnap={ctrl.pluginsSnap}
              filteredPlugins={ctrl.filteredPlugins}
              busy={ctrl.busyKey !== null}
              onChangeFilter={ctrl.setPluginFilter}
              onTogglePlugin={ctrl.handleTogglePlugin}
              onResetDefaults={() => ctrl.handleBulkPlugins("reset-defaults")}
            />
          ) : null}

          {ctrl.tab === "Skills" ? (
            <PsionicSkillsTab
              filteredSkills={ctrl.filteredSkills}
              onChangeFilter={ctrl.setSkillFilter}
              onToggleSkill={ctrl.handleToggleSkill}
            />
          ) : null}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
