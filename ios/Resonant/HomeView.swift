import SwiftUI

enum HomePage: String, CaseIterable, Identifiable {
    case home = "Home", command = "Command", keep = "Keep"
    var id: String { rawValue }
}

/// Home, with Command and Keep inside it as tabs, like the web page. The switcher at the top is
/// the glass control; what's below is content on solid cards.
struct HomeView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var phase
    // `-homePage Command` when launched picks the page (the screenshot script uses it).
    @State private var page = HomePage(rawValue: UserDefaults.standard.string(forKey: "homePage") ?? "") ?? .home
    @State private var model: HomeModel?
    @State private var reload: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    if let model {
                        switch page {
                        case .home: HomePageView(model: model, page: $page)
                        case .command: CommandPageView(model: model)
                        case .keep: KeepPageView(model: model)
                        }
                        if let error = model.error {
                            Text(error).font(.footnote).foregroundStyle(Theme.approval).padding(.top, 8)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .refreshable { await load(everything: true) }
            .background(AmbientBackground())
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Page", selection: $page) {
                        ForEach(HomePage.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 260)
                }
                if app.machines.count > 1, let model {
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Picker("Machine", selection: Binding(get: { model.machine }, set: { model.machine = $0 })) {
                                ForEach(app.machines) { Text($0.name).tag($0.id) }
                            }
                        } label: {
                            Image(systemName: "desktopcomputer")
                        }
                        .accessibilityLabel("Whose Home")
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
        .task {
            if model == nil { model = HomeModel(app: app) }
            await load(everything: true)
        }
        .onChange(of: page) { Task { await load(everything: false) } }
        .onChange(of: model?.machine) { Task { await load(everything: true) } }
        // A machine said Home, Command or Keep changed: read them again.
        .onChange(of: app.homeChanges) {
            // Several changes in a row become one read, as on the web page.
            reload?.cancel()
            reload = Task {
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                await load(everything: false)
            }
        }
        .onChange(of: phase) { _, now in if now == .active { Task { await load(everything: false) } } }
    }

    /// The page on screen, and Command always (its count shows on Home).
    private func load(everything: Bool) async {
        guard let model else { return }
        await model.loadCommand()
        if everything || page == .home { await model.loadHome() }
        if everything || page == .keep { await model.loadKeep() }
    }
}

// MARK: Home

private struct HomePageView: View {
    let model: HomeModel
    @Binding var page: HomePage
    @Environment(AppModel.self) private var app
    @State private var addingCountdown = false

    private var working: Bool {
        (app.sessions[model.machine] ?? []).contains { $0.status == "running" }
    }

    var body: some View {
        VStack(spacing: 12) {
            if let home = model.home {
                MantelView(home: home, picture: model.roomPicture, name: model.agentName, working: working)

                HStack(alignment: .top, spacing: 10) {
                    Button { page = .command } label: {
                        Card {
                            VStack(alignment: .leading, spacing: 4) {
                                SectionLabel(text: "Needs you", color: model.waiting > 0 ? Theme.approval : Theme.muted)
                                Text("\(model.waiting)").font(.largeTitle.weight(.semibold))
                                    .foregroundStyle(model.waiting > 0 ? Theme.approval : Theme.text)
                                Text(model.waiting > 0 ? "Open Command ›" : "Nothing waiting").font(.footnote).foregroundStyle(Theme.muted)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    CountdownTile(countdown: home.countdowns.filter { ($0.days ?? -1) >= 0 }.min { ($0.days ?? 0) < ($1.days ?? 0) }) {
                        addingCountdown = true
                    }
                }

                Card {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            SectionLabel(text: model.agentName)
                            if let at = home.mantel.updatedAt.flatMap(Clock.date) {
                                Text("written \(Clock.say(at))").font(.caption).foregroundStyle(Theme.muted)
                            }
                        }
                        if home.mantel.mood == nil && home.mantel.thoughts == nil {
                            Text("Nothing yet. \(model.agentName) writes here when there's something to say.")
                                .font(Theme.serif(16)).foregroundStyle(Theme.muted)
                        }
                        if let mood = home.mantel.mood { Text(mood).font(Theme.serif(17, weight: .semibold)) }
                        if let thoughts = home.mantel.thoughts { Text(thoughts).font(Theme.serif(16)) }
                    }
                }

                NotesWall(model: model, notes: home.notes)

                if home.countdowns.count > 1 {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionLabel(text: "Counting down")
                            ForEach(home.countdowns.sorted { $0.date < $1.date }) { countdown in
                                HStack {
                                    Text(countdown.label)
                                    Spacer()
                                    Text(CountdownTile.say(countdown.days)).foregroundStyle(Theme.muted)
                                }
                                .contextMenu {
                                    Button("Remove", systemImage: "trash", role: .destructive) { Task { await model.remove(countdown) } }
                                }
                            }
                        }
                    }
                }

                if !home.made.isEmpty {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionLabel(text: "Made")
                            ForEach(home.made) { made in
                                SessionLink(machine: model.machine, sessionId: made.sessionId) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(made.title).font(.callout.weight(.medium))
                                        if let why = made.why { Text(why).font(.footnote).foregroundStyle(Theme.muted) }
                                    }
                                }
                            }
                        }
                    }
                }

                if !home.circling.isEmpty {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            SectionLabel(text: "Circling")
                            ForEach(home.circling) { topic in
                                SessionLink(machine: model.machine, sessionId: topic.sessionIds?.first) {
                                    Text(topic.topic).font(.callout)
                                }
                            }
                        }
                    }
                }
            } else if model.error == nil {
                ProgressView().padding(.top, 80)
            }
        }
        .sheet(isPresented: $addingCountdown) {
            NewCountdown { label, date in Task { await model.addCountdown(label, date) } }
        }
    }
}

