import { registerView, type SharedViewProps, viewPropsSetters } from "nitro-ui-renderer";
import { PsiMarkdownView } from "psi-markdown";
import { PsiReviewDiffView } from "psi-reviewdiff";
import { PsiTerminalView } from "psi-terminal";
import { ActivityIndicatorView, KeyboardInsetView, SymbolIconView } from "psi-uikit";

export interface NativeMarkdownProps extends SharedViewProps {
  markdown?: string;
  styleJson?: string;
  linksJson?: string;
  linkMenusJson?: string;
  hugsContent?: boolean;
  preserveSoftBreaks?: boolean;
  literalMath?: boolean;
  mathJson?: string;
  mathScrollKey?: string;
  blockSlotsJson?: string;
  streaming?: boolean;
}

export interface NativeReviewDiffProps extends SharedViewProps {
  contentInsetTop?: number;
  contentInsetBottom?: number;
  tokensResetKey?: string;
  collapsedFileIdsJson?: string;
  viewedFileIdsJson?: string;
  selectedRowIdsJson?: string;
  collapsedCommentIdsJson?: string;
  appearanceScheme?: string;
  themeJson?: string;
  styleJson?: string;
  rowHeight?: number;
  contentWidth?: number;
  initialFileId?: string;
  initialRowIndex?: number;
  refreshing?: boolean;
}

export interface NativeTerminalProps extends SharedViewProps {
  terminalKey?: string;
  fontSize?: number;
  fontFamily?: string;
  focusRequest?: number;
  readOnly?: boolean;
  autoFocus?: boolean;
  appearanceScheme?: string;
  themeConfig?: string;
  terminalBackground?: string;
  sharedCols?: number;
  sharedRows?: number;
  captureRequest?: number;
  accessoryJson?: string;
}

export interface KeyboardInsetProps extends SharedViewProps {
  extraBottomInset?: number;
}

export interface NativeActivityIndicatorProps extends SharedViewProps {
  animating?: boolean;
  color?: string;
  size?: string;
}

export interface NativeSymbolIconProps extends SharedViewProps {
  name?: string;
  tintColor?: string;
  pointSize?: number;
  weight?: string;
}

declare module "nitro-ui-renderer" {
  interface ViewDefinitionMap {
    PsiMarkdownView: { view: PsiMarkdownView; props: NativeMarkdownProps };
    PsiReviewDiffView: { view: PsiReviewDiffView; props: NativeReviewDiffProps };
    PsiTerminalView: { view: PsiTerminalView; props: NativeTerminalProps };
    KeyboardInsetView: { view: KeyboardInsetView; props: KeyboardInsetProps };
    ActivityIndicatorView: { view: ActivityIndicatorView; props: NativeActivityIndicatorProps };
    SymbolIconView: { view: SymbolIconView; props: NativeSymbolIconProps };
  }
}

export const NativeMarkdownView = registerView("PsiMarkdownView", () => new PsiMarkdownView(), {
  ...viewPropsSetters,
  styleJson: (view, value) => {
    view.styleJson = value ?? "";
  },
  linksJson: (view, value) => {
    view.linksJson = value ?? "";
  },
  linkMenusJson: (view, value) => {
    view.linkMenusJson = value ?? "";
  },
  hugsContent: (view, value) => {
    view.hugsContent = value ?? false;
  },
  mathScrollKey: (view, value) => {
    view.mathScrollKey = value ?? "";
  },
  mathJson: (view, value) => {
    view.mathJson = value ?? "";
  },
  literalMath: (view, value) => {
    view.literalMath = value ?? false;
  },
  preserveSoftBreaks: (view, value) => {
    view.preserveSoftBreaks = value ?? false;
  },
  blockSlotsJson: (view, value) => {
    view.blockSlotsJson = value ?? "";
  },
  streaming: (view, value) => {
    view.streaming = value ?? false;
  },
  markdown: (view, value) => {
    view.markdown = value ?? "";
  },
});

