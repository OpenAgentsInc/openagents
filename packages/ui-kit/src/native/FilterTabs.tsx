import { RADIUS, SPACING, THEME } from "@openagentsinc/design-tokens";
import { ScrollView, ScrollViewContent, Text } from "nitro-ui-renderer";
import type { FilterTabOption, FilterTabsProps } from "../contracts/index.ts";
import { NativePressable } from "./NativePressable.tsx";

export type { FilterTabOption, FilterTabsProps };

export function FilterTabs<T extends string = string>({
  tabs,
  activeId,
  onSelect,
}: FilterTabsProps<T>) {
  return (
    <ScrollView
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      layout={{ flex: 0, height: 34 }}
    >
      <ScrollViewContent
        layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xs }}
      >
        {tabs.map((tab) => {
          const active = activeId === tab.id;
          return (
            <NativePressable
              key={tab.id}
              accessibilityTitle={tab.label}
              onPress={() => onSelect?.(tab.id)}
              layout={{
                paddingHorizontal: SPACING.sm,
                paddingVertical: 6,
                borderWidth: 1,
              }}
              style={{
                background: active ? THEME.inkPrimary : THEME.surface1,
                borderColor: active ? THEME.inkPrimary : THEME.border,
                cornerRadius: RADIUS.pill,
              }}
            >
              <Text
                color={active ? THEME.bg : THEME.inkSecondary}
                fontWeight="medium"
                fontSize={13}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {tab.label}
              </Text>
            </NativePressable>
          );
        })}
      </ScrollViewContent>
    </ScrollView>
  );
}
