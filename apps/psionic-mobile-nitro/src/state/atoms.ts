import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  getCloudAccountSummary,
  MODE1_ZERO_CLOUD_SUMMARY,
  type CloudAccountSummary,
} from "../runtime/cloudMirror.ts";
import {
  hostLink,
  type DiscoveredHostRecord,
  type HostDoctorReport,
  type HostRuntimeState,
  type PairedHostSummary,
  type PairPreviewResult,
  type PushE2eeStatus,
} from "../runtime/hostLink.ts";
import { durableOutbox, type DurableOutboxItem } from "../runtime/outbox.ts";
import { loadPreferencesSync, updatePreferences } from "../runtime/preferences.ts";

/**
 * Shared Effect 4.2 `AtomRegistry` backing all Wave N2 state atoms and React components
 * (`RegistryContext.Provider value={waveN2Registry}`).
 */
export const waveN2Registry: AtomRegistry.AtomRegistry = AtomRegistry.make({
  defaultIdleTTL: 60_000,
});

export const pairedHosts = Atom.keepAlive(
  Atom.make<ReadonlyArray<PairedHostSummary>>([]),
);
export const discoveredHosts = Atom.keepAlive(
  Atom.make<ReadonlyArray<DiscoveredHostRecord>>([]),
);
export const activeHostId = Atom.keepAlive(Atom.make<string | null>(null));
export const hostStates = Atom.keepAlive(
  Atom.make<Readonly<Record<string, HostRuntimeState>>>({}),
);
export const doctorReports = Atom.keepAlive(
  Atom.make<Readonly<Record<string, HostDoctorReport>>>({}),
);
export const outboxItems = Atom.keepAlive(
  Atom.make<ReadonlyArray<DurableOutboxItem>>([]),
);
export const pushStatus = Atom.keepAlive(Atom.make<PushE2eeStatus | null>(null));
export const cloudSummary = Atom.keepAlive(
  Atom.make<CloudAccountSummary>(MODE1_ZERO_CLOUD_SUMMARY),
);
export const scanning = Atom.keepAlive(Atom.make<boolean>(false));
export const pairingError = Atom.keepAlive(Atom.make<string | null>(null));
export const pairPreview = Atom.keepAlive(Atom.make<PairPreviewResult | null>(null));
export const racing = Atom.keepAlive(Atom.make<boolean>(false));
export const pairingBusy = Atom.keepAlive(Atom.make<boolean>(false));
export const diagnosingHostId = Atom.keepAlive(Atom.make<string | null>(null));

// Convenient `*Atom` aliases for consumers that prefer suffixed names.
export const pairedHostsAtom = pairedHosts;
export const discoveredHostsAtom = discoveredHosts;
export const activeHostIdAtom = activeHostId;
export const hostStatesAtom = hostStates;
export const doctorReportsAtom = doctorReports;
export const outboxItemsAtom = outboxItems;
export const pushStatusAtom = pushStatus;
export const cloudSummaryAtom = cloudSummary;
export const scanningAtom = scanning;
export const pairingErrorAtom = pairingError;
export const pairPreviewAtom = pairPreview;
export const racingAtom = racing;
export const pairingBusyAtom = pairingBusy;
export const diagnosingHostIdAtom = diagnosingHostId;

let bootstrapped = false;
let disposeWakeRace: (() => void) | undefined;
let disposeOutboxSubscription: (() => void) | undefined;

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function mergeStatesIntoMap(
  current: Readonly<Record<string, HostRuntimeState>>,
  incoming: ReadonlyArray<HostRuntimeState>,
): Readonly<Record<string, HostRuntimeState>> {
  const next: Record<string, HostRuntimeState> = { ...current };
  for (const state of incoming) {
    next[state.hostId] = state;
  }
  return next;
}

function seedStatesFromPairedHosts(
  hosts: ReadonlyArray<PairedHostSummary>,
  current: Readonly<Record<string, HostRuntimeState>>,
): Readonly<Record<string, HostRuntimeState>> {
  const next: Record<string, HostRuntimeState> = {};
  for (const host of hosts) {
    const existing = current[host.hostId];
    next[host.hostId] = {
      hostId: host.hostId,
      displayName: host.displayName,
      activeUrl: host.activeUrl ?? existing?.activeUrl,
      activeRouteKind: host.activeRouteKind ?? existing?.activeRouteKind,
      rttMs: host.rttMs ?? existing?.rttMs,
      reachability: host.reachability ?? existing?.reachability ?? "offline",
      lastSeenAt: host.lastSeenAt ?? existing?.lastSeenAt,
      lastError: host.lastError ?? existing?.lastError,
    };
  }
  return next;
}

