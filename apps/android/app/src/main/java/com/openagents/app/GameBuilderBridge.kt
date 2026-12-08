package com.openagents.app

import android.content.Context
import android.content.Intent
import android.util.Base64
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets

/**
 * Persistent file-backed world snapshot storage under `filesDir/worlds/` for OpenAgents GameBuilder.
 */
class GameBuilderWorldsStore(val worldsDir: File) {
    private val metaFile = File(worldsDir, "_meta.json")

    private fun ensureDir() {
        if (!worldsDir.exists()) {
            worldsDir.mkdirs()
        }
    }

    private fun resolveWorldFile(worldId: String): File? {
        val safe = sanitizeWorldId(worldId) ?: return null
        val rootCanonical = worldsDir.canonicalFile
        val target = File(rootCanonical, "$safe.json").canonicalFile
        if (target.parentFile != rootCanonical) return null
        return target
    }

    fun readWorld(worldId: String): String? {
        val file = resolveWorldFile(worldId) ?: return null
        if (!file.isFile) return null
        return file.readText(StandardCharsets.UTF_8)
    }

    fun writeWorld(worldId: String, json: String) {
        val file = resolveWorldFile(worldId) ?: throw IllegalArgumentException("Invalid worldId")
        val bytes = json.toByteArray(StandardCharsets.UTF_8)
        if (bytes.size > MAX_WORLD_JSON_BYTES) {
            throw IllegalArgumentException("World snapshot exceeds size limit")
        }
        // Validate well-formed JSON before persisting.
        JSONObject(json)
        ensureDir()
        val tmp = File(worldsDir, "${file.name}.tmp")
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(file)) {
            file.writeBytes(bytes)
            tmp.delete()
        }
    }

    fun listWorldIds(): List<String> {
        if (!worldsDir.isDirectory) return emptyList()
        val files = worldsDir.listFiles() ?: return emptyList()
        return files
            .filter { it.isFile && it.name.endsWith(".json") && it.name != "_meta.json" }
            .sortedByDescending { it.lastModified() }
            .mapNotNull { sanitizeWorldId(it.name.removeSuffix(".json")) }
    }

    fun deleteWorld(worldId: String): Boolean {
        val file = resolveWorldFile(worldId) ?: return false
        return file.isFile && file.delete()
    }

    private fun readMetaObject(): JSONObject {
        if (!metaFile.isFile) return JSONObject()
        return runCatching { JSONObject(metaFile.readText(StandardCharsets.UTF_8)) }
            .getOrElse { JSONObject() }
    }

    fun readMeta(key: String): String? {
        val safe = sanitizeMetaKey(key) ?: return null
        val obj = readMetaObject()
        return if (obj.has(safe) && !obj.isNull(safe)) obj.optString(safe) else null
    }

    fun writeMeta(key: String, value: String) {
        val safe = sanitizeMetaKey(key) ?: throw IllegalArgumentException("Invalid meta key")
        ensureDir()
        val obj = readMetaObject()
        obj.put(safe, value)
        val tmp = File(worldsDir, "_meta.json.tmp")
        tmp.writeText(obj.toString(), StandardCharsets.UTF_8)
        if (!tmp.renameTo(metaFile)) {
            metaFile.writeText(obj.toString(), StandardCharsets.UTF_8)
            tmp.delete()
        }
    }

    companion object {
        const val PROTOCOL_VERSION: Int = 2
        private const val MAX_WORLD_JSON_BYTES: Int = 16 * 1024 * 1024
        private val WORLD_ID_REGEX = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
        private val META_KEY_REGEX = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

        fun sanitizeWorldId(raw: String): String? {
            val trimmed = raw.trim()
            if (trimmed.isEmpty() || trimmed == "_meta" || trimmed.contains("..")) return null
            return if (WORLD_ID_REGEX.matches(trimmed)) trimmed else null
        }

        fun sanitizeMetaKey(raw: String): String? {
            val trimmed = raw.trim()
            if (trimmed.isEmpty() || trimmed.contains("..")) return null
            return if (META_KEY_REGEX.matches(trimmed)) trimmed else null
        }

        fun sanitizeZipFilename(raw: String): String {
            val base = File(raw.trim()).name.replace(Regex("[^A-Za-z0-9._-]+"), "-")
            val cleaned = base.trim('-').ifEmpty { "world" }
            return if (cleaned.endsWith(".e3dworld.zip")) {
                cleaned
            } else {
                "${cleaned.removeSuffix(".zip")}.e3dworld.zip"
            }
        }
    }
}

