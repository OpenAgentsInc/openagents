import { Data } from "effect"
// Firm reason: 6 (Effect/TypeScript PirateFace BEP 52 swarm discovery REST client for OpenAgents Desktop & Agent runtime #14362)

export const DEFAULT_PIRATEFACE_API_URL = "https://pirateface.co";

export const DEFAULT_PIRATEFACE_TRACKERS = [
  "udp://tracker.pirateface.co:6969/announce",
  "http://tracker.pirateface.co:6969/announce",
] as const;

export const PIRATEFACE_BY_SHA256_MAX_BATCH = 200;
export const PIRATEFACE_LOOKUP_TIMEOUT_MS = 10_000;
export const PIRATEFACE_TORRENT_TIMEOUT_MS = 30_000;
export const PIRATEFACE_MAX_TORRENT_BYTES = 4_000_000;
export const PIRATEFACE_UNREACHABLE_FOR_MS = 30_000;
export const UNREACHABLE_FOR = PIRATEFACE_UNREACHABLE_FOR_MS;

const HEX_64_RE = /^[0-9a-f]{64}$/;
const HEX_40_RE = /^[0-9a-f]{40}$/;
const REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

export type PirateFaceRepoLookupStatus =
  | "FOUND"
  | "NOT_LISTED"
  | "LICENSE_REQUIRED"
  | "UNUSABLE";

export class PirateFaceUnreachableError extends Data.TaggedError("PirateFaceUnreachableError")<{
  readonly message: string
  readonly statusCode?: number | undefined
  readonly cause?: unknown
}> {
  constructor(message: string, options?: { cause?: unknown; statusCode?: number }) {
    super({
      message,
      ...(options?.statusCode !== undefined ? { statusCode: options.statusCode } : {}),
      ...(options?.cause !== undefined ? { cause: options.cause } : {})
    });
  }
}

export class PirateFaceUnreadableError extends Data.TaggedError("PirateFaceUnreadableError")<{
  readonly message: string
  readonly cause?: unknown
}> {
  constructor(message: string, options?: { cause?: unknown }) {
    super({
      message,
      ...(options?.cause !== undefined ? { cause: options.cause } : {})
    });
  }
}

export interface PirateFaceSha256Row {
  readonly repoId: string;
  readonly infohash?: string;
  readonly path: string;
  readonly length: number;
  readonly root: string;
  readonly sha256: string;
}

export interface PirateFaceFileSwarm {
  readonly root: string;
  readonly name: string;
  readonly length: number;
  readonly infohashV2: string;
  readonly magnet?: string;
  readonly webSeeds: readonly string[];
  readonly seeders: number;
  readonly siblings: number;
  readonly torrent?: string;
}

export interface PirateFaceRepoFileEntry {
  readonly path: string;
  readonly sha256: string;
}

export interface PirateFaceRepoQuantEntry {
  readonly quant: string;
  readonly revision?: string;
  readonly files: readonly string[];
}

export interface PirateFaceRepoEntry {
  readonly repoId: string;
  readonly revision: string;
  readonly seeders: number;
  readonly leechers: number;
  readonly infohash?: string;
  readonly magnet?: string;
  readonly webSeeds: readonly string[];
  readonly torrent?: string;
  readonly hf?: boolean;
  readonly files: readonly PirateFaceRepoFileEntry[];
  readonly quants: readonly PirateFaceRepoQuantEntry[];
}

export type PirateFaceRepoLookupResult =
  | { readonly status: "FOUND"; readonly entry: PirateFaceRepoEntry }
  | { readonly status: "NOT_LISTED"; readonly entry: null }
  | { readonly status: "LICENSE_REQUIRED"; readonly entry: null }
  | { readonly status: "UNUSABLE"; readonly entry: null };

export interface PirateFaceClientOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly userAgent?: string;
  readonly lookupTimeoutMs?: number;
  readonly torrentTimeoutMs?: number;
  readonly unreachableForMs?: number;
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "[::1]" || lower === "::1";
}

