import Darwin
import Foundation

// MARK: - W4 (#15160): Real Interactive POSIX PTY Terminal Engine + VT Grid + #authority Row Cache
// Bridges macOS `openpty`/`fork` `/bin/zsh` into a zero-flicker character grid rendered by
// `#authority terminal_cell_art.coax` (`hud_stroke` + `hud_tri`) and `Cui3dGlyphAtlas`.

struct TerminalCell {
    var scalar: UInt32 = 32 // space
    var fg: SIMD4<Float> = SIMD4<Float>(0.88, 0.93, 0.97, 1.0)
    var underlineStyle: UInt32 = 0 // 0=none, 1=single, 2=double, 3=curly, 4=dotted, 5=dashed
}

final class PtyTerminalEngine: @unchecked Sendable {
    let cols: Int
    let rows: Int
    private let lock = NSLock()
    private var grid: [TerminalCell]
    private var rowCache: [cui3d_term_row_hash_t]
    private var curCol: Int = 0
    private var curRow: Int = 0
    private var curFg = SIMD4<Float>(0.88, 0.93, 0.97, 1.0)
    private var curUnderline: UInt32 = 0
    private var escState: Int = 0 // 0=normal, 1=ESC, 2=CSI, 3=OSC
    private var csiParams: String = ""
    private var utf8Pending: [UInt8] = []

    private var masterFd: Int32 = -1
    private var childPid: pid_t = -1
    private var readSource: DispatchSourceRead?
    private let ioQueue = DispatchQueue(label: "com.openagents.psionic.pty", qos: .userInteractive)
    var onOutput: (@Sendable () -> Void)?

    init(cols: Int = 88, rows: Int = 12) {
        self.cols = max(20, min(cols, 180))
        self.rows = max(4, min(rows, 48))
        self.grid = Array(repeating: TerminalCell(), count: self.cols * self.rows)
        self.rowCache = Array(repeating: cui3d_term_row_hash_t(), count: self.rows)
    }

    deinit {
        stop()
    }

    var isRunning: Bool {
        lock.lock()
        defer { lock.unlock() }
        return masterFd >= 0
    }

