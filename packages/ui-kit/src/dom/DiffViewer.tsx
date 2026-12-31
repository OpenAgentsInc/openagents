import * as stylex from "@stylexjs/stylex";
import {
  noirBorder,
  noirColors,
  noirCursor,
  noirDiff,
  noirMotion,
  noirRadii,
  noirSpace,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import { useEffect, useMemo, useState } from "react";
import type { DiffViewMode, DiffViewerProps } from "../contracts/index.ts";
import {
  applyFindMatchesToSegments,
  buildSplitDiffRows,
  computeInlineHighlightPaddingBlockPx,
  evaluateFindMatchGuard,
  parseDiffDocument,
  type DiffInlineSegment,
  type DiffRenderedSegment,
  type ParsedDiffLineKind,
  type SplitDiffCell,
} from "../models/diffViewerLogic.ts";
import { getNoirColorblindDiffTheme } from "./noirThemes.ts";
import { useThemeScope } from "./ThemeScope.tsx";

export type { DiffViewMode, DiffViewerProps };

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    backgroundColor: noirDiff.contextBg,
    color: noirColors.ink,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    borderRadius: noirRadii.sm,
    overflow: "hidden",
    fontFamily: noirType.mono,
    fontFeatureSettings: '"calt" 0',
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    paddingBlock: "6px",
    paddingInline: "10px",
    backgroundColor: noirColors.card,
    borderBottomWidth: noirBorder.thinPixel,
    borderBottomStyle: "solid",
    borderBottomColor: noirBorder.borderFaintThin,
    fontFamily: noirType.sans,
    flexShrink: 0,
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
    minWidth: 0,
    flex: 1,
  },
  filePath: {
    fontFamily: noirType.mono,
    fontSize: noirType.sm,
    color: noirColors.ink,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  statGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    fontFamily: noirType.mono,
    fontSize: noirType.xs,
    fontWeight: 600,
  },
  statAdd: {
    color: noirDiff.addedGutterFg,
  },
  statDel: {
    color: noirDiff.removedGutterFg,
  },
  modeGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "2px",
    borderRadius: noirRadii.xs,
    backgroundColor: noirColors.shell,
    borderWidth: noirBorder.thinPixel,
    borderStyle: "solid",
    borderColor: noirBorder.borderFaintThin,
    flexShrink: 0,
  },
  modeBtn: {
    borderWidth: 0,
    borderRadius: "4px",
    paddingBlock: "3px",
    paddingInline: "8px",
    fontFamily: noirType.sans,
    fontSize: noirType.xs,
    fontWeight: 500,
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverSubtle,
      },
    },
    cursor: noirCursor.control,
    outlineWidth: {
      default: 0,
      ":focus-visible": "1px",
    },
    outlineStyle: {
      default: "none",
      ":focus-visible": "solid",
    },
    outlineColor: {
      default: "transparent",
      ":focus-visible": noirColors.focusRing,
    },
    outlineOffset: "-1px",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  modeBtnActive: {
    backgroundColor: noirColors.raised,
    color: noirColors.ink,
  },
  scroller: {
    overflow: "auto",
    flex: 1,
    minHeight: 0,
  },
  scrollerMaxHeight: (maxHeight: string) => ({
    maxHeight,
  }),
  table: {
    width: "100%",
    minWidth: "max-content",
    display: "flex",
    flexDirection: "column",
  },
  typographyPx: (fontSizePx: number, lineHeightPx: number) => ({
    fontSize: `${fontSizePx}px`,
    lineHeight: `${lineHeightPx}px`,
  }),
  unifiedRow: {
    display: "flex",
    alignItems: "stretch",
    minWidth: "100%",
  },
  splitRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    minWidth: "100%",
  },
  splitHalf: {
    display: "flex",
    alignItems: "stretch",
    minWidth: 0,
  },
  splitDivider: {
    borderRightWidth: noirBorder.thinPixel,
    borderRightStyle: "solid",
    borderRightColor: noirBorder.borderFaintThin,
  },
  hunkRow: {
    display: "flex",
    alignItems: "center",
    width: "100%",
    paddingBlock: "3px",
    paddingInline: "10px",
    backgroundColor: noirDiff.hunkBg,
    color: noirDiff.hunkFg,
    borderTopWidth: noirBorder.thinPixel,
    borderTopStyle: "solid",
    borderTopColor: noirBorder.borderFaintThin,
    borderBottomWidth: noirBorder.thinPixel,
    borderBottomStyle: "solid",
    borderBottomColor: noirBorder.borderFaintThin,
    whiteSpace: "pre",
    fontWeight: 500,
  },
  lineNumGutter: {
    width: "40px",
    flexShrink: 0,
    paddingInline: "6px",
    textAlign: "right",
    userSelect: "none",
    fontVariantNumeric: "tabular-nums",
    color: noirColors.inkSecondary,
    backgroundColor: noirDiff.contextBg,
    borderRightWidth: noirBorder.thinPixel,
    borderRightStyle: "solid",
    borderRightColor: noirBorder.borderFaintThin,
  },
  signGutter: {
    width: "22px",
    flexShrink: 0,
    textAlign: "center",
    userSelect: "none",
    fontWeight: 600,
    color: noirColors.inkSecondary,
    backgroundColor: noirDiff.contextBg,
  },
  gutterAdd: {
    backgroundColor: noirDiff.addedGutterBg,
    color: noirDiff.addedGutterFg,
  },
  gutterDel: {
    backgroundColor: noirDiff.removedGutterBg,
    color: noirDiff.removedGutterFg,
  },
  gutterMoved: {
    backgroundColor: noirDiff.movedBg,
    color: noirColors.magenta,
  },
  gutterBlank: {
    backgroundColor: noirDiff.blankBg,
    color: noirColors.inkMuted,
  },
  codeCell: {
    flex: 1,
    minWidth: 0,
    paddingInline: "10px",
    whiteSpace: "pre",
    color: noirColors.ink,
    backgroundColor: noirDiff.contextBg,
  },
  codeAdd: {
    backgroundColor: noirDiff.addedBg,
  },
  codeDel: {
    backgroundColor: noirDiff.removedBg,
  },
  codeMoved: {
    backgroundColor: noirDiff.movedBg,
  },
  codeBlank: {
    backgroundColor: noirDiff.blankBg,
  },
  deletedHatch: {
    backgroundImage: noirDiff.hatchPattern,
  },
  inlineAdd: {
    backgroundColor: noirDiff.addedInlineBg,
    borderRadius: "2px",
  },
  inlineDel: {
    backgroundColor: noirDiff.removedInlineBg,
    borderRadius: "2px",
  },
  inlinePaddingPx: (paddingPx: number) => ({
    paddingBlock: `${paddingPx}px`,
  }),
  inlinePaddingToken: {
    paddingBlock: noirDiff.inlinePaddingBlock,
  },
  findMatchPassive: {
    backgroundColor: noirDiff.findMatchBg,
    borderRadius: "2px",
  },
  findMatchActive: {
    backgroundColor: noirDiff.findMatchActiveBg,
    borderRadius: "2px",
    fontWeight: 600,
  },
  findMatchInkNormal: {
    color: noirColors.ink,
  },
  findMatchInkInverse: {
    color: noirColors.inkInverse,
  },
  findMatchInsetBorder: {
    outlineWidth: "1px",
    outlineStyle: "solid",
    outlineColor: noirDiff.findMatchBorder,
    outlineOffset: "-1px",
  },
  empty: {
    padding: noirSpace.xl,
    textAlign: "center",
    fontFamily: noirType.sans,
    fontSize: noirType.md,
    color: noirColors.inkSecondary,
  },
});