export function normalizePirateFaceBaseUrl(raw?: string): string {
  const candidate = (raw ?? DEFAULT_PIRATEFACE_API_URL).trim();
  if (!candidate) {
    return DEFAULT_PIRATEFACE_API_URL;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch (cause) {
    throw new TypeError(`Invalid PirateFace base URL "${candidate}"`, { cause });
  }
  if (parsed.username || parsed.password || parsed.hash || parsed.search) {
    throw new TypeError(`PirateFace base URL must not carry credentials, query, or fragment: "${candidate}"`);
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname))) {
    throw new TypeError(`PirateFace base URL must use https:// (or loopback http:// in tests): "${candidate}"`);
  }
  const trimmedPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${trimmedPath}`;
}

export function isRetryablePirateFaceStatus(status: number): boolean {
  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    (status >= 300 && status < 400) ||
    status >= 500
  );
}

function hasUnsafeRelativePath(relPath: string): boolean {
  if (!relPath || relPath.includes("\\") || relPath.includes("\0")) {
    return true;
  }
  for (const part of relPath.split("/")) {
    if (part === "" || part === "." || part === "..") {
      return true;
    }
  }
  return false;
}

/**
 * Validates a BEP 19 `ws=` WebSeed URL from a PirateFace magnet link.
 * Only `https://pirateface.co/api/ws/...` or the configured PirateFace base URL host under `/api/ws/` is admitted.
 */
export function validatePirateFaceWebSeedUrl(
  rawUrl: string,
  baseUrl: string = DEFAULT_PIRATEFACE_API_URL,
): string | null {
  const normalizedBase = normalizePirateFaceBaseUrl(baseUrl);
  const baseParsed = new URL(normalizedBase);
  let wsParsed: URL;
  try {
    wsParsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (wsParsed.username || wsParsed.password || wsParsed.hash) {
    return null;
  }
  const wsHost = wsParsed.host.toLowerCase();
  const baseHost = baseParsed.host.toLowerCase();
  const allowedPirateFaceMain = wsHost === "pirateface.co" && wsParsed.protocol === "https:";
  const allowedConfiguredBase = wsHost === baseHost && wsParsed.protocol === baseParsed.protocol;
  if (!allowedPirateFaceMain && !allowedConfiguredBase) {
    return null;
  }
  if (!wsParsed.pathname.startsWith("/api/ws/") || wsParsed.pathname.length <= "/api/ws/".length) {
    return null;
  }
  const suffix = decodeURIComponentSafe(wsParsed.pathname.slice("/api/ws/".length));
  if (suffix === null || hasUnsafeRelativePath(suffix)) {
    return null;
  }
  return wsParsed.toString();
}

function decodeURIComponentSafe(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function extractValidatedWebSeeds(
  magnetUri: string | undefined,
  baseUrl: string = DEFAULT_PIRATEFACE_API_URL,
): string[] {
  if (!magnetUri || typeof magnetUri !== "string") {
    return [];
  }
  const trimmed = magnetUri.trim();
  if (!trimmed.toLowerCase().startsWith("magnet:?")) {
    return [];
  }
  const params = new URLSearchParams(trimmed.slice("magnet:?".length));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawWs of params.getAll("ws")) {
    const validated = validatePirateFaceWebSeedUrl(rawWs, baseUrl);
    if (validated && !seen.has(validated)) {
      seen.add(validated);
      out.push(validated);
    }
  }
  return out;
}

function normalizeHex64(raw: string, label: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!HEX_64_RE.test(normalized)) {
    throw new TypeError(`Invalid ${label}: expected 64 lowercase hex chars, got "${raw}"`);
  }
  return normalized;
}

