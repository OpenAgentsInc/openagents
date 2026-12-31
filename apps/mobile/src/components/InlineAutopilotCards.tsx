import { useRef, useState } from "react";
import { createAssistantSyncClient } from "@openagentsinc/client-runtime";
import { getPlatformBridge, type PairedHostRecord, type RoutineRecord } from "@openagentsinc/app-contracts";
import {
  buildRoutineRecordFromOffer,
  buildSecretProvidedNotice,
  isValidSecretKey,
  type RoutineOfferDirective,
  type SecretRequestDirective,
  toSecretStorageKey,
} from "@openagentsinc/shared/app";
import { OABridge } from "app-oabridge";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import { loadHostCatalog } from "../host/hostClient.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { HIT_TARGET, RADIUS, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface MobileSecretStoreWriter {
  readonly setSecureItem: (key: string, value: string) => void | boolean;
}

export type SaveMobileSecretResult =
  | { readonly ok: true; readonly key: string; readonly storageKey: string; readonly notice: string }
  | { readonly ok: false; readonly error: string };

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
  readonly onEnableRoutine?: (routine: RoutineRecord) => Promise<RoutineRecord | void> | RoutineRecord | void;
  readonly onEnabled?: (routine: RoutineRecord) => void;
  readonly onDismiss?: () => void;
  readonly host?: PairedHostRecord | null;
}

const CARD_LAYOUT = { padding: SPACING.md, gap: SPACING.sm, borderWidth: 1 } as const;
const CARD_STYLE = { background: THEME.surface0, borderColor: THEME.border, cornerRadius: RADIUS.container } as const;
const PRIMARY_CTA_LAYOUT = {
  alignItems: "center" as const, justifyContent: "center" as const,
  minHeight: HIT_TARGET, paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm,
};
const INPUT_ROW_LAYOUT = {
  flexDirection: "row" as const, alignItems: "center" as const, gap: SPACING.xs,
  paddingHorizontal: SPACING.sm, minHeight: HIT_TARGET, borderWidth: 1,
};
const INPUT_ROW_STYLE = { background: THEME.bg, borderColor: THEME.borderStrong, cornerRadius: RADIUS.container } as const;

function resolveMobileSecretWriter(override?: MobileSecretStoreWriter | null): MobileSecretStoreWriter | null {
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
  if (!isValidSecretKey(key)) return { ok: false, error: "Invalid secret key name." };
  const trimmed = rawValue.trim();
  if (!trimmed) return { ok: false, error: "Enter a value before saving to Keychain." };
  const targetWriter = resolveMobileSecretWriter(writer);
  if (!targetWriter || typeof targetWriter.setSecureItem !== "function") {
    return { ok: false, error: "Keychain storage is unavailable on this device." };
  }
  const storageKey = toSecretStorageKey(key);
  try {
    if (targetWriter.setSecureItem(storageKey, trimmed) === false) {
      return { ok: false, error: "Keychain refused to store this secret. Verify Keychain access and retry." };
    }
  } catch {
    return { ok: false, error: "Keychain storage failed. Your secret was not saved." };
  }
  return { ok: true, key, storageKey, notice: buildSecretProvidedNotice(key) };
}

