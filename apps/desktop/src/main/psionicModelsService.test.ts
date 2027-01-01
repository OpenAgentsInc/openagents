import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PsionicModelDownloadSnapshot } from "@openagentsinc/app-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { extractAcpModelsFromSessionResult } from "./acp/parsing.ts";
import { DesktopLocalBridgeServer } from "./localBridgeServer.ts";
import {
  DesktopPsionicModelsService,
  parsePsionicLocalModelId,
} from "./psionicModelsService.ts";

describe("DesktopPsionicModelsService & Psionic model labels", () => {
  const tmpDirs: string[] = [];
  const activeServices: DesktopPsionicModelsService[] = [];
  const activeServers: DesktopLocalBridgeServer[] = [];

  const makeTmpHome = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-psionic-models-test-"));
    tmpDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    while (activeServices.length > 0) {
      activeServices.pop()?.dispose();
    }
    while (activeServers.length > 0) {
      await activeServers.pop()?.stop();
    }
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates supported Psionic local model IDs and rejects traversal/unknown values", () => {
    expect(parsePsionicLocalModelId("local/pq4a")).toBe("local/pq4a");
    expect(parsePsionicLocalModelId("local/muse-glimmer-1.5")).toBe("local/muse-glimmer-1.5");
    expect(parsePsionicLocalModelId("local/mistral-5-nano")).toBe("local/mistral-5-nano");
    expect(parsePsionicLocalModelId("../../etc/passwd")).toBeNull();
    expect(parsePsionicLocalModelId("psionic/zeratul")).toBeNull();
    expect(parsePsionicLocalModelId("")).toBeNull();
    expect(parsePsionicLocalModelId(null)).toBeNull();
  });

  it("formats raw Psionic ACP model IDs into clean consumer labels", () => {
    const extracted = extractAcpModelsFromSessionResult(
      {
        configOptions: [
          {
            id: "model",
            currentValue: "psionic/zeratul",
            options: [
              { value: "psionic/zeratul", name: "psionic/zeratul" },
              { value: "local/pq4a", name: "local/pq4a" },
              { value: "local/muse-glimmer-1.5", name: "local/muse-glimmer-1.5" },
              { value: "openagents/pq4a", name: "openagents/pq4a" },
            ],
          },
        ],
      },
      "psionic",
    );
    expect(extracted.defaultModel).toBe("psionic/zeratul");
    expect(extracted.models).toEqual([
      { id: "psionic/zeratul", label: "Zeratul" },
      { id: "local/pq4a", label: "PQ4A 1217 (Local)" },
      { id: "local/muse-glimmer-1.5", label: "Muse Glimmer 1.5 (Local)" },
      { id: "openagents/pq4a", label: "PQ4A (Cloud)" },
    ]);
  });

  it("inspects an empty home directory cleanly and rejects unsupported model actions", async () => {
    const homeDir = makeTmpHome();
    const closedPortFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const service = new DesktopPsionicModelsService({
      homeDir,
      fetchImpl: closedPortFetch,
    });
    activeServices.push(service);

    const snap = await service.listModels();
    expect(snap.hardwareSummary.length).toBeGreaterThan(0);
    const pq4a = snap.models.find((m) => m.id === "local/pq4a");
    expect(pq4a).toBeDefined();
    expect(pq4a?.state).toBe("not-installed");
    expect(pq4a?.disk.onDiskBytes).toBe(0);

    const bad = await service.startDownload("../../../bad");
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("Unsupported");
  });

  it("streams download progress, preserves .part on pause, resumes via HTTP Range, rejects bad SHA-256, and deletes cleanly", async () => {
    const homeDir = makeTmpHome();
    const events: PsionicModelDownloadSnapshot[] = [];
    const seenRanges: Array<string | null> = [];
    let attempt = 0;

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://127.0.0.1:")) {
        throw new Error("ECONNREFUSED");
      }
      attempt += 1;
      const headers = new Headers(init?.headers);
      seenRanges.push(headers.get("Range"));

      if (attempt === 1) {
        // First attempt: stream 32 KiB then hang until paused via AbortSignal so `.part` stays on disk.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(32 * 1024).fill(0x41));
            init?.signal?.addEventListener("abort", () => {
              controller.error(new Error("aborted"));
            });
          },
        });
        return new Response(stream, { status: 200 });
      }

      // Second attempt: honor Range header and finish with intentionally invalid bytes to verify SHA-256 guard!
      const isRange = Boolean(headers.get("Range"));
      return new Response(new Uint8Array(1024).fill(0x42), {
        status: isRange ? 206 : 200,
      });
    }) as unknown as typeof fetch;

    const service = new DesktopPsionicModelsService({
      homeDir,
      fetchImpl: mockFetch,
      onDownloadProgress: (p) => events.push(p),
    });
    activeServices.push(service);

    // 1. Start upgrade download; wait until at least 32 KiB progress arrives, then pause.
    const startRes = await service.upgradeModel("local/pq4a");
    expect(startRes.ok).toBe(true);

    const deadline = Date.now() + 3000;
    while (
      Date.now() < deadline &&
      !events.some((e) => e.phase === "downloading" && e.downloadedBytes >= 32 * 1024)
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(events.some((e) => e.downloadedBytes >= 32 * 1024)).toBe(true);

    const pauseRes = await service.pauseDownload("local/pq4a");
    expect(pauseRes.ok).toBe(true);
    expect(pauseRes.message).toContain("Paused");

    // Partial `.part` file must remain on disk so HTTP Range resume works!
    const snapAfterPause = await service.listModels();
    const pq4aAfterPause = snapAfterPause.models.find((m) => m.id === "local/pq4a");
    expect(pq4aAfterPause?.state).toBe("partial");
    expect(pq4aAfterPause?.disk.partFileCount).toBeGreaterThanOrEqual(1);

    // 2. Resume download — must send `Range: bytes=32768-` and fail cleanly on SHA-256 mismatch!
    await service.upgradeModel("local/pq4a");
    const errDeadline = Date.now() + 3000;
    while (Date.now() < errDeadline && !events.some((e) => e.phase === "error")) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(seenRanges[1]).toBe(`bytes=${32 * 1024}-`);
    const shaErr = events.find((e) => e.phase === "error");
    expect(shaErr?.errorMessage).toContain("SHA-256 mismatch");

    // 3. Delete cleans up model directory cleanly back to not-installed.
    const delRes = await service.deleteModel("local/pq4a");
    expect(delRes.ok).toBe(true);
    expect(delRes.snapshot?.models.find((m) => m.id === "local/pq4a")?.state).toBe("not-installed");
  });

  it("exposes GET /api/psionic/models, POST pause, and DELETE over DesktopLocalBridgeServer", async () => {
    const homeDir = makeTmpHome();
    const closedPortFetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const service = new DesktopPsionicModelsService({
      homeDir,
      fetchImpl: closedPortFetch,
    });
    activeServices.push(service);

    const server = new DesktopLocalBridgeServer({
      bindHost: "127.0.0.1",
      preferredPort: 0,
      hostName: "Psionic-Test-Mac",
      handlers: {
        getAgyStatus: async () => ({
          installed: true,
          binaryPath: "/usr/local/bin/agy",
          version: "1.6.7",
          defaultCwd: homeDir,
          models: [],
        }),
        listAcpAgents: async () => [],
        startAgyTurn: async () => ({ ok: true }),
        cancelAgyTurn: () => true,
        inspectWorkspace: async (cwd) => ({
          cwd,
          isGitRepo: false,
          repoRoot: null,
          branch: null,
          branches: [],
          dirtyCount: 0,
          isWorktree: false,
        }),
        switchGitBranch: async () => ({ ok: true }),
        createGitWorktree: async () => ({ ok: true }),
        listPsionicLocalModels: () => service.listModels(),
        downloadPsionicModel: (id) => service.startDownload(id),
        pausePsionicModelDownload: (id) => service.pauseDownload(id),
        loadPsionicModel: (id) => service.loadModel(id),
        unloadPsionicModel: (id) => service.unloadModel(id),
        upgradePsionicModel: (id) => service.upgradeModel(id),
        redownloadPsionicModel: (id, opts) => service.redownloadModel(id, opts),
        deletePsionicModel: (id) => service.deleteModel(id),
      },
    });
    activeServers.push(server);
    const info = await server.start();
    const headers = {
      Authorization: `Bearer ${info.loopbackToken}`,
      "Content-Type": "application/json",
    };

    const listRes = await fetch(`${info.loopbackUrl}/api/psionic/models`, { headers });
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as {
      ok: boolean;
      hardwareSummary: string;
      models: Array<{ id: string; state: string }>;
    };
    expect(listData.ok).toBe(true);
    expect(listData.models.some((m) => m.id === "local/pq4a")).toBe(true);

    const pauseRes = await fetch(`${info.loopbackUrl}/api/psionic/models/local%2Fpq4a/pause`, {
      method: "POST",
      headers,
    });
    expect(pauseRes.status).toBe(200);

    const badRes = await fetch(`${info.loopbackUrl}/api/psionic/models/not-a-model/download`, {
      method: "POST",
      headers,
    });
    expect(badRes.status).toBe(400);

    const delRes = await fetch(`${info.loopbackUrl}/api/psionic/models/local%2Fpq4a`, {
      method: "DELETE",
      headers,
    });
    expect(delRes.status).toBe(200);
  });

  it("does not misreport psionic-dragoon-serve on port 8095 as loaded local/mistral-5-nano and skips draining Dragoon on unload", async () => {
    const homeDir = makeTmpHome();
    const seenUrls: string[] = [];
    const dragoonFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.startsWith("http://127.0.0.1:8095/")) {
        if (url.endsWith("/health")) {
          return new Response(
            JSON.stringify({
              ok: true,
              status: "ok",
              service: "psionic-dragoon-serve",
              backend: "metal4-w8a8-mpp",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;

    const service = new DesktopPsionicModelsService({
      homeDir,
      fetchImpl: dragoonFetch,
      env: { ...process.env, OA_EXPERIMENTAL_MISTRAL_5_NANO: "1" },
    });
    activeServices.push(service);

    const snap = await service.listModels();
    const nemo = snap.models.find((m) => m.id === "local/mistral-5-nano");
    expect(nemo).toBeDefined();
    expect(nemo?.state).toBe("not-installed");
    expect(nemo?.disk.onDiskBytes).toBe(0);

    seenUrls.length = 0;
    const unloadRes = await service.unloadModel("local/mistral-5-nano");
    expect(unloadRes.ok).toBe(true);
    expect(seenUrls.some((u) => u.includes("/admin/drain") || u.includes("/admin/abort"))).toBe(false);
  });
});
