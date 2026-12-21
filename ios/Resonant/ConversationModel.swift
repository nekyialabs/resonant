import Foundation
import ImageIO
import Observation
import UIKit

/// One conversation: its rows from the message feed, kept up to date by the socket while it's on
/// screen, and a saved copy of the newest rows for when the server can't be reached. The app keeps
/// the ones opened lately (AppModel.conversation), so going back to one shows it as it was at once.
@MainActor
@Observable
final class ConversationModel {
    let ref: SessionRef
    private weak var app: AppModel?

    private(set) var rows: [FeedRow] = []
    /// How many of the rows, from the top, aren't drawn until "Show earlier" asks for them. The
    /// drawn ones are all laid out, so their heights are known and the reading never jumps.
    private(set) var hidden = 0
    /// Claude's reply as it's written, before its row arrives.
    private(set) var draft = ""
    private(set) var status: String? {
        didSet {
            let was = oldValue == "running" || oldValue == "waiting"
            if working != was { turned(working) }
        }
    }
    /// The last row when Claude started working again: until another comes, the turn it ends is
    /// the one before, which stays folded.
    private var before: String?
    /// Turns that ended while you were reading further up: their steps fold when you come back to
    /// the conversation or write in it, not under your eyes.
    private var kept: Set<String> = []
    var backdrop: Backdrop?
    /// The background picture itself, ready to draw.
    private(set) var picture: UIImage?
    /// The server has pages above the first row here.
    private var more = false
    private(set) var loading = false
    /// The history has been read at least once: the rows are the conversation, not a saved copy.
    private(set) var loaded = false
    /// Opening it is taking a moment: worth a spinner.
    private(set) var slow = false
    private(set) var loadingEarlier = false
    private(set) var error: String?
    /// Showing the saved copy: when it was made.
    private(set) var offlineSince: Date?
    /// Another app on the machine has it open, so a message from here wouldn't go.
    var elsewhere = false
    /// The reading is at the newest message and stays there as more comes.
    var following = true
    private var from: Int?

    /// Ids the socket brought (FeedMerge).
    @ObservationIgnored private var live: Set<String> = []
    /// The ones that came while the history was being read.
    @ObservationIgnored private var new: Set<String> = []
    /// Live changes that came while the history was being read: they go in after it, in one step.
    @ObservationIgnored private var held: [FeedUpdate]?
    @ObservationIgnored private var draftReady = false
    @ObservationIgnored private var draftWaiting = ""
    @ObservationIgnored private var draftTask: Task<Void, Never>?
    @ObservationIgnored private var loadTask: Task<Void, Never>?
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var loadAsked = 0
    @ObservationIgnored private var loadFresh = false
    @ObservationIgnored private var statusHeard = 0
    @ObservationIgnored private var began = false

    /// How many things are drawn at first, and with each "Show earlier": rows, and lines of folded work.
    private static let window = 80
    /// What's drawn: the rows, with finished work folded into one line.
    var shown: [WorkFolding.Block] { WorkFolding.blocks(rows.dropFirst(hidden), live: running(rows), kept: kept) }
    var hasEarlier: Bool { hidden > 0 || more }

    /// What's being written in the message box: kept while you look at another session, and over a
    /// restart of the app.
    var text = ""
    /// Files waiting to go with it.
    var attachments: [Attachment] = []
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
        var files: Int { attachments.count }
        /// Kept until it's taken, so a message that didn't go comes back whole.
        var attachments: [Attachment] = []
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

    /// The conversation came on screen.
    func start() async {
        guard let app else { return }
        if app.demo {
            await startDemo()
            return
        }
        notice = nil
        elsewhere = false
        if let now = app.sessions[ref.machine]?.first(where: { $0.sessionId == ref.sessionId })?.status { status = now }
        // Sent and taken while another session was on screen.
        outgoing.removeAll { $0.error == nil && !app.isWaiting($0.id) }
        if !began {
            began = true
            let name = cacheName, unsent = unsentName
            let (saved, words) = await Task.detached { (Cache.read(FeedPage.self, name), Cache.read(String.self, unsent)) }.value
            if let words, text.isEmpty { text = words }
            if let saved, rows.isEmpty {
                rows = Self.drawable(saved.rows)
                hidden = firstDrawn(rows)
                backdrop = saved.backdrop
            }
        }
        app.listen(self)
        await load()
    }

    private func startDemo() async {
        let page = Demo.feed(ref.sessionId)
        let all = Self.drawable(page.rows)
        if Demo.slow, !began {
            // As on a phone: the saved copy at once, then the page from the server.
            rows = Array(all.dropLast(2))
            hidden = firstDrawn(rows)
            loading = true
            try? await Task.sleep(for: .milliseconds(900))
            loading = false
        }
        if !began {
            began = true
            show(all)
            permissions = Demo.permissions(ref.sessionId)
            mode = "default"
            backdrop = page.backdrop
        }
        loaded = true
    }

