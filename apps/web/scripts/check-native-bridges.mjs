#!/usr/bin/env node
/**
 * Single-repo native bridge parity verifier (`pnpm --dir apps/web check:native-bridges`, CONSOL-3 #69, #14260, #14323).
 *
 * Verifies that `apps/web/src/client/` and both native mobile hosts:
 *   - iOS (`apps/ios/Sources/{MobileWebViewController,MobileBridgeHost}.swift`)
 *   - Android (`apps/android/app/src/main/java/com/openagents/app/{MainActivity,MobileBridgeHost}.kt`)
 * share identical WebView globals/handlers and implement every literal mobile RPC invoked from TypeScript.
 * (Legacy `apps/openagents-desktop` Swift WKWebView host was removed in #14260; Desktop now uses Electron in `apps/desktop/`.)
 */
import fs from "node:fs"
import path from "node:path"

const WEB_ROOT = process.cwd()
const REPO_ROOT = path.resolve(WEB_ROOT, "../..")

const MOBILE_SWIFT = path.join(REPO_ROOT, "apps/ios/Sources/MobileBridgeHost.swift")
const MOBILE_VC = path.join(REPO_ROOT, "apps/ios/Sources/MobileWebViewController.swift")
const ANDROID_KT = path.join(
  REPO_ROOT,
  "apps/android/app/src/main/java/com/openagents/app/MobileBridgeHost.kt"
)
const ANDROID_MAIN = path.join(
  REPO_ROOT,
  "apps/android/app/src/main/java/com/openagents/app/MainActivity.kt"
)
const CLIENT_DIR = path.join(WEB_ROOT, "src/client")

if (
  !fs.existsSync(MOBILE_SWIFT) ||
  !fs.existsSync(MOBILE_VC) ||
  !fs.existsSync(ANDROID_KT) ||
  !fs.existsSync(ANDROID_MAIN)
) {
  console.log("check:native-bridges skipped (not running inside full OpenAgentsInc/openagents monorepo)")
  process.exit(0)
}

const walkTs = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkTs(full, out)
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full)
  }
  return out
}

const collectLiteralRpcs = (fnNames) => {
  const methods = new Map()
  const namesPattern = fnNames.join("|")
  const re = new RegExp(`\\b(?:${namesPattern})(?:<[^(;]*>)?\\(\\s*"([a-zA-Z0-9._-]+)"`, "g")
  for (const file of walkTs(CLIENT_DIR)) {
    const text = fs.readFileSync(file, "utf8")
    let m
    while ((m = re.exec(text)) !== null) {
      const method = m[1]
      const rel = path.relative(WEB_ROOT, file)
      if (!methods.has(method)) methods.set(method, rel)
    }
  }
  return methods
}

const violations = []

const mobileTs = fs.readFileSync(path.join(CLIENT_DIR, "services/MobileBridge.ts"), "utf8")
const mobileSwift = fs.readFileSync(MOBILE_SWIFT, "utf8")
const mobileVc = fs.readFileSync(MOBILE_VC, "utf8")
const androidKt = fs.readFileSync(ANDROID_KT, "utf8")
const androidMain = fs.readFileSync(ANDROID_MAIN, "utf8")

for (const token of ["__OA_MOBILE_INIT__", "oaMobile"]) {
  if (!mobileTs.includes(token) || !mobileVc.includes(token)) {
    violations.push(
      `iOS bridge channel token "${token}" missing across MobileBridge.ts / MobileWebViewController.swift`
    )
  }
}

for (const token of ["__OA_MOBILE_INIT__", "__oaAndroidBridge"]) {
  if (!mobileTs.includes(token) || !androidMain.includes(token)) {
    violations.push(
      `Android bridge channel token "${token}" missing across MobileBridge.ts / MainActivity.kt`
    )
  }
}

if (
  !mobileTs.includes("__oaMobileRecv") ||
  !mobileSwift.includes("__oaMobileRecv") ||
  !androidKt.includes("__oaMobileRecv")
) {
  violations.push(
    `Mobile response callback "__oaMobileRecv" missing across MobileBridge.ts / MobileBridgeHost.swift / MobileBridgeHost.kt`
  )
}

const mobileRpcs = collectLiteralRpcs(["invokeMobileRpc", "invokeMobileRpcEffect", "invokeHostRpc", "rpc"])
for (const [method, rel] of mobileRpcs) {
  if (!mobileSwift.includes(`"${method}"`)) {
    violations.push(`Mobile RPC "${method}" invoked in ${rel} is missing from MobileBridgeHost.swift`)
  }
  if (!androidKt.includes(`"${method}"`)) {
    violations.push(`Mobile RPC "${method}" invoked in ${rel} is missing from MobileBridgeHost.kt`)
  }
}

if (violations.length > 0) {
  console.error(`check:native-bridges FAILED (${violations.length} violation(s)):`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(
  `check:native-bridges passed (Mobile: ${mobileRpcs.size} RPCs + iOS/Android WebView channels verified in lockstep)`
)
