internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridSwipeActionsView: HybridSwipeActionsViewSpec {
  typealias AllowedChildrenType = any View

  let view = SwipeActionsHostView()
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var actions: [SwipeAction] = [] {
    didSet { view.actions = actions }
  }

  var leadingActions: [SwipeAction] = [] {
    didSet { view.leadingActions = leadingActions }
  }

  var hasActions: Bool = false {
    didSet { view.hasActions = hasActions }
  }

  var compact: Bool = false {
    didSet { view.compact = compact }
  }

  var actionsBackground: String = "" {
    didSet { view.actionsBackground = oaCssColor(actionsBackground) }
  }

  var labelColor: String = "" {
    didSet { view.labelColor = oaCssColor(labelColor) ?? .secondaryLabel }
  }

  var resetKey: String = "" {
    didSet { if resetKey != oldValue { view.reset() } }
  }

  func close() throws {
    view.close()
  }

  func setActionProvider(provider: (any Callback<(), [SwipeAction]>)?) throws {
    view.actionProvider = provider
  }

  func setOnAction(listener: (any Callback<(String), Void>)?) throws {
    view.onAction = listener
  }
}

private enum Metrics {
  static let slotWidth: CGFloat = 64
  static let circle: CGFloat = 36
  static let icon: CGFloat = 15
  static let compactCircle: CGFloat = 28
  static let compactIcon: CGFloat = 13
  static let labelHeight: CGFloat = 14
  static let labelOffset: CGFloat = 3
  /// Leading screen-edge margin reserved for UINavigationController interactive pop gesture.
  static let navEdgeBackExclusionPt: CGFloat = 36
}

/// Native bidirectional spring-physics swipe container.
/// - Swiping left (`reveal > 0`) reveals trailing `actions` (e.g. Archive, Delete).
/// - Swiping right (`reveal < 0`) reveals leading `leadingActions` (e.g. Pin / Unpin).
/// - Preserves vertical `UIScrollView` scrolling and `UINavigationController` edge swipe-back.
final class SwipeActionsHostView: UIView, UIGestureRecognizerDelegate {
  private static weak var openRow: SwipeActionsHostView?

  var actions: [SwipeAction] = [] {
    didSet {
      guard actions != oldValue else { return }
      updatePanEnabled()
      trailingButtonsNeedUpdating = true
      accessibilityActionsDirty = true
      if actions.isEmpty {
        rebuildTrailingButtons()
        if reveal > 0 { reset() }
      }
      if reveal > 0 { setNeedsLayout() }
    }
  }

  var leadingActions: [SwipeAction] = [] {
    didSet {
      guard leadingActions != oldValue else { return }
      updatePanEnabled()
      leadingButtonsNeedUpdating = true
      accessibilityActionsDirty = true
      if leadingActions.isEmpty {
        rebuildLeadingButtons()
        if reveal < 0 { reset() }
      }
      if reveal < 0 { setNeedsLayout() }
    }
  }

  var hasActions = false {
    didSet {
      guard hasActions != oldValue else { return }
      updatePanEnabled()
      if !hasActions {
        actions = []
      }
    }
  }

  var actionProvider: (any Callback<(), [SwipeAction]>)? {
    didSet {
      actionsStale = true
      accessibilityActionsDirty = true
      updatePanEnabled()
    }
  }

  var compact = false {
    didSet {
      guard compact != oldValue else { return }
      if reveal != 0 { setNeedsLayout() }
    }
  }

  var actionsBackground: UIColor? {
    didSet {
      trailingActionsView.backgroundColor = actionsBackground
      leadingActionsView.backgroundColor = actionsBackground
    }
  }

  var labelColor: UIColor = .secondaryLabel {
    didSet {
      for button in trailingButtons { button.label.textColor = labelColor }
      for button in leadingButtons { button.label.textColor = labelColor }
    }
  }

  var onAction: (any Callback<(String), Void>)?