    @discardableResult
    func start(cwd: String) -> Bool {
        lock.lock()
        if masterFd >= 0 {
            lock.unlock()
            return true
        }
        var master: Int32 = -1
        var slave: Int32 = -1
        var ws = winsize(ws_row: UInt16(rows), ws_col: UInt16(cols), ws_xpixel: 0, ws_ypixel: 0)
        guard Darwin.openpty(&master, &slave, nil, nil, &ws) == 0 else {
            lock.unlock()
            return false
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/zsh")
        proc.arguments = ["-l"]
        proc.currentDirectoryURL = URL(fileURLWithPath: cwd)
        var env = ProcessInfo.processInfo.environment
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        env["PSIONIC_TERMINAL"] = "1"
        proc.environment = env
        let slaveHandle = FileHandle(fileDescriptor: slave, closeOnDealloc: true)
        proc.standardInput = slaveHandle
        proc.standardOutput = slaveHandle
        proc.standardError = slaveHandle
        do {
            try proc.run()
        } catch {
            Darwin.close(master)
            lock.unlock()
            return false
        }
        childPid = proc.processIdentifier
        let flags = fcntl(master, F_GETFL)
        _ = fcntl(master, F_SETFL, flags | O_NONBLOCK)
        masterFd = master
        let src = DispatchSource.makeReadSource(fileDescriptor: master, queue: ioQueue)
        src.setEventHandler { [weak self] in
            self?.drainMasterFd()
        }
        src.setCancelHandler {
            Darwin.close(master)
        }
        readSource = src
        src.resume()
        lock.unlock()
        return true
    }

    func stop() {
        lock.lock()
        let src = readSource
        let pid = childPid
        readSource = nil
        masterFd = -1
        childPid = -1
        lock.unlock()
        src?.cancel()
        if pid > 0 {
            kill(pid, SIGHUP)
        }
    }

    func writeInput(_ text: String) {
        let bytes = Array(text.utf8)
        guard !bytes.isEmpty else { return }
        lock.lock()
        let fd = masterFd
        lock.unlock()
        guard fd >= 0 else { return }
        bytes.withUnsafeBytes { raw in
            if let base = raw.baseAddress {
                _ = Darwin.write(fd, base, raw.count)
            }
        }
    }

    private func drainMasterFd() {
        lock.lock()
        let fd = masterFd
        lock.unlock()
        guard fd >= 0 else { return }
        var buf = [UInt8](repeating: 0, count: 4096)
        var gotAny = false
        while true {
            let n = Darwin.read(fd, &buf, buf.count)
            if n > 0 {
                feedBytes(buf.prefix(n))
                gotAny = true
            } else {
                break
            }
        }
        if gotAny {
            onOutput?()
        }
    }

    func feedText(_ s: String) {
        feedBytes(Array(s.utf8)[...])
    }

    func feedBytes(_ slice: ArraySlice<UInt8>) {
        lock.lock()
        defer { lock.unlock() }
        for b in slice {
            if escState == 1 { // after ESC
                if b == 0x5B { // '['
                    escState = 2
                    csiParams = ""
                } else if b == 0x5D { // ']'
                    escState = 3
                } else {
                    escState = 0
                }
                continue
            }
            if escState == 2 { // CSI
                if b >= 0x40 && b <= 0x7E {
                    applyCsi(finalByte: b, params: csiParams)
                    escState = 0
                } else if csiParams.count < 32 {
                    csiParams.append(Character(UnicodeScalar(b)))
                }
                continue
            }
            if escState == 3 { // OSC
                if b == 0x07 || b == 0x5C {
                    escState = 0
                }
                continue
            }
            if b == 0x1B { // ESC
                utf8Pending.removeAll(keepingCapacity: true)
                escState = 1
                continue
            }
            if b == 0x0D { // CR
                curCol = 0
                continue
            }
            if b == 0x0A { // LF
                newline()
                continue
            }
            if b == 0x08 { // BS
                curCol = max(0, curCol - 1)
                continue
            }
            if b == 0x09 { // TAB
                curCol = min(cols - 1, ((curCol / 4) + 1) * 4)
                continue
            }
            if b < 0x20 { continue }
            if b < 0x80 {
                utf8Pending.removeAll(keepingCapacity: true)
                putScalar(UInt32(b))
            } else {
                utf8Pending.append(b)
                let expected: Int = {
                    let lead = utf8Pending[0]
                    if (lead & 0xE0) == 0xC0 { return 2 }
                    if (lead & 0xF0) == 0xE0 { return 3 }
                    if (lead & 0xF8) == 0xF0 { return 4 }
                    return 1
                }()
                if utf8Pending.count >= expected {
                    if let str = String(bytes: utf8Pending, encoding: .utf8),
                       let sc = str.unicodeScalars.first
                    {
                        putScalar(sc.value)
                    }
                    utf8Pending.removeAll(keepingCapacity: true)
                }
            }
        }
        updateRowHashesLocked()
    }

    private func putScalar(_ val: UInt32) {
        if curCol >= cols {
            curCol = 0
            newline()
        }
        let idx = curRow * cols + curCol
        if idx >= 0 && idx < grid.count {
            grid[idx] = TerminalCell(scalar: val, fg: curFg, underlineStyle: curUnderline)
        }
        curCol += 1
    }

    private func newline() {
        if curRow + 1 < rows {
            curRow += 1
        } else {
            // Scroll up 1 row
            for r in 0..<(rows - 1) {
                let dst = r * cols
                let src = (r + 1) * cols
                for c in 0..<cols { grid[dst + c] = grid[src + c] }
            }
            let last = (rows - 1) * cols
            for c in 0..<cols { grid[last + c] = TerminalCell() }
        }
    }

    private func applyCsi(finalByte: UInt8, params: String) {
        let parts = params.split(separator: ";").compactMap { Int($0) }
        switch finalByte {
        case 0x6D: // 'm' SGR
            if parts.isEmpty {
                curFg = SIMD4<Float>(0.88, 0.93, 0.97, 1.0)
                curUnderline = 0
                return
            }
            var i = 0
            while i < parts.count {
                let code = parts[i]
                switch code {
                case 0:
                    curFg = SIMD4<Float>(0.88, 0.93, 0.97, 1.0)
                    curUnderline = 0
                case 4: curUnderline = 1
                case 24: curUnderline = 0
                case 31, 91: curFg = SIMD4<Float>(0.96, 0.42, 0.46, 1.0)
                case 32, 92: curFg = SIMD4<Float>(0.36, 0.90, 0.62, 1.0)
                case 33, 93: curFg = SIMD4<Float>(0.96, 0.80, 0.34, 1.0)
                case 34, 94: curFg = SIMD4<Float>(0.42, 0.72, 0.98, 1.0)
                case 35, 95: curFg = SIMD4<Float>(0.82, 0.56, 0.96, 1.0)
                case 36, 96: curFg = SIMD4<Float>(0.36, 0.86, 0.96, 1.0)
                case 37, 97: curFg = SIMD4<Float>(0.92, 0.95, 0.98, 1.0)
                case 38 where i + 4 < parts.count && parts[i + 1] == 2:
                    curFg = SIMD4<Float>(Float(parts[i + 2]) / 255.0, Float(parts[i + 3]) / 255.0, Float(parts[i + 4]) / 255.0, 1.0)
                    i += 4
                default: break
                }
                i += 1
            }
        case 0x4A: // 'J' erase display
            if (parts.first ?? 0) == 2 {
                for idx in 0..<grid.count { grid[idx] = TerminalCell() }
                curCol = 0; curRow = 0
            }
        case 0x4B: // 'K' erase line
            let base = curRow * cols
            for c in curCol..<cols { grid[base + c] = TerminalCell() }
        case 0x48, 0x66: // 'H'/'f' cursor position
            let r = max(0, min(rows - 1, (parts.first ?? 1) - 1))
            let c = max(0, min(cols - 1, (parts.count > 1 ? parts[1] : 1) - 1))
            curRow = r; curCol = c
        default:
            break
        }
    }

    private func updateRowHashesLocked() {
        rowCache.withUnsafeMutableBufferPointer { cb in
            for r in 0..<rows {
                var h: UInt64 = 14695981039346656037
                let base = r * cols
                for c in 0..<cols {
                    let cell = grid[base + c]
                    h ^= UInt64(cell.scalar) | (UInt64(cell.underlineStyle) << 32)
                    h &*= 1099511628211
                }
                _ = cui3d_app_term_row_cache_update(cb.baseAddress, cb.count, UInt32(r), h)
            }
        }
    }

    func snapshotCells() -> (cols: Int, rows: Int, cells: [TerminalCell], cursorCol: Int, cursorRow: Int, cacheGenerations: UInt32) {
        lock.lock()
        defer { lock.unlock() }
        let gens = rowCache.reduce(UInt32(0)) { $0 &+ $1.generation }
        return (cols, rows, grid, curCol, curRow, gens)
    }

    func setCellUnderlineForTest(row: Int, col: Int, style: UInt32) {
        lock.lock()
        defer { lock.unlock() }
        guard row >= 0 && row < rows && col >= 0 && col < cols else { return }
        grid[row * cols + col].underlineStyle = style
        updateRowHashesLocked()
    }
}
