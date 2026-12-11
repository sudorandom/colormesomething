import ImageIO
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass
import UniformTypeIdentifiers
import WebKit
import Capacitor

private struct NativeStorageLocationInfo {
    let isCustom: Bool
    let label: String
    let available: Bool

    func toDictionary(pendingDownloads: Int = 0) -> [String: Any] {
        var dict: [String: Any] = [
            "isCustom": isCustom,
            "label": label,
            "available": available,
        ]
        if pendingDownloads > 0 {
            dict["pendingDownloads"] = pendingDownloads
        }
        return dict
    }
}

private struct MigrationSourceFolder {
    let isCustom: Bool
    let label: String
    let bookmarkData: Data?
}

private enum NativePngStorage {
    static let embeddedKeyword = "squirrel-coloring-v1"
    private static let folderBookmarkDefaultsKey = "colorMeStorage.folderBookmark"
    private static let folderLabelDefaultsKey = "colorMeStorage.folderLabel"
    private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    private static let crcTable: [UInt32] = (0..<256).map { n -> UInt32 in
        var c = UInt32(n)
        for _ in 0..<8 {
            c = (c & 1) != 0 ? (0xEDB88320 ^ (c >> 1)) : (c >> 1)
        }
        return c
    }

    static var cachedDefaultStorageLabel: String = "On This Device"

    static func defaultStorageLabel() -> String {
        cachedDefaultStorageLabel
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

    static func previewCacheDirectory() throws -> URL {
        let caches = try FileManager.default.url(
            for: .cachesDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let dir = caches.appendingPathComponent("ColorMeSomethingPreviews", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        return dir
    }

    static func savedBookmarkData() -> Data? {
        UserDefaults.standard.data(forKey: folderBookmarkDefaultsKey)
    }

    static func savedFolderLabel() -> String? {
        UserDefaults.standard.string(forKey: folderLabelDefaultsKey)
    }

    static func saveCustomFolderBookmark(_ data: Data, label: String) {
        UserDefaults.standard.set(data, forKey: folderBookmarkDefaultsKey)
        UserDefaults.standard.set(label, forKey: folderLabelDefaultsKey)
    }

    static func clearCustomFolderBookmark() {
        UserDefaults.standard.removeObject(forKey: folderBookmarkDefaultsKey)
        UserDefaults.standard.removeObject(forKey: folderLabelDefaultsKey)
    }

    static func currentMigrationSource() -> MigrationSourceFolder {
        if let bookmark = savedBookmarkData() {
            return MigrationSourceFolder(
                isCustom: true,
                label: savedFolderLabel() ?? "Selected Folder",
                bookmarkData: bookmark
            )
        }
        return MigrationSourceFolder(
            isCustom: false,
            label: defaultStorageLabel(),
            bookmarkData: nil
        )
    }

    static func folderDisplayLabel(for url: URL) -> String {
        let name = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.isEmpty && name != "/" {
            return name
        }
        return "Selected Folder"
    }

    static func withFolderURL<T>(
        bookmarkData: Data?,
        isCustom: Bool,
        persistRefreshedBookmark: Bool = true,
        _ body: (URL, Bool) throws -> T
    ) throws -> T {
        guard isCustom, let data = bookmarkData else {
            let dir = try documentsDirectory()
            return try body(dir, false)
        }

        var isStale = false
        let url = try URL(
            resolvingBookmarkData: data,
            options: [],
            relativeTo: nil,
            bookmarkDataIsStale: &isStale
        )
        let accessed = url.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                url.stopAccessingSecurityScopedResource()
            }
        }
        guard accessed else {
            throw NSError(
                domain: "ColorMeStorage",
                code: 10,
                userInfo: [NSLocalizedDescriptionKey: "Storage folder permission expired. Please reconnect the folder."]
            )
        }

        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue else {
            throw NSError(
                domain: "ColorMeStorage",
                code: 11,
                userInfo: [NSLocalizedDescriptionKey: "Selected storage folder could not be found."]
            )
        }

        if isStale && persistRefreshedBookmark {
            if let refreshed = try? url.bookmarkData() {
                saveCustomFolderBookmark(refreshed, label: folderDisplayLabel(for: url))
            }
        }

        return try body(url, true)
    }

    static func withActiveDirectory<T>(_ body: (URL, Bool) throws -> T) throws -> T {
        let bookmark = savedBookmarkData()
        return try withFolderURL(bookmarkData: bookmark, isCustom: bookmark != nil, body)
    }

    static func getStorageLocation() -> NativeStorageLocationInfo {
        guard let bookmark = savedBookmarkData() else {
            return NativeStorageLocationInfo(
                isCustom: false,
                label: defaultStorageLabel(),
                available: true
            )
        }
        let fallbackLabel = savedFolderLabel() ?? "Selected Folder"
        do {
            let resolvedLabel = try withFolderURL(bookmarkData: bookmark, isCustom: true) { url, _ in
                folderDisplayLabel(for: url)
            }
            return NativeStorageLocationInfo(
                isCustom: true,
                label: resolvedLabel,
                available: true
            )
        } catch {
            return NativeStorageLocationInfo(
                isCustom: true,
                label: fallbackLabel,
                available: false
            )
        }
    }

    static func coordinatedRead<T>(at url: URL, isCustom: Bool, _ block: (URL) throws -> T) throws -> T {
        guard isCustom else {
            return try block(url)
        }
        var coordinatorError: NSError?
        var blockResult: Result<T, Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: url, options: [], error: &coordinatorError) { coordinatedURL in
            blockResult = Result { try block(coordinatedURL) }
        }
        if let err = coordinatorError {
            throw err
        }
        guard let result = blockResult else {
            throw NSError(domain: "ColorMeStorage", code: 12, userInfo: [NSLocalizedDescriptionKey: "Coordinated read failed"])
        }
        return try result.get()
    }

