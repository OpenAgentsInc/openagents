/**
 * Strict, pure-TS Bitcoin / Lightning / Spark payment destination parser.
 *
 * Security & runtime invariants:
 * - Zero DOM, zero Node-only APIs (Hermes + Electron + Node compatible).
 * - Non-recursive prefix stripping (safe against adversarial nested QR payloads).
 * - Rejects unsafe URI schemes (`javascript:`, `file:`, `data:`, `vbscript:`,
 *   `http:`, `https:`, etc.) and non-Bitcoin assets (EVM, Solana, Tron, Cashu).
 * - Exact integer/BigInt BTC -> satoshi conversion for BIP-21 `amount=` and
 *   BOLT11 embedded amounts (zero floating-point drift).
 */

import { btcStringToSats, MAX_BITCOIN_SATS_BIGINT } from "./amountInput.ts";

export type BitcoinNetwork = "mainnet" | "testnet" | "regtest" | "signet";

export type ParsedPaymentDestination =
  | {
      readonly kind: "bolt11";
      readonly invoice: string;
      readonly network: BitcoinNetwork;
      readonly amountSats?: number;
      readonly requiresAmount: boolean;
      readonly raw: string;
    }
  | {
      readonly kind: "bitcoin";
      readonly address: string;
      readonly network: BitcoinNetwork;
      readonly amountSats?: number;
      readonly label?: string;
      readonly message?: string;
      readonly lightning?: string;
      readonly requiresAmount: boolean;
      readonly raw: string;
    }
  | {
      readonly kind: "spark";
      readonly address: string;
      readonly network: "mainnet" | "testnet" | "regtest";
      readonly requiresAmount: true;
      readonly raw: string;
    }
  | {
      readonly kind: "lightning_address";
      readonly address: string;
      readonly username: string;
      readonly domain: string;
      readonly requiresAmount: true;
      readonly raw: string;
    }
  | {
      readonly kind: "lnurl";
      readonly lnurl: string;
      readonly requiresAmount: true;
      readonly raw: string;
    }
  | {
      readonly kind: "invalid";
      readonly reason: string;
      readonly raw: string;
    };

const UNSAFE_SCHEME_RE =
  /^(?:javascript|vbscript|data|file|blob|about|http|https|ftp|ftps|ws|wss|mailto|tel|sms|intent|chrome|webkit):/i;

const NON_BITCOIN_SCHEME_RE =
  /^(?:ethereum|eth|solana|sol|tron|trx|cashua|cashub|litecoin|dogecoin|monero|ripple|xrp):/i;

const BLOCKED_ASSET_TOKEN_RE =
  /\b(?:usdc|usdt|pyusd|cashu|erc20|spl|solana|ethereum|polygon|arbitrum|tron)\b/i;

const BECH32_CHARSET_RE = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+$/;

function stripSinglePrefix(input: string, prefix: string): string {
  if (input.toLowerCase().startsWith(prefix.toLowerCase())) {
    return input.slice(prefix.length);
  }
  return input;
}

function parseQueryParams(query: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const segment of query.split("&")) {
    if (!segment) continue;
    const eqIdx = segment.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = segment.slice(0, eqIdx).toLowerCase();
    const rawVal = segment.slice(eqIdx + 1);
    try {
      params.set(key, decodeURIComponent(rawVal.replace(/\+/g, " ")));
    } catch {
      params.set(key, rawVal);
    }
  }
  return params;
}

/**
 * Parses a BOLT11 embedded amount token (e.g. `500u`, `10m`, `2500n`, `1`) into
 * exact integer satoshis using BigInt math.
 *
 * Per BOLT11 spec:
 * - no multiplier: BTC (1e8 sats)
 * - `m` (milli): 1e-3 BTC = 100,000 sats
 * - `u` (micro): 1e-6 BTC = 100 sats
 * - `n` (nano):  1e-9 BTC = 0.1 sats (10n = 1 sat)
 * - `p` (pico):  1e-12 BTC = 0.0001 sats (10_000p = 1 sat)
 */
