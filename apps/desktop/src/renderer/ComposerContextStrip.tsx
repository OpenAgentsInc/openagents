import type { ProjectEntry } from "@openagentsinc/client-runtime";
import type {
  WorkspaceEnvMode,
  WorkspaceGitInfo,
} from "@openagentsinc/app-contracts";
import { useEffect, useMemo, useRef, useState } from "react";

export type { ProjectEntry };

function FolderIcon({ worktree }: { readonly worktree?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      style={{ flexShrink: 0, opacity: 0.8 }}
    >
      <path
        d="M2 4.25C2 3.56 2.56 3 3.25 3H6.1c.36 0 .7.16.93.44l.62.76c.23.28.57.44.93.44h4.17c.69 0 1.25.56 1.25 1.25v5.86c0 .69-.56 1.25-1.25 1.25h-9.5C2.56 13 2 12.44 2 11.75V4.25Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {worktree && (
        <circle cx="11.5" cy="9.5" r="1.5" fill="currentColor" />
      )}
    </svg>
  );
}

function GitBranchIcon() {
  return (
    <svg
      aria-hidden="true"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      style={{ flexShrink: 0, opacity: 0.8 }}
    >
      <circle cx="4.5" cy="3.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="4.5" cy="12.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="11.5" cy="5.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M4.5 5v6M11.5 7c0 2-1.5 3-4 3H4.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg
      aria-hidden="true"
      width="11"
      height="11"
      viewBox="0 0 16 16"
      fill="none"
      style={{ opacity: 0.6, flexShrink: 0 }}
    >
      <path
        d="M4.5 6.5L8 10L11.5 6.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function shortenPath(fullPath: string): string {
  if (!fullPath) return "~";
  const match = fullPath.match(/^\/(?:Users|home)\/[^/]+(.*)$/);
  if (match) {
    return match[1] ? `~${match[1]}` : "~";
  }
  return fullPath;
}

/**
 * Header breadcrumb project selector (left of `/ Thread Title`).
 * Lets the user switch working directory on a new chat or click to copy the path once locked.
 */
export function HeaderProjectPicker({
  projects,
  projectName,
  activeCwd,
  worktreePath,
  isWorktree,
  envLocked,
  onSelectProjectCwd,
  onBrowseFolder,
  onCopyPath,
}: {
  readonly projects: readonly ProjectEntry[];
  readonly projectName: string;
  readonly activeCwd: string;
  readonly worktreePath: string | null;
  readonly isWorktree?: boolean;
  readonly envLocked: boolean;
  readonly onSelectProjectCwd: (cwd: string) => void;
  readonly onBrowseFolder: () => void;
  readonly onCopyPath: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const effectivePath = worktreePath || activeCwd;

  if (envLocked) {
    return (
      <button
        type="button"
        className="oa-header-ctx-btn"
        title={`${effectivePath} (click to copy path)`}
        onClick={() => {
          onCopyPath(effectivePath);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        }}
      >
        {(worktreePath || isWorktree) && <FolderIcon worktree />}
        <span className="oa-header-project">
          {copied ? "Copied path" : projectName}
        </span>
      </button>
    );
  }

  return (
    <div ref={anchorRef} className="oa-context-anchor">
      <button
        type="button"
        className={`oa-header-ctx-btn ${open ? "open" : ""}`}
        title={effectivePath}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="oa-header-project">{projectName}</span>
        <ChevronIcon />
      </button>

      {open && (
        <div className="oa-context-popover oa-context-popover-down oa-context-popover-left">
          <div className="oa-context-popover-title">Working directory</div>
          <div className="oa-context-popover-list">
            {projects.map((p) => {
              const selected = p.cwd === activeCwd;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`oa-model-row ${selected ? "selected" : ""}`}
                  onClick={() => {
                    onSelectProjectCwd(p.cwd);
                    setOpen(false);
                  }}
                >
                  <span
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      minWidth: 0,
                      lineHeight: 1.2,
                    }}
                  >
                    <span className="oa-model-row-label">{p.name}</span>
                    <span className="mono oa-context-subpath">{shortenPath(p.cwd)}</span>
                  </span>
                  {selected && <span className="oa-model-check">✓</span>}
                </button>
              );
            })}
          </div>
          <div className="oa-context-popover-footer">
            <button
              type="button"
              className="oa-model-row"
              onClick={() => {
                setOpen(false);
                onBrowseFolder();
              }}
            >
              <span>+ Open folder…</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Header right-side workspace controls (Local / New worktree mode + Git branch switcher).
 */
export function HeaderWorkspaceControls({
  worktreePath,
  envMode,
  envLocked,
  gitInfo,
  selectedBaseBranch,
  branchBusy,
  onChangeEnvMode,
  onSelectBranch,
}: {
  readonly worktreePath: string | null;
  readonly envMode: WorkspaceEnvMode;
  readonly envLocked: boolean;
  readonly gitInfo: WorkspaceGitInfo | null;
  readonly selectedBaseBranch: string | null;
  readonly branchBusy?: boolean;
  readonly onChangeEnvMode: (mode: WorkspaceEnvMode) => void;
  readonly onSelectBranch: (branch: string) => void;
}) {
  const [openMenu, setOpenMenu] = useState<"mode" | "branch" | null>(null);
  const [branchSearch, setBranchSearch] = useState("");
  const stripRef = useRef<HTMLDivElement | null>(null);
  const branchSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    if (openMenu === "branch") {
      setBranchSearch("");
      setTimeout(() => branchSearchRef.current?.focus(), 10);
    }
    const onMouseDown = (e: MouseEvent) => {
      if (stripRef.current && !stripRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const isGitRepo = gitInfo?.isGitRepo ?? false;
  const displayedBranch =
    envMode === "worktree" && !worktreePath
      ? (selectedBaseBranch || gitInfo?.branch || "main")
      : (gitInfo?.branch || null);

  const filteredBranches = useMemo(() => {
    const all = gitInfo?.branches ?? [];
    const q = branchSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter((b) => b.toLowerCase().includes(q));
  }, [gitInfo?.branches, branchSearch]);

  const envLabel =
    envMode === "cloud" ? "Cloud" : envMode === "worktree" ? "Worktree" : "Local";

  if (!isGitRepo && envLocked) return null;

  return (
    <div ref={stripRef} className="oa-header-ws-controls">
      {/* Local / Worktree / Cloud Mode Selector */}
      {envLocked ? (
        (worktreePath || gitInfo?.isWorktree) ? (
          <span className="oa-header-ws-badge">Worktree</span>
        ) : null
      ) : (
        <div className="oa-context-anchor">
          <button
            type="button"
            className={`oa-header-tool-btn ${openMenu === "mode" ? "active" : ""}`}
            onClick={() => setOpenMenu((m) => (m === "mode" ? null : "mode"))}
          >
            <span>{envLabel}</span>
            <ChevronIcon />
          </button>
          {openMenu === "mode" && (
            <div className="oa-context-popover oa-context-popover-down oa-context-popover-right oa-context-popover-narrow">
              <div className="oa-context-popover-title">Run in</div>
              <div className="oa-context-popover-list">
                <button
                  type="button"
                  className={`oa-model-row ${envMode === "local" ? "selected" : ""}`}
                  onClick={() => {
                    onChangeEnvMode("local");
                    setOpenMenu(null);
                  }}
                >
                  <span>Local</span>
                  {envMode === "local" && <span className="oa-model-check">✓</span>}
                </button>
                <button
                  type="button"
                  className={`oa-model-row ${envMode === "cloud" ? "selected" : ""}`}
                  onClick={() => {
                    onChangeEnvMode("cloud");
                    setOpenMenu(null);
                  }}
                >
                  <span>Cloud</span>
                  {envMode === "cloud" && <span className="oa-model-check">✓</span>}
                </button>
                {isGitRepo && (
                  <button
                    type="button"
                    className={`oa-model-row ${envMode === "worktree" ? "selected" : ""}`}
                    onClick={() => {
                      onChangeEnvMode("worktree");
                      setOpenMenu(null);
                    }}
                  >
                    <span>New worktree</span>
                    {envMode === "worktree" && <span className="oa-model-check">✓</span>}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Live Git Branch Switcher */}
      {isGitRepo && displayedBranch && envMode !== "cloud" && (
        <div className="oa-context-anchor">
          <button
            type="button"
            disabled={branchBusy}
            className={`oa-header-tool-btn ${openMenu === "branch" ? "active" : ""}`}
            title={
              envMode === "worktree" && !worktreePath
                ? `Base branch for new worktree: ${displayedBranch}`
                : `Git branch: ${displayedBranch}${gitInfo?.dirtyCount ? ` (${gitInfo.dirtyCount} modified)` : ""}`
            }
            onClick={() => setOpenMenu((m) => (m === "branch" ? null : "branch"))}
          >
            <GitBranchIcon />
            <span className="oa-context-label mono" style={{ maxWidth: 130 }}>{displayedBranch}</span>
            {gitInfo && gitInfo.dirtyCount > 0 && envMode === "local" && (
              <span className="oa-dirty-pill" title={`${gitInfo.dirtyCount} uncommitted changes`}>
                *{gitInfo.dirtyCount}
              </span>
            )}
            <ChevronIcon />
          </button>

          {openMenu === "branch" && (
            <div className="oa-context-popover oa-context-popover-down oa-context-popover-right">
              <div className="oa-model-popover-head">
                <input
                  ref={branchSearchRef}
                  type="search"
                  value={branchSearch}
                  onChange={(e) => setBranchSearch(e.target.value)}
                  placeholder={
                    envMode === "worktree" && !worktreePath
                      ? "Base branch…"
                      : "Switch branch…"
                  }
                  className="oa-model-search"
                />
              </div>
              <div className="oa-context-popover-list">
                {filteredBranches.map((branch) => {
                  const selected = branch === displayedBranch;
                  return (
                    <button
                      key={branch}
                      type="button"
                      className={`oa-model-row ${selected ? "selected" : ""}`}
                      onClick={() => {
                        onSelectBranch(branch);
                        setOpenMenu(null);
                      }}
                    >
                      <span className="oa-model-row-label mono">{branch}</span>
                      {selected && <span className="oa-model-check">✓</span>}
                    </button>
                  );
                })}
                {filteredBranches.length === 0 && (
                  <div className="oa-model-empty">No matching branches</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <span className="oa-context-sep" aria-hidden="true" />
    </div>
  );
}
