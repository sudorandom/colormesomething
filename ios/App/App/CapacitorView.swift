import SwiftUI
import UIKit
import WebKit
import Capacitor

private enum NativePngStorage {
    static let embeddedKeyword = "squirrel-coloring-v1"
    private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    private static let crcTable: [UInt32] = (0..<256).map { n -> UInt32 in
        var c = UInt32(n)
        for _ in 0..<8 {
            c = (c & 1) != 0 ? (0xEDB88320 ^ (c >> 1)) : (c >> 1)
        }
        return c
    }

    static func documentsDirectory() throws -> URL {
        let dir = try FileManager.default.url(
            for: .documentDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        return dir
    }

    static func sanitizePngFilename(_ raw: String) -> String? {
        let base = (raw as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty, !base.hasPrefix("."), base.lowercased().hasSuffix(".png") else {
            return nil
        }
        return base
    }

    static func sanitizeExportFilename(_ raw: String, fallback: String) -> String {
        let base = (raw as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        return base.isEmpty || base.hasPrefix(".") ? fallback : base
    }

    /// Reads only the `squirrel-coloring-v1` `tEXt` chunk from a PNG file without loading pixel `IDAT` chunks.
    static func extractEmbeddedText(at url: URL) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }

        guard let sigData = try? handle.read(upToCount: 8),
              sigData.count == 8,
              Array(sigData) == pngSignature else {
            return nil
        }

        var offset: UInt64 = 8
        while true {
            guard let header = try? handle.read(upToCount: 8), header.count == 8 else {
                break
            }
            let length = UInt32(header[0]) << 24 | UInt32(header[1]) << 16 | UInt32(header[2]) << 8 | UInt32(header[3])
            let chunkType = String(bytes: header[4..<8], encoding: .ascii) ?? ""

            if chunkType == "tEXt", length > 0, length < 32 * 1024 * 1024 {
                if let payload = try? handle.read(upToCount: Int(length)),
                   payload.count == Int(length),
                   let nullIdx = payload.firstIndex(of: 0) {
                    let keywordData = payload[payload.startIndex..<nullIdx]
                    if let keyword = String(data: keywordData, encoding: .ascii),
                       keyword == embeddedKeyword {
                        let textStart = payload.index(after: nullIdx)
                        let textData = payload[textStart..<payload.endIndex]
                        return String(data: textData, encoding: .isoLatin1)
                    }
                }
                offset += UInt64(12) + UInt64(length)
                do {
                    try handle.seek(toOffset: offset)
                } catch {
                    break
                }
                continue
            }

            if chunkType == "IEND" {
                break
            }

            offset += UInt64(12) + UInt64(length)
            do {
                try handle.seek(toOffset: offset)
            } catch {
                break
            }
        }
        return nil
    }

    static func listPngs() throws -> [[String: Any]] {
        let dir = try documentsDirectory()
        let urls = try FileManager.default.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey],
            options: [.skipsHiddenFiles]
        )

