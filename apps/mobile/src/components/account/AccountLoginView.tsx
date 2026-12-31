import type { MutableRefObject } from "react";
import { Text, TextInput, type TextInputRef, View } from "nitro-ui-renderer";
import type { AccountAuthStep } from "../../host/accountCreditsModel.ts";
import type { BrowserDeviceAuthChallenge } from "../../host/cloudAccount.ts";
import { Button } from "../../ui/Button.tsx";
import { PSIONIC_FONTS } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { RADIUS, SPACING } from "../../ui/spacing.ts";
import { THEME } from "../../ui/theme.ts";

export interface AccountLoginViewProps {
  readonly step: AccountAuthStep;
  readonly email: string;
  readonly code: string;
  readonly authBusy: boolean;
  readonly authError: string | null;
  readonly deviceChallenge: BrowserDeviceAuthChallenge | null;
  readonly pairedHostName?: string | null;
  readonly emailInputRef: MutableRefObject<TextInputRef | null>;
  readonly codeInputRef: MutableRefObject<TextInputRef | null>;
  readonly onChangeEmailText: (text: string) => void;
  readonly onChangeCodeText: (text: string) => void;
  readonly onSendMagicCode: () => Promise<void> | void;
  readonly onVerifyMagicCode: () => Promise<void> | void;
  readonly onStartBrowserLogin: () => Promise<void> | void;
  readonly onReopenDeviceBrowser: () => void;
  readonly onCancelDeviceChallenge: () => void;
  readonly onChangeEmailStep: () => void;
}

export function AccountLoginView(props: AccountLoginViewProps) {
  return (
    <View layout={{ paddingTop: SPACING.md, gap: SPACING.lg }}>
      <View layout={{ alignItems: "center", gap: SPACING.sm }}>
        <Icon name="sparkles" size={28} color={THEME.accent} />
        <Text color={THEME.inkPrimary} font={PSIONIC_FONTS.sans.bold} fontSize={22}>
          Log in to OpenAgents
        </Text>
        <Text
          color={THEME.inkSecondary}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={14}
          lineHeight={20}
          textAlign="center"
        >
          Unlock Cloud Agents, cross-device sync, and USD credits.
        </Text>
      </View>

      {props.authError ? (
        <Text
          color={THEME.danger}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          textAlign="center"
        >
          {props.authError}
        </Text>
      ) : null}

      {props.step === "device" && props.deviceChallenge ? (
        <View
          layout={{ padding: SPACING.md, gap: SPACING.md, borderWidth: 1 }}
          style={{
            background: THEME.surface1,
            borderColor: THEME.border,
            cornerRadius: RADIUS.container,
          }}
        >
          <Text
            color={THEME.inkSecondary}
            font={PSIONIC_FONTS.sans.regular}
            fontSize={14}
            textAlign="center"
          >
            Approve this device in your browser with code
          </Text>
          <Text
            color={THEME.accent}
            font={PSIONIC_FONTS.mono.bold}
            fontSize={24}
            textAlign="center"
          >
            {props.deviceChallenge.userCode}
          </Text>
          <Button
            label="Open browser again"
            variant="primary"
            size="md"
            fullWidth={true}
            onPress={props.onReopenDeviceBrowser}
          />
          <Pressable
            onPress={props.onCancelDeviceChallenge}
            layout={{ alignItems: "center", paddingVertical: SPACING.xs }}
          >
            <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
              Cancel
            </Text>
          </Pressable>
        </View>
      ) : props.step === "code" ? (
        <View layout={{ gap: SPACING.sm }}>
          <Text color={THEME.inkSecondary} font={PSIONIC_FONTS.sans.regular} fontSize={14}>
            {`Enter the 6-digit code sent to ${props.email.trim()}`}
          </Text>
          <TextInput
            ref={props.codeInputRef}
            placeholder="123456"
            verbatim={true}
            defaultValue={props.code}
            onTextChanged={(ev) => props.onChangeCodeText(ev.text)}
            layout={{ height: 48, paddingHorizontal: SPACING.sm, borderWidth: 1 }}
            style={{
              background: THEME.surface1,
              borderColor: THEME.border,
              cornerRadius: RADIUS.container,
            }}
          />
          <Button
            label={props.authBusy ? "Verifying…" : "Log in"}
            variant="primary"
            size="lg"
            fullWidth={true}
            disabled={props.authBusy}
            onPress={() => void props.onVerifyMagicCode()}
          />
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              paddingTop: SPACING.xxs,
            }}
          >
            <Pressable onPress={props.onChangeEmailStep}>
              <Text color={THEME.inkMuted} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
                Change email
              </Text>
            </Pressable>
            <Pressable onPress={() => void props.onSendMagicCode()}>
              <Text color={THEME.accent} font={PSIONIC_FONTS.sans.medium} fontSize={14}>
                Resend code
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View layout={{ gap: SPACING.sm }}>
          <TextInput
            ref={props.emailInputRef}
            placeholder="Email address"
            verbatim={true}
            defaultValue={props.email}
            onTextChanged={(ev) => props.onChangeEmailText(ev.text)}
            layout={{ height: 48, paddingHorizontal: SPACING.sm, borderWidth: 1 }}
            style={{
              background: THEME.surface1,
              borderColor: THEME.border,
              cornerRadius: RADIUS.container,
            }}
          />
          <Button
            label={props.authBusy ? "Sending code…" : "Continue with Email"}
            variant="primary"
            size="lg"
            fullWidth={true}
            disabled={props.authBusy}
            onPress={() => void props.onSendMagicCode()}
          />

          <View
            layout={{ height: 1, marginVertical: SPACING.xs }}
            style={{ background: THEME.separator }}
          />

          <Button
            label="Log in with Google or GitHub"
            variant="secondary"
            size="lg"
            fullWidth={true}
            disabled={props.authBusy}
            onPress={() => void props.onStartBrowserLogin()}
          />
        </View>
      )}

      {props.pairedHostName ? (
        <Text
          color={THEME.inkMuted}
          font={PSIONIC_FONTS.sans.regular}
          fontSize={13}
          textAlign="center"
        >
          {`Local mode active on ${props.pairedHostName}`}
        </Text>
      ) : null}
    </View>
  );
}
