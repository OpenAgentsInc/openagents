#!/usr/bin/env node
/**
 * Single-repo native bridge parity verifier (`pnpm --dir web check:native-bridges`, CONSOL-3 #69).
 *
 * Verifies that `web/src/client/services/{DesktopBridge,MobileBridge}.ts` and native Swift hosts
 * (`apps/openagents-desktop/{DesktopWebWindow,DesktopBridgeHost}.swift` and
 * `apps/openagents-ios/Sources/{MobileWebViewController,MobileBridgeHost}.swift`)
 * share identical WKWebView globals/handlers and handle every required RPC invoked from TypeScript.
 */
import fs from "node:fs"
import path from "node:path"

const WEB_ROOT = process.cwd()
const REPO_ROOT = path.resolve(WEB_ROOT, "..")

const DESKTOP_SWIFT = path.join(REPO_ROOT, "apps/openagents-desktop/DesktopBridgeHost.swift")
const DESKTOP_WINDOW = path.join(REPO_ROOT, "apps/openagents-desktop/DesktopWebWindow.swift")
const MOBILE_SWIFT = path.join(REPO_ROOT, "apps/openagents-ios/Sources/MobileBridgeHost.swift")
const MOBILE_VC = path.join(REPO_ROOT, "apps/openagents-ios/Sources/MobileWebViewController.swift")
const CLIENT_DIR = path.join(WEB_ROOT, "src/client")

if (
  !fs.existsSync(DESKTOP_SWIFT) ||
  !fs.existsSync(DESKTOP_WINDOW) ||
  !fs.existsSync(MOBILE_SWIFT) ||
  !fs.existsSync(MOBILE_VC)
) {
  console.log("check:native-bridges skipped (not running inside full OpenAgentsInc/openagents monorepo)")
  process.exit(0)
}

/**
 * Desktop RPCs intentionally guarded with graceful browser fallback on hosts that do not expose them yet.
 */
const OPTIONAL_FALLBACK_DESKTOP_RPCS = new Set([
  "shell.openExternal",
  "workspace.openInEditor",
  "account.connectGitHub",
  "http.sseClose"
])

const walkTs = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkTs(full, out)
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full)
  }
  return out
}

const collectLiteralRpcs = (fnName) => {
  const methods = new Map()
  const re = new RegExp(`\\b${fnName}\\(\\s*"([a-zA-Z0-9._-]+)"`, "g")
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

const desktopTs = fs.readFileSync(path.join(CLIENT_DIR, "services/DesktopBridge.ts"), "utf8")
const desktopSwift = fs.readFileSync(DESKTOP_SWIFT, "utf8")
const desktopWindow = fs.readFileSync(DESKTOP_WINDOW, "utf8")
for (const token of ["__OA_DESKTOP_INIT__", "oaDesktop"]) {
  if (!desktopTs.includes(token) || !desktopWindow.includes(token)) {
    violations.push(`Desktop bridge channel token "${token}" missing across DesktopBridge.ts / DesktopWebWindow.swift`)
  }
}

const mobileTs = fs.readFileSync(path.join(CLIENT_DIR, "services/MobileBridge.ts"), "utf8")
const mobileSwift = fs.readFileSync(MOBILE_SWIFT, "utf8")
const mobileVc = fs.readFileSync(MOBILE_VC, "utf8")
for (const token of ["__OA_MOBILE_INIT__", "oaMobile"]) {
  if (!mobileTs.includes(token) || !mobileVc.includes(token)) {
    violations.push(`Mobile bridge channel token "${token}" missing across MobileBridge.ts / MobileWebViewController.swift`)
  }
}

const desktopRpcs = collectLiteralRpcs("invokeDesktopRpc")
for (const [method, rel] of desktopRpcs) {
  if (OPTIONAL_FALLBACK_DESKTOP_RPCS.has(method)) continue
  if (!desktopSwift.includes(`"${method}"`)) {
    violations.push(`Desktop RPC "${method}" invoked in ${rel} is missing from DesktopBridgeHost.swift`)
  }
}

const mobileRpcs = collectLiteralRpcs("invokeMobileRpc")
for (const [method, rel] of mobileRpcs) {
  if (!mobileSwift.includes(`"${method}"`)) {
    violations.push(`Mobile RPC "${method}" invoked in ${rel} is missing from MobileBridgeHost.swift`)
  }
}

if (violations.length > 0) {
  console.error(`check:native-bridges FAILED (${violations.length} violation(s)):`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(
  `check:native-bridges passed (Desktop: ${desktopRpcs.size} RPCs + Mobile: ${mobileRpcs.size} RPCs + WKWebView channels verified in lockstep)`
)
