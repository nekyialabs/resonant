import Foundation
import Observation
import UIKit

/// Everything the app knows about the Resonant it's connected to: the machines, their sessions,
/// and the live sockets. Without a connection it shows the connect screen; launched with
/// `-demo YES` it shows made-up content (the screenshots use that).
@MainActor
@Observable
final class AppModel {
    private(set) var connection: SavedConnection?
    private(set) var api: ResonantAPI?
    let demo: Bool

    var machines: [MachineInfo] = []
    /// Sessions by machine id.
    var sessions: [String: [SessionSummary]] = [:]
    /// Set while the server can't be reached and the saved copy is shown: when that copy was made.
    var offlineSince: Date?
    var loading = false

    var pairing = false
    var pairError: String?

    @ObservationIgnored private var sockets: [String: LiveSocket] = [:]
    /// Open conversations, by session id, so live events reach them.
    @ObservationIgnored private var listeners: [String: WeakConversation] = [:]

    var isConnected: Bool { demo || connection != nil }

    init() {
        demo = UserDefaults.standard.bool(forKey: "demo")
        if demo {
            machines = Demo.machines
            sessions = Demo.sessions
        } else if let saved = SavedConnection.load(), let key = Keychain.load() {
            connection = saved
            api = ResonantAPI(server: saved.server, key: key)
            machines = Cache.read([MachineInfo].self, "machines") ?? []
            for machine in machines {
                sessions[machine.id] = Cache.read([SessionSummary].self, "sessions-\(machine.id)") ?? []
            }
        }
    }

    // MARK: Connecting

    /// A resonant://pair link: from the in-app scanner, the Camera app, or pasted.
    func open(_ url: URL) {
        guard let link = PairingLink(url) else { return }
        Task { await pair(link) }
    }

    func pair(_ link: PairingLink) async {
        guard !pairing else { return }
        pairing = true
        pairError = nil
        defer { pairing = false }
        do {
            let paired = try await ResonantAPI.pair(link, name: UIDevice.current.name)
            Keychain.save(paired.key)
            let saved = SavedConnection(server: link.server, deviceId: paired.id, name: paired.name, machine: paired.machine)
            saved.save()
            stopSockets()
            Cache.clear()
            machines = []
            sessions = [:]
            connection = saved
            api = ResonantAPI(server: link.server, key: paired.key)
            await refresh()
        } catch {
            pairError = Self.say(error)
        }
    }

    /// Gives the key back to the server and forgets this Resonant.
    func disconnect() async {
        if let api { try? await api.post("/api/devices/forget") }
        forget()
    }

    private func forget() {
        stopSockets()
        Keychain.delete()
        SavedConnection.clear()
        Cache.clear()
        connection = nil
        api = nil
        machines = []
        sessions = [:]
        offlineSince = nil
    }

    // MARK: Machines and sessions

    func refresh() async {
        guard let api, !demo else { return }
        loading = true
        defer { loading = false }
        do {
            let found: MachinesAnswer = try await api.get("/api/machines")
            machines = found.machines
            Cache.write(found.machines, "machines")
            await withTaskGroup(of: (String, [SessionSummary]?).self) { group in
                for machine in found.machines where machine.online {
                    group.addTask { [api] in
                        let answer: SessionsAnswer? = try? await api.get(ResonantAPI.base(machine.id) + "/sessions")
                        return (machine.id, answer?.sessions)
                    }
                }
                for await (id, list) in group {
                    guard let list else { continue }
                    sessions[id] = list
                    Cache.write(list, "sessions-\(id)")
                }
            }
            offlineSince = nil
            startSockets()
        } catch let error as APIError where error.revoked {
            // Revoked in Settings › Devices: back to the connect screen.
            forget()
        } catch {
            offlineSince = Cache.date("machines") ?? Date()
        }
    }

    private func refresh(machine id: String) async {
        guard let api else { return }
        if let answer: SessionsAnswer = try? await api.get(ResonantAPI.base(id) + "/sessions") {
            sessions[id] = answer.sessions
            Cache.write(answer.sessions, "sessions-\(id)")
        }
    }

    // MARK: Pin and settle

    /// Pins a session to the top of the list, or unpins it; the list changes at once.
    func setPinned(_ session: SessionSummary, on machine: String, pinned: Bool) async {
        update(session, on: machine) { $0.pinnedAt = pinned ? Date().timeIntervalSince1970 * 1000 : nil }
        guard let api, !demo else { return }
        try? await api.post(ResonantAPI.base(machine) + "/sessions/\(session.sessionId)/pin", json: ["pinned": pinned])
        await refresh(machine: machine)
    }

