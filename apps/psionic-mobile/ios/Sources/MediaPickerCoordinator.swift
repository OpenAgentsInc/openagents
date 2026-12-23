import Foundation
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers

@MainActor
final class MediaPickerCoordinator: NSObject,
    PHPickerViewControllerDelegate,
    UIImagePickerControllerDelegate,
    UINavigationControllerDelegate,
    UIDocumentPickerDelegate
{
    private var completion: (([PickedAttachmentRecord]) -> Void)?
    private var maxItems: Int = 4

    func presentPicker(
        source: String,
        maxItems: Int,
        from presenter: UIViewController,
        completion: @escaping ([PickedAttachmentRecord]) -> Void
    ) {
        #if targetEnvironment(simulator)
        if let simMock = Self.consumeSimulatorMockAttachmentsIfPresent() {
            completion(simMock)
            return
        }
        #endif

        self.maxItems = max(1, min(8, maxItems))
        self.completion = completion

        switch source {
        case "camera":
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                let picker = UIImagePickerController()
                picker.sourceType = .camera
                picker.mediaTypes = [UTType.image.identifier]
                picker.delegate = self
                presenter.present(picker, animated: true)
            } else {
                presentPhotoLibraryPicker(from: presenter)
            }

        case "files":
            let types: [UTType] = [
                .image,
                .pdf,
                .plainText,
                .json,
                .commaSeparatedText,
                .sourceCode
            ]
            let docPicker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
            docPicker.allowsMultipleSelection = self.maxItems > 1
            docPicker.delegate = self
            presenter.present(docPicker, animated: true)

        default:
            presentPhotoLibraryPicker(from: presenter)
        }
    }

    private func presentPhotoLibraryPicker(from presenter: UIViewController) {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = maxItems
        config.filter = .images
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    private func finish(_ items: [PickedAttachmentRecord]) {
        let cb = completion
        completion = nil
        cb?(items)
    }

    nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        Task { @MainActor in
            picker.dismiss(animated: true)
            if results.isEmpty {
                self.finish([])
                return
            }
            var out: [PickedAttachmentRecord] = []
            for res in results.prefix(self.maxItems) {
                let suggested = (res.itemProvider.suggestedName ?? "photo") + ".jpg"
                if let rawData = await Self.loadProviderData(res.itemProvider, typeId: UTType.image.identifier),
                   let normalized = AttachmentMediaNormalizer.normalizeImageData(rawData, fileName: suggested)
                {
                    out.append(normalized)
                }
            }
            self.finish(out)
        }
    }

    nonisolated func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        Task { @MainActor in
            picker.dismiss(animated: true)
            self.finish([])
        }
    }

    nonisolated func imagePickerController(
        _ picker: UIImagePickerController,
        didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
        let image = (info[.editedImage] ?? info[.originalImage]) as? UIImage
        Task { @MainActor in
            picker.dismiss(animated: true)
            guard let image,
                  let jpegData = image.jpegData(compressionQuality: 0.92),
                  let normalized = AttachmentMediaNormalizer.normalizeImageData(jpegData, fileName: "camera.jpg")
            else {
                self.finish([])
                return
            }
            self.finish([normalized])
        }
    }

    nonisolated func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        Task { @MainActor in
            self.finish([])
        }
    }

    nonisolated func documentPicker(
        _ controller: UIDocumentPickerViewController,
        didPickDocumentsAt urls: [URL]
    ) {
        Task { @MainActor in
            var out: [PickedAttachmentRecord] = []
            for url in urls.prefix(self.maxItems) {
                let scoped = url.startAccessingSecurityScopedResource()
                defer {
                    if scoped { url.stopAccessingSecurityScopedResource() }
                }
                if let data = try? Data(contentsOf: url),
                   let normalized = AttachmentMediaNormalizer.normalizeFileData(
                       data,
                       fileName: url.lastPathComponent
                   )
                {
                    out.append(normalized)
                }
            }
            self.finish(out)
        }
    }

    private nonisolated static func loadProviderData(
        _ provider: NSItemProvider,
        typeId: String
    ) async -> Data? {
        await withCheckedContinuation { cont in
            provider.loadDataRepresentation(forTypeIdentifier: typeId) { data, _ in
                cont.resume(returning: data)
            }
        }
    }

    #if targetEnvironment(simulator)
    private static var consumedSimMockOnce = false

    private static func consumeSimulatorMockAttachmentsIfPresent() -> [PickedAttachmentRecord]? {
        let env = ProcessInfo.processInfo.environment
        guard !consumedSimMockOnce else { return nil }
        if let mockPath = env["PSIONIC_SIM_MOCK_ATTACHMENT_PATH"],
           !mockPath.isEmpty,
           let data = try? Data(contentsOf: URL(fileURLWithPath: mockPath))
        {
            consumedSimMockOnce = true
            let name = URL(fileURLWithPath: mockPath).lastPathComponent
            if let item = AttachmentMediaNormalizer.normalizeFileData(data, fileName: name) {
                return [item]
            }
        }
        return nil
    }
    #endif

    // MARK: - RecentPhotoPeek (inline photo strip inside + Attach)

    nonisolated static func listRecentPhotos(
        limit: Int,
        requestAccess: Bool
    ) async -> (permission: String, photos: [[String: Any]]) {
        var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status == .notDetermined {
            if !requestAccess {
                return ("prompt", [])
            }
            status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        }
        guard status == .authorized || status == .limited else {
            return ("denied", [])
        }
        let permissionLabel = status == .limited ? "limited" : "authorized"
        let clampedLimit = max(1, min(12, limit))

        let fetchOpts = PHFetchOptions()
        fetchOpts.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        fetchOpts.fetchLimit = clampedLimit
        let assets = PHAsset.fetchAssets(with: .image, options: fetchOpts)

        let manager = PHImageManager.default()
        let reqOpts = PHImageRequestOptions()
        reqOpts.deliveryMode = .fastFormat
        reqOpts.resizeMode = .fast
        reqOpts.isNetworkAccessAllowed = true
        reqOpts.isSynchronous = false
        let targetSize = CGSize(width: 176, height: 176)

        var results: [[String: Any]] = []
        for idx in 0..<assets.count {
            let asset = assets.object(at: idx)
            if let thumbDataUrl = await requestThumbDataUrl(
                manager: manager,
                asset: asset,
                targetSize: targetSize,
                options: reqOpts
            ) {
                var entry: [String: Any] = [
                    "assetId": asset.localIdentifier,
                    "thumbDataUrl": thumbDataUrl,
                    "width": asset.pixelWidth,
                    "height": asset.pixelHeight
                ]
                if let created = asset.creationDate {
                    entry["createdAtMs"] = Int64(created.timeIntervalSince1970 * 1000.0)
                }
                results.append(entry)
            }
        }
        return (permissionLabel, results)
    }

    nonisolated static func pickRecentPhoto(assetId: String) async -> PickedAttachmentRecord? {
        let trimmed = assetId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let fetched = PHAsset.fetchAssets(withLocalIdentifiers: [trimmed], options: nil)
        guard let asset = fetched.firstObject else { return nil }

        let reqOpts = PHImageRequestOptions()
        reqOpts.deliveryMode = .highQualityFormat
        reqOpts.isNetworkAccessAllowed = true
        reqOpts.version = .current

        let rawData: Data? = await withCheckedContinuation { cont in
            var resumed = false
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: reqOpts) { data, _, _, _ in
                guard !resumed else { return }
                resumed = true
                cont.resume(returning: data)
            }
        }
        guard let rawData else { return nil }
        let resources = PHAssetResource.assetResources(for: asset)
        let suggested = resources.first?.originalFilename ?? "recent-photo.jpg"
        return AttachmentMediaNormalizer.normalizeImageData(rawData, fileName: suggested)
    }

    private nonisolated static func requestThumbDataUrl(
        manager: PHImageManager,
        asset: PHAsset,
        targetSize: CGSize,
        options: PHImageRequestOptions
    ) async -> String? {
        await withCheckedContinuation { cont in
            var resumed = false
            manager.requestImage(
                for: asset,
                targetSize: targetSize,
                contentMode: .aspectFill,
                options: options
            ) { image, _ in
                guard !resumed else { return }
                resumed = true
                guard let image, let jpeg = image.jpegData(compressionQuality: 0.68) else {
                    cont.resume(returning: nil)
                    return
                }
                cont.resume(returning: "data:image/jpeg;base64,\(jpeg.base64EncodedString())")
            }
        }
    }
}
