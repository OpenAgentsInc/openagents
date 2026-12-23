/**
 * Thin re-export of local Psionic sidecar process hygiene & `(pid, startTimeToken)` verified stop (`#14881`, `#15044`).
 */
export {
  isEphemeralTempPath,
  isStaleOrEphemeralServerBinary,
  probeListeningProcessExecutable,
  resolvePsionicPortIdentityPath,
  stopExistingPsionicOnPort,
  type ListeningProcessInfo,
  type LocalPsionicProcessProbeDeps,
  type StaleServerBinaryAssessment,
  type StaleServerBinaryReason,
  type StopExistingPsionicOnPortOptions
} from "../../runtime/localPsionicProcessControl.ts"
