import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function isWithinRoot(candidate: string, rootReal: string): boolean {
  return candidate === rootReal || candidate.startsWith(`${rootReal}${path.sep}`);
}

function isStrictlyInsideRoot(candidate: string, rootReal: string): boolean {
  return candidate.startsWith(`${rootReal}${path.sep}`);
}

/**
 * Path-traversal-hardened document file store backing `PlatformBridge`'s
 * `readDocumentFileSync` / `writeDocumentFile` inside `userData/documents/`.
 */
export class DesktopDocumentStore {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
  }

  resolveConfinedPath(relPath: string): string {
    if (typeof relPath !== "string" || relPath.length === 0 || relPath.includes("\0")) {
      throw new Error("Invalid document path");
    }
    if (path.isAbsolute(relPath) || relPath.startsWith("\\")) {
      throw new Error("Absolute document paths are not allowed");
    }
    const normalized = path.normalize(relPath);
    const segments = normalized.split(/[\\/]+/);
    if (segments.some((seg) => seg === "..")) {
      throw new Error("Parent directory traversal is not allowed");
    }
    const rootReal = fs.realpathSync(this.rootDir);
    const target = path.resolve(rootReal, normalized);
    if (!isStrictlyInsideRoot(target, rootReal)) {
      throw new Error("Document path escapes storage root");
    }

    // Walk every existing path component from rootReal down to target to block
    // symlink escapes in both intermediate directories and the final target.
    const relSegments = path.relative(rootReal, target).split(path.sep).filter(Boolean);
    let current = rootReal;
    for (const segment of relSegments) {
      current = path.join(current, segment);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(current);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          break;
        }
        throw err;
      }

      if (stat.isSymbolicLink()) {
        let resolvedLink: string;
        try {
          resolvedLink = fs.realpathSync(current);
        } catch {
          throw new Error("Document path traverses a broken symlink");
        }
        if (!isWithinRoot(resolvedLink, rootReal)) {
          throw new Error("Document path escapes storage root via symlink");
        }
      }
    }

    return target;
  }

  readSync(relPath: string): string | undefined {
    const target = this.resolveConfinedPath(relPath);
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        return undefined;
      }
      return fs.readFileSync(target, "utf8");
    } catch {
      return undefined;
    }
  }

  readJsonSync<T>(relPath: string, fallback: T): T {
    const raw = this.readSync(relPath);
    if (raw === undefined || raw.trim().length === 0) {
      return fallback;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  writeSync(relPath: string, content: string): void {
    const target = this.resolveConfinedPath(relPath);
    const rootReal = fs.realpathSync(this.rootDir);
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dirReal = fs.realpathSync(dir);
    if (!isWithinRoot(dirReal, rootReal)) {
      throw new Error("Document path escapes storage root via symlink");
    }

    const tmp = path.join(
      dirReal,
      `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
    );
    let fd: number | null = null;
    try {
      fd = fs.openSync(
        tmp,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600,
      );
      fs.writeFileSync(fd, content, { encoding: "utf8" });
      try {
        fs.fsyncSync(fd);
      } catch (fsyncErr) {
        const code = (fsyncErr as NodeJS.ErrnoException | null)?.code;
        if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EROFS") {
          throw fsyncErr;
        }
      }
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmp, target);
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore secondary close failure.
        }
      }
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Ignore secondary cleanup failure.
      }
      throw err;
    }
  }

  writeJsonSync(relPath: string, value: unknown): void {
    this.writeSync(relPath, JSON.stringify(value, null, 2));
  }
}
