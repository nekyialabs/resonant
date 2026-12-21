import SwiftUI

/// One machine's Resonant, for when something went wrong: how it last stopped, what runs now
/// (with Stop), errors, and the server's log. Share report puts it all in one piece of text.
struct DiagnosticsPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Diagnostics>()
    @State private var settings = Loaded<Wire.MachineSettings>()
    @State private var stopping: String?

    private var api: MachineAPI { model.reach(machine.id) }

    var body: some View {
        SettingsForm(title: "Diagnostics") {
            PageState(page: page, machine: machine.name)
            if let info = page.value {
                Section("Running now") {
                    if info.sessions.isEmpty { Text("No Claude Code is open.").foregroundStyle(Theme.muted) }
                    ForEach(Array(info.sessions.enumerated()), id: \.offset) { _, session in
                        HStack {
                            Titled(title: session.title, hint: "\(folderName(session.cwd)) · \(what(session, info.now))").lineLimit(2)
                            Spacer()
                            if let id = session.sessionId {
                                Button("Stop") { stopping = id }
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.capsule)
                                    .controlSize(.small)
                            }
                        }
                    }
                }
                Section {
                    if let now = settings.value {
                        SettingSwitch(title: "Pick up turns a restart cut off",
                                      hint: "If Resonant restarts mid-turn, it opens the session again and tells \(machine.agent) to carry on.",
                                      value: now.carryOn, machine: machine.name) { on in
                            settings.change({ $0.carryOn = on }, send: { try await api.send("PATCH", "/settings", ["carryOn": on]) })
                        }
                    }
                    Titled(title: "This start", hint: started(info))
                    if let crash = info.lastCrash {
                        Titled(title: "Last crash", hint: "\(Say.ago(crash.at, now: info.now)): \(crash.message)")
                    }
                    ForEach(info.carried ?? []) { turn in
                        Titled(title: turn.title ?? "A session", hint: turn.carried ? "Picked up again" : "Stopped. \(turn.reason ?? "")")
                    }
                } header: {
                    Text("Restarts")
                }
                Section("Versions") {
                    LabeledContent("Resonant", value: [info.clod.version, info.clod.commit].compactMap { $0 }.joined(separator: " · "))
                    LabeledContent("Claude Code", value: info.sdk?.claudeCodeVersion ?? "Unknown")
                    if let node = info.node { LabeledContent("Node", value: node) }
                    if let platform = info.platform { LabeledContent("System", value: "\(platform) \(info.arch ?? "")") }
                }
                if let errors = info.clientErrors, !errors.isEmpty {
                    Section("Errors pages reported") {
                        ForEach(Array(errors.suffix(8).reversed().enumerated()), id: \.offset) { _, error in
                            Titled(title: error.message, hint: Say.ago(error.at, now: info.now)).lineLimit(3)
                        }
                    }
                }
                Section {
                    NavigationLink("Server log") { LogPage(lines: info.log ?? []) }
                    ShareLink(item: report(info)) { Label("Share report", systemImage: "square.and.arrow.up") }
                } footer: {
                    Text("The report has everything on this page and the end of the log, for a bug report. Read it before you send it to someone: it can name your folders.")
                }
            }
        }
        .task {
            await settings.load { try await api.get("/settings") }
            while !Task.isCancelled {
                await page.load { try await api.get("/diagnostics") }
                try? await Task.sleep(for: .seconds(5))
            }
        }
        .confirmationDialog("Stop Claude Code in this session?", isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }), titleVisibility: .visible) {
            Button("Stop", role: .destructive) {
                guard let id = stopping else { return }
                page.act { _ = try await api.data("POST", "/diagnostics/stop", ["sessionId": id]) } then: { try await api.get("/diagnostics") }
            }
        } message: {
            Text("A turn in progress ends where it is. The conversation picks up again with your next message.")
        }
    }

    private func what(_ session: Wire.Diagnostics.Running, _ now: Double) -> String {
        if (session.waiting ?? 0) > 0 { return "waiting for you" }
        if session.status != "idle" {
            return session.turnSince.map { "working for \(Say.span(minutes: max(1, Int((now - $0) / 60_000))))" } ?? "working"
        }
        return "idle, last active \(Say.ago(session.lastActivity, now: now))"
    }

    private func started(_ info: Wire.Diagnostics) -> String {
        let started = "Started \(Say.ago(info.startedAt, now: info.now))"
        guard let stop = info.lastStop else { return started + "." }
        let when = stop.at.map { " \(Say.ago($0, now: info.now))" } ?? ""
        switch stop.how {
        case "clean": return "\(started), after a clean stop\(when)."
        case "crash": return "\(started), after a crash\(when)."
        case "first": return started + "."
        default: return "\(started). The one before stopped without warning: the computer restarted, or lost power."
        }
    }

    private func report(_ info: Wire.Diagnostics) -> String {
        func time(_ at: Double?) -> String { at.map { Date(timeIntervalSince1970: $0 / 1000).ISO8601Format() } ?? "unknown" }
        var out = ["Resonant diagnostics, \(machine.name) (\(time(info.now)))", "",
                   "Resonant \(info.clod.version) (\(info.clod.commit ?? "no commit")); Claude Code \(info.sdk?.claudeCodeVersion ?? "unknown"); Node \(info.node ?? "?"); \(info.platform ?? "") \(info.arch ?? "")",
                   started(info)]
        if let crash = info.lastCrash {
            out += ["", "Last crash \(time(crash.at)): \(crash.message)"]
            out += (crash.stack ?? "").split(separator: "\n").prefix(12).map(String.init)
        }
        out += ["", "Claude Code running now: \(info.sessions.count)"]
        out += info.sessions.map { "  \(($0.sessionId ?? "new").prefix(8)) \($0.status) · \($0.mode ?? "") · \($0.model ?? "default model") · \(folderName($0.cwd))" }
        if let errors = info.clientErrors, !errors.isEmpty {
            out += ["", "Errors pages reported:"]
            out += errors.suffix(10).map { "  \(time($0.at)) \($0.where ?? ""): \($0.message)" }
        }
        out += ["", "Server log (last 150 lines):"]
        out += (info.log ?? []).suffix(150).map { "\(time($0.at)) \($0.stream == "err" ? "!" : " ") \($0.text)" }
        return out.joined(separator: "\n")
    }
}

private struct LogPage: View {
    let lines: [Wire.Diagnostics.Line]
    @State private var errorsOnly = false

    var body: some View {
        let shown = lines.filter { !errorsOnly || $0.stream == "err" }.suffix(400)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 4) {
                if shown.isEmpty { Text(errorsOnly ? "No errors." : "Nothing yet.").foregroundStyle(Theme.muted) }
                ForEach(Array(shown.enumerated()), id: \.offset) { _, line in
                    Text(line.text)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(line.stream == "err" ? Theme.approval : Theme.text)
                        .textSelection(.enabled)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .defaultScrollAnchor(.bottom)
        .background(AmbientBackground())
        .navigationTitle("Server log")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            Toggle("Errors only", systemImage: "exclamationmark.triangle", isOn: $errorsOnly)
        }
    }
}
