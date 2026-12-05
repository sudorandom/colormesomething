import SwiftUI
import UIKit
import WebKit
import Capacitor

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
            let safeName = (rawName as NSString).lastPathComponent
            let filename = safeName.isEmpty ? "coloring-page.png" : safeName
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

    private static func decodeDataUrl(_ dataUrl: String) -> Data? {
        if let commaIndex = dataUrl.firstIndex(of: ",") {
            let base64 = String(dataUrl[dataUrl.index(after: commaIndex)...])
            return Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
        }
        return Data(base64Encoded: dataUrl, options: .ignoreUnknownCharacters)
    }

    private func anchorRect(in view: UIView, anchorX: Double?, anchorY: Double?) -> CGRect {
        let x = anchorX.map { CGFloat($0) } ?? max(44, view.bounds.width - 72)
        let y = anchorY.map { CGFloat($0) } ?? (view.safeAreaInsets.top + 36)
        return CGRect(x: x, y: y, width: 1, height: 1)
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
        var items: [Any] = []
        do {
            try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            let fileURL = tempDir.appendingPathComponent(filename)
            try data.write(to: fileURL, options: .atomic)
            items = [fileURL]
        } catch {
            if let image = UIImage(data: data) {
                items = [image]
            }
        }
        guard !items.isEmpty else { return }

        let activityVC = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let popover = activityVC.popoverPresentationController {
            popover.sourceView = vc.view
            popover.sourceRect = anchorRect(in: vc.view, anchorX: anchorX, anchorY: anchorY)
            popover.permittedArrowDirections = [.up, .any]
        }
        vc.present(activityVC, animated: true)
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
            let rect = anchorRect(in: vc.view, anchorX: anchorX, anchorY: anchorY)
            printController.present(from: rect, in: vc.view, animated: true, completionHandler: nil)
        } else {
            printController.present(animated: true, completionHandler: nil)
        }
    }
}

final class ColorMeSomethingBridgeViewController: CAPBridgeViewController {
    private static let nativeBridgeName = "colorMeNative"
    private var nativeHandler: NativeActionsMessageHandler?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = self.webView else { return }
        let handler = NativeActionsMessageHandler(viewController: self)
        nativeHandler = handler
        webView.configuration.userContentController.add(handler, name: Self.nativeBridgeName)
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ColorMeSomethingBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
