// swift-tools-version: 6.4

import Foundation
import PackageDescription

let name = "PsiLocalAI"
let generated = "nitrogen/generated"
let nitroDependencies: [Target.Dependency] = [
  .product(name: "NitroModules", package: "nitro-core")
]
let cxxSettings: [CXXSetting] = [
  .define("DEBUG", .when(configuration: .debug)),
  .define("NDEBUG", .when(configuration: .release)),
  .disableWarning("nullability-extension"),
]
let swiftSources = ["ios", "\(generated)/apple/swift"]
let bridgeSources = ["c++", "PsiLocalAI-Swift-Cxx-Bridge.cpp", "PsiLocalAIAutolinking.cpp"]
// Handwritten C++ in cpp/ is shared with Android and compiles with the generated shared C++.
let userCxxSources = ["cpp"].filter(exists)
let cxxSources = ["\(generated)/shared/c++"] + userCxxSources
func userHeaderSearchPaths(relativeTo targetPath: String) -> [CXXSetting] {
  let packageDirectory = URL(fileURLWithPath: Context.packageDirectory)
  let targetComponents = packageDirectory.appendingPathComponent(targetPath).standardizedFileURL.pathComponents
  return userCxxSources.map { source in
    let sourceURL = packageDirectory.appendingPathComponent(source)
    var isDirectory: ObjCBool = false
    FileManager.default.fileExists(atPath: sourceURL.path, isDirectory: &isDirectory)
    let directory = isDirectory.boolValue ? sourceURL : sourceURL.deletingLastPathComponent()
    let headerComponents = directory.standardizedFileURL.pathComponents
    let commonCount = zip(targetComponents, headerComponents).prefix { $0.0 == $0.1 }.count
    let relativeComponents =
      Array(repeating: "..", count: targetComponents.count - commonCount)
      + headerComponents.dropFirst(commonCount)
    return .headerSearchPath(relativeComponents.isEmpty ? "." : relativeComponents.joined(separator: "/"))
  }
}

// Coax stdlib symbol renames for zealot_gym_bundle.c so its internal cb_*/sha* symbols never
// collide with PsiPlatformCoax's psionic_mobile_core.c (mirrors apps/psionic-mobile/ios/project.yml).
let zealotBundleDefines: [CSetting] = [
  .define("cb_load_be32", to: "zgb_cb_load_be32"),
  .define("cb_load_be64", to: "zgb_cb_load_be64"),
  .define("cb_load_le32", to: "zgb_cb_load_le32"),
  .define("cb_load_le64", to: "zgb_cb_load_le64"),
  .define("cb_store_be32", to: "zgb_cb_store_be32"),
  .define("cb_store_be64", to: "zgb_cb_store_be64"),
  .define("cb_store_le32", to: "zgb_cb_store_le32"),
  .define("cb_store_le64", to: "zgb_cb_store_le64"),
  .define("cb_ct_equal", to: "zgb_cb_ct_equal"),
  .define("cb_ct_select32", to: "zgb_cb_ct_select32"),
  .define("cb_ct_select64", to: "zgb_cb_ct_select64"),
  .define("cb_mask", to: "zgb_cb_mask"),
  .define("cb_span", to: "zgb_cb_span"),
  .define("sha224", to: "zgb_sha224"),
  .define("sha256_info", to: "zgb_sha256_info"),
  .define("sha256_init", to: "zgb_sha256_init"),
  .define("sha256_state_size", to: "zgb_sha256_state_size"),
  .define("sha256_update_limit", to: "zgb_sha256_update_limit"),
]

