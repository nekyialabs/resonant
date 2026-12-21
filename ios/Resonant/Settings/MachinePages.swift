import SwiftUI

private typealias MachineSettings = Loaded<Wire.MachineSettings>

@MainActor
private extension Loaded where Value == Wire.MachineSettings {
    /// Changes one of the machine's settings: shown at once, then what the machine made of it.
    func save(_ api: MachineAPI, _ json: [String: Any], _ edit: (inout Wire.MachineSettings) -> Void) {
        change(edit) { try await api.send("PATCH", "/settings", json) }
    }
}

/// What new sessions on a machine start with.
struct DefaultsPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = MachineSettings()

    private static let efforts = [("low", "Low"), ("medium", "Medium"), ("high", "High"), ("xhigh", "Extra high"), ("max", "Max")]
    private static let modeHints = [
        "default": "asks before it edits files or runs commands.",
        "acceptEdits": "edits files without asking. It still asks before running commands.",
        "plan": "looks around and writes a plan. Nothing changes until you approve it.",
        "bypassPermissions": "never asks. It can change any file and run any command on this computer.",
    ]

    var body: some View {
        SettingsForm(title: "Defaults") {
            PageState(page: page, machine: machine.name)
            if let settings = page.value {
                let chosen = settings.defaults ?? Wire.Defaults()
                let claude = settings.claudeDefaults ?? Wire.Defaults()
                let models = model.models[machine.id]?.models ?? []
                Section {
                    Picker("Model", selection: pick(chosen.model) { $0.model = $1 }) {
                        Text("Claude Code's choice").tag("")
                        ForEach(models) { Text($0.shortName).tag($0.value) }
                        if let now = chosen.model, !models.contains(where: { $0.value == now }) { Text(now).tag(now) }
                    }
                    let now = models.first { $0.value == (chosen.model ?? claude.model ?? "default") }
                    let offered = Self.efforts.filter { now?.efforts?.contains($0.0) ?? true }
                    if !offered.isEmpty {
                        Picker("Effort", selection: pick(chosen.effort) { $0.effort = $1 }) {
                            Text("Claude Code's choice").tag("")
                            ForEach(offered, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                } footer: {
                    Text("Claude Code's choice is what your terminal uses. Higher effort is slower and more thorough.")
                }
                Section {
                    Picker("Mode", selection: pick(chosen.mode ?? "default") { $0.mode = $1 == "default" ? nil : $1 }) {
                        ForEach(ModeMenu.modes, id: \.value) { Text($0.label).tag($0.value) }
                    }
                } footer: {
                    Text("\(machine.agent) \(Self.modeHints[chosen.mode ?? "default"] ?? "")")
                }
                Section {} footer: {
                    Text("New sessions on \(machine.name) start with these, routines included. Any session can change them from its message box.")
                }
            }
        }
        .task {
            await model.loadModels(machine.id)
            await page.load { try await model.reach(machine.id).get("/settings") }
        }
    }

    /// A picker over one of the defaults; the empty choice leaves it to Claude Code.
    private func pick(_ now: String?, _ set: @escaping (inout Wire.Defaults, String?) -> Void) -> Binding<String> {
        Binding(get: { now ?? "" }, set: { value in
            var next = page.value?.defaults ?? Wire.Defaults()
            set(&next, value.isEmpty ? nil : value)
            var json: [String: Any] = [:]
            json["model"] = next.model
            json["effort"] = next.effort
            json["mode"] = next.mode
            page.save(model.reach(machine.id), ["defaults": json]) { $0.defaults = next }
        })
    }
}

/// How a machine's Resonant behaves, and its password.
struct GeneralPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = MachineSettings()
    @State private var name = ""
    @FocusState private var naming: Bool

    private var api: MachineAPI { model.reach(machine.id) }

    var body: some View {
        SettingsForm(title: "General") {
            PageState(page: page, machine: machine.name)
            if let settings = page.value {
                let agent = settings.agentName ?? machine.agent
                Section {
                    LabeledContent("Agent's name") {
                        TextField("Claude", text: $name)
                            .multilineTextAlignment(.trailing)
                            .submitLabel(.done)
                            .autocorrectionDisabled()
                            .focused($naming)
                    }
                    SettingSwitch(title: "Tell \(agent) about Resonant",
                                  hint: "A short guide, added when a session starts. Open sessions keep the one they started with.",
                                  value: settings.tellAgent, machine: machine.name) { on in
                        page.save(api, ["tellAgent": on]) { $0.tellAgent = on }
                    }
                    if settings.tellAgent != nil {
                        NavigationLink("See what \(agent) reads") { OrientationPage(machine: machine) }
                    }
                } footer: {
                    Text("What the agent on \(machine.name) is called across Resonant.")
                }
                Section {
                    if let note = settings.contextNote {
                        Picker(selection: Binding(get: { note }, set: { value in page.save(api, ["contextNote": value]) { $0.contextNote = value } })) {
                            Text("Past half").tag("half")
                            Text("Every message").tag("always")
                            Text("When it asks").tag("off")
                        } label: {
                            Titled(title: "Say how full its context is", hint: "A hidden note with your message, about the room left before Claude Code compacts.")
                        }
                    }
                    SettingSwitch(title: "Remind \(agent) to look at Home",
                                  hint: "At most once each morning, afternoon and evening, when Home has gone stale.",
                                  value: settings.homeNote, machine: machine.name) { on in
                        page.save(api, ["homeNote": on]) { $0.homeNote = on }
                    }
                    SettingSwitch(title: "claude.ai artifacts",
                                  hint: "Sessions can publish pages to your claude.ai account and open the ones there. For new sessions.",
                                  value: settings.claudeArtifacts, machine: machine.name) { on in
                        page.save(api, ["claudeArtifacts": on]) { $0.claudeArtifacts = on }
                    }
                }
                Section {
                    minutes("Close idle sessions after", settings.idleCloseMinutes, [5, 15, 30, 60, 120, 240, 480, 1440],
                            hint: "Then they pick up where they left off next time.") { n in
                        page.save(api, ["idleCloseMinutes": n]) { $0.idleCloseMinutes = n }
                    }
                    minutes("Open in a terminal for", settings.liveWindowMinutes, [1, 2, 5, 10, 15, 30, 60, 120],
                            hint: "A session something else changed this recently counts as still open there.") { n in
                        page.save(api, ["liveWindowMinutes": n]) { $0.liveWindowMinutes = n }
                    }
                    LabeledContent("Time zone", value: settings.timeZone ?? "")
                }
                HomeSessionsSection(machine: machine, ids: settings.noResume ?? []) { ids in
                    page.save(api, ["noResume": ids]) { $0.noResume = ids }
                }
                Section {
                    if machine.local {
                        NavigationLink("Change password") { PasswordPage() }
                    }
                } footer: {
                    if !machine.local { Text("Change \(machine.name)'s password from its own Resonant.") }
                }
            }
        }
        .task {
            await page.load { try await api.get("/settings") }
            showName()
        }
        .onChange(of: naming) { _, now in if !now { saveName() } }
        .onDisappear { saveName() }
    }

    private func showName() {
        let now = page.value?.agentName ?? ""
        name = now == "Claude" ? "" : now
    }

    private func saveName() {
        guard let before = page.value?.agentName else { return }
        let next = name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard next != (before == "Claude" ? "" : before) else { return }
        page.save(api, ["agentName": next.isEmpty ? NSNull() : next as Any]) { $0.agentName = next.isEmpty ? "Claude" : next }
        Task {
            try? await Task.sleep(for: .seconds(1))
            await model.refresh()
        }
    }

    private func minutes(_ title: String, _ now: Int?, _ steps: [Int], hint: String, set: @escaping (Int) -> Void) -> some View {
        let shown = now ?? steps[0]
        return Picker(selection: Binding(get: { shown }, set: set)) {
            ForEach(Set(steps + [shown]).sorted(), id: \.self) { n in
                Text(Say.span(minutes: n)).tag(n)
            }
        } label: {
            Titled(title: title, hint: hint)
        }
    }
}

/// The guide a session starts with, to read.
private struct OrientationPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Orientation>()

    var body: some View {
        SettingsForm(title: "What \(machine.agent) reads") {
            PageState(page: page, machine: machine.name)
            if let text = page.value?.text {
                Text(text).font(.footnote).textSelection(.enabled)
            }
        }
        .task { await page.load { try await model.reach(machine.id).get("/agent-orientation") } }
    }
}

