/**
 * Headless Effect `4.2.0` `Atom` & `Atom.runtime` state store for OpenAgents Mobile
 * sessions, paired hosts, host health/capabilities, and pinned session triage.
 *
 * 100% platform-neutral, zero React/JSX imports, Hermes-safe — reads & persists
 * through the injected `PlatformBridgeService` Layer rather than global singletons.
 */
import type {
  HostCatalog,
  HostHealth,
  PairedHostRecord,
  PsionicHostCapabilities,
  RemoteSessionSummary,
} from "@openagentsinc/shared/hostClient";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { PlatformBridgeService } from "./platformBridgeService.ts";

export const MOBILE_HOST_CATALOG_STORAGE_KEY = "openagents.host_catalog.v2" as const;
export const MOBILE_LEGACY_HOST_STORAGE_KEY = "openagents.paired_host.v1" as const;
export const MOBILE_PINNED_SESSIONS_STORAGE_KEY = "openagents.pinned_sessions.v1" as const;

const DEFAULT_STATUS_NOTE = "Searching Tailscale & LAN for your Mac...";

// ============================================================================
// Effect Schema Decoders for Persisted Keychain State
// ============================================================================

const RouteKindSchema = Schema.Literals(["loopback", "lan", "tailscale", "public"]);

const CandidateRouteSchema = Schema.Struct({
  kind: RouteKindSchema,
  url: Schema.String,
});

const PairedHostRecordSchema = Schema.Struct({
  serverId: Schema.String,
  hostName: Schema.String,
  version: Schema.String,
  activeUrl: Schema.String,
  activeKind: RouteKindSchema,
  sessionToken: Schema.String,
  deviceId: Schema.String,
  expiresAt: Schema.String,
  candidateUrls: Schema.Array(CandidateRouteSchema),
});

const HostCatalogRawSchema = Schema.Struct({
  activeServerId: Schema.optional(Schema.NullOr(Schema.String)),
  hosts: Schema.Array(Schema.Unknown),
});

const PinnedSessionIdsSchema = Schema.Array(Schema.String);

const decodeHostCatalogRaw = Schema.decodeUnknownOption(HostCatalogRawSchema);
const decodePairedHostRecord = Schema.decodeUnknownOption(PairedHostRecordSchema);
const decodePinnedSessionIds = Schema.decodeUnknownOption(PinnedSessionIdsSchema);

// ============================================================================
// Writable Session Atoms
// ============================================================================

export const mobileConnectingAtom: Atom.Writable<boolean> = Atom.keepAlive(
  Atom.make<boolean>(true),
);

export const mobileRefreshingAtom: Atom.Writable<boolean> = Atom.keepAlive(
  Atom.make<boolean>(false),
);

export const mobileHostAtom: Atom.Writable<PairedHostRecord | null> = Atom.keepAlive(
  Atom.make<PairedHostRecord | null>(null),
);

export const mobileSavedHostsAtom: Atom.Writable<ReadonlyArray<PairedHostRecord>> = Atom.keepAlive(
  Atom.make<ReadonlyArray<PairedHostRecord>>([]),
);

export const mobileHealthAtom: Atom.Writable<HostHealth | null> = Atom.keepAlive(
  Atom.make<HostHealth | null>(null),
);

export const mobileCapabilitiesAtom: Atom.Writable<PsionicHostCapabilities | null> = Atom.keepAlive(
  Atom.make<PsionicHostCapabilities | null>(null),
);

export const mobileSessionsAtom: Atom.Writable<ReadonlyArray<RemoteSessionSummary>> = Atom.keepAlive(
  Atom.make<ReadonlyArray<RemoteSessionSummary>>([]),
);

export const mobilePinnedIdsAtom: Atom.Writable<ReadonlySet<string>> = Atom.keepAlive(
  Atom.make<ReadonlySet<string>>(new Set<string>()),
);

export const mobileStatusNoteAtom: Atom.Writable<string> = Atom.keepAlive(
  Atom.make<string>(DEFAULT_STATUS_NOTE),
);

// ============================================================================
// Derived Selector Atoms
// ============================================================================

export const mobileIsConnectedAtom: Atom.Atom<boolean> = Atom.make(
  (get) => get(mobileHostAtom) !== null,
);

export const mobileSessionCountAtom: Atom.Atom<number> = Atom.make(
  (get) => get(mobileSessionsAtom).length,
);

export const mobilePinnedSessionsAtom: Atom.Atom<ReadonlyArray<RemoteSessionSummary>> = Atom.make(
  (get) => {
    const pinned = get(mobilePinnedIdsAtom);
    return get(mobileSessionsAtom).filter((s) => pinned.has(s.id));
  },
);

// ============================================================================
// Pure Reducers
// ============================================================================

