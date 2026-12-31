import type { DesktopMenuCommand } from "@openagentsinc/app-contracts";
import type { MenuItemConstructorOptions } from "electron";

export interface BuildApplicationMenuOptions {
  readonly isMac: boolean;
  readonly appName: string;
  readonly sendMenuCommand: (command: DesktopMenuCommand) => void;
  readonly onNewWindow: () => void;
}

/**
 * Builds the Electron application menu template.
 *
 * Intentionally binds `CmdOrCtrl+W` to the renderer-handled `"close-active"` command
 * (never `{ role: "close" }`), so pressing ⌘W closes the active right-hand pane/tab
 * or active thread without ever closing the application window.
 */
export function buildApplicationMenuTemplate({
  isMac,
  appName,
  sendMenuCommand,
  onNewWindow,
}: BuildApplicationMenuOptions): MenuItemConstructorOptions[] {
  return [
    ...(isMac
      ? [
          {
            label: appName,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              {
                label: "Settings…",
                accelerator: "CmdOrCtrl+,",
                click: () => sendMenuCommand("open-settings"),
              },
              {
                label: "Check for Updates…",
                click: () => sendMenuCommand("check-updates"),
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Chat",
          accelerator: "CmdOrCtrl+N",
          click: () => sendMenuCommand("new-chat"),
        },
        {
          label: "New Window",
          accelerator: "CmdOrCtrl+Shift+N",
          click: () => {
            onNewWindow();
          },
        },
        { type: "separator" },
        {
          label: "Add Project…",
          click: () => sendMenuCommand("add-project"),
        },
        {
          label: "Import Antigravity Conversations…",
          click: () => sendMenuCommand("import-antigravity"),
        },
        { type: "separator" },
        {
          label: "Close Pane or Thread",
          accelerator: "CmdOrCtrl+W",
          click: () => sendMenuCommand("close-active"),
        },
        ...(isMac ? [] : [{ type: "separator" as const }, { role: "quit" as const }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Find in Thread…",
          accelerator: "CmdOrCtrl+F",
          click: () => sendMenuCommand("find-in-thread"),
        },
        {
          label: "Command Palette…",
          accelerator: "CmdOrCtrl+K",
          click: () => sendMenuCommand("open-search"),
        },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Toggle Sidebar",
          accelerator: "CmdOrCtrl+\\",
          click: () => sendMenuCommand("toggle-sidebar"),
        },
        {
          label: "Toggle Changes Drawer",
          accelerator: "CmdOrCtrl+Shift+D",
          click: () => sendMenuCommand("toggle-changes"),
        },
        { type: "separator" },
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac ? [{ type: "separator" as const }, { role: "front" as const }] : []),
      ],
    },
  ];
}
