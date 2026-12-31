import { useEffect, useRef, useState } from "react";
import { Keyboard, type TextInputRef } from "nitro-ui-renderer";
import {
  pollBrowserDeviceAuth,
  startBrowserDeviceAuth,
  startMagicEmailAuth,
  verifyMagicEmailAuth,
  type BrowserDeviceAuthChallenge,
  type CloudAccountSession,
} from "./cloudAccount.ts";
import { computeDevicePollSchedule, resolveAuthStep } from "./accountCreditsModel.ts";
import { openInAppBrowser, triggerHaptic } from "../ui/haptics.ts";

export interface UseAccountAuthControllerParams {
  readonly onLoggedIn?: (session: CloudAccountSession) => void;
}

export function useAccountAuthController(params: UseAccountAuthControllerParams) {
  const [email, setEmail] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [deviceChallenge, setDeviceChallenge] = useState<BrowserDeviceAuthChallenge | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const emailInputRef = useRef<TextInputRef | null>(null);
  const codeInputRef = useRef<TextInputRef | null>(null);

  const stopDevicePoll = () => {
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopDevicePoll();
  }, []);

  const handleSendMagicCode = async () => {
    if (authBusy) return;
    void Keyboard.dismiss({ animated: true });
    setAuthError(null);
    setAuthBusy(true);
    triggerHaptic("light");
    const res = await startMagicEmailAuth(email);
    setAuthBusy(false);
    if (!res.ok) {
      triggerHaptic("error");
      setAuthError(res.error);
      return;
    }
    triggerHaptic("success");
    setCodeSent(true);
    setCode("");
    try {
      codeInputRef.current?.setText("");
    } catch {
      // ignore
    }
  };

  const handleVerifyMagicCode = async () => {
    if (authBusy) return;
    void Keyboard.dismiss({ animated: true });
    setAuthError(null);
    setAuthBusy(true);
    triggerHaptic("light");
    const res = await verifyMagicEmailAuth(email, code);
    setAuthBusy(false);
    if (!res.ok) {
      triggerHaptic("error");
      setAuthError(res.error);
      return;
    }
    triggerHaptic("success");
    setCodeSent(false);
    setCode("");
    params.onLoggedIn?.(res.session);
  };

  const handleStartBrowserLogin = async () => {
    if (authBusy) return;
    void Keyboard.dismiss({ animated: true });
    stopDevicePoll();
    setAuthError(null);
    setAuthBusy(true);
    triggerHaptic("light");
    const res = await startBrowserDeviceAuth();
    setAuthBusy(false);
    if (!res.ok) {
      triggerHaptic("error");
      setAuthError(res.error);
      return;
    }
    const ch = res.challenge;
    setDeviceChallenge(ch);
    openInAppBrowser(ch.verificationUriComplete);

    const startedAt = Date.now();
    const { intervalMs, maxDurationMs } = computeDevicePollSchedule(ch);
    pollTimerRef.current = setInterval(() => {
      if (Date.now() - startedAt > maxDurationMs) {
        stopDevicePoll();
        setDeviceChallenge(null);
        setAuthError("Browser login expired. Try again.");
        return;
      }
      void pollBrowserDeviceAuth(ch.deviceCode).then((pollRes) => {
        if (pollRes.status === "approved") {
          stopDevicePoll();
          setDeviceChallenge(null);
          triggerHaptic("success");
          params.onLoggedIn?.(pollRes.session);
        } else if (pollRes.status === "error") {
          stopDevicePoll();
          setDeviceChallenge(null);
          triggerHaptic("error");
          setAuthError(pollRes.error);
        }
      });
    }, intervalMs);
  };

  const handleCancelDeviceChallenge = () => {
    stopDevicePoll();
    setDeviceChallenge(null);
  };

  const handleReopenDeviceBrowser = () => {
    if (!deviceChallenge) return;
    openInAppBrowser(deviceChallenge.verificationUriComplete);
  };

  const handleChangeEmail = () => {
    setCodeSent(false);
    setCode("");
    setAuthError(null);
  };

  return {
    step: resolveAuthStep({ deviceChallenge, codeSent }),
    email,
    setEmail,
    code,
    setCode,
    authBusy,
    authError,
    deviceChallenge,
    emailInputRef,
    codeInputRef,
    handleSendMagicCode,
    handleVerifyMagicCode,
    handleStartBrowserLogin,
    handleCancelDeviceChallenge,
    handleReopenDeviceBrowser,
    handleChangeEmail,
  };
}
