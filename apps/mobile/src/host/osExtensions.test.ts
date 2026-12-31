import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APP_GROUP_ID,
  buildSharePromptDraft,
  consumePendingShareHandoff,
  endLiveTurnProgress,
  LiveTurnActivityController,
  type OAExtensionsNativeBridge,
  parseShareHandoffPayload,
  publishSiriSnapshot,
  resetLiveTurnProgressState,
  resetSiriSnapshotState,
  setOAExtensionsBridge,
  syncLiveTurnProgress,
} from "./osExtensions.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

function createMockBridge(pendingShareJson = ""): {
  bridge: OAExtensionsNativeBridge;
  startedPayloads: Array<string>;
  endedSessionIds: Array<string>;
  siriSnapshots: Array<string>;
} {
  const startedPayloads: Array<string> = [];
  const endedSessionIds: Array<string> = [];
  const siriSnapshots: Array<string> = [];
  let pending = pendingShareJson;

  const bridge: OAExtensionsNativeBridge = {
    startOrUpdateLiveTurnActivity: vi.fn((payloadJson: string) => {
      startedPayloads.push(payloadJson);
    }),
    endLiveTurnActivity: vi.fn((sessionId: string) => {
      endedSessionIds.push(sessionId);
    }),
    consumePendingSharePayload: vi.fn(() => {
      const value = pending;
      pending = "";
      return value;
    }),
    updateSiriAgentSnapshot: vi.fn((snapshotJson: string) => {
      siriSnapshots.push(snapshotJson);
    }),
  };

  return { bridge, startedPayloads, endedSessionIds, siriSnapshots };
}

