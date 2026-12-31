import { useEffect, useMemo, useRef, useState } from "react";
import type { RoutineRecord } from "@openagentsinc/app-contracts";
import {
  containsSecret,
  isRoutineOfferFenceLanguage,
  isSecretRequestFenceLanguage,
  parseRoutineOfferBlock,
  parseSecretRequestBlock,
} from "@openagentsinc/shared/app";
import { OABridge } from "app-oabridge";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";
import { tokenizeCode, type SyntaxLine } from "../host/syntaxHighlight.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";
import {
  MobileOfferRoutineCard,
  MobileSecretRequestCard,
} from "./InlineAutopilotCards.tsx";
import {
  buildMaskedCodeLines,
  type MaskedCodeLine,
  RedactedSecretControl,
  resolveMaskedCopyText,
  toggleSecretIndex,
} from "./RedactedSecretControl.tsx";

export interface CodeBlockCardProps {
  readonly code: string;
  readonly language?: string;
  readonly filename?: string;
  /** When true, wraps long lines instead of scrolling horizontally. Defaults to false. */
  readonly codeWrap?: boolean;
  /** Optional gutter line numbers. Defaults to false for compact chat blocks. */
  readonly showLineNumbers?: boolean;
  /** Optional starting line number when `showLineNumbers` is enabled. */
  readonly startLineNumber?: number;
  /** Optional callback invoked with only the key name when a secret request card saves to Keychain. */
  readonly onSecretProvided?: (key: string) => void;
  /** Optional custom handler for enabling a proposed routine offer. */
  readonly onEnableRoutine?: (
    routine: RoutineRecord,
  ) => Promise<RoutineRecord | void> | RoutineRecord | void;
  /** Optional callback invoked after a routine offer is enabled. */
  readonly onRoutineEnabled?: (routine: RoutineRecord) => void;
}

function CodeLineRow(props: {
  readonly line: SyntaxLine;
  readonly codeWrap: boolean;
  readonly showLineNumbers: boolean;
  readonly lineNumberWidth: number;
  readonly startLineNumber: number;
}) {
  const displayNumber = props.startLineNumber + props.line.lineNumber - 1;
  const hasTokens = props.line.tokens.length > 0;

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "flex-start",
        minHeight: 18,
      }}
    >
      {props.showLineNumbers ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={11}
          lineHeight={18}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ width: props.lineNumberWidth, marginRight: 10 }}
        >
          {String(displayNumber)}
        </Text>
      ) : null}

      {props.codeWrap ? (
        <View
          layout={{
            flex: 1,
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "flex-start",
          }}
        >
          {hasTokens ? (
            props.line.tokens.map((tok, idx) => (
              <Text
                key={idx}
                color={tok.color}
                font={PSIONIC_FONTS.mono.regular}
                fontSize={12}
                lineHeight={18}
              >
                {tok.text}
              </Text>
            ))
          ) : (
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.regular} fontSize={12} lineHeight={18}>
              {" "}
            </Text>
          )}
        </View>
      ) : (
        <View layout={{ flexDirection: "row", alignItems: "flex-start" }}>
          {hasTokens ? (
            props.line.tokens.map((tok, idx) => (
              <Text
                key={idx}
                color={tok.color}
                font={PSIONIC_FONTS.mono.regular}
                fontSize={12}
                lineHeight={18}
                numberOfLines={1}
                iosRenderer="core-text"
              >
                {tok.text}
              </Text>
            ))
          ) : (
            <Text
              color={THEME.inkPrimary}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={12}
              lineHeight={18}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {" "}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

function MaskedCodeLineRow(props: {
  readonly line: MaskedCodeLine;
  readonly codeWrap: boolean;
  readonly showLineNumbers: boolean;
  readonly lineNumberWidth: number;
  readonly startLineNumber: number;
  readonly revealedSecrets: ReadonlySet<number>;
  readonly onToggleSecret: (secretIndex: number) => void;
}) {
  const displayNumber = props.startLineNumber + props.line.lineNumber - 1;
  const hasParts = props.line.parts.length > 0;

  const renderParts = (wrap: boolean) =>
    hasParts ? (
      props.line.parts.map((part, idx) => {
        if (part.kind === "secret") {
          return (
            <RedactedSecretControl
              key={`csec-${part.secretIndex}-${idx}`}
              label={part.label}
              value={part.value}
              revealed={props.revealedSecrets.has(part.secretIndex)}
              onToggle={() => props.onToggleSecret(part.secretIndex)}
              compact={true}
            />
          );
        }

        return part.tokens.map((tok, tokIdx) =>
          wrap ? (
            <Text
              key={`ctok-${idx}-${tokIdx}`}
              color={tok.color}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={12}
              lineHeight={18}
            >
              {tok.text}
            </Text>
          ) : (
            <Text
              key={`ctok-${idx}-${tokIdx}`}
              color={tok.color}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={12}
              lineHeight={18}
              numberOfLines={1}
              iosRenderer="core-text"
            >
              {tok.text}
            </Text>
          ),
        );
      })
    ) : wrap ? (
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.mono.regular}
        fontSize={12}
        lineHeight={18}
      >
        {" "}
      </Text>
    ) : (
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.mono.regular}
        fontSize={12}
        lineHeight={18}
        numberOfLines={1}
        iosRenderer="core-text"
      >
        {" "}
      </Text>
    );

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 20,
      }}
    >
      {props.showLineNumbers ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.mono.regular}
          fontSize={11}
          lineHeight={18}
          numberOfLines={1}
          iosRenderer="core-text"
          layout={{ width: props.lineNumberWidth, marginRight: 10 }}
        >
          {String(displayNumber)}
        </Text>
      ) : null}

      {props.codeWrap ? (
        <View
          layout={{
            flex: 1,
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 4,
          }}
        >
          {renderParts(true)}
        </View>
      ) : (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          {renderParts(false)}
        </View>
      )}
    </View>
  );
}