/// Sessions an agent lives in, run by another app: shown here, never sent to.
private struct HomeSessionsSection: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    let ids: [String]
    let save: ([String]) -> Void

    var body: some View {
        let sessions = model.sessions[machine.id] ?? []
        Section {
            ForEach(ids, id: \.self) { id in
                let session = sessions.first { $0.sessionId.lowercased() == id }
                Titled(title: session?.title ?? "Not on this machine's list", hint: session?.folder)
                    .swipeActions {
                        Button("Take off", role: .destructive) { save(ids.filter { $0 != id }) }
                    }
            }
            Menu {
                ForEach(sessions.filter { !ids.contains($0.sessionId.lowercased()) }.sorted { $0.lastModified > $1.lastModified }.prefix(30)) { session in
                    Button("\(session.title) · \(session.folder)") { save(ids + [session.sessionId.lowercased()]) }
                }
            } label: {
                Label("Add a home session", systemImage: "plus")
            }
        } header: {
            Text("Home sessions")
        } footer: {
            Text("Sessions an agent lives in, run by another app. Resonant shows them but never sends to them. Swipe one to take it off.")
        }
    }
}

private struct PasswordPage: View {
    @Environment(AppModel.self) private var model
    @State private var current = ""
    @State private var next = ""
    @State private var again = ""
    @State private var error: String?
    @State private var done = false
    @State private var busy = false

