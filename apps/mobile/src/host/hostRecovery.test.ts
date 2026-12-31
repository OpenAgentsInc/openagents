import {
  createMemoryPlatformBridge,
  registerPlatformBridge,
  registerPlatformFetch,
} from "@openagentsinc/app-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PairedHostRecord } from "./hostClient.ts";

const mockPlatformFetch = vi.fn<typeof globalThis.fetch>();

registerPlatformBridge(createMemoryPlatformBridge("iPhone 16 Pro"));
registerPlatformFetch((...args: Parameters<typeof globalThis.fetch>) => mockPlatformFetch(...args));

import {
  detectHostRecoveryIssue,
  executeHostRecoveryAction,
  extractBlockedBinaries,
  type HostRecoveryDiagnosis,
} from "./hostRecovery.ts";

const SAMPLE_HOST: PairedHostRecord = {
  serverId: "srv_mac_1",
  hostName: "Chris-MacBook-Pro",
  version: "0.7.12",
  activeUrl: "http://100.64.0.12:49375/",
  activeKind: "tailscale",
  sessionToken: "tok_secret_123",
  deviceId: "dev_ios_1",
  expiresAt: "2027-01-01T00:00:00.000Z",
  candidateUrls: [{ kind: "tailscale", url: "http://100.64.0.12:49375" }],
};

const FORBIDDEN_INTERNAL_LEAKS = [
  "PermissionService",
  "repinHostBinary",
  "BinaryPinDriftError",
  "sha256_mismatch",
  "realpath_mismatch",
  "ECONNREFUSED",
  "bulkPsionicPlugins",
  "fetchPsionicHostCapabilities",
  "bareModelMode",
  "HTTP 503",
  "HTTP 401",
  "HTTP 403",
  "HTTP 429",
];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function assertNoInternalLeakage(diagnosis: HostRecoveryDiagnosis): void {
  const userFacing = `${diagnosis.title} ${diagnosis.summary}`;
  for (const forbidden of FORBIDDEN_INTERNAL_LEAKS) {
    expect(userFacing).not.toContain(forbidden);
  }
  // Plain-English 1-sentence summary check (no multi-sentence walls of text).
  const sentenceEnds = diagnosis.summary.trim().match(/[.!?](?:\s|$)/g) ?? [];
  expect(sentenceEnds.length).toBeLessThanOrEqual(1);
}

