import { Schema } from "effect"

export const COMMAND_PALETTE_MODEL_SCHEMA_FIELDS = {
  commandPaletteOpen: Schema.Boolean,
  commandPaletteQuery: Schema.String,
  commandPaletteActiveValue: Schema.NullOr(Schema.String),
  commandPalettePage: Schema.NullOr(Schema.Literals(["models"]))
} as const

export const CLOSED_COMMAND_PALETTE_STATE = {
  commandPaletteOpen: false,
  commandPaletteQuery: "",
  commandPaletteActiveValue: null,
  commandPalettePage: null
} as const
