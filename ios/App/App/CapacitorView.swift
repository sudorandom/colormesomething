import SwiftUI
import UIKit
import UniformTypeIdentifiers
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

    /// Reads only the `squirrel-coloring-v1` `zTXt` or legacy `tEXt` chunk from a PNG file without loading pixel `IDAT` chunks.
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

            if (chunkType == "zTXt" || chunkType == "tEXt"), length > 0, length < 32 * 1024 * 1024 {
                if let payload = try? handle.read(upToCount: Int(length)),
                   payload.count == Int(length),
                   let nullIdx = payload.firstIndex(of: 0) {
                    let keywordData = payload[payload.startIndex..<nullIdx]
                    if let keyword = String(data: keywordData, encoding: .ascii),
                       keyword == embeddedKeyword {
                        let afterNull = payload.index(after: nullIdx)
                        if chunkType == "zTXt" {
                            if afterNull < payload.endIndex, payload[afterNull] == 0 {
                                let compressedStart = payload.index(after: afterNull)
                                let compressedData = payload[compressedStart..<payload.endIndex]
                                return "ztxtb64:" + compressedData.base64EncodedString()
                            }
                        } else {
                            let textData = payload[afterNull..<payload.endIndex]
                            return String(data: textData, encoding: .isoLatin1)
                        }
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

        case "readyForIncomingFiles":
            DispatchQueue.main.async {
                NativeInboundFileBridge.shared.markWebReady()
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

final class NativeInboundFileBridge {
    static let shared = NativeInboundFileBridge()

    private weak var webView: WKWebView?
    private var webReady = false
    private var pendingPayloads: [[String: String]] = []

    private init() {}

    func attach(webView: WKWebView) {
        DispatchQueue.main.async {
            self.webView = webView
            if self.webReady {
                self.flushPending()
            }
        }
    }

    func markWebReady() {
        DispatchQueue.main.async {
            self.webReady = true
            self.flushPending()
            NotificationCenter.default.post(name: .colorMeWebReady, object: nil)
        }
    }

    func dispatchNativeDrag(active: Bool) {
        DispatchQueue.main.async { [weak self] in
            let js = "window.dispatchEvent(new CustomEvent('colormesomething:nativedrag',{detail:{active:\(active ? "true" : "false")}}));"
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func enqueueOrDispatch(data: Data, filename: String, mimeType: String) {
        let payload: [String: String] = [
            "filename": filename,
            "mimeType": mimeType,
            "base64": data.base64EncodedString(),
        ]
        DispatchQueue.main.async {
            if self.webReady, let webView = self.webView {
                self.evaluateDrop(payload: payload, in: webView)
            } else {
                self.pendingPayloads.append(payload)
            }
        }
    }

    func handleIncomingFileURL(_ url: URL) {
        DispatchQueue.global(qos: .userInitiated).async {
            let accessing = url.startAccessingSecurityScopedResource()
            defer {
                if accessing {
                    url.stopAccessingSecurityScopedResource()
                }
            }
            guard let rawData = try? Data(contentsOf: url), !rawData.isEmpty else { return }

            let originalName = url.lastPathComponent.isEmpty ? "shared-image.png" : url.lastPathComponent
            let ext = url.pathExtension.lowercased()

            // Convert HEIC/HEIF or TIFF to lossless PNG so the web canvas decodes cleanly everywhere;
            // keep PNG/SVG/JPG/WebP/GIF/ZIP/GZ/JSON/PB raw so embedded stroke metadata stays intact.
            if ext == "heic" || ext == "heif" || ext == "tif" || ext == "tiff" {
                if let image = UIImage(data: rawData), let pngData = image.pngData(), !pngData.isEmpty {
                    let stem = (originalName as NSString).deletingPathExtension
                    let pngName = (stem.isEmpty ? "shared-image" : stem) + ".png"
                    self.enqueueOrDispatch(data: pngData, filename: pngName, mimeType: "image/png")
                    return
                }
            }

            let mime = Self.inferMime(for: originalName)
            self.enqueueOrDispatch(data: rawData, filename: originalName, mimeType: mime)
        }
    }

    private func flushPending() {
        guard webReady, let webView = self.webView, !pendingPayloads.isEmpty else { return }
        let items = pendingPayloads
        pendingPayloads.removeAll()
        for payload in items {
            evaluateDrop(payload: payload, in: webView)
        }
    }

    private func evaluateDrop(payload: [String: String], in webView: WKWebView) {
        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let jsonString = String(data: jsonData, encoding: .utf8) else {
            return
        }
        let js = "(function(p){if(window.__colorMeNativeDropReady){window.dispatchEvent(new CustomEvent('colormesomething:nativedrop',{detail:p}));}else{(window.__colorMePendingNativeDrops=window.__colorMePendingNativeDrops||[]).push(p);}})(\(jsonString));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    static func inferMime(for filename: String) -> String {
        let lower = filename.lowercased()
        if lower.hasSuffix(".png") { return "image/png" }
        if lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg") { return "image/jpeg" }
        if lower.hasSuffix(".webp") { return "image/webp" }
        if lower.hasSuffix(".svg") { return "image/svg+xml" }
        if lower.hasSuffix(".gif") { return "image/gif" }
        if lower.hasSuffix(".zip") { return "application/zip" }
        if lower.hasSuffix(".gz") { return "application/gzip" }
        if lower.hasSuffix(".json") { return "application/json" }
        return "application/octet-stream"
    }
}

private final class NativeDropInteractionDelegate: NSObject, UIDropInteractionDelegate {
    private static let rawPreservedTypes: [(type: UTType, mime: String, ext: String)] = [
        (.png, "image/png", "png"),
        (.svg, "image/svg+xml", "svg"),
        (.zip, "application/zip", "zip"),
        (.gzip, "application/gzip", "gz"),
        (.json, "application/json", "json"),
        (.jpeg, "image/jpeg", "jpg"),
        (.webP, "image/webp", "webp"),
    ]

    private static let supportedTypeIdentifiers: [String] = [
        UTType.png.identifier,
        UTType.svg.identifier,
        UTType.jpeg.identifier,
        UTType.webP.identifier,
        UTType.heic.identifier,
        UTType.image.identifier,
        UTType.zip.identifier,
        UTType.gzip.identifier,
        UTType.json.identifier,
        UTType.fileURL.identifier,
    ]

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
        session.canLoadObjects(ofClass: UIImage.self) ||
            session.hasItemsConforming(toTypeIdentifiers: Self.supportedTypeIdentifiers)
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession) {
        NativeInboundFileBridge.shared.dispatchNativeDrag(active: true)
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) {
        NativeInboundFileBridge.shared.dispatchNativeDrag(active: false)
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) {
        NativeInboundFileBridge.shared.dispatchNativeDrag(active: false)
    }

    func dropInteraction(
        _ interaction: UIDropInteraction,
        sessionDidUpdate session: UIDropSession
    ) -> UIDropProposal {
        UIDropProposal(operation: .copy)
    }

    func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
        NativeInboundFileBridge.shared.dispatchNativeDrag(active: false)
        guard let provider = session.items.first?.itemProvider else { return }

        // 1. Preserve exact raw bytes for PNG (keeps embedded stroke data), SVG, ZIP, GZIP, JSON, JPEG, WebP
        for entry in Self.rawPreservedTypes {
            if provider.hasItemConformingToTypeIdentifier(entry.type.identifier) {
                let suggested = Self.buildFilename(provider.suggestedName, fallbackExt: entry.ext)
                provider.loadDataRepresentation(forTypeIdentifier: entry.type.identifier) { [weak self] data, _ in
                    if let data, !data.isEmpty {
                        NativeInboundFileBridge.shared.enqueueOrDispatch(
                            data: data,
                            filename: suggested,
                            mimeType: entry.mime
                        )
                    } else if provider.canLoadObject(ofClass: UIImage.self) {
                        self?.loadDroppedUIImage(provider)
                    }
                }
                return
            }
        }

        // 2. Photos / HEIC / Safari UIImage drops -> clean lossless PNG bytes
        if provider.canLoadObject(ofClass: UIImage.self) {
            loadDroppedUIImage(provider)
            return
        }

        // 3. Fallback for generic file URLs (.pb / .bin backups from Files app)
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            provider.loadFileRepresentation(forTypeIdentifier: UTType.fileURL.identifier) { url, _ in
                guard let url, let data = try? Data(contentsOf: url), !data.isEmpty else { return }
                let filename = url.lastPathComponent.isEmpty ? "dropped-file.bin" : url.lastPathComponent
                let mime = NativeInboundFileBridge.inferMime(for: filename)
                NativeInboundFileBridge.shared.enqueueOrDispatch(
                    data: data,
                    filename: filename,
                    mimeType: mime
                )
            }
        }
    }

    private func loadDroppedUIImage(_ provider: NSItemProvider) {
        let suggested = Self.buildFilename(provider.suggestedName, fallbackExt: "png", forceExt: true)
        provider.loadObject(ofClass: UIImage.self) { object, _ in
            guard let image = object as? UIImage, let data = image.pngData(), !data.isEmpty else { return }
            NativeInboundFileBridge.shared.enqueueOrDispatch(
                data: data,
                filename: suggested,
                mimeType: "image/png"
            )
        }
    }

    private static func buildFilename(
        _ suggestedName: String?,
        fallbackExt: String,
        forceExt: Bool = false
    ) -> String {
        let trimmed = (suggestedName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "dropped-image.\(fallbackExt)" }
        let base = (trimmed as NSString).lastPathComponent
        let ext = (base as NSString).pathExtension
        if forceExt {
            let stem = (base as NSString).deletingPathExtension
            let cleanStem = stem.isEmpty ? "dropped-image" : stem
            return "\(cleanStem).\(fallbackExt)"
        }
        return ext.isEmpty ? "\(base).\(fallbackExt)" : base
    }
}

private extension Notification.Name {
    static let colorMeWebReady = Notification.Name("ColorMeSomethingWebReady")
}

private final class NativePencilInteractionDelegate: NSObject, UIPencilInteractionDelegate {
    private weak var webView: WKWebView?
    private let haptic = UIImpactFeedbackGenerator(style: .light)

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(syncSystemPreferences),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(syncSystemPreferences),
            name: .colorMeWebReady,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc func syncSystemPreferences() {
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.webView else { return }
            let prefers = UIPencilInteraction.prefersPencilOnlyDrawing ? "true" : "false"
            let js = "window.__colorMeSystemPrefersPencilOnly=\(prefers);window.dispatchEvent(new CustomEvent('colormesomething:pencilprefs',{detail:{prefersPencilOnly:\(prefers)}}));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func actionName(for preferred: UIPencilPreferredAction, fallback: String) -> String? {
        if #available(iOS 17.5, *) {
            if preferred == .showContextualPalette {
                return "showContextualPalette"
            }
            if preferred == .runSystemShortcut {
                return nil
            }
        }
        switch preferred {
        case .ignore:
            return nil
        case .switchEraser:
            return "switchEraser"
        case .switchPrevious:
            return "switchPrevious"
        case .showColorPalette:
            return "showColorPalette"
        case .showInkAttributes:
            return "showInkAttributes"
        default:
            return fallback
        }
    }

    private func dispatchAction(gesture: String, action: String, location: CGPoint? = nil) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let webView = self.webView else { return }
            self.haptic.impactOccurred()
            var coordsJs = ""
            if let loc = location, loc.x.isFinite, loc.y.isFinite {
                coordsJs = String(format: ",x:%.1f,y:%.1f", loc.x, loc.y)
            }
            let js = "window.dispatchEvent(new CustomEvent('colormesomething:pencilaction',{detail:{gesture:'\(gesture)',action:'\(action)'\(coordsJs)}}));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        guard let action = actionName(for: UIPencilInteraction.preferredTapAction, fallback: "switchEraser") else {
            return
        }
        dispatchAction(gesture: "tap", action: action)
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        guard let action = actionName(for: UIPencilInteraction.preferredTapAction, fallback: "switchEraser") else {
            return
        }
        dispatchAction(gesture: "tap", action: action, location: tap.hoverPose?.location)
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        guard squeeze.phase == .ended else { return }
        guard let action = actionName(
            for: UIPencilInteraction.preferredSqueezeAction,
            fallback: "showContextualPalette"
        ) else {
            return
        }
        dispatchAction(gesture: "squeeze", action: action, location: squeeze.hoverPose?.location)
    }
}

