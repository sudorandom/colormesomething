import AppKit
import SwiftUI

@main
struct ColorMeSomethingApp: App {
    @StateObject private var controller = WebViewController()

    var body: some Scene {
        WindowGroup("Color Me Something") {
            WebView(controller: controller)
                .frame(minWidth: 760, minHeight: 560)
                .background(Color(nsColor: NSColor(name: nil) { appearance in
                    let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                    return isDark
                        ? NSColor(red: 0.086, green: 0.086, blue: 0.094, alpha: 1.0)
                        : NSColor(red: 0.957, green: 0.953, blue: 0.937, alpha: 1.0)
                }))
        }
        .defaultSize(width: 1280, height: 860)
        .commands {
            CommandGroup(after: .newItem) {
                Button("Browse Pages") {
                    controller.navigate(to: "/pages")
                }
                .keyboardShortcut("o", modifiers: .command)

                Button("My Saved Book") {
                    controller.navigate(to: "/pages?tab=saved")
                }
                .keyboardShortcut("b", modifiers: .command)

                Divider()

                Button("Print Page...") {
                    controller.printPage()
                }
                .keyboardShortcut("p", modifiers: .command)
            }

            CommandGroup(after: .toolbar) {
                Button("Reload") {
                    controller.reload()
                }
                .keyboardShortcut("r", modifiers: .command)

                Divider()

                Button("Credits & Licenses") {
                    controller.navigate(to: "/credits")
                }
            }

            CommandGroup(replacing: .help) {
                Button("Visit colormesomething.com") {
                    if let url = URL(string: "https://colormesomething.com") {
                        NSWorkspace.shared.open(url)
                    }
                }
                Button("Support") {
                    if let url = URL(string: "https://colormesomething.com/support/") {
                        NSWorkspace.shared.open(url)
                    }
                }
                Button("Privacy Policy") {
                    if let url = URL(string: "https://colormesomething.com/privacy/") {
                        NSWorkspace.shared.open(url)
                    }
                }
            }
        }
    }
}
