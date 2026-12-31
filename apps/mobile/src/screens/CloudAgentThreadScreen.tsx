import {
  ScrollView,
  ScrollViewContent,
  Text,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { CloudAgentComposerBar } from "../components/cloudAgent/CloudAgentComposerBar.tsx";
import { CloudAgentDiffCard } from "../components/cloudAgent/CloudAgentDiffCard.tsx";
import { CloudAgentMessageRow } from "../components/cloudAgent/CloudAgentMessageRow.tsx";
import { CloudAgentThreadHeader } from "../components/cloudAgent/CloudAgentThreadHeader.tsx";
import { useCloudAgentThreadController } from "../host/useCloudAgentThreadController.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { RADIUS, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface CloudAgentThreadScreenProps {
  readonly agentId: string;
  readonly initialName?: string;
  readonly onBack: () => void;
}

/**
 * Synced Cloud Antigravity Agent thread following `docs/DESIGN_GUIDE.md` Blueprint C:
 * - 3-slot header: `[<]` | 1-line dynamic title/status | `[...]` overflow
 * - Edge-to-edge transcript + quiet live activity row
 * - Single clean composer bar (zero permanent chip strip)
 */
export function CloudAgentThreadScreen(props: CloudAgentThreadScreenProps) {
  const safeArea = useSafeAreaInsets();
  const controller = useCloudAgentThreadController({
    agentId: props.agentId,
    initialName: props.initialName,
    onBack: props.onBack,
  });

  const topPad = Math.max(52, safeArea.top + SPACING.xs);

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <CloudAgentThreadHeader
        topPad={topPad}
        headerTitle={controller.headerTitle}
        menuOpen={controller.menuOpen}
        showDiff={controller.showDiff}
        isRunning={controller.isRunning}
        onBack={props.onBack}
        onToggleMenu={controller.toggleMenu}
        onToggleDiff={() => void controller.handleToggleDiff()}
        onStop={() => void controller.handleStop()}
        onDelete={() => void controller.handleDelete()}
      />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: SPACING.md,
            paddingTop: SPACING.md,
            paddingBottom: SPACING.lg,
            gap: SPACING.md,
          }}
        >
          {controller.error ? (
            <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
              {controller.error}
            </Text>
          ) : null}
          {controller.agent?.lastError ? (
            <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
              {controller.agent.lastError}
            </Text>
          ) : null}

          {controller.showDiff ? <CloudAgentDiffCard diffData={controller.diffData} /> : null}

          {(controller.agent?.messages ?? []).map((msg) => (
            <CloudAgentMessageRow
              key={msg.id}
              message={msg}
              expandedToolIds={controller.expandedToolIds}
              onToggleToolExpanded={controller.toggleToolExpanded}
            />
          ))}

          {controller.isRunning ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
              <View
                layout={{ width: 6, height: 6 }}
                style={{ background: THEME.accent, cornerRadius: RADIUS.pill }}
              />
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                {controller.agent?.activeActivity || "Running in sandbox…"}
              </Text>
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>

      <CloudAgentComposerBar
        inputRef={controller.inputRef}
        draft={controller.draft}
        sending={controller.sending}
        isRunning={controller.isRunning}
        bottomInset={safeArea.bottom}
        onChangeDraft={controller.setDraft}
        onSubmit={() => void controller.handleSend(controller.isRunning)}
      />
    </View>
  );
}
