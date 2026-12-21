import Foundation
import Observation
import UIKit

/// One open conversation: its rows from the message feed, kept up to date by the socket, and
/// a saved copy of the newest rows for when the server can't be reached.
@MainActor
@Observable
final class ConversationModel {
    let ref: SessionRef
    private weak var app: AppModel?

    var rows: [FeedRow] = []
    /// Claude's reply as it's written, before its row arrives.
    var draft = ""
    var status: String?
    var backdrop: Backdrop?
    var more = false
    var loading = false
    var loadingEarlier = false
    var error: String?
    /// Showing the saved copy: when it was made.
    var offlineSince: Date?
    private var from: Int?

    /// What's being written in the message box (kept here so a message that didn't go can come back).
    var text = ""
    /// Claude asks to use a tool, or asks questions.
    var permissions: [PermissionAsk] = []
    /// An MCP server asks something.
    var elicitations: [ElicitationAsk] = []
    /// Messages sent while Claude works that it hasn't taken in yet.
    var queue: [QueuedMessage] = []
    /// The permission mode: "default", "acceptEdits", "plan" or "bypassPermissions".
    var mode: String?
    /// Messages on their way: sent, and not yet taken by the machine.
    var outgoing: [Outgoing] = []
    /// A short line about something that went wrong just now.
    var notice: String?

    struct Outgoing: Identifiable, Hashable {
        let id: String
        var text: String
        var files: Int
        /// The machine is listening to a voice note first (that can take a while).
        var hearing = false
        var error: String?
    }

    var working: Bool { status == "running" || status == "waiting" }

    /// The model and effort picked for this session on this iPhone; nil: the machine's default.
    var model: String? {
        didSet { saveSettings() }
    }
    var effort: String? {
        didSet { saveSettings() }
    }

    private var settingsKey: String { "settings.\(ref.machine).\(ref.sessionId)" }

    private func saveSettings() {
        UserDefaults.standard.set(["model": model, "effort": effort].compactMapValues { $0 }, forKey: settingsKey)
    }

    /// Sent with each message, as the web page does: what's picked, and the mode on screen.
    private var settings: [String: Any]? {
        var out: [String: Any] = [:]
        if let model { out["model"] = model }
        if let effort { out["effort"] = effort }
        if let mode { out["mode"] = mode }
        return out.isEmpty ? nil : out
    }

    init(ref: SessionRef, app: AppModel) {
        self.ref = ref
        self.app = app
        status = app.sessions[ref.machine]?.first { $0.sessionId == ref.sessionId }?.status
        let saved = UserDefaults.standard.dictionary(forKey: "settings.\(ref.machine).\(ref.sessionId)") as? [String: String]
        model = saved?["model"]
        effort = saved?["effort"]
    }

    private var cacheName: String { "feed-\(ref.machine)-\(ref.sessionId)" }
    private var base: String { ResonantAPI.base(ref.machine) + "/sessions/" + ref.sessionId }

    func start() async {
        guard let app else { return }
        if app.demo {
            let page = Demo.feed(ref.sessionId)
            rows = page.rows
            backdrop = page.backdrop
            permissions = Demo.permissions(ref.sessionId)
            mode = "default"
            return
        }
        if rows.isEmpty, let saved = Cache.read(FeedPage.self, cacheName) {
            rows = saved.rows
            backdrop = saved.backdrop
            more = saved.more ?? false
            from = saved.from
        }
        app.listen(self)
        await load()
    }

    func leave() {
        app?.stopListening(self)
    }

    /// The newest page of history, again (on opening, after a reload, or after the socket came back).
    func load() async {
        guard let api = app?.api else { return }
        loading = true
        defer { loading = false }
        do {
            let page: FeedPage = try await api.get(base + "/feed")
            // Rows the socket brought while the page loaded stay, merged by id.
            let live = rows.filter { row in !page.rows.contains { $0.id == row.id } && row.at.map { $0 > (page.rows.last?.at ?? 0) } == true }
            rows = page.rows + live
            more = page.more ?? false
            from = page.from
            backdrop = page.backdrop
            if page.busy == true { status = "running" }
            error = nil
            offlineSince = nil
            save()
        } catch {
            if rows.isEmpty { self.error = AppModel.say(error) } else { offlineSince = Cache.date(cacheName) ?? Date() }
        }
    }

