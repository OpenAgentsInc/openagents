import { Text, useKeyboardInset, useSafeAreaInsets, View } from "nitro-ui-renderer";
import { ComposerInput } from "../components/ComposerInput.tsx";
import { ChatComposerPopover } from "../components/chat/ChatComposerPopover.tsx";
import { ChatThreadHeader } from "../components/chat/ChatThreadHeader.tsx";
import { ChatTranscriptFeed } from "../components/chat/ChatTranscriptFeed.tsx";
import { saveSessionDraft } from "../host/drafts.ts";
import {
  useChatThreadController,
  type ChatThreadScreenProps,
} from "../host/useChatThreadController.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export type { ChatThreadScreenProps };

export function ChatThreadScreen(props: ChatThreadScreenProps) {
  const safeArea = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const ctrl = useChatThreadController(props);

  const topPadding = Math.max(54, safeArea.top + 8);
  const bottomPadding =
    keyboardInset > 0
      ? safeArea.bottom + keyboardInset + 12
      : Math.max(22, safeArea.bottom + 8);

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <ChatThreadHeader
        topPadding={topPadding}
        headerTitle={ctrl.headerTitle}
        showBareHeader={ctrl.showBareHeader}
        isStreaming={ctrl.isStreaming}
        menuOpen={ctrl.activePopover === "more"}
        sessionModel={props.session.model}
        currentPermMode={ctrl.currentPermMode}
        hasDiffs={ctrl.hasDiffs}
        totalAdditions={ctrl.parsed.totalAdditions}
        totalDeletions={ctrl.parsed.totalDeletions}
        refreshing={ctrl.refreshing}
        hasSettings={Boolean(props.onOpenSettings)}
        hasOpenDiffs={Boolean(props.onOpenDiffs)}
        hasDelete={Boolean(props.onDelete)}
        onBack={props.onBack}
        onToggleMenu={() => ctrl.setActivePopover((p) => (p === "more" ? null : "more"))}
        onOpenSettings={() => {
          ctrl.setActivePopover(null);
          props.onOpenSettings?.("Session");
        }}
        onOpenDiffs={() => {
          ctrl.setActivePopover(null);
          props.onOpenDiffs?.(ctrl.displayTitle, ctrl.parsed.diffs);
        }}
        onRefresh={() => {
          ctrl.setActivePopover(null);
          void ctrl.loadFullTranscript();
        }}
        onDelete={() => {
          ctrl.setActivePopover(null);
          props.onDelete?.(props.session.id);
        }}
      />

      <View layout={{ flex: 1, position: "relative" }}>
        <ChatTranscriptFeed
          host={props.host}
          sessionId={props.session.id}
          displayTitle={ctrl.displayTitle}
          prefs={ctrl.prefs}
          loading={ctrl.loading}
          loadError={ctrl.loadError}
          hasFeedContent={ctrl.hasFeedContent}
          hiddenCount={ctrl.hiddenCount}
          renderedEntries={ctrl.renderedEntries}
          diffs={ctrl.parsed.diffs}
          agentCards={ctrl.agentCards}
          promptByTurn={ctrl.promptByTurn}
          recoveryDiagnosis={ctrl.recoveryDiagnosis}
          sessionOutboxItems={ctrl.sessionOutboxItems}
          optimisticPrompts={ctrl.optimisticPrompts}
          isStreaming={ctrl.isStreaming}
          stopping={ctrl.stopping}
          activeStatus={ctrl.parsed.activeStatus}
          activeElapsed={ctrl.activeElapsed}
          sendError={ctrl.sendError}
          onRetryLoad={() => void ctrl.loadFullTranscript()}
          onShowEarlier={ctrl.showMoreEarlier}
          onReusePrompt={ctrl.handleReuse}
          onSendText={(text) => void ctrl.handleSend(text)}
          onStop={() => void ctrl.handleStop()}
          onApprovalDecision={ctrl.handleApprovalDecision}
          onOpenDiffs={props.onOpenDiffs}
          onOpenConnectApps={props.onOpenConnectApps}
          onOpenHostSettings={() => props.onOpenSettings?.("Plugins")}
          onReconnectHost={props.onReconnectHost}
          onContinueInCloud={props.onContinueInCloud}
          onCapabilitiesRefreshed={() => void props.onCapabilitiesRefreshed?.()}
          onRetryOutbox={(id) => ctrl.outbox.retryItem(id)}
          onDiscardOutbox={(id) => ctrl.outbox.discardItem(id)}
        />
      </View>

      <View
        layout={{
          paddingHorizontal: SCREEN_MARGIN.feed,
          paddingTop: SPACING.xs,
          paddingBottom: bottomPadding,
          gap: SPACING.xs,
        }}
        style={{ background: THEME.bg }}
      >
        {ctrl.activePopover && ctrl.activePopover !== "more" ? (
          <ChatComposerPopover
            activePopover={ctrl.activePopover}
            harnesses={ctrl.harnesses}
            activeHarness={ctrl.activeHarness}
            sessionModel={props.session.model}
            availableModels={ctrl.availableModels}
            currentPermMode={ctrl.currentPermMode}
            currentEffort={ctrl.currentEffort}
            tbenchEnabled={ctrl.tbenchEnabled}
            tbenchLoading={ctrl.tbenchLoading}
            tbenchCatalog={ctrl.tbenchCatalog}
            daytoday={props.capabilities?.daytoday}
            commands={props.capabilities?.commands ?? []}
            agentPersonas={ctrl.agentPersonas}
            hasOpenSettings={Boolean(props.onOpenSettings)}
            hasOpenConnectApps={Boolean(props.onOpenConnectApps)}
            onSelectPopover={ctrl.setActivePopover}
            onAttachImage={() => void ctrl.handleAttachImage()}
            onOpenTBench={ctrl.openTBenchPicker}
            onOpenProfileSettings={() => props.onOpenSettings?.("Profile")}
            onOpenConnectApps={() => props.onOpenConnectApps?.()}
            onApplyQuickConfig={(patch, label) => void ctrl.applyQuickConfig(patch, label)}
            onSlashCommand={(label, action, inserts) =>
              void ctrl.handleSlashCommand(label, action, inserts)
            }
            onMentionPersona={(text) => ctrl.setPrefill({ id: Date.now(), text })}
            onSendText={(text) => void ctrl.handleSend(text)}
            onStartTBenchPrewarm={ctrl.handleStartTBenchPrewarm}
          />
        ) : null}

        {ctrl.configNotice ? (
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ paddingHorizontal: SPACING.xxs }}
          >
            {ctrl.configNotice}
          </Text>
        ) : null}

        <ComposerInput
          placeholder={ctrl.isStreaming ? "Send follow-up or tap Stop…" : "Message OpenAgents"}
          initialDraft={ctrl.initialDraft}
          onDraftChange={(t) => saveSessionDraft(props.session.id, t)}
          attachments={ctrl.attachments}
          onRemoveAttachment={(idx) =>
            ctrl.setAttachments((prev) => prev.filter((_, i) => i !== idx))
          }
          onAttach={() => ctrl.setActivePopover((p) => (p === "attach" ? null : "attach"))}
          dictationFallback={{
            pairedHost: () => ({
              activeUrl: props.host.activeUrl,
              sessionToken: props.host.sessionToken,
            }),
          }}
          hideMic={false}
          streaming={ctrl.isStreaming}
          prefill={ctrl.prefill}
          onSend={(text) => void ctrl.handleSend(text)}
          onStop={() => void ctrl.handleStop()}
        />
      </View>
    </View>
  );
}
