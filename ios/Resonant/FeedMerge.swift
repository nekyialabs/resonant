import Foundation

/// Puts a freshly read page of history together with the rows already on screen, so reading it
/// again (coming back to a session, a dropped connection, a pull down) changes only what changed.
enum FeedMerge {
    struct Result {
        var rows: [FeedRow]
        /// Rows from pages above the new one were kept.
        var keptEarlier: Bool
    }

    /// - Parameters:
    ///   - page: the newest page, as the server has it now.
    ///   - old: the rows on screen.
    ///   - live: ids that came over the socket. Some never reach saved history (a turn's end, a
    ///     notice), so the page not having them doesn't mean they're gone.
    ///   - new: the ones among them that came while the page was being read: newer than it.
    ///   - keepEarlier: false when the old rows can't be trusted to run on into the page (a saved
    ///     copy, or the conversation went back to an earlier message).
    static func merge(page: [FeedRow], old: [FeedRow], live: Set<String>, new: Set<String> = [], keepEarlier: Bool) -> Result {
        guard !old.isEmpty else { return Result(rows: page, keptEarlier: false) }
        let paged = Set(page.map(\.id))
        let before = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        // The page has them as they are now, except a step the socket already saw finish.
        var rows = page.map { row in
            if let seen = before[row.id], seen.isFinishedStep, row.isOpenStep { return seen }
            return row
        }
        // Where the two overlap. Without an overlap there may be a gap between them, and the page wins.
        let overlap = old.firstIndex { paged.contains($0.id) }
        // Rows only the socket brought go back after the row they came after.
        let compacted = page.contains { $0.kind == "compact" }
        var previous: String?
        for row in old[(overlap ?? 0)...] {
            if paged.contains(row.id) {
                previous = row.id
                continue
            }
            // A finished compaction has another id once it's saved.
            guard new.contains(row.id) || (keepEarlier && overlap != nil && live.contains(row.id)), !(row.kind == "compact" && row.active != true && compacted) else { continue }
            if let previous, let index = rows.lastIndex(where: { $0.id == previous }) {
                rows.insert(row, at: index + 1)
            } else {
                rows.append(row)
            }
            previous = row.id
        }
        guard keepEarlier, let overlap, overlap > 0 else { return Result(rows: rows, keptEarlier: false) }
        return Result(rows: Array(old[..<overlap]) + rows, keptEarlier: true)
    }
}

private extension FeedRow {
    var isOpenStep: Bool { state == "running" || state == "waiting" }
    var isFinishedStep: Bool { state == "done" || state == "failed" || state == "blocked" }
}
