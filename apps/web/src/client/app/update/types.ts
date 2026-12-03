import { type Component } from "effect/ui"
import { type BareModel } from "../schemas.ts"
import { type BareMsg } from "../msg.ts"

export type BareUpdateHandler<Tag extends BareMsg["_tag"]> = (
  $: Component.Update<BareModel, BareMsg, never, {}, {}, Extract<BareMsg, { readonly _tag: Tag }>>,
  msg: Extract<BareMsg, { readonly _tag: Tag }>
) =>
  | Component.Step<BareModel, BareMsg, never, any>
  | Component.Next<BareModel, BareMsg, never, any>
  | BareModel

export const defineBareUpdateHandlers = <
  const T extends {
    readonly [K in keyof T]: K extends BareMsg["_tag"] ? BareUpdateHandler<K> : never
  }
>(
  handlers: T
): T => handlers