    static func coordinatedWrite<T>(at url: URL, isCustom: Bool, _ block: (URL) throws -> T) throws -> T {
        guard isCustom else {
            return try block(url)
        }
        var coordinatorError: NSError?
        var blockResult: Result<T, Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(writingItemAt: url, options: [.forReplacing], error: &coordinatorError) { coordinatedURL in
            blockResult = Result { try block(coordinatedURL) }
        }
        if let err = coordinatorError {
            throw err
        }
        guard let result = blockResult else {
            throw NSError(domain: "ColorMeStorage", code: 13, userInfo: [NSLocalizedDescriptionKey: "Coordinated write failed"])
        }
        return try result.get()
    }

    /// Generates (or reuses) a compact sandbox-cached JPEG thumbnail for custom folders
    /// so WKWebView can always render previews via `Capacitor.convertFileSrc` without
    /// needing an active security-scoped bookmark during HTTP image loads.
    static func cachedPreviewPath(for sourceURL: URL, filename: String, modifiedAtMs: Int64) -> String? {
        guard let cacheDir = try? previewCacheDirectory() else { return nil }
        let hash = String(format: "%08x", crc32(Data(filename.utf8)))
        let cacheFilename = "\(hash)-\(modifiedAtMs)-v2.jpg"
        let cacheURL = cacheDir.appendingPathComponent(cacheFilename)
        if FileManager.default.fileExists(atPath: cacheURL.path) {
            return cacheURL.path
        }

        let imgSource: CGImageSource?
        if let direct = CGImageSourceCreateWithURL(sourceURL as CFURL, nil) {
            imgSource = direct
        } else if let data = try? Data(contentsOf: sourceURL) {
            imgSource = CGImageSourceCreateWithData(data as CFData, nil)
        } else {
            imgSource = nil
        }
        guard let imgSource else {
            return nil
        }
        return writePreviewThumbnail(from: imgSource, to: cacheURL)
    }

    static func cachedPreviewPath(forData data: Data, filename: String, modifiedAtMs: Int64) -> String? {
        guard let cacheDir = try? previewCacheDirectory() else { return nil }
        let hash = String(format: "%08x", crc32(Data(filename.utf8)))
        let cacheFilename = "\(hash)-\(modifiedAtMs)-v2.jpg"
        let cacheURL = cacheDir.appendingPathComponent(cacheFilename)
        if FileManager.default.fileExists(atPath: cacheURL.path) {
            return cacheURL.path
        }
        guard let imgSource = CGImageSourceCreateWithData(data as CFData, nil) else {
            return nil
        }
        return writePreviewThumbnail(from: imgSource, to: cacheURL)
    }

