import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { DesktopBridgeApi } from "@openagentsinc/app-contracts";
import { getPlatformBridge } from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirCursor,
  noirMotion,
  noirRadii,
  noirType,
} from "@openagentsinc/design-tokens/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatMarkdown } from "./ChatMarkdown.tsx";

export interface OpenEditorFileRequest {
  readonly path: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly baseCwd?: string;
}

export interface EditorTabState {
  readonly path: string;
  readonly content: string;
  readonly savedContent: string;
  readonly mtimeMs?: number;
  readonly sizeBytes?: number;
  readonly loading: boolean;
  readonly error?: string;
  readonly isBinary?: boolean;
  readonly tooLarge?: boolean;
  readonly conflict?: boolean;
  readonly targetLine?: number;
  readonly targetEndLine?: number;
  readonly jumpNonce: number;
}

export interface FileEditorPanelProps {
  readonly tabs: readonly EditorTabState[];
  readonly activePath: string | null;
  readonly activeCwd?: string;
  readonly maximized: boolean;
  readonly desktopApi: DesktopBridgeApi | undefined;
  readonly onSelectTab: (filePath: string) => void;
  readonly onCloseTab: (filePath: string) => void;
  readonly onClosePanel: () => void;
  readonly onToggleMaximize: () => void;
  readonly onChangeContent: (filePath: string, nextContent: string) => void;
  readonly onReloadFile: (filePath: string) => Promise<void>;
  readonly onSaveFile: (filePath: string, force?: boolean) => Promise<boolean>;
  readonly onOpenFileLink?: (req: OpenEditorFileRequest) => void;
}

const setHighlightRangeEffect = StateEffect.define<{
  readonly startLine: number;
  readonly endLine: number;
} | null>();

const targetLineDeco = Decoration.line({
  attributes: { class: "oa-cm-target-line" },
});

const targetLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setHighlightRangeEffect)) {
        const range = effect.value;
        if (!range) {
          next = Decoration.none;
        } else {
          const docLines = tr.state.doc.lines;
          const start = Math.max(1, Math.min(range.startLine, docLines));
          const end = Math.max(start, Math.min(range.endLine, docLines));
          const built = [];
          for (let l = start; l <= end; l++) {
            built.push(targetLineDeco.range(tr.state.doc.line(l).from));
          }
          next = Decoration.set(built);
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Coder Noir CodeMirror 6 editor chrome theme (`#0A0A0A` canvas, `#0E0E0E` gutter, neutral inks). */
const coderNoirEditorTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "#0a0a0a",
      color: "#ededed",
      fontFamily: '"Psionic Mono", monospace',
      fontSize: "12.5px",
      lineHeight: "1.6",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "inherit",
      padding: "8px 0 32px",
    },
    ".cm-content": {
      caretColor: "#ededed",
      padding: "0 16px 0 8px",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "#ededed",
      borderLeftWidth: "1.5px",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "rgba(237, 237, 237, 0.16)",
    },
    ".cm-gutters": {
      backgroundColor: "#0a0a0a",
      color: "#525252",
      borderRight: "1px solid #161616",
      paddingLeft: "8px",
      paddingRight: "6px",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      minWidth: "34px",
      padding: "0 6px 0 0",
      fontSize: "11.5px",
    },
    ".cm-foldGutter .cm-gutterElement": {
      padding: "0 4px",
      color: "#525252",
      cursor: "var(--oa-cursor-control, default)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "rgba(237, 237, 237, 0.04)",
      color: "#a8a8a8",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(237, 237, 237, 0.032)",
    },
    ".oa-cm-target-line": {
      backgroundColor: "rgba(237, 237, 237, 0.085) !important",
      boxShadow: "inset 2px 0 0 rgba(237, 237, 237, 0.55)",
    },
    ".cm-matchingBracket": {
      backgroundColor: "rgba(237, 237, 237, 0.14)",
      outline: "1px solid rgba(237, 237, 237, 0.25)",
      borderRadius: "2px",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(127, 178, 232, 0.18)",
      borderRadius: "2px",
    },
    ".cm-panels": {
      backgroundColor: "#0e0e0e",
      color: "#ededed",
      borderBottom: "1px solid #1b1b1b",
    },
    ".cm-panels.cm-panels-top": {
      borderBottom: "1px solid #1b1b1b",
    },
    ".cm-panels.cm-panels-bottom": {
      borderTop: "1px solid #1b1b1b",
      borderBottom: "none",
    },
    ".cm-search": {
      padding: "6px 10px",
      fontSize: "12px",
      fontFamily: '"Psionic Sans", sans-serif',
    },
    ".cm-textfield": {
      backgroundColor: "#141414",
      color: "#ededed",
      border: "1px solid #2c2c2c",
      borderRadius: "6px",
      padding: "3px 8px",
      outline: "none",
    },
    ".cm-textfield:focus": {
      borderColor: "#525252",
    },
    ".cm-button": {
      backgroundImage: "none",
      backgroundColor: "#191919",
      color: "#ededed",
      border: "1px solid #2c2c2c",
      borderRadius: "6px",
      padding: "2px 8px",
      cursor: "var(--oa-cursor-control, default)",
    },
    ".cm-button:hover": {
      backgroundColor: "#242424",
    },
  },
  { dark: true },
);

