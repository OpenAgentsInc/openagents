// Firm reason: 6 (Electron native application menu modeled on OpenCode packages/desktop/src/main/native/menu.ts).
import { app, Menu, shell, type MenuItemConstructorOptions } from "electron"

export interface DesktopMenuCallbacks {
  readonly newChat: () => void
  readonly newWindow: () => void
  readonly chooseModel: () => void
  readonly openSettings: () => void
  readonly openBtw: () => void
  readonly toggleSidebar: () => void
  readonly toggleInferenceHud: () => void
  readonly popOutInferenceHud?: (() => void) | undefined
  readonly togglePanel: () => void
  readonly openPanelTab: (tab: "files" | "review" | "terminal" | "context") => void
  readonly openCommandPalette: () => void
  readonly pickFolder: () => void
  readonly revealFolder: () => void
  readonly exportDiagnostics: () => void
  readonly checkForUpdates: () => void
  readonly logout: () => void
}

// Parked OpenCode IDE menu entries; mirrors `ENABLE_IDE_WORKBENCH_UI` in DesktopIdeWorkbench.ts.
const ENABLE_IDE_WORKBENCH_MENU = false

export function installApplicationMenu(callbacks: DesktopMenuCallbacks): void {
  const isMac = process.platform === "darwin"

  const template: Array<MenuItemConstructorOptions> = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              {
                label: "Settings…",
                accelerator: "CmdOrCtrl+,",
                click: () => callbacks.openSettings()
              },
              {
                label: "Check for Updates…",
                click: () => callbacks.checkForUpdates()
              },
              {
                label: "Export Diagnostics…",
                click: () => callbacks.exportDiagnostics()
              },
              { type: "separator" as const },
              {
                label: "Sign Out",
                click: () => callbacks.logout()
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const }
            ]
          }
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Chat",
          accelerator: "CmdOrCtrl+N",
          click: () => callbacks.newChat()
        },
        {
          label: "New Window",
          accelerator: "CmdOrCtrl+Shift+N",
          click: () => callbacks.newWindow()
        },
        ...(ENABLE_IDE_WORKBENCH_MENU
          ? [
              {
                label: "Quick Side Question (/btw)…",
                accelerator: "CmdOrCtrl+Shift+K",
                click: () => callbacks.openBtw()
              }
            ]
          : []),
        {
          label: "Open Folder…",
          accelerator: "CmdOrCtrl+O",
          click: () => callbacks.pickFolder()
        },
        {
          label: isMac ? "Reveal Workspace in Finder" : "Open Workspace Folder",
          accelerator: "CmdOrCtrl+Shift+R",
          click: () => callbacks.revealFolder()
        },
        { type: "separator" },
        {
          label: "Export Diagnostics…",
          click: () => callbacks.exportDiagnostics()
        },
        { type: "separator" },
        ...(isMac
          ? [{ role: "close" as const }]
          : [
              { label: "Check for Updates…", click: () => callbacks.checkForUpdates() },
              { label: "Sign Out", click: () => callbacks.logout() },
              { type: "separator" as const },
              { role: "quit" as const }
            ])
      ]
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
        ...(isMac
          ? [{ role: "pasteAndMatchStyle" as const }, { role: "delete" as const }, { role: "selectAll" as const }]
          : [{ role: "delete" as const }, { type: "separator" as const }, { role: "selectAll" as const }])
      ]
    },
    {
      label: "View",
      submenu: [
        ...(ENABLE_IDE_WORKBENCH_MENU
          ? [
              {
                label: "Command Palette…",
                accelerator: "CmdOrCtrl+K",
                click: () => callbacks.openCommandPalette()
              },
              { type: "separator" as const }
            ]
          : []),
        {
          label: "Choose Model…",
          accelerator: "CmdOrCtrl+'",
          click: () => callbacks.chooseModel()
        },
        {
          label: "Toggle Sidebar",
          accelerator: "CmdOrCtrl+B",
          click: () => callbacks.toggleSidebar()
        },
        {
          label: "Toggle 3D Inference HUD",
          accelerator: "CmdOrCtrl+Shift+I",
          click: () => callbacks.toggleInferenceHud()
        },
        {
          label: "Pop Out 3D Inference HUD",
          accelerator: "CmdOrCtrl+Shift+Alt+I",
          click: () => callbacks.popOutInferenceHud?.()
        },
        ...(ENABLE_IDE_WORKBENCH_MENU
          ? [
              {
                label: "Toggle Workspace Panel",
                accelerator: "CmdOrCtrl+J",
                click: () => callbacks.togglePanel()
              },
              { type: "separator" as const },
              {
                label: "Files",
                accelerator: "CmdOrCtrl+1",
                click: () => callbacks.openPanelTab("files")
              },
              {
                label: "Review & Git Diff",
                accelerator: "CmdOrCtrl+2",
                click: () => callbacks.openPanelTab("review")
              },
              {
                label: "Terminal",
                accelerator: "CmdOrCtrl+3",
                click: () => callbacks.openPanelTab("terminal")
              },
              {
                label: "Context & Usage",
                accelerator: "CmdOrCtrl+4",
                click: () => callbacks.openPanelTab("context")
              }
            ]
          : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools", ...(isMac ? {} : { accelerator: "F12" }) },
        { type: "separator" },
        { role: "togglefullscreen" }
      ]
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac ? [{ type: "separator" as const }, { role: "front" as const }] : [{ role: "close" as const }])
      ]
    },
    {
      label: "Help",
      submenu: [
        {
          label: "OpenAgents Website",
          click: () => void shell.openExternal("https://openagents.com")
        }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
