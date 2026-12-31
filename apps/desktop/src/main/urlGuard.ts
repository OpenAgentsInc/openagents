import dns from "node:dns";

export type IpAddressCategory =
  | "public"
  | "loopback"
  | "private"
  | "cgnat"
  | "link-local"
  | "multicast"
  | "unspecified"
  | "reserved";

export interface IpClassification {
  readonly version: 4 | 6;
  readonly category: IpAddressCategory;
  readonly isIpv4Mapped: boolean;
}

export interface ExternalUrlOptions {
  /** Allow `http:` in addition to `https:`. Defaults to `true`. */
  readonly allowHttp?: boolean;
  /** Allow embedded `user:pass@` credentials in URLs. Defaults to `false`. */
  readonly allowCredentials?: boolean;
  /**
   * Allow loopback hosts (`localhost`, `127.0.0.0/8`, `::1`).
   * Defaults to `true` in `validateExternalUrl` for backward compatibility
   * with local browser opens, and `false` in `validateExternalFetchUrl`.
   */
  readonly allowLoopback?: boolean;
  /** Allow private/LAN/ULA IPs (`10/8`, `172.16/12`, `192.168/16`, `fc00::/7`). Defaults to `false`. */
  readonly allowPrivateNetwork?: boolean;
  /** Allow CGNAT / Tailscale IPs (`100.64.0.0/10`). Defaults to `false`. */
  readonly allowCgnat?: boolean;
  /** Maximum allowed URL length. Defaults to `4096`. */
  readonly maxLength?: number;
}

export interface DnsLookupEntry {
  readonly address: string;
  readonly family: number;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim?: boolean },
) => Promise<readonly DnsLookupEntry[]>;

export interface ExternalFetchUrlOptions extends ExternalUrlOptions {
  /** Optional DNS lookup override for testing; defaults to `dns.promises.lookup`. */
  readonly lookup?: DnsLookupFn;
}

const DEFAULT_MAX_URL_LENGTH = 4096;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const CANONICAL_IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEX_PART_RE = /^0[xX][0-9a-fA-F]+$/;
const OCTAL_PART_RE = /^0[0-7]+$/;
const DECIMAL_PART_RE = /^(?:0|[1-9][0-9]*)$/;
const HEX_GROUP_RE = /^[0-9a-fA-F]{1,4}$/;
const AUTHORITY_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#\\]*)/;

/**
 * Parses a strict canonical dotted-quad IPv4 address (no leading zeros,
 * 4 decimal octets in 0..255) into an unsigned 32-bit integer.
 */
export function parseCanonicalIpv4(input: string): number | null {
  const match = CANONICAL_IPV4_RE.exec(input);
  if (!match) return null;

  let result = 0;
  for (let i = 1; i <= 4; i++) {
    const part = match[i]!;
    // Reject leading zeros such as "0177" or "00" (octal obfuscation).
    if (part.length > 1 && part.startsWith("0")) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    result = (result * 256) + value;
  }
  return result >>> 0;
}

