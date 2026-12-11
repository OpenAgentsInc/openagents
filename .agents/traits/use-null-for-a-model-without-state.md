---
name: use-null-for-a-model-without-state
subject: The Model of an Effect UI component that keeps no state, defined with
  `Component.define` or `Html.component`.
requirement: Declare the Model as `Schema.Null` and return `null` from `init`.
  Do not use `Schema.Struct({})` with `init` returning `{}`.
applicability: Only for a component whose Model holds nothing. Once it needs a
  field, give it a `Schema.Struct` with that field.
purpose: "`null` says plainly that the component has no state, and its type is
  exact: `Schema.Struct({})` types the Model as `{}`, which TypeScript treats as
  any value except `null` and `undefined`, so it checks nothing."
---
```ts
const HomeDef = Html.component({
  name: "Home",
  model: Schema.Null,
  message: HomeMessage
})

export const Home = HomeDef.make({
  init: () => null,
  update: {
    ClickedRaceAFriend: ($) => $.run(PickRoomId.make({}))
  },
  view: (h) => ...
})
```
