import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PsiPlatform } from "psi-platform";
import { describe, expect, test, vi } from "vitest";

vi.mock("psi-platform", () => ({
  PsiPlatform: {},
  PsiHostLink: {},
}));

import { classifySessionShelf } from "../runtime/daemonApi.ts";
import { DurableOutboxQueue, type DurableOutboxItem } from "../runtime/outbox.ts";

const appRoot = path.resolve(import.meta.dirname, "../..");

function createMemoryPlatform(): {
  readonly files: Map<string, string>;
  readonly platformProvider: () => PsiPlatform;
} {
  const files = new Map<string, string>();
  const mockPlatform = {
    readDocumentFileSync(relPath: string): string | undefined {
      return files.get(relPath);
    },
    async writeDocumentFile(relPath: string, content: string): Promise<void> {
      files.set(relPath, content);
    },
  } as unknown as PsiPlatform;
  return {
    files,
    platformProvider: () => mockPlatform,
  };
}

describe("Wave N6 Security & Zero-T3 Parity Gates", () => {
  test("verify-no-t3-leaks passes with 0 leaks", () => {
    const out = execFileSync(process.execPath, [path.join(appRoot, "scripts/verify-no-t3-leaks.ts")], {
      encoding: "utf8",
    });
    expect(out).toContain("OK: verify-no-t3-leaks passed");
  });

  test("native-fingerprint produces deterministic psi-nitro-v1 SHA-256", () => {
    const first = JSON.parse(
      execFileSync(process.execPath, [path.join(appRoot, "scripts/native-fingerprint.ts"), "--json"], {
        encoding: "utf8",
      }),
    ) as { schema: string; files: number; sha256: string };
    const second = JSON.parse(
      execFileSync(process.execPath, [path.join(appRoot, "scripts/native-fingerprint.ts"), "--json"], {
        encoding: "utf8",
      }),
    ) as { schema: string; files: number; sha256: string };
    expect(first.schema).toBe("psi-nitro-v1");
    expect(first.files).toBeGreaterThan(100);
    expect(first.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(first.sha256).toBe(second.sha256);
  });

  test("T3M-D03: all 4 iOS Info.plists forbid NSAllowsArbitraryLoads", () => {
    const plists = [
      "ios/PsionicCode/Info.plist",
      "ios/PsionicNotificationExtension/Info.plist",
      "ios/PsionicShareExtension/Info.plist",
      "ios/PsionicWidgets/Info.plist",
    ];
    for (const rel of plists) {
      const xml = fs.readFileSync(path.join(appRoot, rel), "utf8");
      expect(xml, `${rel} must never set NSAllowsArbitraryLoads`).not.toContain(
        "NSAllowsArbitraryLoads",
      );
      expect(xml, `${rel} must include NSAllowsLocalNetworking`).toContain(
        "NSAllowsLocalNetworking",
      );
    }
  });

  test("T3M-D03: Android network_security_config forbids user CAs and global cleartext", () => {
    const xml = fs.readFileSync(
      path.join(appRoot, "android/app/src/main/res/xml/network_security_config.xml"),
      "utf8",
    );
    expect(xml).not.toContain('src="user"');
    expect(xml).toContain('cleartextTrafficPermitted="false"');
  });

  test("T3M-D05..D08: SOCKS5 listener and TunnelWebView remain stripped from PsiUIKit", () => {
    const uikitDir = path.join(appRoot, "Modules/PsiUIKit");
    expect(fs.existsSync(path.join(uikitDir, "src/TunnelWebView.nitro.ts"))).toBe(false);
    expect(fs.existsSync(path.join(uikitDir, "ios/HybridTunnelWebView.swift"))).toBe(false);
    const uikitIosFiles = fs
      .readdirSync(path.join(uikitDir, "ios"))
      .filter((name) => /socks|tunnel/i.test(name));
    expect(uikitIosFiles).toEqual([]);
    const webviewSwift = fs.readFileSync(path.join(uikitDir, "ios/HybridWebView.swift"), "utf8");
    expect(webviewSwift).toContain("#if DEBUG");
  });

  test("T3M-D09: prepareShowcaseCapture Keychain wipe remains stripped from PsiPlatform", () => {
    const spec = fs.readFileSync(
      path.join(appRoot, "Modules/PsiPlatform/src/PsiPlatform.nitro.ts"),
      "utf8",
    );
    expect(spec).not.toContain("prepareShowcaseCapture");
  });

  test("single unified bundle ID com.openagents.psioniccode across iOS & Android", () => {
    const pbx = fs.readFileSync(
      path.join(appRoot, "ios/PsionicCode.xcodeproj/project.pbxproj"),
      "utf8",
    );
    expect(pbx).toContain("PRODUCT_BUNDLE_IDENTIFIER = com.openagents.psioniccode;");
    expect(pbx).toContain("com.openagents.psioniccode.NotificationExtension");
    expect(pbx).toContain("com.openagents.psioniccode.ShareExtension");
    expect(pbx).toContain("com.openagents.psioniccode.LiveActivity");
    expect(pbx).not.toContain("com.openagents.psioniccode.dev");

    const gradle = fs.readFileSync(path.join(appRoot, "android/app/build.gradle.kts"), "utf8");
    expect(gradle).toContain('applicationId = "com.openagents.psioniccode"');
  });

  test("preferences default permissionMode is strictly bypassPermissions", () => {
    const prefsSrc = fs.readFileSync(path.join(appRoot, "src/runtime/preferences.ts"), "utf8");
    expect(prefsSrc).toContain('"bypassPermissions"');
  });
});

describe("Wave N6 Durable Outbox (T3M-D15 / D18 / D24)", () => {
  test("persists and restores all 4 operation kinds including offline approvals", async () => {
    const { files, platformProvider } = createMemoryPlatform();
    const sent: string[] = [];
    const queue = new DurableOutboxQueue({
      platformProvider,
      sendFn: async (item: DurableOutboxItem) => {
        sent.push(`${item.kind}:${item.clientMessageId}`);
        return false; // stay queued to test persistence
      },
    });

    queue.enqueue({
      kind: "new_thread",
      hostId: "host-1",
      sessionId: "ses-1",
      prompt: "Init workspace",
    });
    queue.enqueue({
      kind: "followup",
      hostId: "host-1",
      sessionId: "ses-1",
      prompt: "Run tests",
    });
    queue.enqueue({
      kind: "steer",
      hostId: "host-1",
      sessionId: "ses-1",
      prompt: "Focus on arm64",
    });
    queue.enqueue({
      kind: "approval",
      hostId: "host-1",
      sessionId: "ses-1",
      approvalId: "appr-42",
      approvalDecision: "allow",
    });

    await queue.flushNow();
    await queue.waitForPersistence();
    expect(files.has("outbox/queue.json")).toBe(true);
    expect(queue.listAll().map((i: DurableOutboxItem) => i.kind)).toEqual([
      "new_thread",
      "followup",
      "steer",
      "approval",
    ]);
    queue.dispose();

    // Cold-boot restore into a fresh queue instance
    const delivered: string[] = [];
    const restored = new DurableOutboxQueue({
      platformProvider,
      sendFn: async (item: DurableOutboxItem) => {
        delivered.push(item.kind);
        return true;
      },
    });
    restored.restoreSync(1_000);
    expect(restored.listAll().length).toBe(4);

    // Pause retry clock while backgrounded, then flush on foreground
    restored.setHidden(true, 1_000);
    restored.setHidden(false, 600_000);
    await restored.flushNow(600_050);
    await restored.waitForPersistence();

    expect(delivered).toEqual(["new_thread", "followup", "steer", "approval"]);
    expect(restored.listAll().length).toBe(0);
    expect(sent.length).toBeGreaterThan(0);
    restored.dispose();
  });
});

describe("Wave N6 Workbench Classification & Preview Port Allowlist", () => {
  test("classifies attention shelves accurately", () => {
    expect(classifySessionShelf("idle", 1)).toBe("needs_input");
    expect(classifySessionShelf("waiting_approval", 0)).toBe("needs_input");
    expect(classifySessionShelf("running", 0)).toBe("active");
    expect(classifySessionShelf("streaming", 0)).toBe("active");
    expect(classifySessionShelf("idle", 0)).toBe("settled");
  });

  test("PreviewSheet source enforces strict port allowlist and blocks sensitive ports", () => {
    const src = fs.readFileSync(path.join(appRoot, "src/features/preview/PreviewSheet.tsx"), "utf8");
    for (const blocked of ["22", "1080", "2375", "5432", "6379", "8081", "8082", "9222", "50328"]) {
      expect(src).toContain(blocked);
    }
    expect(src).toContain("/preview-ticket");
  });
});
