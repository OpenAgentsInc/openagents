package com.margelo.nitro.psi.fenix

import com.margelo.nitro.core.Promise
import com.margelo.nitro.renderer.AndroidHost
import java.io.File
import java.net.URI
import java.security.MessageDigest
import kotlin.math.ln
import kotlin.math.roundToLong
import org.json.JSONObject

class HybridPsiFenix : HybridPsiFenixSpec() {
  private data class BuiltinCoreDescriptor(
    val coreId: String,
    val alias: String,
    val name: String,
  )

  private data class InstalledCartridgeRecord(
    val cartridgeId: String,
    val name: String,
    val kind: String,
    val format: String,
    val sha256: String,
    val sizeBytes: Long,
    val fileName: String,
    val storedPath: String,
    val installedAtMs: Long,
  )

  private data class CoreRunResult(
    val exitCode: Int,
    val trapKind: String,
    val fuelUsed: Long,
    val stdout: String,
  )

  // MARK: - HybridPsiFenixSpec

  override fun getStatusJson(): String {
    val dir = cartridgesDirectory()
    val installed = loadInstalledCartridges(dir)
    val coreList = BUILTIN_CORES.joinToString(",") { jsonString(it.coreId) }
    return "{" +
      "\"schema\":${jsonString(STATUS_KIND)}," +
      "\"tier\":${jsonString(TIER_NAME)}," +
      "\"cartridgeDir\":${jsonString(dir.absolutePath)}," +
      "\"installedCount\":${installed.size}," +
      "\"builtinCores\":[$coreList]," +
      "\"sandbox\":{\"lazyInit\":true,\"zeroNetwork\":true,\"deterministicFuel\":true}" +
      "}"
  }

  override fun listCartridgesJson(): String {
    val dir = cartridgesDirectory()
    val entries = ArrayList<String>(BUILTIN_CORES.size + 8)

    for (core in BUILTIN_CORES) {
      val coreSha = sha256Hex("psi.fenix.builtin:${core.coreId}:$TIER_NAME".toByteArray(Charsets.UTF_8))
      entries.add(
        "{" +
          "\"schema\":${jsonString(CARTRIDGE_KIND)}," +
          "\"cartridgeId\":${jsonString(core.coreId)}," +
          "\"coreId\":${jsonString(core.coreId)}," +
          "\"alias\":${jsonString(core.alias)}," +
          "\"name\":${jsonString(core.name)}," +
          "\"kind\":\"builtin_class_e\"," +
          "\"builtin\":true," +
          "\"format\":\"native\"," +
          "\"sha256\":${jsonString(coreSha)}," +
          "\"sizeBytes\":0," +
          "\"tier\":${jsonString(TIER_NAME)}," +
          "\"removable\":false" +
          "}"
      )
    }

    for (record in loadInstalledCartridges(dir)) {
      entries.add(encodeInstalledRecord(record))
    }

    return "[${entries.joinToString(",")}]"
  }

  override fun runBuiltinCoreJson(coreId: String, payload: String): Promise<String> = Promise.async {
    val canonicalId = resolveCoreId(coreId)
      ?: throw IllegalArgumentException("Unknown Class-E core: $coreId")
    executeBuiltinCore(canonicalId, payload)
  }

  override fun installCartridgeFromPathJson(filePath: String): Promise<String> = Promise.async {
    installCartridge(filePath)
  }

  override fun removeCartridge(cartridgeId: String): Boolean {
    if (!isSafeRemovableCartridgeId(cartridgeId)) {
      return false
    }

    val dir = cartridgesDirectory()
    if (!dir.isDirectory) {
      return false
    }

    val canonicalDir = dir.canonicalFile
    val dirPrefix = if (canonicalDir.path.endsWith(File.separator)) {
      canonicalDir.path
    } else {
      canonicalDir.path + File.separator
    }

    val candidates = listOf("$cartridgeId.pmw1", "$cartridgeId.wasm", "$cartridgeId.json")
    var removedAny = false

    for (fileName in candidates) {
      val target = File(canonicalDir, fileName).canonicalFile
      if (!target.path.startsWith(dirPrefix)) {
        return false
      }
      if (target.exists() && target.delete()) {
        removedAny = true
      }
    }

    return removedAny
  }

  // MARK: - Durable Cartridge Storage

  private fun cartridgesDirectory(): File =
    File(File(AndroidHost.context.filesDir, "fenix"), "cartridges")

  private fun writeAtomically(target: File, bytes: ByteArray) {
    target.parentFile?.mkdirs()
    val tmp = File(target.parentFile, "${target.name}.tmp.${System.nanoTime()}")
    try {
      tmp.writeBytes(bytes)
      if (!tmp.renameTo(target)) {
        tmp.copyTo(target, overwrite = true)
        tmp.delete()
      }
    } catch (error: Throwable) {
      tmp.delete()
      throw error
    }
  }

  private fun installCartridge(rawFilePath: String): String {
    val trimmed = rawFilePath.trim()
    if (trimmed.isEmpty()) {
      throw IllegalArgumentException("Cartridge file path is empty")
    }

    val sourceFile = if (trimmed.startsWith("file://")) {
      File(URI(trimmed))
    } else {
      File(trimmed)
    }

    if (!sourceFile.isFile) {
      throw IllegalArgumentException("Cartridge file not found at ${sourceFile.path}")
    }

    val fileSize = sourceFile.length()
    if (fileSize < 4L) {
      throw IllegalArgumentException("Cartridge file is too small ($fileSize bytes)")
    }
    if (fileSize > MAX_CARTRIDGE_BYTES) {
      throw IllegalArgumentException("Cartridge file exceeds maximum size ($MAX_CARTRIDGE_BYTES bytes)")
    }

    val data = sourceFile.readBytes()
    if (data.size < 4) {
      throw IllegalArgumentException("Cartridge file is too small")
    }

    val format: String
    val ext: String
    val kind: String
    if (matchesMagic(data, PMW1_MAGIC)) {
      format = "pmw1"
      ext = "pmw1"
      kind = "installed_pmw1"
    } else if (matchesMagic(data, WASM_MAGIC)) {
      format = "wasm"
      ext = "wasm"
      kind = "installed_wasm"
    } else {
      throw IllegalArgumentException("Invalid cartridge header: expected PMW1 or \\0asm magic bytes")
    }

    val sha256 = sha256Hex(data)
    val sha16 = sha256.substring(0, 16)
    val dir = cartridgesDirectory()
    if (!dir.exists()) {
      dir.mkdirs()
    }

    val fileName = "$sha16.$ext"
    val destFile = File(dir, fileName)
    val sidecarFile = File(dir, "$sha16.json")

    writeAtomically(destFile, data)

    val sourceName = sourceFile.name.ifEmpty { fileName }
    val record = InstalledCartridgeRecord(
      cartridgeId = sha16,
      name = sourceName,
      kind = kind,
      format = format,
      sha256 = sha256,
      sizeBytes = data.size.toLong(),
      fileName = fileName,
      storedPath = destFile.absolutePath,
      installedAtMs = System.currentTimeMillis(),
    )

    val recordJson = encodeInstalledRecord(record)
    writeAtomically(sidecarFile, recordJson.toByteArray(Charsets.UTF_8))
    return recordJson
  }

