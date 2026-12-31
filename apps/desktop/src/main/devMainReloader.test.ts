import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DesktopDevMainStatus } from "@openagentsinc/app-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CommandRunner,
  DesktopDevMainReloader,
  type RelaunchSpawner,
} from "./devMainReloader.ts";

function makeFakeRepo(): { readonly repoRoot: string; readonly desktopDir: string } {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-dev-reloader-"));
  const desktopDir = path.join(repoRoot, "apps", "desktop");
  fs.mkdirSync(path.join(desktopDir, "dist", "main"), { recursive: true });
  fs.writeFileSync(path.join(desktopDir, "package.json"), JSON.stringify({ name: "@openagentsinc/desktop" }));
  fs.writeFileSync(path.join(desktopDir, "dist", "main", "index.cjs"), "// built main\n");
  return { repoRoot, desktopDir };
}

describe("DesktopDevMainReloader", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.useRealTimers();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is strictly disabled in packaged production builds (zero commands, never quits)", async () => {
    const runCommand = vi.fn<CommandRunner>();
    const spawnRelaunch = vi.fn<RelaunchSpawner>();
    const quitApp = vi.fn();

    const reloader = new DesktopDevMainReloader({
      isPackaged: true,
      runCommand,
      spawnRelaunch,
      quitApp,
    });

    reloader.start();
    const status = await reloader.checkNow();
    const reloadRes = await reloader.reload();
    reloader.stop();

    expect(status.enabled).toBe(false);
    expect(status.stale).toBe(false);
    expect(reloadRes.ok).toBe(false);
    expect(runCommand).not.toHaveBeenCalled();
    expect(spawnRelaunch).not.toHaveBeenCalled();
    expect(quitApp).not.toHaveBeenCalled();
  });

  it("stays disabled when checkout is not on the main branch", async () => {
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    const runCommand: CommandRunner = async (_cmd, args) => {
      const key = args.join(" ");
      if (key === "rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "rev-parse HEAD") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "feat/something\n", stderr: "" };
      return { ok: false, stdout: "", stderr: "unexpected" };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      runCommand,
      quitApp: vi.fn(),
    });

    const status = await reloader.checkNow();
    expect(status.enabled).toBe(false);
    expect(status.stale).toBe(false);
  });

  it("reports up-to-date when main matches the boot commit", async () => {
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    const runCommand: CommandRunner = async (_cmd, args) => {
      const key = args.join(" ");
      if (key === "rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "rev-parse HEAD") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "main\n", stderr: "" };
      if (key === "fetch origin main --quiet") return { ok: true, stdout: "", stderr: "" };
      if (key === "rev-parse --verify origin/main") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      return { ok: false, stdout: "", stderr: `unexpected: ${key}` };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      runCommand,
      quitApp: vi.fn(),
    });

    const status = await reloader.checkNow();
    expect(status.enabled).toBe(true);
    expect(status.stale).toBe(false);
    expect(status.aheadCount).toBe(0);
    expect(status.needsPull).toBe(false);
    expect(status.phase).toBe("idle");
  });

  it("detects when origin/main advances ahead of the boot commit", async () => {
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    const runCommand: CommandRunner = async (_cmd, args) => {
      const key = args.join(" ");
      if (key === "rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "rev-parse HEAD") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "main\n", stderr: "" };
      if (key === "fetch origin main --quiet") return { ok: true, stdout: "", stderr: "" };
      if (key === "rev-parse --verify origin/main") return { ok: true, stdout: "bbbb2222\n", stderr: "" };
      if (key === "rev-list --count HEAD..origin/main") return { ok: true, stdout: "2\n", stderr: "" };
      if (key === "rev-list --count aaaa1111..bbbb2222") return { ok: true, stdout: "2\n", stderr: "" };
      if (key === "log -1 --format=%s bbbb2222") return { ok: true, stdout: "feat(desktop): shiny update\n", stderr: "" };
      return { ok: false, stdout: "", stderr: `unexpected: ${key}` };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      runCommand,
      quitApp: vi.fn(),
    });

    const status = await reloader.checkNow();
    expect(status.enabled).toBe(true);
    expect(status.stale).toBe(true);
    expect(status.needsPull).toBe(true);
    expect(status.aheadCount).toBe(2);
    expect(status.bootCommit).toBe("aaaa1111");
    expect(status.latestCommit).toBe("bbbb2222");
    expect(status.latestSubject).toBe("feat(desktop): shiny update");
  });

  it("detects local main updates even when git fetch fails offline", async () => {
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    let currentHead = "aaaa1111";
    const runCommand: CommandRunner = async (_cmd, args) => {
      const key = args.join(" ");
      if (key === "rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "rev-parse HEAD") return { ok: true, stdout: `${currentHead}\n`, stderr: "" };
      if (key === "rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "main\n", stderr: "" };
      if (key === "fetch origin main --quiet") return { ok: false, stdout: "", stderr: "offline" };
      if (key === "rev-parse --verify origin/main") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "rev-list --count HEAD..origin/main") return { ok: true, stdout: "0\n", stderr: "" };
      if (key === "rev-list --count aaaa1111..cccc3333") return { ok: true, stdout: "1\n", stderr: "" };
      if (key === "log -1 --format=%s cccc3333") return { ok: true, stdout: "fix: local commit\n", stderr: "" };
      return { ok: false, stdout: "", stderr: `unexpected: ${key}` };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      runCommand,
      quitApp: vi.fn(),
    });

    // Boot on aaaa1111
    const initial = await reloader.checkNow();
    expect(initial.stale).toBe(false);

    // Local main moves forward while offline
    currentHead = "cccc3333";
    const updated = await reloader.checkNow();
    expect(updated.stale).toBe(true);
    expect(updated.needsPull).toBe(false);
    expect(updated.aheadCount).toBe(1);
    expect(updated.latestCommit).toBe("cccc3333");
  });

  it("keeps the app open if git pull or desktop build fails", async () => {
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    const phases: DesktopDevMainStatus["phase"][] = [];
    const spawnRelaunch = vi.fn<RelaunchSpawner>();
    const quitApp = vi.fn();

    const runCommand: CommandRunner = async (cmd, args) => {
      const key = `${cmd} ${args.join(" ")}`;
      if (key === "git rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "git rev-parse HEAD") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "git rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "main\n", stderr: "" };
      if (key === "git fetch origin main --quiet") return { ok: true, stdout: "", stderr: "" };
      if (key === "git rev-list --count HEAD..origin/main") return { ok: true, stdout: "1\n", stderr: "" };
      if (key === "git pull --ff-only origin main") return { ok: true, stdout: "", stderr: "" };
      if (key.startsWith("git diff --name-only")) return { ok: true, stdout: "", stderr: "" };
      if (key === "pnpm --dir apps/desktop build") {
        return { ok: false, stdout: "", stderr: "error TS2304: Cannot find name 'Broken'." };
      }
      return { ok: false, stdout: "", stderr: `unexpected: ${key}` };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      runCommand,
      spawnRelaunch,
      quitApp,
      onStatusChange: (s) => phases.push(s.phase),
    });

    const res = await reloader.reload();
    expect(res.ok).toBe(false);
    expect(res.error).toContain("TS2304");
    expect(phases).toEqual(["pulling", "building", "error"]);
    expect(spawnRelaunch).not.toHaveBeenCalled();
    expect(quitApp).not.toHaveBeenCalled();
  });

  it("keeps the app open if the relaunched process fails to stay alive", async () => {
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    const quitApp = vi.fn();
    const runCommand: CommandRunner = async (cmd, args) => {
      const key = `${cmd} ${args.join(" ")}`;
      if (key === "git rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "git rev-parse HEAD") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "git rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "main\n", stderr: "" };
      if (key === "git fetch origin main --quiet") return { ok: true, stdout: "", stderr: "" };
      if (key === "git rev-list --count HEAD..origin/main") return { ok: true, stdout: "0\n", stderr: "" };
      if (key.startsWith("git diff --name-only")) return { ok: true, stdout: "", stderr: "" };
      if (key === "pnpm --dir apps/desktop build") return { ok: true, stdout: "built\n", stderr: "" };
      return { ok: false, stdout: "", stderr: `unexpected: ${key}` };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      runCommand,
      spawnRelaunch: async () => ({ ok: false, error: "Relaunched app exited early (code 1)." }),
      quitApp,
    });

    const res = await reloader.reload();
    expect(res.ok).toBe(false);
    expect(res.error).toContain("exited early");
    expect(reloader.getStatus().phase).toBe("error");
    expect(quitApp).not.toHaveBeenCalled();
  });

  it("pulls, installs when lockfile changed, rebuilds, relaunches, and only then quits", async () => {
    vi.useFakeTimers();
    const { repoRoot, desktopDir } = makeFakeRepo();
    tempDirs.push(repoRoot);

    const executed: string[] = [];
    const phases: DesktopDevMainStatus["phase"][] = [];
    const quitApp = vi.fn();
    const spawnRelaunch = vi.fn<RelaunchSpawner>(async (opts) => {
      expect(opts.mainEntry).toBe(path.join(desktopDir, "dist", "main", "index.cjs"));
      expect(opts.env.OPENAGENTS_DEV_BOOT_COMMIT).toBeUndefined();
      return { ok: true };
    });

    const runCommand: CommandRunner = async (cmd, args) => {
      const key = `${cmd} ${args.join(" ")}`;
      executed.push(key);
      if (key === "git rev-parse --show-toplevel") return { ok: true, stdout: `${repoRoot}\n`, stderr: "" };
      if (key === "git rev-parse HEAD") return { ok: true, stdout: "aaaa1111\n", stderr: "" };
      if (key === "git rev-parse --abbrev-ref HEAD") return { ok: true, stdout: "main\n", stderr: "" };
      if (key === "git fetch origin main --quiet") return { ok: true, stdout: "", stderr: "" };
      if (key === "git rev-list --count HEAD..origin/main") return { ok: true, stdout: "1\n", stderr: "" };
      if (key === "git pull --ff-only origin main") return { ok: true, stdout: "Fast-forward\n", stderr: "" };
      if (key.startsWith("git diff --name-only")) return { ok: true, stdout: "pnpm-lock.yaml\n", stderr: "" };
      if (key === "pnpm install --prefer-offline") return { ok: true, stdout: "Done\n", stderr: "" };
      if (key === "pnpm --dir apps/desktop build") return { ok: true, stdout: "Built\n", stderr: "" };
      return { ok: false, stdout: "", stderr: `unexpected: ${key}` };
    };

    const reloader = new DesktopDevMainReloader({
      isPackaged: false,
      desktopDir,
      bootCommitOverride: "aaaa1111",
      runCommand,
      spawnRelaunch,
      quitApp,
      onStatusChange: (s) => phases.push(s.phase),
    });

    const res = await reloader.reload();
    expect(res.ok).toBe(true);
    expect(phases).toEqual(["pulling", "installing", "building", "relaunching"]);
    expect(executed).toContain("git pull --ff-only origin main");
    expect(executed).toContain("pnpm install --prefer-offline");
    expect(executed).toContain("pnpm --dir apps/desktop build");
    expect(spawnRelaunch).toHaveBeenCalledTimes(1);
    expect(quitApp).not.toHaveBeenCalled();

    vi.advanceTimersByTime(100);
    expect(quitApp).toHaveBeenCalledTimes(1);
  });
});
