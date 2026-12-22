import Foundation

// What the app reads from a Resonant server. The shapes follow server/protocol.ts and, for a
// conversation, the message feed (docs/feed.md). Every field the app can live without is
// optional, so a newer server that adds or changes something doesn't stop the app reading it.

/// "local" is the machine the app is connected to; the others are reached through it.
let localMachine = "local"

struct MachineInfo: Codable, Identifiable, Hashable {
    let id: String
    var name: String
    var local: Bool
    var online: Bool
    var error: String?
    var agentName: String?
    var url: String?
    var platform: String?
    /// The commit its Resonant was built from.
    var commit: String?

    /// What the agent there is called.
    var agent: String { agentName ?? "Claude" }
}

struct SessionSummary: Codable, Identifiable, Hashable {
    let sessionId: String
    var title: String
    var cwd: String?
    var lastModified: Double
    var live: Bool?
    /// "idle", "running" (working) or "waiting" (needs you).
    var status: String?
    var home: Bool?
    var archived: Bool?
    var pinnedAt: Double?

    var id: String { sessionId }
    var folder: String { cwd.map(folderName) ?? "No folder" }
}

/// A folder's own name from its path, on Windows machines too ("C:\\Code\\garden-app" is "garden-app").
func folderName(_ path: String) -> String {
    let parts = path.split(whereSeparator: { $0 == "/" || $0 == "\\" })
    return parts.last.map(String.init) ?? path
}

/// A session on one machine: what a conversation screen is opened with.
struct SessionRef: Hashable, Codable {
    let machine: String
    let sessionId: String
    var title: String
}

struct MachinesAnswer: Decodable { let machines: [MachineInfo] }
struct SessionsAnswer: Decodable { let sessions: [SessionSummary] }

/// A conversation's background picture.
struct Backdrop: Codable, Hashable {
    let file: String
    var name: String?
    /// "faint", "soft" (the default) or "clear".
    var strength: String?
    var position: Point?

    struct Point: Codable, Hashable {
        let x: Double
        let y: Double
    }
}

/// Decodes what it can and leaves out what it can't, so one odd row never loses a page.
struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

/// One page of a conversation's history (GET /sessions/<id>/feed).
struct FeedPage: Codable {
    var rows: [FeedRow]
    var from: Int?
    var more: Bool?
    var busy: Bool?
    var cwd: String?
    var backdrop: Backdrop?

    init(rows: [FeedRow], from: Int? = nil, more: Bool? = nil, busy: Bool? = nil, cwd: String? = nil, backdrop: Backdrop? = nil) {
        self.rows = rows
        self.from = from
        self.more = more
        self.busy = busy
        self.cwd = cwd
        self.backdrop = backdrop
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rows = (try? c.decode([Lossy<FeedRow>].self, forKey: .rows))?.compactMap(\.value) ?? []
        from = try? c.decodeIfPresent(Int.self, forKey: .from)
        more = try? c.decodeIfPresent(Bool.self, forKey: .more)
        busy = try? c.decodeIfPresent(Bool.self, forKey: .busy)
        cwd = try? c.decodeIfPresent(String.self, forKey: .cwd)
        backdrop = try? c.decodeIfPresent(Backdrop.self, forKey: .backdrop)
    }
}

/// A live change to a conversation (the socket's "feed" event).
struct FeedUpdate: Decodable {
    var sessionId: String
    var rows: [FeedRow]
    var removed: [String]
    var draftAppend: String?
    var draftReset: Bool
    var reload: Bool

    init(sessionId: String = "", rows: [FeedRow] = [], removed: [String] = [], draftAppend: String? = nil, draftReset: Bool = false, reload: Bool = false) {
        self.sessionId = sessionId
        self.rows = rows
        self.removed = removed
        self.draftAppend = draftAppend
        self.draftReset = draftReset
        self.reload = reload
    }

    private enum CodingKeys: String, CodingKey { case sessionId, rows, removed, draft, reload }
    private struct Draft: Decodable {
        var append: String?
        var reset: Bool?
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        rows = (try? c.decode([Lossy<FeedRow>].self, forKey: .rows))?.compactMap(\.value) ?? []
        removed = (try? c.decodeIfPresent([String].self, forKey: .removed)) ?? []
        let draft = try? c.decodeIfPresent(Draft.self, forKey: .draft)
        draftAppend = draft?.append
        draftReset = draft?.reset ?? false
        reload = (try? c.decodeIfPresent(Bool.self, forKey: .reload)) ?? false
    }
}

