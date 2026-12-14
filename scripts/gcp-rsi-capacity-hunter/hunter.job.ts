import * as Effect from "effect/Effect"
import { loadConfigFromEnv, runHunterTick } from "./hunter.ts"

/**
 * Effect-native Cloud Run Job entrypoint used when `HUNTER_IMAGE_MODE=local`
 * builds and pushes the container directly via local Docker / BuildKit.
 */
export default Effect.succeed({
  run: Effect.promise(() => runHunterTick(loadConfigFromEnv([]))).pipe(Effect.orDie)
})
