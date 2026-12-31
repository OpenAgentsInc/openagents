import { describe, expect, it } from "vitest";
import {
  getGitDiffSnapshot,
  inspectWorkspace,
  isValidGitRefName,
  listWorkspaceFiles,
} from "./workspaceGit.ts";

describe("isValidGitRefName", () => {
  it("allows valid branch names and blocks option/traversal injection", () => {
    expect(isValidGitRefName("main")).toBe(true);
    expect(isValidGitRefName("feat/desktop-cwd")).toBe(true);
    expect(isValidGitRefName("--force")).toBe(false);
    expect(isValidGitRefName("a..b")).toBe(false);
    expect(isValidGitRefName("")).toBe(false);
  });
});

describe("inspectWorkspace", () => {
  it("detects git metadata for the current repository", async () => {
    const info = await inspectWorkspace(process.cwd());
    expect(info.isGitRepo).toBe(true);
    expect(info.repoRoot).toBeTruthy();
    expect(info.branch).toBeTruthy();
    expect(info.branches.length).toBeGreaterThan(0);
  });

  it("handles nonexistent directories gracefully", async () => {
    const info = await inspectWorkspace("/nonexistent/path/that/does/not/exist");
    expect(info.isGitRepo).toBe(false);
    expect(info.branch).toBeNull();
  });

  it("lists workspace files and captures git diff snapshots cleanly", async () => {
    const files = await listWorkspaceFiles(process.cwd(), "package.json", 10);
    expect(files.some((f) => f.endsWith("package.json"))).toBe(true);
    const snap = await getGitDiffSnapshot(process.cwd());
    expect(snap.isGitRepo).toBe(true);
    expect(snap.branch).toBeTruthy();
  });
});