        var entries: [[String: Any]] = []
        for url in urls {
            guard url.pathExtension.lowercased() == "png" else { continue }
            let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey])
            guard values?.isRegularFile != false else { continue }
            guard let embeddedText = extractEmbeddedText(at: url) else { continue }

            let byteSize = values?.fileSize ?? 0
            let modifiedAtMs = Int64(((values?.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000.0).rounded())
            entries.append([
                "filename": url.lastPathComponent,
                "byteSize": byteSize,
                "modifiedAtMs": modifiedAtMs,
                "embeddedText": embeddedText,
                "filePath": url.path,
            ])
        }
        return entries
    }

    static func crc32(_ data: Data) -> UInt32 {
        var c: UInt32 = 0xFFFFFFFF
        data.withUnsafeBytes { rawBuf in
            for byte in rawBuf {
                c = crcTable[Int((c ^ UInt32(byte)) & 0xFF)] ^ (c >> 8)
            }
        }
        return c ^ 0xFFFFFFFF
    }

    private static func dosDateTime(from date: Date) -> (UInt16, UInt16) {
        let cal = Calendar(identifier: .gregorian)
        let comps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        let year = max(1980, min(2107, comps.year ?? 2025))
        let month = max(1, min(12, comps.month ?? 1))
        let day = max(1, min(31, comps.day ?? 1))
        let hour = max(0, min(23, comps.hour ?? 0))
        let minute = max(0, min(59, comps.minute ?? 0))
        let second = max(0, min(59, comps.second ?? 0)) / 2
        let dosTime = UInt16((hour << 11) | (minute << 5) | second)
        let dosDate = UInt16(((year - 1980) << 9) | (month << 5) | day)
        return (dosTime, dosDate)
    }

    private static func appendLE16(_ data: inout Data, _ value: UInt16) {
        var v = value.littleEndian
        withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
    }

    private static func appendLE32(_ data: inout Data, _ value: UInt32) {
        var v = value.littleEndian
        withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
    }

    /// Streams stored PNG files from `Documents/` directly into a standard uncompressed (STORE)
    /// ZIP archive on disk so peak memory stays bounded to a single PNG file.
    static func writeStoreZip(entries: [(sourceURL: URL, archiveName: String)], to destURL: URL) throws -> Int {
        if FileManager.default.fileExists(atPath: destURL.path) {
            try FileManager.default.removeItem(at: destURL)
        }
        FileManager.default.createFile(atPath: destURL.path, contents: nil)
        let out = try FileHandle(forWritingTo: destURL)
        defer { try? out.close() }

        struct CentralRecord {
            let nameData: Data
            let crc: UInt32
            let size: UInt32
            let dosTime: UInt16
            let dosDate: UInt16
            let localOffset: UInt32
        }

        var centralRecords: [CentralRecord] = []
        var offset: UInt64 = 0

        for entry in entries {
            guard let fileData = try? Data(contentsOf: entry.sourceURL), !fileData.isEmpty else {
                continue
            }
            guard fileData.count <= Int(UInt32.max), offset <= UInt64(UInt32.max) else {
                continue
            }
            let attrs = try? FileManager.default.attributesOfItem(atPath: entry.sourceURL.path)
            let modDate = (attrs?[.modificationDate] as? Date) ?? Date()
            let (dosTime, dosDate) = dosDateTime(from: modDate)
            let nameData = Data(entry.archiveName.utf8)
            let checksum = crc32(fileData)
            let size = UInt32(fileData.count)
            let localOffset = UInt32(offset)

            var localHeader = Data(capacity: 30 + nameData.count)
            appendLE32(&localHeader, 0x04034B50)
            appendLE16(&localHeader, 20) // version needed 2.0
            appendLE16(&localHeader, 0x0800) // UTF-8 filename flag
            appendLE16(&localHeader, 0) // STORE
            appendLE16(&localHeader, dosTime)
            appendLE16(&localHeader, dosDate)
            appendLE32(&localHeader, checksum)
            appendLE32(&localHeader, size)
            appendLE32(&localHeader, size)
            appendLE16(&localHeader, UInt16(nameData.count))
            appendLE16(&localHeader, 0)
            localHeader.append(nameData)

            try out.write(contentsOf: localHeader)
            try out.write(contentsOf: fileData)
            offset += UInt64(localHeader.count) + UInt64(fileData.count)

            centralRecords.append(
                CentralRecord(
                    nameData: nameData,
                    crc: checksum,
                    size: size,
                    dosTime: dosTime,
                    dosDate: dosDate,
                    localOffset: localOffset
                )
            )
        }

        let centralOffset = UInt32(min(offset, UInt64(UInt32.max)))
        var centralData = Data()
        for rec in centralRecords {
            appendLE32(&centralData, 0x02014B50)
            appendLE16(&centralData, 20) // version made by
            appendLE16(&centralData, 20) // version needed
            appendLE16(&centralData, 0x0800) // UTF-8
            appendLE16(&centralData, 0) // STORE
            appendLE16(&centralData, rec.dosTime)
            appendLE16(&centralData, rec.dosDate)
            appendLE32(&centralData, rec.crc)
            appendLE32(&centralData, rec.size)
            appendLE32(&centralData, rec.size)
            appendLE16(&centralData, UInt16(rec.nameData.count))
            appendLE16(&centralData, 0) // extra len
            appendLE16(&centralData, 0) // comment len
            appendLE16(&centralData, 0) // disk start
            appendLE16(&centralData, 0) // internal attrs
            appendLE32(&centralData, 0) // external attrs
            appendLE32(&centralData, rec.localOffset)
            centralData.append(rec.nameData)
        }
        try out.write(contentsOf: centralData)

        var eocd = Data(capacity: 22)
        appendLE32(&eocd, 0x06054B50)
        appendLE16(&eocd, 0)
        appendLE16(&eocd, 0)
        appendLE16(&eocd, UInt16(min(centralRecords.count, Int(UInt16.max))))
        appendLE16(&eocd, UInt16(min(centralRecords.count, Int(UInt16.max))))
        appendLE32(&eocd, UInt32(centralData.count))
        appendLE32(&eocd, centralOffset)
        appendLE16(&eocd, 0)
        try out.write(contentsOf: eocd)

        return centralRecords.count
    }
}

