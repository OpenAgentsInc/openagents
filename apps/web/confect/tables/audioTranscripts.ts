import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const AudioTranscriptSegmentSchema = Schema.Struct({
  startMs: Schema.Number,
  endMs: Schema.Number,
  text: Schema.String,
  speaker: Schema.optional(Schema.String),
});

export default Table.make(() =>
  Schema.Struct({
    transcriptId: Schema.String,
    accountId: Schema.String,
    mode: Schema.Literals(["local", "pro"]),
    source: Schema.Literals(["dictation", "file", "meeting", "voice_live"]),
    modelTier: Schema.Literals([
      "cohere-transcribe-2-nano",
      "cohere-transcribe-2-2b",
      "parakeet-tdt-0.6b-v3",
      "on-device",
      "gemini-4-live",
    ]),
    language: Schema.String,
    text: Schema.String,
    segments: Schema.Array(AudioTranscriptSegmentSchema),
    durationMs: Schema.Number,
    costUsdMicros: Schema.Number,
    syncState: Schema.Literals(["local_only", "pending_sync", "synced"]),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_transcriptId", ["transcriptId"])
  .index("by_account_created", ["accountId", "createdMs"])
  .index("by_account_syncState", ["accountId", "syncState", "createdMs"]);