function resolveSignSymbol(kind: ParsedDiffLineKind | "blank"): string {
  switch (kind) {
    case "add":
      return "+";
    case "del":
      return "−";
    case "moved":
      return "↕";
    case "hunk":
      return "@@";
    case "context":
    case "blank":
      return " ";
  }
}

function resolveGutterStyle(kind: ParsedDiffLineKind | "blank") {
  switch (kind) {
    case "add":
      return sx.gutterAdd;
    case "del":
      return sx.gutterDel;
    case "moved":
      return sx.gutterMoved;
    case "blank":
      return sx.gutterBlank;
    default:
      return null;
  }
}

function resolveCodeBgStyle(kind: ParsedDiffLineKind | "blank") {
  switch (kind) {
    case "add":
      return sx.codeAdd;
    case "del":
      return sx.codeDel;
    case "moved":
      return sx.codeMoved;
    case "blank":
      return sx.codeBlank;
    default:
      return null;
  }
}

interface LineRenderContext {
  readonly inlinePaddingPx: number;
  readonly useDefaultInlinePadding: boolean;
  readonly passiveInkInverse: boolean;
  readonly activeInkInverse: boolean;
  readonly needsInsetBorder: boolean;
}

function renderSegments(
  segments: readonly DiffRenderedSegment[],
  kind: ParsedDiffLineKind | "blank",
  ctx: LineRenderContext,
) {
  const inlineKindStyle =
    kind === "add" ? sx.inlineAdd : kind === "del" ? sx.inlineDel : null;
  const paddingStyle = ctx.useDefaultInlinePadding
    ? sx.inlinePaddingToken
    : sx.inlinePaddingPx(ctx.inlinePaddingPx);

  return segments.map((seg, idx) => {
    if (seg.matchKind !== "none") {
      const isActive = seg.matchKind === "active";
      const inkStyle = isActive
        ? ctx.activeInkInverse
          ? sx.findMatchInkInverse
          : sx.findMatchInkNormal
        : ctx.passiveInkInverse
          ? sx.findMatchInkInverse
          : sx.findMatchInkNormal;
      return (
        <mark
          key={idx}
          data-find-match={seg.matchKind}
          data-match-index={seg.matchIndex}
          data-inset-border={ctx.needsInsetBorder ? "true" : undefined}
          {...stylex.props(
            isActive ? sx.findMatchActive : sx.findMatchPassive,
            inkStyle,
            paddingStyle,
            (ctx.needsInsetBorder || isActive) && sx.findMatchInsetBorder,
          )}
        >
          {seg.text}
        </mark>
      );
    }

    if (seg.changed && inlineKindStyle) {
      return (
        <span
          key={idx}
          data-inline-diff={kind}
          {...stylex.props(inlineKindStyle, paddingStyle)}
        >
          {seg.text}
        </span>
      );
    }

    return <span key={idx}>{seg.text}</span>;
  });
}

