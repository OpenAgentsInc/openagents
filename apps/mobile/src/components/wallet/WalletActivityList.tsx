import { Text, View } from "nitro-ui-renderer";
import {
  formatRelativeTimestamp,
  type SparkPaymentItem,
} from "../../host/sparkWallet.ts";
import { formatBitcoinSats } from "@openagentsinc/wallet/moneyFormat";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

/**
 * Wallet activity feed strictly obeying `docs/DESIGN_GUIDE.md` Rule 3:
 * - Flat hairline-separated rows (`borderWidth: 0`, `1pt` `THEME.separator`)
 * - Uses `+ ₿ 182 573` / `- ₿ 21 000` (never "sats")
 * - Max 2 lines, max 3 data points per row
 */
export function WalletActivityList(props: {
  readonly payments: ReadonlyArray<SparkPaymentItem>;
  readonly hideBalance?: boolean;
}) {
  return (
    <View layout={{ gap: SPACING.xs }}>
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.sans.semibold}
        fontSize={12}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        Activity
      </Text>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      {props.payments.length === 0 ? (
        <View layout={{ paddingVertical: SPACING.lg }}>
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
            No payments yet.
          </Text>
        </View>
      ) : (
        props.payments.map((payment) => {
          const isReceive = payment.direction === "receive";
          const isPending = payment.status === "pending";
          const isFailed = payment.status === "failed";
          const amountText = props.hideBalance
            ? "• • •"
            : `${isReceive ? "+" : "-"} ${formatBitcoinSats(payment.amountSats)}`;

          return (
            <View key={payment.id}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: SPACING.sm,
                  paddingVertical: SPACING.sm,
                }}
              >
                <View
                  layout={{
                    width: 34,
                    height: 34,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  style={{
                    background: THEME.surface1,
                    cornerRadius: RADIUS.pill,
                  }}
                >
                  <Icon
                    name={isReceive ? "arrow.down" : "arrow.up"}
                    size={14}
                    color={isFailed ? THEME.danger : isReceive ? THEME.ok : THEME.inkPrimary}
                  />
                </View>

                <View layout={{ flex: 1, gap: 2 }}>
                  <Text
                    color={THEME.inkPrimary}
                    font={PSIONIC_FONTS.sans.medium}
                    fontSize={15}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {payment.description || (isReceive ? "Received" : "Sent")}
                  </Text>
                  <Text
                    color={isPending ? THEME.warn : isFailed ? THEME.danger : THEME.inkMuted}
                    font={PSIONIC_FONTS.sans.regular}
                    fontSize={13}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {isPending
                      ? `Pending · ${formatRelativeTimestamp(payment.timestampSec)}`
                      : isFailed
                        ? `Failed · ${formatRelativeTimestamp(payment.timestampSec)}`
                        : formatRelativeTimestamp(payment.timestampSec)}
                  </Text>
                </View>

                <Text
                  color={isFailed ? THEME.inkMuted : isReceive ? THEME.ok : THEME.inkPrimary}
                  font={PSIONIC_FONTS.mono.medium}
                  fontSize={14}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {amountText}
                </Text>
              </View>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
            </View>
          );
        })
      )}
    </View>
  );
}