/// The agent's mantel: its orb with its face, yours beside it, its line, and where it is. The
/// room's own picture, when the machine has one, sits softly behind.
private struct MantelView: View {
    let home: HomeState
    let picture: UIImage?
    let name: String
    let working: Bool

    var body: some View {
        VStack(spacing: 12) {
            HStack(alignment: .bottom, spacing: 44) {
                VStack(spacing: 4) {
                    OrbView(colors: home.mantel.orb?.colors ?? ["amber"], energy: home.mantel.orb?.energy, diameter: 104)
                    if let face = home.mantel.face {
                        Text(face).font(.callout).foregroundStyle(Theme.muted)
                    }
                }
                // Your own orb, smaller and lower, like a second light in the room.
                if let yours = home.card?.orb {
                    VStack(spacing: 4) {
                        OrbView(colors: yours.colors ?? ["lavender"], energy: yours.energy, diameter: 52)
                        Text(home.card?.face ?? "you").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
            }
            .padding(.top, 26)
            Text(home.mantel.note ?? "\(name) is here.")
                .font(Theme.serif(17, italic: true))
                .multilineTextAlignment(.center)
                .foregroundStyle(home.mantel.note == nil ? Theme.muted : Theme.text)
            HStack(spacing: 6) {
                Circle().fill(working ? Theme.amber : Theme.muted.opacity(0.5)).frame(width: 7, height: 7)
                Text("\(name) is \(working ? "working" : "here")")
                if let room = home.mantel.room {
                    Text("·")
                    Text(room.replacingOccurrences(of: "-", with: " ")
                        + (home.mantel.roomSince.flatMap(Clock.date).map { " since \(Clock.time($0))" } ?? ""))
                }
            }
            .font(.caption)
            .foregroundStyle(Theme.muted)
            .padding(.bottom, 18)
        }
        .padding(.horizontal, 18)
        .frame(maxWidth: .infinity)
        .background {
            if let picture {
                ZStack {
                    Image(uiImage: picture).resizable().scaledToFill()
                    Theme.background.opacity(0.78)
                }
                .clipShape(.rect(cornerRadius: 22))
            }
        }
    }
}

private struct CountdownTile: View {
    let countdown: Countdown?
    let add: () -> Void

    var body: some View {
        Button(action: add) {
            Card {
                VStack(alignment: .leading, spacing: 4) {
                    SectionLabel(text: "Countdown")
                    if let countdown {
                        Text(Self.say(countdown.days)).font(.title.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                        Text(countdown.label).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
                    } else {
                        Text("None").font(.title.weight(.semibold)).foregroundStyle(Theme.muted)
                        Text("Add one ›").font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
            }
        }
        .buttonStyle(.plain)
    }

    static func say(_ days: Int?) -> String {
        switch days {
        case nil: return ""
        case 0: return "Today"
        case 1: return "Tomorrow"
        case let n?: return n < 0 ? "Gone" : "\(n) days"
        }
    }
}

private struct NewCountdown: View {
    let save: (String, Date) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var label = ""
    @State private var date = Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date()

    var body: some View {
        NavigationStack {
            Form {
                TextField("What for", text: $label)
                DatePicker("Day", selection: $date, in: Date()..., displayedComponents: .date)
            }
            .tint(Theme.amber)
            .navigationTitle("New countdown")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        save(label.trimmingCharacters(in: .whitespaces), date)
                        dismiss()
                    }
                    .disabled(label.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.medium])
    }
}

/// Notes left on the wall by each of you: pinned first, then newest. Leave one from here.
private struct NotesWall: View {
    let model: HomeModel
    let notes: [HomeNote]
    @State private var text = ""

    private var sorted: [HomeNote] {
        notes.sorted { a, b in a.pinned != b.pinned ? a.pinned : (a.createdAt ?? "") > (b.createdAt ?? "") }
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                SectionLabel(text: "Notes")
                HStack(alignment: .bottom, spacing: 8) {
                    TextField("Leave a note", text: $text, axis: .vertical)
                        .lineLimit(1 ... 4)
                        .padding(10)
                        .background(Theme.inset, in: .rect(cornerRadius: 12))
                    Button {
                        let words = text
                        text = ""
                        Task { await model.addNote(words) }
                    } label: {
                        Image(systemName: "arrow.up").font(.body.weight(.semibold))
                            .foregroundStyle(Theme.background)
                            .frame(width: 36, height: 36)
                            .background(Theme.amber, in: .circle)
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityLabel("Leave the note")
                }
                ForEach(sorted) { note in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            if note.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(Theme.amber) }
                            Text(note.from == "you" ? "You" : model.agentName).font(.caption.weight(.semibold))
                                .foregroundStyle(note.from == "you" ? Theme.lavender : Theme.amber)
                            if let at = note.createdAt.flatMap(Clock.date) {
                                Text(Clock.say(at)).font(.caption).foregroundStyle(Theme.muted)
                            }
                            if note.audio != nil { Image(systemName: "waveform").font(.caption).foregroundStyle(Theme.muted) }
                        }
                        if let words = note.text ?? note.transcript, !words.isEmpty {
                            Text(words).font(Theme.serif(16))
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .contextMenu {
                        Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") {
                            Task { await model.setPinned(note, !note.pinned) }
                        }
                        Button("Remove", systemImage: "trash", role: .destructive) { Task { await model.remove(note) } }
                    }
                    if note.id != sorted.last?.id { Divider().overlay(Theme.line) }
                }
            }
        }
    }
}

/// A row that opens its session in Sessions, when it has one.
private struct SessionLink<Content: View>: View {
    let machine: String
    let sessionId: String?
    @ViewBuilder var label: Content
    @Environment(AppModel.self) private var app

