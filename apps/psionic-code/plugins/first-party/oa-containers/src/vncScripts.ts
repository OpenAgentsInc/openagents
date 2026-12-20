/**
 * First-party `psionic/oa-containers` plugin — RFB/VNC Python fallback scripts,
 * host/port validation, and `buildVncScreenshotDockerArgs`.
 */
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import { pickContainerNum, pickContainerStr } from "./paginationAndSpill.ts"

export const VNC_SCREENSHOT_TOOL_NAME = "vnc_screenshot"
export const VNC_ACTION_TOOL_NAME = "vnc_action"
export const VNC_ACTION_KINDS = ["click", "double_click", "type", "key", "drag"] as const
export type VncActionKind = (typeof VNC_ACTION_KINDS)[number]
export const VNC_DEFAULT_SCREENSHOT_PATH = "/tmp/oa-vnc-latest.png"
export const VNC_PREVIOUS_SCREENSHOT_PATH = "/tmp/oa-vnc-prev.png"
export const VNC_TIMEOUT_MS = 20_000
export const SAFE_VNC_HOST_RE = /^[A-Za-z0-9._-]{1,128}$/
export const SAFE_VNC_KEY_RE = /^[A-Za-z0-9_+.-]{1,64}$/
export const VNC_MAX_TYPE_CHARS = 4_096

export function resolveVncHostAndPort(
  args: Record<string, unknown>,
  binding: SessionContainerBinding
):
  | { readonly ok: true; readonly host: string; readonly port: number }
  | { readonly ok: false; readonly preview: string; readonly content: string } {
  const host = pickContainerStr(args, "host") || binding.vnc?.host || ""
  if (!host || !SAFE_VNC_HOST_RE.test(host)) {
    return {
      ok: false,
      preview: "invalid VNC host",
      content: `Invalid VNC host "${host}". Expected a valid compose service hostname (e.g. "legacy-workstation").`
    }
  }
  const rawPort = pickContainerNum(args, "port")
  const port = rawPort !== undefined ? Math.floor(rawPort) : (binding.vnc?.port ?? 5900)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      preview: "invalid VNC port",
      content: `Invalid VNC port "${String(args["port"])}". Expected an integer between 1 and 65535.`
    }
  }
  return { ok: true, host, port }
}

