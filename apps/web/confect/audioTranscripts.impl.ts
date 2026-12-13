import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import audioTranscriptsSpec from "./audioTranscripts.spec";

const upsertAudioTranscriptInternal = FunctionImpl.make(
  schema,
  audioTranscriptsSpec,
  "upsertAudioTranscriptInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("audioTranscripts")
        .index("by_transcriptId", (q) => q.eq("transcriptId", args.transcriptId))
        .first()
        .pipe(Effect.orDie);

      const docBody = {
        transcriptId: args.transcriptId,
        accountId: args.accountId,
        mode: args.mode,
        source: args.source,
        modelTier: args.modelTier,
        language: args.language,
        text: args.text,
        segments: [...args.segments],
        durationMs: args.durationMs,
        costUsdMicros: args.costUsdMicros,
        syncState: args.syncState,
        createdMs: args.createdMs,
        updatedMs: args.updatedMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("audioTranscripts")
          .replace(existing.value._id, docBody)
          .pipe(Effect.orDie);
        return yield* reader
          .table("audioTranscripts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("audioTranscripts")
        .insert(docBody)
        .pipe(Effect.orDie);
      return yield* reader.table("audioTranscripts").get(id).pipe(Effect.orDie);
    }),
);

const listAudioTranscriptsByAccountInternal = FunctionImpl.make(
  schema,
  audioTranscriptsSpec,
  "listAudioTranscriptsByAccountInternal",
  ({ accountId, query, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        typeof limit === "number" && Number.isFinite(limit) && limit > 0
          ? Math.min(256, Math.trunc(limit))
          : 100;
      const rows = yield* reader
        .table("audioTranscripts")
        .index("by_account_created", (q) => q.eq("accountId", accountId), "desc")
        .take(cap)
        .pipe(Effect.orDie);

      const needle = (query ?? "").trim().toLowerCase();
      if (!needle) return rows;
      return rows.filter((row) => row.text.toLowerCase().includes(needle));
    }),
);

export default GroupImpl.make(schema, audioTranscriptsSpec).pipe(
  Layer.provide(
    Layer.mergeAll(
      upsertAudioTranscriptInternal,
      listAudioTranscriptsByAccountInternal,
    ),
  ),
  GroupImpl.finalize,
);
