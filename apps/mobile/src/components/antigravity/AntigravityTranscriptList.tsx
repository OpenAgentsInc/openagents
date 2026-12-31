import { Keyboard, ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import {
  AntigravityApprovalCard,
  AntigravityPlanCard,
  AntigravityQuestionCard,
  AntigravitySoftQuotaBanner,
  AntigravitySubagentShelf,
} from "../AntigravityCards.tsx";
import {
  CopyPill,
  T3UserPromptRow,
  ThoughtDisclosureRow,
} from "../ChatMessageRows.tsx";
import { LiveToolActivityRow, ToolWorkGroupCard } from "../ToolCallCard.tsx";
import {
  toToolWorkSteps,
  type AntigravityApprovalOption,
  type AntigravityThreadState,
} from "../../host/antigravityClient.ts";
import { PillBadge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { RichMarkdownDocument } from "../../ui/MarkdownBlocks.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export function AntigravityTranscriptList(props: {
  readonly thread: AntigravityThreadState;
  readonly isNewBlankChat: boolean;
  readonly isStreaming: boolean;
  readonly busyAction: boolean;
  readonly onReusePrompt: (text: string, turnIndex?: number) => void;
  readonly onResolveApproval: (requestId: string, option: AntigravityApprovalOption) => void;
  readonly onAnswerQuestion: (
    requestId: string,
    answer: { readonly optionId?: string; readonly text?: string },
  ) => void;
  readonly onRetryText: (text: string) => void;
  readonly onOpenModelPicker: () => void;
  readonly onStop: () => void;
}) {
  const { thread } = props;

  if (props.isNewBlankChat) {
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
      <ScrollViewContent
        layout={{
          paddingTop: SPACING.sm,
          paddingBottom: SPACING.lg,
          gap: SPACING.sm,
        }}
      >
        {thread.subagents.length > 0 ? (
          <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}>
            <AntigravitySubagentShelf subagents={thread.subagents} />
          </View>
        ) : null}

        {thread.softQuotaNotice ? (
          <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}>
            <AntigravitySoftQuotaBanner
              notice={thread.softQuotaNotice}
              onSwitchModel={props.onOpenModelPicker}
            />
          </View>
        ) : null}

        {thread.items.map((item) => {
          switch (item.kind) {
            case "user":
              return (
                <View key={item.id} layout={{ gap: 2 }}>
                  <T3UserPromptRow
                    text={item.text}
                    timestamp={item.timestamp}
                    onReuse={(txt) => props.onReusePrompt(txt, item.turnIndex)}
                  />
                </View>
              );

            case "thought":
              return (
                <ThoughtDisclosureRow
                  key={item.id}
                  headline={item.headline}
                  text={item.text}
                />
              );

            case "assistant":
              return (
                <Pressable
                  key={item.id}
                  onPress={() => void Keyboard.dismiss({ animated: true })}
                  layout={{ paddingHorizontal: 18, paddingVertical: 6, gap: 8 }}
                >
                  <RichMarkdownDocument
                    markdown={item.text}
                    fontSize={15}
                    lineHeight={22}
                    selectable={true}
                  />
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      {item.streaming ? (
                        <PillBadge label="STREAMING" tone="accent" mono={true} />
                      ) : null}
                    </View>
                    {!item.streaming ? <CopyPill text={item.text} /> : null}
                  </View>
                </Pressable>
              );

            case "tool_group":
              return (
                <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 2 }}>
                  <ToolWorkGroupCard
                    summary={item.summary}
                    totalDuration={item.totalDuration}
                    steps={toToolWorkSteps(item.tools)}
                  />
                </View>
              );

            case "plan":
              return (
                <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 2 }}>
                  <AntigravityPlanCard steps={item.steps} />
                </View>
              );

            case "approval":
              return (
                <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 3 }}>
                  <AntigravityApprovalCard
                    approval={item.approval}
                    busy={props.busyAction}
                    onResolve={props.onResolveApproval}
                  />
                </View>
              );

            case "question":
              return (
                <View key={item.id} layout={{ paddingHorizontal: 14, paddingVertical: 3 }}>
                  <AntigravityQuestionCard
                    question={item.question}
                    busy={props.busyAction}
                    onAnswer={props.onAnswerQuestion}
                  />
                </View>
              );

            case "error":
              return (
                <View
                  key={item.id}
                  layout={{
                    marginHorizontal: 14,
                    padding: 13,
                    gap: 8,
                    borderWidth: 1,
                  }}
                  style={{
                    background: THEME.dangerBg,
                    borderColor: THEME.dangerBorder,
                    cornerRadius: 16,
                  }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Icon name="exclamationmark.triangle" size={14} color={THEME.danger} />
                    <Text
                      color={THEME.danger}
                      font={PSIONIC_FONTS.sans.semibold}
                      fontSize={13}
                      layout={{ flex: 1 }}
                    >
                      Antigravity Turn Error
                    </Text>
                  </View>
                  <Text
                    color={THEME.inkSecondary}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={13}
                    lineHeight={18}
                  >
                    {item.message}
                  </Text>
                  {item.retryable ? (
                    <Button
                      label="Retry Turn"
                      variant="secondary"
                      size="sm"
                      onPress={() => {
                        const lastUser = [...thread.items]
                          .reverse()
                          .find((it) => it.kind === "user");
                        if (lastUser && lastUser.kind === "user") {
                          props.onRetryText(lastUser.text);
                        }
                      }}
                    />
                  ) : null}
                </View>
              );
          }
        })}

        {props.isStreaming ? (
          <View layout={{ paddingHorizontal: SPACING.sm }}>
            <LiveToolActivityRow
              status={thread.currentAction ?? "Antigravity is working…"}
              onStop={props.onStop}
            />
          </View>
        ) : null}
      </ScrollViewContent>
    </ScrollView>
  );
}