    var body: some View {
        SettingsForm(title: "Password") {
            Section {
                SecureField("Current password", text: $current).textContentType(.password)
                SecureField("New password", text: $next).textContentType(.newPassword)
                SecureField("New password again", text: $again).textContentType(.newPassword)
            } footer: {
                Text(!again.isEmpty && next != again ? "The new passwords don't match." : "At least 8 characters. Your browsers sign in again, and other iPhones connect again with a new code. This one stays connected.")
            }
            Section {
                Button("Change password") { change() }
                    .disabled(busy || current.isEmpty || next.count < 8 || next != again)
            } footer: {
                if done { Text("Changed.") }
            }
            if let error { Section { ErrorLine(text: error) } }
        }
    }

    private func change() {
        busy = true
        error = nil
        done = false
        Task {
            do {
                _ = try await model.reach(localMachine).data("POST", "/settings/password", ["current": current, "next": next])
                (current, next, again) = ("", "", "")
                done = true
            } catch {
                self.error = AppModel.say(error)
            }
            busy = false
        }
    }
}

/// The terminal in the side panel: who may open shells on this machine, and the ones open now.
struct TerminalPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Terminals>()

    private var api: MachineAPI { model.reach(machine.id) }

    var body: some View {
        SettingsForm(title: "Terminal") {
            PageState(page: page, machine: machine.name)
            if let state = page.value {
                let far = state.viaPeer == true
                if !state.available {
                    Section { ErrorLine(text: "The part that runs shells didn't install on \(machine.name). Run npm install in Resonant's folder there, then restart Resonant.") }
                }
                Section {
                    SettingSwitch(title: "Terminal on \(machine.name)",
                                  hint: far && !state.enabled
                                      ? "Off. Only someone signed in to \(machine.name)'s own Resonant can switch it on."
                                      : "Anyone signed in can open shells here. Switching it off closes the open ones.",
                                  value: state.enabled) { on in
                        save(["enabled": on]) { $0.enabled = on }
                    }
                    .disabled(far && !state.enabled)
                    SettingSwitch(title: "Open from other machines",
                                  hint: far && !state.peers
                                      ? "Off. Switch it on in \(machine.name)'s own Resonant."
                                      : "Machines paired with \(machine.name) can open shells here too.",
                                  value: state.peers) { on in
                        save(["peers": on]) { $0.peers = on }
                    }
                    .disabled(!state.enabled || (far && !state.peers))
                    if !state.shells.isEmpty {
                        Picker("Shell", selection: Binding(get: { state.shell ?? "" }, set: { id in save(["shell": id]) { $0.shell = id } })) {
                            ForEach(state.shells) { Text($0.label).tag($0.id) }
                        }
                        .disabled(far && !state.allowed)
                    }
                } footer: {
                    Text("Shells run as Resonant's own account, with everything it can do. The terminal itself is on the web page for now.")
                }
                if state.allowed, !state.terminals.isEmpty {
                    Section {
                        ForEach(state.terminals) { shell in
                            Titled(title: shell.title + (shell.exitCode == nil ? "" : " (ended)"),
                                   hint: [folderName(shell.cwd), shell.createdAt.map { "opened \(Say.ago($0))" }].compactMap { $0 }.joined(separator: " · "))
                                .swipeActions {
                                    Button("Close", role: .destructive) {
                                        page.act { _ = try await api.data("DELETE", "/terminals/\(shell.id)") } then: { try await api.get("/terminals") }
                                    }
                                }
                        }
                    } header: {
                        Text("Open now")
                    } footer: {
                        Text("Swipe a shell to close it.")
                    }
                }
            }
        }
        .task { await page.load { try await api.get("/terminals") } }
    }

    private func save(_ json: [String: Any], _ edit: (inout Wire.Terminals) -> Void) {
        page.change(edit) {
            _ = try await api.data("PATCH", "/terminals/settings", json)
            return try await api.get("/terminals")
        }
    }
}

