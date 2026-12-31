import { useCallback, useEffect, useState } from "react";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { ConnectionDoctorCard } from "../components/ConnectionDoctorCard.tsx";
import type { PairedHostRecord } from "../host/hostClient.ts";
import { runConnectionDoctor, type ConnectionDoctorReport } from "../host/hostSecurity.ts";
import { BackButton } from "../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { glassSupported } from "../ui/GlassSurface.tsx";
import { GroupedRow, GroupedSection, TogglePill } from "../ui/Grouped.tsx";
import { HIT_TARGET, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export function DeveloperSettingsScreen(props: {
  readonly host?: PairedHostRecord | null;
  readonly onBack: () => void;
  readonly onOpenComponentLibrary: () => void;
  readonly onOpenNotifications?: () => void;
}) {
  const [showCitations, setShowCitations] = useState(true);
  const [pairedBadge, setPairedBadge] = useState(true);
  const [simulatedStream, setSimulatedStream] = useState(false);
  const [doctorReport, setDoctorReport] = useState<ConnectionDoctorReport | null>(null);
  const [doctorBusy, setDoctorBusy] = useState(false);

  const host = props.host;
  const runDoctor = useCallback(() => {
    if (!host) return;
    setDoctorBusy(true);
    void runConnectionDoctor(host)
      .then((rep) => setDoctorReport(rep))
      .finally(() => setDoctorBusy(false));
  }, [host]);

  useEffect(() => {
    if (host) runDoctor();
  }, [host, runDoctor]);

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* Clean 3-Slot Top Bar */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: 58,
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
        style={{ background: THEME.bg }}
      >
        <BackButton onPress={props.onBack} />

        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={17}>
          Developer Settings
        </Text>

        <View layout={{ width: HIT_TARGET, height: HIT_TARGET }} />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            padding: SCREEN_MARGIN.feed,
            gap: SPACING.lg,
            paddingBottom: SPACING.xxl,
          }}
        >
          <GroupedSection
            title="Design System"
            footer="Inspect every OpenAgents Nitro UI component and vector icon live."
          >
            <GroupedRow
              title="Component Library"
              subtitle="42 components · 1,027 vector icons"
              chevron={true}
              onPress={props.onOpenComponentLibrary}
            />
            <GroupedRow
              title="Typography Policy"
              subtitle="Zero system fonts (SF Pro / Roboto disabled)"
              value="Psionic Sans + Mono"
              valueMono={true}
            />
            <GroupedRow
              title="Liquid Glass Surface"
              subtitle="iOS 26 native nitro-ui-glass renderer"
              value={glassSupported ? "Active" : "Fallback"}
              valueMono={true}
            />
          </GroupedSection>

          <GroupedSection title="PREVIEW FLAGS">
            <GroupedRow
              title="Inline Citation Chips"
              subtitle="Show tappable provider badges in assistant messages"
              badge={<TogglePill value={showCitations} onToggle={setShowCitations} />}
            />
            <GroupedRow
              title="Paired Desktop Context Chip"
              subtitle="Display MacBook Pro host badge above composer"
              badge={<TogglePill value={pairedBadge} onToggle={setPairedBadge} />}
            />
            <GroupedRow
              title="Simulated Streaming"
              subtitle="Preview live tool activity & stop button state"
              badge={<TogglePill value={simulatedStream} onToggle={setSimulatedStream} />}
            />
          </GroupedSection>

          {props.host ? (
            <ConnectionDoctorCard
              report={doctorReport}
              loading={doctorBusy}
              onRunDoctor={runDoctor}
            />
          ) : null}

          <GroupedSection title="RUNTIME DIAGNOSTICS">
            {props.onOpenNotifications ? (
              <GroupedRow
                title="E2EE Push Notifications"
                subtitle="Configure Lock Screen & Watch Approve/Deny alerts"
                chevron={true}
                onPress={props.onOpenNotifications}
              />
            ) : null}
            <GroupedRow title="Bundle ID" value="com.openagents.app" valueMono={true} />
            <GroupedRow title="Version" value="1.0.0 (1521)" valueMono={true} />
            <GroupedRow title="Engine" value="Nitro UI 0.6.1" valueMono={true} />
            <GroupedRow title="Transport" value="Ed25519 + SSE" valueMono={true} />
          </GroupedSection>
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
