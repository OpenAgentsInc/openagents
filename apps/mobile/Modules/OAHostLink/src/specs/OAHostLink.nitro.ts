import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OAHostLink";

@iOS({ language: "swift", implementation: { className: "HybridOAHostLink" } })
@Android({ language: "kotlin", implementation: { className: "HybridOAHostLink" } })
export declare class OAHostLink extends HybridObject {
  /**
   * Opens a native incremental SSE (`text/event-stream`) connection with Bearer auth,
   * `Accept-Encoding: gzip`, and optional `Last-Event-ID` resume header.
   */
  static openSseStream(
    streamId: string,
    url: string,
    authToken: string,
    lastEventId?: string,
  ): void;
  /** Closes and cancels an active native SSE stream by `streamId`. */
  static closeSseStream(streamId: string): void;
  /** Registers a listener invoked on each incremental SSE frame (`streamId`, `eventType`, `data`, `eventId`). */
  static setSseFrameListener(
    callback:
      | ((streamId: string, eventType: string, data: string, eventId: string) => void)
      | undefined,
  ): void;
  /** Registers a listener invoked when an SSE stream encounters an HTTP, transport, or timeout error. */
  static setSseErrorListener(
    callback: ((streamId: string, code: number, message: string) => void) | undefined,
  ): void;
  /** Registers a listener invoked on network path transitions (`"wifi" | "cellular" | "wired" | "other" | "offline"`). */
  static setNetworkChangeListener(callback: ((status: string) => void) | undefined): void;
  /** Returns milliseconds spent in the background during the most recent background → foreground wake (or `0`). */
  static getLastBackgroundDurationMs(): number;
}
