import { Text, View } from "nitro-ui-renderer";
import { resolveHomeEmptyStateCopy } from "../../host/homeScreenModel.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface HomeEmptyStateProps {
  readonly hasCloudToken: boolean;
  readonly connecting: boolean;
  readonly onStartCloudChat: () => void;
  readonly onConnectLocal: () => void;
  readonly onOpenManualPair: () => void;
}

export function HomeEmptyState(props: HomeEmptyStateProps) {
  const copy = resolveHomeEmptyStateCopy({
    hasCloudToken: props.hasCloudToken,
    connecting: props.connecting,
  });

  return (
    <View
      layout={{
        paddingHorizontal: SCREEN_MARGIN.entry,
        paddingTop: SPACING.xxxl,
        alignItems: "center",
        gap: SPACING.md,
      }}
    >
      <Icon name={copy.iconName} size={32} color={THEME.inkMuted} />
      <View layout={{ alignItems: "center", gap: SPACING.xs }}>
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={19}
          textAlign="center"
        >
          {copy.title}
        </Text>
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={15}
          lineHeight={22}
          textAlign="center"
        >
          {copy.body}
        </Text>
      </View>
      <View layout={{ width: "100%", paddingTop: SPACING.xs, gap: SPACING.sm }}>
        <Button
          label={copy.primaryLabel}
          variant="primary"
          size="lg"
          fullWidth={true}
          disabled={props.connecting}
          onPress={() => {
            if (props.hasCloudToken) {
              triggerHaptic("light");
              props.onStartCloudChat();
            } else {
              props.onConnectLocal();
            }
          }}
        />
        <Pressable
          onPress={props.onOpenManualPair}
          layout={{ alignItems: "center", paddingVertical: SPACING.xs }}
        >
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
            Pair with URL or QR
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
