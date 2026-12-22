import Foundation

// Made-up content for `-demo YES` (the screenshots) and for the Home tab until it's connected.
// The names are stand-ins: an agent called Wren, machines called studio-pc and cloud-box.

enum Demo {
    static let agent = "Wren"

    /// `-demoSlow YES`: conversations open as they do over a network, the saved copy first and the
    /// rest a moment later (the flip-book uses it).
    static let slow = UserDefaults.standard.bool(forKey: "demoSlow")

    /// `-openWork YES`: finished work starts unfolded (a screenshot uses it).
    static let openWork = UserDefaults.standard.bool(forKey: "openWork")

    static let machines: [MachineInfo] = [
        MachineInfo(id: localMachine, name: "studio-pc", local: true, online: true, agentName: agent, platform: "win32", commit: "4f2c1ab"),
        MachineInfo(id: "cloud-box", name: "cloud-box", local: false, online: true, agentName: agent, url: "https://cloud-box.example.ts.net", platform: "linux", commit: "4f2c1ab"),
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
            SessionSummary(sessionId: "s-dry", title: "Why Bed C dries out", cwd: "/home/wren/garden-app", lastModified: ago(60 * 70), status: "idle"),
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

    static let models = ModelList(
        models: [
            ModelOption(value: "default", displayName: "Default", description: "Opus 5.5 · Most capable for complex work", efforts: ["low", "medium", "high", "xhigh", "max"]),
            ModelOption(value: "sonnet", displayName: "Sonnet", description: "Sonnet 5.5 · Efficient for routine tasks", efforts: ["low", "medium", "high"]),
            ModelOption(value: "haiku", displayName: "Haiku", description: "Haiku 5.5 · Fastest for quick answers", efforts: []),
        ],
        defaults: .init(model: "default", effort: "high"))

    static func folder(_ path: String?) -> FolderListing {
        let here = path ?? "/home/wren"
        let dirs = here == "/home/wren" ? ["garden-app", "notes", "recipes", "photos", "letters"] : ["src", "docs", "tests"]
        return FolderListing(path: here, parent: here == "/home/wren" ? "/home" : "/home/wren", home: "/home/wren", dirs: dirs, more: 0)
    }

    static func permissions(_ sessionId: String) -> [PermissionAsk] {
        switch sessionId {
        case "s-squash":
            return [PermissionAsk(requestId: "p1", toolName: "Bash", title: "Run a command", reason: nil,
                                  description: "Clears the old build and builds the app again.",
                                  always: .init(what: ["commands starting `npm run build`"], scope: "project", scopes: ["session", "project"]),
                                  questions: nil, toolUseId: "t-build")]
        case "s-seeds":
            return [PermissionAsk(requestId: "q1", toolName: "AskUserQuestion", questions: questionRow.questions, toolUseId: "t-ask")]
        default:
            return []
        }
    }

    private static let questionRow: FeedRow = {
        var row = FeedRow(id: "q", kind: "question", turn: "t")
        row.toolId = "t-ask"
        row.state = "waiting"
        row.ask = "q1"
        row.questions = [FeedRow.Question(question: "Which seeds should go in the spring order?", header: "Seeds",
                                          options: [.init(label: "Squash and beans", description: "The two beds that did best"),
                                                    .init(label: "Everything from last year", description: "Same order as before"),
                                                    .init(label: "Only herbs", description: "Keep it small this time")],
                                          multiSelect: false)]
        return row
    }()

    static func feed(_ sessionId: String) -> FeedPage {
        var rows: [FeedRow] = []
        func add(_ kind: String, _ text: String? = nil, _ change: (inout FeedRow) -> Void = { _ in }) {
            var row = FeedRow(id: "r\(rows.count)", kind: kind, turn: "t", text: text)
            row.at = ago(Double(30 - rows.count))
            change(&row)
            rows.append(row)
        }
        if sessionId == "s-squash" {
            add("you", "The squash in Bed C are crowding the path. Can you move them to the new layout and rebuild the map?")
            add("tool") { $0.name = "Edit"; $0.summary = "beds.ts"; $0.state = "done" }
            add("agent", "I've moved the squash two rows back so the path stays clear. Next I'll rebuild the map so the picture matches.")
            add("tool") { $0.toolId = "t-build"; $0.name = "Bash"; $0.summary = "rm -rf build && npm run build"; $0.state = "waiting"; $0.ask = "p1" }
            return FeedPage(rows: rows, more: false, busy: true, backdrop: nil)
        }
        if sessionId == "s-frost" {
            add("you", "How do the frost alerts work now? Short version please.")
            add("agent", """
            ## How frost alerts work

            Each evening the app checks the forecast and warns you when it dips **below 2 °C**:

            1. Fetch tomorrow's low at 18:00
            2. Compare it with each bed's limit
               - squash and beans: 4 °C
               - herbs: 0 °C
            3. Send one alert, not one per bed

            | Bed | Limit | Cover |
            |-----|-------|-------|
            | A | 4 °C | fleece |
            | C | 0 °C | none |

            The check lives in `frost.ts`:

            ```ts
            if (low < bed.limit) alerts.push(bed.name)
            ```

            > Tip: covers go on before sunset, not after.

            - [x] Alerts at 18:00
            - [ ] Text message as well
            """)
            return FeedPage(rows: rows, more: false, busy: false, backdrop: nil)
        }
        if sessionId == "s-dry" {
            // Long messages, to see how they read: prose, headings, lists and bold labels.
            add("you", """
            Can you look at why Bed C keeps drying out? I've been watering it more than the others and it still looks tired by the afternoon, and the squash has more or less stopped growing since the warm week. Bed D right next to it is the opposite, the herbs are going yellow and the soil feels wet even when I skip a day.

            I wrote most of it down in the notes, and the sensor should have the rest. I don't mind changing the timer but I'd like to know what's going on first.
            """)
            add("tool") { $0.name = "Read"; $0.summary = "notes/july.md"; $0.state = "done" }
            add("agent", """
            I read all three seasons of notes and the sensor log before answering, because the short version of this ("water less") turned out to be wrong. Bed C isn't dry because it gets too little water. It's dry because it gets it at the wrong hour, and the slope sends most of it to Bed D before the soil can take it in. That's also why the squash looked fine in June and then stopped growing the week the mornings got warm.

            What I'd do is change the timing first and leave the amounts alone for two weeks. If we change both at once, we won't know which one helped, and we'd be guessing again in August.

            ## What the notes say

            **Bed A** is the easy one. It holds water for two days after rain, the beans have never wilted there, and the sensor agrees with what you wrote down by hand.

            **Bed C** is the odd one. You watered it more often than any other bed, 14 times in July, and it still read below `limit.dry` on nine of those days. The `schedule.ts` file explains it:

            - The timer runs at 11:30, when the bed is in full sun and most of the water is gone by lunch.
            - It shares a valve with Bed D, so when both are open each gets half the pressure.
            - The second run was cancelled by the first:
              - both were called `morning`
              - the timer keeps only one run per name

            **Bed D** gets everything Bed C loses. That's why the herbs there went yellow, which looked like hunger in the photos but reads like wet feet in the log.

            ### The order I'd do it in

            1. Move Bed C to 06:30 and give its run a name of its own.

            2. Close the shared valve for Bed D while Bed C is on, so the pressure isn't split.

               This one needs you at the tap once. I can't see the valve from here.

            3. Wait two weeks, then compare the log with the last fortnight of July.

            > The squash can take a dry week. It can't take wet roots and a hot afternoon.

            If the numbers haven't moved by then, the slope is the next thing to look at, and that's a spade job, not a timer job. A low ridge along the bottom edge would hold the water long enough to sink in, and it's an afternoon's work.

            I haven't changed anything yet. Say go and I'll do the first step now, or tell me if you'd rather move the squash instead.
            """)
            add("you", "Go. Timing first, and leave the amounts alone. Then show me the draft for the newsletter with your notes in it.")
            add("agent", """
            #### Annotated draft (about 300 words without the brackets)

            **[PART 1, THE SETTING (~60 words): opens with every shared garden, so it doesn't land in the "allotments" drawer.]**
            As shared gardens take on longer seasons, common tools and gardeners who stay for years, the plots themselves are moving from a weekend hobby to something closer to a neighbourhood *[notes, 14 May: covers schoolyards, rooftops, verges]*. At the same time, new town rules, most notably the watering permits, ask each garden to name one person who answers for all of it *[permit form, section 2]*.

            **[PART 2, THE GAP (~90 words): shows that all three guides look only one way.]**
            The guides we have look at that arrangement almost entirely from one side: protecting the street from the garden, or holding the named person to account *for* whatever the garden does *[club letter, June]*. In *The Shared Plot*, the right to stay is written as a favour to the gardener *[chapter 4]*; the permit describes a garden by its tap rather than its history, and lets the town close it with no duty to help it recover *[permit, 31 mentions of "close", none of "repair"]*.

            **[PART 3, THE QUESTION (~40 words): one sentence, no hedging.]**
            What does the street owe a garden it has been eating from for ten years?

            Say if you'd like the brackets gone and I'll make a clean copy.
            """)
            return FeedPage(rows: rows, more: false, busy: false, backdrop: nil)
        }
        if sessionId == "s-map" {
            // A long one: more rows than are drawn at first.
            for week in 1 ... 24 {
                add("you", "Week \(week): add what I planted to the bed map, please.")
                add("thinking") { $0.line = "Read the notes for week \(week), then place each bed."; $0.text = $0.line }
                add("tool") { $0.name = "Read"; $0.summary = "notes/week-\(week).md"; $0.state = "done"; $0.output = "Bed A: beans\nBed C: squash" }
                add("tool") {
                    $0.name = week.isMultiple(of: 3) ? "mcp__garden_almanac__look_up_planting_calendar" : "Edit"
                    $0.summary = "map/week-\(week).svg"
                    $0.state = "done"
                }
                add("agent", week.isMultiple(of: 2)
                    ? "Week \(week) is on the map. The beans went along the fence and the squash took the far end of **Bed C**, where it has room to run without crowding the path.\n\n- Bed A: beans\n- Bed C: squash\n- Bed D: left empty for now"
                    : "Done: week \(week) is on the map.")
            }
            add("question") {
                $0.toolId = "t-label"
                $0.state = "done"
                $0.questions = [FeedRow.Question(question: "How should the beds be labelled?", header: "Labels",
                                                 options: [.init(label: "Names", description: "Bed A, Bed B"), .init(label: "What grows there", description: "Beans, squash")],
                                                 multiSelect: false)]
                $0.answer = "Your questions have been answered: \"How should the beds be labelled?\"=\"What grows there\". You can now continue with these answers in mind."
            }
            add("agent", """
            Labelled by what grows there.
            ---
            | Bed | Label | Why |
            |-----|-------|-----|
            | A | Beans | They come back to the same fence each spring, so the label stays true for years |
            | C | Squash | Set in `labels.ts` |
            """)
            return FeedPage(rows: rows, more: false, busy: false, backdrop: Backdrop(file: "demo", name: "Garden at dusk", strength: "soft"))
        }
        if sessionId == "s-seeds" {
            add("you", "Let's get the spring seed order in before the sale ends.")
            add("agent", "Happy to. One thing first, so I don't order what you don't want:")
            rows.append(questionRow)
            return FeedPage(rows: rows, more: false, busy: true, backdrop: nil)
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

    // MARK: Home, Command and Keep

    private static func iso(_ minutesAgo: Double) -> String {
        ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: -minutesAgo * 60))
    }

    private static func inDays(_ n: Int) -> String {
        Keep.dayFormat.string(from: Calendar.current.date(byAdding: .day, value: n, to: Date())!)
    }

    static var home: HomeState {
        HomeState(
            companion: agent,
            mantel: Mantel(orb: OrbInfo(colors: ["amber"], energy: "calm"), face: "(˘ᵕ˘)",
                           note: "Morning. The beds plan is done; I left the watering timer running its tests.",
                           room: "hearth", roomSince: iso(140), mood: "Quiet and pleased.",
                           thoughts: "Bed C is going to look good with the squash along the path.", updatedAt: iso(40)),
            card: HomeCard(orb: OrbInfo(colors: ["lavender", "teal"], energy: "resting"), face: nil),
            notes: [
                HomeNote(id: "n1", from: "claude", text: "Left the frost covers by the shed door, in case tonight dips.", createdAt: iso(70), pins: [.init(down: nil)]),
                HomeNote(id: "n2", from: "you", text: "Thank you for sorting the timer. Seeds come Thursday!", createdAt: iso(30)),
                HomeNote(id: "n3", from: "claude", text: "The bed map is drawn. It's in the garden-app folder.", createdAt: iso(60 * 20)),
            ],
            countdowns: [
                Countdown(id: "c1", label: "Seed swap", date: inDays(12)),
                Countdown(id: "c2", label: "First frost (guess)", date: inDays(30)),
            ],
            made: [Made(id: "m1", title: "Bed map", why: "So the squash have room", sessionId: "s-squash")],
            circling: [Circling(id: "o1", topic: "Watering when it's dry for a week", sessionIds: ["s-timer", "s-frost"])])
    }

    static var command: CommandView {
        CommandView(
            approvals: [
                .init(sessionId: "s-squash", cwd: "/home/wren/garden-app", request: permissions("s-squash")[0]),
            ],
            signIns: [.init(name: "calendar", status: "needs-auth", sessionId: "s-seeds")],
            limits: [PlanLimit(type: "five_hour", status: "allowed", utilization: 0.42, resetsAt: ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: 2 * 3600)))],
            pins: [HomePin(id: "pin1", kind: "status", title: "Seed order goes in Friday", body: "I'll ask before paying.", sessionId: "s-seeds")])
    }

    static var ledger: LedgerDay {
        LedgerDay(
            day: inDays(0),
            care: [
                CareEntry(id: "e1", kind: "meal", time: "08:10", value: nil, note: "Porridge"),
                CareEntry(id: "e2", kind: "meal", time: "13:05"),
                CareEntry(id: "e3", kind: "water", time: "09:00", value: 1),
                CareEntry(id: "e4", kind: "water", time: "11:20", value: 1),
                CareEntry(id: "e5", kind: "water", time: "14:40", value: 1),
                CareEntry(id: "e6", kind: "sleep", time: "07:30", value: 7.5),
                CareEntry(id: "e7", kind: "medication", time: "09:02"),
                CareEntry(id: "e8", kind: "mood", time: "12:00", value: 4),
            ],
            routines: [
                KeepRoutine(id: "r1", label: "Morning tablets", kind: "medication", from: "08:00", to: "10:00", status: .init(state: "done", time: "09:02")),
                KeepRoutine(id: "r2", label: "Water the seedlings", kind: nil, from: nil, to: nil, status: .init(state: "pending")),
                KeepRoutine(id: "r3", label: "Evening walk", kind: "movement", from: "18:00", to: "20:00", status: .init(state: "later")),
            ],
            doors: [
                KeepDoor(id: "d1", label: "Opened the curtains", tick: .init(time: "07:45")),
                KeepDoor(id: "d2", label: "Stepped outside", tick: nil),
            ],
            pairs: .init(win: .init(you: .init(text: "Finished the seed list"), agent: .init(text: "The timer tests pass")),
                         truth: .init(you: nil, agent: .init(text: "I like the quiet mornings here"))),
            tally: .init(open: [Owed(id: "t1", what: "A walk around the allotment", owes: "agent")]),
            rules: [KeepRule(id: "u1", text: "No screens after eleven")],
            weekly: WeekView(open: true, question: .init(question: "What made this week feel like home?"), you: nil, agent: .init(text: nil, sealed: true)),
            strip: .init(slips: [Slip(id: "sl1", time: "06:40", text: "Morning. The kettle's your first job, then the seedlings.", heart: nil)],
                         want: .init(you: nil, agent: Want(text: "To see the bed map printed out"))))
    }
}
