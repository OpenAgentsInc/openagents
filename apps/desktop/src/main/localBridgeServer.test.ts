import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  createInMemoryPinStorage,
  parsePairingQrPayload,
  pinHostPublicKey,
  runConnectionDoctor,
  verifyHostIdentityBeforeAuth,
} from "@openagentsinc/shared/app";
import { createHttpBridgeTransport } from "@openagentsinc/client-runtime";
import type {
  AgentPersonaRecord,
  AgyStreamEvent,
  MemoryRecord,
  RoutineRecord,
  RoutineRunRecord,
} from "@openagentsinc/app-contracts";
import { generateQrMatrix, parseRawSseEvents } from "@openagentsinc/shared/app";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopLocalBridgeServer } from "./localBridgeServer.ts";
import { DesktopRoutineCoordinator } from "./routineBridge.ts";
import { DesktopSessionDb } from "./sessionDb.ts";

describe("DesktopLocalBridgeServer (HTTP/SSE + Ed25519HostProof pairing)", () => {
  let server: DesktopLocalBridgeServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("verifies Ed25519 host proof, redeems QR pairing, and streams ACP turns + git over HTTP/SSE", async () => {
    server = new DesktopLocalBridgeServer({
      bindHost: "127.0.0.1",
      preferredPort: 0,
      hostName: "Test-MacBook-Pro",
      handlers: {
        getAgyStatus: async () => ({
          installed: true,
          binaryPath: "/usr/local/bin/agy",
          version: "1.6.6",
          defaultCwd: "/tmp",
          models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" }],
        }),
        listAcpAgents: async () => [
          {
            id: "antigravity",
            name: "Antigravity",
            installed: true,
            ready: true,
            binaryPath: "/usr/local/bin/agy",
            version: "1.6.6",
            defaultModel: "gemini-4-neon-medium",
            models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" }],
            supportsEffort: true,
            statusDetail: "Ready",
          },
        ],
        startAgyTurn: async (req, onEvent) => {
          setTimeout(() => {
            onEvent({
              type: "delta",
              runId: req.runId,
              threadId: req.threadId,
              text: `Echo: ${req.prompt}`,
            });
            onEvent({
              type: "done",
              runId: req.runId,
              threadId: req.threadId,
              exitCode: 0,
            });
          }, 15);
          return { ok: true };
        },
        cancelAgyTurn: () => true,
        inspectWorkspace: async (cwd) => ({
          cwd,
          isGitRepo: true,
          repoRoot: cwd,
          branch: "main",
          branches: ["main", "feat/bridge"],
          dirtyCount: 2,
          isWorktree: false,
        }),
        switchGitBranch: async () => ({ ok: true }),
        createGitWorktree: async (cwd, baseBranch) => ({
          ok: true,
          worktreePath: `${cwd}/.worktree`,
          branch: baseBranch ?? "oa/test",
        }),
      },
    });

    const info = await server.start();
    expect(info.running).toBe(true);
    expect(info.port).toBeGreaterThan(0);

    // 1. Parse QR pairing URI via Mobile's `parsePairingQrPayload` and pin Ed25519 key.
    const parsedQr = parsePairingQrPayload(info.pairingUri);
    expect(parsedQr).not.toBeNull();
    expect(parsedQr!.code).toBe(info.pairingCode);
    expect(parsedQr!.hostPublicKey).toBe(info.hostPublicKey);
    expect(parsedQr!.serverId).toBe(info.serverId);

    const pinStorage = createInMemoryPinStorage();
    const pinned = pinHostPublicKey(info.serverId, info.hostPublicKey, pinStorage);
    expect(pinned.ok).toBe(true);

    // 2. Run Ed25519HostProof Connection Doctor against live loopback `/api/health`.
    const doctor = await runConnectionDoctor(
      {
        serverId: info.serverId,
        hostName: info.hostName,
        activeUrl: info.loopbackUrl,
        candidateUrls: [{ kind: "loopback", url: info.loopbackUrl }],
        pinnedPublicKey: info.hostPublicKey,
      },
      undefined,
      { storage: pinStorage },
    );
    expect(doctor.hasMismatch).toBe(false);
    expect(doctor.healthyRouteCount).toBe(1);
    expect(doctor.routes[0]?.proofStatus).toBe("verified");

    // 3. Reject unauthenticated ACP access & restrict CORS strictly to loopback / Electron origins.
    const unauth = await fetch(`${info.loopbackUrl}/api/acp/agents`);
    expect(unauth.status).toBe(401);

    const evilCors = await fetch(`${info.loopbackUrl}/api/health`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(evilCors.headers.get("access-control-allow-origin")).toBeNull();

    const evilPreflight = await fetch(`${info.loopbackUrl}/api/health`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(evilPreflight.status).toBe(403);

    const localCors = await fetch(`${info.loopbackUrl}/api/health`, {
      headers: { Origin: "http://127.0.0.1:5173" },
    });
    expect(localCors.headers.get("access-control-allow-origin")).toBe("http://127.0.0.1:5173");

    const fileCors = await fetch(`${info.loopbackUrl}/api/health`, {
      headers: { Origin: "null" },
    });
    expect(fileCors.headers.get("access-control-allow-origin")).toBe("null");

    const fileSchemeCors = await fetch(`${info.loopbackUrl}/api/health`, {
      headers: { Origin: "file://" },
    });
    expect(fileSchemeCors.headers.get("access-control-allow-origin")).toBe("file://");

    const filePreflight = await fetch(`${info.loopbackUrl}/api/acp/turns`, {
      method: "OPTIONS",
      headers: { Origin: "file://" },
    });
    expect(filePreflight.status).toBe(204);

    // 4. Redeem pairing code to mint a mobile session bearer token.
    const redeemRes = await fetch(`${info.loopbackUrl}/api/pair/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: info.pairingCode, deviceName: "iPhone 16 Pro" }),
    });
    expect(redeemRes.status).toBe(200);
    const redeemed = (await redeemRes.json()) as {
      ok: boolean;
      sessionToken: string;
      serverId: string;
      hostPublicKey: string;
    };
    expect(redeemed.ok).toBe(true);
    expect(redeemed.sessionToken).toMatch(/^oa_pair_/);

    // 5. Connect via shared `createHttpBridgeTransport` with Ed25519HostProof preflight verification!
    const transport = createHttpBridgeTransport({
      baseUrl: info.loopbackUrl,
      bearerToken: redeemed.sessionToken,
      verifyBeforeAuth: async () => {
        const challenge = "test-nonce-1234";
        const health = await fetch(`${info.loopbackUrl}/api/health`, {
          headers: { "X-Psionic-Challenge": challenge },
        });
        const verify = await verifyHostIdentityBeforeAuth(
          { serverId: info.serverId, routeKind: "loopback", pinnedPublicKey: info.hostPublicKey },
          {
            serverId: health.headers.get("x-psionic-server-id") ?? "",
            challenge,
            hostProofHeader: health.headers.get("x-psionic-host-proof"),
            hostPublicKey: health.headers.get("x-psionic-host-key"),
          },
          { storage: pinStorage },
        );
        return verify.ok;
      },
    });

    const agents = await transport.listAcpAgents();
    expect(agents[0]?.id).toBe("antigravity");

    const git = await transport.inspectWorkspace("/tmp/demo");
    expect(git.branch).toBe("main");
    expect(git.dirtyCount).toBe(2);

    // 6. Stream live SSE events for an ACP turn!
    const received: AgyStreamEvent[] = [];
    const unsubscribe = transport.onAgyEvent((ev) => {
      received.push(ev);
    });

    // Brief tick for SSE subscription to attach.
    await new Promise((r) => setTimeout(r, 40));

    const started = await transport.startAgyTurn({
      runId: "run-http-1",
      threadId: "t-http-1",
      agentId: "antigravity",
      prompt: "hello from mobile",
      attachments: [
        {
          id: "img-large",
          kind: "image",
          name: "retina-screenshot.png",
          mimeType: "image/png",
          dataUrl: `data:image/png;base64,${"A".repeat(2 * 1024 * 1024)}`,
        },
      ],
    });
    expect(started.ok).toBe(true);

    await new Promise((r) => setTimeout(r, 80));
    unsubscribe();

    expect(received.some((e) => e.type === "delta" && e.text === "Echo: hello from mobile")).toBe(
      true,
    );
    expect(received.some((e) => e.type === "done" && e.exitCode === 0)).toBe(true);

    // 7. Verify OpenTunnel route injection into pairingUri + scannable QR matrix generation!
    server.setRemoteTunnelState({
      enabled: true,
      status: "connected",
      stage: "ready",
      publicUrl: "https://0123456789abcdef.demo12345678.opentunnel.xyz",
      routeLabel: "0123456789abcdef",
    });
    const infoWithTunnel = server.getInfo();
    expect(infoWithTunnel.tunnelUrl).toBe("https://0123456789abcdef.demo12345678.opentunnel.xyz");
    const parsedTunnelQr = parsePairingQrPayload(infoWithTunnel.pairingUri);
    expect(parsedTunnelQr).not.toBeNull();
    expect(parsedTunnelQr!.urls ?? [parsedTunnelQr!.url]).toContain(
      "https://0123456789abcdef.demo12345678.opentunnel.xyz",
    );
    const qr = generateQrMatrix(infoWithTunnel.pairingUri);
    expect(qr).not.toBeNull();
    expect(qr!.size).toBeGreaterThanOrEqual(29);

    // 8. Verify Mobile `/api/session`, `/api/session/:id/prompt`, `/api/session/:id/log`, and `/api/capabilities`!
    const authHeaders = {
      Authorization: `Bearer ${redeemed.sessionToken}`,
      "Content-Type": "application/json",
    };
    const capsRes = await fetch(`${info.loopbackUrl}/api/capabilities`, { headers: authHeaders });
    expect(capsRes.status).toBe(200);
    const caps = (await capsRes.json()) as { ok: boolean; hostKind: string; models: unknown[] };
    expect(caps.ok).toBe(true);
    expect(caps.hostKind).toBe("openagents-desktop");
    expect(caps.models.length).toBeGreaterThan(0);

    const createRes = await fetch(`${info.loopbackUrl}/api/session`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Mobile Bridge Test", cwd: "/tmp" }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { ok: boolean; session: { id: string } };
    expect(created.session.id).toMatch(/^oa_sess_/);

    const promptRes = await fetch(
      `${info.loopbackUrl}/api/session/${encodeURIComponent(created.session.id)}/prompt`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ prompt: "ping from ios" }),
      },
    );
    expect(promptRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 60));

    const logRes = await fetch(
      `${info.loopbackUrl}/api/session/${encodeURIComponent(created.session.id)}/log`,
      { headers: authHeaders },
    );
    expect(logRes.status).toBe(200);
    const events = parseRawSseEvents(await logRes.text());
    expect(events.some((e) => e.type === "turn_start" && e.prompt === "ping from ios")).toBe(true);
    expect(
      events.some((e) => e.type === "turn_event" && e.event?._tag === "TextDelta" && e.event.text === "Echo: ping from ios"),
    ).toBe(true);
    expect(events.some((e) => e.type === "turn_complete")).toBe(true);
  });

  it("exposes authenticated /api/routines CRUD, run-now, and runs history over LocalBridge", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-routines-"));
    const db = new DesktopSessionDb(path.join(tmpDir, "desktop.sqlite"));
    const dispatched: Array<{ routineId: string; prompt: string }> = [];
    let gateStdout = "";

    const coordinator = new DesktopRoutineCoordinator({
      db,
      dispatchPrompt: (prompt, routine) => {
        dispatched.push({ routineId: routine.id, prompt });
        return true;
      },
      runGate: async () => ({
        shouldTrigger: gateStdout.length > 0,
        exitCode: 0,
        stdout: gateStdout,
        stderr: "",
        timedOut: false,
      }),
      now: () => Date.UTC(2026, 11, 31, 14, 0, 0),
      timezone: "UTC",
    });

    try {
      server = new DesktopLocalBridgeServer({
        bindHost: "127.0.0.1",
        preferredPort: 0,
        hostName: "Routine-Bridge-Mac",
        handlers: {
          getAgyStatus: async () => ({
            installed: true,
            binaryPath: "/usr/local/bin/agy",
            version: "1.6.6",
            defaultCwd: "/tmp",
            models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon" }],
          }),
          listAcpAgents: async () => [],
          startAgyTurn: async () => ({ ok: true }),
          cancelAgyTurn: () => true,
          inspectWorkspace: async (cwd) => ({
            cwd,
            isGitRepo: false,
            repoRoot: cwd,
            branch: "main",
            branches: [],
            dirtyCount: 0,
            isWorktree: false,
          }),
          switchGitBranch: async () => ({ ok: true }),
          createGitWorktree: async () => ({ ok: false, error: "not git" }),
          listRoutines: () => coordinator.listRoutines(),
          upsertRoutine: (raw) => coordinator.upsertRoutine(raw),
          deleteRoutine: (id) => coordinator.deleteRoutine(id),
          listRoutineRuns: (routineId, limit) => coordinator.listRoutineRuns(routineId, limit),
          runRoutineNow: (id, options) => coordinator.runRoutineNow(id, options),
        },
      });

      const info = await server.start();

      // Unauthenticated requests to /api/routines must fail closed with 401.
      const unauth = await fetch(`${info.loopbackUrl}/api/routines`);
      expect(unauth.status).toBe(401);

      // Pair a mobile client to obtain a bearer token.
      const redeemRes = await fetch(`${info.loopbackUrl}/api/pair/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: info.pairingCode, deviceName: "iPhone 17 Pro" }),
      });
      expect(redeemRes.status).toBe(200);
      const redeemed = (await redeemRes.json()) as { ok: boolean; sessionToken: string };
      const authHeaders = {
        Authorization: `Bearer ${redeemed.sessionToken}`,
        "Content-Type": "application/json",
      };

      // Capabilities advertises routines support.
      const capsRes = await fetch(`${info.loopbackUrl}/api/capabilities`, { headers: authHeaders });
      const caps = (await capsRes.json()) as { ok: boolean; routines: boolean };
      expect(caps.ok).toBe(true);
      expect(caps.routines).toBe(true);

      // Invalid payload returns 400.
      const badCreate = await fetch(`${info.loopbackUrl}/api/routines`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ id: "bad", title: "Bad", cronExpression: "not a cron", prompt: "hi" }),
      });
      expect(badCreate.status).toBe(400);

      // POST /api/routines creates a gated paired-desktop routine.
      const createRes = await fetch(`${info.loopbackUrl}/api/routines`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          id: "rtn-repo-watch",
          title: "Repo Watch",
          personaId: "autopilot",
          target: { kind: "paired-desktop", hostId: "local", cwd: "/tmp/repo" },
          cronExpression: "*/15 * * * *",
          timezone: "UTC",
          prompt: "Summarize dirty git files.",
          gateCommand: "git status --porcelain",
          enabled: true,
          approvalPolicy: "auto",
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as { ok: boolean; routine: RoutineRecord };
      expect(created.ok).toBe(true);
      expect(created.routine.id).toBe("rtn-repo-watch");
      expect(created.routine.nextRunAt).toBeTypeOf("number");

      // GET /api/routines lists the created routine; GET /api/routines/:id fetches it.
      const listRes = await fetch(`${info.loopbackUrl}/api/routines`, { headers: authHeaders });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { ok: boolean; routines: RoutineRecord[] };
      expect(listed.routines.map((r) => r.id)).toEqual(["rtn-repo-watch"]);

      const singleRes = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch`, {
        headers: authHeaders,
      });
      expect(singleRes.status).toBe(200);
      const single = (await singleRes.json()) as { ok: boolean; routine: RoutineRecord };
      expect(single.routine.title).toBe("Repo Watch");

      // PATCH /api/routines/:id updates fields while preserving id and rejecting invalid cron.
      const badPatch = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ cronExpression: "99 99 * * *" }),
      });
      expect(badPatch.status).toBe(400);

      const patchRes = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ title: "Repo Watch v2", cronExpression: "0 * * * *" }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as { ok: boolean; routine: RoutineRecord };
      expect(patched.routine.title).toBe("Repo Watch v2");
      expect(patched.routine.cronExpression).toBe("0 * * * *");

      // POST /api/routines/:id/run skips at $0 when gate produces no stdout.
      gateStdout = "";
      const skippedRes = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch/run`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(skippedRes.status).toBe(200);
      const skipped = (await skippedRes.json()) as { ok: boolean; run: RoutineRunRecord };
      expect(skipped.run.status).toBe("skipped-gate");
      expect(dispatched).toHaveLength(0);

      // POST /api/routines/:id/run with bypassGate: true dispatches immediately.
      const forcedRes = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch/run`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ bypassGate: true }),
      });
      expect(forcedRes.status).toBe(200);
      const forced = (await forcedRes.json()) as { ok: boolean; run: RoutineRunRecord };
      expect(forced.run.status).toBe("succeeded");
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.routineId).toBe("rtn-repo-watch");

      // GET /api/routines/:id/runs returns recorded run history with limit support.
      const runsRes = await fetch(
        `${info.loopbackUrl}/api/routines/rtn-repo-watch/runs?limit=10`,
        { headers: authHeaders },
      );
      expect(runsRes.status).toBe(200);
      const runsBody = (await runsRes.json()) as { ok: boolean; runs: RoutineRunRecord[] };
      expect(runsBody.runs).toHaveLength(2);
      expect(runsBody.runs.map((r) => r.status).sort()).toEqual(["skipped-gate", "succeeded"]);

      // DELETE /api/routines/:id tombstones the routine; subsequent DELETE returns 404.
      const delRes = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch`, {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { ok: boolean; deleted: boolean; id: string };
      expect(delBody).toEqual({ ok: true, deleted: true, id: "rtn-repo-watch" });

      const delAgain = await fetch(`${info.loopbackUrl}/api/routines/rtn-repo-watch`, {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(delAgain.status).toBe(404);

      const listAfterDel = await fetch(`${info.loopbackUrl}/api/routines`, {
        headers: authHeaders,
      });
      const afterBody = (await listAfterDel.json()) as { ok: boolean; routines: RoutineRecord[] };
      expect(afterBody.routines).toHaveLength(0);
    } finally {
      coordinator.stop();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes authenticated GET/PUT /api/memory and /api/personas with LWW delta sync over LocalBridge", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-mem-personas-"));
    const db = new DesktopSessionDb(path.join(tmpDir, "desktop.sqlite"));
    try {
      server = new DesktopLocalBridgeServer({
        bindHost: "127.0.0.1",
        preferredPort: 0,
        appVersion: "1.0.0-test",
        hostName: "mem-personas-mac",
        defaultCwd: tmpDir,
        sessionDb: db,
        identityFilePath: path.join(tmpDir, "identity.json"),
        pairedDevicesFilePath: path.join(tmpDir, "paired.json"),
        sessionsFilePath: path.join(tmpDir, "sessions.json"),
        handlers: {
          getAgyStatus: async () => ({
            installed: true,
            binaryPath: "/usr/local/bin/agy",
            version: "1.6.6",
            defaultCwd: tmpDir,
            models: [],
          }),
          listAcpAgents: async () => [],
          startAgyTurn: async () => ({ ok: true }),
          cancelAgyTurn: () => true,
          inspectWorkspace: async (cwd) => ({
            cwd,
            isGitRepo: false,
            repoRoot: cwd,
            branch: "main",
            branches: [],
            dirtyCount: 0,
            isWorktree: false,
          }),
          switchGitBranch: async () => ({ ok: true }),
          createGitWorktree: async () => ({ ok: false, error: "not git" }),
        },
      });

      const info = await server.start();
      const redeemRes = await fetch(`${info.loopbackUrl}/api/pair/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: info.pairingCode, deviceName: "Test iPhone" }),
      });
      expect(redeemRes.status).toBe(200);
      const redeemed = (await redeemRes.json()) as { ok: boolean; sessionToken: string };
      const authHeaders = {
        authorization: `Bearer ${redeemed.sessionToken}`,
        "content-type": "application/json",
      };

      // Unauthenticated requests fail closed with 401.
      expect((await fetch(`${info.loopbackUrl}/api/memory`)).status).toBe(401);
      expect((await fetch(`${info.loopbackUrl}/api/personas`)).status).toBe(401);

      // /api/capabilities advertises memory and personas support.
      const capsRes = await fetch(`${info.loopbackUrl}/api/capabilities`, {
        headers: authHeaders,
      });
      const caps = (await capsRes.json()) as { ok: boolean; memory: boolean; personas: boolean };
      expect(caps.memory).toBe(true);
      expect(caps.personas).toBe(true);

      // Validation rejects malformed memory payloads with 400.
      const badMem = await fetch(`${info.loopbackUrl}/api/memory`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          items: [{ id: "m-bad", text: "hi", category: "invalid", scope: "global" }],
        }),
      });
      expect(badMem.status).toBe(400);

      // PUT /api/memory upserts items and returns cursor.
      const putMemRes = await fetch(`${info.loopbackUrl}/api/memory`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          items: [
            {
              id: "mem-a",
              text: "Always ask before sending external emails",
              category: "preference",
              scope: "global",
              source: "mobile",
              updatedAt: 1000,
            },
            {
              id: "mem-b",
              text: "Desktop uses WAL SQLite",
              category: "fact",
              scope: "project:/Users/chris/work/app",
              updatedAt: 2000,
            },
          ],
        }),
      });
      expect(putMemRes.status).toBe(200);
      const putMem = (await putMemRes.json()) as {
        ok: boolean;
        items: MemoryRecord[];
        applied: number;
        cursor: number;
      };
      expect(putMem.applied).toBe(2);
      expect(putMem.cursor).toBe(2000);

      // Stale LWW PUT preserves newer value; tombstone hides item from default GET.
      await fetch(`${info.loopbackUrl}/api/memory`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          items: [
            {
              id: "mem-b",
              text: "Stale overwrite attempt",
              category: "fact",
              scope: "global",
              updatedAt: 1500,
            },
            {
              id: "mem-a",
              text: "",
              category: "preference",
              scope: "global",
              updatedAt: 3000,
              deletedAt: 3000,
            },
          ],
        }),
      });

      const activeMemRes = await fetch(`${info.loopbackUrl}/api/memory`, {
        headers: authHeaders,
      });
      const activeMem = (await activeMemRes.json()) as {
        ok: boolean;
        items: MemoryRecord[];
        cursor: number;
      };
      expect(activeMem.items).toHaveLength(1);
      expect(activeMem.items[0]?.id).toBe("mem-b");
      expect(activeMem.items[0]?.text).toBe("Desktop uses WAL SQLite");

      const deltaMemRes = await fetch(
        `${info.loopbackUrl}/api/memory?includeDeleted=1&since=2000`,
        { headers: authHeaders },
      );
      const deltaMem = (await deltaMemRes.json()) as {
        ok: boolean;
        items: MemoryRecord[];
        cursor: number;
      };
      expect(deltaMem.items).toHaveLength(1);
      expect(deltaMem.items[0]?.id).toBe("mem-a");
      expect(deltaMem.items[0]?.deletedAt).toBe(3000);
      expect(deltaMem.cursor).toBe(3000);

      // DELETE /api/memory/:id soft-deletes an existing item and returns 404 for unknown IDs.
      const delMemRes = await fetch(`${info.loopbackUrl}/api/memory/mem-b`, {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(delMemRes.status).toBe(200);
      const afterDelMem = (await (
        await fetch(`${info.loopbackUrl}/api/memory`, { headers: authHeaders })
      ).json()) as { items: MemoryRecord[] };
      expect(afterDelMem.items).toHaveLength(0);
      const delMemMissing = await fetch(`${info.loopbackUrl}/api/memory/no-such-id`, {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(delMemMissing.status).toBe(404);

      // Validation rejects malformed persona payloads with 400.
      const badPersona = await fetch(`${info.loopbackUrl}/api/personas`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          personas: [{ id: "p-bad", name: "", defaultTarget: { kind: "unknown" } }],
        }),
      });
      expect(badPersona.status).toBe(400);

      // PUT /api/personas upserts and GET /api/personas returns synced personas.
      const putPersonasRes = await fetch(`${info.loopbackUrl}/api/personas`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          personas: [
            {
              id: "persona-reviewer",
              name: "Code Reviewer",
              role: "Diff Audit",
              instructions: "Flag correctness bugs and security boundaries.",
              icon: "chevron.left.forwardslash.chevron.right",
              accentColor: "#22C55E",
              defaultTarget: { kind: "paired-desktop", harness: "psionic-code", cwd: tmpDir },
              allowedConnectors: ["github", "linear"],
              skillIds: ["code-audit"],
              pinned: true,
              updatedAt: 5000,
            },
          ],
        }),
      });
      expect(putPersonasRes.status).toBe(200);
      const putPersonas = (await putPersonasRes.json()) as {
        ok: boolean;
        personas: AgentPersonaRecord[];
        applied: number;
        cursor: number;
      };
      expect(putPersonas.applied).toBe(1);
      expect(putPersonas.cursor).toBe(5000);

      const getPersonasRes = await fetch(`${info.loopbackUrl}/api/personas`, {
        headers: authHeaders,
      });
      const getPersonas = (await getPersonasRes.json()) as {
        ok: boolean;
        personas: AgentPersonaRecord[];
        cursor: number;
      };
      expect(getPersonas.personas).toHaveLength(1);
      expect(getPersonas.personas[0]?.name).toBe("Code Reviewer");
      expect(getPersonas.personas[0]?.allowedConnectors).toEqual(["github", "linear"]);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces strict 413 body cap, returns 400 on malformed JSON, redacts 500 handler errors, and survives aborted/malformed sockets", async () => {
    const serverErrors: Error[] = [];
    server = new DesktopLocalBridgeServer({
      bindHost: "127.0.0.1",
      preferredPort: 0,
      hostName: "Hardened-Bridge-Mac",
      maxBodyBytes: 256,
      onServerError: (err) => serverErrors.push(err),
      handlers: {
        getAgyStatus: async () => {
          const err = new Error(
            "Upstream auth failed for sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890 and oa_local_0123456789abcdef0123456789abcdef\n    at secretInternalFn (/Users/dev/secret/path.ts:42:11)",
          );
          throw err;
        },
        listAcpAgents: async () => [],
        startAgyTurn: async () => ({ ok: true }),
        cancelAgyTurn: () => true,
        inspectWorkspace: async (cwd) => ({
          cwd,
          isGitRepo: false,
          repoRoot: cwd,
          branch: "main",
          branches: [],
          dirtyCount: 0,
          isWorktree: false,
        }),
        switchGitBranch: async () => ({ ok: true }),
        createGitWorktree: async () => ({ ok: false, error: "not git" }),
      },
    });

    const info = await server.start();
    const authHeaders = {
      Authorization: `Bearer ${info.loopbackToken}`,
      "Content-Type": "application/json",
    };

    // 1. Oversized payload with Content-Length -> 413 Payload Too Large (both /api/pair/redeem and authenticated routes).
    const oversizedBody = JSON.stringify({ title: "x".repeat(512) });
    const oversizedRedeem = await fetch(`${info.loopbackUrl}/api/pair/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversizedBody,
    });
    expect(oversizedRedeem.status).toBe(413);

    const oversizedSession = await fetch(`${info.loopbackUrl}/api/session`, {
      method: "POST",
      headers: authHeaders,
      body: oversizedBody,
    });
    expect(oversizedSession.status).toBe(413);
    const oversizedJson = (await oversizedSession.json()) as { ok: boolean; error: string };
    expect(oversizedJson.ok).toBe(false);
    expect(oversizedJson.error).toMatch(/too large/i);

    // 2. Oversized chunked payload (no Content-Length) -> 413 Payload Too Large without OOM or crash.
    const chunkedStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: info.port,
          path: "/api/session",
          method: "POST",
          headers: {
            Authorization: `Bearer ${info.loopbackToken}`,
            "Content-Type": "application/json",
            "Transfer-Encoding": "chunked",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", (err) => {
        // ECONNRESET/EPIPE can occur if server closes early after sending 413.
        if ((err as NodeJS.ErrnoException).code === "ECONNRESET") return;
        reject(err);
      });
      req.write(`{"title":"${"a".repeat(200)}`);
      req.write(`${"b".repeat(200)}"}`);
      req.end();
    });
    expect(chunkedStatus).toBe(413);

    // 3. Malformed JSON returns 400 cleanly (not 500).
    const badJsonAuth = await fetch(`${info.loopbackUrl}/api/session`, {
      method: "POST",
      headers: authHeaders,
      body: '{"title": "unterminated',
    });
    expect(badJsonAuth.status).toBe(400);
    const badJsonBody = (await badJsonAuth.json()) as { ok: boolean; error: string };
    expect(badJsonBody.ok).toBe(false);
    expect(badJsonBody.error).toMatch(/invalid json/i);

    const badJsonRedeem = await fetch(`${info.loopbackUrl}/api/pair/redeem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    expect(badJsonRedeem.status).toBe(400);

    // 4. Unexpected handler error returns clean JSON 500 with secrets and stack frames redacted.
    const errRes = await fetch(`${info.loopbackUrl}/api/acp/status`, {
      headers: { Authorization: `Bearer ${info.loopbackToken}` },
    });
    expect(errRes.status).toBe(500);
    const errJson = (await errRes.json()) as { ok: boolean; error: string };
    expect(errJson.ok).toBe(false);
    expect(errJson.error).not.toContain("sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890");
    expect(errJson.error).not.toContain("oa_local_0123456789abcdef0123456789abcdef");
    expect(errJson.error).not.toContain("secretInternalFn");
    expect(errJson.error).not.toContain("\n");
    expect(errJson.error).toContain("[Redacted");

    // 5. Aborted mid-body request and raw malformed HTTP on a TCP socket do not crash the server.
    await new Promise<void>((resolve) => {
      const sock = net.connect(info.port, "127.0.0.1", () => {
        sock.write(
          `POST /api/session HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${info.loopbackToken}\r\nContent-Length: 100\r\n\r\n{"partial":`,
        );
        setTimeout(() => {
          sock.destroy();
          resolve();
        }, 20);
      });
      sock.on("error", () => resolve());
    });

    await new Promise<void>((resolve) => {
      const sock = net.connect(info.port, "127.0.0.1", () => {
        sock.write("NOT A VALID HTTP REQUEST\r\n\r\n");
      });
      sock.on("data", () => {
        sock.destroy();
        resolve();
      });
      sock.on("close", () => resolve());
      sock.on("error", () => resolve());
    });

    // Server remains healthy and responsive after aborted/malformed socket traffic.
    const healthAfter = await fetch(`${info.loopbackUrl}/api/health`);
    expect(healthAfter.status).toBe(200);
    expect(serverErrors).toHaveLength(0);
  });

  it("unifies GET /api/session and GET /api/session/:id/log with Desktop SQLite threads_json", async () => {
    const db = new DesktopSessionDb(":memory:");
    try {
      db.saveWorkspaceState(
        JSON.stringify([
          {
            id: "t-desktop-clean-1",
            title: "Remove duplicate Gemini Neon label",
            projectCwd: "/Users/dev/work/openagents",
            model: "gemini-4-neon",
            effort: "medium",
            conversationId: "conv-desktop-1",
            updatedAt: 1_798_744_409_211,
            messages: [
              { id: "u1", role: "user", text: "Remove the duplicate label" },
              {
                id: "a1",
                role: "assistant",
                text: "Removed the redundant model label and pushed.",
                thought: "Inspecting ComposerModelEffortPicker.tsx",
                streaming: false,
              },
            ],
          },
          {
            id: "t-desktop-empty-draft",
            title: "New chat",
            projectCwd: "/Users/dev/work/openagents",
            updatedAt: 1_798_744_500_000,
            messages: [],
          },
        ]),
        "[]",
      );

      server = new DesktopLocalBridgeServer({
        bindHost: "127.0.0.1",
        preferredPort: 0,
        hostName: "Unified-Mac",
        sessionDb: db,
        handlers: {
          getAgyStatus: async () => ({
            installed: true,
            binaryPath: "/usr/local/bin/agy",
            version: "1.6.6",
            defaultCwd: "/Users/dev/work/openagents",
            models: [],
          }),
          listAcpAgents: async () => [],
          startAgyTurn: async () => ({ ok: true }),
          cancelAgyTurn: () => true,
          inspectWorkspace: async (cwd) => ({
            cwd,
            isGitRepo: true,
            repoRoot: cwd,
            branch: "main",
            branches: ["main"],
            dirtyCount: 0,
            isWorktree: false,
          }),
          switchGitBranch: async () => ({ ok: true }),
          createGitWorktree: async () => ({ ok: true }),
        },
      });

      const info = await server.start();
      const listRes = await fetch(`${info.loopbackUrl}/api/session`, {
        headers: { Authorization: `Bearer ${info.loopbackToken}` },
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        ok: boolean;
        sessions: Array<{ id: string; title: string; cwd: string; turns: number; turnCount: number }>;
      };
      expect(listJson.ok).toBe(true);
      expect(listJson.sessions).toHaveLength(1);
      expect(listJson.sessions[0]).toMatchObject({
        id: "t-desktop-clean-1",
        title: "Remove duplicate Gemini Neon label",
        cwd: "/Users/dev/work/openagents",
        turns: 1,
        turnCount: 1,
      });

      const logRes = await fetch(`${info.loopbackUrl}/api/session/t-desktop-clean-1/log`, {
        headers: { Authorization: `Bearer ${info.loopbackToken}` },
      });
      expect(logRes.status).toBe(200);
      const sseBody = await logRes.text();
      expect(sseBody).toContain("Remove the duplicate label");
      expect(sseBody).toContain("Removed the redundant model label and pushed.");
    } finally {
      await new Promise((r) => setTimeout(r, 30));
      if (server) {
        await server.stop();
        server = null;
      }
      db.close();
    }
  });

  it("supports multi-harness capabilities, session creation, prompt agentId forwarding, and POST /api/session/:id/config", async () => {
    const db = new DesktopSessionDb(":memory:");
    const startedTurns: Array<{
      runId: string;
      threadId: string;
      agentId?: string;
      model?: string;
      effort?: string;
      prompt: string;
    }> = [];

    try {
      db.saveWorkspaceState(
        JSON.stringify([
          {
            id: "t-desktop-maple-sqlite",
            title: "Maple SQLite Thread",
            projectCwd: "/Users/dev/work/openagents",
            agentId: "maple",
            model: "deepseek-v4-1-flash-1214",
            effort: "high",
            updatedAt: 1_798_744_500_000,
            messages: [
              { id: "u1", role: "user", text: "Check build" },
              { id: "a1", role: "assistant", text: "All green.", streaming: false },
            ],
          },
        ]),
        "[]",
      );

      server = new DesktopLocalBridgeServer({
        bindHost: "127.0.0.1",
        preferredPort: 0,
        hostName: "Multi-Harness-Mac",
        sessionDb: db,
        handlers: {
          getAgyStatus: async () => ({
            installed: true,
            binaryPath: "/usr/local/bin/agy",
            version: "1.6.6",
            defaultCwd: "/Users/dev/work/openagents",
            models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" }],
          }),
          listAcpAgents: async () => [
            {
              id: "antigravity",
              name: "Antigravity",
              installed: true,
              ready: true,
              binaryPath: "/usr/local/bin/agy",
              version: "1.6.6",
              defaultModel: "gemini-4-neon-medium",
              models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" }],
              supportsEffort: true,
              statusDetail: "Ready",
            },
            {
              id: "psionic",
              name: "Psionic Code",
              installed: true,
              ready: true,
              binaryPath: "/app/dist/psionic-acp/index.mjs",
              version: "0.7.0",
              defaultModel: "psionic/zeratul",
              models: [
                { id: "psionic/zeratul", label: "Zeratul (3-Tier)" },
                { id: "local/pq4a", label: "PQ4A (Local)" },
              ],
              supportsEffort: true,
              statusDetail: "Ready · 2 models",
            },
            {
              id: "maple",
              name: "Maple",
              installed: true,
              ready: true,
              binaryPath: "/Applications/Maple Work.app/Contents/MacOS/maple-agent",
              version: "0.0.35",
              defaultModel: "deepseek-v4-1-flash-1214",
              models: [
                { id: "deepseek-v4-1-flash-1214", label: "DeepSeek V4.1 Flash" },
                { id: "glm-5-3-flash", label: "GLM 5.3 Flash" },
                { id: "kimi-k3-1-pro", label: "Kimi K3.1 Pro" },
              ],
              supportsEffort: true,
              statusDetail: "Ready · 3 models",
            },
            {
              id: "droid",
              name: "Factory Droid",
              installed: true,
              ready: false,
              binaryPath: "/usr/local/bin/droid",
              version: "0.5.0",
              defaultModel: null,
              models: [],
              supportsEffort: false,
              statusDetail: "Authentication required",
            },
          ],
          startAgyTurn: async (req, onEvent) => {
            startedTurns.push({
              runId: req.runId,
              threadId: req.threadId,
              agentId: req.agentId,
              model: req.model,
              effort: req.effort,
              prompt: req.prompt,
            });
            setTimeout(() => {
              onEvent({
                type: "delta",
                runId: req.runId,
                threadId: req.threadId,
                text: `[${req.agentId}:${req.model}] ${req.prompt}`,
              });
              onEvent({
                type: "done",
                runId: req.runId,
                threadId: req.threadId,
                exitCode: 0,
              });
            }, 10);
            return { ok: true };
          },
          cancelAgyTurn: () => true,
          inspectWorkspace: async (cwd) => ({
            cwd,
            isGitRepo: true,
            repoRoot: cwd,
            branch: "main",
            branches: ["main"],
            dirtyCount: 0,
            isWorktree: false,
          }),
          switchGitBranch: async () => ({ ok: true }),
          createGitWorktree: async () => ({ ok: true }),
        },
      });

      const info = await server.start();
      const authHeaders = {
        Authorization: `Bearer ${info.loopbackToken}`,
        "Content-Type": "application/json",
      };

      // 1. GET /api/capabilities aggregates models across all harnesses and exposes agents.
      const capsRes = await fetch(`${info.loopbackUrl}/api/capabilities`, { headers: authHeaders });
      expect(capsRes.status).toBe(200);
      const caps = (await capsRes.json()) as {
        ok: boolean;
        hostKind: string;
        models: Array<{ id: string; label: string; provider: string }>;
        agents: Array<{ id: string; name: string; ready: boolean }>;
      };
      expect(caps.ok).toBe(true);
      expect(caps.hostKind).toBe("openagents-desktop");
      expect(caps.agents.map((a) => a.id)).toEqual(["antigravity", "psionic", "maple", "droid"]);
      expect(caps.models).toEqual([
        { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)", provider: "antigravity" },
        { id: "psionic/zeratul", label: "Zeratul (3-Tier)", provider: "psionic" },
        { id: "local/pq4a", label: "PQ4A (Local)", provider: "psionic" },
        { id: "deepseek-v4-1-flash-1214", label: "DeepSeek V4.1 Flash", provider: "maple" },
        { id: "glm-5-3-flash", label: "GLM 5.3 Flash", provider: "maple" },
        { id: "kimi-k3-1-pro", label: "Kimi K3.1 Pro", provider: "maple" },
      ]);

      // 2. POST /api/session accepts agentId: "maple" and exposes it on the returned summary.
      const createRes = await fetch(`${info.loopbackUrl}/api/session`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          title: "Maple Mobile Chat",
          agentId: "maple",
          model: "deepseek-v4-1-flash-1214",
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        ok: boolean;
        session: { id: string; agentId: string; model: string };
      };
      expect(created.ok).toBe(true);
      expect(created.session.agentId).toBe("maple");
      expect(created.session.model).toBe("deepseek-v4-1-flash-1214");

      // 3. POST /api/session/:id/prompt forwards agentId: "maple" into startAgyTurn.
      const promptRes = await fetch(
        `${info.loopbackUrl}/api/session/${encodeURIComponent(created.session.id)}/prompt`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "run maple turn" }),
        },
      );
      expect(promptRes.status).toBe(200);
      expect(startedTurns).toHaveLength(1);
      expect(startedTurns[0]).toMatchObject({
        threadId: created.session.id,
        agentId: "maple",
        model: "deepseek-v4-1-flash-1214",
        prompt: "run maple turn",
      });

      // 4. POST /api/session/:id/config switches agentId + model + effort and persists it.
      const configRes = await fetch(
        `${info.loopbackUrl}/api/session/${encodeURIComponent(created.session.id)}/config`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            agentId: "psionic",
            model: "psionic/zeratul",
            reasoningEffort: "high",
            permissionMode: "acceptEdits",
            title: "Switched to Psionic",
          }),
        },
      );
      expect(configRes.status).toBe(200);
      const configured = (await configRes.json()) as {
        ok: boolean;
        session: {
          id: string;
          agentId: string;
          model: string;
          reasoningEffort: string;
          permissionMode: string;
          title: string;
        };
      };
      expect(configured.ok).toBe(true);
      expect(configured.session).toMatchObject({
        id: created.session.id,
        agentId: "psionic",
        model: "psionic/zeratul",
        reasoningEffort: "high",
        permissionMode: "acceptEdits",
        title: "Switched to Psionic",
      });

      // 5. Subsequent prompt forwards the switched agentId: "psionic" and model.
      const prompt2Res = await fetch(
        `${info.loopbackUrl}/api/session/${encodeURIComponent(created.session.id)}/prompt`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ prompt: "run psionic turn" }),
        },
      );
      expect(prompt2Res.status).toBe(200);
      expect(startedTurns).toHaveLength(2);
      expect(startedTurns[1]).toMatchObject({
        threadId: created.session.id,
        agentId: "psionic",
        model: "psionic/zeratul",
        effort: "high",
        prompt: "run psionic turn",
      });

      // 6. POST /api/session/:id/config also hydrates SQLite-persisted Desktop threads and preserves agentId.
      const sqliteConfigRes = await fetch(
        `${info.loopbackUrl}/api/session/t-desktop-maple-sqlite/config`,
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ model: "glm-5-3-flash" }),
        },
      );
      expect(sqliteConfigRes.status).toBe(200);
      const sqliteConfigured = (await sqliteConfigRes.json()) as {
        ok: boolean;
        session: { id: string; agentId: string; model: string };
      };
      expect(sqliteConfigured.session).toMatchObject({
        id: "t-desktop-maple-sqlite",
        agentId: "maple",
        model: "glm-5-3-flash",
      });

      // 7. Unknown session returns 404 on /config.
      const missingRes = await fetch(`${info.loopbackUrl}/api/session/does-not-exist/config`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ agentId: "maple" }),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      await new Promise((r) => setTimeout(r, 30));
      if (server) {
        await server.stop();
        server = null;
      }
      db.close();
    }
  });

  it("supports loopback /auth/tailnet-status discovery and /auth/tailnet-pair auto-pairing with Ed25519 host key", async () => {
    server = new DesktopLocalBridgeServer({
      bindHost: "127.0.0.1",
      preferredPort: 0,
      hostName: "Loopback-Mac",
      handlers: {
        getAgyStatus: async () => ({
          installed: true,
          binaryPath: "/usr/local/bin/agy",
          version: "1.6.7",
          defaultCwd: "/tmp",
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
      },
    });

    const info = await server.start();
    const statusRes = await fetch(`${info.loopbackUrl}/auth/tailnet-status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      hostId: string;
      hostName: string;
      tailnetAdmitted: boolean;
    };
    expect(statusJson).toMatchObject({
      ok: true,
      hostId: info.serverId,
      hostName: "Loopback-Mac",
      tailnetAdmitted: true,
    });

    const pairRes = await fetch(`${info.loopbackUrl}/auth/tailnet-pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceName: "iOS Simulator" }),
    });
    expect(pairRes.status).toBe(200);
    const pairJson = (await pairRes.json()) as {
      ok: boolean;
      serverId: string;
      sessionToken: string;
      hostPublicKey: string;
    };
    expect(pairJson.ok).toBe(true);
    expect(pairJson.serverId).toBe(info.serverId);
    expect(pairJson.sessionToken.startsWith("oa_pair_")).toBe(true);
    expect(pairJson.hostPublicKey).toBe(info.hostPublicKey);

    // Token works immediately on authenticated /api/capabilities.
    const capRes = await fetch(`${info.loopbackUrl}/api/capabilities`, {
      headers: { Authorization: `Bearer ${pairJson.sessionToken}` },
    });
    expect(capRes.status).toBe(200);
  });

  it("resolves target harness default model, resets conversationId on harness switch, and deletes bridge sessions from SQLite", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-e2e-fixes-"));
    const db = new DesktopSessionDb(path.join(tmpDir, "session.sqlite"));
    const receivedTurns: Array<{
      readonly agentId?: string;
      readonly model?: string;
      readonly conversationId?: string;
    }> = [];

    try {
      server = new DesktopLocalBridgeServer({
        bindHost: "127.0.0.1",
        preferredPort: 0,
        hostName: "Harness-Defaults-Mac",
        sessionDb: db,
        handlers: {
          getAgyStatus: async () => ({
            installed: true,
            binaryPath: "/usr/local/bin/agy",
            version: "1.6.7",
            defaultCwd: "/tmp",
            models: [{ id: "gemini-4-neon-medium", label: "Gemini Neon" }],
          }),
          listAcpAgents: async () => [
            {
              id: "maple",
              name: "Maple",
              installed: true,
              ready: true,
              binaryPath: "/usr/local/bin/maple-agent",
              version: "0.0.34",
              defaultModel: "deepseek-v4-1-flash-1214",
              models: [{ id: "deepseek-v4-1-flash-1214", label: "DeepSeek V4.1 Flash" }],
              supportsEffort: true,
              statusDetail: "Ready · 1 model",
            },
            {
              id: "psionic",
              name: "Psionic Code",
              installed: true,
              ready: true,
              binaryPath: "/usr/local/bin/psionic-code",
              version: "0.7.0",
              defaultModel: "psionic/zeratul",
              models: [{ id: "psionic/zeratul", label: "Zeratul" }],
              supportsEffort: true,
              statusDetail: "Ready · 1 model",
            },
          ],
          startAgyTurn: async (req, onEvent) => {
            receivedTurns.push(req);
            setTimeout(() => {
              onEvent({
                type: "init",
                runId: req.runId,
                threadId: req.threadId,
                conversationId: `conv_${req.agentId}`,
              });
              onEvent({
                type: "delta",
                runId: req.runId,
                threadId: req.threadId,
                text: `ok:${req.agentId}:${req.model}`,
              });
              onEvent({
                type: "done",
                runId: req.runId,
                threadId: req.threadId,
                exitCode: 0,
                cancelled: false,
              });
            }, 5);
            return { ok: true };
          },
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
        },
      });

      const info = await server.start();
      const pairRes = await fetch(`${info.loopbackUrl}/auth/tailnet-pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceName: "Test iOS" }),
      });
      const { sessionToken } = (await pairRes.json()) as { sessionToken: string };
      const headers = {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
      };

      // 1. Creating a Maple session without explicit model resolves Maple's defaultModel.
      const createRes = await fetch(`${info.loopbackUrl}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agentId: "maple", cwd: "/tmp" }),
      });
      const created = (await createRes.json()) as {
        ok: boolean;
        session: { id: string; agentId: string; model: string };
      };
      expect(created.session.agentId).toBe("maple");
      expect(created.session.model).toBe("deepseek-v4-1-flash-1214");

      // Run Turn 1 on Maple so session captures conv_maple.
      await fetch(`${info.loopbackUrl}/api/session/${created.session.id}/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: "hi maple" }),
      });
      await new Promise((r) => setTimeout(r, 30));

      // 2. Switching agentId to psionic without model updates model to psionic/zeratul and clears conv_maple.
      const cfgRes = await fetch(`${info.loopbackUrl}/api/session/${created.session.id}/config`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agentId: "psionic" }),
      });
      const cfg = (await cfgRes.json()) as {
        ok: boolean;
        session: { agentId: string; model: string };
      };
      expect(cfg.session.agentId).toBe("psionic");
      expect(cfg.session.model).toBe("psionic/zeratul");

      await fetch(`${info.loopbackUrl}/api/session/${created.session.id}/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: "hi psionic" }),
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(receivedTurns[1]?.agentId).toBe("psionic");
      expect(receivedTurns[1]?.model).toBe("psionic/zeratul");
      expect(receivedTurns[1]?.conversationId).toBeUndefined();

      // 3. DELETE /api/session/:id removes row from SQLite bridge_sessions.
      expect(db.listBridgeSessions().some((r) => r.id === created.session.id)).toBe(true);
      const delRes = await fetch(`${info.loopbackUrl}/api/session/${created.session.id}`, {
        method: "DELETE",
        headers,
      });
      expect(delRes.status).toBe(200);
      expect(db.listBridgeSessions().some((r) => r.id === created.session.id)).toBe(false);

      // 4. Bridge events are preserved even if threads_json has a newer updatedAt with 0 messages.
      db.saveWorkspaceState(
        JSON.stringify([
          {
            id: "autopilot-main",
            title: "Autopilot Chief of Staff Chat",
            projectCwd: "/tmp",
            agentId: "maple",
            model: "deepseek-v4-1-flash-1214",
            updatedAt: Date.now() + 60_000,
            messages: [],
          },
        ]),
        "[]",
      );
      server.registerExternalTurn({
        runId: "rtn_preserve_1",
        sessionId: "autopilot-main",
        title: "Autopilot",
        prompt: "Check pulse",
        cwd: "/tmp",
        agentId: "maple",
        model: "deepseek-v4-1-flash-1214",
      });
      server.broadcastEvent({
        type: "delta",
        runId: "rtn_preserve_1",
        threadId: "autopilot-main",
        text: "Pulse healthy.",
      });
      server.broadcastEvent({
        type: "done",
        runId: "rtn_preserve_1",
        threadId: "autopilot-main",
        exitCode: 0,
        cancelled: false,
      });
      const apLogRes = await fetch(`${info.loopbackUrl}/api/session/autopilot-main/log`, {
        headers,
      });
      const apLogText = await apLogRes.text();
      expect(apLogText).toContain("Pulse healthy.");

      // 5. POST /api/session/:id/abort detaches old runId so late cancelled `done` never kills Turn N+1!
      const abortSessRes = await fetch(`${info.loopbackUrl}/api/session`, {
        method: "POST",
        headers,
        body: JSON.stringify({ agentId: "psionic", cwd: "/tmp" }),
      });
      const abortSess = (await abortSessRes.json()) as { session: { id: string } };
      const firstPromptRes = await fetch(
        `${info.loopbackUrl}/api/session/${abortSess.session.id}/prompt`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ prompt: "slow turn 1" }),
        },
      );
      const firstPrompt = (await firstPromptRes.json()) as { runId: string };
      const abortRes = await fetch(
        `${info.loopbackUrl}/api/session/${abortSess.session.id}/abort`,
        { method: "POST", headers },
      );
      expect(abortRes.status).toBe(200);
      // Simulate late `done(cancelled: true)` arriving AFTER Turn 2 already started!
      await fetch(`${info.loopbackUrl}/api/session/${abortSess.session.id}/prompt`, {
        method: "POST",
        headers,
        body: JSON.stringify({ prompt: "follow-up turn 2" }),
      });
      server.broadcastEvent({
        type: "done",
        runId: firstPrompt.runId,
        threadId: abortSess.session.id,
        exitCode: null,
        cancelled: true,
      });
      await new Promise((r) => setTimeout(r, 30));
      const abortLogText = await (
        await fetch(`${info.loopbackUrl}/api/session/${abortSess.session.id}/log`, { headers })
      ).text();
      const abortCount = (abortLogText.match(/"type":"turn_aborted"/g) ?? []).length;
      expect(abortCount).toBe(1);
      expect(abortLogText).toContain('"type":"turn_complete"');

      // 6. X-Idempotency-Key / clientMessageId deduplicates concurrent & sequential POST /api/session + /prompt
      const idemKeySess = "msg_idem_sess_1";
      const [idemS1, idemS2] = await Promise.all([
        fetch(`${info.loopbackUrl}/api/session`, {
          method: "POST",
          headers: { ...headers, "X-Idempotency-Key": idemKeySess },
          body: JSON.stringify({ clientMessageId: idemKeySess, agentId: "maple", cwd: "/tmp" }),
        }).then((r) => r.json() as Promise<{ session: { id: string } }>),
        fetch(`${info.loopbackUrl}/api/session`, {
          method: "POST",
          headers: { ...headers, "X-Idempotency-Key": idemKeySess },
          body: JSON.stringify({ clientMessageId: idemKeySess, agentId: "maple", cwd: "/tmp" }),
        }).then((r) => r.json() as Promise<{ session: { id: string } }>),
      ]);
      expect(idemS1.session.id).toBe(idemS2.session.id);

      const idemKeyPrompt = "msg_idem_prompt_1";
      const [idemP1, idemP2] = await Promise.all([
        fetch(`${info.loopbackUrl}/api/session/${idemS1.session.id}/prompt`, {
          method: "POST",
          headers: { ...headers, "X-Idempotency-Key": idemKeyPrompt },
          body: JSON.stringify({ clientMessageId: idemKeyPrompt, prompt: "idempotent hello" }),
        }).then((r) => r.json() as Promise<{ runId: string; turnNumber: number }>),
        fetch(`${info.loopbackUrl}/api/session/${idemS1.session.id}/prompt`, {
          method: "POST",
          headers: { ...headers, "X-Idempotency-Key": idemKeyPrompt },
          body: JSON.stringify({ clientMessageId: idemKeyPrompt, prompt: "idempotent hello" }),
        }).then((r) => r.json() as Promise<{ runId: string; turnNumber: number }>),
      ]);
      expect(idemP1.runId).toBe(idemP2.runId);
      expect(idemP1.turnNumber).toBe(1);
      expect(idemP2.turnNumber).toBe(1);

      // 7. GET /api/session/:id/log honors Last-Event-ID header without ?after=
      await new Promise((r) => setTimeout(r, 30));
      const fullIdemLog = await (
        await fetch(`${info.loopbackUrl}/api/session/${idemS1.session.id}/log`, { headers })
      ).text();
      const totalEvents = (fullIdemLog.match(/^id:\s+\d+/gm) ?? []).length;
      expect(totalEvents).toBeGreaterThanOrEqual(2);
      const resumedByHeader = await (
        await fetch(`${info.loopbackUrl}/api/session/${idemS1.session.id}/log`, {
          headers: { ...headers, "Last-Event-ID": "1" },
        })
      ).text();
      expect(resumedByHeader).not.toContain("id: 1\n");
      expect(resumedByHeader).toContain("id: 2\n");

      // 8. POST /api/session/autopilot-main/config cannot rename autopilot-main
      const hijackRes = await fetch(`${info.loopbackUrl}/api/session/autopilot-main/config`, {
        method: "POST",
        headers,
        body: JSON.stringify({ title: "Hijacked Title" }),
      });
      const hijackData = (await hijackRes.json()) as { session: { title: string } };
      expect(hijackData.session.title).toBe("Autopilot");

      // 9. Switching agentId inside POST /api/session/:id/prompt clears conversationId and updates defaultModel
      const switchPromptRes = await fetch(
        `${info.loopbackUrl}/api/session/${idemS1.session.id}/prompt`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ agentId: "psionic", prompt: "switch to psionic" }),
        },
      );
      expect(switchPromptRes.status).toBe(200);
      const sessionsAfterSwitch = (await (
        await fetch(`${info.loopbackUrl}/api/session?limit=50`, { headers })
      ).json()) as { sessions: Array<{ id: string; agentId: string; model: string }> };
      const switchedRec = sessionsAfterSwitch.sessions.find((s) => s.id === idemS1.session.id);
      expect(switchedRec?.agentId).toBe("psionic");
      expect(switchedRec?.model).toBe("psionic/zeratul");
    } finally {
      await new Promise((r) => setTimeout(r, 30));
      if (server) {
        await server.stop();
        server = null;
      }
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
