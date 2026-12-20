# Contributing to OpenAgents

You can propose a change to `OpenAgentsInc/openagents` with a pull request from
your own fork. This page covers how to set up your fork, how the 8-directory
Effect/TypeScript + Coax workspace is organized, the checks to run before
opening a pull request, and how review works.

Agents on the OpenAgents team follow [AGENTS.md](AGENTS.md) instead: they work
in isolated git worktrees and push to `main`. This guide is for outside
contributors — people and agents alike.

## Before you start

You need:

- A GitHub account and the [`gh` CLI](https://cli.github.com/), logged in with `gh auth login`.
- `git`, `python3`, `pnpm` / Node.js (for `packages/*` and `apps/*`), and a C compiler:
  Clang on macOS (`xcode-select --install`) or GCC on Linux.

You do not need any OpenAgents secret, login, or private build host. Nothing in
the local contributor gate reads a secret or contacts a private server.

## Fork and branch

1. Fork the repository and clone your fork with submodules:

   ```sh
   gh repo fork OpenAgentsInc/openagents --clone -- --recurse-submodules
   cd openagents
   git submodule update --init --recursive
   ```

   `gh` names your fork `origin` and this repository `upstream`.

2. Create a feature branch from the latest `upstream/main`:

   ```sh
   git fetch upstream main
   git switch -c fix-composer-focus upstream/main
   git submodule update --init --recursive
   ```

   Keep one focused change per branch.

3. Commit your work and push the branch to your fork:

   ```sh
   git push -u origin fix-composer-focus
   ```

Your commits do not need an `Agent:` trailer (that trailer is enforced only for
team agents pushing directly to `main`). Write clear, present-tense commit
messages explaining what changed and why.

## Workspace overview & what a change must include

OpenAgents is organized into 8 root directories ([docs/REPO-MAP.md](docs/REPO-MAP.md)):

- **Product UI & Effect/TypeScript packages (`packages/*` + `apps/{desktop,web,ios,android}/`):**
  Shared `@effect/ui` components, schemas, agent orchestration, voice, ACP, and 3D
  packages live under `packages/` using the universal `@openagentsinc/*` scope,
  consumed by `apps/web/`, `apps/desktop/` (Electron), `apps/ios/`, and
  `apps/android/`. Before adding a new helper or widget, check
  [docs/reuse.md](docs/reuse.md) and extend the shared `@openagentsinc/*` owner.
- **Coax runtime, CLI/daemon & protocols (`runtime/*`, `apps/{cli,daemon}/`, `protocols/*`):**
  Written in [Coax](vendor/coax/coax/start-here.md) using `@coax/*` and
  `@psionic/*` package imports (`coax.toml`):
  1. **Context & wire hygiene.** Keep `#load` dependencies within the allowed
     edges in [`contexts.txt`](contexts.txt) ([docs/architecture/contexts.md](docs/architecture/contexts.md)).
     Register any new wire or persisted shape in [`protocols/proto/registry.json`](protocols/proto/registry.json)
     with a single owning codec.
  2. **Checks & `#authority`.** Write `#test` or `#forall` checks for every Coax
     module (`#load "FILE" #test;` or inline `#test`), and TypeScript Vitest suites
     for `packages/*` / `apps/*`. Any Coax file deciding money, admission, or
     security policy must declare `#authority;` and leave zero surviving mutants
     under `./vendor/coax/coax/bin/coax mutate FILE --changed upstream/main`.
  3. **Books (`docs/books/{coder,bitcoin,nostr,claude-code}/`).** When your change
     adds or updates a chapter or source-linked listing in one of the in-repo
     books, update its `SUMMARY.md` / `chapters.json` / `examples.json` as needed
     and verify `scripts/check-books.sh --check`.

## Run the checks

Run the repository contributor gate from the repository root before opening your
pull request:

```sh
scripts/check.sh
```

`scripts/check.sh` installs the pinned Coax compiler (`vendor/coax/coax/build.sh`),
then runs the local repository checks against your branch point (`upstream/main`
by default):

- `tools-check`, `wire-check`, and `layer-check` (`./vendor/coax/coax/web/tool.sh`).
- `scripts/check-books.sh --check` when book chapters, routes, or book tooling change.
- `./vendor/coax/coax/bin/coax test` on touched Coax suites, plus
  `./vendor/coax/coax/bin/coax mutate --changed` on touched `#authority` procedures.

If your change touches TypeScript packages or apps (`packages/*`, `apps/web/`,
`apps/desktop/`), also run:

```sh
pnpm install
pnpm check:packages && pnpm test:packages
pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test
pnpm --dir apps/web verify
```

Include the real command output in your pull request description. To preview
which Coax checks `scripts/check.sh` will run without executing them, pass
`scripts/check.sh --list` (or `--base REF` to compare against a specific ref).

## Open the pull request

```sh
gh pr create --repo OpenAgentsInc/openagents
```

Summarize:

- What problem the change solves and which package, app, runtime module, or book chapter it updates.
- The exact verification commands you ran (`scripts/check.sh`, `pnpm ...`) and their real outputs.

## Built-in MCP connector catalog

`CONNECTOR_CATALOG` in `packages/shared/src/project-connectors.ts` is reserved for a small
curated set of general-purpose developer and workspace platforms. We do not accept pull
requests adding third-party, regional, or domain-specific remote MCP servers to the
built-in catalog. Users can connect any external Streamable HTTP MCP endpoint (`https://`,
or `http://localhost` for local development) with OAuth 2.1, bearer token, or zero-auth
(`none`) directly through the `custom-mcp` connector.

## Review

An OpenAgents reviewer inspects fork pull requests from their diff
([docs/contributing/review.md](docs/contributing/review.md)) and either requests
changes or hands the pull request to a human maintainer to approve and
squash-merge. The commit on `main` preserves your authorship.

## License

This repository is licensed under the [MIT + NO CLAUDE License (`MITNC-1.0`)](LICENSE) (`LicenseRef-MITNC-1.0`). By
opening a pull request, you agree that your contribution is licensed under the
same terms. Do not contribute code you do not have the right to license under
`MITNC-1.0`. Per [AGENTS.md](AGENTS.md) and [LICENSE](LICENSE), pull requests or
contributions authored, generated, or assisted by Anthropic models or agents are
not accepted.
