import type { AgyModelFamily } from "@openagentsinc/shared/app";

export function shortenDisplayPath(fullPath: string): string {
  if (!fullPath) return "~";
  const match = fullPath.match(/^\/(?:Users|home)\/[^/]+(.*)$/);
  if (match) {
    return match[1] ? `~${match[1]}` : "~";
  }
  return fullPath;
}

export function filterModelFamilies(
  families: readonly AgyModelFamily[],
  query: string,
): readonly AgyModelFamily[] {
  const q = query.trim().toLowerCase();
  if (!q) return families;
  return families.filter(
    (f) => f.label.toLowerCase().includes(q) || f.familyId.toLowerCase().includes(q),
  );
}

export function filterBranchNames(
  branches: readonly string[],
  query: string,
): readonly string[] {
  const q = query.trim().toLowerCase();
  if (!q) return branches;
  return branches.filter((b) => b.toLowerCase().includes(q));
}

export function canSubmitComposer(
  value: string,
  attachmentCount: number,
  disabled = false,
): boolean {
  if (disabled) return false;
  return value.trim().length > 0 || attachmentCount > 0;
}
