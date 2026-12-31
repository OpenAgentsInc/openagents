export interface BreadcrumbSegment {
  readonly label: string;
  readonly path: string;
  readonly browsePath: string;
  readonly isLeaf: boolean;
  readonly isEllipsis?: boolean;
}

export function basenameOf(filePath: string): string {
  const trimmed = filePath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function parentDirOf(filePath: string): string {
  const normalized = filePath.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return "/";
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return "/";
  return normalized.slice(0, idx);
}

export function buildBreadcrumbSegments(
  filePath: string,
  activeCwd?: string,
): readonly BreadcrumbSegment[] {
  const normalized = filePath.replace(/\/+$/, "");
  const isAbs = normalized.startsWith("/");
  if (activeCwd) {
    const cwdNorm = activeCwd.replace(/\/+$/, "");
    if (cwdNorm && normalized.startsWith(`${cwdNorm}/`)) {
      const rootName = basenameOf(cwdNorm);
      const rel = normalized.slice(cwdNorm.length + 1).split("/").filter(Boolean);
      const segments: BreadcrumbSegment[] = [
        {
          label: rootName,
          path: cwdNorm,
          browsePath: cwdNorm,
          isLeaf: rel.length === 0,
        },
      ];
      let current = cwdNorm;
      for (let i = 0; i < rel.length; i++) {
        const part = rel[i]!;
        const parent = current;
        current = `${current}/${part}`;
        const isLeaf = i === rel.length - 1;
        segments.push({
          label: part,
          path: current,
          browsePath: isLeaf ? parent : current,
          isLeaf,
        });
      }
      return segments;
    }
  }
  const parts = normalized.split("/").filter(Boolean);
  const allSegments: BreadcrumbSegment[] = [];
  let current = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const parent = current || (isAbs ? "/" : "");
    current = isAbs ? `${current}/${part}` : current ? `${current}/${part}` : part;
    const isLeaf = i === parts.length - 1;
    allSegments.push({
      label: part,
      path: current,
      browsePath: isLeaf ? parent : current,
      isLeaf,
    });
  }
  if (allSegments.length > 6) {
    const tail = allSegments.slice(allSegments.length - 5);
    const hiddenParent = parentDirOf(tail[0]!.path);
    return [
      {
        label: "…",
        path: hiddenParent,
        browsePath: hiddenParent,
        isLeaf: false,
        isEllipsis: true,
      },
      ...tail,
    ];
  }
  return allSegments;
}
