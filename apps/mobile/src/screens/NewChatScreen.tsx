import { useSafeAreaInsets, View } from "nitro-ui-renderer";
import { NewChatCanvas } from "../components/newChat/NewChatCanvas.tsx";
import { NewChatComposerBar } from "../components/newChat/NewChatComposerBar.tsx";
import { NewChatHeader } from "../components/newChat/NewChatHeader.tsx";
import type { NewChatRunMode } from "../host/newChatModel.ts";
import { useNewChatController } from "../host/useNewChatController.ts";
import { SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export type { NewChatRunMode };

export interface NewChatScreenProps {
  readonly initialMode?: NewChatRunMode;
  readonly onBack: () => void;
  readonly onCreatedLocalChat: (sessionId: string) => void;
  readonly onCreatedCloudAgent: (agentId: string, name: string) => void;
  readonly onOpenAccount?: () => void;
}

/**
 * Unified New Chat screen following `docs/DESIGN_GUIDE.md` Blueprint C:
 * - 3-slot header: `[<]` | `Local` / `Cloud` toggle | right spacer
 * - Calm open canvas showing the active repo/workspace (auto-detected, zero popup forms)
 * - Single clean bottom composer bar
 */
export function NewChatScreen(props: NewChatScreenProps) {
  const safeArea = useSafeAreaInsets();
  const controller = useNewChatController({
    initialMode: props.initialMode,
    onCreatedLocalChat: props.onCreatedLocalChat,
    onCreatedCloudAgent: props.onCreatedCloudAgent,
  });

  const topPad = Math.max(52, safeArea.top + SPACING.xs);

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <NewChatHeader
        topPad={topPad}
        mode={controller.mode}
        onBack={props.onBack}
        onSelectMode={controller.selectMode}
      />

      <NewChatCanvas
        mode={controller.mode}
        submitting={controller.submitting}
        workspaceSubtitle={controller.workspaceSubtitle}
        harnesses={controller.harnesses}
        selectedHarnessId={controller.selectedHarnessId}
        selectedModelLabel={controller.selectedModelDisplayLabel}
        canCycleModel={controller.canCycleModel}
        onSelectHarness={controller.selectHarness}
        onCycleModel={controller.cycleModel}
        error={controller.error}
        showCloudLoginCta={controller.mode === "cloud" && !controller.hasCloudToken}
        onOpenAccount={props.onOpenAccount}
      />

      <NewChatComposerBar
        inputRef={controller.inputRef}
        mode={controller.mode}
        draft={controller.draft}
        submitting={controller.submitting}
        bottomInset={safeArea.bottom}
        onChangeDraft={controller.setDraft}
        onSubmit={() => void controller.handleSubmit()}
      />
    </View>
  );
}