/** Applies a native `TextInput` edit against the raw secret buffer while masking display with bullets. */
export function applyMaskedSecretEdit(currentRaw: string, prevDisplayed: string, proposedDisplayed: string): string {
  let prefix = 0;
  const maxPrefix = Math.min(prevDisplayed.length, proposedDisplayed.length);
  while (prefix < maxPrefix && prevDisplayed[prefix] === proposedDisplayed[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < prevDisplayed.length - prefix &&
    suffix < proposedDisplayed.length - prefix &&
    prevDisplayed[prevDisplayed.length - 1 - suffix] === proposedDisplayed[proposedDisplayed.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const inserted = proposedDisplayed.slice(prefix, proposedDisplayed.length - suffix);
  return `${currentRaw.slice(0, prefix)}${inserted}${currentRaw.slice(Math.max(prefix, currentRaw.length - suffix))}`;
}

export async function enableMobileRoutineFromOffer(
  offer: RoutineOfferDirective,
  options?: { readonly onEnableRoutine?: MobileOfferRoutineCardProps["onEnableRoutine"]; readonly host?: PairedHostRecord | null },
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
  const host = options?.host !== undefined
    ? options.host
    : (catalog?.hosts.find((h) => h.serverId === catalog.activeServerId) ?? catalog?.hosts[0] ?? null);
  if (!host?.activeUrl || !host.sessionToken) {
    return { ok: false, error: "Pair a Desktop host to enable this routine." };
  }
  try {
    const client = createAssistantSyncClient({ baseUrl: host.activeUrl, token: host.sessionToken });
    return { ok: true, routine: await client.createRoutine(record) };
  } catch {
    return { ok: false, error: "Could not reach your paired Desktop. Try again when online." };
  }
}

export function MobileSecretRequestCard({ directive, onProvided, writer }: MobileSecretRequestCardProps) {
  const inputRef = useRef<TextInputRef | null>(null);
  const secretRef = useRef("");
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = () => {
    const result = saveMobileSecretToKeychain(directive.key, secretRef.current, writer);
    if (!result.ok) { setError(result.error); return; }
    secretRef.current = "";
    inputRef.current?.setText("");
    inputRef.current?.blur();
    setRevealed(false);
    setError(null);
    setSaved(true);
    onProvided?.(result.key);
  };

  return (
    <View layout={CARD_LAYOUT} style={CARD_STYLE}>
      <View layout={{ gap: SPACING.xxs }}>
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>{directive.label}</Text>
        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>{directive.key}</Text>
      </View>
      {directive.description ? (
        <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={19}>{directive.description}</Text>
      ) : null}
      {saved ? (
        <View layout={{ gap: SPACING.xxs }}>
          <Text color={THEME.ok} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>Saved to Keychain</Text>
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={12}>Stored locally · never added to chat transcript.</Text>
        </View>
      ) : (
        <View layout={{ gap: SPACING.sm }}>
          <View layout={INPUT_ROW_LAYOUT} style={INPUT_ROW_STYLE}>
            <TextInput
              ref={inputRef}
              verbatim={true}
              placeholder={directive.placeholder ?? "Enter secret…"}
              onBeforeTextChange={(edit) => {
                const nextRaw = revealed
                  ? edit.proposedText
                  : applyMaskedSecretEdit(secretRef.current, edit.text, edit.proposedText);
                secretRef.current = nextRaw;
                if (error) setError(null);
                return revealed ? nextRaw : "•".repeat(nextRaw.length);
              }}
              layout={{ flex: 1, minHeight: 36 }}
            />
            <Pressable
              onPress={() => {
                const next = !revealed;
                setRevealed(next);
                inputRef.current?.setText(next ? secretRef.current : "•".repeat(secretRef.current.length));
              }}
              accessibilityTitle={revealed ? "Hide secret" : "Show secret"}
              layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.xs }}
            >
              <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={12}>{revealed ? "Hide" : "Show"}</Text>
            </Pressable>
          </View>
          <Pressable onPress={handleSave} accessibilityTitle="Save to Keychain" layout={PRIMARY_CTA_LAYOUT} style={{ background: "#FFFFFF", cornerRadius: RADIUS.pill }}>
            <Text color="#000000" font={PSIONIC_FONTS.sans.semibold} fontSize={14}>Save to Keychain</Text>
          </Pressable>
          <Text color={error ? THEME.danger : THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={12}>
            {error ?? "Stored directly in Keychain — never enters chat history."}
          </Text>
        </View>
      )}
    </View>
  );
}

export function MobileOfferRoutineCard({ offer, onEnableRoutine, onEnabled, onDismiss, host }: MobileOfferRoutineCardProps) {
  const [status, setStatus] = useState<"idle" | "saving" | "enabled" | "dismissed">("idle");
  const [error, setError] = useState<string | null>(null);
  if (status === "dismissed") return null;

  const scheduleLabel = offer.timezone ? `${offer.cron} · ${offer.timezone}` : offer.cron;
  const handleEnable = async () => {
    if (status === "saving" || status === "enabled") return;
    setStatus("saving");
    setError(null);
    const result = await enableMobileRoutineFromOffer(offer, { onEnableRoutine, host });
    if (!result.ok) { setStatus("idle"); setError(result.error); return; }
    setStatus("enabled");
    onEnabled?.(result.routine);
  };

  return (
    <View layout={CARD_LAYOUT} style={CARD_STYLE}>
      <View layout={{ gap: SPACING.xxs }}>
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>{offer.name}</Text>
        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={12}>
          {offer.gateCommand ? `${scheduleLabel} · Runs when needed` : scheduleLabel}
        </Text>
      </View>
      {offer.description ? (
        <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={19}>{offer.description}</Text>
      ) : null}
      {status === "enabled" ? (
        <View layout={{ gap: SPACING.xxs }}>
          <Text color={THEME.ok} font={PSIONIC_FONTS.sans.semibold} fontSize={14}>Routine enabled</Text>
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.regular} fontSize={12}>Scheduled in Routines · editable anytime.</Text>
        </View>
      ) : (
        <View layout={{ gap: SPACING.xs }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.md }}>
            <Pressable
              onPress={() => void handleEnable()}
              disabled={status === "saving"}
              accessibilityTitle="Enable routine"
              layout={PRIMARY_CTA_LAYOUT}
              style={{ background: "#FFFFFF", cornerRadius: RADIUS.pill, opacity: status === "saving" ? 0.5 : 1 }}
            >
              <Text color="#000000" font={PSIONIC_FONTS.sans.semibold} fontSize={14}>
                {status === "saving" ? "Enabling…" : "Enable routine"}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => { setStatus("dismissed"); onDismiss?.(); }}
              disabled={status === "saving"}
              accessibilityTitle="Not now"
              layout={{ paddingHorizontal: SPACING.xs, paddingVertical: SPACING.sm }}
            >
              <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.medium} fontSize={14}>Not now</Text>
            </Pressable>
          </View>
          {error ? <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={12}>{error}</Text> : null}
        </View>
      )}
    </View>
  );
}
