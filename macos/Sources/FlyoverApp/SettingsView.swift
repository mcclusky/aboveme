import FlyoverCore
import SwiftUI

struct SettingsView: View {
    @ObservedObject var store: FlyoverStore

    @State private var latInput: String = ""
    @State private var lonInput: String = ""
    @State private var elevInput: String = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                previewSection
                appearanceSection
                locationSection
                geofenceSection
            }
            .padding(20)
        }
        .frame(width: 470, height: 610)
        .onAppear {
            syncLocationFields()
        }
        .onChange(of: store.config.latitude) { _ in syncLocationFields() }
        .onChange(of: store.config.longitude) { _ in syncLocationFields() }
        .onChange(of: store.config.elevationFeet) { _ in syncLocationFields() }
    }

    private var previewSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Widget Preview")
                    .font(.headline)
                Spacer()
                Toggle("Show on Desktop", isOn: $store.isPreviewingWidget)
                    .toggleStyle(.switch)
                    .controlSize(.small)
            }

            HStack {
                Spacer()
                AircraftCardContent(
                    aircraft: FlyoverStore.previewAircraft,
                    nearbyCount: 1,
                    density: store.config.cardDensity,
                    units: store.config.units,
                    isPreview: false,
                    isHovering: false,
                    onRefresh: {},
                    onOpenSettings: {}
                )
                Spacer()
            }
            .padding(.vertical, 14)
            .background(
                LinearGradient(
                    colors: [Color.blue.opacity(0.22), Color.indigo.opacity(0.18)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                ),
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
        }
    }

    private var appearanceSection: some View {
        GroupBox("Widget Appearance") {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Visibility")
                        .frame(width: 110, alignment: .leading)
                    Picker("", selection: $store.config.windowMode) {
                        ForEach(WindowMode.allCases) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                Text(store.config.windowMode.subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.leading, 114)

                HStack {
                    Text("Card Density")
                        .frame(width: 110, alignment: .leading)
                    Picker("", selection: $store.config.cardDensity) {
                        ForEach(CardDensity.allCases) { density in
                            Text(density.label).tag(density)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                HStack {
                    Text("Units")
                        .frame(width: 110, alignment: .leading)
                    Picker("", selection: $store.config.units) {
                        ForEach(UnitSystem.allCases) { unit in
                            Text(unit.label).tag(unit)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                HStack {
                    Text("Primary Feed")
                        .frame(width: 110, alignment: .leading)
                    Picker("", selection: $store.config.primaryProvider) {
                        ForEach(ProviderType.allCases) { provider in
                            Text(provider.displayName).tag(provider)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
            }
            .padding(8)
        }
    }

    private var locationSection: some View {
        GroupBox("Location") {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Latitude")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        TextField("33.50", text: $latInput)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { applyLocationFields() }
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        Text("Longitude")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        TextField("-117.10", text: $lonInput)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { applyLocationFields() }
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        Text("Elev (ft)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        TextField("0", text: $elevInput)
                            .textFieldStyle(.roundedBorder)
                            .frame(width: 72)
                            .onSubmit { applyLocationFields() }
                    }
                }

                HStack(spacing: 8) {
                    Button("Apply Coordinates") {
                        applyLocationFields()
                    }
                    Button("Detect Area") {
                        store.detectApproximateLocation()
                    }
                    Button("Use Mac Location") {
                        store.detectCoreLocation()
                    }
                }
                .controlSize(.small)

                if let msg = store.locationStatusMessage {
                    Text(msg)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else if !store.config.locationLabel.isEmpty {
                    Text("Area: \(store.config.locationLabel) (queries rounded to \(store.config.roundDecimals) decimal places)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(8)
        }
    }

    private var geofenceSection: some View {
        GroupBox("Airspace Geofence & Polling") {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("Search Radius")
                        Spacer()
                        Text(radiusLabel)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    Slider(value: $store.config.radiusKm, in: 1...15, step: 0.5)
                }

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("Max Altitude Ceiling")
                        Spacer()
                        Text(altitudeCeilingLabel)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    Slider(
                        value: Binding(
                            get: { Double(store.config.maxAltitudeFeet == 0 ? 45_000 : store.config.maxAltitudeFeet) },
                            set: { newVal in
                                store.config.maxAltitudeFeet = newVal >= 45_000 ? 0 : Int(newVal)
                            }
                        ),
                        in: 3_000...45_000,
                        step: 1_000
                    )
                }

                Toggle("Exclude aircraft on the ground", isOn: $store.config.excludeGroundTraffic)

                HStack {
                    Text("Poll Interval")
                    Spacer()
                    Picker("", selection: $store.config.pollIntervalSeconds) {
                        Text("5 sec").tag(5)
                        Text("10 sec").tag(10)
                        Text("15 sec").tag(15)
                        Text("30 sec").tag(30)
                    }
                    .labelsHidden()
                    .frame(width: 110)
                }
            }
            .padding(8)
        }
    }

    private var radiusLabel: String {
        if store.config.units == .imperial {
            let miles = store.config.radiusKm * 0.621371
            return String(format: "%.1f mi (%.1f km)", miles, store.config.radiusKm)
        }
        return String(format: "%.1f km", store.config.radiusKm)
    }

    private var altitudeCeilingLabel: String {
        if store.config.maxAltitudeFeet == 0 {
            return "Unlimited"
        }
        return FlyoverFormatter.altitude(store.config.maxAltitudeFeet, units: store.config.units)
    }

    private func syncLocationFields() {
        latInput = String(format: "%.4f", store.config.latitude)
        lonInput = String(format: "%.4f", store.config.longitude)
        elevInput = "\(store.config.elevationFeet)"
    }

    private func applyLocationFields() {
        guard let lat = Double(latInput.trimmingCharacters(in: .whitespaces)),
              let lon = Double(lonInput.trimmingCharacters(in: .whitespaces)),
              (-90.0...90.0).contains(lat),
              (-180.0...180.0).contains(lon) else {
            return
        }
        var updated = store.config
        updated.latitude = lat
        updated.longitude = lon
        if let elev = Int(elevInput.trimmingCharacters(in: .whitespaces)) {
            updated.elevationFeet = max(0, elev)
        }
        updated.locationLabel = "Custom"
        store.config = updated
    }
}
