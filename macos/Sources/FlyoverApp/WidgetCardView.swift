import AppKit
import FlyoverCore
import SwiftUI

struct WidgetCardView: View {
    @ObservedObject var store: FlyoverStore
    let onOpenSettings: () -> Void

    @State private var isHovering = false

    private var displayAircraft: OverheadAircraft? {
        if let active = store.primaryAircraft {
            return active
        }
        if store.isPreviewingWidget {
            return FlyoverStore.previewAircraft
        }
        return nil
    }

    private var nearbyCount: Int {
        max(0, store.overheadAircraft.count - 1)
    }

    var body: some View {
        Group {
            if let aircraft = displayAircraft {
                AircraftCardContent(
                    aircraft: aircraft,
                    nearbyCount: store.primaryAircraft != nil ? nearbyCount : 0,
                    density: store.config.cardDensity,
                    units: store.config.units,
                    isPreview: store.primaryAircraft == nil && store.isPreviewingWidget,
                    isHovering: isHovering,
                    onRefresh: { store.checkNow() },
                    onOpenSettings: onOpenSettings
                )
            } else {
                IdleWidgetPill(
                    isPaused: store.isPaused,
                    statusError: store.statusError,
                    isPolling: store.isPolling,
                    isHovering: isHovering,
                    onRefresh: { store.checkNow() },
                    onOpenSettings: onOpenSettings
                )
            }
        }
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.15)) {
                isHovering = hovering
            }
        }
        .animation(.spring(response: 0.28, dampingFraction: 0.85), value: displayAircraft?.hexId)
        .animation(.easeInOut(duration: 0.2), value: store.config.cardDensity)
    }
}

struct AircraftCardContent: View {
    let aircraft: OverheadAircraft
    let nearbyCount: Int
    let density: CardDensity
    let units: UnitSystem
    let isPreview: Bool
    let isHovering: Bool
    let onRefresh: () -> Void
    let onOpenSettings: () -> Void

    private var altText: String {
        FlyoverFormatter.altitudeWithTrend(aircraft.altitudeFeet, verticalRateFpm: aircraft.verticalRateFpm, units: units)
    }

    private var distText: String {
        FlyoverFormatter.distanceWithBearing(aircraft.distanceMeters, bearingDegrees: aircraft.bearingDegrees, units: units)
    }

    var body: some View {
        HStack(alignment: density == .minimal ? .center : .top, spacing: 11) {
            CategoryBadgeView(category: aircraft.category, isMilitary: aircraft.isMilitary, compact: density == .minimal)

            VStack(alignment: .leading, spacing: 3) {
                switch density {
                case .minimal:
                    minimalContent
                case .standard:
                    standardContent
                case .detailed:
                    detailedContent
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, density == .minimal ? 10 : 12)
        .frame(width: cardWidth, alignment: .leading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(
                    isPreview ? Color.accentColor.opacity(0.55) : Color.primary.opacity(0.14),
                    lineWidth: isPreview ? 1.5 : 1
                )
        )
        .overlay(alignment: .topTrailing) {
            if isHovering {
                hoverActions
                    .padding(6)
                    .transition(.opacity)
            }
        }
        .shadow(color: .black.opacity(0.22), radius: 14, x: 0, y: 6)
    }

    private var cardWidth: CGFloat {
        switch density {
        case .minimal: return 300
        case .standard: return 336
        case .detailed: return 364
        }
    }

    private var minimalContent: some View {
        HStack(spacing: 6) {
            Text(aircraft.displayTitle)
                .font(.system(size: 13.5, weight: .semibold, design: .rounded))
                .lineLimit(1)
                .truncationMode(.tail)

            Text("·")
                .foregroundStyle(.secondary)

            Text(altText)
                .font(.system(size: 12.5, weight: .medium, design: .rounded))
                .foregroundStyle(.secondary)
                .lineLimit(1)

            Spacer(minLength: 0)

            if nearbyCount > 0 {
                nearbyBadge
            } else if isPreview {
                previewBadge
            }
        }
    }

    private var standardContent: some View {
        Group {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(aircraft.displayTitle)
                    .font(.system(size: 14, weight: .semibold, design: .rounded))
                    .lineLimit(1)
                    .truncationMode(.tail)

                if aircraft.isMilitary && !aircraft.displayTitle.localizedCaseInsensitiveContains("military") {
                    Text("MIL")
                        .font(.system(size: 9.5, weight: .bold, design: .rounded))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1.5)
                        .background(Color.indigo.opacity(0.22), in: Capsule())
                        .foregroundStyle(.indigo)
                }

                Spacer(minLength: 4)

                if nearbyCount > 0 {
                    nearbyBadge
                } else if isPreview {
                    previewBadge
                }

                if !isHovering {
                    Text(distText)
                        .font(.system(size: 11.5, weight: .medium, design: .rounded))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            Text(standardSubtitle)
                .font(.system(size: 12, weight: .regular))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
        }
    }

    private var detailedContent: some View {
        Group {
            standardContent

            if !detailedMetadataLine.isEmpty {
                Text(detailedMetadataLine)
                    .font(.system(size: 11, weight: .regular, design: .monospaced))
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .padding(.top, 1)
            }
        }
    }

    private var standardSubtitle: String {
        var parts: [String] = []
        if let op = aircraft.operatorName, !op.isEmpty {
            parts.append(op)
        }
        if let route = aircraft.route, !route.isEmpty {
            parts.append(route)
        }
        parts.append(altText)
        if let track = aircraft.trackDegrees {
            parts.append("Heading \(FlyoverFormatter.compassDirection(for: track))")
        }
        return parts.joined(separator: " · ")
    }

    private var detailedMetadataLine: String {
        var parts: [String] = []
        if let cs = aircraft.callsign {
            parts.append(cs)
        }
        if let reg = aircraft.registration, reg != aircraft.callsign {
            parts.append(reg)
        }
        if let typeCode = aircraft.typeCode {
            parts.append(typeCode)
        }
        if let spd = FlyoverFormatter.speed(aircraft.groundSpeedKnots, units: units) {
            parts.append(spd)
        }
        if let squawk = aircraft.squawk {
            parts.append("SQK \(squawk)")
        }
        return parts.joined(separator: " · ")
    }

    private var nearbyBadge: some View {
        Text("+\(nearbyCount)")
            .font(.system(size: 10.5, weight: .semibold, design: .rounded))
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(Color.primary.opacity(0.12), in: Capsule())
            .foregroundStyle(.primary)
    }

    private var previewBadge: some View {
        Text("PREVIEW")
            .font(.system(size: 9, weight: .bold, design: .rounded))
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(Color.accentColor.opacity(0.2), in: Capsule())
            .foregroundStyle(Color.accentColor)
    }

    private var hoverActions: some View {
        HStack(spacing: 4) {
            Button(action: onRefresh) {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 10.5, weight: .semibold))
                    .frame(width: 22, height: 22)
                    .background(.regularMaterial, in: Circle())
            }
            .buttonStyle(.plain)
            .help("Check sky now")

            Button(action: onOpenSettings) {
                Image(systemName: "gearshape")
                    .font(.system(size: 10.5, weight: .semibold))
                    .frame(width: 22, height: 22)
                    .background(.regularMaterial, in: Circle())
            }
            .buttonStyle(.plain)
            .help("Open Settings")
        }
    }
}

