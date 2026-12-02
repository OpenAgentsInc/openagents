import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import { Duration, Effect, Option, Redacted } from "effect"
import {
  isValidOnePasswordAccount,
  isValidOnePasswordReference,
  ONE_PASSWORD_INVALID_REFERENCE_MESSAGE,
  ONE_PASSWORD_PLACEHOLDER,
  parseOnePasswordReference
} from "@openagentsinc/shared/secrets.ts"
import {
  type SecretProviderDriver,
  SecretProviderError,
  type SecretProviderRegistryOptions,
  SecretProviderRegistry
} from "./SecretProvider.ts"

export const ONE_PASSWORD_READ_TIMEOUT_MS = 45_000

export interface OpCliExecResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type OpCliRunner = (input: {
  readonly binary: string
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string | undefined>>
  readonly timeoutMs: number
}) => Promise<OpCliExecResult>

const defaultOpCliRunner: OpCliRunner = ({ binary, args, env, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env }
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete mergedEnv[k]
      else mergedEnv[k] = v
    }
    execFile(
      binary,
      [...args],
      { env: mergedEnv, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err && typeof (err as NodeJS.ErrnoException).code === "string") {
          reject(err)
          return
        }
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? Number((err as { code?: number }).code)
            : err
              ? 1
              : 0
        resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" })
      }
    )
  })

const toNonEmptyRedacted = (raw: string): Redacted.Redacted<string> | undefined =>
  raw.trim().length > 0 ? Redacted.make(raw) : undefined

export interface OnePasswordCliDriverConfig {
  readonly id?: string | undefined
  readonly label?: string | undefined
  readonly binary?: string | undefined
  /** Optional `op --account` value for interactive desktop CLI auth (forbidden in service-account mode). */
  readonly account?: string | undefined
  /** Optional Service Account token (`OP_SERVICE_ACCOUNT_TOKEN`) for headless cloud/CI auth. */
  readonly serviceAccountToken?: Redacted.Redacted<string> | undefined
  readonly timeoutMs?: number | undefined
  readonly runner?: OpCliRunner | undefined
  readonly tempRootDir?: string | undefined
}

/**
 * 1Password CLI (`op`) & Service Account secret provider driver:
 * - Always passes `--cache=false` so the background `op daemon` never hangs waiting on prompts.
 * - Uses batched `op inject` via a scoped `0o600` temp file with a cryptographically random
 *   separator when resolving multiple references (single biometric/vault unlock).
 * - Falls back cleanly to per-reference `op read --no-newline` if `op inject` fails.
 * - Enforces an overall 45-second timeout covering both batch inject and fallback reads.
 */
