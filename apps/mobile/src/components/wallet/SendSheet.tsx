import { useCallback, useEffect, useMemo, useState } from "react";
import { OABridge } from "app-oabridge";
import { Text, TextInput, View } from "nitro-ui-renderer";
import type { SparkSendQuote } from "../../host/sparkWallet.ts";
import {
  applyAmountKey,
  createAmountInputState,
  toggleAmountUnit,
} from "@openagentsinc/wallet/amountInput";
import { formatBitcoinSats } from "@openagentsinc/wallet/moneyFormat";
import { parseScannedPaymentInput } from "@openagentsinc/wallet/scannerParse";
import {
  detectFeeIncrease,
  evaluateSendWarnings,
  type FeeReapprovalState,
} from "../../host/wallet/sendFlow.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { triggerHaptic } from "../../ui/haptics.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";
import { NumberPad } from "./NumberPad.tsx";

/**
 * Self-custodial Bitcoin Send flow:
 * - Uses `₿` + space-grouped digits everywhere (never "sats")
 * - Borderless NumberPad + live `OABridge.scanQrCode()` camera scan
 * - Pre-send warnings (`dust`, `high_fee_ratio`, `large_spend`)
 * - Full-width rounded confirmation track with `FeeReapproval` & `isBusy` latch
 */
