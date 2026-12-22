import Foundation

/// What the conversation draws, as on the web page (toBlocks in web/src/transcript.ts): each thing
/// said is a row, and the tools and thinking before it are one piece of work. A turn still running
/// shows its steps one by one; once it's over, each piece folds into one line above its reply.
enum WorkFolding {
    enum Block: Identifiable, Hashable {
        case row(FeedRow)
        case work(Work)

        var id: String {
            switch self {
            case let .row(row): row.id
            case let .work(work): work.id
            }
        }
    }

    struct Work: Identifiable, Hashable {
        /// From its first step, so it's the same piece while steps are added and when it folds.
        var id: String
        var rows: [FeedRow]
        /// The turn is still running: its steps stay on show.
        var live: Bool
        /// How long the whole turn took, when this is its only piece of work and it's known.
        var durationMs: Double?

        /// The one line it folds into.
        var label: String {
            if let durationMs, durationMs > 0 { return "Worked for \(WorkFolding.time(durationMs))" }
            let steps = rows.count { $0.kind != "thinking" }
            if steps == 0 { return "Thought it over" }
            return "Worked · \(steps) \(steps == 1 ? "step" : "steps")"
        }
    }

    /// - Parameters:
    ///   - live: the last turn is still running.
    ///   - kept: finished turns whose steps stay on show for now, by `turnId`.
    static func blocks(_ rows: some Sequence<FeedRow>, live: Bool, kept: Set<String> = []) -> [Block] {
        let turns = turns(rows)
        return turns.enumerated().flatMap { index, turn in
            blocks(turn: turn, live: (live && index == turns.count - 1) || kept.contains(turnId(turn)))
        }
    }

    /// Where the last `count` blocks start, counted in rows.
    static func start(_ rows: some Sequence<FeedRow>, showing count: Int, live: Bool) -> Int {
        let rows = Array(rows)
        let blocks = blocks(rows, live: live)
        // A running turn's steps are drawn one by one, so each counts.
        var left = count
        for block in blocks.reversed() {
            switch block {
            case .row: left -= 1
            case let .work(work): left -= work.live ? work.rows.count : 1
            }
            guard left <= 0 else { continue }
            let first = switch block {
            case let .row(row): row.id
            // The last ones of a long run of steps.
            case let .work(work): work.live ? work.rows[min(-left, work.rows.count - 1)].id : work.rows[0].id
            }
            return rows.firstIndex { $0.id == first } ?? 0
        }
        return 0
    }

    /// The turn the conversation ends with.
    static func lastTurn(_ rows: some Sequence<FeedRow>) -> String? { turns(rows).last.map(turnId) }

    static func time(_ ms: Double) -> String {
        let seconds = ms / 1000
        if seconds < 10 { return String(format: "%.1fs", seconds) }
        if seconds < 60 { return "\(Int(seconds.rounded()))s" }
        let whole = Int(seconds.rounded())
        return "\(whole / 60)m \(whole % 60)s"
    }

    // MARK: Turns

    /// A prompt, or whatever else set Claude going, and everything after it.
    private static func turns(_ rows: some Sequence<FeedRow>) -> [[FeedRow]] {
        var turns: [[FeedRow]] = []
        for row in rows {
            if turns.isEmpty || opens(row) { turns.append([row]) } else { turns[turns.count - 1].append(row) }
        }
        return turns
    }

    private static func opens(_ row: FeedRow) -> Bool {
        row.kind == "you" || row.kind == "wake" || row.turn == row.id
    }

    private static func turnId(_ turn: [FeedRow]) -> String {
        opens(turn[0]) ? turn[0].id : turn[0].turn ?? turn[0].id
    }

    private static func blocks(turn: [FeedRow], live: Bool) -> [Block] {
        var blocks: [Block] = []
        var asides: [Block] = []
        var body = turn[...]
        if opens(turn[0]) { blocks.append(.row(body.removeFirst())) }

        var pieces: [(work: [FeedRow], answer: FeedRow?)] = []
        var work: [FeedRow] = []
        var end: FeedRow?
        for row in body {
            switch row.kind {
            case "agent":
                pieces.append((work, row))
                work = []
            case "end": end = row
            // Lines about the turn come after it.
            case "notice", "compact", "agent_back": asides.append(.row(row))
            default: work.append(row)
            }
        }
        if !work.isEmpty { pieces.append((work, nil)) }

        let single = pieces.count { !$0.work.isEmpty } == 1
        for piece in pieces {
            // Files, artifacts and pages stay on show above the reply, not folded into the work.
            let folds = live ? piece.work : piece.work.filter { !isShown($0) }
            if let first = folds.first {
                blocks.append(.work(Work(id: "w-" + first.id, rows: folds, live: live, durationMs: single ? end?.durationMs : nil)))
            }
            if !live { blocks += piece.work.filter(isShown).map(Block.row) }
            if let answer = piece.answer { blocks.append(.row(answer)) }
        }
        // How long it took is on the work's line; only what went wrong is a line of its own.
        if let end, end.ok == false { blocks.append(.row(end)) }
        return blocks + asides
    }

    private static func isShown(_ row: FeedRow) -> Bool {
        ["file", "artifact", "page"].contains(row.kind) || row.state == "waiting"
    }
}

/// How a tool call reads on its line, as on the web page: "Ran npm test".
enum ToolWords {
    private static let known: [String: (icon: String, done: String, running: String)] = [
        "Bash": ("terminal", "Ran", "Running"),
        "PowerShell": ("terminal", "Ran", "Running"),
        "Read": ("eye", "Read", "Reading"),
        "Edit": ("square.and.pencil", "Edited", "Editing"),
        "MultiEdit": ("square.and.pencil", "Edited", "Editing"),
        "NotebookEdit": ("book", "Edited", "Editing"),
        "Write": ("doc.badge.plus", "Wrote", "Writing"),
        "Grep": ("magnifyingglass", "Searched", "Searching"),
        "Glob": ("folder", "Listed", "Listing"),
        "WebFetch": ("globe", "Fetched", "Fetching"),
        "WebSearch": ("globe", "Searched the web", "Searching the web"),
        "Skill": ("sparkles", "Used skill", "Using skill"),
        "AskUserQuestion": ("questionmark.bubble", "Asked you", "Asking you"),
        "EnterWorktree": ("folder.badge.gearshape", "Moved into a worktree", "Moving into a worktree"),
        "ExitWorktree": ("folder.badge.gearshape", "Left the worktree", "Leaving the worktree"),
    ]

    static func icon(_ name: String) -> String {
        if name == "Agent" || name == "Task" { return "person.crop.circle" }
        return known[name]?.icon ?? (name.hasPrefix("mcp__") ? "hammer" : "wrench.adjustable")
    }

    /// "server · tool" for an MCP server's tool.
    static func verb(_ name: String, running: Bool) -> String {
        if let words = known[name] { return running ? words.running : words.done }
        guard name.hasPrefix("mcp__") else { return name }
        let rest = name.dropFirst(5)
        guard let split = rest.range(of: "__") else { return name }
        return "\(rest[..<split.lowerBound]) · \(rest[split.upperBound...])"
    }
}
