import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import audioTranscriptsTable from "./_generated/tables/audioTranscripts";
import { AudioTranscriptSegmentSchema } from "./tables/audioTranscripts";

export const AudioTranscriptModeSchema = Schema.Literals(["local", "pro"]);
export const AudioTranscriptSourceSchema = Schema.Literals([
  "dictation",
  "file",
  "meeting",
  "voice_live",
]);
export const AudioTranscriptModelTierSchema = Schema.Literals([
  "cohere-transcribe-2-nano",
  "cohere-transcribe-2-2b",
  "parakeet-tdt-0.6b-v3",
  "on-device",
  "gemini-4-live",
]);
export const AudioTranscriptSyncStateSchema = Schema.Literals([
  "local_only",
  "pending_sync",
  "synced",
]);

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertAudioTranscriptInternal",
      args: () => ({
        transcriptId: Schema.String,
        accountId: Schema.String,
        mode: AudioTranscriptModeSchema,
        source: AudioTranscriptSourceSchema,
        modelTier: AudioTranscriptModelTierSchema,
        language: Schema.String,
        text: Schema.String,
        segments: Schema.Array(AudioTranscriptSegmentSchema),
        durationMs: Schema.Number,
        costUsdMicros: Schema.Number,
        syncState: AudioTranscriptSyncStateSchema,
        createdMs: Schema.Number,
        updatedMs: Schema.Number,
      }),
      returns: () => audioTranscriptsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAudioTranscriptsByAccountInternal",
      args: () => ({
        accountId: Schema.String,
        query: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(audioTranscriptsTable.Doc),
    }),
  );
