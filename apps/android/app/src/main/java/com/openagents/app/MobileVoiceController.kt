package com.openagents.app

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONObject
import java.util.Locale
import java.util.UUID

/**
 * Native Android voice dictation (`SpeechRecognizer`) + TTS (`TextToSpeech`)
 * matching the `voice.*` MobileBridge contract from iOS (`MobileBridgeHost.swift`).
 */
class MobileVoiceController(context: Context) {
    private val appContext = context.applicationContext
    private val mainHandler = Handler(Looper.getMainLooper())

    private var speechRecognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false

    @Volatile var isListening = false
        private set
    @Volatile var isSpeaking = false
        private set
    @Volatile var isDuplexActive = false
        private set
    @Volatile var autoSpeakEnabled = false
    @Volatile var speechRateMultiplier = 1.0
    @Volatile var vadSilenceCommitMs = 1200L
    /// Enforces offline/on-device speech recognition in Local track (#14460 Wave T2).
    @Volatile var preferOfflineRecognition = true
    @Volatile var errorMessage: String? = null
        private set

    private var lastStreamItemId = ""
    private var spokenOffset = 0

    var onStateChanged: (() -> Unit)? = null
    var onAudioLevel: ((Double) -> Unit)? = null
    var onPartialTranscript: ((String) -> Unit)? = null
    var onFinalTranscript: ((String) -> Unit)? = null
    var onAutoSubmit: ((String) -> Unit)? = null