    /// The page above the first row shown.
    func loadEarlier() async {
        guard let api = app?.api, more, let from, !loadingEarlier else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        guard let page: FeedPage = try? await api.get(base + "/feed?before=\(from)") else { return }
        // A tool call cut across the two pages is the newer page's row; keep that one.
        let known = Set(rows.map(\.id))
        rows = page.rows.filter { !known.contains($0.id) } + rows
        more = page.more ?? false
        self.from = page.from
    }

    func apply(_ update: FeedUpdate) {
        if update.reload {
            Task { await load() }
            return
        }
        if !update.removed.isEmpty {
            let gone = Set(update.removed)
            rows.removeAll { gone.contains($0.id) }
        }
        for row in update.rows {
            if let index = rows.firstIndex(where: { $0.id == row.id }) {
                rows[index] = row
            } else {
                rows.append(row)
            }
        }
        if update.draftReset { draft = "" }
        if let text = update.draftAppend { draft += text }
        if !update.rows.isEmpty || !update.removed.isEmpty { save() }
    }

    // MARK: Writing and answering

    /// Sends a message. While Claude works it goes in at the next step, or with `queue`, once the
    /// turn ends. It goes through the outbox, so a dropped connection sends it again when it's back.
    func send(attachments: [Attachment] = [], queue later: Bool = false) {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let app, !words.isEmpty || !attachments.isEmpty else { return }
        let cid = UUID().uuidString.lowercased()
        var message: [String: Any] = ["type": "send", "sessionId": ref.sessionId, "text": text, "cid": cid]
        if !attachments.isEmpty { message["attachments"] = attachments.map(\.json) }
        if let settings { message["settings"] = settings }
        if working {
            message["when"] = later ? "queue" : "steer"
            message["id"] = UUID().uuidString.lowercased()
        }
        text = ""
        notice = nil
        if app.demo {
            var row = FeedRow(id: cid, kind: "you", text: words)
            row.files = attachments.filter { $0.kind != "image" }.map(\.name)
            rows.append(row)
            return
        }
        outgoing.append(Outgoing(id: cid, text: words, files: attachments.count))
        app.sendDurable(message, cid: cid, machine: ref.machine)
    }

    /// The machine took it (error nil), or turned it down.
    func sent(_ cid: String, error: String?) {
        guard let index = outgoing.firstIndex(where: { $0.id == cid }) else { return }
        if let error {
            outgoing[index].error = error
            outgoing[index].hearing = false
        } else {
            outgoing.remove(at: index)
        }
    }

    func hearing(_ cid: String) {
        guard let index = outgoing.firstIndex(where: { $0.id == cid }) else { return }
        outgoing[index].hearing = true
    }

    /// A message that didn't go: back in the box, to fix and send again.
    func takeBack(_ item: Outgoing) {
        outgoing.removeAll { $0.id == item.id }
        app?.dropFromOutbox(item.id)
        if text.isEmpty { text = item.text }
    }

    func interrupt() {
        // Messages waiting for the turn to end are dropped by Stop: put them back in the box.
        let waiting = queue.filter { $0.when == "queue" }.map(\.text).filter { !$0.isEmpty }
        if !waiting.isEmpty, text.isEmpty { text = waiting.joined(separator: "\n\n") }
        if app?.demo == true { status = "idle"; return }
        socket(["type": "interrupt"])
    }

    func unqueue(_ item: QueuedMessage) {
        queue.removeAll { $0.id == item.id }
        if text.isEmpty { text = item.text }
        socket(["type": "unqueue", "id": item.id])
    }

    /// Allow or deny. always: keep allowing it ("session", "project" or "user").
    /// answers: for Claude's questions, by question text (several picks comma-separated).
    func answer(_ ask: PermissionAsk, allow: Bool, always: String? = nil, answers: [String: String]? = nil, mode next: String? = nil) {
        permissions.removeAll { $0.requestId == ask.requestId }
        var message: [String: Any] = ["type": "permission", "requestId": ask.requestId, "allow": allow]
        if let always { message["always"] = always }
        if let answers { message["answers"] = answers }
        if let next { message["mode"] = next }
        // The row stops waiting at once; the feed says the same a moment later.
        if let tool = ask.toolUseId, let index = rows.firstIndex(where: { $0.toolId == tool }) {
            rows[index].ask = nil
            if rows[index].state == "waiting" { rows[index].state = allow ? "running" : "failed" }
            if let answers, rows[index].kind == "question" { rows[index].answer = answers.values.joined(separator: "; ") }
        }
        socket(message)
    }

