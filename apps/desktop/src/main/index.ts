import path from "node:path";
import type { DesktopMenuCommand } from "@openagentsinc/app-contracts";
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import { registerBridgeIpc } from "./bridgeIpc.ts";
import {
  attachChildProcessCrashGuard,
  attachRendererCrashRecovery,
  CrashLogStore,
  installProcessCrashGuards,
  RendererRecoveryCircuitBreaker,
} from "./crashRecovery.ts";
import { validateExternalUrl } from "./urlGuard.ts";
import {
  computeTrafficLightSafeZoneX,
  computeTrafficLightY,
  DEFAULT_DESKTOP_BACKGROUND_COLOR,
  DEFAULT_DESKTOP_THEME_PRESET,
  DEFAULT_HEADER_HEIGHT,
  DEFAULT_TRAFFIC_LIGHT_X,
  DESKTOP_CHROME_IPC_CHANNELS,
  serializeDesktopBootState,
  type DesktopNativeThemeSnapshot,
} from "./windowChromeMath.ts";
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  WindowStateStore,
} from "./windowState.ts";

app.setName("OpenAgents");
// Prevent Chromium's OSCrypt from prompting macOS Keychain ("OpenAgents Safe Storage") on launch
// when running unpackaged / ad-hoc-signed local builds.
if (!app.isPackaged) {
  app.commandLine.appendSwitch("use-mock-keychain");
}

const crashLog = new CrashLogStore({
  logFilePath: () => path.join(app.getPath("userData"), "logs", "crash-recovery.jsonl"),
  onConsoleError: (line) => console.error(line),
});
installProcessCrashGuards(crashLog);
attachChildProcessCrashGuard(app, crashLog);
const rendererCircuitBreaker = new RendererRecoveryCircuitBreaker();

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
const trustedWebContentsIds = new Set<number>();

let windowStateStore: WindowStateStore | null = null;

function getWindowStateStore(): WindowStateStore {
  if (!windowStateStore) {
    windowStateStore = new WindowStateStore({
      filePath: path.join(app.getPath("userData"), "window-state.json"),
    });
  }
  return windowStateStore;
}

function resolveDesktopResource(filename: string): string {
  return path.join(__dirname, "../../resources", filename);
}

function readShouldDifferentiateWithoutColor(): boolean {
  const extendedTheme = nativeTheme as typeof nativeTheme & {
    readonly shouldDifferentiateWithoutColor?: boolean;
  };
  if (typeof extendedTheme.shouldDifferentiateWithoutColor === "boolean") {
    return extendedTheme.shouldDifferentiateWithoutColor;
  }
  if (process.platform === "darwin") {
    try {
      return Boolean(systemPreferences.getUserDefault("differentiateWithoutColor", "boolean"));
    } catch {
      return false;
    }
  }
  return false;
}

function getNativeThemeSnapshot(): DesktopNativeThemeSnapshot {
  return {
    shouldUseHighContrastColors: Boolean(nativeTheme.shouldUseHighContrastColors),
    shouldDifferentiateWithoutColor: readShouldDifferentiateWithoutColor(),
    shouldUseDarkColors: Boolean(nativeTheme.shouldUseDarkColors),
  };
}

function handleNativeThemeUpdated(): void {
  const snapshot = getNativeThemeSnapshot();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(DESKTOP_CHROME_IPC_CHANNELS.nativeThemeChanged, snapshot);
    }
  }
}

function sendMenuCommand(command: DesktopMenuCommand): void {
  const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
  if (!target || target.isDestroyed()) return;
  target.show();
  target.focus();
  target.webContents.send("oa:menu:command", command);
}