// Bare-host integration. Nitrogen generates the bindings; this manifest owns the targets.
let package = Package(
  name: name,
  platforms: [.iOS(.v18), .macOS(.v13)],
  products: [
    .library(name: name, targets: ["\(name)Cxx", name, "\(name)SwiftBridge"])
  ],
  dependencies: [
    .package(path: "../nitro-core")
  ],
  targets: [
    .target(
      name: "PsiZealotBundle",
      path: "csrc/zealot-bundle",
      sources: ["zealot_gym_bundle_ios.c", "psi_zgp_pin_compat.c"],
      publicHeadersPath: "include",
      cSettings: zealotBundleDefines + [
        .headerSearchPath("../../vendor-native/zealot/include"),
        .unsafeFlags([
          "-Wno-unused-function",
          "-Wno-unused-variable",
          "-Wno-unknown-attributes",
          "-ffp-contract=off",
          "-fno-fast-math",
          "-Wframe-larger-than=1048576",
        ]),
      ]
    ),
    .target(
      name: "PsiZealotCore",
      dependencies: [.target(name: "PsiZealotBundle")],
      path: "csrc/zealot",
      sources: ["pmc_zealot_ios.c", "pmc_zealot_metal_ios.m"],
      publicHeadersPath: "include",
      cSettings: [
        .define("PSIONIC_ZEALOT_METAL", to: "1"),
        .headerSearchPath("../../vendor-native/zealot/include"),
        .headerSearchPath("../zealot-bundle"),
        .unsafeFlags([
          "-fobjc-arc",
          "-Wno-unused-function",
          "-Wno-unused-variable",
          "-Wno-unused-parameter",
          "-Wno-unknown-attributes",
          "-ffp-contract=off",
          "-fno-fast-math",
        ]),
      ],
      linkerSettings: [
        .linkedFramework("Metal"),
        .linkedFramework("Foundation"),
      ]
    ),
    .target(
      name: "PsiDragoonCore",
      dependencies: [.target(name: "PsiZealotBundle")],
      path: "csrc/dragoon",
      sources: ["dragoon_dq8_ios.c", "pmc_dragoon_ios.c"],
      publicHeadersPath: "include",
      cSettings: [
        .headerSearchPath("../../vendor-native/dragoon/include"),
        .headerSearchPath("../../vendor-native/zealot/include"),
        .unsafeFlags([
          "-Wno-unused-function",
          "-Wno-unused-variable",
          "-Wno-unused-parameter",
          "-Wno-unknown-attributes",
          "-ffp-contract=off",
          "-fno-fast-math",
        ]),
      ]
    ),
    .target(
      name: "\(name)Cxx",
      dependencies: nitroDependencies,
      path: ".",
      exclude: excludes(in: ".", keeping: cxxSources),
      sources: cxxSources,
      publicHeadersPath: "\(generated)/shared/c++/include",
      cxxSettings: cxxSettings + userHeaderSearchPaths(relativeTo: ".")
    ),
    .target(
      name: "\(name)AppleCxx",
      dependencies: [.target(name: "\(name)Cxx")] + nitroDependencies,
      path: "\(generated)/apple/\(name)AppleCxx",
      cxxSettings: cxxSettings
    ),
    .target(
      name: name,
      dependencies: [
        .target(name: "\(name)AppleCxx"),
        .target(name: "PsiZealotCore"),
        .target(name: "PsiDragoonCore"),
      ] + nitroDependencies,
      path: ".",
      exclude: excludes(in: ".", keeping: swiftSources),
      sources: swiftSources,
      cxxSettings: cxxSettings,
      swiftSettings: [
        .swiftLanguageMode(.v5),
        .unsafeFlags(["-strict-concurrency=minimal"]),
        .enableUpcomingFeature("InternalImportsByDefault"),
        .enableUpcomingFeature("MemberImportVisibility"),
        .interoperabilityMode(.Cxx),
        .unsafeFlags(["-Xfrontend", "-clang-header-expose-decls=has-expose-attr-or-stdlib"]),
        .unsafeFlags([
          "-Xfrontend", "-clang-header-expose-module",
          "-Xfrontend", "NitroModules=NitroModules-Swift.h",
        ]),
      ]
    ),
    .target(
      name: "\(name)SwiftBridge",
      dependencies: [.target(name: name), .target(name: "\(name)AppleCxx")] + nitroDependencies,
      path: "\(generated)/apple",
      exclude: excludes(in: "\(generated)/apple", keeping: bridgeSources) + ["c++/include"],
      sources: bridgeSources,
      publicHeadersPath: "c++/include",
      cxxSettings: cxxSettings + userHeaderSearchPaths(relativeTo: "\(generated)/apple") + [
        .unsafeFlags(["-I${GENERATED_MODULEMAP_DIR}", "-fno-modules"])
      ]
    ),
  ],
  cLanguageStandard: .c11,
  cxxLanguageStandard: .cxx20
)

func exists(_ path: String) -> Bool {
  FileManager.default.fileExists(
    atPath: URL(fileURLWithPath: Context.packageDirectory).appendingPathComponent(path).path
  )
}

func excludes(in path: String, keeping sources: [String]) -> [String] {
  var parents: Set<String> = [""]
  for source in sources {
    var components = source.split(separator: "/").dropLast()
    while !components.isEmpty {
      parents.insert(components.joined(separator: "/"))
      components = components.dropLast()
    }
  }
  let root = URL(fileURLWithPath: Context.packageDirectory).appendingPathComponent(path)
  return parents.sorted().flatMap { parent in
    let entries =
      (try? FileManager.default.contentsOfDirectory(
        atPath: root.appendingPathComponent(parent).path)) ?? []
    return entries.sorted().compactMap { entry in
      let entryPath = parent.isEmpty ? entry : "\(parent)/\(entry)"
      return entry.hasPrefix(".") || sources.contains(entryPath) || parents.contains(entryPath)
        ? nil : entryPath
    }
  }
}