    /// The conversation left the screen. Its rows stay, for coming back to.
    func leave() {
        app?.stopListening(self)
        clearDraft()
        held = nil
        following = true
        kept = []
        hidden = max(hidden, firstDrawn(rows))
        saveUnsent()
        if saveTask != nil { saveNow() }
    }

    /// Forgotten (this iPhone was disconnected): nothing more is saved.
    func forget() {
        saveTask?.cancel()
        saveTask = nil
        draftTask?.cancel()
        app = nil
    }

    /// About to follow the live changes anew: what's half-written here may have a hole in it.
    func willSubscribe() {
        clearDraft()
        draftReady = false
    }

    /// Reads the newest page of history again: on opening, on a pull down, after the socket came
    /// back, or when the server says to. fresh: the conversation went back to an earlier message,
    /// so nothing on screen is certain. Asked again while reading, it reads once more after.
    func load(fresh: Bool = false) async {
        loadAsked += 1
        if fresh { loadFresh = true }
        held = held ?? []
        if let loadTask { return await loadTask.value }
        loading = true
        let task = Task {
            var done = 0
            while done < loadAsked {
                done = loadAsked
                await read()
            }
        }
        loadTask = task
        // A slow machine doesn't hold back what's happening now.
        let patience = Task {
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            slow = true
            try? await Task.sleep(for: .seconds(2.5))
            guard !Task.isCancelled else { return }
            release()
        }
        await task.value
        patience.cancel()
        loadTask = nil
        release()
        slow = false
        loading = false
    }

    private func read() async {
        guard let api = app?.api else { return }
        let fresh = loadFresh
        loadFresh = false
        new = []
        let heard = statusHeard
        do {
            let page = try await newest(api)
            let merged = FeedMerge.merge(page: Self.drawable(page.rows), old: rows, live: live, new: new, keepEarlier: loaded && !fresh)
            if !merged.keptEarlier {
                more = page.more ?? false
                from = page.from
            }
            show(merged.rows)
            if backdrop != page.backdrop { backdrop = page.backdrop }
            // Unless the socket said something newer meanwhile.
            if statusHeard == heard { settle(busy: page.busy == true) }
            loaded = true
            error = nil
            offlineSince = nil
            saveSoon()
        } catch {
            if rows.isEmpty { self.error = AppModel.say(error) } else { offlineSince = Cache.date(cacheName) ?? Date() }
        }
    }

    /// The newest page; asked a second time before giving up, because the network is often a
    /// moment late when the app comes back.
    private func newest(_ api: ResonantAPI) async throws -> FeedPage {
        do {
            return try await api.get(base + "/feed")
        } catch let error as URLError where error.code != .timedOut {
            try await Task.sleep(for: .seconds(1.5))
            return try await api.get(base + "/feed")
        }
    }

    /// Changes the rows without moving what's on screen: the first row drawn stays the first.
    private func show(_ next: [FeedRow]) {
        guard next != rows else { return }
        let first = rows.indices.contains(hidden) ? rows[hidden].id : nil
        if !loaded || following {
            hidden = firstDrawn(next, showing: max(Self.window, min(drawn, 2 * Self.window)))
        } else {
            hidden = first.flatMap { id in next.firstIndex { $0.id == id } } ?? firstDrawn(next)
        }
        rows = next
    }

    /// Where the last `count` things to draw begin.
    private func firstDrawn(_ rows: [FeedRow], showing count: Int? = nil) -> Int {
        WorkFolding.start(rows, showing: count ?? Self.window, live: running(rows))
    }

    /// The last turn is still running, so its steps are on show.
    private func running(_ rows: [FeedRow]) -> Bool { working && (before == nil || rows.last?.id != before) }

    /// How many things are drawn now.
    private var drawn: Int {
        shown.reduce(0) { count, block in
            if case let .work(work) = block, work.live { count + work.rows.count } else { count + 1 }
        }
    }

    /// Claude started working, or is done.
    private func turned(_ working: Bool) {
        if working {
            before = loaded && held == nil ? rows.last?.id : nil
        } else if following {
            // The turn that ended takes less room now: rows from above fill it.
            hidden = min(hidden, firstDrawn(rows))
        } else if let turn = WorkFolding.lastTurn(rows) {
            kept.insert(turn)
        }
    }