/** Coder Noir syntax highlighting tokens (`5f806e672d:components/skin/noir.coax`). */
const coderNoirHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "#7fb2e8" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#9fd08a" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#e6c15c" },
  { tag: [t.typeName, t.className, t.namespace, t.macroName], color: "#e6c15c" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#d093d0" },
  { tag: [t.propertyName, t.attributeName], color: "#74cfd1" },
  { tag: [t.variableName, t.definition(t.variableName)], color: "#ededed" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#656565", fontStyle: "italic" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: "#818181" },
  { tag: [t.tagName], color: "#7fb2e8" },
  { tag: [t.heading, t.heading1, t.heading2, t.heading3], color: "#ededed", fontWeight: "600" },
  { tag: [t.strong], color: "#ededed", fontWeight: "600" },
  { tag: [t.emphasis], color: "#d4d4d4", fontStyle: "italic" },
  { tag: [t.link, t.url], color: "#74cfd1", textDecoration: "underline" },
  { tag: [t.invalid], color: "#ff4d42" },
]);

function languageExtensionForPath(filePath: string): Extension[] {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return [javascript({ typescript: true, jsx: true })];
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return [javascript({ typescript: true })];
  }
  if (lower.endsWith(".jsx")) return [javascript({ jsx: true })];
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return [javascript()];
  }
  if (lower.endsWith(".json") || lower.endsWith(".jsonc")) return [json()];
  if (lower.endsWith(".md") || lower.endsWith(".mdx") || lower.endsWith(".markdown")) {
    return [markdown()];
  }
  if (lower.endsWith(".css") || lower.endsWith(".scss")) return [css()];
  if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".svg") || lower.endsWith(".xml")) {
    return [html()];
  }
  if (lower.endsWith(".py") || lower.endsWith(".pyi")) return [python()];
  if (lower.endsWith(".rs")) return [rust()];
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return [yaml()];
  return [];
}

function isMarkdownPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".mdx") || lower.endsWith(".markdown");
}

function basenameOf(filePath: string): string {
  const trimmed = filePath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function fileBadgeMeta(filePath: string): { readonly label: string; readonly color: string } {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return { label: "TSX", color: "#7fb2e8" };
  if (lower.endsWith(".ts") || lower.endsWith(".mts")) return { label: "TS", color: "#7fb2e8" };
  if (lower.endsWith(".jsx") || lower.endsWith(".js") || lower.endsWith(".mjs")) {
    return { label: "JS", color: "#e6c15c" };
  }
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return { label: "MD", color: "#74cfd1" };
  if (lower.endsWith(".json")) return { label: "{}", color: "#e6c15c" };
  if (lower.endsWith(".css") || lower.endsWith(".scss")) return { label: "#", color: "#d093d0" };
  if (lower.endsWith(".rs")) return { label: "RS", color: "#e6c15c" };
  if (lower.endsWith(".py")) return { label: "PY", color: "#9fd08a" };
  if (lower.endsWith(".yml") || lower.endsWith(".yaml")) return { label: "YML", color: "#9fd08a" };
  return { label: "TXT", color: "#818181" };
}

function buildBreadcrumbSegments(filePath: string, activeCwd?: string): readonly string[] {
  const normalized = filePath.replace(/\/+$/, "");
  if (activeCwd) {
    const cwdNorm = activeCwd.replace(/\/+$/, "");
    if (normalized.startsWith(`${cwdNorm}/`)) {
      const rootName = basenameOf(cwdNorm);
      const rel = normalized.slice(cwdNorm.length + 1).split("/").filter(Boolean);
      return [rootName, ...rel];
    }
  }
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length > 6) {
    return ["…", ...parts.slice(parts.length - 5)];
  }
  return parts;
}