describe("osExtensions", () => {
  beforeEach(() => {
    setOAExtensionsBridge(null);
    resetLiveTurnProgressState();
    resetSiriSnapshotState();
  });

  describe("parseShareHandoffPayload", () => {
    it("parses an iOS Share Extension batch with EXIF-stripped image, URL, and note", () => {
      const raw = JSON.stringify({
        id: "batch-1",
        createdAtMs: 1767072000000,
        mode: "open_now",
        note: "Inspect this screenshot",
        items: [
          {
            shareType: "text",
            value: "Inspect this screenshot",
            mimeType: "text/plain",
            originalName: "prompt-note.txt",
            sizeBytes: 23,
            gpsStripped: false,
          },
          {
            shareType: "url",
            value: "https://openagents.com/issues/15",
            mimeType: "text/uri-list",
            originalName: "openagents.com",
            sizeBytes: 32,
            gpsStripped: false,
          },
          {
            shareType: "image",
            value: "file:///var/mobile/Containers/Shared/AppGroup/incoming-shares/shot.png",
            mimeType: "image/png",
            originalName: "shot.png",
            sizeBytes: 184320,
            gpsStripped: true,
          },
        ],
      });

      const parsed = parseShareHandoffPayload(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.id).toBe("batch-1");
      expect(parsed?.mode).toBe("open_now");
      expect(parsed?.items.length).toBe(3);
      expect(parsed?.hasStrippedImages).toBe(true);
      expect(parsed?.strippedImageCount).toBe(1);

      const draft = buildSharePromptDraft(parsed!);
      expect(draft).toBe("Inspect this screenshot\n\nhttps://openagents.com/issues/15");
    });

    it("normalizes Android exifStripped flag and flat item arrays", () => {
      const raw = JSON.stringify([
        {
          id: "img-1",
          shareType: "image",
          value: "file:///data/user/0/com.openagents.app/files/incoming-shares/photo.jpg",
          mimeType: "image/jpeg",
          originalName: "photo.jpg",
          sizeBytes: 98123,
          exifStripped: true,
        },
      ]);

      const parsed = parseShareHandoffPayload(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.items[0]?.gpsStripped).toBe(true);
      expect(parsed?.hasStrippedImages).toBe(true);
    });

    it("merges queued send_later batches and rejects unsafe file traversal or javascript URLs", () => {
      const raw = JSON.stringify([
        {
          id: "q-1",
          createdAtMs: 1000,
          mode: "send_later",
          note: "First note",
          items: [
            {
              shareType: "url",
              value: "javascript:alert(1)",
              mimeType: "text/uri-list",
              originalName: "bad",
              sizeBytes: 19,
            },
            {
              shareType: "file",
              value: "file:///app/incoming-shares/../../etc/passwd",
              mimeType: "text/plain",
              originalName: "passwd",
              sizeBytes: 120,
            },
            {
              shareType: "text",
              value: "Clean error trace",
              mimeType: "text/plain",
              originalName: "trace.txt",
              sizeBytes: 17,
            },
          ],
        },
      ]);

      const parsed = parseShareHandoffPayload(raw);
      expect(parsed).not.toBeNull();
      expect(parsed?.mode).toBe("send_later");
      expect(parsed?.items.map((i) => i.value)).toEqual(["Clean error trace"]);
    });

    it("returns null for empty or malformed JSON and consumes once through native bridge", () => {
      expect(parseShareHandoffPayload("")).toBeNull();
      expect(parseShareHandoffPayload("{not-json")).toBeNull();
      expect(parseShareHandoffPayload("[]")).toBeNull();

      const mock = createMockBridge(
        JSON.stringify({
          id: "b-2",
          createdAtMs: 1767072000100,
          mode: "open_now",
          note: "",
          items: [
            {
              shareType: "url",
              value: "https://openagents.com/docs",
              mimeType: "text/uri-list",
              originalName: "docs",
              sizeBytes: 27,
              gpsStripped: false,
            },
          ],
        }),
      );
      setOAExtensionsBridge(mock.bridge);

      const first = consumePendingShareHandoff();
      const second = consumePendingShareHandoff();
      expect(first?.items[0]?.value).toBe("https://openagents.com/docs");
      expect(second).toBeNull();
    });
  });

  describe("syncLiveTurnProgress", () => {
    it("throttles rapid same-phase tool step updates while allowing immediate approval & phase bypass", () => {
      const mock = createMockBridge();
      const controller = new LiveTurnActivityController(1500);

      // 1. Initial start always sends immediately.
      const r1 = controller.sync(
        {
          sessionId: "sess-1",
          agentName: "Codex",
          hostName: "Mac Studio",
          title: "Fix Issue #15",
          phase: "running",
          toolStep: "Reading files",
          progress: 0.2,
          startedAtMs: 10_000,
        },
        { bridge: mock.bridge, nowMs: 10_000 },
      );
      expect(r1.sent).toBe(true);
      expect(r1.reason).toBe("started");

      // 2. Rapid toolStep change within 1500ms is throttled.
      const r2 = controller.sync(
        {
          sessionId: "sess-1",
          agentName: "Codex",
          hostName: "Mac Studio",
          title: "Fix Issue #15",
          phase: "running",
          toolStep: "Running tests",
          progress: 0.4,
          startedAtMs: 10_000,
        },
        { bridge: mock.bridge, nowMs: 10_500 },
      );
      expect(r2.sent).toBe(false);
      expect(r2.reason).toBe("throttled");

      // 3. After throttle window elapses, new step is sent.
      const r3 = controller.sync(
        {
          sessionId: "sess-1",
          agentName: "Codex",
          hostName: "Mac Studio",
          title: "Fix Issue #15",
          phase: "running",
          toolStep: "Running tests",
          progress: 0.4,
          startedAtMs: 10_000,
        },
        { bridge: mock.bridge, nowMs: 11_600 },
      );
      expect(r3.sent).toBe(true);
      expect(r3.reason).toBe("interval");

      // 4. Identical payload after throttle window is deduplicated.
      const r4 = controller.sync(
        {
          sessionId: "sess-1",
          agentName: "Codex",
          hostName: "Mac Studio",
          title: "Fix Issue #15",
          phase: "running",
          toolStep: "Running tests",
          progress: 0.4,
          startedAtMs: 10_000,
        },
        { bridge: mock.bridge, nowMs: 15_000 },
      );
      expect(r4.sent).toBe(false);
      expect(r4.reason).toBe("deduplicated");

      // 5. Approval needed bypasses throttle IMMEDIATELY (even 50ms later) and promotes phase.
      const r5 = controller.sync(
        {
          sessionId: "sess-1",
          agentName: "Codex",
          hostName: "Mac Studio",
          title: "Fix Issue #15",
          phase: "running",
          toolStep: "Awaiting bash approval",
          progress: 0.6,
          pendingApprovals: 1,
          startedAtMs: 10_000,
        },
        { bridge: mock.bridge, nowMs: 15_050 },
      );
      expect(r5.sent).toBe(true);
      expect(r5.reason).toBe("phase_change");
      const sentApprovalPayload = JSON.parse(mock.startedPayloads.at(-1)!) as Record<string, unknown>;
      expect(sentApprovalPayload.phase).toBe("approval_needed");
      expect(sentApprovalPayload.pendingApprovals).toBe(1);

      // 6. Ending clears session state and calls native endLiveTurnActivity.
      controller.end("sess-1", mock.bridge);
      expect(mock.endedSessionIds).toEqual(["sess-1"]);
    });

    it("supports module-level syncLiveTurnProgress and endLiveTurnProgress with registered bridge", () => {
      const mock = createMockBridge();
      setOAExtensionsBridge(mock.bridge);

      const res = syncLiveTurnProgress(
        {
          sessionId: "sess-global",
          agentName: "OpenAgents",
          title: "Deploy check",
          phase: "running",
          toolStep: "Running tests",
          startedAtMs: 50_000,
        },
        { nowMs: 50_000 },
      );
      expect(res.sent).toBe(true);
      expect(mock.startedPayloads.length).toBe(1);

      endLiveTurnProgress("sess-global");
      expect(mock.endedSessionIds).toEqual(["sess-global"]);
    });
  });

  describe("publishSiriSnapshot", () => {
    it("counts active/waiting/settled sessions, splits pinned agents & recent threads, and deduplicates", () => {
      const mock = createMockBridge();
      const sessions = [
        {
          id: "s-1",
          title: "Refactor auth",
          status: "running",
          agentName: "Neon",
          hostName: "MacBook",
          isPinned: true,
          updatedAtMs: 2000,
          hasForegroundTask: true,
        },
        {
          id: "s-2",
          title: "Approve migration",
          status: "waiting",
          agentName: "Carbon",
          hostName: "Mac Studio",
          pendingApprovals: 1,
          updatedAtMs: 3000,
        },
        {
          id: "s-3",
          title: "Finished cleanup",
          status: "idle",
          updatedAt: "2026-12-30T00:00:00.000Z",
        },
        {
          id: "s-archived",
          title: "Old thread",
          status: "running",
          archived: true,
          updatedAtMs: 9999,
        },
      ];

      const first = publishSiriSnapshot(sessions, {
        bridge: mock.bridge,
        nowMs: 10_000,
      });
      expect(first.published).toBe(true);
      expect(first.snapshot.activeCount).toBe(1);
      expect(first.snapshot.waitingCount).toBe(1);
      expect(first.snapshot.settledCount).toBe(1);
      expect(first.snapshot.topWaitingTitle).toBe("Approve migration");
      expect(first.snapshot.pinnedAgents.map((a) => a.id)).toEqual(["s-1"]);
      expect(first.snapshot.recentThreads.map((t) => t.id)).toEqual(["s-2", "s-3"]);
      expect(mock.siriSnapshots.length).toBe(1);

      // Publishing unchanged content at a later timestamp is deduplicated.
      const second = publishSiriSnapshot(sessions, {
        bridge: mock.bridge,
        nowMs: 20_000,
      });
      expect(second.published).toBe(false);
      expect(mock.siriSnapshots.length).toBe(1);
    });
  });

  describe("static OS extension manifest & security verification", () => {
    const extensionInfoPlists = [
      "ios/OpenAgentsShareExtension/Info.plist",
      "ios/OpenAgentsWidgets/Info.plist",
    ];

    const extensionEntitlements = [
      "ios/OpenAgentsShareExtension/OpenAgentsShareExtension.entitlements",
      "ios/OpenAgentsWidgets/OpenAgentsWidgets.entitlements",
    ];

    it.each(extensionInfoPlists)(
      "%s declares App Group group.com.openagents.app and has ZERO NSAllowsArbitraryLoads",
      (relPath) => {
        const xml = readFileSync(resolve(REPO_ROOT, relPath), "utf8");
        expect(xml).toContain(APP_GROUP_ID);
        expect(xml).not.toContain("NSAllowsArbitraryLoads");
      },
    );

    it.each(extensionEntitlements)(
      "%s declares App Group group.com.openagents.app",
      (relPath) => {
        const xml = readFileSync(resolve(REPO_ROOT, relPath), "utf8");
        expect(xml).toContain("com.apple.security.application-groups");
        expect(xml).toContain(APP_GROUP_ID);
      },
    );

    it("main iOS Info.plist also has ZERO NSAllowsArbitraryLoads", () => {
      const xml = readFileSync(resolve(REPO_ROOT, "ios/OpenAgents/Info.plist"), "utf8");
      expect(xml).not.toContain("NSAllowsArbitraryLoads");
    });

    it("verifies EXIF GPS stripping, ActivityKit attributes, Android 16 ProgressStyle, and Siri Intents", () => {
      const shareSwift = readFileSync(
        resolve(REPO_ROOT, "ios/OpenAgentsShareExtension/ShareViewController.swift"),
        "utf8",
      );
      expect(shareSwift).toContain("import ImageIO");
      expect(shareSwift).toContain("CGImageSource");
      expect(shareSwift).toContain("CGImageDestination");
      expect(shareSwift).toContain("kCGImagePropertyGPSDictionary");
      expect(shareSwift).toContain("openagents://share");

      const liveActivitySwift = readFileSync(
        resolve(REPO_ROOT, "ios/OpenAgentsWidgets/OpenAgentsLiveActivity.swift"),
        "utf8",
      );
      expect(liveActivitySwift).toContain("ActivityAttributes");
      expect(liveActivitySwift).toContain("com.openagents.app.LiveActivity");
      expect(liveActivitySwift).toContain("Approval Needed");
      expect(liveActivitySwift).toContain("style: .timer");

      const intentsSwift = readFileSync(
        resolve(REPO_ROOT, "ios/OpenAgents/OAIntents.swift"),
        "utf8",
      );
      expect(intentsSwift).toContain("struct CheckAgentsIntent: AppIntent");
      expect(intentsSwift).toContain("struct AskOpenAgentsIntent: AppIntent");
      expect(intentsSwift).toContain("IndexedEntity");
      expect(intentsSwift).toContain("Check my agents in");
      expect(intentsSwift).toContain("openAppWhenRun: Bool = false");

      const androidHybridKt = readFileSync(
        resolve(
          REPO_ROOT,
          "Modules/OAExtensions/android/src/main/java/com/margelo/nitro/oaextensions/HybridOAExtensions.kt",
        ),
        "utf8",
      );
      expect(androidHybridKt).toContain("Notification.ProgressStyle");
      expect(androidHybridKt).toContain("android.requestPromotedOngoing");

      const androidShareKt = readFileSync(
        resolve(
          REPO_ROOT,
          "Modules/OAExtensions/android/src/main/java/com/margelo/nitro/oaextensions/OAShareReceiverActivity.kt",
        ),
        "utf8",
      );
      expect(androidShareKt).toContain("BitmapFactory");
      expect(androidShareKt).toContain("bitmap.compress");
      expect(androidShareKt).toContain("openagents://share");
    });
  });
});
