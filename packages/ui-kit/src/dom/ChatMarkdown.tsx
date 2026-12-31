import * as stylex from "@stylexjs/stylex";
import {
  type DesktopBridgeApi,
  getPlatformBridge,
} from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import {
  containsSecret,
  healStreamingMarkdown,
  isRoutineOfferFenceLanguage,
  isSecretRequestFenceLanguage,
  parseRichInlineMarkdown,
  parseRichMarkdownBlocks,
  parseRoutineOfferBlock,
  parseSecretRequestBlock,
  redactSecrets,
  type RichInlineSpan,
  type RichListItem,
  splitTextWithSecrets,
  tokenizeCode,
} from "@openagentsinc/shared/app";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import type {
  ChatFileLinkTarget,
  ChatMarkdownProps,
  ChatMarkdownVariant,
} from "../contracts/index.ts";
import { OfferRoutineCard } from "./OfferRoutineCard.tsx";
import { SecretRequestCard } from "./SecretRequestCard.tsx";
import { useSmoothStreamText } from "./useSmoothStreamText.ts";

export type { ChatFileLinkTarget, ChatMarkdownProps, ChatMarkdownVariant };

const tokenFadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    color: noirColors.ink,
    fontSize: "13.5px",
    lineHeight: 1.58,
    minWidth: 0,
  },
  rootThinking: {
    gap: noirSpace.sm,
    fontSize: "12.5px",
    lineHeight: 1.55,
    color: noirColors.inkSecondary,
  },
  p: {
    margin: 0,
  },
  strong: {
    color: noirColors.ink,
    fontWeight: 600,
  },
  heading: {
    fontWeight: 600,
    letterSpacing: "-0.015em",
    color: noirColors.ink,
    marginTop: "6px",
  },
  headingThinking: {
    fontSize: noirType.md,
    marginTop: noirSpace.xs,
  },
  h1: { fontSize: "17.5px" },
  h2: { fontSize: "15.5px" },
  h3: { fontSize: noirType.base },
  h4: { fontSize: "13.5px" },
  inlineCode: {
    fontFamily: noirType.mono,
    fontSize: "0.88em",
    backgroundColor: noirColors.hover,
    borderRadius: "5px",
    paddingBlock: "1px",
    paddingInline: "5px",
    color: noirColors.ink,
  },
  inlineCodeThinking: {
    fontSize: "11.5px",
    backgroundColor: noirColors.surfaceTint,
  },
  link: {
    color: noirColors.ink,
    textDecoration: "underline",
    textUnderlineOffset: "2px",
    cursor: noirCursor.external,
  },
  fileLink: {
    display: "inline",
    paddingBlock: "1px",
    paddingInline: "6px",
    borderRadius: "5px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.chipBorder,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.chipBorderHover,
      },
    },
    backgroundColor: {
      default: noirColors.hover,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverStrong,
      },
    },
    color: noirColors.cyan,
    fontFamily: noirType.mono,
    fontSize: "12.5px",
    cursor: noirCursor.control,
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  list: {
    margin: 0,
    paddingLeft: "20px",
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.xs,
  },
  listThinking: {
    paddingLeft: "18px",
    gap: "3px",
  },
  listItemIndent: (depth: number) => ({
    marginLeft: `${depth * 16}px`,
  }),
  quote: {
    margin: 0,
    paddingBlock: noirSpace.xs,
    paddingInline: noirSpace.md,
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: noirColors.borderStrong,
    color: noirColors.inkSecondary,
  },
  hr: {
    borderWidth: 0,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: noirColors.borderSubtle,
    marginBlock: noirSpace.xs,
    marginInline: 0,
  },
  codeBlock: {
    borderRadius: noirRadii.md,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.shell,
    overflow: "hidden",
  },
  codeBlockHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBlock: "6px",
    paddingInline: noirSpace.md,
    backgroundColor: noirColors.surfaceTintSubtle,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    fontSize: "11.5px",
    fontFamily: noirType.mono,
    color: noirColors.inkSecondary,
  },
  copyBtn: {
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    borderWidth: 0,
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: "11.5px",
    fontFamily: noirType.sans,
    paddingBlock: "2px",
    paddingInline: "6px",
    borderRadius: "5px",
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  codeBlockPre: {
    margin: 0,
    paddingBlock: "10px",
    paddingInline: noirSpace.md,
    fontSize: noirType.sm,
    fontFamily: noirType.mono,
    lineHeight: 1.48,
    overflowX: "auto",
    color: noirColors.ink,
  },
  codeBlockPreThinking: {
    fontSize: "11.5px",
    paddingBlock: noirSpace.sm,
    paddingInline: "10px",
  },
  tableWrap: {
    overflowX: "auto",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: "12.5px",
  },
  th: {
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    paddingBlock: "6px",
    paddingInline: "10px",
    backgroundColor: noirColors.surfaceTintSubtle,
    fontWeight: 600,
    color: noirColors.ink,
  },
  td: {
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.borderSubtle,
    paddingBlock: "6px",
    paddingInline: "10px",
    color: noirColors.ink,
  },
  alignLeft: { textAlign: "left" },
  alignCenter: { textAlign: "center" },
  alignRight: { textAlign: "right" },
  secretPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingBlock: "1px",
    paddingInline: "6px",
    borderRadius: noirRadii.xs,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: noirColors.surfaceTintSoft,
    color: noirColors.inkSecondary,
    fontFamily: noirType.mono,
    fontSize: "0.86em",
    lineHeight: 1.4,
    verticalAlign: "baseline",
    maxWidth: "100%",
  },
  secretPillValue: {
    color: noirColors.ink,
    wordBreak: "break-all",
    whiteSpace: "pre-wrap",
  },
  secretPillToggle: {
    backgroundColor: "transparent",
    borderWidth: 0,
    paddingBlock: 0,
    paddingInline: "2px",
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontFamily: "inherit",
    fontSize: "0.92em",
    cursor: noirCursor.control,
    textDecoration: "underline",
    textUnderlineOffset: "2px",
    transitionProperty: "color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  streamToken: {
    animationName: tokenFadeIn,
    animationDuration: "280ms",
    animationTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
    animationFillMode: "both",
  },
  streamLine: {
    display: "inline",
    animationName: tokenFadeIn,
    animationDuration: "240ms",
    animationTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
    animationFillMode: "both",
  },
});

