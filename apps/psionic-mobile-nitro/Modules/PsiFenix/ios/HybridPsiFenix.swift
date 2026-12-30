internal import CryptoKit
internal import Foundation
internal import NitroModules

final class HybridPsiFenix: HybridPsiFenixSpec {
  private static let statusKind = "psi.fenix.status"
  private static let receiptKind = "psi.fenix.exec-receipt"
  private static let cartridgeKind = "psi.fenix.cartridge"
  private static let tierName = "tier0a-native"
  private static let maxCartridgeBytes = 64 * 1024 * 1024
  private static let maxFuelLimit: Int64 = 2_000_000

  private static let pmw1Magic: [UInt8] = [0x50, 0x4D, 0x57, 0x31]
  private static let wasmMagic: [UInt8] = [0x00, 0x61, 0x73, 0x6D]

  private struct BuiltinCoreDescriptor {
    let coreId: String
    let alias: String
    let name: String
  }

  private static let builtinCoreAstDelim = "oa.wasm.ast-delim-balance.v1"
  private static let builtinCoreSecretLuhn = "oa.wasm.secret-entropy-luhn.v1"
  private static let builtinCoreConservation = "oa.wasm.conservation-check.v1"
  private static let builtinCoreDiffHunk = "oa.wasm.diff-hunk-offsets.v1"

  private static let builtinCores: [BuiltinCoreDescriptor] = [
    BuiltinCoreDescriptor(
      coreId: builtinCoreAstDelim,
      alias: "psi-core:ast-delim-balance",
      name: "AST Delimiter Balance"
    ),
    BuiltinCoreDescriptor(
      coreId: builtinCoreSecretLuhn,
      alias: "psi-core:secret-entropy-luhn",
      name: "Secret Entropy & Luhn Scanner"
    ),
    BuiltinCoreDescriptor(
      coreId: builtinCoreConservation,
      alias: "psi-core:conservation-check",
      name: "Conservation Check"
    ),
    BuiltinCoreDescriptor(
      coreId: builtinCoreDiffHunk,
      alias: "psi-core:diff-hunk-offsets",
      name: "Unified Diff Hunk Offsets"
    ),
  ]

  // MARK: - HybridPsiFenixSpec

  func getStatusJson() throws -> String {
    let dirURL = Self.cartridgesDirectoryURL()
    let installed = Self.loadInstalledCartridges(in: dirURL)
    let coreList = Self.builtinCores.map { Self.jsonString($0.coreId) }.joined(separator: ",")
    return "{"
      + "\"schema\":\(Self.jsonString(Self.statusKind)),"
      + "\"tier\":\(Self.jsonString(Self.tierName)),"
      + "\"cartridgeDir\":\(Self.jsonString(dirURL.path)),"
      + "\"installedCount\":\(installed.count),"
      + "\"builtinCores\":[\(coreList)],"
      + "\"sandbox\":{\"lazyInit\":true,\"zeroNetwork\":true,\"deterministicFuel\":true}"
      + "}"
  }

  func listCartridgesJson() throws -> String {
    let dirURL = Self.cartridgesDirectoryURL()
    var entries: [String] = []
    entries.reserveCapacity(Self.builtinCores.count + 8)

    for core in Self.builtinCores {
      let coreSha = Self.sha256Hex(Data("psi.fenix.builtin:\(core.coreId):\(Self.tierName)".utf8))
      let item = "{"
        + "\"schema\":\(Self.jsonString(Self.cartridgeKind)),"
        + "\"cartridgeId\":\(Self.jsonString(core.coreId)),"
        + "\"coreId\":\(Self.jsonString(core.coreId)),"
        + "\"alias\":\(Self.jsonString(core.alias)),"
        + "\"name\":\(Self.jsonString(core.name)),"
        + "\"kind\":\"builtin_class_e\","
        + "\"builtin\":true,"
        + "\"format\":\"native\","
        + "\"sha256\":\(Self.jsonString(coreSha)),"
        + "\"sizeBytes\":0,"
        + "\"tier\":\(Self.jsonString(Self.tierName)),"
        + "\"removable\":false"
        + "}"
      entries.append(item)
    }

    for record in Self.loadInstalledCartridges(in: dirURL) {
      entries.append(Self.encodeInstalledRecord(record))
    }

    return "[\(entries.joined(separator: ","))]"
  }

  func runBuiltinCoreJson(coreId: String, payload: String) throws -> any Promise<String> {
    return .async {
      guard let canonicalId = Self.resolveCoreId(coreId) else {
        throw RuntimeError("Unknown Class-E core: \(coreId)")
      }
      return Self.executeBuiltinCore(coreId: canonicalId, payload: payload)
    }
  }

  func installCartridgeFromPathJson(filePath: String) throws -> any Promise<String> {
    return .async {
      try Self.installCartridge(from: filePath)
    }
  }

  func removeCartridge(cartridgeId: String) throws -> Bool {
    guard Self.isSafeRemovableCartridgeId(cartridgeId) else {
      return false
    }

    let fm = FileManager.default
    let dirURL = Self.cartridgesDirectoryURL()
    guard fm.fileExists(atPath: dirURL.path) else {
      return false
    }

    let canonicalDir = dirURL.standardizedFileURL.resolvingSymlinksInPath()
    let dirPrefix = canonicalDir.path.hasSuffix("/") ? canonicalDir.path : canonicalDir.path + "/"
    let candidates = ["\(cartridgeId).pmw1", "\(cartridgeId).wasm", "\(cartridgeId).json"]
    var removedAny = false

    for fileName in candidates {
      let target = canonicalDir.appendingPathComponent(fileName, isDirectory: false)
      let resolved = target.standardizedFileURL.resolvingSymlinksInPath()
      guard resolved.path.hasPrefix(dirPrefix) else {
        return false
      }
      if fm.fileExists(atPath: resolved.path) {
        try fm.removeItem(at: resolved)
        removedAny = true
      }
    }

    return removedAny
  }

  // MARK: - Durable Cartridge Storage

  private struct InstalledCartridgeRecord {
    let cartridgeId: String
    let name: String
    let kind: String
    let format: String
    let sha256: String
    let sizeBytes: Int64
    let fileName: String
    let storedPath: String
    let installedAtMs: Int64
  }

  private static func cartridgesDirectoryURL() -> URL {
    let fm = FileManager.default
    let docs =
      fm.urls(for: .documentDirectory, in: .userDomainMask).first
      ?? URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
        .appendingPathComponent("Documents", isDirectory: true)
    return docs
      .appendingPathComponent("fenix", isDirectory: true)
      .appendingPathComponent("cartridges", isDirectory: true)
  }

