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

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        private var activeDownloads: Set<WKDownload> = []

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
