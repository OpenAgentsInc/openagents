export type ActivePaneRegion = "side-panel" | "thread";

export interface ResolveCloseActiveInput {
  readonly commandPaletteOpen: boolean;
  readonly showImportModal: boolean;
  readonly settingsOpen: boolean;
  readonly activeCloudAgentId: string | null;
  readonly editorPanelVisible: boolean;
  readonly activeEditorPath: string | null;
  readonly firstEditorTabPath: string | null;
  readonly changesOpen: boolean;
  readonly sidePanelMaximized: boolean;
  readonly focusedRegion: ActivePaneRegion | null;
  readonly lastActiveRegion: ActivePaneRegion;
  readonly activeThreadId: string | null;
}

export type CloseActiveAction =
  | { readonly kind: "close-command-palette" }
  | { readonly kind: "close-import-modal" }
  | { readonly kind: "close-settings" }
  | { readonly kind: "close-cloud-agent" }
  | { readonly kind: "close-editor-tab"; readonly path: string }
  | { readonly kind: "close-editor-panel" }
  | { readonly kind: "close-changes-panel" }
  | { readonly kind: "close-thread"; readonly threadId: string }
  | { readonly kind: "noop" };

/**
 * Inspects the active DOM element to determine whether focus is currently inside
 * the right-hand side panel (File Editor / Changes drawer) or the main thread pane.
 */
export function detectFocusedPaneRegion(
  activeElement: Pick<Element, "closest"> | null | undefined,
): ActivePaneRegion | null {
  if (!activeElement || typeof activeElement.closest !== "function") {
    return null;
  }
  if (activeElement.closest('[data-side-panel-body="true"]')) {
    return "side-panel";
  }
  if (activeElement.closest('[data-main-content-body="true"]')) {
    return "thread";
  }
  return null;
}

/**
 * Resolves what `Cmd+W` / `Ctrl+W` should close.
 *
 * Never closes the application window:
 * 1. Dismisses open modals/overlays (Command Palette, Import modal, Settings, Cloud Agent view).
 * 2. When inside a right-hand pane (File Editor or Changes drawer) — via DOM focus,
 *    maximized state, or last interacted pane when focus falls back to `document.body` —
 *    closes the active editor tab (and editor panel once the last tab closes) or the Changes drawer.
 * 3. Otherwise, closes the active thread.
 */
export function resolveCloseActiveAction(input: ResolveCloseActiveInput): CloseActiveAction {
  if (input.commandPaletteOpen) {
    return { kind: "close-command-palette" };
  }
  if (input.showImportModal) {
    return { kind: "close-import-modal" };
  }
  if (input.settingsOpen) {
    return { kind: "close-settings" };
  }
  if (input.activeCloudAgentId) {
    return { kind: "close-cloud-agent" };
  }

  const sidePanelDocked = input.editorPanelVisible || input.changesOpen;
  const shouldCloseSidePanel =
    sidePanelDocked &&
    (input.focusedRegion === "side-panel" ||
      input.sidePanelMaximized ||
      (input.focusedRegion === null && input.lastActiveRegion === "side-panel"));

  if (shouldCloseSidePanel) {
    if (input.editorPanelVisible) {
      const targetPath = input.activeEditorPath ?? input.firstEditorTabPath;
      if (targetPath) {
        return { kind: "close-editor-tab", path: targetPath };
      }
      return { kind: "close-editor-panel" };
    }
    if (input.changesOpen) {
      return { kind: "close-changes-panel" };
    }
  }

  if (input.activeThreadId) {
    return { kind: "close-thread", threadId: input.activeThreadId };
  }

  return { kind: "noop" };
}
