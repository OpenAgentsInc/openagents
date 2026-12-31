import { describe, expect, it } from "vitest";
import { buildBreadcrumbSegments, parentDirOf } from "./fileEditorBreadcrumbs.ts";

describe("buildBreadcrumbSegments", () => {
  it("builds clickable segments rooted at activeCwd with accurate folder browsePaths", () => {
    const segments = buildBreadcrumbSegments(
      "/Users/chris/work/openagents/apps/desktop/src/renderer/desktop-sidebar.css",
      "/Users/chris/work/openagents",
    );

    expect(segments.map((s) => s.label)).toEqual([
      "openagents",
      "apps",
      "desktop",
      "src",
      "renderer",
      "desktop-sidebar.css",
    ]);

    expect(segments[0]).toEqual({
      label: "openagents",
      path: "/Users/chris/work/openagents",
      browsePath: "/Users/chris/work/openagents",
      isLeaf: false,
    });
    expect(segments[3]).toEqual({
      label: "src",
      path: "/Users/chris/work/openagents/apps/desktop/src",
      browsePath: "/Users/chris/work/openagents/apps/desktop/src",
      isLeaf: false,
    });
    expect(segments[5]).toEqual({
      label: "desktop-sidebar.css",
      path: "/Users/chris/work/openagents/apps/desktop/src/renderer/desktop-sidebar.css",
      browsePath: "/Users/chris/work/openagents/apps/desktop/src/renderer",
      isLeaf: true,
    });
  });

  it("truncates deep paths outside activeCwd while preserving exact full paths", () => {
    const segments = buildBreadcrumbSegments(
      "/Users/chris/work/other/a/b/c/file.ts",
      "/Users/chris/work/openagents",
    );

    expect(segments.map((s) => s.label)).toEqual(["…", "other", "a", "b", "c", "file.ts"]);
    expect(segments[0]).toEqual({
      label: "…",
      path: "/Users/chris/work",
      browsePath: "/Users/chris/work",
      isLeaf: false,
      isEllipsis: true,
    });
    expect(segments[1]?.browsePath).toBe("/Users/chris/work/other");
    expect(segments[5]?.browsePath).toBe("/Users/chris/work/other/a/b/c");
  });
});

describe("parentDirOf", () => {
  it("resolves parent directories cleanly up to root", () => {
    expect(parentDirOf("/Users/chris/work/openagents")).toBe("/Users/chris/work");
    expect(parentDirOf("/Users/chris/")).toBe("/Users");
    expect(parentDirOf("/Users")).toBe("/");
    expect(parentDirOf("/")).toBe("/");
  });
});
