/**
 * Canonical registered wire and local sidecar schema identifiers for Psionic Code v0.2.
 *
 * Registered in `protocols/proto/registry.json` (`protocols/proto/coder/psionic-code-v1.json`)
 * and validated by `runtime/agent/psionic-code-wire.coax`.
 */

export const PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA = "openagents.psionic.subagent-sidechain.v1" as const
export type PsionicSubagentSidechainSchema = typeof PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA

export const PSIONIC_PLAN_STATE_SCHEMA = "openagents.psionic.plan-state.v1" as const
export type PsionicPlanStateSchema = typeof PSIONIC_PLAN_STATE_SCHEMA

export const PSIONIC_TURN_SNAPSHOTS_SCHEMA = "openagents.psionic.turn-snapshots.v1" as const
export type PsionicTurnSnapshotsSchema = typeof PSIONIC_TURN_SNAPSHOTS_SCHEMA

export const PSIONIC_DAEMON_SCHEMA_VERSION = "psionic.daemon.v1" as const
export type PsionicDaemonSchemaVersion = typeof PSIONIC_DAEMON_SCHEMA_VERSION

export const PSIONIC_HEADLESS_SCHEMA_VERSION = "psionic.headless.v1" as const
export type PsionicHeadlessSchemaVersion = typeof PSIONIC_HEADLESS_SCHEMA_VERSION

export const DECLAUDE_AUDIT_SCHEMA_ID = "openagents.declaude.audit.v1" as const
export const DECLAUDE_MIGRATE_SCHEMA_ID = "openagents.declaude.migrate.v1" as const
export const DECLAUDE_CONFIG_SCHEMA_ID = "openagents.declaude.config.v1" as const
