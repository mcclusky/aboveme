import AppKit
import Combine
import CoreLocation
import FlyoverCore
import Foundation

@MainActor
final class FlyoverStore: NSObject, ObservableObject, CLLocationManagerDelegate {
    private static let configDefaultsKey = "com.flyover.config.v1"

    @Published var config: FlyoverConfig {
        didSet {
            saveConfig()
            engine.config = config
            if oldValue.latitude != config.latitude ||
                oldValue.longitude != config.longitude ||
                oldValue.radiusKm != config.radiusKm ||
                oldValue.maxAltitudeFeet != config.maxAltitudeFeet ||
                oldValue.excludeGroundTraffic != config.excludeGroundTraffic {
                engine.resetTracking()
                Task { await pollOnce() }
            }
            if oldValue.pollIntervalSeconds != config.pollIntervalSeconds {
                restartPollingLoop()
            }
        }
    }

    @Published private(set) var overheadAircraft: [OverheadAircraft] = []
    @Published private(set) var isPolling: Bool = false
    @Published var isPaused: Bool = false {
        didSet {
            if isPaused {
                pollTask?.cancel()
                pollTask = nil
            } else {
                restartPollingLoop()
            }
        }
    }
    @Published private(set) var isSystemAsleep: Bool = false
    @Published private(set) var lastUpdated: Date?
    @Published private(set) var activeProvider: ProviderType?
    @Published private(set) var statusError: String?
    @Published private(set) var locationStatusMessage: String?
    @Published var isPreviewingWidget: Bool = false

    private let resolver: AircraftResolver
    private let engine: OverheadEngine
    private let client: any ADSBProviderProtocol
    private var pollTask: Task<Void, Never>?
    private var workspaceCancellables: Set<AnyCancellable> = []
    private lazy var locationManager: CLLocationManager = {
        let manager = CLLocationManager()
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.delegate = self
        return manager
    }()

    override init() {
        let loadedConfig = Self.loadConfig()
        self.config = loadedConfig
        let loadedResolver = (try? AircraftResolver()) ?? AircraftResolver(icaoTypes: [:], airlines: [:])
        self.resolver = loadedResolver
        self.engine = OverheadEngine(config: loadedConfig, resolver: loadedResolver)
        self.client = LiveADSBClient()
        super.init()

        registerSleepWakeObservers()
        restartPollingLoop()
    }

    deinit {
        pollTask?.cancel()
    }

    var primaryAircraft: OverheadAircraft? {
        overheadAircraft.first
    }

    var shouldShowWidget: Bool {
        switch config.windowMode {
        case .desktopPinned:
            return true
        case .autoHideHUD:
            return !overheadAircraft.isEmpty || isPreviewingWidget
        }
    }

    static var previewAircraft: OverheadAircraft {
        OverheadAircraft(
            hexId: "a10001",
            displayTitle: "Airbus H135 Helicopter",
            category: .helicopter,
            isMilitary: false,
            callsign: "N135RM",
            registration: "N135RM",
            typeCode: "EC35",
            operatorName: "REACH Air Medical",
            route: nil,
            altitudeFeet: 1_150,
            verticalRateFpm: -320,
            groundSpeedKnots: 112,
            trackDegrees: 135,
            distanceMeters: 640,
            slantRangeMeters: 730,
            bearingDegrees: 315,
            audibilityScore: 370,
            isApproaching: true,
            squawk: "1200",
            seenPosSeconds: 1.0,
            lastSeen: Date()
        )
    }

    func checkNow() {
        Task {
            await pollOnce()
        }
    }

    func togglePause() {
        isPaused.toggle()
    }

    func togglePreviewWidget() {
        isPreviewingWidget.toggle()
    }

    func pollOnce() async {
        guard !isPolling else { return }
        isPolling = true
        defer { isPolling = false }

        do {
            let fetchResult = try await client.fetch(
                latitude: config.latitude,
                longitude: config.longitude,
                radiusKm: config.radiusKm,
                primaryProvider: config.primaryProvider,
                roundDecimals: config.roundDecimals
            )
            let evaluation = engine.evaluate(payload: fetchResult.payload, applyHysteresis: true)
            overheadAircraft = evaluation.active
            activeProvider = fetchResult.provider
            lastUpdated = Date()
            statusError = nil
        } catch {
            statusError = error.localizedDescription
        }
    }

    func detectCoreLocation() {
        locationStatusMessage = "Requesting Mac location…"
        locationManager.requestLocation()
    }

