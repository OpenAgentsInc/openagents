import fs from "node:fs/promises";
import path from "node:path";
import type { DesktopMenuCommand } from "@openagentsinc/app-contracts";
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  protocol,
  screen,
  shell,
  systemPreferences,
  Tray,
} from "electron";
import { buildApplicationMenuTemplate } from "./applicationMenu.ts";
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
// Prevent Chromium's OSCrypt from spamming macOS Keychain ("OpenAgents Safe Storage")
// password dialogs on launch or across signed/upgraded builds. Secrets are encrypted at
// rest via our fail-closed `0600` AES-256-GCM vault (`local-vault.key`) in `userData`.
if (process.platform === "darwin" || !app.isPackaged) {
  app.commandLine.appendSwitch("use-mock-keychain");
}

const PACKAGED_APP_SCHEME = "oa-app";
const PACKAGED_APP_HOST = "renderer";
const PACKAGED_APP_ORIGIN = `${PACKAGED_APP_SCHEME}://${PACKAGED_APP_HOST}`;
const PACKAGED_APP_INDEX_URL = `${PACKAGED_APP_ORIGIN}/index.html`;

protocol.registerSchemesAsPrivileged([
  {
    scheme: PACKAGED_APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

function registerPackagedRendererProtocol(rendererDir: string): void {
  const resolvedRoot = path.resolve(rendererDir);
  protocol.handle(PACKAGED_APP_SCHEME, async (request) => {
    try {
      const parsed = new URL(request.url);
      if (parsed.hostname !== PACKAGED_APP_HOST) {
        return new Response("Forbidden", { status: 403 });
      }
      const rawPath = decodeURIComponent(parsed.pathname || "/");
      const relRequest = rawPath === "/" || rawPath === "" ? "index.html" : rawPath.replace(/^\/+/, "");
      const targetPath = path.resolve(resolvedRoot, relRequest);
      const rel = path.relative(resolvedRoot, targetPath);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
        return new Response("Forbidden", { status: 403 });
      }
      const body = await fs.readFile(targetPath);
      const ext = path.extname(targetPath).toLowerCase();
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": STATIC_MIME_TYPES[ext] ?? "application/octet-stream",
        },
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return new Response("Not Found", { status: 404 });
      }
      return new Response("Internal Error", { status: 500 });
    }
  });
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
  const template = buildApplicationMenuTemplate({
    isMac: process.platform === "darwin",
    appName: app.name,
    sendMenuCommand,
    onNewWindow: () => {
      createMainWindow(true);
    },
  });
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
    const isPackagedOrigin = url.startsWith(`${PACKAGED_APP_ORIGIN}/`);
    if (!isDevTarget && !isPackagedOrigin) {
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
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("oa:lifecycle:foreground");
    }
  });

  win.on("blur", () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("oa:lifecycle:background");
    }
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
    void win.loadURL(PACKAGED_APP_INDEX_URL);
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
  const rendererDir = path.resolve(__dirname, "../renderer");
  registerPackagedRendererProtocol(rendererDir);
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
    rendererDir,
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
