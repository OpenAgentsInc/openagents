/**
 * Lazy `effect/cli` handler wiring with compile-time exhaustive command coverage.
 * Adapted from `anomalyco/opencode` (`packages/cli/src/framework/runtime.ts` @ `611984b651`, MIT).
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Command from "effect/cli/Command"
import { PrintLogs } from "./commands.ts"
import type { Spec } from "./spec.ts"

export type Input<Value> =
  Value extends Spec.Node<infer _Name, infer Cmd, infer _Commands>
    ? Input<Cmd>
    : Value extends Command.Command<infer _Name, infer CmdInput, infer _Context, infer _Error, infer _Requirements>
      ? CmdInput
      : never

export type RuntimeHandler<Requirements = any> = (input: unknown) => Effect.Effect<void, unknown, Requirements>
export type Loader<Node extends Spec.Any, Requirements = any> = () => Promise<{ default: (input: Input<Node>) => Effect.Effect<void, any, Requirements> }>
type ProvidedCommand = Command.Command<string, unknown, unknown, unknown, any>

export type Handlers<Node extends Spec.Any> = keyof Node["commands"] extends never
  ? Loader<Node>
  : { readonly $?: Loader<Node> } & { readonly [Key in keyof Node["commands"]]: Handlers<Node["commands"][Key]> }

export interface LazyHandler { readonly spec: Command.Command.Any; readonly load: () => Promise<{ default: RuntimeHandler }> }
type RuntimeHandlers = (() => Promise<{ default: RuntimeHandler }>) | { readonly $?: () => Promise<{ default: RuntimeHandler }>; readonly [key: string]: RuntimeHandlers | (() => Promise<{ default: RuntimeHandler }>) | undefined }

export const handler = <const Node extends Spec.Any, Error, Requirements>(_node: Node, run: (input: Input<Node>) => Effect.Effect<void, Error, Requirements>) => run

export function handlers<const Root extends Spec.Any>(root: Root, tree: Handlers<Root>): ReadonlyArray<LazyHandler> {
  const result: Array<LazyHandler> = []
  function add(node: Spec.Any, value: RuntimeHandlers | undefined): void {
    if (!value) return
    if (typeof value === "function") {
      result.push({ spec: node.spec, load: value })
      for (const alias of node.aliases) result.push({ spec: alias.spec, load: value })
      return
    }
    if (value.$) {
      result.push({ spec: node.spec, load: value.$ })
      for (const alias of node.aliases) result.push({ spec: alias.spec, load: value.$ })
    }
    for (const [name, child] of Object.entries(node.commands)) add(child, value[name] as RuntimeHandlers | undefined)
  }
  add(root, tree as RuntimeHandlers)
  return result
}

export function provide(node: Spec.Any, registered: ReadonlyArray<LazyHandler>): ProvidedCommand {
  const found = registered.find((item) => item.spec === node.spec)
  const spec = found
    ? node.spec.pipe(Command.withHandler((input) => Effect.gen(function* () {
        if (yield* PrintLogs) { process.env["PSIONIC_DEBUG_TO_STDERR"] = "1"; if (!process.env["PSIONIC_DEBUG"]) process.env["PSIONIC_DEBUG"] = "*" }
        const rec = input as Record<string, unknown> | null
        const rawSandboxNet = rec !== null && typeof rec === "object" ? rec["sandboxNet"] : undefined
        if (Option.isOption(rawSandboxNet) && Option.isSome(rawSandboxNet)) {
          const netVal = String(rawSandboxNet.value).trim().toLowerCase()
          if (netVal === "isolated" || netVal === "default") {
            process.env["PSIONIC_SANDBOX_NET"] = netVal
          }
        }
        return yield* (yield* Effect.promise(found.load)).default(input)
      })))
    : node.spec
  const children = Object.values(node.commands)
  if (children.length === 0) return spec as ProvidedCommand
  return spec.pipe(Command.withSubcommands([...children.map((c) => provide(c, registered)), ...children.flatMap((c) => c.aliases.map((a) => provide(a, registered)))])) as ProvidedCommand
}

export const run = (commands: Spec.Any, registered: ReadonlyArray<LazyHandler>, options: { readonly version: string; readonly renderErrors?: boolean }) =>
  Command.run(provide(commands, registered).pipe(Command.withGlobalFlags([PrintLogs])), options) as Effect.Effect<void, unknown, Command.Environment>

export const runWith = (commands: Spec.Any, registered: ReadonlyArray<LazyHandler>, options: { readonly version: string; readonly renderErrors?: boolean }) => {
  const provided = provide(commands, registered).pipe(Command.withGlobalFlags([PrintLogs]))
  return (args: ReadonlyArray<string>) => Command.runWith(provided, options)(args) as Effect.Effect<void, unknown, Command.Environment>
}

export const Runtime = { handler, handlers, provide, run, runWith } as const