function parseInetAtonPart(part: string): number | null {
  if (part.length === 0) return null;
  if (HEX_PART_RE.test(part)) {
    const parsed = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  if (OCTAL_PART_RE.test(part)) {
    const parsed = Number.parseInt(part, 8);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  if (DECIMAL_PART_RE.test(part)) {
    const parsed = Number(part);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

/**
 * Parses inet_aton-style IPv4 representations including single-integer
 * (`2130706433`), hex (`0x7f000001`), octal (`0177.0.0.1`), and short forms
 * (`127.1`, `127.0.1`) into an unsigned 32-bit integer.
 */
export function parseObfuscatedIpv4(input: string): number | null {
  if (input.length === 0 || input.length > 64) return null;
  const parts = input.split(".");
  if (parts.length < 1 || parts.length > 4) return null;

  const nums: number[] = [];
  for (const part of parts) {
    const n = parseInetAtonPart(part);
    if (n === null) return null;
    nums.push(n);
  }

  // Last part takes the remaining bits; all preceding parts must fit in 8 bits.
  const lastIndex = nums.length - 1;
  for (let i = 0; i < lastIndex; i++) {
    if (nums[i]! > 0xff) return null;
  }

  const last = nums[lastIndex]!;
  if (nums.length === 1) {
    if (last > 0xffffffff) return null;
    return last >>> 0;
  }
  if (nums.length === 2) {
    if (last > 0xffffff) return null;
    return (((nums[0]! << 24) >>> 0) + last) >>> 0;
  }
  if (nums.length === 3) {
    if (last > 0xffff) return null;
    return ((((nums[0]! << 24) >>> 0) + ((nums[1]! << 16) >>> 0) + last)) >>> 0;
  }
  if (last > 0xff) return null;
  return (
    ((nums[0]! << 24) >>> 0) +
    ((nums[1]! << 16) >>> 0) +
    ((nums[2]! << 8) >>> 0) +
    last
  ) >>> 0;
}

/**
 * Classifies an unsigned 32-bit IPv4 integer into its network category.
 */
export function classifyIpv4Number(ip: number): IpAddressCategory {
  const u = ip >>> 0;
  const first = (u >>> 24) & 0xff;
  const second = (u >>> 16) & 0xff;
  const third = (u >>> 8) & 0xff;

  if (first === 0) return "unspecified"; // 0.0.0.0/8
  if (first === 10) return "private"; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return "cgnat"; // 100.64.0.0/10
  if (first === 127) return "loopback"; // 127.0.0.0/8
  if (first === 169 && second === 254) return "link-local"; // 169.254.0.0/16 (cloud metadata)
  if (first === 172 && second >= 16 && second <= 31) return "private"; // 172.16.0.0/12
  if (first === 192 && second === 0 && third === 0) return "reserved"; // 192.0.0.0/24
  if (first === 192 && second === 0 && third === 2) return "reserved"; // 192.0.2.0/24 (TEST-NET-1)
  if (first === 192 && second === 168) return "private"; // 192.168.0.0/16
  if (first === 198 && (second === 18 || second === 19)) return "reserved"; // 198.18.0.0/15
  if (first === 198 && second === 51 && third === 100) return "reserved"; // 198.51.100.0/24 (TEST-NET-2)
  if (first === 203 && second === 0 && third === 113) return "reserved"; // 203.0.113.0/24 (TEST-NET-3)
  if (first >= 224 && first <= 239) return "multicast"; // 224.0.0.0/4
  if (first >= 240) return "reserved"; // 240.0.0.0/4 (includes 255.255.255.255)
  return "public";
}

function parseIpv6SegmentList(segment: string): number[] | null {
  if (segment === "") return [];
  const rawParts = segment.split(":");
  const groups: number[] = [];

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i]!;
    if (part.includes(".")) {
      // Embedded IPv4 tail is only valid as the final segment.
      if (i !== rawParts.length - 1) return null;
      const ipv4 = parseCanonicalIpv4(part);
      if (ipv4 === null) return null;
      groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
    } else {
      if (!HEX_GROUP_RE.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
  }
  return groups;
}

/**
 * Parses an IPv6 address (with or without `[...]` brackets, compressed `::`,
 * or embedded IPv4 tail like `::ffff:127.0.0.1`) into 8 unsigned 16-bit groups.
 */
export function parseIpv6(raw: string): Uint16Array | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 128) return null;
  let addr = raw.trim();
  if (addr.startsWith("[") && addr.endsWith("]")) {
    addr = addr.slice(1, -1);
  }
  if (!addr.includes(":")) return null;

  // Strip optional zone index (e.g. fe80::1%en0); caller handles zone-scoped addresses.
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx);
  }

  const doubleColonParts = addr.split("::");
  if (doubleColonParts.length > 2) return null;

  if (doubleColonParts.length === 1) {
    const groups = parseIpv6SegmentList(doubleColonParts[0]!);
    if (!groups || groups.length !== 8) return null;
    return Uint16Array.from(groups);
  }

  const left = parseIpv6SegmentList(doubleColonParts[0]!);
  const right = parseIpv6SegmentList(doubleColonParts[1]!);
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  const out = new Uint16Array(8);
  for (let i = 0; i < left.length; i++) {
    out[i] = left[i]!;
  }
  for (let i = 0; i < right.length; i++) {
    out[left.length + missing + i] = right[i]!;
  }
  return out;
}

/**
 * Classifies any IPv4 (canonical or obfuscated) or IPv6 (including IPv4-mapped,
 * IPv4-compatible, IPv4-translated, NAT64, and 6to4) address string.
 * Returns `null` if `rawIp` is not an IP address literal.
 */
