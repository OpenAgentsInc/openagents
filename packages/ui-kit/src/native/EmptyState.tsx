import { SPACING, THEME } from "@openagentsinc/design-tokens";
import { Text, View } from "nitro-ui-renderer";
import type { EmptyStateProps } from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export type { EmptyStateProps };

export function EmptyState({
  title,
  hint,
  actionLabel,
  onAction,
  layout = "stacked",
}: EmptyStateProps) {
  if (layout === "inline") {
    return (
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.sm,
          paddingVertical: SPACING.md,
        }}
      >
        <Text
          color={THEME.inkSecondary}
          fontWeight="regular"
          fontSize={14}
          lineHeight={20}
          layout={{ flex: 1 }}
        >
          {title}
        </Text>
        {actionLabel ? (
          <NativePressable
            onPress={onAction}
            accessibilityTitle={actionLabel}
            layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.xxs }}
          >
            <Text
              color={THEME.inkPrimary}
              fontWeight="medium"
              fontSize={13}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {actionLabel}
            </Text>
          </NativePressable>
        ) : null}
      </View>
    );
  }

  return (
    <View layout={{ gap: SPACING.xs, paddingVertical: SPACING.lg, alignItems: "flex-start" }}>
      <Text color={THEME.inkPrimary} fontWeight="medium" fontSize={15} lineHeight={21}>
        {title}
      </Text>
      {hint ? (
        <Text color={THEME.inkSecondary} fontWeight="regular" fontSize={13} lineHeight={19}>
          {hint}
        </Text>
      ) : null}
      {actionLabel ? (
        <NativePressable
          onPress={onAction}
          accessibilityTitle={actionLabel}
          layout={{ paddingVertical: SPACING.xs }}
        >
          <Text
            color={THEME.inkPrimary}
            fontWeight="medium"
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {actionLabel}
          </Text>
        </NativePressable>
      ) : null}
    </View>
  );
}
