import { useState } from "react";
import {
  ScrollView,
  ScrollViewContent,
  Text,
  TextInput,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import {
  deleteCustomAgentPersona,
  loadAllAgentPersonas,
  saveCustomAgentPersona,
  type AgentPersona,
} from "../host/agentPersonas.ts";
import { PillBadge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { triggerHaptic } from "../ui/haptics.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { THEME } from "../ui/theme.ts";

const ACCENT_CHOICES: ReadonlyArray<string> = [
  "#22D3EE",
  "#3B82F6",
  "#22C55E",
  "#A78BFA",
  "#F59E0B",
  "#FB7185",
];

export interface CreateAgentSheetProps {
  readonly onClose: () => void;
  readonly onLaunchAgent: (persona: AgentPersona) => void;
}

export function CreateAgentSheet(props: CreateAgentSheetProps) {
  const safeArea = useSafeAreaInsets();
  const [personas, setPersonas] = useState<ReadonlyArray<AgentPersona>>(() =>
    loadAllAgentPersonas(),
  );
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [instructions, setInstructions] = useState("");
  const [accentColor, setAccentColor] = useState(ACCENT_CHOICES[0]!);

  const handleSaveCustom = () => {
    if (!name.trim()) return;
    triggerHaptic("success");
    const { persona, all } = saveCustomAgentPersona({
      name,
      role: role.trim() || "Specialist Agent",
      instructions: instructions.trim() || `Act as ${name.trim()} and help concisely.`,
      accentColor,
    });
    setPersonas(all);
    setName("");
    setRole("");
    setInstructions("");
    setShowCustomForm(false);
    props.onLaunchAgent(persona);
  };

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      {/* Header */}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: Math.max(54, safeArea.top + 8),
          paddingBottom: 12,
          paddingHorizontal: 16,
        }}
      >
        <Pressable
          onPress={() => {
            triggerHaptic("light");
            props.onClose();
          }}
          accessibilityTitle="Close"
          layout={{
            width: 34,
            height: 34,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
          }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.border,
            cornerRadius: 999,
          }}
        >
          <Icon name="xmark" size={14} color={THEME.inkPrimary} />
        </Pressable>

        <Text
          color={THEME.inkPrimary}
          font={PSIONIC_FONTS.sans.bold}
          fontSize={17}
          numberOfLines={1}
          iosRenderer="core-text"
        >
          Agents & Teammates
        </Text>

        <Button
          label={showCustomForm ? "Templates" : "+ Custom"}
          variant="secondary"
          size="sm"
          onPress={() => {
            triggerHaptic("light");
            setShowCustomForm((v) => !v);
          }}
        />
      </View>

      <View layout={{ height: 1 }} style={{ background: THEME.separator }} />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 14,
            paddingBottom: Math.max(40, safeArea.bottom + 24),
            gap: 12,
          }}
        >
          {showCustomForm ? (
            <View
              layout={{ padding: 15, gap: 12, borderWidth: 1 }}
              style={{
                background: THEME.surface1,
                borderColor: THEME.accentBorder,
                cornerRadius: 18,
              }}
            >
              <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={15}>
                Create Specialist Agent
              </Text>
              <TextInput
                placeholder="Agent name (e.g. Release Captain)"
                defaultValue={name}
                onTextChanged={(ev) => setName(ev.text)}
                layout={{ minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1 }}
                style={{
                  background: THEME.surface0,
                  borderColor: THEME.borderStrong,
                  cornerRadius: 12,
                }}
              />
              <TextInput
                placeholder="Role (e.g. iOS QA & TestFlight Triage)"
                defaultValue={role}
                onTextChanged={(ev) => setRole(ev.text)}
                layout={{ minHeight: 40, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1 }}
                style={{
                  background: THEME.surface0,
                  borderColor: THEME.borderStrong,
                  cornerRadius: 12,
                }}
              />
              <TextInput
                multiline={true}
                placeholder="Instructions, guidelines, and output format..."
                defaultValue={instructions}
                onTextChanged={(ev) => setInstructions(ev.text)}
                layout={{ minHeight: 84, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1 }}
                style={{
                  background: THEME.surface0,
                  borderColor: THEME.borderStrong,
                  cornerRadius: 12,
                }}
              />
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                {ACCENT_CHOICES.map((color) => (
                  <Pressable
                    key={color}
                    onPress={() => setAccentColor(color)}
                    layout={{
                      width: 28,
                      height: 28,
                      borderWidth: accentColor === color ? 2 : 0,
                    }}
                    style={{
                      background: color,
                      borderColor: "#FFFFFF",
                      cornerRadius: 999,
                    }}
                  />
                ))}
              </View>
              <Button
                label="Create & Start Chat"
                variant="primary"
                size="md"
                fullWidth={true}
                disabled={name.trim().length === 0}
                onPress={handleSaveCustom}
              />
            </View>
          ) : null}

          <Text
            color={THEME.inkMuted}
            font={PSIONIC_FONTS.mono.medium}
            fontSize={11}
            numberOfLines={1}
            iosRenderer="core-text"
          >
            ALWAYS-ON SPECIALIST AGENTS
          </Text>

          {personas.map((persona) => (
            <Pressable
              key={persona.id}
              onPress={() => {
                triggerHaptic("light");
                props.onLaunchAgent(persona);
              }}
              layout={{ padding: 14, gap: 8, borderWidth: 1 }}
              style={{
                background: THEME.surface1,
                borderColor: THEME.border,
                cornerRadius: 16,
              }}
            >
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
                      width: 38,
                      height: 38,
                      alignItems: "center",
                      justifyContent: "center",
                      borderWidth: 1,
                    }}
                    style={{
                      background: THEME.surface0,
                      borderColor: persona.accentColor,
                      cornerRadius: 12,
                    }}
                  >
                    <Icon name={persona.icon} size={17} color={persona.accentColor} />
                  </View>
                  <View layout={{ flex: 1, gap: 1 }}>
                    <Text
                      color={THEME.inkPrimary}
                      font={PSIONIC_FONTS.sans.semibold}
                      fontSize={15}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {persona.name}
                    </Text>
                    <Text
                      color={THEME.inkMuted}
                      font={PSIONIC_FONTS.sans.regular}
                      fontSize={12}
                      numberOfLines={1}
                      iosRenderer="core-text"
                    >
                      {persona.role}
                    </Text>
                  </View>
                </View>

                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {!persona.builtIn ? (
                    <Pressable
                      onPress={() => {
                        triggerHaptic("warning");
                        setPersonas(deleteCustomAgentPersona(persona.id));
                      }}
                      accessibilityTitle={`Delete ${persona.name}`}
                      layout={{ padding: 4 }}
                    >
                      <Icon name="trash" size={14} color={THEME.inkMuted} />
                    </Pressable>
                  ) : null}
                  <PillBadge label="Start" tone="accent" />
                </View>
              </View>

              <Text
                color={THEME.inkSecondary}
                font={PSIONIC_FONTS.sans.regular}
                fontSize={13}
                lineHeight={18}
              >
                {persona.description}
              </Text>

              {persona.defaultCadence ? (
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="alarm" size={12} color={THEME.inkMuted} />
                  <Text color={THEME.inkMuted} font={PSIONIC_FONTS.mono.regular} fontSize={11}>
                    {persona.defaultCadence}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          ))}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
