import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { TapGestureRecognizer, Text, View } from "nitro-ui-renderer";
import type { VoicePhase } from "../../runtime/voiceCall.ts";
import {
  cancelVoiceDictation,
  sendVoiceTranscriptToComposer,
  toggleVoiceDictation,
  voiceStateAtom,
  voiceTranscriptAtom,
} from "../../state/localAiAtoms.ts";

function statusPillPalette(phase: VoicePhase): {
  label: string;
  fg: string;
  bg: string;
  border: string;
} {
  switch (phase) {
    case "listening":
      return { label: "Listening", fg: "#34D399", bg: "#0A2821", border: "#10B981" };
    case "preparing":
      return { label: "Listening", fg: "#22D3EE", bg: "#0E2936", border: "#0891B2" };
    case "transcribing":
      return { label: "Transcribing", fg: "#FBBF24", bg: "#271E08", border: "#B45309" };
    case "error":
      return { label: "Error", fg: "#F87171", bg: "#240D11", border: "#991B1B" };
    default:
      return { label: "Idle", fg: "#94A3B8", bg: "#141820", border: "#1E242D" };
  }
}

function formatDurationSec(ms: number): string {
  const secs = Math.max(0, ms) / 1000;
  return `${secs.toFixed(1)}s`;
}

/**
 * Pure-OLED 120 Hz Duplex Voice & On-Device Dictation card backed by `PsiVoice`.
 */
