import { type Component } from "effect/ui"
import { type AppModel } from "../schemas.ts"
import { type AppMsg } from "../msg.ts"

export type AppUpdateHandler<Tag extends AppMsg["_tag"]> = (
  $: Component.Update<AppModel, AppMsg, never, {}, {}, Extract<AppMsg, { readonly _tag: Tag }>>,
  msg: Extract<AppMsg, { readonly _tag: Tag }>
) =>
  | Component.Step<AppModel, AppMsg, never, any>
  | Component.Next<AppModel, AppMsg, never, any>
  | AppModel

export const defineAppUpdateHandlers = <
  const T extends {
    readonly [K in keyof T]: K extends AppMsg["_tag"] ? AppUpdateHandler<K> : never
  }
>(
  handlers: T
): T => handlers
