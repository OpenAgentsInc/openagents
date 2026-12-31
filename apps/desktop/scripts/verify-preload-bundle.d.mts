export interface InterfaceKeyDescriptor {
  readonly name: string;
  readonly optional: boolean;
  readonly kind: "method" | "property";
}

export interface PreloadAstAnalysisResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly requiredModules: readonly string[];
}

export interface PreloadSandboxExecutionResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly exposedKeys: readonly string[];
  readonly runtimeRequiredModules: readonly string[];
  readonly apiMethodCount: number;
  readonly bridgeMethodCount: number;
}

export interface PreloadBundleVerificationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly requiredModules: readonly string[];
  readonly apiMethodCount: number;
  readonly bridgeMethodCount: number;
}

export declare const ALLOWED_SANDBOX_MODULES: Set<string>;
export declare const DEFAULT_PRELOAD_BUNDLE_PATH: string;
export declare const DEFAULT_CONTRACTS_PATH: string;

export declare function extractInterfaceKeys(
  contractsSource: string,
  interfaceName: string,
): InterfaceKeyDescriptor[];

export declare function analyzePreloadAst(
  source: string,
  filename?: string,
): PreloadAstAnalysisResult;

export declare function executePreloadInSandbox(
  source: string,
  options?: {
    readonly filename?: string;
    readonly expectedApiKeys?: readonly InterfaceKeyDescriptor[];
    readonly expectedBridgeKeys?: readonly InterfaceKeyDescriptor[];
  },
): PreloadSandboxExecutionResult;

export declare function verifyPreloadBundle(options?: {
  readonly bundlePath?: string;
  readonly contractsPath?: string;
  readonly expectedApiKeys?: readonly InterfaceKeyDescriptor[];
  readonly expectedBridgeKeys?: readonly InterfaceKeyDescriptor[];
}): PreloadBundleVerificationResult;
