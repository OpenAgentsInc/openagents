import type { Plugin } from "vite"

export interface CoaxWgslShaderEntries {
  readonly vertices: Array<string>
  readonly fragments: Array<string>
  readonly computes: Array<string>
}

export interface CoaxWgslParsedRequest {
  readonly filePath: string
  readonly vertices?: string | undefined
  readonly fragments?: string | undefined
  readonly computes?: string | undefined
  readonly bindings?: string | undefined
  readonly strip?: string | undefined
  readonly uniformBytes?: number | undefined
}

export interface CoaxWgslCompileOptions {
  readonly root?: string | undefined
  readonly coaxBin?: string | undefined
  readonly vertices?: string | undefined
  readonly fragments?: string | undefined
  readonly computes?: string | undefined
  readonly bindings?: string | undefined
  readonly strip?: string | undefined
  readonly uniformBytes?: number | undefined
  readonly writeGenerated?: boolean | undefined
}

export interface CoaxWgslPluginOptions {
  readonly root?: string | undefined
  readonly coaxBin?: string | undefined
}

export declare function inferCoaxShaderEntries(source: string): CoaxWgslShaderEntries
export declare function parseCoaxWgslRequest(id: string): CoaxWgslParsedRequest | null
export declare function compileCoaxWgsl(coaxFile: string, options?: CoaxWgslCompileOptions): string
export declare function coaxWgslPlugin(pluginOptions?: CoaxWgslPluginOptions): Plugin
export declare const vitePluginCoaxWgsl: typeof coaxWgslPlugin
export default coaxWgslPlugin