struct IdleWidgetPill: View {
    let isPaused: Bool
    let statusError: String?
    let isPolling: Bool
    let isHovering: Bool
    let onRefresh: () -> Void
    let onOpenSettings: () -> Void

    private var statusText: String {
        if isPaused { return "Flyover paused" }
        if statusError != nil { return "Reconnecting…" }
        return "Sky clear"
    }

    private var symbolName: String {
        if isPaused { return "pause.circle" }
        if statusError != nil { return "wifi.exclamationmark" }
        return "airplane"
    }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: symbolName)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(statusError != nil ? .orange : .secondary)

            Text(statusText)
                .font(.system(size: 12.5, weight: .medium, design: .rounded))
                .foregroundStyle(.secondary)

            if isHovering {
                HStack(spacing: 4) {
                    Button(action: onRefresh) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10.5, weight: .semibold))
                    }
                    .buttonStyle(.plain)
                    .help("Check sky now")

                    Button(action: onOpenSettings) {
                        Image(systemName: "gearshape")
                            .font(.system(size: 10.5, weight: .semibold))
                    }
                    .buttonStyle(.plain)
                    .help("Open Settings")
                }
                .foregroundStyle(.secondary)
                .transition(.opacity)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.14), radius: 8, x: 0, y: 3)
    }
}

struct CategoryBadgeView: View {
    let category: AircraftCategory
    let isMilitary: Bool
    let compact: Bool

    private var accentColor: Color {
        if isMilitary { return .indigo }
        switch category {
        case .helicopter: return .orange
        case .commercialJet: return .blue
        case .regionalTurboprop: return .teal
        case .businessJet: return .purple
        case .lightProp: return .green
        case .military: return .indigo
        case .gliderOrBalloon: return .mint
        case .uav: return .pink
        case .unknown: return .secondary
        }
    }

    private var symbolName: String {
        switch category {
        case .helicopter:
            if NSImage(systemSymbolName: "helicopter.fill", accessibilityDescription: nil) != nil {
                return "helicopter.fill"
            }
            return "fanblades.fill"
        case .commercialJet, .businessJet:
            return "airplane"
        case .regionalTurboprop, .lightProp:
            return "airplane"
        case .military:
            return "shield.lefthalf.filled"
        case .gliderOrBalloon:
            return "wind"
        case .uav:
            return "dot.radiowaves.left.and.right"
        case .unknown:
            return "airplane"
        }
    }

    var body: some View {
        let size: CGFloat = compact ? 26 : 34
        ZStack {
            RoundedRectangle(cornerRadius: compact ? 8 : 10, style: .continuous)
                .fill(accentColor.opacity(0.18))
            Image(systemName: symbolName)
                .font(.system(size: compact ? 13 : 16, weight: .semibold))
                .foregroundStyle(accentColor)
        }
        .frame(width: size, height: size)
    }
}
