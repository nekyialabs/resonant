import SwiftUI
import UIKit

/// The machines this Resonant reaches: rename, forget, add one with its pairing link, and which
/// other machines hold a key to this one.
struct MachinesPage: View {
    @Environment(AppModel.self) private var model
    @State private var peers = Loaded<Wire.Peers>()
    @State private var renaming: MachineInfo?
    @State private var name = ""
    @State private var forgetting: MachineInfo?
    @State private var busy = false
    @State private var note: String?
    @State private var error: String?

    private var api: MachineAPI { model.reach(localMachine) }

    var body: some View {
        SettingsForm(title: "Machines") {
            if let error { Section { ErrorLine(text: error) } }
            Section {
                ForEach(model.machines) { machine in
                    Button {
                        name = machine.name
                        renaming = machine
                    } label: {
                        HStack {
                            Titled(title: machine.name, hint: about(machine)).multilineTextAlignment(.leading)
                            Spacer()
                            StateDot(text: machine.online ? "On" : "Offline", color: machine.online ? Theme.done : Theme.muted)
                        }
                    }
                    .foregroundStyle(Theme.text)
                    .swipeActions {
                        if !machine.local { Button("Forget") { forgetting = machine }.tint(.red) }
                    }
                }
            } footer: {
                Text(note ?? "Tap a machine to rename it. Swipe one to forget it.")
            }
            let here = model.machines.first { $0.local }?.commit
            let apart = model.machines.filter { $0.online && $0.commit != nil && $0.commit != here }
            if here != nil, !apart.isEmpty {
                Section {
                    Label("\(apart.map(\.name).joined(separator: ", ")) runs a different Resonant from the machine you're connected to. Update the older one, or some things may not work between them.", systemImage: "exclamationmark.triangle")
                        .font(.callout)
                        .foregroundStyle(Theme.amber)
                }
            }
            Section {
                HStack {
                    Titled(title: "Paste a pairing link", hint: "On the other machine, run npm run pair in Resonant's folder, and copy the link.")
                    Spacer()
                    if busy {
                        ProgressView()
                    } else {
                        PasteButton(payloadType: String.self) { words in
                            guard let link = words.first else { return }
                            Task { @MainActor in await add(link) }
                        }
                        .labelStyle(.iconOnly)
                        .buttonBorderShape(.capsule)
                    }
                }
            } header: {
                Text("Add a machine")
            } footer: {
                Text("Pairing gives full control of the other machine: sessions can run commands and change files there. Pair only machines you run yourself.")
            }
            if let holders = peers.value?.peers, !holders.isEmpty {
                Section {
                    ForEach(holders) { peer in
                        Titled(title: peer.name, hint: peer.lastUsedAt.map { "Last used \(Say.ago($0))" } ?? "Not used yet")
                            .swipeActions {
                                Button("Revoke", role: .destructive) {
                                    peers.act { _ = try await api.data("DELETE", "/peers/\(peer.id)") } then: { try await api.get("/peers") }
                                }
                            }
                    }
                } header: {
                    Text("Can reach this one")
                } footer: {
                    Text("Swipe a machine to take its key away.")
                }
            }
        }
        .task {
            await peers.load { try await api.get("/peers") }
            await model.refresh()
        }
        .refreshable { await model.refresh() }
        .alert("Rename \(renaming?.name ?? "")", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Save") {
                guard let machine = renaming, !name.trimmingCharacters(in: .whitespaces).isEmpty else { return }
                run { _ = try await api.data("PATCH", "/machines/\(machine.id)", ["name": name.trimmingCharacters(in: .whitespaces)]) }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Forget \(forgetting?.name ?? "")?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }), titleVisibility: .visible) {
            Button("Forget", role: .destructive) {
                guard let machine = forgetting else { return }
                run {
                    let answer: Wire.ForgotMachine = try await api.send("DELETE", "/machines/\(machine.id)")
                    note = answer.revoked == false
                        ? "Forgot \(machine.name). It didn't answer, so its key works until you revoke it there."
                        : "Forgot \(machine.name). Its key no longer works."
                }
            }
        } message: {
            Text("Its sessions stay on it. To see them here again, pair it again.")
        }
    }

    private func about(_ machine: MachineInfo) -> String {
        let system = ["win32": "Windows", "darwin": "macOS", "linux": "Linux"][machine.platform ?? ""] ?? machine.platform
        if !machine.online { return machine.error ?? "Not answering" }
        return [machine.local ? "You're connected to this one" : nil, system, machine.commit.map { "Resonant \($0)" }].compactMap { $0 }.joined(separator: " · ")
    }

    private func add(_ link: String) async {
        busy = true
        error = nil
        do {
            let added: Wire.AddedMachine = try await api.send("POST", "/machines", ["link": link], timeout: 40)
            note = "Paired with \(added.machine.name)."
            await model.refresh()
        } catch {
            self.error = AppModel.say(error)
        }
        busy = false
    }

    private func run(_ work: @escaping () async throws -> Void) {
        error = nil
        Task {
            do {
                try await work()
                await model.refresh()
            } catch {
                self.error = AppModel.say(error)
            }
        }
    }
}