  private let trailingActionsView = UIView()
  private let leadingActionsView = UIView()
  /// Covers the content while open so a tap closes the row instead of reaching the row's own tap.
  private let cover = UIView()
  private var trailingButtons: [SwipeActionButton] = []
  private var leadingButtons: [SwipeActionButton] = []
  private var trailingButtonsNeedUpdating = false
  private var leadingButtonsNeedUpdating = false
  private var actionsStale = false
  private var resolvedMinute: Int?
  private var accessibilityActionsDirty = false
  private var cachedAccessibilityActions: [UIAccessibilityCustomAction]?
  private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
  private let lightHaptics = UIImpactFeedbackGenerator(style: .light)
  private let mediumHaptics = UIImpactFeedbackGenerator(style: .medium)
  private let heavyHaptics = UIImpactFeedbackGenerator(style: .heavy)

  /// Signed horizontal shift:
  /// - `> 0`: content shifted left (`tx = -reveal`), revealing trailing `actions`.
  /// - `< 0`: content shifted right (`tx = -reveal`), revealing leading `leadingActions`.
  private var reveal: CGFloat = 0 {
    didSet {
      if (oldValue != 0) != (reveal != 0) { updateScrollPan() }
    }
  }
  private var panStartReveal: CGFloat = 0
  private var armed = false
  /// A full swipe slid the content out; it stays out until `reset()` or `close()`.
  private var dismissed = false {
    didSet {
      if dismissed != oldValue { updateScrollPan() }
    }
  }
  private var animator: UIViewPropertyAnimator?
  private weak var scrollPan: UIPanGestureRecognizer?
  private weak var gapClose: SwipeGapClose?

