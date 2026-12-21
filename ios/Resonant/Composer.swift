import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The message box at the bottom of a conversation: the one glass surface there (it floats over
/// the reading). Words, photos, files and voice notes; the model and mode under the words, as on
/// the web page. While Claude works, Send goes in at its next step (hold it to send once the turn
/// ends instead) and Stop ends the turn.
struct Composer: View {
    @Bindable var model: ConversationModel
    @Environment(AppModel.self) private var app
    var focused: FocusState<Bool>.Binding
    @State private var recorder = VoiceRecorder()
    @State private var picking = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var importing = false
    @State private var problem: String?

    private var hasWords: Bool { !model.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var canSend: Bool { hasWords || !model.attachments.isEmpty }

    var body: some View {
        // Glass pieces side by side, as in Messages on iOS 26: the + button, the field, and Send or
        // Stop. One container, so they share the light and melt together as they move.
        GlassEffectContainer(spacing: 10) {
            VStack(alignment: .leading, spacing: 8) {
                if let problem {
                    Text(problem)
                        .font(.footnote)
                        .foregroundStyle(Theme.approval)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .glassEffect(.regular, in: .capsule)
                }
                HStack(alignment: .bottom, spacing: 8) {
                    if !recorder.recording {
                        Menu {
                            Button("Photos", systemImage: "photo.on.rectangle") { picking = true }
                            Button("Files", systemImage: "folder") { importing = true }
                        } label: {
                            Image(systemName: "plus")
                                .font(.title3.weight(.medium))
                                .foregroundStyle(Theme.text)
                                .frame(width: 46, height: 46)
                                .glassEffect(.regular.interactive(), in: .circle)
                        }
                        .accessibilityLabel("Add photos or files")
                    }
                    field
                    if canSend && !recorder.recording {
                        SendButton(working: model.working) { later in send(queue: later) }
                    } else if model.working && !recorder.recording {
                        Button { model.interrupt() } label: {
                            Image(systemName: "stop.fill")
                                .font(.body)
                                .foregroundStyle(Theme.text)
                                .frame(width: 46, height: 46)
                                .glassEffect(.regular.interactive(), in: .circle)
                        }
                        .accessibilityLabel("Stop")
                    }
                }
                // The field makes room for Send and Stop instead of snapping to a new width.
                .animation(.snappy(duration: 0.2), value: canSend)
                .animation(.snappy(duration: 0.2), value: model.working)
            }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
        // A swipe down on the bar itself puts the keyboard away too.
        .simultaneousGesture(DragGesture(minimumDistance: 16).onEnded { drag in
            if drag.translation.height > 24 && abs(drag.translation.width) < drag.translation.height { focused.wrappedValue = false }
        })
        .photosPicker(isPresented: $picking, selection: $photos, maxSelectionCount: 6, matching: .images)
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            Task { await addPhotos(items) }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf, .image, .audio, .text, .sourceCode, .json, .commaSeparatedText], allowsMultipleSelection: true) { result in
            if case let .success(urls) = result { addFiles(urls) }
        }
    }

    /// The words (or the recording), with what's attached above and the model and mode under them.
    private var field: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !model.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(model.attachments) { file in
                            AttachmentChip(file: file) { model.attachments.removeAll { $0.id == file.id } }
                        }
                    }
                }
                .padding(.top, 4)
            }
            if recorder.recording {
                RecordingBar(recorder: recorder, cancel: recorder.cancel, send: sendVoice)
            } else {
                TextField(model.working ? "Add to what's happening…" : "Message", text: $model.text, axis: .vertical)
                    .lineLimit(1 ... 6)
                    .focused(focused)
                    .padding(.horizontal, 6)
                    .padding(.top, 6)
                HStack(spacing: 2) {
                    ModelMenu(model: model)
                    ModeMenu(model: model)
                    Spacer(minLength: 4)
                    if !canSend {
                        Button { Task { await startVoice() } } label: {
                            Image(systemName: "mic").font(.body.weight(.medium)).frame(width: 32, height: 30)
                        }
                        .foregroundStyle(Theme.text)
                        .accessibilityLabel("Record a voice note")
                    }
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 23))
    }

    private func send(queue later: Bool) {
        model.send(queue: later)
        problem = nil
    }

    // MARK: Voice notes

    private func startVoice() async {
        problem = nil
        focused.wrappedValue = false
        if let error = await recorder.start() { problem = error }
    }

    /// Stops recording and sends the note at once, with any words already written.
    private func sendVoice() {
        guard let note = recorder.finish() else { return }
        model.attachments.append(note)
        send(queue: false)
    }

    // MARK: Pictures and files

    private func addPhotos(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() {
            guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
                problem = "One picture couldn't be opened."
                continue
            }
            // Made small enough for Claude to read, keeping what it can see.
            guard let jpeg = Pictures.jpeg(image, longest: 2000) else { continue }
            let name = "photo-\(model.attachments.count + index + 1).jpg"
            model.attachments.append(Attachment(kind: "image", name: name, mediaType: "image/jpeg", data: jpeg.base64EncodedString(),
                                          preview: Pictures.jpeg(image, longest: 160, quality: 0.7)))
        }
    }

    private func addFiles(_ urls: [URL]) {
        for url in urls {
            let open = url.startAccessingSecurityScopedResource()
            defer { if open { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else {
                problem = "\(url.lastPathComponent) couldn't be read."
                continue
            }
            let name = url.lastPathComponent
            let type = UTType(filenameExtension: url.pathExtension) ?? .data
            if type.conforms(to: .image), let image = UIImage(data: data), let jpeg = Pictures.jpeg(image, longest: 2000) {
                model.attachments.append(Attachment(kind: "image", name: name, mediaType: "image/jpeg", data: jpeg.base64EncodedString(),
                                              preview: Pictures.jpeg(image, longest: 160, quality: 0.7)))
            } else if type.conforms(to: .pdf) {
                guard data.count <= 20_000_000 else { problem = "\(name) is over 20 MB."; continue }
                model.attachments.append(Attachment(kind: "pdf", name: name, mediaType: "application/pdf", data: data.base64EncodedString()))
            } else if type.conforms(to: .audio) {
                // Claude can't hear: the machine listens to it and sends what it heard.
                guard data.count <= 15_000_000 else { problem = "\(name) is over 15 MB."; continue }
                model.attachments.append(Attachment(kind: "audio", name: name, mediaType: type.preferredMIMEType ?? "audio/mpeg", data: data.base64EncodedString()))
            } else if let text = String(data: data, encoding: .utf8) {
                guard data.count <= 2_000_000 else { problem = "\(name) is over 2 MB."; continue }
                model.attachments.append(Attachment(kind: "text", name: name, mediaType: type.preferredMIMEType ?? "text/plain", data: text))
            } else {
                problem = "\(name): Resonant can send pictures, PDFs, audio and text files."
            }
        }
    }
}

/// Send. While Claude works, a tap puts it in at the next step; holding offers "after this turn".
private struct SendButton: View {
    let working: Bool
    let send: (_ later: Bool) -> Void

    var body: some View {
        if working {
            Menu {
                Button("Send now", systemImage: "arrow.up") { send(false) }
                Button("Send after this turn", systemImage: "clock") { send(true) }
            } label: {
                arrow
            } primaryAction: {
                send(false)
            }
            .accessibilityLabel("Send")
        } else {
            Button { send(false) } label: { arrow }
                .accessibilityLabel("Send")
        }
    }

    /// Amber-tinted glass: the one coloured control in the bar.
    private var arrow: some View {
        Image(systemName: "arrow.up")
            .font(.title3.weight(.semibold))
            .foregroundStyle(.white)
            .frame(width: 46, height: 46)
            .glassEffect(.regular.tint(Theme.amber).interactive(), in: .circle)
    }
}

/// The model this session's messages use: the machine's default unless one is picked here.
struct ModelMenu: View {
    let model: ConversationModel
    @Environment(AppModel.self) private var app

    private var list: ModelList? { app.models[model.ref.machine] }
    private var current: ModelOption? {
        let value = model.model ?? list?.defaults?.model ?? "default"
        return list?.models.first { $0.value == value }
    }

    var body: some View {
        Menu {
            Picker("Model", selection: Binding(get: { model.model ?? "" }, set: { model.model = $0.isEmpty ? nil : $0 })) {
                Text("Default").tag("")
                ForEach(list?.models ?? []) { option in
                    if option.value != "default" {
                        Text(option.shortName).tag(option.value)
                    }
                }
            }
            if let efforts = current?.efforts, !efforts.isEmpty {
                Picker("Effort", selection: Binding(get: { model.effort ?? "" }, set: { model.effort = $0.isEmpty ? nil : $0 })) {
                    Text("Default effort").tag("")
                    ForEach(efforts, id: \.self) { Text(Self.effortName($0)).tag($0) }
                }
            }
        } label: {
            MenuLabel(text: current?.shortName ?? "Model")
        }
        .task { await app.loadModels(model.ref.machine) }
    }

    static func effortName(_ effort: String) -> String {
        switch effort {
        case "xhigh": return "Extra high"
        default: return effort.prefix(1).uppercased() + effort.dropFirst()
        }
    }
}

/// How much Claude may do without asking.
struct ModeMenu: View {
    let model: ConversationModel

    struct Mode: Hashable {
        let value: String
        let label: String
        let icon: String
    }

    /// The web page's names (ModePicker.tsx).
    static let modes = [
        Mode(value: "default", label: "Ask before acting", icon: "checkmark.shield"),
        Mode(value: "acceptEdits", label: "Accept edits", icon: "pencil.and.list.clipboard"),
        Mode(value: "plan", label: "Plan first", icon: "list.bullet.clipboard"),
        Mode(value: "bypassPermissions", label: "Full access", icon: "exclamationmark.shield"),
    ]

    var body: some View {
        Menu {
            Picker("Mode", selection: Binding(get: { model.mode ?? "default" }, set: { model.setMode($0) })) {
                ForEach(Self.modes, id: \.value) { mode in
                    Label(mode.label, systemImage: mode.icon).tag(mode.value)
                }
            }
        } label: {
            MenuLabel(text: Self.modes.first { $0.value == (model.mode ?? "default") }?.label ?? "Ask before acting",
                      warning: model.mode == "bypassPermissions")
        }
    }
}

private struct MenuLabel: View {
    let text: String
    var warning = false

    var body: some View {
        HStack(spacing: 3) {
            Text(text).lineLimit(1)
            Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .semibold))
        }
        .font(.footnote.weight(.medium))
        .foregroundStyle(warning ? Theme.approval : Theme.muted)
        .padding(.horizontal, 8)
        .frame(height: 30)
        .contentShape(Rectangle())
    }
}

