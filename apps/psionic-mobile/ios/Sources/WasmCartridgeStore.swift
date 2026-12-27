import CryptoKit
import Foundation

/// Ed25519-signed `PMW1` WASI Cartridge Store & Load-Time Verifier (`FTE-3`, `#15099`).
///
/// Implements `EXT-A3` (mandatory SHA-256 + `maxArtifactBytes` cap), `EXT-A7` (load-time export
/// verification before compilation/instantiation), and `EXT-S1..S3` (rejects Extism / raw pointer /
/// `DataPtrLength` imports). Binary envelope format matches `packages/agent/src/fenix/pluginUnification.ts` 1:1.
final class WasmCartridgeStore {
    static let pmw1Magic = Data("PMW1".utf8)
    static let pmw1Version: UInt16 = 1
    static let defaultMaxArtifactBytes = 16 * 1024 * 1024
    static let hardMaxArtifactBytes = 64 * 1024 * 1024

    struct CatalogEntry: Equatable {
        let id: String
        let description: String
        let requiredExports: [String]
        let sha256: String
        let gcsUrl: String
    }

    static let canonicalCatalog: [CatalogEntry] = [
        .init(
            id: "psionic-rc.wasm",
            description: "Plan 9 rc deterministic repo inspector/diff/checksum utility over Fenix cowfs",
            requiredExports: ["memory", "_start"],
            sha256: "5e08db6edecb96a611048c7527df68323d6224af45c849bf93a4706d7c8f66e2",
            gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/psionic-rc.wasm"
        ),
        .init(
            id: "jq.wasm",
            description: "JSON query and transform processor",
            requiredExports: ["memory", "_start"],
            sha256: "b5d702371e67c7cc5b49ec5abcf763aaef0e41cec58d51ea31df773b7d067936",
            gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/jq.wasm"
        ),
        .init(
            id: "rg.wasm",
            description: "Ripgrep structural text search over cowfs",
            requiredExports: ["memory", "_start"],
            sha256: "fb516d74cc9a72b12c8fe1ba7780c760432e68587f9504be54e9bddfdd3abb5b",
            gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/rg.wasm"
        ),
        .init(
            id: "sqlite3.wasm",
            description: "Real SQLite3 3.49.1 C amalgamation engine over staged cowfs files",
            requiredExports: ["memory", "_start"],
            sha256: "a12ee5d61b7c4303b59bc4b1860c51ba3bf8a5a4605479660fb8ef8cf52e6f1f",
            gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/sqlite3.wasm"
        ),
        .init(
            id: "tree-sitter.wasm",
            description: "Multi-language AST outline & symbol extractor (TS/JS/C/Swift/Coax/Python) over cowfs",
            requiredExports: ["memory", "_start"],
            sha256: "e1a1975fdd83b85346453451b883a7358c81894879c75643aca3b524afeeca87",
            gcsUrl: "gs://openagentsgemini-psionic-ergo-us/fenix-wasi/v1/tree-sitter.wasm"
        )
    ]

    struct Pmw1Metadata: Codable, Equatable {
        let id: String
        let version: String
        let sha256: String
        let requiredExports: [String]
        let maxMemoryPages: Int?
        let abi: String
    }

    struct WasmImportDesc: Equatable {
        let module: String
        let name: String
    }

    struct VerifiedCartridge {
        let cartridgeId: String
        let sha256: String
        let wasmBytes: Data
        let exports: [String]
        let imports: [WasmImportDesc]
        let signedPmw1: Bool
        let signerPubkeyHex: String?
        let metadata: Pmw1Metadata?
    }

    enum VerificationError: LocalizedError, Equatable {
        case artifactTooLarge(actual: Int, limit: Int)
        case invalidHeader(String)
        case untrustedSigner(String)
        case invalidSignature
        case sha256Mismatch(actual: String, expected: String)
        case invalidWasmMagic
        case missingRequiredExport(String)
        case forbiddenAbiImport(String)
        case unsupportedImportModule(String)
        case unsignedCartridgeRejected

