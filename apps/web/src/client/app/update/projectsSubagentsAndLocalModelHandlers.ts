import type { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import type {
  PatchProjectRequest,
  ProjectVisibility,
  UpsertProjectRequest
} from "@openagentsinc/shared/teams-projects.ts"
import { normalizeRepoSlug } from "../teamsProjectsState.ts"
import {
  DEFAULT_CLOUD_MODEL_ID,
  isAgentQModel,
  isLocalAgentQReady,
  isPsionicQwen4Model,
  syncAvailableModelsWithLocalSnapshot,
} from "../helpers.ts"
import {
  clampRightPaneWidthPx,
  postNativeMessage,
  syncDesktopIdePreferences,
} from "../bridge.ts"
import { isAppQwen4InferenceVizEligible } from "../qwen4VizHelpers.ts"
import {
  fetchAppJobDetailCmd,
  fetchAppProjectWorkspaceCmd,
  fetchAppSubagentDetailCmd,
  fetchAppTeamsProjectsCmd,
  LoadAppConversation,
  runAppProjectMutationCmd,
  runLocalModelActionCmd,
  scheduleAppToastDismissCmd,
  sendAppCoordinatorMessageCmd,
  sendAppSubagentMessageCmd,
  SetAppConversation,
  spawnAppProjectThreadCmd,
  stopAppJobCmd,
  stopAppSubagentCmd
} from "../commands.ts"
import {
  scrollJobPaneToBottom,
  scrollSubagentPaneToBottom,
  stashForegroundIfBusy,
  syncSubagentsOntoMessages,
  upsertAppBackgroundJobDetail,
  upsertAppSubagentDetail,
  upsertAppSubagentSnapshot
} from "../subagentsAndJobsReducer.ts"
import { defineAppUpdateHandlers } from "./types.ts"

export const projectsSubagentsAndLocalModelHandlers = defineAppUpdateHandlers({
    TpCancelledProjectForm: ($) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          projectFormMode: "none" as const,
          projectEditingId: null,
          error: null
        }
      }),

    TpProjectDraftChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "name" ? { projectDraftName: value } : {}),
          ...(field === "goal" ? { projectDraftGoal: value } : {}),
          ...(field === "description" ? { projectDraftDescription: value } : {}),
          ...(field === "instructions" ? { projectDraftInstructions: value } : {}),
          ...(field === "repoInput" ? { projectRepoInput: value } : {}),
          ...(field === "visibility" ? { projectDraftVisibility: value } : {})
        }
      }),

    TpProjectPinnedToggled: ($, { checked }) =>
      $.evolve({ tp: { ...$.model.tp, projectDraftPinned: checked } }),

    TpProjectAdvancedToggled: ($, { open }) =>
      $.evolve({ tp: { ...$.model.tp, projectAdvancedOpen: open } }),

    TpProjectRepoAdded: ($, { slug }) => {
      const raw = slug ?? $.model.tp.projectRepoInput
      const normalized = normalizeRepoSlug(raw)
      if (!normalized) {
        return $.evolve({
          tp: { ...$.model.tp, error: "Enter a GitHub repo like owner/repo." }
        })
      }
      if ($.model.tp.projectDraftRepos.includes(normalized)) {
        return $.evolve({ tp: { ...$.model.tp, projectRepoInput: "", error: null } })
      }
      return $.evolve({
        tp: {
          ...$.model.tp,
          projectDraftRepos: [...$.model.tp.projectDraftRepos, normalized],
          projectRepoInput: "",
          error: null
        }
      })
    },

    TpProjectRepoRemoved: ($, { slug }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          projectDraftRepos: $.model.tp.projectDraftRepos.filter((r) => r !== slug)
        }
      }),

    TpSavedProject: ($) => {
      const name = $.model.tp.projectDraftName.trim()
      if (name.length === 0 || $.model.tp.busy) return $.model
      const editingId =
        $.model.tp.projectFormMode === "edit"
          ? $.model.tp.projectEditingId
          : $.model.tp.activeProjectId
      const reposPayload: ReadonlyArray<EnvironmentRepo> = $.model.tp.projectDraftRepos.map(
        (slug) => ({ slug })
      )
      const rawVisibility = $.model.tp.projectDraftVisibility
      const visibility: ProjectVisibility =
        rawVisibility === "private" || rawVisibility === "public" || rawVisibility === "team"
          ? rawVisibility
          : "team"
      const method = editingId ? ("PATCH" as const) : ("POST" as const)
      const path = editingId
        ? `/api/projects/${encodeURIComponent(editingId)}`
        : "/api/projects"
      const commonFields = {
        name,
        goal: $.model.tp.projectDraftGoal.trim(),
        description: $.model.tp.projectDraftDescription.trim(),
        instructions: $.model.tp.projectDraftInstructions.trim(),
        repos: reposPayload,
        githubRepo: reposPayload[0]?.slug ?? "",
        visibility,
        pinned: $.model.tp.projectDraftPinned
      }
      const body: UpsertProjectRequest | PatchProjectRequest = editingId
        ? ({ ...commonFields } satisfies PatchProjectRequest)
        : ({ ...commonFields, teamId: $.model.tp.activeTeamId } satisfies UpsertProjectRequest)
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppProjectMutationCmd.make({
          method,
          path,
          bodyJson: JSON.stringify(body),
          successNotice: editingId ? `Saved "${name}".` : `Created project "${name}".`,
          openReturnedProject: !editingId,
          closedProject: false
        })
      )
    },

    TpToggledArchiveProject: ($, { archived, projectId }) => {
      if ($.model.tp.busy) return $.model
      const body: PatchProjectRequest = { archived }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppProjectMutationCmd.make({
          method: "PATCH",
          path: `/api/projects/${encodeURIComponent(projectId)}`,
          bodyJson: JSON.stringify(body),
          successNotice: archived ? "Project archived." : "Project restored.",
          openReturnedProject: false,
          closedProject: archived && $.model.tp.activeProjectId === projectId
        })
      )
    },

    TpDeletedProject: ($, { projectId }) => {
      if ($.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(
        runAppProjectMutationCmd.make({
          method: "DELETE",
          path: `/api/projects/${encodeURIComponent(projectId)}`,
          bodyJson: "",
          successNotice: "Project deleted.",
          openReturnedProject: false,
          closedProject: $.model.tp.activeProjectId === projectId
        })
      )
    },

    TpProjectMutationSettled: ($, msg) => {
      if (!msg.ok) {
        return $.evolve({
          tp: { ...$.model.tp, busy: false, error: msg.error, notice: null }
        })
      }
      const nextActiveProjectId = msg.closedProject
        ? null
        : msg.openProjectId ?? $.model.tp.activeProjectId
      const cmds = [
        fetchAppTeamsProjectsCmd.make({
          teamId: $.model.tp.activeTeamId,
          initialAutoPick: false
        }),
        ...(nextActiveProjectId
          ? [fetchAppProjectWorkspaceCmd.make({ projectId: nextActiveProjectId })]
          : [])
      ]
      return $.evolve({
        activeView: "chat" as const,
        tp: {
          ...$.model.tp,
          busy: false,
          error: null,
          notice: msg.notice,
          projectFormMode: "none" as const,
          projectEditingId: nextActiveProjectId,
          activeProjectId: nextActiveProjectId,
          ...(msg.closedProject ? { workspace: null } : {})
        }
      }).run(...cmds)
    },

    TpWorkspaceTabSelected: ($, { tab }) => {
      const proj = $.model.tp.workspace?.project ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          workspaceTab: tab,
          error: null,
          notice: null,
          ...(tab === "settings" && proj
            ? {
                projectEditingId: proj.id,
                projectDraftName: proj.name,
                projectDraftGoal: proj.goal,
                projectDraftDescription: proj.description,
                projectDraftInstructions: proj.instructions,
                projectDraftRepos: [...proj.repos],
                projectRepoInput: "",
                projectDraftVisibility: proj.visibility,
                projectDraftPinned: proj.pinned
              }
            : {})
        }
      })
    },

    TpRefreshedProjectWorkspace: ($) => {
      const pid = $.model.tp.activeProjectId
      if (!pid) return $.model
      return $.evolve({
        tp: { ...$.model.tp, workspaceLoading: true, error: null }
      }).run(fetchAppProjectWorkspaceCmd.make({ projectId: pid }))
    },

    TpProjectWorkspaceLoaded: ($, { error, workspace }) => {
      const proj = workspace?.project ?? null
      return $.evolve({
        tp: {
          ...$.model.tp,
          workspaceLoading: false,
          ...(workspace ? { workspace } : {}),
          ...(error ? { error } : {}),
          ...(proj
            ? {
                projectEditingId: proj.id,
                projectDraftName: proj.name,
                projectDraftGoal: proj.goal,
                projectDraftDescription: proj.description,
                projectDraftInstructions: proj.instructions,
                projectDraftRepos: [...proj.repos],
                projectDraftVisibility: proj.visibility,
                projectDraftPinned: proj.pinned
              }
            : {})
        }
      })
    },

    TpCoordinatorDraftChanged: ($, { value }) =>
      $.evolve({ tp: { ...$.model.tp, coordinatorDraft: value } }),

    TpSentCoordinatorMessage: ($) => {
      const pid = $.model.tp.activeProjectId
      const text = $.model.tp.coordinatorDraft.trim()
      if (!pid || text.length === 0 || $.model.tp.busy) return $.model
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(sendAppCoordinatorMessageCmd.make({ projectId: pid, text }))
    },

    TpCoordinatorMessageSettled: ($, msg) => {
      const pid = $.model.tp.activeProjectId
      const tr = $.evolve({
        tp: {
          ...$.model.tp,
          busy: false,
          error: msg.error,
          coordinatorReply: msg.summary,
          ...(msg.ok ? { coordinatorDraft: "" } : {})
        }
      })
      return msg.ok && pid
        ? tr.run(fetchAppProjectWorkspaceCmd.make({ projectId: pid }))
        : tr
    },

    TpThreadDraftChanged: ($, { field, value }) =>
      $.evolve({
        tp: {
          ...$.model.tp,
          ...(field === "title" ? { threadDraftTitle: value } : {}),
          ...(field === "prompt" ? { threadDraftPrompt: value } : {})
        }
      }),

    TpThreadFormToggled: ($, { open }) =>
      $.evolve({ tp: { ...$.model.tp, threadFormOpen: open, error: null } }),

    TpSpawnedProjectThread: ($) => {
      const pid = $.model.tp.activeProjectId
      const title = $.model.tp.threadDraftTitle.trim()
      const prompt = $.model.tp.threadDraftPrompt.trim()
      if (!pid || (title.length === 0 && prompt.length === 0) || $.model.tp.busy) {
        return $.model
      }
      return $.evolve({
        tp: { ...$.model.tp, busy: true, error: null, notice: null }
      }).run(spawnAppProjectThreadCmd.make({ projectId: pid, title, prompt }))
    },

    TpSpawnedThreadSettled: ($, msg) => {
      if (!msg.ok) {
        return $.evolve({
          tp: { ...$.model.tp, busy: false, error: msg.error }
        })
      }
      const nextGen = $.model.conversationLoadGen + 1
      const convId = msg.conversationId?.trim() ?? ""
      const pid = $.model.tp.activeProjectId
      if (convId.length > 0) {
        const stashed = stashForegroundIfBusy($.model)
        return $.evolve({
          settingsOpen: false,
          activeView: "chat" as const,
          conversationId: convId,
          activeTurnId: "",
          submitting: false,
          streaming: false,
          lastSyncedSeq: 0,
          loadingConversationId: convId,
          conversationLoadGen: nextGen,
          messages: [],
          backgroundThreads: stashed,
          tp: {
            ...$.model.tp,
            busy: false,
            error: null,
            threadDraftTitle: "",
            threadDraftPrompt: "",
            threadFormOpen: false
          }
        }).run(
          SetAppConversation.make({ conversationId: convId }),
          LoadAppConversation.make({
            accountId: $.model.authAccountId,
            conversationId: convId,
            gen: nextGen
          }),
          ...(pid ? [fetchAppProjectWorkspaceCmd.make({ projectId: pid })] : [])
        )
      }
      const tr = $.evolve({
        tp: {
          ...$.model.tp,
          busy: false,
          error: null,
          notice: "Thread started.",
          threadDraftTitle: "",
          threadDraftPrompt: "",
          threadFormOpen: false
        }
      })
      return pid ? tr.run(fetchAppProjectWorkspaceCmd.make({ projectId: pid })) : tr
    },

    OpenedSubagent: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0) return $.model
      const hasExisting = $.model.subagents.some((s) => s.id === cleanId)
      const nextSubagents = hasExisting
        ? $.model.subagents
        : upsertAppSubagentSnapshot($.model.subagents, {
            id: cleanId,
            parentSessionId: "",
            agent: "general",
            title: "Subagent",
            description: "Loading subagent",
            prompt: "",
            directory: $.model.cwd,
            status: "running",
            startedAtMs: Date.now(),
            endedAtMs: null,
            toolCount: 0,
            currentAction: "Loading",
            waitingPermission: false,
            reply: "",
            errorText: ""
          })
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        chatInfoOpen: true,
        activeSubagentId: cleanId,
        subagents: nextSubagents,
        subagentDraft: ""
      }).run(fetchAppSubagentDetailCmd.make({ subagentId: cleanId }))
    },

    ClosedSubagentPane: ($) =>
      $.model.activeSubagentId !== null || $.model.rightPaneMode === "subagent"
        ? $.evolve({
            activeSubagentId: null,
            ...( $.model.rightPaneMode === "subagent"
              ? { rightPaneMode: "closed" as const }
              : {} )
          })
        : $.model,

    ToggledSubagentPane: ($) => {
      if ($.model.rightPaneMode === "subagent" && $.model.activeSubagentId !== null) {
        return $.evolve({
          activeSubagentId: null,
          rightPaneMode: "closed" as const
        })
      }
      const target =
        ($.model.activeSubagentId !== null
          ? $.model.subagents.find((s) => s.id === $.model.activeSubagentId)
          : undefined) ??
        $.model.subagents.find((s) => s.status === "running") ??
        $.model.subagents[$.model.subagents.length - 1]
      if (!target) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeSubagentId: target.id,
        rightPaneMode: "subagent" as const,
        subagentDraft: ""
      }).run(fetchAppSubagentDetailCmd.make({ subagentId: target.id }))
    },

    ToggledSubagentsStrip: ($) => {
      const runningCount = $.model.subagents.filter((s) => s.status === "running").length
      const currentlyExpanded =
        $.model.subagentsStripExpanded !== null
          ? $.model.subagentsStripExpanded
          : runningCount > 0
      return $.evolve({ subagentsStripExpanded: !currentlyExpanded })
    },

    SubagentDetailLoaded: ($, { subagent }) => {
      if (!subagent) return $.model
      const nextSubagents = upsertAppSubagentDetail($.model.subagents, subagent)
      const nextMessages = syncSubagentsOntoMessages($.model.messages, nextSubagents, Date.now())
      if ($.model.activeSubagentId === subagent.id) {
        scrollSubagentPaneToBottom()
      }
      return $.evolve({
        subagents: nextSubagents,
        messages: nextMessages
      })
    },

    RequestedStopSubagent: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0 || $.model.subagentStoppingId === cleanId) return $.model
      return $.evolve({ subagentStoppingId: cleanId }).run(
        stopAppSubagentCmd.make({ subagentId: cleanId })
      )
    },

    StopSubagentSettled: ($, { id, ok }) => {
      const nextSubagents = ok
        ? $.model.subagents.map((s) =>
            s.id === id
              ? {
                  ...s,
                  status: "stopped" as const,
                  endedAtMs: Date.now(),
                  currentAction: "",
                  waitingPermission: false
                }
              : s
          )
        : $.model.subagents
      return $.evolve({
        subagents: nextSubagents,
        messages: syncSubagentsOntoMessages($.model.messages, nextSubagents, Date.now()),
        subagentStoppingId: $.model.subagentStoppingId === id ? null : $.model.subagentStoppingId
      })
    },

    SubagentDraftChanged: ($, { value }) => $.evolve({ subagentDraft: value }),

    SubmittedSubagentMessage: ($) => {
      const subId = $.model.activeSubagentId
      const text = $.model.subagentDraft.trim()
      if (!subId || text.length === 0 || $.model.subagentSubmitting) return $.model
      return $.evolve({
        subagentDraft: "",
        subagentSubmitting: true
      }).run(sendAppSubagentMessageCmd.make({ subagentId: subId, text }))
    },

    SubagentMessageSettled: ($) => $.evolve({ subagentSubmitting: false }),

    SubagentClockTick: ($, { now }) =>
      $.evolve({
        subagentClockMs: now,
        messages: syncSubagentsOntoMessages($.model.messages, $.model.subagents, now)
      }),

    OpenedJob: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        chatInfoOpen: true,
        activeJobId: cleanId,
        jobLoadingId: cleanId
      }).run(fetchAppJobDetailCmd.make({ jobId: cleanId }))
    },

    ClosedJobPane: ($) =>
      $.model.activeJobId !== null || $.model.rightPaneMode === "jobs"
        ? $.evolve({
            activeJobId: null,
            jobsStripExpanded: null,
            ...($.model.rightPaneMode === "jobs" ? { rightPaneMode: "closed" as const } : {})
          })
        : $.model,

    ToggledJobPane: ($) => {
      if ($.model.rightPaneMode === "jobs" && $.model.activeJobId !== null) {
        return $.evolve({
          activeJobId: null,
          jobsStripExpanded: null,
          rightPaneMode: "closed" as const
        })
      }
      const target =
        ($.model.activeJobId !== null
          ? $.model.jobs.find((j) => j.id === $.model.activeJobId)
          : undefined) ??
        $.model.jobs.find((j) => j.status === "running") ??
        $.model.jobs[0]
      if (!target) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeJobId: target.id,
        rightPaneMode: "jobs" as const,
        jobLoadingId: target.id
      }).run(fetchAppJobDetailCmd.make({ jobId: target.id }))
    },

    ToggledJobsStrip: ($) => {
      const runningCount = $.model.jobs.filter((j) => j.status === "running").length
      const currentlyExpanded =
        $.model.jobsStripExpanded !== null ? $.model.jobsStripExpanded : runningCount > 0
      return $.evolve({ jobsStripExpanded: !currentlyExpanded })
    },

    RefreshedJobDetail: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0) return $.model
      return $.evolve({ jobLoadingId: cleanId }).run(
        fetchAppJobDetailCmd.make({ jobId: cleanId })
      )
    },

    JobDetailLoaded: ($, { job, requestedId }) => {
      const nextLoadingId = $.model.jobLoadingId === requestedId ? null : $.model.jobLoadingId
      if (!job) {
        return nextLoadingId !== $.model.jobLoadingId
          ? $.evolve({ jobLoadingId: nextLoadingId })
          : $.model
      }
      const nextJobs = upsertAppBackgroundJobDetail($.model.jobs, job)
      if ($.model.activeJobId === job.id) {
        scrollJobPaneToBottom()
      }
      return $.evolve({
        jobs: nextJobs,
        jobLoadingId: nextLoadingId,
        ...($.model.jobStoppingId === job.id && job.status !== "running"
          ? { jobStoppingId: null }
          : {})
      })
    },

    RequestedStopJob: ($, { id }) => {
      const cleanId = id.trim()
      if (cleanId.length === 0 || $.model.jobStoppingId === cleanId) return $.model
      return $.evolve({ jobStoppingId: cleanId }).run(stopAppJobCmd.make({ jobId: cleanId }))
    },

    StopJobSettled: ($, { id, ok }) => {
      const nextJobs = ok
        ? $.model.jobs.map((j) =>
            j.id === id
              ? {
                  ...j,
                  status: "stopped" as const,
                  endedAtMs: j.endedAtMs ?? Date.now()
                }
              : j
          )
        : $.model.jobs
      const tr = $.evolve({
        jobs: nextJobs,
        jobStoppingId: $.model.jobStoppingId === id ? null : $.model.jobStoppingId
      })
      return ok && $.model.chatInfoOpen && $.model.activeJobId === id
        ? tr.run(fetchAppJobDetailCmd.make({ jobId: id }))
        : tr
    },

    JobPollTick: ($, { jobId }) => {
      if (!$.model.chatInfoOpen || $.model.activeJobId !== jobId) return $.model
      const current = $.model.jobs.find((j) => j.id === jobId)
      if (!current || current.status !== "running") return $.model
      return $.run(fetchAppJobDetailCmd.make({ jobId }))
    },

    // Electron-only Psionic Local Models update handlers
    LocalModelSnapshotReceived: ($, { snapshot }) => {
      const activeVar = snapshot.variants.find((v) => v.id === snapshot.activeVariantId) ?? null
      const q4Installed = Boolean(snapshot.qwen4?.installed)
      const clearHighlight = isPsionicQwen4Model($.model.selectedModel)
        ? q4Installed
        : Boolean(activeVar?.installed)
      const fallbackToCloud =
        $.model.authState !== "local_only" &&
        isAgentQModel($.model.selectedModel) &&
        !isLocalAgentQReady(snapshot)
      if (fallbackToCloud) {
        syncDesktopIdePreferences({ selectedModel: DEFAULT_CLOUD_MODEL_ID })
        postNativeMessage({
          method: "setModel",
          model: DEFAULT_CLOUD_MODEL_ID,
          id: `model_cloud_${Date.now()}`
        })
      }
      const nextToastGen = fallbackToCloud ? $.model.toastGen + 1 : $.model.toastGen
      const tr = $.evolve({
        localModel: snapshot,
        ...(fallbackToCloud
          ? {
              selectedModel: DEFAULT_CLOUD_MODEL_ID,
              toastNotice: "Switching to cloud",
              toastGen: nextToastGen
            }
          : {}),
        availableModels: syncAvailableModelsWithLocalSnapshot(
          $.model.availableModels,
          snapshot,
          $.model.ergoStatus,
          $.model.subqStatus,
          $.model.fireworksStatus
        ),
        ...(clearHighlight ? { localModelHighlight: false } : {})
      })
      return fallbackToCloud ? tr.run(scheduleAppToastDismissCmd.make({ gen: nextToastGen })) : tr
    },

    LocalModelActionSettled: ($, { clearHfDraft, error, snapshot }) => {
      const nextLm = snapshot ?? $.model.localModel
      const activeVar = nextLm
        ? nextLm.variants.find((v) => v.id === nextLm.activeVariantId) ?? null
        : null
      const q4Installed = Boolean(nextLm?.qwen4?.installed)
      const clearHighlight = isPsionicQwen4Model($.model.selectedModel)
        ? q4Installed
        : Boolean(activeVar?.installed)
      const fallbackToCloud =
        snapshot !== null &&
        $.model.authState !== "local_only" &&
        isAgentQModel($.model.selectedModel) &&
        !isLocalAgentQReady(snapshot)
      if (fallbackToCloud) {
        syncDesktopIdePreferences({ selectedModel: DEFAULT_CLOUD_MODEL_ID })
        postNativeMessage({
          method: "setModel",
          model: DEFAULT_CLOUD_MODEL_ID,
          id: `model_cloud_${Date.now()}`
        })
      }
      const nextToastGen = fallbackToCloud ? $.model.toastGen + 1 : $.model.toastGen
      const tr = $.evolve({
        localModelActionBusy: false,
        ...(snapshot !== null
          ? {
              localModel: snapshot,
              availableModels: syncAvailableModelsWithLocalSnapshot(
                $.model.availableModels,
                snapshot,
                $.model.ergoStatus,
                $.model.subqStatus,
                $.model.fireworksStatus
              )
            }
          : {}),
        ...(fallbackToCloud
          ? {
              selectedModel: DEFAULT_CLOUD_MODEL_ID,
              toastNotice: "Switching to cloud",
              toastGen: nextToastGen
            }
          : {}),
        localModelError: error,
        ...(clearHighlight ? { localModelHighlight: false } : {}),
        ...(clearHfDraft ? { localModelHfTokenDraft: "" } : {})
      })
      return fallbackToCloud ? tr.run(scheduleAppToastDismissCmd.make({ gen: nextToastGen })) : tr
    },

    LocalModelSelectedVariant: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSelectVariant",
          paramsJson: JSON.stringify({ variantId })
        })
      ),

    LocalModelClickedDownload: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartDownload",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {}),
            includeDspark: $.model.localModel?.dspark.enabled ?? true
          })
        })
      ),

    LocalModelClickedPause: ($) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelPauseDownload",
          paramsJson: ""
        })
      ),

    LocalModelClickedResume: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartDownload",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {})
          })
        })
      ),

    LocalModelClickedCancel: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelCancelDownload",
          paramsJson: ""
        })
      ),

    LocalModelClickedVerify: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelVerify",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {})
          })
        })
      ),

    LocalModelClickedDelete: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDelete",
          paramsJson: JSON.stringify({ variantId })
        })
      ),

    LocalModelClickedImportGguf: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelImportGguf",
          paramsJson: ""
        })
      ),

    LocalModelClickedImportCustomVariant: ($, { customVariantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelImportGguf",
          paramsJson: JSON.stringify({ customVariantId })
        })
      ),

    LocalModelClickedServerStart: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelServerStart",
          paramsJson: ""
        })
      ),

    LocalModelClickedServerStop: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelServerStop",
          paramsJson: ""
        })
      ),

    LocalModelClickedServerRestart: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelServerRestart",
          paramsJson: ""
        })
      ),

    LocalModelClickedRevealDir: ($) =>
      $.run(
        runLocalModelActionCmd.make({
          method: "localModelRevealDir",
          paramsJson: ""
        })
      ),

    LocalModelClickedOpenLog: ($) =>
      $.run(
        runLocalModelActionCmd.make({
          method: "localModelOpenLog",
          paramsJson: ""
        })
      ),

    LocalModelSelectedContext: ($, { value }) => {
      const parsed = Number.parseInt(value, 10)
      const tokens = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
      return $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelContextTokens: tokens })
        })
      )
    },

    LocalModelSelectedQwen4Context: ($, { value }) => {
      const parsed = Number.parseInt(value, 10)
      const tokens = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
      return $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelQwen4ContextTokens: tokens })
        })
      )
    },

    LocalModelSelectedReasoningEffort: ($, { value }) => {
      const effort = value === "low" || value === "high" ? value : "medium"
      return $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelReasoningEffort: effort })
        })
      )
    },

    LocalModelToggledPrewarm: ($, { enabled }) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "ideSetPrefs",
          paramsJson: JSON.stringify({ localModelPrewarm: enabled })
        })
      ),

    LocalModelToggledDspark: ($, { enabled }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelToggleDspark",
          paramsJson: JSON.stringify({ enabled, autoDownload: true })
        })
      ),

    LocalModelClickedInstallDspark: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDownloadDspark",
          paramsJson: ""
        })
      ),

    LocalModelClickedRemoveDspark: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDeleteDspark",
          paramsJson: ""
        })
      ),

    LocalModelToggledQwen4Companion: ($, { companionId, enabled }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelToggleCompanion",
          paramsJson: JSON.stringify({ companionId, enabled, autoDownload: true })
        })
      ),

    LocalModelClickedInstallQwen4Companion: ($, { companionId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDownloadCompanion",
          paramsJson: JSON.stringify({ companionId })
        })
      ),

    LocalModelClickedRemoveQwen4Companion: ($, { companionId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelDeleteCompanion",
          paramsJson: JSON.stringify({ companionId })
        })
      ),

    LocalModelHfTokenDraftChanged: ($, { value }) =>
      $.evolve({ localModelHfTokenDraft: value }),

    LocalModelClickedSaveHfToken: ($) => {
      const token = $.model.localModelHfTokenDraft.trim()
      if (token.length === 0) return $.model
      return $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetHfToken",
          paramsJson: JSON.stringify({ token }),
          clearHfDraft: true
        })
      )
    },

    LocalModelClickedClearHfToken: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelClearHfToken",
          paramsJson: "",
          clearHfDraft: true
        })
      ),

    LocalModelToggledSwarmSeed: ($, { enabled }) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetSwarmConfig",
          paramsJson: JSON.stringify({ seedEnabled: enabled })
        })
      ),

    LocalModelSelectedSwarmUploadLimit: ($, { value }) => {
      const parsed = Number(value)
      const maxUploadMbps = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 10
      return $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetSwarmConfig",
          paramsJson: JSON.stringify({ maxUploadMbps })
        })
      )
    },

    LocalModelToggledSwarmHfFirst: ($, { enabled }) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetSwarmConfig",
          paramsJson: JSON.stringify({ hfFirst: enabled })
        })
      ),

    LocalModelPiratefaceKeyDraftChanged: ($, { value }) =>
      $.evolve({ localModelPiratefaceKeyDraft: value }),

    LocalModelClickedSavePiratefaceKey: ($) => {
      const key = $.model.localModelPiratefaceKeyDraft.trim()
      if (key.length === 0) return $.model
      return $.evolve({
        localModelActionBusy: true,
        localModelError: null,
        localModelPiratefaceKeyDraft: ""
      }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetPiratefaceKey",
          paramsJson: JSON.stringify({ key })
        })
      )
    },

    LocalModelClickedClearPiratefaceKey: ($) =>
      $.evolve({
        localModelActionBusy: true,
        localModelError: null,
        localModelPiratefaceKeyDraft: ""
      }).run(
        runLocalModelActionCmd.make({
          method: "localModelClearPiratefaceKey",
          paramsJson: ""
        })
      ),

    LocalModelClickedReprobeHardware: ($) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelReprobeHardware",
          paramsJson: ""
        })
      ),

    LocalModelClickedQualify: ($, { variantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelQualify",
          paramsJson: JSON.stringify({
            ...(variantId ? { variantId } : {})
          })
        })
      ),

    LocalModelClickedStartBootstrap: ($, { targetVariantId }) =>
      $.evolve({ localModelActionBusy: true, localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelStartBootstrap",
          paramsJson: JSON.stringify({
            ...(targetVariantId ? { targetVariantId } : {})
          })
        })
      ),

    LocalModelToggledBootstrap: ($, { enabled }) =>
      $.evolve({ localModelError: null }).run(
        runLocalModelActionCmd.make({
          method: "localModelSetBootstrap",
          paramsJson: JSON.stringify({ enabled })
        })
      ),

    LocalModelDismissedError: ($) => $.evolve({ localModelError: null }),

    // Unified right split pane update handlers
    SwitchedRightPaneMode: ($, { mode }) => {
      if (mode === "qwen4_inference") {
        if (!isAppQwen4InferenceVizEligible($.model)) return $.model
        return $.evolve({
          activeView: "chat" as const,
          settingsOpen: false,
          rightPaneMode: "qwen4_inference" as const
        })
      }
      if (mode === "jobs") {
        const target =
          ($.model.activeJobId !== null
            ? $.model.jobs.find((j) => j.id === $.model.activeJobId)
            : undefined) ??
          $.model.jobs.find((j) => j.status === "running") ??
          $.model.jobs[0]
        if (!target) return $.model
        return $.evolve({
          activeView: "chat" as const,
          settingsOpen: false,
          activeJobId: target.id,
          rightPaneMode: "jobs" as const,
          jobLoadingId: target.id
        }).run(fetchAppJobDetailCmd.make({ jobId: target.id }))
      }
      const target =
        ($.model.activeSubagentId !== null
          ? $.model.subagents.find((s) => s.id === $.model.activeSubagentId)
          : undefined) ??
        $.model.subagents.find((s) => s.status === "running") ??
        $.model.subagents[$.model.subagents.length - 1]
      if (!target) return $.model
      return $.evolve({
        activeView: "chat" as const,
        settingsOpen: false,
        activeSubagentId: target.id,
        rightPaneMode: "subagent" as const,
        subagentDraft: ""
      }).run(fetchAppSubagentDetailCmd.make({ subagentId: target.id }))
    },

    ToggledRightPaneExpanded: ($) =>
      $.evolve({ rightPaneExpanded: !$.model.rightPaneExpanded }),

    RightPaneResized: ($, { widthPx }) => {
      const viewportW = typeof window !== "undefined" ? window.innerWidth : 0
      const clamped = clampRightPaneWidthPx(widthPx, viewportW)
      return $.evolve({
        rightPaneWidthPx: clamped,
        ...($.model.rightPaneExpanded ? { rightPaneExpanded: false } : {})
      })
    }
})
