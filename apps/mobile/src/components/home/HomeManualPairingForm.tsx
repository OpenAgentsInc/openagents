import { Text, TextInput, View } from "nitro-ui-renderer";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface HomeManualPairingFormProps {
  readonly manualUrl: string;
  readonly pairingCode: string;
  readonly connecting: boolean;
  readonly onChangeManualUrl: (text: string) => void;
  readonly onChangePairingCode: (text: string) => void;
  readonly onConnect: () => void;
  readonly onScanQr: () => void;
  readonly onCancel: () => void;
}

export function HomeManualPairingForm(props: HomeManualPairingFormProps) {
  return (
    <View
      layout={{
        paddingHorizontal: SCREEN_MARGIN.sheet,
        paddingVertical: SPACING.md,
        gap: SPACING.sm,
      }}
    >
      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={16}>
        New computer
      </Text>
      <TextInput
        placeholder="http://your-mac.tailnet.ts.net:49375"
        verbatim={true}
        defaultValue={props.manualUrl}
        onTextChanged={(ev) => props.onChangeManualUrl(ev.text)}
        layout={{ height: 44, paddingHorizontal: SPACING.sm, borderWidth: 1 }}
        style={{
          background: THEME.surface0,
          borderColor: THEME.border,
          cornerRadius: RADIUS.container,
        }}
      />
      <TextInput
        placeholder="6-character code (optional on Tailscale)"
        verbatim={true}
        defaultValue={props.pairingCode}
        onTextChanged={(ev) => props.onChangePairingCode(ev.text)}
        layout={{ height: 44, paddingHorizontal: SPACING.sm, borderWidth: 1 }}
        style={{
          background: THEME.surface0,
          borderColor: THEME.border,
          cornerRadius: RADIUS.container,
        }}
      />
      <Button
        label={props.connecting ? "Connecting…" : "Connect"}
        variant="primary"
        size="md"
        fullWidth={true}
        disabled={props.connecting}
        onPress={props.onConnect}
      />
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          paddingTop: SPACING.xxs,
        }}
      >
        <Pressable onPress={props.onScanQr}>
          <Text color={THEME.accent} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
            Scan QR code
          </Text>
        </Pressable>
        <Pressable onPress={props.onCancel}>
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
            Cancel
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
