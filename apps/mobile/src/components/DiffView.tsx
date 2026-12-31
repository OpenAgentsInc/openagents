import type { DiffFileModel, DiffLine } from "@openagentsinc/app-contracts";
import { useState } from "react";
import { ScrollView, ScrollViewContent, Text, TextInput, View } from "nitro-ui-renderer";
import { DiffStatBadge, PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { FileIcon, Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export type { DiffFileModel, DiffLine };

export function DiffSummaryStrip(props: {
  readonly files: ReadonlyArray<DiffFileModel>;
  readonly selectedPath: string;
  readonly onSelect: (path: string) => void;
}) {
  return (
    <ScrollView
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      layout={{ flex: 0, height: 42 }}
    >
      <ScrollViewContent layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        {props.files.map((file) => {
          const active = file.path === props.selectedPath;
          const shortName = file.path.split("/").pop() ?? file.path;
          return (
            <Pressable
              key={file.path}
              onPress={() => props.onSelect(file.path)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderWidth: 1,
              }}
              style={{
                background: active ? THEME.accentBg : THEME.surface1,
                borderColor: active ? THEME.accent : THEME.border,
                cornerRadius: 12,
              }}
            >
              <FileIcon path={file.path} size={15} />
              <Text
                color={active ? THEME.inkPrimary : THEME.inkSecondary}
                font={PSIONIC_FONTS.mono.medium}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {shortName}
              </Text>
              <DiffStatBadge additions={file.additions} deletions={file.deletions} />
            </Pressable>
          );
        })}
      </ScrollViewContent>
    </ScrollView>
  );
}

export function DiffFileCard(props: {
  readonly file: DiffFileModel;
  readonly defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? true);
  const [hideContext, setHideContext] = useState(false);
  const [activeCommentLine, setActiveCommentLine] = useState<number | null>(null);
  const [draftComment, setDraftComment] = useState("");
  const [comments, setComments] = useState<Record<number, string>>({});

  const visibleLines = hideContext
    ? props.file.lines.filter((l) => l.kind !== "context")
    : props.file.lines;

  const statusTone =
    props.file.status === "A" ? "ok" : props.file.status === "D" ? "danger" : "accent";

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 18,
      }}
    >
      {/* File Header */}
      <Pressable
        onPress={() => setExpanded((v) => !v)}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 14,
          paddingVertical: 12,
        }}
        style={{ background: THEME.surface2 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <FileIcon path={props.file.path} size={16} />
          <PillBadge label={props.file.status} tone={statusTone} mono={true} />
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.mono.medium}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {props.file.path}
          </Text>
        </View>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <DiffStatBadge additions={props.file.additions} deletions={props.file.deletions} />
          <Icon
            name={expanded ? "chevron.down" : "chevron.right"}
            size={12}
            color={THEME.inkMuted}
          />
        </View>
      </Pressable>

      {!expanded ? null : (
        <View>
          {/* Toolbar */}
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 8,
            }}
            style={{
              background: THEME.surface0,
            }}
          >
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={11}>
              Tap any diff line to add an inline review note
            </Text>
            <Pressable
              onPress={() => setHideContext((v) => !v)}
              layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
              style={{
                background: hideContext ? THEME.accentBg : THEME.surface1,
                borderColor: hideContext ? THEME.accent : THEME.border,
                cornerRadius: 8,
              }}
            >
              <Text
                color={hideContext ? THEME.accent : THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.medium}
                fontSize={11}
              >
                {hideContext ? "Show context" : "Changes only"}
              </Text>
            </Pressable>
          </View>

          {/* Diff Lines */}
          <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          <View layout={{ paddingVertical: 4 }}>
            {visibleLines.map((line, idx) => {
              const lineKey = line.newLine ?? line.oldLine ?? idx;
              if (line.kind === "hunk") {
                return (
                  <View
                    key={`h-${idx}`}
                    layout={{ paddingHorizontal: 12, paddingVertical: 5 }}
                    style={{ background: THEME.diffHunkBg }}
                  >
                    <Text
                      color={THEME.diffHunkInk}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={11}
                    >
                      {line.text}
                    </Text>
                  </View>
                );
              }

              const bg =
                line.kind === "add"
                  ? THEME.diffAddBg
                  : line.kind === "del"
                    ? THEME.diffDelBg
                    : "#00000000";
              const ink =
                line.kind === "add"
                  ? THEME.diffAddInk
                  : line.kind === "del"
                    ? THEME.diffDelInk
                    : THEME.inkSecondary;
              const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
              const prefixColor =
                line.kind === "add"
                  ? THEME.diffAddGutter
                  : line.kind === "del"
                    ? THEME.diffDelGutter
                    : THEME.inkMuted;
              const savedComment = comments[lineKey];
              const isEditing = activeCommentLine === lineKey;

              return (
                <View key={`l-${idx}`}>
                  <Pressable
                    onPress={() => {
                      if (isEditing) {
                        setActiveCommentLine(null);
                      } else {
                        setActiveCommentLine(lineKey);
                        setDraftComment(savedComment ?? "");
                      }
                    }}
                    layout={{
                      flexDirection: "row",
                      alignItems: "flex-start",
                      paddingHorizontal: 10,
                      paddingVertical: 3,
                      gap: 6,
                    }}
                    style={{ background: bg }}
                  >
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={11}
                      layout={{ width: 24 }}
                    >
                      {line.oldLine !== undefined ? String(line.oldLine) : ""}
                    </Text>
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={11}
                      layout={{ width: 24 }}
                    >
                      {line.newLine !== undefined ? String(line.newLine) : ""}
                    </Text>
                    <Text
                      color={prefixColor}
                      font={PSIONIC_FONTS.mono.bold}
                      fontSize={12}
                      layout={{ width: 10 }}
                    >
                      {prefix}
                    </Text>
                    <Text
                      color={ink}
                      font={PSIONIC_FONTS.mono.regular}
                      fontSize={12}
                      lineHeight={17}
                      layout={{ flex: 1 }}
                    >
                      {line.text}
                    </Text>
                  </Pressable>

                  {savedComment && !isEditing ? (
                    <View
                      layout={{
                        marginHorizontal: 12,
                        marginVertical: 4,
                        padding: 10,
                        gap: 4,
                        borderWidth: 1,
                      }}
                      style={{
                        background: THEME.accentBg,
                        borderColor: THEME.accentBorder,
                        cornerRadius: 12,
                      }}
                    >
                      <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
                        {`Review comment · L${lineKey}`}
                      </Text>
                      <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.regular} fontSize={13}>
                        {savedComment}
                      </Text>
                    </View>
                  ) : null}

                  {isEditing ? (
                    <View
                      layout={{
                        marginHorizontal: 12,
                        marginVertical: 6,
                        padding: 12,
                        gap: 10,
                        borderWidth: 1,
                      }}
                      style={{
                        background: THEME.surface0,
                        borderColor: THEME.accent,
                        cornerRadius: 14,
                      }}
                    >
                      <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
                        {`Comment on line ${lineKey}`}
                      </Text>
                      <TextInput
                        key={`comment-${lineKey}`}
                        multiline={true}
                        placeholder="Leave review note for agent..."
                        defaultValue={draftComment}
                        onTextChanged={(ev) => setDraftComment(ev.text)}
                        layout={{ minHeight: 38, padding: 8, borderWidth: 1 }}
                        style={{
                          background: THEME.surface1,
                          borderColor: THEME.border,
                          cornerRadius: 10,
                        }}
                      />
                      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                        <Button
                          label="Cancel"
                          variant="ghost"
                          size="sm"
                          onPress={() => setActiveCommentLine(null)}
                        />
                        <Button
                          label="Save note"
                          variant="primary"
                          size="sm"
                          onPress={() => {
                            const trimmed = draftComment.trim();
                            if (trimmed.length > 0) {
                              setComments((prev) => ({ ...prev, [lineKey]: trimmed }));
                            }
                            setActiveCommentLine(null);
                          }}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}
