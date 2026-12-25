# CLAUDE.md — Coalesce Starter Instructions

Read [AGENTS.md](./AGENTS.md) and consult the version-matched offline documentation before making any changes.

## Non-Negotiable Rules

- **Always consult the installed offline `docs/` first (`node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs`) — never guess APIs from Laravel PHP or React/Inertia.**
- **Keep HTTP handlers resource-oriented (`index`, `show`, `create`, `store`, `edit`, `update`, `destroy`); extract sub-resources instead of custom verbs.**
- **Use Effect 4.2.0 `Context.Service` + `Layer` + isomorphic `Effect.Schema`; zero process globals, zero `AsyncLocalStorage`, zero React.**
- **Test with `@openagentsinc/coalesce/testing` (`CoalesceTearTestLayer`, `DbTestLayer`, `WorkflowTestLayer`, `AiTestLayer`) and `@anomaly/tear`.**
- **100% of Google/Gemini cloud calls route strictly via `https://openagents.com/api/v1`.**

## Quick Docs Lookup

```sh
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs documentation
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --list
node .agents/skills/writing-coalesce-apps/scripts/docs-path.mjs --ui documentation
```

See `.agents/skills/*/SKILL.md` for subsystem-specific playbooks covering UI/GPU, Coax `#authority` & shaders, 3-tier `PsionicService` AI, database/models, validation/auth, queues/5-table workflows, `@anomaly/tear` testing, and upgrades.
