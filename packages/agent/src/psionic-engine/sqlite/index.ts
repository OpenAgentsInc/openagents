/**
 * Dual-projected SQLite session catalog, durable claims & `FTS5` search (`#sqlite`).
 */
export {
  driverName as sqliteDriverName,
  resultCode as sqliteResultCode,
  sqliteLayer,
  type SqliteDriverConfig
} from "#sqlite"

export {
  SESSION_CATALOG_SCHEMA_VERSION,
  applySessionCatalogMigrations,
  applySqlitePragmas,
  isNetworkFilesystemPath,
  migrationLockForPath,
  restrictSqliteFilesToOwner,
  type AppliedCatalogSchemaInfo,
  type ApplySqlitePragmasOptions,
  type NetworkFsProbeOptions,
  type SessionFtsLayout
} from "./migrations.ts"

export {
  DEFAULT_CLAIM_STALE_MS,
  MAX_FTS_COLUMN_CHARS,
  MAX_FTS_PREVIEW_CHARS,
  SESSION_CATALOG_FILENAME,
  CatalogEntryKind,
  CatalogSessionRecord,
  SessionCatalogError,
  SessionCatalogService,
  SessionClaimRecord,
  SessionClaimStatus,
  acquireSyncSessionCatalog,
  asSessionCatalogWithSearch,
  closeSyncSessionCatalog,
  extractSnippetSpans,
  foldCatalogSearchText,
  isSqliteCorruptionError,
  makeSessionCatalogNode,
  normalizeSessionTag,
  normalizeSessionTags,
  parseCatalogSearchQuery,
  redactCatalogSecrets,
  resolveSessionCatalogDbPath,
  runSyncWithSessionCatalog,
  scrubCatalogText,
  sessionCatalogFromClientLayer,
  sessionCatalogLayer,
  type AcquireSessionClaimInput,
  type AcquireSessionClaimOutcome,
  type AppendCatalogTurnInput,
  type CatalogFileState,
  type CatalogFtsTurnEntry,
  type CatalogSearchHit,
  type CatalogSearchResult,
  type CatalogSearchSnippetHit,
  type CatalogSnippetSpan,
  type ListCatalogSessionsOptions,
  type ParsedCatalogQuery,
  type SearchCatalogSessionsOptions,
  type SearchSessionsWithSnippetsOptions,
  type SearchSessionsWithSnippetsResult,
  type SessionCatalogArchiveAndSearchExtension,
  type SessionCatalogLayerOptions,
  type SessionCatalogServiceShape,
  type SessionCatalogWithSearchShape,
  type UpsertCatalogSessionInput
} from "./sessionCatalog.ts"
