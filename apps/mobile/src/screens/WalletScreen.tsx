import {
  ScrollView,
  ScrollViewContent,
  Text,
  useSafeAreaInsets,
  View,
} from "nitro-ui-renderer";
import { BackupSheet } from "../components/wallet/BackupSheet.tsx";
import { MoneyText } from "../components/wallet/MoneyText.tsx";
import { ReceiveSheet } from "../components/wallet/ReceiveSheet.tsx";
import { SendSheet } from "../components/wallet/SendSheet.tsx";
import { WalletActivityList } from "../components/wallet/WalletActivityList.tsx";
import { WalletBottomDock } from "../components/wallet/WalletBottomDock.tsx";
import { WalletSetupCard } from "../components/wallet/WalletSetupCard.tsx";
import { WalletTopBar } from "../components/wallet/WalletTopBar.tsx";
import { prepareSendPayment } from "../host/sparkWallet.ts";
import { useWalletController } from "../host/wallet/useWalletController.ts";
import { PSIONIC_FONTS } from "../ui/fonts.ts";
import { SCREEN_MARGIN, SPACING } from "../ui/spacing.ts";
import { THEME } from "../ui/theme.ts";

export interface WalletScreenProps {
  readonly onBack: () => void;
}

/**
 * Self-custodial Breez Spark Bitcoin Wallet aligned with `docs/DESIGN_GUIDE.md`:
 * - Clean `₿` + space-grouped balance (`₿ 0`, `₿ 25 000`) — zero "sats" text
 * - Floating bottom dock on Home: `[ ↑ Send ]  ( [QR] )  [ ↓ Receive ]`
 * - Focused single-job Receive, Send (borderless NumberPad + FeeReapproval), and Backup views
 */
export function WalletScreen(props: WalletScreenProps) {
  const safeArea = useSafeAreaInsets();
  const wallet = useWalletController(props.onBack);

  const headerTitle =
    wallet.view === "receive"
      ? "Receive"
      : wallet.view === "send"
        ? "Send"
        : wallet.view === "backup"
          ? "Backup"
          : "Wallet";

  return (
    <View layout={{ flexGrow: 1, position: "relative" }} style={{ background: THEME.bg }}>
      <WalletTopBar
        title={headerTitle}
        safeAreaTop={safeArea.top}
        showOverflowButton={wallet.connected && wallet.view === "home"}
        showMoreMenu={wallet.showMoreMenu}
        syncing={wallet.syncing}
        onBack={wallet.handleHeaderBack}
        onToggleMoreMenu={wallet.toggleMoreMenu}
        onSync={() => {
          wallet.closeMoreMenu();
          void wallet.handleSync();
        }}
        onOpenBackup={wallet.openBackup}
      />

      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent
          layout={{
            paddingHorizontal: SCREEN_MARGIN.sheet,
            paddingTop: SPACING.md,
            paddingBottom:
              wallet.connected && wallet.view === "home"
                ? Math.max(120, safeArea.bottom + 104)
                : Math.max(SPACING.xxl, safeArea.bottom + SPACING.lg),
            gap: SPACING.lg,
          }}
        >
          {wallet.errorMessage ? (
            <Text color={THEME.danger} font={PSIONIC_FONTS.sans.regular} fontSize={14} lineHeight={20}>
              {wallet.errorMessage}
            </Text>
          ) : null}

          {wallet.statusBanner ? (
            <Text color={THEME.ok} font={PSIONIC_FONTS.sans.regular} fontSize={14} lineHeight={20}>
              {wallet.statusBanner}
            </Text>
          ) : null}

          {wallet.view === "home" ? (
            <>
              <MoneyText
                sats={wallet.balanceSats}
                hideBalance={wallet.hideBalance}
                syncing={wallet.connecting && !wallet.connected}
                statusCaption={
                  wallet.connected
                    ? "Spark · Mainnet"
                    : wallet.connecting
                      ? "Connecting…"
                      : "Bitcoin · Spark"
                }
                onTogglePrivacy={wallet.toggleHideBalance}
              />
              <View layout={{ height: 1 }} style={{ background: THEME.separator }} />
            </>
          ) : null}

          <WalletSetupCard
            seedStatus={wallet.seedStatus}
            connected={wallet.connected}
            connecting={wallet.connecting}
            onRetryKeychain={wallet.handleRetryKeychain}
            onReconnect={() => void wallet.handleConnectExisting()}
            onCreateWallet={() => void wallet.handleCreateWallet()}
            onImportSeed={wallet.handleImportSeed}
          />

          {wallet.connected && wallet.view === "home" ? (
            <WalletActivityList payments={wallet.payments} hideBalance={wallet.hideBalance} />
          ) : null}

          {wallet.connected && wallet.view === "receive" ? (
            <ReceiveSheet
              sparkAddress={wallet.sparkAddress}
              btcAddress={wallet.btcAddress}
              copiedLabel={wallet.copiedLabel}
              generatingInvoice={wallet.generatingInvoice}
              generatedInvoice={wallet.generatedInvoice}
              onCopy={wallet.flashCopied}
              onCreateInvoice={(amt, note) => void wallet.handleCreateInvoice(amt, note)}
            />
          ) : null}

          {wallet.connected && wallet.view === "send" ? (
            <SendSheet
              balanceSats={wallet.balanceSats}
              initialDestination={wallet.scannedTarget.destination}
              initialAmountSats={wallet.scannedTarget.amountSats}
              onPrepare={prepareSendPayment}
              onSend={wallet.handleSend}
            />
          ) : null}

          {wallet.connected && wallet.view === "backup" ? (
            <BackupSheet
              revealedMnemonic={wallet.revealedMnemonic}
              sourceSlot={wallet.sourceSlot}
              slotCountChecked={wallet.seedStatus.slotCountChecked}
              copiedLabel={wallet.copiedLabel}
              onToggleReveal={wallet.handleToggleReveal}
              onHide={wallet.hideRevealedMnemonic}
              onCopy={wallet.flashCopied}
            />
          ) : null}
        </ScrollViewContent>
      </ScrollView>

      {wallet.connected && wallet.view === "home" ? (
        <WalletBottomDock
          safeAreaBottom={safeArea.bottom}
          onSend={wallet.openSend}
          onScan={() => void wallet.handleQuickScan()}
          onReceive={wallet.openReceive}
        />
      ) : null}
    </View>
  );
}
