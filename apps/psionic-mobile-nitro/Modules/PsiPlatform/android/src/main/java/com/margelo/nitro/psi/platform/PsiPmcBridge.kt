package com.margelo.nitro.psi.platform

import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * JNI bindings to `#authority` Coax C11 (`coax/generated/psionic_mobile_core.c`) compiled
 * directly into the Nitro native runtime library (`libNitroUIRuntime.so` / `PsiPlatform`).
 * Strings cross JNI as exact UTF-8 byte slices so null bytes, ASCII controls, and 3/4-byte
 * UTF-8 Bidi sequences match Coax byte-for-byte.
 */
object PsiPmcBridge {
  val nativeLoaded: Boolean = try {
    System.loadLibrary("NitroUIRuntime")
    true
  } catch (_: UnsatisfiedLinkError) {
    try {
      System.loadLibrary("PsiPlatform")
      true
    } catch (_: UnsatisfiedLinkError) {
      false
    }
  }

  @JvmStatic
  private external fun nativeLabelIsClean(labelUtf8: ByteArray): Boolean

  @JvmStatic
  private external fun nativeAdmitCandidateUrl(urlUtf8: ByteArray): Boolean

  @JvmStatic
  private external fun nativeShouldReplaceWinner(
    hasCurrent: Boolean,
    curRttMs: Long,
    candAuthed: Boolean,
    candServerMatch: Boolean,
    candRttMs: Long,
  ): Boolean

  @JvmStatic
  private external fun nativeCanInlineApprove(
    isTruncated: Boolean,
    hasApprovalId: Boolean,
  ): Boolean

  @JvmStatic
  private external fun nativeVerifyHostProof(
    routeIsRemote: Boolean,
    hasPinnedKey: Boolean,
    pinnedPk32: ByteArray,
    msgBytes: ByteArray,
    sig64: ByteArray,
    serverIdMatch: Boolean,
    proofAgeSec: Long,
  ): Boolean

  @JvmStatic
  private external fun nativeFuzzyScore(
    candidateUtf8: ByteArray,
    queryUtf8: ByteArray,
  ): Long

  fun labelIsClean(label: String): Boolean =
    if (nativeLoaded) {
      nativeLabelIsClean(label.toByteArray(Charsets.UTF_8))
    } else {
      JvmFallback.labelIsClean(label.toByteArray(Charsets.UTF_8))
    }

  fun admitCandidateUrl(url: String): Boolean =
    if (nativeLoaded) {
      nativeAdmitCandidateUrl(url.toByteArray(Charsets.UTF_8))
    } else {
      JvmFallback.admitCandidateUrl(url)
    }

  fun shouldReplaceWinner(
    hasCurrent: Boolean,
    curRttMs: Long,
    candAuthed: Boolean,
    candServerMatch: Boolean,
    candRttMs: Long,
  ): Boolean =
    if (nativeLoaded) {
      nativeShouldReplaceWinner(
        hasCurrent = hasCurrent,
        curRttMs = curRttMs,
        candAuthed = candAuthed,
        candServerMatch = candServerMatch,
        candRttMs = candRttMs,
      )
    } else {
      candAuthed && candServerMatch && candRttMs in 0L..3500L && (!hasCurrent || candRttMs < curRttMs)
    }

  fun canInlineApprove(isTruncated: Boolean, hasApprovalId: Boolean): Boolean =
    if (nativeLoaded) {
      nativeCanInlineApprove(isTruncated, hasApprovalId)
    } else {
      !isTruncated && hasApprovalId
    }

  fun verifyHostProof(
    routeIsRemote: Boolean,
    hasPinnedKey: Boolean,
    pinnedPk32: ByteArray,
    msgBytes: ByteArray,
    sig64: ByteArray,
    serverIdMatch: Boolean,
    proofAgeSec: Long,
  ): Boolean =
    if (nativeLoaded) {
      nativeVerifyHostProof(
        routeIsRemote = routeIsRemote,
        hasPinnedKey = hasPinnedKey,
        pinnedPk32 = pinnedPk32,
        msgBytes = msgBytes,
        sig64 = sig64,
        serverIdMatch = serverIdMatch,
        proofAgeSec = proofAgeSec,
      )
    } else {
      JvmFallback.verifyHostProof(
        routeIsRemote = routeIsRemote,
        hasPinnedKey = hasPinnedKey,
        pinnedPk32 = pinnedPk32,
        msgBytes = msgBytes,
        sig64 = sig64,
        serverIdMatch = serverIdMatch,
        proofAgeSec = proofAgeSec,
      )
    }

