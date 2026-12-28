import CryptoKit
import Foundation

/// Authenticated Wanix-Inspired `HTTPFS` Multipart Tree Client & Atomic `application/x-tar`
/// `PATCH` Delta Sync Client for Psionic Code Desktop & Mobile (`FTE-v1.1`, #15098).
///
/// Shared verbatim across macOS Desktop (`0 WebKit / 0 JSC`) and iOS Mobile (`ServerLinkManager`).
enum FenixHttpfsSyncClient {
    static let defaultBoundary = "fenix-httpfs-v1"
    static let cshmMagic: [UInt8] = [0x43, 0x53, 0x48, 0x4D] // "CSHM"
    static let cshmVersion: UInt16 = 1
    static let cshmHeaderBytes = 32
    static let cshmFlagPayloadCrc: UInt8 = 4
    static let cshmMaxSlotBytes = 67_108_864 // 64 MiB

    struct CshmHeader: Equatable {
        let version: UInt16
        let dtype: UInt8
        let flags: UInt8
        let generation: UInt64
        let byteLength: UInt32
        let fnv1a32: UInt32
        let dim0: UInt32
        let dim1: UInt32
    }

    static func fnv1a32Step(seed: UInt32, bytes: Data) -> UInt32 {
        var h = seed
        for b in bytes {
            h ^= UInt32(b)
            h = h &* 0x0100_0193
        }
        return h
    }

    static func fnv1a32(_ bytes: Data) -> UInt32 {
        fnv1a32Step(seed: 0x811C_9DC5, bytes: bytes)
    }

