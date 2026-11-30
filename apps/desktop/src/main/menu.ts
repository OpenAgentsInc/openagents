// Firm reason: 6 (Electron native application menu definition — Electron Menu API exists only in JS/TS).
import { app, Menu, type MenuItemConstructorOptions } from "electron"

export interface DesktopMenuActions {
  readonly newChat: () => void
  readonly toggleSidebar: () => void
  readonly pickFolder: () => void
  readonly checkForUpdates: () => void
  readonly logout: () => void
}

export function installApplicationMenu(actions: DesktopMenuActions): void {
  const isMac = process.platform === "darwin"
  const template: Array<MenuItemConstructorOptions> = []

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Check for Updates…", click: () => actions.checkForUpdates() },
        { label: "Log Out", click: () => actions.logout() },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" }
      ]
    })
  }

  template.push(
    {
      label: "File",
      submenu: [
        { label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => actions.newChat() },
        { label: "Choose Working Folder…", accelerator: "CmdOrCtrl+O", click: () => actions.pickFolder() },
        { type: "separator" },
        ...(!isMac
          ? [
              { label: "Check for Updates…", click: () => actions.checkForUpdates() },
              { label: "Log Out", click: () => actions.logout() },
              { type: "separator" as const },
              { role: "quit" as const }
            ]
          : [{ role: "close" as const }])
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
        ...(isMac ? [{ role: "pasteAndMatchStyle" as const }] : []),
        { role: "selectAll" }
      ]
    },
    {
      label: "View",
      submenu: [
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: () => actions.toggleSidebar() },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(!app.isPackaged ? [{ type: "separator" as const }, { role: "toggleDevTools" as const }] : [])
      ]
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac ? [{ type: "separator" as const }, { role: "front" as const }] : [{ role: "close" as const }])
      ]
    }
  )

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
