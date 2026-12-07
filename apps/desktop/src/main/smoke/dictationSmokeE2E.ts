// Firm reason: 6 (Real Electron main + renderer live E2E verification runner for Psionic Cohere Transcribe 2 local dictation #14454 #14455)
import type { BrowserWindow } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { DesktopRuntime } from "../desktopRuntime.ts"

export interface DictationPackagedLiveE2EResult {
  readonly ok: boolean
  readonly binaryReady: boolean
  readonly binaryPath: string | null
  readonly nanoInstalled: boolean
  readonly configRoundTripOk: boolean
  readonly wavPath: string
  readonly transcribedText: string | null
  readonly transcriptMatched: boolean
  readonly durationSec: number | null
  readonly totalMs: number | null
  readonly composerButtonFound: boolean
  readonly composerInsertedText: string | null
  readonly composerInsertionMatched: boolean
  readonly error: string | null
}

const EXPECTED_PHRASE = "Congress began funding the Obscenity Initiative in fiscal 2005"

export async function runDictationPackagedLiveE2E(
  win: BrowserWindow,
  rt: DesktopRuntime
): Promise<DictationPackagedLiveE2EResult> {
  const wavPath = path.join(
    os.homedir(),
    ".openagents",
    "models",
    "cohere-transcribe-2",
    "nano",
    "tests",
    "audio",
    "en_us-1671__row_000110.wav"
  )
  if (!fs.existsSync(wavPath)) {
    return {
      ok: false,
      binaryReady: false,
      binaryPath: null,
      nanoInstalled: false,
      configRoundTripOk: false,
      wavPath,
      transcribedText: null,
      transcriptMatched: false,
      durationSec: null,
      totalMs: null,
      composerButtonFound: false,
      composerInsertedText: null,
      composerInsertionMatched: false,
      error: `Test WAV not found at ${wavPath}`
    }
  }

  const wavBase64 = fs.readFileSync(wavPath).toString("base64")
  const binaryPathResolved = rt.transcribeLocal?.resolvePaths().binaryPath ?? null

  try {
    const res = (await win.webContents.executeJavaScript(
      `(async () => {
        const invoke =
          window.OpenAgentsDesktop?.ide?.invoke ??
          window.__oaIdeBridge?.invokeIde ??
          window.electron?.invokeIde;
        if (typeof invoke !== "function") {
          return { ok: false, error: "Desktop IDE bridge unavailable" };
        }
        const statusResp = await invoke("dictationGetStatus", {});
        const status = statusResp?.status ?? statusResp;
        const binaryReady = Boolean(status && status.binaryReady === true);
        const binaryPath = ${JSON.stringify(binaryPathResolved)};
        const models = Array.isArray(status?.models) ? status.models : [];
        const nano = models.find((m) => m && m.id === "cohere-transcribe-2-nano");
        const nanoInstalled = Boolean(nano && nano.installed === true);

        const cfgSet = await invoke("dictationSetConfig", { mode: "verbatim", language: "en" });
        const cfgRestored = await invoke("dictationSetConfig", { mode: "clean", language: "auto" });
        const configRoundTripOk = Boolean(
          cfgSet?.ok === true &&
          cfgSet?.status?.config?.mode === "verbatim" &&
          cfgSet?.status?.config?.language === "en" &&
          cfgRestored?.ok === true &&
          cfgRestored?.status?.config?.mode === "clean" &&
          cfgRestored?.status?.config?.language === "auto"
        );

        const tr = await invoke("dictationTranscribeWav", {
          wavBase64: ${JSON.stringify(wavBase64)},
          mode: "clean",
          language: "auto",
          timestamps: true
        });
        const trRes = tr?.result ?? tr;
        const transcribedText = typeof trRes?.text === "string" ? trRes.text : null;
        const durationSec = typeof trRes?.duration === "number" ? trRes.duration : null;
        const totalMs = typeof trRes?.timing?.total_ms === "number" ? trRes.timing.total_ms : null;

        const composerButton = document.querySelector(
          'button[aria-label*="Dictate" i], button[aria-label*="Voice" i], [data-testid*="dictat" i]'
        );
        const composerButtonFound = Boolean(composerButton);

        return {
          ok: true,
          binaryReady,
          binaryPath,
          nanoInstalled,
          configRoundTripOk,
          transcribedText,
          durationSec,
          totalMs,
          composerButtonFound,
          error: tr?.ok === false ? (tr?.error || "transcription failed") : null
        };
      })()`,
      true
    )) as {
      ok: boolean
      binaryReady?: boolean
      binaryPath?: string | null
      nanoInstalled?: boolean
      configRoundTripOk?: boolean
      transcribedText?: string | null
      durationSec?: number | null
      totalMs?: number | null
      composerButtonFound?: boolean
      error?: string | null
    }

    const transcribedText = res.transcribedText ?? null
    const transcriptMatched = Boolean(transcribedText && transcribedText.includes(EXPECTED_PHRASE))

    let composerInsertedText: string | null = null
    if (transcribedText) {
      rt.windowBus.pushIdeEventToWeb({
        kind: "dictation_event",
        event: { kind: "final", text: transcribedText }
      })
      composerInsertedText = (await win.webContents.executeJavaScript(
        `(async () => {
          for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 50));
            const ed = document.querySelector('.ProseMirror, [data-testid="composer-input"], [contenteditable="true"], textarea');
            const val = ed ? (ed.value !== undefined ? String(ed.value) : String(ed.textContent || "")) : "";
            if (val.includes(${JSON.stringify(EXPECTED_PHRASE)})) return val;
          }
          const ed = document.querySelector('.ProseMirror, [data-testid="composer-input"], [contenteditable="true"], textarea');
          return ed ? (ed.value !== undefined ? String(ed.value) : String(ed.textContent || "")) : null;
        })()`,
        true
      )) as string | null
    }

    const composerInsertionMatched = Boolean(
      composerInsertedText && composerInsertedText.includes(EXPECTED_PHRASE)
    )
    const ok = Boolean(
      res.ok &&
        res.binaryReady &&
        res.nanoInstalled &&
        res.configRoundTripOk &&
        transcriptMatched &&
        composerInsertionMatched &&
        !res.error
    )
    await rt.dictation?.dispose().catch(() => undefined)
    return {
      ok,
      binaryReady: Boolean(res.binaryReady),
      binaryPath: res.binaryPath ?? null,
      nanoInstalled: Boolean(res.nanoInstalled),
      configRoundTripOk: Boolean(res.configRoundTripOk),
      wavPath,
      transcribedText,
      transcriptMatched,
      durationSec: res.durationSec ?? null,
      totalMs: res.totalMs ?? null,
      composerButtonFound: Boolean(res.composerButtonFound),
      composerInsertedText,
      composerInsertionMatched,
      error: res.error ?? null
    }
  } catch (err) {
    await rt.dictation?.dispose().catch(() => undefined)
    return {
      ok: false,
      binaryReady: false,
      binaryPath: null,
      nanoInstalled: false,
      configRoundTripOk: false,
      wavPath,
      transcribedText: null,
      transcriptMatched: false,
      durationSec: null,
      totalMs: null,
      composerButtonFound: false,
      composerInsertedText: null,
      composerInsertionMatched: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
