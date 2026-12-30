import { useCallback, useEffect, useMemo } from "react";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  ScrollView,
  ScrollViewContent,
  TapGestureRecognizer,
  Text,
  View,
} from "nitro-ui-renderer";
import type { FenixBuiltinCoreId } from "../../runtime/fenix.ts";
import {
  backendBadgeLabel,
  formatMegabytes,
  thermalStateLabel,
  type LocalModelEntry,
  type ZealotBackendPreference,
} from "../../runtime/localAi.ts";
import { waveN2Registry } from "../../state/atoms.ts";
import {
  appleFmRecapAtom,
  bootstrapLocalAiState,
  checkDefaultModelAdmission,
  drainStressResultAtom,
  fenixCartridgesAtom,
  fenixLastReceiptAtom,
  fenixStatusAtom,
  gymBusyAtom,
  gymErrorAtom,
  hwCapabilitiesAtom,
  localModelsAtom,
  modelAdmissionAtom,
  runAppleFmRecapDemo,
  runDrainStressBenchmark,
  runFenixCoreDemo,
  selectZealotBackend,
} from "../../state/localAiAtoms.ts";
import { VoiceCallCard } from "../voice/VoiceCallCard.tsx";

interface ActionPillProps {
  readonly label: string;
  readonly tone: "cyan" | "emerald" | "amber" | "neutral";
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly grow?: boolean;
  readonly onPress: () => void;
}

function ActionPill({
  label,
  tone,
  active = false,
  disabled = false,
  grow = false,
  onPress,
}: ActionPillProps) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (!disabled) onPress();
    };
    return [tap];
  }, [disabled, onPress]);

  const palette =
    tone === "cyan"
      ? {
          bg: active ? "#123445" : "#0E2936",
          border: "#22D3EE",
          fg: "#22D3EE",
        }
      : tone === "emerald"
        ? {
            bg: active ? "#0D352B" : "#0A2821",
            border: "#34D399",
            fg: "#34D399",
          }
        : tone === "amber"
          ? {
              bg: active ? "#382A0B" : "#271E08",
              border: "#FBBF24",
              fg: "#FBBF24",
            }
          : {
              bg: active ? "#142632" : "#12161D",
              border: active ? "#22D3EE" : "#1E242D",
              fg: active ? "#22D3EE" : "#CBD5E1",
            };

  return (
    <View
      layout={{
        flexGrow: grow ? 1 : 0,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 11,
        paddingVertical: 8,
        borderWidth: 1,
      }}
      style={{
        background: palette.bg,
        borderColor: palette.border,
        cornerRadius: 8,
        opacity: disabled ? 0.5 : 1,
      }}
      gestureRecognizers={gestures}
    >
      <Text
        color={palette.fg}
        fontSize={12}
        fontWeight="semibold"
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
    </View>
  );
}

function MetricRow({
  label,
  value,
  valueColor = "#E2E8F0",
}: {
  readonly label: string;
  readonly value: string;
  readonly valueColor?: string;
}) {
  return (
    <View
      layout={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 10,
      }}
    >
      <Text
        color="#94A3B8"
        fontSize={12}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {label}
      </Text>
      <Text
        color={valueColor}
        fontSize={12}
        fontWeight="semibold"
        numberOfLines={1}
        ellipsizeMode="tail"
        iosRenderer="core-text"
        layout={{ flexShrink: 1 }}
      >
        {value}
      </Text>
    </View>
  );
}

function shortSha(sha: string): string {
  if (!sha) return "pending";
  if (sha.length <= 16) return sha;
  return `${sha.slice(0, 8)}…${sha.slice(-8)}`;
}

function thermalToneColor(state: number): string {
  if (state <= 0) return "#34D399";
  if (state === 1) return "#FBBF24";
  return "#F87171";
}