  private fun loadInstalledCartridges(dir: File): List<InstalledCartridgeRecord> {
    if (!dir.isDirectory) return emptyList()
    val entries = dir.list()?.sorted() ?: return emptyList()
    val byId = LinkedHashMap<String, InstalledCartridgeRecord>()

    for (entry in entries) {
      if (!entry.endsWith(".json")) continue
      val sidecarFile = File(dir, entry)
      val obj = runCatching { JSONObject(sidecarFile.readText(Charsets.UTF_8)) }.getOrNull() ?: continue
      val cartridgeId = obj.optString("cartridgeId", "")
      if (!isSafeRemovableCartridgeId(cartridgeId)) continue
      val fileName = obj.optString("fileName", "")
      if (fileName.isEmpty() || fileName.contains('/') || fileName.contains('\\') || fileName.contains("..")) {
        continue
      }
      val binFile = File(dir, fileName)
      if (!binFile.isFile) continue
      val format = obj.optString("format", if (fileName.endsWith(".pmw1")) "pmw1" else "wasm")
      val kind = obj.optString("kind", if (format == "pmw1") "installed_pmw1" else "installed_wasm")
      val name = obj.optString("name", fileName)
      val sha256 = obj.optString("sha256", "")
      val sizeBytes = obj.optLong("sizeBytes", binFile.length())
      val installedAtMs = obj.optLong("installedAtMs", 0L)
      byId[cartridgeId] = InstalledCartridgeRecord(
        cartridgeId = cartridgeId,
        name = name,
        kind = kind,
        format = format,
        sha256 = sha256,
        sizeBytes = sizeBytes,
        fileName = fileName,
        storedPath = binFile.absolutePath,
        installedAtMs = installedAtMs,
      )
    }

    for (entry in entries) {
      if (!entry.endsWith(".pmw1") && !entry.endsWith(".wasm")) continue
      val ext = if (entry.endsWith(".pmw1")) "pmw1" else "wasm"
      val cartridgeId = entry.dropLast(ext.length + 1)
      if (!isSafeRemovableCartridgeId(cartridgeId) || byId.containsKey(cartridgeId)) continue
      val binFile = File(dir, entry)
      if (!binFile.isFile) continue
      val data = runCatching { binFile.readBytes() }.getOrNull() ?: continue
      byId[cartridgeId] = InstalledCartridgeRecord(
        cartridgeId = cartridgeId,
        name = entry,
        kind = if (ext == "pmw1") "installed_pmw1" else "installed_wasm",
        format = ext,
        sha256 = sha256Hex(data),
        sizeBytes = data.size.toLong(),
        fileName = entry,
        storedPath = binFile.absolutePath,
        installedAtMs = 0L,
      )
    }

    return byId.values.sortedBy { it.cartridgeId }
  }

  private fun encodeInstalledRecord(r: InstalledCartridgeRecord): String =
    "{" +
      "\"ok\":true," +
      "\"schema\":${jsonString(CARTRIDGE_KIND)}," +
      "\"cartridgeId\":${jsonString(r.cartridgeId)}," +
      "\"name\":${jsonString(r.name)}," +
      "\"kind\":${jsonString(r.kind)}," +
      "\"builtin\":false," +
      "\"format\":${jsonString(r.format)}," +
      "\"sha256\":${jsonString(r.sha256)}," +
      "\"sizeBytes\":${r.sizeBytes}," +
      "\"fileName\":${jsonString(r.fileName)}," +
      "\"path\":${jsonString(r.storedPath)}," +
      "\"storedPath\":${jsonString(r.storedPath)}," +
      "\"installedAtMs\":${r.installedAtMs}," +
      "\"tier\":${jsonString(TIER_NAME)}," +
      "\"removable\":true" +
      "}"

  // MARK: - Class-E Core Dispatcher & ExecReceiptV1

  private fun executeBuiltinCore(coreId: String, payload: String): String {
    val startNs = System.nanoTime()
    val payloadBytes = payload.toByteArray(Charsets.UTF_8)
    val callPayloadSha256 = sha256Hex(payloadBytes)

    val run = if (payloadBytes.size.toLong() > MAX_FUEL_LIMIT) {
      CoreRunResult(
        exitCode = 1,
        trapKind = "fuel_exhausted",
        fuelUsed = MAX_FUEL_LIMIT,
        stdout = "{\"error\":\"fuel_exhausted\",\"maxFuel\":$MAX_FUEL_LIMIT}",
      )
    } else {
      when (coreId) {
        BUILTIN_CORE_AST_DELIM -> runAstDelimBalance(payloadBytes)
        BUILTIN_CORE_SECRET_LUHN -> runSecretEntropyLuhn(payloadBytes)
        BUILTIN_CORE_CONSERVATION -> runConservationCheck(payload, payloadBytes.size)
        BUILTIN_CORE_DIFF_HUNK -> runDiffHunkOffsets(payload, payloadBytes.size)
        else -> CoreRunResult(
          exitCode = 127,
          trapKind = "unknown_core",
          fuelUsed = 0L,
          stdout = "{\"error\":\"unknown_core\"}",
        )
      }
    }

    val elapsedNs = (System.nanoTime() - startNs).coerceAtLeast(0L)
    val execMs = elapsedNs / 1_000_000.0

    val stdoutSha256 = sha256Hex(run.stdout.toByteArray(Charsets.UTF_8))
    val commitTranscript =
      "$RECEIPT_KIND|$TIER_NAME|$coreId|$callPayloadSha256|${run.exitCode}|${run.trapKind}|${run.fuelUsed}|$stdoutSha256"
    val vmCommitSha256 = sha256Hex(commitTranscript.toByteArray(Charsets.UTF_8))
    val ok = (run.exitCode == 0 && run.trapKind == "none")

    val receiptJson = "{" +
      "\"schema\":${jsonString(RECEIPT_KIND)}," +
      "\"tier\":${jsonString(TIER_NAME)}," +
      "\"coreId\":${jsonString(coreId)}," +
      "\"callPayloadSha256\":${jsonString(callPayloadSha256)}," +
      "\"inputSha256\":${jsonString(callPayloadSha256)}," +
      "\"stdoutSha256\":${jsonString(stdoutSha256)}," +
      "\"vmCommitSha256\":${jsonString(vmCommitSha256)}," +
      "\"exitCode\":${run.exitCode}," +
      "\"trapKind\":${jsonString(run.trapKind)}," +
      "\"fuelUsed\":${run.fuelUsed}," +
      "\"execMs\":${formatFixed3(execMs)}" +
      "}"

    return "{" +
      "\"ok\":${if (ok) "true" else "false"}," +
      "\"coreId\":${jsonString(coreId)}," +
      "\"stdout\":${jsonString(run.stdout)}," +
      "\"receipt\":$receiptJson" +
      "}"
  }