export function SendSheet(props: {
  readonly balanceSats: number;
  readonly initialDestination?: string;
  readonly initialAmountSats?: number;
  readonly onPrepare: (destination: string, amountSats: number) => Promise<SparkSendQuote>;
  readonly onSend: (destination: string, amountSats: number) => Promise<boolean>;
}) {
  const [destination, setDestination] = useState(props.initialDestination ?? "");
  const [amountState, setAmountState] = useState(() =>
    createAmountInputState(props.initialAmountSats ?? 0, "sats"),
  );
  const [quote, setQuote] = useState<SparkSendQuote | null>(null);
  const [feeReapproval, setFeeReapproval] = useState<FeeReapprovalState | null>(null);
  const [confirmArmed, setConfirmArmed] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (props.initialDestination) {
      setDestination(props.initialDestination);
    }
    if (props.initialAmountSats && props.initialAmountSats > 0) {
      setAmountState(createAmountInputState(props.initialAmountSats, "sats"));
    }
  }, [props.initialAmountSats, props.initialDestination]);

  const parsed = useMemo(() => parseScannedPaymentInput(destination), [destination]);

  const warnings = useMemo(() => {
    if (!quote) return [];
    return evaluateSendWarnings({
      amountSats: quote.amountSats,
      feeSats: quote.feeSats,
      balanceSats: props.balanceSats,
      destinationKind: quote.kind,
    });
  }, [props.balanceSats, quote]);

  const resetQuote = useCallback(() => {
    setQuote(null);
    setFeeReapproval(null);
    setConfirmArmed(false);
    setLocalError(null);
  }, []);

  const handleScanQr = useCallback(async () => {
    triggerHaptic("light");
    setLocalError(null);
    try {
      const scanned = await OABridge.scanQrCode();
      if (!scanned) return;
      const result = parseScannedPaymentInput(scanned);
      if (result.kind === "unsupported") {
        setLocalError(result.error ?? "Unsupported destination.");
        return;
      }
      setDestination(result.destination);
      if (result.amountSats && result.amountSats > 0) {
        setAmountState(createAmountInputState(result.amountSats, "sats"));
      }
      resetQuote();
    } catch {
      // Ignore camera cancellation.
    }
  }, [resetQuote]);

  const handlePreviewQuote = useCallback(async () => {
    if (preparing || sending) return;
    if (!parsed.destination) {
      setLocalError("Enter or scan a Bitcoin, Lightning, or Spark destination.");
      return;
    }
    if (parsed.kind === "unsupported") {
      setLocalError(parsed.error ?? "Only Bitcoin, Lightning, and Spark destinations are supported.");
      return;
    }
    triggerHaptic("light");
    setPreparing(true);
    setLocalError(null);
    setFeeReapproval(null);
    setConfirmArmed(false);
    try {
      const requestedSats = amountState.sats > 0 ? amountState.sats : (parsed.amountSats ?? 0);
      const res = await props.onPrepare(parsed.destination, requestedSats);
      if (!res.ok) {
        setQuote(null);
        setLocalError(res.error ?? "Unable to prepare payment quote.");
        return;
      }
      setQuote(res);
    } finally {
      setPreparing(false);
    }
  }, [amountState.sats, parsed, preparing, props, sending]);

  const handleConfirmSend = useCallback(async () => {
    if (!quote || sending || preparing) return;

    if (!confirmArmed && !feeReapproval) {
      triggerHaptic("medium");
      setConfirmArmed(true);
      return;
    }

    triggerHaptic("medium");
    setSending(true);
    setLocalError(null);
    try {
      const requestedSats = amountState.sats > 0 ? amountState.sats : quote.amountSats;

      if (!feeReapproval) {
        const fresh = await props.onPrepare(parsed.destination || destination, requestedSats);
        if (!fresh.ok) {
          setConfirmArmed(false);
          setLocalError(fresh.error ?? "Unable to refresh fee quote.");
          return;
        }
        const increased = detectFeeIncrease(quote, fresh);
        if (increased) {
          triggerHaptic("warning");
          setQuote(fresh);
          setFeeReapproval(increased);
          setConfirmArmed(true);
          return;
        }
      }

      const ok = await props.onSend(parsed.destination || destination, requestedSats);
      if (ok) {
        setDestination("");
        setAmountState(createAmountInputState(0, "sats"));
        resetQuote();
      } else {
        setConfirmArmed(false);
        setFeeReapproval(null);
      }
    } finally {
      setSending(false);
    }
  }, [
    amountState.sats,
    confirmArmed,
    destination,
    feeReapproval,
    parsed.destination,
    preparing,
    props,
    quote,
    resetQuote,
    sending,
  ]);

  const isBusy = preparing || sending;

  return (
    <View layout={{ gap: SPACING.md }}>
      {/* Recipient Input + Scan QR */}
      <View layout={{ gap: SPACING.xs }}>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.semibold} fontSize={12}>
            {parsed.destination ? parsed.label : "Recipient"}
          </Text>
          <Pressable
            onPress={() => void handleScanQr()}
            accessibilityTitle="Scan payment QR code"
            layout={{ flexDirection: "row", alignItems: "center", gap: SPACING.xxs }}
          >
            <Icon name="qrcode.viewfinder" size={15} color={THEME.accent} />
            <Text color={THEME.accent} font={PSIONIC_FONTS.sans.medium} fontSize={13}>
              Scan QR
            </Text>
          </Pressable>
        </View>

        <TextInput
          multiline={true}
          verbatim={true}
          placeholder="BOLT11, Spark sp1…, Lightning Address, or bc1…"
          defaultValue={destination}
          onTextChanged={(ev) => {
            setDestination(ev.text);
            resetQuote();
          }}
          layout={{ minHeight: 54, paddingHorizontal: SPACING.sm, paddingVertical: SPACING.xs, borderWidth: 1 }}
          style={{
            background: THEME.surface0,
            borderColor: parsed.kind === "unsupported" ? THEME.danger : THEME.separator,
            cornerRadius: RADIUS.container,
          }}
        />
      </View>

      {!quote ? (
        <NumberPad
          state={amountState}
          maxBalanceSats={props.balanceSats}
          onKey={(key) => {
            setAmountState((s) => applyAmountKey(s, key));
            resetQuote();
          }}
          onToggleUnit={() => setAmountState((s) => toggleAmountUnit(s))}
          onUseMax={() => {
            if (props.balanceSats > 0) {
              setAmountState(createAmountInputState(props.balanceSats, amountState.unit));
              resetQuote();
            }
          }}
        />
      ) : null}

      {localError ? (
        <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={19}>
          {localError}
        </Text>
      ) : null}

      {!quote ? (
        <Button
          label={preparing ? "Reviewing…" : "Continue"}
          variant="primary"
          size="lg"
          fullWidth={true}
          disabled={isBusy || !parsed.destination || parsed.kind === "unsupported"}
          onPress={() => void handlePreviewQuote()}
        />
      ) : (
        <View layout={{ gap: SPACING.md }}>
          {feeReapproval ? (
            <Text color={THEME.warn} font={PSIONIC_FONTS.sans.medium} fontSize={13} lineHeight={19}>
              {`Network fee increased from ${formatBitcoinSats(feeReapproval.previousFeeSats)} to ${formatBitcoinSats(feeReapproval.newFeeSats)}. Confirm again to pay.`}
            </Text>
          ) : null}

          {warnings.map((w) => (
            <Text key={w.id} color={THEME.warn} font={PSIONIC_FONTS.sans.regular} fontSize={13} lineHeight={18}>
              {`${w.title}: ${w.detail}`}
            </Text>
          ))}

          {/* Flat Hairline Quote Summary */}
          <View>
            <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: SPACING.sm,
              }}
            >
              <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
                Payment
              </Text>
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={14}>
                {formatBitcoinSats(quote.amountSats)}
              </Text>
            </View>
            <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: SPACING.sm,
              }}
            >
              <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
                Fee
              </Text>
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.regular} fontSize={14}>
                {formatBitcoinSats(quote.feeSats)}
              </Text>
            </View>
            <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: SPACING.sm,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={15}>
                Total
              </Text>
              <Text color={THEME.ok} font={PSIONIC_FONTS.mono.bold} fontSize={15}>
                {formatBitcoinSats(quote.totalSats)}
              </Text>
            </View>
            <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
          </View>

          {/* Rounded Confirm / Pay Track */}
          <Pressable
            disabled={isBusy}
            onPress={() => void handleConfirmSend()}
            accessibilityTitle="Confirm and pay"
            layout={{
              flexDirection: "row",
              alignItems: "center",
              height: 58,
              padding: 5,
              borderWidth: 1,
            }}
            style={{
              background: confirmArmed || feeReapproval ? THEME.okBg : THEME.surface1,
              borderColor: confirmArmed || feeReapproval ? THEME.ok : THEME.borderStrong,
              cornerRadius: RADIUS.pill,
              opacity: isBusy ? 0.6 : 1,
            }}
          >
            <View
              layout={{
                width: 48,
                height: 48,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{
                background: confirmArmed || feeReapproval ? THEME.ok : THEME.accent,
                cornerRadius: RADIUS.pill,
              }}
            >
              <Icon
                name={confirmArmed || feeReapproval ? "checkmark" : "arrow.right"}
                size={18}
                color="#000000"
              />
            </View>
            <View layout={{ flex: 1, alignItems: "center", paddingRight: 48 }}>
              <Text
                color={THEME.inkPrimary}
                font={PSIONIC_FONTS.sans.semibold}
                fontSize={16}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {sending
                  ? "Sending…"
                  : feeReapproval
                    ? `Confirm ${formatBitcoinSats(quote.totalSats)}`
                    : confirmArmed
                      ? `Tap to Pay ${formatBitcoinSats(quote.totalSats)}`
                      : "Confirm Payment"}
              </Text>
            </View>
          </Pressable>

          <Pressable
            disabled={isBusy}
            onPress={resetQuote}
            layout={{ alignItems: "center", paddingVertical: SPACING.xs }}
          >
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
              Edit amount
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