    /// More rows above the ones drawn: ones already here first, then the page above from the server.
    func showEarlier() async {
        if hidden > 0 {
            hidden = WorkFolding.start(rows[..<hidden], showing: Self.window, live: false)
            return
        }
        guard let api = app?.api, more, let from, !loadingEarlier else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        guard let page: FeedPage = try? await api.get(base + "/feed?before=\(from)") else { return }
        guard self.from == from else { return }
        // A tool call cut across the two pages is the newer page's row; keep that one.
        let known = Set(rows.map(\.id))
        let above = Self.drawable(page.rows).filter { !known.contains($0.id) }
        rows = above + rows
        hidden = WorkFolding.start(above, showing: Self.window, live: false)
        more = page.more ?? false
        self.from = page.from
    }

    /// A row with nothing to draw would still leave a gap.
    private static func drawable(_ rows: [FeedRow]) -> [FeedRow] {
        rows.filter { row in
            switch row.kind {
            case "agent", "notice", "end": return !(row.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case "you", "thinking", "tool", "question", "plan", "file", "artifact", "page", "wake", "compact", "agent_back": return true
            default: return false
            }
        }
    }

    // MARK: Live

    func apply(_ update: FeedUpdate) {
        if held != nil, !update.reload {
            held?.append(update)
            return
        }
        if update.reload {
            Task { await load(fresh: true) }
            return
        }
        var next = rows
        if !update.removed.isEmpty {
            let gone = Set(update.removed)
            next.removeAll { gone.contains($0.id) }
        }
        for row in Self.drawable(update.rows) {
            live.insert(row.id)
            new.insert(row.id)
            if let index = next.lastIndex(where: { $0.id == row.id }) {
                next[index] = row
            } else {
                next.append(row)
                if row.kind == "you" { arrived(row) }
            }
        }
        if next != rows {
            if update.removed.isEmpty, next.count >= rows.count, next.count == rows.count || drawn < 3 * Self.window || !following {
                rows = next
            } else {
                show(next)
            }
            saveSoon()
        }
        if update.draftReset {
            clearDraft()
            draftReady = true
        }
        // Joined mid-reply (an older server doesn't send the start): its row comes whole instead.
        if draftReady, let text = update.draftAppend { write(text) }
    }

    /// Puts in what came while the history was being read.
    private func release() {
        guard let waiting = held else { return }
        held = nil
        for update in waiting { apply(update) }
    }

    /// The reply grows a few times a second, however fast the words come: each time, all of it is
    /// read as Markdown again.
    private func write(_ words: String) {
        draftWaiting += words
        guard draftTask == nil else { return }
        draftTask = Task {
            try? await Task.sleep(for: .milliseconds(80))
            guard !Task.isCancelled else { return }
            draftTask = nil
            draft += draftWaiting
            draftWaiting = ""
        }
    }

    private func clearDraft() {
        draftTask?.cancel()
        draftTask = nil
        draftWaiting = ""
        if !draft.isEmpty { draft = "" }
    }

    /// Your message is in the conversation: the copy marked "Sending…" goes in the same step.
    private func arrived(_ row: FeedRow) {
        let words = (row.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if let index = outgoing.firstIndex(where: { $0.error == nil && $0.text == words }) { outgoing.remove(at: index) }
    }

    /// The machine said how the session is doing.
    func heard(status: String) {
        statusHeard += 1
        self.status = status
    }

    /// How the session is doing, from its history: a change may have been missed while away.
    private func settle(busy: Bool) {
        if busy {
            if !working { status = "running" }
        } else {
            status = "idle"
            permissions = []
            elicitations = []
            queue = []
            clearDraft()
        }
    }

    // MARK: Writing and answering

    /// Sends a message. While Claude works it goes in at the next step, or with `queue`, once the
    /// turn ends. It goes through the outbox, so a dropped connection sends it again when it's back.
    func send(queue later: Bool = false) {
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
        let files = attachments
        text = ""
        attachments = []
        notice = nil
        saveUnsent()
        following = true
        kept = []
        outgoing.append(Outgoing(id: cid, text: words, attachments: files))
        if app.demo {
            demoReply(to: words, cid: cid)
            return
        }
        app.sendDurable(message, cid: cid, machine: ref.machine)
    }

    /// Made-up content: the message goes in and is answered, step by step as a machine does it.
    private func demoReply(to words: String, cid: String) {
        draftReady = true
        Task {
            try? await Task.sleep(for: .milliseconds(400))
            heard(status: "running")
            apply(FeedUpdate(rows: [FeedRow(id: cid + ":u", kind: "you", text: words)]))
            try? await Task.sleep(for: .milliseconds(100))
            sent(cid, error: nil)
            try? await Task.sleep(for: .milliseconds(300))
            for (index, step) in [("Read", "schedule.ts"), ("Bash", "npm test -- schedule"), ("Edit", "schedule.ts")].enumerated() {
                var row = FeedRow(id: "\(cid):t\(index)", kind: "tool")
                row.state = "running"
                row.name = step.0
                row.summary = step.1
                apply(FeedUpdate(rows: [row]))
                try? await Task.sleep(for: .milliseconds(400))
                row.state = "done"
                apply(FeedUpdate(rows: [row]))
            }
            let reply = "On it. I'll look at the beds first, then the timer."
            for word in reply.split(separator: " ") {
                apply(FeedUpdate(draftAppend: word + " "))
                try? await Task.sleep(for: .milliseconds(60))
            }
            apply(FeedUpdate(rows: [FeedRow(id: cid + ":a", kind: "agent", text: reply)], draftReset: true))
            try? await Task.sleep(for: .milliseconds(400))
            var end = FeedRow(id: cid + ":e", kind: "end", text: "14s")
            end.ok = true
            end.durationMs = 14000
            apply(FeedUpdate(rows: [end]))
            heard(status: "idle")
        }
    }

    /// The machine took it (error nil), or turned it down.
    func sent(_ cid: String, error: String?) {
        guard let index = outgoing.firstIndex(where: { $0.id == cid }) else {
            if let error { notice = error }
            return
        }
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
        attachments += item.attachments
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
            if let answers, rows[index].kind == "question" {
                // As Claude Code writes it, so the card reads the same before and after its row is back.
                rows[index].answer = answers.map { "\"\($0.key)\"=\"\($0.value)\"" }.joined(separator: ", ")
            }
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

    /// Requests with no row on screen to sit on: shown above the message box. While the
    /// conversation opens, one that has a row waits for it a moment.
    var loosePermissions: [PermissionAsk] {
        if loading && !loaded && !slow { return permissions.filter { $0.toolUseId == nil } }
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
        if let status = snapshot.status { heard(status: status) }
        permissions = snapshot.permissions ?? []
        elicitations = snapshot.elicitations ?? []
        queue = snapshot.queue ?? []
        if let mode = snapshot.mode { self.mode = mode }
    }

    func took(queue items: [QueuedMessage]) {
        queue = items
        // It waits its turn now, shown as that instead of "Sending…".
        for item in items {
            let words = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if let index = outgoing.firstIndex(where: { $0.error == nil && $0.text == words }) { outgoing.remove(at: index) }
        }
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

    // MARK: Saved copies

    /// Saved a moment after the last change, not with each one.
    private func saveSoon() {
        guard saveTask == nil else { return }
        saveTask = Task {
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            saveNow()
        }
    }

    private func saveNow() {
        saveTask?.cancel()
        saveTask = nil
        guard let app, !app.demo, loaded else { return }
        // The newest rows only: enough to read back over while offline. A turn's end isn't in the
        // history, so it isn't in the copy either: opening it again swaps like for like.
        Cache.write(FeedPage(rows: Array(rows.filter { $0.kind != "end" }.suffix(150)), backdrop: backdrop), cacheName)
    }

    private var unsentName: String { "unsent-\(ref.machine)-\(ref.sessionId)" }

    /// Words written and not sent, for when the app is closed meanwhile.
    func saveUnsent() {
        guard let app, !app.demo else { return }
        if text.isEmpty { Cache.remove(unsentName) } else { Cache.write(text, unsentName) }
    }

    // MARK: Pictures

    /// Gets the background picture ready to draw, off the main thread.
    func loadPicture() async {
        guard let file = backdrop?.file else {
            picture = nil
            return
        }
        guard let image = await backdropImage(), backdrop?.file == file else { return }
        let ready = await image.byPreparingForDisplay() ?? image
        if backdrop?.file == file { picture = ready }
    }

    /// The conversation's background picture, fetched once and kept.
    func backdropImage() async -> UIImage? {
        guard let backdrop else { return nil }
        if app?.demo == true { return UIImage(named: "DemoBackdrop") }
        let file = Pictures.file("backdrop-\(backdrop.file)")
        if let image = await Task.detached(operation: { (try? Data(contentsOf: file)).flatMap(UIImage.init(data:)) }).value { return image }
        guard let api = app?.api,
              let data = try? await api.data(ResonantAPI.base(ref.machine) + "/backdrops/" + backdrop.file),
              let image = UIImage(data: data) else { return nil }
        try? data.write(to: file, options: .atomic)
        return image
    }
}

/// Pictures kept on the iPhone (backdrops), in the cache folder, so disconnecting clears them too.
enum Pictures {
    private static let small = NSCache<NSString, UIImage>()

    /// A picture from a message's data: URL, small enough to draw smoothly, read once.
    static func inline(_ dataURL: String, key: String) -> UIImage? {
        if let kept = small.object(forKey: key as NSString) { return kept }
        guard let comma = dataURL.firstIndex(of: ","),
              let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])),
              let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 900,
        ]
        guard let drawn = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let image = UIImage(cgImage: drawn)
        small.setObject(image, forKey: key as NSString)
        return image
    }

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
