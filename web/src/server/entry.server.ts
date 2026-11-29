/// <reference types="@effect/ui/html/HtmlServerViteDocument" />
import { createOpenAgentsServerLayer } from "./createServerLayer.ts"

export default createOpenAgentsServerLayer()

export const prerender: ReadonlyArray<string> = []