    var body: some View {
        if let sessionId {
            Button {
                let title = app.sessions[machine]?.first { $0.sessionId == sessionId }?.title ?? ""
                app.openRequest = SessionRef(machine: machine, sessionId: sessionId, title: title)
            } label: {
                HStack {
                    label
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.muted)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            label
        }
    }
}

// MARK: Command

/// What waits on you, on every machine, with the buttons to answer; then what's running now and
/// how the plan's limits stand.
private struct CommandPageView: View {
    let model: HomeModel
    @Environment(AppModel.self) private var app

    private var machines: [MachineInfo] { app.machines.filter { model.command[$0.id] != nil } }

    private struct Running: Identifiable {
        let machine: MachineInfo
        let session: SessionSummary
        var id: String { machine.id + "/" + session.sessionId }
    }

    private struct MachinePin: Identifiable {
        let machine: MachineInfo
        let pin: HomePin
        var id: String { machine.id + "/" + pin.id }
    }

    private var running: [Running] {
        app.machines.flatMap { machine in
            (app.sessions[machine.id] ?? []).filter { $0.status == "running" || $0.status == "waiting" }
                .map { Running(machine: machine, session: $0) }
        }
    }

    private var otherPins: [MachinePin] {
        machines.flatMap { machine in
            (model.command[machine.id]?.pins ?? []).filter { $0.kind != "needs-you" }.map { MachinePin(machine: machine, pin: $0) }
        }
    }

