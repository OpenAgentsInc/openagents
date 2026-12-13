/**
 * Deterministic, collision-free `<group>.<leaf>` tool naming for OpenAPI operations.
 *
 * Ported & adapted from MIT-licensed `UsefulSoftwareCo/executor`
 * (`v2`, commit `39fbe4c1b`, `packages/apps/src/implementation/openapi-names.ts`).
 */

export interface OperationNameInput {
  readonly operationId: string | undefined
  /** The first non-empty tag. */
  readonly tag: string | undefined
  readonly method: string
  readonly path: string
}

const words = (value: string): ReadonlyArray<string> =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z0-9]+)/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase())

const camel = (value: string): string => {
  const [first, ...rest] = words(value)
  return first === undefined
    ? ""
    : `${first}${rest.map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`).join("")}`
}

const pascal = (value: string): string => {
  const name = camel(value)
  return `${name[0]?.toUpperCase() ?? ""}${name.slice(1)}`
}

const VERSION_RE = /^v\d+(?:[._-]\d+)?$/i

const segments = (path: string): ReadonlyArray<string> =>
  (path.split(/[?#]/)[0] ?? path)
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)

const resourceSegments = (path: string): ReadonlyArray<string> =>
  segments(path).filter(
    (segment) =>
      !VERSION_RE.test(segment) &&
      segment.toLowerCase() !== "api" &&
      !(segment.startsWith("{") && segment.endsWith("}")) &&
      camel(segment) !== ""
  )

const versionSegmentOf = (path: string): string => {
  const found = segments(path).find((s) => VERSION_RE.test(s))
  return found ? pascal(found) : ""
}

const groupOf = (input: OperationNameInput): string =>
  camel(input.tag ?? "") || camel(resourceSegments(input.path)[0] ?? "") || "root"

const fallbackLeaf = (input: OperationNameInput, group: string): string => {
  const resources = resourceSegments(input.path).map(camel)
  const others = resources.filter((segment) => segment !== group)
  const suffix = (others.length ? others : resources).map(pascal).join("")
  return camel(`${input.method.toLowerCase()}${suffix || "Operation"}`)
}

const leafOf = (input: OperationNameInput, group: string): string => {
  if (input.operationId === undefined || input.operationId.trim() === "") {
    return fallbackLeaf(input, group)
  }
  const [first, ...rest] = input.operationId.split(/[._/]+/).filter((part) => part.length > 0)
  const seed =
    first !== undefined && rest.length > 0 && camel(first).toLowerCase() === group.toLowerCase()
      ? rest.join(" ")
      : input.operationId
  const leaf = camel(seed)
  return leaf === "" || leaf === group ? fallbackLeaf(input, group) : leaf
}

interface PathToken {
  readonly key: string
  readonly word: string
  readonly parameter: boolean
}

const pathTokens = (path: string): ReadonlyArray<PathToken> =>
  segments(path).flatMap((segment) => {
    if (VERSION_RE.test(segment) || segment.toLowerCase() === "api") return []
    const parameter = segment.startsWith("{") && segment.endsWith("}")
    const word = camel(parameter ? segment.slice(1, -1) : segment)
    return word === "" ? [] : [{ key: `${parameter ? "{" : ""}${word}`, word, parameter }]
  })

const describePath = (tokens: ReadonlyArray<PathToken>): string =>
  tokens
    .map((token, index) =>
      token.parameter
        ? `${tokens[index - 1]?.parameter === true ? "And" : "By"}${pascal(token.word)}`
        : pascal(token.word)
    )
    .join("")

const shortHash = (input: OperationNameInput): string => {
  const text = JSON.stringify([input.method.toUpperCase(), input.path, input.operationId ?? null])
  let value = 0
  for (let i = 0; i < text.length; i++) {
    value = ((value << 5) - value + text.charCodeAt(i)) | 0
  }
  return Math.abs(value).toString(36).padStart(8, "0").slice(0, 8)
}

/**
 * Plan deterministic, collision-free `<group>.<leaf>` names for every OpenAPI operation.
 * Collision refinement touches ONLY colliding entries, keeping unrelated names stable.
 */
export const planOperationNames = <I extends OperationNameInput>(
  inputs: ReadonlyArray<I>
): ReadonlyArray<I & { readonly name: string }> => {
  const staged = inputs.map((input) => {
    const group = groupOf(input)
    const leaf = leafOf(input, group)
    return {
      input,
      group,
      tokens: pathTokens(input.path),
      name: `${group}.${leaf}`
    }
  })

  const refineCollisions = (
    refiner: (entry: (typeof staged)[number], group: ReadonlyArray<(typeof staged)[number]>) => string
  ) => {
    const byName = new Map<string, Array<(typeof staged)[number]>>()
    for (const entry of staged) {
      const list = byName.get(entry.name)
      if (list) list.push(entry)
      else byName.set(entry.name, [entry])
    }
    for (const colliding of byName.values()) {
      if (colliding.length <= 1) continue
      for (const entry of colliding) {
        const suffix = refiner(entry, colliding)
        if (suffix.length > 0 && !entry.name.endsWith(suffix)) {
          entry.name = `${entry.name}${suffix}`
        }
      }
    }
  }

  // Round 1: distinguish by API version segment (e.g. V1 vs V2)
  refineCollisions((entry) => versionSegmentOf(entry.input.path))

  // Round 2: distinguish by differing path tokens
  refineCollisions((entry, colliding) => {
    const shared = new Set<string>()
    for (const tok of entry.tokens) {
      if (colliding.every((other) => other.tokens.some((t) => t.key === tok.key))) {
        shared.add(tok.key)
      }
    }
    const diff = entry.tokens.filter((t) => !shared.has(t.key))
    return describePath(diff)
  })

  // Round 3: distinguish by full path tokens
  refineCollisions((entry) => describePath(entry.tokens))

  // Round 4: distinguish by HTTP method
  refineCollisions((entry) => pascal(entry.input.method))

  // Round 5: deterministic short hash fallback
  refineCollisions((entry) => `_${shortHash(entry.input)}`)

  return staged.map((entry) => ({ ...entry.input, name: entry.name }))
}