function syncPairedHostsFromVault(): PairedHostSummary[] {
  let hosts: PairedHostSummary[] = [];
  try {
    hosts = hostLink.listPairedHosts();
  } catch {
    hosts = [];
  }
  waveN2Registry.set(pairedHosts, hosts);
  waveN2Registry.set(
    hostStates,
    seedStatesFromPairedHosts(hosts, waveN2Registry.get(hostStates)),
  );

  const currentActive = waveN2Registry.get(activeHostId);
  if (hosts.length === 0) {
    if (currentActive !== null) {
      waveN2Registry.set(activeHostId, null);
    }
  } else if (!currentActive || !hosts.some((h) => h.hostId === currentActive)) {
    waveN2Registry.set(activeHostId, hosts[0]!.hostId);
  }

  return hosts;
}

export function refreshSecurityAndSyncStatus(): void {
  try {
    waveN2Registry.set(pushStatus, hostLink.getPushStatus());
  } catch {
    // Native push status may not be initialized in headless test environments
  }
  waveN2Registry.set(cloudSummary, getCloudAccountSummary());
  waveN2Registry.set(outboxItems, durableOutbox.listAll());
}

/**
 * Cold-boot initialization for Wave N2:
 * - Restores durable `Documents/preferences.json` (`permissionMode` defaults to `bypassPermissions`)
 * - Restores durable `Documents/outbox/queue.json` (all 4 operation kinds)
 * - Loads paired hosts, E2EE push P-256 fingerprint, and strict Mode-1 / Mode-2 Cloud Mirror status
 * - Installs the `150 ms` foreground wake-race hook over `PsiPlatform.setAppStateListener`
 */
export function bootstrapWaveN2State(): void {
  if (bootstrapped) {
    refreshSecurityAndSyncStatus();
    return;
  }
  bootstrapped = true;

  const prefs = loadPreferencesSync();
  waveN2Registry.set(activeHostId, prefs.activeHostId);

  const restoredOutbox = durableOutbox.restoreSync();
  waveN2Registry.set(outboxItems, restoredOutbox);
  disposeOutboxSubscription = durableOutbox.subscribe((items) => {
    waveN2Registry.set(outboxItems, items);
  });

  const hosts = syncPairedHostsFromVault();
  refreshSecurityAndSyncStatus();

  hostLink.setWakeRaceOutboxFlusher(() => {
    durableOutbox.notifyServerContact();
  });

  try {
    disposeWakeRace = hostLink.installForegroundWakeRace(
      (states) => {
        waveN2Registry.set(
          hostStates,
          mergeStatesIntoMap(waveN2Registry.get(hostStates), states),
        );
        syncPairedHostsFromVault();
      },
      {
        onAppHiddenChange: (hidden) => {
          durableOutbox.setHidden(hidden);
        },
        onOutboxFlush: () => {
          durableOutbox.notifyServerContact();
        },
      },
    );
  } catch {
    // Non-fatal if native app-state listener is unavailable in unit test environment
  }

  if (hosts.length > 0) {
    void raceAllHosts();
  }
}

export function teardownWaveN2State(): void {
  disposeWakeRace?.();
  disposeWakeRace = undefined;
  disposeOutboxSubscription?.();
  disposeOutboxSubscription = undefined;
  bootstrapped = false;
}

export async function selectActiveHost(hostId: string | null): Promise<void> {
  waveN2Registry.set(activeHostId, hostId);
  try {
    await updatePreferences({ activeHostId: hostId });
  } catch {
    // Keep in-memory selection even if disk write fails transiently
  }
}

export async function scanLanAndTailnet(
  timeoutMs: number = 1800,
): Promise<ReadonlyArray<DiscoveredHostRecord>> {
  if (waveN2Registry.get(scanning)) {
    return waveN2Registry.get(discoveredHosts);
  }
  waveN2Registry.set(scanning, true);
  waveN2Registry.set(pairingError, null);
  try {
    const found = await hostLink.discoverLanAndTailnet(timeoutMs);
    waveN2Registry.set(discoveredHosts, found);
    return found;
  } catch (err) {
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return waveN2Registry.get(discoveredHosts);
  } finally {
    waveN2Registry.set(scanning, false);
  }
}

