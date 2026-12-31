import path from "node:path";
import { fileURLToPath } from "node:url";

export interface IpcSenderFrameLike {
  readonly url: string;
  readonly parent: unknown | null;
}

export interface IpcSenderLike {
  readonly id: number;
  isDestroyed(): boolean;
  readonly mainFrame?: IpcSenderFrameLike | null;
}

export interface IpcEventLike {
  readonly sender: IpcSenderLike;
  readonly senderFrame: IpcSenderFrameLike | null;
  returnValue?: unknown;
}

export interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: any, ...args: any[]) => unknown,
  ): void;
  removeHandler(channel: string): void;
  on(
    channel: string,
    listener: (event: any, ...args: any[]) => void,
  ): unknown;
  removeListener(
    channel: string,
    listener: (event: any, ...args: any[]) => void,
  ): unknown;
}

export interface TrustedFrameUrlPolicy {
  readonly devUrl?: string;
  readonly rendererDir: string;
}

export interface TrustedSenderOptions {
  readonly isTrustedWebContents: (sender: IpcSenderLike) => boolean;
  readonly frameUrlPolicy: TrustedFrameUrlPolicy;
  readonly onRejected?: (channel: string, reason: string) => void;
}

export type SenderVerificationResult =
  | { readonly trusted: true }
  | { readonly trusted: false; readonly reason: string };

export class DesktopIpcUntrustedSenderError extends Error {
  readonly channel: string;
  readonly reason: string;

  constructor(channel: string, reason: string) {
    super(`Rejected IPC call on "${channel}" from untrusted sender: ${reason}`);
    this.name = "DesktopIpcUntrustedSenderError";
    this.channel = channel;
    this.reason = reason;
  }
}

/**
 * Validates that an IPC sender frame URL belongs strictly to either:
 * 1. The configured dev-server origin (`OPENAGENTS_DESKTOP_DEV_URL`), or
 * 2. A `file://` document confined within the built desktop `rendererDir`.
 *
 * Blocks external `https:`/`http:` origins, `data:`, `blob:`, `about:blank`,
 * arbitrary `file://` paths, and prefix-collision directories (e.g. `renderer-evil/`).
 */
