import { useEffect, useMemo, useRef, useState } from "react";
import { OABridge } from "app-oabridge";
import {
  Keyboard,
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  type TextInputRef,
  View,
} from "nitro-ui-renderer";
import {
  DictationController,
  INITIAL_DICTATION_STATE,
  type DictationState,
  type DictationSttFallbackConfig,
} from "../host/dictation.ts";
import type { PromptImageAttachment } from "../host/hostClient.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { GlassSurface } from "../ui/GlassSurface.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export interface ComposerChip {
  readonly id: string;
  readonly label: string;
  readonly kind: "file" | "branch" | "host";
}

function estimateComposerHeight(text: string): number {
  if (text.length === 0) return 36;
  const lines = text.split("\n");
  let visualLines = 0;
  for (const line of lines) {
    visualLines += Math.max(1, Math.ceil(line.length / 30));
  }
  return Math.max(36, Math.min(116, visualLines * 20 + 16));
}

export function ComposerInput(props: {
  readonly placeholder?: string;
  readonly initialDraft?: string;
  readonly onDraftChange?: (text: string) => void;
  readonly chips?: ReadonlyArray<ComposerChip>;
  readonly onRemoveChip?: (id: string) => void;
  readonly attachments?: ReadonlyArray<PromptImageAttachment>;
  readonly onRemoveAttachment?: (index: number) => void;
  readonly onAttach?: () => void;
  readonly onSend: (text: string) => void;
  readonly streaming?: boolean;
  readonly onStop?: () => void;
  readonly prefill?: { readonly id: number; readonly text: string } | null;
  readonly dictationFallback?: DictationSttFallbackConfig;
  readonly hideAttach?: boolean;
  readonly hideMic?: boolean;
}) {
  const [text, setText] = useState(props.initialDraft ?? "");
  const [dictationState, setDictationState] = useState<DictationState>(INITIAL_DICTATION_STATE);
  const inputRef = useRef<TextInputRef>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const fallbackRef = useRef(props.dictationFallback);
  fallbackRef.current = props.dictationFallback;
  const onDraftChangeRef = useRef(props.onDraftChange);
  onDraftChangeRef.current = props.onDraftChange;

  const dictationController = useMemo(
    () =>
      new DictationController({
        getDraft: () => textRef.current,
        setDraft: (merged) => {
          textRef.current = merged;
          setText(merged);
          onDraftChangeRef.current?.(merged);
          try {
            inputRef.current?.setText(merged);
          } catch {
            // Native ref may not be mounted yet.
          }
        },
        sttFallback: {
          pairedHost: () => {
            const cfg = fallbackRef.current?.pairedHost;
            return typeof cfg === "function" ? cfg() : (cfg ?? null);
          },
          cloudStt: () => {
            const cfg = fallbackRef.current?.cloudStt;
            return typeof cfg === "function" ? cfg() : (cfg ?? null);
          },
        },
      }),
    [],
  );

  useEffect(() => {
    const unsub = dictationController.subscribe((next) => {
      setDictationState(next);
    });
    return () => {
      unsub();
      void dictationController.dispose();
    };
  }, [dictationController]);

  const dictating =
    dictationState.phase === "recording" || dictationState.phase === "preparing";
  const transcribing = dictationState.phase === "transcribing";

  // Sync draft when switching sessions or receiving a Reuse prefill.
  useEffect(() => {
    const draft = props.initialDraft ?? "";
    setText(draft);
    try {
      inputRef.current?.setText(draft);
    } catch {
      // ignore
    }
  }, [props.initialDraft]);

  useEffect(() => {
    if (props.prefill && props.prefill.text.length > 0) {
      setText(props.prefill.text);
      props.onDraftChange?.(props.prefill.text);
      try {
        inputRef.current?.setText(props.prefill.text);
        inputRef.current?.focus();
      } catch {
        // Native ref may not be mounted yet.
      }
    }
  }, [props.prefill]);

  const trimmed = text.trim();
  const hasAttachments = (props.attachments?.length ?? 0) > 0;
  const canSend = trimmed.length > 0 || hasAttachments;
  const activePlaceholder = dictating
    ? "Listening… Tap mic to stop"
    : transcribing
      ? "Transcribing…"
      : (props.placeholder ?? "Ask OpenAgents");

  const handleToggleDictation = () => {
    try {
      OABridge.haptic(dictating ? "medium" : "light");
    } catch {
      // ignore
    }
    void dictationController.toggleTapDictation();
  };

  const handleCancelDictation = () => {
    try {
      OABridge.haptic("light");
    } catch {
      // ignore
    }
    void dictationController.cancelDictation();
  };

  const inputHeight = useMemo(() => estimateComposerHeight(text), [text]);

  const handleTextChanged = (next: string) => {
    setText(next);
    props.onDraftChange?.(next);
  };

  const handleSend = () => {
    if (!canSend) return;
    const payload = trimmed || "Describe the attached image.";
    setText("");
    props.onDraftChange?.("");
    try {
      OABridge.haptic("light");
      inputRef.current?.setText("");
      void Keyboard.dismiss({ animated: true });
    } catch {
      // Ignore outside native runtime.
    }
    props.onSend(payload);
  };

  const handleStop = () => {
    try {
      OABridge.haptic("medium");
    } catch {
      // ignore
    }
    props.onStop?.();
  };

  return (
    <View layout={{ gap: 8 }}>
      {dictating || transcribing || dictationState.lastError ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 7,
            borderWidth: 1,
          }}
          style={{
            background: dictationState.lastError ? THEME.dangerBg : THEME.surface1,
            borderColor: dictationState.lastError ? THEME.dangerBorder : THEME.accentBorder,
            cornerRadius: 12,
          }}
        >
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <Icon
              name={dictationState.lastError ? "exclamationmark.triangle" : "waveform"}
              size={13}
              color={dictationState.lastError ? THEME.danger : THEME.accent}
            />
            <Text
              color={dictationState.lastError ? THEME.danger : THEME.inkPrimary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
              layout={{ flex: 1 }}
            >
              {dictationState.lastError
                ? dictationState.lastError
                : transcribing
                  ? "Transcribing dictation…"
                  : `Dictating · ${(dictationState.durationMillis / 1000).toFixed(1)}s`}
            </Text>
          </View>
          {dictating ? (
            <Pressable onPress={handleCancelDictation} accessibilityTitle="Cancel dictation">
              <Text
                color={THEME.inkMuted}
                font={PSIONIC_FONTS.sans.medium}
                fontSize={12}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                Cancel
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {props.attachments && props.attachments.length > 0 ? (
        <ScrollView
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          layout={{ flex: 0, height: 34 }}
        >
          <ScrollViewContent layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
            {props.attachments.map((att, idx) => (
              <Pressable
                key={`${att.name}_${idx}`}
                onPress={() => props.onRemoveAttachment?.(idx)}
                accessibilityTitle={`Remove ${att.name}`}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderWidth: 1,
                }}
                style={{
                  background: THEME.accentBg,
                  borderColor: THEME.accentBorder,
                  cornerRadius: 999,
                }}
              >
                <Icon name="photo" size={13} color={THEME.accent} />
                <Text
                  color={THEME.inkPrimary}
                  font={PSIONIC_FONTS.mono.medium}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {att.name}
                </Text>
                <Icon name="xmark" size={10} color={THEME.inkMuted} />
              </Pressable>
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      {props.chips && props.chips.length > 0 ? (
        <ScrollView
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          layout={{ flex: 0, height: 30 }}
        >
          <ScrollViewContent layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
            {props.chips.map((chip) => (
              <Pressable
                key={chip.id}
                onPress={() => props.onRemoveChip?.(chip.id)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderWidth: 1,
                }}
                style={{
                  background: chip.kind === "host" ? THEME.accentBg : THEME.surface1,
                  borderColor: chip.kind === "host" ? THEME.accentBorder : THEME.border,
                  cornerRadius: 999,
                }}
              >
                <Text
                  color={chip.kind === "host" ? THEME.accent : THEME.inkPrimary}
                  font={PSIONIC_FONTS.mono.medium}
                  fontSize={11}
                  numberOfLines={1}
                  iosRenderer="core-text"
                >
                  {chip.label}
                </Text>
                {props.onRemoveChip ? (
                  <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.semibold} fontSize={11}>
                    ×
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </ScrollViewContent>
        </ScrollView>
      ) : null}

      <GlassSurface
        cornerRadius={24}
        layout={{
          flexDirection: "row",
          alignItems: "flex-end",
          gap: 8,
          paddingHorizontal: 8,
          paddingVertical: 6,
        }}
      >
        {!props.hideAttach ? (
          <Pressable
            onPress={() => {
              try {
                OABridge.haptic("light");
              } catch {
                // ignore
              }
              props.onAttach?.();
            }}
            accessibilityTitle="Attach image"
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 1,
            }}
            style={{
              background: THEME.surface2,
              cornerRadius: 999,
            }}
          >
            <Icon name="plus" size={16} color={THEME.inkPrimary} />
          </Pressable>
        ) : null}

        <TextInput
          ref={inputRef}
          multiline={true}
          placeholder={activePlaceholder}
          defaultValue={props.initialDraft ?? ""}
          onTextChanged={(change) => handleTextChanged(change.text)}
          layout={{
            flex: 1,
            height: inputHeight,
            paddingHorizontal: props.hideAttach ? 10 : 6,
            paddingVertical: 7,
          }}
        />

        {!props.hideMic && !props.streaming && (!canSend || dictating || transcribing) ? (
          <Pressable
            onPress={handleToggleDictation}
            accessibilityTitle={dictating ? "Stop dictation" : "Dictate"}
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: dictating ? 1 : 0,
              marginBottom: 1,
            }}
            style={{
              background: dictating ? THEME.accentBg : "#00000000",
              borderColor: dictating ? THEME.accent : "#00000000",
              cornerRadius: 999,
            }}
          >
            <Icon
              name={dictating || transcribing ? "waveform" : "mic"}
              size={16}
              color={dictating || transcribing ? THEME.accent : THEME.inkSecondary}
            />
          </Pressable>
        ) : null}

        {props.streaming ? (
          <Pressable
            onPress={handleStop}
            accessibilityTitle="Stop generation"
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
              borderWidth: 1,
              marginBottom: 1,
            }}
            style={{
              background: THEME.dangerBg,
              borderColor: THEME.dangerBorder,
              cornerRadius: 999,
            }}
          >
            <Icon name="stop.fill" size={13} color={THEME.danger} />
          </Pressable>
        ) : null}

        {canSend ? (
          <Pressable
            onPress={handleSend}
            accessibilityTitle="Send message"
            layout={{
              width: 34,
              height: 34,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 1,
            }}
            style={{
              background: "#FFFFFF",
              cornerRadius: 999,
            }}
          >
            <Icon name="arrow.up" size={16} color="#000000" />
          </Pressable>
        ) : null}
      </GlassSurface>
    </View>
  );
}
