import { useEffect, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import { Text, View } from "nitro-ui-renderer";
import type {
  PairedHostRecord,
  PsionicHostCapabilities,
  PsionicPluginSnapshot,
} from "../host/hostClient.ts";
import {
  executeHostRecoveryAction,
  type HostRecoveryActionIntent,
  type HostRecoveryDiagnosis,
  type HostRecoveryExecutionResult,
  type HostRecoveryKind,
} from "../host/hostRecovery.ts";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface HostRecoveryCardProps {
  readonly host: PairedHostRecord | null;
  readonly diagnosis: HostRecoveryDiagnosis;
  readonly hostLabel?: string;
  readonly onRetryPrompt?: (prompt?: string) => void | Promise<void>;
  readonly onCapabilitiesRefreshed?: (caps: PsionicHostCapabilities) => void;
  readonly onPluginsUpdated?: (snapshot: PsionicPluginSnapshot) => void;
  readonly onReconnect?: () => boolean | Promise<boolean>;
  readonly onContinueInCloud?: () => void | Promise<void>;
  readonly onOpenHostSettings?: () => void | Promise<void>;
  readonly onRecovered?: (result: HostRecoveryExecutionResult) => void;
}

const KIND_ICON: Record<HostRecoveryKind, string> = {
  binary_pin_drift: "exclamationmark.shield.fill",
  bare_mode: "wrench",
  host_offline: "wifi",
  auth_or_rate_limit: "key",
};

const BUSY_LABEL: Record<HostRecoveryKind, string> = {
  binary_pin_drift: "Re-trusting...",
  bare_mode: "Enabling tools...",
  host_offline: "Reconnecting...",
  auth_or_rate_limit: "Opening...",
};

const SPINNER_FRAMES = ["◐", "◓", "◑", "◒"] as const;

function InlineSpinner(props: { readonly color: string }) {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setFrame((f) => (f + 1) % SPINNER_FRAMES.length);
    }, 120);
    return () => clearInterval(id);
  }, []);

  return (
    <Text
      color={props.color}
      font={PSIONIC_FONTS.mono.bold}
      fontSize={13}
      numberOfLines={1}
      iosRenderer="core-text"
    >
      {SPINNER_FRAMES[frame]!}
    </Text>
  );
}

function CopyCliFixButton(props: { readonly command: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <Pressable
      onPress={() => {
        try {
          OABridge.copyToClipboard(props.command);
          OABridge.haptic("light");
        } catch {
          // Ignore clipboard errors outside native runtime.
        }
        setCopied(true);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, 1800);
      }}
      accessibilityTitle="Copy fix command"
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderWidth: 1,
      }}
      style={{
        background: copied ? THEME.okBg : THEME.surface2,
        borderColor: copied ? THEME.okBorder : THEME.borderStrong,
        cornerRadius: 999,
      }}
    >
      <Icon
        name={copied ? "checkmark" : "doc.on.doc"}
        size={11}
        color={copied ? THEME.ok : THEME.inkPrimary}
      />
      <Text
        color={copied ? THEME.ok : THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.medium}
        fontSize={11}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {copied ? "Copied" : "Copy"}
      </Text>
    </Pressable>
  );
}

