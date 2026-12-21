import Foundation

// What Home, Command and Keep read from a machine (server/home.ts, home-routes.ts, keep-types.ts).
// As with the rest of Models.swift, anything the app can live without is optional, and lists are
// read row by row so one odd row never loses the page.

private func list<T: Decodable, K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) -> [T] {
    ((try? c.decodeIfPresent([Lossy<T>].self, forKey: key)) ?? nil)?.compactMap(\.value) ?? []
}

// MARK: Home

struct HomeState: Decodable {
    var companion: String
    var mantel: Mantel
    var card: HomeCard?
    var notes: [HomeNote]
    var countdowns: [Countdown]
    var made: [Made]
    var circling: [Circling]

    enum CodingKeys: String, CodingKey { case companion, mantel, card, notes, countdowns, made, circling }

    init(companion: String, mantel: Mantel, card: HomeCard?, notes: [HomeNote], countdowns: [Countdown], made: [Made], circling: [Circling]) {
        self.companion = companion
        self.mantel = mantel
        self.card = card
        self.notes = notes
        self.countdowns = countdowns
        self.made = made
        self.circling = circling
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        companion = (try? c.decode(String.self, forKey: .companion)) ?? "Claude"
        mantel = (try? c.decode(Mantel.self, forKey: .mantel)) ?? Mantel()
        card = try? c.decodeIfPresent(HomeCard.self, forKey: .card)
        notes = list(c, .notes)
        countdowns = list(c, .countdowns)
        made = list(c, .made)
        circling = list(c, .circling)
    }
}

/// The agent's mantel: its orb, face, a line, the room it's in, and how it feels.
struct Mantel: Decodable {
    var orb: OrbInfo?
    var face: String?
    var note: String?
    var room: String?
    var roomSince: String?
    var mood: String?
    var thoughts: String?
    var by: By?
    var updatedAt: String?
}

struct OrbInfo: Decodable, Hashable {
    var colors: [String]?
    /// "resting", "calm", "lively" or "bright"; nil is calm.
    var energy: String?
}

/// Who did something: "you", or "claude" with the session it was in.
struct By: Decodable, Hashable {
    var kind: String
    var sessionId: String?
}

/// Your card: your own orb and face beside the agent's.
struct HomeCard: Decodable {
    var orb: OrbInfo?
    var face: String?
}

struct HomeFile: Decodable, Hashable {
    var id: String
    var name: String?
    var mime: String?
}

struct HomeNote: Decodable, Identifiable, Hashable {
    let id: String
    /// "claude" or "you".
    var from: String
    var text: String?
    var audio: HomeFile?
    var transcript: String?
    var picture: HomeFile?
    var createdAt: String?
    /// Each time it was pinned; the last one with no `down` is up now.
    var pins: [Span]?

    struct Span: Decodable, Hashable {
        var down: Down?
        struct Down: Decodable, Hashable { var at: String? }
    }

    var pinned: Bool { pins?.last.map { $0.down == nil } ?? false }
}

struct Countdown: Decodable, Identifiable, Hashable {
    let id: String
    var label: String
    /// YYYY-MM-DD.
    var date: String

    /// Whole days from today; 0 is today.
    var days: Int? {
        guard let when = Keep.dayFormat.date(from: date) else { return nil }
        let today = Calendar.current.startOfDay(for: Date())
        return Calendar.current.dateComponents([.day], from: today, to: when).day
    }
}

struct Made: Decodable, Identifiable, Hashable {
    let id: String
    var title: String
    var why: String?
    var sessionId: String?
}

struct Circling: Decodable, Identifiable, Hashable {
    let id: String
    var topic: String
    var sessionIds: [String]?
}

// MARK: Command

/// What waits on you on one machine, and how its plan limits stand.
struct CommandView: Decodable {
    var approvals: [Approval]
    var asks: [Ask]
    var signIns: [SignIn]
    var limits: [PlanLimit]
    var pins: [HomePin]

    enum CodingKeys: String, CodingKey { case approvals, asks, signIns, limits, pins }

    init(approvals: [Approval] = [], asks: [Ask] = [], signIns: [SignIn] = [], limits: [PlanLimit] = [], pins: [HomePin] = []) {
        self.approvals = approvals
        self.asks = asks
        self.signIns = signIns
        self.limits = limits
        self.pins = pins
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        approvals = list(c, .approvals)
        asks = list(c, .asks)
        signIns = list(c, .signIns)
        limits = list(c, .limits)
        pins = list(c, .pins)
    }

    var waiting: Int { approvals.count + asks.count + signIns.count + pins.filter { $0.kind == "needs-you" }.count }

    struct Approval: Decodable, Hashable {
        var sessionId: String
        var cwd: String?
        var request: PermissionAsk
    }

    struct Ask: Decodable, Hashable {
        var sessionId: String
        var ask: ElicitationAsk
    }

    struct SignIn: Decodable, Hashable {
        var name: String
        var status: String
        var sessionId: String
    }
}

/// How much of a plan window is used (Claude Code reports it as sessions run).
struct PlanLimit: Decodable, Hashable {
    var type: String
    var status: String?
    var utilization: Double?
    var resetsAt: String?
}

/// Something the agent pinned on Command: needs you, a status, or a note.
struct HomePin: Decodable, Identifiable, Hashable {
    let id: String
    var kind: String
    var title: String
    var body: String?
    var sessionId: String?
}

// MARK: Keep

enum Keep {
    static let dayFormat: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    struct Kind: Hashable {
        let kind: String
        let label: String
        let icon: String
    }