const FINE_POINTER_HOVER = "@media (any-hover: hover) and (any-pointer: fine)";

const sx = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor: noirColors.bg,
    color: noirColors.ink,
    overflow: "hidden",
  },
  tabBar: {
    height: "36px",
    flexShrink: 0,
    display: "flex",
    alignItems: "stretch",
    backgroundColor: noirColors.card,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  tabScroll: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "stretch",
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  tab: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: "7px",
    height: "100%",
    maxWidth: "220px",
    paddingInline: "11px 8px",
    borderWidth: 0,
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: noirColors.borderSubtle,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": "rgba(237, 237, 237, 0.04)",
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.sm,
    fontWeight: 450,
    cursor: noirCursor.control,
    flexShrink: 0,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  tabActive: {
    backgroundColor: noirColors.bg,
    color: noirColors.ink,
    fontWeight: 500,
    boxShadow: "inset 0 1.5px 0 rgba(237, 237, 237, 0.72)",
  },
  tabLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tabBadge: {
    fontSize: "9.5px",
    fontWeight: 600,
    letterSpacing: "0.02em",
    flexShrink: 0,
    opacity: 0.9,
  },
  dirtyDot: {
    width: "6px",
    height: "6px",
    borderRadius: noirRadii.pill,
    backgroundColor: noirColors.warning,
    flexShrink: 0,
  },
  tabClose: {
    width: "18px",
    height: "18px",
    borderRadius: "4px",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkMuted,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: noirCursor.control,
    fontSize: "11px",
    flexShrink: 0,
    marginLeft: "2px",
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  tabBarActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    paddingInline: "6px",
    flexShrink: 0,
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: noirColors.borderSubtle,
  },
  subHeader: {
    height: "34px",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    paddingInline: "12px 8px",
    backgroundColor: noirColors.bg,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  breadcrumbs: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "5px",
    overflow: "hidden",
    backgroundColor: "transparent",
    borderWidth: 0,
    padding: 0,
    cursor: noirCursor.control,
    textAlign: "left",
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
  },
  crumbSep: {
    color: noirColors.inkMuted,
    opacity: 0.55,
    flexShrink: 0,
  },
  crumbPart: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: noirColors.inkSecondary,
  },
  crumbLeaf: {
    whiteSpace: "nowrap",
    color: noirColors.ink,
    fontWeight: 500,
    flexShrink: 0,
  },
  toolbar: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    flexShrink: 0,
  },
  iconBtn: {
    height: "24px",
    minWidth: "24px",
    paddingInline: "5px",
    borderRadius: "6px",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: {
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    fontSize: noirType.xs,
    fontWeight: 500,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  iconBtnActive: {
    backgroundColor: noirColors.raised,
    color: noirColors.ink,
  },
  saveBtn: {
    height: "24px",
    paddingInline: "9px",
    borderRadius: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    backgroundColor: {
      default: noirColors.ink,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": "#ffffff",
      },
    },
    color: "#050505",
    fontSize: noirType.xs,
    fontWeight: 600,
    cursor: noirCursor.control,
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: noirMotion.hoverOut,
      ":hover": noirMotion.hoverIn,
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  savedBadge: {
    fontSize: noirType.xs,
    color: noirColors.success,
    paddingInline: "4px",
  },
  conflictBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    paddingBlock: "7px",
    paddingInline: "12px",
    backgroundColor: "rgba(230, 193, 92, 0.1)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "rgba(230, 193, 92, 0.25)",
    fontSize: noirType.xs,
    color: noirColors.warning,
    flexShrink: 0,
  },
  editorHost: {
    flex: 1,
    minHeight: 0,
    position: "relative",
    overflow: "hidden",
  },
  markdownPreview: {
    height: "100%",
    overflowY: "auto",
    paddingBlock: "20px",
    paddingInline: "24px",
    fontSize: "14px",
    lineHeight: 1.65,
    color: noirColors.ink,
  },
  stateMessage: {
    height: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "10px",
    padding: "24px",
    textAlign: "center",
    color: noirColors.inkSecondary,
    fontSize: noirType.md,
  },
});

