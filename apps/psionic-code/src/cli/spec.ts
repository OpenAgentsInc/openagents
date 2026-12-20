/**
 * Declarative `effect/cli` command tree specification with zero handler imports.
 * Adapted from `anomalyco/opencode` (`packages/cli/src/framework/spec.ts` @ `611984b651`, MIT).
 */
import * as Command from "effect/cli/Command"
import type * as GlobalFlag from "effect/cli/GlobalFlag"

type Options<Config extends Command.Command.Config, Shared extends Command.Command.FlagConfig, Commands extends ReadonlyArray<Any>> = {
  readonly description?: string; readonly aliases?: ReadonlyArray<string>; readonly hidden?: boolean
  readonly params?: Config; readonly sharedFlags?: Shared
  readonly globalFlags?: ReadonlyArray<GlobalFlag.GlobalFlag<any>>
  readonly examples?: ReadonlyArray<Command.Command.Example>; readonly commands?: Commands
}

export interface Node<Name extends string, Spec extends Command.Command<Name, any, any, any, any>, Commands extends Children> {
  readonly name: Name; readonly spec: Spec; readonly commands: Commands; readonly aliases: ReadonlyArray<Any>
}

export type Any = Node<string, Command.Command<any, any, any, any, any>, Children>
export type Children = Readonly<Record<string, Any>>
type ChildrenOf<Commands extends ReadonlyArray<Any>> = { readonly [Item in Commands[number] as Item["name"]]: Item }

export function make<
  const Name extends string,
  const Config extends Command.Command.Config = {},
  const Shared extends Command.Command.FlagConfig = {},
  const Commands extends ReadonlyArray<Any> = []
>(name: Name, options: Options<Config, Shared, Commands> = {}) {
  const aliases = options.aliases ?? [], params = options.params ?? ({} as Config), sharedFlags = options.sharedFlags ?? ({} as Shared)
  const buildSpec = <const CmdName extends string>(cmdName: CmdName, withFirstAlias: boolean) => {
    const shared = Command.make(cmdName, params).pipe(Command.withSharedFlags(sharedFlags))
    const described = options.description ? shared.pipe(Command.withDescription(options.description)) : shared
    const flagged = options.globalFlags?.length ? described.pipe(Command.withGlobalFlags(options.globalFlags)) : described
    const exampled = options.examples?.length ? flagged.pipe(Command.withExamples(options.examples)) : flagged
    const listed = options.hidden ? exampled.pipe(Command.unlisted) : exampled
    return withFirstAlias && aliases.length > 0 ? listed.pipe(Command.withAlias(aliases[0]!)) : listed
  }
  const commands = Object.fromEntries((options.commands ?? []).map((c) => [c.name, c])) as ChildrenOf<Commands>
  const extra = aliases.slice(1).map((alias) => ({ name: alias, spec: buildSpec(alias, false), commands, aliases: [] as ReadonlyArray<Any> }))
  return { name, spec: buildSpec(name, true), commands, aliases: extra }
}

export declare namespace Spec {
  export { Node, Any, Children }
}

export const Spec = { make } as const
