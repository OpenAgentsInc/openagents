---
name: compose-views-by-visible-role
subject: Application view functions with multiple recognizable screen regions or
  substantial alternative renderings.
requirement: Extract those regions or alternatives into plainly named view
  functions so the parent reads as the screen it renders. Keep small cohesive
  views and trivial markup inline; no separate file is required.
purpose: A reader can locate the piece of UI to change without tracing an entire
  nested HTML tree.
---
