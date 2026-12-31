import { createMemoryPlatformBridge } from "@openagentsinc/app-contracts";
import type { PairedHostRecord, RemoteSessionSummary } from "@openagentsinc/shared/hostClient";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vitest";
import {
  createMobileSessionAtomRuntime,
  hydrateMobileSessionAtomsEffect,
  MOBILE_HOST_CATALOG_STORAGE_KEY,
  MOBILE_LEGACY_HOST_STORAGE_KEY,
  MOBILE_PINNED_SESSIONS_STORAGE_KEY,
  mobileHostAtom,
  mobileIsConnectedAtom,
  mobilePinnedIdsAtom,
  mobilePinnedSessionsAtom,
  mobileSavedHostsAtom,
  mobileSessionCountAtom,
  mobileSessionsAtom,
  mobileStatusNoteAtom,
  removeMobileSession,
  upsertMobileSession,
} from "./mobileSessionAtoms.ts";
import { makePlatformBridgeLayer } from "./platformBridgeService.ts";

function makeHost(serverId: string, hostName: string): PairedHostRecord {
  return {
    serverId,
    hostName,
    version: "0.9.0",
    activeUrl: `http://192.168.1.10:49375`,
    activeKind: "lan",
    sessionToken: `tok_${serverId}`,
    deviceId: "dev_1",
    expiresAt: "2027-01-01T00:00:00Z",
    candidateUrls: [{ kind: "lan", url: "http://192.168.1.10:49375" }],
  };
}

function makeSession(id: string, title: string): RemoteSessionSummary {
  return {
    id,
    title,
    status: "idle",
    cwd: "/repo",
    model: "psionic/zeratul",
    turns: 1,
    updatedAt: "2026-12-31T10:00:00.000Z",
  };
}

describe("mobileSessionAtoms (Effect 4.2.0 Atom.runtime + PlatformBridgeService)", () => {
  it("hydrates saved hosts and pinned IDs from an injected PlatformBridgeService Layer without global singletons", async () => {
    const bridge = createMemoryPlatformBridge("iPhone Test");
    const hostA = makeHost("srv_a", "Studio A");
    bridge.setSecureItem(
      MOBILE_HOST_CATALOG_STORAGE_KEY,
      JSON.stringify({ activeServerId: "srv_a", hosts: [hostA] }),
    );
    bridge.setSecureItem(
      MOBILE_PINNED_SESSIONS_STORAGE_KEY,
      JSON.stringify(["ses_1", "ses_2"]),
    );

    const registry = AtomRegistry.make();
    const layer = makePlatformBridgeLayer(bridge);

    await Effect.runPromise(
      hydrateMobileSessionAtomsEffect(registry).pipe(Effect.provide(layer)),
    );

    expect(registry.get(mobileSavedHostsAtom)).toHaveLength(1);
    expect(registry.get(mobileSavedHostsAtom)[0]?.serverId).toBe("srv_a");
    expect(Array.from(registry.get(mobilePinnedIdsAtom))).toEqual(["ses_1", "ses_2"]);

    // Verify derived selector atoms react to writable atom updates.
    expect(registry.get(mobileIsConnectedAtom)).toBe(false);
    registry.set(mobileHostAtom, hostA);
    expect(registry.get(mobileIsConnectedAtom)).toBe(true);

    const s1 = makeSession("ses_1", "Alpha");
    const s3 = makeSession("ses_3", "Gamma");
    registry.set(mobileSessionsAtom, upsertMobileSession([s3], s1));
    expect(registry.get(mobileSessionCountAtom)).toBe(2);
    expect(registry.get(mobilePinnedSessionsAtom).map((s) => s.id)).toEqual(["ses_1"]);

    const updatedS1 = { ...s1, title: "Alpha Updated" };
    registry.set(mobileSessionsAtom, upsertMobileSession(registry.get(mobileSessionsAtom), updatedS1));
    expect(registry.get(mobileSessionsAtom).find((s) => s.id === "ses_1")?.title).toBe(
      "Alpha Updated",
    );
    registry.set(mobileSessionsAtom, removeMobileSession(registry.get(mobileSessionsAtom), "ses_3"));
    expect(registry.get(mobileSessionCountAtom)).toBe(1);
  });

  it("migrates legacy v1 single-host Keychain entry and executes Atom.runtime actions cleanly", async () => {
    const bridge = createMemoryPlatformBridge("iPad Test");
    const legacyHost = makeHost("srv_legacy", "Legacy Mac");
    bridge.setSecureItem(MOBILE_LEGACY_HOST_STORAGE_KEY, JSON.stringify(legacyHost));

    const registry = AtomRegistry.make();
    const bundle = createMobileSessionAtomRuntime(makePlatformBridgeLayer(bridge));

    // Mount and trigger hydrateFn via AtomRegistry
    const unsub = registry.mount(bundle.hydrateFn);
    registry.set(bundle.hydrateFn, undefined);
    await new Promise((r) => setTimeout(r, 20));

    expect(registry.get(mobileSavedHostsAtom).map((h) => h.serverId)).toEqual(["srv_legacy"]);
    expect(bridge.getSecureItem(MOBILE_HOST_CATALOG_STORAGE_KEY)).toContain("srv_legacy");

    // Toggle pin on -> persists via PlatformBridgeService
    const unsubPin = registry.mount(bundle.togglePinFn);
    registry.set(bundle.togglePinFn, "ses_pin_1");
    await new Promise((r) => setTimeout(r, 20));
    expect(registry.get(mobilePinnedIdsAtom).has("ses_pin_1")).toBe(true);
    expect(bridge.getSecureItem(MOBILE_PINNED_SESSIONS_STORAGE_KEY)).toContain("ses_pin_1");

    // Disconnect host -> clears host/sessions atoms and updates catalog
    registry.set(mobileHostAtom, legacyHost);
    registry.set(mobileSessionsAtom, [makeSession("ses_pin_1", "Pinned")]);
    const unsubDisc = registry.mount(bundle.disconnectHostFn);
    registry.set(bundle.disconnectHostFn, "srv_legacy");
    await new Promise((r) => setTimeout(r, 20));

    expect(registry.get(mobileSavedHostsAtom)).toEqual([]);
    expect(registry.get(mobileHostAtom)).toBeNull();
    expect(registry.get(mobileSessionsAtom)).toEqual([]);
    expect(registry.get(mobileStatusNoteAtom)).toBe("Disconnected");
    expect(bridge.getSecureItem(MOBILE_LEGACY_HOST_STORAGE_KEY)).toBeUndefined();

    unsub();
    unsubPin();
    unsubDisc();
  });
});
