import Foundation

public struct AircraftTypeEntry: Codable, Sendable {
    public let name: String
    public let category: AircraftCategory
    public let military: Bool?
}

private struct ICAOTypesFile: Codable {
    let types: [String: AircraftTypeEntry]
}

private struct AirlinesFile: Codable {
    let airlines: [String: String]
}

public final class AircraftResolver: Sendable {
    public let icaoTypes: [String: AircraftTypeEntry]
    public let airlines: [String: String]

    private static let emitterFallbacks: [String: (String, AircraftCategory)] = [
        "A1": ("Light Airplane", .lightProp),
        "A2": ("Small Commercial / Regional Plane", .regionalTurboprop),
        "A3": ("Commercial Jet", .commercialJet),
        "A4": ("Large Commercial Jet", .commercialJet),
        "A5": ("Heavy Commercial Jet", .commercialJet),
        "A6": ("High-Performance Jet", .military),
        "A7": ("Helicopter", .helicopter),
        "B1": ("Glider / Sailplane", .gliderOrBalloon),
        "B2": ("Balloon / Airship", .gliderOrBalloon),
        "B3": ("Skydiver / Parachutist", .gliderOrBalloon),
        "B4": ("Ultralight Aircraft", .lightProp),
        "B6": ("Drone / UAV", .uav),
        "B7": ("Space Vehicle", .unknown)
    ]

    private static let keepUpperTokens: Set<String> = [
        "REACH", "LAPD", "NYPD", "USAF", "USN", "USCG", "USMC", "NASA", "NOAA",
        "FBI", "DHS", "CBP", "CHP", "EMS", "VIP", "KLM", "UPS",
        "DHL", "JSX", "MD", "RV", "SR", "PA", "EC", "AS", "AW", "UH", "MH",
        "CH", "AH", "KC", "HC", "RQ", "MQ", "FA", "BA", "CRJ", "ERJ", "ATR",
        "TBM", "PC", "CJ", "XL", "XLS", "MAX", "ER", "LR", "II", "III", "IV"
    ]

    private static let legalSuffixes: Set<String> = [
        "INC", "INC.", "LLC", "LLC.", "L.L.C.", "CORP", "CORP.", "CORPORATION",
        "LTD", "LTD.", "CO", "CO.", "PLC", "LP", "TRUSTEE"
    ]

    public init(bundle: Bundle? = nil) throws {
        let resolvedBundle = bundle ?? Self.defaultResourceBundle()
        guard let typesURL = resolvedBundle.url(forResource: "icao_types", withExtension: "json"),
              let airlinesURL = resolvedBundle.url(forResource: "airlines", withExtension: "json") else {
            throw CocoaError(.fileNoSuchFile)
        }
        let decoder = JSONDecoder()
        let typesData = try Data(contentsOf: typesURL)
        let airlinesData = try Data(contentsOf: airlinesURL)
        self.icaoTypes = try decoder.decode(ICAOTypesFile.self, from: typesData).types
        self.airlines = try decoder.decode(AirlinesFile.self, from: airlinesData).airlines
    }

    private static func defaultResourceBundle() -> Bundle {
        if let resURL = Bundle.main.resourceURL?
            .appendingPathComponent("Flyover_FlyoverCore.bundle"),
           let appBundle = Bundle(url: resURL) {
            return appBundle
        }
        return .module
    }

    public init(icaoTypes: [String: AircraftTypeEntry], airlines: [String: String]) {
        self.icaoTypes = icaoTypes
        self.airlines = airlines
    }

    public func resolveTypeAndCategory(
        raw: RawAircraft
    ) -> (title: String, category: AircraftCategory, isMilitary: Bool) {
        let typeCode = (raw.t ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let emitter = (raw.category ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let desc = (raw.desc ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let dbFlags = raw.dbFlags ?? 0
        var isMilitary = (dbFlags & 1) != 0

        if !typeCode.isEmpty, let entry = icaoTypes[typeCode] {
            isMilitary = isMilitary || (entry.military ?? false)
            return (entry.name, entry.category, isMilitary)
        }

        let fallback = Self.emitterFallbacks[emitter] ?? ("Unidentified Aircraft", .unknown)
        var category = fallback.1
        if isMilitary && category != .helicopter && category != .uav {
            category = .military
        }

        if !desc.isEmpty {
            var cleaned = Self.cleanHumanText(desc, stripLegalSuffix: false)
            if category == .helicopter && !cleaned.lowercased().contains("helicopter") {
                cleaned += " Helicopter"
            }
            return (cleaned, category, isMilitary)
        }

        return (fallback.0, category, isMilitary)
    }

    public func resolveOperator(raw: RawAircraft, callsign: String?) -> String? {
        if let cs = callsign, cs.count >= 4 {
            let chars = Array(cs.uppercased())
            let prefix3 = String(chars[0..<3])
            if prefix3.allSatisfy({ $0.isASCII && $0.isLetter }),
               chars[3].isNumber,
               let airline = airlines[prefix3] {
                return airline
            }
            let prefix4 = String(chars[0..<4])
            if let airline = airlines[prefix4] {
                return airline
            }
        }

        let ownOp = (raw.ownOp ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let upper = ownOp.uppercased()
        if !ownOp.isEmpty && upper != "PRIVATE" && upper != "PRIVATE OWNER" && upper != "UNKNOWN" {
            let cleaned = Self.cleanHumanText(ownOp, stripLegalSuffix: true)
            if !cleaned.isEmpty {
                return cleaned
            }
        }
        return nil
    }

    public static func cleanHumanText(_ raw: String, stripLegalSuffix: Bool) -> String {
        var words = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)

        if stripLegalSuffix {
            while let last = words.last {
                let normalizedLast = last.trimmingCharacters(in: CharacterSet(charactersIn: ",")).uppercased()
                if legalSuffixes.contains(normalizedLast) {
                    words.removeLast()
                } else {
                    break
                }
            }
            if let last = words.last {
                words[words.count - 1] = last.trimmingCharacters(in: CharacterSet(charactersIn: ","))
            }
        }

        let joined = words.joined(separator: " ")
        guard !joined.isEmpty else { return "" }

        let letters = joined.filter { $0.isLetter }
        if !letters.isEmpty {
            let upperCount = letters.filter { $0.isUppercase }.count
            if Double(upperCount) / Double(letters.count) > 0.7 {
                return words.map { normalizeToken($0) }.joined(separator: " ")
            }
        }
        return joined
    }

    private static func normalizeToken(_ token: String) -> String {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return trimmed }
        let upper = trimmed.uppercased()

        if trimmed.contains(where: { $0.isNumber }) {
            return upper
        }
        if keepUpperTokens.contains(upper) {
            return upper
        }
        if let quoteIdx = trimmed.firstIndex(of: "'") {
            let left = String(trimmed[..<quoteIdx])
            let right = String(trimmed[trimmed.index(after: quoteIdx)...])
            return capitalizeWord(left) + "'" + right.lowercased()
        }
        if trimmed.contains("-") {
            return trimmed.split(separator: "-", omittingEmptySubsequences: false)
                .map { normalizeToken(String($0)) }
                .joined(separator: "-")
        }
        return capitalizeWord(trimmed)
    }

    private static func capitalizeWord(_ word: String) -> String {
        guard let first = word.first else { return word }
        return String(first).uppercased() + word.dropFirst().lowercased()
    }
}