function parseBolt11AmountSats(amountDigits: string, multiplier: string): number | null {
  if (!amountDigits) return null;
  let value: bigint;
  try {
    value = BigInt(amountDigits);
  } catch {
    return null;
  }
  if (value <= 0n) return null;

  let sats: bigint;
  switch (multiplier) {
    case "":
      sats = value * 100_000_000n;
      break;
    case "m":
      sats = value * 100_000n;
      break;
    case "u":
      sats = value * 100n;
      break;
    case "n":
      // Sub-satoshi precision rounds down only if exact; BOLT11 msats truncated to integer sats
      sats = value / 10n;
      break;
    case "p":
      sats = value / 10_000n;
      break;
    default:
      return null;
  }

  if (sats <= 0n || sats > MAX_BITCOIN_SATS_BIGINT) return null;
  return Number(sats);
}

function parseBolt11Invoice(candidate: string, raw: string): ParsedPaymentDestination | null {
  const lower = candidate.toLowerCase();
  const match = /^(lnbcrt|lntbs|lnbc|lntb)(?:(\d+)([munp])?)?1([qpzry9x8gf2tvdw0s3jn54khce6mua7l]{6,})$/.exec(
    lower,
  );
  if (!match) return null;

  const hrpNet = match[1]!;
  const amountDigits = match[2];
  const multiplier = match[3] ?? "";

  const network: BitcoinNetwork =
    hrpNet === "lnbc"
      ? "mainnet"
      : hrpNet === "lntb"
        ? "testnet"
        : hrpNet === "lntbs"
          ? "signet"
          : "regtest";

  if (amountDigits !== undefined) {
    const amountSats = parseBolt11AmountSats(amountDigits, multiplier);
    if (amountSats === null) {
      return {
        kind: "invalid",
        reason: "BOLT11 invoice contains an invalid or out-of-range amount.",
        raw,
      };
    }
    return {
      kind: "bolt11",
      invoice: candidate,
      network,
      amountSats,
      requiresAmount: false,
      raw,
    };
  }

  return {
    kind: "bolt11",
    invoice: candidate,
    network,
    requiresAmount: true,
    raw,
  };
}

