import { registerHooks } from "node:module"

const HOOK_SYM = Symbol.for("@openagentsinc/coalesce-site/ts-hooks-installed")
const globalFlags = globalThis as Record<symbol, boolean | undefined>

if (!globalFlags[HOOK_SYM]) {
  globalFlags[HOOK_SYM] = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith(".coax?wgsl")) {
        return {
          url: 'data:text/javascript,export default { wgsl: "" };',
          shortCircuit: true
        }
      }
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
          const tsSpecifier = `${specifier.slice(0, -3)}.ts`
          try {
            return nextResolve(tsSpecifier, context)
          } catch {
            // Fall through to original error
          }
        }
        throw err
      }
    }
  })
}
