import { useMemo } from "react";
import { ScrollView, ScrollViewContent, View } from "nitro-ui-renderer";
import {
  flattenRichInlinePlainText,
  parseRichInlineMarkdown,
  type TableAlignment,
} from "../host/richMarkdown.ts";
import { NativeMarkdownText } from "./RichText.tsx";
import { THEME } from "./theme.ts";

export interface MarkdownTableProps {
  readonly headers: ReadonlyArray<string>;
  readonly alignments: ReadonlyArray<TableAlignment>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  readonly fontSize?: number;
  readonly onLinkPress?: (url: string) => void;
  readonly onCitationPress?: (citation: string) => void;
}

const MIN_COL_WIDTH = 86;
const MAX_COL_WIDTH = 240;

function estimateColumnWidths(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyArray<number> {
  return headers.map((header, colIdx) => {
    let maxChars = flattenRichInlinePlainText(parseRichInlineMarkdown(header)).length;
    for (const row of rows) {
      const cell = row[colIdx] ?? "";
      const len = flattenRichInlinePlainText(parseRichInlineMarkdown(cell)).length;
      if (len > maxChars) maxChars = len;
    }
    const px = Math.round(maxChars * 8.2 + 26);
    return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, px));
  });
}

function toBoldMarkdown(cell: string): string {
  const trimmed = cell.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("**") && trimmed.endsWith("**")) return trimmed;
  return `**${trimmed}**`;
}

/**
 * Scrollable Darklit v2 GFM table view with header row, column alignment (`left`/`center`/`right`),
 * and native attributed inline cell formatting in Psionic Sans & Psionic Mono.
 */
export function MarkdownTable(props: MarkdownTableProps) {
  const cellFontSize = Math.max(12, (props.fontSize ?? 15) - 2);
  const cellLineHeight = cellFontSize + 6;

  const colWidths = useMemo(
    () => estimateColumnWidths(props.headers, props.rows),
    [props.headers, props.rows],
  );

  const totalWidth = useMemo(
    () => colWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, colWidths.length - 1),
    [colWidths],
  );

  const tableContent = (
    <View layout={{ width: totalWidth, flexDirection: "column" }}>
      {/* Header Row */}
      <View
        layout={{ flexDirection: "row", alignItems: "stretch" }}
        style={{ background: THEME.surface1 }}
      >
        {props.headers.map((header, colIdx) => {
          const align = props.alignments[colIdx] ?? "left";
          const width = colWidths[colIdx] ?? MIN_COL_WIDTH;
          return (
            <View key={`h_${colIdx}`} layout={{ flexDirection: "row", alignItems: "stretch" }}>
              <View
                layout={{
                  width,
                  paddingHorizontal: 11,
                  paddingVertical: 9,
                }}
              >
                <NativeMarkdownText
                  text={toBoldMarkdown(header)}
                  fontSize={cellFontSize}
                  lineHeight={cellLineHeight}
                  color={THEME.inkPrimary}
                  textAlign={align}
                  selectable={true}
                  onLinkPress={props.onLinkPress}
                  onCitationPress={props.onCitationPress}
                />
              </View>
              {colIdx < props.headers.length - 1 ? (
                <View layout={{ width: 1 }} style={{ background: THEME.separator }} />
              ) : null}
            </View>
          );
        })}
      </View>

      {/* Body Rows */}
      {props.rows.map((row, rowIdx) => (
        <View key={`r_${rowIdx}`} layout={{ flexDirection: "column" }}>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View
            layout={{ flexDirection: "row", alignItems: "stretch" }}
            style={{ background: rowIdx % 2 === 0 ? THEME.surface0 : THEME.bg }}
          >
            {props.headers.map((_, colIdx) => {
              const cell = row[colIdx] ?? "";
              const align = props.alignments[colIdx] ?? "left";
              const width = colWidths[colIdx] ?? MIN_COL_WIDTH;
              return (
                <View
                  key={`c_${rowIdx}_${colIdx}`}
                  layout={{ flexDirection: "row", alignItems: "stretch" }}
                >
                  <View
                    layout={{
                      width,
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                    }}
                  >
                    <NativeMarkdownText
                      text={cell}
                      fontSize={cellFontSize}
                      lineHeight={cellLineHeight}
                      color={THEME.inkSecondary}
                      textAlign={align}
                      selectable={true}
                      onLinkPress={props.onLinkPress}
                      onCitationPress={props.onCitationPress}
                    />
                  </View>
                  {colIdx < props.headers.length - 1 ? (
                    <View layout={{ width: 1 }} style={{ background: THEME.separator }} />
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ))}
    </View>
  );

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1, width: "100%" }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.border,
        cornerRadius: 12,
      }}
    >
      <ScrollView
        showsHorizontalScrollIndicator={true}
        showsVerticalScrollIndicator={false}
        isNestedScrollingEnabled={true}
        layout={{ flex: 0, flexDirection: "row", width: "100%", overflow: "scroll" }}
      >
        <ScrollViewContent layout={{ flexDirection: "column" }}>
          {tableContent}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