    /// The care that's counted in the ribbon, in the web page's order and words.
    static let countKinds = [
        Kind(kind: "meal", label: "Meals", icon: "fork.knife"), Kind(kind: "water", label: "Water", icon: "drop"),
        Kind(kind: "sleep", label: "Sleep", icon: "moon"), Kind(kind: "shower", label: "Shower", icon: "shower"),
        Kind(kind: "hygiene", label: "Hygiene", icon: "mouth"), Kind(kind: "movement", label: "Movement", icon: "figure.walk"),
        Kind(kind: "medication", label: "Medication", icon: "pills"),
    ]
    /// Rated 1 to 5.
    static let scaleKinds = [
        Kind(kind: "mood", label: "Mood", icon: "face.smiling"), Kind(kind: "energy", label: "Energy", icon: "bolt"),
        Kind(kind: "wellbeing", label: "Wellbeing", icon: "leaf"),
    ]

    static func label(_ kind: String) -> String {
        countKinds.first { $0.kind == kind }?.label ?? scaleKinds.first { $0.kind == kind }?.label ?? "Other care"
    }
}

/// A day of the Keep's Ledger, as you see it. A part that couldn't be read is left out.
struct LedgerDay: Decodable {
    var day: String
    var today: String?
    var care: [CareEntry]
    var routines: [KeepRoutine]
    var doors: [KeepDoor]
    var pairs: Pairs?
    var tally: Tally?
    var rules: [KeepRule]
    var cycle: CycleView?
    var pets: [KeepPet]
    var weekly: WeekView?
    var strip: Strip?

    enum CodingKeys: String, CodingKey { case day, today, care, routines, doors, pairs, tally, rules, cycle, pets, weekly, strip }

    init(day: String, care: [CareEntry] = [], routines: [KeepRoutine] = [], doors: [KeepDoor] = [], pairs: Pairs? = nil, tally: Tally? = nil,
         rules: [KeepRule] = [], cycle: CycleView? = nil, pets: [KeepPet] = [], weekly: WeekView? = nil, strip: Strip? = nil) {
        self.day = day
        self.care = care
        self.routines = routines
        self.doors = doors
        self.pairs = pairs
        self.tally = tally
        self.rules = rules
        self.cycle = cycle
        self.pets = pets
        self.weekly = weekly
        self.strip = strip
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = (try? c.decode(String.self, forKey: .day)) ?? ""
        today = try? c.decodeIfPresent(String.self, forKey: .today)
        care = list(c, .care)
        routines = list(c, .routines)
        doors = list(c, .doors)
        pairs = try? c.decodeIfPresent(Pairs.self, forKey: .pairs)
        tally = try? c.decodeIfPresent(Tally.self, forKey: .tally)
        rules = list(c, .rules)
        cycle = try? c.decodeIfPresent(CycleView.self, forKey: .cycle)
        pets = list(c, .pets)
        weekly = try? c.decodeIfPresent(WeekView.self, forKey: .weekly)
        strip = try? c.decodeIfPresent(Strip.self, forKey: .strip)
    }

    /// A win, and one true thing: one of each a day, from each of you.
    struct Pairs: Decodable {
        var win: Both
        var truth: Both

        enum CodingKeys: String, CodingKey {
            case win
            case truth = "true"
        }

        struct Both: Decodable {
            var you: Word?
            var agent: Word?
        }

        struct Word: Decodable {
            var text: String
        }
    }

    struct Tally: Decodable {
        var open: [Owed]
    }

    struct Strip: Decodable {
        var slips: [Slip]
        var want: Wants?

        struct Wants: Decodable {
            var you: Want?
            var agent: Want?
        }
    }
}

struct CareEntry: Decodable, Identifiable, Hashable {
    let id: String
    var kind: String
    var time: String
    var value: Double?
    var note: String?
    var label: String?
    var by: By?
}

struct KeepRoutine: Decodable, Identifiable, Hashable {
    let id: String
    var label: String
    /// The care it's about, or nil for a plain routine that's simply ticked.
    var kind: String?
    var from: String?
    var to: String?
    var status: Status?

    struct Status: Decodable, Hashable {
        /// "done", "skipped", "pending", "later" or "missed".
        var state: String
        var time: String?
        var until: String?
    }
}

struct KeepDoor: Decodable, Identifiable, Hashable {
    let id: String
    var label: String
    var tick: Tick?

    struct Tick: Decodable, Hashable {
        var time: String?
        var note: String?
    }
}

struct Owed: Decodable, Identifiable, Hashable {
    let id: String
    var what: String
    /// "you" or "agent".
    var owes: String
}

struct KeepRule: Decodable, Identifiable, Hashable {
    let id: String
    var text: String
}

struct CycleView: Decodable, Hashable {
    var cycleDay: Int?
    var next: Next?

    struct Next: Decodable, Hashable {
        var around: String?
    }
}

struct KeepPet: Decodable, Identifiable, Hashable {
    let id: String
    var name: String
    var kind: String?
}

struct WeekView: Decodable {
    var open: Bool?
    var question: Question?
    var you: Answer?
    var agent: Answer?

    struct Question: Decodable {
        var question: String
    }

    /// An answer you can read, or one sealed until both of you have answered.
    struct Answer: Decodable {
        var text: String?
        var sealed: Bool?
    }
}

struct Slip: Decodable, Identifiable, Hashable {
    let id: String
    var time: String?
    var text: String
    var heart: Heart?

    struct Heart: Decodable, Hashable {
        var at: String?
    }
}

struct Want: Decodable, Hashable {
    var text: String
}
