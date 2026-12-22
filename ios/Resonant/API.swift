import Foundation

struct APIError: LocalizedError {
    let message: String
    /// The server no longer knows this iPhone's key (revoked in Settings › Devices).
    var revoked = false
    /// The answer's HTTP status: 404 is a server that doesn't have this yet.
    var status = 0
    var errorDescription: String? { message }
}

/// Talks to one Resonant server with this iPhone's device key.
final class ResonantAPI {
    let server: URL
    private let key: String
    private let session: URLSession
    /// For what takes a while: a plugin update, an answer spoken aloud.
    private let patient: URLSession

    init(server: URL, key: String) {
        self.server = server
        self.key = key
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 20
        config.waitsForConnectivity = false
        session = URLSession(configuration: config)
        config.timeoutIntervalForRequest = 200
        patient = URLSession(configuration: config)
    }

    /// Where one machine's API is: "/api" for the one connected to, "/api/m/<id>" for a paired one.
    static func base(_ machine: String) -> String {
        machine == localMachine ? "/api" : "/api/m/" + (machine.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? machine)
    }

    static func address(_ server: URL, _ path: String) -> URL {
        var root = server.absoluteString
        while root.hasSuffix("/") { root.removeLast() }
        return URL(string: root + path)!
    }

    func url(_ path: String) -> URL { Self.address(server, path) }

    private func request(_ path: String, method: String = "GET", json: [String: Any]? = nil) -> URLRequest {
        var request = URLRequest(url: url(path))
        request.httpMethod = method
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        if let json {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: json)
        }
        return request
    }

    func data(_ path: String, method: String = "GET", json: [String: Any]? = nil, timeout: TimeInterval = 20) async throws -> Data {
        let (data, response) = try await (timeout > 20 ? patient : session).data(for: request(path, method: method, json: json))
        try Self.check(data, response)
        return data
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await data(path))
    }

    func post(_ path: String, json: [String: Any] = [:]) async throws {
        _ = try await data(path, method: "POST", json: json)
    }

    /// Sends a file's bytes as the body (a background picture).
    func upload(_ path: String, method: String = "PUT", body: Data, type: String) async throws -> Data {
        var request = request(path, method: method)
        request.setValue(type, forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 60
        let (data, response) = try await session.upload(for: request, from: body)
        try Self.check(data, response)
        return data
    }

    static func check(_ data: Data, _ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse, !(200 ..< 300).contains(http.statusCode) else { return }
        let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
        throw APIError(message: said ?? "Resonant answered \(http.statusCode)", revoked: http.statusCode == 401, status: http.statusCode)
    }

    struct Paired: Decodable {
        let id: String
        let key: String
        let name: String
        let machine: String
    }

    /// Trades the one-time code from the QR for this iPhone's own key.
    static func pair(_ link: PairingLink, name: String) async throws -> Paired {
        var request = URLRequest(url: address(link.server, "/api/devices/pair"))
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": link.code, "name": name])
        let (data, response) = try await URLSession.shared.data(for: request)
        try check(data, response)
        return try JSONDecoder().decode(Paired.self, from: data)
    }
}
