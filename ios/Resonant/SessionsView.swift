import SwiftUI

/// Every session, sorted the way the web page's sidebar sorts them (sidebarGroups.ts): pinned
/// ones at the top in the order they were pinned, then each folder by its newest session, with
/// one-session folders gathered into "Other folders", and settled ones out of the way at the
/// bottom. The title is a menu that shows one machine or all of them.
///
/// The list is the content layer, so it's a plain native list on solid rows: the glass stays on
/// the bars and buttons that float above it.
struct SessionsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var path = NavigationPath()
    @State private var composing = false
    /// Empty: every machine.
    @AppStorage("sessions.machine") private var onlyMachine = ""
    /// Folders showing all their sessions instead of the newest five.
    @State private var expanded: Set<String> = []

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if model.isConnected {
                    list
                } else {
                    ConnectView()
                }
            }
            .navigationDestination(for: SessionRef.self) { ref in
                ConversationView(model: model.conversation(ref))
                    .id(ref)
            }
            .navigationDestination(for: SettledList.self) { _ in
                SettledView(rows: sorted.settled)
            }
        }
        .onAppear(perform: openFromLaunch)
        .sheet(isPresented: $composing) {
            NewSessionView(machine: onlyMachine.isEmpty ? nil : onlyMachine)
        }
        .onChange(of: model.openRequest) { _, ref in
            // A new session started (or a fork moved on): open it.
            guard let ref else { return }
            model.openRequest = nil
            composing = false
            path.append(ref)
        }
    }

    private var multi: Bool { model.machines.count > 1 && onlyMachine.isEmpty }

    private var title: String {
        model.machines.first { $0.id == onlyMachine }?.name ?? (model.machines.count > 1 ? "All machines" : "Sessions")
    }

    private var sorted: SessionGroups {
        let machines = model.machines.filter { onlyMachine.isEmpty || $0.id == onlyMachine }
        let rows = machines.flatMap { machine in (model.sessions[machine.id] ?? []).map { SessionItem(machine: machine, session: $0) } }
        return SessionGroups(rows: rows, search: search)
    }

    private var list: some View {
        let groups = sorted
        return List {
            if let since = model.offlineSince {
                Section {
                    OfflineNote(since: since)
                        .listRowBackground(Color.clear)
                }
            }
            if !groups.pinned.isEmpty {
                Section {
                    ForEach(groups.pinned) { row in
                        link(row, showFolder: true)
                    }
                } header: {
                    header("Pinned", systemImage: "pin")
                }
            }
            ForEach(groups.folders) { folder in
                Section {
                    let shown = expanded.contains(folder.id) || !search.isEmpty ? folder.rows : folder.shown
                    ForEach(shown) { row in
                        link(row, showFolder: folder.isOther)
                    }
                    if shown.count < folder.rows.count {
                        Button("Show \(folder.rows.count - shown.count) more") {
                            withAnimation(.snappy) { _ = expanded.insert(folder.id) }
                        }
                        .font(.footnote)
                        .foregroundStyle(Theme.amber)
                        .listRowBackground(Theme.surface)
                    }
                } header: {
                    header(folder.name, systemImage: folder.isOther ? "folder.badge.questionmark" : "folder",
                           detail: multi ? folder.machine.name : nil, offline: !folder.machine.online)
                }
            }
            if !groups.settled.isEmpty && search.isEmpty {
                Section {
                    NavigationLink(value: SettledList()) {
                        LabeledContent("Settled", value: "\(groups.settled.count)")
                    }
                    .listRowBackground(Theme.surface)
                }
            }
            if groups.isEmpty {
                if model.loading {
                    ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
                } else {
                    ContentUnavailableView(search.isEmpty ? "No sessions yet" : "Nothing matches",
                                           systemImage: "text.bubble",
                                           description: Text(search.isEmpty ? "Pull down to look again." : "Try another word."))
                        .listRowBackground(Color.clear)
                }
            }
        }
        // A session that moves up slides there, so the row under your finger doesn't swap in a blink.
        .animation(.snappy, value: search.isEmpty ? groups.order : [])
        .listStyle(.insetGrouped)
        .listSectionSpacing(18)
        .scrollContentBackground(.hidden)
        .background(AmbientBackground())
        .navigationTitle(title)
        .toolbarTitleMenu {
            if model.machines.count > 1 {
                Picker("Machine", selection: $onlyMachine) {
                    Label("All machines", systemImage: "square.stack").tag("")
                    ForEach(model.machines) { machine in
                        Label(machine.name, systemImage: machine.online ? "desktopcomputer" : "desktopcomputer.trianglebadge.exclamationmark")
                            .tag(machine.id)
                    }
                }
            }
        }
        .toolbar {
            if model.isConnected {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New session", systemImage: "square.and.pencil") { composing = true }
                }
            }
        }
        .searchable(text: $search, prompt: "Search sessions")
        .refreshable { await model.refresh() }
    }

    private func link(_ row: SessionItem, showFolder: Bool) -> some View {
        NavigationLink(value: SessionRef(machine: row.machine.id, sessionId: row.session.sessionId, title: row.session.title)) {
            SessionRow(session: row.session, folder: showFolder ? row.session.folder : nil, machine: multi && showFolder ? row.machine.name : nil)
        }
        .listRowBackground(Theme.surface)
        .swipeActions(edge: .leading) {
            Button {
                Task { await model.setPinned(row.session, on: row.machine.id, pinned: row.session.pinnedAt == nil) }
            } label: {
                Label(row.session.pinnedAt == nil ? "Pin" : "Unpin", systemImage: row.session.pinnedAt == nil ? "pin" : "pin.slash")
            }
            .tint(Theme.amber)
        }
        .swipeActions(edge: .trailing) {
            if row.session.pinnedAt == nil && row.session.status != "running" && row.session.status != "waiting" {
                Button {
                    Task { await model.setSettled(row.session, on: row.machine.id, settled: true) }
                } label: {
                    Label("Settle", systemImage: "archivebox")
                }
                .tint(Theme.lavender)
            }
        }
    }

    private func header(_ text: String, systemImage: String, detail: String? = nil, offline: Bool = false) -> some View {
        HStack(spacing: 6) {
            Image(systemName: systemImage).imageScale(.small)
            Text(text).lineLimit(1)
            Spacer()
            if let detail {
                if offline { Image(systemName: "wifi.slash").imageScale(.small) }
                Text(detail)
            }
        }
        .font(.footnote.weight(.semibold))
        .textCase(nil)
        .foregroundStyle(Theme.muted)
    }

    /// `-openSession <id>` at launch opens that conversation (the screenshot script uses it).
    private func openFromLaunch() {
        // Asked for from Home while this tab wasn't showing yet.
        if let ref = model.openRequest {
            model.openRequest = nil
            path.append(ref)
        }
        if UserDefaults.standard.string(forKey: "sheet") == "new" { composing = true }
        if model.demo, let stops = UserDefaults.standard.string(forKey: "tour") {
            // `-tour a,b,a`: opens one session after another, as a person going between them.
            Task {
                try? await Task.sleep(for: .seconds(2))
                for stop in stops.split(separator: ",") {
                    guard let session = model.sessions[localMachine]?.first(where: { $0.sessionId == stop }) else { continue }
                    path.append(SessionRef(machine: localMachine, sessionId: session.sessionId, title: session.title))
                    try? await Task.sleep(for: .seconds(2.2))
                    path.removeLast()
                    try? await Task.sleep(for: .seconds(1))
                }
            }
            return
        }
        guard path.isEmpty, let id = UserDefaults.standard.string(forKey: "openSession") else { return }
        for (machine, list) in model.sessions {
            if let session = list.first(where: { $0.sessionId == id }) {
                path.append(SessionRef(machine: machine, sessionId: id, title: session.title))
            }
        }
    }
}

