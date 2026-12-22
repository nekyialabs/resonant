import Foundation
import Observation
import UIKit

/// Home, Command and Keep for the Home tab. Home and Keep are one machine's (the one picked at the
/// top, the connected one to start); Command gathers what waits on you from every machine.
/// They load when shown, and again when a machine says something there changed.
@MainActor
@Observable
final class HomeModel {
    private weak var app: AppModel?

    /// The machine Home and Keep show.
    var machine: String {
        didSet { UserDefaults.standard.set(machine, forKey: "home.machine") }
    }
    var home: HomeState?
    var roomPicture: UIImage?
    /// By machine.
    var command: [String: CommandView] = [:]
    var ledger: LedgerDay?
    /// Why the Keep can't be shown (it's off on this machine, say).
    var keepNote: String?
    var error: String?
    var loading = false

    init(app: AppModel) {
        self.app = app
        let saved = UserDefaults.standard.string(forKey: "home.machine") ?? localMachine
        machine = app.machines.contains { $0.id == saved } ? saved : localMachine
    }

    private var demo: Bool { app?.demo ?? false }
    private var base: String { ResonantAPI.base(machine) }

    var agentName: String {
        home?.companion ?? app?.machines.first { $0.id == machine }?.agentName ?? "Your agent"
    }

    /// Everything waiting on you, on every machine.
    var waiting: Int { command.values.reduce(0) { $0 + $1.waiting } }

    // MARK: Loading

    func loadHome() async {
        if demo {
            if home == nil { home = Demo.home }
            return
        }
        guard let api = app?.api else { return }
        struct Answer: Decodable { let home: HomeState }
        do {
            let answer: Answer = try await api.get(base + "/home")
            let room = answer.home.mantel.room
            if room != home?.mantel.room { roomPicture = nil }
            home = answer.home
            error = nil
            if let room, roomPicture == nil, let data = try? await api.data(base + "/home/rooms/" + room) {
                roomPicture = UIImage(data: data)
            }
        } catch {
            if home == nil { self.error = AppModel.say(error) }
        }
    }

    func loadCommand() async {
        if demo {
            if command.isEmpty { command = [localMachine: Demo.command] }
            return
        }
        guard let app, let api = app.api else { return }
        var found: [String: CommandView] = [:]
        await withTaskGroup(of: (String, CommandView?).self) { group in
            for machine in app.machines where machine.online {
                group.addTask { [api] in
                    let view: CommandView? = try? await api.get(ResonantAPI.base(machine.id) + "/command")
                    return (machine.id, view)
                }
            }
            for await (id, view) in group {
                if let view { found[id] = view }
            }
        }
        command = found
    }

    func loadKeep() async {
        if demo {
            if ledger == nil { ledger = Demo.ledger }
            return
        }
        guard let api = app?.api else { return }
        do {
            struct Answer: Decodable { let ledger: LedgerDay }
            let answer: Answer = try await api.get(base + "/keep/ledger")
            ledger = answer.ledger
            keepNote = nil
        } catch {
            ledger = nil
            keepNote = AppModel.say(error)
        }
    }

    // MARK: Home

