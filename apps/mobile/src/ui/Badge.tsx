import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "./fonts.ts";
import { THEME } from "./theme.ts";

export type BadgeTone = "neutral" | "accent" | "ok" | "warn" | "danger";

const TONE_MAP: Record<BadgeTone, { bg: string; border: string; ink: string }> = {
  neutral: { bg: THEME.surface2, border: THEME.border, ink: THEME.inkSecondary },
  accent: { bg: THEME.accentBg, border: THEME.accentBorder, ink: THEME.accent },
  ok: { bg: THEME.okBg, border: THEME.okBorder, ink: THEME.ok },
  warn: { bg: THEME.warnBg, border: THEME.warnBorder, ink: THEME.warn },
  danger: { bg: THEME.dangerBg, border: THEME.dangerBorder, ink: THEME.danger },
};

export function PillBadge(props: {
  readonly label: string;
  readonly tone?: BadgeTone;
  readonly mono?: boolean;
}) {
  const tone = TONE_MAP[props.tone ?? "neutral"];
  return (
    <View
      layout={{
        alignSelf: "flex-start",
        paddingHorizontal: 9,
        paddingVertical: 3,
        borderWidth: 1,
      }}
      style={{
        background: tone.bg,
        borderColor: tone.border,
        cornerRadius: 999,
      }}
    >
      <Text
        color={tone.ink}
        font={props.mono ? PSIONIC_FONTS.mono.medium : PSIONIC_FONTS.sans.semibold}
        fontSize={11}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {props.label}
      </Text>
    </View>
  );
}

export function DiffStatBadge(props: {
  readonly additions: number;
  readonly deletions: number;
}) {
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Text
        color={THEME.ok}
        font={PSIONIC_FONTS.mono.medium}
        fontSize={12}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {`+${props.additions}`}
      </Text>
      <Text
        color={THEME.danger}
        font={PSIONIC_FONTS.mono.medium}
        fontSize={12}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {`-${props.deletions}`}
      </Text>
    </View>
  );
}
