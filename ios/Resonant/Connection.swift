import Foundation
import Security

/// The link inside the QR code that Settings › Devices › Add iPhone app shows:
/// resonant://pair?v=1&server=<address>&code=<one-time code>. Works once, for 10 minutes.
struct PairingLink: Equatable {
    let server: URL
    let code: String

    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "resonant", url.host?.lowercased() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard value("v") == "1",
              let address = value("server"), let server = URL(string: address),
              let scheme = server.scheme?.lowercased(), scheme == "https" || scheme == "http", server.host != nil,
              let code = value("code"), !code.isEmpty else { return nil }
        self.server = server
        self.code = code
    }

    init?(string: String) {
        guard let url = URL(string: string.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        self.init(url)
    }
}

/// The Resonant this iPhone is connected to. The key itself lives in the Keychain, not here.
struct SavedConnection: Codable, Equatable {
    var server: URL
    /// The device's id on the server (Settings › Devices lists it by this).
    var deviceId: String
    /// What the server calls this iPhone.
    var name: String
    /// The name of the machine the app connected to.
    var machine: String

    private static let defaultsKey = "connection"

    static func load() -> SavedConnection? {
        guard let data = UserDefaults.standard.data(forKey: defaultsKey) else { return nil }
        return try? JSONDecoder().decode(SavedConnection.self, from: data)
    }

    func save() {
        UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Self.defaultsKey)
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: defaultsKey)
    }
}

/// The device key, and what Bark needs (Settings/Alerts.swift), kept in the Keychain on this iPhone
/// only (never in a backup that leaves it).
enum Keychain {
    private static let service = "com.nekyialabs.resonant"
    static let deviceKey = "device-key"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func save(_ key: String, as account: String = deviceKey) {
        SecItemDelete(query(account) as CFDictionary)
        var item = query(account)
        item[kSecValueData as String] = Data(key.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    static func load(_ account: String = deviceKey) -> String? {
        var item = query(account)
        item[kSecReturnData as String] = true
        item[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(item as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func delete(_ account: String = deviceKey) {
        SecItemDelete(query(account) as CFDictionary)
    }
}