export const makeOnePasswordCliDriver = (
  config: OnePasswordCliDriverConfig = {}
): SecretProviderDriver => {
  const binary = config.binary ?? "op"
  const timeoutMs = config.timeoutMs ?? ONE_PASSWORD_READ_TIMEOUT_MS
  const runner = config.runner ?? defaultOpCliRunner
  const isServiceAccount = config.serviceAccountToken !== undefined
  const id = config.id ?? (isServiceAccount ? "onepassword_service_account" : "onepassword_cli")
  const label = config.label ?? (isServiceAccount ? "1Password Service Account" : "1Password CLI")

  if (!isServiceAccount && config.account !== undefined && !isValidOnePasswordAccount(config.account)) {
    throw new SecretProviderError(
      "invalid_reference",
      "1Password account must be a shorthand, sign-in address, or ID not starting with '-'.",
      400
    )
  }

  const accountArgs: ReadonlyArray<string> =
    !isServiceAccount && config.account !== undefined
      ? [`--account=${config.account.trim()}`]
      : []

  const buildSubprocessEnv = (): Readonly<Record<string, string | undefined>> =>
    config.serviceAccountToken !== undefined
      ? { OP_SERVICE_ACCOUNT_TOKEN: Redacted.value(config.serviceAccountToken) }
      : {}

  const runOp = (args: ReadonlyArray<string>) =>
    Effect.tryPromise({
      try: () =>
        runner({
          binary,
          args: ["--cache=false", ...args],
          env: buildSubprocessEnv(),
          timeoutMs
        }),
      catch: (err) =>
        new SecretProviderError(
          "resolution_failed",
          `1Password CLI invocation failed: ${err instanceof Error ? err.message : String(err)}`,
          502
        )
    })

  const readOne = (reference: string) =>
    runOp(["read", ...accountArgs, "--no-newline", reference]).pipe(
      Effect.map((res) => (res.code === 0 ? toNonEmptyRedacted(res.stdout) : undefined)),
      Effect.catch(() => Effect.succeed(undefined))
    )

  const readTogetherViaInject = (
    references: ReadonlyArray<string>
  ): Effect.Effect<ReadonlyArray<Redacted.Redacted<string> | undefined> | undefined> =>
    Effect.acquireUseRelease(
      // Acquire a scoped private 0700 directory + 0600 template file
      Effect.tryPromise({
        try: async () => {
          const base = config.tempRootDir ?? os.tmpdir()
          const dir = await fs.mkdtemp(path.join(base, "oa-op-inject-"))
          if (os.platform() !== "win32") {
            await fs.chmod(dir, 0o700)
          }
          const templatePath = path.join(dir, "template.tpl")
          const separator = `__oa-op-sep-${randomUUID()}__`
          const templateBody = references.map((ref) => `{{ ${ref} }}${separator}`).join("")
          await fs.writeFile(templatePath, templateBody, { mode: 0o600, encoding: "utf8" })
          if (os.platform() !== "win32") {
            await fs.chmod(templatePath, 0o600)
          }
          return { dir, templatePath, separator }
        },
        catch: () => undefined
      }),
      ({ templatePath, separator }) =>
        runOp(["inject", ...accountArgs, "-i", templatePath]).pipe(
          Effect.map((res) => {
            if (res.code !== 0) return undefined
            const parts = res.stdout.split(separator)
            const trailing = parts.pop()
            if (
              parts.length !== references.length ||
              trailing === undefined ||
              trailing.trim().length > 0
            ) {
              return undefined
            }
            return parts.map(toNonEmptyRedacted)
          }),
          Effect.catch(() => Effect.succeed(undefined))
        ),
      ({ dir }) =>
        Effect.promise(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}))
    ).pipe(Effect.catch(() => Effect.succeed(undefined)))

  return {
    id,
    kind: isServiceAccount ? "one_password_service_account" : "one_password_cli",
    label,
    referencePlaceholder: ONE_PASSWORD_PLACEHOLDER,
    invalidReferenceMessage: ONE_PASSWORD_INVALID_REFERENCE_MESSAGE,
    isReference: isValidOnePasswordReference,
    resolveMany: (references) =>
      Effect.gen(function*() {
        for (const ref of references) {
          if (!isValidOnePasswordReference(ref)) {
            return yield* Effect.fail(
              new SecretProviderError(
                "invalid_reference",
                ONE_PASSWORD_INVALID_REFERENCE_MESSAGE,
                400
              )
            )
          }
        }
        if (references.length === 0) return []

        const outcome = yield* Effect.gen(function*() {
          if (references.length > 1) {
            const batched = yield* readTogetherViaInject(references)
            if (batched !== undefined) return batched
          }
          const results: Array<Redacted.Redacted<string> | undefined> = []
          for (const ref of references) {
            results.push(yield* readOne(ref))
          }
          return results
        }).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))

        if (Option.isNone(outcome)) {
          return yield* Effect.fail(
            new SecretProviderError(
              "timeout",
              "1Password did not answer before the 45-second timeout.",
              504
            )
          )
        }
        return outcome.value
      })
  }
}

export interface OnePasswordConnectDriverConfig {
  readonly id?: string | undefined
  readonly label?: string | undefined
  readonly connectHost: string
  readonly connectToken: Redacted.Redacted<string>
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

const isAllowedConnectHost = (rawHost: string): string | null => {
  try {
    const parsed = new URL(rawHost.trim())
    if (parsed.protocol === "https:") return parsed.origin
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1" ||
        parsed.hostname === "[::1]")
    ) {
      return parsed.origin
    }
    return null
  } catch {
    return null
  }
}