/// The iPhones that hold a key to this Resonant.
struct DevicesPage: View {
    @Environment(AppModel.self) private var model
    @State private var page = Loaded<Wire.Devices>()
    @State private var renaming: Wire.KeyHolder?
    @State private var name = ""
    @State private var revoking: Wire.KeyHolder?

    private var api: MachineAPI { model.reach(localMachine) }

    var body: some View {
        SettingsForm(title: "Devices") {
            PageState(page: page, machine: model.connection?.machine ?? "your Resonant")
            if let devices = page.value?.devices {
                Section {
                    ForEach(devices) { device in
                        Button {
                            name = device.name
                            renaming = device
                        } label: {
                            HStack {
                                Titled(title: device.name, hint: device.lastUsedAt.map { "Last used \(Say.ago($0))" } ?? "Not used yet")
                                Spacer()
                                if device.current == true { StatePill(text: "This iPhone", color: Theme.amber) }
                            }
                        }
                        .foregroundStyle(Theme.text)
                        .swipeActions {
                            if device.current != true { Button("Revoke") { revoking = device }.tint(.red) }
                        }
                    }
                } footer: {
                    Text("Tap one to rename it, swipe one to revoke its key. To add another iPhone, open Settings › Devices on your computer and scan the code it shows.")
                }
            }
        }
        .task { await page.load { try await api.get("/devices") } }
        .refreshable { await page.load { try await api.get("/devices") } }
        .alert("Rename \(renaming?.name ?? "")", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Save") {
                let next = name.trimmingCharacters(in: .whitespaces)
                guard let device = renaming, !next.isEmpty else { return }
                page.act {} then: { try await api.send("PATCH", "/devices/\(device.id)", ["name": next]) }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Revoke \(revoking?.name ?? "")?", isPresented: Binding(get: { revoking != nil }, set: { if !$0 { revoking = nil } }), titleVisibility: .visible) {
            Button("Revoke", role: .destructive) {
                guard let device = revoking else { return }
                page.act {} then: { try await api.send("DELETE", "/devices/\(device.id)") }
            }
        } message: {
            Text("It's signed out at once, and needs a new code to connect again.")
        }
    }
}

/// Which Claude Code each machine runs, and updating it.
struct ClaudeCodePage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        SettingsForm(title: "Claude Code") {
            ForEach(model.machines.filter(\.online)) { VersionsSection(api: model.reach($0.id), machine: $0) }
            Section {} footer: {
                Text("Resonant has its own built-in Claude Code. The claude command in your terminal is a separate install, so each machine lists both.")
            }
        }
    }
}

private struct VersionsSection: View {
    let api: MachineAPI
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Versions>()
    @State private var watching = false
    @State private var restarting = false

