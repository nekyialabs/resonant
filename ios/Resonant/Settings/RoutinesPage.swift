import SwiftUI

/// Routines on a machine: when each runs next, on or off, run now, delete. Making and rewriting
/// one is on the web page's Command, and the agent can do it when asked.
struct RoutinesPage: View {
    @Environment(AppModel.self) private var model
    let machine: MachineInfo
    @State private var page = Loaded<Wire.Routines>()
    @State private var deleting: Wire.Routine?

    private var api: MachineAPI { model.reach(machine.id) }

    var body: some View {
        SettingsForm(title: "Routines") {
            PageState(page: page, machine: machine.name)
            if let routines = page.value?.routines {
                let open = routines.filter { $0.done != true }
                if open.isEmpty {
                    Section {
                        Titled(title: "No routines yet", hint: "Ask \(machine.agent) in any chat, or make one in Command on the web page.")
                    }
                }
                ForEach(open) { routine in
                    Section {
                        SettingSwitch(title: routine.name, hint: hint(routine), value: routine.enabled) { on in
                            page.change({ page in
                                if let at = page.routines.firstIndex(where: { $0.id == routine.id }) { page.routines[at].enabled = on }
                            }, send: {
                                _ = try await api.data("PATCH", "/routines/\(routine.id)", ["enabled": on])
                                return try await api.get("/routines")
                            })
                        }
                        .swipeActions {
                            Button("Delete") { deleting = routine }.tint(.red)
                        }
                        Button("Run it now", systemImage: "play") {
                            page.act { _ = try await api.data("POST", "/routines/\(routine.id)/run", [:]) } then: { try await api.get("/routines") }
                        }
                        .disabled(page.busy)
                        if let words = routine.prompt, !words.isEmpty {
                            DisclosureGroup("What it asks") {
                                Text(words).font(.callout).foregroundStyle(Theme.muted)
                            }
                        }
                    }
                }
                if let zone = page.value?.timeZone, !open.isEmpty {
                    Section {} footer: { Text("Times are in \(zone). Swipe a routine to delete it.") }
                }
            }
        }
        .task { await page.load { try await api.get("/routines") } }
        .refreshable { await page.load { try await api.get("/routines") } }
        .confirmationDialog("Delete \(deleting?.name ?? "this routine")?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                guard let id = deleting?.id else { return }
                page.act { _ = try await api.data("DELETE", "/routines/\(id)") } then: { try await api.get("/routines") }
            }
        }
    }

    private func hint(_ routine: Wire.Routine) -> String {
        var lines = [routine.schedule?.words ?? ""]
        if let target = routine.target {
            if target.kind == "new" {
                lines.append("New session in \(folderName(target.cwd ?? ""))")
            } else if let title = model.sessions[machine.id]?.first(where: { $0.sessionId == target.sessionId })?.title {
                lines.append("Continues “\(title)”")
            }
        }
        if let why = routine.waitingReason {
            lines.append("Waiting: \(why)")
        } else if routine.enabled, let next = Say.date(routine.nextRun) {
            lines.append("Next: \(Say.when(next))")
        } else if let last = Say.date(routine.lastRunAt) {
            lines.append("Last ran \(Say.when(last))")
        }
        return lines.filter { !$0.isEmpty }.joined(separator: "\n")
    }
}
