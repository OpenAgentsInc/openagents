---
name: split-large-components-by-role
subject: Effect UI components large enough that reading one file is overwhelming.
requirement: Split a component by role once its non-view roles (init, commands,
  update and subscriptions) together pass about 150 lines, or its whole file
  passes about 500. Give it a folder with one file per role. `definition.ts`
  holds its schemas and the definition from `Component.define` or
  `Html.component`. `init.ts`, `commands.ts`, `update.ts`, `subscriptions.ts`
  and `view.ts` hold the pieces built with the definition's helpers, such as
  `Def.init` and `Def.update`, leaving out any role it lacks. A file named for
  the component only assembles them. It calls `make` with those pieces and
  provides its services, with no role written inline. Keep a smaller component
  in one file, even when it has commands and subscriptions.
applicability: A long view on its own isn't a reason to split by role; break it
  into fragments instead.
purpose: A reader can open the one role they care about, and every split
  component is laid out the same way. What makes a file hard to follow is a lot
  of logic mixed with a view. A mostly-markup file with a little logic reads
  fine as one file, and splitting it leaves near-empty role files to click
  through.
---
