import { Text, View } from "nitro-ui-renderer";
import { BackButton } from "../../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface WalletTopBarProps {
  readonly title: string;
  readonly safeAreaTop: number;
  readonly showOverflowButton: boolean;
  readonly showMoreMenu: boolean;
  readonly syncing: boolean;
  readonly onBack: () => void;
  readonly onToggleMoreMenu: () => void;
  readonly onSync: () => void;
  readonly onOpenBackup: () => void;
}

/**
 * Clean 3-slot wallet header (`Back`, single-line title, optional `...` menu)
 * plus the focused overflow menu on Home (`Sync Wallet`, `Backup Recovery Phrase`).
 */
export function WalletTopBar(props: WalletTopBarProps) {
  return (
    <>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: Math.max(54, props.safeAreaTop + SPACING.xs),
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
      >
        <BackButton onPress={props.onBack} />
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={17}>
          {props.title}
        </Text>
        {props.showOverflowButton ? (
          <Pressable
            onPress={props.onToggleMoreMenu}
            accessibilityTitle="Wallet options"
            layout={{
              width: HIT_TARGET,
              height: HIT_TARGET,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon
              name="ellipsis"
              size={18}
              color={props.showMoreMenu ? THEME.accent : THEME.inkPrimary}
            />
          </Pressable>
        ) : (
          <View layout={{ width: HIT_TARGET, height: HIT_TARGET }} />
        )}
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      {props.showMoreMenu && props.showOverflowButton ? (
        <View
          layout={{ paddingHorizontal: SCREEN_MARGIN.sheet, paddingVertical: SPACING.xs }}
          style={{ background: THEME.surface0 }}
        >
          <Pressable
            onPress={props.onSync}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              minHeight: HIT_TARGET,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              {props.syncing ? "Syncing…" : "Sync Wallet"}
            </Text>
            <Icon name="arrow.clockwise" size={15} color={THEME.inkMuted} />
          </Pressable>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <Pressable
            onPress={props.onOpenBackup}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              minHeight: HIT_TARGET,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              Backup Recovery Phrase
            </Text>
            <Icon name="shield" size={15} color={THEME.inkMuted} />
          </Pressable>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
        </View>
      ) : null}
    </>
  );
}
