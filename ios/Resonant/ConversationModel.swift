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

    var working: Bool { status == "running" }

    init(ref: SessionRef, app: AppModel) {
        self.ref = ref
        self.app = app
        status = app.sessions[ref.machine]?.first { $0.sessionId == ref.sessionId }?.status
    }

    private var cacheName: String { "feed-\(ref.machine)-\(ref.sessionId)" }
    private var base: String { ResonantAPI.base(ref.machine) + "/sessions/" + ref.sessionId }

    func start() async {
        guard let app else { return }
        if app.demo {
            let page = Demo.feed(ref.sessionId)
            rows = page.rows
            backdrop = page.backdrop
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

    func stop() {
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
    static func file(_ name: String) -> URL {
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "resonant", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = String(name.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "." ? $0 : "_" })
        return folder.appending(path: safe)
    }
}
