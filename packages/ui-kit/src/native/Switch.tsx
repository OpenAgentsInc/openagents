import { RADIUS, THEME } from "@openagentsinc/design-tokens";
import { View } from "nitro-ui-renderer";
import type { SwitchProps } from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export type { SwitchProps };

export function Switch({
  checked,
  onCheckedChange,
  ariaLabel,
  disabled = false,
}: SwitchProps) {
  return (
    <NativePressable
      disabled={disabled}
      accessibilityTitle={ariaLabel}
      onPress={() => {
        if (!disabled) {
          onCheckedChange?.(!checked);
        }
      }}
      layout={{
        width: 44,
        height: 26,
        padding: 3,
        justifyContent: "center",
        alignItems: checked ? "flex-end" : "flex-start",
        borderWidth: 1,
      }}
      style={{
        background: checked ? THEME.inkPrimary : THEME.surface2,
        borderColor: checked ? THEME.inkPrimary : THEME.borderStrong,
        cornerRadius: RADIUS.pill,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <View
        layout={{ width: 18, height: 18 }}
        style={{
          background: checked ? THEME.bg : THEME.inkMuted,
          cornerRadius: RADIUS.pill,
        }}
      />
    </NativePressable>
  );
}