  // MARK: - Core 1: AST Delimiter Balance

  private enum class LexMode {
    NORMAL,
    SINGLE_QUOTE,
    DOUBLE_QUOTE,
    BACKTICK,
    LINE_COMMENT,
    BLOCK_COMMENT,
  }

  private fun runAstDelimBalance(bytes: ByteArray): CoreRunResult {
    data class OpenDelim(val byte: Int, val line: Int, val col: Int)

    val stack = ArrayList<OpenDelim>()
    var mode = LexMode.NORMAL
    var line = 1
    var col = 1
    var fuel = 0L
    var pairedCount = 0
    var i = 0
    val n = bytes.size

    fun mismatchJson(
      reason: String,
      delimiter: String,
      lineNum: Int,
      colNum: Int,
      expected: String = "",
      openLine: Int = 0,
      openCol: Int = 0,
    ): String = "{" +
      "\"balanced\":false," +
      "\"reason\":${jsonString(reason)}," +
      "\"delimiter\":${jsonString(delimiter)}," +
      "\"line\":$lineNum," +
      "\"column\":$colNum," +
      "\"expected\":${jsonString(expected)}," +
      "\"openLine\":$openLine," +
      "\"openColumn\":$openCol" +
      "}"

    fun closingFor(open: Int): Int = when (open) {
      0x28 -> 0x29
      0x5B -> 0x5D
      else -> 0x7D
    }

    fun openerFor(close: Int): Int = when (close) {
      0x29 -> 0x28
      0x5D -> 0x5B
      else -> 0x7B
    }

    while (i < n) {
      fuel += 1L
      val b = bytes[i].toInt() and 0xFF
      val curLine = line
      val curCol = col

      when (mode) {
        LexMode.LINE_COMMENT -> {
          if (b == 0x0A) {
            mode = LexMode.NORMAL
            line += 1
            col = 1
          } else {
            col += 1
          }
          i += 1
        }

        LexMode.BLOCK_COMMENT -> {
          if (b == 0x2A && i + 1 < n && (bytes[i + 1].toInt() and 0xFF) == 0x2F) {
            mode = LexMode.NORMAL
            col += 2
            i += 2
            fuel += 1L
          } else if (b == 0x0A) {
            line += 1
            col = 1
            i += 1
          } else {
            col += 1
            i += 1
          }
        }

        LexMode.SINGLE_QUOTE, LexMode.DOUBLE_QUOTE, LexMode.BACKTICK -> {
          val quoteByte = when (mode) {
            LexMode.SINGLE_QUOTE -> 0x27
            LexMode.DOUBLE_QUOTE -> 0x22
            else -> 0x60
          }
          if (b == 0x5C && i + 1 < n) {
            val next = bytes[i + 1].toInt() and 0xFF
            col += 1
            if (next == 0x0A) {
              line += 1
              col = 1
            } else {
              col += 1
            }
            i += 2
            fuel += 1L
          } else {
            if (b == quoteByte) {
              mode = LexMode.NORMAL
            }
            if (b == 0x0A) {
              line += 1
              col = 1
            } else {
              col += 1
            }
            i += 1
          }
        }

        LexMode.NORMAL -> {
          if (b == 0x2F && i + 1 < n) {
            val next = bytes[i + 1].toInt() and 0xFF
            if (next == 0x2F) {
              mode = LexMode.LINE_COMMENT
              col += 2
              i += 2
              fuel += 1L
              continue
            } else if (next == 0x2A) {
              mode = LexMode.BLOCK_COMMENT
              col += 2
              i += 2
              fuel += 1L
              continue
            }
          }

          when (b) {
            0x22 -> mode = LexMode.DOUBLE_QUOTE
            0x27 -> mode = LexMode.SINGLE_QUOTE
            0x60 -> mode = LexMode.BACKTICK
            0x28, 0x5B, 0x7B -> stack.add(OpenDelim(b, curLine, curCol))
            0x29, 0x5D, 0x7D -> {
              val expectedOpen = openerFor(b)
              if (stack.isEmpty()) {
                return CoreRunResult(
                  exitCode = 1,
                  trapKind = "none",
                  fuelUsed = fuel,
                  stdout = mismatchJson("unexpected_close", b.toChar().toString(), curLine, curCol),
                )
              }
              val top = stack.removeAt(stack.size - 1)
              if (top.byte != expectedOpen) {
                return CoreRunResult(
                  exitCode = 1,
                  trapKind = "none",
                  fuelUsed = fuel,
                  stdout = mismatchJson(
                    reason = "mismatched_close",
                    delimiter = b.toChar().toString(),
                    lineNum = curLine,
                    colNum = curCol,
                    expected = closingFor(top.byte).toChar().toString(),
                    openLine = top.line,
                    openCol = top.col,
                  ),
                )
              }
              pairedCount += 1
            }
          }

          if (b == 0x0A) {
            line += 1
            col = 1
          } else {
            col += 1
          }
          i += 1
        }
      }
    }

    if (mode == LexMode.BLOCK_COMMENT) {
      return CoreRunResult(
        exitCode = 1,
        trapKind = "none",
        fuelUsed = fuel,
        stdout = mismatchJson("unterminated_comment", "/*", line, col, expected = "*/"),
      )
    }

    if (mode == LexMode.SINGLE_QUOTE || mode == LexMode.DOUBLE_QUOTE || mode == LexMode.BACKTICK) {
      val q = when (mode) {
        LexMode.SINGLE_QUOTE -> "'"
        LexMode.DOUBLE_QUOTE -> "\""
        else -> "`"
      }
      return CoreRunResult(
        exitCode = 1,
        trapKind = "none",
        fuelUsed = fuel,
        stdout = mismatchJson("unterminated_string", q, line, col, expected = q),
      )
    }

    if (stack.isNotEmpty()) {
      val top = stack[stack.size - 1]
      return CoreRunResult(
        exitCode = 1,
        trapKind = "none",
        fuelUsed = fuel,
        stdout = mismatchJson(
          reason = "unclosed_open",
          delimiter = top.byte.toChar().toString(),
          lineNum = top.line,
          colNum = top.col,
          expected = closingFor(top.byte).toChar().toString(),
          openLine = top.line,
          openCol = top.col,
        ),
      )
    }

    return CoreRunResult(
      exitCode = 0,
      trapKind = "none",
      fuelUsed = fuel,
      stdout = "{\"balanced\":true,\"pairs\":$pairedCount,\"bytes\":$n}",
    )
  }

