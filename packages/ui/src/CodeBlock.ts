import type { Html } from "effect/ui/html"
import { formatCodeLanguageLabel, tokenizeCodeBlock } from "@openagentsinc/shared/syntax.ts"
import { CopyButton } from "./Button.ts"
import {
  tokenizeCodeLines,
  type CodeTokenizerPort
} from "./dom/codeTokenizerPort.ts"

export interface CodeBlockOptions {
  readonly code: string
  readonly language?: string | undefined
  readonly keyPrefix?: string | undefined
  readonly showCopyButton?: boolean | undefined
  readonly tokenizer?: CodeTokenizerPort | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const CodeBlock = <Msg>(h: Html.H<Msg>, options: CodeBlockOptions) => {
  const showCopy = options.showCopyButton !== false
  const langLabel = formatCodeLanguageLabel(options.language)
  const hasHeader = langLabel.length > 0
  const copyKey = options.keyPrefix ? `${options.keyPrefix}-copy` : "codeblock-copy"
  const copyAriaLabel = langLabel === "markdown" ? "Copy markdown" : "Copy code"

  return h.div
    .class(options.className ? `oa-codeblock ${options.className}` : "oa-codeblock")
    .attrs({ "data-testid": options.testId })
    .children(
      hasHeader
        ? h.div.class("oa-codeblock-header").children(
          h.span(langLabel),
          showCopy
            ? CopyButton(h, {
              key: copyKey,
              props: {
                copyValue: options.code,
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                ariaLabel: copyAriaLabel,
                testId: "oa-codeblock-copy"
              }
            })
            : null
        )
        : showCopy
          ? h.div.class("oa-codeblock-copy-floating").children(
            CopyButton(h, {
              key: copyKey,
              props: {
                copyValue: options.code,
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                ariaLabel: copyAriaLabel,
                testId: "oa-codeblock-copy"
              }
            })
          )
          : null,
      h.pre.class("oa-codeblock-pre").children(
        options.tokenizer
          ? h.code.children(
              ...tokenizeCodeLines(options.code, options.language, options.tokenizer).map(
                (tokens, lineIdx, all) =>
                  h.span.children(
                    ...tokens.map((tok) =>
                      tok.kind === "plain"
                        ? tok.text
                        : h.span
                            .class(`oa-code-tok oa-code-tok-${tok.kind} oa-syn-${tok.kind === "punctuation" ? "operator" : tok.kind}`)
                            .children(tok.text)
                    ),
                    lineIdx < all.length - 1 ? "\n" : ""
                  )
              )
            )
          : h.code.children(
              ...tokenizeCodeBlock(options.code, options.language).map((lineTokens, lineIdx, all) =>
                h.span.children(
                  ...lineTokens.map((tok) =>
                    tok.kind === "plain"
                      ? tok.text
                      : h.span.class(`oa-syn-${tok.kind}`).children(tok.text)
                  ),
                  lineIdx < all.length - 1 ? "\n" : ""
                )
              )
            )
      )
    )
}
