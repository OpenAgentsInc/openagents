import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  type TextInputRef,
} from "nitro-ui-renderer";
import type { PsiReviewDiffView } from "psi-reviewdiff";
import {
  activeDiffAtom,
  activeDiffScopeAtom,
  activeThreadSubTabAtom,
  addInlineReviewComment,
  composerDraftAtom,
  inlineReviewCommentsAtom,
  refreshDiff,
  reviewHideTestsAtom,
  type DiffScope,
} from "../../state/workbenchAtoms.ts";
import {
  NativeReviewDiffView,
  PSIONIC_DIFF_THEME_JSON,
  parseUnifiedDiffToNativeRows,
  type ReviewDiffRow,
} from "../../ui/nativeViews.tsx";

const SCOPES: ReadonlyArray<{ readonly id: DiffScope; readonly label: string }> = [
  { id: "all", label: "All" },
  { id: "uncommitted", label: "Uncommitted" },
  { id: "turn", label: "Turn" },
];

interface TargetLine {
  readonly rowId: string;
  readonly fileId: string;
  readonly label: string;
  readonly snippet: string;
}

function ScopePill({
  label,
  active,
  onPress,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => onPress();
    return [tap];
  }, [onPress]);

  return (
    <View
      layout={{
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        background: active ? "#0E2936" : "#0B0D10",
        borderColor: active ? "#22D3EE" : "#1E242D",
        cornerRadius: 8,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={active ? "#22D3EE" : "#94A3B8"}
        fontSize={12}
        fontWeight={active ? "semibold" : "regular"}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

function ActionPill({
  label,
  tone,
  disabled = false,
  flexGrow,
  onPress,
}: {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "neutral";
  readonly disabled?: boolean;
  readonly flexGrow?: number;
  readonly onPress: () => void;
}) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (!disabled) onPress();
    };
    return [tap];
  }, [disabled, onPress]);

  const palette =
    tone === "cyan"
      ? { bg: "#0E2936", border: "#22D3EE", fg: "#22D3EE" }
      : tone === "emerald"
        ? { bg: "#0A2821", border: "#34D399", fg: "#34D399" }
        : { bg: "#12161D", border: "#1E242D", fg: "#CBD5E1" };

  return (
    <View
      layout={{
        ...(flexGrow !== undefined ? { flexGrow } : {}),
        paddingHorizontal: 11,
        paddingVertical: 7,
        borderWidth: 1,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 8,
        opacity: disabled ? 0.5 : 1,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={palette.fg}
        fontSize={12}
        fontWeight="semibold"
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

function formatLineLabel(row: ReviewDiffRow | undefined, fileId: string): string {
  const cleanPath = fileId.startsWith("file:") ? fileId.slice(5) : fileId;
  const lineNo = row?.newLineNumber ?? row?.oldLineNumber;
  if (lineNo !== undefined) {
    return `${cleanPath}:${lineNo}`;
  }
  return cleanPath || "diff";
}

export function ReviewScreen() {
  const diff = useAtomValue(activeDiffAtom);
  const scope = useAtomValue(activeDiffScopeAtom);
  const [hideTests, setHideTests] = useAtom(reviewHideTestsAtom);
  const commentsByRowId = useAtomValue(inlineReviewCommentsAtom);
  const [composerDraft, setComposerDraft] = useAtom(composerDraftAtom);
  const setSubTab = useAtomSet(activeThreadSubTabAtom);

  const diffRef = useRef<PsiReviewDiffView | null>(null);
  const commentInputRef = useRef<TextInputRef | null>(null);

  const [collapsedFileIds, setCollapsedFileIds] = useState<ReadonlyArray<string>>([]);
  const [viewedFileIds, setViewedFileIds] = useState<ReadonlyArray<string>>([]);
  const [activeTarget, setActiveTarget] = useState<TargetLine | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);

  const parsed = useMemo(
    () =>
      parseUnifiedDiffToNativeRows(diff, {
        hideTests,
        commentsByRowId,
      }),
    [diff, hideTests, commentsByRowId],
  );

  const rowLookupRef = useRef<Map<string, ReviewDiffRow>>(new Map());
  useEffect(() => {
    const map = new Map<string, ReviewDiffRow>();
    for (const row of parsed.rows) {
      map.set(row.id, row);
    }
    rowLookupRef.current = map;
  }, [parsed.rows]);

  const resetKey = useMemo(
    () => `${scope}:${hideTests ? "notests" : "all"}:${diff.length}:${diff.slice(0, 48)}`,
    [scope, hideTests, diff],
  );

  const collapsedFileIdsJson = useMemo(
    () => JSON.stringify(collapsedFileIds),
    [collapsedFileIds],
  );
  const viewedFileIdsJson = useMemo(
    () => JSON.stringify(viewedFileIds),
    [viewedFileIds],
  );
  const selectedRowIdsJson = useMemo(
    () => JSON.stringify(activeTarget ? [activeTarget.rowId] : []),
    [activeTarget],
  );

  // Feed parsed rows into the native PsiReviewDiffView whenever diff, hideTests, or comments change.
  useEffect(() => {
    const view = diffRef.current;
    if (!view) return;
    const rowsToRender: ReadonlyArray<ReviewDiffRow> =
      parsed.rows.length > 0
        ? parsed.rows
        : [
            {
              kind: "notice",
              id: "empty-diff-notice",
              text: hideTests
                ? "No non-test diff hunks for this scope."
                : "Working tree has no diff hunks for this scope.",
              tone: "info",
            },
          ];
    view.setRowsJson(JSON.stringify(rowsToRender), resetKey);
  }, [parsed.rows, resetKey, hideTests]);

  // Wire native PsiReviewDiffView interaction callbacks.
  useEffect(() => {
    const view = diffRef.current;
    if (!view) return;

    view.setOnPressLine((rowId, fileId) => {
      const row = rowLookupRef.current.get(rowId);
      const label = formatLineLabel(row, fileId);
      const snippet = (row?.content ?? row?.text ?? "").trim();
      setActiveTarget({ rowId, fileId, label, snippet });
      setCommentDraft("");
      commentInputRef.current?.setText("");
    });

    view.setOnToggleFile((fileId) => {
      setCollapsedFileIds((prev) =>
        prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId],
      );
    });

    view.setOnToggleViewedFile((fileId) => {
      setViewedFileIds((prev) =>
        prev.includes(fileId) ? prev.filter((id) => id !== fileId) : [...prev, fileId],
      );
    });

    view.setOnPullToRefresh(() => {
      setIsRefreshing(true);
      void refreshDiff(scope).finally(() => {
        setIsRefreshing(false);
      });
    });

    return () => {
      view.setOnPressLine(undefined);
      view.setOnToggleFile(undefined);
      view.setOnToggleViewedFile(undefined);
      view.setOnPullToRefresh(undefined);
    };
  }, [scope]);

  const handleSelectScope = useCallback((nextScope: DiffScope) => {
    setIsRefreshing(true);
    void refreshDiff(nextScope).finally(() => {
      setIsRefreshing(false);
    });
  }, []);

  const handleToggleHideTests = useCallback(() => {
    setHideTests(!hideTests);
  }, [hideTests, setHideTests]);

  const handleCloseDrawer = useCallback(() => {
    setActiveTarget(null);
    setCommentDraft("");
    commentInputRef.current?.setText("");
  }, []);

  const handleAddComment = useCallback(() => {
    if (!activeTarget) return;
    const trimmed = commentDraft.trim();
    if (!trimmed) return;
    addInlineReviewComment({
      rowId: activeTarget.rowId,
      fileId: activeTarget.fileId,
      label: activeTarget.label,
      text: trimmed,
    });
    setCommentDraft("");
    commentInputRef.current?.setText("");
    setActiveTarget(null);
  }, [activeTarget, commentDraft]);

  const handleSendToThread = useCallback(() => {
    if (!activeTarget) return;
    const trimmed = commentDraft.trim();
    if (trimmed) {
      addInlineReviewComment({
        rowId: activeTarget.rowId,
        fileId: activeTarget.fileId,
        label: activeTarget.label,
        text: trimmed,
      });
    }
    const lineRef = activeTarget.snippet
      ? `Review \`${activeTarget.label}\` (\`${activeTarget.snippet.slice(0, 80)}\`)`
      : `Review \`${activeTarget.label}\``;
    const addition = trimmed ? `${lineRef}: ${trimmed}` : `${lineRef}: `;
    const nextDraft = composerDraft.trimEnd()
      ? `${composerDraft.trimEnd()}\n${addition}`
      : addition;
    setComposerDraft(nextDraft);
    setCommentDraft("");
    commentInputRef.current?.setText("");
    setActiveTarget(null);
    setSubTab("chat");
  }, [activeTarget, commentDraft, composerDraft, setComposerDraft, setSubTab]);

  return (
    <View
      layout={{
        flexGrow: 1,
        flexShrink: 1,
        flexDirection: "column",
        gap: 8,
      }}
      style={{ background: "#000000" }}
    >
      {/* Top Bar: Scope Pills, Hide Tests Toggle, Diff Summary Stats */}
      <View
        layout={{
          flexDirection: "column",
          gap: 8,
          padding: 10,
          borderWidth: 1,
        }}
        style={{
          background: "#0B0D10",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {SCOPES.map((item) => (
              <ScopePill
                key={item.id}
                label={item.label}
                active={scope === item.id}
                onPress={() => handleSelectScope(item.id)}
              />
            ))}
          </View>

          <ScopePill
            label={hideTests ? "Tests hidden" : "Hide tests"}
            active={hideTests}
            onPress={handleToggleHideTests}
          />
        </View>

        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text color="#CBD5E1" fontSize={12} fontWeight="semibold" numberOfLines={1} iosRenderer="core-text">
              {`${parsed.fileCount} ${parsed.fileCount === 1 ? "file" : "files"}`}
            </Text>
            <Text color="#34D399" fontSize={12} fontWeight="semibold" numberOfLines={1} iosRenderer="core-text">
              {`+${parsed.totalAdditions}`}
            </Text>
            <Text color="#F87171" fontSize={12} fontWeight="semibold" numberOfLines={1} iosRenderer="core-text">
              {`-${parsed.totalDeletions}`}
            </Text>
          </View>

          <Text color="#64748B" fontSize={11} numberOfLines={1} iosRenderer="core-text">
            {viewedFileIds.length > 0
              ? `${viewedFileIds.length}/${parsed.fileCount} viewed · Tap line to comment`
              : "Tap any diff line to comment"}
          </Text>
        </View>
      </View>

      {/* Native CoreGraphics / Canvas Review Diff Surface */}
      <View
        layout={{
          flexGrow: 1,
          flexShrink: 1,
          borderWidth: 1,
          overflow: "hidden",
        }}
        style={{
          background: "#000000",
          borderColor: "#1E242D",
          cornerRadius: 12,
        }}
      >
        <NativeReviewDiffView
          ref={diffRef}
          layout={{ flexGrow: 1 }}
          appearanceScheme="dark"
          themeJson={PSIONIC_DIFF_THEME_JSON}
          rowHeight={22}
          collapsedFileIdsJson={collapsedFileIdsJson}
          viewedFileIdsJson={viewedFileIdsJson}
          selectedRowIdsJson={selectedRowIdsJson}
          refreshing={isRefreshing}
        />
      </View>

      {/* Compact Inline Comment Drawer */}
      {activeTarget !== null ? (
        <View
          layout={{
            flexDirection: "column",
            gap: 8,
            padding: 12,
            borderWidth: 1,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#22D3EE",
            cornerRadius: 12,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text
              color="#22D3EE"
              fontSize={12}
              fontWeight="semibold"
              numberOfLines={1}
              ellipsizeMode="tail"
              iosRenderer="core-text"
              layout={{ flexShrink: 1 }}
            >
              {`Comment on ${activeTarget.label}`}
            </Text>
            <ActionPill label="Close" tone="neutral" onPress={handleCloseDrawer} />
          </View>

          {activeTarget.snippet ? (
            <Text
              color="#94A3B8"
              fontSize={11}
              numberOfLines={1}
              ellipsizeMode="tail"
              iosRenderer="core-text"
            >
              {activeTarget.snippet}
            </Text>
          ) : null}

          <TextInput
            ref={commentInputRef}
            defaultValue=""
            placeholder="Write an inline review comment..."
            verbatim={false}
            multiline={false}
            onTextChanged={(change) => {
              setCommentDraft(change.text);
            }}
            layout={{
              minHeight: 40,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderWidth: 1,
            }}
            style={{
              background: "#050709",
              borderColor: "#1E242D",
              cornerRadius: 8,
            }}
          />

          <View layout={{ flexDirection: "row", gap: 8 }}>
            <ActionPill
              label="Add Comment"
              tone="cyan"
              flexGrow={1}
              disabled={commentDraft.trim().length === 0}
              onPress={handleAddComment}
            />
            <ActionPill
              label="Send to Thread"
              tone="emerald"
              flexGrow={1}
              onPress={handleSendToThread}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}
