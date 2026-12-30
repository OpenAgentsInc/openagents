import * as Atom from "effect/reactivity/Atom";
import {
  daemonApi,
  type DaemonFileEntry,
  type DaemonGitAction,
  type DaemonGitStatus,
  type DaemonLogItem,
  type DaemonPtySummary,
  type DaemonSessionSummary,
} from "../runtime/daemonApi.ts";
import { durableOutbox } from "../runtime/outbox.ts";
import { activeHostIdAtom, pairedHostsAtom, waveN2Registry } from "./atoms.ts";

export type ThreadSubTab = "chat" | "review" | "files" | "git" | "terminal";
export type DiffScope = "all" | "uncommitted" | "turn";

export interface InlineReviewComment {
  readonly id: string;
  readonly rowId: string;
  readonly fileId: string;
  readonly label: string;
  readonly text: string;
}

export const PREVIEW_HOST_ID = "__preview__";
export const PREVIEW_SESSION_ID = "ses_preview_nitro_n3";

const PREVIEW_DIFF = [
  "diff --git a/src/runtime/hostLink.ts b/src/runtime/hostLink.ts",
  "index 91a2c04..e7b41d2 100644",
  "--- a/src/runtime/hostLink.ts",
  "+++ b/src/runtime/hostLink.ts",
  "@@ -18,9 +18,12 @@ export const FOREGROUND_WAKE_RACE_DELAY_MS = 150;",
  " export async function wakeAndRacePairedHosts(hostId?: string) {",
  "-  const states = await hostLink.raceHosts(hostId);",
  "-  return states;",
  "+  const started = Date.now();",
  "+  const states = await hostLink.raceHosts(hostId);",
  "+  await durableOutbox.flushNow();",
  "+  return { states, elapsedMs: Date.now() - started };",
  " }",
  "diff --git a/Modules/PsiTerminal/android/src/main/cpp/PsiTerminalJni.cpp b/Modules/PsiTerminal/android/src/main/cpp/PsiTerminalJni.cpp",
  "index 1234567..89abcde 100644",
  "--- a/Modules/PsiTerminal/android/src/main/cpp/PsiTerminalJni.cpp",
  "+++ b/Modules/PsiTerminal/android/src/main/cpp/PsiTerminalJni.cpp",
  "@@ -42,5 +42,7 @@ static constexpr uint32_t kSnapshotMagic = 0x54565350u; // PSVT",
  " void enableModernDecModes(GhosttyTerminal term) {",
  "+  ghostty_terminal_set_mode(term, GHOSTTY_MODE_GRAPHEME_CLUSTER, true);",
  "+  ghostty_terminal_set_mode(term, GHOSTTY_MODE_SYNCHRONIZED_OUTPUT, true);",
  " }",
  "diff --git a/src/runtime/hostLink.test.ts b/src/runtime/hostLink.test.ts",
  "index 1111111..2222222 100644",
  "--- a/src/runtime/hostLink.test.ts",
  "+++ b/src/runtime/hostLink.test.ts",
  "@@ -1,4 +1,6 @@",
  " import { expect, test } from 'vitest';",
  "+test('wake race flushes durable outbox', () => {",
  "+  expect(150).toBeLessThan(250);",
  "+});",
].join("\n");

const PREVIEW_FILES: ReadonlyArray<DaemonFileEntry> = [
  { name: "Modules", path: "Modules", kind: "dir" },
  { name: "src", path: "src", kind: "dir" },
  { name: "src/App.tsx", path: "src/App.tsx", kind: "file", sizeBytes: 6420 },
  { name: "src/runtime/hostLink.ts", path: "src/runtime/hostLink.ts", kind: "file", sizeBytes: 14210 },
  { name: "src/runtime/outbox.ts", path: "src/runtime/outbox.ts", kind: "file", sizeBytes: 11880 },
  { name: "src/ui/nativeViews.tsx", path: "src/ui/nativeViews.tsx", kind: "file", sizeBytes: 12940 },
];