function classifyBitcoinAddressNetwork(address: string): BitcoinNetwork | null {
  const lower = address.toLowerCase();
  // Bech32 / Bech32m SegWit / Taproot addresses (must not mix cases in raw string)
  const isMixedCase = address !== address.toLowerCase() && address !== address.toUpperCase();
  if (/^(?:bc1|tb1|bcrt1)[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{11,87}$/.test(lower)) {
    if (isMixedCase) return null;
    if (lower.startsWith("bc1")) return "mainnet";
    if (lower.startsWith("bcrt1")) return "regtest";
    return "testnet";
  }
  // Legacy Base58Check P2PKH / P2SH (mainnet 1/3, testnet m/n/2)
  if (/^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(address)) {
    return "mainnet";
  }
  if (/^[mn2][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(address)) {
    return "testnet";
  }
  return null;
}

function parseSparkAddress(candidate: string, raw: string): ParsedPaymentDestination | null {
  const lower = candidate.toLowerCase();
  const match = /^(sp1|spark1|sprt1|sparkrt1|spt1|sparkt1)([0-9a-z]{16,})$/.exec(lower);
  if (!match) return null;

  const prefix = match[1]!;
  const body = match[2]!;
  if (!BECH32_CHARSET_RE.test(body)) return null;

  const network: "mainnet" | "testnet" | "regtest" =
    prefix === "sp1" || prefix === "spark1"
      ? "mainnet"
      : prefix === "sprt1" || prefix === "sparkrt1"
        ? "regtest"
        : "testnet";

  return {
    kind: "spark",
    address: candidate,
    network,
    requiresAmount: true,
    raw,
  };
}

function parseLnurl(candidate: string, raw: string): ParsedPaymentDestination | null {
  const lower = candidate.toLowerCase();
  if (!/^lnurl1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{10,}$/.test(lower)) {
    return null;
  }
  return {
    kind: "lnurl",
    lnurl: candidate,
    requiresAmount: true,
    raw,
  };
}

function parseLightningAddress(candidate: string, raw: string): ParsedPaymentDestination | null {
  const match = /^([a-z0-9._+-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})$/i.exec(candidate);
  if (!match) return null;
  const username = match[1]!.toLowerCase();
  const domain = match[2]!.toLowerCase();
  return {
    kind: "lightning_address",
    address: `${username}@${domain}`,
    username,
    domain,
    requiresAmount: true,
    raw,
  };
}

/**
 * Strictly parses a scanned QR payload or pasted payment destination.
 *
 * Supported formats:
 * - `lightning:` / raw BOLT11 (`lnbc...`, `lntb...`, `lnbcrt...`, `lntbs...`)
 * - `bitcoin:` BIP-21 URIs (extracts address, exact BTC `amount` -> sats, `label`,
 *   `message`, and optional `lightning=` fallback) and raw Bitcoin L1 addresses
 * - Spark addresses (`sp1...`, `sprt1...`, `spt1...`, `spark1...`, `spark:...`)
 * - Lightning Addresses (`user@domain.tld`) & `lnurl1...`
 *
 * Rejects unsafe schemes (`javascript:`, `file:`, `data:`, `http:`, etc.) and
 * non-Bitcoin assets cleanly with `{ kind: "invalid", reason, raw }`.
 */
export function parsePaymentDestination(raw: string): ParsedPaymentDestination {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: "invalid", reason: "Payment destination is empty.", raw };
  }

  // Reject control characters / embedded newlines
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      kind: "invalid",
      reason: "Payment destination contains unsafe control characters.",
      raw,
    };
  }

  // Reject dangerous / web URI schemes immediately
  if (UNSAFE_SCHEME_RE.test(trimmed)) {
    const scheme = trimmed.slice(0, trimmed.indexOf(":")).toLowerCase();
    return {
      kind: "invalid",
      reason: `Unsafe or unsupported URI scheme "${scheme}:".`,
      raw,
    };
  }

  // Reject non-Bitcoin chains & tokens
  if (
    NON_BITCOIN_SCHEME_RE.test(trimmed) ||
    /^0x[0-9a-f]{40}$/i.test(trimmed) ||
    /^cashu[ab][a-z0-9_=-]{8,}$/i.test(trimmed) ||
    BLOCKED_ASSET_TOKEN_RE.test(trimmed)
  ) {
    return {
      kind: "invalid",
      reason: "Only Bitcoin, Lightning, and Spark destinations are supported.",
      raw,
    };
  }

  const lower = trimmed.toLowerCase();

  // 1. BIP-21 `bitcoin:` URI
  if (lower.startsWith("bitcoin:")) {
    const body = stripSinglePrefix(trimmed, "bitcoin:");
    const qIdx = body.indexOf("?");
    const address = (qIdx >= 0 ? body.slice(0, qIdx) : body).trim();
    const queryStr = qIdx >= 0 ? body.slice(qIdx + 1) : "";
    const params = queryStr ? parseQueryParams(queryStr) : new Map<string, string>();

    // Validate amount if present
    const rawAmount = params.get("amount");
    let amountSats: number | undefined;
    if (rawAmount !== undefined && rawAmount.trim().length > 0) {
      const parsedSats = btcStringToSats(rawAmount);
      if (parsedSats === null || parsedSats <= 0) {
        return {
          kind: "invalid",
          reason: `Invalid BIP-21 amount "${rawAmount}".`,
          raw,
        };
      }
      amountSats = parsedSats;
    }

    const label = params.get("label")?.trim() || undefined;
    const message = params.get("message")?.trim() || undefined;

    // Optional BIP-21 `lightning=` fallback (validate if present)
    const rawLightning = params.get("lightning")?.trim();
    let lightning: string | undefined;
    if (rawLightning) {
      if (UNSAFE_SCHEME_RE.test(rawLightning)) {
        return {
          kind: "invalid",
          reason: "Unsafe URI scheme in BIP-21 lightning parameter.",
          raw,
        };
      }
      const lnCandidate = stripSinglePrefix(rawLightning, "lightning:").trim();
      const lnBolt11 = parseBolt11Invoice(lnCandidate, raw);
      const lnUrl = parseLnurl(lnCandidate, raw);
      if (lnBolt11 && lnBolt11.kind === "bolt11") {
        lightning = lnBolt11.invoice;
      } else if (lnUrl && lnUrl.kind === "lnurl") {
        lightning = lnUrl.lnurl;
      } else {
        return {
          kind: "invalid",
          reason: "Invalid lightning parameter in BIP-21 URI.",
          raw,
        };
      }
    }

    if (!address) {
      // BIP-21 with empty on-chain address but valid lightning= parameter is allowed as BOLT11/LNURL
      if (lightning) {
        const bolt = parseBolt11Invoice(lightning, raw);
        if (bolt) return bolt;
        const lnurl = parseLnurl(lightning, raw);
        if (lnurl) return lnurl;
      }
      return {
        kind: "invalid",
        reason: "BIP-21 URI is missing a Bitcoin address.",
        raw,
      };
    }

    const network = classifyBitcoinAddressNetwork(address);
    if (!network) {
      return {
        kind: "invalid",
        reason: "BIP-21 URI contains an invalid Bitcoin address.",
        raw,
      };
    }

    return {
      kind: "bitcoin",
      address,
      network,
      ...(amountSats !== undefined ? { amountSats } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(message !== undefined ? { message } : {}),
      ...(lightning !== undefined ? { lightning } : {}),
      requiresAmount: amountSats === undefined,
      raw,
    };
  }

  // 2. `lightning:` scheme (single strip, non-recursive)
  if (lower.startsWith("lightning:")) {
    const body = stripSinglePrefix(trimmed, "lightning:").trim();
    if (!body) {
      return { kind: "invalid", reason: "Empty lightning: URI.", raw };
    }
    if (UNSAFE_SCHEME_RE.test(body) || body.toLowerCase().startsWith("lightning:")) {
      return {
        kind: "invalid",
        reason: "Nested or unsafe scheme inside lightning: URI.",
        raw,
      };
    }
    const bolt11 = parseBolt11Invoice(body, raw);
    if (bolt11) return bolt11;

    const lnurl = parseLnurl(body, raw);
    if (lnurl) return lnurl;

    const lnAddr = parseLightningAddress(body, raw);
    if (lnAddr) return lnAddr;

    return {
      kind: "invalid",
      reason: "Unrecognized lightning: URI payload.",
      raw,
    };
  }

  // 3. `spark:` scheme (single strip, non-recursive)
  if (lower.startsWith("spark:")) {
    const body = stripSinglePrefix(trimmed, "spark:").trim();
    const spark = parseSparkAddress(body, raw);
    if (spark) return spark;
    return {
      kind: "invalid",
      reason: "Invalid Spark address in spark: URI.",
      raw,
    };
  }

  // Reject any other unknown URI scheme (`foo:...`)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    const scheme = trimmed.slice(0, trimmed.indexOf(":")).toLowerCase();
    return {
      kind: "invalid",
      reason: `Unsupported URI scheme "${scheme}:".`,
      raw,
    };
  }

  // 4. Raw BOLT11 invoice
  const rawBolt11 = parseBolt11Invoice(trimmed, raw);
  if (rawBolt11) return rawBolt11;

  // 5. Raw Spark address (`sp1...`, `sprt1...`, `spt1...`)
  const rawSpark = parseSparkAddress(trimmed, raw);
  if (rawSpark) return rawSpark;

  // 6. Raw LNURL (`lnurl1...`)
  const rawLnurl = parseLnurl(trimmed, raw);
  if (rawLnurl) return rawLnurl;

  // 7. Raw Lightning Address (`user@domain.tld`)
  const rawLnAddr = parseLightningAddress(trimmed, raw);
  if (rawLnAddr) return rawLnAddr;

  // 8. Raw Bitcoin L1 address
  const btcNet = classifyBitcoinAddressNetwork(trimmed);
  if (btcNet) {
    return {
      kind: "bitcoin",
      address: trimmed,
      network: btcNet,
      requiresAmount: true,
      raw,
    };
  }

  return {
    kind: "invalid",
    reason: "Unrecognized Bitcoin, Lightning, or Spark payment destination.",
    raw,
  };
}

