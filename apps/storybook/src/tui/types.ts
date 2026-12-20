import type { TuiCapturedFrame } from "@openagentsinc/ui"

export const TUI_THEME_PRESETS = [
  "darklit",
  "dark",
  "mono",
  "dark-daltonized",
  "dark-ansi",
  "light",
  "light-daltonized",
  "light-ansi"
] as const

export type TuiThemePresetName = (typeof TUI_THEME_PRESETS)[number]

export type TuiRpcRequest =
  | {
      readonly op: "render"
      readonly sessionId: string
      readonly sceneId: string
      readonly args: Record<string, unknown>
    }
  | {
      readonly op: "key"
      readonly sessionId: string
      readonly sceneId: string
      readonly args: Record<string, unknown>
      readonly key: string
      readonly code: string
      readonly ctrl: boolean
      readonly alt: boolean
      readonly shift: boolean
      readonly meta: boolean
    }
  | {
      readonly op: "rowClick"
      readonly sessionId: string
      readonly sceneId: string
      readonly args: Record<string, unknown>
      readonly row: number
      readonly button: number
    }
  | {
      readonly op: "snapshots"
    }

export type TuiRpcSceneResponse =
  | {
      readonly ok: true
      readonly frame: TuiCapturedFrame
      readonly title?: string | undefined
      readonly interactive?: boolean | undefined
    }
  | {
      readonly ok: false
      readonly error: string
    }

export type TuiRpcSnapshotsResponse =
  | {
      readonly ok: true
      readonly snapshots: Record<string, TuiCapturedFrame>
    }
  | {
      readonly ok: false
      readonly error: string
    }
