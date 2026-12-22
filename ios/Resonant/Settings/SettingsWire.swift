import Foundation

/// What Settings reads from a machine, as server/protocol.ts shapes it. Fields that came with a
/// later Resonant are optional: a machine without one says "update it to use this" instead.
enum Wire {
    struct Defaults: Codable, Equatable {
        var model: String?
        var effort: String?
        var mode: String?
    }

    struct MachineSettings: Decodable {
        var defaults: Defaults?
        var claudeDefaults: Defaults?
        var idleCloseMinutes: Int?
        var liveWindowMinutes: Int?
        var modPanes: Bool?
        var timeZone: String?
        var agentName: String?
        var tellAgent: Bool?
        var contextNote: String?
        var homeNote: Bool?
        var claudeArtifacts: Bool?
        var noResume: [String]?
        var carryOn: Bool?
        var voiceListening: String?
        var speechModel: String?
        var speechModels: [SpeechModel]?
        var speechStatus: String?
    }

    struct SpeechModel: Decodable, Identifiable {
        let id: String
        let label: String
        var mb: Int?
        var english: Bool?
        var installed: Bool?
        var recommended: Bool?
    }

    struct Orientation: Decodable { let text: String }

    // MARK: Routines

    struct Routines: Decodable {
        var routines: [Routine]
        var timeZone: String?
    }

    struct Routine: Decodable, Identifiable {
        let id: String
        var name: String
        var prompt: String?
        var enabled: Bool
        var schedule: Schedule?
        var target: Target?
        var nextRun: String?
        var lastRunAt: String?
        var waitingReason: String?
        var done: Bool?

        struct Target: Decodable {
            var kind: String?
            var cwd: String?
            var sessionId: String?
        }
    }

    struct Schedule: Decodable {
        var kind: String?
        var cron: String?
        var at: String?
        var conditions: [Condition]?
        var cooldownMinutes: Int?

        struct Condition: Decodable {
            var type: String
            var minutes: Int?
            var after: String?
            var before: String?
            var days: [String]?
        }
    }

    // MARK: Tools

    struct Extensions: Decodable {
        var folder: String?
        var home: String?
        var mcp: [McpServer]
        var skills: [Skill]
        var agents: [Agent]?
        var plugins: [Plugin]
        var openSessions: Int?
    }

    struct McpServer: Decodable, Identifiable {
        let name: String
        var status: String
        var source: String
        var transport: String?
        var target: String?
        var error: String?
        var version: String?
        var tools: [Tool]?
        var plugin: String?
        var id: String { name }

        /// A plugin's server is called "plugin:<plugin>:<name>".
        var shortName: String {
            guard plugin != nil, name.hasPrefix("plugin:") else { return name }
            return name.split(separator: ":", maxSplits: 2).last.map(String.init) ?? name
        }

        struct Tool: Decodable, Identifiable {
            let name: String
            var description: String?
            var id: String { name }
        }
    }

    struct Skill: Decodable, Identifiable {
        let name: String
        var description: String?
        var source: String
        var plugin: String?
        var state: String
        var id: String { source + "/" + (plugin ?? "") + "/" + name }
    }

    struct Agent: Decodable, Identifiable {
        let name: String
        var description: String?
        var id: String { name }
    }

    struct Plugin: Decodable, Identifiable {
        let id: String
        let name: String
        var marketplace: String?
        var version: String?
        var scope: String?
        var enabled: Bool
        /// "marketplace", "builtin" or "folder".
        var kind: String
        var description: String?
        var errors: [String]?
    }

    struct PluginAnswer: Decodable { var ok: Bool? }

    // MARK: Terminal, Keep, usage

    struct Terminals: Decodable {
        var available: Bool
        var unavailable: String?
        var allowed: Bool
        var viaPeer: Bool?
        var enabled: Bool
        var peers: Bool
        var shell: String?
        var shells: [Shell]
        var terminals: [Open]

        struct Shell: Decodable, Identifiable {
            let id: String
            let label: String
        }

        struct Open: Decodable, Identifiable {
            let id: String
            var title: String
            var cwd: String
            var createdAt: Double?
            var exitCode: Int?
        }
    }

