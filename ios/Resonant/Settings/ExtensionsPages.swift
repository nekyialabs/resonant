import SwiftUI

/// A machine's MCP servers, skills and plugins, asked of Claude Code for its home folder. The
/// first answer takes a few seconds, since every server has to say whether it connected.
@MainActor
@Observable
final class ExtensionsStore {
    let page = Loaded<Wire.Extensions>()
    private(set) var api: MachineAPI?
    /// The server, skill or plugin a change is on its way for.
    private(set) var working: String?

    func load(_ api: MachineAPI, fresh: Bool = false) async {
        self.api = api
        await page.load { try await api.get("/extensions" + (fresh ? "?fresh=1" : ""), timeout: 90) }
    }

    /// Sends a change and reads the lists again. Runs on by itself when the page is left.
    func act(on name: String, _ path: String, _ json: [String: Any]) {
        guard working == nil, let api else { return }
        working = name
        page.error = nil
        Task {
            do {
                let answer = try await api.data("POST", path, json, timeout: 190)
                if (try? JSONDecoder().decode(Wire.PluginAnswer.self, from: answer))?.ok == false {
                    // Some plugins run a command to update: that's read and agreed to on the web page.
                    throw APIError(message: "This one asks to run a command first. Do it from the web page's Settings, where you can read it.")
                }
                let now: Wire.Extensions = try await api.get("/extensions?fresh=1", timeout: 90)
                page.value = now
            } catch {
                page.error = AppModel.say(error)
            }
            working = nil
        }
    }
}

// MARK: MCP servers

struct McpPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var store = ExtensionsStore()
    /// `-settingsDetail <name>` at launch opens that server (the screenshot script uses it).
    @State private var opened: String?

    var body: some View {
        SettingsForm(title: "MCP servers") {
            PageState(page: store.page, machine: machine.name)
            if let servers = store.page.value?.mcp {
                if servers.isEmpty {
                    Section { Titled(title: "No MCP servers yet", hint: "Add one from the web page's Settings.") }
                }
                group("Every folder", servers.filter { $0.source == "user" })
                group("Your home folder", servers.filter { $0.source == "project" || $0.source == "local" })
                group("From plugins", servers.filter { $0.source == "plugin" })
                group("claude.ai connectors", servers.filter { $0.source == "claudeai" })
                group("Set elsewhere", servers.filter { !["user", "project", "local", "plugin", "claudeai", "sdk"].contains($0.source) })
                group("Part of Resonant", servers.filter { $0.source == "sdk" })
                Section {} footer: {
                    Text("These are for \(machine.name)'s home folder. Servers a project brings, and adding new ones, are on the web page.")
                }
            }
        }
        .navigationDestination(item: $opened) { McpServerPage(store: store, name: $0, agent: machine.agent) }
        .task {
            await store.load(model.reach(machine.id))
            if model.demo, opened == nil { opened = UserDefaults.standard.string(forKey: "settingsDetail") }
        }
        .refreshable { await store.load(model.reach(machine.id), fresh: true) }
    }

    @ViewBuilder private func group(_ title: String, _ servers: [Wire.McpServer]) -> some View {
        if !servers.isEmpty {
            Section(title) {
                ForEach(servers) { server in
                    NavigationLink {
                        McpServerPage(store: store, name: server.name, agent: machine.agent)
                    } label: {
                        HStack {
                            Text(server.shortName).lineLimit(1)
                            Spacer()
                            server.dot
                        }
                    }
                }
            }
        }
    }
}

private extension Wire.McpServer {
    var dot: StateDot {
        switch status {
        case "connected": StateDot(text: "Connected", color: Theme.done)
        case "failed": StateDot(text: "Failed", color: Theme.approval)
        case "needs-auth": StateDot(text: "Needs sign-in", color: Theme.amber)
        case "pending": StateDot(text: "Connecting", color: Theme.muted)
        default: StateDot(text: "Off", color: Theme.muted)
        }
    }

