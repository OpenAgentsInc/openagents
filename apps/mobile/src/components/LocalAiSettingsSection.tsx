import { useCallback, useEffect, useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import {
  formatBytesCompact,
  formatThermalLabel,
  getLocalAiStatusSnapshot,
  LOCAL_MODEL_PACKS,
  MAX_BACKGROUND_GPU_DRAIN_MS,
  removeLocalModelPack,
  shortSha256,
  triggerLocalAiHaptic,
  updateLocalAiPrefs,
  verifyInstalledModelWeight,
  type LocalAiPrefs,
  type LocalAiStatusSnapshot,
  type LocalModelPackId,
  type LocalModelPackStatus,
} from "../host/localAi.ts";
import { PillBadge, type BadgeTone } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { GroupedRow, GroupedSection, TogglePill } from "../ui/Grouped.tsx";
import { Icon } from "../ui/Icon.tsx";
import { THEME } from "../ui/theme.ts";

function admissionBadge(pack: LocalModelPackStatus): {
  readonly label: string;
  readonly tone: BadgeTone;
} {
  if (pack.loaded) return { label: "Loaded", tone: "ok" };
  if (pack.installed) return { label: "Installed", tone: "accent" };
  switch (pack.admission.verdict) {
    case "admitted":
      return { label: "Ready", tone: "ok" };
    case "refused_thermal":
      return { label: "Thermal", tone: "warn" };
    case "refused_headroom":
      return { label: "Low RAM", tone: "danger" };
    default:
      return { label: "Unverified", tone: "neutral" };
  }
}

export interface LocalAiSettingsSectionProps {
  /** Optional hook to download a weight pack into `Documents/models/` and return its local path. */
  readonly onDownloadPack?: (
    packId: LocalModelPackId,
    downloadUrl: string,
    expectedSha256: string,
  ) => Promise<{ readonly ok: boolean; readonly path?: string; readonly error?: string }>;
  /** Optional callback fired whenever user updates Local AI preferences. */
  readonly onPrefsChanged?: (prefs: LocalAiPrefs) => void;
  /** Optional status banner callback matching PsionicSettingsScreen feedback toast. */
  readonly onFeedback?: (message: string) => void;
}

export function LocalAiSettingsSection(props: LocalAiSettingsSectionProps) {
  const [snapshot, setSnapshot] = useState<LocalAiStatusSnapshot>(() => getLocalAiStatusSnapshot());
  const [busyPackId, setBusyPackId] = useState<LocalModelPackId | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string) => {
      setInlineNotice(msg);
      props.onFeedback?.(msg);
    },
    [props],
  );

  const refresh = useCallback(() => {
    setSnapshot(getLocalAiStatusSnapshot());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const applyPrefsPatch = useCallback(
    (patch: Partial<LocalAiPrefs>, message: string) => {
      triggerLocalAiHaptic("light");
      const next = updateLocalAiPrefs(patch);
      props.onPrefsChanged?.(next);
      refresh();
      notify(message);
    },
    [notify, props, refresh],
  );

  const handleDownloadPack = useCallback(
    async (pack: LocalModelPackStatus) => {
      if (busyPackId !== null) return;
      if (!pack.admission.admitted) {
        triggerLocalAiHaptic("warning");
        notify(
          pack.admission.verdict === "refused_thermal"
            ? `${pack.spec.name} paused — device thermal state too high`
            : `${pack.spec.name} blocked — insufficient free RAM headroom`,
        );
        return;
      }

      setBusyPackId(pack.spec.id);
      triggerLocalAiHaptic("medium");
      try {
        if (!props.onDownloadPack) {
          notify(
            `Place verified ${pack.spec.name} (${formatBytesCompact(pack.spec.expectedBytes)}) in Documents/models/`,
          );
          return;
        }
        const res = await props.onDownloadPack(
          pack.spec.id,
          pack.spec.downloadUrl,
          pack.spec.expectedSha256,
        );
        if (!res.ok || !res.path) {
          notify(res.error ?? `Download cancelled for ${pack.spec.name}`);
          return;
        }
        const verification = await verifyInstalledModelWeight(res.path, pack.spec.expectedSha256);
        if (!verification.verified) {
          await removeLocalModelPack(pack.spec.id);
          triggerLocalAiHaptic("warning");
          notify(`Rejected ${pack.spec.name}: SHA-256 mismatch`);
          return;
        }
        triggerLocalAiHaptic("success");
        notify(`${pack.spec.name} verified & ready`);
      } finally {
        setBusyPackId(null);
        refresh();
      }
    },
    [busyPackId, notify, props, refresh],
  );

  const handleRemovePack = useCallback(
    async (pack: LocalModelPackStatus) => {
      if (busyPackId !== null) return;
      setBusyPackId(pack.spec.id);
      triggerLocalAiHaptic("medium");
      try {
        const res = await removeLocalModelPack(pack.spec.id);
        if (res.ok) {
          notify(
            res.freedBytes > 0
              ? `Removed ${pack.spec.name} · freed ${formatBytesCompact(res.freedBytes)}`
              : `Removed ${pack.spec.name}`,
          );
        } else {
          notify(`Could not remove ${pack.spec.name}`);
        }
      } finally {
        setBusyPackId(null);
        refresh();
      }
    },
    [busyPackId, notify, refresh],
  );

  const prefs = snapshot.prefs;
  const caps = snapshot.capabilities;

  return (
    <View layout={{ gap: 12 }}>
      <GroupedSection
        title="On-Device Local AI"
        footer="Optional offline fallback. Off by default with zero startup or weight overhead."
      >
        <GroupedRow
          title="Enable Local AI"
          subtitle="Offline recaps, titles, and dictation cleanup"
          trailing={
            <TogglePill
              value={prefs.enabled}
              onToggle={(next) =>
                applyPrefsPatch(
                  { enabled: next },
                  next ? "On-device Local AI enabled" : "On-device Local AI disabled",
                )
              }
            />
          }
        />

        <GroupedRow
          title="Apple FoundationModels"
          subtitle="Zero-download iOS 26+ recaps & titles"
          badge={
            <PillBadge
              label={snapshot.appleFmAvailable ? "iOS 26+ Ready" : "Fallback"}
              tone={snapshot.appleFmAvailable ? "ok" : "neutral"}
              mono={true}
            />
          }
          trailing={
            prefs.enabled ? (
              <TogglePill
                value={prefs.useAppleFoundationModels}
                onToggle={(next) =>
                  applyPrefsPatch(
                    { useAppleFoundationModels: next },
                    next ? "Apple FoundationModels enabled" : "Using extractive fallback",
                  )
                }
              />
            ) : undefined
          }
        />

        {prefs.enabled ? (
          <GroupedRow
            title="Wi-Fi Only Downloads"
            subtitle="Require Wi-Fi before fetching weight packs"
            trailing={
              <TogglePill
                value={!prefs.allowCellularDownloads}
                onToggle={(wifiOnly) =>
                  applyPrefsPatch(
                    { allowCellularDownloads: !wifiOnly },
                    wifiOnly ? "Downloads restricted to Wi-Fi" : "Cellular downloads allowed",
                  )
                }
              />
            }
          />
        ) : null}
      </GroupedSection>

      {prefs.enabled ? (
        <View layout={{ gap: 8 }}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 6,
            }}
          >
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.sans.semibold}
              fontSize={12}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Optional Weight Packs
            </Text>
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {`${formatBytesCompact(snapshot.totalInstalledBytes)} · <= ${MAX_BACKGROUND_GPU_DRAIN_MS}ms drain`}
            </Text>
          </View>

          {(snapshot.packs.length > 0 ? snapshot.packs : []).map((pack) => {
            const badge = admissionBadge(pack);
            const isBusy = busyPackId === pack.spec.id;
            return (
              <View
                key={pack.spec.id}
                layout={{ padding: 14, gap: 10, borderWidth: 1 }}
                style={{
                  background: THEME.surface1,
                  borderColor: pack.installed ? THEME.accentBorder : THEME.border,
                  cornerRadius: 16,
                }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
                    <Icon
                      name="cpu"
                      size={15}
                      color={pack.installed ? THEME.accent : THEME.inkSecondary}
                    />
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text
                        color={THEME.inkPrimary}
                        font={PSIONIC_FONTS.sans.semibold}
                        fontSize={14}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {pack.spec.name}
                      </Text>
                      <Text
                        color={THEME.inkSecondary}
                        font={PSIONIC_FONTS.sans.regular}
                        fontSize={12}
                        numberOfLines={1}
                        iosRenderer="core-text"
                      >
                        {pack.spec.role}
                      </Text>
                    </View>
                  </View>

                  <PillBadge label={badge.label} tone={badge.tone} mono={true} />
                </View>

                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    color={THEME.inkMuted}
                    font={PSIONIC_FONTS.mono.regular}
                    fontSize={11}
                    numberOfLines={1}
                    iosRenderer="core-text"
                  >
                    {`${formatBytesCompact(pack.sizeBytes ?? pack.spec.expectedBytes)} · sha256:${shortSha256(pack.spec.expectedSha256)}`}
                  </Text>

                  {pack.installed ? (
                    <Button
                      label={isBusy ? "Removing..." : "Remove"}
                      variant="danger"
                      size="sm"
                      disabled={busyPackId !== null}
                      onPress={() => void handleRemovePack(pack)}
                    />
                  ) : (
                    <Button
                      label={isBusy ? "Verifying..." : "Download"}
                      variant={pack.admission.admitted ? "accent" : "secondary"}
                      size="sm"
                      disabled={busyPackId !== null || !pack.admission.admitted}
                      onPress={() => void handleDownloadPack(pack)}
                    />
                  )}
                </View>
              </View>
            );
          })}

          {caps ? (
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 6,
                paddingHorizontal: 6,
              }}
            >
              <PillBadge
                label={`Thermal: ${formatThermalLabel(caps.thermalState)}`}
                tone={caps.thermalState >= 2 ? "warn" : "neutral"}
                mono={true}
              />
              {caps.availHeadroomBytes > 0 ? (
                <PillBadge
                  label={`RAM: ${formatBytesCompact(caps.availHeadroomBytes)}`}
                  tone="neutral"
                  mono={true}
                />
              ) : null}
              <PillBadge
                label={caps.metalAvailable ? "Metal" : caps.vulkanAvailable ? "Vulkan" : "NEON"}
                tone="accent"
                mono={true}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {inlineNotice && !props.onFeedback ? (
        <View
          layout={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.borderStrong,
            cornerRadius: 10,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            numberOfLines={2}
          >
            {inlineNotice}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export { LOCAL_MODEL_PACKS };
