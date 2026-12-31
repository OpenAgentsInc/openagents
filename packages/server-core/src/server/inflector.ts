/**
 * Lean SQL & Identifier Case Inflector (`@openagentsinc/server-core/server/inflector`).
 */
export function snakeCase(identifier: string): string {
  if (identifier.length === 0) return ""
  return identifier
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[-\s]+/g, "_")
    .toLowerCase()
}

export function camelCase(identifier: string): string {
  return identifier.replace(/[_-\s]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

export function pascalCase(identifier: string): string {
  const camel = camelCase(identifier)
  return camel.length === 0 ? "" : camel[0]!.toUpperCase() + camel.slice(1)
}

export const Inflector = {
  snakeCase,
  camelCase,
  pascalCase
} as const