export const VNC_PYTHON_CAPTURE_SCRIPT = [
  "import socket, struct, sys, zlib",
  "host, port, out_path = sys.argv[1], int(sys.argv[2]), sys.argv[3]",
  "def recvn(s, n):",
  "    buf = bytearray()",
  "    while len(buf) < n:",
  "        chunk = s.recv(n - len(buf))",
  "        if not chunk: raise EOFError('VNC connection closed')",
  "        buf.extend(chunk)",
  "    return bytes(buf)",
  "def png_chunk(tag, data):",
  "    crc = zlib.crc32(tag + data) & 0xffffffff",
  "    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', crc)",
  "sock = socket.create_connection((host, port), timeout=10.0)",
  "sock.settimeout(10.0)",
  "try:",
  "    ver = recvn(sock, 12)",
  "    if not ver.startswith(b'RFB '): raise RuntimeError(f'Not RFB: {ver!r}')",
  "    minor = int(ver[8:11]) if ver[8:11].isdigit() else 8",
  "    proto = b'RFB 003.008\\n' if minor >= 8 else (b'RFB 003.007\\n' if minor == 7 else b'RFB 003.003\\n')",
  "    sock.sendall(proto)",
  "    if minor >= 7:",
  "        nsec = recvn(sock, 1)[0]",
  "        if nsec == 0:",
  "            rlen = struct.unpack('>I', recvn(sock, 4))[0]",
  "            raise RuntimeError(recvn(sock, rlen).decode('utf-8', 'replace'))",
  "        types = list(recvn(sock, nsec))",
  "        if 1 not in types: raise RuntimeError(f'Unsupported VNC security types {types}; install vncdotool for auth')",
  "        sock.sendall(b'\\x01')",
  "        if minor >= 8:",
  "            status = struct.unpack('>I', recvn(sock, 4))[0]",
  "            if status != 0: raise RuntimeError(f'VNC security handshake failed ({status})')",
  "    else:",
  "        stype = struct.unpack('>I', recvn(sock, 4))[0]",
  "        if stype != 1: raise RuntimeError(f'Unsupported RFB 3.3 security type {stype}')",
  "    sock.sendall(b'\\x01')",
  "    init = recvn(sock, 24)",
  "    fb_w, fb_h = struct.unpack('>HH', init[:4])",
  "    name_len = struct.unpack('>I', init[20:24])[0]",
  "    if name_len: recvn(sock, name_len)",
  "    pf = struct.pack('>BBBBHHHBBB3x', 32, 24, 0, 1, 255, 255, 255, 0, 8, 16)",
  "    sock.sendall(b'\\x00\\x00\\x00\\x00' + pf)",
  "    sock.sendall(struct.pack('>BBHi', 2, 0, 1, 0))",
  "    sock.sendall(struct.pack('>BBHHHH', 3, 0, 0, 0, fb_w, fb_h))",
  "    rgb = bytearray(fb_w * fb_h * 3)",
  "    got = False",
  "    while not got:",
  "        mtype = recvn(sock, 1)[0]",
  "        if mtype == 0:",
  "            _, nrects = struct.unpack('>BH', recvn(sock, 3))",
  "            for _ in range(nrects):",
  "                rx, ry, rw, rh, enc = struct.unpack('>HHHHi', recvn(sock, 12))",
  "                if enc != 0: raise RuntimeError(f'Unexpected RFB encoding {enc}')",
  "                raw = recvn(sock, rw * rh * 4)",
  "                for row in range(rh):",
  "                    src = row * rw * 4",
  "                    dst = ((ry + row) * fb_w + rx) * 3",
  "                    for col in range(rw):",
  "                        p = src + col * 4",
  "                        d = dst + col * 3",
  "                        rgb[d] = raw[p]; rgb[d+1] = raw[p+1]; rgb[d+2] = raw[p+2]",
  "            got = True",
  "        elif mtype == 1:",
  "            _, _, ncolors = struct.unpack('>BHH', recvn(sock, 5))",
  "            recvn(sock, ncolors * 6)",
  "        elif mtype == 2:",
  "            pass",
  "        elif mtype == 3:",
  "            _, clen = struct.unpack('>3xI', recvn(sock, 7))",
  "            recvn(sock, clen)",
  "    rows = b''.join(b'\\x00' + bytes(rgb[r*fb_w*3:(r+1)*fb_w*3]) for r in range(fb_h))",
  "    ihdr = struct.pack('>IIBBBBB', fb_w, fb_h, 8, 2, 0, 0, 0)",
  "    png = b'\\x89PNG\\r\\n\\x1a\\n' + png_chunk(b'IHDR', ihdr) + png_chunk(b'IDAT', zlib.compress(rows, 6)) + png_chunk(b'IEND', b'')",
  "    with open(out_path, 'wb') as f: f.write(png)",
  "finally:",
  "    sock.close()"
].join("\n")

export const VNC_PYTHON_DIFF_SCRIPT = [
  "import sys",
  "prev_p, cur_p = sys.argv[1], sys.argv[2]",
  "try:",
  "    from PIL import Image, ImageChops",
  "    a, b = Image.open(prev_p).convert('RGB'), Image.open(cur_p).convert('RGB')",
  "    if a.size != b.size:",
  "        print(f'OA_VNC_DIFF:dimensions changed {a.size[0]}x{a.size[1]} -> {b.size[0]}x{b.size[1]}')",
  "    else:",
  "        diff = ImageChops.difference(a, b)",
  "        bbox = diff.getbbox()",
  "        if bbox is None:",
  "            print('OA_VNC_DIFF:0.00% pixels changed (identical frame)')",
  "        else:",
  "            gray = diff.convert('L')",
  "            hist = gray.histogram()",
  "            total = a.size[0] * a.size[1]",
  "            changed = total - hist[0]",
  "            pct = (changed * 100.0) / max(1, total)",
  "            print(f'OA_VNC_DIFF:{pct:.2f}% pixels changed ({changed}/{total}), bbox={bbox[0]},{bbox[1]}..{bbox[2]},{bbox[3]}')",
  "except Exception:",
  "    with open(prev_p, 'rb') as fa, open(cur_p, 'rb') as fb:",
  "        same = fa.read() == fb.read()",
  "    print('OA_VNC_DIFF:identical frame' if same else 'OA_VNC_DIFF:frame bytes changed')"
].join("\n")