private final class NativeActionsMessageHandler: NSObject, WKScriptMessageHandler {
    weak var viewController: UIViewController?

    init(viewController: UIViewController) {
        self.viewController = viewController
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }

        switch action {
        case "shareImage", "shareFile":
            guard let dataUrl = body["dataUrl"] as? String,
                  let data = Self.decodeDataUrl(dataUrl) else {
                return
            }
            let rawName = (body["filename"] as? String) ?? "coloring-page.png"
            let filename = NativePngStorage.sanitizeExportFilename(rawName, fallback: "coloring-page.png")
            let anchorX = (body["anchorX"] as? NSNumber)?.doubleValue
            let anchorY = (body["anchorY"] as? NSNumber)?.doubleValue
            DispatchQueue.main.async {
                self.presentShareSheet(
                    data: data,
                    filename: filename,
                    anchorX: anchorX,
                    anchorY: anchorY
                )
            }

        case "printImage":
            guard let dataUrl = body["dataUrl"] as? String,
                  let data = Self.decodeDataUrl(dataUrl),
                  let image = UIImage(data: data) else {
                return
            }
            let title = (body["title"] as? String) ?? "Color Me Something"
            let anchorX = (body["anchorX"] as? NSNumber)?.doubleValue
            let anchorY = (body["anchorY"] as? NSNumber)?.doubleValue
            DispatchQueue.main.async {
                self.presentPrintSheet(
                    image: image,
                    title: title,
                    anchorX: anchorX,
                    anchorY: anchorY
                )
            }

        default:
            break
        }
    }

    static func decodeDataUrl(_ dataUrl: String) -> Data? {
        if let commaIndex = dataUrl.firstIndex(of: ",") {
            let base64 = String(dataUrl[dataUrl.index(after: commaIndex)...])
            return Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
        }
        return Data(base64Encoded: dataUrl, options: .ignoreUnknownCharacters)
    }

    static func anchorRect(in view: UIView, anchorX: Double?, anchorY: Double?) -> CGRect {
        let rawX = anchorX.map { CGFloat($0) } ?? max(44, view.bounds.width - 72)
        let rawY = anchorY.map { CGFloat($0) } ?? (view.safeAreaInsets.top + 36)
        let x = min(max(16, rawX), max(16, view.bounds.width - 16))
        let y = min(max(16, rawY), max(16, view.bounds.height - 16))
        return CGRect(x: x, y: y, width: 1, height: 1)
    }

    static func topPresenter(from root: UIViewController) -> UIViewController {
        var current = root
        while let presented = current.presentedViewController, !presented.isBeingDismissed {
            current = presented
        }
        return current
    }

    static func presentShareFileURL(
        _ fileURL: URL,
        from rootVC: UIViewController,
        anchorX: Double?,
        anchorY: Double?
    ) {
        let presenter = topPresenter(from: rootVC)
        let activityVC = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
        if let popover = activityVC.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = anchorRect(in: presenter.view, anchorX: anchorX, anchorY: anchorY)
            popover.permittedArrowDirections = [.up, .any]
        }
        presenter.present(activityVC, animated: true)
    }

    private func presentShareSheet(
        data: Data,
        filename: String,
        anchorX: Double?,
        anchorY: Double?
    ) {
        guard let vc = viewController else { return }
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("ColorMeSomethingShare", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            let fileURL = tempDir.appendingPathComponent(filename)
            try data.write(to: fileURL, options: .atomic)
            Self.presentShareFileURL(fileURL, from: vc, anchorX: anchorX, anchorY: anchorY)
        } catch {
            if let image = UIImage(data: data) {
                let presenter = Self.topPresenter(from: vc)
                let activityVC = UIActivityViewController(activityItems: [image], applicationActivities: nil)
                if let popover = activityVC.popoverPresentationController {
                    popover.sourceView = presenter.view
                    popover.sourceRect = Self.anchorRect(in: presenter.view, anchorX: anchorX, anchorY: anchorY)
                    popover.permittedArrowDirections = [.up, .any]
                }
                presenter.present(activityVC, animated: true)
            }
        }
    }

    private func presentPrintSheet(
        image: UIImage,
        title: String,
        anchorX: Double?,
        anchorY: Double?
    ) {
        guard let vc = viewController, UIPrintInteractionController.isPrintingAvailable else {
            return
        }
        let printController = UIPrintInteractionController.shared
        let printInfo = UIPrintInfo(dictionary: nil)
        printInfo.outputType = .general
        printInfo.jobName = title
        printController.printInfo = printInfo
        printController.printingItem = image

        if UIDevice.current.userInterfaceIdiom == .pad {
            let rect = Self.anchorRect(in: vc.view, anchorX: anchorX, anchorY: anchorY)
            printController.present(from: rect, in: vc.view, animated: true, completionHandler: nil)
        } else {
            printController.present(animated: true, completionHandler: nil)
        }
    }
}

