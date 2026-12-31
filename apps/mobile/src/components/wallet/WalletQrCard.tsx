import { useMemo } from "react";
import { Text, View } from "nitro-ui-renderer";
import { truncateAddress } from "../../host/sparkWallet.ts";
import { generateQrMatrix } from "../../host/wallet/qrMatrix.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

/**
 * Crisp pixel-exact QR display:
 * - Pixel-exact module grid (zero anti-aliased scaling blur)
 * - Clean `16pt` white quiet zone so every phone camera scans reliably
 * - 1-tap Copy action
 */
export function WalletQrCard(props: {
  readonly content: string;
  readonly label: string;
  readonly copied?: boolean;
  readonly onCopy: () => void;
}) {
  const matrix = useMemo(() => generateQrMatrix(props.content), [props.content]);
  const targetPx = 200;
  const modulePx = matrix ? Math.max(3, Math.floor(targetPx / matrix.size)) : 4;
  const qrSide = matrix ? matrix.size * modulePx : targetPx;

  return (
    <View layout={{ alignItems: "center", gap: SPACING.md }}>
      {matrix ? (
        <View
          layout={{
            padding: SPACING.md,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: "#FFFFFF",
            cornerRadius: RADIUS.sheet,
          }}
        >
          <View layout={{ width: qrSide, height: qrSide }}>
            {matrix.modules.map((row, r) => (
              <View key={r} layout={{ flexDirection: "row", height: modulePx }}>
                {row.map((dark, c) => (
                  <View
                    key={c}
                    layout={{ width: modulePx, height: modulePx }}
                    style={{ background: dark ? "#000000" : "#FFFFFF" }}
                  />
                ))}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      <View layout={{ alignItems: "center", gap: SPACING.xxs }}>
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={12}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {props.label}
        </Text>
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {truncateAddress(props.content, 16, 12)}
        </Text>
      </View>

      <Button
        label={props.copied ? "Copied" : `Copy ${props.label}`}
        variant={props.copied ? "accent" : "secondary"}
        size="md"
        fullWidth={true}
        onPress={props.onCopy}
      />
    </View>
  );
}
