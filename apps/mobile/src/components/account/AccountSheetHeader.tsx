import { Text, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { THEME } from "../../ui/theme.ts";

export interface AccountSheetHeaderProps {
  readonly safeAreaTop: number;
  readonly showRefresh: boolean;
  readonly refreshing?: boolean;
  readonly onClose: () => void;
  readonly onRefresh?: () => Promise<void> | void;
}

export function AccountSheetHeader(props: AccountSheetHeaderProps) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingTop: Math.max(props.safeAreaTop, 48) + 8,
        paddingBottom: 14,
        paddingHorizontal: 16,
      }}
      style={{ background: THEME.bg }}
    >
      <Pressable onPress={props.onClose} accessibilityTitle="Close">
        <GlassSurface
          cornerRadius={999}
          interactive={true}
          layout={{
            width: 34,
            height: 34,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="xmark" size={15} color={THEME.inkPrimary} />
        </GlassSurface>
      </Pressable>

      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={17}>
        Account
      </Text>

      {props.showRefresh && props.onRefresh ? (
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            void props.onRefresh?.();
          }}
          disabled={props.refreshing === true}
          accessibilityTitle="Refresh balance"
        >
          <GlassSurface
            cornerRadius={999}
            interactive={true}
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon
              name="arrow.clockwise"
              size={15}
              color={props.refreshing ? THEME.inkMuted : THEME.inkPrimary}
            />
          </GlassSurface>
        </Pressable>
      ) : (
        <View layout={{ width: 34, height: 34 }} />
      )}
    </View>
  );
}