private final class NativeStorageMessageHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var viewController: UIViewController?
    private let ioQueue = DispatchQueue(label: "com.colormesomething.storage", qos: .userInitiated)

    init(viewController: UIViewController) {
        self.viewController = viewController
        super.init()
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            replyHandler(nil, "Invalid storage message")
            return
        }

        switch action {
        case "listPngs":
            ioQueue.async {
                do {
                    let entries = try NativePngStorage.listPngs()
                    DispatchQueue.main.async {
                        replyHandler(["entries": entries], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        case "writePng":
            guard let rawFilename = body["filename"] as? String,
                  let filename = NativePngStorage.sanitizePngFilename(rawFilename),
                  let base64 = body["base64"] as? String else {
                replyHandler(nil, "Invalid writePng arguments")
                return
            }
            let replaceRaw = body["replaceFilename"] as? String
            let replaceFilename = replaceRaw.flatMap { NativePngStorage.sanitizePngFilename($0) }
            ioQueue.async {
                do {
                    guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else {
                        throw NSError(domain: "ColorMeStorage", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid base64 PNG data"])
                    }
                    let dir = try NativePngStorage.documentsDirectory()
                    let destURL = dir.appendingPathComponent(filename)
                    try data.write(to: destURL, options: .atomic)
                    if let oldName = replaceFilename, oldName != filename {
                        let oldURL = dir.appendingPathComponent(oldName)
                        if FileManager.default.fileExists(atPath: oldURL.path) {
                            try? FileManager.default.removeItem(at: oldURL)
                        }
                    }
                    let modifiedAtMs = Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
                    DispatchQueue.main.async {
                        replyHandler([
                            "filename": filename,
                            "byteSize": data.count,
                            "modifiedAtMs": modifiedAtMs,
                            "filePath": destURL.path,
                        ], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        case "readPng":
            guard let rawFilename = body["filename"] as? String,
                  let filename = NativePngStorage.sanitizePngFilename(rawFilename) else {
                replyHandler(nil, "Invalid readPng filename")
                return
            }
            ioQueue.async {
                do {
                    let dir = try NativePngStorage.documentsDirectory()
                    let url = dir.appendingPathComponent(filename)
                    let data = try Data(contentsOf: url)
                    let base64 = data.base64EncodedString()
                    DispatchQueue.main.async {
                        replyHandler([
                            "filename": filename,
                            "byteSize": data.count,
                            "base64": base64,
                        ], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        case "deletePng":
            guard let rawFilename = body["filename"] as? String,
                  let filename = NativePngStorage.sanitizePngFilename(rawFilename) else {
                replyHandler(nil, "Invalid deletePng filename")
                return
            }
            ioQueue.async {
                do {
                    let dir = try NativePngStorage.documentsDirectory()
                    let url = dir.appendingPathComponent(filename)
                    if FileManager.default.fileExists(atPath: url.path) {
                        try FileManager.default.removeItem(at: url)
                    }
                    DispatchQueue.main.async {
                        replyHandler(["ok": true], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        case "shareStoredPng":
            guard let rawFilename = body["filename"] as? String,
                  let filename = NativePngStorage.sanitizePngFilename(rawFilename) else {
                replyHandler(nil, "Invalid shareStoredPng filename")
                return
            }
            let exportName = NativePngStorage.sanitizeExportFilename(
                (body["exportName"] as? String) ?? filename,
                fallback: filename
            )
            let anchorX = (body["anchorX"] as? NSNumber)?.doubleValue
            let anchorY = (body["anchorY"] as? NSNumber)?.doubleValue
            ioQueue.async {
                do {
                    let dir = try NativePngStorage.documentsDirectory()
                    let srcURL = dir.appendingPathComponent(filename)
                    let tempDir = FileManager.default.temporaryDirectory
                        .appendingPathComponent("ColorMeSomethingShare", isDirectory: true)
                    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
                    let shareURL = tempDir.appendingPathComponent(exportName)
                    if FileManager.default.fileExists(atPath: shareURL.path) {
                        try FileManager.default.removeItem(at: shareURL)
                    }
                    try FileManager.default.copyItem(at: srcURL, to: shareURL)
                    DispatchQueue.main.async {
                        guard let vc = self.viewController else {
                            replyHandler(nil, "View controller unavailable")
                            return
                        }
                        NativeActionsMessageHandler.presentShareFileURL(
                            shareURL,
                            from: vc,
                            anchorX: anchorX,
                            anchorY: anchorY
                        )
                        replyHandler(["status": "shared"], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        case "exportZip":
            let zipFilename = NativePngStorage.sanitizeExportFilename(
                (body["zipFilename"] as? String) ?? "coloring-book.zip",
                fallback: "coloring-book.zip"
            )
            let rawEntries = (body["entries"] as? [[String: Any]]) ?? []
            let anchorX = (body["anchorX"] as? NSNumber)?.doubleValue
            let anchorY = (body["anchorY"] as? NSNumber)?.doubleValue
            ioQueue.async {
                do {
                    let dir = try NativePngStorage.documentsDirectory()
                    var pairs: [(sourceURL: URL, archiveName: String)] = []
                    for item in rawEntries {
                        guard let rawName = item["filename"] as? String,
                              let safeName = NativePngStorage.sanitizePngFilename(rawName) else {
                            continue
                        }
                        let archiveName = NativePngStorage.sanitizeExportFilename(
                            (item["archiveName"] as? String) ?? safeName,
                            fallback: safeName
                        )
                        let srcURL = dir.appendingPathComponent(safeName)
                        if FileManager.default.fileExists(atPath: srcURL.path) {
                            pairs.append((srcURL, archiveName))
                        }
                    }
                    guard !pairs.isEmpty else {
                        throw NSError(domain: "ColorMeStorage", code: 2, userInfo: [NSLocalizedDescriptionKey: "No PNG files found to archive"])
                    }
                    let tempDir = FileManager.default.temporaryDirectory
                        .appendingPathComponent("ColorMeSomethingShare", isDirectory: true)
                    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
                    let zipURL = tempDir.appendingPathComponent(zipFilename)
                    let count = try NativePngStorage.writeStoreZip(entries: pairs, to: zipURL)
                    guard count > 0 else {
                        throw NSError(domain: "ColorMeStorage", code: 3, userInfo: [NSLocalizedDescriptionKey: "ZIP archive was empty"])
                    }
                    DispatchQueue.main.async {
                        guard let vc = self.viewController else {
                            replyHandler(nil, "View controller unavailable")
                            return
                        }
                        NativeActionsMessageHandler.presentShareFileURL(
                            zipURL,
                            from: vc,
                            anchorX: anchorX,
                            anchorY: anchorY
                        )
                        replyHandler(["status": "shared", "count": count], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        default:
            replyHandler(nil, "Unknown storage action: \(action)")
        }
    }
}

final class ColorMeSomethingBridgeViewController: CAPBridgeViewController {
    private static let nativeBridgeName = "colorMeNative"
    private static let storageBridgeName = "colorMeStorage"
    private var nativeHandler: NativeActionsMessageHandler?
    private var storageHandler: NativeStorageMessageHandler?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = self.webView else { return }
        let handler = NativeActionsMessageHandler(viewController: self)
        nativeHandler = handler
        webView.configuration.userContentController.add(handler, name: Self.nativeBridgeName)

        let storage = NativeStorageMessageHandler(viewController: self)
        storageHandler = storage
        webView.configuration.userContentController.addScriptMessageHandler(
            storage,
            contentWorld: .page,
            name: Self.storageBridgeName
        )
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ColorMeSomethingBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
