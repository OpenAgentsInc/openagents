import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/OAExtensions";

@iOS({ language: "swift", implementation: { className: "HybridOAExtensions" } })
@Android({ language: "kotlin", implementation: { className: "HybridOAExtensions" } })
export declare class OAExtensions extends HybridObject {
  /** Starts or updates the OS live turn activity (iOS ActivityKit / Android 16 Promoted Live Update). */
  static startOrUpdateLiveTurnActivity(payloadJson: string): void;
  /** Ends and dismisses an active live turn activity for the given sessionId (or all if empty). */
  static endLiveTurnActivity(sessionId: string): void;
  /** Consumes and clears the latest staged incoming Share Extension payload JSON, or returns "" if none. */
  static consumePendingSharePayload(): string;
  /** Publishes a compact JSON snapshot of agents & recent threads for Siri AppIntents, Widgets, and CoreSpotlight. */
  static updateSiriAgentSnapshot(snapshotJson: string): void;
}