/// Keep on a machine: on or off, and which shelves it shows.
struct KeepSettingsPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Keep>()

    private static let shelves = [
        ("ledger", "Ledger", "Care, routines, the day's doors, wins and true things, the tally, and the weekly question."),
        ("shelf", "Shelf", "Things enjoyed together: films, books, songs, recipes."),
        ("stickers", "Sticker book", "Stickers given to each other with the reason why, and pages to colour in."),
    ]

    var body: some View {
        SettingsForm(title: "Keep") {
            PageState(page: page, machine: machine.name)
            if let keep = page.value {
                Section {
                    SettingSwitch(title: "Keep on \(machine.name)", hint: "Turning it off hides Keep and its tools. Nothing is deleted.", value: keep.on) { on in
                        save(["on": on]) { $0.on = on }
                    }
                } footer: {
                    Text("Keep lives on \(machine.name)'s disk and is never copied to another machine.")
                }
                Section("Shelves") {
                    ForEach(Self.shelves, id: \.0) { id, title, hint in
                        SettingSwitch(title: title, hint: hint, value: keep.shelves.contains(id)) { on in
                            let next = on ? keep.shelves + [id] : keep.shelves.filter { $0 != id }
                            save(["shelves": next]) { $0.shelves = next }
                        }
                    }
                }
                .disabled(!keep.on)
                Section {
                    SettingSwitch(title: "Tell \(machine.agent) about the day", hint: "With each message, a hidden line on where the day stands in the Ledger.",
                                  value: keep.on && keep.note == true && keep.shelves.contains("ledger")) { on in
                        save(["note": on]) { $0.note = on }
                    }
                }
                .disabled(!keep.on || !keep.shelves.contains("ledger"))
            }
        }
        .task { await page.load { try await model.reach(machine.id).get("/keep/settings") } }
    }

    private func save(_ json: [String: Any], _ edit: (inout Wire.Keep) -> Void) {
        let api = model.reach(machine.id)
        page.change(edit) { try await api.send("PATCH", "/keep/settings", json) }
    }
}

/// What sessions on a machine used lately, at API prices.
struct UsagePage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Usage>()
    @State private var days = 30

    var body: some View {
        SettingsForm(title: "Usage") {
            Section {
                Picker("Days", selection: $days) {
                    Text("7 days").tag(7)
                    Text("30 days").tag(30)
                    Text("90 days").tag(90)
                }
                .pickerStyle(.segmented)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
            PageState(page: page, machine: machine.name)
            if let usage = page.value {
                Section {
                    LabeledContent("API value", value: Self.money(usage.total.costUsd))
                    LabeledContent("Replies", value: usage.total.messages.formatted())
                    LabeledContent("Tokens in", value: Self.tokens(usage.total.input))
                    LabeledContent("Tokens out", value: Self.tokens(usage.total.output))
                    LabeledContent("Read from cache", value: Self.tokens(usage.total.cacheRead))
                    LabeledContent("Written to cache", value: Self.tokens(usage.total.cacheWrite5m + usage.total.cacheWrite1h))
                } footer: {
                    Text("What these would cost at API prices. It isn't your bill.")
                }
                let titles = Dictionary((model.sessions[machine.id] ?? []).map { ($0.sessionId, $0.title) }, uniquingKeysWith: { a, _ in a })
                let most = (usage.sessions ?? []).filter { titles[$0.sessionId] != nil }.prefix(8)
                if !most.isEmpty {
                    Section("Most used") {
                        ForEach(Array(most)) { session in
                            LabeledContent(titles[session.sessionId] ?? "", value: Self.money(session.usage.costUsd))
                        }
                    }
                }
            }
        }
        .task(id: days) { await page.load { try await model.reach(machine.id).get("/usage?days=\(days)", timeout: 60) } }
    }

    private static func money(_ usd: Double) -> String {
        usd.formatted(.currency(code: "USD").precision(.fractionLength(usd < 10 ? 2 : 0)))
    }

    private static func tokens(_ n: Double) -> String {
        if n >= 1_000_000 { return String(format: "%.1fM", n / 1_000_000) }
        if n >= 1000 { return "\(Int((n / 1000).rounded()))k" }
        return "\(Int(n))"
    }
}
