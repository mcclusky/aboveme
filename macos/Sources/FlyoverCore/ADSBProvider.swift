import Foundation

public struct ADSBFetchResult: Sendable {
    public let payload: RawADSBPayload
    public let provider: ProviderType
}

public enum ADSBClientError: Error, LocalizedError, Sendable {
    case rateLimited(retryAfterSeconds: TimeInterval)
    case httpError(statusCode: Int, provider: ProviderType)
    case allProvidersFailed(String)

    public var errorDescription: String? {
        switch self {
        case .rateLimited(let seconds):
            return "Rate limited — retrying in \(Int(seconds))s"
        case .httpError(let code, let provider):
            return "\(provider.displayName) returned HTTP \(code)"
        case .allProvidersFailed(let detail):
            return "Unable to reach ADS-B feeds (\(detail))"
        }
    }
}

public protocol ADSBProviderProtocol: Sendable {
    func fetch(
        latitude: Double,
        longitude: Double,
        radiusKm: Double,
        primaryProvider: ProviderType,
        roundDecimals: Int
    ) async throws -> ADSBFetchResult
}

public actor LiveADSBClient: ADSBProviderProtocol {
    private static let kmPerNM = 1.852
    private static let userAgent = "FlyoverApp/0.1 (personal desktop widget)"

    private let session: URLSession
    private var backoffUntil: [ProviderType: Date] = [:]
    private var consecutiveFailures: [ProviderType: Int] = [:]

    public init(session: URLSession? = nil) {
        if let session {
            self.session = session
        } else {
            let cfg = URLSessionConfiguration.ephemeral
            cfg.timeoutIntervalForRequest = 8.0
            cfg.timeoutIntervalForResource = 12.0
            self.session = URLSession(configuration: cfg)
        }
    }

    public func fetch(
        latitude: Double,
        longitude: Double,
        radiusKm: Double,
        primaryProvider: ProviderType,
        roundDecimals: Int
    ) async throws -> ADSBFetchResult {
        let providers: [ProviderType] = primaryProvider == .adsbFi
            ? [.adsbFi, .adsbLol]
            : [.adsbLol, .adsbFi]

        let qLat = Self.roundCoordinate(latitude, decimals: roundDecimals)
        let qLon = Self.roundCoordinate(longitude, decimals: roundDecimals)
        let bufferKm = roundDecimals <= 2 ? 1.5 : 0.5
        let queryNM = max(1, Int(ceil((radiusKm + bufferKm) / Self.kmPerNM)))

        var lastErrorDescription = "no providers available"
        let now = Date()

        for provider in providers {
            if let until = backoffUntil[provider], until > now {
                let remaining = Int(until.timeIntervalSince(now).rounded(.up))
                lastErrorDescription = "\(provider.displayName) cooling down (\(remaining)s)"
                continue
            }

            guard let url = Self.endpointURL(
                provider: provider,
                lat: qLat,
                lon: qLon,
                distanceNM: queryNM
            ) else { continue }

            var request = URLRequest(url: url)
            request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
            request.setValue("application/json", forHTTPHeaderField: "Accept")

            do {
                let (data, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse else {
                    lastErrorDescription = "\(provider.displayName) invalid response"
                    continue
                }

                if http.statusCode == 429 {
                    let retryHeader = http.value(forHTTPHeaderField: "Retry-After")
                    let failures = (consecutiveFailures[provider] ?? 0) + 1
                    consecutiveFailures[provider] = failures
                    let fallbackWait = min(300.0, pow(2.0, Double(failures)) * 10.0)
                    let retryAfter = retryHeader.flatMap(TimeInterval.init) ?? fallbackWait
                    backoffUntil[provider] = Date().addingTimeInterval(min(300.0, max(5.0, retryAfter)))
                    lastErrorDescription = "\(provider.displayName) rate limited (429)"
                    continue
                }

                guard (200..<300).contains(http.statusCode) else {
                    let failures = (consecutiveFailures[provider] ?? 0) + 1
                    consecutiveFailures[provider] = failures
                    backoffUntil[provider] = Date().addingTimeInterval(min(120.0, Double(failures) * 10.0))
                    lastErrorDescription = "\(provider.displayName) HTTP \(http.statusCode)"
                    continue
                }

                let payload = try JSONDecoder().decode(RawADSBPayload.self, from: data)
                consecutiveFailures[provider] = 0
                backoffUntil[provider] = nil
                return ADSBFetchResult(payload: payload, provider: provider)
            } catch {
                let failures = (consecutiveFailures[provider] ?? 0) + 1
                consecutiveFailures[provider] = failures
                lastErrorDescription = "\(provider.displayName): \(error.localizedDescription)"
                continue
            }
        }

        throw ADSBClientError.allProvidersFailed(lastErrorDescription)
    }

    public static func roundCoordinate(_ value: Double, decimals: Int) -> Double {
        let factor = pow(10.0, Double(max(0, decimals)))
        return (value * factor).rounded() / factor
    }

    public static func endpointURL(
        provider: ProviderType,
        lat: Double,
        lon: Double,
        distanceNM: Int
    ) -> URL? {
        switch provider {
        case .adsbFi:
            return URL(string: "https://opendata.adsb.fi/api/v3/lat/\(lat)/lon/\(lon)/dist/\(distanceNM)")
        case .adsbLol:
            return URL(string: "https://api.adsb.lol/v2/point/\(lat)/\(lon)/\(distanceNM)")
        }
    }
}