private struct SettledList: Hashable {}

/// A session with the machine it's on.
struct SessionItem: Identifiable {
    let machine: MachineInfo
    let session: SessionSummary
    var id: String { machine.id + "/" + session.sessionId }
}

/// The sidebar's sorting (web/src/sidebarGroups.ts and App.tsx), for the phone.
struct SessionGroups {
    struct Folder: Identifiable {
        let id: String
        let name: String
        let machine: MachineInfo
        let rows: [SessionItem]
        var isOther = false
        /// The newest five, and anything older that needs you.
        var shown: [SessionItem] {
            rows.enumerated().filter { $0.offset < 5 || $0.element.session.status == "waiting" }.map(\.element)
        }
    }

    var pinned: [SessionItem] = []
    var folders: [Folder] = []
    var settled: [SessionItem] = []
    var isEmpty: Bool { pinned.isEmpty && folders.isEmpty }
    /// Every row's id from top to bottom.
    var order: [String] { pinned.map(\.id) + folders.flatMap { $0.rows.map(\.id) } }

    init(rows: [SessionItem], search: String) {
        let busy = { (s: SessionSummary) in s.status == "running" || s.status == "waiting" }
        let shown = rows
            .filter { search.isEmpty || "\($0.session.title) \($0.session.cwd ?? "")".localizedCaseInsensitiveContains(search) }
            .sorted { $0.session.lastModified > $1.session.lastModified }
        // Pinned sessions sit at the top, in the order they were pinned, and leave their folder.
        pinned = shown.filter { $0.session.pinnedAt != nil && $0.session.archived != true }
            .sorted { ($0.session.pinnedAt ?? 0) < ($1.session.pinnedAt ?? 0) }
        let open = shown.filter { (busy($0.session) || $0.session.archived != true) && !($0.session.pinnedAt != nil && $0.session.archived != true) }
        settled = shown.filter { !busy($0.session) && $0.session.archived == true }

        // Each machine in turn, then its folders by their newest session.
        var machineOrder: [String] = []
        for row in open where !machineOrder.contains(row.machine.id) { machineOrder.append(row.machine.id) }
        for machineId in machineOrder {
            let mine = open.filter { $0.machine.id == machineId }
            guard let machine = mine.first?.machine else { continue }
            var order: [String] = []
            var byFolder: [String: [SessionItem]] = [:]
            for row in mine {
                let key = row.session.cwd ?? ""
                if byFolder[key] == nil { order.append(key) }
                byFolder[key, default: []].append(row)
            }
            // A one-session folder, or no folder: gathered when there are two or more of them.
            let oneOff = order.filter { $0.isEmpty || (byFolder[$0]?.count ?? 0) == 1 }
            let gather = oneOff.count >= 2
            for key in order where !(gather && oneOff.contains(key)) {
                let rows = byFolder[key] ?? []
                guard let first = rows.first else { continue }
                folders.append(Folder(id: machineId + ":" + key, name: first.session.folder, machine: machine, rows: rows))
            }
            if gather {
                let rows = oneOff.flatMap { byFolder[$0] ?? [] }.sorted { $0.session.lastModified > $1.session.lastModified }
                folders.append(Folder(id: machineId + "::other", name: "Other folders", machine: machine, rows: rows, isOther: true))
            }
        }
    }
}

