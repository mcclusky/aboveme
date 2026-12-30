import Foundation

public enum AircraftCategory: String, Codable, Sendable, CaseIterable {
    case commercialJet
    case regionalTurboprop
    case businessJet
    case lightProp
    case helicopter
    case military
    case gliderOrBalloon
    case uav
    case unknown
}

public enum WindowMode: String, Codable, Sendable, CaseIterable, Identifiable {
    case desktopPinned
    case autoHideHUD

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .desktopPinned: return "Desktop Pinned"
        case .autoHideHUD: return "Auto-HUD"
        }
    }

    public var subtitle: String {
        switch self {
        case .desktopPinned: return "Always visible on desktop; subtle pill when clear"
        case .autoHideHUD: return "Hidden until an aircraft flies overhead"
        }
    }
}

public enum CardDensity: String, Codable, Sendable, CaseIterable, Identifiable {
    case minimal
    case standard
    case detailed

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .minimal: return "Minimal"
        case .standard: return "Standard"
        case .detailed: return "Detailed"
        }
    }
}

public enum UnitSystem: String, Codable, Sendable, CaseIterable, Identifiable {
    case imperial
    case metric

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .imperial: return "Imperial (mi / ft)"
        case .metric: return "Metric (km / m)"
        }
    }
}

public enum ProviderType: String, Codable, Sendable, CaseIterable, Identifiable {
    case adsbFi
    case adsbLol

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .adsbFi: return "adsb.fi"
        case .adsbLol: return "adsb.lol"
        }
    }
}

public struct FlyoverConfig: Codable, Equatable, Sendable {
    public var latitude: Double
    public var longitude: Double
    public var elevationFeet: Int
    public var locationLabel: String
    public var radiusKm: Double
    public var maxAltitudeFeet: Int // 0 = unlimited
    public var excludeGroundTraffic: Bool
    public var maxSeenPosSeconds: Double
    public var pollIntervalSeconds: Int
    public var hysteresisRadiusMultiplier: Double
    public var hysteresisMissedPolls: Int
    public var roundDecimals: Int
    public var windowMode: WindowMode
    public var cardDensity: CardDensity
    public var units: UnitSystem
    public var primaryProvider: ProviderType

    public init(
        latitude: Double = 33.50,
        longitude: Double = -117.10,
        elevationFeet: Int = 0,
        locationLabel: String = "",
        radiusKm: Double = 5.0,
        maxAltitudeFeet: Int = 15_000,
        excludeGroundTraffic: Bool = true,
        maxSeenPosSeconds: Double = 30.0,
        pollIntervalSeconds: Int = 10,
        hysteresisRadiusMultiplier: Double = 1.15,
        hysteresisMissedPolls: Int = 2,
        roundDecimals: Int = 2,
        windowMode: WindowMode = .desktopPinned,
        cardDensity: CardDensity = .standard,
        units: UnitSystem = .imperial,
        primaryProvider: ProviderType = .adsbFi
    ) {
        self.latitude = latitude
        self.longitude = longitude
        self.elevationFeet = elevationFeet
        self.locationLabel = locationLabel
        self.radiusKm = radiusKm
        self.maxAltitudeFeet = maxAltitudeFeet
        self.excludeGroundTraffic = excludeGroundTraffic
        self.maxSeenPosSeconds = maxSeenPosSeconds
        self.pollIntervalSeconds = pollIntervalSeconds
        self.hysteresisRadiusMultiplier = hysteresisRadiusMultiplier
        self.hysteresisMissedPolls = hysteresisMissedPolls
        self.roundDecimals = roundDecimals
        self.windowMode = windowMode
        self.cardDensity = cardDensity
        self.units = units
        self.primaryProvider = primaryProvider
    }
}

