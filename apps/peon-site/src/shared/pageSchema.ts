import { Schema } from "effect"

export const PeonPagePropsSchema = Schema.Struct({
  releaseTag: Schema.String,
  wasmUrl: Schema.String,
  demoPackUrl: Schema.String,
  siteOrigin: Schema.String
})
export type PeonPageProps = typeof PeonPagePropsSchema.Type

export const PeonPageEnvelopeSchema = Schema.Struct({
  component: Schema.String,
  props: PeonPagePropsSchema
})
