import AppKit
import Combine
import FlyoverCore
import SwiftUI

final class FlyoverPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class WidgetPanelController: NSObject, NSWindowDelegate {
    private static let frameOriginXKey = "com.flyover.widgetOriginX"
    private static let frameOriginYKey = "com.flyover.widgetOriginY"

    private let store: FlyoverStore
    private let panel: FlyoverPanel
    private let hostingView: NSHostingView<WidgetCardView>
    private var cancellables: Set<AnyCancellable> = []

    init(store: FlyoverStore, onOpenSettings: @escaping () -> Void) {
        self.store = store
        self.hostingView = NSHostingView(
            rootView: WidgetCardView(store: store, onOpenSettings: onOpenSettings)
        )

        let initialRect = NSRect(x: 0, y: 0, width: 336, height: 76)
        self.panel = FlyoverPanel(
            contentRect: initialRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        super.init()

        configurePanel()
        restoreOrDefaultPosition()
        applyWindowMode()
        updateVisibility(animated: false)
        observeStore()
    }

    private func configurePanel() {
        panel.delegate = self
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false // SwiftUI card draws its own crisp shadow
        panel.isMovableByWindowBackground = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.contentView = hostingView
        resizeToFitContent()
    }

    private func observeStore() {
        store.$config
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                guard let self else { return }
                self.applyWindowMode()
                self.resizeToFitContent()
                self.updateVisibility(animated: true)
            }
            .store(in: &cancellables)

        Publishers.CombineLatest(store.$overheadAircraft, store.$isPreviewingWidget)
            .receive(on: RunLoop.main)
            .sink { [weak self] _, _ in
                guard let self else { return }
                self.resizeToFitContent()
                self.updateVisibility(animated: true)
            }
            .store(in: &cancellables)

        store.$isPaused
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                self?.resizeToFitContent()
            }
            .store(in: &cancellables)
    }

    private func applyWindowMode() {
        switch store.config.windowMode {
        case .desktopPinned:
            let desktopIconLevel = Int(CGWindowLevelForKey(.desktopIconWindow))
            panel.level = NSWindow.Level(rawValue: desktopIconLevel + 1)
            panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        case .autoHideHUD:
            panel.level = .floating
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        }
    }

    private func updateVisibility(animated: Bool) {
        let shouldShow = store.shouldShowWidget
        if shouldShow {
            if !panel.isVisible {
                panel.alphaValue = animated ? 0 : 1
                panel.orderFrontRegardless()
            }
            if animated {
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.22
                    panel.animator().alphaValue = 1
                }
            } else {
                panel.alphaValue = 1
            }
        } else {
            guard panel.isVisible else { return }
            if animated {
                NSAnimationContext.runAnimationGroup({ ctx in
                    ctx.duration = 0.25
                    panel.animator().alphaValue = 0
                }, completionHandler: { [weak self] in
                    Task { @MainActor [weak self] in
                        guard let self, !self.store.shouldShowWidget else { return }
                        self.panel.orderOut(nil)
                    }
                })
            } else {
                panel.alphaValue = 0
                panel.orderOut(nil)
            }
        }
    }

    private func resizeToFitContent() {
        hostingView.layoutSubtreeIfNeeded()
        let fitting = hostingView.fittingSize
        let paddedSize = NSSize(
            width: max(140, fitting.width + 24),
            height: max(48, fitting.height + 24)
        )
        let currentFrame = panel.frame
        // Keep the top-right anchor stable when resizing between Idle and Active cards
        let newOrigin = NSPoint(
            x: currentFrame.maxX - paddedSize.width,
            y: currentFrame.maxY - paddedSize.height
        )
        panel.setFrame(NSRect(origin: newOrigin, size: paddedSize), display: true)
    }

    private func restoreOrDefaultPosition() {
        let defaults = UserDefaults.standard
        if defaults.object(forKey: Self.frameOriginXKey) != nil,
           defaults.object(forKey: Self.frameOriginYKey) != nil {
            let x = defaults.double(forKey: Self.frameOriginXKey)
            let y = defaults.double(forKey: Self.frameOriginYKey)
            let savedOrigin = NSPoint(x: x, y: y)
            if isPointVisibleOnAnyScreen(savedOrigin) {
                panel.setFrameOrigin(savedOrigin)
                return
            }
        }

        if let screen = NSScreen.main {
            let visible = screen.visibleFrame
            let margin: CGFloat = 20
            let origin = NSPoint(
                x: visible.maxX - panel.frame.width - margin,
                y: visible.maxY - panel.frame.height - margin
            )
            panel.setFrameOrigin(origin)
        }
    }

    private func isPointVisibleOnAnyScreen(_ point: NSPoint) -> Bool {
        NSScreen.screens.contains { $0.visibleFrame.insetBy(dx: -120, dy: -60).contains(point) }
    }

    func windowDidMove(_ notification: Notification) {
        let defaults = UserDefaults.standard
        defaults.set(panel.frame.origin.x, forKey: Self.frameOriginXKey)
        defaults.set(panel.frame.origin.y, forKey: Self.frameOriginYKey)
    }
}
