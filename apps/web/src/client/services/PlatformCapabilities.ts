import { Query } from "effect/ui"
import { Context, Effect, Layer, Schema } from "effect"
import {
  ALL_CLOUD_CAPABILITIES,
  CloudPlatformCapabilities,
  LocalPlatformCapabilities,
  makeDesktopCapabilities,
  makeMobileCapabilities,
  makeSsrCapabilities,
  makeWebCapabilities,
  mergeDesktopHostCapabilities,
  PlatformCapabilitiesInfo,
  PlatformOS,
  PlatformSurface,
  type PlatformCapabilitiesOverrides
} from "@openagentsinc/shared/platform-capabilities.ts"
import { getInitialDesktopMeta, isDesktopHost } from "./DesktopBridge.ts"
import { getInitialMobileMeta, isMobileHost } from "./MobileBridge.ts"

export {
  ALL_CLOUD_CAPABILITIES,
  CloudPlatformCapabilities,
  LocalPlatformCapabilities,
  makeDesktopCapabilities,
  makeMobileCapabilities,
  makeSsrCapabilities,
  makeWebCapabilities,
  mergeDesktopHostCapabilities,
  PlatformCapabilitiesInfo,
  PlatformOS,
  PlatformSurface,
  type PlatformCapabilitiesOverrides
}

export const detectPlatformCapabilities = (): PlatformCapabilitiesInfo => {
  if (isDesktopHost()) {
    return makeDesktopCapabilities(getInitialDesktopMeta())
  }
  if (isMobileHost()) {
    return makeMobileCapabilities(getInitialMobileMeta())
  }
  return makeWebCapabilities()
}

export class PlatformCapabilities extends Context.Service<
  PlatformCapabilities,
  PlatformCapabilitiesInfo
>()("openagents/PlatformCapabilities") {
  static readonly web = makeWebCapabilities
  static readonly desktop = makeDesktopCapabilities
  static readonly mobile = makeMobileCapabilities
  static readonly ssr = makeSsrCapabilities
  static readonly detect = detectPlatformCapabilities

  static readonly layer = (
    info: PlatformCapabilitiesInfo
  ): Layer.Layer<PlatformCapabilities> =>
    Layer.succeed(PlatformCapabilities, PlatformCapabilities.of(info))

  static readonly layerWeb: Layer.Layer<PlatformCapabilities> = Layer.sync(
    PlatformCapabilities,
    () => PlatformCapabilities.of(makeWebCapabilities())
  )

  static readonly layerDesktop: Layer.Layer<PlatformCapabilities> = Layer.sync(
    PlatformCapabilities,
    () => PlatformCapabilities.of(makeDesktopCapabilities(getInitialDesktopMeta()))
  )

  static readonly layerMobile: Layer.Layer<PlatformCapabilities> = Layer.sync(
    PlatformCapabilities,
    () => PlatformCapabilities.of(makeMobileCapabilities(getInitialMobileMeta()))
  )

  static readonly layerSsr: Layer.Layer<PlatformCapabilities> = Layer.succeed(
    PlatformCapabilities,
    PlatformCapabilities.of(makeSsrCapabilities())
  )

  static readonly layerAuto: Layer.Layer<PlatformCapabilities> = Layer.sync(
    PlatformCapabilities,
    () => PlatformCapabilities.of(detectPlatformCapabilities())
  )
}

export class PlatformCapabilitiesQuery extends Query.Service<PlatformCapabilitiesQuery>()(
  "openagents/PlatformCapabilitiesQuery",
  {
    args: {},
    success: PlatformCapabilitiesInfo,
    error: Schema.Never,
    staleTime: "0 millis"
  }
) {
  static readonly layerFromService: Layer.Layer<
    PlatformCapabilitiesQuery,
    never,
    PlatformCapabilities
  > = this.toLayer(
    Effect.gen(function*() {
      const caps = yield* PlatformCapabilities
      return () => Effect.succeed(caps)
    })
  )

  static readonly layer = (
    info: PlatformCapabilitiesInfo
  ): Layer.Layer<PlatformCapabilitiesQuery> =>
    this.layerFromService.pipe(Layer.provide(PlatformCapabilities.layer(info)))

  static readonly layerWeb: Layer.Layer<PlatformCapabilitiesQuery> =
    this.layerFromService.pipe(Layer.provide(PlatformCapabilities.layerWeb))

  static readonly layerDesktop: Layer.Layer<PlatformCapabilitiesQuery> =
    this.layerFromService.pipe(Layer.provide(PlatformCapabilities.layerDesktop))

  static readonly layerMobile: Layer.Layer<PlatformCapabilitiesQuery> =
    this.layerFromService.pipe(Layer.provide(PlatformCapabilities.layerMobile))

  static readonly layerSsr: Layer.Layer<PlatformCapabilitiesQuery> =
    this.layerFromService.pipe(Layer.provide(PlatformCapabilities.layerSsr))

  static readonly layerAuto: Layer.Layer<PlatformCapabilitiesQuery> = this.toLayer(() =>
    Effect.sync(() => detectPlatformCapabilities())
  )
}
