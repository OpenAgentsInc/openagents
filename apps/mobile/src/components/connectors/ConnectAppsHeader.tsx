import type { RefObject } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  type TextInputRef,
  View,
} from "nitro-ui-renderer";
import { CONNECTOR_CATEGORIES, type ConnectorCategory } from "../../host/connectors.ts";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { triggerHaptic as safeHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { THEME } from "../../ui/theme.ts";

export function ConnectAppsHeader(props: {
  readonly totalConnected: number;
  readonly connectedOnly: boolean;
  readonly selectedCategory: ConnectorCategory;
  readonly statusMessage: string | null;
  readonly onClose: () => void;
  readonly onToggleConnectedOnly: () => void;
  readonly onSelectCategory: (category: ConnectorCategory) => void;
  readonly onDismissStatus: () => void;
}) {
  return (
    <>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: 12,
          gap: 12,
        }}
      >
        <Pressable
          onPress={() => {
            safeHaptic("light");
            props.onClose();
          }}
          accessibilityTitle="Close Connect apps"
          layout={{
            width: 36,
            height: 36,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.border,
            cornerRadius: 999,
          }}
        >
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={18}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            ×
          </Text>
        </Pressable>

        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.semibold}
          fontSize={17}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Connect apps
        </Text>

        <Pressable
          onPress={() => {
            safeHaptic("light");
            props.onToggleConnectedOnly();
          }}
          accessibilityTitle={`${props.totalConnected} connected filter`}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderWidth: 1,
          }}
          style={{
            background: props.connectedOnly ? THEME.accentBg : THEME.surface1,
            borderColor: props.connectedOnly ? THEME.accent : THEME.border,
            cornerRadius: 999,
          }}
        >
          <View
            layout={{ width: 6, height: 6 }}
            style={{
              background: props.totalConnected > 0 ? THEME.ok : THEME.inkMuted,
              cornerRadius: 999,
            }}
          />
          <Text
            color={props.connectedOnly ? THEME.accent : THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {`${props.totalConnected} connected`}
          </Text>
        </Pressable>
      </View>

      <ScrollView
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        layout={{ flex: 0, height: 40 }}
      >
        <ScrollViewContent
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingHorizontal: 16,
            paddingVertical: 2,
          }}
        >
          {CONNECTOR_CATEGORIES.map((category) => {
            const active = category === props.selectedCategory;
            return (
              <Pressable
                key={category}
                onPress={() => {
                  safeHaptic("light");
                  props.onSelectCategory(category);
                }}
                layout={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderWidth: 1,
                }}
                style={{
                  background: active ? "#FFFFFF" : THEME.surface1,
                  borderColor: active ? "#FFFFFF" : THEME.border,
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={active ? THEME.inkInverse : THEME.inkSecondary}
                  font={active ? PSIONIC_FONTS.sans.semibold : PSIONIC_FONTS.sans.medium}
                  fontSize={13}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {category}
                </Text>
              </Pressable>
            );
          })}
        </ScrollViewContent>
      </ScrollView>

      {props.statusMessage ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            marginHorizontal: 16,
            marginTop: 8,
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderWidth: 1,
            gap: 8,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.borderStrong,
            cornerRadius: 12,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={13}
            layout={{ flex: 1 }}
          >
            {props.statusMessage}
          </Text>
          <Pressable onPress={props.onDismissStatus}>
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
              ×
            </Text>
          </Pressable>
        </View>
      ) : null}
    </>
  );
}

export function ConnectAppsSearchBar(props: {
  readonly searchInputRef: RefObject<TextInputRef | null>;
  readonly searchQuery: string;
  readonly safeAreaBottom: number;
  readonly onChangeQuery: (text: string) => void;
  readonly onClearQuery: () => void;
}) {
  return (
    <View
      layout={{
        paddingHorizontal: 16,
        paddingTop: 10,
        paddingBottom: Math.max(18, props.safeAreaBottom + 10),
      }}
      style={{ background: THEME.bg }}
    >
      <GlassSurface
        cornerRadius={999}
        interactive={true}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 8,
        }}
      >
        <Icon name="magnifyingglass" size={16} color={THEME.inkSecondary} />
        <TextInput
          ref={props.searchInputRef}
          placeholder="Search across apps and skills"
          defaultValue={props.searchQuery}
          onTextChanged={(ev) => props.onChangeQuery(ev.text)}
          layout={{
            flex: 1,
            height: 32,
            paddingVertical: 4,
          }}
        />
        {props.searchQuery.length > 0 ? (
          <Pressable
            onPress={props.onClearQuery}
            accessibilityTitle="Clear search"
            layout={{
              width: 24,
              height: 24,
              alignItems: "center",
              justifyContent: "center",
            }}
            style={{ background: THEME.surface2, cornerRadius: 999 }}
          >
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={13}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              ×
            </Text>
          </Pressable>
        ) : null}
      </GlassSurface>
    </View>
  );
}