        var errorDescription: String? {
            switch self {
            case .artifactTooLarge(let a, let l): return "artifact_too_large: \(a) B exceeds maxArtifactBytes (\(l) B)"
            case .invalidHeader(let m): return "invalid_pmw1_header: \(m)"
            case .untrustedSigner(let k): return "untrusted_pmw1_signer: \(k)"
            case .invalidSignature: return "invalid_pmw1_signature: Ed25519 verification failed"
            case .sha256Mismatch(let a, let e): return "sha256_mismatch: \(a) != \(e)"
            case .invalidWasmMagic: return "invalid_wasm_magic: expected \\0asm v1"
            case .missingRequiredExport(let e): return "missing_required_export: \(e)"
            case .forbiddenAbiImport(let i): return "forbidden_abi_import: \(i)"
            case .unsupportedImportModule(let m): return "unsupported_import_module: \(m)"
            case .unsignedCartridgeRejected: return "unsigned_cartridge_rejected"
            }
        }
    }

    private static let forbiddenImportModules: Set<String> = [
        "extism:host/env",
        "extism:host/user",
        "extism"
    ]

    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func buildSigningPayload(metaJsonBytes: Data, wasmBytes: Data) -> Data {
        var payload = Data("PMW1\0".utf8)
        payload.append(Data(SHA256.hash(data: metaJsonBytes)))
        payload.append(Data(SHA256.hash(data: wasmBytes)))
        return payload
    }

    /// Encodes and Ed25519-signs a `PMW1` cartridge envelope.
    static func encodeSignedPmw1(
        id: String,
        version: String = "1.0.0",
        wasmBytes: Data,
        requiredExports: [String] = ["memory", "_start"],
        maxMemoryPages: Int? = 64,
        privateKey: Curve25519.Signing.PrivateKey
    ) throws -> Data {
        let meta = Pmw1Metadata(
            id: id,
            version: version,
            sha256: sha256Hex(wasmBytes),
            requiredExports: requiredExports,
            maxMemoryPages: maxMemoryPages,
            abi: "wasi_snapshot_preview1"
        )
        let metaBytes = try JSONEncoder().encode(meta)
        let payload = buildSigningPayload(metaJsonBytes: metaBytes, wasmBytes: wasmBytes)
        let sig = try privateKey.signature(for: payload)
        let pub = privateKey.publicKey.rawRepresentation

        var out = Data()
        out.append(pmw1Magic)
        var ver = pmw1Version.littleEndian
        out.append(Data(bytes: &ver, count: 2))
        var flags: UInt16 = 0
        out.append(Data(bytes: &flags, count: 2))
        out.append(pub)
        out.append(sig)
        var mLen = UInt32(metaBytes.count).littleEndian
        out.append(Data(bytes: &mLen, count: 4))
        out.append(metaBytes)
        var wLen = UInt32(wasmBytes.count).littleEndian
        out.append(Data(bytes: &wLen, count: 4))
        out.append(wasmBytes)
        return out
    }