export function VoiceCallCard() {
  const voiceState = useAtomValue(voiceStateAtom);
  const transcript = useAtomValue(voiceTranscriptAtom);
  const [sentNotice, setSentNotice] = useState(false);

  useEffect(() => {
    setSentNotice(false);
  }, [transcript]);

  const isListening =
    voiceState.phase === "listening" || voiceState.phase === "preparing";
  const isTranscribing = voiceState.phase === "transcribing";
  const pill = statusPillPalette(voiceState.phase);

  const handleToggle = useCallback(() => {
    if (isTranscribing) return;
    void toggleVoiceDictation();
  }, [isTranscribing]);

  const handleCancel = useCallback(() => {
    void cancelVoiceDictation();
  }, []);

  const handleSendToComposer = useCallback(() => {
    if (sendVoiceTranscriptToComposer(transcript)) {
      setSentNotice(true);
    }
  }, [transcript]);

  const dictateGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = handleToggle;
    return [tap];
  }, [handleToggle]);

  const cancelGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = handleCancel;
    return [tap];
  }, [handleCancel]);

  const sendGestures = useMemo(() => {
    const tap = new TapGestureRecognizer();
    tap.onTap = handleSendToComposer;
    return [tap];
  }, [handleSendToComposer]);

  const activeBars = Math.max(1, Math.round(voiceState.normalizedLevel * 8));
  const meterIndices = [0, 1, 2, 3, 4, 5, 6, 7] as const;

  const caps = voiceState.capabilities;
  const aecText = caps.duplexHardwareAecReady
    ? "120 Hz Hardware-AEC Duplex Ready"
    : "120 Hz Hardware-AEC Duplex Standby";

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
        borderColor: isListening ? "#34D399" : "#1E242D",
        cornerRadius: 14,
      }}
    >
      {/* Header + Live Status Pill */}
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
            120 Hz Duplex Voice
          </Text>
          <Text
            color="#94A3B8"
            fontSize={11}
            numberOfLines={1}
            ellipsizeMode="tail"
            iosRenderer="core-text"
          >
            {caps.engineLabel}
          </Text>
        </View>

        <View
          layout={{ paddingHorizontal: 9, paddingVertical: 4, borderWidth: 1 }}
          style={{
            background: pill.bg,
            borderColor: pill.border,
            cornerRadius: 999,
          }}
        >
          <Text
            color={pill.fg}
            fontSize={10}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {pill.label.toUpperCase()}
          </Text>
        </View>
      </View>

      {/* Engine & AEC Readiness Row */}
      <View
        layout={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderWidth: 1,
        }}
        style={{
          background: "#05070A",
          borderColor: "#1E242D",
          cornerRadius: 10,
        }}
      >
        <Text
          color={caps.duplexHardwareAecReady ? "#34D399" : "#22D3EE"}
          fontSize={11}
          fontWeight="semibold"
          numberOfLines={1}
          ellipsizeMode="tail"
          iosRenderer="core-text"
          layout={{ flexShrink: 1 }}
        >
          {aecText}
        </Text>
        <Text
          color="#94A3B8"
          fontSize={11}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          {`${caps.preferredLocale} · Mic ${caps.microphonePermission}`}
        </Text>
      </View>

      {/* Live Metering Strip while Listening */}
      {isListening ? (
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 10,
            paddingVertical: 8,
            borderWidth: 1,
          }}
          style={{
            background: "#071713",
            borderColor: "#065F46",
            cornerRadius: 10,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {meterIndices.map((idx) => (
              <View
                key={`meter-${idx}`}
                layout={{ width: 6, height: 8 + (idx % 3) * 4 }}
                style={{
                  background: idx < activeBars ? "#34D399" : "#1E242D",
                  cornerRadius: 3,
                }}
              />
            ))}
          </View>
          <Text
            color="#34D399"
            fontSize={11}
            fontWeight="semibold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {`${formatDurationSec(voiceState.durationMillis)} · ${Math.round(voiceState.meteringDb)} dBFS`}
          </Text>
        </View>
      ) : null}

      {/* Dictate Action Buttons */}
      <View layout={{ flexDirection: "row", gap: 8 }}>
        <View
          layout={{
            flexGrow: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingVertical: 11,
            paddingHorizontal: 12,
            borderWidth: 1,
          }}
          style={{
            background: isListening
              ? "#0A2821"
              : isTranscribing
                ? "#271E08"
                : "#0E2936",
            borderColor: isListening
              ? "#34D399"
              : isTranscribing
                ? "#FBBF24"
                : "#22D3EE",
            cornerRadius: 10,
            opacity: isTranscribing ? 0.7 : 1,
          }}
          gestureRecognizers={dictateGestures}
        >
          <Text
            color={
              isListening ? "#34D399" : isTranscribing ? "#FBBF24" : "#22D3EE"
            }
            fontSize={13}
            fontWeight="bold"
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {isListening
              ? "Tap to Stop & Transcribe"
              : isTranscribing
                ? "Transcribing On-Device…"
                : "Hold / Tap to Dictate"}
          </Text>
        </View>

        {isListening ? (
          <View
            layout={{
              alignItems: "center",
              justifyContent: "center",
              paddingVertical: 11,
              paddingHorizontal: 12,
              borderWidth: 1,
            }}
            style={{
              background: "#240D11",
              borderColor: "#991B1B",
              cornerRadius: 10,
            }}
            gestureRecognizers={cancelGestures}
          >
            <Text
              color="#F87171"
              fontSize={12}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Cancel
            </Text>
          </View>
        ) : null}
      </View>

      {/* Clean Error Banner (no mic on simulator / denied permission) */}
      {voiceState.lastError ? (
        <View
          layout={{ padding: 10, borderWidth: 1 }}
          style={{
            background: "#1B0B0E",
            borderColor: "#7F1D1D",
            cornerRadius: 10,
          }}
        >
          <Text color="#F87171" fontSize={11} numberOfLines={2}>
            {voiceState.lastError}
          </Text>
        </View>
      ) : null}

      {/* Last Transcript + 1-Tap Send to Thread Composer */}
      <View
        layout={{
          flexDirection: "column",
          gap: 8,
          padding: 10,
          borderWidth: 1,
        }}
        style={{
          background: "#05070A",
          borderColor: "#1E242D",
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
            LAST TRANSCRIPT
          </Text>
          {sentNotice ? (
            <Text
              color="#34D399"
              fontSize={10}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Sent to Composer
            </Text>
          ) : null}
        </View>

        <Text
          color={transcript.length > 0 ? "#E2E8F0" : "#64748B"}
          fontSize={12}
          numberOfLines={3}
        >
          {transcript.length > 0
            ? transcript
            : "No dictation yet. Tap above to record locally and transcribe on-device."}
        </Text>

        {transcript.length > 0 ? (
          <View
            layout={{
              alignSelf: "flex-start",
              paddingHorizontal: 11,
              paddingVertical: 7,
              borderWidth: 1,
            }}
            style={{
              background: "#0A2821",
              borderColor: "#34D399",
              cornerRadius: 8,
            }}
            gestureRecognizers={sendGestures}
          >
            <Text
              color="#34D399"
              fontSize={12}
              fontWeight="semibold"
              numberOfLines={1}
              iosRenderer="core-text"
            >
              Send to Thread Composer
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}
