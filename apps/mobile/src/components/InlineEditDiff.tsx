import { useMemo } from "react";
import { OABridge } from "app-oabridge";
import { Text, View } from "nitro-ui-renderer";
import {
  buildInlineDiffPreview,
  DEFAULT_INLINE_DIFF_MAX_LINES,
  parseUnifiedDiffLines,
  type InlineDiffInput,
  type InlineDiffPreview,
} from "../host/syntaxHighlight.ts";
import { DiffStatBadge } from "../ui/Badge.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { FileIcon, Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export {
  buildInlineDiffPreview,
  DEFAULT_INLINE_DIFF_MAX_LINES,
  parseUnifiedDiffLines,
  type InlineDiffInput,
  type InlineDiffPreview,
};

export interface InlineEditDiffProps extends InlineDiffInput {
  /** Called when the user taps `View full diff ›`. */
  readonly onOpenFullDiff?: () => void;
}

/**
 * Compact capped inline unified diff (`+N -M` badge, green/red gutter lines, max 12 visible lines)
 * for `Edit` / `Write` / `apply_patch` tool steps inside `ToolWorkGroupCard`.
 */
export function InlineEditDiff(props: InlineEditDiffProps) {
  const preview = useMemo(
    () =>
      buildInlineDiffPreview({
        file: props.file,
        lines: props.lines,
        diffText: props.diffText,
        path: props.path,
        additions: props.additions,
        deletions: props.deletions,
        maxVisibleLines: props.maxVisibleLines,
      }),
    [
      props.file,
      props.lines,
      props.diffText,
      props.path,
      props.additions,
      props.deletions,
      props.maxVisibleLines,
    ],
  );

  if (preview.visibleLines.length === 0) {
    return null;
  }

  const shortPath = preview.path
    ? preview.path.split("/").slice(-2).join("/")
    : "Patch preview";

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.border,
        cornerRadius: 10,
      }}
    >
      {/* Compact Header with file glyph + +N -M stat badge */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 6,
        }}
        style={{ background: THEME.surface1 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          {preview.path ? (
            <FileIcon path={preview.path} size={13} />
          ) : (
            <Icon name="pencil" size={12} color={THEME.ok} />
          )}
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.medium}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {shortPath}
          </Text>
        </View>
        <DiffStatBadge additions={preview.additions} deletions={preview.deletions} />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      {/* Capped unified diff lines (max 12 by default) with green/red gutters */}
      <View layout={{ paddingVertical: 3 }}>
        {preview.visibleLines.map((line, idx) => {
          if (line.kind === "hunk") {
            return (
              <View
                key={`h-${idx}`}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  paddingRight: 10,
                  paddingVertical: 2,
                  gap: 8,
                }}
                style={{ background: THEME.diffHunkBg }}
              >
                <View
                  layout={{ width: 3, alignSelf: "stretch" }}
                  style={{ background: THEME.diffHunkInk }}
                />
                <Text
                  color={THEME.diffHunkInk}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={10}
                  lineHeight={15}
                  numberOfLines={1}
                  iosRenderer="core-text"
                  layout={{ flex: 1 }}
                >
                  {line.text}
                </Text>
              </View>
            );
          }

          const isAdd = line.kind === "add";
          const isDel = line.kind === "del";
          const rowBg = isAdd ? THEME.diffAddBg : isDel ? THEME.diffDelBg : "#00000000";
          const gutterColor = isAdd
            ? THEME.diffAddGutter
            : isDel
              ? THEME.diffDelGutter
              : "#00000000";
          const textColor = isAdd
            ? THEME.diffAddInk
            : isDel
              ? THEME.diffDelInk
              : THEME.inkSecondary;
          const sign = isAdd ? "+" : isDel ? "-" : " ";

          return (
            <View
              key={`l-${idx}`}
              layout={{
                flexDirection: "row",
                alignItems: "flex-start",
                paddingRight: 10,
                paddingVertical: 2,
                gap: 6,
              }}
              style={{ background: rowBg }}
            >
              <View
                layout={{ width: 3, alignSelf: "stretch" }}
                style={{ background: gutterColor }}
              />
              <Text
                color={isAdd ? THEME.diffAddGutter : isDel ? THEME.diffDelGutter : THEME.inkMuted}
                font={PSIONIC_FONTS.mono.bold}
                fontSize={11}
                lineHeight={16}
                numberOfLines={1}
                iosRenderer="core-text"
                layout={{ width: 9 }}
              >
                {sign}
              </Text>
              <Text
                color={textColor}
                font={PSIONIC_FONTS.mono.regular}
                fontSize={11}
                lineHeight={16}
                numberOfLines={1}
                iosRenderer="core-text"
                layout={{ flex: 1 }}
              >
                {line.text}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Footer: truncation note + View full diff › tap target */}
      {preview.truncated || props.onOpenFullDiff ? (
        <View>
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 10,
              paddingVertical: 7,
            }}
            style={{ background: THEME.surface1 }}
          >
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {preview.truncated
                ? `${preview.hiddenLineCount} more ${preview.hiddenLineCount === 1 ? "line" : "lines"}`
                : `${preview.totalLines} ${preview.totalLines === 1 ? "line" : "lines"}`}
            </Text>

            {props.onOpenFullDiff ? (
              <Pressable
                onPress={() => {
                  try {
                    OABridge.haptic("light");
                  } catch {
                    // ignore outside native
                  }
                  props.onOpenFullDiff?.();
                }}
                accessibilityTitle="View full diff"
                layout={{ flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 1 }}
              >
                <Text
                  color={THEME.accent}
                  font={PSIONIC_FONTS.sans.medium}
                  fontSize={12}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  View full diff ›
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
