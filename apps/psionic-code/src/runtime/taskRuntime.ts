/**
 * Re-exports the canonical Effect v4 `TaskRuntime` & `TaskRuntimeService`
 * (`FiberMap` + `PubSub` + `Scope` + 45s interactive-prompt watchdog) from
 * `@openagentsinc/agent/psionic-engine` (`#14899` Slice 1).
 */
export {
  DEFAULT_INTERACTIVE_PROMPT_STALL_MS,
  TaskRuntime,
  TaskRuntimeDefaultLayer,
  TaskRuntimeNode,
  TaskRuntimeService,
  formatTaskNotification,
  formatTaskNotificationsBlock,
  isProcessAlive,
  isProcessGroupAlive,
  isProcessOrGroupAlive,
  looksLikeInteractiveShellPrompt,
  makeTaskRuntimeLayer,
  resolveDefaultTasksDir,
  sendProcessGroupSignal,
  terminateProcessGroup,
  terminateProcessGroupEffect,
  type AttachPromotedBashInput,
  type AttachedPromotedBashHandle,
  type BackgroundTaskKind,
  type BackgroundTaskStatus,
  type ForegroundTaskHandle,
  type LaunchLocalBashInput,
  type LocalAgentTaskState,
  type LocalBashTaskState,
  type LocalWorkflowTaskState,
  type McpTaskState,
  type PromotedForegroundTaskResult,
  type StopTaskResult,
  type SystemOneReviewTaskState,
  type TaskNotification,
  type TaskNotificationStatus,
  type TaskOutputDelta,
  type TaskRuntimeOptions,
  type TaskState
} from "@openagentsinc/agent/psionic-engine/index.ts"