    /// Settle: moves a session to the Settled list (Claude Code's own archive), or brings it back.
    func setSettled(_ session: SessionSummary, on machine: String, settled: Bool) async {
        update(session, on: machine) { $0.archived = settled }
        guard let api, !demo else { return }
        try? await api.post(ResonantAPI.base(machine) + "/sessions/\(session.sessionId)/archive", json: ["archived": settled])
        await refresh(machine: machine)
    }

    private func update(_ session: SessionSummary, on machine: String, _ change: (inout SessionSummary) -> Void) {
        guard let index = sessions[machine]?.firstIndex(where: { $0.sessionId == session.sessionId }) else { return }
        change(&sessions[machine]![index])
    }

    // MARK: Live

    private func startSockets() {
        guard let connection, let key = Keychain.load() else { return }
        for machine in machines where machine.online && sockets[machine.id] == nil {
            let socket = LiveSocket(server: connection.server, key: key, machine: machine.id)
            let id = machine.id
            socket.onOpen = { [weak self] in self?.resubscribe(machine: id) }
            socket.onMessage = { [weak self] data in self?.received(data, machine: id) }
            sockets[id] = socket
            socket.start()
        }
    }

    private func stopSockets() {
        for socket in sockets.values { socket.stop() }
        sockets = [:]
    }

    func socket(for machine: String) -> LiveSocket? {
        if sockets[machine] == nil { startSockets() }
        return sockets[machine]
    }

    func listen(_ conversation: ConversationModel) {
        listeners[conversation.ref.sessionId] = WeakConversation(conversation)
        socket(for: conversation.ref.machine)?.send(["type": "subscribe", "sessionId": conversation.ref.sessionId, "feed": 1])
    }

    func stopListening(_ conversation: ConversationModel) {
        let id = conversation.ref.sessionId
        guard listeners[id]?.value === conversation else { return }
        listeners[id] = nil
        sockets[conversation.ref.machine]?.send(["type": "unsubscribe", "sessionId": id])
    }

    private func resubscribe(machine: String) {
        for listener in listeners.values {
            guard let conversation = listener.value, conversation.ref.machine == machine else { continue }
            sockets[machine]?.send(["type": "subscribe", "sessionId": conversation.ref.sessionId, "feed": 1])
            Task { await conversation.load() }
        }
    }

    private struct Envelope: Decodable {
        let type: String
        let sessionId: String?
        let status: String?
    }

    private struct BackdropEvent: Decodable {
        let backdrop: Backdrop?
    }

    private func received(_ data: Data, machine: String) {
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data) else { return }
        switch envelope.type {
        case "sessions_changed":
            Task { await refresh(machine: machine) }
        case "status":
            guard let id = envelope.sessionId, let status = envelope.status else { return }
            if let index = sessions[machine]?.firstIndex(where: { $0.sessionId == id }) {
                sessions[machine]?[index].status = status
            }
            listeners[id]?.value?.status = status
        case "feed":
            guard let update = try? JSONDecoder().decode(FeedUpdate.self, from: data) else { return }
            listeners[update.sessionId]?.value?.apply(update)
        case "backdrop":
            guard let id = envelope.sessionId, let event = try? JSONDecoder().decode(BackdropEvent.self, from: data) else { return }
            listeners[id]?.value?.backdrop = event.backdrop
        default:
            break
        }
    }

    static func say(_ error: Error) -> String {
        if let error = error as? APIError { return error.message }
        if let error = error as? URLError {
            switch error.code {
            case .notConnectedToInternet: return "This iPhone is offline."
            case .cannotFindHost, .cannotConnectToHost, .timedOut:
                return "Couldn't reach your Resonant. Is the computer on, and Tailscale on on this iPhone?"
            default: return error.localizedDescription
            }
        }
        return error.localizedDescription
    }
}

private struct WeakConversation {
    weak var value: ConversationModel?
    init(_ value: ConversationModel) { self.value = value }
}

/// The saved copy the app shows while it can't reach the server: the machines, their sessions,
/// and the newest messages of conversations opened lately. Kept in the app's own Caches folder.
enum Cache {
    private static var folder: URL {
        let url = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "resonant", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private static func file(_ name: String) -> URL {
        let safe = name.map { $0.isLetter || $0.isNumber || $0 == "-" ? $0 : "_" }
        return folder.appending(path: String(safe) + ".json")
    }

    static func write<T: Encodable>(_ value: T, _ name: String) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        try? data.write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func read<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        guard let data = try? Data(contentsOf: file(name)) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    static func date(_ name: String) -> Date? {
        (try? FileManager.default.attributesOfItem(atPath: file(name).path))?[.modificationDate] as? Date
    }

    static func clear() {
        try? FileManager.default.removeItem(at: folder)
    }
}