interface ConnectVault {
  readonly id: string
  readonly name: string
}

interface ConnectItemSummary {
  readonly id: string
  readonly title: string
}

interface ConnectItemField {
  readonly id?: string | undefined
  readonly label?: string | undefined
  readonly value?: string | undefined
  readonly section?: { readonly id?: string | undefined; readonly label?: string | undefined } | undefined
}

interface ConnectItemDetail {
  readonly id: string
  readonly title: string
  readonly sections?: ReadonlyArray<{ readonly id: string; readonly label?: string | undefined }> | undefined
  readonly fields?: ReadonlyArray<ConnectItemField> | undefined
}

/**
 * 1Password Connect Server HTTP REST driver (`OP_CONNECT_HOST` + `OP_CONNECT_TOKEN`).
 */
export const makeOnePasswordConnectDriver = (
  config: OnePasswordConnectDriverConfig
): SecretProviderDriver => {
  const origin = isAllowedConnectHost(config.connectHost)
  if (!origin) {
    throw new SecretProviderError(
      "invalid_reference",
      "1Password Connect host must be an https:// URL or localhost/127.0.0.1.",
      400
    )
  }

  const fetchImpl = config.fetchImpl ?? fetch
  const timeoutMs = config.timeoutMs ?? ONE_PASSWORD_READ_TIMEOUT_MS
  const id = config.id ?? "onepassword_connect"
  const label = config.label ?? "1Password Connect"

  const connectGet = <T>(endpointPath: string): Effect.Effect<T, SecretProviderError> =>
    Effect.tryPromise({
      try: async () => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const res = await fetchImpl(`${origin}${endpointPath}`, {
            method: "GET",
            headers: {
              authorization: `Bearer ${Redacted.value(config.connectToken)}`,
              accept: "application/json"
            },
            signal: controller.signal
          })
          if (!res.ok) {
            throw new SecretProviderError(
              "resolution_failed",
              `1Password Connect returned HTTP ${res.status}.`,
              502
            )
          }
          return (await res.json()) as T
        } finally {
          clearTimeout(timer)
        }
      },
      catch: (err) => {
        if (err instanceof SecretProviderError) return err
        const isAbort = err instanceof Error && err.name === "AbortError"
        return new SecretProviderError(
          isAbort ? "timeout" : "resolution_failed",
          isAbort
            ? "1Password Connect request timed out."
            : `1Password Connect request failed: ${err instanceof Error ? err.message : String(err)}`,
          isAbort ? 504 : 502
        )
      }
    })

  const resolveSingleConnectRef = (
    reference: string,
    vaultCache: ReadonlyArray<ConnectVault>
  ): Effect.Effect<Redacted.Redacted<string> | undefined, SecretProviderError> =>
    Effect.gen(function*() {
      const parsed = parseOnePasswordReference(reference)
      if (!parsed) {
        return yield* Effect.fail(
          new SecretProviderError(
            "invalid_reference",
            ONE_PASSWORD_INVALID_REFERENCE_MESSAGE,
            400
          )
        )
      }

      const vault = vaultCache.find(
        (v) =>
          v.id === parsed.vault ||
          v.name.toLowerCase() === parsed.vault.toLowerCase()
      )
      if (!vault) return undefined

      const items = yield* connectGet<ReadonlyArray<ConnectItemSummary>>(
        `/v1/vaults/${encodeURIComponent(vault.id)}/items`
      )
      const matchedItem = items.find(
        (item) =>
          item.id === parsed.item ||
          item.title.toLowerCase() === parsed.item.toLowerCase()
      )
      if (!matchedItem) return undefined

      const detail = yield* connectGet<ConnectItemDetail>(
        `/v1/vaults/${encodeURIComponent(vault.id)}/items/${encodeURIComponent(matchedItem.id)}`
      )
      const sectionMap = new Map<string, string>()
      for (const sec of detail.sections ?? []) {
        if (sec.label) sectionMap.set(sec.id, sec.label)
      }

      const targetSection = parsed.section?.toLowerCase()
      const targetField = parsed.field.toLowerCase()
      const matchedField = (detail.fields ?? []).find((f) => {
        const fieldMatches =
          f.id?.toLowerCase() === targetField ||
          f.label?.toLowerCase() === targetField
        if (!fieldMatches) return false
        if (!targetSection) return true
        const secId = f.section?.id?.toLowerCase()
        const secLabel = (
          f.section?.label ??
          (f.section?.id ? sectionMap.get(f.section.id) : undefined)
        )?.toLowerCase()
        return secId === targetSection || secLabel === targetSection
      })

      return typeof matchedField?.value === "string"
        ? toNonEmptyRedacted(matchedField.value)
        : undefined
    })

  return {
    id,
    kind: "one_password_connect",
    label,
    referencePlaceholder: ONE_PASSWORD_PLACEHOLDER,
    invalidReferenceMessage: ONE_PASSWORD_INVALID_REFERENCE_MESSAGE,
    isReference: isValidOnePasswordReference,
    resolveMany: (references) =>
      Effect.gen(function*() {
        for (const ref of references) {
          if (!isValidOnePasswordReference(ref)) {
            return yield* Effect.fail(
              new SecretProviderError(
                "invalid_reference",
                ONE_PASSWORD_INVALID_REFERENCE_MESSAGE,
                400
              )
            )
          }
        }
        if (references.length === 0) return []
        const vaults = yield* connectGet<ReadonlyArray<ConnectVault>>("/v1/vaults")
        const out: Array<Redacted.Redacted<string> | undefined> = []
        for (const ref of references) {
          out.push(yield* resolveSingleConnectRef(ref, vaults))
        }
        return out
      })
  }
}