// ---------------------------------------------------------------------------
// Scanned QR / deep-link payment URI parser (`parseScannedPaymentInput`)
// ---------------------------------------------------------------------------

export type ScannedPaymentKind =
  | "bolt11"
  | "spark"
  | "lnurl"
  | "lightning_address"
  | "bitcoin"
  | "unsupported"
  | "unknown";

export interface ParsedPaymentUri {
  readonly kind: ScannedPaymentKind;
  readonly destination: string;
  readonly amountSats?: number;
  readonly memo?: string;
  readonly label: string;
  readonly requiresAmount: boolean;
  readonly error?: string;
}

interface ScannedClassification {
  readonly kind: ScannedPaymentKind;
  readonly normalized: string;
  readonly requiresAmount: boolean;
  readonly label: string;
  readonly error?: string;
}

function classifyScannedDestination(raw: string): ScannedClassification {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: "unknown", normalized: "", requiresAmount: true, label: "Destination" };
  }

  const lower = trimmed.toLowerCase();
  if (
    /^0x[0-9a-f]{40}$/i.test(trimmed) ||
    NON_BITCOIN_SCHEME_RE.test(trimmed) ||
    UNSAFE_SCHEME_RE.test(trimmed) ||
    /^cashu[ab][a-z0-9_=-]{8,}$/i.test(trimmed) ||
    BLOCKED_ASSET_TOKEN_RE.test(trimmed)
  ) {
    return {
      kind: "unsupported",
      normalized: trimmed,
      requiresAmount: false,
      label: "Unsupported",
      error: "Only Bitcoin, Lightning, and Spark L2 destinations are supported.",
    };
  }

  const withoutLightningScheme = lower.startsWith("lightning:")
    ? trimmed.slice("lightning:".length).trim()
    : trimmed;
  const lowerNoLn = withoutLightningScheme.toLowerCase();

  if (/^ln(?:bc|tb|bcrt|tbs)[0-9a-z]+$/i.test(lowerNoLn)) {
    const hasEmbeddedAmount = /^ln(?:bc|tb|bcrt|tbs)\d+[munp]?1/i.test(lowerNoLn);
    return {
      kind: "bolt11",
      normalized: withoutLightningScheme,
      requiresAmount: !hasEmbeddedAmount,
      label: "Lightning Invoice",
    };
  }

  if (/^lnurl1[0-9a-z]+$/i.test(lowerNoLn)) {
    return {
      kind: "lnurl",
      normalized: withoutLightningScheme,
      requiresAmount: true,
      label: "LNURL-Pay",
    };
  }

  const withoutSparkScheme = lower.startsWith("spark:")
    ? trimmed.slice("spark:".length).trim()
    : trimmed;
  const lowerNoSpark = withoutSparkScheme.toLowerCase();
  if (/^(?:sp1|spark1|sprt1|sparkrt1|spt1|sparkt1)[0-9a-z]{16,}$/i.test(lowerNoSpark)) {
    return {
      kind: "spark",
      normalized: withoutSparkScheme,
      requiresAmount: true,
      label: "Spark L2",
    };
  }

  if (/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(withoutLightningScheme)) {
    return {
      kind: "lightning_address",
      normalized: withoutLightningScheme.toLowerCase(),
      requiresAmount: true,
      label: "Lightning Address",
    };
  }

  if (lower.startsWith("bitcoin:")) {
    const hasQueryAmount = /[?&]amount=\d/i.test(trimmed);
    return {
      kind: "bitcoin",
      normalized: trimmed,
      requiresAmount: !hasQueryAmount,
      label: "Bitcoin L1",
    };
  }

  if (
    /^(?:bc1|tb1|bcrt1)[0-9a-z]{14,90}$/i.test(trimmed) ||
    /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(trimmed)
  ) {
    return {
      kind: "bitcoin",
      normalized: trimmed,
      requiresAmount: true,
      label: "Bitcoin L1",
    };
  }

  return {
    kind: "unknown",
    normalized: trimmed,
    requiresAmount: true,
    label: "Unknown Format",
  };
}

