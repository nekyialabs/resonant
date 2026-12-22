import SwiftUI

/// One machine's API, wherever it is: straight for the machine the app is connected to, through
/// it for a paired one. In the demo it answers from DemoSettings.swift.
struct MachineAPI {
    let api: ResonantAPI?
    let machine: String

    func get<T: Decodable>(_ path: String, timeout: TimeInterval = 20) async throws -> T {
        try await send("GET", path, timeout: timeout)
    }

    func send<T: Decodable>(_ method: String, _ path: String, _ json: [String: Any]? = nil, timeout: TimeInterval = 20) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await data(method, path, json, timeout: timeout))
    }

    func data(_ method: String, _ path: String, _ json: [String: Any]? = nil, timeout: TimeInterval = 20) async throws -> Data {
        guard let api else { return try DemoSettings.answer(method, path, json, machine: machine) }
        return try await api.data(ResonantAPI.base(machine) + path, method: method, json: json, timeout: timeout)
    }
}

extension AppModel {
    func reach(_ machine: String) -> MachineAPI { MachineAPI(api: demo ? nil : api, machine: machine) }
}

/// Something read from a server for a settings page: what it says now, and what went wrong.
@MainActor
@Observable
final class Loaded<Value: Decodable> {
    var value: Value?
    var error: String?
    /// The machine's Resonant is older than this page.
    var missing = false
    var busy = false

    func load(_ read: () async throws -> Value) async {
        do {
            value = try await read()
            error = nil
            missing = false
        } catch is CancellationError {
        } catch let failed as URLError where failed.code == .cancelled {
        } catch let failed as APIError where failed.status == 404 && value == nil {
            missing = true
        } catch {
            self.error = AppModel.say(error)
        }
    }

    /// A change that shows at once. When the server refuses it, the old value comes back with the reason.
    func change(_ edit: (inout Value) -> Void, send: @escaping () async throws -> Value) {
        guard let before = value else { return }
        var after = before
        edit(&after)
        value = after
        error = nil
        Task {
            do {
                value = try await send()
            } catch {
                value = before
                self.error = AppModel.say(error)
            }
        }
    }

    /// An action that takes a moment, then the page read again.
    func act(_ work: @escaping () async throws -> Void, then read: @escaping () async throws -> Value) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            do {
                try await work()
                value = try await read()
            } catch {
                self.error = AppModel.say(error)
            }
            busy = false
        }
    }
}

/// A settings page: a native form of solid rows on the warm background.
struct SettingsForm<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    var body: some View {
        Form {
            Group { content }
                .listRowBackground(Theme.surface)
        }
        .scrollContentBackground(.hidden)
        .background(AmbientBackground())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .scrollDismissesKeyboard(.interactively)
        .tint(Theme.amber)
    }
}

/// What a page shows until its machine has answered, or when it couldn't.
struct PageState<Value: Decodable>: View {
    let page: Loaded<Value>
    let machine: String

    var body: some View {
        if page.missing {
            Section {
                Label("Update \(machine)'s Resonant to use this.", systemImage: "arrow.down.circle")
                    .foregroundStyle(Theme.muted)
            }
        } else if let error = page.error {
            Section { ErrorLine(text: error) }
        } else if page.value == nil {
            Section {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Asking \(machine)…").foregroundStyle(Theme.muted)
                }
            }
        }
    }
}

struct ErrorLine: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "exclamationmark.triangle")
            .font(.callout)
            .foregroundStyle(Theme.approval)
    }
}

/// A row's name with a quieter line under it.
struct Titled: View {
    let title: String
    var hint: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
            if let hint, !hint.isEmpty {
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A switch with a line about what it does. With no value the machine is too old for it.
struct SettingSwitch: View {
    let title: String
    var hint: String?
    let value: Bool?
    var machine: String?
    let set: (Bool) -> Void

    var body: some View {
        if value == nil, let machine {
            Titled(title: title, hint: "Update \(machine)'s Resonant to use this.")
                .foregroundStyle(Theme.muted)
        } else {
            Toggle(isOn: Binding(get: { value ?? false }, set: set)) {
                Titled(title: title, hint: hint)
            }
            .tint(Theme.done)
        }
    }
}

/// A choice from a menu, with a line about what it does. The value stays beside the words, where
/// a plain picker with two lines of them drops it underneath.
struct SettingPicker<Value: Hashable, Choices: View>: View {
    let title: String
    var hint: String?
    @Binding var value: Value
    @ViewBuilder let choices: Choices

    var body: some View {
        HStack {
            Titled(title: title, hint: hint)
            Spacer(minLength: 8)
            Picker(title, selection: $value) { choices }
                .labelsHidden()
                .fixedSize()
        }
    }
}

/// A coloured dot and a word: "Connected", "Failed".
struct StateDot: View {
    let text: String
    let color: Color

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(text).font(.footnote)
        }
        .foregroundStyle(color)
    }
}

/// Times from a server, said the way a person would.
enum Say {
    static func ago(_ ms: Double, now: Double = Date().timeIntervalSince1970 * 1000) -> String {
        let seconds = max(0, now - ms) / 1000
        if seconds < 45 { return "just now" }
        let minutes = Int((seconds / 60).rounded())
        if minutes < 60 { return "\(minutes) min ago" }
        let hours = Int((seconds / 3600).rounded())
        if hours < 36 { return "\(hours) h ago" }
        return "\(Int((seconds / 86400).rounded())) days ago"
    }

    static func date(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let reader = ISO8601DateFormatter()
        reader.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = reader.date(from: iso) { return date }
        reader.formatOptions = [.withInternetDateTime]
        return reader.date(from: iso)
    }

    /// "Today 18:00", "Tomorrow 08:00", "Fri 09:30", or a date.
    static func when(_ date: Date) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "Today \(time)" }
        if calendar.isDateInTomorrow(date) { return "Tomorrow \(time)" }
        if calendar.isDateInYesterday(date) { return "Yesterday \(time)" }
        if abs(date.timeIntervalSinceNow) < 6 * 86400 { return "\(date.formatted(.dateTime.weekday(.abbreviated))) \(time)" }
        return date.formatted(.dateTime.day().month(.abbreviated).hour().minute())
    }

    static func span(minutes: Int) -> String {
        if minutes < 60 { return "\(minutes) min" }
        if minutes < 48 * 60 {
            let hours = Double(minutes) / 60
            return hours == hours.rounded() ? "\(Int(hours)) h" : String(format: "%.1f h", hours)
        }
        return "\(minutes / 1440) days"
    }

    static func count(_ n: Int, _ one: String, _ many: String? = nil) -> String {
        "\(n.formatted()) \(n == 1 ? one : many ?? one + "s")"
    }
}
