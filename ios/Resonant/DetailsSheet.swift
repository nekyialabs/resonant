import PhotosUI
import SwiftUI

/// A conversation's details, behind the (i) in its top bar: its name, the model and mode its
/// messages use, its background picture, and pin or settle. The phone header keeps only the
/// title and this button; anything new for a session goes here.
struct DetailsSheet: View {
    let model: ConversationModel
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var picture: PhotosPickerItem?
    @State private var settingPicture = false
    @State private var thumbnail: UIImage?

    private var session: SessionSummary? {
        app.sessions[model.ref.machine]?.first { $0.sessionId == model.ref.sessionId }
    }

    private var machineName: String {
        app.machines.first { $0.id == model.ref.machine }?.name ?? "This machine"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Name") {
                    TextField("Name", text: $title)
                        .submitLabel(.done)
                        .onSubmit(rename)
                }
                .listRowBackground(Theme.surface)

                Section {
                    ModelPicker(model: model)
                    Picker("Mode", selection: Binding(get: { model.mode ?? "default" }, set: { model.setMode($0) })) {
                        ForEach(ModeMenu.modes, id: \.value) { mode in
                            Label(mode.label, systemImage: mode.icon).tag(mode.value)
                        }
                    }
                } header: {
                    Text("Model and mode")
                } footer: {
                    Text("The model is kept on this iPhone for this session, and goes with each message you send from here.")
                }
                .listRowBackground(Theme.surface)

                Section {
                    if let thumbnail {
                        Image(uiImage: thumbnail)
                            .resizable()
                            .scaledToFill()
                            .frame(height: 120)
                            .frame(maxWidth: .infinity)
                            .clipShape(.rect(cornerRadius: 12))
                            .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
                    }
                    PhotosPicker(selection: $picture, matching: .images) {
                        HStack {
                            Label(model.backdrop == nil ? "Choose a picture" : "Change picture", systemImage: "photo")
                            if settingPicture { Spacer(); ProgressView() }
                        }
                    }
                    if model.backdrop != nil {
                        Picker("Strength", selection: Binding(get: { model.backdrop?.strength ?? "soft" }, set: { value in Task { await model.setBackdropStrength(value) } })) {
                            Text("Faint").tag("faint")
                            Text("Soft").tag("soft")
                            Text("Clear").tag("clear")
                        }
                        .pickerStyle(.segmented)
                        Button("Remove picture", systemImage: "xmark", role: .destructive) {
                            Task { await model.removeBackdrop() }
                        }
                    }
                } header: {
                    Text("Background")
                } footer: {
                    Text("Shows softly behind the conversation, here and on the web page. Your agent is told when you set one.")
                }
                .listRowBackground(Theme.surface)

                Section {
                    if let session {
                        Button(session.pinnedAt == nil ? "Pin to the top" : "Unpin", systemImage: session.pinnedAt == nil ? "pin" : "pin.slash") {
                            Task { await app.setPinned(session, on: model.ref.machine, pinned: session.pinnedAt == nil) }
                        }
                        if session.status != "running" {
                            Button(session.archived == true ? "Bring back" : "Settle", systemImage: session.archived == true ? "tray.and.arrow.up" : "checkmark.circle") {
                                Task { await app.setSettled(session, on: model.ref.machine, settled: session.archived != true) }
                            }
                        }
                    }
                    LabeledContent("Machine", value: machineName)
                    if let cwd = session?.cwd {
                        LabeledContent("Folder", value: folderName(cwd))
                    }
                }
                .listRowBackground(Theme.surface)
            }
            .tint(Theme.amber)
            .scrollContentBackground(.hidden)
            .navigationTitle("Details")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        rename()
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .onAppear { title = session?.title ?? model.ref.title }
        .task(id: model.backdrop?.file) { thumbnail = await model.backdropImage() }
        .onChange(of: picture) { _, item in
            guard let item else { return }
            Task {
                settingPicture = true
                defer { settingPicture = false; picture = nil }
                guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else { return }
                await model.setBackdrop(image)
            }
        }
    }

    private func rename() {
        let now = session?.title ?? model.ref.title
        guard title != now else { return }
        Task { await app.rename(model.ref.sessionId, on: model.ref.machine, to: title) }
    }
}

/// The model and effort, as a form row (the message box has the same choice as a menu).
private struct ModelPicker: View {
    let model: ConversationModel
    @Environment(AppModel.self) private var app

    private var list: ModelList? { app.models[model.ref.machine] }

    var body: some View {
        Picker("Model", selection: Binding(get: { model.model ?? "" }, set: { model.model = $0.isEmpty ? nil : $0 })) {
            Text(defaultName).tag("")
            ForEach(list?.models ?? []) { option in
                if option.value != "default" { Text(option.shortName).tag(option.value) }
            }
        }
        .task { await app.loadModels(model.ref.machine) }
        let value = model.model ?? list?.defaults?.model ?? "default"
        if let efforts = list?.models.first(where: { $0.value == value })?.efforts, !efforts.isEmpty {
            Picker("Effort", selection: Binding(get: { model.effort ?? "" }, set: { model.effort = $0.isEmpty ? nil : $0 })) {
                Text("Default").tag("")
                ForEach(efforts, id: \.self) { Text(ModelMenu.effortName($0)).tag($0) }
            }
        }
    }

    private var defaultName: String {
        let value = list?.defaults?.model ?? "default"
        let name = list?.models.first { $0.value == value }?.shortName
        return name.map { "Default (\($0))" } ?? "Default"
    }
}