export const NativeReviewDiffView = registerView(
  "PsiReviewDiffView",
  () => new PsiReviewDiffView(),
  {
    ...viewPropsSetters,
    contentInsetTop: (view, value) => {
      view.contentInsetTop = value ?? 0;
    },
    contentInsetBottom: (view, value) => {
      view.contentInsetBottom = value ?? 0;
    },
    tokensResetKey: (view, value) => {
      view.tokensResetKey = value ?? "";
    },
    collapsedFileIdsJson: (view, value) => {
      view.collapsedFileIdsJson = value ?? "[]";
    },
    viewedFileIdsJson: (view, value) => {
      view.viewedFileIdsJson = value ?? "[]";
    },
    selectedRowIdsJson: (view, value) => {
      view.selectedRowIdsJson = value ?? "[]";
    },
    collapsedCommentIdsJson: (view, value) => {
      view.collapsedCommentIdsJson = value ?? "[]";
    },
    appearanceScheme: (view, value) => {
      view.appearanceScheme = value ?? "dark";
    },
    themeJson: (view, value) => {
      view.themeJson = value ?? "";
    },
    styleJson: (view, value) => {
      view.styleJson = value ?? "";
    },
    rowHeight: (view, value) => {
      view.rowHeight = value ?? 22;
    },
    contentWidth: (view, value) => {
      view.contentWidth = value ?? 0;
    },
    initialFileId: (view, value) => {
      view.initialFileId = value ?? "";
    },
    initialRowIndex: (view, value) => {
      view.initialRowIndex = value ?? -1;
    },
    refreshing: (view, value) => {
      view.refreshing = value ?? false;
    },
  },
);

export const NativeTerminalView = registerView("PsiTerminalView", () => new PsiTerminalView(), {
  ...viewPropsSetters,
  terminalKey: (view, value) => {
    view.terminalKey = value ?? "psi-pty";
  },
  fontSize: (view, value) => {
    view.fontSize = value ?? 12;
  },
  fontFamily: (view, value) => {
    view.fontFamily = value ?? "ui-monospace";
  },
  focusRequest: (view, value) => {
    view.focusRequest = value ?? 0;
  },
  readOnly: (view, value) => {
    view.readOnly = value ?? false;
  },
  autoFocus: (view, value) => {
    view.autoFocus = value ?? false;
  },
  appearanceScheme: (view, value) => {
    view.appearanceScheme = value ?? "dark";
  },
  themeConfig: (view, value) => {
    view.themeConfig = value ?? PSIONIC_GHOSTTY_THEME;
  },
  terminalBackground: (view, value) => {
    view.terminalBackground = value ?? "#000000";
  },
  sharedCols: (view, value) => {
    view.sharedCols = value ?? 0;
  },
  sharedRows: (view, value) => {
    view.sharedRows = value ?? 0;
  },
  captureRequest: (view, value) => {
    view.captureRequest = value ?? 0;
  },
  accessoryJson: (view, value) => {
    view.accessoryJson = value ?? PSIONIC_TERMINAL_ACCESSORY_JSON;
  },
});

export const KeyboardInset = registerView("KeyboardInsetView", () => new KeyboardInsetView(), {
  ...viewPropsSetters,
});

export const NativeActivityIndicator = registerView(
  "ActivityIndicatorView",
  () => new ActivityIndicatorView(),
  {
    ...viewPropsSetters,
  },
);

export const NativeSymbolIcon = registerView("SymbolIconView", () => new SymbolIconView(), {
  ...viewPropsSetters,
});

/** Darklit v2 pure-OLED styling for `PsiMarkdownView`. */
export const PSIONIC_MARKDOWN_STYLE_JSON = JSON.stringify({
  paragraphFontSize: 15,
  paragraphLineHeight: 22,
  paragraphColor: "#E2E8F0",
  paragraphMarginBottom: 10,
  h1FontSize: 21,
  h1Color: "#F8FAFC",
  h2FontSize: 18,
  h2Color: "#F8FAFC",
  h3FontSize: 16,
  h3Color: "#F8FAFC",
  codeColor: "#22D3EE",
  codeBackgroundColor: "#0E1A24",
  codeBorderColor: "#1F3B4D",
  codeBlockFontSize: 12.5,
  codeBlockColor: "#E2E8F0",
  codeBlockBackgroundColor: "#07090C",
  codeBlockBorderColor: "#1E242D",
  codeBlockBorderRadius: 10,
  codeBlockPadding: 12,
  blockquoteBorderColor: "#22D3EE",
  blockquoteColor: "#94A3B8",
  blockquoteBackgroundColor: "#0B0D10",
  linkColor: "#22D3EE",
  thematicBreakColor: "#1E242D",
  tableBorderColor: "#1E242D",
  tableHeaderBackgroundColor: "#0E141B",
  tableHeaderTextColor: "#F8FAFC",
  tableBackgroundColor: "#07090C",
  tableTextColor: "#CBD5E1",
});

