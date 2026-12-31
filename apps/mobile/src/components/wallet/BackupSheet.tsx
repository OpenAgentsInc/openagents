import { useMemo } from "react";
import { Text, View } from "nitro-ui-renderer";
import { describeSeedSourceSlot } from "../../host/sparkWallet.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";
import { MnemonicGrid } from "./MnemonicGrid.tsx";

/**
 * Recovery Phrase backup view:
 * - Masked 2-column placeholder preview with centered `Tap To Reveal` pill
 * - Reveals numbered 2-column `MnemonicGrid` with 60s auto-hide safety timer
 * - Clean non-truncating Custody rows
 */
export function BackupSheet(props: {
  readonly revealedMnemonic: string | null;
  readonly sourceSlot: string;
  readonly slotCountChecked: number;
  readonly copiedLabel: string | null;
  readonly onToggleReveal: () => void;
  readonly onHide: () => void;
  readonly onCopy: (label: string, text: string) => void;
}) {
  const words = useMemo(
    () => (props.revealedMnemonic ? props.revealedMnemonic.split(" ").filter(Boolean) : []),
    [props.revealedMnemonic],
  );

  const slotSubtitle = describeSeedSourceSlot(props.sourceSlot).replace(/^Keychain · /, "");

  return (
    <View layout={{ gap: SPACING.lg }}>
      <View layout={{ gap: SPACING.sm }}>
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={18}>
          Your recovery phrase
        </Text>
        <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14} lineHeight={20}>
          Use these 12 words to recover your Bitcoin on any compatible device.
        </Text>

        {words.length > 0 ? (
          <View layout={{ gap: SPACING.sm, paddingTop: SPACING.xs }}>
            <MnemonicGrid
              words={words}
              copied={props.copiedLabel === "seed"}
              onCopy={() => props.onCopy("seed", props.revealedMnemonic ?? "")}
              onAutoHide={props.onHide}
            />
            <Button
              label="Hide Recovery Phrase"
              variant="secondary"
              size="md"
              fullWidth={true}
              onPress={props.onHide}
            />
          </View>
        ) : (
          <Pressable
            onPress={props.onToggleReveal}
            accessibilityTitle="Tap to reveal recovery phrase"
            layout={{
              padding: SPACING.md,
              gap: SPACING.xs,
              position: "relative",
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.separator,
              cornerRadius: RADIUS.sheet,
            }}
          >
            {/* Masked 2-column preview with Tap To Reveal card */}
            <View layout={{ flexDirection: "row", gap: SPACING.sm }} style={{ opacity: 0.28 }}>
              <View layout={{ flex: 1, gap: SPACING.xs }}>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <Text
                    key={n}
                    color={THEME.inkSecondary}
                    font={PSIONIC_FONTS.mono.medium}
                    fontSize={14}
                  >
                    {`${n}. ••••••`}
                  </Text>
                ))}
              </View>
              <View layout={{ flex: 1, gap: SPACING.xs }}>
                {[7, 8, 9, 10, 11, 12].map((n) => (
                  <Text
                    key={n}
                    color={THEME.inkSecondary}
                    font={PSIONIC_FONTS.mono.medium}
                    fontSize={14}
                  >
                    {`${n}. ••••••`}
                  </Text>
                ))}
              </View>
            </View>

            <View
              layout={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <View
                layout={{
                  paddingHorizontal: SPACING.lg,
                  paddingVertical: SPACING.sm,
                  borderWidth: 1,
                }}
                style={{
                  background: THEME.surface2,
                  borderColor: THEME.borderStrong,
                  cornerRadius: RADIUS.pill,
                }}
              >
                <Text
                  color={THEME.inkPrimary}
                  font={PSIONIC_FONTS.sans.semibold}
                  fontSize={15}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  Tap To Reveal
                </Text>
              </View>
            </View>
          </Pressable>
        )}

        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={19}>
          Never share your recovery phrase with anyone as this may result in loss of funds.
        </Text>
      </View>

      <GroupedSection title="Custody">
        <GroupedRow title="Keychain" subtitle={slotSubtitle} value="Device Only" />
        <GroupedRow
          title="Slots Checked"
          value={String(props.slotCountChecked)}
          valueMono={true}
        />
      </GroupedSection>
    </View>
  );
}
