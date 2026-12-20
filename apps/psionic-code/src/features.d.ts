/**
 * Ambient compile-time feature flags for Psionic Code builds.
 *
 * All feature flags default to `false` (fail-closed `local-psionic` v0.2 profile)
 * when undefined. Bun `--define` injects boolean literals at compile time for
 * 0-byte dead-code elimination of cloud, remote, OTLP, updater, and dev-only
 * Terminal-Bench modules.
 */
declare global {
  const __PSIONIC_BUILD_PROFILE__: "local-psionic" | "dev" | "cloud" | undefined
  const __PSIONIC_FEATURE_CLOUD__: boolean | undefined
  const __PSIONIC_FEATURE_REMOTE__: boolean | undefined
  const __PSIONIC_FEATURE_OTEL__: boolean | undefined
  const __PSIONIC_FEATURE_UPDATER__: boolean | undefined
  const __PSIONIC_FEATURE_DEV_TBENCH__: boolean | undefined
  const __PSIONIC_FEATURE_WORKSPACE_TRUST__: boolean | undefined
  /** Strictly v0.3+ ONLY: pluggable subagent harnesses, Delegation Policy Statement, Psionic Cloud Neon & Antigravity ACP. Always false in v0.2. */
  const __PSIONIC_FEATURE_DELEGATES__: boolean | undefined
  /** Strictly v0.5+ ONLY: opt-in Trace Seller plugin, Data Broker client & embedded Spark Bitcoin wallet. Always false in v0.2, v0.3, and v0.4. */
  const __PSIONIC_FEATURE_TRACE_SELLER__: boolean | undefined
  /** Strictly v0.5+ ONLY: Breez Spark Bitcoin/Lightning wallet, /wallet modal, wallet_* tools, and under-rail sats badge. Always false in < 0.5.0. */
  const __PSIONIC_FEATURE_WALLET__: boolean | undefined
}

export {}