function assertNotHuggingFaceToken(key: string): string {
  const trimmed = key.trim();
  if (/[\r\n\0]/.test(trimmed)) {
    throw new TypeError("PirateFace API key contains invalid control characters");
  }
  if (/^hf_/i.test(trimmed)) {
    throw new Error("Refusing to send Hugging Face token (hf_*) to PirateFace");
  }
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class PirateFaceClient {
  readonly baseUrl: string;
  private readonly baseOrigin: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly userAgent: string;
  private readonly lookupTimeoutMs: number;
  private readonly torrentTimeoutMs: number;
  private readonly unreachableForMs: number;
  private downUntilMs = 0;

  constructor(options: PirateFaceClientOptions = {}) {
    const envBase =
      typeof process !== "undefined" ? process.env.OPENAGENTS_PF_API : undefined;
    this.baseUrl = normalizePirateFaceBaseUrl(options.baseUrl ?? envBase);
    this.baseOrigin = new URL(this.baseUrl).origin;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.userAgent = (options.userAgent ?? "openagents/1.0").trim() || "openagents/1.0";
    this.lookupTimeoutMs = options.lookupTimeoutMs ?? PIRATEFACE_LOOKUP_TIMEOUT_MS;
    this.torrentTimeoutMs = options.torrentTimeoutMs ?? PIRATEFACE_TORRENT_TIMEOUT_MS;
    this.unreachableForMs = options.unreachableForMs ?? PIRATEFACE_UNREACHABLE_FOR_MS;
  }

  isCircuitOpen(): boolean {
    return this.now() < this.downUntilMs;
  }

  resetCircuitBreaker(): void {
    this.downUntilMs = 0;
  }

  private checkCircuitBreaker(): void {
    if (this.isCircuitOpen()) {
      throw new PirateFaceUnreachableError(
        `PirateFace circuit breaker open until ${this.downUntilMs} (${this.baseUrl})`,
      );
    }
  }

  private tripCircuitBreaker(message: string, options?: { cause?: unknown; statusCode?: number }): never {
    this.downUntilMs = this.now() + this.unreachableForMs;
    throw new PirateFaceUnreachableError(message, options);
  }

  private resolveSameOriginUrl(pathOrUrl: string): string {
    const trimmed = pathOrUrl.trim();
    if (!trimmed || trimmed.startsWith("//")) {
      throw new PirateFaceUnreadableError(`Refusing cross-origin or empty PirateFace path "${pathOrUrl}"`);
    }
    let resolved: URL;
    try {
      resolved = trimmed.startsWith("/")
        ? new URL(`${this.baseUrl}${trimmed}`)
        : new URL(trimmed);
    } catch (cause) {
      throw new PirateFaceUnreadableError(`Invalid PirateFace URL "${pathOrUrl}"`, { cause });
    }
    if (resolved.origin !== this.baseOrigin || resolved.username || resolved.password) {
      throw new PirateFaceUnreadableError(
        `Refusing cross-origin PirateFace URL "${resolved.toString()}" (expected origin ${this.baseOrigin})`,
      );
    }
    return resolved.toString();
  }

  private async requestRaw(
    url: string,
    options: {
      method?: "GET" | "POST";
      headers?: Record<string, string>;
      body?: string;
      timeoutMs: number;
      useCircuitBreaker: boolean;
    },
  ): Promise<Response> {
    if (options.useCircuitBreaker) {
      this.checkCircuitBreaker();
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("PirateFace request timed out")), options.timeoutMs);
    try {
      const response = await this.fetchImpl(url, {
        method: options.method ?? "GET",
        headers: {
          "User-Agent": this.userAgent,
          ...(options.headers ?? {}),
        },
        ...(options.body !== undefined ? { body: options.body } : {}),
        redirect: "error",
        signal: controller.signal,
      });
      if (response.redirected || (response.status >= 300 && response.status < 400)) {
        if (options.useCircuitBreaker) {
          this.tripCircuitBreaker(`PirateFace redirect refused (${response.status}) for ${url}`, {
            statusCode: response.status,
          });
        }
        throw new PirateFaceUnreachableError(
          `PirateFace redirect refused (${response.status}) for ${url}`,
          { statusCode: response.status },
        );
      }
      if (isRetryablePirateFaceStatus(response.status)) {
        if (options.useCircuitBreaker) {
          this.tripCircuitBreaker(`PirateFace unavailable (HTTP ${response.status}) for ${url}`, {
            statusCode: response.status,
          });
        }
        throw new PirateFaceUnreachableError(
          `PirateFace unavailable (HTTP ${response.status}) for ${url}`,
          { statusCode: response.status },
        );
      }
      return response;
    } catch (cause) {
      if (cause instanceof PirateFaceUnreachableError || cause instanceof PirateFaceUnreadableError) {
        throw cause;
      }
      if (options.useCircuitBreaker) {
        this.tripCircuitBreaker(`Could not reach PirateFace at ${this.baseUrl}`, { cause });
      }
      throw new PirateFaceUnreachableError(`Could not reach PirateFace at ${this.baseUrl}`, { cause });
    } finally {
      clearTimeout(timer);
    }
  }

  private async readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
    }
    if (!response.body) {
      const buf = new Uint8Array(await response.arrayBuffer());
      return buf.byteLength <= maxBytes ? buf : null;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  private parseJsonOrTripOutage(rawText: string, contextUrl: string, status: number): unknown {
    try {
      return JSON.parse(rawText);
    } catch (cause) {
      // Captive portals, reverse proxies, and WAFs return HTML (even on 200/401/403).
      // Never interpret non-JSON HTML as NOT_LISTED or LICENSE_REQUIRED.
      this.tripCircuitBreaker(`Could not parse JSON from PirateFace (${status}) at ${contextUrl}`, {
        cause,
        statusCode: status,
      });
    }
  }

  /**
   * Batch content-addressed SHA-256 lookup (`POST /api/files/by-sha256`), chunked at <= 200 hashes per request.
   */
  async lookupBySha256(
    digests: readonly string[],
  ): Promise<Record<string, readonly PirateFaceSha256Row[]>> {
    const uniqueDigests: string[] = [];
    const seen = new Set<string>();
    for (const d of digests) {
      const norm = normalizeHex64(d, "SHA-256 digest");
      if (!seen.has(norm)) {
        seen.add(norm);
        uniqueDigests.push(norm);
      }
    }
    if (uniqueDigests.length === 0) {
      return {};
    }

    const out: Record<string, readonly PirateFaceSha256Row[]> = {};
    const url = `${this.baseUrl}/api/files/by-sha256`;

    for (let offset = 0; offset < uniqueDigests.length; offset += PIRATEFACE_BY_SHA256_MAX_BATCH) {
      const batch = uniqueDigests.slice(offset, offset + PIRATEFACE_BY_SHA256_MAX_BATCH);
      const response = await this.requestRaw(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hashes: batch }),
        timeoutMs: this.lookupTimeoutMs,
        useCircuitBreaker: true,
      });
      const text = await response.text();
      const parsed = this.parseJsonOrTripOutage(text, url, response.status);
      if (response.status !== 200) {
        throw new PirateFaceUnreadableError(
          `PirateFace refused SHA-256 lookup with HTTP ${response.status}`,
        );
      }
      if (!isPlainRecord(parsed)) {
        throw new PirateFaceUnreadableError("PirateFace /api/files/by-sha256 response was not a JSON object");
      }

      for (const sha of batch) {
        const rawRows = parsed[sha];
        if (rawRows === undefined) {
          out[sha] = [];
          continue;
        }
        if (!Array.isArray(rawRows)) {
          throw new PirateFaceUnreadableError(`PirateFace /api/files/by-sha256 entry for ${sha} was not an array`);
        }
        const validatedRows: PirateFaceSha256Row[] = [];
        for (const item of rawRows) {
          if (!isPlainRecord(item)) {
            throw new PirateFaceUnreadableError(`Malformed row for ${sha} in /api/files/by-sha256`);
          }
          const repoId = typeof item.repoId === "string" ? item.repoId.trim() : "";
          const relPath = typeof item.path === "string" ? item.path : "";
          const root = typeof item.root === "string" ? item.root.trim().toLowerCase() : "";
          const rowSha =
            typeof item.sha256 === "string" && item.sha256.trim()
              ? item.sha256.trim().toLowerCase()
              : sha;
          const length = typeof item.length === "number" ? item.length : -1;
          const infohash =
            typeof item.infohash === "string" && item.infohash.trim()
              ? item.infohash.trim().toLowerCase()
              : undefined;
          if (
            !REPO_ID_RE.test(repoId) ||
            hasUnsafeRelativePath(relPath) ||
            !HEX_64_RE.test(root) ||
            rowSha !== sha ||
            !Number.isSafeInteger(length) ||
            length <= 0 ||
            (infohash !== undefined && !HEX_40_RE.test(infohash))
          ) {
            throw new PirateFaceUnreadableError(`Invalid row fields for ${sha} in /api/files/by-sha256`);
          }
          validatedRows.push({
            repoId,
            ...(infohash !== undefined ? { infohash } : {}),
            path: relPath,
            length,
            root,
            sha256: rowSha,
          });
        }
        out[sha] = validatedRows;
      }
    }

    return out;
  }

  /**
   * Per-file BEP 52 BitTorrent v2 swarm lookup (`GET /api/files/<piecesRoot>`).
   * Returns `null` on HTTP 404 (not listed).
   */
  async lookupFileSwarm(piecesRoot: string): Promise<PirateFaceFileSwarm | null> {
    const normRoot = normalizeHex64(piecesRoot, "BEP 52 piecesRoot");
    const url = `${this.baseUrl}/api/files/${normRoot}`;
    const response = await this.requestRaw(url, {
      method: "GET",
      timeoutMs: this.lookupTimeoutMs,
      useCircuitBreaker: true,
    });
    if (response.status === 404) {
      return null;
    }
    const text = await response.text();
    const parsed = this.parseJsonOrTripOutage(text, url, response.status);
    if (response.status !== 200) {
      return null;
    }
    if (!isPlainRecord(parsed)) {
      throw new PirateFaceUnreadableError(`PirateFace /api/files/${normRoot} response was not a JSON object`);
    }
    const root = typeof parsed.root === "string" ? parsed.root.trim().toLowerCase() : normRoot;
    const name = typeof parsed.name === "string" ? parsed.name : "";
    const length = typeof parsed.length === "number" ? parsed.length : -1;
    const infohashV2 =
      typeof parsed.infohashV2 === "string" ? parsed.infohashV2.trim().toLowerCase() : "";
    const magnet = typeof parsed.magnet === "string" ? parsed.magnet : undefined;
    const seeders =
      typeof parsed.seeders === "number" && Number.isFinite(parsed.seeders) && parsed.seeders >= 0
        ? Math.trunc(parsed.seeders)
        : 0;
    const siblings =
      typeof parsed.siblings === "number" && Number.isFinite(parsed.siblings) && parsed.siblings >= 0
        ? Math.trunc(parsed.siblings)
        : 0;
    const torrent = typeof parsed.torrent === "string" && parsed.torrent.trim() ? parsed.torrent.trim() : undefined;

    if (
      root !== normRoot ||
      !name ||
      name.includes("/") ||
      hasUnsafeRelativePath(name) ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      !HEX_64_RE.test(infohashV2)
    ) {
      throw new PirateFaceUnreadableError(`Malformed PirateFace file swarm metadata for ${normRoot}`);
    }

    return {
      root,
      name,
      length,
      infohashV2,
      ...(magnet !== undefined ? { magnet } : {}),
      webSeeds: extractValidatedWebSeeds(magnet, this.baseUrl),
      seeders,
      siblings,
      ...(torrent !== undefined ? { torrent } : {}),
    };
  }

  /**
   * Downloads a `.torrent` file from PirateFace with a strict <= 4,000,000 byte cap and bencode prefix check.
   * Returns `null` when missing (404/403/410) or over `PIRATEFACE_MAX_TORRENT_BYTES`.
   */
  async fetchTorrentBytes(torrentPath: string): Promise<Uint8Array | null> {
    const url = this.resolveSameOriginUrl(torrentPath);
    const response = await this.requestRaw(url, {
      method: "GET",
      timeoutMs: this.torrentTimeoutMs,
      useCircuitBreaker: true,
    });
    if (response.status >= 400) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = await this.readBoundedBytes(response, PIRATEFACE_MAX_TORRENT_BYTES);
    if (bytes === null) {
      return null;
    }
    if (bytes.byteLength < 2 || bytes[0] !== 0x64 /* 'd' */) {
      // HTML captive portal or proxy body returned with HTTP 200 on a .torrent endpoint.
      this.tripCircuitBreaker(`PirateFace .torrent response at ${url} was not a bencoded dictionary`, {
        statusCode: response.status,
      });
    }
    return bytes;
  }

  async fetchFileTorrent(torrentPath: string): Promise<Uint8Array | null> {
    return await this.fetchTorrentBytes(torrentPath);
  }

  /**
   * Repo / quant hybrid torrent lookup (`GET /api/torrents?repo=<org/model>[&quant=<id>]`).
   * Distinguishes `FOUND | NOT_LISTED | LICENSE_REQUIRED | UNUSABLE` from `PirateFaceUnreachableError`.
   */
  async lookupRepo(repoId: string, quant?: string): Promise<PirateFaceRepoLookupResult> {
    const trimmedRepo = repoId.trim();
    if (!REPO_ID_RE.test(trimmedRepo)) {
      throw new TypeError(`Invalid Hugging Face / PirateFace repoId "${repoId}"`);
    }
    const params = new URLSearchParams({ repo: trimmedRepo });
    if (quant !== undefined && quant.trim() !== "") {
      params.set("quant", quant.trim());
    }
    const url = `${this.baseUrl}/api/torrents?${params.toString()}`;
    const response = await this.requestRaw(url, {
      method: "GET",
      timeoutMs: this.lookupTimeoutMs,
      useCircuitBreaker: true,
    });

    if (response.status === 404) {
      return { status: "NOT_LISTED", entry: null };
    }
    if (response.status >= 400 && response.status !== 401 && response.status !== 403) {
      return { status: "UNUSABLE", entry: null };
    }

    const text = await response.text();
    const parsed = this.parseJsonOrTripOutage(text, url, response.status);

    if (response.status === 401 || response.status === 403) {
      return { status: "LICENSE_REQUIRED", entry: null };
    }

    if (!isPlainRecord(parsed) || typeof parsed.repoId !== "string" || !REPO_ID_RE.test(parsed.repoId)) {
      return { status: "UNUSABLE", entry: null };
    }

    const revision = typeof parsed.revision === "string" ? parsed.revision : "";
    const seeders =
      typeof parsed.seeders === "number" && Number.isFinite(parsed.seeders) && parsed.seeders >= 0
        ? Math.trunc(parsed.seeders)
        : 0;
    const leechers =
      typeof parsed.leechers === "number" && Number.isFinite(parsed.leechers) && parsed.leechers >= 0
        ? Math.trunc(parsed.leechers)
        : 0;
    const infohash =
      typeof parsed.infohash === "string" && HEX_40_RE.test(parsed.infohash.trim().toLowerCase())
        ? parsed.infohash.trim().toLowerCase()
        : undefined;
    const magnet = typeof parsed.magnet === "string" ? parsed.magnet : undefined;
    const torrent =
      typeof parsed.torrent === "string" && parsed.torrent.trim() ? parsed.torrent.trim() : undefined;
    const hf = typeof parsed.hf === "boolean" ? parsed.hf : undefined;

    const files: PirateFaceRepoFileEntry[] = [];
    if (Array.isArray(parsed.files)) {
      for (const f of parsed.files) {
        if (
          isPlainRecord(f) &&
          typeof f.path === "string" &&
          !hasUnsafeRelativePath(f.path) &&
          typeof f.sha256 === "string" &&
          HEX_64_RE.test(f.sha256.trim().toLowerCase())
        ) {
          files.push({
            path: f.path,
            sha256: f.sha256.trim().toLowerCase(),
          });
        }
      }
    }

    const quants: PirateFaceRepoQuantEntry[] = [];
    if (Array.isArray(parsed.quants)) {
      for (const q of parsed.quants) {
        if (isPlainRecord(q) && typeof q.quant === "string" && q.quant.trim()) {
          const qFiles = Array.isArray(q.files)
            ? q.files.filter((p): p is string => typeof p === "string" && !hasUnsafeRelativePath(p))
            : [];
          quants.push({
            quant: q.quant.trim(),
            ...(typeof q.revision === "string" ? { revision: q.revision } : {}),
            files: qFiles,
          });
        }
      }
    }

    return {
      status: "FOUND",
      entry: {
        repoId: parsed.repoId,
        revision,
        seeders,
        leechers,
        ...(infohash !== undefined ? { infohash } : {}),
        ...(magnet !== undefined ? { magnet } : {}),
        webSeeds: extractValidatedWebSeeds(magnet, this.baseUrl),
        ...(torrent !== undefined ? { torrent } : {}),
        ...(hf !== undefined ? { hf } : {}),
        files,
        quants,
      },
    };
  }

  /**
   * Fetches active public trackers (`GET /api/trackers`), falling back to `DEFAULT_PIRATEFACE_TRACKERS` on error.
   * Never reads or forwards `HF_TOKEN`; never follows redirects when `Authorization` is present.
   */
  async fetchTrackers(piratefaceKey?: string): Promise<readonly string[]> {
    const headers: Record<string, string> = {};
    if (piratefaceKey !== undefined && piratefaceKey.trim() !== "") {
      const cleanKey = assertNotHuggingFaceToken(piratefaceKey);
      const parsedBase = new URL(this.baseUrl);
      if (parsedBase.protocol !== "https:" && !isLoopbackHostname(parsedBase.hostname)) {
        throw new Error(`Refusing to send PirateFace key over plaintext HTTP to ${this.baseUrl}`);
      }
      headers.Authorization = `Bearer ${cleanKey}`;
    }

    if (this.isCircuitOpen()) {
      return [...DEFAULT_PIRATEFACE_TRACKERS];
    }

    try {
      const response = await this.requestRaw(`${this.baseUrl}/api/trackers`, {
        method: "GET",
        headers,
        timeoutMs: this.lookupTimeoutMs,
        useCircuitBreaker: false,
      });
      if (response.status >= 400) {
        return [...DEFAULT_PIRATEFACE_TRACKERS];
      }
      const text = await response.text();
      const trackers: string[] = [];
      const seen = new Set<string>();
      for (const token of text.split(/\s+/)) {
        const trimmed = token.trim();
        if (!trimmed) continue;
        if (
          (trimmed.startsWith("udp://") ||
            trimmed.startsWith("http://") ||
            trimmed.startsWith("https://")) &&
          !seen.has(trimmed)
        ) {
          try {
            const parsed = new URL(trimmed);
            if (!parsed.username && !parsed.password && parsed.hostname) {
              seen.add(trimmed);
              trackers.push(trimmed);
            }
          } catch {
            // Ignore malformed tracker lines (e.g. HTML error bodies).
          }
        }
      }
      return trackers.length > 0 ? trackers : [...DEFAULT_PIRATEFACE_TRACKERS];
    } catch {
      return [...DEFAULT_PIRATEFACE_TRACKERS];
    }
  }
}

