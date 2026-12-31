import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "./fonts.ts";
import { Icon } from "./Icon.tsx";
import { Pressable } from "./Pressable.tsx";
import { RADIUS, SPACING } from "./spacing.ts";
import { THEME } from "./theme.ts";

export function GroupedSection(props: {
  readonly title?: string;
  readonly footer?: string;
  readonly children: ReactNode;
}) {
  const rows = Children.toArray(props.children).filter(Boolean);
  return (
    <View layout={{ gap: SPACING.xs }}>
      {props.title ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={12}
          layout={{ paddingLeft: SPACING.xxs }}
        >
          {props.title}
        </Text>
      ) : null}
      <View
        layout={{ overflow: "hidden", borderWidth: 1 }}
        style={{
          background: THEME.surface0,
          borderColor: THEME.separator,
          cornerRadius: RADIUS.container,
        }}
      >
        {rows.map((row, index) => (
          <Fragment key={isValidElement(row) && row.key != null ? row.key : index}>
            {index > 0 ? (
              <View
                layout={{ height: 1, marginLeft: SPACING.md }}
                style={{ background: THEME.separator }}
              />
            ) : null}
            {row}
          </Fragment>
        ))}
      </View>
      {props.footer ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={12}
          lineHeight={17}
          layout={{ paddingHorizontal: SPACING.xxs }}
        >
          {props.footer}
        </Text>
      ) : null}
    </View>
  );
}

export function GroupedRow(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly value?: string;
  readonly valueMono?: boolean;
  readonly badge?: ReactNode;
  readonly trailing?: ReactNode;
  readonly chevron?: boolean;
  readonly onPress?: () => void;
}) {
  const inner = (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: SPACING.sm,
        paddingHorizontal: SPACING.md,
        paddingVertical: SPACING.sm,
        minHeight: 48,
      }}
    >
      <View layout={{ flex: 1, gap: 2 }}>
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={15}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={13}
            lineHeight={18}
            numberOfLines={2}
          >
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
        {props.badge}
        {props.trailing}
        {props.value ? (
          <Text
            color={THEME.inkSecondary}
            font={props.valueMono ? PSIONIC_FONTS.mono.regular : PSIONIC_FONTS.sans.regular}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {props.value}
          </Text>
        ) : null}
        {props.chevron ? (
          <Icon name="chevron.right" size={12} color={THEME.inkMuted} />
        ) : null}
      </View>
    </View>
  );

  if (props.onPress) {
    return <Pressable onPress={props.onPress}>{inner}</Pressable>;
  }
  return inner;
}

export function TogglePill(props: {
  readonly value: boolean;
  readonly onToggle: (next: boolean) => void;
}) {
  return (
    <Pressable
      onPress={() => props.onToggle(!props.value)}
      layout={{
        width: 46,
        height: 26,
        padding: 3,
        justifyContent: "center",
        alignItems: props.value ? "flex-end" : "flex-start",
        borderWidth: 1,
      }}
      style={{
        background: props.value ? THEME.accentBg : THEME.surface2,
        borderColor: props.value ? THEME.accent : THEME.borderStrong,
        cornerRadius: RADIUS.pill,
      }}
    >
      <View
        layout={{ width: 18, height: 18 }}
        style={{
          background: props.value ? THEME.accent : THEME.inkMuted,
          cornerRadius: RADIUS.pill,
        }}
      />
    </Pressable>
  );
}
