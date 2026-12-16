import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { AttachSciFiFrame, type SciFiFrameMountInput } from "./frames/assembler.ts"

export interface SciFiFrameProps extends SciFiFrameMountInput {
  readonly key?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Arwes-adapted SVG sci-fi frame overlay primitive for `@openagentsinc/ui`.
 *
 * Mount inside any `position: relative` container to render a live-resizing,
 * stroke-drawing SVG pane (`kranox`, `octagon`, `nefrex`, `nero`, `corners`,
 * or `lines`) styled via `--oa-frame-bg`, `--oa-frame-bg-stroke`,
 * `--oa-frame-line`, and `--oa-frame-deco` CSS custom properties.
 */
export const SciFiFrame = <Msg>(h: Html.H<Msg>, props: SciFiFrameProps) => {
  const { key, className, testId, ...mountProps } = props
  const node = h.div
    .class(className !== undefined && className.length > 0 ? `oa-frame ${className}` : "oa-frame")
    .attrs({
      "aria-hidden": "true",
      "data-frame-variant": props.variant,
      "data-testid": testId
    })
    .onMount(AttachSciFiFrame(mountProps).pipe(Mount.map((never) => never)))
  return key !== undefined ? node.key(key) : node
}
