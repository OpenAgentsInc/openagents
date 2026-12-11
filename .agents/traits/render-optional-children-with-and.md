---
name: render-optional-children-with-and
subject: Effect UI view code that renders a child only when a condition holds.
requirement: "Write `condition && child`, not `condition ? child : null` (or `:
  undefined` / `: false`). Keep a ternary only when both branches render
  something."
applicability: The condition is a boolean, or a value whose falsy form renders
  nothing (`null`, `undefined`, `false`). For an `Option`, test it first
  (`Option.isSome(maybeX) && ...`) or match it.
purpose: The child reads as "show this when", without an empty branch to skip
  past. Effect UI renders `false`, `null` and `undefined` as nothing, and a
  view's children can't be numbers, so `&&` can't leak a stray `0` into the
  page.
---
```ts
// Avoid
results.hidden
  ? CardButton(h, { variant: "primary", disabled: busy, onPress: ResultsPageMessage.ClickedReveal() })
    .children("Reveal results")
  : null

// Prefer
results.hidden &&
  CardButton(h, { variant: "primary", disabled: busy, onPress: ResultsPageMessage.ClickedReveal() })
    .children("Reveal results")
```

The Effect UI basics guide writes it this way: `model.error && h.p.attr("role", "alert").children(model.error)`. `View.Children` accepts `false | null | undefined` as holes.