    var body: some View {
        Section {
            if let info = page.value {
                version("Built into Resonant", info.builtin.version, info.builtin.latest, target: "builtin")
                version("In the terminal", info.cli.version, info.cli.latest, target: "cli")
                if info.builtin.source == "update" {
                    Button("Go back to Resonant's own version") { update("repo") }.disabled(running)
                }
                if let words = progress(info) {
                    HStack(spacing: 10) {
                        if running || restarting { ProgressView() }
                        Text(words).font(.callout).foregroundStyle(info.job?.state == "failed" ? Theme.approval : Theme.muted)
                    }
                }
                if let job = info.job, let output = job.output, !output.isEmpty, job.state != "done" {
                    DisclosureGroup("Output") {
                        Text(output).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    }
                }
                if info.job?.state == "failed", info.job?.modPanesAtRisk?.isEmpty == false {
                    Button("Update anyway") { update("builtin", force: true) }
                }
                LabeledContent("Resonant", value: [info.clod.version, info.clod.commit].compactMap { $0 }.joined(separator: " · "))
            } else if page.missing {
                Text("Update \(machine.name)'s Resonant to use this.").foregroundStyle(Theme.muted)
            } else if page.error == nil {
                ProgressView()
            }
            if let error = page.error, !restarting { ErrorLine(text: error) }
        } header: {
            Text(machine.name)
        } footer: {
            if let info = page.value, newer(info.builtin.latest, than: info.builtin.version) {
                Text(info.canRestart == true
                    ? "Updating the built-in one tests the new version, then restarts Resonant\(info.busy == true ? " once the working session finishes" : "")."
                    : "After updating the built-in one, restart Resonant yourself: it isn't under PM2 there.")
            }
        }
        .task { await page.load { try await api.get("/versions", timeout: 40) } }
        .task(id: watching) { if watching { await watch() } }
    }

    private var running: Bool { page.value?.job?.state == "running" || page.busy }

    private func version(_ title: String, _ now: String?, _ latest: String?, target: String) -> some View {
        HStack {
            Titled(title: title, hint: now.map { newer(latest, than: $0) ? "\($0) · \(latest ?? "") is out" : "\($0) · up to date" } ?? "Not installed")
            Spacer()
            if now != nil, newer(latest, than: now) {
                Button("Update") { update(target) }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
                    .disabled(running)
            }
        }
    }

    private func progress(_ info: Wire.Versions) -> String? {
        if restarting, info.job?.state != "running" { return "Restarting Resonant. This comes back by itself." }
        guard let job = info.job else { return nil }
        switch job.state {
        case "running": return job.target == "repo" ? "Going back to Resonant's own version…" : "Updating…"
        case "done": return job.target == "repo" ? "Back on Resonant's own version." : "Updated."
        default:
            return job.modPanesAtRisk?.isEmpty == false
                ? "Kept the current version: the new one may break mod panes."
                : "The update didn't finish, so nothing changed."
        }
    }

    private func update(_ target: String, force: Bool = false) {
        restarting = target != "cli" && page.value?.canRestart == true
        page.act { _ = try await api.data("POST", "/versions/update", ["target": target, "force": force], timeout: 60) } then: { try await api.get("/versions", timeout: 40) }
        watching = true
    }

    /// Follows an update until it's done, through a restart of the server it runs on.
    private func watch() async {
        let before = page.value?.builtin.version
        for _ in 0 ..< 120 {
            try? await Task.sleep(for: .seconds(3))
            if Task.isCancelled { return }
            guard let now: Wire.Versions = try? await api.get("/versions") else { continue }
            page.value = now
            page.error = nil
            if now.job?.state == "running" { continue }
            if restarting, now.job?.state != "failed", now.builtin.version == before { continue }
            break
        }
        restarting = false
        watching = false
    }

    /// "2.1.10" is newer than "2.1.9".
    private func newer(_ a: String?, than b: String?) -> Bool {
        guard let a, let b else { return false }
        return a.compare(b, options: .numeric) == .orderedDescending
    }
}
