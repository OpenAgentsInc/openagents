---
name: name-derived-model-values-next
subject: Local bindings for replacement model fields in application update handlers.
requirement: When an update handler binds a computed replacement before
  assigning it, name it next<Field>, such as nextSlides. A payload already ready
  to assign needs no intermediate alias.
purpose: Readers can distinguish the existing field from its replacement,
  especially when a command uses the same replacement.
---
