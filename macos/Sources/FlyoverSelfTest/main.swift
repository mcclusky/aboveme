import FlyoverCore
import Foundation

private struct FixtureDocument: Decodable {
    struct Meta: Decodable {
        struct Observer: Decodable {
            let latitude: Double
            let longitude: Double
            let elevationFeet: Int
        }
        struct DefaultConfig: Decodable {
            let radiusKm: Double
            let maxAltitudeFeet: Int
            let excludeGroundTraffic: Bool
            let maxSeenPosSeconds: Double
        }
        let observer: Observer
        let defaultConfig: DefaultConfig
    }

    struct Expected: Decodable {
        let includedHexOrder: [String]
        let excludedHexes: [String: String]
        let expectedTitles: [String: String]
        let expectedOperators: [String: String]
    }

    let _meta: Meta
    let payload: RawADSBPayload
    let expected: Expected
}

private struct Failure: Error, CustomStringConvertible {
    let description: String
}

private func expect(_ condition: Bool, _ message: String) throws {
    if !condition {
        throw Failure(description: message)
    }
}

private func repoRootURL() -> URL {
    URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // FlyoverSelfTest
        .deletingLastPathComponent() // Sources
        .deletingLastPathComponent() // macos
        .deletingLastPathComponent() // repo root
}

private func loadSharedFixture() throws -> FixtureDocument {
    let url = repoRootURL().appendingPathComponent("shared/fixtures/overhead_scenarios.json")
    let data = try Data(contentsOf: url)
    return try JSONDecoder().decode(FixtureDocument.self, from: data)
}

private func runTest(_ name: String, _ body: () throws -> Void) -> Bool {
    do {
        try body()
        print("  PASS: \(name)")
        return true
    } catch {
        print("  FAIL: \(name) -> \(error)")
        return false
    }
}

var allPassed = true

allPassed = runTest("Bundled datasets match shared/ exactly") {
    let root = repoRootURL()
    let resolver = try AircraftResolver()
    try expect(resolver.icaoTypes.count >= 150, "Expected >=150 ICAO types, got \(resolver.icaoTypes.count)")
    try expect(resolver.airlines.count >= 80, "Expected >=80 airlines, got \(resolver.airlines.count)")

    for filename in ["icao_types.json", "airlines.json"] {
        let sharedData = try Data(contentsOf: root.appendingPathComponent("shared/\(filename)"))
        let bundledData = try Data(
            contentsOf: root.appendingPathComponent("macos/Sources/FlyoverCore/Resources/\(filename)")
        )
        try expect(sharedData == bundledData, "macOS bundled \(filename) drifted from shared/\(filename)")
    }
} && allPassed

allPassed = runTest("Cross-platform fixture parity (filter, titles, operators, audibility order)") {
    let fixture = try loadSharedFixture()
    let config = FlyoverConfig(
        latitude: fixture._meta.observer.latitude,
        longitude: fixture._meta.observer.longitude,
        elevationFeet: fixture._meta.observer.elevationFeet,
        radiusKm: fixture._meta.defaultConfig.radiusKm,
        maxAltitudeFeet: fixture._meta.defaultConfig.maxAltitudeFeet,
        excludeGroundTraffic: fixture._meta.defaultConfig.excludeGroundTraffic,
        maxSeenPosSeconds: fixture._meta.defaultConfig.maxSeenPosSeconds
    )
    let engine = OverheadEngine(config: config, resolver: try AircraftResolver())
    let result = engine.evaluate(payload: fixture.payload, applyHysteresis: false)

    let actualOrder = result.active.map(\.hexId)
    try expect(
        actualOrder == fixture.expected.includedHexOrder,
        "Order mismatch: got \(actualOrder), expected \(fixture.expected.includedHexOrder)"
    )

    for (hex, expectedReason) in fixture.expected.excludedHexes {
        let actual = result.excluded[hex]?.rawValue ?? "nil"
        try expect(actual == expectedReason, "Exclusion mismatch for \(hex): got \(actual), expected \(expectedReason)")
    }

    let byHex = Dictionary(uniqueKeysWithValues: result.active.map { ($0.hexId, $0) })
    for (hex, title) in fixture.expected.expectedTitles {
        try expect(byHex[hex]?.displayTitle == title, "Title mismatch for \(hex): got \(byHex[hex]?.displayTitle ?? "nil"), expected \(title)")
    }
    for (hex, op) in fixture.expected.expectedOperators {
        try expect(byHex[hex]?.operatorName == op, "Operator mismatch for \(hex): got \(byHex[hex]?.operatorName ?? "nil"), expected \(op)")
    }

    try expect(byHex["ae0008"]?.isMilitary == true, "Expected ae0008 to be military")
    try expect(byHex["a10001"]?.isMilitary == false, "Expected a10001 not to be military")
} && allPassed

allPassed = runTest("Hysteresis holds across 1 missed poll and clears after 2 misses") {
    let fixture = try loadSharedFixture()
    let config = FlyoverConfig(
        latitude: fixture._meta.observer.latitude,
        longitude: fixture._meta.observer.longitude,
        elevationFeet: fixture._meta.observer.elevationFeet,
        radiusKm: fixture._meta.defaultConfig.radiusKm,
        maxAltitudeFeet: fixture._meta.defaultConfig.maxAltitudeFeet,
        excludeGroundTraffic: fixture._meta.defaultConfig.excludeGroundTraffic,
        maxSeenPosSeconds: fixture._meta.defaultConfig.maxSeenPosSeconds
    )
    let engine = OverheadEngine(config: config, resolver: try AircraftResolver())

    let poll1 = engine.evaluate(payload: fixture.payload, applyHysteresis: true)
    try expect(poll1.active.count == 5, "Poll 1 expected 5, got \(poll1.active.count)")

    let empty = RawADSBPayload(ac: [])
    let poll2 = engine.evaluate(payload: empty, applyHysteresis: true)
    try expect(poll2.active.count == 5, "Poll 2 should hold 5 aircraft, got \(poll2.active.count)")

    let poll3 = engine.evaluate(payload: empty, applyHysteresis: true)
    try expect(poll3.active.isEmpty, "Poll 3 should clear all aircraft, got \(poll3.active.count)")
} && allPassed

allPassed = runTest("Endpoint URLs, coordinate rounding, and formatting") {
    try expect(LiveADSBClient.roundCoordinate(33.4983, decimals: 2) == 33.50, "Lat rounding failed")
    try expect(LiveADSBClient.roundCoordinate(-117.0958, decimals: 2) == -117.10, "Lon rounding failed")

    let fiURL = LiveADSBClient.endpointURL(provider: .adsbFi, lat: 33.5, lon: -117.1, distanceNM: 4)
    try expect(fiURL?.absoluteString == "https://opendata.adsb.fi/api/v3/lat/33.5/lon/-117.1/dist/4", "adsb.fi URL mismatch")

    let lolURL = LiveADSBClient.endpointURL(provider: .adsbLol, lat: 33.5, lon: -117.1, distanceNM: 4)
    try expect(lolURL?.absoluteString == "https://api.adsb.lol/v2/point/33.5/-117.1/4", "adsb.lol URL mismatch")

    try expect(FlyoverFormatter.compassDirection(for: 315) == "NW", "Compass NW failed")
    try expect(FlyoverFormatter.altitudeWithTrend(1150, verticalRateFpm: -300, units: .imperial) == "1,150 ft ↘", "Altitude format failed")
} && allPassed

if !allPassed {
    fputs("FlyoverSelfTest FAILED\n", stderr)
    exit(1)
}
print("All FlyoverSelfTest checks passed!")
