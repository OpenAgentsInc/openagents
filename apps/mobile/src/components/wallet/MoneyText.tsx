import { Text, View } from "nitro-ui-renderer";
import {
  formatMoneyPair,
  type MoneyPrimaryUnit,
} from "@openagentsinc/wallet/moneyFormat";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

/**
 * Monetary display (`MoneyText`):
 * - Uses muted `₿` symbol + bold space-grouped digits (`₿ 0`, `₿ 25 000`) — NEVER "sats"
 * - Secondary line (`0.00000000 BTC` or `$ 85.96`) sits quietly above the bold hero balance
 * - Tap to toggle privacy dots (`• • • • •`)
 * - Never displays `$0.00` when fiat FX rate is unavailable
 */
export function MoneyText(props: {
  readonly sats: number;
  readonly preferredUnit?: MoneyPrimaryUnit;
  readonly btcUsdRate?: number | null;
  readonly hideBalance?: boolean;
  readonly statusCaption?: string;
  readonly syncing?: boolean;
  readonly align?: "left" | "center";
  readonly onTogglePrivacy?: () => void;
}) {
  const formatted = formatMoneyPair({
    sats: props.sats,
    preferredUnit: props.preferredUnit,
    btcUsdRate: props.btcUsdRate,
    hideBalance: props.hideBalance,
  });

  const centered = props.align === "center";

  const body = (
    <View
      layout={{
        alignItems: centered ? "center" : "flex-start",
        gap: SPACING.xxs,
        paddingVertical: SPACING.md,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: centered ? "center" : "space-between",
          width: centered ? undefined : "100%",
          gap: SPACING.sm,
        }}
      >
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={14}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {formatted.secondary}
        </Text>
        {props.statusCaption ? (
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {props.statusCaption}
          </Text>
        ) : null}
      </View>

      {props.syncing && !props.hideBalance ? (
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.bold}
          fontSize={40}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Syncing…
        </Text>
      ) : props.hideBalance ? (
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.bold}
          fontSize={40}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {formatted.primary}
        </Text>
      ) : (
        <View layout={{ flexDirection: "row", alignItems: "baseline", gap: SPACING.xs }}>
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={38}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {formatted.symbol}
          </Text>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.bold}
            fontSize={44}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {formatted.digits}
          </Text>
        </View>
      )}
    </View>
  );

  if (!props.onTogglePrivacy) return body;

  return (
    <Pressable
      onPress={() => {
        triggerHaptic("light");
        props.onTogglePrivacy?.();
      }}
      accessibilityTitle={props.hideBalance ? "Show balance" : "Hide balance"}
    >
      {body}
    </Pressable>
  );
}