    /// Resonant's own tools are part of it: nothing to switch.
    var isOurs: Bool { transport == "sdk" }
    var canRemove: Bool { source == "user" || source == "project" || source == "local" }
}

private struct McpServerPage: View {
    let store: ExtensionsStore
    let name: String
    let agent: String
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false

    var body: some View {
        let server = store.page.value?.mcp.first { $0.name == name }
        let working = store.working == name
        SettingsForm(title: server?.shortName ?? name) {
            if let error = store.page.error { Section { ErrorLine(text: error) } }
            if let server {
                Section {
                    LabeledContent("Status") {
                        if working { ProgressView() } else { server.dot }
                    }
                    if !server.isOurs {
                        SettingSwitch(title: "On", value: server.status != "disabled") { on in
                            store.act(on: name, "/extensions/mcp", ["action": on ? "enable" : "disable", "name": name])
                        }
                        .disabled(store.working != nil)
                    }
                    if let version = server.version { LabeledContent("Version", value: version) }
                    if let target = server.target, !target.isEmpty {
                        Titled(title: server.transport == "stdio" ? "Command" : "Address", hint: target)
                    }
                } footer: {
                    if let error = server.error {
                        Text(error)
                    } else if server.status == "needs-auth" {
                        Text("To sign in, ask \(agent) to use it and follow the link.")
                    }
                }
                if !server.isOurs {
                    Section {
                        Button("Reconnect", systemImage: "arrow.clockwise") {
                            store.act(on: name, "/extensions/mcp", ["action": "reconnect", "name": name])
                        }
                        if server.canRemove {
                            Button("Remove", systemImage: "trash", role: .destructive) { confirming = true }
                                .confirmationDialog("Remove \(server.shortName)?", isPresented: $confirming, titleVisibility: .visible) {
                                    Button("Remove", role: .destructive) {
                                        store.act(on: name, "/extensions/mcp", ["action": "remove", "name": name, "scope": server.source])
                                        dismiss()
                                    }
                                } message: {
                                    Text("Its command or address goes too. To pause it, switch it off.")
                                }
                        }
                    }
                    .disabled(store.working != nil)
                }
                if let tools = server.tools, !tools.isEmpty {
                    Section(Say.count(tools.count, "tool")) {
                        ForEach(tools) { Titled(title: $0.name, hint: $0.description).lineLimit(4) }
                    }
                }
            } else {
                Section { Text("It isn't on this machine any more.").foregroundStyle(Theme.muted) }
            }
        }
    }
}

// MARK: Skills

