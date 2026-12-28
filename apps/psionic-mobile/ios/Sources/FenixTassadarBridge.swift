import CryptoKit
import Foundation

/// Native Tier-0A `/dev/tassadar` Swift wrapper over `#authority fenix-ns-policy.coax`,
/// `vendor/psionic/psionic/platform/psionic-exec-call.c`, and `runtime/local/fenix/fenix-tassadar-bridge.c`
/// (`FTE-v1.1`, #15097). Shared verbatim by macOS Desktop (`0 WebKit / 0 JSC`) and iOS Mobile.
enum FenixTassadarBridge {
    static let dragoonTassadarSidecarMagic = "DQ8V0001"

    enum ClassECoreId {
        static let astDelimBalance = "oa.wasm.ast-delim-balance.v1"
        static let secretEntropyLuhn = "oa.wasm.secret-entropy-luhn.v1"
        static let conservationCheck = "oa.wasm.conservation-check.v1"
        static let diffHunkOffsets = "oa.wasm.diff-hunk-offsets.v1"
    }

    enum TargetCore: Int32 {
        case execVmV1 = 0
        case wasmExecV1 = 1
    }

    enum BindKind: Int32 {
        case bytes = 0
        case bytesPacked3 = 1
        case diffHunks = 2
        case ints = 3
        case astTokens = 4
        case structLayout = 5
    }

    struct BindProjection: Equatable {
        let targetCore: TargetCore
        let bindKind: BindKind
        let cells: [Int32]
        let canonicalBytes: Data
        let bindSpecSha256: String
    }

    struct TrapSnapshot: Codable, Equatable {
        let enabled: Bool
        let pc: Int32
        let last_op: Int32
        let stack_top: [Int64]
        let bind_spec_sha256: String
    }

    struct ExecReceiptV1: Codable, Equatable {
        let schema: String
        let tier: String
        let pack_sha256: String
        let overlay_in_sha256: String
        let bind_spec_sha256: String
        let core_module_sha256: String
        let call_payload_sha256: String
        let exit_code: Int32
        let trap_kind: String
        let fuel_used: Int32
        let exec_ms: Double
        let overlay_out_sha256: String
        let vm_commit_sha256: String
        let trap_snapshot: TrapSnapshot?
        let loss_mask: Int32
    }

    struct EvalOutcome {
        let ok: Bool
        let stdout: String
        let resultXml: String
        let receipt: ExecReceiptV1
    }

    private static func sha256Hex(_ data: Data) -> String {
        var hex = [CChar](repeating: 0, count: 65)
        data.withUnsafeBytes { raw in
            fenix_tassadar_sha256_hex(raw.bindMemory(to: UInt8.self).baseAddress, data.count, &hex)
        }
        return String(cString: hex)
    }

    private static func runBindCall(
        targetCore: TargetCore,
        bindKind: BindKind,
        label: String,
        body: (UnsafeMutablePointer<Int32>, Int, UnsafeMutablePointer<Int>, UnsafeMutablePointer<UInt8>, Int, UnsafeMutablePointer<Int>, UnsafeMutablePointer<CChar>) -> Int32
    ) throws -> BindProjection {
        var cells = [Int32](repeating: 0, count: 512)
        var cellCount = 0
        var canonical = [UInt8](repeating: 0, count: 2064)
        var canonicalLen = 0
        var shaHex = [CChar](repeating: 0, count: 65)
        let st = cells.withUnsafeMutableBufferPointer { cBuf in
            canonical.withUnsafeMutableBufferPointer { bBuf in
                body(cBuf.baseAddress!, cBuf.count, &cellCount, bBuf.baseAddress!, bBuf.count, &canonicalLen, &shaHex)
            }
        }
        guard st == 0 else {
            throw NSError(domain: "FenixTassadar", code: Int(st), userInfo: [NSLocalizedDescriptionKey: "\(label) rejected by #authority policy (status=\(st))"])
        }
        return BindProjection(
            targetCore: targetCore,
            bindKind: bindKind,
            cells: Array(cells.prefix(cellCount)),
            canonicalBytes: Data(canonical.prefix(canonicalLen)),
            bindSpecSha256: String(cString: shaHex)
        )
    }

