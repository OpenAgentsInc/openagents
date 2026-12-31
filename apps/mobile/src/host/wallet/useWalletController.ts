import { useCallback, useEffect, useState } from "react";
import { OABridge } from "app-oabridge";
import {
  connectWallet,
  createLightningInvoice,
  createNewWallet,
  importMnemonicAndConnect,
  listPayments,
  probeSeedStatus,
  revealMnemonicForBackup,
  sendPayment,
  syncAndGetBalance,
  validateMnemonicFormat,
  type SparkPaymentItem,
  type SparkSeedStatus,
} from "../sparkWallet.ts";
import { formatBitcoinSats } from "@openagentsinc/wallet/moneyFormat";
import { parseScannedPaymentInput } from "@openagentsinc/wallet/scannerParse";
import { copyTextWithHaptic, triggerHaptic } from "../../ui/haptics.ts";

export type WalletView = "home" | "receive" | "send" | "backup";

export interface ScannedWalletTarget {
  readonly destination?: string;
  readonly amountSats?: number;
}

export function useWalletController(onBack: () => void) {
  const [seedStatus, setSeedStatus] = useState<SparkSeedStatus>(() => probeSeedStatus());
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [hideBalance, setHideBalance] = useState(false);
  const [view, setView] = useState<WalletView>("home");
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  const [balanceSats, setBalanceSats] = useState(0);
  const [sparkAddress, setSparkAddress] = useState("");
  const [btcAddress, setBtcAddress] = useState("");
  const [sourceSlot, setSourceSlot] = useState("");
  const [payments, setPayments] = useState<ReadonlyArray<SparkPaymentItem>>([]);
  const [scannedTarget, setScannedTarget] = useState<ScannedWalletTarget>({});

  const [generatedInvoice, setGeneratedInvoice] = useState("");
  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const [revealedMnemonic, setRevealedMnemonic] = useState<string | null>(null);

  const flashCopied = useCallback((label: string, text: string) => {
    if (!text) return;
    copyTextWithHaptic(text);
    setCopiedLabel(label);
    setTimeout(() => {
      setCopiedLabel((prev) => (prev === label ? null : prev));
    }, 1800);
  }, []);

  const refreshPayments = useCallback(async () => {
    setPayments(await listPayments(30));
  }, []);

  const handleConnectExisting = useCallback(async () => {
    setConnecting(true);
    setErrorMessage(null);
    try {
      const res = await connectWallet({ network: "mainnet" });
      if (!res.ok) {
        setConnected(false);
        setErrorMessage(res.error ?? "Unable to connect Spark wallet.");
        return;
      }
      setConnected(true);
      setBalanceSats(res.balanceSats);
      setSparkAddress(res.sparkAddress);
      setBtcAddress(res.btcAddress);
      setSourceSlot(res.sourceSlot);
      await refreshPayments();
    } catch (err) {
      setConnected(false);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setConnecting(false);
    }
  }, [refreshPayments]);

  useEffect(() => {
    const status = probeSeedStatus();
    setSeedStatus(status);
    if (status.hasSeed) {
      if (status.sourceSlot) setSourceSlot(status.sourceSlot);
      void handleConnectExisting();
    }
  }, [handleConnectExisting]);

  const handleRetryKeychain = useCallback(() => {
    const next = probeSeedStatus();
    setSeedStatus(next);
    if (next.hasSeed) void handleConnectExisting();
  }, [handleConnectExisting]);

  const handleSync = useCallback(async () => {
    if (!connected || syncing) return;
    triggerHaptic("light");
    setSyncing(true);
    setErrorMessage(null);
    try {
      const snap = await syncAndGetBalance();
      if (!snap.ok) {
        setErrorMessage(snap.error ?? "Failed to sync Spark wallet.");
        return;
      }
      setBalanceSats(snap.balanceSats);
      if (snap.sparkAddress) setSparkAddress(snap.sparkAddress);
      if (snap.btcAddress) setBtcAddress(snap.btcAddress);
      await refreshPayments();
    } finally {
      setSyncing(false);
    }
  }, [connected, refreshPayments, syncing]);

  const handleQuickScan = useCallback(async () => {
    triggerHaptic("light");
    try {
      const scanned = await OABridge.scanQrCode();
      if (!scanned) return;
      const parsed = parseScannedPaymentInput(scanned);
      if (parsed.kind === "unsupported") {
        setErrorMessage(parsed.error ?? "Unsupported QR code.");
        return;
      }
      setScannedTarget({
        destination: parsed.destination,
        amountSats: parsed.amountSats,
      });
      setView("send");
    } catch {
      // Ignore camera cancellation.
    }
  }, []);

  const handleCreateWallet = useCallback(async () => {
    if (connecting) return;
    triggerHaptic("medium");
    setConnecting(true);
    setErrorMessage(null);
    try {
      const res = await createNewWallet({ network: "mainnet" });
      if (!res.ok) {
        setErrorMessage(res.error ?? "Could not create wallet.");
        return;
      }
      setSeedStatus(probeSeedStatus());
      setConnected(true);
      setBalanceSats(res.balanceSats);
      setSparkAddress(res.sparkAddress);
      setBtcAddress(res.btcAddress);
      setSourceSlot(res.sourceSlot);
      setStatusBanner("Wallet created. Back up your recovery phrase from the menu.");
      await refreshPayments();
    } finally {
      setConnecting(false);
    }
  }, [connecting, refreshPayments]);

  const handleImportSeed = useCallback(
    async (phrase: string): Promise<boolean> => {
      if (connecting) return false;
      const check = validateMnemonicFormat(phrase);
      if (!check.valid) {
        setErrorMessage(check.error ?? "Invalid BIP-39 recovery phrase.");
        return false;
      }
      triggerHaptic("medium");
      setConnecting(true);
      setErrorMessage(null);
      try {
        const res = await importMnemonicAndConnect(check.normalized, { network: "mainnet" });
        if (!res.ok) {
          setErrorMessage(res.error ?? "Could not import seed.");
          return false;
        }
        setSeedStatus(probeSeedStatus());
        setConnected(true);
        setBalanceSats(res.balanceSats);
        setSparkAddress(res.sparkAddress);
        setBtcAddress(res.btcAddress);
        setSourceSlot(res.sourceSlot);
        setStatusBanner("Wallet restored and synced.");
        await refreshPayments();
        return true;
      } finally {
        setConnecting(false);
      }
    },
    [connecting, refreshPayments],
  );

  const handleCreateInvoice = useCallback(
    async (amountSats: number, note: string) => {
      if (!connected || generatingInvoice) return;
      triggerHaptic("light");
      setGeneratingInvoice(true);
      setErrorMessage(null);
      try {
        const res = await createLightningInvoice(amountSats, note || "OpenAgents");
        if (!res.ok) {
          setErrorMessage(res.error ?? "Could not create Lightning invoice.");
          return;
        }
        setGeneratedInvoice(res.invoice);
        triggerHaptic("success");
      } finally {
        setGeneratingInvoice(false);
      }
    },
    [connected, generatingInvoice],
  );

  const handleSend = useCallback(
    async (destination: string, amountSats: number): Promise<boolean> => {
      setErrorMessage(null);
      setStatusBanner(null);
      const res = await sendPayment(destination, amountSats);
      if (!res.ok) {
        triggerHaptic("error");
        setErrorMessage(res.error ?? "Payment failed.");
        return false;
      }
      triggerHaptic("success");
      setStatusBanner(
        res.status === "completed"
          ? `Sent ${formatBitcoinSats(res.amountSats)} (fee ${formatBitcoinSats(res.feeSats)}).`
          : `Payment pending (${formatBitcoinSats(res.amountSats)}).`,
      );
      const snap = await syncAndGetBalance();
      if (snap.ok) setBalanceSats(snap.balanceSats);
      await refreshPayments();
      setScannedTarget({});
      setView("home");
      return true;
    },
    [refreshPayments],
  );

  const handleToggleReveal = useCallback(() => {
    triggerHaptic("medium");
    if (revealedMnemonic !== null) {
      setRevealedMnemonic(null);
      return;
    }
    const phrase = revealMnemonicForBackup();
    if (!phrase) {
      setErrorMessage("No recovery phrase is available to reveal.");
      return;
    }
    setRevealedMnemonic(phrase);
  }, [revealedMnemonic]);

  const handleHeaderBack = useCallback(() => {
    setShowMoreMenu(false);
    if (view !== "home") {
      setRevealedMnemonic(null);
      setView("home");
      return;
    }
    onBack();
  }, [onBack, view]);

  const openSend = useCallback(() => {
    triggerHaptic("light");
    setShowMoreMenu(false);
    setScannedTarget({});
    setView("send");
  }, []);

  const openReceive = useCallback(() => {
    triggerHaptic("light");
    setShowMoreMenu(false);
    setView("receive");
  }, []);

  const openBackup = useCallback(() => {
    setShowMoreMenu(false);
    setView("backup");
  }, []);

  return {
    seedStatus,
    connected,
    connecting,
    syncing,
    hideBalance,
    view,
    showMoreMenu,
    errorMessage,
    statusBanner,
    copiedLabel,
    balanceSats,
    sparkAddress,
    btcAddress,
    sourceSlot,
    payments,
    scannedTarget,
    generatedInvoice,
    generatingInvoice,
    revealedMnemonic,
    toggleHideBalance: () => setHideBalance((v) => !v),
    toggleMoreMenu: () => {
      triggerHaptic("light");
      setShowMoreMenu((v) => !v);
    },
    closeMoreMenu: () => setShowMoreMenu(false),
    hideRevealedMnemonic: () => setRevealedMnemonic(null),
    flashCopied,
    handleConnectExisting,
    handleRetryKeychain,
    handleSync,
    handleQuickScan,
    handleCreateWallet,
    handleImportSeed,
    handleCreateInvoice,
    handleSend,
    handleToggleReveal,
    handleHeaderBack,
    openSend,
    openReceive,
    openBackup,
  };
}
