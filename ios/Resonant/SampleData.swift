import Foundation

// Made-up sample content, shown until the app connects to a real Resonant. The names are
// stand-ins (an agent called Wren, machines called studio-pc and cloud-box).

enum SessionState {
    case needsYou, working, idle
}

struct SampleSession: Identifiable {
    let id = UUID()
    let title: String
    let line: String
    let state: SessionState
    let when: String
}

struct SampleFolder: Identifiable {
    let id = UUID()
    let path: String
    let sessions: [SampleSession]
}

struct SampleMachine: Identifiable {
    let id = UUID()
    let name: String
    let note: String
    let folders: [SampleFolder]
}

enum Sample {
    static let agent = "Wren"

    static let machines: [SampleMachine] = [
        SampleMachine(name: "studio-pc", note: "This machine", folders: [
            SampleFolder(path: "~/garden-app", sessions: [
                SampleSession(title: "Squash in Bed C", line: "Wren wants to run npm test", state: .needsYou, when: "10:05"),
                SampleSession(title: "Watering timer", line: "Editing schedule.ts", state: .working, when: "now"),
            ]),
            SampleFolder(path: "~/notes", sessions: [
                SampleSession(title: "Sunday plan", line: "Done. Three things for the week.", state: .idle, when: "10:06"),
            ]),
        ]),
        SampleMachine(name: "cloud-box", note: "Paired", folders: [
            SampleFolder(path: "~/site", sessions: [
                SampleSession(title: "Fix the footer links", line: "Opened a pull request", state: .idle, when: "Yesterday"),
                SampleSession(title: "Morning check", line: "Routine · all fine", state: .idle, when: "Mon"),
            ]),
        ]),
    ]
}
