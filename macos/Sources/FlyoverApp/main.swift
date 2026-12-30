import AppKit
import SwiftUI

@MainActor
final class FlyoverAppDelegate: NSObject, NSApplicationDelegate {
    private var store: FlyoverStore!
    private var widgetController: WidgetPanelController!
    private var menuBarController: MenuBarController!
    private var settingsWindow: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        store = FlyoverStore()
        widgetController = WidgetPanelController(store: store) { [weak self] in
            self?.openSettings()
        }
        menuBarController = MenuBarController(
            store: store,
            onOpenSettings: { [weak self] in
                self?.openSettings()
            },
            onQuit: {
                NSApp.terminate(nil)
            }
        )
    }

    func openSettings() {
        if let existing = settingsWindow {
            existing.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }

        let hosting = NSHostingController(rootView: SettingsView(store: store))
        let window = NSWindow(contentViewController: hosting)
        window.title = "Flyover Settings"
        window.styleMask = [.titled, .closable, .miniaturizable]
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow = window
    }
}

let app = NSApplication.shared
let delegate = FlyoverAppDelegate()
app.delegate = delegate
app.run()
