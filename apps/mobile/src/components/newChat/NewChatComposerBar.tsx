import type { RefObject } from "react";
import { TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import {
  canSubmitNewChatDraft,
  resolveNewChatComposerPlaceholder,
  type NewChatRunMode,
} from "../../host/newChatModel.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface NewChatComposerBarProps {
  readonly inputRef: RefObject<TextInputRef | null>;
  readonly mode: NewChatRunMode;
  readonly draft: string;
  readonly submitting: boolean;
  readonly bottomInset: number;
  readonly onChangeDraft: (next: string) => void;
  readonly onSubmit: () => void;
}

export function NewChatComposerBar(props: NewChatComposerBarProps) {
  const canSubmit = canSubmitNewChatDraft(props.draft, props.submitting);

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
          placeholder={resolveNewChatComposerPlaceholder(props.mode)}
          defaultValue=""
          onTextChanged={(ev) => props.onChangeDraft(ev.text)}
          layout={{ flex: 1, height: 36 }}
        />
        <Pressable
          onPress={props.onSubmit}
          disabled={!canSubmit}
          accessibilityTitle="Send"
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