function CodeMirrorSurface({
  filePath,
  content,
  wordWrap,
  targetLine,
  targetEndLine,
  jumpNonce,
  onChange,
  onSave,
}: {
  readonly filePath: string;
  readonly content: string;
  readonly wordWrap: boolean;
  readonly targetLine?: number;
  readonly targetEndLine?: number;
  readonly jumpNonce: number;
  readonly onChange: (next: string) => void;
  readonly onSave: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const wrapCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const suppressExternalSyncRef = useRef(false);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  // Mount a fresh CodeMirror instance whenever `filePath` changes so undo history
  // and scroll position remain scoped to each file cleanly.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const saveBinding = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        foldGutter(),
        history(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(coderNoirHighlightStyle),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        coderNoirEditorTheme,
        targetLineField,
        wrapCompartmentRef.current.of(wordWrap ? EditorView.lineWrapping : []),
        ...languageExtensionForPath(filePath),
        saveBinding,
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, ...foldKeymap, indentWithTab]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            suppressExternalSyncRef.current = true;
            onChangeRef.current(update.state.doc.toString());
            queueMicrotask(() => {
              suppressExternalSyncRef.current = false;
            });
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally recreate only on filePath switch; content updates sync below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath]);

  // Sync external content updates (initial async load or Reload from disk).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || suppressExternalSyncRef.current) return;
    const current = view.state.doc.toString();
    if (current !== content) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: content },
      });
    }
  }, [content]);

  // Toggle word wrap live without destroying editor state.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

  // Jump to and highlight target `#L10-L25` range when opened from a chat file link.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!targetLine || targetLine < 1) {
      view.dispatch({ effects: setHighlightRangeEffect.of(null) });
      return;
    }
    const maxLine = view.state.doc.lines;
    const clampedStart = Math.max(1, Math.min(targetLine, maxLine));
    const clampedEnd = Math.max(
      clampedStart,
      Math.min(targetEndLine ?? clampedStart, maxLine),
    );
    const lineInfo = view.state.doc.line(clampedStart);
    view.dispatch({
      effects: [
        setHighlightRangeEffect.of({ startLine: clampedStart, endLine: clampedEnd }),
        EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
      ],
      selection: { anchor: lineInfo.from },
    });
  }, [filePath, targetLine, targetEndLine, jumpNonce, content.length]);

  return <div ref={hostRef} style={{ width: "100%", height: "100%" }} />;
}

