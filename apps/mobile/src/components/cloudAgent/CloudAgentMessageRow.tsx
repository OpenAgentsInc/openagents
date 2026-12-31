import { Text, View } from "nitro-ui-renderer";
import {
  type CloudAgentMessage,
  formatToolCallLabel,
  formatToolCallOutputPreview,
  getPlanStepGlyph,
  getToolCallStatusTone,
} from "../../host/cloudAgentThreadModel.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { openExternalUrl } from "../../ui/haptics.ts";
import { RichMarkdownDocument } from "../../ui/MarkdownBlocks.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface CloudAgentMessageRowProps {
  readonly message: CloudAgentMessage;
  readonly expandedToolIds: Readonly<Record<string, boolean>>;
  readonly onToggleToolExpanded: (toolId: string) => void;
}

const TOOL_TONE_COLOR = {
  accent: THEME.accent,
  danger: THEME.danger,
  ok: THEME.ok,
} as const;

export function CloudAgentMessageRow(props: CloudAgentMessageRowProps) {
  const { message: msg, expandedToolIds, onToggleToolExpanded } = props;

  if (msg.role === "user") {
    return (
      <View
        layout={{
          alignSelf: "flex-end",
          maxWidth: "85%",
          paddingHorizontal: SPACING.md,
          paddingVertical: SPACING.sm,
        }}
        style={{ background: THEME.surface2, cornerRadius: RADIUS.container }}
      >
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.regular} fontSize={15}>
          {msg.content}
        </Text>
      </View>
    );
  }

  return (
    <View layout={{ paddingVertical: SPACING.xxs, gap: SPACING.xs }}>
      {msg.planSteps && msg.planSteps.length > 0 ? (
        <View
          layout={{ padding: SPACING.sm, gap: SPACING.xxs }}
          style={{ background: THEME.surface1, cornerRadius: RADIUS.container }}
        >
          {msg.planSteps.map((step, sIdx) => (
            <Text
              key={`${msg.id}-step-${sIdx}`}
              color={step.status === "completed" ? THEME.ok : THEME.inkSecondary}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={13}
            >
              {getPlanStepGlyph(step.status)} {step.title}
            </Text>
          ))}
        </View>
      ) : null}

      {msg.toolCalls && msg.toolCalls.length > 0 ? (
        <View layout={{ gap: SPACING.xxs }}>
          {msg.toolCalls.map((tc) => {
            const open = Boolean(expandedToolIds[tc.id]);
            const dot = TOOL_TONE_COLOR[getToolCallStatusTone(tc.status)];
            return (
              <View key={tc.id}>
                <Pressable
                  onPress={() => onToggleToolExpanded(tc.id)}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: SPACING.xs,
                    paddingVertical: SPACING.xxs,
                  }}
                >
                  <View
                    layout={{ width: 6, height: 6 }}
                    style={{ background: dot, cornerRadius: RADIUS.pill }}
                  />
                  <Text
                    color={THEME.inkSecondary}
                    font={PSIONIC_FONTS.mono.regular}
                    fontSize={12}
                    numberOfLines={1}
                    layout={{ flex: 1 }}
                  >
                    {formatToolCallLabel(tc)}
                  </Text>
                </Pressable>
                {open && tc.outputPreview ? (
                  <View
                    layout={{ padding: SPACING.xs, marginTop: SPACING.xxs }}
                    style={{ background: THEME.surface1, cornerRadius: RADIUS.container }}
                  >
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={11}
                    >
                      {formatToolCallOutputPreview(tc.outputPreview)}
                    </Text>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      {msg.content.trim().length > 0 ? (
        <RichMarkdownDocument
          markdown={msg.content}
          fontSize={15}
          lineHeight={22}
          selectable={true}
          onLinkPress={openExternalUrl}
        />
      ) : null}
    </View>
  );
}
