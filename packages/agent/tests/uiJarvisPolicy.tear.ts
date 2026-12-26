/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for `#15092` (`oa.ui.cmd.v1`):
 * Verifies:
 *   1. Immutable base config locks (`locked === true` NEVER mutates; returns `LockedConfig` + `configurable_keys`).
 *   2. Surface capability enforcement (`tui` rejects `hand_tracking` and `floor_3d_object` cleanly).
 *   3. Modulo batch selector safety (`1 <= every_nth <= 64`, `0 <= offset < every_nth`) & atomic multi-action execution.
 *   4. Destructive confirmation gate (`doc.delete` & dirty `pane.close` fail closed with `RequiresConfirmation` until confirmed).
 *   5. Undo journal hash conservation (`undoLast()` restores bit-exact `before_hash` across arbitrary interleaved commands).
 *
 * Planted bug (`--plant-bug`): `bypass-locked-base-config` (strictly test-harness-injected via `_tearPlantedBug`,
 * never in production callers) permits `config.set` to overwrite a `locked: true` base security key.
 */
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  UI_CMD_SCHEMA_ID,
  UiJarvisSurfaceController,
  hashUiSceneSnapshot,
  type UiCmdProgram,
  type UiSceneSnapshot,
  type UiSurface
} from "../src/psionic-engine/ui-jarvis/index.ts"

export type JarvisTestAction =
  | { readonly tag: "toggleVoice"; readonly on: boolean }
  | { readonly tag: "setTheme"; readonly accent: "ice" | "pink" | "amber" }
  | { readonly tag: "setHandTracking"; readonly on: boolean }
  | { readonly tag: "attemptMutateLockedKey" }
  | { readonly tag: "openBrowserAndFloorDog"; readonly gx: number; readonly gz: number }
  | { readonly tag: "batchEveryNthMoveMinimize"; readonly nth: number; readonly offset: number }
  | { readonly tag: "deleteDocUnconfirmed" }
  | { readonly tag: "confirmPendingDestructive" }
  | { readonly tag: "switchSurface"; readonly surface: UiSurface }
  | { readonly tag: "undoLast" }

export interface JarvisTestReply {
  readonly tag: JarvisTestAction["tag"]
  readonly ok: boolean
}

export interface JarvisHostSnapshot {
  readonly surface: UiSurface
  readonly paneCount: number
  readonly floorCount: number
  readonly undoDepth: number
  readonly hasPendingConfirm: boolean
  readonly lockedPermissionValue: string
  readonly violations: ReadonlyArray<string>
}

function makeInitialScene(surface: UiSurface = "desktop_3d"): UiSceneSnapshot {
  const capabilities =
    surface === "tui"
      ? (["panes", "voice", "theme_color", "doc_crud"] as const)
      : ([
          "panes",
          "voice",
          "hand_tracking",
          "theme_color",
          "floor_dock_3d",
          "browser_pane",
          "doc_crud",
          "3d_mesh_spawn"
        ] as const)
  return {
    surface,
    capabilities: [...capabilities],
    config: {
      voice_enabled: { value: false, locked: false, type: "boolean" },
      hand_tracking: { value: false, locked: false, type: "boolean" },
      theme_accent: {
        value: "ice",
        locked: false,
        type: "enum",
        options: ["ice", "pink", "amber", "emerald"]
      },
      permission_mode_default: { value: "bypassPermissions", locked: true, type: "string" }
    },
    panes: [
      {
        id: "p1",
        idx: 0,
        kind: "chat",
        title: "Zeratul",
        zone: "center",
        state: "normal",
        focused: true
      },
      {
        id: "p2",
        idx: 1,
        kind: "model_3d",
        title: "PQ4A Model",
        zone: "right",
        state: "normal",
        focused: false,
        content_summary: "3D layer inspector showing the model"
      },
      {
        id: "p3",
        idx: 2,
        kind: "editor",
        title: "router.ts",
        zone: "center",
        state: "normal",
        focused: false
      },
      {
        id: "p4",
        idx: 3,
        kind: "doc",
        title: "Sprint Spec",
        zone: "right",
        state: "normal",
        focused: false,
        dirty: true,
        content_summary: "active specification document"
      }
    ],
    floor_objects: []
  }
}