    static func encodeProjection(targetCore: TargetCore, bindKind: BindKind, cells: [Int32]) -> BindProjection {
        var buf = Data(capacity: 8 + cells.count * 4)
        var tc = UInt32(bitPattern: targetCore.rawValue).littleEndian
        var bk = UInt32(bitPattern: bindKind.rawValue).littleEndian
        withUnsafeBytes(of: &tc) { buf.append(contentsOf: $0) }
        withUnsafeBytes(of: &bk) { buf.append(contentsOf: $0) }
        for c in cells {
            var le = c.littleEndian
            withUnsafeBytes(of: &le) { buf.append(contentsOf: $0) }
        }
        return BindProjection(targetCore: targetCore, bindKind: bindKind, cells: cells, canonicalBytes: buf, bindSpecSha256: sha256Hex(buf))
    }

    // MARK: - Typed `/bind` Projections (C11 `fenix_tassadar_bind_*` + `#authority fenix-ns-policy.coax`)

    static func bindBytes(_ data: Data, off: Int, len: Int, packed3: Bool = false, targetCore: TargetCore = .execVmV1) throws -> BindProjection {
        let kind: BindKind = packed3 ? .bytesPacked3 : .bytes
        return try runBindCall(targetCore: targetCore, bindKind: kind, label: "bind_bytes") { cPtr, cMax, cCnt, bPtr, bMax, bLen, sha in
            data.withUnsafeBytes { raw in
                fenix_tassadar_bind_bytes(
                    targetCore.rawValue, packed3,
                    raw.bindMemory(to: UInt8.self).baseAddress, data.count,
                    Int64(off), Int64(len),
                    cPtr, cMax, cCnt, bPtr, bMax, bLen, sha
                )
            }
        }
    }

    static func bindDiffHunks(before: String, after: String, targetCore: TargetCore = .execVmV1) throws -> BindProjection {
        let bData = Data(before.utf8), aData = Data(after.utf8)
        return try runBindCall(targetCore: targetCore, bindKind: .diffHunks, label: "bind_diff_hunks") { cPtr, cMax, cCnt, bPtr, bMax, bLen, sha in
            bData.withUnsafeBytes { bRaw in
                aData.withUnsafeBytes { aRaw in
                    fenix_tassadar_bind_diff_hunks_text(
                        targetCore.rawValue,
                        bRaw.bindMemory(to: CChar.self).baseAddress, bData.count,
                        aRaw.bindMemory(to: CChar.self).baseAddress, aData.count,
                        cPtr, cMax, cCnt, bPtr, bMax, bLen, sha
                    )
                }
            }
        }
    }

    static func validateDiffHunkStep(
        oldStart: Int32, oldCount: Int32, newStart: Int32, newCount: Int32, minNextOldStart: Int32, runningDelta: Int32
    ) -> Int32 {
        fenix_tassadar_validate_diff_hunk_step(
            Int64(oldStart), Int64(oldCount), Int64(newStart), Int64(newCount), Int64(minNextOldStart), Int64(runningDelta)
        )
    }

    static func bindDiffHunkQuads(_ quads: [Int32], targetCore: TargetCore = .wasmExecV1) throws -> BindProjection {
        try runBindCall(targetCore: targetCore, bindKind: .diffHunks, label: "bind_diff_hunks") { cPtr, cMax, cCnt, bPtr, bMax, bLen, sha in
            quads.withUnsafeBufferPointer { qBuf in
                fenix_tassadar_bind_diff_hunk_quads(
                    targetCore.rawValue, qBuf.baseAddress, quads.count,
                    cPtr, cMax, cCnt, bPtr, bMax, bLen, sha
                )
            }
        }
    }