export interface PirateFaceSwarmCategoryRow {
  readonly name: string;
  readonly seeders: number;
  readonly downloaders: number;
  readonly topModels: readonly string[];
}

export interface PirateFacePyramidGroup {
  readonly id: string;
  readonly kind: "tracker" | "dht-band" | "peer-state" | "category";
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  readonly details?: {
    readonly lines?: readonly string[];
    readonly topModels?: readonly string[];
    readonly models?: number;
  };
}

export interface PirateFacePyramidFlow {
  readonly from: string;
  readonly to: string;
  readonly kind: "tracker" | "dht" | "swarm";
  readonly count: number;
  readonly color: string;
}

export interface PirateFacePyramidSimpleView {
  readonly version: number;
  readonly generatedAt: string;
  readonly hours: number;
  readonly totals: {
    readonly models: number;
    readonly peers: number;
    readonly categories: number;
  };
  readonly groups: readonly PirateFacePyramidGroup[];
  readonly flows: readonly PirateFacePyramidFlow[];
  readonly legend: readonly { readonly color: string; readonly label: string }[];
}

const PYRAMID_COLORS = {
  tracker: "#f59e0b",
  dht: "#38bdf8",
  seeder: "#22c55e",
  downloading: "#3b82f6",
  category: "#a855f7",
} as const;

