import { SPACING, THEME } from "@openagentsinc/design-tokens";
import type { MemoryRecord } from "@openagentsinc/app-contracts";
import { useMemo, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { MemoryCategoryFilter, MemoryPanelProps } from "../contracts/index.ts";
import {
  filterMemoryRecords,
  formatMemoryCategory,
  formatMemoryScope,
  formatMemoryUpdatedAt,
  MEMORY_FILTER_TABS,
  sortMemoryRecords,
} from "../models/memoryPanelLogic.ts";
import { EmptyState } from "./EmptyState.tsx";
import { FilterTabs } from "./FilterTabs.tsx";
import { HairlineRow } from "./HairlineRow.tsx";
import { NativePressable } from "./NativePressable.tsx";
import { SearchInput } from "./SearchInput.tsx";
import { SectionHeader } from "./SectionHeader.tsx";

export * from "../models/memoryPanelLogic.ts";
export type { MemoryPanelProps };

export function MemoryPanel({
  desktopApi,
  initialItems,
  initialCategoryFilter = "all",
  initialSearchQuery = "",
}: MemoryPanelProps) {
  const [items, setItems] = useState<readonly MemoryRecord[]>(() =>
    initialItems ? sortMemoryRecords(initialItems) : [],
  );
  const [categoryFilter, setCategoryFilter] =
    useState<MemoryCategoryFilter>(initialCategoryFilter);
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);

  const visibleItems = useMemo(
    () => filterMemoryRecords(items, categoryFilter, searchQuery),
    [items, categoryFilter, searchQuery],
  );

  const handleDelete = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
    if (desktopApi?.deleteMemory) {
      void desktopApi.deleteMemory(id).catch(() => {});
    }
  };

  return (
    <View layout={{ gap: SPACING.md }}>
      <SectionHeader title="Memory" count={items.length} />

      <View layout={{ gap: SPACING.sm }}>
        <FilterTabs
          tabs={MEMORY_FILTER_TABS}
          activeId={categoryFilter}
          onSelect={setCategoryFilter}
          ariaLabel="Filter memories by category"
        />
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search memories…"
          ariaLabel="Search memories"
          clearAriaLabel="Clear memory search"
        />
      </View>

      {items.length === 0 ? (
        <EmptyState
          title="No saved memories yet."
          hint="Autopilot remembers preferences, ongoing projects, and key facts you save here."
        />
      ) : visibleItems.length === 0 ? (
        <EmptyState
          title="No matching memories."
          actionLabel="Clear filter"
          layout="inline"
          onAction={() => {
            setCategoryFilter("all");
            setSearchQuery("");
          }}
        />
      ) : (
        <View>
          {visibleItems.map((item) => {
            const updatedLabel = formatMemoryUpdatedAt(item.updatedAt);
            const metaParts = [
              formatMemoryCategory(item.category),
              formatMemoryScope(item.scope),
              ...(updatedLabel ? [updatedLabel] : []),
            ];
            return (
              <HairlineRow
                key={item.id}
                title={item.text}
                multilineTitle={true}
                meta={metaParts.join(" · ")}
                trailing={
                  <NativePressable
                    accessibilityTitle={`Delete memory ${item.text.slice(0, 32)}`}
                    onPress={() => handleDelete(item.id)}
                    layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.xxs }}
                  >
                    <Text
                      color={THEME.inkMuted}
                      fontWeight="medium"
                      fontSize={13}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      Delete
                    </Text>
                  </NativePressable>
                }
              />
            );
          })}
        </View>
      )}
    </View>
  );
}
