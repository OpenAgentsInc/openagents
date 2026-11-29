import * as Schema from "effect/Schema";

export const AtifTraceSourceSchema = Schema.Literals([
  "antigravity",
  "claude",
  "codex",
  "openagents",
  "opencode",
  "custom",
]);

export const AtifTraceStateSchema = Schema.Literals(["ended", "interrupted"]);