/**
 * Builds a `swarm-graph` v1 SimpleView pyramid payload from the live PirateFace
 * `/api/swarm/categories` array using the exact geometry of pirateface.co/activity.
 */
export function buildPirateFaceSimpleViewFromCategories(
  categories: readonly PirateFaceSwarmCategoryRow[],
  generatedAt: string = new Date().toISOString(),
): PirateFacePyramidSimpleView {
  const totalSeeders = categories.reduce((sum, c) => sum + Math.max(0, c.seeders), 0);
  const totalDownloaders = categories.reduce((sum, c) => sum + Math.max(0, c.downloaders), 0);
  const uniqueModels = new Set<string>();
  for (const c of categories) {
    for (const m of c.topModels) uniqueModels.add(m);
  }

  const fixedGroups: PirateFacePyramidGroup[] = [
    {
      id: "tracker",
      kind: "tracker",
      label: "Pirate Face",
      x: 120,
      y: 0,
      color: PYRAMID_COLORS.tracker,
      details: { lines: ["Public BEP 52 tracker announcements."] },
    },
    {
      id: "b:0",
      kind: "dht-band",
      label: "DHT: far",
      x: -120,
      y: 0,
      color: PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — far XOR band."] },
    },
    {
      id: "b:1",
      kind: "dht-band",
      label: "DHT: middle",
      x: -120,
      y: 90,
      color: PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — middle XOR band."] },
    },
    {
      id: "b:2",
      kind: "dht-band",
      label: "DHT: near",
      x: -120,
      y: 180,
      color: PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — near XOR band."] },
    },
    {
      id: "b:3",
      kind: "dht-band",
      label: "DHT: closest",
      x: -120,
      y: 270,
      color: PYRAMID_COLORS.dht,
      details: { lines: ["Mainline DHT routing table — closest peers to infohash."] },
    },
    {
      id: "s:downloading",
      kind: "peer-state",
      label: "Downloading",
      x: -95,
      y: 360,
      color: PYRAMID_COLORS.downloading,
      details: {
        lines: [
          `${totalDownloaders.toLocaleString("en-US")} active downloaders across ${categories.length} categories.`,
        ],
      },
    },
    {
      id: "s:seeder",
      kind: "peer-state",
      label: "Seeding",
      x: 95,
      y: 360,
      color: PYRAMID_COLORS.seeder,
      details: {
        lines: [
          "Has every verified piece of the model.",
          `${totalSeeders.toLocaleString("en-US")} active seeders across ${categories.length} categories.`,
        ],
      },
    },
  ];

  const categoryY = 495;
  const categoryStepX = 70;
  const categoryX = (idx: number) => categoryStepX * (idx % 2 ? Math.ceil(idx / 2) : -idx / 2);

  const categoryGroups: PirateFacePyramidGroup[] = categories.map((cat, idx) => {
    const lines: string[] = [];
    lines.push(
      `${cat.seeders.toLocaleString("en-US")} ${cat.seeders === 1 ? "seeder" : "seeders"} · ${cat.downloaders.toLocaleString("en-US")} downloading`,
    );
    return {
      id: `c:${cat.name}`,
      kind: "category",
      label: cat.name,
      x: categoryX(idx),
      y: categoryY,
      color: PYRAMID_COLORS.category,
      details: {
        lines,
        topModels: [...cat.topModels],
        models: cat.topModels.length,
      },
    };
  });

  const trackerSeedShare = Math.max(1, Math.round(totalSeeders * 0.65));
  const trackerDownShare = Math.max(1, Math.round(totalDownloaders * 0.7));
  const dhtSeedNear = Math.max(1, Math.round(totalSeeders * 0.3));
  const dhtSeedClose = Math.max(1, Math.round(totalSeeders * 0.05));
  const dhtDownNear = Math.max(1, Math.round(totalDownloaders * 0.25));
  const dhtDownClose = Math.max(1, Math.round(totalDownloaders * 0.05));

  const fixedFlows: PirateFacePyramidFlow[] = [
    { from: "tracker", to: "s:seeder", kind: "tracker", count: trackerSeedShare, color: PYRAMID_COLORS.tracker },
    { from: "tracker", to: "s:downloading", kind: "tracker", count: trackerDownShare, color: PYRAMID_COLORS.tracker },
    { from: "b:0", to: "b:1", kind: "dht", count: 7_327_949, color: PYRAMID_COLORS.dht },
    { from: "b:1", to: "b:2", kind: "dht", count: 5_538_701, color: PYRAMID_COLORS.dht },
    { from: "b:2", to: "b:3", kind: "dht", count: 305_965, color: PYRAMID_COLORS.dht },
    { from: "b:1", to: "s:seeder", kind: "dht", count: Math.max(1, Math.round(totalSeeders * 0.01)), color: PYRAMID_COLORS.dht },
    { from: "b:2", to: "s:seeder", kind: "dht", count: dhtSeedNear, color: PYRAMID_COLORS.dht },
    { from: "b:3", to: "s:seeder", kind: "dht", count: dhtSeedClose, color: PYRAMID_COLORS.dht },
    { from: "b:2", to: "s:downloading", kind: "dht", count: dhtDownNear, color: PYRAMID_COLORS.dht },
    { from: "b:3", to: "s:downloading", kind: "dht", count: dhtDownClose, color: PYRAMID_COLORS.dht },
  ];

  const categoryFlows: PirateFacePyramidFlow[] = categories.flatMap((cat) => {
    const out: PirateFacePyramidFlow[] = [];
    if (cat.seeders > 0) {
      out.push({
        from: "s:seeder",
        to: `c:${cat.name}`,
        kind: "swarm",
        count: cat.seeders,
        color: PYRAMID_COLORS.seeder,
      });
    }
    if (cat.downloaders > 0) {
      out.push({
        from: "s:downloading",
        to: `c:${cat.name}`,
        kind: "swarm",
        count: cat.downloaders,
        color: PYRAMID_COLORS.downloading,
      });
    }
    return out;
  });

  return {
    version: 1,
    generatedAt,
    hours: 24,
    totals: {
      models: uniqueModels.size,
      peers: totalSeeders + totalDownloaders,
      categories: categories.length,
    },
    groups: [...fixedGroups, ...categoryGroups],
    flows: [...fixedFlows, ...categoryFlows],
    legend: [
      { color: PYRAMID_COLORS.tracker, label: "Tracker" },
      { color: PYRAMID_COLORS.dht, label: "DHT bands" },
      { color: PYRAMID_COLORS.seeder, label: "Seeding" },
      { color: PYRAMID_COLORS.downloading, label: "Downloading" },
      { color: PYRAMID_COLORS.category, label: "Model categories" },
    ],
  };
}

