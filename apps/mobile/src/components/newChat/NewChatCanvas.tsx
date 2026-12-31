import { Text, View } from "nitro-ui-renderer";
import {
  resolveNewChatCanvasTitle,
  type NewChatRunMode,
} from "../../host/newChatModel.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface NewChatCanvasProps {
  readonly mode: NewChatRunMode;
  readonly submitting: boolean;
  readonly workspaceSubtitle: string;
  readonly error: string | null;
  readonly showCloudLoginCta: boolean;
  readonly onOpenAccount?: () => void;
}

export function NewChatCanvas(props: NewChatCanvasProps) {
  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: SCREEN_MARGIN.entry,
        gap: SPACING.xs,
      }}
    >
      <Icon
        name={props.mode === "cloud" ? "cloud" : "laptopcomputer"}
        size={28}
        color={THEME.inkMuted}
      />
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.semibold}
        fontSize={18}
        numberOfLines={1}
        textAlign="center"
      >
        {resolveNewChatCanvasTitle(props.mode, props.submitting)}
      </Text>
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.mono.regular}
        fontSize={12}
        numberOfLines={1}
        textAlign="center"
      >
        {props.workspaceSubtitle}
      </Text>
      {props.error ? (
        <Text
          color={THEME.danger}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          textAlign="center"
          layout={{ paddingTop: SPACING.sm }}
        >
          {props.error}
        </Text>
      ) : null}
      {props.showCloudLoginCta && props.onOpenAccount ? (
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onOpenAccount?.();
          }}
          layout={{
            marginTop: SPACING.md,
            paddingHorizontal: SPACING.lg,
            paddingVertical: SPACING.sm,
          }}
          style={{
            background: THEME.inkPrimary,
            cornerRadius: RADIUS.pill,
          }}
        >
          <Text color={THEME.bg} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
            Log in to OpenAgents
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
