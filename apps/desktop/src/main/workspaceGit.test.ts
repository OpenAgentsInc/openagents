import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getGitDiffSnapshot,
  inspectWorkspace,
  isValidGitRefName,
  listWorkspaceDirectory,
  listWorkspaceFiles,
  switchGitBranch,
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

describe("switchGitBranch", () => {
  it("creates and checks out a new branch when create=true, and switches back", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-branch-test-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: tmpDir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: tmpDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpDir });
      fs.writeFileSync(path.join(tmpDir, "README.md"), "hello\n");
      execFileSync("git", ["add", "README.md"], { cwd: tmpDir });
      execFileSync("git", ["commit", "-m", "init"], { cwd: tmpDir, stdio: "ignore" });

      const missingRes = await switchGitBranch(tmpDir, "bobo");
      expect(missingRes.ok).toBe(false);

      const createRes = await switchGitBranch(tmpDir, "bobo", true);
      expect(createRes.ok).toBe(true);

      const infoAfterCreate = await inspectWorkspace(tmpDir);
      expect(infoAfterCreate.branch).toBe("bobo");
      expect(infoAfterCreate.branches).toContain("bobo");
      expect(infoAfterCreate.branches).toContain("main");

      const switchBackRes = await switchGitBranch(tmpDir, "main");
      expect(switchBackRes.ok).toBe(true);
      const infoAfterSwitch = await inspectWorkspace(tmpDir);
      expect(infoAfterSwitch.branch).toBe("main");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("listWorkspaceDirectory", () => {
  it("lists folders before files case-insensitively and skips .git", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dir-list-test-"));
    try {
      fs.mkdirSync(path.join(tmpDir, ".git"));
      fs.mkdirSync(path.join(tmpDir, "zeta"));
      fs.mkdirSync(path.join(tmpDir, "Alpha"));
      fs.writeFileSync(path.join(tmpDir, "b.ts"), "export const b = 1;\n");
      fs.writeFileSync(path.join(tmpDir, "A.md"), "# A\n");

      const res = listWorkspaceDirectory(tmpDir);
      expect(res.ok).toBe(true);
      expect(res.entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory }))).toEqual([
        { name: "Alpha", isDirectory: true },
        { name: "zeta", isDirectory: true },
        { name: "A.md", isDirectory: false },
        { name: "b.ts", isDirectory: false },
      ]);

      const fileRes = listWorkspaceDirectory(path.join(tmpDir, "b.ts"));
      expect(fileRes.ok).toBe(false);
      expect(fileRes.error).toContain("not a directory");

      const missingRes = listWorkspaceDirectory(path.join(tmpDir, "does-not-exist"));
      expect(missingRes.ok).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