  private static func ensureCartridgesDirectory(_ dirURL: URL) throws {
    let fm = FileManager.default
    let attrs: [FileAttributeKey: Any] = [
      .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication
    ]
    if !fm.fileExists(atPath: dirURL.path) {
      try fm.createDirectory(at: dirURL, withIntermediateDirectories: true, attributes: attrs)
    }
    try? fm.setAttributes(attrs, ofItemAtPath: dirURL.path)
  }

  private static func applyFileProtection(at url: URL) {
    try? FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
      ofItemAtPath: url.path
    )
  }

  private static func installCartridge(from rawFilePath: String) throws -> String {
    let trimmed = rawFilePath.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      throw RuntimeError("Cartridge file path is empty")
    }

    let sourceURL: URL
    if trimmed.hasPrefix("file://"), let parsed = URL(string: trimmed), parsed.isFileURL {
      sourceURL = parsed
    } else {
      sourceURL = URL(fileURLWithPath: trimmed)
    }

    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: sourceURL.path, isDirectory: &isDir), !isDir.boolValue else {
      throw RuntimeError("Cartridge file not found at \(sourceURL.path)")
    }

    let attrs = try fm.attributesOfItem(atPath: sourceURL.path)
    let fileSize = (attrs[.size] as? NSNumber)?.int64Value ?? 0
    guard fileSize >= 4 else {
      throw RuntimeError("Cartridge file is too small (\(fileSize) bytes)")
    }
    guard fileSize <= Int64(maxCartridgeBytes) else {
      throw RuntimeError("Cartridge file exceeds maximum size (\(maxCartridgeBytes) bytes)")
    }

    let data = try Data(contentsOf: sourceURL, options: .mappedIfSafe)
    guard data.count >= 4 else {
      throw RuntimeError("Cartridge file is too small")
    }

    let header = [data[0], data[1], data[2], data[3]]
    let format: String
    let ext: String
    let kind: String
    if header == pmw1Magic {
      format = "pmw1"
      ext = "pmw1"
      kind = "installed_pmw1"
    } else if header == wasmMagic {
      format = "wasm"
      ext = "wasm"
      kind = "installed_wasm"
    } else {
      throw RuntimeError("Invalid cartridge header: expected PMW1 or \\0asm magic bytes")
    }

    let sha256 = sha256Hex(data)
    let sha16 = String(sha256.prefix(16))
    let dirURL = cartridgesDirectoryURL()
    try ensureCartridgesDirectory(dirURL)

    let fileName = "\(sha16).\(ext)"
    let destURL = dirURL.appendingPathComponent(fileName, isDirectory: false)
    let sidecarURL = dirURL.appendingPathComponent("\(sha16).json", isDirectory: false)

    try data.write(to: destURL, options: .atomic)
    applyFileProtection(at: destURL)

    let nowMs = Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
    let sourceName = sourceURL.lastPathComponent.isEmpty ? fileName : sourceURL.lastPathComponent
    let record = InstalledCartridgeRecord(
      cartridgeId: sha16,
      name: sourceName,
      kind: kind,
      format: format,
      sha256: sha256,
      sizeBytes: Int64(data.count),
      fileName: fileName,
      storedPath: destURL.path,
      installedAtMs: nowMs
    )

    let recordJson = encodeInstalledRecord(record)
    try Data(recordJson.utf8).write(to: sidecarURL, options: .atomic)
    applyFileProtection(at: sidecarURL)
    return recordJson
  }

  private static func loadInstalledCartridges(in dirURL: URL) -> [InstalledCartridgeRecord] {
    let fm = FileManager.default
    guard fm.fileExists(atPath: dirURL.path),
      let entries = try? fm.contentsOfDirectory(atPath: dirURL.path)
    else {
      return []
    }

    var byId: [String: InstalledCartridgeRecord] = [:]

    for entry in entries.sorted() where entry.hasSuffix(".json") {
      let sidecarURL = dirURL.appendingPathComponent(entry, isDirectory: false)
      guard let data = try? Data(contentsOf: sidecarURL),
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let cartridgeId = obj["cartridgeId"] as? String,
        isSafeRemovableCartridgeId(cartridgeId),
        let fileName = obj["fileName"] as? String,
        !fileName.contains("/"), !fileName.contains("\\"), !fileName.contains("..")
      else {
        continue
      }
      let binURL = dirURL.appendingPathComponent(fileName, isDirectory: false)
      guard fm.fileExists(atPath: binURL.path) else { continue }
      let format = (obj["format"] as? String) ?? (fileName.hasSuffix(".pmw1") ? "pmw1" : "wasm")
      let kind =
        (obj["kind"] as? String) ?? (format == "pmw1" ? "installed_pmw1" : "installed_wasm")
      let name = (obj["name"] as? String) ?? fileName
      let sha256 = (obj["sha256"] as? String) ?? ""
      let sizeBytes = (obj["sizeBytes"] as? NSNumber)?.int64Value ?? 0
      let installedAtMs = (obj["installedAtMs"] as? NSNumber)?.int64Value ?? 0
      byId[cartridgeId] = InstalledCartridgeRecord(
        cartridgeId: cartridgeId,
        name: name,
        kind: kind,
        format: format,
        sha256: sha256,
        sizeBytes: sizeBytes,
        fileName: fileName,
        storedPath: binURL.path,
        installedAtMs: installedAtMs
      )
    }

    for entry in entries.sorted() where entry.hasSuffix(".pmw1") || entry.hasSuffix(".wasm") {
      let ext = entry.hasSuffix(".pmw1") ? "pmw1" : "wasm"
      let cartridgeId = String(entry.dropLast(ext.count + 1))
      guard isSafeRemovableCartridgeId(cartridgeId), byId[cartridgeId] == nil else { continue }
      let binURL = dirURL.appendingPathComponent(entry, isDirectory: false)
      guard let data = try? Data(contentsOf: binURL, options: .mappedIfSafe) else { continue }
      byId[cartridgeId] = InstalledCartridgeRecord(
        cartridgeId: cartridgeId,
        name: entry,
        kind: ext == "pmw1" ? "installed_pmw1" : "installed_wasm",
        format: ext,
        sha256: sha256Hex(data),
        sizeBytes: Int64(data.count),
        fileName: entry,
        storedPath: binURL.path,
        installedAtMs: 0
      )
    }

    return byId.values.sorted { $0.cartridgeId < $1.cartridgeId }
  }

  private static func encodeInstalledRecord(_ r: InstalledCartridgeRecord) -> String {
    return "{"
      + "\"ok\":true,"
      + "\"schema\":\(jsonString(cartridgeKind)),"
      + "\"cartridgeId\":\(jsonString(r.cartridgeId)),"
      + "\"name\":\(jsonString(r.name)),"
      + "\"kind\":\(jsonString(r.kind)),"
      + "\"builtin\":false,"
      + "\"format\":\(jsonString(r.format)),"
      + "\"sha256\":\(jsonString(r.sha256)),"
      + "\"sizeBytes\":\(r.sizeBytes),"
      + "\"fileName\":\(jsonString(r.fileName)),"
      + "\"path\":\(jsonString(r.storedPath)),"
      + "\"storedPath\":\(jsonString(r.storedPath)),"
      + "\"installedAtMs\":\(r.installedAtMs),"
      + "\"tier\":\(jsonString(tierName)),"
      + "\"removable\":true"
      + "}"
  }

  private static func isSafeRemovableCartridgeId(_ cartridgeId: String) -> Bool {
    guard !cartridgeId.isEmpty, cartridgeId.count <= 64 else { return false }
    if resolveCoreId(cartridgeId) != nil { return false }
    if cartridgeId == "." || cartridgeId == ".." || cartridgeId.contains("..") { return false }
    for scalar in cartridgeId.unicodeScalars {
      let v = scalar.value
      let ok =
        (v >= 0x30 && v <= 0x39)
        || (v >= 0x41 && v <= 0x5A)
        || (v >= 0x61 && v <= 0x7A)
        || v == 0x2D
        || v == 0x5F
      if !ok { return false }
    }
    return true
  }

  private static func resolveCoreId(_ raw: String) -> String? {
    for core in builtinCores {
      if raw == core.coreId || raw == core.alias {
        return core.coreId
      }
    }
    return nil
  }

  // MARK: - Class-E Core Dispatcher & ExecReceiptV1

  private struct CoreRunResult {
    let exitCode: Int32
    let trapKind: String
    let fuelUsed: Int64
    let stdout: String
  }

  private static func executeBuiltinCore(coreId: String, payload: String) -> String {
    let start = ContinuousClock.now
    let payloadBytes = Array(payload.utf8)
    let callPayloadSha256 = sha256Hex(Data(payloadBytes))

    let run: CoreRunResult
    if Int64(payloadBytes.count) > maxFuelLimit {
      run = CoreRunResult(
        exitCode: 1,
        trapKind: "fuel_exhausted",
        fuelUsed: maxFuelLimit,
        stdout: "{\"error\":\"fuel_exhausted\",\"maxFuel\":\(maxFuelLimit)}"
      )
    } else {
      switch coreId {
      case builtinCoreAstDelim:
        run = runAstDelimBalance(bytes: payloadBytes)
      case builtinCoreSecretLuhn:
        run = runSecretEntropyLuhn(bytes: payloadBytes)
      case builtinCoreConservation:
        run = runConservationCheck(payload: payload, byteCount: payloadBytes.count)
      case builtinCoreDiffHunk:
        run = runDiffHunkOffsets(payload: payload, byteCount: payloadBytes.count)
      default:
        run = CoreRunResult(
          exitCode: 127,
          trapKind: "unknown_core",
          fuelUsed: 0,
          stdout: "{\"error\":\"unknown_core\"}"
        )
      }
    }

    let elapsed = start.duration(to: .now)
    let execMs =
      max(
        0.0,
        Double(elapsed.components.seconds) * 1000.0
          + Double(elapsed.components.attoseconds) / 1e15
      )

    let stdoutSha256 = sha256Hex(Data(run.stdout.utf8))
    let commitTranscript =
      "\(receiptKind)|\(tierName)|\(coreId)|\(callPayloadSha256)|\(run.exitCode)|\(run.trapKind)|\(run.fuelUsed)|\(stdoutSha256)"
    let vmCommitSha256 = sha256Hex(Data(commitTranscript.utf8))
    let ok = (run.exitCode == 0 && run.trapKind == "none")

    let receiptJson = "{"
      + "\"schema\":\(jsonString(receiptKind)),"
      + "\"tier\":\(jsonString(tierName)),"
      + "\"coreId\":\(jsonString(coreId)),"
      + "\"callPayloadSha256\":\(jsonString(callPayloadSha256)),"
      + "\"inputSha256\":\(jsonString(callPayloadSha256)),"
      + "\"stdoutSha256\":\(jsonString(stdoutSha256)),"
      + "\"vmCommitSha256\":\(jsonString(vmCommitSha256)),"
      + "\"exitCode\":\(run.exitCode),"
      + "\"trapKind\":\(jsonString(run.trapKind)),"
      + "\"fuelUsed\":\(run.fuelUsed),"
      + "\"execMs\":\(formatFixed3(execMs))"
      + "}"

    return "{"
      + "\"ok\":\(ok ? "true" : "false"),"
      + "\"coreId\":\(jsonString(coreId)),"
      + "\"stdout\":\(jsonString(run.stdout)),"
      + "\"receipt\":\(receiptJson)"
      + "}"
  }

  // MARK: - Core 1: AST Delimiter Balance

  private enum LexMode {
    case normal
    case singleQuote
    case doubleQuote
    case backtick
    case lineComment
    case blockComment
  }

  private static func runAstDelimBalance(bytes: [UInt8]) -> CoreRunResult {
    struct OpenDelim {
      let byte: UInt8
      let line: Int
      let col: Int
    }

    var stack: [OpenDelim] = []
    var mode: LexMode = .normal
    var line = 1
    var col = 1
    var fuel: Int64 = 0
    var pairedCount = 0
    var i = 0
    let n = bytes.count

    func mismatchJson(
      reason: String,
      delimiter: String,
      line: Int,
      col: Int,
      expected: String = "",
      openLine: Int = 0,
      openCol: Int = 0
    ) -> String {
      return "{"
        + "\"balanced\":false,"
        + "\"reason\":\(jsonString(reason)),"
        + "\"delimiter\":\(jsonString(delimiter)),"
        + "\"line\":\(line),"
        + "\"column\":\(col),"
        + "\"expected\":\(jsonString(expected)),"
        + "\"openLine\":\(openLine),"
        + "\"openColumn\":\(openCol)"
        + "}"
    }

    func closingFor(_ open: UInt8) -> UInt8 {
      switch open {
      case 0x28: return 0x29  // ( -> )
      case 0x5B: return 0x5D  // [ -> ]
      default: return 0x7D    // { -> }
      }
    }

    func openerFor(_ close: UInt8) -> UInt8 {
      switch close {
      case 0x29: return 0x28  // ) -> (
      case 0x5D: return 0x5B  // ] -> [
      default: return 0x7B    // } -> {
      }
    }

    func asciiChar(_ b: UInt8) -> String {
      String(UnicodeScalar(b))
    }

    while i < n {
      fuel += 1
      let b = bytes[i]
      let curLine = line
      let curCol = col

      switch mode {
      case .lineComment:
        if b == 0x0A {
          mode = .normal
          line += 1
          col = 1
        } else {
          col += 1
        }
        i += 1

      case .blockComment:
        if b == 0x2A, i + 1 < n, bytes[i + 1] == 0x2F {  // */
          mode = .normal
          col += 2
          i += 2
          fuel += 1
        } else if b == 0x0A {
          line += 1
          col = 1
          i += 1
        } else {
          col += 1
          i += 1
        }

      case .singleQuote, .doubleQuote, .backtick:
        let quoteByte: UInt8 = (mode == .singleQuote) ? 0x27 : (mode == .doubleQuote ? 0x22 : 0x60)
        if b == 0x5C, i + 1 < n {  // backslash escape
          let next = bytes[i + 1]
          col += 1
          if next == 0x0A {
            line += 1
            col = 1
          } else {
            col += 1
          }
          i += 2
          fuel += 1
        } else {
          if b == quoteByte {
            mode = .normal
          }
          if b == 0x0A {
            line += 1
            col = 1
          } else {
            col += 1
          }
          i += 1
        }

      case .normal:
        if b == 0x2F, i + 1 < n {
          let next = bytes[i + 1]
          if next == 0x2F {  // //
            mode = .lineComment
            col += 2
            i += 2
            fuel += 1
            continue
          } else if next == 0x2A {  // /*
            mode = .blockComment
            col += 2
            i += 2
            fuel += 1
            continue
          }
        }

        if b == 0x22 {
          mode = .doubleQuote
        } else if b == 0x27 {
          mode = .singleQuote
        } else if b == 0x60 {
          mode = .backtick
        } else if b == 0x28 || b == 0x5B || b == 0x7B {
          stack.append(OpenDelim(byte: b, line: curLine, col: curCol))
        } else if b == 0x29 || b == 0x5D || b == 0x7D {
          let expectedOpen = openerFor(b)
          guard let top = stack.popLast() else {
            return CoreRunResult(
              exitCode: 1,
              trapKind: "none",
              fuelUsed: fuel,
              stdout: mismatchJson(
                reason: "unexpected_close",
                delimiter: asciiChar(b),
                line: curLine,
                col: curCol
              )
            )
          }
          if top.byte != expectedOpen {
            return CoreRunResult(
              exitCode: 1,
              trapKind: "none",
              fuelUsed: fuel,
              stdout: mismatchJson(
                reason: "mismatched_close",
                delimiter: asciiChar(b),
                line: curLine,
                col: curCol,
                expected: asciiChar(closingFor(top.byte)),
                openLine: top.line,
                openCol: top.col
              )
            )
          }
          pairedCount += 1
        }

        if b == 0x0A {
          line += 1
          col = 1
        } else {
          col += 1
        }
        i += 1
      }
    }

    if mode == .blockComment {
      return CoreRunResult(
        exitCode: 1,
        trapKind: "none",
        fuelUsed: fuel,
        stdout: mismatchJson(
          reason: "unterminated_comment",
          delimiter: "/*",
          line: line,
          col: col,
          expected: "*/"
        )
      )
    }

    if mode == .singleQuote || mode == .doubleQuote || mode == .backtick {
      let q = (mode == .singleQuote) ? "'" : (mode == .doubleQuote ? "\"" : "`")
      return CoreRunResult(
        exitCode: 1,
        trapKind: "none",
        fuelUsed: fuel,
        stdout: mismatchJson(
          reason: "unterminated_string",
          delimiter: q,
          line: line,
          col: col,
          expected: q
        )
      )
    }

    if let top = stack.last {
      return CoreRunResult(
        exitCode: 1,
        trapKind: "none",
        fuelUsed: fuel,
        stdout: mismatchJson(
          reason: "unclosed_open",
          delimiter: asciiChar(top.byte),
          line: top.line,
          col: top.col,
          expected: asciiChar(closingFor(top.byte)),
          openLine: top.line,
          openCol: top.col
        )
      )
    }

    return CoreRunResult(
      exitCode: 0,
      trapKind: "none",
      fuelUsed: fuel,
      stdout: "{\"balanced\":true,\"pairs\":\(pairedCount),\"bytes\":\(n)}"
    )
  }

  // MARK: - Core 2: Secret Entropy, Key Prefixes & Luhn Scanner

  private static func runSecretEntropyLuhn(bytes: [UInt8]) -> CoreRunResult {
    struct Finding {
      let kind: String
      let line: Int
      let offset: Int
      let length: Int
      let entropy: Double?
      let redacted: String
    }

    let pemMarkers = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "-----BEGIN EC PRIVATE KEY-----",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "-----BEGIN PRIVATE KEY-----",
      "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    ]

    let text = String(decoding: bytes, as: UTF8.self)
    let rawLines = text.split(separator: "\n", omittingEmptySubsequences: false)
    var findings: [Finding] = []
    var coveredSpans = Set<String>()

    func isAlnum(_ b: UInt8) -> Bool {
      (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A)
    }

    func isUpperAlnum(_ b: UInt8) -> Bool {
      (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5A)
    }

    func isTokenByte(_ b: UInt8) -> Bool {
      isAlnum(b) || b == 0x2B || b == 0x2F || b == 0x5F || b == 0x2D
    }

    func isKeyBodyByte(_ b: UInt8, allowDash: Bool) -> Bool {
      isAlnum(b) || b == 0x5F || (allowDash && b == 0x2D)
    }

    func redactToken(_ s: String) -> String {
      if s.count <= 8 { return "***" }
      return "\(s.prefix(4))...\(s.suffix(2))"
    }

    func shannonEntropy(_ slice: [UInt8]) -> Double {
      guard !slice.isEmpty else { return 0.0 }
      var freq = [Int](repeating: 0, count: 256)
      for b in slice {
        freq[Int(b)] += 1
      }
      let total = Double(slice.count)
      var h = 0.0
      for c in freq where c > 0 {
        let p = Double(c) / total
        h -= p * (Foundation.log(p) / Foundation.log(2.0))
      }
      return h
    }

    func isLuhnValid(_ digits: [UInt8]) -> Bool {
      guard digits.count >= 13 && digits.count <= 19 else { return false }
      if digits.allSatisfy({ $0 == digits[0] }) { return false }
      var sum = 0
      var doubleIt = false
      var idx = digits.count - 1
      while idx >= 0 {
        var d = Int(digits[idx] - 0x30)
        if doubleIt {
          d *= 2
          if d > 9 { d -= 9 }
        }
        sum += d
        doubleIt = !doubleIt
        idx -= 1
      }
      return (sum % 10) == 0
    }

    for (lineIdx, rawLine) in rawLines.enumerated() {
      let lineNum = lineIdx + 1
      let lineStr = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : String(rawLine)
      let lineBytes = Array(lineStr.utf8)
      let len = lineBytes.count

      // 1. PEM markers
      for marker in pemMarkers {
        if let range = lineStr.range(of: marker) {
          let offset = lineStr.utf8.distance(from: lineStr.startIndex, to: range.lowerBound)
          findings.append(
            Finding(
              kind: "pem_private_key",
              line: lineNum,
              offset: offset,
              length: marker.utf8.count,
              entropy: nil,
              redacted: "-----BEGIN...PRIVATE KEY-----"
            )
          )
        }
      }

      // 2. Prefixed secrets (AWS, OpenAI, GitHub) & High-entropy token runs
      var i = 0
      while i < len {
        if !isTokenByte(lineBytes[i]) {
          i += 1
          continue
        }
        let start = i
        while i < len && isTokenByte(lineBytes[i]) {
          i += 1
        }
        // Include trailing base64 '=' padding (up to 2 chars) without merging key=value pairs.
        var padCount = 0
        while i < len && lineBytes[i] == 0x3D && padCount < 2 {
          if i + 1 < len && isTokenByte(lineBytes[i + 1]) { break }
          i += 1
          padCount += 1
        }
        let tokenBytes = Array(lineBytes[start..<i])
        let tokenLen = tokenBytes.count
        let tokenStr = String(decoding: tokenBytes, as: UTF8.self)
        var matchedPrefix = false

        // AWS AKIA / ASIA (exact 20 uppercase alnum)
        if tokenLen == 20,
          (tokenStr.hasPrefix("AKIA") || tokenStr.hasPrefix("ASIA")),
          tokenBytes.allSatisfy(isUpperAlnum)
        {
          findings.append(
            Finding(
              kind: "aws_access_key",
              line: lineNum,
              offset: start,
              length: tokenLen,
              entropy: nil,
              redacted: redactToken(tokenStr)
            )
          )
          coveredSpans.insert("\(lineNum):\(start)")
          matchedPrefix = true
        }

        // OpenAI API keys
        if !matchedPrefix {
          let openaiPrefixes = ["sk-proj-", "sk-svcacct-", "sk-admin-", "sk-"]
          for prefix in openaiPrefixes {
            if tokenStr.hasPrefix(prefix),
              tokenLen >= prefix.utf8.count + 20,
              tokenBytes.dropFirst(prefix.utf8.count).allSatisfy({ isKeyBodyByte($0, allowDash: true) })
            {
              findings.append(
                Finding(
                  kind: "openai_api_key",
                  line: lineNum,
                  offset: start,
                  length: tokenLen,
                  entropy: nil,
                  redacted: redactToken(tokenStr)
                )
              )
              coveredSpans.insert("\(lineNum):\(start)")
              matchedPrefix = true
              break
            }
          }
        }

        // GitHub tokens
        if !matchedPrefix {
          let ghPrefixes = ["github_pat_", "ghp_", "gho_", "ghu_", "ghs_", "ghr_"]
          for prefix in ghPrefixes {
            if tokenStr.hasPrefix(prefix),
              tokenLen >= prefix.utf8.count + 20,
              tokenBytes.dropFirst(prefix.utf8.count).allSatisfy({ isKeyBodyByte($0, allowDash: false) })
            {
              findings.append(
                Finding(
                  kind: "github_token",
                  line: lineNum,
                  offset: start,
                  length: tokenLen,
                  entropy: nil,
                  redacted: redactToken(tokenStr)
                )
              )
              coveredSpans.insert("\(lineNum):\(start)")
              matchedPrefix = true
              break
            }
          }
        }

        // High-entropy token runs (Shannon entropy >= 4.2 over >= 20 chars)
        if !matchedPrefix && tokenLen >= 20 {
          let h = shannonEntropy(tokenBytes)
          if h >= 4.2 && !coveredSpans.contains("\(lineNum):\(start)") {
            findings.append(
              Finding(
                kind: "high_entropy_token",
                line: lineNum,
                offset: start,
                length: tokenLen,
                entropy: h,
                redacted: redactToken(tokenStr)
              )
            )
          }
        }
      }

      // 3. Luhn-valid 13-19 digit payment numbers (with optional single space or hyphen separators)
      var j = 0
      while j < len {
        let b = lineBytes[j]
        if b < 0x30 || b > 0x39 {
          j += 1
          continue
        }
        // Require non-alphanumeric boundary before candidate
        if j > 0 && isAlnum(lineBytes[j - 1]) {
          while j < len && isAlnum(lineBytes[j]) { j += 1 }
          continue
        }
        let start = j
        var digits: [UInt8] = []
        var lastWasSep = false
        while j < len {
          let cur = lineBytes[j]
          if cur >= 0x30 && cur <= 0x39 {
            digits.append(cur)
            lastWasSep = false
            j += 1
          } else if (cur == 0x20 || cur == 0x2D) && !lastWasSep && j + 1 < len
            && lineBytes[j + 1] >= 0x30 && lineBytes[j + 1] <= 0x39
          {
            lastWasSep = true
            j += 1
          } else {
            break
          }
        }
        let trailingAlnum = (j < len && isAlnum(lineBytes[j]))
        if !trailingAlnum && isLuhnValid(digits) {
          let last4 = String(decoding: digits.suffix(4), as: UTF8.self)
          findings.append(
            Finding(
              kind: "luhn_payment_number",
              line: lineNum,
              offset: start,
              length: j - start,
              entropy: nil,
              redacted: "****\(last4)"
            )
          )
        }
      }
    }

    findings.sort {
      if $0.line != $1.line { return $0.line < $1.line }
      if $0.offset != $1.offset { return $0.offset < $1.offset }
      return $0.kind < $1.kind
    }

    let capped = findings.prefix(64)
    let encodedFindings = capped.map { f -> String in
      var parts = [
        "\"kind\":\(jsonString(f.kind))",
        "\"line\":\(f.line)",
        "\"offset\":\(f.offset)",
        "\"length\":\(f.length)",
      ]
      if let h = f.entropy {
        parts.append("\"entropy\":\(formatFixed3(h))")
      }
      parts.append("\"redacted\":\(jsonString(f.redacted))")
      return "{\(parts.joined(separator: ","))}"
    }.joined(separator: ",")

    let clean = findings.isEmpty
    let fuel = Int64(bytes.count) + Int64(findings.count) * 16
    let stdout = "{"
      + "\"clean\":\(clean ? "true" : "false"),"
      + "\"findingCount\":\(findings.count),"
      + "\"findings\":[\(encodedFindings)]"
      + "}"

    return CoreRunResult(
      exitCode: clean ? 0 : 2,
      trapKind: "none",
      fuelUsed: fuel,
      stdout: stdout
    )
  }

  // MARK: - Core 3: Conservation Check (Exact Integer Delta Verifier)

  private enum ExactJsonValue {
    case integer(Int64)
    case array([ExactJsonValue])
    case object([String: ExactJsonValue])
    case other
  }

  private struct ExactJsonParser {
    let bytes: [UInt8]
    var index: Int = 0

    mutating func skipWhitespace() {
      while index < bytes.count {
        let b = bytes[index]
        if b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D {
          index += 1
        } else {
          break
        }
      }
    }

    mutating func parseValue() -> ExactJsonValue? {
      skipWhitespace()
      guard index < bytes.count else { return nil }
      let b = bytes[index]
      switch b {
      case 0x7B: return parseObject()
      case 0x5B: return parseArray()
      case 0x22: return parseString() != nil ? .other : nil
      case 0x74: return consumeLiteral("true") ? .other : nil
      case 0x66: return consumeLiteral("false") ? .other : nil
      case 0x6E: return consumeLiteral("null") ? .other : nil
      case 0x2D, 0x30...0x39: return parseInteger()
      default: return nil
      }
    }

    mutating func consumeLiteral(_ lit: String) -> Bool {
      let litBytes = Array(lit.utf8)
      guard index + litBytes.count <= bytes.count else { return false }
      for k in 0..<litBytes.count where bytes[index + k] != litBytes[k] { return false }
      index += litBytes.count
      return true
    }

    mutating func parseString() -> String? {
      guard index < bytes.count, bytes[index] == 0x22 else { return nil }
      index += 1
      var out: [UInt8] = []
      while index < bytes.count {
        let b = bytes[index]
        index += 1
        if b == 0x22 {
          return String(decoding: out, as: UTF8.self)
        }
        if b == 0x5C {
          guard index < bytes.count else { return nil }
          let esc = bytes[index]
          index += 1
          switch esc {
          case 0x22, 0x5C, 0x2F: out.append(esc)
          case 0x62: out.append(0x08)
          case 0x66: out.append(0x0C)
          case 0x6E: out.append(0x0A)
          case 0x72: out.append(0x0D)
          case 0x74: out.append(0x09)
          case 0x75:
            guard index + 4 <= bytes.count else { return nil }
            let hex = String(decoding: bytes[index..<(index + 4)], as: UTF8.self)
            guard let cp = UInt32(hex, radix: 16), let scalar = UnicodeScalar(cp) else { return nil }
            out.append(contentsOf: String(scalar).utf8)
            index += 4
          default: return nil
          }
        } else {
          out.append(b)
        }
      }
      return nil
    }

    mutating func parseInteger() -> ExactJsonValue? {
      let start = index
      if bytes[index] == 0x2D { index += 1 }
      guard index < bytes.count, bytes[index] >= 0x30 && bytes[index] <= 0x39 else { return nil }
      while index < bytes.count, bytes[index] >= 0x30 && bytes[index] <= 0x39 {
        index += 1
      }
      // Reject floats / scientific notation to enforce exact integer conservation.
      if index < bytes.count {
        let next = bytes[index]
        if next == 0x2E || next == 0x65 || next == 0x45 { return nil }
      }
      let token = String(decoding: bytes[start..<index], as: UTF8.self)
      guard let value = Int64(token) else { return nil }
      return .integer(value)
    }

    mutating func parseArray() -> ExactJsonValue? {
      index += 1  // '['
      skipWhitespace()
      var items: [ExactJsonValue] = []
      if index < bytes.count, bytes[index] == 0x5D {
        index += 1
        return .array(items)
      }
      while true {
        guard let item = parseValue() else { return nil }
        items.append(item)
        skipWhitespace()
        guard index < bytes.count else { return nil }
        if bytes[index] == 0x5D {
          index += 1
          return .array(items)
        }
        guard bytes[index] == 0x2C else { return nil }
        index += 1
      }
    }

    mutating func parseObject() -> ExactJsonValue? {
      index += 1  // '{'
      skipWhitespace()
      var dict: [String: ExactJsonValue] = [:]
      if index < bytes.count, bytes[index] == 0x7D {
        index += 1
        return .object(dict)
      }
      while true {
        skipWhitespace()
        guard let key = parseString() else { return nil }
        skipWhitespace()
        guard index < bytes.count, bytes[index] == 0x3A else { return nil }
        index += 1
        guard let val = parseValue() else { return nil }
        dict[key] = val
        skipWhitespace()
        guard index < bytes.count else { return nil }
        if bytes[index] == 0x7D {
          index += 1
          return .object(dict)
        }
        guard bytes[index] == 0x2C else { return nil }
        index += 1
      }
    }
  }

  private static func runConservationCheck(payload: String, byteCount: Int) -> CoreRunResult {
    let trimmed = payload.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      return CoreRunResult(
        exitCode: 1,
        trapKind: "invalid_input",
        fuelUsed: Int64(byteCount),
        stdout: "{\"conserved\":false,\"reason\":\"invalid_input\",\"count\":0,\"totalIn\":0,\"totalOut\":0,\"net\":0}"
      )
    }

    var totalIn: Int64 = 0
    var totalOut: Int64 = 0
    var net: Int64 = 0
    var count = 0
    var overflowed = false

    func addChecked(_ acc: inout Int64, _ delta: Int64) {
      let (res, ovf) = acc.addingReportingOverflow(delta)
      if ovf {
        overflowed = true
      } else {
        acc = res
      }
    }

    func recordIn(_ v: Int64) {
      addChecked(&totalIn, v)
      addChecked(&net, v)
      count += 1
    }

    func recordOut(_ v: Int64) {
      addChecked(&totalOut, v)
      let (neg, ovf) = Int64(0).subtractingReportingOverflow(v)
      if ovf { overflowed = true } else { addChecked(&net, neg) }
      count += 1
    }

    func recordSignedDelta(_ v: Int64) {
      if v >= 0 {
        addChecked(&totalIn, v)
      } else {
        let (mag, ovf) = Int64(0).subtractingReportingOverflow(v)
        if ovf { overflowed = true } else { addChecked(&totalOut, mag) }
      }
      addChecked(&net, v)
      count += 1
    }

    func consumeSide(_ val: ExactJsonValue, isIn: Bool) -> Bool {
      switch val {
      case .integer(let v):
        if isIn { recordIn(v) } else { recordOut(v) }
        return true
      case .array(let items):
        for item in items {
          guard case .integer(let v) = item else { return false }
          if isIn { recordIn(v) } else { recordOut(v) }
        }
        return true
      default:
        return false
      }
    }

    func consumeEntryObject(_ dict: [String: ExactJsonValue]) -> Bool {
      if let inVal = dict["in"] ?? dict["inputs"], let outVal = dict["out"] ?? dict["outputs"] {
        return consumeSide(inVal, isIn: true) && consumeSide(outVal, isIn: false)
      }
      if let inVal = dict["in"] ?? dict["inputs"] {
        return consumeSide(inVal, isIn: true)
      }
      if let outVal = dict["out"] ?? dict["outputs"] {
        return consumeSide(outVal, isIn: false)
      }
      if let deltaVal = dict["delta"] ?? dict["amount"] ?? dict["value"] {
        guard case .integer(let v) = deltaVal else { return false }
        recordSignedDelta(v)
        return true
      }
      return false
    }

    func consumeArray(_ items: [ExactJsonValue]) -> Bool {
      guard !items.isEmpty else { return false }
      for item in items {
        switch item {
        case .integer(let v):
          recordSignedDelta(v)
        case .object(let dict):
          if !consumeEntryObject(dict) { return false }
        default:
          return false
        }
      }
      return true
    }

    var parsedOk = false
    if trimmed.hasPrefix("{") || trimmed.hasPrefix("[") {
      var parser = ExactJsonParser(bytes: Array(trimmed.utf8))
      if let root = parser.parseValue() {
        parser.skipWhitespace()
        if parser.index == parser.bytes.count {
          switch root {
          case .array(let items):
            parsedOk = consumeArray(items)
          case .object(let dict):
            if let deltas = dict["deltas"], case .array(let items) = deltas {
              parsedOk = consumeArray(items)
            } else if let entries = dict["entries"], case .array(let items) = entries {
              parsedOk = consumeArray(items)
            } else {
              parsedOk = consumeEntryObject(dict)
            }
          default:
            parsedOk = false
          }
        }
      }
    } else {
      let separators = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",;"))
      let tokens = trimmed.components(separatedBy: separators).filter { !$0.isEmpty }
      if !tokens.isEmpty {
        parsedOk = true
        for token in tokens {
          if token.hasPrefix("in:") || token.hasPrefix("in=") {
            guard let v = Int64(token.dropFirst(3)) else { parsedOk = false; break }
            recordIn(v)
          } else if token.hasPrefix("out:") || token.hasPrefix("out=") {
            guard let v = Int64(token.dropFirst(4)) else { parsedOk = false; break }
            recordOut(v)
          } else {
            guard let v = Int64(token) else { parsedOk = false; break }
            recordSignedDelta(v)
          }
        }
      }
    }

    let fuel = Int64(byteCount) + Int64(count) * 4

    if overflowed {
      return CoreRunResult(
        exitCode: 1,
        trapKind: "overflow",
        fuelUsed: fuel,
        stdout: "{\"conserved\":false,\"reason\":\"integer_overflow\",\"count\":\(count),\"totalIn\":0,\"totalOut\":0,\"net\":0}"
      )
    }

    if !parsedOk || count == 0 {
      return CoreRunResult(
        exitCode: 1,
        trapKind: "invalid_input",
        fuelUsed: fuel,
        stdout: "{\"conserved\":false,\"reason\":\"invalid_input\",\"count\":0,\"totalIn\":0,\"totalOut\":0,\"net\":0}"
      )
    }

    let conserved = (net == 0)
    let stdout = "{"
      + "\"conserved\":\(conserved ? "true" : "false"),"
      + "\"count\":\(count),"
      + "\"totalIn\":\(totalIn),"
      + "\"totalOut\":\(totalOut),"
      + "\"net\":\(net)"
      + "}"

    return CoreRunResult(
      exitCode: conserved ? 0 : 1,
      trapKind: "none",
      fuelUsed: fuel,
      stdout: stdout
    )
  }

  // MARK: - Core 4: Unified Diff Hunk Offsets Verifier

  private static func runDiffHunkOffsets(payload: String, byteCount: Int) -> CoreRunResult {
    struct HunkMismatch {
      let hunkIndex: Int
      let headerLine: Int
      let expectedOld: Int
      let actualOld: Int
      let expectedNew: Int
      let actualNew: Int
      let reason: String
    }

    struct ActiveHunk {
      let index: Int
      let headerLine: Int
      let expectedOld: Int
      let expectedNew: Int
      var actualOld: Int = 0
      var actualNew: Int = 0
      var invalidLine: Bool = false
    }

    var rawLines = payload.split(separator: "\n", omittingEmptySubsequences: false).map { sub -> String in
      sub.hasSuffix("\r") ? String(sub.dropLast()) : String(sub)
    }
    if payload.hasSuffix("\n"), !rawLines.isEmpty, rawLines.last == "" {
      rawLines.removeLast()
    }

    func parseRangeSpec(_ s: String, prefix: Character) -> (start: Int, count: Int)? {
      guard s.first == prefix else { return nil }
      let body = s.dropFirst()
      if let commaIdx = body.firstIndex(of: ",") {
        let startStr = String(body[..<commaIdx])
        let countStr = String(body[body.index(after: commaIdx)...])
        guard !startStr.isEmpty, !countStr.isEmpty,
          startStr.allSatisfy({ $0.isASCII && $0.isNumber }),
          countStr.allSatisfy({ $0.isASCII && $0.isNumber }),
          let start = Int(startStr), let count = Int(countStr)
        else { return nil }
        return (start, count)
      } else {
        let startStr = String(body)
        guard !startStr.isEmpty,
          startStr.allSatisfy({ $0.isASCII && $0.isNumber }),
          let start = Int(startStr)
        else { return nil }
        return (start, 1)
      }
    }

    func parseHunkHeader(_ line: String) -> (expectedOld: Int, expectedNew: Int)? {
      guard line.hasPrefix("@@ ") else { return nil }
      let rest = line.dropFirst(3)
      guard let endRange = rest.range(of: " @@") else { return nil }
      let headerBody = String(rest[..<endRange.lowerBound])
      let parts = headerBody.split(separator: " ", omittingEmptySubsequences: true)
      guard parts.count == 2,
        let oldSpec = parseRangeSpec(String(parts[0]), prefix: "-"),
        let newSpec = parseRangeSpec(String(parts[1]), prefix: "+")
      else { return nil }
      return (oldSpec.count, newSpec.count)
    }

    var hunkCount = 0
    var mismatches: [HunkMismatch] = []
    var current: ActiveHunk? = nil

    func finalizeCurrent() {
      guard let h = current else { return }
      if h.invalidLine {
        mismatches.append(
          HunkMismatch(
            hunkIndex: h.index,
            headerLine: h.headerLine,
            expectedOld: h.expectedOld,
            actualOld: h.actualOld,
            expectedNew: h.expectedNew,
            actualNew: h.actualNew,
            reason: "invalid_hunk_line"
          )
        )
      } else if h.actualOld != h.expectedOld || h.actualNew != h.expectedNew {
        mismatches.append(
          HunkMismatch(
            hunkIndex: h.index,
            headerLine: h.headerLine,
            expectedOld: h.expectedOld,
            actualOld: h.actualOld,
            expectedNew: h.expectedNew,
            actualNew: h.actualNew,
            reason: "count_mismatch"
          )
        )
      }
      current = nil
    }

    for (idx, line) in rawLines.enumerated() {
      let lineNum = idx + 1

      if line.hasPrefix("@@ ") {
        finalizeCurrent()
        if let parsed = parseHunkHeader(line) {
          current = ActiveHunk(
            index: hunkCount,
            headerLine: lineNum,
            expectedOld: parsed.expectedOld,
            expectedNew: parsed.expectedNew
          )
          hunkCount += 1
        } else {
          mismatches.append(
            HunkMismatch(
              hunkIndex: hunkCount,
              headerLine: lineNum,
              expectedOld: 0,
              actualOld: 0,
              expectedNew: 0,
              actualNew: 0,
              reason: "malformed_hunk_header"
            )
          )
          hunkCount += 1
        }
        continue
      }

      if line.hasPrefix("diff --git ") {
        finalizeCurrent()
        continue
      }

      if let h = current {
        // Distinguish a next-file `--- ` header from a deleted line starting with `--`.
        if line.hasPrefix("--- "),
          h.actualOld >= h.expectedOld && h.actualNew >= h.expectedNew,
          idx + 1 < rawLines.count && rawLines[idx + 1].hasPrefix("+++ ")
        {
          finalizeCurrent()
          continue
        }

        if line.isEmpty {
          if h.actualOld == h.expectedOld && h.actualNew == h.expectedNew {
            finalizeCurrent()
          } else {
            current?.invalidLine = true
          }
          continue
        }

        guard let first = line.first else { continue }
        switch first {
        case " ":
          current?.actualOld += 1
          current?.actualNew += 1
        case "-":
          current?.actualOld += 1
        case "+":
          current?.actualNew += 1
        case "\\":
          // `\ No newline at end of file` metadata line does not alter line counts.
          break
        default:
          if h.actualOld == h.expectedOld && h.actualNew == h.expectedNew {
            finalizeCurrent()
          } else {
            current?.invalidLine = true
          }
        }
      }
    }

    finalizeCurrent()

    let fuel = Int64(byteCount) + Int64(hunkCount) * 8

    if hunkCount == 0 {
      return CoreRunResult(
        exitCode: 1,
        trapKind: "none",
        fuelUsed: fuel,
        stdout: "{\"valid\":false,\"reason\":\"no_hunks_found\",\"hunkCount\":0,\"mismatchCount\":0,\"mismatches\":[]}"
      )
    }

    let valid = mismatches.isEmpty
    let encodedMismatches = mismatches.prefix(64).map { m -> String in
      "{"
        + "\"hunkIndex\":\(m.hunkIndex),"
        + "\"headerLine\":\(m.headerLine),"
        + "\"expectedOld\":\(m.expectedOld),"
        + "\"actualOld\":\(m.actualOld),"
        + "\"expectedNew\":\(m.expectedNew),"
        + "\"actualNew\":\(m.actualNew),"
        + "\"reason\":\(jsonString(m.reason))"
        + "}"
    }.joined(separator: ",")

    let stdout = "{"
      + "\"valid\":\(valid ? "true" : "false"),"
      + "\"hunkCount\":\(hunkCount),"
      + "\"mismatchCount\":\(mismatches.count),"
      + "\"mismatches\":[\(encodedMismatches)]"
      + "}"

    return CoreRunResult(
      exitCode: valid ? 0 : 1,
      trapKind: "none",
      fuelUsed: fuel,
      stdout: stdout
    )
  }

  // MARK: - Deterministic Helpers

  private static func sha256Hex(_ data: Data) -> String {
    let digest = SHA256.hash(data: data)
    var hex = String()
    hex.reserveCapacity(64)
    let table: [Character] = [
      "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "a", "b", "c", "d", "e", "f",
    ]
    for byte in digest {
      hex.append(table[Int(byte >> 4)])
      hex.append(table[Int(byte & 0x0F)])
    }
    return hex
  }

  private static func formatFixed3(_ value: Double) -> String {
    let scaled = Int64((value * 1000.0).rounded())
    let neg = scaled < 0
    let absScaled: UInt64 =
      neg
      ? (scaled == Int64.min ? UInt64(Int64.max) + 1 : UInt64(-scaled))
      : UInt64(scaled)
    let whole = absScaled / 1000
    let frac = absScaled % 1000
    let fracStr = frac < 10 ? "00\(frac)" : (frac < 100 ? "0\(frac)" : "\(frac)")
    return "\(neg ? "-" : "")\(whole).\(fracStr)"
  }

  private static func jsonString(_ s: String) -> String {
    var out = "\""
    out.reserveCapacity(s.utf8.count + 2)
    for scalar in s.unicodeScalars {
      switch scalar.value {
      case 0x22: out += "\\\""
      case 0x5C: out += "\\\\"
      case 0x08: out += "\\b"
      case 0x0C: out += "\\f"
      case 0x0A: out += "\\n"
      case 0x0D: out += "\\r"
      case 0x09: out += "\\t"
      case 0x00..<0x20:
        let hex = String(scalar.value, radix: 16, uppercase: false)
        let pad = String(repeating: "0", count: max(0, 4 - hex.count))
        out += "\\u\(pad)\(hex)"
      default:
        out.unicodeScalars.append(scalar)
      }
    }
    out += "\""
    return out
  }
}
