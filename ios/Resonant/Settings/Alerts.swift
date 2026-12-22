import Foundation
import Observation
import UIKit
import UserNotifications

/// A link to a chat, which an alert opens with a tap:
/// resonant://session?machine=<id>&id=<session id>.
struct ChatLink: Equatable {
    let machine: String
    let sessionId: String

    init(machine: String, sessionId: String) {
        self.machine = machine
        self.sessionId = sessionId
    }

    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "resonant", url.host?.lowercased() == "session",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let id = items.first(where: { $0.name == "id" })?.value, !id.isEmpty else { return nil }
        sessionId = id
        machine = items.first { $0.name == "machine" }?.value ?? localMachine
    }

    var url: URL {
        var parts = URLComponents()
        parts.scheme = "resonant"
        parts.host = "session"
        parts.queryItems = [URLQueryItem(name: "machine", value: machine), URLQueryItem(name: "id", value: sessionId)]
        return parts.url!
    }
}

/// How this iPhone hears from the agent while you're elsewhere (Settings › Alerts).
///
/// Apple gives push notifications to paid developer accounts only, so an app signed with a free
/// Apple ID can't have its own. Bark, a free App Store app, can: the server encrypts each alert
/// with a lock made here (server/bark.ts), Bark opens it on the iPhone, and a tap opens the chat
/// in this app. Without Bark there's the web app's own alerts, or banners while this app is open.
@MainActor
@Observable
final class Alerts {
    enum Way: String, CaseIterable, Identifiable {
        case bark, web, open
        var id: String { rawValue }
        var name: String {
            switch self {
            case .bark: "Bark"
            case .web: "Web app"
            case .open: "While open"
            }
        }
    }

    struct Prefs: Codable, Equatable {
        var approval = true
        var done = true
        var failed = true
        var quiet = Quiet()

        struct Quiet: Codable, Equatable {
            var on = false
            var from = "22:00"
            var to = "07:00"
        }

        var json: [String: Any] {
            ["approval": approval, "done": done, "failed": failed,
             "quiet": ["on": quiet.on, "from": quiet.from, "to": quiet.to] as [String: Any],
             "timeZone": TimeZone.current.identifier]
        }
    }

    /// What the server has for this iPhone.
    struct Target: Decodable {
        var on: Bool
        var server: String?
        var prefs: Prefs?
        var lastSentAt: Double?
        var error: String?
    }

    /// Bark's address and the lock, in the Keychain: connecting to another Resonant sets Bark up
    /// there without doing the steps again.
    private struct Secret: Codable {
        var address: String
        var lock: String
    }

    private(set) var way: Way
    private(set) var prefs: Prefs
    private(set) var target: Target?
    var error: String?
    private(set) var busy = false

    @ObservationIgnored weak var app: AppModel?
    @ObservationIgnored private var secret: Secret?
    @ObservationIgnored private var heartbeat: Task<Void, Never>?
    @ObservationIgnored private var asleep = false
    @ObservationIgnored private let banners = Banners()

    private static let keychain = "bark"

    init(demo: Bool) {
        let saved = UserDefaults.standard
        way = demo ? .bark : Way(rawValue: saved.string(forKey: "alerts.way") ?? "") ?? .web
        prefs = saved.data(forKey: "alerts.prefs").flatMap { try? JSONDecoder().decode(Prefs.self, from: $0) } ?? Prefs()
        if demo {
            target = Target(on: true, server: "api.day.app", prefs: nil, lastSentAt: Date().timeIntervalSince1970 * 1000 - 12 * 60_000)
        } else {
            secret = Keychain.load(Self.keychain).flatMap { try? JSONDecoder().decode(Secret.self, from: Data($0.utf8)) }
            // Set before the app finishes opening, or a tap that opened it is lost.
            banners.open = { [weak self] url in self?.app?.open(url) }
            UNUserNotificationCenter.current().delegate = banners
        }
    }

    /// Bark was set up on this iPhone once, so choosing it again needs no steps.
    var knowsBark: Bool { secret != nil }

    private var api: ResonantAPI? { app?.api }

