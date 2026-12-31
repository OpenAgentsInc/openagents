import * as stylex from "@stylexjs/stylex";
import type { DesktopBridgeApi, GitDiffSnapshot } from "@openagentsinc/app-contracts";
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
import {
  Badge,
  Button,
  DiffViewer,
  EmptyState,
  IconButton,
  Input,
} from "@openagentsinc/ui-kit/dom";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface ChangesDrawerProps {
  readonly open: boolean;
  readonly cwd: string;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onClose: () => void;
  readonly onGitMutated?: () => void;
  readonly onOpenFile?: (filePath: string) => void;
}

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";
const REDUCED_MOTION_MEDIA = "@media (prefers-reduced-motion: reduce)";

const slideOverEnter = stylex.keyframes({
  from: {
    opacity: 0,
    transform: "translateX(12px)",
  },
  to: {
    opacity: 1,
    transform: "translateX(0)",
  },
});

const sx = stylex.create({
  root: {
    width: "100%",
    height: "100%",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor: noirColors.card,
    color: noirColors.ink,
    fontFamily: noirType.sans,
    animationName: {
      default: slideOverEnter,
      [REDUCED_MOTION_MEDIA]: "none",
    },
    animationDuration: {
      default: noirMotion.springOpen,
      [REDUCED_MOTION_MEDIA]: "0s",
    },
    animationTimingFunction: noirMotion.spring,
    transitionProperty: "transform, opacity",
    transitionDuration: {
      default: noirMotion.springClose,
      [REDUCED_MOTION_MEDIA]: "0s",
    },
    transitionTimingFunction: noirMotion.spring,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    paddingBlock: noirSpace.sm,
    paddingInline: noirSpace.md,
    borderBottomWidth: noirBorder.thinPixel,
    borderBottomStyle: "solid",
    borderBottomColor: noirBorder.borderFaintThin,
    flexShrink: 0,
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.sm,
    minWidth: 0,
    flex: 1,
  },
  title: {
    fontSize: noirType.md,
    fontWeight: 600,
    color: noirColors.ink,
    flexShrink: 0,
  },
  branch: {
    fontFamily: noirType.mono,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.xs,
    flexShrink: 0,
  },
  emptyWrap: {
    padding: noirSpace.xl,
  },
  body: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  fileList: {
    maxHeight: "36%",
    overflowY: "auto",
    borderBottomWidth: noirBorder.thinPixel,
    borderBottomStyle: "solid",
    borderBottomColor: noirBorder.borderFaintThin,
    padding: noirSpace.xs,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    flexShrink: 0,
  },
  fileRow: {
    display: "flex",
    alignItems: "center",
    gap: noirSpace.xs,
    borderRadius: noirRadii.xs,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hoverSubtle,
      },
    },
    transitionProperty: "background-color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  fileRowActive: {
    backgroundColor: noirColors.rowSelected,
  },
  fileSelect: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "6px",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: noirColors.ink,
    paddingBlock: "5px",
    paddingInline: "6px",
    fontSize: noirType.sm,
    textAlign: "left",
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
    borderRadius: noirRadii.xs,
  },
  statusGlyph: {
    width: "14px",
    textAlign: "center",
    fontSize: noirType.xs,
    fontWeight: 700,
    flexShrink: 0,
  },
  statusModified: {
    color: noirColors.warning,
  },
  statusAdded: {
    color: noirColors.success,
  },
  statusDeleted: {
    color: noirColors.danger,
  },
  statusRenamed: {
    color: noirColors.blue,
  },
  filePath: {
    flex: 1,
    minWidth: 0,
    fontFamily: noirType.mono,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  stats: {
    display: "inline-flex",
    alignItems: "center",
    gap: noirSpace.xs,
    fontFamily: noirType.mono,
    fontSize: noirType.xs,
    flexShrink: 0,
  },
  statAdd: {
    color: noirDiff.addedGutterFg,
  },
  statDel: {
    color: noirDiff.removedGutterFg,
  },
  rowBtns: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    paddingRight: noirSpace.xs,
    flexShrink: 0,
  },
  diffView: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  diffHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: noirSpace.sm,
    paddingBlock: "6px",
    paddingInline: "10px",
    fontFamily: noirType.mono,
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
    borderBottomWidth: noirBorder.thinPixel,
    borderBottomStyle: "solid",
    borderBottomColor: noirBorder.borderFaintThin,
    flexShrink: 0,
  },
  diffHeadPath: {
    minWidth: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  diffHeadActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
  },
  diffBody: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    padding: noirSpace.xs,
  },
  commitBar: {
    padding: "10px",
    borderTopWidth: noirBorder.thinPixel,
    borderTopStyle: "solid",
    borderTopColor: noirBorder.borderFaintThin,
    display: "flex",
    flexDirection: "column",
    gap: noirSpace.sm,
    flexShrink: 0,
  },
  commitActions: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
  },
  feedback: {
    fontSize: noirType.xs,
    color: noirColors.inkSecondary,
  },
});