function setupApplicationMenu(): void {
  const isMac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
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
            createMainWindow(true);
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
        isMac ? { role: "close" } : { role: "quit" },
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
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(offsetForSecondary = false): BrowserWindow {
  const windowIcon = nativeImage.createFromPath(resolveDesktopResource("icon.png"));
  const stateStore = getWindowStateStore();
  const saved = stateStore.resolve({
    displays: screen.getAllDisplays().map((d) => d.workArea),
    primaryDisplay: screen.getPrimaryDisplay().workArea,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    offset: offsetForSecondary ? { x: 28, y: 28 } : undefined,
  });
  const initialTrafficLightX = DEFAULT_TRAFFIC_LIGHT_X;
  const initialTrafficLightY = computeTrafficLightY({
    headerHeight: DEFAULT_HEADER_HEIGHT,
    marginTop: 0,
    zoomFactor: 1,
  });
  const initialSafeZoneX = computeTrafficLightSafeZoneX({
    x: initialTrafficLightX,
    zoomFactor: 1,
  });
  const bootStateArg = serializeDesktopBootState({
    ...getNativeThemeSnapshot(),
    backgroundColor: DEFAULT_DESKTOP_BACKGROUND_COLOR,
    themePreset: DEFAULT_DESKTOP_THEME_PRESET,
    trafficLightSafeZoneX: initialSafeZoneX,
  });

  const win = new BrowserWindow({
    x: saved.x,
    y: saved.y,
    width: saved.width,
    height: saved.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    backgroundColor: DEFAULT_DESKTOP_BACKGROUND_COLOR,
    title: "OpenAgents",
    icon: windowIcon.isEmpty() ? undefined : windowIcon,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    trafficLightPosition:
      process.platform === "darwin"
        ? { x: initialTrafficLightX, y: initialTrafficLightY }
        : undefined,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      additionalArguments: [bootStateArg],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  });

  const webContentsId = win.webContents.id;
  trustedWebContentsIds.add(webContentsId);

  if (saved.isMaximized && !offsetForSecondary) {
    win.maximize();
  }

  stateStore.attachWindow(win);

  // Hardened navigation policy: block arbitrary external origins inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = validateExternalUrl(url);
    if (safe) {
      void shell.openExternal(safe.toString());
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const devUrl = process.env.OPENAGENTS_DESKTOP_DEV_URL;
    const isDevTarget = devUrl && url.startsWith(devUrl);
    const isPackagedFile = url.startsWith("file://");
    if (!isDevTarget && !isPackagedFile) {
      event.preventDefault();
      const safe = validateExternalUrl(url);
      if (safe) {
        void shell.openExternal(safe.toString());
      }
    }
  });

  attachRendererCrashRecovery(win, {
    crashLog,
    circuitBreaker: rendererCircuitBreaker,
  });

  win.on("focus", () => {
    win.webContents.send("oa:lifecycle:foreground");
  });

  win.on("blur", () => {
    win.webContents.send("oa:lifecycle:background");
  });

  win.on("closed", () => {
    trustedWebContentsIds.delete(webContentsId);
    if (mainWindow === win) {
      mainWindow = BrowserWindow.getAllWindows()[0] ?? null;
    }
  });

  const devUrl = process.env.OPENAGENTS_DESKTOP_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, "../renderer/index.html"));
  }

  return win;
}

function setupTray(): void {
  if (tray) return;
  const trayImg = nativeImage.createFromPath(resolveDesktopResource("trayTemplate.png"));
  if (!trayImg.isEmpty()) {
    trayImg.setTemplateImage(true);
  }
  tray = new Tray(trayImg);
  if (trayImg.isEmpty()) {
    tray.setTitle("OA");
  }
  tray.setToolTip("OpenAgents Desktop");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: "Show OpenAgents",
        click: () => {
          if (!mainWindow) {
            mainWindow = createMainWindow();
          }
          mainWindow.show();
          mainWindow.focus();
        },
      },
      {
        label: "New Window",
        click: () => {
          createMainWindow(true);
        },
      },
      { type: "separator" },
      { label: "Quit OpenAgents", role: "quit" },
    ]),
  );
}

app.whenReady().then(() => {
  if (process.platform === "darwin" && app.dock) {
    const dockIcon = nativeImage.createFromPath(resolveDesktopResource("icon-macos.png"));
    if (!dockIcon.isEmpty()) {
      app.dock.setIcon(dockIcon);
    }
  }
  setupApplicationMenu();
  nativeTheme.on("updated", handleNativeThemeUpdated);
  registerBridgeIpc({
    getMainWindow: () => BrowserWindow.getFocusedWindow() ?? mainWindow,
    isTrustedWebContents: (sender) => trustedWebContentsIds.has(sender.id),
    rendererDir: path.resolve(__dirname, "../renderer"),
    openNewWindow: () => {
      createMainWindow(true);
    },
  });
  mainWindow = createMainWindow();
  if (process.platform === "darwin") {
    setupTray();
  }

  globalShortcut.register("CommandOrControl+Shift+O", () => {
    if (!mainWindow) {
      mainWindow = createMainWindow();
    } else if (mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    } else {
      mainWindow?.show();
    }
  });
});

app.on("will-quit", () => {
  nativeTheme.removeListener("updated", handleNativeThemeUpdated);
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
