import AVFoundation
import UIKit

@MainActor
final class QrScannerSheetController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let onResult: (Result<String, Error>) -> Void
    private var captureSession: AVCaptureSession?
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var didFinish = false

    init(onResult: @escaping (Result<String, Error>) -> Void) {
        self.onResult = onResult
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        .lightContent
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let header = UIView()
        header.translatesAutoresizingMaskIntoConstraints = false
        let titleLabel = UILabel()
        titleLabel.text = "Scan QR"
        titleLabel.textColor = UIColor(red: 0.96, green: 0.96, blue: 0.97, alpha: 1.0)
        titleLabel.font = UIFont.systemFont(ofSize: 16, weight: .medium)
        titleLabel.translatesAutoresizingMaskIntoConstraints = false

        let cancelBtn = UIButton(type: .system)
        cancelBtn.setTitle("Cancel", for: .normal)
        cancelBtn.setTitleColor(UIColor(white: 0.72, alpha: 1.0), for: .normal)
        cancelBtn.titleLabel?.font = UIFont.systemFont(ofSize: 14, weight: .regular)
        cancelBtn.translatesAutoresizingMaskIntoConstraints = false
        cancelBtn.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)

        header.addSubview(titleLabel)
        header.addSubview(cancelBtn)
        view.addSubview(header)

        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            header.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            header.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            header.heightAnchor.constraint(equalToConstant: 48),
            titleLabel.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            titleLabel.leadingAnchor.constraint(equalTo: header.leadingAnchor),
            cancelBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            cancelBtn.trailingAnchor.constraint(equalTo: header.trailingAnchor)
        ])

        configureCamera()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    private func configureCamera() {
        #if targetEnvironment(simulator)
        finish(.failure(NSError(domain: "PsionicQR", code: 1, userInfo: [
            NSLocalizedDescriptionKey: "Camera unavailable in Simulator. Paste pairing link instead."
        ])))
        #else
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            startSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                Task { @MainActor in
                    guard let self else { return }
                    if granted {
                        self.startSession()
                    } else {
                        self.finish(.failure(NSError(domain: "PsionicQR", code: 2, userInfo: [
                            NSLocalizedDescriptionKey: "Camera access denied in Settings."
                        ])))
                    }
                }
            }
        default:
            finish(.failure(NSError(domain: "PsionicQR", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Camera access denied in Settings."
            ])))
        }
        #endif
    }

    private func startSession() {
        let session = AVCaptureSession()
        guard let videoDevice = AVCaptureDevice.default(for: .video),
              let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
              session.canAddInput(videoInput)
        else {
            finish(.failure(NSError(domain: "PsionicQR", code: 3, userInfo: [
                NSLocalizedDescriptionKey: "Camera input unavailable on this device."
            ])))
            return
        }
        session.addInput(videoInput)

        let metadataOutput = AVCaptureMetadataOutput()
        guard session.canAddOutput(metadataOutput) else {
            finish(.failure(NSError(domain: "PsionicQR", code: 4, userInfo: [
                NSLocalizedDescriptionKey: "QR scanner output unavailable."
            ])))
            return
        }
        session.addOutput(metadataOutput)
        metadataOutput.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
        metadataOutput.metadataObjectTypes = [.qr]

        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.insertSublayer(layer, at: 0)
        previewLayer = layer
        captureSession = session

        DispatchQueue.global(qos: .userInitiated).async {
            session.startRunning()
        }
    }

    nonisolated func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              readable.type == .qr,
              let raw = readable.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty
        else {
            return
        }
        Task { @MainActor in
            let feedback = UINotificationFeedbackGenerator()
            feedback.notificationOccurred(.success)
            self.finish(.success(raw))
        }
    }

    @objc private func cancelTapped() {
        finish(.failure(NSError(domain: "PsionicQR", code: 0, userInfo: [
            NSLocalizedDescriptionKey: "Cancelled"
        ])))
    }

    private func finish(_ result: Result<String, Error>) {
        guard !didFinish else { return }
        didFinish = true
        let session = captureSession
        captureSession = nil
        DispatchQueue.global(qos: .utility).async {
            session?.stopRunning()
        }
        dismiss(animated: true) { [onResult] in
            onResult(result)
        }
    }
}