    static func bindInts(_ values: [Int32], targetCore: TargetCore = .execVmV1) throws -> BindProjection {
        try runBindCall(targetCore: targetCore, bindKind: .ints, label: "bind_ints") { cPtr, cMax, cCnt, bPtr, bMax, bLen, sha in
            values.withUnsafeBufferPointer { vBuf in
                fenix_tassadar_bind_ints(
                    targetCore.rawValue, vBuf.baseAddress, values.count,
                    cPtr, cMax, cCnt, bPtr, bMax, bLen, sha
                )
            }
        }
    }

    static func bindAstTokens(_ source: String, targetCore: TargetCore = .execVmV1) throws -> BindProjection {
        let sData = Data(source.utf8)
        return try runBindCall(targetCore: targetCore, bindKind: .astTokens, label: "bind_ast_tokens") { cPtr, cMax, cCnt, bPtr, bMax, bLen, sha in
            sData.withUnsafeBytes { sRaw in
                fenix_tassadar_bind_ast_tokens(
                    targetCore.rawValue, sRaw.bindMemory(to: CChar.self).baseAddress, sData.count,
                    cPtr, cMax, cCnt, bPtr, bMax, bLen, sha
                )
            }
        }
    }

    static func bindStructLayout(_ fields: [(size: Int32, align: Int32)], targetCore: TargetCore = .execVmV1) throws -> BindProjection {
        let sizes = fields.map(\.size), aligns = fields.map(\.align)
        return try runBindCall(targetCore: targetCore, bindKind: .structLayout, label: "bind_struct_layout") { cPtr, cMax, cCnt, bPtr, bMax, bLen, sha in
            sizes.withUnsafeBufferPointer { szBuf in
                aligns.withUnsafeBufferPointer { alBuf in
                    fenix_tassadar_bind_struct_layout(
                        targetCore.rawValue, szBuf.baseAddress, alBuf.baseAddress, fields.count,
                        cPtr, cMax, cCnt, bPtr, bMax, bLen, sha
                    )
                }
            }
        }
    }

    // MARK: - C11 Evaluators

    private static func cString(from tuplePtr: UnsafeRawPointer, maxLen: Int) -> String {
        let ptr = tuplePtr.assumingMemoryBound(to: CChar.self)
        var n = 0
        while n < maxLen && ptr[n] != 0 { n += 1 }
        return String(decoding: UnsafeBufferPointer(start: UnsafeRawPointer(ptr).assumingMemoryBound(to: UInt8.self), count: n), as: UTF8.self)
    }