function ModelInventoryRow({ model }: { readonly model: LocalModelEntry }) {
  const statusBadge = model.loaded
    ? { label: "LOADED", fg: "#34D399", bg: "#0A2821", border: "#10B981" }
    : model.installed
      ? { label: "INSTALLED", fg: "#22D3EE", bg: "#0E2936", border: "#0891B2" }
      : model.pinned
        ? { label: "PINNED", fg: "#FBBF24", bg: "#271E08", border: "#B45309" }
        : { label: "NOT INSTALLED", fg: "#94A3B8", bg: "#141820", border: "#1E242D" };

  return (
    <View
      layout={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 10,
        padding: 10,
        borderWidth: 1,
      }}
      style={{
        background: "#05070A",
        borderColor: "#1E242D",
        cornerRadius: 10,
      }}
    >
      <View layout={{ flexDirection: "column", gap: 3, flexShrink: 1 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            color="#F8FAFC"
            fontSize={13}
            fontWeight="semibold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {model.name}
          </Text>
          <View
            layout={{ paddingHorizontal: 6, paddingVertical: 1, borderWidth: 1 }}
            style={{
              background: "#0B0D10",
              borderColor: "#1E242D",
              cornerRadius: 6,
            }}
          >
            <Text
              color="#94A3B8"
              fontSize={9}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {model.format}
            </Text>
          </View>
        </View>
        <Text
          color="#64748B"
          fontSize={11}
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
        >
          {`SHA-256 pin: ${shortSha(model.expectedSha256)}`}
        </Text>
      </View>

      <View
        layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
        style={{
          background: statusBadge.bg,
          borderColor: statusBadge.border,
          cornerRadius: 999,
        }}
      >
        <Text
          color={statusBadge.fg}
          fontSize={9}
          fontWeight="bold"
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {statusBadge.label}
        </Text>
      </View>
    </View>
  );
}

const BACKEND_OPTIONS: ReadonlyArray<{
  readonly id: ZealotBackendPreference;
  readonly label: string;
}> = [
  { id: 0, label: "Auto" },
  { id: 1, label: "Metal" },
  { id: 2, label: "NEON" },
];

const FENIX_DEMO_BUTTONS: ReadonlyArray<{
  readonly coreId: FenixBuiltinCoreId;
  readonly label: string;
}> = [
  { coreId: "psi-core:ast-delim-balance", label: "AST Balance" },
  { coreId: "psi-core:secret-entropy-luhn", label: "Secret Scan" },
  { coreId: "psi-core:diff-hunk-offsets", label: "Diff Hunks" },
];

const FALLBACK_MODELS: ReadonlyArray<LocalModelEntry> = [
  {
    id: "zealot-q8",
    name: "Zealot-Q8",
    format: "ZQ8V0001",
    installed: false,
    loaded: false,
    pinned: true,
    expectedSha256: "",
  },
  {
    id: "dragoon-compact-300m",
    name: "Dragoon-Compact-300M",
    format: "DQ8V0001",
    installed: false,
    loaded: false,
    pinned: true,
    expectedSha256: "",
  },
  {
    id: "qwen3-q8",
    name: "Qwen3-Q8",
    format: "GGUF",
    installed: false,
    loaded: false,
    pinned: true,
    expectedSha256: "",
  },
];

function GymScreenContent() {
  const hw = useAtomValue(hwCapabilitiesAtom);
  const admission = useAtomValue(modelAdmissionAtom);
  const drainStress = useAtomValue(drainStressResultAtom);
  const models = useAtomValue(localModelsAtom);
  const appleRecap = useAtomValue(appleFmRecapAtom);
  const fenixStatus = useAtomValue(fenixStatusAtom);
  const fenixCartridges = useAtomValue(fenixCartridgesAtom);
  const fenixReceipt = useAtomValue(fenixLastReceiptAtom);
  const busy = useAtomValue(gymBusyAtom);
  const error = useAtomValue(gymErrorAtom);

  useEffect(() => {
    void bootstrapLocalAiState();
  }, []);

  const handleRefresh = useCallback(() => {
    void bootstrapLocalAiState();
  }, []);

  const handleDrainStress = useCallback(() => {
    void runDrainStressBenchmark();
  }, []);

  const handleAdmissionCheck = useCallback(() => {
    checkDefaultModelAdmission();
  }, []);

  const handleAppleFmRecap = useCallback(() => {
    void runAppleFmRecapDemo();
  }, []);

  const displayedModels = models.length > 0 ? models : FALLBACK_MODELS;
  const activeBadge = backendBadgeLabel(hw?.activeBackendId);
  const preferredBackend: ZealotBackendPreference = hw?.preferredBackend ?? 0;

  const installedCartridgeCount =
    fenixStatus?.installedCount ??
    fenixCartridges.filter((entry) => entry.kind === "cartridge").length;
  const builtinCoreCount = fenixStatus?.builtinCores.length ?? 4;

  return (
    <ScrollView
      showsVerticalScrollIndicator={true}
      contentInsetAdjustmentBehavior="never"
      layout={{ flexGrow: 1 }}
      style={{ background: "#000000" }}
    >
      <ScrollViewContent
        layout={{
          flexDirection: "column",
          gap: 16,
          paddingHorizontal: 4,
          paddingTop: 4,
          paddingBottom: 24,
        }}
        style={{ background: "#000000" }}
      >
        {/* Header: Title + Live Backend Badge + Refresh */}
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
          }}
        >
          <View layout={{ flexDirection: "column", gap: 4, flexShrink: 1 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text
                color="#F8FAFC"
                fontSize={22}
                fontWeight="bold"
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Local AI &amp; Fenix
              </Text>
              <View
                layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
                style={{
                  background: activeBadge === "METAL" ? "#0E2936" : "#0A2821",
                  borderColor: activeBadge === "METAL" ? "#22D3EE" : "#34D399",
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={activeBadge === "METAL" ? "#22D3EE" : "#34D399"}
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {activeBadge}
                </Text>
              </View>
            </View>
            <Text
              color="#94A3B8"
              fontSize={12}
              numberOfLines={1}
              ellipsizeMode="tail"
              iosRenderer="core-text"
            >
              {hw
                ? `${hw.deviceName} · ${hw.activeBackendId}`
                : "Zealot C11/Metal · Fenix PMW1 · 120 Hz Duplex Voice"}
            </Text>
          </View>

          <ActionPill
            label="Refresh"
            tone="cyan"
            disabled={busy}
            onPress={handleRefresh}
          />
        </View>

        {error ? (
          <View
            layout={{ padding: 12, borderWidth: 1 }}
            style={{
              background: "#1B0B0E",
              borderColor: "#7F1D1D",
              cornerRadius: 12,
            }}
          >
            <Text color="#F87171" fontSize={12} numberOfLines={2}>
              {error}
            </Text>
          </View>
        ) : null}

        {/* Card 1 — Hardware & Jetsam Policy (PsiLocalAI) */}
        <View
          layout={{
            flexDirection: "column",
            gap: 12,
            padding: 16,
            borderWidth: 1,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 14,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text
              color="#F8FAFC"
              fontSize={15}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Hardware &amp; Jetsam Policy
            </Text>
            <Text
              color="#22D3EE"
              fontSize={11}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              PsiLocalAI
            </Text>
          </View>

          <View
            layout={{
              flexDirection: "column",
              gap: 7,
              padding: 12,
              borderWidth: 1,
            }}
            style={{
              background: "#05070A",
              borderColor: "#1E242D",
              cornerRadius: 10,
            }}
          >
            <MetricRow label="Device" value={hw?.deviceName ?? "Detecting…"} />
            <MetricRow
              label="Active Backend"
              value={hw?.activeBackendId ?? "pending"}
              valueColor="#22D3EE"
            />
            <MetricRow
              label="Dirty RSS"
              value={hw ? formatMegabytes(hw.dirtyRssBytes) : "—"}
            />
            <MetricRow
              label="Available Headroom"
              value={hw ? formatMegabytes(hw.availHeadroomBytes) : "—"}
              valueColor="#34D399"
            />
            <MetricRow
              label="Thermal State"
              value={hw ? thermalStateLabel(hw.thermalState) : "—"}
              valueColor={hw ? thermalToneColor(hw.thermalState) : "#94A3B8"}
            />
            <MetricRow
              label="GPU Gate"
              value={hw ? (hw.gpuGateOpen ? "OPEN" : "DRAINED") : "—"}
              valueColor={hw?.gpuGateOpen === false ? "#FBBF24" : "#34D399"}
            />
            <MetricRow
              label="BG Drains"
              value={hw ? String(hw.bgDrainCount) : "0"}
            />
          </View>

          {/* Backend Switcher Pills: Auto · Metal · NEON */}
          <View layout={{ flexDirection: "column", gap: 6 }}>
            <Text
              color="#94A3B8"
              fontSize={11}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Preferred Backend
            </Text>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              {BACKEND_OPTIONS.map((option) => (
                <ActionPill
                  key={option.label}
                  label={option.label}
                  tone={preferredBackend === option.id ? "cyan" : "neutral"}
                  active={preferredBackend === option.id}
                  grow
                  onPress={() => selectZealotBackend(option.id)}
                />
              ))}
            </View>
          </View>

          {/* Stress & Admission Actions */}
          <View layout={{ flexDirection: "column", gap: 8 }}>
            <ActionPill
              label={busy ? "Running Drain Stress…" : "Run 150 ms BG/FG Drain Stress"}
              tone="cyan"
              disabled={busy}
              onPress={handleDrainStress}
            />
            <ActionPill
              label="Check Model Admission"
              tone="emerald"
              disabled={busy}
              onPress={handleAdmissionCheck}
            />
          </View>

          {/* Drain Stress Receipt */}
          {drainStress ? (
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                padding: 10,
                borderWidth: 1,
              }}
              style={{
                background: "#05070A",
                borderColor: drainStress.passed ? "#065F46" : "#7F1D1D",
                cornerRadius: 10,
              }}
            >
              <View layout={{ flexDirection: "column", gap: 2, flexShrink: 1 }}>
                <Text
                  color="#E2E8F0"
                  fontSize={12}
                  fontWeight="semibold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`BG/FG Stress · ${drainStress.cycles} cycles`}
                </Text>
                <Text
                  color="#94A3B8"
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`maxDrainMs: ${drainStress.maxDrainMs.toFixed(2)} ms (limit ${drainStress.maxWaitMs} ms)`}
                </Text>
              </View>
              <View
                layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
                style={{
                  background: drainStress.passed ? "#0A2821" : "#240D11",
                  borderColor: drainStress.passed ? "#34D399" : "#F87171",
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={drainStress.passed ? "#34D399" : "#F87171"}
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {drainStress.passed ? "PASS" : "FAIL"}
                </Text>
              </View>
            </View>
          ) : null}

          {/* Model Admission Receipt */}
          {admission ? (
            <View
              layout={{
                flexDirection: "column",
                gap: 4,
                padding: 10,
                borderWidth: 1,
              }}
              style={{
                background: "#05070A",
                borderColor: admission.verdictCode === 0 ? "#065F46" : "#92400E",
                cornerRadius: 10,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text
                  color="#94A3B8"
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  pmc_mhp_admit_model_load
                </Text>
                <Text
                  color={admission.verdictCode === 0 ? "#34D399" : "#FBBF24"}
                  fontSize={11}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {admission.verdict.toUpperCase()}
                </Text>
              </View>
              <Text
                color="#CBD5E1"
                fontSize={11}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {`maxSafeCtx: ${admission.maxSafeCtx} tok · budget: ${formatMegabytes(admission.budgetBytes)} · drain <= ${admission.maxBgDrainMs} ms`}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Card 2 — On-Device Models & Apple FM Recap */}
        <View
          layout={{
            flexDirection: "column",
            gap: 12,
            padding: 16,
            borderWidth: 1,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 14,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text
              color="#F8FAFC"
              fontSize={15}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              On-Device Models &amp; Apple FM Recap
            </Text>
            <Text
              color={hw?.appleFmAvailable ? "#34D399" : "#94A3B8"}
              fontSize={10}
              fontWeight="bold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {hw?.appleFmAvailable ? "FM READY" : "FALLBACK"}
            </Text>
          </View>

          <View layout={{ flexDirection: "column", gap: 8 }}>
            {displayedModels.map((model) => (
              <ModelInventoryRow key={model.id} model={model} />
            ))}
          </View>

          <ActionPill
            label={busy ? "Running Recap…" : "Test Apple FM Recap"}
            tone="amber"
            disabled={busy}
            onPress={handleAppleFmRecap}
          />

          {appleRecap ? (
            <View
              layout={{
                flexDirection: "column",
                gap: 6,
                padding: 10,
                borderWidth: 1,
              }}
              style={{
                background: "#05070A",
                borderColor: appleRecap.ok ? "#1E242D" : "#7F1D1D",
                cornerRadius: 10,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text
                  color="#FBBF24"
                  fontSize={10}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {appleRecap.engine.toUpperCase()}
                </Text>
                <Text
                  color="#94A3B8"
                  fontSize={10}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {appleRecap.clampedTokens !== undefined
                    ? `max ${appleRecap.clampedTokens} tok`
                    : appleRecap.kind}
                </Text>
              </View>
              <Text color="#E2E8F0" fontSize={12}>
                {appleRecap.text || appleRecap.reason || "No recap output returned."}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Card 3 — Fenix x Tassadar (PMW1 WASI Sandbox) */}
        <View
          layout={{
            flexDirection: "column",
            gap: 12,
            padding: 16,
            borderWidth: 1,
          }}
          style={{
            background: "#0B0D10",
            borderColor: "#1E242D",
            cornerRadius: 14,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <View layout={{ flexDirection: "column", gap: 2, flexShrink: 1 }}>
              <Text
                color="#F8FAFC"
                fontSize={15}
                fontWeight="bold"
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Fenix × Tassadar (PMW1 WASI)
              </Text>
              <Text
                color="#94A3B8"
                fontSize={11}
                numberOfLines={1}
                ellipsizeMode="tail"
                iosRenderer="core-text"
              >
                {`${installedCartridgeCount} cartridges · ${builtinCoreCount} Class-E cores · Zero-Net`}
              </Text>
            </View>

            <View
              layout={{ paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 }}
              style={{
                background: "#0E2936",
                borderColor: "#22D3EE",
                cornerRadius: 999,
              }}
            >
              <Text
                color="#22D3EE"
                fontSize={10}
                fontWeight="bold"
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {fenixStatus?.tier ?? "CLASS-E"}
              </Text>
            </View>
          </View>

          {/* 3 One-Tap Class-E Core Buttons */}
          <View layout={{ flexDirection: "row", gap: 8 }}>
            {FENIX_DEMO_BUTTONS.map((btn) => (
              <ActionPill
                key={btn.coreId}
                label={btn.label}
                tone="cyan"
                disabled={busy}
                grow
                onPress={() => {
                  void runFenixCoreDemo(btn.coreId);
                }}
              />
            ))}
          </View>

          {/* Real SHA-256 ExecReceiptV1 Output */}
          {fenixReceipt ? (
            <View
              layout={{
                flexDirection: "column",
                gap: 6,
                padding: 12,
                borderWidth: 1,
              }}
              style={{
                background: "#05070A",
                borderColor: fenixReceipt.ok ? "#065F46" : "#7F1D1D",
                cornerRadius: 10,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text
                  color="#22D3EE"
                  fontSize={11}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  ExecReceiptV1
                </Text>
                <Text
                  color={fenixReceipt.receipt.exitCode === 0 ? "#34D399" : "#F87171"}
                  fontSize={11}
                  fontWeight="bold"
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {`exit ${fenixReceipt.receipt.exitCode} · ${fenixReceipt.receipt.fuelUsed} fuel · ${fenixReceipt.receipt.execMs.toFixed(2)} ms`}
                </Text>
              </View>

              <Text
                color="#94A3B8"
                fontSize={11}
                numberOfLines={1}
                ellipsizeMode="tail"
                iosRenderer="core-text"
              >
                {`core: ${fenixReceipt.coreId}`}
              </Text>

              <Text
                color="#34D399"
                fontSize={11}
                numberOfLines={1}
                ellipsizeMode="tail"
                iosRenderer="core-text"
              >
                {`vmCommitSha256: ${fenixReceipt.receipt.vmCommitSha256 || "—"}`}
              </Text>

              {fenixReceipt.stdout ? (
                <Text color="#CBD5E1" fontSize={11} numberOfLines={3}>
                  {fenixReceipt.stdout}
                </Text>
              ) : null}
            </View>
          ) : (
            <View
              layout={{ padding: 10, borderWidth: 1 }}
              style={{
                background: "#05070A",
                borderColor: "#1E242D",
                cornerRadius: 10,
              }}
            >
              <Text color="#64748B" fontSize={11}>
                Tap a Class-E deterministic core above to run an offline sandbox check and inspect its SHA-256 ExecReceiptV1.
              </Text>
            </View>
          )}
        </View>

        {/* Card 4 — 120 Hz Duplex Voice & On-Device Dictation */}
        <VoiceCallCard />
      </ScrollViewContent>
    </ScrollView>
  );
}

/**
 * Native Nitro UI Local AI, Fenix WASI, and Voice Gym screen bound to `waveN2Registry`.
 */
export function GymScreen() {
  return (
    <RegistryContext.Provider value={waveN2Registry}>
      <GymScreenContent />
    </RegistryContext.Provider>
  );
}
