// Firm reason: 6 (Typed Electron main IDE IPC invoke router delegating to domain ipc/{providers,git,files,session,auth} modules #14325).
import {
  validateIdeInvokePayload,
  type DesktopIdeInvokeRequest
} from "../../shared/ipc.ts"
import { handleAuthIdeInvoke, isAuthIdeMethod } from "./auth.ts"
import { handleFilesIdeInvoke, isFilesIdeMethod } from "./files.ts"
import { handleGitIdeInvoke, isGitIdeMethod } from "./git.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"
import { handleOpenAgentsOsIdeInvoke, isOpenAgentsOsIdeMethod } from "./openagentsOsIpc.ts"
import { handleProviderIdeInvoke, isProviderIdeMethod } from "./providers.ts"
import { handleQwen4VizIdeInvoke, isQwen4VizIdeMethod } from "./qwen4VizIpc.ts"
import { handleSurgeryStudioIdeInvoke, isSurgeryStudioIdeMethod } from "./surgeryStudioIpc.ts"
import { handleSessionIdeInvoke, isSessionIdeMethod } from "./session.ts"
import { handleSplitRoutingIdeInvoke, isSplitRoutingIdeMethod } from "./splitRoutingIpc.ts"
import { handleWalletIdeInvoke, isWalletIdeMethod } from "./walletIpc.ts"

export type { IdeInvokeContext } from "./ipcTypes.ts"

export async function handleIdeInvokeWithContext(
  ctx: IdeInvokeContext,
  req: DesktopIdeInvokeRequest
): Promise<Record<string, unknown>> {
  const validatedReq = validateIdeInvokePayload(req)
  if (!validatedReq.ok) {
    return { ok: false, error: validatedReq.error }
  }
  const rt = ctx.ensureRuntime()
  const method = validatedReq.value.method
  const params = validatedReq.value.params ?? {}

  if (method === "localModelServerStart" || method === "localModelServerRestart") {
    await Promise.allSettled([
      rt.ergoLocal?.dispose(),
      rt.qwen4Local?.dispose()
    ])
  }

  const localResult = await rt.localModels.handleInvoke(method, params)
  if (localResult !== null) {
    return localResult
  }

  if (isOpenAgentsOsIdeMethod(method)) {
    return await handleOpenAgentsOsIdeInvoke(method, params)
  }
  if (isWalletIdeMethod(method)) {
    return await handleWalletIdeInvoke(method, params)
  }
  if (isQwen4VizIdeMethod(method)) {
    return await handleQwen4VizIdeInvoke(ctx, method, params)
  }
  if (isSurgeryStudioIdeMethod(method)) {
    return await handleSurgeryStudioIdeInvoke(ctx, method, params)
  }
  if (isSplitRoutingIdeMethod(method)) {
    return await handleSplitRoutingIdeInvoke(ctx, method, params)
  }
  if (isSessionIdeMethod(method)) {
    return await handleSessionIdeInvoke(ctx, method, params)
  }
  if (isProviderIdeMethod(method)) {
    return await handleProviderIdeInvoke(ctx, method, params)
  }
  if (isFilesIdeMethod(method)) {
    return await handleFilesIdeInvoke(ctx, method, params)
  }
  if (isGitIdeMethod(method)) {
    return await handleGitIdeInvoke(ctx, method, params)
  }
  if (isAuthIdeMethod(method)) {
    return await handleAuthIdeInvoke(ctx, method, params)
  }

  return { ok: false, error: `Unknown IDE method: ${method}` }
}