/// One thing to draw in a conversation. Which fields are set depends on `kind` (docs/feed.md).
struct FeedRow: Codable, Identifiable, Hashable {
    var id: String
    var kind: String
    var turn: String?
    var at: Double?
    var uuid: String?
    var text: String?
    /// The person's pictures, as data: URLs (on a "you" row).
    var pictures: [String]?
    var files: [String]?
    var heard: [Heard]?
    var model: String?
    var modelName: String?
    var line: String?
    var toolId: String?
    var name: String?
    var summary: String?
    /// running, waiting, done, failed or blocked.
    var state: String?
    var startedAt: Double?
    var endedAt: Double?
    var output: String?
    var cut: Bool?
    var blocked: Blocked?
    var ask: String?
    var agent: AgentInfo?
    var questions: [Question]?
    var answer: String?
    var todos: [Todo]?
    var mime: String?
    var bytes: Double?
    var fileKind: String?
    var path: String?
    var voice: Bool?
    var note: String?
    var artifactId: String?
    var title: String?
    var type: String?
    var mode: String?
    var url: String?
    var action: String?
    var source: String?
    var why: String?
    var prompt: String?
    var warning: Bool?
    var before: Double?
    var after: Double?
    var auto: Bool?
    var active: Bool?
    var failed: String?
    var description: String?
    var status: String?
    var ok: Bool?
    var durationMs: Double?

    struct Heard: Codable, Hashable {
        var name: String?
        var summary: String?
        var ok: Bool?
        var voice: Bool?
        var seconds: Double?
        var words: [Word]?
        var path: String?

        struct Word: Codable, Hashable {
            var at: String?
            var text: String
        }
    }

    struct Blocked: Codable, Hashable {
        var plugin: String?
        var reason: String?
    }

    struct AgentInfo: Codable, Hashable {
        var description: String?
        var type: String?
        var model: String?
        var background: Bool?
        var state: String?
        var steps: Int?
        var durationMs: Double?
        var tokens: Double?
    }

    struct Question: Codable, Hashable {
        var question: String?
        var header: String?
        var options: [Option]?
        var multiSelect: Bool?

        struct Option: Codable, Hashable {
            var label: String
            var description: String?
        }
    }

    struct Todo: Codable, Hashable {
        var content: String
        var status: String?
    }

    enum CodingKeys: String, CodingKey {
        case id, kind, turn, at, uuid, text, pictures, files, heard, model, modelName, line, toolId, name, summary,
             state, startedAt, endedAt, output, cut, blocked, ask, agent, questions, answer, todos, mime, bytes,
             fileKind, path, voice, note, artifactId, title, type, mode, url, action, source, why, prompt, warning,
             before, after, auto, active, failed, description, status, ok, durationMs
    }

    init(id: String, kind: String, turn: String? = nil, text: String? = nil) {
        self.id = id
        self.kind = kind
        self.turn = turn
        self.text = text
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // Each field on its own: one of an unexpected type is left out, not the whole row.
        func o<T: Decodable>(_ key: CodingKeys) -> T? { (try? c.decodeIfPresent(T.self, forKey: key)) ?? nil }
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(String.self, forKey: .kind)
        turn = o(.turn)
        at = o(.at)
        uuid = o(.uuid)
        text = o(.text)
        pictures = o(.pictures)
        files = o(.files)
        heard = o(.heard)
        model = o(.model)
        modelName = o(.modelName)
        line = o(.line)
        toolId = o(.toolId)
        name = o(.name)
        summary = o(.summary)
        state = o(.state)
        startedAt = o(.startedAt)
        endedAt = o(.endedAt)
        output = o(.output)
        cut = o(.cut)
        blocked = o(.blocked)
        ask = o(.ask)
        agent = o(.agent)
        questions = (try? c.decodeIfPresent([Lossy<Question>].self, forKey: .questions))?.compactMap(\.value)
        answer = o(.answer)
        todos = o(.todos)
        mime = o(.mime)
        bytes = o(.bytes)
        fileKind = o(.fileKind)
        path = o(.path)
        voice = o(.voice)
        note = o(.note)
        artifactId = o(.artifactId)
        title = o(.title)
        type = o(.type)
        mode = o(.mode)
        url = o(.url)
        action = o(.action)
        source = o(.source)
        why = o(.why)
        prompt = o(.prompt)
        warning = o(.warning)
        before = o(.before)
        after = o(.after)
        auto = o(.auto)
        active = o(.active)
        failed = o(.failed)
        description = o(.description)
        status = o(.status)
        ok = o(.ok)
        durationMs = o(.durationMs)
    }
}

