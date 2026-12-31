import { Text } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "./fonts.ts";
import { Pressable } from "./Pressable.tsx";
import { THEME } from "./theme.ts";

export type ButtonVariant = "primary" | "secondary" | "accent" | "danger" | "ghost";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANT_STYLES: Record<
  ButtonVariant,
  { bg: string; border?: string; ink: string }
> = {
  primary: { bg: "#FFFFFF", ink: "#000000" },
  secondary: { bg: THEME.surface2, border: THEME.borderStrong, ink: THEME.inkPrimary },
  accent: { bg: THEME.accentBg, border: THEME.accentBorder, ink: THEME.accent },
  danger: { bg: THEME.dangerBg, border: THEME.dangerBorder, ink: THEME.danger },
  ghost: { bg: "#00000000", ink: THEME.inkSecondary },
};

const SIZE_STYLES: Record<
  ButtonSize,
  { pv: number; ph: number; fs: number; radius: number }
> = {
  sm: { pv: 7, ph: 12, fs: 13, radius: 999 },
  md: { pv: 10, ph: 16, fs: 14, radius: 999 },
  lg: { pv: 14, ph: 20, fs: 15, radius: 999 },
};

export function Button(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly fullWidth?: boolean;
  readonly disabled?: boolean;
}) {
  const variant = VARIANT_STYLES[props.variant ?? "primary"];
  const size = SIZE_STYLES[props.size ?? "md"];
  const disabled = props.disabled === true;

  return (
    <Pressable
      onPress={props.onPress}
      disabled={disabled}
      layout={{
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: size.pv,
        paddingHorizontal: size.ph,
        borderWidth: variant.border ? 1 : 0,
        alignSelf: props.fullWidth ? "stretch" : "flex-start",
      }}
      style={{
        background: variant.bg,
        borderColor: variant.border,
        cornerRadius: size.radius,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        color={variant.ink}
        font={PSIONIC_FONTS.sans.semibold}
        fontSize={size.fs}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
