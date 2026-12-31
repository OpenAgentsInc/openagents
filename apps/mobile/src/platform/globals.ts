// Must load first before any module that touches runtime globals.
// Installs Nitro UI's fetch and timer globals in Release builds.
import "nitro-ui-runtime";
import { registerPlatformFetch } from "./runtimeFetch.ts";

/**
 * Nitro UI's native fetch, captured before Effect loads.
 * Dev bundles execute as one unwrapped script, so effect/http's top-level `fetch` export
 * would otherwise overwrite `globalThis.fetch`.
 */
export const platformFetch: typeof globalThis.fetch = globalThis.fetch;
registerPlatformFetch(platformFetch);

// Nitro UI's native clearTimeout/clearInterval throw on undefined/null IDs.
const nitroClearTimeout = globalThis.clearTimeout;
const nitroClearInterval = globalThis.clearInterval;
globalThis.clearTimeout = ((id?: Parameters<typeof clearTimeout>[0]) => {
  if (id !== undefined && id !== null) nitroClearTimeout(id);
}) as typeof clearTimeout;
globalThis.clearInterval = ((id?: Parameters<typeof clearInterval>[0]) => {
  if (id !== undefined && id !== null) nitroClearInterval(id);
}) as typeof clearInterval;

// Effect's scheduler and binary helpers expect setImmediate/clearImmediate on Android Hermes.
if (typeof globalThis.setImmediate !== "function") {
  (globalThis as unknown as { setImmediate: unknown }).setImmediate = (
    callback: (...args: Array<unknown>) => void,
    ...args: Array<unknown>
  ) => setTimeout(() => callback(...args), 0);
  (globalThis as unknown as { clearImmediate: unknown }).clearImmediate = clearTimeout;
}

type FormDataValue = string | Blob;

/** Minimal FormData for Effect HttpApiClient and Nitro multipart uploads. */
class NitroFormData {
  readonly #entries: Array<[string, FormDataValue]> = [];
  append(name: string, value: FormDataValue): void {
    this.#entries.push([name, value]);
  }
  set(name: string, value: FormDataValue): void {
    this.delete(name);
    this.append(name, value);
  }
  delete(name: string): void {
    for (let index = this.#entries.length - 1; index >= 0; index--) {
      if (this.#entries[index]![0] === name) this.#entries.splice(index, 1);
    }
  }
  get(name: string): FormDataValue | null {
    return this.#entries.find(([key]) => key === name)?.[1] ?? null;
  }
  getAll(name: string): Array<FormDataValue> {
    return this.#entries.filter(([key]) => key === name).map(([, value]) => value);
  }
  has(name: string): boolean {
    return this.#entries.some(([key]) => key === name);
  }
  forEach(callback: (value: FormDataValue, name: string, parent: NitroFormData) => void): void {
    for (const [name, value] of this.#entries) callback(value, name, this);
  }
  *entries(): IterableIterator<[string, FormDataValue]> {
    yield* this.#entries;
  }
  [Symbol.iterator](): IterableIterator<[string, FormDataValue]> {
    return this.entries();
  }
}

if (typeof globalThis.FormData === "undefined") {
  (globalThis as unknown as { FormData: unknown }).FormData = NitroFormData;
}