describe("hostRecovery detection", () => {
  it("returns null for healthy normal chat turns", () => {
    const diagnosis = detectHostRecoveryIssue({
      assistantText: "Your repository is clean on branch main with zero untracked files.",
      toolOutputs: ["On branch main\nnothing to commit, working tree clean"],
      hostReachable: true,
      bareModelMode: false,
      lastUserPrompt: "Check git status",
    });
    expect(diagnosis).toBeNull();
  });

  describe("binary_pin_drift", () => {
    it("detects BinaryPinDriftError + sha256_mismatch + PermissionService.repinHostBinary and extracts binaries cleanly", () => {
      const rawError =
        "BinaryPinDriftError: binary pin drift for /usr/bin/git and /usr/bin/sandbox-exec (sha256_mismatch). Call PermissionService.repinHostBinary('gh') to re-trust.";
      const diagnosis = detectHostRecoveryIssue({
        errorMessage: rawError,
        lastUserPrompt: "Check git status and open PRs",
      });

      expect(diagnosis).not.toBeNull();
      expect(diagnosis?.kind).toBe("binary_pin_drift");
      expect(diagnosis?.primaryActionLabel).toBe("Re-trust & Retry");
      expect(diagnosis?.retryPrompt).toBe("Check git status and open PRs");
      expect(diagnosis?.blockedBinaries).toEqual(["gh", "git", "sandbox-exec"]);
      expect(diagnosis?.technicalDetail).toContain("PermissionService.repinHostBinary");
      expect(diagnosis?.cliFixCommand).toBe("psi security repin gh git sandbox-exec");
      assertNoInternalLeakage(diagnosis!);
    });

    it("detects realpath_mismatch in toolOutputs and extracts node and rg", () => {
      const diagnosis = detectHostRecoveryIssue({
        toolOutputs: [
          "realpath_mismatch: pinned binary /opt/homebrew/bin/rg and /usr/local/bin/node changed on disk",
        ],
        lastUserPrompt: "Search the repo for TODOs",
      });

      expect(diagnosis?.kind).toBe("binary_pin_drift");
      expect(diagnosis?.blockedBinaries).toEqual(["rg", "node"]);
      expect(diagnosis?.primaryActionLabel).toBe("Re-trust & Retry");
      assertNoInternalLeakage(diagnosis!);
    });

    it("handles binary pin drift with no named binaries gracefully", () => {
      const diagnosis = detectHostRecoveryIssue({
        assistantText: "Execution halted due to binary pin drift (sha256_mismatch).",
      });

      expect(diagnosis?.kind).toBe("binary_pin_drift");
      expect(diagnosis?.blockedBinaries).toBeUndefined();
      expect(diagnosis?.cliFixCommand).toBe("psi security repin --all");
      assertNoInternalLeakage(diagnosis!);
    });

    it("extracts binaries from structured JSON, paths, and repin calls without stop words", () => {
      const binaries = extractBlockedBinaries(
        'blocked_binaries: ["git", "sandbox-exec"], binary: "gh", /opt/homebrew/bin/rg, repinHostBinary("node")',
      );
      expect(binaries).toEqual(["node", "git", "sandbox-exec", "gh", "rg"]);
    });
  });

  describe("bare_mode", () => {
    it("detects explicit Bare mode text signatures", () => {
      const variants = [
        "Bare mode has no tools enabled for this session.",
        "Host is currently running in Bare mode.",
        "Status: 0/33 plugins enabled on paired Mac.",
        "Cannot run bash because no tools are enabled.",
      ];

      for (const assistantText of variants) {
        const diagnosis = detectHostRecoveryIssue({
          assistantText,
          lastUserPrompt: "Run git status",
        });
        expect(diagnosis?.kind).toBe("bare_mode");
        expect(diagnosis?.primaryActionLabel).toBe("Enable Core Tools & Retry");
        expect(diagnosis?.retryPrompt).toBe("Run git status");
        assertNoInternalLeakage(diagnosis!);
      }
    });

    it("triggers bare_mode when bareModelMode=true and user asked for tools", () => {
      const diagnosis = detectHostRecoveryIssue({
        bareModelMode: true,
        assistantText: "I cannot inspect your workspace right now.",
        lastUserPrompt: "Summarize the current git status in my workspace",
      });

      expect(diagnosis?.kind).toBe("bare_mode");
      expect(diagnosis?.primaryActionLabel).toBe("Enable Core Tools & Retry");
      assertNoInternalLeakage(diagnosis!);
    });

    it("does NOT false-positive when bareModelMode=true on a plain non-tool question", () => {
      const diagnosis = detectHostRecoveryIssue({
        bareModelMode: true,
        assistantText: "The capital of France is Paris.",
        lastUserPrompt: "What is the capital of France?",
      });

      expect(diagnosis).toBeNull();
    });
  });

  describe("host_offline", () => {
    it("detects HTTP 503, ECONNREFUSED, Network request failed, timed out, and hostReachable=false", () => {
      const cases = [
        { errorMessage: "Session log returned HTTP 503" },
        { errorMessage: "connect ECONNREFUSED 100.64.0.12:49375" },
        { errorMessage: "TypeError: Network request failed" },
        { errorMessage: "Request timed out after 15000ms" },
        { hostReachable: false, bareModelMode: true },
      ];

      for (const input of cases) {
        const diagnosis = detectHostRecoveryIssue({
          ...input,
          lastUserPrompt: "Run tests",
        });
        expect(diagnosis?.kind).toBe("host_offline");
        expect(diagnosis?.primaryActionLabel).toBe("Reconnect & Retry");
        expect(diagnosis?.secondaryActionLabel).toBe("Continue in Cloud");
        expect(diagnosis?.retryPrompt).toBe("Run tests");
        assertNoInternalLeakage(diagnosis!);
      }
    });
  });

  describe("auth_or_rate_limit", () => {
    it("detects 401/403/invalid api key/unauthorized errors", () => {
      const cases = [
        "Prompt rejected (HTTP 401)",
        "HTTP 403 Forbidden",
        "invalid api key configured for provider",
        "Unauthorized request to upstream gateway",
      ];

      for (const errorMessage of cases) {
        const diagnosis = detectHostRecoveryIssue({
          errorMessage,
          lastUserPrompt: "Explain this diff",
        });
        expect(diagnosis?.kind).toBe("auth_or_rate_limit");
        expect(diagnosis?.title).toBe("Host authentication needed");
        expect(diagnosis?.primaryActionLabel).toBe("Open Host Settings");
        expect(diagnosis?.secondaryActionLabel).toBe("Retry");
        assertNoInternalLeakage(diagnosis!);
      }
    });

    it("detects 429 / rate limit / quota errors", () => {
      const cases = [
        "Upstream returned HTTP 429",
        "Rate limit exceeded for model",
        "Monthly quota exceeded",
      ];

      for (const errorMessage of cases) {
        const diagnosis = detectHostRecoveryIssue({
          errorMessage,
          lastUserPrompt: "Summarize changes",
        });
        expect(diagnosis?.kind).toBe("auth_or_rate_limit");
        expect(diagnosis?.title).toBe("Rate limit reached");
        expect(diagnosis?.primaryActionLabel).toBe("Open Host Settings");
        expect(diagnosis?.secondaryActionLabel).toBe("Retry");
        assertNoInternalLeakage(diagnosis!);
      }
    });
  });
});