private struct AttachmentChip: View {
    let file: Attachment
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            if let preview = file.preview, let image = UIImage(data: preview) {
                Image(uiImage: image).resizable().scaledToFill().frame(width: 34, height: 34).clipShape(.rect(cornerRadius: 8))
            } else {
                Image(systemName: icon).foregroundStyle(Theme.amber).frame(width: 34, height: 34)
                    .background(Theme.inset, in: .rect(cornerRadius: 8))
            }
            Text(file.name).font(.footnote).lineLimit(1).frame(maxWidth: 120, alignment: .leading)
            Button(action: remove) {
                Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.muted)
            }
            .accessibilityLabel("Remove \(file.name)")
        }
        .padding(4)
        .padding(.trailing, 4)
        .background(Theme.surface, in: .rect(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line))
    }

    private var icon: String {
        switch file.kind {
        case "pdf": return "doc.text"
        case "audio": return "waveform"
        default: return "doc"
        }
    }
}

/// While a voice note records: how long, how loud, and throw away or send.
private struct RecordingBar: View {
    let recorder: VoiceRecorder
    let cancel: () -> Void
    let send: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Button(action: cancel) {
                Image(systemName: "trash").frame(width: 34, height: 34)
            }
            .foregroundStyle(Theme.muted)
            .accessibilityLabel("Throw away")
            Circle().fill(Theme.approval).frame(width: 8, height: 8)
                .opacity(recorder.blink ? 1 : 0.3)
            Text(Duration.seconds(recorder.elapsed).formatted(.time(pattern: .minuteSecond)))
                .font(.callout.monospacedDigit())
            Levels(levels: recorder.levels)
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Theme.background)
                    .frame(width: 34, height: 34)
                    .background(Theme.amber, in: .circle)
            }
            .accessibilityLabel("Send voice note")
        }
        .frame(minHeight: 44)
    }
}

