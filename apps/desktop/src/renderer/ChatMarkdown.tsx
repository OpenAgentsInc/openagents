import { tokenizeCode } from "@openagentsinc/shared/app";
import {
  type DesktopBridgeApi,
  getPlatformBridge,
  type RoutineRecord,
} from "@openagentsinc/app-contracts";
import {
  containsSecret,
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
} from "@openagentsinc/shared/app";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { OfferRoutineCard } from "./OfferRoutineCard.tsx";
import { SecretRequestCard } from "./SecretRequestCard.tsx";

export interface ChatFileLinkTarget {
  readonly path: string;
  readonly line?: number;
  readonly endLine?: number;
}

function getDesktopApi(): DesktopBridgeApi | undefined {
  return (globalThis as { window?: { openAgentsDesktop?: DesktopBridgeApi } }).window
    ?.openAgentsDesktop;
}

function CopyCodeButton({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="oa-code-copy-btn"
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
    <span key={`${prefixKey}-${i}`} className="oa-stream-token">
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
    <span className="oa-secret-pill mono">
      {revealed ? (
        <span className="oa-secret-pill-value">{value}</span>
      ) : (
        <span className="oa-secret-pill-label">Redacted {label}</span>
      )}
      <button
        type="button"
        className="oa-secret-pill-toggle"
        aria-label={revealed ? `Hide ${label}` : `Show ${label}`}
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
  streaming = false,
  onOpenFileLink?: (target: ChatFileLinkTarget) => void,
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
          <strong key={idx}>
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
              className={`oa-md-inline-code mono${streaming ? " oa-stream-token" : ""}`}
            >
              {renderTextWithSecrets(span.text, spanKey, false)}
            </code>
          );
        }
        return (
          <code
            key={idx}
            className={`oa-md-inline-code mono${streaming ? " oa-stream-token" : ""}`}
          >
            {span.text}
          </code>
        );
      case "link":
        return (
          <a
            key={idx}
            href={span.url}
            className={`oa-md-link${streaming ? " oa-stream-token" : ""}`}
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
            className={`oa-md-file-link mono${streaming ? " oa-stream-token" : ""}`}
            title={
              span.line !== undefined
                ? `${span.path}:${span.line}${span.endLine ? `-${span.endLine}` : ""}`
                : span.path
            }
            onClick={() => {
              if (onOpenFileLink) {
                onOpenFileLink({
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
            className={`oa-md-inline-code mono${streaming ? " oa-stream-token" : ""}`}
          >
            {span.label}
          </span>
        );
    }
  });
}

function renderInline(
  text: string,
  streaming = false,
  onOpenFileLink?: (target: ChatFileLinkTarget) => void,
): ReactNode[] {
  return renderInlineSpans(parseRichInlineMarkdown(text), streaming, onOpenFileLink);
}

function renderListItems(
  items: readonly RichListItem[],
  streaming = false,
  onOpenFileLink?: (target: ChatFileLinkTarget) => void,
): ReactNode {
  const isOrdered = items[0]?.ordered === true;
  const ListTag = isOrdered ? "ol" : "ul";
  return (
    <ListTag className={isOrdered ? "oa-md-list oa-md-olist" : "oa-md-list"}>
      {items.map((item, idx) => (
        <li
          key={idx}
          style={item.depth > 0 ? { marginLeft: `${item.depth * 16}px` } : undefined}
        >
          {renderInline(item.text, streaming, onOpenFileLink)}
        </li>
      ))}
    </ListTag>
  );
}

function HighlightedCodeBlock({
  code,
  language,
  streaming = false,
}: {
  readonly code: string;
  readonly language: string;
  readonly streaming?: boolean;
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
    <div className="oa-md-codeblock">
      <div className="oa-md-codeblock-head">
        <span className="mono">{displayLanguage}</span>
        <CopyCodeButton text={copyText} />
      </div>
      <pre className="oa-md-codeblock-pre mono">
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
                        <span className={streaming ? "oa-stream-line" : undefined}>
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
                  <span className={streaming ? "oa-stream-line" : undefined}>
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
 * Desktop Markdown renderer backed 100% by the shared `@openagentsinc/shared`
 * `parseRichMarkdownBlocks` / `parseRichInlineMarkdown` AST + Darklit syntax highlighting.
 * When `streaming` is true, newly revealed words and code lines fade in smoothly.
 */
export function ChatMarkdown({
  text,
  streaming = false,
  onOpenFileLink,
  onSecretProvided,
  onRoutineEnabled,
}: {
  readonly text: string;
  readonly streaming?: boolean;
  readonly onOpenFileLink?: (target: ChatFileLinkTarget) => void;
  readonly onSecretProvided?: (key: string) => void;
  readonly onRoutineEnabled?: (routine: RoutineRecord) => void;
}) {
  const blocks = parseRichMarkdownBlocks(text);

  return (
    <div className={`oa-markdown${streaming ? " oa-markdown-streaming" : ""}`}>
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
              streaming={streaming}
            />
          );
        }
        if (block.kind === "heading") {
          const cls = `oa-md-h oa-md-h${block.level}`;
          return (
            <div key={idx} className={cls}>
              {renderInline(block.text, streaming, onOpenFileLink)}
            </div>
          );
        }
        if (block.kind === "thematic_break") {
          return <hr key={idx} className="oa-md-hr" />;
        }
        if (block.kind === "blockquote") {
          return (
            <blockquote key={idx} className="oa-md-quote">
              {block.lines.map((l, li) => (
                <div key={li}>{renderInline(l, streaming, onOpenFileLink)}</div>
              ))}
            </blockquote>
          );
        }
        if (block.kind === "list") {
          return (
            <Fragment key={idx}>
              {renderListItems(block.items, streaming, onOpenFileLink)}
            </Fragment>
          );
        }
        if (block.kind === "table") {
          return (
            <div key={idx} className="oa-md-table-wrap">
              <table className="oa-md-table">
                <thead>
                  <tr>
                    {block.headers.map((h, hi) => (
                      <th key={hi} style={{ textAlign: block.alignments[hi] ?? "left" }}>
                        {renderInline(h, streaming, onOpenFileLink)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => (
                        <td key={ci} style={{ textAlign: block.alignments[ci] ?? "left" }}>
                          {renderInline(cell, streaming, onOpenFileLink)}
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
            <p key={idx} className="oa-md-p">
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
                        {renderInline(l, streaming, onOpenFileLink)}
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
          <p key={idx} className="oa-md-p">
            {lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {renderInline(l, streaming, onOpenFileLink)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
