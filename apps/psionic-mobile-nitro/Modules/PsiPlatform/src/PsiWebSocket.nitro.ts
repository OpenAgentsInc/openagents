import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/PsiWebSocket";

/** Native WebSocket supporting custom HTTP handshake headers (e.g. Authorization: Bearer). */
@iOS({ language: "swift", implementation: { className: "HybridPsiWebSocket" } })
@Android({ language: "kotlin", implementation: { className: "HybridPsiWebSocket" } })
export declare class PsiWebSocket extends HybridObject {
  public constructor(url: string, headers: Record<string, string>);

  send(data: string | ArrayBuffer): Promise<void>;
  close(): void;
  setOnOpened(listener: (() => void) | undefined): void;
  setOnMessage(listener: ((data: string | ArrayBuffer) => void) | undefined): void;
  setOnError(listener: ((message: string) => void) | undefined): void;
  setOnClosed(listener: (() => void) | undefined): void;
}