    func answer(_ ask: ElicitationAsk, action: String, content: [String: Any]? = nil) {
        elicitations.removeAll { $0.id == ask.id }
        var message: [String: Any] = ["type": "elicitation", "id": ask.id, "action": action]
        if let content { message["content"] = content }
        socket(message)
    }

    func setMode(_ next: String) {
        mode = next
        socket(["type": "mode", "mode": next])
    }

    /// The permission request waiting on this row, if there is one.
    func ask(for row: FeedRow) -> PermissionAsk? {
        if let id = row.ask, let found = permissions.first(where: { $0.requestId == id }) { return found }
        guard let tool = row.toolId else { return nil }
        return permissions.first { $0.toolUseId == tool }
    }

    /// Requests with no row on screen to sit on: shown above the message box.
    var loosePermissions: [PermissionAsk] {
        let tools = Set(rows.compactMap(\.toolId))
        return permissions.filter { ask in ask.toolUseId.map { !tools.contains($0) } ?? true }
    }

    private func socket(_ message: [String: Any]) {
        guard let app, !app.demo else { return }
        var message = message
        message["sessionId"] = ref.sessionId
        app.socket(for: ref.machine)?.send(message)
    }

    /// What the machine said on subscribing: what's waiting and how it's set.
    func took(_ snapshot: Snapshot) {
        if let status = snapshot.status { self.status = status }
        permissions = snapshot.permissions ?? []
        elicitations = snapshot.elicitations ?? []
        queue = snapshot.queue ?? []
        if let mode = snapshot.mode { self.mode = mode }
    }

    struct Snapshot: Decodable {
        var status: String?
        var permissions: [PermissionAsk]?
        var elicitations: [ElicitationAsk]?
        var queue: [QueuedMessage]?
        var mode: String?
    }

    // MARK: Background picture

    /// Sets a picture from the iPhone as the background (made smaller first).
    func setBackdrop(_ image: UIImage, strength: String = "soft") async {
        guard let app else { return }
        if app.demo { backdrop = Backdrop(file: "demo", name: "Picture", strength: strength); return }
        guard let api = app.api, let data = Pictures.jpeg(image, longest: 2400) else { return }
        do {
            let answer = try await api.upload(base + "/backdrop?strength=\(strength)&name=picture", body: data, type: "image/jpeg")
            backdrop = try JSONDecoder().decode(BackdropAnswer.self, from: answer).backdrop
        } catch {
            notice = AppModel.say(error)
        }
    }

    func setBackdropStrength(_ strength: String) async {
        backdrop?.strength = strength
        guard let api = app?.api, app?.demo == false else { return }
        _ = try? await api.data(base + "/backdrop", method: "PATCH", json: ["strength": strength])
    }

    func removeBackdrop() async {
        backdrop = nil
        guard let api = app?.api, app?.demo == false else { return }
        _ = try? await api.data(base + "/backdrop", method: "DELETE")
    }

    private struct BackdropAnswer: Decodable { let backdrop: Backdrop? }

    private func save() {
        // The newest rows only: enough to read back over while offline.
        Cache.write(FeedPage(rows: Array(rows.suffix(150)), from: from, more: more || rows.count > 150, backdrop: backdrop), cacheName)
    }

    // MARK: Pictures

    /// The conversation's background picture, fetched once and kept.
    func backdropImage() async -> UIImage? {
        guard let backdrop else { return nil }
        if app?.demo == true { return UIImage(named: "DemoBackdrop") }
        let name = "backdrop-\(backdrop.file)"
        if let data = try? Data(contentsOf: Pictures.file(name)), let image = UIImage(data: data) { return image }
        guard let api = app?.api,
              let data = try? await api.data(ResonantAPI.base(ref.machine) + "/backdrops/" + backdrop.file),
              let image = UIImage(data: data) else { return nil }
        try? data.write(to: Pictures.file(name), options: .atomic)
        return image
    }
}

/// Pictures kept on the iPhone (backdrops), in the cache folder, so disconnecting clears them too.
enum Pictures {
    /// A JPEG no longer than `longest` points on its long side (any picture the iPhone opens, HEIC too).
    static func jpeg(_ image: UIImage, longest: CGFloat, quality: CGFloat = 0.85) -> Data? {
        let size = image.size
        let scale = min(1, longest / max(size.width, size.height, 1))
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let drawn = UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
        return drawn.jpegData(compressionQuality: quality)
    }

    static func file(_ name: String) -> URL {
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "resonant", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = String(name.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "." ? $0 : "_" })
        return folder.appending(path: safe)
    }
}
