/**
 * Tear Concurrent Model-Based Test (`@anomaly/tear/mbt`, `concurrency: 2`) for
 * Desktop ↔ Mobile LWW delta sync (`mergeLwwRecords`).
 *
 * Harness-only planted bug (`--plant-bug`): `tombstone-resurrection` (strictly
 * inside this test harness, never in shipped code) strips `deletedAt` when
 * syncing from Desktop to Mobile, allowing deleted records to resurrect.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { mergeLwwRecords, type LwwRecord } from "./assistantSyncClient.ts";

const BUG_ID = "tombstone-resurrection";

interface SyncDoc extends LwwRecord {
  readonly id: string;
  readonly updatedAt: number;
  readonly deletedAt?: number | null;
  readonly value: string;
}

type SyncAction =
  | { readonly op: "write"; readonly peer: "desktop" | "mobile"; readonly id: string; readonly value: string }
  | { readonly op: "delete"; readonly peer: "desktop" | "mobile"; readonly id: string; readonly sameTick?: boolean }
  | { readonly op: "syncBoth" };

interface SyncReply {
  readonly op: SyncAction["op"];
  readonly desktopCount: number;
  readonly mobileCount: number;
}

interface SyncSnapshot {
  readonly synced: boolean;
  readonly converged: boolean;
  readonly duplicateIdCount: number;
  readonly resurrectedDeleteCount: number;
  readonly unsortedCount: number;
}

interface ModelState {
  step: number;
}

class AssistantSyncMergeHarness {
  private readonly plantBug: boolean;
  private desktop: readonly SyncDoc[] = [];
  private mobile: readonly SyncDoc[] = [];
  private logicalClock = 1_700_000_000_000;
  private synced = true;
  private maxDeletedAtById = new Map<string, number>();

  constructor(plantBug: boolean) {
    this.plantBug = plantBug;
  }

  private getPeer(peer: "desktop" | "mobile"): readonly SyncDoc[] {
    return peer === "desktop" ? this.desktop : this.mobile;
  }

  private setPeer(peer: "desktop" | "mobile", next: readonly SyncDoc[]): void {
    if (peer === "desktop") this.desktop = next;
    else this.mobile = next;
  }

  observe(): SyncSnapshot {
    let duplicateIdCount = 0;
    let unsortedCount = 0;
    for (const list of [this.desktop, this.mobile]) {
      const seen = new Set<string>();
      for (let i = 0; i < list.length; i += 1) {
        const rec = list[i]!;
        if (seen.has(rec.id)) duplicateIdCount += 1;
        seen.add(rec.id);
        if (i > 0 && list[i - 1]!.updatedAt > rec.updatedAt) {
          unsortedCount += 1;
        }
      }
    }

    let resurrectedDeleteCount = 0;
    if (this.synced) {
      for (const list of [this.desktop, this.mobile]) {
        for (const rec of list) {
          const delAt = this.maxDeletedAtById.get(rec.id);
          if (delAt !== undefined && rec.updatedAt <= delAt && !rec.deletedAt) {
            resurrectedDeleteCount += 1;
          }
        }
      }
    }

    const converged = !this.synced || JSON.stringify(this.desktop) === JSON.stringify(this.mobile);
    return {
      synced: this.synced,
      converged,
      duplicateIdCount,
      resurrectedDeleteCount,
      unsortedCount,
    };
  }

  act(action: SyncAction): SyncReply {
    switch (action.op) {
      case "write": {
        this.logicalClock += 100;
        const rec: SyncDoc = {
          id: action.id,
          updatedAt: this.logicalClock,
          value: `${action.peer}:${action.value}:${this.logicalClock}`,
        };
        const current = this.getPeer(action.peer);
        this.setPeer(action.peer, mergeLwwRecords(current, [rec]).merged);
        this.synced = false;
        break;
      }
      case "delete": {
        const current = this.getPeer(action.peer);
        const existing = current.find((r) => r.id === action.id);
        const ts =
          action.sameTick && existing ? existing.updatedAt : (this.logicalClock += 100);
        const tombstone: SyncDoc = {
          id: action.id,
          updatedAt: ts,
          deletedAt: ts,
          value: existing?.value ?? "",
        };
        const prevMax = this.maxDeletedAtById.get(action.id) ?? 0;
        if (ts > prevMax) this.maxDeletedAtById.set(action.id, ts);
        this.setPeer(action.peer, mergeLwwRecords(current, [tombstone]).merged);
        this.synced = false;
        break;
      }
      case "syncBoth": {
        const desktopPayload: readonly SyncDoc[] = this.plantBug
          ? this.desktop.map((r) => ({ id: r.id, updatedAt: r.updatedAt, value: r.value }))
          : this.desktop;
        const mergedMobile = mergeLwwRecords(this.mobile, desktopPayload).merged;
        const mergedDesktop = mergeLwwRecords(this.desktop, mergedMobile).merged;
        this.mobile = mergedMobile;
        this.desktop = mergedDesktop;
        this.synced = true;
        break;
      }
    }
    return {
      op: action.op,
      desktopCount: this.desktop.length,
      mobileCount: this.mobile.length,
    };
  }
}

const syncHost = host<AssistantSyncMergeHarness, SyncAction, SyncReply, SyncSnapshot>({
  open: (ctx) => new AssistantSyncMergeHarness(ctx.bug === BUG_ID),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe(),
});

export default test<SyncAction, ModelState, { sync: typeof syncHost }>({
  id: "assistant-sync-lww-convergence",
  description:
    "Desktop <-> Mobile LWW delta sync convergence, tombstone propagation on timestamp ties, and duplicate-free ordering",
  bug: BUG_ID,
  maxSteps: 18,
  concurrency: 2,
  hosts: { sync: syncHost },

  state: () => ({ step: 0 }),

  choices(): Choice<SyncAction>[] {
    return [
      choice({ op: "write", peer: "desktop", id: "mem-1", value: "vA" }, 3),
      choice({ op: "write", peer: "mobile", id: "mem-1", value: "vB" }, 3),
      choice({ op: "write", peer: "desktop", id: "mem-2", value: "vC" }, 2),
      choice({ op: "delete", peer: "desktop", id: "mem-1", sameTick: true }, 3),
      choice({ op: "delete", peer: "mobile", id: "mem-2", sameTick: false }, 2),
      choice({ op: "syncBoth" }, 4),
    ];
  },

  act(w, action) {
    w.state.step += 1;
    w.hosts.sync.send(action);
  },

  check(w) {
    const snap = w.snapshots.sync;
    assert(snap.converged, "desktop-and-mobile-converge-after-sync");
    expect(snap.duplicateIdCount, "zero-duplicate-record-ids").toEqual(0);
    expect(snap.resurrectedDeleteCount, "deleted-tombstones-never-resurrect").toEqual(0);
    expect(snap.unsortedCount, "merged-records-monotonically-sorted").toEqual(0);
  },
});
