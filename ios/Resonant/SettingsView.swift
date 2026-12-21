import SwiftUI

/// Settings as a native list: this iPhone, then the machine, then Resonant as a whole.
/// The rows show where each of the web page's sections will live; they open as the app grows.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage("faceIDLock") private var faceIDLock = false
    @State private var confirmDisconnect = false

    var body: some View {
        NavigationStack {
            List {
                connection
                Section("This iPhone") {
                    row("Appearance", "circle.lefthalf.filled", detail: "System")
                    row("Alerts", "bell", detail: "Web app")
                    Toggle(isOn: $faceIDLock) { Label("Face ID lock", systemImage: "faceid") }
                        .listRowBackground(Theme.surface)
                }
                Section(model.machines.first(where: { $0.local })?.name ?? model.connection?.machine ?? "This machine") {
                    row("Defaults", "sparkles")
                    row("Routines and wakes", "calendar.badge.clock")
                    row("MCP servers", "powerplug")
                    row("Skills", "wand.and.stars")
                    row("Plugins and mods", "puzzlepiece")
                    row("Terminal", "apple.terminal")
                    row("Keep", "book.closed")
                    row("Usage", "chart.bar")
                    row("Hearing", "waveform")
                    row("General", "slider.horizontal.3")
                    row("Diagnostics", "stethoscope")
                }
                Section("Resonant") {
                    row("Machines and devices", "server.rack")
                    row("Claude Code", "cpu")
                }
            }
            .scrollContentBackground(.hidden)
            .background(AmbientBackground())
            .navigationTitle("Settings")
        }
    }

    @ViewBuilder private var connection: some View {
        Section("Connected to") {
            if model.demo {
                LabeledContent("Resonant", value: "studio-pc").listRowBackground(Theme.surface)
            } else if let connection = model.connection {
                LabeledContent("Resonant", value: connection.machine).listRowBackground(Theme.surface)
                LabeledContent("Address", value: connection.server.host() ?? connection.server.absoluteString).listRowBackground(Theme.surface)
                LabeledContent("This iPhone", value: connection.name).listRowBackground(Theme.surface)
                Button("Disconnect", role: .destructive) { confirmDisconnect = true }
                    .listRowBackground(Theme.surface)
                    .confirmationDialog("Disconnect this iPhone?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
                        Button("Disconnect", role: .destructive) { Task { await model.disconnect() } }
                    } message: {
                        Text("Its key goes back to your Resonant and stops working. Connect again with a new code from Settings › Devices.")
                    }
            } else {
                Text("Not connected. Open Sessions to connect.").foregroundStyle(Theme.muted).listRowBackground(Theme.surface)
            }
        }
    }

    private func row(_ title: String, _ icon: String, detail: String? = nil) -> some View {
        NavigationLink {
            ContentUnavailableView(title, systemImage: icon, description: Text("Comes with the connection to your Resonant."))
                .background(AmbientBackground())
        } label: {
            LabeledContent {
                if let detail { Text(detail) }
            } label: {
                Label(title, systemImage: icon)
            }
        }
        .listRowBackground(Theme.surface)
    }
}