export function upsertMobileSession(
  sessions: ReadonlyArray<RemoteSessionSummary>,
  updated: RemoteSessionSummary,
): ReadonlyArray<RemoteSessionSummary> {
  const exists = sessions.some((s) => s.id === updated.id);
  if (!exists) return [updated, ...sessions];
  return sessions.map((s) => (s.id === updated.id ? { ...s, ...updated } : s));
}

export function removeMobileSession(
  sessions: ReadonlyArray<RemoteSessionSummary>,
  sessionId: string,
): ReadonlyArray<RemoteSessionSummary> {
  return sessions.filter((s) => s.id !== sessionId);
}

// ============================================================================
// PlatformBridgeService-Backed Effect Storage & Hydration Programs
// ============================================================================

function parseJsonSafe(raw: string | undefined): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function normalizePairedHost(raw: unknown): PairedHostRecord | null {
  const decoded = decodePairedHostRecord(raw);
  if (Option.isSome(decoded)) {
    const h = decoded.value;
    if (h.serverId.length > 0 && h.sessionToken.length > 0 && h.activeUrl.length > 0) {
      return h as PairedHostRecord;
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Partial<PairedHostRecord>;
  if (
    typeof obj.serverId === "string" &&
    obj.serverId.length > 0 &&
    typeof obj.sessionToken === "string" &&
    obj.sessionToken.length > 0 &&
    typeof obj.activeUrl === "string" &&
    obj.activeUrl.length > 0
  ) {
    return {
      serverId: obj.serverId,
      hostName: typeof obj.hostName === "string" ? obj.hostName : obj.serverId,
      version: typeof obj.version === "string" ? obj.version : "",
      activeUrl: obj.activeUrl,
      activeKind: obj.activeKind ?? "lan",
      sessionToken: obj.sessionToken,
      deviceId: typeof obj.deviceId === "string" ? obj.deviceId : "",
      expiresAt: typeof obj.expiresAt === "string" ? obj.expiresAt : "",
      candidateUrls: Array.isArray(obj.candidateUrls) ? obj.candidateUrls : [],
    };
  }
  return null;
}

export const loadMobileHostCatalogEffect: Effect.Effect<HostCatalog, never, PlatformBridgeService> =
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService;
    const rawV2 = yield* Effect.sync(() => {
      try {
        return bridge.getSecureItem(MOBILE_HOST_CATALOG_STORAGE_KEY);
      } catch {
        return undefined;
      }
    });

    const parsedV2 = decodeHostCatalogRaw(parseJsonSafe(rawV2));
    if (Option.isSome(parsedV2)) {
      const validHosts: PairedHostRecord[] = [];
      for (const entry of parsedV2.value.hosts) {
        const normalized = normalizePairedHost(entry);
        if (normalized) validHosts.push(normalized);
      }
      return {
        activeServerId: parsedV2.value.activeServerId ?? validHosts[0]?.serverId ?? null,
        hosts: validHosts,
      };
    }

    const rawV1 = yield* Effect.sync(() => {
      try {
        return bridge.getSecureItem(MOBILE_LEGACY_HOST_STORAGE_KEY);
      } catch {
        return undefined;
      }
    });
    const migratedHost = normalizePairedHost(parseJsonSafe(rawV1));
    if (migratedHost) {
      const migrated: HostCatalog = {
        activeServerId: migratedHost.serverId,
        hosts: [migratedHost],
      };
      yield* Effect.sync(() => {
        try {
          bridge.setSecureItem(MOBILE_HOST_CATALOG_STORAGE_KEY, JSON.stringify(migrated));
        } catch {
          // Ignore write failure on non-native storage.
        }
      });
      return migrated;
    }

    return { activeServerId: null, hosts: [] };
  });

export const removeMobileHostFromCatalogEffect = (
  serverId: string,
): Effect.Effect<HostCatalog, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService;
    const current = yield* loadMobileHostCatalogEffect;
    const remaining = current.hosts.filter((h) => h.serverId !== serverId);
    const next: HostCatalog = {
      activeServerId:
        current.activeServerId === serverId
          ? (remaining[0]?.serverId ?? null)
          : current.activeServerId,
      hosts: remaining,
    };
    yield* Effect.sync(() => {
      try {
        bridge.setSecureItem(MOBILE_HOST_CATALOG_STORAGE_KEY, JSON.stringify(next));
        if (remaining.length === 0) {
          bridge.deleteSecureItem(MOBILE_LEGACY_HOST_STORAGE_KEY);
        }
      } catch {
        // Ignore storage errors outside native runtime.
      }
    });
    return next;
  });

export const loadMobilePinnedSessionIdsEffect: Effect.Effect<
  ReadonlySet<string>,
  never,
  PlatformBridgeService