describe("executeHostRecoveryAction", () => {
  beforeEach(() => {
    mockPlatformFetch.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("binary_pin_drift: POSTs /api/security/repin with binaries and invokes onRetryPrompt on 200", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      jsonResponse(200, { ok: true, repinned: ["git", "sandbox-exec"] }),
    );
    const onRetryPrompt = vi.fn();

    const diagnosis = detectHostRecoveryIssue({
      errorMessage: "BinaryPinDriftError: sha256_mismatch on /usr/bin/git and /usr/bin/sandbox-exec",
      lastUserPrompt: "Check git status",
    })!;

    const result = await executeHostRecoveryAction(SAMPLE_HOST, diagnosis, {
      fetchImpl: fetchMock,
      onRetryPrompt,
    });

    expect(result.ok).toBe(true);
    expect(result.retried).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://100.64.0.12:49375/api/security/repin");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer tok_secret_123");
    expect(JSON.parse(String(init?.body))).toEqual({ binaries: ["git", "sandbox-exec"] });
    expect(onRetryPrompt).toHaveBeenCalledWith("Check git status");
  });

  it("binary_pin_drift: falls back gracefully with CLI copy command when older daemon returns 404", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      jsonResponse(404, { error: "Not Found" }),
    );
    const onRetryPrompt = vi.fn();

    const diagnosis = detectHostRecoveryIssue({
      errorMessage: "binary pin drift for git and gh",
      lastUserPrompt: "List open PRs",
    })!;

    const result = await executeHostRecoveryAction(SAMPLE_HOST, diagnosis, {
      fetchImpl: fetchMock,
      onRetryPrompt,
    });

    expect(result.ok).toBe(false);
    expect(result.retried).toBe(false);
    expect(result.fallbackCliCommand).toBe("psi security repin git gh");
    expect(result.message).toContain("Copy and run this command");
    expect(onRetryPrompt).not.toHaveBeenCalled();
  });

  it("bare_mode: calls bulkPsionicPlugins('reset-defaults'), refreshes capabilities, and retries prompt", async () => {
    mockPlatformFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/plugins/reset-defaults")) {
        return jsonResponse(200, {
          bareModelMode: false,
          enabledPluginIds: ["core-bash", "core-files"],
          plugins: [],
        });
      }
      if (url.endsWith("/api/plugins")) {
        return jsonResponse(200, {
          bareModelMode: false,
          enabledPluginIds: ["core-bash", "core-files"],
          plugins: [],
        });
      }
      if (url.endsWith("/api/setup/status")) {
        return jsonResponse(200, {
          configured: true,
          activeMode: "hybrid",
          pinnedProvider: "openagents",
          pinnedModel: "psionic/zeratul",
        });
      }
      if (url.endsWith("/api/auth/providers")) {
        return jsonResponse(200, { providers: [] });
      }
      if (url.endsWith("/api/plugins/daytoday")) {
        return jsonResponse(200, { enabled: true, profile: "balanced", budgetUsd: 10 });
      }
      if (url.endsWith("/api/commands")) {
        return jsonResponse(200, { commands: [] });
      }
      if (url.endsWith("/api/skills/list")) {
        return jsonResponse(200, { skills: [] });
      }
      return jsonResponse(404, {});
    });

    const onPluginsUpdated = vi.fn();
    const onCapabilitiesRefreshed = vi.fn();
    const onRetryPrompt = vi.fn();

    const diagnosis = detectHostRecoveryIssue({
      assistantText: "Bare mode has no tools (0/33 plugins enabled).",
      lastUserPrompt: "Run pnpm test",
    })!;

    const result = await executeHostRecoveryAction(SAMPLE_HOST, diagnosis, {
      onPluginsUpdated,
      onCapabilitiesRefreshed,
      onRetryPrompt,
    });

    expect(result.ok).toBe(true);
    expect(result.retried).toBe(true);
    expect(result.plugins?.bareModelMode).toBe(false);
    expect(onPluginsUpdated).toHaveBeenCalledTimes(1);
    expect(onCapabilitiesRefreshed).toHaveBeenCalledTimes(1);
    expect(onCapabilitiesRefreshed.mock.calls[0]![0].isPsionicCode).toBe(true);
    expect(onRetryPrompt).toHaveBeenCalledWith("Run pnpm test");
    expect(
      mockPlatformFetch.mock.calls.some(([u]) => String(u).endsWith("/api/plugins/reset-defaults")),
    ).toBe(true);
  });

  it("host_offline: calls onReconnect and retries on success, or routes secondary CTA to onContinueInCloud", async () => {
    const diagnosis = detectHostRecoveryIssue({
      hostReachable: false,
      lastUserPrompt: "Check git diff",
    })!;

    const onReconnectSuccess = vi.fn().mockResolvedValue(true);
    const onRetryPrompt = vi.fn();
    const primaryRes = await executeHostRecoveryAction(
      SAMPLE_HOST,
      diagnosis,
      { onReconnect: onReconnectSuccess, onRetryPrompt },
      "primary",
    );
    expect(primaryRes.ok).toBe(true);
    expect(primaryRes.retried).toBe(true);
    expect(onReconnectSuccess).toHaveBeenCalledTimes(1);
    expect(onRetryPrompt).toHaveBeenCalledWith("Check git diff");

    const onReconnectFail = vi.fn().mockResolvedValue(false);
    const onRetryNotCalled = vi.fn();
    const failedRes = await executeHostRecoveryAction(
      SAMPLE_HOST,
      diagnosis,
      { onReconnect: onReconnectFail, onRetryPrompt: onRetryNotCalled },
      "primary",
    );
    expect(failedRes.ok).toBe(false);
    expect(failedRes.retried).toBe(false);
    expect(onRetryNotCalled).not.toHaveBeenCalled();

    const onContinueInCloud = vi.fn();
    const secondaryRes = await executeHostRecoveryAction(
      SAMPLE_HOST,
      diagnosis,
      { onContinueInCloud },
      "secondary",
    );
    expect(secondaryRes.ok).toBe(true);
    expect(onContinueInCloud).toHaveBeenCalledTimes(1);
  });

  it("auth_or_rate_limit: routes primary CTA to onOpenHostSettings and secondary CTA to onRetryPrompt", async () => {
    const diagnosis = detectHostRecoveryIssue({
      errorMessage: "HTTP 429 rate limit exceeded",
      lastUserPrompt: "Summarize commits",
    })!;

    const onOpenHostSettings = vi.fn();
    const onRetryPrompt = vi.fn();

    const primaryRes = await executeHostRecoveryAction(
      SAMPLE_HOST,
      diagnosis,
      { onOpenHostSettings, onRetryPrompt },
      "primary",
    );
    expect(primaryRes.ok).toBe(true);
    expect(onOpenHostSettings).toHaveBeenCalledTimes(1);
    expect(onRetryPrompt).not.toHaveBeenCalled();

    const secondaryRes = await executeHostRecoveryAction(
      SAMPLE_HOST,
      diagnosis,
      { onOpenHostSettings, onRetryPrompt },
      "secondary",
    );
    expect(secondaryRes.ok).toBe(true);
    expect(secondaryRes.retried).toBe(true);
    expect(onRetryPrompt).toHaveBeenCalledWith("Summarize commits");
  });

  it("bare_mode: returns actionable CLI fallback when reset-defaults fails", async () => {
    mockPlatformFetch.mockResolvedValueOnce(jsonResponse(500, { error: "Internal Server Error" }));
    const onRetryPrompt = vi.fn();

    const diagnosis = detectHostRecoveryIssue({
      assistantText: "Bare mode has no tools.",
      lastUserPrompt: "Check files",
    })!;

    const result = await executeHostRecoveryAction(SAMPLE_HOST, diagnosis, { onRetryPrompt });
    expect(result.ok).toBe(false);
    expect(result.retried).toBe(false);
    expect(result.fallbackCliCommand).toBe("psi plugins reset-defaults");
    expect(onRetryPrompt).not.toHaveBeenCalled();
  });

  it("binary_pin_drift: handles network errors gracefully with fallback CLI command", async () => {
    const fetchMock = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValueOnce(new Error("Network request failed"));
    const onRetryPrompt = vi.fn();

    const diagnosis = detectHostRecoveryIssue({
      errorMessage: "binary pin drift for git",
      lastUserPrompt: "Run git status",
    })!;

    expect(diagnosis.summary).toContain("since it was last trusted");

    const result = await executeHostRecoveryAction(SAMPLE_HOST, diagnosis, {
      fetchImpl: fetchMock,
      onRetryPrompt,
    });
    expect(result.ok).toBe(false);
    expect(result.retried).toBe(false);
    expect(result.fallbackCliCommand).toBe("psi security repin git");
    expect(onRetryPrompt).not.toHaveBeenCalled();
  });
});