  // MARK: - Core 2: Secret Entropy, Key Prefixes & Luhn Scanner

  private fun runSecretEntropyLuhn(bytes: ByteArray): CoreRunResult {
    data class Finding(
      val kind: String,
      val line: Int,
      val offset: Int,
      val length: Int,
      val entropy: Double?,
      val redacted: String,
    )

    val pemMarkers = listOf(
      "-----BEGIN RSA PRIVATE KEY-----",
      "-----BEGIN EC PRIVATE KEY-----",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "-----BEGIN PRIVATE KEY-----",
      "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    )

    val text = String(bytes, Charsets.UTF_8)
    val rawLines = text.split('\n')
    val findings = ArrayList<Finding>()
    val coveredSpans = HashSet<String>()

    fun isAlnum(b: Int): Boolean =
      (b in 0x30..0x39) || (b in 0x41..0x5A) || (b in 0x61..0x7A)

    fun isUpperAlnum(b: Int): Boolean =
      (b in 0x30..0x39) || (b in 0x41..0x5A)

    fun isTokenByte(b: Int): Boolean =
      isAlnum(b) || b == 0x2B || b == 0x2F || b == 0x5F || b == 0x2D

    fun isKeyBodyByte(b: Int, allowDash: Boolean): Boolean =
      isAlnum(b) || b == 0x5F || (allowDash && b == 0x2D)

    fun redactToken(s: String): String =
      if (s.length <= 8) "***" else "${s.take(4)}...${s.takeLast(2)}"

    fun shannonEntropy(slice: ByteArray): Double {
      if (slice.isEmpty()) return 0.0
      val freq = IntArray(256)
      for (byte in slice) {
        freq[byte.toInt() and 0xFF] += 1
      }
      val total = slice.size.toDouble()
      val ln2 = ln(2.0)
      var h = 0.0
      for (c in freq) {
        if (c > 0) {
          val p = c.toDouble() / total
          h -= p * (ln(p) / ln2)
        }
      }
      return h
    }

    fun isLuhnValid(digits: IntArray, count: Int): Boolean {
      if (count < 13 || count > 19) return false
      var allSame = true
      for (k in 1 until count) {
        if (digits[k] != digits[0]) {
          allSame = false
          break
        }
      }
      if (allSame) return false
      var sum = 0
      var doubleIt = false
      for (idx in count - 1 downTo 0) {
        var d = digits[idx]
        if (doubleIt) {
          d *= 2
          if (d > 9) d -= 9
        }
        sum += d
        doubleIt = !doubleIt
      }
      return (sum % 10) == 0
    }

    for ((lineIdx, rawLine) in rawLines.withIndex()) {
      val lineNum = lineIdx + 1
      val lineStr = if (rawLine.endsWith('\r')) rawLine.dropLast(1) else rawLine
      val lineBytes = lineStr.toByteArray(Charsets.UTF_8)
      val len = lineBytes.size

      // 1. PEM markers
      for (marker in pemMarkers) {
        val charIdx = lineStr.indexOf(marker)
        if (charIdx >= 0) {
          val offset = lineStr.substring(0, charIdx).toByteArray(Charsets.UTF_8).size
          findings.add(
            Finding(
              kind = "pem_private_key",
              line = lineNum,
              offset = offset,
              length = marker.toByteArray(Charsets.UTF_8).size,
              entropy = null,
              redacted = "-----BEGIN...PRIVATE KEY-----",
            )
          )
        }
      }

      // 2. Prefixed secrets & high-entropy token runs
      var i = 0
      while (i < len) {
        if (!isTokenByte(lineBytes[i].toInt() and 0xFF)) {
          i += 1
          continue
        }
        val start = i
        while (i < len && isTokenByte(lineBytes[i].toInt() and 0xFF)) {
          i += 1
        }
        // Include trailing base64 '=' padding (up to 2 chars) without merging key=value pairs.
        var padCount = 0
        while (i < len && (lineBytes[i].toInt() and 0xFF) == 0x3D && padCount < 2) {
          if (i + 1 < len && isTokenByte(lineBytes[i + 1].toInt() and 0xFF)) break
          i += 1
          padCount += 1
        }
        val tokenBytes = lineBytes.copyOfRange(start, i)
        val tokenLen = tokenBytes.size
        val tokenStr = String(tokenBytes, Charsets.UTF_8)
        var matchedPrefix = false

        // AWS AKIA / ASIA
        if (tokenLen == 20 &&
          (tokenStr.startsWith("AKIA") || tokenStr.startsWith("ASIA")) &&
          tokenBytes.all { isUpperAlnum(it.toInt() and 0xFF) }
        ) {
          findings.add(
            Finding(
              kind = "aws_access_key",
              line = lineNum,
              offset = start,
              length = tokenLen,
              entropy = null,
              redacted = redactToken(tokenStr),
            )
          )
          coveredSpans.add("$lineNum:$start")
          matchedPrefix = true
        }

        // OpenAI API keys
        if (!matchedPrefix) {
          val openaiPrefixes = listOf("sk-proj-", "sk-svcacct-", "sk-admin-", "sk-")
          for (prefix in openaiPrefixes) {
            if (tokenStr.startsWith(prefix) && tokenLen >= prefix.length + 20) {
              var bodyOk = true
              for (k in prefix.length until tokenLen) {
                if (!isKeyBodyByte(tokenBytes[k].toInt() and 0xFF, allowDash = true)) {
                  bodyOk = false
                  break
                }
              }
              if (bodyOk) {
                findings.add(
                  Finding(
                    kind = "openai_api_key",
                    line = lineNum,
                    offset = start,
                    length = tokenLen,
                    entropy = null,
                    redacted = redactToken(tokenStr),
                  )
                )
                coveredSpans.add("$lineNum:$start")
                matchedPrefix = true
                break
              }
            }
          }
        }

        // GitHub tokens
        if (!matchedPrefix) {
          val ghPrefixes = listOf("github_pat_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_")
          for (prefix in ghPrefixes) {
            if (tokenStr.startsWith(prefix) && tokenLen >= prefix.length + 20) {
              var bodyOk = true
              for (k in prefix.length until tokenLen) {
                if (!isKeyBodyByte(tokenBytes[k].toInt() and 0xFF, allowDash = false)) {
                  bodyOk = false
                  break
                }
              }
              if (bodyOk) {
                findings.add(
                  Finding(
                    kind = "github_token",
                    line = lineNum,
                    offset = start,
                    length = tokenLen,
                    entropy = null,
                    redacted = redactToken(tokenStr),
                  )
                )
                coveredSpans.add("$lineNum:$start")
                matchedPrefix = true
                break
              }
            }
          }
        }

        // High-entropy token runs (Shannon entropy >= 4.2 over >= 20 chars)
        if (!matchedPrefix && tokenLen >= 20) {
          val h = shannonEntropy(tokenBytes)
          if (h >= 4.2 && !coveredSpans.contains("$lineNum:$start")) {
            findings.add(
              Finding(
                kind = "high_entropy_token",
                line = lineNum,
                offset = start,
                length = tokenLen,
                entropy = h,
                redacted = redactToken(tokenStr),
              )
            )
          }
        }
      }

      // 3. Luhn-valid 13-19 digit payment numbers
      var j = 0
      while (j < len) {
        val b = lineBytes[j].toInt() and 0xFF
        if (b !in 0x30..0x39) {
          j += 1
          continue
        }
        if (j > 0 && isAlnum(lineBytes[j - 1].toInt() and 0xFF)) {
          while (j < len && isAlnum(lineBytes[j].toInt() and 0xFF)) j += 1
          continue
        }
        val start = j
        val digits = IntArray(32)
        var digitCount = 0
        var lastWasSep = false
        while (j < len) {
          val cur = lineBytes[j].toInt() and 0xFF
          if (cur in 0x30..0x39) {
            if (digitCount < digits.size) {
              digits[digitCount] = cur - 0x30
            }
            digitCount += 1
            lastWasSep = false
            j += 1
          } else if ((cur == 0x20 || cur == 0x2D) && !lastWasSep && j + 1 < len &&
            (lineBytes[j + 1].toInt() and 0xFF) in 0x30..0x39
          ) {
            lastWasSep = true
            j += 1
          } else {
            break
          }
        }
        val trailingAlnum = (j < len && isAlnum(lineBytes[j].toInt() and 0xFF))
        if (!trailingAlnum && digitCount <= 19 && isLuhnValid(digits, digitCount)) {
          val last4 = StringBuilder(4)
          for (k in (digitCount - 4) until digitCount) {
            last4.append(('0'.code + digits[k]).toChar())
          }
          findings.add(
            Finding(
              kind = "luhn_payment_number",
              line = lineNum,
              offset = start,
              length = j - start,
              entropy = null,
              redacted = "****$last4",
            )
          )
        }
      }
    }

    findings.sortWith(compareBy<Finding> { it.line }.thenBy { it.offset }.thenBy { it.kind })

    val encodedFindings = findings.take(64).joinToString(",") { f ->
      val parts = ArrayList<String>(6)
      parts.add("\"kind\":${jsonString(f.kind)}")
      parts.add("\"line\":${f.line}")
      parts.add("\"offset\":${f.offset}")
      parts.add("\"length\":${f.length}")
      if (f.entropy != null) {
        parts.add("\"entropy\":${formatFixed3(f.entropy)}")
      }
      parts.add("\"redacted\":${jsonString(f.redacted)}")
      "{${parts.joinToString(",")}}"
    }

    val clean = findings.isEmpty()
    val fuel = bytes.size.toLong() + findings.size.toLong() * 16L
    val stdout = "{" +
      "\"clean\":${if (clean) "true" else "false"}," +
      "\"findingCount\":${findings.size}," +
      "\"findings\":[$encodedFindings]" +
      "}"

    return CoreRunResult(
      exitCode = if (clean) 0 else 2,
      trapKind = "none",
      fuelUsed = fuel,
      stdout = stdout,
    )
  }

  // MARK: - Core 3: Conservation Check (Exact Integer Delta Verifier)

  private sealed interface ExactJsonValue {
    data class Integer(val value: Long) : ExactJsonValue
    data class Arr(val items: List<ExactJsonValue>) : ExactJsonValue
    data class Obj(val fields: Map<String, ExactJsonValue>) : ExactJsonValue
    data object Other : ExactJsonValue
  }

  private class ExactJsonParser(private val bytes: ByteArray) {
    var index: Int = 0

    fun skipWhitespace() {
      while (index < bytes.size) {
        val b = bytes[index].toInt() and 0xFF
        if (b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D) {
          index += 1
        } else {
          break
        }
      }
    }

    fun parseValue(): ExactJsonValue? {
      skipWhitespace()
      if (index >= bytes.size) return null
      val b = bytes[index].toInt() and 0xFF
      return when {
        b == 0x7B -> parseObject()
        b == 0x5B -> parseArray()
        b == 0x22 -> if (parseString() != null) ExactJsonValue.Other else null
        b == 0x74 -> if (consumeLiteral("true")) ExactJsonValue.Other else null
        b == 0x66 -> if (consumeLiteral("false")) ExactJsonValue.Other else null
        b == 0x6E -> if (consumeLiteral("null")) ExactJsonValue.Other else null
        b == 0x2D || b in 0x30..0x39 -> parseInteger()
        else -> null
      }
    }

    private fun consumeLiteral(lit: String): Boolean {
      val litBytes = lit.toByteArray(Charsets.UTF_8)
      if (index + litBytes.size > bytes.size) return false
      for (k in litBytes.indices) {
        if (bytes[index + k] != litBytes[k]) return false
      }
      index += litBytes.size
      return true
    }

    private fun parseString(): String? {
      if (index >= bytes.size || (bytes[index].toInt() and 0xFF) != 0x22) return null
      index += 1
      val out = ArrayList<Byte>()
      while (index < bytes.size) {
        val b = bytes[index].toInt() and 0xFF
        index += 1
        if (b == 0x22) {
          return String(out.toByteArray(), Charsets.UTF_8)
        }
        if (b == 0x5C) {
          if (index >= bytes.size) return null
          val esc = bytes[index].toInt() and 0xFF
          index += 1
          when (esc) {
            0x22, 0x5C, 0x2F -> out.add(esc.toByte())
            0x62 -> out.add(0x08)
            0x66 -> out.add(0x0C)
            0x6E -> out.add(0x0A)
            0x72 -> out.add(0x0D)
            0x74 -> out.add(0x09)
            0x75 -> {
              if (index + 4 > bytes.size) return null
              val hex = String(bytes, index, 4, Charsets.UTF_8)
              val cp = hex.toIntOrNull(16) ?: return null
              for (cb in cp.toChar().toString().toByteArray(Charsets.UTF_8)) {
                out.add(cb)
              }
              index += 4
            }
            else -> return null
          }
        } else {
          out.add(b.toByte())
        }
      }
      return null
    }

    private fun parseInteger(): ExactJsonValue? {
      val start = index
      if ((bytes[index].toInt() and 0xFF) == 0x2D) index += 1
      if (index >= bytes.size || (bytes[index].toInt() and 0xFF) !in 0x30..0x39) return null
      while (index < bytes.size && (bytes[index].toInt() and 0xFF) in 0x30..0x39) {
        index += 1
      }
      if (index < bytes.size) {
        val next = bytes[index].toInt() and 0xFF
        if (next == 0x2E || next == 0x65 || next == 0x45) return null
      }
      val token = String(bytes, start, index - start, Charsets.UTF_8)
      val value = token.toLongOrNull() ?: return null
      return ExactJsonValue.Integer(value)
    }

    private fun parseArray(): ExactJsonValue? {
      index += 1
      skipWhitespace()
      val items = ArrayList<ExactJsonValue>()
      if (index < bytes.size && (bytes[index].toInt() and 0xFF) == 0x5D) {
        index += 1
        return ExactJsonValue.Arr(items)
      }
      while (true) {
        val item = parseValue() ?: return null
        items.add(item)
        skipWhitespace()
        if (index >= bytes.size) return null
        val cur = bytes[index].toInt() and 0xFF
        if (cur == 0x5D) {
          index += 1
          return ExactJsonValue.Arr(items)
        }
        if (cur != 0x2C) return null
        index += 1
      }
    }

    private fun parseObject(): ExactJsonValue? {
      index += 1
      skipWhitespace()
      val dict = LinkedHashMap<String, ExactJsonValue>()
      if (index < bytes.size && (bytes[index].toInt() and 0xFF) == 0x7D) {
        index += 1
        return ExactJsonValue.Obj(dict)
      }
      while (true) {
        skipWhitespace()
        val key = parseString() ?: return null
        skipWhitespace()
        if (index >= bytes.size || (bytes[index].toInt() and 0xFF) != 0x3A) return null
        index += 1
        val value = parseValue() ?: return null
        dict[key] = value
        skipWhitespace()
        if (index >= bytes.size) return null
        val cur = bytes[index].toInt() and 0xFF
        if (cur == 0x7D) {
          index += 1
          return ExactJsonValue.Obj(dict)
        }
        if (cur != 0x2C) return null
        index += 1
      }
    }
  }

  private fun runConservationCheck(payload: String, byteCount: Int): CoreRunResult {
    val trimmed = payload.trim()
    if (trimmed.isEmpty()) {
      return CoreRunResult(
        exitCode = 1,
        trapKind = "invalid_input",
        fuelUsed = byteCount.toLong(),
        stdout = "{\"conserved\":false,\"reason\":\"invalid_input\",\"count\":0,\"totalIn\":0,\"totalOut\":0,\"net\":0}",
      )
    }

    var totalIn = 0L
    var totalOut = 0L
    var net = 0L
    var count = 0
    var overflowed = false

    fun addChecked(a: Long, b: Long): Long {
      val r = a + b
      if (((a xor r) and (b xor r)) < 0L) {
        overflowed = true
        return a
      }
      return r
    }

    fun negChecked(v: Long): Long {
      if (v == Long.MIN_VALUE) {
        overflowed = true
        return 0L
      }
      return -v
    }

    fun recordIn(v: Long) {
      totalIn = addChecked(totalIn, v)
      net = addChecked(net, v)
      count += 1
    }

    fun recordOut(v: Long) {
      totalOut = addChecked(totalOut, v)
      net = addChecked(net, negChecked(v))
      count += 1
    }

    fun recordSignedDelta(v: Long) {
      if (v >= 0L) {
        totalIn = addChecked(totalIn, v)
      } else {
        totalOut = addChecked(totalOut, negChecked(v))
      }
      net = addChecked(net, v)
      count += 1
    }

    fun consumeSide(value: ExactJsonValue, isIn: Boolean): Boolean = when (value) {
      is ExactJsonValue.Integer -> {
        if (isIn) recordIn(value.value) else recordOut(value.value)
        true
      }
      is ExactJsonValue.Arr -> {
        var ok = true
        for (item in value.items) {
          if (item is ExactJsonValue.Integer) {
            if (isIn) recordIn(item.value) else recordOut(item.value)
          } else {
            ok = false
            break
          }
        }
        ok
      }
      else -> false
    }

    fun consumeEntryObject(dict: Map<String, ExactJsonValue>): Boolean {
      val inVal = dict["in"] ?: dict["inputs"]
      val outVal = dict["out"] ?: dict["outputs"]
      if (inVal != null && outVal != null) {
        return consumeSide(inVal, isIn = true) && consumeSide(outVal, isIn = false)
      }
      if (inVal != null) return consumeSide(inVal, isIn = true)
      if (outVal != null) return consumeSide(outVal, isIn = false)
      val deltaVal = dict["delta"] ?: dict["amount"] ?: dict["value"]
      if (deltaVal is ExactJsonValue.Integer) {
        recordSignedDelta(deltaVal.value)
        return true
      }
      return false
    }

    fun consumeArray(items: List<ExactJsonValue>): Boolean {
      if (items.isEmpty()) return false
      for (item in items) {
        when (item) {
          is ExactJsonValue.Integer -> recordSignedDelta(item.value)
          is ExactJsonValue.Obj -> if (!consumeEntryObject(item.fields)) return false
          else -> return false
        }
      }
      return true
    }

    var parsedOk = false
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      val trimmedBytes = trimmed.toByteArray(Charsets.UTF_8)
      val parser = ExactJsonParser(trimmedBytes)
      val root = parser.parseValue()
      if (root != null) {
        parser.skipWhitespace()
        if (parser.index == trimmedBytes.size) {
          parsedOk = when (root) {
            is ExactJsonValue.Arr -> consumeArray(root.items)
            is ExactJsonValue.Obj -> {
              val deltas = root.fields["deltas"]
              val entries = root.fields["entries"]
              when {
                deltas is ExactJsonValue.Arr -> consumeArray(deltas.items)
                entries is ExactJsonValue.Arr -> consumeArray(entries.items)
                else -> consumeEntryObject(root.fields)
              }
            }
            else -> false
          }
        }
      }
    } else {
      val tokens = trimmed.split(Regex("[\\s,;]+")).filter { it.isNotEmpty() }
      if (tokens.isNotEmpty()) {
        parsedOk = true
        for (token in tokens) {
          when {
            token.startsWith("in:") || token.startsWith("in=") -> {
              val v = token.substring(3).toLongOrNull()
              if (v == null) { parsedOk = false; break }
              recordIn(v)
            }
            token.startsWith("out:") || token.startsWith("out=") -> {
              val v = token.substring(4).toLongOrNull()
              if (v == null) { parsedOk = false; break }
              recordOut(v)
            }
            else -> {
              val v = token.toLongOrNull()
              if (v == null) { parsedOk = false; break }
              recordSignedDelta(v)
            }
          }
        }
      }
    }

    val fuel = byteCount.toLong() + count.toLong() * 4L

    if (overflowed) {
      return CoreRunResult(
        exitCode = 1,
        trapKind = "overflow",
        fuelUsed = fuel,
        stdout = "{\"conserved\":false,\"reason\":\"integer_overflow\",\"count\":$count,\"totalIn\":0,\"totalOut\":0,\"net\":0}",
      )
    }

    if (!parsedOk || count == 0) {
      return CoreRunResult(
        exitCode = 1,
        trapKind = "invalid_input",
        fuelUsed = fuel,
        stdout = "{\"conserved\":false,\"reason\":\"invalid_input\",\"count\":0,\"totalIn\":0,\"totalOut\":0,\"net\":0}",
      )
    }

    val conserved = (net == 0L)
    val stdout = "{" +
      "\"conserved\":${if (conserved) "true" else "false"}," +
      "\"count\":$count," +
      "\"totalIn\":$totalIn," +
      "\"totalOut\":$totalOut," +
      "\"net\":$net" +
      "}"

    return CoreRunResult(
      exitCode = if (conserved) 0 else 1,
      trapKind = "none",
      fuelUsed = fuel,
      stdout = stdout,
    )
  }

