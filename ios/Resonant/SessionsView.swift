import SwiftUI

/// Every session, machine first and then folder, like the web page's sidebar.
struct SessionsView: View {
    @State private var search = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    ForEach(Sample.machines) { machine in
                        MachineHeader(machine: machine)
                        GlassCard(padding: 0) {
                            VStack(alignment: .leading, spacing: 0) {
                                ForEach(machine.folders) { folder in
                                    Text(folder.path)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(Theme.muted)
                                        .padding(.horizontal, 16)
                                        .padding(.top, 10)
                                    ForEach(folder.sessions) { session in
                                        NavigationLink {
                                            ConversationPlaceholder(title: session.title)
                                        } label: {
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
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .background(AmbientBackground())
            .navigationTitle("Sessions")
            .searchable(text: $search, prompt: "Search")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New session", systemImage: "plus") {}
                }
            }
        }
    }
}

private struct MachineHeader: View {
    let machine: SampleMachine

    var body: some View {
        HStack {
            Circle().fill(Theme.done).frame(width: 7, height: 7)
            Text(machine.name).font(.footnote.weight(.semibold))
            Spacer()
            Text(machine.note).font(.footnote)
        }
        .foregroundStyle(Theme.muted)
        .padding(.horizontal, 4)
        .padding(.top, 14)
    }
}

private struct SessionRow: View {
    let session: SampleSession

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title).font(.body.weight(.medium)).lineLimit(1)
                Text(session.line).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
            }
            Spacer(minLength: 8)
            switch session.state {
            case .needsYou: StatePill(text: "Needs you", color: Theme.approval)
            case .working: StatePill(text: "Working", color: Theme.amber)
            case .idle: Text(session.when).font(.footnote).foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

private struct StatePill: View {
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

/// Stands in for the conversation, which comes with the connection to a real server.
struct ConversationPlaceholder: View {
    let title: String

    var body: some View {
        ContentUnavailableView(
            "Conversations come next",
            systemImage: "text.bubble",
            description: Text("This build shows the app's shape. Live chats arrive once it connects to your Resonant.")
        )
        .background(AmbientBackground())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}
