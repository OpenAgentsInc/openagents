/**
 * Pure Effect v4 `PsionicRuntimeBackend` service contract for `DesktopCloudAndDelegatesLayer`
 * and `OpenAgentsEngine`, powered directly by `PsionicEngine` (`TurnLoopService`,
 * `StreamingToolExecutorService`, `CompactionService`, `TurnSnapshotsService`,
 * `TaskRuntimeService`, and `#sqlite` `SessionCatalogService`) (`#14899`).
 */
import type {
  Agent,
  Form,
  Mcp,
  Model,
  Permission,
  PermissionSaved,
  Plugin,
  Provider,
  Session,
  SessionMessage,
  Shell,
  Tool,
  WebSearch
} from "../../engine/pluginContract.ts"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import type * as Deferred from "effect/Deferred"
import type * as Effect from "effect/Effect"
import type * as Stream from "effect/Stream"

export class DesktopPluginHostError extends Data.TaggedError("DesktopPluginHostError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const desktopHostError = (message: string, cause?: unknown): DesktopPluginHostError =>
  new DesktopPluginHostError({ message, ...(cause !== undefined ? { cause } : {}) })

export const toDesktopHostError = (err: unknown): DesktopPluginHostError =>
  err instanceof DesktopPluginHostError
    ? err
    : desktopHostError(
        err instanceof Error ? err.message : String((err as { message?: unknown })?.message ?? err),
        err
      )

export interface BackendLocationInput {
  readonly directory: string
}

export interface BackendSessionCreateInput {
  readonly location?: BackendLocationInput | { readonly directory: string } | undefined
  readonly title?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
  readonly agent?: Agent.ID | string | undefined
  readonly model?: Model.Ref | { readonly providerID: string; readonly id: string } | undefined
  readonly parentID?: Session.ID | string | undefined
}

export interface BackendSessionPromptFile {
  readonly uri: string
  readonly source: { readonly type: "inline" | "file"; readonly path?: string | undefined }
  readonly name: string
}

export interface BackendSessionPromptInput {
  readonly sessionID: Session.ID | string
  readonly text: string
  readonly delivery?: "steer" | "queue" | undefined
  readonly files?: ReadonlyArray<BackendSessionPromptFile> | undefined
}

export interface BackendSessionInfo {
  readonly id: Session.ID
  parentID?: Session.ID | undefined
  title: string
  agent: string
  model: { readonly providerID: string; readonly id: string }
  directory: string
  location: { readonly directory: string }
  metadata?: Record<string, unknown> | undefined
  time: { created: number; updated: number }
}

export interface StoredToolPart {
  readonly type: "tool"
  readonly id: string
  readonly name: string
  extraContent?: Record<string, unknown> | undefined
  state: {
    status: "running" | "completed" | "error"
    input: Record<string, unknown>
    content: ReadonlyArray<Record<string, unknown>>
    metadata?: Record<string, unknown> | undefined
  }
  time: { ran: number; completed?: number | undefined }
}

export type StoredMessagePart =
  | { readonly type: "text"; text: string }
  | { readonly type: "reasoning"; text: string }
  | {
      readonly type: "file"
      readonly uri: string
      readonly mimeType: string
      readonly name: string
    }
  | StoredToolPart

export interface StoredSessionItem {
  readonly id: string
  readonly type: "user" | "synthetic" | "assistant" | "idle" | "location-switched"
  readonly role?: "user" | "assistant" | undefined
  text?: string | undefined
  content?: ReadonlyArray<StoredMessagePart> | undefined
  parts?: ReadonlyArray<StoredMessagePart> | undefined
  extraContent?: Record<string, unknown> | undefined
  reasoningDetails?: ReadonlyArray<unknown> | undefined
  files?: ReadonlyArray<BackendSessionPromptFile> | undefined
  outcome?: "succeeded" | "failed" | "interrupted" | undefined
  error?: { readonly message: string; readonly status?: number | undefined } | undefined
  directory?: string | undefined
  time: { readonly created: number; completed?: number | undefined }
}

export interface TrackedJobEntry {
  readonly id: string
  readonly sessionID: string
  readonly kind: "subagent" | "shell" | "image" | "video" | "codemode"
  status: "running" | "completed" | "failed" | "stopped"
  title?: string | undefined
  description?: string | undefined
  agent?: string | undefined
  childSessionID?: string | undefined
  command?: string | undefined
  shellID?: string | undefined
  path?: string | undefined
  model?: string | undefined
  time: { readonly started: number; completed?: number | undefined }
  cancel?: (() => void) | undefined
}

export interface TrackedShellProcess {
  readonly id: string
  readonly sessionID: string
  status: "running" | "exited" | "stopped" | "failed"
  readonly command: string
  readonly cwd: string
  readonly file: string
  pid: number | null
  exit: number | null
  signal: string | null
  output: string
  readonly time: { readonly started: number; completed?: number | undefined }
  kill: () => void
}

export interface PendingPermissionSlot {
  readonly id: string
  readonly sessionID: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly save: ReadonlyArray<string>
  readonly message: string
  readonly deferred: Deferred.Deferred<{
    readonly decision: "once" | "always" | "reject"
    readonly message?: string | undefined
  }>
}

export interface PendingFormSlot {
  readonly id: string
  readonly sessionID: string
  readonly title: string
  readonly fields: ReadonlyArray<Record<string, unknown>>
  readonly deferred: Deferred.Deferred<
    | { readonly kind: "replied"; readonly answer: Record<string, unknown> }
    | { readonly kind: "cancelled"; readonly message?: string | undefined }
  >
}

export interface BackendBusEvent {
  readonly type: string
  readonly data: Record<string, unknown>
}

export interface PsionicRuntimeBackend {
  readonly sessions: {
    readonly list: (input?: {
      readonly directory?: string | undefined
      readonly parentID?: Session.ID | string | undefined
      readonly limit?: number | undefined
    }) => Effect.Effect<{ readonly data: ReadonlyArray<BackendSessionInfo> }>
    readonly get: (input: {
      readonly sessionID: Session.ID | string
    }) => Effect.Effect<BackendSessionInfo | null>
    readonly active: () => Effect.Effect<Readonly<Record<string, boolean>>>
    readonly create: (input: BackendSessionCreateInput) => Effect.Effect<BackendSessionInfo>
    readonly switchAgent: (input: {
      readonly sessionID: Session.ID | string
      readonly agent: Agent.ID | string
    }) => Effect.Effect<void>
    readonly switchModel: (input: {
      readonly sessionID: Session.ID | string
      readonly model: Model.Ref | { readonly providerID: string; readonly id: string }
    }) => Effect.Effect<void, Error>
    readonly context: (input: {
      readonly sessionID: Session.ID | string
    }) => Effect.Effect<ReadonlyArray<StoredSessionItem>>
    readonly synthetic: (input: {
      readonly sessionID: Session.ID | string
      readonly text: string
      readonly resume?: boolean | undefined
    }) => Effect.Effect<void>
    readonly prompt: (input: BackendSessionPromptInput) => Effect.Effect<void, Error>
    readonly interrupt: (input: {
      readonly sessionID: Session.ID | string
      readonly resume?: boolean | undefined
    }) => Effect.Effect<void>
    readonly wait: (input: {
      readonly sessionID: Session.ID | string
    }) => Effect.Effect<void, Error>
    readonly compact: (input: {
      readonly sessionID: Session.ID | string
    }) => Effect.Effect<void, Error>
    readonly fork: (input: {
      readonly sessionID: Session.ID | string
    }) => Effect.Effect<BackendSessionInfo, Error>
    readonly revert: {
      readonly stage: (input: {
        readonly sessionID: Session.ID | string
        readonly messageID: SessionMessage.ID | string
        readonly files?: boolean | undefined
      }) => Effect.Effect<void, Error>
      readonly commit: (input: {
        readonly sessionID: Session.ID | string
      }) => Effect.Effect<void, Error>
    }
    readonly form: {
      readonly reply: (input: {
        readonly sessionID: Session.ID | string | "global"
        readonly formID: Form.ID | string
        readonly answer: Record<string, unknown>
      }) => Effect.Effect<void, Error>
      readonly cancel: (input: {
        readonly sessionID: Session.ID | string | "global"
        readonly formID: Form.ID | string
        readonly message?: string | undefined
      }) => Effect.Effect<void, Error>
    }
  }
  readonly model: {
    readonly list: () => Effect.Effect<{ readonly data: ReadonlyArray<Model.Info> }>
  }
  readonly provider: {
    readonly list: () => Effect.Effect<{ readonly data: ReadonlyArray<Provider.Info> }>
  }
  readonly plugin: {
    readonly list: () => Effect.Effect<{
      readonly data: ReadonlyArray<{
        readonly id: string
        readonly state: { readonly status: "active" | "failed" }
      }>
    }>
  }
  readonly websearch: {
    readonly query: (input: { readonly query: string }) => Effect.Effect<
      {
        readonly data: {
          readonly providerID: string
          readonly results: ReadonlyArray<WebSearch.Result>
        }
      },
      Error
    >
  }
  readonly permission: {
    readonly reply: (input: {
      readonly sessionID: Session.ID | string
      readonly requestID: Permission.ID | string
      readonly decision: "once" | "always" | "reject"
      readonly message?: string | undefined
    }) => Effect.Effect<void, Error>
    readonly saved: {
      readonly list: () => Effect.Effect<
        ReadonlyArray<{ readonly id: string; readonly action: string; readonly resource: string }>
      >
      readonly remove: (input: { readonly id: PermissionSaved.ID | string }) => Effect.Effect<void>
    }
  }
  readonly mcp: {
    readonly list: (input?: {
      readonly location?: BackendLocationInput | undefined
    }) => Effect.Effect<{
      readonly data: ReadonlyArray<{
        readonly name: string
        readonly status: string | { readonly type: string; readonly error?: string }
      }>
    }>
    readonly connect: (input: {
      readonly server: string
      readonly location?: BackendLocationInput | undefined
    }) => Effect.Effect<void, Error>
    readonly disconnect: (input: {
      readonly server: string
      readonly location?: BackendLocationInput | undefined
    }) => Effect.Effect<void, Error>
  }
  readonly experimental: {
    readonly mcp: {
      readonly add: (input: {
        readonly server: string
        readonly config: Mcp.LocalConfig | Mcp.RemoteConfig | Record<string, unknown>
        readonly location?: BackendLocationInput | undefined
      }) => Effect.Effect<void, Error>
      readonly remove: (input: {
        readonly server: string
        readonly location?: BackendLocationInput | undefined
      }) => Effect.Effect<void, Error>
    }
    readonly job: {
      readonly list: (input?: {
        readonly sessionID?: Session.ID | string | undefined
        readonly kind?: string | undefined
        readonly descendants?: boolean | undefined
      }) => Effect.Effect<ReadonlyArray<TrackedJobEntry>>
      readonly cancel: (input: { readonly id: string }) => Effect.Effect<void>
    }
  }
  readonly shell: {
    readonly get: (input: {
      readonly id: Shell.ID | string
    }) => Effect.Effect<{ readonly data: TrackedShellProcess | null }>
    readonly list: (input?: {
      readonly location?: BackendLocationInput | undefined
    }) => Effect.Effect<{ readonly data: ReadonlyArray<TrackedShellProcess> }>
    readonly output: (input: {
      readonly id: Shell.ID | string
      readonly cursor?: number | undefined
      readonly limit?: number | undefined
    }) => Effect.Effect<{
      readonly data: {
        readonly output: string
        readonly size: number
        readonly truncated: boolean
      } | null
    }>
  }
  readonly events: {
    readonly subscribe: (input?: {
      readonly types?: ReadonlyArray<string> | undefined
    }) => Stream.Stream<BackendBusEvent>
  }
  readonly listTools: () => Effect.Effect<ReadonlyArray<Tool.Info & { readonly id: string }>>
}

export interface PsionicBackendLayerOptions {
  readonly cwd: string
  readonly configDir: string
  readonly databasePath: string
  readonly sessionsDir?: string | undefined
  readonly defaultModel?: string | undefined
  readonly plugins: ReadonlyArray<Plugin.Plugin>
  readonly enabledPlugins?: ReadonlyArray<string> | undefined
  readonly disabledPlugins?: ReadonlyArray<string> | undefined
  readonly disableAllDefaults?: boolean | undefined
  readonly bareModel?: boolean | undefined
  readonly getActiveCorePluginIds?: (() => ReadonlySet<string>) | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export class PsionicBackendService extends Context.Service<
  PsionicBackendService,
  PsionicRuntimeBackend
>()("@openagentsinc/agent/engine/PsionicBackendService") {}
