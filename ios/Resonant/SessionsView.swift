import SwiftUI

/// Every session, machine first and then folder, like the web page's sidebar. A menu at the top
/// picks one machine or all of them.
struct SessionsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var path: [SessionRef] = []
    /// Empty: every machine.
    @AppStorage("sessions.machine") private var onlyMachine = ""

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
                ConversationView(ref: ref)
            }
        }
        .onAppear(perform: openFromLaunch)
    }

    private var shownMachines: [MachineInfo] {
        model.machines.filter { onlyMachine.isEmpty || $0.id == onlyMachine }
    }

    private var list: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                if let since = model.offlineSince {
                    OfflineNote(since: since)
                }
                ForEach(shownMachines) { machine in
                    MachineHeader(machine: machine)
                    let folders = Self.folders(model.sessions[machine.id] ?? [], search: search)
                    if folders.isEmpty {
                        Text(machine.online ? (search.isEmpty ? "No sessions yet" : "Nothing matches") : (machine.error ?? "Can't be reached"))
                            .font(.footnote)
                            .foregroundStyle(Theme.muted)
                            .padding(.horizontal, 4)
                    } else {
                        GlassCard(padding: 0) {
                            VStack(alignment: .leading, spacing: 0) {
                                ForEach(folders, id: \.name) { folder in
                                    Text(folder.name)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(Theme.muted)
                                        .padding(.horizontal, 16)
                                        .padding(.top, 10)
                                    ForEach(folder.sessions) { session in
                                        NavigationLink(value: SessionRef(machine: machine.id, sessionId: session.sessionId, title: session.title)) {
                                            SessionRow(session: session)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                            }
                            .padding(.bottom, 4)
                        }
                    }
                }
                if model.machines.isEmpty {
                    if model.loading {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                    } else {
                        ContentUnavailableView("Nothing here yet", systemImage: "text.bubble",
                                               description: Text("Pull down to look again."))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(AmbientBackground())
        .navigationTitle("Sessions")
        .searchable(text: $search, prompt: "Search")
        .refreshable { await model.refresh() }
        .toolbar {
            if model.machines.count > 1 {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Picker("Machine", selection: $onlyMachine) {
                            Text("All machines").tag("")
                            ForEach(model.machines) { machine in
                                Text(machine.name).tag(machine.id)
                            }
                        }
                    } label: {
                        Label(model.machines.first { $0.id == onlyMachine }?.name ?? "All machines", systemImage: "desktopcomputer")
                            .labelStyle(.titleAndIcon)
                    }
                }
            }
        }
    }

    struct Folder {
        let name: String
        let sessions: [SessionSummary]
    }

    /// Settled sessions stay out, as on the web page. Pinned first, then the newest.
    static func folders(_ sessions: [SessionSummary], search: String) -> [Folder] {
        let shown = sessions
            .filter { $0.archived != true }
            .filter { search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) || $0.folder.localizedCaseInsensitiveContains(search) }
            .sorted { a, b in
                if (a.pinnedAt != nil) != (b.pinnedAt != nil) { return a.pinnedAt != nil }
                return a.lastModified > b.lastModified
            }
        var order: [String] = []
        var byFolder: [String: [SessionSummary]] = [:]
        for session in shown {
            if byFolder[session.folder] == nil { order.append(session.folder) }
            byFolder[session.folder, default: []].append(session)
        }
        return order.map { Folder(name: $0, sessions: byFolder[$0] ?? []) }
    }

    /// `-openSession <id>` at launch opens that conversation (the screenshot script uses it).
    private func openFromLaunch() {
        guard path.isEmpty, let id = UserDefaults.standard.string(forKey: "openSession") else { return }
        for (machine, list) in model.sessions {
            if let session = list.first(where: { $0.sessionId == id }) {
                path = [SessionRef(machine: machine, sessionId: id, title: session.title)]
            }
        }
    }
}

private struct MachineHeader: View {
    let machine: MachineInfo

    var body: some View {
        HStack {
            Circle().fill(machine.online ? Theme.done : Theme.muted.opacity(0.6)).frame(width: 7, height: 7)
            Text(machine.name).font(.footnote.weight(.semibold))
            Spacer()
            Text(machine.local ? "This machine" : machine.online ? "Paired" : "Offline").font(.footnote)
        }
        .foregroundStyle(Theme.muted)
        .padding(.horizontal, 4)
        .padding(.top, 14)
    }
}

private struct SessionRow: View {
    let session: SessionSummary

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    if session.pinnedAt != nil {
                        Image(systemName: "pin.fill").font(.caption2).foregroundStyle(Theme.muted)
                    }
                    Text(session.title.isEmpty ? "Untitled" : session.title).font(.body.weight(.medium)).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            switch session.status {
            case "waiting": StatePill(text: "Needs you", color: Theme.approval)
            case "running": StatePill(text: "Working", color: Theme.amber)
            default:
                Text(Self.when(session.lastModified)).font(.footnote).foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .contentShape(Rectangle())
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

/// Shown over saved content while the server can't be reached.
struct OfflineNote: View {
    let since: Date

    var body: some View {
        Label("Offline · showing what was here at \(since.formatted(date: .omitted, time: .shortened))", systemImage: "wifi.slash")
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .glassEffect(.regular, in: .capsule)
            .frame(maxWidth: .infinity)
    }
}
