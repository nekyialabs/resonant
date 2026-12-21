import Foundation

// Made-up content for `-demo YES` (the screenshots) and for the Home tab until it's connected.
// The names are stand-ins: an agent called Wren, machines called studio-pc and cloud-box.

enum Demo {
    static let agent = "Wren"

    static let machines: [MachineInfo] = [
        MachineInfo(id: localMachine, name: "studio-pc", local: true, online: true, agentName: agent),
        MachineInfo(id: "cloud-box", name: "cloud-box", local: false, online: true, agentName: agent),
    ]

    private static let now = Date().timeIntervalSince1970 * 1000
    private static func ago(_ minutes: Double) -> Double { now - minutes * 60_000 }

    static let sessions: [String: [SessionSummary]] = [
        localMachine: [
            SessionSummary(sessionId: "s-pages", title: "Morning pages", cwd: "/home/wren/notes", lastModified: ago(60 * 3), status: "idle", pinnedAt: ago(60 * 24 * 9)),
            SessionSummary(sessionId: "s-squash", title: "Squash in Bed C", cwd: "/home/wren/garden-app", lastModified: ago(4), live: true, status: "waiting"),
            SessionSummary(sessionId: "s-timer", title: "Watering timer", cwd: "/home/wren/garden-app", lastModified: ago(1), live: true, status: "running"),
            SessionSummary(sessionId: "s-seeds", title: "Seed order for spring", cwd: "/home/wren/garden-app", lastModified: ago(60 * 5), status: "idle"),
            SessionSummary(sessionId: "s-frost", title: "Frost alerts", cwd: "/home/wren/garden-app", lastModified: ago(60 * 26), status: "idle"),
            SessionSummary(sessionId: "s-map", title: "Bed map as a picture", cwd: "/home/wren/garden-app", lastModified: ago(60 * 50), status: "idle"),
            SessionSummary(sessionId: "s-lights", title: "Path lights on a timer", cwd: "/home/wren/garden-app", lastModified: ago(60 * 24 * 4), status: "idle"),
            SessionSummary(sessionId: "s-sunday", title: "Sunday plan", cwd: "/home/wren/notes", lastModified: ago(52), status: "idle"),
            SessionSummary(sessionId: "s-reading", title: "Reading list", cwd: "/home/wren/notes", lastModified: ago(60 * 30), status: "idle"),
            SessionSummary(sessionId: "s-bread", title: "Bread timings", cwd: "/home/wren/recipes", lastModified: ago(60 * 8), status: "idle"),
            SessionSummary(sessionId: "s-quick", title: "Quick question about rsync", cwd: "/home/wren", lastModified: ago(60 * 28), status: "idle"),
            SessionSummary(sessionId: "s-old", title: "Old tomato notes", cwd: "/home/wren/notes", lastModified: ago(60 * 24 * 20), status: "idle", archived: true),
        ],
        "cloud-box": [
            SessionSummary(sessionId: "s-footer", title: "Fix the footer links", cwd: "/srv/site", lastModified: ago(60 * 26), status: "idle"),
            SessionSummary(sessionId: "s-morning", title: "Morning check", cwd: "/srv/site", lastModified: ago(60 * 24 * 3), status: "idle"),
        ],
    ]

    static func feed(_ sessionId: String) -> FeedPage {
        var rows: [FeedRow] = []
        func add(_ kind: String, _ text: String? = nil, _ change: (inout FeedRow) -> Void = { _ in }) {
            var row = FeedRow(id: "r\(rows.count)", kind: kind, turn: "t", text: text)
            row.at = ago(Double(30 - rows.count))
            change(&row)
            rows.append(row)
        }
        add("you", "Can you check the watering timer before I head out? Bed C looked dry this morning.")
        add("thinking") { $0.line = "Look at the schedule first, then the sensor log."; $0.text = $0.line }
        add("tool") { $0.name = "Read"; $0.summary = "schedule.ts"; $0.state = "done" }
        add("tool") {
            $0.name = "Bash"; $0.summary = "npm test -- schedule"; $0.state = "done"
            $0.output = "✓ waters each bed once a day\n✓ skips a bed after rain\n✗ Bed C runs at 05:00 and 05:00\n\n2 passed, 1 failed"
        }
        add("agent", "Found it. Bed C was listed **twice** in the morning slot, so the second run cancelled the first and it never watered.\n\nI've moved it to 06:30, after the squash beds.")
        add("plan") {
            $0.toolId = "p1"
            $0.todos = [FeedRow.Todo(content: "Find why Bed C stayed dry", status: "completed"),
                        FeedRow.Todo(content: "Move Bed C to its own slot", status: "completed"),
                        FeedRow.Todo(content: "Run the tests again", status: "in_progress")]
        }
        add("tool") { $0.name = "Bash"; $0.summary = "npm test"; $0.state = "running" }
        add("end") { $0.ok = true; $0.text = "48s" }
        return FeedPage(rows: rows, more: false, busy: true,
                        backdrop: sessionId == "s-timer" ? Backdrop(file: "demo", name: "Garden at dusk", strength: "clear") : nil)
    }
}
