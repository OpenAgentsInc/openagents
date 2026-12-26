#!/usr/bin/env node
import * as fs from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DIST_DIR = path.join(SITE_ROOT, "dist")
const OUT_DIR = path.join(SITE_ROOT, ".vercel", "output")
const STATIC_DIR = path.join(OUT_DIR, "static")
const FUNC_DIR = path.join(OUT_DIR, "functions", "api", "demo", "bridge-admit.func")

if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
  console.error("Missing dist/index.html — run `pnpm build` first.")
  process.exit(1)
}

fs.rmSync(OUT_DIR, { recursive: true, force: true })
fs.mkdirSync(STATIC_DIR, { recursive: true })
fs.cpSync(DIST_DIR, STATIC_DIR, { recursive: true })

/** @type {Record<string, { path: string; contentType: string }>} */
const overrides = {
  "index.html": { path: "", contentType: "text/html; charset=utf-8" }
}
const docsStaticDir = path.join(STATIC_DIR, "docs")
if (fs.existsSync(path.join(docsStaticDir, "index.html"))) {
  overrides["docs/index.html"] = { path: "docs", contentType: "text/html; charset=utf-8" }
  const docEntries = fs
    .readdirSync(docsStaticDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of docEntries) {
    if (entry.isDirectory() && fs.existsSync(path.join(docsStaticDir, entry.name, "index.html"))) {
      overrides[`docs/${entry.name}/index.html`] = {
        path: `docs/${entry.name}`,
        contentType: "text/html; charset=utf-8"
      }
    }
  }
}

fs.mkdirSync(FUNC_DIR, { recursive: true })
fs.writeFileSync(
  path.join(FUNC_DIR, ".vc-config.json"),
  JSON.stringify({ runtime: "edge", entrypoint: "index.js" }, null, 2) + "\n",
  "utf8"
)

