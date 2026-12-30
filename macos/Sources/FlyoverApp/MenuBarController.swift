import AppKit
import Combine
import FlyoverCore
import SwiftUI

@MainActor
final class MenuBarController: NSObject {
    private let store: FlyoverStore
    private let statusItem: NSStatusItem
    private let popover: NSPopover
    private var cancellables: Set<AnyCancellable> = []

    init(store: FlyoverStore, onOpenSettings: @escaping () -> Void, onQuit: @escaping () -> Void) {
        self.store = store
        self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        self.popover = NSPopover()
        super.init()

        popover.behavior = .transient
        popover.contentSize = NSSize(width: 300, height: 320)
        popover.contentViewController = NSHostingController(
            rootView: MenuBarPopoverView(
                store: store,
                onOpenSettings: { [weak self] in
                    self?.popover.performClose(nil)
                    onOpenSettings()
                },
                onQuit: onQuit
            )
        )

        if let button = statusItem.button {
            button.target = self
            button.action = #selector(togglePopover(_:))
            updateStatusButton()
        }

        Publishers.CombineLatest(store.$overheadAircraft, store.$isPaused)
            .receive(on: RunLoop.main)
            .sink { [weak self] _, _ in
                self?.updateStatusButton()
            }
            .store(in: &cancellables)
    }

    private func updateStatusButton() {
        guard let button = statusItem.button else { return }
        let symbol = store.isPaused ? "airplane.circle" : "airplane"
        let img = NSImage(systemSymbolName: symbol, accessibilityDescription: "Flyover")
        img?.isTemplate = true
        button.image = img

        let count = store.overheadAircraft.count
        if !store.isPaused && count > 0 {
            button.title = " \(count)"
            button.imagePosition = .imageLeading
        } else {
            button.title = ""
            button.imagePosition = .imageOnly
        }
    }

    @objc private func togglePopover(_ sender: AnyObject?) {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(sender)
        } else {
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }
}

struct MenuBarPopoverView: View {
    @ObservedObject var store: FlyoverStore
    let onOpenSettings: () -> Void
    let onQuit: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerSection

            Divider()

            if !store.overheadAircraft.isEmpty {
                overheadListSection
                Divider()
            }

            quickControlsSection

            Divider()

            footerActions
        }
        .padding(14)
        .frame(width: 300)
    }

    private var headerSection: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Flyover")
                    .font(.headline)
                Text(statusSummary)
                    .font(.caption)
                    .foregroundStyle(store.statusError != nil ? .orange : .secondary)
                    .lineLimit(2)
            }
            Spacer()
            Button(action: { store.checkNow() }) {
                Image(systemName: "arrow.clockwise")
            }
            .buttonStyle(.borderless)
            .disabled(store.isPolling)
            .help("Check sky now")
        }
    }

    private var statusSummary: String {
        if store.isPaused {
            return "Polling paused"
        }
        if let err = store.statusError {
            return err
        }
        let count = store.overheadAircraft.count
        let providerStr = store.activeProvider?.displayName ?? store.config.primaryProvider.displayName
        if count == 0 {
            return "Sky clear · \(providerStr)"
        }
        return "\(count) aircraft overhead · \(providerStr)"
    }

    private var overheadListSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(store.overheadAircraft.prefix(4)) { ac in
                HStack(spacing: 8) {
                    CategoryBadgeView(category: ac.category, isMilitary: ac.isMilitary, compact: true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(ac.displayTitle)
                            .font(.system(size: 12.5, weight: .semibold))
                            .lineLimit(1)
                        Text(
                            "\(FlyoverFormatter.altitudeWithTrend(ac.altitudeFeet, verticalRateFpm: ac.verticalRateFpm, units: store.config.units)) · " +
                            "\(FlyoverFormatter.distanceWithBearing(ac.distanceMeters, bearingDegrees: ac.bearingDegrees, units: store.config.units))"
                        )
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    }
                    Spacer()
                }
            }
        }
    }

    private var quickControlsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Visibility Mode")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Picker("", selection: $store.config.windowMode) {
                    ForEach(WindowMode.allCases) { mode in
                        Text(mode.label).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("Card Density")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Picker("", selection: $store.config.cardDensity) {
                    ForEach(CardDensity.allCases) { density in
                        Text(density.label).tag(density)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }

            HStack {
                Button(store.isPaused ? "Resume Polling" : "Pause Polling") {
                    store.togglePause()
                }
                Spacer()
                Button(store.isPreviewingWidget ? "End Preview" : "Preview Widget") {
                    store.togglePreviewWidget()
                }
            }
            .controlSize(.small)
        }
    }

    private var footerActions: some View {
        HStack {
            Button("Settings…", action: onOpenSettings)
            Spacer()
            Button("Quit", action: onQuit)
        }
        .buttonStyle(.borderless)
        .font(.system(size: 12.5))
    }
}
