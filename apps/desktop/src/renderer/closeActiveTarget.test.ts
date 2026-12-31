import { describe, expect, it } from "vitest";
import {
  detectFocusedPaneRegion,
  resolveCloseActiveAction,
  type ResolveCloseActiveInput,
} from "./closeActiveTarget.ts";

function baseInput(overrides: Partial<ResolveCloseActiveInput> = {}): ResolveCloseActiveInput {
  return {
    commandPaletteOpen: false,
    showImportModal: false,
    settingsOpen: false,
    activeCloudAgentId: null,
    editorPanelVisible: false,
    activeEditorPath: null,
    firstEditorTabPath: null,
    changesOpen: false,
    sidePanelMaximized: false,
    focusedRegion: null,
    lastActiveRegion: "thread",
    activeThreadId: "thread-1",
    ...overrides,
  };
}

describe("detectFocusedPaneRegion", () => {
  it("returns side-panel when focus is inside [data-side-panel-body='true']", () => {
    const el = {
      closest: (selector: string) => (selector === '[data-side-panel-body="true"]' ? {} : null),
    };
    expect(detectFocusedPaneRegion(el as unknown as Element)).toBe("side-panel");
  });

  it("returns thread when focus is inside [data-main-content-body='true']", () => {
    const el = {
      closest: (selector: string) => (selector === '[data-main-content-body="true"]' ? {} : null),
    };
    expect(detectFocusedPaneRegion(el as unknown as Element)).toBe("thread");
  });

  it("returns null for body/null focus", () => {
    expect(detectFocusedPaneRegion(null)).toBeNull();
    expect(
      detectFocusedPaneRegion({ closest: () => null } as unknown as Element),
    ).toBeNull();
  });
});

describe("resolveCloseActiveAction", () => {
  it("closes the active file editor tab when focused inside the right-hand file editor", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          editorPanelVisible: true,
          activeEditorPath: "/repo/src/index.ts",
          firstEditorTabPath: "/repo/README.md",
          focusedRegion: "side-panel",
          lastActiveRegion: "side-panel",
        }),
      ),
    ).toEqual({ kind: "close-editor-tab", path: "/repo/src/index.ts" });
  });

  it("closes the right-hand file editor when focus fell back to body after interacting with the editor", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          editorPanelVisible: true,
          activeEditorPath: "/repo/README.md",
          firstEditorTabPath: "/repo/README.md",
          focusedRegion: null,
          lastActiveRegion: "side-panel",
        }),
      ),
    ).toEqual({ kind: "close-editor-tab", path: "/repo/README.md" });
  });

  it("closes the right-hand file editor when maximized even if focus is not inside it", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          editorPanelVisible: true,
          activeEditorPath: "/repo/src/app.ts",
          firstEditorTabPath: "/repo/src/app.ts",
          sidePanelMaximized: true,
          focusedRegion: null,
          lastActiveRegion: "thread",
        }),
      ),
    ).toEqual({ kind: "close-editor-tab", path: "/repo/src/app.ts" });
  });

  it("closes the right-hand Changes drawer when active", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          changesOpen: true,
          focusedRegion: "side-panel",
          lastActiveRegion: "side-panel",
        }),
      ),
    ).toEqual({ kind: "close-changes-panel" });
  });

  it("closes the thread when focused in the thread even if a right-hand pane is docked open", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          editorPanelVisible: true,
          activeEditorPath: "/repo/src/index.ts",
          firstEditorTabPath: "/repo/src/index.ts",
          focusedRegion: "thread",
          lastActiveRegion: "side-panel",
          activeThreadId: "thread-42",
        }),
      ),
    ).toEqual({ kind: "close-thread", threadId: "thread-42" });
  });

  it("closes the active thread when no right-hand pane is open", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          activeThreadId: "thread-9",
        }),
      ),
    ).toEqual({ kind: "close-thread", threadId: "thread-9" });
  });

  it("dismisses modals, settings, and cloud agent views before panes or threads", () => {
    expect(resolveCloseActiveAction(baseInput({ commandPaletteOpen: true }))).toEqual({
      kind: "close-command-palette",
    });
    expect(resolveCloseActiveAction(baseInput({ showImportModal: true }))).toEqual({
      kind: "close-import-modal",
    });
    expect(resolveCloseActiveAction(baseInput({ settingsOpen: true }))).toEqual({
      kind: "close-settings",
    });
    expect(resolveCloseActiveAction(baseInput({ activeCloudAgentId: "cloud-1" }))).toEqual({
      kind: "close-cloud-agent",
    });
  });

  it("returns noop when nothing is open to close (never closes the application window)", () => {
    expect(
      resolveCloseActiveAction(
        baseInput({
          activeThreadId: null,
        }),
      ),
    ).toEqual({ kind: "noop" });
  });
});
