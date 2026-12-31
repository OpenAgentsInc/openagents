import { useMemo } from "react";
import type { RoutineRecord } from "@openagentsinc/app-contracts";
import { Text, View } from "nitro-ui-renderer";
import { CodeBlockCard } from "../components/CodeBlockCard.tsx";
import {
  parseRichMarkdownBlocks,
  type RichMarkdownBlock,
} from "../host/richMarkdown.ts";
import { PSIONIC_FONTS } from "./fonts.ts";
import { MarkdownTable } from "./MarkdownTable.tsx";
import { NativeMarkdownText } from "./RichText.tsx";
import { THEME } from "./theme.ts";

export interface RichMarkdownBlockViewProps {
  readonly block: RichMarkdownBlock;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly color?: string;
  readonly selectable?: boolean;
  readonly codeWrap?: boolean;
  readonly onLinkPress?: (url: string) => void;
  readonly onCitationPress?: (citation: string) => void;
  readonly onSecretProvided?: (key: string) => void;
  readonly onEnableRoutine?: (
    routine: RoutineRecord,
  ) => Promise<RoutineRecord | void> | RoutineRecord | void;
  readonly onRoutineEnabled?: (routine: RoutineRecord) => void;
}

/**
 * Renders a single parsed `RichMarkdownBlock` (heading, paragraph, GFM table,
 * blockquote, nested bullet/numbered list, fenced code block, or thematic break).
 */
export function RichMarkdownBlockView(props: RichMarkdownBlockViewProps) {
  const { block } = props;
  const fontSize = props.fontSize ?? 15;
  const lineHeight = props.lineHeight ?? 22;
  const color = props.color ?? THEME.inkPrimary;
  const selectable = props.selectable ?? true;

  switch (block.kind) {
    case "heading": {
      const size = block.level === 1 ? 20 : block.level === 2 ? 17 : 15;
      return (
        <NativeMarkdownText
          text={`**${block.text}**`}
          fontSize={size}
          lineHeight={size + 6}
          color={THEME.inkPrimary}
          selectable={selectable}
          onLinkPress={props.onLinkPress}
          onCitationPress={props.onCitationPress}
        />
      );
    }

    case "blockquote":
      return (
        <View
          layout={{
            flexDirection: "row",
            overflow: "hidden",
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.separator,
            cornerRadius: 10,
          }}
        >
          <View layout={{ width: 3 }} style={{ background: THEME.accent }} />
          <View layout={{ flex: 1, paddingHorizontal: 12, paddingVertical: 9 }}>
            <NativeMarkdownText
              text={block.text}
              fontSize={Math.max(13, fontSize - 1)}
              lineHeight={Math.max(19, lineHeight - 1)}
              color={THEME.inkSecondary}
              selectable={selectable}
              onLinkPress={props.onLinkPress}
              onCitationPress={props.onCitationPress}
            />
          </View>
        </View>
      );

    case "list":
      return (
        <View layout={{ gap: 6, paddingLeft: 2 }}>
          {block.items.map((item, idx) => (
            <View
              key={`li_${idx}`}
              layout={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                paddingLeft: item.depth * 16,
              }}
            >
              <Text
                color={item.depth === 0 ? THEME.accent : THEME.inkMuted}
                font={item.ordered ? PSIONIC_FONTS.mono.medium : PSIONIC_FONTS.sans.bold}
                fontSize={item.ordered ? Math.max(12, fontSize - 2) : 14}
                lineHeight={lineHeight}
              >
                {item.marker}
              </Text>
              <View layout={{ flex: 1 }}>
                <NativeMarkdownText
                  text={item.text}
                  fontSize={fontSize}
                  lineHeight={lineHeight}
                  color={color}
                  selectable={selectable}
                  onLinkPress={props.onLinkPress}
                  onCitationPress={props.onCitationPress}
                />
              </View>
            </View>
          ))}
        </View>
      );

    case "table":
      return (
        <MarkdownTable
          headers={block.headers}
          alignments={block.alignments}
          rows={block.rows}
          fontSize={fontSize}
          onLinkPress={props.onLinkPress}
          onCitationPress={props.onCitationPress}
        />
      );

    case "code":
      return (
        <CodeBlockCard
          code={block.code}
          language={block.language}
          codeWrap={props.codeWrap ?? false}
          onSecretProvided={props.onSecretProvided}
          onEnableRoutine={props.onEnableRoutine}
          onRoutineEnabled={props.onRoutineEnabled}
        />
      );

    case "thematic_break":
      return (
        <View layout={{ paddingVertical: 4 }}>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
        </View>
      );

    case "paragraph":
      return (
        <NativeMarkdownText
          text={block.text}
          fontSize={fontSize}
          lineHeight={lineHeight}
          color={color}
          selectable={selectable}
          onLinkPress={props.onLinkPress}
          onCitationPress={props.onCitationPress}
        />
      );
  }
}

export interface RichMarkdownDocumentProps {
  readonly markdown: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly color?: string;
  readonly selectable?: boolean;
  readonly codeWrap?: boolean;
  readonly onLinkPress?: (url: string) => void;
  readonly onCitationPress?: (citation: string) => void;
  readonly onSecretProvided?: (key: string) => void;
  readonly onEnableRoutine?: (
    routine: RoutineRecord,
  ) => Promise<RoutineRecord | void> | RoutineRecord | void;
  readonly onRoutineEnabled?: (routine: RoutineRecord) => void;
}

/**
 * Full-document rich Markdown renderer for `ChatThreadScreen` and assistant responses.
 * Renders headings, native selectable attributed paragraphs, GFM tables, blockquotes,
 * nested bullet & numbered lists, strikethrough, inline citations, and syntax-highlighted code blocks.
 */
export function RichMarkdownDocument(props: RichMarkdownDocumentProps) {
  const blocks = useMemo(
    () => parseRichMarkdownBlocks(props.markdown),
    [props.markdown],
  );

  if (blocks.length === 0) {
    return null;
  }

  return (
    <View layout={{ gap: 10 }}>
      {blocks.map((block, idx) => (
        <RichMarkdownBlockView
          key={`mb_${idx}_${block.kind}`}
          block={block}
          fontSize={props.fontSize}
          lineHeight={props.lineHeight}
          color={props.color}
          selectable={props.selectable}
          codeWrap={props.codeWrap}
          onLinkPress={props.onLinkPress}
          onCitationPress={props.onCitationPress}
          onSecretProvided={props.onSecretProvided}
          onEnableRoutine={props.onEnableRoutine}
          onRoutineEnabled={props.onRoutineEnabled}
        />
      ))}
    </View>
  );
}