    private static func makeOutcome(
        raw: inout FenixTassadarResult,
        tier: String,
        workspace: RepoPackWorkspace?,
        branchId: String?,
        commitArtifactCallId: String? = nil
    ) -> EvalOutcome {
        let packSha = workspace?.packSha256() ?? sha256Hex(Data())
        let overlayInSha = workspace?.overlaySha256(branchId: branchId) ?? sha256Hex(Data())
        let trapKind = withUnsafePointer(to: &raw.trap_kind) { cString(from: $0, maxLen: 32) }
        let stdout = withUnsafePointer(to: &raw.stdout_buf) { cString(from: $0, maxLen: Int(raw.stdout_len)) }
        let resultXml = withUnsafePointer(to: &raw.result_xml) { cString(from: $0, maxLen: Int(raw.result_xml_len)) }
        let coreSha = withUnsafePointer(to: &raw.core_module_sha256) { cString(from: $0, maxLen: 64) }
        let callSha = withUnsafePointer(to: &raw.call_payload_sha256) { cString(from: $0, maxLen: 64) }
        let bindSha = withUnsafePointer(to: &raw.bind_spec_sha256) { cString(from: $0, maxLen: 64) }
        let commitSha = withUnsafePointer(to: &raw.vm_commit_sha256) { cString(from: $0, maxLen: 64) }

        var overlayOutSha = overlayInSha
        if raw.ok, let ws = workspace, let callId = commitArtifactCallId,
           !callId.isEmpty, callId.count <= 64,
           callId.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "_" || $0 == "-" })
        {
            var artJson = [CChar](repeating: 0, count: 8192)
            _ = tier.withCString { tPtr in fenix_tassadar_format_artifact_json(&raw, tPtr, &artJson, artJson.count) }
            _ = try? ws.writeFile(".fenix/artifacts/\(callId).json", content: String(cString: artJson), branchId: branchId)
            overlayOutSha = ws.overlaySha256(branchId: branchId)
        }

        var trapSnap: TrapSnapshot? = nil
        if raw.trap_snapshot_enabled {
            let cnt = max(0, min(Int(raw.trap_stack_top_count), 8))
            var stackTop: [Int64] = []
            withUnsafePointer(to: &raw.trap_stack_top) { ptr in
                let buf = UnsafeRawPointer(ptr).assumingMemoryBound(to: Int64.self)
                for k in 0..<cnt { stackTop.append(buf[k]) }
            }
            trapSnap = TrapSnapshot(enabled: true, pc: raw.trap_pc, last_op: raw.trap_last_op, stack_top: stackTop, bind_spec_sha256: bindSha)
        }

        let receipt = ExecReceiptV1(
            schema: String(cString: fenix_tassadar_receipt_schema_id()),
            tier: tier, pack_sha256: packSha, overlay_in_sha256: overlayInSha,
            bind_spec_sha256: bindSha, core_module_sha256: coreSha, call_payload_sha256: callSha,
            exit_code: raw.exit_code, trap_kind: trapKind, fuel_used: raw.fuel_used,
            exec_ms: raw.exec_ms, overlay_out_sha256: overlayOutSha, vm_commit_sha256: commitSha,
            trap_snapshot: trapSnap, loss_mask: raw.loss_mask
        )
        return EvalOutcome(ok: raw.ok, stdout: stdout, resultXml: resultXml, receipt: receipt)
    }

    static func evalExecVm(
        program: String,
        projection: BindProjection? = nil,
        fuelMax: Int32 = 4096,
        dumpOnTrap: Bool = false,
        workspace: RepoPackWorkspace? = nil,
        branchId: String? = nil,
        commitArtifactCallId: String? = nil
    ) -> EvalOutcome {
        var raw = FenixTassadarResult()
        let progData = Data(program.utf8)
        let cells = projection?.cells ?? []
        let canonical = projection?.canonicalBytes ?? Data()

        progData.withUnsafeBytes { pBuf in
            cells.withUnsafeBufferPointer { cBuf in
                canonical.withUnsafeBytes { bBuf in
                    fenix_tassadar_eval_exec_vm(
                        pBuf.bindMemory(to: CChar.self).baseAddress,
                        progData.count,
                        cBuf.baseAddress,
                        cells.count,
                        bBuf.bindMemory(to: UInt8.self).baseAddress,
                        canonical.count,
                        fuelMax,
                        dumpOnTrap,
                        &raw
                    )
                }
            }
        }
        return makeOutcome(
            raw: &raw,
            tier: "tier0a_exec_vm_v1",
            workspace: workspace,
            branchId: branchId,
            commitArtifactCallId: commitArtifactCallId
        )
    }

    /// Evaluates all 4 Class-E F64 safetensors cores (`oa.wasm.ast-delim-balance.v1`,
    /// `oa.wasm.secret-entropy-luhn.v1`, `oa.wasm.conservation-check.v1`, `oa.wasm.diff-hunk-offsets.v1`).
    static func evalClassEWasmCore(
        coreId: String,
        projection: BindProjection,
        params: [Int32] = [],
        workspace: RepoPackWorkspace? = nil,
        branchId: String? = nil,
        commitArtifactCallId: String? = nil
    ) -> EvalOutcome {
        var raw = FenixTassadarResult()
        coreId.withCString { cidPtr in
            projection.cells.withUnsafeBufferPointer { cBuf in
                projection.canonicalBytes.withUnsafeBytes { bBuf in
                    params.withUnsafeBufferPointer { pBuf in
                        fenix_tassadar_eval_wasm_core(
                            cidPtr,
                            cBuf.baseAddress,
                            projection.cells.count,
                            bBuf.bindMemory(to: UInt8.self).baseAddress,
                            projection.canonicalBytes.count,
                            pBuf.baseAddress,
                            params.count,
                            &raw
                        )
                    }
                }
            }
        }
        return makeOutcome(
            raw: &raw,
            tier: "tier0a_wasm_exec_v1",
            workspace: workspace,
            branchId: branchId,
            commitArtifactCallId: commitArtifactCallId
        )
    }

    static func evalExecCallXml(
        _ xml: String,
        fuelMax: Int32 = 4096,
        workspace: RepoPackWorkspace? = nil,
        branchId: String? = nil
    ) -> EvalOutcome {
        var raw = FenixTassadarResult()
        let data = Data(xml.utf8)
        data.withUnsafeBytes { buf in
            fenix_tassadar_eval_xml(
                buf.bindMemory(to: CChar.self).baseAddress,
                data.count,
                fuelMax,
                &raw
            )
        }
        return makeOutcome(raw: &raw, tier: "tier0a_exec_vm_v1", workspace: workspace, branchId: branchId)
    }

    // MARK: - Cross-Platform 66-Vector Bit-Exact Parity Verifier

    struct ParityFixture: Decodable {
        struct StructField: Decodable { let size: Int32; let align: Int32 }
        struct Vector: Decodable {
            let id: String
            let kind: String
            let coreId: String?
            let program: String?
            let params: [Int64]?
            let bindKind: String
            let targetCore: Int32
            let bytesHex: String?
            let off: Int?
            let len: Int?
            let beforeText: String?
            let afterText: String?
            let hunkQuads: [Int32]?
            let ints: [Int32]?
            let sourceText: String?
            let structFields: [StructField]?
            let fuelMax: Int32?
            let dumpOnTrap: Bool?
        }
        struct Expected: Decodable {
            let id: String
            let ok: Bool
            let exitCode: Int32
            let trapKind: String
            let fuelUsed: Int32
            let stdout: String
            let bindSpecSha256: String
            let vmCommitSha256: String
            let lossMask: Int32
            let trapPc: Int32?
            let trapLastOp: Int32?
        }
        struct Pair: Decodable {
            let vector: Vector
            let expected: Expected
        }
        let vectors: [Pair]
    }

    private static func decodeHex(_ hex: String) -> Data {
        var out = Data(capacity: hex.count / 2)
        let bytes = Array(hex.utf8)
        var i = 0
        while i + 1 < bytes.count {
            func nib(_ b: UInt8) -> UInt8 {
                if b >= 48 && b <= 57 { return b - 48 }
                if b >= 97 && b <= 102 { return b - 87 }
                if b >= 65 && b <= 70 { return b - 55 }
                return 0
            }
            out.append((nib(bytes[i]) << 4) | nib(bytes[i + 1]))
            i += 2
        }
        return out
    }

    static func verifyParityFixture(jsonData: Data) throws -> (passed: Int, total: Int, p95Ms: Double, failures: [String]) {
        let fixture = try JSONDecoder().decode(ParityFixture.self, from: jsonData)
        var passed = 0
        var failures: [String] = []
        var latencies: [Double] = []

        for pair in fixture.vectors {
            let v = pair.vector
            let exp = pair.expected
            let core: TargetCore = v.targetCore == 1 ? .wasmExecV1 : .execVmV1
            let proj: BindProjection?
            switch v.bindKind {
            case "none":
                proj = nil
            case "bind_bytes":
                proj = try bindBytes(decodeHex(v.bytesHex ?? ""), off: v.off ?? 0, len: v.len ?? 0, packed3: false, targetCore: core)
            case "bind_bytes_packed3":
                proj = try bindBytes(decodeHex(v.bytesHex ?? ""), off: v.off ?? 0, len: v.len ?? 0, packed3: true, targetCore: core)
            case "bind_diff_hunks":
                if let quads = v.hunkQuads, !quads.isEmpty, quads.count % 4 == 0 {
                    proj = try bindDiffHunkQuads(quads, targetCore: core)
                } else {
                    proj = try bindDiffHunks(before: v.beforeText ?? "", after: v.afterText ?? "", targetCore: core)
                }
            case "bind_ints":
                proj = try bindInts(v.ints ?? [], targetCore: core)
            case "bind_ast_tokens":
                proj = try bindAstTokens(v.sourceText ?? "", targetCore: core)
            case "bind_struct_layout":
                let fs = (v.structFields ?? []).map { ($0.size, $0.align) }
                proj = try bindStructLayout(fs, targetCore: core)
            default:
                failures.append("\(v.id): unknown bindKind \(v.bindKind)")
                continue
            }

            let out: EvalOutcome
            if v.kind == "exec_vm" {
                out = evalExecVm(
                    program: v.program ?? "",
                    projection: proj,
                    fuelMax: v.fuelMax ?? 4096,
                    dumpOnTrap: v.dumpOnTrap ?? false
                )
            } else {
                guard let p = proj, let cid = v.coreId else {
                    failures.append("\(v.id): missing projection/coreId")
                    continue
                }
                let i32Params = (v.params ?? []).map { Int32(truncatingIfNeeded: $0) }
                out = evalClassEWasmCore(coreId: cid, projection: p, params: i32Params)
            }
            latencies.append(out.receipt.exec_ms)

            var diffs: [String] = []
            if out.ok != exp.ok { diffs.append("ok \(out.ok)!=\(exp.ok)") }
            if out.receipt.exit_code != exp.exitCode { diffs.append("exit \(out.receipt.exit_code)!=\(exp.exitCode)") }
            if out.receipt.trap_kind != exp.trapKind { diffs.append("trap \(out.receipt.trap_kind)!=\(exp.trapKind)") }
            if out.receipt.fuel_used != exp.fuelUsed { diffs.append("fuel \(out.receipt.fuel_used)!=\(exp.fuelUsed)") }
            if out.stdout != exp.stdout { diffs.append("stdout '\(out.stdout)'!='\(exp.stdout)'") }
            if out.receipt.bind_spec_sha256 != exp.bindSpecSha256 { diffs.append("bindSha \(out.receipt.bind_spec_sha256)!=\(exp.bindSpecSha256)") }
            if out.receipt.vm_commit_sha256 != exp.vmCommitSha256 { diffs.append("commitSha \(out.receipt.vm_commit_sha256)!=\(exp.vmCommitSha256)") }
            if out.receipt.loss_mask != exp.lossMask { diffs.append("lossMask \(out.receipt.loss_mask)!=\(exp.lossMask)") }
            if let epc = exp.trapPc, out.receipt.trap_snapshot?.pc != epc { diffs.append("trapPc \(String(describing: out.receipt.trap_snapshot?.pc))!=\(epc)") }
            if let eop = exp.trapLastOp, out.receipt.trap_snapshot?.last_op != eop { diffs.append("trapLastOp \(String(describing: out.receipt.trap_snapshot?.last_op))!=\(eop)") }

            if diffs.isEmpty {
                passed += 1
            } else {
                failures.append("\(v.id): " + diffs.joined(separator: ", "))
            }
        }
        latencies.sort()
        let p95 = latencies.isEmpty ? 0.0 : latencies[min(latencies.count - 1, Int(Double(latencies.count) * 0.95))]
        return (passed, fixture.vectors.count, p95, failures)
    }
}
