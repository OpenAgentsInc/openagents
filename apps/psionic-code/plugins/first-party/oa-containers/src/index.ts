/**
 * First-party `psionic/oa-containers` plugin — Barrel export for container routing,
 * compose service logs, multimodal container images, and VNC workstation bridges.
 */
export {
  CONTAINER_BASH_PREVIEW_HEAD_BYTES,
  CONTAINER_BASH_PREVIEW_TAIL_BYTES,
  CONTAINER_BASH_SPILL_DIR,
  CONTAINER_BASH_SPILL_MAX_BYTES,
  CONTAINER_BASH_SPILL_MAX_LINES,
  DEFAULT_CONTAINER_READ_MAX_BYTES,
  DEFAULT_CONTAINER_READ_MAX_LINES,
  EXPLICIT_CONTAINER_READ_MAX_BYTES,
  EXPLICIT_CONTAINER_READ_MAX_LINES,
  buildContainerBashSpillPreview,
  cleanupContainerBashSpillFiles,
  execInContainer,
  isLikelyReadOnlyContainerBash,
  paginateContainerReadContent,
  resetContainerBashSpillCounter,
  type ContainerBashSpillPreviewResult,
  type ContainerExecFn,
  type ContainerReadPaginationResult,
  type DockerExecResult
} from "./paginationAndSpill.ts"

export {
  runContainerBash,
  runContainerRead,
  wrapWorkspaceToolsForContainer,
  type WrapContainerToolsOptions
} from "./workspaceRouter.ts"

export {
  CONTAINER_LOGS_MAX_CHARS,
  CONTAINER_LOGS_TOOL_NAME,
  READ_IMAGE_MAX_BYTES,
  READ_IMAGE_SUPPORTED_MIME_TYPES,
  READ_IMAGE_TOOL_NAME,
  createContainerLogsTool,
  createContainerReadImageTool,
  detectImageMimeType,
  readImageDimensions,
  runContainerLogs,
  runContainerReadImage,
  type SupportedImageMimeType
} from "./logsAndImages.ts"

export {
  VNC_ACTION_KINDS,
  VNC_ACTION_TOOL_NAME,
  VNC_DEFAULT_SCREENSHOT_PATH,
  VNC_PREVIOUS_SCREENSHOT_PATH,
  VNC_SCREENSHOT_TOOL_NAME,
  buildVncActionDockerArgs,
  buildVncActionSpec,
  buildVncScreenshotDockerArgs,
  createContainerVncActionTool,
  createContainerVncScreenshotTool,
  runContainerVncAction,
  runContainerVncScreenshot,
  type VncActionKind,
  type VncActionSpec
} from "./vncTools.ts"
