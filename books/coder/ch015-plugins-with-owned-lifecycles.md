# 15. Plugins with owned lifecycles

> **Status: implemented.** Coder loads plugins from
> `~/.openagents/coder/plugins`: each one's commands become slash commands,
> its states are visible, and disabling it removes everything it
> registered. A signed plugin installs only when its Nostr signature
> verifies and its key is trusted. Hooks run on `session_start`,
> `turn_end` and `tool_call`, and a `tool_call` hook can refuse a call from
> Claude Code, Codex or Microcoder. Profiles choose and order a session's
> plugins, capabilities have a definition, one provider and users, a plugin
> drains before it stops, and a third-party plugin can be a Wasm module that
> imports only the host functions it was admitted.

Extensions to the harness need clear ownership. This chapter composes the
harness from ordered profiles and plugins. Every registration belongs to the
plugin that made it and is revoked when that plugin unloads. Third-party
plugins run in bounded Wasm and are distributed as signed Nostr events.

## What this chapter covers

- Profiles: ordered lists of plugins that make up a harness configuration.
- Capabilities with three roles: a definition, a provider and consumers.
- Owned registrations. Unloading a plugin removes every tool, hook and
  capability it registered.
- Visible states: installed, enabled, admitted, active, failed and draining.
- Third-party plugins in bounded Wasm with admitted capabilities only.
  DeepSeek Harness runs host plugins with the host process's authority;
  Psionic does not.
- Distribution as signed Nostr events, verified before install.

## What runs

A plugin is `NAME.json` in `~/.openagents/coder/plugins`
([plugins.coax](../../coder/tui/plugins.coax)):

```json
{"name":"tests","commands":[{"name":"test","run":"cargo test -q"}],
 "hooks":[{"on":"turn_end","run":"git status --short"}]}
```

`/test` in the terminal UI, or `coder run "/test"`, runs `cargo test -q`
as a `$ ` command in the session's folder, so it shows in the transcript
and the log like any other command. Words after the command's name are
passed on: `/test some_case` runs `cargo test -q some_case`.

### Hooks

A hook runs a shell command on an event: `session_start`, after a session's
log opens, or `turn_end`, after each turn's end line
(`cd_hooks` in [coder.coax](../../coder/tui/coder.coax)). It runs in the
session's folder with the event's context in its environment:

| Variable | Value |
| --- | --- |
| `CODER_EVENT` | `session_start` or `turn_end` |
| `CODER_SESSION` | The session's ID |
| `CODER_ENGINE` | The engine that ran the turn |
| `CODER_ENDING` | `finished`, `stopped` or `failed`; empty at `session_start` |

Its output, standard error included, shows as rows under `Hook(PLUGIN:
COMMAND)` and goes into the session log as a `hook` line:

```json
{"kind":"hook","on":"turn_end","plugin":"tests","run":"git status --short","ok":true,"text":" M src/parse.rs"}
```

A hook that runs longer than 30 seconds is ended and logged with `"ok":
false`. Only an active plugin's hooks run, so a disabled plugin's hooks stop
with its commands.

### Hooks on tool calls

A hook `on` `tool_call` runs before each tool call. `CODER_TOOL` holds the
call as the transcript shows it, such as `Bash(rm -rf build)`, and
`CODER_TOOL_INPUT` its input as JSON (up to 4,000 bytes). A hook that exits
non-zero refuses the call, and its output is the reason the agent sees:

```json
{"name":"guard","hooks":[{"on":"tool_call","run":"case \"$CODER_TOOL\" in *rm*) echo no rm here; exit 1;; esac"}]}
```

```json
{"kind":"hook","on":"tool_call","plugin":"guard","run":"…","tool":"Bash(rm -rf build)","ok":false,"text":"no rm here"}
```

- Claude Code: Coder registers a `PreToolUse` hook when an active plugin
  has a `tool_call` hook, so every call passes through it, even with
  permissions skipped. A refusal answers `permissionDecision: deny`.
