import { Option, Schema } from "effect"

interface StorageLike {
  readonly getItem?: ((key: string) => string | null) | undefined
  readonly setItem?: ((key: string, value: string) => void) | undefined
  readonly removeItem?: ((key: string) => void) | undefined
}

const resolveLocalStorage = (): StorageLike | null => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (typeof window.localStorage.getItem === "function") {
        return window.localStorage
      }
    }
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      if (typeof globalThis.localStorage.getItem === "function") {
        return globalThis.localStorage
      }
    }
  } catch {
    return null
  }
  return null
}

/**
 * Safely read a raw string from `localStorage`.
 * Returns `null` during SSR (`typeof window === "undefined"` without a test shim)
 * or when restricted browser contexts throw `SecurityError`.
 */
export const getStorageItem = (key: string): string | null => {
  try {
    const storage = resolveLocalStorage()
    if (!storage || typeof storage.getItem !== "function") return null
    return storage.getItem(key)
  } catch {
    return null
  }
}

export const getStorageItemOption = (key: string): Option.Option<string> =>
  Option.fromNullOr(getStorageItem(key))

/**
 * Safely write a raw string to `localStorage`.
 * Swallows `SecurityError` / `QuotaExceededError` and returns `false` on failure.
 */
export const setStorageItem = (key: string, value: string): boolean => {
  try {
    const storage = resolveLocalStorage()
    if (!storage || typeof storage.setItem !== "function") return false
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

/**
 * Safely remove a key from `localStorage`.
 */
export const removeStorageItem = (key: string): boolean => {
  try {
    const storage = resolveLocalStorage()
    if (!storage || typeof storage.removeItem !== "function") return false
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}

/**
 * Read and decode a JSON value from `localStorage` using `Schema.fromJsonString(schema)`.
 * Gracefully returns `Option.none()` when missing, during SSR, on storage exceptions,
 * on invalid JSON, or when stored JSON fails schema validation.
 */
export const getSchemaStorageItem = <A, E>(
  key: string,
  schema: Schema.Codec<A, E, never, never>
): Option.Option<A> => {
  const raw = getStorageItem(key)
  if (raw === null || raw.length === 0) return Option.none()
  try {
    const jsonCodec = Schema.fromJsonString(schema)
    return Schema.decodeUnknownOption(jsonCodec)(raw)
  } catch {
    return Option.none()
  }
}

export const getSchemaStorageItemOrNull = <A, E>(
  key: string,
  schema: Schema.Codec<A, E, never, never>
): A | null => Option.getOrNull(getSchemaStorageItem(key, schema))

/**
 * Validate and encode `value` via `Schema.fromJsonString(schema)` and write it to `localStorage`.
 * Returns `false` if SSR, schema encoding fails, or storage throws `SecurityError`/`QuotaExceededError`.
 */
export const setSchemaStorageItem = <A, E>(
  key: string,
  schema: Schema.Codec<A, E, never, never>,
  value: A
): boolean => {
  try {
    const storage = resolveLocalStorage()
    if (!storage || typeof storage.setItem !== "function") return false
    const jsonCodec = Schema.fromJsonString(schema)
    const encoded = Schema.encodeSync(jsonCodec)(value)
    storage.setItem(key, encoded)
    return true
  } catch {
    return false
  }
}

export const BrowserStorage = {
  getItem: getStorageItem,
  getItemOption: getStorageItemOption,
  setItem: setStorageItem,
  removeItem: removeStorageItem,
  getSchemaItem: getSchemaStorageItem,
  getSchemaItemOrNull: getSchemaStorageItemOrNull,
  setSchemaItem: setSchemaStorageItem
} as const
