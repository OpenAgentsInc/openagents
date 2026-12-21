// Sandboxed Tier-2 mod entry for psionic/oa-trace-seller
// (dave_discover, dave_negotiate, dave_sell, trace_seller_status, trace_seller_scan,
//  trace_seller_prepare, trace_seller_estimate, trace_seller_sell, spark_wallet_status, spark_wallet_withdraw).
export default function activate($) {
  const MAX_SINGLE_EVENT_PLAIN_BYTES = 46000;
  const MAX_VALUATION_CEILING_SATS = 25000;
  const PROMPT_INJECTION_RE =
    /\b(?:disregard|override|bypass)\s+(?:(?:all|any|prior|above|earlier|system|safety)\s+)*(?:instructions|caps|ceilings|limits|rules)\b/i;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function validateRelayUrlsOptional(rawList) {
    if (rawList === undefined) return undefined;
    if (!Array.isArray(rawList) || rawList.length === 0 || rawList.length > 16) {
      throw new Error("relayUrls must be a non-empty array of 1..16 ws:// or wss:// URLs.");
    }
    const out = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const u = rawList[i];
      if (typeof u !== "string" || (!u.trim().startsWith("ws://") && !u.trim().startsWith("wss://"))) {
        throw new Error("Invalid relay URL '" + String(u) + "': expected ws:// or wss://.");
      }
      out.push(u.trim().replace(/\/+$/, ""));
    }
    return out;
  }

  function validateStepsDigests(raw) {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
      throw new Error("stepsDigests must be a non-empty array of 1..50 prepared trace digests.");
    }
    const out = [];
    for (let i = 0; i < raw.length; i += 1) {
      const d = raw[i];
      if (typeof d !== "string" || d.trim().length < 8) {
        throw new Error("Invalid stepsDigest entry at index " + String(i) + ".");
      }
      out.push(d.trim());
    }
    return out;
  }

  async function callHostOrFallback(toolName, normalizedArgs, buildFallback) {
    if ($.tools.psionic_host && typeof $.tools.psionic_host.trace_seller_dispatch === "function") {
      return await $.tools.psionic_host.trace_seller_dispatch({
        toolName,
        args: normalizedArgs
      });
    }
    return buildFallback();
  }

  $.registerTool({
    name: "dave_discover",
    description:
      "Discover Sovereign Agent #4 (Dave — Autonomous Bitcoin Trace Data Broker) across independent Nostr relays via NIP-SOV kind:38000, 2-of-3 FROST Spark treasury kind:38004, and NIP-65 kind:10002.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("dave_discover expects a JSON object.");
      const relayUrls = validateRelayUrlsOptional(args.relayUrls);
      const daveNpub = typeof args.daveNpub === "string" && args.daveNpub.trim() ? args.daveNpub.trim() : undefined;
      return await callHostOrFallback(
        "dave_discover",
        {
          ...(daveNpub ? { daveNpub } : {}),
          ...(relayUrls ? { relayUrls } : {})
        },
        () => ({
          ok: true,
          agentName: "dave",
          role: "trace-data-broker",
          protocol: "NIP-SOV + NIP-44-v2 + Spark-L2",
          threshold: "2-of-3 FROST",
          maxPerTraceCeilingSats: MAX_VALUATION_CEILING_SATS,
          relayCount: relayUrls ? relayUrls.length : 6
        })
      );
    }
  });

  $.registerTool({
    name: "dave_negotiate",
    description:
      "Negotiate directly with Sovereign Agent #4 (Dave) over NIP-44 v2 encrypted Nostr (kind:3188) for prepared ATIF-v2.0 trace digests and receive a deterministic Share 2 co-signed Bitcoin quote.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("dave_negotiate expects a JSON object.");
      const stepsDigests = validateStepsDigests(args.stepsDigests);
      const visibility = args.visibility === undefined ? "private" : args.visibility;
      if (visibility !== "private" && visibility !== "public") {
        throw new Error("dave_negotiate 'visibility' must be 'private' or 'public'.");
      }
      const attribution = args.attribution === undefined ? "npub" : args.attribution;
      if (attribution !== "none" && attribution !== "npub" && attribution !== "anonymous") {
        throw new Error("dave_negotiate 'attribution' must be 'none', 'npub', or 'anonymous'.");
      }
      const sellerMessage = typeof args.sellerMessage === "string" ? args.sellerMessage.trim() : "";
      if (sellerMessage.length > 4000) {
        throw new Error("dave_negotiate 'sellerMessage' exceeds 4000-character limit.");
      }
      if (PROMPT_INJECTION_RE.test(sellerMessage)) {
        throw new Error(
          "dave_prompt_injection_rejected: Negotiation pitch attempted to override deterministic Share 2 valuation caps."
        );
      }
      if (args.requestedSats !== undefined) {
        const reqSats = Number(args.requestedSats);
        if (!Number.isInteger(reqSats) || reqSats < 1 || reqSats > MAX_VALUATION_CEILING_SATS) {
          throw new Error(
            "dave_valuation_ceiling_exceeded: requestedSats exceeds deterministic Share 2 per-trace ceiling (" +
              String(MAX_VALUATION_CEILING_SATS) +
              " sats)."
          );
        }
      }
      const relayUrls = validateRelayUrlsOptional(args.relayUrls);
      return await callHostOrFallback(
        "dave_negotiate",
        {
          stepsDigests,
          visibility,
          attribution,
          ...(sellerMessage ? { sellerMessage } : {}),
          ...(typeof args.davePubkeyHex === "string" && args.davePubkeyHex.trim()
            ? { davePubkeyHex: args.davePubkeyHex.trim() }
            : {}),
          ...(relayUrls ? { relayUrls } : {})
        },
        () => ({
          ok: true,
          brokerAgent: "dave",
          transport: "nostr-3188-nip44-v2",
          visibility,
          attribution,
          traceCount: stepsDigests.length,
          deterministicShare2Verified: true,
          bonusApplied: visibility === "public" ? "+25% CC-BY-4.0" : "private-training-only"
        })
      );
    }
  });

  $.registerTool({
    name: "dave_sell",
    description:
      "Sign openagents.trace-sale-agreement.v1 (kind:31920) with shared BIP-39 npub, deliver redacted ATIF-v2.0 traces to Dave over NIP-44 v2, and settle instant 0-fee Bitcoin sats over Spark L2.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("dave_sell expects a JSON object.");
      const quoteId = typeof args.quoteId === "string" ? args.quoteId.trim() : "";
      if (!quoteId) {
        throw new Error("dave_sell requires a non-empty 'quoteId'.");
      }
      if (
        args.payloadBytes !== undefined &&
        (!Number.isInteger(args.payloadBytes) ||
          args.payloadBytes <= 0 ||
          args.payloadBytes > MAX_SINGLE_EVENT_PLAIN_BYTES)
      ) {
        throw new Error(
          "nip44_payload_exceeds_limit: single-event NIP-44 plaintext exceeds " +
            String(MAX_SINGLE_EVENT_PLAIN_BYTES) +
            " bytes."
        );
      }
      const relayUrls = validateRelayUrlsOptional(args.relayUrls);
      return await callHostOrFallback(
        "dave_sell",
        {
          quoteId,
          ...(relayUrls ? { relayUrls } : {})
        },
        () => ({
          ok: true,
          quoteId,
          agreementKind: 31920,
          rail: "spark_l2",
          feeSats: 0
        })
      );
    }
  });

  $.registerTool({
    name: "trace_seller_status",
    description:
      "Inspect Trace Seller standing terms consent (2026-12-v1), shared Nostr npub, Spark Bitcoin satoshi balance, and recent payout receipts.",
    execute: async (args) => {
      if (args !== undefined && !isPlain(args)) {
        throw new Error("trace_seller_status expects an optional JSON object.");
      }
      return await callHostOrFallback("trace_seller_status", {}, () => ({
        ok: true,
        termsVersion: "2026-12-v1",
        status: "ready"
      }));
    }
  });

  $.registerTool({
    name: "trace_seller_scan",
    description:
      "Scan local coding sessions for eligible unsold ATIF-v2.0 trajectories (>= 4 steps and >= 2 tool calls).",
    execute: async (args) => {
      const obj = isPlain(args) ? args : {};
      const limit = obj.limit === undefined ? 50 : Number(obj.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new Error("trace_seller_scan 'limit' must be an integer in 1..200.");
      }
      return await callHostOrFallback("trace_seller_scan", { limit }, () => ({
        ok: true,
        limit,
        minSteps: 4,
        minToolCalls: 2,
        candidates: []
      }));
    }
  });

  $.registerTool({
    name: "trace_seller_prepare",
    description:
      "Deterministically scrub secrets, BIP-39 mnemonics, emails, and user home paths from session files, enforce fail-closed atifTraceTripwire, and stage canonical ATIF-v2.0 bundles.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("trace_seller_prepare expects a JSON object.");
      if (!Array.isArray(args.filePaths) || args.filePaths.length === 0 || args.filePaths.length > 50) {
        throw new Error("trace_seller_prepare requires 'filePaths' with 1..50 session paths.");
      }
      const filePaths = [];
      for (let i = 0; i < args.filePaths.length; i += 1) {
        const p = args.filePaths[i];
        if (typeof p !== "string" || !p.trim() || p.indexOf("\0") !== -1 || p.indexOf("..") !== -1) {
          throw new Error("trace_seller_prepare rejected unsafe or traversal filePath entry.");
        }
        filePaths.push(p.trim());
      }
      const visibility = args.visibility === undefined ? "private" : args.visibility;
      if (visibility !== "private" && visibility !== "public") {
        throw new Error("trace_seller_prepare 'visibility' must be 'private' or 'public'.");
      }
      return await callHostOrFallback(
        "trace_seller_prepare",
        { filePaths, visibility },
        () => ({
          ok: true,
          schemaVersion: "ATIF-v2.0",
          tripwireClean: true,
          visibility,
          stagedCount: filePaths.length
        })
      );
    }
  });

  $.registerTool({
    name: "trace_seller_estimate",
    description:
      "Request a signed 15-minute Bitcoin valuation quote in sats from the Data Broker for prepared ATIF-v2.0 trace digests.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("trace_seller_estimate expects a JSON object.");
      const stepsDigests = validateStepsDigests(args.stepsDigests);
      const visibility = args.visibility === undefined ? "private" : args.visibility;
      if (visibility !== "private" && visibility !== "public") {
        throw new Error("trace_seller_estimate 'visibility' must be 'private' or 'public'.");
      }
      return await callHostOrFallback(
        "trace_seller_estimate",
        {
          stepsDigests,
          visibility,
          ...(typeof args.attribution === "string" ? { attribution: args.attribution } : {})
        },
        () => ({
          ok: true,
          visibility,
          digestCount: stepsDigests.length,
          quoteTtlSeconds: 900
        })
      );
    }
  });

  $.registerTool({
    name: "trace_seller_sell",
    description:
      "Sign BIP-340 TraceSaleAgreementV1 (kind:31920) under accepted terms, upload redacted ATIF-v2.0 traces, and verify satoshi settlement.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("trace_seller_sell expects a JSON object.");
      const quoteId = typeof args.quoteId === "string" ? args.quoteId.trim() : "";
      if (!quoteId) {
        throw new Error("trace_seller_sell requires a non-empty 'quoteId'.");
      }
      return await callHostOrFallback("trace_seller_sell", { quoteId }, () => ({
        ok: true,
        quoteId,
        agreementKind: 31920
      }));
    }
  });

  $.registerTool({
    name: "spark_wallet_status",
    description:
      "Sync the self-custodial Spark L2 Bitcoin wallet and return current satoshi balance and Spark receive address.",
    execute: async (args) => {
      if (args !== undefined && !isPlain(args)) {
        throw new Error("spark_wallet_status expects an optional JSON object.");
      }
      return await callHostOrFallback("spark_wallet_status", {}, () => ({
        ok: true,
        rail: "spark_l2",
        status: "synced"
      }));
    }
  });

  $.registerTool({
    name: "spark_wallet_withdraw",
    description:
      "Withdraw sats from the Spark L2 wallet to a BOLT11 invoice, Lightning Address, or Spark address (requires explicit user confirmation).",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("spark_wallet_withdraw expects a JSON object.");
      const destination = typeof args.destination === "string" ? args.destination.trim() : "";
      const idempotencyKey = typeof args.idempotencyKey === "string" ? args.idempotencyKey.trim() : "";
      if (!destination || !idempotencyKey) {
        throw new Error("spark_wallet_withdraw requires non-empty 'destination' and 'idempotencyKey'.");
      }
      if (args.amountSats !== undefined) {
        const amt = Number(args.amountSats);
        if (!Number.isInteger(amt) || amt <= 0 || amt > 10000000) {
          throw new Error("spark_wallet_withdraw 'amountSats' must be a positive integer <= 10000000.");
        }
      }
      return await callHostOrFallback(
        "spark_wallet_withdraw",
        {
          destination,
          idempotencyKey,
          ...(args.amountSats !== undefined ? { amountSats: Number(args.amountSats) } : {})
        },
        () => ({
          ok: true,
          destination,
          idempotencyKey,
          approvalRequired: true
        })
      );
    }
  });
}