/**
 * Dispatches valid `openagents-secret-request` (`SecretRequest`) and `openagents-routine-offer` (`RoutineOffer`)
 * fenced blocks to their interactive Nitro UI cards, falling back to syntax-highlighted code
 * on invalid JSON, invalid keys, or embedded secrets.
 */
export function CodeBlockCard(props: CodeBlockCardProps) {
  if (props.language && isSecretRequestFenceLanguage(props.language)) {
    const directive = parseSecretRequestBlock(props.code);
    if (directive) {
      return (
        <MobileSecretRequestCard
          directive={directive}
          onProvided={props.onSecretProvided}
        />
      );
    }
  }
  if (props.language && isRoutineOfferFenceLanguage(props.language)) {
    const offer = parseRoutineOfferBlock(props.code);
    if (offer) {
      return (
        <MobileOfferRoutineCard
          offer={offer}
          onEnableRoutine={props.onEnableRoutine}
          onEnabled={props.onRoutineEnabled}
        />
      );
    }
  }
  return <StandardCodeBlockCard {...props} />;
}

function StandardCodeBlockCard(props: CodeBlockCardProps) {
  const codeWrap = props.codeWrap ?? false;
  const showLineNumbers = props.showLineNumbers ?? false;
  const startLineNumber = props.startLineNumber ?? 1;

  const [copied, setCopied] = useState(false);
  const [revealedSecrets, setRevealedSecrets] = useState<ReadonlySet<number>>(
    () => new Set(),
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setRevealedSecrets(new Set());
  }, [props.code]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const hasSecrets = useMemo(() => containsSecret(props.code), [props.code]);

  const highlighted = useMemo(
    () => (hasSecrets ? null : tokenizeCode(props.code, props.language)),
    [props.code, props.language, hasSecrets],
  );

  const maskedCode = useMemo(
    () => (hasSecrets ? buildMaskedCodeLines(props.code, props.language) : null),
    [props.code, props.language, hasSecrets],
  );

  const displayLanguage = maskedCode
    ? maskedCode.displayLanguage
    : highlighted!.displayLanguage;
  const totalLines = maskedCode ? maskedCode.lines.length : highlighted!.lines.length;

  const lineNumberWidth = useMemo(() => {
    const maxLine = startLineNumber + totalLines - 1;
    const digits = Math.max(2, String(maxLine).length);
    return digits * 7 + 4;
  }, [totalLines, startLineNumber]);

  const handleToggleSecret = (secretIndex: number) => {
    setRevealedSecrets((prev) => toggleSecretIndex(prev, secretIndex));
  };

  const handleCopy = () => {
    const copyText = hasSecrets
      ? resolveMaskedCopyText(props.code, revealedSecrets)
      : props.code;
    try {
      OABridge.copyToClipboard(copyText);
      OABridge.haptic("light");
    } catch {
      // Safe no-op in non-native environments
    }
    setCopied(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 1600);
  };

  return (
    <View
      layout={{ overflow: "hidden", borderWidth: 1 }}
      style={{
        background: THEME.surface0,
        borderColor: THEME.border,
        cornerRadius: 12,
      }}
    >
      {/* Sticky header stays pinned above the horizontal ScrollView */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          paddingHorizontal: 11,
          paddingVertical: 7,
        }}
        style={{ background: THEME.surface1 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
          <Icon
            name="chevron.left.forwardslash.chevron.right"
            size={12}
            color={THEME.inkMuted}
          />
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.medium}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {displayLanguage}
          </Text>
          {props.filename ? (
            <Text
              color={THEME.inkMuted}
              font={PSIONIC_FONTS.mono.regular}
              fontSize={11}
              numberOfLines={1}
              iosRenderer="core-text"
              layout={{ flex: 1 }}
            >
              {props.filename}
            </Text>
          ) : null}
        </View>

        <Pressable
          onPress={handleCopy}
          accessibilityTitle={copied ? "Copied code" : "Copy code"}
          layout={{
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 3,
            borderWidth: 1,
          }}
          style={{
            background: copied ? THEME.okBg : THEME.surface2,
            borderColor: copied ? THEME.okBorder : THEME.border,
            cornerRadius: 999,
          }}
        >
          <Icon
            name={copied ? "checkmark" : "doc.on.doc"}
            size={11}
            color={copied ? THEME.ok : THEME.inkSecondary}
          />
          <Text
            color={copied ? THEME.ok : THEME.inkSecondary}
            font={PSIONIC_FONTS.mono.medium}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            {copied ? "Copied" : "Copy"}
          </Text>
        </Pressable>
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      {codeWrap ? (
        <View layout={{ paddingHorizontal: 11, paddingVertical: 10, gap: 1 }}>
          {maskedCode
            ? maskedCode.lines.map((line) => (
                <MaskedCodeLineRow
                  key={line.lineNumber}
                  line={line}
                  codeWrap={true}
                  showLineNumbers={showLineNumbers}
                  lineNumberWidth={lineNumberWidth}
                  startLineNumber={startLineNumber}
                  revealedSecrets={revealedSecrets}
                  onToggleSecret={handleToggleSecret}
                />
              ))
            : highlighted!.lines.map((line) => (
                <CodeLineRow
                  key={line.lineNumber}
                  line={line}
                  codeWrap={true}
                  showLineNumbers={showLineNumbers}
                  lineNumberWidth={lineNumberWidth}
                  startLineNumber={startLineNumber}
                />
              ))}
        </View>
      ) : (
        <ScrollView
          showsHorizontalScrollIndicator={true}
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
        >
          <ScrollViewContent
            layout={{
              paddingHorizontal: 11,
              paddingVertical: 10,
              gap: 1,
              alignItems: "flex-start",
            }}
          >
            {maskedCode
              ? maskedCode.lines.map((line) => (
                  <MaskedCodeLineRow
                    key={line.lineNumber}
                    line={line}
                    codeWrap={false}
                    showLineNumbers={showLineNumbers}
                    lineNumberWidth={lineNumberWidth}
                    startLineNumber={startLineNumber}
                    revealedSecrets={revealedSecrets}
                    onToggleSecret={handleToggleSecret}
                  />
                ))
              : highlighted!.lines.map((line) => (
                  <CodeLineRow
                    key={line.lineNumber}
                    line={line}
                    codeWrap={false}
                    showLineNumbers={showLineNumbers}
                    lineNumberWidth={lineNumberWidth}
                    startLineNumber={startLineNumber}
                  />
                ))}
          </ScrollViewContent>
        </ScrollView>
      )}
    </View>
  );
}
