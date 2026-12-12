import { focusCommandInput } from "@openagentsinc/ui"
import { focusAppInput } from "../bridge.ts"
import { CLOSED_COMMAND_PALETTE_STATE } from "../commandPaletteSchemas.ts"
import { isAppInteractiveAuth } from "../schemas.ts"
import { defineAppUpdateHandlers } from "./types.ts"

export const commandPaletteHandlers = defineAppUpdateHandlers({
  ToggledCommandPalette: ($) => {
    if (!isAppInteractiveAuth($.model.authState)) return $.model
    if ($.model.commandPaletteOpen) {
      queueMicrotask(() => focusAppInput(true))
      return $.evolve(CLOSED_COMMAND_PALETTE_STATE)
    }
    focusCommandInput("app-command-palette")
    return $.evolve({
      commandPaletteOpen: true,
      commandPaletteQuery: "",
      commandPaletteActiveValue: null,
      commandPalettePage: null
    })
  },

  ClosedCommandPalette: ($) => {
    if (!$.model.commandPaletteOpen) return $.model
    queueMicrotask(() => focusAppInput(true))
    return $.evolve(CLOSED_COMMAND_PALETTE_STATE)
  },

  UpdatedCommandPaletteQuery: ($, { query }) =>
    $.evolve({
      commandPaletteQuery: query,
      commandPaletteActiveValue: null
    }),

  ChangedCommandPaletteActive: ($, { value }) =>
    $.evolve({ commandPaletteActiveValue: value }),

  OpenedCommandPalettePage: ($, { page }) => {
    focusCommandInput("app-command-palette")
    return $.evolve({
      commandPalettePage: page,
      commandPaletteQuery: "",
      commandPaletteActiveValue: null
    })
  },

  PoppedCommandPalettePage: ($) => {
    focusCommandInput("app-command-palette")
    return $.evolve({
      commandPalettePage: null,
      commandPaletteQuery: "",
      commandPaletteActiveValue: null
    })
  }
})