/**
 * Parses a scanned QR payload or pasted payment string into a normalized Bitcoin/Lightning/Spark target.
 *
 * Security invariants:
 * - Non-recursive single prefix stripping (`openagents://pay/`, `openagents:pay:`).
 * - Strict Bitcoin-only guardrail (rejects EVM / Solana / Tron / stablecoin / Cashu / unsafe schemes).
 * - Extracts BIP-21 `amount` (exact BigInt BTC -> sats), `label`/`message`, and embedded `lightning=` invoice.
 */
export function parseScannedPaymentInput(rawInput: string): ParsedPaymentUri {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      kind: "unknown",
      destination: "",
      label: "Destination",
      requiresAmount: true,
    };
  }

  // Strip a single optional deep-link wrapper (non-recursive by design).
  const unwrapped = stripSinglePrefix(
    stripSinglePrefix(trimmed, "openagents://pay/"),
    "openagents:pay:",
  ).trim();

  // Check BIP-21 / BIP-321 unified URI (`bitcoin:<addr>?amount=...&lightning=...`)
  if (unwrapped.toLowerCase().startsWith("bitcoin:")) {
    const body = stripSinglePrefix(unwrapped, "bitcoin:");
    const qIdx = body.indexOf("?");
    const addrPart = (qIdx >= 0 ? body.slice(0, qIdx) : body).trim();
    const params = qIdx >= 0 ? parseQueryParams(body.slice(qIdx + 1)) : new Map<string, string>();

    const lightningParam = params.get("lightning")?.trim();
    const amountParam = params.get("amount");
    const rawSats = amountParam ? btcStringToSats(amountParam) : null;
    const parsedSats = rawSats !== null && rawSats > 0 ? rawSats : undefined;
    const memo = params.get("message") ?? params.get("label") ?? undefined;

    // Prefer embedded Lightning invoice if present (BIP-21 unified QR best practice)
    if (lightningParam) {
      const lnClassified = classifyScannedDestination(lightningParam);
      if (lnClassified.kind === "bolt11" || lnClassified.kind === "lnurl") {
        return {
          kind: lnClassified.kind,
          destination: lnClassified.normalized,
          ...(parsedSats ? { amountSats: parsedSats } : {}),
          ...(memo ? { memo } : {}),
          label: "Unified Lightning",
          requiresAmount: lnClassified.requiresAmount && !parsedSats,
        };
      }
    }

    const baseClassified = classifyScannedDestination(addrPart || unwrapped);
    if (baseClassified.kind === "unsupported") {
      return {
        kind: "unsupported",
        destination: unwrapped,
        label: baseClassified.label,
        requiresAmount: false,
        ...(baseClassified.error !== undefined ? { error: baseClassified.error } : {}),
      };
    }

    return {
      kind: "bitcoin",
      destination: addrPart || unwrapped,
      ...(parsedSats ? { amountSats: parsedSats } : {}),
      ...(memo ? { memo } : {}),
      label: "Bitcoin L1",
      requiresAmount: !parsedSats,
    };
  }

  // Standard BOLT11 / LNURL / Spark / Lightning Address / L1 address classification.
  const classified = classifyScannedDestination(unwrapped);
  return {
    kind: classified.kind,
    destination: classified.normalized,
    label: classified.label,
    requiresAmount: classified.requiresAmount,
    ...(classified.error ? { error: classified.error } : {}),
  };
}