  private var trailingWidth: CGFloat { Metrics.slotWidth * CGFloat(actions.count) }
  private var leadingWidth: CGFloat { Metrics.slotWidth * CGFloat(leadingActions.count) }
  private var trailingFullSwipeThreshold: CGFloat {
    max(trailingWidth + 44, bounds.width * 0.58)
  }
  private var leadingFullSwipeThreshold: CGFloat {
    max(leadingWidth + 40, bounds.width * 0.42)
  }
  private var contentViews: [UIView] {
    subviews.filter { $0 !== trailingActionsView && $0 !== leadingActionsView && $0 !== cover }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    trailingActionsView.isHidden = true
    leadingActionsView.isHidden = true
    insertSubview(trailingActionsView, at: 0)
    insertSubview(leadingActionsView, at: 0)
    cover.isHidden = true
    cover.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(coverTapped)))
    addSubview(cover)
    pan.delegate = self
    pan.isEnabled = false
    addGestureRecognizer(pan)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let active = reveal != 0 || dismissed
    if clipsToBounds != active { clipsToBounds = active }
    if active {
      sendSubviewToBack(leadingActionsView)
      sendSubviewToBack(trailingActionsView)
      if subviews.last !== cover { bringSubviewToFront(cover) }
    }
    apply()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil, Self.openRow === self { Self.openRow = nil }
    updateScrollPan()
  }

  private func updateScrollPan() {
    scrollPan?.removeTarget(self, action: #selector(scrollDragged(_:)))
    scrollPan = nil
    guard window != nil, reveal != 0, !dismissed else { return }
    var ancestor = superview
    while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
    if let scrollView = ancestor as? UIScrollView {
      scrollView.panGestureRecognizer.addTarget(self, action: #selector(scrollDragged(_:)))
      scrollPan = scrollView.panGestureRecognizer
    }
  }

  // MARK: Public

  private func updatePanEnabled() {
    let trailingEnabled = actionProvider != nil ? hasActions : !actions.isEmpty
    let leadingEnabled = !leadingActions.isEmpty
    pan.isEnabled = trailingEnabled || leadingEnabled
  }

  private func resolveLazyActions(force: Bool = false) {
    let minute = Int(Date().timeIntervalSince1970 / 60)
    if reveal == 0, animator == nil, !dismissed, force || minute != resolvedMinute {
      actionsStale = true
    }
    guard let actionProvider, actionsStale else { return }
    actionsStale = false
    resolvedMinute = minute
    let next = (try? actionProvider.callSync(())) ?? []
    if next != actions {
      actions = next
    }
  }

  /// Snaps closed with no animation: a recycled cell now shows another item.
  func reset() {
    gapClose = nil
    actionsStale = true
    accessibilityActionsDirty = true
    guard reveal != 0 || dismissed || animator != nil else { return }
    animator?.stopAnimation(true)
    animator = nil
    dismissed = false
    armed = false
    reveal = 0
    trailingActionsView.alpha = 1
    leadingActionsView.alpha = 1
    if Self.openRow === self { Self.openRow = nil }
    apply()
  }

  func close() {
    gapClose?.reopen()
    gapClose = nil
    guard reveal != 0 || dismissed else { return }
    if Self.openRow === self { Self.openRow = nil }
    dismissed = false
    trailingActionsView.alpha = 1
    leadingActionsView.alpha = 1
    settle(to: 0, velocity: 0)
  }

  // MARK: Layout

  private func apply() {
    let active = reveal != 0 || dismissed
    if clipsToBounds != active { clipsToBounds = active }
    if !active {
      if !trailingActionsView.isHidden { trailingActionsView.isHidden = true }
      if !leadingActionsView.isHidden { leadingActionsView.isHidden = true }
      if !cover.isHidden { cover.isHidden = true }
      for view in contentViews where view.transform != .identity {
        view.transform = .identity
      }
      return
    }

    sendSubviewToBack(leadingActionsView)
    sendSubviewToBack(trailingActionsView)
    if subviews.last !== cover { bringSubviewToFront(cover) }

    let height = bounds.height
    for view in contentViews {
      view.transform = CGAffineTransform(translationX: -reveal, y: 0)
    }

    if reveal > 0 {
      if trailingButtonsNeedUpdating { rebuildTrailingButtons() }
      trailingActionsView.isHidden = false
      leadingActionsView.isHidden = true
      let width = trailingWidth
      trailingActionsView.bounds = CGRect(x: 0, y: 0, width: width, height: height)
      trailingActionsView.center = CGPoint(x: bounds.width - width / 2, y: height / 2)
      trailingActionsView.transform = CGAffineTransform(translationX: max(width - reveal, 0), y: 0)
      cover.isHidden = false
      cover.frame = CGRect(x: 0, y: 0, width: max(bounds.width - reveal, 0), height: height)
      layoutButtons(
        buttons: trailingButtons,
        container: trailingActionsView,
        revealAmount: reveal,
        trayWidth: width,
        threshold: trailingFullSwipeThreshold,
        height: height,
        leading: false
      )
    } else if reveal < 0 {
      if leadingButtonsNeedUpdating { rebuildLeadingButtons() }
      leadingActionsView.isHidden = false
      trailingActionsView.isHidden = true
      let amount = -reveal
      let width = leadingWidth
      leadingActionsView.bounds = CGRect(x: 0, y: 0, width: width, height: height)
      leadingActionsView.center = CGPoint(x: width / 2, y: height / 2)
      leadingActionsView.transform = CGAffineTransform(translationX: -max(width - amount, 0), y: 0)
      cover.isHidden = false
      cover.frame = CGRect(x: amount, y: 0, width: max(bounds.width - amount, 0), height: height)
      layoutButtons(
        buttons: leadingButtons,
        container: leadingActionsView,
        revealAmount: amount,
        trayWidth: width,
        threshold: leadingFullSwipeThreshold,
        height: height,
        leading: true
      )
    }
  }

  private func layoutButtons(
    buttons: [SwipeActionButton],
    container: UIView,
    revealAmount: CGFloat,
    trayWidth: CGFloat,
    threshold: CGFloat,
    height: CGFloat,
    leading: Bool
  ) {
    let isCompact = compact || height < Metrics.circle + Metrics.labelOffset * 2 + Metrics.labelHeight
    let circle = isCompact ? Metrics.compactCircle : Metrics.circle
    let showsLabel = !isCompact || height >= circle + 12
    let stackHeight = circle + (showsLabel ? Metrics.labelHeight : 0)
    let circleTop = ((height - stackHeight) / 2).rounded()
    let stretch = max(revealAmount - trayWidth, 0)
    let fullProgress = progress(revealAmount, from: trayWidth, to: threshold + 20)
    let armedProgress = progress(revealAmount, from: threshold, to: threshold + 20)
    let single = buttons.count == 1

    for (index, button) in buttons.enumerated() {
      let primary = index == 0
      let entry =
        primary && !single
        ? progress(revealAmount, from: Metrics.slotWidth * 0.55, to: trayWidth * 0.85)
        : progress(revealAmount, from: 8, to: Metrics.slotWidth * 0.72)

      button.transform = .identity
      button.frame = CGRect(
        x: Metrics.slotWidth * CGFloat(index),
        y: 0,
        width: Metrics.slotWidth,
        height: height
      )
      button.alpha = primary ? entry : entry * (1 - fullProgress)
      let scale = 0.78 + 0.22 * entry
      let shiftSign: CGFloat = leading ? -1 : 1
      button.transform = CGAffineTransform(
        translationX: shiftSign * (22 * (1 - entry) - (primary ? 0 : stretch)),
        y: 0
      ).scaledBy(x: scale, y: scale)

      let circleLeft = (Metrics.slotWidth - circle) / 2
      let pillStretch = primary ? stretch : 0
      if leading {
        button.pill.frame = CGRect(
          x: circleLeft,
          y: circleTop,
          width: circle + pillStretch,
          height: circle
        )
        button.icon.frame = CGRect(
          x: circleLeft + pillStretch * (0.5 + armedProgress * 0.5),
          y: circleTop,
          width: circle,
          height: circle
        )
        button.label.frame = CGRect(
          x: pillStretch * 0.5,
          y: circleTop + circle + (isCompact ? 0 : Metrics.labelOffset),
          width: Metrics.slotWidth,
          height: Metrics.labelHeight
        )
      } else {
        button.pill.frame = CGRect(
          x: circleLeft - pillStretch,
          y: circleTop,
          width: circle + pillStretch,
          height: circle
        )
        button.icon.frame = CGRect(
          x: circleLeft - pillStretch * (0.5 + armedProgress * 0.5),
          y: circleTop,
          width: circle,
          height: circle
        )
        button.label.frame = CGRect(
          x: -pillStretch * 0.5,
          y: circleTop + circle + (isCompact ? 0 : Metrics.labelOffset),
          width: Metrics.slotWidth,
          height: Metrics.labelHeight
        )
      }
      button.pill.layer.cornerRadius = circle / 2
      button.icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(
        pointSize: isCompact ? Metrics.compactIcon : Metrics.icon,
        weight: .semibold
      )
      button.label.isHidden = !showsLabel
      button.label.alpha =
        primary
        ? 1 - progress(revealAmount, from: threshold - 24, to: threshold)
        : 1 - progress(stretch, from: 0, to: Metrics.slotWidth - circle)
    }

    if let primary = buttons.first {
      container.bringSubviewToFront(primary)
    }
  }

  private func progress(_ value: CGFloat, from start: CGFloat, to end: CGFloat) -> CGFloat {
    guard end > start else { return value >= end ? 1 : 0 }
    return min(max((value - start) / (end - start), 0), 1)
  }

  private func rebuildTrailingButtons() {
    trailingButtonsNeedUpdating = false
    for button in trailingButtons { button.removeFromSuperview() }
    trailingButtons = actions.map { action in
      makeActionButton(action)
    }
    for button in trailingButtons {
      trailingActionsView.addSubview(button)
    }
  }

  private func rebuildLeadingButtons() {
    leadingButtonsNeedUpdating = false
    for button in leadingButtons { button.removeFromSuperview() }
    leadingButtons = leadingActions.map { action in
      makeActionButton(action)
    }
    for button in leadingButtons {
      leadingActionsView.addSubview(button)
    }
  }

  private func makeActionButton(_ action: SwipeAction) -> SwipeActionButton {
    let button = SwipeActionButton(action: action, labelColor: labelColor)
    button.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        if action.destructive {
          self.heavyHaptics.impactOccurred()
        } else {
          self.lightHaptics.impactOccurred()
        }
        self.onAction?.callAndForget(action.id)
        self.close()
      },
      for: .primaryActionTriggered
    )
    return button
  }

  override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
    get {
      resolveLazyActions()
      if accessibilityActionsDirty || cachedAccessibilityActions == nil {
        accessibilityActionsDirty = false
        cachedAccessibilityActions = buildAccessibilityActions()
      }
      return cachedAccessibilityActions
    }
    set {
      cachedAccessibilityActions = newValue
      accessibilityActionsDirty = false
    }
  }

  private func buildAccessibilityActions() -> [UIAccessibilityCustomAction] {
    (leadingActions + actions).map { action in
      let name = action.accessibilityLabel.isEmpty ? action.title : action.accessibilityLabel
      return UIAccessibilityCustomAction(name: name) { [weak self] _ in
        self?.onAction?.callAndForget(action.id)
        return true
      }
    }
  }

  // MARK: Gestures

  /// Checks whether this view is nested inside a pushed `UINavigationController` whose interactive
  /// edge-pop gesture can fire from the leading screen edge.
  private func hasActiveNavigationEdgeBack() -> Bool {
    var responder: UIResponder? = next
    while let current = responder {
      if let vc = current as? UIViewController,
        let nav = vc.navigationController,
        nav.viewControllers.count > 1,
        nav.interactivePopGestureRecognizer?.isEnabled != false
      {
        return true
      }
      responder = current.next
    }
    return false
  }

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === pan else {
      return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }
    guard !dismissed else { return false }
    let velocity = pan.velocity(in: self)
    // Preserve vertical ScrollView scrolling: require clear horizontal dominance.
    guard abs(velocity.x) > abs(velocity.y) * 1.15 else { return false }

    if reveal == 0 {
      if velocity.x < 0 {
        resolveLazyActions(force: true)
        return !actions.isEmpty
      }
      if velocity.x > 0 {
        // Yield leading screen edge to UINavigationController interactive pop gesture.
        let windowX = pan.location(in: window).x
        if windowX < Metrics.navEdgeBackExclusionPt && hasActiveNavigationEdgeBack() {
          return false
        }
        return !leadingActions.isEmpty
      }
      return false
    }
    return true
  }

  /// Never steal touches from system screen-edge gestures (e.g. UINavigationController swipe-back).
  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    guard gestureRecognizer === pan else { return false }
    return otherGestureRecognizer is UIScreenEdgePanGestureRecognizer
  }

  /// Allow coexisting with a child `UILongPressGestureRecognizer` (e.g. `Pressable`), cancelling it
  /// once the horizontal pan begins.
  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    other is UILongPressGestureRecognizer && other.view?.isDescendant(of: self) == true
  }

  @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
    switch recognizer.state {
    case .began:
      cancelContentHolds()
      if let animator, animator.isRunning {
        let current = contentViews.first?.layer.presentation()?.affineTransform().tx ?? -reveal
        animator.stopAnimation(true)
        reveal = -current
      }
      animator = nil
      panStartReveal = reveal
      armed = isArmed(for: reveal)
      if let other = Self.openRow, other !== self { other.close() }
      Self.openRow = self
      lightHaptics.prepare()
      mediumHaptics.prepare()
      heavyHaptics.prepare()

    case .changed:
      let raw = panStartReveal - recognizer.translation(in: self).x
      let maxTrailing: CGFloat =
        actions.isEmpty
        ? 0
        : (actions.first?.fullSwipe == "none" ? trailingWidth : bounds.width)
      let maxLeading: CGFloat =
        leadingActions.isEmpty
        ? 0
        : (leadingActions.first?.fullSwipe == "none" ? leadingWidth : bounds.width)

      reveal = min(max(raw, -maxLeading), maxTrailing)
      let nowArmed = isArmed(for: reveal)
      if nowArmed, !armed {
        let activeAction = reveal > 0 ? actions.first : leadingActions.first
        if activeAction?.destructive == true {
          heavyHaptics.impactOccurred()
        } else {
          mediumHaptics.impactOccurred()
        }
      }
      armed = nowArmed
      apply()

    case .ended, .cancelled, .failed:
      let velocity = recognizer.velocity(in: self).x
      if recognizer.state == .ended {
        if reveal > 0, reveal >= trailingFullSwipeThreshold, !actions.isEmpty {
          commitFullSwipe(leading: false)
          return
        }
        if reveal < 0, -reveal >= leadingFullSwipeThreshold, !leadingActions.isEmpty {
          commitFullSwipe(leading: true)
          return
        }
      }

      if reveal > 0 {
        let projected = reveal - velocity * 0.05
        let opens =
          recognizer.state == .ended
          && !actions.isEmpty
          && (panStartReveal > 0
            ? projected >= trailingWidth * 0.58 : projected > trailingWidth * 0.42)
        if !opens, Self.openRow === self { Self.openRow = nil }
        settle(to: opens ? trailingWidth : 0, velocity: velocity)
      } else if reveal < 0 {
        let amount = -reveal
        let projected = amount + velocity * 0.05
        let opens =
          recognizer.state == .ended
          && !leadingActions.isEmpty
          && (panStartReveal < 0
            ? projected >= leadingWidth * 0.58 : projected > leadingWidth * 0.42)
        if !opens, Self.openRow === self { Self.openRow = nil }
        settle(to: opens ? -leadingWidth : 0, velocity: velocity)
      } else {
        if Self.openRow === self { Self.openRow = nil }
        settle(to: 0, velocity: velocity)
      }

    default:
      break
    }
  }

  private func isArmed(for currentReveal: CGFloat) -> Bool {
    if currentReveal > 0 {
      return !actions.isEmpty
        && actions.first?.fullSwipe != "none"
        && currentReveal >= trailingFullSwipeThreshold
    }
    if currentReveal < 0 {
      return !leadingActions.isEmpty
        && leadingActions.first?.fullSwipe != "none"
        && -currentReveal >= leadingFullSwipeThreshold
    }
    return false
  }

  private func cancelContentHolds() {
    func visit(_ view: UIView) {
      for recognizer in view.gestureRecognizers ?? []
      where recognizer is UILongPressGestureRecognizer
        && (recognizer.state == .began || recognizer.state == .changed)
      {
        recognizer.isEnabled = false
        recognizer.isEnabled = true
      }
      view.subviews.forEach(visit)
    }
    contentViews.forEach(visit)
  }

  @objc private func coverTapped() {
    guard !dismissed else { return }
    close()
  }

  @objc private func scrollDragged(_ recognizer: UIPanGestureRecognizer) {
    guard recognizer.state == .began, !dismissed, reveal != 0 else { return }
    close()
  }

  // MARK: Animation

  private func settle(to target: CGFloat, velocity: CGFloat) {
    animator?.stopAnimation(true)
    let distance = target - reveal
    let initial = distance == 0 ? 0 : -velocity / distance
    let timing = UISpringTimingParameters(
      mass: 0.7,
      stiffness: 330,
      damping: 26,
      initialVelocity: CGVector(dx: min(max(initial, -30), 30), dy: 0)
    )
    let animator = UIViewPropertyAnimator(duration: 0, timingParameters: timing)
    reveal = target
    animator.addAnimations { [weak self] in self?.apply() }
    animator.addCompletion { [weak self] _ in self?.animator = nil }
    self.animator = animator
    animator.startAnimation()
  }

  private func commitFullSwipe(leading: Bool) {
    let action = leading ? leadingActions.first : actions.first
    guard let action, action.fullSwipe != "none" else { return }
    if action.fullSwipe == "close" {
      close()
      onAction?.callAndForget(action.id)
      return
    }
    animator?.stopAnimation(true)
    dismissed = true
    if Self.openRow === self { Self.openRow = nil }
    reveal = leading ? -max(-reveal, bounds.width) : max(reveal, bounds.width)
    let animator = UIViewPropertyAnimator(
      duration: 0.22,
      controlPoint1: CGPoint(x: 0.215, y: 0.61),
      controlPoint2: CGPoint(x: 0.355, y: 1)
    )
    animator.addAnimations { [weak self] in
      guard let self else { return }
      for view in self.contentViews {
        view.transform = CGAffineTransform(translationX: -self.reveal, y: 0)
      }
      self.trailingActionsView.alpha = 0
      self.leadingActionsView.alpha = 0
    }
    animator.addCompletion { [weak self] _ in
      guard let self else { return }
      self.animator = nil
      self.apply()
      guard self.dismissed else { return }
      self.gapClose = SwipeGapClose.start(after: self) { [weak self] in self?.close() }
      self.onAction?.callAndForget(action.id)
    }
    self.animator = animator
    animator.startAnimation()
  }
}