    func detectApproximateLocation() {
        locationStatusMessage = "Detecting approximate area…"
        Task {
            do {
                guard let url = URL(string: "https://ipinfo.io/json") else { return }
                var req = URLRequest(url: url)
                req.timeoutInterval = 6.0
                req.setValue("FlyoverApp/0.1", forHTTPHeaderField: "User-Agent")
                let (data, _) = try await URLSession.shared.data(for: req)
                let decoded = try JSONDecoder().decode(IPInfoResponse.self, from: data)
                let parts = decoded.loc.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
                guard parts.count == 2 else {
                    locationStatusMessage = "Could not parse coordinates."
                    return
                }
                let roundedLat = LiveADSBClient.roundCoordinate(parts[0], decimals: 2)
                let roundedLon = LiveADSBClient.roundCoordinate(parts[1], decimals: 2)
                var updated = config
                updated.latitude = roundedLat
                updated.longitude = roundedLon
                let cityParts = [decoded.city, decoded.region].compactMap { $0 }.filter { !$0.isEmpty }
                updated.locationLabel = cityParts.joined(separator: ", ")
                config = updated
                locationStatusMessage = updated.locationLabel.isEmpty
                    ? "Updated to \(roundedLat), \(roundedLon)"
                    : "Detected \(updated.locationLabel) (\(roundedLat), \(roundedLon))"
            } catch {
                locationStatusMessage = "Location lookup failed: \(error.localizedDescription)"
            }
        }
    }

    // MARK: - CLLocationManagerDelegate

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last else { return }
        let lat = LiveADSBClient.roundCoordinate(latest.coordinate.latitude, decimals: 3)
        let lon = LiveADSBClient.roundCoordinate(latest.coordinate.longitude, decimals: 3)
        let elevFeet = max(0, Int((latest.altitude / 0.3048).rounded()))
        Task { @MainActor in
            var updated = self.config
            updated.latitude = lat
            updated.longitude = lon
            updated.elevationFeet = elevFeet
            updated.locationLabel = "Current Mac Location"
            self.config = updated
            self.locationStatusMessage = "Updated via CoreLocation (\(lat), \(lon))"
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let message = error.localizedDescription
        Task { @MainActor in
            self.locationStatusMessage = "CoreLocation unavailable (\(message)). Use Detect Area or manual coordinates."
        }
    }

    // MARK: - Polling & Sleep/Wake

    private func restartPollingLoop() {
        pollTask?.cancel()
        guard !isPaused, !isSystemAsleep else { return }

        pollTask = Task { [weak self] in
            while let self, !Task.isCancelled {
                await self.pollOnce()
                let intervalSeconds = max(3, self.config.pollIntervalSeconds)
                try? await Task.sleep(for: .seconds(intervalSeconds))
            }
        }
    }

    private func registerSleepWakeObservers() {
        let wsCenter = NSWorkspace.shared.notificationCenter

        let sleepNames: [Notification.Name] = [
            NSWorkspace.willSleepNotification,
            NSWorkspace.screensDidSleepNotification
        ]
        for name in sleepNames {
            wsCenter.publisher(for: name)
                .receive(on: RunLoop.main)
                .sink { [weak self] _ in
                    guard let self else { return }
                    self.isSystemAsleep = true
                    self.pollTask?.cancel()
                    self.pollTask = nil
                }
                .store(in: &workspaceCancellables)
        }

        let wakeNames: [Notification.Name] = [
            NSWorkspace.didWakeNotification,
            NSWorkspace.screensDidWakeNotification
        ]
        for name in wakeNames {
            wsCenter.publisher(for: name)
                .receive(on: RunLoop.main)
                .sink { [weak self] _ in
                    guard let self else { return }
                    self.isSystemAsleep = false
                    if !self.isPaused {
                        self.restartPollingLoop()
                    }
                }
                .store(in: &workspaceCancellables)
        }
    }

    // MARK: - Persistence

    private static func loadConfig() -> FlyoverConfig {
        guard let data = UserDefaults.standard.data(forKey: configDefaultsKey),
              let decoded = try? JSONDecoder().decode(FlyoverConfig.self, from: data) else {
            return FlyoverConfig()
        }
        return decoded
    }

    private func saveConfig() {
        if let encoded = try? JSONEncoder().encode(config) {
            UserDefaults.standard.set(encoded, forKey: Self.configDefaultsKey)
        }
    }
}

private struct IPInfoResponse: Decodable {
    let city: String?
    let region: String?
    let loc: String
}