public enum BarometricAltitude: Codable, Equatable, Sendable {
    case ground
    case feet(Int)

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let intVal = try? container.decode(Int.self) {
            self = .feet(intVal)
        } else if let doubleVal = try? container.decode(Double.self) {
            self = .feet(Int(doubleVal.rounded()))
        } else if let strVal = try? container.decode(String.self) {
            if strVal.lowercased() == "ground" {
                self = .ground
            } else if let parsed = Double(strVal) {
                self = .feet(Int(parsed.rounded()))
            } else {
                throw DecodingError.dataCorruptedError(
                    in: container,
                    debugDescription: "Unrecognized alt_baro string: \(strVal)"
                )
            }
        } else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Invalid alt_baro value"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .ground:
            try container.encode("ground")
        case .feet(let value):
            try container.encode(value)
        }
    }
}

public struct RawADSBPayload: Codable, Sendable {
    public let now: Double?
    public let ac: [RawAircraft]?
    public let aircraft: [RawAircraft]?

    public var items: [RawAircraft] {
        ac ?? aircraft ?? []
    }

    public init(now: Double? = nil, ac: [RawAircraft]? = nil, aircraft: [RawAircraft]? = nil) {
        self.now = now
        self.ac = ac
        self.aircraft = aircraft
    }
}

public struct RawAircraft: Codable, Sendable {
    public let hex: String?
    public let flight: String?
    public let r: String?
    public let t: String?
    public let desc: String?
    public let ownOp: String?
    public let dbFlags: Int?
    public let category: String?
    public let altBaro: BarometricAltitude?
    public let altGeom: Double?
    public let gs: Double?
    public let track: Double?
    public let trueHeading: Double?
    public let baroRate: Double?
    public let geomRate: Double?
    public let squawk: String?
    public let lat: Double?
    public let lon: Double?
    public let seenPos: Double?
    public let seen: Double?

    enum CodingKeys: String, CodingKey {
        case hex, flight, r, t, desc, ownOp, dbFlags, category
        case altBaro = "alt_baro"
        case altGeom = "alt_geom"
        case gs, track
        case trueHeading = "true_heading"
        case baroRate = "baro_rate"
        case geomRate = "geom_rate"
        case squawk, lat, lon
        case seenPos = "seen_pos"
        case seen
    }
}

public struct OverheadAircraft: Identifiable, Equatable, Sendable {
    public var id: String { hexId }

    public let hexId: String
    public let displayTitle: String
    public let category: AircraftCategory
    public let isMilitary: Bool
    public let callsign: String?
    public let registration: String?
    public let typeCode: String?
    public let operatorName: String?
    public let route: String?
    public let altitudeFeet: Int?
    public let verticalRateFpm: Int?
    public let groundSpeedKnots: Int?
    public let trackDegrees: Double?
    public let distanceMeters: Double
    public let slantRangeMeters: Double
    public let bearingDegrees: Double
    public let audibilityScore: Double
    public let isApproaching: Bool
    public let squawk: String?
    public let seenPosSeconds: Double
    public let lastSeen: Date

    public init(
        hexId: String,
        displayTitle: String,
        category: AircraftCategory,
        isMilitary: Bool,
        callsign: String?,
        registration: String?,
        typeCode: String?,
        operatorName: String?,
        route: String?,
        altitudeFeet: Int?,
        verticalRateFpm: Int?,
        groundSpeedKnots: Int?,
        trackDegrees: Double?,
        distanceMeters: Double,
        slantRangeMeters: Double,
        bearingDegrees: Double,
        audibilityScore: Double,
        isApproaching: Bool,
        squawk: String?,
        seenPosSeconds: Double,
        lastSeen: Date = Date()
    ) {
        self.hexId = hexId
        self.displayTitle = displayTitle
        self.category = category
        self.isMilitary = isMilitary
        self.callsign = callsign
        self.registration = registration
        self.typeCode = typeCode
        self.operatorName = operatorName
        self.route = route
        self.altitudeFeet = altitudeFeet
        self.verticalRateFpm = verticalRateFpm
        self.groundSpeedKnots = groundSpeedKnots
        self.trackDegrees = trackDegrees
        self.distanceMeters = distanceMeters
        self.slantRangeMeters = slantRangeMeters
        self.bearingDegrees = bearingDegrees
        self.audibilityScore = audibilityScore
        self.isApproaching = isApproaching
        self.squawk = squawk
        self.seenPosSeconds = seenPosSeconds
        self.lastSeen = lastSeen
    }
}