  // MARK: - Core 4: Unified Diff Hunk Offsets Verifier

  private fun runDiffHunkOffsets(payload: String, byteCount: Int): CoreRunResult {
    data class HunkMismatch(
      val hunkIndex: Int,
      val headerLine: Int,
      val expectedOld: Int,
      val actualOld: Int,
      val expectedNew: Int,
      val actualNew: Int,
      val reason: String,
    )

    class ActiveHunk(
      val index: Int,
      val headerLine: Int,
      val expectedOld: Int,
      val expectedNew: Int,
      var actualOld: Int = 0,
      var actualNew: Int = 0,
      var invalidLine: Boolean = false,
    )

    val rawLines = payload.split('\n').map { line ->
      if (line.endsWith('\r')) line.dropLast(1) else line
    }.toMutableList()
    if (payload.endsWith('\n') && rawLines.isNotEmpty() && rawLines.last().isEmpty()) {
      rawLines.removeAt(rawLines.size - 1)
    }

    fun isAsciiDigits(s: String): Boolean =
      s.isNotEmpty() && s.all { it in '0'..'9' }

    fun parseRangeSpec(s: String, prefix: Char): Pair<Int, Int>? {
      if (s.isEmpty() || s[0] != prefix) return null
      val body = s.substring(1)
      val commaIdx = body.indexOf(',')
      return if (commaIdx >= 0) {
        val startStr = body.substring(0, commaIdx)
        val countStr = body.substring(commaIdx + 1)
        if (!isAsciiDigits(startStr) || !isAsciiDigits(countStr)) return null
        val start = startStr.toIntOrNull() ?: return null
        val count = countStr.toIntOrNull() ?: return null
        Pair(start, count)
      } else {
        if (!isAsciiDigits(body)) return null
        val start = body.toIntOrNull() ?: return null
        Pair(start, 1)
      }
    }

    fun parseHunkHeader(line: String): Pair<Int, Int>? {
      if (!line.startsWith("@@ ")) return null
      val rest = line.substring(3)
      val endIdx = rest.indexOf(" @@")
      if (endIdx < 0) return null
      val parts = rest.substring(0, endIdx).split(' ').filter { it.isNotEmpty() }
      if (parts.size != 2) return null
      val oldSpec = parseRangeSpec(parts[0], '-') ?: return null
      val newSpec = parseRangeSpec(parts[1], '+') ?: return null
      return Pair(oldSpec.second, newSpec.second)
    }

    var hunkCount = 0
    val mismatches = ArrayList<HunkMismatch>()
    var current: ActiveHunk? = null

    fun finalizeCurrent() {
      val h = current ?: return
      if (h.invalidLine) {
        mismatches.add(
          HunkMismatch(
            hunkIndex = h.index,
            headerLine = h.headerLine,
            expectedOld = h.expectedOld,
            actualOld = h.actualOld,
            expectedNew = h.expectedNew,
            actualNew = h.actualNew,
            reason = "invalid_hunk_line",
          )
        )
      } else if (h.actualOld != h.expectedOld || h.actualNew != h.expectedNew) {
        mismatches.add(
          HunkMismatch(
            hunkIndex = h.index,
            headerLine = h.headerLine,
            expectedOld = h.expectedOld,
            actualOld = h.actualOld,
            expectedNew = h.expectedNew,
            actualNew = h.actualNew,
            reason = "count_mismatch",
          )
        )
      }
      current = null
    }

    for ((idx, line) in rawLines.withIndex()) {
      val lineNum = idx + 1

      if (line.startsWith("@@ ")) {
        finalizeCurrent()
        val parsed = parseHunkHeader(line)
        if (parsed != null) {
          current = ActiveHunk(
            index = hunkCount,
            headerLine = lineNum,
            expectedOld = parsed.first,
            expectedNew = parsed.second,
          )
          hunkCount += 1
        } else {
          mismatches.add(
            HunkMismatch(
              hunkIndex = hunkCount,
              headerLine = lineNum,
              expectedOld = 0,
              actualOld = 0,
              expectedNew = 0,
              actualNew = 0,
              reason = "malformed_hunk_header",
            )
          )
          hunkCount += 1
        }
        continue
      }

      if (line.startsWith("diff --git ")) {
        finalizeCurrent()
        continue
      }

      val h = current
      if (h != null) {
        if (line.startsWith("--- ") &&
          h.actualOld >= h.expectedOld && h.actualNew >= h.expectedNew &&
          idx + 1 < rawLines.size && rawLines[idx + 1].startsWith("+++ ")
        ) {
          finalizeCurrent()
          continue
        }

        if (line.isEmpty()) {
          if (h.actualOld == h.expectedOld && h.actualNew == h.expectedNew) {
            finalizeCurrent()
          } else {
            h.invalidLine = true
          }
          continue
        }

        when (line[0]) {
          ' ' -> {
            h.actualOld += 1
            h.actualNew += 1
          }
          '-' -> h.actualOld += 1
          '+' -> h.actualNew += 1
          '\\' -> Unit
          else -> {
            if (h.actualOld == h.expectedOld && h.actualNew == h.expectedNew) {
              finalizeCurrent()
            } else {
              h.invalidLine = true
            }
          }
        }
      }
    }

    finalizeCurrent()

    val fuel = byteCount.toLong() + hunkCount.toLong() * 8L

    if (hunkCount == 0) {
      return CoreRunResult(
        exitCode = 1,
        trapKind = "none",
        fuelUsed = fuel,
        stdout = "{\"valid\":false,\"reason\":\"no_hunks_found\",\"hunkCount\":0,\"mismatchCount\":0,\"mismatches\":[]}",
      )
    }

    val valid = mismatches.isEmpty()
    val encodedMismatches = mismatches.take(64).joinToString(",") { m ->
      "{" +
        "\"hunkIndex\":${m.hunkIndex}," +
        "\"headerLine\":${m.headerLine}," +
        "\"expectedOld\":${m.expectedOld}," +
        "\"actualOld\":${m.actualOld}," +
        "\"expectedNew\":${m.expectedNew}," +
        "\"actualNew\":${m.actualNew}," +
        "\"reason\":${jsonString(m.reason)}" +
        "}"
    }

    val stdout = "{" +
      "\"valid\":${if (valid) "true" else "false"}," +
      "\"hunkCount\":$hunkCount," +
      "\"mismatchCount\":${mismatches.size}," +
      "\"mismatches\":[$encodedMismatches]" +
      "}"

    return CoreRunResult(
      exitCode = if (valid) 0 else 1,
      trapKind = "none",
      fuelUsed = fuel,
      stdout = stdout,
    )
  }