    private static func writePreviewThumbnail(from imgSource: CGImageSource, to cacheURL: URL) -> String? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: 720,
            kCGImageSourceCreateThumbnailWithTransform: true,
        ]
        guard let cgThumb = CGImageSourceCreateThumbnailAtIndex(imgSource, 0, options as CFDictionary) else {
            return nil
        }
        let uiImg = UIImage(cgImage: cgThumb)
        guard let jpegData = uiImg.jpegData(compressionQuality: 0.90) else {
            return nil
        }
        do {
            try jpegData.write(to: cacheURL, options: .atomic)
            return cacheURL.path
        } catch {
            return nil
        }
    }

    static func prunePreviewCache(keepingFilenames: Set<String>) {
        guard let cacheDir = try? previewCacheDirectory(),
              let files = try? FileManager.default.contentsOfDirectory(at: cacheDir, includingPropertiesForKeys: nil) else {
            return
        }
        for file in files where !keepingFilenames.contains(file.lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    /// Resolves any iCloud Drive file conflict versions by preserving divergent Color Me Something
    /// artworks as sibling copies so offline edits on two devices are never silently overwritten.
    private static func preserveUnresolvedConflicts(at url: URL, in dir: URL) {
        guard let conflicts = NSFileVersion.unresolvedConflictVersionsOfItem(at: url), !conflicts.isEmpty else {
            return
        }
        let stem = url.deletingPathExtension().lastPathComponent
        for (idx, version) in conflicts.enumerated() {
            let conflictURL = version.url
            if extractEmbeddedText(at: conflictURL) != nil {
                let suffix = String(format: "%04x", crc32(Data("\(stem)-\(idx)-\(version.modificationDate?.timeIntervalSince1970 ?? 0)".utf8)) & 0xFFFF)
                let copyURL = dir.appendingPathComponent("\(stem)-copy-\(suffix).png")
                if !FileManager.default.fileExists(atPath: copyURL.path) {
                    try? coordinatedWrite(at: copyURL, isCustom: true) { coordCopy in
                        try FileManager.default.copyItem(at: conflictURL, to: coordCopy)
                    }
                }
            }
            version.isResolved = true
        }
    }

    static func countArtworks(in source: MigrationSourceFolder) -> Int {
        (try? withFolderURL(bookmarkData: source.bookmarkData, isCustom: source.isCustom, persistRefreshedBookmark: false) { dir, isCustom in
            let urls = try coordinatedRead(at: dir, isCustom: isCustom) { coordDir in
                try FileManager.default.contentsOfDirectory(
                    at: coordDir,
                    includingPropertiesForKeys: [.isRegularFileKey],
                    options: [.skipsHiddenFiles]
                )
            }
            var count = 0
            for url in urls where url.pathExtension.lowercased() == "png" {
                if extractEmbeddedText(at: url) != nil {
                    count += 1
                }
            }
            return count
        }) ?? 0
    }

    static func copyArtworks(from source: MigrationSourceFolder) throws -> Int {
        try withFolderURL(bookmarkData: source.bookmarkData, isCustom: source.isCustom, persistRefreshedBookmark: false) { srcDir, srcCustom in
            try withActiveDirectory { dstDir, dstCustom in
                if srcDir.standardizedFileURL == dstDir.standardizedFileURL {
                    return 0
                }
                let urls = try coordinatedRead(at: srcDir, isCustom: srcCustom) { coordDir in
                    try FileManager.default.contentsOfDirectory(
                        at: coordDir,
                        includingPropertiesForKeys: [.isRegularFileKey],
                        options: [.skipsHiddenFiles]
                    )
                }
                var copied = 0
                for srcURL in urls {
                    guard srcURL.pathExtension.lowercased() == "png" else { continue }
                    let values = try? srcURL.resourceValues(forKeys: [.isRegularFileKey])
                    guard values?.isRegularFile != false else { continue }
                    guard extractEmbeddedText(at: srcURL) != nil else { continue }
                    let dstURL = dstDir.appendingPathComponent(srcURL.lastPathComponent)
                    if FileManager.default.fileExists(atPath: dstURL.path) {
                        continue
                    }
                    let data = try coordinatedRead(at: srcURL, isCustom: srcCustom) { try Data(contentsOf: $0) }
                    try coordinatedWrite(at: dstURL, isCustom: dstCustom) { coordDst in
                        try data.write(to: coordDst, options: .atomic)
                    }
                    copied += 1
                }
                return copied
            }
        }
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

    static func listPngs() throws -> (entries: [[String: Any]], pendingDownloads: Int) {
        try withActiveDirectory { dir, isCustom in
            let keys: Set<URLResourceKey> = [
                .fileSizeKey,
                .contentModificationDateKey,
                .isRegularFileKey,
                .ubiquitousItemDownloadingStatusKey,
            ]
            let urls = try coordinatedRead(at: dir, isCustom: isCustom) { coordDir in
                try FileManager.default.contentsOfDirectory(
                    at: coordDir,
                    includingPropertiesForKeys: Array(keys),
                    options: isCustom ? [] : [.skipsHiddenFiles]
                )
            }

            var entries: [[String: Any]] = []
            var pendingDownloads = 0
            var activePreviewFilenames = Set<String>()

            for url in urls {
                let name = url.lastPathComponent
                // Detect evicted iCloud Drive stubs (.<filename>.png.icloud) and trigger automatic download
                if isCustom && name.hasPrefix(".") && name.lowercased().hasSuffix(".png.icloud") {
                    try? FileManager.default.startDownloadingUbiquitousItem(at: url)
                    pendingDownloads += 1
                    continue
                }
                guard !name.hasPrefix("."), url.pathExtension.lowercased() == "png" else { continue }

                let values = try? url.resourceValues(forKeys: keys)
                if isCustom, values?.ubiquitousItemDownloadingStatus == .notDownloaded {
                    try? FileManager.default.startDownloadingUbiquitousItem(at: url)
                    pendingDownloads += 1
                    continue
                }
                guard values?.isRegularFile != false else { continue }

                if isCustom {
                    preserveUnresolvedConflicts(at: url, in: dir)
                }

                let embeddedText: String? = try? coordinatedRead(at: url, isCustom: isCustom) { coordURL in
                    extractEmbeddedText(at: coordURL)
                }
                guard let validEmbedded = embeddedText else { continue }

                let byteSize = values?.fileSize ?? 0
                let modifiedAtMs = Int64(((values?.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000.0).rounded())

                var previewPath: String? = isCustom ? nil : url.path
                if isCustom {
                    let cached: String? = try? coordinatedRead(at: url, isCustom: true) { coordURL in
                        cachedPreviewPath(for: coordURL, filename: name, modifiedAtMs: modifiedAtMs)
                    }
                    if let cached {
                        previewPath = cached
                        activePreviewFilenames.insert((cached as NSString).lastPathComponent)
                    }
                }

                var entry: [String: Any] = [
                    "filename": name,
                    "byteSize": byteSize,
                    "modifiedAtMs": modifiedAtMs,
                    "embeddedText": validEmbedded,
                ]
                if let previewPath {
                    entry["filePath"] = previewPath
                }
                entries.append(entry)
            }

            if isCustom {
                prunePreviewCache(keepingFilenames: activePreviewFilenames)
            }
            return (entries, pendingDownloads)
        }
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

    /// Streams stored PNG files from the active storage folder directly into a standard uncompressed (STORE)
    /// ZIP archive on disk so peak memory stays bounded to a single PNG file.
    static func writeStoreZip(
        entries: [(sourceURL: URL, archiveName: String)],
        isCustom: Bool = false,
        to destURL: URL
    ) throws -> Int {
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
            let readResult: (data: Data, modDate: Date)? = try? coordinatedRead(at: entry.sourceURL, isCustom: isCustom) { coordURL in
                let data = try Data(contentsOf: coordURL)
                let attrs = try? FileManager.default.attributesOfItem(atPath: coordURL.path)
                let modDate = (attrs?[.modificationDate] as? Date) ?? Date()
                return (data, modDate)
            }
            guard let fileData = readResult?.data, !fileData.isEmpty else {
                continue
            }
            guard fileData.count <= Int(UInt32.max), offset <= UInt64(UInt32.max) else {
                continue
            }
            let modDate = readResult?.modDate ?? Date()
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

private final class FolderPickerDelegate: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    private let onComplete: (URL?) -> Void
    private var completed = false

    init(onComplete: @escaping (URL?) -> Void) {
        self.onComplete = onComplete
    }

    private func finish(_ url: URL?) {
        guard !completed else { return }
        completed = true
        onComplete(url)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(urls.first)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(nil)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finish(nil)
    }
}

private final class NativeStorageMessageHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var viewController: UIViewController?
    private let ioQueue = DispatchQueue(label: "com.colormesomething.storage", qos: .userInitiated)
    private var activeFolderPickerDelegate: FolderPickerDelegate?
    private var pendingMigrationSource: MigrationSourceFolder?

    init(viewController: UIViewController) {
        self.viewController = viewController
        if ProcessInfo.processInfo.isiOSAppOnMac {
            NativePngStorage.cachedDefaultStorageLabel = "On This Mac"
        } else {
            NativePngStorage.cachedDefaultStorageLabel =
                UIDevice.current.userInterfaceIdiom == .pad ? "On This iPad" : "On This iPhone"
        }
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
        case "getStorageLocation":
            ioQueue.async {
                let loc = NativePngStorage.getStorageLocation()
                DispatchQueue.main.async {
                    replyHandler(["location": loc.toDictionary()], nil)
                }
            }

        case "pickStorageFolder":
            DispatchQueue.main.async {
                guard let vc = self.viewController else {
                    replyHandler(nil, "View controller unavailable")
                    return
                }
                let presenter = NativeActionsMessageHandler.topPresenter(from: vc)
                let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
                picker.allowsMultipleSelection = false
                let delegate = FolderPickerDelegate { [weak self] pickedURL in
                    guard let self else {
                        replyHandler(["cancelled": true], nil)
                        return
                    }
                    self.activeFolderPickerDelegate = nil
                    guard let url = pickedURL else {
                        replyHandler(["cancelled": true], nil)
                        return
                    }
                    self.ioQueue.async {
                        let accessed = url.startAccessingSecurityScopedResource()
                        defer {
                            if accessed {
                                url.stopAccessingSecurityScopedResource()
                            }
                        }
                        guard accessed else {
                            DispatchQueue.main.async {
                                replyHandler(nil, "Could not access the selected folder")
                            }
                            return
                        }
                        do {
                            let prevSource = NativePngStorage.currentMigrationSource()
                            let prevURL: URL? = try? NativePngStorage.withFolderURL(
                                bookmarkData: prevSource.bookmarkData,
                                isCustom: prevSource.isCustom,
                                persistRefreshedBookmark: false
                            ) { dir, _ in dir.standardizedFileURL }
                            let isSameFolder = prevURL == url.standardizedFileURL
                            let prevCount = isSameFolder ? 0 : NativePngStorage.countArtworks(in: prevSource)

                            let bookmark = try url.bookmarkData()
                            let label = NativePngStorage.folderDisplayLabel(for: url)
                            NativePngStorage.saveCustomFolderBookmark(bookmark, label: label)
                            self.pendingMigrationSource = prevCount > 0 ? prevSource : nil

                            let loc = NativeStorageLocationInfo(isCustom: true, label: label, available: true)
                            var payload: [String: Any] = [
                                "cancelled": false,
                                "location": loc.toDictionary(),
                            ]
                            if prevCount > 0 {
                                payload["previousLabel"] = prevSource.label
                                payload["previousCount"] = prevCount
                            }
                            DispatchQueue.main.async {
                                replyHandler(payload, nil)
                            }
                        } catch {
                            DispatchQueue.main.async {
                                replyHandler(nil, error.localizedDescription)
                            }
                        }
                    }
                }
                self.activeFolderPickerDelegate = delegate
                picker.delegate = delegate
                picker.presentationController?.delegate = delegate
                presenter.present(picker, animated: true)
            }

        case "resetStorageFolder":
            ioQueue.async {
                let prevSource = NativePngStorage.currentMigrationSource()
                let prevCount = prevSource.isCustom ? NativePngStorage.countArtworks(in: prevSource) : 0
                NativePngStorage.clearCustomFolderBookmark()
                self.pendingMigrationSource = prevCount > 0 ? prevSource : nil
                let loc = NativePngStorage.getStorageLocation()
                var payload: [String: Any] = [
                    "location": loc.toDictionary(),
                ]
                if prevCount > 0 {
                    payload["previousLabel"] = prevSource.label
                    payload["previousCount"] = prevCount
                }
                DispatchQueue.main.async {
                    replyHandler(payload, nil)
                }
            }

        case "copyPreviousFolderPngs":
            ioQueue.async {
                guard let source = self.pendingMigrationSource else {
                    DispatchQueue.main.async {
                        replyHandler(["copied": 0], nil)
                    }
                    return
                }
                do {
                    let copied = try NativePngStorage.copyArtworks(from: source)
                    self.pendingMigrationSource = nil
                    DispatchQueue.main.async {
                        replyHandler(["copied": copied], nil)
                    }
                } catch {
                    DispatchQueue.main.async {
                        replyHandler(nil, error.localizedDescription)
                    }
                }
            }

        case "listPngs":
            ioQueue.async {
                do {
                    let listed = try NativePngStorage.listPngs()
                    DispatchQueue.main.async {
                        replyHandler([
                            "entries": listed.entries,
                            "pendingDownloads": listed.pendingDownloads,
                        ], nil)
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
                    let result: (modifiedAtMs: Int64, previewPath: String?) = try NativePngStorage.withActiveDirectory { dir, isCustom in
                        let destURL = dir.appendingPathComponent(filename)
                        let writtenModDate: Date = try NativePngStorage.coordinatedWrite(at: destURL, isCustom: isCustom) { coordURL in
                            try data.write(to: coordURL, options: .atomic)
                            let vals = try? coordURL.resourceValues(forKeys: [.contentModificationDateKey])
                            return vals?.contentModificationDate ?? Date()
                        }
                        if let oldName = replaceFilename, oldName != filename {
                            let oldURL = dir.appendingPathComponent(oldName)
                            if FileManager.default.fileExists(atPath: oldURL.path) {
                                try? NativePngStorage.coordinatedWrite(at: oldURL, isCustom: isCustom) { coordOld in
                                    try FileManager.default.removeItem(at: coordOld)
                                }
                            }
                        }
                        let modMs = Int64((writtenModDate.timeIntervalSince1970 * 1000.0).rounded())
                        let previewPath: String?
                        if isCustom {
                            previewPath = NativePngStorage.cachedPreviewPath(forData: data, filename: filename, modifiedAtMs: modMs)
                        } else {
                            previewPath = destURL.path
                        }
                        return (modMs, previewPath)
                    }
                    var replyPayload: [String: Any] = [
                        "filename": filename,
                        "byteSize": data.count,
                        "modifiedAtMs": result.modifiedAtMs,
                    ]
                    if let previewPath = result.previewPath {
                        replyPayload["filePath"] = previewPath
                    }
                    DispatchQueue.main.async {
                        replyHandler(replyPayload, nil)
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
                    let data = try NativePngStorage.withActiveDirectory { dir, isCustom in
                        let url = dir.appendingPathComponent(filename)
                        return try NativePngStorage.coordinatedRead(at: url, isCustom: isCustom) { coordURL in
                            try Data(contentsOf: coordURL)
                        }
                    }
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
                    try NativePngStorage.withActiveDirectory { dir, isCustom in
                        let url = dir.appendingPathComponent(filename)
                        if FileManager.default.fileExists(atPath: url.path) {
                            try NativePngStorage.coordinatedWrite(at: url, isCustom: isCustom) { coordURL in
                                try FileManager.default.removeItem(at: coordURL)
                            }
                        }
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
                    let shareURL = try NativePngStorage.withActiveDirectory { dir, isCustom in
                        let srcURL = dir.appendingPathComponent(filename)
                        let tempDir = FileManager.default.temporaryDirectory
                            .appendingPathComponent("ColorMeSomethingShare", isDirectory: true)
                        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
                        let dstURL = tempDir.appendingPathComponent(exportName)
                        if FileManager.default.fileExists(atPath: dstURL.path) {
                            try FileManager.default.removeItem(at: dstURL)
                        }
                        try NativePngStorage.coordinatedRead(at: srcURL, isCustom: isCustom) { coordSrc in
                            try FileManager.default.copyItem(at: coordSrc, to: dstURL)
                        }
                        return dstURL
                    }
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
                    let zipResult: (url: URL, count: Int) = try NativePngStorage.withActiveDirectory { dir, isCustom in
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
                        let count = try NativePngStorage.writeStoreZip(entries: pairs, isCustom: isCustom, to: zipURL)
                        guard count > 0 else {
                            throw NSError(domain: "ColorMeStorage", code: 3, userInfo: [NSLocalizedDescriptionKey: "ZIP archive was empty"])
                        }
                        return (zipURL, count)
                    }
                    DispatchQueue.main.async {
                        guard let vc = self.viewController else {
                            replyHandler(nil, "View controller unavailable")
                            return
                        }
                        NativeActionsMessageHandler.presentShareFileURL(
                            zipResult.url,
                            from: vc,
                            anchorX: anchorX,
                            anchorY: anchorY
                        )
                        replyHandler(["status": "shared", "count": zipResult.count], nil)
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
        if lower.hasSuffix(".heic") { return "image/heic" }
        if lower.hasSuffix(".heif") { return "image/heif" }
        if lower.hasSuffix(".pdf") { return "application/pdf" }
        if lower.hasSuffix(".ai") { return "application/illustrator" }
        if lower.hasSuffix(".psd") { return "image/vnd.adobe.photoshop" }
        if lower.hasSuffix(".kra") { return "application/x-krita" }
        if lower.hasSuffix(".ora") { return "image/openraster" }
        if lower.hasSuffix(".zip") { return "application/zip" }
        if lower.hasSuffix(".gz") { return "application/gzip" }
        if lower.hasSuffix(".json") { return "application/json" }
        return "application/octet-stream"
    }
}

private final class NativeDropInteractionDelegate: NSObject, UIDropInteractionDelegate {
    private static let rawPreservedTypes: [(typeId: String, mime: String, ext: String)] = [
        (UTType.png.identifier, "image/png", "png"),
        (UTType.svg.identifier, "image/svg+xml", "svg"),
        (UTType.pdf.identifier, "application/pdf", "pdf"),
        ("com.adobe.photoshop-image", "image/vnd.adobe.photoshop", "psd"),
        ("com.adobe.illustrator.ai-image", "application/illustrator", "ai"),
        ("si.savage.procreate", "application/octet-stream", "procreate"),
        ("org.krita.kra", "application/x-krita", "kra"),
        ("org.openraster.ora", "image/openraster", "ora"),
        (UTType.zip.identifier, "application/zip", "zip"),
        (UTType.gzip.identifier, "application/gzip", "gz"),
        (UTType.json.identifier, "application/json", "json"),
        (UTType.jpeg.identifier, "image/jpeg", "jpg"),
        (UTType.webP.identifier, "image/webp", "webp"),
    ]

    private static let supportedTypeIdentifiers: [String] = [
        UTType.png.identifier,
        UTType.svg.identifier,
        UTType.pdf.identifier,
        "com.adobe.photoshop-image",
        "com.adobe.illustrator.ai-image",
        "si.savage.procreate",
        "org.krita.kra",
        "org.openraster.ora",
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
        for item in session.items {
            handleDroppedProvider(item.itemProvider)
        }
    }

    private func handleDroppedProvider(_ provider: NSItemProvider) {
        // 0. For ZIP-backed containers (.zip, .procreate, .kra, .ora) dragged from Files, load the
        // file URL first so the real extension from url.lastPathComponent is always preserved.
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
           (provider.hasItemConformingToTypeIdentifier(UTType.zip.identifier) ||
            provider.hasItemConformingToTypeIdentifier("si.savage.procreate") ||
            provider.hasItemConformingToTypeIdentifier("org.krita.kra") ||
            provider.hasItemConformingToTypeIdentifier("org.openraster.ora")) {
            loadDroppedFileURL(provider)
            return
        }

        // 1. Preserve exact raw bytes for PNG (keeps embedded stroke data), SVG, PDF, PSD, AI, Procreate, Krita, ORA, ZIP, GZIP, JSON, JPEG, WebP
        for entry in Self.rawPreservedTypes {
            if provider.hasItemConformingToTypeIdentifier(entry.typeId) {
                let suggested = Self.buildFilename(provider.suggestedName, fallbackExt: entry.ext)
                provider.loadDataRepresentation(forTypeIdentifier: entry.typeId) { [weak self] data, _ in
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

        // 3. Fallback for generic file URLs (.pb / .bin backups and custom art files from Files app)
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            loadDroppedFileURL(provider)
        }
    }

    private func loadDroppedFileURL(_ provider: NSItemProvider) {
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
    private var enteredBackgroundSinceLastActive = false

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidBecomeActive),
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

    @objc private func handleDidEnterBackground() {
        enteredBackgroundSinceLastActive = true
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.webView else { return }
            let js = "window.dispatchEvent(new CustomEvent('colormesomething:applifecycle',{detail:{state:'background'}}));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    @objc private func handleDidBecomeActive() {
        let afterBackground = enteredBackgroundSinceLastActive
        enteredBackgroundSinceLastActive = false
        syncSystemPreferences()
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.webView else { return }
            let flag = afterBackground ? "true" : "false"
            let js = "window.dispatchEvent(new CustomEvent('colormesomething:applifecycle',{detail:{state:'active',afterBackground:\(flag)}}));"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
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

/// Non-interfering observer that detects simultaneous finger (.direct) taps/holds while
/// an Apple Pencil (.pencil) touch is actively drawing. WKWebView's internal touch gesture
/// recognizer enforces `requiresExclusiveTouchType = true`, which drops finger touches while
/// a pencil stroke is active; this observer sets `requiresExclusiveTouchType = false` and
/// bridges those secondary finger touches directly into JS for QuickShape snapping & constraints.
private final class SimultaneousFingerObserverGestureRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private weak var webView: WKWebView?
    private var allActiveTouches = Set<UITouch>()
    private var activePencilTouches = Set<UITouch>()
    private var trackedFingerTouches: [UITouch: Int] = [:]
    private var nextTouchId = 1

    init(webView: WKWebView) {
        self.webView = webView
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        requiresExclusiveTouchType = false
        allowedTouchTypes = [
            NSNumber(value: UITouch.TouchType.direct.rawValue),
            NSNumber(value: UITouch.TouchType.pencil.rawValue),
        ]
        delegate = self
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func handleDidEnterBackground() {
        allActiveTouches.removeAll()
        activePencilTouches.removeAll()
        trackedFingerTouches.removeAll()
    }

    private func dispatchQuickShapeTouch(phase: String, id: Int, location: CGPoint, cancelled: Bool = false) {
        guard let webView = self.webView else { return }
        let x = location.x.isFinite ? String(format: "%.1f", Double(location.x)) : "0"
        let y = location.y.isFinite ? String(format: "%.1f", Double(location.y)) : "0"
        let cancelledJs = cancelled ? "true" : "false"
        let js = "window.dispatchEvent(new CustomEvent('colormesomething:quickshapetouch',{detail:{phase:'\(phase)',id:\(id),x:\(x),y:\(y),cancelled:\(cancelledJs)}}));"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        for touch in touches {
            allActiveTouches.insert(touch)
            if touch.type == .pencil {
                activePencilTouches.insert(touch)
            }
        }

        let hasActivePencil = !activePencilTouches.isEmpty || (event.allTouches?.contains {
            $0.type == .pencil && $0.phase != .ended && $0.phase != .cancelled
        } ?? false)
        guard hasActivePencil, let webView = self.webView else { return }

        for touch in touches where touch.type == .direct {
            // Reject flat resting palms (majorRadius > 52pt ~= 104pt diameter) while allowing fingertips & thumbs
            if touch.majorRadius > 52 { continue }
            let id = nextTouchId
            nextTouchId += 1
            trackedFingerTouches[touch] = id
            let loc = touch.location(in: webView)
            dispatchQuickShapeTouch(phase: "down", id: id, location: loc)
        }
    }

    private func finishTouches(_ touches: Set<UITouch>, with event: UIEvent, cancelled: Bool) {
        for touch in touches {
            allActiveTouches.remove(touch)
            if touch.type == .pencil {
                activePencilTouches.remove(touch)
            }
            if let id = trackedFingerTouches.removeValue(forKey: touch) {
                let loc = webView.map { touch.location(in: $0) } ?? .zero
                dispatchQuickShapeTouch(phase: "up", id: id, location: loc, cancelled: cancelled)
            }
        }
        let anyRemaining = event.allTouches?.contains {
            $0.phase != .ended && $0.phase != .cancelled && !touches.contains($0)
        } ?? false
        if allActiveTouches.isEmpty && !anyRemaining {
            state = .failed
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        finishTouches(touches, with: event, cancelled: false)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        finishTouches(touches, with: event, cancelled: true)
    }

    override func reset() {
        super.reset()
        allActiveTouches.removeAll()
        activePencilTouches.removeAll()
        trackedFingerTouches.removeAll()
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        false
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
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
    private var quickShapeTouchObserver: SimultaneousFingerObserverGestureRecognizer?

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

        let quickShapeObserver = SimultaneousFingerObserverGestureRecognizer(webView: webView)
        quickShapeTouchObserver = quickShapeObserver
        webView.isMultipleTouchEnabled = true
        webView.addGestureRecognizer(quickShapeObserver)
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
