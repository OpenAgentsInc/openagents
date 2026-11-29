import { Component } from "@effect/ui"

export type {
  TerminalSplitDirection,
  TerminalWorkspaceEvents,
  TerminalWorkspaceMessage,
  TerminalWorkspaceModel,
  TerminalWorkspaceProps
} from "./TerminalWorkspace.ts"

/**
 * Code-split lazy wrapper around `TerminalWorkspace` (`TerminalMount` + `libghostty-vt` WASM).
 *
 * Keeping the dynamic `import()` as the SOLE runtime reference guarantees Vite emits
 * all terminal JS and `ghostty-vt.wasm` into a deferred chunk so zero terminal bytes
 * load during initial `/chat` render.
 */
export const LazyTerminalWorkspace = Component.lazy("TerminalWorkspace", () =>
  import("./TerminalWorkspace.ts").then((m) => m.TerminalWorkspace)
)