  fun fuzzyScore(candidate: String, query: String): Long =
    if (nativeLoaded) {
      nativeFuzzyScore(
        candidate.toByteArray(Charsets.UTF_8),
        query.toByteArray(Charsets.UTF_8),
      )
    } else {
      JvmFallback.fuzzyScore(candidate, query)
    }

  /** Deterministic fallback used only in headless JVM/Robolectric unit tests where no `.so` loads. */
  private object JvmFallback {
    private val ED25519_SPKI_PREFIX = byteArrayOf(
      0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00,
    )

    fun labelIsClean(bytes: ByteArray): Boolean {
      if (bytes.isEmpty() || bytes.size > 256) return false
      var i = 0
      while (i < bytes.size) {
        val b = bytes[i].toInt() and 0xFF
        if (b < 0x20 || b == 0x7F) return false
        if (b == 0xC2 && i + 1 < bytes.size) {
          val b1 = bytes[i + 1].toInt() and 0xFF
          if (b1 in 0x80..0x9F) return false
        }
        if (b == 0xD8 && i + 1 < bytes.size && (bytes[i + 1].toInt() and 0xFF) == 0x9C) {
          return false
        }
        if (b == 0xE2 && i + 2 < bytes.size && (bytes[i + 1].toInt() and 0xFF) == 0x80) {
          val b2 = bytes[i + 2].toInt() and 0xFF
          if (b2 == 0x8E || b2 == 0x8F || b2 in 0xAA..0xAE) return false
        }
        if (b == 0xE2 && i + 2 < bytes.size && (bytes[i + 1].toInt() and 0xFF) == 0x81) {
          val b2 = bytes[i + 2].toInt() and 0xFF
          if (b2 in 0xA6..0xA9) return false
        }
        i += 1
      }
      return true
    }

    fun admitCandidateUrl(url: String): Boolean {
      val bytes = url.toByteArray(Charsets.UTF_8)
      if (bytes.size < 10 || bytes.size > 256) return false
      for (byte in bytes) {
        val b = byte.toInt() and 0xFF
        if (b <= 0x20 || b >= 0x7F) return false
        if (b == '@'.code || b == '\\'.code || b == '?'.code || b == '#'.code) return false
      }
      val rest = when {
        url.startsWith("http://") -> url.substring(7)
        url.startsWith("https://") -> url.substring(8)
        else -> return false
      }
      if (rest.isEmpty() || rest.contains('/')) return false
      return true
    }

    fun verifyHostProof(
      routeIsRemote: Boolean,
      hasPinnedKey: Boolean,
      pinnedPk32: ByteArray,
      msgBytes: ByteArray,
      sig64: ByteArray,
      serverIdMatch: Boolean,
      proofAgeSec: Long,
    ): Boolean {
      if (!serverIdMatch) return false
      if (!routeIsRemote && !hasPinnedKey) return true
      if (!hasPinnedKey) return false
      if (pinnedPk32.size != 32 || sig64.size != 64 || msgBytes.isEmpty()) return false
      if (proofAgeSec < -30L || proofAgeSec > 120L) return false
      return try {
        val spki = ByteArray(ED25519_SPKI_PREFIX.size + 32)
        System.arraycopy(ED25519_SPKI_PREFIX, 0, spki, 0, ED25519_SPKI_PREFIX.size)
        System.arraycopy(pinnedPk32, 0, spki, ED25519_SPKI_PREFIX.size, 32)
        val pub = KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(spki))
        val verifier = Signature.getInstance("Ed25519")
        verifier.initVerify(pub)
        verifier.update(msgBytes)
        verifier.verify(sig64)
      } catch (_: Exception) {
        false
      }
    }

    fun fuzzyScore(candidate: String, query: String): Long {
      if (query.isEmpty()) return 0L
      val cLower = candidate.lowercase()
      val qLower = query.lowercase()
      var score = 0L
      var ci = 0
      var prevMatch = -2
      for (qi in qLower.indices) {
        val target = qLower[qi]
        var found = -1
        while (ci < cLower.length) {
          if (cLower[ci] == target) {
            found = ci
            ci += 1
            break
          }
          ci += 1
        }
        if (found < 0) return -1L
        score += 10L
        if (found == prevMatch + 1) score += 15L
        if (found == 0 || cLower[found - 1] in charArrayOf('/', '-', '_', '.', ' ')) score += 12L
        prevMatch = found
      }
      return score
    }
  }
}
