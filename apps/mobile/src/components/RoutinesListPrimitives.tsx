import type { ReactNode } from "react";
import {
  HairlineRow as UiKitHairlineRow,
  NativePressable,
} from "@openagentsinc/ui-kit/native";
import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { HIT_TARGET, SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export function TextAction(props: {
  readonly label: string;
  readonly accessibilityTitle: string;
  readonly disabled?: boolean;
  readonly muted?: boolean;
  readonly paddingHorizontal?: number;
  readonly onPress: () => void;
}) {
  return (
    <NativePressable
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityTitle={props.accessibilityTitle}
      layout={{
        minWidth: HIT_TARGET,
        height: HIT_TARGET,
        paddingHorizontal: props.paddingHorizontal ?? SPACING.xs,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text
        color={props.muted ? THEME.inkMuted : THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.medium}
        fontSize={14}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {props.label}
      </Text>
    </NativePressable>
  );
}

export function HairlineRow(props: {
  readonly index: number;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleTone?: "secondary" | "muted";
  readonly multilineTitle?: boolean;
  readonly trailing: ReactNode;
}) {
  return (
    <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}>
      <UiKitHairlineRow
        title={props.title}
        subtitle={props.subtitleTone === "secondary" ? props.subtitle : undefined}
        meta={props.subtitleTone === "secondary" ? undefined : props.subtitle}
        multilineTitle={props.multilineTitle}
        showTopDivider={props.index > 0}
        showBottomDivider={false}
        trailing={props.trailing}
      />
    </View>
  );
}

export function SectionBlock(props: {
  readonly title: string;
  readonly emptyText?: string;
  readonly isEmpty?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View layout={{ gap: SPACING.xs }}>
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.sans.semibold}
        fontSize={13}
        layout={{ paddingHorizontal: SCREEN_MARGIN.feed }}
      >
        {props.title}
      </Text>
      {props.isEmpty && props.emptyText ? (
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={14}
          layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingVertical: SPACING.sm }}
        >
          {props.emptyText}
        </Text>
      ) : (
        props.children
      )}
    </View>
  );
}