/// One action slot: a colored circle (stretches into a pill on full swipe) + label underneath.
private final class SwipeActionButton: UIButton {
  let pill = UIView()
  let icon = UIImageView()
  let label = UILabel()

  init(action: SwipeAction, labelColor: UIColor) {
    super.init(frame: .zero)
    accessibilityLabel = action.accessibilityLabel.isEmpty ? action.title : action.accessibilityLabel
    pill.backgroundColor = oaCssColor(action.fill) ?? .secondarySystemFill
    pill.isUserInteractionEnabled = false
    icon.image = UIImage(systemName: action.systemImage)
    icon.tintColor = oaCssColor(action.iconColor) ?? .white
    icon.contentMode = .center
    label.text = action.title
    label.textColor = labelColor
    label.textAlignment = .center
    label.font = UIFontMetrics(forTextStyle: .caption2).scaledFont(
      for: .systemFont(ofSize: 10, weight: .medium),
      maximumPointSize: 11
    )
    label.adjustsFontForContentSizeCategory = true
    label.lineBreakMode = .byClipping
    for view in [pill, icon, label] as [UIView] {
      view.isUserInteractionEnabled = false
      addSubview(view)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override var isHighlighted: Bool {
    didSet {
      let opacity: CGFloat = isHighlighted ? 0.72 : 1
      for view in [pill, icon] as [UIView] { view.layer.opacity = Float(opacity) }
    }
  }
}

/// Parses CSS colors: `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(r, g, b)`, or `rgba(r, g, b, a)`.
internal func oaCssColor(_ value: String) -> UIColor? {
  let text = value.trimmingCharacters(in: .whitespaces).lowercased()
  if text.hasPrefix("#") {
    var hex = String(text.dropFirst())
    if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
    if hex.count == 6 { hex += "ff" }
    guard hex.count == 8, let rgba = UInt32(hex, radix: 16) else { return nil }
    return UIColor(
      red: CGFloat((rgba >> 24) & 0xff) / 255,
      green: CGFloat((rgba >> 16) & 0xff) / 255,
      blue: CGFloat((rgba >> 8) & 0xff) / 255,
      alpha: CGFloat(rgba & 0xff) / 255
    )
  }
  guard let open = text.firstIndex(of: "("), text.hasSuffix(")"), text.hasPrefix("rgb") else {
    return nil
  }
  let parts = text[text.index(after: open)..<text.index(before: text.endIndex)]
    .split(separator: ",")
    .map { Double($0.trimmingCharacters(in: .whitespaces)) }
  guard parts.count == 3 || parts.count == 4, let red = parts[0], let green = parts[1],
    let blue = parts[2]
  else { return nil }
  let alpha = parts.count == 4 ? parts[3] : 1
  guard let alpha else { return nil }
  return UIColor(red: red / 255, green: green / 255, blue: blue / 255, alpha: alpha)
}

/// Smoothly closes the vertical gap left by a full-swiped row in a `UICollectionView`.
private final class SwipeGapClose: NSObject {
  private static let duration: CFTimeInterval = 0.3
  private static let giveUpAfter: TimeInterval = 4

  private struct Row {
    weak var cell: UICollectionViewCell?
    let top: CGFloat
  }

  private weak var list: UICollectionView?
  private var rows: [Row]
  private let height: CGFloat
  private var progress: CGFloat = 0
  private var from: CGFloat = 0
  private var to: CGFloat = 1
  private var startedAt: CFTimeInterval = 0
  private var link: CADisplayLink?
  private var landed = false
  private let giveUp: () -> Void
  private var giveUpTimer: Timer?

  static func start(after host: SwipeActionsHostView, giveUp: @escaping () -> Void)
    -> SwipeGapClose?
  {
    var cell: UIView? = host
    while let view = cell, !(view is UICollectionViewCell) { cell = view.superview }
    guard let cell = cell as? UICollectionViewCell else { return nil }
    var ancestor = cell.superview
    while let view = ancestor, !(view is UICollectionView) { ancestor = view.superview }
    guard let list = ancestor as? UICollectionView else { return nil }
    let rows = list.visibleCells
      .filter { $0 !== cell && $0.frame.minY >= cell.frame.maxY - 0.5 }
      .map { Row(cell: $0, top: $0.frame.minY) }
    guard !rows.isEmpty else { return nil }
    let gap = SwipeGapClose(list: list, rows: rows, height: cell.frame.height, giveUp: giveUp)
    gap.animate(to: 1)
    return gap
  }

  private init(
    list: UICollectionView,
    rows: [Row],
    height: CGFloat,
    giveUp: @escaping () -> Void
  ) {
    self.list = list
    self.rows = rows
    self.height = height
    self.giveUp = giveUp
    super.init()
    giveUpTimer = Timer.scheduledTimer(withTimeInterval: Self.giveUpAfter, repeats: false) {
      [weak self] _ in
      guard let self else { return }
      if self.landed { self.finish() } else { self.giveUp() }
    }
  }

  func reopen() {
    giveUpTimer?.invalidate()
    animate(to: 0)
  }

  private func animate(to target: CGFloat) {
    from = progress
    to = target
    startedAt = CACurrentMediaTime()
    if link == nil {
      let link = CADisplayLink(target: self, selector: #selector(step))
      link.add(to: .main, forMode: .common)
      self.link = link
    }
  }

  @objc private func step() {
    let t = min(1, (CACurrentMediaTime() - startedAt) / Self.duration)
    progress = from + (to - from) * Self.standard(CGFloat(t))
    rows.removeAll { row in
      guard let cell = row.cell, cell.superview === list else { return true }
      return false
    }
    if !landed, rows.contains(where: { ($0.cell?.frame.minY ?? $0.top) != $0.top }) {
      landed = true
      giveUpTimer?.invalidate()
      rows.removeAll { row in
        guard let cell = row.cell, cell.frame.minY == row.top else { return false }
        cell.layer.sublayerTransform = CATransform3DIdentity
        return true
      }
    }
    for row in rows {
      guard let cell = row.cell else { continue }
      cell.layer.sublayerTransform = CATransform3DMakeTranslation(
        0,
        row.top - height * progress - cell.frame.minY,
        0
      )
    }
    guard t >= 1 else { return }
    if to == 0 || landed { finish() }
  }

  private func finish() {
    giveUpTimer?.invalidate()
    link?.invalidate()
    link = nil
    for row in rows { row.cell?.layer.sublayerTransform = CATransform3DIdentity }
    rows.removeAll()
  }

  private static func standard(_ x: CGFloat) -> CGFloat {
    let (x1, y1, x2, y2): (CGFloat, CGFloat, CGFloat, CGFloat) = (0.2, 0, 0, 1)
    func bezier(_ t: CGFloat, _ a: CGFloat, _ b: CGFloat) -> CGFloat {
      3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t
    }
    var lo: CGFloat = 0
    var hi: CGFloat = 1
    for _ in 0..<20 {
      let mid = (lo + hi) / 2
      if bezier(mid, x1, x2) < x { lo = mid } else { hi = mid }
    }
    return bezier((lo + hi) / 2, y1, y2)
  }
}