  // MARK: - Companion & Deterministic Helpers

  companion object : HybridPsiFenixSpec.Companion {
    private const val STATUS_KIND = "psi.fenix.status"
    private const val RECEIPT_KIND = "psi.fenix.exec-receipt"
    private const val CARTRIDGE_KIND = "psi.fenix.cartridge"
    private const val TIER_NAME = "tier0a-native"
    private const val MAX_CARTRIDGE_BYTES = 64L * 1024L * 1024L
    private const val MAX_FUEL_LIMIT = 2_000_000L

    private val PMW1_MAGIC = byteArrayOf(0x50, 0x4D, 0x57, 0x31)
    private val WASM_MAGIC = byteArrayOf(0x00, 0x61, 0x73, 0x6D)

    private const val BUILTIN_CORE_AST_DELIM = "oa.wasm.ast-delim-balance.v1"
    private const val BUILTIN_CORE_SECRET_LUHN = "oa.wasm.secret-entropy-luhn.v1"
    private const val BUILTIN_CORE_CONSERVATION = "oa.wasm.conservation-check.v1"
    private const val BUILTIN_CORE_DIFF_HUNK = "oa.wasm.diff-hunk-offsets.v1"

    private val BUILTIN_CORES = listOf(
      BuiltinCoreDescriptor(
        coreId = BUILTIN_CORE_AST_DELIM,
        alias = "psi-core:ast-delim-balance",
        name = "AST Delimiter Balance",
      ),
      BuiltinCoreDescriptor(
        coreId = BUILTIN_CORE_SECRET_LUHN,
        alias = "psi-core:secret-entropy-luhn",
        name = "Secret Entropy & Luhn Scanner",
      ),
      BuiltinCoreDescriptor(
        coreId = BUILTIN_CORE_CONSERVATION,
        alias = "psi-core:conservation-check",
        name = "Conservation Check",
      ),
      BuiltinCoreDescriptor(
        coreId = BUILTIN_CORE_DIFF_HUNK,
        alias = "psi-core:diff-hunk-offsets",
        name = "Unified Diff Hunk Offsets",
      ),
    )

    private val HEX_CHARS = charArrayOf(
      '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f',
    )

    override fun constructor() = HybridPsiFenix()

    private fun resolveCoreId(raw: String): String? {
      for (core in BUILTIN_CORES) {
        if (raw == core.coreId || raw == core.alias) {
          return core.coreId
        }
      }
      return null
    }

    private fun isSafeRemovableCartridgeId(cartridgeId: String): Boolean {
      if (cartridgeId.isEmpty() || cartridgeId.length > 64) return false
      if (resolveCoreId(cartridgeId) != null) return false
      if (cartridgeId == "." || cartridgeId == ".." || cartridgeId.contains("..")) return false
      for (ch in cartridgeId) {
        val c = ch.code
        val ok = (c in 0x30..0x39) || (c in 0x41..0x5A) || (c in 0x61..0x7A) || c == 0x2D || c == 0x5F
        if (!ok) return false
      }
      return true
    }

    private fun matchesMagic(data: ByteArray, magic: ByteArray): Boolean {
      if (data.size < magic.size) return false
      for (i in magic.indices) {
        if (data[i] != magic[i]) return false
      }
      return true
    }

    private fun sha256Hex(bytes: ByteArray): String {
      val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
      val out = CharArray(digest.size * 2)
      for (i in digest.indices) {
        val v = digest[i].toInt() and 0xFF
        out[i * 2] = HEX_CHARS[v ushr 4]
        out[i * 2 + 1] = HEX_CHARS[v and 0x0F]
      }
      return String(out)
    }

    private fun formatFixed3(value: Double): String {
      val scaled = (value * 1000.0).roundToLong()
      val neg = scaled < 0L
      val absScaled = if (neg) {
        if (scaled == Long.MIN_VALUE) Long.MAX_VALUE else -scaled
      } else {
        scaled
      }
      val whole = absScaled / 1000L
      val frac = absScaled % 1000L
      val fracStr = when {
        frac < 10L -> "00$frac"
        frac < 100L -> "0$frac"
        else -> "$frac"
      }
      return "${if (neg) "-" else ""}$whole.$fracStr"
    }

    private fun jsonString(s: String): String {
      val out = StringBuilder(s.length + 2)
      out.append('"')
      for (ch in s) {
        when (ch) {
          '"' -> out.append("\\\"")
          '\\' -> out.append("\\\\")
          '\b' -> out.append("\\b")
          '\u000C' -> out.append("\\f")
          '\n' -> out.append("\\n")
          '\r' -> out.append("\\r")
          '\t' -> out.append("\\t")
          else -> {
            val code = ch.code
            if (code < 0x20) {
              val hex = code.toString(16)
              out.append("\\u")
              repeat((4 - hex.length).coerceAtLeast(0)) { out.append('0') }
              out.append(hex)
            } else {
              out.append(ch)
            }
          }
        }
      }
      out.append('"')
      return out.toString()
    }
  }
}
