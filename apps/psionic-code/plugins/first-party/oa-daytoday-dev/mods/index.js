// Sandboxed Tier-2 mod entry for psionic/oa-daytoday-dev (daytoday_status, daytoday_set_profile).
export default function activate($) {
  const VALID_PROFILES = {
    frugal: {
      name: "frugal",
      escalateS2Threshold: 0.78,
      description: "$0 local-first; escalates only when P(S2) >= 0.78 or stagnation fires."
    },
    balanced: {
      name: "balanced",
      escalateS2Threshold: 0.42,
      description: "Default hybrid sweet spot: S1 local fast + S1 pre-survey -> Neon/Carbon."
    },
    "max-speed": {
      name: "max-speed",
      escalateS2Threshold: 0.089436,
      description: "Aggressive Round-0/1 Neon/Carbon escalation; auto-swaps to frugal at 85% budget."
    }
  };

  let state = {
    enabled: true,
    profile: "balanced",
    budgetUsdMicros: 25000000,
    spentUsdMicros: 0,
    pricingPolicy: "published_vendor_ga_list_only",
    cartridgeId: "oa.zealot.route-agy.v2",
    cartridgeSha256: "c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e"
  };

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function computeBand(spentMicros, capMicros) {
    if (capMicros <= 0 || spentMicros >= capMicros) return "HARD_100_STOP";
    const bps = Math.floor((spentMicros * 10000) / capMicros);
    if (bps >= 8500) return "SOFT_85_CONSERVE";
    if (bps >= 7000) return "SOFT_70_WARN";
    return "OK";
  }

  function buildStatus() {
    const band = computeBand(state.spentUsdMicros, state.budgetUsdMicros);
    const autoConserved =
      state.profile === "max-speed" && (band === "SOFT_85_CONSERVE" || band === "HARD_100_STOP");
    const effectiveProfile = autoConserved ? "frugal" : state.profile;
    const spec = VALID_PROFILES[effectiveProfile] || VALID_PROFILES.balanced;
    return {
      ok: true,
      enabled: state.enabled,
      configuredProfile: state.profile,
      effectiveProfile,
      autoConservedFromMaxSpeed: autoConserved,
      escalateS2Threshold: spec.escalateS2Threshold,
      budgetUsd: Number((state.budgetUsdMicros / 1000000).toFixed(2)),
      budgetUsdMicros: state.budgetUsdMicros,
      spentUsd: Number((state.spentUsdMicros / 1000000).toFixed(6)),
      spentUsdMicros: state.spentUsdMicros,
      remainingUsdMicros: Math.max(0, state.budgetUsdMicros - state.spentUsdMicros),
      band,
      pricingPolicy: state.pricingPolicy,
      cartridgeId: state.cartridgeId,
      cartridgeSha256: state.cartridgeSha256
    };
  }

  $.registerTool({
    name: "daytoday_status",
    description:
      "Return the active Day-to-Day Zeratul ReAnchor profile, RunBudgetLedger band, and published GA spend.",
    execute: async (args) => {
      const obj = isPlain(args) ? args : {};
      if (typeof obj.spentUsdMicros === "number" && Number.isInteger(obj.spentUsdMicros) && obj.spentUsdMicros >= 0) {
        state.spentUsdMicros = Math.min(state.budgetUsdMicros, obj.spentUsdMicros);
      }
      if ($.tools.psionic_host && typeof $.tools.psionic_host.daytoday_status === "function") {
        return await $.tools.psionic_host.daytoday_status(obj);
      }
      return buildStatus();
    }
  });

  $.registerTool({
    name: "daytoday_set_profile",
    description:
      "Switch the active Day-to-Day Zeratul ReAnchor profile (frugal, balanced, max-speed) and optional USD budget cap.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("daytoday_set_profile expects a JSON object argument.");
      }
      const rawProfile = typeof args.profile === "string" ? args.profile.trim().toLowerCase() : "";
      if (!rawProfile || !Object.prototype.hasOwnProperty.call(VALID_PROFILES, rawProfile)) {
        throw new Error("Invalid profile '" + rawProfile + "': expected frugal, balanced, or max-speed.");
      }
      let nextBudgetMicros = state.budgetUsdMicros;
      if (args.budgetUsd !== undefined) {
        if (typeof args.budgetUsd !== "number" || !Number.isFinite(args.budgetUsd) || args.budgetUsd < 0) {
          throw new Error("budgetUsd must be a non-negative finite number.");
        }
        if (args.budgetUsd > 500) {
          throw new Error("budgetUsd exceeds advisory ceiling ($500.00); pass explicit user --budget to raise.");
        }
        nextBudgetMicros = Math.round(args.budgetUsd * 1000000);
      }
      state.profile = rawProfile;
      state.budgetUsdMicros = nextBudgetMicros;
      if ($.tools.psionic_host && typeof $.tools.psionic_host.daytoday_set_profile === "function") {
        return await $.tools.psionic_host.daytoday_set_profile({
          profile: rawProfile,
          budgetUsd: Number((nextBudgetMicros / 1000000).toFixed(2))
        });
      }
      return buildStatus();
    }
  });
}
