---
name: separate-update-handlers
subject: The `update` handlers of an Effect UI component.
requirement: Put a blank line between the handlers in a component's `update`
  object, one-line handlers included, and between the cases of a `match` that
  handles a message's contents inside one of those handlers.
purpose: A reader scanning `update` can see where one message's handling ends
  and the next begins.
---

```ts
update: {
  HeardFromRoom: ($, { message }) =>
    Race.FromRoom.match(message, {
      Waiting: () => $.evolve({ phase: RacePhase.Waiting() }),

      Full: () => $.evolve({ phase: RacePhase.Full() })
    }),

  ClickedRejoin: ($) => $.evolve({ phase: RacePhase.Joining() })
}
```