/**
 * Android WebView `JavascriptInterface` bridge for OpenAgents GameBuilder.
 *
 * Exposes `window.__OPENAGENTS_GAMEBUILDER_HOST__` (`platform: "android"`,
 * `protocolVersion: 2`, `Intent.ACTION_SEND` share sheet for invites & `.e3dworld.zip`,
 * document picker import, and `filesDir/worlds` persistent storage).
 */
class GameBuilderBridge(
    private val context: Context,
    private val bridgeAuthToken: String,
    private val currentUrlProvider: () -> String?,
    private val isDestroyedProvider: () -> Boolean,
    private val runOnUi: (Runnable) -> Unit,
    private val evalJs: (String) -> Unit,
    private val pickZipDocument: ((Pair<String, String>?) -> Unit) -> Unit,
    private val store: GameBuilderWorldsStore = GameBuilderWorldsStore(File(context.filesDir, "worlds")),
) {
    val jsInterface: GameBuilderJsInterface = GameBuilderJsInterface()

    inner class GameBuilderJsInterface {
        @JavascriptInterface
        fun invoke(authToken: String, requestId: String, method: String, paramsJson: String) {
            if (!PkceHelper.constantTimeEquals(authToken, bridgeAuthToken)) return
            runOnUi(Runnable {
                if (isDestroyedProvider() || !ApiSecurity.isTrustedWebUiUrl(currentUrlProvider())) {
                    return@Runnable
                }
                handleInvoke(requestId, method, paramsJson)
            })
        }
    }

    private fun handleInvoke(requestId: String, method: String, paramsJson: String) {
        val params = runCatching { JSONObject(paramsJson.ifBlank { "{}" }) }.getOrElse { JSONObject() }
        when (method) {
            "shareInvite" -> handleShareInvite(requestId, params)
            "exportWorldZip" -> handleExportWorldZip(requestId, params)
            "importWorldZip" -> handleImportWorldZip(requestId)
            "storage.readWorld" -> {
                val worldId = params.optString("worldId", "")
                val value = store.readWorld(worldId)
                sendReply(requestId, true, value ?: JSONObject.NULL)
            }
            "storage.writeWorld" -> {
                val worldId = params.optString("worldId", "")
                val json = params.optString("json", "")
                runCatching {
                    store.writeWorld(worldId, json)
                }.onSuccess {
                    sendReply(requestId, true, JSONObject().put("ok", true))
                }.onFailure { err ->
                    sendReply(requestId, false, error = err.message ?: "Failed to write world")
                }
            }
            "storage.listWorldIds" -> {
                val arr = JSONArray()
                for (id in store.listWorldIds()) arr.put(id)
                sendReply(requestId, true, arr)
            }
            "storage.deleteWorld" -> {
                val worldId = params.optString("worldId", "")
                sendReply(requestId, true, store.deleteWorld(worldId))
            }
            "storage.readMeta" -> {
                val key = params.optString("key", "")
                val value = store.readMeta(key)
                sendReply(requestId, true, value ?: JSONObject.NULL)
            }
            "storage.writeMeta" -> {
                val key = params.optString("key", "")
                val value = params.optString("value", "")
                runCatching {
                    store.writeMeta(key, value)
                }.onSuccess {
                    sendReply(requestId, true, JSONObject().put("ok", true))
                }.onFailure { err ->
                    sendReply(requestId, false, error = err.message ?: "Failed to write meta")
                }
            }
            else -> sendReply(requestId, false, error = "Unknown GameBuilder method: $method")
        }
    }

    private fun handleShareInvite(requestId: String, params: JSONObject) {
        val title = params.optString("title", "GameBuilder Invite").trim().ifEmpty { "GameBuilder Invite" }
        val text = params.optString("text", "").trim()
        val url = params.optString("url", "").trim()
        val body = listOf(text, url).filter { it.isNotEmpty() }.joinToString("\n")
        if (body.isEmpty()) {
            sendReply(
                requestId,
                true,
                JSONObject().put("ok", false).put("method", "native").put("error", "Empty invite"),
            )
            return
        }
        runCatching {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, title)
                putExtra(Intent.EXTRA_TEXT, body)
            }
            val chooser = Intent.createChooser(send, "Share world invite").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
        }.onSuccess {
            sendReply(requestId, true, JSONObject().put("ok", true).put("method", "native"))
        }.onFailure { err ->
            sendReply(
                requestId,
                true,
                JSONObject()
                    .put("ok", false)
                    .put("method", "native")
                    .put("error", err.message ?: "Share failed"),
            )
        }
    }

    private fun handleExportWorldZip(requestId: String, params: JSONObject) {
        val rawName = params.optString("filename", "world.e3dworld.zip")
        val b64 = params.optString("bytesBase64", "")
        val bytes = runCatching { Base64.decode(b64, Base64.DEFAULT) }.getOrNull()
        if (bytes == null || bytes.isEmpty()) {
            sendReply(
                requestId,
                true,
                JSONObject().put("ok", false).put("method", "native").put("error", "Invalid zip payload"),
            )
            return
        }
        runCatching {
            val exportDir = File(store.worldsDir, "exports")
            if (!exportDir.exists()) exportDir.mkdirs()
            val safeName = GameBuilderWorldsStore.sanitizeZipFilename(rawName)
            val outFile = File(exportDir, safeName)
            outFile.writeBytes(bytes)

            // Share the exported archive via ACTION_SEND when FileProvider authority is configured.
            val authority = "${context.packageName}.fileprovider"
            val contentUri = runCatching {
                FileProvider.getUriForFile(context, authority, outFile)
            }.getOrNull()

            if (contentUri != null) {
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = "application/zip"
                    putExtra(Intent.EXTRA_STREAM, contentUri)
                    putExtra(Intent.EXTRA_SUBJECT, safeName)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                val chooser = Intent.createChooser(send, "Export $safeName").apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(chooser)
            }

            sendReply(
                requestId,
                true,
                JSONObject()
                    .put("ok", true)
                    .put("method", "native")
                    .put("filePath", outFile.absolutePath),
            )
        }.onFailure { err ->
            sendReply(
                requestId,
                true,
                JSONObject()
                    .put("ok", false)
                    .put("method", "native")
                    .put("error", err.message ?: "Export failed"),
            )
        }
    }

    private fun handleImportWorldZip(requestId: String) {
        pickZipDocument { result ->
            if (result == null) {
                sendReply(requestId, true, JSONObject.NULL)
            } else {
                sendReply(
                    requestId,
                    true,
                    JSONObject()
                        .put("filename", result.first)
                        .put("bytesBase64", result.second),
                )
            }
        }
    }

    private fun sendReply(
        requestId: String,
        ok: Boolean,
        result: Any? = null,
        error: String? = null,
    ) {
        val envelope = JSONObject()
            .put("id", requestId)
            .put("ok", ok)
        if (result != null) {
            envelope.put("result", result)
        }
        if (error != null) {
            envelope.put("error", error)
        }
        evalJs("window.__oaGameBuilderRecv && window.__oaGameBuilderRecv(${envelope});")
    }

    companion object {
        const val NATIVE_BRIDGE_GLOBAL = "__oaAndroidGameBuilderNative"
        const val PROTOCOL_VERSION = GameBuilderWorldsStore.PROTOCOL_VERSION

        fun buildInjectionScript(bridgeToken: String): String {
            return """
              (function() {
                if (window.__OPENAGENTS_GAMEBUILDER_HOST__ && window.__OPENAGENTS_GAMEBUILDER_HOST__.platform === "android") return;
                var gbNative = window.$NATIVE_BRIDGE_GLOBAL;
                try { delete window.$NATIVE_BRIDGE_GLOBAL; } catch (_) {}
                if (!gbNative || typeof gbNative.invoke !== "function") return;
                var gbToken = "$bridgeToken";
                var gbSeq = 0;
                var gbPending = Object.create(null);
                function b64FromBytes(bytes) {
                  var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
                  var out = "";
                  for (var i = 0; i < arr.length; i += 0x8000) {
                    out += String.fromCharCode.apply(null, arr.subarray(i, Math.min(i + 0x8000, arr.length)));
                  }
                  return btoa(out);
                }
                function bytesFromB64(b64) {
                  var bin = atob(b64);
                  var out = new Uint8Array(bin.length);
                  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
                  return out;
                }
                function invoke(method, params) {
                  return new Promise(function(resolve, reject) {
                    var id = "gb_and_" + (++gbSeq);
                    gbPending[id] = { resolve: resolve, reject: reject };
                    try {
                      gbNative.invoke(gbToken, id, method, JSON.stringify(params || {}));
                    } catch (err) {
                      delete gbPending[id];
                      reject(err);
                    }
                  });
                }
                window.__oaGameBuilderRecv = function(envelope) {
                  if (!envelope || !envelope.id) return;
                  var entry = gbPending[envelope.id];
                  if (!entry) return;
                  delete gbPending[envelope.id];
                  if (envelope.ok) entry.resolve(envelope.result);
                  else entry.reject(new Error(envelope.error || "GameBuilder Android bridge error"));
                };
                Object.defineProperty(window, "__OPENAGENTS_GAMEBUILDER_HOST__", {
                  configurable: false,
                  enumerable: true,
                  writable: false,
                  value: Object.freeze({
                    platform: "android",
                    protocolVersion: $PROTOCOL_VERSION,
                    shareInvite: function(payload) {
                      return invoke("shareInvite", payload || {});
                    },
                    exportWorldZip: function(filename, bytes) {
                      return invoke("exportWorldZip", {
                        filename: String(filename || "world.e3dworld.zip"),
                        bytesBase64: b64FromBytes(bytes)
                      });
                    },
                    importWorldZip: function() {
                      return invoke("importWorldZip", {}).then(function(res) {
                        if (!res || !res.bytesBase64) return null;
                        return {
                          filename: res.filename || "world.e3dworld.zip",
                          bytes: bytesFromB64(res.bytesBase64)
                        };
                      });
                    },
                    storage: Object.freeze({
                      readWorld: function(worldId) {
                        return invoke("storage.readWorld", { worldId: String(worldId || "") });
                      },
                      writeWorld: function(worldId, json) {
                        return invoke("storage.writeWorld", { worldId: String(worldId || ""), json: String(json || "") }).then(function() {});
                      },
                      listWorldIds: function() {
                        return invoke("storage.listWorldIds", {});
                      },
                      deleteWorld: function(worldId) {
                        return invoke("storage.deleteWorld", { worldId: String(worldId || "") });
                      },
                      readMeta: function(key) {
                        return invoke("storage.readMeta", { key: String(key || "") });
                      },
                      writeMeta: function(key, value) {
                        return invoke("storage.writeMeta", { key: String(key || ""), value: String(value || "") }).then(function() {});
                      }
                    })
                  })
                });
              })();
            """.trimIndent()
        }
    }
}