function getDesktopApi(): DesktopBridgeApi | undefined {
  return (globalThis as { window?: { openAgentsDesktop?: DesktopBridgeApi } }).window
    ?.openAgentsDesktop;
}

function CopyCodeButton({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied code to clipboard" : "Copy code to clipboard"}
      {...stylex.props(sx.copyBtn)}
      onClick={() => {
        getPlatformBridge()?.copyToClipboard(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

const STREAM_WORD_RE = /\S+\s*|\s+/g;

function renderStreamingWords(text: string, prefixKey: string): ReactNode {
  const parts = text.match(STREAM_WORD_RE);
  if (!parts || parts.length === 0) return text;
  return parts.map((part, i) => (
    <span key={`${prefixKey}-${i}`} {...stylex.props(sx.streamToken)}>
      {part}
    </span>
  ));
}

function RedactedSecretPill({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  const [revealed, setRevealed] = useState(false);
  return (
    <span {...stylex.props(sx.secretPill)} data-secret-pill="true">
      {revealed ? (
        <span {...stylex.props(sx.secretPillValue)}>{value}</span>
      ) : (
        <span>Redacted {label}</span>
      )}
      <button
        type="button"
        {...stylex.props(sx.secretPillToggle)}
        aria-label={revealed ? `Hide ${label}` : `Show ${label}`}
        aria-pressed={revealed}
        onClick={() => setRevealed((prev) => !prev)}
      >
        {revealed ? "Hide" : "Show"}
      </button>
    </span>
  );
}

function renderTextWithSecrets(
  text: string,
  prefixKey: string,
  streaming: boolean,
): ReactNode {
  if (!containsSecret(text)) {
    return streaming ? renderStreamingWords(text, prefixKey) : text;
  }
  const segments = splitTextWithSecrets(text);
  return segments.map((seg, i) =>
    seg.kind === "secret" ? (
      <RedactedSecretPill key={`${prefixKey}-sec-${i}`} label={seg.label} value={seg.value} />
    ) : (
      <Fragment key={`${prefixKey}-txt-${i}`}>
        {streaming ? renderStreamingWords(seg.text, `${prefixKey}-${i}`) : seg.text}
      </Fragment>
    ),
  );
}

function renderInlineSpans(
  spans: readonly RichInlineSpan[],
  streaming: boolean,
  isThinking: boolean,
  onOpenFile?: (target: ChatFileLinkTarget) => void,
): ReactNode[] {
  return spans.map((span, idx) => {
    const spanKey = `s${idx}`;
    switch (span.kind) {
      case "text":
        return (
          <Fragment key={idx}>
            {renderTextWithSecrets(span.text, spanKey, streaming)}
          </Fragment>
        );
      case "bold":
        return (
          <strong key={idx} {...stylex.props(sx.strong)}>
            {renderTextWithSecrets(span.text, spanKey, streaming)}
          </strong>
        );
      case "italic":
        return (
          <em key={idx}>
            {renderTextWithSecrets(span.text, spanKey, streaming)}
          </em>
        );
      case "strikethrough":
        return (
          <del key={idx}>
            {renderTextWithSecrets(span.text, spanKey, streaming)}
          </del>
        );
      case "code":
        if (containsSecret(span.text)) {
          return (
            <code
              key={idx}
              {...stylex.props(
                sx.inlineCode,
                isThinking && sx.inlineCodeThinking,
                streaming && sx.streamToken,
              )}
            >
              {renderTextWithSecrets(span.text, spanKey, false)}
            </code>
          );
        }
        return (
          <code
            key={idx}
            {...stylex.props(
              sx.inlineCode,
              isThinking && sx.inlineCodeThinking,
              streaming && sx.streamToken,
            )}
          >
            {span.text}
          </code>
        );
      case "link":
        return (
          <a
            key={idx}
            href={span.url}
            {...stylex.props(sx.link, streaming && sx.streamToken)}
            onClick={(e) => {
              e.preventDefault();
              getPlatformBridge()?.openUrl(span.url);
            }}
          >
            {span.label}
          </a>
        );
      case "file_link":
        return (
          <button
            key={idx}
            type="button"
            {...stylex.props(sx.fileLink, streaming && sx.streamToken)}
            title={
              span.line !== undefined
                ? `${span.path}:${span.line}${span.endLine ? `-${span.endLine}` : ""}`
                : span.path
            }
            aria-label={`Open file ${span.label}`}
            onClick={() => {
              if (onOpenFile) {
                onOpenFile({
                  path: span.path,
                  line: span.line,
                  endLine: span.endLine,
                });
                return;
              }
              const api = getDesktopApi();
              if (api) {
                void api.revealPathInFileManager(span.path);
              } else {
                getPlatformBridge()?.copyToClipboard(span.path);
              }
            }}
          >
            {span.label}
          </button>
        );
      case "citation":
        return (
          <span
            key={idx}
            {...stylex.props(
              sx.inlineCode,
              isThinking && sx.inlineCodeThinking,
              streaming && sx.streamToken,
            )}
          >
            {span.label}
          </span>
        );
    }
  });
}

function renderInline(
  text: string,
  streaming: boolean,
  isThinking: boolean,
  onOpenFile?: (target: ChatFileLinkTarget) => void,
): ReactNode[] {
  return renderInlineSpans(parseRichInlineMarkdown(text), streaming, isThinking, onOpenFile);
}

function renderListItems(
  items: readonly RichListItem[],
  streaming: boolean,
  isThinking: boolean,
  onOpenFile?: (target: ChatFileLinkTarget) => void,
): ReactNode {
  const isOrdered = items[0]?.ordered === true;
  const ListTag = isOrdered ? "ol" : "ul";
  return (
    <ListTag {...stylex.props(sx.list, isThinking && sx.listThinking)}>
      {items.map((item, idx) => (
        <li key={idx} {...stylex.props(item.depth > 0 && sx.listItemIndent(item.depth))}>
          {renderInline(item.text, streaming, isThinking, onOpenFile)}
        </li>
      ))}
    </ListTag>
  );
}

function headingLevelStyle(level: number) {
  if (level === 1) return sx.h1;
  if (level === 2) return sx.h2;
  if (level === 3) return sx.h3;
  return sx.h4;
}

function tableAlignStyle(align?: "left" | "center" | "right") {
  if (align === "center") return sx.alignCenter;
  if (align === "right") return sx.alignRight;
  return sx.alignLeft;
}

function HighlightedCodeBlock({
  code,
  language,
  streaming = false,
  isThinking = false,
}: {
  readonly code: string;
  readonly language: string;
  readonly streaming?: boolean;
  readonly isThinking?: boolean;
}) {
  const hasSecrets = useMemo(() => containsSecret(code), [code]);
  const segments = useMemo(
    () => (hasSecrets ? splitTextWithSecrets(code) : null),
    [code, hasSecrets],
  );
  const highlighted = useMemo(
    () => (hasSecrets ? null : tokenizeCode(code, language)),
    [code, language, hasSecrets],
  );
  const displayLanguage = highlighted
    ? language
      ? highlighted.displayLanguage
      : "text"
    : language || "text";
  const copyText = hasSecrets ? redactSecrets(code) : code;

  return (
    <div {...stylex.props(sx.codeBlock)} data-code-block="true">
      <div {...stylex.props(sx.codeBlockHead)}>
        <span>{displayLanguage}</span>
        <CopyCodeButton text={copyText} />
      </div>
      <pre
        data-scroll-fade="horizontal"
        {...stylex.props(sx.codeBlockPre, isThinking && sx.codeBlockPreThinking)}
      >
        <code>
          {segments
            ? segments.map((seg, si) => {
                if (seg.kind === "secret") {
                  return (
                    <RedactedSecretPill
                      key={`csec-${si}`}
                      label={seg.label}
                      value={seg.value}
                    />
                  );
                }
                const chunkHighlighted = tokenizeCode(seg.text, language);
                return (
                  <Fragment key={`ctxt-${si}`}>
                    {chunkHighlighted.lines.map((line, li) => (
                      <Fragment key={`${si}-${line.lineNumber}`}>
                        {li > 0 && "\n"}
                        <span {...stylex.props(streaming && sx.streamLine)}>
                          {line.tokens.map((tok, ti) => (
                            <span key={ti} style={{ color: tok.color }}>
                              {tok.text}
                            </span>
                          ))}
                        </span>
                      </Fragment>
                    ))}
                  </Fragment>
                );
              })
            : highlighted!.lines.map((line, li) => (
                <Fragment key={line.lineNumber}>
                  {li > 0 && "\n"}
                  <span {...stylex.props(streaming && sx.streamLine)}>
                    {line.tokens.map((tok, ti) => (
                      <span key={ti} style={{ color: tok.color }}>
                        {tok.text}
                      </span>
                    ))}
                  </span>
                </Fragment>
              ))}
        </code>
      </pre>
    </div>
  );
}

/**
 * Pure StyleX Coder Noir Markdown renderer backed 100% by `@openagentsinc/shared/app`
 * (`parseRichMarkdownBlocks`, `parseRichInlineMarkdown`, `healStreamingMarkdown`,
 * `tokenizeCode`, and 11-class client-side secret masking).
 */
export function ChatMarkdown({
  text,
  streaming = false,
  smooth = false,
  variant = "default",
  onOpenFile,
  onOpenFileLink,
  onSecretProvided,
  onRoutineEnabled,
  onStreamReveal,
}: ChatMarkdownProps) {
  const smoothResult = useSmoothStreamText(text, Boolean(smooth && streaming), onStreamReveal);
  const effectiveOpenFile = onOpenFile ?? onOpenFileLink;
  const isThinking = variant === "thinking";
  const effectiveStreaming = smooth ? smoothResult.isRevealing : streaming;
  const rawText = smooth ? smoothResult.text : text;
  const processedText = useMemo(
    () => (effectiveStreaming ? healStreamingMarkdown(rawText) : rawText),
    [rawText, effectiveStreaming],
  );
  const blocks = useMemo(() => parseRichMarkdownBlocks(processedText), [processedText]);

  return (
    <div
      {...stylex.props(sx.root, isThinking && sx.rootThinking)}
      data-markdown-variant={variant}
    >
      {blocks.map((block, idx) => {
        if (block.kind === "code") {
          if (isSecretRequestFenceLanguage(block.language)) {
            const directive = parseSecretRequestBlock(block.code);
            if (directive) {
              return (
                <SecretRequestCard
                  key={`secret-req-${idx}-${directive.key}`}
                  directive={directive}
                  onProvided={onSecretProvided}
                />
              );
            }
          }
          if (isRoutineOfferFenceLanguage(block.language)) {
            const offer = parseRoutineOfferBlock(block.code);
            if (offer) {
              return (
                <OfferRoutineCard
                  key={`routine-offer-${idx}-${offer.name}`}
                  offer={offer}
                  onEnabled={onRoutineEnabled}
                />
              );
            }
          }
          return (
            <HighlightedCodeBlock
              key={idx}
              code={block.code}
              language={block.language}
              streaming={effectiveStreaming}
              isThinking={isThinking}
            />
          );
        }
        if (block.kind === "heading") {
          return (
            <div
              key={idx}
              {...stylex.props(
                sx.heading,
                headingLevelStyle(block.level),
                isThinking && sx.headingThinking,
              )}
            >
              {renderInline(block.text, effectiveStreaming, isThinking, effectiveOpenFile)}
            </div>
          );
        }
        if (block.kind === "thematic_break") {
          return <hr key={idx} {...stylex.props(sx.hr)} />;
        }
        if (block.kind === "blockquote") {
          return (
            <blockquote key={idx} {...stylex.props(sx.quote)}>
              {block.lines.map((l, li) => (
                <div key={li}>
                  {renderInline(l, effectiveStreaming, isThinking, effectiveOpenFile)}
                </div>
              ))}
            </blockquote>
          );
        }
        if (block.kind === "list") {
          return (
            <Fragment key={idx}>
              {renderListItems(block.items, effectiveStreaming, isThinking, effectiveOpenFile)}
            </Fragment>
          );
        }
        if (block.kind === "table") {
          return (
            <div key={idx} data-scroll-fade="horizontal" {...stylex.props(sx.tableWrap)}>
              <table {...stylex.props(sx.table)}>
                <thead>
                  <tr>
                    {block.headers.map((h, hi) => (
                      <th key={hi} {...stylex.props(sx.th, tableAlignStyle(block.alignments[hi]))}>
                        {renderInline(h, effectiveStreaming, isThinking, effectiveOpenFile)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => (
                        <td key={ci} {...stylex.props(sx.td, tableAlignStyle(block.alignments[ci]))}>
                          {renderInline(cell, effectiveStreaming, isThinking, effectiveOpenFile)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (containsSecret(block.text) && block.text.includes("\n")) {
          const segments = splitTextWithSecrets(block.text);
          return (
            <p key={idx} {...stylex.props(sx.p)}>
              {segments.map((seg, si) => {
                if (seg.kind === "secret") {
                  return (
                    <RedactedSecretPill
                      key={`psec-${si}`}
                      label={seg.label}
                      value={seg.value}
                    />
                  );
                }
                const segLines = seg.text.split("\n");
                return (
                  <Fragment key={`ptxt-${si}`}>
                    {segLines.map((l, li) => (
                      <Fragment key={li}>
                        {li > 0 && <br />}
                        {renderInline(l, effectiveStreaming, isThinking, effectiveOpenFile)}
                      </Fragment>
                    ))}
                  </Fragment>
                );
              })}
            </p>
          );
        }
        const lines = block.text.split("\n");
        return (
          <p key={idx} {...stylex.props(sx.p)}>
            {lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {renderInline(l, effectiveStreaming, isThinking, effectiveOpenFile)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