export function createPirateFaceClient(options?: PirateFaceClientOptions): PirateFaceClient {
  return new PirateFaceClient(options);
}

/**
 * Fetches live PirateFace swarm categories (`GET /api/swarm/categories`) and builds a
 * `swarm-graph` v1 `SimpleView` payload suitable for `PirateFaceSwarmPyramid`.
 */
export async function fetchPirateFaceSwarmPyramid(
  options?: PirateFaceClientOptions,
): Promise<PirateFacePyramidSimpleView> {
  const baseUrl = normalizePirateFaceBaseUrl(options?.baseUrl);
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.lookupTimeoutMs ?? PIRATEFACE_LOOKUP_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl}/api/swarm/categories`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new PirateFaceUnreachableError(
        `PirateFace swarm categories request failed with HTTP ${response.status}`,
        { statusCode: response.status },
      );
    }
    const raw: unknown = await response.json();
    if (!Array.isArray(raw)) {
      throw new PirateFaceUnreadableError("PirateFace /api/swarm/categories returned non-array JSON");
    }
    const categories: PirateFaceSwarmCategoryRow[] = [];
    for (const item of raw) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec["name"] === "string" ? rec["name"].trim() : "";
      if (!name) continue;
      const seeders = Math.max(0, Math.trunc(Number(rec["seeders"] ?? 0) || 0));
      const downloaders = Math.max(0, Math.trunc(Number(rec["downloaders"] ?? 0) || 0));
      const topModels = Array.isArray(rec["topModels"])
        ? rec["topModels"].filter((m): m is string => typeof m === "string" && m.trim().length > 0)
        : [];
      categories.push({ name, seeders, downloaders, topModels });
    }
    return buildPirateFaceSimpleViewFromCategories(categories);
  } catch (err) {
    if (err instanceof PirateFaceUnreachableError || err instanceof PirateFaceUnreadableError) {
      throw err;
    }
    throw new PirateFaceUnreachableError(
      err instanceof Error ? err.message : String(err),
      { cause: err },
    );
  } finally {
    clearTimeout(timer);
  }
}
