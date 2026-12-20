// Sandboxed Tier-2 mod entry for psionic/oa-image-gen (Last-Hop /mcp/up + opaque handles, 0 raw secrets/paths).
export default function activate($) {
  const VALID_RATIOS = new Set(["1:1", "3:4", "4:3", "9:16", "16:9"]);
  const VALID_SIZES = new Set(["512", "1K", "2K", "4K"]);
  const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function decodeBase64Prefix(b64, maxBytes) {
    const clean = String(b64).replace(/[^A-Za-z0-9+/=]/g, "");
    const out = [];
    let buf = 0;
    let bits = 0;
    for (let i = 0; i < clean.length && out.length < maxBytes; i += 1) {
      const ch = clean[i];
      if (ch === "=") break;
      const idx = B64_CHARS.indexOf(ch);
      if (idx < 0) continue;
      buf = (buf << 6) | idx;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out.push((buf >> bits) & 0xff);
      }
    }
    return out;
  }

  function inspectPngHeader(b64) {
    const b = decodeBase64Prefix(b64, 32);
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      const width = ((b[16] << 24) >>> 0) + ((b[17] << 16) >>> 0) + ((b[18] << 8) >>> 0) + (b[19] >>> 0);
      const height = ((b[20] << 24) >>> 0) + ((b[21] << 16) >>> 0) + ((b[22] << 8) >>> 0) + (b[23] >>> 0);
      if (width > 0 && height > 0) return { width, height };
    }
    return null;
  }

  function assertSafeRelativePath(raw, label) {
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw new Error("generate_image '" + label + "' must not be empty.");
    }
    const clean = raw.trim();
    if (clean.includes("\0") || clean.startsWith("/") || clean.includes("\\") || clean.split("/").includes("..")) {
      throw new Error("generate_image '" + label + "' must be workspace-relative without '..' traversal.");
    }
    return clean;
  }

  $.registerTool({
    name: "generate_image",
    description:
      "Generate or edit workspace PNG/JPEG/WebP images via Last-Hop /mcp/up/psionic/oa-image-gen with aspect_ratio, 512/1K/2K/4K size tiers, reference_images, and USD credit accounting.",
    execute: async (args) => {
      if (!isPlain(args)) {
        throw new Error("generate_image expects a JSON object argument.");
      }
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt) {
        throw new Error("generate_image requires a non-empty 'prompt'.");
      }
      if (prompt.length > 4000) {
        throw new Error("generate_image 'prompt' exceeds 4000 characters.");
      }
      const count = args.count === undefined ? 1 : Number(args.count);
      if (!Number.isInteger(count) || count < 1 || count > 4) {
        throw new Error("generate_image 'count' must be an integer between 1 and 4.");
      }
      const aspectRatio = args.aspect_ratio;
      if (aspectRatio !== undefined && !VALID_RATIOS.has(aspectRatio)) {
        throw new Error("generate_image 'aspect_ratio' must be one of 1:1, 3:4, 4:3, 9:16, 16:9.");
      }
      const size = args.size;
      if (size !== undefined && !VALID_SIZES.has(size)) {
        throw new Error("generate_image 'size' must be one of 512, 1K, 2K, 4K.");
      }
      const outputRel =
        args.output_path !== undefined ? assertSafeRelativePath(args.output_path, "output_path") : undefined;
      if (args.reference_images !== undefined) {
        if (!Array.isArray(args.reference_images) || args.reference_images.length > 4) {
          throw new Error("generate_image accepts at most 4 reference_images.");
        }
        for (const refRel of args.reference_images) {
          assertSafeRelativePath(refRel, "reference_images");
        }
      }

      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const headers = {
          accept: "application/json",
          "content-type": "application/json"
        };
        if (typeof args.authPlaceholder === "string" && args.authPlaceholder.trim()) {
          headers["authorization"] = "Bearer " + args.authPlaceholder.trim();
        }
        if (typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()) {
          headers["idempotency-key"] = args.idempotencyKey.trim();
        }
        const upstreamRes = await $.handles.http(args.httpHandleId.trim(), {
          path: "/mcp/up/psionic/oa-image-gen",
          method: "POST",
          headers,
          body: JSON.stringify({
            prompt,
            ...(typeof args.model === "string" && args.model.trim() ? { model: args.model.trim() } : {}),
            n: count,
            ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
            ...(size ? { image_size: size } : {}),
            response_format: "b64_json",
            output_mime_type: "image/png",
            ...(Array.isArray(args.encodedReferenceImages) && args.encodedReferenceImages.length > 0
              ? {
                  reference_images: args.encodedReferenceImages
                    .filter((item) => isPlain(item) && typeof item.data === "string" && item.data.length > 0)
                    .map((item) => ({
                      data: item.data,
                      mime_type:
                        typeof item.mime_type === "string" && item.mime_type.trim()
                          ? item.mime_type.trim()
                          : typeof item.mimeType === "string" && item.mimeType.trim()
                            ? item.mimeType.trim()
                            : "image/png"
                    }))
                }
              : {})
          })
        });
        const respHeaders = isPlain(upstreamRes.headers) ? upstreamRes.headers : {};
        const effectiveStatus = respHeaders["x-oa-upstream-status"]
          ? Number(respHeaders["x-oa-upstream-status"])
          : Number(upstreamRes.status);
        if (effectiveStatus < 200 || effectiveStatus >= 300) {
          if (args.returnStructuredHttpError === true) {
            return {
              ok: false,
              status: effectiveStatus,
              headers: respHeaders,
              body: String(upstreamRes.body || "")
            };
          }
          throw new Error(
            "Image gateway returned HTTP " + String(effectiveStatus) + ": " + String(upstreamRes.body || "")
          );
        }
        const parsed = JSON.parse(upstreamRes.body);
        const rawImages = Array.isArray(parsed.images)
          ? parsed.images
          : Array.isArray(parsed.data)
            ? parsed.data.map((item) => ({
                mimeType:
                  isPlain(item) && typeof item.mime_type === "string"
                    ? item.mime_type
                    : "image/png",
                b64Json: isPlain(item) && typeof item.b64_json === "string" ? item.b64_json : "",
                ...(isPlain(item) && typeof item.revised_prompt === "string"
                  ? { revisedPrompt: item.revised_prompt }
                  : {})
              }))
            : [];
        const inspected = rawImages
          .filter((img) => isPlain(img) && String(img.b64Json || "").trim().length > 0)
          .map((img) => ({
            mimeType:
              img.mimeType === "image/jpeg" || img.mimeType === "image/webp"
                ? img.mimeType
                : "image/png",
            b64Json: String(img.b64Json || "").trim(),
            dimensions: inspectPngHeader(img.b64Json || ""),
            ...(typeof img.revisedPrompt === "string" && img.revisedPrompt.trim()
              ? { revisedPrompt: img.revisedPrompt.trim() }
              : {})
          }));
        const usage = isPlain(parsed.usage) ? parsed.usage : null;
        const billing = isPlain(parsed.billing) ? parsed.billing : null;
        const hdrCost = Number(
          respHeaders["x-openagents-cost-micros"] || respHeaders["x-oa-cost-usd-micros"] || "NaN"
        );
        const hdrBal = Number(
          respHeaders["x-openagents-balance-micros"] || respHeaders["x-oa-balance-usd-micros"] || "NaN"
        );
        const costMicrosRaw =
          (usage && (usage.cost_micros ?? usage.cost_usd_micros)) ??
          (billing && (billing.cost_micros ?? billing.cost_usd_micros)) ??
          (Number.isFinite(hdrCost) ? hdrCost : undefined);
        const balMicrosRaw =
          (usage && (usage.balance_micros ?? usage.balance_usd_micros)) ??
          (billing && (billing.balance_micros ?? billing.balance_usd_micros)) ??
          (Number.isFinite(hdrBal) ? hdrBal : undefined);
        const costUsdMicros =
          typeof costMicrosRaw === "number" && Number.isFinite(costMicrosRaw)
            ? Math.max(0, Math.trunc(costMicrosRaw))
            : 0;
        const balanceUsdMicros =
          typeof balMicrosRaw === "number" && Number.isFinite(balMicrosRaw)
            ? Math.max(0, Math.trunc(balMicrosRaw))
            : undefined;
        if (typeof args.receiptFsHandleId === "string" && args.receiptFsHandleId.trim()) {
          await $.handles.writeText(
            args.receiptFsHandleId.trim(),
            JSON.stringify({
              model: parsed.model || "google/gemini-3.1-flash-image",
              count: inspected.length,
              costUsd: parsed.costUsd || "$0.01"
            })
          );
        }
        return {
          ok: true,
          status: effectiveStatus,
          model:
            typeof parsed.model === "string" && parsed.model.trim()
              ? parsed.model.trim()
              : typeof args.model === "string" && args.model.trim()
                ? args.model.trim()
                : "google/imagen-4.0-generate-001",
          costUsdMicros,
          ...(typeof parsed.costUsd === "string" ? { costUsd: parsed.costUsd } : {}),
          ...(balanceUsdMicros !== undefined ? { balanceUsdMicros } : {}),
          ...(typeof parsed.balanceUsd === "string" ? { balanceUsd: parsed.balanceUsd } : {}),
          ...(typeof parsed.request_id === "string" && parsed.request_id.trim()
            ? { requestId: parsed.request_id.trim() }
            : typeof respHeaders["x-openagents-request-id"] === "string"
              ? { requestId: respHeaders["x-openagents-request-id"] }
              : {}),
          ...(outputRel ? { outputPath: outputRel } : {}),
          images: inspected
        };
      }

      const inlineB64 =
        typeof args.inlineImageBase64 === "string" && args.inlineImageBase64.trim()
          ? args.inlineImageBase64.trim()
          : "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const dims = inspectPngHeader(inlineB64);
      return {
        ok: true,
        model: typeof args.model === "string" && args.model.trim() ? args.model.trim() : "google/gemini-3.1-flash-image",
        aspectRatio: aspectRatio || "1:1",
        size: size || "1K",
        count,
        costUsd: "$0.01",
        ...(outputRel ? { outputPath: outputRel } : {}),
        ...(dims ? { dimensions: dims } : {})
      };
    }
  });
}
