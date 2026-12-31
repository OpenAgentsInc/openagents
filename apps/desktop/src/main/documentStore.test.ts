import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopDocumentStore } from "./documentStore.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "oa-docstore-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("DesktopDocumentStore hardening", () => {
  it("atomically writes and reads confined files without leaving temp artifacts", () => {
    const root = makeTempDir();
    const store = new DesktopDocumentStore(root);

    store.writeSync("config/settings.json", JSON.stringify({ theme: "dark" }));
    expect(store.readSync("config/settings.json")).toBe('{"theme":"dark"}');

    // Overwrite atomically and verify no `.tmp` files remain.
    store.writeSync("config/settings.json", JSON.stringify({ theme: "light" }));
    expect(store.readSync("config/settings.json")).toBe('{"theme":"light"}');

    const entries = fs.readdirSync(path.join(root, "config"));
    expect(entries).toEqual(["settings.json"]);
  });

  it("cleans up temp files and preserves existing state when rename fails", () => {
    const root = makeTempDir();
    const store = new DesktopDocumentStore(root);

    // Create a directory at the target path so `fs.renameSync(tmpFile, targetDir)` fails (EISDIR/ENOTDIR).
    const blockingDir = path.join(root, "locked");
    fs.mkdirSync(blockingDir, { recursive: true });
    fs.writeFileSync(path.join(blockingDir, "keep.txt"), "intact", "utf8");

    expect(() => store.writeSync("locked", "should-fail")).toThrow();

    // No orphaned `.tmp` files should remain in root, and existing content is untouched.
    const rootEntries = fs.readdirSync(root);
    expect(rootEntries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(fs.readFileSync(path.join(blockingDir, "keep.txt"), "utf8")).toBe("intact");
  });

  it("blocks path traversal, root self-reference, absolute paths, and NUL bytes", () => {
    const store = new DesktopDocumentStore(makeTempDir());

    expect(() => store.resolveConfinedPath("")).toThrow();
    expect(() => store.resolveConfinedPath(".")).toThrow();
    expect(() => store.resolveConfinedPath("./")).toThrow();
    expect(() => store.resolveConfinedPath("../outside.json")).toThrow();
    expect(() => store.resolveConfinedPath("a/b/../../../outside.json")).toThrow();
    expect(() => store.resolveConfinedPath("/etc/passwd")).toThrow();
    expect(() => store.resolveConfinedPath("safe\0.json")).toThrow();
  });

  it("blocks symlink escapes through intermediate directories and target symlinks", () => {
    const root = makeTempDir("oa-docstore-root-");
    const outside = makeTempDir("oa-docstore-outside-");
    const outsideSecret = path.join(outside, "secret.txt");
    fs.writeFileSync(outsideSecret, "TOP_SECRET", "utf8");

    // 1. Intermediate directory symlink pointing outside root
    fs.symlinkSync(outside, path.join(root, "escape-dir"));
    // 2. Direct file symlink pointing outside root
    fs.symlinkSync(outsideSecret, path.join(root, "escape-file.txt"));
    // 3. Dangling symlink pointing to non-existent path outside root
    fs.symlinkSync(path.join(outside, "nonexistent.json"), path.join(root, "dangling.json"));

    const store = new DesktopDocumentStore(root);

    expect(() => store.resolveConfinedPath("escape-dir/secret.txt")).toThrow(/symlink/i);
    expect(() => store.readSync("escape-dir/secret.txt")).toThrow(/symlink/i);
    expect(() => store.writeSync("escape-dir/pwned.json", '{"pwn":true}')).toThrow(/symlink/i);
    expect(fs.existsSync(path.join(outside, "pwned.json"))).toBe(false);

    expect(() => store.resolveConfinedPath("escape-file.txt")).toThrow(/symlink/i);
    expect(() => store.readSync("escape-file.txt")).toThrow(/symlink/i);
    expect(() => store.writeSync("escape-file.txt", "overwrite")).toThrow(/symlink/i);
    expect(fs.readFileSync(outsideSecret, "utf8")).toBe("TOP_SECRET");

    expect(() => store.resolveConfinedPath("dangling.json")).toThrow(/symlink/i);
    expect(() => store.writeSync("dangling.json", "overwrite")).toThrow(/symlink/i);
  });

  it("recovers gracefully from corrupt, truncated, or missing JSON state files", () => {
    const root = makeTempDir();
    const store = new DesktopDocumentStore(root);
    const fallback = { version: 1, items: [] as string[] };

    // Missing file returns fallback.
    expect(store.readJsonSync("state.json", fallback)).toEqual(fallback);

    // Empty / whitespace file returns fallback.
    store.writeSync("empty.json", "   \n  ");
    expect(store.readJsonSync("empty.json", fallback)).toEqual(fallback);

    // Truncated / corrupt JSON returns fallback without throwing.
    store.writeSync("corrupt.json", '{"version": 1, "items": ["a"');
    expect(store.readJsonSync("corrupt.json", fallback)).toEqual(fallback);

    // Valid JSON written via writeJsonSync round-trips cleanly.
    store.writeJsonSync("valid.json", { version: 2, items: ["ok"] });
    expect(store.readJsonSync("valid.json", fallback)).toEqual({ version: 2, items: ["ok"] });

    // Security boundary still fails closed on traversal even via readJsonSync.
    expect(() => store.readJsonSync("../escape.json", fallback)).toThrow();
  });
});