struct SkillsPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var store = ExtensionsStore()
    @State private var search = ""

    private static let states = [("on", "On"), ("name-only", "Name only"), ("user-invocable-only", "Only when typed"), ("off", "Off")]

    var body: some View {
        SettingsForm(title: "Skills") {
            PageState(page: store.page, machine: machine.name)
            if let info = store.page.value {
                let shown = info.skills.filter { search.isEmpty || "\($0.name) \($0.description ?? "") \($0.plugin ?? "")".localizedCaseInsensitiveContains(search) }
                if shown.isEmpty {
                    Section { Text(search.isEmpty ? "No skills yet." : "No skill matches.").foregroundStyle(Theme.muted) }
                }
                group("Yours", shown.filter { $0.source == "user" })
                group("Your home folder", shown.filter { $0.source == "project" })
                let plugged = Dictionary(grouping: shown.filter { $0.source == "plugin" }) { $0.plugin ?? "a plugin" }
                ForEach(plugged.keys.sorted(), id: \.self) { group("From \($0)", plugged[$0] ?? []) }
                group("Built into Claude Code", shown.filter { !["user", "project", "plugin"].contains($0.source) })
                Section {} footer: {
                    Text("On: \(machine.agent) uses it when it fits. Name only: listed without its description. Only when typed: hidden from \(machine.agent), and typing its name still works. Your terminal follows the same choice.")
                }
            }
        }
        .searchable(text: $search, prompt: "Search skills")
        .task { await store.load(model.reach(machine.id)) }
        .refreshable { await store.load(model.reach(machine.id), fresh: true) }
    }

    @ViewBuilder private func group(_ title: String, _ skills: [Wire.Skill]) -> some View {
        if !skills.isEmpty {
            Section(title) {
                ForEach(skills) { skill in
                    SettingPicker(title: skill.name, hint: skill.description, value: Binding(get: { skill.state }, set: { set(skill, $0) })) {
                        ForEach(Self.states, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    .lineLimit(2)
                }
            }
        }
    }

    private func set(_ skill: Wire.Skill, _ state: String) {
        let api = model.reach(machine.id)
        store.page.change({ info in
            for at in info.skills.indices where info.skills[at].name == skill.name { info.skills[at].state = state }
        }, send: {
            _ = try await api.data("POST", "/extensions/skills", ["name": skill.name, "state": state])
            return try await api.get("/extensions", timeout: 90)
        })
    }
}

// MARK: Plugins

struct PluginsPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var store = ExtensionsStore()
    @State private var settings = Loaded<Wire.MachineSettings>()
    @State private var removing: Wire.Plugin?

    var body: some View {
        SettingsForm(title: "Plugins and mods") {
            PageState(page: store.page, machine: machine.name)
            if let plugins = store.page.value?.plugins {
                let installed = plugins.filter { $0.kind == "marketplace" }
                Section {
                    if installed.isEmpty { Text("No plugins installed.").foregroundStyle(Theme.muted) }
                    ForEach(installed) { row($0) }
                } header: {
                    Text("Installed")
                } footer: {
                    Text(installed.isEmpty ? "Find and install them from the web page's Settings." : "Swipe one to update or uninstall it. Find new ones from the web page's Settings.")
                }
                let folders = plugins.filter { $0.kind == "folder" }
                if !folders.isEmpty {
                    Section {
                        ForEach(folders) { Titled(title: $0.name, hint: $0.description) }
                    } header: {
                        Text("Loaded from folders")
                    } footer: {
                        Text("Named in Resonant's .env on \(machine.name), and always on.")
                    }
                }
            }
            if let now = settings.value {
                Section("Mods") {
                    SettingSwitch(title: "Mod panes in the side panel",
                                  hint: "They open beside the chat on the web page. A Claude Code update could break them. For sessions opened afterwards.",
                                  value: now.modPanes ?? false) { on in
                        let api = model.reach(machine.id)
                        settings.change({ $0.modPanes = on }, send: { try await api.send("PATCH", "/settings", ["modPanes": on]) })
                    }
                }
            }
        }
        .task {
            let api = model.reach(machine.id)
            await settings.load { try await api.get("/settings") }
            await store.load(api)
        }
        .refreshable { await store.load(model.reach(machine.id), fresh: true) }
        .confirmationDialog("Uninstall \(removing?.name ?? "this plugin")?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
            Button("Uninstall", role: .destructive) { if let removing { act(removing, "uninstall") } }
        }
    }

    private func row(_ plugin: Wire.Plugin) -> some View {
        var about: [String] = plugin.errors ?? []
        if let words = plugin.description { about.insert(words, at: 0) }
        if let version = plugin.version { about.append("Version \(version)") }
        return HStack {
            SettingSwitch(title: plugin.name, hint: about.joined(separator: "\n"), value: plugin.enabled) { on in act(plugin, on ? "enable" : "disable") }
                .disabled(store.working != nil)
            if store.working == plugin.id { ProgressView() }
        }
        .swipeActions {
            Button("Uninstall") { removing = plugin }.tint(.red)
            Button("Update") { act(plugin, "update") }.tint(Theme.amber)
        }
    }

    private func act(_ plugin: Wire.Plugin, _ action: String) {
        var json: [String: Any] = ["action": action, "id": plugin.id]
        if action != "update", let scope = plugin.scope { json["scope"] = scope }
        store.act(on: plugin.id, "/extensions/plugins", json)
    }
}
