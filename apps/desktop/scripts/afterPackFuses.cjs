"use strict";

/**
 * electron-builder `afterPack` hook:
 *   1. Burns canonical Electron V1 security fuses from `security/electron-fuses.json`
 *      into the packaged Electron binary and verifies the fuse wire fail-closed.
 *   2. Keeps `psionic-bin/` (darwin-arm64 Metal sidecars) only on macOS arm64 builds,
 *      stripping it cleanly from Intel macOS, Windows, and Linux bundles.
 *   3. Signs nested macOS arm64 Psionic sidecar executables with Developer ID +
 *      Hardened Runtime before outer `.app` bundle sealing and Apple notarization.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const FUSES_POLICY_PATH = path.resolve(__dirname, "../security/electron-fuses.json");
const MAC_ENTITLEMENTS_PATH = path.resolve(__dirname, "../resources/mac/entitlements.mac.plist");

function resolveElectronBinaryPath(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  const productFilename = packager.appInfo.productFilename;

  if (electronPlatformName === "darwin") {
    return path.join(appOutDir, `${productFilename}.app`);
  }
  if (electronPlatformName === "win32") {
    return path.join(appOutDir, `${productFilename}.exe`);
  }
  const executableName = packager.executableName || productFilename;
  return path.join(appOutDir, executableName);
}

function loadFusePolicy(policyPath = FUSES_POLICY_PATH) {
  if (!fs.existsSync(policyPath)) {
    throw new Error(`[afterPackFuses] Missing Electron fuses policy at ${policyPath}`);
  }
  const raw = fs.readFileSync(policyPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`[afterPackFuses] Invalid Electron fuses policy object in ${policyPath}`);
  }
  if (parsed.fuseVersion !== "V1") {
    throw new Error(
      `[afterPackFuses] Unsupported fuseVersion "${String(parsed.fuseVersion)}" (expected "V1")`,
    );
  }
  if (!parsed.fuses || typeof parsed.fuses !== "object" || Array.isArray(parsed.fuses)) {
    throw new Error(`[afterPackFuses] Missing "fuses" map in ${policyPath}`);
  }
  return parsed.fuses;
}

function resolveMacSigningIdentity() {
  const raw = (process.env.CSC_NAME || "").trim();
  if (!raw) return null;
  if (
    raw === "-" ||
    /^[0-9a-fA-F]{40}$/.test(raw) ||
    /^(Developer ID Application|Apple Development|Apple Distribution):/.test(raw)
  ) {
    return raw;
  }
  return `Developer ID Application: ${raw}`;
}

function signNestedMacPsionicBinaries(resourcesDir, identity) {
  const binDir = path.join(resourcesDir, "psionic-bin");
  if (!fs.existsSync(binDir)) return 0;
  let signedCount = 0;
  for (const entry of fs.readdirSync(binDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".metal") || entry.name.endsWith(".json")) continue;
    const full = path.join(binDir, entry.name);
    const stat = fs.statSync(full);
    if ((stat.mode & 0o111) === 0) continue;
    fs.chmodSync(full, 0o755);
    const args = [
      "--force",
      "--options",
      "runtime",
      ...(identity === "-" ? [] : ["--timestamp"]),
      "--entitlements",
      MAC_ENTITLEMENTS_PATH,
      "--sign",
      identity,
      full,
    ];
    execFileSync("codesign", args, { stdio: "inherit" });
    signedCount += 1;
  }
  return signedCount;
}

module.exports = async function afterPackFuses(context) {
  const { flipFuses, getCurrentFuseWire, FuseState, FuseVersion, FuseV1Options } =
    await import("@electron/fuses");
  const { Arch } = require("electron-builder");

  const archName = Arch[context.arch];
  const isDarwinArm64 = context.electronPlatformName === "darwin" && archName === "arm64";
  const resourcesDir = context.packager.getResourcesDir(context.appOutDir);
  const psionicBinDir = path.join(resourcesDir, "psionic-bin");

  // Only darwin-arm64 ships native Apple Metal sidecars; strip them from x64/win/linux targets
  // while keeping breez-sdk-spark WASM if present.
  if (!isDarwinArm64 && fs.existsSync(psionicBinDir)) {
    for (const entry of fs.readdirSync(psionicBinDir, { withFileTypes: true })) {
      if (entry.name === "breez-sdk-spark") continue;
      fs.rmSync(path.join(psionicBinDir, entry.name), { recursive: true, force: true });
    }
    console.log(
      `[afterPackFuses] Stripped darwin-arm64 Metal sidecars from ${context.electronPlatformName}-${archName}`,
    );
  }

  const policyFuses = loadFusePolicy();
  const electronBinaryPath = resolveElectronBinaryPath(context);

  if (!fs.existsSync(electronBinaryPath)) {
    throw new Error(`[afterPackFuses] Packed Electron binary not found at ${electronBinaryPath}`);
  }

  const signIdentity =
    context.electronPlatformName === "darwin" ? resolveMacSigningIdentity() : null;

  const fuseConfig = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: context.electronPlatformName === "darwin" && !signIdentity,
  };

  const entries = Object.entries(policyFuses);
  if (entries.length === 0) {
    throw new Error("[afterPackFuses] Electron fuses policy defines zero fuses.");
  }

  for (const [fuseName, fuseValue] of entries) {
    const fuseOptionIndex = FuseV1Options[fuseName];
    if (typeof fuseOptionIndex !== "number") {
      throw new Error(`[afterPackFuses] Unknown Electron V1 fuse "${fuseName}" in policy.`);
    }
    if (typeof fuseValue !== "boolean") {
      throw new Error(
        `[afterPackFuses] Fuse "${fuseName}" must be boolean (got ${typeof fuseValue}).`,
      );
    }
    fuseConfig[fuseOptionIndex] = fuseValue;
  }

  const sentinelCount = await flipFuses(electronBinaryPath, fuseConfig);

  // Fail closed: read back the fuse wire and verify every policy fuse burned cleanly.
  const actualWire = await getCurrentFuseWire(electronBinaryPath);
  for (const [fuseName, expectedBool] of entries) {
    const fuseOptionIndex = FuseV1Options[fuseName];
    const expectedState = expectedBool ? FuseState.ENABLE : FuseState.DISABLE;
    const actualState = actualWire[fuseOptionIndex];
    if (actualState !== expectedState) {
      throw new Error(
        `[afterPackFuses] Fuse "${fuseName}" verification mismatch: expected ${expectedState}, got ${actualState}`,
      );
    }
  }

  if (isDarwinArm64 && signIdentity) {
    const signedCount = signNestedMacPsionicBinaries(resourcesDir, signIdentity);
    console.log(
      `[afterPackFuses] Signed ${signedCount} nested darwin-arm64 Psionic sidecar(s) with ${signIdentity}`,
    );
  }

  console.log(
    `[afterPackFuses] Verified ${entries.length} Electron V1 fuses across ${sentinelCount} binary slice(s) (${context.electronPlatformName}-${archName}): ${electronBinaryPath}`,
  );
};
