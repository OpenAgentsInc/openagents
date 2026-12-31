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
import type {
  DesktopBridgeApi,
  WorkspaceDirectoryEntry,
} from "@openagentsinc/app-contracts";
import { getPlatformBridge } from "@openagentsinc/app-contracts";
import {
  noirColors,
  noirCursor,
  noirElevation,
  noirMotion,
  noirRadii,
  noirType,
  noirZIndex,
} from "@openagentsinc/design-tokens/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import {
  basenameOf,
  buildBreadcrumbSegments,
  parentDirOf,
} from "./fileEditorBreadcrumbs.ts";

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
    position: "relative",
    height: "34px",
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    paddingInline: "10px 8px",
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
    gap: "2px",
    overflow: "hidden",
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
  },
  crumbSep: {
    color: noirColors.inkMuted,
    opacity: 0.55,
    flexShrink: 0,
    userSelect: "none",
    paddingInline: "1px",
  },
  crumbBtn: {
    display: "inline-flex",
    alignItems: "center",
    maxWidth: "160px",
    height: "22px",
    paddingInline: "5px",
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
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    fontSize: noirType.xs,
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
      ":active": noirMotion.hoverIn,
    },
    transitionTimingFunction: noirMotion.fastOut,
  },
  crumbBtnActive: {
    backgroundColor: noirColors.raised,
    color: noirColors.ink,
  },
  crumbPart: {
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  crumbLeaf: {
    color: noirColors.ink,
    fontWeight: 500,
    flexShrink: 0,
    maxWidth: "220px",
  },
  folderPopover: {
    position: "absolute",
    top: "calc(100% + 4px)",
    width: "280px",
    maxWidth: "calc(100% - 16px)",
    display: "flex",
    flexDirection: "column",
    backgroundColor: noirColors.popover,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: noirColors.border,
    borderRadius: "8px",
    boxShadow: noirElevation.shadowHigh,
    zIndex: noirZIndex.popover,
    overflow: "hidden",
  },
  folderPopoverHeader: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingBlock: "6px",
    paddingInline: "8px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
    backgroundColor: noirColors.card,
  },
  folderUpBtn: {
    width: "22px",
    height: "22px",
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
      default: noirColors.inkSecondary,
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.ink,
      },
    },
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: noirCursor.control,
    flexShrink: 0,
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
  },
  folderPopoverTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: noirType.xs,
    fontWeight: 500,
    color: noirColors.ink,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  folderFilterWrap: {
    paddingBlock: "6px",
    paddingInline: "8px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: noirColors.borderSubtle,
  },
  folderFilterInput: {
    width: "100%",
    height: "26px",
    paddingInline: "8px",
    borderRadius: "5px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: noirColors.border,
      ":focus": noirColors.focusRing,
    },
    backgroundColor: noirColors.bg,
    color: noirColors.ink,
    fontSize: noirType.xs,
    outlineStyle: "none",
  },
  folderList: {
    maxHeight: "300px",
    overflowY: "auto",
    padding: "4px",
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  folderRow: {
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: "7px",
    height: "28px",
    paddingInline: "8px",
    borderRadius: "5px",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      [FINE_POINTER_HOVER]: {
        default: null,
        ":hover": noirColors.hover,
      },
    },
    color: noirColors.inkSecondary,
    fontSize: noirType.xs,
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
  },
  folderRowActive: {
    backgroundColor: noirColors.hover,
    color: noirColors.ink,
  },
  folderRowCurrent: {
    color: noirColors.ink,
    fontWeight: 500,
  },
  folderRowLabel: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  folderRowChevron: {
    color: noirColors.inkMuted,
    flexShrink: 0,
    fontSize: "12px",
  },
  folderEmpty: {
    paddingBlock: "14px",
    paddingInline: "10px",
    textAlign: "center",
    fontSize: noirType.xs,
    color: noirColors.inkMuted,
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

  // Breadcrumb folder browser popover state
  const [folderBrowser, setFolderBrowser] = useState<{
    readonly anchorKey: string;
    readonly anchorLeft: number;
    readonly dirPath: string;
    readonly entries: readonly WorkspaceDirectoryEntry[];
    readonly loading: boolean;
    readonly error?: string;
    readonly truncated?: boolean;
  } | null>(null);
  const [folderFilter, setFolderFilter] = useState("");
  const [folderHighlightIdx, setFolderHighlightIdx] = useState(0);

  const subHeaderRef = useRef<HTMLDivElement | null>(null);
  const folderPopoverRef = useRef<HTMLDivElement | null>(null);
  const folderFilterRef = useRef<HTMLInputElement | null>(null);
  const folderLoadSeqRef = useRef(0);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.path === activePath) ?? tabs[0] ?? null,
    [tabs, activePath],
  );

  const isDirty = Boolean(activeTab && !activeTab.loading && activeTab.content !== activeTab.savedContent);
  const canPreviewMarkdown = Boolean(activeTab && isMarkdownPath(activeTab.path));
  const showingPreview = Boolean(
    activeTab && canPreviewMarkdown && markdownPreviewPaths[activeTab.path],
  );

  const closeFolderBrowser = useCallback(() => {
    folderLoadSeqRef.current += 1;
    setFolderBrowser(null);
    setFolderFilter("");
    setFolderHighlightIdx(0);
  }, []);

  const loadDirectoryIntoPopover = useCallback(
    async (dirPath: string, anchorKey: string, anchorLeft: number) => {
      if (!desktopApi?.listWorkspaceDirectory) return;
      const seq = ++folderLoadSeqRef.current;
      setFolderFilter("");
      setFolderHighlightIdx(0);
      setFolderBrowser({
        anchorKey,
        anchorLeft,
        dirPath,
        entries: [],
        loading: true,
      });
      try {
        const res = await desktopApi.listWorkspaceDirectory(dirPath);
        if (folderLoadSeqRef.current !== seq) return;
        setFolderBrowser({
          anchorKey,
          anchorLeft,
          dirPath: res.resolvedPath || dirPath,
          entries: res.ok ? res.entries : [],
          loading: false,
          error: res.ok ? undefined : (res.error ?? "Unable to list folder."),
          truncated: res.truncated,
        });
      } catch (err) {
        if (folderLoadSeqRef.current !== seq) return;
        setFolderBrowser({
          anchorKey,
          anchorLeft,
          dirPath,
          entries: [],
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [desktopApi],
  );

  // Close folder browser when switching active file tab.
  useEffect(() => {
    closeFolderBrowser();
  }, [activeTab?.path, closeFolderBrowser]);

  // Close folder browser on outside click or Escape key.
  useEffect(() => {
    if (!folderBrowser) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (folderPopoverRef.current?.contains(target)) return;
      if (subHeaderRef.current?.contains(target)) return;
      closeFolderBrowser();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeFolderBrowser();
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [folderBrowser, closeFolderBrowser]);

  // Focus the filter input when the popover opens or navigates to a new folder.
  useEffect(() => {
    if (folderBrowser && !folderBrowser.loading) {
      folderFilterRef.current?.focus();
    }
  }, [folderBrowser?.dirPath, folderBrowser?.loading]);

  const filteredFolderEntries = useMemo(() => {
    if (!folderBrowser) return [];
    const needle = folderFilter.trim().toLowerCase();
    if (!needle) return folderBrowser.entries;
    return folderBrowser.entries.filter((entry) =>
      entry.name.toLowerCase().includes(needle),
    );
  }, [folderBrowser, folderFilter]);

  useEffect(() => {
    setFolderHighlightIdx((prev) =>
      filteredFolderEntries.length === 0
        ? 0
        : Math.min(prev, filteredFolderEntries.length - 1),
    );
  }, [filteredFolderEntries.length]);

  const handleOpenFolderEntry = useCallback(
    (entry: WorkspaceDirectoryEntry) => {
      if (!folderBrowser) return;
      if (entry.isDirectory) {
        void loadDirectoryIntoPopover(
          entry.path,
          folderBrowser.anchorKey,
          folderBrowser.anchorLeft,
        );
        return;
      }
      closeFolderBrowser();
      onOpenFileLink?.({ path: entry.path });
    },
    [folderBrowser, loadDirectoryIntoPopover, closeFolderBrowser, onOpenFileLink],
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
  const canNavigateUp = Boolean(
    folderBrowser && folderBrowser.dirPath && folderBrowser.dirPath !== "/",
  );
  const folderPopoverSx = stylex.props(sx.folderPopover);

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
      <div ref={subHeaderRef} {...stylex.props(sx.subHeader)}>
        <nav {...stylex.props(sx.breadcrumbs)} aria-label="File path breadcrumbs">
          {breadcrumbs.map((seg, idx) => {
            const segKey = `${seg.path}-${idx}`;
            const isOpen = folderBrowser?.anchorKey === segKey;
            return (
              <span
                key={segKey}
                style={{ display: "inline-flex", alignItems: "center", gap: 2, minWidth: 0 }}
              >
                {idx > 0 && <span {...stylex.props(sx.crumbSep)} aria-hidden="true">›</span>}
                <button
                  type="button"
                  {...stylex.props(
                    sx.crumbBtn,
                    seg.isLeaf && sx.crumbLeaf,
                    isOpen && sx.crumbBtnActive,
                  )}
                  aria-expanded={isOpen}
                  aria-haspopup="menu"
                  title={
                    seg.isLeaf
                      ? `Browse ${basenameOf(seg.browsePath)}`
                      : `Browse ${seg.path}`
                  }
                  onClick={(e) => {
                    if (isOpen && folderBrowser?.dirPath === seg.browsePath) {
                      closeFolderBrowser();
                      return;
                    }
                    const headerRect = subHeaderRef.current?.getBoundingClientRect();
                    const btnRect = e.currentTarget.getBoundingClientRect();
                    const popoverWidth = 280;
                    const rawLeft = headerRect ? btnRect.left - headerRect.left : 8;
                    const maxLeft = headerRect
                      ? Math.max(8, headerRect.width - popoverWidth - 8)
                      : rawLeft;
                    const clampedLeft = Math.max(8, Math.min(rawLeft, maxLeft));
                    void loadDirectoryIntoPopover(seg.browsePath, segKey, clampedLeft);
                  }}
                >
                  <span {...stylex.props(sx.crumbPart)}>{seg.label}</span>
                </button>
              </span>
            );
          })}
        </nav>

        {folderBrowser && (
          <div
            ref={folderPopoverRef}
            className={folderPopoverSx.className}
            style={{ ...folderPopoverSx.style, left: folderBrowser.anchorLeft }}
            role="menu"
            aria-label={`Files in ${basenameOf(folderBrowser.dirPath) || "/"}`}
          >
            <div {...stylex.props(sx.folderPopoverHeader)}>
              {canNavigateUp && (
                <button
                  type="button"
                  {...stylex.props(sx.folderUpBtn)}
                  title="Parent folder"
                  aria-label="Parent folder"
                  onClick={() =>
                    void loadDirectoryIntoPopover(
                      parentDirOf(folderBrowser.dirPath),
                      folderBrowser.anchorKey,
                      folderBrowser.anchorLeft,
                    )
                  }
                >
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M10 3.5L5.5 8L10 12.5"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              )}
              <span
                {...stylex.props(sx.folderPopoverTitle)}
                title={folderBrowser.dirPath}
              >
                {basenameOf(folderBrowser.dirPath) || "/"}
              </span>
            </div>

            <div {...stylex.props(sx.folderFilterWrap)}>
              <input
                ref={folderFilterRef}
                type="text"
                value={folderFilter}
                placeholder="Filter files…"
                aria-label="Filter folder entries"
                {...stylex.props(sx.folderFilterInput)}
                onChange={(e) => {
                  setFolderFilter(e.target.value);
                  setFolderHighlightIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setFolderHighlightIdx((prev) =>
                      filteredFolderEntries.length === 0
                        ? 0
                        : (prev + 1) % filteredFolderEntries.length,
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setFolderHighlightIdx((prev) =>
                      filteredFolderEntries.length === 0
                        ? 0
                        : (prev - 1 + filteredFolderEntries.length) %
                          filteredFolderEntries.length,
                    );
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const chosen = filteredFolderEntries[folderHighlightIdx];
                    if (chosen) handleOpenFolderEntry(chosen);
                  } else if (e.key === "Backspace" && !folderFilter && canNavigateUp) {
                    e.preventDefault();
                    void loadDirectoryIntoPopover(
                      parentDirOf(folderBrowser.dirPath),
                      folderBrowser.anchorKey,
                      folderBrowser.anchorLeft,
                    );
                  }
                }}
              />
            </div>

            <div {...stylex.props(sx.folderList)}>
              {folderBrowser.loading ? (
                <div {...stylex.props(sx.folderEmpty)}>Loading…</div>
              ) : folderBrowser.error ? (
                <div {...stylex.props(sx.folderEmpty)}>{folderBrowser.error}</div>
              ) : filteredFolderEntries.length === 0 ? (
                <div {...stylex.props(sx.folderEmpty)}>
                  {folderFilter ? "No matching files" : "Empty folder"}
                </div>
              ) : (
                filteredFolderEntries.map((entry, idx) => {
                  const isHighlighted = idx === folderHighlightIdx;
                  const isOnActivePath =
                    entry.path === activeTab.path ||
                    (entry.isDirectory && activeTab.path.startsWith(`${entry.path}/`));
                  const badge = entry.isDirectory ? null : fileBadgeMeta(entry.path);
                  const badgeSx = stylex.props(sx.tabBadge);
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      role="menuitem"
                      title={entry.path}
                      {...stylex.props(
                        sx.folderRow,
                        isHighlighted && sx.folderRowActive,
                        isOnActivePath && sx.folderRowCurrent,
                      )}
                      onMouseEnter={() => setFolderHighlightIdx(idx)}
                      onClick={() => handleOpenFolderEntry(entry)}
                    >
                      {entry.isDirectory ? (
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 16 16"
                          fill="none"
                          aria-hidden="true"
                          style={{ flexShrink: 0, color: "#818181" }}
                        >
                          <path
                            d="M2.5 4.2C2.5 3.54 3.04 3 3.7 3H6.4L7.7 4.4H12.3C12.96 4.4 13.5 4.94 13.5 5.6V11.8C13.5 12.46 12.96 13 12.3 13H3.7C3.04 13 2.5 12.46 2.5 11.8V4.2Z"
                            stroke="currentColor"
                            strokeWidth="1.35"
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : (
                        <span
                          className={`mono ${badgeSx.className ?? ""}`}
                          style={{
                            ...badgeSx.style,
                            color: badge?.color,
                            minWidth: 22,
                            textAlign: "left",
                          }}
                        >
                          {badge?.label}
                        </span>
                      )}
                      <span {...stylex.props(sx.folderRowLabel)}>{entry.name}</span>
                      {entry.isDirectory && (
                        <span {...stylex.props(sx.folderRowChevron)} aria-hidden="true">
                          ›
                        </span>
                      )}
                    </button>
                  );
                })
              )}
              {folderBrowser.truncated && !folderFilter && (
                <div {...stylex.props(sx.folderEmpty)}>Showing first 500 items</div>
              )}
            </div>
          </div>
        )}

        <div {...stylex.props(sx.toolbar)}>
          {savedPath === activeTab.path && !isDirty && (
            <span {...stylex.props(sx.savedBadge)}>Saved</span>
          )}
          {copiedPath && <span {...stylex.props(sx.savedBadge)}>Copied</span>}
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
          <button
            type="button"
            {...stylex.props(sx.iconBtn)}
            onClick={() => {
              getPlatformBridge()?.copyToClipboard(activeTab.path);
              setCopiedPath(true);
              window.setTimeout(() => setCopiedPath(false), 1200);
            }}
            title="Copy file path"
            aria-label="Copy file path"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect
                x="5.5"
                y="5.5"
                width="8"
                height="8"
                rx="1.5"
                stroke="currentColor"
                strokeWidth="1.35"
              />
              <path
                d="M10.5 5.5V4C10.5 3.17 9.83 2.5 9 2.5H4C3.17 2.5 2.5 3.17 2.5 4V9C2.5 9.83 3.17 10.5 4 10.5H5.5"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </button>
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
