---
name: build-view-pieces-as-fragments
subject: Functions in an Effect UI component's view that take `h` and return
  markup.
requirement: Build each one with the component's definition, as
  `Def.fragment((h, ...args) => ...)`, named in lowerCamelCase. Don't type `h`
  by hand with `Component.Helper` for a piece only one component uses.
applicability: A helper shared by several components, such as a form field,
  takes `h` as a plain function. A function that doesn't take `h`, such as one
  returning a message string, stays a plain function.
purpose: A view piece is typed against its component's Model, messages and
  props by construction, and every view reads the same way.
---

```ts
const slidePicker = DeckEditorDef.fragment((h, slides: ReadonlyArray<LiveSlide>) =>
  h.nav(slides.map((slide) => slideTab(h, slide)))
)

export const view = DeckEditorDef.view((h, model) => h.main(slidePicker(h, model.slides)))
```