const PREVIEW_FILE_CONTENTS: Record<string, string> = {
  "src/App.tsx": [
    'import { useEffect, useState } from "react";',
    'import { RegistryContext } from "@effect/atom-react";',
    'import { waveN2Registry } from "./state/atoms";',
    "",
    "export function PsionicCodeApp() {",
    '  const [tab, setTab] = useState<"Inbox" | "Thread" | "Hosts" | "Gym">("Inbox");',
    "  return null; // Pure-OLED Nitro UI shell",
    "}",
  ].join("\n"),
  "src/runtime/hostLink.ts": [
    "// Psionic Code native transport: _psionic._tcp mDNS + Tailscale + OT-14 Blind TLS",
    "export const FOREGROUND_WAKE_RACE_DELAY_MS = 150;",
    "",
    "export async function raceAllRoutes(hostId?: string): Promise<number> {",
    "  const t0 = Date.now();",
    "  return Date.now() - t0;",
    "}",
  ].join("\n"),
  "src/runtime/outbox.ts": [
    "// Durable Documents/outbox/queue.json queue: new_thread | followup | steer | approval",
    "export const OUTBOX_MAX_ACTIVE_RETRY_MS = 5 * 60 * 1000;",
  ].join("\n"),
  "src/ui/nativeViews.tsx": [
    "// Direct UIKit / AndroidX HybridViews registered via nitro-ui-renderer",
    'export const PSIONIC_BG = "#000000";',
  ].join("\n"),
};

const PREVIEW_SESSIONS: ReadonlyArray<DaemonSessionSummary> = [
  {
    id: PREVIEW_SESSION_ID,
    hostId: PREVIEW_HOST_ID,
    title: "Port Psionic Code Mobile to Nitro UI 0.6.1",
    harness: "psionic",
    model: "openagents/pq4a",
    workspacePath: "~/work/openagents/apps/psionic-mobile-nitro",
    branch: "main",
    status: "waiting_approval",
    shelf: "needs_input",
    pendingApprovalCount: 1,
    updatedAtMs: Date.now() - 45_000,
    preview: "Wave N3 native workbench wired: PsiMarkdown + RaTeX, PsiReviewDiff, PsiHighlights, libghostty-vt",
  },
  {
    id: "ses_preview_zealot_gym",
    hostId: PREVIEW_HOST_ID,
    title: "Zealot Metal FP16 Kernel Throughput Tuning",
    harness: "claude",
    model: "claude-opus-4-6",
    workspacePath: "~/work/openagents/apps/psionic-mobile/native-zealot",
    branch: "perf/metal-fp16",
    status: "running",
    shelf: "active",
    pendingApprovalCount: 0,
    updatedAtMs: Date.now() - 3 * 60_000,
    preview: "Streaming Metal shader occupancy benchmarks across 4 stages...",
  },
  {
    id: "ses_preview_coax_wire",
    hostId: PREVIEW_HOST_ID,
    title: "Coax #authority Host Proof Verification Audit",
    harness: "codex",
    model: "gpt-5.4",
    workspacePath: "~/work/openagents/runtime/local/mobile",
    branch: "main",
    status: "idle",
    shelf: "settled",
    pendingApprovalCount: 0,
    updatedAtMs: Date.now() - 28 * 60_000,
    preview: "All 6 psi_pmc_* C11 invariants verified on iOS arm64 + Android NDK 29.",
  },
];