struct SessionRow: View {
    let session: SessionSummary
    /// Shown where the row sits outside its folder (Pinned, Other folders, Settled).
    var folder: String?
    /// Shown with the folder when every machine is listed.
    var machine: String?

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(session.title.isEmpty ? "Untitled" : session.title)
                    .font(.body)
                    .lineLimit(1)
                let place = [folder, machine].compactMap { $0 }.joined(separator: " · ")
                if !place.isEmpty {
                    Text(place)
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            switch session.status {
            case "waiting": StatePill(text: "Needs you", color: Theme.approval)
            case "running":
                HStack(spacing: 5) {
                    Circle().fill(Theme.amber).frame(width: 6, height: 6)
                    Text("Working").font(.footnote)
                }
                .foregroundStyle(Theme.amber)
            default:
                Text(Self.when(session.lastModified)).font(.footnote).foregroundStyle(Theme.muted)
            }
        }
        .padding(.vertical, 2)
    }

    /// "10:06" today, "Yesterday", a weekday this week, then a date.
    static func when(_ ms: Double) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        if let days = calendar.dateComponents([.day], from: date, to: Date()).day, days < 7 {
            return date.formatted(.dateTime.weekday(.abbreviated))
        }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }
}

/// Sessions put away with Settle, newest first. Swipe to bring one back.
private struct SettledView: View {
    @Environment(AppModel.self) private var model
    let rows: [SessionItem]

    var body: some View {
        List {
            ForEach(rows) { row in
                NavigationLink(value: SessionRef(machine: row.machine.id, sessionId: row.session.sessionId, title: row.session.title)) {
                    SessionRow(session: row.session, folder: row.session.folder)
                }
                .listRowBackground(Theme.surface)
                .swipeActions(edge: .trailing) {
                    Button {
                        Task { await model.setSettled(row.session, on: row.machine.id, settled: false) }
                    } label: {
                        Label("Bring back", systemImage: "arrow.uturn.backward")
                    }
                    .tint(Theme.amber)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(AmbientBackground())
        .navigationTitle("Settled")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct StatePill: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 9)
            .padding(.vertical, 3)
            .background(color.opacity(0.12), in: .capsule)
    }
}

/// Shown over saved content while the server can't be reached. A plain line, not a card.
struct OfflineNote: View {
    let since: Date

    var body: some View {
        Label("Offline · showing what was here at \(since.formatted(date: .omitted, time: .shortened))", systemImage: "wifi.slash")
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .frame(maxWidth: .infinity)
    }
}
