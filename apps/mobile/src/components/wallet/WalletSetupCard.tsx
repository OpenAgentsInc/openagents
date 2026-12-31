import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { describeSeedSourceSlot, type SparkSeedStatus } from "../../host/sparkWallet.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface WalletSetupCardProps {
  readonly seedStatus: SparkSeedStatus;
  readonly connected: boolean;
  readonly connecting: boolean;
  readonly onRetryKeychain: () => void;
  readonly onReconnect: () => void;
  readonly onCreateWallet: () => void;
  readonly onImportSeed: (phrase: string) => Promise<boolean>;
}

/**
 * Handles all non-connected Spark wallet states:
 * - Locked / unreadable Keychain protection guard
 * - Existing seed reconnection prompt
 * - First-time self-custodial wallet creation or BIP-39 restore
 */
export function WalletSetupCard(props: WalletSetupCardProps) {
  const [showRestoreForm, setShowRestoreForm] = useState(false);
  const [restorePhrase, setRestorePhrase] = useState("");

  const handleSubmitRestore = async () => {
    const ok = await props.onImportSeed(restorePhrase);
    if (ok) {
      setRestorePhrase("");
      setShowRestoreForm(false);
    }
  };

  return (
    <>
      {props.seedStatus.locked || props.seedStatus.unreadable ? (
        <View layout={{ gap: SPACING.sm }}>
          <Text color={THEME.warn} font={PSIONIC_FONTS.sans.semibold} fontSize={16}>
            {props.seedStatus.locked ? "Keychain locked" : "Existing seed protected"}
          </Text>
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={14}
            lineHeight={20}
          >
            {props.seedStatus.locked
              ? "Unlock this device and retry to open your existing Bitcoin seed."
              : `An existing item in ${props.seedStatus.sourceSlot ?? "Keychain"} was left untouched to protect funds.`}
          </Text>
          <Button
            label="Retry Keychain"
            variant="secondary"
            size="md"
            onPress={props.onRetryKeychain}
          />
        </View>
      ) : null}

      {props.seedStatus.hasSeed && !props.connected && !props.connecting ? (
        <View layout={{ gap: SPACING.sm }}>
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
            {`Saved seed found in ${describeSeedSourceSlot(props.seedStatus.sourceSlot)}.`}
          </Text>
          <Button
            label="Reconnect Wallet"
            variant="primary"
            size="lg"
            fullWidth={true}
            onPress={props.onReconnect}
          />
        </View>
      ) : null}

      {!props.seedStatus.hasSeed &&
      !props.seedStatus.locked &&
      !props.seedStatus.unreadable &&
      !props.connected ? (
        <View layout={{ gap: SPACING.md }}>
          <View layout={{ gap: SPACING.xs }}>
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={18}>
              Set up self-custodial wallet
            </Text>
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.sans.regular}
              fontSize={14}
              lineHeight={21}
            >
              {`Checked ${props.seedStatus.slotCountChecked} Keychain slots — no existing seed found on this device.`}
            </Text>
          </View>
          <Button
            label={props.connecting ? "Creating…" : "Create Wallet"}
            variant="primary"
            size="lg"
            fullWidth={true}
            disabled={props.connecting}
            onPress={props.onCreateWallet}
          />
          <Button
            label={showRestoreForm ? "Cancel Restore" : "Restore / Import Seed"}
            variant="secondary"
            size="md"
            fullWidth={true}
            onPress={() => setShowRestoreForm((v) => !v)}
          />
          {showRestoreForm ? (
            <View layout={{ gap: SPACING.sm }}>
              <TextInput
                multiline={true}
                verbatim={true}
                placeholder="Enter 12 or 24 English BIP-39 words…"
                defaultValue={restorePhrase}
                onTextChanged={(ev) => setRestorePhrase(ev.text)}
                layout={{ minHeight: 84, padding: SPACING.sm, borderWidth: 1 }}
                style={{
                  background: THEME.surface0,
                  borderColor: THEME.separator,
                  cornerRadius: RADIUS.container,
                }}
              />
              <Button
                label={props.connecting ? "Restoring…" : "Import & Connect"}
                variant="accent"
                size="md"
                fullWidth={true}
                disabled={props.connecting}
                onPress={() => void handleSubmitRestore()}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </>
  );
}