export async function previewPair(raw: string): Promise<PairPreviewResult | null> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    waveN2Registry.set(pairingError, "Paste a psionic:// pair link, code, or host URL first.");
    waveN2Registry.set(pairPreview, null);
    return null;
  }
  waveN2Registry.set(pairingBusy, true);
  waveN2Registry.set(pairingError, null);
  try {
    const preview = await hostLink.previewPairInput(trimmed);
    waveN2Registry.set(pairPreview, preview);
    return preview;
  } catch (err) {
    waveN2Registry.set(pairPreview, null);
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return null;
  } finally {
    waveN2Registry.set(pairingBusy, false);
  }
}

export function clearPairPreview(): void {
  waveN2Registry.set(pairPreview, null);
  waveN2Registry.set(pairingError, null);
}

export async function pairWithInput(
  raw: string,
  deviceName?: string,
): Promise<PairedHostSummary | null> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    waveN2Registry.set(pairingError, "Enter a psionic:// pair link, code, or host URL.");
    return null;
  }
  waveN2Registry.set(pairingBusy, true);
  waveN2Registry.set(pairingError, null);
  try {
    const paired = await hostLink.redeemPair(trimmed, deviceName);
    waveN2Registry.set(pairPreview, null);
    syncPairedHostsFromVault();
    await selectActiveHost(paired.hostId);
    void raceAllHosts(paired.hostId);
    durableOutbox.notifyServerContact();
    return paired;
  } catch (err) {
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return null;
  } finally {
    waveN2Registry.set(pairingBusy, false);
  }
}

export async function pairWithTailnetUrl(
  url: string,
  deviceName?: string,
): Promise<PairedHostSummary | null> {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    waveN2Registry.set(pairingError, "Missing host URL for Tailnet pairing.");
    return null;
  }
  waveN2Registry.set(pairingBusy, true);
  waveN2Registry.set(pairingError, null);
  try {
    const result = await hostLink.tryTailnetPair(trimmed, deviceName);
    if (result.host) {
      waveN2Registry.set(pairPreview, null);
      syncPairedHostsFromVault();
      await selectActiveHost(result.host.hostId);
      void raceAllHosts(result.host.hostId);
      durableOutbox.notifyServerContact();
      return result.host;
    }
    const reason = result.refused ?? "Tailnet auto-pairing was refused by the host.";
    waveN2Registry.set(
      pairingError,
      `Auto-pair refused (${reason}). Run 'psi pair' on that computer and paste the link above.`,
    );
    return null;
  } catch (err) {
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return null;
  } finally {
    waveN2Registry.set(pairingBusy, false);
  }
}

export async function raceAllHosts(
  targetHostId?: string,
): Promise<ReadonlyArray<HostRuntimeState>> {
  waveN2Registry.set(racing, true);
  try {
    const states = await hostLink.raceHosts(targetHostId);
    waveN2Registry.set(
      hostStates,
      mergeStatesIntoMap(waveN2Registry.get(hostStates), states),
    );
    syncPairedHostsFromVault();
    if (states.some((s) => s.reachability === "connected")) {
      durableOutbox.notifyServerContact();
    }
    return states;
  } catch (err) {
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return [];
  } finally {
    waveN2Registry.set(racing, false);
  }
}

export async function runConnectionDoctor(hostId: string): Promise<HostDoctorReport | null> {
  waveN2Registry.set(diagnosingHostId, hostId);
  waveN2Registry.set(pairingError, null);
  try {
    const report = await hostLink.diagnoseHost(hostId);
    waveN2Registry.set(doctorReports, {
      ...waveN2Registry.get(doctorReports),
      [hostId]: report,
    });
    return report;
  } catch (err) {
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return null;
  } finally {
    if (waveN2Registry.get(diagnosingHostId) === hostId) {
      waveN2Registry.set(diagnosingHostId, null);
    }
  }
}

export function removeHost(hostId: string): void {
  try {
    hostLink.removePairedHost(hostId);
  } catch (err) {
    waveN2Registry.set(pairingError, toErrorMessage(err));
    return;
  }

  const nextReports = { ...waveN2Registry.get(doctorReports) };
  delete nextReports[hostId];
  waveN2Registry.set(doctorReports, nextReports);

  const remaining = syncPairedHostsFromVault();
  const nextActive = remaining[0]?.hostId ?? null;
  void updatePreferences({ activeHostId: nextActive }).catch(() => undefined);
}

export function flushOutboxNow(): void {
  durableOutbox.notifyServerContact();
}
