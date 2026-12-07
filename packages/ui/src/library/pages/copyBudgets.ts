/**
 * Slot and screen word budgets, from docs/design/DESIGN-BIBLE.md §4.2 and
 * Part 5. Each slot has a bad and a good example. A test checks that every
 * good example fits its budget and every bad one doesn't.
 */
export interface SlotBudget {
  readonly slot: string
  readonly words: number
  readonly bad: string
  readonly good: string
}

export const slotBudgets: ReadonlyArray<SlotBudget> = [
  { slot: "Button", words: 3, bad: "Click here to save changes", good: "Save" },
  { slot: "Navigation", words: 2, bad: "Your connected accounts", good: "Accounts" },
  { slot: "Panel header", words: 1, bad: "File changes", good: "Changes" },
  { slot: "Heading", words: 4, bad: "Manage how we notify you", good: "Notifications" },
  { slot: "Label", words: 4, bad: "Choose the model to use", good: "Model" },
  { slot: "Value chip", words: 2, bad: "Model: Opus (default)", good: "Opus" },
  { slot: "Placeholder", words: 5, bad: "Please enter your email address here", good: "ada@example.com" },
  { slot: "Tooltip", words: 5, bad: "Click to copy this link to your clipboard", good: "Copy link" },
  {
    slot: "Status",
    words: 10,
    bad: "Your changes have been successfully saved to the server and are now live.",
    good: "Saved."
  },
  {
    slot: "Hint",
    words: 12,
    bad: "When this is turned on, the agent will ask you before it runs any command at all.",
    good: "The agent asks before it runs a command."
  },
  { slot: "Empty state", words: 2, bad: "You have no threads yet", good: "No threads" },
  { slot: "Description", words: 0, bad: "Choose how we notify you.", good: "" }
]

export interface ScreenBudget {
  readonly screen: string
  /** `null` means the words are the person's content, not ours. */
  readonly words: number | null
}

export const screenBudgets: ReadonlyArray<ScreenBudget> = [
  { screen: "Voice", words: 0 },
  { screen: "Composer", words: 2 },
  { screen: "Empty state", words: 2 },
  { screen: "Empty chat", words: 5 },
  { screen: "Error", words: 10 },
  { screen: "Navigation", words: 20 },
  { screen: "Website hero", words: 25 },
  { screen: "Inspector", words: 35 },
  { screen: "Thread", words: null }
]
