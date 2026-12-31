import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

const APP_NAME = "OpenAgents";
const BUNDLE_ID = "com.openagentsinc.desktop";
const LAUNCHER_STAMP = "v1-openagents";

function setPlistString(plistPath, key, value) {
  const replace = spawnSync("plutil", ["-replace", key, "-string", value, plistPath], {
    encoding: "utf8",
  });
  if (replace.status === 0) return;
  const insert = spawnSync("plutil", ["-insert", key, "-string", value, plistPath], {
    encoding: "utf8",
  });
  if (insert.status !== 0) {
    throw new Error(`plutil failed for ${key}: ${replace.stderr || insert.stderr}`);
  }
}

function resolveBrandedMacElectronBinary() {
  const rawElectronBin = require("electron");
  if (process.platform !== "darwin") {
    return rawElectronBin;
  }

  // `rawElectronBin` is `.../Electron.app/Contents/MacOS/Electron`
  const sourceAppBundle = path.resolve(rawElectronBin, "..", "..", "..");
  if (!sourceAppBundle.endsWith(".app") || !fs.existsSync(sourceAppBundle)) {
    return rawElectronBin;
  }

  const runtimeDir = path.join(desktopDir, ".electron-runtime");
  const targetAppBundle = path.join(runtimeDir, `${APP_NAME}.app`);
  const targetBin = path.join(targetAppBundle, "Contents", "MacOS", "Electron");
  const stampFile = path.join(runtimeDir, ".stamp");
  const expectedStamp = `${LAUNCHER_STAMP}:${sourceAppBundle}`;

  const needsBuild =
    !fs.existsSync(targetBin) ||
    !fs.existsSync(stampFile) ||
    fs.readFileSync(stampFile, "utf8").trim() !== expectedStamp;

  if (needsBuild) {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.rmSync(targetAppBundle, { recursive: true, force: true });

    // Fast APFS copy-on-write clone on macOS (falls back to regular recursive copy).
    const clone = spawnSync("cp", ["-cR", sourceAppBundle, targetAppBundle], { stdio: "ignore" });
    if (clone.status !== 0) {
      execFileSync("cp", ["-R", sourceAppBundle, targetAppBundle], { stdio: "inherit" });
    }

    const plistPath = path.join(targetAppBundle, "Contents", "Info.plist");
    setPlistString(plistPath, "CFBundleName", APP_NAME);
    setPlistString(plistPath, "CFBundleDisplayName", APP_NAME);
    setPlistString(plistPath, "CFBundleIdentifier", BUNDLE_ID);
    setPlistString(plistPath, "CFBundleIconFile", "icon.icns");

    // Copy OpenAgents `.icns` into the bundle so Dock, Cmd+Tab, About, and Notifications use it natively.
    const srcIcns = path.join(desktopDir, "resources", "icon.icns");
    const resDir = path.join(targetAppBundle, "Contents", "Resources");
    if (fs.existsSync(srcIcns) && fs.existsSync(resDir)) {
      fs.copyFileSync(srcIcns, path.join(resDir, "icon.icns"));
      fs.copyFileSync(srcIcns, path.join(resDir, "electron.icns"));
    }

    // Update helper app bundle names so Activity Monitor / macOS UI never show "Electron".
    const frameworksDir = path.join(targetAppBundle, "Contents", "Frameworks");
    if (fs.existsSync(frameworksDir)) {
      for (const entry of fs.readdirSync(frameworksDir)) {
        if (!entry.startsWith("Electron Helper") || !entry.endsWith(".app")) continue;
        const helperPlist = path.join(frameworksDir, entry, "Contents", "Info.plist");
        if (!fs.existsSync(helperPlist)) continue;
        const helperLabel = entry.replace(/^Electron/, APP_NAME).replace(/\.app$/, "");
        setPlistString(helperPlist, "CFBundleName", helperLabel);
        setPlistString(helperPlist, "CFBundleDisplayName", helperLabel);
      }
    }

    // Re-sign ad-hoc so macOS accepts the modified Info.plist cleanly.
    execFileSync(
      "codesign",
      ["--force", "--deep", "--sign", "-", "--timestamp=none", targetAppBundle],
      { stdio: "inherit" },
    );

    fs.writeFileSync(stampFile, expectedStamp);
  }

  return targetBin;
}

const electronBin = resolveBrandedMacElectronBinary();
const extraArgs = process.argv.slice(2);
const entryArgs = extraArgs.length > 0 ? extraArgs : [path.join(desktopDir, "dist/main/index.cjs")];

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronBin, entryArgs, {
  cwd: desktopDir,
  stdio: "inherit",
  env,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
