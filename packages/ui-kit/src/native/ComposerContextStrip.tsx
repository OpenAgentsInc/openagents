import { RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import type {
  ComposerContextChip,
  ComposerContextStripProps,
  QueuedPromptEntry,
} from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export type { ComposerContextChip, ComposerContextStripProps, QueuedPromptEntry };

export function ComposerContextStrip({
  attachments = [],
  contextChips = [],
  queuedPrompts = [],
  onRemoveAttachment,
  onRemoveContextChip,
  onEditQueued,
  onRemoveQueued,
  onSendQueuedNow,
}: ComposerContextStripProps) {
  const hasChips = attachments.length > 0 || contextChips.length > 0;
  const hasQueued = queuedPrompts.length > 0;

  if (!hasChips && !hasQueued) {
    return null;
  }

  return (
    <View layout={{ gap: SPACING.xs }}>
      {hasQueued ? (
        <View layout={{ gap: SPACING.xxs }}>
          {queuedPrompts.map((entry) => (
            <View
              key={entry.id}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: SPACING.xs,
                paddingHorizontal: SPACING.sm,
                paddingVertical: SPACING.xs,
                borderWidth: 1,
              }}
              style={{
                background: THEME.surface1,
                borderColor: THEME.border,
                cornerRadius: RADIUS.container,
              }}
            >
              <View layout={{ flex: 1, gap: 2 }}>
                <Text
                  color={THEME.inkMuted}
                  fontWeight="medium"
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  Queued
                </Text>
                <Text
                  color={THEME.inkPrimary}
                  fontWeight="regular"
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {entry.text}
                </Text>
              </View>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
                {onSendQueuedNow ? (
                  <NativePressable
                    accessibilityTitle="Send queued prompt now"
                    onPress={() => onSendQueuedNow(entry)}
                    layout={{ paddingHorizontal: SPACING.xs, paddingVertical: 4 }}
                  >
                    <Text
                      color={THEME.inkPrimary}
                      fontWeight="medium"
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      Send
                    </Text>
                  </NativePressable>
                ) : null}
                {onEditQueued ? (
                  <NativePressable
                    accessibilityTitle="Edit queued prompt"
                    onPress={() => onEditQueued(entry)}
                    layout={{ paddingHorizontal: SPACING.xs, paddingVertical: 4 }}
                  >
                    <Text
                      color={THEME.inkSecondary}
                      fontWeight="medium"
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      Edit
                    </Text>
                  </NativePressable>
                ) : null}
                {onRemoveQueued ? (
                  <NativePressable
                    accessibilityTitle="Remove queued prompt"
                    onPress={() => onRemoveQueued(entry.id)}
                    layout={{ paddingHorizontal: SPACING.xxs, paddingVertical: 4 }}
                  >
                    <Text
                      color={THEME.inkMuted}
                      fontWeight="medium"
                      fontSize={14}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      ×
                    </Text>
                  </NativePressable>
                ) : null}
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {hasChips ? (
        <ScrollView
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          layout={{ flex: 0, height: 32 }}
        >
          <ScrollViewContent
            layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}
          >
            {contextChips.map((chip) => (
              <View
                key={chip.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: SPACING.xxs,
                  paddingHorizontal: SPACING.sm,
                  paddingVertical: 5,
                  borderWidth: 1,
                }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: RADIUS.pill,
                }}
              >
                <Text
                  color={THEME.inkPrimary}
                  fontWeight="medium"
                  fontSize={12}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {chip.label}
                </Text>
                {chip.detail ? (
                  <Text
                    color={THEME.inkMuted}
                    fontWeight="regular"
                    fontSize={11}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {chip.detail}
                  </Text>
                ) : null}
                {chip.removable && onRemoveContextChip ? (
                  <NativePressable
                    accessibilityTitle={`Remove ${chip.label}`}
                    onPress={() => onRemoveContextChip(chip.id)}
                    layout={{ paddingLeft: 2 }}
                  >
                    <Text
                      color={THEME.inkMuted}
                      fontWeight="medium"
                      fontSize={13}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      ×
                    </Text>
                  </NativePressable>
                ) : null}
              </View>
            ))}

            {attachments.map((att) => (
              <View
                key={att.id}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: SPACING.xxs,
                  paddingHorizontal: SPACING.sm,
                  paddingVertical: 5,
                  borderWidth: 1,
                }}
                style={{
                  background: THEME.surface0,
                  borderColor: THEME.borderStrong,
                  cornerRadius: RADIUS.pill,
                }}
              >
                <Text
                  color={THEME.inkSecondary}
                  fontWeight="medium"
                  fontSize={12}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {att.name}
                </Text>
                {onRemoveAttachment ? (
                  <NativePressable
                    accessibilityTitle={`Remove ${att.name}`}
                    onPress={() => onRemoveAttachment(att.id)}
                    layout={{ paddingLeft: 2 }}
                  >
                    <Text
                      color={THEME.inkMuted}
                      fontWeight="medium"
                      fontSize={13}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      ×
                    </Text>
                  </NativePressable>
                ) : null}
              </View>
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}
    </View>
  );
}
