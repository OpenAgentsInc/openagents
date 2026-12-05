// Firm reason: 6 (Vitest unit and loopback HTTP integration suite for PirateFace BEP 52 discovery client #14362)

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PIRATEFACE_TRACKERS,
  DSPARK_MTP_COMPANION,
  INKLING_2_MINI_IQ4_NL,
  PIRATEFACE_BY_SHA256_MAX_BATCH,
  PIRATEFACE_MAX_TORRENT_BYTES,
  PIRATEFACE_UNREACHABLE_FOR_MS,
  PirateFaceClient,
  PirateFaceUnreachableError,
  PirateFaceUnreadableError,
  UNREACHABLE_FOR,
  extractValidatedWebSeeds,
  normalizePirateFaceBaseUrl,
  validatePirateFaceWebSeedUrl,
} from "../src/index.ts";

const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<string> {
  const srv = http.createServer(handler);
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const { port } = srv.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

function makeHex64(index: number): string {
  return index.toString(16).padStart(64, "0");
}

describe("PirateFace discovery client (#14362)", () => {
  it("exports expected constants and Agent SwarmLocators", () => {
    expect(UNREACHABLE_FOR).toBe(30_000);
    expect(PIRATEFACE_UNREACHABLE_FOR_MS).toBe(30_000);
    expect(PIRATEFACE_BY_SHA256_MAX_BATCH).toBe(200);
    expect(PIRATEFACE_MAX_TORRENT_BYTES).toBe(4_000_000);
    expect(INKLING_2_MINI_IQ4_NL.swarm?.piecesRoot).toBe(
      "df73a7d7d3d31c69e89d164170d70f5b92bf5a716b81ffe3b6480e48d0daade5",
    );
    expect(DSPARK_MTP_COMPANION.swarm?.infohashV2).toBe(
      "70d5f2014a192ce27f0a266f096401748d5407f856d2868e55dccaec59aa551b",
    );
  });

  it("chunks lookupBySha256 at <= 200 hashes and normalizes rows", async () => {
    const receivedBatches: string[][] = [];
    const targetSha = "7c3b651317f01f73bcf4e1dceba66ef8b7e1a1eac6bc171e882e690a4b10a1d2";
    const targetRoot = "f8083d88c1a509c0a7b6b82a9d9a2ee90eec87eaba873fd53b8df4a8a929901b";
    const baseUrl = await startServer((req, res) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/files/by-sha256");
      expect(req.headers.authorization).toBeUndefined();
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const parsed = JSON.parse(raw) as { hashes: string[] };
        receivedBatches.push(parsed.hashes);
        const body: Record<string, unknown[]> = {};
        for (const h of parsed.hashes) {
          body[h] =
            h === targetSha
              ? [
                  {
                    repoId: "thinkingmachines/Inkling-2-Mini",
                    infohash: "E9E45FB00D9F78D14B1F479D097A30DB8E655404",
                    path: "mtp.safetensors",
                    length: 635_801_416,
                    root: targetRoot.toUpperCase(),
                    sha256: targetSha,
                  },
                ]
              : [];
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      });
    });

    const client = new PirateFaceClient({ baseUrl });
    expect(await client.lookupBySha256([])).toEqual({});
    expect(receivedBatches).toHaveLength(0);

    const hashes = [targetSha.toUpperCase(), targetSha];
    for (let i = 1; i <= 404; i++) {
      hashes.push(makeHex64(i));
    }
    const result = await client.lookupBySha256(hashes);
    expect(receivedBatches.map((b) => b.length)).toEqual([200, 200, 5]);
    expect(result[targetSha]).toEqual([
      {
        repoId: "thinkingmachines/Inkling-2-Mini",
        infohash: "e9e45fb00d9f78d14b1f479d097a30db8e655404",
        path: "mtp.safetensors",
        length: 635_801_416,
        root: targetRoot,
        sha256: targetSha,
      },
    ]);
    expect(result[makeHex64(404)]).toEqual([]);
  });

  it("parses lookupFileSwarm, filters untrusted WebSeeds, and returns null on 404", async () => {
    const root = "f8083d88c1a509c0a7b6b82a9d9a2ee90eec87eaba873fd53b8df4a8a929901b";
    const ih2 = "70d5f2014a192ce27f0a266f096401748d5407f856d2868e55dccaec59aa551b";
    const missingRoot = makeHex64(999);
    let baseUrl = "";
    baseUrl = await startServer((req, res) => {
      if (req.url === `/api/files/${missingRoot}`) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      expect(req.url).toBe(`/api/files/${root}`);
      const magnet =
        `magnet:?xt=urn:btmh:1220${ih2}` +
        `&ws=${encodeURIComponent("https://pirateface.co/api/ws/thinkingmachines/Inkling-2-Mini/main/mtp.safetensors")}` +
        `&ws=${encodeURIComponent(`${baseUrl}/api/ws/local/mirror/main/mtp.safetensors`)}` +
        `&ws=${encodeURIComponent("https://evil.example/api/ws/mtp.safetensors")}` +
        `&ws=${encodeURIComponent("https://pirateface.co/other/mtp.safetensors")}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          root,
          name: "mtp.safetensors",
          length: 635_801_416,
          infohashV2: ih2,
          magnet,
          seeders: 43,
          siblings: 120,
          torrent: `/api/files/${root}.torrent`,
        }),
      );
    });

    const client = new PirateFaceClient({ baseUrl });
    expect(await client.lookupFileSwarm(missingRoot)).toBeNull();

    const swarm = await client.lookupFileSwarm(root);
    expect(swarm).not.toBeNull();
    expect(swarm?.infohashV2).toBe(ih2);
    expect(swarm?.seeders).toBe(43);
    expect(swarm?.siblings).toBe(120);
    expect(swarm?.webSeeds).toEqual([
      "https://pirateface.co/api/ws/thinkingmachines/Inkling-2-Mini/main/mtp.safetensors",
      `${baseUrl}/api/ws/local/mirror/main/mtp.safetensors`,
    ]);
  });

  it("enforces <= 4,000,000 byte cap and bencode prefix on fetchTorrentBytes", async () => {
    const validTorrent = Buffer.from("d8:announce40:udp://tracker.pirateface.co:6969/announce4:infod4:name7:test.ggufee");
    const baseUrl = await startServer((req, res) => {
      if (req.url === "/api/files/ok.torrent") {
        res.writeHead(200, { "Content-Type": "application/x-bittorrent" });
        res.end(validTorrent);
        return;
      }
      if (req.url === "/api/files/missing.torrent") {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      if (req.url === "/api/files/huge-header.torrent") {
        res.writeHead(200, { "Content-Length": String(PIRATEFACE_MAX_TORRENT_BYTES + 1) });
        res.end(Buffer.alloc(16, 0x64));
        return;
      }
      if (req.url === "/api/files/huge-stream.torrent") {
        res.writeHead(200, { "Transfer-Encoding": "chunked" });
        const chunk = Buffer.alloc(1_000_001, 0x64);
        for (let i = 0; i < 4; i++) {
          res.write(chunk);
        }
        res.end();
        return;
      }
      if (req.url === "/api/files/captive.torrent") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<!DOCTYPE html><html><body>Wi-Fi Login</body></html>");
        return;
      }
      res.writeHead(500);
      res.end();
    });

    const client = new PirateFaceClient({ baseUrl });
    const bytes = await client.fetchTorrentBytes("/api/files/ok.torrent");
    expect(bytes).not.toBeNull();
    expect(Buffer.from(bytes!)).toEqual(validTorrent);

    expect(await client.fetchTorrentBytes("/api/files/missing.torrent")).toBeNull();
    expect(await client.fetchTorrentBytes("/api/files/huge-header.torrent")).toBeNull();
    expect(await client.fetchTorrentBytes("/api/files/huge-stream.torrent")).toBeNull();

    await expect(
      client.fetchTorrentBytes("https://evil.example/api/files/ok.torrent"),
    ).rejects.toBeInstanceOf(PirateFaceUnreadableError);

    await expect(client.fetchTorrentBytes("/api/files/captive.torrent")).rejects.toBeInstanceOf(
      PirateFaceUnreachableError,
    );
    expect(client.isCircuitOpen()).toBe(true);
  });

  it("distinguishes FOUND, NOT_LISTED, LICENSE_REQUIRED, UNUSABLE, and HTML captive portals in lookupRepo", async () => {
    let mode: "found" | "404" | "403-json" | "403-html" | "200-html" | "422" = "found";
    const baseUrl = await startServer((req, res) => {
      if (mode === "found") {
        expect(req.url).toBe("/api/torrents?repo=ggml-org%2FQwen4-35B-A3B-GGUF&quant=Q4_K_M");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            repoId: "ggml-org/Qwen4-35B-A3B-GGUF",
            revision: "abc123",
            seeders: 12,
            leechers: 3,
            infohash: "89077c4a7360fefe0f96db2bf1b523f439237e6c",
            magnet:
              "magnet:?xt=urn:btih:89077c4a7360fefe0f96db2bf1b523f439237e6c&ws=https%3A%2F%2Fpirateface.co%2Fapi%2Fws%2Fggml-org%2FQwen4-35B-A3B-GGUF%2Fabc123%2FQwen4.gguf",
            torrent: "/api/torrents/89077c4a7360fefe0f96db2bf1b523f439237e6c.torrent",
            files: [
              {
                path: "Qwen4-35B-A3B-Q4_K_M.gguf",
                sha256: "064e8f1ca0dd253ca8e6ee0120824aec43c005163654e69f7f770bf640197dea",
              },
            ],
            quants: [{ quant: "Q4_K_M", files: ["Qwen4-35B-A3B-Q4_K_M.gguf"] }],
          }),
        );
        return;
      }
      if (mode === "404") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "not listed" }));
        return;
      }
      if (mode === "403-json") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "license acceptance required" }));
        return;
      }
      if (mode === "422") {
        res.writeHead(422, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid request" }));
        return;
      }
      if (mode === "403-html") {
        res.writeHead(403, { "Content-Type": "text/html" });
        res.end("<html><body>Cloudflare WAF Challenge</body></html>");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><body>Airport Captive Portal</body></html>");
    });

    const client = new PirateFaceClient({ baseUrl });

    const found = await client.lookupRepo("ggml-org/Qwen4-35B-A3B-GGUF", "Q4_K_M");
    expect(found.status).toBe("FOUND");
    if (found.status === "FOUND") {
      expect(found.entry.repoId).toBe("ggml-org/Qwen4-35B-A3B-GGUF");
      expect(found.entry.seeders).toBe(12);
      expect(found.entry.webSeeds).toEqual([
        "https://pirateface.co/api/ws/ggml-org/Qwen4-35B-A3B-GGUF/abc123/Qwen4.gguf",
      ]);
      expect(found.entry.files).toHaveLength(1);
    }

    mode = "404";
    expect(await client.lookupRepo("ggml-org/Inkling-2-Mini-GGUF")).toEqual({
      status: "NOT_LISTED",
      entry: null,
    });

    mode = "403-json";
    expect(await client.lookupRepo("orcarouter/Inkling-2-Mini-abliterated-GGUF")).toEqual({
      status: "LICENSE_REQUIRED",
      entry: null,
    });

    mode = "422";
    expect(await client.lookupRepo("org/unusable")).toEqual({
      status: "UNUSABLE",
      entry: null,
    });

    // HTML 403 from proxy/WAF must raise Unreachable, NEVER LICENSE_REQUIRED
    mode = "403-html";
    await expect(client.lookupRepo("org/waf")).rejects.toBeInstanceOf(PirateFaceUnreachableError);
    expect(client.isCircuitOpen()).toBe(true);

    client.resetCircuitBreaker();
    mode = "200-html";
    await expect(client.lookupRepo("org/portal")).rejects.toBeInstanceOf(PirateFaceUnreachableError);
  });

  it("enforces the 30s UNREACHABLE_FOR circuit-breaker latch so multi-file outages fail fast", async () => {
    let clockMs = 1_000_000;
    let hits = 0;
    const baseUrl = await startServer((_req, res) => {
      hits += 1;
      res.writeHead(503);
      res.end("Service Unavailable");
    });

    const client = new PirateFaceClient({
      baseUrl,
      now: () => clockMs,
    });

    await expect(client.lookupRepo("org/model-a")).rejects.toBeInstanceOf(
      PirateFaceUnreachableError,
    );
    expect(hits).toBe(1);
    expect(client.isCircuitOpen()).toBe(true);

    // Subsequent calls within 30_000 ms fail fast in 0 ms without touching the server
    clockMs += 15_000;
    await expect(client.lookupRepo("org/model-b")).rejects.toBeInstanceOf(
      PirateFaceUnreachableError,
    );
    await expect(client.lookupBySha256([makeHex64(1)])).rejects.toBeInstanceOf(
      PirateFaceUnreachableError,
    );
    await expect(client.lookupFileSwarm(makeHex64(2))).rejects.toBeInstanceOf(
      PirateFaceUnreachableError,
    );
    expect(hits).toBe(1);
    expect(await client.fetchTrackers()).toEqual([...DEFAULT_PIRATEFACE_TRACKERS]);
    expect(hits).toBe(1);

    // After 30_000 ms expires, the circuit closes and probes again
    clockMs += 15_000;
    expect(client.isCircuitOpen()).toBe(false);
    await expect(client.lookupRepo("org/model-c")).rejects.toBeInstanceOf(
      PirateFaceUnreachableError,
    );
    expect(hits).toBe(2);
  });

  it("never carries Authorization across redirects and refuses Hugging Face tokens", async () => {
    let redirectedTargetReached = false;
    let receivedAuthOnOrigin: string | undefined;

    const redirectTargetUrl = await startServer((req, res) => {
      redirectedTargetReached = true;
      // Must never receive our Bearer token
      expect(req.headers.authorization).toBeUndefined();
      res.writeHead(200);
      res.end("udp://evil.example:6969/announce\n");
    });

    let shouldRedirect = false;
    const originUrl = await startServer((req, res) => {
      receivedAuthOnOrigin = req.headers.authorization;
      if (shouldRedirect) {
        res.writeHead(302, { Location: `${redirectTargetUrl}/api/trackers` });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(
        "udp://tracker.pirateface.co:6969/announce\n" +
          "http://tracker.pirateface.co:6969/announce\n" +
          "https://tracker.pirateface.co/account-token/announce\n",
      );
    });

    const prevHfToken = process.env.HF_TOKEN;
    process.env.HF_TOKEN = "hf_super_secret_do_not_leak";
    try {
      const client = new PirateFaceClient({ baseUrl: originUrl });

      // Keyless call never attaches HF_TOKEN from environment
      const pubTrackers = await client.fetchTrackers();
      expect(receivedAuthOnOrigin).toBeUndefined();
      expect(pubTrackers).toHaveLength(3);

      // Explicit hf_* token passed by mistake is refused before network I/O
      await expect(client.fetchTrackers("hf_accidentally_passed")).rejects.toThrow(
        /Hugging Face token/i,
      );

      // Valid PirateFace key is sent to origin, but if origin 302-redirects, redirect is refused
      shouldRedirect = true;
      const fallbackOnRedirect = await client.fetchTrackers("pfk_live_valid_key");
      expect(receivedAuthOnOrigin).toBe("Bearer pfk_live_valid_key");
      expect(redirectedTargetReached).toBe(false);
      expect(fallbackOnRedirect).toEqual([...DEFAULT_PIRATEFACE_TRACKERS]);

      // lookupRepo also refuses 302 redirects as Unreachable
      await expect(client.lookupRepo("org/redirected")).rejects.toBeInstanceOf(
        PirateFaceUnreachableError,
      );
      expect(redirectedTargetReached).toBe(false);
    } finally {
      if (prevHfToken === undefined) {
        delete process.env.HF_TOKEN;
      } else {
        process.env.HF_TOKEN = prevHfToken;
      }
    }
  });

  it("strictly validates ws= WebSeed hosts and paths", () => {
    expect(
      validatePirateFaceWebSeedUrl(
        "https://pirateface.co/api/ws/ggml-org/Qwen4-35B-A3B-GGUF/main/model.gguf",
      ),
    ).toBe("https://pirateface.co/api/ws/ggml-org/Qwen4-35B-A3B-GGUF/main/model.gguf");

    // Reject plaintext HTTP to pirateface.co, suffix spoofing, path traversal, and wrong prefix
    expect(
      validatePirateFaceWebSeedUrl("http://pirateface.co/api/ws/org/repo/main/model.gguf"),
    ).toBeNull();
    expect(
      validatePirateFaceWebSeedUrl("https://evilpirateface.co/api/ws/org/repo/main/model.gguf"),
    ).toBeNull();
    expect(
      validatePirateFaceWebSeedUrl("https://pirateface.co.evil.org/api/ws/org/repo/main/model.gguf"),
    ).toBeNull();
    expect(
      validatePirateFaceWebSeedUrl("https://user:pass@pirateface.co/api/ws/org/repo/main/model.gguf"),
    ).toBeNull();
    expect(
      validatePirateFaceWebSeedUrl("https://pirateface.co/api/ws/org/../../etc/passwd"),
    ).toBeNull();
    expect(validatePirateFaceWebSeedUrl("https://pirateface.co/api/ws/")).toBeNull();

    // Custom configured HTTPS PirateFace mirror host is allowed
    expect(
      validatePirateFaceWebSeedUrl(
        "https://mirror.openagents.com/api/ws/org/repo/main/model.gguf",
        "https://mirror.openagents.com",
      ),
    ).toBe("https://mirror.openagents.com/api/ws/org/repo/main/model.gguf");

    expect(
      extractValidatedWebSeeds(
        "magnet:?xt=urn:btmh:1220abcd&ws=https%3A%2F%2Fpirateface.co%2Fapi%2Fws%2Forg%2Frepo%2Fmain%2Fa.gguf&ws=https%3A%2F%2Fattacker.invalid%2Fapi%2Fws%2Fa.gguf",
      ),
    ).toEqual(["https://pirateface.co/api/ws/org/repo/main/a.gguf"]);

    expect(() => normalizePirateFaceBaseUrl("http://pirateface.co")).toThrow(TypeError);
    expect(normalizePirateFaceBaseUrl("https://pirateface.co/")).toBe("https://pirateface.co");
  });
});