private struct Levels: View {
    let levels: [Float]

    var body: some View {
        HStack(alignment: .center, spacing: 2) {
            ForEach(Array(levels.enumerated()), id: \.offset) { _, level in
                Capsule().fill(Theme.amber.opacity(0.8))
                    .frame(width: 3, height: max(3, CGFloat(level) * 26))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: 28, alignment: .trailing)
        .clipped()
        .animation(.linear(duration: 0.1), value: levels)
    }
}

/// Records a voice note as AAC (.m4a), which the machine listens to and writes out for Claude.
@MainActor
@Observable
final class VoiceRecorder {
    var recording = false
    var elapsed: Double = 0
    var levels: [Float] = []
    var blink = true
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var started = Date()

    private var file: URL { FileManager.default.temporaryDirectory.appending(path: "voice-note.m4a") }

    /// Starts recording; an error to show when the microphone can't be used.
    func start() async -> String? {
        guard await AVAudioApplication.requestRecordPermission() else {
            return "Resonant can't use the microphone. Turn it on in Settings › Apps › Resonant."
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .spokenAudio, options: [.defaultToSpeaker])
            try session.setActive(true)
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ]
            let recorder = try AVAudioRecorder(url: file, settings: settings)
            recorder.isMeteringEnabled = true
            guard recorder.record() else { return "The recording didn't start." }
            self.recorder = recorder
        } catch {
            return error.localizedDescription
        }
        started = Date()
        elapsed = 0
        levels = []
        recording = true
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
        return nil
    }

    private func tick() {
        guard let recorder, recording else { return }
        recorder.updateMeters()
        // -50 dB and below is silence; 0 dB is as loud as it goes.
        let level = max(0, min(1, (recorder.averagePower(forChannel: 0) + 50) / 50))
        levels.append(level)
        if levels.count > 40 { levels.removeFirst(levels.count - 40) }
        elapsed = Date().timeIntervalSince(started)
        if Int(elapsed * 10) % 6 == 0 { blink.toggle() }
    }

    /// Stops and hands back the note, ready to send.
    func finish() -> Attachment? {
        guard let recorder else { return nil }
        let seconds = recorder.currentTime
        end()
        guard let data = try? Data(contentsOf: file), seconds > 0.3 else { return nil }
        try? FileManager.default.removeItem(at: file)
        return Attachment(kind: "audio", name: "voice-note.m4a", mediaType: "audio/mp4", data: data.base64EncodedString(),
                          voice: true, seconds: (seconds * 10).rounded() / 10)
    }

    func cancel() {
        end()
        try? FileManager.default.removeItem(at: file)
    }

    private func end() {
        timer?.invalidate()
        timer = nil
        recorder?.stop()
        recorder = nil
        recording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
