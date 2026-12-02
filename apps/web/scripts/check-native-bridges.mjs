#!/usr/bin/env node
/**
 * Single-repo native bridge parity verifier (`pnpm --dir web check:native-bridges`, CONSOL-3 #69, #14260).
 *
 * Verifies that `web/src/client/services/MobileBridge.ts` and the native iOS Swift host
 * (`apps/openagents-ios/Sources/{MobileWebViewController,MobileBridgeHost}.swift`)
 * share identical WKWebView globals/handlers and handle every required RPC invoked from TypeScript.
 * (Legacy `apps/openagents-desktop` Swift WKWebView host was removed in #14260; Desktop now uses Electron in `apps/desktop/`.)
 */
import fs from "node:fs"
import path from "node:path"

const WEB_ROOT = process.cwd()
const REPO_ROOT = path.resolve(WEB_ROOT, "../..")

const MOBILE_SWIFT = path.join(REPO_ROOT, "apps/openagents-ios/Sources/MobileBridgeHost.swift")
const MOBILE_VC = path.join(REPO_ROOT, "apps/openagents-ios/Sources/MobileWebViewController.swift")
const CLIENT_DIR = path.join(WEB_ROOT, "src/client")

if (!fs.existsSync(MOBILE_SWIFT) || !fs.existsSync(MOBILE_VC)) {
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

const mobileTs = fs.readFileSync(path.join(CLIENT_DIR, "services/MobileBridge.ts"), "utf8")
const mobileSwift = fs.readFileSync(MOBILE_SWIFT, "utf8")
const mobileVc = fs.readFileSync(MOBILE_VC, "utf8")
for (const token of ["__OA_MOBILE_INIT__", "oaMobile"]) {
  if (!mobileTs.includes(token) || !mobileVc.includes(token)) {
    violations.push(`Mobile bridge channel token "${token}" missing across MobileBridge.ts / MobileWebViewController.swift`)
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
  `check:native-bridges passed (Mobile: ${mobileRpcs.size} RPCs + WKWebView channels verified in lockstep)`
)