    /// Encodes a canonical 32-byte `CoalesceBinaryPort` `CSHM` v1 binary slot frame (`oa.coalesce.shm.v1`).
    static func encodeCshmFrame(
        payload: Data,
        generation: UInt64 = 1,
        dtype: UInt8 = 0,
        flags: UInt8 = cshmFlagPayloadCrc,
        dim0: UInt32 = 0,
        dim1: UInt32 = 0
    ) throws -> Data {
        guard generation >= 1 else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "CSHM generation must be >= 1"])
        }
        guard payload.count <= cshmMaxSlotBytes else {
            throw NSError(domain: "FenixHttpfs", code: 413, userInfo: [NSLocalizedDescriptionKey: "CSHM payload exceeds 64 MiB"])
        }
        var header = Data(capacity: cshmHeaderBytes + payload.count)
        header.append(contentsOf: cshmMagic)
        var verLE = cshmVersion.littleEndian
        withUnsafeBytes(of: &verLE) { header.append(contentsOf: $0) }
        header.append(dtype)
        header.append(flags & 0x07)
        var genLE = generation.littleEndian
        withUnsafeBytes(of: &genLE) { header.append(contentsOf: $0) }
        var lenLE = UInt32(payload.count).littleEndian
        withUnsafeBytes(of: &lenLE) { header.append(contentsOf: $0) }

        var crc = fnv1a32(header) // header is currently 20 bytes [0..<20]
        if (flags & cshmFlagPayloadCrc) != 0 {
            crc = fnv1a32Step(seed: crc, bytes: payload)
        }
        var crcLE = crc.littleEndian
        withUnsafeBytes(of: &crcLE) { header.append(contentsOf: $0) }
        var d0LE = dim0.littleEndian
        withUnsafeBytes(of: &d0LE) { header.append(contentsOf: $0) }
        var d1LE = dim1.littleEndian
        withUnsafeBytes(of: &d1LE) { header.append(contentsOf: $0) }
        header.append(payload)
        return header
    }

    /// Decodes and verifies a canonical 32-byte `CoalesceBinaryPort` `CSHM` v1 binary slot frame.
    static func decodeCshmFrame(_ frame: Data) throws -> (header: CshmHeader, payload: Data) {
        guard frame.count >= cshmHeaderBytes else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "Truncated CSHM frame"])
        }
        let raw = [UInt8](frame.prefix(cshmHeaderBytes))
        guard Array(raw[0..<4]) == cshmMagic else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid CSHM magic"])
        }
        let version = UInt16(raw[4]) | (UInt16(raw[5]) << 8)
        guard version == cshmVersion else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "Unsupported CSHM version \(version)"])
        }
        let dtype = raw[6]
        let flags = raw[7]
        guard dtype <= 5, flags <= 7 else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "Invalid CSHM dtype/flags"])
        }
        var gen: UInt64 = 0
        for b in (0..<8).reversed() { gen = (gen << 8) | UInt64(raw[8 + b]) }
        guard gen >= 1 else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "CSHM generation must be >= 1"])
        }
        let byteLen = UInt32(raw[16]) | (UInt32(raw[17]) << 8) | (UInt32(raw[18]) << 16) | (UInt32(raw[19]) << 24)
        guard Int(byteLen) <= cshmMaxSlotBytes, frame.count == cshmHeaderBytes + Int(byteLen) else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "CSHM byteLength mismatch"])
        }
        let wantCrc = UInt32(raw[20]) | (UInt32(raw[21]) << 8) | (UInt32(raw[22]) << 16) | (UInt32(raw[23]) << 24)
        let dim0 = UInt32(raw[24]) | (UInt32(raw[25]) << 8) | (UInt32(raw[26]) << 16) | (UInt32(raw[27]) << 24)
        let dim1 = UInt32(raw[28]) | (UInt32(raw[29]) << 8) | (UInt32(raw[30]) << 16) | (UInt32(raw[31]) << 24)

        let payload = frame.subdata(in: cshmHeaderBytes..<(cshmHeaderBytes + Int(byteLen)))
        var gotCrc = fnv1a32(frame.subdata(in: 0..<20))
        if (flags & cshmFlagPayloadCrc) != 0 {
            gotCrc = fnv1a32Step(seed: gotCrc, bytes: payload)
        }
        guard gotCrc == wantCrc else {
            throw NSError(domain: "FenixHttpfs", code: 400, userInfo: [NSLocalizedDescriptionKey: "CSHM FNV-1a checksum mismatch"])
        }
        let hdr = CshmHeader(
            version: version,
            dtype: dtype,
            flags: flags,
            generation: gen,
            byteLength: byteLen,
            fnv1a32: wantCrc,
            dim0: dim0,
            dim1: dim1
        )
        return (hdr, payload)
    }

    struct TreeManifest: Decodable, Equatable {
        let fileCount: Int
        let packSha256: String
        let overlaySha256: String
    }

    struct TreeFile: Equatable {
        let path: String
        let sha256: String
        let data: Data
    }

    struct TarPatchResponse: Decodable, Equatable {
        let ok: Bool
        let appliedWrites: Int
        let appliedDeletes: Int
        let appliedRenames: Int
        let overlaySha256: String
        let fileCount: Int
    }

    // MARK: - POSIX ustar + PAX `delete=1` Tar Patch Encoder

    private static func writeOctal(_ value: Int, width: Int, into buf: inout [UInt8], offset: Int) {
        let oct = String(value, radix: 8)
        let padCount = max(0, (width - 1) - oct.count)
        let padded = String(repeating: "0", count: padCount) + String(oct.suffix(width - 1))
        let bytes = Array(padded.utf8)
        for i in 0..<min(bytes.count, width - 1) {
            buf[offset + i] = bytes[i]
        }
        buf[offset + width - 1] = 0
    }

    private static func makeTarHeader(name: String, size: Int, typeflag: UInt8) -> Data {
        var hdr = [UInt8](repeating: 0, count: 512)
        let nameBytes = Array(name.utf8)
        for i in 0..<min(nameBytes.count, 100) { hdr[i] = nameBytes[i] }
        writeOctal(0o644, width: 8, into: &hdr, offset: 100)
        writeOctal(0, width: 8, into: &hdr, offset: 108)
        writeOctal(0, width: 8, into: &hdr, offset: 116)
        writeOctal(size, width: 12, into: &hdr, offset: 124)
        writeOctal(0, width: 12, into: &hdr, offset: 136)
        for i in 148..<156 { hdr[i] = 0x20 }
        hdr[156] = typeflag
        let ustar = Array("ustar\0".utf8)
        for i in 0..<ustar.count { hdr[257 + i] = ustar[i] }
        hdr[263] = 0x30
        hdr[264] = 0x30
        var sum = 0
        for b in hdr { sum += Int(b) }
        let chk = String(sum, radix: 8)
        let chkPad = String(repeating: "0", count: max(0, 6 - chk.count)) + String(chk.suffix(6))
        let chkBytes = Array(chkPad.utf8)
        for i in 0..<min(6, chkBytes.count) { hdr[148 + i] = chkBytes[i] }
        hdr[154] = 0
        hdr[155] = 0x20
        return Data(hdr)
    }

    private static func pad512(_ data: Data) -> Data {
        let rem = data.count % 512
        if rem == 0 { return data }
        var out = data
        out.append(Data(repeating: 0, count: 512 - rem))
        return out
    }

    private static func encodePaxRecord(key: String, value: String) -> Data {
        let body = " \(key)=\(value)\n"
        var total = body.utf8.count + 1
        while true {
            let cand = "\(total)\(body)"
            if cand.utf8.count == total { return Data(cand.utf8) }
            total = cand.utf8.count
        }
    }

    static func encodeTarPatch(
        writes: [String: Data],
        deletes: Set<String>,
        renames: [String: String] = [:]
    ) throws -> Data {
        var out = Data()
        for path in writes.keys.sorted() {
            guard RepoPackWorkspace.normalizeRelativePath(path) == path else {
                throw NSError(domain: "FenixHttpfs", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe write path: \(path)"])
            }
            var pax = Data()
            if path.utf8.count > 99 { pax.append(encodePaxRecord(key: "path", value: path)) }
            if let renFrom = renames[path] {
                guard RepoPackWorkspace.normalizeRelativePath(renFrom) == renFrom else {
                    throw NSError(domain: "FenixHttpfs", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe rename_from path: \(renFrom)"])
                }
                pax.append(encodePaxRecord(key: "FENIX.rename_from", value: renFrom))
            }
            if !pax.isEmpty {
                out.append(makeTarHeader(name: "PaxHeader/\(path.prefix(80))", size: pax.count, typeflag: 0x78)) // 'x'
                out.append(pad512(pax))
            }
            let payload = writes[path] ?? Data()
            out.append(makeTarHeader(name: String(path.prefix(100)), size: payload.count, typeflag: 0x30)) // '0'
            if !payload.isEmpty { out.append(pad512(payload)) }
        }
        for path in deletes.sorted() where writes[path] == nil {
            guard RepoPackWorkspace.normalizeRelativePath(path) == path else {
                throw NSError(domain: "FenixHttpfs", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe delete path: \(path)"])
            }
            var pax = Data()
            if path.utf8.count > 99 { pax.append(encodePaxRecord(key: "path", value: path)) }
            pax.append(encodePaxRecord(key: "delete", value: "1"))
            pax.append(encodePaxRecord(key: "FENIX.delete", value: "1"))
            out.append(makeTarHeader(name: "PaxHeader/\(path.prefix(80))", size: pax.count, typeflag: 0x78))
            out.append(pad512(pax))
            out.append(makeTarHeader(name: String(path.prefix(100)), size: 0, typeflag: 0x30))
        }
        out.append(Data(repeating: 0, count: 1024))
        return out
    }

    // MARK: - Multipart Tree Parser (`GET /api/fenix/fs/dir/...`)

    static func parseMultipartTree(
        _ data: Data,
        boundary: String = defaultBoundary
    ) throws -> (manifest: TreeManifest, files: [TreeFile]) {
        let delim = Data("--\(boundary)".utf8)
        let sep = Data("\r\n\r\n".utf8)
        var manifest = TreeManifest(fileCount: 0, packSha256: "", overlaySha256: "")
        var files: [TreeFile] = []

        var searchStart = data.startIndex
        while let found = data.range(of: delim, in: searchStart..<data.endIndex) {
            var pos = found.upperBound
            if pos + 2 <= data.endIndex && data[pos] == 0x2d && data[pos + 1] == 0x2d {
                break
            }
            if pos + 2 <= data.endIndex && data[pos] == 0x0d && data[pos + 1] == 0x0a {
                pos += 2
            }
            guard let hdrEnd = data.range(of: sep, in: pos..<data.endIndex) else { break }
            let hdrText = String(data: data[pos..<hdrEnd.lowerBound], encoding: .utf8) ?? ""
            var headers: [String: String] = [:]
            for line in hdrText.components(separatedBy: "\r\n") {
                if let colon = line.firstIndex(of: ":") {
                    let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                    let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                    headers[k] = v
                }
            }
            let contentLen = Int(headers["content-length"] ?? "0") ?? 0
            let bodyStart = hdrEnd.upperBound
            let bodyEnd = min(data.endIndex, bodyStart + max(0, contentLen))
            let partBody = Data(data[bodyStart..<bodyEnd])
            searchStart = bodyEnd

            if headers["x-fenix-manifest"] == "true" {
                manifest = try JSONDecoder().decode(TreeManifest.self, from: partBody)
            } else if let path = headers["x-fenix-path"] {
                files.append(TreeFile(path: path, sha256: headers["x-fenix-sha256"] ?? "", data: partBody))
            }
        }
        return (manifest, files)
    }

    // MARK: - Live HTTPFS Round-Trip Client (`pss1.*` HMAC Bearer Auth)

    static func fetchTree(
        baseURL: URL,
        token: String,
        prefix: String = "",
        useCshmFraming: Bool = false
    ) async throws -> (manifest: TreeManifest, files: [TreeFile]) {
        let cleanPrefix = prefix.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var endpoint = cleanPrefix.isEmpty
            ? baseURL.appendingPathComponent("api/fenix/fs/dir")
            : baseURL.appendingPathComponent("api/fenix/fs/dir/\(cleanPrefix)")
        if useCshmFraming, var comps = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) {
            var q = comps.queryItems ?? []
            q.append(URLQueryItem(name: "framed", value: "cshm"))
            comps.queryItems = q
            if let u = comps.url { endpoint = u }
        }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "GET"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue(useCshmFraming ? "application/x-coalesce-cshm" : "multipart/mixed", forHTTPHeaderField: "Accept")
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
            throw NSError(domain: "FenixHttpfs", code: code, userInfo: [NSLocalizedDescriptionKey: "HTTPFS GET /dir failed (HTTP \(code))"])
        }
        let ct = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
        let multipartBytes: Data
        if useCshmFraming || ct.contains("x-coalesce-cshm") {
            multipartBytes = try decodeCshmFrame(data).payload
        } else {
            multipartBytes = data
        }
        return try parseMultipartTree(multipartBytes)
    }

    static func pushCoWOverlayPatch(
        workspace: RepoPackWorkspace,
        baseURL: URL,
        token: String,
        useCshmFraming: Bool = false,
        generation: UInt64 = 1
    ) async throws -> TarPatchResponse {
        let snap = workspace.snapshotMainOverlayForSync()
        let tarData = try encodeTarPatch(writes: snap.writes, deletes: snap.deletes, renames: snap.renames)
        let endpoint = baseURL.appendingPathComponent("api/fenix/fs/tar")
        var req = URLRequest(url: endpoint)
        req.httpMethod = "PATCH"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if useCshmFraming {
            req.setValue("application/x-coalesce-cshm", forHTTPHeaderField: "Content-Type")
            req.setValue("\(generation)", forHTTPHeaderField: "X-Coalesce-Shm-Gen")
            req.httpBody = try encodeCshmFrame(payload: tarData, generation: generation)
        } else {
            req.setValue("application/x-tar", forHTTPHeaderField: "Content-Type")
            req.httpBody = tarData
        }
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
            let msg = String(data: data, encoding: .utf8) ?? ""
            throw NSError(domain: "FenixHttpfs", code: code, userInfo: [NSLocalizedDescriptionKey: "HTTPFS PATCH /tar failed (HTTP \(code)): \(msg)"])
        }
        return try JSONDecoder().decode(TarPatchResponse.self, from: data)
    }
}
