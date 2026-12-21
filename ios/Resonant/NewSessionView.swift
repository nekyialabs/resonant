import SwiftUI

/// A new session: which machine, which folder, and the first message. Folders you've worked in
/// lately come first; any other folder on the machine can be picked by browsing. It opens as
/// soon as the machine says it has started.
struct NewSessionView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var machine: String
    @State private var folder = ""
    @State private var text = ""
    @State private var model = ""
    /// The folder's own hooks or MCP servers, when nobody has trusted it yet.
    @State private var untrusted: [String]?
    @State private var checking = false
    @FocusState private var writing: Bool

    init(machine: String?) {
        _machine = State(initialValue: machine ?? localMachine)
    }

    /// Folders of this machine's sessions, newest first.
    private var recent: [String] {
        var seen = Set<String>()
        return (app.sessions[machine] ?? [])
            .sorted { $0.lastModified > $1.lastModified }
            .compactMap(\.cwd)
            .filter { seen.insert($0).inserted }
            .prefix(8)
            .map { $0 }
    }

    private var canStart: Bool {
        !folder.isEmpty && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !app.starting && !checking
    }

    var body: some View {
        NavigationStack {
            Form {
                if app.machines.count > 1 {
                    Section {
                        Picker("Machine", selection: $machine) {
                            ForEach(app.machines.filter(\.online)) { Text($0.name).tag($0.id) }
                        }
                    }
                    .listRowBackground(Theme.surface)
                }

                Section("Folder") {
                    ForEach(recent, id: \.self) { path in
                        Button {
                            folder = path
                            untrusted = nil
                        } label: {
                            FolderLine(path: path, chosen: folder == path)
                        }
                        .foregroundStyle(Theme.text)
                    }
                    NavigationLink {
                        FolderBrowser(machine: machine, start: folder.isEmpty ? nil : folder) { picked in
                            folder = picked
                            untrusted = nil
                        }
                    } label: {
                        if !folder.isEmpty && !recent.contains(folder) {
                            FolderLine(path: folder, chosen: true)
                        } else {
                            Label("Another folder…", systemImage: "folder.badge.plus")
                        }
                    }
                }
                .listRowBackground(Theme.surface)

                Section {
                    TextField("What should we work on?", text: $text, axis: .vertical)
                        .lineLimit(4 ... 10)
                        .focused($writing)
                    Picker("Model", selection: $model) {
                        Text("Default").tag("")
                        ForEach(app.models[machine]?.models ?? []) { option in
                            if option.value != "default" { Text(option.shortName).tag(option.value) }
                        }
                    }
                }
                .listRowBackground(Theme.surface)

                if let untrusted {
                    Section {
                        Text("This folder has its own settings that run things on the machine. Start only if you trust it.")
                        ForEach(untrusted, id: \.self) { Text($0).font(.footnote.monospaced()).foregroundStyle(Theme.muted) }
                        Button("Trust this folder and start") { Task { await trustAndStart() } }
                    } header: {
                        Text("Trust this folder?")
                    }
                    .listRowBackground(Theme.surface)
                }

                if let error = app.startError {
                    Section {
                        Text(error).foregroundStyle(Theme.approval)
                    }
                    .listRowBackground(Theme.surface)
                }
            }
            .tint(Theme.amber)
            .scrollContentBackground(.hidden)
            .background(AmbientBackground())
            .navigationTitle("New session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if app.starting || checking {
                        ProgressView()
                    } else {
                        Button("Start") { Task { await start() } }
                            .disabled(!canStart)
                    }
                }
            }
        }
        .onAppear {
            app.startError = nil
            if folder.isEmpty { folder = recent.first ?? "" }
            if UserDefaults.standard.string(forKey: "sheet") == "new", app.demo {
                text = "Plan the autumn beds: what goes where once the squash come out."
            }
        }
        .onChange(of: machine) { _, _ in
            folder = recent.first ?? ""
            untrusted = nil
        }
        .task(id: machine) { await app.loadModels(machine) }
    }

    private func start() async {
        checking = true
        let found = await app.folderTrust(folder, machine: machine)
        checking = false
        if let found {
            untrusted = found
            return
        }
        app.start(machine: machine, folder: folder, text: text, attachments: [], model: model.isEmpty ? nil : model)
    }

    private func trustAndStart() async {
        do {
            try await app.trustFolder(folder, machine: machine)
            untrusted = nil
            app.start(machine: machine, folder: folder, text: text, attachments: [], model: model.isEmpty ? nil : model)
        } catch {
            app.startError = AppModel.say(error)
        }
    }
}

private struct FolderLine: View {
    let path: String
    let chosen: Bool

    var body: some View {
        HStack {
            Image(systemName: "folder").foregroundStyle(Theme.amber)
            VStack(alignment: .leading, spacing: 1) {
                Text(folderName(path))
                Text(path).font(.caption).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.head)
            }
            Spacer()
            if chosen { Image(systemName: "checkmark").foregroundStyle(Theme.amber) }
        }
    }
}

/// Walks the machine's folders, starting at home (or the folder picked before).
private struct FolderBrowser: View {
    let machine: String
    var start: String?
    let pick: (String) -> Void
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var listing: FolderListing?
    @State private var error: String?

    var body: some View {
        List {
            if let listing {
                Section {
                    Button {
                        pick(listing.path)
                        dismiss()
                    } label: {
                        Label("Use this folder", systemImage: "checkmark.circle")
                    }
                }
                .listRowBackground(Theme.surface)
                Section {
                    ForEach(listing.dirs, id: \.self) { name in
                        NavigationLink(name) {
                            FolderBrowser(machine: machine, start: join(listing, name), pick: pick)
                        }
                    }
                    if let more = listing.more, more > 0 {
                        Text("and \(more) more").foregroundStyle(Theme.muted)
                    }
                } header: {
                    Text(listing.path).textCase(nil).lineLimit(1).truncationMode(.head)
                }
                .listRowBackground(Theme.surface)
            } else if let error {
                Text(error).foregroundStyle(Theme.approval).listRowBackground(Theme.surface)
            } else {
                ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(AmbientBackground())
        .navigationTitle(listing.map { folderName($0.path) } ?? "Folders")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            do { listing = try await app.folder(start, machine: machine) } catch { self.error = AppModel.say(error) }
        }
    }

    private func join(_ listing: FolderListing, _ name: String) -> String {
        // Windows machines use backslashes; the listing says which.
        let sep = listing.sep ?? "/"
        return listing.path.hasSuffix(sep) ? listing.path + name : listing.path + sep + name
    }
}