export function classifyIpAddress(rawIp: string): IpClassification | null {
  if (typeof rawIp !== "string") return null;
  let trimmed = rawIp.trim();
  if (trimmed.length === 0) return null;

  const hasBrackets = trimmed.startsWith("[") && trimmed.endsWith("]");
  if (hasBrackets) {
    trimmed = trimmed.slice(1, -1);
  }

  if (trimmed.includes(":")) {
    const hasZone = trimmed.includes("%");
    const groups = parseIpv6(trimmed);
    if (!groups) return null;

    // Zone-scoped IPv6 addresses (e.g. fe80::1%en0) are always link-local.
    if (hasZone) {
      return { version: 6, category: "link-local", isIpv4Mapped: false };
    }

    const g0 = groups[0]!;
    const g1 = groups[1]!;
    const g2 = groups[2]!;
    const g3 = groups[3]!;
    const g4 = groups[4]!;
    const g5 = groups[5]!;
    const g6 = groups[6]!;
    const g7 = groups[7]!;

    // :: (unspecified)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) {
      return { version: 6, category: "unspecified", isIpv4Mapped: false };
    }

    // ::1 (loopback)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
      return { version: 6, category: "loopback", isIpv4Mapped: false };
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      const mappedIpv4 = (((g6 << 16) >>> 0) | g7) >>> 0;
      return {
        version: 6,
        category: classifyIpv4Number(mappedIpv4),
        isIpv4Mapped: true,
      };
    }

    // ::ffff:0:0:0/96 (IPv4-translated IPv6)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      const mappedIpv4 = (((g6 << 16) >>> 0) | g7) >>> 0;
      return {
        version: 6,
        category: classifyIpv4Number(mappedIpv4),
        isIpv4Mapped: true,
      };
    }

    // ::/96 (deprecated IPv4-compatible IPv6, e.g. ::127.0.0.1)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      const mappedIpv4 = (((g6 << 16) >>> 0) | g7) >>> 0;
      const mappedCat = classifyIpv4Number(mappedIpv4);
      return {
        version: 6,
        category: mappedCat === "public" ? "reserved" : mappedCat,
        isIpv4Mapped: true,
      };
    }

    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      const mappedIpv4 = (((g6 << 16) >>> 0) | g7) >>> 0;
      return {
        version: 6,
        category: classifyIpv4Number(mappedIpv4),
        isIpv4Mapped: true,
      };
    }

    // 2002::/16 (6to4 embeds IPv4 in groups 1 and 2)
    if (g0 === 0x2002) {
      const embeddedIpv4 = (((g1 << 16) >>> 0) | g2) >>> 0;
      const embeddedCat = classifyIpv4Number(embeddedIpv4);
      if (embeddedCat !== "public") {
        return { version: 6, category: embeddedCat, isIpv4Mapped: true };
      }
    }

    // fc00::/7 (Unique Local Addresses)
    if ((g0 & 0xfe00) === 0xfc00) {
      return { version: 6, category: "private", isIpv4Mapped: false };
    }

    // fe80::/10 (Link-local)
    if ((g0 & 0xffc0) === 0xfe80) {
      return { version: 6, category: "link-local", isIpv4Mapped: false };
    }

    // fec0::/10 (Deprecated site-local)
    if ((g0 & 0xffc0) === 0xfec0) {
      return { version: 6, category: "private", isIpv4Mapped: false };
    }

    // ff00::/8 (Multicast)
    if ((g0 & 0xff00) === 0xff00) {
      return { version: 6, category: "multicast", isIpv4Mapped: false };
    }

    // 2001:db8::/32 (Documentation)
    if (g0 === 0x2001 && g1 === 0x0db8) {
      return { version: 6, category: "reserved", isIpv4Mapped: false };
    }

    // 100::/64 (Discard-only)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
      return { version: 6, category: "reserved", isIpv4Mapped: false };
    }

    return { version: 6, category: "public", isIpv4Mapped: false };
  }

  // Strip trailing dots for IPv4 literals (e.g. "127.0.0.1.").
  const normalized = trimmed.replace(/\.+$/, "");
  const ipv4 = parseCanonicalIpv4(normalized) ?? parseObfuscatedIpv4(normalized);
  if (ipv4 === null) return null;

  return {
    version: 4,
    category: classifyIpv4Number(ipv4),
    isIpv4Mapped: false,
  };
}

