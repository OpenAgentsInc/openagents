import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  UI_CMD_SCHEMA_ID,
  applyUiCmdProgram,
  compileDeterministicUiJarvisProgram,
  hashUiSceneSnapshot,
  normalizeUiJarvisUtterance,
  undoUiCmdProgram,
  type UiSceneSnapshot
} from "../src/psionic-engine/ui-jarvis/index.ts"
import { planUiCommandWithDragoon } from "../src/psionic-engine/zeratul/dragoonClient.ts"

function makeTestScene(surface: "desktop_3d" | "tui" | "mobile_3d" = "desktop_3d"): UiSceneSnapshot {
  return {
    surface,
    capabilities:
      surface === "tui"
        ? ["panes", "voice", "theme_color", "doc_crud"]
        : [
            "panes",
            "voice",
            "hand_tracking",
            "theme_color",
            "floor_dock_3d",
            "browser_pane",
            "doc_crud",
            "3d_mesh_spawn"
          ],
    config: {
      voice_enabled: { value: false, locked: false, type: "boolean" },
      hand_tracking: { value: false, locked: false, type: "boolean" },
      theme_accent: { value: "ice", locked: false, type: "enum", options: ["ice", "pink", "amber"] },
      permission_mode_default: { value: "bypassPermissions", locked: true, type: "string" }
    },
    panes: [
      { id: "p1", idx: 0, kind: "chat", title: "Zeratul", zone: "center", state: "normal", focused: true },
      { id: "p2", idx: 1, kind: "editor", title: "a.ts", zone: "center", state: "normal", focused: false },
      { id: "p3", idx: 2, kind: "model_3d", title: "PQ4A", zone: "right", state: "normal", focused: false, content_summary: "showing the model" },
      { id: "p4", idx: 3, kind: "editor", title: "b.ts", zone: "center", state: "normal", focused: false },
      { id: "p5", idx: 4, kind: "terminal", title: "zsh", zone: "bottom", state: "normal", focused: false },
      { id: "p6", idx: 5, kind: "doc", title: "Design Doc", zone: "right", state: "normal", focused: false, dirty: true }
    ],
    floor_objects: []
  }
}