    func addNote(_ text: String) async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        if demo {
            home?.notes.insert(HomeNote(id: UUID().uuidString, from: "you", text: words, createdAt: ISO8601DateFormatter().string(from: Date())), at: 0)
            return
        }
        await write { try await $0.post(self.base + "/home/notes", json: ["text": words]) }
        await loadHome()
    }

    func setPinned(_ note: HomeNote, _ pinned: Bool) async {
        await write { _ = try await $0.data(self.base + "/home/notes/\(note.id)", method: "PATCH", json: ["pinned": pinned]) }
        await loadHome()
    }

    func remove(_ note: HomeNote) async {
        home?.notes.removeAll { $0.id == note.id }
        await write { _ = try await $0.data(self.base + "/home/notes/\(note.id)", method: "DELETE") }
        await loadHome()
    }

    func addCountdown(_ label: String, _ date: Date) async {
        let day = Keep.dayFormat.string(from: date)
        if demo {
            home?.countdowns.append(Countdown(id: UUID().uuidString, label: label, date: day))
            return
        }
        await write { try await $0.post(self.base + "/home/countdowns", json: ["label": label, "date": day]) }
        await loadHome()
    }

    func remove(_ countdown: Countdown) async {
        home?.countdowns.removeAll { $0.id == countdown.id }
        await write { _ = try await $0.data(self.base + "/home/countdowns/\(countdown.id)", method: "DELETE") }
        await loadHome()
    }

    // MARK: Command

    /// Allow or deny from Command, without opening the session.
    func answer(_ approval: CommandView.Approval, on machine: String, allow: Bool, always: String? = nil) {
        command[machine]?.approvals.removeAll { $0.request.requestId == approval.request.requestId }
        guard let app, !demo else { return }
        var message: [String: Any] = ["type": "permission", "sessionId": approval.sessionId, "requestId": approval.request.requestId, "allow": allow]
        if let always { message["always"] = always }
        app.socket(for: machine)?.send(message)
        Task {
            try? await Task.sleep(for: .seconds(1.5))
            await loadCommand()
        }
    }

    /// Asks the session that saw it to connect the MCP server again (a sign-in opens there if needed).
    func reconnect(_ signIn: CommandView.SignIn, on machine: String) {
        guard let app, !demo else { return }
        app.socket(for: machine)?.send(["type": "mcp", "sessionId": signIn.sessionId, "action": "reconnect", "name": signIn.name])
        Task {
            try? await Task.sleep(for: .seconds(3))
            await loadCommand()
        }
    }

    func dismiss(_ pin: HomePin, on machine: String) async {
        command[machine]?.pins.removeAll { $0.id == pin.id }
        guard let api = app?.api, !demo else { return }
        _ = try? await api.data(ResonantAPI.base(machine) + "/home/pins/\(pin.id)", method: "DELETE")
    }

    // MARK: Keep

    /// Logs care now: a meal, a glass of water, hours slept, a 1 to 5 for mood…
    func logCare(_ kind: String, value: Double? = nil, note: String? = nil) async {
        if demo {
            let time = Date().formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
            ledger?.care.append(CareEntry(id: UUID().uuidString, kind: kind, time: time, value: value, note: note))
            return
        }
        var body: [String: Any] = ["kind": kind]
        if let value { body["value"] = value }
        if let note, !note.isEmpty { body["note"] = note }
        await keepWrite("/care", method: "POST", body)
    }

    func removeCare(_ entry: CareEntry) async {
        ledger?.care.removeAll { $0.id == entry.id }
        await keepWrite("/care/\(entry.id)", method: "DELETE", [:])
    }

    /// A plain routine is ticked; a care routine is done by logging its care.
    func tick(_ routine: KeepRoutine) async {
        if let kind = routine.kind, kind != "other" {
            await logCare(kind)
        } else if routine.status?.state == "done" {
            await keepWrite("/routines/\(routine.id)/untick", method: "POST", [:])
        } else {
            await keepWrite("/routines/\(routine.id)/tick", method: "POST", [:])
        }
        if demo, let index = ledger?.routines.firstIndex(where: { $0.id == routine.id }) {
            let done = ledger?.routines[index].status?.state == "done"
            ledger?.routines[index].status = .init(state: done ? "pending" : "done", time: done ? nil : "now")
        }
    }

    func tick(_ door: KeepDoor) async {
        let done = door.tick == nil
        if demo, let index = ledger?.doors.firstIndex(where: { $0.id == door.id }) {
            ledger?.doors[index].tick = done ? .init(time: "now") : nil
            return
        }
        await keepWrite("/doors/\(door.id)/tick", method: "PUT", ["done": done])
    }

    /// Your win, or your one true thing, for today.
    func writeWord(_ kind: String, _ text: String) async {
        await keepWrite("/words", method: "PUT", ["kind": kind, "text": text])
    }

    func answerWeek(_ text: String) async {
        await keepWrite("/weekly/answer", method: "PUT", ["text": text])
    }

    func heart(_ slip: Slip) async {
        await keepWrite("/slips/\(slip.id)/heart", method: "PUT", ["on": slip.heart == nil])
    }

    /// One tap, written once: the server takes each tap's own id once, so sending it again after a
    /// lost answer can't log it twice.
    private func keepWrite(_ path: String, method: String, _ body: [String: Any]) async {
        guard !demo else { return }
        let once = UUID().uuidString.lowercased()
        await write { _ = try await $0.data(self.base + "/keep" + path + "?once=\(once)", method: method, json: body) }
        await loadKeep()
    }

    private func write(_ run: (ResonantAPI) async throws -> Void) async {
        guard let api = app?.api, !demo else { return }
        do {
            try await run(api)
            error = nil
        } catch {
            self.error = AppModel.say(error)
        }
    }
}
