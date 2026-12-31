import { RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import { Text, View } from "nitro-ui-renderer";
import type { SectionHeaderProps } from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export type { SectionHeaderProps };

export function SectionHeader({
  title,
  count,
  actionLabel,
  onAction,
  actionDisabled = false,
  actionVariant = "primary",
  showAction = true,
}: SectionHeaderProps) {
  const isTextVariant = actionVariant === "text";

  return (
    <View layout={{ gap: SPACING.sm }}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.sm,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "baseline", gap: SPACING.xs, flex: 1 }}>
          <Text
            color={THEME.inkPrimary}
            fontWeight="bold"
            fontSize={16}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {title}
          </Text>
          {typeof count === "number" && count > 0 ? (
            <Text
              color={THEME.inkSecondary}
              fontWeight="regular"
              fontSize={13}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {String(count)}
            </Text>
          ) : null}
        </View>

        {showAction && actionLabel ? (
          <NativePressable
            disabled={actionDisabled}
            accessibilityTitle={actionLabel}
            onPress={onAction}
            layout={{
              paddingHorizontal: isTextVariant ? SPACING.xs : SPACING.md,
              paddingVertical: isTextVariant ? SPACING.xxs : SPACING.xs,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{
              background: isTextVariant ? "#00000000" : THEME.inkPrimary,
              cornerRadius: RADIUS.pill,
              opacity: actionDisabled ? 0.45 : 1,
            }}
          >
            <Text
              color={isTextVariant ? THEME.inkSecondary : THEME.bg}
              fontWeight={isTextVariant ? "medium" : "bold"}
              fontSize={13}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {actionLabel}
            </Text>
          </NativePressable>
        ) : null}
      </View>
      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
    </View>
  );
}
