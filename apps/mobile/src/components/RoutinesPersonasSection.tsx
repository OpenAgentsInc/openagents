import { Fragment, useCallback, useState } from "react";
import type { AgentPersonaRecord } from "@openagentsinc/app-contracts";
import type { AssistantSyncFailure, AssistantSyncStore } from "../host/assistantSync.ts";
import { formatPersonaSubtitle } from "../screens/routinesScreenModel.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { HairlineRow, SectionBlock, TextAction } from "./RoutinesListPrimitives.tsx";

export interface RoutinesPersonasSectionProps {
  readonly personas: readonly AgentPersonaRecord[];
  readonly store: AssistantSyncStore;
  readonly onSyncError: (error: AssistantSyncFailure | null) => void;
  readonly onClearStatusNote?: () => void;
}

export function RoutinesPersonasSection(props: RoutinesPersonasSectionProps) {
  const { personas, store, onSyncError, onClearStatusNote } = props;
  const [pinningId, setPinningId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleTogglePin = useCallback(
    async (persona: AgentPersonaRecord) => {
      if (pinningId || deletingId) return;
      triggerHaptic("light");
      setPinningId(persona.id);
      onClearStatusNote?.();
      const { updatedAt: _updatedAt, deletedAt: _deletedAt, ...rest } = persona;
      const result = await store.upsertAndSyncPersona({
        ...rest,
        pinned: !persona.pinned,
      });
      setPinningId(null);
      onSyncError(result.ok ? null : (result.error ?? null));
    },
    [deletingId, onClearStatusNote, onSyncError, pinningId, store],
  );

  const handleDelete = useCallback(
    async (personaId: string) => {
      if (pinningId || deletingId) return;
      triggerHaptic("warning");
      setDeletingId(personaId);
      onClearStatusNote?.();
      const result = await store.deleteAndSyncPersona(personaId);
      setDeletingId(null);
      onSyncError(result.ok ? null : (result.error ?? null));
    },
    [deletingId, onClearStatusNote, onSyncError, pinningId, store],
  );

  const isBusy = pinningId !== null || deletingId !== null;

  return (
    <SectionBlock
      title="Personas"
      isEmpty={personas.length === 0}
      emptyText="No synced personas yet."
    >
      {personas.map((persona, index) => {
        const isPinning = pinningId === persona.id;
        const isDeleting = deletingId === persona.id;
        const pinLabel = isPinning
          ? persona.pinned
            ? "Unpinning…"
            : "Pinning…"
          : persona.pinned
            ? "Unpin"
            : "Pin";

        return (
          <HairlineRow
            key={persona.id}
            index={index}
            title={persona.name}
            subtitle={formatPersonaSubtitle(persona)}
            subtitleTone={persona.pinned ? "secondary" : "muted"}
            trailing={
              <Fragment>
                <TextAction
                  label={pinLabel}
                  accessibilityTitle={`${persona.pinned ? "Unpin" : "Pin"} ${persona.name}`}
                  disabled={isBusy}
                  muted={isPinning}
                  onPress={() => void handleTogglePin(persona)}
                />
                <TextAction
                  label={isDeleting ? "Deleting…" : "Delete"}
                  accessibilityTitle={`Delete ${persona.name}`}
                  disabled={isBusy}
                  muted={true}
                  onPress={() => void handleDelete(persona.id)}
                />
              </Fragment>
            }
          />
        );
      })}
    </SectionBlock>
  );
}
