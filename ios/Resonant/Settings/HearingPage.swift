import AVFoundation
import SwiftUI

/// How a machine hears voice messages, and who speaks the agent's words.
struct HearingPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.MachineSettings>()

    private var api: MachineAPI { model.reach(machine.id) }

    var body: some View {
        SettingsForm(title: "Hearing and speaking") {
            PageState(page: page, machine: machine.name)
            if let settings = page.value {
                Section {
                    if let listening = settings.voiceListening {
                        Picker("Voice messages", selection: pick(listening, "voiceListening") { $0.voiceListening = $1 }) {
                            Text("Just the words").tag("words")
                            Text("Full listening").tag("full")
                        }
                    }
                    if let chosen = settings.speechModel {
                        let models = settings.speechModels ?? []
                        Picker("Speech to text", selection: pick(chosen, "speechModel") { $0.speechModel = $1 }) {
                            Text("Best available").tag("auto")
                            ForEach(models) { choice in
                                Text(choice.label + (choice.installed == true ? "" : " (\(choice.mb ?? 0) MB)")).tag(choice.id)
                            }
                        }
                    }
                } header: {
                    Text("Hearing")
                } footer: {
                    Text(["Just the words is quicker. Full listening also names the sounds in the voice and the room.", settings.speechStatus.map { "Now: \($0)" }]
                        .compactMap { $0 }.joined(separator: " "))
                }
                VoiceServerSection(api: api, machine: machine)
                SpeakingSection(api: api, machine: machine)
            }
        }
        .task { await page.load { try await api.get("/settings") } }
    }

    private func pick(_ now: String, _ key: String, _ set: @escaping (inout Wire.MachineSettings, String) -> Void) -> Binding<String> {
        Binding(get: { now }, set: { value in
            page.change({ set(&$0, value) }, send: { try await api.send("PATCH", "/settings", [key: value]) })
        })
    }
}

/// A voice server that hears voice notes for this machine, connected with the link from its page.
private struct VoiceServerSection: View {
    let api: MachineAPI
    let machine: MachineInfo
    @State private var page = Loaded<Wire.VoiceServer>()
    @State private var note: String?
    @State private var confirming = false

    var body: some View {
        Section {
            if let server = page.value, server.connected {
                LabeledContent(server.server ?? "Voice server") { dot(server.status) }
                SettingSwitch(title: "Hear on it when it's on", hint: "Off: \(machine.name) hears every voice message itself.", value: server.on != false) { on in
                    page.change({ $0.on = on }, send: { try await api.send("PATCH", "/voice-server", ["on": on]) })
                }
                Button("Test it", systemImage: "ear") { test() }.disabled(page.busy)
                Button("Disconnect", systemImage: "xmark.circle", role: .destructive) { confirming = true }
                    .confirmationDialog("Disconnect the voice server?", isPresented: $confirming, titleVisibility: .visible) {
                        Button("Disconnect", role: .destructive) {
                            note = nil
                            page.act {} then: { try await api.send("DELETE", "/voice-server") }
                        }
                    }
            } else if page.value != nil {
                HStack {
                    Titled(title: "Connect a voice server", hint: "Copy the connect link on its page, then paste it here.")
                    Spacer()
                    if page.busy {
                        ProgressView()
                    } else {
                        PasteButton(payloadType: String.self) { words in
                            guard let link = words.first else { return }
                            Task { @MainActor in connect(link) }
                        }
                        .labelStyle(.iconOnly)
                        .buttonBorderShape(.capsule)
                    }
                }
            } else if page.missing {
                Text("Update \(machine.name)'s Resonant to use this.").foregroundStyle(Theme.muted)
            } else if page.error == nil {
                ProgressView()
            }
            if let error = page.error { ErrorLine(text: error) }
        } header: {
            Text("Voice server")
        } footer: {
            if let note { Text(note) }
        }
        .task { await page.load { try await api.get("/voice-server") } }
    }

    @ViewBuilder private func dot(_ status: Wire.VoiceServer.Status?) -> some View {
        switch status?.state {
        case "on": StateDot(text: "On", color: Theme.done)
        case "paused": StateDot(text: "Paused", color: Theme.amber)
        case "refused": StateDot(text: "Doesn't know this machine", color: Theme.approval)
        default: StateDot(text: "Not answering", color: Theme.muted)
        }
    }

