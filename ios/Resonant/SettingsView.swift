import SwiftUI

/// Dark, light, or as the iPhone is.
enum Look: String, CaseIterable, Identifiable {
    case system, light, dark

    static let key = "appearance"
    var id: String { rawValue }
    var name: String { rawValue.capitalized }
    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

/// The pages Settings opens. The machine ones are for the machine picked on the first page.
enum SettingsPage: String, Hashable, CaseIterable {
    case alerts
    case defaults, routines, mcp, skills, plugins, terminal, keep, usage, hearing, general, diagnostics
    case machines, devices, claudeCode

    static let machine: [SettingsPage] = [.defaults, .routines, .mcp, .skills, .plugins, .terminal, .keep, .usage, .hearing, .general, .diagnostics]

    var title: String {
        switch self {
        case .alerts: "Alerts"
        case .defaults: "Defaults"
        case .routines: "Routines"
        case .mcp: "MCP servers"
        case .skills: "Skills"
        case .plugins: "Plugins and mods"
        case .terminal: "Terminal"
        case .keep: "Keep"
        case .usage: "Usage"
        case .hearing: "Hearing and speaking"
        case .general: "General"
        case .diagnostics: "Diagnostics"
        case .machines: "Machines"
        case .devices: "Devices"
        case .claudeCode: "Claude Code"
        }
    }

    var icon: String {
        switch self {
        case .alerts: "bell"
        case .defaults: "sparkles"
        case .routines: "calendar.badge.clock"
        case .mcp: "powerplug"
        case .skills: "wand.and.stars"
        case .plugins: "puzzlepiece"
        case .terminal: "apple.terminal"
        case .keep: "book.closed"
        case .usage: "chart.bar"
        case .hearing: "waveform"
        case .general: "slider.horizontal.3"
        case .diagnostics: "stethoscope"
        case .machines: "server.rack"
        case .devices: "iphone"
        case .claudeCode: "cpu"
        }
    }
}

/// Settings as a native list: this iPhone, then one machine (picked when there are several),
/// then Resonant as a whole. The same sections as the web page's Settings.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @AppStorage(Look.key) private var look = Look.system
    /// The machine whose settings are shown.
    @AppStorage("settings.machine") private var picked = localMachine
    @State private var path: [SettingsPage] = []
    @State private var confirmDisconnect = false

    private var machine: MachineInfo? {
        model.machines.first { $0.id == picked } ?? model.machines.first { $0.local } ?? model.machines.first
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Group {
                    connection
                    Section("This iPhone") {
                        Picker(selection: $look) {
                            ForEach(Look.allCases) { Text($0.name).tag($0) }
                        } label: {
                            Label("Appearance", systemImage: "circle.lefthalf.filled")
                        }
                        if model.isConnected { row(.alerts, detail: model.alerts.way.name) }
                    }
                    if let machine {
                        machineRows(machine)
                        Section("Resonant") {
                            row(.machines, detail: "\(model.machines.count)")
                            row(.devices)
                            row(.claudeCode)
                        }
                    }
                }
                .listRowBackground(Theme.surface)
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(AmbientBackground())
            .navigationTitle("Settings")
            .navigationDestination(for: SettingsPage.self, destination: page)
            .refreshable { await model.refresh() }
        }
        .tint(Theme.amber)
        .onAppear(perform: openFromLaunch)
    }

    private func machineRows(_ machine: MachineInfo) -> some View {
        Section {
            if model.machines.count > 1 {
                Picker(selection: Binding(get: { machine.id }, set: { picked = $0 })) {
                    ForEach(model.machines) { Text($0.online ? $0.name : "\($0.name) (offline)").tag($0.id) }
                } label: {
                    Label("Machine", systemImage: "desktopcomputer")
                }
            }
            if machine.online {
                ForEach(SettingsPage.machine, id: \.self) { row($0) }
            } else {
                Label("\(machine.name) is offline. Its settings are back when it is.", systemImage: "wifi.slash")
                    .foregroundStyle(Theme.muted)
            }
        } header: {
            Text(machine.name)
        }
    }

    private func row(_ page: SettingsPage, detail: String? = nil) -> some View {
        NavigationLink(value: page) {
            LabeledContent {
                if let detail { Text(detail) }
            } label: {
                Label(page.title, systemImage: page.icon)
            }
        }
    }

    @ViewBuilder private func page(_ page: SettingsPage) -> some View {
        if page == .alerts {
            AlertsView(alerts: model.alerts, agent: model.machines.first { $0.local }?.agent ?? "Claude")
        } else if let machine {
            switch page {
            case .alerts: EmptyView()
            case .defaults: DefaultsPage(machine: machine)
            case .routines: RoutinesPage(machine: machine)
            case .mcp: McpPage(machine: machine)
            case .skills: SkillsPage(machine: machine)
            case .plugins: PluginsPage(machine: machine)
            case .terminal: TerminalPage(machine: machine)
            case .keep: KeepSettingsPage(machine: machine)
            case .usage: UsagePage(machine: machine)
            case .hearing: HearingPage(machine: machine)
            case .general: GeneralPage(machine: machine)
            case .diagnostics: DiagnosticsPage(machine: machine)
            case .machines: MachinesPage()
            case .devices: DevicesPage()
            case .claudeCode: ClaudeCodePage()
            }
        }
    }

    @ViewBuilder private var connection: some View {
        Section("Connected to") {
            if model.demo {
                LabeledContent("Resonant", value: "studio-pc")
            } else if let connection = model.connection {
                LabeledContent("Resonant", value: connection.machine)
                LabeledContent("Address", value: connection.server.host() ?? connection.server.absoluteString)
                Button("Disconnect", role: .destructive) { confirmDisconnect = true }
                    .confirmationDialog("Disconnect this iPhone?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
                        Button("Disconnect", role: .destructive) { Task { await model.disconnect() } }
                    } message: {
                        Text("Its key goes back to your Resonant and stops working. Connect again with a new code from Settings › Devices.")
                    }
            } else {
                Text("Not connected. Open Sessions to connect.").foregroundStyle(Theme.muted)
            }
        }
    }

    /// `-settingsPage <name>` at launch opens that page (the screenshot script uses it).
    private func openFromLaunch() {
        guard path.isEmpty, model.demo, let page = SettingsPage(rawValue: UserDefaults.standard.string(forKey: "settingsPage") ?? "") else { return }
        path = [page]
    }
}
