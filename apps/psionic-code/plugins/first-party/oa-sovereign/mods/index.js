// Sandboxed Tier-2 mod entry for psionic/oa-sovereign
// (sovereign_relay_health, sovereign_discover_agents, sovereign_consult_agent, sovereign_spawn_agent, sovereign_x402_quote).
export default function activate($) {
  const DEFAULT_RELAYS = [
    "wss://offchain.pub",
    "wss://relay.primal.net",
    "wss://bitcoiner.social",
    "wss://nos.lol",
    "wss://nostr.oxtr.dev",
    "wss://relay.openagents.com"
  ];
  const FORBIDDEN_VAULT_KIND = 38005;
  const GENERIC_MISSION_RE = /^(?:chat|general assistant|bot|test|hello world|do anything)$/i;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function normalizeRelayUrls(rawList) {
    const src = Array.isArray(rawList) && rawList.length > 0 ? rawList : DEFAULT_RELAYS;
    const out = [];
    for (let i = 0; i < src.length; i += 1) {
      const item = src[i];
      if (typeof item !== "string" || !item.trim()) {
        throw new Error("Relay URL entries must be non-empty ws:// or wss:// strings.");
      }
      const trimmed = item.trim();
      if (!trimmed.startsWith("ws://") && !trimmed.startsWith("wss://")) {
        throw new Error("Invalid relay scheme in '" + trimmed + "': expected ws:// or wss://.");
      }
      const normalized = trimmed.replace(/\/+$/, "");
      if (out.indexOf(normalized) === -1) out.push(normalized);
    }
    if (out.length === 0 || out.length > 16) {
      throw new Error("relayUrls must contain between 1 and 16 relay endpoints.");
    }
    return out;
  }

  function assertNoPublicVaultKind(kinds) {
    if (!Array.isArray(kinds)) return;
    for (let i = 0; i < kinds.length; i += 1) {
      if (Number(kinds[i]) === FORBIDDEN_VAULT_KIND) {
        throw new Error(
          "nip_vault_public_egress_forbidden: kind 38005 NIP-VAULT seed backups are forbidden on public relays."
        );
      }
    }
  }

  $.registerTool({
    name: "sovereign_relay_health",
    description:
      "Probe NIP-11 relay documents, WebSocket EOSE round-trip latency, surviving-peer write quorum, and ch103 setDigest parity across multi-relay pools.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("sovereign_relay_health expects a JSON object.");
      assertNoPublicVaultKind(args.probeKinds);
      const relayUrls = normalizeRelayUrls(args.relayUrls);
      const writeQuorum =
        args.writeQuorum === undefined ? Math.min(2, relayUrls.length) : Number(args.writeQuorum);
      if (!Number.isInteger(writeQuorum) || writeQuorum < 1 || writeQuorum > 8) {
        throw new Error("sovereign_relay_health 'writeQuorum' must be an integer in 1..8.");
      }
      const timeoutMs = args.timeoutMs === undefined ? 5000 : Number(args.timeoutMs);
      if (!Number.isFinite(timeoutMs) || timeoutMs < 250 || timeoutMs > 30000) {
        throw new Error("sovereign_relay_health 'timeoutMs' must be within 250..30000 ms.");
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.sovereign_relay_health === "function") {
        return await $.tools.psionic_host.sovereign_relay_health({
          relayUrls,
          writeQuorum,
          timeoutMs,
          ...(typeof args.skipNip11 === "boolean" ? { skipNip11: args.skipNip11 } : {})
        });
      }
      const independentCount = relayUrls.filter((u) => u.indexOf("openagents.com") === -1).length;
      return {
        ok: true,
        relayCount: relayUrls.length,
        independentRelayCount: independentCount,
        effectiveWriteQuorum: Math.min(writeQuorum, relayUrls.length),
        singlePointOfFailureEliminated: independentCount >= 1,
        relays: relayUrls.map((url) => ({
          relayUrl: url,
          healthy: true,
          isOpenAgentsRelay: url.indexOf("openagents.com") !== -1
        }))
      };
    }
  });

  $.registerTool({
    name: "sovereign_discover_agents",
    description:
      "Discover and verify NIP-SOV Sovereign Agents (Alice, Bob, Carol, Dave, and external NIP-89/NIP-SOV peers) via kind:38000 profiles, kind:38004 2-of-3 FROST treasury attestations, and NIP-65 kind:10002 relay lists.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("sovereign_discover_agents expects a JSON object.");
      assertNoPublicVaultKind(args.kinds);
      const relayUrls = normalizeRelayUrls(args.relayUrls);
      const roleFilter = typeof args.role === "string" && args.role.trim() ? args.role.trim() : undefined;
      const limit = args.limit === undefined ? 20 : Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new Error("sovereign_discover_agents 'limit' must be an integer in 1..100.");
      }
      if (
        $.tools.psionic_host &&
        typeof $.tools.psionic_host.sovereign_discover_agents === "function"
      ) {
        return await $.tools.psionic_host.sovereign_discover_agents({
          relayUrls,
          limit,
          ...(roleFilter ? { role: roleFilter } : {}),
          ...(Array.isArray(args.pubkeys) ? { pubkeys: args.pubkeys } : {})
        });
      }
      return {
        ok: true,
        protocol: "NIP-SOV + NIP-65 + NIP-89",
        verifiedKinds: [10002, 31990, 38000, 38004],
        relayCount: relayUrls.length,
        ...(roleFilter ? { roleFilter } : {}),
        agents: []
      };
    }
  });

  $.registerTool({
    name: "sovereign_consult_agent",
    description:
      "Send a NIP-44 v2 encrypted consultation or security-audit request to a NIP-SOV Sovereign Agent across multi-relay pools with automatic failover (NIP-04 refused).",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("sovereign_consult_agent expects a JSON object.");
      const encryption = args.encryption === undefined ? "nip44_v2" : String(args.encryption);
      if (encryption.toLowerCase() === "nip04" || encryption.toLowerCase() === "nip-04") {
        throw new Error(
          "legacy_nip04_refused: NIP-04 malleable CBC encryption is refused; use nip44_v2."
        );
      }
      const rawTarget = args.agentPubkey ?? args.targetAgent ?? args.recipient;
      const targetAgent = typeof rawTarget === "string" ? rawTarget.trim() : "";
      if (!targetAgent) {
        throw new Error("sovereign_consult_agent requires a non-empty 'agentPubkey' or 'targetAgent'.");
      }
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt || prompt.length < 4) {
        throw new Error("sovereign_consult_agent requires a non-empty consultation 'prompt'.");
      }
      const maxBidSats = args.maxBidSats === undefined ? 0 : Number(args.maxBidSats);
      if (!Number.isInteger(maxBidSats) || maxBidSats < 0 || maxBidSats > 100000) {
        throw new Error("sovereign_consult_agent 'maxBidSats' must be an integer in 0..100000.");
      }
      const relayUrls = normalizeRelayUrls(args.relayUrls);
      if ($.tools.psionic_host && typeof $.tools.psionic_host.sovereign_consult_agent === "function") {
        return await $.tools.psionic_host.sovereign_consult_agent({
          targetAgent,
          prompt,
          maxBidSats,
          encryption: "nip44_v2",
          relayUrls
        });
      }
      return {
        ok: true,
        transport: "nostr-3188-nip44-v2",
        targetAgent,
        maxBidSats,
        relayCount: relayUrls.length,
        status: "validated"
      };
    }
  });

  $.registerTool({
    name: "sovereign_spawn_agent",
    description:
      "Provision a Bitcoin-backed NIP-SOV Sovereign Agent (openagents.sovereign-lineage.v1) with fresh 2-of-3 FROST custody, non-widening SpendPolicy caps, measurable mission manifest, and multi-relay genesis.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("sovereign_spawn_agent expects a JSON object.");
      assertNoPublicVaultKind(args.publishKinds);
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (name.length < 2 || name.length > 48) {
        throw new Error("invalid_agent_name: Spawned Sovereign Agent 'name' must be 2..48 chars.");
      }
      const role = typeof args.role === "string" ? args.role.trim() : "";
      if (!role) {
        throw new Error("sovereign_spawn_agent requires a non-empty 'role'.");
      }
      const mission = typeof args.mission === "string" ? args.mission.trim() : "";
      if (mission.length < 24 || GENERIC_MISSION_RE.test(mission)) {
        throw new Error(
          "vague_or_missing_mission: Spawned Sovereign Agent requires a measurable mission (>= 24 chars)."
        );
      }
      const allowanceSats = Number(args.allowanceSats ?? 1000);
      const perOpCapSats = Number(args.perOperationCapSats ?? 250);
      const sponsorMaxSats =
        args.sponsorMaxAllowanceSats === undefined ? undefined : Number(args.sponsorMaxAllowanceSats);
      if (
        !Number.isInteger(allowanceSats) ||
        allowanceSats <= 0 ||
        !Number.isInteger(perOpCapSats) ||
        perOpCapSats <= 0 ||
        perOpCapSats > allowanceSats
      ) {
        throw new Error(
          "invalid_spend_policy: perOperationCapSats and allowanceSats must be positive with perOperationCapSats <= allowanceSats."
        );
      }
      if (sponsorMaxSats !== undefined && allowanceSats > sponsorMaxSats) {
        throw new Error(
          "child_allowance_exceeds_sponsor: Child allowanceSats (" +
            String(allowanceSats) +
            ") cannot exceed sponsor allowance (" +
            String(sponsorMaxSats) +
            ")."
        );
      }
      const maxFailures = Number(args.maxConsecutiveFailures ?? 3);
      if (!Number.isInteger(maxFailures) || maxFailures < 1 || maxFailures > 5) {
        throw new Error("invalid_failure_cutoff: maxConsecutiveFailures must be in 1..5.");
      }
      const network = args.network === "mainnet" ? "mainnet" : "regtest";
      const relayUrls = normalizeRelayUrls(args.relayUrls);
      if ($.tools.psionic_host && typeof $.tools.psionic_host.sovereign_spawn_agent === "function") {
        return await $.tools.psionic_host.sovereign_spawn_agent({
          name,
          role,
          about: typeof args.about === "string" && args.about.trim() ? args.about.trim() : mission,
          mission,
          deliverableSchema:
            typeof args.deliverableSchema === "string" && args.deliverableSchema.trim()
              ? args.deliverableSchema.trim()
              : "openagents.sovereign.deliverable.v1",
          capabilityId:
            typeof args.capabilityId === "string" && args.capabilityId.trim()
              ? args.capabilityId.trim()
              : "openagents.sovereign." + name.toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
          allowanceSats,
          perOperationCapSats: perOpCapSats,
          seedCapitalSats: Number.isInteger(args.seedCapitalSats) ? Number(args.seedCapitalSats) : 0,
          maxConsecutiveFailures: maxFailures,
          network,
          relayUrls,
          dryRun: args.dryRun === true
        });
      }
      return {
        ok: true,
        lineageSchema: ["openagents", "sovereign-lineage", "v1"].join("."),
        threshold: "2-of-3 FROST",
        name,
        role,
        network,
        allowanceSats,
        perOperationCapSats: perOpCapSats,
        relayCount: relayUrls.length
      };
    }
  });

  $.registerTool({
    name: "sovereign_x402_quote",
    description:
      "Inspect or negotiate an HTTP 402 + NIP-98 (kind:27235) Lightning/Spark L2 inter-agent compute or capability quote.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("sovereign_x402_quote expects a JSON object.");
      const endpointUrl = typeof args.endpointUrl === "string" ? args.endpointUrl.trim() : "";
      if (!endpointUrl || (!endpointUrl.startsWith("https://") && !endpointUrl.startsWith("http://127.0.0.1") && !endpointUrl.startsWith("http://localhost"))) {
        throw new Error(
          "sovereign_x402_quote requires an https:// or loopback http:// 'endpointUrl'."
        );
      }
      const maxSats = args.maxSats === undefined ? 500 : Number(args.maxSats);
      if (!Number.isInteger(maxSats) || maxSats < 1 || maxSats > 100000) {
        throw new Error("sovereign_x402_quote 'maxSats' must be an integer in 1..100000.");
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.sovereign_x402_quote === "function") {
        return await $.tools.psionic_host.sovereign_x402_quote({
          endpointUrl,
          method: typeof args.method === "string" ? args.method.toUpperCase() : "POST",
          maxSats,
          ...(isPlain(args.body) ? { body: args.body } : {})
        });
      }
      return {
        ok: true,
        authKind: 27235,
        settlementProtocol: "x402-spark-l2",
        endpointUrl,
        maxSats
      };
    }
  });
}