const PREVIEW_LOG: ReadonlyArray<DaemonLogItem> = [
  {
    id: "msg-1",
    role: "user",
    text: "Wire the Wave N3 coding workbench with native PsiMarkdown, PsiReviewDiff, PsiHighlights, Git writeback, and libghostty-vt terminal.",
    timestampMs: Date.now() - 120_000,
  },
  {
    id: "tool-1",
    role: "tool",
    toolName: "Read",
    toolStatus: "done",
    toolInputPreview: "apps/psionic-mobile-nitro/Modules/PsiMarkdown/src/PsiMarkdownView.nitro.ts",
    text: "Inspected PsiMarkdownView, PsiReviewDiffView, and PsiTerminalView Nitro specs",
    timestampMs: Date.now() - 105_000,
  },
  {
    id: "tool-2",
    role: "tool",
    toolName: "Edit",
    toolStatus: "done",
    toolInputPreview: "src/ui/nativeViews.tsx (+390 lines)",
    text: "Registered native UIKit/AndroidX hybrid views and unified diff parser",
    timestampMs: Date.now() - 95_000,
  },
  {
    id: "tool-3",
    role: "tool",
    toolName: "Bash",
    toolStatus: "done",
    toolInputPreview: "pnpm --filter @openagentsinc/psionic-mobile-nitro run check",
    toolOutputPreview: "OK: verify-no-t3-leaks passed (0 leaks) · tsc --noEmit (0 errors)",
    text: "Verified zero T3 leaks and clean TypeScript compilation",
    timestampMs: Date.now() - 80_000,
  },
  {
    id: "msg-2",
    role: "assistant",
    text: [
      "### Wave N3 Coding Workbench Ready",
      "",
      "All **5 native workbench surfaces** are mounted directly on main-thread Hermes + UIKit/AndroidX:",
      "",
      "- **Chat**: `PsiMarkdownView` with 14 tree-sitter grammars & RaTeX math: $\\text{RTT}_{\\text{wake}} \\le 150\\,\\text{ms}$",
      "- **Review**: `PsiReviewDiffView` CoreGraphics/Canvas renderer with `#RRGGBBAA` fix & tap-line comments",
      "- **Files**: `PsiHighlights` wasm2c C++ lexer across 153 languages",
      "- **Git**: `Pull --ff-only`, `Stage`, `Commit`, `Push` over authenticated `PsiHostLink`",
      "- **Terminal**: `PsiTerminalView` powered by `libghostty-vt 1.0.2`",
      "",
      "```typescript",
      "const res = await daemonApi.sendPrompt(hostId, sessionId, {",
      '  prompt: "Run cargo test && git status",',
      '  permissionMode: "bypassPermissions",',
      "  clientMessageId,",
      "});",
      "```",
    ].join("\n"),
    timestampMs: Date.now() - 60_000,
  },
  {
    id: "approval-1",
    role: "approval",
    text: "Approve push of Wave N3 workbench branch to origin/main",
    approval: {
      approvalId: "appr_preview_push_1",
      kind: "command",
      toolName: "Bash",
      title: "Run git push origin main",
      summary: "Push verified Wave N3 commit after prepush checks pass.",
      commandPreview: "git push origin main",
    },
    timestampMs: Date.now() - 45_000,
  },
];

const PREVIEW_GIT_STATUS: DaemonGitStatus = {
  branch: "main",
  ahead: 1,
  behind: 0,
  clean: false,
  lastCommitSubject: "feat(psionic-mobile-nitro): complete Wave N2 transport & E2EE push",
  changes: [
    { path: "src/ui/nativeViews.tsx", status: "A", staged: true },
    { path: "src/runtime/daemonApi.ts", status: "A", staged: true },
    { path: "src/features/thread/ThreadScreen.tsx", status: "M", staged: false },
    { path: "src/features/review/ReviewScreen.tsx", status: "M", staged: false },
  ],
};

const PREVIEW_PTY_SCROLLBACK = [
  "\x1b[1;36mpsi@studio-mac\x1b[0m \x1b[32m~/work/openagents/apps/psionic-mobile-nitro\x1b[0m \x1b[33m(main)\x1b[0m\r\n",
  "$ pnpm run check\r\n",
  "\x1b[32mOK:\x1b[0m verify-no-t3-leaks passed (0 leaks)\r\n",
  "\x1b[32mOK:\x1b[0m tsc --noEmit passed (0 errors)\r\n",
  "$ \x1b[36mlibghostty-vt 1.0.2 ready · DEC 2027/1007/2026 active\x1b[0m\r\n",
  "$ ",
].join("");

// ---- Workbench Atoms ----

