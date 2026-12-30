import { useCallback, useMemo, useRef, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  TapGestureRecognizer,
  Text,
  TextInput,
  View,
  type TextInputRef,
} from "nitro-ui-renderer";
import {
  clearPairPreview,
  pairPreview,
  pairingBusy,
  pairingError,
  pairWithInput,
  previewPair,
  scanLanAndTailnet,
  scanning,
} from "../../state/atoms.ts";

interface PillButtonProps {
  readonly label: string;
  readonly variant: "primary" | "emerald" | "secondary";
  readonly disabled?: boolean;
  readonly flexGrow?: number;
  readonly onPress: () => void;
}

function PillButton({
  label,
  variant,
  disabled = false,
  flexGrow,
  onPress,
}: PillButtonProps) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = () => {
      if (!disabled) onPress();
    };
    return [tap];
  }, [disabled, onPress]);

  const background =
    variant === "primary"
      ? "#0E2936"
      : variant === "emerald"
        ? "#0A2821"
        : "#12161D";
  const borderColor =
    variant === "primary"
      ? "#22D3EE"
      : variant === "emerald"
        ? "#34D399"
        : "#1E242D";
  const textColor =
    variant === "primary"
      ? "#22D3EE"
      : variant === "emerald"
        ? "#34D399"
        : "#E2E8F0";

  return (
    <View
      layout={{
        ...(flexGrow !== undefined ? { flexGrow } : {}),
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderWidth: 1,
      }}
      style={{
        background,
        borderColor,
        cornerRadius: 10,
        opacity: disabled ? 0.5 : 1,
      }}
      gestureRecognizers={gestures}
    >
      <Text color={textColor} fontSize={13} fontWeight="semibold">
        {label}
      </Text>
    </View>
  );
}

/**
 * 1-Screen Zero-Cloud Pair Card (`Mode 1`):
 * - Paste `psionic://` pair link, pairing code, or host URL
 * - Preview candidate routes & Ed25519 host key before redeeming
 * - 1-Tap `_psionic._tcp` LAN & Tailnet discovery scan
 */
export function PairCard() {
  const [rawInput, setRawInput] = useState("");
  const inputRef = useRef<TextInputRef | null>(null);

  const isScanning = useAtomValue(scanning);
  const isBusy = useAtomValue(pairingBusy);
  const error = useAtomValue(pairingError);
  const preview = useAtomValue(pairPreview);

  const handlePreview = useCallback(() => {
    void previewPair(rawInput);
  }, [rawInput]);

  const handlePair = useCallback(() => {
    void pairWithInput(rawInput).then((paired) => {
      if (paired) {
        setRawInput("");
        inputRef.current?.setText("");
      }
    });
  }, [rawInput]);

  const handleConfirmPreview = useCallback(() => {
    if (!preview) return;
    void pairWithInput(preview.rawInput).then((paired) => {
      if (paired) {
        setRawInput("");
        inputRef.current?.setText("");
      }
    });
  }, [preview]);

  const handleScan = useCallback(() => {
    void scanLanAndTailnet();
  }, []);

  return (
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
      {/* Badge + Title */}
      <View layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text color="#F8FAFC" fontSize={16} fontWeight="bold">
          Pair a Computer
        </Text>
        <View
          layout={{ paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1 }}
          style={{ background: "#0A1E28", borderColor: "#164E63", cornerRadius: 999 }}
        >
          <Text color="#22D3EE" fontSize={10} fontWeight="bold">
            ZERO-CLOUD
          </Text>
        </View>
      </View>

      <Text color="#94A3B8" fontSize={13}>
        Run `psi pair` on your Mac or Linux host, paste the `psionic://` link or URL below, or scan
        your local LAN &amp; Tailnet.
      </Text>

      {/* Paste Link / Code / Host URL Input */}
      <TextInput
        ref={inputRef}
        defaultValue=""
        placeholder="psionic://pair?c=... or https://host.ts.net"
        verbatim={true}
        multiline={false}
        onTextChanged={(change) => {
          setRawInput(change.text);
        }}
        layout={{
          minHeight: 44,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderWidth: 1,
        }}
        style={{
          background: "#050709",
          borderColor: "#1E242D",
          cornerRadius: 10,
        }}
      />

      {/* Preview + Pair Action Row */}
      <View layout={{ flexDirection: "row", gap: 10 }}>
        <PillButton
          label={isBusy ? "Checking…" : "Preview"}
          variant="secondary"
          flexGrow={1}
          disabled={isBusy}
          onPress={handlePreview}
        />
        <PillButton
          label={isBusy ? "Pairing…" : "Pair"}
          variant="primary"
          flexGrow={1}
          disabled={isBusy}
          onPress={handlePair}
        />
      </View>

      {/* 1-Tap LAN & Tailnet Scan */}
      <PillButton
        label={
          isScanning
            ? "Scanning _psionic._tcp & Tailnet…"
            : "1-Tap Scan LAN & Tailnet (_psionic._tcp)"
        }
        variant="emerald"
        disabled={isScanning}
        onPress={handleScan}
      />

      {/* Inline Preview Card */}
      {preview !== null ? (
        <View
          layout={{
            flexDirection: "column",
            gap: 8,
            padding: 12,
            borderWidth: 1,
          }}
          style={{
            background: "#07131A",
            borderColor: "#164E63",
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
            <Text color="#22D3EE" fontSize={13} fontWeight="bold">
              {`Ready to pair: ${preview.sanitizedName}`}
            </Text>
            <Text color="#94A3B8" fontSize={11}>
              {`${preview.candidateUrls.length} route${preview.candidateUrls.length === 1 ? "" : "s"}`}
            </Text>
          </View>
          <Text color="#CBD5E1" fontSize={12}>
            {`Authority: ${preview.authority}`}
          </Text>
          {preview.confirmationCode ? (
            <Text color="#34D399" fontSize={12} fontWeight="semibold">
              {`Confirm code: ${preview.confirmationCode}`}
            </Text>
          ) : null}
          {preview.hostPublicKeySpki ? (
            <Text color="#94A3B8" fontSize={11} numberOfLines={1} ellipsizeMode="tail" iosRenderer="core-text">
              {`Pinned Ed25519 key: ${preview.hostPublicKeySpki}`}
            </Text>
          ) : null}
          <View layout={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <PillButton
              label="Confirm & Pair"
              variant="emerald"
              flexGrow={1}
              disabled={isBusy}
              onPress={handleConfirmPreview}
            />
            <PillButton
              label="Cancel"
              variant="secondary"
              disabled={isBusy}
              onPress={clearPairPreview}
            />
          </View>
        </View>
      ) : null}

      {/* Inline Error Banner */}
      {error !== null ? (
        <View
          layout={{
            padding: 10,
            borderWidth: 1,
          }}
          style={{
            background: "#1B0B0E",
            borderColor: "#7F1D1D",
            cornerRadius: 10,
          }}
        >
          <Text color="#FCA5A5" fontSize={12}>
            {error}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
