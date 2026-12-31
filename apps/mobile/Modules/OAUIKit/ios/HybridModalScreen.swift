internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

/// Presents its children in a native `UISheetPresentationController` (`medium`/`large` detents +
/// grabber bar + drag-to-dismiss) or full-screen modal over the window's top view controller.
final class HybridModalScreen: HybridModalScreenSpec {
  typealias AllowedChildrenType = any View

  let view = UIView()
  let layoutNode = LayoutNode()
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []
  let viewController: any HybridViewControllerSpec
  private let container: ModalScreenController

  var parentReference: (any HybridViewSpec)? {
    didSet {
      if parentReference == nil {
        try? dismiss()
      } else if oldValue == nil {
        container.wantsPresented = true
        DispatchQueue.main.async { [container] in container.presentWhenIdle() }
      }
    }
  }

  var presentation = "formSheet" {
    didSet { container.presentation = presentation }
  }

  var detents: [Double] = [] {
    didSet {
      guard detents != oldValue else { return }
      container.detentFractions = detents
      needsSheetUpdate = true
    }
  }

  private var needsSheetUpdate = false

  override init() throws {
    let content = try HybridViewController()
    viewController = content
    container = ModalScreenController(content: content.viewController)
    try super.init()
    view.isHidden = true
    view.isUserInteractionEnabled = false
  }

  func setOnDismiss(listener: (any Callback<(), Void>)?) throws {
    container.onDismiss = listener
  }

  func dismiss() throws {
    container.dismissShowingSnapshot()
  }

  func afterUpdate() throws {
    if container.presentingViewController != nil {
      DispatchQueue.main.async { [container] in container.installCloseButton() }
    }
    guard needsSheetUpdate, container.presentingViewController != nil else { return }
    needsSheetUpdate = false
    container.sheetPresentationController?.animateChanges { [container] in container.updateSheet() }
  }

  func setFrame(frame: Frame) throws {
    // UIKit sizes the presented controller; the placeholder stays empty.
  }

  func appendChild(child: any HybridViewSpec) throws {
    viewController.viewController.view.addSubview(child.view)
    child.parentReference = self
  }

  func insertBefore(child: any HybridViewSpec, beforeChild: any HybridViewSpec) throws {
    if child === beforeChild { return }
    viewController.viewController.view.insertSubview(child.view, belowSubview: beforeChild.view)
    child.parentReference = self
  }

  func removeChild(child: any HybridViewSpec) throws {
    child.view.removeFromSuperview()
    child.parentReference = nil
  }
}

/// The controller UIKit presents, holding the Nitro content controller as its child.
private final class ModalScreenController: UIViewController, UIAdaptivePresentationControllerDelegate {
  private let content: UIViewController
  var presentation = "formSheet"
  var detentFractions: [Double] = []
  var onDismiss: (any Callback<(), Void>)?
  var wantsPresented = false
  private weak var closeButtonRoot: UIViewController?

  init(content: UIViewController) {
    self.content = content
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    addChild(content)
    content.view.frame = view.bounds
    content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(content.view)
    content.didMove(toParent: self)
  }

  /// Presents over the window's top controller once no transition is running there.
  func presentWhenIdle() {
    guard wantsPresented, presentingViewController == nil else { return }
    guard let presenter = Self.topViewController() else { return }
    if let coordinator = presenter.transitionCoordinator {
      coordinator.animate(alongsideTransition: nil) { [weak self] _ in
        DispatchQueue.main.async { self?.presentWhenIdle() }
      }
      return
    }
    switch presentation {
    case "fullScreenModal": modalPresentationStyle = .fullScreen
    case "pageSheet": modalPresentationStyle = .pageSheet
    default: modalPresentationStyle = .formSheet
    }
    presentationController?.delegate = self
    updateSheet()
    installCloseButton()
    presenter.present(self, animated: true)
  }

