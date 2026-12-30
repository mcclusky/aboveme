import Foundation

public enum FlyoverFormatter {
    private static let feetToMeters = 0.3048
    private static let milesPerMeter = 0.000621371
    private static let kmPerNM = 1.852
    private static let compassLabels = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]

    public static func compassDirection(for degrees: Double) -> String {
        let normalized = (degrees + 22.5).truncatingRemainder(dividingBy: 360.0)
        let positive = normalized < 0 ? normalized + 360.0 : normalized
        let index = Int(positive / 45.0) % compassLabels.count
        return compassLabels[index]
    }

    public static func altitude(_ altitudeFeet: Int?, units: UnitSystem) -> String {
        guard let feet = altitudeFeet else { return "Alt unknown" }
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        switch units {
        case .imperial:
            let formatted = formatter.string(from: NSNumber(value: feet)) ?? "\(feet)"
            return "\(formatted) ft"
        case .metric:
            let meters = Int((Double(feet) * feetToMeters).rounded())
            let formatted = formatter.string(from: NSNumber(value: meters)) ?? "\(meters)"
            return "\(formatted) m"
        }
    }

    public static func verticalTrendArrow(_ verticalRateFpm: Int?) -> String {
        guard let rate = verticalRateFpm else { return "" }
        if rate >= 250 { return " ↗" }
        if rate <= -250 { return " ↘" }
        return ""
    }

    public static func altitudeWithTrend(_ altitudeFeet: Int?, verticalRateFpm: Int?, units: UnitSystem) -> String {
        "\(altitude(altitudeFeet, units: units))\(verticalTrendArrow(verticalRateFpm))"
    }

    public static func distance(_ meters: Double, units: UnitSystem) -> String {
        switch units {
        case .imperial:
            return String(format: "%.1f mi", meters * milesPerMeter)
        case .metric:
            return String(format: "%.1f km", meters / 1000.0)
        }
    }

    public static func distanceWithBearing(_ meters: Double, bearingDegrees: Double, units: UnitSystem) -> String {
        "\(distance(meters, units: units)) \(compassDirection(for: bearingDegrees))"
    }

    public static func speed(_ knots: Int?, units: UnitSystem) -> String? {
        guard let kt = knots else { return nil }
        switch units {
        case .imperial:
            return "\(kt) kt"
        case .metric:
            let kmh = Int((Double(kt) * kmPerNM).rounded())
            return "\(kmh) km/h"
        }
    }
}