export function isTrustedSenderFrameUrl(
  frameUrl: string,
  policy: TrustedFrameUrlPolicy,
): boolean {
  if (typeof frameUrl !== "string" || frameUrl.trim().length === 0) {
    return false;
  }

  let parsedFrame: URL;
  try {
    parsedFrame = new URL(frameUrl);
  } catch {
    return false;
  }

  if (policy.devUrl && policy.devUrl.trim().length > 0) {
    try {
      const parsedDev = new URL(policy.devUrl);
      if (
        (parsedDev.protocol === "http:" || parsedDev.protocol === "https:") &&
        parsedFrame.origin === parsedDev.origin
      ) {
        return true;
      }
    } catch {
      // Invalid devUrl — fall through to file:// confinement check.
    }
  }

  if (parsedFrame.protocol === "file:") {
    try {
      const resolvedRendererDir = path.resolve(policy.rendererDir);
      const resolvedFilePath = path.resolve(fileURLToPath(parsedFrame));
      const rel = path.relative(resolvedRendererDir, resolvedFilePath);
      if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Verifies that an incoming Electron IPC event originates from a live,
 * trusted app `BrowserWindow`'s top-level main frame at an allowed renderer URL.
 */
export function verifyTrustedSender(
  event: IpcEventLike | null | undefined,
  options: TrustedSenderOptions,
): SenderVerificationResult {
  if (!event || !event.sender) {
    return { trusted: false, reason: "missing event sender" };
  }
  if (event.sender.isDestroyed()) {
    return { trusted: false, reason: "sender webContents is destroyed" };
  }
  if (!options.isTrustedWebContents(event.sender)) {
    return { trusted: false, reason: `webContents ${event.sender.id} is not a trusted app window` };
  }
  const frame = event.senderFrame;
  if (!frame) {
    return { trusted: false, reason: "missing senderFrame" };
  }
  if (frame.parent !== null) {
    return { trusted: false, reason: "subframe/iframe IPC callers are not permitted" };
  }
  if (event.sender.mainFrame && frame !== event.sender.mainFrame) {
    return { trusted: false, reason: "senderFrame does not match webContents.mainFrame" };
  }
  if (!isTrustedSenderFrameUrl(frame.url, options.frameUrlPolicy)) {
    return { trusted: false, reason: "senderFrame URL is outside trusted renderer origin" };
  }
  return { trusted: true };
}

export function isTrustedSender(
  event: IpcEventLike | null | undefined,
  options: TrustedSenderOptions,
): boolean {
  return verifyTrustedSender(event, options).trusted;
}

export interface TrustedIpc {
  handle<TEvent extends IpcEventLike = IpcEventLike>(
    channel: string,
    listener: (event: TEvent, ...args: any[]) => unknown,
  ): void;
  on<TEvent extends IpcEventLike = IpcEventLike>(
    channel: string,
    listener: (event: TEvent, ...args: any[]) => void,
  ): void;
  onSync<TEvent extends IpcEventLike = IpcEventLike>(
    channel: string,
    listener: (event: TEvent, ...args: any[]) => void,
    fallbackReturnValue?: unknown,
  ): void;
  dispose(): void;
}

/**
 * Sender-verified scoped IPC registrar (`DesktopIpc` per `docs/desktop-spec.md` §3.1 & §5.1).
 *
 * Wraps every `ipcMain.handle`, `ipcMain.on`, and sync `ipcMain.on` handler so untrusted
 * `webContents`, guest preview views, or embedded iframes cannot invoke privileged Desktop APIs.
 */
export function createTrustedIpc(
  ipcMain: IpcMainLike,
  options: TrustedSenderOptions,
): TrustedIpc {
  const handleChannels: string[] = [];
  const onListeners: Array<{
    readonly channel: string;
    readonly listener: (event: any, ...args: any[]) => void;
  }> = [];

  return {
    handle<TEvent extends IpcEventLike = IpcEventLike>(
      channel: string,
      listener: (event: TEvent, ...args: any[]) => unknown,
    ): void {
      handleChannels.push(channel);
      ipcMain.handle(channel, (event: TEvent, ...args: any[]) => {
        const check = verifyTrustedSender(event, options);
        if (!check.trusted) {
          options.onRejected?.(channel, check.reason);
          throw new DesktopIpcUntrustedSenderError(channel, check.reason);
        }
        return listener(event, ...args);
      });
    },

    on<TEvent extends IpcEventLike = IpcEventLike>(
      channel: string,
      listener: (event: TEvent, ...args: any[]) => void,
    ): void {
      const wrapped = (event: TEvent, ...args: any[]) => {
        const check = verifyTrustedSender(event, options);
        if (!check.trusted) {
          options.onRejected?.(channel, check.reason);
          return;
        }
        listener(event, ...args);
      };
      onListeners.push({ channel, listener: wrapped });
      ipcMain.on(channel, wrapped);
    },

    onSync<TEvent extends IpcEventLike = IpcEventLike>(
      channel: string,
      listener: (event: TEvent, ...args: any[]) => void,
      fallbackReturnValue: unknown = undefined,
    ): void {
      const wrapped = (event: TEvent, ...args: any[]) => {
        const check = verifyTrustedSender(event, options);
        if (!check.trusted) {
          options.onRejected?.(channel, check.reason);
          if (event) {
            event.returnValue = fallbackReturnValue;
          }
          return;
        }
        listener(event, ...args);
      };
      onListeners.push({ channel, listener: wrapped });
      ipcMain.on(channel, wrapped);
    },

    dispose(): void {
      while (handleChannels.length > 0) {
        const ch = handleChannels.pop()!;
        ipcMain.removeHandler(ch);
      }
      while (onListeners.length > 0) {
        const entry = onListeners.pop()!;
        ipcMain.removeListener(entry.channel, entry.listener);
      }
    },
  };
}