    // MARK: Which way

    func choose(_ next: Way) async {
        guard next != way else { return }
        if app?.demo == true { way = next; return }
        busy = true
        defer { busy = false }
        error = nil
        do {
            switch next {
            case .bark:
                guard secret != nil else { return }
                try await register()
            case .web, .open:
                if way == .bark { try await stop() }
                if next == .open {
                    let allowed = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
                    if !allowed { error = "Notifications are off for Resonant. Switch them on in the iPhone's Settings › Notifications." }
                }
            }
            settle(next)
        } catch {
            self.error = say(error)
        }
    }

    private func settle(_ next: Way) {
        way = next
        UserDefaults.standard.set(next.rawValue, forKey: "alerts.way")
        look()
    }

    func setPrefs(_ edit: (inout Prefs) -> Void) {
        let before = prefs
        edit(&prefs)
        guard prefs != before else { return }
        keepPrefs()
        guard way == .bark, let api else { return }
        let json = prefs.json
        Task {
            do {
                target = try await send(api, "PATCH", ["prefs": json])
                error = nil
            } catch {
                prefs = before
                keepPrefs()
                self.error = say(error)
            }
        }
    }

    private func keepPrefs() {
        UserDefaults.standard.set(try? JSONEncoder().encode(prefs), forKey: "alerts.prefs")
    }

    /// Reads what the server has, and puts it right when the two disagree: a Resonant connected
    /// just now doesn't know this iPhone's Bark yet, and a setup left halfway shouldn't go on sending.
    func sync() async {
        guard let api else { return }
        do {
            var now: Target = try await read(api)
            if way == .bark, !now.on, secret != nil {
                try await register()
                return
            }
            if way != .bark, now.on { now = try await send(api, "DELETE") }
            target = now
            if now.on, let prefs = now.prefs {
                self.prefs = prefs
                keepPrefs()
            }
            error = nil
        } catch {
            // Only worth saying when Bark is what's meant to work.
            if way == .bark { self.error = say(error) }
        }
    }

    // MARK: Setting Bark up

    /// The address copied in Bark: "https://api.day.app/<key>".
    static func isBarkAddress(_ text: String) -> Bool {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https" || url.scheme == "http", url.host != nil else { return false }
        return url.pathComponents.contains { part in
            (16 ... 128).contains(part.count) && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
        }
    }

    /// Takes Bark's address: makes a lock for it, and gives both to the server.
    func take(address: String) async -> Bool {
        if app?.demo == true { return true }
        busy = true
        defer { busy = false }
        error = nil
        let clean = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.isBarkAddress(clean) else {
            error = "That isn't Bark's address. In Bark, tap the copy button and choose Copy Address and Key."
            return false
        }
        let before = secret
        // Doing the steps again keeps the lock Bark has, so stopping halfway breaks nothing.
        secret = Secret(address: clean, lock: before?.lock ?? Self.newLock())
        do {
            try await register()
            return true
        } catch {
            secret = before
            self.error = say(error)
            return false
        }
    }

    /// 16 letters and digits from the system's random source: an AES-128 key, the size Bark's
    /// Encryption Settings start on.
    private static func newLock() -> String {
        let letters = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
        var random = SystemRandomNumberGenerator()
        return String((0 ..< 16).map { _ in letters.randomElement(using: &random)! })
    }