export function FileEditorPanel({
  tabs,
  activePath,
  activeCwd,
  maximized,
  desktopApi,
  onSelectTab,
  onCloseTab,
  onClosePanel,
  onToggleMaximize,
  onChangeContent,
  onReloadFile,
  onSaveFile,
  onOpenFileLink,
}: FileEditorPanelProps) {
  const [wordWrap, setWordWrap] = useState(false);
  const [markdownPreviewPaths, setMarkdownPreviewPaths] = useState<Record<string, boolean>>({});
  const [copiedPath, setCopiedPath] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.path === activePath) ?? tabs[0] ?? null,
    [tabs, activePath],
  );

  const isDirty = Boolean(activeTab && !activeTab.loading && activeTab.content !== activeTab.savedContent);
  const canPreviewMarkdown = Boolean(activeTab && isMarkdownPath(activeTab.path));
  const showingPreview = Boolean(
    activeTab && canPreviewMarkdown && markdownPreviewPaths[activeTab.path],
  );

  const handleSave = useCallback(
    async (force = false) => {
      if (!activeTab || activeTab.loading || activeTab.error) return;
      setSaving(true);
      try {
        const ok = await onSaveFile(activeTab.path, force);
        if (ok) {
          setSavedPath(activeTab.path);
          window.setTimeout(() => {
            setSavedPath((prev) => (prev === activeTab.path ? null : prev));
          }, 1500);
        }
      } finally {
        setSaving(false);
      }
    },
    [activeTab, onSaveFile],
  );

  if (!activeTab) return null;

  const breadcrumbs = buildBreadcrumbSegments(activeTab.path, activeCwd);

  return (
    <aside {...stylex.props(sx.root)} aria-label="Built-in file editor">
      {/* Multi-file tab strip */}
      <div {...stylex.props(sx.tabBar)}>
        <div {...stylex.props(sx.tabScroll)} role="tablist" aria-label="Open files">
          {tabs.map((tab) => {
            const active = tab.path === activeTab.path;
            const dirty = !tab.loading && tab.content !== tab.savedContent;
            const badge = fileBadgeMeta(tab.path);
            const badgeSx = stylex.props(sx.tabBadge);
            return (
              <div
                key={tab.path}
                role="tab"
                aria-selected={active}
                title={tab.path}
                {...stylex.props(sx.tab, active && sx.tabActive)}
                onClick={() => onSelectTab(tab.path)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(tab.path);
                  }
                }}
              >
                <span
                  className={`mono ${badgeSx.className ?? ""}`}
                  style={{ ...badgeSx.style, color: badge.color }}
                >
                  {badge.label}
                </span>
                <span {...stylex.props(sx.tabLabel)}>{basenameOf(tab.path)}</span>
                {dirty && <span {...stylex.props(sx.dirtyDot)} title="Unsaved changes" />}
                <button
                  type="button"
                  {...stylex.props(sx.tabClose)}
                  title={`Close ${basenameOf(tab.path)}`}
                  aria-label={`Close ${basenameOf(tab.path)}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.path);
                  }}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>

        <div {...stylex.props(sx.tabBarActions)}>
          <button
            type="button"
            {...stylex.props(sx.iconBtn, maximized && sx.iconBtnActive)}
            onClick={onToggleMaximize}
            title={maximized ? "Restore split view" : "Maximize editor"}
            aria-label={maximized ? "Restore split view" : "Maximize editor"}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              {maximized ? (
                <path
                  d="M6 2.5H2.5V6M10 13.5H13.5V10M2.5 2.5L6.5 6.5M13.5 13.5L9.5 9.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ) : (
                <path
                  d="M10 2.5H13.5V6M6 13.5H2.5V10M13.5 2.5L9.5 6.5M2.5 13.5L6.5 9.5"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          </button>
          <button
            type="button"
            {...stylex.props(sx.iconBtn)}
            onClick={onClosePanel}
            title="Close editor panel"
            aria-label="Close editor panel"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Path breadcrumb & editor actions */}
      <div {...stylex.props(sx.subHeader)}>
        <button
          type="button"
          {...stylex.props(sx.breadcrumbs)}
          title={`${activeTab.path} (click to copy)`}
          onClick={() => {
            getPlatformBridge()?.copyToClipboard(activeTab.path);
            setCopiedPath(true);
            window.setTimeout(() => setCopiedPath(false), 1200);
          }}
        >
          {breadcrumbs.map((part, idx) => {
            const isLeaf = idx === breadcrumbs.length - 1;
            return (
              <span
                key={`${part}-${idx}`}
                style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 }}
              >
                {idx > 0 && <span {...stylex.props(sx.crumbSep)}>›</span>}
                <span {...stylex.props(isLeaf ? sx.crumbLeaf : sx.crumbPart)}>{part}</span>
              </span>
            );
          })}
          {copiedPath && (
            <span style={{ color: "#9fd08a", marginLeft: 6, flexShrink: 0 }}>Copied</span>
          )}
        </button>

        <div {...stylex.props(sx.toolbar)}>
          {savedPath === activeTab.path && !isDirty && (
            <span {...stylex.props(sx.savedBadge)}>Saved</span>
          )}
          {isDirty && (
            <button
              type="button"
              {...stylex.props(sx.saveBtn)}
              disabled={saving}
              onClick={() => void handleSave(false)}
              title="Save changes (⌘S)"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          )}
          {canPreviewMarkdown && (
            <button
              type="button"
              {...stylex.props(sx.iconBtn, showingPreview && sx.iconBtnActive)}
              onClick={() =>
                setMarkdownPreviewPaths((prev) => ({
                  ...prev,
                  [activeTab.path]: !prev[activeTab.path],
                }))
              }
              title={showingPreview ? "Edit Markdown source" : "Preview rendered Markdown"}
            >
              {showingPreview ? "Code" : "Preview"}
            </button>
          )}
          {!showingPreview && (
            <button
              type="button"
              {...stylex.props(sx.iconBtn, wordWrap && sx.iconBtnActive)}
              onClick={() => setWordWrap((v) => !v)}
              title={wordWrap ? "Disable word wrap" : "Toggle word wrap"}
              aria-label="Toggle word wrap"
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2.5 4H13.5M2.5 8H11C12.4 8 13.5 9.1 13.5 10.5C13.5 11.9 12.4 13 11 13H9M9 13L10.6 11.4M9 13L10.6 14.6M2.5 12H6"
                  stroke="currentColor"
                  strokeWidth="1.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          <button
            type="button"
            {...stylex.props(sx.iconBtn)}
            onClick={() => void onReloadFile(activeTab.path)}
            title="Reload from disk"
            aria-label="Reload from disk"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M13 8A5 5 0 1 1 11.3 4.3M13 2.5V5.5H10"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            type="button"
            {...stylex.props(sx.iconBtn)}
            onClick={() => void desktopApi?.revealPathInFileManager(activeTab.path)}
            title="Reveal in Finder"
            aria-label="Reveal in Finder"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M2.5 4.2C2.5 3.54 3.04 3 3.7 3H6.4L7.7 4.4H12.3C12.96 4.4 13.5 4.94 13.5 5.6V11.8C13.5 12.46 12.96 13 12.3 13H3.7C3.04 13 2.5 12.46 2.5 11.8V4.2Z"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>
      </div>

      {/* External disk modification conflict banner */}
      {activeTab.conflict && (
        <div {...stylex.props(sx.conflictBar)} role="alert">
          <span>File changed on disk since you opened it.</span>
          <div style={{ display: "inline-flex", gap: 6 }}>
            <button
              type="button"
              className="oa-msg-action-btn"
              onClick={() => void onReloadFile(activeTab.path)}
            >
              Reload
            </button>
            <button
              type="button"
              className="oa-msg-action-btn"
              onClick={() => void handleSave(true)}
            >
              Overwrite
            </button>
          </div>
        </div>
      )}

      {/* Main editor / preview body */}
      <div {...stylex.props(sx.editorHost)}>
        {activeTab.loading ? (
          <div {...stylex.props(sx.stateMessage)}>
            <span className="oa-spinner" />
            <span>Loading {basenameOf(activeTab.path)}…</span>
          </div>
        ) : activeTab.error ? (
          <div {...stylex.props(sx.stateMessage)}>
            <div>{activeTab.error}</div>
            <button
              type="button"
              className="oa-cta-secondary"
              onClick={() => void desktopApi?.revealPathInFileManager(activeTab.path)}
            >
              Reveal in Finder
            </button>
          </div>
        ) : showingPreview ? (
          <div {...stylex.props(sx.markdownPreview)}>
            <ChatMarkdown text={activeTab.content} onOpenFileLink={onOpenFileLink} />
          </div>
        ) : (
          <CodeMirrorSurface
            filePath={activeTab.path}
            content={activeTab.content}
            wordWrap={wordWrap}
            targetLine={activeTab.targetLine}
            targetEndLine={activeTab.targetEndLine}
            jumpNonce={activeTab.jumpNonce}
            onChange={(next) => onChangeContent(activeTab.path, next)}
            onSave={() => void handleSave(false)}
          />
        )}
      </div>
    </aside>
  );
}
