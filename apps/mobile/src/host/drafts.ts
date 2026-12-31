import { getPlatformBridge } from "@openagentsinc/app-contracts";

const DRAFTS_STORAGE_KEY = "openagents.session_drafts.v1";
const MAX_DRAFTS = 40;

type DraftMap = Record<string, { readonly text: string; readonly updatedAt: number }>;

let cache: DraftMap | null = null;

function readAll(): DraftMap {
  if (cache !== null) return cache;
  try {
    const raw = getPlatformBridge()?.getSecureItem(DRAFTS_STORAGE_KEY);
    if (!raw) {
      cache = {};
      return cache;
    }
    const parsed = JSON.parse(raw) as DraftMap;
    cache = parsed && typeof parsed === "object" ? parsed : {};
    return cache;
  } catch {
    cache = {};
    return cache;
  }
}

function writeAll(next: DraftMap): void {
  const entries = Object.entries(next)
    .sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
    .slice(0, MAX_DRAFTS);
  const pruned: DraftMap = Object.fromEntries(entries);
  cache = pruned;
  try {
    getPlatformBridge()?.setSecureItem(DRAFTS_STORAGE_KEY, JSON.stringify(pruned));
  } catch {
    // Ignore storage errors outside native runtime.
  }
}

export function loadSessionDraft(sessionId: string): string {
  const all = readAll();
  return all[sessionId]?.text ?? "";
}

export function saveSessionDraft(sessionId: string, text: string): void {
  const all = { ...readAll() };
  if (text.trim().length === 0) {
    if (sessionId in all) {
      delete all[sessionId];
      writeAll(all);
    }
    return;
  }
  all[sessionId] = { text, updatedAt: Date.now() };
  writeAll(all);
}

export function clearSessionDraft(sessionId: string): void {
  saveSessionDraft(sessionId, "");
}