- Codex: Coder asks Codex for approvals (policy `untrusted`), and each one
  passes the hooks first. Codex doesn't ask before commands it treats as
  safe to read, so those skip the hooks.
- Microcoder: when a plugin has a `tool_call` hook, or an approval policy
  or `--ask` is on, Coder starts the worker's run gated. Before each
  command, the run stops with `MR_ASK` and the worker writes
  `{"kind":"ask","command":...}`. Coder runs the hooks, then the policy,
  then asks the person if the policy says to ask. It answers
  `{"answer":true}` or `{"answer":false,"why":...}`. A refused command
  doesn't run; the model sees it with `refused` and the reason in its next
  state, and the run goes on (`mc_run_answer` in
  [run.coax](../../coax/lib/microcoder/run.coax)).

A `tool_call` hook that allows a call and prints nothing adds no row to the
transcript; the log still has its line.

### Owned registrations

The registry holds each command and hook with the index of the plugin that
made it. Disabling a plugin removes every registration it owns, and the
check walks the registry to show none is left. Admission checks every name
before it registers any, so a refused plugin leaves nothing behind either.
A command's name must be new: not a built-in (`/help`, `/clear`, `/engine`,
`/quit`, `/exit`, `/plugins`) and not another plugin's.

### States

| State | Means |
| --- | --- |
| installed | the file is there |
| enabled | it isn't on the `disabled` list |
| admitted | its manifest reads, a signature verifies, and no name collides |
| active | its registrations are made |
| failed | admission refused it; the reason is kept and shown |
| disabled | the person turned it off; it registers nothing |
| draining | it stops taking new work and finishes what it is running |

`PL_MOVES` lists the twelve transitions, and `pl_move` refuses any other.
`/plugins` and `coder plugins [--json]` show each plugin's state, its
commands and hooks, or the reason it failed. `/plugin disable NAME` and
`/plugin enable NAME` change it, and the `disabled` file keeps the choice.

```text
clash         active    /hello
demo          failed    a command's name is another plugin's
```

### Capabilities

A capability has three roles, each a field of a manifest:

```json
{"name":"fmt","defines":[{"name":"format","about":"lists files that need formatting"}],
 "provides":[{"name":"format","run":"gofmt -l ."}]}
{"name":"tidy","uses":["format"],"commands":[{"name":"tidy","run":"sh -c \"$CODER_CAP_FORMAT\""}]}
```

- A definition names the capability. Only one active plugin defines a
  name.
- A provider gives the command that does it. It needs a definition, and a
  capability has one provider.
- A user gets the provider's command as `CODER_CAP_FORMAT` in each of its
  commands and hooks (the name in capitals, `-` as `_`).

Admission checks all three before it registers anything, so `/tidy` above
runs `gofmt -l .`. A refusal names the rule: `format already has a
provider`, `uses lint, which no active plugin provides`, or `it provides
lint, which no plugin defines`. The capabilities are registrations like the
commands: each belongs to its plugin and goes with it. `coder plugins`
lists them (`defines format provides format`, `uses format`).

### Draining

A plugin doesn't stop in the middle of its work. Disabled while its
command runs, it moves to draining: its commands no longer start and its
hooks no longer run, but its registrations stay until the command ends,
then it is disabled. When a provider goes, each plugin that used it drains
the same way, then fails with `uses format, which lost its provider`.
Enabling the provider again admits those plugins afresh.

### Profiles

A profile is `~/.openagents/coder/profiles/NAME.json`:

```json
{"plugins":["fmt","tidy"]}
```

`--profile NAME` (or `CODER_PROFILE`) loads only the plugins the profile
names, in its order. Order matters: a plugin is admitted against the ones
before it, so a user listed before its provider fails, and the first of two
plugins that take the same command name keeps it. Without a profile, every
plugin in the directory loads, sorted by name. A profile that isn't there
stops Coder with exit 2.

### Wasm plugins

A third-party plugin can be a Wasm module instead of shell commands. Its
manifest admits the host functions it may call, and each command names an
export:

