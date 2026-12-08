// Firm reason: 6 (Focused Confect V8-safe BEP 52 Swarm telemetry schemas and path/secret/passkey sanitizer #14372).
import * as Schema from "effect/Schema";

export const MAX_DESKTOP_HOST_SWARM_TORRENTS = 24 as const;

export const DesktopHostSwarmSourceMixSchema = Schema.Literals([
  "lan",
  "swarm",
  "swarm+hf",
  "hf",
]);
export type DesktopHostSwarmSourceMix =
  typeof DesktopHostSwarmSourceMixSchema.Type;

export const DesktopHostSwarmEditionSchema = Schema.Literals([
  "v1",
  "v2",
  "hybrid",
]);
export type DesktopHostSwarmEdition = typeof DesktopHostSwarmEditionSchema.Type;

export const DesktopHostSwarmTorrentStateSchema = Schema.Literals([
  "downloading",
  "seeding",
  "verifying",
  "paused",
  "error",
]);
export type DesktopHostSwarmTorrentState =
  typeof DesktopHostSwarmTorrentStateSchema.Type;

export const DesktopHostSwarmTorrentRowSchema = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  edition: DesktopHostSwarmEditionSchema,
  state: DesktopHostSwarmTorrentStateSchema,
  totalBytes: Schema.Number,
  verifiedBytes: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytes: Schema.Number,
  seeders: Schema.Number,
  connectedPeers: Schema.Number,
  sourceMix: DesktopHostSwarmSourceMixSchema,
  btmh: Schema.optional(Schema.String),
  btih: Schema.optional(Schema.String),
  piecesRoot: Schema.optional(Schema.String),
  pieceCount: Schema.optional(Schema.Number),
  merkleVerified: Schema.optional(Schema.Boolean),
});
export type DesktopHostSwarmTorrentRow =
  typeof DesktopHostSwarmTorrentRowSchema.Type;

export const PylonPooledProductIdSchema = Schema.Literals([
  "psionic.cluster.inference.pooled.remote_whole_request",
  "psionic.cluster.inference.pooled.replicated",
  "psionic.cluster.inference.pooled.dense_split",
  "psionic.cluster.inference.pooled.sparse_expert",
]);
export type PylonPooledProductId = typeof PylonPooledProductIdSchema.Type;

export const PylonAtLevelTelemetrySchema = Schema.Literals([
  "open",
  "hardened-os",
  "measured-bare-metal",
  "tee-gpu",
  "tee-cloud",
]);
export type PylonAtLevelTelemetry = typeof PylonAtLevelTelemetrySchema.Type;

export const DesktopHostPylonSummarySchema = Schema.Struct({
  enabled: Schema.Boolean,
  atLevel: PylonAtLevelTelemetrySchema,
  verifiedPeers: Schema.Number,
  rejectedGossipCount: Schema.Number,
  passiveRouteAlpn: Schema.String,
  pooledProducts: Schema.Array(PylonPooledProductIdSchema),
  verifiedPylonXp: Schema.optional(Schema.Number),
  buyerFundedUsdMicros: Schema.optional(Schema.Number),
});
export type DesktopHostPylonSummary = typeof DesktopHostPylonSummarySchema.Type;

export const DesktopHostSwarmSummarySchema = Schema.Struct({
  enabled: Schema.Boolean,
  pausedOnBattery: Schema.Boolean,
  pausedAll: Schema.Boolean,
  activeTorrents: Schema.Number,
  downloadingCount: Schema.Number,
  seedingCount: Schema.Number,
  connectedPeers: Schema.Number,
  lanPeers: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytesTotal: Schema.Number,
  listenPort: Schema.Number,
  dhtNodes: Schema.Number,
  lsdPeerHits: Schema.Number,
  nipPylonPeerHits: Schema.optional(Schema.Number),
  trackersOk: Schema.Number,
  trackersTotal: Schema.Number,
  updatedAtMs: Schema.Number,
  torrents: Schema.Array(DesktopHostSwarmTorrentRowSchema),
  pylon: Schema.optional(DesktopHostPylonSummarySchema),
});
export type DesktopHostSwarmSummary = typeof DesktopHostSwarmSummarySchema.Type;

