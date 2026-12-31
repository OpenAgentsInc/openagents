import { parseUnifiedDiffLines } from "@openagentsinc/shared/app";
import type { DesktopBridgeApi, GitDiffSnapshot } from "@openagentsinc/app-contracts";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface ChangesDrawerProps {
  readonly open: boolean;
  readonly cwd: string;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onClose: () => void;
  readonly onGitMutated?: () => void;
  readonly onOpenFile?: (filePath: string) => void;
}

/**
 * Toggleable right-side Git Changes & Diff Review drawer,
 * hidden by default to preserve `DESIGN_GUIDE.md` calm OLED restraint.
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

  const activeDiffLines = useMemo(() => {
    if (!snapshot || !selectedPath) return [];
    const raw = snapshot.diffsByPath[selectedPath] ?? "";
    return parseUnifiedDiffLines(raw);
  }, [snapshot, selectedPath]);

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

  return (
    <aside className="oa-changes-drawer" aria-label="Changed files and git diff">
      <div className="oa-drawer-header">
        <div className="oa-drawer-title-row">
          <span className="oa-drawer-title">Changes</span>
          {snapshot?.branch && <span className="oa-drawer-sub mono">{snapshot.branch}</span>}
          {files.length > 0 && <span className="oa-drawer-count">{files.length}</span>}
        </div>
        <div className="oa-drawer-actions">
          <button
            type="button"
            className="oa-drawer-icon-btn"
            onClick={() => void refresh()}
            disabled={loading}
            title="Refresh diff"
          >
            {loading ? "…" : "↻"}
          </button>
          <button
            type="button"
            className="oa-drawer-icon-btn"
            onClick={onClose}
            title="Close Changes (⌘⇧D)"
          >
            ✕
          </button>
        </div>
      </div>

      {!snapshot?.isGitRepo ? (
        <div className="oa-drawer-empty">
          Not a git repository.
        </div>
      ) : files.length === 0 ? (
        <div className="oa-drawer-empty">
          Working tree clean.
        </div>
      ) : (
        <div className="oa-changes-body">
          <div className="oa-changes-file-list">
            {files.map((file) => {
              const active = file.path === selectedPath;
              return (
                <div
                  key={file.path}
                  className={`oa-changes-file-row ${active ? "active" : ""}`}
                >
                  <button
                    type="button"
                    className="oa-changes-file-select"
                    onClick={() => setSelectedPath(file.path)}
                    title={file.path}
                  >
                    <span className={`oa-changes-status oa-changes-status-${file.status === "?" ? "U" : file.status}`}>
                      {file.status === "?" ? "U" : file.status}
                    </span>
                    <span className="oa-changes-path mono">{file.path}</span>
                    {(file.additions > 0 || file.deletions > 0) && (
                      <span className="oa-changes-stats mono">
                        {file.additions > 0 && <span className="add">+{file.additions}</span>}
                        {file.deletions > 0 && <span className="del">-{file.deletions}</span>}
                      </span>
                    )}
                  </button>
                  <div className="oa-changes-row-btns">
                    <button
                      type="button"
                      className="oa-changes-mini-btn"
                      disabled={Boolean(busyAction)}
                      title={file.staged ? "Unstage file" : "Stage file"}
                      onClick={() => {
                        if (!desktopApi) return;
                        void runAction(file.staged ? "Unstage" : "Stage", () =>
                          desktopApi.stageGitFile(snapshot.cwd, file.path, file.staged),
                        );
                      }}
                    >
                      {file.staged ? "−" : "+"}
                    </button>
                    <button
                      type="button"
                      className="oa-changes-mini-btn danger"
                      disabled={Boolean(busyAction)}
                      title="Discard changes"
                      onClick={() => {
                        if (!desktopApi) return;
                        void runAction("Discard", () =>
                          desktopApi.discardGitFile(snapshot.cwd, file.path),
                        );
                      }}
                    >
                      ↩
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="oa-changes-diff-view">
            {selectedPath && (
              <div className="oa-changes-diff-head mono">
                <span>{selectedPath}</span>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {onOpenFile && snapshot && (
                    <button
                      type="button"
                      className="oa-msg-action-btn"
                      onClick={() => onOpenFile(`${snapshot.cwd}/${selectedPath}`)}
                    >
                      Open
                    </button>
                  )}
                  <button
                    type="button"
                    className="oa-msg-action-btn"
                    onClick={() => {
                      if (desktopApi && snapshot) {
                        void desktopApi.revealPathInFileManager(`${snapshot.cwd}/${selectedPath}`);
                      }
                    }}
                  >
                    Reveal
                  </button>
                </div>
              </div>
            )}
            <div className="oa-diff-lines mono">
              {activeDiffLines.length === 0 ? (
                <div className="oa-drawer-empty">No textual diff preview.</div>
              ) : (
                activeDiffLines.map((line, i) => (
                  <div key={i} className={`oa-diff-line oa-diff-line-${line.kind}`}>
                    <span className="oa-diff-gutter">
                      {line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "hunk" ? "@@" : " "}
                    </span>
                    <span className="oa-diff-text">{line.text}</span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="oa-changes-commit-bar">
            <input
              type="text"
              className="oa-changes-commit-input"
              placeholder={hasStaged ? "Commit staged changes…" : "Commit all changes…"}
              value={commitMsg}
              onChange={(e) => setCommitMsg(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && commitMsg.trim() && desktopApi && snapshot) {
                  void runAction("Commit", async () => {
                    const res = await desktopApi.commitGitChanges(snapshot.cwd, commitMsg, !hasStaged);
                    if (res.ok) setCommitMsg("");
                    return res;
                  });
                }
              }}
            />
            <div className="oa-changes-commit-actions">
              <button
                type="button"
                className="oa-cta-secondary"
                disabled={!commitMsg.trim() || Boolean(busyAction)}
                onClick={() => {
                  if (!desktopApi || !snapshot) return;
                  void runAction("Commit", async () => {
                    const res = await desktopApi.commitGitChanges(snapshot.cwd, commitMsg, !hasStaged);
                    if (res.ok) setCommitMsg("");
                    return res;
                  });
                }}
              >
                {busyAction === "Commit" ? "Committing…" : "Commit"}
              </button>
              <button
                type="button"
                className="oa-cta-secondary"
                disabled={Boolean(busyAction)}
                onClick={() => {
                  if (!desktopApi || !snapshot) return;
                  void runAction("Push", () => desktopApi.pushGitBranch(snapshot.cwd));
                }}
              >
                {busyAction === "Push" ? "Pushing…" : "Push"}
              </button>
            </div>
            {feedback && <div className="oa-changes-feedback">{feedback}</div>}
          </div>
        </div>
      )}
    </aside>
  );
}
