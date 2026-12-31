import { Fragment, type ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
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
    <Pressable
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
    </Pressable>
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
    <Fragment>
      {props.index > 0 ? (
        <View
          layout={{ height: 1, marginLeft: SCREEN_MARGIN.feed }}
          style={{ background: THEME.separator }}
        />
      ) : null}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.sm,
          paddingHorizontal: SCREEN_MARGIN.feed,
          paddingVertical: SPACING.sm,
          minHeight: HIT_TARGET,
        }}
      >
        <View layout={{ flex: 1, gap: SPACING.xxs }}>
          {props.multilineTitle ? (
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={15}
              lineHeight={21}
              numberOfLines={2}
            >
              {props.title}
            </Text>
          ) : (
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.medium}
              fontSize={15}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {props.title}
            </Text>
          )}
          <Text
            color={props.subtitleTone === "secondary" ? THEME.inkSecondary : THEME.inkMuted}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {props.subtitle}
          </Text>
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.sm }}>
          {props.trailing}
        </View>
      </View>
    </Fragment>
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
