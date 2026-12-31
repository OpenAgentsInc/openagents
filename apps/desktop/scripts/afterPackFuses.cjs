"use strict";

/**
 * electron-builder `afterPack` hook: burns canonical Electron V1 security fuses
 * from `security/electron-fuses.json` into the packaged Electron binary and
 * verifies the resulting fuse wire before code signing / DMG creation.
 */
const fs = require("node:fs");
const path = require("node:path");

const FUSES_POLICY_PATH = path.resolve(__dirname, "../security/electron-fuses.json");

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

module.exports = async function afterPackFuses(context) {
  const { flipFuses, getCurrentFuseWire, FuseState, FuseVersion, FuseV1Options } =
    await import("@electron/fuses");

  const policyFuses = loadFusePolicy();
  const electronBinaryPath = resolveElectronBinaryPath(context);

  if (!fs.existsSync(electronBinaryPath)) {
    throw new Error(`[afterPackFuses] Packed Electron binary not found at ${electronBinaryPath}`);
  }

  const fuseConfig = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: context.electronPlatformName === "darwin",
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

  console.log(
    `[afterPackFuses] Verified ${entries.length} Electron V1 fuses across ${sentinelCount} binary slice(s): ${electronBinaryPath}`,
  );
};
