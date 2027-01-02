/**
 * Native-resume external harness `PsionicSessionDriver` registry (`#15038`).
 */
import type { ExternalHarnessName } from "../externalHarnessCatalog.ts"
import type { PsionicSessionDriver } from "../sessionTypes.ts"
import {
  makeAcpResumeDriver,
  resolveDefaultAcpHarnessSpec,
  type AcpResumeDriverOptions
} from "./acpResumeDriver.ts"
import {
  makeClaudeStreamJsonDriver,
  type ClaudeStreamJsonDriverOptions
} from "./claudeStreamJsonDriver.ts"
import {
  makeCodexAppServerDriver,
  type CodexAppServerDriverOptions
} from "./codexAppServerDriver.ts"
import { isDriverBinaryResolvable } from "./ndjsonProcess.ts"

export {
  isDriverBinaryResolvable,
  makeAcpResumeDriver,
  makeClaudeStreamJsonDriver,
  makeCodexAppServerDriver,
  resolveDefaultAcpHarnessSpec,
  type AcpResumeDriverOptions,
  type ClaudeStreamJsonDriverOptions,
  type CodexAppServerDriverOptions
}

export interface DefaultExternalDriversOptions {
  readonly claude?: ClaudeStreamJsonDriverOptions | undefined
  readonly codex?: CodexAppServerDriverOptions | undefined
  readonly acp?: AcpResumeDriverOptions | undefined
}

export function makeDefaultExternalSessionDrivers(
  options: DefaultExternalDriversOptions = {}
): Readonly<Record<string, PsionicSessionDriver>> {
  return {
    claude: makeClaudeStreamJsonDriver(options.claude),
    codex: makeCodexAppServerDriver(options.codex),
    acp: makeAcpResumeDriver(options.acp)
  }
}

export interface ResolvedCatalogDriverSpec {
  readonly driverKind: "claude" | "codex" | "acp"
  readonly command: string
  readonly args?: ReadonlyArray<string> | undefined
  readonly binaryInstalled: boolean
}

export function resolveCatalogNativeDriverSpec(
  harness: ExternalHarnessName,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly commandOverrides?: Readonly<Partial<Record<ExternalHarnessName, {
      readonly command: string
      readonly args?: ReadonlyArray<string> | undefined
    }>>> | undefined
  }
): ResolvedCatalogDriverSpec | undefined {
  const env = options?.env ?? process.env
  const override = options?.commandOverrides?.[harness]
  if (harness === "claude-code") {
    const command = override?.command ?? "claude"
    return {
      driverKind: "claude",
      command,
      ...(override?.args ? { args: override.args } : {}),
      binaryInstalled: isDriverBinaryResolvable(command, env)
    }
  }
  if (harness === "codex") {
    const command = override?.command ?? "codex"
    return {
      driverKind: "codex",
      command,
      ...(override?.args ? { args: override.args } : {}),
      binaryInstalled: isDriverBinaryResolvable(command, env)
    }
  }
  if (
    harness === "antigravity" ||
    harness === "gemini-cli" ||
    harness === "opencode" ||
    harness === "hermes"
  ) {
    const fallback = resolveDefaultAcpHarnessSpec(harness)
    const command = override?.command ?? fallback.command
    const args = override?.args ?? fallback.args
    return {
      driverKind: "acp",
      command,
      args,
      binaryInstalled: isDriverBinaryResolvable(command, env)
    }
  }
  return undefined
}