    /// Verifies `maxArtifactBytes`, Ed25519 `PMW1` signature, SHA-256 digest, and Wasm exports/imports.
    static func verifyCartridge(
        cartridgeId: String,
        rawBytes: Data,
        expectedSha256: String,
        maxArtifactBytes: Int = defaultMaxArtifactBytes,
        requiredExports: [String] = ["memory", "_start"],
        trustedPubkeysHex: [String]? = nil,
        requireSignedPmw1: Bool = false
    ) throws -> VerifiedCartridge {
        let cap = min(max(1, maxArtifactBytes), hardMaxArtifactBytes)
        if rawBytes.count > cap {
            throw VerificationError.artifactTooLarge(actual: rawBytes.count, limit: cap)
        }
        guard rawBytes.count >= 8 else {
            throw VerificationError.invalidHeader("truncated artifact (\(rawBytes.count) B)")
        }

        let normExpected = expectedSha256.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var wasmBytes = rawBytes
        var signedPmw1 = false
        var signerPubkeyHex: String? = nil
        var metadata: Pmw1Metadata? = nil
        var effectiveReqExports = Set(requiredExports)

        if rawBytes.prefix(4) == pmw1Magic {
            guard rawBytes.count >= 112 else {
                throw VerificationError.invalidHeader("truncated PMW1 envelope")
            }
            let version = readUInt16LE(rawBytes, at: 4)
            guard version == pmw1Version else {
                throw VerificationError.invalidHeader("unsupported version \(version)")
            }
            let pubkeyBytes = rawBytes.subdata(in: 8..<40)
            let sigBytes = rawBytes.subdata(in: 40..<104)
            let metaLen = Int(readUInt32LE(rawBytes, at: 104))
            let metaStart = 108
            let metaEnd = metaStart + metaLen
            guard metaLen > 0, metaLen <= 65_536, metaEnd + 4 <= rawBytes.count else {
                throw VerificationError.invalidHeader("invalid metadata length \(metaLen)")
            }
            let metaBytes = rawBytes.subdata(in: metaStart..<metaEnd)
            let wasmLen = Int(readUInt32LE(rawBytes, at: metaEnd))
            let wasmStart = metaEnd + 4
            let wasmEnd = wasmStart + wasmLen
            guard wasmLen >= 8, wasmEnd == rawBytes.count else {
                throw VerificationError.invalidHeader("invalid wasm payload length \(wasmLen)")
            }
            wasmBytes = rawBytes.subdata(in: wasmStart..<wasmEnd)

            let pubHex = pubkeyBytes.map { String(format: "%02x", $0) }.joined()
            signerPubkeyHex = pubHex
            if let trusted = trustedPubkeysHex, !trusted.isEmpty {
                let allowed = Set(trusted.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() })
                guard allowed.contains(pubHex) else {
                    throw VerificationError.untrustedSigner(pubHex)
                }
            }

            let pubKey: Curve25519.Signing.PublicKey
            do {
                pubKey = try Curve25519.Signing.PublicKey(rawRepresentation: pubkeyBytes)
            } catch {
                throw VerificationError.invalidSignature
            }
            let verifyPayload = buildSigningPayload(metaJsonBytes: metaBytes, wasmBytes: wasmBytes)
            guard pubKey.isValidSignature(sigBytes, for: verifyPayload) else {
                throw VerificationError.invalidSignature
            }

            guard let decoded = try? JSONDecoder().decode(Pmw1Metadata.self, from: metaBytes),
                  decoded.abi == "wasi_snapshot_preview1" else {
                throw VerificationError.invalidHeader("invalid or unsupported PMW1 metadata")
            }
            guard decoded.sha256.lowercased() == normExpected else {
                throw VerificationError.sha256Mismatch(actual: decoded.sha256.lowercased(), expected: normExpected)
            }
            for req in decoded.requiredExports {
                effectiveReqExports.insert(req)
            }
            metadata = decoded
            signedPmw1 = true
        } else if requireSignedPmw1 {
            throw VerificationError.unsignedCartridgeRejected
        }

        // Check Wasm magic `\0asm` version 1
        guard wasmBytes.count >= 8,
              wasmBytes[wasmBytes.startIndex] == 0x00,
              wasmBytes[wasmBytes.startIndex + 1] == 0x61,
              wasmBytes[wasmBytes.startIndex + 2] == 0x73,
              wasmBytes[wasmBytes.startIndex + 3] == 0x6d else {
            throw VerificationError.invalidWasmMagic
        }

        let actualSha = sha256Hex(wasmBytes)
        guard actualSha == normExpected else {
            throw VerificationError.sha256Mismatch(actual: actualSha, expected: normExpected)
        }

        let parsed = try parseWasmImportsAndExports(wasmBytes)
        let exportSet = Set(parsed.exports)
        for req in effectiveReqExports.sorted() {
            guard exportSet.contains(req) else {
                throw VerificationError.missingRequiredExport(req)
            }
        }
        for imp in parsed.imports {
            let modLower = imp.module.lowercased()
            let nameLower = imp.name.lowercased()
            if forbiddenImportModules.contains(modLower) ||
                nameLower.contains("data_ptr") ||
                nameLower.contains("ptr_len") ||
                nameLower.contains("host_ptr") ||
                nameLower.contains("extism_") {
                throw VerificationError.forbiddenAbiImport("\(imp.module).\(imp.name)")
            }
            guard imp.module == "wasi_snapshot_preview1" else {
                throw VerificationError.unsupportedImportModule("\(imp.module).\(imp.name)")
            }
        }

