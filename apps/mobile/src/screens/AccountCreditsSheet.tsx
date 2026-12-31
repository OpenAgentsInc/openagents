import {
  ScrollView,
  ScrollViewContent,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { AccountLoginView } from "../components/account/AccountLoginView.tsx";
import { AccountSheetHeader } from "../components/account/AccountSheetHeader.tsx";
import { SignedInAccountView } from "../components/account/SignedInAccountView.tsx";
import {
  getPlanTierMeta,
  OPENAGENTS_BILLING_URL,
  signOutCloudAccount,
  type CloudAccountSession,
} from "../host/cloudAccount.ts";
import { useAccountAuthController } from "../host/useAccountAuthController.ts";
import { openExternalUrl, triggerHaptic } from "../ui/haptics.ts";
import { THEME } from "../ui/theme.ts";

export interface AccountCreditsSheetProps {
  readonly account: CloudAccountSession | null;
  readonly refreshing?: boolean;
  readonly pairedHostName?: string | null;
  readonly onClose: () => void;
  readonly onRefreshAccount?: () => Promise<void> | void;
  readonly onToggleLocalOnlyMode: (localOnly: boolean) => void;
  readonly onSignOut: () => void;
  readonly onLoggedIn?: (session: CloudAccountSession) => void;
  readonly onLogIn?: () => void;
}

export function AccountCreditsSheet(props: AccountCreditsSheetProps) {
  const safeArea = useSafeAreaInsets();
  const account = props.account;
  const planMeta = account ? getPlanTierMeta(account.profile.planTier) : null;
  const auth = useAccountAuthController({ onLoggedIn: props.onLoggedIn });

  const handleOpenBilling = () => {
    triggerHaptic("light");
    openExternalUrl(OPENAGENTS_BILLING_URL);
  };

  const handleLogOut = () => {
    triggerHaptic("medium");
    signOutCloudAccount();
    props.onSignOut();
  };

  const handleToggleLocalOnly = (next: boolean) => {
    triggerHaptic("light");
    props.onToggleLocalOnlyMode(next);
  };

  return (
    <View layout={{ flexGrow: 1 }} style={{ background: THEME.bg }}>
      <AccountSheetHeader
        safeAreaTop={safeArea.top}
        showRefresh={Boolean(account && props.onRefreshAccount)}
        refreshing={props.refreshing}
        onClose={props.onClose}
        onRefresh={props.onRefreshAccount}
      />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: 16,
            paddingTop: 6,
            paddingBottom: Math.max(safeArea.bottom, 24) + 28,
            gap: 20,
          }}
        >
          {account && planMeta ? (
            <SignedInAccountView
              account={account}
              planMeta={planMeta}
              pairedHostName={props.pairedHostName}
              onOpenBilling={handleOpenBilling}
              onToggleLocalOnly={handleToggleLocalOnly}
              onLogOut={handleLogOut}
            />
          ) : (
            <AccountLoginView
              step={auth.step}
              email={auth.email}
              code={auth.code}
              authBusy={auth.authBusy}
              authError={auth.authError}
              deviceChallenge={auth.deviceChallenge}
              pairedHostName={props.pairedHostName}
              emailInputRef={auth.emailInputRef}
              codeInputRef={auth.codeInputRef}
              onChangeEmailText={auth.setEmail}
              onChangeCodeText={auth.setCode}
              onSendMagicCode={auth.handleSendMagicCode}
              onVerifyMagicCode={auth.handleVerifyMagicCode}
              onStartBrowserLogin={auth.handleStartBrowserLogin}
              onReopenDeviceBrowser={auth.handleReopenDeviceBrowser}
              onCancelDeviceChallenge={auth.handleCancelDeviceChallenge}
              onChangeEmailStep={auth.handleChangeEmail}
            />
          )}
        </ScrollViewContent>
      </ScrollView>
    </View>
  );
}
