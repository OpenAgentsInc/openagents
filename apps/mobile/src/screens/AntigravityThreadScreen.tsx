import { useKeyboardInset, useSafeAreaInsets, View } from "nitro-ui-renderer";
import { ComposerInput } from "../components/ComposerInput.tsx";
import {
  AntigravityRollbackPill,
  AntigravityThreadHeader,
} from "../components/antigravity/AntigravityThreadHeader.tsx";
import { AntigravityThreadPopover } from "../components/antigravity/AntigravityThreadPopover.tsx";
import { AntigravityTranscriptList } from "../components/antigravity/AntigravityTranscriptList.tsx";
import type {
  AntigravityExecutionMode,
  AntigravityTransportKind,
} from "../host/antigravityClient.ts";
import type { PairedHostRecord } from "../host/hostClient.ts";
import { useAntigravityThreadController } from "../host/useAntigravityThreadController.ts";
import { SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface AntigravityThreadScreenProps {
  readonly host: PairedHostRecord | null;
  readonly sessionId: string;
  readonly initialTitle?: string;
  readonly initialCwd?: string;
  readonly initialModel?: string;
  readonly initialMode?: AntigravityExecutionMode;
  readonly directBridgeUrl?: string;
  readonly initialTransport?: AntigravityTransportKind;
  readonly initialPrompt?: string;
  readonly onBack: () => void;
}

export function AntigravityThreadScreen(props: AntigravityThreadScreenProps) {
  const safeArea = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const ctrl = useAntigravityThreadController(props);

  const noticeText =
    ctrl.actionNotice ??
    (ctrl.thread.compactionActive
      ? "Compacting conversation context…"
      : ctrl.thread.backgroundHoldActive
        ? "Holding turn open for background command…"
        : null);

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <AntigravityThreadHeader
        safeAreaTop={safeArea.top}
        isNewBlankChat={ctrl.isNewBlankChat}
        isStreaming={ctrl.isStreaming}
        title={ctrl.thread.title}
        currentAction={ctrl.thread.currentAction}
        popoverOpen={ctrl.activePopover !== null}
        noticeText={noticeText}
        onBack={props.onBack}
        onToggleMenu={() => ctrl.setActivePopover((p) => (p === "menu" ? null : "menu"))}
      />

      <AntigravityTranscriptList
        thread={ctrl.thread}
        isNewBlankChat={ctrl.isNewBlankChat}
        isStreaming={ctrl.isStreaming}
        busyAction={ctrl.busyAction}
        onReusePrompt={ctrl.handleReusePrompt}
        onResolveApproval={(reqId, opt) => void ctrl.handleResolveApproval(reqId, opt)}
        onAnswerQuestion={(reqId, ans) => void ctrl.handleAnswerQuestion(reqId, ans)}
        onRetryText={(txt) => void ctrl.handleSend(txt)}
        onOpenModelPicker={() => ctrl.setActivePopover("model")}
        onStop={() => void ctrl.handleStop()}
      />

      {ctrl.activePopover ? (
        <AntigravityThreadPopover
          activePopover={ctrl.activePopover}
          thread={ctrl.thread}
          activeModelMeta={ctrl.activeModelMeta}
          supportedEfforts={ctrl.supportedEfforts}
          onSelectPopover={ctrl.setActivePopover}
          onSwitchModel={(modelId) => void ctrl.handleSwitchModel(modelId)}
          onSwitchEffort={(effort) => void ctrl.handleSwitchEffort(effort)}
          onSwitchMode={(mode) => void ctrl.handleSwitchMode(mode)}
          onSelectCommand={ctrl.handleSelectSlashCommand}
        />
      ) : null}

      {ctrl.rollbackTarget ? (
        <AntigravityRollbackPill
          turnIndex={ctrl.rollbackTarget.turnIndex}
          onCancel={() => ctrl.setRollbackTarget(null)}
        />
      ) : null}

      <View
        layout={{
          paddingHorizontal: SCREEN_MARGIN.feed,
          paddingTop: SPACING.xs,
          paddingBottom: Math.max(
            SPACING.md,
            keyboardInset > 0 ? keyboardInset + SPACING.xs : safeArea.bottom + SPACING.xs,
          ),
        }}
        style={{ background: THEME.bg }}
      >
        <ComposerInput
          placeholder={
            ctrl.isStreaming
              ? "Steer Antigravity…"
              : ctrl.rollbackTarget
                ? "Edit prompt…"
                : "Ask Antigravity"
          }
          streaming={ctrl.isStreaming}
          onStop={() => void ctrl.handleStop()}
          onSend={(text) => void ctrl.handleSend(text)}
          onAttach={() => ctrl.setActivePopover((p) => (p === "menu" ? null : "menu"))}
          prefill={ctrl.prefill}
          hideAttach={false}
          hideMic={false}
        />
      </View>
    </View>
  );
}