  func updateSheet() {
    guard modalPresentationStyle != .fullScreen, let sheet = sheetPresentationController else { return }
    let detents = detentFractions.map { fraction -> UISheetPresentationController.Detent in
      if fraction >= 0.99 { return .large() }
      if abs(fraction - 0.5) < 0.02 { return .medium() }
      let clamped = min(max(fraction, 0.2), 1.0)
      return .custom(
        identifier: UISheetPresentationController.Detent.Identifier("oauikit.\(clamped)")
      ) { context in
        context.maximumDetentValue * CGFloat(clamped)
      }
    }
    sheet.detents = detents.isEmpty ? [.medium(), .large()] : detents
    sheet.prefersGrabberVisible = true
    sheet.prefersScrollingExpandsWhenScrolledToEdge = true
  }

  /// Installs a close button on the root screen of a nested navigation stack unless it defines one.
  func installCloseButton() {
    guard presentation != "inspectorSheet" else { return }
    guard let navigation = Self.firstNavigationController(in: content) else { return }
    if let coordinator = navigation.transitionCoordinator {
      coordinator.animate(alongsideTransition: nil) { [weak self] _ in
        DispatchQueue.main.async { self?.installCloseButton() }
      }
      return
    }
    guard let root = navigation.viewControllers.first, root !== closeButtonRoot,
      root.navigationItem.leftBarButtonItem == nil
    else { return }
    closeButtonRoot = root
    if #available(iOS 26.0, *) {
      let close = UIBarButtonItem(
        image: UIImage(systemName: "xmark"),
        primaryAction: UIAction { [weak self] _ in self?.onDismiss?.callAndForget(()) }
      )
      close.accessibilityLabel = "Close"
      close.sharesBackground = false
      root.navigationItem.leftBarButtonItem = close
      if root.navigationItem.searchController == nil {
        root.navigationItem.style = .navigator
      }
    } else {
      root.navigationItem.leftBarButtonItem = UIBarButtonItem(
        systemItem: .close,
        primaryAction: UIAction { [weak self] _ in self?.onDismiss?.callAndForget(()) }
      )
    }
  }

  override func contentScrollView(for edge: NSDirectionalRectEdge) -> UIScrollView? {
    guard let top = Self.firstNavigationController(in: content)?.topViewController else {
      return Self.firstVerticalScrollView(in: content.view) ?? super.contentScrollView(for: edge)
    }
    if let registered = top.contentScrollView(for: edge) { return registered }
    return Self.firstVerticalScrollView(in: top.view)
  }

  /// Captures a snapshot while React unmounts so the dismissal animation never flashes blank.
  func dismissShowingSnapshot() {
    let wasRequested = wantsPresented
    wantsPresented = false
    guard wasRequested, let presenting = presentingViewController, !isBeingDismissed else { return }
    if let snapshot = view.snapshotView(afterScreenUpdates: false) {
      snapshot.frame = view.bounds
      view.addSubview(snapshot)
    }
    guard !presenting.isBeingDismissed else { return }
    if let coordinator = transitionCoordinator {
      coordinator.animate(alongsideTransition: nil) { [weak self] _ in
        DispatchQueue.main.async { self?.finishDismissal() }
      }
      return
    }
    presenting.dismiss(animated: true)
  }

  private func finishDismissal() {
    guard let presenting = presentingViewController, !isBeingDismissed,
      !presenting.isBeingDismissed
    else { return }
    presenting.dismiss(animated: true)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    wantsPresented = false
    onDismiss?.callAndForget(())
  }

  private static func firstNavigationController(in controller: UIViewController)
    -> UINavigationController?
  {
    for child in controller.children {
      if let navigation = child as? UINavigationController { return navigation }
      if let nested = firstNavigationController(in: child) { return nested }
    }
    return nil
  }

  private static func firstVerticalScrollView(in view: UIView) -> UIScrollView? {
    var queue: [UIView] = [view]
    while !queue.isEmpty {
      let next = queue.removeFirst()
      if next !== view && (next.isHidden || next.alpha < 0.01) { continue }
      if let scrollView = next as? UIScrollView, !(scrollView is UITextView), !scrollView.isHidden,
        scrollView.bounds.height > scrollView.bounds.width * 0.5
      {
        return scrollView
      }
      queue.append(contentsOf: next.subviews)
    }
    return nil
  }

  private static func topViewController() -> UIViewController? {
    let window = UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.keyWindow }
      .first
    var top = window?.rootViewController
    while let presented = top?.presentedViewController, !presented.isBeingDismissed {
      top = presented
    }
    return top
  }
}
