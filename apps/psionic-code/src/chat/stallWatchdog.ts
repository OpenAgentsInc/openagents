import { bindStallWatchdogRuntime } from "@openagentsinc/agent/psionic-engine/turn/stallWatchdog.ts"
import { psionicCodeProviderRuntime } from "./provider.ts"

const boundStallWatchdog = bindStallWatchdogRuntime(psionicCodeProviderRuntime)

export const { StallWatchdog } = boundStallWatchdog
export type StallWatchdog = InstanceType<typeof boundStallWatchdog.StallWatchdog>

export * from "@openagentsinc/agent/psionic-engine/turn/stallWatchdog.ts"
