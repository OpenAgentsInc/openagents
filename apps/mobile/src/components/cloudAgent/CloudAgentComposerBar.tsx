import type { RefObject } from "react";
import { TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import { canSubmitCloudAgentDraft } from "../../host/cloudAgentThreadModel.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface CloudAgentComposerBarProps {
  readonly inputRef: RefObject<TextInputRef | null>;
  readonly draft: string;
  readonly sending: boolean;
  readonly isRunning: boolean;
  readonly bottomInset: number;
  readonly onChangeDraft: (text: string) => void;
  readonly onSubmit: () => void;
}

export function CloudAgentComposerBar(props: CloudAgentComposerBarProps) {
  const canSubmit = canSubmitCloudAgentDraft(props.draft, props.sending);

  return (
    <View
      layout={{
        paddingHorizontal: SPACING.md,
        paddingTop: SPACING.xs,
        paddingBottom: Math.max(SPACING.md, props.bottomInset + SPACING.xs),
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: SPACING.xs,
          paddingHorizontal: SPACING.sm,
          paddingVertical: SPACING.xs,
        }}
        style={{ background: THEME.surface1, cornerRadius: RADIUS.pill }}
      >
        <TextInput
          ref={props.inputRef}
          verbatim={true}
          placeholder={props.isRunning ? "Steer agent…" : "Message cloud agent…"}
          defaultValue=""
          onTextChanged={(ev) => props.onChangeDraft(ev.text)}
          layout={{ flex: 1, height: 36 }}
        />
        <Pressable
          onPress={props.onSubmit}
          accessibilityTitle={props.isRunning ? "Steer" : "Send"}
          layout={{
            width: 36,
            height: 36,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{
            background: canSubmit ? THEME.inkPrimary : THEME.surface2,
            cornerRadius: RADIUS.pill,
          }}
        >
          <Icon
            name="arrow.up"
            size={16}
            color={canSubmit ? THEME.bg : THEME.inkMuted}
          />
        </Pressable>
      </View>
    </View>
  );
}
