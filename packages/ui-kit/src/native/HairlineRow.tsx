import { HIT_TARGET, RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import type { ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { HairlineRowContractProps } from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export interface HairlineRowProps extends HairlineRowContractProps {
  readonly trailing?: ReactNode;
  readonly showTopDivider?: boolean | undefined;
  readonly showBottomDivider?: boolean | undefined;
  readonly multilineTitle?: boolean | undefined;
}

export function HairlineRow({
  title,
  subtitle,
  meta,
  badge,
  trailing,
  onPress,
  disabled = false,
  showTopDivider = false,
  showBottomDivider = true,
  multilineTitle = false,
}: HairlineRowProps) {
  const body = (
    <View layout={{ flex: 1, gap: SPACING.xxs }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
        {multilineTitle ? (
          <Text
            color={THEME.inkPrimary}
            fontWeight="regular"
            fontSize={15}
            lineHeight={21}
            numberOfLines={2}
            layout={{ flex: 1 }}
          >
            {title}
          </Text>
        ) : (
          <Text
            color={THEME.inkPrimary}
            fontWeight="medium"
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flexShrink: 1 }}
          >
            {title}
          </Text>
        )}
        {badge ? (
          <View
            layout={{ paddingHorizontal: SPACING.xs, paddingVertical: 2, borderWidth: 1 }}
            style={{
              background: THEME.surface1,
              borderColor: THEME.border,
              cornerRadius: RADIUS.pill,
            }}
          >
            <Text
              color={THEME.inkSecondary}
              fontWeight="medium"
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {badge}
            </Text>
          </View>
        ) : null}
      </View>
      {subtitle ? (
        <Text
          color={THEME.inkSecondary}
          fontWeight="regular"
          fontSize={13}
          lineHeight={18}
          numberOfLines={2}
        >
          {subtitle}
        </Text>
      ) : null}
      {meta ? (
        <Text
          color={THEME.inkMuted}
          fontWeight="regular"
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {meta}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View>
      {showTopDivider ? (
        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      ) : null}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.sm,
          paddingVertical: SPACING.sm,
          minHeight: HIT_TARGET,
        }}
        style={{ opacity: disabled ? 0.45 : 1 }}
      >
        {onPress ? (
          <NativePressable
            onPress={onPress}
            disabled={disabled}
            accessibilityTitle={title}
            layout={{ flex: 1 }}
          >
            {body}
          </NativePressable>
        ) : (
          body
        )}
        {trailing ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
            {trailing}
          </View>
        ) : null}
      </View>
      {showBottomDivider ? (
        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      ) : null}
    </View>
  );
}
