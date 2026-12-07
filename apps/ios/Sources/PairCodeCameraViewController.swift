// Firm reason: 6 (iOS native AVFoundation camera QR scanner for dual-track desktop pairing #14351).
import AVFoundation
import UIKit

@MainActor
final class PairCodeCameraViewController: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
    private let onComplete: (Result<String, PairScanError>) -> Void
    private var completed = false
    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?

    enum PairScanError: Error {
        case cancelled
        case unavailable(String)
    }

    init(onComplete: @escaping (Result<String, PairScanError>) -> Void) {
        self.onComplete = onComplete
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        setupOverlay()
        configureCaptureSession()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        stopSession()
    }

    private func setupOverlay() {
        let cancelButton = UIButton(type: .system)
        cancelButton.setTitle("Cancel", for: .normal)
        cancelButton.setTitleColor(.white, for: .normal)
        cancelButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .medium)
        cancelButton.translatesAutoresizingMaskIntoConstraints = false
        cancelButton.addTarget(self, action: #selector(handleCancel), for: .touchUpInside)

        let titleLabel = UILabel()
        titleLabel.text = "Scan desktop QR code"
        titleLabel.textColor = .white
        titleLabel.font = .systemFont(ofSize: 15, weight: .medium)
        titleLabel.textAlignment = .center
        titleLabel.translatesAutoresizingMaskIntoConstraints = false

        let guide = UIView()
        guide.layer.borderColor = UIColor.white.withAlphaComponent(0.75).cgColor
        guide.layer.borderWidth = 1.5
        guide.layer.cornerRadius = 16
        guide.backgroundColor = .clear
        guide.isUserInteractionEnabled = false
        guide.translatesAutoresizingMaskIntoConstraints = false

        view.addSubview(guide)
        view.addSubview(titleLabel)
        view.addSubview(cancelButton)

        NSLayoutConstraint.activate([
            guide.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            guide.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            guide.widthAnchor.constraint(equalToConstant: 240),
            guide.heightAnchor.constraint(equalToConstant: 240),
            titleLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            titleLabel.bottomAnchor.constraint(equalTo: guide.topAnchor, constant: -20),
            cancelButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
            cancelButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
        ])
    }

    private func configureCaptureSession() {
        guard let device = AVCaptureDevice.default(for: .video) else {
            finish(.failure(.unavailable("Camera is unavailable on this device.")))
            return
        }
        do {
            let input = try AVCaptureDeviceInput(device: device)
            guard session.canAddInput(input) else {
                finish(.failure(.unavailable("Could not start camera input.")))
                return
            }
            session.addInput(input)

            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else {
                finish(.failure(.unavailable("Could not initialize QR scanner.")))
                return
            }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            output.metadataObjectTypes = [.qr]

            let preview = AVCaptureVideoPreviewLayer(session: session)
            preview.videoGravity = .resizeAspectFill
            preview.frame = view.bounds
            view.layer.insertSublayer(preview, at: 0)
            previewLayer = preview

            let captureSession = session
            DispatchQueue.global(qos: .userInitiated).async {
                captureSession.startRunning()
            }
        } catch {
            finish(.failure(.unavailable(error.localizedDescription)))
        }
    }

    private func stopSession() {
        if session.isRunning {
            let captureSession = session
            DispatchQueue.global(qos: .userInitiated).async {
                captureSession.stopRunning()
            }
        }
    }

    @objc private func handleCancel() {
        finish(.failure(.cancelled))
    }

    private func finish(_ result: Result<String, PairScanError>) {
        guard !completed else { return }
        completed = true
        stopSession()
        dismiss(animated: true) { [onComplete] in
            onComplete(result)
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        for obj in metadataObjects {
            if let readable = obj as? AVMetadataMachineReadableCodeObject,
               readable.type == .qr,
               let raw = readable.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
               !raw.isEmpty {
                let generator = UINotificationFeedbackGenerator()
                generator.notificationOccurred(.success)
                finish(.success(raw))
                return
            }
        }
    }
}