private final class NativeScribbleDisableDelegate: NSObject, UIScribbleInteractionDelegate {
    func scribbleInteraction(_ interaction: UIScribbleInteraction, shouldBeginAt location: CGPoint) -> Bool {
        false
    }
}

final class ColorMeSomethingBridgeViewController: CAPBridgeViewController {
    private static let nativeBridgeName = "colorMeNative"
    private static let storageBridgeName = "colorMeStorage"
    private var nativeHandler: NativeActionsMessageHandler?
    private var storageHandler: NativeStorageMessageHandler?
    private var dropDelegate: NativeDropInteractionDelegate?
    private var pencilDelegate: NativePencilInteractionDelegate?
    private var scribbleDelegate: NativeScribbleDisableDelegate?

    private func disableScribble(in view: UIView, delegate: NativeScribbleDisableDelegate) {
        let alreadyAttached = view.interactions.contains { interaction in
            guard let scribble = interaction as? UIScribbleInteraction else { return false }
            return scribble.delegate === delegate
        }
        if !alreadyAttached {
            view.addInteraction(UIScribbleInteraction(delegate: delegate))
        }
        for subview in view.subviews {
            disableScribble(in: subview, delegate: delegate)
        }
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = self.webView else { return }
        NativeInboundFileBridge.shared.attach(webView: webView)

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

        let drop = NativeDropInteractionDelegate()
        dropDelegate = drop
        webView.addInteraction(UIDropInteraction(delegate: drop))

        let pencil = NativePencilInteractionDelegate(webView: webView)
        pencilDelegate = pencil
        let pencilInteraction = UIPencilInteraction()
        pencilInteraction.delegate = pencil
        webView.addInteraction(pencilInteraction)
        pencil.syncSystemPreferences()

        let scribble = NativeScribbleDisableDelegate()
        scribbleDelegate = scribble
        disableScribble(in: webView, delegate: scribble)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let webView = self.webView, let scribble = self.scribbleDelegate {
            disableScribble(in: webView, delegate: scribble)
        }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ColorMeSomethingBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
