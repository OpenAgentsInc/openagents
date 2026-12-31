import { createAssistantSyncClient } from "@openagentsinc/client-runtime";
import {
  getPlatformBridge,
  type PairedHostRecord,
  type RoutineRecord,
} from "@openagentsinc/app-contracts";
import {
  buildRoutineRecordFromOffer,
  type RoutineOfferDirective,
  type SecretRequestDirective,
} from "@openagentsinc/shared/app";
import {
  applyMaskedSecretEdit,
  saveNativeSecretToKeychain,
  type NativeSecretStoreWriter,
  type SaveSecretResult,
} from "@openagentsinc/ui-kit/models";
import {
  OfferRoutineCard,
  SecretRequestCard,
} from "@openagentsinc/ui-kit/native";
import { OABridge } from "app-oabridge";
import { loadHostCatalog } from "../host/hostClient.ts";

export { applyMaskedSecretEdit };

export type MobileSecretStoreWriter = NativeSecretStoreWriter;
export type SaveMobileSecretResult = SaveSecretResult;

export type EnableMobileRoutineResult =
  | { readonly ok: true; readonly routine: RoutineRecord }
  | { readonly ok: false; readonly error: string };

export interface MobileSecretRequestCardProps {
  readonly directive: SecretRequestDirective;
  readonly onProvided?: (key: string) => void;
  readonly writer?: MobileSecretStoreWriter | null;
}

export interface MobileOfferRoutineCardProps {
  readonly offer: RoutineOfferDirective;
  readonly onEnableRoutine?: (
    routine: RoutineRecord,
  ) => Promise<RoutineRecord | void> | RoutineRecord | void;
  readonly onEnabled?: (routine: RoutineRecord) => void;
  readonly onDismiss?: () => void;
  readonly host?: PairedHostRecord | null;
}

function resolveMobileSecretWriter(
  override?: MobileSecretStoreWriter | null,
): MobileSecretStoreWriter | null {
  if (override !== undefined) return override;
  const bridge = getPlatformBridge();
  if (bridge && typeof bridge.setSecureItem === "function") return bridge;
  return OABridge && typeof OABridge.setSecureItem === "function" ? OABridge : null;
}

/** Fail-closed Keychain write helper; never echoes the secret value in results or errors. */
export function saveMobileSecretToKeychain(
  key: string,
  rawValue: string,
  writer?: MobileSecretStoreWriter | null,
): SaveMobileSecretResult {
  return saveNativeSecretToKeychain(key, rawValue, resolveMobileSecretWriter(writer));
}

export async function enableMobileRoutineFromOffer(
  offer: RoutineOfferDirective,
  options?: {
    readonly onEnableRoutine?: MobileOfferRoutineCardProps["onEnableRoutine"];
    readonly host?: PairedHostRecord | null;
  },
): Promise<EnableMobileRoutineResult> {
  const record = buildRoutineRecordFromOffer(offer);
  if (options?.onEnableRoutine) {
    try {
      const saved = await options.onEnableRoutine(record);
      return { ok: true, routine: saved ?? record };
    } catch {
      return { ok: false, error: "Could not enable this routine. Try again." };
    }
  }
  const catalog = options?.host === undefined ? loadHostCatalog() : null;
  const host =
    options?.host !== undefined
      ? options.host
      : (catalog?.hosts.find((h) => h.serverId === catalog.activeServerId) ??
        catalog?.hosts[0] ??
        null);
  if (!host?.activeUrl || !host.sessionToken) {
    return { ok: false, error: "Pair a Desktop host to enable this routine." };
  }
  try {
    const client = createAssistantSyncClient({
      baseUrl: host.activeUrl,
      token: host.sessionToken,
    });
    return { ok: true, routine: await client.createRoutine(record) };
  } catch {
    return { ok: false, error: "Could not reach your paired Desktop. Try again when online." };
  }
}

export function MobileSecretRequestCard({
  directive,
  onProvided,
  writer,
}: MobileSecretRequestCardProps) {
  return (
    <SecretRequestCard
      directive={directive}
      onProvided={onProvided}
      writer={resolveMobileSecretWriter(writer)}
    />
  );
}

export function MobileOfferRoutineCard({
  offer,
  onEnableRoutine,
  onEnabled,
  onDismiss,
  host,
}: MobileOfferRoutineCardProps) {
  const handleEnable = async (record: RoutineRecord): Promise<RoutineRecord> => {
    const result = await enableMobileRoutineFromOffer(offer, { onEnableRoutine, host });
    if (!result.ok) {
      throw new Error(result.error);
    }
    return result.routine ?? record;
  };

  return (
    <OfferRoutineCard
      offer={offer}
      onEnableRoutine={handleEnable}
      onEnabled={onEnabled}
      onDismiss={onDismiss}
    />
  );
}