/**
 * Builds default 1Password secret providers from process environment:
 * - `OP_CONNECT_HOST` + `OP_CONNECT_TOKEN` -> Connect driver
 * - `OP_SERVICE_ACCOUNT_TOKEN` -> Service Account CLI driver
 * - `OA_ONEPASSWORD_ACCOUNT` or `OA_ENABLE_ONEPASSWORD_CLI=1` -> Desktop CLI driver
 */
export const buildOnePasswordDriversFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): ReadonlyArray<SecretProviderDriver> => {
  const drivers: Array<SecretProviderDriver> = []
  const connectHost = (env["OP_CONNECT_HOST"] ?? "").trim()
  const connectToken = (env["OP_CONNECT_TOKEN"] ?? "").trim()
  if (connectHost.length > 0 && connectToken.length > 0 && isAllowedConnectHost(connectHost)) {
    drivers.push(
      makeOnePasswordConnectDriver({
        connectHost,
        connectToken: Redacted.make(connectToken)
      })
    )
  }

  const serviceAccountToken = (env["OP_SERVICE_ACCOUNT_TOKEN"] ?? "").trim()
  if (serviceAccountToken.length > 0) {
    drivers.push(
      makeOnePasswordCliDriver({
        serviceAccountToken: Redacted.make(serviceAccountToken)
      })
    )
  }

  const cliAccount = (env["OA_ONEPASSWORD_ACCOUNT"] ?? "").trim()
  const cliEnabled = (env["OA_ENABLE_ONEPASSWORD_CLI"] ?? "").trim() === "1"
  if (cliAccount.length > 0 && isValidOnePasswordAccount(cliAccount)) {
    drivers.push(makeOnePasswordCliDriver({ account: cliAccount }))
  } else if (cliEnabled) {
    drivers.push(makeOnePasswordCliDriver())
  }

  return drivers
}

export const SecretProviderRegistryLiveFromEnv = (
  extra?: Omit<SecretProviderRegistryOptions, "drivers">
) =>
  SecretProviderRegistry.makeLayer({
    ...extra,
    drivers: buildOnePasswordDriversFromEnv(process.env)
  })