// MARK: Asking and answering

/// Claude asks to use a tool (or asks you questions). The card sits on the tool call's row when
/// `toolUseId` names one; otherwise it shows above the message box.
struct PermissionAsk: Decodable, Identifiable, Hashable {
    let requestId: String
    var toolName: String?
    var title: String?
    var reason: String?
    var description: String?
    var always: AlwaysOffer?
    var questions: [FeedRow.Question]?
    var toolUseId: String?
    var agent: Agent?

    var id: String { requestId }

    /// What "Allow always" would cover, and where it can be kept.
    struct AlwaysOffer: Decodable, Hashable {
        var what: [String]
        var scope: String
        var scopes: [String]
    }

    struct Agent: Decodable, Hashable {
        var type: String?
        var description: String?
    }
}

/// An MCP server asks you something: a short form, or a page to open (a sign-in, usually).
struct ElicitationAsk: Decodable, Identifiable, Hashable {
    let id: String
    var server: String
    var message: String
    /// "form" or "url".
    var mode: String
    var url: String?
    var title: String?
    var schema: FormSchema?

    /// A flat JSON Schema object: strings, numbers, booleans and choices.
    struct FormSchema: Decodable, Hashable {
        var properties: [String: Field]?
        var required: [String]?

        struct Field: Decodable, Hashable {
            var type: String?
            var title: String?
            var description: String?
            var choices: [String]?
            var choiceNames: [String]?
            var format: String?

            enum CodingKeys: String, CodingKey {
                case type, title, description, format
                case choices = "enum"
                case choiceNames = "enumNames"
            }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                type = try? c.decodeIfPresent(String.self, forKey: .type)
                title = try? c.decodeIfPresent(String.self, forKey: .title)
                description = try? c.decodeIfPresent(String.self, forKey: .description)
                format = try? c.decodeIfPresent(String.self, forKey: .format)
                choices = try? c.decodeIfPresent([String].self, forKey: .choices)
                choiceNames = try? c.decodeIfPresent([String].self, forKey: .choiceNames)
            }
        }
    }
}

/// A message sent while Claude works: "steer" goes in at the next step, "queue" waits for the
/// turn to end and can still be taken back.
struct QueuedMessage: Decodable, Identifiable, Hashable {
    let id: String
    var text: String
    var when: String
    var files: Int?
}

/// A file going with a message, ready to send: base64 data, as the web page sends it.
struct Attachment: Identifiable, Hashable {
    let id = UUID()
    /// "image", "pdf", "text" or "audio".
    var kind: String
    var name: String
    var mediaType: String
    var data: String
    /// A voice note recorded here, and how long it plays.
    var voice = false
    var seconds: Double?
    /// A small picture for the box, for images.
    var preview: Data?

    var json: [String: Any] {
        var out: [String: Any] = ["kind": kind, "name": name, "mediaType": mediaType, "data": data]
        if voice {
            out["voice"] = true
            if let seconds { out["seconds"] = seconds }
        }
        return out
    }
}

/// A folder's subfolders (GET /folder), for choosing where a new session starts.
struct FolderListing: Decodable {
    var path: String
    var parent: String?
    var home: String?
    var dirs: [String]
    var more: Int?
    /// The machine's path separator: "/" or "\\".
    var sep: String?
}

/// The models a machine's Claude Code offers (GET /models), and its defaults.
struct ModelList: Codable {
    var models: [ModelOption]
    var defaults: Defaults?

    struct Defaults: Codable {
        var model: String?
        var effort: String?
    }
}

struct ModelOption: Codable, Identifiable, Hashable {
    /// What to send back: an alias such as "default", or a full model name.
    var value: String
    var displayName: String
    var description: String?
    var efforts: [String]?

    var id: String { value }

    /// "Sonnet 5.5" from "Sonnet 5.5 · Efficient for routine tasks", as the web picker shortens it.
    var shortName: String {
        let head = description?.components(separatedBy: " · ").first?.trimmingCharacters(in: .whitespaces) ?? ""
        return !head.isEmpty && head.count <= 24 && head.contains(where: \.isNumber) ? head : displayName
    }
}
