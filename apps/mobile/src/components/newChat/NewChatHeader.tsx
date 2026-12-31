import { Text, View } from "nitro-ui-renderer";
import type { NewChatRunMode } from "../../host/newChatModel.ts";
import { BackButton } from "../../ui/BackButton.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface NewChatHeaderProps {
  readonly topPad: number;
  readonly mode: NewChatRunMode;
  readonly onBack: () => void;
  readonly onSelectMode: (mode: NewChatRunMode) => void;
}

export function NewChatHeader(props: NewChatHeaderProps) {
  return (
    <>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: props.topPad,
          paddingBottom: SPACING.sm,
          paddingHorizontal: SPACING.md,
        }}
      >
        <BackButton onPress={props.onBack} />

        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            padding: 3,
            gap: 2,
          }}
          style={{
            background: THEME.surface1,
            cornerRadius: RADIUS.container,
          }}
        >
          <ModeToggleButton
            label="Local"
            active={props.mode === "local"}
            onPress={() => props.onSelectMode("local")}
          />
          <ModeToggleButton
            label="Cloud"
            active={props.mode === "cloud"}
            onPress={() => props.onSelectMode("cloud")}
          />
        </View>

        <View layout={{ width: HIT_TARGET, height: HIT_TARGET }} />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
    </>
  );
}

function ModeToggleButton(props: {
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        paddingHorizontal: SPACING.md,
        paddingVertical: SPACING.xxs + 2,
      }}
      style={{
        background: props.active ? THEME.surface2 : "transparent",
        cornerRadius: RADIUS.container - 2,
      }}
    >
      <Text
        color={props.active ? THEME.inkPrimary : THEME.inkMuted}
        font={props.active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
        fontSize={14}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