/** Darklit v2 pure-OLED theme payload for `PsiReviewDiffView`. */
export const PSIONIC_DIFF_THEME_JSON = JSON.stringify({
  background: "#000000",
  text: "#E2E8F0",
  mutedText: "#64748B",
  headerBackground: "#0B0D10",
  border: "#1E242D",
  hunkBackground: "#0E1A24",
  hunkText: "#22D3EE",
  addBackground: "#0A2821",
  deleteBackground: "#2A1215",
  addBar: "#34D399",
  deleteBar: "#F87171",
  addText: "#A7F3D0",
  deleteText: "#FECACA",
  warningText: "#FBBF24",
  warningBackground: "#2B2110",
});

/** Ghostty VT pure-OLED `#000000` color theme. */
export const PSIONIC_GHOSTTY_THEME = [
  "background = #000000",
  "foreground = #e2e8f0",
  "cursor-color = #22d3ee",
  "selection-background = #142632",
  "selection-foreground = #f8fafc",
  "palette = 0=#0b0d10",
  "palette = 1=#f87171",
  "palette = 2=#34d399",
  "palette = 3=#fbbf24",
  "palette = 4=#38bdf8",
  "palette = 5=#c084fc",
  "palette = 6=#22d3ee",
  "palette = 7=#cbd5e1",
  "palette = 8=#475569",
  "palette = 9=#fca5a5",
  "palette = 10=#6ee7b7",
  "palette = 11=#fde68a",
  "palette = 12=#7dd3fc",
  "palette = 13=#d8b4fe",
  "palette = 14=#67e8f9",
  "palette = 15=#f8fafc",
].join("\n");

export interface TerminalAccessoryKey {
  readonly key: string;
  readonly label?: string;
  readonly systemImage?: string;
  readonly active?: boolean;
  readonly trailing?: boolean;
}

export const PSIONIC_TERMINAL_ACCESSORY_KEYS: ReadonlyArray<TerminalAccessoryKey> = [
  { key: "esc", label: "Esc" },
  { key: "tab", label: "Tab" },
  { key: "ctrl", label: "Ctrl" },
  { key: "ctrl-c", label: "^C" },
  { key: "up", label: "↑" },
  { key: "down", label: "↓" },
  { key: "left", label: "←" },
  { key: "right", label: "→" },
  { key: "dismiss", systemImage: "keyboard.chevron.compact.down", trailing: true },
];

export const PSIONIC_TERMINAL_ACCESSORY_JSON = JSON.stringify(PSIONIC_TERMINAL_ACCESSORY_KEYS);

export interface ReviewDiffRow {
  readonly kind: "fileHeader" | "hunkHeader" | "line" | "comment" | "notice";
  readonly id: string;
  readonly fileId?: string;
  readonly filePath?: string;
  readonly previousPath?: string;
  readonly changeType?: "added" | "deleted" | "modified" | "renamed";
  readonly additions?: number;
  readonly deletions?: number;
  readonly text?: string;
  readonly content?: string;
  readonly change?: "add" | "delete" | "context";
  readonly oldLineNumber?: number;
  readonly newLineNumber?: number;
  readonly commentText?: string;
  readonly commentRangeLabel?: string;
  readonly commentSectionTitle?: string;
  readonly tone?: "warning" | "info";
  readonly actionable?: boolean;
}

export interface ParsedDiffSummary {
  readonly rows: ReadonlyArray<ReviewDiffRow>;
  readonly fileCount: number;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
}

const TEST_FILE_RE = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[a-z0-9]+$/i;

/**
 * Parses standard git unified diff text (`diff --git ...`) into `PsiReviewDiffView` native rows,
 * optionally hiding test files and injecting inline review comments anchored by `rowId`.
 */
