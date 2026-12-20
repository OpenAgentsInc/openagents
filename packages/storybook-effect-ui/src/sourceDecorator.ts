import { SNIPPET_RENDERED, SourceType } from "storybook/internal/docs-tools"
import { addons, useEffect } from "storybook/internal/preview-api"
import type { DecoratorFunction, StoryContext } from "storybook/internal/types"
import type { EffectUiRenderer } from "./types.ts"

const formatArgValue = (value: unknown): string => {
  if (typeof value === "string") return JSON.stringify(value)
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (value === null) return "null"
  if (value === undefined) return "undefined"
  try {
    return JSON.stringify(value)
  } catch {
    return "/* value */"
  }
}

export const formatEffectStorySnippet = (
  title: string,
  storyName: string,
  args: Readonly<Record<string, unknown>>,
  isComponent: boolean
): string => {
  const leafName = title.includes("/") ? (title.split("/").pop() ?? title) : title
  const ident = leafName.replace(/[^A-Za-z0-9_$]/g, "") || "Component"
  const entries = Object.entries(args).filter(([, v]) => v !== undefined)

  if (entries.length === 0) {
    return isComponent
      ? `// ${title} — ${storyName}\nconst rendered = yield* HtmlServer.renderToHtml(${ident}, {})`
      : `// ${title} — ${storyName}\n${ident}(h, {})`
  }

  const formattedEntries = entries
    .map(([key, value]) => `  ${/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key)}: ${formatArgValue(value)}`)
    .join(",\n")

  if (isComponent) {
    return [
      `// ${title} — ${storyName}`,
      `const rendered = yield* HtmlServer.renderToHtml(${ident}, {`,
      formattedEntries,
      `})`
    ].join("\n")
  }

  return [`// ${title} — ${storyName}`, `${ident}(h, {`, formattedEntries, `})`].join("\n")
}

const shouldSkipSource = (context: StoryContext<EffectUiRenderer>): boolean => {
  const sourceParam = context.parameters?.["docs"]?.source as
    | { readonly type?: string | undefined; readonly code?: string | undefined }
    | undefined
  if (sourceParam?.code !== undefined) return true
  if (sourceParam?.type === SourceType.CODE) return true
  return context.parameters?.["__isArgsStory"] === false && sourceParam?.type === SourceType.AUTO
}

export const sourceDecorator: DecoratorFunction<EffectUiRenderer> = (storyFn, context) => {
  const target = storyFn()
  const isComponent =
    typeof target === "object" &&
    target !== null &&
    (target as { readonly kind?: unknown }).kind === "component"
  const snippet = formatEffectStorySnippet(
    context.title,
    context.name,
    context.args,
    isComponent
  )

  useEffect(() => {
    if (shouldSkipSource(context)) return
    try {
      addons.getChannel().emit(SNIPPET_RENDERED, {
        id: context.id,
        args: context.args,
        source: snippet,
        format: "typescript"
      })
    } catch {
      // Outside Storybook channel runtime (e.g. unit tests).
    }
  })

  return target
}
