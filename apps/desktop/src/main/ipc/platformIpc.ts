import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ContextMenuItemDescriptor,
  DesktopRuntimeInfo,
  LocalBridgeInfo,
  LocalServiceStatus,
} from "@openagentsinc/app-contracts";
import {
  app,
  type BrowserWindow,
  clipboard,
  dialog,
  Menu,
  type MenuItemConstructorOptions,
  shell,
} from "electron";
import type { AutopilotAuditLogStore } from "../autopilotAuditLog.ts";
import type { AutopilotNotificationGate } from "../autopilotPresence.ts";
import type { DesktopAutopilotRuntime } from "../autopilotRuntime.ts";
import type { createTrustedIpc } from "../desktopIpc.ts";
import type { DesktopDevMainReloader } from "../devMainReloader.ts";
import type { DesktopDocumentStore } from "../documentStore.ts";
import type { DesktopLocalBridgeServer } from "../localBridgeServer.ts";
import type { DesktopOpenTunnelManager } from "../openTunnelManager.ts";
import type { DesktopSecureStore } from "../secureStore.ts";
import { checkDesktopUpdates, resolveDesktopAppVersion } from "../updater.ts";
import { validateExternalUrl } from "../urlGuard.ts";

export type TrustedIpc = ReturnType<typeof createTrustedIpc>;

async function probeEndpoint(
  id: LocalServiceStatus["id"],
  label: string,
  url: string,
): Promise<LocalServiceStatus> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(url, { method: "GET", signal: controller.signal });
    return {
      id,
      label,
      url,
      reachable: res.status < 500,
      latencyMs: Date.now() - started,
      detail: `HTTP ${res.status}`,
    };
  } catch {
    return {
      id,
      label,
      url,
      reachable: false,
      latencyMs: null,
      detail: "Not running locally",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function discoverMacBonjourHosts(timeoutMs: number): Promise<string> {
  if (process.platform !== "darwin") {
    return "[]";
  }
  const boundedMs = Math.max(250, Math.min(timeoutMs || 900, 3000));
  return new Promise((resolve) => {
    const child = execFile(
      "dns-sd",
      ["-B", "_psionic._tcp", "local."],
      { timeout: boundedMs },
      (_err, stdout) => {
        const hosts: Array<{ name: string; domain: string; serviceType: string }> = [];
        for (const line of String(stdout ?? "").split("\n")) {
          const match = line.match(/\bAdd\b.*\b_psionic\._tcp\.?\s+(.+)$/);
          if (match && match[1]) {
            hosts.push({
              name: match[1].trim(),
              domain: "local.",
              serviceType: "_psionic._tcp",
            });
          }
        }
        resolve(JSON.stringify(hosts));
      },
    );
    setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore already-exited process.
      }
    }, boundedMs);
  });
}

export interface PlatformIpcDeps {
  readonly ipc: TrustedIpc;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly openNewWindow?: () => void;
  readonly secureStore: DesktopSecureStore;
  readonly documentStore: DesktopDocumentStore;
  readonly autopilotAuditLog: AutopilotAuditLogStore;
  readonly autopilotRuntime: DesktopAutopilotRuntime;
  readonly autopilotNotificationGate: AutopilotNotificationGate;
  readonly localBridge: DesktopLocalBridgeServer;
  readonly localBridgeReady: Promise<LocalBridgeInfo>;
  readonly openTunnelManager: DesktopOpenTunnelManager;
  readonly devMainReloader: DesktopDevMainReloader;
  readonly showDesktopNotification: (title: string, body: string) => void;
}

