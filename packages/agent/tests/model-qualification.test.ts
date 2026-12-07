// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  ChatTemplateOverrideIndex,
  computeSha256Hex,
} from "../src/sidecars/chatTemplateOverrides.ts";
import {
  ALWAYS_THINKING_P1_MIN_TOKENS,
  buildModelProfileKey,
  buildSyntheticRedSquarePngBytes,
  ModelProfileStore,
  parseSidecarQualifyReceiptJson,
  QUALIFICATION_SEED,
  QUALIFICATION_TEMPERATURE,
  qualifyLocalModel,
  redactQualificationExcerpt,
} from "../src/sidecars/modelQualification.ts";

const cleanupDirs: string[] = [];
const cleanupServers: http.Server[] = [];

afterEach(async () => {
  while (cleanupServers.length > 0) {
    const srv = cleanupServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

async function startMockSidecar(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void,
): Promise<{ readonly baseUrl: string }> {
  const srv = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) res.writeHead(500);
      res.end(err instanceof Error ? err.message : String(err));
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  cleanupServers.push(srv);
  const port = (srv.address() as AddressInfo).port;
  return { baseUrl: `http://127.0.0.1:${port}/v1` };
}

async function readBodyJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

describe("Post-Load P1–P6 Qualification Runner, Profile Store, & Chat-Template Overrides (#14360)", () => {
  it("builds a spec-valid 64x64 pure-red (#FF0000) PNG without external dependencies", () => {
    const png = Buffer.from(buildSyntheticRedSquarePngBytes(64));
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(64);
    expect(png.readUInt32BE(20)).toBe(64);
    expect(png[24]).toBe(8);
    expect(png[25]).toBe(2); // RGB

    // Locate IDAT and verify every RGB cell is (255, 0, 0)
    const idatLen = png.readUInt32BE(33);
    expect(png.subarray(37, 41).toString("ascii")).toBe("IDAT");
    const inflated = zlib.inflateSync(png.subarray(41, 41 + idatLen));
    expect(inflated.byteLength).toBe(64 * (1 + 64 * 3));
    for (let y = 0; y < 64; y += 1) {
      const row = y * (1 + 192);
      expect(inflated[row]).toBe(0);
      for (let x = 0; x < 64; x += 1) {
        const px = row + 1 + x * 3;
        expect(inflated[px]).toBe(255);
        expect(inflated[px + 1]).toBe(0);
        expect(inflated[px + 2]).toBe(0);
      }
    }
  });

  it("runs full HTTP P1–P6 probes (seed=7, temp=0, always-thinking >=1024 floor, XML tool calls, vision, SSE tok/s)", async () => {
    const observedP1MaxTokens: number[] = [];
    const observedSeeds: unknown[] = [];
    const observedTemps: unknown[] = [];

    const mock = await startMockSidecar(async (req, res) => {
      if (req.url === "/props") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            engine_build: "psionic-0.9.4",
            vision_ready: true,
            thinking_control: "always",
          }),
        );
        return;
      }

      const body = await readBodyJson(req);
      observedSeeds.push(body["seed"]);
      observedTemps.push(body["temperature"]);
      const messages = (body["messages"] as Array<Record<string, unknown>>) ?? [];
      const lastMsg = messages[messages.length - 1] ?? {};

      if (body["stream"] === true) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: "1 2 3 4" }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: " 5 6 7 8" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 28, completion_tokens: 16 },
            psionic_metrics: { ttft_ms: 18.4, prefill_tps: 3420.5, decode_tps: 184.2 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      // Vision P5 check (array content with image_url)
      if (Array.isArray(lastMsg["content"])) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: "<think>\nSolid red square.\n</think>\nRed" },
              },
            ],
          }),
        );
        return;
      }

      // P3 post-tool turn
      if (lastMsg["role"] === "tool") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: "The openagents build status is green with 3 open issues.",
                },
              },
            ],
          }),
        );
        return;
      }

      const promptText = String(lastMsg["content"] ?? "");
      if (promptText.includes("READY_OK")) {
        observedP1MaxTokens.push(Number(body["max_tokens"]));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: "<think>\nquick check\n</think>\nREADY_OK" },
              },
            ],
            psionic_metrics: { ttft_ms: 92.5 },
          }),
        );
        return;
      }

      if (promptText.includes("lookup_repo_status")) {
        // Emit raw Qwen4 XML tool call in `content` to exercise `parseQwen4XmlToolCalls`
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content:
                    "<think>\ncalling tool\n</think>\n<tool_call>\n<function=lookup_repo_status>\n<parameter=repo>\nopenagents\n</parameter>\n<parameter=limit>\n3\n</parameter>\n</function>\n</tool_call>",
                },
              },
            ],
          }),
        );
        return;
      }

      // P4 math + thinking hygiene
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: "<think>\n17 * 20 = 340, 17 * 3 = 51, 340 + 51 = 391.\n</think>\n391",
              },
            },
          ],
        }),
      );
    });

    const weightsSha = "064e8f1ca0dd253ca8e6ee0120824aec43c005163654e69f7f770bf640197dea";
    const receipt = await qualifyLocalModel({
      weightsSha256: weightsSha,
      gpuId: "apple-m4-max",
      baseUrl: mock.baseUrl,
    });

    expect(observedP1MaxTokens).toEqual([ALWAYS_THINKING_P1_MIN_TOKENS]);
    expect(observedSeeds.every((s) => s === QUALIFICATION_SEED)).toBe(true);
    expect(observedTemps.every((t) => t === QUALIFICATION_TEMPERATURE)).toBe(true);

    expect(receipt.passed).toBe(true);
    expect(receipt.mandatoryPassed).toBe(true);
    expect(receipt.engineBuild).toBe("psionic-0.9.4");
    expect(receipt.profileKey).toBe(`${weightsSha}:none:psionic-0.9.4:apple-m4-max`);
    expect(receipt.capabilities).toEqual({
      chatReady: true,
      toolsVerified: true,
      thinkingVerified: true,
      visionVerified: true,
    });
    expect(receipt.metrics).toEqual({
      coldTtftMs: 92.5,
      warmTtftMs: 18.4,
      prefillTokPerSec: 3420.5,
      decodeTokPerSec: 184.2,
    });
    expect(receipt.badgeSummary).toBe("Verified · Tools · Vision · 184 tok/s");
    expect(receipt.probes.map((p) => [p.id, p.status])).toEqual([
      ["P1", "pass"],
      ["P2", "pass"],
      ["P3", "pass"],
      ["P4", "pass"],
      ["P5", "pass"],
      ["P6", "pass"],
    ]);
  });

  it("detects leaked <tool_call> XML markup in P2, unclosed <think> in P4, and skips P5 when visionReady=false", async () => {
    const brokenMock = await startMockSidecar(async (req, res) => {
      const body = await readBodyJson(req);
      const messages = (body["messages"] as Array<Record<string, unknown>>) ?? [];
      const last = messages[messages.length - 1] ?? {};
      const text = String(last["content"] ?? "");

      if (body["stream"] === true) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            usage: { prompt_tokens: 20, completion_tokens: 10 },
            psionic_metrics: { ttft_ms: 25, prefill_tps: 1000, decode_tps: 90 },
          }),
        );
        return;
      }

      if (text.includes("READY_OK")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "READY_OK" } }] }));
        return;
      }

      if (text.includes("lookup_repo_status")) {
        // Broken template leaking unclosed `<tool_call><function=lookup_repo_status>` alongside native call
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: "Sure! <tool_call><function=lookup_repo_status>",
                  tool_calls: [
                    {
                      id: "c1",
                      type: "function",
                      function: {
                        name: "lookup_repo_status",
                        arguments: JSON.stringify({ repo: "openagents", limit: 3 }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }

      // Unclosed <think> on P4
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: "<think>\nstill thinking without closing tag 391" } }],
        }),
      );
    });

    const receipt = await qualifyLocalModel({
      weightsSha256: "a".repeat(64),
      loraSha256: "b".repeat(64),
      engineBuild: "psionic-0.9.4",
      gpuId: "cuda-rtx4090",
      visionReady: false,
      baseUrl: brokenMock.baseUrl,
    });

    expect(receipt.passed).toBe(false);
    expect(receipt.mandatoryPassed).toBe(false);
    expect(receipt.failureCode).toBe("p2_leaked_tool_xml_markup");
    expect(receipt.probes.find((p) => p.id === "P2")?.status).toBe("fail");
    expect(receipt.probes.find((p) => p.id === "P3")?.failureCode).toBe("p3_blocked_by_p2");
    expect(receipt.probes.find((p) => p.id === "P4")?.failureCode).toBe(
      "p4_unclosed_or_leaked_think_tag",
    );
    expect(receipt.probes.find((p) => p.id === "P5")?.status).toBe("skipped");
  });

  it("persists receipts atomically in ModelProfileStore while redacting paths and tokens", async () => {
    const tmpDir = makeTempDir("oa-profile-store-");
    const store = new ModelProfileStore({ homeDir: tmpDir });

    const rawDirty =
      "Failed opening /Users/alice/.openagents/models/secret.gguf and C:\\Users\\alice\\key.txt with Bearer hf_secretToken999999 and sk-liveSecretKey123456789";
    const redacted = redactQualificationExcerpt(rawDirty);
    expect(redacted).not.toContain("/Users/alice");
    expect(redacted).not.toContain("C:\\Users\\alice");
    expect(redacted).not.toContain("hf_secretToken999999");
    expect(redacted).not.toContain("sk-liveSecretKey123456789");
    expect(redacted).toContain("<path>");
    expect(redacted).toContain("[REDACTED]");

    const key = buildModelProfileKey({
      weightsSha256: "1".repeat(64),
      loraSha256: null,
      engineBuild: "psionic-1.0.0",
      gpuId: "gpu0",
    });
    expect(key).toBe(`${"1".repeat(64)}:none:psionic-1.0.0:gpu0`);

    await store.put({
      profileKey: key,
      weightsSha256: "1".repeat(64),
      loraSha256: null,
      engineBuild: "psionic-1.0.0",
      gpuId: "gpu0",
      modelId: "qwen4-35b-a3b",
      qualifiedAt: 1_700_000_000_000,
      durationMs: 420,
      passed: false,
      mandatoryPassed: false,
      capabilities: {
        chatReady: false,
        toolsVerified: false,
        thinkingVerified: false,
        visionVerified: false,
      },
      metrics: { coldTtftMs: 0, warmTtftMs: 0, prefillTokPerSec: 0, decodeTokPerSec: 0 },
      probes: [
        {
          id: "P1",
          name: "Readiness",
          mandatory: true,
          status: "fail",
          durationMs: 12,
          detail: rawDirty,
          errorExcerpt: rawDirty,
        },
      ],
      failureCode: "p1_http_error",
      badgeSummary: "Verified",
    });

    const onDiskText = fs.readFileSync(store.filePath, "utf8");
    expect(onDiskText).not.toContain("/Users/alice");
    expect(onDiskText).not.toContain("hf_secretToken999999");

    const loaded = await store.getByParts({
      weightsSha256: "1".repeat(64),
      engineBuild: "psionic-1.0.0",
      gpuId: "gpu0",
    });
    expect(loaded?.profileKey).toBe(key);
    expect(await store.delete(key)).toBe(true);
    expect(await store.get(key)).toBeNull();
  });

  it("verifies local .jinja SHA-256 in ChatTemplateOverrideIndex and refuses tampered/escaped files", async () => {
    const tmpDir = makeTempDir("oa-tpl-overrides-");
    const templatesDir = path.join(tmpDir, "templates");
    fs.mkdirSync(templatesDir, { recursive: true });

    const fixedJinja = "{#- Fixed Qwen4 tool template -#}\n{{ messages | length }}\n";
    const fixedSha = computeSha256Hex(fixedJinja);
    const brokenEmbeddedSha = computeSha256Hex("broken-community-template");

    const jinjaPath = path.join(templatesDir, "qwen4-tool-fix.jinja");
    fs.writeFileSync(jinjaPath, fixedJinja, "utf8");

    const index = new ChatTemplateOverrideIndex({ templatesDir });
    index.register({
      id: "qwen4-community-tool-fix-v1",
      embeddedTemplateSha256: brokenEmbeddedSha,
      engineBuilds: ["psionic-0.9.*"],
      templateFileName: "qwen4-tool-fix.jinja",
      fileSha256: fixedSha,
      description: "Restores XML tool_call block closure on community repack.",
    });

    await index.saveIndex();
    const reloaded = new ChatTemplateOverrideIndex({ templatesDir });
    expect(await reloaded.loadIndex()).toBe(1);

    // 1. Exact SHA-256 + engineBuild match -> returns verified `--chat-template-file`
    const applied = await reloaded.resolve({
      embeddedTemplateSha256: brokenEmbeddedSha,
      engineBuild: "psionic-0.9.4",
    });
    expect(applied.status).toBe("applied");
    if (applied.status === "applied") {
      expect(applied.cliArgs[0]).toBe("--chat-template-file");
      expect(fs.readFileSync(applied.templatePath, "utf8")).toBe(fixedJinja);
    }

    // 2. Unlisted template hash -> status: "none"
    const untouched = await reloaded.resolve({
      embeddedTemplateSha256: "f".repeat(64),
      engineBuild: "psionic-0.9.4",
    });
    expect(untouched.status).toBe("none");
    expect(untouched.cliArgs).toEqual([]);

    // 3. Tampered .jinja on disk -> refused with `sha256_mismatch`
    fs.writeFileSync(jinjaPath, `${fixedJinja}\n{# tampered #}`, "utf8");
    const tampered = await reloaded.resolve({
      embeddedTemplateSha256: brokenEmbeddedSha,
      engineBuild: "psionic-0.9.4",
    });
    expect(tampered.status).toBe("sha256_mismatch");
    expect(tampered.cliArgs).toEqual([]);

    // 4. Rejects remote URLs and path traversal at registration time
    expect(() =>
      reloaded.register({
        id: "bad-url",
        embeddedTemplateSha256: "2".repeat(64),
        engineBuilds: ["*"],
        templateFileName: "https://example.com/evil.jinja",
        fileSha256: "3".repeat(64),
        description: "evil",
      }),
    ).toThrow(/Remote URLs are forbidden/i);

    expect(() =>
      reloaded.register({
        id: "bad-traversal",
        embeddedTemplateSha256: "2".repeat(64),
        engineBuilds: ["*"],
        templateFileName: "../escape.jinja",
        fileSha256: "3".repeat(64),
        description: "evil",
      }),
    ).toThrow(/traversal/i);
  });

  it("parses psionic-qwen4-serve object-keyed P1..P6 qualification receipts losslessly", () => {
    const receipt = parseSidecarQualifyReceiptJson(
      {
        ok: true,
        model_id: "qwen4-35b-a3b",
        seed: 7,
        temperature: 0.0,
        elapsed_ms: 18340.12,
        budget_ms: 90000.0,
        probes: {
          P1_ready_plain: { status: "pass", reason: "ok", elapsed_ms: 750.8, content: "READY" },
          P2_tool_call_emit: {
            status: "pass",
            reason: "ok",
            elapsed_ms: 3495.1,
            tool_name: "read_workspace_file",
            arguments: '{"path":"README.md","max_lines":50}',
          },
          P3_tool_roundtrip: {
            status: "pass",
            reason: "ok",
            elapsed_ms: 2319.4,
            content: "PSIONIC_SENTINEL_9472",
          },
          P4_thinking_hygiene: {
            status: "pass",
            reason: "ok",
            elapsed_ms: 4225.7,
            reasoning_bytes: 412,
            content: "17 + 25 = 42",
          },
          P5_vision_mmproj: { status: "pass", reason: "ok", elapsed_ms: 3737.2, content: "Red" },
          P6_throughput_receipt: {
            status: "pass",
            reason: "ok",
            cold_ttft_ms: 851.26,
            warm_ttft_ms: 2.45,
            prefill_tok_s: 87.51,
            decode_tok_s: 19.64,
            allocated_mb: 25202,
            ple_mmap_mb: 13428,
          },
        },
      },
      {
        weightsSha256: "a".repeat(64),
        engineBuild: "psionic-qwen4-v2",
        gpuId: "Apple M5 Max",
        modelId: "qwen4-35b-a3b",
      },
    );

    expect(receipt.passed).toBe(true);
    expect(receipt.mandatoryPassed).toBe(true);
    expect(receipt.durationMs).toBe(18340.12);
    expect(receipt.probes.map((p) => p.id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6"]);
    expect(receipt.capabilities).toEqual({
      chatReady: true,
      toolsVerified: true,
      thinkingVerified: true,
      visionVerified: true,
    });
    expect(receipt.metrics).toEqual({
      coldTtftMs: 851.26,
      warmTtftMs: 2.45,
      prefillTokPerSec: 87.51,
      decodeTokPerSec: 19.64,
    });
  });
});