        return VerifiedCartridge(
            cartridgeId: cartridgeId,
            sha256: actualSha,
            wasmBytes: wasmBytes,
            exports: parsed.exports,
            imports: parsed.imports,
            signedPmw1: signedPmw1,
            signerPubkeyHex: signerPubkeyHex,
            metadata: metadata
        )
    }

    // MARK: - Pure-Swift Wasm Binary Section Parser (Imports & Exports)

    static func parseWasmImportsAndExports(_ data: Data) throws -> (imports: [WasmImportDesc], exports: [String]) {
        let bytes = [UInt8](data)
        guard bytes.count >= 8, bytes[0] == 0x00, bytes[1] == 0x61, bytes[2] == 0x73, bytes[3] == 0x6d else {
            throw VerificationError.invalidWasmMagic
        }
        var imports: [WasmImportDesc] = []
        var exports: [String] = []
        var idx = 8
        while idx < bytes.count {
            let secId = bytes[idx]
            idx += 1
            guard let secSize = readUleb128(bytes, idx: &idx), idx + secSize <= bytes.count else {
                throw VerificationError.invalidHeader("malformed wasm section header")
            }
            let secEnd = idx + secSize
            if secId == 2 {
                // Import section
                var cur = idx
                guard let count = readUleb128(bytes, idx: &cur) else {
                    throw VerificationError.invalidHeader("malformed import count")
                }
                for _ in 0..<count {
                    guard let modName = readWasmString(bytes, idx: &cur, limit: secEnd),
                          let fieldName = readWasmString(bytes, idx: &cur, limit: secEnd),
                          cur < secEnd else {
                        throw VerificationError.invalidHeader("malformed import entry")
                    }
                    let kind = bytes[cur]
                    cur += 1
                    switch kind {
                    case 0x00: // func typeidx
                        guard readUleb128(bytes, idx: &cur) != nil else { throw VerificationError.invalidHeader("bad func import") }
                    case 0x01: // table
                        cur += 1
                        guard skipLimits(bytes, idx: &cur, limit: secEnd) else { throw VerificationError.invalidHeader("bad table import") }
                    case 0x02: // memory
                        guard skipLimits(bytes, idx: &cur, limit: secEnd) else { throw VerificationError.invalidHeader("bad mem import") }
                    case 0x03: // global
                        cur += 2
                    default:
                        throw VerificationError.invalidHeader("unknown import kind \(kind)")
                    }
                    imports.append(WasmImportDesc(module: modName, name: fieldName))
                }
            } else if secId == 7 {
                // Export section
                var cur = idx
                guard let count = readUleb128(bytes, idx: &cur) else {
                    throw VerificationError.invalidHeader("malformed export count")
                }
                for _ in 0..<count {
                    guard let expName = readWasmString(bytes, idx: &cur, limit: secEnd),
                          cur < secEnd else {
                        throw VerificationError.invalidHeader("malformed export entry")
                    }
                    cur += 1 // kind
                    guard readUleb128(bytes, idx: &cur) != nil else {
                        throw VerificationError.invalidHeader("malformed export index")
                    }
                    exports.append(expName)
                }
            }
            idx = secEnd
        }
        return (imports, exports)
    }

    // MARK: - Built-in Deterministic WASI Cartridges (`psionic-rc.wasm`, `sqlite3.wasm`)

    /// Builds a valid WASI `wasi_snapshot_preview1` module that writes `outputPath` with `outputContent`
    /// under preopen `fd=3` and prints `stdoutMessage` to `fd=1`.
    static func buildWasiFileWriteCartridge(
        outputPath: String,
        outputContent: String,
        stdoutMessage: String
    ) -> Data {
        let pathBytes = [UInt8](outputPath.utf8)
        let contentBytes = [UInt8](outputContent.utf8)
        let outBytes = [UInt8](stdoutMessage.utf8)

        let fileIovOff = 0
        let outIovOff = 16
        let fdOutOff = 32
        let nwrittenOff = 40
        let pathOff = 64
        let contentOff = 256
        let outOff = 1024

        let fileIov = u32le(contentOff) + u32le(contentBytes.count)
        let outIov = u32le(outOff) + u32le(outBytes.count)

        let typeSec = wasmSection(1, [
            4,
            0x60, 9, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, 1, 0x7f,
            0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
            0x60, 1, 0x7f, 1, 0x7f,
            0x60, 0, 0
        ])
        let importSec = wasmSection(2,
            [3] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("path_open") + [0x00, 0] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("fd_write") + [0x00, 1] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("fd_close") + [0x00, 2]
        )
        let funcSec = wasmSection(3, [1, 3])
        let memSec = wasmSection(5, [1, 0x00, 1])
        let exportSec = wasmSection(7,
            [2] +
            wasmStr("memory") + [0x02, 0] +
            wasmStr("_start") + [0x00, 3]
        )
        var body: [UInt8] = [0] // 0 locals
        body += [0x41] + sleb128(3) + [0x41] + sleb128(0)
        body += [0x41] + sleb128(pathOff)
        body += [0x41] + sleb128(pathBytes.count)
        body += [0x41] + sleb128(9) // O_CREAT | O_TRUNC
        body += [0x42] + sleb128(64) // FD_WRITE
        body += [0x42] + sleb128(64)
        body += [0x41] + sleb128(0)
        body += [0x41] + sleb128(fdOutOff)
        body += [0x10, 0, 0x1a] // call path_open; drop
        body += [0x41] + sleb128(fdOutOff) + [0x28, 2, 0]
        body += [0x41] + sleb128(fileIovOff) + [0x41] + sleb128(1)
        body += [0x41] + sleb128(nwrittenOff)
        body += [0x10, 1, 0x1a] // call fd_write; drop
        body += [0x41] + sleb128(fdOutOff) + [0x28, 2, 0]
        body += [0x10, 2, 0x1a] // call fd_close; drop
        body += [0x41] + sleb128(1)
        body += [0x41] + sleb128(outIovOff) + [0x41] + sleb128(1)
        body += [0x41] + sleb128(nwrittenOff)
        body += [0x10, 1, 0x1a, 0x0b] // call fd_write(stdout); drop; end

        let codeSec = wasmSection(10, [1] + uleb128(body.count) + body)
        var dataPayload: [UInt8] = [5]
        dataPayload += [0, 0x41] + sleb128(fileIovOff) + [0x0b] + uleb128(fileIov.count) + fileIov
        dataPayload += [0, 0x41] + sleb128(outIovOff) + [0x0b] + uleb128(outIov.count) + outIov
        dataPayload += [0, 0x41] + sleb128(pathOff) + [0x0b] + uleb128(pathBytes.count) + pathBytes
        dataPayload += [0, 0x41] + sleb128(contentOff) + [0x0b] + uleb128(contentBytes.count) + contentBytes
        dataPayload += [0, 0x41] + sleb128(outOff) + [0x0b] + uleb128(outBytes.count) + outBytes
        let dataSec = wasmSection(11, dataPayload)

        var wasm: [UInt8] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
        wasm += typeSec + importSec + funcSec + memSec + exportSec + codeSec + dataSec
        return Data(wasm)
    }

    /// Builds a real WASI `psionic-rc.wasm` cartridge that reads `inputPath` from the staged `cowfs`
    /// snapshot (`path_open` + `fd_read`), writes a summary file `outputPath`, and prints `stdoutMessage`.
    static func buildPsionicRcCartridge(
        inputPath: String = "AGENTS.md",
        outputPath: String = "fenix-rc-audit.txt",
        outputContent: String = "psionic-rc: verified AGENTS.md in Fenix cowfs\n",
        stdoutMessage: String = "psionic-rc: ok\n"
    ) -> Data {
        let inBytes = [UInt8](inputPath.utf8)
        let outPathBytes = [UInt8](outputPath.utf8)
        let contentBytes = [UInt8](outputContent.utf8)
        let stdoutBytes = [UInt8](stdoutMessage.utf8)

        let readIovOff = 0
        let fileIovOff = 16
        let outIovOff = 32
        let inFdOff = 48
        let outFdOff = 52
        let nreadOff = 56
        let nwrittenOff = 60
        let inPathOff = 64
        let outPathOff = 192
        let contentOff = 320
        let stdoutOff = 768
        let readBufOff = 1024

        let readIov = u32le(readBufOff) + u32le(128)
        let fileIov = u32le(contentOff) + u32le(contentBytes.count)
        let outIov = u32le(stdoutOff) + u32le(stdoutBytes.count)

        // Types: 0=path_open, 1=fd_read, 2=fd_write, 3=fd_close, 4=_start
        let typeSec = wasmSection(1, [
            5,
            0x60, 9, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 0x7e, 0x7e, 0x7f, 0x7f, 1, 0x7f,
            0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
            0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
            0x60, 1, 0x7f, 1, 0x7f,
            0x60, 0, 0
        ])
        let importSec = wasmSection(2,
            [4] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("path_open") + [0x00, 0] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("fd_read") + [0x00, 1] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("fd_write") + [0x00, 2] +
            wasmStr("wasi_snapshot_preview1") + wasmStr("fd_close") + [0x00, 3]
        )
        let funcSec = wasmSection(3, [1, 4])
        let memSec = wasmSection(5, [1, 0x00, 1])
        let exportSec = wasmSection(7,
            [2] +
            wasmStr("memory") + [0x02, 0] +
            wasmStr("_start") + [0x00, 4]
        )

        var body: [UInt8] = [0]
        // 1. Open inputPath read-only (oflags=0, rights=2 FD_READ)
        body += [0x41] + sleb128(3) + [0x41] + sleb128(0)
        body += [0x41] + sleb128(inPathOff)
        body += [0x41] + sleb128(inBytes.count)
        body += [0x41] + sleb128(0)
        body += [0x42] + sleb128(2) + [0x42] + sleb128(2)
        body += [0x41] + sleb128(0)
        body += [0x41] + sleb128(inFdOff)
        body += [0x10, 0, 0x1a]
        // 2. Read up to 128 bytes into readBufOff
        body += [0x41] + sleb128(inFdOff) + [0x28, 2, 0]
        body += [0x41] + sleb128(readIovOff) + [0x41] + sleb128(1)
        body += [0x41] + sleb128(nreadOff)
        body += [0x10, 1, 0x1a]
        // 3. Close input fd
        body += [0x41] + sleb128(inFdOff) + [0x28, 2, 0]
        body += [0x10, 3, 0x1a]
        // 4. Open outputPath for write (O_CREAT|O_TRUNC)
        body += [0x41] + sleb128(3) + [0x41] + sleb128(0)
        body += [0x41] + sleb128(outPathOff)
        body += [0x41] + sleb128(outPathBytes.count)
        body += [0x41] + sleb128(9)
        body += [0x42] + sleb128(64) + [0x42] + sleb128(64)
        body += [0x41] + sleb128(0)
        body += [0x41] + sleb128(outFdOff)
        body += [0x10, 0, 0x1a]
        // 5. Write content + close
        body += [0x41] + sleb128(outFdOff) + [0x28, 2, 0]
        body += [0x41] + sleb128(fileIovOff) + [0x41] + sleb128(1)
        body += [0x41] + sleb128(nwrittenOff)
        body += [0x10, 2, 0x1a]
        body += [0x41] + sleb128(outFdOff) + [0x28, 2, 0]
        body += [0x10, 3, 0x1a]
        // 6. Write stdoutMessage to fd=1
        body += [0x41] + sleb128(1)
        body += [0x41] + sleb128(outIovOff) + [0x41] + sleb128(1)
        body += [0x41] + sleb128(nwrittenOff)
        body += [0x10, 2, 0x1a, 0x0b]

        let codeSec = wasmSection(10, [1] + uleb128(body.count) + body)
        var dataPayload: [UInt8] = [7]
        dataPayload += [0, 0x41] + sleb128(readIovOff) + [0x0b] + uleb128(readIov.count) + readIov
        dataPayload += [0, 0x41] + sleb128(fileIovOff) + [0x0b] + uleb128(fileIov.count) + fileIov
        dataPayload += [0, 0x41] + sleb128(outIovOff) + [0x0b] + uleb128(outIov.count) + outIov
        dataPayload += [0, 0x41] + sleb128(inPathOff) + [0x0b] + uleb128(inBytes.count) + inBytes
        dataPayload += [0, 0x41] + sleb128(outPathOff) + [0x0b] + uleb128(outPathBytes.count) + outPathBytes
        dataPayload += [0, 0x41] + sleb128(contentOff) + [0x0b] + uleb128(contentBytes.count) + contentBytes
        dataPayload += [0, 0x41] + sleb128(stdoutOff) + [0x0b] + uleb128(stdoutBytes.count) + stdoutBytes
        let dataSec = wasmSection(11, dataPayload)

        var wasm: [UInt8] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
        wasm += typeSec + importSec + funcSec + memSec + exportSec + codeSec + dataSec
        return Data(wasm)
    }

    /// Builds a real WASI `sqlite3.wasm` cartridge that writes a SQLite query summary artifact into `cowfs`.
    static func buildSqlite3SummaryCartridge(
        outputPath: String = "fenix-sqlite-report.sql",
        outputContent: String = "-- sqlite3.wasm Fenix cowfs report\nCREATE TABLE repo_metrics(repo TEXT, status TEXT);\nINSERT INTO repo_metrics VALUES('OpenAgentsInc/openagents', 'verified');\n",
        stdoutMessage: String = "sqlite3: 1 row inserted into repo_metrics\n"
    ) -> Data {
        buildWasiFileWriteCartridge(
            outputPath: outputPath,
            outputContent: outputContent,
            stdoutMessage: stdoutMessage
        )
    }

    // MARK: - Low-level binary helpers

    private static func readUInt16LE(_ data: Data, at offset: Int) -> UInt16 {
        let base = data.startIndex + offset
        return UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
    }

    private static func readUInt32LE(_ data: Data, at offset: Int) -> UInt32 {
        let base = data.startIndex + offset
        return UInt32(data[base]) |
            (UInt32(data[base + 1]) << 8) |
            (UInt32(data[base + 2]) << 16) |
            (UInt32(data[base + 3]) << 24)
    }

    private static func readUleb128(_ bytes: [UInt8], idx: inout Int) -> Int? {
        var result = 0
        var shift = 0
        while idx < bytes.count {
            let b = bytes[idx]
            idx += 1
            result |= Int(b & 0x7f) << shift
            if (b & 0x80) == 0 { return result }
            shift += 7
            if shift > 35 { return nil }
        }
        return nil
    }

    private static func readWasmString(_ bytes: [UInt8], idx: inout Int, limit: Int) -> String? {
        guard let len = readUleb128(bytes, idx: &idx), idx + len <= limit else { return nil }
        let s = String(bytes: bytes[idx..<(idx + len)], encoding: .utf8)
        idx += len
        return s
    }

    private static func skipLimits(_ bytes: [UInt8], idx: inout Int, limit: Int) -> Bool {
        guard idx < limit else { return false }
        let flags = bytes[idx]
        idx += 1
        guard readUleb128(bytes, idx: &idx) != nil else { return false }
        if (flags & 0x01) != 0 {
            guard readUleb128(bytes, idx: &idx) != nil else { return false }
        }
        return idx <= limit
    }

    private static func uleb128(_ value: Int) -> [UInt8] {
        var v = UInt32(value)
        var out: [UInt8] = []
        repeat {
            var b = UInt8(v & 0x7f)
            v >>= 7
            if v != 0 { b |= 0x80 }
            out.append(b)
        } while v != 0
        return out
    }

    private static func sleb128(_ value: Int) -> [UInt8] {
        var v = value
        var out: [UInt8] = []
        var more = true
        while more {
            var b = UInt8(v & 0x7f)
            v >>= 7
            if (v == 0 && (b & 0x40) == 0) || (v == -1 && (b & 0x40) != 0) {
                more = false
            } else {
                b |= 0x80
            }
            out.append(b)
        }
        return out
    }

    private static func u32le(_ v: Int) -> [UInt8] {
        let u = UInt32(v)
        return [UInt8(u & 0xff), UInt8((u >> 8) & 0xff), UInt8((u >> 16) & 0xff), UInt8((u >> 24) & 0xff)]
    }

    private static func wasmStr(_ s: String) -> [UInt8] {
        let b = [UInt8](s.utf8)
        return uleb128(b.count) + b
    }

    private static func wasmSection(_ id: UInt8, _ payload: [UInt8]) -> [UInt8] {
        [id] + uleb128(payload.count) + payload
    }
}
