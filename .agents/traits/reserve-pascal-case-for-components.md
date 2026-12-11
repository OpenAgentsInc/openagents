---
name: reserve-pascal-case-for-components
subject: Names of Effect UI components and of view helper functions.
requirement: Name a component, anything built by `make` on a definition from
  `Component.define` or `Html.component`, in PascalCase, such as `SearchBox`.
  Name every other function that returns markup for a view in lowerCamelCase,
  such as `navLinks(h)`. Shared design-system pieces that take `h` and return
  markup, such as `button(h, ...)` or `panel(h, ...)`, are view helpers too.
purpose: A reader can tell at a call site whether it mounts a component or
  inlines markup into the current view, even when both are called as `(h)`.
---