    private var limits: [PlanLimit] {
        // One account's limits look the same from every machine: show each window once.
        var seen = Set<String>()
        return machines.flatMap { model.command[$0.id]?.limits ?? [] }.filter { seen.insert($0.type).inserted }
    }

    var body: some View {
        VStack(spacing: 10) {
            SectionLabel(text: "Needs you · \(model.waiting)", color: model.waiting > 0 ? Theme.approval : Theme.muted).padding(.top, 8)
            if model.waiting == 0 {
                Card {
                    Label("Nothing waits on you.", systemImage: "checkmark.circle")
                        .foregroundStyle(Theme.muted)
                }
            }
            ForEach(machines) { machine in
                MachineNeeds(model: model, machine: machine, view: model.command[machine.id] ?? CommandView())
            }

            if !running.isEmpty {
                SectionLabel(text: "Happening now · \(running.count)").padding(.top, 8)
                Card {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(running) { item in
                            SessionLink(machine: item.machine.id, sessionId: item.session.sessionId) {
                                HStack(spacing: 10) {
                                    Circle().fill(item.session.status == "waiting" ? Theme.approval : Theme.amber).frame(width: 8, height: 8)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(item.session.title.isEmpty ? "Untitled" : item.session.title).lineLimit(1)
                                        Text("\(item.session.folder) · \(item.machine.name)").font(.footnote).foregroundStyle(Theme.muted)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if !otherPins.isEmpty {
                SectionLabel(text: "Pinned").padding(.top, 8)
                ForEach(otherPins) { item in
                    PinTile(model: model, machine: item.machine, pin: item.pin)
                }
            }

            if !limits.isEmpty {
                SectionLabel(text: "Plan").padding(.top, 8)
                Card {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(limits, id: \.type) { limit in
                            LimitRow(limit: limit)
                        }
                    }
                }
            }
        }
    }
}

/// One machine's asks on Command: approvals, questions, sign-ins and needs-you pins.
private struct MachineNeeds: View {
    let model: HomeModel
    let machine: MachineInfo
    let view: CommandView
    @Environment(AppModel.self) private var app

    var body: some View {
        ForEach(view.approvals, id: \.request.requestId) { approval in
            ApprovalTile(model: model, machine: machine, approval: approval, title: title(approval.sessionId, machine.id))
        }
        ForEach(view.asks, id: \.ask.id) { ask in
            Card {
                VStack(alignment: .leading, spacing: 8) {
                    Text(ask.ask.title ?? "\(ask.ask.server) asks something").font(.headline)
                    Text(ask.ask.message).font(.callout)
                    Text("\(title(ask.sessionId, machine.id)) · \(machine.name)").font(.footnote).foregroundStyle(Theme.muted)
                    OpenButton(machine: machine.id, sessionId: ask.sessionId, label: "Answer in the session")
                }
            }
        }
        ForEach(view.signIns, id: \.name) { signIn in
            Card {
                VStack(alignment: .leading, spacing: 8) {
                    Text(signIn.status == "failed" ? "\(signIn.name) stopped working" : "\(signIn.name) needs you to sign in again").font(.headline)
                    Text("MCP server · \(machine.name)").font(.footnote).foregroundStyle(Theme.muted)
                    HStack {
                        Button("Connect again") { model.reconnect(signIn, on: machine.id) }
                            .buttonStyle(.borderedProminent).tint(Theme.amber)
                        OpenButton(machine: machine.id, sessionId: signIn.sessionId, label: "Open the session")
                    }
                }
            }
        }
        ForEach(view.pins.filter { $0.kind == "needs-you" }) { pin in
            PinTile(model: model, machine: machine, pin: pin)
        }
    }

    private func title(_ sessionId: String, _ machine: String) -> String {
        let found = app.sessions[machine]?.first { $0.sessionId == sessionId }?.title ?? ""
        return found.isEmpty ? "A session" : "\u{201C}\(found)\u{201D}"
    }
}

private struct ApprovalTile: View {
    let model: HomeModel
    let machine: MachineInfo
    let approval: CommandView.Approval
    let title: String

    var body: some View {
        let request = approval.request
        Card {
            VStack(alignment: .leading, spacing: 8) {
                Text(heading).font(.headline)
                if let detail = request.description ?? request.reason, !detail.isEmpty {
                    Text(detail).font(.callout)
                }
                Text("\(title) · \(machine.name)").font(.footnote).foregroundStyle(Theme.muted)
                if request.questions?.isEmpty == false {
                    OpenButton(machine: machine.id, sessionId: approval.sessionId, label: "Answer in the session")
                } else {
                    HStack {
                        Button("Deny") { model.answer(approval, on: machine.id, allow: false) }
                            .buttonStyle(.bordered)
                        Spacer()
                        if let always = request.always, !always.scopes.isEmpty {
                            Menu("Always…") {
                                Section(always.what.joined(separator: ", ")) {
                                    ForEach(always.scopes, id: \.self) { scope in
                                        Button(ApprovalCard.scopeName(scope)) { model.answer(approval, on: machine.id, allow: true, always: scope) }
                                    }
                                }
                            }
                            .buttonStyle(.bordered)
                        }
                        Button("Allow") { model.answer(approval, on: machine.id, allow: true) }
                            .buttonStyle(.borderedProminent)
                            .tint(Theme.amber)
                    }
                }
            }
        }
    }

    private var heading: String {
        let request = approval.request
        if let question = request.questions?.first?.question { return "Answer: \(question)" }
        if let title = request.title, !title.isEmpty { return title }
        return request.toolName == "Bash" ? "Allow a command" : "Allow \(request.toolName ?? "a tool")"
    }
}

private struct PinTile: View {
    let model: HomeModel
    let machine: MachineInfo
    let pin: HomePin

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Image(systemName: pin.kind == "needs-you" ? "sparkles" : pin.kind == "status" ? "info.circle" : "note.text")
                        .foregroundStyle(pin.kind == "needs-you" ? Theme.approval : Theme.amber)
                    Text(pin.title).font(.headline)
                }
                if let words = pin.body { Text(words).font(.callout) }
                HStack {
                    if let session = pin.sessionId {
                        OpenButton(machine: machine.id, sessionId: session, label: "Open the session")
                    }
                    Spacer()
                    Button("Done") { Task { await model.dismiss(pin, on: machine.id) } }
                        .buttonStyle(.bordered)
                }
            }
        }
    }
}

private struct OpenButton: View {
    let machine: String
    let sessionId: String
    let label: String
    @Environment(AppModel.self) private var app

