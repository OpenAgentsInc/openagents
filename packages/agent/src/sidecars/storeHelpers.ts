// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * Validates a Hugging Face access token: rejects empty strings, control characters,
 * whitespace, and single/double quotes. Never logs the token value.
 */
export function validateHFToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Hugging Face token cannot be empty.");
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || trimmed[i] === '"' || trimmed[i] === "'") {
      throw new Error(
        "Hugging Face token contains invalid whitespace, quotes, or control characters.",
      );
    }
  }
  return trimmed;
}

/**
 * Validates a GGUF v3 checkpoint (magic "GGUF", version 3, architecture "inkling2_loop")
 * or overlay file (GGUF LoRA adapter or Maple safetensors attention overlay).
 * Returns `null` when valid, or an error string otherwise.
 */
export async function validateGGUFHeader(
  filePath: string,
  expectOverlay: boolean,
): Promise<string | null> {
  const baseName = path.basename(filePath);
  let fh: fsp.FileHandle | null = null;
  try {
    fh = await fsp.open(filePath, "r");
    const buf = Buffer.alloc(131_072);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);

    if (head.length < 24) {
      return `${baseName} is too small to be a valid GGUF file.`;
    }

    if (expectOverlay && filePath.toLowerCase().endsWith(".safetensors")) {
      const headerLen = head.readBigUInt64LE(0);
      if (headerLen < 2n || headerLen > 67_108_864n || head[8] !== 0x7b) {
        return `${baseName} is not a valid safetensors attention overlay.`;
      }
      if (!head.includes(Buffer.from("model.llm.layers.0.attn.wq_du.weight", "utf8"))) {
        return `${baseName} is missing Inkling 2 Mini attention overlay tensors.`;
      }
      return null;
    }

    // Magic "GGUF"
    if (
      head[0] !== 0x47 ||
      head[1] !== 0x47 ||
      head[2] !== 0x55 ||
      head[3] !== 0x46
    ) {
      return `${baseName} is not a valid GGUF file (bad magic header).`;
    }

    const version = head.readUInt32LE(4);
    if (version !== 3) {
      return `${baseName} has unsupported GGUF version v${version} (expected v3).`;
    }

    if (expectOverlay) {
      const hasLora =
        head.includes(Buffer.from("lora", "utf8")) ||
        head.includes(Buffer.from("adapter", "utf8"));
      if (!hasLora) {
        return `${baseName} does not appear to be a GGUF LoRA adapter.`;
      }
      return null;
    }

    if (!head.includes(Buffer.from("inkling2_loop", "utf8"))) {
      return `${baseName} is not an Inkling 2 Mini checkpoint (expected GGUF v3 architecture 'inkling2_loop').`;
    }
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Could not open ${baseName} to validate GGUF header: ${message}`;
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function writeAtomicFile(filePath: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  try {
    await fsp.writeFile(tmpPath, content, "utf8");
    await fsp.rename(tmpPath, filePath);
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}
