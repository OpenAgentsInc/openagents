// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench Docker/Colima container lifecycle, Step-0 workspace sync & clean snapshot verifier facade).
export {
  detectDockerComposeCommand,
  resolveDockerBinary,
  resolveDockerComposeBinary,
  runStreamingCommand,
  runStreamingCommandEffect,
  type SpawnCommandResult,
  type TBenchCommandRunner
} from "./tbenchCommandAndDockerEnv.ts"

export {
  COMPOSE_LOGS_MAX_CHARS,
  DEFAULT_DOCKER_FOOTPRINT_THRESHOLD_BYTES,
  DEFAULT_DOCKER_RECLAIMABLE_THRESHOLD_BYTES,
  buildComposeCommonArgs,
  buildComposeDownArgs,
  buildComposeLogsArgs,
  buildComposePsArgs,
  buildComposeUpArgs,
  buildHarborBaseComposeYaml,
  buildTBenchComposeEnvVars,
  ensureDockerDiskHeadroom,
  formatDotEnvFile,
  inspectComposeServices,
  parseComposePsOutput,
  parseDockerSizeToBytes,
  readComposeServiceLogs,
  type ComposeInvocationBaseOptions,
  type DockerDiskHeadroomResult,
  type TBenchComposeEnvOptions
} from "./tbenchComposeAndDisk.ts"

export {
  TBenchGpuRequiredError,
  computeDirectoryHash12Effect,
  discoverColimaBootProfile,
  discoverColimaBootProfileEffect,
  discoverDockerSocketCandidates,
  discoverDockerSocketCandidatesEffect,
  ensureTBenchContainerRuntime,
  ensureTBenchTaskImage,
  type DockerSocketCandidate
} from "./tbenchRuntimeDiscoveryAndImages.ts"

export {
  startTBenchTaskContainer,
  stopTBenchContainerSession
} from "./tbenchContainerSession.ts"

export {
  parseCtrfCriteria,
  parseTBenchRewardOutput,
  resolveSeparateVerifierArtifactCopySpec,
  verifyTBenchContainerSession
} from "./tbenchVerification.ts"
