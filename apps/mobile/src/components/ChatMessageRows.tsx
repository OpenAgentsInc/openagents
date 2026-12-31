import { useEffect, useMemo, useState } from "react";
import type { RoutineRecord } from "@openagentsinc/app-contracts";
import { containsSecret, redactSecrets } from "@openagentsinc/shared/app";
import { Keyboard, Text, View } from "nitro-ui-renderer";
import { extractCitationChips, type UserReactionEmoji } from "../host/agentCards.ts";
import type { MarkdownBlock } from "../host/transcriptParser.ts";
import { PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { copyTextWithHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { RichMarkdownDocument } from "../ui/MarkdownBlocks.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";
import { InlineCitationChipRow, UserReactionBadge } from "./AgentCards.tsx";
import {
  MaskedText,
  resolveMaskedCopyText,
  toggleSecretIndex,
} from "./RedactedSecretControl.tsx";
import { ThreadLifecycleRow } from "./ThreadExtras.tsx";

export function CopyPill(props: { readonly text: string; readonly label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Pressable
      onPress={() => {
        copyTextWithHaptic(props.text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
      accessibilityTitle="Copy text"
      layout={{ flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 2 }}
    >
      <Icon
        name={copied ? "checkmark" : "doc.on.doc"}
        size={12}
        color={copied ? THEME.ok : THEME.inkMuted}
      />
      <Text
        color={copied ? THEME.ok : THEME.inkMuted}
        font={PSIONIC_FONTS.mono.regular}
        fontSize={11}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {copied ? "Copied" : (props.label ?? "Copy")}
      </Text>
    </Pressable>
  );
}

export function ThoughtDisclosureRow(props: {
  readonly headline: string;
  readonly text: string;
  readonly defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(props.defaultOpen));

  return (
    <View layout={{ paddingHorizontal: 16, paddingVertical: 4, gap: 6 }}>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          paddingVertical: 4,
          paddingHorizontal: 2,
        }}
      >
        <Icon name="brain" size={13} color={THEME.inkMuted} />
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={13}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ flex: 1 }}
        >
          {`Thought · ${props.headline}`}
        </Text>
        <Icon
          name={open ? "chevron.down" : "chevron.right"}
          size={11}
          color={THEME.inkMuted}
        />
      </Pressable>
      {open ? (
        <View
          layout={{
            paddingHorizontal: 12,
            paddingVertical: 10,
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.separator,
            cornerRadius: 12,
          }}
        >
          <RichMarkdownDocument
            markdown={props.text}
            fontSize={13}
            lineHeight={19}
            color={THEME.inkSecondary}
            selectable={true}
          />
        </View>
      ) : null}
    </View>
  );
}

export function T3UserPromptRow(props: {
  readonly text: string;
  readonly timestamp?: string;
  readonly reaction?: UserReactionEmoji;
  readonly onReuse: (text: string) => void;
}) {
  const [showActions, setShowActions] = useState(false);
  const [revealedSecrets, setRevealedSecrets] = useState<ReadonlySet<number>>(
    () => new Set(),
  );

  useEffect(() => {
    setRevealedSecrets(new Set());
  }, [props.text]);

  const copyText = useMemo(
    () => resolveMaskedCopyText(props.text, revealedSecrets),
    [props.text, revealedSecrets],
  );

  return (
    <View layout={{ alignItems: "flex-end", paddingHorizontal: 16, paddingVertical: 6, gap: 5 }}>
      <Pressable
        onPress={() => {
          void Keyboard.dismiss({ animated: true });
          setShowActions((v) => !v);
        }}
        layout={{ maxWidth: "84%" }}
      >
        <View
          layout={{
            paddingHorizontal: 15,
            paddingVertical: 11,
          }}
          style={{
            background: THEME.surfaceUser,
            cornerRadius: 20,
          }}
        >
          <MaskedText
            text={props.text}
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={15}
            lineHeight={21}
            revealedIndices={revealedSecrets}
            onToggleSecret={(idx) =>
              setRevealedSecrets((prev) => toggleSecretIndex(prev, idx))
            }
          />
        </View>
      </Pressable>

      <UserReactionBadge emoji={props.reaction} />

      {showActions ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
            paddingRight: 4,
          }}
        >
          {props.timestamp ? (
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
              {props.timestamp}
            </Text>
          ) : null}
          <CopyPill text={copyText} />
          <Pressable
            onPress={() => props.onReuse(props.text)}
            layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <Icon name="arrow.uturn.backward" size={12} color={THEME.accent} />
            <Text color={THEME.accent} font={PSIONIC_FONTS.sans.medium} fontSize={12}>
              Reuse
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/**
 * T3-style borderless full-bleed assistant markdown directly on pure `#000000` OLED ground,
 * backed by native selectable `OAMarkdownView` (`RichMarkdownDocument`) + 153-lang `<CodeBlockCard>`,
 * inline citation chips, and 1-tap Copy action.
 */
export function T3AssistantProseRow(props: {
  readonly blocks: ReadonlyArray<MarkdownBlock>;
  readonly fallbackText: string;
  readonly codeWrap?: boolean;
  readonly timestamp?: string;
  readonly metricsLabel?: string;
  readonly streaming?: boolean;
  readonly onSecretProvided?: (key: string) => void;
  readonly onEnableRoutine?: (
    routine: RoutineRecord,
  ) => Promise<RoutineRecord | void> | RoutineRecord | void;
  readonly onRoutineEnabled?: (routine: RoutineRecord) => void;
}) {
  const citations = useMemo(() => extractCitationChips(props.fallbackText), [props.fallbackText]);
  const copyText = useMemo(
    () =>
      containsSecret(props.fallbackText)
        ? redactSecrets(props.fallbackText)
        : props.fallbackText,
    [props.fallbackText],
  );

  return (
    <Pressable
      onPress={() => void Keyboard.dismiss({ animated: true })}
      layout={{ gap: 10, paddingHorizontal: 18, paddingVertical: 6 }}
    >
      <RichMarkdownDocument
        markdown={props.fallbackText}
        fontSize={15}
        lineHeight={22}
        selectable={true}
        codeWrap={props.codeWrap}
        onSecretProvided={props.onSecretProvided}
        onEnableRoutine={props.onEnableRoutine}
        onRoutineEnabled={props.onRoutineEnabled}
      />

      {citations.length > 0 ? <InlineCitationChipRow chips={citations} /> : null}

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingTop: 2,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
          {props.streaming ? <PillBadge label="STREAMING" tone="accent" mono={true} /> : null}
          {props.timestamp ? (
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
              {props.timestamp}
            </Text>
          ) : null}
          {props.metricsLabel ? (
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
              {props.metricsLabel}
            </Text>
          ) : null}
        </View>
        {!props.streaming ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <CopyPill text={copyText} />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

export function TurnErrorCard(props: {
  readonly message: string;
  readonly aborted?: boolean;
  readonly timestamp?: string;
  readonly onRetry?: () => void;
}) {
  if (props.aborted) {
    return (
      <View layout={{ paddingHorizontal: 16, paddingVertical: 4 }}>
        <ThreadLifecycleRow label="Stopped" detail={props.timestamp ?? "Interrupted"} />
      </View>
    );
  }

  return (
    <View layout={{ paddingHorizontal: 16, paddingVertical: 6 }}>
      <View
        layout={{ padding: 13, gap: 8, borderWidth: 1 }}
        style={{
          background: THEME.dangerBg,
          borderColor: THEME.dangerBorder,
          cornerRadius: 14,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <PillBadge label="TURN ERROR" tone="danger" mono={true} />
          {props.timestamp ? (
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
              {props.timestamp}
            </Text>
          ) : null}
        </View>
        <MaskedText
          text={props.message}
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={12}
          lineHeight={17}
        />
        {props.onRetry ? (
          <View layout={{ flexDirection: "row" }}>
            <Button label="Retry" variant="secondary" size="sm" onPress={props.onRetry} />
          </View>
        ) : null}
      </View>
    </View>
  );
}