const edgeHandlerJs = `const ADMITTED_RPCS = new Set([
  "boot.getInitSnapshot", "boot.markInteractive", "core.ping", "device.haptic",
  "hosts.list", "hosts.previewPair", "hosts.redeemPair", "hosts.remove",
  "hosts.race", "hosts.diagnose", "hosts.discoverLan", "media.pickAttachments",
  "media.listRecentPhotos", "media.pickRecentPhoto", "pair.scanQr", "search.fuzzyRank",
  "share.drainPending", "transport.request", "transport.openSse", "transport.closeSse",
  "ota.getStatus", "ota.checkAndStage", "ota.applyStaged", "auth.startOAuthPkce",
  "auth.passkeyPrf", "auth.cloudVault", "preview.open", "preview.close",
  "voice.startDuplex", "voice.stopDuplex", "liveActivity.update", "device.openExternalUrl",
  "device.shareFile", "zealot.getStatus", "zealot.download", "zealot.load",
  "zealot.unload", "zealot.deleteModel", "zealot.probe", "zealot.runBench",
  "gpu.surface.set", "pair.openNative", "voice.getStatus", "voice.prepareModel",
  "voice.deleteModel", "voice.dictationStart", "voice.dictationFinish",
  "voice.dictationCancel", "voice.setVocabulary"
]);

const ROOT_GRANTS = [
  { via: ["root", "voice-orb"], capabilities: ["voice.startDuplex", "voice.stopDuplex", "gpu.surface.set"] },
  { via: ["root", "pair-hud"], capabilities: ["pair.scanQr", "pair.openNative", "gpu.nativeUnderlay"] },
  { via: ["root", "zealot-guard"], capabilities: ["zealot.probe", "zealot.load", "psionic.weights.download"] }
];

const RUNTIME_FINGERPRINT = "8f4c2e91b7d03a65c1e84029f5a7d3126b8e04c9a1f73d52e80b46c19d7a3e50";
const OPENAGENTS_API_BASE = "https://openagents.com/api/v1";
const CSHM_MAX_SLOT_BYTES = 67108864;
const SLOT_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const PROD_OR_STAGING_API_V1_RE = /^https:\\/\\/(?:staging\\.)?openagents\\.com\\/api\\/v1(?:\\/[A-Za-z0-9._/-]*)?$/;
const LOOPBACK_API_V1_RE = /^http:\\/\\/(?:127\\.0\\.0\\.1|localhost):([1-9][0-9]{0,4})\\/api\\/v1(?:\\/[A-Za-z0-9._/-]*)?$/;

function verifyGrant(viaChain, capability) {
  if (!Array.isArray(viaChain) || viaChain.length === 0 || !capability) return false;
  for (const g of ROOT_GRANTS) {
    if (g.via.length !== viaChain.length) continue;
    let ok = true;
    for (let i = 0; i < g.via.length; i++) {
      if (g.via[i] !== viaChain[i]) { ok = false; break; }
    }
    if (ok && g.capabilities.includes(capability)) return true;
  }
  return false;
}

function validateCloudBaseUrl(url) {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 256) return false;
  if (trimmed.includes("..") || trimmed.includes("\\\\") || trimmed.includes("@") || trimmed.includes("%") || trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("/v1beta") || /\\s/.test(trimmed)) return false;
  if (PROD_OR_STAGING_API_V1_RE.test(trimmed)) return true;
  const m = LOOPBACK_API_V1_RE.exec(trimmed);
  if (!m) return false;
  const port = Number(m[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isValidSlotId(slotId) {
  return typeof slotId === "string" && SLOT_ID_RE.test(slotId) && slotId !== "." && !slotId.includes("..");
}

function dtypeStride(dtype) {
  if (dtype === 0) return 1;
  if (dtype === 1 || dtype === 2) return 2;
  if (dtype === 3 || dtype === 4 || dtype === 5) return 4;
  return 0;
}

function dtypeLabel(dtype) {
  return ["u8", "i16", "f16", "f32", "i32", "u32"][dtype] || "unknown";
}

function flagsLabel(flags) {
  const out = [];
  if ((flags & 1) !== 0) out.push("READONLY_MMAP");
  if ((flags & 2) !== 0) out.push("GPU_SHARED");
  if ((flags & 4) !== 0) out.push("PAYLOAD_CRC");
  return out.length > 0 ? out.join(" | ") : "NONE";
}

function fnv1a32Step(seed, bytes) {
  let h = seed >>> 0;
  for (let i = 0; i < bytes.byteLength; i++) {
    h = Math.imul((h ^ bytes[i]) >>> 0, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function computeCrc(dtype, flags, generation, byteLength) {
  const head = new Uint8Array(20);
  head[0] = 0x43; head[1] = 0x53; head[2] = 0x48; head[3] = 0x4d;
  const view = new DataView(head.buffer);
  view.setUint16(4, 1, true);
  view.setUint8(6, dtype);
  view.setUint8(7, flags);
  view.setBigUint64(8, BigInt(generation), true);
  view.setUint32(16, byteLength, true);
  let crc = fnv1a32Step(0x811c9dc5, head);
  if (byteLength <= 4096 && (flags & 4) !== 0) {
    const payload = new Uint8Array(byteLength);
    for (let i = 0; i < byteLength; i++) payload[i] = (i * 37 + 0x5a) & 0xff;
    crc = fnv1a32Step(crc, payload);
  }
  return { fnv1a32: crc, fnv1a32Hex: "0x" + crc.toString(16).padStart(8, "0") };
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { Allow: "POST, OPTIONS" } });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, message: "Method not allowed." }), {
      status: 405,
      headers: { "Content-Type": "application/json; charset=utf-8", Allow: "POST, OPTIONS" }
    });
  }
  let rec = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) rec = parsed;
  } catch {
    return new Response(JSON.stringify({ ok: false, message: "Malformed JSON body." }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });
  }

  const rpcMethod = typeof rec.rpcMethod === "string" ? rec.rpcMethod.trim() : "";
  const viaChain = Array.isArray(rec.viaChain) ? rec.viaChain.filter((x) => typeof x === "string") : [];
  const capability = typeof rec.capability === "string" ? rec.capability.trim() : "";
  const slotId = typeof rec.slotId === "string" ? rec.slotId.trim() : "";
  const dtype = typeof rec.dtype === "number" ? rec.dtype : -1;
  const flags = typeof rec.flags === "number" ? rec.flags : 0;
  const generation = typeof rec.generation === "number" ? rec.generation : 0;
  const expectedGeneration = typeof rec.expectedGeneration === "number" ? rec.expectedGeneration : 0;
  const byteLength = typeof rec.byteLength === "number" ? rec.byteLength : -1;
  const dim0 = typeof rec.dim0 === "number" && Number.isInteger(rec.dim0) && rec.dim0 >= 0 ? rec.dim0 : 0;
  const dim1 = typeof rec.dim1 === "number" && Number.isInteger(rec.dim1) && rec.dim1 >= 0 ? rec.dim1 : 0;
  const cloudApiBase = typeof rec.cloudApiBase === "string" ? rec.cloudApiBase.trim() : OPENAGENTS_API_BASE;

  const rawBinaryBytes = Math.max(0, 32 + Math.max(0, Number.isFinite(byteLength) ? Math.trunc(byteLength) : 0));
  const base64JsonBytes = Math.ceil((rawBinaryBytes * 4) / 3) + 64;
  const safeSlot = isValidSlotId(slotId) ? slotId : "invalid-slot";
  const safeGen = Number.isInteger(generation) && generation > 0 ? generation : 1;
  const iosShmUrl = \`psionic://shm/\${safeSlot}?gen=\${safeGen}\`;
  const androidShmUrl = \`https://appassets.psionic.openagents.com/__shm/\${safeSlot}?gen=\${safeGen}\`;

  const reject = (status, code, message) =>
    new Response(
      JSON.stringify({
        ok: false,
        admitted: false,
        status,
        code,
        message,
        rpcMethod,
        admittedRpcCount: ADMITTED_RPCS.size,
        viaChain,
        capability,
        cloudApiBase,
        runtimeFingerprint: RUNTIME_FINGERPRINT,
        iosShmUrl,
        androidShmUrl,
        cshmHeader: null,
        rawBinaryBytes,
        base64JsonBytes,
        base64ExpansionPct: 0,
        jsonExpansionPct: 33,
        transport: "server-http"
      }),
      { status, headers: { "Content-Type": "application/json; charset=utf-8" } }
    );

  if (!ADMITTED_RPCS.has(rpcMethod)) {
    return reject(403, "unadmitted_rpc", \`RPC "\${rpcMethod || "<empty>"}" is outside the 49 locked CoalesceHostPort methods.\`);
  }
  if (!validateCloudBaseUrl(cloudApiBase)) {
    return reject(403, "cloud_url_forbidden", \`Cloud endpoint "\${cloudApiBase}" rejected: must route via \${OPENAGENTS_API_BASE}.\`);
  }
  if (!verifyGrant(viaChain, capability)) {
    return reject(403, "capability_ungranted", \`E0618: Capability "\${capability}" is not granted via [\${viaChain.join(" -> ")}].\`);
  }
  if (!isValidSlotId(slotId)) {
    return reject(422, "invalid_slot_id", \`Invalid CSHM slot identifier "\${slotId}".\`);
  }
  const stride = dtypeStride(dtype);
  if (stride === 0 || !Number.isInteger(flags) || flags < 0 || flags > 7) {
    return reject(422, "malformed_header", \`Invalid CSHM dtype (\${dtype}) or flags (\${flags}).\`);
  }
  if (!Number.isInteger(generation) || generation < 1) {
    return reject(422, "invalid_generation", \`CSHM generation must be integer >= 1 (received \${generation}).\`);
  }
  if (!Number.isInteger(byteLength) || byteLength < 0 || byteLength > CSHM_MAX_SLOT_BYTES) {
    return reject(422, "size_exceeded", \`CSHM byteLength (\${byteLength} B) exceeds 64 MiB (\${CSHM_MAX_SLOT_BYTES} B) bound.\`);
  }
  if (byteLength % stride !== 0) {
    return reject(422, "unaligned_stride", \`CSHM \${dtypeLabel(dtype)} byteLength (\${byteLength} B) is unaligned to \${stride}-byte stride.\`);
  }
  if (!Number.isInteger(expectedGeneration) || expectedGeneration < 0) {
    return reject(422, "invalid_expected_generation", \`Expected generation fence must be >= 0 (received \${expectedGeneration}).\`);
  }
  if (expectedGeneration > 0 && expectedGeneration !== generation) {
    return reject(409, "stale_generation", \`409 Stale CSHM fence: requested gen \${expectedGeneration}, active slot is gen \${generation}.\`);
  }

  const crc = computeCrc(dtype, flags, generation, byteLength);
  return new Response(
    JSON.stringify({
      ok: true,
      admitted: true,
      status: 200,
      code: "admitted",
      message: \`Admitted \${rpcMethod} + CSHM \${slotId} (gen \${generation}, 0% base64 overhead).\`,
      rpcMethod,
      admittedRpcCount: ADMITTED_RPCS.size,
      viaChain,
      capability,
      cloudApiBase,
      runtimeFingerprint: RUNTIME_FINGERPRINT,
      iosShmUrl,
      androidShmUrl,
      cshmHeader: {
        magic: "CSHM",
        version: 1,
        headerBytes: 32,
        dtype,
        dtypeLabel: dtypeLabel(dtype),
        flags,
        flagsLabel: flagsLabel(flags),
        generation,
        byteLength,
        fnv1a32: crc.fnv1a32,
        fnv1a32Hex: crc.fnv1a32Hex,
        dim0,
        dim1
      },
      rawBinaryBytes: 32 + byteLength,
      base64JsonBytes,
      base64ExpansionPct: 0,
      jsonExpansionPct: 33,
      transport: "server-http"
    }),
    { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } }
  );
}
`
fs.writeFileSync(path.join(FUNC_DIR, "index.js"), edgeHandlerJs, "utf8")

const config = {
  version: 3,
  overrides,
  routes: [
    {
      src: "^/assets/(.*)$",
      headers: { "Cache-Control": "public, max-age=31536000, immutable" },
      continue: true
    },
    {
      src: "^/(.*)$",
      headers: {
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin"
      },
      continue: true
    },
    { src: "^/api/demo/bridge-admit$", dest: "/api/demo/bridge-admit" },
    { src: "^/docs/documentation$", dest: "/docs" },
    { handle: "filesystem" },
    { src: "^/(.*)$", dest: "/" }
  ]
}
fs.writeFileSync(path.join(OUT_DIR, "config.json"), JSON.stringify(config, null, 2) + "\n", "utf8")
const docRouteCount = Object.keys(overrides).length
console.log(
  `[build-vercel] Staged .vercel/output (${docRouteCount} HTML route overrides + edge /api/demo/bridge-admit)`
)