function buildLineSegments(
  text: string,
  inlineSegments: readonly DiffInlineSegment[] | undefined,
  findQuery: string,
  activeMatchIndex: number,
  counter: { count: number },
): readonly DiffRenderedSegment[] {
  const baseSegments: readonly DiffInlineSegment[] =
    inlineSegments && inlineSegments.length > 0
      ? inlineSegments
      : [{ text, changed: false }];
  return applyFindMatchesToSegments(baseSegments, findQuery, activeMatchIndex, counter);
}

/**
 * First-class Coder Noir StyleX diff viewer supporting unified & split layouts,
 * opaquely composited line/word-diff highlights, APCA-solved change gutters,
 * dual-guarded find matches (WCAG >= 4.5:1 + CIEDE2000 >= 10), Blue/Yellow
 * colorblind mode, and `-45deg` diagonal hatch overlays for deleted lines.
 */
export function DiffViewer({
  diff,
  filePath,
  viewMode,
  defaultViewMode = "unified",
  onViewModeChange,
  showViewModeToggle = false,
  showLineNumbers = true,
  inlineWordDiff = true,
  detectMovedLines = false,
  findQuery = "",
  activeMatchIndex = 0,
  onMatchCountChange,
  colorblind = false,
  differentiateWithoutColor = false,
  fontSizePx = 12,
  lineHeightPx = 20,
  emptyMessage = "No textual diff preview.",
  ariaLabel,
  maxHeight,
}: DiffViewerProps) {
  const { preset, theme } = useThemeScope();
  const [uncontrolledMode, setUncontrolledMode] = useState<DiffViewMode>(defaultViewMode);
  const resolvedMode: DiffViewMode = viewMode ?? uncontrolledMode;

  const setMode = (next: DiffViewMode) => {
    if (viewMode === undefined) {
      setUncontrolledMode(next);
    }
    onViewModeChange?.(next);
  };

  const doc = useMemo(
    () => parseDiffDocument(diff, { inlineWordDiff, detectMovedLines }),
    [diff, inlineWordDiff, detectMovedLines],
  );

  const splitRows = useMemo(
    () => (resolvedMode === "split" ? buildSplitDiffRows(doc.lines) : []),
    [doc.lines, resolvedMode],
  );

  const findMatchGuard = useMemo(
    () =>
      evaluateFindMatchGuard({
        editorBg: theme.diff.lch.contextBg,
        matchBg: theme.diff.lch.findMatchBg,
        matchInk: theme.diff.lch.findMatchInk,
        activeMatchBg: theme.diff.lch.findMatchActiveBg,
        activeMatchInk: theme.diff.lch.findMatchActiveInk,
      }),
    [theme],
  );

  const inlinePaddingPx = computeInlineHighlightPaddingBlockPx(lineHeightPx, fontSizePx);
  const useDefaultInlinePadding = fontSizePx === 12 && lineHeightPx === 20;

  // Pick ink polarity token matching the solver's WCAG-verified find-match ink
  const passiveWantsDark = theme.diff.lch.findMatchInk[0] < 50;
  const activeWantsDark = theme.diff.lch.findMatchActiveInk[0] < 50;
  const passiveInkInverse = theme.isDark ? passiveWantsDark : !passiveWantsDark;
  const activeInkInverse = theme.isDark ? activeWantsDark : !activeWantsDark;

  const renderCtx: LineRenderContext = {
    inlinePaddingPx,
    useDefaultInlinePadding,
    passiveInkInverse,
    activeInkInverse,
    needsInsetBorder: findMatchGuard.needsInsetBorder,
  };

  const { unifiedRendered, splitRendered, totalMatches } = useMemo(() => {
    const counter = { count: 0 };
    if (resolvedMode === "unified") {
      const lines = doc.lines.map((line) => ({
        line,
        segments:
          line.kind === "hunk"
            ? []
            : buildLineSegments(
                line.text,
                line.inlineSegments,
                findQuery,
                activeMatchIndex,
                counter,
              ),
      }));
      return {
        unifiedRendered: lines,
        splitRendered: [] as Array<{
          readonly kind: "hunk";
          readonly index: number;
          readonly text: string;
        } | {
          readonly kind: "pair";
          readonly index: number;
          readonly left: SplitDiffCell;
          readonly right: SplitDiffCell;
          readonly leftSegments: readonly DiffRenderedSegment[];
          readonly rightSegments: readonly DiffRenderedSegment[];
        }>,
        totalMatches: counter.count,
      };
    }

    const rows = splitRows.map((row) => {
      if (row.kind === "hunk") return row;
      return {
        ...row,
        leftSegments:
          row.left.kind === "blank"
            ? []
            : buildLineSegments(
                row.left.text,
                row.left.inlineSegments,
                findQuery,
                activeMatchIndex,
                counter,
              ),
        rightSegments:
          row.right.kind === "blank"
            ? []
            : buildLineSegments(
                row.right.text,
                row.right.inlineSegments,
                findQuery,
                activeMatchIndex,
                counter,
              ),
      };
    });
    return {
      unifiedRendered: [] as Array<{
        readonly line: (typeof doc.lines)[number];
        readonly segments: readonly DiffRenderedSegment[];
      }>,
      splitRendered: rows,
      totalMatches: counter.count,
    };
  }, [activeMatchIndex, doc.lines, findQuery, resolvedMode, splitRows]);

  useEffect(() => {
    onMatchCountChange?.(totalMatches);
  }, [onMatchCountChange, totalMatches]);

  const colorblindTheme = colorblind ? getNoirColorblindDiffTheme(preset) : null;
  const showHeader = Boolean(filePath) || showViewModeToggle;
  const resolvedAriaLabel =
    ariaLabel ?? (filePath ? `Diff for ${filePath}` : "Code diff");

  return (
    <div
      role="region"
      aria-label={resolvedAriaLabel}
      data-diff-view-mode={resolvedMode}
      data-colorblind={colorblind ? "true" : undefined}
      data-differentiate-without-color={differentiateWithoutColor ? "true" : undefined}
      data-find-guard-inset={findMatchGuard.needsInsetBorder ? "true" : "false"}
      {...stylex.props(colorblindTheme, sx.root)}
    >
      {showHeader ? (
        <div {...stylex.props(sx.header)}>
          <div {...stylex.props(sx.headerLeft)}>
            {filePath ? <span {...stylex.props(sx.filePath)}>{filePath}</span> : null}
            {(doc.additions > 0 || doc.deletions > 0) ? (
              <span {...stylex.props(sx.statGroup)}>
                {doc.additions > 0 ? (
                  <span {...stylex.props(sx.statAdd)}>+{doc.additions}</span>
                ) : null}
                {doc.deletions > 0 ? (
                  <span {...stylex.props(sx.statDel)}>−{doc.deletions}</span>
                ) : null}
              </span>
            ) : null}
          </div>
          {showViewModeToggle ? (
            <div {...stylex.props(sx.modeGroup)} role="group" aria-label="Diff view mode">
              <button
                type="button"
                aria-pressed={resolvedMode === "unified"}
                onClick={() => setMode("unified")}
                {...stylex.props(sx.modeBtn, resolvedMode === "unified" && sx.modeBtnActive)}
              >
                Unified
              </button>
              <button
                type="button"
                aria-pressed={resolvedMode === "split"}
                onClick={() => setMode("split")}
                {...stylex.props(sx.modeBtn, resolvedMode === "split" && sx.modeBtnActive)}
              >
                Split
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {doc.lines.length === 0 ? (
        <div {...stylex.props(sx.empty)}>{emptyMessage}</div>
      ) : (
        <div
          data-scroll-fade="horizontal"
          {...stylex.props(
            sx.scroller,
            maxHeight ? sx.scrollerMaxHeight(maxHeight) : null,
          )}
        >
          <div {...stylex.props(sx.table, sx.typographyPx(fontSizePx, lineHeightPx))}>
            {resolvedMode === "unified"
              ? unifiedRendered.map(({ line, segments }) => {
                  if (line.kind === "hunk") {
                    return (
                      <div
                        key={line.index}
                        data-diff-kind="hunk"
                        {...stylex.props(sx.hunkRow)}
                      >
                        {line.text}
                      </div>
                    );
                  }
                  const isDeleted = line.kind === "del";
                  const applyHatch = differentiateWithoutColor && isDeleted;
                  const gutterStyle = resolveGutterStyle(line.kind);
                  const codeBgStyle = resolveCodeBgStyle(line.kind);

                  return (
                    <div
                      key={line.index}
                      data-diff-kind={line.kind}
                      {...stylex.props(sx.unifiedRow)}
                    >
                      {showLineNumbers ? (
                        <>
                          <span
                            aria-hidden="true"
                            {...stylex.props(
                              sx.lineNumGutter,
                              gutterStyle,
                              applyHatch && sx.deletedHatch,
                            )}
                          >
                            {line.oldLine ?? ""}
                          </span>
                          <span
                            aria-hidden="true"
                            {...stylex.props(
                              sx.lineNumGutter,
                              gutterStyle,
                              applyHatch && sx.deletedHatch,
                            )}
                          >
                            {line.newLine ?? ""}
                          </span>
                        </>
                      ) : null}
                      <span
                        aria-hidden="true"
                        {...stylex.props(
                          sx.signGutter,
                          gutterStyle,
                          applyHatch && sx.deletedHatch,
                        )}
                      >
                        {resolveSignSymbol(line.kind)}
                      </span>
                      <span
                        {...stylex.props(
                          sx.codeCell,
                          codeBgStyle,
                          applyHatch && sx.deletedHatch,
                        )}
                      >
                        {renderSegments(segments, line.kind, renderCtx)}
                      </span>
                    </div>
                  );
                })
              : splitRendered.map((row) => {
                  if (row.kind === "hunk") {
                    return (
                      <div
                        key={row.index}
                        data-diff-kind="hunk"
                        {...stylex.props(sx.hunkRow)}
                      >
                        {row.text}
                      </div>
                    );
                  }

                  const leftHatch = differentiateWithoutColor && row.left.kind === "del";
                  const rightHatch = differentiateWithoutColor && row.right.kind === "del";

                  return (
                    <div key={row.index} {...stylex.props(sx.splitRow)}>
                      <div
                        data-diff-kind={row.left.kind}
                        {...stylex.props(sx.splitHalf, sx.splitDivider)}
                      >
                        {showLineNumbers ? (
                          <span
                            aria-hidden="true"
                            {...stylex.props(
                              sx.lineNumGutter,
                              resolveGutterStyle(row.left.kind),
                              leftHatch && sx.deletedHatch,
                            )}
                          >
                            {row.left.lineNumber ?? ""}
                          </span>
                        ) : null}
                        <span
                          aria-hidden="true"
                          {...stylex.props(
                            sx.signGutter,
                            resolveGutterStyle(row.left.kind),
                            leftHatch && sx.deletedHatch,
                          )}
                        >
                          {resolveSignSymbol(row.left.kind)}
                        </span>
                        <span
                          {...stylex.props(
                            sx.codeCell,
                            resolveCodeBgStyle(row.left.kind),
                            leftHatch && sx.deletedHatch,
                          )}
                        >
                          {row.left.kind === "blank"
                            ? " "
                            : renderSegments(row.leftSegments, row.left.kind, renderCtx)}
                        </span>
                      </div>

                      <div
                        data-diff-kind={row.right.kind}
                        {...stylex.props(sx.splitHalf)}
                      >
                        {showLineNumbers ? (
                          <span
                            aria-hidden="true"
                            {...stylex.props(
                              sx.lineNumGutter,
                              resolveGutterStyle(row.right.kind),
                              rightHatch && sx.deletedHatch,
                            )}
                          >
                            {row.right.lineNumber ?? ""}
                          </span>
                        ) : null}
                        <span
                          aria-hidden="true"
                          {...stylex.props(
                            sx.signGutter,
                            resolveGutterStyle(row.right.kind),
                            rightHatch && sx.deletedHatch,
                          )}
                        >
                          {resolveSignSymbol(row.right.kind)}
                        </span>
                        <span
                          {...stylex.props(
                            sx.codeCell,
                            resolveCodeBgStyle(row.right.kind),
                            rightHatch && sx.deletedHatch,
                          )}
                        >
                          {row.right.kind === "blank"
                            ? " "
                            : renderSegments(row.rightSegments, row.right.kind, renderCtx)}
                        </span>
                      </div>
                    </div>
                  );
                })}
          </div>
        </div>
      )}
    </div>
  );
}
