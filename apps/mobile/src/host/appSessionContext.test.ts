import { createMemoryPlatformBridge } from "@openagentsinc/app-contracts";
import {
  makePlatformBridgeLayer,
  MOBILE_HOST_CATALOG_STORAGE_KEY,
  MOBILE_PINNED_SESSIONS_STORAGE_KEY,
  mobilePinnedIdsAtom,
  mobileSavedHostsAtom,
} from "@openagentsinc/client-runtime";
import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vitest";
import {
  hydrateAllMobileAtomsEffect,
  mobileCloudAccountAtom,
  mobilePrefsAtom,
  mobileRoutinesAtom,
} from "./mobileSessionStore.ts";
import { CLOUD_ACCOUNT_STORAGE_KEY } from "./cloudAccount.ts";
import { DRAWER_ROUTINES_STORAGE_KEY } from "./drawerState.ts";
import { DEFAULT_PSIONIC_PREFS } from "./psionicPrefs.ts";

describe("appSessionContext Effect Atom hydration via PlatformBridgeService Layer", () => {
  it("hydrates hosts, pinned IDs, prefs, routines, and cloud account strictly from the injected Layer", async () => {
    const bridge = createMemoryPlatformBridge("Isolated Test iPhone");
    bridge.setSecureItem(
      MOBILE_HOST_CATALOG_STORAGE_KEY,
      JSON.stringify({
        activeServerId: "srv_iso",
        hosts: [
          {
            serverId: "srv_iso",
            hostName: "Isolated Mac",
            version: "0.9.0",
            activeUrl: "http://192.168.1.9:49375",
            activeKind: "lan",
            sessionToken: "tok_iso",
            deviceId: "dev_iso",
            expiresAt: "2027-01-01T00:00:00Z",
            candidateUrls: [{ kind: "lan", url: "http://192.168.1.9:49375" }],
          },
        ],
      }),
    );
    bridge.setSecureItem(MOBILE_PINNED_SESSIONS_STORAGE_KEY, JSON.stringify(["ses_pin"]));
    bridge.setSecureItem(
      "openagents.psionic_prefs.v1",
      JSON.stringify({ ...DEFAULT_PSIONIC_PREFS, defaultModel: "psionic/custom-v2", codeWrap: false }),
    );
    bridge.setSecureItem(
      DRAWER_ROUTINES_STORAGE_KEY,
      JSON.stringify([
        {
          id: "rt_1",
          title: "Morning Brief",
          scheduleLabel: "Weekdays 8am",
          nextRunLabel: "Tomorrow",
          enabled: true,
        },
      ]),
    );
    bridge.setSecureItem(
      CLOUD_ACCOUNT_STORAGE_KEY,
      JSON.stringify({
        accessToken: "oa_tok_test",
        profile: {
          userId: "usr_1",
          displayName: "Alex",
          email: "alex@example.com",
          planTier: "pro",
        },
        credits: { balanceUsdCents: 1200, includedMonthlyUsdCents: 2000 },
        localOnlyMode: false,
        savedAt: "2026-12-31T00:00:00.000Z",
      }),
    );

    const registry = AtomRegistry.make();
    await Effect.runPromise(
      hydrateAllMobileAtomsEffect(registry).pipe(Effect.provide(makePlatformBridgeLayer(bridge))),
    );

    expect(registry.get(mobileSavedHostsAtom).map((h) => h.serverId)).toEqual(["srv_iso"]);
    expect(registry.get(mobilePinnedIdsAtom).has("ses_pin")).toBe(true);
    expect(registry.get(mobilePrefsAtom).defaultModel).toBe("psionic/custom-v2");
    expect(registry.get(mobilePrefsAtom).codeWrap).toBe(false);
    expect(registry.get(mobileRoutinesAtom).map((r) => r.id)).toEqual(["rt_1"]);
    expect(registry.get(mobileCloudAccountAtom)?.accessToken).toBe("oa_tok_test");
  });
});