export const sessionsAtom = Atom.keepAlive(Atom.make<ReadonlyArray<DaemonSessionSummary>>([]));
export const activeSessionIdAtom = Atom.keepAlive(Atom.make<string | undefined>(undefined));
export const activeThreadSubTabAtom = Atom.keepAlive(Atom.make<ThreadSubTab>("chat"));
export const activeLogAtom = Atom.keepAlive(Atom.make<ReadonlyArray<DaemonLogItem>>([]));
export const activeDiffAtom = Atom.keepAlive(Atom.make<string>(""));
export const activeDiffScopeAtom = Atom.keepAlive(Atom.make<DiffScope>("all"));
export const reviewHideTestsAtom = Atom.keepAlive(Atom.make<boolean>(false));
export const inlineReviewCommentsAtom = Atom.keepAlive(
  Atom.make<Readonly<Record<string, ReadonlyArray<InlineReviewComment>>>>({}),
);
export const workspaceFilesAtom = Atom.keepAlive(Atom.make<ReadonlyArray<DaemonFileEntry>>([]));
export const workspaceDirAtom = Atom.keepAlive(Atom.make<string>(""));
export const activeFilePathAtom = Atom.keepAlive(Atom.make<string | undefined>(undefined));
export const activeFileContentAtom = Atom.keepAlive(Atom.make<string>(""));
export const activeGitStatusAtom = Atom.keepAlive(Atom.make<DaemonGitStatus | undefined>(undefined));
export const gitOutputAtom = Atom.keepAlive(Atom.make<string | undefined>(undefined));
export const activePtysAtom = Atom.keepAlive(Atom.make<ReadonlyArray<DaemonPtySummary>>([]));
export const activePtyIdAtom = Atom.keepAlive(Atom.make<string | undefined>(undefined));
export const ptyOutputByIdAtom = Atom.keepAlive(
  Atom.make<Readonly<Record<string, string>>>({}),
);

export const inboxHarnessFilterAtom = Atom.keepAlive(Atom.make<string>("all"));
export const inboxSearchQueryAtom = Atom.keepAlive(Atom.make<string>(""));
export const workbenchLoadingAtom = Atom.keepAlive(Atom.make<boolean>(false));
export const workbenchErrorAtom = Atom.keepAlive(Atom.make<string | undefined>(undefined));
export const previewModeAtom = Atom.keepAlive(Atom.make<boolean>(false));
export const composerDraftAtom = Atom.keepAlive(Atom.make<string>(""));

let activeEventUnsub: (() => void) | undefined;

function getEffectiveHostId(): string | undefined {
  const active = waveN2Registry.get(activeHostIdAtom);
  if (active) return active;
  const paired = waveN2Registry.get(pairedHostsAtom);
  return paired[0]?.hostId;
}

export function loadPreviewWorkbench(): void {
  waveN2Registry.set(previewModeAtom, true);
  waveN2Registry.set(workbenchErrorAtom, undefined);
  waveN2Registry.set(sessionsAtom, PREVIEW_SESSIONS);
  waveN2Registry.set(activeSessionIdAtom, PREVIEW_SESSION_ID);
  waveN2Registry.set(activeLogAtom, PREVIEW_LOG);
  waveN2Registry.set(activeDiffAtom, PREVIEW_DIFF);
  waveN2Registry.set(workspaceDirAtom, "");
  waveN2Registry.set(workspaceFilesAtom, PREVIEW_FILES);
  waveN2Registry.set(activeFilePathAtom, "src/runtime/hostLink.ts");
  waveN2Registry.set(activeFileContentAtom, PREVIEW_FILE_CONTENTS["src/runtime/hostLink.ts"] ?? "");
  waveN2Registry.set(activeGitStatusAtom, PREVIEW_GIT_STATUS);
  waveN2Registry.set(activePtysAtom, [
    {
      ptyId: "pty_preview_1",
      title: "zsh · studio-mac",
      cols: 80,
      rows: 24,
      running: true,
      scrollback: PREVIEW_PTY_SCROLLBACK,
    },
  ]);
  waveN2Registry.set(activePtyIdAtom, "pty_preview_1");
  waveN2Registry.set(ptyOutputByIdAtom, { pty_preview_1: PREVIEW_PTY_SCROLLBACK });
}

