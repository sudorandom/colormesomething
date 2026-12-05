import AppKit
import SwiftUI
import WebKit

@MainActor
final class WebViewController: ObservableObject {
    weak var webView: WKWebView?

    func navigate(to routePath: String) {
        let normalized = routePath.hasPrefix("/") ? routePath : "/\(routePath)"
        guard let url = URL(string: "\(AppSchemeHandler.scheme)://\(AppSchemeHandler.host)\(normalized)") else {
            return
        }
        webView?.load(URLRequest(url: url))
    }

    func reload() {
        webView?.reload()
    }

    func printPage() {
        guard let webView, let window = webView.window else { return }
        let printInfo = NSPrintInfo.shared.copy() as! NSPrintInfo
        printInfo.horizontalPagination = .fit
        printInfo.verticalPagination = .fit
        let op = webView.printOperation(with: printInfo)
        op.showsPrintPanel = true
        op.showsProgressPanel = true
        op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
    }
}

struct WebView: NSViewRepresentable {
    let controller: WebViewController

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.setURLSchemeHandler(AppSchemeHandler(), forURLScheme: AppSchemeHandler.scheme)
        config.userContentController.add(context.coordinator, name: "colorMeNative")
        config.userContentController.addScriptMessageHandler(
            context.coordinator,
            contentWorld: .page,
            name: "colorMeStorage"
        )

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.underPageBackgroundColor = NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return isDark
                ? NSColor(red: 0.086, green: 0.086, blue: 0.094, alpha: 1.0)
                : NSColor(red: 0.957, green: 0.953, blue: 0.937, alpha: 1.0)
        }
        webView.allowsBackForwardNavigationGestures = false

        controller.webView = webView

        if let initialURL = URL(string: "\(AppSchemeHandler.scheme)://\(AppSchemeHandler.host)/") {
            webView.load(URLRequest(url: initialURL))
        }
        return webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {
        controller.webView = nsView
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
        private var activeDownloads: Set<WKDownload> = []
        private let ioQueue = DispatchQueue(label: "com.colormesomething.macos.storage", qos: .userInitiated)

        private static let embeddedKeyword = "squirrel-coloring-v1"
        private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        private static let crcTable: [UInt32] = (0..<256).map { n -> UInt32 in
            var c = UInt32(n)
            for _ in 0..<8 {
                c = (c & 1) != 0 ? (0xEDB88320 ^ (c >> 1)) : (c >> 1)
            }
            return c
        }

        private static func documentsDirectory() throws -> URL {
            try FileManager.default.url(
                for: .documentDirectory,
                in: .userDomainMask,
                appropriateFor: nil,
                create: true
            )
        }

        private static func sanitizePngFilename(_ raw: String) -> String? {
            let base = (raw as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !base.isEmpty, !base.hasPrefix("."), base.lowercased().hasSuffix(".png") else {
                return nil
            }
            return base
        }

        private static func sanitizeExportFilename(_ raw: String, fallback: String) -> String {
            let base = (raw as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
            return base.isEmpty || base.hasPrefix(".") ? fallback : base
        }

        private static func artworkPreviewUrl(filename: String, modifiedAtMs: Int64) -> String {
            let encoded = filename.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? filename
            return "\(AppSchemeHandler.scheme)://\(AppSchemeHandler.host)/__artworks/\(encoded)?v=\(modifiedAtMs)"
        }

        private static func extractEmbeddedText(at url: URL) -> String? {
            guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
            defer { try? handle.close() }

            guard let sigData = try? handle.read(upToCount: 8),
                  sigData.count == 8,
                  Array(sigData) == pngSignature else {
                return nil
            }

            var offset: UInt64 = 8
            while true {
                guard let header = try? handle.read(upToCount: 8), header.count == 8 else { break }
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
                            return String(data: payload[textStart..<payload.endIndex], encoding: .isoLatin1)
                        }
                    }
                    offset += UInt64(12) + UInt64(length)
                    do { try handle.seek(toOffset: offset) } catch { break }
                    continue
                }

                if chunkType == "IEND" { break }
                offset += UInt64(12) + UInt64(length)
                do { try handle.seek(toOffset: offset) } catch { break }
            }
            return nil
        }

        private static func crc32(_ data: Data) -> UInt32 {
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
            return (UInt16((hour << 11) | (minute << 5) | second), UInt16(((year - 1980) << 9) | (month << 5) | day))
        }

        private static func appendLE16(_ data: inout Data, _ value: UInt16) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
        }

        private static func appendLE32(_ data: inout Data, _ value: UInt32) {
            var v = value.littleEndian
            withUnsafeBytes(of: &v) { data.append(contentsOf: $0) }
        }

        private static func writeStoreZip(entries: [(sourceURL: URL, archiveName: String)], to destURL: URL) throws -> Int {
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
                guard let fileData = try? Data(contentsOf: entry.sourceURL), !fileData.isEmpty else { continue }
                guard fileData.count <= Int(UInt32.max), offset <= UInt64(UInt32.max) else { continue }
                let attrs = try? FileManager.default.attributesOfItem(atPath: entry.sourceURL.path)
                let modDate = (attrs?[.modificationDate] as? Date) ?? Date()
                let (dosTime, dosDate) = dosDateTime(from: modDate)
                let nameData = Data(entry.archiveName.utf8)
                let checksum = crc32(fileData)
                let size = UInt32(fileData.count)
                let localOffset = UInt32(offset)

                var localHeader = Data(capacity: 30 + nameData.count)
                appendLE32(&localHeader, 0x04034B50)
                appendLE16(&localHeader, 20)
                appendLE16(&localHeader, 0x0800)
                appendLE16(&localHeader, 0)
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
                appendLE16(&centralData, 20)
                appendLE16(&centralData, 20)
                appendLE16(&centralData, 0x0800)
                appendLE16(&centralData, 0)
                appendLE16(&centralData, rec.dosTime)
                appendLE16(&centralData, rec.dosDate)
                appendLE32(&centralData, rec.crc)
                appendLE32(&centralData, rec.size)
                appendLE32(&centralData, rec.size)
                appendLE16(&centralData, UInt16(rec.nameData.count))
                appendLE16(&centralData, 0)
                appendLE16(&centralData, 0)
                appendLE16(&centralData, 0)
                appendLE16(&centralData, 0)
                appendLE32(&centralData, 0)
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

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage,
            replyHandler: @escaping (Any?, String?) -> Void
        ) {
            guard message.name == "colorMeStorage",
                  let body = message.body as? [String: Any],
                  let action = body["action"] as? String else {
                replyHandler(nil, "Invalid storage message")
                return
            }

            switch action {
            case "listPngs":
                ioQueue.async {
                    do {
                        let dir = try Self.documentsDirectory()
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
                            guard let embeddedText = Self.extractEmbeddedText(at: url) else { continue }
                            let byteSize = values?.fileSize ?? 0
                            let modifiedAtMs = Int64(((values?.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000.0).rounded())
                            entries.append([
                                "filename": url.lastPathComponent,
                                "byteSize": byteSize,
                                "modifiedAtMs": modifiedAtMs,
                                "embeddedText": embeddedText,
                                "previewUrl": Self.artworkPreviewUrl(filename: url.lastPathComponent, modifiedAtMs: modifiedAtMs),
                            ])
                        }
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
                      let filename = Self.sanitizePngFilename(rawFilename),
                      let base64 = body["base64"] as? String else {
                    replyHandler(nil, "Invalid writePng arguments")
                    return
                }
                let replaceFilename = (body["replaceFilename"] as? String).flatMap { Self.sanitizePngFilename($0) }
                ioQueue.async {
                    do {
                        guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else {
                            throw NSError(domain: "ColorMeStorage", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid base64 PNG data"])
                        }
                        let dir = try Self.documentsDirectory()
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
                                "previewUrl": Self.artworkPreviewUrl(filename: filename, modifiedAtMs: modifiedAtMs),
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
                      let filename = Self.sanitizePngFilename(rawFilename) else {
                    replyHandler(nil, "Invalid readPng filename")
                    return
                }
                ioQueue.async {
                    do {
                        let dir = try Self.documentsDirectory()
                        let data = try Data(contentsOf: dir.appendingPathComponent(filename))
                        DispatchQueue.main.async {
                            replyHandler([
                                "filename": filename,
                                "byteSize": data.count,
                                "base64": data.base64EncodedString(),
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
                      let filename = Self.sanitizePngFilename(rawFilename) else {
                    replyHandler(nil, "Invalid deletePng filename")
                    return
                }
                ioQueue.async {
                    do {
                        let dir = try Self.documentsDirectory()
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
                      let filename = Self.sanitizePngFilename(rawFilename) else {
                    replyHandler(nil, "Invalid shareStoredPng filename")
                    return
                }
                let exportName = Self.sanitizeExportFilename((body["exportName"] as? String) ?? filename, fallback: filename)
                Task { @MainActor in
                    do {
                        let dir = try Self.documentsDirectory()
                        let srcURL = dir.appendingPathComponent(filename)
                        let panel = NSSavePanel()
                        panel.canCreateDirectories = true
                        panel.nameFieldStringValue = exportName
                        if panel.runModal() == .OK, let dest = panel.url {
                            let data = try Data(contentsOf: srcURL)
                            try data.write(to: dest, options: .atomic)
                            replyHandler(["status": "shared"], nil)
                        } else {
                            replyHandler(["status": "cancelled"], nil)
                        }
                    } catch {
                        replyHandler(nil, error.localizedDescription)
                    }
                }

            case "exportZip":
                let zipFilename = Self.sanitizeExportFilename(
                    (body["zipFilename"] as? String) ?? "coloring-book.zip",
                    fallback: "coloring-book.zip"
                )
                let rawEntries = (body["entries"] as? [[String: Any]]) ?? []
                Task { @MainActor in
                    do {
                        let dir = try Self.documentsDirectory()
                        var pairs: [(sourceURL: URL, archiveName: String)] = []
                        for item in rawEntries {
                            guard let rawName = item["filename"] as? String,
                                  let safeName = Self.sanitizePngFilename(rawName) else {
                                continue
                            }
                            let archiveName = Self.sanitizeExportFilename(
                                (item["archiveName"] as? String) ?? safeName,
                                fallback: safeName
                            )
                            let srcURL = dir.appendingPathComponent(safeName)
                            if FileManager.default.fileExists(atPath: srcURL.path) {
                                pairs.append((srcURL, archiveName))
                            }
                        }
                        guard !pairs.isEmpty else {
                            replyHandler(nil, "No PNG files found to archive")
                            return
                        }
                        let panel = NSSavePanel()
                        panel.canCreateDirectories = true
                        panel.nameFieldStringValue = zipFilename
                        guard panel.runModal() == .OK, let dest = panel.url else {
                            replyHandler(["status": "cancelled", "count": 0], nil)
                            return
                        }
                        self.ioQueue.async {
                            do {
                                let count = try Self.writeStoreZip(entries: pairs, to: dest)
                                DispatchQueue.main.async {
                                    replyHandler(["status": "shared", "count": count], nil)
                                }
                            } catch {
                                DispatchQueue.main.async {
                                    replyHandler(nil, error.localizedDescription)
                                }
                            }
                        }
                    } catch {
                        replyHandler(nil, error.localizedDescription)
                    }
                }

            default:
                replyHandler(nil, "Unknown storage action: \(action)")
            }
        }

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            guard message.name == "colorMeNative",
                  let body = message.body as? [String: Any],
                  let action = body["action"] as? String else {
                return
            }

            if action == "printImage" {
                let dataUrl = body["dataUrl"] as? String ?? ""
                let title = body["title"] as? String ?? "Color Me Something"
                let webView = message.webView
                Task { @MainActor in
                    guard let window = webView?.window else { return }
                    let printInfo = NSPrintInfo.shared.copy() as! NSPrintInfo
                    printInfo.horizontalPagination = .fit
                    printInfo.verticalPagination = .fit
                    printInfo.isHorizontallyCentered = true
                    printInfo.isVerticallyCentered = true

                    if let data = Self.decodeDataUrl(dataUrl), let image = NSImage(data: data) {
                        let paperBounds = printInfo.imageablePageBounds
                        let targetRect = NSRect(
                            x: 0,
                            y: 0,
                            width: max(200, paperBounds.width),
                            height: max(200, paperBounds.height)
                        )
                        let imageView = NSImageView(frame: targetRect)
                        imageView.image = image
                        imageView.imageScaling = .scaleProportionallyUpOrDown
                        let op = NSPrintOperation(view: imageView, printInfo: printInfo)
                        op.jobTitle = title
                        op.showsPrintPanel = true
                        op.showsProgressPanel = true
                        op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
                    } else if let webView {
                        let op = webView.printOperation(with: printInfo)
                        op.jobTitle = title
                        op.showsPrintPanel = true
                        op.showsProgressPanel = true
                        op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
                    }
                }
            } else if action == "shareFile" || action == "shareImage" {
                let dataUrl = body["dataUrl"] as? String ?? ""
                let filename = body["filename"] as? String ?? "color-me-something.png"
                Task { @MainActor in
                    guard let data = Self.decodeDataUrl(dataUrl) else { return }
                    let panel = NSSavePanel()
                    panel.canCreateDirectories = true
                    panel.nameFieldStringValue = filename.isEmpty ? "color-me-something.png" : filename
                    if panel.runModal() == .OK, let dest = panel.url {
                        try? data.write(to: dest, options: .atomic)
                    }
                }
            }
        }

        private static func decodeDataUrl(_ dataUrl: String) -> Data? {
            guard let commaIndex = dataUrl.firstIndex(of: ",") else { return nil }
            let base64Part = String(dataUrl[dataUrl.index(after: commaIndex)...])
            return Data(base64Encoded: base64Part, options: .ignoreUnknownCharacters)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if navigationAction.shouldPerformDownload {
                decisionHandler(.download)
                return
            }

            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }

            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == AppSchemeHandler.scheme || scheme == "blob" || scheme == "data" || scheme == "about" {
                decisionHandler(.allow)
                return
            }

            if scheme == "https" || scheme == "http" || scheme == "mailto" {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse,
            decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
        ) {
            if navigationResponse.canShowMIMEType {
                decisionHandler(.allow)
            } else {
                decisionHandler(.download)
            }
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
            activeDownloads.insert(download)
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
            activeDownloads.insert(download)
        }

        func download(
            _ download: WKDownload,
            decideDestinationUsing response: URLResponse,
            suggestedFilename: String,
            completionHandler: @escaping (URL?) -> Void
        ) {
            Task { @MainActor in
                let panel = NSSavePanel()
                panel.canCreateDirectories = true
                panel.nameFieldStringValue = suggestedFilename.isEmpty ? "color-me-something.png" : suggestedFilename
                let result = panel.runModal()
                completionHandler(result == .OK ? panel.url : nil)
            }
        }

        func downloadDidFinish(_ download: WKDownload) {
            activeDownloads.remove(download)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            activeDownloads.remove(download)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url {
                let scheme = url.scheme?.lowercased() ?? ""
                if scheme == "https" || scheme == "http" || scheme == "mailto" {
                    NSWorkspace.shared.open(url)
                }
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            runOpenPanelWith parameters: WKOpenPanelParameters,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping ([URL]?) -> Void
        ) {
            Task { @MainActor in
                let panel = NSOpenPanel()
                panel.canChooseFiles = true
                panel.canChooseDirectories = parameters.allowsDirectories
                panel.allowsMultipleSelection = parameters.allowsMultipleSelection
                let result = panel.runModal()
                completionHandler(result == .OK ? panel.urls : nil)
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            Task { @MainActor in
                let alert = NSAlert()
                alert.messageText = "Color Me Something"
                alert.informativeText = message
                alert.addButton(withTitle: "OK")
                alert.runModal()
                completionHandler()
            }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            Task { @MainActor in
                let alert = NSAlert()
                alert.messageText = "Color Me Something"
                alert.informativeText = message
                alert.addButton(withTitle: "OK")
                alert.addButton(withTitle: "Cancel")
                let response = alert.runModal()
                completionHandler(response == .alertFirstButtonReturn)
            }
        }
    }
}