function isClassificationAllowed(
  classification: IpClassification,
  options: {
    readonly allowLoopback: boolean;
    readonly allowPrivateNetwork: boolean;
    readonly allowCgnat: boolean;
  },
): boolean {
  // Never allow IPv4-mapped IPv6 bypasses for non-public addresses.
  if (classification.isIpv4Mapped && classification.category !== "public") {
    return false;
  }

  switch (classification.category) {
    case "public":
      return true;
    case "loopback":
      return options.allowLoopback;
    case "private":
      return options.allowPrivateNetwork;
    case "cgnat":
      return options.allowCgnat;
    case "link-local":
    case "multicast":
    case "unspecified":
    case "reserved":
      return false;
  }
}

/**
 * Returns `true` if `rawIp` is a private, loopback, CGNAT, link-local,
 * multicast, unspecified, or reserved IP address (or IPv4-mapped IPv6 equivalent),
 * according to the optional allow flags. Returns `false` for public IPs and
 * non-IP strings.
 */
export function isPrivateOrReservedIp(
  rawIp: string,
  options: Pick<ExternalUrlOptions, "allowLoopback" | "allowPrivateNetwork" | "allowCgnat"> = {},
): boolean {
  const classification = classifyIpAddress(rawIp);
  if (!classification) return false;
  return !isClassificationAllowed(classification, {
    allowLoopback: options.allowLoopback ?? false,
    allowPrivateNetwork: options.allowPrivateNetwork ?? false,
    allowCgnat: options.allowCgnat ?? false,
  });
}

function extractRawAuthorityHost(rawUrl: string): string | null {
  const match = AUTHORITY_RE.exec(rawUrl);
  if (!match) return null;
  let authority = match[1]!;
  const atIdx = authority.lastIndexOf("@");
  if (atIdx !== -1) {
    authority = authority.slice(atIdx + 1);
  }
  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]");
    if (closeIdx === -1) return null;
    return authority.slice(0, closeIdx + 1);
  }
  return authority.replace(/:\d*$/, "");
}

function isObfuscatedIpv4Host(rawHost: string): boolean {
  if (!rawHost || rawHost.startsWith("[")) return false;
  const normalized = rawHost.replace(/\.+$/, "");
  if (normalized.length === 0) return false;
  return parseCanonicalIpv4(normalized) === null && parseObfuscatedIpv4(normalized) !== null;
}

function isBlockedSpecialHostname(
  hostname: string,
  options: {
    readonly allowLoopback: boolean;
    readonly allowPrivateNetwork: boolean;
  },
): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/, "");
  if (normalized.length === 0) return true;

  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return !options.allowLoopback;
  }

  // Cloud metadata hostnames are always blocked.
  if (
    normalized === "metadata.google.internal" ||
    normalized === "metadata.goog" ||
    normalized === "metadata"
  ) {
    return true;
  }

  if (normalized.endsWith(".local") || normalized.endsWith(".internal")) {
    return !options.allowPrivateNetwork;
  }

  return false;
}

function validateUrlCore(
  raw: string,
  resolvedOptions: {
    readonly allowHttp: boolean;
    readonly allowCredentials: boolean;
    readonly allowLoopback: boolean;
    readonly allowPrivateNetwork: boolean;
    readonly allowCgnat: boolean;
    readonly maxLength: number;
  },
): URL | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > resolvedOptions.maxLength) return null;

  // Reject ASCII control chars (CR, LF, TAB, NUL) before WHATWG URL strips them.
  if (CONTROL_CHAR_RE.test(trimmed)) return null;

  // Reject obfuscated IPv4 literals (hex, octal, single-integer, short-form)
  // before WHATWG URL canonicalizes them into dotted-quad IPv4.
  const rawHost = extractRawAuthorityHost(trimmed);
  if (rawHost !== null && isObfuscatedIpv4Host(rawHost)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  // Strict scheme allowlist.
  const isHttps = parsed.protocol === "https:";
  const isHttp = parsed.protocol === "http:" && resolvedOptions.allowHttp;
  if (!isHttps && !isHttp) {
    return null;
  }

  // Block embedded credentials (`user:pass@host`) unless explicitly permitted.
  if (!resolvedOptions.allowCredentials && (parsed.username !== "" || parsed.password !== "")) {
    return null;
  }

  const hostname = parsed.hostname;
  if (!hostname) return null;

  // Check special local/metadata hostnames.
  if (
    isBlockedSpecialHostname(hostname, {
      allowLoopback: resolvedOptions.allowLoopback,
      allowPrivateNetwork: resolvedOptions.allowPrivateNetwork,
    })
  ) {
    return null;
  }

  // Check IP literals (IPv4, IPv6, IPv4-mapped IPv6, etc.).
  const classification = classifyIpAddress(hostname);
  if (classification !== null) {
    if (
      !isClassificationAllowed(classification, {
        allowLoopback: resolvedOptions.allowLoopback,
        allowPrivateNetwork: resolvedOptions.allowPrivateNetwork,
        allowCgnat: resolvedOptions.allowCgnat,
      })
    ) {
      return null;
    }
  }

  return parsed;
}

