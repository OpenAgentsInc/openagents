import { SPACING, THEME } from "@openagentsinc/design-tokens";
import type { AgentPersonaRecord } from "@openagentsinc/app-contracts";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import type { PersonasPanelProps } from "../contracts/index.ts";
import {
  formatPersonaSummary,
  sortPersonaRecords,
} from "../models/personasPanelLogic.ts";
import { EmptyState } from "./EmptyState.tsx";
import { HairlineRow } from "./HairlineRow.tsx";
import { NativePressable } from "./NativePressable.tsx";
import { SectionHeader } from "./SectionHeader.tsx";

export * from "../models/personasPanelLogic.ts";
export type { PersonasPanelProps };

export function PersonasPanel({ desktopApi, initialItems }: PersonasPanelProps) {
  const [items, setItems] = useState<readonly AgentPersonaRecord[]>(() =>
    initialItems ? sortPersonaRecords(initialItems) : [],
  );

  const handleDelete = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
    if (desktopApi?.deletePersona) {
      void desktopApi.deletePersona(id).catch(() => {});
    }
  };

  return (
    <View layout={{ gap: SPACING.md }}>
      <SectionHeader title="Personas" count={items.length} />

      {items.length === 0 ? (
        <EmptyState
          title="No custom personas yet."
          hint="Create personas to give Autopilot tailored roles and instructions."
        />
      ) : (
        <View>
          {items.map((item) => (
            <HairlineRow
              key={item.id}
              title={item.name}
              badge={item.pinned ? "Default" : undefined}
              subtitle={formatPersonaSummary(item)}
              trailing={
                <NativePressable
                  accessibilityTitle={`Delete persona ${item.name}`}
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
          ))}
        </View>
      )}
    </View>
  );
}
