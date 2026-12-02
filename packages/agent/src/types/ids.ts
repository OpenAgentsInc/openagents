import { Schema } from "effect"

/**
 * Compile-time branded identifiers preventing accidental mixing of OpenCode
 * session IDs, UI/Convex conversation IDs, canonical absolute paths,
 * workspace-relative paths, and `file://` URIs at storage/LSP/permission boundaries.
 */
export const OaSessionId = Schema.String.pipe(Schema.brand("OaSessionId"))
export type OaSessionId = typeof OaSessionId.Type

export const ConversationId = Schema.String.pipe(Schema.brand("ConversationId"))
export type ConversationId = typeof ConversationId.Type

export const CanonicalAbsPath = Schema.String.pipe(Schema.brand("CanonicalAbsPath"))
export type CanonicalAbsPath = typeof CanonicalAbsPath.Type

export const RelWorkspacePath = Schema.String.pipe(Schema.brand("RelWorkspacePath"))
export type RelWorkspacePath = typeof RelWorkspacePath.Type

export const FileUri = Schema.String.pipe(Schema.brand("FileUri"))
export type FileUri = typeof FileUri.Type

export const asOaSessionId = (raw: string): OaSessionId => raw as OaSessionId
export const asConversationId = (raw: string): ConversationId => raw as ConversationId
export const asCanonicalAbsPath = (raw: string): CanonicalAbsPath => raw as CanonicalAbsPath
export const asRelWorkspacePath = (raw: string): RelWorkspacePath => raw as RelWorkspacePath
export const asFileUri = (raw: string): FileUri => raw as FileUri