export async function refreshInbox(): Promise<void> {
  const hostId = getEffectiveHostId();
  if (!hostId) {
    if (waveN2Registry.get(sessionsAtom).length === 0) {
      loadPreviewWorkbench();
    }
    return;
  }
  waveN2Registry.set(workbenchLoadingAtom, true);
  waveN2Registry.set(workbenchErrorAtom, undefined);
  try {
    const list = await daemonApi.listSessions(hostId);
    waveN2Registry.set(previewModeAtom, false);
    waveN2Registry.set(sessionsAtom, list);
    if (!waveN2Registry.get(activeSessionIdAtom) && list[0]) {
      waveN2Registry.set(activeSessionIdAtom, list[0].id);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    waveN2Registry.set(workbenchErrorAtom, msg);
    if (waveN2Registry.get(sessionsAtom).length === 0) {
      loadPreviewWorkbench();
    }
  } finally {
    waveN2Registry.set(workbenchLoadingAtom, false);
  }
}

export async function openSession(sessionId: string): Promise<void> {
  waveN2Registry.set(activeSessionIdAtom, sessionId);
  waveN2Registry.set(workbenchErrorAtom, undefined);
  if (waveN2Registry.get(previewModeAtom) || sessionId.startsWith("ses_preview_")) {
    waveN2Registry.set(activeLogAtom, PREVIEW_LOG);
    waveN2Registry.set(activeDiffAtom, PREVIEW_DIFF);
    waveN2Registry.set(activeGitStatusAtom, PREVIEW_GIT_STATUS);
    return;
  }
  const hostId = getEffectiveHostId();
  if (!hostId) return;
  waveN2Registry.set(workbenchLoadingAtom, true);
  try {
    const [log, diff, git, files, ptys] = await Promise.allSettled([
      daemonApi.getSessionLog(hostId, sessionId),
      daemonApi.getSessionDiff(hostId, sessionId, waveN2Registry.get(activeDiffScopeAtom)),
      daemonApi.getGitStatus(hostId, sessionId),
      daemonApi.listWorkspaceFiles(hostId, sessionId, ""),
      daemonApi.listPtys(hostId, sessionId),
    ]);
    if (log.status === "fulfilled") waveN2Registry.set(activeLogAtom, log.value);
    if (diff.status === "fulfilled") waveN2Registry.set(activeDiffAtom, diff.value);
    if (git.status === "fulfilled") waveN2Registry.set(activeGitStatusAtom, git.value);
    if (files.status === "fulfilled") {
      waveN2Registry.set(workspaceDirAtom, "");
      waveN2Registry.set(workspaceFilesAtom, files.value);
    }
    if (ptys.status === "fulfilled") {
      waveN2Registry.set(activePtysAtom, ptys.value);
      if (ptys.value[0]) {
        waveN2Registry.set(activePtyIdAtom, ptys.value[0].ptyId);
        if (ptys.value[0].scrollback) {
          waveN2Registry.set(ptyOutputByIdAtom, {
            ...waveN2Registry.get(ptyOutputByIdAtom),
            [ptys.value[0].ptyId]: ptys.value[0].scrollback,
          });
        }
      }
    }
  } catch (err) {
    waveN2Registry.set(workbenchErrorAtom, err instanceof Error ? err.message : String(err));
  } finally {
    waveN2Registry.set(workbenchLoadingAtom, false);
  }
}

export async function createNewSession(title?: string): Promise<string | undefined> {
  const hostId = getEffectiveHostId();
  if (!hostId || waveN2Registry.get(previewModeAtom)) {
    const id = `ses_preview_${Date.now()}`;
    const created: DaemonSessionSummary = {
      id,
      hostId: PREVIEW_HOST_ID,
      title: title?.trim() || "New Psionic Thread",
      harness: "psionic",
      model: "openagents/pq4a",
      branch: "main",
      status: "idle",
      shelf: "active",
      pendingApprovalCount: 0,
      updatedAtMs: Date.now(),
    };
    waveN2Registry.set(sessionsAtom, [created, ...waveN2Registry.get(sessionsAtom)]);
    waveN2Registry.set(activeSessionIdAtom, id);
    waveN2Registry.set(activeLogAtom, []);
    return id;
  }
  const created = await daemonApi.createSession(hostId, {
    title: title?.trim() || undefined,
    permissionMode: "bypassPermissions",
  });
  waveN2Registry.set(sessionsAtom, [created, ...waveN2Registry.get(sessionsAtom)]);
  await openSession(created.id);
  return created.id;
}

export async function sendThreadPrompt(promptText: string, steer = false): Promise<void> {
  const trimmed = promptText.trim();
  if (!trimmed) return;
  const sessionId = waveN2Registry.get(activeSessionIdAtom) ?? PREVIEW_SESSION_ID;
  const optimistic: DaemonLogItem = {
    id: `local-${Date.now()}`,
    role: "user",
    text: trimmed,
    timestampMs: Date.now(),
  };
  waveN2Registry.set(activeLogAtom, [...waveN2Registry.get(activeLogAtom), optimistic]);
  waveN2Registry.set(composerDraftAtom, "");

  if (waveN2Registry.get(previewModeAtom)) {
    const reply: DaemonLogItem = {
      id: `preview-reply-${Date.now()}`,
      role: "assistant",
      text: `Queued prompt on **Preview Workbench** (\`bypassPermissions\`):\n\n> ${trimmed}\n\nPair a live \`PsionicDaemonServer\` on the **Hosts** tab to stream real turns over \`_psionic._tcp\` or Tailscale.`,
      timestampMs: Date.now(),
    };
    waveN2Registry.set(activeLogAtom, [...waveN2Registry.get(activeLogAtom), reply]);
    return;
  }

  const hostId = getEffectiveHostId();
  if (!hostId) return;

  durableOutbox.enqueue({
    kind: steer ? "steer" : "followup",
    hostId,
    sessionId,
    prompt: trimmed,
    permissionMode: "bypassPermissions",
  });
  await durableOutbox.flushNow();
}

export async function abortActiveTurn(): Promise<void> {
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId || waveN2Registry.get(previewModeAtom)) return;
  await daemonApi.abortSession(hostId, sessionId);
}