    /// Puts the lock on the clipboard for Bark's Key box: this iPhone only, gone in ten minutes.
    func copyLock() {
        guard let secret else { return }
        UIPasteboard.general.setItems([["public.utf8-plain-text": secret.lock]],
                                      options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)])
    }

    func test() async -> Bool {
        guard let api else { return app?.demo == true }
        busy = true
        defer { busy = false }
        do {
            target = try await JSONDecoder().decode(Target.self, from: api.data("/api/bark/test", method: "POST", json: [:]))
            error = nil
            return true
        } catch {
            self.error = say(error)
            return false
        }
    }

    /// The test arrived and could be read.
    func finishSetup() { settle(.bark) }

    /// Closed before the end: nothing unreadable should keep arriving.
    func leaveSetup() async {
        guard way != .bark, app?.demo != true else { return }
        secret = nil
        Keychain.delete(Self.keychain)
        try? await stop()
    }

    private func register() async throws {
        guard let secret, let api else { return }
        target = try await send(api, "PUT", ["address": secret.address, "lock": secret.lock, "prefs": prefs.json])
        if let data = try? JSONEncoder().encode(secret) {
            Keychain.save(String(decoding: data, as: UTF8.self), as: Self.keychain)
        }
    }

    private func stop() async throws {
        guard let api else { return }
        target = try await send(api, "DELETE")
    }

    private func read(_ api: ResonantAPI) async throws -> Target {
        try await api.get("/api/bark")
    }

    private func send(_ api: ResonantAPI, _ method: String, _ json: [String: Any]? = nil) async throws -> Target {
        try JSONDecoder().decode(Target.self, from: try await api.data("/api/bark", method: method, json: json))
    }

    private func say(_ error: Error) -> String {
        if let error = error as? APIError, error.status == 404, error.message.hasPrefix("Resonant answered") || error.message.localizedCaseInsensitiveContains("not found") {
            return "Your Resonant is older than Bark alerts. Update it on your computer, then try again."
        }
        return AppModel.say(error)
    }

    // MARK: The chat on screen

    /// Which chat you're looking at: no alert comes for that one.
    @ObservationIgnored var onScreen: ChatLink? {
        didSet { if onScreen != oldValue { look() } }
    }

    /// Tells the server which chat is on screen, again every so often while it stays there.
    private func look() {
        heartbeat?.cancel()
        heartbeat = nil
        guard way == .bark, !asleep, let api else { return }
        let chat = onScreen
        heartbeat = Task {
            repeat {
                try? await api.post("/api/bark/looking", json: chat.map { ["machine": $0.machine, "sessionId": $0.sessionId] } ?? [:])
                try? await Task.sleep(for: .seconds(25))
            } while chat != nil && !Task.isCancelled
        }
    }

    /// Off the screen: said at once, so the reply you're waiting for does reach you.
    func rest() {
        asleep = true
        heartbeat?.cancel()
        heartbeat = nil
        guard way == .bark, onScreen != nil, let api else { return }
        let time = UIApplication.shared.beginBackgroundTask()
        Task {
            try? await api.post("/api/bark/looking")
            UIApplication.shared.endBackgroundTask(time)
        }
    }

    func wake() {
        asleep = false
        if onScreen != nil { look() }
    }

    // MARK: Banners while the app is open

    /// A session's state changed, on any machine.
    func heard(_ chat: ChatLink, title: String, agent: String, from before: String?, to now: String) {
        guard way == .open, before != now, chat != onScreen || asleep else { return }
        if now == "waiting", prefs.approval {
            banner(chat, title: "\(agent) needs an answer", body: title)
        } else if now == "idle", before == "running", prefs.done {
            banner(chat, title: "\(agent) replied", body: title)
        }
    }

    private func banner(_ chat: ChatLink, title: String, body: String) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.userInfo = ["link": chat.url.absoluteString]
        if !isQuiet() { content.sound = .default }
        let request = UNNotificationRequest(identifier: chat.machine + "/" + chat.sessionId, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request)
    }

    private func isQuiet(_ now: Date = Date()) -> Bool {
        guard prefs.quiet.on else { return false }
        let parts = Calendar.current.dateComponents([.hour, .minute], from: now)
        let time = String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
        let (from, to) = (prefs.quiet.from, prefs.quiet.to)
        return from <= to ? time >= from && time < to : time >= from || time < to
    }
}

/// Shows this app's own banners while it's open, and opens the chat when one is tapped.
private final class Banners: NSObject, UNUserNotificationCenterDelegate {
    @MainActor var open: ((URL) -> Void)?

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let link = response.notification.request.content.userInfo["link"] as? String
        Task { @MainActor in
            if let url = link.flatMap(URL.init(string:)) { self.open?(url) }
            completionHandler()
        }
    }
}
