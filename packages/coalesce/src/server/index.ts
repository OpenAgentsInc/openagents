/**
 * `@openagentsinc/coalesce/server` — Layer-2 Server Composition Atop `@openagentsinc/server-core/server`.
 *
 * Re-exports 100% of `@openagentsinc/server-core/server` (`EffuseApp`, `EffuseRouter`, `EffuseResponse`,
 * `EffusePage`, `Db`, `Model`, `Inflector`, `Migrations`, `Pagination`, `Factory`, `Auth`, `Guard`,
 * `Policy`, `RateLimit`, `Queue`, `Schedule`, `Workflow`, `Broadcast`, `Mail`, `Notifications`,
 * `Storage`, `Cache`, `Events`, `Localization`, `Telemetry`) plus backwards-compatible `Coalesce*`
 * aliases and Coalesce's 3 Layer-2 modules (`CoalesceApp`, `CoalescePage`, `verifyCoaxPersistedCompat`).
 */
import {
  type EffuseAppChannelSurface,
  type EffuseAppDbOptions,
  type EffuseAppLoggerOptions,
  type EffuseAppThemesOptions,
  type EffuseBootIssue,
  type EffuseColorTheme,
  type EffusePageProtocolSettings,
  type EffuseRequest,
  EffuseResponse,
  EffuseResponseBuilder,
  type EffuseRouter
} from "@openagentsinc/server-core/server"

export * from "@openagentsinc/server-core/server"

// Backwards-compatible Layer-2 aliases over `@openagentsinc/server-core/server`
export const CoalesceResponse = EffuseResponse
export type CoalesceResponse = EffuseResponse
export const CoalesceResponseBuilder = EffuseResponseBuilder
export type CoalesceResponseBuilder = EffuseResponseBuilder

export type CoalesceRequest = EffuseRequest
export type CoalesceRouter = EffuseRouter
export type CoalesceColorTheme = EffuseColorTheme
export type CoalesceAppChannelSurface = EffuseAppChannelSurface
export type CoalesceAppDbOptions = EffuseAppDbOptions
export type CoalesceAppThemesOptions = EffuseAppThemesOptions
export type CoalesceAppLoggerOptions = EffuseAppLoggerOptions
export type CoalesceBootIssue = EffuseBootIssue
export type CoalescePageProtocolSettings = EffusePageProtocolSettings

export * from "./app.js"
export * from "./page.js"
export * from "./coaxMigrations.js"
