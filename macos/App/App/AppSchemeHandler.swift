import Foundation
import WebKit

final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "app"
    static let host = "colormesomething"

    private static let mimeTypes: [String: String] = [
        "html": "text/html; charset=utf-8",
        "js": "application/javascript; charset=utf-8",
        "mjs": "application/javascript; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "svg": "image/svg+xml",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "webp": "image/webp",
        "ico": "image/x-icon",
        "json": "application/json; charset=utf-8",
        "webmanifest": "application/manifest+json; charset=utf-8",
        "woff2": "font/woff2",
        "txt": "text/plain; charset=utf-8",
        "xml": "application/xml; charset=utf-8",
    ]

    private let publicRoot: URL?

    override init() {
        self.publicRoot = Bundle.main.url(forResource: "public", withExtension: nil)?.standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let requestURL = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        if requestURL.path.hasPrefix("/__artworks/") {
            serveStoredArtwork(requestURL: requestURL, urlSchemeTask: urlSchemeTask)
            return
        }

        guard let root = publicRoot else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        let fileURL = resolveFile(for: requestURL.path, under: root)
        guard let data = try? Data(contentsOf: fileURL) else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        let ext = fileURL.pathExtension.lowercased()
        let contentType = Self.mimeTypes[ext] ?? "application/octet-stream"
        let cacheControl = ext == "html" ? "no-cache" : "public, max-age=31536000"

        let headers: [String: String] = [
            "Content-Type": contentType,
            "Content-Length": String(data.count),
            "Cache-Control": cacheControl,
        ]

        guard let response = HTTPURLResponse(
            url: requestURL,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotParseResponse))
            return
        }

        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func serveStoredArtwork(requestURL: URL, urlSchemeTask: WKURLSchemeTask) {
        let rawName = String(requestURL.path.dropFirst("/__artworks/".count))
        let decoded = rawName.removingPercentEncoding ?? rawName
        let safeName = (decoded as NSString).lastPathComponent
        guard !safeName.isEmpty,
              !safeName.hasPrefix("."),
              safeName.lowercased().hasSuffix(".png"),
              let docsDir = try? FileManager.default.url(
                for: .documentDirectory,
                in: .userDomainMask,
                appropriateFor: nil,
                create: false
              ) else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        let fileURL = docsDir.appendingPathComponent(safeName)
        guard let data = try? Data(contentsOf: fileURL) else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        let headers: [String: String] = [
            "Content-Type": "image/png",
            "Content-Length": String(data.count),
            "Cache-Control": "no-store",
        ]
        guard let response = HTTPURLResponse(
            url: requestURL,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotParseResponse))
            return
        }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    private func resolveFile(for rawPath: String, under root: URL) -> URL {
        let indexURL = root.appendingPathComponent("index.html")
        let decoded = rawPath.removingPercentEncoding ?? "/"
        let trimmed = decoded.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmed.isEmpty {
            return indexURL
        }

        let candidate = root.appendingPathComponent(trimmed).standardizedFileURL
        let rootPrefix = root.path.hasSuffix("/") ? root.path : root.path + "/"
        guard candidate.path.hasPrefix(rootPrefix) else {
            return indexURL
        }

        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir) {
            if !isDir.boolValue {
                return candidate
            }
            let nestedIndex = candidate.appendingPathComponent("index.html")
            if FileManager.default.fileExists(atPath: nestedIndex.path, isDirectory: &isDir), !isDir.boolValue {
                return nestedIndex
            }
        }

        return indexURL
    }
}
