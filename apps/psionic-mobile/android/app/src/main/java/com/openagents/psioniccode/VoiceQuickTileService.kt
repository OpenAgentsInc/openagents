package com.openagents.psioniccode

import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Android Quick Settings Tile (`OpenAgentsInc/openagents#15075`) launching Pure-GPU Zeratul Mode
 * directly into hands-free on-device voice dictation (`psionic://voice?autostart=1`).
 */
class VoiceQuickTileService : TileService() {
    data class ParsedVoiceUri(
        val isVoice: Boolean,
        val autostart: Boolean,
        val callMode: Boolean
    )

    companion object {
        const val AUTOSTART_DEEP_LINK = "psionic://voice?autostart=1"

        fun isTileEnabled(context: Context): Boolean {
            val cn = ComponentName(context, VoiceQuickTileService::class.java)
            return context.packageManager.getComponentEnabledSetting(cn) ==
                PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        }

        fun setTileEnabled(context: Context, enabled: Boolean) {
            val cn = ComponentName(context, VoiceQuickTileService::class.java)
            context.packageManager.setComponentEnabledSetting(
                cn,
                if (enabled) PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                PackageManager.DONT_KILL_APP
            )
        }

        fun parseVoiceUri(raw: String?): ParsedVoiceUri {
            val trimmed = raw?.trim().orEmpty()
            if (trimmed.isEmpty()) return ParsedVoiceUri(false, false, false)
            val lower = trimmed.lowercase()
            val schemeEnd = lower.indexOf("://")
            if (schemeEnd <= 0) return ParsedVoiceUri(false, false, false)
            val scheme = lower.substring(0, schemeEnd)
            if (scheme != "psionic" && scheme != "psioniccode" && scheme != "openagents") {
                return ParsedVoiceUri(false, false, false)
            }
            val rest = lower.substring(schemeEnd + 3)
            val qIdx = rest.indexOf('?')
            val hostAndPath = (if (qIdx >= 0) rest.substring(0, qIdx) else rest).trimEnd('/')
            if (hostAndPath != "voice") {
                return ParsedVoiceUri(false, false, false)
            }
            val query = if (qIdx >= 0) rest.substring(qIdx + 1) else ""
            var autostart = false
            var callMode = false
            for (pair in query.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val k = if (eq >= 0) pair.substring(0, eq) else pair
                val v = if (eq >= 0) pair.substring(eq + 1) else ""
                if (k == "autostart" && (v == "1" || v == "true" || v == "yes")) {
                    autostart = true
                }
                if (k == "mode" && v == "call") {
                    callMode = true
                    autostart = true
                }
            }
            return ParsedVoiceUri(true, autostart, callMode)
        }
    }

    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            label = "Voice Prompt"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                subtitle = "Psionic Code"
            }
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        val launchIntent = Intent(Intent.ACTION_VIEW, Uri.parse(AUTOSTART_DEEP_LINK), this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pi = PendingIntent.getActivity(
                this,
                4407,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pi)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(launchIntent)
        }
    }
}