    struct Keep: Decodable {
        var on: Bool
        var shelves: [String]
        var note: Bool?
    }

    struct Usage: Decodable {
        var total: Totals
        var sessions: [Session]?

        struct Session: Decodable, Identifiable {
            let sessionId: String
            var usage: Totals
            var id: String { sessionId }
        }

        struct Totals: Decodable {
            var input: Double
            var output: Double
            var cacheRead: Double
            var cacheWrite5m: Double
            var cacheWrite1h: Double
            var costUsd: Double
            var messages: Int
        }
    }

    // MARK: Hearing and speaking

    struct VoiceServer: Decodable {
        var connected: Bool
        var server: String?
        var url: String?
        var keyName: String?
        var on: Bool?
        var status: Status?

        struct Status: Decodable {
            /// "on", "paused", "off" or "refused".
            var state: String
            var card: String?
            var why: String?
        }
    }

    struct VoiceTest: Decodable {
        var ok: Bool
        var message: String
        var info: VoiceServer?
    }

    struct Speaking: Decodable {
        /// "off", "voice-server" or "elevenlabs".
        var choice: String
        var elevenlabs: ElevenLabs
        var elevenlabsModels: [Model]?

        struct ElevenLabs: Decodable {
            var hasKey: Bool
            var voiceId: String
            var model: String
        }

        struct Model: Decodable, Identifiable {
            let id: String
            let label: String
        }
    }

    // MARK: Diagnostics

    struct Diagnostics: Decodable {
        var machine: String?
        var hostname: String?
        var pid: Int?
        var startedAt: Double
        var now: Double
        var node: String?
        var platform: String?
        var arch: String?
        var clod: Build
        var sdk: Sdk?
        var lastStop: LastStop?
        var lastCrash: Crash?
        var carried: [Carried]?
        var sessions: [Running]
        var clientErrors: [PageError]?
        var log: [Line]?

        struct Sdk: Decodable {
            var version: String
            var claudeCodeVersion: String?
        }

        struct LastStop: Decodable {
            var at: Double?
            var how: String
            var detail: String?
        }

        struct Crash: Decodable {
            var at: Double
            var message: String
            var stack: String?
        }

        struct Carried: Decodable, Identifiable {
            let sessionId: String
            var title: String?
            var carried: Bool
            var reason: String?
            var queued: Int?
            var id: String { sessionId }
        }

        struct Running: Decodable {
            var sessionId: String?
            var title: String
            var cwd: String
            var status: String
            var mode: String?
            var model: String?
            var lastActivity: Double
            var turnSince: Double?
            var waiting: Int?
        }

        struct PageError: Decodable {
            var at: Double
            var `where`: String?
            var message: String
        }

        struct Line: Decodable {
            var at: Double?
            var stream: String
            var text: String
        }
    }

    struct Build: Decodable {
        var version: String
        var commit: String?
    }

    // MARK: Claude Code, machines, devices

    struct Versions: Decodable {
        var clod: Build
        var builtin: BuiltIn
        var cli: Cli
        var canRestart: Bool?
        var busy: Bool?
        var job: Job?

        struct BuiltIn: Decodable {
            var version: String?
            var sdk: String?
            var latest: String?
            var source: String?
            var repo: String?
            var note: String?
        }

        struct Cli: Decodable {
            var version: String?
            var latest: String?
        }

        struct Job: Decodable {
            var target: String
            /// "running", "done" or "failed".
            var state: String
            var output: String?
            var modPanesAtRisk: [String]?
        }
    }

    struct AddedMachine: Decodable { let machine: MachineInfo }
    struct ForgotMachine: Decodable { var revoked: Bool? }

    /// Another machine that may reach this one, or an iPhone with a key.
    struct KeyHolder: Decodable, Identifiable {
        let id: String
        var name: String
        var createdAt: Double?
        var lastUsedAt: Double?
        var current: Bool?
    }

    struct Peers: Decodable { var peers: [KeyHolder] }
    struct Devices: Decodable { var devices: [KeyHolder] }

    /// For answers nothing is read from.
    struct Nothing: Decodable { init(from decoder: Decoder) {} }
}