export const VNC_PYTHON_ACTION_SCRIPT = [
  "import json, socket, struct, sys, time",
  "host, port, spec = sys.argv[1], int(sys.argv[2]), json.loads(sys.argv[3])",
  "KEYSYMS = {",
  "  'return': 0xff0d, 'enter': 0xff0d, 'tab': 0xff09, 'escape': 0xff1b, 'esc': 0xff1b,",
  "  'backspace': 0xff08, 'bsp': 0xff08, 'delete': 0xffff, 'del': 0xffff, 'space': 0x0020,",
  "  'home': 0xff50, 'left': 0xff51, 'up': 0xff52, 'right': 0xff53, 'down': 0xff54,",
  "  'page_up': 0xff55, 'pgup': 0xff55, 'page_down': 0xff56, 'pgdn': 0xff56, 'end': 0xff57,",
  "  'shift': 0xffe1, 'lshift': 0xffe1, 'rshift': 0xffe2, 'ctrl': 0xffe3, 'lctrl': 0xffe3,",
  "  'rctrl': 0xffe4, 'alt': 0xffe9, 'lalt': 0xffe9, 'ralt': 0xffea, 'super': 0xffeb, 'meta': 0xffe7,",
  "  'f1': 0xffbe, 'f2': 0xffbf, 'f3': 0xffc0, 'f4': 0xffc1, 'f5': 0xffc2, 'f6': 0xffc3,",
  "  'f7': 0xffc4, 'f8': 0xffc5, 'f9': 0xffc6, 'f10': 0xffc7, 'f11': 0xffc8, 'f12': 0xffc9",
  "}",
  "def recvn(s, n):",
  "    buf = bytearray()",
  "    while len(buf) < n:",
  "        c = s.recv(n - len(buf))",
  "        if not c: raise EOFError('VNC connection closed')",
  "        buf.extend(c)",
  "    return bytes(buf)",
  "def ptr(s, x, y, mask): s.sendall(struct.pack('>BBHH', 5, mask, max(0, x), max(0, y)))",
  "def keyev(s, ks, down): s.sendall(struct.pack('>BB2xI', 4, 1 if down else 0, ks))",
  "def resolve_ks(tok):",
  "    low = tok.lower()",
  "    if low in KEYSYMS: return KEYSYMS[low]",
  "    if len(tok) == 1: return ord(tok)",
  "    raise ValueError(f'Unknown key token: {tok}')",
  "sock = socket.create_connection((host, port), timeout=10.0)",
  "sock.settimeout(10.0)",
  "try:",
  "    ver = recvn(sock, 12)",
  "    minor = int(ver[8:11]) if ver[8:11].isdigit() else 8",
  "    proto = b'RFB 003.008\\n' if minor >= 8 else (b'RFB 003.007\\n' if minor == 7 else b'RFB 003.003\\n')",
  "    sock.sendall(proto)",
  "    if minor >= 7:",
  "        nsec = recvn(sock, 1)[0]",
  "        types = list(recvn(sock, nsec))",
  "        if 1 not in types: raise RuntimeError(f'Unsupported VNC security types {types}')",
  "        sock.sendall(b'\\x01')",
  "        if minor >= 8 and struct.unpack('>I', recvn(sock, 4))[0] != 0: raise RuntimeError('VNC auth failed')",
  "    else:",
  "        if struct.unpack('>I', recvn(sock, 4))[0] != 1: raise RuntimeError('Unsupported RFB 3.3 auth')",
  "    sock.sendall(b'\\x01')",
  "    init = recvn(sock, 24)",
  "    nlen = struct.unpack('>I', init[20:24])[0]",
  "    if nlen: recvn(sock, nlen)",
  "    kind = spec['kind']",
  "    btn_mask = 1 << (int(spec.get('button', 1)) - 1)",
  "    if kind in ('click', 'double_click'):",
  "        x, y = int(spec['x']), int(spec['y'])",
  "        clicks = 2 if kind == 'double_click' else 1",
  "        for i in range(clicks):",
  "            ptr(sock, x, y, 0); ptr(sock, x, y, btn_mask); ptr(sock, x, y, 0)",
  "            if i + 1 < clicks: time.sleep(0.05)",
  "    elif kind == 'drag':",
  "        x, y, ex, ey = int(spec['x']), int(spec['y']), int(spec['endX']), int(spec['endY'])",
  "        ptr(sock, x, y, 0); ptr(sock, x, y, btn_mask)",
  "        for step in range(1, 6):",
  "            nx = x + ((ex - x) * step) // 5; ny = y + ((ey - y) * step) // 5",
  "            ptr(sock, nx, ny, btn_mask); time.sleep(0.015)",
  "        ptr(sock, ex, ey, 0)",
  "    elif kind == 'type':",
  "        for ch in spec['text']:",
  "            ks = 0xff0d if ch == '\\n' else (0xff09 if ch == '\\t' else ord(ch))",
  "            keyev(sock, ks, True); keyev(sock, ks, False)",
  "    elif kind == 'key':",
  "        parts = [p for p in spec['key'].replace('+', '-').split('-') if p]",
  "        syms = [resolve_ks(p) for p in parts]",
  "        for ks in syms: keyev(sock, ks, True)",
  "        for ks in reversed(syms): keyev(sock, ks, False)",
  "    delay_ms = int(spec.get('delayMs', 0))",
  "    if delay_ms > 0: time.sleep(min(2.0, delay_ms / 1000.0))",
  "finally:",
  "    sock.close()"
].join("\n")