export function parseUnifiedDiffToNativeRows(
  unifiedDiff: string,
  options?: {
    readonly hideTests?: boolean;
    readonly commentsByRowId?: Readonly<Record<string, ReadonlyArray<{ id: string; text: string; label: string }>>>;
  },
): ParsedDiffSummary {
  const hideTests = options?.hideTests ?? false;
  const commentsByRowId = options?.commentsByRowId ?? {};
  const lines = unifiedDiff.replace(/\r\n/g, "\n").split("\n");

  interface FileBlock {
    fileId: string;
    filePath: string;
    previousPath?: string;
    changeType: "added" | "deleted" | "modified" | "renamed";
    additions: number;
    deletions: number;
    bodyRows: ReviewDiffRow[];
  }

  const files: FileBlock[] = [];
  let current: FileBlock | null = null;
  let oldLine = 0;
  let newLine = 0;
  let rowSeq = 0;

  const ensureFile = (path: string) => {
    if (current) return current;
    const fileId = `file:${path}`;
    current = {
      fileId,
      filePath: path,
      changeType: "modified",
      additions: 0,
      deletions: 0,
      bodyRows: [],
    };
    files.push(current);
    return current;
  };

  for (const raw of lines) {
    if (raw.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
      const oldPath = m?.[1] ?? "unknown";
      const newPath = m?.[2] ?? oldPath;
      const fileId = `file:${newPath}`;
      current = {
        fileId,
        filePath: newPath,
        previousPath: oldPath !== newPath ? oldPath : undefined,
        changeType: oldPath !== newPath ? "renamed" : "modified",
        additions: 0,
        deletions: 0,
        bodyRows: [],
      };
      files.push(current);
      oldLine = 0;
      newLine = 0;
      continue;
    }

    if (raw.startsWith("new file mode ")) {
      if (current) current.changeType = "added";
      continue;
    }
    if (raw.startsWith("deleted file mode ")) {
      if (current) current.changeType = "deleted";
      continue;
    }
    if (raw.startsWith("index ") || raw.startsWith("--- ") || raw.startsWith("+++ ")) {
      if (raw.startsWith("+++ b/") && !current) {
        ensureFile(raw.slice(6));
      }
      continue;
    }

    if (raw.startsWith("@@ ")) {
      const file = ensureFile("patch.diff");
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
      oldLine = m ? Number(m[1]) : 1;
      newLine = m ? Number(m[2]) : 1;
      rowSeq += 1;
      file.bodyRows.push({
        kind: "hunkHeader",
        id: `${file.fileId}:hunk:${rowSeq}`,
        fileId: file.fileId,
        text: raw,
      });
      continue;
    }

    if (!current) continue;
    if (raw.startsWith("\\ No newline")) continue;

    if (raw.startsWith("+")) {
      const ln = newLine;
      newLine += 1;
      current.additions += 1;
      rowSeq += 1;
      const rowId = `${current.fileId}:+${ln}:${rowSeq}`;
      current.bodyRows.push({
        kind: "line",
        id: rowId,
        fileId: current.fileId,
        change: "add",
        newLineNumber: ln,
        content: raw.slice(1),
      });
      const attached = commentsByRowId[rowId];
      if (attached) {
        for (const c of attached) {
          current.bodyRows.push({
            kind: "comment",
            id: c.id,
            fileId: current.fileId,
            commentRangeLabel: c.label,
            commentText: c.text,
            commentSectionTitle: "Inline Review Note",
          });
        }
      }
      continue;
    }

    if (raw.startsWith("-")) {
      const ln = oldLine;
      oldLine += 1;
      current.deletions += 1;
      rowSeq += 1;
      const rowId = `${current.fileId}:-${ln}:${rowSeq}`;
      current.bodyRows.push({
        kind: "line",
        id: rowId,
        fileId: current.fileId,
        change: "delete",
        oldLineNumber: ln,
        content: raw.slice(1),
      });
      const attached = commentsByRowId[rowId];
      if (attached) {
        for (const c of attached) {
          current.bodyRows.push({
            kind: "comment",
            id: c.id,
            fileId: current.fileId,
            commentRangeLabel: c.label,
            commentText: c.text,
            commentSectionTitle: "Inline Review Note",
          });
        }
      }
      continue;
    }

    if (raw.startsWith(" ")) {
      const ol = oldLine;
      const nl = newLine;
      oldLine += 1;
      newLine += 1;
      rowSeq += 1;
      const rowId = `${current.fileId}:=${nl}:${rowSeq}`;
      current.bodyRows.push({
        kind: "line",
        id: rowId,
        fileId: current.fileId,
        change: "context",
        oldLineNumber: ol,
        newLineNumber: nl,
        content: raw.slice(1),
      });
    }
  }

  const visibleFiles = hideTests ? files.filter((f) => !TEST_FILE_RE.test(f.filePath)) : files;
  const rows: ReviewDiffRow[] = [];
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const file of visibleFiles) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
    rows.push({
      kind: "fileHeader",
      id: `${file.fileId}:header`,
      fileId: file.fileId,
      filePath: file.filePath,
      previousPath: file.previousPath,
      changeType: file.changeType,
      additions: file.additions,
      deletions: file.deletions,
    });
    for (const r of file.bodyRows) {
      rows.push(r);
    }
  }

  return {
    rows,
    fileCount: visibleFiles.length,
    totalAdditions,
    totalDeletions,
  };
}
