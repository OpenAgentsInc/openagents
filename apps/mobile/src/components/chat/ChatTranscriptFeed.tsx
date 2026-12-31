import { Keyboard, ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import {
  LiveChoiceCard,
  LiveConnectorAuthCard,
  LiveScheduleProposalCard,
  PlanChecklistCard,
} from "../AgentCards.tsx";
import {
  T3AssistantProseRow,
  T3UserPromptRow,
  ThoughtDisclosureRow,
  TurnErrorCard,
} from "../ChatMessageRows.tsx";
import type { DiffFileModel } from "../DiffView.tsx";
import { HostRecoveryCard } from "../HostRecoveryCard.tsx";
import { OutboxBanner } from "../OutboxBanner.tsx";
import { ThreadLifecycleRow } from "../ThreadExtras.tsx";
import {
  LiveToolActivityRow,
  ToolApprovalCard,
  ToolWorkGroupCard,
} from "../ToolCallCard.tsx";
import type { ExtractedAgentCards } from "../../host/agentCards.ts";
import type { PairedHostRecord } from "../../host/hostClient.ts";
import type { HostRecoveryDiagnosis } from "../../host/hostRecovery.ts";
import type { OutboxApprovalDecision, OutboxItem } from "../../host/outbox.ts";
import type { PsionicMobilePrefs } from "../../host/psionicPrefs.ts";
import type { TranscriptEntry } from "../../host/transcriptParser.ts";
import type { OptimisticPrompt } from "../../host/useChatThreadController.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function ChatTranscriptFeed(props: {
  readonly host: PairedHostRecord;
  readonly sessionId: string;
  readonly displayTitle: string;
  readonly prefs: PsionicMobilePrefs;
  readonly loading: boolean;
  readonly loadError: string | null;
  readonly hasFeedContent: boolean;
  readonly hiddenCount: number;
  readonly renderedEntries: ReadonlyArray<TranscriptEntry>;
  readonly diffs: ReadonlyArray<DiffFileModel>;
  readonly agentCards: ExtractedAgentCards;
  readonly promptByTurn: ReadonlyMap<number, string>;
  readonly recoveryDiagnosis: HostRecoveryDiagnosis | null;
  readonly sessionOutboxItems: ReadonlyArray<OutboxItem>;
  readonly optimisticPrompts: ReadonlyArray<OptimisticPrompt>;
  readonly isStreaming: boolean;
  readonly stopping: boolean;
  readonly activeStatus: string | null | undefined;
  readonly activeElapsed: string | undefined;
  readonly sendError: { readonly message: string; readonly prompt: string } | null;
  readonly onRetryLoad: () => void;
  readonly onShowEarlier: () => void;
  readonly onReusePrompt: (text: string) => void;
  readonly onSendText: (text: string) => void;
  readonly onStop: () => void;
  readonly onApprovalDecision: (approvalId: string, decision: OutboxApprovalDecision) => void;
  readonly onOpenDiffs?: (title: string, diffs: ReadonlyArray<DiffFileModel>) => void;
  readonly onOpenConnectApps?: () => void;
  readonly onOpenHostSettings?: () => void;
  readonly onReconnectHost?: () => Promise<boolean>;
  readonly onContinueInCloud?: () => void;
  readonly onCapabilitiesRefreshed?: () => void;
  readonly onRetryOutbox: (id: string) => void;
  readonly onDiscardOutbox: (id: string) => void;
}) {
  if (props.loading) {
    return (
      <View layout={{ flex: 1, paddingHorizontal: SCREEN_MARGIN.feed, paddingTop: SPACING.xl }}>
        <LiveToolActivityRow status="Loading transcript..." />
      </View>
    );
  }

  if (props.loadError) {
    return (
      <View
        layout={{
          flex: 1,
          paddingHorizontal: SCREEN_MARGIN.entry,
          paddingTop: SPACING.xxl,
          gap: SPACING.md,
        }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={16}>
          Could not load session
        </Text>
        <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
          {props.loadError}
        </Text>
        <Button label="Retry" variant="secondary" size="md" onPress={props.onRetryLoad} />
      </View>
    );
  }

  if (!props.hasFeedContent) {
    return (
      <Pressable
        onPress={() => void Keyboard.dismiss({ animated: true })}
        layout={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: SCREEN_MARGIN.entry,
          gap: SPACING.md,
        }}
      >
        <Icon name="sparkles" size={32} color={THEME.accent} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={24}
          textAlign="center"
        >
          {getTimeGreeting()}
        </Text>
      </Pressable>
    );
  }

  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingTop: 10, paddingBottom: 24, gap: 4 }}>
        {props.hiddenCount > 0 ? (
          <View layout={{ alignItems: "center", paddingVertical: 10 }}>
            <Button
              label={`Show earlier · ${props.hiddenCount} ${props.hiddenCount === 1 ? "item" : "items"}`}
              variant="secondary"
              size="sm"
              onPress={props.onShowEarlier}
            />
          </View>
        ) : null}

        {props.renderedEntries.map((entry) => {
          switch (entry.kind) {
            case "user":
              return (
                <T3UserPromptRow
                  key={entry.id}
                  text={entry.text}
                  timestamp={entry.timestamp}
                  reaction={props.agentCards.userReactions[entry.turnNumber]}
                  onReuse={props.onReusePrompt}
                />
              );
            case "thought":
              return (
                <ThoughtDisclosureRow
                  key={entry.id}
                  headline={entry.headline}
                  text={entry.text}
                  defaultOpen={props.prefs.verboseTranscript}
                />
              );
            case "work_group":
              return (
                <View key={entry.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <ToolWorkGroupCard
                    summary={entry.summary}
                    totalDuration={entry.totalDuration}
                    steps={entry.steps}
                    defaultExpanded={props.prefs.verboseTranscript}
                    onOpenFullDiff={
                      props.diffs.length > 0
                        ? () => props.onOpenDiffs?.(props.displayTitle, props.diffs)
                        : undefined
                    }
                  />
                </View>
              );
            case "assistant":
              return (
                <T3AssistantProseRow
                  key={entry.id}
                  blocks={entry.blocks}
                  fallbackText={entry.text}
                  codeWrap={props.prefs.codeWrap}
                  timestamp={entry.timestamp}
                  metricsLabel={props.prefs.showTokenSpeed ? entry.metricsLabel : undefined}
                  streaming={entry.streaming}
                />
              );
            case "approval":
              return (
                <View key={entry.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <ToolApprovalCard
                    hostLabel={props.host.hostName}
                    title={`Run ${entry.toolName}`}
                    command={entry.command}
                    initialDecision="pending"
                    allowReset={false}
                    onDecision={(decision) => props.onApprovalDecision(entry.approvalId, decision)}
                  />
                </View>
              );
            case "error": {
              const retryPrompt = !entry.aborted
                ? props.promptByTurn.get(entry.turnNumber)
                : undefined;
              return (
                <TurnErrorCard
                  key={entry.id}
                  message={entry.message}
                  aborted={entry.aborted}
                  timestamp={entry.timestamp}
                  onRetry={retryPrompt ? () => props.onSendText(retryPrompt) : undefined}
                />
              );
            }
            case "lifecycle":
              return (
                <View key={entry.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  <ThreadLifecycleRow label={entry.label} detail={entry.detail} />
                </View>
              );
          }
        })}

        {props.agentCards.planChecklists.map((plan) => (
          <View key={plan.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
            <PlanChecklistCard card={plan} />
          </View>
        ))}

        {props.agentCards.choiceCards.map((choice) => (
          <View key={choice.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
            <LiveChoiceCard
              card={choice}
              onSelect={(letter, option) => props.onSendText(`${letter}: ${option.label}`)}
            />
          </View>
        ))}

        {props.agentCards.connectorAuthCards.map((card) => (
          <View key={card.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
            <LiveConnectorAuthCard
              card={card}
              onAuthorize={() => props.onOpenConnectApps?.()}
              onManage={() => props.onOpenConnectApps?.()}
            />
          </View>
        ))}

        {props.agentCards.scheduleProposalCards.map((proposal) => (
          <View key={proposal.id} layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
            <LiveScheduleProposalCard
              card={proposal}
              target={{
                kind: "daemon",
                activeUrl: props.host.activeUrl,
                sessionToken: props.host.sessionToken,
                sessionId: props.sessionId,
              }}
            />
          </View>
        ))}

        {props.recoveryDiagnosis ? (
          <View layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
            <HostRecoveryCard
              host={props.host}
              diagnosis={props.recoveryDiagnosis}
              hostLabel={props.host.hostName}
              onRetryPrompt={(prompt) => {
                if (prompt) props.onSendText(prompt);
              }}
              onReconnect={props.onReconnectHost}
              onContinueInCloud={props.onContinueInCloud}
              onOpenHostSettings={props.onOpenHostSettings}
              onCapabilitiesRefreshed={props.onCapabilitiesRefreshed}
            />
          </View>
        ) : null}

        <OutboxBanner
          items={props.sessionOutboxItems}
          onRetry={props.onRetryOutbox}
          onDiscard={props.onDiscardOutbox}
        />

        {props.optimisticPrompts.map((opt) => (
          <T3UserPromptRow
            key={opt.id}
            text={opt.text}
            timestamp="Sending..."
            onReuse={props.onReusePrompt}
          />
        ))}

        {props.isStreaming ? (
          <View layout={{ paddingHorizontal: 12, paddingVertical: 6 }}>
            <LiveToolActivityRow
              status={
                props.stopping
                  ? "Stopping turn..."
                  : (props.activeStatus ?? "Thinking on your Mac...")
              }
              elapsed={props.activeElapsed}
              onStop={props.onStop}
            />
          </View>
        ) : null}

        {props.sendError ? (
          <TurnErrorCard
            message={props.sendError.message}
            onRetry={() => props.onSendText(props.sendError!.prompt)}
          />
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  );
}
