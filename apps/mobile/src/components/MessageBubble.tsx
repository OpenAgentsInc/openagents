import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

export function NewUnreadDivider(props: { readonly timestamp: string }) {
  return (
    <View layout={{ gap: 10, paddingVertical: 6 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View layout={{ flex: 1, height: 1 }} style={{ background: THEME.accentBorder }} />
        <Text color={THEME.accent} font={PSIONIC_FONTS.mono.medium} fontSize={11}>
          NEW
        </Text>
        <View layout={{ flex: 1, height: 1 }} style={{ background: THEME.accentBorder }} />
      </View>
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        layout={{ alignSelf: "center" }}
      >
        {props.timestamp}
      </Text>
    </View>
  );
}

export function UserMessageBubble(props: {
  readonly text: string;
  readonly reaction?: string;
  readonly timestamp?: string;
}) {
  return (
    <View layout={{ alignItems: "flex-end", gap: 4 }}>
      <View layout={{ maxWidth: "84%", position: "relative" }}>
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
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={15}
            lineHeight={21}
          >
            {props.text}
          </Text>
        </View>
        {props.reaction ? (
          <View
            layout={{
              alignSelf: "flex-end",
              marginTop: -8,
              marginRight: 8,
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderWidth: 1,
            }}
            style={{
              background: THEME.surface1,
              borderColor: THEME.borderStrong,
              cornerRadius: 999,
            }}
          >
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.regular} fontSize={12}>
              {props.reaction}
            </Text>
          </View>
        ) : null}
      </View>
      {props.timestamp ? (
        <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
          {props.timestamp}
        </Text>
      ) : null}
    </View>
  );
}

export interface CitationLink {
  readonly provider: "GH" | "FILE" | "WEB";
  readonly label: string;
}

export function AssistantMessageBubble(props: {
  readonly text: string;
  readonly bullets?: ReadonlyArray<string>;
  readonly codeSnippet?: string;
  readonly citations?: ReadonlyArray<CitationLink>;
  readonly onCitationPress?: (citation: CitationLink) => void;
}) {
  return (
    <View
      layout={{
        alignSelf: "flex-start",
        maxWidth: "92%",
        paddingHorizontal: 15,
        paddingVertical: 13,
        gap: 10,
        borderWidth: 1,
      }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 20,
      }}
    >
      <Text
        color={THEME.inkPrimary}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={15}
        lineHeight={22}
      >
        {props.text}
      </Text>

      {props.bullets && props.bullets.length > 0 ? (
        <View layout={{ gap: 6 }}>
          {props.bullets.map((item, i) => (
            <View key={i} layout={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <Text color={THEME.accent} font={PSIONIC_FONTS.sans.bold} fontSize={14}>
                •
              </Text>
              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={14}
                lineHeight={20}
                layout={{ flex: 1 }}
              >
                {item}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {props.codeSnippet ? (
        <View
          layout={{ paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1 }}
          style={{
            background: THEME.surface0,
            borderColor: THEME.separator,
            cornerRadius: 10,
          }}
        >
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.mono.regular}
            fontSize={12}
            lineHeight={18}
          >
            {props.codeSnippet}
          </Text>
        </View>
      ) : null}

      {props.citations && props.citations.length > 0 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {props.citations.map((cite) => (
            <Pressable
              key={`${cite.provider}-${cite.label}`}
              onPress={() => props.onCitationPress?.(cite)}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderWidth: 1,
              }}
              style={{
                background: THEME.surface2,
                borderColor: THEME.borderStrong,
                cornerRadius: 8,
              }}
            >
              <Text color={THEME.accent} font={PSIONIC_FONTS.mono.bold} fontSize={10}>
                {cite.provider}
              </Text>
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.mono.medium} fontSize={12}>
                {cite.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function ConnectorAuthCard(props: {
  readonly appName: string;
  readonly iconGlyph: string;
  readonly iconBg: string;
  readonly description: string;
  readonly initialConnected?: boolean;
}) {
  const [connected, setConnected] = useState(props.initialConnected ?? false);

  return (
    <View
      layout={{ padding: 15, gap: 14, borderWidth: 1 }}
      style={{
        background: THEME.surface1,
        borderColor: THEME.border,
        cornerRadius: 20,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
        <View
          layout={{
            width: 42,
            height: 42,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: props.iconBg,
            cornerRadius: 12,
          }}
        >
          <Text color="#FFFFFF" font={PSIONIC_FONTS.mono.bold} fontSize={15}>
            {props.iconGlyph}
          </Text>
        </View>
        <View layout={{ flex: 1, gap: 3 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.semibold} fontSize={16}>
              {props.appName}
            </Text>
            <View
              layout={{
                width: 16,
                height: 16,
                alignItems: "center",
                justifyContent: "center",
              }}
              style={{ background: THEME.verified, cornerRadius: 999 }}
            >
              <Text color="#FFFFFF" font={PSIONIC_FONTS.sans.bold} fontSize={10}>
                ✓
              </Text>
            </View>
          </View>
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={14}
            lineHeight={19}
          >
            {props.description}
          </Text>
        </View>
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text
          color={connected ? THEME.ok : THEME.inkMuted}
          font={PSIONIC_FONTS.sans.medium}
          fontSize={13}
        >
          {connected ? "Connected" : "Not connected yet"}
        </Text>
        <Button
          label={connected ? "Manage" : "Authorize"}
          variant={connected ? "secondary" : "primary"}
          size="sm"
          onPress={() => setConnected((v) => !v)}
        />
      </View>
    </View>
  );
}

export function ChoiceQuestionCard(props: {
  readonly question: string;
  readonly options: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  readonly dismissible?: boolean;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  return (
    <View layout={{ gap: 6 }}>
      <View
        layout={{ padding: 15, gap: 12, borderWidth: 1 }}
        style={{
          background: THEME.surface1,
          borderColor: THEME.border,
          cornerRadius: 20,
        }}
      >
        <View
          layout={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <Text
            color={THEME.inkPrimary}
            font={PSIONIC_FONTS.sans.semibold}
            fontSize={15}
            lineHeight={21}
            layout={{ flex: 1 }}
          >
            {props.question}
          </Text>
          {props.dismissible ? (
            <Pressable onPress={() => setDismissed(true)} layout={{ paddingHorizontal: 4 }}>
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={16}>
                ×
              </Text>
            </Pressable>
          ) : null}
        </View>

        <View layout={{ gap: 8 }}>
          {props.options.map((opt) => {
            const isSelected = selected === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => setSelected(opt.key)}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  paddingHorizontal: 10,
                  paddingVertical: 9,
                  borderWidth: 1,
                }}
                style={{
                  background: isSelected ? THEME.surface2 : THEME.surface0,
                  borderColor: isSelected ? THEME.inkPrimary : THEME.separator,
                  cornerRadius: 12,
                }}
              >
                <View
                  layout={{
                    width: 24,
                    height: 24,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                  style={{
                    background: isSelected ? "#FFFFFF" : THEME.surface2,
                    cornerRadius: 7,
                  }}
                >
                  <Text
                    color={isSelected ? "#000000" : THEME.inkSecondary}
                    font={PSIONIC_FONTS.mono.bold}
                    fontSize={12}
                  >
                    {opt.key}
                  </Text>
                </View>
                <Text
                  color={isSelected ? THEME.inkPrimary : THEME.inkSecondary}
                  font={PSIONIC_FONTS.sans.medium}
                  fontSize={14}
                  layout={{ flex: 1 }}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <Text
        color={THEME.inkMuted}
        font={PSIONIC_FONTS.sans.regular}
        fontSize={12}
        layout={{ paddingLeft: 6 }}
      >
        {selected ? `Selected option ${selected}` : "Or answer in the chat below"}
      </Text>
    </View>
  );
}
