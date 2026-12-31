import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";
import {
  applyAmountKey,
  createAmountInputState,
  toggleAmountUnit,
} from "@openagentsinc/wallet/amountInput";
import { formatBitcoinSats } from "@openagentsinc/wallet/moneyFormat";
import { Button } from "../../ui/Button.tsx";
import { SegmentedControl } from "../../ui/Controls.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";
import { NumberPad } from "./NumberPad.tsx";
import { WalletQrCard } from "./WalletQrCard.tsx";

type ReceiveRail = "Spark" | "Lightning" | "Bitcoin";

export function ReceiveSheet(props: {
  readonly sparkAddress: string;
  readonly btcAddress: string;
  readonly copiedLabel: string | null;
  readonly generatingInvoice: boolean;
  readonly generatedInvoice: string;
  readonly onCopy: (label: string, value: string) => void;
  readonly onCreateInvoice: (amountSats: number, note: string) => void;
}) {
  const [rail, setRail] = useState<ReceiveRail>("Spark");
  const [amountState, setAmountState] = useState(() => createAmountInputState(0, "sats"));
  const [note, setNote] = useState("");
  const [showAmountPad, setShowAmountPad] = useState(false);

  return (
    <View layout={{ gap: SPACING.md }}>
      <SegmentedControl
        options={["Spark", "Lightning", "Bitcoin"]}
        value={rail}
        onChange={(next) => setRail(next as ReceiveRail)}
      />

      {rail === "Spark" ? (
        props.sparkAddress ? (
          <WalletQrCard
            content={props.sparkAddress}
            label="Spark Address"
            copied={props.copiedLabel === "spark"}
            onCopy={() => props.onCopy("spark", props.sparkAddress)}
          />
        ) : (
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
            Loading Spark address…
          </Text>
        )
      ) : null}

      {rail === "Bitcoin" ? (
        props.btcAddress ? (
          <WalletQrCard
            content={props.btcAddress}
            label="Bitcoin L1 Address"
            copied={props.copiedLabel === "btc"}
            onCopy={() => props.onCopy("btc", props.btcAddress)}
          />
        ) : (
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
            Sync wallet to load your Bitcoin L1 deposit address.
          </Text>
        )
      ) : null}

      {rail === "Lightning" ? (
        <View layout={{ gap: SPACING.md }}>
          {props.generatedInvoice ? (
            <WalletQrCard
              content={props.generatedInvoice}
              label="Lightning Invoice"
              copied={props.copiedLabel === "invoice"}
              onCopy={() => props.onCopy("invoice", props.generatedInvoice)}
            />
          ) : null}

          <View layout={{ gap: SPACING.sm }}>
            <Button
              label={
                showAmountPad
                  ? "Hide Amount Pad"
                  : amountState.sats > 0
                    ? `Amount · ${formatBitcoinSats(amountState.sats)}`
                    : "Specify Amount (Optional)"
              }
              variant="secondary"
              size="sm"
              fullWidth={true}
              onPress={() => setShowAmountPad((v) => !v)}
            />

            {showAmountPad ? (
              <NumberPad
                state={amountState}
                onKey={(key) => setAmountState((s) => applyAmountKey(s, key))}
                onToggleUnit={() => setAmountState((s) => toggleAmountUnit(s))}
              />
            ) : null}

            <TextInput
              placeholder="Note (optional)"
              defaultValue={note}
              onTextChanged={(ev) => setNote(ev.text)}
              layout={{ height: 44, paddingHorizontal: SPACING.sm, borderWidth: 1 }}
              style={{
                background: THEME.surface0,
                borderColor: THEME.separator,
                cornerRadius: RADIUS.container,
              }}
            />

            <Button
              label={props.generatingInvoice ? "Creating…" : "Create Lightning Invoice"}
              variant="primary"
              size="lg"
              fullWidth={true}
              disabled={props.generatingInvoice}
              onPress={() => props.onCreateInvoice(amountState.sats, note)}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
