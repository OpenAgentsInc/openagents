export interface FusesPolicyVerificationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly checkedFuses: readonly string[];
}

export interface MainWindowSecurityAnalysisResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly browserWindowCount: number;
}

export interface BridgeIpcSecurityAnalysisResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly usesTrustedIpc: boolean;
}

export interface DesktopSecurityVerificationResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly fuses: FusesPolicyVerificationResult;
  readonly mainWindow: MainWindowSecurityAnalysisResult;
  readonly bridgeIpc: BridgeIpcSecurityAnalysisResult;
}

export declare const REQUIRED_ELECTRON_FUSES: Readonly<{
  readonly RunAsNode: false;
  readonly EnableCookieEncryption: true;
  readonly EnableNodeOptionsEnvironmentVariable: false;
  readonly EnableNodeCliInspectArguments: false;
  readonly EnableEmbeddedAsarIntegrityValidation: true;
  readonly OnlyLoadAppFromAsar: true;
  readonly LoadBrowserProcessSpecificV8Snapshot: false;
  readonly GrantFileProtocolExtraPrivileges: false;
}>;

export declare const REQUIRED_WEB_PREFERENCES: Readonly<{
  readonly sandbox: true;
  readonly contextIsolation: true;
  readonly nodeIntegration: false;
  readonly webSecurity: true;
  readonly allowRunningInsecureContent: false;
}>;

export declare const FORBIDDEN_IPC_MAIN_METHODS: Set<string>;
export declare const DEFAULT_FUSES_POLICY_PATH: string;
export declare const DEFAULT_MAIN_ENTRY_PATH: string;
export declare const DEFAULT_BRIDGE_IPC_PATH: string;

export declare function verifyElectronFusesPolicy(
  policyInput: string | Record<string, unknown>,
  filename?: string,
): FusesPolicyVerificationResult;

export declare function analyzeMainWindowSecurity(
  source: string,
  filename?: string,
): MainWindowSecurityAnalysisResult;

export declare function analyzeBridgeIpcSecurity(
  source: string,
  filename?: string,
): BridgeIpcSecurityAnalysisResult;

export declare function verifyDesktopSecurity(options?: {
  readonly fusesPolicyPath?: string;
  readonly mainEntryPath?: string;
  readonly bridgeIpcPath?: string;
}): DesktopSecurityVerificationResult;
