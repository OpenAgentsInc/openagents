import type { ChatMessage } from "@openagentsinc/shared/wire.ts"

const T0 = 1_780_000_000_000
const MIN = 60_000

const message = (
  partial: Pick<ChatMessage, "id" | "role" | "turn" | "text"> & Partial<ChatMessage>
): ChatMessage => ({
  thinking: "",
  tools: [],
  ending: null,
  streaming: false,
  ...partial
})

/** One thread with prompts, tool steps, a failed run and a 14-minute gap. */
export const threadStructureFixture = (
  options: { readonly running?: boolean } = {}
): ReadonlyArray<ChatMessage> => [
  message({ id: "u1", role: "user", turn: 1, text: "Move the tokens to one file", startedAtMs: T0 }),
  message({
    id: "a1",
    role: "assistant",
    turn: 1,
    text: "The ink ladder now lives in one file.",
    startedAtMs: T0 + 2000,
    activity: [
      { id: "t1", kind: "thought", text: "Find every token file first." },
      { id: "r1", kind: "view", path: "styles/tokens.css", found: true, output: "" },
      { id: "r2", kind: "view", path: "styles/theme.css", found: true, output: "" },
      { id: "e1", kind: "command", command: "edit styles/tokens.css", exit: 0, output: "" },
      { id: "x1", kind: "command", command: "pnpm test", exit: 1, output: "1 failed" },
      { id: "e2", kind: "command", command: "edit styles/theme.css", exit: 0, output: "" },
      { id: "x2", kind: "command", command: "pnpm test", exit: 0, output: "ok" }
    ]
  }),
  message({ id: "u2", role: "user", turn: 2, text: "Open a pull request", startedAtMs: T0 + 14 * MIN }),
  message({
    id: "a2",
    role: "assistant",
    turn: 2,
    text: options.running ? "" : "The pull request is open.",
    startedAtMs: T0 + 14 * MIN + 1000,
    streaming: options.running === true,
    activity: [
      {
        id: "x3",
        kind: "command",
        command: "gh pr create --fill",
        exit: options.running ? null : 0,
        output: "",
        running: options.running === true
      }
    ]
  })
]