function resolveStatusStyle(status: string) {
  switch (status) {
    case "M":
      return sx.statusModified;
    case "A":
    case "U":
    case "?":
      return sx.statusAdded;
    case "D":
      return sx.statusDeleted;
    case "R":
      return sx.statusRenamed;
    default:
      return null;
  }
}

/**
 * Toggleable right-side Git Changes & Diff Review drawer,
 * hidden by default to preserve calm OLED restraint.
 */
export function ChangesDrawer({
  open,
  cwd,
  desktopApi,
  onClose,
  onGitMutated,
  onOpenFile,
}: ChangesDrawerProps) {
  const [snapshot, setSnapshot] = useState<GitDiffSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [commitMsg, setCommitMsg] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!desktopApi || !cwd) return;
    setLoading(true);
    try {
      const next = await desktopApi.getGitDiffSnapshot(cwd);
      setSnapshot(next);
      setSelectedPath((prev) => {
        if (prev && next.files.some((f) => f.path === prev)) return prev;
        return next.files[0]?.path ?? "";
      });
    } finally {
      setLoading(false);
    }
  }, [desktopApi, cwd]);

  useEffect(() => {
    if (open) {
      void refresh();
    }
  }, [open, refresh]);

  const activeRawDiff = useMemo(() => {
    if (!snapshot || !selectedPath) return "";
    return snapshot.diffsByPath[selectedPath] ?? "";
  }, [snapshot, selectedPath]);

  const differentiateWithoutColor =
    typeof document !== "undefined" &&
    document.documentElement.dataset["differentiateWithoutColor"] === "true";

  if (!open) return null;

  const files = snapshot?.files ?? [];
  const hasStaged = files.some((f) => f.staged);

  const runAction = async (label: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusyAction(label);
    setFeedback(null);
    try {
      const res = await fn();
      if (!res.ok) {
        setFeedback(res.error ?? `${label} failed`);
      } else {
        setFeedback(`${label} succeeded`);
        onGitMutated?.();
        await refresh();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const submitCommit = () => {
    if (!commitMsg.trim() || !desktopApi || !snapshot) return;
    void runAction("Commit", async () => {
      const res = await desktopApi.commitGitChanges(snapshot.cwd, commitMsg, !hasStaged);
      if (res.ok) setCommitMsg("");
      return res;
    });
  };

  return (
    <aside
      data-slide-over="true"
      data-print-hide="true"
      {...stylex.props(sx.root)}
      aria-label="Changed files and git diff"
    >
      <div {...stylex.props(sx.header)}>
        <div {...stylex.props(sx.titleRow)}>
          <span {...stylex.props(sx.title)}>Changes</span>
          {snapshot?.branch ? (
            <span {...stylex.props(sx.branch)}>{snapshot.branch}</span>
          ) : null}
          {files.length > 0 ? (
            <Badge label={String(files.length)} size="small" tone="neutral" />
          ) : null}
        </div>
        <div {...stylex.props(sx.actions)}>
          <IconButton
            size="small"
            kind="borderless"
            ariaLabel="Refresh diff"
            title="Refresh diff"
            disabled={loading}
            onPress={() => void refresh()}
          >
            {loading ? "…" : "↻"}
          </IconButton>
          <IconButton
            size="small"
            kind="borderless"
            ariaLabel="Close Changes"
            title="Close Changes (⌘⇧D)"
            onPress={onClose}
          >
            ✕
          </IconButton>
        </div>
      </div>

      {!snapshot?.isGitRepo ? (
        <div {...stylex.props(sx.emptyWrap)}>
          <EmptyState title="Not a git repository." />
        </div>
      ) : files.length === 0 ? (
        <div {...stylex.props(sx.emptyWrap)}>
          <EmptyState title="Working tree clean." />
        </div>
      ) : (
        <div {...stylex.props(sx.body)}>
          <div {...stylex.props(sx.fileList)}>
            {files.map((file) => {
              const active = file.path === selectedPath;
              const displayStatus = file.status === "?" ? "U" : file.status;
              return (
                <div
                  key={file.path}
                  {...stylex.props(sx.fileRow, active && sx.fileRowActive)}
                >
                  <button
                    type="button"
                    {...stylex.props(sx.fileSelect)}
                    onClick={() => setSelectedPath(file.path)}
                    title={file.path}
                  >
                    <span
                      {...stylex.props(
                        sx.statusGlyph,
                        resolveStatusStyle(displayStatus),
                      )}
                    >
                      {displayStatus}
                    </span>
                    <span {...stylex.props(sx.filePath)}>{file.path}</span>
                    {file.additions > 0 || file.deletions > 0 ? (
                      <span {...stylex.props(sx.stats)}>
                        {file.additions > 0 ? (
                          <span {...stylex.props(sx.statAdd)}>+{file.additions}</span>
                        ) : null}
                        {file.deletions > 0 ? (
                          <span {...stylex.props(sx.statDel)}>-{file.deletions}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </button>
                  <div {...stylex.props(sx.rowBtns)}>
                    <IconButton
                      size="small"
                      kind="borderless"
                      disabled={Boolean(busyAction)}
                      ariaLabel={file.staged ? `Unstage ${file.path}` : `Stage ${file.path}`}
                      title={file.staged ? "Unstage file" : "Stage file"}
                      onPress={() => {
                        if (!desktopApi) return;
                        void runAction(file.staged ? "Unstage" : "Stage", () =>
                          desktopApi.stageGitFile(snapshot.cwd, file.path, file.staged),
                        );
                      }}
                    >
                      {file.staged ? "−" : "+"}
                    </IconButton>
                    <IconButton
                      size="small"
                      kind="danger-borderless"
                      disabled={Boolean(busyAction)}
                      ariaLabel={`Discard changes in ${file.path}`}
                      title="Discard changes"
                      onPress={() => {
                        if (!desktopApi) return;
                        void runAction("Discard", () =>
                          desktopApi.discardGitFile(snapshot.cwd, file.path),
                        );
                      }}
                    >
                      ↩
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>

          <div {...stylex.props(sx.diffView)}>
            {selectedPath ? (
              <div {...stylex.props(sx.diffHead)}>
                <span {...stylex.props(sx.diffHeadPath)} title={selectedPath}>
                  {selectedPath}
                </span>
                <div {...stylex.props(sx.diffHeadActions)}>
                  {onOpenFile && snapshot ? (
                    <Button
                      size="small"
                      kind="borderless"
                      label="Open"
                      onPress={() => onOpenFile(`${snapshot.cwd}/${selectedPath}`)}
                    />
                  ) : null}
                  <Button
                    size="small"
                    kind="borderless"
                    label="Reveal"
                    onPress={() => {
                      if (desktopApi && snapshot) {
                        void desktopApi.revealPathInFileManager(`${snapshot.cwd}/${selectedPath}`);
                      }
                    }}
                  />
                </div>
              </div>
            ) : null}

            <div {...stylex.props(sx.diffBody)}>
              <DiffViewer
                diff={activeRawDiff}
                ariaLabel={selectedPath ? `Diff for ${selectedPath}` : "Selected file diff"}
                showViewModeToggle={false}
                showLineNumbers={false}
                inlineWordDiff
                differentiateWithoutColor={differentiateWithoutColor}
                emptyMessage="No textual diff preview."
              />
            </div>
          </div>

          <div {...stylex.props(sx.commitBar)}>
            <Input
              size="medium"
              ariaLabel="Commit message"
              placeholder={hasStaged ? "Commit staged changes…" : "Commit all changes…"}
              value={commitMsg}
              onChangeValue={setCommitMsg}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  submitCommit();
                }
              }}
            />
            <div {...stylex.props(sx.commitActions)}>
              <Button
                size="small"
                kind="secondary"
                disabled={!commitMsg.trim() || Boolean(busyAction)}
                label={busyAction === "Commit" ? "Committing…" : "Commit"}
                onPress={submitCommit}
              />
              <Button
                size="small"
                kind="secondary"
                disabled={Boolean(busyAction)}
                label={busyAction === "Push" ? "Pushing…" : "Push"}
                onPress={() => {
                  if (!desktopApi || !snapshot) return;
                  void runAction("Push", () => desktopApi.pushGitBranch(snapshot.cwd));
                }}
              />
            </div>
            {feedback ? <div {...stylex.props(sx.feedback)}>{feedback}</div> : null}
          </div>
        </div>
      )}
    </aside>
  );
}