describe("uiJarvis oa.ui.cmd.v1 PBT & core scenarios (#15092)", () => {
  propTest(
    "ASR wake-word normalization maps ZeroTool / Zera tool variants to Zeratul",
    property(
      gen.constantFrom("ZeroTool", "zero tool", "Zera tool", "Zeratool", "Sarah tool", "Xera tool"),
      gen.constantFrom("do voice", "make it pink", "what can I configure?"),
      (wake, cmd) => {
        const norm = normalizeUiJarvisUtterance(`${wake}, ${cmd}`)
        expect(norm.startsWith("Zeratul,")).toBe(true)
      }
    )
  )

  propTest(
    "every valid mutating batch (nth 1..8) round-trips cleanly via undoUiCmdProgram",
    property(
      gen.int({ min: 1, max: 8 }),
      gen.int({ min: 0, max: 7 }),
      gen.constantFrom("left" as const, "right" as const, "bottom" as const),
      (nth, rawOff, zone) => {
        const offset = rawOff % nth
        const scene = makeTestScene("desktop_3d")
        const beforeHash = hashUiSceneSnapshot(scene)
        const outcome = applyUiCmdProgram(scene, {
          schema: UI_CMD_SCHEMA_ID,
          ops: [
            {
              op: "pane.batch",
              select: { every_nth: nth, offset },
              actions: [
                { op: "pane.move", zone },
                { op: "pane.minimize", style: { mode: "icon" } }
              ]
            }
          ]
        })
        expect(outcome.ok).toBe(true)
        expect(outcome.undo).toBeDefined()
        const restored = undoUiCmdProgram(outcome.scene, outcome.undo!)
        expect(restored.ok).toBe(true)
        expect(hashUiSceneSnapshot(restored.scene)).toBe(beforeHash)
      }
    )
  )

  it("executes all 5 product scenarios & coding passthrough accurately", async () => {
    const scene = makeTestScene("desktop_3d")

    // Scenario 1: "Do voice, turn on hand tracking, make it pink."
    const p1 = compileDeterministicUiJarvisProgram(
      "Do voice, turn on hand tracking, make it pink.",
      scene
    )
    const r1 = applyUiCmdProgram(scene, p1)
    expect(r1.ok).toBe(true)
    expect(r1.scene.config["voice_enabled"]?.value).toBe(true)
    expect(r1.scene.config["hand_tracking"]?.value).toBe(true)
    expect(r1.scene.config["theme_accent"]?.value).toBe("pink")

    // Scenario 2: Locked base config & honest self-explanation
    const rLocked = applyUiCmdProgram(
      r1.scene,
      compileDeterministicUiJarvisProgram("change permission_mode_default to ask", r1.scene)
    )
    expect(rLocked.ok).toBe(false)
    expect(rLocked.refusal).toEqual({
      kind: "LockedConfig",
      key: "permission_mode_default",
      configurable_keys: ["voice_enabled", "hand_tracking", "theme_accent"]
    })

    // Scenario 3: "Grab every third pane and move it to the left and minimize it."
    const r3 = applyUiCmdProgram(
      r1.scene,
      compileDeterministicUiJarvisProgram(
        "Grab every third pane and move it to the left and minimize it.",
        r1.scene
      )
    )
    expect(r3.ok).toBe(true)
    expect(r3.scene.panes[2]?.zone).toBe("left")
    expect(r3.scene.panes[2]?.state).toBe("minimized_icon")
    expect(r3.scene.panes[5]?.zone).toBe("left")
    expect(r3.scene.panes[5]?.state).toBe("minimized_icon")

    // Scenario 4: Semantic target + destructive chain requires confirmation first, then succeeds
    const chainProg = compileDeterministicUiJarvisProgram(
      "Blow up the pane that is showing the model. Delete that document. Make a new one.",
      scene
    )
    const r4Unconf = applyUiCmdProgram(scene, chainProg)
    expect(r4Unconf.ok).toBe(false)
    expect(r4Unconf.refusal?.kind).toBe("RequiresConfirmation")
    const r4Conf = applyUiCmdProgram(scene, { ...chainProg, confirmation_token: "usr_ok" })
    expect(r4Conf.ok).toBe(true)
    expect(r4Conf.scene.panes.find((p) => p.id === "p3")?.state).toBe("maximized")
    expect(r4Conf.scene.panes.some((p) => p.id === "p6")).toBe(false)
    expect(r4Conf.scene.panes.some((p) => p.kind === "doc" && p.title === "Untitled Doc")).toBe(true)

    // Scenario 5: 3D floor-grid dog minimize + TUI graceful refusal
    const p5 = compileDeterministicUiJarvisProgram(
      "Open up a new file for me. Open up a browser pane. Minimize it as a 3D model of a dog on the floor grid.",
      scene
    )
    const r5 = applyUiCmdProgram(scene, p5)
    expect(r5.ok).toBe(true)
    expect(r5.scene.floor_objects.length).toBe(1)
    expect(r5.scene.floor_objects[0]?.mesh_id).toBe("dog")

    const tuiScene = makeTestScene("tui")
    const rTui = applyUiCmdProgram(
      tuiScene,
      compileDeterministicUiJarvisProgram(
        "Minimize Zeratul as a 3D model of a dog on the floor grid",
        tuiScene
      )
    )
    expect(rTui.ok).toBe(false)
    expect(rTui.refusal?.kind).toBe("UnsupportedOnSurface")

    // Hard negative coding prompt -> passthrough_to_agent
    const pNeg = compileDeterministicUiJarvisProgram(
      "refactor the grid floor css in PureGpuSceneShaders.ts and run vitest",
      scene
    )
    expect(pNeg.ops).toEqual([{ op: "passthrough_to_agent", reason: "coding_or_repo_task" }])

    // Dragoon /v1/dragoon/ui-cmd client wire verification
    const dgRes = await planUiCommandWithDragoon({
      surface: "desktop_3d",
      utterance: "make it pink",
      normalizedUtterance: "make it pink",
      sceneText: "surface=desktop_3d",
      baseUrl: "http://127.0.0.1:8095",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            program: {
              schema: "oa.ui.cmd.v1",
              ops: [{ op: "config.set", key: "theme_accent", value: "pink" }]
            },
            tokPerSec: 185.4
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    })
    expect(dgRes.ok).toBe(true)
    expect(dgRes.tokPerSec).toBe(185.4)
  })
})