const SWARM_HEX_40_RE = /^[0-9a-f]{40}$/i;
const SWARM_HEX_64_RE = /^[0-9a-f]{64}$/i;
const SAFE_SWARM_ID_RE = /^[A-Za-z0-9._-]{1,96}$/;
const SECRET_SWARM_TOKEN_RE = /pfct_[A-Za-z0-9._~+=-]*/gi;
const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const TRACKER_PASSKEY_RE = /:6970\/[^\s/?#]+\/announce/gi;

export const sanitizeDesktopHostSwarmBasename = (
  raw: string | null | undefined,
  fallback = "model-shard",
): string => {
  if (!raw || typeof raw !== "string") return fallback;
  let cleaned = raw
    .replace(/[\r\n\0]+/g, " ")
    .replace(TRACKER_PASSKEY_RE, "")
    .replace(SECRET_SWARM_TOKEN_RE, "")
    .trim();
  if (SCHEME_PREFIX_RE.test(cleaned)) {
    cleaned = cleaned.replace(SCHEME_PREFIX_RE, "");
  }
  const qIdx = cleaned.search(/[?#]/);
  if (qIdx >= 0) cleaned = cleaned.slice(0, qIdx);
  cleaned = cleaned.replace(/\\/g, "/").replace(/^[A-Za-z]:\//, "/");
  const segments = cleaned
    .split("/")
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        s !== "." &&
        s !== ".." &&
        s.toLowerCase() !== "announce" &&
        !/^pfct_/i.test(s) &&
        !/:6970\b/.test(s),
    );
  const candidate = (segments[segments.length - 1] ?? "")
    .replace(SECRET_SWARM_TOKEN_RE, "")
    .replace(/[/:\\]+/g, "_")
    .trim()
    .slice(0, 128);
  if (!candidate || candidate === "." || candidate === "..") return fallback;
  return candidate;
};

const sanitizeSwarmHexHash = (
  raw: string | null | undefined,
  expectedLen: 40 | 64,
): string | undefined => {
  if (!raw || typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  const ok =
    expectedLen === 64
      ? SWARM_HEX_64_RE.test(trimmed)
      : SWARM_HEX_40_RE.test(trimmed);
  return ok ? trimmed : undefined;
};

const sanitizeSwarmRowId = (
  rawId: string | null | undefined,
  btmh: string | undefined,
  btih: string | undefined,
  idx: number,
): string => {
  if (btmh) return btmh;
  if (btih) return btih;
  const base = sanitizeDesktopHostSwarmBasename(rawId, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  if (base.length > 0 && SAFE_SWARM_ID_RE.test(base) && !/^pfct_/i.test(base)) {
    return base;
  }
  return `swarm-${idx + 1}`;
};

const clampSwarmNonNegInt = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

const swarmStateSortRank = (state: DesktopHostSwarmTorrentState): number => {
  if (state === "downloading") return 0;
  if (state === "verifying") return 1;
  if (state === "seeding") return 2;
  if (state === "paused") return 3;
  return 4;
};

export const sanitizeDesktopHostSwarmSummary = (
  input: DesktopHostSwarmSummary | undefined,
): DesktopHostSwarmSummary | undefined => {
  if (!input || typeof input !== "object") return undefined;
  const rawRows = Array.isArray(input.torrents) ? input.torrents : [];
  const cleanedRows: Array<DesktopHostSwarmTorrentRow> = rawRows.map(
    (row, idx) => {
      const btmh = sanitizeSwarmHexHash(row.btmh, 64);
      const btih = sanitizeSwarmHexHash(row.btih, 40);
      const piecesRoot = sanitizeSwarmHexHash(row.piecesRoot, 64);
      const id = sanitizeSwarmRowId(row.id, btmh, btih, idx);
      const displayName = sanitizeDesktopHostSwarmBasename(row.displayName, id);
      const totalBytes = clampSwarmNonNegInt(row.totalBytes);
      const rawVerified = clampSwarmNonNegInt(row.verifiedBytes);
      const verifiedBytes =
        totalBytes > 0 ? Math.min(totalBytes, rawVerified) : rawVerified;
      const pieceCount =
        row.pieceCount !== undefined
          ? clampSwarmNonNegInt(row.pieceCount)
          : undefined;
      return {
        id,
        displayName,
        edition: row.edition,
        state: row.state,
        totalBytes,
        verifiedBytes,
        downloadBytesPerSec: clampSwarmNonNegInt(row.downloadBytesPerSec),
        uploadBytesPerSec: clampSwarmNonNegInt(row.uploadBytesPerSec),
        uploadedBytes: clampSwarmNonNegInt(row.uploadedBytes),
        seeders: clampSwarmNonNegInt(row.seeders),
        connectedPeers: clampSwarmNonNegInt(row.connectedPeers),
        sourceMix: row.sourceMix,
        ...(btmh ? { btmh } : {}),
        ...(btih ? { btih } : {}),
        ...(piecesRoot ? { piecesRoot } : {}),
        ...(pieceCount !== undefined && pieceCount > 0 ? { pieceCount } : {}),
        ...(typeof row.merkleVerified === "boolean"
          ? { merkleVerified: row.merkleVerified }
          : {}),
      };
    },
  );

  cleanedRows.sort((a, b) => {
    const rankDiff = swarmStateSortRank(a.state) - swarmStateSortRank(b.state);
    if (rankDiff !== 0) return rankDiff;
    if (a.state === "downloading" || a.state === "verifying") {
      if (b.downloadBytesPerSec !== a.downloadBytesPerSec) {
        return b.downloadBytesPerSec - a.downloadBytesPerSec;
      }
    } else if (b.uploadBytesPerSec !== a.uploadBytesPerSec) {
      return b.uploadBytesPerSec - a.uploadBytesPerSec;
    }
    if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes;
    return a.displayName.localeCompare(b.displayName);
  });

  const nipPylonPeerHits =
    input.nipPylonPeerHits !== undefined
      ? clampSwarmNonNegInt(input.nipPylonPeerHits)
      : undefined;

  const allowedPooledProducts = new Set<PylonPooledProductId>([
    "psionic.cluster.inference.pooled.remote_whole_request",
    "psionic.cluster.inference.pooled.replicated",
    "psionic.cluster.inference.pooled.dense_split",
    "psionic.cluster.inference.pooled.sparse_expert",
  ]);
  const allowedTiers = new Set<PylonAtLevelTelemetry>([
    "open",
    "hardened-os",
    "measured-bare-metal",
    "tee-gpu",
    "tee-cloud",
  ]);
  const sanitizedPylon: DesktopHostPylonSummary | undefined =
    input.pylon && typeof input.pylon === "object"
      ? {
          enabled: Boolean(input.pylon.enabled),
          atLevel: allowedTiers.has(input.pylon.atLevel)
            ? input.pylon.atLevel
            : "open",
          verifiedPeers: clampSwarmNonNegInt(input.pylon.verifiedPeers),
          rejectedGossipCount: clampSwarmNonNegInt(
            input.pylon.rejectedGossipCount,
          ),
          passiveRouteAlpn:
            input.pylon.passiveRouteAlpn === "/openagents/pylon-route/1"
              ? "/openagents/pylon-route/1"
              : "/openagents/pylon-route/1",
          pooledProducts: Array.isArray(input.pylon.pooledProducts)
            ? Array.from(
                new Set(
                  input.pylon.pooledProducts.filter((p): p is PylonPooledProductId =>
                    allowedPooledProducts.has(p),
                  ),
                ),
              )
            : [],
          ...(input.pylon.verifiedPylonXp !== undefined
            ? {
                verifiedPylonXp: clampSwarmNonNegInt(
                  input.pylon.verifiedPylonXp,
                ),
              }
            : {}),
          ...(input.pylon.buyerFundedUsdMicros !== undefined
            ? {
                buyerFundedUsdMicros: clampSwarmNonNegInt(
                  input.pylon.buyerFundedUsdMicros,
                ),
              }
            : {}),
        }
      : undefined;

  return {
    enabled: Boolean(input.enabled),
    pausedOnBattery: Boolean(input.pausedOnBattery),
    pausedAll: Boolean(input.pausedAll),
    activeTorrents: clampSwarmNonNegInt(input.activeTorrents),
    downloadingCount: clampSwarmNonNegInt(input.downloadingCount),
    seedingCount: clampSwarmNonNegInt(input.seedingCount),
    connectedPeers: clampSwarmNonNegInt(input.connectedPeers),
    lanPeers: clampSwarmNonNegInt(input.lanPeers),
    downloadBytesPerSec: clampSwarmNonNegInt(input.downloadBytesPerSec),
    uploadBytesPerSec: clampSwarmNonNegInt(input.uploadBytesPerSec),
    uploadedBytesTotal: clampSwarmNonNegInt(input.uploadedBytesTotal),
    listenPort: clampSwarmNonNegInt(input.listenPort),
    dhtNodes: clampSwarmNonNegInt(input.dhtNodes),
    lsdPeerHits: clampSwarmNonNegInt(input.lsdPeerHits),
    ...(nipPylonPeerHits !== undefined ? { nipPylonPeerHits } : {}),
    trackersOk: clampSwarmNonNegInt(input.trackersOk),
    trackersTotal: clampSwarmNonNegInt(input.trackersTotal),
    updatedAtMs: clampSwarmNonNegInt(input.updatedAtMs),
    torrents: cleanedRows.slice(0, MAX_DESKTOP_HOST_SWARM_TORRENTS),
    ...(sanitizedPylon !== undefined ? { pylon: sanitizedPylon } : {}),
  };
};