export async function respondToApproval(
  approvalId: string,
  decision: "allow" | "allow_always" | "deny",
): Promise<void> {
  const sessionId = waveN2Registry.get(activeSessionIdAtom) ?? PREVIEW_SESSION_ID;
  // Optimistically remove settled approval card from log
  waveN2Registry.set(
    activeLogAtom,
    waveN2Registry
      .get(activeLogAtom)
      .filter((item) => item.approval?.approvalId !== approvalId),
  );
  if (waveN2Registry.get(previewModeAtom)) return;
  const hostId = getEffectiveHostId();
  if (!hostId) return;
  durableOutbox.enqueue({
    kind: "approval",
    hostId,
    sessionId,
    approvalId,
    approvalDecision: decision,
  });
  await durableOutbox.flushNow();
}

export async function refreshDiff(scope: DiffScope): Promise<void> {
  waveN2Registry.set(activeDiffScopeAtom, scope);
  if (waveN2Registry.get(previewModeAtom)) return;
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId) return;
  const diff = await daemonApi.getSessionDiff(hostId, sessionId, scope);
  waveN2Registry.set(activeDiffAtom, diff);
}

export function addInlineReviewComment(comment: Omit<InlineReviewComment, "id">): void {
  const current = waveN2Registry.get(inlineReviewCommentsAtom);
  const existing = current[comment.rowId] ?? [];
  const next: InlineReviewComment = {
    ...comment,
    id: `rc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  };
  waveN2Registry.set(inlineReviewCommentsAtom, {
    ...current,
    [comment.rowId]: [...existing, next],
  });
}

export async function browseWorkspaceDir(dirPath: string): Promise<void> {
  waveN2Registry.set(workspaceDirAtom, dirPath);
  if (waveN2Registry.get(previewModeAtom)) {
    waveN2Registry.set(workspaceFilesAtom, PREVIEW_FILES);
    return;
  }
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId) return;
  const entries = await daemonApi.listWorkspaceFiles(hostId, sessionId, dirPath);
  waveN2Registry.set(workspaceFilesAtom, entries);
}

export async function openWorkspaceFile(filePath: string): Promise<void> {
  waveN2Registry.set(activeFilePathAtom, filePath);
  if (waveN2Registry.get(previewModeAtom)) {
    waveN2Registry.set(
      activeFileContentAtom,
      PREVIEW_FILE_CONTENTS[filePath] ?? `// Preview content for ${filePath}\n`,
    );
    return;
  }
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId) return;
  const content = await daemonApi.readWorkspaceFile(hostId, sessionId, filePath);
  waveN2Registry.set(activeFileContentAtom, content);
}

