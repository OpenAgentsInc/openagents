import { Text, View } from "nitro-ui-renderer";
import { formatPermissionModeLabel } from "../../host/psionicPrefs.ts";
import { formatShortModel as shortModelName } from "../../host/shared.ts";
import { BackButton } from "../../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export function ChatThreadHeader(props: {
  readonly topPadding: number;
  readonly headerTitle: string;
  readonly showBareHeader: boolean;
  readonly isStreaming: boolean;
  readonly menuOpen: boolean;
  readonly sessionModel: string;
  readonly currentPermMode: string;
  readonly hasDiffs: boolean;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
  readonly refreshing: boolean;
  readonly hasSettings: boolean;
  readonly hasOpenDiffs: boolean;
  readonly hasDelete: boolean;
  readonly onBack: () => void;
  readonly onToggleMenu: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenDiffs: () => void;
  readonly onRefresh: () => void;
  readonly onDelete: () => void;
}) {
  return (
    <>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: SPACING.xs,
          paddingTop: props.topPadding,
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
        style={{ background: THEME.bg }}
      >
        <BackButton onPress={props.onBack} />

        <View layout={{ flex: 1, alignItems: "center", paddingHorizontal: SPACING.xs }}>
          {props.headerTitle ? (
            <Text
              color={props.isStreaming ? THEME.accent : THEME.inkPrimary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={16}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {props.headerTitle}
            </Text>
          ) : null}
        </View>

        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onToggleMenu();
          }}
          accessibilityTitle="Thread actions"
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
            color={props.menuOpen ? THEME.accent : THEME.inkPrimary}
          />
        </Pressable>
      </View>

      {!props.showBareHeader ? (
        <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
      ) : null}

      {props.menuOpen ? (
        <View
          layout={{
            paddingHorizontal: SCREEN_MARGIN.feed,
            paddingVertical: SPACING.sm,
          }}
          style={{ background: THEME.surface0 }}
        >
          {props.hasSettings ? (
            <Pressable
              onPress={props.onOpenSettings}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                minHeight: HIT_TARGET,
                paddingVertical: SPACING.sm,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                Session Settings
              </Text>
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                {`${shortModelName(props.sessionModel)} · ${formatPermissionModeLabel(props.currentPermMode)}`}
              </Text>
            </Pressable>
          ) : null}

          {props.hasDiffs && props.hasOpenDiffs ? (
            <>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              <Pressable
                onPress={props.onOpenDiffs}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  minHeight: HIT_TARGET,
                  paddingVertical: SPACING.sm,
                }}
              >
                <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                  View Changes
                </Text>
                <Text color={THEME.ok} font={PSIONIC_FONTS.mono.regular} fontSize={13}>
                  {`+${props.totalAdditions} -${props.totalDeletions}`}
                </Text>
              </Pressable>
            </>
          ) : null}

          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <Pressable
            onPress={props.onRefresh}
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              minHeight: HIT_TARGET,
              paddingVertical: SPACING.sm,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
              {props.refreshing ? "Refreshing…" : "Refresh Transcript"}
            </Text>
            <Icon name="arrow.clockwise" size={15} color={THEME.inkMuted} />
          </Pressable>

          {props.hasDelete ? (
            <>
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
              <Pressable
                onPress={() => {
                  triggerHaptic("warning");
                  props.onDelete();
                }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  minHeight: HIT_TARGET,
                  paddingVertical: SPACING.sm,
                }}
              >
                <Text color={THEME.danger} font={PSIONIC_FONTS.sans.medium} fontSize={15}>
                  Delete Chat
                </Text>
                <Icon name="trash" size={15} color={THEME.danger} />
              </Pressable>
            </>
          ) : null}
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
        </View>
      ) : null}
    </>
  );
}