    private func connect(_ link: String) {
        note = nil
        page.act {} then: { try await api.send("POST", "/voice-server/connect", ["link": link], timeout: 40) }
    }

    private func test() {
        note = nil
        page.act {
            let result: Wire.VoiceTest = try await api.send("POST", "/voice-server/test", [:], timeout: 60)
            note = result.message
        } then: { try await api.get("/voice-server") }
    }
}

/// Who speaks: nobody, the voice server, or ElevenLabs with the person's own key and voice.
private struct SpeakingSection: View {
    let api: MachineAPI
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Speaking>()
    @State private var key = ""
    @State private var voice = ""
    @State private var player: AVAudioPlayer?
    @State private var trying = false
    @State private var tryError: String?

    var body: some View {
        Section {
            if let speaking = page.value {
                Picker("\(machine.agent)'s voice", selection: Binding(get: { speaking.choice }, set: { choice in
                    save(["choice": choice]) { $0.choice = choice }
                })) {
                    Text("Off").tag("off")
                    Text("Voice server").tag("voice-server")
                    Text("ElevenLabs").tag("elevenlabs")
                }
                if speaking.choice == "elevenlabs" {
                    SecureField(speaking.elevenlabs.hasKey ? "API key saved. Paste a new one to change it" : "ElevenLabs API key", text: $key)
                        .submitLabel(.done)
                        .onSubmit(saveKey)
                    TextField("Voice ID", text: $voice)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .submitLabel(.done)
                        .onSubmit(saveVoice)
                    if let models = speaking.elevenlabsModels, !models.isEmpty {
                        Picker("Model", selection: Binding(get: { speaking.elevenlabs.model }, set: { id in
                            save(["elevenlabs": ["model": id]]) { $0.elevenlabs.model = id }
                        })) {
                            ForEach(models) { Text($0.label).tag($0.id) }
                        }
                    }
                }
                if speaking.choice != "off" {
                    Button { hear() } label: {
                        HStack {
                            Label("Hear it", systemImage: "play.circle")
                            if trying { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(trying)
                }
            } else if page.missing {
                Text("Update \(machine.name)'s Resonant to use this.").foregroundStyle(Theme.muted)
            } else if page.error == nil {
                ProgressView()
            }
            if let error = page.error ?? tryError { ErrorLine(text: error) }
        } header: {
            Text("Speaking")
        } footer: {
            switch page.value?.choice {
            case "voice-server": Text("The voice set up on your voice server. Free, and it stays on your computers.")
            case "elevenlabs": Text("Your own ElevenLabs account: its voices, your key, your credits. The key stays on \(machine.name).")
            default: Text("Off: \(machine.agent) can't send voice notes, and replies have no Play button.")
            }
        }
        .task {
            await page.load { try await api.get("/speaking") }
            voice = page.value?.elevenlabs.voiceId ?? ""
        }
        .onDisappear {
            player?.stop()
            if page.value?.choice == "elevenlabs" {
                saveKey()
                saveVoice()
            }
        }
    }

    private func save(_ json: [String: Any], _ edit: (inout Wire.Speaking) -> Void) {
        tryError = nil
        page.change(edit) { try await api.send("PATCH", "/speaking", json) }
    }

    private func saveKey() {
        let clean = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        key = ""
        save(["elevenlabs": ["key": clean]]) { $0.elevenlabs.hasKey = true }
    }

    private func saveVoice() {
        let clean = voice.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let now = page.value?.elevenlabs.voiceId, clean != now else { return }
        save(["elevenlabs": ["voiceId": clean]]) { $0.elevenlabs.voiceId = clean }
    }

    private func hear() {
        trying = true
        tryError = nil
        Task {
            do {
                let audio = try await api.data("POST", "/speak", ["text": "Hello, it's \(machine.agent). This is how I sound when you press play."], timeout: 90)
                try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: .duckOthers)
                try AVAudioSession.sharedInstance().setActive(true)
                player = try AVAudioPlayer(data: audio)
                player?.play()
            } catch {
                tryError = AppModel.say(error)
            }
            trying = false
        }
    }
}
