import {
  emptyIntrospectList,
  normalizeIntrospectList,
  type IntrospectCommandResponse,
  type IntrospectListResponse,
  type IntrospectReadResponse
} from "@openagentsinc/shared/introspect.ts"
import { invokeDesktopRpc, isDesktopHost } from "./DesktopBridge.ts"

export interface SessionControlTestAdapter {
  readonly list?: () => Promise<IntrospectListResponse>
  readonly read?: (sessionId: string, tail?: number) => Promise<IntrospectReadResponse>
  readonly send?: (args: {
    readonly sessionId: string
    readonly prompt: string
    readonly mode?: "prompt" | "steer" | "keys" | undefined
    readonly submit?: boolean | undefined
  }) => Promise<IntrospectCommandResponse>
  readonly stop?: (sessionId: string) => Promise<IntrospectCommandResponse>
  readonly spawn?: (args: {
    readonly prompt: string
    readonly title?: string | undefined
    readonly cwd?: string | undefined
    readonly harness?: string | undefined
  }) => Promise<IntrospectCommandResponse>
}

let testAdapter: SessionControlTestAdapter | null = null

export const setSessionControlTestAdapter = (
  adapter: SessionControlTestAdapter | null
): void => {
  testAdapter = adapter
}

const fetchJsonPost = async <T>(url: string, body: Record<string, unknown>): Promise<T> => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body)
  })
  const data = (await res.json().catch(() => ({}))) as T
  if (!res.ok) {
    const errRec = data as Record<string, unknown>
    const msg = typeof errRec?.["error"] === "string" ? errRec["error"] : `HTTP ${res.status}`
    throw new Error(msg)
  }
  return data
}

export const sessionControlService = {
  async list(): Promise<IntrospectListResponse> {
    if (testAdapter?.list) return testAdapter.list()
    if (isDesktopHost()) {
      try {
        const raw = await invokeDesktopRpc<unknown>("sessions.introspectList", {})
        return normalizeIntrospectList(raw)
      } catch {
        return emptyIntrospectList()
      }
    }
    try {
      const res = await fetch("/api/v1/control/sessions", {
        headers: { accept: "application/json" }
      })
      if (!res.ok) return emptyIntrospectList()
      const raw = await res.json()
      return normalizeIntrospectList(raw)
    } catch {
      return emptyIntrospectList()
    }
  },

  async read(sessionId: string, tail = 200): Promise<IntrospectReadResponse> {
    if (testAdapter?.read) return testAdapter.read(sessionId, tail)
    if (isDesktopHost()) {
      try {
        const raw = await invokeDesktopRpc<Record<string, unknown>>("sessions.introspectRead", {
          sessionId,
          tail
        })
        return {
          ok: raw["ok"] !== false,
          sessionId,
          output: typeof raw["output"] === "string" ? raw["output"] : "",
          statusLabel: typeof raw["statusLabel"] === "string" ? raw["statusLabel"] : typeof raw["status"] === "string" ? raw["status"] : "Live",
          running: raw["running"] === true,
          error: typeof raw["error"] === "string" ? raw["error"] : null
        }
      } catch (err) {
        return {
          ok: false,
          sessionId,
          output: "",
          statusLabel: "Unavailable",
          running: false,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    try {
      return await fetchJsonPost<IntrospectReadResponse>("/api/v1/control/sessions/read", {
        sessionId,
        tail
      })
    } catch (err) {
      return {
        ok: false,
        sessionId,
        output: "",
        statusLabel: "Error",
        running: false,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  },

  async send(args: {
    readonly sessionId: string
    readonly prompt: string
    readonly mode?: "prompt" | "steer" | "keys" | undefined
    readonly submit?: boolean | undefined
  }): Promise<IntrospectCommandResponse> {
    if (testAdapter?.send) return testAdapter.send(args)
    if (isDesktopHost()) {
      try {
        const raw = await invokeDesktopRpc<Record<string, unknown>>("sessions.introspectSend", {
          sessionId: args.sessionId,
          prompt: args.prompt,
          mode: args.mode ?? "prompt",
          submit: args.submit !== false
        })
        return {
          ok: raw["ok"] !== false,
          sessionId: args.sessionId,
          ...(typeof raw["status"] === "string" ? { status: raw["status"] } : {}),
          ...(typeof raw["output"] === "string" ? { output: raw["output"] } : {}),
          ...(typeof raw["error"] === "string" && raw["error"].length > 0 ? { error: raw["error"] } : {})
        }
      } catch (err) {
        return {
          ok: false,
          sessionId: args.sessionId,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    try {
      return await fetchJsonPost<IntrospectCommandResponse>("/api/v1/control/sessions/send", {
        sessionId: args.sessionId,
        prompt: args.prompt,
        mode: args.mode ?? "prompt",
        submit: args.submit !== false
      })
    } catch (err) {
      return {
        ok: false,
        sessionId: args.sessionId,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  },

  async stop(sessionId: string): Promise<IntrospectCommandResponse> {
    if (testAdapter?.stop) return testAdapter.stop(sessionId)
    if (isDesktopHost()) {
      try {
        const raw = await invokeDesktopRpc<Record<string, unknown>>("sessions.introspectStop", {
          sessionId
        })
        return {
          ok: raw["ok"] !== false,
          sessionId,
          ...(typeof raw["status"] === "string" ? { status: raw["status"] } : {}),
          ...(typeof raw["error"] === "string" && raw["error"].length > 0 ? { error: raw["error"] } : {})
        }
      } catch (err) {
        return {
          ok: false,
          sessionId,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    try {
      return await fetchJsonPost<IntrospectCommandResponse>("/api/v1/control/sessions/stop", {
        sessionId
      })
    } catch (err) {
      return {
        ok: false,
        sessionId,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  },

  async spawn(args: {
    readonly prompt: string
    readonly title?: string | undefined
    readonly cwd?: string | undefined
    readonly harness?: string | undefined
  }): Promise<IntrospectCommandResponse> {
    if (testAdapter?.spawn) return testAdapter.spawn(args)
    if (isDesktopHost()) {
      try {
        const raw = await invokeDesktopRpc<Record<string, unknown>>("sessions.introspectSpawn", {
          prompt: args.prompt,
          ...(args.title ? { title: args.title } : {}),
          ...(args.cwd ? { cwd: args.cwd } : {}),
          ...(args.harness ? { harness: args.harness } : {})
        })
        return {
          ok: raw["ok"] !== false,
          sessionId: typeof raw["session_id"] === "string" ? raw["session_id"] : "",
          ...(typeof raw["error"] === "string" && raw["error"].length > 0 ? { error: raw["error"] } : {})
        }
      } catch (err) {
        return {
          ok: false,
          sessionId: "",
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    try {
      return await fetchJsonPost<IntrospectCommandResponse>("/api/v1/control/sessions/spawn", {
        prompt: args.prompt,
        ...(args.title ? { title: args.title } : {}),
        ...(args.cwd ? { cwd: args.cwd } : {}),
        ...(args.harness ? { harness: args.harness } : {})
      })
    } catch (err) {
      return {
        ok: false,
        sessionId: "",
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }
}
