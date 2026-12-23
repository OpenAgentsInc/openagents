import AVFoundation
import UIKit
import Vision

@MainActor
final class QrScannerSheetController: UIViewController,
    AVCaptureMetadataOutputObjectsDelegate,
    AVCaptureVideoDataOutputSampleBufferDelegate
{
    private let onResult: (Result<String, Error>) -> Void
    private var captureSession: AVCaptureSession?
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var reticleLayer: CAShapeLayer?
    private let sessionQueue = DispatchQueue(label: "com.openagents.psioniccode.qr.session", qos: .userInitiated)
    private let visionQueue = DispatchQueue(label: "com.openagents.psioniccode.qr.vision", qos: .userInitiated)
    private var didFinish = false
    private var isVisionBusy = false
    private var activeVideoDevice: AVCaptureDevice?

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
        cancelBtn.setTitleColor(UIColor(white: 0.80, alpha: 1.0), for: .normal)
        cancelBtn.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .regular)
        cancelBtn.translatesAutoresizingMaskIntoConstraints = false
        cancelBtn.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)

        header.addSubview(titleLabel)
        header.addSubview(cancelBtn)
        view.addSubview(header)

        let hint = UILabel()
        hint.text = "Point at the QR code shown by psi pair"
        hint.textColor = UIColor(white: 0.82, alpha: 0.92)
        hint.font = UIFont.systemFont(ofSize: 13, weight: .regular)
        hint.textAlignment = .center
        hint.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(hint)

        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            header.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            header.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            header.heightAnchor.constraint(equalToConstant: 48),
            titleLabel.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            titleLabel.leadingAnchor.constraint(equalTo: header.leadingAnchor),
            cancelBtn.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            cancelBtn.trailingAnchor.constraint(equalTo: header.trailingAnchor),
            hint.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -28),
            hint.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            hint.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24)
        ])

        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTapToFocus(_:)))
        view.addGestureRecognizer(tap)

        configureCamera()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
        updateReticle()
    }

    private func updateReticle() {
        let side = min(view.bounds.width, view.bounds.height) * 0.68
        let rect = CGRect(
            x: (view.bounds.width - side) / 2,
            y: (view.bounds.height - side) / 2,
            width: side,
            height: side
        )
        let corner: CGFloat = 24
        let path = UIBezierPath()
        // Top-left
        path.move(to: CGPoint(x: rect.minX, y: rect.minY + corner))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.minX + corner, y: rect.minY))
        // Top-right
        path.move(to: CGPoint(x: rect.maxX - corner, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + corner))
        // Bottom-right
        path.move(to: CGPoint(x: rect.maxX, y: rect.maxY - corner))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.maxX - corner, y: rect.maxY))
        // Bottom-left
        path.move(to: CGPoint(x: rect.minX + corner, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - corner))

        let layer = reticleLayer ?? {
            let l = CAShapeLayer()
            l.fillColor = UIColor.clear.cgColor
            l.strokeColor = UIColor(red: 0.42, green: 0.76, blue: 0.85, alpha: 0.90).cgColor
            l.lineWidth = 3
            l.lineCap = .square
            view.layer.addSublayer(l)
            reticleLayer = l
            return l
        }()
        layer.path = path.cgPath
    }

    @objc private func handleTapToFocus(_ gesture: UITapGestureRecognizer) {
        guard let device = activeVideoDevice, let layer = previewLayer else { return }
        let point = layer.captureDevicePointConverted(fromLayerPoint: gesture.location(in: view))
        sessionQueue.async {
            guard (try? device.lockForConfiguration()) != nil else { return }
            defer { device.unlockForConfiguration() }
            if device.isFocusPointOfInterestSupported {
                device.focusPointOfInterest = point
            }
            if device.isFocusModeSupported(.continuousAutoFocus) {
                device.focusMode = .continuousAutoFocus
            }
            if device.isExposurePointOfInterestSupported {
                device.exposurePointOfInterest = point
            }
            if device.isExposureModeSupported(.continuousAutoExposure) {
                device.exposureMode = .continuousAutoExposure
            }
        }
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
        session.beginConfiguration()
        if session.canSetSessionPreset(.hd1920x1080) {
            session.sessionPreset = .hd1920x1080
        } else if session.canSetSessionPreset(.high) {
            session.sessionPreset = .high
        }

        let videoDevice = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
            ?? AVCaptureDevice.default(for: .video)

        guard let videoDevice,
              let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
              session.canAddInput(videoInput)
        else {
            session.commitConfiguration()
            finish(.failure(NSError(domain: "PsionicQR", code: 3, userInfo: [
                NSLocalizedDescriptionKey: "Camera input unavailable on this device."
            ])))
            return
        }
        session.addInput(videoInput)
        activeVideoDevice = videoDevice

        if (try? videoDevice.lockForConfiguration()) != nil {
            if videoDevice.isFocusModeSupported(.continuousAutoFocus) {
                videoDevice.focusMode = .continuousAutoFocus
            }
            if videoDevice.isAutoFocusRangeRestrictionSupported {
                videoDevice.autoFocusRangeRestriction = .near
            }
            if videoDevice.isExposureModeSupported(.continuousAutoExposure) {
                videoDevice.exposureMode = .continuousAutoExposure
            }
            if videoDevice.isLowLightBoostSupported {
                videoDevice.automaticallyEnablesLowLightBoostWhenAvailable = true
            }
            videoDevice.unlockForConfiguration()
        }

        // Engine 1: AVFoundation hardware QR detector
        let metadataOutput = AVCaptureMetadataOutput()
        if session.canAddOutput(metadataOutput) {
            session.addOutput(metadataOutput)
            metadataOutput.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
            if metadataOutput.availableMetadataObjectTypes.contains(.qr) {
                metadataOutput.metadataObjectTypes = [.qr]
            }
        }

        // Engine 2: Apple Vision barcode detector (handles high-density terminal Unicode QRs, moire & glare on LCD screens)
        let videoOutput = AVCaptureVideoDataOutput()
        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
        ]
        if session.canAddOutput(videoOutput) {
            session.addOutput(videoOutput)
            videoOutput.setSampleBufferDelegate(self, queue: visionQueue)
        }

        session.commitConfiguration()

        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.insertSublayer(layer, at: 0)
        previewLayer = layer
        captureSession = session
        updateReticle()

        sessionQueue.async {
            session.startRunning()
        }
    }

    private func acceptScannedPayload(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !didFinish else { return }
        reticleLayer?.strokeColor = UIColor(red: 0.29, green: 0.87, blue: 0.50, alpha: 1.0).cgColor
        let feedback = UINotificationFeedbackGenerator()
        feedback.notificationOccurred(.success)
        finish(.success(trimmed))
    }

    nonisolated func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard let readable = metadataObjects.first(where: { ($0 as? AVMetadataMachineReadableCodeObject)?.type == .qr })
                as? AVMetadataMachineReadableCodeObject,
              let raw = readable.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty
        else {
            return
        }
        Task { @MainActor in
            self.acceptScannedPayload(raw)
        }
    }

    nonisolated func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let shouldRun = DispatchQueue.main.sync { () -> Bool in
            if self.didFinish || self.isVisionBusy { return false }
            self.isVisionBusy = true
            return true
        }
        guard shouldRun else { return }

        let request = VNDetectBarcodesRequest { [weak self] req, _ in
            let payload = (req.results as? [VNBarcodeObservation])?
                .compactMap { $0.payloadStringValue?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .first { !$0.isEmpty }
            Task { @MainActor in
                guard let self else { return }
                self.isVisionBusy = false
                if let payload {
                    self.acceptScannedPayload(payload)
                }
            }
        }
        request.symbologies = [.qr]
        if #available(iOS 15.0, *) {
            request.revision = VNDetectBarcodesRequestRevision3
        }
        let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: .right, options: [:])
        do {
            try handler.perform([request])
        } catch {
            Task { @MainActor in
                self.isVisionBusy = false
            }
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
        sessionQueue.async {
            session?.stopRunning()
        }
        dismiss(animated: true) { [onResult] in
            onResult(result)
        }
    }
}
