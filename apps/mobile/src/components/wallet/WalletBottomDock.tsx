import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface WalletBottomDockProps {
  readonly safeAreaBottom: number;
  readonly onSend: () => void;
  readonly onScan: () => void;
  readonly onReceive: () => void;
}

/**
 * Floating bottom dock on Wallet Home:
 * `[ ↑ Send ]  ( [QR] )  [ ↓ Receive ]`
 */
export function WalletBottomDock(props: WalletBottomDockProps) {
  return (
    <View
      layout={{
        position: "absolute",
        left: SCREEN_MARGIN.sheet,
        right: SCREEN_MARGIN.sheet,
        bottom: Math.max(SPACING.lg, props.safeAreaBottom + SPACING.sm),
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          height: 60,
          paddingHorizontal: SPACING.xs,
          borderWidth: 1,
        }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.borderStrong,
          cornerRadius: RADIUS.pill,
        }}
      >
        <Pressable
          onPress={props.onSend}
          accessibilityTitle="Send"
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: SPACING.xs,
            height: 48,
          }}
        >
          <Icon name="arrow.up" size={15} color={THEME.inkPrimary} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Send
          </Text>
        </Pressable>

        <Pressable
          onPress={props.onScan}
          accessibilityTitle="Scan QR code"
          layout={{
            width: 48,
            height: 48,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.bg,
            borderColor: THEME.borderStrong,
            cornerRadius: RADIUS.pill,
          }}
        >
          <Icon name="qrcode.viewfinder" size={20} color={THEME.inkPrimary} />
        </Pressable>

        <Pressable
          onPress={props.onReceive}
          accessibilityTitle="Receive"
          layout={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: SPACING.xs,
            height: 48,
          }}
        >
          <Icon name="arrow.down" size={15} color={THEME.inkPrimary} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Receive
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