> = Effect.gen(function* () {
  const bridge = yield* PlatformBridgeService;
  const raw = yield* Effect.sync(() => {
    try {
      return bridge.getSecureItem(MOBILE_PINNED_SESSIONS_STORAGE_KEY);
    } catch {
      return undefined;
    }
  });
  const decoded = decodePinnedSessionIds(parseJsonSafe(raw));
  if (Option.isNone(decoded)) return new Set<string>();
  const out = new Set<string>();
  for (const id of decoded.value) {
    const clean = id.trim();
    if (clean.length > 0) out.add(clean);
  }
  return out;
});

export const toggleMobilePinnedSessionIdEffect = (
  sessionId: string,
): Effect.Effect<
  { readonly pinned: boolean; readonly pinnedIds: ReadonlySet<string> },
  never,
  PlatformBridgeService
> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService;
    const current = yield* loadMobilePinnedSessionIdsEffect;
    const next = new Set(current);
    const clean = sessionId.trim();
    let pinned = false;
    if (clean.length > 0) {
      if (next.has(clean)) {
        next.delete(clean);
        pinned = false;
      } else {
        next.add(clean);
        pinned = true;
      }
    }
    yield* Effect.sync(() => {
      try {
        bridge.setSecureItem(
          MOBILE_PINNED_SESSIONS_STORAGE_KEY,
          JSON.stringify(Array.from(next)),
        );
        bridge.haptic("selection");
      } catch {
        // Ignore storage/haptic errors outside native runtime.
      }
    });
    return { pinned, pinnedIds: next };
  });

/**
 * Hydrates Mobile session atoms (`mobileSavedHostsAtom`, `mobilePinnedIdsAtom`) from the
 * injected `PlatformBridgeService` Layer into an Effect `AtomRegistry`.
 */
export const hydrateMobileSessionAtomsEffect = (
  registry: AtomRegistry.AtomRegistry,
): Effect.Effect<
  {
    readonly savedHosts: ReadonlyArray<PairedHostRecord>;
    readonly pinnedIds: ReadonlySet<string>;
  },
  never,
  PlatformBridgeService
> =>
  Effect.gen(function* () {
    const catalog = yield* loadMobileHostCatalogEffect;
    const pinnedIds = yield* loadMobilePinnedSessionIdsEffect;
    registry.set(mobileSavedHostsAtom, catalog.hosts);
    registry.set(mobilePinnedIdsAtom, pinnedIds);
    return { savedHosts: catalog.hosts, pinnedIds };
  });

/**
 * Builds an Effect `Atom.runtime` bundle backed by the provided `PlatformBridgeService` Layer.
 * Mobile's `AppSessionProvider` mounts this runtime inside its `RegistryContext` so all
 * host-catalog hydration, pin triage, and host disconnection flow through Effect Layers.
 */
export function createMobileSessionAtomRuntime<E = never>(
  bridgeLayer: Layer.Layer<PlatformBridgeService, E>,
) {
  const runtime = Atom.runtime(bridgeLayer);

  const hydrateFn = runtime.fn<void>()((_, get) =>
    Effect.gen(function* () {
      const catalog = yield* loadMobileHostCatalogEffect;
      const pinnedIds = yield* loadMobilePinnedSessionIdsEffect;
      get.set(mobileSavedHostsAtom, catalog.hosts);
      get.set(mobilePinnedIdsAtom, pinnedIds);
      return { savedHosts: catalog.hosts, pinnedIds };
    }),
  );

  const syncSavedHostsFn = runtime.fn<void>()((_, get) =>
    Effect.gen(function* () {
      const catalog = yield* loadMobileHostCatalogEffect;
      get.set(mobileSavedHostsAtom, catalog.hosts);
      return catalog.hosts;
    }),
  );

  const togglePinFn = runtime.fn<string>()((sessionId, get) =>
    Effect.gen(function* () {
      const result = yield* toggleMobilePinnedSessionIdEffect(sessionId);
      get.set(mobilePinnedIdsAtom, result.pinnedIds);
      return result;
    }),
  );

  const disconnectHostFn = runtime.fn<string>()((serverId, get) =>
    Effect.gen(function* () {
      const nextCatalog = yield* removeMobileHostFromCatalogEffect(serverId);
      get.set(mobileSavedHostsAtom, nextCatalog.hosts);
      get.set(mobileHostAtom, null);
      get.set(mobileHealthAtom, null);
      get.set(mobileCapabilitiesAtom, null);
      get.set(mobileSessionsAtom, []);
      get.set(mobileStatusNoteAtom, "Disconnected");
      return nextCatalog;
    }),
  );

  return {
    runtime,
    hydrateFn,
    syncSavedHostsFn,
    togglePinFn,
    disconnectHostFn,
  } as const;
}

export type MobileSessionAtomRuntime<E = never> = ReturnType<
  typeof createMobileSessionAtomRuntime<E>
>;
