import { Text, View } from "nitro-ui-renderer";
import {
  formatAmountDisplay,
  type AmountInputState,
  type AmountPadKey,
} from "@openagentsinc/wallet/amountInput";
import { formatBitcoinSats } from "@openagentsinc/wallet/moneyFormat";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

/**
 * Borderless 3×4 tactile NumberPad:
 * - Uses muted `₿` + bold space-grouped digits (`₿ 25 000`) — NEVER "sats"
 * - Pure black borderless keypad cells with generous `56pt` hit height and crisp `24pt` numerals
 * - `AVAILABLE` balance + `MAX` + unit switch bar separated cleanly by a `1pt` hairline
 */
export function NumberPad(props: {
  readonly state: AmountInputState;
  readonly onKey: (key: AmountPadKey) => void;
  readonly onToggleUnit: () => void;
  readonly maxBalanceSats?: number;
  readonly onUseMax?: () => void;
}) {
  const bottomLeftKey: AmountPadKey = props.state.unit === "sats" ? "000" : ".";
  const rows: ReadonlyArray<ReadonlyArray<AmountPadKey>> = [
    ["1", "2", "3"],
    ["4", "5", "6"],
    ["7", "8", "9"],
    [bottomLeftKey, "0", "delete"],
  ];

  const handlePress = (key: AmountPadKey) => {
    triggerHaptic("light");
    props.onKey(key);
  };

  return (
    <View layout={{ gap: SPACING.sm }}>
      {/* Live ₿ amount readout */}
      <View layout={{ gap: SPACING.xxs, paddingTop: SPACING.xs }}>
        <View layout={{ flexDirection: "row", alignItems: "baseline", gap: SPACING.xs }}>
          <Text
            color={props.state.hitCap ? THEME.warn : THEME.inkMuted}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={34}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            ₿
          </Text>
          <Text
            color={props.state.hitCap ? THEME.warn : THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={40}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {formatAmountDisplay(props.state)}
          </Text>
        </View>
        {props.state.hitCap ? (
          <Text color={THEME.warn} font={PSIONIC_FONTS.sans.regular} fontSize={12}>
            Maximum amount reached
          </Text>
        ) : null}
      </View>

      {/* Available balance + MAX / Unit toggle row */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.sm,
          paddingVertical: SPACING.xs,
        }}
      >
        <View layout={{ gap: 2 }}>
          {props.maxBalanceSats !== undefined ? (
            <>
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={11}>
                Available
              </Text>
              <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.mono.medium} fontSize={13}>
                {formatBitcoinSats(props.maxBalanceSats)}
              </Text>
            </>
          ) : (
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={12}>
              {props.state.unit === "sats" ? "Bitcoin · ₿" : "Bitcoin · BTC"}
            </Text>
          )}
        </View>

        <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}>
          {props.onUseMax && (props.maxBalanceSats ?? 0) > 0 ? (
            <Pressable
              onPress={() => {
                triggerHaptic("light");
                props.onUseMax?.();
              }}
              layout={{
                paddingHorizontal: SPACING.sm,
                paddingVertical: SPACING.xs,
                borderWidth: 1,
              }}
              style={{
                background: THEME.surface0,
                borderColor: THEME.separator,
                cornerRadius: RADIUS.container,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={12}>
                Max
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              triggerHaptic("light");
              props.onToggleUnit();
            }}
            accessibilityTitle="Switch unit"
            layout={{
              paddingHorizontal: SPACING.sm,
              paddingVertical: SPACING.xs,
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.accentBorder,
              cornerRadius: RADIUS.container,
            }}
          >
            <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={12}>
              {props.state.unit === "sats" ? "BTC" : "₿"}
            </Text>
          </Pressable>
        </View>
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      {/* Borderless 3×4 Pad Grid (pure black transparent keys) */}
      <View layout={{ gap: SPACING.xxs, paddingTop: SPACING.xs }}>
        {rows.map((row, rowIdx) => (
          <View key={rowIdx} layout={{ flexDirection: "row" }}>
            {row.map((key) => (
              <Pressable
                key={key}
                onPress={() => handlePress(key)}
                onLongPress={key === "delete" ? () => handlePress("clear") : undefined}
                accessibilityTitle={key === "delete" ? "Delete digit" : `Digit ${key}`}
                layout={{
                  flex: 1,
                  height: 56,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {key === "delete" ? (
                  <Icon name="openai.arrow-left" size={20} color={THEME.inkSecondary} />
                ) : (
                  <Text
                    color={THEME.inkPrimary}
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={24}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {key}
                  </Text>
                )}
              </Pressable>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}
