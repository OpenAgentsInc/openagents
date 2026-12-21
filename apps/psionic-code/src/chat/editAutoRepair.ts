import { bindEditAutoRepairRuntime } from "@openagentsinc/agent/psionic-engine/turn/editAutoRepair.ts"
import { psionicCodeProviderRuntime } from "./provider.ts"

const boundEditAutoRepair = bindEditAutoRepairRuntime(psionicCodeProviderRuntime)

export const { selectEditAutoRepairEndpoint, attemptPostEditAutoRepair } = boundEditAutoRepair

export * from "@openagentsinc/agent/psionic-engine/turn/editAutoRepair.ts"
