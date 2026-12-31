import { Text, View } from "nitro-ui-renderer";
import { BackButton } from "../../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface CloudAgentThreadHeaderProps {
  readonly topPad: number;
  readonly headerTitle: string;
  readonly menuOpen: boolean;
  readonly showDiff: boolean;
  readonly isRunning: boolean;
  readonly onBack: () => void;
  readonly onToggleMenu: () => void;
  readonly onToggleDiff: () => void;
  readonly onStop: () => void;
  readonly onDelete: () => void;
}

export function CloudAgentThreadHeader(props: CloudAgentThreadHeaderProps) {
  return (
    <>
      {/* 3-slot header: Back | 1-line dynamic title | ... overflow */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: props.topPad,
          paddingBottom: SPACING.sm,
          paddingHorizontal: SPACING.md,
          gap: SPACING.sm,
        }}
      >
        <BackButton onPress={props.onBack} />
        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={16}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          {props.headerTitle}
        </Text>
        <Pressable
          onPress={props.onToggleMenu}
          accessibilityTitle="Agent options"
          layout={{
            width: HIT_TARGET,
            height: HIT_TARGET,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="ellipsis" size={18} color={THEME.inkPrimary} />
        </Pressable>
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      {/* Focused single-action overflow menu */}
      {props.menuOpen ? (
        <View
          layout={{ paddingHorizontal: SPACING.md, paddingVertical: SPACING.xs }}
          style={{ background: THEME.surface1 }}
        >
          <Pressable
            onPress={props.onToggleDiff}
            layout={{ minHeight: HIT_TARGET, justifyContent: "center" }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              {props.showDiff ? "Hide Sandbox Changes" : "View Sandbox Changes"}
            </Text>
          </Pressable>
          {props.isRunning ? (
            <Pressable
              onPress={props.onStop}
              layout={{ minHeight: HIT_TARGET, justifyContent: "center" }}
            >
              <Text color={THEME.danger} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                Stop Current Turn
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={props.onDelete}
            layout={{ minHeight: HIT_TARGET, justifyContent: "center" }}
          >
            <Text color={THEME.danger} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              Delete Cloud Agent
            </Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}