```json
{"name":"hello",
 "wasm":{"module":"hello.wasm","imports":["coder_print"],"seconds":3},
 "commands":[{"name":"hello","export":"hello"},{"name":"spin","export":"spin"}]}
```

The module is written in Coax ([hello.coax](../../coder/plugins/hello/hello.coax))
and built with `coder/tui/wasm_plugin.sh hello.coax hello.wasm hello spin`.
The host offers two functions, `coder_print(s: [] u8)` and
`coder_now_ms()`; a plugin declares them `#foreign`, and they become its
`env` imports.

Admission reads the module's bytes (`pl_wasm_check`):

- Every function it imports from `env` must be one the host offers and the
  manifest admits. Otherwise the plugin fails with, for example, `it
  imports env.coder_now_ms, which it was not admitted`. It never runs, so
  it can't call what it wasn't given.
- Its memory must declare a maximum of at most 16 MB.
- Each command's export must be one of the module's function exports.
- A signed plugin's manifest names the module's `sha256`, and the bytes
  must match, so the signature covers the code as well as the manifest.

A command runs `node coder/tui/wasm_host.cjs MODULE EXPORT IMPORTS SECONDS`.
The host instantiates the module with only the admitted functions, and
refuses it again if it imports anything else. It runs the export in a
worker thread with a 64 MB heap, and ends it after `seconds` (10 by
default, at most 60) with exit 124. The plugin runs with none of Coder's
authority: no files, no network and no processes, only the functions it
was admitted. The WASI functions the Coax runtime links for a failed
bounds check end the plugin instead of writing anywhere. Node is the one
part not written in Coax, because Coax has no Wasm engine.

In the check, `/hello` prints `hello from wasm`, `/spin` loops forever and
is stopped after 3 seconds, and a module built with the `clock` export
fails admission because it imports `coder_now_ms`.

### Signed plugins

A plugin file can be a signed Nostr event instead: kind 30078 (NIP-78,
application data) with a `d` tag `coder-plugin:NAME`, whose content is the
manifest. It installs only when `nostr_event_verify_vartime` accepts the
event and its public key is a line of `~/.openagents/coder/plugins/trusted`.
The check holds one signed with a throwaway test key, then changes one byte of the
content and sees it refused:

```sh
openagents nostr sign --kind 30078 --tags '[["d","coder-plugin:NAME"]]' --content "$(cat manifest.json)"
```

## Checks

```sh
coax test coder/tui/coder.coax    # owned registrations, transitions, refusals, signatures, capabilities, draining
python3 coder/tui/smoke.py        # a plugin's command runs; disabled, it keeps no command; hooks run on their events;
                                  # a hook and the policy refuse Microcoder's command; a capability's command reaches
                                  # its user; a profile loads its plugins in order
```

## Dependencies

- [Chapter 4](ch004-tools-as-typed-capabilities.md) and [Chapter 5](ch005-a-sandbox-and-approvals.md): tools and grants that plugins register.
- [Psionic chapter 59](../../books/psionic/ch059-run-in-the-browser.md): Coax compiled to Wasm.
- `coax/lib/nostr`: signed events (see the Part IV prerequisites in the
  [plan](PLAN.md)).

## Done means

- [x] After a plugin unloads, no registration it made remains.
- [x] A Wasm plugin that calls a capability it was not admitted is refused.
- [x] A plugin event with a bad signature does not install.
- [x] The state of each plugin is visible and changes only through the listed
  transitions.

## Sources

- `coder/tui/plugins.coax`; `coder/tui/coder.coax` (`/plugins`, `/plugin`,
  plugin commands, `coder plugins`).
- `coax/lib/nostr/event.coax` (`nostr_event_verify_vartime`).
- [Chapter plan](PLAN.md); moved from Part XXI of the [Psionic book](../../books/psionic/README.md) on 2026-11-01.
- [Harness notes from DeepSeek Harness](../../psionic/docs/harness.md).