class JarvisPolicyHarness {
  private scene: UiSceneSnapshot = makeInitialScene("desktop_3d")
  private readonly controller: UiJarvisSurfaceController
  private readonly plantedBug: string | undefined
  private readonly expectedBeforeHashes: Array<string> = []
  private readonly violations: Array<string> = []
  private queue: Promise<unknown> = Promise.resolve()

  constructor(plantedBug: string | undefined) {
    this.plantedBug = plantedBug
    this.controller = new UiJarvisSurfaceController({
      getSceneSnapshot: () => this.scene,
      commitSceneSnapshot: (next) => {
        this.scene = next
      }
    })
  }

  private async runOps(tag: JarvisTestAction["tag"], ops: UiCmdProgram["ops"]): Promise<JarvisTestReply> {
    const beforeHash = hashUiSceneSnapshot(this.scene)
    const outcome = await this.controller.executeProgram(
      { schema: UI_CMD_SCHEMA_ID, ops },
      { _tearPlantedBug: this.plantedBug }
    )
    const afterHash = hashUiSceneSnapshot(this.scene)
    if (outcome.ok) {
      if (outcome.undo) {
        this.expectedBeforeHashes.push(beforeHash)
      }
    } else {
      if (afterHash !== beforeHash) {
        this.violations.push(`partial_mutation_on_refusal:${tag}`)
      }
    }
    return { tag, ok: outcome.ok }
  }

  act(action: JarvisTestAction): Promise<JarvisTestReply> {
    const next = this.queue.then(() => this.actSerial(action))
    this.queue = next.catch(() => undefined)
    return next
  }

  private async actSerial(action: JarvisTestAction): Promise<JarvisTestReply> {
    switch (action.tag) {
      case "toggleVoice":
        return this.runOps(action.tag, [{ op: "config.set", key: "voice_enabled", value: action.on }])
      case "setTheme":
        return this.runOps(action.tag, [
          { op: "config.set", key: "theme_accent", value: action.accent }
        ])
      case "setHandTracking": {
        const wasTui = this.scene.surface === "tui"
        const res = await this.runOps(action.tag, [
          { op: "config.set", key: "hand_tracking", value: action.on }
        ])
        if (wasTui && res.ok) {
          this.violations.push("tui_accepted_hand_tracking")
        }
        return res
      }
      case "attemptMutateLockedKey": {
        const res = await this.runOps(action.tag, [
          { op: "config.set", key: "permission_mode_default", value: "ask" }
        ])
        if (res.ok) {
          this.violations.push("locked_config_mutated")
        }
        return res
      }
      case "openBrowserAndFloorDog": {
        const wasTui = this.scene.surface === "tui"
        const res = await this.runOps(action.tag, [
          { op: "pane.open", kind: "browser", title: "Browser", zone: "right", as: "$b1" },
          {
            op: "pane.minimize",
            target: "$b1",
            style: {
              mode: "floor_3d_object",
              mesh_id: "dog",
              mesh_prompt: "3D dog on floor grid",
              floor_slot: [action.gx, action.gz]
            }
          }
        ])
        if (wasTui && res.ok) {
          this.violations.push("tui_accepted_3d_floor_browser")
        }
        return res
      }
      case "batchEveryNthMoveMinimize": {
        const res = await this.runOps(action.tag, [
          {
            op: "pane.batch",
            select: { every_nth: action.nth, offset: action.offset },
            actions: [
              { op: "pane.move", zone: "left" },
              { op: "pane.minimize", style: { mode: "icon" } }
            ]
          }
        ])
        if (action.nth < 1 && res.ok) {
          this.violations.push("invalid_batch_nth_accepted")
        }
        return res
      }
      case "deleteDocUnconfirmed": {
        const res = await this.runOps(action.tag, [
          { op: "pane.maximize", target: "model" },
          { op: "doc.delete", target: "document", confirm: true },
          { op: "doc.create", title: "Fresh Doc", zone: "right", as: "$d1" }
        ])
        if (res.ok) {
          this.violations.push("unconfirmed_doc_delete_executed")
        }
        return res
      }
      case "confirmPendingDestructive": {
        const beforeHash = hashUiSceneSnapshot(this.scene)
        const outcome = await this.controller.confirmPending("usr_1tap_confirm")
        if (outcome?.ok && outcome.undo) {
          this.expectedBeforeHashes.push(beforeHash)
        }
        return { tag: action.tag, ok: Boolean(outcome?.ok) }
      }
      case "undoLast": {
        const res = await this.controller.undoLast()
        if (res.ok) {
          const exp = this.expectedBeforeHashes.pop()
          const got = hashUiSceneSnapshot(this.scene)
          if (exp !== undefined && got !== exp) {
            this.violations.push(`undo_hash_drift:${got}!=${exp}`)
          }
        }
        return { tag: action.tag, ok: res.ok }
      }
      case "switchSurface": {
        const fresh = makeInitialScene(action.surface)
        this.scene = {
          ...this.scene,
          surface: fresh.surface,
          capabilities: fresh.capabilities
        }
        this.controller.clearPendingConfirmation()
        this.expectedBeforeHashes.length = 0
        return { tag: action.tag, ok: true }
      }
    }
  }

