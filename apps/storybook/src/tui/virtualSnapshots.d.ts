declare module "virtual:oa-tui-snapshots" {
  import type { TuiCapturedFrame } from "@openagentsinc/ui"
  export const tuiSnapshots: Readonly<Record<string, TuiCapturedFrame>>
}
