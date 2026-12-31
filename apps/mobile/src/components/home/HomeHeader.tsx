import { Text, TextInput, View } from "nitro-ui-renderer";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SCREEN_MARGIN, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface HomeHeaderProps {
  readonly safeAreaTop: number;
  readonly showSearch: boolean;
  readonly errorNotice: string | null;
  readonly onOpenDrawer: () => void;
  readonly onNewChat: () => void;
  readonly onSearchChange: (text: string) => void;
}

export function HomeHeader(props: HomeHeaderProps) {
  const topPadding = Math.max(54, props.safeAreaTop + SPACING.xs);

  return (
    <View>
      {/* 3-Slot Header: [≡]  Chats  [+] */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: topPadding,
          paddingBottom: SPACING.xs,
          paddingHorizontal: SPACING.xs,
        }}
      >
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onOpenDrawer();
          }}
          accessibilityTitle="Open navigation drawer"
          layout={{
            width: HIT_TARGET,
            height: HIT_TARGET,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="line.3.horizontal" size={20} color={THEME.inkPrimary} />
        </Pressable>

        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.bold}
          fontSize={20}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Chats
        </Text>

        <Pressable
          onPress={props.onNewChat}
          accessibilityTitle="New chat"
          layout={{
            width: HIT_TARGET,
            height: HIT_TARGET,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name="plus" size={22} color={THEME.inkPrimary} />
        </Pressable>
      </View>

      {props.showSearch ? (
        <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingBottom: SPACING.sm }}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: SPACING.xs,
              height: 40,
              paddingHorizontal: SPACING.sm,
            }}
            style={{
              background: THEME.surface1,
              cornerRadius: RADIUS.container,
            }}
          >
            <Icon name="magnifyingglass" size={14} color={THEME.inkMuted} />
            <TextInput
              placeholder="Search chats"
              verbatim={true}
              defaultValue=""
              onTextChanged={(ev) => props.onSearchChange(ev.text)}
              layout={{ flex: 1, height: 32 }}
            />
          </View>
        </View>
      ) : null}

      {props.errorNotice ? (
        <View layout={{ paddingHorizontal: SCREEN_MARGIN.feed, paddingBottom: SPACING.xs }}>
          <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
            {props.errorNotice}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