export function HostRecoveryCard(props: HostRecoveryCardProps) {
  const { diagnosis, host } = props;
  const [busyIntent, setBusyIntent] = useState<HostRecoveryActionIntent | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [result, setResult] = useState<HostRecoveryExecutionResult | null>(null);

  useEffect(() => {
    setResult(null);
    setDetailsOpen(false);
  }, [diagnosis.kind, diagnosis.technicalDetail]);

  const isBusy = busyIntent !== null;
  const iconName = KIND_ICON[diagnosis.kind];
  const hostDisplay = props.hostLabel ?? host?.hostName;
  const cliCommand = result?.fallbackCliCommand ?? diagnosis.cliFixCommand;

  const runAction = async (intent: HostRecoveryActionIntent) => {
    if (isBusy) return;
    try {
      OABridge.haptic("medium");
    } catch {
      // Ignore outside native runtime.
    }
    setBusyIntent(intent);
    setResult(null);
    try {
      const outcome = await executeHostRecoveryAction(
        host,
        diagnosis,
        {
          onRetryPrompt: props.onRetryPrompt,
          onCapabilitiesRefreshed: props.onCapabilitiesRefreshed,
          onPluginsUpdated: props.onPluginsUpdated,
          onReconnect: props.onReconnect,
          onContinueInCloud: props.onContinueInCloud,
          onOpenHostSettings: props.onOpenHostSettings,
        },
        intent,
      );
      setResult(outcome);
      if (!outcome.ok && outcome.fallbackCliCommand) {
        setDetailsOpen(true);
      }
      if (outcome.ok) {
        try {
          OABridge.haptic("success");
        } catch {
          // Ignore.
        }
        props.onRecovered?.(outcome);
      }
    } finally {
      setBusyIntent(null);
    }
  };

  return (
    <View
      layout={{ padding: 15, gap: 12, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.warnBorder,
        cornerRadius: 18,
      }}
    >
      {/* Header: crisp amber icon + plain-English title + optional host name */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
          <View
            layout={{
              width: 28,
              height: 28,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
            }}
            style={{
              background: THEME.warnBg,
              borderColor: THEME.warnBorder,
              cornerRadius: 9,
            }}
          >
            <Icon name={iconName} size={14} color={THEME.warn} />
          </View>
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ flex: 1 }}
          >
            {diagnosis.title}
          </Text>
        </View>

        {hostDisplay ? (
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {hostDisplay}
          </Text>
        ) : null}
      </View>

      {/* Plain-English 1-sentence explanation */}
      <Text
        color={THEME.inkSecondary}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={13}
        lineHeight={19}
      >
        {diagnosis.summary}
      </Text>

      {/* Blocked binary pills for pin drift */}
      {diagnosis.blockedBinaries && diagnosis.blockedBinaries.length > 0 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {diagnosis.blockedBinaries.map((bin) => (
            <View
              key={bin}
              layout={{
                paddingHorizontal: 9,
                paddingVertical: 3,
                borderWidth: 1,
              }}
              style={{
                background: THEME.surface0,
                borderColor: THEME.warnBorder,
                cornerRadius: 999,
              }}
            >
              <Text
                color={THEME.warn}
                font={PSIONIC_FONTS.mono.medium}
                fontSize={11}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {bin}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* 1-tap Primary CTA with loading spinner + optional Secondary CTA */}
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Pressable
          onPress={() => void runAction("primary")}
          disabled={isBusy}
          accessibilityTitle={diagnosis.primaryActionLabel}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 7,
            paddingVertical: 8,
            paddingHorizontal: 14,
          }}
          style={{
            background: "#FFFFFF",
            cornerRadius: 999,
            opacity: isBusy ? 0.7 : 1,
          }}
        >
          {busyIntent === "primary" ? <InlineSpinner color="#000000" /> : null}
          <Text
            color="#000000"
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={13}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {busyIntent === "primary"
              ? BUSY_LABEL[diagnosis.kind]
              : diagnosis.primaryActionLabel}
          </Text>
        </Pressable>

        {diagnosis.secondaryActionLabel ? (
          <Button
            label={
              busyIntent === "secondary" ? "Working..." : diagnosis.secondaryActionLabel
            }
            variant="secondary"
            size="sm"
            disabled={isBusy}
            onPress={() => void runAction("secondary")}
          />
        ) : null}
      </View>

      {/* Inline execution outcome banner (success or graceful fallback) */}
      {result ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            paddingHorizontal: 11,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: result.ok ? THEME.okBg : THEME.warnBg,
            borderColor: result.ok ? THEME.okBorder : THEME.warnBorder,
            cornerRadius: 11,
          }}
        >
          <Icon
            name={result.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill"}
            size={13}
            color={result.ok ? THEME.ok : THEME.warn}
          />
          <Text
            color={result.ok ? THEME.ok : THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={12}
            lineHeight={17}
            layout={{ flex: 1 }}
          >
            {result.message}
          </Text>
        </View>
      ) : null}

      {/* Collapsible Details disclosure with technicalDetail + 1-tap Copy CLI fix */}
      <View layout={{ gap: 8 }}>
        <Pressable
          onPress={() => setDetailsOpen((open) => !open)}
          accessibilityTitle="Toggle details"
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingVertical: 2,
          }}
        >
          <Icon
            name={detailsOpen ? "chevron.down" : "chevron.right"}
            size={11}
            color={THEME.inkMuted}
          />
          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.sans.medium}
            fontSize={12}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            Details
          </Text>
        </Pressable>

        {detailsOpen ? (
          <View
            layout={{ padding: 11, gap: 10, borderWidth: 1 }}
            style={{
              background: THEME.surface0,
              borderColor: THEME.separator,
              cornerRadius: 12,
            }}
          >
            <Text
              color={THEME.inkSecondary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              lineHeight={16}
            >
              {diagnosis.technicalDetail}
            </Text>

            {cliCommand ? (
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 7,
                  borderWidth: 1,
                }}
                style={{
                  background: THEME.surface1,
                  borderColor: THEME.border,
                  cornerRadius: 10,
                }}
              >
                <Text
                  color={THEME.accent}
                  font={PSIONIC_FONTS.mono.regular}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                  layout={{ flex: 1 }}
                >
                  {`$ ${cliCommand}`}
                </Text>
                <CopyCliFixButton command={cliCommand} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}