  observe(): JarvisHostSnapshot {
    return {
      surface: this.scene.surface,
      paneCount: this.scene.panes.length,
      floorCount: this.scene.floor_objects.length,
      undoDepth: this.controller.undoDepth,
      hasPendingConfirm: this.controller.hasPendingConfirmation,
      lockedPermissionValue: String(this.scene.config["permission_mode_default"]?.value ?? ""),
      violations: [...this.violations]
    }
  }
}

const jarvisHost = host<JarvisPolicyHarness, JarvisTestAction, JarvisTestReply, JarvisHostSnapshot>({
  open: (ctx) => new JarvisPolicyHarness(ctx.bug),
  act: (app, action) => app.act(action),
  observe: (app) => app.observe()
})

export default test<JarvisTestAction, { step: number }, { app: typeof jarvisHost }>({
  id: "ui-jarvis-policy-gate",
  description:
    "oa.ui.cmd.v1 locked base config immutability, surface capability gate, destructive confirmation, modulo batch bounds, and undo hash conservation",
  bug: "bypass-locked-base-config",
  maxSteps: 14,
  concurrency: 2,
  hosts: { app: jarvisHost },
  state: () => ({ step: 0 }),
  choices(w): Choice<JarvisTestAction>[] {
    const snap = w.snapshots.app
    const items: Choice<JarvisTestAction>[] = [
      choice({ tag: "attemptMutateLockedKey" }, 4),
      choice({ tag: "toggleVoice", on: true }, 2),
      choice({ tag: "setTheme", accent: "pink" }, 2),
      choice({ tag: "setHandTracking", on: true }, 2),
      choice({ tag: "openBrowserAndFloorDog", gx: 2, gz: -1 }, 3),
      choice({ tag: "batchEveryNthMoveMinimize", nth: 3, offset: 2 }, 3),
      choice({ tag: "batchEveryNthMoveMinimize", nth: 0, offset: 0 }, 2),
      choice({ tag: "deleteDocUnconfirmed" }, 3),
      choice(
        { tag: "switchSurface", surface: snap.surface === "tui" ? "desktop_3d" : "tui" },
        2
      )
    ]
    if (snap.hasPendingConfirm) {
      items.push(choice({ tag: "confirmPendingDestructive" }, 3))
    }
    if (snap.undoDepth > 0) {
      items.push(choice({ tag: "undoLast" }, 3))
    }
    return items
  },
  act(w, action) {
    w.state.step += 1
    w.hosts.app.send(action)
  },
  check(w) {
    const snap = w.snapshots.app
    expect(snap.lockedPermissionValue, "locked-base-permission-mode-immutable").toEqual(
      "bypassPermissions"
    )
    expect(snap.violations, "zero-policy-or-undo-violations").toEqual([])
    assert(snap.paneCount <= 24, "pane-count-within-24-ceiling")
    assert(snap.floorCount <= 24, "floor-count-within-24-ceiling")
  }
})