    init {
        mainHandler.post {
            try {
                tts = TextToSpeech(appContext) { status ->
                    if (status == TextToSpeech.SUCCESS) {
                        tts?.language = Locale.getDefault()
                        ttsReady = true
                        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {
                                isSpeaking = true
                                onStateChanged?.invoke()
                            }

                            override fun onDone(utteranceId: String?) {
                                isSpeaking = false
                                onStateChanged?.invoke()
                            }

                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                isSpeaking = false
                                onStateChanged?.invoke()
                            }
                        })
                    }
                }
            } catch (_: Exception) {
                ttsReady = false
            }
        }
    }

    fun buildStatePayload(): JSONObject {
        val state = when {
            !errorMessage.isNullOrEmpty() -> "error"
            isDuplexActive && isListening -> "listening"
            isDuplexActive && isSpeaking -> "speaking"
            isDuplexActive -> "thinking"
            isListening -> "dictating"
            isSpeaking -> "speaking"
            else -> "off"
        }
        val settings = JSONObject()
            .put("autoSpeak", autoSpeakEnabled)
            .put("speechRate", speechRateMultiplier)
            .put("vadSilenceCommitMs", vadSilenceCommitMs)
            .put("bargeInSensitivity", "normal")
        return JSONObject()
            .put("state", state)
            .put("duplexActive", isDuplexActive)
            .put("supported", SpeechRecognizer.isRecognitionAvailable(appContext))
            .put("settings", settings)
            .apply {
                errorMessage?.takeIf { it.isNotEmpty() }?.let { put("error", it) }
            }
    }

    fun startDictation() {
        mainHandler.post {
            errorMessage = null
            if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
                errorMessage = "Speech recognition is not available on this device."
                onStateChanged?.invoke()
                return@post
            }
            stopSpeakingImmediate()
            startRecognizer(duplex = false)
        }
    }

    /** The person refused the microphone, so no recognizer starts. */
    fun reportMicrophoneDenied() {
        mainHandler.post {
            isListening = false
            isDuplexActive = false
            errorMessage = "Allow the microphone in Settings to dictate."
            onStateChanged?.invoke()
        }
    }

    fun stopDictation() {
        mainHandler.post {
            isListening = false
            try {
                speechRecognizer?.stopListening()
                speechRecognizer?.cancel()
            } catch (_: Exception) {
                // noop
            }
            onStateChanged?.invoke()
        }
    }

    fun startDuplex(rate: Double?, vadMs: Long?) {
        if (rate != null) speechRateMultiplier = rate.coerceIn(0.65, 1.8)
        if (vadMs != null) vadSilenceCommitMs = vadMs.coerceIn(400L, 3500L)
        mainHandler.post {
            errorMessage = null
            isDuplexActive = true
            startRecognizer(duplex = true)
            onStateChanged?.invoke()
        }
    }

    fun stopDuplex() {
        mainHandler.post {
            isDuplexActive = false
            isListening = false
            try {
                speechRecognizer?.cancel()
            } catch (_: Exception) {
                // noop
            }
            stopSpeakingImmediate()
            onStateChanged?.invoke()
        }
    }

    fun speakText(text: String, rateMultiplier: Double = speechRateMultiplier) {
        val clean = text.trim()
        if (clean.isEmpty() || !ttsReady) return
        mainHandler.post {
            tts?.setSpeechRate(rateMultiplier.coerceIn(0.5, 2.0).toFloat())
            tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, UUID.randomUUID().toString())
        }
    }

    fun feedAssistantStream(itemId: String, fullText: String, complete: Boolean) {
        if (!autoSpeakEnabled && !isDuplexActive) return
        if (itemId != lastStreamItemId) {
            lastStreamItemId = itemId
            spokenOffset = 0
        }
        if (fullText.length <= spokenOffset) return
        val pending = fullText.substring(spokenOffset)
        val boundary = if (complete) {
            pending.length
        } else {
            val lastPunct = maxOf(pending.lastIndexOf(". "), pending.lastIndexOf("? "), pending.lastIndexOf("! "), pending.lastIndexOf('\n'))
            if (lastPunct >= 12) lastPunct + 1 else -1
        }
        if (boundary > 0) {
            val chunk = pending.substring(0, boundary).trim()
            spokenOffset += boundary
            if (chunk.isNotEmpty() && ttsReady) {
                mainHandler.post {
                    tts?.setSpeechRate(speechRateMultiplier.coerceIn(0.5, 2.0).toFloat())
                    tts?.speak(chunk, TextToSpeech.QUEUE_ADD, null, UUID.randomUUID().toString())
                }
            }
        }
    }

    fun stopSpeakingImmediate() {
        isSpeaking = false
        mainHandler.post {
            try {
                tts?.stop()
            } catch (_: Exception) {
                // noop
            }
        }
    }

    fun teardown() {
        mainHandler.post {
            isDuplexActive = false
            isListening = false
            isSpeaking = false
            runCatching { speechRecognizer?.destroy() }
            speechRecognizer = null
            runCatching { tts?.stop(); tts?.shutdown() }
            tts = null
            ttsReady = false
        }
    }

    private fun startRecognizer(duplex: Boolean) {
        if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
            isDuplexActive = false
            isListening = false
            errorMessage = "Speech recognition is not available on this device."
            onStateChanged?.invoke()
            return
        }
        if (speechRecognizer == null) {
            speechRecognizer = SpeechRecognizer.createSpeechRecognizer(appContext)
        }
        speechRecognizer?.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                isListening = true
                errorMessage = null
                onStateChanged?.invoke()
            }

            override fun onBeginningOfSpeech() = Unit

            override fun onRmsChanged(rmsdB: Float) {
                val norm = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f).toDouble()
                onAudioLevel?.invoke(norm)
            }

            override fun onBufferReceived(buffer: ByteArray?) = Unit

            override fun onEndOfSpeech() {
                isListening = false
                onStateChanged?.invoke()
            }

            override fun onError(error: Int) {
                isListening = false
                if (error != SpeechRecognizer.ERROR_NO_MATCH && error != SpeechRecognizer.ERROR_CLIENT) {
                    errorMessage = "Voice recognition error ($error)"
                }
                onStateChanged?.invoke()
            }

            override fun onResults(results: Bundle?) {
                isListening = false
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                if (text.isNotEmpty()) {
                    if (duplex || isDuplexActive) {
                        onAutoSubmit?.invoke(text)
                    } else {
                        onFinalTranscript?.invoke(text)
                    }
                }
                onStateChanged?.invoke()
            }

            override fun onPartialResults(partialResults: Bundle?) {
                val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                if (text.isNotEmpty()) onPartialTranscript?.invoke(text)
            }

            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, preferOfflineRecognition)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, vadSilenceCommitMs)
        }
        try {
            speechRecognizer?.startListening(intent)
        } catch (e: Exception) {
            isListening = false
            isDuplexActive = false
            errorMessage = e.message ?: "Could not start microphone."
            onStateChanged?.invoke()
        }
    }
}