export function buildVncScreenshotDockerArgs(options: {
  readonly binding: SessionContainerBinding
  readonly host: string
  readonly port: number
  readonly outputPath: string
  readonly previousPath?: string | undefined
  readonly diffWithPrevious: boolean
  readonly password?: string | undefined
}): ReadonlyArray<string> {
  const prevPath = options.previousPath ?? VNC_PREVIOUS_SCREENSHOT_PATH
  const script = [
    'HOST="$1"; PORT="$2"; OUT="$3"; PREV="$4"; DIFF="$5"',
    'if [ -f "$OUT" ]; then cp -f "$OUT" "$PREV" 2>/dev/null || true; fi',
    "if command -v vncdo >/dev/null 2>&1; then",
    '  if [ -n "${OA_VNC_PASSWORD:-}" ]; then vncdo -s "$HOST::$PORT" -p "$OA_VNC_PASSWORD" capture "$OUT"; else vncdo -s "$HOST::$PORT" capture "$OUT"; fi',
    "elif command -v python3 >/dev/null 2>&1; then",
    `  python3 -c ${JSON.stringify(VNC_PYTHON_CAPTURE_SCRIPT)} "$HOST" "$PORT" "$OUT"`,
    "else",
    '  echo "Neither vncdo (vncdotool) nor python3 is installed in the container." >&2; exit 127',
    "fi",
    'if [ "$DIFF" = "1" ] && [ -f "$PREV" ] && command -v python3 >/dev/null 2>&1; then',
    `  python3 -c ${JSON.stringify(VNC_PYTHON_DIFF_SCRIPT)} "$PREV" "$OUT"`,
    "fi"
  ].join("\n")

  const envArgs = options.password ? ["-e", `OA_VNC_PASSWORD=${options.password}`] : []
  return [
    "exec",
    ...envArgs,
    options.binding.containerName,
    "/bin/sh",
    "-c",
    script,
    "sh",
    options.host,
    String(options.port),
    options.outputPath,
    prevPath,
    options.diffWithPrevious ? "1" : "0"
  ]
}