    var body: some View {
        Button(label) {
            let title = app.sessions[machine]?.first { $0.sessionId == sessionId }?.title ?? ""
            app.openRequest = SessionRef(machine: machine, sessionId: sessionId, title: title)
        }
        .buttonStyle(.bordered)
    }
}

private struct LimitRow: View {
    let limit: PlanLimit

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(name).font(.callout)
                Spacer()
                if let used = limit.utilization {
                    Text("\(Int((used * 100).rounded()))% used").font(.footnote).foregroundStyle(Theme.muted)
                }
            }
            if let used = limit.utilization {
                ProgressView(value: min(1, max(0, used)))
                    .tint(used > 0.85 ? Theme.approval : Theme.amber)
            }
            if let reset = limit.resetsAt.flatMap(Clock.date) {
                Text("Resets \(Clock.say(reset))").font(.caption).foregroundStyle(Theme.muted)
            }
        }
    }

    private var name: String {
        switch limit.type {
        case "five_hour": return "Five-hour window"
        case "seven_day": return "This week"
        case "seven_day_opus": return "This week, Opus"
        default: return limit.type.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}

// MARK: Time

/// Times as the web page says them: a clock time today, a weekday this week, a date before that.
enum Clock {
    private static let full: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let plain = ISO8601DateFormatter()

    static func date(_ iso: String) -> Date? { full.date(from: iso) ?? plain.date(from: iso) }

    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    static func say(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return time(date) }
        if abs(date.timeIntervalSinceNow) < 6 * 86_400 {
            return date.formatted(.dateTime.weekday(.abbreviated)) + " " + time(date)
        }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }
}