export function registerPlatformIpc(deps: PlatformIpcDeps): void {
  const {
    ipc,
    getMainWindow,
    openNewWindow,
    secureStore,
    documentStore,
    autopilotAuditLog,
    autopilotRuntime,
    autopilotNotificationGate,
    localBridge,
    localBridgeReady,
    openTunnelManager,
    devMainReloader,
    showDesktopNotification,
  } = deps;

  ipc.onSync("oa:bridge:deviceName", (event) => {
    event.returnValue = os.hostname();
  });

  ipc.onSync("oa:bridge:getSecureItem", (event, key: unknown) => {
    event.returnValue = typeof key === "string" ? secureStore.get(key) : undefined;
  });

  ipc.onSync(
    "oa:bridge:setSecureItem",
    (event, key: unknown, value: unknown) => {
      if (typeof key !== "string" || typeof value !== "string") {
        event.returnValue = false;
        return;
      }
      try {
        secureStore.set(key, value);
        autopilotAuditLog.record({
          action: "secret.saved",
          targetId: key,
          summary: `Saved secure item "${key}"`,
          status: "ok",
        });
        event.returnValue = true;
      } catch (err) {
        console.error(
          `[DesktopSecureStore] Refused to store secure item "${key}":`,
          err instanceof Error ? err.message : String(err),
        );
        autopilotAuditLog.record({
          action: "secret.saved",
          targetId: key,
          summary: `Failed to save secure item "${key}"`,
          status: "error",
        });
        event.returnValue = false;
      }
    },
    false,
  );

  ipc.onSync(
    "oa:bridge:deleteSecureItem",
    (event, key: unknown) => {
      if (typeof key !== "string") {
        event.returnValue = false;
        return;
      }
      try {
        secureStore.delete(key);
        event.returnValue = true;
      } catch (err) {
        console.error(
          `[DesktopSecureStore] Failed to delete secure item "${key}":`,
          err instanceof Error ? err.message : String(err),
        );
        event.returnValue = false;
      }
    },
    false,
  );

  ipc.handle("oa:bridge:discoverLanHosts", async (_event, timeoutMs: unknown) => {
    return discoverMacBonjourHosts(typeof timeoutMs === "number" ? timeoutMs : 900);
  });

  ipc.handle("oa:bridge:resolveReverseDns", async (_event, ip: unknown) => {
    if (typeof ip !== "string" || ip.trim().length === 0) return "";
    try {
      const names = await dns.reverse(ip.trim());
      return names[0] ?? "";
    } catch {
      return "";
    }
  });

  ipc.on("oa:bridge:copyToClipboard", (_event, text: unknown) => {
    if (typeof text === "string") {
      clipboard.writeText(text);
    }
  });

  ipc.on("oa:bridge:openUrl", (_event, url: unknown) => {
    const valid = validateExternalUrl(typeof url === "string" ? url : "");
    if (valid) {
      void shell.openExternal(valid.toString());
    }
  });

  ipc.handle("oa:bridge:pickImage", async () => {
    const win = getMainWindow();
    const res = await dialog.showOpenDialog(win ?? undefined!, {
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (res.canceled || res.filePaths.length === 0) return "";
    const filePath = res.filePaths[0]!;
    const bytes = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase().replace(".", "");
    const mimeType =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "webp"
          ? "image/webp"
          : ext === "gif"
            ? "image/gif"
            : "image/png";
    return JSON.stringify({
      name: path.basename(filePath),
      mimeType,
      dataBase64: bytes.toString("base64"),
      width: 0,
      height: 0,
    });
  });

  ipc.onSync("oa:bridge:readDocumentFileSync", (event, relPath: unknown) => {
    try {
      event.returnValue = typeof relPath === "string" ? documentStore.readSync(relPath) : undefined;
    } catch {
      event.returnValue = undefined;
    }
  });

  ipc.onSync(
    "oa:bridge:writeDocumentFile",
    (event, relPath: unknown, content: unknown) => {
      try {
        if (typeof relPath === "string" && typeof content === "string") {
          documentStore.writeSync(relPath, content);
        }
        event.returnValue = true;
      } catch {
        event.returnValue = false;
      }
    },
    false,
  );

  ipc.handle("oa:desktop:getRuntimeInfo", async (): Promise<DesktopRuntimeInfo> => ({
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron ?? "unknown",
    nodeVersion: process.versions.node,
    appVersion: resolveDesktopAppVersion(),
    hostname: os.hostname(),
    safeStorageAvailable: app.isPackaged ? true : secureStore.isEncrypted(),
  }));

  ipc.handle("oa:desktop:probeLocalServices", async (): Promise<readonly LocalServiceStatus[]> => {
    const info = await localBridgeReady;
    let psionicUrl = "http://127.0.0.1:49375/api/info";
    try {
      const svcJsonPath = path.join(os.homedir(), ".openagents", "psionic-code", "service.json");
      if (fs.existsSync(svcJsonPath)) {
        const svc = JSON.parse(fs.readFileSync(svcJsonPath, "utf8")) as { url?: string };
        if (typeof svc.url === "string" && svc.url.startsWith("http://127.0.0.1:")) {
          psionicUrl = `${svc.url.replace(/\/+$/, "")}/health`;
        }
      }
    } catch {
      // fall back to default port
    }
    return Promise.all([
      probeEndpoint("desktop-acp-bridge", "Desktop sync", `${info.loopbackUrl}/api/health`),
      probeEndpoint("psionic-daemon", "Psionic service", psionicUrl),
      probeEndpoint("executor-local", "Local runner", "http://127.0.0.1:4312/health"),
    ]);
  });

  ipc.handle("oa:desktop:getLocalBridgeInfo", async (): Promise<LocalBridgeInfo> => {
    await localBridgeReady;
    return localBridge.getInfo();
  });

  ipc.handle("oa:desktop:rotateBridgePairingCode", async (): Promise<LocalBridgeInfo> => {
    await localBridgeReady;
    return localBridge.rotatePairingCode();
  });

  ipc.handle(
    "oa:desktop:setRemoteTunnelEnabled",
    async (_event, enabled: unknown): Promise<LocalBridgeInfo> => {
      const info = await localBridgeReady;
      if (enabled === true) {
        const state = await openTunnelManager.enable(info.port);
        localBridge.setRemoteTunnelState(state);
      } else {
        const state = await openTunnelManager.disable();
        localBridge.setRemoteTunnelState(state);
      }
      return localBridge.getInfo();
    },
  );

  ipc.handle(
    "oa:desktop:showContextMenu",
    async (event, rawItems: unknown, rawPos: unknown): Promise<string | null> => {
      if (!Array.isArray(rawItems) || rawItems.length === 0) return null;
      const win = getMainWindow() ?? undefined;
      const pos =
        rawPos && typeof rawPos === "object"
          ? (rawPos as { x?: number; y?: number })
          : undefined;
      const items = rawItems as readonly ContextMenuItemDescriptor[];

      return new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (value: string | null) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };

        const template: MenuItemConstructorOptions[] = items.map((item) => {
          if (item.type === "separator") {
            return { type: "separator" };
          }
          return {
            label: item.label ?? "",
            enabled: item.enabled !== false,
            click: () => finish(item.id ?? null),
          };
        });

        const menu = Menu.buildFromTemplate(template);
        menu.popup({
          window: win,
          x: typeof pos?.x === "number" ? Math.round(pos.x) : undefined,
          y: typeof pos?.y === "number" ? Math.round(pos.y) : undefined,
          callback: () => {
            setTimeout(() => finish(null), 20);
          },
        });
        void event;
      });
    },
  );

  ipc.handle("oa:desktop:revealPath", async (_event, targetPath: unknown): Promise<boolean> => {
    if (typeof targetPath !== "string" || !targetPath.trim()) return false;
    const resolved = path.resolve(targetPath.trim());
    if (!fs.existsSync(resolved)) return false;
    try {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        const err = await shell.openPath(resolved);
        return err === "";
      }
      shell.showItemInFolder(resolved);
      return true;
    } catch {
      return false;
    }
  });

  ipc.handle("oa:desktop:openInTerminal", async (_event, targetPath: unknown): Promise<boolean> => {
    if (typeof targetPath !== "string" || !targetPath.trim()) return false;
    const resolved = path.resolve(targetPath.trim());
    if (!fs.existsSync(resolved)) return false;
    if (process.platform === "darwin") {
      return new Promise<boolean>((resolve) => {
        execFile("open", ["-a", "Terminal", resolved], (err) => resolve(!err));
      });
    }
    const err = await shell.openPath(resolved);
    return err === "";
  });

  ipc.handle("oa:desktop:listPairedDevices", async () => {
    await localBridgeReady;
    return localBridge.listPairedDevices();
  });

  ipc.handle("oa:desktop:revokePairedDevice", async (_event, deviceId: unknown) => {
    await localBridgeReady;
    if (typeof deviceId !== "string") return false;
    return localBridge.revokePairedDevice(deviceId);
  });

  ipc.on("oa:desktop:notifyTurnCompleted", (_event, rawPayload: unknown) => {
    const win = getMainWindow();
    if (win && win.isFocused()) return;
    if (!rawPayload || typeof rawPayload !== "object") return;
    const payload = rawPayload as { title?: string; body?: string };
    const title = typeof payload.title === "string" && payload.title ? payload.title : "OpenAgents";
    const body = typeof payload.body === "string" ? payload.body : "Turn completed";
    void autopilotRuntime
      .evaluatePresence()
      .then((presence) => {
        const decision = autopilotNotificationGate.evaluate(
          {
            id: `turn-completed-${Date.now()}`,
            title,
            body,
            urgency: "urgent",
          },
          presence,
        );
        if (decision.action === "deliver") {
          showDesktopNotification(decision.notification.title, decision.notification.body);
        }
      })
      .catch(() => {
        showDesktopNotification(title, body);
      });
  });

  ipc.handle("oa:desktop:checkForUpdates", async () => {
    return checkDesktopUpdates();
  });

  ipc.handle("oa:desktop:getDevMainStatus", async () => {
    return devMainReloader.checkNow();
  });

  ipc.handle("oa:desktop:reloadFromMain", async () => {
    return devMainReloader.reload();
  });

  ipc.on("oa:desktop:openNewWindow", () => {
    openNewWindow?.();
  });

  ipc.on("oa:desktop:windowControl", (_event, action: unknown) => {
    const win = getMainWindow();
    if (!win) return;
    if (action === "minimize") win.minimize();
    else if (action === "maximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === "close") {
      win.close();
    }
  });
}
