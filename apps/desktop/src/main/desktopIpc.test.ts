import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createTrustedIpc,
  DesktopIpcUntrustedSenderError,
  isTrustedSender,
  isTrustedSenderFrameUrl,
  registerWindowChromeIpc,
  type ChromeControllableWindow,
  type IpcEventLike,
  type IpcMainLike,
  type IpcSenderFrameLike,
  type TrustedSenderOptions,
} from "./desktopIpc.ts";
import { DESKTOP_CHROME_IPC_CHANNELS } from "./windowChromeMath.ts";

const RENDERER_DIR = "/Applications/OpenAgents.app/Contents/Resources/app.asar/dist/renderer";
const RENDERER_INDEX_URL = pathToFileURL(`${RENDERER_DIR}/index.html`).toString();

function createMockIpcMain() {
  const handlers = new Map<string, (event: any, ...args: any[]) => unknown>();
  const listeners = new Map<string, Set<(event: any, ...args: any[]) => void>>();

  const ipcMain: IpcMainLike = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
    on(channel, listener) {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(listener);
      return ipcMain;
    },
    removeListener(channel, listener) {
      listeners.get(channel)?.delete(listener);
      return ipcMain;
    },
  };

  return {
    ipcMain,
    handlers,
    listeners,
    invoke(channel: string, event: IpcEventLike, ...args: unknown[]) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler for ${channel}`);
      return fn(event, ...args);
    },
    emit(channel: string, event: IpcEventLike, ...args: unknown[]) {
      for (const fn of listeners.get(channel) ?? []) {
        fn(event, ...args);
      }
    },
  };
}

function makeEvent(overrides?: {
  senderId?: number;
  destroyed?: boolean;
  frameUrl?: string;
  frameParent?: unknown | null;
  differentMainFrame?: boolean;
  missingFrame?: boolean;
}): IpcEventLike {
  const frame: IpcSenderFrameLike = {
    url: overrides?.frameUrl ?? RENDERER_INDEX_URL,
    parent: overrides?.frameParent ?? null,
  };
  const mainFrame: IpcSenderFrameLike = overrides?.differentMainFrame
    ? { url: RENDERER_INDEX_URL, parent: null }
    : frame;
  return {
    sender: {
      id: overrides?.senderId ?? 1,
      isDestroyed: () => Boolean(overrides?.destroyed),
      mainFrame,
    },
    senderFrame: overrides?.missingFrame ? null : frame,
  };
}

describe("isTrustedSenderFrameUrl", () => {
  it("allows file:// URLs strictly confined within rendererDir", () => {
    expect(isTrustedSenderFrameUrl(RENDERER_INDEX_URL, { rendererDir: RENDERER_DIR })).toBe(true);
    expect(
      isTrustedSenderFrameUrl(
        pathToFileURL(`${RENDERER_DIR}/sub/view.html`).toString(),
        { rendererDir: RENDERER_DIR },
      ),
    ).toBe(true);
  });

  it("blocks file:// path escapes, prefix collisions, and arbitrary protocols", () => {
    const policy = { rendererDir: RENDERER_DIR };
    expect(isTrustedSenderFrameUrl("file:///etc/passwd", policy)).toBe(false);
    expect(
      isTrustedSenderFrameUrl(
        pathToFileURL(`${RENDERER_DIR}-evil/index.html`).toString(),
        policy,
      ),
    ).toBe(false);
    expect(
      isTrustedSenderFrameUrl(
        pathToFileURL(`${RENDERER_DIR}/../main/index.cjs`).toString(),
        policy,
      ),
    ).toBe(false);
    expect(isTrustedSenderFrameUrl("https://evil.example/app", policy)).toBe(false);
    expect(isTrustedSenderFrameUrl("about:blank", policy)).toBe(false);
    expect(isTrustedSenderFrameUrl("data:text/html,<h1>hi</h1>", policy)).toBe(false);
    expect(isTrustedSenderFrameUrl("", policy)).toBe(false);
  });

  it("allows packaged oa-app://renderer origin and blocks other oa-app hosts", () => {
    const policy = { rendererDir: RENDERER_DIR };
    expect(isTrustedSenderFrameUrl("oa-app://renderer/index.html", policy)).toBe(true);
    expect(isTrustedSenderFrameUrl("oa-app://renderer/thread/1", policy)).toBe(true);
    expect(isTrustedSenderFrameUrl("oa-app://evil/index.html", policy)).toBe(false);
  });

  it("allows exact origin matches against devUrl when configured", () => {
    const policy = {
      devUrl: "http://127.0.0.1:5173",
      rendererDir: RENDERER_DIR,
    };
    expect(isTrustedSenderFrameUrl("http://127.0.0.1:5173/", policy)).toBe(true);
    expect(isTrustedSenderFrameUrl("http://127.0.0.1:5173/thread/123", policy)).toBe(true);
    expect(isTrustedSenderFrameUrl("http://127.0.0.1:5174/", policy)).toBe(false);
    expect(isTrustedSenderFrameUrl("http://localhost:5173/", policy)).toBe(false);
  });
});

describe("verifyTrustedSender / createTrustedIpc", () => {
  const baseOptions = (onRejected?: (ch: string, r: string) => void): TrustedSenderOptions => ({
    isTrustedWebContents: (sender) => sender.id === 1 || sender.id === 2,
    frameUrlPolicy: { rendererDir: RENDERER_DIR },
    onRejected,
  });

  it("allows trusted app window top-level frames", () => {
    expect(isTrustedSender(makeEvent({ senderId: 1 }), baseOptions())).toBe(true);
    expect(isTrustedSender(makeEvent({ senderId: 2 }), baseOptions())).toBe(true);
  });

  it("rejects untrusted webContents, destroyed senders, iframes, and external URLs", () => {
    const opts = baseOptions();
    expect(isTrustedSender(makeEvent({ senderId: 99 }), opts)).toBe(false);
    expect(isTrustedSender(makeEvent({ destroyed: true }), opts)).toBe(false);
    expect(isTrustedSender(makeEvent({ frameParent: {} }), opts)).toBe(false);
    expect(isTrustedSender(makeEvent({ differentMainFrame: true }), opts)).toBe(false);
    expect(isTrustedSender(makeEvent({ missingFrame: true }), opts)).toBe(false);
    expect(
      isTrustedSender(makeEvent({ frameUrl: "https://attacker.example/" }), opts),
    ).toBe(false);
  });

  it("throws DesktopIpcUntrustedSenderError for untrusted handle() calls", () => {
    const mock = createMockIpcMain();
    const onRejected = vi.fn();
    const ipc = createTrustedIpc(mock.ipcMain, baseOptions(onRejected));
    const handler = vi.fn(() => "secret-result");
    ipc.handle("oa:desktop:getRuntimeInfo", handler);

    expect(mock.invoke("oa:desktop:getRuntimeInfo", makeEvent({ senderId: 1 }))).toBe(
      "secret-result",
    );
    expect(handler).toHaveBeenCalledTimes(1);

    expect(() =>
      mock.invoke("oa:desktop:getRuntimeInfo", makeEvent({ senderId: 999 })),
    ).toThrow(DesktopIpcUntrustedSenderError);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(onRejected).toHaveBeenCalledWith(
      "oa:desktop:getRuntimeInfo",
      expect.stringContaining("not a trusted app window"),
    );
  });

  it("drops untrusted on() calls and returns fallback for untrusted onSync() calls", () => {
    const mock = createMockIpcMain();
    const onRejected = vi.fn();
    const ipc = createTrustedIpc(mock.ipcMain, baseOptions(onRejected));

    const asyncListener = vi.fn();
    const syncListener = vi.fn((event: IpcEventLike) => {
      event.returnValue = "super-secret-value";
    });

    ipc.on("oa:bridge:openUrl", asyncListener);
    ipc.onSync("oa:bridge:getSecureItem", syncListener, undefined);

    // Trusted calls succeed
    const trustedSyncEvent = makeEvent({ senderId: 1 });
    mock.emit("oa:bridge:getSecureItem", trustedSyncEvent, "api.key");
    expect(trustedSyncEvent.returnValue).toBe("super-secret-value");
    mock.emit("oa:bridge:openUrl", makeEvent({ senderId: 1 }), "https://openagents.com");
    expect(asyncListener).toHaveBeenCalledTimes(1);

    // Untrusted iframe call is blocked and sets returnValue = undefined
    const iframeEvent = makeEvent({ senderId: 1, frameParent: {} });
    iframeEvent.returnValue = "stale";
    mock.emit("oa:bridge:getSecureItem", iframeEvent, "api.key");
    expect(iframeEvent.returnValue).toBeUndefined();
    expect(syncListener).toHaveBeenCalledTimes(1);

    // Untrusted guest webContents call is dropped
    mock.emit("oa:bridge:openUrl", makeEvent({ senderId: 42 }), "https://evil.example");
    expect(asyncListener).toHaveBeenCalledTimes(1);
    expect(onRejected).toHaveBeenCalledTimes(2);
  });

  it("cleans up all registered handlers and listeners on dispose()", () => {
    const mock = createMockIpcMain();
    const ipc = createTrustedIpc(mock.ipcMain, baseOptions());
    ipc.handle("ch:h", () => 1);
    ipc.on("ch:o", () => {});
    ipc.onSync("ch:s", () => {});

    expect(mock.handlers.size).toBe(1);
    expect(mock.listeners.get("ch:o")?.size).toBe(1);
    expect(mock.listeners.get("ch:s")?.size).toBe(1);

    ipc.dispose();

    expect(mock.handlers.size).toBe(0);
    expect(mock.listeners.get("ch:o")?.size).toBe(0);
    expect(mock.listeners.get("ch:s")?.size).toBe(0);
  });
});

describe("registerWindowChromeIpc", () => {
  const baseOptions = (): TrustedSenderOptions => ({
    isTrustedWebContents: (sender) => sender.id === 1,
    frameUrlPolicy: { rendererDir: RENDERER_DIR },
  });

  function makeMockWindow(initial?: {
    maximized?: boolean;
    destroyed?: boolean;
    zoomFactor?: number;
  }) {
    let maximized = Boolean(initial?.maximized);
    const setWindowButtonPosition = vi.fn();
    const minimize = vi.fn();
    const maximize = vi.fn(() => {
      maximized = true;
    });
    const unmaximize = vi.fn(() => {
      maximized = false;
    });

    const win: ChromeControllableWindow = {
      isDestroyed: () => Boolean(initial?.destroyed),
      isMaximized: () => maximized,
      minimize,
      maximize,
      unmaximize,
      setWindowButtonPosition,
      webContents: {
        getZoomFactor: () => initial?.zoomFactor ?? 1,
      },
    };

    return { win, setWindowButtonPosition, minimize, maximize, unmaximize };
  }

  it("validates payload, updates macOS traffic-light position, and returns { y, safeZoneX }", () => {
    const mock = createMockIpcMain();
    const ipc = createTrustedIpc(mock.ipcMain, baseOptions());
    const { win, setWindowButtonPosition } = makeMockWindow({ zoomFactor: 1.25 });

    registerWindowChromeIpc(ipc, {
      resolveWindow: () => win,
      platform: "darwin",
    });

    const res = mock.invoke(
      DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition,
      makeEvent({ senderId: 1 }),
      { x: 14, headerHeight: 40, marginTop: 0, zoomFactor: 1.25 },
    );

    expect(res).toEqual({ y: 18, safeZoneX: 62.4 });
    expect(setWindowButtonPosition).toHaveBeenCalledWith({ x: 14, y: 18 });

    // Rejects invalid / out-of-bounds payloads
    expect(() =>
      mock.invoke(
        DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition,
        makeEvent({ senderId: 1 }),
        { x: -10, headerHeight: 40, marginTop: 0, zoomFactor: 1 },
      ),
    ).toThrow(RangeError);

    expect(() =>
      mock.invoke(
        DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition,
        makeEvent({ senderId: 1 }),
        { x: 14, headerHeight: 40, marginTop: 0, zoomFactor: Number.POSITIVE_INFINITY },
      ),
    ).toThrow(RangeError);

    // Rejects untrusted sender
    expect(() =>
      mock.invoke(
        DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition,
        makeEvent({ senderId: 999 }),
        { x: 14, headerHeight: 40, marginTop: 0, zoomFactor: 1 },
      ),
    ).toThrow(DesktopIpcUntrustedSenderError);
  });

  it("skips setWindowButtonPosition on non-macOS platforms while returning { y, safeZoneX }", () => {
    const mock = createMockIpcMain();
    const ipc = createTrustedIpc(mock.ipcMain, baseOptions());
    const { win, setWindowButtonPosition } = makeMockWindow();

    registerWindowChromeIpc(ipc, {
      resolveWindow: () => win,
      platform: "linux",
    });

    const res = mock.invoke(
      DESKTOP_CHROME_IPC_CHANNELS.updateTrafficLightPosition,
      makeEvent({ senderId: 1 }),
      { x: 14, headerHeight: 40, marginTop: 0, zoomFactor: 1 },
    );

    expect(res).toEqual({ y: 13, safeZoneX: 78 });
    expect(setWindowButtonPosition).not.toHaveBeenCalled();
  });

  it("handles window:titlebarDoubleClick according to macOS AppleActionOnDoubleClick", () => {
    const mock = createMockIpcMain();
    const ipc = createTrustedIpc(mock.ipcMain, baseOptions());
    const { win, minimize, maximize, unmaximize } = makeMockWindow({ maximized: false });

    let macPref = "Minimize";
    registerWindowChromeIpc(ipc, {
      resolveWindow: () => win,
      platform: "darwin",
      getMacDoubleClickAction: () => macPref,
    });

    expect(
      mock.invoke(DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick, makeEvent({ senderId: 1 })),
    ).toEqual({ action: "minimize" });
    expect(minimize).toHaveBeenCalledTimes(1);

    macPref = "Maximize";
    expect(
      mock.invoke(DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick, makeEvent({ senderId: 1 })),
    ).toEqual({ action: "maximize" });
    expect(maximize).toHaveBeenCalledTimes(1);

    expect(
      mock.invoke(DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick, makeEvent({ senderId: 1 })),
    ).toEqual({ action: "unmaximize" });
    expect(unmaximize).toHaveBeenCalledTimes(1);

    macPref = "None";
    expect(
      mock.invoke(DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick, makeEvent({ senderId: 1 })),
    ).toEqual({ action: "none" });
    expect(minimize).toHaveBeenCalledTimes(1);
    expect(maximize).toHaveBeenCalledTimes(1);
    expect(unmaximize).toHaveBeenCalledTimes(1);

    // Rejects untrusted sender
    expect(() =>
      mock.invoke(DESKTOP_CHROME_IPC_CHANNELS.titlebarDoubleClick, makeEvent({ senderId: 999 })),
    ).toThrow(DesktopIpcUntrustedSenderError);
  });
});
