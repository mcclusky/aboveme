import Foundation

public enum ExclusionReason: String, Equatable, Sendable {
    case missingPosition = "missing_position"
    case stalePosition = "stale_position"
    case onGround = "on_ground"
    case aboveMaxAltitude = "above_max_altitude"
    case outsideRadius = "outside_radius"
}

public struct EvaluationResult: Sendable {
    public let active: [OverheadAircraft]
    public let excluded: [String: ExclusionReason]
}

public final class OverheadEngine {
    private static let earthRadiusMeters = 6_371_000.0
    private static let feetToMeters = 0.3048

    private struct TrackedState {
        var aircraft: OverheadAircraft
        var missedPolls: Int
    }

    public var config: FlyoverConfig
    private let resolver: AircraftResolver
    private var tracked: [String: TrackedState] = [:]

    public init(config: FlyoverConfig, resolver: AircraftResolver) {
        self.config = config
        self.resolver = resolver
    }

    public func resetTracking() {
        tracked.removeAll()
    }

    public func evaluate(
        payload: RawADSBPayload,
        applyHysteresis: Bool = true,
        now: Date = Date()
    ) -> EvaluationResult {
        var excluded: [String: ExclusionReason] = [:]
        var currentByHex: [String: OverheadAircraft] = [:]

        for raw in payload.items {
            let hexId = (raw.hex ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !hexId.isEmpty else { continue }

            guard let lat = raw.lat, let lon = raw.lon else {
                excluded[hexId] = .missingPosition
                continue
            }

            let seenPos = raw.seenPos ?? raw.seen ?? 0.0
            if seenPos > config.maxSeenPosSeconds {
                excluded[hexId] = .stalePosition
                continue
            }

            let altFeet: Int?
            switch raw.altBaro {
            case .ground:
                if config.excludeGroundTraffic {
                    excluded[hexId] = .onGround
                    continue
                }
                altFeet = config.elevationFeet
            case .feet(let value):
                altFeet = value
            case nil:
                if let geom = raw.altGeom {
                    altFeet = Int(geom.rounded())
                } else {
                    altFeet = nil
                }
            }

            if let alt = altFeet {
                if config.excludeGroundTraffic && alt < config.elevationFeet + 150 {
                    excluded[hexId] = .onGround
                    continue
                }
                if config.maxAltitudeFeet > 0 && alt > config.maxAltitudeFeet {
                    excluded[hexId] = .aboveMaxAltitude
                    continue
                }
            }

            let horizM = Self.haversineMeters(
                lat1: config.latitude,
                lon1: config.longitude,
                lat2: lat,
                lon2: lon
            )
            let maxRadiusM = config.radiusKm * 1000.0
            let effectiveRadiusM = (applyHysteresis && tracked[hexId] != nil)
                ? maxRadiusM * config.hysteresisRadiusMultiplier
                : maxRadiusM

            if horizM > effectiveRadiusM {
                excluded[hexId] = .outsideRadius
                continue
            }

            let aglFeet = altFeet.map { max(0, $0 - config.elevationFeet) } ?? 3000
            let aglMeters = Double(aglFeet) * Self.feetToMeters
            let slantMeters = sqrt(horizM * horizM + aglMeters * aglMeters)

            let brgToAircraft = Self.bearingDegrees(
                lat1: config.latitude,
                lon1: config.longitude,
                lat2: lat,
                lon2: lon
            )
            let brgToObserver = (brgToAircraft + 180.0).truncatingRemainder(dividingBy: 360.0)

            let trackDeg = raw.track ?? raw.trueHeading
            let isApproaching: Bool
            if let track = trackDeg {
                isApproaching = Self.angularDiffDegrees(track, brgToObserver) <= 60.0
            } else {
                isApproaching = false
            }

            let callsignTrimmed = (raw.flight ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let callsign = callsignTrimmed.isEmpty ? nil : callsignTrimmed
            let regTrimmed = (raw.r ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let registration = regTrimmed.isEmpty ? nil : regTrimmed
            let typeTrimmed = (raw.t ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            let typeCode = typeTrimmed.isEmpty ? nil : typeTrimmed

            let resolved = resolver.resolveTypeAndCategory(raw: raw)
            let operatorName = resolver.resolveOperator(raw: raw, callsign: callsign)

            var score = slantMeters
            if resolved.category == .helicopter {
                score *= 0.70
            }
            if aglFeet < 3000 {
                score *= 0.80
            }
            if isApproaching {
                score *= 0.90
            }

            let vrateRaw = raw.baroRate ?? raw.geomRate
            let vrate = vrateRaw.map { Int($0.rounded()) }
            let gsKnots = raw.gs.map { Int($0.rounded()) }
            let squawkTrimmed = (raw.squawk ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let squawk = squawkTrimmed.isEmpty ? nil : squawkTrimmed

            let aircraft = OverheadAircraft(
                hexId: hexId,
                displayTitle: resolved.title,
                category: resolved.category,
                isMilitary: resolved.isMilitary,
                callsign: callsign,
                registration: registration,
                typeCode: typeCode,
                operatorName: operatorName,
                route: nil,
                altitudeFeet: altFeet,
                verticalRateFpm: vrate,
                groundSpeedKnots: gsKnots,
                trackDegrees: trackDeg,
                distanceMeters: horizM,
                slantRangeMeters: slantMeters,
                bearingDegrees: brgToAircraft,
                audibilityScore: score,
                isApproaching: isApproaching,
                squawk: squawk,
                seenPosSeconds: seenPos,
                lastSeen: now
            )
            currentByHex[hexId] = aircraft
        }

        let active: [OverheadAircraft]
        if applyHysteresis {
            var nextTracked: [String: TrackedState] = [:]
            for (hexId, ac) in currentByHex {
                nextTracked[hexId] = TrackedState(aircraft: ac, missedPolls: 0)
            }
            for (hexId, state) in tracked where currentByHex[hexId] == nil {
                if let reason = excluded[hexId],
                   reason == .outsideRadius || reason == .onGround || reason == .aboveMaxAltitude {
                    continue
                }
                let missed = state.missedPolls + 1
                if missed < config.hysteresisMissedPolls {
                    nextTracked[hexId] = TrackedState(aircraft: state.aircraft, missedPolls: missed)
                }
            }
            tracked = nextTracked
            active = tracked.values.map(\.aircraft)
        } else {
            active = Array(currentByHex.values)
        }

        let sorted = active.sorted { lhs, rhs in
            if lhs.audibilityScore != rhs.audibilityScore {
                return lhs.audibilityScore < rhs.audibilityScore
            }
            return lhs.hexId < rhs.hexId
        }
        return EvaluationResult(active: sorted, excluded: excluded)
    }

    public static func haversineMeters(
        lat1: Double,
        lon1: Double,
        lat2: Double,
        lon2: Double
    ) -> Double {
        let phi1 = lat1 * .pi / 180.0
        let phi2 = lat2 * .pi / 180.0
        let dPhi = (lat2 - lat1) * .pi / 180.0
        let dLambda = (lon2 - lon1) * .pi / 180.0

        let sinHalfPhi = sin(dPhi / 2.0)
        let sinHalfLambda = sin(dLambda / 2.0)
        let a = sinHalfPhi * sinHalfPhi + cos(phi1) * cos(phi2) * sinHalfLambda * sinHalfLambda
        return 2.0 * earthRadiusMeters * atan2(sqrt(a), sqrt(max(0.0, 1.0 - a)))
    }

    public static func bearingDegrees(
        lat1: Double,
        lon1: Double,
        lat2: Double,
        lon2: Double
    ) -> Double {
        let phi1 = lat1 * .pi / 180.0
        let phi2 = lat2 * .pi / 180.0
        let dLambda = (lon2 - lon1) * .pi / 180.0

        let y = sin(dLambda) * cos(phi2)
        let x = cos(phi1) * sin(phi2) - sin(phi1) * cos(phi2) * cos(dLambda)
        let deg = atan2(y, x) * 180.0 / .pi
        return (deg + 360.0).truncatingRemainder(dividingBy: 360.0)
    }

    public static func angularDiffDegrees(_ a: Double, _ b: Double) -> Double {
        let raw = (a - b + 180.0).truncatingRemainder(dividingBy: 360.0)
        let wrapped = raw < 0 ? raw + 360.0 : raw
        return abs(wrapped - 180.0)
    }
}
