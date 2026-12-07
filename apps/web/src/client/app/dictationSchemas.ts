import { Schema } from "effect"

export const AppLocalDictationState = Schema.Struct({
  status: Schema.Literals([
    "idle",
    "starting",
    "dictating",
    "transcribing",
    "downloading",
    "error"
  ]),
  partial: Schema.String,
  level: Schema.Number,
  error: Schema.NullOr(Schema.String),
  downloadPercent: Schema.NullOr(Schema.Number),
  mode: Schema.Literals(["clean", "verbatim"]),
  language: Schema.String,
  modelId: Schema.String,
  nanoInstalled: Schema.Boolean,
  bigInstalled: Schema.Boolean,
  binaryReady: Schema.Boolean
})
export type AppLocalDictationState = typeof AppLocalDictationState.Type

export const INITIAL_LOCAL_DICTATION_STATE: AppLocalDictationState = {
  status: "idle",
  partial: "",
  level: 0,
  error: null,
  downloadPercent: null,
  mode: "clean",
  language: "auto",
  modelId: "cohere-transcribe-2-nano",
  nanoInstalled: false,
  bigInstalled: false,
  binaryReady: false
}
