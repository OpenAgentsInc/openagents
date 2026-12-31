internal import CoreText
internal import Foundation
internal import NitroLayout
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

/// Non-scrolling, auto-sizing `UITextView` that renders attributed Markdown using
/// CoreText/TextKit with native text selection, clickable URLs, and inline citation pills.
final class OAMarkdownTextView: UITextView, UITextViewDelegate {
  var onLinkPress: ((String) -> Void)?
  var onCitationPress: ((String) -> Void)?

  init() {
    super.init(frame: .zero, textContainer: nil)
    isEditable = false
    isSelectable = true
    isScrollEnabled = false
    backgroundColor = .clear
    isOpaque = false
    textContainerInset = .zero
    textContainer.lineFragmentPadding = 0
    dataDetectorTypes = []
    adjustsFontForContentSizeCategory = false
    showsVerticalScrollIndicator = false
    showsHorizontalScrollIndicator = false
    delegate = self
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  func textView(
    _ textView: UITextView,
    primaryActionFor textItem: UITextItem,
    defaultAction: UIAction
  ) -> UIAction? {
    guard case .link(let url) = textItem.content else {
      return defaultAction
    }
    if url.scheme == "oacite" {
      let rawId = (url.host ?? url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")))
        .removingPercentEncoding ?? ""
      let citation = rawId.hasPrefix("#") ? rawId : "#\(rawId)"
      return UIAction { [weak self] _ in
        self?.onCitationPress?(citation)
      }
    }
    let urlString = url.absoluteString
    return UIAction { [weak self] _ in
      if let handler = self?.onLinkPress {
        handler(urlString)
      } else {
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
      }
    }
  }
}

/// Resolves bundled `Psionic Sans` and `Psionic Mono` faces exclusively via Nitro UI
/// `NSDataAsset` entries, bundled variable TTF files, or `UIAppFonts` PostScript names.
private enum PsionicFontResolver {
  enum Family {
    case sansRegular
    case sansMedium
    case sansBold
    case monoRegular
    case monoMedium
  }

  private static var descriptorCache: [String: CTFontDescriptor] = [:]
  private static var variableSansDescriptor: CTFontDescriptor?
  private static var variableMonoDescriptor: CTFontDescriptor?
  private static var loadedVariableFonts = false

  static func resolve(
    family: Family,
    size: CGFloat,
    assetName: String
  ) -> UIFont {
    let clampedSize = max(9.0, size)

    // 1. Prefer exact static weight FontAsset passed from Nitro UI JS (`PSIONIC_FONTS`).
    if !assetName.isEmpty, let desc = loadAssetDescriptor(named: assetName) {
      return CTFontCreateWithFontDescriptor(desc, clampedSize, nil) as UIFont
    }

    // 2. Fall back to bundled variable TTF in Bundle.main with explicit `wght` variation axis.
    ensureVariableFontsLoaded()
    switch family {
    case .sansRegular:
      if let base = variableSansDescriptor {
        return makeVariableFont(from: base, weight: 400, size: clampedSize)
      }
      if let f = UIFont(name: "PsionicSans-Regular", size: clampedSize) { return f }
    case .sansMedium:
      if let base = variableSansDescriptor {
        return makeVariableFont(from: base, weight: 500, size: clampedSize)
      }
      if let f = UIFont(name: "PsionicSans-Medium", size: clampedSize)
        ?? UIFont(name: "PsionicSans-Regular", size: clampedSize) { return f }
    case .sansBold:
      if let base = variableSansDescriptor {
        return makeVariableFont(from: base, weight: 700, size: clampedSize)
      }
      if let f = UIFont(name: "Psionic-SansVariable-Bold", size: clampedSize)
        ?? UIFont(name: "PsionicSans-Bold", size: clampedSize)
        ?? UIFont(name: "PsionicSans-Regular", size: clampedSize) { return f }
    case .monoRegular:
      if let base = variableMonoDescriptor {
        return makeVariableFont(from: base, weight: 400, size: clampedSize)
      }
      if let f = UIFont(name: "PsionicMono-Regular", size: clampedSize) { return f }
    case .monoMedium:
      if let base = variableMonoDescriptor {
        return makeVariableFont(from: base, weight: 500, size: clampedSize)
      }
      if let f = UIFont(name: "PsionicMono-Medium", size: clampedSize)
        ?? UIFont(name: "PsionicMono-Regular", size: clampedSize) { return f }
    }

    // Last-resort safety fallback only if a synthetic host lacks all bundled Psionic fonts.
    switch family {
    case .monoRegular, .monoMedium:
      return UIFont.monospacedSystemFont(ofSize: clampedSize, weight: .regular)
    case .sansBold:
      return UIFont.systemFont(ofSize: clampedSize, weight: .bold)
    case .sansMedium:
      return UIFont.systemFont(ofSize: clampedSize, weight: .medium)
    case .sansRegular:
      return UIFont.systemFont(ofSize: clampedSize, weight: .regular)
    }
  }

  private static func loadAssetDescriptor(named name: String) -> CTFontDescriptor? {
    if let cached = descriptorCache[name] {
      return cached
    }
    guard let asset = NSDataAsset(name: name) else {
      return nil
    }
    guard let desc = CTFontManagerCreateFontDescriptorFromData(asset.data as CFData) else {
      return nil
    }
    descriptorCache[name] = desc
    return desc
  }

  private static func ensureVariableFontsLoaded() {
    guard !loadedVariableFonts else { return }
    loadedVariableFonts = true
    variableSansDescriptor = loadBundledDescriptor(resource: "PsionicSans-Variable", ext: "ttf")
    variableMonoDescriptor = loadBundledDescriptor(resource: "PsionicMono-Variable", ext: "ttf")
  }

  private static func loadBundledDescriptor(resource: String, ext: String) -> CTFontDescriptor? {
    let url =
      Bundle.main.url(forResource: resource, withExtension: ext, subdirectory: "Fonts")
      ?? Bundle.main.url(forResource: resource, withExtension: ext)
    guard let url, let data = try? Data(contentsOf: url) else {
      return nil
    }
    return CTFontManagerCreateFontDescriptorFromData(data as CFData)
  }

  private static func makeVariableFont(
    from base: CTFontDescriptor,
    weight: Double,
    size: CGFloat
  ) -> UIFont {
    // OpenType `'wght'` axis tag = 0x77676874 (2003265652)
    let wghtAxis = NSNumber(value: 0x77676874 as UInt32)
    let variations: [NSNumber: NSNumber] = [wghtAxis: NSNumber(value: weight)]
    let attrs: [CFString: Any] = [kCTFontVariationAttribute: variations]
    let varied = CTFontDescriptorCreateCopyWithAttributes(base, attrs as CFDictionary)
    return CTFontCreateWithFontDescriptor(varied, size, nil) as UIFont
  }
}

private enum OAColorParser {
  static func parse(_ hex: String, fallback: UIColor) -> UIColor {
    var cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.hasPrefix("#") {
      cleaned.removeFirst()
    }
    guard cleaned.count == 6 || cleaned.count == 8,
          let value = UInt64(cleaned, radix: 16) else {
      return fallback
    }
    if cleaned.count == 6 {
      let r = CGFloat((value >> 16) & 0xFF) / 255.0
      let g = CGFloat((value >> 8) & 0xFF) / 255.0
      let b = CGFloat(value & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    } else {
      let r = CGFloat((value >> 24) & 0xFF) / 255.0
      let g = CGFloat((value >> 16) & 0xFF) / 255.0
      let b = CGFloat((value >> 8) & 0xFF) / 255.0
      let a = CGFloat(value & 0xFF) / 255.0
      return UIColor(red: r, green: g, blue: b, alpha: a)
    }
  }
}

private struct OAMarkdownRenderConfig {
  let fontSize: CGFloat
  let lineHeight: CGFloat
  let textColor: UIColor
  let accentColor: UIColor
  let codeBackgroundColor: UIColor
  let mutedColor: UIColor
  let citationBackgroundColor: UIColor
  let alignment: NSTextAlignment
  let sansRegular: UIFont
  let sansMedium: UIFont
  let sansBold: UIFont
  let monoRegular: UIFont
  let monoCitation: UIFont
}

private enum OAMarkdownAttributedBuilder {
  private static let inlineRegex: NSRegularExpression = {
    let pattern =
      #"(`[^`\n]+`|\[[^\]\n]+\]\(https?://[^)\s]+\)|\[#([0-9]{1,8})\](?!\()|~~[^~\n]+~~|\*\*[^*\n]+\*\*|https?://[^\s<>]+|\*[^*\n]+\*)"#
    return try! NSRegularExpression(pattern: pattern, options: [])
  }()

  static func build(markdown: String, config: OAMarkdownRenderConfig) -> NSAttributedString {
    let output = NSMutableAttributedString()
    let paragraphStyle = NSMutableParagraphStyle()
    paragraphStyle.minimumLineHeight = config.lineHeight
    paragraphStyle.lineBreakMode = .byWordWrapping
    paragraphStyle.alignment = config.alignment
    paragraphStyle.paragraphSpacing = 4

    let baseAttrs: [NSAttributedString.Key: Any] = [
      .font: config.sansRegular,
      .foregroundColor: config.textColor,
      .paragraphStyle: paragraphStyle,
    ]

    appendInline(
      markdown,
      into: output,
      config: config,
      baseAttrs: baseAttrs,
      bold: false,
      italic: false,
      strikethrough: false
    )
    return output
  }

  private static func appendInline(
    _ input: String,
    into out: NSMutableAttributedString,
    config: OAMarkdownRenderConfig,
    baseAttrs: [NSAttributedString.Key: Any],
    bold: Bool,
    italic: Bool,
    strikethrough: Bool
  ) {
    let nsInput = input as NSString
    let fullRange = NSRange(location: 0, length: nsInput.length)
    let matches = inlineRegex.matches(in: input, options: [], range: fullRange)

    var cursor = 0
    for match in matches {
      let range = match.range
      if range.location > cursor {
        let plain = nsInput.substring(with: NSRange(location: cursor, length: range.location - cursor))
        appendStyledText(
          plain,
          into: out,
          config: config,
          baseAttrs: baseAttrs,
          bold: bold,
          italic: italic,
          strikethrough: strikethrough
        )
      }

      let token = nsInput.substring(with: range)
      if token.hasPrefix("`") && token.hasSuffix("`") && token.count > 2 {
        let code = String(token.dropFirst().dropLast())
        var attrs = baseAttrs
        attrs[.font] = config.monoRegular
        attrs[.foregroundColor] = config.accentColor
        attrs[.backgroundColor] = config.codeBackgroundColor
        out.append(NSAttributedString(string: "\u{2009}\(code)\u{2009}", attributes: attrs))
      } else if token.hasPrefix("[#") && token.hasSuffix("]") && match.range(at: 2).location != NSNotFound {
        let digits = nsInput.substring(with: match.range(at: 2))
        let label = "#\(digits)"
        var attrs = baseAttrs
        attrs[.font] = config.monoCitation
        attrs[.foregroundColor] = config.accentColor
        attrs[.backgroundColor] = config.citationBackgroundColor
        if let citeURL = URL(string: "oacite://\(digits)") {
          attrs[.link] = citeURL
        }
        out.append(NSAttributedString(string: "\u{2009}\(label)\u{2009}", attributes: attrs))
      } else if token.hasPrefix("[") {
        if let splitIdx = token.range(of: "]("), token.hasSuffix(")") {
          let label = String(token[token.index(after: token.startIndex)..<splitIdx.lowerBound])
          let urlStr = String(token[splitIdx.upperBound..<token.index(before: token.endIndex)])
          var attrs = baseAttrs
          attrs[.font] = bold ? config.sansBold : config.sansMedium
          attrs[.foregroundColor] = config.accentColor
          attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
          if let url = URL(string: urlStr) {
            attrs[.link] = url
          }
          out.append(NSAttributedString(string: label, attributes: attrs))
        } else {
          appendStyledText(
            token,
            into: out,
            config: config,
            baseAttrs: baseAttrs,
            bold: bold,
            italic: italic,
            strikethrough: strikethrough
          )
        }
      } else if token.hasPrefix("http://") || token.hasPrefix("https://") {
        let (cleanUrl, trailing) = splitTrailingPunctuation(token)
        var attrs = baseAttrs
        attrs[.font] = bold ? config.sansBold : config.sansMedium
        attrs[.foregroundColor] = config.accentColor
        attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
        if let url = URL(string: cleanUrl) {
          attrs[.link] = url
        }
        out.append(NSAttributedString(string: cleanUrl, attributes: attrs))
        if !trailing.isEmpty {
          appendStyledText(
            trailing,
            into: out,
            config: config,
            baseAttrs: baseAttrs,
            bold: bold,
            italic: italic,
            strikethrough: strikethrough
          )
        }
      } else if token.hasPrefix("~~") && token.hasSuffix("~~") && token.count > 4 {
        let inner = String(token.dropFirst(2).dropLast(2))
        appendInline(
          inner,
          into: out,
          config: config,
          baseAttrs: baseAttrs,
          bold: bold,
          italic: italic,
          strikethrough: true
        )
      } else if token.hasPrefix("**") && token.hasSuffix("**") && token.count > 4 {
        let inner = String(token.dropFirst(2).dropLast(2))
        appendInline(
          inner,
          into: out,
          config: config,
          baseAttrs: baseAttrs,
          bold: true,
          italic: italic,
          strikethrough: strikethrough
        )
      } else if token.hasPrefix("*") && token.hasSuffix("*") && token.count > 2 {
        let inner = String(token.dropFirst().dropLast())
        appendInline(
          inner,
          into: out,
          config: config,
          baseAttrs: baseAttrs,
          bold: bold,
          italic: true,
          strikethrough: strikethrough
        )
      } else {
        appendStyledText(
          token,
          into: out,
          config: config,
          baseAttrs: baseAttrs,
          bold: bold,
          italic: italic,
          strikethrough: strikethrough
        )
      }

      cursor = range.location + range.length
    }

    if cursor < nsInput.length {
      let tail = nsInput.substring(from: cursor)
      appendStyledText(
        tail,
        into: out,
        config: config,
        baseAttrs: baseAttrs,
        bold: bold,
        italic: italic,
        strikethrough: strikethrough
      )
    }
  }

  private static func appendStyledText(
    _ text: String,
    into out: NSMutableAttributedString,
    config: OAMarkdownRenderConfig,
    baseAttrs: [NSAttributedString.Key: Any],
    bold: Bool,
    italic: Bool,
    strikethrough: Bool
  ) {
    guard !text.isEmpty else { return }
    var attrs = baseAttrs
    if bold {
      attrs[.font] = config.sansBold
      attrs[.foregroundColor] = OAColorParser.parse("#F4F6F8", fallback: config.textColor)
    } else if italic {
      attrs[.font] = config.sansMedium
      attrs[.foregroundColor] = config.mutedColor
    }
    if italic {
      attrs[.obliqueness] = NSNumber(value: 0.18)
    }
    if strikethrough {
      attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
      attrs[.strikethroughColor] = config.mutedColor
      if !bold {
        attrs[.foregroundColor] = config.mutedColor
      }
    }
    out.append(NSAttributedString(string: text, attributes: attrs))
  }

  private static func splitTrailingPunctuation(_ rawUrl: String) -> (String, String) {
    var url = rawUrl
    var trailing = ""
    let punct: Set<Character> = [".", ",", ";", ":", "!", "?", "]", "}", ">"]
    while let last = url.last {
      if punct.contains(last) {
        trailing.insert(url.removeLast(), at: trailing.startIndex)
      } else if last == ")" {
        let opens = url.filter { $0 == "(" }.count
        let closes = url.filter { $0 == ")" }.count
        if closes > opens {
          trailing.insert(url.removeLast(), at: trailing.startIndex)
        } else {
          break
        }
      } else {
        break
      }
    }
    return (url, trailing)
  }
}

final class HybridOAMarkdownView: HybridOAMarkdownViewSpec {
  typealias AllowedChildrenType = Never

  let view = OAMarkdownTextView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  private let measurer: Measurer
  private var needsRender = true

  override init() throws {
    measurer = Measurer()
    try super.init()
    measurer.owner = self
    let context = Unmanaged.passUnretained(measurer).toOpaque()
    NLSetMeasureCallback(layoutNode.ref, context) { context, width, widthMode, height, heightMode in
      guard let context else { return NLSize(width: 0, height: 0) }
      let measurer = Unmanaged<Measurer>.fromOpaque(context).takeUnretainedValue()
      return measurer.measure(
        width: width,
        widthMode: widthMode,
        height: height,
        heightMode: heightMode
      )
    }
  }

  deinit {
    NLSetMeasureCallback(layoutNode.ref, nil, nil)
  }

  var markdown: String = "" {
    didSet {
      guard markdown != oldValue else { return }
      markNeedsRender()
    }
  }

  var fontSize: Double = 15.0 {
    didSet {
      guard fontSize != oldValue else { return }
      markNeedsRender()
    }
  }

  var lineHeight: Double = 22.0 {
    didSet {
      guard lineHeight != oldValue else { return }
      markNeedsRender()
    }
  }

  var textColor: String = "#F4F6F8" {
    didSet {
      guard textColor != oldValue else { return }
      markNeedsRender()
    }
  }

  var accentColor: String = "#22D3EE" {
    didSet {
      guard accentColor != oldValue else { return }
      markNeedsRender()
    }
  }

  var codeBackgroundColor: String = "#14161A" {
    didSet {
      guard codeBackgroundColor != oldValue else { return }
      markNeedsRender()
    }
  }

  var mutedColor: String = "#94A3B8" {
    didSet {
      guard mutedColor != oldValue else { return }
      markNeedsRender()
    }
  }

  var textAlign: String = "left" {
    didSet {
      guard textAlign != oldValue else { return }
      markNeedsRender()
    }
  }

  var selectable: Bool = true {
    didSet {
      guard selectable != oldValue else { return }
      view.isSelectable = selectable
    }
  }

  var sansRegularFont: String = "" {
    didSet {
      guard sansRegularFont != oldValue else { return }
      markNeedsRender()
    }
  }

  var sansMediumFont: String = "" {
    didSet {
      guard sansMediumFont != oldValue else { return }
      markNeedsRender()
    }
  }

  var sansBoldFont: String = "" {
    didSet {
      guard sansBoldFont != oldValue else { return }
      markNeedsRender()
    }
  }

  var monoRegularFont: String = "" {
    didSet {
      guard monoRegularFont != oldValue else { return }
      markNeedsRender()
    }
  }

  func setOnLinkPress(listener: (any Callback<(String), Void>)?) throws {
    view.onLinkPress = listener.map { cb in
      { url in cb.callAndForget(url) }
    }
  }

  func setOnCitationPress(listener: (any Callback<(String), Void>)?) throws {
    view.onCitationPress = listener.map { cb in
      { citation in cb.callAndForget(citation) }
    }
  }

  func afterUpdate() throws {
    applyRenderIfNeeded()
  }

  private func markNeedsRender() {
    needsRender = true
    NLMarkDirty(layoutNode.ref)
  }

  fileprivate func applyRenderIfNeeded() {
    guard needsRender else { return }
    needsRender = false

    let size = CGFloat(fontSize > 0 ? fontSize : 15.0)
    let lh = CGFloat(lineHeight > 0 ? lineHeight : max(size + 6.0, 18.0))
    let fg = OAColorParser.parse(textColor, fallback: UIColor(white: 0.96, alpha: 1.0))
    let accent = OAColorParser.parse(
      accentColor,
      fallback: UIColor(red: 0x22 / 255.0, green: 0xD3 / 255.0, blue: 0xEE / 255.0, alpha: 1.0)
    )
    let codeBg = OAColorParser.parse(
      codeBackgroundColor,
      fallback: UIColor(red: 0x14 / 255.0, green: 0x16 / 255.0, blue: 0x1A / 255.0, alpha: 1.0)
    )
    let muted = OAColorParser.parse(
      mutedColor,
      fallback: UIColor(red: 0x94 / 255.0, green: 0xA3 / 255.0, blue: 0xB8 / 255.0, alpha: 1.0)
    )
    let citeBg = OAColorParser.parse(
      "#0E1D26",
      fallback: UIColor(red: 0x0E / 255.0, green: 0x1D / 255.0, blue: 0x26 / 255.0, alpha: 1.0)
    )

    let alignment: NSTextAlignment
    switch textAlign {
    case "center":
      alignment = .center
    case "right":
      alignment = .right
    default:
      alignment = .left
    }

    let config = OAMarkdownRenderConfig(
      fontSize: size,
      lineHeight: lh,
      textColor: fg,
      accentColor: accent,
      codeBackgroundColor: codeBg,
      mutedColor: muted,
      citationBackgroundColor: citeBg,
      alignment: alignment,
      sansRegular: PsionicFontResolver.resolve(
        family: .sansRegular,
        size: size,
        assetName: sansRegularFont
      ),
      sansMedium: PsionicFontResolver.resolve(
        family: .sansMedium,
        size: size,
        assetName: sansMediumFont
      ),
      sansBold: PsionicFontResolver.resolve(
        family: .sansBold,
        size: size,
        assetName: sansBoldFont
      ),
      monoRegular: PsionicFontResolver.resolve(
        family: .monoRegular,
        size: max(12.0, size - 2.0),
        assetName: monoRegularFont
      ),
      monoCitation: PsionicFontResolver.resolve(
        family: .monoMedium,
        size: max(11.0, size - 2.5),
        assetName: monoRegularFont
      )
    )

    view.isSelectable = selectable
    view.tintColor = accent
    view.linkTextAttributes = [
      .foregroundColor: accent,
    ]
    view.attributedText = OAMarkdownAttributedBuilder.build(markdown: markdown, config: config)
  }

  private final class Measurer {
    weak var owner: HybridOAMarkdownView?

    func measure(
      width: Float,
      widthMode: NLConstraintMode,
      height: Float,
      heightMode: NLConstraintMode
    ) -> NLSize {
      guard let owner else { return NLSize(width: 0, height: 0) }
      owner.applyRenderIfNeeded()
      guard !owner.markdown.isEmpty else {
        return NLSize(width: 0, height: 0)
      }

      let availableWidth: CGFloat =
        widthMode == NLMeasureUndefined || !width.isFinite
        ? CGFloat.greatestFiniteMagnitude
        : CGFloat(max(0, width))

      let fitted = owner.view.sizeThatFits(
        CGSize(width: availableWidth, height: CGFloat.greatestFiniteMagnitude)
      )
      let scale = max(owner.view.traitCollection.displayScale, 1.0)
      let snappedW = ceil(fitted.width * scale) / scale
      let snappedH = ceil(fitted.height * scale) / scale

      var outW: Float
      switch widthMode {
      case NLMeasureExactly:
        outW = width
      case NLMeasureAtMost:
        outW = min(Float(snappedW), width)
      default:
        outW = Float(snappedW)
      }

      var outH: Float
      switch heightMode {
      case NLMeasureExactly:
        outH = height
      case NLMeasureAtMost:
        outH = min(Float(snappedH), height)
      default:
        outH = Float(snappedH)
      }

      if !outW.isFinite || outW < 0 { outW = 0 }
      if !outH.isFinite || outH < 0 { outH = 0 }
      return NLSize(width: outW, height: outH)
    }
  }
}