export async function runGitWriteback(
  action: DaemonGitAction,
  payload?: Record<string, unknown>,
): Promise<void> {
  if (waveN2Registry.get(previewModeAtom)) {
    waveN2Registry.set(gitOutputAtom, `[Preview] git ${action} simulated cleanly`);
    return;
  }
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId) return;
  const out = await daemonApi.runGitAction(hostId, sessionId, action, payload);
  waveN2Registry.set(gitOutputAtom, out);
  const status = await daemonApi.getGitStatus(hostId, sessionId);
  waveN2Registry.set(activeGitStatusAtom, status);
}

export async function ensureActivePty(cols = 80, rows = 24): Promise<string | undefined> {
  const existing = waveN2Registry.get(activePtyIdAtom);
  if (existing) return existing;
  if (waveN2Registry.get(previewModeAtom)) {
    waveN2Registry.set(activePtyIdAtom, "pty_preview_1");
    return "pty_preview_1";
  }
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId) return undefined;
  const created = await daemonApi.createPty(hostId, sessionId, cols, rows);
  waveN2Registry.set(activePtysAtom, [...waveN2Registry.get(activePtysAtom), created]);
  waveN2Registry.set(activePtyIdAtom, created.ptyId);
  return created.ptyId;
}

export async function sendActivePtyInput(data: string): Promise<void> {
  const ptyId = waveN2Registry.get(activePtyIdAtom);
  if (!ptyId) return;
  if (waveN2Registry.get(previewModeAtom)) {
    const prev = waveN2Registry.get(ptyOutputByIdAtom)[ptyId] ?? "";
    const echoed = data === "\r" ? "\r\n$ " : data === "\x03" ? "^C\r\n$ " : data;
    waveN2Registry.set(ptyOutputByIdAtom, {
      ...waveN2Registry.get(ptyOutputByIdAtom),
      [ptyId]: prev + echoed,
    });
    return;
  }
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  if (!hostId || !sessionId) return;
  await daemonApi.sendPtyInput(hostId, sessionId, ptyId, data);
}

export async function resizeActivePty(cols: number, rows: number): Promise<void> {
  if (waveN2Registry.get(previewModeAtom)) return;
  const hostId = getEffectiveHostId();
  const sessionId = waveN2Registry.get(activeSessionIdAtom);
  const ptyId = waveN2Registry.get(activePtyIdAtom);
  if (!hostId || !sessionId || !ptyId) return;
  await daemonApi.resizePty(hostId, sessionId, ptyId, cols, rows);
}

export async function subscribeActiveHostEvents(): Promise<void> {
  if (activeEventUnsub) {
    activeEventUnsub();
    activeEventUnsub = undefined;
  }
  const hostId = getEffectiveHostId();
  if (!hostId || waveN2Registry.get(previewModeAtom)) return;
  try {
    activeEventUnsub = await daemonApi.subscribeEvents(hostId, (frame) => {
      const eventType = typeof frame.type === "string" ? frame.type : typeof frame.event === "string" ? frame.event : "";
      if (eventType.includes("pty") && typeof frame.ptyId === "string" && typeof frame.data === "string") {
        const prev = waveN2Registry.get(ptyOutputByIdAtom)[frame.ptyId] ?? "";
        waveN2Registry.set(ptyOutputByIdAtom, {
          ...waveN2Registry.get(ptyOutputByIdAtom),
          [frame.ptyId]: prev + frame.data,
        });
        return;
      }
      if (eventType.includes("session") || eventType.includes("turn") || eventType.includes("approval")) {
        const sid = waveN2Registry.get(activeSessionIdAtom);
        if (sid) {
          void openSession(sid);
        }
      }
    });
  } catch {
    // Non-fatal: daemon may be offline; foreground wake-race will reconnect.
  }
}

export function teardownWorkbenchEvents(): void {
  if (activeEventUnsub) {
    activeEventUnsub();
    activeEventUnsub = undefined;
  }
}
