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

    /// Encodes a canonical 32-byte `CoalesceBinaryPort` `CSHM` v1 binary slot frame (`oa.coalesce.shm.v1`) via C11.
    static func encodeCshmFrame(
        payload: Data,
        generation: UInt64 = 1,
        dtype: UInt8 = 0,
        flags: UInt8 = cshmFlagPayloadCrc,
        dim0: UInt32 = 0,
        dim1: UInt32 = 0
    ) throws -> Data {
        var hdr = [UInt8](repeating: 0, count: cshmHeaderBytes)
        let st = payload.withUnsafeBytes { rawBuf in
            fenix_cshm_pack_header(
                generation, dtype, flags,
                rawBuf.bindMemory(to: UInt8.self).baseAddress, payload.count,
                dim0, dim1, &hdr
            )
        }
        guard st == 0 else {
            throw NSError(domain: "FenixHttpfs", code: Int(st), userInfo: [NSLocalizedDescriptionKey: "CSHM frame pack rejected (\(st))"])
        }
        var out = Data(capacity: cshmHeaderBytes + payload.count)
        out.append(contentsOf: hdr)
        out.append(payload)
        return out
    }

    /// Decodes and verifies a canonical 32-byte `CoalesceBinaryPort` `CSHM` v1 binary slot frame via C11.
    static func decodeCshmFrame(_ frame: Data) throws -> (header: CshmHeader, payload: Data) {
        var ver: UInt16 = 0, dtype: UInt8 = 0, flags: UInt8 = 0
        var gen: UInt64 = 0
        var byteLen: UInt32 = 0, crc: UInt32 = 0, d0: UInt32 = 0, d1: UInt32 = 0
        let st = frame.withUnsafeBytes { rawBuf in
            fenix_cshm_unpack_header(
                rawBuf.bindMemory(to: UInt8.self).baseAddress, frame.count,
                &ver, &dtype, &flags, &gen, &byteLen, &crc, &d0, &d1
            )
        }
        guard st == 0 else {
            throw NSError(domain: "FenixHttpfs", code: Int(st), userInfo: [NSLocalizedDescriptionKey: "Invalid CSHM frame (\(st))"])
        }
        let payload = frame.subdata(in: cshmHeaderBytes..<(cshmHeaderBytes + Int(byteLen)))
        let hdr = CshmHeader(version: ver, dtype: dtype, flags: flags, generation: gen, byteLength: byteLen, fnv1a32: crc, dim0: d0, dim1: d1)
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

    // MARK: - POSIX ustar + PAX `delete=1` Tar Patch Encoder (C11 `fenix_tar_*`)

    private static func appendTarBlock(_ out: inout Data, name: String, payload: Data, typeflag: UInt8) {
        var hdr = [UInt8](repeating: 0, count: 512)
        name.withCString { cName in fenix_tar_write_header(cName, payload.count, typeflag, &hdr) }
        out.append(contentsOf: hdr)
        if !payload.isEmpty {
            out.append(payload)
            let rem = payload.count % 512
            if rem != 0 { out.append(Data(repeating: 0, count: 512 - rem)) }
        }
    }

    private static func appendPaxField(_ pax: inout Data, key: String, value: String) {
        var buf = [CChar](repeating: 0, count: max(128, key.utf8.count + value.utf8.count + 32))
        let n = key.withCString { kPtr in
            value.withCString { vPtr in fenix_tar_encode_pax_record(kPtr, vPtr, &buf, buf.count) }
        }
        if n > 0 {
            buf.withUnsafeBytes { raw in pax.append(raw.bindMemory(to: UInt8.self).baseAddress!, count: n) }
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
            if path.utf8.count > 99 { appendPaxField(&pax, key: "path", value: path) }
            if let renFrom = renames[path] {
                guard RepoPackWorkspace.normalizeRelativePath(renFrom) == renFrom else {
                    throw NSError(domain: "FenixHttpfs", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe rename_from path: \(renFrom)"])
                }
                appendPaxField(&pax, key: "FENIX.rename_from", value: renFrom)
            }
            if !pax.isEmpty { appendTarBlock(&out, name: "PaxHeader/\(path.prefix(80))", payload: pax, typeflag: 0x78) }
            appendTarBlock(&out, name: String(path.prefix(100)), payload: writes[path] ?? Data(), typeflag: 0x30)
        }
        for path in deletes.sorted() where writes[path] == nil {
            guard RepoPackWorkspace.normalizeRelativePath(path) == path else {
                throw NSError(domain: "FenixHttpfs", code: 403, userInfo: [NSLocalizedDescriptionKey: "Unsafe delete path: \(path)"])
            }
            var pax = Data()
            if path.utf8.count > 99 { appendPaxField(&pax, key: "path", value: path) }
            appendPaxField(&pax, key: "delete", value: "1")
            appendPaxField(&pax, key: "FENIX.delete", value: "1")
            appendTarBlock(&out, name: "PaxHeader/\(path.prefix(80))", payload: pax, typeflag: 0x78)
            appendTarBlock(&out, name: String(path.prefix(100)), payload: Data(), typeflag: 0x30)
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