/**
 * Strict URL validation for Electron external browser opens and
 * `setWindowOpenHandler`. Blocks unsafe schemes (`file:`, `javascript:`,
 * `data:`, `vbscript:`, `smb:`, `ftp:`, etc.), embedded credentials,
 * obfuscated IPv4 literals, private/CGNAT/link-local/metadata/multicast/reserved
 * IPs, and IPv4-mapped IPv6 SSRF bypasses.
 *
 * Defaults `allowLoopback: true` for backward compatibility with local dev and
 * local bridge URLs opened in the user's browser; pass `{ allowLoopback: false }`
 * to reject loopback as well.
 */
export function validateExternalUrl(
  raw: string,
  options: ExternalUrlOptions = {},
): URL | null {
  return validateUrlCore(raw, {
    allowHttp: options.allowHttp ?? true,
    allowCredentials: options.allowCredentials ?? false,
    allowLoopback: options.allowLoopback ?? true,
    allowPrivateNetwork: options.allowPrivateNetwork ?? false,
    allowCgnat: options.allowCgnat ?? false,
    maxLength: options.maxLength ?? DEFAULT_MAX_URL_LENGTH,
  });
}

const defaultDnsLookup: DnsLookupFn = async (hostname, opts) => {
  const entries = await dns.promises.lookup(hostname, {
    all: opts.all,
    verbatim: opts.verbatim ?? true,
  });
  return entries;
};

/**
 * Async SSRF-safe URL validation for outbound `fetch()` requests.
 *
 * Performs all synchronous checks (with `allowLoopback: false` by default) AND
 * resolves all A/AAAA DNS records via `dns.promises.lookup(..., { all: true })`
 * so DNS rebinding or multi-record responses containing loopback, private,
 * CGNAT, link-local/metadata, multicast, or reserved IPs are rejected before fetch.
 * Fails closed (returns `null`) on any DNS resolution error or empty result.
 */
export async function validateExternalFetchUrl(
  rawUrl: string,
  options: ExternalFetchUrlOptions = {},
): Promise<URL | null> {
  const resolvedOptions = {
    allowHttp: options.allowHttp ?? true,
    allowCredentials: options.allowCredentials ?? false,
    allowLoopback: options.allowLoopback ?? false,
    allowPrivateNetwork: options.allowPrivateNetwork ?? false,
    allowCgnat: options.allowCgnat ?? false,
    maxLength: options.maxLength ?? DEFAULT_MAX_URL_LENGTH,
  };

  const parsed = validateUrlCore(rawUrl, resolvedOptions);
  if (!parsed) return null;

  // If the hostname is already an IP literal, synchronous checks already verified it.
  if (classifyIpAddress(parsed.hostname) !== null) {
    return parsed;
  }

  const lookup = options.lookup ?? defaultDnsLookup;
  let records: readonly DnsLookupEntry[];
  try {
    records = await lookup(parsed.hostname, { all: true, verbatim: true });
  } catch {
    return null;
  }

  if (!Array.isArray(records) || records.length === 0) {
    return null;
  }

  for (const record of records) {
    if (!record || typeof record.address !== "string") {
      return null;
    }
    const classification = classifyIpAddress(record.address);
    if (!classification) {
      return null;
    }
    if (
      !isClassificationAllowed(classification, {
        allowLoopback: resolvedOptions.allowLoopback,
        allowPrivateNetwork: resolvedOptions.allowPrivateNetwork,
        allowCgnat: resolvedOptions.allowCgnat,
      })
    ) {
      return null;
    }
  }

  return parsed;
}
