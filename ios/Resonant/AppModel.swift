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

    /// The models each machine offers, fetched once when a picker needs them.
    var models: [String: ModelList] = [:]
    /// A session to open now (a new one that just started, or one a fork moved to).
    var openRequest: SessionRef?
    /// Counts up each time a machine says Home, Command or Keep changed, so those pages read again.
    var homeChanges = 0
    /// The tab on screen.
    var place: Place
    /// How this iPhone hears from the agent while you're elsewhere.
    let alerts: Alerts
    /// The session to open comes from an alert, so it goes in place of whatever chat was open.
    @ObservationIgnored var fromAlert = false
    /// A new session being started: why it didn't, when it didn't.
    var startError: String?
    var starting = false

    @ObservationIgnored private var sockets: [String: LiveSocket] = [:]
    /// Messages sent and not yet taken by their machine, by their cid: sent again when the
    /// socket comes back, so a dropped connection can't lose one.
    @ObservationIgnored private var outbox: [String: (machine: String, message: [String: Any])] = [:]
    @ObservationIgnored private var starts: [String: (machine: String, title: String)] = [:]
    /// Conversations opened lately, the newest last, kept so going back to one shows it at once.
    @ObservationIgnored private var recent: [ConversationModel] = []
    @ObservationIgnored private var modelsRead: Set<String> = []
    @ObservationIgnored private var refreshing: Task<Void, Never>?
    @ObservationIgnored private var refreshingSoon: [String: Task<Void, Never>] = [:]
    /// The conversations on screen, by session id, so live events reach them.
    @ObservationIgnored private var listeners: [String: WeakConversation] = [:]

    var isConnected: Bool { demo || connection != nil }

    init() {
        demo = UserDefaults.standard.bool(forKey: "demo")
        // `-place home` when launched picks the first place (the screenshot script uses it).
        place = Place(rawValue: UserDefaults.standard.string(forKey: "place") ?? "") ?? .sessions
        alerts = Alerts(demo: demo)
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
        alerts.app = self
    }

    // MARK: Connecting

    /// A resonant:// link: `pair` from the in-app scanner, the Camera app, or pasted; `session`
    /// from an alert that was tapped, which opens that chat from wherever the app was.
    func open(_ url: URL) {
        if let chat = ChatLink(url) {
            guard isConnected else { return }
            place = .sessions
            guard alerts.onScreen != chat else { return }
            let title = sessions[chat.machine]?.first { $0.sessionId == chat.sessionId }?.title
            fromAlert = true
            openRequest = SessionRef(machine: chat.machine, sessionId: chat.sessionId, title: title ?? "")
        } else if let link = PairingLink(url) {
            Task { await pair(link) }
        }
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
            for conversation in recent { conversation.forget() }
            recent = []
            listeners = [:]
            outbox = [:]
            Cache.clear()
            machines = []
            sessions = [:]
            connection = saved
            api = ResonantAPI(server: link.server, key: paired.key)
            await refresh()
            await alerts.sync()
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
        for conversation in recent { conversation.forget() }
        recent = []
        listeners = [:]
        outbox = [:]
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

    /// Back on screen: the sockets may have died while the iPhone slept, so they're checked now
    /// instead of when their next try comes round.
    func wake() async {
        for socket in sockets.values { socket.wake() }
        alerts.wake()
        await refresh()
    }

    /// Leaving the screen: the iPhone may close the app without another word.
    func rest() {
        for conversation in recent { conversation.saveUnsent() }
        alerts.rest()
    }

    /// The machines and their sessions. Asked twice at once, it's read once.
    func refresh() async {
        if let refreshing { return await refreshing.value }
        let task = Task { await readAll() }
        refreshing = task
        await task.value
        refreshing = nil
    }

    private func readAll() async {
        guard let api, !demo else { return }
        loading = true
        defer { loading = false }
        do {
            let found: MachinesAnswer
            do {
                found = try await api.get("/api/machines")
            } catch let error as URLError where error.code != .timedOut {
                // The network is often a moment late when the app comes back: once more before "Offline".
                try await Task.sleep(for: .seconds(1.5))
                found = try await api.get("/api/machines")
            }
            if machines != found.machines { machines = found.machines }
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
                    took(list, machine: id)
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
            took(answer.sessions, machine: id)
        }
    }

    /// The list is only drawn again when something in it changed.
    private func took(_ list: [SessionSummary], machine id: String) {
        guard sessions[id] != list else { return }
        sessions[id] = list
        Cache.write(list, "sessions-\(id)")
    }

    /// A working session says "something changed" many times a minute: read the list once for a burst.
    private func refreshSoon(machine id: String) {
        guard refreshingSoon[id] == nil else { return }
        refreshingSoon[id] = Task {
            try? await Task.sleep(for: .milliseconds(400))
            refreshingSoon[id] = nil
            await refresh(machine: id)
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

    /// A new name for a session (as the sidebar's rename does on the web page).
    func rename(_ sessionId: String, on machine: String, to title: String) async {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, let index = sessions[machine]?.firstIndex(where: { $0.sessionId == sessionId }) else { return }
        sessions[machine]?[index].title = clean
        guard let api, !demo else { return }
        try? await api.post(ResonantAPI.base(machine) + "/sessions/\(sessionId)/title", json: ["title": clean])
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

    /// The conversation of a session: the one opened before when it's still here.
    func conversation(_ ref: SessionRef) -> ConversationModel {
        if let index = recent.firstIndex(where: { $0.ref.machine == ref.machine && $0.ref.sessionId == ref.sessionId }) {
            let found = recent.remove(at: index)
            recent.append(found)
            return found
        }
        let new = ConversationModel(ref: ref, app: self)
        recent.append(new)
        // One with a message on its way or files picked stays until that's done.
        if recent.count > 8, let index = recent.dropLast().firstIndex(where: { listeners[$0.ref.sessionId] == nil && $0.outgoing.isEmpty && $0.attachments.isEmpty }) {
            recent.remove(at: index)
        }
        return new
    }

    /// A conversation that's on screen or was lately: a message sent from it may still be on its way.
    private func known(_ sessionId: String) -> ConversationModel? {
        listeners[sessionId]?.value ?? recent.last { $0.ref.sessionId == sessionId }
    }

    /// Whether a message still waits for its machine to take it.
    func isWaiting(_ cid: String) -> Bool { outbox[cid] != nil }

    func listen(_ conversation: ConversationModel) {
        listeners[conversation.ref.sessionId] = WeakConversation(conversation)
        alerts.onScreen = ChatLink(machine: conversation.ref.machine, sessionId: conversation.ref.sessionId)
        conversation.willSubscribe()
        socket(for: conversation.ref.machine)?.send(["type": "subscribe", "sessionId": conversation.ref.sessionId, "feed": 1])
    }

    func stopListening(_ conversation: ConversationModel) {
        let id = conversation.ref.sessionId
        if alerts.onScreen == ChatLink(machine: conversation.ref.machine, sessionId: id) { alerts.onScreen = nil }
        guard listeners[id]?.value === conversation else { return }
        listeners[id] = nil
        sockets[conversation.ref.machine]?.send(["type": "unsubscribe", "sessionId": id])
    }

    func sendDurable(_ message: [String: Any], cid: String, machine: String) {
        outbox[cid] = (machine, message)
        socket(for: machine)?.send(message)
    }

    func dropFromOutbox(_ cid: String) {
        outbox[cid] = nil
    }

    func loadModels(_ machine: String) async {
        guard !modelsRead.contains(machine) else { return }
        if demo {
            models[machine] = Demo.models
            return
        }
        // The names from last time first, so the menu under the message box has its size at once.
        if models[machine] == nil, let saved = Cache.read(ModelList.self, "models-\(machine)") { models[machine] = saved }
        guard let api, let list: ModelList = try? await api.get(ResonantAPI.base(machine) + "/models") else { return }
        modelsRead.insert(machine)
        models[machine] = list
        Cache.write(list, "models-\(machine)")
    }

    // MARK: New sessions

    /// Starts a new session in a folder with its first message; it opens once the machine says
    /// it has started.
    func start(machine: String, folder: String, text: String, attachments: [Attachment], model: String?) {
        startError = nil
        let title = text.split(separator: "\n").first.map(String.init) ?? "New session"
        if demo {
            openRequest = SessionRef(machine: machine, sessionId: "s-timer", title: title)
            return
        }
        let clientRef = UUID().uuidString.lowercased()
        var message: [String: Any] = ["type": "start", "clientRef": clientRef, "cwd": folder, "text": text]
        if !attachments.isEmpty { message["attachments"] = attachments.map(\.json) }
        if let model { message["settings"] = ["model": model] }
        guard let socket = socket(for: machine), socket.isOpen else {
            startError = "Not connected to that machine right now."
            return
        }
        starts[clientRef] = (machine, title)
        starting = true
        socket.send(message)
        Task {
            // A connection that dropped meanwhile would leave it turning forever.
            try? await Task.sleep(for: .seconds(45))
            guard starts.removeValue(forKey: clientRef) != nil else { return }
            starting = false
            startError = "That machine hasn't answered. The session may still have started: look in the list before trying again."
        }
    }

    /// Whether a new session in this folder needs a yes first (its own hooks or MCP servers).
    func folderTrust(_ folder: String, machine: String) async -> [String]? {
        guard let api, !demo else { return nil }
        struct Trust: Decodable { let trusted: Bool; let found: [String]? }
        let path = ResonantAPI.base(machine) + "/folder/trust?" + Self.query(["cwd": folder])
        guard let trust: Trust = try? await api.get(path), !trust.trusted else { return nil }
        return trust.found ?? []
    }

    func trustFolder(_ folder: String, machine: String) async throws {
        try await api?.post(ResonantAPI.base(machine) + "/folder/trust", json: ["cwd": folder])
    }

    func folder(_ path: String?, machine: String) async throws -> FolderListing {
        guard let api, !demo else { return Demo.folder(path) }
        return try await api.get(ResonantAPI.base(machine) + "/folder" + (path.map { "?" + Self.query(["path": $0]) } ?? ""))
    }

    static func query(_ items: [String: String]) -> String {
        var parts = URLComponents()
        parts.queryItems = items.map { URLQueryItem(name: $0.key, value: $0.value) }
        return parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B") ?? ""
    }

    private func resubscribe(machine: String) {
        for (_, waiting) in outbox where waiting.machine == machine {
            sockets[machine]?.send(waiting.message)
        }
        for listener in listeners.values {
            guard let conversation = listener.value, conversation.ref.machine == machine else { continue }
            conversation.willSubscribe()
            sockets[machine]?.send(["type": "subscribe", "sessionId": conversation.ref.sessionId, "feed": 1])
            Task { await conversation.load() }
        }
    }

    private struct Envelope: Decodable {
        let type: String
        let sessionId: String?
        let status: String?
        let cid: String?
        let error: String?
        let clientRef: String?
        let message: String?
        let requestId: String?
        let id: String?
        let mode: String?
        let forkedFrom: String?
        let text: String?
    }

    private struct PermissionEvent: Decodable { let request: PermissionAsk }
    private struct ElicitationEvent: Decodable { let request: ElicitationAsk }
    private struct QueueEvent: Decodable { let items: [QueuedMessage] }
    private struct ElsewhereEvent: Decodable {
        struct Process: Decodable {}
        let processes: [Process]
    }

    private struct BackdropEvent: Decodable {
        let backdrop: Backdrop?
    }

    private func received(_ data: Data, machine: String) {
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data) else { return }
        switch envelope.type {
        case "sessions_changed":
            refreshSoon(machine: machine)
            homeChanges += 1
        case "home_changed", "keep_changed":
            homeChanges += 1
        case "status":
            guard let id = envelope.sessionId, let status = envelope.status else { return }
            if let index = sessions[machine]?.firstIndex(where: { $0.sessionId == id }), sessions[machine]?[index].status != status {
                if let session = sessions[machine]?[index] {
                    alerts.heard(ChatLink(machine: machine, sessionId: id), title: session.title,
                                 agent: machines.first { $0.id == machine }?.agentName ?? "Claude", from: session.status, to: status)
                }
                sessions[machine]?[index].status = status
            }
            listeners[id]?.value?.heard(status: status)
        case "feed":
            guard let update = try? JSONDecoder().decode(FeedUpdate.self, from: data) else { return }
            listeners[update.sessionId]?.value?.apply(update)
        case "snapshot":
            guard let id = envelope.sessionId, let snapshot = try? JSONDecoder().decode(ConversationModel.Snapshot.self, from: data) else { return }
            listeners[id]?.value?.took(snapshot)
        case "permission_request":
            guard let id = envelope.sessionId, let event = try? JSONDecoder().decode(PermissionEvent.self, from: data),
                  let conversation = listeners[id]?.value else { return }
            conversation.permissions.removeAll { $0.requestId == event.request.requestId }
            conversation.permissions.append(event.request)
        case "permission_resolved":
            guard let id = envelope.sessionId, let request = envelope.requestId else { return }
            listeners[id]?.value?.permissions.removeAll { $0.requestId == request }
        case "elicitation":
            guard let id = envelope.sessionId, let event = try? JSONDecoder().decode(ElicitationEvent.self, from: data),
                  let conversation = listeners[id]?.value else { return }
            conversation.elicitations.removeAll { $0.id == event.request.id }
            conversation.elicitations.append(event.request)
        case "elicitation_resolved":
            guard let id = envelope.sessionId, let ask = envelope.id else { return }
            listeners[id]?.value?.elicitations.removeAll { $0.id == ask }
        case "queue":
            guard let id = envelope.sessionId, let event = try? JSONDecoder().decode(QueueEvent.self, from: data) else { return }
            listeners[id]?.value?.took(queue: event.items)
        case "mode":
            guard let id = envelope.sessionId, let mode = envelope.mode else { return }
            listeners[id]?.value?.mode = mode
        case "sent":
            guard let cid = envelope.cid else { return }
            outbox[cid] = nil
            if let id = envelope.sessionId { known(id)?.sent(cid, error: envelope.error) }
        case "hearing":
            guard let cid = envelope.cid, let id = envelope.sessionId else { return }
            known(id)?.hearing(cid)
        case "elsewhere":
            // Which other apps (a terminal, say) have the session open: said on opening it, with none
            // most of the time, and when a message wasn't sent so as not to talk over one.
            guard let id = envelope.sessionId, let conversation = known(id) else { return }
            let event = try? JSONDecoder().decode(ElsewhereEvent.self, from: data)
            conversation.elsewhere = event?.processes.isEmpty == false
            if let error = envelope.error { conversation.notice = error }
            if let text = envelope.text {
                conversation.elsewhere = false
                conversation.notice = "This session is open in another app right now, so it wasn't sent. Close it there, then send again."
                if conversation.text.isEmpty { conversation.text = text }
            }
        case "session_started":
            guard let id = envelope.sessionId else { return }
            if let ref = envelope.clientRef, let start = starts.removeValue(forKey: ref) {
                starting = false
                openRequest = SessionRef(machine: start.machine, sessionId: id, title: start.title)
                Task { await refresh(machine: start.machine) }
            } else if let from = envelope.forkedFrom, let conversation = listeners[from]?.value {
                openRequest = SessionRef(machine: machine, sessionId: id, title: conversation.ref.title)
            }
        case "error":
            let said = envelope.message ?? "Something went wrong."
            if let ref = envelope.clientRef, starts.removeValue(forKey: ref) != nil {
                starting = false
                startError = said
            } else if let id = envelope.sessionId {
                listeners[id]?.value?.notice = said
            }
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

    /// Writing happens here, one after the other and off the main thread: a conversation with
    /// pictures is megabytes of text, and writing it would stop the scrolling for a moment.
    private static let writing = DispatchQueue(label: "resonant.cache", qos: .utility)

    static func write<T: Encodable>(_ value: T, _ name: String) {
        writing.async {
            guard let data = try? JSONEncoder().encode(value) else { return }
            try? data.write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    static func remove(_ name: String) {
        writing.async { try? FileManager.default.removeItem(at: file(name)) }
    }

    static func read<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        guard let data = try? Data(contentsOf: file(name)) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    static func date(_ name: String) -> Date? {
        (try? FileManager.default.attributesOfItem(atPath: file(name).path))?[.modificationDate] as? Date
    }

    static func clear() {
        // After what's still being written, so nothing comes back once it's cleared.
        writing.sync { try? FileManager.default.removeItem(at: folder) }
    }
}
