import {
  hydrateMobileSessionAtomsEffect,
  PlatformBridgeService,
} from "@openagentsinc/client-runtime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { loadCloudAccount, type CloudAccountSession } from "./cloudAccount.ts";
import {
  DEFAULT_DRAWER_ROUTINES,
  loadDrawerRoutines,
  type DrawerRoutineItem,
} from "./drawerState.ts";
import {
  DEFAULT_PSIONIC_PREFS,
  loadPsionicPrefs,
  type PsionicMobilePrefs,
} from "./psionicPrefs.ts";

/**
 * Mobile-specific Effect `4.2.0` atoms stored in the same `AtomRegistry` alongside
 * `@openagentsinc/client-runtime`'s shared session atoms.
 *
 * Kept free of native Nitro bridge imports so unit/Tear tests can exercise Layer-based
 * hydration in pure Node/Vitest without mocking native modules.
 */
export const mobilePrefsAtom: Atom.Writable<PsionicMobilePrefs> = Atom.keepAlive(
  Atom.make<PsionicMobilePrefs>(DEFAULT_PSIONIC_PREFS),
);

export const mobileRoutinesAtom: Atom.Writable<ReadonlyArray<DrawerRoutineItem>> = Atom.keepAlive(
  Atom.make<ReadonlyArray<DrawerRoutineItem>>(DEFAULT_DRAWER_ROUTINES),
);

export const mobileCloudAccountAtom: Atom.Writable<CloudAccountSession | null> = Atom.keepAlive(
  Atom.make<CloudAccountSession | null>(null),
);

/**
 * Hydrates both `@openagentsinc/client-runtime` Mobile session atoms and Mobile-specific
 * prefs/routines/cloud-account atoms through the injected `PlatformBridgeService` Layer
 * (zero global `getPlatformBridge()` singleton coupling).
 */
export const hydrateAllMobileAtomsEffect = (
  registry: AtomRegistry.AtomRegistry,
): Effect.Effect<void, never, PlatformBridgeService> =>
  Effect.gen(function* () {
    const bridge = yield* PlatformBridgeService;
    yield* hydrateMobileSessionAtomsEffect(registry);
    const prefs = loadPsionicPrefs(bridge);
    const routines = loadDrawerRoutines(DEFAULT_DRAWER_ROUTINES, bridge);
    const cloudAccount = loadCloudAccount(bridge);
    registry.set(mobilePrefsAtom, prefs);
    registry.set(mobileRoutinesAtom, routines);
    registry.set(mobileCloudAccountAtom, cloudAccount);
  });
