import { Text, View } from "nitro-ui-renderer";
import { BackButton } from "../../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export function AntigravityThreadHeader(props: {
  readonly safeAreaTop: number;
  readonly isNewBlankChat: boolean;
  readonly isStreaming: boolean;
  readonly title: string;
  readonly currentAction: string | null | undefined;
  readonly popoverOpen: boolean;
  readonly noticeText: string | null;
  readonly onBack: () => void;
  readonly onToggleMenu: () => void;
}) {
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
        <View layout={{ flex: 1, alignItems: "center", paddingHorizontal: SPACING.xs }}>
          {!props.isNewBlankChat ? (
            <Text
              color={props.isStreaming ? THEME.accent : THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={16}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {props.isStreaming
                ? (props.currentAction ?? "Working…")
                : props.title || "Antigravity"}
            </Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onToggleMenu();
          }}
          accessibilityTitle="Chat options"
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
            color={props.popoverOpen ? THEME.accent : THEME.inkPrimary}
          />
        </Pressable>
      </View>

      {!props.isNewBlankChat ? (
        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      ) : null}

      {props.noticeText ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingVertical: SPACING.xs,
          }}
          style={{ background: THEME.surface0 }}
        >
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {props.noticeText}
          </Text>
        </View>
      ) : null}
    </>
  );
}

export function AntigravityRollbackPill(props: {
  readonly turnIndex: number;
  readonly onCancel: () => void;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        marginHorizontal: SCREEN_MARGIN.feed,
        marginBottom: SPACING.xs,
        paddingHorizontal: SPACING.sm,
        paddingVertical: SPACING.xs,
      }}
      style={{
        background: THEME.surface0,
        cornerRadius: RADIUS.container,
      }}
    >
      <Text
        color={THEME.accent}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        numberOfLines={1}
        iosRenderer="core-text"
        layout={{ flex: 1 }}
      >
        {`Edit from turn #${props.turnIndex}`}
      </Text>
      <Pressable onPress={props.onCancel} accessibilityTitle="Cancel edit rollback">
        <Icon name="xmark" size={12} color={THEME.accent} />
      </Pressable>
    </View>
  );
}
